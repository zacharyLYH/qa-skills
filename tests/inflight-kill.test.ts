import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { cli, qa, qaJson, setupProject } from "./support.ts";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor<T>(fn: () => T | null, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = fn();
    if (value !== null) return value;
    await sleep(100);
  }
  throw new Error("timed out waiting for condition");
}

test("inflight: lists live children and kill stops workers and loop", { timeout: 120_000 }, async () => {
  const { target, home, logPath, stateDir } = setupProject();
  const baseEnv = { QA_HOME: home, HARNESS_LOG: logPath, HARNESS_STATE: stateDir };
  const init = qa(["init", "--jobs", "1", "--max-rounds", "2"], target, baseEnv);
  assert.equal(init.code, 0, init.stdout + init.stderr);
  const queue = qaJson<{ run_id: string }>(["status", "--json"], target, baseEnv);

  const child = spawn(process.execPath, [cli, "run", "--run", queue.run_id], {
    cwd: target,
    env: {
      ...process.env,
      ...baseEnv,
      NO_COLOR: "1",
      SLEEP_ROLE: "qa",
      SLEEP_JOB: "lens",
      SLEEP_SECONDS: "30",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.on("close", (code, signal) => resolve({ code, signal }));
  });

  const snapshot = await waitFor(() => {
    const result = qa(["inflight", "--json"], target, baseEnv);
    if (result.code !== 0) return null;
    const parsed = JSON.parse(result.stdout) as {
      loop: { pid: number; run_id: string; alive: boolean } | null;
      agents: Array<{
        pid: number;
        loop_pid: number;
        run_id: string;
        job: string;
        role: string;
        alive: boolean;
      }>;
    };
    if (!parsed.loop || parsed.agents.length === 0) return null;
    return parsed;
  });
  assert.equal(snapshot.loop?.alive, true);
  assert.equal(snapshot.loop?.run_id, queue.run_id);
  const agent = snapshot.agents[0];
  assert.ok(agent);
  assert.equal(agent.alive, true);
  assert.equal(agent.loop_pid, snapshot.loop?.pid);
  assert.equal(agent.job, "lens");
  assert.equal(agent.role, "qa");

  const killed = qaJson<{
    ok: boolean;
    killed_agents: Array<{ pid: number; job: string; role: string }>;
    killed_loop: { pid: number; run_id: string } | null;
  }>(["kill", "--run", queue.run_id, "--json"], target, baseEnv);
  assert.equal(killed.ok, true);
  assert.equal(killed.killed_agents[0]?.pid, agent.pid);
  assert.equal(killed.killed_loop?.pid, snapshot.loop?.pid);

  const exit = await exited;
  assert.notEqual(exit.code, 0);

  const after = await waitFor(() => {
    const result = qa(["inflight", "--json"], target, baseEnv);
    if (result.code !== 0) return null;
    const parsed = JSON.parse(result.stdout) as { loop: unknown; agents: unknown[] };
    return parsed.loop === null && parsed.agents.length === 0 ? parsed : null;
  });
  assert.equal(after.agents.length, 0);

  const status = qaJson<{ status: string; halt_reason?: string }>(["status", "--json"], target, baseEnv);
  assert.equal(status.status, "halted");
  assert.ok(status.halt_reason);

  const emptyKill = qaJson<{ ok: boolean }>(["kill", "--run", queue.run_id, "--json"], target, baseEnv);
  assert.equal(emptyKill.ok, false);
  assert.equal(qa(["cleanup", "--force"], target, baseEnv).code, 0);
  assert.ok(stdout.length + stderr.length >= 0);
});
