import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import {
  baseConfigPath,
  loadConfig,
  loadManifest,
  parseJobOrder,
  registrySummary,
  resolvePlan,
  targetConfigPath,
  toolRoot,
  type PlannedStep,
} from "./config.ts";
import {
  addFinding,
  countFindings,
  filterFindings,
  formatFinding,
  readFindings,
  setFindingStatus,
} from "./findings.ts";
import { addLearning, formatLearning, readLearnings } from "./learnings.ts";
import {
  applyPatch,
  branchDelete,
  commitAll,
  copyUntracked,
  currentBranch,
  diffFiles,
  git,
  gitRoot,
  hasCommits,
  hasUnmerged,
  headSha,
  isDirty,
  isQaStateTracked,
  listBranches,
  mainWorktreeRoot,
  untrackedFiles,
  writeTrackedPatch,
  worktreeAdd,
  worktreePrune,
  worktreeRemove,
  writeDiff,
} from "./git.ts";
import { runHarness, runShell } from "./harness.ts";
import { buildPrompt } from "./prompt.ts";
import {
  absoluteFromRepo,
  acquireLock,
  completedCommitBefore,
  ensureQaScaffold,
  ensureRunLayout,
  findingsPath,
  lastCompletedStep,
  learningsPath,
  loadState,
  nextOpenStep,
  purgeRun,
  resolveRun,
  runDir,
  saveState,
} from "./state.ts";
import type { GateResult, QaConfig, RunState, StepState } from "./types.ts";
import {
  QaError,
  assert,
  describeError,
  exec,
  flagBool,
  flagString,
  formatDuration,
  isoNow,
  makeRunId,
  pathExists,
  readJson,
  readText,
  shellQuote,
  shortSha,
  writeText,
  type ParsedArgs,
} from "./util.ts";

function parseIntFlag(args: ParsedArgs, name: string): number | undefined {
  const raw = flagString(args, name);
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) throw new QaError(`--${name} must be a number`);
  return Number(raw);
}

function stepLogPath(runId: string, step: StepState): string {
  const suffix = step.attempts > 1 ? `.${step.attempts}` : "";
  return `.qa/runs/${runId}/logs/${step.step}-${step.job}${suffix}.log`;
}

function qaBin(): string {
  return join(toolRoot(), "bin", "qa");
}

function stepEnv(state: RunState, step: StepState): NodeJS.ProcessEnv {
  return {
    QA_RUN_ID: state.run_id,
    QA_RUN_DIR: runDir(state.repo_root, state.run_id),
    QA_STEP: String(step.step),
    QA_JOB: step.job,
    QA_ATTEMPT: String(step.attempts),
    QA_WORKTREE: step.worktree ?? "",
    QA_QA_BIN: qaBin(),
    QA_FINDINGS: findingsPath(state.repo_root, state.run_id),
    QA_LEARNINGS: learningsPath(state.repo_root, state.run_id),
  };
}

function stepDefinition(state: RunState, step: StepState): string {
  return absoluteFromRepo(state.repo_root, step.definition);
}

function stepWorktree(state: RunState, step: StepState): string {
  assert(step.worktree, `Step ${step.step} has no worktree`);
  return absoluteFromRepo(state.repo_root, step.worktree);
}

function printPlan(config: QaConfig, planned: PlannedStep[]): void {
  console.log(`Config: ${config.basePath}`);
  if (config.targetPath) console.log(`Target override: ${config.targetPath}`);
  console.log("Plan:");
  for (const step of planned) {
    const model = step.harness.model ? ` (${step.harness.model})` : "";
    console.log(
      `  ${step.step}. ${step.job}  ${step.mode}  ${step.harness.name}${model}`,
    );
    if (step.gate.commands.length > 0) {
      for (const command of step.gate.commands) console.log(`     gate: ${command}`);
    } else {
      const structural = [
        step.gate.require_changes ? "changes" : "",
        step.gate.require_findings ? "findings" : "",
      ].filter(Boolean);
      console.log(`     gate: ${structural.join(", ")}`);
    }
  }
}

function makeStepState(planned: PlannedStep): StepState {
  return {
    step: planned.step,
    job: planned.job,
    description: planned.description,
    mode: planned.mode,
    harness: planned.harness,
    setup: planned.setup,
    gate: planned.gate,
    definition: `definitions/${planned.step}-${planned.job}.md`,
    body: planned.body,
    status: "pending",
    attempts: 0,
    branch: null,
    worktree: null,
    commit: null,
    log: null,
  };
}

async function snapshotBase(
  root: string,
  state: RunState,
): Promise<{ commit: string; dirty: boolean; trackedFiles: number; untracked: string[] }> {
  const runPath = runDir(root, state.run_id);
  const baseWorktree = absoluteFromRepo(root, state.base_worktree);
  await worktreeAdd(root, baseWorktree, state.base_branch, state.user_head);

  const patchPath = join(runPath, "snapshot.patch");
  const patchBytes = await writeTrackedPatch(root, patchPath);
  const trackedFiles =
    patchBytes > 0
      ? (await git(["diff", "--name-only", "HEAD"], root))
          .split("\n")
          .filter((line) => line.length > 0).length
      : 0;
  if (patchBytes > 0) {
    await applyPatch(baseWorktree, patchPath);
  }

  const untracked = await untrackedFiles(root);
  await copyUntracked(root, baseWorktree, untracked);

  const dirty = trackedFiles > 0 || untracked.length > 0;
  let commit = state.user_head;
  if (dirty) {
    commit = await commitAll(
      baseWorktree,
      `qa(${state.run_id}): snapshot working tree\n\nbase: ${state.user_head}\ntracked: ${trackedFiles}\nuntracked: ${untracked.length}`,
    );
  }

  return { commit, dirty, trackedFiles, untracked };
}

async function evaluateGate(
  state: RunState,
  step: StepState,
  logPath: string,
): Promise<GateResult> {
  const worktree = stepWorktree(state, step);
  const env = stepEnv(state, step);
  const commands = [];
  let commandsPassed = true;

  for (const command of step.gate.commands) {
    const outcome = await runShell(command, worktree, logPath, env, `gate: ${command}`);
    commands.push({ command, exit_code: outcome.code });
    if (outcome.code !== 0) {
      commandsPassed = false;
      break;
    }
  }

  const changedOutput = await git(["status", "--porcelain"], worktree);
  const changedFiles = changedOutput.split("\n").filter((line) => line.trim().length > 0).length;
  const findings = countFindings(state.repo_root, state.run_id, step.step, step.attempts);
  const changesOk = !step.gate.require_changes || changedFiles > 0;
  const findingsOk = !step.gate.require_findings || findings > 0;
  return {
    passed: commandsPassed && changesOk && findingsOk,
    commands,
    changed_files: changedFiles,
    findings,
    require_changes: step.gate.require_changes,
    require_findings: step.gate.require_findings,
  };
}

function gateFailureMessage(gate: GateResult): string {
  const reasons: string[] = [];
  const failedCommand = gate.commands.find((command) => command.exit_code !== 0);
  if (failedCommand) {
    reasons.push(`gate command failed (${failedCommand.exit_code}): ${failedCommand.command}`);
  }
  if (gate.require_changes && gate.changed_files === 0) {
    reasons.push("exit gate needs a non-empty worktree diff");
  }
  if (gate.require_findings && gate.findings === 0) {
    reasons.push("exit gate needs at least one new finding");
  }
  return reasons.join("; ") || "exit gate failed";
}

async function failStep(
  state: RunState,
  step: StepState,
  message: string,
): Promise<void> {
  step.status = "failed";
  step.failure = message;
  step.finished_at = isoNow();
  state.status = "halted";
  saveState(state.repo_root, state);
}

async function executeSteps(
  state: RunState,
  startIndex: number,
  quiet: boolean,
): Promise<boolean> {
  const root = state.repo_root;
  for (let i = startIndex; i < state.steps.length; i += 1) {
    const step = state.steps[i];
    if (!step) continue;
    if (step.status === "completed") continue;

    const prior = completedCommitBefore(state, step.step);
    step.attempts += 1;
    step.status = "running";
    step.started_at = isoNow();
    step.finished_at = undefined;
    step.failure = undefined;
    step.gate_result = undefined;
    step.worktree = `.qa/runs/${state.run_id}/wt-${step.step}-${step.job}`;
    step.branch = `qa/${state.run_id}/${step.step}-${step.job}`;
    step.log = stepLogPath(state.run_id, step);
    saveState(root, state);

    console.log(
      `\n[qa] step ${step.step}/${state.steps.length}: ${step.job} (${step.mode})  attempt ${step.attempts}`,
    );
    if (!quiet) console.log(`[qa] worktree ${step.worktree}`);

    try {
      // Resume resets the failed worktree. Partial edits are intentionally discarded.
      await worktreeRemove(root, stepWorktree(state, step));
      await branchDelete(root, step.branch);
      await worktreeAdd(root, stepWorktree(state, step), step.branch, prior);

      const env = stepEnv(state, step);
      const logAbsolute = absoluteFromRepo(root, step.log);
      for (const command of step.setup) {
        const outcome = await runShell(command, stepWorktree(state, step), logAbsolute, env, `setup: ${command}`);
        if (outcome.code !== 0) {
          throw new QaError(`setup command failed (${outcome.code}): ${command}`);
        }
      }

      const findings = readFindings(root, state.run_id).filter(
        (finding) =>
          finding.step < step.step ||
          (finding.step === step.step && finding.attempt < step.attempts),
      );
      const learnings = readLearnings(root, state.run_id).filter(
        (learning) =>
          learning.step < step.step ||
          (learning.step === step.step && learning.attempt < step.attempts),
      );
      const prompt = buildPrompt({
        run: state,
        step,
        parentCommit: prior,
        priorFindings: findings,
        priorLearnings: learnings,
        qaBin: qaBin(),
      });
      const promptAbs = join(runDir(root, state.run_id), "prompts", `${step.step}-${step.job}.md`);
      writeText(promptAbs, prompt);

      const harness = await runHarness(
        step,
        promptAbs,
        prompt,
        state,
        qaBin(),
        logAbsolute,
      );
      if (harness.code !== 0) {
        throw new QaError(
          harness.timedOut
            ? `harness timed out after ${step.harness.timeout_minutes}m`
            : `harness exited with code ${harness.code}`,
        );
      }

      const gate = await evaluateGate(state, step, logAbsolute);
      step.gate_result = gate;
      if (!gate.passed) throw new QaError(gateFailureMessage(gate));

      const commit = await commitAll(
        stepWorktree(state, step),
        `qa(${state.run_id}/${step.step}-${step.job}): checkpoint\n\njob: ${step.job}\nmode: ${step.mode}\nharness: ${step.harness.name}${
          step.harness.model ? ` (${step.harness.model})` : ""
        }\nfindings: ${gate.findings}`,
      );
      step.commit = commit;
      step.status = "completed";
      step.finished_at = isoNow();
      saveState(root, state);
      const elapsed =
        step.started_at && step.finished_at
          ? ` in ${formatDuration(step.started_at, step.finished_at)}`
          : "";
      console.log(`[qa] step ${step.step} committed ${shortSha(commit)}${elapsed}`);
    } catch (error) {
      const message = describeError(error);
      await failStep(state, step, message);
      console.error(`\n[qa] step ${step.step} failed: ${message}`);
      if (step.log) console.error(`[qa] log: ${join(root, step.log)}`);
      console.error("[qa] queue halted. Inspect, then: qa resume");
      return false;
    }
  }

  state.status = "completed";
  saveState(root, state);
  return true;
}

export async function cmdRun(args: ParsedArgs): Promise<number> {
  const currentRoot = await gitRoot(process.cwd());
  const root = await mainWorktreeRoot(process.cwd());
  if (currentRoot !== root) {
    throw new QaError("Start QA runs from the main checkout, not from a linked worktree.");
  }
  const config = loadConfig(root);
  const spec = flagString(args, "jobs");
  assert(spec !== undefined, 'Missing --jobs. Example: qa run --jobs "2,1,4"');
  const planned = resolvePlan(config, parseJobOrder(spec, config));

  if (flagBool(args, "dry-run")) {
    printPlan(config, planned);
    console.log("\nDry run only. Nothing created.");
    return 0;
  }

  assert(await hasCommits(root), "The repo has no commits yet; commit something first.");
  const branch = await currentBranch(root);
  if (!branch && !flagBool(args, "allow-detached")) {
    throw new QaError("Detached HEAD. Check out a feature branch (or pass --allow-detached).");
  }
  if (await hasUnmerged(root)) {
    throw new QaError("Resolve unmerged files before starting a QA run.");
  }
  if (await isQaStateTracked(root)) {
    throw new QaError(
      "QA run state is tracked in Git. Untrack .qa/runs and .qa/lock before running.",
    );
  }

  ensureQaScaffold(root);
  const runId = makeRunId();
  const lock = acquireLock(root, runId);
  try {
    const userHead = await headSha(root);
    ensureRunLayout(root, runId);
    const baseBranch = `qa/${runId}/0-base`;
    const baseWorktree = `.qa/runs/${runId}/wt-0-base`;
    const state: RunState = {
      version: 1,
      run_id: runId,
      status: "running",
      created_at: isoNow(),
      updated_at: isoNow(),
      repo_root: root,
      repo_name: basename(root),
      user_branch: branch || "HEAD",
      user_head: userHead,
      base_branch: baseBranch,
      base_commit: userHead,
      base_worktree: baseWorktree,
      snapshot: { dirty: false, tracked_files: 0, untracked_files: [] },
      steps: [],
    };

    for (const step of planned) {
      state.steps.push(makeStepState(step));
      writeText(join(runDir(root, runId), `definitions/${step.step}-${step.job}.md`), readText(step.definitionSource));
    }

    saveState(root, state);
    console.log(`[qa] run ${runId} on ${state.repo_name} (${state.user_branch})`);
    console.log("[qa] snapshotting working tree onto 0-base");
    const snapshot = await snapshotBase(root, state);
    state.base_commit = snapshot.commit;
    state.snapshot = {
      dirty: snapshot.dirty,
      tracked_files: snapshot.trackedFiles,
      untracked_files: snapshot.untracked,
    };
    saveState(root, state);

    const passed = await executeSteps(state, 0, flagBool(args, "quiet"));
    if (!passed) return 1;

    console.log(`\n[qa] run ${runId} completed`);
    console.log(`[qa] review cumulative diff: qa diff --run ${runId}`);
    console.log(`[qa] apply to ${state.user_branch}: qa apply --run ${runId}`);
    return 0;
  } catch (error) {
    // If setup fails before any step, leave no half-created run behind.
    const current = (() => {
      try {
        return loadState(root, runId);
      } catch {
        return null;
      }
    })();
    if (current && current.steps.every((step) => step.status === "pending")) {
      await worktreeRemove(root, absoluteFromRepo(root, current.base_worktree));
      await branchDelete(root, current.base_branch);
      purgeRun(root, runId);
    }
    throw error;
  } finally {
    lock.release();
  }
}

export async function cmdResume(args: ParsedArgs): Promise<number> {
  const root = await mainWorktreeRoot(process.cwd());
  const state = resolveRun(root, flagString(args, "run"));
  if (state.status === "applied" || state.status === "cleaned") {
    throw new QaError(`Run ${state.run_id} is ${state.status}; start a new run instead.`);
  }
  if (!pathExists(absoluteFromRepo(root, state.base_worktree))) {
    throw new QaError(
      `Run ${state.run_id} has no base worktree; setup was interrupted. Start a new run or cleanup --force.`,
    );
  }
  const open = nextOpenStep(state);
  if (!open) {
    state.status = "completed";
    saveState(root, state);
    console.log(`[qa] run ${state.run_id} has no open steps.`);
    return 0;
  }

  const lock = acquireLock(root, state.run_id);
  try {
    state.status = "running";
    saveState(root, state);
    const startIndex = state.steps.findIndex((step) => step.step === open.step);
    console.log(`[qa] resuming ${state.run_id} at step ${open.step}: ${open.job}`);
    const passed = await executeSteps(state, startIndex, flagBool(args, "quiet"));
    return passed ? 0 : 1;
  } finally {
    lock.release();
  }
}

function printRun(state: RunState): void {
  console.log(`Run: ${state.run_id}`);
  console.log(`Status: ${state.status}`);
  console.log(`Repo: ${state.repo_root} (${state.user_branch})`);
  console.log(`Base: ${state.base_branch} @ ${shortSha(state.base_commit)}`);
  if (state.snapshot.dirty) {
    console.log(
      `Snapshot: dirty (${state.snapshot.tracked_files} tracked, ${state.snapshot.untracked_files.length} untracked)`,
    );
  } else {
    console.log("Snapshot: clean");
  }
  console.log("");
  for (const step of state.steps) {
    const elapsed =
      step.started_at && step.finished_at
        ? ` ${formatDuration(step.started_at, step.finished_at)}`
        : "";
    console.log(
      `${step.step}. ${step.job.padEnd(18)} ${step.status.padEnd(10)} ${
        step.commit ? shortSha(step.commit) : "-"
      }${elapsed}`,
    );
    if (step.failure) console.log(`   ${step.failure}`);
    if (step.log) console.log(`   log: ${step.log}`);
  }
  console.log("");
  const last = lastCompletedStep(state);
  if (last) {
    console.log(`Review: qa diff --run ${state.run_id} --to ${last.step}`);
    console.log(`Apply:  qa apply --run ${state.run_id} --to ${last.step}`);
  }
  if (state.status === "halted") console.log(`Resume: qa resume --run ${state.run_id}`);
  if (state.status === "completed") console.log(`Cleanup after apply: qa cleanup --run ${state.run_id}`);
}

export async function cmdStatus(args: ParsedArgs): Promise<number> {
  const root = await mainWorktreeRoot(process.cwd());
  const state = resolveRun(root, flagString(args, "run"));
  if (flagBool(args, "json")) {
    console.log(JSON.stringify(state, null, 2));
    return 0;
  }
  printRun(state);
  return 0;
}

function resolveStepCommit(state: RunState, step: number): string {
  if (step === 0) return state.base_commit;
  const entry = state.steps.find((candidate) => candidate.step === step);
  if (!entry) throw new QaError(`Step ${step} does not exist`);
  if (entry.status !== "completed" || !entry.commit) {
    throw new QaError(`Step ${step} (${entry.job}) is ${entry.status}; no checkpoint to diff`);
  }
  return entry.commit;
}

export async function cmdDiff(args: ParsedArgs): Promise<number> {
  const root = await mainWorktreeRoot(process.cwd());
  const state = resolveRun(root, flagString(args, "run"));
  const last = lastCompletedStep(state);
  const to = parseIntFlag(args, "to") ?? last?.step;
  if (to === undefined) {
    console.log("No completed checkpoint to diff yet.");
    return 0;
  }
  const from = parseIntFlag(args, "from") ?? 0;
  if (from >= to) throw new QaError(`--from ${from} must be lower than --to ${to}`);
  const fromCommit = resolveStepCommit(state, from);
  const toCommit = resolveStepCommit(state, to);
  const diffArgs = ["--no-pager", "diff"];
  if (!flagBool(args, "patch")) diffArgs.push("--stat");
  diffArgs.push(fromCommit, toCommit);
  if (!flagBool(args, "quiet")) console.log(`# ${state.run_id}: step ${from}..${to}`);
  const result = await runGitStream(root, diffArgs);
  return result;
}

async function runGitStream(cwd: string, args: string[]): Promise<number> {
  const result = await exec("git", args, { cwd, stream: true });
  return result.code;
}

export async function cmdApply(args: ParsedArgs): Promise<number> {
  const root = await mainWorktreeRoot(process.cwd());
  const state = resolveRun(root, flagString(args, "run"));
  if (state.status === "cleaned") throw new QaError("This run was cleaned up.");
  const last = lastCompletedStep(state);
  const to = parseIntFlag(args, "to") ?? last?.step;
  if (to === undefined) throw new QaError("No completed checkpoint to apply.");
  const commit = resolveStepCommit(state, to);
  if (state.status === "applied" && !flagBool(args, "force")) {
    throw new QaError("This run is already marked applied. Use --force to apply again.");
  }

  const branch = await currentBranch(root);
  const head = await headSha(root);
  if (!flagBool(args, "force")) {
    assert(
      branch === state.user_branch,
      `Current branch is "${branch || "detached"}", expected "${state.user_branch}". Pass --force to override.`,
    );
    assert(
      head === state.user_head,
      `HEAD moved since the run started (${shortSha(head)} vs ${shortSha(state.user_head)}). Pass --force or start a new run.`,
    );
  }

  const lock = acquireLock(root, state.run_id);
  try {
    const patchRelative = `apply-${to}.patch`;
    const patchPath = join(runDir(root, state.run_id), patchRelative);
    const patchBytes = await writeDiff(root, state.base_commit, commit, patchPath);
    if (patchBytes === 0) {
      state.status = "applied";
      state.apply = {
        to_step: to,
        applied_at: isoNow(),
        patch: patchRelative,
        files: 0,
      };
      saveState(root, state);
      console.log("[qa] checkpoint has no diff from the base snapshot; marked applied.");
      return 0;
    }
    const files = await diffFiles(root, state.base_commit, commit);
    await applyPatch(root, patchPath, { check: true });
    if (flagBool(args, "dry-run")) {
      console.log(`[qa] patch checks clean: ${files.length} file(s), step ${to}`);
      console.log(`[qa] dry run only. Nothing applied.`);
      return 0;
    }
    await applyPatch(root, patchPath, { threeWay: flagBool(args, "3way") });
    state.status = "applied";
    state.apply = {
      to_step: to,
      applied_at: isoNow(),
      patch: patchRelative,
      files: files.length,
    };
    saveState(root, state);
    console.log(`[qa] applied step ${to} (${files.length} file(s)) onto ${state.user_branch}.`);
    console.log("[qa] changes are unstaged and uncommitted. Review and make the final commit yourself.");
    const status = await git(["status", "--short"], root);
    if (status.trim()) console.log(status.trimEnd());
    console.log(`[qa] after committing: qa cleanup --run ${state.run_id}`);
    return 0;
  } finally {
    lock.release();
  }
}

export async function cmdCleanup(args: ParsedArgs): Promise<number> {
  const root = await mainWorktreeRoot(process.cwd());
  const state = resolveRun(root, flagString(args, "run"));
  if (state.status !== "applied" && !flagBool(args, "force")) {
    throw new QaError(
      `Run is ${state.status}, not applied. Apply it first, or pass --force to discard the run.`,
    );
  }

  const lock = acquireLock(root, state.run_id);
  try {
    const worktrees = [
      ...state.steps.map((step) => step.worktree).filter((path): path is string => Boolean(path)),
      state.base_worktree,
    ];
    for (const relative of worktrees.reverse()) {
      await worktreeRemove(root, absoluteFromRepo(root, relative));
    }
    await worktreePrune(root);

    const branches = new Set([
      state.base_branch,
      ...state.steps.map((step) => step.branch).filter((branch): branch is string => Boolean(branch)),
      ...(await listBranches(root, `qa/${state.run_id}`)),
    ]);
    for (const branch of branches) await branchDelete(root, branch);

    if (flagBool(args, "keep-artifacts")) {
      state.status = "cleaned";
      for (const step of state.steps) {
        step.worktree = null;
        step.branch = null;
      }
      saveState(root, state);
      console.log(`[qa] removed worktrees and branches; kept logs/state in ${runDir(root, state.run_id)}`);
    } else {
      purgeRun(root, state.run_id);
      console.log(`[qa] removed worktrees, branches, and run artifacts for ${state.run_id}`);
    }
    return 0;
  } finally {
    lock.release();
  }
}

export async function cmdList(_args: ParsedArgs): Promise<number> {
  let root: string | null = null;
  try {
    root = await mainWorktreeRoot(process.cwd());
  } catch {
    root = null;
  }
  const config = loadConfig(root);
  const summary = registrySummary(config);
  if (flagBool(_args, "json")) {
    console.log(
      JSON.stringify(
        {
          config: config.basePath,
          target: config.targetPath,
          defaults: config.defaults,
          harnesses: Object.keys(config.harnesses),
          jobs: summary,
        },
        null,
        2,
      ),
    );
    return 0;
  }
  console.log(`Config: ${config.basePath}`);
  if (config.targetPath) console.log(`Target override: ${config.targetPath}`);
  console.log(`Default harness: ${config.defaults.harness}`);
  console.log("");
  for (const job of summary) {
    const mode = job.mode ?? "?";
    const status = job.status ?? "?";
    console.log(`${job.index}. ${job.name.padEnd(20)} ${mode.padEnd(6)} ${status}`);
    if (job.description) console.log(`   ${job.description}`);
    if (job.error) console.log(`   error: ${job.error}`);
  }
  console.log("");
  console.log('Order a run by index: qa run --jobs "2,1,4"');
  return 0;
}

export async function cmdFindings(args: ParsedArgs): Promise<number> {
  const root = await mainWorktreeRoot(process.cwd());
  const runSpec = flagString(args, "run") ?? process.env.QA_RUN_ID;
  const state = resolveRun(root, runSpec);
  const sub = args.positionals[0];

  if (sub === "add") {
    const job = flagString(args, "job") ?? process.env.QA_JOB;
    assert(job !== undefined, "findings add needs --job (or QA_JOB)");
    const stepRaw = flagString(args, "step") ?? process.env.QA_STEP;
    assert(stepRaw !== undefined, "findings add needs --step (or QA_STEP)");
    if (!/^\d+$/.test(stepRaw)) throw new QaError("--step must be a number");
    const attemptRaw = flagString(args, "attempt") ?? process.env.QA_ATTEMPT ?? "0";
    if (!/^\d+$/.test(attemptRaw)) throw new QaError("--attempt must be a number");
    const summary = flagString(args, "summary");
    assert(summary !== undefined, "findings add needs --summary");
    const line = parseIntFlag(args, "line");
    const finding = addFinding(root, state.run_id, {
      run: state.run_id,
      job,
      step: Number(stepRaw),
      attempt: Number(attemptRaw),
      severity: flagString(args, "severity") ?? "medium",
      file: flagString(args, "file"),
      line,
      summary,
      status: flagString(args, "status"),
      note: flagString(args, "note"),
    });
    console.log(`${finding.id} logged.`);
    return 0;
  }

  if (sub === "list") {
    const findings = filterFindings(readFindings(root, state.run_id), {
      status: flagString(args, "status"),
      job: flagString(args, "job"),
    });
    if (flagBool(args, "json")) {
      console.log(JSON.stringify(findings, null, 2));
      return 0;
    }
    if (findings.length === 0) {
      console.log("No findings.");
      return 0;
    }
    for (const finding of findings) console.log(formatFinding(finding));
    return 0;
  }

  if (sub === "set") {
    const id = args.positionals[1];
    assert(id !== undefined, "findings set needs a finding id");
    const status = flagString(args, "status");
    assert(status !== undefined, "findings set needs --status open|fixed|wontfix");
    const finding = setFindingStatus(root, state.run_id, id, status, flagString(args, "note"));
    console.log(formatFinding(finding));
    return 0;
  }

  throw new QaError("Usage: qa findings add|list|set ...");
}

export async function cmdLearn(args: ParsedArgs): Promise<number> {
  const root = await mainWorktreeRoot(process.cwd());
  const runSpec = flagString(args, "run") ?? process.env.QA_RUN_ID;
  const state = resolveRun(root, runSpec);
  const sub = args.positionals[0];

  if (sub === "add") {
    const job = flagString(args, "job") ?? process.env.QA_JOB;
    assert(job !== undefined, "learn add needs --job (or QA_JOB)");
    const stepRaw = flagString(args, "step") ?? process.env.QA_STEP;
    assert(stepRaw !== undefined, "learn add needs --step (or QA_STEP)");
    if (!/^\d+$/.test(stepRaw)) throw new QaError("--step must be a number");
    const attemptRaw = flagString(args, "attempt") ?? process.env.QA_ATTEMPT ?? "0";
    if (!/^\d+$/.test(attemptRaw)) throw new QaError("--attempt must be a number");
    const summary = flagString(args, "summary");
    assert(summary !== undefined, "learn add needs --summary");
    const learning = addLearning(root, state.run_id, {
      run: state.run_id,
      job,
      step: Number(stepRaw),
      attempt: Number(attemptRaw),
      kind: flagString(args, "kind") ?? "gotcha",
      summary,
      details: flagString(args, "details"),
    });
    console.log(`${learning.id} logged.`);
    return 0;
  }

  if (sub === "list") {
    const learnings = readLearnings(root, state.run_id);
    if (flagBool(args, "json")) {
      console.log(JSON.stringify(learnings, null, 2));
      return 0;
    }
    if (learnings.length === 0) {
      console.log("No learnings.");
      return 0;
    }
    for (const learning of learnings) console.log(formatLearning(learning));
    return 0;
  }

  throw new QaError("Usage: qa learn add|list ...");
}

export async function cmdDoctor(args: ParsedArgs): Promise<number> {
  let root: string | null = null;
  try {
    root = await mainWorktreeRoot(process.cwd());
  } catch {
    root = null;
  }
  const errors: string[] = [];
  const warnings: string[] = [];
  let config: QaConfig | null = null;
  try {
    config = loadConfig(root);
  } catch (error) {
    errors.push(describeError(error));
  }

  if (config) {
    if (config.targetPath) warnings.push(`target override active: ${config.targetPath}`);
    for (let i = 0; i < config.registry.length; i += 1) {
      const name = config.registry[i];
      if (!name) continue;
      try {
        const manifest = loadManifest(name);
        if (manifest.status === "draft") warnings.push(`${i + 1}. ${name} is draft`);
        else resolvePlan(config, [i + 1]);
      } catch (error) {
        errors.push(`${i + 1}. ${name}: ${describeError(error)}`);
      }
    }
    for (const [name, harness] of Object.entries(config.harnesses)) {
      const launch = harness.launch ?? [];
      const binary = launch[0] ?? "";
      if (binary.includes("{") || !binary) {
        errors.push(`harness ${name}: bad launch command`);
        continue;
      }
      if (binary.startsWith("/")) {
        if (!existsSync(binary)) errors.push(`harness ${name}: missing ${binary}`);
      } else {
        const result = await execWhich(binary);
        if (!result) errors.push(`harness ${name}: "${binary}" not on PATH`);
      }
      if (launch.join(" ").includes("{model}") && !harness.model) {
        warnings.push(`harness ${name}: launch uses {model} but model is empty`);
      }
    }
  }

  if (!root) {
    errors.push("not inside a Git repository");
  } else {
    if (!(await hasCommits(root))) errors.push("repo has no commits");
    if (!(await currentBranch(root))) warnings.push("detached HEAD; runs need a branch");
    if (await hasUnmerged(root)) errors.push("unmerged files present");
    if (await isQaStateTracked(root)) errors.push(".qa/runs or .qa/lock is tracked");
    if (await isDirty(root)) warnings.push("working tree is dirty; it will be snapshotted");
    const lock = join(root, ".qa", "lock");
    if (pathExists(lock)) warnings.push(`active lock file: ${lock}`);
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

async function execWhich(binary: string): Promise<boolean> {
  const result = await exec("sh", ["-c", `command -v ${shellQuote(binary)}`], {
    cwd: process.cwd(),
    quiet: true,
  });
  return result.code === 0;
}

export async function cmdConfig(args: ParsedArgs): Promise<number> {
  let root: string | null = null;
  try {
    root = await mainWorktreeRoot(process.cwd());
  } catch {
    root = null;
  }
  const config = loadConfig(root);
  if (flagBool(args, "json")) {
    console.log(JSON.stringify(config, null, 2));
    return 0;
  }
  console.log(`qa home: ${toolRoot()}`);
  console.log(`base config: ${config.basePath}`);
  console.log(`target config: ${config.targetPath ?? "(none)"}`);
  console.log(`default harness: ${config.defaults.harness}`);
  console.log(`jobs: ${config.registry.join(", ")}`);
  return 0;
}

export function cmdHelp(): number {
  console.log(`qa — chained-worktree QA runner

Usage:
  qa list [--json]
  qa doctor [--json]
  qa run --jobs "2,1,4" [--dry-run] [--quiet]
  qa status [--run <id>] [--json]
  qa diff [--run <id>] [--from <step>] [--to <step>] [--patch]
  qa apply [--run <id>] [--to <step>] [--dry-run] [--force] [--3way]
  qa resume [--run <id>]
  qa cleanup [--run <id>] [--force] [--keep-artifacts]
  qa findings add|list|set ...
  qa learn add|list ...
  qa config [--json]

Runs live under .qa/runs/<run_id>/ in the target repo.
Temporary branches: qa/<run_id>/0-base and qa/<run_id>/<step>-<job>.
`);
  return 0;
}

export function cmdVersion(): number {
  const pkg = readJson<{ version?: string }>(join(toolRoot(), "package.json"));
  console.log(pkg.version ?? "unknown");
  return 0;
}
