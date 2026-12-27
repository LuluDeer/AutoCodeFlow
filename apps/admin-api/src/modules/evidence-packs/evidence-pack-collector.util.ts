// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 982 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Logger } from "@nestjs/common";
import { DataSource } from "typeorm";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import type {
  EvidenceApprovalEntry,
  EvidenceAuditEventEntry,
  EvidenceCostSummary,
  EvidenceDegradedSection,
  EvidenceDeliverableEntry,
  EvidenceModelCostBreakdown,
  EvidencePackScopeType,
  EvidenceScopeSummary,
  EvidenceSectionHealth,
  EvidenceSessionEntry,
} from "./evidence-pack.types";
import {
  maskEmail,
  maskIpAddress,
  redactEvidenceText,
  redactEvidenceValue,
} from "./evidence-pack-redact.util";

/** 单项明细最大采集条数（+1 lookahead 用于判定 truncated，避免超大窗口 OOM）。 */
export const EVIDENCE_SECTION_ROW_CAP = 200;

export interface CollectEvidenceInput {
  scopeType: EvidencePackScopeType;
  scopeId: string;
  periodStart: Date;
  periodEnd: Date;
}

export interface CollectedEvidenceData {
  scope: EvidenceScopeSummary;
  sessions: EvidenceSessionEntry[];
  deliverables: EvidenceDeliverableEntry[];
  approvals: EvidenceApprovalEntry[];
  auditEvents: EvidenceAuditEventEntry[];
  costSummary: EvidenceCostSummary;
  truncated: {
    sessions: boolean;
    deliverables: boolean;
    approvals: boolean;
    auditEvents: boolean;
  };
  sectionHealth: EvidenceSectionHealth;
  degradedSections: EvidenceDegradedSection[];
}

interface ScopeContext {
  scope: EvidenceScopeSummary;
  userId: number | null;
  username: string | null;
  userIdentifiers: string[];
  employeeIds: string[];
  projectMemberUserIds: number[];
}

function asIso(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
    return value;
  }
  return new Date(0).toISOString();
}

function asNullableIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  return null;
}

function asInt(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function asBigInt(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return BigInt(value);
  }
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  return 0n;
}

function microUsdToUsd(microUsd: bigint): number {
  return Number(microUsd) / 1_000_000;
}

function sanitizeErrorReason(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return redactEvidenceText(msg, 240) ?? "query_failed";
}

function parseRows<T>(raw: unknown): T[] {
  return Array.isArray(raw) ? (raw as T[]) : [];
}

/**
 * 容错只读聚合器：按 `scopeType + scopeId + [periodStart, periodEnd]` 采集全部五类合规证据。
 *
 * 任一底层子表查询失败时，仅将该维度标记为 `degraded` 并留痕原因，绝不中断整体打包流程。
 */
export async function collectEvidenceBundleData(
  dataSource: DataSource,
  input: CollectEvidenceInput,
  logger?: Logger,
): Promise<CollectedEvidenceData> {
  const sectionHealth: EvidenceSectionHealth = {
    scopeMetadata: "ok",
    sessions: "ok",
    deliverables: "ok",
    approvals: "ok",
    auditEvents: "ok",
    costSummary: "ok",
  };
  const degradedSections: EvidenceDegradedSection[] = [];

  const markDegraded = (
    section: keyof EvidenceSectionHealth,
    subLabel: string,
    err: unknown,
  ): void => {
    const reason = sanitizeErrorReason(err);
    sectionHealth[section] = "degraded";
    degradedSections.push({ section: subLabel, reason });
    logger?.warn(
      `[evidence-packs] section=${subLabel} degraded (fail-open): ${reason}`,
    );
  };

  // 1. 解析归档主体上下文（员工 / 项目 / 用户）
  const ctx = await collectScopeContext(dataSource, input, markDegraded);

  // 2. 采集会话摘要（agent_sessions）
  const {
    items: sessions,
    truncated: sessionsTruncated,
    sessionIds,
  } = await collectSessions(dataSource, input, ctx, markDegraded);

  // 3. 采集交付物清单（agent_turn_deliverables）
  const { items: deliverables, truncated: deliverablesTruncated } =
    await collectDeliverables(dataSource, input, ctx, sessionIds, markDegraded);

  // 4. 采集审批与裁决记录（agent_approvals + employee_grant_request + employee_decision）
  const { items: approvals, truncated: approvalsTruncated } =
    await collectApprovals(dataSource, input, ctx, sessionIds, markDegraded);

  // 5. 采集审计事件（audit_logs）
  const { items: auditEvents, truncated: auditTruncated } =
    await collectAuditEvents(dataSource, input, ctx, sessionIds, markDegraded);

  // 6. 采集成本与用量汇总（agent_steps + 可选 llm_gateway_call_logs，降级回落 sessions 汇总）
  const costSummary = await collectCostSummary(
    dataSource,
    input,
    ctx,
    sessions,
    sessionIds,
    markDegraded,
  );

  return {
    scope: ctx.scope,
    sessions,
    deliverables,
    approvals,
    auditEvents,
    costSummary,
    truncated: {
      sessions: sessionsTruncated,
      deliverables: deliverablesTruncated,
      approvals: approvalsTruncated,
      auditEvents: auditTruncated,
    },
    sectionHealth,
    degradedSections,
  };
}

async function collectScopeContext(
  dataSource: DataSource,
  input: CollectEvidenceInput,
  markDegraded: (
    section: keyof EvidenceSectionHealth,
    subLabel: string,
    err: unknown,
  ) => void,
): Promise<ScopeContext> {
  const baseScope: EvidenceScopeSummary = {
    type: input.scopeType,
    id: input.scopeId,
    resolvedLabel: null,
    metadata: null,
  };
  const ctx: ScopeContext = {
    scope: baseScope,
    userId: null,
    username: null,
    userIdentifiers: [],
    employeeIds: [],
    projectMemberUserIds: [],
  };

  if (input.scopeType === "employee") {
    if (isUuidShape(input.scopeId)) {
      ctx.employeeIds = [input.scopeId];
      try {
        const rows = parseRows<{
          id: string;
          name: string;
          title: string | null;
          grade: string;
          status: string;
          project_id: string | null;
          created_at: Date;
        }>(
          await dataSource.query(
            `SELECT id, name, title, grade, status, project_id, created_at
               FROM "employee"
              WHERE id = $1::uuid
              LIMIT 1`,
            [input.scopeId],
          ),
        );
        if (rows[0]) {
          const row = rows[0];
          ctx.scope.resolvedLabel = redactEvidenceText(row.name, 128);
          ctx.scope.metadata = {
            title: redactEvidenceText(row.title, 128),
            grade: row.grade,
            status: row.status,
            projectId: row.project_id,
            createdAt: asIso(row.created_at),
          };
        }
      } catch (err) {
        markDegraded("scopeMetadata", "scopeMetadata.employee", err);
      }
    }
    return ctx;
  }

  if (input.scopeType === "project") {
    if (isUuidShape(input.scopeId)) {
      try {
        const rows = parseRows<{
          id: string;
          name: string;
          description: string | null;
          createdAt: Date;
        }>(
          await dataSource.query(
            `SELECT "id", "name", "description", "createdAt"
               FROM "projects"
              WHERE "id" = $1::uuid
              LIMIT 1`,
            [input.scopeId],
          ),
        );
        if (rows[0]) {
          const row = rows[0];
          ctx.scope.resolvedLabel = redactEvidenceText(row.name, 128);
          ctx.scope.metadata = {
            description: redactEvidenceText(row.description, 300),
            createdAt: asIso(row.createdAt),
          };
        }
      } catch (err) {
        markDegraded("scopeMetadata", "scopeMetadata.project", err);
      }

      try {
        const empRows = parseRows<{ id: string }>(
          await dataSource.query(
            `SELECT id FROM "employee" WHERE project_id = $1::uuid LIMIT 500`,
            [input.scopeId],
          ),
        );
        ctx.employeeIds = empRows.map((r) => r.id).filter(Boolean);
      } catch (err) {
        markDegraded("scopeMetadata", "scopeMetadata.project_employees", err);
      }

      try {
        const memberRows = parseRows<{ userId: number }>(
          await dataSource.query(
            `SELECT "userId" FROM "project_members" WHERE "projectId" = $1::uuid LIMIT 500`,
            [input.scopeId],
          ),
        );
        ctx.projectMemberUserIds = memberRows
          .map((r) => asInt(r.userId))
          .filter((id) => id > 0);
      } catch (err) {
        markDegraded("scopeMetadata", "scopeMetadata.project_members", err);
      }
    }
    return ctx;
  }

  // scopeType === "user"
  const trimmed = input.scopeId.trim();
  const isNumericId = /^\d+$/.test(trimmed);
  try {
    let rows: Array<{
      id: number;
      username: string;
      email: string | null;
      role: string;
      isActive: boolean;
      department: string | null;
      createdAt: Date;
    }> = [];
    if (isNumericId) {
      const numericId = Number(trimmed);
      if (Number.isSafeInteger(numericId) && numericId > 0) {
        rows = parseRows(
          await dataSource.query(
            `SELECT "id", "username", "email", "role", "isActive", "department", "createdAt"
               FROM "users"
              WHERE "id" = $1
              LIMIT 1`,
            [numericId],
          ),
        );
      }
    } else if (!isUuidShape(trimmed)) {
      rows = parseRows(
        await dataSource.query(
          `SELECT "id", "username", "email", "role", "isActive", "department", "createdAt"
             FROM "users"
            WHERE "username" = $1
            LIMIT 1`,
          [trimmed],
        ),
      );
    }

    if (rows[0]) {
      const u = rows[0];
      ctx.userId = asInt(u.id);
      ctx.username = u.username;
      ctx.scope.resolvedLabel = redactEvidenceText(u.username, 128);
      ctx.scope.metadata = {
        userId: ctx.userId,
        emailMasked: maskEmail(u.email),
        role: u.role,
        isActive: Boolean(u.isActive),
        department: redactEvidenceText(u.department, 128),
        createdAt: asIso(u.createdAt),
      };
    } else if (isNumericId) {
      const numericId = Number(trimmed);
      if (Number.isSafeInteger(numericId) && numericId > 0) {
        ctx.userId = numericId;
      }
    }
  } catch (err) {
    markDegraded("scopeMetadata", "scopeMetadata.user", err);
  }

  const ids = new Set<string>([trimmed, `user:${trimmed}`]);
  if (ctx.userId !== null) {
    ids.add(String(ctx.userId));
    ids.add(`user:${ctx.userId}`);
  }
  if (ctx.username) {
    ids.add(ctx.username);
    ids.add(`user:${ctx.username}`);
  }
  ctx.userIdentifiers = [...ids];
  return ctx;
}

interface SessionRawRow {
  id: string;
  kind: string;
  status: string;
  title: string | null;
  createdBy: string | null;
  triggerSource: string;
  summary: string | null;
  errorMessage: string | null;
  totalSteps: number | string | null;
  totalTokensIn: number | string | null;
  totalTokensOut: number | string | null;
  totalToolCalls: number | string | null;
  startedAt: Date | string | null;
  finishedAt: Date | string | null;
  createdAt: Date | string;
}

function mapSessionRow(row: SessionRawRow): EvidenceSessionEntry {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    title: redactEvidenceText(row.title, 255),
    createdBy: redactEvidenceText(row.createdBy, 128),
    triggerSource: redactEvidenceText(row.triggerSource, 128) ?? "",
    summary: redactEvidenceText(row.summary, 600),
    errorMessage: redactEvidenceText(row.errorMessage, 400),
    totalSteps: asInt(row.totalSteps),
    totalTokensIn: asInt(row.totalTokensIn),
    totalTokensOut: asInt(row.totalTokensOut),
    totalToolCalls: asInt(row.totalToolCalls),
    startedAt: asNullableIso(row.startedAt),
    finishedAt: asNullableIso(row.finishedAt),
    createdAt: asIso(row.createdAt),
  };
}

async function collectSessions(
  dataSource: DataSource,
  input: CollectEvidenceInput,
  ctx: ScopeContext,
  markDegraded: (
    section: keyof EvidenceSectionHealth,
    subLabel: string,
    err: unknown,
  ) => void,
): Promise<{
  items: EvidenceSessionEntry[];
  truncated: boolean;
  sessionIds: string[];
}> {
  const limit = EVIDENCE_SECTION_ROW_CAP + 1;
  let rawRows: SessionRawRow[] = [];

  try {
    if (input.scopeType === "employee") {
      if (isUuidShape(input.scopeId)) {
        try {
          rawRows = parseRows<SessionRawRow>(
            await dataSource.query(
              `SELECT DISTINCT s."id", s."kind", s."status", s."title",
                      s."createdBy", s."triggerSource", s."summary", s."errorMessage",
                      s."totalSteps", s."totalTokensIn", s."totalTokensOut", s."totalToolCalls",
                      s."startedAt", s."finishedAt", s."createdAt"
                 FROM "agent_sessions" s
                 LEFT JOIN "agent_thread" t ON t."session_id" = s."id"
                WHERE s."createdAt" >= $1 AND s."createdAt" <= $2
                  AND (
                    t."employee_id" = $3::uuid
                    OR s."contextJson"->>'employeeId' = $4
                    OR s."contextJson"->'extra'->>'employeeId' = $4
                  )
                ORDER BY s."createdAt" DESC, s."id" DESC
                LIMIT $5`,
              [
                input.periodStart,
                input.periodEnd,
                input.scopeId,
                input.scopeId,
                limit,
              ],
            ),
          );
        } catch {
          // 若 agent_thread 表不可用，自动降级为仅查 agent_sessions.contextJson
          rawRows = parseRows<SessionRawRow>(
            await dataSource.query(
              `SELECT s."id", s."kind", s."status", s."title",
                      s."createdBy", s."triggerSource", s."summary", s."errorMessage",
                      s."totalSteps", s."totalTokensIn", s."totalTokensOut", s."totalToolCalls",
                      s."startedAt", s."finishedAt", s."createdAt"
                 FROM "agent_sessions" s
                WHERE s."createdAt" >= $1 AND s."createdAt" <= $2
                  AND (
                    s."contextJson"->>'employeeId' = $3
                    OR s."contextJson"->'extra'->>'employeeId' = $3
                  )
                ORDER BY s."createdAt" DESC, s."id" DESC
                LIMIT $4`,
              [input.periodStart, input.periodEnd, input.scopeId, limit],
            ),
          );
        }
      }
    } else if (input.scopeType === "project") {
      const hasEmpIds = ctx.employeeIds.length > 0;
      if (hasEmpIds) {
        try {
          rawRows = parseRows<SessionRawRow>(
            await dataSource.query(
              `SELECT DISTINCT s."id", s."kind", s."status", s."title",
                      s."createdBy", s."triggerSource", s."summary", s."errorMessage",
                      s."totalSteps", s."totalTokensIn", s."totalTokensOut", s."totalToolCalls",
                      s."startedAt", s."finishedAt", s."createdAt"
                 FROM "agent_sessions" s
                 LEFT JOIN "agent_thread" t ON t."session_id" = s."id"
                WHERE s."createdAt" >= $1 AND s."createdAt" <= $2
                  AND (
                    s."scopeJson"->>'projectId' = $3
                    OR s."contextJson"->>'projectId' = $3
                    OR (jsonb_typeof(s."scopeJson"->'projectIds') = 'array' AND (s."scopeJson"->'projectIds') ? $3)
                    OR t."employee_id" = ANY($4::uuid[])
                    OR s."contextJson"->>'employeeId' = ANY($5::text[])
                  )
                ORDER BY s."createdAt" DESC, s."id" DESC
                LIMIT $6`,
              [
                input.periodStart,
                input.periodEnd,
                input.scopeId,
                ctx.employeeIds,
                ctx.employeeIds,
                limit,
              ],
            ),
          );
        } catch {
          rawRows = parseRows<SessionRawRow>(
            await dataSource.query(
              `SELECT s."id", s."kind", s."status", s."title",
                      s."createdBy", s."triggerSource", s."summary", s."errorMessage",
                      s."totalSteps", s."totalTokensIn", s."totalTokensOut", s."totalToolCalls",
                      s."startedAt", s."finishedAt", s."createdAt"
                 FROM "agent_sessions" s
                WHERE s."createdAt" >= $1 AND s."createdAt" <= $2
                  AND (
                    s."scopeJson"->>'projectId' = $3
                    OR s."contextJson"->>'projectId' = $3
                    OR (jsonb_typeof(s."scopeJson"->'projectIds') = 'array' AND (s."scopeJson"->'projectIds') ? $3)
                  )
                ORDER BY s."createdAt" DESC, s."id" DESC
                LIMIT $4`,
              [input.periodStart, input.periodEnd, input.scopeId, limit],
            ),
          );
        }
      } else {
        rawRows = parseRows<SessionRawRow>(
          await dataSource.query(
            `SELECT s."id", s."kind", s."status", s."title",
                    s."createdBy", s."triggerSource", s."summary", s."errorMessage",
                    s."totalSteps", s."totalTokensIn", s."totalTokensOut", s."totalToolCalls",
                    s."startedAt", s."finishedAt", s."createdAt"
               FROM "agent_sessions" s
              WHERE s."createdAt" >= $1 AND s."createdAt" <= $2
                AND (
                  s."scopeJson"->>'projectId' = $3
                  OR s."contextJson"->>'projectId' = $3
                  OR (jsonb_typeof(s."scopeJson"->'projectIds') = 'array' AND (s."scopeJson"->'projectIds') ? $3)
                )
              ORDER BY s."createdAt" DESC, s."id" DESC
              LIMIT $4`,
            [input.periodStart, input.periodEnd, input.scopeId, limit],
          ),
        );
      }
    } else {
      // scopeType === "user"
      if (ctx.userId !== null) {
        try {
          rawRows = parseRows<SessionRawRow>(
            await dataSource.query(
              `SELECT DISTINCT s."id", s."kind", s."status", s."title",
                      s."createdBy", s."triggerSource", s."summary", s."errorMessage",
                      s."totalSteps", s."totalTokensIn", s."totalTokensOut", s."totalToolCalls",
                      s."startedAt", s."finishedAt", s."createdAt"
                 FROM "agent_sessions" s
                 LEFT JOIN "agent_thread" t ON t."session_id" = s."id"
                WHERE s."createdAt" >= $1 AND s."createdAt" <= $2
                  AND (
                    s."createdBy" = ANY($3::text[])
                    OR s."assignedToUserId" = $4
                    OR t."user_id" = $4
                  )
                ORDER BY s."createdAt" DESC, s."id" DESC
                LIMIT $5`,
              [
                input.periodStart,
                input.periodEnd,
                ctx.userIdentifiers,
                ctx.userId,
                limit,
              ],
            ),
          );
        } catch {
          rawRows = parseRows<SessionRawRow>(
            await dataSource.query(
              `SELECT s."id", s."kind", s."status", s."title",
                      s."createdBy", s."triggerSource", s."summary", s."errorMessage",
                      s."totalSteps", s."totalTokensIn", s."totalTokensOut", s."totalToolCalls",
                      s."startedAt", s."finishedAt", s."createdAt"
                 FROM "agent_sessions" s
                WHERE s."createdAt" >= $1 AND s."createdAt" <= $2
                  AND (
                    s."createdBy" = ANY($3::text[])
                    OR s."assignedToUserId" = $4
                  )
                ORDER BY s."createdAt" DESC, s."id" DESC
                LIMIT $5`,
              [
                input.periodStart,
                input.periodEnd,
                ctx.userIdentifiers,
                ctx.userId,
                limit,
              ],
            ),
          );
        }
      } else {
        rawRows = parseRows<SessionRawRow>(
          await dataSource.query(
            `SELECT s."id", s."kind", s."status", s."title",
                    s."createdBy", s."triggerSource", s."summary", s."errorMessage",
                    s."totalSteps", s."totalTokensIn", s."totalTokensOut", s."totalToolCalls",
                    s."startedAt", s."finishedAt", s."createdAt"
               FROM "agent_sessions" s
              WHERE s."createdAt" >= $1 AND s."createdAt" <= $2
                AND s."createdBy" = ANY($3::text[])
              ORDER BY s."createdAt" DESC, s."id" DESC
              LIMIT $4`,
            [input.periodStart, input.periodEnd, ctx.userIdentifiers, limit],
          ),
        );
      }
    }
  } catch (err) {
    markDegraded("sessions", "sessions.agent_sessions", err);
    return { items: [], truncated: false, sessionIds: [] };
  }

  const truncated = rawRows.length > EVIDENCE_SECTION_ROW_CAP;
  const bounded = truncated
    ? rawRows.slice(0, EVIDENCE_SECTION_ROW_CAP)
    : rawRows;
  const items = bounded.map(mapSessionRow);
  const sessionIds = items.map((s) => s.id).filter(isUuidShape);
  return { items, truncated, sessionIds };
}

interface DeliverableRawRow {
  id: string;
  sessionId: string;
  employeeId: string | null;
  turnSeq: number | string;
  path: string;
  display: string | null;
  source: string;
  added: number | string | null;
  deleted: number | string | null;
  binary: boolean | null;
  beforeHash: string | null;
  afterHash: string | null;
  createdAt: Date | string;
}

async function collectDeliverables(
  dataSource: DataSource,
  input: CollectEvidenceInput,
  ctx: ScopeContext,
  sessionIds: string[],
  markDegraded: (
    section: keyof EvidenceSectionHealth,
    subLabel: string,
    err: unknown,
  ) => void,
): Promise<{ items: EvidenceDeliverableEntry[]; truncated: boolean }> {
  const limit = EVIDENCE_SECTION_ROW_CAP + 1;
  const validEmployeeIds = ctx.employeeIds.filter(isUuidShape);
  if (sessionIds.length === 0 && validEmployeeIds.length === 0) {
    return { items: [], truncated: false };
  }

  try {
    const predicates: string[] = [];
    const params: unknown[] = [input.periodStart, input.periodEnd];
    if (sessionIds.length > 0) {
      params.push(sessionIds);
      predicates.push(`d."sessionId" = ANY($${params.length}::uuid[])`);
    }
    if (validEmployeeIds.length > 0) {
      params.push(validEmployeeIds);
      predicates.push(`d."employeeId" = ANY($${params.length}::uuid[])`);
    }
    params.push(limit);

    const rows = parseRows<DeliverableRawRow>(
      await dataSource.query(
        `SELECT d."id", d."sessionId", d."employeeId", d."turnSeq", d."path",
                d."display", d."source", d."added", d."deleted", d."binary",
                d."beforeHash", d."afterHash", d."createdAt"
           FROM "agent_turn_deliverables" d
          WHERE d."createdAt" >= $1 AND d."createdAt" <= $2
            AND (${predicates.join(" OR ")})
          ORDER BY d."createdAt" DESC, d."id" DESC
          LIMIT $${params.length}`,
        params,
      ),
    );
    const truncated = rows.length > EVIDENCE_SECTION_ROW_CAP;
    const bounded = truncated ? rows.slice(0, EVIDENCE_SECTION_ROW_CAP) : rows;
    const items: EvidenceDeliverableEntry[] = bounded.map((r) => ({
      id: r.id,
      sessionId: r.sessionId,
      employeeId: r.employeeId ?? null,
      turnSeq: asInt(r.turnSeq),
      path: redactEvidenceText(r.path, 1024) ?? "",
      display: redactEvidenceText(r.display, 512),
      source: r.source,
      added: asInt(r.added),
      deleted: asInt(r.deleted),
      binary: r.binary === true,
      beforeHash: r.beforeHash ?? null,
      afterHash: r.afterHash ?? null,
      createdAt: asIso(r.createdAt),
    }));
    return { items, truncated };
  } catch (err) {
    markDegraded("deliverables", "deliverables.agent_turn_deliverables", err);
    return { items: [], truncated: false };
  }
}

async function collectApprovals(
  dataSource: DataSource,
  input: CollectEvidenceInput,
  ctx: ScopeContext,
  sessionIds: string[],
  markDegraded: (
    section: keyof EvidenceSectionHealth,
    subLabel: string,
    err: unknown,
  ) => void,
): Promise<{ items: EvidenceApprovalEntry[]; truncated: boolean }> {
  const limit = EVIDENCE_SECTION_ROW_CAP + 1;
  const collected: EvidenceApprovalEntry[] = [];
  const validEmployeeIds = ctx.employeeIds.filter(isUuidShape);

  // 4a. agent_approvals（按会话集合，或 user 维度增加 decidedBy）
  const shouldQueryAgentApprovals =
    sessionIds.length > 0 ||
    (input.scopeType === "user" && ctx.userIdentifiers.length > 0);
  if (shouldQueryAgentApprovals) {
    try {
      const predicates: string[] = [];
      const params: unknown[] = [input.periodStart, input.periodEnd];
      if (sessionIds.length > 0) {
        params.push(sessionIds);
        predicates.push(`a."sessionId" = ANY($${params.length}::uuid[])`);
      }
      if (input.scopeType === "user" && ctx.userIdentifiers.length > 0) {
        params.push(ctx.userIdentifiers);
        predicates.push(`a."decidedBy" = ANY($${params.length}::text[])`);
      }
      params.push(limit);

      const rows = parseRows<{
        id: string;
        approvalKey: string;
        sessionId: string;
        toolName: string;
        reason: string | null;
        status: string;
        scope: string | null;
        decidedBy: string | null;
        decidedAt: Date | string | null;
        consumedAt: Date | string | null;
        createdAt: Date | string;
      }>(
        await dataSource.query(
          `SELECT a."id", a."approvalKey", a."sessionId", a."toolName", a."reason",
                  a."status", a."scope", a."decidedBy", a."decidedAt",
                  a."consumedAt", a."createdAt"
             FROM "agent_approvals" a
            WHERE a."createdAt" >= $1 AND a."createdAt" <= $2
              AND (${predicates.join(" OR ")})
            ORDER BY a."createdAt" DESC, a."id" DESC
            LIMIT $${params.length}`,
          params,
        ),
      );
      for (const r of rows) {
        collected.push({
          source: "agent_approval",
          id: r.id,
          referenceKey: r.approvalKey ?? null,
          sessionId: r.sessionId ?? null,
          employeeId: null,
          subject: redactEvidenceText(r.toolName, 128) ?? "tool_call",
          status: r.status,
          scope: r.scope ?? null,
          reason: redactEvidenceText(r.reason, 400),
          decidedBy: redactEvidenceText(r.decidedBy, 128),
          decidedAt: asNullableIso(r.decidedAt),
          consumedAt: asNullableIso(r.consumedAt),
          createdAt: asIso(r.createdAt),
        });
      }
    } catch (err) {
      markDegraded("approvals", "approvals.agent_approvals", err);
    }
  }

  // 4b. employee_grant_request（员工授权审批单）
  const shouldQueryGrantRequests =
    validEmployeeIds.length > 0 ||
    (input.scopeType === "user" && ctx.userId !== null);
  if (shouldQueryGrantRequests) {
    try {
      const predicates: string[] = [];
      const params: unknown[] = [input.periodStart, input.periodEnd];
      if (validEmployeeIds.length > 0) {
        params.push(validEmployeeIds);
        predicates.push(`r."employee_id" = ANY($${params.length}::uuid[])`);
      }
      if (input.scopeType === "user" && ctx.userId !== null) {
        params.push(ctx.userId);
        predicates.push(`r."user_id" = $${params.length}`);
      }
      params.push(limit);

      const rows = parseRows<{
        id: string;
        employee_id: string;
        status: string;
        reason: string | null;
        decision_note: string | null;
        decided_by: string | null;
        decided_at: Date | string | null;
        requested_at: Date | string;
      }>(
        await dataSource.query(
          `SELECT r."id", r."employee_id", r."status", r."reason",
                  r."decision_note", r."decided_by", r."decided_at", r."requested_at"
             FROM "employee_grant_request" r
            WHERE r."requested_at" >= $1 AND r."requested_at" <= $2
              AND (${predicates.join(" OR ")})
            ORDER BY r."requested_at" DESC, r."id" DESC
            LIMIT $${params.length}`,
          params,
        ),
      );
      for (const r of rows) {
        collected.push({
          source: "employee_grant_request",
          id: r.id,
          referenceKey: null,
          sessionId: null,
          employeeId: r.employee_id,
          subject: "employee_grant_request",
          status: r.status,
          scope: null,
          reason: redactEvidenceText(r.decision_note || r.reason, 400),
          decidedBy: redactEvidenceText(r.decided_by, 128),
          decidedAt: asNullableIso(r.decided_at),
          consumedAt: null,
          createdAt: asIso(r.requested_at),
        });
      }
    } catch (err) {
      markDegraded("approvals", "approvals.employee_grant_request", err);
    }
  }

  // 4c. employee_decision（员工治理裁决记录）
  if (validEmployeeIds.length > 0) {
    try {
      const rows = parseRows<{
        id: string;
        employee_id: string;
        kind: string;
        subject_type: string;
        subject_id: string;
        question: string;
        chosen: string | null;
        rationale: string | null;
        status: string;
        decided_by: string | null;
        decided_at: Date | string | null;
        created_at: Date | string;
      }>(
        await dataSource.query(
          `SELECT d."id", d."employee_id", d."kind", d."subject_type", d."subject_id",
                  d."question", d."chosen", d."rationale", d."status",
                  d."decided_by", d."decided_at", d."created_at"
             FROM "employee_decision" d
            WHERE d."created_at" >= $1 AND d."created_at" <= $2
              AND d."employee_id" = ANY($3::uuid[])
            ORDER BY d."created_at" DESC, d."id" DESC
            LIMIT $4`,
          [input.periodStart, input.periodEnd, validEmployeeIds, limit],
        ),
      );
      for (const r of rows) {
        collected.push({
          source: "employee_decision",
          id: r.id,
          referenceKey: `${r.subject_type}:${r.subject_id}`,
          sessionId: null,
          employeeId: r.employee_id,
          subject: redactEvidenceText(r.chosen || r.kind, 128) ?? r.kind,
          status: r.status,
          scope: r.kind,
          reason: redactEvidenceText(r.rationale || r.question, 400),
          decidedBy: redactEvidenceText(r.decided_by, 64),
          decidedAt: asNullableIso(r.decided_at),
          consumedAt: null,
          createdAt: asIso(r.created_at),
        });
      }
    } catch (err) {
      markDegraded("approvals", "approvals.employee_decision", err);
    }
  }

  collected.sort((a, b) =>
    a.createdAt === b.createdAt
      ? a.id.localeCompare(b.id)
      : b.createdAt.localeCompare(a.createdAt),
  );
  const truncated = collected.length > EVIDENCE_SECTION_ROW_CAP;
  const items = truncated
    ? collected.slice(0, EVIDENCE_SECTION_ROW_CAP)
    : collected;
  return { items, truncated };
}

interface AuditRawRow {
  id: number | string;
  userId: number | string | null;
  username: string | null;
  action: string;
  resource: string | null;
  resourceId: string | null;
  detail: Record<string, unknown> | null;
  ip: string | null;
  result: string;
  rowHash: string | null;
  createdAt: Date | string;
}

async function collectAuditEvents(
  dataSource: DataSource,
  input: CollectEvidenceInput,
  ctx: ScopeContext,
  sessionIds: string[],
  markDegraded: (
    section: keyof EvidenceSectionHealth,
    subLabel: string,
    err: unknown,
  ) => void,
): Promise<{ items: EvidenceAuditEventEntry[]; truncated: boolean }> {
  const limit = EVIDENCE_SECTION_ROW_CAP + 1;
  try {
    const predicates: string[] = [];
    const params: unknown[] = [input.periodStart, input.periodEnd];

    if (input.scopeType === "employee") {
      params.push(input.scopeId);
      const pScope = `$${params.length}`;
      predicates.push(`a."resourceId" = ${pScope}`);
      predicates.push(`a."detail"->>'employeeId' = ${pScope}`);
      if (sessionIds.length > 0) {
        params.push(sessionIds);
        predicates.push(`a."resourceId" = ANY($${params.length}::text[])`);
      }
    } else if (input.scopeType === "project") {
      params.push(input.scopeId);
      const pScope = `$${params.length}`;
      predicates.push(`a."resourceId" = ${pScope}`);
      predicates.push(`a."detail"->>'projectId' = ${pScope}`);
      if (sessionIds.length > 0) {
        params.push(sessionIds);
        predicates.push(`a."resourceId" = ANY($${params.length}::text[])`);
      }
      if (ctx.employeeIds.length > 0) {
        params.push(ctx.employeeIds);
        predicates.push(`a."resourceId" = ANY($${params.length}::text[])`);
      }
    } else {
      // user scope
      if (ctx.userId !== null) {
        params.push(ctx.userId);
        predicates.push(`a."userId" = $${params.length}`);
      }
      if (ctx.username) {
        params.push(ctx.username);
        predicates.push(`a."username" = $${params.length}`);
      }
      params.push(input.scopeId);
      predicates.push(`a."resourceId" = $${params.length}`);
      if (sessionIds.length > 0) {
        params.push(sessionIds);
        predicates.push(`a."resourceId" = ANY($${params.length}::text[])`);
      }
    }

    params.push(limit);

    const rows = parseRows<AuditRawRow>(
      await dataSource.query(
        `SELECT a."id", a."userId", a."username", a."action", a."resource",
                a."resourceId", a."detail", a."ip", a."result", a."rowHash",
                a."createdAt"
           FROM "audit_logs" a
          WHERE a."createdAt" >= $1 AND a."createdAt" <= $2
            AND (${predicates.join(" OR ")})
          ORDER BY a."createdAt" DESC, a."id" DESC
          LIMIT $${params.length}`,
        params,
      ),
    );

    const truncated = rows.length > EVIDENCE_SECTION_ROW_CAP;
    const bounded = truncated ? rows.slice(0, EVIDENCE_SECTION_ROW_CAP) : rows;
    const items: EvidenceAuditEventEntry[] = bounded.map((r) => {
      const sanitizedDetail =
        r.detail && typeof r.detail === "object"
          ? (redactEvidenceValue(r.detail) as Record<string, unknown>)
          : null;
      return {
        id: asInt(r.id),
        userId:
          r.userId === null || r.userId === undefined ? null : asInt(r.userId),
        username: redactEvidenceText(r.username, 128),
        action: redactEvidenceText(r.action, 128) ?? "",
        resource: redactEvidenceText(r.resource, 64),
        resourceId: redactEvidenceText(r.resourceId, 128),
        result: redactEvidenceText(r.result, 32) ?? "unknown",
        ipMasked: maskIpAddress(r.ip),
        hasHashChain: typeof r.rowHash === "string" && r.rowHash.length > 0,
        rowHash: r.rowHash ?? null,
        detail: sanitizedDetail,
        createdAt: asIso(r.createdAt),
      };
    });
    return { items, truncated };
  } catch (err) {
    markDegraded("auditEvents", "auditEvents.audit_logs", err);
    return { items: [], truncated: false };
  }
}

async function collectCostSummary(
  dataSource: DataSource,
  input: CollectEvidenceInput,
  ctx: ScopeContext,
  sessions: EvidenceSessionEntry[],
  sessionIds: string[],
  markDegraded: (
    section: keyof EvidenceSectionHealth,
    subLabel: string,
    err: unknown,
  ) => void,
): Promise<EvidenceCostSummary> {
  let totalSteps = 0;
  let pricedSteps = 0;
  let unpricedSteps = 0;
  let totalTokensIn = 0;
  let totalTokensOut = 0;
  let totalCostMicroUsd = 0n;
  const byModel: EvidenceModelCostBreakdown[] = [];
  let stepsQueryOk = true;

  if (sessionIds.length > 0) {
    try {
      const rows = parseRows<{
        provider: string | null;
        model: string | null;
        steps: number | string;
        pricedSteps: number | string;
        tokensIn: number | string | null;
        tokensOut: number | string | null;
        costMicroUsd: string | number | bigint | null;
      }>(
        await dataSource.query(
          `SELECT COALESCE(st."provider", 'unknown') AS "provider",
                  COALESCE(st."model", 'unknown') AS "model",
                  COUNT(*)::int AS "steps",
                  COUNT(st."costMicroUsd")::int AS "pricedSteps",
                  COALESCE(SUM(st."tokensIn"), 0)::bigint AS "tokensIn",
                  COALESCE(SUM(st."tokensOut"), 0)::bigint AS "tokensOut",
                  COALESCE(SUM(st."costMicroUsd"), 0)::bigint AS "costMicroUsd"
             FROM "agent_steps" st
            WHERE st."sessionId" = ANY($1::uuid[])
              AND st."createdAt" >= $2 AND st."createdAt" <= $3
            GROUP BY COALESCE(st."provider", 'unknown'), COALESCE(st."model", 'unknown')
            ORDER BY COALESCE(SUM(st."costMicroUsd"), 0) DESC, "provider" ASC, "model" ASC
            LIMIT 100`,
          [sessionIds, input.periodStart, input.periodEnd],
        ),
      );

      for (const r of rows) {
        const steps = asInt(r.steps);
        const priced = asInt(r.pricedSteps);
        const tIn = asInt(r.tokensIn);
        const tOut = asInt(r.tokensOut);
        const cost = asBigInt(r.costMicroUsd);

        totalSteps += steps;
        pricedSteps += priced;
        unpricedSteps += Math.max(0, steps - priced);
        totalTokensIn += tIn;
        totalTokensOut += tOut;
        totalCostMicroUsd += cost;

        byModel.push({
          provider: redactEvidenceText(r.provider, 64) ?? "unknown",
          model: redactEvidenceText(r.model, 128) ?? "unknown",
          steps,
          tokensIn: tIn,
          tokensOut: tOut,
          costMicroUsd: cost.toString(),
          costUsd: microUsdToUsd(cost),
        });
      }
    } catch (err) {
      stepsQueryOk = false;
      markDegraded("costSummary", "costSummary.agent_steps", err);
    }
  }

  // 若 agent_steps 不可用或无行，但有会话统计，则回落到 agent_sessions 的累计 token 计数（不编造美元成本）
  let note: string | null = null;
  if (!stepsQueryOk && sessions.length > 0) {
    totalSteps = sessions.reduce((acc, s) => acc + s.totalSteps, 0);
    unpricedSteps = totalSteps;
    totalTokensIn = sessions.reduce((acc, s) => acc + s.totalTokensIn, 0);
    totalTokensOut = sessions.reduce((acc, s) => acc + s.totalTokensOut, 0);
    note =
      "agent_steps query degraded; token counts fell back to agent_sessions totals (USD cost unpriced).";
  } else if (unpricedSteps > 0) {
    note = `${unpricedSteps} step(s) had no recorded unit price; USD cost represents a lower bound.`;
  }

  // 可选：对 user / project 范围补充统计 LLM 网关调用量（容错降级）
  let gatewayCalls = 0;
  let gatewayTokensIn = 0;
  let gatewayTokensOut = 0;
  const gatewayUserIds =
    input.scopeType === "user" && ctx.userId !== null
      ? [ctx.userId]
      : input.scopeType === "project"
        ? ctx.projectMemberUserIds
        : [];
  if (gatewayUserIds.length > 0) {
    try {
      const gwRows = parseRows<{
        calls: number | string;
        promptTokens: number | string | null;
        completionTokens: number | string | null;
      }>(
        await dataSource.query(
          `SELECT COUNT(*)::int AS "calls",
                  COALESCE(SUM(l."promptTokens"), 0)::bigint AS "promptTokens",
                  COALESCE(SUM(l."completionTokens"), 0)::bigint AS "completionTokens"
             FROM "llm_gateway_call_logs" l
             INNER JOIN "api_keys" k ON k."id" = l."apiKeyId"
            WHERE k."userId" = ANY($1::int[])
              AND l."createdAt" >= $2 AND l."createdAt" <= $3`,
          [gatewayUserIds, input.periodStart, input.periodEnd],
        ),
      );
      if (gwRows[0]) {
        gatewayCalls = asInt(gwRows[0].calls);
        gatewayTokensIn = asInt(gwRows[0].promptTokens);
        gatewayTokensOut = asInt(gwRows[0].completionTokens);
      }
    } catch (err) {
      markDegraded("costSummary", "costSummary.llm_gateway_call_logs", err);
    }
  }

  return {
    currency: "USD",
    totalSteps,
    pricedSteps,
    unpricedSteps,
    totalTokensIn,
    totalTokensOut,
    stepCostMicroUsd: totalCostMicroUsd.toString(),
    stepCostUsd: microUsdToUsd(totalCostMicroUsd),
    gatewayCalls,
    gatewayTokensIn,
    gatewayTokensOut,
    byModel,
    note,
  };
}
