---
name: uiux-rules
description: Twenty deduplicated modern UI/UX and accessibility rules for the uiux job.
---

# UI/UX rules

Use rule IDs in every finding. WCAG 2.2 AA, Nielsen, Laws of UX, Material 3, Apple HIG.

## Access and readability

- **U01 Contrast:** body text >= 4.5:1, large text >= 3:1, controls and graphics >= 3:1. Never use
  color as the only signal.
- **U02 Keyboard:** every pointer action has a keyboard path, focus is visible and not obscured,
  order is logical, no trap, Esc closes overlays.
- **U03 Semantics:** native element or correct role, every control has an accessible name, media has
  alt text or captions.
- **U04 Reflow:** 200% zoom and 320px width keep content and actions; no clipping, overlap, or
  horizontal scroll.

## Input and control

- **U05 Targets:** at least 24x24 CSS px, aim for 44-48. Spacing counts. No precision-only drag or
  path gesture without a simple alternative.
- **U06 Forms:** persistent visible labels, correct input types and autocomplete, inline validation,
  specific fix, values preserved on error.
- **U07 Reversible:** undo, cancel, and back work. Confirm only destructive or irreversible actions,
  with the safe choice as default.
- **U08 Error prevention:** constrain and validate before submit. Prevent invalid states instead of
  explaining them after the fact.

## Feedback and states

- **U09 Status:** acknowledge input immediately, show progress after about 1s, state success or
  failure explicitly. No dead clicks and no silent work.
- **U10 States:** design loading, empty, error, partial, success, disabled, and offline. No blank
  screen and no spinner that never resolves.
- **U11 Perceived speed:** reserve space, prefer skeletons to spinners, update optimistically only
  when safe, avoid layout shift.
- **U12 Recovery:** say what happened and what to do next in plain language, preserve work, offer
  retry or a human path. No codes, blame, or dead ends.

## Cognition and flow

- **U13 Recognition:** show options and context in place. Do not make users remember a prior screen,
  code, or hidden gesture.
- **U14 Hierarchy:** one clear primary action per screen, scannable visual order, chunk complexity
  with progressive disclosure.
- **U15 Language:** the user's words, front-loaded, short. No internal jargon, vague buttons, or
  marketing filler in task UI.
- **U16 Consistency:** same action uses the same label, look, and place; follow platform conventions;
  spacing, type, and color come from shared tokens.

## Responsive, motion, and trust

- **U17 Responsive:** adapt layout and order per viewport, keep primary actions reachable, do not
  shrink desktop into a phone.
- **U18 Affordance:** interactive looks interactive; hover, focus, pressed, and disabled are
  distinct; non-interactive does not look clickable.
- **U19 Motion:** short, purposeful, interruptible, and disabled under `prefers-reduced-motion`. No
  gratuitous animation, flashing, or autoplay.
- **U20 Trust:** minimal data, transparent permissions, honest pricing and defaults, no dark patterns
  or pre-checked consent.
