# qa-skills

A tiny Critic/Writer relay runner. To bootstrap and run it, read
[skills/qa-runner/SKILL.md](skills/qa-runner/SKILL.md).

## Harness verification

One model: launch the first turn, resume every later turn. A harness is usable for a relay only once
its launch command, resume command, and session-id regex are verified.

| Agent | Launch | Resume | Session id regex | Tested (launch / resume / id) |
| --- | --- | --- | --- | --- |
| opencode | `opencode run --format json {prompt}` | `opencode run --format json --session {session_id} {prompt}` | `"sessionID"\s*:\s*"([^"]+)"` | yes / flag / yes |
| opencode-auto | `opencode run --format json --auto {prompt}` | `opencode run --format json --session {session_id} --auto {prompt}` | same | flag / flag / yes |
| claude | `claude --print --output-format json {prompt}` | `claude --print --output-format json --resume {session_id} {prompt}` | `"session_id"\s*:\s*"([^"]+)"` | yes / flag / yes |
| claude-auto | `claude --print --output-format json --dangerously-skip-permissions {prompt}` | `claude --print --output-format json --resume {session_id} --dangerously-skip-permissions {prompt}` | same | flag / flag / yes |
| kilo | `kilo run --format json {prompt}` | `kilo run --format json --session {session_id} {prompt}` | `"sessionID"\s*:\s*"([^"]+)"` | yes / flag / yes |
| kilo-auto | `kilo run --format json --auto {prompt}` | `kilo run --format json --session {session_id} --auto {prompt}` | same | flag / flag / yes |
| codex | `codex exec --json --sandbox read-only {prompt}` | `codex exec resume --json {session_id} {prompt}` | `"thread_id"\s*:\s*"([^"]+)"` | yes / yes / yes |
| codex-auto | `codex exec --json --sandbox workspace-write {prompt}` | `codex exec resume --json {session_id} {prompt}` | same | flag / yes / yes |
| cline | `cline --json -p {prompt}` | `cline --json --id {session_id} {prompt}` | `"conversationId":"([^"]+)"` | yes / no / yes |

Legend: `yes` = exercised; `flag` = the flag exists in help but the full call was not run; `no` =
not verified.

Notes:

- `codex` is the only one whose resume was exercised end-to-end here. The others were confirmed from
  their CLI help and JSON output; opencode/kilo hit a local endpoint/account issue, and claude was
  not logged in, so the full resume call was not run.
- The `-auto` variants share the agent's launch/resume; only the approval flag differs, and the
  variant itself was not exercised.
- `cline` advertises `--id`, but it rejected a prompt with that flag in testing. Keep it launch-only
  until that is resolved.
- The other harnesses in `qa.json` are untested. Add a row only after verifying launch + resume +
  session id. Do not guess a resume flag.
