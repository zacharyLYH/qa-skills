export type JobMode = "audit" | "fix";
export type JobReadiness = "draft" | "ready";
export type RunStatus = "running" | "halted" | "completed" | "applied" | "cleaned";
export type StepStatus = "pending" | "running" | "completed" | "failed";
export type FindingStatus = "open" | "fixed" | "wontfix";
export type Severity = "critical" | "high" | "medium" | "low" | "nit";

export interface GateDef {
  commands?: string[];
  require_changes?: boolean;
  require_findings?: boolean;
}

export interface HarnessDef {
  model?: string | null;
  launch?: string[];
  timeout_minutes?: number;
}

export interface JobManifest {
  name: string;
  description: string;
  mode: JobMode;
  status: JobReadiness;
  harness?: string;
  model?: string | null;
  setup: string[];
  gate: GateDef;
  body: string;
  file: string;
}

export interface JobOverride {
  harness?: string;
  model?: string | null;
  setup?: string[];
  gate?: GateDef;
}

export interface QaConfig {
  version: number;
  defaults: {
    harness: string;
    timeout_minutes: number;
    setup: string[];
  };
  harnesses: Record<string, HarnessDef>;
  registry: string[];
  overrides: Record<string, JobOverride>;
  basePath: string;
  targetPath: string | null;
}

export interface ResolvedGate {
  commands: string[];
  require_changes: boolean;
  require_findings: boolean;
}

export interface ResolvedHarness {
  name: string;
  model: string | null;
  launch: string[];
  timeout_minutes: number;
}

export interface StepState {
  step: number;
  job: string;
  description: string;
  mode: JobMode;
  harness: ResolvedHarness;
  setup: string[];
  gate: ResolvedGate;
  definition: string;
  body: string;
  status: StepStatus;
  attempts: number;
  branch: string | null;
  worktree: string | null;
  commit: string | null;
  log: string | null;
  started_at?: string;
  finished_at?: string;
  failure?: string;
  gate_result?: GateResult;
}

export interface CommandResult {
  command: string;
  exit_code: number;
}

export interface GateResult {
  passed: boolean;
  commands: CommandResult[];
  changed_files: number;
  findings: number;
  require_changes: boolean;
  require_findings: boolean;
}

export interface SnapshotInfo {
  dirty: boolean;
  tracked_files: number;
  untracked_files: string[];
}

export interface ApplyInfo {
  to_step: number;
  applied_at: string;
  patch: string;
  files: number;
}

export interface RunState {
  version: 1;
  run_id: string;
  status: RunStatus;
  created_at: string;
  updated_at: string;
  repo_root: string;
  repo_name: string;
  user_branch: string;
  user_head: string;
  base_branch: string;
  base_commit: string;
  base_worktree: string;
  snapshot: SnapshotInfo;
  steps: StepState[];
  apply?: ApplyInfo;
}

export type LearningKind = "workflow" | "environment" | "test" | "gotcha";

export interface Learning {
  id: string;
  run: string;
  step: number;
  job: string;
  attempt: number;
  kind: LearningKind;
  summary: string;
  details?: string;
  created_at: string;
}

export interface Finding {
  id: string;
  run: string;
  step: number;
  job: string;
  attempt: number;
  severity: Severity;
  file: string | null;
  line: number | null;
  summary: string;
  status: FindingStatus;
  created_at: string;
  updated_at?: string;
  note?: string;
}
