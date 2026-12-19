import type { ResolvedJob, Role } from "./types.ts";

function roleTitle(role: Role): string {
  return role === "qa" ? "Critic" : "Writer";
}

function criticExitLines(): string[] {
  return [
    "Before your final verdict, if the job is clean, write a JOB SUMMARY block exactly like this:",
    "",
    "JOB SUMMARY",
    "<one-line subject: what changed>",
    "",
    "Changed: <files and behavior>",
    "Why: <verified reason>",
    "Left: <none | open risks / deferred>",
    "",
    "Then end with a line containing exactly `CLEAN`. If blocking findings remain, skip the summary and end with `ISSUES`.",
  ];
}

function referenceSection(job: ResolvedJob): string {
  if (job.references.length === 0) return "";
  return [
    "## Reference skills",
    ...job.references.map((reference) => `### ${reference.name}\n\n${reference.body}`),
    "",
  ].join("\n");
}

export function firstTurnPrompt(
  job: ResolvedJob,
  role: Role,
  worktree: string,
  baseCommit: string | null,
  otherReply: string | null,
): string {
  const isCritic = role === "qa";
  const skill = isCritic ? job.critic_skill : job.writer_skill;
  const lines = [
    `# QA job: ${job.name}`,
    "",
    isCritic
      ? "You are the Critic for this job. Inspect and prove findings; leave edits to the Writer."
      : "You are the Writer for this job. Fix the Critic's blocking findings within the job's scope and prove each change.",
    "",
    "## Job lens",
    "",
    job.body,
    "",
    `## ${roleTitle(role)} skill`,
    "",
    skill,
    "",
  ];
  const references = referenceSection(job);
  if (references) lines.push(references);
  lines.push(
    "## Worktree",
    "",
    worktree,
    baseCommit ? `Job base commit: ${baseCommit}` : "Job base commit: run HEAD",
    "",
  );
  if (otherReply !== null) {
    lines.push(
      isCritic ? "## Writer's last reply (verbatim)" : "## Critic's reply (verbatim)",
      "",
      otherReply,
      "",
    );
  }
  if (isCritic) {
    lines.push(
      "Inspect the current working tree and the diff since the job base commit (including any uncommitted Writer changes).",
      "Re-check prior findings and verify each claimed fix against the current code.",
      ...criticExitLines(),
    );
  } else {
    lines.push(
      "Fix every blocking finding from the Critic. Keep the change small and prove each fix.",
      "Report the fixes, the proof for each, and anything left open.",
    );
  }
  return `${lines.join("\n")}\n`;
}

export function followupPrompt(role: Role, otherReply: string): string {
  if (role === "qa") {
    return [
      "The Writer replied:",
      "",
      otherReply,
      "",
      "Re-check the current code and prior findings. Verify every claimed fix against the current tree.",
      ...criticExitLines(),
      "",
    ].join("\n");
  }
  return [
    "The Critic replied:",
    "",
    otherReply,
    "",
    "Fix the blocking findings, prove each fix, and report what remains.",
    "",
  ].join("\n");
}

export function malformedVerdictPrompt(): string {
  return [
    "Your previous reply needs a clear final verdict and, when clean, a JOB SUMMARY block.",
    "Reply again with the same findings. If clean, put JOB SUMMARY before the final `CLEAN`; otherwise end with `ISSUES`.",
    "",
  ].join("\n");
}
