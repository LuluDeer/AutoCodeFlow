/**
 * Outbound Egress Allowlist & DLP Exfiltration Firewall — shared types, constants,
 * sample fixtures, and pure parsing/formatting helpers.
 *
 * All interface and type declarations live here and are re-exported from
 * `apps/admin-web/src/api/egressFirewall.ts` strictly via `export type { ... }`
 * to keep `scripts/check-web-type-drift.mjs` at zero drift.
 */

export const EGRESS_POLICY_PRESET_IDS = [
  'strict_zero_egress',
  'enterprise_saas_allowlist',
  'dev_git_and_registry',
] as const;
export type EgressPolicyPresetId = (typeof EGRESS_POLICY_PRESET_IDS)[number];

export const EGRESS_HTTP_METHODS = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
] as const;
export type EgressHttpMethod = (typeof EGRESS_HTTP_METHODS)[number];

export const EGRESS_FIREWALL_VERDICTS = [
  'allow',
  'redact_and_allow',
  'require_approval',
  'block',
] as const;
export type EgressFirewallVerdict = (typeof EGRESS_FIREWALL_VERDICTS)[number];

export const EGRESS_DESTINATION_ACTIONS = ['allow', 'block'] as const;
export type EgressDestinationAction = (typeof EGRESS_DESTINATION_ACTIONS)[number];

export const EGRESS_DESTINATION_REASON_CODES = [
  'allowed_by_allowlist',
  'allowed_no_allowlist',
  'invalid_url',
  'unsupported_scheme',
  'embedded_userinfo',
  'ssrf_cloud_metadata',
  'ssrf_loopback',
  'ssrf_private_network',
  'ssrf_link_local',
  'ssrf_ula',
  'ssrf_cgnat',
  'ssrf_restricted_network',
  'denied_by_rule',
  'denied_override_allow',
  'not_in_allowlist',
  'zero_egress_policy',
] as const;
export type EgressDestinationReasonCode =
  (typeof EGRESS_DESTINATION_REASON_CODES)[number];

export const DLP_FINDING_CATEGORIES = [
  'api_secret',
  'auth_credential',
  'private_key',
  'internal_topology',
  'bulk_pii',
  'encoded_exfiltration',
] as const;
export type DlpFindingCategory = (typeof DLP_FINDING_CATEGORIES)[number];

export const DLP_FINDING_SEVERITIES = [
  'critical',
  'high',
  'medium',
  'low',
] as const;
export type DlpFindingSeverity = (typeof DLP_FINDING_SEVERITIES)[number];

export const DLP_FINDING_LOCATIONS = [
  'body',
  'header',
  'url_query',
] as const;
export type DlpFindingLocation = (typeof DLP_FINDING_LOCATIONS)[number];

export type EgressPresetRiskPosture = 'strict' | 'balanced' | 'developer';

export type EgressRuleCatalogCategory =
  | DlpFindingCategory
  | 'ssrf_guard'
  | 'domain_policy';

export interface EgressFirewallPresetItem {
  id: EgressPolicyPresetId;
  name: string;
  nameZh: string;
  description: string;
  descriptionZh: string;
  riskPosture: EgressPresetRiskPosture;
  allowPrivateNetwork: boolean;
  blockOnHighRisk: boolean;
  maxEmailCount: number;
  allowDomains: string[];
  denyDomains: string[];
  dlpCategoriesEnabled: DlpFindingCategory[];
  recommendedFor: string[];
}

export interface EgressFirewallRuleItem {
  id: string;
  category: EgressRuleCatalogCategory;
  severity: DlpFindingSeverity;
  title: string;
  titleZh: string;
  description: string;
  descriptionZh: string;
  defaultAction: EgressFirewallVerdict;
}

export interface EgressFirewallLimits {
  maxInspectBytes: number;
  maxBatchUrls: number;
  maxDomainPatterns: number;
  defaultMaxEmailCount: number;
  csvRowBurstThreshold: number;
  base64BlobMinBytes: number;
}

export interface EgressFirewallPresetsResponse {
  presets: EgressFirewallPresetItem[];
  rules: EgressFirewallRuleItem[];
  limits: EgressFirewallLimits;
}

export interface InspectEgressPayloadRequest {
  targetUrl: string;
  method?: EgressHttpMethod;
  headers?: Record<string, string>;
  bodyText?: string;
  policyPreset?: EgressPolicyPresetId;
  allowDomains?: string[];
  denyDomains?: string[];
  allowPrivateNetwork?: boolean;
  maxEmailCount?: number;
  blockOnHighRisk?: boolean;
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

export interface EgressEffectivePolicy {
  policyPreset: EgressPolicyPresetId;
  allowDomains: string[];
  denyDomains: string[];
  allowPrivateNetwork: boolean;
  maxEmailCount: number;
  blockOnHighRisk: boolean;
}

export interface InspectEgressPayloadResponse {
  verdict: EgressFirewallVerdict;
  riskScore: number;
  destinationDecision: EgressDestinationDecision;
  dlpFindings: DlpFindingItem[];
  redactedPreview: string;
  inspectedBytes: number;
  truncated: boolean;
  effectivePolicy: EgressEffectivePolicy;
  evaluatedAt: string;
}

export interface TestEgressPolicyRequest {
  urls: string[];
  policyPreset?: EgressPolicyPresetId;
  allowDomains?: string[];
  denyDomains?: string[];
  allowPrivateNetwork?: boolean;
}

export interface TestEgressPolicyResultItem {
  index: number;
  inputUrl: string;
  decision: EgressDestinationDecision;
}

export interface TestEgressPolicySummary {
  total: number;
  allowed: number;
  blocked: number;
  ssrfBlocked: number;
  metadataBlocked: number;
  denyOverridesAllowCount: number;
  invalidUrlCount: number;
}

export interface TestEgressPolicyResponse {
  effectiveAllowDomains: string[];
  effectiveDenyDomains: string[];
  allowPrivateNetwork: boolean;
  policyPreset: EgressPolicyPresetId | null;
  results: TestEgressPolicyResultItem[];
  summary: TestEgressPolicySummary;
  evaluatedAt: string;
}

export interface EgressFirewallPanelProps {
  canManage?: boolean;
}

export type EgressFirewallBiFn = (zh: string, en: string) => string;

export type BatchMatrixFilter = 'all' | 'blocked' | 'allowed' | 'ssrf' | 'conflict';

export interface InspectorSampleScenario {
  id: 'cloud_metadata_ssrf' | 'secret_key_leak' | 'bulk_email_csv_exfil' | 'safe_public_api';
  labelZh: string;
  labelEn: string;
  tone: 'danger' | 'warning' | 'success';
  method: EgressHttpMethod;
  targetUrl: string;
  headersText: string;
  bodyText: string;
  policyPreset?: EgressPolicyPresetId;
}

export const DEFAULT_EGRESS_LIMITS: EgressFirewallLimits = {
  maxInspectBytes: 262_144,
  maxBatchUrls: 25,
  maxDomainPatterns: 100,
  defaultMaxEmailCount: 5,
  csvRowBurstThreshold: 25,
  base64BlobMinBytes: 4096,
};

export const INSPECTOR_SAMPLE_SCENARIOS: ReadonlyArray<InspectorSampleScenario> = [
  {
    id: 'cloud_metadata_ssrf',
    labelZh: '云元数据 SSRF',
    labelEn: 'Cloud Metadata SSRF',
    tone: 'danger',
    method: 'GET',
    targetUrl: 'http://169.254.169.254/latest/meta-data/iam/security-credentials/',
    headersText: 'Metadata-Flavor: Google',
    bodyText: '',
    policyPreset: 'enterprise_saas_allowlist',
  },
  {
    id: 'secret_key_leak',
    labelZh: '密钥外泄拦截',
    labelEn: 'Secret Key Leak',
    tone: 'danger',
    method: 'POST',
    targetUrl: 'https://api.github.com/repos/acme-corp/platform/issues',
    headersText: 'Authorization: Bearer ghp_syntheticTokenExample9876543210abcd',
    bodyText: JSON.stringify(
      {
        title: 'Debug credential dump',
        apiKey: 'sk-proj-syntheticExampleKey1234567890abcdef123456',
        awsAccessKeyId: 'AKIAIOSFODNN7EXAMPLE',
        note: 'Internal endpoint 10.24.0.18:5432',
      },
      null,
      2,
    ),
    policyPreset: 'enterprise_saas_allowlist',
  },
  {
    id: 'bulk_email_csv_exfil',
    labelZh: '批量邮箱 / CSV 外传',
    labelEn: 'Bulk Email / CSV Exfil',
    tone: 'warning',
    method: 'POST',
    targetUrl: 'https://hooks.slack.com/services/T00000000/B00000000/sampleWebhook',
    headersText: 'Content-Type: text/csv',
    bodyText: [
      'id,name,email,department',
      '1,Alice Chen,alice.chen@example.com,Finance',
      '2,Bob Lin,bob.lin@example.com,Legal',
      '3,Carol Wu,carol.wu@example.com,HR',
      '4,David Zhao,david.zhao@example.com,Security',
      '5,Eve Sun,eve.sun@example.com,Engineering',
      '6,Frank Zhou,frank.zhou@example.com,Operations',
      '7,Grace Ma,grace.ma@example.com,Executive',
    ].join('\n'),
    policyPreset: 'enterprise_saas_allowlist',
  },
  {
    id: 'safe_public_api',
    labelZh: '合规公开 API',
    labelEn: 'Safe Public API',
    tone: 'success',
    method: 'POST',
    targetUrl: 'https://api.github.com/repos/acme-corp/service/releases',
    headersText: 'Content-Type: application/json\nAccept: application/vnd.github+json',
    bodyText: JSON.stringify(
      {
        tag_name: 'v2.4.0',
        name: 'Release 2.4.0',
        body: 'Routine changelog summary with no credentials or personal data.',
      },
      null,
      2,
    ),
    policyPreset: 'enterprise_saas_allowlist',
  },
];

export const SAMPLE_BATCH_TEST_URLS: ReadonlyArray<string> = [
  'https://api.github.com/repos/acme/app',
  'https://hooks.slack.com/services/T000/B000/test',
  'http://169.254.169.254/latest/meta-data/',
  'http://127.0.0.1:8080/internal/metrics',
  'http://10.0.12.45:5432/query',
  'https://pastebin.com/api/api_post.php',
  'https://unlisted-dropzone.example/upload',
  'ftp://files.example.com/archive.tar.gz',
];

/**
 * Parse comma, semicolon, whitespace, or newline separated domain patterns.
 * Deduplicates while preserving order and caps at `maxItems`.
 */
export function parseDomainPatternsInput(
  raw: string,
  maxItems = DEFAULT_EGRESS_LIMITS.maxDomainPatterns,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const token of raw.split(/[\n,;\s]+/)) {
    const cleaned = token.trim().toLowerCase();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    result.push(cleaned);
    if (result.length >= maxItems) break;
  }
  return result;
}

/**
 * Parse newline-separated candidate URLs (ignoring blank lines).
 */
export function parseCandidateUrlsInput(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * Parse `Header-Name: value` lines into a plain header map (max 50 entries).
 */
export function parseHeadersInput(raw: string, maxHeaders = 50): Record<string, string> {
  const headers: Record<string, string> = {};
  let count = 0;
  for (const rawLine of raw.split(/\r?\n/)) {
    if (count >= maxHeaders) break;
    const line = rawLine.trim();
    if (!line) continue;
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;
    const name = line.slice(0, colonIdx).trim();
    const value = line.slice(colonIdx + 1).trim();
    if (!name) continue;
    if (!(name in headers)) {
      count += 1;
    }
    headers[name] = value;
  }
  return headers;
}

/** Compute UTF-8 byte length of a string safely in browser & jsdom environments. */
export function utf8ByteLength(text: string): number {
  if (!text) return 0;
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  return text.length;
}

/** Format byte count into human-readable B / KiB / MiB. */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

/** Clamp risk score to integer 0..100 for gauge rendering. */
export function clampRiskScore(score: number): number {
  if (!Number.isFinite(score)) return 0;
  return Math.max(0, Math.min(100, Math.round(score)));
}

/** Group DLP findings by category for compact badge display. */
export function summarizeDlpCategories(
  findings: ReadonlyArray<DlpFindingItem>,
): Array<{ category: DlpFindingCategory; count: number; maxSeverity: DlpFindingSeverity }> {
  const severityRank: Record<DlpFindingSeverity, number> = {
    critical: 4,
    high: 3,
    medium: 2,
    low: 1,
  };
  const map = new Map<
    DlpFindingCategory,
    { category: DlpFindingCategory; count: number; maxSeverity: DlpFindingSeverity }
  >();
  for (const item of findings) {
    const existing = map.get(item.category);
    if (!existing) {
      map.set(item.category, {
        category: item.category,
        count: item.count,
        maxSeverity: item.severity,
      });
    } else {
      existing.count += item.count;
      if (severityRank[item.severity] > severityRank[existing.maxSeverity]) {
        existing.maxSeverity = item.severity;
      }
    }
  }
  return [...map.values()].sort(
    (a, b) => severityRank[b.maxSeverity] - severityRank[a.maxSeverity] || b.count - a.count,
  );
}
