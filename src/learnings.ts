import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Learning, LearningKind } from "./types.ts";
import { learningsPath } from "./state.ts";
import { QaError, ensureDir, isoNow } from "./util.ts";

const KINDS = new Set<LearningKind>(["workflow", "environment", "test", "gotcha"]);

export function readLearnings(repoRoot: string, runId: string): Learning[] {
  const path = learningsPath(repoRoot, runId);
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, "utf8").split("\n");
  const learnings: Learning[] = [];
  lines.forEach((line, index) => {
    if (line.trim().length === 0) return;
    try {
      learnings.push(JSON.parse(line) as Learning);
    } catch {
      throw new QaError(`learnings.jsonl line ${index + 1} is not valid JSON`);
    }
  });
  return learnings;
}

function highestNumber(learnings: Learning[]): number {
  let highest = 0;
  for (const learning of learnings) {
    const match = /^l-(\d+)$/.exec(learning.id);
    if (match?.[1]) highest = Math.max(highest, Number(match[1]));
  }
  return highest;
}

export interface AddLearningInput {
  run: string;
  step: number;
  job: string;
  attempt: number;
  kind: string;
  summary: string;
  details?: string;
}

export function addLearning(repoRoot: string, runId: string, input: AddLearningInput): Learning {
  const kind = input.kind as LearningKind;
  if (!KINDS.has(kind)) {
    throw new QaError(`learning kind must be one of ${[...KINDS].join(", ")}`);
  }
  if (input.summary.trim().length === 0) throw new QaError("summary must not be empty");
  const learnings = readLearnings(repoRoot, runId);
  const next = highestNumber(learnings) + 1;
  const learning: Learning = {
    id: `l-${String(next).padStart(4, "0")}`,
    run: runId,
    step: input.step,
    job: input.job,
    attempt: input.attempt,
    kind,
    summary: input.summary.trim(),
    created_at: isoNow(),
  };
  if (input.details?.trim()) learning.details = input.details.trim();

  const path = learningsPath(repoRoot, runId);
  ensureDir(dirname(path));
  appendFileSync(path, `${JSON.stringify(learning)}\n`, "utf8");
  return learning;
}

export function formatLearning(learning: Learning): string {
  const details = learning.details ? ` — ${learning.details}` : "";
  return `${learning.id} [${learning.kind}] step ${learning.step}/${learning.job}: ${learning.summary}${details}`;
}
