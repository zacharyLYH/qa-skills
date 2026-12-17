import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { cli, qa, qaJson, setupProject } from "./support.ts";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor<T>(fn: () => Promise<T | null> | T | null, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value !== null) return value;
    await sleep(100);
  }
  throw new Error("timed out waiting for condition");
}

interface LiveState {
  queue: {
    run_id: string;
    status: string;
    jobs: Array<{ name: string; phase: string; round: number }>;
  };
  inflight: {
    loop: { pid: number } | null;
    agents: Array<{ pid: number; job: string; role: string }>;
  };
  events: Array<{ job?: string; role?: string; kind: string; text: string }>;
}

test("live page: serves in-memory state and kills a job through the existing kill path", { timeout: 120_000 }, async () => {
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

  try {
    const url = await waitFor(() => {
      const match = /\[qa\] live: (http:\/\/127\.0\.0\.1:\d+)/.exec(stdout);
      return match?.[1] ?? null;
    });

    const page = await fetch(`${url}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type") ?? "", /text\/html/);
    const html = await page.text();
    assert.match(html, /QA live/);
    assert.match(html, /\/api\/state/);
    assert.match(html, /Kill job/);

    const state = await waitFor(async () => {
      const response = await fetch(`${url}/api/state`);
      if (!response.ok) return null;
      const parsed = (await response.json()) as LiveState;
      if (parsed.inflight.agents.length === 0) return null;
      if (!parsed.events.some((event) => event.kind === "round" && event.text === "critic round 1")) return null;
      return parsed;
    });
    assert.equal(state.queue.run_id, queue.run_id);
    assert.equal(state.queue.status, "running");
    assert.equal(state.queue.jobs[0]?.phase, "qa");
    assert.equal(state.inflight.agents[0]?.job, "lens");
    assert.equal(state.inflight.agents[0]?.role, "qa");

    const kill = await fetch(`${url}/api/kill`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ job: "lens" }),
    });
    assert.equal(kill.status, 200);
    const killed = (await kill.json()) as {
      ok: boolean;
      killed_agents: Array<{ job: string; role: string }>;
      killed_loop: unknown;
    };
    assert.equal(killed.ok, true);
    assert.equal(killed.killed_agents[0]?.job, "lens");
    assert.equal(killed.killed_agents[0]?.role, "qa");
    assert.equal(killed.killed_loop, null);

    const exit = await exited;
    assert.notEqual(exit.code, 0);
    const status = qaJson<{ status: string; halt_reason?: string }>(["status", "--json"], target, baseEnv);
    assert.equal(status.status, "halted");
    assert.ok(status.halt_reason);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    qa(["cleanup", "--force"], target, baseEnv);
  }
  assert.ok(stdout.length + stderr.length >= 0);
});
