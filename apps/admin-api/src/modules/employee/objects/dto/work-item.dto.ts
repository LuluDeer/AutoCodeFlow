import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import { BUSINESS_OBJECT_TYPES } from "./business-object.dto";
import type { BusinessObjectType } from "../entities/business-object.entity";
import type {
  WorkItem,
  WorkItemSource,
  WorkItemState,
} from "../entities/work-item.entity";
import { slaExpired, toStrictInt } from "../object-params.util";

/** 冻结的 `work_item.source` 值域（迁移 233 的 CHECK 同值）。 */
export const WORK_ITEM_SOURCES = [
  "human",
  "trigger",
  "parent",
  "peer",
] as const satisfies readonly WorkItemSource[];

/** 冻结的 `work_item.state` 值域（迁移 233 的 CHECK 同值）。 */
export const WORK_ITEM_STATES = [
  "created",
  "assigned",
  "running",
  "blocked",
  "escalated",
  "done",
  "failed",
  "cancelled",
] as const satisfies readonly WorkItemState[];

/**
 * POST /api/employee-work-items。
 *
 * `businessObjectId` 缺省时必须给 `objectType + externalRef`（服务层按该键
 * 取或建对象）；两者都缺 → 400 `VALIDATION_FAILED`。
 */
export class CreateWorkItemDto {
  @ApiProperty({ format: "uuid" })
  @IsUuidShape()
  employeeId: string;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  @IsOptional()
  @IsUuidShape()
  cloneId?: string | null;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  @IsOptional()
  @IsUuidShape()
  businessObjectId?: string | null;

  @ApiPropertyOptional({
    enum: BUSINESS_OBJECT_TYPES,
    description: "businessObjectId 缺省时按 objectType/externalRef 取或建对象",
  })
  @IsOptional()
  @IsIn(BUSINESS_OBJECT_TYPES)
  objectType?: BusinessObjectType;

  @ApiPropertyOptional({
    maxLength: 128,
    description: "businessObjectId 缺省时与 objectType 一起定位对象",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  externalRef?: string;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  @IsOptional()
  @IsUuidShape()
  parentWorkItemId?: string | null;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  @IsOptional()
  @IsUuidShape()
  employeeVersionId?: string | null;

  @ApiPropertyOptional({ maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  policyVersion?: string | null;

  @ApiPropertyOptional({ enum: WORK_ITEM_SOURCES, default: "human" })
  @IsOptional()
  @IsIn(WORK_ITEM_SOURCES)
  source?: WorkItemSource;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    description: "验收标准（JSON object）",
  })
  @IsOptional()
  @IsObject()
  acceptanceCriteria?: Record<string, unknown>;

  @ApiPropertyOptional({ type: Number, default: 0 })
  @IsOptional()
  @Transform(toStrictInt)
  @IsInt()
  @Min(-2147483648)
  @Max(2147483647)
  priority?: number;

  @ApiPropertyOptional({
    maxLength: 255,
    description:
      "幂等键：同员工同 dedupeKey 已有行时返回已有行（HTTP 200，deduped=true）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  dedupeKey?: string | null;

  @ApiPropertyOptional({ type: String, format: "date-time", nullable: true })
  @IsOptional()
  @IsISO8601()
  dueAt?: string | null;

  @ApiPropertyOptional({ type: String, format: "date-time", nullable: true })
  @IsOptional()
  @IsISO8601()
  slaAt?: string | null;
}

/**
 * POST /api/employee-work-items/:id/transition。
 *
 * `reason` 是操作说明（审计/调用方日志语义）。§2 冻结的 work_item DDL 没有
 * reason 列，P2 不落库；保留字段是为了让调用契约在 P3 增列时不破坏。
 */
export class TransitionWorkItemDto {
  @ApiProperty({ enum: WORK_ITEM_STATES })
  @IsIn(WORK_ITEM_STATES)
  to: WorkItemState;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    description: "blocked/escalated 必填；允许过去时间（响应带 slaExpired）",
  })
  @IsOptional()
  @IsISO8601()
  slaAt?: string | null;

  @ApiPropertyOptional({ maxLength: 4000 })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  reason?: string;
}

/** POST /api/employee-work-items/:id/budget-reservation 请求体。 */
export class SetWorkItemBudgetReservationDto {
  @ApiProperty({
    type: String,
    format: "uuid",
    nullable: true,
    description:
      "null = 清空预算预留；非 null 必须是该工作项的 work_item 层 budget_allocation id",
  })
  @ValidateIf(
    (_dto: SetWorkItemBudgetReservationDto) => _dto.allocationId !== null,
  )
  @IsUuidShape()
  allocationId: string | null;
}

/** GET /api/employee-work-items 查询参数。 */
export class WorkItemListQueryDto {
  @ApiPropertyOptional({ format: "uuid" })
  @IsOptional()
  @IsUuidShape()
  employeeId?: string;

  @ApiPropertyOptional({ format: "uuid" })
  @IsOptional()
  @IsUuidShape()
  cloneId?: string;

  @ApiPropertyOptional({ enum: WORK_ITEM_STATES })
  @IsOptional()
  @IsIn(WORK_ITEM_STATES)
  state?: WorkItemState;

  @ApiPropertyOptional({ format: "uuid" })
  @IsOptional()
  @IsUuidShape()
  businessObjectId?: string;

  @ApiPropertyOptional({ default: 1, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number = 20;
}

/**
 * 名称 enrichment（P1.5 工作项读模型）：三个字段都是只读展示字段，
 * 由服务层按 work_item 上的 id 批量回填；关联行缺失时保持 null，不伪造名称。
 */
export interface WorkItemNameEnrichments {
  businessObjectName?: string | null;
  employeeName?: string | null;
  cloneOwnerName?: string | null;
}

/** 工作项响应行（列表 / 详情 / 迁移共用）。 */
export class WorkItemResponseDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiPropertyOptional({ format: "uuid", nullable: true, type: String })
  cloneId: string | null;

  @ApiProperty({ format: "uuid" })
  businessObjectId: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "业务对象名称（business_object.name；关联缺失 → null）",
  })
  businessObjectName: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "员工名称（employee.name；关联缺失 → null）",
  })
  employeeName: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description:
      "分身属主用户名（employee_clone.owner_user_id → users.username；关联缺失 → null）",
  })
  cloneOwnerName: string | null;

  @ApiPropertyOptional({ format: "uuid", nullable: true, type: String })
  parentWorkItemId: string | null;

  @ApiPropertyOptional({ format: "uuid", nullable: true, type: String })
  employeeVersionId: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: "uuid" })
  budgetReservationId: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  policyVersion: string | null;

  @ApiProperty({ enum: WORK_ITEM_SOURCES })
  source: WorkItemSource;

  @ApiProperty({ enum: WORK_ITEM_STATES })
  state: WorkItemState;

  @ApiProperty({ type: "object", additionalProperties: true })
  acceptanceCriteria: Record<string, unknown>;

  @ApiProperty()
  priority: number;

  @ApiPropertyOptional({ nullable: true, type: String })
  dedupeKey: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  dueAt: Date | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  slaAt: Date | null;

  @ApiProperty({
    description: "SLA 是否已过期（仅 blocked/escalated 有意义）",
  })
  slaExpired: boolean;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt: Date;
}

/** 创建响应：`deduped=true` 表示命中同员工同 dedupeKey 的既有行（HTTP 200）。 */
export class CreateWorkItemResponseDto extends WorkItemResponseDto {
  @ApiProperty({
    description: "true = 未新建，返回的是 dedupeKey 命中的既有行",
  })
  deduped: boolean;
}

/** 列表信封：与工位/裁决等既有读面同款四键。 */
export class WorkItemListDto {
  @ApiProperty({ type: [WorkItemResponseDto] })
  data: WorkItemResponseDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

/**
 * 实体 → 响应 DTO；SLA 过期由服务端时钟判定，不信任客户端。
 * enrichments 放最后且有默认值：旧调用点（含单测）签名不变，未回填时三字段为 null。
 */
export function toWorkItemDto(
  entity: WorkItem,
  enrichments: WorkItemNameEnrichments = {},
): WorkItemResponseDto {
  return {
    id: entity.id,
    employeeId: entity.employeeId,
    cloneId: entity.cloneId ?? null,
    businessObjectId: entity.businessObjectId,
    businessObjectName: enrichments.businessObjectName ?? null,
    employeeName: enrichments.employeeName ?? null,
    cloneOwnerName: enrichments.cloneOwnerName ?? null,
    parentWorkItemId: entity.parentWorkItemId ?? null,
    employeeVersionId: entity.employeeVersionId ?? null,
    budgetReservationId: entity.budgetReservationId ?? null,
    policyVersion: entity.policyVersion ?? null,
    source: entity.source,
    state: entity.state,
    acceptanceCriteria: entity.acceptanceCriteria ?? {},
    priority: entity.priority,
    dedupeKey: entity.dedupeKey ?? null,
    dueAt: entity.dueAt ?? null,
    slaAt: entity.slaAt ?? null,
    slaExpired: slaExpired(entity.slaAt),
    createdAt: entity.createdAt,
    updatedAt: entity.updatedAt,
  };
}
