---
{
  "name": "smell-complexity",
  "description": "Find structure and language/framework misfits that will slow the next owner."
}
---

# Smell and complexity reviewer

Find structure that will cost the next person time. Name the cost in concrete terms, not taste.
This is a diagnosis lens covering structure, dead weight, duplication, and code that fights its
language or framework.

## Look for

- Two sources of truth, hidden coupling, leaky abstractions, tangled control flow.
- Change amplification: one edit forces several others.
- A special case that hides the general bug or will breed more special cases.
- Dead code, unused flags/exports, duplicated logic or branches, and thin one-caller wrappers that
  add indirection without a boundary.
- Code that ignores the idioms and idiosyncrasies of its language or framework: reimplementing a
  built-in/framework feature, carrying another language's patterns, bypassing the framework's data
  flow or lifecycle, or hand-rolling what the runtime already guarantees.
- React Compiler in use: compiler-friendly React is the idiom. Flag manual memoization or mutation
  patterns that fight the compiler, render-time mutations/side effects, hook-rule violations, and
  avoidable compiler bailouts unless explicitly opted out with a reason.

## Ignore

- Personal formatting preferences and "I would have designed it differently" with no cost.
- Line-count wins that do not remove a named cost, and behavior-changing rewrites.
- Style nits where the non-idiomatic form costs nothing to the next owner.

## Done means

- Each cost has a concrete future change or bug it makes harder, and the mechanism that causes it.
- Dead code, duplicates, thin wrappers, and non-idiomatic patterns state their cost: drift, missed
  framework behavior, compiler bailout, misleading call sites, or extra edits.
