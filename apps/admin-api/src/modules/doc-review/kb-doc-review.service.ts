import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import {
  In,
  IsNull,
  LessThan,
  LessThanOrEqual,
  Repository,
  type FindOptionsWhere,
} from "typeorm";

import { paginate } from "../../common/dto/pagination.dto";
import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { guardedCron } from "../../common/utils/cron-guard.util";
import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { isUniqueViolation } from "../../common/utils/pg-unique-violation.util";
import { AuditService } from "../audit/audit.service";
import { KbDoc } from "../knowledge-base/entities/kb-doc.entity";
import { UserNotificationService } from "../user-notification/user-notification.service";
import { UserRole } from "../users/entities/user.entity";
import { DocReviewError } from "./kb-doc-review.errors";
import {
  KB_DOC_REVIEW_CYCLE_DAYS,
  KB_DOC_REVIEW_SNOOZE_MAX_DAYS,
  KB_DOC_REVIEW_SNOOZE_MIN_DAYS,
  KbDocReview,
} from "./entities/kb-doc-review.entity";
import type {
  EnsureKbDocReviewsDto,
  ListKbDocReviewsQueryDto,
  UpdateKbDocReviewDto,
} from "./dto/kb-doc-review.dto";
import type {
  KbDocReviewEnsureResultDto,
  KbDocReviewListDto,
  KbDocReviewStatsDto,
  KbDocReviewViewDto,
} from "./dto/kb-doc-review-response.dto";

/** 提醒静默窗口：同一记录 7 天内只提醒一次（契约「lastNotifiedAt < now-7d」）。 */
const REMINDER_SILENCE_DAYS = 7;

/** 单轮提醒扫描拾取上限（防一次 cron 打爆通知面）。 */
const REMINDER_BATCH = 200;

/** ensure 单次最多补建的文档数（余量由下一次调用收敛）。 */
const ENSURE_MAX_DOCS = 200;

/** 站内通知类型（前端按 kind + payload 本地化，不落人读文案）。 */
const DOC_REVIEW_NOTIFICATION_KIND = "doc_review_due";

const DAY_MS = 24 * 60 * 60 * 1000;

/** 以天为单位推进时间（不足一天按比例，调用方保证整数天）。 */
function addDays(base: Date, days: number): Date {
  return new Date(base.getTime() + days * DAY_MS);
}

/**
 * 知识库文档复审服务（W6-8）。
 *
 * ## 归属口径
 * - 读面：ADMIN 看全量；非 ADMIN 一律只看自己负责的记录（`ownerUserId` 谓词进
 *   SQL WHERE，不先召回再内存过滤）。`mine=true` 对 ADMIN 等价「只看我的」。
 * - 写面：改期 / 复审 / 延后仅**负责人或 ADMIN**；记录不存在 → 404，存在但非负责人
 *   → 403（`DOC_REVIEW_FORBIDDEN`）。归属校验成功即落 `recordOwnershipAssertion`
 *   证据，供 `WriteGuardEnforcementInterceptor` 核对（声明了 ownership 就必须真校验）。
 *
 * ## 状态机
 * - `pending` / `snoozed` 可复审、可延后；
 * - `reviewed`（advance=false 的终态留痕）只可再次复审或改期，**不可延后**
 *   （`DOC_REVIEW_INVALID_STATE`）；
 * - 所有状态写都用 `{ id, status }` 条件 UPDATE（ADR-026），命中 0 行即并发冲撞。
 *
 * ## 到期提醒
 * 每天 09:00 由 Leader 门禁 + `guardedCron` 扫描：`pending` 且 `dueAt <= now` 且
 * （`lastNotifiedAt` 为空或早于 now-7d），给负责人写一条站内通知并回填
 * `lastNotifiedAt`。通知失败 fail-open（warn 后继续下一条，不阻断扫描）。
 */
@Injectable()
export class KbDocReviewService {
  private readonly logger = new Logger(KbDocReviewService.name);

  constructor(
    @InjectRepository(KbDocReview)
    private readonly reviews: Repository<KbDocReview>,
    @InjectRepository(KbDoc)
    private readonly docs: Repository<KbDoc>,
    // 审计旁路：standalone 单测 / 裁剪装配没有 AuditModule 时为 null，失败不阻断业务写。
    @Optional()
    private readonly audit: AuditService | null = null,
    // 站内通知旁路：未装配时扫描只记日志，不阻断 cron。
    @Optional()
    private readonly userNotification?: UserNotificationService | null,
    // LeaderGateModule 为 @Global()；standalone 装配缺席时按 Leader 行为跑（幂等扫描）。
    @Optional()
    private readonly leaderGate?: LeaderGateService | null,
  ) {}

  /* ─────────────────────────── 读面 ─────────────────────────── */

  /** 分页列表：状态 / 本人 / 逾期过滤；非 ADMIN 强制只看自己负责的记录。 */
  async list(
    user: AuthUser,
    query: ListKbDocReviewsQueryDto,
  ): Promise<KbDocReviewListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const isAdmin = user.role === UserRole.ADMIN;

    const where: FindOptionsWhere<KbDocReview> = {};
    if (!isAdmin) {
      // 非管理员一律只看自己负责的记录；query.ownerUserId 被忽略（不接受越权探测）。
      where.ownerUserId = String(user.id);
    } else if (query.mine) {
      where.ownerUserId = String(user.id);
    } else if (query.ownerUserId?.trim()) {
      where.ownerUserId = query.ownerUserId.trim();
    }
    if (query.overdue) {
      // 逾期 = 仍是待复审且已过期；与显式 status 过滤互斥时以 overdue 为准。
      where.status = "pending";
      where.dueAt = LessThan(new Date());
    } else if (query.status) {
      where.status = query.status;
    }

    const [rows, total] = await this.reviews.findAndCount({
      where,
      order: { dueAt: "ASC", createdAt: "ASC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    const titles = await this.loadTitles(rows.map((row) => row.docId));
    return paginate(
      rows.map((row) => this.toView(row, titles)),
      total,
      page,
      pageSize,
    );
  }

  /** 管理面统计：due = pending 总数；overdue = pending 且已过期。 */
  async stats(): Promise<KbDocReviewStatsDto> {
    const now = new Date();
    const [total, due, overdue, reviewed] = await Promise.all([
      this.reviews.count(),
      this.reviews.count({ where: { status: "pending" } }),
      this.reviews.count({
        where: { status: "pending", dueAt: LessThan(now) },
      }),
      this.reviews.count({ where: { status: "reviewed" } }),
    ]);
    return { total, due, overdue, reviewed };
  }

  /* ─────────────────────────── 写面 ─────────────────────────── */

  /**
   * 为缺失复审记录的文档批量补建（ADMIN）。
   *
   * 归属：负责人取文档创建者（`kb_docs.ownerUserId`，非空列）；`dueAt` 默认
   * now+90d。幂等由唯一索引 `uq_kb_doc_reviews_doc` 兜底——
   * 并发插入撞 23505 计入 skipped，不抛错。
   */
  async ensure(
    user: AuthUser,
    dto: EnsureKbDocReviewsDto,
  ): Promise<KbDocReviewEnsureResultDto> {
    const wanted = dto.docIds?.length ? [...new Set(dto.docIds)] : null;
    const docs = wanted
      ? await this.docs.find({
          where: { id: In(wanted), archivedAt: IsNull() },
        })
      : await this.docs.find({
          where: { archivedAt: IsNull() },
          order: { createdAt: "ASC" },
          take: ENSURE_MAX_DOCS,
        });

    if (wanted && docs.length !== wanted.length) {
      const found = new Set(docs.map((doc) => doc.id));
      const missing = wanted.find((id) => !found.has(id));
      throw new DocReviewError("DOC_REVIEW_DOC_MISSING", { docId: missing });
    }
    if (docs.length === 0) return { created: 0, skipped: 0 };

    const existing = await this.reviews.find({
      where: { docId: In(docs.map((doc) => doc.id)) },
      select: { docId: true },
    });
    const covered = new Set(existing.map((row) => row.docId));
    const dueAt = addDays(new Date(), KB_DOC_REVIEW_CYCLE_DAYS);

    let created = 0;
    let skipped = 0;
    for (const doc of docs) {
      if (covered.has(doc.id)) {
        skipped += 1;
        continue;
      }
      try {
        await this.reviews.insert(
          this.reviews.create({
            docId: doc.id,
            ownerUserId: String(doc.ownerUserId),
            dueAt,
            status: "pending",
            lastReviewedAt: null,
            lastNotifiedAt: null,
            notes: null,
            createdByUserId: String(user.id),
          }),
        );
        created += 1;
      } catch (err) {
        if (isUniqueViolation(err)) {
          // 并发窗口下另一实例先插入：按幂等跳过，不阻断整批。
          skipped += 1;
          continue;
        }
        throw err;
      }
    }

    await this.writeAudit(user, "doc_review.ensure", "batch", {
      created,
      skipped,
    });
    return { created, skipped };
  }

  /** 负责人或 ADMIN 调整到期时间 / 负责人 / 备注。 */
  async update(
    user: AuthUser,
    id: string,
    dto: UpdateKbDocReviewDto,
  ): Promise<KbDocReviewViewDto> {
    const row = await this.findByIdOrThrow(id);
    this.assertOwnerOrAdmin(user, row);

    const patch: Partial<KbDocReview> = {};
    if (dto.dueAt !== undefined) {
      // 格式合法性已由 DTO 的 @IsISO8601() 在入口拒绝，这里只做转换。
      patch.dueAt = new Date(dto.dueAt);
    }
    if (dto.ownerUserId !== undefined) {
      patch.ownerUserId = dto.ownerUserId.trim();
    }
    if (dto.notes !== undefined) {
      patch.notes = dto.notes.trim() || null;
    }

    if (Object.keys(patch).length === 0) {
      return this.toView(row, await this.loadTitles([row.docId]));
    }

    // 条件谓词带旧 ownerUserId：改派与并发写互斥，不会把别人刚改的属主盖回去。
    await this.reviews.update(
      { id: row.id, ownerUserId: row.ownerUserId },
      patch,
    );
    // 命中 0 行有两种成因：① 并发改派（回读到的是他人刚改的新属主，如实返回）；
    // ② 并发删除（回读为空 ⇒ 与从未存在同形 404，绝不返回陈旧快照）。
    const updated = await this.reviews.findOne({ where: { id: row.id } });
    if (!updated)
      throw new DocReviewError("DOC_REVIEW_NOT_FOUND", { id: row.id });
    await this.writeAudit(user, "doc_review.update", row.id, {
      fields: Object.keys(dto),
    });
    return this.toView(updated, await this.loadTitles([row.docId]));
  }

  /**
   * 标记已复审。
   *
   * `advance=true`（默认）：`dueAt` 推进 now+90d 并回到 `pending`（周期滚动）；
   * `advance=false`：保留当前 `dueAt` 并落 `reviewed` 终态留痕。
   */
  async review(
    user: AuthUser,
    id: string,
    advance = true,
  ): Promise<KbDocReviewViewDto> {
    const row = await this.findByIdOrThrow(id);
    this.assertOwnerOrAdmin(user, row);

    const now = new Date();
    const patch: Partial<KbDocReview> = { lastReviewedAt: now };
    if (advance) {
      patch.status = "pending";
      patch.dueAt = addDays(now, KB_DOC_REVIEW_CYCLE_DAYS);
    } else {
      patch.status = "reviewed";
    }
    await this.applyConditionalUpdate(row, patch);
    // W40-11（X-20）：复审通过即回写文档级 reviewed_at —— 它是检索侧「未复审
    // 降权」的唯一事实源。advance 的两种取值都算人工确认过，故都在这里写。
    await this.markDocReviewed(row.docId, now);

    const updated = await this.reviews.findOne({ where: { id: row.id } });
    await this.writeAudit(user, "doc_review.review", row.id, {
      advance,
      status: patch.status,
      dueAt: patch.dueAt ?? row.dueAt,
    });
    return this.toView(updated ?? row, await this.loadTitles([row.docId]));
  }

  /** 延后 1~90 天：状态置 `snoozed`，`dueAt += days`。已复审记录不可延后。 */
  async snooze(
    user: AuthUser,
    id: string,
    days: number,
  ): Promise<KbDocReviewViewDto> {
    if (
      !Number.isInteger(days) ||
      days < KB_DOC_REVIEW_SNOOZE_MIN_DAYS ||
      days > KB_DOC_REVIEW_SNOOZE_MAX_DAYS
    ) {
      throw new DocReviewError("DOC_REVIEW_INVALID_DAYS", { days });
    }
    const row = await this.findByIdOrThrow(id);
    this.assertOwnerOrAdmin(user, row);
    if (row.status === "reviewed") {
      throw new DocReviewError("DOC_REVIEW_INVALID_STATE", {
        status: row.status,
      });
    }

    await this.applyConditionalUpdate(row, {
      status: "snoozed",
      dueAt: addDays(row.dueAt, days),
    });
    const updated = await this.reviews.findOne({ where: { id: row.id } });
    await this.writeAudit(user, "doc_review.snooze", row.id, { days });
    return this.toView(updated ?? row, await this.loadTitles([row.docId]));
  }

  /* ─────────────────────── 到期提醒（cron） ─────────────────────── */

  /** 每天 09:00：Leader 门禁 + 异常闸；轮次内不抛未处理 rejection。 */
  @Cron("0 9 * * *")
  async dailyReminderTick(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) {
      this.logger.debug("doc review reminder skipped: not the cron leader");
      return;
    }
    await guardedCron("doc-review.dailyReminder", this.logger, () =>
      this.runDueReminders(new Date()),
    );
  }

  /** 扫描主体（抽离便于单测；返回本轮成功通知条数）。 */
  async runDueReminders(now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - REMINDER_SILENCE_DAYS * DAY_MS);
    const base = {
      status: "pending" as const,
      dueAt: LessThanOrEqual(now),
    };
    const rows = await this.reviews.find({
      where: [
        { ...base, lastNotifiedAt: IsNull() },
        { ...base, lastNotifiedAt: LessThan(cutoff) },
      ],
      order: { dueAt: "ASC" },
      take: REMINDER_BATCH,
    });
    if (rows.length === 0) return 0;

    // 通知通道缺席时**不写 lastNotifiedAt**：静默窗口只应记录「真的提醒过」，
    // 否则装配恢复后这些记录会被当成已提醒而永远不再触发。
    if (!this.userNotification) {
      this.logger.warn(
        `doc review reminder skipped (notification service absent): ${rows.length} due`,
      );
      return 0;
    }

    const titles = await this.loadTitles(rows.map((row) => row.docId));
    let notified = 0;
    for (const row of rows) {
      const docTitle = titles.get(row.docId) ?? null;
      const ownerId = Number(row.ownerUserId);
      if (!Number.isInteger(ownerId) || ownerId <= 0) {
        // 负责人是不可解析的用户 id（脏数据）：跳过且不落 lastNotifiedAt，
        // 留待人工订正后自然重试。
        this.logger.warn(
          `doc review reminder skipped (invalid owner ${row.ownerUserId}): review ${row.id}`,
        );
        continue;
      }
      try {
        await this.userNotification.create({
          userId: ownerId,
          kind: DOC_REVIEW_NOTIFICATION_KIND,
          severity: "warning",
          summary: docTitle,
          payload: {
            reviewId: row.id,
            docId: row.docId,
            docTitle,
            dueAt: row.dueAt,
          },
        });
        notified += 1;
        // 条件写带 status：期间被复审的记录不会被误盖 lastNotifiedAt。
        await this.reviews.update(
          { id: row.id, status: "pending" },
          { lastNotifiedAt: now },
        );
      } catch (err) {
        this.logger.warn(
          `doc review reminder failed for ${row.id} (fail-open): ${String(err)}`,
        );
      }
    }
    return notified;
  }

  /* ─────────────────────────── 内部 ─────────────────────────── */

  private async findByIdOrThrow(id: string): Promise<KbDocReview> {
    const row = await this.reviews.findOne({ where: { id } });
    if (!row) throw new DocReviewError("DOC_REVIEW_NOT_FOUND", { id });
    return row;
  }

  /** 负责人或 ADMIN；校验通过即落 ownership 证据（拦截器据此判定声明属实）。 */
  private assertOwnerOrAdmin(user: AuthUser, row: KbDocReview): void {
    if (row.ownerUserId === String(user.id) || user.role === UserRole.ADMIN) {
      recordOwnershipAssertion("kb-doc-review", "write");
      return;
    }
    throw new DocReviewError("DOC_REVIEW_FORBIDDEN");
  }

  /** 状态写 CAS：谓词带旧 status，命中 0 行按并发冲撞报 409。 */
  private async applyConditionalUpdate(
    row: KbDocReview,
    patch: Partial<KbDocReview>,
  ): Promise<void> {
    const res = await this.reviews.update(
      { id: row.id, status: row.status },
      patch,
    );
    if ((res.affected ?? 0) === 0) {
      const current = await this.reviews.findOne({ where: { id: row.id } });
      throw new DocReviewError("DOC_REVIEW_INVALID_STATE", {
        status: current?.status ?? row.status,
      });
    }
  }

  /**
   * 落文档级 `kb_docs.reviewedAt`（W40-11）。
   *
   * ## 谓词是**单调性**，不是 `reviewedAt IS NULL`
   *
   * 复审是 90 天周期的**重复**动作。写成 `WHERE reviewedAt IS NULL` 会让第二次
   * 复审永远命中 0 行——「上次谁确认过」停在三年前，而下面的 fail-open 会把它
   * 吞成一条 warn：静默错数据。正确口径是「时间只进不退」：
   *
   *     WHERE id = :docId AND (reviewedAt IS NULL OR reviewedAt < :at)
   *
   *  - 正常复审 ⇒ 命中 1 行，时间前进；
   *  - 同一条被并发复审、另一路已写了更晚的时间 ⇒ 命中 0 行，**让位**（写更早
   *    的时间才是要防的覆盖）；
   *  - 存量未复审（NULL）⇒ 命中。
   *
   * TypeORM 的 `update(where)` 不能在**同一列**上表达 OR，故拆成两条条件写：
   * 一条补 NULL、一条只前进，两条都幂等且都带 `id`（ADR-026）。顺序固定为
   * 「先补 NULL、后前进」：反过来的话 NULL 行永远等不到第二条。
   *
   * ## 命中 0 行 / 抛错都只 warn
   *
   * 两种成因都不该报错：① 让位给更晚的时间戳（见上）；② 文档已被物理删除。
   * 复审记录本身已经提交，为一次元数据回写把 200 变成 500 只会让调用方以为
   * 复审没生效、再点一次。方向也安全：写不成 ⇒ 仍是「未复审」⇒ 只会被降权，
   * 绝不会凭空获得「已审」信用。
   */
  private async markDocReviewed(docId: string, at: Date): Promise<void> {
    try {
      const initialized = await this.docs.update(
        { id: docId, reviewedAt: IsNull() },
        { reviewedAt: at },
      );
      const advanced = await this.docs.update(
        { id: docId, reviewedAt: LessThan(at) },
        { reviewedAt: at },
      );
      if ((initialized.affected ?? 0) + (advanced.affected ?? 0) === 0) {
        // 目标时间不晚于库里值 ⇒ 已有更晚的确认，让位；或文档已不存在。
        this.logger.warn(
          `doc review mark reviewedAt skipped (stored value is newer or doc missing): ` +
            `docId=${docId} target=${at.toISOString()}`,
        );
      }
    } catch (err) {
      this.logger.warn(
        `doc review mark reviewedAt failed (fail-open): docId=${docId} ` +
          `target=${at.toISOString()} err=${String(err)}`,
      );
    }
  }

  private async loadTitles(docIds: string[]): Promise<Map<string, string>> {
    const ids = [...new Set(docIds)];
    if (ids.length === 0) return new Map();
    const rows = await this.docs.find({
      where: { id: In(ids) },
      select: { id: true, title: true },
    });
    return new Map(rows.map((row) => [row.id, row.title]));
  }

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
        resource: "kb_doc_review",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err) {
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }

  private toView(
    row: KbDocReview,
    titles?: Map<string, string>,
  ): KbDocReviewViewDto {
    return {
      id: row.id,
      docId: row.docId,
      docTitle: titles?.get(row.docId) ?? null,
      ownerUserId: row.ownerUserId,
      dueAt: row.dueAt,
      status: row.status,
      lastReviewedAt: row.lastReviewedAt,
      lastNotifiedAt: row.lastNotifiedAt,
      notes: row.notes,
      createdByUserId: row.createdByUserId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
