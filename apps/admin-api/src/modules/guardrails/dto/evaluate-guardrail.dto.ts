import { Transform } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type { GuardrailEvaluateResultDto } from "./guardrail-view.dto";
import {
  GUARDRAIL_EVALUATE_DIRECTIONS,
  GUARDRAIL_STRUCTURED_KINDS,
  MAX_EVALUATE_TEXT_LENGTH,
  type GuardrailEvaluateDirection,
  type GuardrailStructuredKind,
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

/** W9-2：结构化容器 fail-closed 评估结果（`POST /guardrails/evaluate-structured`）。 */
export class GuardrailStructuredEvaluateResultDto {
  @ApiProperty({
    enum: ["block", "redact", "flag", "allow"],
    description: "整体结论：block > redact > flag > allow",
  })
  action: GuardrailEvaluateResultDto["action"];

  @ApiProperty({ description: "是否命中任一 block 策略" })
  blocked: boolean;

  @ApiProperty({
    description: "脱敏后的结构化容器（键名保留，敏感值全量替换）",
  })
  redacted: Record<string, unknown>;

  @ApiProperty({
    type: [Object],
    description: "与 evaluateText 同形的命中列表",
  })
  hits: GuardrailEvaluateResultDto["hits"];

  @ApiProperty({
    type: [String],
    description: "被全量替换 / DSN 密码段替换 / 超限截断的路径",
  })
  redactedKeys: string[];
}

/** HTTP 测试预览：结构化容器 fail-closed 评估请求体（`POST /guardrails/evaluate-structured`）。 */
export class EvaluateStructuredGuardrailDto {
  @ApiProperty({ enum: [...GUARDRAIL_STRUCTURED_KINDS] })
  @IsIn([...GUARDRAIL_STRUCTURED_KINDS])
  kind: GuardrailStructuredKind;

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description:
      "结构化容器（支持嵌套对象/数组，受深度、键数、规模上限约束；敏感键按 fail-closed 全量替换）",
  })
  @IsObject()
  record: Record<string, unknown>;

  @ApiPropertyOptional({
    enum: [...GUARDRAIL_EVALUATE_DIRECTIONS],
    default: "output",
    required: false,
  })
  @IsOptional()
  @IsIn([...GUARDRAIL_EVALUATE_DIRECTIONS])
  direction?: GuardrailEvaluateDirection;
}
