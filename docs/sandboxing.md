# Sandboxing

Short answer: **native sandbox quality varies a lot per CLI; a general runner-level sandbox means
a container or VM wrapper.** Permission flags are not isolation.

Current default: approval is opt-in per job via harness variants. No auto-approval by default.

| Harness | Approval | Isolation | Notes |
| --- | --- | --- | --- |
| `opencode` | asks / auto-rejects in headless | none | Permission rules are text matching |
| `opencode-auto` | auto-approves asks | none | `deny` rules still apply; default config is permissive |
| `codex` | non-interactive | OS sandbox, read-only | Safe default for audit jobs |
| `codex-auto` | non-interactive | OS sandbox, workspace-write | Writes in worktree, network off by default |

## What each CLI actually gives you

### Codex CLI

Best native story. `codex exec` can run with an OS-enforced sandbox:

```sh
codex exec --sandbox read-only "<prompt>"
codex exec --sandbox workspace-write "<prompt>"
```

- Modes: `read-only`, `workspace-write`, `danger-full-access`.
- `workspace-write` limits writes to the workspace + temp and keeps network off by default.
- Protected paths (`.git`, `.aws`, `.codex`, etc.) stay read-only in workspace-write.
- `codex exec` defaults to read-only. `--full-auto` is no longer the documented path; use
  `--sandbox workspace-write`.
- Generalizable only to Codex. Still worth using because it is real OS isolation.

### Claude Code

Also has a real sandboxed Bash tool, but it is a settings/permission-mode feature rather than one
flag:

- `sandbox.enabled` + `sandbox.autoAllowBashIfSandboxed`.
- Filesystem allow/deny read/write; network domain allowlists.
- Sandbox covers Bash child processes. MCP servers, hooks, and some plugin processes run outside it.
- For fully unattended sessions, docs recommend a dev container, VM, or sandbox runtime because
  permission bypass flags plus no isolation is a bad combination.
- No native Windows support for the Bash sandbox.

### OpenCode

No OS-level sandbox in the CLI. It has permission rules:

- `allow`, `ask`, `deny` per tool/path/command pattern.
- Rules match command text, so they are not a security boundary against a determined command.
- Defaults are permissive; `--auto` approves asks but `deny` still holds.
- Headless runs with nobody to answer auto-reject asks, and can still exit 0. A gate must catch
  "nothing happened".
- Real isolation requires a container or VM.

### Kilo / other CLIs

Treat them like OpenCode until verified: permission rules are convenience, not containment.
The runner does not assume any CLI sandbox.

## What a general runner-level sandbox costs

A generic design:

```yaml
sandbox:
  backend: docker        # or none
  image: node:24
  network: none
  mount:
    - worktree:rw
    - gitdir:ro
```

Work:

1. Wrap harness, setup, and gate commands in the backend.
2. Mount the worktree at the same absolute path so Git's `.git` file and test paths stay valid.
3. Mount the shared git dir read-only; runner commits outside the sandbox.
4. Pass only allowlisted env/auth; never mount `~/.ssh`, `~/.aws`, or the whole home.
5. Disable network or allowlist package registries; cache dependencies explicitly.
6. Handle UID/GID and file ownership on Linux; Docker Desktop path sharing on macOS.
7. Resource limits, timeouts, cleanup, and clear failure messages.
8. A Linux bubblewrap/landlock backend for users without Docker.

Effort estimate:

- Per-CLI native flags (Codex): hours. Low generality.
- Per-CLI native (Claude settings profile): ~half day. Medium generality.
- Runner container backend: 2–4 days for a solid v1, plus ongoing path/auth/network edge cases.
  Works on macOS/Linux with Docker; not native Windows. A VM/cloud runner is more work.
- macOS `sandbox-exec` wrapper: ~1 day, macOS only, deprecated surface.

## Recommendation

1. Keep v1 opt-in per job (`opencode-auto`, `codex-auto`). Default to `opencode` / `codex` read-only.
2. Use Codex for jobs that need real isolation today.
3. Run the whole `qa run` inside a disposable container/VM if the target repo is untrusted.
4. Add a container `sandbox` backend only after the job loop and findings/learnings flow settle.
   A half-working sandbox is worse than a clearly documented permission mode.

The engine currently supports any wrapper through the harness argv. A container backend can be
added without touching the queue/state machine: replace the launched process, keep worktree paths
stable.
