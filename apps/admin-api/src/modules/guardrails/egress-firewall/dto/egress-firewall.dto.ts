import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import {
  DLP_FINDING_CATEGORIES,
  DLP_FINDING_LOCATIONS,
  DLP_FINDING_SEVERITIES,
  EGRESS_DESTINATION_ACTIONS,
  EGRESS_DESTINATION_REASON_CODES,
  EGRESS_FIREWALL_LIMITS,
  EGRESS_FIREWALL_VERDICTS,
  EGRESS_HTTP_METHODS,
  EGRESS_POLICY_PRESET_IDS,
  EGRESS_RISK_POSTURES,
  EGRESS_RULE_CATEGORIES,
  type DlpFindingCategory,
  type DlpFindingItem,
  type DlpFindingLocation,
  type DlpFindingSeverity,
  type EffectiveEgressPolicySummary,
  type EgressDestinationAction,
  type EgressDestinationDecision,
  type EgressDestinationReasonCode,
  type EgressFirewallRuleSummary,
  type EgressFirewallVerdict,
  type EgressHttpMethod,
  type EgressPolicyPresetId,
  type EgressPolicyPresetView,
  type EgressRiskPosture,
  type EgressRuleCategory,
} from "../egress-firewall.types";

// ── Request DTOs ─────────────────────────────────────────────────────────────

export class InspectEgressPayloadDto {
  @ApiProperty({
    description: "拟发起出站调用的目标 URL（仅允许 http/https，严禁内嵌凭据）",
    example: "https://api.github.com/repos/org/repo/issues",
    maxLength: EGRESS_FIREWALL_LIMITS.maxUrlLength,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(EGRESS_FIREWALL_LIMITS.maxUrlLength)
  targetUrl!: string;

  @ApiPropertyOptional({
    enum: [...EGRESS_HTTP_METHODS],
    default: "POST",
    description: "HTTP 请求方法",
  })
  @IsOptional()
  @IsIn(EGRESS_HTTP_METHODS)
  method?: EgressHttpMethod;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: { type: "string" },
    description:
      "可选：出站 HTTP 请求头（最多 50 项，单值 <= 4096 字符；将扫描 Authorization/Cookie/API Key 泄漏）",
    example: { "Content-Type": "application/json" },
  })
  @IsOptional()
  @IsObject()
  headers?: Record<string, string>;

  @ApiPropertyOptional({
    description:
      "可选：出站请求体文本（扫描上限严格限定为 256 KiB，超出部分将截断并标记 truncated=true）",
    maxLength: EGRESS_FIREWALL_LIMITS.maxDtoBodyLength,
  })
  @IsOptional()
  @IsString()
  @MaxLength(EGRESS_FIREWALL_LIMITS.maxDtoBodyLength)
  bodyText?: string;

  @ApiPropertyOptional({
    enum: [...EGRESS_POLICY_PRESET_IDS],
    default: "enterprise_saas_allowlist",
    description: "内置企业出站与 DLP 策略基线 ID",
  })
  @IsOptional()
  @IsIn(EGRESS_POLICY_PRESET_IDS)
  policyPreset?: EgressPolicyPresetId;

  @ApiPropertyOptional({
    type: [String],
    description:
      "可选：自定义白名单域名通配规则（提供后覆盖预设 allowDomains，最多 100 条）",
    example: ["api.github.com", "*.atlassian.net"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(EGRESS_FIREWALL_LIMITS.maxDomainPatterns)
  @IsString({ each: true })
  @MaxLength(EGRESS_FIREWALL_LIMITS.maxDomainPatternLength, { each: true })
  allowDomains?: string[];

  @ApiPropertyOptional({
    type: [String],
    description:
      "可选：自定义黑名单域名通配规则（拒绝优先，提供后覆盖预设 denyDomains，最多 100 条）",
    example: ["pastebin.com", "*.ngrok.io"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(EGRESS_FIREWALL_LIMITS.maxDomainPatterns)
  @IsString({ each: true })
  @MaxLength(EGRESS_FIREWALL_LIMITS.maxDomainPatternLength, { each: true })
  denyDomains?: string[];

  @ApiPropertyOptional({
    default: false,
    description:
      "可选：是否允许 RFC1918 私网目标（绝不放行云元数据、环回、链路本地、ULA 或 CGNAT）",
  })
  @IsOptional()
  @IsBoolean()
  allowPrivateNetwork?: boolean;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 500,
    default: EGRESS_FIREWALL_LIMITS.defaultMaxEmailCount,
    description: "可选：触发批量邮箱外泄告警的去重邮箱数量阈值（默认 5）",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(500)
  maxEmailCount?: number;

  @ApiPropertyOptional({
    default: true,
    description:
      "可选：高危 DLP 命中时是否直接阻断（false 时可降级为 require_approval，但目标域阻断不可降级）",
  })
  @IsOptional()
  @IsBoolean()
  blockOnHighRisk?: boolean;
}

export class TestEgressPolicyDto {
  @ApiProperty({
    type: [String],
    description: "待批量验证的候选出站 URL 列表（1..25 条）",
    minItems: 1,
    maxItems: EGRESS_FIREWALL_LIMITS.maxBatchUrls,
    example: [
      "https://api.github.com/repos/acme/app",
      "http://169.254.169.254/latest/meta-data/",
      "https://pastebin.com/raw/abc",
    ],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(EGRESS_FIREWALL_LIMITS.maxBatchUrls)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(EGRESS_FIREWALL_LIMITS.maxUrlLength, { each: true })
  urls!: string[];

  @ApiPropertyOptional({
    enum: [...EGRESS_POLICY_PRESET_IDS],
    description:
      "可选：作为基准的企业预设；不传则按纯自定义 allowDomains / denyDomains 规则集评估",
  })
  @IsOptional()
  @IsIn(EGRESS_POLICY_PRESET_IDS)
  policyPreset?: EgressPolicyPresetId;

  @ApiPropertyOptional({
    type: [String],
    description: "可选：允许域名通配列表（最多 100 条）",
    example: ["api.github.com", "*.github.com"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(EGRESS_FIREWALL_LIMITS.maxDomainPatterns)
  @IsString({ each: true })
  @MaxLength(EGRESS_FIREWALL_LIMITS.maxDomainPatternLength, { each: true })
  allowDomains?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "可选：拒绝域名通配列表（拒绝优先覆盖白名单，最多 100 条）",
    example: ["gist.github.com", "pastebin.com"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(EGRESS_FIREWALL_LIMITS.maxDomainPatterns)
  @IsString({ each: true })
  @MaxLength(EGRESS_FIREWALL_LIMITS.maxDomainPatternLength, { each: true })
  denyDomains?: string[];

  @ApiPropertyOptional({
    default: false,
    description:
      "可选：是否允许 RFC1918 私网目标（云元数据/环回/链路本地/ULA/CGNAT 始终拒绝）",
  })
  @IsOptional()
  @IsBoolean()
  allowPrivateNetwork?: boolean;
}

// ── Response DTOs ────────────────────────────────────────────────────────────

export class EgressPolicyPresetViewDto implements EgressPolicyPresetView {
  @ApiProperty({ enum: [...EGRESS_POLICY_PRESET_IDS] })
  id!: EgressPolicyPresetId;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  nameZh!: string;

  @ApiProperty()
  description!: string;

  @ApiProperty()
  descriptionZh!: string;

  @ApiProperty({ enum: [...EGRESS_RISK_POSTURES] })
  riskPosture!: EgressRiskPosture;

  @ApiProperty()
  allowPrivateNetwork!: boolean;

  @ApiProperty()
  blockOnHighRisk!: boolean;

  @ApiProperty()
  maxEmailCount!: number;

  @ApiProperty({ type: [String] })
  allowDomains!: string[];

  @ApiProperty({ type: [String] })
  denyDomains!: string[];

  @ApiProperty({ enum: [...DLP_FINDING_CATEGORIES], isArray: true })
  dlpCategoriesEnabled!: DlpFindingCategory[];

  @ApiProperty({ type: [String] })
  recommendedFor!: string[];
}

export class EgressFirewallRuleSummaryDto implements EgressFirewallRuleSummary {
  @ApiProperty()
  id!: string;

  @ApiProperty({ enum: [...EGRESS_RULE_CATEGORIES] })
  category!: EgressRuleCategory;

  @ApiProperty({ enum: [...DLP_FINDING_SEVERITIES] })
  severity!: DlpFindingSeverity;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  titleZh!: string;

  @ApiProperty()
  description!: string;

  @ApiProperty()
  descriptionZh!: string;

  @ApiProperty({ enum: [...EGRESS_FIREWALL_VERDICTS] })
  defaultAction!: EgressFirewallVerdict;
}

export class EgressFirewallLimitsDto {
  @ApiProperty()
  maxInspectBytes!: number;

  @ApiProperty()
  maxBatchUrls!: number;

  @ApiProperty()
  maxDomainPatterns!: number;

  @ApiProperty()
  defaultMaxEmailCount!: number;

  @ApiProperty()
  csvRowBurstThreshold!: number;

  @ApiProperty()
  base64BlobMinBytes!: number;
}

export class EgressFirewallPresetsResponseDto {
  @ApiProperty({ type: [EgressPolicyPresetViewDto] })
  presets!: EgressPolicyPresetViewDto[];

  @ApiProperty({ type: [EgressFirewallRuleSummaryDto] })
  rules!: EgressFirewallRuleSummaryDto[];

  @ApiProperty({ type: EgressFirewallLimitsDto })
  limits!: EgressFirewallLimitsDto;
}

export class EgressDestinationDecisionDto implements EgressDestinationDecision {
  @ApiProperty()
  allowed!: boolean;

  @ApiProperty({ enum: [...EGRESS_DESTINATION_ACTIONS] })
  action!: EgressDestinationAction;

  @ApiProperty({ enum: [...EGRESS_DESTINATION_REASON_CODES] })
  reasonCode!: EgressDestinationReasonCode;

  @ApiProperty()
  reason!: string;

  @ApiProperty()
  sanitizedUrl!: string;

  @ApiProperty({ nullable: true, type: String })
  scheme!: string | null;

  @ApiProperty({ nullable: true, type: String })
  host!: string | null;

  @ApiProperty({ nullable: true, type: Number })
  port!: number | null;

  @ApiProperty({ nullable: true, type: String })
  addressCategory!: string | null;

  @ApiProperty()
  isCloudMetadata!: boolean;

  @ApiProperty()
  ssrfBlocked!: boolean;

  @ApiProperty({ nullable: true, type: String })
  matchedDenyPattern!: string | null;

  @ApiProperty({ nullable: true, type: String })
  matchedAllowPattern!: string | null;

  @ApiProperty()
  denyOverridesAllow!: boolean;
}

export class DlpFindingItemDto implements DlpFindingItem {
  @ApiProperty()
  ruleId!: string;

  @ApiProperty({ enum: [...DLP_FINDING_CATEGORIES] })
  category!: DlpFindingCategory;

  @ApiProperty({ enum: [...DLP_FINDING_SEVERITIES] })
  severity!: DlpFindingSeverity;

  @ApiProperty({ enum: [...DLP_FINDING_LOCATIONS] })
  location!: DlpFindingLocation;

  @ApiProperty({ nullable: true, type: String })
  fieldName!: string | null;

  @ApiProperty()
  count!: number;

  @ApiProperty({
    description: "脱敏摘要片段，绝不包含原始敏感密钥或明文凭据",
  })
  maskedSnippet!: string;

  @ApiProperty()
  weight!: number;

  @ApiProperty()
  reason!: string;
}

export class EffectiveEgressPolicySummaryDto implements EffectiveEgressPolicySummary {
  @ApiProperty({ enum: [...EGRESS_POLICY_PRESET_IDS] })
  policyPreset!: EgressPolicyPresetId;

  @ApiProperty({ type: [String] })
  allowDomains!: string[];

  @ApiProperty({ type: [String] })
  denyDomains!: string[];

  @ApiProperty()
  allowPrivateNetwork!: boolean;

  @ApiProperty()
  maxEmailCount!: number;

  @ApiProperty()
  blockOnHighRisk!: boolean;
}

export class InspectEgressPayloadResponseDto {
  @ApiProperty({ enum: [...EGRESS_FIREWALL_VERDICTS] })
  verdict!: EgressFirewallVerdict;

  @ApiProperty({ minimum: 0, maximum: 100 })
  riskScore!: number;

  @ApiProperty({ type: EgressDestinationDecisionDto })
  destinationDecision!: EgressDestinationDecisionDto;

  @ApiProperty({ type: [DlpFindingItemDto] })
  dlpFindings!: DlpFindingItemDto[];

  @ApiProperty({
    description: "经 sanitizeSecrets 与拓扑/批量规则打码后的预览文本",
  })
  redactedPreview!: string;

  @ApiProperty({
    description: "实际扫描的 UTF-8 字节数（不超过 256 KiB）",
  })
  inspectedBytes!: number;

  @ApiProperty({
    description: "输入是否超出 256 KiB 扫描上限并被安全截断",
  })
  truncated!: boolean;

  @ApiProperty({ type: EffectiveEgressPolicySummaryDto })
  effectivePolicy!: EffectiveEgressPolicySummaryDto;

  @ApiProperty()
  evaluatedAt!: string;
}

export class TestEgressPolicyResultItemDto {
  @ApiProperty()
  index!: number;

  @ApiProperty({
    description: "已脱敏凭据与查询密钥的输入 URL",
  })
  inputUrl!: string;

  @ApiProperty({ type: EgressDestinationDecisionDto })
  decision!: EgressDestinationDecisionDto;
}

export class TestEgressPolicySummaryDto {
  @ApiProperty()
  total!: number;

  @ApiProperty()
  allowed!: number;

  @ApiProperty()
  blocked!: number;

  @ApiProperty()
  ssrfBlocked!: number;

  @ApiProperty()
  metadataBlocked!: number;

  @ApiProperty()
  denyOverridesAllowCount!: number;

  @ApiProperty()
  invalidUrlCount!: number;
}

export class TestEgressPolicyResponseDto {
  @ApiProperty({ type: [String] })
  effectiveAllowDomains!: string[];

  @ApiProperty({ type: [String] })
  effectiveDenyDomains!: string[];

  @ApiProperty()
  allowPrivateNetwork!: boolean;

  @ApiProperty({ nullable: true, enum: [...EGRESS_POLICY_PRESET_IDS] })
  policyPreset!: EgressPolicyPresetId | null;

  @ApiProperty({ type: [TestEgressPolicyResultItemDto] })
  results!: TestEgressPolicyResultItemDto[];

  @ApiProperty({ type: TestEgressPolicySummaryDto })
  summary!: TestEgressPolicySummaryDto;

  @ApiProperty()
  evaluatedAt!: string;
}
