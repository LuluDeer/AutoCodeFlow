/**
 * Wave 56 上下文预算/固定项（BE-7）与工具调用预检沙箱（BE-10）API 客户端。
 *
 * 后端路由契约（`client` 的 baseURL 已含 `/api`，响应拦截器已拆 `{ code, data }` 信封）：
 * - `GET  /agent/context-pins/sessions/:sessionId/breakdown?reservedOutputTokens=N`
 * - `PUT  /agent/context-pins/sessions/:sessionId/pins`
 * - `POST /agent/context-pins/pack-preview`
 * - `POST /agent/tool-sandbox/preflight`
 * - `POST /agent/tool-sandbox/preflight-batch`
 *
 * 类型策略：本文件禁止任何顶层 `interface` / `type X = ...` 声明，所有类型定义均
 * 集中于 `src/components/workbench/contextPinsSandboxTypes.ts` 并经由 `export type`
 * 重导出，确保 `check-web-type-drift` 零新增漂移。
 */
import { client } from './client';
import {
  CONTEXT_LAYER_KEYS,
  CONTEXT_PACK_TIERS,
  CONTEXT_PINS_MAX_ITEMS,
  CONTEXT_PIN_CONTENT_MAX_CHARS,
  CONTEXT_WINDOW_PRESETS,
  PACK_ITEM_STATUSES,
  PINNED_CONTEXT_KINDS,
  PINNED_CONTEXT_PRIORITIES,
  RESERVED_OUTPUT_TOKENS_DEFAULT,
  RESERVED_OUTPUT_TOKENS_MAX,
  RESERVED_OUTPUT_TOKENS_MIN,
  TOOL_SANDBOX_FINAL_VERDICTS,
  TOOL_SANDBOX_MAX_PAYLOAD_BYTES,
  TOOL_SANDBOX_RISK_TIERS,
  TOOL_SANDBOX_SHELL_VERDICTS,
  type ContextLayerKey,
  type ContextLayerShareItem,
  type ContextPackItemDecision,
  type ContextPackTier,
  type ContextPackingWindowResult,
  type ContextWindowPresetTokens,
  type PackItemStatus,
  type PackPreviewDto,
  type PackPreviewItemInputDto,
  type PackPreviewResponseDto,
  type PackPreviewSource,
  type PackableContextLayerKey,
  type PinnedContextItem,
  type PinnedContextItemInputDto,
  type PinnedContextKind,
  type PinnedContextPriority,
  type PreflightToolCallBatchRequest,
  type PreflightToolCallRequest,
  type SessionBreakdownResponseDto,
  type SessionTokenBreakdown,
  type ToolSandboxEnvironment,
  type ToolSandboxFinalVerdict,
  type ToolSandboxGovernanceReport,
  type ToolSandboxHygieneIssue,
  type ToolSandboxHygieneIssueCode,
  type ToolSandboxHygieneReport,
  type ToolSandboxMatchedRule,
  type ToolSandboxPreflightBatchResponse,
  type ToolSandboxPreflightResponse,
  type ToolSandboxRedactedPreview,
  type ToolSandboxRiskTier,
  type ToolSandboxSecretLeakFinding,
  type ToolSandboxSecretLeakKind,
  type ToolSandboxShellClassification,
  type ToolSandboxShellSegment,
  type ToolSandboxShellVerdict,
  type ToolSandboxVerdictSource,
  type UpdateContextPinsDto,
  type UpdateContextPinsResponseDto,
} from '../components/workbench/contextPinsSandboxTypes';

export type {
  ContextLayerKey,
  ContextLayerShareItem,
  ContextPackItemDecision,
  ContextPackTier,
  ContextPackingWindowResult,
  ContextWindowPresetTokens,
  PackItemStatus,
  PackPreviewDto,
  PackPreviewItemInputDto,
  PackPreviewResponseDto,
  PackPreviewSource,
  PackableContextLayerKey,
  PinnedContextItem,
  PinnedContextItemInputDto,
  PinnedContextKind,
  PinnedContextPriority,
  PreflightToolCallBatchRequest,
  PreflightToolCallRequest,
  SessionBreakdownResponseDto,
  SessionTokenBreakdown,
  ToolSandboxEnvironment,
  ToolSandboxFinalVerdict,
  ToolSandboxGovernanceReport,
  ToolSandboxHygieneIssue,
  ToolSandboxHygieneIssueCode,
  ToolSandboxHygieneReport,
  ToolSandboxMatchedRule,
  ToolSandboxPreflightBatchResponse,
  ToolSandboxPreflightResponse,
  ToolSandboxRedactedPreview,
  ToolSandboxRiskTier,
  ToolSandboxSecretLeakFinding,
  ToolSandboxSecretLeakKind,
  ToolSandboxShellClassification,
  ToolSandboxShellSegment,
  ToolSandboxShellVerdict,
  ToolSandboxVerdictSource,
  UpdateContextPinsDto,
  UpdateContextPinsResponseDto,
};

const PIN_KIND_SET = new Set<string>(PINNED_CONTEXT_KINDS);
const PIN_PRIORITY_SET = new Set<string>(PINNED_CONTEXT_PRIORITIES);
const PACK_TIER_SET = new Set<string>(CONTEXT_PACK_TIERS);
const PACK_STATUS_SET = new Set<string>(PACK_ITEM_STATUSES);
const PACKABLE_LAYER_SET = new Set<string>(
  CONTEXT_LAYER_KEYS.filter((k) => k !== 'reservedOutput'),
);
const SHELL_VERDICT_SET = new Set<string>(TOOL_SANDBOX_SHELL_VERDICTS);
const FINAL_VERDICT_SET = new Set<string>(TOOL_SANDBOX_FINAL_VERDICTS);
const RISK_TIER_SET = new Set<string>(TOOL_SANDBOX_RISK_TIERS);

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function asNonNegativeInt(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.round(value));
  }
  return fallback;
}

function asFiniteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

export function clampReservedOutputTokens(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return RESERVED_OUTPUT_TOKENS_DEFAULT;
  }
  return Math.min(
    RESERVED_OUTPUT_TOKENS_MAX,
    Math.max(RESERVED_OUTPUT_TOKENS_MIN, Math.round(value)),
  );
}

function normalizePinKind(value: unknown): PinnedContextKind {
  return typeof value === 'string' && PIN_KIND_SET.has(value)
    ? (value as PinnedContextKind)
    : 'fact';
}

function normalizePinPriority(value: unknown): PinnedContextPriority {
  return typeof value === 'string' && PIN_PRIORITY_SET.has(value)
    ? (value as PinnedContextPriority)
    : 'normal';
}

function normalizePinnedItem(raw: unknown, idx: number): PinnedContextItem {
  const rec = asRecord(raw);
  const id = asString(rec.id).trim() || `pin-${idx + 1}`;
  return {
    id,
    kind: normalizePinKind(rec.kind),
    label: asString(rec.label),
    content: asString(rec.content),
    priority: normalizePinPriority(rec.priority),
    estimatedTokens: asNonNegativeInt(rec.estimatedTokens, 0),
    ...(typeof rec.updatedAt === 'string' && rec.updatedAt.trim()
      ? { updatedAt: rec.updatedAt }
      : {}),
  };
}

function normalizeBreakdown(raw: unknown): SessionTokenBreakdown {
  const rec = asRecord(raw);
  const systemPrompt = asNonNegativeInt(rec.systemPrompt, 0);
  const workspaceRules = asNonNegativeInt(rec.workspaceRules, 0);
  const toolSchemas = asNonNegativeInt(rec.toolSchemas, 0);
  const pinnedContext = asNonNegativeInt(rec.pinnedContext, 0);
  const kbRag = asNonNegativeInt(rec.kbRag, 0);
  const conversationHistory = asNonNegativeInt(rec.conversationHistory, 0);
  const toolOutputs = asNonNegativeInt(rec.toolOutputs, 0);
  const reservedOutput = asNonNegativeInt(rec.reservedOutput, 0);
  const computedSum =
    systemPrompt +
    workspaceRules +
    toolSchemas +
    pinnedContext +
    kbRag +
    conversationHistory +
    toolOutputs +
    reservedOutput;
  const totalEstimatedTokens = asNonNegativeInt(rec.totalEstimatedTokens, computedSum);
  return {
    systemPrompt,
    workspaceRules,
    toolSchemas,
    pinnedContext,
    kbRag,
    conversationHistory,
    toolOutputs,
    reservedOutput,
    totalEstimatedTokens,
  };
}

function normalizePackDecision(raw: unknown, idx: number): ContextPackItemDecision {
  const rec = asRecord(raw);
  const layerRaw = asString(rec.layer);
  const layer: PackableContextLayerKey = PACKABLE_LAYER_SET.has(layerRaw)
    ? (layerRaw as PackableContextLayerKey)
    : 'conversationHistory';
  const tierRaw = asString(rec.tier);
  const tier: ContextPackTier = PACK_TIER_SET.has(tierRaw)
    ? (tierRaw as ContextPackTier)
    : 'recent_turns';
  const statusRaw = asString(rec.status);
  const status: PackItemStatus = PACK_STATUS_SET.has(statusRaw)
    ? (statusRaw as PackItemStatus)
    : 'survive';

  return {
    id: asString(rec.id).trim() || `item-${idx + 1}`,
    label: asString(rec.label),
    layer,
    tier,
    ...(typeof rec.priority === 'string' && PIN_PRIORITY_SET.has(rec.priority)
      ? { priority: rec.priority as PinnedContextPriority }
      : {}),
    ...(typeof rec.pinnedKind === 'string' && PIN_KIND_SET.has(rec.pinnedKind)
      ? { pinnedKind: rec.pinnedKind as PinnedContextKind }
      : {}),
    estimatedTokens: asNonNegativeInt(rec.estimatedTokens, 0),
    allocatedTokens: asNonNegativeInt(rec.allocatedTokens, 0),
    truncatedTokens: asNonNegativeInt(rec.truncatedTokens, 0),
    status,
    evictionReason: asNullableString(rec.evictionReason),
  };
}

function normalizeWindowResult(raw: unknown): ContextPackingWindowResult {
  const rec = asRecord(raw);
  const items = Array.isArray(rec.items)
    ? rec.items.map((item, idx) => normalizePackDecision(item, idx))
    : [];
  const targetWindowTokens = asNonNegativeInt(rec.targetWindowTokens, 0);
  const reservedOutputTokens = asNonNegativeInt(
    rec.reservedOutputTokens,
    RESERVED_OUTPUT_TOKENS_DEFAULT,
  );
  const availableBudgetTokens = asNonNegativeInt(
    rec.availableBudgetTokens,
    Math.max(0, targetWindowTokens - reservedOutputTokens),
  );
  const requestedTokens = asNonNegativeInt(rec.requestedTokens, 0);
  const packedTokens = asNonNegativeInt(rec.packedTokens, 0);
  const totalUsedTokens = asNonNegativeInt(
    rec.totalUsedTokens,
    packedTokens + reservedOutputTokens,
  );
  const headroomTokens =
    typeof rec.headroomTokens === 'number' && Number.isFinite(rec.headroomTokens)
      ? Math.round(rec.headroomTokens)
      : targetWindowTokens - totalUsedTokens;

  return {
    targetWindowTokens,
    reservedOutputTokens,
    availableBudgetTokens,
    requestedTokens,
    packedTokens,
    totalUsedTokens,
    headroomTokens,
    utilizationPct: Math.max(0, Math.round(asFiniteNumber(rec.utilizationPct, 0) * 10) / 10),
    fitsCompletely: Boolean(rec.fitsCompletely),
    surviveCount: asNonNegativeInt(
      rec.surviveCount,
      items.filter((i) => i.status === 'survive').length,
    ),
    truncatedCount: asNonNegativeInt(
      rec.truncatedCount,
      items.filter((i) => i.status === 'truncated').length,
    ),
    evictedCount: asNonNegativeInt(
      rec.evictedCount,
      items.filter((i) => i.status === 'evicted').length,
    ),
    pinnedSurviveCount: asNonNegativeInt(rec.pinnedSurviveCount, 0),
    pinnedTotalCount: asNonNegativeInt(rec.pinnedTotalCount, 0),
    evictedTokens: asNonNegativeInt(rec.evictedTokens, 0),
    items,
  };
}

function normalizeBreakdownResponse(
  raw: unknown,
  fallbackSessionId: string,
): SessionBreakdownResponseDto {
  const rec = asRecord(raw);
  const pinnedItems = Array.isArray(rec.pinnedItems)
    ? rec.pinnedItems.map((item, idx) => normalizePinnedItem(item, idx))
    : [];
  const windows = Array.isArray(rec.windows)
    ? rec.windows.map((w) => normalizeWindowResult(w))
    : [];
  const recommendedMinWindowTokens =
    typeof rec.recommendedMinWindowTokens === 'number' &&
    Number.isFinite(rec.recommendedMinWindowTokens)
      ? Math.round(rec.recommendedMinWindowTokens)
      : null;

  return {
    sessionId: asString(rec.sessionId).trim() || fallbackSessionId,
    sessionKind: asString(rec.sessionKind, 'chat'),
    stepCount: asNonNegativeInt(rec.stepCount, 0),
    maxPinnedItems: asNonNegativeInt(rec.maxPinnedItems, CONTEXT_PINS_MAX_ITEMS),
    maxPinnedContentChars: asNonNegativeInt(
      rec.maxPinnedContentChars,
      CONTEXT_PIN_CONTENT_MAX_CHARS,
    ),
    pinnedItems,
    breakdown: normalizeBreakdown(rec.breakdown),
    windows,
    recommendedMinWindowTokens,
  };
}

function normalizePackPreviewResponse(
  raw: unknown,
  fallbackSessionId: string | null,
): PackPreviewResponseDto {
  const rec = asRecord(raw);
  const sourceRaw = asString(rec.source);
  const source: PackPreviewSource =
    sourceRaw === 'session' || sourceRaw === 'inline' || sourceRaw === 'hybrid'
      ? sourceRaw
      : fallbackSessionId
        ? 'session'
        : 'inline';
  const targetWindows = Array.isArray(rec.targetWindows)
    ? rec.targetWindows
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0)
        .map((v) => Math.round(v))
    : [...CONTEXT_WINDOW_PRESETS];
  const windows = Array.isArray(rec.windows)
    ? rec.windows.map((w) => normalizeWindowResult(w))
    : [];
  const recommendedMinWindowTokens =
    typeof rec.recommendedMinWindowTokens === 'number' &&
    Number.isFinite(rec.recommendedMinWindowTokens)
      ? Math.round(rec.recommendedMinWindowTokens)
      : null;

  return {
    source,
    sessionId: asNullableString(rec.sessionId) ?? fallbackSessionId,
    reservedOutputTokens: asNonNegativeInt(
      rec.reservedOutputTokens,
      RESERVED_OUTPUT_TOKENS_DEFAULT,
    ),
    targetWindows,
    breakdown: normalizeBreakdown(rec.breakdown),
    windows,
    recommendedMinWindowTokens,
  };
}

function normalizeShellVerdict(value: unknown): ToolSandboxShellVerdict | null {
  return typeof value === 'string' && SHELL_VERDICT_SET.has(value)
    ? (value as ToolSandboxShellVerdict)
    : null;
}

function normalizeFinalVerdict(value: unknown): ToolSandboxFinalVerdict {
  return typeof value === 'string' && FINAL_VERDICT_SET.has(value)
    ? (value as ToolSandboxFinalVerdict)
    : 'require_approval';
}

function normalizeRiskTier(value: unknown): ToolSandboxRiskTier {
  return typeof value === 'string' && RISK_TIER_SET.has(value)
    ? (value as ToolSandboxRiskTier)
    : 'medium';
}

function normalizePreflightResponse(
  raw: unknown,
  fallbackToolName: string,
): ToolSandboxPreflightResponse {
  const rec = asRecord(raw);
  const hygieneRec = asRecord(rec.hygiene);
  const shellRec = asRecord(rec.shellClassification);
  const govRec = asRecord(rec.governance);
  const previewRec = asRecord(rec.redactedPreview);
  const countsRec = asRecord(govRec.evaluatedRuleCounts);

  const secretLeakFindings: ToolSandboxSecretLeakFinding[] = Array.isArray(
    hygieneRec.secretLeakFindings,
  )
    ? hygieneRec.secretLeakFindings.map((item) => {
        const f = asRecord(item);
        return {
          path: asString(f.path, '$'),
          kind: (asString(f.kind, 'sensitive_field') as ToolSandboxSecretLeakKind),
          redactedPreview: asString(f.redactedPreview, '[REDACTED]'),
          severity: f.severity === 'high' ? 'high' : 'medium',
        };
      })
    : [];

  const issues: ToolSandboxHygieneIssue[] = Array.isArray(hygieneRec.issues)
    ? hygieneRec.issues.map((item) => {
        const iss = asRecord(item);
        return {
          code: (asString(iss.code, 'invalid_args_structure') as ToolSandboxHygieneIssueCode),
          severity: iss.severity === 'error' ? 'error' : 'warning',
          path: asString(iss.path, '$'),
          message: asString(iss.message),
        };
      })
    : [];

  const segments: ToolSandboxShellSegment[] = Array.isArray(shellRec.segments)
    ? shellRec.segments.map((item) => {
        const seg = asRecord(item);
        return {
          raw: asString(seg.raw),
          command: asString(seg.command),
          verdict: normalizeShellVerdict(seg.verdict) ?? 'mutating_or_unknown',
          reason: asString(seg.reason),
        };
      })
    : [];

  const matchedRules: ToolSandboxMatchedRule[] = Array.isArray(govRec.matchedRules)
    ? govRec.matchedRules.map((item) => {
        const r = asRecord(item);
        const sourceRaw = asString(r.source);
        const scopeRaw = asString(r.scope);
        return {
          source:
            sourceRaw === 'system_denylist' ||
            sourceRaw === 'permission_rule' ||
            sourceRaw === 'approval_auto_policy'
              ? sourceRaw
              : 'permission_rule',
          ruleId: asString(r.ruleId),
          ruleName: asString(r.ruleName),
          scope:
            scopeRaw === 'system' ||
            scopeRaw === 'global' ||
            scopeRaw === 'project' ||
            scopeRaw === 'employee'
              ? scopeRaw
              : 'global',
          priority: asFiniteNumber(r.priority, 0),
          effect: asString(r.effect),
          winning: Boolean(r.winning),
          reason: asString(r.reason),
        };
      })
    : [];

  const toolName = asString(rec.toolName).trim() || fallbackToolName;

  return {
    executed: false,
    dryRunOnly: true,
    evaluatedAt: asString(rec.evaluatedAt),
    toolName,
    environment: asNullableString(rec.environment),
    projectId: asNullableString(rec.projectId),
    employeeId: asNullableString(rec.employeeId),
    hygiene: {
      passed: Boolean(hygieneRec.passed),
      blocked: Boolean(hygieneRec.blocked),
      payloadBytes: asNonNegativeInt(hygieneRec.payloadBytes, 0),
      maxPayloadBytes: asNonNegativeInt(
        hygieneRec.maxPayloadBytes,
        TOOL_SANDBOX_MAX_PAYLOAD_BYTES,
      ),
      prototypeKeysFound: asStringArray(hygieneRec.prototypeKeysFound),
      nullBytePaths: asStringArray(hygieneRec.nullBytePaths),
      oversized: Boolean(hygieneRec.oversized),
      secretLeakCount: asNonNegativeInt(
        hygieneRec.secretLeakCount,
        secretLeakFindings.length,
      ),
      secretLeakFindings,
      issues,
    },
    shellClassification: {
      applicable: Boolean(shellRec.applicable),
      commandRedacted: asNullableString(shellRec.commandRedacted),
      verdict: normalizeShellVerdict(shellRec.verdict),
      ...(typeof shellRec.hardDenyCategory === 'string' && shellRec.hardDenyCategory.trim()
        ? { hardDenyCategory: shellRec.hardDenyCategory }
        : {}),
      segments,
      summary: asString(shellRec.summary),
    },
    governance: {
      finalVerdict: normalizeFinalVerdict(govRec.finalVerdict),
      verdictSource: (asString(
        govRec.verdictSource,
        'default_require_approval',
      ) as ToolSandboxVerdictSource),
      effectiveRiskTier: normalizeRiskTier(govRec.effectiveRiskTier),
      isReadOnly: Boolean(govRec.isReadOnly),
      matchedRules,
      decisionTrace: asStringArray(govRec.decisionTrace),
      evaluatedRuleCounts: {
        permissionRules: asNonNegativeInt(countsRec.permissionRules, 0),
        approvalAutoPolicies: asNonNegativeInt(countsRec.approvalAutoPolicies, 0),
      },
      degradedSources: asStringArray(govRec.degradedSources),
    },
    redactedPreview: {
      toolName: asString(previewRec.toolName).trim() || toolName,
      command: asNullableString(previewRec.command),
      args: asRecord(previewRec.args),
      auditSummary: asString(previewRec.auditSummary),
      redactedFieldPaths: asStringArray(previewRec.redactedFieldPaths),
      truncated: Boolean(previewRec.truncated),
    },
  };
}

/**
 * GET /agent/context-pins/sessions/:sessionId/breakdown
 * 获取会话 8 层上下文 Token 拆解、已固定上下文条目与多窗口存活预估。
 */
export async function fetchSessionContextBreakdown(
  sessionId: string,
  options?: { reservedOutputTokens?: number },
  signal?: AbortSignal,
): Promise<SessionBreakdownResponseDto> {
  const trimmedSessionId = sessionId.trim();
  const params: Record<string, number> = {};
  if (options?.reservedOutputTokens !== undefined) {
    params.reservedOutputTokens = clampReservedOutputTokens(options.reservedOutputTokens);
  }
  const raw = await client.get<unknown>(
    `/agent/context-pins/sessions/${encodeURIComponent(trimmedSessionId)}/breakdown`,
    {
      ...(Object.keys(params).length > 0 ? { params } : {}),
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    },
  );
  return normalizeBreakdownResponse(raw, trimmedSessionId);
}

/**
 * PUT /agent/context-pins/sessions/:sessionId/pins
 * 原子覆写会话的固定上下文集合（最多 20 条）并返回最新拆解与存活摘要。
 */
export async function updateSessionContextPins(
  sessionId: string,
  payload: UpdateContextPinsDto,
  signal?: AbortSignal,
): Promise<UpdateContextPinsResponseDto> {
  const trimmedSessionId = sessionId.trim();
  const body: UpdateContextPinsDto = {
    items: payload.items.map((item) => ({
      id: item.id.trim(),
      kind: item.kind,
      label: item.label.trim(),
      content: item.content,
      priority: item.priority,
    })),
    ...(payload.reservedOutputTokens !== undefined
      ? { reservedOutputTokens: clampReservedOutputTokens(payload.reservedOutputTokens) }
      : {}),
  };
  const raw = await client.put<unknown>(
    `/agent/context-pins/sessions/${encodeURIComponent(trimmedSessionId)}/pins`,
    body,
    {
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    },
  );
  const base = normalizeBreakdownResponse(raw, trimmedSessionId);
  const rec = asRecord(raw);
  return {
    ...base,
    updatedAt: asString(rec.updatedAt),
  };
}

/**
 * POST /agent/context-pins/pack-preview
 * 多窗口（32k / 64k / 128k / 200k）打包存活模拟（支持未保存 pinsOverride 干跑）。
 */
export async function previewContextPack(
  payload: PackPreviewDto,
  signal?: AbortSignal,
): Promise<PackPreviewResponseDto> {
  const trimmedSessionId = payload.sessionId?.trim() || undefined;
  const body: PackPreviewDto = {
    ...(trimmedSessionId ? { sessionId: trimmedSessionId } : {}),
    ...(payload.items ? { items: payload.items } : {}),
    ...(payload.pinsOverride
      ? {
          pinsOverride: payload.pinsOverride.map((item) => ({
            id: item.id.trim(),
            kind: item.kind,
            label: item.label.trim(),
            content: item.content,
            priority: item.priority,
          })),
        }
      : {}),
    ...(payload.targetWindows && payload.targetWindows.length > 0
      ? { targetWindows: payload.targetWindows }
      : {}),
    ...(payload.reservedOutputTokens !== undefined
      ? { reservedOutputTokens: clampReservedOutputTokens(payload.reservedOutputTokens) }
      : {}),
  };
  const raw = await client.post<unknown>('/agent/context-pins/pack-preview', body, {
    ...(signal ? { signal } : {}),
    skipGlobalToast: true,
  });
  return normalizePackPreviewResponse(raw, trimmedSessionId ?? null);
}

/**
 * POST /agent/tool-sandbox/preflight
 * 零执行工具调用预检（参数卫生/凭据泄露 + Shell 深度只读分类 + 治理终裁 + 脱敏审计预览）。
 */
export async function preflightToolCall(
  payload: PreflightToolCallRequest,
  signal?: AbortSignal,
): Promise<ToolSandboxPreflightResponse> {
  const trimmedToolName = payload.toolName.trim();
  const body: PreflightToolCallRequest = {
    toolName: trimmedToolName,
    ...(payload.args !== undefined ? { args: payload.args } : {}),
    ...(payload.command !== undefined && payload.command.trim()
      ? { command: payload.command }
      : {}),
    ...(payload.riskTier ? { riskTier: payload.riskTier } : {}),
    ...(payload.projectId?.trim() ? { projectId: payload.projectId.trim() } : {}),
    ...(payload.employeeId?.trim() ? { employeeId: payload.employeeId.trim() } : {}),
    ...(payload.environment?.trim() ? { environment: payload.environment.trim() } : {}),
  };
  const raw = await client.post<unknown>('/agent/tool-sandbox/preflight', body, {
    ...(signal ? { signal } : {}),
    skipGlobalToast: true,
  });
  return normalizePreflightResponse(raw, trimmedToolName);
}

/**
 * POST /agent/tool-sandbox/preflight-batch
 * 批量零执行工具调用预检（1..20 条）。
 */
export async function preflightToolCallBatch(
  payload: PreflightToolCallBatchRequest,
  signal?: AbortSignal,
): Promise<ToolSandboxPreflightBatchResponse> {
  const raw = await client.post<unknown>('/agent/tool-sandbox/preflight-batch', payload, {
    ...(signal ? { signal } : {}),
    skipGlobalToast: true,
  });
  const rec = asRecord(raw);
  const results = Array.isArray(rec.results)
    ? rec.results.map((item, idx) =>
        normalizePreflightResponse(item, payload.calls[idx]?.toolName ?? 'tool'),
      )
    : [];
  return {
    executed: false,
    dryRunOnly: true,
    evaluatedAt: asString(rec.evaluatedAt),
    totalCount: asNonNegativeInt(rec.totalCount, results.length),
    allowedCount: asNonNegativeInt(rec.allowedCount, 0),
    autoApprovedCount: asNonNegativeInt(rec.autoApprovedCount, 0),
    approvalRequiredCount: asNonNegativeInt(rec.approvalRequiredCount, 0),
    blockedCount: asNonNegativeInt(rec.blockedCount, 0),
    secretLeakCount: asNonNegativeInt(rec.secretLeakCount, 0),
    callsWithSecretLeaksCount: asNonNegativeInt(rec.callsWithSecretLeaksCount, 0),
    results,
  };
}
