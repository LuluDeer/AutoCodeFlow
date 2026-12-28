import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { IsNull, MoreThan, Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { AgentSession } from "../entities/agent-session.entity";
import { AgentSessionService } from "../runtime/agent-session.service";
import { canAccessAgentSession } from "../runtime/agent-session-ownership";
import { AgentSessionShare } from "./entities/agent-session-share.entity";
import {
  LIVE_SHARE_MESSAGE_LIMIT_DEFAULT,
  LIVE_SHARE_TTL_DEFAULT_HOURS,
  LIVE_SHARE_TIER_VIEW,
  generateShareToken,
  hashShareToken,
  isShareUsable,
  isValidShareMessageLimit,
  isValidShareTtlHours,
  shareActor,
  stripStepForShare,
  type SharedStepView,
} from "./live-share.util";
import { liveShareError } from "./liveshare.errors";

export interface CreateShareOptions {
  ttlHours?: number;
  messageLimit?: number;
}

export interface CreateShareResult {
  id: string;
  token: string;
  expiresAt: Date;
}

export interface AgentSessionShareView {
  id: string;
  sessionId: string;
  tier: string;
  expiresAt: Date;
  revokedAt: Date | null;
  createdBy: string | null;
  messageLimit: number;
  accessCount: number;
  createdAt: Date;
}

export interface ReadSharedOptions {
  limit?: number;
  beforeSeq?: number;
}

export interface ReadSharedResult {
  sessionId: string;
  title: string | null;
  createdAt: Date;
  steps: SharedStepView[];
  nextBeforeSeq: number | null;
}

/** 分享管理视图：逐字段白名单，绝不含 shareHash。 */
export function toAgentSessionShareView(
  row: AgentSessionShare,
): AgentSessionShareView {
  return {
    id: row.id,
    sessionId: row.sessionId,
    tier: row.tier,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt ?? null,
    createdBy: row.createdBy ?? null,
    messageLimit: row.messageLimit,
    accessCount: row.accessCount,
    createdAt: row.createdAt,
  };
}

/**
 * Wave 21（w21-liveshare）：会话只读分享服务。
 *
 * - 明文分享码只在 createShare 的返回值里出现一次，DB 只存 sha256 摘要；
 * - 公开读的过期 / 撤销 / 不存在一律同形 410（LIVE_SHARE_GONE），不泄露差异；
 * - 管理面的越权与不存在一律同形 404（LIVE_SHARE_NOT_FOUND）；
 * - 公开读只返回 seq / role / content / createdAt 的步骤投影，工具调用参数
 *   绝不外泄；成功读取一次就 accessCount + 1。
 */
@Injectable()
export class AgentLiveShareService {
  constructor(
    @InjectRepository(AgentSessionShare)
    private readonly shares: Repository<AgentSessionShare>,
    private readonly sessions: AgentSessionService,
  ) {}

  /** 为会话创建只读分享：返回的 token 只此刻出现一次。 */
  async createShare(
    sessionId: string,
    options: CreateShareOptions = {},
    viewer?: AuthUser | null,
  ): Promise<CreateShareResult> {
    // Wave 41（r77 B-1）：创建分享属写操作，交接接收人只读不可创建。
    const session = await this.requireAccessibleSession(
      sessionId,
      viewer,
      "write",
    );

    const ttlHours = options.ttlHours ?? LIVE_SHARE_TTL_DEFAULT_HOURS;
    if (!isValidShareTtlHours(ttlHours)) {
      throw liveShareError("LIVE_SHARE_INVALID_TTL");
    }
    const messageLimit =
      options.messageLimit ?? LIVE_SHARE_MESSAGE_LIMIT_DEFAULT;
    if (!isValidShareMessageLimit(messageLimit)) {
      throw liveShareError("LIVE_SHARE_INVALID_LIMIT");
    }

    const token = generateShareToken();
    const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000);
    const row = this.shares.create({
      sessionId: session.id,
      shareHash: hashShareToken(token),
      tier: LIVE_SHARE_TIER_VIEW,
      expiresAt,
      revokedAt: null,
      createdBy: shareActor(viewer),
      messageLimit,
      accessCount: 0,
    });
    // adr-026-exempt: 新建分享行的首次 insert，无前置状态可断言
    const saved = await this.shares.save(row);
    return { id: saved.id, token, expiresAt: saved.expiresAt };
  }

  /** 某会话下的全部分享（createdAt 倒序）；不含摘要。 */
  async list(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<AgentSessionShareView[]> {
    await this.requireAccessibleSession(sessionId, viewer);
    const rows = await this.shares.find({
      where: { sessionId },
      order: { createdAt: "DESC", id: "DESC" },
    });
    return rows.map(toAgentSessionShareView);
  }

  /** 撤销一条分享：条件写 revokedAt IS NULL，重复撤销幂等。 */
  async revoke(
    id: string,
    viewer?: AuthUser | null,
  ): Promise<AgentSessionShareView> {
    const row = await this.shares.findOne({ where: { id } });
    if (!row) throw liveShareError("LIVE_SHARE_NOT_FOUND");
    const session = await this.sessions.findById(row.sessionId);
    // Wave 41（r77 B-1）：撤销分享属写操作，交接接收人只读不可撤销。
    if (
      !session ||
      !canAccessAgentSession(viewer, session, { mode: "write" })
    ) {
      throw liveShareError("LIVE_SHARE_NOT_FOUND");
    }

    if (row.revokedAt) return toAgentSessionShareView(row);

    const now = new Date();
    const result = await this.shares.update(
      { id: row.id, revokedAt: IsNull(), expiresAt: MoreThan(now) },
      { revokedAt: now },
    );
    if ((result.affected ?? 0) === 0) {
      const current = await this.shares.findOne({ where: { id: row.id } });
      if (current?.revokedAt) return toAgentSessionShareView(current);
      throw liveShareError("LIVE_SHARE_GONE");
    }
    return toAgentSessionShareView({ ...row, revokedAt: now });
  }

  /**
   * 按明文分享码解析分享：sha256 哈希定位 → 校验未撤销、未过期。
   * 任何不通过（不存在 / 已过期 / 已撤销 / 形状非法）都是同形 410。
   */
  async resolveByToken(token: string): Promise<AgentSessionShare> {
    if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) {
      throw liveShareError("LIVE_SHARE_GONE");
    }
    const shareHash = hashShareToken(token);
    // shareHash 声明了 select: false（credential-columns 兜底），必须显式 addSelect。
    const row = await this.shares
      .createQueryBuilder("share")
      .addSelect("share.shareHash")
      .where("share.shareHash = :shareHash", { shareHash })
      .getOne();
    if (!row || !isShareUsable(row, new Date())) {
      throw liveShareError("LIVE_SHARE_GONE");
    }
    return row;
  }

  /**
   * 公开只读：返回会话标题、创建时间与一段步骤投影。
   *
   * 可见窗口是会话最近 messageLimit 条步骤（超过的不可见）；本页从后往前
   * 取 `limit` 条（缺省为 messageLimit，封顶 messageLimit）并按 seq 升序
   * 返回。`beforeSeq` 是向前翻页的游标：只取 seq 严格小于它的更早消息，
   * nextBeforeSeq 指向下一页的游标（没有更早消息为 null）。
   */
  async readShared(
    token: string,
    options: ReadSharedOptions = {},
  ): Promise<ReadSharedResult> {
    const share = await this.resolveByToken(token);
    const session = await this.sessions.findById(share.sessionId);
    if (!session) throw liveShareError("LIVE_SHARE_GONE");

    const limit = this.resolveReadLimit(options.limit, share.messageLimit);
    const beforeSeq = options.beforeSeq;
    if (
      beforeSeq !== undefined &&
      (typeof beforeSeq !== "number" ||
        !Number.isInteger(beforeSeq) ||
        beforeSeq < 1)
    ) {
      throw liveShareError("LIVE_SHARE_INVALID_ARGUMENT");
    }

    const all = await this.sessions.listSteps(share.sessionId);
    const sorted = [...all].sort((a, b) => a.seq - b.seq);
    const window = sorted.slice(-this.resolveMessageLimit(share.messageLimit));
    const eligible =
      beforeSeq === undefined
        ? window
        : window.filter((step) => step.seq < beforeSeq);
    const page = eligible.slice(Math.max(0, eligible.length - limit));
    const hasMore = eligible.length > page.length; // mutation-residue-ok: 分页 hasMore 的正常边界判断，非翻转变异体
    const steps = page.map((step) =>
      stripStepForShare(step, share.messageLimit),
    );

    await this.shares.increment({ id: share.id }, "accessCount", 1);
    return {
      sessionId: session.id,
      title: session.title ?? null,
      createdAt: session.createdAt,
      steps,
      nextBeforeSeq: hasMore && page.length > 0 ? page[0].seq : null,
    };
  }

  private async requireAccessibleSession(
    sessionId: string,
    viewer?: AuthUser | null,
    mode: "read" | "write" = "read",
  ): Promise<AgentSession> {
    const session = await this.sessions.findById(sessionId);
    if (!session || !canAccessAgentSession(viewer, session, { mode })) {
      throw liveShareError("LIVE_SHARE_NOT_FOUND");
    }
    return session;
  }

  private resolveMessageLimit(messageLimit: number): number {
    return isValidShareMessageLimit(messageLimit)
      ? messageLimit
      : LIVE_SHARE_MESSAGE_LIMIT_DEFAULT;
  }

  private resolveReadLimit(limit: unknown, messageLimit: number): number {
    const cap = this.resolveMessageLimit(messageLimit);
    if (limit === undefined || limit === null) return cap;
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1) {
      throw liveShareError("LIVE_SHARE_INVALID_LIMIT");
    }
    return Math.min(limit, cap);
  }
}
