import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type {
  PersonalAutomationActionConfig,
  PersonalAutomationActionType,
  PersonalAutomationTriggerConfig,
  PersonalAutomationTriggerType,
} from "../entities/personal-automation.entity";

/**
 * 内置精选自动化模板视图（`GET /personal-automations/recipes`）。
 *
 * 模板只做「预填触发器 + 动作」的静态目录，不落库；名称 / 描述提供中英双语，
 * 前端按当前界面语言取用。
 */
export class PersonalAutomationRecipeDto {
  @ApiProperty({ description: "模板稳定 id" })
  id: string;

  @ApiProperty({ description: "模板展示名（中文）" })
  name: string;

  @ApiProperty({ description: "配方英文展示名（英文界面用）" })
  nameEn: string;

  @ApiProperty({ description: "模板说明（中文）" })
  description: string;

  @ApiProperty({ description: "配方英文说明（英文界面用）" })
  descriptionEn: string;

  @ApiProperty({ enum: ["employee", "webhook", "schedule", "task"] })
  category: "employee" | "webhook" | "schedule" | "task";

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

  @ApiProperty({ description: "创建后是否需要生成/轮换 Webhook 令牌" })
  requiresWebhookToken: boolean;

  @ApiPropertyOptional({
    type: [String],
    description: "promptTemplate 中使用的 `{{event.*}}` 变量提示",
  })
  promptVariables?: string[];
}

/** `GET /personal-automations/recipes` 响应信封。 */
export class PersonalAutomationRecipeListDto {
  @ApiProperty({ type: [PersonalAutomationRecipeDto] })
  items: PersonalAutomationRecipeDto[];
}
