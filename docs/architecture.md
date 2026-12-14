# Architecture

## Layers

1. **Config layer** (`qa.yaml`, `jobs/*/JOB.md`): what to run and how to launch it.
2. **Engine** (`src/`): deterministic Git and process work. No LLM calls, no judgement.
3. **Skill** (`skills/qa-runner/`, later): conversation, onboarding, menu, ordering, review guidance.
   It calls the engine and never manipulates Git directly.

The engine is usable without the skill. The skill is not required for correctness.

## Run lifecycle

```text
qa run --jobs "2,1,4"
  |
  +-- validate config + selected jobs are ready
  +-- resolve plan and freeze it in state.json
  +-- create .qa/runs/<run_id>/ + ignore file
  +-- create qa/<run_id>/0-base worktree at user HEAD
  +-- apply tracked diff + copy untracked files, commit snapshot if dirty
  |
  +-- step 1: worktree from base commit
  |     setup -> prompt -> harness -> gate -> checkpoint commit
  |
  +-- step 2: worktree from step 1 commit
  |     ...
  |
  +-- step N: worktree from step N-1 commit
        ...
  |
  +-- completed (or halted at first failure)
```

`qa resume` restarts at the first failed or pending step. It deletes the failed worktree and
branch, recreates it from the previous completed commit, and increments the attempt counter.
Partial edits from the failed attempt are intentionally discarded.

## Branch and worktree graph

```text
feature-branch @ user_head
        |
        +-- qa/<run_id>/0-base        (snapshot commit, only if dirty)
              |
              +-- qa/<run_id>/1-bug-hunter    wt-1-bug-hunter
                    |
                    +-- qa/<run_id>/2-adversarial  wt-2-adversarial
                          |
                          +-- qa/<run_id>/3-simplifier   wt-3-simplifier
```

Each checkpoint is an allow-empty commit so every step has a stable SHA, even when a job only
logs findings. Branches are local; the runner never pushes.

## State machine

Run: `running -> completed | halted -> applied -> cleaned` (or `cleaned` directly with `--force`).

Step: `pending -> running -> completed | failed`.

`state.json` is the source of truth and is written atomically after every transition. The frozen
queue stores the resolved harness, model, setup commands, gate, job body, and definition path.
Editing `JOB.md` or `qa.yaml` mid-run does not change later steps. Start a new run to pick up edits.

Precedence for a step is:

```text
target .qa/qa.yaml override  >  tool qa.yaml job_override  >  JOB.md  >  defaults
```

## Exit gates

After the harness exits 0, the runner checks:

1. Every `gate.commands` entry exits 0, in order, in the step worktree.
2. `require_changes`: `git status --porcelain` is non-empty.
3. `require_findings`: at least one finding exists for this step and attempt.

Failure at any point marks the step failed, sets the run halted, leaves the worktree, and stops
downstream provisioning. `qa apply --to <last completed>` still works, which is the selective
rollback path.

## Findings memory

Findings live in `.qa/runs/<run_id>/findings.jsonl`, outside every worktree. Agents write through
`qa findings add`, so IDs and schema stay consistent. The prompt inlines prior findings and tells
the job not to re-raise `wontfix` or re-report `fixed`.

Findings are attempt-scoped. A resumed step must log fresh findings if its gate requires them.

## Learnings memory

`learnings.jsonl` is the second shared file, for non-obvious workflow/environment/test gotchas that
cost an agent real time. Agents write through `qa learn add`; the orchestrator owns the file,
IDs, filtering, and prompt injection. Later steps receive all earlier learnings. This is not a
scratchpad: obvious repo facts, normal setup, and anything readable from code do not belong here.

A resumed step receives learnings from earlier steps and earlier attempts of itself.

## Apply semantics

The base snapshot includes the current working tree, including tracked modifications and
untracked non-ignored files. Step diffs are therefore relative to the exact tree the user started
from.

`qa apply`:

1. Verifies the current branch and HEAD still match the run.
2. Writes `git diff --binary base..checkpoint` to `apply-<step>.patch`.
3. Runs `git apply --check`, then `git apply`.
4. Leaves the result unstaged and uncommitted.
5. Marks the run applied.

The user reviews and commits. `qa cleanup` then removes worktrees, branches, and artifacts.

## Concurrency and locking

One `.qa/lock` per target repo. A live PID blocks new runs, resume, apply, and cleanup. Stale locks
are detected by PID liveness and removed. Jobs themselves run sequentially.

## Known limits

- macOS/Linux only. No Windows support.
- No cross-job parallelism or chat rooms.
- No submodule/LFS special handling; snapshot uses normal Git diffs.
- Fresh worktrees do not inherit ignored dependency directories; use `setup`.
- `apply` is patch-based. If the user changes the branch mid-run, it refuses unless forced.
- Temp branches are not garbage-collected if the process is killed; `qa cleanup --force` handles it.
