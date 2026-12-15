import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = fileURLToPath(new URL("..", import.meta.url));
export const cli = join(repoRoot, "src", "cli.ts");

export interface RunOutput {
  code: number;
  stdout: string;
  stderr: string;
}

export function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): RunOutput {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env, NO_COLOR: "1" },
  });
  return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
}

export function git(cwd: string, ...args: string[]): string {
  const result = run("git", args, cwd);
  assert.equal(result.code, 0, result.stderr);
  return result.stdout;
}

export function qa(args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): RunOutput {
  return run(process.execPath, [cli, ...args], cwd, env);
}

export function qaJson<T>(args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): T {
  const result = qa(args, cwd, env);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  return JSON.parse(result.stdout) as T;
}

export function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, "utf8");
}

export function setupProject(): { root: string; target: string; home: string } {
  const root = mkdtempSync(join(tmpdir(), "qa-relay-"));
  const target = join(root, "target");
  const home = join(root, "home");
  const harness = join(root, "fake-harness.sh");
  mkdirSync(target, { recursive: true });
  mkdirSync(join(home, "jobs", "lens"), { recursive: true });

  write(
    harness,
    `#!/bin/sh
set -e
if [ -n "$FAIL_ROLE" ] && [ "$QA_ROLE" = "$FAIL_ROLE" ]; then
  exit 9
fi
session=""
if [ "$1" = "--session" ]; then
  session="$2"
  shift 2
fi
prompt_file="$1"
echo "role=$QA_ROLE session_input=\${session:-none} prompt=$(cat "$prompt_file")"
if [ "$QA_ROLE" = "writer" ]; then
  printf 'writer-%s\\n' "\${session:-none}" >> src.txt
fi
if [ -n "$session" ]; then echo "session: $session"; else echo "session: sess-$QA_ROLE-1"; fi
`,
  );
  run("chmod", ["+x", harness], root);

  write(
    join(home, "qa.json"),
    JSON.stringify(
      {
        version: 1,
        defaults: { qa_harness: "fake", writer_harness: "fake", timeout_minutes: 5 },
        harnesses: {
          fake: {
            launch: ["sh", harness, "{prompt_file}"],
            resume: ["sh", harness, "--session", "{session_id}", "{prompt_file}"],
            session_id_regex: "session: (sess-[a-z0-9-]+)",
          },
          noregex: {
            launch: ["sh", harness, "{prompt_file}"],
            resume: ["sh", harness, "--session", "{session_id}", "{prompt_file}"],
          },
        },
        jobs: ["lens"],
      },
      null,
      2,
    ),
  );
  write(
    join(home, "jobs", "lens", "JOB.md"),
    `---
${JSON.stringify({ name: "lens", description: "Relay lens." }, null, 2)}
---

# Lens

Find issues and fix them. This body is intentionally long enough to be a real prompt.
`,
  );

  git(target, "init", "-q");
  git(target, "config", "user.name", "Smoke");
  git(target, "config", "user.email", "smoke@example.com");
  write(join(target, "README.md"), "base\n");
  git(target, "add", ".");
  git(target, "commit", "-qm", "init");
  return { root, target, home };
}
