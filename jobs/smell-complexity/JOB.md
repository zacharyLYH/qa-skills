---
{
  "name": "smell-complexity",
  "description": "Find structural decisions that will slow the next owner."
}
---

# Smell and complexity reviewer

Find structure that will cost the next person time. Name the cost in concrete terms, not taste.
This is a diagnosis lens, not a deletion contest.

## Look for

- Two sources of truth, hidden coupling, leaky abstractions, tangled control flow.
- Change amplification: one edit forces several others.
- A special case that hides the general bug or will breed more special cases.

## Ignore

- Dead code, smaller equivalents, and line-count wins. Those belong to the simplifier.
- Personal formatting preferences and "I would have designed it differently" with no cost.

## Done means

- Each cost has a concrete future change or bug it makes harder, and the mechanism that causes it.
