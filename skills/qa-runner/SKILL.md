---
name: qa-runner
description: Placeholder entrypoint for the chained-worktree QA runner. Not implemented yet.
---

# QA Runner (scaffold)

This skill is not written yet. Do not use it as a working conversational skill.

The deterministic engine is ready at `bin/qa`. The intended conversational flow, guardrails, and
the boundary between skill and engine are in [../../docs/workflow.md](../../docs/workflow.md).

When implemented, this file will handle:

- Onboarding (`qa.yaml`, harnesses, models, test gates)
- The numbered menu and spoken/typed index ordering
- Failure triage (`status`, logs, `resume`)
- The single human review/apply gate and cleanup

Until then, invoke the engine directly:

```sh
./bin/qa list
./bin/qa run --jobs "2,1,4"
```
