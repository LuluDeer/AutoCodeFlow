/**
 * Declarative SOP Parameterized Launch, Static Validator & Single-Step Debugger
 * frontend contract types and pure deterministic helpers.
 *
 * Paired with backend `@Controller('sop-step-debug')`:
 *  - `GET  /sop-step-debug/:sopId/schema`
 *  - `POST /sop-step-debug/validate-markdown`
 *  - `POST /sop-step-debug/:sopId/debug-step`
 *
 * All contract interfaces live in this page module (and are re-exported via
 * `export type` from `src/api/sopStepDebug.ts`) to keep `check-web-type-drift` at 0.
 */

export type SopParamType =
  | 'text'
  | 'textarea'
  | 'string'
  | 'number'
  | 'select'
  | 'enum'
  | 'boolean'
  | 'env_ref'
  | 'secret_ref';

export type SopApproverPolicy = 'owner' | 'admin' | 'cosign';
export type SopSchemaEnforcement = 'strict' | 'warn' | 'ignore';
export type SopCandidateCategory = 'env' | 'service_slug' | 'limit' | 'url_host';
export type SopStaticDiagnosticSeverity = 'error' | 'warning' | 'info';

export type SopDiagnosticCategory =
  | 'unresolved_ref'
  | 'cycle'
  | 'timeout_retry'
  | 'destructive_guard'
  | 'orphan_branch'
  | 'schema_param'
  | 'structure'
  | 'suggested_param'
  | 'general';

export type SopStepDebuggerTabKey = 'params' | 'validator' | 'debugger';

export interface SopStaticDiagnostic {
  code: string;
  severity: SopStaticDiagnosticSeverity;
  message: string;
  line?: number;
  stepKey?: string;
  paramName?: string;
}

export interface SopParameterDef {
  name: string;
  label: string;
  type: SopParamType;
  required: boolean;
  default?: string | number | boolean | null;
  options?: string[];
  description?: string;
  placeholder?: string;
  /** Optional regex pattern when supplied by extended SOP parameter specs. */
  pattern?: string;
}

export interface SopParsedStep {
  stepKey: string;
  stepNumber: number;
  title: string;
  body: string;
  lineStart: number;
  lineEnd: number;
  referencedParams: string[];
  referencedUpstreamKeys: string[];
}

export interface SopStepGateDef {
  stepKey: string;
  requireApproval: boolean;
  approverPolicy: SopApproverPolicy;
  timeoutMinutes: number;
  outputSchema?: Record<string, unknown>;
  schemaEnforcement: SopSchemaEnforcement;
}

export interface SopCandidateParam {
  suggestedName: string;
  suggestedType: SopParamType;
  literal: string;
  category: SopCandidateCategory;
  occurrences: number;
  lines: number[];
  replacementToken: string;
  reason: string;
}

/** Response from `GET /sop-step-debug/:sopId/schema`. */
export interface SopStepDebugSchemaResponse {
  sopId: string;
  slug: string;
  title: string;
  status: string;
  currentVersion: string | null;
  markdown: string;
  parameters: SopParameterDef[];
  steps: SopParsedStep[];
  stepGates: SopStepGateDef[];
  suggestedParams: SopCandidateParam[];
  warnings: SopStaticDiagnostic[];
}

/** Request payload for `POST /sop-step-debug/validate-markdown`. */
export interface ValidateSopMarkdownRequest {
  markdown: string;
  params?: Record<string, unknown>;
  strictDefaults?: boolean;
}

/** Response from `POST /sop-step-debug/validate-markdown`. */
export interface ValidateSopMarkdownResponse {
  valid: boolean;
  errors: SopStaticDiagnostic[];
  warnings: SopStaticDiagnostic[];
  parameters: SopParameterDef[];
  steps: SopParsedStep[];
  stepGates: SopStepGateDef[];
  suggestedParams: SopCandidateParam[];
}

/** Request payload for `POST /sop-step-debug/:sopId/debug-step`. */
export interface DebugSopStepRequest {
  stepKey: string;
  markdown?: string;
  params?: Record<string, unknown>;
  mockUpstreamOutputs?: Record<string, unknown>;
  sampleOutput?: unknown;
  dryRunTools?: boolean;
}

export interface DebugSopStepGatePolicySummary {
  stepKey: string;
  requireApproval: boolean;
  approverPolicy: SopApproverPolicy;
  timeoutMinutes: number;
  schemaEnforcement: SopSchemaEnforcement;
  hasOutputSchema: boolean;
}

export interface DebugSopStepOutputSchemaResult {
  checked: boolean;
  enforcement: SopSchemaEnforcement;
  valid: boolean;
  blocked: boolean;
  errors: string[];
  warnings: string[];
}

/** Response from `POST /sop-step-debug/:sopId/debug-step`. */
export interface DebugSopStepResponse {
  sopId: string;
  stepKey: string;
  stepTitle: string;
  resolvedPrompt: string;
  missingParams: string[];
  gateTriggered: boolean;
  gatePolicy: DebugSopStepGatePolicySummary | null;
  outputSchemaResult: DebugSopStepOutputSchemaResult;
  warnings: string[];
  dryRunOnly: true;
  dryRunTools: true;
  /** Optional server-reported latency in ms; FE falls back to measured RTT. */
  latencyMs?: number;
  /** Optional diagnostic streams if emitted by an extended runtime. */
  stdout?: string | null;
  stderr?: string | null;
  /** Optional simulated output snapshot if returned by an extended runtime. */
  simulatedOutput?: unknown;
}

/** Props for `<SopStepDebuggerDrawer />`. */
export interface SopStepDebuggerDrawerProps {
  open: boolean;
  sopId: string | null;
  sopName?: string;
  onClose: () => void;
  initialTab?: SopStepDebuggerTabKey;
  /** Optional inline Markdown override for unsaved draft validation/debugging. */
  markdown?: string;
}

/** Normalized finding card consumed by Tab 2 (Static Validator). */
export interface SopValidatorFinding {
  id: string;
  severity: SopStaticDiagnosticSeverity;
  category: SopDiagnosticCategory;
  code: string;
  message: string;
  line?: number;
  stepKey?: string;
  paramName?: string;
  replacementToken?: string;
  literal?: string;
}

export type ParamValidationErrorKind =
  | 'required'
  | 'invalid_number'
  | 'invalid_option'
  | 'pattern_mismatch'
  | 'invalid_boolean';

export interface SopParamFieldError {
  kind: ParamValidationErrorKind;
  detail?: string;
}

export interface TemplatePreviewSegment {
  kind: 'text' | 'resolved' | 'ref_masked' | 'unresolved';
  text: string;
  tokenName?: string;
}

export interface TemplatePreviewResult {
  segments: TemplatePreviewSegment[];
  resolvedCount: number;
  unresolvedNames: string[];
}

export type JsonObjectParseResult =
  | { ok: true; value: Record<string, unknown>; keyCount: number }
  | { ok: false; error: string };

export type OptionalJsonParseResult =
  | { ok: true; hasValue: boolean; value: unknown }
  | { ok: false; error: string };

// ── Pure Helpers ─────────────────────────────────────────────────────────────

export function isSelectParamType(type: SopParamType): boolean {
  return type === 'select' || type === 'enum';
}

export function isRefParamType(type: SopParamType): boolean {
  return type === 'env_ref' || type === 'secret_ref';
}

/**
 * Build initial form state from SOP parameter definitions using declared defaults.
 */
export function buildInitialParamValues(
  parameters: readonly SopParameterDef[],
): Record<string, unknown> {
  const initial: Record<string, unknown> = {};
  for (const param of parameters) {
    if (param.default !== undefined && param.default !== null) {
      initial[param.name] = param.default;
    } else if (param.type === 'boolean') {
      initial[param.name] = false;
    } else {
      initial[param.name] = '';
    }
  }
  return initial;
}

/**
 * Convert form state into a clean launch parameter payload (omitting unset optional empty strings).
 */
export function buildLaunchParamsPayload(
  parameters: readonly SopParameterDef[],
  values: Record<string, unknown>,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const param of parameters) {
    const raw = values[param.name];
    if (raw === undefined || raw === null) continue;
    if (param.type === 'boolean') {
      payload[param.name] = Boolean(raw);
      continue;
    }
    if (param.type === 'number') {
      if (raw === '') continue;
      const num = typeof raw === 'number' ? raw : Number(raw);
      if (Number.isFinite(num)) {
        payload[param.name] = num;
      }
      continue;
    }
    const str = String(raw);
    if (str.trim().length === 0 && !param.required) continue;
    if (str.length > 0) {
      payload[param.name] = str;
    }
  }
  return payload;
}

/**
 * Client-side validation for SOP launch form values (required, type, options, optional regex).
 */
export function validateParamValues(
  parameters: readonly SopParameterDef[],
  values: Record<string, unknown>,
): Record<string, SopParamFieldError> {
  const errors: Record<string, SopParamFieldError> = {};

  for (const param of parameters) {
    const raw = values[param.name];

    if (param.type === 'boolean') {
      if (raw !== undefined && raw !== null && typeof raw !== 'boolean') {
        errors[param.name] = { kind: 'invalid_boolean' };
      }
      continue;
    }

    const isEmpty =
      raw === undefined ||
      raw === null ||
      (typeof raw === 'string' && raw.trim().length === 0);

    if (isEmpty) {
      if (param.required) {
        errors[param.name] = { kind: 'required' };
      }
      continue;
    }

    if (param.type === 'number') {
      const num = typeof raw === 'number' ? raw : Number(raw);
      if (!Number.isFinite(num)) {
        errors[param.name] = { kind: 'invalid_number' };
      }
      continue;
    }

    const strVal = String(raw);

    if (
      isSelectParamType(param.type) &&
      Array.isArray(param.options) &&
      param.options.length > 0 &&
      !param.options.includes(strVal)
    ) {
      errors[param.name] = {
        kind: 'invalid_option',
        detail: param.options.join(', '),
      };
      continue;
    }

    if (param.pattern && param.pattern.trim().length > 0) {
      try {
        const re = new RegExp(param.pattern);
        if (!re.test(strVal)) {
          errors[param.name] = {
            kind: 'pattern_mismatch',
            detail: param.pattern,
          };
        }
      } catch {
        // Ignore malformed server-supplied pattern rather than blocking launch form.
      }
    }
  }

  return errors;
}

const TEMPLATE_TOKEN_RE = /\{\{\s*(params\.)?([A-Za-z0-9_.-]+)\s*\}\}/g;

/**
 * Resolve `{{params.<name>}}` (and declared `{{<name>}}`) tokens into safe React segments.
 * Never produces HTML strings; secret/env references are masked cleanly for display.
 */
export function resolveTemplatePreview(
  template: string,
  parameters: readonly SopParameterDef[],
  values: Record<string, unknown>,
): TemplatePreviewResult {
  if (!template) {
    return { segments: [], resolvedCount: 0, unresolvedNames: [] };
  }

  const paramByName = new Map<string, SopParameterDef>();
  for (const p of parameters) {
    paramByName.set(p.name, p);
  }

  const segments: TemplatePreviewSegment[] = [];
  const unresolvedSet = new Set<string>();
  let resolvedCount = 0;
  let lastIndex = 0;

  TEMPLATE_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TEMPLATE_TOKEN_RE.exec(template)) !== null) {
    const fullMatch = match[0];
    const hasParamsPrefix = Boolean(match[1]);
    const name = match[2];
    const start = match.index;

    // Leave upstream step references (`{{steps.foo.output}}`, `{{upstream.foo}}`) as plain text.
    if (!hasParamsPrefix && (name.startsWith('steps.') || name.startsWith('upstream.'))) {
      continue;
    }

    if (start > lastIndex) {
      segments.push({ kind: 'text', text: template.slice(lastIndex, start) });
    }

    const def = paramByName.get(name);
    const val = values[name] !== undefined && values[name] !== '' ? values[name] : def?.default;
    const hasValue =
      val !== undefined &&
      val !== null &&
      (typeof val !== 'string' || val.trim().length > 0);

    if (hasValue) {
      resolvedCount += 1;
      if (def && isRefParamType(def.type)) {
        segments.push({
          kind: 'ref_masked',
          text: `[REF:${String(val)}]`,
          tokenName: name,
        });
      } else {
        segments.push({
          kind: 'resolved',
          text: String(val),
          tokenName: name,
        });
      }
    } else {
      unresolvedSet.add(name);
      segments.push({
        kind: 'unresolved',
        text: fullMatch,
        tokenName: name,
      });
    }

    lastIndex = start + fullMatch.length;
  }

  if (lastIndex < template.length) {
    segments.push({ kind: 'text', text: template.slice(lastIndex) });
  }

  return {
    segments,
    resolvedCount,
    unresolvedNames: [...unresolvedSet],
  };
}

/**
 * Categorize BE-6 static diagnostic codes into operator-facing reliability categories.
 */
export function categorizeSopDiagnostic(code: string): SopDiagnosticCategory {
  const upper = code.toUpperCase();
  if (
    upper === 'SOP_PARAM_UNDECLARED' ||
    upper === 'SOP_PLACEHOLDER_INVALID' ||
    upper === 'SOP_UPSTREAM_STEP_UNKNOWN' ||
    upper === 'SOP_PARAM_REQUIRED_MISSING' ||
    upper.includes('UNRESOLVED')
  ) {
    return 'unresolved_ref';
  }
  if (
    upper === 'SOP_UPSTREAM_STEP_ORDER' ||
    upper.includes('CYCLE') ||
    upper.includes('CIRCULAR')
  ) {
    return 'cycle';
  }
  if (
    upper === 'SOP_STEP_GATE_INVALID_TIMEOUT' ||
    upper === 'SOP_STEP_GATE_INVALID_APPROVER_POLICY' ||
    upper === 'SOP_STEP_GATE_INVALID_ENFORCEMENT' ||
    upper === 'SOP_STEP_GATE_INVALID_OUTPUT_SCHEMA' ||
    upper === 'SOP_STEP_GATE_INVALID_ENTRY' ||
    upper === 'SOP_STEP_GATE_DUPLICATE' ||
    upper.includes('TIMEOUT') ||
    upper.includes('RETRY')
  ) {
    return 'timeout_retry';
  }
  if (
    upper.startsWith('SOP_SCAN_') ||
    upper.includes('DESTRUCTIVE') ||
    upper.includes('UNGUARDED')
  ) {
    return 'destructive_guard';
  }
  if (
    upper === 'SOP_STEP_GATE_DANGLING' ||
    upper === 'SOP_STEP_DUPLICATE_KEY' ||
    upper === 'SOP_STEPS_EMPTY' ||
    upper === 'SOP_PARAM_UNUSED' ||
    upper.includes('ORPHAN') ||
    upper.includes('UNREACHABLE')
  ) {
    return 'orphan_branch';
  }
  if (upper.startsWith('SOP_PARAM_')) {
    return 'schema_param';
  }
  if (
    upper.startsWith('SOP_MARKDOWN_') ||
    upper.startsWith('SOP_FRONTMATTER_') ||
    upper.startsWith('SOP_META_')
  ) {
    return 'structure';
  }
  if (upper === 'SOP_SUGGESTED_PARAM') {
    return 'suggested_param';
  }
  return 'general';
}

/**
 * Merge errors, warnings, and detected candidate params (as info suggestions) into categorized findings.
 */
export function buildNormalizedFindings(
  response: ValidateSopMarkdownResponse,
): SopValidatorFinding[] {
  const findings: SopValidatorFinding[] = [];

  response.errors.forEach((item, idx) => {
    findings.push({
      id: `err-${idx}-${item.code}-${item.stepKey ?? 'global'}-${item.line ?? 0}`,
      severity: 'error',
      category: categorizeSopDiagnostic(item.code),
      code: item.code,
      message: item.message,
      line: item.line,
      stepKey: item.stepKey,
      paramName: item.paramName,
    });
  });

  response.warnings.forEach((item, idx) => {
    const sev: SopStaticDiagnosticSeverity = item.severity === 'info' ? 'info' : 'warning';
    findings.push({
      id: `warn-${idx}-${item.code}-${item.stepKey ?? 'global'}-${item.line ?? 0}`,
      severity: sev,
      category: categorizeSopDiagnostic(item.code),
      code: item.code,
      message: item.message,
      line: item.line,
      stepKey: item.stepKey,
      paramName: item.paramName,
    });
  });

  response.suggestedParams.forEach((cand, idx) => {
    findings.push({
      id: `info-cand-${idx}-${cand.suggestedName}`,
      severity: 'info',
      category: 'suggested_param',
      code: 'SOP_SUGGESTED_PARAM',
      message: cand.reason,
      line: cand.lines[0],
      paramName: cand.suggestedName,
      replacementToken: cand.replacementToken,
      literal: cand.literal,
    });
  });

  return findings;
}

/**
 * Build a realistic sample `mockUpstreamOutputs` JSON object for the selected step.
 */
export function buildSampleMockUpstream(
  step: SopParsedStep | undefined,
  allSteps: readonly SopParsedStep[],
): Record<string, unknown> {
  if (!step) {
    return {};
  }

  const keys = new Set<string>();
  for (const upstreamKey of step.referencedUpstreamKeys) {
    if (upstreamKey.trim()) keys.add(upstreamKey.trim());
  }

  // If the step has no explicit upstream refs, include preceding steps as helpful context.
  if (keys.size === 0) {
    for (const candidate of allSteps) {
      if (candidate.stepNumber < step.stepNumber) {
        keys.add(candidate.stepKey);
      }
    }
  }

  const sample: Record<string, unknown> = {};
  for (const key of keys) {
    const upstreamStep = allSteps.find((s) => s.stepKey === key);
    sample[key] = {
      status: 'succeeded',
      stepKey: key,
      summary: upstreamStep
        ? `Mock output from ${upstreamStep.title}`
        : `Mock upstream output for ${key}`,
      metrics: {
        checkedCount: 3,
        errorCount: 0,
      },
    };
  }

  return sample;
}

/**
 * Build a starter sample output object from a step gate's JSON-Schema-like `outputSchema`.
 */
export function buildSampleOutputFromSchema(
  schema?: Record<string, unknown>,
): Record<string, unknown> {
  if (!schema || typeof schema !== 'object') {
    return { status: 'ok', summary: 'Dry-run sample output' };
  }

  const props = schema['properties'];
  if (!props || typeof props !== 'object' || Array.isArray(props)) {
    return { status: 'ok', summary: 'Dry-run sample output' };
  }

  const result: Record<string, unknown> = {};
  for (const [key, rawDef] of Object.entries(props as Record<string, unknown>)) {
    const def = rawDef && typeof rawDef === 'object' ? (rawDef as Record<string, unknown>) : {};
    const enumVals = def['enum'];
    if (Array.isArray(enumVals) && enumVals.length > 0) {
      result[key] = enumVals[0];
      continue;
    }
    if (def['default'] !== undefined) {
      result[key] = def['default'];
      continue;
    }
    const type = def['type'];
    if (type === 'number' || type === 'integer') {
      result[key] = 1;
    } else if (type === 'boolean') {
      result[key] = true;
    } else if (type === 'array') {
      result[key] = [];
    } else if (type === 'object') {
      result[key] = {};
    } else {
      result[key] = `sample_${key}`;
    }
  }

  return Object.keys(result).length > 0 ? result : { status: 'ok' };
}

/**
 * Strictly parse a JSON string expecting a plain JSON object (or empty string -> `{}`).
 */
export function parseJsonObjectStrict(raw: string): JsonObjectParseResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: {}, keyCount: 0 };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'Root value must be a JSON object ({ ... }).' };
    }
    const record = parsed as Record<string, unknown>;
    return { ok: true, value: record, keyCount: Object.keys(record).length };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg };
  }
}

/**
 * Parse an optional JSON value (empty string -> `{ ok: true, hasValue: false, value: undefined }`).
 */
export function parseOptionalJsonValue(raw: string): OptionalJsonParseResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, hasValue: false, value: undefined };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return { ok: true, hasValue: true, value: parsed };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg };
  }
}
