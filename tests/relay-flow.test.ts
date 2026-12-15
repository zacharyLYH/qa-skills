import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { git, qa, qaJson, setupProject, write } from "./support.ts";

test("relay: qa then writer, resume, checkpoint, apply, cleanup", { timeout: 120_000 }, () => {
  const { root, target, home } = setupProject();
  const env = { QA_HOME: home };
  const headBefore = git(target, "rev-parse", "HEAD").trim();

  assert.equal(qa(["init", "--jobs", "1", "--max-rounds", "2"], target, env).code, 0);

  const started = qaJson<{ jobs: Array<{ phase: string; round: number }> }>(["status", "--json"], target, env);
  assert.equal(started.jobs[0]?.phase, "qa");
  assert.equal(started.jobs[0]?.round, 1);

  const qaMessage = join(root, "qa-1.md");
  write(qaMessage, "round 1: find issues");
  const firstQa = qaJson<{ ok: boolean; session_id: string; phase: string }>(
    ["turn", "--job", "lens", "--role", "qa", "--message-file", qaMessage, "--json"],
    target,
    env,
  );
  assert.equal(firstQa.ok, true);
  assert.equal(firstQa.session_id, "sess-qa-1");
  assert.equal(firstQa.phase, "writer");

  const writerMessage = join(root, "writer-1.md");
  write(writerMessage, "fix the finding");
  const firstWriter = qaJson<{ ok: boolean; session_id: string; phase: string; round: number }>(
    ["turn", "--job", "lens", "--role", "writer", "--message-file", writerMessage, "--json"],
    target,
    env,
  );
  assert.equal(firstWriter.ok, true);
  assert.equal(firstWriter.session_id, "sess-writer-1");
  assert.equal(firstWriter.phase, "qa");
  assert.equal(firstWriter.round, 2);

  const secondQa = qaJson<{ ok: boolean; session_id: string; reply: string; phase: string }>(
    ["turn", "--job", "lens", "--role", "qa", "--message-file", qaMessage, "--json"],
    target,
    env,
  );
  assert.equal(secondQa.ok, true);
  assert.equal(secondQa.session_id, "sess-qa-1");
  assert.match(secondQa.reply, /session_input=sess-qa-1/);
  assert.equal(secondQa.phase, "writer");

  const status = qaJson<{ run_id: string; status: string; jobs: Array<{ worktree: string }> }>(
    ["status", "--json"],
    target,
    env,
  );
  const worktree = status.jobs[0]?.worktree;
  assert.ok(worktree);
  assert.equal(readFileSync(join(worktree, "src.txt"), "utf8"), "writer-none\n");

  assert.equal(qa(["checkpoint", "--job", "lens"], target, env).code, 0);
  assert.equal(qaJson<{ status: string }>(["status", "--json"], target, env).status, "completed");

  const diff = qa(["diff"], target, env);
  assert.equal(diff.code, 0, diff.stderr);
  assert.match(diff.stdout, /src\.txt/);

  assert.equal(qa(["apply", "--dry-run"], target, env).code, 0);
  assert.equal(qa(["cleanup"], target, env).code, 1);
  assert.equal(qa(["apply"], target, env).code, 0);
  assert.equal(readFileSync(join(target, "src.txt"), "utf8"), "writer-none\n");
  assert.equal(git(target, "rev-parse", "HEAD").trim(), headBefore);

  assert.equal(qa(["cleanup"], target, env).code, 0);
  assert.equal(git(target, "branch", "--list", `qa/${status.run_id}/*`).trim(), "");
  assert.equal(qa(["status", "--json"], target, env).code, 1);
});

test("detached: allow-detached run can checkpoint and apply", { timeout: 120_000 }, () => {
  const { root, target, home } = setupProject();
  const env = { QA_HOME: home };
  git(target, "checkout", "-q", "--detach", "HEAD");
  const headBefore = git(target, "rev-parse", "HEAD").trim();
  assert.equal(qa(["init", "--jobs", "1", "--max-rounds", "2", "--allow-detached"], target, env).code, 0);

  const qaMessage = join(root, "detached-qa.md");
  write(qaMessage, "find issues");
  assert.equal(qa(["turn", "--job", "lens", "--role", "qa", "--message-file", qaMessage], target, env).code, 0);

  const writerMessage = join(root, "detached-writer.md");
  write(writerMessage, "fix them");
  assert.equal(qa(["turn", "--job", "lens", "--role", "writer", "--message-file", writerMessage], target, env).code, 0);

  assert.equal(qa(["checkpoint", "--job", "lens"], target, env).code, 0);
  const applied = qa(["apply"], target, env);
  assert.equal(applied.code, 0, applied.stdout + applied.stderr);
  assert.equal(readFileSync(join(target, "src.txt"), "utf8"), "writer-none\n");
  assert.equal(git(target, "rev-parse", "HEAD").trim(), headBefore);
  assert.equal(qa(["cleanup", "--force"], target, env).code, 0);
});
