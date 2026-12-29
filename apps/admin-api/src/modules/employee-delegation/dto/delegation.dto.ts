import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  DELEGATION_DISPATCH_STATUSES,
  DELEGATION_STATUSES,
  type DelegationDispatchStatus,
  type DelegationStatus,
} from "../entities/employee-delegation.entity";

/** 列表视角：sent=我发起的，received=交给我有 grant 的员工，all=并集。 */
export type DelegationBox = "sent" | "received" | "all";
export const DELEGATION_BOXES = ["sent", "received", "all"] as const;

/** POST /api/employee-delegations 发起委派。 */
export class CreateDelegationDto {
  @ApiProperty({ format: "uuid", description: "委派方员工 id" })
  @IsUuidShape()
  fromEmployeeId: string;

  @ApiProperty({ format: "uuid", description: "接收方员工 id" })
  @IsUuidShape()
  toEmployeeId: string;

  @ApiProperty({ maxLength: 200, description: "委派标题" })
  @IsString()
  @MaxLength(200)
  title: string;

  @ApiProperty({
    maxLength: 4000,
    description: "交接上下文 / 背景说明（必填）",
  })
  @IsString()
  @MaxLength(4000)
  handoffNote: string;

  @ApiPropertyOptional({ maxLength: 2000, description: "期望产出（可空）" })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  expectedOutcome?: string | null;

  @ApiPropertyOptional({
    format: "date-time",
    description: "期望截止时间（可空）",
  })
  @IsOptional()
  @IsISO8601()
  dueAt?: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    description:
      "父委派单 id（可选）：填了就接在那条委派之后——继承链根、层级 +1，并受链深上限与链内回环判据约束；不填自成一链（链根为自身）",
  })
  @IsOptional()
  @IsUuidShape()
  parentDelegationId?: string | null;
}

/** GET /api/employee-delegations 查询参数。 */
export class ListDelegationQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: DELEGATION_BOXES, default: "all" })
  @IsOptional()
  @IsIn(DELEGATION_BOXES)
  box?: DelegationBox = "all";

  @ApiPropertyOptional({ format: "uuid" })
  @IsOptional()
  @IsUuidShape()
  fromEmployeeId?: string;

  @ApiPropertyOptional({ format: "uuid" })
  @IsOptional()
  @IsUuidShape()
  toEmployeeId?: string;

  @ApiPropertyOptional({ enum: DELEGATION_STATUSES })
  @IsOptional()
  @IsIn(DELEGATION_STATUSES)
  status?: DelegationStatus;

  @ApiPropertyOptional({
    format: "uuid",
    description:
      "按父委派单 id 过滤：只返回该父单直接派生的子委派（X-6 fan-in 读面）",
  })
  @IsOptional()
  @IsUuidShape()
  parentDelegationId?: string;
}

/**
 * 裁决请求体：reject 用 `reason`（必填）；complete 用 `note`（完成说明，可空）。
 * 单 DTO 承载两类写动作，服务层按动作分别校验必填。
 */
export class DelegationDecisionDto {
  @ApiPropertyOptional({
    maxLength: 2000,
    description: "拒绝原因（reject 必填）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string;

  @ApiPropertyOptional({
    maxLength: 2000,
    description: "完成说明（complete 可空）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}

/** 事件时间线条目。 */
export class DelegationEventDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ enum: ["propose", "accept", "reject", "complete", "cancel"] })
  action: string;

  @ApiPropertyOptional({ nullable: true })
  actorUserId: number | null;

  @ApiPropertyOptional({ nullable: true, description: "迁移前状态" })
  fromStatus: string | null;

  @ApiPropertyOptional({ nullable: true, description: "迁移后状态" })
  toStatus: string | null;

  @ApiPropertyOptional({ nullable: true })
  note: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;
}

/**
 * 委派子单 / 列表汇总（X-6 只读聚合，不引入新表）。
 *
 * - `total`：纳入汇总的条目总数；
 * - `statusCounts`：五态计数，无条目的状态键为 0；
 * - `lastCompletedAt`：`completed` 条目的 `decidedAt` 最大值；无完成条目为 null。
 */
export class DelegationSummaryDto {
  @ApiProperty({ description: "条目总数" })
  total: number;

  @ApiProperty({
    description: "各状态计数（五态全量键，无条目为 0）",
    type: "object",
    additionalProperties: { type: "number" },
  })
  statusCounts: Record<DelegationStatus, number>;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    description:
      "最近一次完成时间（completed 条目 decidedAt 最大值；无则 null）",
  })
  lastCompletedAt: Date | null;
}

/** 委派单行（列表 / 详情共用）。 */
export class DelegationResponseDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  fromEmployeeId: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "委派方员工名称（关联缺失 → null）",
  })
  fromEmployeeName: string | null;

  @ApiProperty({ format: "uuid" })
  toEmployeeId: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "接收方员工名称（关联缺失 → null）",
  })
  toEmployeeName: string | null;

  @ApiProperty({ description: "发起人 users.id" })
  fromUserId: number;

  @ApiPropertyOptional({
    nullable: true,
    description: "发起人用户名（关联缺失 → null）",
  })
  fromUsername: string | null;

  @ApiProperty() title: string;

  @ApiProperty() handoffNote: string;

  @ApiPropertyOptional({ nullable: true })
  expectedOutcome: string | null;

  @ApiProperty({ enum: DELEGATION_STATUSES })
  status: DelegationStatus;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  workItemId: string | null;

  @ApiPropertyOptional({
    enum: DELEGATION_DISPATCH_STATUSES,
    description: "显式派发链路状态（W3-4）",
  })
  dispatchStatus: DelegationDispatchStatus;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "编排运行 id",
  })
  orchestrationRunId: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "编排根节点实例 id",
  })
  nodeRunId: string | null;

  @ApiPropertyOptional({ type: String, format: "date-time", nullable: true })
  dispatchedAt: Date | null;

  @ApiPropertyOptional({ nullable: true, description: "最近派发失败脱敏摘要" })
  dispatchLastError: string | null;

  @ApiPropertyOptional({ nullable: true })
  decidedByUserId: number | null;

  @ApiPropertyOptional({ type: String, format: "date-time", nullable: true })
  decidedAt: Date | null;

  @ApiPropertyOptional({ nullable: true })
  rejectReason: string | null;

  @ApiPropertyOptional({ nullable: true })
  returnReason: string | null;

  @ApiPropertyOptional({ type: String, format: "date-time", nullable: true })
  dueAt: Date | null;

  /** 链根委派单 id（链根行等于自身 id）。 */
  @ApiPropertyOptional({ format: "uuid", nullable: true })
  rootId: string | null;

  /** 链内层级（含链根为 1）。 */
  @ApiProperty({ description: "链内层级，含链根从 1 起" })
  depth: number;

  /** 父委派单 id；链根为 null。 */
  @ApiPropertyOptional({ format: "uuid", nullable: true })
  parentDelegationId: string | null;

  /** 来源圆桌所属项目 id（W59；普通委派 / 未绑定项目为 null）。 */
  @ApiPropertyOptional({ format: "uuid", nullable: true })
  roundtableProjectId: string | null;

  /** 来源圆桌房间 id（W59；普通委派为 null）。 */
  @ApiPropertyOptional({ format: "uuid", nullable: true })
  roundtableRoomId: string | null;

  /** 行动项来源发言 id（W59；可空）。 */
  @ApiPropertyOptional({ format: "uuid", nullable: true })
  roundtableTurnId: string | null;

  /** Decision Minutes 内的行动项 id（W59；可空）。 */
  @ApiPropertyOptional({ nullable: true })
  roundtableActionItemId: string | null;

  /**
   * 该委派直接派生的子单汇总（X-6）；无子单时为 null。
   * 仅列表读面返回，详情 DTO 不挂载。
   */
  @ApiPropertyOptional({ type: DelegationSummaryDto, nullable: true })
  childSummary: DelegationSummaryDto | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt: Date;
}

/** GET /api/employee-delegations 分页信封。 */
export class DelegationListDto {
  @ApiProperty({ type: [DelegationResponseDto] })
  data: DelegationResponseDto[];

  @ApiProperty() total: number;
  @ApiProperty() page: number;
  @ApiProperty() pageSize: number;

  /** 顶层汇总：覆盖当前过滤 + 可见性范围内的全量条目（不随分页截断）。 */
  @ApiProperty({ type: DelegationSummaryDto })
  summary: DelegationSummaryDto;
}

/** GET /api/employee-delegations/:id 详情：委派单 + 最近 50 条事件。 */
export class DelegationDetailDto extends DelegationResponseDto {
  @ApiProperty({ type: [DelegationEventDto] })
  events: DelegationEventDto[];
}
