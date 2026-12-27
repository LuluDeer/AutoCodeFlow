import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { AuditService } from "../audit.service";
import {
  COMPLIANCE_CHAIN_ALGORITHM,
  COMPLIANCE_CHAIN_GENESIS,
  COMPLIANCE_EXPORT_AUDIT_RESOURCE,
  COMPLIANCE_EXPORT_DEFAULT_LIMIT,
  COMPLIANCE_EXPORT_DEFAULT_WINDOW_DAYS,
  COMPLIANCE_EXPORT_FORMATS,
  COMPLIANCE_EXPORT_MAX_LIMIT,
  COMPLIANCE_EXPORT_MAX_WINDOW_DAYS,
  COMPLIANCE_EXPORT_MIN_LIMIT,
  COMPLIANCE_EXPORT_MIN_WINDOW_DAYS,
  COMPLIANCE_EXPORT_SCHEMA_VERSION,
  COMPLIANCE_FRAMEWORKS,
  COMPLIANCE_VERIFY_MAX_RECORDS,
  type AgentApprovalRawRow,
  type ApprovalAutoPolicyRawRow,
  type AuditLogRawRow,
  type ComplianceChainVerifyResult,
  type ComplianceEvidenceBundle,
  type ComplianceEvidenceOutcome,
  type ComplianceEvidenceRecordInput,
  type ComplianceEvidenceSource,
  type ComplianceExportActor,
  type ComplianceExportFormat,
  type ComplianceExportResult,
  type ComplianceFramework,
  type ComplianceSourceStatus,
} from "./compliance-export.types";
import {
  buildComplianceExportFilename,
  buildControlSummary,
  classifyControlPillar,
  compareCanonicalEvidenceOrder,
  computeAuditEvidenceChain,
  extractActionDomain,
  matchesDomainFilter,
  normalizeTimestampIso,
  renderComplianceDossier,
  scrubComplianceText,
  sha256Hex,
  verifyAuditEvidenceChain,
} from "./compliance-export.util";
import type {
  GenerateComplianceExportDto,
  VerifyComplianceBundleDto,
} from "./dto/compliance-export.dto";

const DAY_MS = 24 * 60 * 60 * 1000;
const FRAMEWORK_SET: ReadonlySet<string> = new Set(COMPLIANCE_FRAMEWORKS);
const FORMAT_SET: ReadonlySet<string> = new Set(COMPLIANCE_EXPORT_FORMATS);

const SQL_AUDIT_LOGS = `
  SELECT
    "id",
    "userId",
    "username",
    "action",
    "resource",
    "resourceId",
    "detail",
    "ip",
    "result",
    "createdAt"
  FROM "audit_logs"
  WHERE "createdAt" >= $1
    AND "createdAt" <= $2
  ORDER BY "createdAt" ASC, "id" ASC
  LIMIT $3
`;

const SQL_AGENT_APPROVALS_FULL = `
  SELECT
    "id"::text AS "id",
    "approvalKey",
    "sessionId"::text AS "sessionId",
    "toolName",
    "reason",
    "argsDigest",
    "status",
    "scope",
    "policyFingerprint",
    "decidedBy",
    "decidedAt",
    "consumedAt",
    "revokedAt",
    "revokedBy",
    "requiredApprovers",
    "cosignStatus",
    "createdAt"
  FROM "agent_approvals"
  WHERE (
    ("createdAt" >= $1 AND "createdAt" <= $2)
    OR ("decidedAt" >= $1 AND "decidedAt" <= $2)
  )
  ORDER BY COALESCE("decidedAt", "createdAt") ASC, "id" ASC
  LIMIT $3
`;

const SQL_AGENT_APPROVALS_LEGACY = `
  SELECT
    "id"::text AS "id",
    "approvalKey",
    "sessionId"::text AS "sessionId",
    "toolName",
    "reason",
    "status",
    "decidedBy",
    "decidedAt",
    "createdAt"
  FROM "agent_approvals"
  WHERE (
    ("createdAt" >= $1 AND "createdAt" <= $2)
    OR ("decidedAt" >= $1 AND "decidedAt" <= $2)
  )
  ORDER BY COALESCE("decidedAt", "createdAt") ASC, "id" ASC
  LIMIT $3
`;

const SQL_APPROVAL_AUTO_POLICY_RULES = `
  SELECT
    "id"::text AS "id",
    "name",
    "description",
    "enabled",
    "priority",
    "scope_type" AS "scopeType",
    "scope_id"::text AS "scopeId",
    "match_conditions" AS "matchConditions",
    "action",
    "guardrails",
    "breaker_tripped" AS "breakerTripped",
    "breaker_tripped_reason" AS "breakerTrippedReason",
    "expires_at" AS "expiresAt",
    "created_by" AS "createdBy",
    "created_at" AS "createdAt",
    "updated_at" AS "updatedAt"
  FROM "approval_auto_policy_rules"
  WHERE (
    ("updated_at" >= $1 AND "updated_at" <= $2)
    OR ("created_at" >= $1 AND "created_at" <= $2)
    OR "breaker_tripped" = true
  )
  ORDER BY "updated_at" ASC, "id" ASC
  LIMIT $3
`;

function extractPgErrorCode(err: unknown): string | null {
  if (!err || typeof err !== "object") return null;
  const candidate = err as {
    code?: unknown;
    driverError?: { code?: unknown };
  };
  if (typeof candidate.code === "string") return candidate.code;
  if (typeof candidate.driverError?.code === "string") {
    return candidate.driverError.code;
  }
  return null;
}

export function isMissingTableError(err: unknown): boolean {
  const code = extractPgErrorCode(err);
  if (code === "42P01") return true;
  if (!err || typeof err !== "object") return false;
  const candidate = err as {
    message?: unknown;
    driverError?: { message?: unknown };
  };
  const msg = `${typeof candidate.message === "string" ? candidate.message : ""} ${
    typeof candidate.driverError?.message === "string"
      ? candidate.driverError.message
      : ""
  }`;
  return (
    /relation\s+["']?[^"']+["']?\s+does not exist/i.test(msg) ||
    /undefined_table/i.test(msg) ||
    /no such table/i.test(msg)
  );
}

function isMissingColumnError(err: unknown): boolean {
  const code = extractPgErrorCode(err);
  if (code === "42703") return true;
  if (!err || typeof err !== "object") return false;
  const candidate = err as {
    message?: unknown;
    driverError?: { message?: unknown };
  };
  const msg = `${typeof candidate.message === "string" ? candidate.message : ""} ${
    typeof candidate.driverError?.message === "string"
      ? candidate.driverError.message
      : ""
  }`;
  return /column\s+["']?[^"']+["']?\s+does not exist/i.test(msg);
}

interface ResolvedTimeWindow {
  fromDate: Date;
  toDate: Date;
  fromIso: string;
  toIso: string;
  windowDays: number;
}

interface TableReadResult<T> {
  source: ComplianceEvidenceSource;
  available: boolean;
  rows: T[];
  hitFetchCap: boolean;
  degradedReason?: string;
}

/**
 * Tamper-Evident Audit Chain Verifier & Compliance Evidence Bundle Exporter.
 *
 * Zero-migration read-only SQL aggregation across `audit_logs`,
 * `agent_approvals`, and `approval_auto_policy_rules`, with PG `42P01`
 * fail-open degradation, deep `sanitizeSecrets` redaction, deterministic
 * SHA-256 hash-chain generation/verification, and metadata-only audit logging.
 */
@Injectable()
export class ComplianceExportService {
  private readonly logger = new Logger(ComplianceExportService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Optional()
    private readonly auditService: AuditService | null = null,
  ) {}

  async generate(
    dto: GenerateComplianceExportDto = {},
    actor?: ComplianceExportActor,
    now: Date = new Date(),
  ): Promise<ComplianceExportResult> {
    const window = this.resolveWindow(dto, now);
    const framework = this.resolveFramework(dto.framework);
    const format = this.resolveFormat(dto.format);
    const domains = this.resolveDomains(dto.domains);
    const limit = this.resolveLimit(dto.limit);

    const auditFetchCap = Math.min(limit + 500, 4001);
    const approvalFetchCap = limit + 1;
    const autoPolicyFetchCap = Math.min(limit + 1, 501);

    const [auditRead, approvalRead, autoPolicyRead] = await Promise.all([
      this.readAuditLogs(window.fromDate, window.toDate, auditFetchCap),
      this.readAgentApprovals(window.fromDate, window.toDate, approvalFetchCap),
      this.readApprovalAutoPolicies(
        window.fromDate,
        window.toDate,
        autoPolicyFetchCap,
      ),
    ]);

    const sources: ComplianceSourceStatus[] = [
      this.toSourceStatus(auditRead),
      this.toSourceStatus(approvalRead),
      this.toSourceStatus(autoPolicyRead),
    ];
    const degradedSources = sources
      .filter((item) => !item.available)
      .map((item) => item.source);

    const candidates: ComplianceEvidenceRecordInput[] = [];
    let unclassifiedCount = 0;

    for (const row of auditRead.rows) {
      const mapped = this.mapAuditLogRow(row);
      if (!mapped) {
        unclassifiedCount += 1;
        continue;
      }
      if (matchesDomainFilter(mapped, domains)) {
        candidates.push(mapped);
      }
    }

    for (const row of approvalRead.rows) {
      const mapped = this.mapAgentApprovalRow(row, window);
      if (matchesDomainFilter(mapped, domains)) {
        candidates.push(mapped);
      }
    }

    for (const row of autoPolicyRead.rows) {
      const mapped = this.mapApprovalAutoPolicyRow(row, window);
      if (matchesDomainFilter(mapped, domains)) {
        candidates.push(mapped);
      }
    }

    candidates.sort(compareCanonicalEvidenceOrder);

    const truncatedByLimit = candidates.length > limit;
    const truncatedBySourceCap =
      candidates.length >= limit &&
      (auditRead.hitFetchCap ||
        approvalRead.hitFetchCap ||
        autoPolicyRead.hitFetchCap);
    const truncated = truncatedByLimit || truncatedBySourceCap;

    const boundedCandidates = truncatedByLimit
      ? candidates.slice(0, limit)
      : candidates;

    const chain = computeAuditEvidenceChain(boundedCandidates);
    const controlSummary = buildControlSummary(
      chain.records,
      framework,
      unclassifiedCount,
    );

    const generatedAt = now.toISOString();
    const bundle: ComplianceEvidenceBundle = {
      schemaVersion: COMPLIANCE_EXPORT_SCHEMA_VERSION,
      framework,
      generatedAt,
      from: window.fromIso,
      to: window.toIso,
      windowDays: window.windowDays,
      chainAlgorithm: COMPLIANCE_CHAIN_ALGORITHM,
      genesis: COMPLIANCE_CHAIN_GENESIS,
      chainHeadSha256: chain.chainHeadSha256,
      recordCount: chain.records.length,
      truncated,
      scrubbed: true,
      controlSummary,
      sources,
      degradedSources,
      records: chain.records,
    };

    const content = renderComplianceDossier(bundle, format);
    const contentSha256 = sha256Hex(content);
    const filename = buildComplianceExportFilename(
      framework,
      window.fromIso,
      window.toIso,
      format,
    );
    const mimeType =
      format === "markdown" ? "text/markdown" : "application/json";

    await this.writeMetadataOnlyExportAudit({
      actor,
      framework,
      format,
      window,
      domains,
      limit,
      recordCount: bundle.recordCount,
      truncated,
      chainHeadSha256: bundle.chainHeadSha256,
      contentSha256,
      degradedSources,
      pillarCounts: {
        access_and_rbac: controlSummary.access_and_rbac.count,
        human_in_the_loop_approvals:
          controlSummary.human_in_the_loop_approvals.count,
        high_risk_blocks_and_guardrails:
          controlSummary.high_risk_blocks_and_guardrails.count,
        change_management_and_promotions:
          controlSummary.change_management_and_promotions.count,
      },
    });

    return {
      schemaVersion: bundle.schemaVersion,
      framework,
      format,
      generatedAt,
      from: bundle.from,
      to: bundle.to,
      windowDays: bundle.windowDays,
      chainAlgorithm: bundle.chainAlgorithm,
      genesis: bundle.genesis,
      chainHeadSha256: bundle.chainHeadSha256,
      contentSha256,
      recordCount: bundle.recordCount,
      truncated,
      scrubbed: true,
      filename,
      mimeType,
      controlSummary,
      sources,
      degradedSources,
      content,
      bundle,
    };
  }

  verify(dto: VerifyComplianceBundleDto): ComplianceChainVerifyResult {
    const rawTarget: Record<string, unknown> =
      dto &&
      typeof dto === "object" &&
      dto.bundle &&
      typeof dto.bundle === "object" &&
      !Array.isArray(dto.bundle)
        ? dto.bundle
        : ((dto ?? {}) as Record<string, unknown>);

    const chainHeadSha256 = rawTarget.chainHeadSha256;
    const records = rawTarget.records;

    if (typeof chainHeadSha256 !== "string" || !chainHeadSha256.trim()) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "verify 请求必须包含非空的 chainHeadSha256 字符串",
      });
    }

    if (!Array.isArray(records)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "verify 请求必须包含 records 数组",
      });
    }

    if (records.length > COMPLIANCE_VERIFY_MAX_RECORDS) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `单次验链记录数不可超过 ${COMPLIANCE_VERIFY_MAX_RECORDS} 条`,
      });
    }

    return verifyAuditEvidenceChain({
      chainHeadSha256,
      records,
    });
  }

  // ── Input Validation Helpers ───────────────────────────────────────────────

  private resolveWindow(
    dto: GenerateComplianceExportDto,
    now: Date,
  ): ResolvedTimeWindow {
    let toMs: number;
    if (dto.to !== undefined) {
      toMs = Date.parse(dto.to);
      if (!Number.isFinite(toMs)) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "无效的 to 时间戳（需为 ISO-8601 格式）",
        });
      }
    } else {
      toMs = now.getTime();
    }

    let fromMs: number;
    if (dto.from !== undefined) {
      fromMs = Date.parse(dto.from);
      if (!Number.isFinite(fromMs)) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "无效的 from 时间戳（需为 ISO-8601 格式）",
        });
      }
    } else {
      const rawDays = dto.days ?? COMPLIANCE_EXPORT_DEFAULT_WINDOW_DAYS;
      if (
        typeof rawDays !== "number" ||
        !Number.isInteger(rawDays) ||
        rawDays < COMPLIANCE_EXPORT_MIN_WINDOW_DAYS ||
        rawDays > COMPLIANCE_EXPORT_MAX_WINDOW_DAYS
      ) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: `窗口天数 days 必须为 ${COMPLIANCE_EXPORT_MIN_WINDOW_DAYS}..${COMPLIANCE_EXPORT_MAX_WINDOW_DAYS} 之间的整数`,
        });
      }
      fromMs = toMs - rawDays * DAY_MS;
    }

    if (fromMs >= toMs) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "时间窗口非法：from 必须早于 to",
      });
    }

    const spanMs = toMs - fromMs;
    if (spanMs > COMPLIANCE_EXPORT_MAX_WINDOW_DAYS * DAY_MS) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `合规证据导出窗口不能超过 ${COMPLIANCE_EXPORT_MAX_WINDOW_DAYS} 天`,
      });
    }

    const windowDays = Math.min(
      COMPLIANCE_EXPORT_MAX_WINDOW_DAYS,
      Math.max(COMPLIANCE_EXPORT_MIN_WINDOW_DAYS, Math.ceil(spanMs / DAY_MS)),
    );

    const fromDate = new Date(fromMs);
    const toDate = new Date(toMs);
    return {
      fromDate,
      toDate,
      fromIso: fromDate.toISOString(),
      toIso: toDate.toISOString(),
      windowDays,
    };
  }

  private resolveFramework(raw?: string): ComplianceFramework {
    if (!raw) return "general";
    const normalized = raw
      .trim()
      .toLowerCase()
      .replace(/^soc[-_]2$/, "soc2")
      .replace(/^iso[-_]27001$/, "iso27001");
    if (!FRAMEWORK_SET.has(normalized)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `不支持的合规框架：${scrubComplianceText(raw, 40)}（可选：${COMPLIANCE_FRAMEWORKS.join(" | ")}）`,
      });
    }
    return normalized as ComplianceFramework;
  }

  private resolveFormat(raw?: string): ComplianceExportFormat {
    if (!raw) return "json";
    const normalized = raw.trim().toLowerCase();
    if (!FORMAT_SET.has(normalized)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `不支持的导出格式：${scrubComplianceText(raw, 40)}（可选：${COMPLIANCE_EXPORT_FORMATS.join(" | ")}）`,
      });
    }
    return normalized as ComplianceExportFormat;
  }

  private resolveDomains(raw?: readonly string[] | string): string[] {
    if (!raw) return [];
    const tokens = Array.isArray(raw)
      ? raw
      : typeof raw === "string"
        ? raw.split(",")
        : [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of tokens) {
      const normalized = String(item ?? "")
        .trim()
        .toLowerCase();
      if (!normalized || seen.has(normalized)) continue;
      if (!/^[a-z0-9_.-]{1,64}$/.test(normalized)) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: `domains 包含非法标识符：${scrubComplianceText(normalized, 40)}`,
        });
      }
      seen.add(normalized);
      out.push(normalized);
      if (out.length >= 50) break;
    }
    return out;
  }

  private resolveLimit(raw?: number): number {
    if (raw === undefined || raw === null) {
      return COMPLIANCE_EXPORT_DEFAULT_LIMIT;
    }
    if (
      typeof raw !== "number" ||
      !Number.isInteger(raw) ||
      raw < COMPLIANCE_EXPORT_MIN_LIMIT ||
      raw > COMPLIANCE_EXPORT_MAX_LIMIT
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `limit 必须为 ${COMPLIANCE_EXPORT_MIN_LIMIT}..${COMPLIANCE_EXPORT_MAX_LIMIT} 之间的整数`,
      });
    }
    return raw;
  }

  // ── Parameterized Read-Only SQL Queries (Fail-Open on PG 42P01) ────────────

  private async readAuditLogs(
    fromDate: Date,
    toDate: Date,
    fetchCap: number,
  ): Promise<TableReadResult<AuditLogRawRow>> {
    return this.safeReadRows<AuditLogRawRow>(
      "audit_logs",
      SQL_AUDIT_LOGS,
      [fromDate, toDate, fetchCap],
      fetchCap,
    );
  }

  private async readAgentApprovals(
    fromDate: Date,
    toDate: Date,
    fetchCap: number,
  ): Promise<TableReadResult<AgentApprovalRawRow>> {
    try {
      const raw = await this.dataSource.query(SQL_AGENT_APPROVALS_FULL, [
        fromDate,
        toDate,
        fetchCap,
      ]);
      const rows = Array.isArray(raw) ? (raw as AgentApprovalRawRow[]) : [];
      return {
        source: "agent_approvals",
        available: true,
        rows,
        hitFetchCap: rows.length >= fetchCap,
      };
    } catch (err: unknown) {
      if (isMissingTableError(err)) {
        this.logger.warn(
          "[compliance-export] table agent_approvals unavailable (42P01); degrading fail-open.",
        );
        return {
          source: "agent_approvals",
          available: false,
          rows: [],
          hitFetchCap: false,
          degradedReason: "table_unavailable_42P01",
        };
      }
      if (isMissingColumnError(err)) {
        this.logger.warn(
          "[compliance-export] agent_approvals optional columns missing (42703); falling back to legacy column projection.",
        );
        return this.safeReadRows<AgentApprovalRawRow>(
          "agent_approvals",
          SQL_AGENT_APPROVALS_LEGACY,
          [fromDate, toDate, fetchCap],
          fetchCap,
        );
      }
      throw err;
    }
  }

  private async readApprovalAutoPolicies(
    fromDate: Date,
    toDate: Date,
    fetchCap: number,
  ): Promise<TableReadResult<ApprovalAutoPolicyRawRow>> {
    return this.safeReadRows<ApprovalAutoPolicyRawRow>(
      "approval_auto_policy_rules",
      SQL_APPROVAL_AUTO_POLICY_RULES,
      [fromDate, toDate, fetchCap],
      fetchCap,
    );
  }

  private async safeReadRows<T>(
    source: ComplianceEvidenceSource,
    sql: string,
    params: unknown[],
    fetchCap: number,
  ): Promise<TableReadResult<T>> {
    try {
      const raw = await this.dataSource.query(sql, params);
      const rows = Array.isArray(raw) ? (raw as T[]) : [];
      return {
        source,
        available: true,
        rows,
        hitFetchCap: rows.length >= fetchCap,
      };
    } catch (err: unknown) {
      if (isMissingTableError(err)) {
        this.logger.warn(
          `[compliance-export] table ${source} unavailable (42P01); degrading fail-open.`,
        );
        return {
          source,
          available: false,
          rows: [],
          hitFetchCap: false,
          degradedReason: "table_unavailable_42P01",
        };
      }
      throw err;
    }
  }

  private toSourceStatus<T>(res: TableReadResult<T>): ComplianceSourceStatus {
    const status: ComplianceSourceStatus = {
      source: res.source,
      available: res.available,
      fetchedCount: res.rows.length,
    };
    if (res.degradedReason) {
      status.degradedReason = res.degradedReason;
    }
    return status;
  }

  // ── Row Mappers ────────────────────────────────────────────────────────────

  private mapAuditLogRow(
    row: AuditLogRawRow,
  ): ComplianceEvidenceRecordInput | null {
    const pillar = classifyControlPillar({
      source: "audit_logs",
      action: row.action,
      resource: row.resource,
      result: row.result,
    });
    if (!pillar) return null;

    const actionLower = (row.action ?? "").toLowerCase();
    const resultLower = (row.result ?? "success").toLowerCase();
    let outcome: ComplianceEvidenceOutcome = "success";
    if (resultLower === "failure") {
      outcome = "failure";
    } else if (/(breaker_tripped|circuit_trip|exhausted)/i.test(actionLower)) {
      outcome = "tripped";
    } else if (
      /(deny|denied|block|blocked|reject|rejected)/i.test(actionLower)
    ) {
      outcome = "denied";
    }

    const detailObj =
      row.detail && typeof row.detail === "object" && !Array.isArray(row.detail)
        ? row.detail
        : {};
    const detailActor =
      typeof detailObj.actor === "string" && detailObj.actor.trim()
        ? detailObj.actor.trim()
        : null;
    const actor =
      (row.username && row.username.trim()) ||
      detailActor ||
      (row.userId !== null && row.userId !== undefined
        ? `user:${row.userId}`
        : "system");

    const resource =
      (row.resource && row.resource.trim()) || extractActionDomain(row.action);
    const detailReason =
      typeof detailObj.reason === "string" && detailObj.reason.trim()
        ? ` (${detailObj.reason.trim()})`
        : "";
    const summary = `${row.action} on ${resource}${
      row.resourceId ? `:${row.resourceId}` : ""
    } [${outcome}]${detailReason}`;

    return {
      id: `audit:${String(row.id)}`,
      source: "audit_logs",
      timestamp: normalizeTimestampIso(row.createdAt),
      pillar,
      action: row.action,
      actor,
      resource,
      resourceId: row.resourceId ?? null,
      outcome,
      summary,
      metadata: {
        userId: row.userId ?? null,
        ip: row.ip ?? null,
        result: row.result ?? "success",
        detail: detailObj,
      },
    };
  }

  private mapAgentApprovalRow(
    row: AgentApprovalRawRow,
    window: ResolvedTimeWindow,
  ): ComplianceEvidenceRecordInput {
    const status = (row.status ?? "pending").trim().toLowerCase();
    const decidedIso = row.decidedAt
      ? normalizeTimestampIso(row.decidedAt)
      : null;
    const createdIso = normalizeTimestampIso(row.createdAt);
    const timestamp =
      decidedIso && decidedIso >= window.fromIso && decidedIso <= window.toIso
        ? decidedIso
        : createdIso;

    let outcome: ComplianceEvidenceOutcome = "pending";
    if (status === "granted" || status === "consumed") {
      outcome = "success";
    } else if (
      status === "denied" ||
      status === "revoked" ||
      status === "expired"
    ) {
      outcome = "denied";
    }

    const actor =
      (row.decidedBy && row.decidedBy.trim()) ||
      (row.revokedBy && row.revokedBy.trim()) ||
      "system";

    const reasonSuffix =
      row.reason && row.reason.trim() ? `: ${row.reason.trim()}` : "";
    const summary = `Approval ${status} for tool ${row.toolName} (scope=${row.scope ?? "once"})${reasonSuffix}`;

    return {
      id: `approval:${row.id}`,
      source: "agent_approvals",
      timestamp,
      pillar: "human_in_the_loop_approvals",
      action: `agent_approval.${status}`,
      actor,
      resource: "agent_approval",
      resourceId: row.approvalKey || row.id,
      outcome,
      summary,
      metadata: {
        approvalKey: row.approvalKey,
        sessionId: row.sessionId,
        toolName: row.toolName,
        status,
        scope: row.scope ?? "once",
        argsDigest: row.argsDigest ?? null,
        policyFingerprint: row.policyFingerprint ?? null,
        decidedBy: row.decidedBy ?? null,
        decidedAt: decidedIso,
        consumedAt: row.consumedAt
          ? normalizeTimestampIso(row.consumedAt)
          : null,
        revokedAt: row.revokedAt ? normalizeTimestampIso(row.revokedAt) : null,
        revokedBy: row.revokedBy ?? null,
        requiredApprovers: row.requiredApprovers ?? 1,
        cosignStatus: row.cosignStatus ?? "none",
      },
    };
  }

  private mapApprovalAutoPolicyRow(
    row: ApprovalAutoPolicyRawRow,
    window: ResolvedTimeWindow,
  ): ComplianceEvidenceRecordInput {
    const breakerTripped = Boolean(row.breakerTripped);
    const pillar = classifyControlPillar({
      source: "approval_auto_policy_rules",
      action: row.action,
      breakerTripped,
    })!;

    const updatedIso = normalizeTimestampIso(row.updatedAt);
    const createdIso = normalizeTimestampIso(row.createdAt);
    const timestamp =
      updatedIso >= window.fromIso && updatedIso <= window.toIso
        ? updatedIso
        : createdIso >= window.fromIso && createdIso <= window.toIso
          ? createdIso
          : updatedIso;

    const outcome: ComplianceEvidenceOutcome = breakerTripped
      ? "tripped"
      : row.enabled
        ? "active"
        : "pending";

    const action = breakerTripped
      ? "approval_auto_policy.breaker_tripped"
      : `approval_auto_policy.${row.action}`;

    const actor =
      row.createdBy !== null && row.createdBy !== undefined
        ? `user:${row.createdBy}`
        : "system";

    const breakerNote =
      breakerTripped && row.breakerTrippedReason
        ? ` — breaker tripped: ${row.breakerTrippedReason}`
        : "";
    const summary = `Auto-policy "${row.name}" (${row.action}, scope=${row.scopeType}, enabled=${String(Boolean(row.enabled))})${breakerNote}`;

    return {
      id: `auto_policy:${row.id}`,
      source: "approval_auto_policy_rules",
      timestamp,
      pillar,
      action,
      actor,
      resource: "approval_auto_policy_rule",
      resourceId: row.id,
      outcome,
      summary,
      metadata: {
        name: row.name,
        description: row.description ?? null,
        enabled: Boolean(row.enabled),
        priority: row.priority,
        scopeType: row.scopeType,
        scopeId: row.scopeId ?? null,
        action: row.action,
        matchConditions: row.matchConditions ?? {},
        guardrails: row.guardrails ?? {},
        breakerTripped,
        breakerTrippedReason: row.breakerTrippedReason ?? null,
        expiresAt: row.expiresAt ? normalizeTimestampIso(row.expiresAt) : null,
      },
    };
  }

  // ── Metadata-Only Fail-Open Audit Logging ──────────────────────────────────

  private async writeMetadataOnlyExportAudit(params: {
    actor?: ComplianceExportActor;
    framework: ComplianceFramework;
    format: ComplianceExportFormat;
    window: ResolvedTimeWindow;
    domains: string[];
    limit: number;
    recordCount: number;
    truncated: boolean;
    chainHeadSha256: string;
    contentSha256: string;
    degradedSources: string[];
    pillarCounts: Record<string, number>;
  }): Promise<void> {
    if (!this.auditService) return;
    try {
      await this.auditService.log({
        userId: params.actor?.id,
        username: params.actor?.username,
        action: "audit.compliance_bundle.export",
        resource: COMPLIANCE_EXPORT_AUDIT_RESOURCE,
        resourceId: `${params.framework}:${params.format}`,
        result: "success",
        detail: {
          framework: params.framework,
          format: params.format,
          from: params.window.fromIso,
          to: params.window.toIso,
          windowDays: params.window.windowDays,
          domains: params.domains,
          limit: params.limit,
          recordCount: params.recordCount,
          truncated: params.truncated,
          chainHeadSha256: params.chainHeadSha256,
          contentSha256: params.contentSha256,
          degradedSources: params.degradedSources,
          pillarCounts: params.pillarCounts,
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `[compliance-export] audit write failed for audit.compliance_bundle.export: ${scrubComplianceText(
          err instanceof Error ? err.message : String(err),
          200,
        )}`,
      );
    }
  }
}
