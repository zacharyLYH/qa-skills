# Quality and standards

## Change discipline

- Ship the smallest correct change. Prefer deleting to adding, and keep one source of truth.
- Add an abstraction only when it removes more moving parts than it introduces. Skip speculative
  flags, layers, and future scaffolding.
- Keep dependencies tiny: Node.js only, zero runtime dependencies.
- Let the engine own the queue loop. The frontman starts, watches, stops, reviews, applies, and
  cleans up; the Critic and Writer sessions inspect and edit code.
- Keep durable state to `.qa/runs/<run_id>/job-queue.json` and `.qa/inflight.json`. Serve live
  status from memory. A job's rationale is its checkpoint commit message; no summary files or
  fields.
- Keep `qa apply` as the only write to the user's branch, and leave applied changes uncommitted.
- Discover jobs at runtime from `jobs/<name>/JOB.md`. Keep job definitions and their role/reference
  skills as data under `jobs/`; keep job names out of the engine and `qa.json`.

## Correctness and security

- Reproduce a defect before fixing it. Patch the narrowest correct boundary and fail closed on
  invalid input, stale state, and failed checks.
- Preserve valid behavior alongside every guard. Test the original failure and the adjacent normal
  path.
- Validate persisted input before acting on paths, PIDs, commands, or process groups. Treat loopback
  servers and local state files as trust boundaries.
- Keep untrusted input away from shells, paths, logs, and error output. Use argument arrays, safe
  quoting, and explicit allowlists.
- Treat every worker turn as an independent resumable session. Resume the stored session id on
  every later turn; surface a missing session or resume template as a halt.
- Keep worker output as raw CLI text. Only the Critic's final `CLEAN` or `ISSUES` line ends a
  round. On `CLEAN`, the Critic also emits `JOB SUMMARY`; the engine turns it into the checkpoint
  commit message.
- Put worker tool allowlists in harness startup config in `qa.json` and in skill `allowed-tools`
  frontmatter. Keep Critic sessions read-only and Writer sessions scoped to the finding.

## Tests and proof

- Pin every fixed bug or vulnerability with a regression test at the level where it lives. Cover
  hostile inputs, malformed state, and failure paths when they define the boundary.
- Run `npm run typecheck` and `npm test` before finishing. Report what was actually verified and
  what remains unverified.
- Leave commits, merges, pushes, and resets to the user unless explicitly requested.

## Docs and skills

- Keep `README.md` clean: a short description, one flow diagram, and harness verification.
- Keep `AGENT.md` focused on quality and standards.
- Write `qa-frontman.md` and every job skill actor-first, positively framed, short, and pithy: say
  what the actor does and what good output looks like.
- Keep terminology consistent: run, job, queue, phase, round, Critic, Writer, worktree, session,
  checkpoint, apply, cleanup, frontman.
- Lead with the outcome, stay skimmable, and state assumptions when proceeding on a sensible
  default.
