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
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import {
  GUARDRAIL_ACTIONS,
  GUARDRAIL_DIRECTIONS,
  MAX_RULES_PER_POLICY,
  type GuardrailAction,
  type GuardrailDirection,
} from "../constants";
import { GuardrailRuleDto } from "./guardrail-rule.dto";

/** 新建护栏策略请求体（`POST /guardrails/policies`）。 */
export class CreateGuardrailPolicyDto {
  @ApiProperty({ maxLength: 120 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({
    enum: [...GUARDRAIL_DIRECTIONS],
    default: "both",
    description: "作用方向：input / output / both",
  })
  @IsOptional()
  @IsIn([...GUARDRAIL_DIRECTIONS])
  direction?: GuardrailDirection;

  @ApiPropertyOptional({
    enum: [...GUARDRAIL_ACTIONS],
    default: "block",
    description: "命中动作：block / redact / flag",
  })
  @IsOptional()
  @IsIn([...GUARDRAIL_ACTIONS])
  action?: GuardrailAction;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ default: 0, description: "优先级，越大越先评估" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  priority?: number;

  @ApiProperty({
    type: [GuardrailRuleDto],
    minItems: 1,
    maxItems: MAX_RULES_PER_POLICY,
    description: "规则数组（非空）",
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_RULES_PER_POLICY)
  @ValidateNested({ each: true })
  @Type(() => GuardrailRuleDto)
  rules: GuardrailRuleDto[];
}
