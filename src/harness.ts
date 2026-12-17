import { spawn } from "node:child_process";
import type { ResolvedHarness, Role } from "./types.ts";
import { QaError, readText, signalProcessGroup } from "./util.ts";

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

export interface TurnHooks {
  onSpawn?: (info: { pid: number; pgid: number }) => void;
  onSession?: (sessionId: string) => void;
  onOutput?: (stream: "stdout" | "stderr", text: string) => void;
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

function matchSessionId(harness: ResolvedHarness, text: string): string | null {
  if (!harness.session_id_regex) return null;
  harness.session_id_regex.lastIndex = 0;
  const match = harness.session_id_regex.exec(text);
  if (!match) return null;
  return match[1] ?? match[0];
}

const CAPTURE_LIMIT = 2 * 1024 * 1024;

function appendLimited(current: string, chunk: string): string {
  const next = current + chunk;
  return next.length <= CAPTURE_LIMIT ? next : next.slice(next.length - CAPTURE_LIMIT);
}

export async function runTurn(input: TurnInput, hooks: TurnHooks = {}): Promise<TurnResult> {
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

  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, value] of Object.entries(input.harness.env)) {
    env[key] = substitute(value, values);
  }
  Object.assign(env, {
    QA_RUN_ID: input.runId,
    QA_JOB: input.job,
    QA_ROLE: input.role,
    QA_WORKTREE: input.worktree,
  });

  return await new Promise<TurnResult>((resolve, reject) => {
    const child = spawn(command, argv.slice(1), {
      cwd: input.worktree,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let timer: NodeJS.Timeout | null = null;
    let killTimer: NodeJS.Timeout | null = null;
    let sessionId: string | null = null;

    if (child.pid) hooks.onSpawn?.({ pid: child.pid, pgid: child.pid });

    const checkSession = (): void => {
      if (sessionId !== null) return;
      const found = matchSessionId(input.harness, `${stdout}\n${stderr}`);
      if (found !== null) {
        sessionId = found;
        hooks.onSession?.(found);
      }
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stdout = appendLimited(stdout, text);
      hooks.onOutput?.("stdout", text);
      checkSession();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stderr = appendLimited(stderr, text);
      hooks.onOutput?.("stderr", text);
      checkSession();
    });

    child.on("error", (error) => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      reject(new QaError(`Cannot run ${command}: ${error.message}`));
    });

    if (input.timeoutMinutes > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        if (child.pid) signalProcessGroup(child.pid, "SIGTERM");
        killTimer = setTimeout(() => {
          if (child.pid) signalProcessGroup(child.pid, "SIGKILL");
        }, 5000);
        killTimer.unref();
      }, input.timeoutMinutes * 60_000);
      timer.unref();
    }

    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      checkSession();
      resolve({
        exitCode: timedOut ? 124 : (code ?? 1),
        reply: stdout,
        stderr,
        timedOut,
        sessionId,
      });
    });
  });
}
