import type { ResolvedHarness, Role } from "./types.ts";
import { QaError, exec, readText } from "./util.ts";

export interface TurnInput {
  harness: ResolvedHarness;
  promptFile: string;
  worktree: string;
  runId: string;
  job: string;
  role: Role;
  sessionId: string | null;
  timeoutMinutes: number;
}

export interface TurnResult {
  exitCode: number;
  reply: string;
  stderr: string;
  timedOut: boolean;
  sessionId: string | null;
}

function substitute(template: string, values: Record<string, string>): string {
  return template.replace(/\{([a-z_]+)\}/g, (match, key: string) => values[key] ?? match);
}

function buildTurnArgv(input: TurnInput, values: Record<string, string>): string[] {
  const template = input.sessionId ? input.harness.resume : input.harness.launch;
  if (!template) {
    throw new QaError(`Harness "${input.harness.name}" has no resume template; cannot continue a session`);
  }
  const argv = template.map((token) => substitute(token, values));
  if (!argv[0]) throw new QaError(`Harness "${input.harness.name}" has an empty launch command`);
  return argv;
}

function extractSessionId(harness: ResolvedHarness, stdout: string, stderr: string): string | null {
  if (!harness.session_id_regex) return null;
  const match = harness.session_id_regex.exec(stdout) ?? harness.session_id_regex.exec(stderr);
  if (!match) return null;
  return match[1] ?? match[0];
}

export async function runTurn(input: TurnInput): Promise<TurnResult> {
  const values: Record<string, string> = {
    model: input.harness.model ?? "",
    prompt: readText(input.promptFile),
    prompt_file: input.promptFile,
    session_id: input.sessionId ?? "",
    workdir: input.worktree,
    job: input.job,
    role: input.role,
    run_id: input.runId,
  };
  const argv = buildTurnArgv(input, values);
  const command = argv[0];
  if (!command) throw new QaError(`Harness "${input.harness.name}" has an empty command`);

  const result = await exec(command, argv.slice(1), {
    cwd: input.worktree,
    quiet: true,
    timeoutMs: input.timeoutMinutes * 60_000,
    env: {
      QA_RUN_ID: input.runId,
      QA_JOB: input.job,
      QA_ROLE: input.role,
      QA_WORKTREE: input.worktree,
    },
  });

  return {
    exitCode: result.timedOut ? 124 : result.code,
    reply: result.stdout,
    stderr: result.stderr,
    timedOut: result.timedOut,
    sessionId: extractSessionId(input.harness, result.stdout, result.stderr),
  };
}
