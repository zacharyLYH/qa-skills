import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import {
  baseConfigPath,
  listJobNames,
  loadConfig,
  parseJobOrder,
  registrySummary,
  resolveJobs,
  resolveJobByName,
  targetConfigPath,
  toolRoot,
} from "./config.ts";
import {
  applyPatch,
  branchDelete,
  commitAll,
  currentBranch,
  diffFiles,
  gitRoot,
  hasCommits,
  hasUnmerged,
  headSha,
  isDirty,
  isQaStateTracked,
  listBranches,
  mainWorktreeRoot,
  worktreeAdd,
  worktreePrune,
  worktreeRemove,
  writeDiff,
} from "./git.ts";
import { runTurn } from "./harness.ts";
import {
  addInflightAgent,
  loadInflight,
  pruneInflight,
  removeInflightAgent,
  saveInflight,
  setInflightLoop,
  terminateInflight,
  updateInflightAgent,
} from "./inflight.ts";
import { startLivePage, type LiveKillResult, type LivePage } from "./live.ts";
import { firstTurnPrompt, followupPrompt, malformedVerdictPrompt } from "./prompts.ts";
import {
  acquireLock,
  ensureQaScaffold,
  ensureRunDir,
  findJob,
  lastDoneJob,
  nextPendingJob,
  purgeRun,
  resolveQueue,
  runDir,
  saveQueue,
} from "./queue.ts";
import type {
  InflightAgent,
  InflightLoop,
  JobEntry,
  JobQueue,
  QaConfig,
  ResolvedHarness,
  ResolvedJob,
  Role,
} from "./types.ts";
import {
  QaError,
  assert,
  describeError,
  exec,
  flagBool,
  flagString,
  isoNow,
  makeRunId,
  pidAlive,
  readJson,
  shellQuote,
  shortSha,
  signalProcessGroup,
  removeDir,
  type ParsedArgs,
} from "./util.ts";

function parseIntFlag(args: ParsedArgs, name: string): number | undefined {
  const raw = flagString(args, name);
  if (raw === undefined) return undefined;
  assert(/^\d+$/.test(raw), `--${name} must be a number`);
  return Number(raw);
}

async function repoRoot(): Promise<string> {
  return await mainWorktreeRoot(process.cwd());
}

async function optionalRepoRoot(): Promise<string | null> {
  try {
    return await repoRoot();
  } catch {
    return null;
  }
}

function findVerdict(reply: string): { verdict: "clean" | "issues"; index: number } | null {
  const lines = reply.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = (lines[index] ?? "").trim();
    const match = /^[`*_]*(CLEAN|ISSUES)[`*_]*$/.exec(line);
    if (match?.[1] === "CLEAN") return { verdict: "clean", index };
    if (match?.[1] === "ISSUES") return { verdict: "issues", index };
  }
  return null;
}

function parseVerdict(reply: string): "clean" | "issues" | "malformed" {
  return findVerdict(reply)?.verdict ?? "malformed";
}

function extractJobSummary(reply: string): string | null {
  const verdict = findVerdict(reply);
  if (verdict?.verdict !== "clean") return null;
  const lines = reply.split(/\r?\n/);
  let start = -1;
  for (let index = verdict.index - 1; index >= 0; index -= 1) {
    if (/^[`*_]*JOB SUMMARY[`*_]*$/i.test((lines[index] ?? "").trim())) {
      start = index;
      break;
    }
  }
  if (start < 0) return null;
  const body = lines.slice(start + 1, verdict.index);
  if ((body[0] ?? "").trim().startsWith("```")) body.shift();
  if ((body.at(-1) ?? "").trim().startsWith("```")) body.pop();
  const summary = body.join("\n").trim();
  return summary.length > 0 ? summary : null;
}

function checkpointMessage(queue: JobQueue, job: JobEntry, summary: string): string {
  const prefix = `qa(${queue.run_id}/${job.name})`;
  const [subject = "", ...body] = summary.split(/\r?\n/);
  const rest = body.join("\n").trim();
  const base = job.base_commit ? `\n\nBase: ${shortSha(job.base_commit)}` : "";
  return `${prefix}: ${subject.trim()}${rest ? `\n\n${rest}` : ""}${base}`;
}

function writePromptFile(prompt: string): { file: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "qa-prompt-"));
  const file = join(dir, "prompt.md");
  writeFileSync(file, prompt, "utf8");
  return {
    file,
    cleanup: () => {
      try {
        removeDir(dir);
      } catch {
        return;
      }
    },
  };
}

async function createJobWorktree(
  root: string,
  queue: JobQueue,
  job: JobEntry,
  baseCommit: string,
): Promise<void> {
  await worktreeRemove(root, job.worktree);
  await branchDelete(root, job.branch);
  await worktreeAdd(root, job.worktree, job.branch, baseCommit);
  job.base_commit = baseCommit;
  job.phase = "qa";
  job.round = 1;
  job.qa_session_id = null;
  job.writer_session_id = null;
  job.commit = null;
  saveQueue(root, queue);
}

async function removeRunArtifacts(root: string, queue: JobQueue): Promise<void> {
  for (const job of [...queue.jobs].reverse()) {
    await worktreeRemove(root, job.worktree);
    await branchDelete(root, job.branch);
  }
  await worktreePrune(root);
  for (const branch of await listBranches(root, `qa/${queue.run_id}`)) {
    await branchDelete(root, branch);
  }
}

async function destroyRun(root: string, queue: JobQueue): Promise<void> {
  await removeRunArtifacts(root, queue);
  purgeRun(root, queue.run_id);
}

function printPlan(config: QaConfig, jobs: ResolvedJob[], maxRounds: number): void {
  console.log(`Config: ${config.basePath}`);
  if (config.targetPath) console.log(`Target override: ${config.targetPath}`);
  console.log(`Max rounds per job: ${maxRounds}`);
  console.log("Plan:");
  for (const [position, job] of jobs.entries()) {
    console.log(`  ${position + 1}. ${job.name}  ${job.description}`);
    console.log(`     critic: ${job.qa_harness.name}`);
    console.log(`     writer: ${job.writer_harness.name}`);
    if (job.references.length > 0) {
      console.log(`     skills: ${job.references.map((reference) => reference.name).join(", ")}`);
    }
  }
}

export async function cmdInit(args: ParsedArgs): Promise<number> {
  const currentRoot = await gitRoot(process.cwd());
  const root = await mainWorktreeRoot(process.cwd());
  if (currentRoot !== root) throw new QaError("Start runs from the main checkout, not a linked worktree.");

  const config = loadConfig(root);
  const jobSpec = flagString(args, "jobs");
  assert(jobSpec !== undefined, 'Missing --jobs. Example: qa init --jobs "2,1,4" --max-rounds 3');
  const maxRounds = parseIntFlag(args, "max-rounds");
  assert(maxRounds !== undefined && maxRounds >= 1, "--max-rounds is required and must be at least 1");

  const plannedJobs = resolveJobs(config, parseJobOrder(jobSpec));
  if (flagBool(args, "dry-run")) {
    printPlan(config, plannedJobs, maxRounds);
    console.log("\nDry run only. Nothing created.");
    return 0;
  }

  assert(await hasCommits(root), "The repo has no commits yet; commit something first.");
  const branch = await currentBranch(root);
  if (!branch && !flagBool(args, "allow-detached")) {
    throw new QaError("Detached HEAD. Check out a feature branch (or pass --allow-detached).");
  }
  if (await hasUnmerged(root)) throw new QaError("Resolve unmerged files before starting a run.");
  if (await isDirty(root)) throw new QaError("Working tree is dirty. Commit or stash first; runs start from a clean HEAD.");
  if (await isQaStateTracked(root)) {
    throw new QaError("QA state is tracked in Git. Untrack .qa/runs, .qa/lock, and .qa/inflight.json before running.");
  }

  ensureQaScaffold(root);
  const runId = makeRunId();
  const lock = acquireLock(root, runId);
  let queue: JobQueue | null = null;
  try {
    const userHead = await headSha(root);
    ensureRunDir(root, runId);
    queue = {
      version: 2,
      run_id: runId,
      status: "running",
      created_at: isoNow(),
      updated_at: isoNow(),
      repo_root: root,
      repo_name: basename(root),
      user_branch: branch || "HEAD",
      user_head: userHead,
      max_rounds: maxRounds,
      jobs: plannedJobs.map((job) => ({
        name: job.name,
        description: job.description,
        phase: "pending",
        round: 1,
        qa_session_id: null,
        writer_session_id: null,
        branch: `qa/${runId}/${job.name}`,
        worktree: join(runDir(root, runId), `wt-${job.name}`),
        base_commit: null,
        commit: null,
      })),
    };
    saveQueue(root, queue);
    const firstJob = queue.jobs[0];
    assert(firstJob !== undefined, "Run needs at least one job");
    await createJobWorktree(root, queue, firstJob, userHead);

    console.log(`[qa] run ${runId} on ${queue.repo_name} (${queue.user_branch})`);
    console.log(`[qa] ${queue.jobs.length} job(s), max ${maxRounds} round(s) each`);
    for (const job of queue.jobs) console.log(`   ${job.name}: ${job.phase}  ${job.worktree}`);
    console.log(`\n[qa] start the queue: qa run --run ${runId}`);
    return 0;
  } catch (error) {
    if (queue) {
      try {
        await destroyRun(root, queue);
      } catch (cleanupError) {
        console.error(`[qa] cleanup after failed init failed: ${describeError(cleanupError)}`);
      }
    }
    throw error;
  } finally {
    lock.release();
  }
}

function firstIncompleteJob(queue: JobQueue): JobEntry | null {
  return queue.jobs.find((job) => job.phase !== "done") ?? null;
}

function haltRun(root: string, queue: JobQueue, reason: string): false {
  queue.status = "halted";
  queue.halt_reason = reason;
  saveQueue(root, queue);
  console.error(`[qa] halted: ${reason}`);
  return false;
}

async function invokeWorker(
  root: string,
  queue: JobQueue,
  job: JobEntry,
  harness: ResolvedHarness,
  role: Role,
  prompt: string,
  resume: boolean,
  live: LivePage | null,
): Promise<{ ok: boolean; reply: string; stderr: string; sessionId: string | null; exitCode: number; timedOut: boolean }> {
  const storedSession = role === "qa" ? job.qa_session_id : job.writer_session_id;
  if (resume) {
    if (!storedSession) {
      const hint = harness.session_id_regex
        ? `${harness.name} did not print a session id matching session_id_regex`
        : `Add ${harness.name}.session_id_regex`;
      throw new QaError(`No ${role} session id for "${job.name}" round ${job.round}. ${hint}.`);
    }
    if (!harness.resume) {
      throw new QaError(
        `Harness "${harness.name}" has no resume template; every turn after the first must resume.`,
      );
    }
  }
  const sessionId = resume ? storedSession : null;
  const promptFile = writePromptFile(prompt);
  let pid = 0;
  try {
    const result = await runTurn(
      {
        harness,
        promptFile: promptFile.file,
        worktree: job.worktree,
        runId: queue.run_id,
        job: job.name,
        role,
        sessionId,
        timeoutMinutes: harness.timeout_minutes,
      },
      {
        onSpawn: ({ pid: childPid, pgid }) => {
          pid = childPid;
          addInflightAgent(root, {
            pid: childPid,
            pgid,
            loop_pid: process.pid,
            run_id: queue.run_id,
            job: job.name,
            role,
            harness: harness.name,
            session_id: sessionId,
            worktree: job.worktree,
            started_at: isoNow(),
          });
          live?.publish({
            job: job.name,
            role,
            kind: "spawn",
            text: `${harness.name} pid ${childPid}`,
          });
        },
        onSession: (found) => {
          if (pid > 0) updateInflightAgent(root, pid, { session_id: found });
          live?.publish({ job: job.name, role, kind: "session", text: found });
        },
        onOutput: (stream, text) => {
          live?.publish({ job: job.name, role, kind: stream, text });
        },
      },
    );
    const effectiveSession = result.sessionId ?? storedSession;
    if (role === "qa") job.qa_session_id = effectiveSession;
    else job.writer_session_id = effectiveSession;
    saveQueue(root, queue);
    if (pid > 0 && result.sessionId) updateInflightAgent(root, pid, { session_id: result.sessionId });
    live?.publish({
      job: job.name,
      role,
      kind: result.exitCode === 0 && !result.timedOut ? "exit" : "failed",
      text: result.timedOut ? `timed out after ${harness.timeout_minutes}m` : `exit ${result.exitCode}`,
    });
    return {
      ok: result.exitCode === 0 && !result.timedOut,
      reply: result.reply,
      stderr: result.stderr,
      sessionId: effectiveSession,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
    };
  } finally {
    promptFile.cleanup();
    if (pid > 0) removeInflightAgent(root, pid);
  }
}

async function checkpointJob(
  root: string,
  queue: JobQueue,
  job: JobEntry,
  summary: string,
  live: LivePage | null,
): Promise<void> {
  const commit = await commitAll(job.worktree, checkpointMessage(queue, job, summary));
  job.commit = commit;
  job.phase = "done";

  const nextJob = nextPendingJob(queue);
  if (nextJob) {
    await createJobWorktree(root, queue, nextJob, commit);
    console.log(`[qa] checkpointed ${job.name} @ ${shortSha(commit)}; next: ${nextJob.name}`);
    live?.publish({
      job: job.name,
      kind: "checkpoint",
      text: `checkpointed @ ${shortSha(commit)}; next: ${nextJob.name}`,
    });
  } else {
    queue.status = "completed";
    delete queue.halt_reason;
    saveQueue(root, queue);
    console.log(`[qa] checkpointed ${job.name} @ ${shortSha(commit)}; run complete`);
    live?.publish({
      job: job.name,
      kind: "checkpoint",
      text: `checkpointed @ ${shortSha(commit)}; run complete`,
    });
  }
}

async function runJob(
  root: string,
  config: QaConfig,
  queue: JobQueue,
  job: JobEntry,
  live: LivePage | null,
): Promise<boolean> {
  const planned = resolveJobByName(config, job.name);
  let criticHasRun = false;
  let writerHasRun = false;
  let lastWriterReply: string | null = null;

  try {
    while (true) {
      job.phase = "qa";
      saveQueue(root, queue);
      console.log(`[qa] ${job.name}: critic round ${job.round}`);
      live?.publish({ job: job.name, role: "qa", kind: "round", text: `critic round ${job.round}` });
      const criticPrompt = criticHasRun && lastWriterReply !== null
        ? followupPrompt("qa", lastWriterReply)
        : firstTurnPrompt(planned, "qa", job.worktree, job.base_commit, lastWriterReply);
      const critic = await invokeWorker(
        root,
        queue,
        job,
        planned.qa_harness,
        "qa",
        criticPrompt,
        criticHasRun,
        live,
      );
      criticHasRun = true;
      if (!critic.ok) {
        if (critic.stderr) console.error(critic.stderr);
        live?.publish({
          job: job.name,
          role: "qa",
          kind: "halt",
          text: `critic exited ${critic.exitCode}${critic.timedOut ? " (timeout)" : ""}`,
        });
        return haltRun(
          root,
          queue,
          `critic exited ${critic.exitCode}${critic.timedOut ? " (timeout)" : ""} for ${job.name} round ${job.round}`,
        );
      }

      let criticReply = critic.reply;
      let verdict = parseVerdict(criticReply);
      let summary = verdict === "clean" ? extractJobSummary(criticReply) : null;
      const retryReason = verdict === "malformed"
        ? "malformed critic verdict"
        : verdict === "clean" && summary === null
          ? "clean critic verdict without JOB SUMMARY"
          : null;
      if (retryReason !== null) {
        console.error(`[qa] ${job.name}: ${retryReason}; one retry`);
        live?.publish({ job: job.name, role: "qa", kind: "verdict", text: `${retryReason}; one retry` });
        const retry = await invokeWorker(
          root,
          queue,
          job,
          planned.qa_harness,
          "qa",
          malformedVerdictPrompt(),
          true,
          live,
        );
        if (!retry.ok) {
          if (retry.stderr) console.error(retry.stderr);
          live?.publish({
            job: job.name,
            role: "qa",
            kind: "halt",
            text: `critic exited ${retry.exitCode}${retry.timedOut ? " (timeout)" : ""} on verdict retry`,
          });
          return haltRun(
            root,
            queue,
            `critic exited ${retry.exitCode}${retry.timedOut ? " (timeout)" : ""} on verdict retry for ${job.name} round ${job.round}`,
          );
        }
        criticReply = retry.reply;
        verdict = parseVerdict(criticReply);
        summary = verdict === "clean" ? extractJobSummary(criticReply) : null;
        if (verdict === "malformed") {
          console.error(criticReply);
          live?.publish({ job: job.name, role: "qa", kind: "halt", text: "malformed after one retry" });
          return haltRun(root, queue, `malformed critic verdict after one retry for ${job.name} round ${job.round}`);
        }
        if (verdict === "clean" && summary === null) {
          console.error(criticReply);
          live?.publish({ job: job.name, role: "qa", kind: "halt", text: "missing JOB SUMMARY after one retry" });
          return haltRun(root, queue, `missing JOB SUMMARY after one retry for ${job.name} round ${job.round}`);
        }
      }
      live?.publish({ job: job.name, role: "qa", kind: "verdict", text: verdict });

      if (verdict === "clean") {
        if (summary === null) {
          return haltRun(root, queue, `missing JOB SUMMARY for ${job.name} round ${job.round}`);
        }
        await checkpointJob(root, queue, job, summary, live);
        return true;
      }

      if (job.round > queue.max_rounds) {
        console.error(criticReply);
        live?.publish({
          job: job.name,
          role: "qa",
          kind: "halt",
          text: `max rounds (${queue.max_rounds}) reached with open issues`,
        });
        return haltRun(
          root,
          queue,
          `max rounds (${queue.max_rounds}) reached with open issues for ${job.name}`,
        );
      }

      job.phase = "writer";
      saveQueue(root, queue);
      console.log(`[qa] ${job.name}: writer round ${job.round}`);
      live?.publish({ job: job.name, role: "writer", kind: "round", text: `writer round ${job.round}` });
      const writerPrompt = writerHasRun
        ? followupPrompt("writer", criticReply)
        : firstTurnPrompt(planned, "writer", job.worktree, job.base_commit, criticReply);
      const writer = await invokeWorker(
        root,
        queue,
        job,
        planned.writer_harness,
        "writer",
        writerPrompt,
        writerHasRun,
        live,
      );
      writerHasRun = true;
      if (!writer.ok) {
        if (writer.stderr) console.error(writer.stderr);
        live?.publish({
          job: job.name,
          role: "writer",
          kind: "halt",
          text: `writer exited ${writer.exitCode}${writer.timedOut ? " (timeout)" : ""}`,
        });
        return haltRun(
          root,
          queue,
          `writer exited ${writer.exitCode}${writer.timedOut ? " (timeout)" : ""} for ${job.name} round ${job.round}`,
        );
      }
      lastWriterReply = writer.reply;
      job.round += 1;
      job.phase = "qa";
      saveQueue(root, queue);
    }
  } catch (error) {
    const reason = describeError(error);
    live?.publish({ job: job.name, kind: "halt", text: reason });
    return haltRun(root, queue, reason);
  }
}

async function restartActiveJob(root: string, queue: JobQueue): Promise<JobEntry | null> {
  const job = firstIncompleteJob(queue);
  if (!job) return null;
  const done = lastDoneJob(queue);
  const baseCommit = job.base_commit ?? done?.commit ?? queue.user_head;
  await createJobWorktree(root, queue, job, baseCommit);
  return job;
}

async function executeRun(root: string, queue: JobQueue, live: LivePage | null): Promise<number> {
  const config = loadConfig(root);
  let job = firstIncompleteJob(queue);
  if (!job) {
    queue.status = "completed";
    delete queue.halt_reason;
    saveQueue(root, queue);
    console.log("[qa] run complete");
    live?.publish({ kind: "complete", text: "run complete" });
    return 0;
  }
  console.log(`[qa] restarting ${job.name} from scratch`);
  live?.publish({ job: job.name, kind: "restart", text: "restarting from scratch" });
  job = await restartActiveJob(root, queue);
  assert(job !== null, "No active job");
  while (job !== null) {
    const ok = await runJob(root, config, queue, job, live);
    if (!ok) return 1;
    job = firstIncompleteJob(queue);
  }
  return 0;
}

function killLocalChildren(root: string): void {
  const state = loadInflight(root);
  const mine = state.agents.filter((agent) => agent.loop_pid === process.pid);
  for (const agent of mine) signalProcessGroup(agent.pid, "SIGTERM");
  if (state.loop?.pid === process.pid) state.loop = null;
  state.agents = state.agents.filter((agent) => agent.loop_pid !== process.pid);
  saveInflight(root, state);
}

export async function cmdRun(args: ParsedArgs): Promise<number> {
  const root = await repoRoot();
  const queue = resolveQueue(root, flagString(args, "run"));
  if (queue.status === "applied" || queue.status === "cleaned") {
    throw new QaError(`Run ${queue.run_id} is ${queue.status}; start a new run instead.`);
  }
  if (queue.status === "completed") {
    console.log(`[qa] run ${queue.run_id} is already complete`);
    return 0;
  }

  ensureQaScaffold(root);
  const lock = acquireLock(root, queue.run_id);
  let cleanedUp = false;
  let signalCode: number | null = null;
  let live: LivePage | null = null;

  const onSignal = (signal: NodeJS.Signals): void => {
    if (signalCode !== null) return;
    signalCode = signal === "SIGINT" ? 130 : 143;
    killLocalChildren(root);
    queue.status = "halted";
    queue.halt_reason = `killed by ${signal}`;
    try {
      saveQueue(root, queue);
    } catch {
      // Best effort; the lock and inflight cleanup still run.
    }
    lock.release();
    cleanedUp = true;
    process.exit(signalCode);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    const state = pruneInflight(root);
    const oldAgents = state.agents.filter((agent) => agent.run_id === queue.run_id);
    const oldLoop = state.loop && state.loop.run_id === queue.run_id ? state.loop : null;
    if (oldAgents.length > 0 || oldLoop) {
      await terminateInflight(oldAgents, oldLoop);
      const current = loadInflight(root);
      const killedPids = new Set(oldAgents.map((agent) => agent.pid));
      saveInflight(root, {
        version: 1,
        loop: oldLoop && current.loop?.pid === oldLoop.pid ? null : current.loop,
        agents: current.agents.filter((agent) => !killedPids.has(agent.pid)),
      });
    }

    setInflightLoop(root, { pid: process.pid, run_id: queue.run_id, started_at: isoNow() });
    queue.status = "running";
    delete queue.halt_reason;
    saveQueue(root, queue);
    live = await startLivePage({
      root,
      getQueue: () => queue,
      onKill: async (job) => await killMatchingInflight(root, queue.run_id, job, false),
    });
    console.log(`[qa] live: ${live.url}`);
    live.publish({ kind: "run", text: `run ${queue.run_id} started on ${queue.user_branch}` });
    return await executeRun(root, queue, live);
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    if (live) {
      try {
        await live.close();
      } catch (error) {
        console.error(`[qa] live page close failed: ${describeError(error)}`);
      }
    }
    if (!cleanedUp) {
      const state = loadInflight(root);
      if (state.loop?.pid === process.pid) state.loop = null;
      state.agents = state.agents.filter((agent) => agent.loop_pid !== process.pid);
      saveInflight(root, state);
      lock.release();
    }
  }
}

export async function cmdInflight(args: ParsedArgs): Promise<number> {
  const root = await repoRoot();
  const state = pruneInflight(root);
  const loop = state.loop ? { ...state.loop, alive: pidAlive(state.loop.pid) } : null;
  const agents = state.agents.map((agent) => ({ ...agent, alive: pidAlive(agent.pid) }));
  if (flagBool(args, "json")) {
    console.log(JSON.stringify({ version: 1, loop, agents }, null, 2));
    return 0;
  }
  if (!loop && agents.length === 0) {
    console.log("No inflight QA processes.");
    return 0;
  }
  if (loop) console.log(`loop: pid ${loop.pid}  run ${loop.run_id}  started ${loop.started_at}`);
  for (const agent of agents) {
    console.log(
      `agent: pid ${agent.pid}  run ${agent.run_id}  job ${agent.job}  role ${agent.role}  harness ${agent.harness}  session ${agent.session_id ?? "-"}`,
    );
  }
  return 0;
}

async function killMatchingInflight(
  root: string,
  runFilter: string | undefined,
  jobFilter: string | undefined,
  killLoop: boolean,
): Promise<LiveKillResult> {
  const state = pruneInflight(root);
  const matchesRun = (runId: string): boolean => runFilter === undefined || runId.startsWith(runFilter);
  const agents: InflightAgent[] = state.agents.filter(
    (agent) => matchesRun(agent.run_id) && (jobFilter === undefined || agent.job === jobFilter),
  );
  const loop: InflightLoop | null =
    killLoop && !jobFilter && state.loop && matchesRun(state.loop.run_id) ? state.loop : null;
  await terminateInflight(agents, loop);

  const killedPids = new Set(agents.map((agent) => agent.pid));
  const current = loadInflight(root);
  const nextAgents = current.agents.filter((agent) => !killedPids.has(agent.pid));
  const nextLoop = loop && current.loop?.pid === loop.pid ? null : current.loop;
  saveInflight(root, { version: 1, loop: nextLoop, agents: nextAgents });

  return {
    ok: agents.length > 0 || loop !== null,
    killed_agents: agents.map((agent) => ({ pid: agent.pid, job: agent.job, role: agent.role })),
    killed_loop: loop ? { pid: loop.pid, run_id: loop.run_id } : null,
  };
}

export async function cmdKill(args: ParsedArgs): Promise<number> {
  const root = await repoRoot();
  const runFilter = flagString(args, "run");
  const jobFilter = flagString(args, "job");
  const result = await killMatchingInflight(root, runFilter, jobFilter, true);

  if (flagBool(args, "json")) {
    console.log(JSON.stringify(result, null, 2));
  } else if (!result.ok) {
    console.log("No matching inflight QA processes.");
  } else {
    for (const agent of result.killed_agents) {
      console.log(`[qa] killed ${agent.job} ${agent.role} pid ${agent.pid}`);
    }
    if (result.killed_loop) {
      console.log(`[qa] killed loop pid ${result.killed_loop.pid} run ${result.killed_loop.run_id}`);
    }
  }
  return 0;
}

function printQueue(queue: JobQueue): void {
  console.log(`Run: ${queue.run_id}`);
  console.log(`Status: ${queue.status}`);
  if (queue.halt_reason) console.log(`Halt: ${queue.halt_reason}`);
  console.log(`Repo: ${queue.repo_root} (${queue.user_branch})`);
  console.log(`Head: ${shortSha(queue.user_head)}   Max rounds: ${queue.max_rounds}`);
  console.log("");
  for (const job of queue.jobs) {
    const commit = job.commit ? shortSha(job.commit) : "-";
    const qaSession = job.qa_session_id ?? "-";
    const writerSession = job.writer_session_id ?? "-";
    console.log(
      `${job.name.padEnd(18)} ${job.phase.padEnd(8)} round ${job.round}  commit ${commit}  critic ${qaSession}  writer ${writerSession}`,
    );
    console.log(`   branch:   ${job.branch}`);
    console.log(`   worktree: ${job.worktree}`);
  }
  console.log("");
  if (queue.status === "running" || queue.status === "halted") {
    console.log(`Run/restart queue: qa run --run ${queue.run_id}`);
  }
  if (queue.status === "halted") console.log("Restart resets the incomplete job from its base; completed jobs stay done.");
  if (queue.status === "completed") {
    console.log(`Review: qa diff`);
    console.log(`Apply:  qa apply`);
  }
  if (queue.status === "applied") console.log("Cleanup: qa cleanup");
}

export async function cmdStatus(args: ParsedArgs): Promise<number> {
  const root = await repoRoot();
  const queue = resolveQueue(root, flagString(args, "run"));
  if (flagBool(args, "json")) {
    console.log(JSON.stringify(queue, null, 2));
    return 0;
  }
  printQueue(queue);
  return 0;
}

function commitForJob(queue: JobQueue, ref: string): string {
  if (ref === "0" || ref === "base") return queue.user_head;
  const job = findJob(queue, ref);
  if (!job.commit) throw new QaError(`Job "${job.name}" is ${job.phase}; no checkpoint to diff`);
  return job.commit;
}

async function runGitStream(cwd: string, gitArgs: string[]): Promise<number> {
  const result = await exec("git", gitArgs, { cwd, stream: true });
  return result.code;
}

export async function cmdDiff(args: ParsedArgs): Promise<number> {
  const root = await repoRoot();
  const queue = resolveQueue(root, flagString(args, "run"));
  const toRef = flagString(args, "to") ?? lastDoneJob(queue)?.name;
  assert(toRef !== undefined, "No checkpointed job to diff yet.");
  const fromRef = flagString(args, "from") ?? "0";
  const fromCommit = commitForJob(queue, fromRef);
  const toCommit = commitForJob(queue, toRef);
  if (fromCommit === toCommit) {
    console.log("No diff.");
    return 0;
  }
  const gitArgs = ["--no-pager", "diff"];
  if (!flagBool(args, "patch")) gitArgs.push("--stat");
  gitArgs.push(fromCommit, toCommit);
  if (!flagBool(args, "quiet")) console.log(`# ${queue.run_id}: ${fromRef}..${toRef}`);
  return await runGitStream(root, gitArgs);
}

export async function cmdApply(args: ParsedArgs): Promise<number> {
  const root = await repoRoot();
  const queue = resolveQueue(root, flagString(args, "run"));
  if (queue.status === "cleaned") throw new QaError("This run was cleaned up.");
  const toJob = flagString(args, "to") ?? lastDoneJob(queue)?.name;
  assert(toJob !== undefined, "No checkpointed job to apply.");
  const targetJob = findJob(queue, toJob);
  assert(targetJob.commit !== null, `Job "${targetJob.name}" has no commit`);
  if (queue.status === "applied" && !flagBool(args, "force")) {
    throw new QaError("This run is already marked applied. Use --force to apply again.");
  }

  const branch = await currentBranch(root);
  const head = await headSha(root);
  if (!flagBool(args, "force")) {
    if (queue.user_branch !== "HEAD") {
      assert(
        branch === queue.user_branch,
        `Current branch is "${branch || "detached"}", expected "${queue.user_branch}". Pass --force to override.`,
      );
    }
    assert(
      head === queue.user_head,
      `HEAD moved since the run started (${shortSha(head)} vs ${shortSha(queue.user_head)}). Pass --force or start a new run.`,
    );
  }

  const lock = acquireLock(root, queue.run_id);
  try {
    const patchName = `apply-${toJob}.patch`;
    const patchFile = join(runDir(root, queue.run_id), patchName);
    const patchBytes = await writeDiff(root, queue.user_head, targetJob.commit, patchFile);
    if (patchBytes === 0) {
      if (flagBool(args, "dry-run")) {
        console.log("[qa] checkpoint has no diff; nothing to apply.");
        return 0;
      }
      queue.status = "applied";
      queue.apply = { to_job: toJob, applied_at: isoNow(), patch: patchName, files: 0 };
      saveQueue(root, queue);
      console.log("[qa] checkpoint has no diff; marked applied.");
      return 0;
    }
    const files = await diffFiles(root, queue.user_head, targetJob.commit);
    await applyPatch(root, patchFile, { check: true });
    if (flagBool(args, "dry-run")) {
      console.log(`[qa] patch checks clean: ${files.length} file(s), job ${toJob}`);
      console.log("[qa] dry run only. Nothing applied.");
      return 0;
    }
    await applyPatch(root, patchFile, { threeWay: flagBool(args, "3way") });
    queue.status = "applied";
    queue.apply = { to_job: toJob, applied_at: isoNow(), patch: patchName, files: files.length };
    saveQueue(root, queue);
    console.log(`[qa] applied ${files.length} file(s) onto ${queue.user_branch}.`);
    console.log("[qa] changes are unstaged and uncommitted. Review and commit them yourself.");
    return 0;
  } finally {
    lock.release();
  }
}

export async function cmdCleanup(args: ParsedArgs): Promise<number> {
  const root = await repoRoot();
  const queue = resolveQueue(root, flagString(args, "run"));
  if (queue.status !== "applied" && !flagBool(args, "force")) {
    throw new QaError(`Run is ${queue.status}, not applied. Apply it first, or pass --force to discard.`);
  }

  const lock = acquireLock(root, queue.run_id);
  try {
    await removeRunArtifacts(root, queue);
    if (flagBool(args, "keep-artifacts")) {
      queue.status = "cleaned";
      saveQueue(root, queue);
      console.log(`[qa] removed worktrees and branches; kept job-queue.json in ${runDir(root, queue.run_id)}`);
    } else {
      purgeRun(root, queue.run_id);
      console.log(`[qa] removed worktrees, branches, and run artifacts for ${queue.run_id}`);
    }
    return 0;
  } finally {
    lock.release();
  }
}

export async function cmdList(args: ParsedArgs): Promise<number> {
  const root = await optionalRepoRoot();
  const config = loadConfig(root);
  const jobs = registrySummary();
  if (flagBool(args, "json")) {
    console.log(
      JSON.stringify(
        {
          config: config.basePath,
          target: config.targetPath,
          defaults: config.defaults,
          harnesses: Object.keys(config.harnesses),
          jobs,
        },
        null,
        2,
      ),
    );
    return 0;
  }
  console.log(`Config: ${config.basePath}`);
  if (config.targetPath) console.log(`Target override: ${config.targetPath}`);
  console.log(`Default critic harness: ${config.defaults.qa_harness}`);
  console.log(`Default writer harness: ${config.defaults.writer_harness}`);
  console.log("");
  for (const job of jobs) {
    console.log(`${job.index}. ${job.name.padEnd(20)} ${job.description}`);
    if (job.error) console.log(`   error: ${job.error}`);
  }
  console.log("");
  console.log('Order a run by index: qa init --jobs "2,1,4" --max-rounds 3');
  return 0;
}

async function execWhich(binary: string): Promise<boolean> {
  const result = await exec("sh", ["-c", `command -v ${shellQuote(binary)}`], {
    cwd: process.cwd(),
    quiet: true,
  });
  return result.code === 0;
}

export async function cmdDoctor(args: ParsedArgs): Promise<number> {
  const root = await optionalRepoRoot();
  const errors: string[] = [];
  const warnings: string[] = [];
  let config: QaConfig | null = null;
  try {
    config = loadConfig(root);
  } catch (error) {
    errors.push(describeError(error));
  }

  const singleTurnHarnesses: string[] = [];
  if (config) {
    if (config.targetPath) warnings.push(`target override active: ${config.targetPath}`);
    const names = listJobNames();
    if (names.length === 0) errors.push("no jobs found under jobs/");
    for (const [index, name] of names.entries()) {
      try {
        resolveJobByName(config, name);
      } catch (error) {
        errors.push(`${index + 1}. ${name}: ${describeError(error)}`);
      }
    }
    for (const [name, harness] of Object.entries(config.harnesses)) {
      const binary = harness.launch[0] ?? "";
      if (!binary || binary.includes("{")) {
        errors.push(`harness ${name}: bad launch command`);
        continue;
      }
      if (isAbsolute(binary)) {
        if (!existsSync(binary)) warnings.push(`harness ${name}: missing ${binary}`);
      } else if (!(await execWhich(binary))) {
        warnings.push(`harness ${name}: "${binary}" not on PATH`);
      }
      if (harness.resume === undefined) singleTurnHarnesses.push(name);
    }
    if (singleTurnHarnesses.length > 0) {
      warnings.push(`resume template not configured (cannot continue a session): ${singleTurnHarnesses.join(", ")}`);
    }
  }

  if (root) {
    if (!(await hasCommits(root))) errors.push("repo has no commits");
    if (!(await currentBranch(root))) warnings.push("detached HEAD; runs need a branch");
    if (await hasUnmerged(root)) errors.push("unmerged files present");
    if (await isQaStateTracked(root)) errors.push(".qa/runs, .qa/lock, or .qa/inflight.json is tracked");
    if (await isDirty(root)) warnings.push("working tree is dirty; init requires a clean tree");
  } else {
    errors.push("not inside a Git repository");
  }

  if (flagBool(args, "json")) {
    console.log(JSON.stringify({ ok: errors.length === 0, errors, warnings }, null, 2));
  } else {
    console.log(`qa home: ${toolRoot()}`);
    console.log(`config: ${baseConfigPath()}`);
    if (root) console.log(`target config: ${targetConfigPath(root)}`);
    for (const warning of warnings) console.log(`warn: ${warning}`);
    for (const error of errors) console.log(`error: ${error}`);
    console.log(errors.length === 0 ? "doctor: ok" : `doctor: ${errors.length} error(s)`);
  }
  return errors.length === 0 ? 0 : 1;
}

export async function cmdConfig(args: ParsedArgs): Promise<number> {
  const root = await optionalRepoRoot();
  const config = loadConfig(root);
  if (flagBool(args, "json")) {
    console.log(JSON.stringify(config, null, 2));
    return 0;
  }
  console.log(`qa home: ${toolRoot()}`);
  console.log(`base config: ${config.basePath}`);
  console.log(`target config: ${config.targetPath ?? "(none)"}`);
  console.log(`default critic harness: ${config.defaults.qa_harness}`);
  console.log(`default writer harness: ${config.defaults.writer_harness}`);
  console.log(`jobs: ${listJobNames().join(", ")}`);
  return 0;
}

export function cmdHelp(): number {
  console.log(`qa — critic/writer QA runner

Usage:
  qa list [--json]
  qa doctor [--json]
  qa init --jobs "2,1,4" --max-rounds 3 [--dry-run] [--allow-detached]
  qa run [--run <id>]
  qa status [--run <id>] [--json]
  qa inflight [--json]
  qa kill [--run <id>] [--job <name>] [--json]
  qa diff [--run <id>] [--from <job|0>] [--to <job>] [--patch] [--quiet]
  qa apply [--run <id>] [--to <job>] [--dry-run] [--force] [--3way]
  qa cleanup [--run <id>] [--force] [--keep-artifacts]
  qa config [--json]

Persisted per repo: the job queue and the inflight PID list. There is no transcript log.
Temporary branches: qa/<run_id>/<job>.
`);
  return 0;
}

export function cmdVersion(): number {
  const pkg = readJson<{ version?: string }>(join(toolRoot(), "package.json"));
  console.log(pkg.version ?? "unknown");
  return 0;
}
