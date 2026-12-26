import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from "class-validator";
import {
  COGNITIVE_MODEL_SLOTS,
  COGNITIVE_REASONING_EFFORTS,
  COGNITIVE_SLOT_CATEGORIES,
  COGNITIVE_SLOT_STRATEGIES,
  DEFAULT_AUXILIARY_STRATEGIES,
  MAX_MODEL_NAME_LENGTH,
  type CognitiveModelSlot,
  type CognitiveReasoningEffort,
  type CognitiveSlotCategory,
  type CognitiveSlotSafetyFloor,
  type CognitiveSlotStrategy,
  type DefaultAuxiliaryStrategy,
  type ResolvedCognitiveSlotSource,
  type ResolvedCognitiveTargetKind,
} from "../cognitive-profiles.types";

/** 单个认知/辅助模型槽位的路由策略 DTO。 */
export class CognitiveSlotPolicyDto {
  @ApiProperty({
    enum: [...COGNITIVE_SLOT_STRATEGIES],
    description:
      "路由策略：primary（跟随主模型）、default_auxiliary（共享默认辅助模型）、alias（指向网关别名）、explicit（显式 provider/model）",
  })
  @IsIn(COGNITIVE_SLOT_STRATEGIES)
  strategy: CognitiveSlotStrategy;

  @ApiPropertyOptional({
    description:
      "网关稳定别名键（仅 strategy=alias 时必填，如 fast / balanced / reasoning）",
    maxLength: 64,
    example: "fast",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  aliasKey?: string;

  @ApiPropertyOptional({
    description:
      "注册表 Provider ID（strategy=explicit 时使用，如 openai / qwen）",
    maxLength: 64,
    example: "openai",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  providerId?: string;

  @ApiPropertyOptional({
    description:
      "具体模型名（strategy=explicit 时必填，亦支持直接传 provider:model 或 provider/model 由服务端规范化）",
    maxLength: MAX_MODEL_NAME_LENGTH,
    example: "gpt-4.1-mini",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_MODEL_NAME_LENGTH)
  model?: string;

  @ApiPropertyOptional({
    enum: [...COGNITIVE_REASONING_EFFORTS],
    description: "可选推理强度提示（low / medium / high）",
  })
  @IsOptional()
  @IsIn(COGNITIVE_REASONING_EFFORTS)
  reasoningEffort?: CognitiveReasoningEffort;

  @ApiPropertyOptional({
    description:
      "显式降级放行开关（对 auto_review 等带安全底线的槽位，设为 true 才允许偏离 primary）",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  allowDowngrade?: boolean;
}

/** 组织级默认辅助模型目标（供 default_auxiliary 策略共享）。 */
export class DefaultAuxiliaryTargetDto {
  @ApiProperty({
    enum: [...DEFAULT_AUXILIARY_STRATEGIES],
    description:
      "默认辅助模型的落地方式：alias（推荐，默认 fast）/ explicit（显式 provider:model）/ primary（直接跟随主模型）",
  })
  @IsIn(DEFAULT_AUXILIARY_STRATEGIES)
  strategy: DefaultAuxiliaryStrategy;

  @ApiPropertyOptional({
    description: "网关稳定别名键（strategy=alias 时必填，默认 fast）",
    maxLength: 64,
    example: "fast",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  aliasKey?: string;

  @ApiPropertyOptional({
    description: "注册表 Provider ID（strategy=explicit 时使用）",
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  providerId?: string;

  @ApiPropertyOptional({
    description: "具体模型名（strategy=explicit 时必填，可传 provider:model）",
    maxLength: MAX_MODEL_NAME_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_MODEL_NAME_LENGTH)
  model?: string;

  @ApiPropertyOptional({
    enum: [...COGNITIVE_REASONING_EFFORTS],
    description: "默认辅助模型的缺省推理强度（默认 low）",
  })
  @IsOptional()
  @IsIn(COGNITIVE_REASONING_EFFORTS)
  reasoningEffort?: CognitiveReasoningEffort;
}

/**
 * 9 个封闭槽位的局部映射 DTO。
 *
 * 逐项显式声明而非裸 Record，以严格兼容全局 `ValidationPipe(whitelist + forbidNonWhitelisted)`
 * 并在校验层直接拒绝未知槽位名与非法嵌套字段。
 */
export class CognitiveSlotPolicyMapDto {
  @ApiPropertyOptional({ type: () => CognitiveSlotPolicyDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CognitiveSlotPolicyDto)
  planner?: CognitiveSlotPolicyDto;

  @ApiPropertyOptional({ type: () => CognitiveSlotPolicyDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CognitiveSlotPolicyDto)
  executor?: CognitiveSlotPolicyDto;

  @ApiPropertyOptional({ type: () => CognitiveSlotPolicyDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CognitiveSlotPolicyDto)
  reasoning_coding?: CognitiveSlotPolicyDto;

  @ApiPropertyOptional({ type: () => CognitiveSlotPolicyDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CognitiveSlotPolicyDto)
  multimodal?: CognitiveSlotPolicyDto;

  @ApiPropertyOptional({ type: () => CognitiveSlotPolicyDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CognitiveSlotPolicyDto)
  verifier?: CognitiveSlotPolicyDto;

  @ApiPropertyOptional({ type: () => CognitiveSlotPolicyDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CognitiveSlotPolicyDto)
  compaction?: CognitiveSlotPolicyDto;

  @ApiPropertyOptional({ type: () => CognitiveSlotPolicyDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CognitiveSlotPolicyDto)
  session_title?: CognitiveSlotPolicyDto;

  @ApiPropertyOptional({ type: () => CognitiveSlotPolicyDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CognitiveSlotPolicyDto)
  timeline_summary?: CognitiveSlotPolicyDto;

  @ApiPropertyOptional({ type: () => CognitiveSlotPolicyDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CognitiveSlotPolicyDto)
  auto_review?: CognitiveSlotPolicyDto;
}

/** `PUT /ai/cognitive-profiles` 请求体 DTO。 */
export class UpdateCognitiveProfilesDto {
  @ApiPropertyOptional({
    type: () => DefaultAuxiliaryTargetDto,
    description: "更新组织级默认辅助模型落点（缺省保持现有配置）",
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => DefaultAuxiliaryTargetDto)
  defaultAuxiliary?: DefaultAuxiliaryTargetDto;

  @ApiPropertyOptional({
    type: () => CognitiveSlotPolicyMapDto,
    description:
      "按槽位更新路由策略（传入的槽位整条替换，未传入的保持现有配置）",
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => CognitiveSlotPolicyMapDto)
  slots?: CognitiveSlotPolicyMapDto;

  @ApiPropertyOptional({
    description: "设为 true 时先恢复安全默认基线，再叠加本次提交的字段",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  resetToDefaults?: boolean;
}

/** `POST /ai/cognitive-profiles/resolve` Dry-run 槽位解析请求体 DTO。 */
export class ResolveCognitiveSlotDto {
  @ApiProperty({
    enum: [...COGNITIVE_MODEL_SLOTS],
    description: "待解析的认知角色 / 辅助任务槽位",
    example: "session_title",
  })
  @IsIn(COGNITIVE_MODEL_SLOTS)
  slot: CognitiveModelSlot;

  @ApiPropertyOptional({
    description:
      "当前会话/任务的主模型引用（支持 provider:model、provider/model#effort 或裸模型名；留空时尝试读取平台默认主路由）",
    maxLength: 200,
    example: "openai:gpt-5",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  primaryModelRef?: string;

  @ApiPropertyOptional({
    type: () => CognitiveSlotPolicyMapDto,
    description:
      "可选员工级 / 岗位级槽位覆盖（优先级高于组织策略，仍受安全底线约束）",
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => CognitiveSlotPolicyMapDto)
  employeeProfileOverrides?: CognitiveSlotPolicyMapDto;

  @ApiPropertyOptional({
    type: () => DefaultAuxiliaryTargetDto,
    description: "可选未保存的默认辅助目标覆盖，用于保存前演练预览（不落库）",
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => DefaultAuxiliaryTargetDto)
  defaultAuxiliaryOverride?: DefaultAuxiliaryTargetDto;
}

// ── Swagger 响应契约 DTO ──────────────────────────────────────────────────

export class CognitiveSlotDescriptorDto {
  @ApiProperty({ enum: [...COGNITIVE_MODEL_SLOTS] })
  slot: CognitiveModelSlot;

  @ApiProperty({ enum: [...COGNITIVE_SLOT_CATEGORIES] })
  category: CognitiveSlotCategory;

  @ApiProperty()
  label: string;

  @ApiProperty()
  description: string;

  @ApiProperty({ enum: ["primary_unless_explicit_downgrade", "none"] })
  safetyFloor: CognitiveSlotSafetyFloor;

  @ApiProperty({ type: () => CognitiveSlotPolicyDto })
  defaultPolicy: CognitiveSlotPolicyDto;
}

export class CognitiveProfilesSlotsSnapshotDto {
  @ApiProperty({ type: () => CognitiveSlotPolicyDto })
  planner: CognitiveSlotPolicyDto;

  @ApiProperty({ type: () => CognitiveSlotPolicyDto })
  executor: CognitiveSlotPolicyDto;

  @ApiProperty({ type: () => CognitiveSlotPolicyDto })
  reasoning_coding: CognitiveSlotPolicyDto;

  @ApiProperty({ type: () => CognitiveSlotPolicyDto })
  multimodal: CognitiveSlotPolicyDto;

  @ApiProperty({ type: () => CognitiveSlotPolicyDto })
  verifier: CognitiveSlotPolicyDto;

  @ApiProperty({ type: () => CognitiveSlotPolicyDto })
  compaction: CognitiveSlotPolicyDto;

  @ApiProperty({ type: () => CognitiveSlotPolicyDto })
  session_title: CognitiveSlotPolicyDto;

  @ApiProperty({ type: () => CognitiveSlotPolicyDto })
  timeline_summary: CognitiveSlotPolicyDto;

  @ApiProperty({ type: () => CognitiveSlotPolicyDto })
  auto_review: CognitiveSlotPolicyDto;
}

export class CognitiveProfilesConfigDto {
  @ApiProperty({ example: 1 })
  version: number;

  @ApiProperty({ type: () => DefaultAuxiliaryTargetDto })
  defaultAuxiliary: DefaultAuxiliaryTargetDto;

  @ApiProperty({ type: () => CognitiveProfilesSlotsSnapshotDto })
  slots: CognitiveProfilesSlotsSnapshotDto;
}

export class CognitiveProfilesSafetyDefaultsDto {
  @ApiProperty({
    type: [String],
    enum: [...COGNITIVE_MODEL_SLOTS],
    example: ["auto_review"],
  })
  safetyFloorSlots: CognitiveModelSlot[];

  @ApiProperty({ example: true })
  autoReviewRequiresExplicitDowngrade: boolean;

  @ApiProperty({ type: [String], example: ["fast", "balanced", "reasoning"] })
  standardAliases: string[];

  @ApiProperty({ type: () => CognitiveProfilesConfigDto })
  defaults: CognitiveProfilesConfigDto;
}

export class CognitiveAliasTargetDto {
  @ApiProperty({ example: "qwen" })
  providerId: string;

  @ApiProperty({ example: "qwen-turbo" })
  model: string;
}

export class CognitiveProfilesViewResponseDto {
  @ApiProperty({ type: () => CognitiveProfilesConfigDto })
  config: CognitiveProfilesConfigDto;

  @ApiProperty({
    description: "当前规范化配置的 SHA-256 指纹（16 位十六进制）",
    example: "a1b2c3d4e5f60718",
  })
  configFingerprint: string;

  @ApiProperty({ type: () => [CognitiveSlotDescriptorDto] })
  slots: CognitiveSlotDescriptorDto[];

  @ApiProperty({ type: () => CognitiveProfilesSafetyDefaultsDto })
  safetyDefaults: CognitiveProfilesSafetyDefaultsDto;

  @ApiProperty({
    description:
      "当前 llmGateway.aliases 已配置的稳定别名映射只读视图（不含密钥）",
    type: "object",
    additionalProperties: {
      type: "object",
      properties: {
        providerId: { type: "string" },
        model: { type: "string" },
      },
    },
  })
  configuredAliases: Record<string, CognitiveAliasTargetDto>;
}

export class ResolvedCognitiveSlotResponseDto {
  @ApiProperty({ enum: [...COGNITIVE_MODEL_SLOTS] })
  slot: CognitiveModelSlot;

  @ApiProperty({
    enum: [
      "employee_override",
      "org_slot_policy",
      "default_slot_policy",
      "safety_floor",
    ],
  })
  source: ResolvedCognitiveSlotSource;

  @ApiProperty({ enum: [...COGNITIVE_SLOT_STRATEGIES] })
  configuredStrategy: CognitiveSlotStrategy;

  @ApiProperty({ enum: [...COGNITIVE_SLOT_STRATEGIES] })
  effectiveStrategy: CognitiveSlotStrategy;

  @ApiProperty({ enum: ["primary", "alias", "explicit"] })
  resolvedTargetKind: ResolvedCognitiveTargetKind;

  @ApiProperty({ type: String, nullable: true })
  providerId: string | null;

  @ApiProperty({ type: String, nullable: true })
  model: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "规范化 provider:model 引用（或裸 model）",
  })
  modelRef: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "兼容 AiService 的 provider/model[#effort] 引用",
  })
  providerRef: string | null;

  @ApiProperty({ type: String, nullable: true })
  aliasKey: string | null;

  @ApiProperty({
    type: String,
    enum: [...COGNITIVE_REASONING_EFFORTS],
    nullable: true,
  })
  reasoningEffort: CognitiveReasoningEffort | null;

  @ApiProperty({
    description: "是否因安全底线（如 auto_review 禁止静默降级）拦截了降级策略",
  })
  safetyFloorEnforced: boolean;

  @ApiProperty({ description: "当前生效策略是否显式声明允许降级" })
  allowDowngrade: boolean;

  @ApiProperty({
    description: "目标不可用或未配置时是否触发了安全回落至 primary",
  })
  fallbackTriggered: boolean;

  @ApiProperty({ type: String, nullable: true })
  fallbackReason: string | null;

  @ApiProperty({ type: [String] })
  notes: string[];

  @ApiProperty({ description: "解析时生效配置的 SHA-256 指纹" })
  configFingerprint: string;
}
