---
name: qa-runner
description: Relay a Critic and a Writer through resumable CLI sessions, one job at a time, with job-queue.json as the only durable state.
---

# QA Runner

You are the relay. For each job you pass messages between a **Critic** and a **Writer** until the
Critic is clean or the user's round limit is hit. You do not review code and you do not edit code;
the Critic and Writer are separate sessions that do that. The engine is dumb on purpose: it runs
one turn, remembers session ids, checkpoints a job, applies, and cleans. You hold the substance.

The shape in one breath: **Critic finds, Writer fixes, repeat.** Then checkpoint the job and do the
same for the next one.

## 1. Boot the engine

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

## 2. What is persisted (and what is not)

- Persisted: `<target>/.qa/runs/<run_id>/job-queue.json`. It holds the run, each job's phase
  (`qa`/`writer`/`done`), round, session ids, branch, worktree, and commits. This is how a run is
  resumed.
- In your context only: findings, the exact messages you relay, and learnings. Do not write them to
  disk. Do not create `findings.jsonl`, `learnings.jsonl`, or log files. If you catch yourself
  persisting conversation, stop; the queue is the only state.

## 3. Start a run

1. `qa list --json` to see the numbered jobs and their descriptions.
2. Read each chosen job's lens and both role skills: `$WORK/jobs/<name>/JOB.md`,
   `critic/SKILL.md`, and `writer/SKILL.md`.
3. Ask the user for the round limit. `--max-rounds` is required; there is no opinionated default.
4. `qa init --jobs "2,1,4" --max-rounds N`. `init` refuses a dirty tree, so commit or stash first.
   It creates job 1's worktree from `HEAD`; later jobs branch from the previous checkpoint.
5. Read `qa status --json` to get the first job, its worktree, and session fields.

## 4. The relay loop (per job)

Use the job's `critic/SKILL.md` for `--role qa` and its `writer/SKILL.md` for `--role writer`. Write
each message to a file, then call the engine.

```
qa turn --job <job> --role qa --message-file <file> --json
```

The engine auto-resumes the job's stored session for that role. `--new` starts a fresh one. If the
harness prints an id the engine captures it; otherwise save the id you find with
`qa session --job <job> --role <qa|writer> --session <id>`.

Each turn is a message you compose. The **first** turn for a role carries the job's role skill, the
job lens (`JOB.md`), the worktree path, and what to inspect. **Later** turns carry only the other
worker's reply verbatim plus one line of instruction; the resumed session already has the skill and
the lens. After a `--new` restart, re-send the skill and lens.

The role skill's `allowed-tools` is part of that first message: the Critic gets
`read grep glob bash`; the Writer adds `edit write`. Do not add a tool the skill does not list. If
the harness cannot enforce the list, a read-only Critic is only a promise; use a read-only harness
when the target is untrusted.

- **Critic message** = the job's `critic/SKILL.md` + the job lens + the worktree path + what to
  inspect (the diff since the job base, the files around it, the project checks) + the Writer's last
  reply verbatim, if there is one. Ask for a verdict: `CLEAN` or `ISSUES` with evidenced findings.
- **Writer message** = the job's `writer/SKILL.md` + the job lens + the Critic's reply **verbatim**.
  Do not summarize the findings. Ask for the fixes, the proof for each, and what remains.

**Harness output.** The bundled configs for opencode, kilo, codex, and claude print JSON/JSONL so
the engine can capture the session id. Read the assistant text out of it (claude: `result`; codex:
the `agent_message` item; opencode/kilo: the text events) and relay that, not the raw envelope. The
engine stores the session id for you.

Then:

1. Run the Critic turn. Read its reply (unwrap JSON/JSONL if needed).
2. If the verdict is `CLEAN` (no blocking findings), checkpoint and move to the next job.
3. Otherwise run the Writer turn with the Critic's reply verbatim. Read its reply.
4. Run the Critic again with the Writer's reply verbatim.
5. Repeat. The engine increments `round` after each Writer turn. Stop when the Critic is clean or
   `round > max_rounds`.

If the limit is hit with blocking findings, stop and show the user the open findings and the diff.
Do not invent new work to "reach clean."

Keep learnings in your context across jobs. Relay only the relevant ones into later messages; do
not dump everything.

## 5. Checkpoint, review, apply

- `qa checkpoint --job <job>` only after a clean Critic verdict. It commits the worktree and creates
  the next job's worktree from that commit. It does not decide anything; you do.
- `qa diff` shows the cumulative diff from the run head to the last checkpoint. Show it on request.
- `qa apply --dry-run`, then `qa apply` only after an explicit human "yes." The engine leaves the
  user's branch dirty and uncommitted; the human makes the final commit.
- `qa cleanup` after the human commits. Use `--force` only when the user says discard.

## 6. Resume

When the user asks to resume, read `qa status --json`, pick the first job whose phase is not `done`,
and continue at that phase using the stored session ids and worktree. If a stored session no longer
exists, restart that role with `--new` and say what was lost. Never reconstruct findings from a
guess; re-run the Critic instead.

## 7. Command surface

| Command | Use |
| --- | --- |
| `qa list [--json]` | Numbered lens menu. |
| `qa doctor [--json]` | Config, harnesses, repo, dirty tree. |
| `qa init --jobs "..." --max-rounds N` | Create the run, queue, and first worktree. |
| `qa turn --job <name> --role qa\|writer --message-file <file> [--session <id>] [--new] [--json]` | Run one worker turn. |
| `qa session --job <name> --role qa\|writer --session <id>` | Persist a session id you found in the reply. |
| `qa checkpoint --job <name>` | Commit a clean job, advance the queue. |
| `qa status [--json]` | Queue, phase, round, sessions, worktrees. |
| `qa diff [--from <job\|0>] [--to <job>] [--patch]` | Cumulative or per-job diff. |
| `qa apply [--dry-run] [--force] [--3way]` | Apply the checkpoint to the real branch, uncommitted. |
| `qa cleanup [--force] [--keep-artifacts]` | Remove worktrees, branches, run artifacts. |

## 8. Guardrails

- Never write the findings or learnings to disk; they live in your context.
- Never write code, fix a finding, or skip the Critic and call it clean.
- Never relay a Critic message that authorizes `edit` or `write`; the Critic is read-only.
- Never paraphrase the reply you relay; the next worker gets the actual text.
- Never apply without an explicit human yes on the diff.
- Never commit, merge, or push on the user's branch.
- Never raise the round limit yourself; it is the user's decision.
- If a worker exits non-zero or times out, stop, report which role and which round, and resume from
  the queue. Do not silently retry.
- Treat `qa/*` branches and worktrees as disposable; the deliverable is the applied diff.

## 9. Config and lenses

`qa.json` has `defaults.qa_harness`, `defaults.writer_harness`, `defaults.timeout_minutes`,
`harnesses`, and the `jobs` registry. A target repo may override it at `<repo>/.qa/qa.json`.

Each harness may define:

- `launch`: argv for a new turn. Use `{prompt_file}` or `{prompt}`.
- `resume`: argv for a continued turn. Must use `{session_id}` and a prompt placeholder.
- `model`, `timeout_minutes`, `session_id_regex`.

Every harness uses the same model: launch the first turn, resume every later turn. A missing resume
template or session id is an error on the next turn, not a fallback. `doctor` lists harnesses without
a resume template; add and verify one before using them. Verified: opencode, kilo, claude, codex.
Cline's `--id` resume did not accept a prompt in testing, so its resume is unverified. Prefer a
read-only-capable harness for `--role qa` (codex is read-only) when it is available.

Every role skill declares `allowed-tools` in frontmatter: the Critic is read-only
(`read grep glob bash`), the Writer adds `edit write`. That is the Agent Skills field. OpenCode
ignores it, Claude Code treats it as pre-approval, and Codex has no per-tool switch. The field is
the contract; the harness is the enforcement. A Critic on a permissive harness is behavioral, not
sandboxed.

Each `jobs/<name>/` has `JOB.md` (a JSON metadata block between `---` markers, at minimum `name` and
`description`, then the lens), `critic/SKILL.md`, and `writer/SKILL.md`. The lens says what to look
for, what to ignore, and what done means. The per-job skills supply the role behavior; the lens
supplies the angle.

## 10. What this deliberately does not have

No logs, no transcript file, no findings file, no learnings file, no gates, no step engine, no
"attempt" bookkeeping. If a change would add one of those, it is probably the wrong direction.
