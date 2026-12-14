import { spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import { dirname, join } from "node:path";

export class QaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QaError";
  }
}

export interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Map<string, string | boolean>;
}

const BOOLEAN_FLAGS = new Set([
  "help",
  "version",
  "dry-run",
  "force",
  "patch",
  "json",
  "keep-artifacts",
  "quiet",
  "allow-detached",
  "3way",
]);

const VALUE_FLAGS = new Set([
  "jobs",
  "run",
  "to",
  "from",
  "step",
  "status",
  "job",
  "severity",
  "file",
  "line",
  "summary",
  "details",
  "kind",
  "note",
  "config",
  "model",
  "harness",
  "timeout",
  "attempt",
]);

export function parseArgv(argv: string[]): ParsedArgs {
  const flags = new Map<string, string | boolean>();
  const positionals: string[] = [];
  let command = "";
  let endOfFlags = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? "";
    if (endOfFlags) {
      if (!command) command = token;
      else positionals.push(token);
      continue;
    }
    if (token === "--") {
      endOfFlags = true;
      continue;
    }
    if (token === "-h") {
      flags.set("help", true);
      continue;
    }
    if (token.startsWith("--")) {
      const raw = token.slice(2);
      const eq = raw.indexOf("=");
      const name = eq === -1 ? raw : raw.slice(0, eq);
      if (eq !== -1) {
        flags.set(name, raw.slice(eq + 1));
        continue;
      }
      if (BOOLEAN_FLAGS.has(name)) {
        flags.set(name, true);
        continue;
      }
      if (VALUE_FLAGS.has(name)) {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith("--")) {
          throw new QaError(`--${name} needs a value`);
        }
        flags.set(name, next);
        i += 1;
        continue;
      }
      // Unknown flags become booleans; this keeps forward compatibility cheap.
      flags.set(name, true);
      continue;
    }
    if (!command) command = token;
    else positionals.push(token);
  }

  return { command, positionals, flags };
}

export function flagString(args: ParsedArgs, name: string): string | undefined {
  const value = args.flags.get(name);
  return typeof value === "string" ? value : undefined;
}

export function flagBool(args: ParsedArgs, name: string): boolean {
  return args.flags.get(name) === true;
}

export function isoNow(): string {
  return new Date().toISOString();
}

export function makeRunId(): string {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z")
    .replace("T", "-")
    .replace("Z", "");
  const random = Math.random().toString(16).slice(2, 6).padEnd(4, "0");
  return `${stamp}-${random}`;
}

export function shortSha(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 7) : "-";
}

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function pathExists(path: string): boolean {
  return existsSync(path);
}

export function ensureDir(path: string): void {
  mkdirSync(path, { recursive: true });
}

export function readText(path: string): string {
  return readFileSync(path, "utf8");
}

export function writeText(path: string, content: string): void {
  ensureDir(dirname(path));
  writeFileSync(path, content, "utf8");
}

export function writeJsonAtomic(path: string, value: unknown): void {
  ensureDir(dirname(path));
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  renameSync(tmp, path);
}

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

export function listDir(path: string): string[] {
  if (!existsSync(path)) return [];
  return readdirSync(path).sort();
}

export function removeDir(path: string): void {
  rmSync(path, { recursive: true, force: true });
}

export function copyPathPreservingSymlink(source: string, target: string): void {
  ensureDir(dirname(target));
  const stat = lstatSync(source);
  if (stat.isSymbolicLink()) {
    symlinkSync(readlinkSync(source), target);
    return;
  }
  copyFileSync(source, target);
  chmodSync(target, stat.mode);
}

export function realpathOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

export function stripTrailingSlash(path: string): string {
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

export function joinFrom(root: string, ...parts: string[]): string {
  return join(root, ...parts);
}

export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new QaError(message);
}

export interface ExecOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  logPath?: string;
  timeoutMs?: number;
  stream?: boolean;
  quiet?: boolean;
  input?: string;
  captureLimit?: number;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

const DEFAULT_CAPTURE_LIMIT = 2 * 1024 * 1024;

function appendLimited(current: string, chunk: string, limit: number): string {
  const next = current + chunk;
  if (next.length <= limit) return next;
  return next.slice(next.length - limit);
}

export async function exec(
  command: string,
  args: string[],
  options: ExecOptions,
): Promise<ExecResult> {
  const limit = options.captureLimit ?? DEFAULT_CAPTURE_LIMIT;
  let logStream: ReturnType<typeof createWriteStream> | null = null;
  if (options.logPath) {
    ensureDir(dirname(options.logPath));
    logStream = createWriteStream(options.logPath, { flags: "a" });
  }

  return await new Promise<ExecResult>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let timer: NodeJS.Timeout | null = null;
    let killTimer: NodeJS.Timeout | null = null;

    const write = (stream: NodeJS.WriteStream, text: string): void => {
      if (!options.quiet) stream.write(text);
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stdout = appendLimited(stdout, text, limit);
      logStream?.write(text);
      if (options.stream) write(process.stdout, text);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stderr = appendLimited(stderr, text, limit);
      logStream?.write(text);
      if (options.stream) write(process.stderr, text);
    });

    child.on("error", (error) => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      logStream?.end();
      reject(new QaError(`Cannot run ${command}: ${error.message}`));
    });

    if (options.timeoutMs && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        logStream?.write(`\n[qa] timeout after ${options.timeoutMs}ms\n`);
        try {
          if (child.pid) process.kill(-child.pid, "SIGTERM");
        } catch {
          child.kill("SIGTERM");
        }
        killTimer = setTimeout(() => {
          try {
            if (child.pid) process.kill(-child.pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        }, 5000);
        killTimer.unref();
      }, options.timeoutMs);
      timer.unref();
    }

    if (options.input !== undefined) {
      child.stdin?.end(options.input);
    } else {
      child.stdin?.end();
    }

    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      logStream?.end();
      resolve({ code: code ?? 1, stdout, stderr, timedOut });
    });
  });
}

export function formatDuration(startIso: string, endIso: string): string {
  const ms = Math.max(0, Date.parse(endIso) - Date.parse(startIso));
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}m${rest}s`;
}
