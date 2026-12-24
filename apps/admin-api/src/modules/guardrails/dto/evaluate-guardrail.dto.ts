import { Transform } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import {
  GUARDRAIL_EVALUATE_DIRECTIONS,
  MAX_EVALUATE_TEXT_LENGTH,
  type GuardrailEvaluateDirection,
} from "../constants";

/** 测试预览评估请求体（`POST /guardrails/evaluate`）。 */
export class EvaluateGuardrailDto {
  @ApiProperty({
    maxLength: MAX_EVALUATE_TEXT_LENGTH,
    description: "待评估文本（≤20000 字符）",
  })
  @IsString()
  @MaxLength(MAX_EVALUATE_TEXT_LENGTH)
  text: string;

  @ApiProperty({
    enum: [...GUARDRAIL_EVALUATE_DIRECTIONS],
    description: "内容方向：input（用户输入）/ output（模型输出）",
  })
  @IsIn([...GUARDRAIL_EVALUATE_DIRECTIONS])
  direction: GuardrailEvaluateDirection;

  @ApiPropertyOptional({
    default: false,
    description: "true 时把本次命中写入 guardrail_hits；默认只预览不落库",
  })
  @IsOptional()
  @Transform(({ value }) =>
    value === undefined
      ? undefined
      : value === true || value === "true" || value === "1",
  )
  @IsBoolean()
  persist?: boolean;
}
