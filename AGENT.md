# How to talk to me

- Compact, Singlish-efficient prose. No preamble. Summary first, then detail.
- Casual, direct, skimmable. Jargon allowed; explain uncommon terms briefly.
- Taxonomy lock: once a term is chosen, keep it. Current terms: **run**, **job**, **queue**,
  **phase**, **round**, **critic**, **writer**, **worktree**, **session**, **checkpoint**, **apply**,
  **cleanup**.
- Joint calls are sensible defaults. Bounce back only when the answer is taste, policy, or
  objective-but-unknown. State assumptions when you proceed.

# This repo

`qa-skills` is a tiny relay engine plus the role skills. One orchestrator agent passes messages
between a Critic and a Writer, one job at a time. The engine is dumb on purpose.

## Rules

1. Engine is non-LLM and stateless between calls: run one harness turn, checkpoint a job, apply,
   clean. The orchestrator agent owns the loop and the relay.
2. The only durable state is `.qa/runs/<run_id>/job-queue.json`. Do not add logs, transcripts,
   `findings.jsonl`, or `learnings.jsonl`.
3. Findings and learnings live in the orchestrator's context. Relay the actual reply; do not
   summarize it.
4. Never commit, merge, or reset the user's real branch. `qa apply` is the only write to it, and it
   leaves changes uncommitted.
5. `qa init` requires a clean tree. Job 1 branches from `HEAD`; each checkpoint creates the next
   worktree from the previous commit.
6. Each job runs Critic → Writer until the Critic is clean or the user's `--max-rounds` is hit.
   There is no default round limit.
7. Workers are independent resumable sessions, not sub-agents. Every turn after the first must
   resume the stored session id. A harness needs a `resume` template; a missing template or id is an
   error, not a silent fresh session.
8. Job definitions and their Critic/Writer skills are data under `jobs/<name>/`, not code. Do not
   hardcode job names in the engine.
9. Keep dependencies tiny. Node only, zero runtime deps.
10. Engine changes need `npm run typecheck` and `npm test`.
11. Prefer deleting to adding. One source of truth. No speculative abstractions, flags, or layers
    for a future that has not arrived.

## Status

The relay engine (`init`, `turn`, `session`, `checkpoint`, `status`, `diff`, `apply`, `cleanup`) and
its e2e tests exist. The orchestrator skill is under `skills/qa-runner/`. Each of the five jobs has
`JOB.md`, `critic/SKILL.md`, and `writer/SKILL.md` under `jobs/<name>/`. The root `README.md` tracks
harness verification.

Every harness uses the same model: launch the first turn, resume every later turn. A harness
without a resume template is not ready for a relay; `doctor` lists it. Resume flags and session-id
capture are verified for opencode, kilo, claude, and codex; codex's resume was exercised end-to-end.
Cline advertises `--id` but did not accept a prompt with it in testing, so its resume is unverified.
The rest are unverified.
