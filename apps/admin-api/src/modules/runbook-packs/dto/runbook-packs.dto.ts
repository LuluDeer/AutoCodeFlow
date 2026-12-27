import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  ACF_RUNBOOK_PACK_SCHEMA,
  RUNBOOK_PACK_CATEGORIES,
  RUNBOOK_PACK_COLLISION_STRATEGIES,
  RUNBOOK_PACK_INSTALL_STATUSES,
  RUNBOOK_PACK_SOURCES,
  type RunbookPackCategory,
  type RunbookPackCollisionStrategy,
  type RunbookPackCreatedResources,
  type RunbookPackDeclaredSurface,
  type RunbookPackInstallStatus,
  type RunbookPackParameterSpec,
  type RunbookPackPermissionProfile,
  type RunbookPackRiskLevel,
  type RunbookPackRoleSpec,
  type RunbookPackSopTemplate,
  type RunbookPackSource,
  type RunbookPackTriggerKind,
  type RunbookPackTriggerTemplate,
} from "../runbook-pack-manifest.util";

function trimStringOrUndefined({ value }: { value: unknown }): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function trimStringOrNull({ value }: { value: unknown }): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

// ─── Query DTOs ──────────────────────────────────────────────────────────────

export class ListRunbookPacksQueryDto {
  @ApiPropertyOptional({
    description: "按包分类精确筛选",
    enum: RUNBOOK_PACK_CATEGORIES,
  })
  @IsOptional()
  @Transform(trimStringOrUndefined)
  @IsIn(RUNBOOK_PACK_CATEGORIES)
  category?: RunbookPackCategory;

  @ApiPropertyOptional({
    description: "按 slug / 名称 / 描述 / 标签模糊检索（大小写不敏感）",
    maxLength: 120,
  })
  @IsOptional()
  @Transform(trimStringOrUndefined)
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({
    description: "按来源过滤（内置 builtin / 组织自定义 custom）",
    enum: RUNBOOK_PACK_SOURCES,
  })
  @IsOptional()
  @Transform(trimStringOrUndefined)
  @IsIn(RUNBOOK_PACK_SOURCES)
  source?: RunbookPackSource;
}

export class ListRunbookPackInstallsQueryDto {
  @ApiPropertyOptional({
    description: "按 Runbook Pack slug 过滤安装记录",
    maxLength: 120,
  })
  @IsOptional()
  @Transform(trimStringOrUndefined)
  @IsString()
  @MaxLength(120)
  packSlug?: string;

  @ApiPropertyOptional({
    description: "按目标项目 UUID 过滤安装记录",
    format: "uuid",
  })
  @IsOptional()
  @Transform(trimStringOrUndefined)
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    description: "按安装状态过滤",
    enum: RUNBOOK_PACK_INSTALL_STATUSES,
  })
  @IsOptional()
  @Transform(trimStringOrUndefined)
  @IsIn(RUNBOOK_PACK_INSTALL_STATUSES)
  status?: RunbookPackInstallStatus;

  @ApiPropertyOptional({
    description: "返回最大记录数（1..200，默认 50）",
    default: 50,
    minimum: 1,
    maximum: 200,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

// ─── Write / Action Request DTOs ─────────────────────────────────────────────

export class CreateCustomRunbookPackDto {
  @ApiProperty({
    description:
      "符合 acf-runbook-pack/1 契约的自定义包清单对象（禁止 prototype 键；SOP 必须 draft，触发器必须 disabled）",
    type: Object,
  })
  @IsObject()
  manifest: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      "可选客户端预计算 SHA-256 摘要（64 位十六进制）；传入时服务端使用恒定时间比对验签",
    minLength: 64,
    maxLength: 64,
  })
  @IsOptional()
  @Transform(trimStringOrUndefined)
  @IsString()
  @Matches(/^[0-9a-f]{64}$/i, {
    message:
      "expectedManifestSha256 must be a 64-character hex SHA-256 digest.",
  })
  expectedManifestSha256?: string;
}

export class PreflightRunbookPackDto {
  @ApiPropertyOptional({
    description: "可选目标项目 UUID",
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Transform(trimStringOrNull)
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional({
    description: "可选 SOP slug 前缀（如 team-a），用于规避冲突并预览目标 slug",
    maxLength: 40,
  })
  @IsOptional()
  @Transform(trimStringOrUndefined)
  @IsString()
  @MaxLength(40)
  slugPrefix?: string;

  @ApiPropertyOptional({
    description: "可选模板参数键值对（用于 dry-run 插值与必填项检查）",
    type: Object,
  })
  @IsOptional()
  @IsObject()
  params?: Record<string, string | number | boolean>;

  @ApiPropertyOptional({
    description:
      "可选调用方已配置的环境变量名清单（仅变量名，绝不传值），用于校验 declaredSurface.envKeys",
    type: [String],
    maxItems: 64,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  availableEnvKeys?: string[];

  @ApiPropertyOptional({
    description: "可选调用方补充声明的可用能力键清单",
    type: [String],
    maxItems: 64,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  availableCapabilities?: string[];
}

export class InstallRunbookPackDto {
  @ApiPropertyOptional({
    description: "可选目标项目 UUID（记录在安装审计记录中）",
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Transform(trimStringOrNull)
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional({
    description: "可选 SOP slug 前缀（1..40 小写字母数字连字符）",
    maxLength: 40,
  })
  @IsOptional()
  @Transform(trimStringOrUndefined)
  @IsString()
  @MaxLength(40)
  slugPrefix?: string;

  @ApiPropertyOptional({
    description: "可选模板参数覆盖值",
    type: Object,
  })
  @IsOptional()
  @IsObject()
  params?: Record<string, string | number | boolean>;

  @ApiPropertyOptional({
    description:
      "SOP slug 冲突处理策略：fail（默认，返回 409）/ suffix（自动追加 -2,-3）/ skip（跳过冲突 SOP）",
    enum: RUNBOOK_PACK_COLLISION_STRATEGIES,
    default: "fail",
  })
  @IsOptional()
  @IsIn(RUNBOOK_PACK_COLLISION_STRATEGIES)
  collisionStrategy?: RunbookPackCollisionStrategy;

  @ApiPropertyOptional({
    description:
      "当包声明 dangerousFlags 或处于 high 风险面时，必须显式传 true 确认风险才允许安装",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  acknowledgeRisk?: boolean;
}

// ─── Response View DTOs ──────────────────────────────────────────────────────

export class RunbookPackDeclaredSurfaceDto implements RunbookPackDeclaredSurface {
  @ApiProperty({ type: [String] })
  tools: string[];

  @ApiProperty({ type: [String] })
  egressHosts: string[];

  @ApiProperty({ type: [String] })
  envKeys: string[];

  @ApiProperty({ type: [String] })
  dangerousFlags: string[];
}

export class RunbookPackViewDto {
  @ApiProperty()
  slug: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: RUNBOOK_PACK_CATEGORIES })
  category: RunbookPackCategory;

  @ApiProperty()
  version: string;

  @ApiProperty()
  description: string;

  @ApiProperty({ enum: RUNBOOK_PACK_SOURCES })
  source: RunbookPackSource;

  @ApiProperty()
  isCustom: boolean;

  @ApiProperty({ example: ACF_RUNBOOK_PACK_SCHEMA })
  schema: typeof ACF_RUNBOOK_PACK_SCHEMA;

  @ApiProperty()
  manifestSha256: string;

  @ApiProperty()
  verified: boolean;

  @ApiProperty({ type: [String] })
  tags: string[];

  @ApiProperty({ type: [String] })
  requiredCapabilities: string[];

  @ApiProperty({ type: RunbookPackDeclaredSurfaceDto })
  declaredSurface: RunbookPackDeclaredSurface;

  @ApiProperty({ type: [Object] })
  parameters: RunbookPackParameterSpec[];

  @ApiProperty({ type: [Object] })
  roleSpecs: RunbookPackRoleSpec[];

  @ApiProperty({ type: [Object] })
  triggerTemplates: RunbookPackTriggerTemplate[];

  @ApiProperty({ type: [Object] })
  sopTemplates: RunbookPackSopTemplate[];

  @ApiProperty()
  sopCount: number;

  @ApiProperty()
  roleSpecCount: number;

  @ApiProperty()
  triggerTemplateCount: number;

  @ApiProperty()
  installCount: number;

  @ApiProperty()
  recentInstallCount: number;

  @ApiPropertyOptional({ nullable: true, type: String })
  lastInstalledAt: string | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  createdBy: number | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  createdAt: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  updatedAt: string | null;
}

export class RunbookPackListResponseDto {
  @ApiProperty({ type: [RunbookPackViewDto] })
  items: RunbookPackViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty({ type: [String], enum: RUNBOOK_PACK_CATEGORIES })
  categories: RunbookPackCategory[];
}

export class RunbookPackInstallViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  packSlug: string;

  @ApiProperty()
  packVersion: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  projectId: string | null;

  @ApiProperty()
  manifestSha256: string;

  @ApiProperty({ enum: RUNBOOK_PACK_INSTALL_STATUSES })
  status: RunbookPackInstallStatus;

  @ApiProperty({ type: Object })
  createdResources: RunbookPackCreatedResources;

  @ApiPropertyOptional({ nullable: true, type: Number })
  installedBy: number | null;

  @ApiProperty()
  installedAt: string;

  @ApiProperty()
  createdAt: string;
}

export class RunbookPackInstallListResponseDto {
  @ApiProperty({ type: [RunbookPackInstallViewDto] })
  items: RunbookPackInstallViewDto[];

  @ApiProperty()
  total: number;
}

export class RunbookPackPlannedSopDto {
  @ApiProperty()
  templateSlug: string;

  @ApiProperty()
  targetSlug: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: ["draft"] })
  initialStatus: "draft";

  @ApiProperty()
  collides: boolean;

  @ApiProperty({ type: [String] })
  unresolvedParams: string[];
}

export class RunbookPackPlannedRoleSpecDto {
  @ApiProperty()
  roleKey: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: ["draft"] })
  status: "draft";

  @ApiProperty()
  approvalGateRequired: boolean;

  @ApiProperty()
  defaultPermissionProfile: RunbookPackPermissionProfile;
}

export class RunbookPackPlannedTriggerDto {
  @ApiProperty()
  key: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  kind: RunbookPackTriggerKind;

  @ApiProperty({ example: false })
  initialEnabled: false;

  @ApiProperty({ enum: ["disabled"] })
  status: "disabled";
}

export class RunbookPackPreflightResponseDto {
  @ApiProperty()
  packSlug: string;

  @ApiProperty()
  packVersion: string;

  @ApiProperty()
  packName: string;

  @ApiProperty({ enum: RUNBOOK_PACK_SOURCES })
  source: RunbookPackSource;

  @ApiProperty({ example: ACF_RUNBOOK_PACK_SCHEMA })
  schema: typeof ACF_RUNBOOK_PACK_SCHEMA;

  @ApiProperty()
  manifestSha256: string;

  @ApiProperty()
  manifestVerified: boolean;

  @ApiProperty({ example: true })
  dryRunOnly: true;

  @ApiProperty({ example: true })
  zeroDbWrites: true;

  @ApiProperty()
  compatible: boolean;

  @ApiProperty()
  canInstall: boolean;

  @ApiProperty()
  requiresRiskAck: boolean;

  @ApiProperty({ enum: ["low", "medium", "high"] })
  riskLevel: RunbookPackRiskLevel;

  @ApiProperty({ type: RunbookPackDeclaredSurfaceDto })
  declaredSurface: RunbookPackDeclaredSurface;

  @ApiProperty({ type: [String] })
  requiredCapabilities: string[];

  @ApiProperty({ type: [String] })
  availableCapabilities: string[];

  @ApiProperty({ type: [String] })
  missingCapabilities: string[];

  @ApiProperty({ type: [String] })
  requiredEnvKeys: string[];

  @ApiProperty({ type: [String] })
  missingEnvKeys: string[];

  @ApiProperty({ enum: ["caller_declared", "advisory_only"] })
  envCheckMode: "caller_declared" | "advisory_only";

  @ApiProperty({ type: [String] })
  missingRequiredParams: string[];

  @ApiProperty({ type: [String] })
  sopSlugCollisions: string[];

  @ApiProperty({ type: [String] })
  surfaceWarnings: string[];

  @ApiProperty({ type: [String] })
  warnings: string[];

  @ApiProperty()
  draftNotice: string;

  @ApiProperty({ type: [RunbookPackPlannedSopDto] })
  plannedSops: RunbookPackPlannedSopDto[];

  @ApiProperty({ type: [RunbookPackPlannedRoleSpecDto] })
  plannedRoleSpecs: RunbookPackPlannedRoleSpecDto[];

  @ApiProperty({ type: [RunbookPackPlannedTriggerDto] })
  plannedTriggerTemplates: RunbookPackPlannedTriggerDto[];
}

export class InstallRunbookPackResponseDto {
  @ApiProperty()
  installId: string;

  @ApiProperty()
  packSlug: string;

  @ApiProperty()
  packVersion: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  projectId: string | null;

  @ApiProperty()
  manifestSha256: string;

  @ApiProperty({ enum: ["installed"] })
  status: "installed";

  @ApiProperty({ example: true })
  allDraftOrDisabled: true;

  @ApiProperty({ enum: ["persisted", "plan_only"] })
  sopPersistenceMode: "persisted" | "plan_only";

  @ApiProperty({ type: Object })
  createdResources: RunbookPackCreatedResources;

  @ApiProperty({ type: [String] })
  warnings: string[];

  @ApiPropertyOptional({ nullable: true, type: Number })
  installedBy: number | null;

  @ApiProperty()
  installedAt: string;
}
