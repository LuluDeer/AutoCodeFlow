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
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentKillSwitchService } from "../agent-kill-switch.service";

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
  upsertCalls = 0;
  lastUpsertOptions: unknown;
  private seq = 0;
  private readonly now = new Date("2026-01-01T00:00:00.000Z");

  async find(): Promise<StoredRow[]> {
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
