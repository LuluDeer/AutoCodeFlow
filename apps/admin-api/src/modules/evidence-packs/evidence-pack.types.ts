/** 证据包归档范围类型（与迁移 CHECK 逐字一致）。 */
export const EVIDENCE_PACK_SCOPE_TYPES = [
  "employee",
  "project",
  "user",
] as const;
export type EvidencePackScopeType = (typeof EVIDENCE_PACK_SCOPE_TYPES)[number];

/** 证据包生命周期状态（与迁移 CHECK 逐字一致）。 */
export const EVIDENCE_PACK_STATUSES = ["ready", "sealed", "expired"] as const;
export type EvidencePackStatus = (typeof EVIDENCE_PACK_STATUSES)[number];

/** 证据包下载格式。 */
export const EVIDENCE_PACK_DOWNLOAD_FORMATS = ["json", "markdown"] as const;
export type EvidencePackDownloadFormat =
  (typeof EVIDENCE_PACK_DOWNLOAD_FORMATS)[number];

/** 子源采集状态：`degraded` 表示底层表查询异常，已容错降级而不阻断打包。 */
export type EvidenceSectionStatus = "ok" | "degraded";

export interface EvidencePackSummaryCounts {
  sessions: number;
  deliverables: number;
  approvals: number;
  auditEvents: number;
}

export interface EvidenceDegradedSection {
  section: string;
  reason: string;
}

export interface EvidenceSectionHealth {
  scopeMetadata: EvidenceSectionStatus;
  sessions: EvidenceSectionStatus;
  deliverables: EvidenceSectionStatus;
  approvals: EvidenceSectionStatus;
  auditEvents: EvidenceSectionStatus;
  costSummary: EvidenceSectionStatus;
}

export interface EvidenceScopeSummary {
  type: EvidencePackScopeType;
  id: string;
  resolvedLabel: string | null;
  metadata: Record<string, unknown> | null;
}

export interface EvidenceSessionEntry {
  id: string;
  kind: string;
  status: string;
  title: string | null;
  createdBy: string | null;
  triggerSource: string;
  summary: string | null;
  errorMessage: string | null;
  totalSteps: number;
  totalTokensIn: number;
  totalTokensOut: number;
  totalToolCalls: number;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface EvidenceDeliverableEntry {
  id: string;
  sessionId: string;
  employeeId: string | null;
  turnSeq: number;
  path: string;
  display: string | null;
  source: string;
  added: number;
  deleted: number;
  binary: boolean;
  beforeHash: string | null;
  afterHash: string | null;
  createdAt: string;
}

export interface EvidenceApprovalEntry {
  source: "agent_approval" | "employee_grant_request" | "employee_decision";
  id: string;
  referenceKey: string | null;
  sessionId: string | null;
  employeeId: string | null;
  subject: string;
  status: string;
  scope: string | null;
  reason: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  consumedAt: string | null;
  createdAt: string;
}

export interface EvidenceAuditEventEntry {
  id: number;
  userId: number | null;
  username: string | null;
  action: string;
  resource: string | null;
  resourceId: string | null;
  result: string;
  ipMasked: string | null;
  hasHashChain: boolean;
  rowHash: string | null;
  detail: Record<string, unknown> | null;
  createdAt: string;
}

export interface EvidenceModelCostBreakdown {
  provider: string;
  model: string;
  steps: number;
  tokensIn: number;
  tokensOut: number;
  costMicroUsd: string;
  costUsd: number;
}

export interface EvidenceCostSummary {
  currency: "USD";
  totalSteps: number;
  pricedSteps: number;
  unpricedSteps: number;
  totalTokensIn: number;
  totalTokensOut: number;
  stepCostMicroUsd: string;
  stepCostUsd: number;
  gatewayCalls: number;
  gatewayTokensIn: number;
  gatewayTokensOut: number;
  byModel: EvidenceModelCostBreakdown[];
  note: string | null;
}

export interface EvidencePackBundle {
  schemaVersion: "1.0";
  generatedAt: string;
  title: string;
  scope: EvidenceScopeSummary;
  period: {
    start: string;
    end: string;
  };
  actor: {
    id: string;
    username: string | null;
  };
  summaryCounts: EvidencePackSummaryCounts;
  truncated: {
    sessions: boolean;
    deliverables: boolean;
    approvals: boolean;
    auditEvents: boolean;
  };
  sectionHealth: EvidenceSectionHealth;
  degradedSections: EvidenceDegradedSection[];
  sessions: EvidenceSessionEntry[];
  deliverables: EvidenceDeliverableEntry[];
  approvals: EvidenceApprovalEntry[];
  auditEvents: EvidenceAuditEventEntry[];
  costSummary: EvidenceCostSummary;
}

export interface EvidencePackDownloadPayload {
  id: string;
  format: EvidencePackDownloadFormat;
  filename: string;
  contentType: string;
  content: string;
  sha256: string;
  sizeBytes: number;
  status: EvidencePackStatus;
}
