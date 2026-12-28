import { randomBytes, randomUUID, createHash } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { IsNull, MoreThan, Not, Repository } from "typeorm";

import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import { UserRole } from "../users/entities/user.entity";
import { KbDoc } from "../knowledge-base/entities/kb-doc.entity";
import { AuditService } from "../audit/audit.service";

import { KbShareLink } from "./entities/kb-share-link.entity";
import { KbShareErrors } from "./kb-share-errors";
import {
  isValidTtlDays,
  KB_SHARE_TTL_DEFAULT_DAYS,
  KB_SHARE_TTL_MAX_DAYS,
  type KbShareCreateResponseDto,
  type KbShareListDto,
  type KbSharePublicReadDto,
  type KbShareStatus,
  type KbShareViewDto,
  type ListKbSharesQueryDto,
} from "./dto/kb-share.dto";

const DAY_MS = 24 * 60 * 60 * 1000;
const TOKEN_BYTES = 32;
const TOKEN_HEX_RE = /^[0-9a-f]{64}$/;
const PUBLIC_PATH = "/api/kb-shares/public";
const MAX_LIFETIME_MS = KB_SHARE_TTL_MAX_DAYS * DAY_MS;
/** 请求无 Host 头时的兜底源；正常请求由控制器注入 request origin。 */
const FALLBACK_ORIGIN = "http://localhost:3000";

/**
 * 知识库文档外部分享（W16-7）。
 *
 * 状态机（结构思路参照 R11/R12 的不可变快照与过期撤销状态机）：
 *  - 创建：校验源文档存在且当前用户为文档属主或 ADMIN；复制标题与正文为
 *    不可变快照，生成 32 字节随机 hex token、库内只存 sha256 哈希。
 *  - 有效期：expiresAt 默认 now+7d；TTL 调整只在未过期且未撤销时允许，
 *    `expiresAt = min(now + ttlDays, createdAt + 90d)`（总寿命不超过 90 天）。
 *  - 撤销 / 恢复：revokedAt 落瞬时即失效；仅未过期可恢复；过期与撤销在
 *    公开读面统一返回 410 `KB_SHARE_UNAVAILABLE`。
 *  - 删除：物理删除管理记录；审计留痕不删。
 */
@Injectable()
export class KbShareService {
  private readonly logger = new Logger(KbShareService.name);

  constructor(
    @InjectRepository(KbShareLink)
    private readonly links: Repository<KbShareLink>,
    @InjectRepository(KbDoc)
    private readonly docs: Repository<KbDoc>,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /** 创建分享链接；明文 token 与完整 URL 仅此一次返回。 */
  async create(
    user: AuthUser,
    docId: string,
    ttlDays?: number,
    origin?: string,
  ): Promise<KbShareCreateResponseDto> {
    const days = ttlDays ?? KB_SHARE_TTL_DEFAULT_DAYS;
    if (!isValidTtlDays(days)) throw KbShareErrors.invalidTtl();

    const doc = await this.docs.findOne({
      where: { id: docId, archivedAt: IsNull() },
    });
    if (!doc) throw KbShareErrors.notFound();
    this.assertDocOwnerOrAdmin(user, doc.ownerUserId);
    // W40-11：机密级文档禁止外部分享。分享落的是**文档正文的明文快照**，
    // 一旦发出就在本系统撤销范围之外扩散，事后撤销链接也收不回来。
    // 放在归属校验之后：非属主先拿到 403，不额外泄露文档被标了机密。
    if (doc.sensitivity === "confidential") {
      throw KbShareErrors.confidentialBlocked(doc.id);
    }

    const token = randomBytes(TOKEN_BYTES).toString("hex");
    const tokenHash = sha256Hex(token);
    const now = new Date();
    const row = this.links.create({
      id: randomUUID(),
      docId: doc.id,
      tokenHash,
      titleSnapshot: doc.title.slice(0, 255),
      contentSnapshot: doc.content,
      ttlDays: days,
      expiresAt: new Date(now.getTime() + days * DAY_MS),
      revokedAt: null,
      createdByUserId: String(user.id),
      createdAt: now,
      updatedAt: now,
    });
    await this.links.insert(row);

    await this.writeAudit(user, "kb_share.create", row.id, {
      docId: row.docId,
      ttlDays: row.ttlDays,
      expiresAt: row.expiresAt.toISOString(),
    });
    const base = (origin ?? FALLBACK_ORIGIN).replace(/\/+$/, "");
    return {
      link: toView(row, now),
      token,
      url: `${base}${PUBLIC_PATH}/${token}`,
    };
  }

  /** 分页列表：非 ADMIN 恒按 createdByUserId 收口到本人。 */
  async list(
    user: AuthUser,
    query: ListKbSharesQueryDto,
  ): Promise<KbShareListDto> {
    const page = query?.page ?? 1;
    const pageSize = query?.pageSize ?? 20;
    const where =
      user.role === UserRole.ADMIN
        ? query?.docId
          ? { docId: query.docId }
          : {}
        : query?.docId
          ? { docId: query.docId, createdByUserId: String(user.id) }
          : { createdByUserId: String(user.id) };

    const [rows, total] = await this.links.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    const now = new Date();
    return {
      items: rows.map((row) => toView(row, now)),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  /** 调整 TTL：仅未过期、未撤销；总寿命封顶 90 天。 */
  async updateTtl(
    user: AuthUser,
    id: string,
    ttlDays: number,
  ): Promise<KbShareViewDto> {
    if (!isValidTtlDays(ttlDays)) throw KbShareErrors.invalidTtl();
    const row = await this.findByIdOrThrow(id);
    await this.assertCanManage(user, row);

    const now = new Date();
    if (row.revokedAt || row.expiresAt <= now) {
      throw KbShareErrors.unavailable();
    }
    const expiresAt = new Date(
      Math.min(
        now.getTime() + ttlDays * DAY_MS,
        row.createdAt.getTime() + MAX_LIFETIME_MS,
      ),
    );
    if (expiresAt <= now) throw KbShareErrors.unavailable();

    const res = await this.links.update(
      { id: row.id, revokedAt: IsNull(), expiresAt: MoreThan(now) },
      { ttlDays, expiresAt, updatedAt: now },
    );
    if ((res.affected ?? 0) === 0) throw KbShareErrors.unavailable();

    await this.writeAudit(user, "kb_share.ttl_update", row.id, {
      docId: row.docId,
      ttlDays,
      expiresAt: expiresAt.toISOString(),
    });
    return toView({ ...row, ttlDays, expiresAt, updatedAt: now }, now);
  }

  /** 撤销：仅未过期；已撤销时幂等返回。 */
  async revoke(user: AuthUser, id: string): Promise<KbShareViewDto> {
    const row = await this.findByIdOrThrow(id);
    await this.assertCanManage(user, row);

    const now = new Date();
    if (row.revokedAt) return toView(row, now);
    if (row.expiresAt <= now) throw KbShareErrors.unavailable();

    const res = await this.links.update(
      { id: row.id, revokedAt: IsNull(), expiresAt: MoreThan(now) },
      { revokedAt: now, updatedAt: now },
    );
    if ((res.affected ?? 0) === 0) {
      const current = await this.findByIdOrThrow(id);
      if (current.revokedAt) return toView(current, now);
      throw KbShareErrors.unavailable();
    }

    await this.writeAudit(user, "kb_share.revoke", row.id, {
      docId: row.docId,
    });
    return toView({ ...row, revokedAt: now, updatedAt: now }, now);
  }

  /** 恢复：仅未过期可恢复；未撤销时幂等返回。 */
  async restore(user: AuthUser, id: string): Promise<KbShareViewDto> {
    const row = await this.findByIdOrThrow(id);
    await this.assertCanManage(user, row);

    const now = new Date();
    if (row.expiresAt <= now) throw KbShareErrors.unavailable();
    if (!row.revokedAt) return toView(row, now);

    const res = await this.links.update(
      { id: row.id, revokedAt: Not(IsNull()), expiresAt: MoreThan(now) },
      { revokedAt: null, updatedAt: now },
    );
    if ((res.affected ?? 0) === 0) throw KbShareErrors.unavailable();

    await this.writeAudit(user, "kb_share.restore", row.id, {
      docId: row.docId,
    });
    return toView({ ...row, revokedAt: null, updatedAt: now }, now);
  }

  /** 物理删除管理记录（审计留痕保留）。 */
  async remove(user: AuthUser, id: string): Promise<void> {
    const row = await this.findByIdOrThrow(id);
    await this.assertCanManage(user, row);

    const res = await this.links.delete({ id: row.id });
    if ((res.affected ?? 0) === 0) throw KbShareErrors.notFound();

    await this.writeAudit(user, "kb_share.delete", row.id, {
      docId: row.docId,
    });
  }

  /**
   * 公开读：按 sha256 哈希定位，校验过期/撤销，返回不可变快照。
   * 审计只记 linkId，绝不记正文。
   */
  async publicRead(token: string): Promise<KbSharePublicReadDto> {
    if (!TOKEN_HEX_RE.test(token ?? "")) throw KbShareErrors.notFound();
    // tokenHash 声明了 select: false（credential-column 守卫），必须显式 addSelect。
    const row = await this.links
      .createQueryBuilder("link")
      .addSelect("link.tokenHash")
      .where("link.tokenHash = :tokenHash", { tokenHash: sha256Hex(token) })
      .getOne();
    if (!row) throw KbShareErrors.notFound();
    if (row.revokedAt || row.expiresAt <= new Date()) {
      throw KbShareErrors.unavailable();
    }

    await this.writeAudit(null, "kb_share.public_read", row.id, {
      linkId: row.id,
    });
    return {
      title: row.titleSnapshot,
      content: row.contentSnapshot,
      expiresAt: row.expiresAt,
    };
  }

  private async findByIdOrThrow(id: string): Promise<KbShareLink> {
    const row = await this.links.findOne({ where: { id } });
    if (!row) throw KbShareErrors.notFound();
    return row;
  }

  private assertDocOwnerOrAdmin(user: AuthUser, ownerUserId: number): void {
    if (user.role === UserRole.ADMIN || user.id === ownerUserId) {
      recordOwnershipAssertion("kb-share", "write");
      return;
    }
    throw KbShareErrors.forbidden();
  }

  /** 链接创建者、当前文档属主或 ADMIN 可管理；成功即落 ownership 证据。 */
  private async assertCanManage(
    user: AuthUser,
    row: KbShareLink,
  ): Promise<void> {
    if (
      user.role === UserRole.ADMIN ||
      row.createdByUserId === String(user.id)
    ) {
      recordOwnershipAssertion("kb-share", "write");
      return;
    }
    const doc = await this.docs.findOne({
      where: { id: row.docId },
      select: { ownerUserId: true },
    });
    if (doc && doc.ownerUserId === user.id) {
      recordOwnershipAssertion("kb-share", "write");
      return;
    }
    throw KbShareErrors.forbidden();
  }

  private async writeAudit(
    user: AuthUser | null,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "kb_share_link",
        resourceId,
        userId: user?.id,
        username: user?.username,
        detail,
      });
    } catch (err) {
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }
}

function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function statusOf(row: KbShareLink, now: Date): KbShareStatus {
  if (row.revokedAt) return "revoked";
  if (row.expiresAt <= now) return "expired";
  return "active";
}

function toView(row: KbShareLink, now: Date): KbShareViewDto {
  return {
    id: row.id,
    docId: row.docId,
    titleSnapshot: row.titleSnapshot,
    ttlDays: row.ttlDays,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    status: statusOf(row, now),
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
