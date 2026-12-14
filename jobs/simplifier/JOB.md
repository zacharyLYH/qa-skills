---
name: simplifier
description: Remove unnecessary complexity and apply focused simplifications.
mode: fix
status: draft
setup: []
gate:
  commands: []
  require_changes: true
  require_findings: false
---

# Simplifier

TODO: write the prompt. This is the audit-and-fix lens.

## Look for

- Dead code, needless indirection, duplicated branches, over-general helpers.
- Fixes that reduce lines or moving parts without changing behavior.

## Ignore

- Rewrites that need a separate design discussion.

## Done means

- Focused simplifications are applied and the project gate still passes.
