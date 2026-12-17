import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  HarnessDef,
  JobManifest,
  JobOverride,
  QaConfig,
  ReferenceSkill,
  ResolvedHarness,
  ResolvedJob,
  Role,
} from "./types.ts";
import { QaError, assert, realpathOrSelf } from "./util.ts";

type RawDict = Record<string, unknown>;

export function toolRoot(): string {
  return realpathOrSelf(dirname(dirname(fileURLToPath(import.meta.url))));
}

export function qaHome(): string {
  return realpathOrSelf(process.env.QA_HOME ?? toolRoot());
}

export function baseConfigPath(): string {
  return realpathOrSelf(process.env.QA_CONFIG ?? join(qaHome(), "qa.json"));
}

export function targetConfigPath(repoRoot: string): string {
  return join(repoRoot, ".qa", "qa.json");
}

function asDict(value: unknown, label: string): RawDict {
  assert(value !== null && typeof value === "object" && !Array.isArray(value), `${label} must be an object`);
  return value as RawDict;
}

function asString(value: unknown, label: string): string {
  assert(typeof value === "string", `${label} must be a string`);
  return value;
}

function asStringArray(value: unknown, label: string): string[] {
  if (value === undefined || value === null) return [];
  assert(Array.isArray(value), `${label} must be a list`);
  return value.map((entry, index) => asString(entry, `${label}[${index}]`));
}

function asNumber(value: unknown, label: string): number {
  assert(typeof value === "number" && Number.isFinite(value), `${label} must be a number`);
  return value;
}

function parseJson(text: string, label: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new QaError(`${label} is not valid JSON: ${detail}`);
  }
}

function parseFile(path: string): RawDict {
  if (!existsSync(path)) throw new QaError(`Config not found: ${path}`);
  const parsed = parseJson(readFileSync(path, "utf8"), path);
  return asDict(parsed, path);
}

function parseEnv(value: unknown, label: string): Record<string, string> {
  const raw = asDict(value, label);
  const env: Record<string, string> = {};
  for (const [key, entry] of Object.entries(raw)) {
    env[key] = asString(entry, `${label}.${key}`);
  }
  return env;
}

function buildHarness(value: unknown, label: string): HarnessDef {
  const raw = asDict(value, label);
  const launch = asStringArray(raw.launch, `${label}.launch`);
  assert(launch.length > 0, `${label}.launch must not be empty`);
  assert(
    launch.join(" ").includes("{prompt_file}") || launch.join(" ").includes("{prompt}"),
    `${label}.launch must use {prompt_file} or {prompt}`,
  );
  const harness: HarnessDef = { launch };
  if (raw.resume !== undefined) {
    const resume = asStringArray(raw.resume, `${label}.resume`);
    assert(resume.length > 0, `${label}.resume must not be empty`);
    assert(resume.join(" ").includes("{session_id}"), `${label}.resume must use {session_id}`);
    assert(
      resume.join(" ").includes("{prompt_file}") || resume.join(" ").includes("{prompt}"),
      `${label}.resume must use {prompt_file} or {prompt}`,
    );
    harness.resume = resume;
  }
  if (raw.model !== undefined) {
    harness.model = raw.model === null ? null : asString(raw.model, `${label}.model`);
  }
  if (raw.timeout_minutes !== undefined) {
    harness.timeout_minutes = asNumber(raw.timeout_minutes, `${label}.timeout_minutes`);
  }
  if (raw.session_id_regex !== undefined) {
    harness.session_id_regex = asString(raw.session_id_regex, `${label}.session_id_regex`);
  }
  if (raw.env !== undefined) {
    harness.env = parseEnv(raw.env, `${label}.env`);
  }
  return harness;
}

function buildOverride(value: unknown, label: string): JobOverride {
  const raw = asDict(value, label);
  const override: JobOverride = {};
  if (raw.qa_harness !== undefined) override.qa_harness = asString(raw.qa_harness, `${label}.qa_harness`);
  if (raw.writer_harness !== undefined) {
    override.writer_harness = asString(raw.writer_harness, `${label}.writer_harness`);
  }
  if (raw.model !== undefined) override.model = raw.model === null ? null : asString(raw.model, `${label}.model`);
  if (raw.timeout_minutes !== undefined) {
    override.timeout_minutes = asNumber(raw.timeout_minutes, `${label}.timeout_minutes`);
  }
  return override;
}

function mergeRaw(base: RawDict, override: RawDict): RawDict {
  const merged: RawDict = { ...base };
  for (const key of ["defaults", "harnesses", "job_overrides"] as const) {
    const baseSection = base[key] === undefined ? {} : asDict(base[key], key);
    const overrideSection = override[key] === undefined ? {} : asDict(override[key], key);
    merged[key] = { ...baseSection, ...overrideSection };
  }
  if (override.version !== undefined) merged.version = override.version;
  return merged;
}

function buildConfig(raw: RawDict, basePath: string, targetPath: string | null): QaConfig {
  const version = raw.version === undefined ? 1 : asNumber(raw.version, "version");
  assert(version === 1, `Unsupported qa.json version: ${version}`);

  const rawDefaults = raw.defaults === undefined ? {} : asDict(raw.defaults, "defaults");
  const rawHarnesses = raw.harnesses === undefined ? {} : asDict(raw.harnesses, "harnesses");
  const harnesses: Record<string, HarnessDef> = {};
  for (const [name, value] of Object.entries(rawHarnesses)) {
    harnesses[name] = buildHarness(value, `harnesses.${name}`);
  }
  assert(Object.keys(harnesses).length > 0, "qa.json needs at least one harness");

  const rawOverrides = raw.job_overrides === undefined ? {} : asDict(raw.job_overrides, "job_overrides");
  const overrides: Record<string, JobOverride> = {};
  for (const [name, value] of Object.entries(rawOverrides)) {
    overrides[name] = buildOverride(value, `job_overrides.${name}`);
  }

  const defaults = {
    qa_harness:
      rawDefaults.qa_harness === undefined ? "opencode" : asString(rawDefaults.qa_harness, "defaults.qa_harness"),
    writer_harness:
      rawDefaults.writer_harness === undefined
        ? "opencode-auto"
        : asString(rawDefaults.writer_harness, "defaults.writer_harness"),
    timeout_minutes:
      rawDefaults.timeout_minutes === undefined
        ? 45
        : asNumber(rawDefaults.timeout_minutes, "defaults.timeout_minutes"),
  };
  assert(harnesses[defaults.qa_harness] !== undefined, `defaults.qa_harness "${defaults.qa_harness}" is not defined`);
  assert(
    harnesses[defaults.writer_harness] !== undefined,
    `defaults.writer_harness "${defaults.writer_harness}" is not defined`,
  );

  return { version, defaults, harnesses, overrides, basePath, targetPath };
}

export function loadConfig(repoRoot: string | null): QaConfig {
  const basePath = baseConfigPath();
  const base = parseFile(basePath);
  const targetPath = repoRoot ? targetConfigPath(repoRoot) : null;
  if (!targetPath || !existsSync(targetPath)) return buildConfig(base, basePath, null);
  const merged = mergeRaw(base, parseFile(targetPath));
  return buildConfig(merged, basePath, targetPath);
}

function parseFrontmatter(text: string, path: string): { meta: RawDict; body: string } {
  const match = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)([\s\S]*)$/.exec(text);
  if (!match) throw new QaError(`${path} needs a JSON metadata block between --- markers`);
  const meta = asDict(parseJson(match[1] ?? "", `${path} metadata`), `${path} metadata`);
  return { meta, body: (match[2] ?? "").trim() };
}

function stripSkillFrontmatter(text: string): string {
  const match = /^---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)([\s\S]*)$/.exec(text);
  return (match ? (match[1] ?? "") : text).trim();
}

export function listJobNames(): string[] {
  const jobsDir = join(qaHome(), "jobs");
  if (!existsSync(jobsDir)) return [];
  return readdirSync(jobsDir)
    .filter((name) => !name.startsWith(".") && !name.startsWith("_"))
    .filter((name) => existsSync(join(jobsDir, name, "JOB.md")))
    .sort();
}

export function loadManifest(jobName: string): JobManifest {
  assert(
    listJobNames().includes(jobName),
    `Job "${jobName}" not found under ${join(qaHome(), "jobs")}`,
  );
  const file = join(qaHome(), "jobs", jobName, "JOB.md");
  if (!existsSync(file)) throw new QaError(`Job "${jobName}" has no JOB.md at ${file}`);
  const { meta, body } = parseFrontmatter(readFileSync(file, "utf8"), file);

  const name = asString(meta.name ?? jobName, `${jobName}:name`);
  assert(name === jobName, `${jobName}: metadata name must match folder (${name})`);
  assert(body.length > 0, `${jobName}: JOB.md needs a prompt body`);
  return {
    name,
    description: meta.description === undefined ? "" : asString(meta.description, `${jobName}:description`),
    qa_harness: meta.qa_harness === undefined ? undefined : asString(meta.qa_harness, `${jobName}:qa_harness`),
    writer_harness:
      meta.writer_harness === undefined ? undefined : asString(meta.writer_harness, `${jobName}:writer_harness`),
    model:
      meta.model === undefined ? undefined : meta.model === null ? null : asString(meta.model, `${jobName}:model`),
    skills: asStringArray(meta.skills, `${jobName}:skills`),
    body,
    file,
  };
}

function loadRoleSkill(jobName: string, role: Role): string {
  const folder = role === "qa" ? "critic" : "writer";
  const path = join(qaHome(), "jobs", jobName, folder, "SKILL.md");
  if (!existsSync(path)) throw new QaError(`Job "${jobName}" has no ${folder} skill at ${path}`);
  const body = stripSkillFrontmatter(readFileSync(path, "utf8"));
  assert(body.length > 0, `Job "${jobName}" ${folder}/SKILL.md needs a prompt body`);
  return body;
}

function loadReferenceSkills(jobName: string, names: string[]): ReferenceSkill[] {
  const seen = new Set<string>();
  const skills: ReferenceSkill[] = [];
  for (const name of names) {
    assert(/^[a-z0-9][a-z0-9-]*$/.test(name), `Job "${jobName}" has invalid reference skill "${name}"`);
    assert(!seen.has(name), `Job "${jobName}" lists reference skill "${name}" more than once`);
    seen.add(name);
    const path = join(qaHome(), "jobs", jobName, name, "SKILL.md");
    if (!existsSync(path)) {
      throw new QaError(`Job "${jobName}" references missing skill "${name}" at ${path}`);
    }
    const body = stripSkillFrontmatter(readFileSync(path, "utf8"));
    assert(body.length > 0, `Reference skill "${name}" needs a prompt body`);
    skills.push({ name, body });
  }
  return skills;
}

function roleHarnessName(
  config: QaConfig,
  manifest: JobManifest,
  override: JobOverride | undefined,
  role: Role,
): string {
  if (role === "qa") {
    return override?.qa_harness ?? manifest.qa_harness ?? config.defaults.qa_harness;
  }
  return override?.writer_harness ?? manifest.writer_harness ?? config.defaults.writer_harness;
}

function resolveHarness(
  config: QaConfig,
  manifest: JobManifest,
  override: JobOverride | undefined,
  role: Role,
): ResolvedHarness {
  const name = roleHarnessName(config, manifest, override, role);
  const harness = config.harnesses[name];
  assert(harness !== undefined, `Job "${manifest.name}" uses unknown ${role} harness "${name}"`);
  const model = override?.model ?? manifest.model ?? harness.model ?? null;
  const templates = [harness.launch, harness.resume ?? []].map((argv) => argv.join(" "));
  if (templates.some((template) => template.includes("{model}"))) {
    assert(model !== null && model.length > 0, `Harness "${name}" uses {model} but no model is set`);
  }
  let sessionIdRegex: RegExp | null = null;
  if (harness.session_id_regex) {
    try {
      sessionIdRegex = new RegExp(harness.session_id_regex);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new QaError(`Harness "${name}" has an invalid session_id_regex: ${detail}`);
    }
  }
  return {
    name,
    model,
    launch: [...harness.launch],
    resume: harness.resume ? [...harness.resume] : null,
    timeout_minutes: override?.timeout_minutes ?? harness.timeout_minutes ?? config.defaults.timeout_minutes,
    session_id_regex: sessionIdRegex,
    env: { ...(harness.env ?? {}) },
  };
}

export function parseJobOrder(spec: string): number[] {
  const names = listJobNames();
  assert(names.length > 0, `No jobs found under ${join(qaHome(), "jobs")}`);
  const chunks = spec
    .split(/[,\s]+/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0);
  assert(chunks.length > 0, 'No job indices given. Example: qa init --jobs "2,1,4"');
  const indices: number[] = [];
  for (const chunk of chunks) {
    assert(/^\d+$/.test(chunk), `Job index "${chunk}" is not a number`);
    const index = Number(chunk);
    assert(index >= 1 && index <= names.length, `Job index ${index} is outside 1..${names.length}`);
    assert(!indices.includes(index), `Job index ${index} is repeated; each job runs once per run`);
    indices.push(index);
  }
  return indices;
}

export function resolveJobs(config: QaConfig, indices: number[]): ResolvedJob[] {
  const names = listJobNames();
  return indices.map((index) => {
    const name = names[index - 1];
    assert(name !== undefined, `Job index ${index} has no runtime job entry`);
    const manifest = loadManifest(name);
    const override = config.overrides[name];
    return {
      name,
      description: manifest.description,
      body: manifest.body,
      definition: manifest.file,
      critic_skill: loadRoleSkill(name, "qa"),
      writer_skill: loadRoleSkill(name, "writer"),
      references: loadReferenceSkills(name, manifest.skills),
      qa_harness: resolveHarness(config, manifest, override, "qa"),
      writer_harness: resolveHarness(config, manifest, override, "writer"),
    };
  });
}

export function resolveJobByName(config: QaConfig, name: string): ResolvedJob {
  const names = listJobNames();
  const index = names.indexOf(name);
  assert(index !== -1, `Job "${name}" is not available under ${join(qaHome(), "jobs")}`);
  return resolveJobs(config, [index + 1])[0] as ResolvedJob;
}

export function registrySummary(): Array<{
  index: number;
  name: string;
  description: string;
  error?: string;
}> {
  return listJobNames().map((name, position) => {
    try {
      const manifest = loadManifest(name);
      return { index: position + 1, name, description: manifest.description };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return { index: position + 1, name, description: "", error: detail };
    }
  });
}
