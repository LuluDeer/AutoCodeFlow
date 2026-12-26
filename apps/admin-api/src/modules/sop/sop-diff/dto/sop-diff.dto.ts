import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, MaxLength } from "class-validator";

export const SOP_DIFF_KINDS = ["added", "removed", "changed"] as const;
export type SopDiffKind = (typeof SOP_DIFF_KINDS)[number];

export const SOP_RISK_SEVERITIES = ["high", "medium", "info"] as const;
export type SopRiskSeverity = (typeof SOP_RISK_SEVERITIES)[number];

export const SOP_HIGHEST_RISK_LEVELS = [
  "high",
  "medium",
  "info",
  "none",
] as const;
export type SopHighestRiskLevel = (typeof SOP_HIGHEST_RISK_LEVELS)[number];

export const SOP_LINE_DIFF_TYPES = ["context", "add", "remove"] as const;
export type SopLineDiffType = (typeof SOP_LINE_DIFF_TYPES)[number];

/**
 * GET /api/sops/:sopId/diff 查询参数。
 */
export class SopVersionDiffQueryDto {
  @ApiPropertyOptional({
    description:
      "基准版本号（如 1.0.0，支持 draft；缺省时取 toVersion 的上一版本）",
    example: "1.0.0",
    maxLength: 32,
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  fromVersion?: string;

  @ApiPropertyOptional({
    description: "目标版本号（如 1.1.0，支持 draft；缺省时取最新版本）",
    example: "1.1.0",
    maxLength: 32,
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  toVersion?: string;
}

/**
 * POST /api/sops/diff-preview 请求体（草稿实时对比，零落库）。
 */
export class SopDiffPreviewRequestDto {
  @ApiProperty({
    description: "基准版本的完整 SOP Markdown（可含 YAML front-matter）",
    maxLength: 500_000,
  })
  @IsString()
  @MaxLength(500_000)
  baseMarkdown: string;

  @ApiProperty({
    description: "目标草稿的完整 SOP Markdown（可含 YAML front-matter）",
    maxLength: 500_000,
  })
  @IsString()
  @MaxLength(500_000)
  targetMarkdown: string;

  @ApiPropertyOptional({
    description: "基准版本展示标签（默认 base）",
    example: "1.0.0",
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  baseVersionLabel?: string;

  @ApiPropertyOptional({
    description: "目标版本展示标签（默认 draft）",
    example: "draft",
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  targetVersionLabel?: string;
}

export class SopDiffVersionMetaDto {
  @ApiProperty({
    nullable: true,
    type: String,
    description: "版本号标签（如 1.0.0 / draft；无历史基准时为 null）",
  })
  version: string | null;

  @ApiProperty({
    description:
      "版本状态（published / draft / deprecated / initial / preview）",
    example: "published",
  })
  status: string;

  @ApiProperty({
    nullable: true,
    type: String,
    description: "版本发布或更新时间（ISO 8601；纯预览或空基准时为 null）",
  })
  updatedAt: string | null;

  @ApiProperty({ description: "该版本完整 Markdown 的总行数" })
  lineCount: number;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "版本内容 sha256 哈希（若可用）",
  })
  contentHash?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "发布者标识（若为已发布快照）",
  })
  publishedBy?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "版本变更说明（若为已发布快照）",
  })
  changelog?: string | null;
}

export class SopFrontmatterDiffItemDto {
  @ApiProperty({
    description:
      "扁平化后的 front-matter 键路径（如 constraints.maxDurationSec）",
    example: "constraints.maxDurationSec",
  })
  key: string;

  @ApiProperty({
    enum: SOP_DIFF_KINDS,
    description: "变更类型：added | removed | changed",
  })
  kind: SopDiffKind;

  @ApiPropertyOptional({
    description: "变更前的值（added 时省略）",
  })
  before?: unknown;

  @ApiPropertyOptional({
    description: "变更后的值（removed 时省略）",
  })
  after?: unknown;
}

export class SopStepDiffItemDto {
  @ApiProperty({
    enum: SOP_DIFF_KINDS,
    description: "步骤变更类型：added | removed | changed",
  })
  kind: SopDiffKind;

  @ApiPropertyOptional({
    description: "目标版本中的步骤序号（1-based；removed 时省略）",
  })
  stepNumber?: number;

  @ApiPropertyOptional({
    description: "基准版本中的步骤序号（1-based；added 时省略）",
  })
  beforeStepNumber?: number;

  @ApiPropertyOptional({
    description: "变更前的步骤摘要（added 时省略）",
  })
  before?: string;

  @ApiPropertyOptional({
    description: "变更后的步骤摘要（removed 时省略）",
  })
  after?: string;
}

export class SopRiskAlertDto {
  @ApiProperty({
    enum: SOP_RISK_SEVERITIES,
    description: "风险等级：high | medium | info",
  })
  severity: SopRiskSeverity;

  @ApiProperty({
    description: "机器可读安全告警码",
    example: "CAPABILITY_PRIVILEGE_ESCALATION",
  })
  code: string;

  @ApiProperty({ description: "中文风险说明" })
  messageZh: string;

  @ApiProperty({ description: "英文风险说明" })
  messageEn: string;

  @ApiPropertyOptional({
    description: "触发告警的字段路径或正文区域",
    example: "capabilities",
  })
  field?: string;

  @ApiPropertyOptional({
    description: "触发告警的截断证据摘要",
  })
  evidence?: string;
}

export class SopLineDiffEntryDto {
  @ApiProperty({
    enum: SOP_LINE_DIFF_TYPES,
    description: "行差异类型：context | add | remove",
  })
  type: SopLineDiffType;

  @ApiProperty({ description: "该行文本内容" })
  text: string;

  @ApiPropertyOptional({
    description: "基准文档中的 1-based 行号（add 行省略）",
  })
  baseLineNo?: number;

  @ApiPropertyOptional({
    description: "目标文档中的 1-based 行号（remove 行省略）",
  })
  targetLineNo?: number;
}

export class SopLineDiffHunkDto {
  @ApiProperty({ description: "本 hunk 在基准文档的起始行号（空基准为 0）" })
  baseStart: number;

  @ApiProperty({ description: "本 hunk 在目标文档的起始行号（空目标为 0）" })
  targetStart: number;

  @ApiProperty({
    type: [SopLineDiffEntryDto],
    description: "本 hunk 内的上下文与增删行列表",
  })
  lines: SopLineDiffEntryDto[];
}

export class SopLineDiffDto {
  @ApiProperty({ description: "新增总行数" })
  addedLines: number;

  @ApiProperty({ description: "删除总行数" })
  removedLines: number;

  @ApiProperty({ description: "未变更总行数" })
  unchangedLines: number;

  @ApiProperty({
    type: [SopLineDiffHunkDto],
    description: "合并上下文后的差异块列表",
  })
  hunks: SopLineDiffHunkDto[];
}

export class SopDiffResponseDto {
  @ApiPropertyOptional({
    format: "uuid",
    description: "SOP ID（版本对比端点返回，纯预览端点省略）",
  })
  sopId?: string;

  @ApiPropertyOptional({
    description: "SOP slug（版本对比端点返回，纯预览端点省略）",
  })
  slug?: string;

  @ApiProperty({ description: "两个版本之间是否存在实质变更" })
  hasChanges: boolean;

  @ApiProperty({
    enum: SOP_HIGHEST_RISK_LEVELS,
    description: "本次变更检测到的最高风险等级：high | medium | info | none",
  })
  highestRisk: SopHighestRiskLevel;

  @ApiProperty({
    type: SopDiffVersionMetaDto,
    description: "基准版本元信息",
  })
  fromMeta: SopDiffVersionMetaDto;

  @ApiProperty({
    type: SopDiffVersionMetaDto,
    description: "目标版本元信息",
  })
  toMeta: SopDiffVersionMetaDto;

  @ApiProperty({
    type: [SopFrontmatterDiffItemDto],
    description: "YAML front-matter 结构化键值差异",
  })
  frontmatterDiffs: SopFrontmatterDiffItemDto[];

  @ApiProperty({
    type: [SopStepDiffItemDto],
    description: "Markdown 执行步骤列表差异",
  })
  stepDiffs: SopStepDiffItemDto[];

  @ApiProperty({
    type: [SopRiskAlertDto],
    description: "安全变更审计告警列表（按严重程度降序排列）",
  })
  riskAlerts: SopRiskAlertDto[];

  @ApiProperty({
    type: SopLineDiffDto,
    description: "Markdown 行级 LCS/Myers hunks 差异",
  })
  lineDiff: SopLineDiffDto;
}
