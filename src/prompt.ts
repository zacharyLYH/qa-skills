import type { Finding, Learning } from "./types.ts";
import type { RunState, StepState } from "./types.ts";
import { shellQuote } from "./util.ts";

export interface PromptContext {
  run: RunState;
  step: StepState;
  parentCommit: string;
  priorFindings: Finding[];
  priorLearnings: Learning[];
  qaBin: string;
}

function findingsBlock(findings: Finding[]): string {
  if (findings.length === 0) return "_No findings from earlier jobs._";
  const shown = findings.slice(-100);
  const lines = shown.map(
    (finding) =>
      `- ${finding.id} [${finding.severity}] ${finding.file ?? "-"}${
        finding.line ? `:${finding.line}` : ""
      } — ${finding.summary} (${finding.status})`,
  );
  if (findings.length > shown.length) {
    lines.push(`- ... ${findings.length - shown.length} older findings omitted; read findings.jsonl.`);
  }
  return lines.join("\n");
}

function learningsBlock(learnings: Learning[]): string {
  if (learnings.length === 0) return "_No learnings from earlier jobs._";
  const shown = learnings.slice(-50);
  const lines = shown.map((learning) => {
    const details = learning.details ? ` — ${learning.details}` : "";
    return `- ${learning.id} [${learning.kind}] step ${learning.step}/${learning.job}: ${learning.summary}${details}`;
  });
  if (learnings.length > shown.length) {
    lines.push(`- ... ${learnings.length - shown.length} older learnings omitted; read learnings.jsonl.`);
  }
  return lines.join("\n");
}

export function buildPrompt(context: PromptContext): string {
  const { run, step, parentCommit, priorFindings, priorLearnings, qaBin } = context;
  const qa = shellQuote(qaBin);
  const gateLines =
    step.gate.commands.length > 0
      ? step.gate.commands.map((command) => `- \`${command}\``).join("\n")
      : "- (no shell commands; structural checks below)";
  const structural: string[] = [];
  if (step.gate.require_changes) structural.push("- The worktree must contain a non-empty diff.");
  if (step.gate.require_findings) {
    structural.push("- At least one new finding must be logged for this step and attempt.");
  }

  const modeRules =
    step.mode === "audit"
      ? [
          "This is an audit-only job. Do not fix code.",
          "Inspect the worktree, then log each issue as a finding.",
          "Leave the source tree unchanged unless a file is required to record evidence.",
        ]
      : [
          "This is an audit-and-fix job. Fix the issues that belong to this lens.",
          "Keep the change focused; do not refactor unrelated code.",
          "Run the exit gate before you exit.",
        ];

  return `# QA job ${step.step}: ${step.job}

Run: \`${run.run_id}\`
Step: ${step.step} of ${run.steps.length}
Mode: ${step.mode}
Worktree: \`${step.worktree ?? ""}\`
Parent commit: \`${parentCommit}\`
Branch: \`${step.branch ?? ""}\`

You are running in a throwaway Git worktree. The human's feature branch is not touched.
Stay inside this worktree. Do not commit; the runner commits the checkpoint after the gate.

## Job definition

${step.description ? `_${step.description}_\n\n` : ""}${step.body}

## Rules

${modeRules.map((rule) => `- ${rule}`).join("\n")}
- Log findings during the job, not as a final summary only:
  \`${qa} findings add --run ${run.run_id} --step ${step.step} --job ${step.job} --attempt ${step.attempts} --severity <critical|high|medium|low|nit> --file <path> --line <n> --summary "<what and why>"\`
- Review earlier findings with:
  \`${qa} findings list --run ${run.run_id}\`
- Do not re-raise findings marked \`wontfix\`. Do not re-report findings marked \`fixed\`.
- Exit 0 only when the job is complete. A non-zero exit fails the job immediately.
- If you hit a non-obvious workflow, environment, or test gotcha that cost real time, leave one
  short learning for later jobs:
  \`${qa} learn add --run ${run.run_id} --step ${step.step} --job ${step.job} --attempt ${step.attempts} --kind workflow --summary "<what was not obvious>"\`
  Do not log obvious repo facts, normal setup, or anything readable in the code. Target only
  errors that sent you down a rabbit hole.

## Findings from earlier jobs

${findingsBlock(priorFindings)}

## Learnings from earlier attempts

${learningsBlock(priorLearnings)}

## Exit gate (runner-enforced after you exit)

Shell commands:
${gateLines}

Structural checks:
${structural.length > 0 ? structural.join("\n") : "- None."}

The runner also checks your process exit code. When the gate fails, the queue halts and the
worktree is kept for inspection.
`;
}
