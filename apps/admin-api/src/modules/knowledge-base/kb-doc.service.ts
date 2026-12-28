import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Brackets, DataSource, Repository, SelectQueryBuilder } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AuditService, type AuditLogPayload } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import { type CreateKbDocDto, type UpdateKbDocDto } from "./dto/kb-doc.dto";
import { KbDoc, type KbDocVisibility } from "./entities/kb-doc.entity";
import { KbDocVersion } from "./entities/kb-doc-version.entity";
import {
  tryClearDocChunks,
  trySyncDocChunks,
  type ChunkSyncOutcome,
} from "./kb-chunks.autosync";

/** 列表行（响应 DTO 同形，service 层直接返回实体行做映射）。 */
export type KbDocRow = KbDoc;

export interface KbDocPage {
  data: KbDocRow[];
  total: number;
  page: number;
  pageSize: number;
}

/** LIKE 元字符转义（先 `\` 再 `%`/`_`，顺序不能反）。与 memory/audit 同口径。 */
export function escapeLikePattern(input: string): string {
  return input.replace(/\\/g, "\\\\").replace(/[%_]/g, "\\$&");
}

/**
 * 团队知识库 / 业务手册服务（R40-S4 KB Docs）。
 *
 * ## 可见性模型（谓词必须进 SQL WHERE，不先召回再内存过滤）
 *
 * 非归档文档，当前主体可见当且仅当满足其一：
 *   · ADMIN 角色（全部可见）；
 *   · `visibility = 'authenticated'`（全员登录可见）；
 *   · `ownerUserId = 当前用户`（作者）；
 *   · `aclUserIds` 包含当前用户（jsonb `@>`，参数化绑定，不拼接 uid）；
 *   · `visibility = 'project'` 且 `projectId` 落在当前用户所属项目 id 集内。
 *
 * 项目成员判定只读 `project_members` 表，不引入第二套成员体系。
 *
 * ## 乐观锁与快照
 *
 * 编辑走 `id + version` 条件更新；0 行即 409 版本冲突。正文/标题/目录/标签
 * 实质修改后，在**同一事务**内插一条 `kb_doc_versions` 快照（version+1）；
 * 恢复历史版本只生成新快照，不篡改既有历史行。
 */
@Injectable()
export class KbDocService {
  private readonly logger = new Logger(KbDocService.name);

  constructor(
    @InjectRepository(KbDoc)
    private readonly repo: Repository<KbDoc>,
    @InjectRepository(KbDocVersion)
    private readonly versionRepo: Repository<KbDocVersion>,
    private readonly dataSource: DataSource,
    // 审计旁路：standalone 单测/裁剪装配没有 AuditModule 时为 null；
    // 生产由 @Global() 的 AuditModule 提供。绝不能为了审计阻断知识库读写。
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /* ─────────────────────────── 读面 ─────────────────────────── */

  /** 分页列表：关键词 / 目录 / 标签 / 可见范围过滤，可见性谓词进 SQL WHERE。 */
  async list(
    user: { id: number; role: UserRole },
    query: {
      keyword?: string;
      folder?: string;
      tag?: string;
      visibility?: KbDocVisibility;
      page: number;
      pageSize: number;
    },
  ): Promise<KbDocPage> {
    const safePage = clampPage(query.page);
    const safePageSize = clampPageSize(query.pageSize);
    const isAdmin = user.role === UserRole.ADMIN;
    const projectIds = isAdmin ? [] : await this.getProjectIds(user.id);

    const qb = this.repo
      .createQueryBuilder("doc")
      .where("doc.archivedAt IS NULL");

    if (!isAdmin) {
      this.applyVisibilityPredicate(qb, user.id, projectIds);
    }

    const keyword = query.keyword?.trim();
    if (keyword) {
      const escaped = escapeLikePattern(keyword);
      qb.andWhere(
        new Brackets((b) =>
          b
            .where("doc.title ILIKE :kw ESCAPE '\\'", { kw: `%${escaped}%` })
            .orWhere("doc.content ILIKE :kw ESCAPE '\\'", {
              kw: `%${escaped}%`,
            }),
        ),
      );
    }
    if (query.folder?.trim()) {
      qb.andWhere("doc.folder = :folder", { folder: query.folder.trim() });
    }
    if (query.tag?.trim()) {
      qb.andWhere("doc.tags @> CAST(:tagParam AS jsonb)", {
        tagParam: JSON.stringify([query.tag.trim()]),
      });
    }
    if (query.visibility) {
      qb.andWhere("doc.visibility = :visibility", {
        visibility: query.visibility,
      });
    }

    qb.orderBy("doc.updatedAt", "DESC").addOrderBy("doc.id", "DESC");
    qb.limit(safePageSize).offset((safePage - 1) * safePageSize);

    const [data, total] = await qb.getManyAndCount();
    return { data, total, page: safePage, pageSize: safePageSize };
  }

  /**
   * 导出取数：复用读面同一份可见性谓词（谓词进 SQL WHERE，不先召回再内存过滤），
   * 非归档文档按 `updatedAt DESC / id DESC`；`projectId` 可选收窄。
   */
  async exportDocs(
    user: { id: number; role: UserRole },
    projectId?: string,
  ): Promise<KbDocRow[]> {
    const isAdmin = user.role === UserRole.ADMIN;
    const projectIds = isAdmin ? [] : await this.getProjectIds(user.id);

    const qb = this.repo
      .createQueryBuilder("doc")
      .where("doc.archivedAt IS NULL");
    if (!isAdmin) {
      this.applyVisibilityPredicate(qb, user.id, projectIds);
    }
    const trimmedProjectId = projectId?.trim();
    if (trimmedProjectId) {
      qb.andWhere("doc.projectId = :projectId", {
        projectId: trimmedProjectId,
      });
    }

    qb.orderBy("doc.updatedAt", "DESC").addOrderBy("doc.id", "DESC");
    return qb.getMany();
  }

  /** 单篇详情：同样的可见性校验；不可见与不存在统一 404（防枚举）。 */
  async getById(
    id: string,
    user: { id: number; role: UserRole },
  ): Promise<KbDocRow> {
    const doc = await this.repo.findOne({ where: { id } });
    if (!doc || doc.archivedAt) {
      throw new AppError(ErrorCode.KB_DOC_NOT_FOUND, { id });
    }
    const projectIds =
      user.role !== UserRole.ADMIN && doc.visibility === "project"
        ? await this.getProjectIds(user.id)
        : [];
    if (!this.canView(doc, user, projectIds)) {
      throw new AppError(ErrorCode.KB_DOC_NOT_FOUND, { id });
    }
    return doc;
  }

  /** 历史版本列表（同文档可见性校验）。 */
  async listVersions(
    docId: string,
    user: { id: number; role: UserRole },
  ): Promise<KbDocVersion[]> {
    await this.getById(docId, user);
    return this.versionRepo.find({
      where: { docId },
      order: { version: "DESC" },
    });
  }

  /** 历史版本详情（同文档可见性校验）。 */
  async getVersion(
    docId: string,
    version: number,
    user: { id: number; role: UserRole },
  ): Promise<KbDocVersion> {
    await this.getById(docId, user);
    const snap = await this.versionRepo.findOne({
      where: { docId, version },
    });
    if (!snap) {
      throw new AppError(ErrorCode.KB_DOC_VERSION_NOT_FOUND, {
        id: docId,
        version,
      });
    }
    return snap;
  }

  /* ─────────────────────────── 写面 ─────────────────────────── */

  /** 创建文档：挂 authenticated 写守卫；project 可见性校验成员身份。 */
  async create(
    dto: CreateKbDocDto,
    user: { id: number; username?: string; role: UserRole },
  ): Promise<KbDocRow> {
    const visibility = await this.resolveVisibility(
      dto.visibility,
      dto.projectId,
      user,
    );
    const title = dto.title.trim();
    const content = dto.content;
    const folder = dto.folder?.trim() ?? "";
    const tags = normalizeTags(dto.tags);
    const aclUserIds = normalizeAcl(dto.aclUserIds);
    // 敏感级缺省为 NULL（= 存量口径，读面归一为 internal）；不替调用方猜档位。
    const sensitivity = dto.sensitivity ?? null;

    const created = await this.dataSource.transaction(async (em) => {
      const doc = em.getRepository(KbDoc).create({
        title,
        content,
        folder,
        tags,
        visibility,
        sensitivity,
        projectId: visibility === "project" ? (dto.projectId ?? null) : null,
        aclUserIds,
        ownerUserId: user.id,
        version: 1,
        updatedByUserId: user.id,
        archivedAt: null,
      });
      const saved = await em.getRepository(KbDoc).save(doc);

      await em.getRepository(KbDocVersion).save(
        em.getRepository(KbDocVersion).create({
          docId: saved.id,
          version: 1,
          title: saved.title,
          content: saved.content,
          folder: saved.folder,
          tags: saved.tags,
          savedByUserId: user.id,
        }),
      );
      return saved;
    });

    // 分块是派生索引：写面成功后再维护，失败只 warn（不回滚已提交正文）。
    const chunkSync = await this.syncChunksForDoc(created.id, created.content);

    await this.writeAudit({
      action: "kb-doc.create",
      resource: "kb-doc",
      resourceId: created.id,
      userId: user.id,
      username: user.username,
      detail: {
        docId: created.id,
        visibility,
        sensitivity: created.sensitivity,
        projectId: created.projectId,
        titleLength: created.title.length,
        contentLength: created.content.length,
        chunkSync: chunkSync.status,
      },
    });
    return created;
  }

  /**
   * 编辑文档：乐观锁 `id + version` 条件更新，同事务写新快照。
   * 仅 owner / ACL 用户 / ADMIN 可改；0 行命中版本即 409 冲突。
   */
  async update(
    id: string,
    dto: UpdateKbDocDto,
    user: { id: number; username?: string; role: UserRole },
  ): Promise<KbDocRow> {
    const existing = await this.repo.findOne({ where: { id } });
    if (!existing || existing.archivedAt) {
      throw new AppError(ErrorCode.KB_DOC_NOT_FOUND, { id });
    }
    const projectIds =
      user.role !== UserRole.ADMIN && existing.visibility === "project"
        ? await this.getProjectIds(user.id)
        : [];
    if (!this.canView(existing, user, projectIds)) {
      throw new AppError(ErrorCode.KB_DOC_NOT_FOUND, { id });
    }
    if (!this.canWrite(existing, user)) {
      throw new AppError(ErrorCode.KB_DOC_FORBIDDEN, { id });
    }

    const visibility = await this.resolveVisibility(
      dto.visibility ?? existing.visibility,
      dto.projectId ?? existing.projectId,
      user,
    );

    const title = dto.title?.trim() ?? existing.title;
    const content = dto.content ?? existing.content;
    const folder = (dto.folder?.trim() ?? existing.folder) as string;
    const tags = dto.tags ? normalizeTags(dto.tags) : existing.tags;
    const aclUserIds = dto.aclUserIds
      ? normalizeAcl(dto.aclUserIds)
      : existing.aclUserIds;
    // 未传 ⇒ 保持原值（含 NULL）；DTO 不接受 null，想清空请显式改回 internal。
    const sensitivity = dto.sensitivity ?? existing.sensitivity;

    const updated = await this.dataSource.transaction(async (em) => {
      const repo = em.getRepository(KbDoc);
      const result = await repo
        .createQueryBuilder()
        .update(KbDoc)
        .set({
          title,
          content,
          folder,
          tags,
          visibility,
          sensitivity,
          projectId:
            visibility === "project"
              ? (dto.projectId ?? existing.projectId)
              : null,
          aclUserIds,
          version: () => '"version" + 1',
          updatedByUserId: user.id,
        })
        .where("id = :id AND version = :version", { id, version: dto.version })
        .returning("*")
        .execute();

      if (!result.affected) {
        throw new AppError(ErrorCode.KB_DOC_VERSION_CONFLICT, {
          id,
          version: existing.version,
        });
      }

      const fresh = await repo.findOne({ where: { id } });
      if (!fresh) {
        throw new AppError(ErrorCode.KB_DOC_NOT_FOUND, { id });
      }

      await em.getRepository(KbDocVersion).save(
        em.getRepository(KbDocVersion).create({
          docId: fresh.id,
          version: fresh.version,
          title: fresh.title,
          content: fresh.content,
          folder: fresh.folder,
          tags: fresh.tags,
          savedByUserId: user.id,
        }),
      );
      return fresh;
    });

    recordOwnershipAssertion("kb-doc", "write");
    // 正文可能已变 ⇒ 重建分块；原文逐字未变时 writeDocChunks 自己跳过写入。
    const chunkSync = await this.syncChunksForDoc(updated.id, updated.content);
    await this.writeAudit({
      action: "kb-doc.update",
      resource: "kb-doc",
      resourceId: id,
      userId: user.id,
      username: user.username,
      detail: {
        docId: id,
        version: updated.version,
        visibility,
        sensitivity: updated.sensitivity,
        contentLength: updated.content.length,
        chunkSync: chunkSync.status,
      },
    });
    return updated;
  }

  /** 软归档：owner 或 ADMIN；条件更新 `archivedAt`。 */
  async archive(
    id: string,
    user: { id: number; username?: string; role: UserRole },
  ): Promise<KbDocRow> {
    const existing = await this.repo.findOne({ where: { id } });
    if (!existing || existing.archivedAt) {
      throw new AppError(ErrorCode.KB_DOC_NOT_FOUND, { id });
    }
    const isAdmin = user.role === UserRole.ADMIN;
    if (existing.ownerUserId !== user.id && !isAdmin) {
      throw new AppError(ErrorCode.KB_DOC_FORBIDDEN, { id });
    }

    const result = await this.repo
      .createQueryBuilder()
      .update(KbDoc)
      .set({ archivedAt: () => "now()" })
      .where("id = :id AND archivedAt IS NULL", { id })
      .execute();
    if (!result.affected) {
      throw new AppError(ErrorCode.KB_DOC_NOT_FOUND, { id });
    }
    recordOwnershipAssertion("kb-doc", "write");

    const fresh = (await this.repo.findOne({ where: { id } })) ?? existing;
    // 归档后文档不再可检索 ⇒ 分块一并清空，不留孤儿行（失败只 warn）。
    const chunkSync = await this.clearChunksForDoc(id);
    await this.writeAudit({
      action: "kb-doc.archive",
      resource: "kb-doc",
      resourceId: id,
      userId: user.id,
      username: user.username,
      detail: { docId: id, chunkSync: chunkSync.status },
    });
    return fresh;
  }

  /**
   * 恢复到指定历史版本：把快照内容写回当前文档并生成新的 version+1 快照，
   * 既有历史行不被篡改。仅 owner / ACL 用户 / ADMIN 可恢复。
   */
  async restoreVersion(
    docId: string,
    targetVersion: number,
    user: { id: number; username?: string; role: UserRole },
  ): Promise<KbDocRow> {
    const existing = await this.repo.findOne({ where: { id: docId } });
    if (!existing || existing.archivedAt) {
      throw new AppError(ErrorCode.KB_DOC_NOT_FOUND, { id: docId });
    }
    const projectIds =
      user.role !== UserRole.ADMIN && existing.visibility === "project"
        ? await this.getProjectIds(user.id)
        : [];
    if (!this.canView(existing, user, projectIds)) {
      throw new AppError(ErrorCode.KB_DOC_NOT_FOUND, { id: docId });
    }
    if (!this.canWrite(existing, user)) {
      throw new AppError(ErrorCode.KB_DOC_FORBIDDEN, { id: docId });
    }

    const snapshot = await this.versionRepo.findOne({
      where: { docId, version: targetVersion },
    });
    if (!snapshot) {
      throw new AppError(ErrorCode.KB_DOC_RESTORE_VERSION_MISSING, {
        id: docId,
        version: targetVersion,
      });
    }

    const restored = await this.dataSource.transaction(async (em) => {
      const repo = em.getRepository(KbDoc);
      const result = await repo
        .createQueryBuilder()
        .update(KbDoc)
        .set({
          title: snapshot.title,
          content: snapshot.content,
          folder: snapshot.folder,
          tags: snapshot.tags,
          version: () => '"version" + 1',
          updatedByUserId: user.id,
        })
        .where("id = :id AND version = :version", {
          id: docId,
          version: existing.version,
        })
        .returning("*")
        .execute();
      if (!result.affected) {
        throw new AppError(ErrorCode.KB_DOC_VERSION_CONFLICT, {
          id: docId,
          version: existing.version,
        });
      }
      const fresh = await repo.findOne({ where: { id: docId } });
      if (!fresh) {
        throw new AppError(ErrorCode.KB_DOC_NOT_FOUND, { id: docId });
      }
      await em.getRepository(KbDocVersion).save(
        em.getRepository(KbDocVersion).create({
          docId: fresh.id,
          version: fresh.version,
          title: fresh.title,
          content: fresh.content,
          folder: fresh.folder,
          tags: fresh.tags,
          savedByUserId: user.id,
        }),
      );
      return fresh;
    });

    recordOwnershipAssertion("kb-doc", "write");
    // 恢复历史版本等于换了一套正文 ⇒ 分块必须跟着回到那一版。
    const chunkSync = await this.syncChunksForDoc(
      restored.id,
      restored.content,
    );
    await this.writeAudit({
      action: "kb-doc.restore",
      resource: "kb-doc",
      resourceId: docId,
      userId: user.id,
      username: user.username,
      detail: {
        docId,
        restoredFromVersion: targetVersion,
        version: restored.version,
        chunkSync: chunkSync.status,
      },
    });
    return restored;
  }

  /* ──────────────────── 分块自动维护（派生索引） ──────────────────── */

  /**
   * 落库成功后维护分块（fail-open）。
   *
   * 传 `content` 可省一次复读（create/update/restore 手里已有正文）；
   * 不传则按 docId 复读，文档已不存在 / 已归档 ⇒ `skipped`。
   * **不做用户校验**：授权已在调用点（controller 守卫 / 来源归属）完成，
   * 这里再判 owner 只会误伤 ADMIN 与 ACL 路径。
   */
  async syncChunksForDoc(
    docId: string,
    content?: string,
  ): Promise<ChunkSyncOutcome> {
    try {
      const body = content ?? (await this.loadSyncContent(docId));
      if (body === null) {
        return { docId, status: "skipped", chunkCount: 0 };
      }
      return await trySyncDocChunks(this.logger, this.dataSource, docId, body);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `kb-doc chunk autosync failed (fail-open): docId=${docId} err=${message}`,
      );
      return { docId, status: "failed", chunkCount: 0, error: message };
    }
  }

  /** 归档 / 删除时清空该文档的分块（fail-open）。 */
  async clearChunksForDoc(docId: string): Promise<ChunkSyncOutcome> {
    return tryClearDocChunks(this.logger, this.dataSource, docId);
  }

  /** 分块同步用的正文复读：缺失或已归档 ⇒ null（不写分块）。 */
  private async loadSyncContent(docId: string): Promise<string | null> {
    const doc = await this.repo.findOne({ where: { id: docId } });
    if (!doc || doc.archivedAt) return null;
    return doc.content;
  }

  /* ─────────────────────────── 内部工具 ─────────────────────────── */

  /** 当前用户所属项目 id 集（只读 `project_members`）。 */
  private async getProjectIds(userId: number): Promise<string[]> {
    const rows = (await this.repo.manager.query(
      `SELECT "projectId" FROM "project_members" WHERE "userId" = $1`,
      [userId],
    )) as { projectId: string }[];
    return rows.map((r) => r.projectId);
  }

  /** 非 ADMIN 的可见性谓词，追加到 QueryBuilder（含 archived 前置已在 where）。 */
  private applyVisibilityPredicate(
    qb: SelectQueryBuilder<KbDoc>,
    userId: number,
    projectIds: string[],
  ): void {
    qb.andWhere(
      new Brackets((b) => {
        b.where("doc.visibility = 'authenticated'")
          .orWhere("doc.ownerUserId = :uid", { uid: userId })
          .orWhere('doc."aclUserIds" @> CAST(:aclParam AS jsonb)', {
            aclParam: JSON.stringify([userId]),
          });
        // 项目集为空时省略 project 分支：避免 `IN ()` 生成非法 SQL。
        if (projectIds.length > 0) {
          b.orWhere(
            new Brackets((p) =>
              p
                .where("doc.visibility = 'project'")
                .andWhere("doc.projectId IN (:...projectIds)", { projectIds }),
            ),
          );
        }
      }),
    );
  }

  private canView(
    doc: KbDoc,
    user: { id: number; role: UserRole },
    projectIds: string[],
  ): boolean {
    if (user.role === UserRole.ADMIN) return true;
    if (doc.visibility === "authenticated") return true;
    if (doc.ownerUserId === user.id) return true;
    if (doc.aclUserIds.includes(user.id)) return true;
    if (
      doc.visibility === "project" &&
      doc.projectId &&
      projectIds.includes(doc.projectId)
    ) {
      return true;
    }
    return false;
  }

  private canWrite(doc: KbDoc, user: { id: number; role: UserRole }): boolean {
    if (user.role === UserRole.ADMIN) return true;
    if (doc.ownerUserId === user.id) return true;
    return false;
  }

  /**
   * 解析并校验可见性档位：project 必须带 projectId，且当前用户是成员或 ADMIN；
   * 其余档位清空 projectId。
   */
  private async resolveVisibility(
    visibility: KbDocVisibility,
    projectId: string | null | undefined,
    user: { id: number; role: UserRole },
  ): Promise<KbDocVisibility> {
    if (visibility === "project") {
      if (!projectId) {
        throw new AppError(ErrorCode.KB_DOC_PROJECT_REQUIRED);
      }
      const isAdmin = user.role === UserRole.ADMIN;
      if (!isAdmin) {
        const members = (await this.repo.manager.query(
          `SELECT 1 FROM "project_members" WHERE "projectId" = $1 AND "userId" = $2 LIMIT 1`,
          [projectId, user.id],
        )) as unknown[];
        if (members.length === 0) {
          throw new AppError(ErrorCode.KB_DOC_NOT_PROJECT_MEMBER, {
            projectId,
          });
        }
      }
      return "project";
    }
    // 非 project 档位：不允许携带 projectId（与既有行解耦）。
    return visibility;
  }

  /** 审计旁路：失败只 warn，不阻断已成功的业务写。 */
  private async writeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err: unknown) {
      this.logger.warn(
        `kb-doc audit write failed (fail-open): action=${payload.action} ` +
          `resourceId=${payload.resourceId ?? "-"} err=${
            err instanceof Error ? err.message : String(err)
          }`,
      );
    }
  }
}

/** 标签归一：去空白、去重、丢弃空串。 */
export function normalizeTags(tags?: string[]): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const t = typeof raw === "string" ? raw.trim() : "";
    if (t) seen.add(t);
  }
  return [...seen];
}

/** ACL 用户 id 归一：正整数、去重。 */
export function normalizeAcl(acl?: number[]): number[] {
  if (!Array.isArray(acl)) return [];
  const seen = new Set<number>();
  for (const raw of acl) {
    if (Number.isInteger(raw) && raw > 0) seen.add(raw);
  }
  return [...seen];
}
