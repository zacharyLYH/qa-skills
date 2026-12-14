import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const qa = join(repoRoot, "bin", "qa");

function run(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv = {},
): { code: number; stdout: string; stderr: string } {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env, NO_COLOR: "1" },
  });
  return {
    code: result.status ?? 1,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function git(cwd: string, ...args: string[]): string {
  const result = run("git", args, cwd);
  assert.equal(result.code, 0, result.stderr);
  return result.stdout;
}

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, "utf8");
}

test("snapshot, run, verify, apply, cleanup", { timeout: 120_000 }, () => {
  const root = mkdtempSync(join(tmpdir(), "qa-smoke-"));
  const target = join(root, "target");
  const home = join(root, "home");
  mkdirSync(target, { recursive: true });
  mkdirSync(join(home, "jobs", "worker"), { recursive: true });

  const harness = join(root, "fake-harness.sh");
  write(
    harness,
    `#!/bin/sh
set -e
printf 'fixed\\n' >> src.txt
printf 'changed\\n' >> notes.txt
"$QA_QA_BIN" findings add --run "$QA_RUN_ID" --step "$QA_STEP" --job "$QA_JOB" --attempt "$QA_ATTEMPT" --severity medium --file notes.txt --line 1 --summary "fake finding"
`,
  );
  run("chmod", ["+x", harness], root);

  write(
    join(home, "qa.yaml"),
    `version: 1
defaults:
  harness: fake
  timeout_minutes: 5
  setup: []
harnesses:
  fake:
    launch:
      - sh
      - ${JSON.stringify(harness)}
      - "{prompt_file}"
jobs:
  - worker
`,
  );
  write(
    join(home, "jobs", "worker", "JOB.md"),
    `---
name: worker
description: Smoke-test worker.
mode: fix
status: ready
setup: []
gate:
  commands:
    - test -f src.txt
    - grep -q fixed src.txt
  require_changes: true
  require_findings: true
---

# Worker

Apply the smoke-test change and log one finding. This body is intentionally long enough
for the runner's minimal prompt check.
`,
  );

  git(target, "init", "-q");
  git(target, "config", "user.name", "Smoke");
  git(target, "config", "user.email", "smoke@example.com");
  write(join(target, "README.md"), "base\n");
  git(target, "add", ".");
  git(target, "commit", "-qm", "init");
  write(join(target, "README.md"), "base\ndirty\n");
  write(join(target, "notes.txt"), "untracked\n");
  const headBefore = git(target, "rev-parse", "HEAD").trim();

  const env = { QA_HOME: home };
  const started = run(qa, ["run", "--jobs", "1"], target, env);
  assert.equal(started.code, 0, started.stdout + started.stderr);
  assert.match(started.stdout, /run .* completed/);

  const status = run(qa, ["status", "--json"], target, env);
  assert.equal(status.code, 0, status.stderr);
  const state = JSON.parse(status.stdout) as {
    status: string;
    steps: Array<{ status: string; commit: string; log: string }>;
    base_commit: string;
    run_id: string;
  };
  assert.equal(state.status, "completed");
  assert.equal(state.steps[0]?.status, "completed");
  assert.ok(state.steps[0]?.commit);

  const worktree = join(target, ".qa", "runs", state.run_id, "wt-1-worker");
  assert.equal(readFileSync(join(worktree, "src.txt"), "utf8"), "fixed\n");
  assert.equal(readFileSync(join(worktree, "README.md"), "utf8"), "base\ndirty\n");
  assert.equal(readFileSync(join(worktree, "notes.txt"), "utf8"), "untracked\nchanged\n");
  assert.equal(readFileSync(join(target, "README.md"), "utf8"), "base\ndirty\n");

  const diff = run(qa, ["diff", "--stat"], target, env);
  assert.equal(diff.code, 0, diff.stderr);
  assert.match(diff.stdout, /src\.txt/);

  const dry = run(qa, ["apply", "--dry-run"], target, env);
  assert.equal(dry.code, 0, dry.stdout + dry.stderr);
  assert.match(dry.stdout, /patch checks clean/);

  const apply = run(qa, ["apply"], target, env);
  assert.equal(apply.code, 0, apply.stdout + apply.stderr);
  assert.equal(readFileSync(join(target, "src.txt"), "utf8"), "fixed\n");
  assert.equal(readFileSync(join(target, "README.md"), "utf8"), "base\ndirty\n");
  assert.equal(readFileSync(join(target, "notes.txt"), "utf8"), "untracked\nchanged\n");

  const cleanup = run(qa, ["cleanup"], target, env);
  assert.equal(cleanup.code, 0, cleanup.stdout + cleanup.stderr);
  assert.equal(git(target, "branch", "--list", "qa/*").trim(), "");
  assert.throws(() =>
    readFileSync(join(target, ".qa", "runs", state.run_id, "state.json")),
  );
  assert.equal(git(target, "rev-parse", "HEAD").trim(), headBefore);
});
