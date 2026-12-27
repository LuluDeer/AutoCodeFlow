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
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  AI_DEFAULTS_MAX_TOKENS_MAX,
  AI_DEFAULTS_MAX_TOKENS_MIN,
  AI_DEFAULTS_MODEL_REF_MAX_LENGTH,
  AI_DEFAULTS_PROVENANCE_SOURCES,
  AI_DEFAULTS_SYSTEM_PROMPT_MAX_LENGTH,
  AI_DEFAULTS_TEMPERATURE_MAX,
  AI_DEFAULTS_TEMPERATURE_MIN,
  AI_DEFAULTS_TOP_P_MAX,
  AI_DEFAULTS_TOP_P_MIN,
  USER_WORKBENCH_MAX_PINNED_PRESETS,
  type AiDefaultsFieldProvenance,
  type AiDefaultsLayerInput,
  type AiDefaultsProvenanceMap,
  type AiDefaultsProvenanceSource,
  type RejectedAiDefaultOverride,
  type ResolvedAiDefaultsEffective,
} from "../cascade-resolver.util";
import {
  AI_DEFAULTS_LOCKABLE_FIELDS,
  AI_DEFAULTS_REASONING_EFFORTS,
  type AiDefaultsLockableField,
  type AiDefaultsReasoningEffort,
  type AiSamplingParams,
} from "../entities/project-ai-defaults.entity";

function trimStringOrNull({ value }: { value: unknown }): unknown {
  if (typeof value !== "string") {
    return value;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

export class AiSamplingParamsDto implements AiSamplingParams {
  @ApiPropertyOptional({
    description: "采样温度（0..2）",
    minimum: AI_DEFAULTS_TEMPERATURE_MIN,
    maximum: AI_DEFAULTS_TEMPERATURE_MAX,
    example: 0.7,
  })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(AI_DEFAULTS_TEMPERATURE_MIN)
  @Max(AI_DEFAULTS_TEMPERATURE_MAX)
  temperature?: number;

  @ApiPropertyOptional({
    description: "核采样概率上限 topP（0..1）",
    minimum: AI_DEFAULTS_TOP_P_MIN,
    maximum: AI_DEFAULTS_TOP_P_MAX,
    example: 0.95,
  })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(AI_DEFAULTS_TOP_P_MIN)
  @Max(AI_DEFAULTS_TOP_P_MAX)
  topP?: number;

  @ApiPropertyOptional({
    description: "单次输出最大 token 数（64..200000）",
    minimum: AI_DEFAULTS_MAX_TOKENS_MIN,
    maximum: AI_DEFAULTS_MAX_TOKENS_MAX,
    example: 4096,
  })
  @IsOptional()
  @IsInt()
  @Min(AI_DEFAULTS_MAX_TOKENS_MIN)
  @Max(AI_DEFAULTS_MAX_TOKENS_MAX)
  maxTokens?: number;

  @ApiPropertyOptional({
    description: "推理深度档位",
    enum: AI_DEFAULTS_REASONING_EFFORTS,
    example: "medium",
  })
  @IsOptional()
  @IsIn(AI_DEFAULTS_REASONING_EFFORTS)
  reasoningEffort?: AiDefaultsReasoningEffort;
}

export class UpdateUserWorkbenchPrefDto {
  @ApiPropertyOptional({
    description: "当前用户置顶的模型预设 UUID 列表（最多 8 个）",
    type: [String],
    maxItems: USER_WORKBENCH_MAX_PINNED_PRESETS,
    example: ["11111111-1111-4111-8111-111111111111"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(USER_WORKBENCH_MAX_PINNED_PRESETS)
  @IsUuidShape({ each: true })
  pinnedPresetIds?: string[];

  @ApiPropertyOptional({
    description: "新建对话时是否默认开启临时无痕会话模式",
    example: false,
  })
  @IsOptional()
  @IsBoolean()
  ephemeralByDefault?: boolean;

  @ApiPropertyOptional({
    description: "当前用户个人默认采样参数",
    type: AiSamplingParamsDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => AiSamplingParamsDto)
  defaultSamplingParams?: AiSamplingParamsDto;
}

export class UserWorkbenchPrefViewDto {
  @ApiProperty({ description: "属主用户 ID（users.id，integer）", example: 42 })
  userId: number;

  @ApiProperty({
    description: "置顶模型预设 UUID 列表（最多 8 个）",
    type: [String],
  })
  pinnedPresetIds: string[];

  @ApiProperty({ description: "是否默认开启临时无痕会话模式", example: false })
  ephemeralByDefault: boolean;

  @ApiProperty({
    description: "个人默认采样参数",
    type: AiSamplingParamsDto,
  })
  defaultSamplingParams: AiSamplingParams;

  @ApiPropertyOptional({
    description: "最近更新时间（ISO-8601；未配置过则为 null）",
    nullable: true,
    type: String,
  })
  updatedAt: string | null;
}

export class UpsertProjectAiDefaultsDto {
  @ApiPropertyOptional({
    description: "项目默认模型预设 UUID（传 null 可清除）",
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Transform(trimStringOrNull)
  @IsUuidShape()
  defaultModelPresetId?: string | null;

  @ApiPropertyOptional({
    description: "项目默认模型引用（如 provider/model 或别名，传 null 可清除）",
    nullable: true,
    maxLength: AI_DEFAULTS_MODEL_REF_MAX_LENGTH,
    type: String,
  })
  @IsOptional()
  @Transform(trimStringOrNull)
  @IsString()
  @MaxLength(AI_DEFAULTS_MODEL_REF_MAX_LENGTH)
  defaultModelRef?: string | null;

  @ApiPropertyOptional({
    description: "项目默认采样参数",
    type: AiSamplingParamsDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => AiSamplingParamsDto)
  defaultParams?: AiSamplingParamsDto;

  @ApiPropertyOptional({
    description: "项目级追加系统提示词（上限 4000 字，传 null 可清除）",
    nullable: true,
    maxLength: AI_DEFAULTS_SYSTEM_PROMPT_MAX_LENGTH,
    type: String,
  })
  @IsOptional()
  @Transform(trimStringOrNull)
  @IsString()
  @MaxLength(AI_DEFAULTS_SYSTEM_PROMPT_MAX_LENGTH)
  systemPromptAddendum?: string | null;

  @ApiPropertyOptional({
    description: "项目级锁定字段清单（锁定后文件夹与会话覆盖将被拒绝）",
    enum: AI_DEFAULTS_LOCKABLE_FIELDS,
    isArray: true,
    example: ["modelPresetId", "temperature"],
  })
  @IsOptional()
  @IsArray()
  @IsIn(AI_DEFAULTS_LOCKABLE_FIELDS, { each: true })
  lockedFields?: AiDefaultsLockableField[];
}

export class ProjectAiDefaultsViewDto {
  @ApiProperty({ description: "项目 UUID" })
  projectId: string;

  @ApiProperty({ description: "该项目是否已显式持久化 AI 默认配置" })
  configured: boolean;

  @ApiPropertyOptional({
    description: "项目默认模型预设 UUID",
    nullable: true,
    type: String,
  })
  defaultModelPresetId: string | null;

  @ApiPropertyOptional({
    description: "项目默认模型引用",
    nullable: true,
    type: String,
  })
  defaultModelRef: string | null;

  @ApiProperty({
    description: "项目默认采样参数",
    type: AiSamplingParamsDto,
  })
  defaultParams: AiSamplingParams;

  @ApiPropertyOptional({
    description: "项目级追加系统提示词",
    nullable: true,
    type: String,
  })
  systemPromptAddendum: string | null;

  @ApiProperty({
    description: "项目级锁定字段列表",
    enum: AI_DEFAULTS_LOCKABLE_FIELDS,
    isArray: true,
  })
  lockedFields: AiDefaultsLockableField[];

  @ApiPropertyOptional({
    description: "最后修改人用户 ID（integer）",
    nullable: true,
    type: Number,
  })
  updatedBy: number | null;

  @ApiPropertyOptional({
    description: "创建时间（ISO-8601；未配置则为 null）",
    nullable: true,
    type: String,
  })
  createdAt: string | null;

  @ApiPropertyOptional({
    description: "更新时间（ISO-8601；未配置则为 null）",
    nullable: true,
    type: String,
  })
  updatedAt: string | null;
}

export class AiDefaultsLayerInputDto implements AiDefaultsLayerInput {
  @ApiPropertyOptional({
    description: "模型预设 UUID",
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Transform(trimStringOrNull)
  @IsUuidShape()
  modelPresetId?: string | null;

  @ApiPropertyOptional({
    description: "模型引用（provider/model 或别名）",
    nullable: true,
    maxLength: AI_DEFAULTS_MODEL_REF_MAX_LENGTH,
    type: String,
  })
  @IsOptional()
  @Transform(trimStringOrNull)
  @IsString()
  @MaxLength(AI_DEFAULTS_MODEL_REF_MAX_LENGTH)
  modelRef?: string | null;

  @ApiPropertyOptional({
    description: "采样温度（0..2）",
    nullable: true,
    minimum: AI_DEFAULTS_TEMPERATURE_MIN,
    maximum: AI_DEFAULTS_TEMPERATURE_MAX,
    type: Number,
  })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(AI_DEFAULTS_TEMPERATURE_MIN)
  @Max(AI_DEFAULTS_TEMPERATURE_MAX)
  temperature?: number | null;

  @ApiPropertyOptional({
    description: "核采样概率上限 topP（0..1）",
    nullable: true,
    minimum: AI_DEFAULTS_TOP_P_MIN,
    maximum: AI_DEFAULTS_TOP_P_MAX,
    type: Number,
  })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(AI_DEFAULTS_TOP_P_MIN)
  @Max(AI_DEFAULTS_TOP_P_MAX)
  topP?: number | null;

  @ApiPropertyOptional({
    description: "单次输出最大 token 数（64..200000）",
    nullable: true,
    minimum: AI_DEFAULTS_MAX_TOKENS_MIN,
    maximum: AI_DEFAULTS_MAX_TOKENS_MAX,
    type: Number,
  })
  @IsOptional()
  @IsInt()
  @Min(AI_DEFAULTS_MAX_TOKENS_MIN)
  @Max(AI_DEFAULTS_MAX_TOKENS_MAX)
  maxTokens?: number | null;

  @ApiPropertyOptional({
    description: "推理深度档位",
    nullable: true,
    enum: AI_DEFAULTS_REASONING_EFFORTS,
  })
  @IsOptional()
  @IsIn(AI_DEFAULTS_REASONING_EFFORTS)
  reasoningEffort?: AiDefaultsReasoningEffort | null;

  @ApiPropertyOptional({
    description: "追加系统提示词（上限 4000 字）",
    nullable: true,
    maxLength: AI_DEFAULTS_SYSTEM_PROMPT_MAX_LENGTH,
    type: String,
  })
  @IsOptional()
  @Transform(trimStringOrNull)
  @IsString()
  @MaxLength(AI_DEFAULTS_SYSTEM_PROMPT_MAX_LENGTH)
  systemPromptAddendum?: string | null;
}

export class ResolveAiDefaultsDto {
  @ApiPropertyOptional({
    description: "可选项目 UUID；存在对应配置时自动加载项目默认与锁定策略",
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Transform(trimStringOrNull)
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional({
    description:
      "可选会话文件夹 UUID；传入时自动读取当前用户可见的文件夹默认配置并作为 folderDefaults 基线",
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Transform(trimStringOrNull)
  @IsUuidShape()
  folderId?: string | null;

  @ApiPropertyOptional({
    description: "文件夹级覆盖参数（优先于 folderId 基线）",
    nullable: true,
    type: AiDefaultsLayerInputDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => AiDefaultsLayerInputDto)
  folderDefaults?: AiDefaultsLayerInputDto | null;

  @ApiPropertyOptional({
    description: "会话级覆盖参数",
    nullable: true,
    type: AiDefaultsLayerInputDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => AiDefaultsLayerInputDto)
  sessionOverrides?: AiDefaultsLayerInputDto | null;
}

export class ResolvedAiDefaultsEffectiveDto implements ResolvedAiDefaultsEffective {
  @ApiPropertyOptional({ nullable: true, type: String })
  modelPresetId: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  modelRef: string | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  temperature: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  topP: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  maxTokens: number | null;

  @ApiPropertyOptional({
    nullable: true,
    enum: AI_DEFAULTS_REASONING_EFFORTS,
  })
  reasoningEffort: AiDefaultsReasoningEffort | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  systemPromptAddendum: string | null;
}

export class AiDefaultsFieldProvenanceDto implements AiDefaultsFieldProvenance {
  @ApiProperty({ enum: AI_DEFAULTS_PROVENANCE_SOURCES })
  source: AiDefaultsProvenanceSource;

  @ApiProperty()
  locked: boolean;
}

export class RejectedAiDefaultOverrideDto implements RejectedAiDefaultOverride {
  @ApiProperty({ enum: AI_DEFAULTS_LOCKABLE_FIELDS })
  field: AiDefaultsLockableField;

  @ApiProperty()
  reason: string;

  @ApiProperty({ enum: ["folder", "session"] })
  attemptedSource: "folder" | "session";
}

export class ResolveAiDefaultsResponseDto {
  @ApiProperty({ type: ResolvedAiDefaultsEffectiveDto })
  effective: ResolvedAiDefaultsEffectiveDto;

  @ApiProperty({
    description: "每个有效字段的来源归因与锁定状态",
    type: Object,
  })
  provenance: AiDefaultsProvenanceMap;

  @ApiProperty({
    description: "因项目锁定策略被拒绝的文件夹/会话覆盖清单",
    type: [RejectedAiDefaultOverrideDto],
  })
  rejectedOverrides: RejectedAiDefaultOverrideDto[];
}
