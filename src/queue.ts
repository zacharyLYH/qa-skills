import { existsSync, closeSync, openSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { JobEntry, JobQueue } from "./types.ts";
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

export function queuePath(repoRoot: string, runId: string): string {
  return join(runDir(repoRoot, runId), "job-queue.json");
}

export function lockPath(repoRoot: string): string {
  return join(qaDir(repoRoot), "lock");
}

export function ensureQaScaffold(repoRoot: string): void {
  ensureDir(qaDir(repoRoot));
  const ignoreFile = join(qaDir(repoRoot), ".gitignore");
  if (!existsSync(ignoreFile)) writeText(ignoreFile, "*\n!.gitignore\n!qa.json\n");
}

export function ensureRunDir(repoRoot: string, runId: string): void {
  ensureDir(runDir(repoRoot, runId));
}

export function loadQueue(repoRoot: string, runId: string): JobQueue {
  const path = queuePath(repoRoot, runId);
  if (!pathExists(path)) throw new QaError(`Run "${runId}" has no job-queue.json (${path})`);
  return readJson<JobQueue>(path);
}

export function saveQueue(repoRoot: string, queue: JobQueue): void {
  queue.updated_at = isoNow();
  writeJsonAtomic(queuePath(repoRoot, queue.run_id), queue);
}

export function listRunIds(repoRoot: string): string[] {
  return listDir(runsDir(repoRoot)).filter((runId) => pathExists(queuePath(repoRoot, runId)));
}

export function listQueues(repoRoot: string): JobQueue[] {
  return listRunIds(repoRoot)
    .map((runId) => loadQueue(repoRoot, runId))
    .sort((left, right) => right.created_at.localeCompare(left.created_at));
}

export function resolveQueue(repoRoot: string, spec?: string): JobQueue {
  if (spec) {
    if (pathExists(queuePath(repoRoot, spec))) return loadQueue(repoRoot, spec);
    const matches = listRunIds(repoRoot).filter((runId) => runId.startsWith(spec));
    if (matches.length === 1) {
      const match = matches[0];
      if (match) return loadQueue(repoRoot, match);
    }
    if (matches.length > 1) throw new QaError(`Run prefix "${spec}" matches ${matches.join(", ")}`);
    throw new QaError(`No run "${spec}" under ${runsDir(repoRoot)}`);
  }
  const latest = listQueues(repoRoot)[0];
  if (!latest) throw new QaError('No QA runs yet. Start one with: qa init --jobs "1,2" --max-rounds 3');
  return latest;
}

export function findJob(queue: JobQueue, name: string): JobEntry {
  const job = queue.jobs.find((entry) => entry.name === name);
  if (!job) throw new QaError(`Run ${queue.run_id} has no job "${name}"`);
  return job;
}

export function lastDoneJob(queue: JobQueue): JobEntry | null {
  for (let index = queue.jobs.length - 1; index >= 0; index -= 1) {
    const job = queue.jobs[index];
    if (job && job.phase === "done") return job;
  }
  return null;
}

export function nextPendingJob(queue: JobQueue): JobEntry | null {
  return queue.jobs.find((job) => job.phase === "pending") ?? null;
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
    let parsed: { pid?: number; run_id?: string } = {};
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

  const handle = openSync(path, "wx");
  writeSync(handle, JSON.stringify({ pid: process.pid, run_id: runId, started_at: isoNow() }));
  closeSync(handle);

  let released = false;
  return {
    release: () => {
      if (released) return;
      released = true;
      try {
        if (pathExists(path)) unlinkSync(path);
      } catch {
        return;
      }
    },
  };
}

export function purgeRun(repoRoot: string, runId: string): void {
  removeDir(runDir(repoRoot, runId));
}
