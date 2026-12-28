import { AppError } from "../../common/errors/app-error";
import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import {
  AI_DEFAULTS_LOCKABLE_FIELDS,
  AI_DEFAULTS_REASONING_EFFORTS,
  type AiDefaultsLockableField,
  type AiDefaultsReasoningEffort,
  type AiSamplingParams,
} from "./entities/project-ai-defaults.entity";

export const AI_DEFAULTS_TEMPERATURE_MIN = 0;
export const AI_DEFAULTS_TEMPERATURE_MAX = 2;
export const AI_DEFAULTS_TOP_P_MIN = 0;
export const AI_DEFAULTS_TOP_P_MAX = 1;
export const AI_DEFAULTS_MAX_TOKENS_MIN = 64;
export const AI_DEFAULTS_MAX_TOKENS_MAX = 200_000;
export const AI_DEFAULTS_MODEL_REF_MAX_LENGTH = 160;
export const AI_DEFAULTS_SYSTEM_PROMPT_MAX_LENGTH = 4000;
export const USER_WORKBENCH_MAX_PINNED_PRESETS = 8;

export const AI_DEFAULTS_CASCADE_FIELDS = [
  "modelPresetId",
  "modelRef",
  "temperature",
  "topP",
  "maxTokens",
  "reasoningEffort",
  "systemPromptAddendum",
] as const;
export type AiDefaultsCascadeField =
  (typeof AI_DEFAULTS_CASCADE_FIELDS)[number];

export const AI_DEFAULTS_PROVENANCE_SOURCES = [
  "project_locked",
  "session",
  "folder",
  "project",
  "system",
] as const;
export type AiDefaultsProvenanceSource =
  (typeof AI_DEFAULTS_PROVENANCE_SOURCES)[number];

export interface ResolvedAiDefaultsEffective {
  modelPresetId: string | null;
  modelRef: string | null;
  temperature: number | null;
  topP: number | null;
  maxTokens: number | null;
  reasoningEffort: AiDefaultsReasoningEffort | null;
  systemPromptAddendum: string | null;
}

export const SYSTEM_AI_DEFAULTS: Readonly<ResolvedAiDefaultsEffective> =
  Object.freeze({
    modelPresetId: null,
    modelRef: null,
    temperature: 0.7,
    topP: 1,
    maxTokens: 4096,
    reasoningEffort: "medium",
    systemPromptAddendum: null,
  });

export interface AiDefaultsFieldProvenance {
  source: AiDefaultsProvenanceSource;
  locked: boolean;
}

export type AiDefaultsProvenanceMap = Record<
  AiDefaultsCascadeField,
  AiDefaultsFieldProvenance
>;

export interface RejectedAiDefaultOverride {
  field: AiDefaultsLockableField;
  reason: string;
  attemptedSource: "folder" | "session";
}

export interface AiDefaultsLayerInput {
  modelPresetId?: string | null;
  modelRef?: string | null;
  temperature?: number | null;
  topP?: number | null;
  maxTokens?: number | null;
  reasoningEffort?: AiDefaultsReasoningEffort | null;
  systemPromptAddendum?: string | null;
}

export interface ProjectAiDefaultsCascadeInput {
  defaultModelPresetId?: string | null;
  defaultModelRef?: string | null;
  defaultParams?: AiSamplingParams | null;
  systemPromptAddendum?: string | null;
  lockedFields?: readonly string[] | null;
}

export interface ResolveAiDefaultsCascadeInput {
  projectDefaults?: ProjectAiDefaultsCascadeInput | null;
  folderDefaults?: AiDefaultsLayerInput | null;
  sessionOverrides?: AiDefaultsLayerInput | null;
  systemDefaults?: Partial<ResolvedAiDefaultsEffective> | null;
}

export interface ResolveAiDefaultsCascadeResult {
  effective: ResolvedAiDefaultsEffective;
  provenance: AiDefaultsProvenanceMap;
  rejectedOverrides: RejectedAiDefaultOverride[];
}

interface NormalizedLayerValues {
  modelPresetId?: string;
  modelRef?: string;
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  reasoningEffort?: AiDefaultsReasoningEffort;
  systemPromptAddendum?: string;
}

const LOCKABLE_FIELD_SET: ReadonlySet<string> = new Set(
  AI_DEFAULTS_LOCKABLE_FIELDS,
);
const REASONING_EFFORT_SET: ReadonlySet<string> = new Set(
  AI_DEFAULTS_REASONING_EFFORTS,
);

function isLockableField(field: string): field is AiDefaultsLockableField {
  return LOCKABLE_FIELD_SET.has(field);
}

export function validateTemperature(
  value: unknown,
  fieldLabel = "temperature",
): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < AI_DEFAULTS_TEMPERATURE_MIN ||
    value > AI_DEFAULTS_TEMPERATURE_MAX
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must be a finite number between ${AI_DEFAULTS_TEMPERATURE_MIN} and ${AI_DEFAULTS_TEMPERATURE_MAX}.`,
    });
  }
  return value;
}

export function validateTopP(value: unknown, fieldLabel = "topP"): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < AI_DEFAULTS_TOP_P_MIN ||
    value > AI_DEFAULTS_TOP_P_MAX
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must be a finite number between ${AI_DEFAULTS_TOP_P_MIN} and ${AI_DEFAULTS_TOP_P_MAX}.`,
    });
  }
  return value;
}

export function validateMaxTokens(
  value: unknown,
  fieldLabel = "maxTokens",
): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < AI_DEFAULTS_MAX_TOKENS_MIN ||
    value > AI_DEFAULTS_MAX_TOKENS_MAX
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must be an integer between ${AI_DEFAULTS_MAX_TOKENS_MIN} and ${AI_DEFAULTS_MAX_TOKENS_MAX}.`,
    });
  }
  return value;
}

export function validateReasoningEffort(
  value: unknown,
  fieldLabel = "reasoningEffort",
): AiDefaultsReasoningEffort {
  if (typeof value !== "string" || !REASONING_EFFORT_SET.has(value)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must be one of: ${AI_DEFAULTS_REASONING_EFFORTS.join(", ")}.`,
    });
  }
  return value as AiDefaultsReasoningEffort;
}

export function normalizeOptionalUuidField(
  raw: unknown,
  fieldLabel: string,
): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== "string") {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must be a UUID string.`,
    });
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (!isUuidShape(trimmed)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must be a valid UUID.`,
    });
  }
  return trimmed;
}

export function normalizeOptionalModelRef(
  raw: unknown,
  fieldLabel = "defaultModelRef",
): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== "string") {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must be a string or null.`,
    });
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > AI_DEFAULTS_MODEL_REF_MAX_LENGTH) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} exceeds maximum length (${AI_DEFAULTS_MODEL_REF_MAX_LENGTH}).`,
    });
  }
  return trimmed;
}

export function normalizeOptionalSystemPromptAddendum(
  raw: unknown,
  fieldLabel = "systemPromptAddendum",
): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== "string") {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must be a string or null.`,
    });
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > AI_DEFAULTS_SYSTEM_PROMPT_MAX_LENGTH) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} exceeds maximum length (${AI_DEFAULTS_SYSTEM_PROMPT_MAX_LENGTH}).`,
    });
  }
  return trimmed;
}

export function normalizeSamplingParams(
  raw?: AiSamplingParams | null,
  fieldPrefix = "defaultParams",
): AiSamplingParams {
  if (raw === undefined || raw === null) {
    return {};
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldPrefix} must be a JSON object.`,
    });
  }

  const out: AiSamplingParams = {};

  if (raw.temperature !== undefined && raw.temperature !== null) {
    out.temperature = validateTemperature(
      raw.temperature,
      `${fieldPrefix}.temperature`,
    );
  }
  if (raw.topP !== undefined && raw.topP !== null) {
    out.topP = validateTopP(raw.topP, `${fieldPrefix}.topP`);
  }
  if (raw.maxTokens !== undefined && raw.maxTokens !== null) {
    out.maxTokens = validateMaxTokens(
      raw.maxTokens,
      `${fieldPrefix}.maxTokens`,
    );
  }
  if (raw.reasoningEffort !== undefined && raw.reasoningEffort !== null) {
    out.reasoningEffort = validateReasoningEffort(
      raw.reasoningEffort,
      `${fieldPrefix}.reasoningEffort`,
    );
  }

  return out;
}

export function normalizeLockedFields(
  raw?: readonly unknown[] | null,
  fieldLabel = "lockedFields",
): AiDefaultsLockableField[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must be an array.`,
    });
  }

  const normalized: AiDefaultsLockableField[] = [];
  const seen = new Set<AiDefaultsLockableField>();

  for (const item of raw) {
    if (typeof item !== "string" || !isLockableField(item)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${fieldLabel} contains unsupported field "${String(item)}". Allowed: ${AI_DEFAULTS_LOCKABLE_FIELDS.join(", ")}.`,
      });
    }
    if (!seen.has(item)) {
      seen.add(item);
      normalized.push(item);
    }
  }

  return normalized;
}

export function normalizePinnedPresetIds(
  raw?: readonly unknown[] | null,
  fieldLabel = "pinnedPresetIds",
): string[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must be an array.`,
    });
  }
  if (raw.length > USER_WORKBENCH_MAX_PINNED_PRESETS) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} may contain at most ${USER_WORKBENCH_MAX_PINNED_PRESETS} preset UUIDs.`,
    });
  }

  const normalized: string[] = [];
  const seen = new Set<string>();

  for (const item of raw) {
    if (typeof item !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${fieldLabel} entries must be UUID strings.`,
      });
    }
    const trimmed = item.trim();
    if (!isUuidShape(trimmed)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${fieldLabel} contains invalid UUID "${trimmed}".`,
      });
    }
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(trimmed);
    }
  }

  return normalized;
}

function normalizeLayerInput(
  raw: AiDefaultsLayerInput | null | undefined,
  layerName: string,
): NormalizedLayerValues {
  if (raw === undefined || raw === null) {
    return {};
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${layerName} must be a JSON object.`,
    });
  }

  const out: NormalizedLayerValues = {};

  const modelPresetId = normalizeOptionalUuidField(
    raw.modelPresetId,
    `${layerName}.modelPresetId`,
  );
  if (modelPresetId !== null) {
    out.modelPresetId = modelPresetId;
  }

  const modelRef = normalizeOptionalModelRef(
    raw.modelRef,
    `${layerName}.modelRef`,
  );
  if (modelRef !== null) {
    out.modelRef = modelRef;
  }

  if (raw.temperature !== undefined && raw.temperature !== null) {
    out.temperature = validateTemperature(
      raw.temperature,
      `${layerName}.temperature`,
    );
  }

  if (raw.topP !== undefined && raw.topP !== null) {
    out.topP = validateTopP(raw.topP, `${layerName}.topP`);
  }

  if (raw.maxTokens !== undefined && raw.maxTokens !== null) {
    out.maxTokens = validateMaxTokens(raw.maxTokens, `${layerName}.maxTokens`);
  }

  if (raw.reasoningEffort !== undefined && raw.reasoningEffort !== null) {
    out.reasoningEffort = validateReasoningEffort(
      raw.reasoningEffort,
      `${layerName}.reasoningEffort`,
    );
  }

  const systemPromptAddendum = normalizeOptionalSystemPromptAddendum(
    raw.systemPromptAddendum,
    `${layerName}.systemPromptAddendum`,
  );
  if (systemPromptAddendum !== null) {
    out.systemPromptAddendum = systemPromptAddendum;
  }

  return out;
}

function normalizeProjectLayer(
  raw: ProjectAiDefaultsCascadeInput | null | undefined,
): {
  values: NormalizedLayerValues;
  lockedSet: ReadonlySet<AiDefaultsLockableField>;
} {
  if (!raw) {
    return { values: {}, lockedSet: new Set() };
  }

  const params = normalizeSamplingParams(
    raw.defaultParams,
    "projectDefaults.defaultParams",
  );
  const values: NormalizedLayerValues = {};

  const modelPresetId = normalizeOptionalUuidField(
    raw.defaultModelPresetId,
    "projectDefaults.defaultModelPresetId",
  );
  if (modelPresetId !== null) {
    values.modelPresetId = modelPresetId;
  }

  const modelRef = normalizeOptionalModelRef(
    raw.defaultModelRef,
    "projectDefaults.defaultModelRef",
  );
  if (modelRef !== null) {
    values.modelRef = modelRef;
  }

  if (params.temperature !== undefined) {
    values.temperature = params.temperature;
  }
  if (params.topP !== undefined) {
    values.topP = params.topP;
  }
  if (params.maxTokens !== undefined) {
    values.maxTokens = params.maxTokens;
  }
  if (params.reasoningEffort !== undefined) {
    values.reasoningEffort = params.reasoningEffort;
  }

  const systemPromptAddendum = normalizeOptionalSystemPromptAddendum(
    raw.systemPromptAddendum,
    "projectDefaults.systemPromptAddendum",
  );
  if (systemPromptAddendum !== null) {
    values.systemPromptAddendum = systemPromptAddendum;
  }

  const lockedFields = normalizeLockedFields(
    raw.lockedFields,
    "projectDefaults.lockedFields",
  );

  return {
    values,
    lockedSet: new Set(lockedFields),
  };
}

function resolveSystemDefaults(
  override?: Partial<ResolvedAiDefaultsEffective> | null,
): ResolvedAiDefaultsEffective {
  if (!override) {
    return { ...SYSTEM_AI_DEFAULTS };
  }
  return {
    modelPresetId:
      override.modelPresetId !== undefined
        ? normalizeOptionalUuidField(
            override.modelPresetId,
            "systemDefaults.modelPresetId",
          )
        : SYSTEM_AI_DEFAULTS.modelPresetId,
    modelRef:
      override.modelRef !== undefined
        ? normalizeOptionalModelRef(
            override.modelRef,
            "systemDefaults.modelRef",
          )
        : SYSTEM_AI_DEFAULTS.modelRef,
    temperature:
      override.temperature !== undefined
        ? override.temperature === null
          ? null
          : validateTemperature(
              override.temperature,
              "systemDefaults.temperature",
            )
        : SYSTEM_AI_DEFAULTS.temperature,
    topP:
      override.topP !== undefined
        ? override.topP === null
          ? null
          : validateTopP(override.topP, "systemDefaults.topP")
        : SYSTEM_AI_DEFAULTS.topP,
    maxTokens:
      override.maxTokens !== undefined
        ? override.maxTokens === null
          ? null
          : validateMaxTokens(override.maxTokens, "systemDefaults.maxTokens")
        : SYSTEM_AI_DEFAULTS.maxTokens,
    reasoningEffort:
      override.reasoningEffort !== undefined
        ? override.reasoningEffort === null
          ? null
          : validateReasoningEffort(
              override.reasoningEffort,
              "systemDefaults.reasoningEffort",
            )
        : SYSTEM_AI_DEFAULTS.reasoningEffort,
    systemPromptAddendum:
      override.systemPromptAddendum !== undefined
        ? normalizeOptionalSystemPromptAddendum(
            override.systemPromptAddendum,
            "systemDefaults.systemPromptAddendum",
          )
        : SYSTEM_AI_DEFAULTS.systemPromptAddendum,
  };
}

function resolveSingleField<K extends AiDefaultsCascadeField>(
  field: K,
  systemValues: ResolvedAiDefaultsEffective,
  projectValues: NormalizedLayerValues,
  folderValues: NormalizedLayerValues,
  sessionValues: NormalizedLayerValues,
  lockedSet: ReadonlySet<AiDefaultsLockableField>,
  rejectedOverrides: RejectedAiDefaultOverride[],
): {
  value: ResolvedAiDefaultsEffective[K];
  provenance: AiDefaultsFieldProvenance;
} {
  const sysVal = systemValues[field];
  const projVal = projectValues[field] as
    ResolvedAiDefaultsEffective[K] | undefined;
  const folderVal = folderValues[field] as
    ResolvedAiDefaultsEffective[K] | undefined;
  const sessionVal = sessionValues[field] as
    ResolvedAiDefaultsEffective[K] | undefined;

  if (isLockableField(field) && lockedSet.has(field)) {
    const lockedEffective = (
      projVal !== undefined ? projVal : sysVal
    ) as ResolvedAiDefaultsEffective[K];

    if (folderVal !== undefined && folderVal !== lockedEffective) {
      rejectedOverrides.push({
        field,
        attemptedSource: "folder",
        reason: `Field '${field}' is locked by project policy; folder override rejected.`,
      });
    }
    if (sessionVal !== undefined && sessionVal !== lockedEffective) {
      rejectedOverrides.push({
        field,
        attemptedSource: "session",
        reason: `Field '${field}' is locked by project policy; session override rejected.`,
      });
    }

    return {
      value: lockedEffective,
      provenance: { source: "project_locked", locked: true },
    };
  }

  if (sessionVal !== undefined) {
    return {
      value: sessionVal,
      provenance: { source: "session", locked: false },
    };
  }
  if (folderVal !== undefined) {
    return {
      value: folderVal,
      provenance: { source: "folder", locked: false },
    };
  }
  if (projVal !== undefined) {
    return {
      value: projVal,
      provenance: { source: "project", locked: false },
    };
  }

  return {
    value: sysVal,
    provenance: { source: "system", locked: false },
  };
}

/**
 * Deterministic Project -> Folder -> Session AI defaults cascade resolver.
 *
 * Precedence order:
 *   Project Locked Fields (cannot be overridden by folder/session)
 *   > Session Override
 *   > Folder Override
 *   > Project Default
 *   > System Default
 *
 * Pure function with zero side effects: validates bounds on all provided layers,
 * computes effective values, attributes provenance per field, and collects all
 * rejected overrides attempted against project-locked fields.
 */
export function resolveAiDefaultsCascade(
  input: ResolveAiDefaultsCascadeInput = {},
): ResolveAiDefaultsCascadeResult {
  const systemValues = resolveSystemDefaults(input.systemDefaults);
  const { values: projectValues, lockedSet } = normalizeProjectLayer(
    input.projectDefaults,
  );
  const folderValues = normalizeLayerInput(
    input.folderDefaults,
    "folderDefaults",
  );
  const sessionValues = normalizeLayerInput(
    input.sessionOverrides,
    "sessionOverrides",
  );

  const rejectedOverrides: RejectedAiDefaultOverride[] = [];

  const modelPresetIdRes = resolveSingleField(
    "modelPresetId",
    systemValues,
    projectValues,
    folderValues,
    sessionValues,
    lockedSet,
    rejectedOverrides,
  );
  const modelRefRes = resolveSingleField(
    "modelRef",
    systemValues,
    projectValues,
    folderValues,
    sessionValues,
    lockedSet,
    rejectedOverrides,
  );
  const temperatureRes = resolveSingleField(
    "temperature",
    systemValues,
    projectValues,
    folderValues,
    sessionValues,
    lockedSet,
    rejectedOverrides,
  );
  const topPRes = resolveSingleField(
    "topP",
    systemValues,
    projectValues,
    folderValues,
    sessionValues,
    lockedSet,
    rejectedOverrides,
  );
  const maxTokensRes = resolveSingleField(
    "maxTokens",
    systemValues,
    projectValues,
    folderValues,
    sessionValues,
    lockedSet,
    rejectedOverrides,
  );
  const reasoningEffortRes = resolveSingleField(
    "reasoningEffort",
    systemValues,
    projectValues,
    folderValues,
    sessionValues,
    lockedSet,
    rejectedOverrides,
  );
  const systemPromptAddendumRes = resolveSingleField(
    "systemPromptAddendum",
    systemValues,
    projectValues,
    folderValues,
    sessionValues,
    lockedSet,
    rejectedOverrides,
  );

  return {
    effective: {
      modelPresetId: modelPresetIdRes.value,
      modelRef: modelRefRes.value,
      temperature: temperatureRes.value,
      topP: topPRes.value,
      maxTokens: maxTokensRes.value,
      reasoningEffort: reasoningEffortRes.value,
      systemPromptAddendum: systemPromptAddendumRes.value,
    },
    provenance: {
      modelPresetId: modelPresetIdRes.provenance,
      modelRef: modelRefRes.provenance,
      temperature: temperatureRes.provenance,
      topP: topPRes.provenance,
      maxTokens: maxTokensRes.provenance,
      reasoningEffort: reasoningEffortRes.provenance,
      systemPromptAddendum: systemPromptAddendumRes.provenance,
    },
    rejectedOverrides,
  };
}
