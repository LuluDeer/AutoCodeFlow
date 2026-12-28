import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import {
  PERSONAL_AUTOMATION_SCHEDULE_RUN_STATUSES,
  type PersonalAutomationScheduleRunStatus,
} from "../entities/personal-automation-schedule.entity";

/** `GET /personal-automation-schedules` 的单条调度计划视图。 */
export class PersonalAutomationScheduleViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  automationId: string;

  @ApiProperty()
  ownerUserId: string;

  @ApiProperty({ description: "合法 5 字段 cron 表达式" })
  cron: string;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty()
  nextRunAt: Date;

  @ApiPropertyOptional({ nullable: true })
  lastRunAt: Date | null;

  @ApiPropertyOptional({
    enum: [...PERSONAL_AUTOMATION_SCHEDULE_RUN_STATUSES],
    nullable: true,
  })
  lastStatus: PersonalAutomationScheduleRunStatus | null;

  @ApiPropertyOptional({ nullable: true })
  lastError: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** `GET /personal-automation-schedules` 的分页信封。 */
export class PersonalAutomationScheduleListDto {
  @ApiProperty({ type: [PersonalAutomationScheduleViewDto] })
  items: PersonalAutomationScheduleViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/** `POST /personal-automation-schedules/:id/run` 的返回信封。 */
export class RunPersonalAutomationScheduleResultDto {
  @ApiProperty({ type: PersonalAutomationScheduleViewDto })
  schedule: PersonalAutomationScheduleViewDto;

  @ApiProperty({ enum: [...PERSONAL_AUTOMATION_SCHEDULE_RUN_STATUSES] })
  status: PersonalAutomationScheduleRunStatus;

  @ApiPropertyOptional({ nullable: true })
  lastError: string | null;

  /** 本次分发命中的规则数（供调用方确认副作用，0 表示规则已停用 / 冷却合并）。 */
  @ApiProperty()
  matched: number;
}
