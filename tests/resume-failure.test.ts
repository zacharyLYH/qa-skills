import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { git, qa, qaJson, setupProject, write } from "./support.ts";

test("verdict: malformed critic verdict gets one retry", { timeout: 120_000 }, () => {
  const { target, home, logPath, stateDir } = setupProject();
  const env = {
    QA_HOME: home,
    HARNESS_LOG: logPath,
    HARNESS_STATE: stateDir,
    CRITIC_MODE: "malformed-once",
    ECHO_PROMPT: "1",
  };
  assert.equal(qa(["init", "--jobs", "1", "--max-rounds", "1"], target, env).code, 0);
  const run = qa(["run"], target, env);
  assert.equal(run.code, 0, run.stdout + run.stderr);

  const status = qaJson<{
    status: string;
    jobs: Array<{ phase: string; qa_session_id: string | null; writer_session_id: string | null }>;
  }>(["status", "--json"], target, env);
  assert.equal(status.status, "completed");
  assert.equal(status.jobs[0]?.phase, "done");
  assert.equal(status.jobs[0]?.qa_session_id, "sess-lens-qa");
  assert.equal(status.jobs[0]?.writer_session_id, null);

  const log = readFileSync(logPath, "utf8");
  assert.equal((log.match(/=== role=qa job=lens/g) ?? []).length, 2);
  assert.equal((log.match(/=== role=writer job=lens/g) ?? []).length, 0);
  assert.equal(qa(["cleanup", "--force"], target, env).code, 0);
});

test("summary: clean without JOB SUMMARY gets one retry", { timeout: 120_000 }, () => {
  const { target, home, logPath, stateDir } = setupProject();
  const env = {
    QA_HOME: home,
    HARNESS_LOG: logPath,
    HARNESS_STATE: stateDir,
    CRITIC_MODE: "clean-no-summary",
  };
  assert.equal(qa(["init", "--jobs", "1", "--max-rounds", "1"], target, env).code, 0);
  const run = qa(["run"], target, env);
  assert.equal(run.code, 0, run.stdout + run.stderr);

  const status = qaJson<{
    status: string;
    jobs: Array<{ phase: string; commit: string | null }>;
  }>(["status", "--json"], target, env);
  assert.equal(status.status, "completed");
  assert.equal(status.jobs[0]?.phase, "done");
  const commit = status.jobs[0]?.commit;
  assert.ok(commit);
  const message = git(target, "show", "-s", "--format=%B", commit);
  assert.match(message, /\): verified lens/m);
  assert.equal((readFileSync(logPath, "utf8").match(/=== role=qa job=lens/g) ?? []).length, 2);
  assert.equal(qa(["cleanup", "--force"], target, env).code, 0);
});

test("limits: max rounds is critic+writer loops and rerun restarts incomplete job", { timeout: 120_000 }, () => {
  const project = setupProject();
  const { target, home, logPath, stateDir } = project;
  const baseEnv = { QA_HOME: home, HARNESS_LOG: logPath, HARNESS_STATE: stateDir };
  assert.equal(qa(["init", "--jobs", "1", "--max-rounds", "2"], target, baseEnv).code, 0);

  const haltedRun = qa(["run"], target, { ...baseEnv, CRITIC_MODE: "always-issues" });
  assert.equal(haltedRun.code, 1);
  const halted = qaJson<{
    status: string;
    halt_reason?: string;
    jobs: Array<{ phase: string; round: number; worktree: string }>;
  }>(["status", "--json"], target, baseEnv);
  assert.equal(halted.status, "halted");
  assert.match(halted.halt_reason ?? "", /max rounds \(2\) reached/);
  assert.equal(halted.jobs[0]?.phase, "qa");
  assert.equal(halted.jobs[0]?.round, 3);

  const log = readFileSync(logPath, "utf8");
  assert.equal((log.match(/=== role=qa job=lens/g) ?? []).length, 3);
  assert.equal((log.match(/=== role=writer job=lens/g) ?? []).length, 2);

  const rerun = qa(["run"], target, baseEnv);
  assert.equal(rerun.code, 0, rerun.stdout + rerun.stderr);
  assert.match(rerun.stdout, /restarting lens from scratch/);
  const completed = qaJson<{
    status: string;
    jobs: Array<{ phase: string; round: number; worktree: string }>;
  }>(["status", "--json"], target, baseEnv);
  assert.equal(completed.status, "completed");
  assert.equal(completed.jobs[0]?.phase, "done");
  assert.equal(completed.jobs[0]?.round, 2);
  const worktree = completed.jobs[0]?.worktree;
  assert.ok(worktree);
  assert.equal(readFileSync(join(worktree, "src.txt"), "utf8"), "writer-lens\n");
  assert.equal(qa(["cleanup", "--force"], target, baseEnv).code, 0);
});

test("restart: completed jobs stay done and the failed job restarts from its base", { timeout: 120_000 }, () => {
  const { target, home, logPath, stateDir } = setupProject();
  const env = { QA_HOME: home, HARNESS_LOG: logPath, HARNESS_STATE: stateDir };
  assert.equal(qa(["init", "--jobs", "1,2", "--max-rounds", "1"], target, env).code, 0);

  const failed = qa(["run"], target, { ...env, FAIL_ROLE: "qa", FAIL_JOB: "second" });
  assert.equal(failed.code, 1);
  const halted = qaJson<{
    status: string;
    jobs: Array<{ name: string; phase: string; commit: string | null }>;
  }>(["status", "--json"], target, env);
  assert.equal(halted.status, "halted");
  assert.equal(halted.jobs[0]?.phase, "done");
  const firstCommit = halted.jobs[0]?.commit;
  assert.ok(firstCommit);
  assert.equal(halted.jobs[1]?.phase, "qa");

  const rerun = qa(["run"], target, env);
  assert.equal(rerun.code, 0, rerun.stdout + rerun.stderr);
  assert.match(rerun.stdout, /restarting second from scratch/);
  const completed = qaJson<{
    status: string;
    jobs: Array<{ name: string; phase: string; commit: string | null }>;
  }>(["status", "--json"], target, env);
  assert.equal(completed.status, "completed");
  assert.equal(completed.jobs[0]?.commit, firstCommit);
  assert.equal(completed.jobs[1]?.phase, "done");
  assert.equal(qa(["cleanup", "--force"], target, env).code, 0);
});

test("failures: worker exit, missing session, unknown flags, dirty init", { timeout: 120_000 }, () => {
  const project = setupProject();
  const { target, home, logPath, stateDir } = project;
  const env = { QA_HOME: home, HARNESS_LOG: logPath, HARNESS_STATE: stateDir };
  assert.equal(qa(["init", "--jobs", "1", "--max-rounds", "2"], target, env).code, 0);

  const failed = qa(["run"], target, { ...env, FAIL_ROLE: "qa", FAIL_JOB: "lens" });
  assert.equal(failed.code, 1);
  const halted = qaJson<{ status: string; halt_reason?: string }>(["status", "--json"], target, env);
  assert.equal(halted.status, "halted");
  assert.match(halted.halt_reason ?? "", /critic exited 9/);
  assert.equal(qa(["cleanup", "--force"], target, env).code, 0);

  const noRegex = setupProject();
  const configPath = join(noRegex.home, "qa.json");
  const config = JSON.parse(readFileSync(configPath, "utf8")) as {
    defaults: { qa_harness: string; writer_harness: string };
  };
  config.defaults.qa_harness = "noregex";
  config.defaults.writer_harness = "noregex";
  write(configPath, JSON.stringify(config, null, 2));
  const noRegexEnv = {
    QA_HOME: noRegex.home,
    HARNESS_LOG: noRegex.logPath,
    HARNESS_STATE: noRegex.stateDir,
  };
  assert.equal(qa(["init", "--jobs", "1", "--max-rounds", "3"], noRegex.target, noRegexEnv).code, 0);
  const noSession = qa(["run"], noRegex.target, noRegexEnv);
  assert.equal(noSession.code, 1);
  const noSessionStatus = qaJson<{ status: string; halt_reason?: string }>(
    ["status", "--json"],
    noRegex.target,
    noRegexEnv,
  );
  assert.equal(noSessionStatus.status, "halted");
  assert.match(noSessionStatus.halt_reason ?? "", /No qa session id/);
  assert.equal(qa(["cleanup", "--force"], noRegex.target, noRegexEnv).code, 0);

  const unknownFlag = qa(["list", "--nope"], target, env);
  assert.equal(unknownFlag.code, 2);
  assert.match(unknownFlag.stderr, /unknown flag --nope/);

  const dirty = setupProject();
  write(join(dirty.target, "untracked.txt"), "dirty\n");
  const dirtyInit = qa(["init", "--jobs", "1", "--max-rounds", "2"], dirty.target, { QA_HOME: dirty.home });
  assert.equal(dirtyInit.code, 1);
  assert.match(dirtyInit.stderr, /dirty/);

  const missingRounds = qa(["init", "--jobs", "1"], target, env);
  assert.equal(missingRounds.code, 1);
  assert.match(missingRounds.stderr, /--max-rounds is required/);
});
