---
name: bug-hunter
description: Find concrete bugs, regressions, and broken edge cases.
mode: audit
status: draft
setup: []
gate:
  commands: []
  require_changes: false
  require_findings: false
---

# Bug hunter

TODO: write the prompt. This is the audit-only lens for real defects.

## Look for

- Wrong behavior, crashes, bad error paths, broken state transitions.
- Regressions against the current feature branch intent.

## Ignore

- Style, naming, architecture taste.

## Done means

- Every credible defect is logged as a finding with file and line.
