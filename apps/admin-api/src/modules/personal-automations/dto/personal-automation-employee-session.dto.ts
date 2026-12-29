import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, MaxLength, MinLength } from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX } from "../personal-automations.constants";
import {
  PERSONAL_AUTOMATION_SCHEDULE_RUN_STATUSES,
  type PersonalAutomationScheduleRunStatus,
} from "../entities/personal-automation-schedule.entity";

/**
 * Wave 59：员工会话定时回流 DTO。
 *
 * 调用者始终以 `sessionId` 声明「我所在的会话」；服务层先校验会话存在且归当前
 * 用户可写，再强制 `automation.employeeSessionId === caller.sessionId`，越权与
 * 不存在同形 404。
 */

/** `POST /api/personal-automation-schedules/session` 请求体。 */
export class CreateEmployeeSessionScheduleDto {
  @IsUuidShape()
  @ApiProperty({ format: "uuid", description: "调用者所在员工会话 ID" })
  sessionId: string;

  @IsString()
  @MinLength(1)
  @MaxLength(PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX)
  @ApiProperty({
    maxLength: PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX,
    description: "到期回流到原会话的 prompt（trim 后 1..4000 字）",
  })
  prompt: string;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @ApiProperty({
    maxLength: 120,
    description:
      "严格 5 字段标准 cron；必须存在下一次落点（永远不触发的表达式拒绝创建）",
  })
  cron: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  @ApiPropertyOptional({
    maxLength: 160,
    description: "规则展示名（缺省取 prompt 首行）",
  })
  name?: string;
}

/** `GET /api/personal-automation-schedules/session` 查询参数。 */
export class ListEmployeeSessionSchedulesQueryDto {
  @IsUuidShape()
  @ApiProperty({ format: "uuid", description: "调用者所在员工会话 ID" })
  sessionId: string;
}

/** 创建时冻结的会话/项目归属快照。 */
export class EmployeeScheduleSnapshotDto {
  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiPropertyOptional({ nullable: true })
  sessionKind: string | null;

  @ApiPropertyOptional({ nullable: true })
  employeeId: string | null;

  @ApiPropertyOptional({ nullable: true })
  projectId: string | null;

  @ApiProperty({ description: "快照时刻（ISO-8601）" })
  capturedAt: string;
}

/** 员工会话定时视图（automation + schedule 合并投影）。 */
export class EmployeeSessionScheduleViewDto {
  @ApiProperty({ format: "uuid", description: "个人自动化规则 ID（取消用）" })
  id: string;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "调度计划 ID",
  })
  scheduleId: string | null;

  @ApiProperty({ format: "uuid", description: "绑定的员工会话 ID" })
  sessionId: string;

  @ApiProperty({ description: "规则所有者（用户 id 字符串）" })
  ownerUserId: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ description: "到期回流到原会话的 prompt" })
  prompt: string;

  @ApiProperty({ description: "5 字段标准 cron" })
  cron: string;

  @ApiProperty()
  enabled: boolean;

  @ApiPropertyOptional({ nullable: true })
  nextRunAt: Date | null;

  @ApiPropertyOptional({ nullable: true })
  lastRunAt: Date | null;

  @ApiPropertyOptional({
    enum: [...PERSONAL_AUTOMATION_SCHEDULE_RUN_STATUSES],
    nullable: true,
  })
  lastStatus: PersonalAutomationScheduleRunStatus | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      "最近一次漏送 / 失败原因摘要（含 deadline_exceeded / previous_running / failed 码）",
  })
  lastError: string | null;

  @ApiPropertyOptional({ type: EmployeeScheduleSnapshotDto, nullable: true })
  snapshot: EmployeeScheduleSnapshotDto | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** `GET /api/personal-automation-schedules/session` 响应信封。 */
export class EmployeeSessionScheduleListDto {
  @ApiProperty({ type: [EmployeeSessionScheduleViewDto] })
  items: EmployeeSessionScheduleViewDto[];

  @ApiProperty()
  total: number;
}
