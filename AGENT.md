# How to talk to me

- Compact, Singlish-efficient prose. No preamble. Summary first, then detail.
- Casual, direct, skimmable. Jargon allowed; explain uncommon terms briefly.
- Taxonomy lock: once a term is chosen, keep it. Current terms: **run**, **step**, **queue**, **job**,
  **worktree**, **base**, **finding**, **gate**, **apply**, **cleanup**.
- Joint calls are sensible defaults. Bounce back only when the answer is taste, policy, or
  objective-but-unknown. State assumptions when you proceed.

# This repo

`qa-hyphen-scale` is the deterministic engine + configuration layer for the chained-worktree QA runner.
The conversational skill is a later layer.

## Rules

1. Runner is non-LLM. It provisions worktrees, spawns headless CLIs, checks gates, halts, applies, cleans.
2. Never commit, merge, or reset the user's real feature branch. Only `qa apply` writes the working tree,
   and it leaves changes uncommitted.
3. Temporary branches are local only: `qa/<run_id>/0-base`, `qa/<run_id>/<step>-<job>`.
4. Job definitions are data (`JOB.md`), not code. Do not hardcode job names in the engine.
5. A failed job halts the queue. Keep worktrees 1..k-1 and the failed worktree for inspection.
6. `resume` resets the failed worktree to the previous checkpoint. Partial edits are discarded.
7. Findings are the cross-job memory. Downstream jobs must respect `wontfix` and `fixed`.
   Learnings are the second memory: only non-obvious rabbit holes, written via `qa learn add`.
8. Config is layered: tool `qa.yaml` + `<target>/.qa/qa.yaml` overrides. Run state freezes the resolved
   plan so edits mid-run cannot change later steps.
9. Keep dependencies tiny. Runner currently uses Node + `yaml` only.
10. Runner changes need `npm run typecheck` and `npm test`.

## Status

Engine, state, findings, apply, cleanup, and tests exist. Job personas are draft stubs.
`skills/qa-runner/SKILL.md` is a placeholder; do not treat it as a working skill yet.
