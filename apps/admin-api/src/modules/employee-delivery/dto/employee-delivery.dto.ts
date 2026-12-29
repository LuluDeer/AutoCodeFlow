import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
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
  EMPLOYEE_DELIVERY_NOTICE_STATUSES,
  EMPLOYEE_DELIVERY_SOURCE_KINDS,
  EMPLOYEE_DELIVERY_STATUSES,
  type EmployeeDeliveryNoticeStatus,
  type EmployeeDeliverySourceKind,
  type EmployeeDeliveryStatus,
} from "../entities/employee-delivery-reply.entity";

export const MAX_DELIVERY_SOURCE_REF_LENGTH = 120;
export const MAX_DELIVERY_SOURCE_MEMBER_KEY_LENGTH = 120;
export const MAX_DELIVERY_SUMMARY_LENGTH = 4000;
export const MAX_DELIVERY_DELIVERABLE_IDS = 50;
export const MAX_DELIVERY_DELIVERABLE_ID_LENGTH = 200;
export const DEFAULT_DELIVERY_REPLY_LIMIT = 20;
export const MAX_DELIVERY_REPLY_LIMIT = 50;

function toOptionalNumber({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = Number(value.trim());
    return Number.isNaN(parsed) ? value : parsed;
  }
  return value;
}

function emptyStringToUndefined({ value }: { value: unknown }): unknown {
  if (typeof value === "string" && value.trim() === "") return undefined;
  return value;
}

function toTrimmedString({ value }: { value: unknown }): unknown {
  if (value === null || value === undefined) return value;
  return typeof value === "string" ? value.trim() : value;
}

/** POST /api/employee-deliveries — 人工回推一次交付到来源会话。 */
export class CreateEmployeeDeliveryReplyDto {
  @ApiProperty({ format: "uuid", description: "已完成的委派单 id" })
  @IsUuidShape()
  delegationId: string;

  @ApiProperty({
    enum: EMPLOYEE_DELIVERY_SOURCE_KINDS,
    description: "来源会话类型：chat_group 群聊 / employee_session 员工会话",
  })
  @IsIn([...EMPLOYEE_DELIVERY_SOURCE_KINDS])
  sourceKind: EmployeeDeliverySourceKind;

  @ApiProperty({
    maxLength: MAX_DELIVERY_SOURCE_REF_LENGTH,
    description: "来源会话 id（群 id / 会话 id）",
  })
  @Transform(toTrimmedString)
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_DELIVERY_SOURCE_REF_LENGTH)
  sourceRef: string;

  @ApiPropertyOptional({
    maxLength: MAX_DELIVERY_SOURCE_MEMBER_KEY_LENGTH,
    description: "发起人 memberKey（user:<id> | employee:<uuid>，回推 @ 用）",
  })
  @IsOptional()
  @Transform(toTrimmedString)
  @IsString()
  @MaxLength(MAX_DELIVERY_SOURCE_MEMBER_KEY_LENGTH)
  sourceMemberKey?: string;

  @ApiPropertyOptional({
    maxLength: MAX_DELIVERY_SUMMARY_LENGTH,
    description: "交付摘要（可空）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_DELIVERY_SUMMARY_LENGTH)
  summary?: string;

  @ApiPropertyOptional({
    type: [String],
    maxItems: MAX_DELIVERY_DELIVERABLE_IDS,
    description:
      "交付物 id / 路径列表（可空，缺省取委派单上的 deliverableIds）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_DELIVERY_DELIVERABLE_IDS)
  @IsString({ each: true })
  @MaxLength(MAX_DELIVERY_DELIVERABLE_ID_LENGTH, { each: true })
  deliverableIds?: string[];
}

/** GET /api/employee-deliveries 查询参数。 */
export class ListEmployeeDeliveryRepliesQueryDto {
  @ApiPropertyOptional({ format: "uuid", description: "按委派单过滤" })
  @IsOptional()
  @IsUuidShape()
  delegationId?: string;

  @ApiPropertyOptional({
    enum: EMPLOYEE_DELIVERY_SOURCE_KINDS,
    description: "按来源类型过滤",
  })
  @IsOptional()
  @IsIn([...EMPLOYEE_DELIVERY_SOURCE_KINDS])
  sourceKind?: EmployeeDeliverySourceKind;

  @ApiPropertyOptional({
    maxLength: MAX_DELIVERY_SOURCE_REF_LENGTH,
    description: "按来源会话 id 过滤",
  })
  @IsOptional()
  @Transform(emptyStringToUndefined)
  @IsString()
  @MaxLength(MAX_DELIVERY_SOURCE_REF_LENGTH)
  sourceRef?: string;

  @ApiPropertyOptional({
    default: DEFAULT_DELIVERY_REPLY_LIMIT,
    maximum: MAX_DELIVERY_REPLY_LIMIT,
    description: "返回条数上限（≤50）",
  })
  @IsOptional()
  @Transform(toOptionalNumber)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_DELIVERY_REPLY_LIMIT)
  limit?: number;
}

/** 交付回推记录读面。 */
export class EmployeeDeliveryReplyDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  delegationId: string;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  workItemId: string | null;

  @ApiProperty({ enum: EMPLOYEE_DELIVERY_SOURCE_KINDS })
  sourceKind: EmployeeDeliverySourceKind;

  @ApiProperty()
  sourceRef: string;

  @ApiPropertyOptional({ nullable: true })
  sourceMemberKey: string | null;

  @ApiPropertyOptional({ nullable: true })
  requestedByUserId: number | null;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  replyMessageId: string | null;

  @ApiProperty({ enum: EMPLOYEE_DELIVERY_STATUSES })
  deliveryStatus: EmployeeDeliveryStatus;

  @ApiProperty({
    enum: EMPLOYEE_DELIVERY_NOTICE_STATUSES,
    description:
      "群回执状态：pending = 未尝试/未知；sent = 已写入来源会话；failed = 尝试失败，可重放",
  })
  noticeStatus: EmployeeDeliveryNoticeStatus;

  @ApiPropertyOptional({
    nullable: true,
    description: "最近一次回执失败原因（成功/未尝试为 null）",
  })
  noticeError: string | null;

  @ApiPropertyOptional({
    format: "date-time",
    nullable: true,
    description: "最近一次回执尝试时间（未尝试为 null）",
  })
  noticeAttemptedAt: string | null;

  @ApiProperty()
  title: string;

  @ApiPropertyOptional({ nullable: true })
  summary: string | null;

  @ApiProperty({ type: [String] })
  deliverableIds: string[];

  @ApiProperty({ format: "date-time" })
  createdAt: string;

  @ApiProperty({ format: "date-time" })
  updatedAt: string;
}

export class CreateEmployeeDeliveryReplyResponseDto {
  @ApiProperty({ type: EmployeeDeliveryReplyDto })
  reply: EmployeeDeliveryReplyDto;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  messageId: string | null;

  @ApiProperty({ description: "true = 同一委派同一来源已回推过，本次未重复写" })
  duplicated: boolean;
}

export class EmployeeDeliveryReplyListDto {
  @ApiProperty({ type: [EmployeeDeliveryReplyDto] })
  items: EmployeeDeliveryReplyDto[];
}

/** POST /api/employee-deliveries/:id/notice/replay 的响应（与回推同形）。 */
export class ReplayEmployeeDeliveryNoticeResponseDto {
  @ApiProperty({ type: EmployeeDeliveryReplyDto })
  reply: EmployeeDeliveryReplyDto;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  messageId: string | null;

  @ApiProperty({
    description:
      "true = 回执已处于 sent 或并发重放已抢先完成，本次未再发群消息",
  })
  duplicated: boolean;
}
