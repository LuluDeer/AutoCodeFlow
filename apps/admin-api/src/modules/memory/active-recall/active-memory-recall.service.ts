import { Injectable, Logger, Optional } from "@nestjs/common";
import { DataSource } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import {
  resolveViewerUserId,
  viewerOwnerTokens,
} from "../../agent/runtime/agent-session-ownership";
import {
  normalizeKbDocSensitivity,
  type KbDocSensitivity,
} from "../../knowledge-base/entities/kb-doc.entity";
import { UserRole } from "../../users/entities/user.entity";
import {
  ACTIVE_RECALL_DEFAULT_MAX_CITATIONS,
  ACTIVE_RECALL_MAX_CITATIONS,
  CONFIDENTIAL_DOC_REDACTION_NOTICE,
  SENSITIVE_MEMORY_REDACTION_NOTICE,
  type ActiveRecallCitation,
  type ActiveRecallPreviewResult,
  type ActiveRecallSource,
} from "./active-memory-recall.types";
import {
  clampCapsuleTokenCap,
  detectRecallIntent,
  extractRecallSearchTerms,
  renderActiveMemoryCapsule,
} from "./detect-recall-intent.util";
import type { ActiveMemoryRecallPreviewRequestDto } from "./dto/active-memory-recall.dto";

const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MEMORY_QUERY_LIMIT = 12;
const SESSIONS_QUERY_LIMIT = 10;
const KB_DOCS_QUERY_LIMIT = 10;
const GRANT_SCOPE_LIMIT = 200;
const PROJECT_SCOPE_LIMIT = 200;
const MAX_SNIPPET_CHARS = 240;

interface RawMemoryRow {
  id?: unknown;
  employeeId?: unknown;
  scope?: unknown;
  kind?: unknown;
  content?: unknown;
  sensitivity?: unknown;
  tags?: unknown;
  importance?: unknown;
  updatedAt?: unknown;
  createdAt?: unknown;
}

interface RawSessionRow {
  id?: unknown;
  kind?: unknown;
  status?: unknown;
  title?: unknown;
  summary?: unknown;
  updatedAt?: unknown;
  createdAt?: unknown;
}

interface RawKbDocRow {
  id?: unknown;
  title?: unknown;
  content?: unknown;
  sensitivity?: unknown;
  updatedAt?: unknown;
}

interface SourceQueryResult {
  citations: ActiveRecallCitation[];
  degraded: boolean;
}

export interface ActiveRecallTurnInput {
  viewer: AuthUser;
  userMessage: string;
  flatOverlapScore?: number;
  turnKind?: string;
  employeeId?: string;
  overlapThreshold?: number;
  maxCapsuleTokens?: number;
  maxCitations?: number;
}

function escapeLikePattern(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

function toIsoTimestamp(raw: unknown): string | null {
  if (!raw) return null;
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? null : raw.toISOString();
  }
  const parsed = new Date(String(raw));
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function clampMaxCitations(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return ACTIVE_RECALL_DEFAULT_MAX_CITATIONS;
  }
  return Math.min(ACTIVE_RECALL_MAX_CITATIONS, Math.max(1, Math.floor(raw)));
}

function normalizeWhitespace(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function extractFocusedSnippet(
  rawContent: string,
  terms: readonly string[],
  maxChars = MAX_SNIPPET_CHARS,
): string {
  const clean = normalizeWhitespace(rawContent);
  if (clean.length <= maxChars) return clean;

  const lower = clean.toLowerCase();
  let firstMatchIdx = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term.toLowerCase());
    if (idx !== -1 && (firstMatchIdx === -1 || idx < firstMatchIdx)) {
      firstMatchIdx = idx;
    }
  }

  if (firstMatchIdx <= 0) {
    return `${clean.slice(0, maxChars - 1)}…`;
  }

  const windowStart = Math.max(0, firstMatchIdx - Math.floor(maxChars * 0.3));
  const slice = clean.slice(windowStart, windowStart + maxChars - 1);
  const prefix = windowStart > 0 ? "…" : "";
  const suffix = windowStart + maxChars - 1 < clean.length ? "…" : "";
  return `${prefix}${slice}${suffix}`;
}

function scoreCandidateText(
  haystack: string,
  terms: readonly string[],
  updatedAtIso: string | null,
  sourceBoost: number,
  nowMs: number,
): number {
  const lower = haystack.toLowerCase();
  let termScore = 0.25;
  if (terms.length > 0) {
    let matched = 0;
    for (const term of terms) {
      if (lower.includes(term.toLowerCase())) {
        matched += 1;
      }
    }
    termScore = matched / terms.length;
  }

  let recencyBoost = 0;
  if (updatedAtIso) {
    const ts = Date.parse(updatedAtIso);
    if (Number.isFinite(ts)) {
      const ageDays = Math.max(0, (nowMs - ts) / 86_400_000);
      recencyBoost = 0.15 / (1 + ageDays / 14);
    }
  }

  const raw = Math.min(
    1,
    Math.max(0, termScore * 0.75 + recencyBoost + sourceBoost),
  );
  return Math.round(raw * 10_000) / 10_000;
}

/**
 * Wave 57 (BE-10, inspired by R6) — Conditional Deep-Recall Active Memory Sidecar.
 *
 * Read-only, zero-migration bounded recall across `memory`, `agent_sessions`, and `kb_docs`:
 *  - Parameterized SQL exclusively (`$1..$N`, escaped `ILIKE` patterns);
 *  - Strict owner / RBAC predicates pushed into SQL `WHERE` (never fetch-then-filter);
 *  - Confidential `kb_docs` and sensitive `memory` content strictly redacted;
 *  - Fail-open per source on missing table (`42P01`) or read error;
 *  - Hard 500-token `<active-memory-capsule>` output cap.
 */
@Injectable()
export class ActiveMemoryRecallService {
  private readonly logger = new Logger(ActiveMemoryRecallService.name);

  constructor(
    @Optional()
    private readonly dataSource: DataSource | null = null,
  ) {}

  /** Dry-run preview endpoint entrypoint (`POST /memory/active-recall/preview`). */
  async preview(
    viewer: AuthUser,
    dto: ActiveMemoryRecallPreviewRequestDto,
  ): Promise<ActiveRecallPreviewResult> {
    return this.recallForTurn({
      viewer,
      userMessage: dto?.userMessage ?? "",
      flatOverlapScore: dto?.flatOverlapScore ?? 0,
      turnKind: dto?.turnKind,
      employeeId: dto?.employeeId,
      overlapThreshold: dto?.overlapThreshold,
      maxCapsuleTokens: dto?.maxCapsuleTokens,
      maxCitations: dto?.maxCitations,
    });
  }

  /** Evaluates recall intent and, only when escalated, executes bounded RBAC-scoped recall. */
  async recallForTurn(
    input: ActiveRecallTurnInput,
  ): Promise<ActiveRecallPreviewResult> {
    const startedAt = Date.now();
    const maxCapsuleTokens = clampCapsuleTokenCap(input.maxCapsuleTokens);
    const maxCitations = clampMaxCitations(input.maxCitations);

    const intent = detectRecallIntent(
      input.userMessage,
      input.flatOverlapScore ?? 0,
      {
        turnKind: input.turnKind,
        overlapThreshold: input.overlapThreshold,
      },
    );

    if (intent.decision === "skip") {
      return {
        decision: "skip",
        reason: intent.reason,
        intentSignals: intent.intentSignals,
        latencyMs: Math.max(0, Date.now() - startedAt),
        capsuleTokens: 0,
        capsuleText: "",
        citations: [],
        overlapThreshold: intent.overlapThreshold,
        flatOverlapScore: intent.flatOverlapScore,
        turnKind: intent.turnKind,
        maxCapsuleTokens,
        degradedSources: [],
      };
    }

    const isAdmin = input.viewer?.role === UserRole.ADMIN;
    const userId = resolveViewerUserId(input.viewer);
    const employeeId =
      typeof input.employeeId === "string" &&
      UUID_SHAPE_RE.test(input.employeeId.trim())
        ? input.employeeId.trim()
        : null;

    // Fail-closed when viewer has no provable identity and is not ADMIN.
    if (!isAdmin && userId === null) {
      return {
        decision: "escalate",
        reason: intent.reason,
        intentSignals: intent.intentSignals,
        latencyMs: Math.max(0, Date.now() - startedAt),
        capsuleTokens: 0,
        capsuleText: "",
        citations: [],
        overlapThreshold: intent.overlapThreshold,
        flatOverlapScore: intent.flatOverlapScore,
        turnKind: intent.turnKind,
        maxCapsuleTokens,
        degradedSources: [],
      };
    }

    if (!this.dataSource) {
      return {
        decision: "escalate",
        reason: intent.reason,
        intentSignals: intent.intentSignals,
        latencyMs: Math.max(0, Date.now() - startedAt),
        capsuleTokens: 0,
        capsuleText: "",
        citations: [],
        overlapThreshold: intent.overlapThreshold,
        flatOverlapScore: intent.flatOverlapScore,
        turnKind: intent.turnKind,
        maxCapsuleTokens,
        degradedSources: ["memory", "agent_sessions", "kb_docs"],
      };
    }

    const terms = extractRecallSearchTerms(input.userMessage, 6);
    const nowMs = Date.now();

    const [memoryRes, sessionsRes, kbRes] = await Promise.all([
      this.recallMemoryRows({ isAdmin, userId, employeeId, terms, nowMs }),
      this.recallSessionRows({
        viewer: input.viewer,
        isAdmin,
        userId,
        terms,
        nowMs,
      }),
      this.recallKbDocRows({ isAdmin, userId, terms, nowMs }),
    ]);

    const degradedSources: ActiveRecallSource[] = [];
    if (memoryRes.degraded) degradedSources.push("memory");
    if (sessionsRes.degraded) degradedSources.push("agent_sessions");
    if (kbRes.degraded) degradedSources.push("kb_docs");

    const merged = [
      ...memoryRes.citations,
      ...sessionsRes.citations,
      ...kbRes.citations,
    ]
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const tsA = a.updatedAt ? Date.parse(a.updatedAt) : 0;
        const tsB = b.updatedAt ? Date.parse(b.updatedAt) : 0;
        if (tsB !== tsA) return tsB - tsA;
        return a.id.localeCompare(b.id);
      })
      .slice(0, maxCitations);

    const rendered = renderActiveMemoryCapsule(merged, maxCapsuleTokens);

    return {
      decision: "escalate",
      reason: intent.reason,
      intentSignals: intent.intentSignals,
      latencyMs: Math.max(0, Date.now() - startedAt),
      capsuleTokens: rendered.capsuleTokens,
      capsuleText: rendered.capsuleText,
      citations: rendered.includedCitations,
      overlapThreshold: intent.overlapThreshold,
      flatOverlapScore: intent.flatOverlapScore,
      turnKind: intent.turnKind,
      maxCapsuleTokens,
      degradedSources,
    };
  }

  // ── Source 1: `memory` ────────────────────────────────────────────────────

  private async loadGrantedEmployeeIdsSafe(userId: number): Promise<string[]> {
    if (!this.dataSource) return [];
    try {
      const rows = (await this.dataSource.query(
        `SELECT DISTINCT "employee_id" AS "employeeId" ` +
          `FROM "employee_grant" ` +
          `WHERE "user_id" = $1 ` +
          `AND "principal_kind" = 'user' ` +
          `AND "status" = 'active' ` +
          `AND ("expiry_at" IS NULL OR "expiry_at" > now()) ` +
          `LIMIT $2`,
        [userId, GRANT_SCOPE_LIMIT],
      )) as Array<{ employeeId?: unknown }>;
      if (!Array.isArray(rows)) return [];
      return rows
        .map((r) => (typeof r?.employeeId === "string" ? r.employeeId : ""))
        .filter((id) => UUID_SHAPE_RE.test(id));
    } catch (err: unknown) {
      this.logger.warn(
        `active-recall employee_grant lookup failed (fail-open to private scope): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }
  }

  private async recallMemoryRows(input: {
    isAdmin: boolean;
    userId: number | null;
    employeeId: string | null;
    terms: readonly string[];
    nowMs: number;
  }): Promise<SourceQueryResult> {
    if (!this.dataSource) return { citations: [], degraded: true };

    const params: unknown[] = [];
    const bind = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };

    const scopeClauses: string[] = [];
    if (input.isAdmin) {
      // Honor D-41 private isolation: even ADMIN only reads own private entries plus team/role entries.
      if (input.userId !== null) {
        scopeClauses.push(
          `(m."scope" = 'private' AND m."owner_user_id" = ${bind(input.userId)})`,
        );
      }
      scopeClauses.push(`m."scope" IN ('team', 'role')`);
    } else {
      if (input.userId === null) {
        return { citations: [], degraded: false };
      }
      scopeClauses.push(
        `(m."scope" = 'private' AND m."owner_user_id" = ${bind(input.userId)})`,
      );
      const grantedEmployeeIds = await this.loadGrantedEmployeeIdsSafe(
        input.userId,
      );
      if (grantedEmployeeIds.length > 0) {
        scopeClauses.push(
          `(m."scope" IN ('team', 'role') AND m."employee_id" = ANY(CAST(${bind(
            grantedEmployeeIds,
          )} AS uuid[])))`,
        );
      }
    }

    const whereParts: string[] = [
      `m."status" = 'active'`,
      `(m."ttl_at" IS NULL OR m."ttl_at" > now())`,
      `(${scopeClauses.join(" OR ")})`,
    ];

    if (input.employeeId) {
      whereParts.push(`m."employee_id" = ${bind(input.employeeId)}`);
    }

    if (input.terms.length > 0) {
      const termClauses = input.terms.map((term) => {
        const p = bind(`%${escapeLikePattern(term)}%`);
        return `(m."content" ILIKE ${p} ESCAPE '\\' OR COALESCE(m."tags", '') ILIKE ${p} ESCAPE '\\')`;
      });
      whereParts.push(`(${termClauses.join(" OR ")})`);
    }

    const limitParam = bind(MEMORY_QUERY_LIMIT);
    const sql =
      `SELECT m."id" AS "id", m."employee_id" AS "employeeId", ` +
      `m."scope" AS "scope", m."kind" AS "kind", m."content" AS "content", ` +
      `m."sensitivity" AS "sensitivity", m."tags" AS "tags", ` +
      `m."importance" AS "importance", m."updated_at" AS "updatedAt", ` +
      `m."created_at" AS "createdAt" ` +
      `FROM "memory" m ` +
      `WHERE ${whereParts.join(" AND ")} ` +
      `ORDER BY m."importance" DESC, m."updated_at" DESC, m."id" DESC ` +
      `LIMIT ${limitParam}`;

    try {
      const rows = (await this.dataSource.query(sql, params)) as RawMemoryRow[];
      const list = Array.isArray(rows) ? rows : [];
      const citations: ActiveRecallCitation[] = [];

      for (const row of list) {
        const id = typeof row?.id === "string" ? row.id : "";
        if (!id) continue;
        const scope = typeof row.scope === "string" ? row.scope : "private";
        const kind = typeof row.kind === "string" ? row.kind : "fact";
        const sensitivity =
          typeof row.sensitivity === "string" ? row.sensitivity : "internal";
        const rawContent = typeof row.content === "string" ? row.content : "";
        const rawTags = typeof row.tags === "string" ? row.tags : "";
        const updatedAt = toIsoTimestamp(row.updatedAt ?? row.createdAt);
        const importanceRaw = Number(row.importance ?? 0.5);
        const importanceBoost = Number.isFinite(importanceRaw)
          ? Math.min(0.1, Math.max(0, importanceRaw * 0.1))
          : 0.05;

        const isSensitive = sensitivity === "sensitive";
        const snippet = isSensitive
          ? SENSITIVE_MEMORY_REDACTION_NOTICE
          : sanitizeSecrets(extractFocusedSnippet(rawContent, input.terms));

        citations.push({
          source: "memory",
          id,
          title: `${scope}/${kind} memory`,
          snippet,
          updatedAt,
          score: scoreCandidateText(
            `${rawContent} ${rawTags}`,
            input.terms,
            updatedAt,
            0.1 + importanceBoost,
            input.nowMs,
          ),
          redacted: isSensitive,
          sensitivity,
        });
      }
      return { citations, degraded: false };
    } catch (err: unknown) {
      this.logger.warn(
        `active-recall memory query failed (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { citations: [], degraded: true };
    }
  }

  // ── Source 2: `agent_sessions` ────────────────────────────────────────────

  private async recallSessionRows(input: {
    viewer: AuthUser;
    isAdmin: boolean;
    userId: number | null;
    terms: readonly string[];
    nowMs: number;
  }): Promise<SourceQueryResult> {
    if (!this.dataSource) return { citations: [], degraded: true };

    const params: unknown[] = [];
    const bind = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };

    let accessSql = "TRUE";
    if (!input.isAdmin) {
      const ownerTokens = viewerOwnerTokens(input.viewer);
      const clauses: string[] = [];
      if (ownerTokens.length > 0) {
        clauses.push(
          `s."createdBy" = ANY(CAST(${bind(ownerTokens)} AS text[]))`,
        );
      }
      if (input.userId !== null) {
        clauses.push(`s."assignedToUserId" = ${bind(input.userId)}`);
      }
      if (clauses.length === 0) {
        return { citations: [], degraded: false };
      }
      accessSql = `(${clauses.join(" OR ")})`;
    }

    const whereParts: string[] = [
      accessSql,
      `(COALESCE(s."title", '') <> '' OR COALESCE(s."summary", '') <> '')`,
    ];

    if (input.terms.length > 0) {
      const termClauses = input.terms.map((term) => {
        const p = bind(`%${escapeLikePattern(term)}%`);
        return `(COALESCE(s."title", '') ILIKE ${p} ESCAPE '\\' OR COALESCE(s."summary", '') ILIKE ${p} ESCAPE '\\')`;
      });
      whereParts.push(`(${termClauses.join(" OR ")})`);
    }

    const limitParam = bind(SESSIONS_QUERY_LIMIT);
    const sql =
      `SELECT s."id" AS "id", s."kind" AS "kind", s."status" AS "status", ` +
      `s."title" AS "title", s."summary" AS "summary", ` +
      `s."updatedAt" AS "updatedAt", s."createdAt" AS "createdAt" ` +
      `FROM "agent_sessions" s ` +
      `WHERE ${whereParts.join(" AND ")} ` +
      `ORDER BY s."updatedAt" DESC, s."id" DESC ` +
      `LIMIT ${limitParam}`;

    try {
      const rows = (await this.dataSource.query(
        sql,
        params,
      )) as RawSessionRow[];
      const list = Array.isArray(rows) ? rows : [];
      const citations: ActiveRecallCitation[] = [];

      for (const row of list) {
        const id = typeof row?.id === "string" ? row.id : "";
        if (!id) continue;
        const kind = typeof row.kind === "string" ? row.kind : "session";
        const status = typeof row.status === "string" ? row.status : "";
        const rawTitle =
          typeof row.title === "string" && row.title.trim()
            ? row.title.trim()
            : `Session (${kind})`;
        const rawSummary = typeof row.summary === "string" ? row.summary : "";
        const updatedAt = toIsoTimestamp(row.updatedAt ?? row.createdAt);

        const safeTitle = sanitizeSecrets(rawTitle);
        const bodySource = rawSummary.trim()
          ? rawSummary
          : `${rawTitle}${status ? ` [${status}]` : ""}`;
        const snippet = sanitizeSecrets(
          extractFocusedSnippet(bodySource, input.terms),
        );

        citations.push({
          source: "agent_sessions",
          id,
          title: safeTitle,
          snippet,
          updatedAt,
          score: scoreCandidateText(
            `${rawTitle} ${rawSummary}`,
            input.terms,
            updatedAt,
            0.05,
            input.nowMs,
          ),
          redacted: false,
        });
      }
      return { citations, degraded: false };
    } catch (err: unknown) {
      this.logger.warn(
        `active-recall agent_sessions query failed (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { citations: [], degraded: true };
    }
  }

  // ── Source 3: `kb_docs` ───────────────────────────────────────────────────

  private async loadUserProjectIdsSafe(userId: number): Promise<string[]> {
    if (!this.dataSource) return [];
    try {
      const rows = (await this.dataSource.query(
        `SELECT "projectId" FROM "project_members" WHERE "userId" = $1 LIMIT $2`,
        [userId, PROJECT_SCOPE_LIMIT],
      )) as Array<{ projectId?: unknown }>;
      if (!Array.isArray(rows)) return [];
      return rows
        .map((r) => (typeof r?.projectId === "string" ? r.projectId : ""))
        .filter((id) => UUID_SHAPE_RE.test(id));
    } catch (err: unknown) {
      this.logger.warn(
        `active-recall project_members lookup failed (fail-open to empty project scope): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }
  }

  private async recallKbDocRows(input: {
    isAdmin: boolean;
    userId: number | null;
    terms: readonly string[];
    nowMs: number;
  }): Promise<SourceQueryResult> {
    if (!this.dataSource) return { citations: [], degraded: true };

    const params: unknown[] = [];
    const bind = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };

    let visibilitySql = "TRUE";
    if (!input.isAdmin) {
      if (input.userId === null) {
        return { citations: [], degraded: false };
      }
      const projectIds = await this.loadUserProjectIdsSafe(input.userId);
      const clauses = [
        `d."visibility" = 'authenticated'`,
        `d."ownerUserId" = ${bind(input.userId)}`,
        `d."aclUserIds" @> CAST(${bind(JSON.stringify([input.userId]))} AS jsonb)`,
      ];
      if (projectIds.length > 0) {
        clauses.push(
          `(d."visibility" = 'project' AND d."projectId" = ANY(CAST(${bind(
            projectIds,
          )} AS uuid[])))`,
        );
      }
      visibilitySql = `(${clauses.join(" OR ")})`;
    }

    const whereParts: string[] = [`d."archivedAt" IS NULL`, visibilitySql];

    if (input.terms.length > 0) {
      const termClauses = input.terms.map((term) => {
        const p = bind(`%${escapeLikePattern(term)}%`);
        return `(d."title" ILIKE ${p} ESCAPE '\\' OR d."content" ILIKE ${p} ESCAPE '\\')`;
      });
      whereParts.push(`(${termClauses.join(" OR ")})`);
    }

    const limitParam = bind(KB_DOCS_QUERY_LIMIT);
    const sql =
      `SELECT d."id" AS "id", d."title" AS "title", d."content" AS "content", ` +
      `d."sensitivity" AS "sensitivity", d."updatedAt" AS "updatedAt" ` +
      `FROM "kb_docs" d ` +
      `WHERE ${whereParts.join(" AND ")} ` +
      `ORDER BY d."updatedAt" DESC, d."id" DESC ` +
      `LIMIT ${limitParam}`;

    try {
      const rows = (await this.dataSource.query(sql, params)) as RawKbDocRow[];
      const list = Array.isArray(rows) ? rows : [];
      const citations: ActiveRecallCitation[] = [];

      for (const row of list) {
        const id = typeof row?.id === "string" ? row.id : "";
        if (!id) continue;
        const rawTitle =
          typeof row.title === "string" && row.title.trim()
            ? row.title.trim()
            : "Untitled KB Doc";
        const rawContent = typeof row.content === "string" ? row.content : "";
        const sensitivity = normalizeKbDocSensitivity(
          typeof row.sensitivity === "string"
            ? (row.sensitivity as KbDocSensitivity)
            : null,
        );
        const updatedAt = toIsoTimestamp(row.updatedAt);

        const isConfidential = sensitivity === "confidential";
        // Confidential documents NEVER expose raw content into capsule or citations.
        const snippet = isConfidential
          ? CONFIDENTIAL_DOC_REDACTION_NOTICE
          : sanitizeSecrets(extractFocusedSnippet(rawContent, input.terms));

        citations.push({
          source: "kb_docs",
          id,
          title: sanitizeSecrets(rawTitle),
          snippet,
          updatedAt,
          score: scoreCandidateText(
            isConfidential ? rawTitle : `${rawTitle} ${rawContent}`,
            input.terms,
            updatedAt,
            0.08,
            input.nowMs,
          ),
          redacted: isConfidential,
          sensitivity,
        });
      }
      return { citations, degraded: false };
    } catch (err: unknown) {
      this.logger.warn(
        `active-recall kb_docs query failed (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { citations: [], degraded: true };
    }
  }
}
