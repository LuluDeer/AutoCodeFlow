// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1126 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { createHash } from "node:crypto";

import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";

/**
 * Pure domain types, built-in enterprise operational pipeline recipes,
 * structural validators, ReDoS-free single-pass template substitution,
 * risk-gate analyzer, and deterministic SOP draft materializer.
 */

export const SOP_RECIPE_CATEGORIES = [
  "sre_incident",
  "release_ops",
  "security_audit",
  "data_pipeline",
  "cost_ops",
  "custom",
] as const;
export type SopRecipeCategory = (typeof SOP_RECIPE_CATEGORIES)[number];

export const SOP_RECIPE_RISK_LEVELS = [
  "low",
  "medium",
  "high",
  "critical",
] as const;
export type SopRecipeRiskLevel = (typeof SOP_RECIPE_RISK_LEVELS)[number];

export const SOP_RECIPE_RISK_RANK: Readonly<
  Record<SopRecipeRiskLevel, number>
> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

export const SOP_RECIPE_PARAM_TYPES = [
  "string",
  "number",
  "boolean",
  "enum",
  "env",
] as const;
export type SopRecipeParamType = (typeof SOP_RECIPE_PARAM_TYPES)[number];

export const SOP_RECIPE_ENV_VALUES = [
  "dev",
  "staging",
  "prod",
  "production",
  "qa",
  "uat",
  "sandbox",
] as const;
export type SopRecipeEnvValue = (typeof SOP_RECIPE_ENV_VALUES)[number];

export const PRODUCTION_ENV_VALUES: ReadonlySet<string> = new Set([
  "prod",
  "production",
]);

export const SOP_RECIPE_STEP_KINDS = [
  "sop_step",
  "kb_query",
  "employee_consult",
  "webhook_notify",
  "approval_gate",
] as const;
export type SopRecipeStepKind = (typeof SOP_RECIPE_STEP_KINDS)[number];

export const SOP_RECIPE_STEP_FAILURE_POLICIES = [
  "abort",
  "continue",
  "escalate",
] as const;
export type SopRecipeStepFailurePolicy =
  (typeof SOP_RECIPE_STEP_FAILURE_POLICIES)[number];

export const SOP_RECIPE_SOURCES = ["builtin", "custom"] as const;
export type SopRecipeSource = (typeof SOP_RECIPE_SOURCES)[number];

// ── Bounds & Regex Constants ────────────────────────────────────────────────

export const MAX_RECIPE_SLUG_LENGTH = 80;
export const MAX_RECIPE_NAME_LENGTH = 160;
export const MAX_RECIPE_DESCRIPTION_LENGTH = 4000;
export const MAX_RECIPE_PARAMS = 32;
export const MAX_RECIPE_STEPS = 24;
export const MAX_RECIPE_PARAM_VALUE_LENGTH = 256;
export const MAX_PARAM_KEY_LENGTH = 64;
export const MAX_PARAM_LABEL_LENGTH = 120;
export const MAX_PARAM_OPTIONS = 50;
export const MAX_PARAM_OPTION_LENGTH = 80;
export const MAX_PARAM_PLACEHOLDER_LENGTH = 160;
export const MAX_PARAM_DESCRIPTION_LENGTH = 300;
export const MAX_STEP_KEY_LENGTH = 64;
export const MAX_STEP_TITLE_LENGTH = 160;
export const MAX_STEP_INSTRUCTION_LENGTH = 2000;
export const MAX_STEP_TARGET_REF_LENGTH = 200;
export const MIN_STEP_DURATION_SEC = 5;
export const MAX_STEP_DURATION_SEC = 86400;
export const DEFAULT_STEP_DURATION_SEC = 60;
export const MAX_RENDERED_TITLE_LENGTH = 255;
export const MAX_SOP_SLUG_LENGTH = 128;

export const RECIPE_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
export const SOP_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;
export const PARAM_KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;
export const STEP_KEY_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const PLACEHOLDER_KEY_RE = /^[a-zA-Z0-9_.-]{1,64}$/;
const CONTROL_CHAR_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

const FORBIDDEN_RECORD_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

// ── Core Domain Interfaces ──────────────────────────────────────────────────

export interface SopRecipeParamSchema {
  key: string;
  label: string;
  type: SopRecipeParamType;
  required: boolean;
  defaultValue?: string | number | boolean | null;
  options?: string[];
  min?: number;
  max?: number;
  maxLength?: number;
  placeholder?: string;
  description?: string;
}

export interface SopRecipeStepSpec {
  stepKey: string;
  order: number;
  kind: SopRecipeStepKind;
  title: string;
  instruction: string;
  targetRef: string | null;
  riskLevel: SopRecipeRiskLevel;
  requiresApproval: boolean;
  estimatedDurationSec: number;
  onFailure: SopRecipeStepFailurePolicy;
  dependsOn: string[];
}

export interface SopRecipeDefinition {
  id: string;
  slug: string;
  name: string;
  category: SopRecipeCategory;
  description: string;
  version: number;
  projectId: string | null;
  paramsSchema: SopRecipeParamSchema[];
  steps: SopRecipeStepSpec[];
  defaultRiskLevel: SopRecipeRiskLevel;
  isBuiltin: boolean;
  usageCount: number;
  createdBy: number | null;
  createdAt: Date | string | null;
  updatedAt: Date | string | null;
}

export interface SopRecipeValidationIssue {
  code: string;
  paramKey?: string;
  stepKey?: string;
  message: string;
}

export interface SopRecipeRenderedStep extends SopRecipeStepSpec {
  referencedParams: string[];
}

export interface SopRecipeStepGraphNode {
  stepKey: string;
  order: number;
  kind: SopRecipeStepKind;
  title: string;
  riskLevel: SopRecipeRiskLevel;
  requiresApproval: boolean;
  estimatedDurationSec: number;
}

export interface SopRecipeStepGraphEdge {
  from: string;
  to: string;
}

export interface SopRecipeStepGraph {
  nodes: SopRecipeStepGraphNode[];
  edges: SopRecipeStepGraphEdge[];
}

export interface SopRecipeDraftPayload {
  slug: string;
  title: string;
  frontMatterYaml: string;
  bodyMarkdown: string;
}

export interface RenderAndValidateRecipeOptions {
  titleOverride?: string | null;
  slugPrefix?: string | null;
  slugOverride?: string | null;
}

export interface RenderAndValidateRecipeResult {
  valid: boolean;
  effectiveRiskLevel: SopRecipeRiskLevel;
  requiresApprovalGate: boolean;
  hasExplicitApprovalGate: boolean;
  approvalGateMissing: boolean;
  highRiskStepKeys: string[];
  resolvedParams: Record<string, string | number | boolean>;
  errors: SopRecipeValidationIssue[];
  warnings: SopRecipeValidationIssue[];
  renderedTitle: string;
  suggestedSlug: string;
  renderedSteps: SopRecipeRenderedStep[];
  stepGraph: SopRecipeStepGraph;
  estimatedDurationSec: number;
  payloadSha256: string;
  draftPayload: SopRecipeDraftPayload;
}

export class RecipeValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecipeValidationError";
  }
}

// ── Text & Risk Helpers ─────────────────────────────────────────────────────

export function scrubSingleLine(raw: string, maxLength: number): string {
  const collapsed = raw.replace(/\r?\n+/g, " ").trim();
  const scrubbed = sanitizeSecrets(collapsed, { maxLength });
  return scrubbed.trim();
}

export function scrubMultiLine(raw: string, maxLength: number): string {
  const normalized = raw.replace(/\r\n/g, "\n").trim();
  return sanitizeSecrets(normalized, { maxLength });
}

export function maxRiskLevel(
  a: SopRecipeRiskLevel,
  b: SopRecipeRiskLevel,
): SopRecipeRiskLevel {
  return SOP_RECIPE_RISK_RANK[a] >= SOP_RECIPE_RISK_RANK[b] ? a : b;
}

export function isRiskLevel(value: unknown): value is SopRecipeRiskLevel {
  return (
    typeof value === "string" &&
    (SOP_RECIPE_RISK_LEVELS as readonly string[]).includes(value)
  );
}

export function isRecipeCategory(value: unknown): value is SopRecipeCategory {
  return (
    typeof value === "string" &&
    (SOP_RECIPE_CATEGORIES as readonly string[]).includes(value)
  );
}

export function isParamType(value: unknown): value is SopRecipeParamType {
  return (
    typeof value === "string" &&
    (SOP_RECIPE_PARAM_TYPES as readonly string[]).includes(value)
  );
}

export function isStepKind(value: unknown): value is SopRecipeStepKind {
  return (
    typeof value === "string" &&
    (SOP_RECIPE_STEP_KINDS as readonly string[]).includes(value)
  );
}

export function isStepFailurePolicy(
  value: unknown,
): value is SopRecipeStepFailurePolicy {
  return (
    typeof value === "string" &&
    (SOP_RECIPE_STEP_FAILURE_POLICIES as readonly string[]).includes(value)
  );
}

// ── ReDoS-Free Single-Pass Template Substitution ────────────────────────────

export interface SinglePassSubstitutionResult {
  rendered: string;
  referencedKeys: string[];
  unresolvedKeys: string[];
}

/**
 * O(n) linear single-pass `{{param}}` template substitution.
 *
 * Security invariants:
 *  - Zero backtracking regexes (immune to ReDoS on pathological inputs such as
 *    millions of unclosed `{{` tokens);
 *  - Strictly single-pass: substituted values are never re-scanned, preventing
 *    second-order template injection (e.g. param A evaluating to `{{paramB}}`);
 *  - Uses `Object.prototype.hasOwnProperty` + blocks prototype keys.
 */
export function substituteTemplateSinglePass(
  template: string,
  values: Readonly<Record<string, string>>,
): SinglePassSubstitutionResult {
  if (!template) {
    return { rendered: "", referencedKeys: [], unresolvedKeys: [] };
  }

  const out: string[] = [];
  const referenced = new Set<string>();
  const unresolved = new Set<string>();

  let cursor = 0;
  const len = template.length;

  while (cursor < len) {
    const open = template.indexOf("{{", cursor);
    if (open === -1) {
      out.push(template.slice(cursor));
      break;
    }

    if (open > cursor) {
      out.push(template.slice(cursor, open));
    }

    const close = template.indexOf("}}", open + 2);
    if (close === -1) {
      out.push(template.slice(open));
      break;
    }

    const innerRaw = template.slice(open + 2, close);
    const nestedOpen = innerRaw.indexOf("{{");
    if (nestedOpen !== -1) {
      // Emit literal prefix up to the nested `{{` so the inner placeholder can be parsed cleanly.
      out.push(template.slice(open, open + 2 + nestedOpen));
      cursor = open + 2 + nestedOpen;
      continue;
    }

    const key = innerRaw.trim();
    if (
      key.length > 0 &&
      key.length <= MAX_PARAM_KEY_LENGTH &&
      !FORBIDDEN_RECORD_KEYS.has(key) &&
      PLACEHOLDER_KEY_RE.test(key)
    ) {
      referenced.add(key);
      if (Object.prototype.hasOwnProperty.call(values, key)) {
        out.push(values[key]);
      } else {
        unresolved.add(key);
        out.push(template.slice(open, close + 2));
      }
      cursor = close + 2;
    } else {
      // Not a valid placeholder token; preserve literally and advance past `}}`.
      out.push(template.slice(open, close + 2));
      cursor = close + 2;
    }
  }

  return {
    rendered: out.join(""),
    referencedKeys: Array.from(referenced),
    unresolvedKeys: Array.from(unresolved),
  };
}

// ── Structural Normalization & Validation (for Create / Update) ─────────────

export function normalizeRecipeSlug(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new RecipeValidationError("slug must be a non-empty string.");
  }
  const normalized = raw.trim().toLowerCase();
  if (!RECIPE_SLUG_RE.test(normalized)) {
    throw new RecipeValidationError(
      `slug must match /^[a-z0-9][a-z0-9-]{0,${MAX_RECIPE_SLUG_LENGTH - 1}}$/ (1..${MAX_RECIPE_SLUG_LENGTH} chars).`,
    );
  }
  return normalized;
}

export function normalizeParamsSchema(raw: unknown): SopRecipeParamSchema[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new RecipeValidationError("paramsSchema must be an array.");
  }
  if (raw.length > MAX_RECIPE_PARAMS) {
    throw new RecipeValidationError(
      `paramsSchema supports at most ${MAX_RECIPE_PARAMS} parameters.`,
    );
  }

  const seenKeys = new Set<string>();
  const normalized: SopRecipeParamSchema[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new RecipeValidationError(
        `paramsSchema[${i}] must be a parameter definition object.`,
      );
    }
    const obj = item as Record<string, unknown>;

    if (typeof obj.key !== "string") {
      throw new RecipeValidationError(
        `paramsSchema[${i}].key must be a string.`,
      );
    }
    const key = obj.key.trim();
    if (FORBIDDEN_RECORD_KEYS.has(key) || !PARAM_KEY_RE.test(key)) {
      throw new RecipeValidationError(
        `paramsSchema[${i}].key "${key}" must match /^[a-z][a-z0-9_]{0,63}$/.`,
      );
    }
    if (seenKeys.has(key)) {
      throw new RecipeValidationError(
        `Duplicate parameter key "${key}" in paramsSchema.`,
      );
    }
    seenKeys.add(key);

    if (typeof obj.label !== "string" || obj.label.trim().length === 0) {
      throw new RecipeValidationError(
        `paramsSchema[${i}].label must be a non-empty string.`,
      );
    }
    const label = scrubSingleLine(obj.label, MAX_PARAM_LABEL_LENGTH);
    if (!label) {
      throw new RecipeValidationError(
        `paramsSchema[${i}].label must be a non-empty string.`,
      );
    }

    if (!isParamType(obj.type)) {
      throw new RecipeValidationError(
        `paramsSchema[${i}].type must be one of: ${SOP_RECIPE_PARAM_TYPES.join(", ")}.`,
      );
    }
    const type = obj.type;
    const required = obj.required === undefined ? true : Boolean(obj.required);

    let options: string[] | undefined;
    if (obj.options !== undefined && obj.options !== null) {
      if (!Array.isArray(obj.options)) {
        throw new RecipeValidationError(
          `paramsSchema[${i}].options must be an array of strings.`,
        );
      }
      if (obj.options.length > MAX_PARAM_OPTIONS) {
        throw new RecipeValidationError(
          `paramsSchema[${i}].options supports at most ${MAX_PARAM_OPTIONS} entries.`,
        );
      }
      const deduped: string[] = [];
      const optionSet = new Set<string>();
      for (const opt of obj.options) {
        if (typeof opt !== "string" || opt.trim().length === 0) {
          throw new RecipeValidationError(
            `paramsSchema[${i}].options entries must be non-empty strings.`,
          );
        }
        const cleaned = scrubSingleLine(
          type === "env" ? opt.toLowerCase() : opt,
          MAX_PARAM_OPTION_LENGTH,
        );
        if (cleaned.length > MAX_RECIPE_PARAM_VALUE_LENGTH) {
          throw new RecipeValidationError(
            `paramsSchema[${i}].options entry exceeds ${MAX_RECIPE_PARAM_VALUE_LENGTH} chars.`,
          );
        }
        if (!optionSet.has(cleaned)) {
          optionSet.add(cleaned);
          deduped.push(cleaned);
        }
      }
      options = deduped;
    }

    if (type === "enum" && (!options || options.length === 0)) {
      throw new RecipeValidationError(
        `paramsSchema[${i}] (${key}) of type "enum" requires a non-empty options array.`,
      );
    }

    let min: number | undefined;
    let max: number | undefined;
    if (obj.min !== undefined && obj.min !== null) {
      if (typeof obj.min !== "number" || !Number.isFinite(obj.min)) {
        throw new RecipeValidationError(
          `paramsSchema[${i}].min must be a finite number.`,
        );
      }
      min = obj.min;
    }
    if (obj.max !== undefined && obj.max !== null) {
      if (typeof obj.max !== "number" || !Number.isFinite(obj.max)) {
        throw new RecipeValidationError(
          `paramsSchema[${i}].max must be a finite number.`,
        );
      }
      max = obj.max;
    }
    if (min !== undefined && max !== undefined && min > max) {
      throw new RecipeValidationError(
        `paramsSchema[${i}].min (${min}) cannot exceed max (${max}).`,
      );
    }

    let maxLength: number | undefined;
    if (obj.maxLength !== undefined && obj.maxLength !== null) {
      if (
        typeof obj.maxLength !== "number" ||
        !Number.isInteger(obj.maxLength) ||
        obj.maxLength < 1 ||
        obj.maxLength > MAX_RECIPE_PARAM_VALUE_LENGTH
      ) {
        throw new RecipeValidationError(
          `paramsSchema[${i}].maxLength must be an integer between 1 and ${MAX_RECIPE_PARAM_VALUE_LENGTH}.`,
        );
      }
      maxLength = obj.maxLength;
    }

    let defaultValue: string | number | boolean | null | undefined;
    if (obj.defaultValue !== undefined && obj.defaultValue !== null) {
      const checked = coerceAndValidateParamValue(
        {
          key,
          label,
          type,
          required: false,
          options,
          min,
          max,
          maxLength,
        },
        obj.defaultValue,
      );
      if ("error" in checked) {
        throw new RecipeValidationError(
          `paramsSchema[${i}].defaultValue is invalid: ${checked.error.message}`,
        );
      }
      defaultValue = checked.value;
    } else if (obj.defaultValue === null) {
      defaultValue = null;
    }

    const entry: SopRecipeParamSchema = {
      key,
      label,
      type,
      required,
    };
    if (defaultValue !== undefined) entry.defaultValue = defaultValue;
    if (options && options.length > 0) entry.options = options;
    if (min !== undefined) entry.min = min;
    if (max !== undefined) entry.max = max;
    if (maxLength !== undefined) entry.maxLength = maxLength;
    if (typeof obj.placeholder === "string" && obj.placeholder.trim()) {
      entry.placeholder = scrubSingleLine(
        obj.placeholder,
        MAX_PARAM_PLACEHOLDER_LENGTH,
      );
    }
    if (typeof obj.description === "string" && obj.description.trim()) {
      entry.description = scrubSingleLine(
        obj.description,
        MAX_PARAM_DESCRIPTION_LENGTH,
      );
    }

    normalized.push(entry);
  }

  return normalized;
}

export function normalizeRecipeSteps(raw: unknown): SopRecipeStepSpec[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new RecipeValidationError(
      "steps must be a non-empty array with at least 1 pipeline step.",
    );
  }
  if (raw.length > MAX_RECIPE_STEPS) {
    throw new RecipeValidationError(
      `steps supports at most ${MAX_RECIPE_STEPS} pipeline steps.`,
    );
  }

  const seenStepKeys = new Set<string>();
  const draftSteps: SopRecipeStepSpec[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new RecipeValidationError(
        `steps[${i}] must be a step specification object.`,
      );
    }
    const obj = item as Record<string, unknown>;

    if (typeof obj.stepKey !== "string") {
      throw new RecipeValidationError(`steps[${i}].stepKey must be a string.`);
    }
    const stepKey = obj.stepKey.trim();
    if (FORBIDDEN_RECORD_KEYS.has(stepKey) || !STEP_KEY_RE.test(stepKey)) {
      throw new RecipeValidationError(
        `steps[${i}].stepKey "${stepKey}" must match /^[a-z][a-z0-9_-]{0,63}$/.`,
      );
    }
    if (seenStepKeys.has(stepKey)) {
      throw new RecipeValidationError(
        `Duplicate stepKey "${stepKey}" in steps.`,
      );
    }
    seenStepKeys.add(stepKey);

    if (!isStepKind(obj.kind)) {
      throw new RecipeValidationError(
        `steps[${i}].kind must be one of: ${SOP_RECIPE_STEP_KINDS.join(", ")}.`,
      );
    }
    const kind = obj.kind;

    if (typeof obj.title !== "string" || obj.title.trim().length === 0) {
      throw new RecipeValidationError(
        `steps[${i}].title must be a non-empty string.`,
      );
    }
    const title = scrubSingleLine(obj.title, MAX_STEP_TITLE_LENGTH);
    if (!title) {
      throw new RecipeValidationError(
        `steps[${i}].title must be a non-empty string.`,
      );
    }

    if (
      typeof obj.instruction !== "string" ||
      obj.instruction.trim().length === 0
    ) {
      throw new RecipeValidationError(
        `steps[${i}].instruction must be a non-empty string.`,
      );
    }
    const instruction = scrubMultiLine(
      obj.instruction,
      MAX_STEP_INSTRUCTION_LENGTH,
    );
    if (!instruction) {
      throw new RecipeValidationError(
        `steps[${i}].instruction must be a non-empty string.`,
      );
    }

    let targetRef: string | null = null;
    if (obj.targetRef !== undefined && obj.targetRef !== null) {
      if (typeof obj.targetRef !== "string") {
        throw new RecipeValidationError(
          `steps[${i}].targetRef must be a string or null.`,
        );
      }
      const trimmedRef = scrubSingleLine(
        obj.targetRef,
        MAX_STEP_TARGET_REF_LENGTH,
      );
      targetRef = trimmedRef.length > 0 ? trimmedRef : null;
    }

    let riskLevel: SopRecipeRiskLevel = "low";
    if (obj.riskLevel !== undefined && obj.riskLevel !== null) {
      if (!isRiskLevel(obj.riskLevel)) {
        throw new RecipeValidationError(
          `steps[${i}].riskLevel must be one of: ${SOP_RECIPE_RISK_LEVELS.join(", ")}.`,
        );
      }
      riskLevel = obj.riskLevel;
    }

    const requiresApproval =
      obj.requiresApproval !== undefined && obj.requiresApproval !== null
        ? Boolean(obj.requiresApproval)
        : kind === "approval_gate";

    let estimatedDurationSec = DEFAULT_STEP_DURATION_SEC;
    if (
      obj.estimatedDurationSec !== undefined &&
      obj.estimatedDurationSec !== null
    ) {
      if (
        typeof obj.estimatedDurationSec !== "number" ||
        !Number.isFinite(obj.estimatedDurationSec) ||
        obj.estimatedDurationSec < MIN_STEP_DURATION_SEC ||
        obj.estimatedDurationSec > MAX_STEP_DURATION_SEC
      ) {
        throw new RecipeValidationError(
          `steps[${i}].estimatedDurationSec must be between ${MIN_STEP_DURATION_SEC} and ${MAX_STEP_DURATION_SEC}.`,
        );
      }
      estimatedDurationSec = Math.round(obj.estimatedDurationSec);
    }

    let onFailure: SopRecipeStepFailurePolicy = "abort";
    if (obj.onFailure !== undefined && obj.onFailure !== null) {
      if (!isStepFailurePolicy(obj.onFailure)) {
        throw new RecipeValidationError(
          `steps[${i}].onFailure must be one of: ${SOP_RECIPE_STEP_FAILURE_POLICIES.join(", ")}.`,
        );
      }
      onFailure = obj.onFailure;
    }

    let order = i + 1;
    if (obj.order !== undefined && obj.order !== null) {
      if (
        typeof obj.order !== "number" ||
        !Number.isInteger(obj.order) ||
        obj.order < 1 ||
        obj.order > 1000
      ) {
        throw new RecipeValidationError(
          `steps[${i}].order must be an integer between 1 and 1000.`,
        );
      }
      order = obj.order;
    }

    const dependsOn: string[] = [];
    if (obj.dependsOn !== undefined && obj.dependsOn !== null) {
      if (!Array.isArray(obj.dependsOn)) {
        throw new RecipeValidationError(
          `steps[${i}].dependsOn must be an array of stepKey strings.`,
        );
      }
      const depSet = new Set<string>();
      for (const dep of obj.dependsOn) {
        if (typeof dep !== "string" || dep.trim().length === 0) {
          throw new RecipeValidationError(
            `steps[${i}].dependsOn entries must be non-empty strings.`,
          );
        }
        const trimmedDep = dep.trim();
        if (trimmedDep === stepKey) {
          throw new RecipeValidationError(
            `Step "${stepKey}" cannot depend on itself.`,
          );
        }
        if (!depSet.has(trimmedDep)) {
          depSet.add(trimmedDep);
          dependsOn.push(trimmedDep);
        }
      }
    }

    draftSteps.push({
      stepKey,
      order,
      kind,
      title,
      instruction,
      targetRef,
      riskLevel,
      requiresApproval,
      estimatedDurationSec,
      onFailure,
      dependsOn,
    });
  }

  // Sort by declared order (stable fallback to original index) and normalize to 1..N.
  const indexed = draftSteps.map((step, idx) => ({ step, idx }));
  indexed.sort((a, b) => a.step.order - b.step.order || a.idx - b.idx);
  const ordered = indexed.map((entry, idx) => ({
    ...entry.step,
    order: idx + 1,
  }));

  // Validate all dependsOn references exist and form an acyclic DAG.
  assertAcyclicStepDependencies(ordered);

  return ordered;
}

export function assertAcyclicStepDependencies(
  steps: readonly SopRecipeStepSpec[],
): void {
  const byKey = new Map<string, SopRecipeStepSpec>();
  for (const step of steps) {
    byKey.set(step.stepKey, step);
  }

  for (const step of steps) {
    for (const dep of step.dependsOn) {
      if (!byKey.has(dep)) {
        throw new RecipeValidationError(
          `Step "${step.stepKey}" depends on unknown stepKey "${dep}".`,
        );
      }
    }
  }

  // 3-color DFS cycle detection (0 = unvisited, 1 = visiting, 2 = visited).
  const state = new Map<string, number>();
  const visit = (key: string): void => {
    const current = state.get(key) ?? 0;
    if (current === 1) {
      throw new RecipeValidationError(
        `Cyclic dependency detected involving step "${key}".`,
      );
    }
    if (current === 2) return;
    state.set(key, 1);
    const step = byKey.get(key);
    if (step) {
      for (const dep of step.dependsOn) {
        visit(dep);
      }
    }
    state.set(key, 2);
  };

  for (const step of steps) {
    visit(step.stepKey);
  }
}

// ── Parameter Coercion & Validation ─────────────────────────────────────────

type ParamCheckOutcome =
  | { ok: true; value: string | number | boolean }
  | { ok: false; error: SopRecipeValidationIssue };

function coerceAndValidateParamValue(
  schema: SopRecipeParamSchema,
  rawValue: unknown,
): ParamCheckOutcome {
  const effectiveMaxLen = Math.min(
    schema.maxLength ?? MAX_RECIPE_PARAM_VALUE_LENGTH,
    MAX_RECIPE_PARAM_VALUE_LENGTH,
  );

  switch (schema.type) {
    case "string": {
      if (typeof rawValue !== "string") {
        return {
          ok: false,
          error: {
            code: "PARAM_TYPE_MISMATCH",
            paramKey: schema.key,
            message: `Parameter "${schema.key}" must be a string.`,
          },
        };
      }
      if (CONTROL_CHAR_RE.test(rawValue)) {
        return {
          ok: false,
          error: {
            code: "PARAM_INVALID_CHARS",
            paramKey: schema.key,
            message: `Parameter "${schema.key}" contains disallowed control characters.`,
          },
        };
      }
      const trimmed = rawValue.trim();
      if (trimmed.length > effectiveMaxLen) {
        return {
          ok: false,
          error: {
            code: "PARAM_TOO_LONG",
            paramKey: schema.key,
            message: `Parameter "${schema.key}" exceeds maximum length of ${effectiveMaxLen} characters.`,
          },
        };
      }
      if (schema.required && trimmed.length === 0) {
        return {
          ok: false,
          error: {
            code: "PARAM_REQUIRED",
            paramKey: schema.key,
            message: `Parameter "${schema.key}" is required.`,
          },
        };
      }
      const scrubbed = sanitizeSecrets(trimmed, { maxLength: effectiveMaxLen });
      return { ok: true, value: scrubbed };
    }

    case "number": {
      let parsed: number;
      if (typeof rawValue === "number") {
        parsed = rawValue;
      } else if (typeof rawValue === "string") {
        const trimmed = rawValue.trim();
        if (
          trimmed.length === 0 ||
          trimmed.length > 64 ||
          !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)
        ) {
          return {
            ok: false,
            error: {
              code: "PARAM_TYPE_MISMATCH",
              paramKey: schema.key,
              message: `Parameter "${schema.key}" must be a finite number.`,
            },
          };
        }
        parsed = Number(trimmed);
      } else {
        return {
          ok: false,
          error: {
            code: "PARAM_TYPE_MISMATCH",
            paramKey: schema.key,
            message: `Parameter "${schema.key}" must be a finite number.`,
          },
        };
      }
      if (!Number.isFinite(parsed)) {
        return {
          ok: false,
          error: {
            code: "PARAM_TYPE_MISMATCH",
            paramKey: schema.key,
            message: `Parameter "${schema.key}" must be a finite number.`,
          },
        };
      }
      if (schema.min !== undefined && parsed < schema.min) {
        return {
          ok: false,
          error: {
            code: "PARAM_OUT_OF_RANGE",
            paramKey: schema.key,
            message: `Parameter "${schema.key}" must be >= ${schema.min}.`,
          },
        };
      }
      if (schema.max !== undefined && parsed > schema.max) {
        return {
          ok: false,
          error: {
            code: "PARAM_OUT_OF_RANGE",
            paramKey: schema.key,
            message: `Parameter "${schema.key}" must be <= ${schema.max}.`,
          },
        };
      }
      return { ok: true, value: parsed };
    }

    case "boolean": {
      if (typeof rawValue === "boolean") {
        return { ok: true, value: rawValue };
      }
      if (typeof rawValue === "string") {
        const lower = rawValue.trim().toLowerCase();
        if (lower === "true") return { ok: true, value: true };
        if (lower === "false") return { ok: true, value: false };
      }
      return {
        ok: false,
        error: {
          code: "PARAM_TYPE_MISMATCH",
          paramKey: schema.key,
          message: `Parameter "${schema.key}" must be a boolean.`,
        },
      };
    }

    case "enum": {
      if (typeof rawValue !== "string") {
        return {
          ok: false,
          error: {
            code: "PARAM_TYPE_MISMATCH",
            paramKey: schema.key,
            message: `Parameter "${schema.key}" must be a string matching one of the allowed options.`,
          },
        };
      }
      const trimmed = rawValue.trim();
      if (trimmed.length > MAX_RECIPE_PARAM_VALUE_LENGTH) {
        return {
          ok: false,
          error: {
            code: "PARAM_TOO_LONG",
            paramKey: schema.key,
            message: `Parameter "${schema.key}" exceeds maximum length of ${MAX_RECIPE_PARAM_VALUE_LENGTH} characters.`,
          },
        };
      }
      const allowed = schema.options ?? [];
      if (!allowed.includes(trimmed)) {
        return {
          ok: false,
          error: {
            code: "PARAM_INVALID_ENUM",
            paramKey: schema.key,
            message: `Parameter "${schema.key}" must be one of: ${allowed.join(", ")}.`,
          },
        };
      }
      return { ok: true, value: trimmed };
    }

    case "env": {
      if (typeof rawValue !== "string") {
        return {
          ok: false,
          error: {
            code: "PARAM_TYPE_MISMATCH",
            paramKey: schema.key,
            message: `Parameter "${schema.key}" must be a valid environment string.`,
          },
        };
      }
      const lowered = rawValue.trim().toLowerCase();
      if (lowered.length > MAX_RECIPE_PARAM_VALUE_LENGTH) {
        return {
          ok: false,
          error: {
            code: "PARAM_TOO_LONG",
            paramKey: schema.key,
            message: `Parameter "${schema.key}" exceeds maximum length of ${MAX_RECIPE_PARAM_VALUE_LENGTH} characters.`,
          },
        };
      }
      const allowedEnvs =
        schema.options && schema.options.length > 0
          ? schema.options.map((v) => v.toLowerCase())
          : [...SOP_RECIPE_ENV_VALUES];
      if (!allowedEnvs.includes(lowered)) {
        return {
          ok: false,
          error: {
            code: "PARAM_INVALID_ENV",
            paramKey: schema.key,
            message: `Parameter "${schema.key}" must be a valid environment (${allowedEnvs.join(", ")}).`,
          },
        };
      }
      return { ok: true, value: lowered };
    }
  }
}

// ── Deterministic Canonical JSON + SOP Draft Materialization ────────────────

function stableCanonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableCanonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableCanonicalJson(v)}`)
    .join(",")}}`;
}

function toKebabSegment(raw: string, maxLen: number): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned.slice(0, maxLen).replace(/-+$/g, "");
}

function buildSuggestedSopSlug(
  recipeSlug: string,
  resolvedParams: Readonly<Record<string, string | number | boolean>>,
  options?: RenderAndValidateRecipeOptions,
): string {
  if (options?.slugOverride) {
    const trimmed = options.slugOverride.trim().toLowerCase();
    if (SOP_SLUG_RE.test(trimmed)) {
      return trimmed;
    }
  }

  const parts: string[] = [];
  if (options?.slugPrefix) {
    const prefix = toKebabSegment(options.slugPrefix, 32);
    if (prefix) parts.push(prefix);
  }

  const base = toKebabSegment(recipeSlug, 64) || "sop-recipe";
  parts.push(base);

  const envHint =
    resolvedParams.environment ??
    resolvedParams.target_env ??
    resolvedParams.env;
  if (typeof envHint === "string" && envHint.trim()) {
    const seg = toKebabSegment(envHint, 16);
    if (seg) parts.push(seg);
  }

  const serviceHint =
    resolvedParams.service_name ??
    resolvedParams.cost_center ??
    resolvedParams.scope_tier;
  if (typeof serviceHint === "string" && serviceHint.trim()) {
    const seg = toKebabSegment(serviceHint, 24);
    if (seg) parts.push(seg);
  }

  const joined = parts
    .join("-")
    .slice(0, MAX_SOP_SLUG_LENGTH)
    .replace(/-+$/g, "");
  return SOP_SLUG_RE.test(joined) ? joined : "sop-recipe-draft";
}

function escapeYamlScalar(value: string): string {
  return JSON.stringify(value);
}

function deriveSopCapabilities(
  steps: readonly SopRecipeRenderedStep[],
): Array<"http" | "filesystem"> {
  const caps = new Set<"http" | "filesystem">();
  for (const step of steps) {
    if (
      step.kind === "webhook_notify" ||
      step.kind === "kb_query" ||
      step.kind === "employee_consult"
    ) {
      caps.add("http");
    }
    if (step.kind === "sop_step") {
      caps.add("filesystem");
    }
  }
  if (caps.size === 0) {
    caps.add("http");
  }
  return Array.from(caps);
}

function buildMaterializedFrontMatterYaml(input: {
  recipeSlug: string;
  recipeVersion: number;
  effectiveRiskLevel: SopRecipeRiskLevel;
  requiresApprovalGate: boolean;
  estimatedDurationSec: number;
  renderedSteps: readonly SopRecipeRenderedStep[];
}): string {
  const capabilities = deriveSopCapabilities(input.renderedSteps);
  const maxDurationSec = Math.min(
    86400,
    Math.max(300, Math.ceil(input.estimatedDurationSec * 1.5)),
  );
  const clarificationOwner = input.requiresApprovalGate
    ? "human"
    : "center-agent";
  const acceptanceSummary = `Verified operational recipe ${input.recipeSlug} v${input.recipeVersion} (${input.renderedSteps.length} steps, risk=${input.effectiveRiskLevel})`;

  const lines: string[] = [
    "capabilities:",
    ...capabilities.map((cap) => `  - ${cap}`),
    "acceptance:",
    "  - kind: command",
    `    run: ${escapeYamlScalar(`echo ${JSON.stringify(acceptanceSummary)}`)}`,
    `    expect: ${escapeYamlScalar(input.recipeSlug)}`,
    "    timeoutSec: 30",
    "constraints:",
    `  maxDurationSec: ${maxDurationSec}`,
    "  forbidden:",
    `    - ${escapeYamlScalar("Skipping declared approval_gate steps when requiresApprovalGate=true")}`,
    `    - ${escapeYamlScalar("Printing raw credentials, API keys, or bearer tokens in execution logs")}`,
    "clarification:",
    `  owner: ${clarificationOwner}`,
    "  maxRounds: 3",
  ];

  return lines.join("\n");
}

function buildMaterializedBodyMarkdown(input: {
  recipe: SopRecipeDefinition;
  renderedTitle: string;
  effectiveRiskLevel: SopRecipeRiskLevel;
  requiresApprovalGate: boolean;
  approvalGateMissing: boolean;
  estimatedDurationSec: number;
  resolvedParams: Readonly<Record<string, string | number | boolean>>;
  renderedSteps: readonly SopRecipeRenderedStep[];
}): string {
  const lines: string[] = [
    `# ${input.renderedTitle}`,
    "",
    `> Generated from operational recipe \`${input.recipe.slug}\` (v${input.recipe.version}, category: \`${input.recipe.category}\`, risk: \`${input.effectiveRiskLevel}\`, estimated duration: ${input.estimatedDurationSec}s).`,
    "",
  ];

  if (input.recipe.description) {
    lines.push(scrubMultiLine(input.recipe.description, 1000), "");
  }

  if (input.requiresApprovalGate) {
    lines.push(
      input.approvalGateMissing
        ? "> **[RISK GATE REQUIRED — EXPLICIT APPROVAL STEP MISSING]** This pipeline touches high-risk operations. Insert or confirm an explicit `approval_gate` sign-off before execution."
        : "> **[APPROVAL GATE ENFORCED]** High-risk operations in this pipeline are gated behind an explicit human `approval_gate` step.",
      "",
    );
  }

  const paramEntries = Object.entries(input.resolvedParams).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  if (paramEntries.length > 0) {
    lines.push("## Parameters", "", "| Key | Value |", "| --- | --- |");
    for (const [key, val] of paramEntries) {
      const safeVal = sanitizeSecrets(String(val), {
        maxLength: MAX_RECIPE_PARAM_VALUE_LENGTH,
      }).replace(/\|/g, "\\|");
      lines.push(`| \`${key}\` | \`${safeVal}\` |`);
    }
    lines.push("");
  }

  lines.push("## Pipeline Steps", "");
  for (const step of input.renderedSteps) {
    const approvalTag = step.requiresApproval ? " · Approval Required" : "";
    lines.push(
      `### Step ${step.order}: ${step.title} (\`${step.stepKey}\`)`,
      "",
      `- **Kind**: \`${step.kind}\` · **Risk**: \`${step.riskLevel}\`${approvalTag} · **Est. Duration**: ${step.estimatedDurationSec}s · **On Failure**: \`${step.onFailure}\``,
    );
    if (step.targetRef) {
      lines.push(`- **Target Ref**: \`${step.targetRef}\``);
    }
    if (step.dependsOn.length > 0) {
      lines.push(
        `- **Depends On**: ${step.dependsOn.map((d) => `\`${d}\``).join(", ")}`,
      );
    }
    lines.push("", step.instruction, "");
  }

  return sanitizeSecrets(lines.join("\n").trim());
}

// ── Main Pure Engine: renderAndValidateRecipe ───────────────────────────────

/**
 * Pure, side-effect-free parameter validator, ReDoS-free template renderer,
 * risk-gate analyzer, and deterministic SOP draft materializer.
 */
export function renderAndValidateRecipe(
  recipe: SopRecipeDefinition,
  paramValues: Record<string, unknown> | null | undefined = {},
  options: RenderAndValidateRecipeOptions = {},
): RenderAndValidateRecipeResult {
  const errors: SopRecipeValidationIssue[] = [];
  const warnings: SopRecipeValidationIssue[] = [];
  const resolvedParams: Record<string, string | number | boolean> = {};
  const substitutionMap: Record<string, string> = {};

  const safeInput: Record<string, unknown> =
    paramValues &&
    typeof paramValues === "object" &&
    !Array.isArray(paramValues)
      ? paramValues
      : {};

  const declaredParamKeys = new Set<string>();
  let touchesProdEnv = false;

  // 1. Validate & resolve declared parameters.
  for (const schema of recipe.paramsSchema) {
    declaredParamKeys.add(schema.key);
    const hasExplicit = Object.prototype.hasOwnProperty.call(
      safeInput,
      schema.key,
    );
    const explicitVal = hasExplicit ? safeInput[schema.key] : undefined;
    const rawCandidate =
      explicitVal !== undefined && explicitVal !== null
        ? explicitVal
        : schema.defaultValue;

    if (
      rawCandidate === undefined ||
      rawCandidate === null ||
      (typeof rawCandidate === "string" && rawCandidate.trim().length === 0)
    ) {
      if (schema.required) {
        errors.push({
          code: "PARAM_REQUIRED",
          paramKey: schema.key,
          message: `Required parameter "${schema.key}" (${schema.label}) is missing.`,
        });
      } else {
        substitutionMap[schema.key] = "";
      }
      continue;
    }

    const checked = coerceAndValidateParamValue(schema, rawCandidate);
    if ("error" in checked) {
      errors.push(checked.error);
      continue;
    }

    resolvedParams[schema.key] = checked.value;
    substitutionMap[schema.key] = String(checked.value);

    if (
      schema.type === "env" &&
      typeof checked.value === "string" &&
      PRODUCTION_ENV_VALUES.has(checked.value.toLowerCase())
    ) {
      touchesProdEnv = true;
    }
  }

  // 2. Flag unknown input parameters (ignoring prototype pollution keys).
  for (const rawKey of Object.keys(safeInput)) {
    if (FORBIDDEN_RECORD_KEYS.has(rawKey)) {
      errors.push({
        code: "PARAM_FORBIDDEN_KEY",
        message: "Disallowed parameter key detected in input.",
      });
      continue;
    }
    if (!declaredParamKeys.has(rawKey)) {
      const safeKey = scrubSingleLine(rawKey, MAX_PARAM_KEY_LENGTH);
      warnings.push({
        code: "PARAM_UNKNOWN",
        paramKey: safeKey,
        message: `Unknown parameter "${safeKey}" is not declared in recipe schema and was ignored.`,
      });
    }
  }

  // 3. Render ordered steps via single-pass O(n) substitution + secret scrubbing.
  const orderedSteps = [...recipe.steps].sort((a, b) => a.order - b.order);
  const renderedSteps: SopRecipeRenderedStep[] = [];
  const highRiskStepKeys: string[] = [];
  let effectiveRiskLevel: SopRecipeRiskLevel = recipe.defaultRiskLevel;
  let hasExplicitApprovalGate = false;
  let anyStepRequiresApproval = false;
  let estimatedDurationSec = 0;

  for (const step of orderedSteps) {
    const titleSub = substituteTemplateSinglePass(step.title, substitutionMap);
    const instrSub = substituteTemplateSinglePass(
      step.instruction,
      substitutionMap,
    );
    const refSub = step.targetRef
      ? substituteTemplateSinglePass(step.targetRef, substitutionMap)
      : { rendered: "", referencedKeys: [], unresolvedKeys: [] };

    const unresolved = new Set<string>([
      ...titleSub.unresolvedKeys,
      ...instrSub.unresolvedKeys,
      ...refSub.unresolvedKeys,
    ]);
    for (const key of unresolved) {
      if (declaredParamKeys.has(key)) {
        // Already reported via PARAM_REQUIRED / invalid param; keep signal clean.
        continue;
      }
      warnings.push({
        code: "UNDECLARED_PLACEHOLDER",
        stepKey: step.stepKey,
        paramKey: key,
        message: `Step "${step.stepKey}" references undeclared placeholder "{{${key}}}".`,
      });
    }

    const referencedParams = Array.from(
      new Set<string>([
        ...titleSub.referencedKeys,
        ...instrSub.referencedKeys,
        ...refSub.referencedKeys,
      ]),
    );

    const renderedStepTitle = scrubSingleLine(
      titleSub.rendered,
      MAX_STEP_TITLE_LENGTH,
    );
    const renderedInstruction = scrubMultiLine(
      instrSub.rendered,
      MAX_STEP_INSTRUCTION_LENGTH,
    );
    const renderedTargetRef =
      step.targetRef !== null
        ? scrubSingleLine(refSub.rendered, MAX_STEP_TARGET_REF_LENGTH) || null
        : null;

    let stepRisk = step.riskLevel;
    // Escalate medium mutating steps targeting production to high risk awareness.
    if (
      touchesProdEnv &&
      step.kind !== "kb_query" &&
      step.kind !== "employee_consult" &&
      stepRisk === "medium"
    ) {
      stepRisk = "high";
    }

    effectiveRiskLevel = maxRiskLevel(effectiveRiskLevel, stepRisk);

    const stepNeedsApproval =
      step.requiresApproval ||
      step.kind === "approval_gate" ||
      stepRisk === "high" ||
      stepRisk === "critical";

    if (step.kind === "approval_gate") {
      hasExplicitApprovalGate = true;
    }
    if (stepNeedsApproval) {
      anyStepRequiresApproval = true;
    }
    if (stepRisk === "high" || stepRisk === "critical") {
      highRiskStepKeys.push(step.stepKey);
    }

    const duration = Math.min(
      MAX_STEP_DURATION_SEC,
      Math.max(MIN_STEP_DURATION_SEC, Math.round(step.estimatedDurationSec)),
    );
    estimatedDurationSec += duration;

    renderedSteps.push({
      stepKey: step.stepKey,
      order: step.order,
      kind: step.kind,
      title: renderedStepTitle,
      instruction: renderedInstruction,
      targetRef: renderedTargetRef,
      riskLevel: stepRisk,
      requiresApproval: stepNeedsApproval,
      estimatedDurationSec: duration,
      onFailure: step.onFailure,
      dependsOn: [...step.dependsOn],
      referencedParams,
    });
  }

  // 4. Risk gate & approval governance determination.
  const requiresApprovalGate =
    SOP_RECIPE_RISK_RANK[effectiveRiskLevel] >= SOP_RECIPE_RISK_RANK.high ||
    anyStepRequiresApproval ||
    hasExplicitApprovalGate;

  const approvalGateMissing = requiresApprovalGate && !hasExplicitApprovalGate;
  if (approvalGateMissing) {
    warnings.push({
      code: "APPROVAL_GATE_RECOMMENDED",
      message:
        "Pipeline includes high-risk steps without an explicit approval_gate step. Add an approval_gate step before mutating production resources.",
    });
  }

  // 5. Render materialized title (<= 255 chars) & suggested SOP slug (<= 128 chars).
  const rawTitleTemplate =
    typeof options.titleOverride === "string" &&
    options.titleOverride.trim().length > 0
      ? options.titleOverride.trim()
      : buildDefaultTitleTemplate(recipe);
  const titleSub = substituteTemplateSinglePass(
    rawTitleTemplate,
    substitutionMap,
  );
  const renderedTitle =
    scrubSingleLine(titleSub.rendered, MAX_RENDERED_TITLE_LENGTH) ||
    scrubSingleLine(recipe.name, MAX_RENDERED_TITLE_LENGTH);

  const suggestedSlug = buildSuggestedSopSlug(
    recipe.slug,
    resolvedParams,
    options,
  );

  // 6. Build step dependency graph (for visual DAG preview).
  const stepGraph = buildStepGraph(renderedSteps);

  // 7. Materialize SOP-ready front-matter YAML + Markdown body.
  const frontMatterYaml = buildMaterializedFrontMatterYaml({
    recipeSlug: recipe.slug,
    recipeVersion: recipe.version,
    effectiveRiskLevel,
    requiresApprovalGate,
    estimatedDurationSec,
    renderedSteps,
  });

  const bodyMarkdown = buildMaterializedBodyMarkdown({
    recipe,
    renderedTitle,
    effectiveRiskLevel,
    requiresApprovalGate,
    approvalGateMissing,
    estimatedDurationSec,
    resolvedParams,
    renderedSteps,
  });

  const draftPayload: SopRecipeDraftPayload = {
    slug: suggestedSlug,
    title: renderedTitle,
    frontMatterYaml,
    bodyMarkdown,
  };

  // 8. Compute deterministic payload SHA-256 digest (over scrubbed materialized output).
  const payloadSha256 = createHash("sha256")
    .update(
      stableCanonicalJson({
        recipeSlug: recipe.slug,
        recipeVersion: recipe.version,
        renderedTitle,
        suggestedSlug,
        effectiveRiskLevel,
        requiresApprovalGate,
        estimatedDurationSec,
        resolvedParams,
        renderedSteps,
        frontMatterYaml,
        bodyMarkdown,
      }),
    )
    .digest("hex");

  return {
    valid: errors.length === 0,
    effectiveRiskLevel,
    requiresApprovalGate,
    hasExplicitApprovalGate,
    approvalGateMissing,
    highRiskStepKeys,
    resolvedParams,
    errors,
    warnings,
    renderedTitle,
    suggestedSlug,
    renderedSteps,
    stepGraph,
    estimatedDurationSec,
    payloadSha256,
    draftPayload,
  };
}

function buildDefaultTitleTemplate(recipe: SopRecipeDefinition): string {
  const keys = new Set(recipe.paramsSchema.map((p) => p.key));
  const contextParts: string[] = [];
  if (keys.has("service_name")) {
    contextParts.push("{{service_name}}");
  } else if (keys.has("cost_center")) {
    contextParts.push("{{cost_center}}");
  } else if (keys.has("scope_tier")) {
    contextParts.push("{{scope_tier}}");
  } else {
    const firstRequiredString = recipe.paramsSchema.find(
      (p) => p.type === "string" && p.required,
    );
    if (firstRequiredString) {
      contextParts.push(`{{${firstRequiredString.key}}}`);
    }
  }
  if (keys.has("release_tag")) {
    contextParts.push("{{release_tag}}");
  }
  if (keys.has("environment")) {
    contextParts.push("{{environment}}");
  } else if (keys.has("target_env")) {
    contextParts.push("{{target_env}}");
  }

  if (contextParts.length === 0) {
    return recipe.name;
  }
  return `${recipe.name} [${contextParts.join(" / ")}]`;
}

function buildStepGraph(
  steps: readonly SopRecipeRenderedStep[],
): SopRecipeStepGraph {
  const nodes: SopRecipeStepGraphNode[] = steps.map((step) => ({
    stepKey: step.stepKey,
    order: step.order,
    kind: step.kind,
    title: step.title,
    riskLevel: step.riskLevel,
    requiresApproval: step.requiresApproval,
    estimatedDurationSec: step.estimatedDurationSec,
  }));

  const edges: SopRecipeStepGraphEdge[] = [];
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (step.dependsOn.length > 0) {
      for (const dep of step.dependsOn) {
        edges.push({ from: dep, to: step.stepKey });
      }
    } else if (i > 0) {
      // Implicit sequential edge when no explicit dependsOn is provided.
      edges.push({ from: steps[i - 1].stepKey, to: step.stepKey });
    }
  }

  return { nodes, edges };
}

// ── 4 Built-in Enterprise Operational Pipeline Recipes ──────────────────────

export const BUILTIN_SOP_RECIPES: readonly SopRecipeDefinition[] =
  Object.freeze([
    {
      id: "00000000-0000-4000-8000-000000000581",
      slug: "prod-error-spike-triage",
      name: "Production Error Spike Triage & Containment",
      category: "sre_incident",
      description:
        "End-to-end SRE incident triage pipeline: inspect 5xx error spikes, query historical incident playbooks in the Knowledge Base, consult the on-call SRE digital employee, gate production mitigation behind explicit human approval, and publish structured incident updates.",
      version: 1,
      projectId: null,
      defaultRiskLevel: "high",
      isBuiltin: true,
      usageCount: 0,
      createdBy: null,
      createdAt: null,
      updatedAt: null,
      paramsSchema: [
        {
          key: "service_name",
          label: "Target Service",
          type: "string",
          required: true,
          defaultValue: "checkout-api",
          maxLength: 80,
          placeholder: "checkout-api",
          description: "Service identifier experiencing elevated error rates.",
        },
        {
          key: "environment",
          label: "Environment",
          type: "env",
          required: true,
          defaultValue: "prod",
          description: "Target runtime environment (e.g. prod, staging).",
        },
        {
          key: "error_rate_threshold_pct",
          label: "Error Rate Threshold (%)",
          type: "number",
          required: true,
          defaultValue: 5,
          min: 0.1,
          max: 100,
          description: "HTTP 5xx percentage threshold triggering containment.",
        },
        {
          key: "lookback_minutes",
          label: "Lookback Window (min)",
          type: "number",
          required: true,
          defaultValue: 15,
          min: 1,
          max: 1440,
          description: "Telemetry lookback duration in minutes.",
        },
        {
          key: "mitigation_mode",
          label: "Mitigation Action",
          type: "enum",
          required: true,
          defaultValue: "traffic_shift",
          options: [
            "traffic_shift",
            "rollback_release",
            "scale_out",
            "circuit_break",
          ],
          description: "Preferred containment strategy once approved.",
        },
        {
          key: "notify_channel",
          label: "Incident Channel",
          type: "string",
          required: true,
          defaultValue: "ops-incidents",
          maxLength: 80,
          placeholder: "ops-incidents",
          description: "Webhook / IM channel receiving triage notifications.",
        },
      ],
      steps: [
        {
          stepKey: "collect_signals",
          order: 1,
          kind: "sop_step",
          title: "Collect {{service_name}} error telemetry ({{environment}})",
          instruction:
            "Inspect HTTP 5xx rate, top exception stack traces, and recent deployments for {{service_name}} in {{environment}} across the last {{lookback_minutes}} minutes, comparing against the {{error_rate_threshold_pct}}% threshold.",
          targetRef: "service:{{service_name}}",
          riskLevel: "low",
          requiresApproval: false,
          estimatedDurationSec: 60,
          onFailure: "abort",
          dependsOn: [],
        },
        {
          stepKey: "search_incident_kb",
          order: 2,
          kind: "kb_query",
          title: "Query SRE postmortems for {{service_name}}",
          instruction:
            "Search the SRE Knowledge Base for prior postmortems, dependency failure modes, and rollback playbooks matching {{service_name}} error signatures in {{environment}}.",
          targetRef: "kb:sre-incident-playbooks",
          riskLevel: "low",
          requiresApproval: false,
          estimatedDurationSec: 45,
          onFailure: "continue",
          dependsOn: ["collect_signals"],
        },
        {
          stepKey: "consult_sre_oncall",
          order: 3,
          kind: "employee_consult",
          title: "Consult on-call SRE digital employee on {{mitigation_mode}}",
          instruction:
            "Correlate collected telemetry and KB findings for {{service_name}} ({{environment}}), estimate blast radius, and validate whether {{mitigation_mode}} safely restores error rate below {{error_rate_threshold_pct}}%.",
          targetRef: "role:sre-oncall",
          riskLevel: "medium",
          requiresApproval: false,
          estimatedDurationSec: 120,
          onFailure: "escalate",
          dependsOn: ["collect_signals", "search_incident_kb"],
        },
        {
          stepKey: "approve_mitigation",
          order: 4,
          kind: "approval_gate",
          title:
            "Approve {{mitigation_mode}} on {{service_name}} ({{environment}})",
          instruction:
            "Require explicit incident commander sign-off before applying {{mitigation_mode}} to {{service_name}} in {{environment}}. Attach telemetry evidence and rollback plan.",
          targetRef: "group:sre-incident-command",
          riskLevel: "high",
          requiresApproval: true,
          estimatedDurationSec: 300,
          onFailure: "abort",
          dependsOn: ["consult_sre_oncall"],
        },
        {
          stepKey: "execute_and_notify",
          order: 5,
          kind: "webhook_notify",
          title: "Apply mitigation & broadcast summary to {{notify_channel}}",
          instruction:
            "Execute approved {{mitigation_mode}} for {{service_name}} ({{environment}}), verify 5xx rate drops below {{error_rate_threshold_pct}}%, and dispatch structured triage summary to channel {{notify_channel}}.",
          targetRef: "channel:{{notify_channel}}",
          riskLevel: "high",
          requiresApproval: true,
          estimatedDurationSec: 120,
          onFailure: "escalate",
          dependsOn: ["approve_mitigation"],
        },
      ],
    },
    {
      id: "00000000-0000-4000-8000-000000000582",
      slug: "release-preflight-verify",
      name: "Release Preflight Verification & Canary Gate",
      category: "release_ops",
      description:
        "Structured pre-release readiness pipeline: validate signed build artifacts and database migrations, consult release policies in the Knowledge Base, review canary rollout safety with the Release Engineer digital employee, enforce go/no-go approval, and broadcast release readiness.",
      version: 1,
      projectId: null,
      defaultRiskLevel: "medium",
      isBuiltin: true,
      usageCount: 0,
      createdBy: null,
      createdAt: null,
      updatedAt: null,
      paramsSchema: [
        {
          key: "service_name",
          label: "Service Name",
          type: "string",
          required: true,
          defaultValue: "admin-api",
          maxLength: 80,
          placeholder: "admin-api",
          description: "Service scheduled for release.",
        },
        {
          key: "release_tag",
          label: "Release Tag",
          type: "string",
          required: true,
          defaultValue: "v2.4.0",
          maxLength: 64,
          placeholder: "v2.4.0",
          description: "Immutable Git tag or artifact build version.",
        },
        {
          key: "target_env",
          label: "Target Environment",
          type: "env",
          required: true,
          defaultValue: "staging",
          description: "Deployment environment for preflight verification.",
        },
        {
          key: "canary_percent",
          label: "Canary Traffic (%)",
          type: "number",
          required: true,
          defaultValue: 10,
          min: 1,
          max: 100,
          description: "Initial canary traffic weight percentage.",
        },
        {
          key: "run_db_migrations",
          label: "Run DB Migrations",
          type: "boolean",
          required: true,
          defaultValue: true,
          description:
            "Whether schema migrations are included in this release.",
        },
        {
          key: "notify_channel",
          label: "Release Channel",
          type: "string",
          required: true,
          defaultValue: "release-train",
          maxLength: 80,
          placeholder: "release-train",
          description: "Notification channel for go/no-go announcements.",
        },
      ],
      steps: [
        {
          stepKey: "verify_artifacts",
          order: 1,
          kind: "sop_step",
          title: "Verify build artifacts for {{service_name}}@{{release_tag}}",
          instruction:
            "Validate artifact checksums, container vulnerability scan pass, health probes, and migration symmetry (run_db_migrations={{run_db_migrations}}) for {{service_name}} tag {{release_tag}} targeting {{target_env}}.",
          targetRef: "release:{{service_name}}@{{release_tag}}",
          riskLevel: "low",
          requiresApproval: false,
          estimatedDurationSec: 90,
          onFailure: "abort",
          dependsOn: [],
        },
        {
          stepKey: "check_release_policy",
          order: 2,
          kind: "kb_query",
          title: "Check change-freeze & SLO criteria for {{service_name}}",
          instruction:
            "Retrieve change-freeze windows, rollback thresholds, and service dependency release checklists from the Release Knowledge Base for {{service_name}} in {{target_env}}.",
          targetRef: "kb:release-checklist",
          riskLevel: "low",
          requiresApproval: false,
          estimatedDurationSec: 45,
          onFailure: "continue",
          dependsOn: ["verify_artifacts"],
        },
        {
          stepKey: "review_readiness",
          order: 3,
          kind: "employee_consult",
          title: "Consult Release Engineer on {{canary_percent}}% canary plan",
          instruction:
            "Review changelog diff, backward-compatibility guarantees, and {{canary_percent}}% canary promotion metrics for {{service_name}}@{{release_tag}} on {{target_env}}.",
          targetRef: "role:release-engineer",
          riskLevel: "medium",
          requiresApproval: false,
          estimatedDurationSec: 120,
          onFailure: "escalate",
          dependsOn: ["verify_artifacts", "check_release_policy"],
        },
        {
          stepKey: "go_no_go_gate",
          order: 4,
          kind: "approval_gate",
          title:
            "Go/No-Go approval for {{service_name}}@{{release_tag}} ({{target_env}})",
          instruction:
            "Obtain explicit release approver sign-off before initiating {{canary_percent}}% canary rollout of {{service_name}}@{{release_tag}} to {{target_env}} (run_db_migrations={{run_db_migrations}}).",
          targetRef: "group:release-approvers",
          riskLevel: "medium",
          requiresApproval: true,
          estimatedDurationSec: 240,
          onFailure: "abort",
          dependsOn: ["review_readiness"],
        },
        {
          stepKey: "announce_release",
          order: 5,
          kind: "webhook_notify",
          title: "Broadcast preflight verdict to {{notify_channel}}",
          instruction:
            "Post verified preflight checklist verdict, canary rollout window ({{canary_percent}}%), and rollback command summary for {{service_name}}@{{release_tag}} to {{notify_channel}}.",
          targetRef: "channel:{{notify_channel}}",
          riskLevel: "low",
          requiresApproval: false,
          estimatedDurationSec: 30,
          onFailure: "continue",
          dependsOn: ["go_no_go_gate"],
        },
      ],
    },
    {
      id: "00000000-0000-4000-8000-000000000583",
      slug: "cert-and-secret-expiry-sweep",
      name: "TLS Certificate & Credential Expiry Sweep",
      category: "security_audit",
      description:
        "Proactive security hygiene pipeline: inventory TLS certificates and API secrets expiring within the configured window without exposing secret material, retrieve zero-downtime rotation playbooks from KB, consult the SecOps Auditor digital employee, require security approval prior to staging rotations, and notify asset owners.",
      version: 1,
      projectId: null,
      defaultRiskLevel: "high",
      isBuiltin: true,
      usageCount: 0,
      createdBy: null,
      createdAt: null,
      updatedAt: null,
      paramsSchema: [
        {
          key: "environment",
          label: "Environment",
          type: "env",
          required: true,
          defaultValue: "prod",
          description:
            "Environment to audit for expiring credentials and certs.",
        },
        {
          key: "expiry_window_days",
          label: "Expiry Window (Days)",
          type: "number",
          required: true,
          defaultValue: 30,
          min: 1,
          max: 365,
          description: "Flag certificates and secrets expiring within N days.",
        },
        {
          key: "scope_tier",
          label: "Asset Scope",
          type: "enum",
          required: true,
          defaultValue: "all",
          options: ["all", "tls_only", "api_keys_only", "service_accounts"],
          description: "Category of credentials and certificates to inspect.",
        },
        {
          key: "auto_stage_rotation",
          label: "Stage Rotation Plan",
          type: "boolean",
          required: true,
          defaultValue: false,
          description:
            "Prepare dual-key staged rotation tickets after approval.",
        },
        {
          key: "security_channel",
          label: "SecOps Alert Channel",
          type: "string",
          required: true,
          defaultValue: "secops-alerts",
          maxLength: 80,
          placeholder: "secops-alerts",
          description:
            "Channel receiving the redacted expiry inventory report.",
        },
      ],
      steps: [
        {
          stepKey: "inventory_expiring_assets",
          order: 1,
          kind: "sop_step",
          title:
            "Scan {{scope_tier}} expirations in {{environment}} ({{expiry_window_days}}d)",
          instruction:
            "Enumerate {{scope_tier}} certificates and credentials in {{environment}} expiring within {{expiry_window_days}} days. Record metadata (subject, key prefix, owner, expiry timestamp) only; never print raw secret material.",
          targetRef: "audit:{{environment}}:{{scope_tier}}",
          riskLevel: "low",
          requiresApproval: false,
          estimatedDurationSec: 120,
          onFailure: "abort",
          dependsOn: [],
        },
        {
          stepKey: "lookup_rotation_runbooks",
          order: 2,
          kind: "kb_query",
          title: "Fetch zero-downtime rotation runbooks for {{scope_tier}}",
          instruction:
            "Query the SecOps Knowledge Base for dual-key overlap policies, owner escalation ladders, and zero-downtime rotation procedures covering {{scope_tier}} in {{environment}}.",
          targetRef: "kb:secops-rotation-standards",
          riskLevel: "low",
          requiresApproval: false,
          estimatedDurationSec: 45,
          onFailure: "continue",
          dependsOn: ["inventory_expiring_assets"],
        },
        {
          stepKey: "assess_blast_radius",
          order: 3,
          kind: "employee_consult",
          title: "Consult SecOps Auditor on rotation blast radius",
          instruction:
            "Prioritize expiring {{scope_tier}} assets in {{environment}} by criticality and determine maintenance window requirements when auto_stage_rotation={{auto_stage_rotation}}.",
          targetRef: "role:secops-auditor",
          riskLevel: "medium",
          requiresApproval: false,
          estimatedDurationSec: 120,
          onFailure: "escalate",
          dependsOn: ["inventory_expiring_assets", "lookup_rotation_runbooks"],
        },
        {
          stepKey: "approve_secret_rotation",
          order: 4,
          kind: "approval_gate",
          title: "Approve credential/cert rotation actions ({{environment}})",
          instruction:
            "Obtain explicit SecOps lead approval prior to staging or executing any live certificate or credential rotation in {{environment}} (auto_stage_rotation={{auto_stage_rotation}}).",
          targetRef: "group:secops-leads",
          riskLevel: "high",
          requiresApproval: true,
          estimatedDurationSec: 300,
          onFailure: "abort",
          dependsOn: ["assess_blast_radius"],
        },
        {
          stepKey: "dispatch_expiry_report",
          order: 5,
          kind: "webhook_notify",
          title: "Send redacted expiry report to {{security_channel}}",
          instruction:
            "Deliver the redacted {{scope_tier}} expiration inventory (window={{expiry_window_days}}d, env={{environment}}) and approved rotation schedule to {{security_channel}}.",
          targetRef: "channel:{{security_channel}}",
          riskLevel: "low",
          requiresApproval: false,
          estimatedDurationSec: 30,
          onFailure: "continue",
          dependsOn: ["approve_secret_rotation"],
        },
      ],
    },
    {
      id: "00000000-0000-4000-8000-000000000584",
      slug: "nightly-cost-anomaly-digest",
      name: "Nightly Cloud & LLM Cost Anomaly Digest",
      category: "cost_ops",
      description:
        "Read-only FinOps observability pipeline: aggregate prior-day cloud infrastructure and LLM token spend, compare against budget baselines stored in the Knowledge Base, consult the FinOps Analyst digital employee for optimization actions, and deliver an executive anomaly digest.",
      version: 1,
      projectId: null,
      defaultRiskLevel: "low",
      isBuiltin: true,
      usageCount: 0,
      createdBy: null,
      createdAt: null,
      updatedAt: null,
      paramsSchema: [
        {
          key: "cost_center",
          label: "Cost Center",
          type: "string",
          required: true,
          defaultValue: "platform-engineering",
          maxLength: 80,
          placeholder: "platform-engineering",
          description: "Business unit or project cost center to summarize.",
        },
        {
          key: "environment",
          label: "Environment",
          type: "env",
          required: true,
          defaultValue: "prod",
          description: "Environment slice included in the nightly digest.",
        },
        {
          key: "spike_threshold_pct",
          label: "Anomaly Spike Threshold (%)",
          type: "number",
          required: true,
          defaultValue: 20,
          min: 5,
          max: 500,
          description: "Percentage day-over-day jump flagged as anomalous.",
        },
        {
          key: "include_llm_tokens",
          label: "Include LLM Token Spend",
          type: "boolean",
          required: true,
          defaultValue: true,
          description: "Include gateway model input/output/cache token costs.",
        },
        {
          key: "digest_channel",
          label: "Digest Channel",
          type: "string",
          required: true,
          defaultValue: "finops-daily",
          maxLength: 80,
          placeholder: "finops-daily",
          description: "Destination channel for the daily FinOps summary.",
        },
      ],
      steps: [
        {
          stepKey: "aggregate_daily_spend",
          order: 1,
          kind: "sop_step",
          title: "Aggregate 24h spend for {{cost_center}} ({{environment}})",
          instruction:
            "Collect trailing 24-hour compute, storage, egress, and LLM token (include_llm_tokens={{include_llm_tokens}}) expenditure for cost center {{cost_center}} in {{environment}}.",
          targetRef: "finops:{{cost_center}}",
          riskLevel: "low",
          requiresApproval: false,
          estimatedDurationSec: 90,
          onFailure: "abort",
          dependsOn: [],
        },
        {
          stepKey: "load_budget_baselines",
          order: 2,
          kind: "kb_query",
          title: "Load FinOps budget baselines for {{cost_center}}",
          instruction:
            "Query the FinOps Knowledge Base for approved monthly budgets, expected seasonal patterns, and anomaly policy thresholds ({{spike_threshold_pct}}%) for {{cost_center}}.",
          targetRef: "kb:finops-budget-baselines",
          riskLevel: "low",
          requiresApproval: false,
          estimatedDurationSec: 30,
          onFailure: "continue",
          dependsOn: ["aggregate_daily_spend"],
        },
        {
          stepKey: "analyze_cost_drivers",
          order: 3,
          kind: "employee_consult",
          title:
            "Consult FinOps Analyst on spend deltas > {{spike_threshold_pct}}%",
          instruction:
            "Analyze top cost drivers exceeding {{spike_threshold_pct}}% day-over-day growth for {{cost_center}} ({{environment}}) and propose prompt-caching or right-sizing optimizations.",
          targetRef: "role:finops-analyst",
          riskLevel: "low",
          requiresApproval: false,
          estimatedDurationSec: 90,
          onFailure: "continue",
          dependsOn: ["aggregate_daily_spend", "load_budget_baselines"],
        },
        {
          stepKey: "publish_digest",
          order: 4,
          kind: "webhook_notify",
          title: "Deliver FinOps anomaly digest to {{digest_channel}}",
          instruction:
            "Publish the redacted nightly cost anomaly digest and top optimization recommendations for {{cost_center}} ({{environment}}) to {{digest_channel}}.",
          targetRef: "channel:{{digest_channel}}",
          riskLevel: "low",
          requiresApproval: false,
          estimatedDurationSec: 30,
          onFailure: "continue",
          dependsOn: ["analyze_cost_drivers"],
        },
      ],
    },
  ]);

export const BUILTIN_SOP_RECIPE_BY_SLUG: ReadonlyMap<
  string,
  SopRecipeDefinition
> = new Map(BUILTIN_SOP_RECIPES.map((r) => [r.slug, r]));

export const BUILTIN_SOP_RECIPE_BY_ID: ReadonlyMap<
  string,
  SopRecipeDefinition
> = new Map(BUILTIN_SOP_RECIPES.map((r) => [r.id, r]));
