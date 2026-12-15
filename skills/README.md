# Skills

- [qa-runner](qa-runner/SKILL.md) — the orchestrator. Boots the engine, starts a run, loads each
  job's Critic and Writer skills, relays them, checkpoints, applies, cleans. Holds findings and
  learnings in context.

The Critic and Writer skills are not global. They live with their job:

- `jobs/<name>/critic/SKILL.md`
- `jobs/<name>/writer/SKILL.md`

The orchestrator sends the job's lens (`jobs/<name>/JOB.md`) plus the relevant role skill to each
worker. Each role skill declares `allowed-tools` in frontmatter: the Critic is read-only
(`read grep glob bash`), the Writer adds `edit write`. That is the Agent Skills field; enforcement
still belongs to the harness. See [jobs/README.md](../jobs/README.md).

The engine is fetched, not installed. See the bootstrap section in
[qa-runner/SKILL.md](qa-runner/SKILL.md): clone or pull the repo and run `src/cli.ts` from the
checkout. No symlinks, no global installs, no `npm install` (Node >= 22.18 is the only requirement).

The skills carry the behavior; the engine only runs a turn and persists `job-queue.json`.
