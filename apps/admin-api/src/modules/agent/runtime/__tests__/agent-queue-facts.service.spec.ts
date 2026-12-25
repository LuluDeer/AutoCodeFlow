/**
 * C10（Wave 32）· 员工侧队列读面：**成因矩阵 × 归属过滤 × 三态**（内存替身）。
 *
 * 本文件钉的四件事（每一条都对应一个「以前会静默说谎」的位置）：
 *  ① **成因矩阵**：`pending` 且无活 job ⇒ 积压；`pending` 且有活 job ⇒ 排队中；
 *     `waiting_input` / `running` 恒**不**是积压（它们本来就不该有待消费的 job）；
 *  ② **归属过滤**：普通用户只拿「自己名下 ∩ 积压集合」，`count` 是交集大小、
 *     **没有** `probed`（全局 pending 量）；他人的会话与非本人的会话读 `/queue`
 *     一律**同形** `AGENT_SESSION_NOT_FOUND`；
 *  ③ **三态**：任一观测量读失败 / 判据服务缺席 ⇒ `degraded: true`，且
 *     `stalledReason` 为 null、`workersKnown` 为 false —— **绝不**冒充 false/0；
 *  ④ **admins 不变**：ADMIN 与内部可信调用（viewer=undefined）逐字沿用既有全量报告。
 *
 * 为什么用**真的** `AgentQueueStallService` / `AgentQueueIdleService` + 假队列：
 * `stalledReason` 的推导依赖这两条判据的既有语义（停摆优先、空转让位）。用假的
 * 「判据服务」会让本文件与那两条判据各维护一份条件（漂移源，R399 的反面）。
 */
import { AppError } from "../../../../common/errors/app-error";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import { classifyJobState, isBacklogged } from "../agent-backlog-check";
import { AgentJobLeaseService } from "../agent-job-lease.service";
import type { BacklogReport } from "../agent-backlog.service";
import { AgentQueueFactsService } from "../agent-queue-facts.service";
import { AgentQueueIdleService } from "../agent-queue-idle.service";
import { AgentQueueStallService } from "../agent-queue-stall.service";

const mkUser = (id: number, username: string, role: UserRole): AuthUser =>
  ({
    id,
    username,
    email: `${username}@example.test`,
    role,
    isActive: true,
  }) as AuthUser;

const ALICE = mkUser(11, "alice", UserRole.USER);
const BOB = mkUser(22, "bob", UserRole.USER);
const ADMIN = mkUser(1, "root", UserRole.ADMIN);

/** TypeORM `In()` 里的值（`FindOperator` 的 `value` getter / `_value` 双形）。 */
function opValues<T>(op: unknown): T[] {
  const anyOp = op as { value?: T[]; _value?: T[] };
  return anyOp.value ?? anyOp._value ?? [];
}

interface QueueOpts {
  waiting?: number;
  delayed?: number;
  prioritized?: number;
  active?: number;
  workers?: number;
  paused?: boolean;
  /** 这些观测量读失败（抛错）。 */
  failFor?: string[];
  /** 最老 waiting job 的入队时刻（默认 1 小时前）。 */
  oldestTimestamp?: number;
  /** `getJob(sessionId)` 的行为：`undefined` = 没有这个 id 的 job。 */
  jobState?: string;
  /** `getJob` 本身抛错（Redis 不可用）。 */
  jobThrows?: boolean;
}

function queueOf(opts: QueueOpts = {}) {
  const fail = (name: string) => {
    if (opts.failFor?.includes(name)) throw new Error(`${name} down`);
  };
  return {
    getWaitingCount: jest.fn(async () => {
      fail("waiting");
      return opts.waiting ?? 0;
    }),
    getDelayedCount: jest.fn(async () => {
      fail("delayed");
      return opts.delayed ?? 0;
    }),
    getPrioritizedCount: jest.fn(async () => {
      fail("prioritized");
      return opts.prioritized ?? 0;
    }),
    getActiveCount: jest.fn(async () => {
      fail("active");
      return opts.active ?? 0;
    }),
    getWorkersCount: jest.fn(async () => {
      fail("workers");
      return opts.workers ?? 1;
    }),
    isPaused: jest.fn(async () => {
      fail("paused");
      return opts.paused ?? false;
    }),
    getWaiting: jest.fn(async () => {
      fail("waiting");
      if ((opts.waiting ?? 0) <= 0) return [];
      return [
        {
          id: "job-oldest",
          timestamp: opts.oldestTimestamp ?? Date.now() - 3_600_000,
          attemptsStarted: 0,
        },
      ];
    }),
    getJob: jest.fn(async (id: string) => {
      if (opts.jobThrows) throw new Error("redis down");
      if (!opts.jobState) return null;
      return { id, getState: jest.fn(async () => opts.jobState) };
    }),
    getJobs: jest.fn(async () => []),
  };
}

/** 阈值 = wallClockMs × 并发 + 一拍；fake config 让空转判定可确定。 */
const fakeConfig = {
  get: (key: string) =>
    key === "agent.budget.wallClockMs" || key === "executor.heartbeatInterval"
      ? 1000
      : undefined,
};

interface HarnessOpts {
  session?: { id: string; status: string; createdBy: string | null } | null;
  backlogReport?: Partial<BacklogReport>;
  queue?: QueueOpts;
  /** 假租约判据的返回值；`"throws"` = 让它抛错（覆盖本服务的 catch 分支）。 */
  lease?: boolean | "throws";
  /** 判据服务缺席（只可能发生在测试装配里）。 */
  stallAbsent?: boolean;
  idleAbsent?: boolean;
  /** 归属表：sessionId → createdBy（供 `ownedAmong` 的 repo 假件求交）。 */
  ownership?: Record<string, string>;
}

function harness(opts: HarnessOpts = {}) {
  const session = opts.session ?? {
    id: "s-1",
    status: "pending",
    createdBy: "user:11",
  };
  const sessionService = {
    requireById: jest.fn(async (id: string) => {
      if (!session || session.id !== id) {
        throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId: id });
      }
      return session;
    }),
  };
  const queue = queueOf(opts.queue);
  const ownership = opts.ownership ?? {};
  const rows = {
    find: jest.fn(
      async (q: { where?: { id?: unknown; createdBy?: unknown } }) => {
        const ids = opValues<string>(q.where?.id);
        const tokens = opValues<string>(q.where?.createdBy);
        return Object.entries(ownership)
          .filter(
            ([id, createdBy]) => ids.includes(id) && tokens.includes(createdBy),
          )
          .map(([id]) => ({ id }));
      },
    ),
  };
  const backlog = {
    findBacklogged: jest.fn(async () => ({
      sessionIds: [],
      count: 0,
      probed: 0,
      truncated: false,
      ...opts.backlogReport,
    })),
  };
  const stall = opts.stallAbsent
    ? null
    : new AgentQueueStallService(queue as never, fakeConfig as never);
  const idle = opts.idleAbsent
    ? null
    : new AgentQueueIdleService(queue as never, fakeConfig as never);
  const leases = {
    hasLiveJob: jest.fn(async () => {
      if (opts.lease === "throws") throw new Error("lease down");
      return opts.lease ?? true;
    }),
  };
  const svc = new AgentQueueFactsService(
    sessionService as never,
    rows as never,
    backlog as never,
    stall as never,
    idle as never,
    leases as never,
    queue as never,
  );
  return { svc, queue, rows, backlog, leases, stall, idle };
}

describe("C10 · /queue 成因矩阵", () => {
  it("① pending 且无活 job ⇒ 积压（jobState=finished 不能被当成 present）", async () => {
    const h = harness({ queue: { jobState: "completed" }, lease: false });
    const facts = await h.svc.sessionFacts(ALICE, "s-1");
    expect(facts.backlogged).toBe(true);
    expect(facts.hasLiveJob).toBe(false);
    // 如实透出原始状态：客户端据此区分「补跑被旧 retained job 遮住」这类诊断场景。
    expect(facts.jobState).toBe("completed");
    expect(facts.degraded).toBe(false);
  });

  it("② pending 且有活 job ⇒ 排队中（不是积压）", async () => {
    const h = harness({ queue: { jobState: "waiting" }, lease: true });
    const facts = await h.svc.sessionFacts(ALICE, "s-1");
    expect(facts.backlogged).toBe(false);
    expect(facts.hasLiveJob).toBe(true);
    expect(facts.jobState).toBe("waiting");
    expect(facts.stalledReason).toBeNull();
  });

  it.each(["waiting_input", "running", "succeeded"])(
    "③④ status=%s 且无活 job ⇒ **不**是积压（非 pending 本来就不该有待消费 job）",
    async (status) => {
      const h = harness({
        session: { id: "s-1", status, createdBy: "user:11" },
        queue: { jobState: "completed" },
        lease: false,
      });
      const facts = await h.svc.sessionFacts(ALICE, "s-1");
      expect(facts.backlogged).toBe(false);
      expect(facts.hasLiveJob).toBe(false);
    },
  );

  it("⑤ 队列被暂停 ⇒ stalledReason=paused（复用真实停摆判据）", async () => {
    const h = harness({
      queue: { waiting: 3, paused: true, workers: 2 },
      lease: true,
    });
    const facts = await h.svc.sessionFacts(ALICE, "s-1");
    expect(facts.stalledReason).toBe("paused");
    expect(facts.degraded).toBe(false);
    expect(facts.workersKnown).toBe(true);
  });

  it("⑥ 一个 worker 都没注册 ⇒ stalledReason=no-worker", async () => {
    const h = harness({ queue: { waiting: 2, workers: 0 }, lease: true });
    const facts = await h.svc.sessionFacts(ALICE, "s-1");
    expect(facts.stalledReason).toBe("no-worker");
    expect(facts.workersKnown).toBe(true);
  });

  it("⑦ worker 在册却不再消费 ⇒ stalledReason=idle-stuck（复用真实空转判据）", async () => {
    const h = harness({
      queue: {
        waiting: 1,
        workers: 1,
        active: 0,
        oldestTimestamp: Date.now() - 3_600_000,
      },
      lease: true,
    });
    const facts = await h.svc.sessionFacts(ALICE, "s-1");
    expect(facts.stalledReason).toBe("idle-stuck");
    expect(facts.degraded).toBe(false);
  });

  it("⑧ 停摆判据读失败 ⇒ degraded=true 且**不断言**成因、workers 未知", async () => {
    const h = harness({
      queue: { failFor: ["workers"], waiting: 2 },
      lease: true,
    });
    const facts = await h.svc.sessionFacts(ALICE, "s-1");
    expect(facts.degraded).toBe(true);
    // ⚠️ null 在这里只表示「不敢断言」——客户端必须结合 degraded 显示「未知」。
    expect(facts.stalledReason).toBeNull();
    expect(facts.workersKnown).toBe(false);
  });

  it("⑨ job 读取抛错 ⇒ degraded=true、jobState=null（不是「没有 job」）", async () => {
    const h = harness({ queue: { jobThrows: true }, lease: false });
    const facts = await h.svc.sessionFacts(ALICE, "s-1");
    expect(facts.degraded).toBe(true);
    expect(facts.jobState).toBeNull();
    // 租约判据自己读到了 false ⇒ 仍如实给出（degraded 只表示「本次读数不完整」）。
    expect(facts.hasLiveJob).toBe(false);
    // `backlogged` 只由「pending + 租约判据」决定，**不**由 jobState 决定：后者只覆盖
    // 初始 job 一种形态，拿它判积压会在「补跑在途」时误报（R216 的教训）。
    expect(facts.backlogged).toBe(true);
  });

  it("⑩ 判据服务缺席 ⇒ degraded=true、workersKnown=false、绝不冒充 false/0", async () => {
    const h = harness({ stallAbsent: true, idleAbsent: true, lease: true });
    const facts = await h.svc.sessionFacts(ALICE, "s-1");
    expect(facts.degraded).toBe(true);
    expect(facts.stalledReason).toBeNull();
    expect(facts.workersKnown).toBe(false);
  });

  it("⑪ 租约读失败 ⇒ hasLiveJob 按 fail-safe 仍是 true，但 degraded 暴露了不确定", async () => {
    const h = harness({ lease: "throws", queue: { jobState: "waiting" } });
    const facts = await h.svc.sessionFacts(ALICE, "s-1");
    expect(facts.hasLiveJob).toBe(true);
    expect(facts.degraded).toBe(true);
  });

  it("⑫ 队列里没有这个 id 的 job ⇒ jobState=null 且**不**因此 degraded", async () => {
    const h = harness({ lease: true });
    const facts = await h.svc.sessionFacts(ALICE, "s-1");
    expect(facts.jobState).toBeNull();
    expect(facts.degraded).toBe(false);
    expect(facts.hasLiveJob).toBe(true);
  });

  it("⑬ 真实 AgentJobLeaseService 的 fail-safe 方向（本端点无法区分「真有 job」与「读不到」）", async () => {
    // 这条是**边界声明**：租约判据自己吞掉异常并返回 true ⇒ 本服务只能靠 degraded
    // 表达「这次读不可信」，`hasLiveJob=true` 本身不能当作事实。见回报的未验证边界。
    const leaseQueue = {
      getJob: jest.fn(async () => {
        throw new Error("redis down");
      }),
      getJobs: jest.fn(async () => []),
    };
    await expect(
      new AgentJobLeaseService(leaseQueue as never).hasLiveJob("s-1"),
    ).resolves.toBe(true);
  });

  it("⑬b 初始 job 形态上，`backlogged` 与既有积压判据（classifyJobState + isBacklogged）**同结论**", async () => {
    // 这是「不新造判据」的可执行证据：把既有纯函数的结论与本端点的结论逐格对拍。
    // ⚠️ 只覆盖**初始 job**（jobId=session.id）这一形态；resume/补跑 job 的 id 由
    // BullMQ 生成，靠 `hasLiveJob` 的 `data.sessionId` 扫描覆盖（那正是租约判据
    // 存在的理由，也是本端点不用「只看初始 job」判积压的原因——R216 的误报）。
    const matrix = [
      { raw: "waiting", live: true },
      { raw: "delayed", live: true },
      { raw: "active", live: true },
      { raw: "completed", live: false },
      { raw: "failed", live: false },
      { raw: undefined, live: false },
    ] as const;
    for (const { raw, live } of matrix) {
      const authoritative = isBacklogged({
        sessionId: "s-1",
        jobState: classifyJobState(raw),
      });
      const h = harness({
        queue: raw ? { jobState: raw } : {},
        lease: live,
      });
      const facts = await h.svc.sessionFacts(ALICE, "s-1");
      expect([raw, facts.backlogged]).toEqual([raw, authoritative]);
    }
  });
});

describe("C10 · 归属过滤（他会话与不存在同形 404）", () => {
  it("⑭ 普通用户读他人会话 ⇒ AGENT_SESSION_NOT_FOUND（不泄露存在性）", async () => {
    const h = harness({
      session: { id: "s-1", status: "pending", createdBy: "user:22" },
    });
    await expect(h.svc.sessionFacts(ALICE, "s-1")).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
    // 且**零副作用**：判据一次都没跑（越权读不该产生任何队列往返）。
    expect(h.queue.getJob).not.toHaveBeenCalled();
    expect(h.leases.hasLiveJob).not.toHaveBeenCalled();
    expect(h.queue.getWaitingCount).not.toHaveBeenCalled();
    expect(h.queue.getWorkersCount).not.toHaveBeenCalled();
  });

  it("⑮ 不存在的会话 ⇒ 与⑭**同形**的错误码（无法区分「没有」与「不是你的」）", async () => {
    const h = harness({ session: null });
    await expect(h.svc.sessionFacts(ALICE, "s-404")).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
  });

  it("⑯ 管理员与内部可信调用（viewer=undefined）可读他人会话", async () => {
    const h = harness({
      session: { id: "s-1", status: "pending", createdBy: "user:22" },
      lease: false,
    });
    await expect(h.svc.sessionFacts(ADMIN, "s-1")).resolves.toMatchObject({
      backlogged: true,
    });
    await expect(h.svc.sessionFacts(undefined, "s-1")).resolves.toMatchObject({
      backlogged: true,
    });
  });
});

describe("C10 · 三个全局端点按 owner 收窄", () => {
  const REPORT: Partial<BacklogReport> = {
    sessionIds: ["s-alice", "s-bob", "s-nobody"],
    count: 3,
    probed: 57,
    truncated: false,
  };
  const OWNERSHIP = {
    "s-alice": "user:11",
    "s-bob": "user:22",
    "s-nobody": "system:cron",
  };

  it("⑰ ADMIN / 内部调用逐字沿用全量报告（含 probed）", async () => {
    const h = harness({ backlogReport: REPORT });
    const admin = await h.svc.backlogForViewer(ADMIN);
    expect(admin.sessionIds).toEqual(["s-alice", "s-bob", "s-nobody"]);
    expect(admin.count).toBe(3);
    expect(admin.probed).toBe(57);
    const internal = await h.svc.backlogForViewer(undefined);
    expect(internal.probed).toBe(57);
  });

  it("⑱ 普通用户只拿自己名下交集，且**不给**全局 probed", async () => {
    const h = harness({ backlogReport: REPORT, ownership: OWNERSHIP });
    const alice = await h.svc.backlogForViewer(ALICE);
    expect(alice.sessionIds).toEqual(["s-alice"]);
    // count 必须是**交集大小**：给全局 count 等于一条免费的容量探测面。
    expect(alice.count).toBe(1);
    expect(alice).not.toHaveProperty("probed");
    expect(h.rows.find).toHaveBeenCalledTimes(1);

    const bob = await h.svc.backlogForViewer(BOB);
    expect(bob.sessionIds).toEqual(["s-bob"]);
  });

  it("⑲ truncated 对普通用户**保留**（截断时「你没积压」也是未知，不能伪装成 0）", async () => {
    const h = harness({
      backlogReport: { ...REPORT, truncated: true },
      ownership: OWNERSHIP,
    });
    const alice = await h.svc.backlogForViewer(ALICE);
    expect(alice.truncated).toBe(true);
  });

  it("⑳ viewer=null（显式无主体）⇒ 空集，fail-closed", async () => {
    const h = harness({ backlogReport: REPORT, ownership: OWNERSHIP });
    const none = await h.svc.backlogForViewer(null);
    expect(none.sessionIds).toEqual([]);
    expect(none.count).toBe(0);
    // 没有主体也**不**能省掉截断事实：它仍然会拿到 truncated。
    expect(none.truncated).toBe(false);
  });

  it("㉑ 停摆：普通用户看不到全局 pendingJobs，管理员看得到（三个「不完整」位两边都在）", async () => {
    const h = harness({ queue: { waiting: 4, workers: 0 } });
    const user = await h.svc.stallForViewer(ALICE);
    expect(user.stalled).toBe(true);
    expect(user.reason).toBe("no-worker");
    expect(user).not.toHaveProperty("pendingJobs");
    expect(user.degraded).toBe(false);
    expect(user.degradedCounts).toBe(false);
    expect(user.workersKnown).toBe(true);

    const admin = await h.svc.stallForViewer(ADMIN);
    expect(admin.pendingJobs).toBe(4);
  });

  it("㉒ 空转：普通用户看不到 waitingCount/最老 job 年龄/是否重试过/basis", async () => {
    const h = harness({ queue: { waiting: 1, workers: 1, active: 0 } });
    const user = await h.svc.idleForViewer(ALICE);
    expect(user).not.toHaveProperty("waitingCount");
    expect(user).not.toHaveProperty("oldestAgeMs");
    expect(user).not.toHaveProperty("retried");
    expect(user).not.toHaveProperty("basis");
    // 阈值是配置推导（不是他人数据），保留以便解释判定。
    expect(typeof user.thresholdMs).toBe("number");
    expect(user.suppressedBy).toBeNull();

    const admin = await h.svc.idleForViewer(ADMIN);
    expect(admin.waitingCount).toBe(1);
    expect(admin).toHaveProperty("basis");
  });
});
