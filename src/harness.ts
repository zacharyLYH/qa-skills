import { appendFileSync } from "node:fs";
import { dirname } from "node:path";
import type { RunState, StepState } from "./types.ts";
import { ensureDir, exec, isoNow, QaError } from "./util.ts";

export interface ShellOutcome {
  command: string;
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

function logHeader(logPath: string, title: string): void {
  ensureDir(dirname(logPath));
  appendFileSync(
    logPath,
    `\n===== ${title} @ ${isoNow()} =====\n`,
    "utf8",
  );
}

export async function runShell(
  command: string,
  cwd: string,
  logPath: string,
  env: NodeJS.ProcessEnv,
  title: string,
  timeoutMs = 30 * 60_000,
): Promise<ShellOutcome> {
  logHeader(logPath, title);
  const result = await exec("sh", ["-c", command], {
    cwd,
    logPath,
    env,
    stream: true,
    timeoutMs,
  });
  return {
    command,
    code: result.timedOut ? 124 : result.code,
    stdout: result.stdout,
    stderr: result.stderr,
    timedOut: result.timedOut,
  };
}

function substitute(token: string, values: Record<string, string>): string {
  // Single pass so placeholders inside {prompt} or {prompt_file} are never re-expanded.
  return token.replace(/\{([a-z_]+)\}/g, (match, key: string) => values[key] ?? match);
}

export function harnessArgv(
  step: StepState,
  promptFile: string,
  prompt: string,
  run: RunState,
  qaBin: string,
): string[] {
  if (step.harness.launch.join(" ").includes("{model}") && !step.harness.model) {
    throw new QaError(
      `Harness "${step.harness.name}" needs a model. Set model in qa.yaml or JOB.md.`,
    );
  }
  const values: Record<string, string> = {
    model: step.harness.model ?? "",
    prompt_file: promptFile,
    prompt,
    workdir: step.worktree ?? "",
    job: step.job,
    step: String(step.step),
    run_id: run.run_id,
    qa: qaBin,
  };
  const argv = step.harness.launch.map((token) => substitute(token, values));
  if (argv.length === 0 || !argv[0]) {
    throw new QaError(`Harness "${step.harness.name}" has an empty launch command`);
  }
  return argv;
}

export async function runHarness(
  step: StepState,
  promptFile: string,
  prompt: string,
  run: RunState,
  qaBin: string,
  logPath: string,
): Promise<{ code: number; timedOut: boolean }> {
  const argv = harnessArgv(step, promptFile, prompt, run, qaBin);
  const command = argv[0];
  if (!command) throw new QaError("Empty harness command");
  const args = argv.slice(1);
  const env: NodeJS.ProcessEnv = {
    QA_RUN_ID: run.run_id,
    QA_RUN_DIR: dirname(dirname(promptFile)),
    QA_STEP: String(step.step),
    QA_JOB: step.job,
    QA_ATTEMPT: String(step.attempts),
    QA_WORKTREE: step.worktree ?? "",
    QA_QA_BIN: qaBin,
  };
  logHeader(logPath, `harness ${step.harness.name}`);
  appendFileSync(logPath, `$ ${argv.map((part) => (part === prompt ? "<prompt>" : part)).join(" ")}\n`, "utf8");
  const result = await exec(command, args, {
    cwd: step.worktree ?? ".",
    logPath,
    env,
    stream: true,
    timeoutMs: step.harness.timeout_minutes * 60_000,
  });
  return { code: result.timedOut ? 124 : result.code, timedOut: result.timedOut };
}
