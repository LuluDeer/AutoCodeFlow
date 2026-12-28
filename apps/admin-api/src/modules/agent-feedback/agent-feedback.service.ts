import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Between, type FindOptionsWhere, Repository } from "typeorm";

import { AuditService } from "../audit/audit.service";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import {
  AGENT_FEEDBACK_AUDIT_RESOURCE,
  FEEDBACK_COMMENT_DISPLAY_MAX,
  FEEDBACK_RATINGS,
  FEEDBACK_REASON_TAGS,
  FEEDBACK_REASON_TAGS_MAX,
  FEEDBACK_RECENT_DEFAULT_LIMIT,
  FEEDBACK_RECENT_MAX_LIMIT,
  FEEDBACK_STATS_DEFAULT_DAYS,
  type FeedbackRating,
  type FeedbackReasonTag,
} from "./agent-feedback.constants";
import { AgentFeedbackError } from "./agent-feedback.errors";
import { AgentFeedback } from "./entities/agent-feedback.entity";
import type {
  MyAgentFeedbackQueryDto,
  SubmitAgentFeedbackDto,
} from "./dto/submit-agent-feedback.dto";
import {
  type AgentFeedbackDayPointDto,
  type AgentFeedbackEmployeeStatDto,
  type AgentFeedbackListDto,
  type AgentFeedbackModelStatDto,
  type AgentFeedbackRecentItemDto,
  type AgentFeedbackRecentListDto,
  type AgentFeedbackRecentQueryDto,
  type AgentFeedbackReasonStatDto,
  type AgentFeedbackStatsDto,
  type AgentFeedbackStatsQueryDto,
  type AgentFeedbackViewDto,
} from "./dto/agent-feedback.dto";

/** 「我的反馈」单次返回上限（读面只服务当前用户，取最近 200 条足够）。 */
const MINE_LIMIT = 200;

/** 一天毫秒数（统计窗口缺省回溯用）。 */
const DAY_MS = 24 * 60 * 60 * 1000;

/** 评论脱敏规则：邮箱 / 手机号 / IPv4 / 12 位以上长数字。 */
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_RE = /(?:\+?86[- ]?)?1[3-9]\d{9}/g;
const IPV4_RE = /(?:\d{1,3}\.){3}\d{1,3}/g;
const LONG_NUMBER_RE = /\d{12,}/g;

/**
 * W6-4：AI 回答反馈与质量分析服务。
 *
 * 归属口径：所有读写都带 `userId = String(当前用户 id)`，越权读 / 改 / 删一律
 * 404（不暴露存在性）；管理面（stats / recent）在 HTTP 层由 `@Roles(ADMIN)`
 * 先挡，服务层再兜一次 `AGENT_FEEDBACK_FORBIDDEN`，保证从其它内部调用方进来
 * 也拿得到稳定错误码。
 *
 * 去重口径：带 `(sessionId, messageRef)` 的反馈 = 针对具体消息的那一条，同一
 * 用户重复提交改为 UPDATE（先查后改，并发双写由部分唯一索引
 * `uq_agent_feedback_session_message_user` 兜底：INSERT 撞 23505 时回落更新）。
 * 两者都不给的自由反馈不参与去重。
 *
 * 统计口径：一次取窗口内投影行（createdAt / rating / reasonTags / employeeId /
 * model）在内存聚合——窗口缺省近 30 天，聚合维度固定（天 / 员工 / 模型 / 原因），
 * 换来的是可单测的纯函数式聚合与零 SQL 方言依赖。窗口极大时内存随行数线性增长，
 * 是已知边界（见切片报告）。
 */
@Injectable()
export class AgentFeedbackService {
  private readonly logger = new Logger(AgentFeedbackService.name);

  constructor(
    @InjectRepository(AgentFeedback)
    private readonly feedback: Repository<AgentFeedback>,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /** 提交 / 更新自己的反馈（同会话同消息重复提交 = 更新，只留一行）。 */
  async submit(
    user: AuthUser,
    dto: SubmitAgentFeedbackDto,
  ): Promise<AgentFeedbackViewDto> {
    const rating = this.assertRating(dto.rating);
    const reasonTags = this.normalizeReasonTags(dto.reasonTags);
    const sessionId = normalizeOptional(dto.sessionId);
    const messageRef = normalizeOptional(dto.messageRef);
    if ((sessionId === null) !== (messageRef === null)) {
      throw new AgentFeedbackError("AGENT_FEEDBACK_PAIR_INVALID");
    }
    const comment = this.normalizeComment(dto.comment);
    const employeeId = normalizeOptional(dto.employeeId);
    const model = normalizeOptional(dto.model);
    const userId = String(user.id);

    if (sessionId !== null && messageRef !== null) {
      const existing = await this.feedback.findOne({
        where: { sessionId, messageRef, userId },
      });
      if (existing) {
        return this.applyUpdate(user, existing, {
          rating,
          reasonTags,
          comment,
          employeeId,
          model,
        });
      }
    }

    const entity = this.feedback.create({
      sessionId,
      messageRef,
      rating,
      reasonTags,
      comment,
      userId,
      employeeId,
      model,
    });
    try {
      await this.feedback.insert(entity);
    } catch (err) {
      // 并发双写：另一请求刚插入了同一 (sessionId, messageRef, userId)。
      // 唯一索引是最终裁判，这里回落到更新，保证「重复提交只留一行」。
      const existing =
        sessionId !== null && messageRef !== null
          ? await this.feedback.findOne({
              where: { sessionId, messageRef, userId },
            })
          : null;
      if (!existing) throw err;
      return this.applyUpdate(user, existing, {
        rating,
        reasonTags,
        comment,
        employeeId,
        model,
      });
    }
    const saved = await this.feedback.findOneOrFail({
      where: { id: entity.id },
    });
    await this.writeAudit(user, "agent_feedback.create", saved.id, {
      rating: saved.rating,
      reasonTags: saved.reasonTags,
      sessionId: saved.sessionId,
    });
    return this.toView(saved);
  }

  /** 当前用户的反馈（可选按会话过滤），按创建时间倒序。 */
  async mine(
    user: AuthUser,
    query: MyAgentFeedbackQueryDto = {},
  ): Promise<AgentFeedbackListDto> {
    const where: FindOptionsWhere<AgentFeedback> = {
      userId: String(user.id),
    };
    const sessionId = normalizeOptional(query.sessionId);
    if (sessionId !== null) where.sessionId = sessionId;
    const rows = await this.feedback.find({
      where,
      order: { createdAt: "DESC" },
      take: MINE_LIMIT,
    });
    return { items: rows.map((row) => this.toView(row)) };
  }

  /** 删除自己的反馈；非本人 / 不存在一律 404。 */
  async remove(user: AuthUser, id: string): Promise<void> {
    const userId = String(user.id);
    const row = await this.feedback.findOne({ where: { id, userId } });
    if (!row) throw new AgentFeedbackError("AGENT_FEEDBACK_NOT_FOUND");
    await this.feedback.delete({ id: row.id, userId });
    await this.writeAudit(user, "agent_feedback.delete", row.id, {
      rating: row.rating,
    });
  }

  /** 管理面质量统计：总量 / 好评率 / 按天 / 按员工 / 按模型 / 差评原因。 */
  async stats(
    user: AuthUser,
    query: AgentFeedbackStatsQueryDto,
  ): Promise<AgentFeedbackStatsDto> {
    this.assertAdmin(user);
    const { from, to } = resolveWindow(query);
    const where: FindOptionsWhere<AgentFeedback> = {
      createdAt: Between(from, to),
    };
    if (query.employeeId) where.employeeId = query.employeeId;
    if (query.model) where.model = query.model;

    // 只取聚合需要的列：不带 comment / sessionId / messageRef，避免把评论原文
    // 带进统计路径（统计不需要它，也就不该经手它）。
    const rows = await this.feedback.find({
      where,
      select: {
        createdAt: true,
        rating: true,
        reasonTags: true,
        employeeId: true,
        model: true,
      },
    });

    const daily = new Map<
      string,
      { date: string; total: number; up: number; down: number }
    >();
    const byEmployee = new Map<
      string | null,
      { total: number; up: number; down: number }
    >();
    const byModel = new Map<
      string | null,
      { total: number; up: number; down: number }
    >();
    const byReason = new Map<string, number>();
    let up = 0;
    let down = 0;

    for (const row of rows) {
      const date = toUtcDay(row.createdAt);
      const isUp = row.rating === "up";
      if (isUp) up += 1;
      else down += 1;

      const day = daily.get(date) ?? { date, total: 0, up: 0, down: 0 };
      day.total += 1;
      if (isUp) day.up += 1;
      else day.down += 1;
      daily.set(date, day);

      bumpBucket(byEmployee, row.employeeId ?? null, isUp);
      bumpBucket(byModel, row.model ?? null, isUp);

      if (!isUp) {
        for (const tag of row.reasonTags ?? []) {
          byReason.set(tag, (byReason.get(tag) ?? 0) + 1);
        }
      }
    }

    const total = up + down;
    const dailyTrend: AgentFeedbackDayPointDto[] = [...daily.values()]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((d) => ({
        date: d.date,
        total: d.total,
        up: d.up,
        down: d.down,
        positiveRate: positiveRate(d.up, d.total),
      }));

    const employeeStats: AgentFeedbackEmployeeStatDto[] = sortBuckets(
      byEmployee,
    ).map(([employeeId, bucket]) => ({
      employeeId,
      total: bucket.total,
      up: bucket.up,
      down: bucket.down,
      positiveRate: positiveRate(bucket.up, bucket.total),
    }));

    const modelStats: AgentFeedbackModelStatDto[] = sortBuckets(byModel).map(
      ([model, bucket]) => ({
        model,
        total: bucket.total,
        up: bucket.up,
        down: bucket.down,
        positiveRate: positiveRate(bucket.up, bucket.total),
      }),
    );

    const reasonStats: AgentFeedbackReasonStatDto[] = [...byReason.entries()]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));

    return {
      from: from.toISOString(),
      to: to.toISOString(),
      total,
      up,
      down,
      positiveRate: positiveRate(up, total),
      dailyTrend,
      byEmployee: employeeStats,
      byModel: modelStats,
      byReason: reasonStats,
    };
  }

  /** 管理面最近反馈：评论 500 字截断 + 脱敏。 */
  async recent(
    user: AuthUser,
    query: AgentFeedbackRecentQueryDto = {},
  ): Promise<AgentFeedbackRecentListDto> {
    this.assertAdmin(user);
    const limit = clampLimit(query.limit);
    const where: FindOptionsWhere<AgentFeedback> = {};
    if (query.rating !== undefined) {
      where.rating = this.assertRating(query.rating);
    }
    const rows = await this.feedback.find({
      where,
      order: { createdAt: "DESC" },
      take: limit,
    });
    return { items: rows.map((row) => this.toRecentItem(row)) };
  }

  private async applyUpdate(
    user: AuthUser,
    existing: AgentFeedback,
    patch: {
      rating: FeedbackRating;
      reasonTags: FeedbackReasonTag[];
      comment: string | null;
      employeeId: string | null;
      model: string | null;
    },
  ): Promise<AgentFeedbackViewDto> {
    // adr-026-exempt: 反馈行按 userId 归属且无状态机列，同一 (sessionId,messageRef,userId)
    // 由部分唯一索引收敛到一行；并发重提交是「最后一次点评生效」的产品语义，无旧状态可断言。
    await this.feedback.update({ id: existing.id }, patch);
    const saved = await this.feedback.findOneOrFail({
      where: { id: existing.id },
    });
    await this.writeAudit(user, "agent_feedback.update", saved.id, {
      rating: saved.rating,
      reasonTags: saved.reasonTags,
      sessionId: saved.sessionId,
    });
    return this.toView(saved);
  }

  private assertRating(rating: unknown): FeedbackRating {
    if (
      typeof rating !== "string" ||
      !(FEEDBACK_RATINGS as readonly string[]).includes(rating)
    ) {
      throw new AgentFeedbackError("AGENT_FEEDBACK_INVALID_RATING");
    }
    return rating as FeedbackRating;
  }

  /** 原因白名单 + 去重 + 上限 5（与迁移 CHECK 同口径）。 */
  private normalizeReasonTags(tags: unknown): FeedbackReasonTag[] {
    if (tags === undefined || tags === null) return [];
    if (!Array.isArray(tags)) {
      throw new AgentFeedbackError("AGENT_FEEDBACK_INVALID_REASON", {
        allowed: FEEDBACK_REASON_TAGS.join(" / "),
        limit: FEEDBACK_REASON_TAGS.length,
      });
    }
    const normalized: FeedbackReasonTag[] = [];
    for (const raw of tags) {
      const tag = typeof raw === "string" ? raw.trim() : "";
      if (!(FEEDBACK_REASON_TAGS as readonly string[]).includes(tag)) {
        throw new AgentFeedbackError("AGENT_FEEDBACK_INVALID_REASON", {
          allowed: FEEDBACK_REASON_TAGS.join(" / "),
          limit: FEEDBACK_REASON_TAGS.length,
        });
      }
      if (!normalized.includes(tag as FeedbackReasonTag)) {
        normalized.push(tag as FeedbackReasonTag);
      }
    }
    if (normalized.length > FEEDBACK_REASON_TAGS_MAX) {
      throw new AgentFeedbackError("AGENT_FEEDBACK_INVALID_REASON", {
        allowed: FEEDBACK_REASON_TAGS.join(" / "),
        limit: FEEDBACK_REASON_TAGS_MAX,
      });
    }
    return normalized;
  }

  private normalizeComment(comment: string | undefined): string | null {
    const trimmed = comment?.trim();
    return trimmed ? trimmed : null;
  }

  private assertAdmin(user: AuthUser): void {
    if (user.role !== UserRole.ADMIN) {
      throw new AgentFeedbackError("AGENT_FEEDBACK_FORBIDDEN");
    }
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
        resource: AGENT_FEEDBACK_AUDIT_RESOURCE,
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err) {
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }

  private toView(row: AgentFeedback): AgentFeedbackViewDto {
    return {
      id: row.id,
      sessionId: row.sessionId,
      messageRef: row.messageRef,
      rating: row.rating,
      reasonTags: row.reasonTags ?? [],
      comment: row.comment,
      userId: row.userId,
      employeeId: row.employeeId,
      model: row.model,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toRecentItem(row: AgentFeedback): AgentFeedbackRecentItemDto {
    const sanitized = sanitizeFeedbackComment(row.comment);
    return {
      id: row.id,
      sessionId: row.sessionId,
      messageRef: row.messageRef,
      rating: row.rating,
      reasonTags: row.reasonTags ?? [],
      comment: sanitized.text,
      commentTruncated: sanitized.truncated,
      userId: row.userId,
      employeeId: row.employeeId,
      model: row.model,
      createdAt: row.createdAt,
    };
  }
}

/** 把可选字符串归一为「有内容或 null」（空串 / 纯空白 = 没给）。 */
function normalizeOptional(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/** UTC 日期串（YYYY-MM-DD），统计按 UTC 分天。 */
function toUtcDay(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString().slice(0, 10);
}

/** 好评率（0–100，两位小数）；无样本记 0 而不是 NaN。 */
function positiveRate(up: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((up / total) * 10000) / 100;
}

interface RatingBucket {
  total: number;
  up: number;
  down: number;
}

function bumpBucket<K>(
  buckets: Map<K, RatingBucket>,
  key: K,
  isUp: boolean,
): RatingBucket {
  const bucket = buckets.get(key) ?? { total: 0, up: 0, down: 0 };
  bucket.total += 1;
  if (isUp) bucket.up += 1;
  else bucket.down += 1;
  buckets.set(key, bucket);
  return bucket;
}

/** 聚合行排序：总量降序，同量按 key 升序（null 视为空串排最后）。 */
function sortBuckets<K extends string | null>(
  buckets: Map<K, RatingBucket>,
): Array<[K, RatingBucket]> {
  return [...buckets.entries()].sort((a, b) => {
    if (b[1].total !== a[1].total) return b[1].total - a[1].total;
    return String(a[0] ?? "\uffff").localeCompare(String(b[0] ?? "\uffff"));
  });
}

/** 统计窗口：from / to 缺省 = 近 30 天；结束早于开始 → 400。 */
function resolveWindow(query: AgentFeedbackStatsQueryDto): {
  from: Date;
  to: Date;
} {
  const to = query.to ? new Date(query.to) : new Date();
  const from = query.from
    ? new Date(query.from)
    : new Date(to.getTime() - FEEDBACK_STATS_DEFAULT_DAYS * DAY_MS);
  if (
    Number.isNaN(from.getTime()) ||
    Number.isNaN(to.getTime()) ||
    from.getTime() > to.getTime()
  ) {
    throw new AgentFeedbackError("AGENT_FEEDBACK_RANGE_INVALID");
  }
  return { from, to };
}

/** limit 收敛到 [1, 100]，缺省 20（DTO 已校验，服务层再兜）。 */
function clampLimit(limit: number | undefined): number {
  if (limit === undefined) return FEEDBACK_RECENT_DEFAULT_LIMIT;
  if (!Number.isFinite(limit)) return FEEDBACK_RECENT_DEFAULT_LIMIT;
  return Math.min(Math.max(Math.trunc(limit), 1), FEEDBACK_RECENT_MAX_LIMIT);
}

/**
 * 评论脱敏 + 500 字截断（管理面读面是多人可见的，原文只应由反馈人自己看）。
 *
 * 只做确定性替换（邮箱 / 手机号 / IPv4 / 12 位以上长数字），不做语义判断；
 * 替换令牌是 ASCII（`[email]` / `[phone]` / `[ip]` / `[number]`），不绑定界面语言。
 * 截断按 Unicode 码点计数，避免把代理对切成半个字符。
 */
export function sanitizeFeedbackComment(comment: string | null): {
  text: string | null;
  truncated: boolean;
} {
  if (!comment) return { text: null, truncated: false };
  const redacted = comment
    .replace(EMAIL_RE, "[email]")
    .replace(PHONE_RE, "[phone]")
    .replace(IPV4_RE, "[ip]")
    .replace(LONG_NUMBER_RE, "[number]")
    .trim();
  if (!redacted) return { text: null, truncated: false };
  const codePoints = [...redacted];
  if (codePoints.length <= FEEDBACK_COMMENT_DISPLAY_MAX) {
    return { text: redacted, truncated: false };
  }
  return {
    text: codePoints.slice(0, FEEDBACK_COMMENT_DISPLAY_MAX).join(""),
    truncated: true,
  };
}
