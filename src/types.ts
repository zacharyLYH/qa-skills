export type Role = "qa" | "writer";
export type JobPhase = "pending" | "qa" | "writer" | "done";
export type RunStatus = "running" | "halted" | "completed" | "applied" | "cleaned";

export interface HarnessDef {
  launch: string[];
  resume?: string[];
  model?: string | null;
  timeout_minutes?: number;
  session_id_regex?: string;
  env?: Record<string, string>;
}

export interface JobOverride {
  qa_harness?: string;
  writer_harness?: string;
  model?: string | null;
  timeout_minutes?: number;
}

export interface QaConfig {
  version: number;
  defaults: {
    qa_harness: string;
    writer_harness: string;
    timeout_minutes: number;
  };
  harnesses: Record<string, HarnessDef>;
  overrides: Record<string, JobOverride>;
  basePath: string;
  targetPath: string | null;
}

export interface JobManifest {
  name: string;
  description: string;
  qa_harness?: string;
  writer_harness?: string;
  model?: string | null;
  skills: string[];
  body: string;
  file: string;
}

export interface ReferenceSkill {
  name: string;
  body: string;
}

export interface ResolvedHarness {
  name: string;
  model: string | null;
  launch: string[];
  resume: string[] | null;
  timeout_minutes: number;
  session_id_regex: RegExp | null;
  env: Record<string, string>;
}

export interface ResolvedJob {
  name: string;
  description: string;
  body: string;
  definition: string;
  critic_skill: string;
  writer_skill: string;
  references: ReferenceSkill[];
  qa_harness: ResolvedHarness;
  writer_harness: ResolvedHarness;
}

export interface JobEntry {
  name: string;
  description: string;
  phase: JobPhase;
  round: number;
  qa_session_id: string | null;
  writer_session_id: string | null;
  branch: string;
  worktree: string;
  base_commit: string | null;
  commit: string | null;
}

export interface ApplyInfo {
  to_job: string;
  applied_at: string;
  patch: string;
  files: number;
}

export interface JobQueue {
  version: 2;
  run_id: string;
  status: RunStatus;
  created_at: string;
  updated_at: string;
  repo_root: string;
  repo_name: string;
  user_branch: string;
  user_head: string;
  max_rounds: number;
  jobs: JobEntry[];
  halt_reason?: string;
  apply?: ApplyInfo;
}

export interface InflightLoop {
  pid: number;
  run_id: string;
  started_at: string;
}

export interface InflightAgent {
  pid: number;
  pgid: number;
  loop_pid: number;
  run_id: string;
  job: string;
  role: Role;
  harness: string;
  session_id: string | null;
  worktree: string;
  started_at: string;
}

export interface InflightState {
  version: 1;
  loop: InflightLoop | null;
  agents: InflightAgent[];
}
