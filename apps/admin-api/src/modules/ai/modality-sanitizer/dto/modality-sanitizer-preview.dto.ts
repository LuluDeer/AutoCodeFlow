import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  Validate,
  ValidateNested,
  ValidatorConstraint,
  type ValidationArguments,
  type ValidatorConstraintInterface,
} from "class-validator";
import {
  DEFAULT_KEEP_RECENT_IMAGES,
  MAX_KEEP_RECENT_IMAGES,
  MIN_KEEP_RECENT_IMAGES,
} from "../image-offload.util";
import {
  DEFAULT_MAX_LENGTH_CONTINUATIONS,
  type LengthContinuationSkipReason,
  type LengthRecoveryMode,
} from "../../../agent/runtime/length-recovery.util";

export const PREVIEW_MAX_MESSAGES = 200;
export const PREVIEW_MAX_CONTENT_PARTS = 100;
export const PREVIEW_MAX_TOOL_CALLS = 32;
export const PREVIEW_MESSAGE_ROLES = [
  "system",
  "user",
  "assistant",
  "tool",
] as const;

export type PreviewMessageRole = (typeof PREVIEW_MESSAGE_ROLES)[number];

export class TargetModelCapabilitiesOverrideDto {
  @ApiPropertyOptional({
    description: "显式覆写目标模型是否支持视觉（image_url）输入",
    example: false,
  })
  @IsOptional()
  @IsBoolean()
  visionSupported?: boolean;

  @ApiPropertyOptional({
    description: "显式覆写目标模型是否支持视频（video_url）输入",
    example: false,
  })
  @IsOptional()
  @IsBoolean()
  videoSupported?: boolean;

  @ApiPropertyOptional({
    description: "显式覆写目标模型是否支持工具调用（function calling）",
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  toolCallingSupported?: boolean;

  @ApiPropertyOptional({
    description:
      "显式覆写目标模型是否支持推理/思考参数（reasoning_effort / thinking）",
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  reasoningSupported?: boolean;

  @ApiPropertyOptional({
    description: "显式覆写目标模型支持的推理强度档位白名单",
    type: [String],
    example: ["low", "medium", "high"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(16)
  @IsString({ each: true })
  @MaxLength(32, { each: true })
  effortLevels?: string[];
}

@ValidatorConstraint({ name: "isPreviewMessageContent", async: false })
export class IsPreviewMessageContentConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return (
      typeof value === "string" ||
      (Array.isArray(value) &&
        value.length <= PREVIEW_MAX_CONTENT_PARTS &&
        value.every(
          (item) =>
            item !== null && typeof item === "object" && !Array.isArray(item),
        ))
    );
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} must be a string or an array of at most ${PREVIEW_MAX_CONTENT_PARTS} object parts`;
  }
}

export class PreviewMessageDto {
  @ApiProperty({
    description: "消息角色",
    enum: PREVIEW_MESSAGE_ROLES,
    example: "user",
  })
  @IsString()
  @IsIn(PREVIEW_MESSAGE_ROLES)
  role!: PreviewMessageRole;

  @ApiProperty({
    description:
      "消息内容：纯文本字符串或多模态片段数组（text / image_url / video_url）",
    oneOf: [{ type: "string" }, { type: "array", items: { type: "object" } }],
  })
  @Validate(IsPreviewMessageContentConstraint)
  content!: string | Record<string, unknown>[];

  @ApiPropertyOptional({
    description: "role=tool 时关联的工具调用 ID",
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  tool_call_id?: string;

  @ApiPropertyOptional({
    description: "role=assistant 发起的工具调用数组",
    type: [Object],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PREVIEW_MAX_TOOL_CALLS)
  @IsObject({ each: true })
  tool_calls?: Record<string, unknown>[];
}

export class ImageOffloadPreviewOptionsDto {
  @ApiPropertyOptional({
    description: "是否在能力消毒前执行 Stage-1 历史图片卸载（默认 true）",
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description: "保留最近 N 张视觉附件原样不动（默认 2，范围 0–50）",
    default: DEFAULT_KEEP_RECENT_IMAGES,
    minimum: MIN_KEEP_RECENT_IMAGES,
    maximum: MAX_KEEP_RECENT_IMAGES,
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_KEEP_RECENT_IMAGES)
  @Max(MAX_KEEP_RECENT_IMAGES)
  keepRecentImages?: number;
}

export class LengthRecoveryPreviewInputDto {
  @ApiPropertyOptional({
    description: "模型返回终止原因（例如 length / max_tokens / stop）",
    example: "length",
    nullable: true,
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  finishReason?: string | null;

  @ApiPropertyOptional({
    description: "本轮模型可见输出正文（用于 truncated_text 锚定或空响应判定）",
    nullable: true,
  })
  @IsOptional()
  @IsString()
  replyContent?: string | null;

  @ApiPropertyOptional({
    description: "本轮消耗的输出 token 数（用于识别推理耗尽导致的空可见正文）",
    nullable: true,
    minimum: 0,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  tokensOut?: number | null;

  @ApiPropertyOptional({
    description: "本轮原始工具调用数组（用于检测被 length 截断的不完整 JSON）",
    type: [Object],
    nullable: true,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PREVIEW_MAX_TOOL_CALLS)
  @IsObject({ each: true })
  rawToolCalls?: Record<string, unknown>[] | null;

  @ApiPropertyOptional({
    description: "当前已使用的自动续写次数（默认 0）",
    default: 0,
    minimum: 0,
    maximum: 10,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10)
  continuationsUsed?: number;

  @ApiPropertyOptional({
    description: "允许的最大续写次数（默认 2，引擎硬上限 <= 2）",
    default: DEFAULT_MAX_LENGTH_CONTINUATIONS,
    minimum: 0,
    maximum: 10,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10)
  maxContinuations?: number;

  @ApiPropertyOptional({
    description: "剩余会话 token 预算（不传或 null 表示不限）",
    nullable: true,
  })
  @IsOptional()
  @IsNumber()
  remainingTokenBudget?: number | null;

  @ApiPropertyOptional({
    description: "剩余墙钟超时毫秒数（不传或 null 表示不限）",
    nullable: true,
  })
  @IsOptional()
  @IsNumber()
  remainingWallClockMs?: number | null;

  @ApiPropertyOptional({
    description:
      "可选模拟续写片段，用于干跑验证 stitchContinuedReply(replyContent, sampleContinuationText) 的边界重叠去重效果",
  })
  @IsOptional()
  @IsString()
  sampleContinuationText?: string;
}

export class ModalitySanitizerPreviewRequestDto {
  @ApiPropertyOptional({
    description:
      "目标模型标识（按内置目录 matchBundledModel 解析，如 deepseek-chat、o3-mini、gpt-4o）",
    example: "deepseek-chat",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  targetModel?: string;

  @ApiPropertyOptional({
    description: "可选显式能力覆写（与 targetModel 同时传入时优先覆写目录项）",
    type: TargetModelCapabilitiesOverrideDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => TargetModelCapabilitiesOverrideDto)
  capabilities?: TargetModelCapabilitiesOverrideDto;

  @ApiPropertyOptional({
    description: "待干跑校验的示例多模态消息列表（默认空数组）",
    type: [PreviewMessageDto],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PREVIEW_MAX_MESSAGES)
  @ValidateNested({ each: true })
  @Type(() => PreviewMessageDto)
  messages?: PreviewMessageDto[];

  @ApiPropertyOptional({
    description:
      "待干跑消毒的出站请求参数（如 reasoning_effort、thinking、tools、tool_choice）",
    type: Object,
    example: {
      reasoning_effort: "max",
      thinking: { type: "enabled", budget_tokens: 4096 },
    },
  })
  @IsOptional()
  @IsObject()
  requestParams?: Record<string, unknown>;

  @ApiPropertyOptional({
    description: "Stage-1 历史图片卸载配置（默认启用，保留最近 2 张）",
    type: ImageOffloadPreviewOptionsDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ImageOffloadPreviewOptionsDto)
  imageOffload?: ImageOffloadPreviewOptionsDto;

  @ApiPropertyOptional({
    description: '可选 finishReason:"length" 自动续写与边界拼接干跑输入',
    type: LengthRecoveryPreviewInputDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => LengthRecoveryPreviewInputDto)
  lengthRecovery?: LengthRecoveryPreviewInputDto;
}

// ── Response DTOs ────────────────────────────────────────────────────────────

export class ResolvedModelCapabilitiesDto {
  @ApiProperty({ example: "deepseek-chat" })
  model!: string;

  @ApiProperty({ example: false })
  visionSupported!: boolean;

  @ApiProperty({ example: false })
  videoSupported!: boolean;

  @ApiProperty({ example: true })
  toolCallingSupported!: boolean;

  @ApiProperty({ example: false })
  reasoningSupported!: boolean;

  @ApiProperty({ type: [String], example: [] })
  effortLevels!: string[];

  @ApiProperty({ nullable: true, example: "deepseek" })
  vendor!: string | null;

  @ApiProperty({ nullable: true, example: "deepseek" })
  family!: string | null;
}

export class OffloadedImageRefDto {
  @ApiProperty()
  messageIndex!: number;

  @ApiProperty()
  partIndex!: number;

  @ApiProperty({ example: "a1b2c3d4e5f6" })
  ref!: string;

  @ApiProperty({ example: 765 })
  estimatedTokensSaved!: number;
}

export class ImageOffloadPreviewResultDto {
  @ApiProperty()
  enabled!: boolean;

  @ApiProperty()
  keepRecentImages!: number;

  @ApiProperty()
  offloadedCount!: number;

  @ApiProperty()
  keptCount!: number;

  @ApiProperty()
  estimatedVisionTokensSaved!: number;

  @ApiProperty({ type: [OffloadedImageRefDto] })
  offloadedRefs!: OffloadedImageRefDto[];
}

export class ModalitySanitizerStatsDto {
  @ApiProperty()
  degraded!: boolean;

  @ApiProperty()
  imagesOmitted!: number;

  @ApiProperty()
  videosOmitted!: number;

  @ApiProperty()
  reasoningStripped!: boolean;

  @ApiPropertyOptional({ example: "max" })
  effortClampedFrom?: string;

  @ApiPropertyOptional({ example: "high" })
  effortClampedTo?: string;

  @ApiPropertyOptional()
  toolsStripped?: boolean;

  @ApiProperty({ type: [String] })
  warnings!: string[];
}

export class ModalitySanitizationPreviewResultDto {
  @ApiProperty({ type: [Object] })
  messages!: Record<string, unknown>[];

  @ApiProperty({ type: Object })
  requestParams!: Record<string, unknown>;

  @ApiProperty({ type: ModalitySanitizerStatsDto })
  stats!: ModalitySanitizerStatsDto;
}

export class TruncatedToolCallDiagnosticDto {
  @ApiProperty()
  index!: number;

  @ApiProperty({ nullable: true })
  id!: string | null;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  reason!: string;

  @ApiProperty()
  argumentsChars!: number;
}

export class LengthRecoveryPreviewResultDto {
  @ApiProperty()
  shouldContinue!: boolean;

  @ApiProperty({
    nullable: true,
    enum: ["truncated_text", "empty_reasoning_cutoff", "truncated_tool_call"],
  })
  mode!: LengthRecoveryMode | null;

  @ApiProperty({
    nullable: true,
    enum: [
      "not_length_finish",
      "max_continuations_reached",
      "insufficient_token_budget",
      "insufficient_wall_clock",
      "no_recoverable_truncation",
    ],
  })
  skipReason!: LengthContinuationSkipReason | null;

  @ApiProperty()
  continuationAttempt!: number;

  @ApiProperty()
  maxContinuations!: number;

  @ApiProperty({ nullable: true })
  continuationPrompt!: string | null;

  @ApiProperty({ nullable: true })
  anchoredTail!: string | null;

  @ApiProperty({ type: [TruncatedToolCallDiagnosticDto] })
  truncatedToolCalls!: TruncatedToolCallDiagnosticDto[];

  @ApiProperty()
  shouldStitchReply!: boolean;

  @ApiProperty()
  suppressToolExecution!: boolean;

  @ApiPropertyOptional({
    description:
      "当请求传入 sampleContinuationText 时，经 stitchContinuedReply 去重拼接后的正文预览",
  })
  stitchedReply?: string;
}

export class ModalitySanitizerPreviewResponseDto {
  @ApiProperty({ example: "deepseek-chat" })
  targetModel!: string;

  @ApiProperty()
  catalogMatched!: boolean;

  @ApiProperty({ type: ResolvedModelCapabilitiesDto })
  resolvedCapabilities!: ResolvedModelCapabilitiesDto;

  @ApiProperty({ type: ImageOffloadPreviewResultDto })
  imageOffload!: ImageOffloadPreviewResultDto;

  @ApiProperty({ type: ModalitySanitizationPreviewResultDto })
  sanitization!: ModalitySanitizationPreviewResultDto;

  @ApiProperty({
    type: LengthRecoveryPreviewResultDto,
    nullable: true,
  })
  lengthRecovery!: LengthRecoveryPreviewResultDto | null;
}
