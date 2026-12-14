import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Finding, FindingStatus, Severity } from "./types.ts";
import { findingsPath } from "./state.ts";
import { QaError, ensureDir, isoNow } from "./util.ts";

const SEVERITIES = new Set<Severity>(["critical", "high", "medium", "low", "nit"]);
const STATUSES = new Set<FindingStatus>(["open", "fixed", "wontfix"]);

export function readFindings(repoRoot: string, runId: string): Finding[] {
  const path = findingsPath(repoRoot, runId);
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, "utf8").split("\n");
  const findings: Finding[] = [];
  lines.forEach((line, index) => {
    if (line.trim().length === 0) return;
    try {
      findings.push(JSON.parse(line) as Finding);
    } catch {
      throw new QaError(`findings.jsonl line ${index + 1} is not valid JSON`);
    }
  });
  return findings;
}

function highestFindingNumber(findings: Finding[]): number {
  let highest = 0;
  for (const finding of findings) {
    const match = /^f-(\d+)$/.exec(finding.id);
    if (match?.[1]) highest = Math.max(highest, Number(match[1]));
  }
  return highest;
}

export interface AddFindingInput {
  run: string;
  step: number;
  job: string;
  attempt: number;
  severity: string;
  file?: string;
  line?: number;
  summary: string;
  status?: string;
  note?: string;
}

export function addFinding(repoRoot: string, runId: string, input: AddFindingInput): Finding {
  const severity = input.severity as Severity;
  if (!SEVERITIES.has(severity)) {
    throw new QaError(`severity must be one of ${[...SEVERITIES].join(", ")}`);
  }
  const status = (input.status ?? "open") as FindingStatus;
  if (!STATUSES.has(status)) {
    throw new QaError(`status must be one of ${[...STATUSES].join(", ")}`);
  }
  if (input.summary.trim().length === 0) throw new QaError("summary must not be empty");
  if (input.line !== undefined && (!Number.isInteger(input.line) || input.line < 1)) {
    throw new QaError("line must be a positive integer");
  }

  const findings = readFindings(repoRoot, runId);
  const next = highestFindingNumber(findings) + 1;
  const finding: Finding = {
    id: `f-${String(next).padStart(4, "0")}`,
    run: runId,
    step: input.step,
    job: input.job,
    attempt: input.attempt,
    severity,
    file: input.file ?? null,
    line: input.line ?? null,
    summary: input.summary.trim(),
    status,
    created_at: isoNow(),
  };
  if (input.note !== undefined) finding.note = input.note;

  const path = findingsPath(repoRoot, runId);
  ensureDir(dirname(path));
  appendFileSync(path, `${JSON.stringify(finding)}\n`, "utf8");
  return finding;
}

export function setFindingStatus(
  repoRoot: string,
  runId: string,
  id: string,
  status: string,
  note?: string,
): Finding {
  const nextStatus = status as FindingStatus;
  if (!STATUSES.has(nextStatus)) {
    throw new QaError(`status must be one of ${[...STATUSES].join(", ")}`);
  }
  const findings = readFindings(repoRoot, runId);
  const target = findings.find((finding) => finding.id === id);
  if (!target) throw new QaError(`Finding "${id}" not found in run ${runId}`);
  target.status = nextStatus;
  target.updated_at = isoNow();
  if (note !== undefined) target.note = note;

  const path = findingsPath(repoRoot, runId);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, findings.map((finding) => JSON.stringify(finding)).join("\n") + "\n", "utf8");
  renameSync(tmp, path);
  return target;
}

export function filterFindings(
  findings: Finding[],
  filters: { status?: string; job?: string },
): Finding[] {
  return findings.filter((finding) => {
    if (filters.status && finding.status !== filters.status) return false;
    if (filters.job && finding.job !== filters.job) return false;
    return true;
  });
}

export function countFindings(
  repoRoot: string,
  runId: string,
  step: number,
  attempt: number,
): number {
  return readFindings(repoRoot, runId).filter(
    (finding) => finding.step === step && finding.attempt === attempt,
  ).length;
}

export function formatFinding(finding: Finding): string {
  const location = finding.file
    ? `${finding.file}${finding.line ? `:${finding.line}` : ""}`
    : "-";
  return `${finding.id} [${finding.severity}] ${location} — ${finding.summary} (${finding.status})`;
}
