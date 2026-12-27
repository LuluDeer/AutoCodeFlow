import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { unwrapPgReturningRows } from "../../../common/utils/pg-returning.util";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { AuditService } from "../../audit/audit.service";
import type {
  MemoryGovernanceStatus,
  MemoryKind,
  MemoryOutcome,
  MemoryScope,
  MemorySensitivity,
} from "../../memory/entities/memory.entity";
import { UserRole } from "../../users/entities/user.entity";
import {
  ArchiveStaleItemDto,
  ArchiveStaleMemoriesDto,
  ArchiveStaleMemoriesResultDto,
  ArchiveStaleSkippedItemDto,
  CrystallizedSopDraftDto,
  MemoryDecayRadarResponseDto,
  MemoryRadarQueryDto,
  PreviewSopFromMemoryDto,
} from "./dto/memory-crystallizer.dto";
import {
  AUDIT_ACTION_ARCHIVE_STALE,
  DEFAULT_RADAR_LIMIT,
  MAX_ARCHIVE_BATCH_SIZE,
  MAX_CONTRADICTION_SCAN_ITEMS,
  MAX_PREVIEW_MEMORY_IDS,
  MAX_RADAR_LIMIT,
  type MemoryIntelligenceItem,
} from "./memory-crystallizer.types";
import {
  clampHalfLifeDays,
  clampStaleThreshold,
  clusterEpisodicMemories,
  crystallizeEpisodesIntoSopDraft,
  detectMemoryContradictions,
  scoreMemoryDecay,
} from "./memory-crystallizer.util";

interface ResolvedCaller {
  isAdmin: boolean;
  userId: number;
  username: string;
}

interface RawMemoryRow {
  id: string;
  employeeId?: string;
  employee_id?: string;
  scope: string;
  ownerUserId?: number | string | null;
  owner_user_id?: number | string | null;
  kind?: string | null;
  content?: string | null;
  outcome?: string | null;
  tags?: string | null;
  sensitivity?: string | null;
  importance?: number | string | null;
  vitality?: number | string | null;
  accessCount?: number | string | null;
  lastAccessedAt?: Date | string | null;
  ttlAt?: Date | string | null;
  ttl_at?: Date | string | null;
  status?: string | null;
  createdAt?: Date | string | null;
  created_at?: Date | string | null;
  updatedAt?: Date | string | null;
  updated_at?: Date | string | null;
}

interface RawEmployeeNameRow {
  id: string;
  name?: string | null;
}

/** Exact active grant predicate matching `memory.service.ts` (R355 §2.1 A-2). */
const SQL_CHECK_ACTIVE_EMPLOYEE_GRANT = `
  SELECT 1
    FROM "employee_grant"
   WHERE "employee_id" = $1
     AND "user_id" = $2
     AND "principal_kind" = 'user'
     AND "status" = 'active'
     AND ("expiry_at" IS NULL OR "expiry_at" > now())
   LIMIT 1
`;

const MEMORY_SELECT_COLUMNS = `
  m."id",
  m."employee_id" AS "employeeId",
  m."scope",
  m."owner_user_id" AS "ownerUserId",
  m."kind",
  m."content",
  m."outcome",
  m."tags",
  m."sensitivity",
  m."importance",
  m."vitality",
  m."accessCount",
  m."lastAccessedAt",
  m."ttl_at" AS "ttlAt",
  m."status",
  m."created_at" AS "createdAt",
  m."updated_at" AS "updatedAt"
`;

const SQL_RESOLVE_EMPLOYEE_NAMES = `
  SELECT "id", "name"
    FROM "employee"
   WHERE "id" = ANY($1::uuid[])
`;

const SQL_ARCHIVE_STALE_BATCH = `
  UPDATE "memory"
     SET "status" = 'archived',
         "updated_at" = now()
   WHERE "id" = ANY($1::uuid[])
     AND "status" = 'active'
  RETURNING "id"
`;

function isUndefinedTableError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code =
    (err as { code?: unknown }).code ??
    (err as { driverError?: { code?: unknown } }).driverError?.code;
  return code === "42P01";
}

function resolveCaller(user: RequestUser | null | undefined): ResolvedCaller {
  if (!user) {
    throw new AppError("STATUS_FORBIDDEN", {
      detail: "Forbidden: authenticated caller required.",
    });
  }
  if (isApiKeyUser(user)) {
    if (!Number.isInteger(user.userId) || user.userId <= 0) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "Forbidden: invalid API key caller.",
      });
    }
    return {
      isAdmin: false,
      userId: user.userId,
      username: `apiKey:${user.keyPrefix}`,
    };
  }
  if (!Number.isInteger(user.id) || user.id <= 0) {
    throw new AppError("STATUS_FORBIDDEN", {
      detail: "Forbidden: invalid user identity.",
    });
  }
  return {
    isAdmin: user.role === UserRole.ADMIN,
    userId: user.id,
    username: user.username,
  };
}

function normalizeScope(raw: unknown): MemoryScope {
  if (raw === "role" || raw === "team" || raw === "private" || raw === "task") {
    return raw;
  }
  return "private";
}

function normalizeKind(raw: unknown): MemoryKind {
  if (raw === "fact" || raw === "episode" || raw === "experience") {
    return raw;
  }
  return "fact";
}

function normalizeOutcome(raw: unknown): MemoryOutcome | null {
  if (raw === "succeeded" || raw === "failed" || raw === "cancelled") {
    return raw;
  }
  return null;
}

function normalizeSensitivity(raw: unknown): MemorySensitivity {
  if (raw === "public" || raw === "internal" || raw === "sensitive") {
    return raw;
  }
  return "internal";
}

function normalizeStatus(raw: unknown): MemoryGovernanceStatus {
  if (
    raw === "active" ||
    raw === "superseded" ||
    raw === "archived" ||
    raw === "pending_review"
  ) {
    return raw;
  }
  return "active";
}

function toFiniteNumber(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function mapRawMemoryRow(
  row: RawMemoryRow,
  employeeNames: ReadonlyMap<string, string>,
): MemoryIntelligenceItem {
  const employeeId = String(row.employeeId ?? row.employee_id ?? "");
  const ownerRaw = row.ownerUserId ?? row.owner_user_id;
  const ownerNum =
    ownerRaw !== null && ownerRaw !== undefined ? Number(ownerRaw) : null;
  const createdAt = row.createdAt ?? row.created_at ?? new Date(0);
  const updatedAt = row.updatedAt ?? row.updated_at ?? createdAt;

  return {
    id: String(row.id),
    employeeId,
    employeeName: employeeNames.get(employeeId) ?? null,
    scope: normalizeScope(row.scope),
    ownerUserId:
      ownerNum !== null && Number.isInteger(ownerNum) ? ownerNum : null,
    kind: normalizeKind(row.kind),
    content: typeof row.content === "string" ? row.content : "",
    outcome: normalizeOutcome(row.outcome),
    tags: typeof row.tags === "string" ? row.tags : null,
    sensitivity: normalizeSensitivity(row.sensitivity),
    importance: toFiniteNumber(row.importance, 0.5),
    vitality: toFiniteNumber(row.vitality, 1),
    accessCount: Math.max(0, Math.trunc(toFiniteNumber(row.accessCount, 0))),
    lastAccessedAt: row.lastAccessedAt ?? null,
    ttlAt: row.ttlAt ?? row.ttl_at ?? null,
    status: normalizeStatus(row.status),
    createdAt,
    updatedAt,
  };
}

/**
 * Memory Decay Radar, Contradiction Auto-Triage & Episodic-to-Procedural Skill
 * Crystallizer Service (zero DB migration; inspired by R1, R11, and R5).
 *
 * Security invariants:
 *  - Non-ADMIN reads require active `employee_grant` AND enforce SQL-level D-41
 *    private memory isolation (`scope <> 'private' OR owner_user_id = $userId`);
 *  - `previewSop` executes strictly read-only `SELECT` queries (zero DB writes);
 *  - `archiveStale` is ADMIN-only, defaults `dryRun: true`, caps batch size at 50,
 *    uses parameterized conditional `UPDATE ... WHERE status = 'active'`, and
 *    audits `memory_crystallizer.archive_stale` when `!dryRun`.
 */
@Injectable()
export class MemoryCrystallizerService {
  private readonly logger = new Logger(MemoryCrystallizerService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  // ─── 1. GET /memory-governance/crystallizer/radar ─────────────────────────

  async getRadar(
    query: MemoryRadarQueryDto,
    user: RequestUser,
    now: Date = new Date(),
  ): Promise<MemoryDecayRadarResponseDto> {
    const caller = resolveCaller(user);
    const employeeId = this.normalizeOptionalUuid(
      query.employeeId,
      "employeeId",
    );
    const halfLifeDays = clampHalfLifeDays(query.halfLifeDays);
    const staleThreshold = clampStaleThreshold(query.staleThreshold);
    const limit = Math.min(
      Math.max(Math.trunc(query.limit ?? DEFAULT_RADAR_LIMIT), 1),
      MAX_RADAR_LIMIT,
    );

    if (!caller.isAdmin && employeeId) {
      await this.assertActiveEmployeeGrant(employeeId, caller.userId);
    }

    let rawRows: RawMemoryRow[] = [];
    let degraded = false;

    try {
      rawRows = await this.loadVisibleActiveMemories({
        caller,
        employeeId,
        limit,
        orderBy: 'm."updated_at" DESC, m."importance" DESC, m."id" ASC',
      });
    } catch (err: unknown) {
      if (isUndefinedTableError(err)) {
        degraded = true;
        this.logger.warn(
          `[MemoryCrystallizer] radar fail-open on 42P01: ${sanitizeSecrets(err instanceof Error ? err.message : String(err), { maxLength: 200 })}`,
        );
      } else {
        throw err;
      }
    }

    const employeeNames = await this.loadEmployeeNamesSafe(
      rawRows.map((r) => String(r.employeeId ?? r.employee_id ?? "")),
    );
    const items = rawRows.map((row) => mapRawMemoryRow(row, employeeNames));

    const decay = scoreMemoryDecay(items, {
      now,
      halfLifeDays,
      staleThreshold,
    });
    const contradictions = detectMemoryContradictions(items, {
      maxScanItems: MAX_CONTRADICTION_SCAN_ITEMS,
    });
    const episodicClusters = clusterEpisodicMemories(items, {
      maxScanItems: MAX_CONTRADICTION_SCAN_ITEMS,
    });

    return {
      generatedAt: now.toISOString(),
      employeeId,
      scannedCount: items.length,
      degraded,
      distribution: decay.distribution,
      scoredItems: decay.items,
      staleCandidates: decay.staleCandidates,
      contradictions,
      episodicClusters,
    };
  }

  // ─── 2. POST /memory-governance/crystallizer/preview-sop ──────────────────

  async previewSop(
    dto: PreviewSopFromMemoryDto,
    user: RequestUser,
    now: Date = new Date(),
  ): Promise<CrystallizedSopDraftDto> {
    const caller = resolveCaller(user);
    const employeeId = this.normalizeOptionalUuid(dto.employeeId, "employeeId");
    const uniqueMemoryIds = this.normalizeUuidArray(
      dto.memoryIds,
      "memoryIds",
      MAX_PREVIEW_MEMORY_IDS,
    );
    const clusterId = dto.clusterId?.trim() || null;

    if (!caller.isAdmin && employeeId) {
      await this.assertActiveEmployeeGrant(employeeId, caller.userId);
    }

    let selectedItems: MemoryIntelligenceItem[] = [];

    if (uniqueMemoryIds && uniqueMemoryIds.length > 0) {
      const rawRows = await this.loadVisibleActiveMemories({
        caller,
        employeeId,
        memoryIds: uniqueMemoryIds,
        limit: MAX_PREVIEW_MEMORY_IDS,
        orderBy: 'm."created_at" ASC, m."id" ASC',
      });

      if (rawRows.length === 0) {
        if (!caller.isAdmin) {
          throw new AppError("STATUS_FORBIDDEN", {
            detail:
              "Forbidden: no accessible active memories found within caller grant scope.",
          });
        }
        throw new AppError("STATUS_NOT_FOUND", {
          detail: "No active memories found for the requested memoryIds.",
        });
      }

      const employeeNames = await this.loadEmployeeNamesSafe(
        rawRows.map((r) => String(r.employeeId ?? r.employee_id ?? "")),
      );
      selectedItems = rawRows.map((row) => mapRawMemoryRow(row, employeeNames));
    } else {
      const rawRows = await this.loadVisibleActiveMemories({
        caller,
        employeeId,
        limit: MAX_CONTRADICTION_SCAN_ITEMS,
        orderBy: 'm."updated_at" DESC, m."importance" DESC, m."id" ASC',
      });

      const employeeNames = await this.loadEmployeeNamesSafe(
        rawRows.map((r) => String(r.employeeId ?? r.employee_id ?? "")),
      );
      const pool = rawRows.map((row) => mapRawMemoryRow(row, employeeNames));

      if (clusterId) {
        const clusters = clusterEpisodicMemories(pool, {
          maxScanItems: MAX_CONTRADICTION_SCAN_ITEMS,
        });
        const target = clusters.find((c) => c.clusterId === clusterId);
        if (!target) {
          throw new AppError("STATUS_NOT_FOUND", {
            detail:
              "Requested episodic cluster was not found within visible memories.",
          });
        }
        const idSet = new Set(target.memoryIds);
        selectedItems = pool.filter((item) => idSet.has(item.id));
      } else {
        const clusters = clusterEpisodicMemories(pool, {
          maxScanItems: MAX_CONTRADICTION_SCAN_ITEMS,
        });
        if (clusters.length > 0) {
          const idSet = new Set(clusters[0].memoryIds);
          selectedItems = pool.filter((item) => idSet.has(item.id));
        } else {
          const episodicRows = pool.filter(
            (item) => item.kind === "episode" || item.kind === "experience",
          );
          selectedItems = (episodicRows.length > 0 ? episodicRows : pool).slice(
            0,
            20,
          );
        }
      }

      if (selectedItems.length === 0) {
        throw new AppError("STATUS_NOT_FOUND", {
          detail:
            "No eligible active memories found to crystallize into an SOP draft.",
        });
      }
    }

    const employeeName =
      selectedItems.map((item) => item.employeeName).find(Boolean) ?? null;

    return crystallizeEpisodesIntoSopDraft(selectedItems, {
      titleHint: dto.titleHint,
      employeeName,
      now,
    });
  }

  // ─── 3. POST /memory-governance/crystallizer/archive-stale ────────────────

  async archiveStale(
    dto: ArchiveStaleMemoriesDto,
    user: RequestUser,
    now: Date = new Date(),
  ): Promise<ArchiveStaleMemoriesResultDto> {
    const caller = resolveCaller(user);
    if (!caller.isAdmin) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "Forbidden: only ADMIN may archive stale memories.",
      });
    }

    // Dry-run defaults to TRUE unless caller explicitly sets dryRun: false
    const dryRun = dto.dryRun !== false;
    const employeeId = this.normalizeOptionalUuid(dto.employeeId, "employeeId");
    const halfLifeDays = clampHalfLifeDays(dto.halfLifeDays);
    const staleThreshold = clampStaleThreshold(dto.staleThreshold);
    const limit = Math.min(
      Math.max(Math.trunc(dto.limit ?? MAX_ARCHIVE_BATCH_SIZE), 1),
      MAX_ARCHIVE_BATCH_SIZE,
    );
    const uniqueMemoryIds = this.normalizeUuidArray(
      dto.memoryIds,
      "memoryIds",
      MAX_ARCHIVE_BATCH_SIZE,
    );
    const scrubbedReason = dto.reason?.trim()
      ? sanitizeSecrets(dto.reason.trim(), { maxLength: 200 })
      : null;

    const skipped: ArchiveStaleSkippedItemDto[] = [];
    let eligibleScored: Array<{
      memoryId: string;
      employeeId: string;
      scope: MemoryScope;
      kind: MemoryKind;
      contentPreview: string;
      retentionScore: number;
      idleDays: number;
    }> = [];
    let requestedCount = 0;

    if (uniqueMemoryIds && uniqueMemoryIds.length > 0) {
      requestedCount = uniqueMemoryIds.length;
      const params: unknown[] = [uniqueMemoryIds];
      let employeeFilterSql = "";
      if (employeeId) {
        params.push(employeeId);
        employeeFilterSql = `AND m."employee_id" = $${params.length}`;
      }

      const sql = `
        SELECT ${MEMORY_SELECT_COLUMNS}
          FROM "memory" m
         WHERE m."id" = ANY($1::uuid[])
           ${employeeFilterSql}
      `;
      const rawRows = (await this.runReadOnlySelect(
        sql,
        params,
      )) as unknown as RawMemoryRow[];
      const rowById = new Map<string, MemoryIntelligenceItem>();
      const emptyNames = new Map<string, string>();
      for (const raw of rawRows) {
        const mapped = mapRawMemoryRow(raw, emptyNames);
        rowById.set(mapped.id, mapped);
      }

      const activeCandidates: MemoryIntelligenceItem[] = [];
      for (const reqId of uniqueMemoryIds) {
        const row = rowById.get(reqId);
        if (!row) {
          skipped.push({ memoryId: reqId, reason: "not_found" });
          continue;
        }
        if (row.status !== "active") {
          skipped.push({ memoryId: reqId, reason: "not_active" });
          continue;
        }
        activeCandidates.push(row);
      }

      const scored = scoreMemoryDecay(activeCandidates, {
        now,
        halfLifeDays,
        staleThreshold,
      });

      for (const s of scored.items) {
        if (s.tier !== "stale_candidate") {
          skipped.push({
            memoryId: s.memoryId,
            reason: "not_stale",
            retentionScore: s.retentionScore,
          });
          continue;
        }
        if (eligibleScored.length < limit) {
          eligibleScored.push({
            memoryId: s.memoryId,
            employeeId: s.employeeId,
            scope: s.scope,
            kind: s.kind,
            contentPreview: s.contentPreview.slice(0, 160),
            retentionScore: s.retentionScore,
            idleDays: s.idleDays,
          });
        }
      }
    } else {
      // Auto-select stalest active candidates up to `limit` (<= 50)
      const scanCap = Math.min(Math.max(limit * 3, 150), 300);
      const rawRows = await this.loadVisibleActiveMemories({
        caller,
        employeeId,
        limit: scanCap,
        orderBy:
          'COALESCE(m."lastAccessedAt", m."updated_at", m."created_at") ASC, m."importance" ASC, m."id" ASC',
      });
      const emptyNames = new Map<string, string>();
      const items = rawRows.map((row) => mapRawMemoryRow(row, emptyNames));
      const scored = scoreMemoryDecay(items, {
        now,
        halfLifeDays,
        staleThreshold,
      });
      requestedCount = scored.staleCandidates.length;
      eligibleScored = scored.staleCandidates.slice(0, limit).map((s) => ({
        memoryId: s.memoryId,
        employeeId: s.employeeId,
        scope: s.scope,
        kind: s.kind,
        contentPreview: s.contentPreview.slice(0, 160),
        retentionScore: s.retentionScore,
        idleDays: s.idleDays,
      }));
    }

    if (dryRun) {
      const previewItems: ArchiveStaleItemDto[] = eligibleScored.map(
        (item) => ({
          ...item,
          status: "would_archive",
        }),
      );
      return {
        dryRun: true,
        requestedCount,
        eligibleCount: eligibleScored.length,
        archivedCount: 0,
        skippedCount: skipped.length,
        maxBatchSize: MAX_ARCHIVE_BATCH_SIZE,
        halfLifeDays,
        staleThreshold,
        items: previewItems,
        skipped,
        audited: false,
        executedAt: now.toISOString(),
      };
    }

    // Real execution (`dryRun === false`): parameterized batch UPDATE bounded <= 50
    const eligibleIds = eligibleScored.map((i) => i.memoryId);
    const archivedIdSet = new Set<string>();

    if (eligibleIds.length > 0) {
      const rawUpdated: unknown = await this.dataSource.query(
        SQL_ARCHIVE_STALE_BATCH,
        [eligibleIds],
      );
      const updatedRows = unwrapPgReturningRows<{ id?: string }>(rawUpdated);
      for (const row of updatedRows) {
        if (row && typeof row.id === "string") {
          archivedIdSet.add(row.id);
        }
      }
    }

    const archivedItems: ArchiveStaleItemDto[] = [];
    for (const item of eligibleScored) {
      if (archivedIdSet.has(item.memoryId)) {
        archivedItems.push({ ...item, status: "archived" });
      } else {
        skipped.push({
          memoryId: item.memoryId,
          reason: "race_conflict",
          retentionScore: item.retentionScore,
        });
      }
    }

    const audited = await this.writeAudit({
      action: AUDIT_ACTION_ARCHIVE_STALE,
      resource: "memory",
      resourceId:
        employeeId ??
        (archivedItems.length === 1 ? archivedItems[0].employeeId : undefined),
      userId: caller.userId,
      username: caller.username,
      detail: {
        dryRun: false,
        employeeId,
        halfLifeDays,
        staleThreshold,
        reason: scrubbedReason,
        requestedCount,
        eligibleCount: eligibleScored.length,
        archivedCount: archivedItems.length,
        archivedMemoryIds: archivedItems.map((i) => i.memoryId),
        skippedCount: skipped.length,
      },
    });

    return {
      dryRun: false,
      requestedCount,
      eligibleCount: eligibleScored.length,
      archivedCount: archivedItems.length,
      skippedCount: skipped.length,
      maxBatchSize: MAX_ARCHIVE_BATCH_SIZE,
      halfLifeDays,
      staleThreshold,
      items: archivedItems,
      skipped,
      audited,
      executedAt: now.toISOString(),
    };
  }

  // ─── Internal SQL & Authorization Helpers ─────────────────────────────────

  private normalizeOptionalUuid(
    value: string | undefined,
    field: string,
  ): string | null {
    if (value === undefined || value === null) return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (!isUuidShape(trimmed)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must be a valid UUID.`,
      });
    }
    return trimmed;
  }

  private normalizeUuidArray(
    values: readonly string[] | undefined,
    field: string,
    maxLen: number,
  ): string[] | null {
    if (!values) return null;
    if (!Array.isArray(values) || values.length === 0) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must be a non-empty array.`,
      });
    }
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const raw of values) {
      if (typeof raw !== "string" || !isUuidShape(raw.trim())) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${field} contains an invalid UUID value.`,
        });
      }
      const clean = raw.trim();
      if (!seen.has(clean)) {
        seen.add(clean);
        deduped.push(clean);
      }
    }
    if (deduped.length > maxLen) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} exceeds maximum allowed batch size of ${maxLen}.`,
      });
    }
    return deduped;
  }

  private async assertActiveEmployeeGrant(
    employeeId: string,
    userId: number,
  ): Promise<void> {
    try {
      const rows = await this.runReadOnlySelect(
        SQL_CHECK_ACTIVE_EMPLOYEE_GRANT,
        [employeeId, userId],
      );
      if (rows.length > 0) return;
    } catch (err: unknown) {
      this.logger.warn(
        `[MemoryCrystallizer] employee_grant check failed (fail-closed): ${sanitizeSecrets(err instanceof Error ? err.message : String(err), { maxLength: 200 })}`,
      );
      throw new AppError("STATUS_FORBIDDEN", {
        detail:
          "Forbidden: active employee_grant required for requested employee.",
      });
    }
    throw new AppError("STATUS_FORBIDDEN", {
      detail:
        "Forbidden: active employee_grant required for requested employee.",
    });
  }

  private async loadVisibleActiveMemories(opts: {
    caller: ResolvedCaller;
    employeeId: string | null;
    memoryIds?: readonly string[];
    limit: number;
    orderBy: string;
  }): Promise<RawMemoryRow[]> {
    const clauses: string[] = [`m."status" = 'active'`];
    const params: unknown[] = [];

    if (opts.employeeId) {
      params.push(opts.employeeId);
      clauses.push(`m."employee_id" = $${params.length}`);
    }

    if (opts.memoryIds && opts.memoryIds.length > 0) {
      params.push([...opts.memoryIds]);
      clauses.push(`m."id" = ANY($${params.length}::uuid[])`);
    }

    if (!opts.caller.isAdmin) {
      params.push(opts.caller.userId);
      const userParam = `$${params.length}`;
      // D-41 private memory isolation + active user employee_grant enforced in SQL WHERE
      clauses.push(
        `(m."scope" <> 'private' OR m."owner_user_id" = ${userParam})`,
      );
      clauses.push(`EXISTS (
        SELECT 1
          FROM "employee_grant" g
         WHERE g."employee_id" = m."employee_id"
           AND g."user_id" = ${userParam}
           AND g."principal_kind" = 'user'
           AND g."status" = 'active'
           AND (g."expiry_at" IS NULL OR g."expiry_at" > now())
      )`);
    }

    params.push(opts.limit);
    const limitParam = `$${params.length}`;

    const sql = `
      SELECT ${MEMORY_SELECT_COLUMNS}
        FROM "memory" m
       WHERE ${clauses.join("\n         AND ")}
       ORDER BY ${opts.orderBy}
       LIMIT ${limitParam}
    `;

    return (await this.runReadOnlySelect(
      sql,
      params,
    )) as unknown as RawMemoryRow[];
  }

  private async loadEmployeeNamesSafe(
    employeeIds: readonly string[],
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const uniqueIds = Array.from(
      new Set(employeeIds.filter((id) => isUuidShape(id))),
    );
    if (uniqueIds.length === 0) return map;

    try {
      const rows = (await this.runReadOnlySelect(SQL_RESOLVE_EMPLOYEE_NAMES, [
        uniqueIds,
      ])) as unknown as RawEmployeeNameRow[];
      for (const row of rows) {
        if (typeof row.id === "string" && typeof row.name === "string") {
          const clean = sanitizeSecrets(row.name.trim(), { maxLength: 80 });
          if (clean) map.set(row.id, clean);
        }
      }
    } catch (err: unknown) {
      if (!isUndefinedTableError(err)) {
        this.logger.warn(
          `[MemoryCrystallizer] employee name lookup degraded: ${sanitizeSecrets(err instanceof Error ? err.message : String(err), { maxLength: 160 })}`,
        );
      }
    }
    return map;
  }

  private async runReadOnlySelect(
    sql: string,
    params: readonly unknown[],
  ): Promise<Record<string, unknown>[]> {
    if (!/^\s*SELECT\b/i.test(sql)) {
      throw new Error(
        "MemoryCrystallizerService read helper permits strictly SELECT queries.",
      );
    }
    if (!this.dataSource || typeof this.dataSource.query !== "function") {
      return [];
    }
    const raw: unknown = await this.dataSource.query(sql, [...params]);
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (row): row is Record<string, unknown> =>
        row !== null && typeof row === "object" && !Array.isArray(row),
    );
  }

  private async writeAudit(payload: {
    action: string;
    resource: string;
    resourceId?: string;
    userId?: number;
    username?: string;
    detail?: Record<string, unknown>;
  }): Promise<boolean> {
    if (!this.audit) return false;
    try {
      await this.audit.log({
        action: payload.action,
        resource: payload.resource,
        resourceId: payload.resourceId,
        userId: payload.userId,
        username: payload.username,
        detail: payload.detail,
      });
      return true;
    } catch (err: unknown) {
      this.logger.warn(
        `[MemoryCrystallizer] audit write failed (fail-open): action=${payload.action} err=${sanitizeSecrets(err instanceof Error ? err.message : String(err), { maxLength: 160 })}`,
      );
      return false;
    }
  }
}
