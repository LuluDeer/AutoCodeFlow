/**
 * Outbound Egress Allowlist Governance & Tool-Call Data Exfiltration (DLP) Firewall
 * domain types, limits, built-in enterprise presets, and rule metadata.
 *
 * Inspired by R6 (trusted gateway / untrusted execution egress boundary) and
 * R13 (credential isolation & outbound exfiltration defense). Zero DB migration.
 */

export const EGRESS_POLICY_PRESET_IDS = [
  "strict_zero_egress",
  "enterprise_saas_allowlist",
  "dev_git_and_registry",
] as const;
export type EgressPolicyPresetId = (typeof EGRESS_POLICY_PRESET_IDS)[number];

export const EGRESS_HTTP_METHODS = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
] as const;
export type EgressHttpMethod = (typeof EGRESS_HTTP_METHODS)[number];

export const EGRESS_FIREWALL_VERDICTS = [
  "allow",
  "redact_and_allow",
  "require_approval",
  "block",
] as const;
export type EgressFirewallVerdict = (typeof EGRESS_FIREWALL_VERDICTS)[number];

export const EGRESS_DESTINATION_ACTIONS = ["allow", "block"] as const;
export type EgressDestinationAction =
  (typeof EGRESS_DESTINATION_ACTIONS)[number];

export const EGRESS_DESTINATION_REASON_CODES = [
  "allowed_by_allowlist",
  "allowed_no_allowlist",
  "invalid_url",
  "unsupported_scheme",
  "embedded_userinfo",
  "ssrf_cloud_metadata",
  "ssrf_loopback",
  "ssrf_private_network",
  "ssrf_link_local",
  "ssrf_ula",
  "ssrf_cgnat",
  "ssrf_restricted_network",
  "denied_by_rule",
  "denied_override_allow",
  "not_in_allowlist",
  "zero_egress_policy",
] as const;
export type EgressDestinationReasonCode =
  (typeof EGRESS_DESTINATION_REASON_CODES)[number];

export const DLP_FINDING_CATEGORIES = [
  "api_secret",
  "auth_credential",
  "private_key",
  "internal_topology",
  "bulk_pii",
  "encoded_exfiltration",
] as const;
export type DlpFindingCategory = (typeof DLP_FINDING_CATEGORIES)[number];

export const DLP_FINDING_SEVERITIES = [
  "critical",
  "high",
  "medium",
  "low",
] as const;
export type DlpFindingSeverity = (typeof DLP_FINDING_SEVERITIES)[number];

export const DLP_FINDING_LOCATIONS = ["body", "header", "url_query"] as const;
export type DlpFindingLocation = (typeof DLP_FINDING_LOCATIONS)[number];

export const EGRESS_RISK_POSTURES = [
  "strict",
  "balanced",
  "developer",
] as const;
export type EgressRiskPosture = (typeof EGRESS_RISK_POSTURES)[number];

export const EGRESS_RULE_CATEGORIES = [
  ...DLP_FINDING_CATEGORIES,
  "ssrf_guard",
  "domain_policy",
] as const;
export type EgressRuleCategory = (typeof EGRESS_RULE_CATEGORIES)[number];

/** Bounded runtime & validation limits guaranteeing linear-time scans. */
export const EGRESS_FIREWALL_LIMITS = Object.freeze({
  /** Maximum UTF-8 byte budget scanned across body, headers, and query (256 KiB). */
  maxInspectBytes: 262_144,
  /** Maximum candidate URLs accepted by batch policy evaluation. */
  maxBatchUrls: 25,
  /** Maximum domain glob patterns allowed per allowDomains / denyDomains list. */
  maxDomainPatterns: 100,
  /** Default distinct email count threshold for bulk PII exfiltration detection. */
  defaultMaxEmailCount: 5,
  /** Minimum structured delimited rows to flag a CSV/TSV row burst. */
  csvRowBurstThreshold: 25,
  /** Minimum contiguous base64 payload length (chars) to flag disguised exfiltration (4 KiB). */
  base64BlobMinBytes: 4_096,
  /** Maximum HTTP headers inspected per request. */
  maxHeadersCount: 50,
  /** Maximum single header value length accepted. */
  maxHeaderValueLength: 4_096,
  /** Maximum URL length accepted. */
  maxUrlLength: 2_048,
  /** Maximum domain glob pattern length accepted. */
  maxDomainPatternLength: 255,
  /** Maximum length of `redactedPreview` returned to callers. */
  maxRedactedPreviewLength: 2_000,
  /** Maximum raw body length accepted by DTO before bounded 256 KiB slicing. */
  maxDtoBodyLength: 524_288,
});

export interface EgressPolicyPresetView {
  id: EgressPolicyPresetId;
  name: string;
  nameZh: string;
  description: string;
  descriptionZh: string;
  riskPosture: EgressRiskPosture;
  allowPrivateNetwork: boolean;
  blockOnHighRisk: boolean;
  maxEmailCount: number;
  allowDomains: string[];
  denyDomains: string[];
  dlpCategoriesEnabled: DlpFindingCategory[];
  recommendedFor: string[];
}

export interface EgressFirewallRuleSummary {
  id: string;
  category: EgressRuleCategory;
  severity: DlpFindingSeverity;
  title: string;
  titleZh: string;
  description: string;
  descriptionZh: string;
  defaultAction: EgressFirewallVerdict;
}

export interface EgressDestinationDecision {
  allowed: boolean;
  action: EgressDestinationAction;
  reasonCode: EgressDestinationReasonCode;
  reason: string;
  sanitizedUrl: string;
  scheme: string | null;
  host: string | null;
  port: number | null;
  addressCategory: string | null;
  isCloudMetadata: boolean;
  ssrfBlocked: boolean;
  matchedDenyPattern: string | null;
  matchedAllowPattern: string | null;
  denyOverridesAllow: boolean;
}

export interface DlpFindingItem {
  ruleId: string;
  category: DlpFindingCategory;
  severity: DlpFindingSeverity;
  location: DlpFindingLocation;
  fieldName: string | null;
  count: number;
  maskedSnippet: string;
  weight: number;
  reason: string;
}

export interface EffectiveEgressPolicySummary {
  policyPreset: EgressPolicyPresetId;
  allowDomains: string[];
  denyDomains: string[];
  allowPrivateNetwork: boolean;
  maxEmailCount: number;
  blockOnHighRisk: boolean;
}

export interface EvaluateEgressDestinationOptions {
  allowDomains?: readonly string[];
  denyDomains?: readonly string[];
  allowPrivateNetwork?: boolean;
  /** When true and allowDomains is empty, all non-SSRF targets are denied by default. */
  zeroEgressWhenEmptyAllowlist?: boolean;
}

export interface ScanOutboundPayloadInput {
  bodyText?: string;
  headers?: Readonly<Record<string, string>>;
  urlQuery?: string;
  maxEmailCount?: number;
  maxInspectBytes?: number;
}

export interface ScanOutboundPayloadResult {
  findings: DlpFindingItem[];
  dlpRiskScore: number;
  redactedPreview: string;
  inspectedBytes: number;
  truncated: boolean;
}

export interface EvaluateEgressRequestInput {
  targetUrl: string;
  method?: EgressHttpMethod;
  headers?: Readonly<Record<string, string>>;
  bodyText?: string;
  policyPreset?: EgressPolicyPresetId;
  allowDomains?: readonly string[];
  denyDomains?: readonly string[];
  allowPrivateNetwork?: boolean;
  maxEmailCount?: number;
  blockOnHighRisk?: boolean;
}

export interface EvaluateEgressRequestResult {
  verdict: EgressFirewallVerdict;
  riskScore: number;
  destinationDecision: EgressDestinationDecision;
  dlpFindings: DlpFindingItem[];
  redactedPreview: string;
  inspectedBytes: number;
  truncated: boolean;
  effectivePolicy: EffectiveEgressPolicySummary;
  evaluatedAt: string;
}

const ALL_DLP_CATEGORIES: readonly DlpFindingCategory[] = [
  ...DLP_FINDING_CATEGORIES,
];

const COMMON_EXFIL_DENY_DOMAINS: readonly string[] = [
  "pastebin.com",
  "*.pastebin.com",
  "transfer.sh",
  "webhook.site",
  "*.webhook.site",
  "*.ngrok.io",
  "*.ngrok-free.app",
  "*.trycloudflare.com",
  "requestbin.net",
  "*.pipedream.net",
  "file.io",
];

/** Built-in enterprise egress allowlist & DLP firewall policy presets. */
export const EGRESS_POLICY_PRESETS: Readonly<
  Record<EgressPolicyPresetId, Readonly<EgressPolicyPresetView>>
> = Object.freeze({
  strict_zero_egress: Object.freeze({
    id: "strict_zero_egress" as const,
    name: "Strict Zero Egress",
    nameZh: "零出站严控基线",
    description:
      "Default-deny all outbound internet and private-network destinations unless explicitly allowlisted. Enforces strictest DLP secret, topology, and bulk PII blocking.",
    descriptionZh:
      "默认拒绝所有公网与私网出站目标（除非显式加入白名单），并开启最严格凭据、内网拓扑与批量外泄拦截。",
    riskPosture: "strict" as const,
    allowPrivateNetwork: false,
    blockOnHighRisk: true,
    maxEmailCount: 3,
    allowDomains: [],
    denyDomains: [
      ...COMMON_EXFIL_DENY_DOMAINS,
      "raw.githubusercontent.com",
      "anonfiles.com",
    ],
    dlpCategoriesEnabled: [...ALL_DLP_CATEGORIES],
    recommendedFor: [
      "airgapped_finance",
      "regulated_pii_workloads",
      "high_security_audit",
    ],
  }),
  enterprise_saas_allowlist: Object.freeze({
    id: "enterprise_saas_allowlist" as const,
    name: "Enterprise SaaS Allowlist",
    nameZh: "企业 SaaS 白名单基线",
    description:
      "Permits curated AI model APIs, GitHub API, and enterprise collaboration webhooks while blocking exfiltration sinks, cloud metadata, private networks, and credential leaks.",
    descriptionZh:
      "仅放行受控模型 API、GitHub 与企业协作 IM Webhook，自动封禁常见外泄中转站、云元数据、私网段与高危密钥外发。",
    riskPosture: "balanced" as const,
    allowPrivateNetwork: false,
    blockOnHighRisk: true,
    maxEmailCount: 5,
    allowDomains: [
      "api.openai.com",
      "api.anthropic.com",
      "generativelanguage.googleapis.com",
      "api.github.com",
      "hooks.slack.com",
      "slack.com",
      "open.feishu.cn",
      "oapi.dingtalk.com",
      "qyapi.weixin.qq.com",
      "api.linear.app",
      "*.atlassian.net",
    ],
    denyDomains: [...COMMON_EXFIL_DENY_DOMAINS, "anonfiles.com"],
    dlpCategoriesEnabled: [...ALL_DLP_CATEGORIES],
    recommendedFor: [
      "production_agents",
      "enterprise_im_integrations",
      "saas_automation",
    ],
  }),
  dev_git_and_registry: Object.freeze({
    id: "dev_git_and_registry" as const,
    name: "Developer Git & Package Registry",
    nameZh: "研发代码与包源基线",
    description:
      "Allows source code hosting and standard package/container registries for coding agents and CI executors while blocking SSRF, exfiltration paste sites, and credential/key leaks.",
    descriptionZh:
      "放行主流代码托管与依赖/镜像仓库以支持编程智能体和 CI 执行器，同时持续拦截 SSRF、外泄中转站与凭据/私钥泄露。",
    riskPosture: "developer" as const,
    allowPrivateNetwork: false,
    blockOnHighRisk: true,
    maxEmailCount: 10,
    allowDomains: [
      "github.com",
      "api.github.com",
      "*.githubusercontent.com",
      "gitlab.com",
      "registry.npmjs.org",
      "pypi.org",
      "files.pythonhosted.org",
      "crates.io",
      "index.crates.io",
      "proxy.golang.org",
      "sum.golang.org",
      "registry-1.docker.io",
      "auth.docker.io",
      "ghcr.io",
    ],
    denyDomains: [...COMMON_EXFIL_DENY_DOMAINS],
    dlpCategoriesEnabled: [...ALL_DLP_CATEGORIES],
    recommendedFor: [
      "ci_cd_executors",
      "code_review_agents",
      "dependency_installers",
    ],
  }),
});

/** Human-readable rule explanations returned by `GET /guardrails/egress-firewall/presets`. */
export const EGRESS_FIREWALL_RULES: readonly Readonly<EgressFirewallRuleSummary>[] =
  Object.freeze([
    Object.freeze({
      id: "ssrf_cloud_metadata",
      category: "ssrf_guard" as const,
      severity: "critical" as const,
      title: "Cloud Metadata Endpoint Unconditional Block",
      titleZh: "云元数据端点无条件拦截",
      description:
        "Unconditionally blocks AWS/GCP/Azure/Alibaba/Tencent IMDS IPs (169.254.169.254, 100.100.100.200, fd00:ec2::254, ::ffff:169.254.169.254) and metadata hostnames regardless of allowlist or private-network flags.",
      descriptionZh:
        "无条件拦截 AWS/GCP/Azure/阿里云/腾讯云元数据地址及 IPv4-mapped/IPv6 变形与元数据域名，白名单或私网开关均无法绕过。",
      defaultAction: "block" as const,
    }),
    Object.freeze({
      id: "ssrf_scheme_and_userinfo",
      category: "ssrf_guard" as const,
      severity: "critical" as const,
      title: "HTTP(S)-Only Scheme & No Embedded Userinfo",
      titleZh: "仅限 HTTP(S) 协议且禁止 URL 内嵌凭据",
      description:
        "Blocks non-http(s) schemes (file://, gopher://, ftp://, ssh://) and URLs carrying embedded user:pass@ credentials.",
      descriptionZh:
        "拦截非 http(s) 协议（如 file/gopher/ftp/ssh）以及 URL 中携带的 user:pass@ 内嵌凭据。",
      defaultAction: "block" as const,
    }),
    Object.freeze({
      id: "ssrf_non_public_network",
      category: "ssrf_guard" as const,
      severity: "high" as const,
      title: "Private, Loopback, Link-Local, ULA & CGNAT Guard",
      titleZh: "私网 / 环回 / 链路本地 / ULA / CGNAT 防护",
      description:
        "Blocks loopback, link-local, IPv6 ULA, CGNAT, unspecified, multicast, and RFC1918 private networks by default; allowPrivateNetwork only unlocks RFC1918 private-lan and never cloud metadata.",
      descriptionZh:
        "默认阻断环回、链路本地、IPv6 ULA、CGNAT、未指定/组播及 RFC1918 私网；allowPrivateNetwork 仅可解锁 RFC1918 内网，绝不放行元数据或环回。",
      defaultAction: "block" as const,
    }),
    Object.freeze({
      id: "domain_deny_first_policy",
      category: "domain_policy" as const,
      severity: "high" as const,
      title: "Deny-First Domain Glob & Allowlist Governance",
      titleZh: "拒绝优先域名通配与白名单治理",
      description:
        "Evaluates denyDomains before allowDomains using linear glob matching; explicit deny rules always override overlapping allowlist entries.",
      descriptionZh:
        "以线性通配匹配执行拒绝优先策略，denyDomains 命中时始终覆盖同域 allowDomains 并标记冲突。",
      defaultAction: "block" as const,
    }),
    Object.freeze({
      id: "dlp_api_secrets",
      category: "api_secret" as const,
      severity: "critical" as const,
      title: "Cloud & Platform API Secret Detection",
      titleZh: "平台与云 API 密钥外泄检测",
      description:
        "Detects AutoCodeFlow API keys (acf_*), LLM keys (sk-*), GitHub tokens (ghp_*/github_pat_*), AWS keys (AKIA*), Slack tokens (xoxb-*), and provider secrets without echoing raw values.",
      descriptionZh:
        "检测 acf_*、sk-*、ghp_*、AKIA*、xoxb-* 等平台/云密钥外发，所有告警仅输出脱敏摘要，绝不回显明文。",
      defaultAction: "block" as const,
    }),
    Object.freeze({
      id: "dlp_auth_credentials",
      category: "auth_credential" as const,
      severity: "high" as const,
      title: "JWT, Bearer & Basic Auth Credential Guard",
      titleZh: "JWT / Bearer / Basic 认证凭据检测",
      description:
        "Detects 3-part JWTs, Bearer/Basic authorization headers, and sensitive credential headers in outbound requests.",
      descriptionZh:
        "检测出站正文、查询串与请求头中的三段式 JWT、Bearer/Basic 凭据及敏感认证头。",
      defaultAction: "require_approval" as const,
    }),
    Object.freeze({
      id: "dlp_private_keys",
      category: "private_key" as const,
      severity: "critical" as const,
      title: "PEM Private Key Exfiltration Guard",
      titleZh: "PEM 私钥外泄阻断",
      description:
        "Detects PEM private key blocks and headers (RSA, EC, OPENSSH, PKCS8) in linear time without matching public certificates.",
      descriptionZh:
        "线性检测各类 PEM 私钥块与私钥头（不误报公钥证书），命中即高危阻断并打码。",
      defaultAction: "block" as const,
    }),
    Object.freeze({
      id: "dlp_internal_topology",
      category: "internal_topology" as const,
      severity: "medium" as const,
      title: "Internal Network Topology & DSN Leak Guard",
      titleZh: "内网拓扑与数据库连接串防泄漏",
      description:
        "Detects RFC1918 IP addresses, internal hostnames (.internal/.corp/.local), and database/broker connection strings (postgres://, redis://, mongodb://).",
      descriptionZh:
        "识别外发内容中的 RFC1918 内网 IP、内部域名（.internal/.corp/.local）以及 postgres/redis/mongodb 等连接串。",
      defaultAction: "redact_and_allow" as const,
    }),
    Object.freeze({
      id: "dlp_bulk_structured_pii",
      category: "bulk_pii" as const,
      severity: "high" as const,
      title: "Bulk Email, Phone/ID & CSV Row Burst Guard",
      titleZh: "批量邮箱 / 手机号 / 证件号与 CSV 导出防外泄",
      description:
        "Detects bulk email lists (>= maxEmailCount), bulk phone/national-ID records, and structured CSV/TSV tabular dumps (>= 25 rows).",
      descriptionZh:
        "检测超出阈值的批量邮箱列表、批量手机号/证件号以及 25 行以上结构化 CSV/TSV 数据批量外发。",
      defaultAction: "require_approval" as const,
    }),
    Object.freeze({
      id: "dlp_encoded_exfiltration",
      category: "encoded_exfiltration" as const,
      severity: "high" as const,
      title: "Large Disguised Base64 Blob Detection",
      titleZh: "大体积 Base64 伪装外泄检测",
      description:
        "Detects contiguous Base64 blobs >= 4 KiB used to smuggle compressed archives or secrets past keyword filters.",
      descriptionZh:
        "线性扫描 >= 4 KiB 的连续 Base64 载荷，防范通过编码绕过关键字审计的隐蔽数据外泄。",
      defaultAction: "require_approval" as const,
    }),
  ]);
