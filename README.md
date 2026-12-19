# qa-skills

A small Critic/Writer QA runner for coding agents. `qa init` builds a queue of jobs, and `qa run`
works through it front to back: each job runs a Critic → Writer loop in its own worktree until the
Critic returns `CLEAN`, then checkpoints and starts the next job. `qa run` serves an in-memory live
page on loopback for status and per-job kill. After review, `qa apply` writes the checkpoint to the
user's branch uncommitted, and `qa cleanup` removes temporary worktrees and branches.

Each job ends in one checkpoint commit. Its message is the verified summary: what changed, why, and
the exact base commit. There is no separate summary file or summary field.

For setup and operation, read [qa-frontman.md](qa-frontman.md).

```mermaid
flowchart LR
  init["qa init"] --> run["qa run + live page"]
  run --> critic["Critic"]
  critic -- ISSUES --> writer["Writer"]
  writer --> critic
  critic -- CLEAN --> checkpoint["Checkpoint"]
  checkpoint -- next job --> critic
  checkpoint -- done --> diff["qa diff"]
  diff --> apply["qa apply"]
  apply --> cleanup["qa cleanup"]
```

## Harness verification

Workers return raw CLI text. The engine checks only the Critic's `CLEAN` or `ISSUES` verdict. A
harness is ready for a multi-round relay once its launch command, resume command, and session-id
capture are verified.

| Agent | Launch | Resume | Session id source | Tested (launch / resume / id) |
| --- | --- | --- | --- | --- |
| opencode | `opencode run {prompt}` | `opencode run --session {session_id} {prompt}` | not printed in default text | yes / flag / no |
| opencode-auto | `opencode run --auto {prompt}` | `opencode run --session {session_id} --auto {prompt}` | not printed in default text | flag / flag / no |
| claude | `claude --print {prompt}` | `claude --print --resume {session_id} {prompt}` | not printed in text output | yes / flag / no |
| claude-auto | `claude --print --dangerously-skip-permissions {prompt}` | `claude --print --resume {session_id} --dangerously-skip-permissions {prompt}` | not printed in text output | flag / flag / no |
| kilo | `kilo run {prompt}` | `kilo run --session {session_id} {prompt}` | not printed in default text | yes / flag / no |
| kilo-auto | `kilo run --auto {prompt}` | `kilo run --session {session_id} --auto {prompt}` | not printed in default text | flag / flag / no |
| codex | `codex exec --sandbox read-only {prompt}` | `codex exec resume {session_id} {prompt}` | `session id:\s*([0-9a-f-]+)` | yes / yes / yes |
| codex-auto | `codex exec --sandbox workspace-write {prompt}` | `codex exec resume {session_id} {prompt}` | same | flag / yes / yes |
| cline | `cline -p {prompt}` | unverified | unverified | no / no / no |

Legend: `yes` = exercised; `flag` = flag exists in help but the full call was not run; `no` = not
verified.

- Codex prints its session id in text output, so its relay can resume. opencode, kilo, and claude
  need a matching `session_id_regex` when your CLI version prints one; otherwise a later turn halts
  with a missing-session error.
- The `-auto` variants share the agent's launch and resume; only the approval flag differs, and the
  variant itself was not exercised.
- `cline` advertises `--id`, but rejected a prompt with that flag; keep it launch-only for now.
- Harnesses omitted from the table are untested. Add a row after verifying launch, resume, and
  session id.
