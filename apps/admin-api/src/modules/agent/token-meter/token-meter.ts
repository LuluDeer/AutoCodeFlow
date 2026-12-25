/**
 * W19 Token Meter — 纯函数 token 计量与上下文压力投影。
 *
 * ## 数据来源（以本仓现有字段为准）
 * - `AgentStep.tokensIn / tokensOut`：每步 assistant 响应后由
 *   `agent-runtime.service.ts` 从 `res.usage` 原样写入（tokensIn = 该次请求的
 *   prompt 总 token，tokensOut = 该次响应的输出 token）。它们是「最近一次
 *   provider usage」的可靠锚点。
 * - `AgentSession.totalTokensIn / totalTokensOut`：`appendStep` 同事务里逐次
 *   累加的全生命周期总额（agent-session.service.ts），只能当累计参考，
 *   不能当最近一次 prompt 的 pressure（否则会把历史所有轮都算进当前上下文）。
 * - `AgentStep.summary` 非空（且 role != system）：重建消息时该步按
 *   `[阶段小结] ${summary}` 的替身计价（与 `stepToMessages` 同口径），不再按
 *   原文 `content` 计价 —— 这就是「压缩后」的计量。
 *
 * ## 口径
 * - `pressureTokens`：最近一次 provider usage 的 prompt 侧实测（tokensIn，不含
 *   output）。无 usage 时回退启发式，等于 `surfaceTokens`。
 * - `surfaceTokens`：当前所有节点（按 seq 升序）的启发式 token 之和，`nodes[].tokens`
 *   就是逐节点计价。
 * - `surfaceDeltaTokens`：当前 surface 相对「锚点当时的 surface」的带符号变化。
 *   锚点当时 = 锚点步（含）之前所有节点按**未折叠原文 content** 重建的启发式
 *   总和（usage 采样发生在压缩前）；锚点 assistant 消息的启发式与 provider 的
 *   tokensOut 同量级（近似但不保证相等）。已折叠步当前按 summary 替身计价，
 *   因此压缩后 delta 为负。
 * - `totalTokens`：非负的当前请求-响应压力 = 最近一次 usage 总量
 *   (tokensIn + tokensOut) + surfaceDeltaTokens。无 usage 时 = surfaceTokens。
 * - `projectedTokens`：下一次请求的 prompt 预估 = pressureTokens + (当前
 *   surfaceTokens − 锚点步之前的未折叠原文 surfaceTokens)。即把锚点之后新增的
 *   assistant 消息与后续 tool 步骤按启发式补回；压缩把早期节点压小后它立即下降。
 * - `contextWindow`：调用方传入的 `agent.context.maxTokens` 解析值；纯函数
 *   不读配置，缺省回落 `DEFAULT_CONTEXT_WINDOW.maxTokens`（24_000）。
 *
 * 纯函数：不读 DB、不读 env、不改变入参；对 null / 缺字段 / 脏数值一律收敛为
 * 安全值（非负整数或空数组），绝不抛。
 */
import type { MultimodalMessage } from "../../ai/ai.service";
import {
  DEFAULT_CONTEXT_WINDOW,
  estimateMessageTokens,
} from "../runtime/agent-context";

export type TokenMeterAnchor = "usage" | "heuristic";
export type TokenMeterNodeKind = "message" | "summary";

/** 参与计量的 step 最小读取面（`AgentStep` 结构兼容）。 */
export interface TokenMeterStepInput {
  seq?: number | null;
  role?: string | null;
  content?: string | null;
  summary?: string | null;
  toolCallsJson?: unknown[] | null;
  toolCallId?: string | null;
  tokensIn?: number | null;
  tokensOut?: number | null;
}

/** session 的累计用量读取面（仅作 lifetime 参考，不作「最近一次」锚）。 */
export interface TokenMeterSessionInput {
  totalTokensIn?: number | null;
  totalTokensOut?: number | null;
}

export interface MeasureSessionTokensInput {
  session?: TokenMeterSessionInput | null;
  steps?: readonly TokenMeterStepInput[] | null;
  /** `agent.context.maxTokens` 的解析值（服务层传入）；缺省用 DEFAULT_CONTEXT_WINDOW。 */
  contextWindow?: number | null;
}

/** 一个 surface 节点的逐节点计价。 */
export interface TokenMeterNode {
  seq: number;
  role: string;
  tokens: number;
  /** `summary` = 已折叠步的摘要替身；`message` = 原文消息。 */
  kind: TokenMeterNodeKind;
}

/** 一次 `measureSessionTokens` 的完整计量结果。 */
export interface TokenMeasurement {
  anchor: TokenMeterAnchor;
  /** usage 锚点步的 seq；启发式回退时为 null。 */
  anchorSeq: number | null;
  totalTokens: number;
  pressureTokens: number;
  projectedTokens: number;
  contextWindow: number;
  nodes: TokenMeterNode[];
  /** 当前 surface 的逐节点启发式之和 = sum(nodes.tokens)。 */
  surfaceTokens: number;
  /** 当前 surface 相对锚点当时 surface 的带符号差（启发式）。 */
  surfaceDeltaTokens: number;
  /** session 累计用量（session.totalTokensIn + totalTokensOut）；仅展示参考。 */
  lifetimeTokens: number;
}

const ROLES = new Set(["system", "user", "assistant", "tool"]);

interface NormalizedStep {
  seq: number;
  role: string;
  content: string | null;
  summary: string | null;
  toolCallsJson: unknown[] | null;
  toolCallId: string | null;
  tokensIn: number;
  tokensOut: number;
}

function toTokenCount(value: unknown): number {
  const n = typeof value === "number" ? value : Number.NaN;
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.floor(n), Number.MAX_SAFE_INTEGER);
}

function toSeq(value: unknown, fallback: number): number {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

function normalizeStep(raw: unknown, index: number): NormalizedStep | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  return {
    seq: toSeq(rec.seq, index + 1),
    role: typeof rec.role === "string" && rec.role ? rec.role : "unknown",
    content: typeof rec.content === "string" ? rec.content : null,
    summary:
      typeof rec.summary === "string" && rec.summary.length > 0
        ? rec.summary
        : null,
    toolCallsJson: Array.isArray(rec.toolCallsJson) ? rec.toolCallsJson : null,
    toolCallId:
      typeof rec.toolCallId === "string" && rec.toolCallId
        ? rec.toolCallId
        : null,
    tokensIn: toTokenCount(rec.tokensIn),
    tokensOut: toTokenCount(rec.tokensOut),
  };
}

function normalizeSteps(raw: unknown): NormalizedStep[] {
  if (!Array.isArray(raw)) return [];
  const rows: Array<{ step: NormalizedStep; order: number }> = [];
  raw.forEach((item, index) => {
    const step = normalizeStep(item, index);
    if (step) rows.push({ step, order: index });
  });
  rows.sort((a, b) => a.step.seq - b.step.seq || a.order - b.order);
  return rows.map((row) => row.step);
}

/** 一步在「下一次请求」里对应的消息形状（与 agent-runtime `stepToMessages` 同口径）。 */
function messageOf(
  step: NormalizedStep,
  ignoreSummary = false,
): MultimodalMessage {
  let role: MultimodalMessage["role"] = ROLES.has(step.role)
    ? (step.role as MultimodalMessage["role"])
    : "user";
  if (!ignoreSummary && step.summary !== null && step.role !== "system") {
    if (role === "tool") role = "user";
    return { role, content: `[阶段小结] ${step.summary}` };
  }
  if (role === "tool") {
    return {
      role,
      content: step.content ?? "",
      tool_call_id: step.toolCallId ?? undefined,
    };
  }
  if (role === "assistant") {
    return {
      role,
      content: step.content ?? "",
      tool_calls: step.toolCallsJson
        ? (step.toolCallsJson as unknown as NonNullable<
            MultimodalMessage["tool_calls"]
          >)
        : undefined,
    };
  }
  return { role, content: step.content ?? "" };
}

function stepTokens(step: NormalizedStep, ignoreSummary = false): number {
  return Math.max(
    0,
    Math.floor(estimateMessageTokens(messageOf(step, ignoreSummary))),
  );
}

/** 单步启发式计价（导出便于单测与日志；输入可脏，绝不抛）。 */
export function estimateStepTokens(
  step: TokenMeterStepInput | null | undefined,
): number {
  const normalized = normalizeStep(step, 0);
  return normalized ? stepTokens(normalized) : 0;
}

/** 解析 contextWindow：有限正数取整，否则回落 DEFAULT_CONTEXT_WINDOW.maxTokens。 */
export function resolveContextWindow(contextWindow?: unknown): number {
  const n = typeof contextWindow === "number" ? contextWindow : Number.NaN;
  if (Number.isFinite(n) && n > 0) return Math.floor(n);
  return DEFAULT_CONTEXT_WINDOW.maxTokens;
}

export function measureSessionTokens(
  input: MeasureSessionTokensInput | null | undefined,
): TokenMeasurement {
  const safe = input && typeof input === "object" ? input : {};
  const contextWindow = resolveContextWindow(safe.contextWindow);
  const steps = normalizeSteps(safe.steps);

  const nodes: TokenMeterNode[] = steps.map((step) => ({
    seq: step.seq,
    role: step.role,
    tokens: stepTokens(step),
    kind:
      step.summary !== null && step.role !== "system" ? "summary" : "message",
  }));

  let surfaceTokens = 0;
  for (const node of nodes) surfaceTokens += node.tokens;

  const lifetimeTokens =
    toTokenCount(safe.session?.totalTokensIn) +
    toTokenCount(safe.session?.totalTokensOut);

  // 最近一次 provider usage：seq 最大且 tokensIn > 0 的 step（tokensIn 是 prompt 侧实测）。
  let anchorIndex = -1;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    if (steps[i].tokensIn > 0) {
      anchorIndex = i;
      break;
    }
  }

  if (anchorIndex < 0) {
    // 无 usage ⇒ 完全回退现有 estimateContentTokens 字符启发式（经 estimateMessageTokens）。
    return {
      anchor: "heuristic",
      anchorSeq: null,
      totalTokens: surfaceTokens,
      pressureTokens: surfaceTokens,
      projectedTokens: surfaceTokens,
      contextWindow,
      nodes,
      surfaceTokens,
      surfaceDeltaTokens: 0,
      lifetimeTokens,
    };
  }

  const anchorStep = steps[anchorIndex];
  // 锚点当时的 surface 用**未折叠原文**（content）的启发式重建：usage 是在压缩前
  // 的请求上采样的；若压缩已把早期步的 summary 写小，当前 surface 会低于锚点
  // 基准，surfaceDeltaTokens 为负 → projectedTokens 立即下降（压缩的投影反应）。
  let preAnchorTokens = 0;
  for (let i = 0; i < anchorIndex; i += 1) {
    preAnchorTokens += stepTokens(steps[i], true);
  }

  const anchorNodeTokens = stepTokens(anchorStep, true);
  const anchorSurfaceTokens = preAnchorTokens + anchorNodeTokens;
  const surfaceDeltaTokens = surfaceTokens - anchorSurfaceTokens;
  const usageTotal = anchorStep.tokensIn + anchorStep.tokensOut;

  return {
    anchor: "usage",
    anchorSeq: anchorStep.seq,
    totalTokens: Math.max(0, usageTotal + surfaceDeltaTokens),
    pressureTokens: anchorStep.tokensIn,
    projectedTokens: Math.max(
      0,
      anchorStep.tokensIn + (surfaceTokens - preAnchorTokens),
    ),
    contextWindow,
    nodes,
    surfaceTokens,
    surfaceDeltaTokens,
    lifetimeTokens,
  };
}
