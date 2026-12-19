import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { git, qa, qaJson, setupProject } from "./support.ts";

test("run: full queue auto-run, resume, checkpoint, apply, cleanup", { timeout: 120_000 }, () => {
  const { target, home, logPath, stateDir } = setupProject();
  const env = { QA_HOME: home, HARNESS_LOG: logPath, HARNESS_STATE: stateDir };
  const headBefore = git(target, "rev-parse", "HEAD").trim();

  const listed = qaJson<{ jobs: Array<{ name: string }> }>(["list", "--json"], target, env);
  assert.deepEqual(
    listed.jobs.map((job) => job.name),
    ["lens", "second"],
  );

  const init = qa(["init", "--jobs", "1,2", "--max-rounds", "2"], target, env);
  assert.equal(init.code, 0, init.stdout + init.stderr);
  const started = qaJson<{ jobs: Array<{ phase: string; round: number }> }>(["status", "--json"], target, env);
  assert.equal(started.jobs[0]?.phase, "qa");
  assert.equal(started.jobs[0]?.round, 1);

  const run = qa(["run"], target, env);
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /checkpointed lens/);
  assert.match(run.stdout, /checkpointed second/);
  assert.match(run.stdout, /run complete/);

  const status = qaJson<{
    run_id: string;
    status: string;
    jobs: Array<{
      name: string;
      phase: string;
      round: number;
      qa_session_id: string | null;
      writer_session_id: string | null;
      commit: string | null;
      worktree: string;
    }>;
  }>(["status", "--json"], target, env);
  assert.equal(status.status, "completed");
  for (const job of status.jobs) {
    assert.equal(job.phase, "done");
    assert.equal(job.round, 2);
    assert.equal(job.qa_session_id, `sess-${job.name}-qa`);
    assert.equal(job.writer_session_id, `sess-${job.name}-writer`);
    assert.ok(job.commit);
    const message = git(target, "show", "-s", "--format=%B", job.commit);
    assert.match(message, new RegExp(`^qa\\(${status.run_id}/${job.name}\\): verified ${job.name}`, "m"));
    assert.match(message, /Changed: src\.txt/);
    assert.match(message, new RegExp(`Why: writer changed ${job.name}\\.`));
    assert.match(message, /Base: [0-9a-f]{7}/);
  }
  const secondWorktree = status.jobs[1]?.worktree;
  assert.ok(secondWorktree);
  assert.equal(readFileSync(join(secondWorktree, "src.txt"), "utf8"), "writer-lens\nwriter-second\n");

  const log = readFileSync(logPath, "utf8");
  assert.match(log, /=== role=qa job=lens session_input=none env=from-config/);
  assert.match(log, /=== role=qa job=lens session_input=sess-lens-qa/);
  assert.match(log, /=== role=writer job=lens session_input=none/);
  assert.match(log, /REFERENCE-BODY marker/);
  assert.match(log, /finding-lens/);
  assert.match(log, /fixed lens/);

  const inflight = qaJson<{ loop: null; agents: unknown[] }>(["inflight", "--json"], target, env);
  assert.equal(inflight.loop, null);
  assert.equal(inflight.agents.length, 0);

  const diff = qa(["diff"], target, env);
  assert.equal(diff.code, 0, diff.stderr);
  assert.match(diff.stdout, /src\.txt/);

  assert.equal(qa(["apply", "--dry-run"], target, env).code, 0);
  assert.equal(qa(["cleanup"], target, env).code, 1);
  assert.equal(qa(["apply"], target, env).code, 0);
  assert.equal(readFileSync(join(target, "src.txt"), "utf8"), "writer-lens\nwriter-second\n");
  assert.equal(git(target, "rev-parse", "HEAD").trim(), headBefore);

  assert.equal(qa(["cleanup"], target, env).code, 0);
  assert.equal(git(target, "branch", "--list", `qa/${status.run_id}/*`).trim(), "");
  assert.equal(qa(["status", "--json"], target, env).code, 1);
});

test("detached: allow-detached run can auto-checkpoint and apply", { timeout: 120_000 }, () => {
  const { target, home, logPath, stateDir } = setupProject();
  const env = { QA_HOME: home, HARNESS_LOG: logPath, HARNESS_STATE: stateDir };
  git(target, "checkout", "-q", "--detach", "HEAD");
  const headBefore = git(target, "rev-parse", "HEAD").trim();
  assert.equal(qa(["init", "--jobs", "1", "--max-rounds", "1", "--allow-detached"], target, env).code, 0);

  const run = qa(["run"], target, env);
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.equal(qaJson<{ status: string }>(["status", "--json"], target, env).status, "completed");

  const applied = qa(["apply"], target, env);
  assert.equal(applied.code, 0, applied.stdout + applied.stderr);
  assert.equal(readFileSync(join(target, "src.txt"), "utf8"), "writer-lens\n");
  assert.equal(git(target, "rev-parse", "HEAD").trim(), headBefore);
  assert.equal(qa(["cleanup", "--force"], target, env).code, 0);
});
