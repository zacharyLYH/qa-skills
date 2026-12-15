# qa-skills

A tiny relay runner for QA work. One orchestrator agent passes messages between a per-job Critic and
Writer, one job at a time. The engine is dumb on purpose: one harness turn, `job-queue.json`,
checkpoint, apply, clean. No logs, no findings files, no gates.

## Shape

- `skills/qa-runner/SKILL.md` — the orchestrator.
- `jobs/<name>/JOB.md` — metadata plus the lens.
- `jobs/<name>/critic/SKILL.md` — the Critic skill for that job.
- `jobs/<name>/writer/SKILL.md` — the Writer skill for that job.
- `src/` — the engine; `tests/` — the e2e proof.

The orchestrator reads the job, sends the lens plus the Critic skill, relays the reply to the Writer
with its skill, repeats. Findings and learnings live in the orchestrator's context; only the queue
is persisted.

## Harness verification

One execution model: launch the first turn, resume every later turn. A harness is only usable for a
relay once its launch command, resume command, and session-id regex are verified. Unverified
harnesses stay in `qa.json`, and `qa doctor` lists the ones without a resume template.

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
- The `-auto` variants share the agent's launch/resume; only the approval flag differs, and the variant itself was not exercised.
- `cline` advertises `--id`, but it rejected a prompt with that flag in testing. Keep it launch-only
  until that is resolved.
- The other harnesses in `qa.json` are untested. Add a row only after verifying launch + resume +
  session id. Do not guess a resume flag.

## Bootstrap

Zero runtime dependencies. Node >= 22.18 only. Do not install anything.

```sh
WORK="${QA_SKILL_DIR:-${TMPDIR:-/tmp}/qa-skills}"
if [ -d "$WORK/.git" ]; then
  git -C "$WORK" pull --ff-only
else
  git clone --depth 1 https://github.com/zacharyLYH/qa-skills.git "$WORK"
fi
QA="$WORK/src/cli.ts"
```

Run engine commands with the target repo as the working directory:
`(cd "$USER_REPO" && "$QA" list --json)`.

## Add a job

Copy `jobs/_template` to `jobs/<name>`, then fill in:

- `JOB.md` — name, description, and the lens.
- `critic/SKILL.md` — the Critic behavior for this job.
- `writer/SKILL.md` — the Writer behavior for this job.

Add the name to the `jobs` list in `qa.json`. The engine reads `JOB.md`; the orchestrator reads the
two role skills.

## Design

- Only `.qa/runs/<run_id>/job-queue.json` is durable. Findings and learnings stay in the
  orchestrator's context.
- Job 1 branches from `HEAD`; each checkpoint creates the next job's worktree from the previous
  commit. Branches are `qa/<run_id>/<job>`.
- `qa apply` leaves the user's branch dirty and uncommitted. The human makes the final commit.
- Engine changes need `npm run typecheck` and `npm test`.
