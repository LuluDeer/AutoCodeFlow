import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";
import {
  MASKING_CATEGORY_ACTIONS,
  MASKING_GLOSSARY_ACTIONS,
  MASKING_MAX_ALLOWLIST_PATTERNS,
  MASKING_MAX_GLOSSARY_ENTRIES,
  MASKING_MAX_REPLACEMENTS_PER_REQUEST,
  MASKING_MIN_REPLACEMENTS_PER_REQUEST,
  MASKING_MODES,
  type MaskingCategoryAction,
  type MaskingGlossaryAction,
  type MaskingMode,
  type MaskingStatBucket,
} from "./masking.types";

/** 6 类内置 PII / 密钥的逐项动作配置 DTO。 */
export class MaskingCategoryPolicyDto {
  @ApiProperty({
    enum: [...MASKING_CATEGORY_ACTIONS],
    description: "密钥 / 凭据（API Key、JWT、PEM 私钥、DSN 密码、Bearer 等）",
  })
  @IsIn(MASKING_CATEGORY_ACTIONS)
  secret: MaskingCategoryAction;

  @ApiProperty({
    enum: [...MASKING_CATEGORY_ACTIONS],
    description: "电子邮箱地址",
  })
  @IsIn(MASKING_CATEGORY_ACTIONS)
  email: MaskingCategoryAction;

  @ApiProperty({
    enum: [...MASKING_CATEGORY_ACTIONS],
    description: "中国大陆手机号与国际 E.164 电话号码",
  })
  @IsIn(MASKING_CATEGORY_ACTIONS)
  phone: MaskingCategoryAction;

  @ApiProperty({
    enum: [...MASKING_CATEGORY_ACTIONS],
    description: "中国大陆 18 位身份证号（含 GB 11643-1999 校验码核验）",
  })
  @IsIn(MASKING_CATEGORY_ACTIONS)
  cnId: MaskingCategoryAction;

  @ApiProperty({
    enum: [...MASKING_CATEGORY_ACTIONS],
    description: "银行卡号（含 IIN 前缀与 Luhn 校验）",
  })
  @IsIn(MASKING_CATEGORY_ACTIONS)
  bankCard: MaskingCategoryAction;

  @ApiProperty({
    enum: [...MASKING_CATEGORY_ACTIONS],
    description: "企业私有内网 IPv4 与 CIDR（RFC 1918 / CGNAT / 链路本地）",
  })
  @IsIn(MASKING_CATEGORY_ACTIONS)
  privateIp: MaskingCategoryAction;
}

/** 局部覆盖的类别配置（供预览沙箱 policyOverride 使用）。 */
export class PartialMaskingCategoryPolicyDto {
  @ApiPropertyOptional({ enum: [...MASKING_CATEGORY_ACTIONS] })
  @IsOptional()
  @IsIn(MASKING_CATEGORY_ACTIONS)
  secret?: MaskingCategoryAction;

  @ApiPropertyOptional({ enum: [...MASKING_CATEGORY_ACTIONS] })
  @IsOptional()
  @IsIn(MASKING_CATEGORY_ACTIONS)
  email?: MaskingCategoryAction;

  @ApiPropertyOptional({ enum: [...MASKING_CATEGORY_ACTIONS] })
  @IsOptional()
  @IsIn(MASKING_CATEGORY_ACTIONS)
  phone?: MaskingCategoryAction;

  @ApiPropertyOptional({ enum: [...MASKING_CATEGORY_ACTIONS] })
  @IsOptional()
  @IsIn(MASKING_CATEGORY_ACTIONS)
  cnId?: MaskingCategoryAction;

  @ApiPropertyOptional({ enum: [...MASKING_CATEGORY_ACTIONS] })
  @IsOptional()
  @IsIn(MASKING_CATEGORY_ACTIONS)
  bankCard?: MaskingCategoryAction;

  @ApiPropertyOptional({ enum: [...MASKING_CATEGORY_ACTIONS] })
  @IsOptional()
  @IsIn(MASKING_CATEGORY_ACTIONS)
  privateIp?: MaskingCategoryAction;
}

/** 自定义企业术语表条目 DTO。 */
export class MaskingGlossaryEntryDto {
  @ApiProperty({
    description: "敏感企业术语 / 内部项目代号 / 客户名称（2–120 字符）",
    minLength: 2,
    maxLength: 120,
  })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  term: string;

  @ApiPropertyOptional({
    description:
      "可选：自定义占位符前缀（仅字母/数字/下划线，默认 TERM → [ACF_TERM_1]）",
    maxLength: 24,
  })
  @IsOptional()
  @IsString()
  @MaxLength(24)
  @Matches(/^[A-Za-z0-9_-]*$/, {
    message: "replacementPrefix 仅允许字母、数字、下划线或连字符",
  })
  replacementPrefix?: string;

  @ApiProperty({
    enum: [...MASKING_GLOSSARY_ACTIONS],
    description: "命中动作：mask（可逆替换）或 block（阻断请求）",
  })
  @IsIn(MASKING_GLOSSARY_ACTIONS)
  action: MaskingGlossaryAction;
}

/** PUT /ai/llm-gateway/masking-policy 请求体。 */
export class UpdateMaskingPolicyDto {
  @ApiProperty({ description: "是否启用网关出站脱敏与入站透明还原" })
  @IsBoolean()
  enabled: boolean;

  @ApiProperty({
    enum: [...MASKING_MODES],
    description:
      "全局执行模式：mask（按类别执行可逆脱敏/阻断）、warn（仅观测统计不改写）、block（零信任阻断）",
  })
  @IsIn(MASKING_MODES)
  mode: MaskingMode;

  @ApiProperty({
    type: MaskingCategoryPolicyDto,
    description: "各类别独立策略（mask / warn / block / off）",
  })
  @ValidateNested()
  @Type(() => MaskingCategoryPolicyDto)
  categories: MaskingCategoryPolicyDto;

  @ApiPropertyOptional({
    type: [MaskingGlossaryEntryDto],
    maxItems: MASKING_MAX_GLOSSARY_ENTRIES,
    description: "自定义企业敏感术语表（项目代号、客户名、内部系统名）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MASKING_MAX_GLOSSARY_ENTRIES)
  @ValidateNested({ each: true })
  @Type(() => MaskingGlossaryEntryDto)
  customGlossary?: MaskingGlossaryEntryDto[];

  @ApiPropertyOptional({
    type: [String],
    maxItems: MASKING_MAX_ALLOWLIST_PATTERNS,
    description:
      "白名单放行模式（字面量、通配符如 *@example.com / 10.0.* 或安全正则 /.../i）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MASKING_MAX_ALLOWLIST_PATTERNS)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  allowlistPatterns?: string[];

  @ApiPropertyOptional({
    type: Number,
    minimum: MASKING_MIN_REPLACEMENTS_PER_REQUEST,
    maximum: MASKING_MAX_REPLACEMENTS_PER_REQUEST,
    description: "单次请求允许生成的最大唯一占位符数量（默认 200）",
  })
  @IsOptional()
  @IsInt()
  @Min(MASKING_MIN_REPLACEMENTS_PER_REQUEST)
  @Max(MASKING_MAX_REPLACEMENTS_PER_REQUEST)
  maxReplacementsPerRequest?: number;
}

/** 预览沙箱可选策略覆盖 DTO（不落库、不影响线上流量）。 */
export class MaskingPolicyOverrideDto {
  @ApiPropertyOptional({ description: "临时覆盖 enabled 开关" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ enum: [...MASKING_MODES] })
  @IsOptional()
  @IsIn(MASKING_MODES)
  mode?: MaskingMode;

  @ApiPropertyOptional({ type: PartialMaskingCategoryPolicyDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => PartialMaskingCategoryPolicyDto)
  categories?: PartialMaskingCategoryPolicyDto;

  @ApiPropertyOptional({
    type: [MaskingGlossaryEntryDto],
    maxItems: MASKING_MAX_GLOSSARY_ENTRIES,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MASKING_MAX_GLOSSARY_ENTRIES)
  @ValidateNested({ each: true })
  @Type(() => MaskingGlossaryEntryDto)
  customGlossary?: MaskingGlossaryEntryDto[];

  @ApiPropertyOptional({
    type: [String],
    maxItems: MASKING_MAX_ALLOWLIST_PATTERNS,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MASKING_MAX_ALLOWLIST_PATTERNS)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  allowlistPatterns?: string[];

  @ApiPropertyOptional({
    type: Number,
    minimum: MASKING_MIN_REPLACEMENTS_PER_REQUEST,
    maximum: MASKING_MAX_REPLACEMENTS_PER_REQUEST,
  })
  @IsOptional()
  @IsInt()
  @Min(MASKING_MIN_REPLACEMENTS_PER_REQUEST)
  @Max(MASKING_MAX_REPLACEMENTS_PER_REQUEST)
  maxReplacementsPerRequest?: number;
}

/** POST /ai/llm-gateway/masking-policy/preview 请求体（实时 Try Masking 沙箱）。 */
export class MaskingPreviewRequestDto {
  @ApiProperty({
    description:
      "待演练的出站 Prompt 样本文本（仅内存即时计算，不落库不写日志）",
    maxLength: 65536,
  })
  @IsString()
  @MaxLength(65536)
  sampleText: string;

  @ApiPropertyOptional({
    description:
      "可选：模拟上游 LLM 回复文本（包含占位符，用于验证入站还原；缺省则直接回环还原 maskedOutbound）",
    maxLength: 65536,
  })
  @IsOptional()
  @IsString()
  @MaxLength(65536)
  sampleAssistantReply?: string;

  @ApiPropertyOptional({
    type: MaskingPolicyOverrideDto,
    description: "可选：未保存草稿策略覆盖，用于在落库前实时试跑效果",
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => MaskingPolicyOverrideDto)
  policyOverride?: MaskingPolicyOverrideDto;
}

/** 脱敏统计响应 DTO（仅含类别计数与策略指纹，零明文）。 */
export class MaskingStatsDto {
  @ApiProperty({ description: "各类别总命中次数" })
  hitsByCategory: Record<MaskingStatBucket, number>;

  @ApiProperty({ description: "各类别已替换为占位符次数" })
  maskedByCategory: Record<MaskingStatBucket, number>;

  @ApiProperty({ description: "各类别仅告警记录次数" })
  warnedByCategory: Record<MaskingStatBucket, number>;

  @ApiProperty({ description: "各类别触发阻断次数" })
  blockedByCategory: Record<MaskingStatBucket, number>;

  @ApiProperty({ description: "本请求生成的唯一占位符数量" })
  uniqueTokenCount: number;

  @ApiProperty({ description: "总命中次数" })
  totalHits: number;

  @ApiProperty({ description: "总替换次数" })
  totalMasked: number;

  @ApiProperty({ description: "总告警次数" })
  totalWarned: number;

  @ApiProperty({ description: "总阻断次数" })
  totalBlocked: number;

  @ApiProperty({ description: "是否触及单次请求最大替换上限" })
  limitReached: boolean;

  @ApiProperty({ description: "生效策略 SHA-256 指纹" })
  policyFingerprint: string;
}

/** GET/PUT /ai/llm-gateway/masking-policy 响应视图。 */
export class MaskingPolicyViewDto {
  @ApiProperty()
  enabled: boolean;

  @ApiProperty({ enum: [...MASKING_MODES] })
  mode: MaskingMode;

  @ApiProperty({ type: MaskingCategoryPolicyDto })
  categories: MaskingCategoryPolicyDto;

  @ApiProperty({ type: [MaskingGlossaryEntryDto] })
  customGlossary: MaskingGlossaryEntryDto[];

  @ApiProperty({ type: [String] })
  allowlistPatterns: string[];

  @ApiProperty()
  maxReplacementsPerRequest: number;

  @ApiProperty({ description: "规范化策略 SHA-256 指纹" })
  policyFingerprint: string;
}

/** POST /ai/llm-gateway/masking-policy/preview 响应视图。 */
export class MaskingPreviewResponseDto {
  @ApiProperty({
    description: "实际发送给外部上游 LLM 的出站脱敏结果（阻断时为空串）",
  })
  maskedOutbound: string;

  @ApiProperty({ description: "入站还原后的最终呈现结果（阻断时为空串）" })
  restoredInbound: string;

  @ApiProperty({
    type: MaskingStatsDto,
    description: "仅含类别计数与策略指纹的脱敏统计",
  })
  stats: MaskingStatsDto;

  @ApiProperty({ description: "本次演练是否被策略阻断" })
  blocked: boolean;

  @ApiPropertyOptional({ description: "阻断原因（仅含类别名称，不含明文）" })
  blockedReason?: string;

  @ApiProperty({ description: "生效策略 SHA-256 指纹" })
  policyFingerprint: string;
}
