/**
 * C10（Wave 32）：员工侧「这个会话为什么还没开始跑」的读面**接线层**。
 *
 * 本文件**不新造任何判定**，只把既有判据换个视角暴露出去：
 *  · 积压（backlogged）⇒ 反查既有 `AgentJobLeaseService.hasLiveJob`；
 *  · 停摆（queue-stall）⇒ 既有 `AgentQueueStallService.inspect().reason`；
 *  · 空转（queue-idle）⇒ 既有 `AgentQueueIdleService.inspect().idleStuck`；
 *  · 归属 ⇒ 既有 `assertAgentSessionAccess`（与 detail 逐字同口径）。
 *
 * ## 为什么积压用 `hasLiveJob` 而不是再写一份固定键探测
 *
 * `AgentBacklogService.findSessionJobState` 探的是四个已知 jobId + 一条去重键，
 * 那是**对账全表**（一次 GET 最多 200 个 pending 会话 × 多次 Redis 往返）的形态；
 * per-session 端点只要回答「**这个**会话现在有没有可能被消费」，而
 * `hasLiveJob` 恰好覆盖两种 job 形态（① `jobId === session.id` 的首跑，
 * ② 扫 `data.sessionId` 的 resume/补跑）且 fail-safe 方向是「读不到 ⇒ 当成有」。
 * ⇒ 两者在同一格上的**保守方向一致**（都偏向「不报积压」），不存在「一个端点说
 * 积压、另一个说没积压」的漂移面。
 *
 * ## 为什么「按 owner 收窄」连 count 都要收窄
 *
 * 普通用户拿到的 `count` 若不是自己的交集大小，就等于把**全系统在排队/积压多少**
 * 报给了一个只该知道自己会话的人（等于一条免费的容量探测面）。同理
 * `probed`（本次对账了多少条 pending 会话）、`pendingJobs`（全局在排队 job 数）、
 * `waitingCount` 都是全局量 ⇒ 在 USER 分支**整挺好地移除**，而不是置 0
 * （置 0 是假事实：员工会以为「队列是空的」）。
 *
 * `truncated` 反而**必须保留**给 USER：对账有上限（`BACKLOG_PROBE_LIMIT`）或被预算
 * 截断时，「你名下没有积压」本身也是未知 —— 员工不能把「没看到自己的 id」当成
 * 「我的会话没积压」。
 *
 * ## 三态纪律（R188–R201 的同一课）
 *
 * 任何观测量读失败 / 判据服务缺席 ⇒ `degraded: true`，且**不冒充** false/0：
 *  · `stalledReason` 在 degraded 时一律 `null`（null 在这里只表示「不敢断言」，
 *    调用方必须结合 `degraded` 读，客户端在 degraded 时显示「未知」）；
 *  · `workersKnown: false` ⇒ `workers === 0` **不是事实**（那只是回落值）；
 *  · job 读取抛错 ⇒ `jobState: null` 且 `degraded: true`（不是「没有 job」）。
 */
import { Injectable } from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import { InjectRepository } from "@nestjs/typeorm";
import type { Queue } from "bullmq";
import { In, Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentBacklogService } from "./agent-backlog.service";
import { AgentJobLeaseService } from "./agent-job-lease.service";
import { AGENT_QUEUE_NAME, type AgentJobData } from "./agent.processor";
import { AgentQueueIdleService } from "./agent-queue-idle.service";
import { AgentQueueStallService } from "./agent-queue-stall.service";
import type { QueueStallReason } from "./agent-queue-stall-check";
import {
  assertAgentSessionAccess,
  viewerOwnerTokens,
} from "./agent-session-ownership";
import { AgentSessionService } from "./agent-session.service";

/**
 * 成因闭集：前两值来自停摆判据（处置不同：前者去 `resume`，后者查进程），
 * 第三值来自空转判据（worker 在册却不再消费）。三者互斥且优先级同
 * `AgentQueueIdleService` 既有的 `suppressedBy`（**停摆优先**）。
 */
export type SessionQueueStallReason = QueueStallReason | "idle-stuck";

/**
 * `GET /agent/sessions/:id/queue` 的响应。
 *
 * 六个字段各有方向，**不能**互相替代：
 *  · `hasLiveJob` —— true 表示「可能仍会被消费」，**含**租约读失败时的保守回退；
 *  · `jobState`   —— 只描述**初始 job**（`jobId = session.id`）的原始状态，用于诊断；
 *                     它**不能**单独拿来判积压（resume/补跑 job 的 id 不是会话 id）；
 *  · `backlogged` —— `pending` 且 `hasLiveJob === false`（没有任务会再消费它）；
 *  · `stalledReason` —— 全局结构性成因；`degraded` 时一律 null（不敢断言）；
 *  · `degraded`   —— 本次读数不完整 ⇒ 调用方显示「未知」，既不敢报也不敢说正常；
 *  · `workersKnown` —— `workers === 0` 是不是事实。
 */
export interface SessionQueueFacts {
  hasLiveJob: boolean;
  jobState: string | null;
  backlogged: boolean;
  stalledReason: SessionQueueStallReason | null;
  degraded: boolean;
  workersKnown: boolean;
}

/** 积压读端点（ADMIN/内部调用全量；USER 分支无 `probed`）。 */
export interface BacklogResponse {
  sessionIds: string[];
  count: number;
  /** 仅看全量视角时出现：普通用户不给「全系统有多少 pending 会话」。 */
  probed?: number;
  truncated: boolean;
}

/** 停摆读端点（USER 分支无 `pendingJobs`）。 */
export interface QueueStallResponse {
  stalled: boolean;
  reason: QueueStallReason | null;
  /** 仅看全量视角时出现：全局在排队 job 数。 */
  pendingJobs?: number;
  degraded: boolean;
  degradedCounts: boolean;
  workersKnown: boolean;
}

/** 空转读端点（USER 分支去掉三个与「别人 job」有关的量）。 */
export interface QueueIdleResponse {
  idleStuck: boolean;
  /** 仅看全量视角时出现：最老 waiting job 的年龄（描述的是别人/全队列的 job）。 */
  oldestAgeMs?: number;
  thresholdMs: number;
  /** 仅看全量视角时出现：全局 waiting 计数。 */
  waitingCount?: number;
  /** 仅看全量视角时出现：最老 job 是否重试过（那是某个具体 job 的属性）。 */
  retried?: boolean;
  suppressedBy: "queue-stall" | null;
  degraded: boolean;
  basis?: {
    wallClockMs: number;
    concurrency: number;
    tickMs: number;
    thresholdMs: number;
    formula: string;
  };
}

/** viewer 是否拥有「全量视角」：ADMIN 或内部可信调用（undefined ⇒ 行为不变）。 */
function isFullView(viewer: AuthUser | null | undefined): boolean {
  if (viewer === undefined) return true;
  return !!viewer && viewer.role === UserRole.ADMIN;
}

@Injectable()
export class AgentQueueFactsService {
  constructor(
    private readonly sessionService: AgentSessionService,
    @InjectRepository(AgentSession)
    private readonly sessions: Repository<AgentSession>,
    private readonly backlog: AgentBacklogService,
    private readonly queueStall: AgentQueueStallService,
    private readonly queueIdle: AgentQueueIdleService,
    private readonly leases: AgentJobLeaseService,
    @InjectQueue(AGENT_QUEUE_NAME)
    private readonly queue: Queue<AgentJobData>,
  ) {}

  /**
   * 一次对账后按视角收窄。
   *
   * ADMIN / 内部调用 ⇒ 逐字沿用既有报告（含 `probed`），行为不变；
   * USER（含 viewer=null 的显式无主体）⇒ 只返回**自己名下**落在积压集合里的 id，
   * `count` 是交集大小，`probed` 不出现。
   */
  async backlogForViewer(
    viewer: AuthUser | null | undefined,
  ): Promise<BacklogResponse> {
    const report = await this.backlog.findBacklogged();
    if (isFullView(viewer)) return report;
    const owned = await this.ownedAmong(report.sessionIds, viewer);
    return {
      sessionIds: owned,
      count: owned.length,
      // ⚠️ 截断对普通用户也**必须**可见（见文件头注）：它是「你没看到自己的 id
      //    不代表你没积压」的唯一线索。
      truncated: report.truncated,
    };
  }

  /** 停摆：USER 分支只留判定与三个「不完整」位，去掉全局在排队数。 */
  async stallForViewer(
    viewer: AuthUser | null | undefined,
  ): Promise<QueueStallResponse> {
    const r = await this.queueStall.inspect();
    const base: QueueStallResponse = {
      stalled: r.stalled,
      reason: r.reason,
      degraded: r.degraded,
      degradedCounts: r.degradedCounts,
      workersKnown: r.workersKnown,
    };
    return isFullView(viewer) ? { ...base, pendingJobs: r.pendingJobs } : base;
  }

  /** 空转：USER 分支去掉 `waitingCount` / `oldestAgeMs` / `retried` / `basis`。 */
  async idleForViewer(
    viewer: AuthUser | null | undefined,
  ): Promise<QueueIdleResponse> {
    const r = await this.queueIdle.inspect();
    const base: QueueIdleResponse = {
      idleStuck: r.idleStuck,
      thresholdMs: r.thresholdMs,
      suppressedBy: r.suppressedBy,
      degraded: r.degraded,
    };
    if (!isFullView(viewer)) return base;
    return {
      ...base,
      oldestAgeMs: r.oldestAgeMs,
      waitingCount: r.waitingCount,
      retried: r.retried,
      basis: r.basis,
    };
  }

  /**
   * per-session 队列事实（`GET /agent/sessions/:id/queue`）。
   *
   * 归属：`requireById`（不存在 ⇒ 404）+ `assertAgentSessionAccess`（非本人 ⇒ **同形**
   * 404，不泄露会话存在性）——与 detail 的读面口径逐字一致。
   */
  async sessionFacts(
    viewer: AuthUser | null | undefined,
    sessionId: string,
  ): Promise<SessionQueueFacts> {
    const session = await this.sessionService.requireById(sessionId);
    assertAgentSessionAccess(viewer, session);
    return this.probe(session.id, session.status);
  }

  /** 三个观测量并发读；任一失败只记 `degraded`，绝不冒充 false/0。 */
  private async probe(
    sessionId: string,
    status: string,
  ): Promise<SessionQueueFacts> {
    let degraded = false;

    let jobState: string | null = null;
    try {
      const job = await this.queue.getJob(sessionId);
      // null = 队列里没有这个 id 的 job。**不是**「会话没有活 job」——
      // resume/补跑 job 的 id 由 BullMQ 生成，只有 `hasLiveJob` 覆盖它们。
      jobState = job ? await job.getState() : null;
    } catch {
      // 读不到 ≠ 没有：`jobState` 留 null 并标 degraded，让调用方显示未知。
      degraded = true;
    }

    // 租约判据的 fail-safe 方向是「读不到 ⇒ true」（宁可少接管，不可双跑）。
    // ⇒ `hasLiveJob === true` 不保证「真有 job」；`degraded` 是唯一能表达
    //   「这次读不可信」的位（客户端据此显示未知，见 session-queue-view.ts）。
    let hasLiveJob = true;
    try {
      hasLiveJob = await this.leases.hasLiveJob(sessionId);
    } catch {
      degraded = true;
      hasLiveJob = true;
    }

    // 服务缺席（只可能发生在测试装配）或 inspect() 整体抛出 ⇒ 视为「读不到」，
    // 既不报停摆也不报正常。两者都并发读：判据本身互不依赖（只为省一次往返）。
    const readStall = async () => {
      if (!this.queueStall) {
        degraded = true;
        return null;
      }
      try {
        return await this.queueStall.inspect();
      } catch {
        degraded = true;
        return null;
      }
    };
    const readIdle = async () => {
      if (!this.queueIdle) {
        degraded = true;
        return null;
      }
      try {
        return await this.queueIdle.inspect();
      } catch {
        degraded = true;
        return null;
      }
    };
    const [stall, idle] = await Promise.all([readStall(), readIdle()]);

    if (!stall || stall.degraded) degraded = true;
    if (!idle || idle.degraded) degraded = true;
    const stalledReason: SessionQueueStallReason | null =
      !stall || stall.degraded
        ? null
        : (stall.reason ??
          (!idle || idle.degraded || !idle.idleStuck ? null : "idle-stuck"));

    return {
      hasLiveJob,
      jobState,
      // 只有 `pending` 才谈得上积压：`waiting_input` 等审批、`running` 在跑，
      // 本来就不该有（或已没有）一条待消费的 job。
      backlogged: status === "pending" && hasLiveJob === false,
      stalledReason,
      degraded,
      // 停摆服务缺席/读失败 ⇒ workers 未知（false 是诚实的：0 不是事实）。
      workersKnown: stall ? stall.workersKnown : false,
    };
  }

  /**
   * 从积压集合里挑出**该 viewer 名下**的那些（顺序沿用服务端返回顺序）。
   *
   * 归属口径**复用** `viewerOwnerTokens`（`user:<username>` / `user:<id>` / 裸值三形），
   * 不在这里写第二套匹配规则；`viewer` 为 null ⇒ 空集（fail-closed）。
   */
  private async ownedAmong(
    sessionIds: string[],
    viewer: AuthUser | null | undefined,
  ): Promise<string[]> {
    if (!sessionIds.length || !viewer) return [];
    const tokens = viewerOwnerTokens(viewer);
    if (!tokens.length) return [];
    const rows = await this.sessions.find({
      where: { id: In(sessionIds), createdBy: In(tokens) },
      select: { id: true },
    });
    const owned = new Set(rows.map((row) => row.id));
    return sessionIds.filter((id) => owned.has(id));
  }
}
