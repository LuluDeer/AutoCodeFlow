import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  MODEL_PRESET_ACCESS_REASON_CODES,
  MODEL_PRESET_LOCKABLE_PARAMS,
  MODEL_PRESET_MAX_BOUND_KB_DOCS,
  MODEL_PRESET_MAX_TOKENS_CAP,
  MODEL_PRESET_REASONING_EFFORTS,
  MODEL_PRESET_SYSTEM_PROMPT_MAX_LENGTH,
  type ModelPresetAccessGrants,
  type ModelPresetAccessReasonCode,
  type ModelPresetLockableParam,
  type ModelPresetParams,
  type ModelPresetReasoningEffort,
  type ModelPresetSnapshot,
  type NormalizedAccessSubject,
} from "../model-presets.types";

function coerceIdArrayToStrings(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((item) =>
    typeof item === "number" && Number.isFinite(item)
      ? String(Math.trunc(item))
      : item,
  );
}

function coerceSingleIdToString(value: unknown): unknown {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  return value;
}

function coerceQueryBoolean(value: unknown): unknown {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  return value;
}

// ─── Nested Request DTOs ─────────────────────────────────────────────────────

export class ModelPresetParamsDto implements ModelPresetParams {
  @ApiPropertyOptional({
    description: "默认采样温度（0–2）",
    minimum: 0,
    maximum: 2,
    example: 0.2,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(2)
  temperature?: number;

  @ApiPropertyOptional({
    description: "最大输出 Token 上限",
    minimum: 1,
    maximum: MODEL_PRESET_MAX_TOKENS_CAP,
    example: 4096,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MODEL_PRESET_MAX_TOKENS_CAP)
  maxTokens?: number;

  @ApiPropertyOptional({
    description: "推理强度档位",
    enum: [...MODEL_PRESET_REASONING_EFFORTS],
    example: "medium",
  })
  @IsOptional()
  @IsIn(MODEL_PRESET_REASONING_EFFORTS)
  reasoningEffort?: ModelPresetReasoningEffort;

  @ApiPropertyOptional({
    description: "对普通调用方锁定的推理参数键（禁止覆盖）",
    type: [String],
    enum: [...MODEL_PRESET_LOCKABLE_PARAMS],
    example: ["temperature", "reasoningEffort"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsIn(MODEL_PRESET_LOCKABLE_PARAMS, { each: true })
  lockedParams?: ModelPresetLockableParam[];
}

export class ModelPresetAccessGrantsDto implements ModelPresetAccessGrants {
  @ApiPropertyOptional({
    description: "是否对全组织已认证成员公开（仍受显式 deny 规则约束）",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  publicToOrg?: boolean;

  @ApiPropertyOptional({
    description: "允许访问的全局角色列表（如 ['user']）",
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  allowRoles?: string[];

  @ApiPropertyOptional({
    description: "允许访问的项目 UUID 列表（命中任一所属项目即放行）",
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUuidShape({ each: true })
  allowProjectIds?: string[];

  @ApiPropertyOptional({
    description: "允许访问的 SCIM 目录组 ID 或 externalId 列表",
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  allowGroupIds?: string[];

  @ApiPropertyOptional({
    description: "允许访问的用户 ID 列表（兼容整数或字符串形式）",
    type: [String],
  })
  @IsOptional()
  @Transform(({ value }) => coerceIdArrayToStrings(value))
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  allowUserIds?: string[];

  @ApiPropertyOptional({
    description:
      "显式拒绝的用户 ID 列表（deny-wins，压过所有 allow/publicToOrg）",
    type: [String],
  })
  @IsOptional()
  @Transform(({ value }) => coerceIdArrayToStrings(value))
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  denyUserIds?: string[];

  @ApiPropertyOptional({
    description: "显式拒绝的角色列表（deny-wins，压过所有 allow/publicToOrg）",
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  denyRoles?: string[];
}

// ─── Write Request DTOs ──────────────────────────────────────────────────────

export class CreateModelPresetDto {
  @ApiProperty({
    description: "虚拟模型唯一标识 slug（如 corp-sql-auditor）",
    minLength: 2,
    maxLength: 80,
    example: "corp-sql-auditor",
  })
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  @Matches(/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,79}$/, {
    message:
      "slug must start with an alphanumeric character and contain only letters, digits, '.', '_', or '-'",
  })
  slug: string;

  @ApiProperty({
    description: "预设展示名称",
    minLength: 1,
    maxLength: 160,
    example: "Corporate SQL Auditor",
  })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  displayName: string;

  @ApiPropertyOptional({
    description: "预设用途说明",
    maxLength: 4000,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string | null;

  @ApiProperty({
    description:
      "底层基础模型或别名引用（如 reasoning、openai/gpt-4.1、onprem/qwen-72b）",
    minLength: 1,
    maxLength: 160,
    example: "reasoning",
  })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  baseModelRef: string;

  @ApiPropertyOptional({
    description: "默认与锁定推理参数配置",
    type: ModelPresetParamsDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ModelPresetParamsDto)
  params?: ModelPresetParamsDto;

  @ApiPropertyOptional({
    description: "受治理系统提示词前缀（上限 4000 字符）",
    maxLength: MODEL_PRESET_SYSTEM_PROMPT_MAX_LENGTH,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(MODEL_PRESET_SYSTEM_PROMPT_MAX_LENGTH)
  systemPromptPrefix?: string | null;

  @ApiPropertyOptional({
    description: "绑定的企业知识库文档 UUID 列表",
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MODEL_PRESET_MAX_BOUND_KB_DOCS)
  @IsUuidShape({ each: true })
  boundKbDocIds?: string[];

  @ApiPropertyOptional({
    description: "关联的内容安全护栏策略 UUID",
    nullable: true,
  })
  @IsOptional()
  @IsUuidShape()
  guardrailProfileId?: string | null;

  @ApiPropertyOptional({
    description: "角色 / 项目 / SCIM 组 / 用户访问授权规则",
    type: ModelPresetAccessGrantsDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ModelPresetAccessGrantsDto)
  accessGrants?: ModelPresetAccessGrantsDto;

  @ApiPropertyOptional({
    description: "是否启用（默认 true）",
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description: "初始版本提交说明",
    maxLength: 300,
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  commitMessage?: string | null;
}

export class UpdateModelPresetDto {
  @ApiPropertyOptional({
    description: "虚拟模型唯一标识 slug",
    minLength: 2,
    maxLength: 80,
  })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  @Matches(/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,79}$/, {
    message:
      "slug must start with an alphanumeric character and contain only letters, digits, '.', '_', or '-'",
  })
  slug?: string;

  @ApiPropertyOptional({
    description: "预设展示名称",
    minLength: 1,
    maxLength: 160,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  displayName?: string;

  @ApiPropertyOptional({
    description: "预设用途说明（传 null 清空）",
    maxLength: 4000,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string | null;

  @ApiPropertyOptional({
    description: "底层基础模型或别名引用",
    minLength: 1,
    maxLength: 160,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  baseModelRef?: string;

  @ApiPropertyOptional({
    description: "默认与锁定推理参数配置（全量替换 params_json）",
    type: ModelPresetParamsDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ModelPresetParamsDto)
  params?: ModelPresetParamsDto;

  @ApiPropertyOptional({
    description: "受治理系统提示词前缀（上限 4000 字符；传 null 清空）",
    maxLength: MODEL_PRESET_SYSTEM_PROMPT_MAX_LENGTH,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(MODEL_PRESET_SYSTEM_PROMPT_MAX_LENGTH)
  systemPromptPrefix?: string | null;

  @ApiPropertyOptional({
    description: "绑定的企业知识库文档 UUID 列表",
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MODEL_PRESET_MAX_BOUND_KB_DOCS)
  @IsUuidShape({ each: true })
  boundKbDocIds?: string[];

  @ApiPropertyOptional({
    description: "关联的内容安全护栏策略 UUID（传 null 解除关联）",
    nullable: true,
  })
  @IsOptional()
  @IsUuidShape()
  guardrailProfileId?: string | null;

  @ApiPropertyOptional({
    description: "访问授权规则（全量替换 access_grants_json）",
    type: ModelPresetAccessGrantsDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ModelPresetAccessGrantsDto)
  accessGrants?: ModelPresetAccessGrantsDto;

  @ApiPropertyOptional({ description: "是否启用" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description: "本次变更的版本提交说明",
    maxLength: 300,
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  commitMessage?: string | null;
}

export class RestoreModelPresetVersionDto {
  @ApiPropertyOptional({
    description: "版本恢复提交说明（默认自动生成 Restored from vN）",
    maxLength: 300,
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  commitMessage?: string;
}

export class CheckModelPresetAccessDto {
  @ApiPropertyOptional({
    description: "待评估用户 ID（兼容整数或字符串）",
    example: "42",
  })
  @IsOptional()
  @Transform(({ value }) => coerceSingleIdToString(value))
  @IsString()
  @MaxLength(64)
  userId?: string;

  @ApiPropertyOptional({
    description:
      "待评估角色（如 admin / user；未传且命中真实用户时从目录补齐）",
    example: "user",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  role?: string;

  @ApiPropertyOptional({
    description: "待评估所属项目 UUID 列表（覆盖目录查询结果）",
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUuidShape({ each: true })
  projectIds?: string[];

  @ApiPropertyOptional({
    description: "待评估所属 SCIM 组 ID / externalId 列表（覆盖目录查询结果）",
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  scimGroupIds?: string[];

  @ApiPropertyOptional({
    description:
      "当传入数字 userId 且省略 role/projectIds/scimGroupIds 时，是否自动查询数据库真实成员关系（默认 true）",
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  resolveUserMemberships?: boolean;
}

// ─── Query DTOs ──────────────────────────────────────────────────────────────

export class ListModelPresetsQueryDto {
  @ApiPropertyOptional({
    description: "按 slug / 展示名 / 描述 / 基础模型引用模糊检索",
    maxLength: 120,
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({
    description: "按启用状态过滤（true / false）",
  })
  @IsOptional()
  @Transform(({ value }) => coerceQueryBoolean(value))
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ description: "页码（从 1 开始）", default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ description: "每页条数（1–100）", default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export class AvailableModelPresetsQueryDto {
  @ApiPropertyOptional({
    description: "按 slug / 展示名 / 描述 / 基础模型引用模糊过滤",
    maxLength: 120,
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
}

// ─── Response DTOs ───────────────────────────────────────────────────────────

export class ModelPresetViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  slug: string;

  @ApiProperty()
  displayName: string;

  @ApiProperty({ nullable: true })
  description: string | null;

  @ApiProperty()
  baseModelRef: string;

  @ApiProperty({ type: ModelPresetParamsDto })
  params: ModelPresetParams;

  @ApiProperty({ nullable: true })
  systemPromptPrefix: string | null;

  @ApiProperty({ type: [String] })
  boundKbDocIds: string[];

  @ApiProperty({ nullable: true })
  guardrailProfileId: string | null;

  @ApiProperty({ type: ModelPresetAccessGrantsDto })
  accessGrants: ModelPresetAccessGrants;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty()
  version: number;

  @ApiProperty({ nullable: true })
  createdByUserId: number | null;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}

export class ModelPresetListResponseDto {
  @ApiProperty({ type: [ModelPresetViewDto] })
  items: ModelPresetViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/** 面向当前登录成员的可用虚拟模型视图（不暴露其他用户/组的内部 ACL 明细）。 */
export class AvailableModelPresetViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  slug: string;

  @ApiProperty()
  displayName: string;

  @ApiProperty({ nullable: true })
  description: string | null;

  @ApiProperty()
  baseModelRef: string;

  @ApiProperty({ type: ModelPresetParamsDto })
  params: ModelPresetParams;

  @ApiProperty({ nullable: true })
  systemPromptPrefix: string | null;

  @ApiProperty({ type: [String] })
  boundKbDocIds: string[];

  @ApiProperty({ nullable: true })
  guardrailProfileId: string | null;

  @ApiProperty()
  version: number;

  @ApiProperty({ enum: [...MODEL_PRESET_ACCESS_REASON_CODES] })
  accessReasonCode: ModelPresetAccessReasonCode;

  @ApiProperty({ type: [String] })
  accessMatchedRules: string[];

  @ApiProperty()
  updatedAt: string;
}

export class AvailableModelPresetListResponseDto {
  @ApiProperty({ type: [AvailableModelPresetViewDto] })
  items: AvailableModelPresetViewDto[];

  @ApiProperty()
  total: number;
}

export class ModelPresetVersionViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  presetId: string;

  @ApiProperty()
  version: number;

  @ApiProperty()
  snapshot: ModelPresetSnapshot;

  @ApiProperty({ nullable: true })
  commitMessage: string | null;

  @ApiProperty({ nullable: true })
  authorUserId: number | null;

  @ApiProperty()
  createdAt: string;
}

export class ModelPresetVersionListResponseDto {
  @ApiProperty()
  presetId: string;

  @ApiProperty()
  currentVersion: number;

  @ApiProperty({ type: [ModelPresetVersionViewDto] })
  items: ModelPresetVersionViewDto[];

  @ApiProperty()
  total: number;
}

export class EvaluatedAccessSubjectDto implements NormalizedAccessSubject {
  @ApiProperty({ nullable: true })
  userId: string | null;

  @ApiProperty({ nullable: true })
  role: string | null;

  @ApiProperty({ type: [String] })
  projectIds: string[];

  @ApiProperty({ type: [String] })
  scimGroupIds: string[];
}

export class CheckModelPresetAccessResponseDto {
  @ApiProperty()
  presetId: string;

  @ApiProperty()
  slug: string;

  @ApiProperty()
  presetEnabled: boolean;

  @ApiProperty()
  allowed: boolean;

  @ApiProperty({ enum: [...MODEL_PRESET_ACCESS_REASON_CODES] })
  reasonCode: ModelPresetAccessReasonCode;

  @ApiProperty()
  reason: string;

  @ApiProperty({ type: [String] })
  matchedRules: string[];

  @ApiProperty({
    description:
      "若预设当前处于禁用状态，展示仅按授权规则评估（启用后）是否会放行",
  })
  wouldBeAllowedIfEnabled: boolean;

  @ApiProperty({
    description:
      "本次干跑是否从数据库目录自动补齐了目标用户的真实角色/项目/SCIM 组",
  })
  resolvedFromDirectory: boolean;

  @ApiProperty({ type: EvaluatedAccessSubjectDto })
  evaluatedSubject: EvaluatedAccessSubjectDto;
}

export class DeleteModelPresetResponseDto {
  @ApiProperty()
  deleted: boolean;

  @ApiProperty()
  id: string;

  @ApiProperty()
  slug: string;
}
