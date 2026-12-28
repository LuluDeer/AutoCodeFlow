import { randomUUID } from "node:crypto";

import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { AuditService, type AuditLogPayload } from "../../audit/audit.service";
import {
  chunkDocument,
  escapeLikePattern,
} from "../../kb-retrieval/kb-retrieval.util";
import { UserRole } from "../../users/entities/user.entity";
import {
  KB_DOC_SENSITIVITIES,
  KB_DOC_VISIBILITIES,
  type KbDocSensitivity,
  type KbDocVisibility,
} from "../entities/kb-doc.entity";
import { trySyncDocChunks, writeDocChunks } from "../kb-chunks.autosync";
import {
  KB_BATCH_DEFAULT_REINDEX_LIMIT,
  KB_BATCH_MAX_FILES,
  KB_BATCH_MAX_REINDEX_LIMIT,
  type KbBatchReindexItemDto,
  type KbBatchReindexReason,
  type KbBatchReindexStaleRequestDto,
  type KbBatchReindexStaleResponseDto,
  type KbBatchUploadItemResultDto,
  type KbBatchUploadResponseDto,
  type KbFolderTreeQueryDto,
  type KbFolderTreeResponseDto,
  type KbIndexHealthQueryDto,
  type KbIndexHealthResponseDto,
} from "./dto/kb-batch.dto";
import {
  buildKbFolderTree,
  deriveDocTitle,
  extractBatchFileContent,
  normalizeBatchTags,
  sanitizeBatchFilename,
  sanitizeKbFolderPath,
  type KbBatchFileInput,
} from "./kb-batch.util";

interface ResolvedActor {
  userId: number;
  username?: string;
  isAdmin: boolean;
}

interface RawFolderCountRow {
  folder: string | null;
  docCount: number | string;
}

interface RawIndexHealthRow {
  totalDocs: number | string;
  unchunkedDocs: number | string;
  staleChunkDocs: number | string;
  totalChunks: number | string;
}

interface RawStaleCandidateRow {
  id: string;
  title: string;
  folder: string | null;
  content: string;
  reason: string;
}

type SqlExec = (sql: string, params?: unknown[]) => Promise<unknown>;

export interface KbBatchUploadItemInput extends KbBatchFileInput {
  title?: string;
  folderPath?: string;
  sensitivity?: KbDocSensitivity;
  visibility?: KbDocVisibility;
  projectId?: string;
  tags?: string[];
}

export interface KbBatchUploadDefaults {
  defaultFolderPath?: string;
  defaultVisibility?: KbDocVisibility;
  defaultSensitivity?: KbDocSensitivity;
  defaultProjectId?: string;
  defaultTags?: string[];
}

const VALID_VISIBILITIES = new Set<string>(KB_DOC_VISIBILITIES);
const VALID_SENSITIVITIES = new Set<string>(KB_DOC_SENSITIVITIES);

function toNonNegativeInt(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

function clampReindexLimit(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return KB_BATCH_DEFAULT_REINDEX_LIMIT;
  }
  const n = Math.floor(raw);
  if (n < 1) return 1;
  return Math.min(n, KB_BATCH_MAX_REINDEX_LIMIT);
}

function safeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return sanitizeSecrets(raw, { maxLength: 240 });
}

function resolveActor(user: RequestUser): ResolvedActor {
  if (isApiKeyUser(user)) {
    return {
      userId: user.userId,
      username: user.keyPrefix,
      isAdmin: false,
    };
  }
  return {
    userId: user.id,
    username: user.username,
    isAdmin: user.role === UserRole.ADMIN,
  };
}

/**
 * KB Multi-File Batch Ingestion, Folder Tree & Index-Health / Stale Re-Chunking Service.
 *
 * - Zero DB migration: operates exclusively on existing `kb_docs`, `kb_doc_versions`,
 *   `kb_doc_chunks`, and `project_members` tables using parameterized SQL via `DataSource`;
 * - Reuses `attachment-extractor.util.ts` (via `kb-batch.util.ts`) for hardened binary/office
 *   extraction and `kb-chunks.autosync.ts` (`writeDocChunks` / `trySyncDocChunks`) so chunk
 *   layout and offsets stay 100% aligned with `KbRetrievalService`;
 * - RBAC read visibility matches `KbDocService` verbatim;
 * - Fail-open per file on batch upload and fail-open on read endpoints if DB is degraded.
 */
@Injectable()
export class KbBatchService {
  private readonly logger = new Logger(KbBatchService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /* ─────────────────────────── Folder Tree ─────────────────────────── */

  async getFolderTree(
    user: RequestUser,
    query: KbFolderTreeQueryDto = {},
  ): Promise<KbFolderTreeResponseDto> {
    const generatedAt = new Date().toISOString();
    const actor = resolveActor(user);

    try {
      const projectIds = actor.isAdmin
        ? []
        : await this.getProjectIds(actor.userId);
      const params: unknown[] = [];
      const clauses: string[] = [`d."archivedAt" IS NULL`];

      this.appendVisibilityClause(actor, projectIds, clauses, params);

      if (query.visibility && VALID_VISIBILITIES.has(query.visibility)) {
        params.push(query.visibility);
        clauses.push(`d."visibility" = $${params.length}`);
      }

      const trimmedProjectId = query.projectId?.trim();
      if (trimmedProjectId && isUuidShape(trimmedProjectId)) {
        params.push(trimmedProjectId);
        clauses.push(`d."projectId" = $${params.length}`);
      }

      const sql =
        `SELECT d."folder" AS "folder", COUNT(*)::int AS "docCount" ` +
        `FROM "kb_docs" d ` +
        `WHERE ${clauses.join(" AND ")} ` +
        `GROUP BY d."folder"`;

      const rows = (await this.dataSource.query(
        sql,
        params,
      )) as RawFolderCountRow[];

      const tree = buildKbFolderTree(
        (Array.isArray(rows) ? rows : []).map((row) => ({
          folder: row.folder ?? "",
          count: toNonNegativeInt(row.docCount),
        })),
      );

      return {
        nodes: tree.nodes,
        rootDocCount: tree.rootDocCount,
        totalDocs: tree.totalDocs,
        folderCount: tree.folderCount,
        degraded: false,
        generatedAt,
      };
    } catch (err: unknown) {
      this.logger.warn(
        `kb-batch folder tree failed (fail-open): ${safeErrorMessage(err)}`,
      );
      return {
        nodes: [],
        rootDocCount: 0,
        totalDocs: 0,
        folderCount: 0,
        degraded: true,
        generatedAt,
      };
    }
  }

  /* ─────────────────────────── Index Health ─────────────────────────── */

  async getIndexHealth(
    user: RequestUser,
    query: KbIndexHealthQueryDto = {},
  ): Promise<KbIndexHealthResponseDto> {
    const generatedAt = new Date().toISOString();
    const actor = resolveActor(user);

    try {
      const projectIds = actor.isAdmin
        ? []
        : await this.getProjectIds(actor.userId);
      const params: unknown[] = [];
      const clauses: string[] = [`d."archivedAt" IS NULL`];

      this.appendVisibilityClause(actor, projectIds, clauses, params);
      this.appendFolderPrefixClause(query.folderPath, clauses, params);

      if (query.visibility && VALID_VISIBILITIES.has(query.visibility)) {
        params.push(query.visibility);
        clauses.push(`d."visibility" = $${params.length}`);
      }

      const sql =
        `SELECT ` +
        `  COUNT(*)::int AS "totalDocs", ` +
        `  COUNT(*) FILTER (WHERE COALESCE(c."chunkCount", 0) = 0)::int AS "unchunkedDocs", ` +
        `  COUNT(*) FILTER (` +
        `    WHERE COALESCE(c."chunkCount", 0) > 0 ` +
        `      AND (` +
        `        d."updatedAt" > c."lastChunkedAt" ` +
        `        OR c."maxEndOffset" > char_length(d."content")` +
        `      )` +
        `  )::int AS "staleChunkDocs", ` +
        `  COALESCE(SUM(COALESCE(c."chunkCount", 0)), 0)::int AS "totalChunks" ` +
        `FROM "kb_docs" d ` +
        `LEFT JOIN (` +
        `  SELECT ` +
        `    "docId", ` +
        `    COUNT(*)::int AS "chunkCount", ` +
        `    MAX("createdAt") AS "lastChunkedAt", ` +
        `    MAX("endOffset")::int AS "maxEndOffset" ` +
        `  FROM "kb_doc_chunks" ` +
        `  GROUP BY "docId"` +
        `) c ON c."docId" = d."id" ` +
        `WHERE ${clauses.join(" AND ")}`;

      const rows = (await this.dataSource.query(
        sql,
        params,
      )) as RawIndexHealthRow[];
      const row = Array.isArray(rows) ? rows[0] : undefined;

      const totalDocs = toNonNegativeInt(row?.totalDocs);
      const unchunkedDocs = Math.min(
        totalDocs,
        toNonNegativeInt(row?.unchunkedDocs),
      );
      const staleChunkDocs = Math.min(
        Math.max(0, totalDocs - unchunkedDocs),
        toNonNegativeInt(row?.staleChunkDocs),
      );
      const indexedDocs = Math.max(
        0,
        totalDocs - unchunkedDocs - staleChunkDocs,
      );
      const totalChunks = toNonNegativeInt(row?.totalChunks);
      const coveragePct =
        totalDocs === 0 ? 100 : round2((indexedDocs / totalDocs) * 100);
      const avgChunksPerDoc =
        totalDocs === 0 ? 0 : round2(totalChunks / totalDocs);

      return {
        totalDocs,
        indexedDocs,
        unchunkedDocs,
        staleChunkDocs,
        coveragePct,
        totalChunks,
        avgChunksPerDoc,
        degraded: false,
        generatedAt,
      };
    } catch (err: unknown) {
      this.logger.warn(
        `kb-batch index health failed (fail-open): ${safeErrorMessage(err)}`,
      );
      return {
        totalDocs: 0,
        indexedDocs: 0,
        unchunkedDocs: 0,
        staleChunkDocs: 0,
        coveragePct: 0,
        totalChunks: 0,
        avgChunksPerDoc: 0,
        degraded: true,
        generatedAt,
      };
    }
  }

  /* ─────────────────────────── Batch Upload ─────────────────────────── */

  async uploadBatch(
    user: RequestUser,
    files: ReadonlyArray<KbBatchUploadItemInput>,
    defaults: KbBatchUploadDefaults = {},
  ): Promise<KbBatchUploadResponseDto> {
    if (!Array.isArray(files) || files.length === 0) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "At least 1 file is required for batch upload.",
      });
    }
    if (files.length > KB_BATCH_MAX_FILES) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Batch upload accepts at most ${KB_BATCH_MAX_FILES} files per request.`,
      });
    }

    const actor = resolveActor(user);
    const defaultFolder = sanitizeKbFolderPath(defaults.defaultFolderPath);
    const projectWriteRoleCache = new Map<string, boolean>();

    const items: KbBatchUploadItemResultDto[] = [];
    let succeededCount = 0;
    let failedCount = 0;

    for (const file of files) {
      const itemResult = await this.ingestSingleFile(
        actor,
        file,
        defaults,
        projectWriteRoleCache,
      );
      items.push(itemResult);
      if (itemResult.status === "created") {
        succeededCount += 1;
      } else {
        failedCount += 1;
      }
    }

    await this.writeAudit({
      action: "kb_batch.upload",
      resource: "kb-batch",
      userId: actor.userId,
      username: actor.username,
      detail: {
        totalFiles: items.length,
        succeededCount,
        failedCount,
        createdDocIds: items
          .filter((item) => item.status === "created" && item.docId)
          .map((item) => item.docId),
        defaultFolderPath: defaultFolder || null,
      },
      result:
        failedCount === items.length && items.length > 0
          ? "failure"
          : "success",
    });

    return {
      totalFiles: items.length,
      succeededCount,
      failedCount,
      items,
    };
  }

  private async ingestSingleFile(
    actor: ResolvedActor,
    file: KbBatchUploadItemInput,
    defaults: KbBatchUploadDefaults,
    projectWriteRoleCache: Map<string, boolean>,
  ): Promise<KbBatchUploadItemResultDto> {
    const safeFilename =
      sanitizeBatchFilename(file?.filename) ||
      String(file?.filename ?? "unknown").trim() ||
      "unknown";
    const folderPath = sanitizeKbFolderPath(
      file?.folderPath ?? defaults.defaultFolderPath,
    );

    try {
      const visibility =
        file?.visibility ?? defaults.defaultVisibility ?? "private";
      if (!VALID_VISIBILITIES.has(visibility)) {
        return {
          filename: safeFilename,
          folderPath,
          status: "failed",
          chunkCount: 0,
          charCount: 0,
          warnings: [],
          error: `Unsupported visibility value: ${String(visibility)}.`,
        };
      }

      const sensitivity =
        file?.sensitivity ?? defaults.defaultSensitivity ?? null;
      if (sensitivity !== null && !VALID_SENSITIVITIES.has(sensitivity)) {
        return {
          filename: safeFilename,
          folderPath,
          status: "failed",
          chunkCount: 0,
          charCount: 0,
          warnings: [],
          error: `Unsupported sensitivity value: ${String(sensitivity)}.`,
        };
      }

      let projectId: string | null = null;
      if (visibility === "project") {
        const candidateProjectId = (
          file?.projectId ??
          defaults.defaultProjectId ??
          ""
        ).trim();
        if (!candidateProjectId || !isUuidShape(candidateProjectId)) {
          return {
            filename: safeFilename,
            folderPath,
            status: "failed",
            chunkCount: 0,
            charCount: 0,
            warnings: [],
            error:
              "Valid projectId (UUID) is required when visibility is project.",
          };
        }
        if (!actor.isAdmin) {
          const canWrite = await this.hasProjectWriteRole(
            actor.userId,
            candidateProjectId,
            projectWriteRoleCache,
          );
          if (!canWrite) {
            return {
              filename: safeFilename,
              folderPath,
              status: "failed",
              chunkCount: 0,
              charCount: 0,
              warnings: [],
              error:
                "Current user is not a member with editor/admin write role in the target project.",
            };
          }
        }
        projectId = candidateProjectId;
      }

      const extracted = extractBatchFileContent(file);
      if ("error" in extracted) {
        return {
          filename: extracted.filename,
          folderPath,
          status: "failed",
          chunkCount: 0,
          charCount: 0,
          warnings: extracted.warnings,
          error: extracted.error,
        };
      }

      const title = deriveDocTitle(extracted.filename, file.title);
      const tags = normalizeBatchTags(defaults.defaultTags, file.tags);
      const docId = randomUUID();
      const versionId = randomUUID();

      await this.inTransaction(async (exec) => {
        await exec(
          `INSERT INTO "kb_docs" ` +
            `("id", "title", "content", "folder", "tags", "visibility", "sensitivity", ` +
            `"projectId", "aclUserIds", "ownerUserId", "version", "updatedByUserId", "archivedAt") ` +
            `VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9::jsonb, $10, 1, $11, NULL)`,
          [
            docId,
            title,
            extracted.content,
            folderPath,
            JSON.stringify(tags),
            visibility,
            sensitivity,
            projectId,
            "[]",
            actor.userId,
            actor.userId,
          ],
        );

        await exec(
          `INSERT INTO "kb_doc_versions" ` +
            `("id", "docId", "version", "title", "content", "folder", "tags", "savedByUserId") ` +
            `VALUES ($1, $2, 1, $3, $4, $5, $6::jsonb, $7)`,
          [
            versionId,
            docId,
            title,
            extracted.content,
            folderPath,
            JSON.stringify(tags),
            actor.userId,
          ],
        );
      });

      const warnings = [...extracted.warnings];
      const chunkSync = await trySyncDocChunks(
        this.logger,
        this.dataSource,
        docId,
        extracted.content,
      );
      if (chunkSync.status === "failed") {
        warnings.push(
          "Document saved, but chunk indexing failed; run reindex-stale to retry.",
        );
      }

      return {
        filename: extracted.filename,
        docId,
        title,
        folderPath,
        status: "created",
        chunkCount: chunkSync.chunkCount,
        charCount: extracted.charCount,
        redacted: extracted.redacted,
        warnings,
      };
    } catch (err: unknown) {
      const msg = safeErrorMessage(err);
      this.logger.warn(
        `kb-batch file ingest failed (fail-open): filename=${safeFilename} err=${msg}`,
      );
      return {
        filename: safeFilename,
        folderPath,
        status: "failed",
        chunkCount: 0,
        charCount: 0,
        warnings: [],
        error: msg,
      };
    }
  }

  /* ─────────────────────────── Reindex Stale ─────────────────────────── */

  async reindexStale(
    user: RequestUser,
    dto: KbBatchReindexStaleRequestDto = {},
  ): Promise<KbBatchReindexStaleResponseDto> {
    const actor = resolveActor(user);
    if (!actor.isAdmin) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "Only administrators may run batch stale re-chunking.",
      });
    }

    const generatedAt = new Date().toISOString();
    const limit = clampReindexLimit(dto.limit);
    const dryRun = Boolean(dto.dryRun);
    const normalizedFolder = sanitizeKbFolderPath(dto.folderPath);

    let candidates: RawStaleCandidateRow[] = [];
    let degraded = false;

    try {
      const params: unknown[] = [];
      const clauses: string[] = [
        `d."archivedAt" IS NULL`,
        `(` +
          `COALESCE(c."chunkCount", 0) = 0 ` +
          `OR d."updatedAt" > c."lastChunkedAt" ` +
          `OR c."maxEndOffset" > char_length(d."content")` +
          `)`,
      ];

      this.appendFolderPrefixClause(normalizedFolder, clauses, params);
      params.push(limit);

      const sql =
        `SELECT ` +
        `  d."id" AS "id", ` +
        `  d."title" AS "title", ` +
        `  d."folder" AS "folder", ` +
        `  d."content" AS "content", ` +
        `  CASE WHEN COALESCE(c."chunkCount", 0) = 0 THEN 'unchunked' ELSE 'stale' END AS "reason" ` +
        `FROM "kb_docs" d ` +
        `LEFT JOIN (` +
        `  SELECT ` +
        `    "docId", ` +
        `    COUNT(*)::int AS "chunkCount", ` +
        `    MAX("createdAt") AS "lastChunkedAt", ` +
        `    MAX("endOffset")::int AS "maxEndOffset" ` +
        `  FROM "kb_doc_chunks" ` +
        `  GROUP BY "docId"` +
        `) c ON c."docId" = d."id" ` +
        `WHERE ${clauses.join(" AND ")} ` +
        `ORDER BY ` +
        `  CASE WHEN COALESCE(c."chunkCount", 0) = 0 THEN 0 ELSE 1 END ASC, ` +
        `  d."updatedAt" ASC, ` +
        `  d."id" ASC ` +
        `LIMIT $${params.length}`;

      const rows = (await this.dataSource.query(
        sql,
        params,
      )) as RawStaleCandidateRow[];
      candidates = Array.isArray(rows) ? rows : [];
    } catch (err: unknown) {
      degraded = true;
      this.logger.warn(
        `kb-batch reindex-stale candidate query failed (fail-open): ${safeErrorMessage(err)}`,
      );
    }

    const items: KbBatchReindexItemDto[] = [];
    let processedCount = 0;
    let reindexedCount = 0;
    let unchangedCount = 0;
    let failedCount = 0;
    let totalChunksWritten = 0;

    for (const row of candidates) {
      const reason: KbBatchReindexReason =
        row.reason === "unchunked" ? "unchunked" : "stale";
      const folderPath = sanitizeKbFolderPath(row.folder);
      const content = typeof row.content === "string" ? row.content : "";

      if (dryRun) {
        const expectedChunks = chunkDocument(content).length;
        items.push({
          docId: row.id,
          title: row.title,
          folderPath,
          reason,
          status: "would_reindex",
          chunkCount: expectedChunks,
        });
        continue;
      }

      processedCount += 1;
      try {
        const outcome = await writeDocChunks(this.dataSource, row.id, content);
        if (outcome.written) {
          reindexedCount += 1;
          totalChunksWritten += outcome.chunkCount;
          items.push({
            docId: row.id,
            title: row.title,
            folderPath,
            reason,
            status: "reindexed",
            chunkCount: outcome.chunkCount,
          });
        } else {
          if (reason === "stale" && outcome.chunkCount > 0) {
            await this.dataSource.query(
              `UPDATE "kb_doc_chunks" SET "createdAt" = NOW() WHERE "docId" = $1`,
              [row.id],
            );
          }
          unchangedCount += 1;
          items.push({
            docId: row.id,
            title: row.title,
            folderPath,
            reason,
            status: "unchanged",
            chunkCount: outcome.chunkCount,
          });
        }
      } catch (err: unknown) {
        failedCount += 1;
        const msg = safeErrorMessage(err);
        this.logger.warn(
          `kb-batch reindex-stale doc failed (fail-open): docId=${row.id} err=${msg}`,
        );
        items.push({
          docId: row.id,
          title: row.title,
          folderPath,
          reason,
          status: "failed",
          chunkCount: 0,
          error: msg,
        });
      }
    }

    await this.writeAudit({
      action: "kb_batch.reindex_stale",
      resource: "kb-batch",
      userId: actor.userId,
      username: actor.username,
      detail: {
        dryRun,
        limit,
        folderPath: normalizedFolder || null,
        candidateCount: candidates.length,
        processedCount,
        reindexedCount,
        unchangedCount,
        failedCount,
        totalChunksWritten,
        degraded,
      },
      result: degraded ? "failure" : "success",
    });

    return {
      dryRun,
      limit,
      candidateCount: candidates.length,
      processedCount,
      reindexedCount,
      unchangedCount,
      failedCount,
      totalChunksWritten,
      items,
      degraded,
      generatedAt,
    };
  }

  /* ─────────────────────────── Internal Helpers ─────────────────────────── */

  private async getProjectIds(userId: number): Promise<string[]> {
    const rows = (await this.dataSource.query(
      `SELECT "projectId" FROM "project_members" WHERE "userId" = $1`,
      [userId],
    )) as Array<{ projectId?: string | null }>;
    if (!Array.isArray(rows)) return [];
    const out: string[] = [];
    for (const row of rows) {
      if (typeof row?.projectId === "string" && isUuidShape(row.projectId)) {
        out.push(row.projectId);
      }
    }
    return out;
  }

  private async hasProjectWriteRole(
    userId: number,
    projectId: string,
    cache?: Map<string, boolean>,
  ): Promise<boolean> {
    const cached = cache?.get(projectId);
    if (cached !== undefined) return cached;
    try {
      const rows = (await this.dataSource.query(
        `SELECT "role" FROM "project_members" WHERE "projectId" = $1 AND "userId" = $2 LIMIT 1`,
        [projectId, userId],
      )) as Array<{ role?: string | null }>;
      const role = Array.isArray(rows) ? rows[0]?.role : undefined;
      const canWrite = role === "editor" || role === "admin";
      cache?.set(projectId, canWrite);
      return canWrite;
    } catch (err: unknown) {
      this.logger.warn(
        `kb-batch project write-role check failed (fail-closed) for user ${userId}: ${safeErrorMessage(err)}`,
      );
      cache?.set(projectId, false);
      return false;
    }
  }

  private appendVisibilityClause(
    actor: ResolvedActor,
    projectIds: ReadonlyArray<string>,
    clauses: string[],
    params: unknown[],
  ): void {
    if (actor.isAdmin) return;

    params.push(actor.userId);
    const uidParam = params.length;
    params.push(JSON.stringify([actor.userId]));
    const aclParam = params.length;

    if (projectIds.length > 0) {
      params.push(projectIds);
      const projParam = params.length;
      clauses.push(
        `(` +
          `d."visibility" = 'authenticated' ` +
          `OR d."ownerUserId" = $${uidParam} ` +
          `OR d."aclUserIds" @> CAST($${aclParam} AS jsonb) ` +
          `OR (d."visibility" = 'project' AND d."projectId" = ANY($${projParam}::uuid[]))` +
          `)`,
      );
    } else {
      clauses.push(
        `(` +
          `d."visibility" = 'authenticated' ` +
          `OR d."ownerUserId" = $${uidParam} ` +
          `OR d."aclUserIds" @> CAST($${aclParam} AS jsonb)` +
          `)`,
      );
    }
  }

  private appendFolderPrefixClause(
    folderPath: string | undefined,
    clauses: string[],
    params: unknown[],
  ): void {
    const normalized = sanitizeKbFolderPath(folderPath);
    if (!normalized) return;
    const escaped = escapeLikePattern(normalized);
    params.push(normalized);
    const exactParam = params.length;
    params.push(`${escaped}/%`);
    const prefixParam = params.length;
    clauses.push(
      `(d."folder" = $${exactParam} OR d."folder" LIKE $${prefixParam} ESCAPE '\\')`,
    );
  }

  private async inTransaction(
    run: (exec: SqlExec) => Promise<void>,
  ): Promise<void> {
    if (typeof this.dataSource.transaction === "function") {
      await this.dataSource.transaction(async (em) => {
        await run((sql, params) => em.query(sql, params));
      });
      return;
    }
    await run((sql, params) => this.dataSource.query(sql, params));
  }

  private async writeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err: unknown) {
      this.logger.warn(
        `kb-batch audit write failed (fail-open): action=${payload.action} err=${safeErrorMessage(err)}`,
      );
    }
  }
}
