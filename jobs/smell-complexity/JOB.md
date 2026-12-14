---
name: smell-complexity
description: Flag complexity and design smells that make the change hard to own.
mode: audit
status: draft
setup: []
gate:
  commands: []
  require_changes: false
  require_findings: false
---

# Smell and complexity reviewer

TODO: write the prompt. This is the audit-only lens for maintainability.

## Look for

- Duplicated logic, tangled control flow, leaky abstractions, hidden coupling.
- Code that is harder to delete, test, or reason about than it needs to be.

## Ignore

- Personal formatting preferences.

## Done means

- Each smell is logged with a concrete cost, not a vague complaint.
