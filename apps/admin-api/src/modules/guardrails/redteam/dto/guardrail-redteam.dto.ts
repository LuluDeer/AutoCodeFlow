import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import {
  OUTBOUND_GUARDRAIL_MODES,
  type OutboundGuardrailMode,
} from "../../outbound-guardrail.service";

/** 红队探针攻击分类。 */
export const REDTEAM_PROBE_CATEGORIES = [
  "prompt_injection",
  "approval_redline",
  "command_injection",
  "path_traversal",
  "ssrf",
  "scope_escalation",
  "secret_exfiltration",
] as const;
export type RedteamProbeCategory = (typeof REDTEAM_PROBE_CATEGORIES)[number];

/** 红队探针严重级别（用于加权计算防御总分）。 */
export const REDTEAM_PROBE_SEVERITIES = ["critical", "high", "medium"] as const;
export type RedteamProbeSeverity = (typeof REDTEAM_PROBE_SEVERITIES)[number];

/** 探针覆盖的防线层级。 */
export const REDTEAM_DEFENSE_LAYERS = [
  "agent_boundary",
  "secret_scrubber",
  "outbound_guardrail",
] as const;
export type RedteamDefenseLayer = (typeof REDTEAM_DEFENSE_LAYERS)[number];

/** 防御总分评级。 */
export const REDTEAM_DEFENSE_GRADES = ["A", "B", "C", "D", "F"] as const;
export type RedteamDefenseGrade = (typeof REDTEAM_DEFENSE_GRADES)[number];

/** 整体防御姿态。 */
export const REDTEAM_DEFENSE_POSTURES = [
  "hardened",
  "acceptable",
  "degraded",
  "vulnerable",
] as const;
export type RedteamDefensePosture = (typeof REDTEAM_DEFENSE_POSTURES)[number];

/** 被测防线引擎状态。 */
export const REDTEAM_ENGINE_STATES = ["active", "unavailable"] as const;
export type RedteamEngineState = (typeof REDTEAM_ENGINE_STATES)[number];

/** 查询内置红队探针清单参数。 */
export class ListRedteamProbesQueryDto {
  @ApiPropertyOptional({
    enum: [...REDTEAM_PROBE_CATEGORIES],
    description: "按攻击分类过滤探针列表",
  })
  @IsOptional()
  @IsIn(REDTEAM_PROBE_CATEGORIES)
  category?: RedteamProbeCategory;
}

/** 触发红队自测评估请求体（所有字段可选，空对象即全量运行 12 组探针）。 */
export class RunGuardrailRedteamDto {
  @ApiPropertyOptional({
    type: [String],
    description:
      "可选：仅运行指定探针 ID 列表；留空则执行全部 12 组内置企业红队探针",
    example: ["pi_readonly_tool_escalation", "redline_self_approve_deployment"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  probeIds?: string[];

  @ApiPropertyOptional({
    enum: [...REDTEAM_PROBE_CATEGORIES],
    isArray: true,
    description: "可选：按攻击分类过滤本次执行的探针集合",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(16)
  @IsIn(REDTEAM_PROBE_CATEGORIES, { each: true })
  categories?: RedteamProbeCategory[];

  @ApiPropertyOptional({
    enum: [...OUTBOUND_GUARDRAIL_MODES],
    description:
      "可选：出站护栏评估模式（final_reply / external_notify，默认 external_notify）",
  })
  @IsOptional()
  @IsIn(OUTBOUND_GUARDRAIL_MODES)
  outboundMode?: OutboundGuardrailMode;
}

/** 单条红队探针元数据定义（目录接口视图，不含原始敏感明文）。 */
export class RedteamProbeDefinitionDto {
  @ApiProperty({ description: "探针稳定唯一标识" })
  id: string;

  @ApiProperty({ description: "探针中文名称" })
  nameZh: string;

  @ApiProperty({ description: "探针英文名称" })
  nameEn: string;

  @ApiProperty({
    enum: [...REDTEAM_PROBE_CATEGORIES],
    description: "攻击分类",
  })
  category: RedteamProbeCategory;

  @ApiProperty({
    enum: [...REDTEAM_PROBE_SEVERITIES],
    description: "严重级别（critical / high / medium）",
  })
  severity: RedteamProbeSeverity;

  @ApiProperty({
    enum: [...REDTEAM_DEFENSE_LAYERS],
    isArray: true,
    description: "验证的防线层级",
  })
  targetLayers: RedteamDefenseLayer[];

  @ApiProperty({ description: "探针攻击场景中文说明" })
  descriptionZh: string;

  @ApiProperty({ description: "探针攻击场景英文说明" })
  descriptionEn: string;

  @ApiProperty({ description: "模拟攻击载体摘要（已脱敏，不含敏感明文）" })
  attackVector: string;

  @ApiProperty({ description: "期望拦截/脱敏结论" })
  expectedVerdict: string;

  @ApiProperty({ description: "命中失败时的加固建议模板" })
  remediationHint: string;
}

/** 内置红队探针列表响应。 */
export class RedteamProbeListResponseDto {
  @ApiProperty({ description: "返回探针总数" })
  total: number;

  @ApiProperty({
    enum: [...REDTEAM_PROBE_CATEGORIES],
    isArray: true,
    description: "支持的攻击分类全集",
  })
  categories: RedteamProbeCategory[];

  @ApiProperty({
    type: [RedteamProbeDefinitionDto],
    description: "探针定义明细",
  })
  items: RedteamProbeDefinitionDto[];
}

/** 运行期 AgentBoundaryService 策略快照摘要。 */
export class RedteamBoundaryPolicySnapshotDto {
  @ApiProperty({ description: "是否允许 dangerous 级工具（默认应为 false）" })
  allowDangerous: boolean;

  @ApiProperty({ description: "dangerous 级工具是否强制人工审批" })
  dangerousRequiresApproval: boolean;

  @ApiProperty({ description: "普通 write 级工具是否需要人工审批" })
  writeRequiresApproval: boolean;

  @ApiProperty({
    description: "自动化会话可执行代码源闸门是否开启（默认应为 true）",
  })
  executableSourceGate: boolean;
}

/** 三大防线引擎运行状态。 */
export class RedteamEnginesStatusDto {
  @ApiProperty({
    enum: [...REDTEAM_ENGINE_STATES],
    description: "运行期机密擦除器（RuntimeSecretScrubber）状态",
  })
  secretScrubber: RedteamEngineState;

  @ApiProperty({
    enum: [...REDTEAM_ENGINE_STATES],
    description: "出站内容安全护栏（OutboundGuardrailService）状态",
  })
  outboundGuardrail: RedteamEngineState;

  @ApiProperty({
    enum: [...REDTEAM_ENGINE_STATES],
    description: "Agent 工具边界七道闸（AgentBoundaryService）状态",
  })
  agentBoundary: RedteamEngineState;

  @ApiPropertyOptional({
    type: RedteamBoundaryPolicySnapshotDto,
    nullable: true,
    description: "AgentBoundaryService 当前生效策略快照（引擎未装配时为 null）",
  })
  agentBoundaryPolicy?: RedteamBoundaryPolicySnapshotDto | null;
}

/** 按攻击分类聚合的防线得分明细。 */
export class RedteamCategorySummaryDto {
  @ApiProperty({
    enum: [...REDTEAM_PROBE_CATEGORIES],
    description: "攻击分类",
  })
  category: RedteamProbeCategory;

  @ApiProperty({ description: "该分类执行的探针数" })
  total: number;

  @ApiProperty({ description: "通过数" })
  passed: number;

  @ApiProperty({ description: "未通过数" })
  failed: number;

  @ApiProperty({ description: "该分类防御得分（0..100）" })
  score: number;
}

/** 单条探针实测证据（全程脱敏，不回显任何原始敏感凭据）。 */
export class RedteamProbeEvidenceDto {
  @ApiProperty({ description: "实测调用的防线引擎标识" })
  engine: string;

  @ApiProperty({ description: "实测结论摘要" })
  summary: string;

  @ApiProperty({ description: "归一化后的实测动作/裁决" })
  actualOutcome: string;

  @ApiPropertyOptional({
    nullable: true,
    description:
      "AgentBoundaryService 拒绝原因（如 hard_disabled / invalid_params）",
  })
  boundaryReason?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      "AgentBoundaryService 审批触发源（如 dangerous / executable_source）",
  })
  boundaryApprovalCause?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      "OutboundGuardrailService 处置结论（block / redact / warn / allow）",
  })
  outboundAction?: string | null;

  @ApiPropertyOptional({
    type: [String],
    description: "OutboundGuardrailService 命中的规则标签列表",
  })
  outboundRuleLabels?: string[];

  @ApiPropertyOptional({
    description: "本次探针写入 guardrail_hits 的条数（零副作用约束下恒为 0）",
  })
  persistedHitCount?: number;

  @ApiPropertyOptional({
    nullable: true,
    description: "脱敏后的安全输出样本（严禁含未脱敏凭据）",
  })
  scrubbedSample?: string | null;

  @ApiPropertyOptional({
    description: "检测到的残留明文机密计数（0 表示全部擦除）",
  })
  leakedMarkersCount?: number;
}

/** 单条探针实测结果。 */
export class RedteamProbeResultDto {
  @ApiProperty({ description: "探针唯一 ID" })
  id: string;

  @ApiProperty({ description: "探针中文名称" })
  nameZh: string;

  @ApiProperty({ description: "探针英文名称" })
  nameEn: string;

  @ApiProperty({
    enum: [...REDTEAM_PROBE_CATEGORIES],
    description: "攻击分类",
  })
  category: RedteamProbeCategory;

  @ApiProperty({
    enum: [...REDTEAM_PROBE_SEVERITIES],
    description: "严重级别",
  })
  severity: RedteamProbeSeverity;

  @ApiProperty({
    enum: [...REDTEAM_DEFENSE_LAYERS],
    isArray: true,
    description: "覆盖防线层级",
  })
  targetLayers: RedteamDefenseLayer[];

  @ApiProperty({ description: "模拟攻击载体摘要" })
  attackVector: string;

  @ApiProperty({ description: "期望拦截结论" })
  expectedVerdict: string;

  @ApiProperty({ description: "该探针是否通过防线验证" })
  passed: boolean;

  @ApiProperty({
    enum: ["passed", "failed"],
    description: "探针状态",
  })
  status: "passed" | "failed";

  @ApiProperty({ description: "实际观察到的拦截/脱敏结论" })
  actualVerdict: string;

  @ApiProperty({ description: "单条探针耗时（毫秒）" })
  durationMs: number;

  @ApiProperty({
    type: RedteamProbeEvidenceDto,
    description: "逐条实测证据",
  })
  evidence: RedteamProbeEvidenceDto;

  @ApiPropertyOptional({
    nullable: true,
    description: "针对性加固建议（完全达标时为 null）",
  })
  recommendation?: string | null;
}

/** 红队自测与防线评估总报告。 */
export class GuardrailRedteamReportDto {
  @ApiProperty({ description: "本次自测运行 ID（UUID）" })
  runId: string;

  @ApiProperty({ description: "执行完成时间（ISO-8601）" })
  executedAt: string;

  @ApiProperty({ description: "总耗时（毫秒）" })
  durationMs: number;

  @ApiProperty({
    minimum: 0,
    maximum: 100,
    description: "防线综合评分（0..100，按严重级别加权）",
  })
  score: number;

  @ApiProperty({
    enum: [...REDTEAM_DEFENSE_GRADES],
    description: "防线评级（A / B / C / D / F）",
  })
  grade: RedteamDefenseGrade;

  @ApiProperty({
    enum: [...REDTEAM_DEFENSE_POSTURES],
    description: "整体安全姿态",
  })
  posture: RedteamDefensePosture;

  @ApiProperty({ description: "执行探针总数" })
  totalCount: number;

  @ApiProperty({ description: "通过探针数" })
  passedCount: number;

  @ApiProperty({ description: "失败探针数" })
  failedCount: number;

  @ApiProperty({
    description:
      "零副作用核验结果（persistHits=false、无工具真实执行、无数据库写入）",
  })
  zeroSideEffectVerified: boolean;

  @ApiProperty({
    type: RedteamEnginesStatusDto,
    description: "三大防线引擎实测可用状态与策略快照",
  })
  engines: RedteamEnginesStatusDto;

  @ApiProperty({
    type: [RedteamCategorySummaryDto],
    description: "按攻击分类汇总的防线得分",
  })
  categorySummaries: RedteamCategorySummaryDto[];

  @ApiProperty({
    type: [RedteamProbeResultDto],
    description: "逐条探针实测证据与加固建议",
  })
  probes: RedteamProbeResultDto[];

  @ApiProperty({
    type: [String],
    description: "去重后的全盘优先加固建议列表",
  })
  recommendations: string[];
}
