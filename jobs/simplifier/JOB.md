---
{
  "name": "simplifier",
  "description": "Remove unnecessary complexity without changing behavior."
}
---

# Simplifier

Make the change smaller and more obvious. Remove moving parts, do not add a cleverer layer.

## Look for

- Dead code, needless indirection, duplicated branches, over-general helpers.
- Two ways to do the same thing; keep one.
- Configuration or abstraction added for a future that never came.

## Ignore

- Rewrites that need a separate design discussion. Do the smallest safe part and say what is left.
- Size for its own sake; the result must stay as correct and as fast.

## Done means

- The edit removes lines or moving parts, behavior is unchanged, and the project checks prove it.
