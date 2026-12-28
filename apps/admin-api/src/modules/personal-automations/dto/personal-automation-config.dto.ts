import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

import {
  PERSONAL_AUTOMATION_COOLDOWN_MAX_MS,
  PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX,
} from "../personal-automations.constants";

/**
 * 触发配置（写入面）。
 *
 * 字段全部可选，具体必填性由服务层按触发类型校验：`schedule` 要求 `cron`
 * 为严格合法的 5 字段标准 cron（非法抛 PERSONAL_AUTOMATION_SCHEDULE_INVALID_CRON）。
 */
export class PersonalAutomationTriggerConfigDto {
  @ApiPropertyOptional({
    maxLength: 64,
    description: "task_failed 触发可选的关联任务 id",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  taskId?: string;

  @ApiPropertyOptional({
    maxLength: 64,
    description: "task_failed / approval_pending 触发可选的关联项目 id",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  projectId?: string;

  @ApiPropertyOptional({
    maxLength: 120,
    description: "schedule 触发的严格 5 字段 cron 表达式（分 时 日 月 周）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  cron?: string;

  @ApiPropertyOptional({
    maxLength: 120,
    description: "mention 触发可选的关键词",
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  keyword?: string;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: PERSONAL_AUTOMATION_COOLDOWN_MAX_MS,
    description:
      "事件分发规则级冷却窗（毫秒，0–300000）；覆盖按 triggerType 的默认值，0 表示不冷却",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(PERSONAL_AUTOMATION_COOLDOWN_MAX_MS)
  cooldownMs?: number;
}

/**
 * 动作配置（写入面）。
 *
 * - `notify`：`title` / `body`（均可选，缺省 title 回落规则名）；
 * - `record`：忽略本对象内容，服务层归一化为 `{}`；
 * - `run_employee`：`employeeId` + `promptTemplate`（必填，≤4000 字）+ 可选
 *   `notifySummary`；
 * - `run_task`：`taskId`（必填）。
 */
export class PersonalAutomationActionConfigDto {
  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  body?: string;

  @ApiPropertyOptional({
    maxLength: 64,
    description: "run_employee 动作使用的数字员工 id",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  employeeId?: string;

  @ApiPropertyOptional({
    maxLength: PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX,
    description:
      "run_employee 动作的提示词模板（支持 {{event.*}} 事件变量，≤4000 字）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX)
  promptTemplate?: string;

  @ApiPropertyOptional({
    maxLength: 64,
    description: "run_task 动作触发的任务 id",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  taskId?: string;

  @ApiPropertyOptional({
    description: "run_employee 动作成功后是否向规则所有者发送摘要站内通知",
  })
  @IsOptional()
  @IsBoolean()
  notifySummary?: boolean;
}
