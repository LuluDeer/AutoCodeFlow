import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import {
  GUARDRAIL_RULE_TYPES,
  MAX_RULE_LABEL_LENGTH,
  MAX_RULE_PATTERN_LENGTH,
  MAX_RULE_REPLACEMENT_LENGTH,
  type GuardrailRuleType,
} from "../constants";

/**
 * 单条护栏规则（写入面）。
 *
 * `pattern` 是否必填由服务层按 `type` 校验：keyword / regex 必填（≤200 字符，
 * regex 还必须可编译），pii / secret 使用内置正则展开、忽略 pattern。
 */
export class GuardrailRuleDto {
  @ApiProperty({ enum: [...GUARDRAIL_RULE_TYPES] })
  @IsIn([...GUARDRAIL_RULE_TYPES])
  type: GuardrailRuleType;

  @ApiPropertyOptional({
    maxLength: MAX_RULE_PATTERN_LENGTH,
    description: "keyword / regex 的匹配模式；pii / secret 忽略",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_RULE_PATTERN_LENGTH)
  pattern?: string;

  @ApiPropertyOptional({
    maxLength: MAX_RULE_REPLACEMENT_LENGTH,
    description: "redact 动作下的替换文本；缺省 [REDACTED]",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_RULE_REPLACEMENT_LENGTH)
  replacement?: string;

  @ApiPropertyOptional({
    maxLength: MAX_RULE_LABEL_LENGTH,
    description: "命中记录展示的规则标签",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_RULE_LABEL_LENGTH)
  label?: string;

  @ApiPropertyOptional({
    description: "keyword / regex 是否区分大小写；缺省 false",
  })
  @IsOptional()
  @IsBoolean()
  caseSensitive?: boolean;
}
