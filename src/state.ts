import { existsSync, openSync, closeSync, writeSync, unlinkSync } from "node:fs";
import { join, relative } from "node:path";
import type { RunState } from "./types.ts";
import {
  QaError,
  ensureDir,
  isoNow,
  listDir,
  pathExists,
  readJson,
  readText,
  removeDir,
  writeJsonAtomic,
  writeText,
} from "./util.ts";

export const QA_DIR = ".qa";

export function qaDir(repoRoot: string): string {
  return join(repoRoot, QA_DIR);
}

export function runsDir(repoRoot: string): string {
  return join(qaDir(repoRoot), "runs");
}

export function runDir(repoRoot: string, runId: string): string {
  return join(runsDir(repoRoot), runId);
}

export function statePath(repoRoot: string, runId: string): string {
  return join(runDir(repoRoot, runId), "state.json");
}

export function findingsPath(repoRoot: string, runId: string): string {
  return join(runDir(repoRoot, runId), "findings.jsonl");
}

export function learningsPath(repoRoot: string, runId: string): string {
  return join(runDir(repoRoot, runId), "learnings.jsonl");
}

export function lockPath(repoRoot: string): string {
  return join(qaDir(repoRoot), "lock");
}

export function repoRelative(repoRoot: string, path: string): string {
  return relative(repoRoot, path);
}

export function absoluteFromRepo(repoRoot: string, path: string): string {
  return join(repoRoot, path);
}

export function ensureQaScaffold(repoRoot: string): void {
  ensureDir(qaDir(repoRoot));
  const ignore = join(qaDir(repoRoot), ".gitignore");
  if (!existsSync(ignore)) {
    writeText(ignore, "*\n!.gitignore\n!qa.yaml\n");
  }
}

export function ensureRunLayout(repoRoot: string, runId: string): void {
  const dir = runDir(repoRoot, runId);
  ensureDir(dir);
  ensureDir(join(dir, "logs"));
  ensureDir(join(dir, "prompts"));
  ensureDir(join(dir, "definitions"));
}

export function loadState(repoRoot: string, runId: string): RunState {
  const path = statePath(repoRoot, runId);
  if (!pathExists(path)) throw new QaError(`Run "${runId}" has no state.json (${path})`);
  return readJson<RunState>(path);
}

export function saveState(repoRoot: string, state: RunState): void {
  state.updated_at = isoNow();
  writeJsonAtomic(statePath(repoRoot, state.run_id), state);
}

export function listRunIds(repoRoot: string): string[] {
  return listDir(runsDir(repoRoot)).filter((entry) => pathExists(statePath(repoRoot, entry)));
}

export function listRuns(repoRoot: string): RunState[] {
  return listRunIds(repoRoot)
    .map((id) => loadState(repoRoot, id))
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function resolveRun(repoRoot: string, spec?: string): RunState {
  if (spec) {
    const exact = join(runsDir(repoRoot), spec);
    if (pathExists(statePath(repoRoot, spec))) return loadState(repoRoot, spec);
    const matches = listRunIds(repoRoot).filter((id) => id.startsWith(spec));
    if (matches.length === 1) {
      const match = matches[0];
      if (match) return loadState(repoRoot, match);
    }
    if (matches.length > 1) {
      throw new QaError(`Run prefix "${spec}" matches ${matches.join(", ")}`);
    }
    if (exact) {
      throw new QaError(`No run "${spec}" under ${runsDir(repoRoot)}`);
    }
  }
  const runs = listRuns(repoRoot);
  const latest = runs[0];
  if (!latest) throw new QaError("No QA runs yet. Start one with: qa run --jobs \"1,2,4\"");
  return latest;
}

export function updateStep(
  repoRoot: string,
  state: RunState,
  step: number,
  patch: Partial<RunState["steps"][number]>,
): void {
  const target = state.steps.find((entry) => entry.step === step);
  if (!target) throw new QaError(`Step ${step} missing from run ${state.run_id}`);
  Object.assign(target, patch);
  saveState(repoRoot, state);
}

export function lastCompletedStep(state: RunState): RunState["steps"][number] | null {
  for (let i = state.steps.length - 1; i >= 0; i -= 1) {
    const step = state.steps[i];
    if (step && step.status === "completed") return step;
  }
  return null;
}

export function nextOpenStep(state: RunState): RunState["steps"][number] | null {
  // "running" is stale here: the lock is free, so a previous process died mid-step.
  return (
    state.steps.find(
      (step) => step.status === "pending" || step.status === "failed" || step.status === "running",
    ) ?? null
  );
}

export function completedCommitBefore(state: RunState, step: number): string {
  for (let i = step - 1; i >= 1; i -= 1) {
    const prior = state.steps.find((entry) => entry.step === i);
    if (prior?.status === "completed" && prior.commit) return prior.commit;
  }
  return state.base_commit;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export interface LockHandle {
  release: () => void;
}

export function acquireLock(repoRoot: string, runId: string): LockHandle {
  ensureQaScaffold(repoRoot);
  const path = lockPath(repoRoot);
  if (pathExists(path)) {
    let parsed: { pid?: number; run_id?: string; started_at?: string } = {};
    try {
      parsed = JSON.parse(readText(path)) as typeof parsed;
    } catch {
      parsed = {};
    }
    if (parsed.pid && pidAlive(parsed.pid)) {
      throw new QaError(
        `Another qa process is active (pid ${parsed.pid}, run ${parsed.run_id ?? "?"}). ` +
          `Wait for it or remove ${path} if it is stale.`,
      );
    }
    unlinkSync(path);
  }

  const payload = JSON.stringify({ pid: process.pid, run_id: runId, started_at: isoNow() });
  const fd = openSync(path, "wx");
  writeSync(fd, payload);
  closeSync(fd);

  let released = false;
  return {
    release: () => {
      if (released) return;
      released = true;
      try {
        if (pathExists(path)) unlinkSync(path);
      } catch {
        // best effort
      }
    },
  };
}

export function purgeRun(repoRoot: string, runId: string): void {
  removeDir(runDir(repoRoot, runId));
}
