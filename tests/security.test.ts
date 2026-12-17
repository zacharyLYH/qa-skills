import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { request, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadInflight } from "../src/inflight.ts";
import { startLivePage } from "../src/live.ts";
import type { JobQueue } from "../src/types.ts";

function temporaryRoot(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

interface LiveResponse {
  status: number;
  body: string;
  headers: IncomingHttpHeaders;
}

function liveRequest(
  url: string,
  options: {
    method?: string;
    path?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
): Promise<LiveResponse> {
  const parsed = new URL(url);
  return new Promise<LiveResponse>((resolve, reject) => {
    const req = request(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: options.path ?? "/",
        method: options.method ?? "GET",
        headers: options.headers ?? {},
      },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.on("end", () => {
          resolve({ status: response.statusCode ?? 0, body, headers: response.headers });
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

function fakeQueue(root: string): JobQueue {
  return {
    version: 2,
    run_id: "run-1",
    status: "running",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    repo_root: root,
    repo_name: "demo",
    user_branch: "main",
    user_head: "abc123",
    max_rounds: 1,
    jobs: [],
  };
}

test("live security: rejects foreign hosts, cross-site kills, and non-JSON bodies", async () => {
  const root = temporaryRoot("qa-live-security-");
  const queue = fakeQueue(root);
  const calls: Array<string | undefined> = [];
  const live = await startLivePage({
    root,
    getQueue: () => queue,
    onKill: async (job) => {
      calls.push(job);
      return { ok: true, killed_agents: [], killed_loop: null };
    },
  });

  try {
    const host = new URL(live.url).host;
    const state = await liveRequest(live.url, { path: "/api/state" });
    assert.equal(state.status, 200);
    assert.equal(state.headers["x-content-type-options"], "nosniff");

    const badHost = await liveRequest(live.url, {
      path: "/api/state",
      headers: { host: "evil.example" },
    });
    assert.equal(badHost.status, 403);
    assert.match(badHost.body, /forbidden host/);

    const crossOrigin = await liveRequest(live.url, {
      method: "POST",
      path: "/api/kill",
      headers: {
        host,
        origin: "http://evil.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({ job: "lens" }),
    });
    assert.equal(crossOrigin.status, 403);
    assert.match(crossOrigin.body, /forbidden origin/);
    assert.equal(calls.length, 0);

    const crossSite = await liveRequest(live.url, {
      method: "POST",
      path: "/api/kill",
      headers: {
        host,
        "sec-fetch-site": "cross-site",
        "content-type": "application/json",
      },
      body: JSON.stringify({ job: "lens" }),
    });
    assert.equal(crossSite.status, 403);
    assert.match(crossSite.body, /forbidden site/);
    assert.equal(calls.length, 0);

    const plainBody = await liveRequest(live.url, {
      method: "POST",
      path: "/api/kill",
      headers: {
        host,
        origin: live.url,
        "content-type": "text/plain",
      },
      body: JSON.stringify({ job: "lens" }),
    });
    assert.equal(plainBody.status, 415);
    assert.match(plainBody.body, /application\/json/);
    assert.equal(calls.length, 0);

    const malformed = await liveRequest(live.url, {
      method: "POST",
      path: "/api/kill",
      headers: {
        host,
        origin: live.url,
        "content-type": "application/json",
      },
      body: "{",
    });
    assert.equal(malformed.status, 400);
    assert.equal(calls.length, 0);

    const valid = await liveRequest(live.url, {
      method: "POST",
      path: "/api/kill",
      headers: {
        host,
        origin: live.url,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({ job: "lens" }),
    });
    assert.equal(valid.status, 200);
    assert.deepEqual(calls, ["lens"]);
  } finally {
    await live.close();
  }
});

test("inflight security: ignores malformed records and unsafe PIDs", () => {
  const root = temporaryRoot("qa-inflight-security-");
  const dir = join(root, ".qa");
  mkdirSync(dir, { recursive: true });
  const valid = {
    pid: 424242,
    pgid: 424242,
    loop_pid: 424242,
    run_id: "run-1",
    job: "lens",
    role: "writer" as const,
    harness: "codex",
    session_id: "sess",
    worktree: "/tmp/wt",
    started_at: "2026-01-01T00:00:00.000Z",
  };
  writeFileSync(
    join(dir, "inflight.json"),
    JSON.stringify({
      version: 1,
      loop: { pid: 1, run_id: "run-1", started_at: "2026-01-01T00:00:00.000Z" },
      agents: [
        { ...valid, pid: 1, pgid: 1, loop_pid: 1 },
        { ...valid, pid: "424242" },
        { ...valid, run_id: "" },
        { ...valid, role: "admin" },
        valid,
      ],
    }),
  );

  const state = loadInflight(root);
  assert.equal(state.loop, null);
  assert.equal(state.agents.length, 1);
  assert.equal(state.agents[0]?.pid, valid.pid);

  writeFileSync(join(dir, "inflight.json"), "{");
  assert.deepEqual(loadInflight(root), { version: 1, loop: null, agents: [] });
});
