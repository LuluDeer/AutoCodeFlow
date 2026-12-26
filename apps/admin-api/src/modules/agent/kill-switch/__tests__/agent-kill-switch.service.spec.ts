/**
 * Wave 19（w19-kill-switch）· Agent 全局紧急停机闸的**内存替身**单测。
 *
 * 覆盖（均为第 2 级单测，未接真实 PG）：
 *   - global 拉闸 → isPaused() 真；
 *   - project scope 只匹配自己（不误伤别的项目/全局）；
 *   - global 优先：global 拉闸时任何 project 查询都真；
 *   - resume（global / project）→ isPaused 假；
 *   - upsert 幂等：同键重复 setSwitch 只有一行；
 *   - reason 空/纯空白拒绝（KILL_SWITCH_INVALID 400）。
 */
import { ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter } from "node:events";
import type Redis from "ioredis";

import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import {
  AgentKillSwitchService,
  KILL_SWITCH_CACHE_TTL_MS,
} from "../agent-kill-switch.service";
import {
  KILL_SWITCH_EVICT_CHANNEL,
  KillSwitchCacheSyncService,
} from "../kill-switch-cache-sync.service";

interface StoredRow {
  id: string;
  scope: string;
  scopeId: string | null;
  paused: boolean;
  reason: string;
  by: string;
  createdAt: Date;
  updatedAt: Date;
}

/** 极简内存替身：只实现 service 用到的 find / upsert 两法（upsert 模拟 ON CONFLICT 语义）。 */
class FakeKillSwitchRepo {
  rows: StoredRow[] = [];
  findCalls = 0;
  upsertCalls = 0;
  lastUpsertOptions: unknown;
  private seq = 0;
  private readonly now = new Date("2026-01-01T00:00:00.000Z");

  async find(): Promise<StoredRow[]> {
    this.findCalls += 1;
    return this.rows.map((row) => ({ ...row }));
  }

  async upsert(
    entity: Partial<StoredRow>,
    options?: unknown,
  ): Promise<unknown> {
    this.upsertCalls += 1;
    this.lastUpsertOptions = options;
    const scope = entity.scope as string;
    const scopeId = (entity.scopeId ?? null) as string | null;
    const existing = this.rows.find(
      (row) => row.scope === scope && row.scopeId === scopeId,
    );
    if (existing) {
      existing.paused = entity.paused === true;
      existing.reason = entity.reason as string;
      existing.by = entity.by as string;
      existing.updatedAt = this.now;
      return { identifiers: [{ id: existing.id }] };
    }
    const row: StoredRow = {
      id: `row-${++this.seq}`,
      scope,
      scopeId,
      paused: entity.paused === true,
      reason: entity.reason as string,
      by: entity.by as string,
      createdAt: this.now,
      updatedAt: this.now,
    };
    this.rows.push(row);
    return { identifiers: [{ id: row.id }] };
  }
}

function adminViewer(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 1,
    username: "root",
    email: "root@example.com",
    role: UserRole.ADMIN,
    isActive: true,
    ...overrides,
  };
}

function makeService(): {
  svc: AgentKillSwitchService;
  repo: FakeKillSwitchRepo;
} {
  const repo = new FakeKillSwitchRepo();
  const svc = new AgentKillSwitchService(repo as never);
  return { svc, repo };
}

describe("Wave 19 · AgentKillSwitchService（内存替身）", () => {
  it("初始 getState：global 为 null、projects 为空", async () => {
    const { svc } = makeService();
    await expect(svc.getState()).resolves.toEqual({
      global: null,
      projects: [],
    });
    await expect(svc.isPaused()).resolves.toBe(false);
  });

  it("global 拉闸 → isPaused() 为真，getState 带 paused/reason/by/at", async () => {
    const { svc } = makeService();
    await svc.setSwitch({ paused: true, reason: "事故应急" }, adminViewer());

    await expect(svc.isPaused()).resolves.toBe(true);
    const state = await svc.getState();
    expect(state.global).toMatchObject({
      paused: true,
      reason: "事故应急",
      by: "root",
    });
    expect(state.global?.at).toBe("2026-01-01T00:00:00.000Z");
  });

  it("project scope 只匹配自己：p1 拉闸不影响 p2 和全局", async () => {
    const { svc } = makeService();
    await svc.setSwitch(
      { scope: "project", scopeId: "p1", paused: true, reason: "p1 事故" },
      adminViewer(),
    );

    await expect(svc.isPaused("project", "p1")).resolves.toBe(true);
    await expect(svc.isPaused("project", "p2")).resolves.toBe(false);
    await expect(svc.isPaused()).resolves.toBe(false);
    await expect(svc.isPaused("global")).resolves.toBe(false);

    const state = await svc.getState();
    expect(state.global).toBeNull();
    expect(state.projects).toHaveLength(1);
    expect(state.projects[0]).toMatchObject({
      scopeId: "p1",
      paused: true,
      reason: "p1 事故",
    });
  });

  it("global 优先：global 拉闸时任何 project 查询都判真", async () => {
    const { svc } = makeService();
    await svc.setSwitch(
      { scope: "project", scopeId: "p1", paused: false, reason: "p1 已恢复" },
      adminViewer(),
    );
    await svc.setSwitch(
      { scope: "global", paused: true, reason: "全局" },
      adminViewer(),
    );

    await expect(svc.isPaused("project", "p1")).resolves.toBe(true);
    await expect(svc.isPaused("project", "p2")).resolves.toBe(true);
  });

  it("resume：global/project 恢复后 isPaused 变假，且状态行仍在（paused=false）", async () => {
    const { svc } = makeService();
    await svc.setSwitch({ paused: true, reason: "拉闸" }, adminViewer());
    await svc.resume("global", null, adminViewer());
    await expect(svc.isPaused()).resolves.toBe(false);
    expect((await svc.getState()).global).toMatchObject({ paused: false });

    await svc.setSwitch(
      { scope: "project", scopeId: "p1", paused: true, reason: "项目拉闸" },
      adminViewer(),
    );
    await svc.resume("project", "p1", adminViewer());
    await expect(svc.isPaused("project", "p1")).resolves.toBe(false);
  });

  it("upsert 幂等：同 (scope, scopeId) 重复 setSwitch 只保留一行（覆盖而非新增）", async () => {
    const { svc, repo } = makeService();
    await svc.setSwitch({ paused: true, reason: "第一次" }, adminViewer());
    await svc.setSwitch({ paused: true, reason: "第二次" }, adminViewer());

    expect(repo.rows).toHaveLength(1);
    expect(repo.upsertCalls).toBe(2);
    expect(repo.rows[0]).toMatchObject({
      scope: "global",
      scopeId: "",
      paused: true,
      reason: "第二次",
    });
    // 走的是 ON CONFLICT 的 upsert（唯一约束冲突目标 = (scope, scopeId)）
    expect(repo.lastUpsertOptions).toMatchObject({
      conflictPaths: ["scope", "scopeId"],
    });
  });

  it("reason 空/纯空白拒绝：抛 KILL_SWITCH_INVALID 400，不落行", async () => {
    const { svc, repo } = makeService();
    await expect(
      svc.setSwitch({ paused: true, reason: "   " }, adminViewer()),
    ).rejects.toMatchObject({ errorCode: "KILL_SWITCH_INVALID" });
    await expect(
      svc.setSwitch({ paused: true, reason: "" }, adminViewer()),
    ).rejects.toMatchObject({ errorCode: "KILL_SWITCH_INVALID" });
    expect(repo.rows).toHaveLength(0);
  });

  it("scope 非法 / project 缺 scopeId / scope=global 带 scopeId 均拒绝", async () => {
    const { svc } = makeService();
    await expect(
      svc.setSwitch(
        { scope: "all" as never, paused: true, reason: "x" },
        adminViewer(),
      ),
    ).rejects.toMatchObject({ errorCode: "KILL_SWITCH_INVALID" });
    await expect(
      svc.setSwitch(
        { scope: "project", paused: true, reason: "x" },
        adminViewer(),
      ),
    ).rejects.toMatchObject({ errorCode: "KILL_SWITCH_INVALID" });
    await expect(
      svc.setSwitch(
        { scope: "global", scopeId: "p1", paused: true, reason: "x" },
        adminViewer(),
      ),
    ).rejects.toMatchObject({ errorCode: "KILL_SWITCH_INVALID" });
  });

  it("scope 省略但传了 scopeId → 按 project 处理；by 取 viewer.username", async () => {
    const { svc } = makeService();
    await svc.setSwitch(
      { scopeId: "p9", paused: true, reason: "约定" },
      adminViewer(),
    );
    await expect(svc.isPaused("project", "p9")).resolves.toBe(true);
    expect((await svc.getState()).projects[0].by).toBe("root");
  });

  it("audit 可选：注入后每次 setSwitch/resume 走 audit.log，缺席 fail-open", async () => {
    const repo = new FakeKillSwitchRepo();
    const auditLog = jest.fn(
      async (_payload: Record<string, unknown>) => undefined,
    );
    const audit = { log: auditLog };
    const svc = new AgentKillSwitchService(repo as never, audit as never);
    await svc.setSwitch({ paused: true, reason: "事故" }, adminViewer());
    await svc.resume("global", null, adminViewer());
    expect(auditLog).toHaveBeenCalledTimes(2);
    expect(auditLog.mock.calls[0][0]).toMatchObject({
      action: "agent.kill_switch.set",
      resource: "agent_kill_switch",
    });
  });
});

class FakeRedis extends EventEmitter {
  published: Array<{ channel: string; payload: string }> = [];
  subscribed: string[] = [];
  quitCalled = 0;
  status = "ready";
  publishError: Error | null = null;

  async subscribe(channel: string): Promise<void> {
    this.subscribed.push(channel);
  }

  async publish(channel: string, payload: string): Promise<number> {
    if (this.publishError) throw this.publishError;
    if (this.status !== "ready") {
      throw new Error("Stream is closed in connecting state");
    }
    this.published.push({ channel, payload });
    return 1;
  }

  async quit(): Promise<void> {
    this.quitCalled += 1;
  }

  disconnect(): void {
    /* no-op */
  }
}

class TestableKillSwitchCacheSync extends KillSwitchCacheSyncService {
  constructor(
    private readonly testSubscriber: FakeRedis,
    private readonly testPublisher: FakeRedis,
  ) {
    super({ get: () => undefined } as unknown as ConfigService);
  }

  protected override createPublisherClient(): Redis {
    return this.testPublisher as unknown as Redis;
  }

  protected override createSubscriberClient(): Redis {
    return this.testSubscriber as unknown as Redis;
  }
}

describe("W45-1 · AgentKillSwitchService 2s TTL 缓存、硬熔断闸门与 Redis 跨实例失效", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("checkRuntimeAllowed 命中 2s TTL 缓存（热路径零 DB 压力），过期后自动回源", async () => {
    let clock = 1_700_000_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => clock);

    const { svc, repo } = makeService();
    await expect(svc.checkRuntimeAllowed("p1")).resolves.toEqual({
      allowed: true,
    });
    expect(repo.findCalls).toBe(1);

    // 2s 内连续多次命中 global 与 project:p1 缓存，不查库
    clock += 1_000;
    await expect(svc.checkRuntimeAllowed()).resolves.toEqual({ allowed: true });
    await expect(svc.checkRuntimeAllowed("p1")).resolves.toEqual({
      allowed: true,
    });
    await expect(svc.isPaused("project", "p1")).resolves.toBe(false);
    expect(repo.findCalls).toBe(1);

    // 跨过 2s TTL 窗口 → 重新查库
    clock += KILL_SWITCH_CACHE_TTL_MS;
    await expect(svc.checkRuntimeAllowed("p1")).resolves.toEqual({
      allowed: true,
    });
    expect(repo.findCalls).toBe(2);
  });

  it("pause() / resume() 立刻清本地缓存并生效；assertRuntimeAllowed 抛 503 KILL_SWITCH_ACTIVE", async () => {
    const clock = 1_700_000_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => clock);

    const { svc } = makeService();
    // 预热缓存为放行态
    await expect(svc.checkRuntimeAllowed("p1")).resolves.toEqual({
      allowed: true,
    });

    // 项目级 pause 立即清本地缓存（不需等 2s TTL）
    await svc.pause("project", "p1", adminViewer(), "项目异常熔断");
    await expect(svc.checkRuntimeAllowed("p1")).resolves.toEqual({
      allowed: false,
      scope: "project:p1",
      reason: "项目异常熔断",
      pausedAt: "2026-01-01T00:00:00.000Z",
    });
    await expect(svc.checkRuntimeAllowed("p2")).resolves.toEqual({
      allowed: true,
    });

    // assertRuntimeAllowed 命中拉闸 → 503 AppError (ServiceUnavailableException)
    let caught: unknown;
    try {
      await svc.assertRuntimeAllowed("p1");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ServiceUnavailableException);
    expect(caught).toMatchObject({
      errorCode: "KILL_SWITCH_ACTIVE",
      params: {
        scope: "project:p1",
        reason: "项目异常熔断",
        pausedAt: "2026-01-01T00:00:00.000Z",
      },
    });
    await expect(svc.assertRuntimeAllowed("p2")).resolves.toBeUndefined();

    // 全局 pause 优先级高于项目态
    await svc.pause("global", null, adminViewer(), "全局事故停机");
    await expect(svc.checkRuntimeAllowed("p1")).resolves.toMatchObject({
      allowed: false,
      scope: "global",
      reason: "全局事故停机",
    });

    // resume 立刻恢复
    await svc.resume("global", null, adminViewer(), "全局恢复");
    await svc.resume("project", "p1", adminViewer(), "项目恢复");
    await expect(svc.assertRuntimeAllowed("p1")).resolves.toBeUndefined();
  });

  it("getActiveSnapshot 仅返回当前拉闸态（排除已恢复行），且走 2s TTL 缓存并在写后失效", async () => {
    let clock = 1_700_000_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => clock);

    const { svc, repo } = makeService();
    await svc.pause("project", "p2", adminViewer(), "p2 熔断");
    await svc.pause("project", "p1", adminViewer(), "p1 熔断");
    await svc.resume("project", "p2", adminViewer(), "p2 已恢复");

    repo.findCalls = 0;
    const snap1 = await svc.getActiveSnapshot();
    expect(snap1.anyActive).toBe(true);
    expect(snap1.globalPaused).toBe(false);
    expect(snap1.global).toBeNull();
    expect(snap1.activeProjectCount).toBe(1);
    expect(snap1.activeProjects).toEqual([
      {
        scopeId: "p1",
        paused: true,
        reason: "p1 熔断",
        by: "root",
        at: "2026-01-01T00:00:00.000Z",
      },
    ]);
    expect(repo.findCalls).toBe(1);

    // 2s 内命中快照缓存
    clock += 500;
    const snap2 = await svc.getActiveSnapshot();
    expect(snap2.activeProjectCount).toBe(1);
    expect(repo.findCalls).toBe(1);

    // 全局拉闸后快照立刻失效并刷新
    await svc.pause("global", null, adminViewer(), "全员停机");
    const snap3 = await svc.getActiveSnapshot();
    expect(snap3.anyActive).toBe(true);
    expect(snap3.globalPaused).toBe(true);
    expect(snap3.global?.reason).toBe("全员停机");
    expect(snap3.activeProjectCount).toBe(1);
  });

  it("Redis Pub/Sub 跨实例失效广播：本实例写广播 key，远端消息精准驱逐，重连全量 flush，publish 故障 fail-open", async () => {
    const clock = 1_700_000_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => clock);

    const sub = new FakeRedis();
    const pub = new FakeRedis();
    const sync = new TestableKillSwitchCacheSync(sub, pub);
    const repo = new FakeKillSwitchRepo();
    const svc = new AgentKillSwitchService(repo as never, null, sync);

    sync.onModuleInit();
    svc.onModuleInit();
    expect(sub.subscribed).toEqual([KILL_SWITCH_EVICT_CHANNEL]);

    // 写入 project:p1 → 广播 project:p1
    await svc.pause("project", "p1", adminViewer(), "熔断 p1");
    expect(pub.published).toEqual([
      {
        channel: KILL_SWITCH_EVICT_CHANNEL,
        payload: JSON.stringify({ key: "project:p1" }),
      },
    ]);

    // 预热 p1 和 p2 的本地缓存
    repo.findCalls = 0;
    await expect(svc.checkRuntimeAllowed("p1")).resolves.toMatchObject({
      allowed: false,
      scope: "project:p1",
    });
    await expect(svc.checkRuntimeAllowed("p2")).resolves.toEqual({
      allowed: true,
    });
    const readsAfterWarm = repo.findCalls;

    // 模拟另一实例直接改库恢复 p1，并发送 Redis 单键驱逐消息
    repo.rows[0].paused = false;
    sub.emit(
      "message",
      KILL_SWITCH_EVICT_CHANNEL,
      JSON.stringify({ key: "project:p1" }),
    );
    // p2 仍在本地缓存中（未被误逐）
    await expect(svc.checkRuntimeAllowed("p2")).resolves.toEqual({
      allowed: true,
    });
    expect(repo.findCalls).toBe(readsAfterWarm);

    // p1 已被远端广播精准驱逐 → 立刻读到最新恢复态
    await expect(svc.checkRuntimeAllowed("p1")).resolves.toEqual({
      allowed: true,
    });
    expect(repo.findCalls).toBe(readsAfterWarm + 1);

    // 订阅连接重连 ready → 全量 flush（模拟远端全局拉闸）
    repo.rows.push({
      id: "row-global",
      scope: "global",
      scopeId: "",
      paused: true,
      reason: "远端全局拉闸",
      by: "ops",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    sub.emit("ready");
    await expect(svc.checkRuntimeAllowed("p2")).resolves.toMatchObject({
      allowed: false,
      scope: "global",
      reason: "远端全局拉闸",
    });

    // Redis publish 异常时彻底 fail-open，不阻断写操作
    pub.publishError = new Error("redis down");
    await expect(
      svc.resume("global", null, adminViewer(), "恢复"),
    ).resolves.toMatchObject({
      global: { paused: false, reason: "恢复" },
    });

    await sync.onModuleDestroy();
    expect(pub.quitCalled).toBe(1);
    expect(sub.quitCalled).toBe(1);
  });
});
