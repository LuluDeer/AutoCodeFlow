/**
 * Tamper-Evident Audit Chain Verifier & Compliance Evidence Bundle Exporter types.
 *
 * Zero-migration governance evidence engine covering SOC2, ISO-27001, and General
 * enterprise audits across `audit_logs`, `agent_approvals`, and
 * `approval_auto_policy_rules`.
 */

export const COMPLIANCE_EXPORT_SCHEMA_VERSION =
  "compliance-evidence-bundle.v1" as const;

export const COMPLIANCE_CHAIN_ALGORITHM = "SHA-256" as const;

export const COMPLIANCE_CHAIN_GENESIS = "GENESIS" as const;

export const COMPLIANCE_EXPORT_AUDIT_ACTION =
  "audit.compliance_bundle.export" as const;

export const COMPLIANCE_EXPORT_AUDIT_RESOURCE =
  "audit_compliance_export" as const;

export const COMPLIANCE_EXPORT_MIN_WINDOW_DAYS = 1;
export const COMPLIANCE_EXPORT_MAX_WINDOW_DAYS = 90;
export const COMPLIANCE_EXPORT_DEFAULT_WINDOW_DAYS = 30;

export const COMPLIANCE_EXPORT_MIN_LIMIT = 1;
export const COMPLIANCE_EXPORT_MAX_LIMIT = 2000;
export const COMPLIANCE_EXPORT_DEFAULT_LIMIT = 2000;

export const COMPLIANCE_VERIFY_MAX_RECORDS = 5000;

export const COMPLIANCE_FRAMEWORKS = ["soc2", "iso27001", "general"] as const;
export type ComplianceFramework = (typeof COMPLIANCE_FRAMEWORKS)[number];

export const COMPLIANCE_EXPORT_FORMATS = ["json", "markdown"] as const;
export type ComplianceExportFormat = (typeof COMPLIANCE_EXPORT_FORMATS)[number];

export const COMPLIANCE_CONTROL_PILLARS = [
  "access_and_rbac",
  "human_in_the_loop_approvals",
  "high_risk_blocks_and_guardrails",
  "change_management_and_promotions",
] as const;
export type ComplianceControlPillar =
  (typeof COMPLIANCE_CONTROL_PILLARS)[number];

export const COMPLIANCE_EVIDENCE_SOURCES = [
  "audit_logs",
  "agent_approvals",
  "approval_auto_policy_rules",
] as const;
export type ComplianceEvidenceSource =
  (typeof COMPLIANCE_EVIDENCE_SOURCES)[number];

export const COMPLIANCE_EVIDENCE_OUTCOMES = [
  "success",
  "failure",
  "denied",
  "pending",
  "tripped",
  "active",
] as const;
export type ComplianceEvidenceOutcome =
  (typeof COMPLIANCE_EVIDENCE_OUTCOMES)[number];

export const COMPLIANCE_CHAIN_MISMATCH_REASONS = [
  "invalid_chain_head",
  "invalid_record",
  "out_of_order",
  "sequence_mismatch",
  "prev_hash_mismatch",
  "entry_hash_mismatch",
  "chain_head_mismatch",
] as const;
export type ComplianceChainMismatchReason =
  (typeof COMPLIANCE_CHAIN_MISMATCH_REASONS)[number];

export interface CompliancePillarMeta {
  label: string;
  controlRefs: readonly string[];
}

export const COMPLIANCE_FRAMEWORK_TITLES: Readonly<
  Record<ComplianceFramework, string>
> = {
  soc2: "SOC 2 Type II Governance Evidence Dossier",
  iso27001: "ISO/IEC 27001:2022 Governance Evidence Dossier",
  general: "Enterprise Governance Compliance Evidence Dossier",
};

export const COMPLIANCE_FRAMEWORK_PILLAR_META: Readonly<
  Record<
    ComplianceFramework,
    Readonly<Record<ComplianceControlPillar, CompliancePillarMeta>>
  >
> = {
  soc2: {
    access_and_rbac: {
      label: "Access & RBAC Governance",
      controlRefs: ["CC6.1", "CC6.2", "CC6.3"],
    },
    human_in_the_loop_approvals: {
      label: "Human-in-the-Loop Approvals & Escalations",
      controlRefs: ["CC5.2", "CC7.4", "CC8.1"],
    },
    high_risk_blocks_and_guardrails: {
      label: "High-Risk Blocks, Kill-Switches & Guardrails",
      controlRefs: ["CC6.6", "CC7.2", "CC7.3"],
    },
    change_management_and_promotions: {
      label: "Change Management & Environment Promotions",
      controlRefs: ["CC8.1", "CC3.4"],
    },
  },
  iso27001: {
    access_and_rbac: {
      label: "Access Control & Identity Management",
      controlRefs: ["A.5.15", "A.5.18", "A.8.2", "A.8.3"],
    },
    human_in_the_loop_approvals: {
      label: "Authorization Decisions & Oversight",
      controlRefs: ["A.5.3", "A.5.37", "A.8.32"],
    },
    high_risk_blocks_and_guardrails: {
      label: "Preventive Guardrails & Incident Containment",
      controlRefs: ["A.5.24", "A.8.16", "A.8.20"],
    },
    change_management_and_promotions: {
      label: "Change Management & Release Governance",
      controlRefs: ["A.8.9", "A.8.31", "A.8.32"],
    },
  },
  general: {
    access_and_rbac: {
      label: "Access & RBAC Controls",
      controlRefs: ["GOV-IAM-01", "GOV-IAM-02"],
    },
    human_in_the_loop_approvals: {
      label: "Human-in-the-Loop Approvals",
      controlRefs: ["GOV-HITL-01", "GOV-HITL-02"],
    },
    high_risk_blocks_and_guardrails: {
      label: "High-Risk Blocks & Guardrails",
      controlRefs: ["GOV-GUARD-01", "GOV-GUARD-02"],
    },
    change_management_and_promotions: {
      label: "Change Management & Promotions",
      controlRefs: ["GOV-CHG-01", "GOV-CHG-02"],
    },
  },
};

/**
 * Canonical, scrubbed evidence record prior to hash-chain linkage.
 */
export interface ComplianceEvidenceRecord {
  id: string;
  source: ComplianceEvidenceSource;
  timestamp: string;
  pillar: ComplianceControlPillar;
  action: string;
  actor: string;
  resource: string;
  resourceId: string | null;
  outcome: ComplianceEvidenceOutcome;
  summary: string;
  metadata: Record<string, unknown>;
  scrubbed: true;
}

/**
 * Input shape accepted by `computeAuditEvidenceChain` (raw metadata and text
 * are deep-scrubbed via `sanitizeSecrets` before canonical hashing).
 */
export type ComplianceEvidenceRecordInput = Omit<
  ComplianceEvidenceRecord,
  "scrubbed"
> & {
  scrubbed?: boolean;
};

/**
 * Tamper-evident hash-chained evidence record emitted inside exported bundles.
 */
export interface ChainedComplianceEvidenceRecord extends ComplianceEvidenceRecord {
  sequence: number;
  prevHash: string;
  entryHash: string;
}

export interface ComputedAuditEvidenceChain {
  chainAlgorithm: typeof COMPLIANCE_CHAIN_ALGORITHM;
  genesis: typeof COMPLIANCE_CHAIN_GENESIS;
  chainHeadSha256: string;
  records: ChainedComplianceEvidenceRecord[];
}

export interface CompliancePillarSummary {
  pillar: ComplianceControlPillar;
  label: string;
  controlRefs: string[];
  count: number;
  failureOrDeniedCount: number;
  earliestAt: string | null;
  latestAt: string | null;
}

export interface ComplianceControlSummary {
  access_and_rbac: CompliancePillarSummary;
  human_in_the_loop_approvals: CompliancePillarSummary;
  high_risk_blocks_and_guardrails: CompliancePillarSummary;
  change_management_and_promotions: CompliancePillarSummary;
  totalClassified: number;
  unclassifiedCount: number;
}

export interface ComplianceSourceStatus {
  source: ComplianceEvidenceSource;
  available: boolean;
  fetchedCount: number;
  degradedReason?: string;
}

export interface ComplianceEvidenceBundle {
  schemaVersion: typeof COMPLIANCE_EXPORT_SCHEMA_VERSION;
  framework: ComplianceFramework;
  generatedAt: string;
  from: string;
  to: string;
  windowDays: number;
  chainAlgorithm: typeof COMPLIANCE_CHAIN_ALGORITHM;
  genesis: typeof COMPLIANCE_CHAIN_GENESIS;
  chainHeadSha256: string;
  recordCount: number;
  truncated: boolean;
  scrubbed: true;
  controlSummary: ComplianceControlSummary;
  sources: ComplianceSourceStatus[];
  degradedSources: string[];
  records: ChainedComplianceEvidenceRecord[];
}

export interface ComplianceExportResult {
  schemaVersion: typeof COMPLIANCE_EXPORT_SCHEMA_VERSION;
  framework: ComplianceFramework;
  format: ComplianceExportFormat;
  generatedAt: string;
  from: string;
  to: string;
  windowDays: number;
  chainAlgorithm: typeof COMPLIANCE_CHAIN_ALGORITHM;
  genesis: typeof COMPLIANCE_CHAIN_GENESIS;
  chainHeadSha256: string;
  contentSha256: string;
  recordCount: number;
  truncated: boolean;
  scrubbed: true;
  filename: string;
  mimeType: "application/json" | "text/markdown";
  controlSummary: ComplianceControlSummary;
  sources: ComplianceSourceStatus[];
  degradedSources: string[];
  content: string;
  bundle: ComplianceEvidenceBundle;
}

export interface ComplianceChainVerifyInput {
  chainHeadSha256: string;
  records: readonly unknown[];
}

export interface ComplianceChainVerifyResult {
  valid: boolean;
  verifiedCount: number;
  totalRecords: number;
  chainAlgorithm: typeof COMPLIANCE_CHAIN_ALGORITHM;
  genesis: typeof COMPLIANCE_CHAIN_GENESIS;
  computedChainHeadSha256: string;
  expectedChainHeadSha256: string;
  firstMismatchIndex?: number;
  expectedHash?: string;
  actualHash?: string;
  reason?: ComplianceChainMismatchReason;
  message: string;
}

export interface ComplianceExportActor {
  id?: number;
  username?: string;
  role?: string;
}

// ── Raw parameterized SQL row projections ────────────────────────────────────

export interface AuditLogRawRow {
  id: number | string;
  userId: number | null;
  username: string | null;
  action: string;
  resource: string | null;
  resourceId: string | null;
  detail: Record<string, unknown> | null;
  ip: string | null;
  result: string | null;
  createdAt: Date | string;
}

export interface AgentApprovalRawRow {
  id: string;
  approvalKey: string;
  sessionId: string;
  toolName: string;
  reason: string | null;
  argsDigest?: string | null;
  status: string;
  scope?: string | null;
  policyFingerprint?: string | null;
  decidedBy: string | null;
  decidedAt: Date | string | null;
  consumedAt?: Date | string | null;
  revokedAt?: Date | string | null;
  revokedBy?: string | null;
  requiredApprovers?: number | null;
  cosignStatus?: string | null;
  createdAt: Date | string;
}

export interface ApprovalAutoPolicyRawRow {
  id: string;
  name: string;
  description: string | null;
  enabled: boolean;
  priority: number;
  scopeType: string;
  scopeId: string | null;
  matchConditions: Record<string, unknown> | null;
  action: string;
  guardrails: Record<string, unknown> | null;
  breakerTripped: boolean;
  breakerTrippedReason: string | null;
  expiresAt: Date | string | null;
  createdBy: number | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}
