// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 909 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { createHash } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import type { DomainEventName } from "../../common/events/domain-events";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { DomainEventBus } from "../../common/services/domain-event-bus.service";
import { AuditService } from "../audit/audit.service";
import {
  normalizeKbDocSensitivity,
  type KbDocSensitivity,
  type KbDocVisibility,
} from "../knowledge-base/entities/kb-doc.entity";
import { UserRole } from "../users/entities/user.entity";
import {
  GetKbWatchRadarQueryDto,
  KbFreshnessPolicyViewDto,
  KbWatchDocFreshnessItemDto,
  KbWatchReindexResponseDto,
  UpsertKbFreshnessPolicyDto,
  type KbWatchRadarResponseDto,
} from "./dto/kb-watch.dto";
import {
  KB_WATCH_AUDIT_RESOURCE,
  KB_WATCH_REINDEX_REQUESTED_EVENT,
  KbFreshnessPolicy,
} from "./entities/kb-freshness-policy.entity";
import {
  DEFAULT_DUPLICATE_PAIR_LIMIT,
  DEFAULT_MAX_AGE_DAYS,
  FRESHNESS_STATUS_SEVERITY_RANK,
  MAX_CHUNKS_FOR_DUPLICATE_SCAN,
  MAX_DUPLICATE_PAIR_LIMIT,
  MAX_MAX_AGE_DAYS,
  MIN_MAX_AGE_DAYS,
  buildSafePreview,
  clampDuplicateThreshold,
  clampMaxAgeDays,
  classifyDocFreshness,
  computeKbHealthScore,
  detectNearDuplicateChunks,
  type DuplicateScanChunkInput,
} from "./kb-freshness.util";

/** 单次雷达扫描最多拉取的可见知识库文档数上限。 */
const MAX_RADAR_DOCS = 500;
const MAX_SOURCE_URI_LEN = 512;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const FORBIDDEN_URI_SCHEME_RE = /^(?:javascript|vbscript|data):/i;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

const POLICY_PROP_TO_COLUMN: Readonly<Record<string, string>> = {
  maxAgeDays: "max_age_days",
  sourceUri: "source_uri",
  contentSha256: "content_sha256",
  ownerUserId: "owner_user_id",
  lastVerifiedAt: "last_verified_at",
  lastVerifiedBy: "last_verified_by",
  reindexRequestedAt: "reindex_requested_at",
  updatedAt: "updated_at",
};

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as { code?: unknown; driverError?: { code?: unknown } };
  return rec.code === "23505" || rec.driverError?.code === "23505";
}

interface RawKbDocRow {
  id?: unknown;
  title?: unknown;
  content?: unknown;
  folder?: unknown;
  visibility?: unknown;
  sensitivity?: unknown;
  ownerUserId?: unknown;
  updatedAt?: unknown;
  reviewedAt?: unknown;
}

interface RawChunkCountRow {
  docId?: unknown;
  chunkCount?: unknown;
}

interface RawChunkRow {
  chunkId?: unknown;
  docId?: unknown;
  ordinal?: unknown;
  text?: unknown;
}

interface RawProjectMemberRow {
  projectId?: unknown;
}

function parsePositiveIntUserId(
  raw: string | number | null | undefined,
): number | null {
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function toDateOrNull(raw: unknown): Date | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) {
    return Number.isFinite(raw.getTime()) ? raw : null;
  }
  if (typeof raw === "string" || typeof raw === "number") {
    const d = new Date(raw);
    return Number.isFinite(d.getTime()) ? d : null;
  }
  return null;
}

function latestDate(a: Date | null, b: Date | null): Date | null {
  if (a && b) return a.getTime() >= b.getTime() ? a : b;
  return a ?? b ?? null;
}

function normalizeVisibility(raw: unknown): KbDocVisibility {
  if (raw === "private" || raw === "project" || raw === "authenticated") {
    return raw;
  }
  return "authenticated";
}

function normalizeSensitivity(raw: unknown): KbDocSensitivity {
  if (raw === "public" || raw === "internal" || raw === "confidential") {
    return normalizeKbDocSensitivity(raw);
  }
  return normalizeKbDocSensitivity(null);
}

function assertValidDocId(docId: string): string {
  const normalized = String(docId ?? "")
    .trim()
    .toLowerCase();
  if (!isUuidShape(normalized)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "docId must be a valid UUID.",
    });
  }
  return normalized;
}

function validateMaxAgeDaysInput(raw: number): number {
  if (
    typeof raw !== "number" ||
    !Number.isInteger(raw) ||
    raw < MIN_MAX_AGE_DAYS ||
    raw > MAX_MAX_AGE_DAYS
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `maxAgeDays must be an integer between ${MIN_MAX_AGE_DAYS} and ${MAX_MAX_AGE_DAYS}.`,
    });
  }
  return raw;
}

/**
 * 校验并净化外部来源 URI：
 *  - 拒绝控制字符与 `javascript:` / `vbscript:` / `data:` 危险协议；
 *  - 自动剥离内嵌的 `user:pass@` 凭据片段，防止凭据误落库或回显。
 */
function sanitizeSourceUri(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_SOURCE_URI_LEN) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `sourceUri must not exceed ${MAX_SOURCE_URI_LEN} characters.`,
    });
  }
  if (CONTROL_CHAR_RE.test(trimmed)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "sourceUri must not contain control characters.",
    });
  }
  if (FORBIDDEN_URI_SCHEME_RE.test(trimmed)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "sourceUri uses a forbidden URI scheme.",
    });
  }

  let sanitized = trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      parsed.username = "";
      parsed.password = "";
      sanitized = parsed.toString();
    }
  } catch {
    // 允许相对路径或内部非标准 URI（例如 repo://docs/guide.md 或 docs/runbook.md）
  }

  if (sanitized.length > MAX_SOURCE_URI_LEN) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `sourceUri must not exceed ${MAX_SOURCE_URI_LEN} characters.`,
    });
  }
  return sanitized;
}

function validateSha256Input(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  if (!SHA256_HEX_RE.test(trimmed)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "contentSha256 must be a 64-character hex string.",
    });
  }
  return trimmed;
}

function clampDuplicateLimit(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_DUPLICATE_PAIR_LIMIT;
  }
  const intVal = Math.floor(raw);
  if (intVal < 1) return 1;
  if (intVal > MAX_DUPLICATE_PAIR_LIMIT) return MAX_DUPLICATE_PAIR_LIMIT;
  return intVal;
}

function computeContentSha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

@Injectable()
export class KbWatchService {
  private readonly logger = new Logger(KbWatchService.name);

  constructor(
    @InjectRepository(KbFreshnessPolicy)
    private readonly policyRepo: Repository<KbFreshnessPolicy>,
    @Optional()
    @InjectDataSource()
    private readonly dataSource?: DataSource,
    @Optional()
    private readonly audit?: AuditService,
    @Optional()
    private readonly domainEventBus?: DomainEventBus,
  ) {}

  /**
   * 知识库新鲜度雷达与近似重复分块巡检。
   *
   * 权限与安全语义：
   *  - ADMIN 查看全部未归档 `kb_docs`，允许预览机密文档摘要；
   *  - 非 ADMIN 严格按 `kb_docs` 可见性谓词（authenticated / ownerUserId / aclUserIds / project）过滤，
   *    且对 `sensitivity === 'confidential'` 文档与涉及机密文档的重复分块对强制脱敏遮蔽（`previewMasked: true`）；
   *  - 若隔离测试库缺少 `kb_docs` 或 `kb_doc_chunks`，自动 fail-open 返回 `degraded: true` 而不抛 500。
   */
  async getRadar(
    user: AuthUser,
    query?: GetKbWatchRadarQueryDto,
    now: Date = new Date(),
  ): Promise<KbWatchRadarResponseDto> {
    const isAdmin = user?.role === UserRole.ADMIN;
    const userId = parsePositiveIntUserId(user?.id);
    const duplicateThreshold = clampDuplicateThreshold(
      query?.duplicateThreshold,
    );
    const duplicateLimit = clampDuplicateLimit(query?.duplicateLimit);

    const buildEmptyResponse = (
      degraded: boolean,
    ): KbWatchRadarResponseDto => ({
      generatedAt: now.toISOString(),
      healthScore: 100,
      totalDocs: 0,
      freshCount: 0,
      agingCount: 0,
      staleCount: 0,
      criticalStaleCount: 0,
      emptyDocCount: 0,
      duplicatePairCount: 0,
      scannedChunkCount: 0,
      duplicateThreshold,
      canManage: isAdmin,
      degraded,
      docs: [],
      duplicatePairs: [],
    });

    if (!this.dataSource) {
      return buildEmptyResponse(true);
    }
    if (!isAdmin && userId === null) {
      return buildEmptyResponse(false);
    }

    let degraded = false;
    const rawDocs = await this.loadVisibleDocs(isAdmin, userId);
    if (rawDocs === null) {
      return buildEmptyResponse(true);
    }

    const visibleDocs = rawDocs
      .map((row) => {
        const id = typeof row.id === "string" ? row.id : "";
        if (!id) return null;
        return {
          id,
          title: String(row.title ?? ""),
          content: String(row.content ?? ""),
          folder: String(row.folder ?? ""),
          visibility: normalizeVisibility(row.visibility),
          sensitivity: normalizeSensitivity(row.sensitivity),
          ownerUserId: parsePositiveIntUserId(
            row.ownerUserId as number | string | null | undefined,
          ),
          updatedAt: toDateOrNull(row.updatedAt) ?? now,
          reviewedAt: toDateOrNull(row.reviewedAt),
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    if (visibleDocs.length === 0) {
      return buildEmptyResponse(false);
    }

    const policies = await this.loadPoliciesSafe();
    const policyByDocId = new Map<string, KbFreshnessPolicy>();
    for (const p of policies) {
      policyByDocId.set(p.docId.toLowerCase(), p);
    }

    const docIds = visibleDocs.map((d) => d.id);
    const docById = new Map(visibleDocs.map((d) => [d.id, d]));

    const chunkCountResult = await this.loadChunkCounts(docIds);
    if (chunkCountResult === null) {
      degraded = true;
    }
    const chunkCountByDocId = chunkCountResult ?? new Map<string, number>();

    const rawChunks = await this.loadTopChunks(docIds);
    if (rawChunks === null) {
      degraded = true;
    }

    const scanInputs: DuplicateScanChunkInput[] = [];
    if (Array.isArray(rawChunks)) {
      for (const row of rawChunks) {
        const chunkId = typeof row.chunkId === "string" ? row.chunkId : "";
        const docId = typeof row.docId === "string" ? row.docId : "";
        if (!chunkId || !docId) continue;
        const doc = docById.get(docId);
        if (!doc) continue;
        scanInputs.push({
          chunkId,
          docId,
          docTitle: doc.title,
          ordinal: Number.isFinite(Number(row.ordinal))
            ? Number(row.ordinal)
            : 1,
          text: String(row.text ?? ""),
          sensitivity: doc.sensitivity,
        });
      }
    }

    const allDuplicatePairs = detectNearDuplicateChunks(
      scanInputs,
      duplicateThreshold,
      {
        maxChunks: MAX_CHUNKS_FOR_DUPLICATE_SCAN,
        limit: MAX_DUPLICATE_PAIR_LIMIT,
        allowConfidentialPreview: isAdmin,
      },
    );

    let freshCount = 0;
    let agingCount = 0;
    let staleCount = 0;
    let criticalStaleCount = 0;
    let emptyDocCount = 0;

    const allDocItems: KbWatchDocFreshnessItemDto[] = visibleDocs.map((doc) => {
      const policy = policyByDocId.get(doc.id.toLowerCase()) ?? null;
      const maxAgeDays = policy
        ? clampMaxAgeDays(policy.maxAgeDays)
        : DEFAULT_MAX_AGE_DAYS;
      const effectiveLastVerifiedAt = latestDate(
        policy?.lastVerifiedAt ?? null,
        doc.reviewedAt,
      );

      const classification = classifyDocFreshness(
        doc.updatedAt,
        effectiveLastVerifiedAt,
        maxAgeDays,
        now,
      );

      if (classification.status === "fresh") freshCount += 1;
      else if (classification.status === "aging") agingCount += 1;
      else if (classification.status === "stale") staleCount += 1;
      else criticalStaleCount += 1;

      const chunkCount = chunkCountByDocId.get(doc.id) ?? 0;
      const isEmpty = chunkCount === 0 || doc.content.trim().length === 0;
      if (isEmpty) emptyDocCount += 1;

      const previewInfo = buildSafePreview(
        doc.content,
        doc.sensitivity,
        isAdmin,
      );

      return {
        docId: doc.id,
        title: doc.title,
        folder: doc.folder,
        visibility: doc.visibility,
        sensitivity: doc.sensitivity,
        confidential: previewInfo.confidential,
        preview: previewInfo.preview,
        previewMasked: previewInfo.previewMasked,
        status: classification.status,
        ageDays: classification.ageDays,
        daysUntilStale: classification.daysUntilStale,
        maxAgeDays: classification.maxAgeDays,
        chunkCount,
        isEmpty,
        docOwnerUserId: doc.ownerUserId,
        policyOwnerUserId: policy?.ownerUserId ?? null,
        sourceUri: policy?.sourceUri ?? null,
        contentSha256: policy?.contentSha256 ?? null,
        docUpdatedAt: doc.updatedAt.toISOString(),
        lastVerifiedAt: effectiveLastVerifiedAt
          ? effectiveLastVerifiedAt.toISOString()
          : null,
        lastVerifiedBy: policy?.lastVerifiedBy ?? null,
        reindexRequestedAt: policy?.reindexRequestedAt
          ? policy.reindexRequestedAt.toISOString()
          : null,
        hasPolicy: policy !== null,
      };
    });

    allDocItems.sort((a, b) => {
      const rankDiff =
        FRESHNESS_STATUS_SEVERITY_RANK[a.status] -
        FRESHNESS_STATUS_SEVERITY_RANK[b.status];
      if (rankDiff !== 0) return rankDiff;
      if (b.ageDays !== a.ageDays) return b.ageDays - a.ageDays;
      return a.title.localeCompare(b.title);
    });

    const totalDocs = allDocItems.length;
    const duplicatePairCount = allDuplicatePairs.length;
    const healthScore = computeKbHealthScore({
      totalDocs,
      freshCount,
      agingCount,
      staleCount,
      criticalStaleCount,
      emptyDocCount,
      duplicatePairCount,
    });

    const searchNeedle = query?.search?.trim().toLowerCase() ?? "";
    const filteredDocs = allDocItems.filter((item) => {
      if (query?.status && item.status !== query.status) return false;
      if (query?.onlyEmpty === true && !item.isEmpty) return false;
      if (searchNeedle) {
        const hay =
          `${item.title}\n${item.folder}\n${item.sourceUri ?? ""}`.toLowerCase();
        if (!hay.includes(searchNeedle)) return false;
      }
      return true;
    });

    return {
      generatedAt: now.toISOString(),
      healthScore,
      totalDocs,
      freshCount,
      agingCount,
      staleCount,
      criticalStaleCount,
      emptyDocCount,
      duplicatePairCount,
      scannedChunkCount: Math.min(
        scanInputs.length,
        MAX_CHUNKS_FOR_DUPLICATE_SCAN,
      ),
      duplicateThreshold,
      canManage: isAdmin,
      degraded,
      docs: filteredDocs,
      duplicatePairs: allDuplicatePairs.slice(0, duplicateLimit),
    };
  }

  /** 创建或更新单篇文档的新鲜度策略（仅 ADMIN）。 */
  async upsertPolicy(
    docId: string,
    dto: UpsertKbFreshnessPolicyDto,
    actor?: AuthUser,
    now: Date = new Date(),
  ): Promise<KbFreshnessPolicyViewDto> {
    const normalizedDocId = assertValidDocId(docId);

    const ownedPatch: Partial<
      Omit<KbFreshnessPolicy, "id" | "docId" | "createdAt">
    > = {};

    let insertMaxAgeDays = DEFAULT_MAX_AGE_DAYS;
    if (dto.maxAgeDays !== undefined) {
      const validated = validateMaxAgeDaysInput(dto.maxAgeDays);
      insertMaxAgeDays = validated;
      ownedPatch.maxAgeDays = validated;
    }

    let insertSourceUri: string | null = null;
    if (dto.sourceUri !== undefined) {
      const sanitized = sanitizeSourceUri(dto.sourceUri);
      insertSourceUri = sanitized;
      ownedPatch.sourceUri = sanitized;
    }

    let insertOwnerUserId: number | null = null;
    if (dto.ownerUserId !== undefined) {
      if (dto.ownerUserId === null) {
        insertOwnerUserId = null;
        ownedPatch.ownerUserId = null;
      } else {
        const parsedOwner = parsePositiveIntUserId(dto.ownerUserId);
        if (parsedOwner === null) {
          throw new AppError("STATUS_BAD_REQUEST", {
            detail: "ownerUserId must be a positive integer.",
          });
        }
        insertOwnerUserId = parsedOwner;
        ownedPatch.ownerUserId = parsedOwner;
      }
    }

    let insertContentSha256: string | null;
    if (dto.contentSha256 !== undefined) {
      const validatedSha = validateSha256Input(dto.contentSha256);
      insertContentSha256 = validatedSha;
      ownedPatch.contentSha256 = validatedSha;
    } else {
      insertContentSha256 = await this.computeDocSha256Safe(normalizedDocId);
    }

    const saved = await this.upsertPolicyOwnedColumns(
      normalizedDocId,
      {
        maxAgeDays: insertMaxAgeDays,
        sourceUri: insertSourceUri,
        ownerUserId: insertOwnerUserId,
        contentSha256: insertContentSha256,
        lastVerifiedAt: null,
        lastVerifiedBy: null,
        reindexRequestedAt: null,
      },
      ownedPatch,
      now,
    );

    await this.writeAuditLog(actor, "kb_watch.policy_upsert", saved.docId, {
      policyId: saved.id,
      docId: saved.docId,
      maxAgeDays: saved.maxAgeDays,
      hasSourceUri: Boolean(saved.sourceUri),
      ownerUserId: saved.ownerUserId,
    });

    return this.toViewDto(saved);
  }

  /** 人工核验文档仍保持新鲜（戳记 lastVerifiedAt / lastVerifiedBy，仅 ADMIN）。 */
  async verifyFresh(
    docId: string,
    actor?: AuthUser,
    now: Date = new Date(),
  ): Promise<KbFreshnessPolicyViewDto> {
    const normalizedDocId = assertValidDocId(docId);
    const verifiedBy = parsePositiveIntUserId(actor?.id);
    const latestSha256 = await this.computeDocSha256Safe(normalizedDocId);

    const ownedPatch: Partial<
      Omit<KbFreshnessPolicy, "id" | "docId" | "createdAt">
    > = {
      lastVerifiedAt: now,
      lastVerifiedBy: verifiedBy,
      ...(latestSha256 ? { contentSha256: latestSha256 } : {}),
    };

    const saved = await this.upsertPolicyOwnedColumns(
      normalizedDocId,
      {
        maxAgeDays: DEFAULT_MAX_AGE_DAYS,
        sourceUri: null,
        contentSha256: latestSha256,
        ownerUserId: null,
        lastVerifiedAt: now,
        lastVerifiedBy: verifiedBy,
        reindexRequestedAt: null,
      },
      ownedPatch,
      now,
    );

    await this.writeAuditLog(actor, "kb_watch.verify_fresh", saved.docId, {
      policyId: saved.id,
      docId: saved.docId,
      lastVerifiedAt: now.toISOString(),
      lastVerifiedBy: verifiedBy,
    });

    return this.toViewDto(saved);
  }

  /** 标记文档请求重建分块索引并发布域事件（仅 ADMIN）。 */
  async requestReindex(
    docId: string,
    actor?: AuthUser,
    now: Date = new Date(),
  ): Promise<KbWatchReindexResponseDto> {
    const normalizedDocId = assertValidDocId(docId);
    const requestedBy = parsePositiveIntUserId(actor?.id);

    const saved = await this.upsertPolicyOwnedColumns(
      normalizedDocId,
      {
        maxAgeDays: DEFAULT_MAX_AGE_DAYS,
        sourceUri: null,
        contentSha256: null,
        ownerUserId: null,
        lastVerifiedAt: null,
        lastVerifiedBy: null,
        reindexRequestedAt: now,
      },
      {
        reindexRequestedAt: now,
      },
      now,
    );
    const requestedAtIso = (saved.reindexRequestedAt ?? now).toISOString();

    let eventEmitted = false;
    if (this.domainEventBus) {
      eventEmitted = this.domainEventBus.emit(
        KB_WATCH_REINDEX_REQUESTED_EVENT as DomainEventName,
        {
          docId: saved.docId,
          policyId: saved.id,
          requestedAt: requestedAtIso,
          requestedBy,
        },
      );
    }

    await this.writeAuditLog(actor, "kb_watch.request_reindex", saved.docId, {
      policyId: saved.id,
      docId: saved.docId,
      reindexRequestedAt: requestedAtIso,
      eventEmitted,
    });

    return {
      ...this.toViewDto(saved),
      reindexRequestedAt: requestedAtIso,
      queued: true,
      eventName: KB_WATCH_REINDEX_REQUESTED_EVENT,
    };
  }

  // ─── Internal Helpers ───────────────────────────────────────────────────────

  /**
   * 原子按列 upsert `kb_freshness_policies`：
   *  - 真实 PostgreSQL 仓储走 `INSERT ... ON CONFLICT ("doc_id") DO UPDATE SET <仅本次动作拥有的列>`，
   *    彻底消除并发 `UNIQUE(doc_id)` `23505` 与全行 `.save()` 互相覆盖；
   *  - 仅含 `update` 或仅含 `findOne/create/save` 的单测替身走定向更新 + `23505` 捕获重读合并。
   */
  private async upsertPolicyOwnedColumns(
    docId: string,
    insertDefaults: Omit<
      KbFreshnessPolicy,
      "id" | "docId" | "createdAt" | "updatedAt"
    >,
    ownedPatch: Partial<Omit<KbFreshnessPolicy, "id" | "docId" | "createdAt">>,
    now: Date,
  ): Promise<KbFreshnessPolicy> {
    const patchWithTs: Partial<
      Omit<KbFreshnessPolicy, "id" | "docId" | "createdAt">
    > = {
      ...ownedPatch,
      updatedAt: now,
    };

    if (typeof this.policyRepo.createQueryBuilder === "function") {
      const overwriteColumns = Object.keys(patchWithTs)
        .map((prop) => POLICY_PROP_TO_COLUMN[prop])
        .filter((col): col is string => Boolean(col));

      const qb = this.policyRepo
        .createQueryBuilder()
        .insert()
        .into(KbFreshnessPolicy)
        .values({
          ...insertDefaults,
          ...patchWithTs,
          docId,
        });

      if (overwriteColumns.length > 0) {
        qb.orUpdate(overwriteColumns, ["doc_id"]);
      } else {
        qb.orIgnore();
      }

      await qb.execute();
      const reloaded = await this.policyRepo.findOne({ where: { docId } });
      if (reloaded) return reloaded;
    }

    if (typeof this.policyRepo.update === "function") {
      const updateResult = await this.policyRepo.update({ docId }, patchWithTs);
      if (updateResult.affected && updateResult.affected > 0) {
        const updated = await this.policyRepo.findOne({ where: { docId } });
        if (updated) return updated;
      }

      try {
        return await this.policyRepo.save(
          this.policyRepo.create({
            ...insertDefaults,
            ...patchWithTs,
            docId,
          }),
        );
      } catch (err: unknown) {
        if (isPgUniqueViolation(err)) {
          await this.policyRepo.update({ docId }, patchWithTs);
          const raced = await this.policyRepo.findOne({ where: { docId } });
          if (raced) return raced;
        }
        throw err;
      }
    }

    const existing = await this.policyRepo.findOne({ where: { docId } });
    if (existing) {
      Object.assign(existing, patchWithTs);
      return this.policyRepo.save(existing);
    }

    try {
      return await this.policyRepo.save(
        this.policyRepo.create({
          ...insertDefaults,
          ...patchWithTs,
          docId,
        }),
      );
    } catch (err: unknown) {
      if (isPgUniqueViolation(err)) {
        const raced = await this.policyRepo.findOne({ where: { docId } });
        if (raced) {
          Object.assign(raced, patchWithTs);
          return this.policyRepo.save(raced);
        }
      }
      throw err;
    }
  }

  private async loadPoliciesSafe(): Promise<KbFreshnessPolicy[]> {
    try {
      const rows = await this.policyRepo.find();
      return Array.isArray(rows) ? rows : [];
    } catch (err: unknown) {
      this.logger.warn(
        `kb-watch failed to load kb_freshness_policies (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }
  }

  private async loadUserProjectIdsSafe(userId: number): Promise<string[]> {
    if (!this.dataSource) return [];
    try {
      const rows = (await this.dataSource.query(
        `SELECT "projectId" FROM "project_members" WHERE "userId" = $1`,
        [userId],
      )) as RawProjectMemberRow[];
      if (!Array.isArray(rows)) return [];
      return rows
        .map((r) => (typeof r?.projectId === "string" ? r.projectId : ""))
        .filter((id) => id.length > 0);
    } catch (err: unknown) {
      this.logger.warn(
        `kb-watch project_members lookup failed (fail-open to empty project scope): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }
  }

  private async loadVisibleDocs(
    isAdmin: boolean,
    userId: number | null,
  ): Promise<RawKbDocRow[] | null> {
    if (!this.dataSource) return null;

    const params: unknown[] = [];
    const bind = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };

    let visibilitySql = "TRUE";
    if (!isAdmin) {
      if (userId === null) return [];
      const projectIds = await this.loadUserProjectIdsSafe(userId);
      const clauses = [
        `d."visibility" = 'authenticated'`,
        `d."ownerUserId" = ${bind(userId)}`,
        `d."aclUserIds" @> CAST(${bind(JSON.stringify([userId]))} AS jsonb)`,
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

    const limitParam = bind(MAX_RADAR_DOCS);
    const sql =
      `SELECT d."id" AS "id", d."title" AS "title", d."content" AS "content", ` +
      `d."folder" AS "folder", d."visibility" AS "visibility", ` +
      `d."sensitivity" AS "sensitivity", d."ownerUserId" AS "ownerUserId", ` +
      `d."updatedAt" AS "updatedAt", d."reviewedAt" AS "reviewedAt" ` +
      `FROM "kb_docs" d ` +
      `WHERE d."archivedAt" IS NULL AND ${visibilitySql} ` +
      `ORDER BY d."updatedAt" DESC, d."id" ASC ` +
      `LIMIT ${limitParam}`;

    try {
      const rows = (await this.dataSource.query(sql, params)) as RawKbDocRow[];
      return Array.isArray(rows) ? rows : [];
    } catch (err: unknown) {
      this.logger.warn(
        `kb-watch kb_docs query failed (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  private async loadChunkCounts(
    docIds: string[],
  ): Promise<Map<string, number> | null> {
    if (!this.dataSource || docIds.length === 0) return new Map();
    try {
      const rows = (await this.dataSource.query(
        `SELECT c."docId" AS "docId", COUNT(*)::int AS "chunkCount" ` +
          `FROM "kb_doc_chunks" c ` +
          `WHERE c."docId" = ANY(CAST($1 AS uuid[])) ` +
          `GROUP BY c."docId"`,
        [docIds],
      )) as RawChunkCountRow[];
      const map = new Map<string, number>();
      if (Array.isArray(rows)) {
        for (const row of rows) {
          if (typeof row?.docId === "string") {
            const count = Number(row.chunkCount ?? 0);
            map.set(row.docId, Number.isFinite(count) ? Math.max(0, count) : 0);
          }
        }
      }
      return map;
    } catch (err: unknown) {
      this.logger.warn(
        `kb-watch kb_doc_chunks count query failed (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  private async loadTopChunks(docIds: string[]): Promise<RawChunkRow[] | null> {
    if (!this.dataSource || docIds.length === 0) return [];
    try {
      const rows = (await this.dataSource.query(
        `SELECT c."id" AS "chunkId", c."docId" AS "docId", ` +
          `c."ordinal" AS "ordinal", c."text" AS "text" ` +
          `FROM "kb_doc_chunks" c ` +
          `INNER JOIN "kb_docs" d ON d."id" = c."docId" ` +
          `WHERE c."docId" = ANY(CAST($1 AS uuid[])) ` +
          `AND d."archivedAt" IS NULL ` +
          `ORDER BY d."updatedAt" DESC, c."docId" ASC, c."ordinal" ASC ` +
          `LIMIT $2`,
        [docIds, MAX_CHUNKS_FOR_DUPLICATE_SCAN],
      )) as RawChunkRow[];
      return Array.isArray(rows) ? rows : [];
    } catch (err: unknown) {
      this.logger.warn(
        `kb-watch kb_doc_chunks scan query failed (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  private async computeDocSha256Safe(docId: string): Promise<string | null> {
    if (!this.dataSource) return null;
    try {
      const rows = (await this.dataSource.query(
        `SELECT "content" FROM "kb_docs" WHERE "id" = $1 LIMIT 1`,
        [docId],
      )) as Array<{ content?: unknown }>;
      if (
        Array.isArray(rows) &&
        rows.length > 0 &&
        typeof rows[0]?.content === "string"
      ) {
        return computeContentSha256(rows[0].content);
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * 审计旁路（fail-open，绝不记录文档正文或分块原文）。
   * 各写操作显式传递字面量 action，确保静态审计守卫可准确提取全部动作。
   */
  private async writeAuditLog(
    actor: AuthUser | undefined,
    action:
      | "kb_watch.policy_upsert"
      | "kb_watch.verify_fresh"
      | "kb_watch.request_reindex",
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    const userId = parsePositiveIntUserId(actor?.id) ?? undefined;
    const username =
      typeof actor?.username === "string" && actor.username.trim().length > 0
        ? actor.username
        : undefined;
    try {
      if (action === "kb_watch.policy_upsert") {
        await this.audit.log({
          userId,
          username,
          action: "kb_watch.policy_upsert",
          resource: KB_WATCH_AUDIT_RESOURCE,
          resourceId,
          detail,
        });
      } else if (action === "kb_watch.verify_fresh") {
        await this.audit.log({
          userId,
          username,
          action: "kb_watch.verify_fresh",
          resource: KB_WATCH_AUDIT_RESOURCE,
          resourceId,
          detail,
        });
      } else {
        await this.audit.log({
          userId,
          username,
          action: "kb_watch.request_reindex",
          resource: KB_WATCH_AUDIT_RESOURCE,
          resourceId,
          detail,
        });
      }
    } catch (err: unknown) {
      this.logger.warn(
        `kb-watch audit write failed (fail-open): action=${action} err=${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private toViewDto(row: KbFreshnessPolicy): KbFreshnessPolicyViewDto {
    return {
      id: row.id,
      docId: row.docId,
      maxAgeDays: clampMaxAgeDays(row.maxAgeDays),
      sourceUri: row.sourceUri ?? null,
      contentSha256: row.contentSha256 ?? null,
      ownerUserId: row.ownerUserId ?? null,
      lastVerifiedAt: row.lastVerifiedAt
        ? row.lastVerifiedAt.toISOString()
        : null,
      lastVerifiedBy: row.lastVerifiedBy ?? null,
      reindexRequestedAt: row.reindexRequestedAt
        ? row.reindexRequestedAt.toISOString()
        : null,
      createdAt: (row.createdAt ?? new Date()).toISOString(),
      updatedAt: (row.updatedAt ?? new Date()).toISOString(),
    };
  }
}
