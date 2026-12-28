import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

import {
  GUARDRAIL_ACTIONS,
  GUARDRAIL_DIRECTIONS,
  MAX_RULES_PER_POLICY,
  type GuardrailAction,
  type GuardrailDirection,
} from "../constants";
import { GuardrailRuleDto } from "./guardrail-rule.dto";

/**
 * 更新护栏策略请求体（`PATCH /guardrails/policies/:id`）。
 *
 * 字段缺省 = 保留旧值。内置策略（builtin=true）只允许修改 enabled / priority，
 * 其余字段一旦出现即 409 GUARDRAIL_INVALID_STATE。
 */
export class UpdateGuardrailPolicyDto {
  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({ enum: [...GUARDRAIL_DIRECTIONS] })
  @IsOptional()
  @IsIn([...GUARDRAIL_DIRECTIONS])
  direction?: GuardrailDirection;

  @ApiPropertyOptional({ enum: [...GUARDRAIL_ACTIONS] })
  @IsOptional()
  @IsIn([...GUARDRAIL_ACTIONS])
  action?: GuardrailAction;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  priority?: number;

  @ApiPropertyOptional({
    type: [GuardrailRuleDto],
    minItems: 1,
    maxItems: MAX_RULES_PER_POLICY,
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_RULES_PER_POLICY)
  @ValidateNested({ each: true })
  @Type(() => GuardrailRuleDto)
  rules?: GuardrailRuleDto[];
}
