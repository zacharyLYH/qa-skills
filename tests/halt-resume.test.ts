import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
  return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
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

function jobManifest(name: string): string {
  return `---
name: ${name}
description: Halt/resume smoke job.
mode: fix
status: ready
setup: []
gate:
  commands:
    - test -f ${name}.txt
  require_changes: true
  require_findings: false
---

# ${name}

Write ${name}.txt. The body is long enough for the runner's prompt check.
`;
}

test("gate failure halts the queue and resume reruns the failed step", { timeout: 120_000 }, () => {
  const root = mkdtempSync(join(tmpdir(), "qa-halt-"));
  const target = join(root, "target");
  const home = join(root, "home");
  const marker = join(root, "fail-once");
  mkdirSync(target, { recursive: true });
  mkdirSync(join(home, "jobs", "worker"), { recursive: true });
  mkdirSync(join(home, "jobs", "worker2"), { recursive: true });

  const harness = join(root, "fake-harness.sh");
  write(
    harness,
    `#!/bin/sh
set -e
if [ -f "$FAIL_ONCE" ]; then
  rm -f "$FAIL_ONCE"
  exit 9
fi
name=$(basename "$PWD")
case "$name" in
  wt-*-worker)
    printf 'one\\n' > worker.txt
    "$QA_QA_BIN" learn add --run "$QA_RUN_ID" --step "$QA_STEP" --job "$QA_JOB" --attempt "$QA_ATTEMPT" --kind workflow --summary "worker setup gotcha" >/dev/null
    ;;
  wt-*-worker2)
    grep -q "worker setup gotcha" "$1" || { echo "missing learning in prompt" >&2; exit 8; }
    printf 'two\\n' > worker2.txt
    ;;
esac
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
  - worker2
`,
  );
  write(join(home, "jobs", "worker", "JOB.md"), jobManifest("worker"));
  write(join(home, "jobs", "worker2", "JOB.md"), jobManifest("worker2"));

  git(target, "init", "-q");
  git(target, "config", "user.name", "Smoke");
  git(target, "config", "user.email", "smoke@example.com");
  write(join(target, "README.md"), "base\n");
  git(target, "add", ".");
  git(target, "commit", "-qm", "init");

  write(marker, "fail\n");
  const env = { QA_HOME: home, FAIL_ONCE: marker };

  const started = run(qa, ["run", "--jobs", "1,2"], target, env);
  assert.equal(started.code, 1, started.stdout + started.stderr);
  assert.match(started.stderr, /queue halted/);

  const halted = JSON.parse(run(qa, ["status", "--json"], target, env).stdout) as {
    status: string;
    steps: Array<{ status: string; branch: string | null }>;
    run_id: string;
  };
  assert.equal(halted.status, "halted");
  assert.equal(halted.steps[0]?.status, "failed");
  assert.equal(halted.steps[1]?.status, "pending");
  assert.ok(existsSync(join(target, ".qa", "runs", halted.run_id, "wt-1-worker")));
  assert.ok(!existsSync(join(target, ".qa", "runs", halted.run_id, "wt-2-worker2")));

  const resumed = run(qa, ["resume"], target, env);
  assert.equal(resumed.code, 0, resumed.stdout + resumed.stderr);

  const done = JSON.parse(run(qa, ["status", "--json"], target, env).stdout) as {
    status: string;
    steps: Array<{ status: string; attempts: number }>;
    run_id: string;
  };
  assert.equal(done.status, "completed");
  assert.equal(done.steps[0]?.status, "completed");
  assert.equal(done.steps[0]?.attempts, 2);
  assert.equal(done.steps[1]?.status, "completed");
  assert.equal(
    readFileSync(join(target, ".qa", "runs", done.run_id, "wt-2-worker2", "worker2.txt"), "utf8"),
    "two\n",
  );
  const learnings = JSON.parse(run(qa, ["learn", "list", "--json"], target, env).stdout) as Array<{
    id: string;
    summary: string;
  }>;
  assert.equal(learnings.length, 1);
  assert.equal(learnings[0]?.summary, "worker setup gotcha");

  const cleanup = run(qa, ["cleanup", "--force"], target, env);
  assert.equal(cleanup.code, 0, cleanup.stdout + cleanup.stderr);
});
