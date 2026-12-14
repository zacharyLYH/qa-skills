# Final PRD: Portable Chained-Worktree QA Runner (v1)

## 1. Problem & Goal

- **Problem:** Concurrent review/edit agents overwrite each other and review stale diffs, committing intermediate agent edits onto a feature branch pollutes Git history before human review, and rigid pipelines force manual configuration.
- **Goal:** Build a portable, UI-free skill + deterministic runner where users onboard and order QA jobs conversationally by job index, each job runs sequentially in its own numbered, chained Git worktree off a throwaway QA base branch, and the human reviews and applies the final cumulative diff onto their feature branch at a single end gate.

## 2. Core Principles

- **Isolated QA Base Branch + Numbered Chained Worktrees:** Your active feature branch is untouched during execution. The runner snapshots current work onto a throwaway base branch (`qa/<run_id>/0-base`) and chains numbered sibling worktrees (`wt-1-<job>`, `wt-2-<job>`, ..., `wt-N-<job>`), where each worktree branches from the previous job's commit.
- **Conversational Onboarding & Index Ordering:** Users configure coding CLIs/models via natural language inside the skill, and pick + order jobs per run simply by stating job indices (e.g., "2, 1, 4").
- **Self-Contained Jobs with Defined Exit Gates:** Each job defines clear success criteria (including passing tests/checks) in `JOB.md`, completes its audit/edit loop in a fresh context, commits its worktree checkpoint, and exits permanently.
- **Halt-on-Failure & Selective Rollback:** If Job k fails its exit gate, downstream jobs do not run; worktrees 1..k-1 remain intact so the user can inspect logs, resume, or apply up to wt-(k-1).
- **Single Final Human Gate & Clean Apply:** At the end of the queue, the user reviews the final worktree's cumulative diff, applies it cleanly onto their real feature branch (for their own real commit), and purges all temporary worktrees, branches, and run artifacts.

## 3. System Primitives

- **Skill Entrypoint (`SKILL.md`):** Handles natural-language onboarding (writing `qa.yaml`), displays the numbered job menu on invocation, parses spoken/typed index ordering into an ordered job queue, and guides final review/apply.
- **Config & Jobs (`qa.yaml` + `jobs/<job-name>/JOB.md`):**
  - `qa.yaml`: Stores headless CLI launch templates (`{model}`, `{prompt_file}`, `{workdir}`), default/per-job harness + model mappings, and the numbered job registry (`1. bug-hunter`, `2. adversarial`, `3. smell-complexity`, `4. simplifier`, `5. outside-the-box`).
  - `JOB.md`: Defines each job's persona lens, mode (audit-only vs. audit-and-fix), and explicit exit-gate success criteria (including test execution).
- **Run Workspace & Chained Worktrees (`.qa/runs/<run_id>/`):**
  - `wt-0-base/` and `wt-1-<job>/` … `wt-N-<job>/`: Sequential Git worktrees backed by temporary branches `qa/<run_id>/0-base` and `qa/<run_id>/<k>-<job>`.
  - `state.json`: User-ordered job queue, cursor, per-job status (`pending | completed | failed`), and worktree/branch refs.
  - `findings.jsonl`: Structured review items (`id`, `job`, `severity`, `file`, `line`, `summary`, `status`) logged via script so downstream jobs respect prior wont-fix decisions.
  - `logs/<k>-<job>.log`: Raw stdout/stderr/transcript per job.
- **Deterministic Queue Runner (Script):** Non-LLM engine that snapshots `qa/<run_id>/0-base`, provisions each numbered worktree in sequence, spawns fresh-context agent runs, verifies exit gates, halts on failure, and handles clean apply + teardown.

## 4. Workflow

- **Onboard (If Unconfigured):** Skill checks for `qa.yaml`; if missing, guides the user in natural language to register their coding CLIs and models.
- **Select & Order by Index:** Skill prints the numbered job list; user replies with desired indices in execution order (e.g., "1, 2, 4").
- **Create QA Base Branch:** Runner snapshots the current feature branch + working changes onto `qa/<run_id>/0-base` without altering the user's real branch.
- **Execute Numbered Chained Worktrees:** For each queued job at step k:
  - Create worktree `wt-<k>-<job>` on branch `qa/<run_id>/<k>-<job>`, branched from step k-1.
  - Run the job in a fresh subprocess/context inside `wt-<k>-<job>`.
  - Verify the job's exit gate (including tests); on pass, commit checkpoint to `qa/<run_id>/<k>-<job>` and advance; on failure, halt immediately.
- **Final Human Gate, Apply & Cleanup:** User reviews the cumulative diff (`0-base..wt-N`) or any individual step diff (`wt-(k-1)..wt-k`). On approval, runner applies the chosen worktree's diff onto the real feature branch (leaving the user to make the final commit) and deletes all temporary worktrees, `qa/<run_id>/*` branches, and run artifacts.

## 5. Out of Scope (v1)

- Cross-job parallel execution or multi-agent chat rooms
- GUI/web dashboard or PTY/TUI keystroke automation
- Automatic commits/merges onto the user's real feature branch without final human sign-off
