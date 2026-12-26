import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

/** 回放对比执行状态。 */
export const REPLAY_DRY_RUN_STATUSES = [
  "completed",
  "unavailable",
  "failed",
] as const;
export type ReplayDryRunStatus = (typeof REPLAY_DRY_RUN_STATUSES)[number];

/** 系统提示词来源。 */
export const REPLAY_SYSTEM_PROMPT_SOURCES = [
  "override",
  "session_default",
] as const;
export type ReplaySystemPromptSource =
  (typeof REPLAY_SYSTEM_PROMPT_SOURCES)[number];

/** 文本差异行类型。 */
export const REPLAY_DIFF_HUNK_TYPES = ["added", "removed"] as const;
export type ReplayDiffHunkType = (typeof REPLAY_DIFF_HUNK_TYPES)[number];

// ── LLM Trace 响应 DTO ──────────────────────────────────────────────────────

/** 会话步骤摘要（用于与底层 LLM 调用台账对齐，正文已脱敏截断）。 */
export class TraceStepSummaryDto {
  @ApiProperty({ description: "步骤序号（会话内从 1 递增）", example: 2 })
  seq: number;

  @ApiProperty({
    description: "步骤角色",
    enum: ["system", "user", "assistant", "tool"],
    example: "assistant",
  })
  role: string;

  @ApiPropertyOptional({
    description: "步骤记录的 Provider",
    nullable: true,
    type: String,
    example: "openai",
  })
  provider: string | null;

  @ApiPropertyOptional({
    description: "步骤记录的模型名称",
    nullable: true,
    type: String,
    example: "gpt-4o-mini",
  })
  model: string | null;

  @ApiProperty({ description: "步骤输入 Token 数", example: 1840 })
  tokensIn: number;

  @ApiProperty({ description: "步骤输出 Token 数", example: 320 })
  tokensOut: number;

  @ApiProperty({ description: "步骤总延迟（ms）", example: 2450 })
  latencyMs: number;

  @ApiPropertyOptional({
    description: "步骤写入时记录的成本（微美元整数；null 表示未记录）",
    nullable: true,
    type: Number,
    example: 468,
  })
  costMicroUsd: number | null;

  @ApiPropertyOptional({
    description: "步骤使用的系统提示词版本标识（null 表示未记录）",
    nullable: true,
    type: String,
    example: "unversioned",
  })
  promptVersion: string | null;

  @ApiProperty({ description: "该步发起的工具调用数量", example: 1 })
  toolCallCount: number;

  @ApiProperty({ description: "该步是否已被上下文折叠为阶段摘要" })
  hasSummary: boolean;

  @ApiProperty({
    description: "脱敏并截断后的步骤正文预览",
    example: "已排查 executor-03 心跳日志，发现最近 15 分钟无心跳上报...",
  })
  contentPreview: string;

  @ApiProperty({
    description: "步骤创建时间（ISO-8601）",
    example: "2026-12-26T18:00:00.000Z",
  })
  createdAt: string;
}

/** 单次底层 LLM 调用 Trace 记录（来自 `ai_usage_ledger` 并关联步骤摘要）。 */
export class LlmTraceCallItemDto {
  @ApiProperty({
    description: "台账记录 ID（UUID）",
    example: "7e134b2a-9c56-4812-8b9f-7f95a93e48c1",
  })
  id: string;

  @ApiPropertyOptional({
    description: "关联的 agent_steps.seq（存量未关联行可为 null）",
    nullable: true,
    type: Number,
    example: 2,
  })
  stepSeq: number | null;

  @ApiProperty({ description: "调用用途", example: "agent" })
  purpose: string;

  @ApiProperty({ description: "实际命中的 Provider ID", example: "openai" })
  providerId: string;

  @ApiProperty({ description: "实际命中的模型名", example: "gpt-4o-mini" })
  model: string;

  @ApiProperty({
    description: "台账状态",
    enum: ["succeeded", "failed", "quota_rejected"],
    example: "succeeded",
  })
  status: string;

  @ApiProperty({ description: "输入 Token 数", example: 2400 })
  tokensIn: number;

  @ApiProperty({ description: "输出 Token 数", example: 420 })
  tokensOut: number;

  @ApiProperty({
    description: "命中 Prompt Cache 的输入 Token 数",
    example: 1800,
  })
  cachedTokens: number;

  @ApiProperty({ description: "台账计次", example: 1 })
  callCount: number;

  @ApiProperty({ description: "端到端总延迟（ms）", example: 3120 })
  latencyMs: number;

  @ApiPropertyOptional({
    description: "首 Token 延迟 TTFT（ms；非流式或未采集为 null）",
    nullable: true,
    type: Number,
    example: 620,
  })
  ttftMs: number | null;

  @ApiPropertyOptional({
    description:
      "纯生成阶段耗时（ms；计算 outputTps 的唯一分母，未采集为 null）",
    nullable: true,
    type: Number,
    example: 2500,
  })
  generationDurationMs: number | null;

  @ApiPropertyOptional({
    description:
      "输出速率 TPS = tokensOut / (generationDurationMs / 1000)；未采集 generationDurationMs 时严格返回 null，绝不混用总延迟",
    nullable: true,
    type: Number,
    example: 168,
  })
  outputTps: number | null;

  @ApiPropertyOptional({
    description:
      "缓存命中率 = cachedTokens / tokensIn（0..1；tokensIn <= 0 时为 null）",
    nullable: true,
    type: Number,
    example: 0.75,
  })
  cacheHitRate: number | null;

  @ApiProperty({ description: "本次调用尝试总次数（含首次）", example: 2 })
  attemptCount: number;

  @ApiProperty({
    description: "重试次数 = max(0, attemptCount - 1)",
    example: 1,
  })
  retries: number;

  @ApiProperty({ description: "备选模型/Provider 回落跳数", example: 1 })
  fallbackHops: number;

  @ApiPropertyOptional({
    description: "多 Key 池命中的密钥短指纹（非明文密钥）",
    nullable: true,
    type: String,
    example: "k_9f2a10bc",
  })
  keyFingerprint: string | null;

  @ApiPropertyOptional({
    description: "失败分类短标签（成功时为 null）",
    nullable: true,
    type: String,
    example: null,
  })
  errorKind: string | null;

  @ApiPropertyOptional({
    description: "估算调用费用（微美元整数；1 USD = 1_000_000；无单价为 null）",
    nullable: true,
    type: Number,
    example: 612,
  })
  estimatedCostMicroUsd: number | null;

  @ApiProperty({
    description: "调用落账时间（ISO-8601）",
    example: "2026-12-26T18:00:03.120Z",
  })
  createdAt: string;

  @ApiPropertyOptional({
    description: "关联的会话步骤摘要（无匹配步骤时为 null）",
    nullable: true,
    type: TraceStepSummaryDto,
  })
  stepSummary: TraceStepSummaryDto | null;
}

/** 会话级 LLM 调用 Trace 聚合汇总指标。 */
export class LlmTraceSummaryDto {
  @ApiProperty({ description: "底层 LLM 调用总次数", example: 6 })
  totalCalls: number;

  @ApiProperty({ description: "成功调用次数", example: 5 })
  succeededCalls: number;

  @ApiProperty({ description: "失败调用次数", example: 1 })
  failedCalls: number;

  @ApiProperty({ description: "被配额闸拒绝的调用次数", example: 0 })
  quotaRejectedCalls: number;

  @ApiProperty({ description: "累计输入 Token 数", example: 14200 })
  totalTokensIn: number;

  @ApiProperty({ description: "累计输出 Token 数", example: 1980 })
  totalTokensOut: number;

  @ApiProperty({ description: "累计缓存命中输入 Token 数", example: 9400 })
  totalCachedTokens: number;

  @ApiProperty({ description: "累计端到端延迟（ms）", example: 15800 })
  totalLatencyMs: number;

  @ApiPropertyOptional({
    description: "平均端到端延迟（ms；无调用时为 null）",
    nullable: true,
    type: Number,
    example: 2633.33,
  })
  avgLatencyMs: number | null;

  @ApiPropertyOptional({
    description: "平均首 Token 延迟 TTFT（ms；无 TTFT 样本时为 null）",
    nullable: true,
    type: Number,
    example: 540.5,
  })
  avgTtftMs: number | null;

  @ApiPropertyOptional({
    description:
      "平均输出速率 TPS（仅对具备有效 generationDurationMs 的调用求均值；无样本为 null）",
    nullable: true,
    type: Number,
    example: 142.85,
  })
  avgOutputTps: number | null;

  @ApiPropertyOptional({
    description:
      "会话整体缓存命中率 = totalCachedTokens / totalTokensIn（无输入 Token 时为 null）",
    nullable: true,
    type: Number,
    example: 0.662,
  })
  overallCacheHitRate: number | null;

  @ApiProperty({ description: "会话累计重试次数", example: 2 })
  totalRetries: number;

  @ApiProperty({
    description: "会话累计备选模型/Provider 回落跳数",
    example: 1,
  })
  totalFallbackHops: number;

  @ApiPropertyOptional({
    description:
      "会话估算总费用（微美元整数；有调用但全部无单价时为 null，零调用时为 0）",
    nullable: true,
    type: Number,
    example: 3420,
  })
  totalCostMicroUsd: number | null;

  @ApiProperty({ description: "已定价调用数", example: 5 })
  pricedCallCount: number;

  @ApiProperty({ description: "未查到单价的调用数", example: 1 })
  unpricedCallCount: number;
}

/** `GET /api/agent/sessions/:sessionId/llm-trace` 响应体。 */
export class SessionLlmTraceResponseDto {
  @ApiProperty({
    description: "会话 ID（UUID）",
    example: "2c7f3b54-8a1e-4d9a-b7d2-9c83e1f2a4b0",
  })
  sessionId: string;

  @ApiProperty({ description: "会话类型", example: "ops_watch" })
  sessionKind: string;

  @ApiProperty({ description: "会话当前状态", example: "completed" })
  sessionStatus: string;

  @ApiProperty({
    description: "会话级聚合 Trace 指标",
    type: LlmTraceSummaryDto,
  })
  summary: LlmTraceSummaryDto;

  @ApiProperty({
    description: "按时间升序排列的底层 LLM 调用明细",
    type: [LlmTraceCallItemDto],
  })
  calls: LlmTraceCallItemDto[];

  @ApiProperty({
    description: "按序号升序排列的会话步骤摘要（可用于选择 What-If 回放锚点）",
    type: [TraceStepSummaryDto],
  })
  steps: TraceStepSummaryDto[];
}

// ── What-If 无副作用回放对比 DTO ────────────────────────────────────────────

/** `POST /api/agent/sessions/:sessionId/replay-dry-run` 请求体。 */
export class ReplayDryRunDto {
  @ApiProperty({
    description:
      "目标回放步骤序号（>= 1）。若该步为 assistant 步，则以其之前上下文重建提示并与该步历史回复对比；若为 user/tool 步，则截至该步（含）重建提示并与紧随其后的历史 assistant 回复对比。",
    example: 4,
    minimum: 1,
  })
  @IsInt()
  @Min(1)
  upToStepSeq: number;

  @ApiPropertyOptional({
    description:
      "覆盖本次 What-If 预测的模型/Provider 引用（支持 `providerId` 或 `providerId/model` 或 `providerId/model#variant`）",
    example: "openai/gpt-4o",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  overrideProviderRef?: string;

  @ApiPropertyOptional({
    description: "覆盖本次 What-If 预测的采样温度（0 ~ 2）",
    example: 0.2,
    minimum: 0,
    maximum: 2,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(2)
  overrideTemperature?: number;

  @ApiPropertyOptional({
    description:
      "覆盖本次 What-If 预测的 System Prompt（仅作用于本次隔离调用）",
    example: "你是一名资深 SRE，请先给出根因假设再给出最小止血步骤。",
    maxLength: 32768,
  })
  @IsOptional()
  @IsString()
  @MaxLength(32768)
  overrideSystemPrompt?: string;

  @ApiPropertyOptional({
    description: "可选输出 Token 上限覆盖（1 ~ 16384）",
    example: 2048,
    minimum: 1,
    maximum: 16384,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(16384)
  maxTokens?: number;
}

/** 脱敏重建后的单条消息预览。 */
export class ReplayMessagePreviewDto {
  @ApiProperty({
    description: "消息角色",
    enum: ["system", "user", "assistant", "tool"],
    example: "user",
  })
  role: "system" | "user" | "assistant" | "tool";

  @ApiProperty({
    description: "脱敏并截断后的消息正文预览",
    example: "请检查 executor-03 最近 10 分钟心跳异常的原因",
  })
  content: string;

  @ApiProperty({ description: "完整脱敏消息的字符数", example: 42 })
  charCount: number;

  @ApiPropertyOptional({
    description: "来源 agent_steps.seq（系统提示或合成首轮消息为 null）",
    nullable: true,
    type: Number,
    example: 1,
  })
  sourceStepSeq: number | null;
}

/** 截至 `upToStepSeq` 重建的脱敏上下文预览。 */
export class ReplayPromptPreviewDto {
  @ApiProperty({
    description: "系统提示词来源",
    enum: REPLAY_SYSTEM_PROMPT_SOURCES,
    example: "session_default",
  })
  systemPromptSource: ReplaySystemPromptSource;

  @ApiProperty({
    description: "参与构建本次上下文的历史步骤序号列表",
    type: [Number],
    example: [1, 2, 3],
  })
  contextStepSeqs: number[];

  @ApiProperty({ description: "重建消息总条数（含 system）", example: 4 })
  messageCount: number;

  @ApiProperty({ description: "重建消息总字符数", example: 3280 })
  totalChars: number;

  @ApiProperty({
    description: "脱敏后的消息预览列表",
    type: [ReplayMessagePreviewDto],
  })
  messages: ReplayMessagePreviewDto[];
}

/** 目标步骤对应的原始历史回复快照。 */
export class ReplayOriginalReplyDto {
  @ApiProperty({ description: "原始历史 assistant 步骤序号", example: 4 })
  stepSeq: number;

  @ApiPropertyOptional({
    description: "历史调用命中的 Provider",
    nullable: true,
    type: String,
    example: "openai",
  })
  provider: string | null;

  @ApiPropertyOptional({
    description: "历史调用命中的模型",
    nullable: true,
    type: String,
    example: "gpt-4o-mini",
  })
  model: string | null;

  @ApiProperty({
    description: "历史回复正文（已脱敏）",
    example: "executor-03 已失联 12 分钟，建议先检查网络连通性。",
  })
  content: string;

  @ApiProperty({ description: "历史该步发起的工具调用数", example: 0 })
  toolCallCount: number;

  @ApiProperty({
    description: "历史该步发起的工具名列表",
    type: [String],
    example: [],
  })
  toolCallNames: string[];

  @ApiProperty({ description: "历史端到端延迟（ms）", example: 2310 })
  latencyMs: number;

  @ApiPropertyOptional({
    description: "历史首 Token 延迟（ms；未采集为 null）",
    nullable: true,
    type: Number,
    example: 580,
  })
  ttftMs: number | null;

  @ApiPropertyOptional({
    description: "历史纯生成耗时（ms；未采集为 null）",
    nullable: true,
    type: Number,
    example: 1730,
  })
  generationDurationMs: number | null;

  @ApiPropertyOptional({
    description: "历史输出 TPS（仅基于 generationDurationMs；未采集为 null）",
    nullable: true,
    type: Number,
    example: 124.28,
  })
  outputTps: number | null;

  @ApiProperty({ description: "历史输入 Token 数", example: 1850 })
  tokensIn: number;

  @ApiProperty({ description: "历史输出 Token 数", example: 215 })
  tokensOut: number;

  @ApiProperty({ description: "历史缓存命中 Token 数", example: 1200 })
  cachedTokens: number;

  @ApiPropertyOptional({
    description: "历史费用（微美元整数；未记录为 null）",
    nullable: true,
    type: Number,
    example: 410,
  })
  costMicroUsd: number | null;

  @ApiProperty({
    description: "历史步骤创建时间（ISO-8601）",
    example: "2026-12-26T18:01:12.000Z",
  })
  createdAt: string;
}

/** 仅观察、绝不执行的候选工具调用预览。 */
export class ReplayObservedToolCallDto {
  @ApiProperty({ description: "模型生成的 tool_call id", example: "call_abc" })
  id: string;

  @ApiProperty({
    description: "工具名（仅观察，未执行）",
    example: "get_executor",
  })
  name: string;

  @ApiProperty({
    description: "脱敏并截断后的参数预览",
    example: '{"executorId":"exec-03"}',
  })
  argumentsPreview: string;
}

/** 本次隔离 What-If 预测调用结果。 */
export class ReplayCandidateReplyDto {
  @ApiPropertyOptional({
    description: "本次预测命中的 Provider",
    nullable: true,
    type: String,
    example: "openai",
  })
  provider: string | null;

  @ApiProperty({ description: "本次预测命中的模型", example: "gpt-4o" })
  model: string;

  @ApiProperty({
    description: "本次预测生成的正文（已脱敏）",
    example: "根因假设：1) 宿主机网络波动 2) 执行器进程 OOM...",
  })
  content: string;

  @ApiProperty({
    description:
      "观察到的工具调用请求列表（强制禁用了 tools，正常恒为空；即便上游返回也绝不执行）",
    type: [ReplayObservedToolCallDto],
  })
  observedToolCalls: ReplayObservedToolCallDto[];

  @ApiProperty({ description: "实测端到端耗时（ms）", example: 1890 })
  durationMs: number;

  @ApiPropertyOptional({
    description: "实测首 Token 延迟 TTFT（ms；非流式调用为 null）",
    nullable: true,
    type: Number,
    example: 410,
  })
  ttftMs: number | null;

  @ApiPropertyOptional({
    description: "实测纯生成耗时（ms；非流式调用为 null）",
    nullable: true,
    type: Number,
    example: 1480,
  })
  generationDurationMs: number | null;

  @ApiPropertyOptional({
    description:
      "实测输出 TPS（仅基于 generationDurationMs；无流式样本为 null）",
    nullable: true,
    type: Number,
    example: 162.16,
  })
  outputTps: number | null;

  @ApiProperty({ description: "实测输入 Token 数", example: 1920 })
  tokensIn: number;

  @ApiProperty({ description: "实测输出 Token 数", example: 240 })
  tokensOut: number;

  @ApiProperty({ description: "实测缓存命中输入 Token 数", example: 1024 })
  cachedTokens: number;

  @ApiPropertyOptional({
    description: "实测缓存命中率（0..1；tokensIn <= 0 时为 null）",
    nullable: true,
    type: Number,
    example: 0.5333,
  })
  cacheHitRate: number | null;

  @ApiPropertyOptional({
    description: "本次预测估算费用（微美元整数；无单价为 null）",
    nullable: true,
    type: Number,
    example: 820,
  })
  estimatedCostMicroUsd: number | null;
}

/** 文本差异行片段。 */
export class ReplayDiffHunkDto {
  @ApiProperty({
    description: "变更类型",
    enum: REPLAY_DIFF_HUNK_TYPES,
    example: "added",
  })
  type: ReplayDiffHunkType;

  @ApiProperty({
    description: "脱敏截断后的变更行正文",
    example: "根因假设：1) 宿主机网络波动",
  })
  text: string;
}

/** 原始回复与 What-If 预测回复的文本差异摘要。 */
export class ReplayTextDiffSummaryDto {
  @ApiProperty({ description: "两段正文是否逐字一致" })
  identical: boolean;

  @ApiProperty({ description: "原始回复字符数", example: 120 })
  originalChars: number;

  @ApiProperty({ description: "候选回复字符数", example: 205 })
  candidateChars: number;

  @ApiProperty({
    description: "字符数变化（candidate - original）",
    example: 85,
  })
  charDelta: number;

  @ApiProperty({ description: "原始回复行数", example: 3 })
  originalLines: number;

  @ApiProperty({ description: "候选回复行数", example: 5 })
  candidateLines: number;

  @ApiProperty({ description: "新增行数", example: 4 })
  addedLines: number;

  @ApiProperty({ description: "删除行数", example: 2 })
  removedLines: number;

  @ApiProperty({ description: "未变更行数", example: 1 })
  unchangedLines: number;

  @ApiProperty({ description: "文本行相似度（0..1）", example: 0.3333 })
  similarityRatio: number;

  @ApiProperty({
    description: "人类可读差异摘要",
    example: "正文变更：+4 行 / -2 行，字数变化 +85，相似度 33.3%",
  })
  summary: string;

  @ApiProperty({
    description: "代表性增删行预览（最多 20 条）",
    type: [ReplayDiffHunkDto],
  })
  hunks: ReplayDiffHunkDto[];
}

/** 并排对比结果（候选 - 原始）。 */
export class ReplayComparisonDto {
  @ApiProperty({
    description: "端到端延迟变化（ms，负数表示更快）",
    example: -420,
  })
  latencyDeltaMs: number;

  @ApiPropertyOptional({
    description: "延迟变化百分比（原始延迟 <= 0 时为 null）",
    nullable: true,
    type: Number,
    example: -18.18,
  })
  latencyDeltaPct: number | null;

  @ApiProperty({
    description: "输入 Token 变化（candidate - original）",
    example: 70,
  })
  tokensInDelta: number;

  @ApiProperty({
    description: "输出 Token 变化（candidate - original）",
    example: 25,
  })
  tokensOutDelta: number;

  @ApiPropertyOptional({
    description: "费用变化（微美元；任一方未定价时为 null）",
    nullable: true,
    type: Number,
    example: 410,
  })
  costDeltaMicroUsd: number | null;

  @ApiProperty({
    description: "回复文本差异摘要",
    type: ReplayTextDiffSummaryDto,
  })
  textDiff: ReplayTextDiffSummaryDto;
}

/** 本次 What-If 请求的参数覆盖摘要。 */
export class ReplayAppliedOverridesDto {
  @ApiPropertyOptional({
    description: "请求的 Provider/模型引用覆盖",
    nullable: true,
    type: String,
    example: "openai/gpt-4o",
  })
  providerRef: string | null;

  @ApiPropertyOptional({
    description: "请求的温度参数覆盖",
    nullable: true,
    type: Number,
    example: 0.2,
  })
  temperature: number | null;

  @ApiProperty({ description: "是否覆盖了系统提示词" })
  systemPromptOverridden: boolean;

  @ApiPropertyOptional({
    description: "请求的输出 Token 上限覆盖",
    nullable: true,
    type: Number,
    example: null,
  })
  maxTokens: number | null;
}

/** 零副作用保证声明（供前端展示与测试断言）。 */
export class ReplaySideEffectsGuardDto {
  @ApiProperty({
    description: "对 agent_* 数据库表的写入次数（恒为 0）",
    example: 0,
  })
  databaseMutations: number;

  @ApiProperty({ description: "实际执行的工具次数（恒为 0）", example: 0 })
  toolExecutions: number;

  @ApiProperty({
    description: "是否强制禁用工具调用（恒为 true）",
    example: true,
  })
  toolsDisabled: boolean;

  @ApiProperty({
    description: "是否向原会话污染写入 ai_usage_ledger（恒为 false）",
    example: false,
  })
  ledgerSessionPolluted: boolean;
}

/** `POST /api/agent/sessions/:sessionId/replay-dry-run` 响应体。 */
export class ReplayDryRunResponseDto {
  @ApiProperty({
    description: "会话 ID（UUID）",
    example: "2c7f3b54-8a1e-4d9a-b7d2-9c83e1f2a4b0",
  })
  sessionId: string;

  @ApiProperty({ description: "请求的目标步骤序号", example: 4 })
  upToStepSeq: number;

  @ApiProperty({ description: "是否成功完成一次上游模型隔离预测" })
  executed: boolean;

  @ApiProperty({
    description: "执行状态：completed / unavailable / failed",
    enum: REPLAY_DRY_RUN_STATUSES,
    example: "completed",
  })
  status: ReplayDryRunStatus;

  @ApiPropertyOptional({
    description: "未执行或失败时的结构化原因说明（completed 时为 null）",
    nullable: true,
    type: String,
    example: null,
  })
  unavailableReason: string | null;

  @ApiProperty({
    description: "执行提示与参数生效说明",
    type: [String],
    example: [],
  })
  warnings: string[];

  @ApiProperty({
    description: "本次请求传入的覆盖参数摘要",
    type: ReplayAppliedOverridesDto,
  })
  appliedOverrides: ReplayAppliedOverridesDto;

  @ApiProperty({
    description: "无副作用隔离守卫状态",
    type: ReplaySideEffectsGuardDto,
  })
  sideEffects: ReplaySideEffectsGuardDto;

  @ApiProperty({
    description: "从历史步骤重建的脱敏消息预览",
    type: ReplayPromptPreviewDto,
  })
  promptPreview: ReplayPromptPreviewDto;

  @ApiPropertyOptional({
    description:
      "该步骤对应的原始历史回复快照（若无对应 assistant 步则为 null）",
    nullable: true,
    type: ReplayOriginalReplyDto,
  })
  original: ReplayOriginalReplyDto | null;

  @ApiPropertyOptional({
    description: "本次隔离预测结果（未执行或失败时为 null）",
    nullable: true,
    type: ReplayCandidateReplyDto,
  })
  candidate: ReplayCandidateReplyDto | null;

  @ApiPropertyOptional({
    description:
      "与原始历史回复的并排对比摘要（无原始回复或本次未完成预测时为 null）",
    nullable: true,
    type: ReplayComparisonDto,
  })
  comparison: ReplayComparisonDto | null;
}
