import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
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
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  PROMOTION_ASSET_TYPES,
  PROMOTION_BUNDLE_STATUSES,
  PROMOTION_ENVIRONMENTS,
  PROMOTION_MANIFEST_SCHEMA_VERSION,
  PROMOTION_RISK_LEVELS,
  type ApplyResult,
  type FieldDiffEntry,
  type ItemPreflightReport,
  type MissingDependencyWarning,
  type PreflightReport,
  type PreflightSummary,
  type PromotionAssetType,
  type PromotionBundleStatus,
  type PromotionEnvironment,
  type PromotionManifest,
  type PromotionRiskLevel,
  type RollbackResult,
  type RollbackSnapshot,
} from "../env-promotion.types";

/** 单个待打包资产选择项。 */
export class PromotionAssetSelectionDto {
  @ApiProperty({
    enum: PROMOTION_ASSET_TYPES,
    description:
      "资产类型：task | sop | employee_version | orchestration_graph",
  })
  @IsIn([...PROMOTION_ASSET_TYPES])
  assetType: PromotionAssetType;

  @ApiProperty({
    description: "源环境资产 UUID",
    example: "11111111-1111-4111-8111-111111111111",
  })
  @IsUuidShape()
  assetId: string;
}

/** POST /api/env-promotion/bundles 请求体。 */
export class CreatePromotionBundleDto {
  @ApiProperty({
    maxLength: 160,
    description: "晋升包标题（例如 Release 2026.12 - Billing SOP & Tasks）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  title: string;

  @ApiProperty({
    enum: PROMOTION_ENVIRONMENTS,
    description: "源环境：dev | staging | prod",
  })
  @IsIn([...PROMOTION_ENVIRONMENTS])
  sourceEnv: PromotionEnvironment;

  @ApiProperty({
    enum: PROMOTION_ENVIRONMENTS,
    description: "目标环境（不可与源环境相同）：dev | staging | prod",
  })
  @IsIn([...PROMOTION_ENVIRONMENTS])
  targetEnv: PromotionEnvironment;

  @ApiPropertyOptional({
    type: [PromotionAssetSelectionDto],
    description:
      "待打包资产清单（也可使用下方 taskIds/sopIds/employeeVersionIds/orchestrationGraphIds 快捷字段）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => PromotionAssetSelectionDto)
  assets?: PromotionAssetSelectionDto[];

  @ApiPropertyOptional({
    type: [String],
    description: "快捷字段：待打包 Task UUID 列表",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUuidShape({ each: true })
  taskIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "快捷字段：待打包 SOP UUID 列表",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUuidShape({ each: true })
  sopIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "快捷字段：待打包 EmployeeVersion UUID 列表",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUuidShape({ each: true })
  employeeVersionIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "快捷字段：待打包 OrchestrationGraph UUID 列表",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUuidShape({ each: true })
  orchestrationGraphIds?: string[];

  @ApiPropertyOptional({
    maxLength: 4000,
    description: "变更说明 / 发布备忘（入库前自动脱敏）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  changeNotes?: string;

  @ApiPropertyOptional({
    default: false,
    description: "是否在创建时直接提交为 pending_approval 状态（默认 draft）",
  })
  @IsOptional()
  @IsBoolean()
  submitForApproval?: boolean;

  @ApiPropertyOptional({
    description:
      "是否强制职责分离（禁止创建者自批）；未指定时目标环境为 prod 默认开启 true，其余环境默认 false",
  })
  @IsOptional()
  @IsBoolean()
  requireDualControl?: boolean;
}

/** GET /api/env-promotion/bundles 查询参数。 */
export class ListPromotionBundlesQueryDto {
  @ApiPropertyOptional({ enum: PROMOTION_ENVIRONMENTS })
  @IsOptional()
  @IsIn([...PROMOTION_ENVIRONMENTS])
  sourceEnv?: PromotionEnvironment;

  @ApiPropertyOptional({ enum: PROMOTION_ENVIRONMENTS })
  @IsOptional()
  @IsIn([...PROMOTION_ENVIRONMENTS])
  targetEnv?: PromotionEnvironment;

  @ApiPropertyOptional({ enum: PROMOTION_BUNDLE_STATUSES })
  @IsOptional()
  @IsIn([...PROMOTION_BUNDLE_STATUSES])
  status?: PromotionBundleStatus;

  @ApiPropertyOptional({
    maxLength: 100,
    description: "标题或变更说明关键词模糊匹配",
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  keyword?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

/** POST /api/env-promotion/bundles/:id/preflight 请求体（均可选）。 */
export class PreflightPromotionBundleDto {
  @ApiPropertyOptional({
    enum: PROMOTION_ENVIRONMENTS,
    description: "可选覆盖目标环境分级评估口径（默认使用晋升包 targetEnv）",
  })
  @IsOptional()
  @IsIn([...PROMOTION_ENVIRONMENTS])
  targetEnv?: PromotionEnvironment;
}

/** POST /api/env-promotion/import/preview 请求体（可移植导出信封）。 */
export class ImportPreviewDto {
  @ApiPropertyOptional({
    default: PROMOTION_MANIFEST_SCHEMA_VERSION,
    description: "导出信封 schema 版本",
  })
  @IsOptional()
  @IsString()
  @MaxLength(16)
  schemaVersion?: string;

  @ApiPropertyOptional({
    description: "来源环境晋升包 ID（可选，仅用于溯源）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  bundleId?: string;

  @ApiPropertyOptional({
    description: "来源导出时间 ISO 字符串",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  exportedAt?: string;

  @ApiProperty({
    description: "规范化 manifest 的 64 位小写 SHA-256 校验和",
  })
  @IsString()
  @Matches(/^[0-9a-fA-F]{64}$/, {
    message: "contentHash must be a 64-char hex SHA-256 digest",
  })
  contentHash: string;

  @ApiProperty({
    type: Object,
    description: "可移植晋升清单（PromotionManifest）",
  })
  @IsObject()
  manifest: PromotionManifest;

  @ApiPropertyOptional({
    enum: PROMOTION_ENVIRONMENTS,
    description: "可选覆盖评估目标环境",
  })
  @IsOptional()
  @IsIn([...PROMOTION_ENVIRONMENTS])
  targetEnv?: PromotionEnvironment;
}

/** POST /api/env-promotion/import 请求体：将已验签导出清单导入目标环境落库为晋升包。 */
export class ImportPromotionBundleDto extends ImportPreviewDto {
  @ApiPropertyOptional({
    default: true,
    description: "导入后是否自动进入 pending_approval 待审状态（默认 true）",
  })
  @IsOptional()
  @IsBoolean()
  submitForApproval?: boolean;

  @ApiPropertyOptional({
    description: "是否强制双人复核（未指定时目标为 prod 默认 true）",
  })
  @IsOptional()
  @IsBoolean()
  requireDualControl?: boolean;
}

/** POST /api/env-promotion/bundles/:id/approve 请求体（均可选）。 */
export class ApprovePromotionBundleDto {
  @ApiPropertyOptional({ maxLength: 1000, description: "审批意见" })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;

  @ApiPropertyOptional({
    description: "在本次审批中额外强制开启职责分离校验（禁止创建者自批）",
  })
  @IsOptional()
  @IsBoolean()
  enforceSeparationOfDuties?: boolean;
}

/** POST /api/env-promotion/bundles/:id/reject 请求体。 */
export class RejectPromotionBundleDto {
  @ApiProperty({ maxLength: 1000, description: "拒绝原因（必填）" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason: string;
}

/** POST /api/env-promotion/bundles/:id/apply 请求体（均可选）。 */
export class ApplyPromotionBundleDto {
  @ApiPropertyOptional({
    default: false,
    description:
      "若存在非致命风险警告是否仍强制放行（阻断性 error 依赖仍会拒绝）",
  })
  @IsOptional()
  @IsBoolean()
  force?: boolean;

  @ApiPropertyOptional({ maxLength: 1000, description: "应用备注" })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;
}

/** POST /api/env-promotion/bundles/:id/rollback 请求体（均可选）。 */
export class RollbackPromotionBundleDto {
  @ApiPropertyOptional({ maxLength: 1000, description: "回滚原因说明" })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

// ─── Response DTOs ────────────────────────────────────────────────────────────

export class PromotionBundleListItemDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: PROMOTION_ENVIRONMENTS })
  sourceEnv: PromotionEnvironment;

  @ApiProperty({ enum: PROMOTION_ENVIRONMENTS })
  targetEnv: PromotionEnvironment;

  @ApiProperty({ enum: PROMOTION_BUNDLE_STATUSES })
  status: PromotionBundleStatus;

  @ApiProperty()
  schemaVersion: string;

  @ApiProperty()
  contentHash: string;

  @ApiProperty()
  sizeBytes: number;

  @ApiProperty()
  itemCount: number;

  @ApiPropertyOptional({ type: String, nullable: true })
  changeNotes: string | null;

  @ApiProperty()
  requireDualControl: boolean;

  @ApiProperty()
  createdBy: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  createdByUsername: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  approvedBy: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  approvedByUsername: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  approvedAt: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  appliedBy: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  appliedByUsername: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  appliedAt: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  rolledBackBy: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  rolledBackAt: string | null;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}

export class PromotionBundleListDto {
  @ApiProperty({ type: [PromotionBundleListItemDto] })
  items: PromotionBundleListItemDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

export class PromotionBundleDetailDto extends PromotionBundleListItemDto {
  @ApiProperty({ description: "当前实时重算 SHA-256 完整性校验结果" })
  integrityValid: boolean;

  @ApiProperty({ type: Object })
  bundleJson: PromotionManifest;

  @ApiPropertyOptional({ type: Object, nullable: true })
  preflightJson: PreflightReport | null;

  @ApiPropertyOptional({ type: Object, nullable: true })
  rollbackSnapshotJson: RollbackSnapshot | null;

  @ApiPropertyOptional({ type: Object, nullable: true })
  applyResultJson: ApplyResult | null;

  @ApiPropertyOptional({ type: Object, nullable: true })
  rollbackResultJson: RollbackResult | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  approvalComment: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  rejectedBy: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  rejectedByUsername: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  rejectedAt: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  rejectionReason: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  rolledBackByUsername: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  rollbackReason: string | null;
}

export class PromotionExportResponseDto {
  @ApiProperty()
  schemaVersion: string;

  @ApiProperty()
  bundleId: string;

  @ApiProperty()
  exportedAt: string;

  @ApiProperty()
  contentHash: string;

  @ApiProperty({ type: Object })
  manifest: PromotionManifest;
}

export class PreflightReportDto implements PreflightReport {
  @ApiProperty()
  checkedAt: string;

  @ApiProperty()
  contentHash: string;

  @ApiProperty()
  integrityValid: boolean;

  @ApiProperty({ enum: PROMOTION_ENVIRONMENTS })
  sourceEnv: PromotionEnvironment;

  @ApiProperty({ enum: PROMOTION_ENVIRONMENTS })
  targetEnv: PromotionEnvironment;

  @ApiProperty({ enum: PROMOTION_RISK_LEVELS })
  riskLevel: PromotionRiskLevel;

  @ApiProperty({ type: [String] })
  riskReasons: string[];

  @ApiProperty({ type: Object })
  summary: PreflightSummary;

  @ApiProperty({ type: [Object] })
  items: ItemPreflightReport[];

  @ApiProperty({ type: [Object] })
  missingDependencies: MissingDependencyWarning[];
}

export class ApplyPromotionResponseDto {
  @ApiProperty({ type: PromotionBundleDetailDto })
  bundle: PromotionBundleDetailDto;

  @ApiProperty({ type: Object })
  applyResult: ApplyResult;

  @ApiProperty({ type: PreflightReportDto })
  preflight: PreflightReport;
}

export class RollbackPromotionResponseDto {
  @ApiProperty({ type: PromotionBundleDetailDto })
  bundle: PromotionBundleDetailDto;

  @ApiProperty({ type: Object })
  rollbackResult: RollbackResult;
}

export type PromotionFieldDiffDto = FieldDiffEntry;
