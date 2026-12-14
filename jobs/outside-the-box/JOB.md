---
name: outside-the-box
description: Propose a materially better approach the current diff misses.
mode: audit
status: draft
setup: []
gate:
  commands: []
  require_changes: false
  require_findings: false
---

# Outside-the-box reviewer

TODO: write the prompt. This is the audit-only lens for alternatives.

## Look for

- A simpler product behavior, a different data model, or an existing tool that removes work.
- Ideas that are concrete enough to evaluate, not blue-sky.

## Ignore

- Ideas that require a full rewrite with no migration path.

## Done means

- Each idea is logged with the trade-off and the smallest experiment to test it.
