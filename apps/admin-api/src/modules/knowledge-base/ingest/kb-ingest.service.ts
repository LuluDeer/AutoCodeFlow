import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { FindOptionsWhere, Repository } from "typeorm";

import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import {
  KB_DOC_CONTENT_MAX_LENGTH,
  type CreateKbDocDto,
} from "../dto/kb-doc.dto";
import { KbDocService, type KbDocRow } from "../kb-doc.service";
import {
  DeleteKbSourceQueryDto,
  IngestPageDto,
  KbIngestResultDto,
  KbSourceListDto,
  KbSourceViewDto,
  ListKbSourcesQueryDto,
} from "./dto/kb-ingest.dto";
import { KbSource } from "./entities/kb-source.entity";
import { KbIngestFetcher } from "./kb-ingest.fetcher";
import { AppError } from "../../../common/errors/app-error";
import {
  KB_INGEST_MIN_CONTENT_CHARS,
  extractReadableText,
  sha256Hex,
} from "./kb-ingest.extract";
import { normalizeSourceUrl, ownerKeyOf } from "./kb-ingest.url";

/** 来源列表单次返回上限（来源是"我导入过的网页"，规模远小于文档本身）。 */
const SOURCE_LIST_LIMIT = 200;

/** 导入生成的文档统一带这个标签，便于在知识库里筛出来。 */
const KB_INGEST_DOC_TAG = "web-import";

/** 标题列宽（`kb_sources.title` / `kb_docs.title`）。 */
const TITLE_MAX_LENGTH = 200;

/**
 * 读稳定业务码。
 *
 * ⚠️ 不能用 `err instanceof AppError`：`AppError` 构造时按状态码把原型挂到
 * NestJS 内置异常类上（见 app-error.ts 的长注释），因此 `instanceof AppError`
 * 恒为 false。跨模块边界一律按 `errorCode` 字段识别。
 */
function codeOf(err: unknown): string | null {
  const code = (err as { errorCode?: unknown } | null)?.errorCode;
  return typeof code === "string" && code ? code : null;
}

/** 是否为本切片的业务码（KB_INGEST_*）。 */
function isIngestError(err: unknown): boolean {
  return (codeOf(err) ?? "").startsWith("KB_INGEST_");
}

/** 同步结果（service 内部形态）。 */
interface SyncOutcome {
  source: KbSource;
  docId: string | null;
  changed: boolean;
}

/**
 * W6-7：知识库网页导入服务。
 *
 * ## 数据归属
 *
 * 来源行按 `createdByUserId = 当前用户 id` 隔离，所有读 / 改 / 删都带这个谓词；
 * 越权访问他人来源统一 404（不暴露存在性）。`url` 全表唯一 ⇒ 同一 URL 只有
 * 一条来源：别人先导入过的 URL，再导入返回 403 `URL_OWNED_BY_ANOTHER_USER`
 * （用户自己输入的地址，不构成额外信息泄露）。
 *
 * ## 同步语义
 *
 * 1. 抓取 → 提取标题 / 正文（`kb-ingest.extract`）；
 * 2. 正文少于 200 字 ⇒ 来源记 `failed` 并抛 `KB_INGEST_UNSUPPORTED_CONTENT`；
 * 3. 内容指纹 = sha256(标题 + "\n" + 正文)，正文按 `kb_docs.content` 上限截断
 *    **之后再算 hash**（否则"截断前的尾部差异"会让每次同步都白新建一个版本）；
 * 4. hash 与库里一致 ⇒ **只**更新 `lastFetchedAt`，不动文档（不产生历史版本）；
 * 5. hash 变化 ⇒ 复用 `KbDocService.update` 更新既有文档（乐观锁 version），
 *    文档不存在 / 已归档则重新创建；
 * 6. 任何失败都不冒泡 500：来源行落 `failed` + `errorMessage`，再抛本切片的
 *    稳定错误码（4xx/5xx 但可读、可被前端按码翻译）。
 *
 * ## 删除语义
 *
 * 默认只删来源行，文档保留（用户可能已经在知识库里继续维护它）。
 * `purgeDoc=true` 时同时**归档**文档，且只允许 ADMIN（`archive` 的授权口径
 * 是 owner 或 ADMIN；这里额外收紧到 ADMIN，因为"删来源顺手删文档"是管理动作）。
 */
@Injectable()
export class KbIngestService {
  private readonly logger = new Logger(KbIngestService.name);

  constructor(
    @InjectRepository(KbSource)
    private readonly sources: Repository<KbSource>,
    private readonly kbDocs: KbDocService,
    private readonly fetcher: KbIngestFetcher,
    // 审计旁路：standalone 单测 / 裁剪装配没有 AuditModule 时为 null；
    // 生产由 @Global() 的 AuditModule 提供。绝不为了审计阻断导入。
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /* ─────────────────────────── 写面 ─────────────────────────── */

  /** 创建或复用来源，并立即同步抓取一次。 */
  async ingest(user: AuthUser, dto: IngestPageDto): Promise<KbIngestResultDto> {
    const url = normalizeSourceUrl(dto.url);
    const owner = ownerKeyOf(user.id);
    const requestedTitle = dto.title?.trim() || null;

    let row = await this.sources.findOne({ where: { url } });
    if (row && row.createdByUserId !== owner) {
      // 同一 URL 只保留一条来源（唯一索引），且来源按用户隔离 ⇒ 别人先占位
      // 时不能把行交出去（会泄露其 docId），直接给出稳定拒绝码。
      throw new AppError("KB_INGEST_FORBIDDEN", {
        detail: "URL_OWNED_BY_ANOTHER_USER",
      });
    }

    if (!row) {
      try {
        row = await this.sources.save(
          this.sources.create({
            url,
            title: requestedTitle,
            status: "pending",
            lastFetchedAt: null,
            contentHash: null,
            docId: null,
            errorMessage: null,
            createdByUserId: owner,
          }),
        );
      } catch (err: unknown) {
        // 并发注册同一 URL：唯一索引抢先，复读一次交给归属判定。
        const existing = await this.sources.findOne({ where: { url } });
        if (!existing) throw err;
        if (existing.createdByUserId !== owner) {
          throw new AppError("KB_INGEST_FORBIDDEN", {
            detail: "URL_OWNED_BY_ANOTHER_USER",
          });
        }
        row = existing;
      }
    }

    if (requestedTitle) row.title = requestedTitle;

    const outcome = await this.syncOrRecordFailure(row, user);
    await this.writeAudit(user, "kb_ingest.create", outcome.source.id, {
      url: outcome.source.url,
      docId: outcome.docId,
      changed: outcome.changed,
      status: outcome.source.status,
    });
    return this.toResult(outcome);
  }

  /** 重同步一个来源（内容未变时不写文档）。 */
  async resync(user: AuthUser, id: string): Promise<KbIngestResultDto> {
    const row = await this.findOwned(user, id);
    try {
      const outcome = await this.syncOrRecordFailure(row, user);
      await this.writeAudit(user, "kb_ingest.resync", outcome.source.id, {
        url: outcome.source.url,
        docId: outcome.docId,
        changed: outcome.changed,
        status: outcome.source.status,
      });
      return this.toResult(outcome);
    } catch (err: unknown) {
      // 失败已由 syncOrRecordFailure 写进来源行；这里补一条失败审计便于追因
      // （审计本身 fail-open，绝不掩盖原始错误）。
      await this.writeAudit(user, "kb_ingest.resync", row.id, {
        url: row.url,
        status: row.status,
        errorCode: codeOf(err) ?? "UNEXPECTED",
      });
      throw err;
    }
  }

  /**
   * 定时同步入口（系统身份）：按来源 id 重抓，不要求调用方是来源所有者。
   *
   * 复用 `syncOrRecordFailure` 的全部失败语义（来源落 failed + errorMessage），
   * 写文档时以来源创建者的身份调用 `KbDocService`（文档归属校验按用户 id，
   * 来源创建者即文档 owner）。不改变既有 HTTP 端点行为与错误语义。
   *
   * 返回值 `documentsUpserted`：内容指纹变化（新建 / 更新文档）记 1，未变化记 0。
   */
  async resyncById(sourceId: string): Promise<{ documentsUpserted: number }> {
    const row = await this.sources.findOne({ where: { id: sourceId } });
    if (!row) throw new AppError("KB_INGEST_NOT_FOUND", { id: sourceId });
    const actor = this.actorForSource(row);
    const outcome = await this.syncOrRecordFailure(row, actor);
    return { documentsUpserted: outcome.changed ? 1 : 0 };
  }

  /** 以来源创建者身份构造执行主体；历史脏数据（非数字 id）直接失败。 */
  private actorForSource(row: KbSource): AuthUser {
    const ownerId = Number(row.createdByUserId);
    if (!Number.isInteger(ownerId) || ownerId <= 0) {
      throw new AppError("KB_INGEST_FETCH_FAILED", {
        url: row.url,
        detail: "SOURCE_OWNER_INVALID",
      });
    }
    return {
      id: ownerId,
      username: "system",
      email: "",
      role: UserRole.USER,
      isActive: true,
    };
  }

  /** 删除来源行；`purgeDoc` 时额外归档文档（仅 ADMIN）。 */
  async remove(
    user: AuthUser,
    id: string,
    query: DeleteKbSourceQueryDto = {},
  ): Promise<void> {
    const purgeDoc = query.purgeDoc === true;
    if (purgeDoc && user.role !== UserRole.ADMIN) {
      throw new AppError("KB_INGEST_FORBIDDEN", {
        detail: "PURGE_REQUIRES_ADMIN",
      });
    }

    const row = await this.findOwned(user, id);
    await this.sources.delete({
      id: row.id,
      createdByUserId: ownerKeyOf(user.id),
    });

    if (purgeDoc && row.docId) {
      try {
        await this.kbDocs.archive(row.docId, user);
      } catch (err: unknown) {
        // 文档已归档 / 已不存在 ⇒ 目标状态已达成，不因此回滚来源删除。
        if (!this.isKbDocMissing(err)) {
          this.logger.warn(
            `kb-ingest purge archive failed (source=${row.id} doc=${row.docId}): ` +
              (err instanceof Error ? err.message : String(err)),
          );
        }
      }
    }

    await this.writeAudit(
      user,
      purgeDoc ? "kb_ingest.purge" : "kb_ingest.delete",
      row.id,
      { url: row.url, docId: row.docId, purgedDoc: purgeDoc && !!row.docId },
    );
  }

  /* ─────────────────────────── 读面 ─────────────────────────── */

  /** 当前用户的来源列表（按创建时间倒序，最多 200 条）。 */
  async list(
    user: AuthUser,
    query: ListKbSourcesQueryDto = {},
  ): Promise<KbSourceListDto> {
    const where: FindOptionsWhere<KbSource> = {
      createdByUserId: ownerKeyOf(user.id),
    };
    if (query.status) where.status = query.status;
    const rows = await this.sources.find({
      where,
      order: { createdAt: "DESC" },
      take: SOURCE_LIST_LIMIT,
    });
    return { items: rows.map((row) => this.toView(row)) };
  }

  /* ─────────────────────────── 同步核心 ─────────────────────────── */

  /**
   * 抓取 + 入库；失败时把结果写回来源行再抛稳定错误码。
   *
   * 单独成一个方法的原因：ingest 与 resync 的失败语义必须**逐字一致**
   * （都落 failed + errorMessage），两处各写一遍必然漂移。
   */
  private async syncOrRecordFailure(
    row: KbSource,
    user: AuthUser,
  ): Promise<SyncOutcome> {
    try {
      return await this.sync(row, user);
    } catch (err: unknown) {
      await this.markFailed(row, err);
      throw err;
    }
  }

  private async sync(row: KbSource, user: AuthUser): Promise<SyncOutcome> {
    const page = await this.fetcher.fetch(row.url);
    const extracted = extractReadableText(page.text);

    if (extracted.text.length < KB_INGEST_MIN_CONTENT_CHARS) {
      throw new AppError("KB_INGEST_UNSUPPORTED_CONTENT", {
        detail:
          "BODY_TOO_SHORT_" +
          extracted.text.length +
          "_LT_" +
          KB_INGEST_MIN_CONTENT_CHARS,
      });
    }

    const title = this.resolveTitle(row.title, extracted.title, page.url);
    const content = this.clampContent(extracted.text);
    const contentHash = sha256Hex(title + "\n" + content);
    const now = new Date();

    // hash 未变：只记一次抓取时间。docId / title / content 全部不动。
    // constant-time-exempt: contentHash 是对刚抓到的 title/content 自算的 sha256，与库里上次的内容哈希比对「内容变没变」；同源值，无秘密可泄
    if (row.docId && row.contentHash === contentHash) {
      row.status = "ready";
      row.lastFetchedAt = now;
      row.errorMessage = null;
      const saved = await this.sources.save(row);
      return { source: saved, docId: row.docId, changed: false };
    }

    let docId: string;
    try {
      docId = await this.writeDoc(row, user, title, content);
    } catch (err: unknown) {
      if (isIngestError(err)) throw err;
      throw new AppError("KB_INGEST_FETCH_FAILED", {
        url: page.url,
        detail: codeOf(err) ? "DOC_WRITE_" + codeOf(err) : "DOC_WRITE_FAILED",
      });
    }

    row.title = title;
    row.status = "ready";
    row.lastFetchedAt = now;
    row.errorMessage = null;
    row.contentHash = contentHash;
    row.docId = docId;
    const saved = await this.sources.save(row);
    // 落库后显式再维护一次分块：本方法写文档走的是 `kbDocs.create/update`，
    // 那条路径内部已经同步过（同内容时 `writeDocChunks` 直接跳过，不会重写）。
    // 这里显式留一个调用点，是为了让「来源侧新增写文档分支」时无法静默漏掉分块
    // 维护（r75 P0-2 的原始缺陷正是「没人调所以永远没分块」）。失败已 fail-open。
    await this.kbDocs.syncChunksForDoc(docId);
    return { source: saved, docId, changed: true };
  }

  /**
   * 写知识文档：已有文档走乐观锁更新（冲突复读一次重试），缺失 / 已归档则新建。
   *
   * 复用 `KbDocService` 而不是自己写 `kb_docs` 表：版本快照、审计、可见性
   * 校验都在那一侧，绕过去会产出没有 version 快照的"野文档"。
   */
  private async writeDoc(
    row: KbSource,
    user: AuthUser,
    title: string,
    content: string,
  ): Promise<string> {
    if (row.docId) {
      const existing = await this.tryGetDoc(row.docId, user);
      if (existing) {
        try {
          const updated = await this.kbDocs.update(
            existing.id,
            { version: existing.version, title, content },
            user,
          );
          return updated.id;
        } catch (err: unknown) {
          if (!this.isVersionConflict(err)) throw err;
          const fresh = await this.kbDocs.getById(row.docId, user);
          const updated = await this.kbDocs.update(
            fresh.id,
            { version: fresh.version, title, content },
            user,
          );
          return updated.id;
        }
      }
    }

    const dto: CreateKbDocDto = {
      title,
      content,
      folder: "",
      tags: [KB_INGEST_DOC_TAG],
      visibility: "private",
    };
    const created = await this.kbDocs.create(dto, user);
    return created.id;
  }

  /** 读既有文档；不存在 / 已归档 ⇒ null（走新建分支）。 */
  private async tryGetDoc(
    docId: string,
    user: AuthUser,
  ): Promise<KbDocRow | null> {
    try {
      return await this.kbDocs.getById(docId, user);
    } catch (err: unknown) {
      if (this.isKbDocMissing(err)) return null;
      throw err;
    }
  }

  private isKbDocMissing(err: unknown): boolean {
    return codeOf(err) === ErrorCode.KB_DOC_NOT_FOUND;
  }

  private isVersionConflict(err: unknown): boolean {
    return codeOf(err) === ErrorCode.KB_DOC_VERSION_CONFLICT;
  }

  /** 正文按 `kb_docs.content` 上限截断（截断标记占 1 字符，不越界）。 */
  private clampContent(text: string): string {
    if (text.length <= KB_DOC_CONTENT_MAX_LENGTH) return text;
    return text.slice(0, KB_DOC_CONTENT_MAX_LENGTH - 1) + "…";
  }

  /** 标题回退链：调用方指定 → 页面 `<title>` → 主机名 + 路径。 */
  private resolveTitle(
    preferred: string | null,
    pageTitle: string | null,
    url: string,
  ): string {
    const candidates = [preferred, pageTitle, this.fallbackTitle(url)];
    for (const candidate of candidates) {
      const trimmed = candidate?.trim();
      if (trimmed) return trimmed.slice(0, TITLE_MAX_LENGTH);
    }
    return url.slice(0, TITLE_MAX_LENGTH);
  }

  private fallbackTitle(url: string): string {
    try {
      const parsed = new URL(url);
      const path = parsed.pathname === "/" ? "" : parsed.pathname;
      return parsed.hostname + path;
    } catch {
      return url;
    }
  }

  /** 失败落库：failed + lastFetchedAt + errorMessage（截断到列宽，落库失败只 warn）。 */
  private async markFailed(row: KbSource, err: unknown): Promise<void> {
    const message = err instanceof Error ? err.message : String(err);
    row.status = "failed";
    row.errorMessage = message.slice(0, 500);
    row.lastFetchedAt = new Date();
    try {
      await this.sources.save(row);
    } catch (saveErr: unknown) {
      this.logger.warn(
        "kb-ingest failed-state persist error (fail-open): " +
          (saveErr instanceof Error ? saveErr.message : String(saveErr)),
      );
    }
  }

  /* ─────────────────────────── 内部工具 ─────────────────────────── */

  /** 按 id + 当前用户取来源；不存在 / 非本人一律 404（防枚举）。 */
  private async findOwned(user: AuthUser, id: string): Promise<KbSource> {
    const row = await this.sources.findOne({
      where: { id, createdByUserId: ownerKeyOf(user.id) },
    });
    if (!row) throw new AppError("KB_INGEST_NOT_FOUND", { id });
    return row;
  }

  private toResult(outcome: SyncOutcome): KbIngestResultDto {
    return {
      source: this.toView(outcome.source),
      docId: outcome.docId,
      changed: outcome.changed,
    };
  }

  private toView(row: KbSource): KbSourceViewDto {
    return {
      id: row.id,
      url: row.url,
      title: row.title,
      status: row.status,
      lastFetchedAt: row.lastFetchedAt,
      contentHash: row.contentHash,
      docId: row.docId,
      errorMessage: row.errorMessage,
      createdByUserId: row.createdByUserId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  /** 审计旁路：失败只 warn，不阻断已成功的业务写。 */
  private async writeAudit(
    user: AuthUser,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "kb_source",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `audit ${action} failed (fail-open): ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
