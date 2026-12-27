import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsObject, IsOptional, IsString, MaxLength } from "class-validator";
import {
  CONFIG_DRIFT_CHANGE_DIRECTIONS,
  CONFIG_DRIFT_DIMENSION_IDS,
  CONFIG_DRIFT_FINDING_SEVERITIES,
  CONFIG_DRIFT_REMEDIATION_PRIORITIES,
  CONFIG_DRIFT_SCHEMA_VERSION,
  CONFIG_DRIFT_SEVERITIES,
  type ConfigDriftAnalysisResult,
  type ConfigDriftChangedFinding,
  type ConfigDriftChangeDirection,
  type ConfigDriftCompareResult,
  type ConfigDriftCompareSummary,
  type ConfigDriftConfigShapeDiffItem,
  type ConfigDriftCounts,
  type ConfigDriftDimension,
  type ConfigDriftDimensionDelta,
  type ConfigDriftDimensionId,
  type ConfigDriftFinding,
  type ConfigDriftFindingSeverity,
  type ConfigDriftPrimitive,
  type ConfigDriftRemediationPriority,
  type ConfigDriftRemediationStep,
  type ConfigDriftSecurityPosture,
  type ConfigDriftSeverity,
  type ConfigDriftSnapshot,
} from "../config-drift.types";

/**
 * `POST /api/health/config-drift/compare` request body.
 *
 * Accepts either a full saved `ConfigDriftReportDto` JSON (from
 * `GET /api/health/config-drift/report`) or a raw `ConfigDriftSnapshot` object
 * for `baseline` (and optionally `current`). When `current` is omitted, the
 * service collects a live control-plane snapshot and compares against it.
 */
export class CompareConfigDriftDto {
  @ApiProperty({
    description:
      "基线快照：可直接传入此前保存的 GET /api/health/config-drift/report 完整响应 JSON，或其中的 snapshot 对象",
    type: Object,
  })
  @IsObject()
  baseline!: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      "可选目标快照（完整报告 JSON 或 snapshot 对象）；省略时自动采集当前线上控制面实时状态并与基线对比",
    type: Object,
  })
  @IsOptional()
  @IsObject()
  current?: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      "可选基线标签（如 prod-replica-a 或 pre-upgrade，最多 120 字）",
    maxLength: 120,
    example: "prod-replica-a",
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  baselineLabel?: string;

  @ApiPropertyOptional({
    description: "可选目标标签（省略 current 时默认为 live，最多 120 字）",
    maxLength: 120,
    example: "live",
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  currentLabel?: string;
}

export class ConfigDriftSecurityPostureDto implements ConfigDriftSecurityPosture {
  @ApiProperty({
    description: "JWT 签名与刷新密钥均满足强口令长度与非弱默认值校验",
  })
  jwtSecretStrong!: boolean;

  @ApiProperty({
    description:
      "Prometheus 抓取端点已禁用或已配置独立强 METRICS_SCRAPER_TOKEN",
  })
  metricsAuthEnabled!: boolean;

  @ApiProperty({
    description:
      "全局出站私网开关均关闭且无启用态 MCP Server 开启 allowPrivateNetwork",
  })
  ssrfStrict!: boolean;

  @ApiProperty({
    description: "控制面各出站通道的 allowPrivateNetwork 开关均处于关闭状态",
  })
  allowPrivateNetworkDisabled!: boolean;

  @ApiProperty({
    description: "CORS 来源白名单已显式收窄且不包含通配符或未豁免回环地址",
  })
  corsRestricted!: boolean;

  @ApiProperty({ description: "已配置 SEC_SECRETS_KEY 落库静态加密密钥" })
  secretsEncryptionConfigured!: boolean;

  @ApiProperty({ description: "TypeORM DB_SYNCHRONIZE 处于关闭状态" })
  dbSynchronizeDisabled!: boolean;
}

export class ConfigDriftFindingDto implements ConfigDriftFinding {
  @ApiProperty({
    description: "跨快照稳定对比键（dimension:code:target）",
    example: "executor_skew:EXECUTOR_PROTOCOL_OUTDATED:executor-node-1",
  })
  key!: string;

  @ApiProperty({ enum: [...CONFIG_DRIFT_DIMENSION_IDS] })
  dimension!: ConfigDriftDimensionId;

  @ApiProperty({ example: "EXECUTOR_PROTOCOL_OUTDATED" })
  code!: string;

  @ApiProperty({ enum: [...CONFIG_DRIFT_FINDING_SEVERITIES] })
  severity!: ConfigDriftFindingSeverity;

  @ApiProperty({ example: "executor-node-1" })
  target!: string;

  @ApiProperty({ description: "脱敏后的漂移项简短标题" })
  title!: string;

  @ApiProperty({
    description: "脱敏后的详细漂移说明（经 sanitizeSecrets 清洗）",
  })
  detail!: string;

  @ApiProperty({ description: "针对该漂移项的处置建议" })
  remediation!: string;

  @ApiProperty({
    description: "非密结构化观测字段（仅包含计数、版本号、布尔位与非密标签）",
    type: Object,
  })
  metadata!: Record<string, ConfigDriftPrimitive>;
}

export class ConfigDriftDimensionDto implements ConfigDriftDimension {
  @ApiProperty({ enum: [...CONFIG_DRIFT_DIMENSION_IDS] })
  id!: ConfigDriftDimensionId;

  @ApiProperty()
  title!: string;

  @ApiProperty({ enum: [...CONFIG_DRIFT_SEVERITIES] })
  status!: ConfigDriftSeverity;

  @ApiProperty({ minimum: 0, maximum: 100 })
  score!: number;

  @ApiProperty({
    description: "该维度的一个或多个数据源是否发生 fail-open 降级",
  })
  degraded!: boolean;

  @ApiPropertyOptional({ type: String, nullable: true })
  degradedReason!: string | null;

  @ApiProperty({ description: "维度一句话总结（脱敏）" })
  summary!: string;

  @ApiProperty()
  findingCount!: number;

  @ApiProperty()
  criticalCount!: number;

  @ApiProperty()
  warnCount!: number;

  @ApiProperty({
    description: "非密结构化指标（不含任何原始密钥、密码、API Key 或敏感 URL）",
    type: Object,
  })
  metrics!: Record<string, unknown>;
}

export class ConfigDriftRemediationStepDto implements ConfigDriftRemediationStep {
  @ApiProperty({ example: "remediate:migration_parity:MIGRATION_PENDING" })
  id!: string;

  @ApiProperty({ minimum: 1 })
  order!: number;

  @ApiProperty({ enum: [...CONFIG_DRIFT_REMEDIATION_PRIORITIES] })
  priority!: ConfigDriftRemediationPriority;

  @ApiProperty({ enum: [...CONFIG_DRIFT_DIMENSION_IDS] })
  dimension!: ConfigDriftDimensionId;

  @ApiProperty({ enum: [...CONFIG_DRIFT_FINDING_SEVERITIES] })
  severity!: ConfigDriftFindingSeverity;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  action!: string;

  @ApiProperty({ type: [String] })
  findingCodes!: string[];

  @ApiProperty()
  affectedCount!: number;
}

export class ConfigDriftCountsDto implements ConfigDriftCounts {
  @ApiProperty()
  totalFindings!: number;

  @ApiProperty()
  critical!: number;

  @ApiProperty()
  warn!: number;

  @ApiProperty()
  info!: number;

  @ApiProperty()
  cleanDimensions!: number;

  @ApiProperty()
  watchDimensions!: number;

  @ApiProperty()
  driftedDimensions!: number;

  @ApiProperty()
  degradedDimensions!: number;
}

/** `GET /api/health/config-drift/report` response DTO. */
export class ConfigDriftReportDto implements ConfigDriftAnalysisResult {
  @ApiProperty({ enum: [CONFIG_DRIFT_SCHEMA_VERSION] })
  schemaVersion!: typeof CONFIG_DRIFT_SCHEMA_VERSION;

  @ApiProperty({ description: "报告生成时间（ISO-8601 UTC）" })
  generatedAt!: string;

  @ApiProperty({
    description: "非密副本摘要标识（基于主机名与进程 PID 的截断 SHA-256）",
    example: "replica:a1b2c3d4e5f6",
  })
  replicaId!: string;

  @ApiProperty({
    description:
      "规范化非密配置形态的 64 位小写 SHA-256 指纹（同配置副本输出恒一致）",
    example: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  })
  fingerprintSha256!: string;

  @ApiProperty({ enum: [...CONFIG_DRIFT_SEVERITIES] })
  severity!: ConfigDriftSeverity;

  @ApiProperty({
    description: "综合漂移评分（0=完全对齐，100=严重漂移）",
    minimum: 0,
    maximum: 100,
  })
  driftScore!: number;

  @ApiProperty({ type: ConfigDriftCountsDto })
  counts!: ConfigDriftCountsDto;

  @ApiProperty({ type: [ConfigDriftDimensionDto] })
  dimensions!: ConfigDriftDimensionDto[];

  @ApiProperty({ type: [ConfigDriftFindingDto] })
  findings!: ConfigDriftFindingDto[];

  @ApiProperty({ type: [ConfigDriftRemediationStepDto] })
  remediationPlan!: ConfigDriftRemediationStepDto[];

  @ApiProperty({
    description: "本次 fail-open 降级的数据源标识列表",
    type: [String],
  })
  degradedSources!: string[];

  @ApiProperty({
    description:
      "脱敏且规范化的控制面快照（可直接保存并传入 POST /api/health/config-drift/compare）",
    type: Object,
  })
  snapshot!: ConfigDriftSnapshot;
}

export class ConfigDriftChangedFindingDto implements ConfigDriftChangedFinding {
  @ApiProperty()
  key!: string;

  @ApiProperty({ enum: [...CONFIG_DRIFT_DIMENSION_IDS] })
  dimension!: ConfigDriftDimensionId;

  @ApiProperty()
  code!: string;

  @ApiProperty()
  target!: string;

  @ApiProperty({ enum: [...CONFIG_DRIFT_FINDING_SEVERITIES] })
  previousSeverity!: ConfigDriftFindingSeverity;

  @ApiProperty({ enum: [...CONFIG_DRIFT_FINDING_SEVERITIES] })
  currentSeverity!: ConfigDriftFindingSeverity;

  @ApiProperty({ enum: [...CONFIG_DRIFT_CHANGE_DIRECTIONS] })
  direction!: ConfigDriftChangeDirection;

  @ApiProperty({ type: ConfigDriftFindingDto })
  before!: ConfigDriftFindingDto;

  @ApiProperty({ type: ConfigDriftFindingDto })
  after!: ConfigDriftFindingDto;

  @ApiProperty({ type: [String] })
  changedFields!: string[];
}

export class ConfigDriftDimensionDeltaDto implements ConfigDriftDimensionDelta {
  @ApiProperty({ enum: [...CONFIG_DRIFT_DIMENSION_IDS] })
  id!: ConfigDriftDimensionId;

  @ApiProperty()
  title!: string;

  @ApiProperty({ enum: [...CONFIG_DRIFT_SEVERITIES] })
  baselineStatus!: ConfigDriftSeverity;

  @ApiProperty({ enum: [...CONFIG_DRIFT_SEVERITIES] })
  currentStatus!: ConfigDriftSeverity;

  @ApiProperty()
  baselineScore!: number;

  @ApiProperty()
  currentScore!: number;

  @ApiProperty()
  scoreDelta!: number;

  @ApiProperty()
  addedCount!: number;

  @ApiProperty()
  removedCount!: number;

  @ApiProperty()
  changedCount!: number;
}

export class ConfigDriftConfigShapeDiffItemDto implements ConfigDriftConfigShapeDiffItem {
  @ApiProperty({ example: "securityPosture.corsRestricted" })
  path!: string;

  @ApiProperty({
    oneOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }],
    nullable: true,
  })
  baseline!: ConfigDriftPrimitive;

  @ApiProperty({
    oneOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }],
    nullable: true,
  })
  current!: ConfigDriftPrimitive;
}

export class ConfigDriftCompareSummaryDto implements ConfigDriftCompareSummary {
  @ApiProperty()
  addedCount!: number;

  @ApiProperty()
  removedCount!: number;

  @ApiProperty()
  changedCount!: number;

  @ApiProperty()
  unchangedCount!: number;

  @ApiProperty()
  regressedCount!: number;

  @ApiProperty()
  improvedCount!: number;

  @ApiProperty()
  configShapeDiffCount!: number;
}

/** `POST /api/health/config-drift/compare` response DTO. */
export class ConfigDriftCompareResponseDto implements ConfigDriftCompareResult {
  @ApiProperty({ enum: [CONFIG_DRIFT_SCHEMA_VERSION] })
  schemaVersion!: typeof CONFIG_DRIFT_SCHEMA_VERSION;

  @ApiProperty()
  comparedAt!: string;

  @ApiProperty({ description: "是否将基线与当前实时控制面状态进行对比" })
  comparedAgainstLive!: boolean;

  @ApiProperty()
  baselineLabel!: string;

  @ApiProperty()
  currentLabel!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  baselineGeneratedAt!: string | null;

  @ApiProperty()
  currentGeneratedAt!: string;

  @ApiProperty()
  baselineFingerprintSha256!: string;

  @ApiProperty()
  currentFingerprintSha256!: string;

  @ApiProperty()
  fingerprintChanged!: boolean;

  @ApiProperty({ enum: [...CONFIG_DRIFT_SEVERITIES] })
  severity!: ConfigDriftSeverity;

  @ApiProperty({ minimum: 0, maximum: 100 })
  driftScore!: number;

  @ApiProperty({ minimum: 0, maximum: 100 })
  baselineDriftScore!: number;

  @ApiProperty({ minimum: 0, maximum: 100 })
  currentDriftScore!: number;

  @ApiProperty()
  scoreDelta!: number;

  @ApiProperty({ type: ConfigDriftCompareSummaryDto })
  summary!: ConfigDriftCompareSummaryDto;

  @ApiProperty({ type: [ConfigDriftFindingDto] })
  addedFindings!: ConfigDriftFindingDto[];

  @ApiProperty({ type: [ConfigDriftFindingDto] })
  removedFindings!: ConfigDriftFindingDto[];

  @ApiProperty({ type: [ConfigDriftChangedFindingDto] })
  changedFindings!: ConfigDriftChangedFindingDto[];

  @ApiProperty({ type: [ConfigDriftDimensionDeltaDto] })
  dimensionDeltas!: ConfigDriftDimensionDeltaDto[];

  @ApiProperty({ type: [ConfigDriftConfigShapeDiffItemDto] })
  configShapeDiffs!: ConfigDriftConfigShapeDiffItemDto[];

  @ApiProperty({ type: [ConfigDriftRemediationStepDto] })
  remediationPlan!: ConfigDriftRemediationStepDto[];

  @ApiProperty({ type: [String] })
  degradedSources!: string[];
}
