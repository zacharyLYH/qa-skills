# Configuration

Two layers:

1. **Tool config**: `qa.yaml` next to `jobs/` in this repo.
2. **Target override**: `<target repo>/.qa/qa.yaml`, optional. Merged at command time.

`QA_HOME` points the tool at another directory (used by tests).
`QA_CONFIG` points at another base `qa.yaml`.

## Base `qa.yaml`

```yaml
version: 1

defaults:
  harness: opencode
  timeout_minutes: 45
  setup: []

harnesses:
  opencode:            # default: no auto-approval
    model:
    launch: [opencode, run, "{prompt}"]
  opencode-auto:       # opt in per job; no OS sandbox
    model:
    launch: [opencode, run, --auto, "{prompt}"]
  codex:               # read-only OS sandbox
    model:
    launch: [codex, exec, --sandbox, read-only, "{prompt}"]
  codex-auto:          # workspace-write OS sandbox, network off by default
    model:
    launch: [codex, exec, --sandbox, workspace-write, "{prompt}"]

jobs:
  - bug-hunter
  - adversarial
  - smell-complexity
  - simplifier
  - outside-the-box

# job_overrides:
#   simplifier:
#     harness: codex
#     model: gpt-5.1-codex
#     setup: ["npm ci"]
#     gate:
#       commands: ["npm test"]
#       require_changes: true
```

### Registry

`jobs` is an ordered list. Menu index is the list position (1..N). Reordering this list changes
the menu, not the execution order of a past run (state freezes the plan).

Adding a job means adding a folder under `jobs/` and a name here. You can also override the
registry in a target `.qa/qa.yaml` to use a subset or different order.

### Harnesses

Each harness is an argv list. No shell is involved, so avoid pipes and redirects; wrap in
`sh -c` explicitly if you need them.

Approval is opt-in per job: leave `defaults.harness: opencode`, then set
`harness: opencode-auto` or `harness: codex-auto` in the jobs that need unattended edits.
`codex` variants use a real OS sandbox (`read-only` or `workspace-write`); OpenCode auto is a
permission mode, not isolation. See [Sandboxing](sandboxing.md).

Substitutions:

| Token | Value |
| --- | --- |
| `{prompt}` | Full prompt text, as one argument |
| `{prompt_file}` | Absolute path to the prompt file |
| `{workdir}` | Step worktree |
| `{model}` | Resolved model; requires `model` to be non-empty |
| `{job}` | Job name |
| `{step}` | Step number |
| `{run_id}` | Run id |
| `{qa}` | Absolute path to `bin/qa` |

`{prompt}` works for most CLIs. Use `{prompt_file}` if the CLI wants a path or reads stdin.
The runner sets `QA_RUN_ID`, `QA_RUN_DIR`, `QA_STEP`, `QA_JOB`, `QA_ATTEMPT`, `QA_WORKTREE`,
`QA_QA_BIN`, and `QA_FINDINGS` for the harness and its shell commands.

### Gates

```yaml
gate:
  commands:
    - npm test
    - npm run lint
  require_changes: true
  require_findings: false
```

- `commands`: shell commands run in the worktree after the harness exits 0. First failure fails
  the gate.
- `require_changes`: non-empty worktree diff required. Use for fix jobs.
- `require_findings`: at least one finding for this step/attempt required. Use for audit jobs
  when a clean pass should still produce evidence.

A ready job needs at least one of the three.

### Setup

Fresh worktrees do not contain ignored files. Add commands to install dependencies or generate
artifacts:

```yaml
setup:
  - npm ci --prefer-offline
```

Resolution order: `defaults.setup`, then `JOB.md` `setup`, then target/job override. Duplicates are
removed. Setup runs once per attempt, before the harness. Failure fails the step.

## Target override

Create `<repo>/.qa/qa.yaml`. It is visible in Git (the rest of `.qa/` is ignored).

```yaml
defaults:
  timeout_minutes: 20

harnesses:
  opencode:
    model: nebius/deepseek-ai/DeepSeek-V4.1-Flash-1017
    launch:
      - opencode
      - run
      - --auto # opt-in: unattended edits, no OS sandbox
      - --model
      - "{model}"
      - "{prompt}"

jobs:
  - bug-hunter
  - simplifier

job_overrides:
  bug-hunter:
    gate:
      commands: ["npm test"]
  simplifier:
    setup: ["npm ci"]
    gate:
      commands: ["npm test"]
      require_changes: true
```

Merge behavior:

- `defaults`: shallow merge.
- `harnesses`: per harness, shallow merge. A new harness must define `launch`.
- `jobs`: replaces the registry when present.
- `job_overrides`: per job; `gate` fields merge individually.

## Per-job frontmatter

`JOB.md` is the source of the job persona and default contract:

```yaml
---
name: bug-hunter
description: Find concrete bugs.
mode: audit
status: ready
harness: opencode
model: provider/model
setup: []
gate:
  commands: []
  require_changes: false
  require_findings: true
---
```

`name` must match the folder. `status: draft` blocks selection. `mode: fix` expects edits;
`mode: audit` expects findings only.
