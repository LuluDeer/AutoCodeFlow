import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  Allow,
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import {
  COMPLIANCE_CHAIN_ALGORITHM,
  COMPLIANCE_CHAIN_GENESIS,
  COMPLIANCE_CHAIN_MISMATCH_REASONS,
  COMPLIANCE_CONTROL_PILLARS,
  COMPLIANCE_EVIDENCE_OUTCOMES,
  COMPLIANCE_EVIDENCE_SOURCES,
  COMPLIANCE_EXPORT_DEFAULT_LIMIT,
  COMPLIANCE_EXPORT_DEFAULT_WINDOW_DAYS,
  COMPLIANCE_EXPORT_FORMATS,
  COMPLIANCE_EXPORT_MAX_LIMIT,
  COMPLIANCE_EXPORT_MAX_WINDOW_DAYS,
  COMPLIANCE_EXPORT_MIN_LIMIT,
  COMPLIANCE_EXPORT_MIN_WINDOW_DAYS,
  COMPLIANCE_EXPORT_SCHEMA_VERSION,
  COMPLIANCE_FRAMEWORKS,
  COMPLIANCE_VERIFY_MAX_RECORDS,
  type ChainedComplianceEvidenceRecord,
  type ComplianceChainMismatchReason,
  type ComplianceChainVerifyResult,
  type ComplianceControlPillar,
  type ComplianceControlSummary,
  type ComplianceEvidenceBundle,
  type ComplianceEvidenceOutcome,
  type ComplianceEvidenceSource,
  type ComplianceExportFormat,
  type ComplianceExportResult,
  type ComplianceFramework,
  type CompliancePillarSummary,
  type ComplianceSourceStatus,
} from "../compliance-export.types";

const FRAMEWORK_ALIASES: Readonly<Record<string, ComplianceFramework>> = {
  soc2: "soc2",
  "soc-2": "soc2",
  soc_2: "soc2",
  iso27001: "iso27001",
  "iso-27001": "iso27001",
  iso_27001: "iso27001",
  general: "general",
};

function normalizeFrameworkTransform({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") return value;
  const key = value.trim().toLowerCase();
  if (!key) return undefined;
  return FRAMEWORK_ALIASES[key] ?? key;
}

function normalizeFormatTransform({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") return value;
  const normalized = value.trim().toLowerCase();
  return normalized || undefined;
}

function normalizeDomainsTransform({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    return trimmed
      .split(",")
      .map((part) => part.trim().toLowerCase())
      .filter((part) => part.length > 0);
  }
  if (Array.isArray(value)) {
    const cleaned = value
      .map((item) =>
        typeof item === "string" ? item.trim().toLowerCase() : item,
      )
      .filter((item) => item !== "");
    return cleaned.length > 0 ? cleaned : undefined;
  }
  return value;
}

/**
 * POST /audit/compliance-export/generate request body.
 */
export class GenerateComplianceExportDto {
  @ApiPropertyOptional({
    description:
      "审计窗口起始时间（ISO-8601 UTC；省略时按 to 往前 days 或默认 30 天推算）",
    example: "2026-11-27T00:00:00.000Z",
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({
    description:
      "审计窗口截止时间（ISO-8601 UTC；默认当前时刻，from..to 不超过 90 天）",
    example: "2026-12-27T00:00:00.000Z",
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;

  @ApiPropertyOptional({
    description: "窗口天数（1..90，仅在未显式传 from 时生效；默认 30）",
    minimum: COMPLIANCE_EXPORT_MIN_WINDOW_DAYS,
    maximum: COMPLIANCE_EXPORT_MAX_WINDOW_DAYS,
    default: COMPLIANCE_EXPORT_DEFAULT_WINDOW_DAYS,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(COMPLIANCE_EXPORT_MIN_WINDOW_DAYS)
  @Max(COMPLIANCE_EXPORT_MAX_WINDOW_DAYS)
  days?: number;

  @ApiPropertyOptional({
    description: "合规框架映射（soc2 | iso27001 | general；默认 general）",
    enum: COMPLIANCE_FRAMEWORKS,
    default: "general",
  })
  @IsOptional()
  @Transform(normalizeFrameworkTransform)
  @IsIn(COMPLIANCE_FRAMEWORKS)
  framework?: ComplianceFramework;

  @ApiPropertyOptional({
    description: "取证档案输出格式（json | markdown；默认 json）",
    enum: COMPLIANCE_EXPORT_FORMATS,
    default: "json",
  })
  @IsOptional()
  @Transform(normalizeFormatTransform)
  @IsIn(COMPLIANCE_EXPORT_FORMATS)
  format?: ComplianceExportFormat;

  @ApiPropertyOptional({
    description:
      "可选范围过滤（支持控制支柱名如 access_and_rbac 或审计域前缀如 apikey / env_promotion / guardrails）",
    type: [String],
    example: ["access_and_rbac", "human_in_the_loop_approvals"],
  })
  @IsOptional()
  @Transform(normalizeDomainsTransform)
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  @Matches(/^[a-z0-9_.-]+$/i, { each: true })
  domains?: string[];

  @ApiPropertyOptional({
    description: "最大导出证据条数（1..2000，默认 2000）",
    minimum: COMPLIANCE_EXPORT_MIN_LIMIT,
    maximum: COMPLIANCE_EXPORT_MAX_LIMIT,
    default: COMPLIANCE_EXPORT_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(COMPLIANCE_EXPORT_MIN_LIMIT)
  @Max(COMPLIANCE_EXPORT_MAX_LIMIT)
  limit?: number;
}

/**
 * POST /audit/compliance-export/verify request body.
 *
 * Accepts either `{ chainHeadSha256, records }` (including full verbatim
 * exported JSON dossiers with envelope metadata) or `{ bundle: { chainHeadSha256, records } }`.
 */
export class VerifyComplianceBundleDto {
  @ApiPropertyOptional({
    description: "链头根摘要（64 位小写 SHA-256 hex）",
    example: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  chainHeadSha256?: string;

  @ApiPropertyOptional({
    description: "已导出的有序取证记录列表",
    type: [Object],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(COMPLIANCE_VERIFY_MAX_RECORDS)
  records?: Record<string, unknown>[];

  @ApiPropertyOptional({
    description: "可选包装形态：直接传入完整导出 bundle 对象",
    type: Object,
  })
  @IsOptional()
  @IsObject()
  bundle?: Record<string, unknown>;

  // Whitelist optional exported dossier envelope fields so verbatim JSON bundles
  // pass NestJS global ValidationPipe (`forbidNonWhitelisted: true`).
  @IsOptional()
  @Allow()
  schemaVersion?: unknown;

  @IsOptional()
  @Allow()
  framework?: unknown;

  @IsOptional()
  @Allow()
  format?: unknown;

  @IsOptional()
  @Allow()
  generatedAt?: unknown;

  @IsOptional()
  @Allow()
  from?: unknown;

  @IsOptional()
  @Allow()
  to?: unknown;

  @IsOptional()
  @Allow()
  windowDays?: unknown;

  @IsOptional()
  @Allow()
  chainAlgorithm?: unknown;

  @IsOptional()
  @Allow()
  genesis?: unknown;

  @IsOptional()
  @Allow()
  recordCount?: unknown;

  @IsOptional()
  @Allow()
  truncated?: unknown;

  @IsOptional()
  @Allow()
  scrubbed?: unknown;

  @IsOptional()
  @Allow()
  controlSummary?: unknown;

  @IsOptional()
  @Allow()
  sources?: unknown;

  @IsOptional()
  @Allow()
  degradedSources?: unknown;

  @IsOptional()
  @Allow()
  contentSha256?: unknown;

  @IsOptional()
  @Allow()
  filename?: unknown;

  @IsOptional()
  @Allow()
  mimeType?: unknown;

  @IsOptional()
  @Allow()
  content?: unknown;
}

// ── Response DTOs ────────────────────────────────────────────────────────────

export class CompliancePillarSummaryDto implements CompliancePillarSummary {
  @ApiProperty({ enum: COMPLIANCE_CONTROL_PILLARS })
  pillar: ComplianceControlPillar;

  @ApiProperty()
  label: string;

  @ApiProperty({ type: [String] })
  controlRefs: string[];

  @ApiProperty()
  count: number;

  @ApiProperty()
  failureOrDeniedCount: number;

  @ApiPropertyOptional({ nullable: true })
  earliestAt: string | null;

  @ApiPropertyOptional({ nullable: true })
  latestAt: string | null;
}

export class ComplianceControlSummaryDto implements ComplianceControlSummary {
  @ApiProperty({ type: CompliancePillarSummaryDto })
  access_and_rbac: CompliancePillarSummaryDto;

  @ApiProperty({ type: CompliancePillarSummaryDto })
  human_in_the_loop_approvals: CompliancePillarSummaryDto;

  @ApiProperty({ type: CompliancePillarSummaryDto })
  high_risk_blocks_and_guardrails: CompliancePillarSummaryDto;

  @ApiProperty({ type: CompliancePillarSummaryDto })
  change_management_and_promotions: CompliancePillarSummaryDto;

  @ApiProperty()
  totalClassified: number;

  @ApiProperty()
  unclassifiedCount: number;
}

export class ComplianceSourceStatusDto implements ComplianceSourceStatus {
  @ApiProperty({ enum: COMPLIANCE_EVIDENCE_SOURCES })
  source: ComplianceEvidenceSource;

  @ApiProperty()
  available: boolean;

  @ApiProperty()
  fetchedCount: number;

  @ApiPropertyOptional()
  degradedReason?: string;
}

export class ChainedComplianceEvidenceRecordDto implements ChainedComplianceEvidenceRecord {
  @ApiProperty()
  sequence: number;

  @ApiProperty()
  id: string;

  @ApiProperty({ enum: COMPLIANCE_EVIDENCE_SOURCES })
  source: ComplianceEvidenceSource;

  @ApiProperty()
  timestamp: string;

  @ApiProperty({ enum: COMPLIANCE_CONTROL_PILLARS })
  pillar: ComplianceControlPillar;

  @ApiProperty()
  action: string;

  @ApiProperty()
  actor: string;

  @ApiProperty()
  resource: string;

  @ApiPropertyOptional({ nullable: true })
  resourceId: string | null;

  @ApiProperty({ enum: COMPLIANCE_EVIDENCE_OUTCOMES })
  outcome: ComplianceEvidenceOutcome;

  @ApiProperty()
  summary: string;

  @ApiProperty({ type: Object })
  metadata: Record<string, unknown>;

  @ApiProperty({ enum: [true] })
  scrubbed: true;

  @ApiProperty()
  prevHash: string;

  @ApiProperty()
  entryHash: string;
}

export class ComplianceEvidenceBundleDto implements ComplianceEvidenceBundle {
  @ApiProperty({ example: COMPLIANCE_EXPORT_SCHEMA_VERSION })
  schemaVersion: typeof COMPLIANCE_EXPORT_SCHEMA_VERSION;

  @ApiProperty({ enum: COMPLIANCE_FRAMEWORKS })
  framework: ComplianceFramework;

  @ApiProperty()
  generatedAt: string;

  @ApiProperty()
  from: string;

  @ApiProperty()
  to: string;

  @ApiProperty()
  windowDays: number;

  @ApiProperty({ example: COMPLIANCE_CHAIN_ALGORITHM })
  chainAlgorithm: typeof COMPLIANCE_CHAIN_ALGORITHM;

  @ApiProperty({ example: COMPLIANCE_CHAIN_GENESIS })
  genesis: typeof COMPLIANCE_CHAIN_GENESIS;

  @ApiProperty()
  chainHeadSha256: string;

  @ApiProperty()
  recordCount: number;

  @ApiProperty()
  truncated: boolean;

  @ApiProperty({ enum: [true] })
  scrubbed: true;

  @ApiProperty({ type: ComplianceControlSummaryDto })
  controlSummary: ComplianceControlSummaryDto;

  @ApiProperty({ type: [ComplianceSourceStatusDto] })
  sources: ComplianceSourceStatusDto[];

  @ApiProperty({ type: [String] })
  degradedSources: string[];

  @ApiProperty({ type: [ChainedComplianceEvidenceRecordDto] })
  records: ChainedComplianceEvidenceRecordDto[];
}

export class ComplianceExportGenerateResponseDto implements ComplianceExportResult {
  @ApiProperty({ example: COMPLIANCE_EXPORT_SCHEMA_VERSION })
  schemaVersion: typeof COMPLIANCE_EXPORT_SCHEMA_VERSION;

  @ApiProperty({ enum: COMPLIANCE_FRAMEWORKS })
  framework: ComplianceFramework;

  @ApiProperty({ enum: COMPLIANCE_EXPORT_FORMATS })
  format: ComplianceExportFormat;

  @ApiProperty()
  generatedAt: string;

  @ApiProperty()
  from: string;

  @ApiProperty()
  to: string;

  @ApiProperty()
  windowDays: number;

  @ApiProperty({ example: COMPLIANCE_CHAIN_ALGORITHM })
  chainAlgorithm: typeof COMPLIANCE_CHAIN_ALGORITHM;

  @ApiProperty({ example: COMPLIANCE_CHAIN_GENESIS })
  genesis: typeof COMPLIANCE_CHAIN_GENESIS;

  @ApiProperty()
  chainHeadSha256: string;

  @ApiProperty()
  contentSha256: string;

  @ApiProperty()
  recordCount: number;

  @ApiProperty()
  truncated: boolean;

  @ApiProperty({ enum: [true] })
  scrubbed: true;

  @ApiProperty()
  filename: string;

  @ApiProperty({ enum: ["application/json", "text/markdown"] })
  mimeType: "application/json" | "text/markdown";

  @ApiProperty({ type: ComplianceControlSummaryDto })
  controlSummary: ComplianceControlSummaryDto;

  @ApiProperty({ type: [ComplianceSourceStatusDto] })
  sources: ComplianceSourceStatusDto[];

  @ApiProperty({ type: [String] })
  degradedSources: string[];

  @ApiProperty({
    description: "渲染后的确定性取证档案文本（JSON 或 Markdown）",
  })
  content: string;

  @ApiProperty({ type: ComplianceEvidenceBundleDto })
  bundle: ComplianceEvidenceBundleDto;
}

export class ComplianceExportVerifyResponseDto implements ComplianceChainVerifyResult {
  @ApiProperty()
  valid: boolean;

  @ApiProperty()
  verifiedCount: number;

  @ApiProperty()
  totalRecords: number;

  @ApiProperty({ example: COMPLIANCE_CHAIN_ALGORITHM })
  chainAlgorithm: typeof COMPLIANCE_CHAIN_ALGORITHM;

  @ApiProperty({ example: COMPLIANCE_CHAIN_GENESIS })
  genesis: typeof COMPLIANCE_CHAIN_GENESIS;

  @ApiProperty()
  computedChainHeadSha256: string;

  @ApiProperty()
  expectedChainHeadSha256: string;

  @ApiPropertyOptional()
  firstMismatchIndex?: number;

  @ApiPropertyOptional()
  expectedHash?: string;

  @ApiPropertyOptional()
  actualHash?: string;

  @ApiPropertyOptional({ enum: COMPLIANCE_CHAIN_MISMATCH_REASONS })
  reason?: ComplianceChainMismatchReason;

  @ApiProperty()
  message: string;
}
