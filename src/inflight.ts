import { join } from "node:path";
import type { InflightAgent, InflightLoop, InflightState } from "./types.ts";
import {
  ensureDir,
  pathExists,
  pidAlive,
  readJson,
  signalPid,
  signalProcessGroup,
  writeJsonAtomic,
} from "./util.ts";

export function inflightPath(repoRoot: string): string {
  return join(repoRoot, ".qa", "inflight.json");
}

function emptyInflight(): InflightState {
  return { version: 1, loop: null, agents: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validPid(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 1;
}

function parseLoop(value: unknown): InflightLoop | null {
  if (!isRecord(value) || !validPid(value.pid)) return null;
  if (typeof value.run_id !== "string" || value.run_id.length === 0) return null;
  if (typeof value.started_at !== "string" || value.started_at.length === 0) return null;
  return { pid: value.pid, run_id: value.run_id, started_at: value.started_at };
}

function parseAgent(value: unknown): InflightAgent | null {
  if (!isRecord(value) || !validPid(value.pid) || !validPid(value.pgid) || !validPid(value.loop_pid)) {
    return null;
  }
  if (typeof value.run_id !== "string" || value.run_id.length === 0) return null;
  if (typeof value.job !== "string" || value.job.length === 0) return null;
  if (value.role !== "qa" && value.role !== "writer") return null;
  if (typeof value.harness !== "string" || value.harness.length === 0) return null;
  if (value.session_id !== null && typeof value.session_id !== "string") return null;
  if (typeof value.worktree !== "string" || value.worktree.length === 0) return null;
  if (typeof value.started_at !== "string" || value.started_at.length === 0) return null;
  return {
    pid: value.pid,
    pgid: value.pgid,
    loop_pid: value.loop_pid,
    run_id: value.run_id,
    job: value.job,
    role: value.role,
    harness: value.harness,
    session_id: value.session_id,
    worktree: value.worktree,
    started_at: value.started_at,
  };
}

export function loadInflight(repoRoot: string): InflightState {
  const path = inflightPath(repoRoot);
  if (!pathExists(path)) return emptyInflight();
  try {
    const raw = readJson<unknown>(path);
    if (!isRecord(raw)) return emptyInflight();
    const agents = Array.isArray(raw.agents)
      ? raw.agents.map(parseAgent).filter((agent): agent is InflightAgent => agent !== null)
      : [];
    return { version: 1, loop: parseLoop(raw.loop), agents };
  } catch {
    return emptyInflight();
  }
}

export function saveInflight(repoRoot: string, state: InflightState): void {
  ensureDir(join(repoRoot, ".qa"));
  writeJsonAtomic(inflightPath(repoRoot), state);
}

export function pruneInflight(repoRoot: string): InflightState {
  const state = loadInflight(repoRoot);
  const agents = state.agents.filter((agent) => pidAlive(agent.pid));
  const loop = state.loop && pidAlive(state.loop.pid) ? state.loop : null;
  const changed = agents.length !== state.agents.length || loop !== state.loop;
  const next: InflightState = { version: 1, loop, agents };
  if (changed) saveInflight(repoRoot, next);
  return next;
}

export function setInflightLoop(repoRoot: string, loop: InflightLoop | null): void {
  const state = pruneInflight(repoRoot);
  state.loop = loop;
  saveInflight(repoRoot, state);
}

export function addInflightAgent(repoRoot: string, agent: InflightAgent): void {
  const state = pruneInflight(repoRoot);
  state.agents = state.agents.filter((entry) => entry.pid !== agent.pid);
  state.agents.push(agent);
  saveInflight(repoRoot, state);
}

export function updateInflightAgent(
  repoRoot: string,
  pid: number,
  patch: Partial<Pick<InflightAgent, "session_id">>,
): void {
  const state = loadInflight(repoRoot);
  let changed = false;
  for (const agent of state.agents) {
    if (agent.pid !== pid) continue;
    Object.assign(agent, patch);
    changed = true;
  }
  if (changed) saveInflight(repoRoot, state);
}

export function removeInflightAgent(repoRoot: string, pid: number): void {
  const state = loadInflight(repoRoot);
  const agents = state.agents.filter((agent) => agent.pid !== pid);
  if (agents.length !== state.agents.length) saveInflight(repoRoot, { ...state, agents });
}

function signalAgent(pid: number, signal: NodeJS.Signals): void {
  if (!signalProcessGroup(pid, signal)) signalPid(pid, signal);
}

async function waitForDead(pids: number[], timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pids.every((pid) => !pidAlive(pid))) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export async function terminateInflight(
  agents: InflightAgent[],
  loop: InflightLoop | null,
): Promise<void> {
  const agentPids = agents.map((agent) => agent.pid).filter((pid) => pid !== process.pid && pidAlive(pid));
  const loopPids = loop && loop.pid !== process.pid && pidAlive(loop.pid) ? [loop.pid] : [];
  if (agentPids.length === 0 && loopPids.length === 0) return;

  for (const pid of agentPids) signalAgent(pid, "SIGTERM");
  for (const pid of loopPids) signalPid(pid, "SIGTERM");
  await waitForDead([...agentPids, ...loopPids], 1500);

  for (const pid of agentPids) {
    if (pidAlive(pid)) signalAgent(pid, "SIGKILL");
  }
  for (const pid of loopPids) {
    if (pidAlive(pid)) signalPid(pid, "SIGKILL");
  }
  await waitForDead([...agentPids, ...loopPids], 500);
}
