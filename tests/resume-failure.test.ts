import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { qa, qaJson, setupProject, write } from "./support.ts";

test("resume: persisted session ids, override, and --new", { timeout: 120_000 }, () => {
  const { root, target, home } = setupProject();
  const env = { QA_HOME: home };
  assert.equal(qa(["init", "--jobs", "1", "--max-rounds", "3"], target, env).code, 0);

  const qaMessage = join(root, "qa.md");
  const writerMessage = join(root, "writer.md");
  write(qaMessage, "find issues");
  write(writerMessage, "fix issues");

  const firstQa = qaJson<{ session_id: string }>(
    ["turn", "--job", "lens", "--role", "qa", "--message-file", qaMessage, "--json"],
    target,
    env,
  );
  assert.equal(firstQa.session_id, "sess-qa-1");

  const afterQa = qaJson<{ jobs: Array<{ phase: string; qa_session_id: string }> }>(
    ["status", "--json"],
    target,
    env,
  );
  assert.equal(afterQa.jobs[0]?.phase, "writer");
  assert.equal(afterQa.jobs[0]?.qa_session_id, "sess-qa-1");

  assert.equal(
    qa(["session", "--job", "lens", "--role", "qa", "--session", "manual-qa"], target, env).code,
    0,
  );

  const writer = qaJson<{ phase: string }>(
    ["turn", "--job", "lens", "--role", "writer", "--message-file", writerMessage, "--json"],
    target,
    env,
  );
  assert.equal(writer.phase, "qa");

  const resumedQa = qaJson<{ reply: string; session_id: string }>(
    ["turn", "--job", "lens", "--role", "qa", "--message-file", qaMessage, "--json"],
    target,
    env,
  );
  assert.match(resumedQa.reply, /session_input=manual-qa/);
  assert.equal(resumedQa.session_id, "manual-qa");

  const freshWriter = qaJson<{ session_id: string }>(
    ["turn", "--job", "lens", "--role", "writer", "--message-file", writerMessage, "--new", "--json"],
    target,
    env,
  );
  assert.equal(freshWriter.session_id, "sess-writer-1");

  assert.equal(qa(["cleanup", "--force"], target, env).code, 0);
});

test("resume: a non-first turn without a session id is an error", { timeout: 120_000 }, () => {
  const { root, target, home } = setupProject();
  const configPath = join(home, "qa.json");
  const config = JSON.parse(readFileSync(configPath, "utf8")) as {
    defaults: { qa_harness: string; writer_harness: string };
  };
  config.defaults.qa_harness = "noregex";
  config.defaults.writer_harness = "noregex";
  write(configPath, JSON.stringify(config, null, 2));
  const env = { QA_HOME: home };
  assert.equal(qa(["init", "--jobs", "1", "--max-rounds", "3"], target, env).code, 0);

  const qaMessage = join(root, "qa.md");
  const writerMessage = join(root, "writer.md");
  write(qaMessage, "find issues");
  write(writerMessage, "fix issues");
  assert.equal(qa(["turn", "--job", "lens", "--role", "qa", "--message-file", qaMessage], target, env).code, 0);
  assert.equal(qa(["turn", "--job", "lens", "--role", "writer", "--message-file", writerMessage], target, env).code, 0);

  const secondQa = qa(["turn", "--job", "lens", "--role", "qa", "--message-file", qaMessage], target, env);
  assert.equal(secondQa.code, 1);
  assert.match(secondQa.stderr, /No qa session id/);
  assert.equal(qa(["cleanup", "--force"], target, env).code, 0);
});

test("failures: worker exit halts, unknown flags and dirty init are errors", { timeout: 120_000 }, () => {
  const { root, target, home } = setupProject();
  const env = { QA_HOME: home };
  assert.equal(qa(["init", "--jobs", "1", "--max-rounds", "2"], target, env).code, 0);

  const message = join(root, "qa.md");
  write(message, "find issues");

  const wrongOrder = qa(["turn", "--job", "lens", "--role", "writer", "--message-file", message], target, env);
  assert.equal(wrongOrder.code, 1);
  assert.match(wrongOrder.stderr, /expected the qa turn/);

  const failed = qa(
    ["turn", "--job", "lens", "--role", "qa", "--message-file", message, "--json"],
    target,
    { ...env, FAIL_ROLE: "qa" },
  );
  assert.equal(failed.code, 1);
  const failedTurn = JSON.parse(failed.stdout) as { ok: boolean; exit_code: number; phase: string };
  assert.equal(failedTurn.ok, false);
  assert.equal(failedTurn.exit_code, 9);
  assert.equal(failedTurn.phase, "qa");

  const halted = qaJson<{ status: string }>(["status", "--json"], target, env);
  assert.equal(halted.status, "halted");
  const blockedCheckpoint = qa(["checkpoint", "--job", "lens"], target, env);
  assert.equal(blockedCheckpoint.code, 1);
  assert.match(blockedCheckpoint.stderr, /halted/);

  const recovered = qaJson<{ ok: boolean }>(
    ["turn", "--job", "lens", "--role", "qa", "--message-file", message, "--json"],
    target,
    env,
  );
  assert.equal(recovered.ok, true);
  assert.equal(qaJson<{ status: string }>(["status", "--json"], target, env).status, "running");
  assert.equal(qa(["cleanup", "--force"], target, env).code, 0);

  const unknownFlag = qa(["list", "--nope"], target, env);
  assert.equal(unknownFlag.code, 2);
  assert.match(unknownFlag.stderr, /unknown flag --nope/);

  const dirty = setupProject();
  write(join(dirty.target, "untracked.txt"), "dirty\n");
  const dirtyInit = qa(["init", "--jobs", "1", "--max-rounds", "2"], dirty.target, { QA_HOME: dirty.home });
  assert.equal(dirtyInit.code, 1);
  assert.match(dirtyInit.stderr, /dirty/);

  const missingRounds = qa(["init", "--jobs", "1"], dirty.target, { QA_HOME: dirty.home });
  assert.equal(missingRounds.code, 1);
  assert.match(missingRounds.stderr, /--max-rounds is required/);
});
