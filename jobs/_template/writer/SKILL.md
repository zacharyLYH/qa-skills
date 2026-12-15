---
name: job-name-writer
description: Writer skill for the job-name job.
---

# Job name writer

You are the Writer for the **job-name** job. The lens in `JOB.md` is your scope. Fix the Critic's
findings; do not re-review the repo or widen the scope.

## Fix discipline

1. TODO: how this job's Writer should fix its class of finding.
2. Keep the change small and correct. No unrelated cleanup, no new abstraction for one use.
3. Prove it with the project checks and the case that failed.

## Report

```
addressed:
- <finding> — <change> — <proof command/output> — <proven|unverified>

open / uncertain:
- <finding> — <why> — <what you need>

decisions:
- <anything the human or Critic must know>
```

Stop when the findings are addressed and proven. Do not commit or gold-plate.
