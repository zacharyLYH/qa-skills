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

function createJob(home: string, name: string, description: string, skills: string[] = []): void {
  const meta: Record<string, unknown> = { name, description };
  if (skills.length > 0) meta.skills = skills;
  write(
    join(home, "jobs", name, "JOB.md"),
    `---
${JSON.stringify(meta, null, 2)}
---

# ${name} lens

Find issues for ${name} and fix them. This lens body is intentionally long enough to be a real prompt.
`,
  );
  write(
    join(home, "jobs", name, "critic", "SKILL.md"),
    `---
name: ${name}-critic
description: Critic skill for ${name}.
allowed-tools: Read, Glob, Grep, List
---

# ${name} critic

Inspect and prove; never edit. End with CLEAN or ISSUES.
`,
  );
  write(
    join(home, "jobs", name, "writer", "SKILL.md"),
    `---
name: ${name}-writer
description: Writer skill for ${name}.
allowed-tools: Read, Glob, Grep, List, Edit, Write
---

# ${name} writer

Fix the Critic's findings with the smallest correct change.
`,
  );
}

export interface Project {
  root: string;
  target: string;
  home: string;
  harness: string;
  logPath: string;
  stateDir: string;
}

export function setupProject(): Project {
  const root = mkdtempSync(join(tmpdir(), "qa-relay-"));
  const target = join(root, "target");
  const home = join(root, "home");
  const harness = join(root, "fake-harness.sh");
  const logPath = join(root, "harness.log");
  const stateDir = join(root, "state");
  mkdirSync(target, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(join(home, "jobs"), { recursive: true });

  write(
    harness,
    `#!/bin/sh
set -e
if [ "$1" = "--session" ]; then
  session="$2"
  shift 2
else
  session=""
fi
prompt_file="$1"
if [ -n "$HARNESS_LOG" ]; then
  {
    printf '=== role=%s job=%s session_input=%s env=%s\\n' "$QA_ROLE" "$QA_JOB" "\${session:-none}" "\${QA_TEST_ENV:-}"
    cat "$prompt_file"
    printf '\\n'
  } >> "$HARNESS_LOG"
fi
if [ -n "$ECHO_PROMPT" ]; then
  cat "$prompt_file"
  printf '\\n'
fi
if [ -n "$FAIL_ROLE" ] && [ "$QA_ROLE" = "$FAIL_ROLE" ]; then
  if [ -z "$FAIL_JOB" ] || [ "$QA_JOB" = "$FAIL_JOB" ]; then exit 9; fi
fi
if [ -n "$SLEEP_ROLE" ] && [ "$QA_ROLE" = "$SLEEP_ROLE" ]; then
  if [ -z "$SLEEP_JOB" ] || [ "$QA_JOB" = "$SLEEP_JOB" ]; then sleep "\${SLEEP_SECONDS:-30}"; fi
fi
if [ "$QA_ROLE" = "writer" ]; then
  printf 'writer-%s\\n' "$QA_JOB" >> src.txt
  printf 'fixed %s\\n' "$QA_JOB"
  if [ -n "$session" ]; then echo "session: $session"; else echo "session: sess-$QA_JOB-writer"; fi
  exit 0
fi
verdict="CLEAN"
if [ "$CRITIC_MODE" = "always-issues" ]; then
  verdict="ISSUES"
elif [ "$CRITIC_MODE" = "malformed-once" ]; then
  marker="\${HARNESS_STATE:-/tmp}/malformed-$QA_JOB"
  if [ ! -f "$marker" ]; then
    touch "$marker"
    printf 'no clear verdict\\n'
    if [ -n "$session" ]; then echo "session: $session"; else echo "session: sess-$QA_JOB-qa"; fi
    exit 0
  fi
  verdict="CLEAN"
elif [ "$CRITIC_MODE" = "clean-no-summary" ]; then
  marker="\${HARNESS_STATE:-/tmp}/no-summary-$QA_JOB"
  if [ ! -f "$marker" ]; then
    touch "$marker"
    printf 'CLEAN\\n'
    if [ -n "$session" ]; then echo "session: $session"; else echo "session: sess-$QA_JOB-qa"; fi
    exit 0
  fi
  verdict="CLEAN"
else
  if grep -q "writer-$QA_JOB" src.txt 2>/dev/null; then verdict="CLEAN"; else verdict="ISSUES"; fi
fi
if [ "$verdict" = "CLEAN" ]; then
  printf 'JOB SUMMARY\\nverified %s\\n\\nChanged: src.txt\\nWhy: writer changed %s.\\nLeft: none\\n\\nCLEAN\\n' "$QA_JOB" "$QA_JOB"
else
  printf 'ISSUES\\nfinding-%s\\n' "$QA_JOB"
fi
if [ -n "$session" ]; then echo "session: $session"; else echo "session: sess-$QA_JOB-qa"; fi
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
            env: { QA_TEST_ENV: "from-config" },
          },
          noregex: {
            launch: ["sh", harness, "{prompt_file}"],
            resume: ["sh", harness, "--session", "{session_id}", "{prompt_file}"],
          },
        },
      },
      null,
      2,
    ),
  );
  write(
    join(home, "jobs", "lens", "shared", "SKILL.md"),
    `---
name: shared
description: Shared reference skill for tests.
---

# Shared reference

REFERENCE-BODY marker for the lens prompt.
`,
  );
  createJob(home, "lens", "Relay lens.", ["shared"]);
  createJob(home, "second", "Second lens.");
  write(
    join(home, "jobs", "_template", "JOB.md"),
    `---
${JSON.stringify({ name: "_template", description: "Ignored template." }, null, 2)}
---

Ignored template body.
`,
  );

  git(target, "init", "-q");
  git(target, "config", "user.name", "Smoke");
  git(target, "config", "user.email", "smoke@example.com");
  write(join(target, "README.md"), "base\n");
  git(target, "add", ".");
  git(target, "commit", "-qm", "init");
  return { root, target, home, harness, logPath, stateDir };
}
