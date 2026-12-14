# Workflow and skill boundary

The skill is the conversation layer. The engine does the work. Keep the split strict: the skill
calls commands, reads JSON, and explains; it does not run Git plumbing itself.

## Intended skill flow

1. **Detect config.** Look for `qa.yaml` / `jobs/`. If missing, onboard: ask which CLI, model,
   default harness, and test command; write config; run `qa doctor`.
2. **Show the menu.** Run `qa list --json`. Print `index. name — description (mode, draft/ready)`.
   Never hand-write the menu; it drifts.
3. **Take the order.** Parse natural language into indices, e.g. "2, 1, 4" or "run adversarial
   first, then bug hunter". Confirm the resolved queue, then run `qa run --jobs "2,1,4" --dry-run`
   if the user wants a preview.
4. **Run.** Execute `qa run --jobs "..."`. Stream output. On non-zero, read `qa status --json`:
   report failed step, gate reason, log path. Offer `resume`, apply up to the last completed step,
   or abort + cleanup.
5. **Review.** `qa diff --stat`, then step diffs on request. Findings via `qa findings list`.
   The human can mark `fixed` / `wontfix`; a later job in a new run will see it.
6. **Apply.** After explicit approval: `qa apply --dry-run`, then `qa apply`. The engine leaves
   the real branch dirty. The human commits.
7. **Cleanup.** After the human commit: `qa cleanup`. Withhold until then unless the user says
   discard.

## Guardrails for the skill

- Never invent job indices; read `qa list`.
- Never start a second run while one is halted; ask first.
- Never apply without an explicit human "yes" on the diff.
- Never commit for the human.
- Never push `qa/*` branches.
- Treat `resume` as destructive to the failed worktree; say so before calling.
- If `qa doctor` reports drafts, say which jobs are unavailable.

## Open decisions (v1 defaults chosen)

These are the judgement calls the engine currently makes. Change the engine if the answer changes.

1. **Per-repo config.** Layered: global personas + optional `<repo>/.qa/qa.yaml` overrides for
   harness, setup, gates, and registry. Chosen because tests are repo-specific.
2. **Dependency provisioning.** No automatic install. Jobs figure it out from first principles and
   use `setup` commands when needed. Non-obvious gotchas go into `learnings.jsonl` for later jobs,
   not into the prompt as obvious context.
3. **Resume semantics.** Reset the failed worktree, do not preserve partial edits. Chosen for
   determinism. Inspect the worktree before resuming.
4. **Audit gate.** `require_findings` is opt-in per job and encoded in the job/skill contract.
   A clean audit can pass without forcing a fake finding; output-checker jobs can require evidence.
5. **Artifacts.** `cleanup` purges logs and findings by default; `--keep-artifacts` keeps the run
   folder after removing worktrees and branches.
6. **Repeats.** Each job runs once per queue. Use a second run for a second pass.
7. **Apply scope.** Patch onto the dirty snapshot, uncommitted. No auto-commit, no merge.
8. **Harness auto-approval.** Opt-in per job via `harness: opencode-auto` / `codex-auto`.
   Codex uses a real OS sandbox; OpenCode auto is only a permission mode. The worktree is the
   isolation boundary. See [Sandboxing](sandboxing.md).

## Not in v1

Parallel jobs, chat rooms, dashboards, PTY automation, auto-commit to the feature branch,
cross-platform Windows support.
