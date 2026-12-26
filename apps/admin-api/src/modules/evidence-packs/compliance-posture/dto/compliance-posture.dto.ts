import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import { IsBoolean, IsInt, IsOptional, Max, Min } from "class-validator";

/** 合规态势总体评级（A: 90..100, B: 75..89, C: 60..74, D: 0..59）。 */
export const COMPLIANCE_POSTURE_GRADES = ["A", "B", "C", "D"] as const;
export type CompliancePostureGrade = (typeof COMPLIANCE_POSTURE_GRADES)[number];

/** 单项治理控制点体检状态（degraded 表示底层表查询失败已 fail-open 降级）。 */
export const COMPLIANCE_CONTROL_STATUSES = [
  "pass",
  "warn",
  "fail",
  "degraded",
] as const;
export type ComplianceControlStatus =
  (typeof COMPLIANCE_CONTROL_STATUSES)[number];

/** 企业治理控制域分类。 */
export const COMPLIANCE_CONTROL_CATEGORIES = [
  "execution_isolation",
  "content_security",
  "identity_credentials",
  "integration_security",
  "cost_governance",
  "human_in_the_loop",
  "emergency_control",
  "audit_compliance",
] as const;
export type ComplianceControlCategory =
  (typeof COMPLIANCE_CONTROL_CATEGORIES)[number];

/** 10 项企业级治理控制点稳定标识。 */
export const COMPLIANCE_CONTROL_IDS = [
  "sandbox_isolation_coverage",
  "outbound_guardrail_enabled",
  "credential_hygiene",
  "mcp_probe_health",
  "budget_cap_and_alerts",
  "approval_policy_coverage",
  "kill_switch_readiness",
  "high_risk_tool_boundary_guard",
  "data_retention_governance",
  "audit_chain_and_evidence_readiness",
] as const;
export type ComplianceControlId = (typeof COMPLIANCE_CONTROL_IDS)[number];

export type ComplianceMetricValue = number | string | boolean | null;

function transformOptionalBoolean({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return value;
}

/** GET /api/evidence-packs/compliance-posture 查询参数。 */
export class CompliancePostureQueryDto {
  @ApiPropertyOptional({
    minimum: 1,
    maximum: 90,
    default: 14,
    description: "凭据与 API Key 临期预警窗口（天，默认 14，范围 1..90）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  expiringWithinDays?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 720,
    default: 24,
    description: "待审批单滞留超时阈值（小时，默认 24，范围 1..720）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(720)
  staleApprovalHours?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 720,
    default: 24,
    description: "MCP 外部服务探活陈旧阈值（小时，默认 24，范围 1..720）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(720)
  mcpStaleProbeHours?: number;

  @ApiPropertyOptional({
    default: true,
    description:
      "是否在响应中内联一键可导出的 Markdown 合规就绪报告（默认 true）",
  })
  @IsOptional()
  @Transform(transformOptionalBoolean)
  @IsBoolean()
  includeMarkdown?: boolean;
}

/** 体检生效参数回显。 */
export class CompliancePostureParametersDto {
  @ApiProperty({ example: 14, description: "凭据临期窗口（天）" })
  expiringWithinDays: number;

  @ApiProperty({ example: 24, description: "审批滞留阈值（小时）" })
  staleApprovalHours: number;

  @ApiProperty({ example: 24, description: "MCP 探活陈旧阈值（小时）" })
  mcpStaleProbeHours: number;
}

/** 单项治理控制点评估结果。 */
export class ComplianceControlResultDto {
  @ApiProperty({
    enum: COMPLIANCE_CONTROL_IDS,
    example: "sandbox_isolation_coverage",
    description: "控制点唯一标识",
  })
  id: ComplianceControlId;

  @ApiProperty({
    enum: COMPLIANCE_CONTROL_CATEGORIES,
    example: "execution_isolation",
    description: "所属治理控制域",
  })
  category: ComplianceControlCategory;

  @ApiProperty({
    example: "沙箱隔离策略覆盖",
    description: "控制点可读名称",
  })
  title: string;

  @ApiProperty({
    enum: COMPLIANCE_CONTROL_STATUSES,
    example: "pass",
    description: "控制点状态：pass | warn | fail | degraded",
  })
  status: ComplianceControlStatus;

  @ApiProperty({
    example: 12,
    description: "该控制点在总分 100 中的权重分值",
  })
  weight: number;

  @ApiProperty({
    example: 12,
    description: "该控制点实际得分（0..weight）",
  })
  score: number;

  @ApiProperty({
    example: 100,
    description: "该控制点达成率（0..100）",
  })
  scoreRatio: number;

  @ApiProperty({
    example: "已启用全局严格沙箱基线且全部开启 fail-closed 保护",
    description: "单行审计结论摘要",
  })
  summary: string;

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "可复核的结构化量化指标（不含任何凭据密文或明文）",
  })
  metrics: Record<string, ComplianceMetricValue>;

  @ApiProperty({
    type: [String],
    description: "可落地的整改建议列表（完全达标时为空）",
  })
  recommendations: string[];

  @ApiProperty({
    type: [String],
    example: ["sandbox_policies", "employee", "projects"],
    description: "参与聚合的只读数据表清单",
  })
  dataSources: string[];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "当控制点 fail-open 降级时的脱敏失败原因",
  })
  degradedReason: string | null;
}

/** 治理合规态势体检汇总统计。 */
export class CompliancePostureSummaryDto {
  @ApiProperty({ example: 10, description: "参与体检的控制点总数" })
  totalControls: number;

  @ApiProperty({ example: 8, description: "达标控制点数（pass）" })
  passCount: number;

  @ApiProperty({ example: 1, description: "预警控制点数（warn）" })
  warnCount: number;

  @ApiProperty({ example: 1, description: "不达标控制点数（fail）" })
  failCount: number;

  @ApiProperty({ example: 0, description: "容错降级控制点数（degraded）" })
  degradedCount: number;

  @ApiProperty({ example: 100, description: "满分权重合计" })
  maxPossibleScore: number;

  @ApiProperty({ example: 86, description: "累计实得总分（0..100）" })
  earnedScore: number;

  @ApiProperty({
    type: [String],
    description: "按优先级排序的核心风险与整改摘要",
  })
  topRisks: string[];
}

/** GET /api/evidence-packs/compliance-posture 响应体。 */
export class CompliancePostureReportDto {
  @ApiProperty({
    example: "2026-12-26T19:45:00.000Z",
    description: "体检生成时间戳（ISO 8601）",
  })
  generatedAt: string;

  @ApiProperty({
    minimum: 0,
    maximum: 100,
    example: 88,
    description: "企业治理合规总分（0..100）",
  })
  overallScore: number;

  @ApiProperty({
    enum: COMPLIANCE_POSTURE_GRADES,
    example: "B",
    description: "合规等级：A（≥90）/ B（75..89）/ C（60..74）/ D（<60）",
  })
  grade: CompliancePostureGrade;

  @ApiProperty({
    example: true,
    description: "是否达到外部审计就绪标准（总分 ≥ 80 且无 fail/degraded 项）",
  })
  auditReady: boolean;

  @ApiProperty({ type: CompliancePostureSummaryDto })
  summary: CompliancePostureSummaryDto;

  @ApiProperty({ type: CompliancePostureParametersDto })
  parameters: CompliancePostureParametersDto;

  @ApiProperty({ type: [ComplianceControlResultDto] })
  controls: ComplianceControlResultDto[];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      "一键可导出的 Markdown 合规就绪报告正文（includeMarkdown=false 时为 null）",
  })
  markdownReport: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      "Markdown 报告的 UTF-8 SHA-256 指纹（用于审计留证验签；无报告时为 null）",
  })
  reportSha256: string | null;
}
