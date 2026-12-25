import { randomUUID } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import type { ErrorCode } from "../../common/errors/error-codes";
import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { KB_RETRIEVAL_CODES } from "../../common/errors/catalog/kb-retrieval-codes";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import {
  KB_RETRIEVAL_DEFAULT_LIMIT,
  KB_RETRIEVAL_NO_GROUNDING_ANSWER,
  type KbChunkAnchorDto,
  type KbRetrievalAnswerResultDto,
  type KbRetrievalCitationDto,
  type KbRetrievalQueryDto,
  type KbRetrievalQueryResultDto,
  type RebuildChunksResultDto,
} from "./dto/kb-retrieval.dto";
import { KbDocChunk } from "./entities/kb-doc-chunk.entity";
import {
  MAX_QUERY_CHARS,
  MAX_QUERY_TERMS,
  chunkDocument,
  escapeLikePattern,
  extractQueryTerms,
  makeSnippet,
  scoreChunk,
} from "./kb-retrieval.util";

const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 单次 ILIKE 预筛拉回的候选块上限（评分为纯函数内存排序）。 */
const CANDIDATE_ROW_CAP = 1000;

interface KbDocRow {
  id: string;
  title: string;
  content: string;
  ownerUserId: number | null;
  visibility: string;
  projectId: string | null;
  archivedAt: Date | string | null;
}

interface CandidateRow {
  chunkId: string;
  docId: string;
  ordinal: number | string;
  text: string;
  startOffset: number | string;
  endOffset: number | string;
  title: string;
}

type KbRetrievalCode = keyof typeof KB_RETRIEVAL_CODES;

@Injectable()
export class KbRetrievalService {
  private readonly logger = new Logger(KbRetrievalService.name);

  constructor(
    @InjectRepository(KbDocChunk)
    private readonly chunks: Repository<KbDocChunk>,
    private readonly dataSource: DataSource,
    // 审计旁路：standalone 单测/裁剪装配没有 AuditModule 时为 null，失败不阻断业务。
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /* ─────────────────────────── 写面 ─────────────────────────── */

  /** 重建文档分块：先可见性校验（owner 或 ADMIN），事务内删旧插新。 */
  async rebuildChunks(
    user: AuthUser,
    docId: string,
  ): Promise<RebuildChunksResultDto> {
    const doc = await this.loadDocRow(docId);
    if (!doc || doc.archivedAt) {
      throw this.appError("KB_RETRIEVAL_NOT_FOUND", { docId });
    }
    if (user.role !== UserRole.ADMIN && doc.ownerUserId !== user.id) {
      throw this.appError("KB_RETRIEVAL_FORBIDDEN", { docId });
    }
    recordOwnershipAssertion("kb-retrieval", "write");

    const pieces = chunkDocument(doc.content);
    const exec = async (
      query: (sql: string, params?: unknown[]) => Promise<unknown>,
    ): Promise<void> => {
      await query(`DELETE FROM "kb_doc_chunks" WHERE "docId" = $1`, [docId]);
      for (const piece of pieces) {
        await query(
          `INSERT INTO "kb_doc_chunks" ` +
            `("id", "docId", "ordinal", "text", "startOffset", "endOffset") ` +
            `VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            randomUUID(),
            docId,
            piece.ordinal,
            piece.text,
            piece.startOffset,
            piece.endOffset,
          ],
        );
      }
    };

    if (typeof this.dataSource.transaction === "function") {
      await this.dataSource.transaction(async (em) => {
        await exec((sql, params) => em.query(sql, params));
      });
    } else {
      await exec((sql, params) => this.dataSource.query(sql, params));
    }

    const anchors: KbChunkAnchorDto[] = pieces.map((piece) => ({
      ordinal: piece.ordinal,
      startOffset: piece.startOffset,
      endOffset: piece.endOffset,
    }));
    await this.writeAudit({
      user,
      action: "kb_retrieval.chunks_rebuilt",
      resourceId: docId,
      detail: {
        docId,
        chunkCount: pieces.length,
        contentLength: doc.content.length,
      },
    });
    return { docId, chunkCount: pieces.length, chunks: anchors };
  }

  /* ─────────────────────────── 读面 ─────────────────────────── */

  /** 关键词检索：返回带编号的引用卡片（仅调用者可见文档）。 */
  async query(
    user: AuthUser,
    dto: KbRetrievalQueryDto,
  ): Promise<KbRetrievalQueryResultDto> {
    const { citations, detail } = await this.retrieve(user, dto);
    await this.writeAudit({
      user,
      action: "kb_retrieval.query",
      resourceId: citations[0]?.docId ?? undefined,
      detail,
    });
    return { citations };
  }

  /**
   * 溯源问答：命中时仅拼接命中片段并附 `[n]` 编号（不引入片段外事实）；
   * 无命中时固定 `grounded=false, citations=[], answer="未找到可引用的知识内容"`。
   */
  async answer(
    user: AuthUser,
    dto: KbRetrievalQueryDto,
  ): Promise<KbRetrievalAnswerResultDto> {
    const { citations, detail } = await this.retrieve(user, dto);
    await this.writeAudit({
      user,
      action: "kb_retrieval.answer",
      resourceId: citations[0]?.docId ?? undefined,
      detail: { ...detail, grounded: citations.length > 0 },
    });
    if (citations.length === 0) {
      return {
        answer: KB_RETRIEVAL_NO_GROUNDING_ANSWER,
        citations: [],
        grounded: false,
      };
    }
    const answer = citations
      .map((c) => `[${c.citationNo}] ${c.snippet}`)
      .join("\n");
    return { answer, citations, grounded: true };
  }

  /* ─────────────────────────── 内部 ─────────────────────────── */

  private async retrieve(
    user: AuthUser,
    dto: KbRetrievalQueryDto,
  ): Promise<{
    citations: KbRetrievalCitationDto[];
    detail: Record<string, unknown>;
  }> {
    const queryText = typeof dto?.query === "string" ? dto.query.trim() : "";
    const limit =
      dto?.limit === undefined ? KB_RETRIEVAL_DEFAULT_LIMIT : dto.limit;
    if (
      !queryText ||
      queryText.length > MAX_QUERY_CHARS ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 20
    ) {
      throw this.appError("KB_RETRIEVAL_INVALID_QUERY", {
        maxLength: MAX_QUERY_CHARS,
      });
    }
    const docIds = dto?.docIds;
    if (
      docIds !== undefined &&
      (!Array.isArray(docIds) ||
        docIds.length > 20 ||
        docIds.some((id) => typeof id !== "string" || !UUID_SHAPE.test(id)))
    ) {
      throw this.appError("KB_RETRIEVAL_INVALID_QUERY", {
        maxLength: MAX_QUERY_CHARS,
      });
    }

    const terms = extractQueryTerms(queryText);
    if (terms.length === 0) {
      throw this.appError("KB_RETRIEVAL_INVALID_QUERY", {
        maxLength: MAX_QUERY_CHARS,
      });
    }

    const isAdmin = user.role === UserRole.ADMIN;
    const projectIds = isAdmin ? [] : await this.getProjectIds(user.id);
    const params: unknown[] = [];
    const bind = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };

    const visibilityClauses = [
      `d."visibility" = 'authenticated'`,
      `d."ownerUserId" = ${bind(user.id)}`,
      `d."aclUserIds" @> CAST(${bind(JSON.stringify([user.id]))} AS jsonb)`,
    ];
    if (projectIds.length > 0) {
      visibilityClauses.push(
        `(d."visibility" = 'project' AND d."projectId" = ANY(CAST(${bind(
          projectIds,
        )} AS uuid[])))`,
      );
    }
    const visibilitySql = isAdmin
      ? "TRUE"
      : `(${visibilityClauses.join(" OR ")})`;

    const termClauses = terms.slice(0, MAX_QUERY_TERMS).map((term) => {
      const param = bind(`%${escapeLikePattern(term)}%`);
      return `(c."text" ILIKE ${param} ESCAPE '\\' OR d."title" ILIKE ${param} ESCAPE '\\')`;
    });

    const whereParts = [
      `d."archivedAt" IS NULL`,
      visibilitySql,
      `(${termClauses.join(" OR ")})`,
    ];
    if (docIds && docIds.length > 0) {
      whereParts.push(`c."docId" = ANY(CAST(${bind(docIds)} AS uuid[]))`);
    } else if (docIds && docIds.length === 0) {
      whereParts.push("FALSE");
    }

    const sql =
      `SELECT c."id" AS "chunkId", c."docId" AS "docId", ` +
      `c."ordinal" AS "ordinal", c."text" AS "text", ` +
      `c."startOffset" AS "startOffset", c."endOffset" AS "endOffset", ` +
      `d."title" AS "title" ` +
      `FROM "kb_doc_chunks" c ` +
      `INNER JOIN "kb_docs" d ON d."id" = c."docId" ` +
      `WHERE ${whereParts.join(" AND ")} ` +
      `ORDER BY c."docId" ASC, c."ordinal" ASC ` +
      `LIMIT ${CANDIDATE_ROW_CAP}`;

    const rows = (await this.dataSource.query(sql, params)) as CandidateRow[];
    const scored = (Array.isArray(rows) ? rows : [])
      .map((row) => {
        const text = String(row.text ?? "");
        const title = String(row.title ?? "");
        return {
          row,
          score: scoreChunk(text, title, terms),
          text,
        };
      })
      .filter((item) => item.score > 0)
      .sort(
        (a, b) =>
          b.score - a.score ||
          Number(a.row.ordinal) - Number(b.row.ordinal) ||
          String(a.row.chunkId).localeCompare(String(b.row.chunkId)),
      )
      .slice(0, limit);

    const citations: KbRetrievalCitationDto[] = scored.map((item, idx) => ({
      citationNo: idx + 1,
      docId: String(item.row.docId),
      title: String(item.row.title ?? ""),
      chunkId: String(item.row.chunkId),
      ordinal: Number(item.row.ordinal),
      snippet: makeSnippet(item.text, terms),
      startOffset: Number(item.row.startOffset),
      endOffset: Number(item.row.endOffset),
      score: item.score,
    }));

    return {
      citations,
      detail: {
        queryLength: queryText.length,
        termCount: terms.length,
        docIdsCount: docIds ? docIds.length : null,
        limit,
        citationCount: citations.length,
      },
    };
  }

  private async loadDocRow(docId: string): Promise<KbDocRow | null> {
    const rows = (await this.dataSource.query(
      `SELECT "id", "title", "content", "ownerUserId", "visibility", "projectId", "archivedAt" ` +
        `FROM "kb_docs" WHERE "id" = $1 LIMIT 1`,
      [docId],
    )) as KbDocRow[];
    return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
  }

  /** 当前用户所属项目 id 集（只读 project_members；与 kb-doc 可见性口径一致）。 */
  private async getProjectIds(userId: number): Promise<string[]> {
    const rows = (await this.dataSource.query(
      `SELECT "projectId" FROM "project_members" WHERE "userId" = $1`,
      [userId],
    )) as Array<{ projectId?: unknown }>;
    if (!Array.isArray(rows)) return [];
    return rows
      .map((r) => (typeof r?.projectId === "string" ? r.projectId : ""))
      .filter((id) => id.length > 0);
  }

  /**
   * 分片码在 lead 合并 `error-codes.ts` 前不在 `ErrorCode` 联合类型里；
   * 统一在此收口一次类型断言，运行时仍走 `ERROR_CATALOG[code]` 唯一真值源。
   */
  private appError(
    code: KbRetrievalCode,
    params: Record<string, unknown>,
  ): AppError {
    return new AppError(code as ErrorCode, params);
  }

  /** 审计旁路：失败只 warn，不阻断业务；detail 不记正文原文。 */
  private async writeAudit(payload: {
    user: AuthUser;
    action: string;
    resourceId?: string;
    detail: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: payload.user?.id,
        username: payload.user?.username,
        action: payload.action,
        resource: "kb-retrieval",
        resourceId: payload.resourceId,
        detail: payload.detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `kb-retrieval audit write failed (fail-open): action=${payload.action} ` +
          `err=${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
