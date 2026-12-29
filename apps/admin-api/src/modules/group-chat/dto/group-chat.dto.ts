import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  CHAT_GROUP_MESSAGE_MODES,
  CHAT_GROUP_SENDER_TYPES,
  type ChatGroupMessageMode,
  type ChatGroupSenderType,
} from "../entities/chat-group-message.entity";
import {
  CHAT_GROUP_LISTEN_MODES,
  CHAT_GROUP_MEMBER_TYPES,
  CHAT_GROUP_NOTIFICATION_LEVELS,
  type ChatGroupListenMode,
  type ChatGroupMemberType,
  type ChatGroupNotificationLevel,
} from "../entities/chat-group-member.entity";
import {
  CHAT_GROUP_STATUSES,
  type ChatGroupStatus,
} from "../entities/chat-group.entity";

export const MAX_CHAT_GROUP_NAME_LENGTH = 120;
export const MAX_CHAT_GROUP_DESCRIPTION_LENGTH = 2000;
export const MAX_CHAT_GROUP_MEMBERS = 50;
export const MAX_CHAT_GROUP_MESSAGE_CONTENT_LENGTH = 8000;
export const MAX_CHAT_GROUP_MEMBER_KEY_LENGTH = 120;
export const MAX_CHAT_GROUP_MESSAGE_KEYS = 50;
export const MAX_CHAT_GROUP_LIST_LIMIT = 200;
export const DEFAULT_CHAT_GROUP_MESSAGE_LIMIT = 50;

/** memberKey 形状：user:<数字id> | employee:<uuid>。 */
export const CHAT_GROUP_MEMBER_KEY_PATTERN =
  /^(user:[1-9][0-9]{0,18}|employee:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;

function emptyStringToUndefined({ value }: { value: unknown }): unknown {
  if (typeof value === "string" && value.trim() === "") return undefined;
  return value;
}

function toOptionalNumber({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = Number(value.trim());
    return Number.isNaN(parsed) ? value : parsed;
  }
  return value;
}

function toTrimmedString({ value }: { value: unknown }): unknown {
  if (value === null || value === undefined) return value;
  return typeof value === "string" ? value.trim() : value;
}

// ─── Input DTOs ──────────────────────────────────────────────────────────────

export class CreateChatGroupDto {
  @ApiProperty({ maxLength: MAX_CHAT_GROUP_NAME_LENGTH, description: "群名称" })
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_CHAT_GROUP_NAME_LENGTH)
  name: string;

  @ApiPropertyOptional({
    maxLength: MAX_CHAT_GROUP_DESCRIPTION_LENGTH,
    description: "群说明",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_CHAT_GROUP_DESCRIPTION_LENGTH)
  description?: string;

  @ApiPropertyOptional({
    type: [Number],
    maxItems: MAX_CHAT_GROUP_MEMBERS,
    description: "初始人类成员 userId 列表（创建者自动入群）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_CHAT_GROUP_MEMBERS)
  @IsInt({ each: true })
  memberUserIds?: number[];

  @ApiPropertyOptional({
    type: [String],
    maxItems: MAX_CHAT_GROUP_MEMBERS,
    description: "初始数字员工 UUID 列表",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_CHAT_GROUP_MEMBERS)
  @IsUuidShape({ each: true })
  memberEmployeeIds?: string[];

  @ApiPropertyOptional({
    format: "uuid",
    description: "可选：归属项目 id",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;
}

export class UpdateChatGroupDto {
  @ApiPropertyOptional({
    maxLength: MAX_CHAT_GROUP_NAME_LENGTH,
    description: "群名称",
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_CHAT_GROUP_NAME_LENGTH)
  name?: string;

  @ApiPropertyOptional({
    maxLength: MAX_CHAT_GROUP_DESCRIPTION_LENGTH,
    description: "群说明",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_CHAT_GROUP_DESCRIPTION_LENGTH)
  description?: string;
}

export class AddChatGroupMemberDto {
  @ApiProperty({ enum: CHAT_GROUP_MEMBER_TYPES, description: "成员类型" })
  @IsIn(CHAT_GROUP_MEMBER_TYPES)
  memberType: ChatGroupMemberType;

  @ApiProperty({
    description: "成员引用：human 为 userId（数字），employee 为员工 UUID",
  })
  @Transform(toTrimmedString)
  @IsString()
  @MaxLength(80)
  memberRef: string;

  @ApiPropertyOptional({ maxLength: 64, description: "可选角色标签" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  roleLabel?: string;

  @ApiPropertyOptional({ enum: CHAT_GROUP_LISTEN_MODES })
  @IsOptional()
  @IsIn(CHAT_GROUP_LISTEN_MODES)
  listenMode?: ChatGroupListenMode;

  @ApiPropertyOptional({ enum: CHAT_GROUP_NOTIFICATION_LEVELS })
  @IsOptional()
  @IsIn(CHAT_GROUP_NOTIFICATION_LEVELS)
  notificationLevel?: ChatGroupNotificationLevel;
}

export class UpdateChatGroupMemberDto {
  @ApiPropertyOptional({ enum: CHAT_GROUP_LISTEN_MODES })
  @IsOptional()
  @IsIn(CHAT_GROUP_LISTEN_MODES)
  listenMode?: ChatGroupListenMode;

  @ApiPropertyOptional({ enum: CHAT_GROUP_NOTIFICATION_LEVELS })
  @IsOptional()
  @IsIn(CHAT_GROUP_NOTIFICATION_LEVELS)
  notificationLevel?: ChatGroupNotificationLevel;

  @ApiPropertyOptional({ description: "是否启用（false = 停用/退群）" })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class ListChatGroupMessagesQueryDto {
  @ApiPropertyOptional({ description: "只取 seq 大于该值的消息" })
  @IsOptional()
  @Transform(toOptionalNumber)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  afterSeq?: number;

  @ApiPropertyOptional({ description: "只取 seq 小于该值的消息" })
  @IsOptional()
  @Transform(toOptionalNumber)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  beforeSeq?: number;

  @ApiPropertyOptional({
    default: DEFAULT_CHAT_GROUP_MESSAGE_LIMIT,
    maximum: MAX_CHAT_GROUP_LIST_LIMIT,
  })
  @IsOptional()
  @Transform(toOptionalNumber)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_CHAT_GROUP_LIST_LIMIT)
  limit?: number;

  @ApiPropertyOptional({ maxLength: 200, description: "按正文模糊搜索" })
  @IsOptional()
  @Transform(emptyStringToUndefined)
  @IsString()
  @MaxLength(200)
  q?: string;
}

export class PostChatGroupMessageDto {
  @ApiProperty({
    maxLength: MAX_CHAT_GROUP_MESSAGE_CONTENT_LENGTH,
    description: "消息正文",
  })
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_CHAT_GROUP_MESSAGE_CONTENT_LENGTH)
  content: string;

  @ApiPropertyOptional({
    format: "uuid",
    maxLength: 64,
    description:
      "客户端幂等键：超时重试/双击复用同一值，服务端只落一行、只唤醒一次",
  })
  @IsOptional()
  @IsUuidShape()
  @MaxLength(64)
  clientMessageId?: string;

  @ApiPropertyOptional({
    type: [String],
    maxItems: MAX_CHAT_GROUP_MESSAGE_KEYS,
    description: "显式 @ 的成员 memberKey 列表",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_CHAT_GROUP_MESSAGE_KEYS)
  @IsString({ each: true })
  @MaxLength(MAX_CHAT_GROUP_MEMBER_KEY_LENGTH, { each: true })
  mentionedMemberKeys?: string[];

  @ApiPropertyOptional({ description: "@all 全体成员" })
  @IsOptional()
  @IsBoolean()
  mentionAll?: boolean;

  @ApiPropertyOptional({
    type: [String],
    maxItems: MAX_CHAT_GROUP_MESSAGE_KEYS,
    description: "私语收件人 memberKey 列表（仅这些人可见/可唤醒）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_CHAT_GROUP_MESSAGE_KEYS)
  @IsString({ each: true })
  @MaxLength(MAX_CHAT_GROUP_MEMBER_KEY_LENGTH, { each: true })
  whisperToMemberKeys?: string[];

  @ApiPropertyOptional({
    type: [String],
    maxItems: MAX_CHAT_GROUP_MESSAGE_KEYS,
    description: "信封收件人 memberKey 列表（[] = 仅告知不唤醒）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_CHAT_GROUP_MESSAGE_KEYS)
  @IsString({ each: true })
  @MaxLength(MAX_CHAT_GROUP_MEMBER_KEY_LENGTH, { each: true })
  toMemberKeys?: string[];

  @ApiPropertyOptional({ format: "uuid", description: "回复目标消息 id" })
  @IsOptional()
  @IsUuidShape()
  replyToMessageId?: string;

  @ApiPropertyOptional({
    description: "重要消息（通知档位 important 的成员会醒）",
  })
  @IsOptional()
  @IsBoolean()
  important?: boolean;

  @ApiPropertyOptional({
    enum: CHAT_GROUP_MESSAGE_MODES,
    default: "request",
    description: "notice = 系统告知（不唤醒任何成员、不产生待办）",
  })
  @IsOptional()
  @IsIn(CHAT_GROUP_MESSAGE_MODES)
  mode?: ChatGroupMessageMode;
}

export class PreviewChatGroupRecipientsDto {
  @ApiPropertyOptional({
    type: [String],
    maxItems: MAX_CHAT_GROUP_MESSAGE_KEYS,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_CHAT_GROUP_MESSAGE_KEYS)
  @IsString({ each: true })
  @MaxLength(MAX_CHAT_GROUP_MEMBER_KEY_LENGTH, { each: true })
  mentionedMemberKeys?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  mentionAll?: boolean;

  @ApiPropertyOptional({
    type: [String],
    maxItems: MAX_CHAT_GROUP_MESSAGE_KEYS,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_CHAT_GROUP_MESSAGE_KEYS)
  @IsString({ each: true })
  @MaxLength(MAX_CHAT_GROUP_MEMBER_KEY_LENGTH, { each: true })
  whisperToMemberKeys?: string[];

  @ApiPropertyOptional({
    type: [String],
    maxItems: MAX_CHAT_GROUP_MESSAGE_KEYS,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_CHAT_GROUP_MESSAGE_KEYS)
  @IsString({ each: true })
  @MaxLength(MAX_CHAT_GROUP_MEMBER_KEY_LENGTH, { each: true })
  toMemberKeys?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  important?: boolean;

  @ApiPropertyOptional({ maxLength: MAX_CHAT_GROUP_MESSAGE_CONTENT_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_CHAT_GROUP_MESSAGE_CONTENT_LENGTH)
  content?: string;

  @ApiPropertyOptional({ format: "uuid", description: "回复目标消息 id" })
  @IsOptional()
  @IsUuidShape()
  replyToMessageId?: string;
}

export class AckChatGroupReadDto {
  @ApiProperty({ minimum: 0, description: "已读到的群消息 seq" })
  @Transform(toOptionalNumber)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  seq: number;
}

export class DelegateChatGroupMessageDto {
  @ApiProperty({
    format: "uuid",
    description: "委派方员工 id（须为群内 active 员工）",
  })
  @IsUuidShape()
  fromEmployeeId: string;

  @ApiProperty({
    format: "uuid",
    description: "接收方员工 id（须为群内 active 员工）",
  })
  @IsUuidShape()
  toEmployeeId: string;

  @ApiPropertyOptional({
    maxLength: 200,
    description: "委派标题（缺省取消息正文前 60 字）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ maxLength: 2000, description: "期望产出" })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  expectedOutcome?: string;
}

// ─── Response DTOs ───────────────────────────────────────────────────────────

export class ChatGroupSummaryDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ nullable: true, type: String })
  description: string | null;

  @ApiProperty({ enum: CHAT_GROUP_STATUSES })
  status: ChatGroupStatus;

  @ApiProperty()
  memberCount: number;

  @ApiProperty()
  unreadCount: number;

  @ApiProperty({ nullable: true, type: String, format: "date-time" })
  lastMessageAt: string | null;

  @ApiProperty({ nullable: true, type: String })
  lastMessagePreview: string | null;

  @ApiProperty({ format: "date-time" })
  createdAt: string;

  @ApiProperty({ format: "date-time" })
  updatedAt: string;
}

export class ChatGroupMemberDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ enum: CHAT_GROUP_MEMBER_TYPES })
  memberType: ChatGroupMemberType;

  @ApiProperty()
  memberKey: string;

  @ApiProperty()
  memberRef: string;

  @ApiProperty()
  displayName: string;

  @ApiProperty({ nullable: true, type: String })
  roleLabel: string | null;

  @ApiProperty({ enum: CHAT_GROUP_LISTEN_MODES })
  listenMode: ChatGroupListenMode;

  @ApiProperty({ enum: CHAT_GROUP_NOTIFICATION_LEVELS })
  notificationLevel: ChatGroupNotificationLevel;

  @ApiProperty()
  active: boolean;

  @ApiProperty()
  lastReadSeq: number;
}

export class ChatGroupDetailDto extends ChatGroupSummaryDto {
  @ApiProperty({ type: [ChatGroupMemberDto] })
  members: ChatGroupMemberDto[];
}

export class ChatGroupListResponseDto {
  @ApiProperty({ type: [ChatGroupSummaryDto] })
  items: ChatGroupSummaryDto[];
}

export class ChatGroupMessageDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty()
  seq: number;

  @ApiProperty({ enum: CHAT_GROUP_SENDER_TYPES })
  senderType: ChatGroupSenderType;

  @ApiProperty()
  senderKey: string;

  @ApiProperty()
  senderLabel: string;

  @ApiProperty()
  content: string;

  @ApiProperty({ enum: CHAT_GROUP_MESSAGE_MODES })
  mode: ChatGroupMessageMode;

  @ApiProperty({ type: [String] })
  mentionedMemberKeys: string[];

  @ApiProperty()
  mentionAll: boolean;

  @ApiProperty({ type: [String], nullable: true })
  whisperToMemberKeys: string[] | null;

  @ApiProperty({ type: [String], nullable: true })
  toMemberKeys: string[] | null;

  @ApiProperty({ nullable: true, type: String, format: "uuid" })
  replyToMessageId: string | null;

  @ApiProperty()
  important: boolean;

  @ApiProperty({ format: "date-time" })
  createdAt: string;
}

export class ChatGroupMessageListDto {
  @ApiProperty({ type: [ChatGroupMessageDto] })
  items: ChatGroupMessageDto[];

  @ApiProperty()
  lastSeq: number;

  @ApiProperty()
  hasMore: boolean;
}

export class ChatGroupRecipientPreviewDto {
  @ApiProperty()
  directed: boolean;

  @ApiProperty()
  everyone: boolean;

  @ApiProperty({ type: [String] })
  recipientIds: string[];

  @ApiProperty({ type: [String] })
  activeIds: string[];

  @ApiProperty()
  blockedCount: number;

  @ApiProperty()
  incomplete: boolean;

  @ApiProperty({ type: [String] })
  unknownMemberKeys: string[];
}

export class ChatGroupReadCursorDto {
  @ApiProperty({ format: "uuid" })
  groupId: string;

  @ApiProperty()
  lastReadSeq: number;

  @ApiProperty()
  unreadCount: number;
}

export class PostChatGroupMessageResponseDto {
  @ApiProperty({ type: ChatGroupMessageDto })
  message: ChatGroupMessageDto;

  @ApiProperty({ type: [ChatGroupMessageDto] })
  replies: ChatGroupMessageDto[];

  @ApiProperty({ type: [String] })
  wakeMemberKeys: string[];

  @ApiProperty({
    description:
      "幂等重放标记：同一 clientMessageId 的第二次及以后请求为 true（不产生新行/新唤醒）",
  })
  duplicated: boolean;

  @ApiPropertyOptional({
    description:
      "幂等回读标记（R82-X3）：true 表示本次响应来自 DB 回读，replies 无法确认是否完整（空数组不等于「没有回帖」）；缺省表示 replies 为当次真实结果",
  })
  repliesOmitted?: boolean;
}

export class DelegateChatGroupMessageResponseDto {
  @ApiProperty({ format: "uuid" })
  delegationId: string;

  @ApiProperty({ enum: ["pending"] })
  status: "pending";
}
