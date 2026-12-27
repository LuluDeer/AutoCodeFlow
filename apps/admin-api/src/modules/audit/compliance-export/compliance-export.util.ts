import { createHash } from "node:crypto";

import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import {
  COMPLIANCE_CHAIN_ALGORITHM,
  COMPLIANCE_CHAIN_GENESIS,
  COMPLIANCE_CONTROL_PILLARS,
  COMPLIANCE_EVIDENCE_OUTCOMES,
  COMPLIANCE_EVIDENCE_SOURCES,
  COMPLIANCE_FRAMEWORK_PILLAR_META,
  COMPLIANCE_FRAMEWORK_TITLES,
  type ChainedComplianceEvidenceRecord,
  type ComplianceChainVerifyInput,
  type ComplianceChainVerifyResult,
  type ComplianceControlPillar,
  type ComplianceControlSummary,
  type ComplianceEvidenceBundle,
  type ComplianceEvidenceOutcome,
  type ComplianceEvidenceRecord,
  type ComplianceEvidenceRecordInput,
  type ComplianceEvidenceSource,
  type ComplianceExportFormat,
  type ComplianceFramework,
  type CompliancePillarSummary,
  type ComputedAuditEvidenceChain,
} from "./compliance-export.types";

export const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

const MAX_SCRUB_DEPTH = 6;
const MAX_SCRUB_KEYS = 40;
const MAX_SCRUB_ITEMS = 40;
const MAX_TEXT_LENGTH = 500;
const MAX_METADATA_STRING_LENGTH = 320;
const MAX_ID_LENGTH = 160;
const MAX_SHORT_FIELD_LENGTH = 128;

const PILLAR_SET: ReadonlySet<string> = new Set(COMPLIANCE_CONTROL_PILLARS);
const SOURCE_SET: ReadonlySet<string> = new Set(COMPLIANCE_EVIDENCE_SOURCES);
const OUTCOME_SET: ReadonlySet<string> = new Set(COMPLIANCE_EVIDENCE_OUTCOMES);

const SENSITIVE_KEY_RE =
  /pass(word|phrase)?|secret|token|api[-_]?key|auth(orization)?|cookie|credential|private[-_]?key|access[-_]?key|bearer|jwt|dsn|connection[-_]?string|client[-_]?secret|refresh[-_]?token|signing[-_]?key|webhook[-_]?secret/i;

const SAFE_DIGEST_KEY_SET: ReadonlySet<string> = new Set([
  "argsdigest",
  "policyfingerprint",
  "sha256",
  "contentsha256",
  "chainheadsha256",
  "prevhash",
  "entryhash",
  "rowhash",
]);

/**
 * Deterministic SHA-256 hex digest helper (64 lowercase hex characters).
 */
export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

/**
 * Deterministic root chain head digest for an empty evidence chain (0 records).
 * Distinct from any non-empty chain hash (`sha256("GENESIS|{...}")`).
 */
export const EMPTY_CHAIN_HEAD_SHA256 = sha256Hex(COMPLIANCE_CHAIN_GENESIS);

/**
 * Deterministic canonical JSON serializer:
 * - Object keys sorted by UTF-16 code point ascending (locale-independent).
 * - Strips `undefined` / function / symbol object properties; replaces them with `null` in arrays.
 * - Serializes `Date` as ISO-8601 UTC string, non-finite numbers as `null`, `bigint` as string.
 */
export function canonicalJson(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
): string {
  if (value === null || value === undefined) return "null";
  if (value instanceof Date) {
    return Number.isFinite(value.getTime())
      ? JSON.stringify(value.toISOString())
      : "null";
  }
  const valueType = typeof value;
  if (valueType === "boolean") return value ? "true" : "false";
  if (valueType === "number") {
    return Number.isFinite(value as number) ? JSON.stringify(value) : "null";
  }
  if (valueType === "string") return JSON.stringify(value);
  if (valueType === "bigint")
    return JSON.stringify((value as bigint).toString());

  if (Array.isArray(value)) {
    if (seen.has(value)) return JSON.stringify("[CIRCULAR]");
    seen.add(value);
    const serialized = `[${value
      .map((item) =>
        item === undefined ||
        typeof item === "function" ||
        typeof item === "symbol"
          ? "null"
          : canonicalJson(item, seen),
      )
      .join(",")}]`;
    seen.delete(value);
    return serialized;
  }

  if (valueType === "object") {
    const obj = value as Record<string, unknown> & { toJSON?: () => unknown };
    if (seen.has(obj)) return JSON.stringify("[CIRCULAR]");
    if (typeof obj.toJSON === "function") {
      return canonicalJson(obj.toJSON(), seen);
    }
    seen.add(obj);
    const keys = Object.keys(obj)
      .filter((key) => {
        const entry = obj[key];
        return (
          entry !== undefined &&
          typeof entry !== "function" &&
          typeof entry !== "symbol"
        );
      })
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const serialized = `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(obj[key], seen)}`)
      .join(",")}}`;
    seen.delete(obj);
    return serialized;
  }

  return "null";
}

function isSafeDigestKey(key: string | undefined): boolean {
  if (!key) return false;
  return SAFE_DIGEST_KEY_SET.has(key.toLowerCase());
}

/**
 * Scrubs a text string using the shared `sanitizeSecrets` engine, collapsing
 * null bytes and clamping length after redaction.
 */
export function scrubComplianceText(
  value: unknown,
  maxLength: number = MAX_TEXT_LENGTH,
  preserveDigests: boolean = false,
): string {
  if (value === null || value === undefined) return "";
  const raw = String(value).replace(/\0/g, "").trim();
  if (!raw) return "";
  return sanitizeSecrets(raw, { preserveDigests, maxLength });
}

/**
 * Deeply scrubs arbitrary metadata objects/arrays through `sanitizeSecrets`
 * and sensitive-key redaction before hashing or exporting.
 */
export function deepScrubValue(
  value: unknown,
  depth: number = 0,
  keyHint?: string,
  forceRedact: boolean = false,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (value === null || value === undefined) return null;

  if (forceRedact) {
    if (typeof value !== "object") {
      return "[REDACTED]";
    }
    if (value instanceof Date) {
      return "[REDACTED]";
    }
  }

  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }

  const valueType = typeof value;
  if (valueType === "boolean") return value;
  if (valueType === "number") {
    return Number.isFinite(value as number) ? value : null;
  }
  if (valueType === "bigint") {
    return (value as bigint).toString();
  }
  if (valueType === "string") {
    return sanitizeSecrets((value as string).replace(/\0/g, ""), {
      preserveDigests: isSafeDigestKey(keyHint),
      maxLength: MAX_METADATA_STRING_LENGTH,
    });
  }

  if (depth >= MAX_SCRUB_DEPTH) {
    return "[TRUNCATED_DEPTH]";
  }

  if (Array.isArray(value)) {
    if (seen.has(value)) return "[CIRCULAR]";
    seen.add(value);
    const items = value
      .slice(0, MAX_SCRUB_ITEMS)
      .map((item) =>
        deepScrubValue(item, depth + 1, undefined, forceRedact, seen),
      );
    seen.delete(value);
    return items;
  }

  if (valueType === "object") {
    const record = value as Record<string, unknown>;
    if (seen.has(record)) return "[CIRCULAR]";
    seen.add(record);
    const keys = Object.keys(record)
      .filter((k) => {
        const entry = record[k];
        return (
          entry !== undefined &&
          typeof entry !== "function" &&
          typeof entry !== "symbol"
        );
      })
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .slice(0, MAX_SCRUB_KEYS);
    const out: Record<string, unknown> = {};
    for (const key of keys) {
      const childForceRedact = forceRedact || SENSITIVE_KEY_RE.test(key);
      out[key] = deepScrubValue(
        record[key],
        depth + 1,
        key,
        childForceRedact,
        seen,
      );
    }
    seen.delete(record);
    return out;
  }

  return null;
}

export function normalizeTimestampIso(value: Date | string): string {
  if (value instanceof Date) {
    if (Number.isFinite(value.getTime())) {
      return value.toISOString();
    }
    return new Date(0).toISOString();
  }
  const parsed = Date.parse(String(value));
  if (Number.isFinite(parsed)) {
    return new Date(parsed).toISOString();
  }
  return new Date(0).toISOString();
}

/**
 * Scrubs and canonicalizes a single evidence record, stamping `scrubbed: true`.
 */
export function scrubEvidenceRecord(
  input: ComplianceEvidenceRecordInput,
): ComplianceEvidenceRecord {
  const scrubbedMeta = deepScrubValue(input.metadata ?? {});
  const normalizedMeta: Record<string, unknown> =
    scrubbedMeta &&
    typeof scrubbedMeta === "object" &&
    !Array.isArray(scrubbedMeta)
      ? (scrubbedMeta as Record<string, unknown>)
      : {};

  return {
    id: scrubComplianceText(input.id, MAX_ID_LENGTH, true) || "unknown",
    source: input.source,
    timestamp: normalizeTimestampIso(input.timestamp),
    pillar: input.pillar,
    action:
      scrubComplianceText(input.action, MAX_SHORT_FIELD_LENGTH) || "unknown",
    actor: scrubComplianceText(input.actor, MAX_SHORT_FIELD_LENGTH) || "system",
    resource:
      scrubComplianceText(input.resource, MAX_SHORT_FIELD_LENGTH) || "unknown",
    resourceId:
      input.resourceId === null || input.resourceId === undefined
        ? null
        : scrubComplianceText(input.resourceId, MAX_ID_LENGTH, true) || null,
    outcome: input.outcome,
    summary: scrubComplianceText(input.summary, MAX_TEXT_LENGTH),
    metadata: normalizedMeta,
    scrubbed: true,
  };
}

/**
 * Extracts only the canonical evidence payload fields hashed into each chain link.
 */
export function extractCanonicalEvidencePayload(
  record: ComplianceEvidenceRecord,
): ComplianceEvidenceRecord {
  return {
    id: record.id,
    source: record.source,
    timestamp: record.timestamp,
    pillar: record.pillar,
    action: record.action,
    actor: record.actor,
    resource: record.resource,
    resourceId: record.resourceId,
    outcome: record.outcome,
    summary: record.summary,
    metadata: record.metadata,
    scrubbed: true,
  };
}

/**
 * Deterministic canonical record ordering: `(timestamp ASC, id ASC)`.
 */
export function compareCanonicalEvidenceOrder(
  a: Pick<ComplianceEvidenceRecord, "timestamp" | "id">,
  b: Pick<ComplianceEvidenceRecord, "timestamp" | "id">,
): number {
  const msA = Date.parse(a.timestamp);
  const msB = Date.parse(b.timestamp);
  if (Number.isFinite(msA) && Number.isFinite(msB) && msA !== msB) {
    return msA - msB;
  }
  if (a.timestamp !== b.timestamp) {
    return a.timestamp < b.timestamp ? -1 : 1;
  }
  if (a.id !== b.id) {
    return a.id < b.id ? -1 : 1;
  }
  return 0;
}

/**
 * Computes a single hash-chain link:
 * `H_i = sha256(H_{i-1} + '|' + canonicalJson(record_i))`
 */
export function computeChainLinkHash(
  prevHash: string,
  record: ComplianceEvidenceRecord,
): string {
  const payload = extractCanonicalEvidencePayload(record);
  return sha256Hex(`${prevHash}|${canonicalJson(payload)}`);
}

/**
 * Sorts canonical evidence records deterministically by `(timestamp ASC, id ASC)`,
 * deep-scrubs every record through `sanitizeSecrets` (`scrubbed: true`), and
 * computes the tamper-evident SHA-256 hash chain with genesis `"GENESIS"`.
 */
export function computeAuditEvidenceChain(
  records: readonly ComplianceEvidenceRecordInput[],
): ComputedAuditEvidenceChain {
  const normalized = records
    .map((item) => scrubEvidenceRecord(item))
    .sort(compareCanonicalEvidenceOrder);

  const chained: ChainedComplianceEvidenceRecord[] = [];
  let runningPrevHash: string = COMPLIANCE_CHAIN_GENESIS;

  for (let i = 0; i < normalized.length; i += 1) {
    const record = normalized[i];
    const entryHash = computeChainLinkHash(runningPrevHash, record);
    chained.push({
      ...record,
      sequence: i,
      prevHash: runningPrevHash,
      entryHash,
    });
    runningPrevHash = entryHash;
  }

  const chainHeadSha256 =
    chained.length > 0 ? runningPrevHash : EMPTY_CHAIN_HEAD_SHA256;

  return {
    chainAlgorithm: COMPLIANCE_CHAIN_ALGORITHM,
    genesis: COMPLIANCE_CHAIN_GENESIS,
    chainHeadSha256,
    records: chained,
  };
}

function parseCandidateEvidenceRecord(raw: unknown): {
  record: ComplianceEvidenceRecord;
  sequence?: number;
  prevHash?: string;
  entryHash?: string;
} | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.id !== "string" ||
    obj.id.length === 0 ||
    typeof obj.source !== "string" ||
    !SOURCE_SET.has(obj.source) ||
    typeof obj.timestamp !== "string" ||
    !Number.isFinite(Date.parse(obj.timestamp)) ||
    typeof obj.pillar !== "string" ||
    !PILLAR_SET.has(obj.pillar) ||
    typeof obj.action !== "string" ||
    typeof obj.actor !== "string" ||
    typeof obj.resource !== "string" ||
    (obj.resourceId !== null && typeof obj.resourceId !== "string") ||
    typeof obj.outcome !== "string" ||
    !OUTCOME_SET.has(obj.outcome) ||
    typeof obj.summary !== "string" ||
    obj.metadata === null ||
    typeof obj.metadata !== "object" ||
    Array.isArray(obj.metadata) ||
    obj.scrubbed !== true
  ) {
    return null;
  }

  const record: ComplianceEvidenceRecord = {
    id: obj.id,
    source: obj.source as ComplianceEvidenceSource,
    timestamp: obj.timestamp,
    pillar: obj.pillar as ComplianceControlPillar,
    action: obj.action,
    actor: obj.actor,
    resource: obj.resource,
    resourceId: obj.resourceId as string | null,
    outcome: obj.outcome as ComplianceEvidenceOutcome,
    summary: obj.summary,
    metadata: obj.metadata as Record<string, unknown>,
    scrubbed: true,
  };

  return {
    record,
    sequence: typeof obj.sequence === "number" ? obj.sequence : undefined,
    prevHash: typeof obj.prevHash === "string" ? obj.prevHash : undefined,
    entryHash: typeof obj.entryHash === "string" ? obj.entryHash : undefined,
  };
}

/**
 * Verifies the cryptographic hash-chain integrity of an exported compliance
 * evidence bundle, detecting any added, removed, reordered, or altered record.
 */
export function verifyAuditEvidenceChain(
  bundle: ComplianceChainVerifyInput,
): ComplianceChainVerifyResult {
  const rawExpectedHead =
    typeof bundle.chainHeadSha256 === "string"
      ? bundle.chainHeadSha256.trim().toLowerCase()
      : "";
  const records = Array.isArray(bundle.records) ? bundle.records : [];

  if (!SHA256_HEX_RE.test(rawExpectedHead)) {
    return {
      valid: false,
      verifiedCount: 0,
      totalRecords: records.length,
      chainAlgorithm: COMPLIANCE_CHAIN_ALGORITHM,
      genesis: COMPLIANCE_CHAIN_GENESIS,
      computedChainHeadSha256: EMPTY_CHAIN_HEAD_SHA256,
      expectedChainHeadSha256: rawExpectedHead,
      firstMismatchIndex: 0,
      expectedHash: EMPTY_CHAIN_HEAD_SHA256,
      actualHash: rawExpectedHead,
      reason: "invalid_chain_head",
      message:
        "chainHeadSha256 must be a valid 64-character lowercase SHA-256 hex digest.",
    };
  }

  let runningPrevHash: string = COMPLIANCE_CHAIN_GENESIS;
  let verifiedCount = 0;
  let previousRecord: ComplianceEvidenceRecord | null = null;

  for (let i = 0; i < records.length; i += 1) {
    const parsed = parseCandidateEvidenceRecord(records[i]);
    if (!parsed) {
      return {
        valid: false,
        verifiedCount,
        totalRecords: records.length,
        chainAlgorithm: COMPLIANCE_CHAIN_ALGORITHM,
        genesis: COMPLIANCE_CHAIN_GENESIS,
        computedChainHeadSha256:
          verifiedCount > 0 ? runningPrevHash : EMPTY_CHAIN_HEAD_SHA256,
        expectedChainHeadSha256: rawExpectedHead,
        firstMismatchIndex: i,
        expectedHash: runningPrevHash,
        actualHash: "MALFORMED_RECORD",
        reason: "invalid_record",
        message: `Record at index ${i} is missing required canonical evidence fields.`,
      };
    }

    const { record, sequence, prevHash, entryHash } = parsed;

    // 1. Check previous hash link (catches deletions, insertions, and reorderings immediately)
    if (prevHash !== undefined && prevHash !== runningPrevHash) {
      return {
        valid: false,
        verifiedCount,
        totalRecords: records.length,
        chainAlgorithm: COMPLIANCE_CHAIN_ALGORITHM,
        genesis: COMPLIANCE_CHAIN_GENESIS,
        computedChainHeadSha256:
          verifiedCount > 0 ? runningPrevHash : EMPTY_CHAIN_HEAD_SHA256,
        expectedChainHeadSha256: rawExpectedHead,
        firstMismatchIndex: i,
        expectedHash: runningPrevHash,
        actualHash: prevHash,
        reason: "prev_hash_mismatch",
        message: `Chain link broken at index ${i}: prevHash does not match preceding link.`,
      };
    }

    // 2. Check deterministic canonical ordering (timestamp ASC, id ASC)
    if (
      previousRecord !== null &&
      compareCanonicalEvidenceOrder(previousRecord, record) > 0
    ) {
      return {
        valid: false,
        verifiedCount,
        totalRecords: records.length,
        chainAlgorithm: COMPLIANCE_CHAIN_ALGORITHM,
        genesis: COMPLIANCE_CHAIN_GENESIS,
        computedChainHeadSha256:
          verifiedCount > 0 ? runningPrevHash : EMPTY_CHAIN_HEAD_SHA256,
        expectedChainHeadSha256: rawExpectedHead,
        firstMismatchIndex: i,
        expectedHash: runningPrevHash,
        actualHash: entryHash ?? `${record.timestamp}|${record.id}`,
        reason: "out_of_order",
        message: `Canonical ordering violation at index ${i}: expected (timestamp ASC, id ASC).`,
      };
    }

    // 3. Check sequence index if present
    if (sequence !== undefined && sequence !== i) {
      return {
        valid: false,
        verifiedCount,
        totalRecords: records.length,
        chainAlgorithm: COMPLIANCE_CHAIN_ALGORITHM,
        genesis: COMPLIANCE_CHAIN_GENESIS,
        computedChainHeadSha256:
          verifiedCount > 0 ? runningPrevHash : EMPTY_CHAIN_HEAD_SHA256,
        expectedChainHeadSha256: rawExpectedHead,
        firstMismatchIndex: i,
        expectedHash: runningPrevHash,
        actualHash: entryHash ?? `sequence:${sequence}`,
        reason: "sequence_mismatch",
        message: `Sequence index mismatch at index ${i}: got ${sequence}.`,
      };
    }

    // 4. Recompute link digest and verify entryHash
    const recomputedHash = computeChainLinkHash(runningPrevHash, record);
    if (entryHash !== undefined && entryHash !== recomputedHash) {
      return {
        valid: false,
        verifiedCount,
        totalRecords: records.length,
        chainAlgorithm: COMPLIANCE_CHAIN_ALGORITHM,
        genesis: COMPLIANCE_CHAIN_GENESIS,
        computedChainHeadSha256:
          verifiedCount > 0 ? runningPrevHash : EMPTY_CHAIN_HEAD_SHA256,
        expectedChainHeadSha256: rawExpectedHead,
        firstMismatchIndex: i,
        expectedHash: recomputedHash,
        actualHash: entryHash,
        reason: "entry_hash_mismatch",
        message: `Record payload tampered at index ${i}: recomputed entryHash does not match.`,
      };
    }

    runningPrevHash = recomputedHash;
    previousRecord = record;
    verifiedCount += 1;
  }

  const computedHead =
    records.length > 0 ? runningPrevHash : EMPTY_CHAIN_HEAD_SHA256;

  if (computedHead !== rawExpectedHead) {
    return {
      valid: false,
      verifiedCount,
      totalRecords: records.length,
      chainAlgorithm: COMPLIANCE_CHAIN_ALGORITHM,
      genesis: COMPLIANCE_CHAIN_GENESIS,
      computedChainHeadSha256: computedHead,
      expectedChainHeadSha256: rawExpectedHead,
      firstMismatchIndex: records.length,
      expectedHash: rawExpectedHead,
      actualHash: computedHead,
      reason: "chain_head_mismatch",
      message:
        "Computed chain head does not match bundle chainHeadSha256 (records may have been appended, truncated, or altered).",
    };
  }

  return {
    valid: true,
    verifiedCount,
    totalRecords: records.length,
    chainAlgorithm: COMPLIANCE_CHAIN_ALGORITHM,
    genesis: COMPLIANCE_CHAIN_GENESIS,
    computedChainHeadSha256: computedHead,
    expectedChainHeadSha256: rawExpectedHead,
    message: `Verified ${verifiedCount} tamper-evident evidence record(s) with intact SHA-256 chain.`,
  };
}

// ── 4 Enterprise Control Pillars Classifier ──────────────────────────────────

const HIGH_RISK_EXACT_ACTIONS: ReadonlySet<string> = new Set([
  "approval_auto_policy.breaker_tripped",
  "task.killexecution",
  "deployment.stop",
  "guardrails.inbound_blocked",
  "node.dispatch.denied",
  "capability.provider_denied",
  "capability.version.publish_blocked",
  "capability.version.security_scan",
  "capability.sla_breach",
  "capability.degraded",
  "ai.fallback.exhausted",
  "cost_attribution.budget_alert_triggered",
  "employee_duty.charter.stepdown_flagged",
  "employee_duty.charter.work_item_capped",
  "mcp_server.oauth_fingerprint_mismatch",
  "mcp_server.tools_drift_detected",
  "authorization.refresh.replay",
  "apikey.auth_failure",
  "notification.payload_redacted",
  "personal_automation.payload_redacted",
  "employee.env_binding.runtime_credential_skipped",
]);

const HIGH_RISK_PREFIXES: readonly string[] = [
  "guardrails.",
  "kill_switch.",
  "killswitch.",
  "circuit_breaker.",
  "executor_network_policy.",
  "node.surface.",
];

const HIGH_RISK_PATTERN_RE =
  /(kill[-_]?switch|killexecution|emergency[-_]?stop|breaker[-_]?tripped|circuit[-_]?(trip|open)|guardrail|capability[-_]?surface|surface[-_]?block|command[-_]?denied|dispatch\.denied|provider[-_]?denied|publish[-_]?blocked|inbound[-_]?blocked|replay[-_]?attack|fingerprint[-_]?mismatch)/i;

const APPROVAL_EXACT_ACTIONS: ReadonlySet<string> = new Set([
  "workbench.approval_decided",
  "sop.clarification.escalated",
  "employee.memory.promote_request",
  "employee.memory.promote_reject",
]);

const APPROVAL_PREFIXES: readonly string[] = [
  "approval_center.",
  "approval_auto_policy.",
  "agent_approval.",
  "decision.",
  "im_pairing.",
  "node.pairing.",
  "employee.grant.request.",
];

const APPROVAL_PATTERN_RE =
  /(\.approve$|\.reject$|\.escalat|\.cosign|\.approval|review_approve|review_reject|review_submit|auto_policy)/i;

const ACCESS_RBAC_PREFIXES: readonly string[] = [
  "permission_rules.",
  "apikey.",
  "authorization.",
  "access_review.",
  "member.",
  "user.",
  "auth.",
  "scim.",
  "credential.",
  "appclient.",
  "im_identity.",
  "employee.grant.",
  "mcp_server.oauth_",
];

const ACCESS_RBAC_EXACT_ACTIONS: ReadonlySet<string> = new Set([
  "executor.rotate_token",
  "executor.install_cmd_viewed",
]);

const ACCESS_RBAC_PATTERN_RE =
  /(^|\.)(rbac|role|roles|grant|grants|permission|permissions|api[-_]?key|apikey|token|oauth|scim|totp|credential|access[-_]?review)(\.|$|_)/i;

const CHANGE_MGMT_PREFIXES: readonly string[] = [
  "sop.",
  "env_promotion.",
  "config.",
  "blueprint.",
  "employee_blueprint.",
  "employee_shadow.",
  "employee_evolution.",
  "capability.",
  "deployment.",
  "application.",
  "project.",
  "task.",
  "task_template.",
  "model_preset.",
  "ai_defaults.",
  "ai.fallback.",
  "llm_gateway.",
  "prompt_snippet.",
  "data_retention.",
  "runtime_ops.",
  "agent_topic_bus.",
  "subscription.",
  "briefing_schedules.",
  "run_preset.",
  "asset_transfer.",
  "memory_governance.",
  "notification.channel.",
  "notification.silence.",
  "employee.",
];

const CHANGE_MGMT_EXACT_ACTIONS: ReadonlySet<string> = new Set([
  "workbench.convert_to_sop",
  "workbench.rewind",
  "agent.session.crystallize_sop_draft",
  "agent.session.crystallize_personal_automation",
]);

const CHANGE_MGMT_PATTERN_RE =
  /(^|\.)(sop|blueprint|env[-_]?promotion|promotion|config|rollback|publish|version|schema|migration|deploy|release)(\.|$|_)/i;

export interface ClassifyControlPillarInput {
  source: ComplianceEvidenceSource;
  action: string;
  resource?: string | null;
  result?: string | null;
  breakerTripped?: boolean;
}

/**
 * Classifies an evidence item into one of the 4 enterprise governance control pillars:
 * 1. `access_and_rbac`: role/grant/permission-rule/API-key changes
 * 2. `human_in_the_loop_approvals`: approval decisions, rejections, escalations, and auto-policy hits
 * 3. `high_risk_blocks_and_guardrails`: denied commands, kill-switch events, circuit trips, capability-surface blocks
 * 4. `change_management_and_promotions`: SOP/blueprint/env-promotion/config mutations
 *
 * Returns `null` for non-governance operational noise (e.g. saved views, search queries, self-exports).
 */
export function classifyControlPillar(
  input: ClassifyControlPillarInput,
): ComplianceControlPillar | null {
  if (input.source === "agent_approvals") {
    return "human_in_the_loop_approvals";
  }

  if (input.source === "approval_auto_policy_rules") {
    return input.breakerTripped
      ? "high_risk_blocks_and_guardrails"
      : "human_in_the_loop_approvals";
  }

  const action = (input.action ?? "").trim().toLowerCase();
  const resource = (input.resource ?? "").trim().toLowerCase();
  const result = (input.result ?? "").trim().toLowerCase();

  if (!action || action === "audit.compliance_bundle.export") {
    return null;
  }

  // Pillar 3: High-risk blocks, denied commands, kill-switch events, circuit trips, capability-surface blocks
  if (
    HIGH_RISK_EXACT_ACTIONS.has(action) ||
    HIGH_RISK_PREFIXES.some((prefix) => action.startsWith(prefix)) ||
    HIGH_RISK_PATTERN_RE.test(action) ||
    HIGH_RISK_PATTERN_RE.test(resource)
  ) {
    return "high_risk_blocks_and_guardrails";
  }

  // Pillar 2: Human-in-the-loop approvals, rejections, escalations, and auto-policy hits
  if (
    APPROVAL_EXACT_ACTIONS.has(action) ||
    APPROVAL_PREFIXES.some((prefix) => action.startsWith(prefix)) ||
    APPROVAL_PATTERN_RE.test(action)
  ) {
    return "human_in_the_loop_approvals";
  }

  // Explicit failed/denied command or auth failure outside approval decisions -> guardrails
  if (
    result === "failure" &&
    /(deny|denied|block|blocked|forbid|forbidden|auth_failure|unauthorized|rejected)/i.test(
      action,
    )
  ) {
    return "high_risk_blocks_and_guardrails";
  }

  // Pillar 1: Access & RBAC (role/grant/permission-rule/API-key changes)
  if (
    ACCESS_RBAC_EXACT_ACTIONS.has(action) ||
    ACCESS_RBAC_PREFIXES.some((prefix) => action.startsWith(prefix)) ||
    ACCESS_RBAC_PATTERN_RE.test(action)
  ) {
    return "access_and_rbac";
  }

  // Pillar 4: Change management & promotions (SOP/blueprint/env-promotion/config mutations)
  if (
    CHANGE_MGMT_EXACT_ACTIONS.has(action) ||
    CHANGE_MGMT_PREFIXES.some((prefix) => action.startsWith(prefix)) ||
    CHANGE_MGMT_PATTERN_RE.test(action)
  ) {
    return "change_management_and_promotions";
  }

  return null;
}

/**
 * Extracts the `<domain>` prefix of a dot-separated audit action (e.g. `apikey.create` -> `apikey`).
 */
export function extractActionDomain(action: string): string {
  const normalized = (action ?? "").trim().toLowerCase();
  const dotIdx = normalized.indexOf(".");
  return dotIdx > 0 ? normalized.slice(0, dotIdx) : normalized;
}

/**
 * Checks whether an evidence record matches an optional `domains` filter list.
 * Callers may filter by control pillar key, audit action domain prefix, or source table.
 */
export function matchesDomainFilter(
  record: Pick<ComplianceEvidenceRecord, "pillar" | "action" | "source">,
  domains: readonly string[],
): boolean {
  if (domains.length === 0) return true;
  const actionDomain = extractActionDomain(record.action);
  for (const rawFilter of domains) {
    const token = rawFilter.trim().toLowerCase();
    if (!token) continue;
    if (
      token === record.pillar || // constant-time-exempt: 过滤词 token 是 pillar 域标识，非凭据
      token === actionDomain || // constant-time-exempt: 过滤词 token 是 action 域标识，非凭据
      token === record.source || // constant-time-exempt: 过滤词 token 是 source 标识，非凭据
      record.action.toLowerCase().startsWith(`${token}.`)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Aggregates classified records into the 4 enterprise control pillar summaries
 * annotated with framework-specific control references.
 */
export function buildControlSummary(
  records: readonly ComplianceEvidenceRecord[],
  framework: ComplianceFramework,
  unclassifiedCount: number = 0,
): ComplianceControlSummary {
  const meta = COMPLIANCE_FRAMEWORK_PILLAR_META[framework];

  const createEmptyPillar = (
    pillar: ComplianceControlPillar,
  ): CompliancePillarSummary => ({
    pillar,
    label: meta[pillar].label,
    controlRefs: [...meta[pillar].controlRefs],
    count: 0,
    failureOrDeniedCount: 0,
    earliestAt: null,
    latestAt: null,
  });

  const summary: ComplianceControlSummary = {
    access_and_rbac: createEmptyPillar("access_and_rbac"),
    human_in_the_loop_approvals: createEmptyPillar(
      "human_in_the_loop_approvals",
    ),
    high_risk_blocks_and_guardrails: createEmptyPillar(
      "high_risk_blocks_and_guardrails",
    ),
    change_management_and_promotions: createEmptyPillar(
      "change_management_and_promotions",
    ),
    totalClassified: 0,
    unclassifiedCount,
  };

  for (const record of records) {
    const bucket = summary[record.pillar];
    if (!bucket) continue;
    bucket.count += 1;
    summary.totalClassified += 1;

    if (
      record.outcome === "failure" ||
      record.outcome === "denied" ||
      record.outcome === "tripped"
    ) {
      bucket.failureOrDeniedCount += 1;
    }

    if (bucket.earliestAt === null || record.timestamp < bucket.earliestAt) {
      bucket.earliestAt = record.timestamp;
    }
    if (bucket.latestAt === null || record.timestamp > bucket.latestAt) {
      bucket.latestAt = record.timestamp;
    }
  }

  return summary;
}

// ── Deterministic Dossier Rendering (JSON & Markdown) ────────────────────────

function escapeMarkdownCell(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ")
    .trim();
}

/**
 * Renders a deterministic JSON dossier string suitable for offline archival
 * and direct re-submission to `POST /audit/compliance-export/verify`.
 */
export function renderComplianceJsonDossier(
  bundle: ComplianceEvidenceBundle,
): string {
  return JSON.stringify(bundle, null, 2);
}

/**
 * Renders a deterministic enterprise Markdown governance dossier with control
 * coverage matrix, cryptographic chain head attestation, source availability,
 * and scrubbed chronological evidence ledger.
 */
export function renderComplianceMarkdownDossier(
  bundle: ComplianceEvidenceBundle,
): string {
  const title = COMPLIANCE_FRAMEWORK_TITLES[bundle.framework];
  const lines: string[] = [
    `# ${title}`,
    "",
    "## Executive Attestation",
    "",
    `- **Schema Version**: \`${bundle.schemaVersion}\``,
    `- **Framework**: \`${bundle.framework}\``,
    `- **Audit Window**: \`${bundle.from}\` -> \`${bundle.to}\` (${bundle.windowDays} day(s))`,
    `- **Generated At**: \`${bundle.generatedAt}\``,
    `- **Records Included**: \`${bundle.recordCount}\` (truncated: \`${bundle.truncated}\`)`,
    `- **Secret Scrubbing**: \`${bundle.scrubbed}\` (deep-scrubbed via \`sanitizeSecrets\` prior to hashing)`,
    "",
    "## Cryptographic Chain Integrity",
    "",
    `- **Hash Algorithm**: \`${bundle.chainAlgorithm}\``,
    `- **Genesis Anchor**: \`${bundle.genesis}\``,
    `- **Chain Head SHA-256**: \`${bundle.chainHeadSha256}\``,
    `- **Link Formula**: \`H_i = sha256(H_{i-1} + '|' + canonicalJson(record_i))\` ordered by \`(timestamp ASC, id ASC)\``,
    "",
    "## Control Pillar Coverage",
    "",
    "| Control Pillar | Framework Refs | Records | Failures / Denials / Trips | Earliest | Latest |",
    "| --- | --- | ---: | ---: | --- | --- |",
  ];

  for (const pillar of COMPLIANCE_CONTROL_PILLARS) {
    const item = bundle.controlSummary[pillar];
    lines.push(
      `| \`${item.pillar}\` (${escapeMarkdownCell(item.label)}) | ${escapeMarkdownCell(item.controlRefs.join(", "))} | ${item.count} | ${item.failureOrDeniedCount} | ${item.earliestAt ?? "-"} | ${item.latestAt ?? "-"} |`,
    );
  }

  lines.push(
    "",
    "## Evidence Source Availability",
    "",
    "| Source Table | Status | Fetched Rows | Notes |",
    "| --- | --- | ---: | --- |",
  );

  for (const src of bundle.sources) {
    lines.push(
      `| \`${src.source}\` | ${src.available ? "available" : "degraded"} | ${src.fetchedCount} | ${escapeMarkdownCell(src.degradedReason ?? "ok")} |`,
    );
  }

  lines.push("", "## Chronological Tamper-Evident Evidence Ledger", "");

  if (bundle.records.length === 0) {
    lines.push(
      "_No matching governance evidence records in the selected window._",
    );
  } else {
    lines.push(
      "| # | Timestamp | Pillar | Source | Action | Actor | Resource | Outcome | Summary | Entry Hash |",
      "| ---: | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    );
    for (const rec of bundle.records) {
      const resourceText = rec.resourceId
        ? `${rec.resource}:${rec.resourceId}`
        : rec.resource;
      lines.push(
        `| ${rec.sequence} | \`${rec.timestamp}\` | \`${rec.pillar}\` | \`${rec.source}\` | \`${escapeMarkdownCell(rec.action)}\` | ${escapeMarkdownCell(rec.actor)} | ${escapeMarkdownCell(resourceText)} | \`${rec.outcome}\` | ${escapeMarkdownCell(rec.summary)} | \`${rec.entryHash.slice(0, 16)}\` |`,
      );
    }
  }

  lines.push("");
  return lines.join("\n");
}

export function renderComplianceDossier(
  bundle: ComplianceEvidenceBundle,
  format: ComplianceExportFormat,
): string {
  return format === "markdown"
    ? renderComplianceMarkdownDossier(bundle)
    : renderComplianceJsonDossier(bundle);
}

export function buildComplianceExportFilename(
  framework: ComplianceFramework,
  fromIso: string,
  toIso: string,
  format: ComplianceExportFormat,
): string {
  const fromDate = fromIso.slice(0, 10);
  const toDate = toIso.slice(0, 10);
  const ext = format === "markdown" ? "md" : "json";
  return `compliance-evidence-${framework}-${fromDate}_${toDate}.${ext}`;
}
