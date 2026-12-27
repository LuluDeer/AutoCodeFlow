// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 918 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  IM_WARROOM_CARD_DECISIONS,
  IM_WARROOM_SUBMITTABLE_DECISIONS,
  type ImWarRoomCardAction,
  type ImWarRoomCardDecision,
  type ImWarRoomSubmittableDecision,
} from "../entities/im-warroom-card-action.entity";
import {
  DEFAULT_DEBOUNCE_WINDOW_MS,
  DEFAULT_MAX_BATCH_MESSAGES,
  IM_WARROOM_PLATFORMS,
  MAX_BATCH_MESSAGES_CAP,
  MAX_DEBOUNCE_WINDOW_MS,
  MIN_DEBOUNCE_WINDOW_MS,
  MIN_MAX_BATCH_MESSAGES,
  type ImWarRoomChannelBinding,
  type ImWarRoomPlatform,
} from "../entities/im-warroom-channel-binding.entity";
import {
  IM_WARROOM_RISK_LEVELS,
  type ImWarRoomCardFormat,
  type ImWarRoomFlushReason,
  type ImWarRoomRiskLevel,
} from "../im-warroom.util";

export const MAX_CHANNEL_ID_LENGTH = 160;
export const MAX_CHANNEL_NAME_LENGTH = 160;
export const MAX_THREAD_KEY_LENGTH = 160;
export const MAX_ACTOR_IM_USER_ID_LENGTH = 160;
export const MAX_BOT_HANDLE_LENGTH = 64;
export const MAX_SIMULATE_MESSAGES = 100;
export const MAX_SIMULATE_MESSAGE_TEXT_LENGTH = 8000;
export const MAX_CARD_TITLE_LENGTH = 200;
export const MAX_CARD_SUMMARY_LENGTH = 2000;
export const DEFAULT_CARD_TTL_SECONDS = 900;
export const MIN_CARD_TTL_SECONDS = 30;
export const MAX_CARD_TTL_SECONDS = 86_400;
export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;

export type ImWarRoomVerifyFailureReason =
  | "invalid_input"
  | "not_found"
  | "signature_mismatch"
  | "expired"
  | "replayed"
  | "binding_forbidden";

function transformOptionalBoolean({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return value;
}

function toIsoString(value: Date | string | null | undefined): string {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? new Date(0).toISOString()
      : value.toISOString();
  }
  if (typeof value === "string" && value.length > 0) return value;
  return new Date(0).toISOString();
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === "string" && value.length > 0) return value;
  return null;
}

// ─── Query & Mutation DTOs ───────────────────────────────────────────────────

export class ListImWarRoomBindingsQueryDto {
  @ApiPropertyOptional({
    enum: IM_WARROOM_PLATFORMS,
    description: "按 IM 平台过滤",
  })
  @IsOptional()
  @IsIn(IM_WARROOM_PLATFORMS)
  platform?: ImWarRoomPlatform;

  @ApiPropertyOptional({
    format: "uuid",
    description: "按项目 UUID 过滤（支持默认项目 UUID）",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "按关联事故作战室 UUID 过滤",
  })
  @IsOptional()
  @IsUuidShape()
  warRoomId?: string;

  @ApiPropertyOptional({ description: "按启停状态过滤（true | false）" })
  @IsOptional()
  @Transform(transformOptionalBoolean)
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    maxLength: MAX_CHANNEL_NAME_LENGTH,
    description: "按频道名称或频道 ID 模糊搜索",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_CHANNEL_NAME_LENGTH)
  search?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: MAX_LIST_LIMIT,
    default: DEFAULT_LIST_LIMIT,
    description: "返回条数上限（1..200）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_LIST_LIMIT)
  limit?: number;
}

export class CreateImWarRoomBindingDto {
  @ApiProperty({
    enum: IM_WARROOM_PLATFORMS,
    description: "IM 平台标识",
  })
  @IsIn(IM_WARROOM_PLATFORMS)
  platform: ImWarRoomPlatform;

  @ApiProperty({
    maxLength: MAX_CHANNEL_ID_LENGTH,
    description: "IM 平台群聊/频道 ID",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_CHANNEL_ID_LENGTH)
  channelId: string;

  @ApiProperty({
    maxLength: MAX_CHANNEL_NAME_LENGTH,
    description: "频道展示名称（自动脱敏）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_CHANNEL_NAME_LENGTH)
  channelName: string;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "可选所属项目 UUID（支持默认项目 UUID）",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "可选目标数字员工 UUID",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUuidShape()
  targetEmployeeId?: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "可选关联事故作战室 UUID",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUuidShape()
  warRoomId?: string | null;

  @ApiPropertyOptional({
    default: false,
    description: "是否启用该通道缓冲绑定（缺省 false）",
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    minimum: MIN_DEBOUNCE_WINDOW_MS,
    maximum: MAX_DEBOUNCE_WINDOW_MS,
    default: DEFAULT_DEBOUNCE_WINDOW_MS,
    description: "防抖汇聚窗口毫秒数（0..60000，默认 4000）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_DEBOUNCE_WINDOW_MS)
  @Max(MAX_DEBOUNCE_WINDOW_MS)
  debounceWindowMs?: number;

  @ApiPropertyOptional({
    minimum: MIN_MAX_BATCH_MESSAGES,
    maximum: MAX_BATCH_MESSAGES_CAP,
    default: DEFAULT_MAX_BATCH_MESSAGES,
    description: "单批次最大消息条数（1..100，默认 12）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_MAX_BATCH_MESSAGES)
  @Max(MAX_BATCH_MESSAGES_CAP)
  maxBatchMessages?: number;

  @ApiPropertyOptional({
    default: true,
    description: "是否要求群聊显式 @提及 机器人（默认 true）",
  })
  @IsOptional()
  @IsBoolean()
  requireMention?: boolean;

  @ApiPropertyOptional({
    default: false,
    description: "是否允许该通道下发交互式审批卡片（默认 false）",
  })
  @IsOptional()
  @IsBoolean()
  allowInteractiveApprovals?: boolean;
}

export class UpdateImWarRoomBindingDto {
  @ApiPropertyOptional({
    enum: IM_WARROOM_PLATFORMS,
    description: "IM 平台标识",
  })
  @IsOptional()
  @IsIn(IM_WARROOM_PLATFORMS)
  platform?: ImWarRoomPlatform;

  @ApiPropertyOptional({
    maxLength: MAX_CHANNEL_ID_LENGTH,
    description: "IM 平台群聊/频道 ID",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_CHANNEL_ID_LENGTH)
  channelId?: string;

  @ApiPropertyOptional({
    maxLength: MAX_CHANNEL_NAME_LENGTH,
    description: "频道展示名称（自动脱敏）",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_CHANNEL_NAME_LENGTH)
  channelName?: string;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "所属项目 UUID（传 null 清空）",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "目标数字员工 UUID（传 null 清空）",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUuidShape()
  targetEmployeeId?: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "关联事故作战室 UUID（传 null 清空）",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUuidShape()
  warRoomId?: string | null;

  @ApiPropertyOptional({ description: "是否启用" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    minimum: MIN_DEBOUNCE_WINDOW_MS,
    maximum: MAX_DEBOUNCE_WINDOW_MS,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_DEBOUNCE_WINDOW_MS)
  @Max(MAX_DEBOUNCE_WINDOW_MS)
  debounceWindowMs?: number;

  @ApiPropertyOptional({
    minimum: MIN_MAX_BATCH_MESSAGES,
    maximum: MAX_BATCH_MESSAGES_CAP,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_MAX_BATCH_MESSAGES)
  @Max(MAX_BATCH_MESSAGES_CAP)
  maxBatchMessages?: number;

  @ApiPropertyOptional({ description: "是否要求群聊 @提及 机器人" })
  @IsOptional()
  @IsBoolean()
  requireMention?: boolean;

  @ApiPropertyOptional({ description: "是否允许交互式审批卡片" })
  @IsOptional()
  @IsBoolean()
  allowInteractiveApprovals?: boolean;
}

export class SimulateImWarRoomBufferMessageDto {
  @ApiPropertyOptional({ maxLength: 128, description: "可选消息 ID" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  id?: string;

  @ApiProperty({
    maxLength: MAX_ACTOR_IM_USER_ID_LENGTH,
    description: "发送者 IM ID",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_ACTOR_IM_USER_ID_LENGTH)
  senderId: string;

  @ApiPropertyOptional({
    maxLength: MAX_ACTOR_IM_USER_ID_LENGTH,
    description: "发送者显示名",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_ACTOR_IM_USER_ID_LENGTH)
  senderName?: string;

  @ApiPropertyOptional({
    maxLength: MAX_CHANNEL_ID_LENGTH,
    description: "可选频道 ID（缺省回落绑定频道 ID）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_CHANNEL_ID_LENGTH)
  channelId?: string;

  @ApiPropertyOptional({
    maxLength: MAX_THREAD_KEY_LENGTH,
    nullable: true,
    description: "可选线程键（用于按线程关联突发消息）",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(MAX_THREAD_KEY_LENGTH)
  threadKey?: string | null;

  @ApiProperty({
    maxLength: MAX_SIMULATE_MESSAGE_TEXT_LENGTH,
    description: "入站消息文本（模拟阶段将自动脱敏与中和围栏逃逸）",
  })
  @IsString()
  @MaxLength(MAX_SIMULATE_MESSAGE_TEXT_LENGTH)
  text: string;

  @ApiProperty({ minimum: 0, description: "消息时间戳（毫秒）" })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  timestampMs: number;

  @ApiPropertyOptional({ description: "显式标记是否已 @提及 机器人" })
  @IsOptional()
  @IsBoolean()
  mentionsBot?: boolean;
}

export class SimulateImWarRoomBufferDto {
  @ApiProperty({
    type: [SimulateImWarRoomBufferMessageDto],
    description: "待模拟汇聚与围栏封装的突发消息列表（1..100 条）",
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SIMULATE_MESSAGES)
  @ValidateNested({ each: true })
  @Type(() => SimulateImWarRoomBufferMessageDto)
  messages: SimulateImWarRoomBufferMessageDto[];

  @ApiPropertyOptional({
    maxLength: MAX_BOT_HANDLE_LENGTH,
    nullable: true,
    description: "机器人句柄（如 @autoflow），用于检测文本 @提及",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(MAX_BOT_HANDLE_LENGTH)
  botHandle?: string | null;

  @ApiPropertyOptional({
    minimum: MIN_DEBOUNCE_WINDOW_MS,
    maximum: MAX_DEBOUNCE_WINDOW_MS,
    description: "可选防抖窗口覆盖值（毫秒）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_DEBOUNCE_WINDOW_MS)
  @Max(MAX_DEBOUNCE_WINDOW_MS)
  debounceWindowMs?: number;

  @ApiPropertyOptional({
    minimum: MIN_MAX_BATCH_MESSAGES,
    maximum: MAX_BATCH_MESSAGES_CAP,
    description: "可选单批消息数上限覆盖值",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_MAX_BATCH_MESSAGES)
  @Max(MAX_BATCH_MESSAGES_CAP)
  maxBatchMessages?: number;

  @ApiPropertyOptional({ description: "可选是否强制 @提及 覆盖值" })
  @IsOptional()
  @IsBoolean()
  requireMention?: boolean;
}

export class PreviewImWarRoomCardDto {
  @ApiPropertyOptional({
    enum: IM_WARROOM_PLATFORMS,
    description: "目标平台（省略时需提供 bindingId 继承）",
  })
  @IsOptional()
  @IsIn(IM_WARROOM_PLATFORMS)
  platform?: ImWarRoomPlatform;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "可选来源通道绑定 UUID（自动继承 platform/channelId）",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUuidShape()
  bindingId?: string | null;

  @ApiPropertyOptional({
    maxLength: MAX_CHANNEL_ID_LENGTH,
    description: "可选频道 ID（默认继承 binding.channelId 或 preview-channel）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_CHANNEL_ID_LENGTH)
  channelId?: string;

  @ApiPropertyOptional({
    maxLength: MAX_THREAD_KEY_LENGTH,
    nullable: true,
    description: "可选线程键",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(MAX_THREAD_KEY_LENGTH)
  threadKey?: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "可选关联审批单 UUID",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUuidShape()
  approvalId?: string | null;

  @ApiProperty({
    maxLength: MAX_CARD_TITLE_LENGTH,
    description: "审批卡片标题（自动经 sanitizeSecrets 脱敏）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_CARD_TITLE_LENGTH)
  title: string;

  @ApiProperty({
    maxLength: MAX_CARD_SUMMARY_LENGTH,
    description: "审批卡片摘要（自动经 sanitizeSecrets 脱敏）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_CARD_SUMMARY_LENGTH)
  summary: string;

  @ApiPropertyOptional({
    enum: IM_WARROOM_RISK_LEVELS,
    default: "medium",
    description: "风险等级（low | medium | high | critical）",
  })
  @IsOptional()
  @IsIn(IM_WARROOM_RISK_LEVELS)
  riskLevel?: ImWarRoomRiskLevel;

  @ApiPropertyOptional({
    minimum: MIN_CARD_TTL_SECONDS,
    maximum: MAX_CARD_TTL_SECONDS,
    default: DEFAULT_CARD_TTL_SECONDS,
    description: "卡片签名有效期（秒，30..86400，默认 900）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_CARD_TTL_SECONDS)
  @Max(MAX_CARD_TTL_SECONDS)
  ttlSeconds?: number;
}

export class ListImWarRoomCardActionsQueryDto {
  @ApiPropertyOptional({
    enum: IM_WARROOM_PLATFORMS,
    description: "按 IM 平台过滤",
  })
  @IsOptional()
  @IsIn(IM_WARROOM_PLATFORMS)
  platform?: ImWarRoomPlatform;

  @ApiPropertyOptional({
    enum: IM_WARROOM_CARD_DECISIONS,
    description: "按裁决状态过滤（pending | approved | rejected | expired）",
  })
  @IsOptional()
  @IsIn(IM_WARROOM_CARD_DECISIONS)
  decision?: ImWarRoomCardDecision;

  @ApiPropertyOptional({
    format: "uuid",
    description: "按通道绑定 UUID 过滤",
  })
  @IsOptional()
  @IsUuidShape()
  bindingId?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "按审批单 UUID 过滤",
  })
  @IsOptional()
  @IsUuidShape()
  approvalId?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: MAX_LIST_LIMIT,
    default: DEFAULT_LIST_LIMIT,
    description: "返回条数上限（1..200）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_LIST_LIMIT)
  limit?: number;
}

export class VerifyImWarRoomCardDecisionDto {
  @ApiProperty({
    enum: IM_WARROOM_SUBMITTABLE_DECISIONS,
    description: "裁决动作（approved | rejected）",
  })
  @IsIn(IM_WARROOM_SUBMITTABLE_DECISIONS)
  decision: ImWarRoomSubmittableDecision;

  @ApiProperty({
    maxLength: 256,
    description:
      "卡片签发的 HMAC-SHA256 签名（64 位十六进制，可带 sha256= 前缀）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  hmacSignature: string;

  @ApiPropertyOptional({
    maxLength: MAX_ACTOR_IM_USER_ID_LENGTH,
    nullable: true,
    description: "外部 IM 操作人标识（可选）",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(MAX_ACTOR_IM_USER_ID_LENGTH)
  actorImUserId?: string | null;

  @ApiPropertyOptional({
    enum: IM_WARROOM_PLATFORMS,
    description: "可选平台元数据（用于校验来自零写入预览签发的 nonce）",
  })
  @IsOptional()
  @IsIn(IM_WARROOM_PLATFORMS)
  platform?: ImWarRoomPlatform;

  @ApiPropertyOptional({
    maxLength: MAX_CHANNEL_ID_LENGTH,
    description: "可选频道 ID 元数据（用于校验预览签发的 nonce）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_CHANNEL_ID_LENGTH)
  channelId?: string;

  @ApiPropertyOptional({
    maxLength: MAX_THREAD_KEY_LENGTH,
    nullable: true,
    description: "可选线程键元数据",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(MAX_THREAD_KEY_LENGTH)
  threadKey?: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "可选审批单 UUID 元数据",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUuidShape()
  approvalId?: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "可选通道绑定 UUID 元数据",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUuidShape()
  bindingId?: string | null;

  @ApiPropertyOptional({
    description: "可选过期时间 ISO-8601（用于校验预览签发的 nonce）",
  })
  @IsOptional()
  @IsISO8601()
  expiresAt?: string;

  @ApiPropertyOptional({
    description: "可选 64 位十六进制卡片载荷摘要",
  })
  @IsOptional()
  @IsString()
  @Matches(/^[0-9a-f]{64}$/i, {
    message: "payloadSha256 must be a 64-character hex string",
  })
  payloadSha256?: string;
}

// ─── Response DTOs ───────────────────────────────────────────────────────────

export class ImWarRoomBindingViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ enum: IM_WARROOM_PLATFORMS })
  platform: ImWarRoomPlatform;

  @ApiProperty()
  channelId: string;

  @ApiProperty()
  channelName: string;

  @ApiProperty({ format: "uuid", nullable: true })
  projectId: string | null;

  @ApiProperty({ format: "uuid", nullable: true })
  targetEmployeeId: string | null;

  @ApiProperty({ format: "uuid", nullable: true })
  warRoomId: string | null;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty()
  debounceWindowMs: number;

  @ApiProperty()
  maxBatchMessages: number;

  @ApiProperty()
  requireMention: boolean;

  @ApiProperty()
  allowInteractiveApprovals: boolean;

  @ApiProperty({ type: Number, nullable: true })
  createdBy: number | null;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}

export class ImWarRoomBindingListResponseDto {
  @ApiProperty({ type: [ImWarRoomBindingViewDto] })
  items: ImWarRoomBindingViewDto[];

  @ApiProperty()
  total: number;
}

export class DeleteImWarRoomBindingResponseDto {
  @ApiProperty({ example: true })
  deleted: true;

  @ApiProperty({ format: "uuid" })
  id: string;
}

export class CorrelatedImMessageItemDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  senderId: string;

  @ApiProperty()
  senderName: string;

  @ApiProperty()
  channelId: string;

  @ApiProperty({ type: String, nullable: true })
  threadKey: string | null;

  @ApiProperty()
  timestampMs: number;

  @ApiProperty()
  mentionedBot: boolean;

  @ApiProperty()
  scrubbedText: string;

  @ApiProperty()
  secretsRedacted: boolean;

  @ApiProperty()
  fenceEscapesNeutralized: number;
}

export class CorrelatedImBatchDto {
  @ApiProperty()
  correlationKey: string;

  @ApiProperty()
  channelId: string;

  @ApiProperty({ type: String, nullable: true })
  threadKey: string | null;

  @ApiProperty()
  messageCount: number;

  @ApiProperty({ type: [String] })
  senderIds: string[];

  @ApiProperty()
  firstTimestampMs: number;

  @ApiProperty()
  lastTimestampMs: number;

  @ApiProperty()
  windowSpanMs: number;

  @ApiProperty()
  mentionedBot: boolean;

  @ApiProperty({ enum: ["debounce_elapsed", "max_batch_reached"] })
  flushReason: ImWarRoomFlushReason;

  @ApiProperty()
  secretsRedactedCount: number;

  @ApiProperty()
  fenceEscapesNeutralized: number;

  @ApiProperty()
  fencedTranscript: string;

  @ApiProperty({ type: [CorrelatedImMessageItemDto] })
  messages: CorrelatedImMessageItemDto[];
}

export class SimulateImWarRoomBufferConfigDto {
  @ApiProperty()
  debounceWindowMs: number;

  @ApiProperty()
  maxBatchMessages: number;

  @ApiProperty()
  requireMention: boolean;

  @ApiProperty({ type: String, nullable: true })
  botHandle: string | null;
}

export class SimulateImWarRoomBufferResponseDto {
  @ApiProperty({ format: "uuid" })
  bindingId: string;

  @ApiProperty({ enum: IM_WARROOM_PLATFORMS })
  platform: ImWarRoomPlatform;

  @ApiProperty()
  channelId: string;

  @ApiProperty()
  channelName: string;

  @ApiProperty()
  totalInputMessages: number;

  @ApiProperty()
  keptMessageCount: number;

  @ApiProperty()
  droppedUnmentionedCount: number;

  @ApiProperty()
  secretsRedactedCount: number;

  @ApiProperty()
  fenceEscapesNeutralized: number;

  @ApiProperty({ type: SimulateImWarRoomBufferConfigDto })
  config: SimulateImWarRoomBufferConfigDto;

  @ApiProperty({ type: [CorrelatedImBatchDto] })
  batches: CorrelatedImBatchDto[];
}

export class PreviewImWarRoomCardResponseDto {
  @ApiProperty({ enum: IM_WARROOM_PLATFORMS })
  platform: ImWarRoomPlatform;

  @ApiProperty({
    enum: [
      "slack_block_kit",
      "lark_interactive_card",
      "feishu_interactive_card",
      "dingtalk_action_card",
      "wecom_template_card",
      "generic_approval_card",
    ],
  })
  format: ImWarRoomCardFormat;

  @ApiProperty({ format: "uuid", nullable: true })
  bindingId: string | null;

  @ApiProperty()
  channelId: string;

  @ApiProperty({ type: String, nullable: true })
  threadKey: string | null;

  @ApiProperty({ format: "uuid", nullable: true })
  approvalId: string | null;

  @ApiProperty()
  title: string;

  @ApiProperty()
  summary: string;

  @ApiProperty({ enum: IM_WARROOM_RISK_LEVELS })
  riskLevel: ImWarRoomRiskLevel;

  @ApiProperty()
  actionNonce: string;

  @ApiProperty()
  hmacSignature: string;

  @ApiProperty()
  expiresAt: string;

  @ApiProperty()
  secretsRedacted: boolean;

  @ApiProperty()
  payloadSha256: string;

  @ApiProperty({ type: Object })
  cardPayload: Record<string, unknown>;
}

export class ImWarRoomCardActionViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid", nullable: true })
  bindingId: string | null;

  @ApiProperty({ format: "uuid", nullable: true })
  approvalId: string | null;

  @ApiProperty({ enum: IM_WARROOM_PLATFORMS })
  platform: ImWarRoomPlatform;

  @ApiProperty()
  channelId: string;

  @ApiProperty({ type: String, nullable: true })
  threadKey: string | null;

  @ApiProperty()
  actionNonce: string;

  @ApiProperty({ enum: IM_WARROOM_CARD_DECISIONS })
  decision: ImWarRoomCardDecision;

  @ApiProperty({ type: String, nullable: true })
  actorImUserId: string | null;

  @ApiProperty({ type: Number, nullable: true })
  actorUserId: number | null;

  @ApiProperty()
  payloadSha256: string;

  @ApiProperty()
  expiresAt: string;

  @ApiProperty({ type: String, nullable: true })
  decidedAt: string | null;

  @ApiProperty()
  createdAt: string;
}

export class ImWarRoomCardActionListResponseDto {
  @ApiProperty({ type: [ImWarRoomCardActionViewDto] })
  items: ImWarRoomCardActionViewDto[];

  @ApiProperty()
  total: number;
}

export class VerifyImWarRoomCardDecisionResponseDto {
  @ApiProperty()
  verified: boolean;

  @ApiProperty()
  replayed: boolean;

  @ApiProperty()
  expired: boolean;

  @ApiProperty({
    type: String,
    nullable: true,
    enum: [
      "invalid_input",
      "not_found",
      "signature_mismatch",
      "expired",
      "replayed",
      "binding_forbidden",
    ],
  })
  reason: ImWarRoomVerifyFailureReason | null;

  @ApiProperty()
  actionNonce: string;

  @ApiProperty({ enum: IM_WARROOM_CARD_DECISIONS })
  decision: ImWarRoomCardDecision;

  @ApiProperty()
  verifiedAt: string;

  @ApiProperty({ type: ImWarRoomCardActionViewDto, nullable: true })
  cardAction: ImWarRoomCardActionViewDto | null;
}

// ─── View Mappers ────────────────────────────────────────────────────────────

export function toImWarRoomBindingView(
  entity: ImWarRoomChannelBinding,
): ImWarRoomBindingViewDto {
  return {
    id: entity.id,
    platform: entity.platform,
    channelId: entity.channelId,
    channelName: entity.channelName,
    projectId: entity.projectId ?? null,
    targetEmployeeId: entity.targetEmployeeId ?? null,
    warRoomId: entity.warRoomId ?? null,
    enabled: Boolean(entity.enabled),
    debounceWindowMs: Number(entity.debounceWindowMs),
    maxBatchMessages: Number(entity.maxBatchMessages),
    requireMention: Boolean(entity.requireMention),
    allowInteractiveApprovals: Boolean(entity.allowInteractiveApprovals),
    createdBy:
      typeof entity.createdBy === "number" && Number.isInteger(entity.createdBy)
        ? entity.createdBy
        : null,
    createdAt: toIsoString(entity.createdAt),
    updatedAt: toIsoString(entity.updatedAt),
  };
}

export function toImWarRoomCardActionView(
  entity: ImWarRoomCardAction,
): ImWarRoomCardActionViewDto {
  return {
    id: entity.id,
    bindingId: entity.bindingId ?? null,
    approvalId: entity.approvalId ?? null,
    platform: entity.platform,
    channelId: entity.channelId,
    threadKey: entity.threadKey ?? null,
    actionNonce: entity.actionNonce,
    decision: entity.decision,
    actorImUserId: entity.actorImUserId ?? null,
    actorUserId:
      typeof entity.actorUserId === "number" &&
      Number.isInteger(entity.actorUserId)
        ? entity.actorUserId
        : null,
    payloadSha256: entity.payloadSha256,
    expiresAt: toIsoString(entity.expiresAt),
    decidedAt: toIsoOrNull(entity.decidedAt),
    createdAt: toIsoString(entity.createdAt),
  };
}
