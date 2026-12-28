import { Type } from "class-transformer";
import {
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import {
  PERSONAL_AUTOMATION_ACTION_TYPES,
  PERSONAL_AUTOMATION_TRIGGER_TYPES,
} from "../entities/personal-automation.entity";
import {
  PersonalAutomationActionConfigDto,
  PersonalAutomationTriggerConfigDto,
} from "./personal-automation-config.dto";

/**
 * 新建个人自动化规则请求体（`POST /personal-automations`）。
 *
 * `triggerType` / `actionType` 白名单在服务层校验并抛稳定错误码
 * （`PERSONAL_AUTOMATION_INVALID_TRIGGER` / `PERSONAL_AUTOMATION_INVALID_ACTION`），
 * DTO 只做字符串形态与长度约束。
 */
export class CreatePersonalAutomationDto {
  @ApiProperty({ maxLength: 160 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiProperty({ enum: [...PERSONAL_AUTOMATION_TRIGGER_TYPES] })
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  triggerType: string;

  @ApiPropertyOptional({
    type: PersonalAutomationTriggerConfigDto,
    description: "触发配置（如 taskId / projectId / cron / keyword）",
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => PersonalAutomationTriggerConfigDto)
  triggerConfig?: PersonalAutomationTriggerConfigDto | null;

  @ApiProperty({ enum: [...PERSONAL_AUTOMATION_ACTION_TYPES] })
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  actionType: string;

  @ApiPropertyOptional({
    type: PersonalAutomationActionConfigDto,
    description: "动作配置（notify 的 title / body；record 为空对象）",
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => PersonalAutomationActionConfigDto)
  actionConfig?: PersonalAutomationActionConfigDto | null;
}
