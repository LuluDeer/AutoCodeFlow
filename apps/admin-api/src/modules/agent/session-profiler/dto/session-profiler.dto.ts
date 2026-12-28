import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import {
  SESSION_PROFILE_EXPORT_SCHEMA_VERSION,
  SESSION_PROFILE_SCHEMA_VERSION,
  SESSION_PROFILER_HINT_CODES,
  SESSION_PROFILER_HINT_SEVERITIES,
  SESSION_PROFILER_SPAN_LANES,
  SESSION_PROFILER_SPAN_STATUSES,
  type SessionProfileExportResult,
  type SessionProfileResult,
  type SessionProfilerHintCode,
  type SessionProfilerHintEvidenceValue,
  type SessionProfilerHintSeverity,
  type SessionProfilerOptimizationHint,
  type SessionProfilerSessionMeta,
  type SessionProfilerSpan,
  type SessionProfilerSpanLane,
  type SessionProfilerSpanStatus,
  type SessionProfilerSummary,
  type SessionProfilerTokenCurvePoint,
  type SessionProfilerToolBottleneck,
} from "../session-profiler.types";

export class SessionProfilerSessionMetaDto implements SessionProfilerSessionMeta {
  @ApiProperty({ format: "uuid", description: "Agent 会话编号" })
  sessionId: string;

  @ApiProperty({ description: "会话类型（chat / ops_watch / incident 等）" })
  kind: string;

  @ApiProperty({ description: "会话状态" })
  status: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "已脱敏的会话标题（不含原始凭据）",
  })
  title: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    format: "date-time",
    description: "会话开始时刻（ISO-8601）",
  })
  startedAt: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    format: "date-time",
    description: "会话结束时刻（ISO-8601）",
  })
  finishedAt: string | null;

  @ApiProperty({
    format: "date-time",
    description: "会话创建时刻（ISO-8601）",
  })
  createdAt: string;
}

export class SessionProfilerSpanDto implements SessionProfilerSpan {
  @ApiProperty({ description: "确定性 Span 标识" })
  spanId: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "父 Span 标识（顶层为 null）",
  })
  parentId: string | null;

  @ApiProperty({
    enum: SESSION_PROFILER_SPAN_LANES,
    description: "火焰图泳道类型",
  })
  lane: SessionProfilerSpanLane;

  @ApiProperty({ description: "脱敏后的 Span 展示标签（零原始提示词/密钥）" })
  label: string;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: "关联的会话步骤序号",
  })
  stepSeq: number | null;

  @ApiPropertyOptional({
    description: "工具名称（tool_call / approval_wait / 工具 retry_gap 泳道）",
  })
  toolName?: string;

  @ApiProperty({
    enum: SESSION_PROFILER_SPAN_STATUSES,
    description: "归一化执行状态",
  })
  status: SessionProfilerSpanStatus;

  @ApiProperty({ description: "相对时间线起点的偏移毫秒数（>= 0）" })
  offsetMs: number;

  @ApiProperty({ description: "Span 耗时毫秒数（>= 0）" })
  durationMs: number;

  @ApiProperty({
    description: "占会话总墙钟耗时的百分比（0..100，保留 2 位小数）",
  })
  shareOfTotalPct: number;

  @ApiProperty({ description: "输入 Token 数（非 LLM Span 为 0）" })
  tokensIn: number;

  @ApiProperty({ description: "输出 Token 数（非 LLM Span 为 0）" })
  tokensOut: number;

  @ApiProperty({ description: "Prompt Cache 命中读取 Token 数" })
  cacheReadTokens: number;

  @ApiProperty({ description: "费用（微美元，1 USD = 1_000_000）" })
  costMicroUsd: number;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "脱敏后的模型 Provider 标识",
  })
  provider?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "脱敏后的模型名称",
  })
  model?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "脱敏后的错误摘要（不含原始凭据或响应体）",
  })
  errorSummary?: string | null;
}

export class SessionProfilerToolBottleneckDto implements SessionProfilerToolBottleneck {
  @ApiProperty({ description: "工具名称" })
  toolName: string;

  @ApiProperty({
    description: "工具风险等级（read / write / dangerous / unknown）",
  })
  tier: string;

  @ApiProperty({ description: "总调用次数" })
  callCount: number;

  @ApiProperty({ description: "失败/超时/拒绝/熔断次数" })
  errorCount: number;

  @ApiProperty({ description: "错误率百分比（0..100，保留 2 位小数）" })
  errorRatePct: number;

  @ApiProperty({ description: "累计耗时毫秒数" })
  totalMs: number;

  @ApiProperty({ description: "平均耗时毫秒数（保留 2 位小数）" })
  avgMs: number;

  @ApiProperty({ description: "P95 耗时毫秒数（最近秩整数）" })
  p95Ms: number;

  @ApiProperty({ description: "单次最大耗时毫秒数" })
  maxMs: number;

  @ApiProperty({
    description: "占全部工具总耗时的百分比（0..100，保留 2 位小数）",
  })
  shareOfToolTimePct: number;
}

export class SessionProfilerTokenCurvePointDto implements SessionProfilerTokenCurvePoint {
  @ApiProperty({ description: "模型推理步骤序号" })
  stepSeq: number;

  @ApiProperty({ description: "本轮输入 Token 数" })
  tokensIn: number;

  @ApiProperty({ description: "截至本轮累计输入 Token 数" })
  cumulativeTokensIn: number;

  @ApiProperty({ description: "本轮输出 Token 数" })
  tokensOut: number;

  @ApiProperty({ description: "截至本轮累计输出 Token 数" })
  cumulativeTokensOut: number;

  @ApiProperty({ description: "本轮 Prompt Cache 读取 Token 数" })
  cacheReadTokens: number;

  @ApiProperty({ description: "本轮 Prompt Cache 命中率百分比（0..100）" })
  cacheHitPct: number;

  @ApiProperty({ description: "本轮费用（微美元）" })
  costMicroUsd: number;

  @ApiProperty({ description: "截至本轮累计费用（微美元）" })
  cumulativeCostMicroUsd: number;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "本轮路由的 Provider",
  })
  provider: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "本轮路由的模型",
  })
  model: string | null;
}

export class SessionProfilerOptimizationHintDto implements SessionProfilerOptimizationHint {
  @ApiProperty({
    enum: SESSION_PROFILER_HINT_CODES,
    description: "确定性优化建议代码",
  })
  code: SessionProfilerHintCode;

  @ApiProperty({
    enum: SESSION_PROFILER_HINT_SEVERITIES,
    description: "严重等级（info / warn / critical）",
  })
  severity: SessionProfilerHintSeverity;

  @ApiProperty({ description: "简明标题" })
  title: string;

  @ApiProperty({ description: "观测事实与量化明细" })
  detail: string;

  @ApiProperty({ description: "可执行优化建议" })
  recommendation: string;

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "结构化指标证据（仅安全数值/短标签，无密钥）",
  })
  evidence: Record<string, SessionProfilerHintEvidenceValue>;
}

export class SessionProfilerSummaryDto implements SessionProfilerSummary {
  @ApiProperty({ description: "会话剖析总墙钟耗时（ms）" })
  totalDurationMs: number;

  @ApiProperty({ description: "LLM 推理泳道累计耗时（ms）" })
  llmDurationMs: number;

  @ApiProperty({ description: "工具执行泳道累计耗时（ms）" })
  toolDurationMs: number;

  @ApiProperty({ description: "审批等待泳道累计耗时（ms）" })
  approvalWaitMs: number;

  @ApiProperty({ description: "重试退避间隙累计耗时（ms）" })
  retryGapMs: number;

  @ApiProperty({ description: "总 Span 数量" })
  spanCount: number;

  @ApiProperty({ description: "LLM 推理轮数" })
  llmTurnCount: number;

  @ApiProperty({ description: "工具调用总次数" })
  toolCallCount: number;

  @ApiProperty({ description: "工具异常总次数" })
  toolErrorCount: number;

  @ApiProperty({ description: "审批等待段数量" })
  approvalWaitCount: number;

  @ApiProperty({ description: "重试间隙段数量" })
  retryGapCount: number;

  @ApiProperty({ description: "累计输入 Token 数" })
  totalTokensIn: number;

  @ApiProperty({ description: "累计输出 Token 数" })
  totalTokensOut: number;

  @ApiProperty({ description: "累计 Prompt Cache 读取 Token 数" })
  totalCacheReadTokens: number;

  @ApiProperty({ description: "整体 Prompt Cache 命中率百分比（0..100）" })
  overallCacheHitPct: number;

  @ApiProperty({ description: "累计费用（微美元）" })
  totalCostMicroUsd: number;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "耗时占比最高的瓶颈工具名",
  })
  bottleneckToolName: string | null;

  @ApiProperty({ description: "头号瓶颈工具占全部工具耗时的百分比（0..100）" })
  bottleneckToolSharePct: number;

  @ApiProperty({ description: "ai_usage_ledger 台账数据源是否可用" })
  usageLedgerAvailable: boolean;
}

export class SessionProfileResponseDto implements SessionProfileResult {
  @ApiProperty({
    enum: [SESSION_PROFILE_SCHEMA_VERSION],
    description: "剖析结果契约版本",
  })
  schemaVersion: typeof SESSION_PROFILE_SCHEMA_VERSION;

  @ApiProperty({ type: SessionProfilerSessionMetaDto })
  session: SessionProfilerSessionMetaDto;

  @ApiProperty({ type: SessionProfilerSummaryDto })
  summary: SessionProfilerSummaryDto;

  @ApiProperty({ type: [SessionProfilerSpanDto] })
  spans: SessionProfilerSpanDto[];

  @ApiProperty({ type: [SessionProfilerToolBottleneckDto] })
  toolBottlenecks: SessionProfilerToolBottleneckDto[];

  @ApiProperty({ type: [SessionProfilerTokenCurvePointDto] })
  tokenCurve: SessionProfilerTokenCurvePointDto[];

  @ApiProperty({ type: [SessionProfilerOptimizationHintDto] })
  optimizationHints: SessionProfilerOptimizationHintDto[];

  @ApiProperty({
    type: [String],
    description: "fail-open 降级的数据源列表（如 ai_usage_ledger）",
  })
  degradedSources: string[];

  @ApiProperty({
    description:
      "规范剖析载荷（不含 generatedAt）的确定性 SHA-256 摘要（64 位小写 hex）",
  })
  profileSha256: string;

  @ApiProperty({
    format: "date-time",
    description: "响应生成时刻（ISO-8601）",
  })
  generatedAt: string;
}

export class SessionProfileExportResponseDto implements SessionProfileExportResult {
  @ApiProperty({
    enum: [SESSION_PROFILE_EXPORT_SCHEMA_VERSION],
    description: "剖析导出契约版本",
  })
  schemaVersion: typeof SESSION_PROFILE_EXPORT_SCHEMA_VERSION;

  @ApiProperty({ format: "uuid", description: "Agent 会话编号" })
  sessionId: string;

  @ApiProperty({
    description: "建议导出文件名（如 session-profile-<shortId>.md）",
  })
  filename: string;

  @ApiProperty({
    description:
      "规范剖析载荷的确定性 SHA-256 摘要（与剖析详情接口逐字节一致）",
  })
  profileSha256: string;

  @ApiProperty({
    description:
      "导出 Markdown 文本 UTF-8 的确定性 SHA-256 摘要（64 位小写 hex）",
  })
  markdownSha256: string;

  @ApiProperty({
    description: "脱敏后的确定性 Markdown 剖析报告，可直接贴入故障/性能工单",
  })
  markdown: string;

  @ApiProperty({ type: SessionProfilerSessionMetaDto })
  session: SessionProfilerSessionMetaDto;

  @ApiProperty({ type: SessionProfilerSummaryDto })
  summary: SessionProfilerSummaryDto;

  @ApiProperty({ type: [SessionProfilerToolBottleneckDto] })
  toolBottlenecks: SessionProfilerToolBottleneckDto[];

  @ApiProperty({ type: [SessionProfilerTokenCurvePointDto] })
  tokenCurve: SessionProfilerTokenCurvePointDto[];

  @ApiProperty({ type: [SessionProfilerOptimizationHintDto] })
  optimizationHints: SessionProfilerOptimizationHintDto[];

  @ApiProperty({
    type: [String],
    description: "fail-open 降级的数据源列表",
  })
  degradedSources: string[];

  @ApiProperty({
    format: "date-time",
    description: "导出响应生成时刻（ISO-8601）",
  })
  exportedAt: string;
}
