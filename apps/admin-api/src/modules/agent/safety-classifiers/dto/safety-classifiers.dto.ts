import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  Allow,
  IsObject,
  IsString,
  MaxLength,
  MinLength,
} from "class-validator";

import type { NonOverridableDenyCategory } from "../../boundary/non-overridable-denylist.util";
import {
  SHELL_CLASSIFIER_MAX_COMMAND_LENGTH,
  type ShellReadOnlyVerdict,
} from "../shell-readonly-classifier.util";

export class ClassifyShellDto {
  @IsString()
  @MinLength(1)
  @MaxLength(SHELL_CLASSIFIER_MAX_COMMAND_LENGTH)
  @ApiProperty({
    type: String,
    minLength: 1,
    maxLength: SHELL_CLASSIFIER_MAX_COMMAND_LENGTH,
    description: "待分类的 Shell 命令原文（长度 1..16384，纯零 I/O 离线判定）",
    example: "git log -n 20 --oneline | head -n 20",
  })
  command!: string;
}

export class ShellClassifiedSegmentDto {
  @ApiProperty({
    type: String,
    description: "经凭据脱敏后的命令片段原文",
    example: "git log -n 20 --oneline",
  })
  raw!: string;

  @ApiProperty({
    type: String,
    description:
      "剥离安全包装器后的真实命令名（basename；无法解析时为空字符串）",
    example: "git",
  })
  command!: string;

  @ApiProperty({
    enum: ["read_only_safe", "requires_approval", "hard_denied"],
    description: "单段只读判定结论",
  })
  verdict!: ShellReadOnlyVerdict;

  @ApiProperty({
    type: String,
    description: "判定依据说明",
    example: "Allowed read-only git subcommand 'log'",
  })
  reason!: string;
}

export class ClassifyShellResponseDto {
  @ApiProperty({
    enum: ["read_only_safe", "requires_approval", "hard_denied"],
    description: "整条命令的汇总安全判定结论",
  })
  verdict!: ShellReadOnlyVerdict;

  @ApiProperty({
    type: [ShellClassifiedSegmentDto],
    description: "按复合操作符拆解后的逐段分类明细",
  })
  segments!: ShellClassifiedSegmentDto[];

  @ApiProperty({
    type: String,
    description: "面向人机展示与审计的脱敏汇总说明",
  })
  summary!: string;

  @ApiPropertyOptional({
    type: String,
    description: "当 verdict 为 hard_denied 时命中的不可覆盖黑名单类别",
  })
  hardDenyCategory?: NonOverridableDenyCategory;
}

export class ValidateOutputDto {
  @Allow()
  @ApiProperty({
    description: "待校验的结构化输出载荷（任意 JSON 值）",
    example: { services: [{ name: "api", port: 8080 }] },
  })
  payload: unknown;

  @IsObject()
  @ApiProperty({
    type: Object,
    description: "目标 JSON Schema（Draft 2020-12 严格子集）",
    example: {
      type: "object",
      required: ["services"],
      properties: {
        services: {
          type: "array",
          items: {
            type: "object",
            required: ["name", "port"],
            properties: {
              name: { type: "string", minLength: 1 },
              port: { type: "integer", minimum: 1, maximum: 65535 },
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
  })
  schema!: Record<string, unknown>;
}

export class StructuredOutputValidationErrorDto {
  @ApiProperty({
    type: String,
    description: "JSONPath 风格定位路径",
    example: "$.services[1].port",
  })
  path!: string;

  @ApiProperty({
    type: String,
    description: "RFC 6901 JSON Pointer",
    example: "/services/1/port",
  })
  jsonPointer!: string;

  @ApiProperty({
    type: String,
    description: "违反的 Schema 关键字",
    example: "maximum",
  })
  keyword!: string;

  @ApiProperty({
    type: String,
    description: "简洁错误详情",
    example: "expected integer <= 65535, got 99999",
  })
  message!: string;

  @ApiProperty({
    type: String,
    description: "单行完整错因文本",
    example: "$.services[1].port: expected integer <= 65535, got 99999",
  })
  formatted!: string;
}

export class ValidateOutputResponseDto {
  @ApiProperty({
    type: Boolean,
    description: "是否通过严格 Schema 校验",
  })
  valid!: boolean;

  @ApiProperty({
    type: [StructuredOutputValidationErrorDto],
    description: "校验错误列表（通过时为空数组）",
  })
  errors!: StructuredOutputValidationErrorDto[];

  @ApiProperty({
    type: String,
    nullable: true,
    description: "校验失败时构造的确定性自动修复提示；通过时为 null",
  })
  repairPrompt!: string | null;

  @ApiProperty({
    nullable: true,
    description: "剔除原型污染键后的规范化载荷；校验失败时为 null",
  })
  normalizedPayload!: unknown;
}
