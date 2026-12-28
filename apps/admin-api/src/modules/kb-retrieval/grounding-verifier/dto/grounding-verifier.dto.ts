import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import {
  KB_DOC_SENSITIVITIES,
  type KbDocSensitivity,
} from "../../../knowledge-base/entities/kb-doc.entity";
import {
  GROUNDING_MAX_INLINE_SOURCES,
  GROUNDING_MAX_KB_DOC_IDS,
  GROUNDING_MAX_REPLY_CHARS,
  GROUNDING_MAX_SOURCE_CONTENT_CHARS,
  GROUNDING_MAX_SOURCE_TITLE_CHARS,
  type ConfidentialityAlertKind,
  type ConfidentialityAlertSeverity,
  type GroundingClaimStatus,
  type GroundingNumericKind,
  type GroundingSourceOrigin,
  type GroundingVerdict,
} from "../grounding-verifier.types";

/** Inline source item supplied directly in a grounding verification request. */
export class InlineGroundingSourceDto {
  @ApiPropertyOptional({
    description: "可选：来源标题（默认按序号生成）",
    maxLength: GROUNDING_MAX_SOURCE_TITLE_CHARS,
  })
  @IsOptional()
  @IsString()
  @MaxLength(GROUNDING_MAX_SOURCE_TITLE_CHARS)
  title?: string;

  @ApiProperty({
    description: "来源正文或检索片段（1..20000 字符）",
    minLength: 1,
    maxLength: GROUNDING_MAX_SOURCE_CONTENT_CHARS,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(GROUNDING_MAX_SOURCE_CONTENT_CHARS)
  content: string;

  @ApiPropertyOptional({
    description: "可选：来源文档 ID",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  docId?: string;

  @ApiPropertyOptional({
    description: "可选：来源分块 ID",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  chunkId?: string;

  @ApiPropertyOptional({
    enum: KB_DOC_SENSITIVITIES,
    description:
      "可选：敏感级（public | internal | confidential；默认 internal；confidential 在响应中自动脱敏遮罩）",
  })
  @IsOptional()
  @IsIn(KB_DOC_SENSITIVITIES as readonly string[])
  sensitivity?: KbDocSensitivity;
}

/** Request payload for `POST /api/kb-retrieval/grounding/verify`. */
export class VerifyGroundingRequestDto {
  @ApiProperty({
    description: "待校验的中英双语 Markdown 回复文本（1..20000 字符）",
    minLength: 1,
    maxLength: GROUNDING_MAX_REPLY_CHARS,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(GROUNDING_MAX_REPLY_CHARS)
  replyText: string;

  @ApiPropertyOptional({
    type: [InlineGroundingSourceDto],
    description: "可选：内联引文来源列表（最多 30 条，按序编为 [1]..[M]）",
    maxItems: GROUNDING_MAX_INLINE_SOURCES,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(GROUNDING_MAX_INLINE_SOURCES)
  @ValidateNested({ each: true })
  @Type(() => InlineGroundingSourceDto)
  sources?: InlineGroundingSourceDto[];

  @ApiPropertyOptional({
    type: [String],
    description:
      "可选：按 UUID 加载当前用户 RBAC 可见的知识库文档作为核验来源（最多 20 篇，机密文档片段在响应中强制遮罩）",
    maxItems: GROUNDING_MAX_KB_DOC_IDS,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(GROUNDING_MAX_KB_DOC_IDS)
  @IsUuidShape({ each: true })
  kbDocIds?: string[];
}

/** Suggested unreferenced source for a claim. */
export class GroundingSuggestedCitationDto {
  @ApiProperty({ description: "建议引用的 1-based 来源编号（对应 [n]）" })
  citationIndex: number;

  @ApiProperty({ type: String, nullable: true, description: "关联知识文档 ID" })
  docId: string | null;

  @ApiProperty({ description: "来源标题（已做密钥脱敏）" })
  title: string;

  @ApiProperty({ description: "该来源与主张的词项重合度得分（0..1）" })
  overlapScore: number;

  @ApiProperty({
    enum: KB_DOC_SENSITIVITIES,
    description: "来源敏感级",
  })
  sensitivity: KbDocSensitivity;

  @ApiProperty({ description: "是否触发机密级脱敏遮罩" })
  isMasked: boolean;
}

/** Numeric / identifier consistency item. */
export class GroundingNumericCheckDto {
  @ApiProperty({
    enum: ["port", "error_code", "percentage", "version", "number"],
    description: "数值/标识类别",
  })
  kind: GroundingNumericKind;

  @ApiProperty({ description: "归一化后的数值或标识值" })
  value: string;

  @ApiProperty({ description: "是否在核验来源中精确一致" })
  matched: boolean;
}

/** Claim-level grounding result. */
export class GroundingClaimItemDto {
  @ApiProperty({ description: "主张序号（从 1 递增）" })
  index: number;

  @ApiProperty({ description: "经密钥脱敏后的主张句文本" })
  text: string;

  @ApiProperty({
    type: [Number],
    description: "句子中提取到的全部 [n] 引用编号",
  })
  citationIndices: number[];

  @ApiProperty({
    type: [Number],
    description: "落在 1..sources.length 范围内的有效引用编号",
  })
  validCitations: number[];

  @ApiProperty({
    type: [Number],
    description: "越界无效的引用编号（< 1 或 > sources.length）",
  })
  brokenCitations: number[];

  @ApiProperty({
    enum: [
      "supported",
      "partially_supported",
      "unsupported",
      "broken_citation",
    ],
    description: "主张核验结论",
  })
  status: GroundingClaimStatus;

  @ApiProperty({
    description: "CJK 2-gram 与归一化拉丁词项精确/召回综合重合度（0..1）",
  })
  overlapScore: number;

  @ApiProperty({
    type: [String],
    description: "命中的归一化词项（最多 16 个）",
  })
  matchedTerms: string[];

  @ApiProperty({
    type: [GroundingNumericCheckDto],
    description: "端口/错误码/百分比/版本号等关键数值一致性校验明细",
  })
  numericChecks: GroundingNumericCheckDto[];

  @ApiProperty({ description: "是否存在关键数值或标识不一致" })
  hasNumericMismatch: boolean;

  @ApiProperty({
    type: [GroundingSuggestedCitationDto],
    description: "未引用但与该主张高度相关的建议来源（最多 3 条）",
  })
  suggestedCitations: GroundingSuggestedCitationDto[];

  @ApiProperty({ description: "判定说明" })
  reason: string;
}

/** Confidentiality / secret-exposure alert item. */
export class GroundingConfidentialityAlertDto {
  @ApiProperty({
    enum: ["confidential_verbatim_quote", "unredacted_secret"],
    description: "告警类型",
  })
  kind: ConfidentialityAlertKind;

  @ApiProperty({ enum: ["high", "critical"], description: "告警严重级别" })
  severity: ConfidentialityAlertSeverity;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: "关联主张序号（若来自代码块或整段文本则为 null）",
  })
  claimIndex: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: "关联机密来源编号（仅 confidential_verbatim_quote 有值）",
  })
  sourceIndex: number | null;

  @ApiProperty({ type: String, nullable: true, description: "关联文档 ID" })
  docId: string | null;

  @ApiProperty({ type: String, nullable: true, description: "关联来源标题" })
  sourceTitle: string | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: "连续原句重合字符数（仅 confidential_verbatim_quote 有值）",
  })
  matchedLength: number | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      "脱敏后预览（仅 unredacted_secret 有值，机密文档告警恒为 null）",
  })
  redactedPreview: string | null;

  @ApiProperty({ description: "告警说明（不含任何机密原文或明文凭据）" })
  message: string;
}

/** Sanitized source summary returned with the verification report. */
export class GroundingSourceSummaryDto {
  @ApiProperty({ description: "1-based 引用编号（对应回复中的 [n]）" })
  citationIndex: number;

  @ApiProperty({ enum: ["inline", "kb_doc"], description: "来源渠道" })
  origin: GroundingSourceOrigin;

  @ApiProperty({ type: String, nullable: true, description: "知识文档 ID" })
  docId: string | null;

  @ApiProperty({ type: String, nullable: true, description: "分块 ID" })
  chunkId: string | null;

  @ApiProperty({ description: "来源标题（已脱敏）" })
  title: string;

  @ApiProperty({ enum: KB_DOC_SENSITIVITIES, description: "敏感级" })
  sensitivity: KbDocSensitivity;

  @ApiProperty({
    description: "是否已触发机密级遮罩（sensitivity=confidential 时恒为 true）",
  })
  isMasked: boolean;

  @ApiProperty({
    description:
      "安全摘要片段（≤240 字符，已做密钥脱敏；confidential 来源恒返回脱敏占位文本）",
  })
  snippet: string;

  @ApiProperty({ description: "被主张引用的次数" })
  citedByCount: number;
}

/** Full grounding verification report returned by `POST /api/kb-retrieval/grounding/verify`. */
export class VerifyGroundingResponseDto {
  @ApiProperty({ description: "整体忠实度评分（0..100）" })
  faithfulnessScore: number;

  @ApiProperty({ description: "包含内联 [n] 引用的主张占比（0..100）" })
  citationCoveragePct: number;

  @ApiProperty({
    enum: ["grounded", "needs_review", "hallucination_risk"],
    description: "整体核验结论",
  })
  verdict: GroundingVerdict;

  @ApiProperty({ description: "提取到的可核验主张总数" })
  totalClaims: number;

  @ApiProperty({ description: "含有效或显式引用的主张数量" })
  citedClaimCount: number;

  @ApiProperty({ description: "判定为 supported 的主张数" })
  supportedCount: number;

  @ApiProperty({ description: "判定为 partially_supported 的主张数" })
  partiallySupportedCount: number;

  @ApiProperty({ description: "判定为 unsupported 的主张数" })
  unsupportedCount: number;

  @ApiProperty({ description: "判定为 broken_citation 的主张数" })
  brokenCitationCount: number;

  @ApiProperty({
    description: "因不存在、已归档或无 RBAC 可见权限而被跳过的 kbDocIds 数量",
  })
  skippedKbDocCount: number;

  @ApiProperty({ description: "因机密级敏感度而被脱敏遮罩的来源数量" })
  maskedSourceCount: number;

  @ApiProperty({
    type: [GroundingClaimItemDto],
    description: "逐条主张核验明细",
  })
  claims: GroundingClaimItemDto[];

  @ApiProperty({
    type: [GroundingSourceSummaryDto],
    description: "参与核验的来源摘要列表（机密来源已遮罩）",
  })
  sources: GroundingSourceSummaryDto[];

  @ApiProperty({
    type: [GroundingConfidentialityAlertDto],
    description: "机密原文复述或明文密钥外泄告警列表",
  })
  confidentialityAlerts: GroundingConfidentialityAlertDto[];

  @ApiProperty({ description: "核验完成时间（ISO-8601）" })
  verifiedAt: string;
}
