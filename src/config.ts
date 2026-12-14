import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import type {
  GateDef,
  HarnessDef,
  JobManifest,
  JobMode,
  JobOverride,
  JobReadiness,
  QaConfig,
  ResolvedGate,
  ResolvedHarness,
} from "./types.ts";
import { QaError, assert, realpathOrSelf } from "./util.ts";

const MODES = new Set<string>(["audit", "fix"]);
const READINESS = new Set<string>(["draft", "ready"]);

export function toolRoot(): string {
  return realpathOrSelf(dirname(dirname(fileURLToPath(import.meta.url))));
}

export function qaHome(): string {
  return realpathOrSelf(process.env.QA_HOME ?? toolRoot());
}

export function baseConfigPath(): string {
  return realpathOrSelf(process.env.QA_CONFIG ?? join(qaHome(), "qa.yaml"));
}

export function targetConfigPath(repoRoot: string): string {
  return join(repoRoot, ".qa", "qa.yaml");
}

type Dict = Record<string, unknown>;

function asDict(value: unknown, label: string): Dict {
  assert(value !== null && typeof value === "object" && !Array.isArray(value), `${label} must be a mapping`);
  return value as Dict;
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

function asGate(value: unknown, label: string): GateDef {
  const dict = asDict(value, label);
  const gate: GateDef = {};
  if (dict.commands !== undefined) gate.commands = asStringArray(dict.commands, `${label}.commands`);
  if (dict.require_changes !== undefined) {
    assert(typeof dict.require_changes === "boolean", `${label}.require_changes must be a boolean`);
    gate.require_changes = dict.require_changes;
  }
  if (dict.require_findings !== undefined) {
    assert(typeof dict.require_findings === "boolean", `${label}.require_findings must be a boolean`);
    gate.require_findings = dict.require_findings;
  }
  return gate;
}

function asHarness(value: unknown, label: string, requireLaunch = true): HarnessDef {
  const dict = asDict(value, label);
  const harness: HarnessDef = {};
  if (dict.launch !== undefined) {
    harness.launch = asStringArray(dict.launch, `${label}.launch`);
    assert((harness.launch?.length ?? 0) > 0, `${label}.launch must not be empty`);
  } else {
    assert(!requireLaunch, `${label}.launch is required`);
  }
  if (dict.model !== undefined) {
    harness.model = dict.model === null ? null : asString(dict.model, `${label}.model`);
  }
  if (dict.timeout_minutes !== undefined) {
    harness.timeout_minutes = asNumber(dict.timeout_minutes, `${label}.timeout_minutes`);
  }
  return harness;
}

function asOverride(value: unknown, label: string): JobOverride {
  const dict = asDict(value, label);
  const override: JobOverride = {};
  if (dict.harness !== undefined) override.harness = asString(dict.harness, `${label}.harness`);
  if (dict.model !== undefined) {
    override.model =
      dict.model === null ? null : asString(dict.model, `${label}.model`);
  }
  if (dict.setup !== undefined) override.setup = asStringArray(dict.setup, `${label}.setup`);
  if (dict.gate !== undefined) override.gate = asGate(dict.gate, `${label}.gate`);
  return override;
}

function parseConfigFile(path: string): Dict {
  if (!existsSync(path)) throw new QaError(`Config not found: ${path}`);
  const text = readFileSync(path, "utf8");
  const parsed = parseYaml(text);
  assert(parsed !== null && parsed !== undefined, `Config is empty: ${path}`);
  return asDict(parsed, path);
}

function buildConfig(raw: Dict, basePath: string, targetPath: string | null): QaConfig {
  const version = raw.version === undefined ? 1 : asNumber(raw.version, "version");
  assert(version === 1, `Unsupported qa.yaml version: ${version}`);

  const defaults = asDict(raw.defaults ?? {}, "defaults");
  const harnessesRaw = asDict(raw.harnesses ?? {}, "harnesses");
  const harnesses: Record<string, HarnessDef> = {};
  for (const [name, value] of Object.entries(harnessesRaw)) {
    harnesses[name] = asHarness(value, `harnesses.${name}`);
  }
  assert(Object.keys(harnesses).length > 0, "qa.yaml needs at least one harness");

  const registry = asStringArray(raw.jobs, "jobs");
  assert(registry.length > 0, "qa.yaml jobs registry is empty");
  const seen = new Set<string>();
  for (const name of registry) {
    assert(!seen.has(name), `Job "${name}" appears twice in the registry`);
    seen.add(name);
  }

  const overridesRaw = asDict(raw.job_overrides ?? {}, "job_overrides");
  const overrides: Record<string, JobOverride> = {};
  for (const [name, value] of Object.entries(overridesRaw)) {
    overrides[name] = asOverride(value, `job_overrides.${name}`);
  }

  const config: QaConfig = {
    version,
    defaults: {
      harness: defaults.harness === undefined ? "opencode" : asString(defaults.harness, "defaults.harness"),
      timeout_minutes:
        defaults.timeout_minutes === undefined
          ? 45
          : asNumber(defaults.timeout_minutes, "defaults.timeout_minutes"),
      setup: asStringArray(defaults.setup, "defaults.setup"),
    },
    harnesses,
    registry,
    overrides,
    basePath,
    targetPath,
  };
  assert(
    config.harnesses[config.defaults.harness] !== undefined,
    `defaults.harness "${config.defaults.harness}" is not defined`,
  );
  return config;
}

function mergeConfigs(base: QaConfig, targetRaw: Dict, targetPath: string): QaConfig {
  const defaults = asDict(targetRaw.defaults ?? {}, `${targetPath}:defaults`);
  const mergedDefaults = {
    ...base.defaults,
    ...(defaults.harness === undefined
      ? {}
      : { harness: asString(defaults.harness, `${targetPath}:defaults.harness`) }),
    ...(defaults.timeout_minutes === undefined
      ? {}
      : {
          timeout_minutes: asNumber(
            defaults.timeout_minutes,
            `${targetPath}:defaults.timeout_minutes`,
          ),
        }),
    ...(defaults.setup === undefined
      ? {}
      : { setup: asStringArray(defaults.setup, `${targetPath}:defaults.setup`) }),
  };

  const harnesses: Record<string, HarnessDef> = { ...base.harnesses };
  if (targetRaw.harnesses !== undefined) {
    const targetHarnesses = asDict(targetRaw.harnesses, `${targetPath}:harnesses`);
    for (const [name, value] of Object.entries(targetHarnesses)) {
      const prior = base.harnesses[name];
      const next = asHarness(value, `${targetPath}:harnesses.${name}`, prior === undefined);
      harnesses[name] = prior ? { ...prior, ...next } : next;
    }
  }

  const registry =
    targetRaw.jobs === undefined
      ? base.registry
      : asStringArray(targetRaw.jobs, `${targetPath}:jobs`);
  assert(registry.length > 0, `${targetPath}:jobs must not be empty`);
  const registrySeen = new Set<string>();
  for (const name of registry) {
    assert(!registrySeen.has(name), `${targetPath}: job "${name}" appears twice`);
    registrySeen.add(name);
  }

  const overrides: Record<string, JobOverride> = { ...base.overrides };
  if (targetRaw.job_overrides !== undefined) {
    const targetOverrides = asDict(targetRaw.job_overrides, `${targetPath}:job_overrides`);
    for (const [name, value] of Object.entries(targetOverrides)) {
      const next = asOverride(value, `${targetPath}:job_overrides.${name}`);
      const prior = base.overrides[name];
      overrides[name] = prior
        ? {
            ...prior,
            ...next,
            ...(next.gate
              ? {
                  gate: {
                    commands: next.gate.commands ?? prior.gate?.commands ?? [],
                    require_changes:
                      next.gate.require_changes ?? prior.gate?.require_changes ?? false,
                    require_findings:
                      next.gate.require_findings ?? prior.gate?.require_findings ?? false,
                  },
                }
              : {}),
          }
        : next;
    }
  }

  const config: QaConfig = {
    ...base,
    defaults: mergedDefaults,
    harnesses,
    registry,
    overrides,
    targetPath,
  };
  assert(
    config.harnesses[config.defaults.harness] !== undefined,
    `defaults.harness "${config.defaults.harness}" is not defined`,
  );
  return config;
}

export function loadConfig(repoRoot: string | null): QaConfig {
  const basePath = baseConfigPath();
  const base = buildConfig(parseConfigFile(basePath), basePath, null);
  if (!repoRoot) return base;
  const targetPath = targetConfigPath(repoRoot);
  if (!existsSync(targetPath)) return base;
  const target = parseConfigFile(targetPath);
  return mergeConfigs(base, target, targetPath);
}

function parseFrontmatter(text: string, path: string): { meta: Dict; body: string } {
  const match = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)([\s\S]*)$/.exec(text);
  if (!match) throw new QaError(`${path} needs YAML frontmatter`);
  const meta = parseYaml(match[1] ?? "");
  assert(meta !== null && typeof meta === "object" && !Array.isArray(meta), `${path} frontmatter invalid`);
  return { meta: meta as Dict, body: (match[2] ?? "").trim() };
}

export function loadManifest(jobName: string): JobManifest {
  const file = join(qaHome(), "jobs", jobName, "JOB.md");
  if (!existsSync(file)) throw new QaError(`Job "${jobName}" has no JOB.md at ${file}`);
  const text = readFileSync(file, "utf8");
  const { meta, body } = parseFrontmatter(text, file);

  const name = asString(meta.name ?? jobName, `${jobName}:name`);
  assert(name === jobName, `${jobName}: frontmatter name must match folder (${name})`);
  const mode = asString(meta.mode ?? "audit", `${jobName}:mode`);
  assert(MODES.has(mode), `${jobName}: mode must be audit or fix`);
  const status = asString(meta.status ?? "draft", `${jobName}:status`);
  assert(READINESS.has(status), `${jobName}: status must be draft or ready`);

  return {
    name,
    description: meta.description === undefined ? "" : asString(meta.description, `${jobName}:description`),
    mode: mode as JobMode,
    status: status as JobReadiness,
    harness: meta.harness === undefined ? undefined : asString(meta.harness, `${jobName}:harness`),
    model:
      meta.model === undefined
        ? undefined
        : meta.model === null
          ? null
          : asString(meta.model, `${jobName}:model`),
    setup: asStringArray(meta.setup, `${jobName}:setup`),
    gate: asGate(meta.gate ?? {}, `${jobName}:gate`),
    body,
    file,
  };
}

export interface PlannedStep {
  step: number;
  job: string;
  description: string;
  mode: JobMode;
  harness: ResolvedHarness;
  setup: string[];
  gate: ResolvedGate;
  definitionSource: string;
  body: string;
}

function resolveGate(manifest: JobManifest, override: JobOverride | undefined): ResolvedGate {
  const gate = override?.gate
    ? {
        commands: override.gate.commands ?? manifest.gate.commands ?? [],
        require_changes:
          override.gate.require_changes ?? manifest.gate.require_changes ?? false,
        require_findings:
          override.gate.require_findings ?? manifest.gate.require_findings ?? false,
      }
    : {
        commands: manifest.gate.commands ?? [],
        require_changes: manifest.gate.require_changes ?? false,
        require_findings: manifest.gate.require_findings ?? false,
      };
  return gate;
}

function resolveHarness(config: QaConfig, manifest: JobManifest, override: JobOverride | undefined): ResolvedHarness {
  const name = override?.harness ?? manifest.harness ?? config.defaults.harness;
  const harness = config.harnesses[name];
  assert(harness !== undefined, `Job "${manifest.name}" uses unknown harness "${name}"`);
  assert(
    harness.launch !== undefined && harness.launch.length > 0,
    `Harness "${name}" has no launch command`,
  );
  const model =
    override?.model !== undefined
      ? override.model
      : manifest.model !== undefined
        ? manifest.model
        : (harness.model ?? null);
  return {
    name,
    model,
    launch: [...harness.launch],
    timeout_minutes: harness.timeout_minutes ?? config.defaults.timeout_minutes,
  };
}

function validatePlannedStep(step: PlannedStep): void {
  assert(step.mode === "audit" || step.mode === "fix", `${step.job}: invalid mode`);
  assert(
    step.gate.commands.length > 0 || step.gate.require_changes || step.gate.require_findings,
    `${step.job}: ready jobs need at least one exit gate (commands, require_changes, or require_findings)`,
  );
  for (const command of step.gate.commands) {
    assert(command.trim().length > 0, `${step.job}: empty gate command`);
  }
  const launch = step.harness.launch.join(" ");
  assert(
    launch.includes("{prompt}") || launch.includes("{prompt_file}"),
    `${step.job}: harness "${step.harness.name}" launch needs {prompt} or {prompt_file}`,
  );
  if (launch.includes("{model}")) {
    assert(
      step.harness.model !== null && step.harness.model.length > 0,
      `${step.job}: harness "${step.harness.name}" needs a model (job, harness, or override)`,
    );
  }
}

export function parseJobOrder(spec: string, config: QaConfig): number[] {
  const chunks = spec
    .split(/[,\s]+/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0);
  assert(chunks.length > 0, "No job indices given. Example: qa run --jobs \"2,1,4\"");
  const indices: number[] = [];
  for (const chunk of chunks) {
    assert(/^\d+$/.test(chunk), `Job index "${chunk}" is not a number`);
    const index = Number(chunk);
    assert(
      index >= 1 && index <= config.registry.length,
      `Job index ${index} is outside 1..${config.registry.length}`,
    );
    assert(!indices.includes(index), `Job index ${index} is repeated; v1 allows each job once per run`);
    indices.push(index);
  }
  return indices;
}

export function resolvePlan(config: QaConfig, indices: number[]): PlannedStep[] {
  return indices.map((index, position) => {
    const name = config.registry[index - 1];
    assert(name !== undefined, `Job index ${index} has no registry entry`);
    const manifest = loadManifest(name);
    assert(
      manifest.status === "ready",
      `Job "${name}" is draft. Fill its JOB.md, set status: ready, then run again.`,
    );
    assert(manifest.body.length > 50, `Job "${name}" has no usable prompt body in JOB.md`);
    const override = config.overrides[name];
    const setup = [
      ...config.defaults.setup,
      ...manifest.setup,
      ...(override?.setup ?? []),
    ].filter((command, i, all) => all.indexOf(command) === i);
    const step: PlannedStep = {
      step: position + 1,
      job: name,
      description: manifest.description,
      mode: manifest.mode,
      harness: resolveHarness(config, manifest, override),
      setup,
      gate: resolveGate(manifest, override),
      definitionSource: manifest.file,
      body: manifest.body,
    };
    validatePlannedStep(step);
    return step;
  });
}

export function registrySummary(config: QaConfig): Array<{
  index: number;
  name: string;
  mode: JobMode | null;
  status: JobReadiness | null;
  description: string;
  error?: string;
}> {
  return config.registry.map((name, i) => {
    try {
      const manifest = loadManifest(name);
      return {
        index: i + 1,
        name,
        mode: manifest.mode,
        status: manifest.status,
        description: manifest.description,
      };
    } catch (error) {
      return {
        index: i + 1,
        name,
        mode: null,
        status: null,
        description: "",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });
}
