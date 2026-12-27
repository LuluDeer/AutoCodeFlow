/**
 * 上下文预算拆解、置顶项消毒提取与优先级装箱模拟（纯函数，零 I/O）。
 *
 * 设计口径（灵感源自 R12/R13/R14 上下文工程实践，零数据库迁移）：
 *  - Token 估算复用运行期 `agent-context.ts` 的 `estimateTextTokens`（CJK 1 字/token，
 *    ASCII 约 4 字符/token，单条消息 4 token 协议开销），确保与运行期窗口同口径；
 *  - 系统提示词基线复用 `agent-prompt-registry.ts` 的 `systemPromptForKind`；
 *  - 所有文本预览与置顶项内容均**先脱敏、再截断**（复用 `sanitizeSecrets`），
 *    避免截断破坏凭据模式导致明文残留；
 *  - 分层拆解与装箱清单共享同一构造源，严格保证 8 层之和 === `totalEstimatedTokens`
 *    且各内容层估算与装箱条目总和零双算、零漂移；
 *  - 装箱器遵循确定性严格优先级：`pinned > system > recent_turns > kb_rag > old_tool_outputs`
 *    （pinned 内部 `critical > high > normal`），同一输入恒得同一输出。
 */

import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { estimateTextTokens } from "../runtime/agent-context";
import { systemPromptForKind } from "../runtime/agent-prompt-registry";
import {
  CONTEXT_JSON_PINNED_ITEMS_KEY,
  DEFAULT_RESERVED_OUTPUT_TOKENS,
  MAX_PINNED_CONTENT_CHARS,
  MAX_PINNED_CONTEXT_ITEMS,
  MAX_PINNED_ID_CHARS,
  MAX_PINNED_LABEL_CHARS,
  PINNED_CONTEXT_KINDS,
  PINNED_CONTEXT_PRIORITIES,
  STANDARD_CONTEXT_WINDOWS,
  type ContextContentLayerKey,
  type ContextPackTier,
  type PackItemStatus,
  type PinnedContextKind,
  type PinnedContextPriority,
} from "./dto/context-pins.dto";

/** 与运行期 `agent-context.ts` 一致的单条消息协议开销 token。 */
export const MESSAGE_OVERHEAD_TOKENS = 4;

/** 无法拿到完整工具 Schema 文本时，按单个已观测工具估算的默认 Schema token。 */
export const TOKENS_PER_TOOL_SCHEMA_EST = 180;

/** 默认归入 `recent_turns` 档位的末尾非系统/非 KB 步骤条数。 */
export const DEFAULT_RECENT_TURN_WINDOW = 6;

/** 允许触发部分截断保留（`truncated`）的最小剩余预算 token。 */
export const MIN_TRUNCATED_ITEM_TOKENS = 32;

/** 单条装箱步骤预览标签的最大字符数（脱敏后单行截断）。 */
const STEP_LABEL_PREVIEW_MAX_CHARS = 72;

const PINNED_KIND_SET: ReadonlySet<string> = new Set(PINNED_CONTEXT_KINDS);
const PINNED_PRIORITY_SET: ReadonlySet<string> = new Set(
  PINNED_CONTEXT_PRIORITIES,
);

const TIER_RANK: Readonly<Record<ContextPackTier, number>> = {
  pinned: 0,
  system: 1,
  recent_turns: 2,
  kb_rag: 3,
  old_tool_outputs: 4,
};

const PINNED_PRIORITY_RANK: Readonly<Record<PinnedContextPriority, number>> = {
  critical: 0,
  high: 1,
  normal: 2,
};

const WORKSPACE_RULE_CONTEXT_KEYS = [
  "workspaceRules",
  "projectRules",
  "rules",
  "agentsMd",
  "sopRules",
  "constraints",
] as const;

const KB_RAG_CONTEXT_KEYS = [
  "kbRag",
  "ragChunks",
  "knowledgeChunks",
  "retrievedDocs",
  "kbContext",
  "retrievalContext",
] as const;

const KB_RAG_TOOL_NAME_RE =
  /(^|[._-])(kb|rag|knowledge|vector|docs?_?search|retrieve)(_|-|\.|$)/i;

const WORKSPACE_RULE_STEP_PREFIX_RE =
  /^\s*(\[workspace[-_ ]?rules?\]|【工作区规则】|【项目规则】)/i;

const KB_RAG_STEP_PREFIX_RE =
  /^\s*(\[kb[-_ ]?rag\]|\[rag\]|【知识库检索】|【RAG】)/i;

/** 持久化在 `session.contextJson.pinnedContextItems` 中的置顶上下文项。 */
export interface PinnedContextItem {
  id: string;
  kind: PinnedContextKind;
  label: string;
  content: string;
  priority: PinnedContextPriority;
  estimatedTokens: number;
  updatedAt?: string;
}

/** `computeSessionTokenBreakdown` 所需的最小会话投影。 */
export interface ContextBreakdownSessionInput {
  id?: string;
  kind?: string | null;
  title?: string | null;
  contextJson?: Record<string, unknown> | null;
}

/** `computeSessionTokenBreakdown` 所需的最小步骤投影（`AgentStep` 可直接传入）。 */
export interface ContextBreakdownStepInput {
  id: string;
  seq: number;
  role: string;
  content?: string | null;
  reasoning?: string | null;
  toolCallsJson?: unknown[] | null;
  toolCallId?: string | null;
}

/** 分层 token 拆解结构（8 层 + 总计）。 */
export interface SessionTokenBreakdown {
  systemPrompt: number;
  workspaceRules: number;
  toolSchemas: number;
  pinnedContext: number;
  kbRag: number;
  conversationHistory: number;
  toolOutputs: number;
  reservedOutput: number;
  totalEstimatedTokens: number;
}

/** 装箱模拟器的单条待装入项输入。 */
export interface ContextPackItemInput {
  id: string;
  label: string;
  layer: ContextContentLayerKey;
  tier: ContextPackTier;
  estimatedTokens: number;
  priority?: PinnedContextPriority;
  pinnedKind?: PinnedContextKind;
  truncatable?: boolean;
  stepSeq?: number;
}

/** 装箱模拟器对单条输入项的判定结论。 */
export interface ContextPackItemDecision {
  id: string;
  label: string;
  layer: ContextContentLayerKey;
  tier: ContextPackTier;
  priority?: PinnedContextPriority;
  pinnedKind?: PinnedContextKind;
  estimatedTokens: number;
  allocatedTokens: number;
  truncatedTokens: number;
  status: PackItemStatus;
  evictionReason: string | null;
}

/** 单个目标上下文窗口的装箱模拟结果。 */
export interface ContextPackingWindowResult {
  targetWindowTokens: number;
  reservedOutputTokens: number;
  availableBudgetTokens: number;
  requestedTokens: number;
  packedTokens: number;
  totalUsedTokens: number;
  headroomTokens: number;
  utilizationPct: number;
  fitsCompletely: boolean;
  surviveCount: number;
  truncatedCount: number;
  evictedCount: number;
  pinnedSurviveCount: number;
  pinnedTotalCount: number;
  evictedTokens: number;
  items: ContextPackItemDecision[];
}

export interface SessionBreakdownOptions {
  reservedOutputTokens?: number;
  recentTurnWindow?: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function roundOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

/** 先脱敏再折叠空白与单行截断，防止截断切碎凭据样式串。 */
export function scrubAndClipLabel(raw: string, maxChars: number): string {
  const scrubbed = sanitizeSecrets(raw).replace(/\s+/g, " ").trim();
  if (scrubbed.length <= maxChars) return scrubbed;
  if (maxChars <= 1) return scrubbed.slice(0, Math.max(0, maxChars));
  return `${scrubbed.slice(0, maxChars - 1)}…`;
}

/** 先脱敏再按上限截断多行正文（保留换行结构）。 */
export function scrubAndClipContent(raw: string, maxChars: number): string {
  const scrubbed = sanitizeSecrets(raw);
  if (scrubbed.length <= maxChars) return scrubbed;
  return scrubbed.slice(0, maxChars);
}

/** 计算单条置顶上下文项的估算 token（含协议开销）。 */
export function estimatePinnedItemTokens(item: {
  label: string;
  content: string;
}): number {
  return (
    MESSAGE_OVERHEAD_TOKENS +
    estimateTextTokens(item.label) +
    estimateTextTokens(item.content)
  );
}

/** 估算任意非空文本/数组/对象字段的序列化 token 体积。 */
function estimateStructuredValueTokens(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? estimateTextTokens(trimmed) + MESSAGE_OVERHEAD_TOKENS : 0;
  }
  if (Array.isArray(value)) {
    let total = 0;
    for (const entry of value) {
      if (typeof entry === "string") {
        const trimmed = entry.trim();
        if (trimmed) {
          total += estimateTextTokens(trimmed) + MESSAGE_OVERHEAD_TOKENS;
        }
      } else if (isPlainObject(entry)) {
        const textField =
          typeof entry.content === "string"
            ? entry.content
            : typeof entry.text === "string"
              ? entry.text
              : typeof entry.snippet === "string"
                ? entry.snippet
                : null;
        if (textField !== null && textField.trim()) {
          const titlePrefix =
            typeof entry.title === "string"
              ? entry.title
              : typeof entry.label === "string"
                ? entry.label
                : "";
          total +=
            estimateTextTokens(
              titlePrefix ? `${titlePrefix}\n${textField}` : textField,
            ) + MESSAGE_OVERHEAD_TOKENS;
        } else {
          const serialized = safeJsonStringify(entry);
          if (serialized && serialized !== "{}") {
            total += estimateTextTokens(serialized) + MESSAGE_OVERHEAD_TOKENS;
          }
        }
      }
    }
    return total;
  }
  if (isPlainObject(value)) {
    const serialized = safeJsonStringify(value);
    return serialized && serialized !== "{}"
      ? estimateTextTokens(serialized) + MESSAGE_OVERHEAD_TOKENS
      : 0;
  }
  return 0;
}

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

/** 估算单条 `AgentStep` 的上下文 token（与运行期 `estimateMessageTokens` 同口径）。 */
export function estimateStepContextTokens(
  step: ContextBreakdownStepInput,
): number {
  let total = MESSAGE_OVERHEAD_TOKENS;
  if (typeof step.content === "string" && step.content.length > 0) {
    total += estimateTextTokens(step.content);
  }
  if (typeof step.reasoning === "string" && step.reasoning.length > 0) {
    total += estimateTextTokens(step.reasoning);
  }
  if (Array.isArray(step.toolCallsJson) && step.toolCallsJson.length > 0) {
    const serialized = safeJsonStringify(step.toolCallsJson);
    if (serialized) {
      total += estimateTextTokens(serialized);
    }
  }
  return total;
}

/** 从 assistant 步骤的 `toolCallsJson` 抽取 `toolCallId -> toolName` 映射与去重工具名集合。 */
function extractToolMetadataFromSteps(
  steps: readonly ContextBreakdownStepInput[],
): {
  toolNameByCallId: Map<string, string>;
  distinctToolNames: Set<string>;
} {
  const toolNameByCallId = new Map<string, string>();
  const distinctToolNames = new Set<string>();

  for (const step of steps) {
    if (!Array.isArray(step.toolCallsJson)) continue;
    for (const entry of step.toolCallsJson) {
      if (!isPlainObject(entry)) continue;
      const fn = isPlainObject(entry.function) ? entry.function : null;
      const rawName =
        typeof fn?.name === "string"
          ? fn.name
          : typeof entry.name === "string"
            ? entry.name
            : "";
      const name = rawName.trim();
      if (!name) continue;
      distinctToolNames.add(name);
      const rawId = typeof entry.id === "string" ? entry.id.trim() : "";
      if (rawId) {
        toolNameByCallId.set(rawId, name);
      }
    }
  }

  return { toolNameByCallId, distinctToolNames };
}

/** 判断某条 `tool` 步骤是否属于知识库 / RAG 检索输出。 */
function isKbRagToolStep(
  step: ContextBreakdownStepInput,
  toolNameByCallId: ReadonlyMap<string, string>,
): boolean {
  if (step.role !== "tool") return false;
  const callId =
    typeof step.toolCallId === "string" ? step.toolCallId.trim() : "";
  if (callId) {
    const toolName = toolNameByCallId.get(callId);
    if (toolName && KB_RAG_TOOL_NAME_RE.test(toolName)) {
      return true;
    }
  }
  if (
    typeof step.content === "string" &&
    KB_RAG_STEP_PREFIX_RE.test(step.content)
  ) {
    return true;
  }
  return false;
}

/** 从 `session.contextJson` 安全提取已脱敏的置顶上下文项（上限 20 条）。 */
export function extractPinnedContextItems(
  contextJson: unknown,
): PinnedContextItem[] {
  if (!isPlainObject(contextJson)) return [];
  const rawList = contextJson[CONTEXT_JSON_PINNED_ITEMS_KEY];
  if (!Array.isArray(rawList)) return [];

  const seenIds = new Set<string>();
  const items: PinnedContextItem[] = [];

  for (const raw of rawList) {
    if (!isPlainObject(raw)) continue;
    const rawId = typeof raw.id === "string" ? raw.id.trim() : "";
    if (!rawId || rawId.length > MAX_PINNED_ID_CHARS) continue;
    if (seenIds.has(rawId)) continue;

    const rawKind = typeof raw.kind === "string" ? raw.kind.trim() : "";
    if (!PINNED_KIND_SET.has(rawKind)) continue;

    const rawLabel = typeof raw.label === "string" ? raw.label.trim() : "";
    if (!rawLabel) continue;

    const rawContent = typeof raw.content === "string" ? raw.content : "";
    if (!rawContent.trim()) continue;

    const rawPriority =
      typeof raw.priority === "string" ? raw.priority.trim() : "normal";
    const priority: PinnedContextPriority = PINNED_PRIORITY_SET.has(rawPriority)
      ? (rawPriority as PinnedContextPriority)
      : "normal";

    const label = scrubAndClipLabel(rawLabel, MAX_PINNED_LABEL_CHARS);
    const content = scrubAndClipContent(rawContent, MAX_PINNED_CONTENT_CHARS);
    if (!label || !content.trim()) continue;

    const estimatedTokens = estimatePinnedItemTokens({ label, content });
    const updatedAt =
      typeof raw.updatedAt === "string" && raw.updatedAt.trim()
        ? raw.updatedAt.trim()
        : undefined;

    seenIds.add(rawId);
    items.push({
      id: rawId,
      kind: rawKind as PinnedContextKind,
      label,
      content,
      priority,
      estimatedTokens,
      ...(updatedAt ? { updatedAt } : {}),
    });

    if (items.length >= MAX_PINNED_CONTEXT_ITEMS) break;
  }

  return items;
}

/** 计算工具 Schema 层估算 token（优先消费显式 schema 清单，缺省按已观测工具数推断）。 */
function estimateToolSchemasTokens(
  contextJson: Record<string, unknown> | null,
  distinctToolNames: ReadonlySet<string>,
): { tokens: number; toolCount: number } {
  const rawSchemas =
    contextJson && Array.isArray(contextJson.toolSchemas)
      ? contextJson.toolSchemas
      : contextJson && Array.isArray(contextJson.tools)
        ? contextJson.tools
        : contextJson && Array.isArray(contextJson.enabledTools)
          ? contextJson.enabledTools
          : null;

  if (rawSchemas && rawSchemas.length > 0) {
    let tokens = 0;
    for (const schema of rawSchemas) {
      if (typeof schema === "string") {
        if (schema.trim()) tokens += TOKENS_PER_TOOL_SCHEMA_EST;
      } else if (isPlainObject(schema)) {
        const serialized = safeJsonStringify(schema);
        tokens += serialized
          ? estimateTextTokens(serialized)
          : TOKENS_PER_TOOL_SCHEMA_EST;
      }
    }
    return { tokens, toolCount: rawSchemas.length };
  }

  if (
    contextJson &&
    typeof contextJson.toolSchemaTokens === "number" &&
    Number.isFinite(contextJson.toolSchemaTokens) &&
    contextJson.toolSchemaTokens > 0
  ) {
    return {
      tokens: Math.floor(contextJson.toolSchemaTokens),
      toolCount: distinctToolNames.size,
    };
  }

  if (distinctToolNames.size > 0) {
    return {
      tokens: distinctToolNames.size * TOKENS_PER_TOOL_SCHEMA_EST,
      toolCount: distinctToolNames.size,
    };
  }

  return { tokens: 0, toolCount: 0 };
}

/**
 * 将会话上下文、步骤序列与置顶项构造为逐条可装箱的 `ContextPackItemInput[]`。
 *
 * 保证每层条目 `estimatedTokens` 之和与 `computeSessionTokenBreakdown` 完全一致（零双算）。
 */
export function buildSessionPackingItems(
  session: ContextBreakdownSessionInput,
  steps: readonly ContextBreakdownStepInput[],
  pinnedItems: readonly PinnedContextItem[],
  options: { recentTurnWindow?: number } = {},
): ContextPackItemInput[] {
  const recentTurnWindow = Math.max(
    1,
    Math.floor(options.recentTurnWindow ?? DEFAULT_RECENT_TURN_WINDOW),
  );
  const ctx = isPlainObject(session?.contextJson) ? session.contextJson : null;
  const sortedSteps = [...steps].sort((a, b) => a.seq - b.seq);
  const { toolNameByCallId, distinctToolNames } =
    extractToolMetadataFromSteps(sortedSteps);

  const items: ContextPackItemInput[] = [];

  // 1. Pinned context items (tier: pinned, layer: pinnedContext)
  for (const pin of pinnedItems) {
    const tokens =
      typeof pin.estimatedTokens === "number" &&
      Number.isFinite(pin.estimatedTokens) &&
      pin.estimatedTokens >= 0
        ? Math.floor(pin.estimatedTokens)
        : estimatePinnedItemTokens(pin);
    items.push({
      id: `pin:${pin.id}`,
      label: scrubAndClipLabel(
        `[${pin.kind}] ${pin.label}`,
        MAX_PINNED_LABEL_CHARS,
      ),
      layer: "pinnedContext",
      tier: "pinned",
      priority: pin.priority,
      pinnedKind: pin.kind,
      estimatedTokens: tokens,
      truncatable: true,
    });
  }

  // 2. System steps & system prompt / workspace rules / tool schemas (tier: system)
  const systemPromptSteps: ContextBreakdownStepInput[] = [];
  const workspaceRuleSteps: ContextBreakdownStepInput[] = [];
  const kbRagSteps: ContextBreakdownStepInput[] = [];
  const nonSystemNonKbSteps: ContextBreakdownStepInput[] = [];

  for (const step of sortedSteps) {
    if (step.role === "system") {
      const content = typeof step.content === "string" ? step.content : "";
      if (WORKSPACE_RULE_STEP_PREFIX_RE.test(content)) {
        workspaceRuleSteps.push(step);
      } else if (KB_RAG_STEP_PREFIX_RE.test(content)) {
        kbRagSteps.push(step);
      } else {
        systemPromptSteps.push(step);
      }
      continue;
    }

    if (isKbRagToolStep(step, toolNameByCallId)) {
      kbRagSteps.push(step);
      continue;
    }

    nonSystemNonKbSteps.push(step);
  }

  let systemPromptTokens = 0;
  if (systemPromptSteps.length > 0) {
    for (const step of systemPromptSteps) {
      systemPromptTokens += estimateStepContextTokens(step);
    }
  } else {
    const basePrompt = systemPromptForKind(session?.kind);
    systemPromptTokens +=
      estimateTextTokens(basePrompt) + MESSAGE_OVERHEAD_TOKENS;
  }
  if (ctx && typeof ctx.systemPrompt === "string" && ctx.systemPrompt.trim()) {
    systemPromptTokens +=
      estimateTextTokens(ctx.systemPrompt) + MESSAGE_OVERHEAD_TOKENS;
  }
  if (systemPromptTokens > 0) {
    items.push({
      id: "layer:system-prompt",
      label: `System prompt (${session?.kind || "default"})`,
      layer: "systemPrompt",
      tier: "system",
      estimatedTokens: systemPromptTokens,
      truncatable: true,
    });
  }

  let workspaceRulesTokens = 0;
  for (const step of workspaceRuleSteps) {
    workspaceRulesTokens += estimateStepContextTokens(step);
  }
  if (ctx) {
    for (const key of WORKSPACE_RULE_CONTEXT_KEYS) {
      workspaceRulesTokens += estimateStructuredValueTokens(ctx[key]);
    }
  }
  if (workspaceRulesTokens > 0) {
    items.push({
      id: "layer:workspace-rules",
      label: "Workspace & project rules",
      layer: "workspaceRules",
      tier: "system",
      estimatedTokens: workspaceRulesTokens,
      truncatable: true,
    });
  }

  const toolSchemas = estimateToolSchemasTokens(ctx, distinctToolNames);
  if (toolSchemas.tokens > 0) {
    items.push({
      id: "layer:tool-schemas",
      label:
        toolSchemas.toolCount > 0
          ? `Tool schemas (${toolSchemas.toolCount} tools)`
          : "Tool schemas",
      layer: "toolSchemas",
      tier: "system",
      estimatedTokens: toolSchemas.tokens,
      truncatable: true,
    });
  }

  // 3. KB / RAG layer (tier: kb_rag, layer: kbRag)
  if (ctx) {
    for (const key of KB_RAG_CONTEXT_KEYS) {
      const tokens = estimateStructuredValueTokens(ctx[key]);
      if (tokens > 0) {
        items.push({
          id: `kb:${key}`,
          label: `KB / RAG context (${key})`,
          layer: "kbRag",
          tier: "kb_rag",
          estimatedTokens: tokens,
          truncatable: true,
        });
      }
    }
  }
  for (const step of kbRagSteps) {
    const tokens = estimateStepContextTokens(step);
    const snippet = scrubAndClipLabel(
      step.content || "(empty)",
      STEP_LABEL_PREVIEW_MAX_CHARS,
    );
    items.push({
      id: `step:${step.id}`,
      label: `KB step #${step.seq}: ${snippet}`,
      layer: "kbRag",
      tier: "kb_rag",
      estimatedTokens: tokens,
      stepSeq: step.seq,
      truncatable: true,
    });
  }

  // 4. Recent turns vs older history / old tool outputs
  const recentCutoffIndex = Math.max(
    0,
    nonSystemNonKbSteps.length - recentTurnWindow,
  );
  for (let i = 0; i < nonSystemNonKbSteps.length; i += 1) {
    const step = nonSystemNonKbSteps[i];
    const isRecent = i >= recentCutoffIndex;
    const isTool = step.role === "tool";
    const layer: ContextContentLayerKey = isTool
      ? "toolOutputs"
      : "conversationHistory";
    const tier: ContextPackTier = isRecent
      ? "recent_turns"
      : "old_tool_outputs";
    const tokens = estimateStepContextTokens(step);
    const snippet = scrubAndClipLabel(
      step.content || (step.toolCallsJson?.length ? "[tool_calls]" : "(empty)"),
      STEP_LABEL_PREVIEW_MAX_CHARS,
    );
    items.push({
      id: `step:${step.id}`,
      label: `Step #${step.seq} (${step.role}): ${snippet}`,
      layer,
      tier,
      estimatedTokens: tokens,
      stepSeq: step.seq,
      truncatable: true,
    });
  }

  return items;
}

/** 由装箱条目集合汇总精确的 8 层 token 拆解。 */
export function computeBreakdownFromPackingItems(
  items: readonly Pick<ContextPackItemInput, "layer" | "estimatedTokens">[],
  reservedOutputTokens = DEFAULT_RESERVED_OUTPUT_TOKENS,
): SessionTokenBreakdown {
  const reservedOutput = Math.max(0, Math.floor(reservedOutputTokens));
  const totals: Record<ContextContentLayerKey, number> = {
    systemPrompt: 0,
    workspaceRules: 0,
    toolSchemas: 0,
    pinnedContext: 0,
    kbRag: 0,
    conversationHistory: 0,
    toolOutputs: 0,
  };

  for (const item of items) {
    const tokens = Math.max(0, Math.floor(item.estimatedTokens));
    totals[item.layer] += tokens;
  }

  const totalEstimatedTokens =
    totals.systemPrompt +
    totals.workspaceRules +
    totals.toolSchemas +
    totals.pinnedContext +
    totals.kbRag +
    totals.conversationHistory +
    totals.toolOutputs +
    reservedOutput;

  return {
    systemPrompt: totals.systemPrompt,
    workspaceRules: totals.workspaceRules,
    toolSchemas: totals.toolSchemas,
    pinnedContext: totals.pinnedContext,
    kbRag: totals.kbRag,
    conversationHistory: totals.conversationHistory,
    toolOutputs: totals.toolOutputs,
    reservedOutput,
    totalEstimatedTokens,
  };
}

/**
 * 计算会话 8 层上下文估算 token 拆解。
 *
 * 严格与 `buildSessionPackingItems` 同源，保证各层拆解与装箱视图零偏差。
 */
export function computeSessionTokenBreakdown(
  session: ContextBreakdownSessionInput,
  steps: readonly ContextBreakdownStepInput[],
  pinnedItems: readonly PinnedContextItem[],
  options: SessionBreakdownOptions = {},
): SessionTokenBreakdown {
  const reservedOutputTokens =
    options.reservedOutputTokens ?? DEFAULT_RESERVED_OUTPUT_TOKENS;
  const items = buildSessionPackingItems(session, steps, pinnedItems, {
    recentTurnWindow: options.recentTurnWindow,
  });
  return computeBreakdownFromPackingItems(items, reservedOutputTokens);
}

/**
 * 确定性优先级上下文装箱模拟器。
 *
 * 严格优先级：`pinned > system > recent_turns > kb_rag > old_tool_outputs`。
 *  - `pinned` 内按 `critical > high > normal` 排序；
 *  - `recent_turns` 内若携带 `stepSeq`，按最新步骤优先（降序）；
 *  - `old_tool_outputs` 内对话历史优先于旧工具输出，同类内新步骤优先；
 *  - 同级平手按输入原始顺序稳定排序。
 */
export function simulateContextPacking(
  items: readonly ContextPackItemInput[],
  targetWindowTokens: number,
  reservedOutputTokens = DEFAULT_RESERVED_OUTPUT_TOKENS,
): ContextPackingWindowResult {
  const targetWindow = Math.max(1, Math.floor(targetWindowTokens));
  const reservedOutput = Math.max(0, Math.floor(reservedOutputTokens));
  const availableBudgetTokens = Math.max(0, targetWindow - reservedOutput);

  const indexed = items.map((item, index) => ({ item, index }));
  indexed.sort((a, b) => {
    const tierDiff = TIER_RANK[a.item.tier] - TIER_RANK[b.item.tier];
    if (tierDiff !== 0) return tierDiff;

    if (a.item.tier === "pinned") {
      const pA = PINNED_PRIORITY_RANK[a.item.priority ?? "normal"];
      const pB = PINNED_PRIORITY_RANK[b.item.priority ?? "normal"];
      if (pA !== pB) return pA - pB;
    }

    if (a.item.tier === "recent_turns") {
      if (
        typeof a.item.stepSeq === "number" &&
        typeof b.item.stepSeq === "number" &&
        a.item.stepSeq !== b.item.stepSeq
      ) {
        return b.item.stepSeq - a.item.stepSeq;
      }
    }

    if (a.item.tier === "old_tool_outputs") {
      const aConv = a.item.layer === "conversationHistory" ? 0 : 1;
      const bConv = b.item.layer === "conversationHistory" ? 0 : 1;
      if (aConv !== bConv) return aConv - bConv;
      if (
        typeof a.item.stepSeq === "number" &&
        typeof b.item.stepSeq === "number" &&
        a.item.stepSeq !== b.item.stepSeq
      ) {
        return b.item.stepSeq - a.item.stepSeq;
      }
    }

    return a.index - b.index;
  });

  let remaining = availableBudgetTokens;
  let requestedTokens = 0;
  let packedTokens = 0;
  let surviveCount = 0;
  let truncatedCount = 0;
  let evictedCount = 0;
  let pinnedSurviveCount = 0;
  let pinnedTotalCount = 0;

  const decisions: ContextPackItemDecision[] = [];

  for (const { item } of indexed) {
    const estimatedTokens = Math.max(0, Math.floor(item.estimatedTokens));
    requestedTokens += estimatedTokens;
    if (item.tier === "pinned") {
      pinnedTotalCount += 1;
    }

    let status: PackItemStatus;
    let allocatedTokens = 0;
    let truncatedTokens = 0;
    let evictionReason: string | null = null;

    if (estimatedTokens === 0 || estimatedTokens <= remaining) {
      status = "survive";
      allocatedTokens = estimatedTokens;
      remaining -= estimatedTokens;
      surviveCount += 1;
      if (item.tier === "pinned") {
        pinnedSurviveCount += 1;
      }
    } else if (
      item.truncatable !== false &&
      remaining >= MIN_TRUNCATED_ITEM_TOKENS
    ) {
      status = "truncated";
      allocatedTokens = remaining;
      truncatedTokens = estimatedTokens - remaining;
      remaining = 0;
      truncatedCount += 1;
      evictionReason =
        item.tier === "pinned"
          ? "pinned_budget_truncated"
          : "window_budget_truncated";
    } else {
      status = "evicted";
      allocatedTokens = 0;
      truncatedTokens = 0;
      evictedCount += 1;
      if (item.tier === "pinned") {
        evictionReason = "pinned_exceeds_window";
      } else if (item.tier === "system") {
        evictionReason = "system_exceeds_window";
      } else if (item.truncatable === false && remaining > 0) {
        evictionReason = "non_truncatable_overflow";
      } else if (remaining > 0 && remaining < MIN_TRUNCATED_ITEM_TOKENS) {
        evictionReason = "below_min_truncation_threshold";
      } else {
        evictionReason = "window_budget_exhausted";
      }
    }

    packedTokens += allocatedTokens;

    decisions.push({
      id: item.id,
      label: scrubAndClipLabel(item.label, MAX_PINNED_LABEL_CHARS),
      layer: item.layer,
      tier: item.tier,
      ...(item.priority ? { priority: item.priority } : {}),
      ...(item.pinnedKind ? { pinnedKind: item.pinnedKind } : {}),
      estimatedTokens,
      allocatedTokens,
      truncatedTokens,
      status,
      evictionReason,
    });
  }

  const totalUsedTokens = packedTokens + reservedOutput;
  const headroomTokens = Math.max(0, targetWindow - totalUsedTokens);
  const utilizationPct = roundOneDecimal(
    (totalUsedTokens / targetWindow) * 100,
  );
  const evictedTokens = Math.max(0, requestedTokens - packedTokens);
  const fitsCompletely = evictedCount === 0 && truncatedCount === 0;

  return {
    targetWindowTokens: targetWindow,
    reservedOutputTokens: reservedOutput,
    availableBudgetTokens,
    requestedTokens,
    packedTokens,
    totalUsedTokens,
    headroomTokens,
    utilizationPct,
    fitsCompletely,
    surviveCount,
    truncatedCount,
    evictedCount,
    pinnedSurviveCount,
    pinnedTotalCount,
    evictedTokens,
    items: decisions,
  };
}

/** 对多个目标窗口档位批量执行装箱模拟，并推导最小可完整容纳窗口。 */
export function simulateMultiWindowPacking(
  items: readonly ContextPackItemInput[],
  targetWindows: readonly number[] = STANDARD_CONTEXT_WINDOWS,
  reservedOutputTokens = DEFAULT_RESERVED_OUTPUT_TOKENS,
): {
  targetWindows: number[];
  windows: ContextPackingWindowResult[];
  recommendedMinWindowTokens: number | null;
} {
  const uniqueSortedWindows = Array.from(
    new Set(targetWindows.map((w) => Math.max(1, Math.floor(w)))),
  ).sort((a, b) => a - b);

  const windows = uniqueSortedWindows.map((win) =>
    simulateContextPacking(items, win, reservedOutputTokens),
  );

  const recommended = windows.find((w) => w.fitsCompletely) ?? null;

  return {
    targetWindows: uniqueSortedWindows,
    windows,
    recommendedMinWindowTokens: recommended
      ? recommended.targetWindowTokens
      : null,
  };
}
