# Jobs

Each folder is one job, and each job owns its two role skills:

- `JOB.md` — metadata (a JSON object between `---` markers) plus the lens. The lens says what to
  look for, what to ignore, and what done means.
- `critic/SKILL.md` — the Critic skill for this job, including its own output artifact.
- `writer/SKILL.md` — the Writer skill for this job.

The orchestrator reads `JOB.md` for the lens and the two role skills for behavior, then sends the
lens plus the relevant skill to each worker. The skills are job-specific; do not put one global
Critic or Writer skill here, and do not reuse another job's artifact schema.

Copy `_template` to add a job. Every job runs the same Critic → Writer relay; the lens and the two
skills change the angle.

See `skills/qa-runner/SKILL.md` for the orchestration contract.
