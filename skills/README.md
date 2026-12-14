# Skills

`qa-runner/` is reserved for the conversational entrypoint. It is a scaffold, not a working skill.

When writing it, follow the contract in [../docs/workflow.md](../docs/workflow.md):

- Onboard with `qa.yaml` / `JOB.md`, never with Git commands.
- Read the menu from `qa list --json`.
- Parse the user's order into indices.
- Call `qa run`, `status`, `diff`, `apply`, `resume`, `cleanup`.
- Stop at the single human apply gate. Never commit or push.

Keep SKILL.md focused on the conversation and decision points. The engine already knows the
mechanics; do not duplicate them.
