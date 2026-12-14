import { spawn } from "node:child_process";
import { createWriteStream, lstatSync, readlinkSync, statSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  QaError,
  copyPathPreservingSymlink,
  ensureDir,
  exec,
  listDir,
  pathExists,
  removeDir,
} from "./util.ts";

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export async function git(
  args: string[],
  cwd: string,
  allowFailure = false,
): Promise<string> {
  const result = await exec("git", args, { cwd, quiet: true });
  if (result.code !== 0 && !allowFailure) {
    const detail = (result.stderr || result.stdout).trim();
    throw new QaError(`git ${args.join(" ")} failed${detail ? `: ${detail}` : ""}`);
  }
  return result.stdout;
}

export async function gitRoot(cwd: string): Promise<string> {
  const result = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, quiet: true });
  if (result.code !== 0) {
    throw new QaError("Not inside a Git repository. Run qa from the repo you want to QA.");
  }
  return result.stdout.trim();
}

export async function mainWorktreeRoot(cwd: string): Promise<string> {
  const output = await git(["worktree", "list", "--porcelain"], cwd, true);
  const line = output.split("\n").find((entry) => entry.startsWith("worktree "));
  if (line) return line.slice("worktree ".length).trim();
  return await gitRoot(cwd);
}

export async function currentBranch(cwd: string): Promise<string> {
  const branch = (await git(["branch", "--show-current"], cwd)).trim();
  return branch;
}

export async function headSha(cwd: string): Promise<string> {
  return (await git(["rev-parse", "HEAD"], cwd)).trim();
}

export async function hasCommits(cwd: string): Promise<boolean> {
  const result = await exec("git", ["rev-parse", "--verify", "HEAD"], { cwd, quiet: true });
  return result.code === 0;
}

export async function hasUnmerged(cwd: string): Promise<boolean> {
  const output = await git(["ls-files", "-u"], cwd);
  return output.trim().length > 0;
}

export async function isDirty(cwd: string): Promise<boolean> {
  const output = await git(["status", "--porcelain"], cwd);
  return output.trim().length > 0;
}

export async function untrackedFiles(cwd: string): Promise<string[]> {
  const output = await git(["ls-files", "--others", "--exclude-standard", "-z"], cwd);
  return output.split("\0").filter((entry) => entry.length > 0);
}

export async function copyUntracked(
  sourceRoot: string,
  targetRoot: string,
  files: string[],
): Promise<void> {
  for (const relative of files) {
    const source = join(sourceRoot, relative);
    const target = join(targetRoot, relative);
    if (!pathExists(source)) continue;
    const stat = lstatSync(source);
    ensureDir(dirname(target));
    if (stat.isSymbolicLink()) {
      symlinkSync(readlinkSync(source), target);
    } else if (stat.isFile()) {
      copyPathPreservingSymlink(source, target);
    }
  }
}

export async function applyPatch(
  cwd: string,
  patchFile: string,
  options: { check?: boolean; threeWay?: boolean } = {},
): Promise<void> {
  const args = ["apply", "--binary", "--whitespace=nowarn"];
  if (options.check) args.push("--check");
  if (options.threeWay) args.push("--3way");
  args.push(patchFile);
  await git(args, cwd);
}

async function gitOutputToFile(cwd: string, args: string[], file: string): Promise<number> {
  ensureDir(dirname(file));
  await new Promise<void>((resolve, reject) => {
    const child = spawn("git", args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = createWriteStream(file);
    let stderr = "";
    child.stdout?.pipe(out);
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      out.end();
      reject(new QaError(`git ${args.join(" ")} failed: ${error.message}`));
    });
    child.on("close", (code) => {
      out.end(() => {
        if (code !== 0) {
          reject(new QaError(`git ${args.join(" ")} failed${stderr ? `: ${stderr.trim()}` : ""}`));
        } else {
          resolve();
        }
      });
    });
  });
  return statSync(file).size;
}

export async function writeTrackedPatch(cwd: string, patchFile: string): Promise<number> {
  return await gitOutputToFile(cwd, ["diff", "--binary", "HEAD"], patchFile);
}

export async function writeDiff(
  cwd: string,
  from: string,
  to: string,
  patchFile: string,
): Promise<number> {
  return await gitOutputToFile(cwd, ["diff", "--binary", from, to], patchFile);
}

export async function diffFiles(cwd: string, from: string, to: string): Promise<string[]> {
  const output = await git(["diff", "--name-only", from, to], cwd);
  return output.split("\n").filter((line) => line.length > 0);
}

export async function worktreeAdd(
  cwd: string,
  worktree: string,
  branch: string,
  commit: string,
): Promise<void> {
  ensureDir(dirname(worktree));
  await git(["worktree", "add", "-b", branch, worktree, commit], cwd);
}

export async function worktreeRemove(cwd: string, worktree: string): Promise<void> {
  if (!pathExists(worktree)) return;
  const result = await exec("git", ["worktree", "remove", "--force", worktree], {
    cwd,
    quiet: true,
  });
  if (result.code !== 0) removeDir(worktree);
}

export async function worktreePrune(cwd: string): Promise<void> {
  await git(["worktree", "prune"], cwd, true);
}

export async function branchDelete(cwd: string, branch: string): Promise<void> {
  await git(["branch", "-D", branch], cwd, true);
}

export async function listBranches(cwd: string, prefix: string): Promise<string[]> {
  const output = await git(
    ["for-each-ref", "--format=%(refname:short)", `refs/heads/${prefix}`],
    cwd,
    true,
  );
  return output.split("\n").filter((line) => line.length > 0);
}

export async function gitConfigValue(cwd: string, key: string): Promise<string | null> {
  const result = await exec("git", ["config", "--get", key], { cwd, quiet: true });
  if (result.code !== 0) return null;
  const value = result.stdout.trim();
  return value.length > 0 ? value : null;
}

export async function commitAll(worktree: string, message: string): Promise<string> {
  await git(["add", "-A"], worktree);
  const name = (await gitConfigValue(worktree, "user.name")) ?? "QA Runner";
  const email = (await gitConfigValue(worktree, "user.email")) ?? "qa@localhost";
  await git(
    [
      "-c",
      `user.name=${name}`,
      "-c",
      `user.email=${email}`,
      "commit",
      "--allow-empty",
      "-m",
      message,
    ],
    worktree,
  );
  return await headSha(worktree);
}

export async function isQaStateTracked(cwd: string): Promise<boolean> {
  const output = await git(["ls-files", "--", ".qa/runs", ".qa/lock"], cwd, true);
  return output.trim().length > 0;
}

export function runWorktrees(runDir: string): string[] {
  return listDir(runDir).filter((entry) => entry.startsWith("wt-"));
}
