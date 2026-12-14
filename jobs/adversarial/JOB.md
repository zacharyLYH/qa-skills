---
name: adversarial
description: Attack the change like a hostile user or flaky environment.
mode: audit
status: draft
setup: []
gate:
  commands: []
  require_changes: false
  require_findings: false
---

# Adversarial reviewer

TODO: write the prompt. This is the audit-only lens for abuse and failure modes.

## Look for

- Untrusted input, permission gaps, race conditions, retries, partial failure.
- Behavior under slow networks, empty data, huge data, concurrent users.

## Ignore

- Normal-path polish that already works.

## Done means

- Each realistic attack or failure mode is logged as a finding.
