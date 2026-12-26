import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/** 瀑布时间轴 Span 类型。 */
export const TRACE_WATERFALL_SPAN_KINDS = [
  "llm",
  "tool",
  "approval",
  "subagent",
] as const;
export type TraceWaterfallSpanKind =
  (typeof TRACE_WATERFALL_SPAN_KINDS)[number];

/** 归一化后的 Span 执行状态（用于统一视觉语义与筛选）。 */
export const TRACE_WATERFALL_SPAN_STATUSES = [
  "ok",
  "error",
  "timeout",
  "denied",
  "waiting",
  "running",
] as const;
export type TraceWaterfallSpanStatus =
  (typeof TRACE_WATERFALL_SPAN_STATUSES)[number];

/** LLM Span 内部两段子区间类型（首 Token 等待 + 流式生成）。 */
export const TRACE_WATERFALL_LLM_SEGMENT_KINDS = [
  "llm_ttft",
  "llm_generation",
] as const;
export type TraceWaterfallLlmSegmentKind =
  (typeof TRACE_WATERFALL_LLM_SEGMENT_KINDS)[number];

/** 会话端到端耗时按阶段拆解（ms）。 */
export class TraceWaterfallBreakdownDto {
  @ApiProperty({
    description: "全部 LLM 调用的首 Token 等待（TTFT）累计耗时（ms）",
    example: 1420,
  })
  llmTtftMs: number;

  @ApiProperty({
    description: "全部 LLM 调用的流式输出生成累计耗时（ms）",
    example: 3860,
  })
  llmGenerationMs: number;

  @ApiProperty({
    description: "全部工具 / MCP 调用执行累计耗时（ms）",
    example: 2150,
  })
  toolExecMs: number;

  @ApiProperty({
    description: "全部人工审批等待累计耗时（ms）",
    example: 4800,
  })
  approvalWaitMs: number;

  @ApiProperty({
    description: "全部子代理委派会话累计耗时（ms）",
    example: 3200,
  })
  subagentMs: number;

  @ApiProperty({
    description:
      "墙钟时间中未被任何 Span 覆盖的调度/上下文拼装/落库间隙耗时（ms）",
    example: 410,
  })
  overheadMs: number;
}

/** Span 内部细分时间段（用于 LLM TTFT + 流式生成双段甘特渲染）。 */
export class TraceWaterfallSegmentDto {
  @ApiProperty({
    description: "子阶段类型",
    enum: TRACE_WATERFALL_LLM_SEGMENT_KINDS,
    example: "llm_ttft",
  })
  kind: TraceWaterfallLlmSegmentKind;

  @ApiProperty({
    description: "相对会话时间轴起点的偏移（ms）",
    example: 120,
  })
  offsetMs: number;

  @ApiProperty({
    description: "该子阶段持续时长（ms）",
    example: 640,
  })
  durationMs: number;
}

/** LLM Span 专属遥测明细（与 ai_usage_ledger 口径一致）。 */
export class TraceWaterfallLlmDetailDto {
  @ApiProperty({
    description: "对应的 ai_usage_ledger 记录 ID",
    example: "7e134b2a-9c56-4812-8b9f-7f95a93e48c1",
  })
  ledgerId: string;

  @ApiProperty({ description: "调用用途", example: "agent" })
  purpose: string;

  @ApiProperty({ description: "实际命中的 Provider ID", example: "openai" })
  providerId: string;

  @ApiProperty({ description: "实际命中的模型名", example: "gpt-4o-mini" })
  model: string;

  @ApiProperty({ description: "输入 Token 数", example: 2400 })
  tokensIn: number;

  @ApiProperty({ description: "输出 Token 数", example: 380 })
  tokensOut: number;

  @ApiProperty({ description: "Prompt Cache 命中 Token 数", example: 1200 })
  cachedTokens: number;

  @ApiPropertyOptional({
    description: "Prompt Cache 命中率（0..1；tokensIn=0 时为 null）",
    nullable: true,
    type: Number,
    example: 0.5,
  })
  cacheHitRate: number | null;

  @ApiPropertyOptional({
    description: "原始采集的首 Token 延迟 TTFT（ms；未采集为 null）",
    nullable: true,
    type: Number,
    example: 640,
  })
  ttftMs: number | null;

  @ApiPropertyOptional({
    description: "原始采集的流式生成耗时（ms；未采集为 null）",
    nullable: true,
    type: Number,
    example: 1960,
  })
  generationDurationMs: number | null;

  @ApiProperty({
    description: "投影到时间轴的 TTFT 段耗时（ms）",
    example: 640,
  })
  ttftSegmentMs: number;

  @ApiProperty({
    description: "投影到时间轴的生成段耗时（ms）",
    example: 1960,
  })
  generationSegmentMs: number;

  @ApiPropertyOptional({
    description:
      "输出速率 TPS（严格按 generationDurationMs 计算；缺失时为 null）",
    nullable: true,
    type: Number,
    example: 48.5,
  })
  outputTps: number | null;

  @ApiProperty({ description: "总尝试次数（含重试，>= 1）", example: 1 })
  attemptCount: number;

  @ApiProperty({ description: "重试次数（attemptCount - 1）", example: 0 })
  retries: number;

  @ApiProperty({ description: "降级切换跳数", example: 0 })
  fallbackHops: number;

  @ApiPropertyOptional({
    description: "Key 短指纹（已脱敏，最多 16 字符）",
    nullable: true,
    type: String,
    example: "k_9f2a4c1b",
  })
  keyFingerprint: string | null;

  @ApiPropertyOptional({
    description: "失败错误分类短标签（成功为 null）",
    nullable: true,
    type: String,
    example: null,
  })
  errorKind: string | null;

  @ApiProperty({
    description: "是否为慢调用或失败调用（用于高亮推荐进入 What-If 回放）",
    example: false,
  })
  isSlowOrFailed: boolean;
}

/** 工具 / MCP Span 专属明细（严格脱敏，不暴露敏感参数或结果全文）。 */
export class TraceWaterfallToolDetailDto {
  @ApiProperty({
    description: "agent_tool_calls 主键 ID",
    example: "8a134b2a-9c56-4812-8b9f-7f95a93e48c2",
  })
  toolCallRowId: string;

  @ApiPropertyOptional({
    description: "模型侧 tool_call_id（存量可为 null）",
    nullable: true,
    type: String,
    example: "call_abc123",
  })
  toolCallId: string | null;

  @ApiProperty({ description: "工具名称", example: "call_mcp_tool" })
  toolName: string;

  @ApiProperty({
    description: "工具风险分级（read / write / dangerous）",
    example: "write",
  })
  tier: string;

  @ApiProperty({
    description: "是否为 MCP 工具调用",
    example: true,
  })
  isMcp: boolean;

  @ApiPropertyOptional({
    description: "当工具为 call_mcp_tool 时解析出的远端 MCP 工具名",
    nullable: true,
    type: String,
    example: "github_list_issues",
  })
  mcpRemoteToolName: string | null;

  @ApiPropertyOptional({
    description: "关联的审批键（若曾触发人工审批）",
    nullable: true,
    type: String,
    example: "apr-11111111-abcd1234",
  })
  approvalId: string | null;

  @ApiProperty({
    description: "工具返回结果是否被截断",
    example: false,
  })
  resultTruncated: boolean;

  @ApiPropertyOptional({
    description: "脱敏截断后的拒绝/错误原因（成功为 null）",
    nullable: true,
    type: String,
    example: null,
  })
  errorMessage: string | null;
}

/** 审批等待 Span 专属明细。 */
export class TraceWaterfallApprovalDetailDto {
  @ApiProperty({
    description: "agent_approvals 主键 ID",
    example: "9b134b2a-9c56-4812-8b9f-7f95a93e48c3",
  })
  approvalRowId: string;

  @ApiProperty({
    description: "审批幂等键",
    example: "apr-11111111-abcd1234",
  })
  approvalKey: string;

  @ApiProperty({ description: "触发审批的工具名", example: "trigger_task" })
  toolName: string;

  @ApiProperty({
    description: "脱敏截断后的审批理由",
    example: "写操作需人工放行",
  })
  reason: string;

  @ApiPropertyOptional({
    description: "审批处置人标识（未处置为 null）",
    nullable: true,
    type: String,
    example: "user:alice",
  })
  decidedBy: string | null;

  @ApiPropertyOptional({
    description: "人工决策时刻（ISO-8601）",
    nullable: true,
    type: String,
    example: "2026-12-26T10:00:08.000Z",
  })
  decidedAt: string | null;

  @ApiPropertyOptional({
    description: "执行体领取并消费审批票据时刻（ISO-8601）",
    nullable: true,
    type: String,
    example: "2026-12-26T10:00:08.450Z",
  })
  consumedAt: string | null;

  @ApiPropertyOptional({
    description: "等待人工点击决策的耗时（createdAt -> decidedAt，ms）",
    nullable: true,
    type: Number,
    example: 4350,
  })
  decisionWaitMs: number | null;

  @ApiPropertyOptional({
    description: "批准后排队恢复领取的耗时（decidedAt -> consumedAt，ms）",
    nullable: true,
    type: Number,
    example: 450,
  })
  resumeWaitMs: number | null;

  @ApiProperty({ description: "会签所需人数（>= 1）", example: 1 })
  requiredApprovers: number;

  @ApiProperty({
    description: "会签状态（none / pending_second / complete）",
    example: "none",
  })
  cosignStatus: string;
}

/** 子代理委派 Span 专属明细。 */
export class TraceWaterfallSubagentDetailDto {
  @ApiProperty({
    description: "子代理会话 ID（UUID）",
    example: "22222222-2222-4222-8222-222222222222",
  })
  childSessionId: string;

  @ApiProperty({ description: "子会话类型", example: "ops_watch" })
  kind: string;

  @ApiPropertyOptional({
    description: "子会话标题",
    nullable: true,
    type: String,
    example: "检查从节点磁盘占用",
  })
  title: string | null;

  @ApiPropertyOptional({
    description: "脱敏截断后的子会话结论摘要",
    nullable: true,
    type: String,
    example: "从节点 /var/log 占用 82%",
  })
  summary: string | null;

  @ApiPropertyOptional({
    description: "脱敏截断后的子会话错误信息",
    nullable: true,
    type: String,
    example: null,
  })
  errorMessage: string | null;

  @ApiProperty({ description: "子会话累计步骤数", example: 4 })
  totalSteps: number;

  @ApiProperty({ description: "子会话累计工具调用数", example: 2 })
  totalToolCalls: number;

  @ApiProperty({ description: "子会话累计输入 Token", example: 3200 })
  totalTokensIn: number;

  @ApiProperty({ description: "子会话累计输出 Token", example: 510 })
  totalTokensOut: number;
}

/** 统一时间轴单个执行 Span。 */
export class TraceWaterfallSpanDto {
  @ApiProperty({
    description:
      "Span 唯一标识（如 llm:<id> / tool:<id> / approval:<id> / subagent:<id>）",
    example: "llm:7e134b2a-9c56-4812-8b9f-7f95a93e48c1",
  })
  id: string;

  @ApiPropertyOptional({
    description: "父 Span ID（用于树形层级缩进，顶层为 null）",
    nullable: true,
    type: String,
    example: null,
  })
  parentSpanId: string | null;

  @ApiProperty({
    description: "Span 类型",
    enum: TRACE_WATERFALL_SPAN_KINDS,
    example: "llm",
  })
  kind: TraceWaterfallSpanKind;

  @ApiProperty({
    description: "人类可读展示标签",
    example: "openai/gpt-4o-mini",
  })
  label: string;

  @ApiProperty({
    description: "归一化执行状态",
    enum: TRACE_WATERFALL_SPAN_STATUSES,
    example: "ok",
  })
  status: TraceWaterfallSpanStatus;

  @ApiProperty({
    description:
      "底层原始状态值（如 succeeded / quota_rejected / awaiting_approval / consumed）",
    example: "succeeded",
  })
  rawStatus: string;

  @ApiProperty({ description: "层级缩进深度（0..3）", example: 0 })
  depth: number;

  @ApiPropertyOptional({
    description: "关联的会话步骤序号 agent_steps.seq（用于一键 What-If 回放）",
    nullable: true,
    type: Number,
    example: 2,
  })
  stepSeq: number | null;

  @ApiProperty({
    description: "Span 起始时刻（ISO-8601）",
    example: "2026-12-26T10:00:00.000Z",
  })
  startedAt: string;

  @ApiProperty({
    description: "Span 结束时刻（ISO-8601）",
    example: "2026-12-26T10:00:02.600Z",
  })
  finishedAt: string;

  @ApiProperty({
    description: "相对会话时间轴起点的偏移（ms）",
    example: 0,
  })
  offsetMs: number;

  @ApiProperty({ description: "Span 总持续耗时（ms）", example: 2600 })
  durationMs: number;

  @ApiProperty({
    description: "占会话总墙钟时长的比例（0..1，保留 4 位小数）",
    example: 0.2412,
  })
  durationShare: number;

  @ApiProperty({
    description: "是否位于端到端最长顺序关键路径上",
    example: true,
  })
  isCriticalPath: boolean;

  @ApiProperty({
    description: "是否为本次会话的头号关键瓶颈 Span",
    example: true,
  })
  isBottleneck: boolean;

  @ApiPropertyOptional({
    description: "估算费用（微美元整数；非 LLM 或未计价为 null）",
    nullable: true,
    type: Number,
    example: 500,
  })
  costMicroUsd: number | null;

  @ApiProperty({
    description: "内部子阶段列表（LLM Span 包含 TTFT 与流式生成两段）",
    type: [TraceWaterfallSegmentDto],
  })
  segments: TraceWaterfallSegmentDto[];

  @ApiPropertyOptional({
    description: "LLM Span 明细（kind=llm 时非空）",
    nullable: true,
    type: TraceWaterfallLlmDetailDto,
  })
  llm: TraceWaterfallLlmDetailDto | null;

  @ApiPropertyOptional({
    description: "工具 / MCP Span 明细（kind=tool 时非空）",
    nullable: true,
    type: TraceWaterfallToolDetailDto,
  })
  tool: TraceWaterfallToolDetailDto | null;

  @ApiPropertyOptional({
    description: "审批等待 Span 明细（kind=approval 时非空）",
    nullable: true,
    type: TraceWaterfallApprovalDetailDto,
  })
  approval: TraceWaterfallApprovalDetailDto | null;

  @ApiPropertyOptional({
    description: "子代理委派 Span 明细（kind=subagent 时非空）",
    nullable: true,
    type: TraceWaterfallSubagentDetailDto,
  })
  subagent: TraceWaterfallSubagentDetailDto | null;
}

/** `GET /api/agent/sessions/:sessionId/trace-waterfall` 响应体。 */
export class SessionTraceWaterfallResponseDto {
  @ApiProperty({
    description: "会话 ID（UUID）",
    example: "11111111-1111-4111-8111-111111111111",
  })
  sessionId: string;

  @ApiProperty({ description: "会话类型", example: "ops_watch" })
  sessionKind: string;

  @ApiProperty({ description: "会话当前状态", example: "succeeded" })
  sessionStatus: string;

  @ApiPropertyOptional({
    description: "统一时间轴起始时刻（ISO-8601）",
    nullable: true,
    type: String,
    example: "2026-12-26T10:00:00.000Z",
  })
  startedAt: string | null;

  @ApiPropertyOptional({
    description: "统一时间轴结束时刻（ISO-8601；空待跑会话可为 null）",
    nullable: true,
    type: String,
    example: "2026-12-26T10:00:15.840Z",
  })
  finishedAt: string | null;

  @ApiProperty({
    description: "端到端墙钟总耗时（ms）",
    example: 15840,
  })
  totalDurationMs: number;

  @ApiProperty({
    description: "各阶段累计耗时拆解（ms）",
    type: TraceWaterfallBreakdownDto,
  })
  breakdownMs: TraceWaterfallBreakdownDto;

  @ApiPropertyOptional({
    description:
      "会话估算总费用（微美元整数；严格区分未计价 null 与真实 0 费用）",
    nullable: true,
    type: Number,
    example: 1240,
  })
  totalCostMicroUsd: number | null;

  @ApiProperty({ description: "成功计价的 LLM 调用条数", example: 2 })
  pricedCallCount: number;

  @ApiProperty({ description: "缺少单价未能计价的 LLM 调用条数", example: 0 })
  unpricedCallCount: number;

  @ApiPropertyOptional({
    description:
      "关键路径上耗时最大的头号瓶颈 Span ID（无耗时 Span 时为 null）",
    nullable: true,
    type: String,
    example: "approval:9b134b2a-9c56-4812-8b9f-7f95a93e48c3",
  })
  bottleneckSpanId: string | null;

  @ApiProperty({
    description: "按起始时间与层级排序后的统一时间轴 Span 列表",
    type: [TraceWaterfallSpanDto],
  })
  spans: TraceWaterfallSpanDto[];
}
