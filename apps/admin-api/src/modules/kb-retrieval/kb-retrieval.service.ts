import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import type { ErrorCode } from "../../common/errors/error-codes";
import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { KB_RETRIEVAL_CODES } from "../../common/errors/catalog/kb-retrieval-codes";
import { AuditService } from "../audit/audit.service";
// 分块写的唯一实现放在 KB 写面侧（事务边界 + DELETE/INSERT 同口径），
// 本服务只负责「校验 + 审计」这两件检索侧的事，避免两份 SQL 漂移。
import { writeDocChunks } from "../knowledge-base/kb-chunks.autosync";
import {
  normalizeKbDocSensitivity,
  type KbDocSensitivity,
} from "../knowledge-base/entities/kb-doc.entity";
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
  escapeLikePattern,
  extractQueryTerms,
  makeSnippet,
  reviewDecayFactor,
  scoreChunk,
} from "./kb-retrieval.util";
import {
  EMPLOYEE_NO_OWNER_REASON,
  subjectAuditIdentity,
  subjectIsAdmin,
  subjectUserId,
  toRetrievalSubject,
  userSubject,
  type RetrievalSubject,
} from "./kb-retrieval-subject";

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
  /** 文档敏感级（列可空；NULL = 未标注，归一为 internal）。 */
  sensitivity?: KbDocSensitivity | null;
  /** 最近一次人工复审通过时间；NULL = 从未复审。 */
  reviewedAt?: Date | string | null;
  /** 文档更新时间（未复审降权的年龄依据）。 */
  updatedAt?: Date | string | null;
}

type KbRetrievalCode = keyof typeof KB_RETRIEVAL_CODES;

/**
 * 读面返回：既有 DTO 的**超集**，只多一个可选 note 字段。
 *
 * 为什么不直接把 note 加进 DTO 类：DTO 带 Swagger 装饰器，加字段等于改 HTTP
 * 契约并要求重新导出 openapi.json。而 note 只在「员工主体无 owner」这类
 * fail-closed 分支上有值——controller 恒以 AuthUser 调用，该分支在 HTTP 面上
 * 不可达，响应体与本改造前逐字节相同；消费方是 agent 工具层。
 */
export interface KbRetrievalQueryOutcome extends KbRetrievalQueryResultDto {
  /** 引用卡片（可带密级旁路字段，仅在 `withSensitivity` 开启时出现）。 */
  citations: KbRetrievalCitationOutcome[];
  note?: string;
}

/**
 * 检索入口的可选开关（内部面用，HTTP 面不传）。
 *
 * `withSensitivity`：为每张引用卡片附带文档敏感级（NULL 归一为 internal）。
 * 默认 **false**，HTTP 响应体与改造前逐字节相同——密级只在工具注入面消费，
 * 不悄悄扩张公开契约（与上面 `note` 同一收口思路）。
 */
export interface KbRetrievalQueryOptions {
  withSensitivity?: boolean;
}

/** 引用卡片 + 密级旁路：只在 `withSensitivity` 开启时出现。 */
export interface KbRetrievalCitationOutcome extends KbRetrievalCitationDto {
  /** 文档敏感级（NULL 归一为 internal）；HTTP 面不带。 */
  sensitivity?: KbDocSensitivity;
}

export interface KbRetrievalAnswerOutcome extends KbRetrievalAnswerResultDto {
  note?: string;
}

/**
 * 内部重建的返回值：HTTP 契约（`RebuildChunksResultDto`）的**超集**，
 * 只多两个内部字段，供 KB 写面记审计 / 判断是否需要真的回写分块。
 * `rebuildChunks` 对外仍只返回契约里的三个字段。
 */
export interface KbChunkRebuildOutcome extends RebuildChunksResultDto {
  /** 文档原文长度（审计用，不记正文）。 */
  contentLength: number;
  /** 是否真的写了库（原文未变时为 false，分块未动）。 */
  written: boolean;
}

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

  /**
   * 对外重建入口：先可见性校验（owner 或 ADMIN）再写。
   *
   * 校验与审计留在本方法（对外行为不变），真正的 DELETE/INSERT 收口到
   * `rebuildChunksInternal`，让 KB 写面能在落库成功后复用同一份实现。
   */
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

    const outcome = await this.rebuildChunksInternal(docId);
    await this.writeAudit({
      subject: userSubject(user),
      action: "kb_retrieval.chunks_rebuilt",
      resourceId: docId,
      detail: {
        docId,
        chunkCount: outcome.chunkCount,
        contentLength: outcome.contentLength,
      },
    });
    return {
      docId,
      chunkCount: outcome.chunkCount,
      chunks: outcome.chunks,
    };
  }

  /**
   * 内部重建（**不做用户校验**）：按 docId 读文档原文并重写分块。
   *
   * 调用方只有两类：本服务已过校验的 `rebuildChunks`，以及 KB 写面
   * （`KbDocService` / `KbIngestService`）在自己落库成功后经
   * `kb-chunks.autosync` 触发的维护 —— 后者的授权口径是「文档写成功了」，
   * 不再重复判 owner（判了也只会误伤 ADMIN/ACL 路径）。
   *
   * 原文未变时分块不重写（`written=false`），chunk id 与 ordinal 保持稳定。
   */
  async rebuildChunksInternal(docId: string): Promise<KbChunkRebuildOutcome> {
    const doc = await this.loadDocRow(docId);
    if (!doc || doc.archivedAt) {
      throw this.appError("KB_RETRIEVAL_NOT_FOUND", { docId });
    }

    const { chunkCount, written, pieces } = await writeDocChunks(
      this.dataSource,
      docId,
      doc.content,
    );
    const anchors: KbChunkAnchorDto[] = pieces.map((piece) => ({
      ordinal: piece.ordinal,
      startOffset: piece.startOffset,
      endOffset: piece.endOffset,
    }));
    return {
      docId,
      chunkCount,
      chunks: anchors,
      contentLength: doc.content.length,
      written,
    };
  }

  /* ─────────────────────────── 读面 ─────────────────────────── */

  /**
   * 关键词检索：返回带编号的引用卡片（仅**主体可见**文档）。
   *
   * C04：旧签名保留为重载——AuthUser 入参由 toRetrievalSubject 包成
   * { kind: "user" }，现有 controller / 调用方零改动且行为不变。
   */
  async query(
    user: AuthUser,
    dto: KbRetrievalQueryDto,
    options?: KbRetrievalQueryOptions,
  ): Promise<KbRetrievalQueryOutcome>;
  async query(
    subject: RetrievalSubject,
    dto: KbRetrievalQueryDto,
    options?: KbRetrievalQueryOptions,
  ): Promise<KbRetrievalQueryOutcome>;
  async query(
    subjectOrUser: AuthUser | RetrievalSubject,
    dto: KbRetrievalQueryDto,
    options?: KbRetrievalQueryOptions,
  ): Promise<KbRetrievalQueryOutcome> {
    const subject = toRetrievalSubject(subjectOrUser);
    const { citations, detail, note } = await this.retrieve(
      subject,
      dto,
      options,
    );
    await this.writeAudit({
      subject,
      action: "kb_retrieval.query",
      resourceId: citations[0]?.docId ?? undefined,
      detail: note ? { ...detail, note } : detail,
    });
    return note ? { citations, note } : { citations };
  }

  /**
   * 溯源问答：命中时仅拼接命中片段并附 `[n]` 编号（不引入片段外事实）；
   * 无命中时固定 `grounded=false, citations=[], answer="未找到可引用的知识内容"`。
   */
  async answer(
    user: AuthUser,
    dto: KbRetrievalQueryDto,
  ): Promise<KbRetrievalAnswerOutcome>;
  async answer(
    subject: RetrievalSubject,
    dto: KbRetrievalQueryDto,
  ): Promise<KbRetrievalAnswerOutcome>;
  async answer(
    subjectOrUser: AuthUser | RetrievalSubject,
    dto: KbRetrievalQueryDto,
  ): Promise<KbRetrievalAnswerOutcome> {
    const subject = toRetrievalSubject(subjectOrUser);
    const { citations, detail, note } = await this.retrieve(subject, dto);
    await this.writeAudit({
      subject,
      action: "kb_retrieval.answer",
      resourceId: citations[0]?.docId ?? undefined,
      detail: {
        ...detail,
        grounded: citations.length > 0,
        ...(note ? { note } : {}),
      },
    });
    if (citations.length === 0) {
      return {
        answer: KB_RETRIEVAL_NO_GROUNDING_ANSWER,
        citations: [],
        grounded: false,
        ...(note ? { note } : {}),
      };
    }
    const answer = citations
      .map((c) => `[${c.citationNo}] ${c.snippet}`)
      .join("\n");
    return { answer, citations, grounded: true };
  }

  /* ─────────────────────────── 内部 ─────────────────────────── */

  private async retrieve(
    subject: RetrievalSubject,
    dto: KbRetrievalQueryDto,
    options?: KbRetrievalQueryOptions,
  ): Promise<{
    citations: KbRetrievalCitationOutcome[];
    detail: Record<string, unknown>;
    /** 仅 fail-closed（员工主体无 owner）时有值。 */
    note?: string;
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

    // C04：主体 → 可见性身份。员工主体无 owner 时**不查库**直接空结果，并把
    // 可读原因交给调用方（工具层据此给模型 note）。上面的参数校验先于本闸门，
    // 所以「参数非法」在任何主体下都是同一个错误码，不会被 fail-closed 掩盖。
    const visibility = this.resolveVisibility(subject);
    if (!visibility) {
      return {
        citations: [],
        detail: {
          queryLength: queryText.length,
          termCount: terms.length,
          docIdsCount: docIds ? docIds.length : null,
          limit,
          citationCount: 0,
          subjectKind: subject.kind,
        },
        note: EMPLOYEE_NO_OWNER_REASON,
      };
    }
    const { userId, isAdmin } = visibility;
    const projectIds = isAdmin ? [] : await this.getProjectIds(userId);
    const params: unknown[] = [];
    const bind = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };

    const visibilityClauses = [
      `d."visibility" = 'authenticated'`,
      `d."ownerUserId" = ${bind(userId)}`,
      `d."aclUserIds" @> CAST(${bind(JSON.stringify([userId]))} AS jsonb)`,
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
      `d."title" AS "title", d."sensitivity" AS "sensitivity", ` +
      `d."reviewedAt" AS "reviewedAt", d."updatedAt" AS "updatedAt" ` +
      `FROM "kb_doc_chunks" c ` +
      `INNER JOIN "kb_docs" d ON d."id" = c."docId" ` +
      `WHERE ${whereParts.join(" AND ")} ` +
      `ORDER BY c."docId" ASC, c."ordinal" ASC ` +
      `LIMIT ${CANDIDATE_ROW_CAP}`;

    const rows = (await this.dataSource.query(sql, params)) as CandidateRow[];
    const now = new Date();
    const scored = (Array.isArray(rows) ? rows : [])
      .map((row) => {
        const text = String(row.text ?? "");
        const title = String(row.title ?? "");
        // 命中判据用**原始分**：降权系数恒 > 0，只影响排序与展示分数，
        // 绝不让「未复审」把一条本来命中的结果变成未命中。
        const rawScore = scoreChunk(text, title, terms);
        const decay = reviewDecayFactor(row.reviewedAt, row.updatedAt, now);
        return {
          row,
          text,
          rawScore,
          score: rawScore * decay,
          decayed: decay < 1,
        };
      })
      .filter((item) => item.rawScore > 0)
      .sort(
        (a, b) =>
          b.score - a.score ||
          Number(a.row.ordinal) - Number(b.row.ordinal) ||
          String(a.row.chunkId).localeCompare(String(b.row.chunkId)),
      )
      .slice(0, limit);

    // 密级只在显式开启时进引用卡片（HTTP 面不传，响应体逐字节不变）。
    const withSensitivity = options?.withSensitivity === true;
    const citations: KbRetrievalCitationOutcome[] = scored.map((item, idx) => ({
      citationNo: idx + 1,
      docId: String(item.row.docId),
      title: String(item.row.title ?? ""),
      chunkId: String(item.row.chunkId),
      ordinal: Number(item.row.ordinal),
      snippet: makeSnippet(item.text, terms),
      startOffset: Number(item.row.startOffset),
      endOffset: Number(item.row.endOffset),
      score: item.score,
      ...(withSensitivity
        ? { sensitivity: normalizeKbDocSensitivity(item.row.sensitivity) }
        : {}),
    }));

    return {
      citations,
      detail: {
        queryLength: queryText.length,
        termCount: terms.length,
        docIdsCount: docIds ? docIds.length : null,
        limit,
        citationCount: citations.length,
        /** 本轮被「未复审且长期未改」降权的命中条数（证据，不记正文）。 */
        unreviewedDecayed: scored.filter((item) => item.decayed).length,
      },
    };
  }

  /**
   * 主体 → 可见性身份（userId + 是否 ADMIN）。null = 主体不可证明，调用方 fail-closed。
   *
   * 口径（C04）：
   *  - user 主体**逐字保留原行为**：role === ADMIN ⇒ visibilitySql = TRUE；
   *  - employee 主体恒非 ADMIN——这里**不查 users.role**，也不读会话里自述的
   *    owner，owner 只认调用方在服务端解析出来的 ownerUserId（正整数）；
   *    缺失/非法 ⇒ null ⇒ 空结果 + EMPLOYEE_NO_OWNER_REASON，绝不退化成全库。
   */
  private resolveVisibility(
    subject: RetrievalSubject,
  ): { userId: number; isAdmin: boolean } | null {
    const userId = subjectUserId(subject);
    if (userId === null) return null;
    return { userId, isAdmin: subjectIsAdmin(subject) };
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
    subject: RetrievalSubject;
    action: string;
    resourceId?: string;
    detail: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    const identity = subjectAuditIdentity(payload.subject);
    try {
      await this.audit.log({
        userId: identity.userId,
        username: identity.username,
        action: payload.action,
        resource: "kb-retrieval",
        resourceId: payload.resourceId,
        detail: this.auditSubjectDetail(payload.subject, payload.detail),
      });
    } catch (err: unknown) {
      this.logger.warn(
        `kb-retrieval audit write failed (fail-open): action=${payload.action} ` +
          `err=${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** 员工主体的审计 detail 额外记主体来源，便于区分「谁读的 / 代谁读的」。 */
  private auditSubjectDetail(
    subject: RetrievalSubject,
    detail: Record<string, unknown>,
  ): Record<string, unknown> {
    if (subject.kind !== "employee") return detail;
    return {
      ...detail,
      subjectKind: "employee",
      employeeId: subject.employeeId,
    };
  }
}
