import { existsSync } from "node:fs";
import { basename, isAbsolute, join, resolve as resolvePath } from "node:path";
import {
  baseConfigPath,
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
import type { JobEntry, JobQueue, QaConfig, ResolvedJob, Role } from "./types.ts";
import {
  QaError,
  assert,
  describeError,
  exec,
  flagBool,
  flagString,
  isoNow,
  makeRunId,
  pathExists,
  readJson,
  shellQuote,
  shortSha,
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
    console.log(`     qa:     ${job.qa_harness.name}`);
    console.log(`     writer: ${job.writer_harness.name}`);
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

  const plannedJobs = resolveJobs(config, parseJobOrder(jobSpec, config));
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
    throw new QaError("QA state is tracked in Git. Untrack .qa/runs and .qa/lock before running.");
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
      jobs: plannedJobs.map((job, position) => ({
        name: job.name,
        description: job.description,
        phase: position === 0 ? "qa" : "pending",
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
    console.log(`\n[qa] first turn: qa turn --job ${firstJob.name} --role qa --message-file <file>`);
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

function resolvePromptFile(args: ParsedArgs): string {
  const messageFile = flagString(args, "message-file");
  assert(messageFile !== undefined, "--message-file is required");
  const promptFile = isAbsolute(messageFile) ? messageFile : resolvePath(process.cwd(), messageFile);
  assert(pathExists(promptFile), `Message file not found: ${promptFile}`);
  return promptFile;
}

function parseRole(args: ParsedArgs): Role {
  const role = flagString(args, "role");
  assert(role === "qa" || role === "writer", '--role must be "qa" or "writer"');
  return role;
}

export async function cmdTurn(args: ParsedArgs): Promise<number> {
  const root = await repoRoot();
  const queue = resolveQueue(root, flagString(args, "run"));
  if (queue.status === "applied" || queue.status === "cleaned") {
    throw new QaError(`Run ${queue.run_id} is ${queue.status}; start a new run instead.`);
  }
  const jobName = flagString(args, "job");
  assert(jobName !== undefined, "--job is required");
  const role = parseRole(args);
  const promptFile = resolvePromptFile(args);

  const job = findJob(queue, jobName);
  if (job.phase === "pending") throw new QaError(`Job "${job.name}" is pending; checkpoint the previous job first.`);
  if (job.phase === "done") throw new QaError(`Job "${job.name}" is done; start the next job.`);
  assert(job.phase === role, `Job "${job.name}" is in ${job.phase}; expected the ${job.phase} turn.`);

  const config = loadConfig(root);
  const planned = resolveJobByName(config, job.name);
  const harness = role === "qa" ? planned.qa_harness : planned.writer_harness;
  const storedSession = role === "qa" ? job.qa_session_id : job.writer_session_id;
  const forceNew = flagBool(args, "new");
  const requestedSession = forceNew ? null : (flagString(args, "session") ?? storedSession);
  if (!requestedSession && !forceNew && job.round > 1) {
    if (harness.resume === null) {
      throw new QaError(
        `Harness "${harness.name}" has no resume template; every turn after the first must resume. Add one or use --new.`,
      );
    }
    throw new QaError(
      `No ${role} session id for "${job.name}" round ${job.round}. Save it with qa session or add ${harness.name}.session_id_regex.`,
    );
  }

  const result = await runTurn({
    harness,
    promptFile,
    worktree: job.worktree,
    runId: queue.run_id,
    job: job.name,
    role,
    sessionId: requestedSession,
    timeoutMinutes: harness.timeout_minutes,
  });

  const effectiveSession = result.sessionId ?? requestedSession;
  if (role === "qa") job.qa_session_id = effectiveSession;
  else job.writer_session_id = effectiveSession;

  const workerOk = result.exitCode === 0 && !result.timedOut;
  if (workerOk) {
    if (queue.status === "halted") queue.status = "running";
    if (role === "qa") {
      job.phase = "writer";
    } else {
      job.phase = "qa";
      job.round += 1;
    }
  } else {
    queue.status = "halted";
  }
  saveQueue(root, queue);

  if (flagBool(args, "json")) {
    console.log(
      JSON.stringify(
        {
          ok: workerOk,
          job: job.name,
          role,
          round: job.round,
          phase: job.phase,
          session_id: effectiveSession,
          exit_code: result.exitCode,
          timed_out: result.timedOut,
          reply: result.reply,
          stderr: result.stderr,
        },
        null,
        2,
      ),
    );
  } else {
    process.stdout.write(result.reply);
    if (result.stderr) process.stderr.write(result.stderr);
    if (!workerOk) console.error(`[qa] ${role} exited ${result.exitCode}${result.timedOut ? " (timeout)" : ""}`);
  }
  return workerOk ? 0 : 1;
}

export async function cmdSessionSet(args: ParsedArgs): Promise<number> {
  const root = await repoRoot();
  const queue = resolveQueue(root, flagString(args, "run"));
  const jobName = flagString(args, "job");
  assert(jobName !== undefined, "--job is required");
  const role = parseRole(args);
  const sessionId = flagString(args, "session");
  assert(sessionId !== undefined, "--session is required");

  const job = findJob(queue, jobName);
  if (role === "qa") job.qa_session_id = sessionId;
  else job.writer_session_id = sessionId;
  saveQueue(root, queue);
  console.log(`${job.name} ${role} session: ${sessionId}`);
  return 0;
}

export async function cmdCheckpoint(args: ParsedArgs): Promise<number> {
  const root = await repoRoot();
  const queue = resolveQueue(root, flagString(args, "run"));
  const jobName = flagString(args, "job");
  assert(jobName !== undefined, "--job is required");
  if (queue.status === "halted") throw new QaError("Run is halted; resume the current job before checkpointing.");
  const job = findJob(queue, jobName);
  assert(job.phase === "qa" || job.phase === "writer", `Job "${job.name}" is ${job.phase}; nothing to checkpoint`);
  assert(pathExists(job.worktree), `Worktree missing: ${job.worktree}`);

  const commit = await commitAll(job.worktree, `qa(${queue.run_id}/${job.name}): ${job.name} round ${job.round}`);
  job.commit = commit;
  job.phase = "done";

  const nextJob = nextPendingJob(queue);
  if (nextJob) {
    await createJobWorktree(root, queue, nextJob, commit);
    nextJob.phase = "qa";
    console.log(`[qa] checkpointed ${job.name} @ ${shortSha(commit)}; next: ${nextJob.name}`);
  } else {
    queue.status = "completed";
    console.log(`[qa] checkpointed ${job.name} @ ${shortSha(commit)}; run complete`);
  }
  saveQueue(root, queue);
  return 0;
}

function printQueue(queue: JobQueue): void {
  console.log(`Run: ${queue.run_id}`);
  console.log(`Status: ${queue.status}`);
  console.log(`Repo: ${queue.repo_root} (${queue.user_branch})`);
  console.log(`Head: ${shortSha(queue.user_head)}   Max rounds: ${queue.max_rounds}`);
  console.log("");
  for (const job of queue.jobs) {
    const commit = job.commit ? shortSha(job.commit) : "-";
    const qaSession = job.qa_session_id ?? "-";
    const writerSession = job.writer_session_id ?? "-";
    console.log(
      `${job.name.padEnd(18)} ${job.phase.padEnd(8)} round ${job.round}  commit ${commit}  qa ${qaSession}  writer ${writerSession}`,
    );
    console.log(`   branch:   ${job.branch}`);
    console.log(`   worktree: ${job.worktree}`);
  }
  console.log("");
  if (queue.status === "running") console.log(`Next: qa turn --job <name> --role <qa|writer> --message-file <file>`);
  if (queue.status === "completed") {
    console.log(`Review: qa diff`);
    console.log(`Apply:  qa apply`);
  }
  if (queue.status === "halted") console.log("Resume: read this queue, then continue the current job with its session ids.");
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
  const jobs = registrySummary(config);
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
  console.log(`Default qa harness: ${config.defaults.qa_harness}`);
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
    for (const [index, name] of config.registry.entries()) {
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
    if (await isQaStateTracked(root)) errors.push(".qa/runs or .qa/lock is tracked");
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
  console.log(`default qa harness: ${config.defaults.qa_harness}`);
  console.log(`default writer harness: ${config.defaults.writer_harness}`);
  console.log(`jobs: ${config.registry.join(", ")}`);
  return 0;
}

export function cmdHelp(): number {
  console.log(`qa — critic/writer relay runner

Usage:
  qa list [--json]
  qa doctor [--json]
  qa init --jobs "2,1,4" --max-rounds 3 [--dry-run] [--allow-detached]
  qa turn --job <name> --role qa|writer --message-file <file> [--session <id>] [--new] [--json]
  qa session --job <name> --role qa|writer --session <id>
  qa checkpoint --job <name>
  qa status [--run <id>] [--json]
  qa diff [--run <id>] [--from <job|0>] [--to <job>] [--patch] [--quiet]
  qa apply [--run <id>] [--to <job>] [--dry-run] [--force] [--3way]
  qa cleanup [--run <id>] [--force] [--keep-artifacts]
  qa config [--json]

Only job-queue.json is persisted. Findings and learnings live in the orchestrator's memory.
Temporary branches: qa/<run_id>/<job>.
`);
  return 0;
}

export function cmdVersion(): number {
  const pkg = readJson<{ version?: string }>(join(toolRoot(), "package.json"));
  console.log(pkg.version ?? "unknown");
  return 0;
}
