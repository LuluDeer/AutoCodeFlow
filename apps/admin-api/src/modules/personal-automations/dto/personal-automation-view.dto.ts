import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type {
  PersonalAutomationActionConfig,
  PersonalAutomationActionType,
  PersonalAutomationTriggerConfig,
  PersonalAutomationTriggerType,
} from "../entities/personal-automation.entity";
import type { PersonalAutomationRunStatus } from "../entities/personal-automation-run.entity";

/** 个人自动化规则视图对象。 */
export class PersonalAutomationViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiPropertyOptional({ nullable: true })
  description: string | null;

  @ApiProperty()
  ownerUserId: string;

  @ApiProperty({
    enum: ["task_failed", "approval_pending", "mention", "schedule", "manual"],
  })
  triggerType: PersonalAutomationTriggerType;

  @ApiProperty({ type: Object })
  triggerConfig: PersonalAutomationTriggerConfig;

  @ApiProperty({ enum: ["notify", "record"] })
  actionType: PersonalAutomationActionType;

  @ApiProperty({ type: Object })
  actionConfig: PersonalAutomationActionConfig;

  @ApiProperty()
  enabled: boolean;

  @ApiPropertyOptional({ nullable: true })
  lastRunAt: Date | null;

  @ApiProperty()
  runCount: number;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 当前用户规则列表信封。 */
export class PersonalAutomationListDto {
  @ApiProperty({ type: [PersonalAutomationViewDto] })
  items: PersonalAutomationViewDto[];
}

/** 个人自动化运行记录视图对象。 */
export class PersonalAutomationRunViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  automationId: string;

  @ApiProperty()
  ownerUserId: string;

  @ApiProperty({
    enum: ["task_failed", "approval_pending", "mention", "schedule", "manual"],
  })
  triggerType: string;

  @ApiProperty({ enum: ["notify", "record"] })
  actionType: string;

  @ApiProperty({ enum: ["ok", "failed", "skipped"] })
  status: PersonalAutomationRunStatus;

  @ApiPropertyOptional({ nullable: true })
  detail: string | null;

  @ApiProperty({ type: Object })
  payload: Record<string, unknown>;

  @ApiProperty()
  startedAt: Date;

  @ApiProperty()
  finishedAt: Date;

  @ApiProperty()
  createdAt: Date;
}

/** 运行记录分页信封。 */
export class PersonalAutomationRunListDto {
  @ApiProperty({ type: [PersonalAutomationRunViewDto] })
  items: PersonalAutomationRunViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/**
 * `dispatchEvent` 的返回信封（当前未接入 HTTP 路由，供后续事件接线消费）。
 */
export class PersonalAutomationDispatchResultDto {
  @ApiProperty({ description: "命中的 enabled 且 triggerType 匹配的规则数" })
  matched: number;

  @ApiProperty({ type: [PersonalAutomationRunViewDto] })
  runs: PersonalAutomationRunViewDto[];

  @ApiPropertyOptional({
    description:
      "本次事件分发中被规则级冷却窗合并跳过的匹配规则数（0 冷却时省略）",
  })
  skippedByCooldown?: number;
}
