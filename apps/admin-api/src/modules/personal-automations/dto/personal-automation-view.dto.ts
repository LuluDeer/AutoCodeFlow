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
    enum: [
      "task_failed",
      "approval_pending",
      "mention",
      "schedule",
      "manual",
      "webhook",
    ],
  })
  triggerType: PersonalAutomationTriggerType;

  @ApiProperty({ type: Object })
  triggerConfig: PersonalAutomationTriggerConfig;

  @ApiProperty({ enum: ["notify", "record", "run_employee", "run_task"] })
  actionType: PersonalAutomationActionType;

  @ApiProperty({ type: Object })
  actionConfig: PersonalAutomationActionConfig;

  @ApiProperty()
  enabled: boolean;

  @ApiPropertyOptional({ nullable: true })
  lastRunAt: Date | null;

  @ApiProperty()
  runCount: number;

  @ApiPropertyOptional({
    nullable: true,
    description: "入站 Webhook 令牌前缀（仅用于展示；明文令牌不落库）",
  })
  webhookTokenPrefix: string | null;

  @ApiProperty({ description: "是否已生成入站 Webhook 令牌" })
  hasWebhookToken: boolean;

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

/** `POST /personal-automations/:id/webhook-token/rotate` 返回信封。 */
export class RotatePersonalAutomationWebhookTokenResultDto {
  @ApiProperty({ type: PersonalAutomationViewDto })
  automation: PersonalAutomationViewDto;

  @ApiProperty({
    description:
      "明文 Webhook 令牌（仅在本次响应返回一次，随后只存 sha256 哈希）",
  })
  webhookToken: string;

  @ApiProperty({
    description: "令牌前缀（与 automation.webhookTokenPrefix 一致）",
  })
  webhookTokenPrefix: string;

  @ApiProperty({
    description: "入站 Webhook 相对路径（需带 `/api` 前缀访问）",
  })
  webhookPath: string;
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
    enum: [
      "task_failed",
      "approval_pending",
      "mention",
      "schedule",
      "manual",
      "webhook",
    ],
  })
  triggerType: string;

  @ApiProperty({ enum: ["notify", "record", "run_employee", "run_task"] })
  actionType: string;

  @ApiProperty({ enum: ["ok", "failed", "skipped"] })
  status: PersonalAutomationRunStatus;

  @ApiPropertyOptional({ nullable: true })
  detail: string | null;

  @ApiProperty({ type: Object })
  payload: Record<string, unknown>;

  @ApiPropertyOptional({
    nullable: true,
    description: "run_employee 动作创建的数字员工会话 id（可直接跳转会话详情）",
  })
  sessionId: string | null;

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
 * `dispatchEvent` / `triggerWebhook` 的返回信封。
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

  @ApiPropertyOptional({
    description: "本次事件分发中被回环防护拦下的匹配规则数（未触发时省略）",
  })
  skippedByLoopGuard?: number;
}
