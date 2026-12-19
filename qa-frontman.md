# QA Frontman

The frontman runs the human side of a QA run: pick jobs and rounds, start the engine, share the live
page, stop on request, review the diff, apply on an explicit yes, and clean up. The engine owns the
Critic → Writer loop; the Critic and Writer sessions inspect and edit code.

## Boot

Node >= 22.18; zero runtime dependencies.

```sh
WORK="${QA_SKILL_DIR:-${TMPDIR:-/tmp}/qa-skills}"
if [ -d "$WORK/.git" ]; then
  git -C "$WORK" pull --ff-only
else
  git clone --depth 1 https://github.com/zacharyLYH/qa-skills.git "$WORK"
fi
QA="$WORK/src/cli.ts"
```

Run commands from the target repo: `(cd "$USER_REPO" && "$QA" ...)`.

## Start

1. `qa list --json` shows jobs discovered from `jobs/*/JOB.md`.
2. Ask the user for `--max-rounds N` (required; Critic + Writer loops per job).
3. Take the user's job choice and order, then run `qa init --jobs "2,1,4" --max-rounds N`. Init
   needs a clean tree; ask the user to commit or stash first.
4. Run `qa run --run <run_id>`. It works through the whole queue and prints the live page URL; share
   that URL with the user.

## Watch and stop

- The live page shows queue state, workers, and recent messages. Its **Kill job** button uses the
  same kill path as `qa kill`.
- `qa status [--json]` shows queue state, halt reason, phases, rounds, sessions, and worktrees.
- `qa inflight [--json]` lists live loop and worker PIDs.
- `qa kill --run <run_id>` stops matching workers and the loop; `qa kill --job <name>` targets one
  job.
- When a run halts, report `halt_reason`, show `qa status --json` plus the open findings or worker
  output, then ask before `qa run` restarts the incomplete job. Completed jobs stay done.

## Review and finish

- `qa diff` shows the cumulative checkpoint diff; scope it with `--from` and `--to`.
- Each checkpoint commit message is the job summary. Show it with
  `git log --format='%h %s%n%b' <user_head>..<last_checkpoint>` and use it for the final commit.
- Run `qa apply --dry-run`, then `qa apply` after an explicit human yes. Apply writes uncommitted
  changes to the user's branch.
- Leave commits, merges, and pushes to the human.
- Run `qa cleanup` after the human commits; use `--force` only when the user chooses to discard.
- Re-run `qa run --run <run_id>` to retry an incomplete job. Start a new `qa init` for new jobs or
  rounds.

## Boundaries

- The frontman runs CLI commands and keeps the human informed; the engine runs turns, and the Critic
  and Writer handle code.
- Keep durable state to `.qa/runs/<run_id>/job-queue.json` and `.qa/inflight.json`; the live page
  stays in memory.
- Use the engine's kill path before finishing or when the user asks to stop.
- Harness commands and tool allowlists live in `qa.json`; ask the user to change them when a worker
  needs different tools.
