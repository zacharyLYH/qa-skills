# qa-hyphen-scale

Portable chained-worktree QA runner. UI-free, deterministic, one final human gate.

Your feature branch is never touched during a run. The runner snapshots it onto a throwaway
base branch, chains numbered worktrees (`wt-1-bug-hunter`, `wt-2-adversarial`, ...), runs one
fresh headless agent per step, checks each exit gate, and halts on failure. You review the
cumulative diff once, apply it uncommitted, then make the real commit yourself.

**Status:** engine is implemented and smoke-tested. Job prompts are draft stubs; the
conversational skill is not written yet. See [Adding a job](docs/adding-a-job.md).

## Quick start

```sh
./bin/qa list
./bin/qa doctor
```

Write a job, mark it `status: ready`, then:

```sh
./bin/qa run --jobs "2,1,4"
./bin/qa status
./bin/qa diff --stat
./bin/qa apply --dry-run
./bin/qa apply
# review, commit yourself, then:
./bin/qa cleanup
```

Order is the queue. Indices come from `qa list`. Each job runs once per run.

## Commands

| Command | What it does |
| --- | --- |
| `qa list [--json]` | Numbered job menu, mode, draft/ready, default harness |
| `qa doctor [--json]` | Config, jobs, harness binaries, Git state, drafts |
| `qa run --jobs "2,1,4" [--dry-run]` | Snapshot, provision chained worktrees, run queue |
| `qa status [--run <id>] [--json]` | Queue table, commits, logs, next action |
| `qa diff [--from k] [--to k] [--patch]` | Cumulative or step diff |
| `qa apply [--to k] [--dry-run] [--force] [--3way]` | Apply patch to real branch, uncommitted |
| `qa resume [--run <id>]` | Reset failed worktree and continue |
| `qa cleanup [--force] [--keep-artifacts]` | Remove worktrees, branches, run state |
| `qa findings add\|list\|set` | Cross-job findings memory |
| `qa learn add\|list` | Non-obvious workflow/environment/test gotchas |
| `qa config [--json]` | Show resolved config paths and registry |

## What gets created

```text
<target repo>/.qa/
  .gitignore                 # ignores run artifacts, keeps qa.yaml visible
  qa.yaml                    # optional per-repo overrides
  runs/<run_id>/
    state.json               # frozen plan, step status, refs, gate results
    findings.jsonl           # findings shared across steps
    learnings.jsonl          # non-obvious gotchas passed to later steps
    snapshot.patch           # dirty working tree snapshot
    definitions/<k>-<job>.md # frozen JOB.md copies
    prompts/<k>-<job>.md
    logs/<k>-<job>.log
    wt-0-base/               # qa/<run_id>/0-base
    wt-1-bug-hunter/         # qa/<run_id>/1-bug-hunter
    wt-2-.../
```

All `qa/*` branches are local and temporary. Nothing is pushed.

## Job contract

Each `jobs/<name>/JOB.md` has YAML frontmatter:

```yaml
---
name: bug-hunter
description: Find concrete bugs.
mode: audit            # audit = findings only; fix = edit + findings
status: draft          # draft jobs cannot run
harness: opencode      # optional override
model: provider/model  # optional override
setup: []              # optional per-worktree setup, e.g. npm ci
gate:
  commands: ["npm test"]
  require_changes: false
  require_findings: false # set true only if the lens must produce output
---
```

A ready job needs at least one gate: a command, `require_changes`, or `require_findings`.
The runner appends its own protocol, prior findings, and gate commands to the prompt.

## Config

- Tool config: `qa.yaml` + `jobs/` in this repo.
- Target overrides: `<repo>/.qa/qa.yaml` (harnesses, defaults, registry order, per-job gate/setup).
- Harness launch is an argv list with `{prompt}`, `{prompt_file}`, `{workdir}`, `{model}`,
  `{job}`, `{step}`, `{run_id}`, `{qa}`.

See [Configuration](docs/config.md).

## Safety notes

- Approval is opt-in per job: default harnesses do not auto-approve. Set `harness: opencode-auto`
  or `harness: codex-auto` on jobs that need unattended edits. The throwaway worktree is the
  isolation boundary, not the permission prompt. See [Sandboxing](docs/sandboxing.md).
- Fresh worktrees do not inherit ignored files such as `node_modules`. Add `setup` commands
  (for example `npm ci`) when the gate needs dependencies.
- `apply` refuses if the branch or HEAD moved since the run started. Use `--force` only when you
  know the snapshot still matches.
- `cleanup` refuses until the run is applied unless you pass `--force`.

## Docs

- [Architecture](docs/architecture.md)
- [Configuration](docs/config.md)
- [Adding a job](docs/adding-a-job.md)
- [Sandboxing](docs/sandboxing.md)
- [Workflow and skill boundary](docs/workflow.md)
- [PRD](PRD.md)
