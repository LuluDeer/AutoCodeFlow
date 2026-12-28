import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type {
  GuardrailAction,
  GuardrailDirection,
  GuardrailRuleType,
} from "../constants";

/** 规则视图。 */
export class GuardrailRuleViewDto {
  @ApiProperty({ enum: ["keyword", "regex", "pii", "secret"] })
  type: GuardrailRuleType;

  @ApiPropertyOptional()
  pattern?: string;

  @ApiPropertyOptional()
  replacement?: string;

  @ApiPropertyOptional()
  label?: string;

  @ApiPropertyOptional()
  caseSensitive?: boolean;
}

/** 护栏策略视图。 */
export class GuardrailPolicyViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiPropertyOptional({ nullable: true })
  description: string | null;

  @ApiProperty({ enum: ["input", "output", "both"] })
  direction: GuardrailDirection;

  @ApiProperty({ enum: ["block", "redact", "flag"] })
  action: GuardrailAction;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty()
  builtin: boolean;

  @ApiProperty({ type: [GuardrailRuleViewDto] })
  rules: GuardrailRuleViewDto[];

  @ApiProperty()
  priority: number;

  @ApiProperty()
  createdByUserId: string;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 策略列表信封（非分页，按 priority DESC, createdAt ASC）。 */
export class GuardrailPolicyListDto {
  @ApiProperty({ type: [GuardrailPolicyViewDto] })
  items: GuardrailPolicyViewDto[];

  @ApiProperty()
  total: number;
}

/** 评估结果中的单条命中（不落库形态）。 */
export class GuardrailEvaluateHitDto {
  @ApiProperty()
  policyId: string;

  @ApiProperty()
  policyName: string;

  @ApiProperty({ enum: ["block", "redact", "flag"] })
  action: GuardrailAction;

  @ApiProperty()
  ruleLabel: string;

  @ApiProperty({ description: "脱敏后的命中片段（≤500 字符）" })
  excerpt: string;
}

/** 测试预览评估结果。 */
export class GuardrailEvaluateResultDto {
  @ApiProperty({
    enum: ["block", "redact", "flag", "allow"],
    description: "整体结论：block > redact > flag > allow",
  })
  action: GuardrailAction | "allow";

  @ApiProperty({ description: "是否命中任一 block 策略" })
  blocked: boolean;

  @ApiProperty({ description: "输出文本（仅 redact 结论为脱敏后文本）" })
  output: string;

  @ApiProperty({ type: [GuardrailEvaluateHitDto] })
  hits: GuardrailEvaluateHitDto[];
}

/** 命中记录视图。 */
export class GuardrailHitViewDto {
  @ApiProperty()
  id: string;

  @ApiPropertyOptional({ nullable: true })
  policyId: string | null;

  @ApiProperty()
  policyName: string;

  @ApiProperty({ enum: ["input", "output", "both"] })
  direction: GuardrailDirection;

  @ApiProperty({ enum: ["block", "redact", "flag"] })
  action: GuardrailAction;

  @ApiProperty()
  ruleLabel: string;

  @ApiProperty()
  excerpt: string;

  @ApiPropertyOptional({ nullable: true })
  userId: string | null;

  @ApiProperty()
  source: string;

  @ApiProperty()
  createdAt: Date;
}

/** 命中记录分页信封。 */
export class GuardrailHitListDto {
  @ApiProperty({ type: [GuardrailHitViewDto] })
  items: GuardrailHitViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}
