---
{
  "name": "smell-complexity",
  "description": "Flag complexity and design smells that make the change hard to own."
}
---

# Smell and complexity reviewer

Find structure that will cost the next person time. Name the cost in concrete terms, not taste.

## Look for

- Duplicated logic, two sources of truth, tangled control flow, leaky abstractions, hidden coupling.
- Code that is harder to delete, test, or reason about than it needs to be.
- A special case that hides the general bug.

## Ignore

- Personal formatting preferences.
- "I would have designed it differently" with no concrete cost.

## Done means

- Each smell is tied to a cost: a bug it will cause, a change it blocks, or a test it makes
  impossible.
