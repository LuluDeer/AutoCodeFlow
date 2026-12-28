import { Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  GEN_AI_OPERATIONS,
  GEN_AI_SPAN_KINDS,
  GEN_AI_SPAN_STATUSES,
} from "../genai-otel.types";
import type {
  GenAiOperation,
  GenAiSpanAttributes,
  GenAiSpanKind,
  GenAiSpanStatus,
  OtlpTracePayload,
} from "../genai-otel.types";

// ── Query & Request Body DTOs ───────────────────────────────────────────────

export class ListGenAiTracesQueryDto {
  @ApiPropertyOptional({ description: "按会话 ID 精确过滤（acf.session.id）" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  sessionId?: string;

  @ApiPropertyOptional({
    description: "按模型名称过滤（大小写不敏感子串匹配）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  model?: string;

  @ApiPropertyOptional({
    description: "按 GenAI 系统过滤（gen_ai.system，如 anthropic / openai）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  system?: string;

  @ApiPropertyOptional({
    enum: GEN_AI_OPERATIONS,
    description: "按 GenAI 操作类型过滤（gen_ai.operation.name）",
  })
  @IsOptional()
  @IsIn(GEN_AI_OPERATIONS)
  operation?: GenAiOperation;

  @ApiPropertyOptional({
    enum: GEN_AI_SPAN_STATUSES,
    description: "按追踪聚合状态过滤（ok / error / unset）",
  })
  @IsOptional()
  @IsIn(GEN_AI_SPAN_STATUSES)
  status?: GenAiSpanStatus;

  @ApiPropertyOptional({
    default: 50,
    minimum: 1,
    maximum: 200,
    description: "返回追踪摘要数量上限（默认 50，最大 200）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class ExportOtlpJsonDto {
  @ApiPropertyOptional({
    description:
      "指定导出的单个 W3C traceId（32 位十六进制）；缺省导出近期追踪",
    example: "4bf92f3577b34da6a3ce929d0e0e4736",
  })
  @IsOptional()
  @IsString()
  @Matches(/^[0-9a-fA-F]{32}$/, {
    message: "traceId must be a 32-character hexadecimal W3C trace ID",
  })
  traceId?: string;

  @ApiPropertyOptional({
    default: 20,
    minimum: 1,
    maximum: 100,
    description: "未指定 traceId 时最多导出的近期追踪数（默认 20，最大 100）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({
    default: false,
    description:
      "环形缓冲为空且未指定 traceId 时，是否现场合成一条诊断样例用于验证 OTLP/JSON 导出（不写入缓冲）",
  })
  @IsOptional()
  @IsBoolean()
  includeSampleWhenEmpty?: boolean;

  @ApiPropertyOptional({
    description: "覆盖 resource.attributes 中的 service.name",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  serviceName?: string;

  @ApiPropertyOptional({
    description: "覆盖 resource.attributes 中的 service.version",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  serviceVersion?: string;

  @ApiPropertyOptional({
    description: "覆盖 resource.attributes 中的 deployment.environment",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  deploymentEnv?: string;
}

export class RecordSampleTraceDto {
  @ApiPropertyOptional({ description: "可选诊断会话 ID" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  sessionId?: string;

  @ApiPropertyOptional({ description: "可选诊断数字员工 ID" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  employeeId?: string;

  @ApiPropertyOptional({
    default: "anthropic",
    description: "gen_ai.system 取值",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  system?: string;

  @ApiPropertyOptional({
    default: "claude-sonnet-4-5",
    description: "gen_ai.request.model / gen_ai.response.model 取值",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  model?: string;

  @ApiPropertyOptional({
    default: false,
    description:
      "是否在 execute_tool 子 span 中注入模拟错误以验证异常瀑布流展示",
  })
  @IsOptional()
  @IsBoolean()
  includeError?: boolean;
}

// ── Response DTOs ───────────────────────────────────────────────────────────

export class GenAiOtelRedactionPolicyDto {
  @ApiProperty({ example: true })
  metadataOnlyDefault: true;

  @ApiProperty({ example: false })
  rawContentCaptureEnabled: false;

  @ApiProperty({ example: true })
  secretScrubbingEnabled: true;

  @ApiProperty({ type: [String] })
  allowedAttributeKeys: string[];

  @ApiProperty({ type: [String] })
  blockedKeyPatterns: string[];
}

export class GenAiOtelConfigResponseDto {
  @ApiProperty()
  otelEnabled: boolean;

  @ApiProperty()
  otlpEndpointConfigured: boolean;

  @ApiProperty({ nullable: true, type: String })
  otlpEndpointHost: string | null;

  @ApiProperty()
  serviceName: string;

  @ApiProperty({ example: "1.29.0" })
  specVersion: string;

  @ApiProperty()
  ringCapacity: number;

  @ApiProperty()
  ringSize: number;

  @ApiProperty()
  traceCount: number;

  @ApiProperty()
  utilizationPercent: number;

  @ApiProperty()
  totalRecordedSpans: number;

  @ApiProperty()
  evictedSpans: number;

  @ApiProperty({ type: GenAiOtelRedactionPolicyDto })
  redactionPolicy: GenAiOtelRedactionPolicyDto;

  @ApiProperty({ enum: GEN_AI_OPERATIONS, isArray: true })
  supportedOperations: GenAiOperation[];

  @ApiProperty({ enum: GEN_AI_SPAN_STATUSES, isArray: true })
  supportedStatuses: GenAiSpanStatus[];

  @ApiProperty({ enum: GEN_AI_SPAN_KINDS, isArray: true })
  supportedSpanKinds: GenAiSpanKind[];
}

export class GenAiTraceSummaryDto {
  @ApiProperty()
  traceId: string;

  @ApiProperty({ enum: GEN_AI_OPERATIONS })
  rootOperation: GenAiOperation;

  @ApiProperty()
  rootSpanName: string;

  @ApiProperty()
  system: string;

  @ApiProperty({ nullable: true, type: String })
  model: string | null;

  @ApiProperty({ nullable: true, type: String })
  sessionId: string | null;

  @ApiProperty({ nullable: true, type: String })
  employeeId: string | null;

  @ApiProperty({ enum: GEN_AI_SPAN_STATUSES })
  status: GenAiSpanStatus;

  @ApiProperty()
  totalDurationMs: number;

  @ApiProperty()
  spanCount: number;

  @ApiProperty()
  totalTokensIn: number;

  @ApiProperty()
  totalTokensOut: number;

  @ApiProperty()
  cacheReadTokens: number;

  @ApiProperty()
  cacheCreationTokens: number;

  @ApiProperty()
  totalCostMicroUsd: number;

  @ApiProperty()
  errorCount: number;

  @ApiProperty()
  startedAt: string;

  @ApiProperty()
  endedAt: string;
}

export class GenAiTraceListResponseDto {
  @ApiProperty({ type: [GenAiTraceSummaryDto] })
  items: GenAiTraceSummaryDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  ringSize: number;

  @ApiProperty()
  ringCapacity: number;

  @ApiProperty()
  truncated: boolean;
}

export class GenAiWaterfallSpanDto {
  @ApiProperty()
  spanId: string;

  @ApiProperty({ nullable: true, type: String })
  parentSpanId: string | null;

  @ApiProperty()
  traceId: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: GEN_AI_OPERATIONS })
  operation: GenAiOperation;

  @ApiProperty({ enum: GEN_AI_SPAN_KINDS })
  kind: GenAiSpanKind;

  @ApiProperty({ enum: GEN_AI_SPAN_STATUSES })
  status: GenAiSpanStatus;

  @ApiProperty()
  system: string;

  @ApiProperty({ nullable: true, type: String })
  requestModel: string | null;

  @ApiProperty({ nullable: true, type: String })
  responseModel: string | null;

  @ApiProperty({ nullable: true, type: String })
  sessionId: string | null;

  @ApiProperty({ nullable: true, type: String })
  employeeId: string | null;

  @ApiProperty({ nullable: true, type: String })
  toolName: string | null;

  @ApiProperty({ nullable: true, type: String })
  errorMessage: string | null;

  @ApiProperty()
  startTimeMs: number;

  @ApiProperty()
  endTimeMs: number;

  @ApiProperty()
  startedAt: string;

  @ApiProperty()
  endedAt: string;

  @ApiProperty()
  offsetMs: number;

  @ApiProperty()
  durationMs: number;

  @ApiProperty()
  depth: number;

  @ApiProperty()
  selfMs: number;

  @ApiProperty()
  criticalPath: boolean;

  @ApiProperty()
  tokensIn: number;

  @ApiProperty()
  tokensOut: number;

  @ApiProperty()
  cacheReadTokens: number;

  @ApiProperty()
  cacheCreationTokens: number;

  @ApiProperty()
  costMicroUsd: number;

  @ApiProperty({ type: Object })
  attributes: GenAiSpanAttributes;
}

export class GenAiWaterfallNodeDto extends GenAiWaterfallSpanDto {
  @ApiProperty({ type: () => [GenAiWaterfallNodeDto] })
  children: GenAiWaterfallNodeDto[];
}

export class GenAiTraceWaterfallResponseDto {
  @ApiProperty()
  traceId: string;

  @ApiProperty({ enum: GEN_AI_OPERATIONS })
  rootOperation: GenAiOperation;

  @ApiProperty()
  rootSpanName: string;

  @ApiProperty()
  system: string;

  @ApiProperty({ nullable: true, type: String })
  model: string | null;

  @ApiProperty({ nullable: true, type: String })
  sessionId: string | null;

  @ApiProperty({ nullable: true, type: String })
  employeeId: string | null;

  @ApiProperty({ enum: GEN_AI_SPAN_STATUSES })
  status: GenAiSpanStatus;

  @ApiProperty()
  startedAt: string;

  @ApiProperty()
  endedAt: string;

  @ApiProperty()
  totalDurationMs: number;

  @ApiProperty()
  spanCount: number;

  @ApiProperty()
  maxDepth: number;

  @ApiProperty({ type: [String] })
  criticalPathSpanIds: string[];

  @ApiProperty()
  criticalPathDurationMs: number;

  @ApiProperty()
  totalTokensIn: number;

  @ApiProperty()
  totalTokensOut: number;

  @ApiProperty()
  cacheReadTokens: number;

  @ApiProperty()
  cacheCreationTokens: number;

  @ApiProperty()
  totalCostMicroUsd: number;

  @ApiProperty()
  errorCount: number;

  @ApiProperty({ type: [GenAiWaterfallNodeDto] })
  roots: GenAiWaterfallNodeDto[];

  @ApiProperty({ type: [GenAiWaterfallSpanDto] })
  spans: GenAiWaterfallSpanDto[];
}

export class ExportOtlpJsonResponseDto {
  @ApiProperty({ example: "otlp/json" })
  format: "otlp/json";

  @ApiProperty({ example: "1.29.0" })
  specVersion: string;

  @ApiProperty()
  exportedAt: string;

  @ApiProperty()
  traceCount: number;

  @ApiProperty()
  spanCount: number;

  @ApiProperty()
  synthesizedSample: boolean;

  @ApiProperty({
    description: "规范化 OTLP/JSON 负载的确定性 SHA-256 摘要（64 位小写 hex）",
  })
  payloadSha256: string;

  @ApiProperty({ type: Object })
  payload: OtlpTracePayload;
}

export class RecordSampleTraceResponseDto {
  @ApiProperty()
  traceId: string;

  @ApiProperty()
  spanCount: number;

  @ApiProperty()
  recordedAt: string;

  @ApiProperty({ type: GenAiTraceSummaryDto })
  summary: GenAiTraceSummaryDto;

  @ApiProperty({ type: GenAiTraceWaterfallResponseDto })
  waterfall: GenAiTraceWaterfallResponseDto;
}
