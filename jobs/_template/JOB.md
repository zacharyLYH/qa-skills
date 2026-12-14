---
name: job-name
description: One line that shows up in the numbered menu.
mode: audit # audit | fix
status: draft # draft | ready
# harness: opencode-auto   # opt in to unattended edits for this job
# model: provider/model
setup: []
gate:
  # Case-by-case. Add test/lint commands, require a diff for fix jobs, or require
  # findings for an output-checking audit job. Zero findings may pass if that is the job's contract.
  commands: []
  require_changes: false
  require_findings: false
---

# Job name

TODO: write the lens. Keep it short and concrete. Say what to look for, what to ignore,
and what "done" means. The runner appends the run protocol and exit gate automatically.

## Look for

- TODO

## Ignore

- TODO

## Done means

- TODO
