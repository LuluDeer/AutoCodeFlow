import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, type Repository } from "typeorm";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  isApiKeyUser,
  type AuthUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { uniqueConstraintName } from "../../common/utils/pg-unique-violation.util";
import { AuditService } from "../audit/audit.service";
import {
  canViewCapability,
  visibilityScopeSql,
  type CapabilityViewer,
} from "../capability/capability-visibility";
import { CapabilityService } from "../capability/capability.service";
import { Capability } from "../capability/entities/capability.entity";
import { User, UserRole } from "../users/entities/user.entity";
import {
  PaginatedMyFavoriteListDto,
  type CapabilityFavoriteStateDto,
} from "./dto/favorite-view.dto";
import {
  PaginatedReviewListDto,
  type CapabilityReviewSummaryDto,
  type CapabilityReviewViewDto,
} from "./dto/review-view.dto";
import { type CapabilityReviewSummaryItemDto } from "./dto/review-summary-batch.dto";
import {
  REVIEW_COMMENT_MAX_LENGTH,
  REVIEW_RATING_MAX,
  REVIEW_RATING_MIN,
  type UpsertReviewDto,
} from "./dto/upsert-review.dto";
import { CapabilityFavorite } from "./entities/capability-favorite.entity";
import { CapabilityReview } from "./entities/capability-review.entity";

/** 评价表的唯一索引名（并发重复提交的仲裁点）。 */
const REVIEW_UNIQUE_CONSTRAINT = "ux_capability_review_capability_user";
/** 收藏表的唯一索引名（幂等收藏的仲裁点）。 */
const FAVORITE_UNIQUE_CONSTRAINT = "ux_capability_favorite_capability_user";
/** 账号已删（外键 CASCADE 之后仍可能读到孤儿行）时的用户名回落。 */
const ANONYMOUS_USER_NAME = "匿名";
/** 批量摘要一次最多接受的 key 数（目录单页大小同量级，防御失控 IN 列表）。 */
const REVIEW_SUMMARY_MAX_KEYS = 100;

/**
 * 写面主体的归一形态。
 *
 * 与 `CapabilityViewer` 分开是有意的：写面必须知道"是不是 ADMIN"（删他人评价、
 * 看 private 能力），读面只需要可见性谓词的三列。
 */
export interface SocialActor {
  userId: number;
  username: string;
  isAdmin: boolean;
}

/** JWT 主体 → 写面 actor（写端点由 `@Roles(ADMIN, USER)` 门控，故必有 role）。 */
export function socialActorOf(user: AuthUser): SocialActor {
  return {
    userId: user.id,
    username: user.username,
    isAdmin: user.role === UserRole.ADMIN,
  };
}

/**
 * 请求主体 → 写面 actor（`/me` 读面用）。
 *
 * API Key 主体没有 role，按普通主体处理（不放宽）；它的 userId 仍然是收藏的归属键。
 */
export function socialActorOfRequest(user: RequestUser): SocialActor {
  if (isApiKeyUser(user)) {
    return { userId: user.userId, username: "", isAdmin: false };
  }
  return socialActorOf(user);
}

/** actor → 可见性谓词入参（ADMIN 不受收窄，与目录列表同口径）。 */
export function viewerOfActor(actor: SocialActor): CapabilityViewer {
  return {
    id: actor.userId,
    username: actor.username,
    role: actor.isAdmin ? UserRole.ADMIN : UserRole.USER,
  };
}

/**
 * 读面主体的归一（与 `capability.controller.ts` 的 `viewer()` 同口径）。
 *
 * API Key 主体只有 userId 且没有 role —— 按普通主体收窄，不因机器凭据而放宽；
 * 主体缺失 ⇒ 空对象 ⇒ 只见 `global`（fail-closed，与 `canViewCapability` 一致）。
 */
export function viewerOfRequest(user?: RequestUser | null): CapabilityViewer {
  if (!user) return {};
  if (isApiKeyUser(user)) return { id: user.userId };
  return { id: user.id, username: user.username, role: user.role };
}

/** 入参形态失败统一抛此码（与 capability / capability-installation 同姿态）。 */
const invalid = (detail: string): never => {
  throw new AppError(ErrorCode.VALIDATION_FAILED, { detail });
};

/** 不存在与无权访问共用同一个 404（不透露存在性）。 */
const notFound = (): never => {
  throw new AppError(ErrorCode.CAPABILITY_NOT_FOUND);
};

/**
 * R38 / P1-1：技能市场的**社会化读面与写面**（评价 + 收藏）。
 *
 * ## 与 capability / capability-installation 的分工
 *
 * 本服务只碰两张关系表（`capability_review` / `capability_favorite`）：
 * 不写 `capabilities`（注册表状态是 ADMIN 的面），也不放宽任何授权判据。能力的
 * **可见性**一律向 `CapabilityService.findVisibleByKey` 借口径——不可见与不存在
 * 都返回同一个 `CAPABILITY_NOT_FOUND`，否则评价端点会变成"存在性探测器"。
 *
 * ## ADR-026：为什么是条件 UPDATE 而不是"查出再改"
 *
 * 评价的唯一索引是 `(capability_id, user_id)`，这条身份对**就是**前置状态：
 * `UPDATE ... WHERE capability_id = $1 AND user_id = $2` 命中 0 行才是我还没评过，
 * 于是走 INSERT；并发两条同时提交时后者撞唯一索引，再回到同一条条件 UPDATE
 * （幂等覆盖）。全程没有"按 id 整行回写快照"的窗口，也没有第二次读-改-写。
 */
@Injectable()
export class CapabilitySocialService {
  private readonly logger = new Logger(CapabilitySocialService.name);

  constructor(
    @InjectRepository(CapabilityReview)
    private readonly reviewRepo: Repository<CapabilityReview>,
    @InjectRepository(CapabilityFavorite)
    private readonly favoriteRepo: Repository<CapabilityFavorite>,
    @InjectRepository(Capability)
    private readonly capRepo: Repository<Capability>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly capabilities: CapabilityService,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /**
   * 提交（或覆盖）自己对该能力的评价。响应恒为覆盖之后的那一行。
   *
   * `comment` 省略 = 清空既有评论：这是"编辑我那条评价"的语义，而不是"只改评分、
   * 评论保持不变"——后者会让用户无法删掉自己写错的话。
   */
  async upsertReview(
    key: string,
    dto: UpsertReviewDto,
    actor: SocialActor,
  ): Promise<CapabilityReviewViewDto> {
    const rating = this.assertRating(dto?.rating);
    const comment = this.normalizeComment(dto?.comment);
    // 目录可见性是写面的前置：看不见的能力连"给它评分"都不该发生（404，不泄露存在）。
    const cap = await this.capabilities.findVisibleByKey(
      key,
      viewerOfActor(actor),
    );

    const now = new Date();
    const patch = { rating, comment, updatedAt: now };
    const updated = await this.reviewRepo.update(
      { capabilityId: cap.id, userId: actor.userId },
      patch,
    );
    const created = !updated.affected;
    if (created) {
      try {
        await this.reviewRepo.insert({
          capabilityId: cap.id,
          userId: actor.userId,
          rating,
          comment,
        });
      } catch (err) {
        // 撞唯一索引 = 同一用户并发提交了两条：第二跳回归条件 UPDATE，覆盖成最后
        // 到达的那一条，仍然只有一行（不报 409——这不是冲突，是同一个人的重复点击）。
        if (uniqueConstraintName(err) !== REVIEW_UNIQUE_CONSTRAINT) throw err;
        await this.reviewRepo.update(
          { capabilityId: cap.id, userId: actor.userId },
          patch,
        );
      }
    }

    const row = await this.reviewRepo.findOne({
      where: { capabilityId: cap.id, userId: actor.userId },
    });
    if (!row) notFound();
    await this.writeReviewAudit(cap, row, actor, created ? "create" : "update");
    return this.toReviewView(row, actor.username);
  }

  /**
   * 评价列表 + 全量摘要。
   *
   * `summary` 对**全部**行求值（分页页内求平均是错的：第 2 页只看到低分就会显示
   * "2 分"）；`total` 与 `summary.count` 同源同值，前端不必二选一。
   */
  async listReviews(
    key: string,
    page?: number,
    pageSize?: number,
    viewer?: CapabilityViewer | null,
  ): Promise<PaginatedReviewListDto> {
    const cap = await this.capabilities.findVisibleByKey(key, viewer);
    const currentPage = clampPage(page);
    const size = clampPageSize(pageSize);
    // 次级排序键 id：createdAt 并列（同刻批量写入）时 OFFSET 翻页会重复/漏行。
    const [rows, total] = await this.reviewRepo.findAndCount({
      where: { capabilityId: cap.id },
      order: { createdAt: "DESC", id: "DESC" },
      skip: (currentPage - 1) * size,
      take: size,
    });
    const names = await this.userNames(rows);
    return {
      items: rows.map((row) =>
        this.toReviewView(row, names.get(row.userId) ?? ANONYMOUS_USER_NAME),
      ),
      summary: await this.reviewSummary(cap.id),
      total,
    };
  }

  /**
   * 批量评价摘要（技能大厅卡片用）：按 key 列表返回可见能力的 count / averageRating。
   *
   * 不可见能力不出现在结果里（不按存在性探测泄露）；0 条评价的能力也返回条目，
   * `count=0 / averageRating=0`，前端不必再区分"没评过"与"没读到"。
   */
  async reviewSummaryByKeys(
    keys: string[],
    viewer?: CapabilityViewer | null,
  ): Promise<CapabilityReviewSummaryItemDto[]> {
    const unique = [
      ...new Set(
        keys.map((key) => key?.trim()).filter((key): key is string => !!key),
      ),
    ].slice(0, REVIEW_SUMMARY_MAX_KEYS);
    if (unique.length === 0) return [];

    const caps = await this.capRepo.find({ where: { key: In(unique) } });
    const visible = caps.filter((cap) => canViewCapability(cap, viewer));
    if (visible.length === 0) return [];

    const reviews = await this.reviewRepo.find({
      where: { capabilityId: In(visible.map((cap) => cap.id)) },
      select: { capabilityId: true, rating: true },
    });
    const byCap = new Map<string, { count: number; sum: number }>();
    for (const row of reviews) {
      const entry = byCap.get(row.capabilityId) ?? { count: 0, sum: 0 };
      entry.count += 1;
      entry.sum += Number(row.rating ?? 0);
      byCap.set(row.capabilityId, entry);
    }
    return visible.map((cap) => {
      const entry = byCap.get(cap.id);
      const count = entry?.count ?? 0;
      const averageRating =
        count === 0 ? 0 : Math.round((entry.sum / count) * 100) / 100;
      return { key: cap.key, count, averageRating };
    });
  }

  /**
   * 删除一条评价：**本人或 ADMIN**；其余情况一律 404。
   *
   * 区分"没有这条"与"不是你的"等于告诉调用者这条评价确实存在（谁都能按 id 探测），
   * 所以两条路径共用一个 `CAPABILITY_NOT_FOUND`。
   */
  async removeReview(
    key: string,
    id: string,
    actor: SocialActor,
  ): Promise<void> {
    if (typeof id !== "string" || id.length === 0) {
      invalid("id must be a non-empty string");
    }
    const cap = await this.capabilities.findVisibleByKey(
      key,
      viewerOfActor(actor),
    );
    const row = await this.reviewRepo.findOne({
      where: { id, capabilityId: cap.id },
    });
    if (!row) notFound();
    if (row.userId !== actor.userId && !actor.isAdmin) notFound();
    // 删除同样带前置条件（作者列）：并发删除时命中 0 行仍是幂等 204，
    // 不会因为"读到的行还在"而误报成功之外的语义。
    await this.reviewRepo.delete({ id: row.id, userId: row.userId });
  }

  /** 收藏（幂等）：重复收藏恒 `{ favorited: true }`，不会产生第二行。 */
  async favorite(
    key: string,
    actor: SocialActor,
  ): Promise<CapabilityFavoriteStateDto> {
    const cap = await this.capabilities.findVisibleByKey(
      key,
      viewerOfActor(actor),
    );
    try {
      await this.favoriteRepo.insert({
        capabilityId: cap.id,
        userId: actor.userId,
      });
    } catch (err) {
      // 唯一索引冲突 = 已经收藏过：这是重复点星标的常态，不是错误。
      if (uniqueConstraintName(err) !== FAVORITE_UNIQUE_CONSTRAINT) throw err;
    }
    return { favorited: true };
  }

  /** 取消收藏（幂等）：本来没收藏也返回 `{ favorited: false }`。 */
  async unfavorite(
    key: string,
    actor: SocialActor,
  ): Promise<CapabilityFavoriteStateDto> {
    const cap = await this.capabilities.findVisibleByKey(
      key,
      viewerOfActor(actor),
    );
    await this.favoriteRepo.delete({
      capabilityId: cap.id,
      userId: actor.userId,
    });
    return { favorited: false };
  }

  /**
   * `GET /api/me/favorite-capabilities`：我的收藏。
   *
   * 可见性谓词与分页都下推到 SQL：`capability_favorite` inner join `capabilities`，
   * 按 `visibilityScopeSql`（与目录列表同口径）过滤，`skip/take` + `getManyAndCount`
   * 在库里完成分页；`total` 是可见收藏总数，与页内 items 同一口径。收藏后被改成
   * private 的能力静默消失，不向读面泄露它还存在。
   */
  async listMyFavorites(
    actor: SocialActor,
    page?: number,
    pageSize?: number,
  ): Promise<PaginatedMyFavoriteListDto> {
    const currentPage = clampPage(page);
    const size = clampPageSize(pageSize);
    const viewer = viewerOfActor(actor);

    const qb = this.favoriteRepo
      .createQueryBuilder("fav")
      .innerJoin(Capability, "cap", 'cap."id" = fav."capability_id"')
      .where('fav."user_id" = :userId', { userId: actor.userId });

    const scopeSql = visibilityScopeSql(viewer, "cap");
    if (scopeSql) qb.andWhere(scopeSql.condition, scopeSql.params);

    qb.orderBy("fav.createdAt", "DESC")
      .addOrderBy("fav.id", "DESC")
      .skip((currentPage - 1) * size)
      .take(size);

    const [favs, total] = await qb.getManyAndCount();
    if (favs.length === 0) return { items: [], total };

    const caps = await this.capRepo.find({
      where: { id: In(favs.map((fav) => fav.capabilityId)) },
    });
    const byId = new Map(caps.map((cap) => [cap.id, cap]));
    const items = favs.flatMap((fav) => {
      const cap = byId.get(fav.capabilityId);
      // join 谓词已按可见性过滤；缺席只可能是 CASCADE 竞态留下的孤儿行，静默跳过。
      if (!cap) return [];
      return [
        {
          key: cap.key,
          label: cap.label,
          kind: cap.kind,
          visibility: cap.visibility,
          favoritedAt: fav.createdAt,
        },
      ];
    });
    return { items, total };
  }

  // ---------------------------------------------------------------------------
  // 内部
  // ---------------------------------------------------------------------------

  /** rating 必须是 1..5 的整数（DB 的 CHECK 是最后一道，不是第一道）。 */
  private assertRating(raw: unknown): number {
    // 先收敛到 number 再判值域：DTO 的 @IsInt 只守 HTTP 入口，service 还要守
    // 进程内调用方（脚本 / 未来的 agent 工具直接传自由 JSON）。
    const rating = typeof raw === "number" ? raw : Number.NaN;
    if (
      !Number.isInteger(rating) ||
      rating < REVIEW_RATING_MIN ||
      rating > REVIEW_RATING_MAX
    ) {
      invalid(
        `rating must be an integer between ${REVIEW_RATING_MIN} and ${REVIEW_RATING_MAX}`,
      );
    }
    return rating;
  }

  /** 评论归一：去空白、空串视同"没有评论"（NULL），超长在落库前拒绝。 */
  private normalizeComment(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") invalid("comment must be a string");
    const trimmed = String(raw).trim();
    if (trimmed.length === 0) return null;
    if (trimmed.length > REVIEW_COMMENT_MAX_LENGTH) {
      invalid(`comment must be <= ${REVIEW_COMMENT_MAX_LENGTH} chars`);
    }
    return trimmed;
  }

  /**
   * 全量摘要：只取 `rating` 一列，平均分对**所有**评价行求值。
   *
   * 本表没有软删列（评价要么在、要么被本人删掉），故"未删除行"就是全部行；
   * 保留这条注释是为了让后来加软删的人知道平均分必须跟着改谓词。
   */
  private async reviewSummary(
    capabilityId: string,
  ): Promise<CapabilityReviewSummaryDto> {
    const rows = await this.reviewRepo.find({
      where: { capabilityId },
      select: { rating: true },
    });
    const count = rows.length;
    if (count === 0) return { count: 0, averageRating: 0 };
    const sum = rows.reduce((acc, row) => acc + Number(row.rating ?? 0), 0);
    return { count, averageRating: Math.round((sum / count) * 100) / 100 };
  }

  /** 本页评价人的显示名（一次 IN 查询，不做 N+1；缺行回落「匿名」）。 */
  private async userNames(
    rows: CapabilityReview[],
  ): Promise<Map<number, string>> {
    if (rows.length === 0) return new Map();
    const ids = [...new Set(rows.map((row) => row.userId))];
    const users = await this.userRepo.find({ where: { id: In(ids) } });
    return new Map(
      users.map((user) => [
        user.id,
        user.username?.trim() || ANONYMOUS_USER_NAME,
      ]),
    );
  }

  /**
   * 行 → 读模型。`userName` 由调用方给（列表页一次批量取，写面用当前主体），
   * 这样同一形态的响应在两条路径上一致。
   */
  private toReviewView(
    row: CapabilityReview,
    userName: string,
  ): CapabilityReviewViewDto {
    return {
      id: row.id,
      rating: Number(row.rating),
      comment: row.comment ?? null,
      userName,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  /**
   * 审计 fail-open：写失败只 warn，不改变已落库的评价（与 capability /
   * capability-installation 同口径——审计是留痕，不是事务的一部分）。
   *
   * action 在这里写字面量（不用形参透传）：`check-audit-actions-doc` 只认字面量，
   * 变量拼出来的动作对它隐形，等于悄悄新建一张没人维护的清单。
   */
  private async writeReviewAudit(
    cap: Capability,
    row: CapabilityReview,
    actor: SocialActor,
    mode: "create" | "update",
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: actor.userId,
        username: actor.username,
        action: "capability.review.upsert",
        resource: "capability",
        resourceId: cap.id,
        detail: { key: cap.key, reviewId: row.id, rating: row.rating, mode },
      });
    } catch (err) {
      this.logger.warn(
        `[CapabilitySocialService] audit write failed for capability.review.upsert: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
