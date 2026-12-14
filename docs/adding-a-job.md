# Adding a job

A job is a folder with one `JOB.md`. No engine change is needed.

## 1. Create the folder

```sh
cp -R jobs/_template jobs/my-job
```

Use a short kebab-case name. It becomes the branch and worktree suffix.

## 2. Fill the frontmatter

```yaml
---
name: my-job
description: One line for the menu.
mode: audit            # audit = findings only; fix = edit + findings
status: draft          # flip to ready when the prompt is done
harness: opencode      # optional; defaults.harness otherwise
model: provider/model  # optional; needs {model} in the harness launch
setup: []              # optional; e.g. npm ci
gate:
  commands: []
  require_changes: false
  require_findings: false
---
```

A ready job needs at least one gate: `commands`, `require_changes`, or `require_findings`.
Gate policy is per job, not global. A fix job usually wants `require_changes: true` plus the
project's test command. An audit job may allow zero findings if "clean" is a valid outcome; set
`require_findings: true` only when the lens must produce evidence.

## 3. Write the lens

Keep the body concrete. The runner appends the protocol, prior findings, and gate commands, so do
not repeat them.

```markdown
# My job

Look at the current feature diff. Focus on <lens>.

## Look for

- Specific failure or smell one.
- Specific failure or smell two.

## Ignore

- Out-of-scope concern.

## Done means

- Every credible issue is logged with a file and line.
```

Good job prompts are narrow. One lens per job beats a generalist reviewer.

## 4. Add it to the registry

Edit `qa.yaml`:

```yaml
jobs:
  - bug-hunter
  - my-job
  - simplifier
```

The list position is the menu index. `qa list` shows it.

## 5. Log findings

Audit jobs should call the helper instead of writing JSONL directly:

```sh
"$QA_QA_BIN" findings add \
  --run "$QA_RUN_ID" --step "$QA_STEP" --job "$QA_JOB" --attempt "$QA_ATTEMPT" \
  --severity high --file src/foo.ts --line 42 --summary "why this is wrong"
```

The runner injects those environment variables into the harness. In a normal shell, pass explicit
`--run`, `--step`, `--job`, and `--attempt` values. Severity: `critical | high | medium | low | nit`.
Status defaults to `open`; use `wontfix` only after a human decision.

Downstream prompts inline prior findings and tell jobs not to re-raise `wontfix` or re-report
`fixed`. Set `qa findings set f-0007 --status wontfix` during review to make that stick.

If the job hits a non-obvious workflow/environment/test gotcha that cost real time, log one
learning for later jobs:

```sh
"$QA_QA_BIN" learn add --run "$QA_RUN_ID" --step "$QA_STEP" --job "$QA_JOB" \
  --attempt "$QA_ATTEMPT" --kind workflow --summary "what was not obvious"
```

Do not log obvious repo facts or normal setup. The orchestrator owns the file and injects it into
later prompts.

## 6. Test it

```sh
./bin/qa list
./bin/qa doctor
./bin/qa run --jobs "<index>" --dry-run
```

Then a real run on a scratch repo or branch. Check:

- The worktree contains the snapshot (tracked + untracked changes).
- The harness runs in the correct cwd.
- The gate runs after the harness.
- The checkpoint commit exists on `qa/<run_id>/<step>-<job>`.
- A failure leaves the worktree and log for inspection.

## 7. Flip to ready

Change `status: draft` to `status: ready`, then `qa list` and run. Draft jobs are rejected before
anything is created, which protects you from half-written prompts.

## Per-repo gates

The persona is global; tests are repo-specific. Put repo gates in `<repo>/.qa/qa.yaml`:

```yaml
job_overrides:
  my-job:
    gate:
      commands: ["npm test"]
    setup: ["npm ci"]
```

See [Configuration](config.md).
