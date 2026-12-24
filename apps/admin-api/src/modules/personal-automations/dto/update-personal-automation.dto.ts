import { Type } from "class-transformer";
import {
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

import {
  PERSONAL_AUTOMATION_ACTION_TYPES,
  PERSONAL_AUTOMATION_TRIGGER_TYPES,
} from "../entities/personal-automation.entity";
import {
  PersonalAutomationActionConfigDto,
  PersonalAutomationTriggerConfigDto,
} from "./personal-automation-config.dto";

/**
 * 更新个人自动化规则请求体（`PATCH /personal-automations/:id`）。
 *
 * 字段缺省 = 保留旧值；`triggerType` / `actionType` 变更时，服务层用「生效
 * 类型 + 生效配置」重新校验（如切到 schedule 时要求生效配置含合法 cron）。
 */
export class UpdatePersonalAutomationDto {
  @ApiPropertyOptional({ maxLength: 160 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name?: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({ enum: [...PERSONAL_AUTOMATION_TRIGGER_TYPES] })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  triggerType?: string;

  @ApiPropertyOptional({ type: PersonalAutomationTriggerConfigDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => PersonalAutomationTriggerConfigDto)
  triggerConfig?: PersonalAutomationTriggerConfigDto | null;

  @ApiPropertyOptional({ enum: [...PERSONAL_AUTOMATION_ACTION_TYPES] })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  actionType?: string;

  @ApiPropertyOptional({ type: PersonalAutomationActionConfigDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => PersonalAutomationActionConfigDto)
  actionConfig?: PersonalAutomationActionConfigDto | null;
}
