import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";

import {
  EPHEMERAL_DEFAULT_TTL_MINUTES,
  EPHEMERAL_EMPLOYEE_ID_MAX_LENGTH,
  EPHEMERAL_MAX_TTL_MINUTES,
  EPHEMERAL_MESSAGE_MAX_LENGTH,
  EPHEMERAL_MESSAGE_MIN_LENGTH,
  EPHEMERAL_MIN_TTL_MINUTES,
  EPHEMERAL_MODEL_REF_MAX_LENGTH,
  EPHEMERAL_TITLE_MAX_LENGTH,
  type EphemeralTurnRole,
} from "../ephemeral-session.types";

/**
 * 创建临时无痕（Incognito / Ephemeral）会话请求体。
 */
export class CreateEphemeralSessionDto {
  @ApiPropertyOptional({
    description: "可选会话标题（默认「临时无痕会话」，仅存内存，不落库）",
    maxLength: EPHEMERAL_TITLE_MAX_LENGTH,
    example: "生产排障临时草稿",
  })
  @Transform(({ value }: { value: unknown }) => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  })
  @IsOptional()
  @IsString()
  @MaxLength(EPHEMERAL_TITLE_MAX_LENGTH)
  title?: string;

  @ApiPropertyOptional({
    description:
      "可选关联数字员工 UUID（仅用于会话上下文与转正时的 kind 归类）",
    format: "uuid",
    maxLength: EPHEMERAL_EMPLOYEE_ID_MAX_LENGTH,
    example: "11111111-1111-4111-8111-111111111111",
  })
  @Transform(({ value }: { value: unknown }) => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  })
  @IsOptional()
  @IsUuidShape()
  @MaxLength(EPHEMERAL_EMPLOYEE_ID_MAX_LENGTH)
  employeeId?: string;

  @ApiPropertyOptional({
    description:
      "可选模型路由引用（providerId、providerId/model 或 providerId/model#variant）",
    maxLength: EPHEMERAL_MODEL_REF_MAX_LENGTH,
    example: "openai/gpt-4o-mini",
  })
  @Transform(({ value }: { value: unknown }) => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  })
  @IsOptional()
  @IsString()
  @MaxLength(EPHEMERAL_MODEL_REF_MAX_LENGTH)
  modelRef?: string;

  @ApiPropertyOptional({
    description: `空闲过期时间（分钟，${EPHEMERAL_MIN_TTL_MINUTES}..${EPHEMERAL_MAX_TTL_MINUTES}，默认 ${EPHEMERAL_DEFAULT_TTL_MINUTES}；硬上限 2 小时）`,
    minimum: EPHEMERAL_MIN_TTL_MINUTES,
    maximum: EPHEMERAL_MAX_TTL_MINUTES,
    default: EPHEMERAL_DEFAULT_TTL_MINUTES,
    example: 30,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(EPHEMERAL_MIN_TTL_MINUTES)
  @Max(EPHEMERAL_MAX_TTL_MINUTES)
  ttlMinutes?: number;
}

/**
 * 创建临时无痕会话响应体。
 */
export class CreateEphemeralSessionResponseDto {
  @ApiProperty({
    description: "不透明无痕会话令牌（eph_<32 hex>）",
    example: "eph_0123456789abcdef0123456789abcdef",
  })
  token: string;

  @ApiProperty({
    description: "无痕会话标题",
    example: "临时无痕会话",
  })
  title: string;

  @ApiProperty({
    description: "当前预计过期时间（ISO-8601）",
    example: "2026-12-26T22:08:55.000Z",
  })
  expiresAt: string;

  @ApiProperty({
    description: "空闲滑动 TTL（分钟）",
    example: 30,
  })
  ttlMinutes: number;

  @ApiProperty({
    description: "当前轮次消息数（创建时固定为 0）",
    example: 0,
  })
  turnCount: number;

  @ApiProperty({
    description: "零持久化标记（恒为 true）",
    example: true,
  })
  zeroPersistence: true;

  @ApiProperty({
    description: "记忆提取禁用标记（恒为 true）",
    example: true,
  })
  memoryExtractionDisabled: true;
}

/**
 * 单条无痕会话消息视图。
 */
export class EphemeralTurnDto {
  @ApiProperty({ description: "消息序号（从 1 递增）", example: 1 })
  seq: number;

  @ApiProperty({
    description: "消息角色",
    enum: ["user", "assistant"],
    example: "user",
  })
  role: EphemeralTurnRole;

  @ApiProperty({
    description: "消息内容（仅驻留内存，除非显式转正）",
    example: "帮我分析这段 SQL 为什么走了全表扫描",
  })
  content: string;

  @ApiProperty({
    description: "创建时间（ISO-8601）",
    example: "2026-12-26T21:40:00.000Z",
  })
  createdAt: string;
}

/**
 * 无痕会话内存快照响应体。
 */
export class EphemeralSessionSnapshotDto {
  @ApiProperty({
    description: "无痕会话令牌",
    example: "eph_0123456789abcdef0123456789abcdef",
  })
  token: string;

  @ApiProperty({ description: "会话标题", example: "临时无痕会话" })
  title: string;

  @ApiProperty({
    description: "当前过期时间（ISO-8601）",
    example: "2026-12-26T22:08:55.000Z",
  })
  expiresAt: string;

  @ApiProperty({
    description: "当前内存中的对话消息列表",
    type: [EphemeralTurnDto],
  })
  turns: EphemeralTurnDto[];

  @ApiProperty({
    description: "零持久化标记（恒为 true）",
    example: true,
  })
  zeroPersistence: true;
}

/**
 * 向无痕会话发送消息请求体。
 */
export class SendEphemeralMessageDto {
  @ApiProperty({
    description: `用户消息正文（${EPHEMERAL_MESSAGE_MIN_LENGTH}..${EPHEMERAL_MESSAGE_MAX_LENGTH} 字符）`,
    minLength: EPHEMERAL_MESSAGE_MIN_LENGTH,
    maxLength: EPHEMERAL_MESSAGE_MAX_LENGTH,
    example: "请用三句话总结一下 Kubernetes Pod CrashLoopBackOff 的常见原因",
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === "string" ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: "content 不能为空" })
  @MinLength(EPHEMERAL_MESSAGE_MIN_LENGTH)
  @MaxLength(EPHEMERAL_MESSAGE_MAX_LENGTH, {
    message: `content 长度不能超过 ${EPHEMERAL_MESSAGE_MAX_LENGTH} 字符`,
  })
  content: string;
}

/**
 * 发送无痕消息响应体。
 */
export class SendEphemeralMessageResponseDto {
  @ApiProperty({
    description: "无痕会话令牌",
    example: "eph_0123456789abcdef0123456789abcdef",
  })
  token: string;

  @ApiProperty({
    description: "已记录在内存中的用户消息",
    type: EphemeralTurnDto,
  })
  userTurn: EphemeralTurnDto;

  @ApiProperty({
    description: "已记录在内存中的助手回复",
    type: EphemeralTurnDto,
  })
  assistantTurn: EphemeralTurnDto;

  @ApiProperty({
    description: "续期后的过期时间（ISO-8601）",
    example: "2026-12-26T22:15:00.000Z",
  })
  expiresAt: string;
}

/**
 * 显式擦除无痕会话响应体。
 */
export class WipeEphemeralSessionResponseDto {
  @ApiProperty({ description: "是否已立即零化并移除", example: true })
  wiped: true;

  @ApiProperty({
    description: "已擦除的无痕会话令牌",
    example: "eph_0123456789abcdef0123456789abcdef",
  })
  token: string;
}

/**
 * 将无痕会话显式转正为持久化 AgentSession 的响应体。
 */
export class PromoteEphemeralSessionResponseDto {
  @ApiProperty({
    description: "新落库的 AgentSession ID（UUID）",
    example: "2c7f3b54-8a1e-4d9a-b7d2-9c83e1f2a4b0",
  })
  sessionId: string;

  @ApiProperty({
    description: "事务写入的 AgentStep 行数",
    example: 4,
  })
  promotedStepCount: number;
}
