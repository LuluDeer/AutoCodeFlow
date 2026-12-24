import { createHash } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, In, Repository } from "typeorm";

import { AuditService } from "../audit/audit.service";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { KB_COMMENT_ANNOTATION_CODES } from "../../common/errors/catalog/kb-comment-annotations-codes";
import { KbComment } from "./entities/kb-comment.entity";
import { KbCommentAnnotation } from "./entities/kb-comment-annotation.entity";
import {
  KbCommentAnnotationItemDto,
  KbCommentAnnotationListDto,
  KbCommentAnnotationSummaryDto,
  KbCommentAnnotationValidateDto,
  ListKbCommentAnnotationsQueryDto,
  ValidateKbCommentAnnotationDto,
} from "./dto/kb-comment-annotation.dto";

/** 锚点上限（与 `kb_comments.anchor` 列宽 varchar(500) 同口径）。 */
const ANCHOR_MAX = 500;

/** 未解决评论超过该天数即视为需要关注（7 天）。 */
const STALE_OPEN_DAYS = 7;
const STALE_OPEN_MS = STALE_OPEN_DAYS * 24 * 60 * 60 * 1000;

/** 与 `KbCommentsError` 同形的分片业务异常（`errorCode` / `message` / `params`）。 */
class KbCommentAnnotationsError extends Error {
  readonly errorCode: string;
  readonly status: number;
  readonly params: Record<string, unknown> | null;

  constructor(
    code: keyof typeof KB_COMMENT_ANNOTATION_CODES,
    params?: Record<string, unknown> | null,
  ) {
    const def = KB_COMMENT_ANNOTATION_CODES[code];
    const message = def.zh.replace(/\{\{(\w+)\}\}/g, (_match, key: string) =>
      params && key in params ? String(params[key]) : `{{${key}}}`,
    );
    super(message);
    this.errorCode = code;
    this.status = def.status;
    this.params = params ?? null;
  }
}

/** 计算锚点文本 sha256（64 位小写十六进制，先 trim 与服务层同口径）。 */
export function hashAnchor(anchor: string): string {
  return createHash("sha256").update(anchor.trim(), "utf8").digest("hex");
}

/**
 * 知识库文档批注锚点复核服务（W9-7 / R46）。
 *
 * 借「按当前文档正文复核引用是否仍存在 + 未解决优先排序」的思路：
 *  - `list` 按 `status='open'` 在前、再按 `createdAt DESC` 排序（结果稳定，
 *    不依赖 SQL `CASE` 兼容层），每条附 `anchorValid` / `anchorHash` /
 *    `needsAttention`；无锚点评论视为锚点有效；
 *  - `validate` 给出 `docContent` 时用条件写更新对应 `(commentId, anchorHash)`
 *    行的 `valid` / `invalidatedAt`；未给正文只返回当前记录状态；
 *  - `summary` 聚合批注健康度：`total / open / resolved / staleAnchors /
 *    needsAttention`。
 *
 * 审计走 `@Optional()` AuditService（fail-open），action
 * `kb_comment_annotation.validate`、resource `kb_comment_annotation`。
 */
@Injectable()
export class KbCommentAnnotationsService {
  private readonly logger = new Logger(KbCommentAnnotationsService.name);

  constructor(
    @InjectRepository(KbComment)
    private readonly comments: Repository<KbComment>,
    @InjectRepository(KbCommentAnnotation)
    private readonly annotations: Repository<KbCommentAnnotation>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /** 未解决优先列表（open 在前，各组内 createdAt DESC）。 */
  async list(
    query: ListKbCommentAnnotationsQueryDto,
  ): Promise<KbCommentAnnotationListDto> {
    const docId = (query.docId ?? "").trim();
    if (!docId) {
      throw new KbCommentAnnotationsError(
        "KB_COMMENT_ANNOTATION_DOC_NOT_FOUND",
        { docId: "" },
      );
    }
    await this.assertDocExists(docId);

    const rows = await this.comments.find({
      where: { docId },
      order: { createdAt: "DESC", id: "DESC" },
    });
    const visible = query.includeResolved
      ? rows
      : rows.filter((row) => row.status === "open");
    const anchors = await this.loadAnchorIndex(visible.map((row) => row.id));
    const now = Date.now();

    const items: KbCommentAnnotationItemDto[] = visible
      .map((row) => {
        const anchor = (row.anchor ?? "").trim();
        const anchorHash = anchor ? hashAnchor(anchor) : null;
        const record = anchorHash ? anchors.get(anchorHash) : undefined;
        const anchorValid = anchor ? (record?.valid ?? true) : true;
        const needsAttention =
          row.status === "open" &&
          (!anchorValid ||
            now - new Date(row.createdAt).getTime() >= STALE_OPEN_MS);
        return {
          id: row.id,
          docId: row.docId,
          authorUserId: row.authorUserId,
          content: row.content,
          anchor: row.anchor ?? null,
          status: row.status,
          createdAt: row.createdAt,
          anchorValid,
          anchorHash,
          needsAttention,
        };
      })
      .sort((a, b) => {
        const openDiff =
          Number(b.status === "open") - Number(a.status === "open");
        if (openDiff !== 0) return openDiff;
        const timeDiff =
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
        return timeDiff !== 0 ? timeDiff : b.id.localeCompare(a.id);
      });

    return { items, total: items.length };
  }

  /** 批注健康度统计（total / open / resolved / staleAnchors / needsAttention）。 */
  async summary(docIdRaw: string): Promise<KbCommentAnnotationSummaryDto> {
    const docId = (docIdRaw ?? "").trim();
    if (!docId) {
      throw new KbCommentAnnotationsError(
        "KB_COMMENT_ANNOTATION_DOC_NOT_FOUND",
        { docId: "" },
      );
    }
    await this.assertDocExists(docId);

    const rows = await this.comments.find({
      where: { docId },
      select: {
        id: true,
        anchor: true,
        status: true,
        createdAt: true,
      },
    });
    const anchors = await this.loadAnchorIndex(rows.map((row) => row.id));
    const now = Date.now();

    let open = 0;
    let resolved = 0;
    let staleAnchors = 0;
    let needsAttention = 0;
    for (const row of rows) {
      if (row.status === "resolved") resolved += 1;
      else if (row.status === "open") open += 1;

      const anchor = (row.anchor ?? "").trim();
      const anchorHash = anchor ? hashAnchor(anchor) : null;
      const anchorValid = anchorHash
        ? (anchors.get(anchorHash)?.valid ?? true)
        : true;
      if (!anchorValid) staleAnchors += 1;
      if (
        row.status === "open" &&
        (!anchorValid ||
          now - new Date(row.createdAt).getTime() >= STALE_OPEN_MS)
      ) {
        needsAttention += 1;
      }
    }
    return {
      total: rows.length,
      open,
      resolved,
      staleAnchors,
      needsAttention,
    };
  }

  /**
   * 依据当前文档正文复核评论锚点。
   *
   * 给出 `docContent` 时：命中则条件写 `valid=true, invalidatedAt=null`；
   * 未命中则条件写 `valid=false, invalidatedAt=now`。未给正文时按既有记录返回。
   * 无锚点评论或锚点为空 / 超长返回 `KB_COMMENT_ANNOTATION_INVALID_ANCHOR`。
   */
  async validate(
    user: AuthUser,
    commentIdRaw: string,
    dto: ValidateKbCommentAnnotationDto,
  ): Promise<KbCommentAnnotationValidateDto> {
    const commentId = (commentIdRaw ?? "").trim();
    const comment = await this.comments.findOne({ where: { id: commentId } });
    if (!comment) {
      throw new KbCommentAnnotationsError("KB_COMMENT_ANNOTATION_NOT_FOUND", {
        commentId,
      });
    }

    const anchor = (comment.anchor ?? "").trim();
    if (!anchor || anchor.length > ANCHOR_MAX) {
      throw new KbCommentAnnotationsError(
        "KB_COMMENT_ANNOTATION_INVALID_ANCHOR",
        { commentId },
      );
    }
    const anchorHash = hashAnchor(anchor);

    let record = await this.annotations.findOne({
      where: { commentId, anchorHash },
    });
    if (!record && dto.docContent === undefined) {
      throw new KbCommentAnnotationsError("KB_COMMENT_ANNOTATION_NOT_FOUND", {
        commentId,
      });
    }

    let valid = record?.valid ?? true;
    if (dto.docContent !== undefined) {
      valid = dto.docContent.includes(anchor);
      const now = new Date();
      const patch: Partial<KbCommentAnnotation> = {
        valid,
        invalidatedAt: valid ? null : now,
        updatedAt: now,
      };
      if (record) {
        // 条件写：同一 (commentId, anchorHash) 只更新对应指纹行，避免并发覆盖。
        const res = await this.annotations.update(
          { commentId, anchorHash },
          patch,
        );
        if ((res.affected ?? 0) === 0) {
          throw new KbCommentAnnotationsError(
            "KB_COMMENT_ANNOTATION_NOT_FOUND",
            { commentId },
          );
        }
      } else {
        record = await this.annotations.save({
          docId: comment.docId,
          commentId,
          anchor,
          anchorHash,
          ...patch,
        });
      }
    }

    await this.writeAudit(user, commentId, {
      docId: comment.docId,
      valid,
      anchorHash,
      checked: dto.docContent !== undefined,
    });
    return { commentId, valid, anchor, anchorHash };
  }

  // ── 内部 ──────────────────────────────────────────────────────────────

  /** 一次取回文档涉及的所有批注行，按 anchorHash 归并。 */
  private async loadAnchorIndex(
    commentIds: string[],
  ): Promise<Map<string, KbCommentAnnotation>> {
    const index = new Map<string, KbCommentAnnotation>();
    if (commentIds.length === 0) return index;
    const docs = await this.annotations.find({
      where: { commentId: In(commentIds) },
    });
    for (const row of docs) {
      const existing = index.get(row.anchorHash);
      if (
        !existing ||
        new Date(row.createdAt).getTime() >=
          new Date(existing.createdAt).getTime()
      ) {
        index.set(row.anchorHash, row);
      }
    }
    return index;
  }

  /** 文档存在性校验：参数化 SQL 查 kb_docs，不复制 KB ACL 细节。 */
  private async assertDocExists(docId: string): Promise<void> {
    const rows = await this.dataSource.query<Array<{ id: string }>>(
      'SELECT "id" FROM "kb_docs" WHERE "id" = $1',
      [docId],
    );
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new KbCommentAnnotationsError(
        "KB_COMMENT_ANNOTATION_DOC_NOT_FOUND",
        { docId },
      );
    }
  }

  private async writeAudit(
    user: AuthUser,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action: "kb_comment_annotation.validate",
        resource: "kb_comment_annotation",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err) {
      this.logger.warn(
        "audit kb_comment_annotation.validate failed (fail-open): " +
          String(err),
      );
    }
  }
}
