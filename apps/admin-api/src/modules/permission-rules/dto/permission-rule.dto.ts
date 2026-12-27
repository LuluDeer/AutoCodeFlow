import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  PERMISSION_RULE_EFFECTS,
  PERMISSION_RULE_SCOPES,
  PERMISSION_TEST_VERDICTS,
  type PermissionRuleEffect,
  type PermissionRuleScope,
  type PermissionTestVerdict,
} from "../matcher.util";

function coerceQueryBoolean(value: unknown): unknown {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  return value;
}

// ─── Request DTOs ────────────────────────────────────────────────────────────

export class ListPermissionRulesQueryDto {
  @ApiPropertyOptional({
    description: "按作用域筛选（global / project / employee）",
    enum: [...PERMISSION_RULE_SCOPES],
  })
  @IsOptional()
  @IsIn(PERMISSION_RULE_SCOPES)
  scope?: PermissionRuleScope;

  @ApiPropertyOptional({
    description: "按规则效果筛选（allow / ask / deny）",
    enum: [...PERMISSION_RULE_EFFECTS],
  })
  @IsOptional()
  @IsIn(PERMISSION_RULE_EFFECTS)
  effect?: PermissionRuleEffect;

  @ApiPropertyOptional({
    description: "按启用状态筛选（true / false）",
    type: Boolean,
  })
  @IsOptional()
  @Transform(({ value }) => coerceQueryBoolean(value))
  @IsBoolean()
  enabled?: boolean;
}

export class CreatePermissionRuleDto {
  @ApiProperty({
    description: "规则名称（1–120 字符）",
    maxLength: 120,
    example: "Deny shell writes outside workspace",
  })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({
    description: "规则说明（可选）",
    nullable: true,
    maxLength: 2000,
  })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({
    description: "是否启用（默认 true）",
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description: "优先级（数值越小越先求值，默认 100）",
    default: 100,
    minimum: 0,
    maximum: 1_000_000,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  priority?: number;

  @ApiPropertyOptional({
    description: "生效作用域（默认 global）",
    enum: [...PERMISSION_RULE_SCOPES],
    default: "global",
  })
  @IsOptional()
  @IsIn(PERMISSION_RULE_SCOPES)
  scope?: PermissionRuleScope;

  @ApiPropertyOptional({
    description:
      "作用域绑定 UUID（project/employee 可选指定，global 必须为 null）",
    nullable: true,
    format: "uuid",
  })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsUuidShape()
  scopeId?: string | null;

  @ApiProperty({
    description: "命中效果（allow / ask / deny）",
    enum: [...PERMISSION_RULE_EFFECTS],
    example: "ask",
  })
  @IsIn(PERMISSION_RULE_EFFECTS)
  effect!: PermissionRuleEffect;

  @ApiProperty({
    description: "工具名通配模式（支持 * 与 ?，1–160 字符）",
    maxLength: 160,
    example: "bash*",
  })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  toolPattern!: string;

  @ApiPropertyOptional({
    description: "命令通配模式（可选，支持 * 与 ?，上限 256 字符）",
    nullable: true,
    maxLength: 256,
    example: "git push*",
  })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(256)
  commandPattern?: string | null;

  @ApiPropertyOptional({
    description: "归一化路径前缀（可选，边界感知，上限 512 字符）",
    nullable: true,
    maxLength: 512,
    example: "/workspace/src",
  })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(512)
  pathPrefix?: string | null;

  @ApiPropertyOptional({
    description: "目标主机通配模式（可选，大小写不敏感，上限 256 字符）",
    nullable: true,
    maxLength: 256,
    example: "*.internal.corp",
  })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(256)
  hostPattern?: string | null;

  @ApiPropertyOptional({
    description: "命中说明/合规理由（可选，上限 300 字符）",
    nullable: true,
    maxLength: 300,
  })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(300)
  reason?: string | null;
}

export class UpdatePermissionRuleDto {
  @ApiPropertyOptional({
    description: "规则名称（1–120 字符）",
    maxLength: 120,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({
    description: "规则说明（传 null 清空）",
    nullable: true,
    maxLength: 2000,
  })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({ description: "是否启用" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description: "优先级（数值越小越先求值）",
    minimum: 0,
    maximum: 1_000_000,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  priority?: number;

  @ApiPropertyOptional({
    description: "生效作用域",
    enum: [...PERMISSION_RULE_SCOPES],
  })
  @IsOptional()
  @IsIn(PERMISSION_RULE_SCOPES)
  scope?: PermissionRuleScope;

  @ApiPropertyOptional({
    description: "作用域绑定 UUID（传 null 清空）",
    nullable: true,
    format: "uuid",
  })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsUuidShape()
  scopeId?: string | null;

  @ApiPropertyOptional({
    description: "命中效果",
    enum: [...PERMISSION_RULE_EFFECTS],
  })
  @IsOptional()
  @IsIn(PERMISSION_RULE_EFFECTS)
  effect?: PermissionRuleEffect;

  @ApiPropertyOptional({
    description: "工具名通配模式（支持 * 与 ?）",
    maxLength: 160,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  toolPattern?: string;

  @ApiPropertyOptional({
    description: "命令通配模式（传 null 清空）",
    nullable: true,
    maxLength: 256,
  })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(256)
  commandPattern?: string | null;

  @ApiPropertyOptional({
    description: "归一化路径前缀（传 null 清空）",
    nullable: true,
    maxLength: 512,
  })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(512)
  pathPrefix?: string | null;

  @ApiPropertyOptional({
    description: "目标主机通配模式（传 null 清空）",
    nullable: true,
    maxLength: 256,
  })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(256)
  hostPattern?: string | null;

  @ApiPropertyOptional({
    description: "命中说明/合规理由（传 null 清空）",
    nullable: true,
    maxLength: 300,
  })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(300)
  reason?: string | null;
}

export class ReorderPermissionRulesDto {
  @ApiProperty({
    description: "按从高优先级到低优先级排列的规则 UUID 数组",
    type: [String],
    minItems: 1,
    maxItems: 1000,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @IsUuidShape({ each: true })
  orderedIds!: string[];
}

export class TestPermissionRuleDto {
  @ApiProperty({
    description: "待模拟的工具名称",
    maxLength: 160,
    example: "bash",
  })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  toolName!: string;

  @ApiPropertyOptional({
    description: "待模拟的命令文本（如 bash 命令）",
    maxLength: 4000,
    example: "git push origin main",
  })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  command?: string;

  @ApiPropertyOptional({
    description: "待模拟的文件路径（经路径遍历防御归一化）",
    maxLength: 1024,
    example: "/workspace/src/app.ts",
  })
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  filePath?: string;

  @ApiPropertyOptional({
    description: "待模拟的目标主机或 URL",
    maxLength: 512,
    example: "api.internal.corp",
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  targetHost?: string;

  @ApiPropertyOptional({
    description: "待模拟的所属项目 UUID",
    format: "uuid",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    description: "待模拟的所属数字员工 UUID",
    format: "uuid",
  })
  @IsOptional()
  @IsUuidShape()
  employeeId?: string;
}

// ─── Response DTOs ───────────────────────────────────────────────────────────

export class PermissionRuleDto {
  @ApiProperty({ format: "uuid" })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiPropertyOptional({ nullable: true })
  description!: string | null;

  @ApiProperty()
  enabled!: boolean;

  @ApiProperty()
  priority!: number;

  @ApiProperty({ enum: [...PERMISSION_RULE_SCOPES] })
  scope!: PermissionRuleScope;

  @ApiPropertyOptional({ nullable: true, format: "uuid" })
  scopeId!: string | null;

  @ApiProperty({ enum: [...PERMISSION_RULE_EFFECTS] })
  effect!: PermissionRuleEffect;

  @ApiProperty()
  toolPattern!: string;

  @ApiPropertyOptional({ nullable: true })
  commandPattern!: string | null;

  @ApiPropertyOptional({ nullable: true })
  pathPrefix!: string | null;

  @ApiPropertyOptional({ nullable: true })
  hostPattern!: string | null;

  @ApiPropertyOptional({ nullable: true })
  reason!: string | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  createdBy!: number | null;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;

  @ApiPropertyOptional({
    description:
      "若 allow 规则瞄准或覆盖了不可覆盖高危命令模式，则给出安全提醒（运行时与模拟器仍强制 DENY）",
    nullable: true,
  })
  securityWarning!: string | null;
}

export class PermissionRuleConflictDto {
  @ApiProperty({ format: "uuid", description: "高优先级遮蔽规则 ID" })
  ruleAId!: string;

  @ApiProperty({ format: "uuid", description: "低优先级被遮蔽规则 ID" })
  ruleBId!: string;

  @ApiProperty({ description: "遮蔽原因说明" })
  reason!: string;
}

export class ListPermissionRulesResponseDto {
  @ApiProperty({ type: [PermissionRuleDto] })
  items!: PermissionRuleDto[];

  @ApiProperty()
  total!: number;

  @ApiProperty({ type: [PermissionRuleConflictDto] })
  conflicts!: PermissionRuleConflictDto[];
}

export class ReorderPermissionRulesResponseDto {
  @ApiProperty({ description: "更新优先级的规则条数" })
  updated!: number;
}

export class DeletePermissionRuleResponseDto {
  @ApiProperty({ example: true })
  deleted!: true;

  @ApiProperty({ format: "uuid" })
  id!: string;
}

export class PermissionRuleTraceEntryDto {
  @ApiProperty({ description: "规则 UUID（或系统硬拒绝虚拟 ID）" })
  ruleId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  priority!: number;

  @ApiProperty({ enum: [...PERMISSION_RULE_EFFECTS] })
  effect!: PermissionRuleEffect;

  @ApiProperty()
  matched!: boolean;

  @ApiProperty()
  reason!: string;
}

export class TestPermissionRuleResponseDto {
  @ApiProperty({ enum: [...PERMISSION_TEST_VERDICTS] })
  verdict!: PermissionTestVerdict;

  @ApiPropertyOptional({ type: PermissionRuleDto, nullable: true })
  matchedRule!: PermissionRuleDto | null;

  @ApiProperty({ type: [PermissionRuleTraceEntryDto] })
  trace!: PermissionRuleTraceEntryDto[];

  @ApiPropertyOptional({
    description: "是否由系统不可覆盖破坏性命令黑名单直接拦截",
  })
  nonOverridableBlocked?: boolean;

  @ApiPropertyOptional({
    description: "不可覆盖黑名单拦截说明",
    nullable: true,
  })
  nonOverridableReason?: string | null;
}
