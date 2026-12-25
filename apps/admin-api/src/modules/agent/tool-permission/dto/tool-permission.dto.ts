import { ApiProperty, ApiPropertyOptional, PartialType } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

import {
  TOOL_PERMISSION_BEHAVIORS,
  TOOL_PERMISSION_RULE_CONTENT_MAX_LENGTH,
  TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH,
  TOOL_PERMISSION_SCOPE_TYPES,
  TOOL_PERMISSION_TOOL_PATTERN_MAX_LENGTH,
  type ToolPermissionBehavior,
  type ToolPermissionScopeType,
} from "../tool-permission.util";

function toBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (value === true || value === "true" || value === "1") return true;
  if (value === false || value === "false" || value === "0") return false;
  return value as boolean;
}

/** POST /agent/tool-permissions 的请求体。 */
export class CreateToolPermissionRuleDto {
  @ApiProperty({
    enum: TOOL_PERMISSION_SCOPE_TYPES,
    description: "作用域类型：全局、项目或员工",
  })
  @IsIn(TOOL_PERMISSION_SCOPE_TYPES)
  scopeType: ToolPermissionScopeType;

  @ApiPropertyOptional({
    description: "作用域编号：项目或员工的编号；全局规则留空",
    maxLength: TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH)
  scopeId?: string | null;

  @ApiProperty({
    description: "工具名通配模式，支持星号通配符",
    maxLength: TOOL_PERMISSION_TOOL_PATTERN_MAX_LENGTH,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(TOOL_PERMISSION_TOOL_PATTERN_MAX_LENGTH)
  toolPattern: string;

  @ApiPropertyOptional({
    description: "规则内容约束：调用内容需包含该片段；留空表示不限定内容",
    maxLength: TOOL_PERMISSION_RULE_CONTENT_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(TOOL_PERMISSION_RULE_CONTENT_MAX_LENGTH)
  ruleContent?: string | null;

  @ApiProperty({
    enum: TOOL_PERMISSION_BEHAVIORS,
    description: "命中后的行为：允许、需确认或拒绝",
  })
  @IsIn(TOOL_PERMISSION_BEHAVIORS)
  behavior: ToolPermissionBehavior;

  @ApiPropertyOptional({
    description: "同作用域内的优先级，数字越大越先，默认 0",
    default: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(-2147483648)
  @Max(2147483647)
  priority?: number;

  @ApiPropertyOptional({ description: "是否启用，默认启用" })
  @IsOptional()
  @Transform(({ value }) => toBoolean(value))
  @IsBoolean()
  enabled?: boolean;
}

/** PATCH /agent/tool-permissions/:id 的请求体（字段缺省保留旧值）。 */
export class UpdateToolPermissionRuleDto extends PartialType(
  CreateToolPermissionRuleDto,
) {}

/** GET /agent/tool-permissions 的查询参数。 */
export class ListToolPermissionRulesQueryDto {
  @ApiPropertyOptional({
    enum: TOOL_PERMISSION_SCOPE_TYPES,
    description: "按作用域类型过滤",
  })
  @IsOptional()
  @IsIn(TOOL_PERMISSION_SCOPE_TYPES)
  scopeType?: ToolPermissionScopeType;

  @ApiPropertyOptional({
    description: "按作用域编号过滤",
    maxLength: TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH)
  scopeId?: string;

  @ApiPropertyOptional({ description: "按是否启用过滤" })
  @IsOptional()
  @Transform(({ value }) => toBoolean(value))
  @IsBoolean()
  enabled?: boolean;
}

/** POST /agent/tool-permissions/evaluate 的请求体（dry-run 预览，不落库）。 */
export class EvaluateToolPermissionDto {
  @ApiProperty({
    type: [CreateToolPermissionRuleDto],
    description: "待评估的规则集合，只做内存计算，不写入数据库",
  })
  @IsArray()
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => CreateToolPermissionRuleDto)
  ruleSet: CreateToolPermissionRuleDto[];

  @ApiProperty({ description: "被评估的工具名" })
  @IsString()
  @IsNotEmpty()
  toolName: string;

  @ApiPropertyOptional({
    description:
      "调用内容片段，用于与规则内容约束比对；未填时由参数对象序列化得到",
  })
  @IsOptional()
  @IsString()
  ruleContent?: string | null;

  @ApiPropertyOptional({
    type: Object,
    description: "工具调用参数对象（可选，用于推导调用内容片段）",
  })
  @IsOptional()
  @IsObject()
  args?: Record<string, unknown>;

  @ApiPropertyOptional({
    enum: TOOL_PERMISSION_SCOPE_TYPES,
    description: "评估时的作用域类型",
  })
  @IsOptional()
  @IsIn(TOOL_PERMISSION_SCOPE_TYPES)
  scopeType?: ToolPermissionScopeType;

  @ApiPropertyOptional({ description: "评估时的作用域编号" })
  @IsOptional()
  @IsString()
  @MaxLength(TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH)
  scopeId?: string;
}
