// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 953 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { createHash, timingSafeEqual } from "node:crypto";
import { AppError } from "../../common/errors/app-error";

export const ACF_RUNBOOK_PACK_SCHEMA = "acf-runbook-pack/1" as const;

export const RUNBOOK_PACK_CATEGORIES = [
  "sre",
  "release",
  "database",
  "security",
  "platform",
  "custom",
] as const;
export type RunbookPackCategory = (typeof RUNBOOK_PACK_CATEGORIES)[number];

export const RUNBOOK_PACK_SOURCES = ["builtin", "custom"] as const;
export type RunbookPackSource = (typeof RUNBOOK_PACK_SOURCES)[number];

export const RUNBOOK_PACK_INSTALL_STATUSES = [
  "installed",
  "rolled_back",
  "failed",
] as const;
export type RunbookPackInstallStatus =
  (typeof RUNBOOK_PACK_INSTALL_STATUSES)[number];

export const RUNBOOK_PACK_COLLISION_STRATEGIES = [
  "fail",
  "suffix",
  "skip",
] as const;
export type RunbookPackCollisionStrategy =
  (typeof RUNBOOK_PACK_COLLISION_STRATEGIES)[number];

export const RUNBOOK_PACK_PERMISSION_PROFILES = [
  "read_only",
  "supervised",
  "guarded_write",
] as const;
export type RunbookPackPermissionProfile =
  (typeof RUNBOOK_PACK_PERMISSION_PROFILES)[number];

export const RUNBOOK_PACK_TRIGGER_KINDS = [
  "webhook_inbound",
  "cron_schedule",
  "approval_gate",
] as const;
export type RunbookPackTriggerKind =
  (typeof RUNBOOK_PACK_TRIGGER_KINDS)[number];

export const RUNBOOK_PACK_PARAM_TYPES = [
  "string",
  "number",
  "boolean",
] as const;
export type RunbookPackParamType = (typeof RUNBOOK_PACK_PARAM_TYPES)[number];

export type RunbookPackRiskLevel = "low" | "medium" | "high";

export interface RunbookPackDeclaredSurface {
  tools: string[];
  egressHosts: string[];
  envKeys: string[];
  dangerousFlags: string[];
}

export interface RunbookPackParameterSpec {
  key: string;
  label: string;
  description: string;
  type: RunbookPackParamType;
  required: boolean;
  defaultValue?: string | number | boolean;
  example?: string;
}

export interface RunbookPackRoleSpec {
  roleKey: string;
  title: string;
  department: string;
  grade: "L1" | "L2" | "L3";
  summary: string;
  personaPrompt: string;
  requiredCapabilities: string[];
  approvalGateRequired: boolean;
  defaultPermissionProfile: RunbookPackPermissionProfile;
}

export interface RunbookPackTriggerTemplate {
  key: string;
  name: string;
  kind: RunbookPackTriggerKind;
  /** Safe-by-default invariant: trigger templates ALWAYS start disabled. */
  initialEnabled: false;
  source?: string;
  cronExpression?: string;
  timezone?: string;
  filterSummary: string;
  configTemplate: Record<string, unknown>;
}

export interface RunbookPackSopTemplate {
  slug: string;
  title: string;
  summary: string;
  /** Safe-by-default invariant: SOP templates ALWAYS install as draft. */
  initialStatus: "draft";
  frontMatter: Record<string, unknown>;
  bodyMarkdown: string;
}

export interface RunbookPackManifest {
  schema: typeof ACF_RUNBOOK_PACK_SCHEMA;
  slug: string;
  version: string;
  name: string;
  category: RunbookPackCategory;
  description: string;
  tags: string[];
  requiredCapabilities: string[];
  declaredSurface: RunbookPackDeclaredSurface;
  parameters: RunbookPackParameterSpec[];
  roleSpecs: RunbookPackRoleSpec[];
  triggerTemplates: RunbookPackTriggerTemplate[];
  sopTemplates: RunbookPackSopTemplate[];
}

export interface RunbookPackCreatedSopResource {
  id: string | null;
  slug: string;
  title: string;
  status: "draft";
  action: "created" | "planned" | "skipped";
}

export interface RunbookPackCreatedRoleResource {
  roleKey: string;
  title: string;
  status: "draft";
  approvalGateRequired: boolean;
  defaultPermissionProfile: RunbookPackPermissionProfile;
}

export interface RunbookPackCreatedTriggerResource {
  key: string;
  name: string;
  kind: RunbookPackTriggerKind;
  enabled: false;
  status: "disabled";
}

export interface RunbookPackCreatedResources {
  sopPersistenceMode: "persisted" | "plan_only";
  allDraftOrDisabled: true;
  sops: RunbookPackCreatedSopResource[];
  roleSpecs: RunbookPackCreatedRoleResource[];
  triggerTemplates: RunbookPackCreatedTriggerResource[];
  warnings: string[];
}

export interface NormalizedPackManifestResult {
  manifest: RunbookPackManifest;
  manifestSha256: string;
}

export interface SurfaceRiskAssessment {
  riskLevel: RunbookPackRiskLevel;
  surfaceWarnings: string[];
  requiresRiskAck: boolean;
}

const PROTOTYPE_POLLUTION_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const MAX_MANIFEST_WALK_DEPTH = 16;
export const MAX_MANIFEST_BYTES = 256 * 1024;
export const MAX_SOP_TEMPLATES_PER_PACK = 20;
export const MAX_PARAM_STRING_LENGTH = 256;
export const MAX_RENDERED_SOP_TITLE_LENGTH = 255;
export const MAX_ROLE_SPECS_PER_PACK = 10;
export const MAX_TRIGGER_TEMPLATES_PER_PACK = 20;
export const MAX_PARAMETERS_PER_PACK = 30;

const PACK_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,118}[a-z0-9]$/;
const SOP_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/;
const PARAM_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;
const ROLE_OR_TRIGGER_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const TEMPLATE_TOKEN_RE = /\{\{\s*([a-zA-Z][a-zA-Z0-9_]{0,63})\s*\}\}/g;

const SHELL_EXEC_TOOL_TOKENS: ReadonlySet<string> = new Set([
  "shell",
  "bash",
  "sh",
  "zsh",
  "powershell",
  "cmd",
  "exec",
  "spawn",
  "terminal",
  "sudo",
  "rm",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively inspect arbitrary JSON payloads and reject any prototype
 * pollution keys (`__proto__`, `constructor`, `prototype`) as well as
 * excessive nesting depth.
 */
export function assertNoPrototypeKeys(
  value: unknown,
  path = "manifest",
  depth = 0,
): void {
  if (depth > MAX_MANIFEST_WALK_DEPTH) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${path} exceeds maximum nesting depth (${MAX_MANIFEST_WALK_DEPTH}).`,
    });
  }
  if (value === null || typeof value !== "object") {
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoPrototypeKeys(value[i], `${path}[${i}]`, depth + 1);
    }
    return;
  }
  const ownKeys = Object.getOwnPropertyNames(value);
  for (const key of ownKeys) {
    if (PROTOTYPE_POLLUTION_KEYS.has(key)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${path} contains forbidden prototype key "${key}".`,
      });
    }
    const child = (value as Record<string, unknown>)[key];
    assertNoPrototypeKeys(child, `${path}.${key}`, depth + 1);
  }
}

/**
 * Canonical deterministic JSON serialization with lexicographically sorted keys.
 * Matches `stableStringify` semantics across AutoCodeFlow manifest/SOP hashing.
 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(",")}}`;
}

/** Compute deterministic lowercase hex SHA-256 over a canonical pack manifest. */
export function computePackManifestSha256(
  manifest: RunbookPackManifest,
): string {
  return createHash("sha256").update(stableStringify(manifest)).digest("hex");
}

/** Constant-time SHA-256 digest comparison (case-insensitive hex). */
export function verifyPackManifestDigest(
  manifest: RunbookPackManifest,
  expectedSha256: string,
): boolean {
  if (
    typeof expectedSha256 !== "string" ||
    !SHA256_HEX_RE.test(expectedSha256.trim())
  ) {
    return false;
  }
  const computed = computePackManifestSha256(manifest);
  const a = Buffer.from(computed, "hex");
  const b = Buffer.from(expectedSha256.trim().toLowerCase(), "hex");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function requireNonEmptyString(
  value: unknown,
  field: string,
  maxLength: number,
): string {
  if (typeof value !== "string") {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${field} must be a non-empty string.`,
    });
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${field} must be 1..${maxLength} characters.`,
    });
  }
  return trimmed;
}

function normalizeStringArray(
  value: unknown,
  field: string,
  options: {
    maxItems: number;
    maxLen: number;
    sort?: boolean;
    lowercase?: boolean;
  },
): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${field} must be an array of strings.`,
    });
  }
  if (value.length > options.maxItems) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${field} cannot exceed ${options.maxItems} items.`,
    });
  }
  const deduped = new Set<string>();
  for (let i = 0; i < value.length; i += 1) {
    const raw = requireNonEmptyString(
      value[i],
      `${field}[${i}]`,
      options.maxLen,
    );
    deduped.add(options.lowercase ? raw.toLowerCase() : raw);
  }
  const result = Array.from(deduped);
  if (options.sort) {
    result.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }
  return result;
}

function cloneSafeRecord(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${field} must be a plain object.`,
    });
  }
  assertNoPrototypeKeys(value, field);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (PROTOTYPE_POLLUTION_KEYS.has(k)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} contains forbidden prototype key "${k}".`,
      });
    }
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

function normalizeDeclaredSurface(raw: unknown): RunbookPackDeclaredSurface {
  if (raw === undefined) {
    return { tools: [], egressHosts: [], envKeys: [], dangerousFlags: [] };
  }
  if (!isPlainObject(raw)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "manifest.declaredSurface must be an object.",
    });
  }
  const allowedKeys = new Set([
    "tools",
    "egressHosts",
    "envKeys",
    "dangerousFlags",
  ]);
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `manifest.declaredSurface contains unknown key "${key}".`,
      });
    }
  }
  return {
    tools: normalizeStringArray(raw.tools, "manifest.declaredSurface.tools", {
      maxItems: 64,
      maxLen: 120,
      sort: true,
    }),
    egressHosts: normalizeStringArray(
      raw.egressHosts,
      "manifest.declaredSurface.egressHosts",
      { maxItems: 64, maxLen: 253, sort: true, lowercase: true },
    ),
    envKeys: normalizeStringArray(
      raw.envKeys,
      "manifest.declaredSurface.envKeys",
      { maxItems: 64, maxLen: 120, sort: true },
    ),
    dangerousFlags: normalizeStringArray(
      raw.dangerousFlags,
      "manifest.declaredSurface.dangerousFlags",
      { maxItems: 32, maxLen: 80, sort: true },
    ),
  };
}

function normalizeParameters(raw: unknown): RunbookPackParameterSpec[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "manifest.parameters must be an array.",
    });
  }
  if (raw.length > MAX_PARAMETERS_PER_PACK) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `manifest.parameters cannot exceed ${MAX_PARAMETERS_PER_PACK} items.`,
    });
  }
  const seen = new Set<string>();
  return raw.map((item, idx) => {
    if (!isPlainObject(item)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `manifest.parameters[${idx}] must be an object.`,
      });
    }
    const key = requireNonEmptyString(
      item.key,
      `manifest.parameters[${idx}].key`,
      64,
    );
    if (!PARAM_KEY_RE.test(key)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `manifest.parameters[${idx}].key "${key}" must match ${PARAM_KEY_RE.source}.`,
      });
    }
    if (seen.has(key)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `manifest.parameters contains duplicate key "${key}".`,
      });
    }
    seen.add(key);

    const label = requireNonEmptyString(
      item.label,
      `manifest.parameters[${idx}].label`,
      120,
    );
    const description =
      item.description === undefined
        ? ""
        : typeof item.description === "string"
          ? item.description.trim().slice(0, 500)
          : (() => {
              throw new AppError("STATUS_BAD_REQUEST", {
                detail: `manifest.parameters[${idx}].description must be a string.`,
              });
            })();
    const type = item.type as RunbookPackParamType;
    if (!RUNBOOK_PACK_PARAM_TYPES.includes(type)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `manifest.parameters[${idx}].type must be one of ${RUNBOOK_PACK_PARAM_TYPES.join(", ")}.`,
      });
    }
    const required = Boolean(item.required ?? false);
    const spec: RunbookPackParameterSpec = {
      key,
      label,
      description,
      type,
      required,
    };
    if (item.defaultValue !== undefined) {
      if (type === "string" && typeof item.defaultValue !== "string") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `manifest.parameters[${idx}].defaultValue must be a string.`,
        });
      }
      if (
        type === "number" &&
        (typeof item.defaultValue !== "number" ||
          !Number.isFinite(item.defaultValue))
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `manifest.parameters[${idx}].defaultValue must be a finite number.`,
        });
      }
      if (type === "boolean" && typeof item.defaultValue !== "boolean") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `manifest.parameters[${idx}].defaultValue must be a boolean.`,
        });
      }
      spec.defaultValue = item.defaultValue as string | number | boolean;
    }
    if (item.example !== undefined) {
      spec.example = requireNonEmptyString(
        item.example,
        `manifest.parameters[${idx}].example`,
        200,
      );
    }
    return spec;
  });
}

function normalizeRoleSpecs(raw: unknown): RunbookPackRoleSpec[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "manifest.roleSpecs must be an array.",
    });
  }
  if (raw.length > MAX_ROLE_SPECS_PER_PACK) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `manifest.roleSpecs cannot exceed ${MAX_ROLE_SPECS_PER_PACK} items.`,
    });
  }
  const seen = new Set<string>();
  return raw.map((item, idx) => {
    if (!isPlainObject(item)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `manifest.roleSpecs[${idx}] must be an object.`,
      });
    }
    const roleKey = requireNonEmptyString(
      item.roleKey,
      `manifest.roleSpecs[${idx}].roleKey`,
      64,
    ).toLowerCase();
    if (!ROLE_OR_TRIGGER_KEY_RE.test(roleKey)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `manifest.roleSpecs[${idx}].roleKey "${roleKey}" is invalid.`,
      });
    }
    if (seen.has(roleKey)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `manifest.roleSpecs contains duplicate roleKey "${roleKey}".`,
      });
    }
    seen.add(roleKey);

    const title = requireNonEmptyString(
      item.title,
      `manifest.roleSpecs[${idx}].title`,
      160,
    );
    const department =
      item.department === undefined
        ? "Operations"
        : requireNonEmptyString(
            item.department,
            `manifest.roleSpecs[${idx}].department`,
            80,
          );
    const grade = (item.grade ?? "L2") as "L1" | "L2" | "L3";
    if (!["L1", "L2", "L3"].includes(grade)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `manifest.roleSpecs[${idx}].grade must be L1, L2, or L3.`,
      });
    }
    const summary = requireNonEmptyString(
      item.summary,
      `manifest.roleSpecs[${idx}].summary`,
      600,
    );
    const personaPrompt = requireNonEmptyString(
      item.personaPrompt,
      `manifest.roleSpecs[${idx}].personaPrompt`,
      4000,
    );
    const defaultPermissionProfile = (item.defaultPermissionProfile ??
      "read_only") as RunbookPackPermissionProfile;
    if (!RUNBOOK_PACK_PERMISSION_PROFILES.includes(defaultPermissionProfile)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `manifest.roleSpecs[${idx}].defaultPermissionProfile must be one of ${RUNBOOK_PACK_PERMISSION_PROFILES.join(", ")}.`,
      });
    }
    return {
      roleKey,
      title,
      department,
      grade,
      summary,
      personaPrompt,
      requiredCapabilities: normalizeStringArray(
        item.requiredCapabilities,
        `manifest.roleSpecs[${idx}].requiredCapabilities`,
        { maxItems: 32, maxLen: 128, sort: true },
      ),
      approvalGateRequired:
        item.approvalGateRequired === undefined
          ? true
          : Boolean(item.approvalGateRequired),
      defaultPermissionProfile,
    };
  });
}

function normalizeTriggerTemplates(raw: unknown): RunbookPackTriggerTemplate[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "manifest.triggerTemplates must be an array.",
    });
  }
  if (raw.length > MAX_TRIGGER_TEMPLATES_PER_PACK) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `manifest.triggerTemplates cannot exceed ${MAX_TRIGGER_TEMPLATES_PER_PACK} items.`,
    });
  }
  const seen = new Set<string>();
  return raw.map((item, idx) => {
    if (!isPlainObject(item)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `manifest.triggerTemplates[${idx}] must be an object.`,
      });
    }
    const key = requireNonEmptyString(
      item.key,
      `manifest.triggerTemplates[${idx}].key`,
      64,
    ).toLowerCase();
    if (!ROLE_OR_TRIGGER_KEY_RE.test(key)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `manifest.triggerTemplates[${idx}].key "${key}" is invalid.`,
      });
    }
    if (seen.has(key)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `manifest.triggerTemplates contains duplicate key "${key}".`,
      });
    }
    seen.add(key);

    if (item.initialEnabled !== undefined && item.initialEnabled !== false) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `manifest.triggerTemplates[${idx}].initialEnabled must be false (triggers cannot auto-enable on install).`,
      });
    }

    const name = requireNonEmptyString(
      item.name,
      `manifest.triggerTemplates[${idx}].name`,
      160,
    );
    const kind = item.kind as RunbookPackTriggerKind;
    if (!RUNBOOK_PACK_TRIGGER_KINDS.includes(kind)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `manifest.triggerTemplates[${idx}].kind must be one of ${RUNBOOK_PACK_TRIGGER_KINDS.join(", ")}.`,
      });
    }
    const filterSummary = requireNonEmptyString(
      item.filterSummary,
      `manifest.triggerTemplates[${idx}].filterSummary`,
      400,
    );
    const configTemplate =
      item.configTemplate === undefined
        ? {}
        : cloneSafeRecord(
            item.configTemplate,
            `manifest.triggerTemplates[${idx}].configTemplate`,
          );

    const template: RunbookPackTriggerTemplate = {
      key,
      name,
      kind,
      initialEnabled: false,
      filterSummary,
      configTemplate,
    };
    if (item.source !== undefined) {
      template.source = requireNonEmptyString(
        item.source,
        `manifest.triggerTemplates[${idx}].source`,
        80,
      );
    }
    if (item.cronExpression !== undefined) {
      template.cronExpression = requireNonEmptyString(
        item.cronExpression,
        `manifest.triggerTemplates[${idx}].cronExpression`,
        80,
      );
    }
    if (item.timezone !== undefined) {
      template.timezone = requireNonEmptyString(
        item.timezone,
        `manifest.triggerTemplates[${idx}].timezone`,
        64,
      );
    }
    return template;
  });
}

function normalizeSopTemplates(raw: unknown): RunbookPackSopTemplate[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "manifest.sopTemplates must be a non-empty array.",
    });
  }
  if (raw.length > MAX_SOP_TEMPLATES_PER_PACK) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `manifest.sopTemplates cannot exceed ${MAX_SOP_TEMPLATES_PER_PACK} items.`,
    });
  }
  const seen = new Set<string>();
  return raw.map((item, idx) => {
    if (!isPlainObject(item)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `manifest.sopTemplates[${idx}] must be an object.`,
      });
    }
    const slug = requireNonEmptyString(
      item.slug,
      `manifest.sopTemplates[${idx}].slug`,
      128,
    ).toLowerCase();
    if (!SOP_SLUG_RE.test(slug)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `manifest.sopTemplates[${idx}].slug "${slug}" must match ${SOP_SLUG_RE.source}.`,
      });
    }
    if (seen.has(slug)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `manifest.sopTemplates contains duplicate slug "${slug}".`,
      });
    }
    seen.add(slug);

    if (item.initialStatus !== undefined && item.initialStatus !== "draft") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `manifest.sopTemplates[${idx}].initialStatus must be "draft" (SOPs cannot auto-publish on install).`,
      });
    }

    const title = requireNonEmptyString(
      item.title,
      `manifest.sopTemplates[${idx}].title`,
      255,
    );
    const summary =
      item.summary === undefined
        ? title
        : requireNonEmptyString(
            item.summary,
            `manifest.sopTemplates[${idx}].summary`,
            500,
          );
    const frontMatter =
      item.frontMatter === undefined
        ? {}
        : cloneSafeRecord(
            item.frontMatter,
            `manifest.sopTemplates[${idx}].frontMatter`,
          );
    const bodyMarkdown = requireNonEmptyString(
      item.bodyMarkdown,
      `manifest.sopTemplates[${idx}].bodyMarkdown`,
      32_000,
    );

    return {
      slug,
      title,
      summary,
      initialStatus: "draft",
      frontMatter,
      bodyMarkdown,
    };
  });
}

/**
 * Validate, sanitize, canonicalize, and hash a raw `acf-runbook-pack/1` manifest.
 */
export function normalizeAndValidatePackManifest(
  raw: unknown,
): NormalizedPackManifestResult {
  if (!isPlainObject(raw)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "manifest must be a plain JSON object.",
    });
  }
  assertNoPrototypeKeys(raw, "manifest");

  const rawBytes = Buffer.byteLength(JSON.stringify(raw), "utf8");
  if (rawBytes > MAX_MANIFEST_BYTES) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `manifest size (${rawBytes} bytes) exceeds limit (${MAX_MANIFEST_BYTES} bytes).`,
    });
  }

  if (raw.schema !== ACF_RUNBOOK_PACK_SCHEMA) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `manifest.schema must be "${ACF_RUNBOOK_PACK_SCHEMA}".`,
    });
  }

  const slug = requireNonEmptyString(
    raw.slug,
    "manifest.slug",
    120,
  ).toLowerCase();
  if (!PACK_SLUG_RE.test(slug)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `manifest.slug "${slug}" must be 3..120 lowercase alphanumeric/hyphen characters.`,
    });
  }

  const version = requireNonEmptyString(raw.version, "manifest.version", 40);
  if (!SEMVER_RE.test(version)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `manifest.version "${version}" must follow semver (e.g. 1.0.0).`,
    });
  }

  const name = requireNonEmptyString(raw.name, "manifest.name", 180);

  const category = requireNonEmptyString(
    raw.category,
    "manifest.category",
    40,
  ).toLowerCase() as RunbookPackCategory;
  if (!RUNBOOK_PACK_CATEGORIES.includes(category)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `manifest.category must be one of: ${RUNBOOK_PACK_CATEGORIES.join(", ")}.`,
    });
  }

  const description =
    raw.description === undefined
      ? ""
      : typeof raw.description === "string"
        ? raw.description.trim().slice(0, 2000)
        : (() => {
            throw new AppError("STATUS_BAD_REQUEST", {
              detail: "manifest.description must be a string.",
            });
          })();

  const manifest: RunbookPackManifest = {
    schema: ACF_RUNBOOK_PACK_SCHEMA,
    slug,
    version,
    name,
    category,
    description,
    tags: normalizeStringArray(raw.tags, "manifest.tags", {
      maxItems: 20,
      maxLen: 48,
      sort: true,
      lowercase: true,
    }),
    requiredCapabilities: normalizeStringArray(
      raw.requiredCapabilities,
      "manifest.requiredCapabilities",
      { maxItems: 32, maxLen: 128, sort: true },
    ),
    declaredSurface: normalizeDeclaredSurface(raw.declaredSurface),
    parameters: normalizeParameters(raw.parameters),
    roleSpecs: normalizeRoleSpecs(raw.roleSpecs),
    triggerTemplates: normalizeTriggerTemplates(raw.triggerTemplates),
    sopTemplates: normalizeSopTemplates(raw.sopTemplates),
  };

  return {
    manifest,
    manifestSha256: computePackManifestSha256(manifest),
  };
}

function isShellOrExecTool(toolName: string): boolean {
  const tokens = toolName
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 0);
  return tokens.some((tok) => SHELL_EXEC_TOOL_TOKENS.has(tok));
}

function isWildcardHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  return h === "*" || h.startsWith("*.") || h.includes("*");
}

/**
 * Analyze declared capability surface for dangerous flags, wildcard egress/env,
 * or shell/exec tools.
 */
export function assessSurfaceRisk(
  surface: RunbookPackDeclaredSurface,
): SurfaceRiskAssessment {
  const warnings: string[] = [];
  let high = false;
  let medium = false;

  if (surface.dangerousFlags.length > 0) {
    high = true;
    warnings.push(
      `Pack declares dangerousFlags: ${surface.dangerousFlags.join(", ")}.`,
    );
  }

  const wildcardEgress = surface.egressHosts.filter(isWildcardHost);
  if (wildcardEgress.length > 0) {
    high = true;
    warnings.push(
      `Pack declares wildcard egress hosts: ${wildcardEgress.join(", ")}.`,
    );
  }

  const wildcardEnv = surface.envKeys.filter((k) => k.includes("*"));
  if (wildcardEnv.length > 0) {
    high = true;
    warnings.push(
      `Pack declares wildcard env keys: ${wildcardEnv.join(", ")}.`,
    );
  }

  const shellTools = surface.tools.filter(isShellOrExecTool);
  if (shellTools.length > 0) {
    medium = true;
    warnings.push(
      `Pack references shell/exec-class tools: ${shellTools.join(", ")}.`,
    );
  }

  const riskLevel: RunbookPackRiskLevel = high
    ? "high"
    : medium
      ? "medium"
      : "low";

  return {
    riskLevel,
    surfaceWarnings: warnings,
    requiresRiskAck: high || surface.dangerousFlags.length > 0,
  };
}

/**
 * Sanitize optional `slugPrefix` (used to namespace installed SOP slugs) and
 * compose a valid target SOP slug within 128 chars.
 */
export function normalizeSlugPrefix(raw?: string | null): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length === 0) return null;
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(trimmed)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail:
        "slugPrefix must be 1..40 lowercase alphanumeric/hyphen characters starting with a letter or digit.",
    });
  }
  return trimmed.replace(/-+$/, "");
}

export function buildTargetSopSlug(
  templateSlug: string,
  slugPrefix: string | null,
  suffix?: string,
): string {
  const base = slugPrefix ? `${slugPrefix}-${templateSlug}` : templateSlug;
  const suffixPart = suffix ? `-${suffix}` : "";
  const maxBaseLen = 128 - suffixPart.length;
  const truncated = base.slice(0, Math.max(1, maxBaseLen)).replace(/-+$/, "");
  return `${truncated}${suffixPart}`;
}

/**
 * Resolve parameter map using defaults from `manifest.parameters` plus caller
 * overrides, rejecting invalid parameter types or prototype keys.
 */
export function resolvePackParameters(
  specs: RunbookPackParameterSpec[],
  provided?: Record<string, string | number | boolean> | null,
): {
  resolved: Record<string, string | number | boolean>;
  missingRequiredParams: string[];
} {
  if (provided !== undefined && provided !== null) {
    if (!isPlainObject(provided)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "params must be a plain key-value object.",
      });
    }
    assertNoPrototypeKeys(provided, "params");
  }

  const resolved: Record<string, string | number | boolean> = {};
  const missingRequiredParams: string[] = [];

  for (const spec of specs) {
    const hasProvided =
      provided !== undefined &&
      provided !== null &&
      Object.prototype.hasOwnProperty.call(provided, spec.key) &&
      provided[spec.key] !== undefined &&
      provided[spec.key] !== null &&
      provided[spec.key] !== "";

    if (hasProvided) {
      const val = provided[spec.key];
      if (spec.type === "string") {
        if (typeof val !== "string") {
          throw new AppError("STATUS_BAD_REQUEST", {
            detail: `params.${spec.key} must be a string.`,
          });
        }
        if (val.length > MAX_PARAM_STRING_LENGTH) {
          throw new AppError("STATUS_BAD_REQUEST", {
            detail: `params.${spec.key} must be at most ${MAX_PARAM_STRING_LENGTH} characters.`,
          });
        }
      }
      if (
        spec.type === "number" &&
        (typeof val !== "number" || !Number.isFinite(val))
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `params.${spec.key} must be a finite number.`,
        });
      }
      if (spec.type === "boolean" && typeof val !== "boolean") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `params.${spec.key} must be a boolean.`,
        });
      }
      resolved[spec.key] = val;
    } else if (spec.defaultValue !== undefined) {
      resolved[spec.key] = spec.defaultValue;
    } else if (spec.required) {
      missingRequiredParams.push(spec.key);
    }
  }

  return { resolved, missingRequiredParams };
}

/** Single-pass safe `{{key}}` template interpolation (no eval, no recursion). */
export function renderTemplateString(
  template: string,
  params: Record<string, string | number | boolean>,
): { rendered: string; unresolvedKeys: string[] } {
  const unresolved = new Set<string>();
  const rendered = template.replace(TEMPLATE_TOKEN_RE, (full, key: string) => {
    if (Object.prototype.hasOwnProperty.call(params, key)) {
      return String(params[key]);
    }
    unresolved.add(key);
    return full;
  });
  return {
    rendered,
    unresolvedKeys: Array.from(unresolved).sort(),
  };
}
