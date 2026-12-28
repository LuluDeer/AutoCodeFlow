/**
 * Wave 19（w19-team-task）· AgentTeamTaskService 单测（内存替身，不连 PG/Redis）。
 *
 * 钉住的核心不变量：
 *  ① CAS 并发：两个 service 共享同一 repo 同时 claim 同一任务，恰一个 affected=1；
 *  ② blockedBy 尚有未 completed 依赖 → TEAM_TASK_BLOCKED 409（不得先改状态）；
 *  ③ 过期 expectedRevision → TEAM_TASK_REVISION_CONFLICT 409；
 *  ④ writeScopes 重叠只返 warnings，不拦认领；
 *  ⑤ release → pending 清 owner；reopen completed → pending；
 *  ⑥ 每个 rootSession 最多 256 条非 deleted 任务。
 */
import { randomUUID } from "node:crypto";
import type { Repository } from "typeorm";
import { ErrorCode } from "../../../../common/errors/error-codes";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import type { AgentTeamTask } from "../entities/agent-team-task.entity";
import { AgentTeamTaskService, writeScopesOverlap } from "../team-task.service";

const ROOT = "11111111-1111-4111-8111-111111111111";
const S1 = "22222222-2222-4222-8222-222222222222";
const S2 = "33333333-3333-4333-8333-333333333333";

/**
 * 内存 Repository 替身。`update(criteria, patch)` 是**同步判定 + 原子写**：
 * 整个匹配+写入在同一 JS turn 完成（模拟 PG 单行条件 UPDATE 的 affected=1）。
 */
class InMemoryTeamTaskRepo {
  rows: AgentTeamTask[] = [];

  private clone(row: AgentTeamTask): AgentTeamTask {
    return {
      ...row,
      blockedBy: [...(row.blockedBy ?? [])],
      writeScopes: [...(row.writeScopes ?? [])],
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }

  async findOne(
    options: { where?: Partial<AgentTeamTask> } = {},
  ): Promise<AgentTeamTask | null> {
    const where = options.where ?? {};
    const hit = this.rows.find((row) =>
      Object.entries(where).every(
        ([key, value]) => (row as any)[key] === value,
      ),
    );
    return hit ? this.clone(hit) : null;
  }

  async find(
    options: { where?: Partial<AgentTeamTask> } = {},
  ): Promise<AgentTeamTask[]> {
    const where = options.where ?? {};
    return this.rows
      .filter((row) =>
        Object.entries(where).every(
          ([key, value]) => (row as any)[key] === value,
        ),
      )
      .map((row) => this.clone(row));
  }

  create(partial: Partial<AgentTeamTask>): AgentTeamTask {
    return { ...partial } as AgentTeamTask;
  }

  async save(row: AgentTeamTask): Promise<AgentTeamTask> {
    const index = this.rows.findIndex((existing) => existing.id === row.id);
    if (index >= 0) this.rows[index] = this.clone(row);
    else this.rows.push(this.clone(row));
    return this.clone(row);
  }

  async update(
    criteria: Partial<AgentTeamTask>,
    patch: Partial<AgentTeamTask>,
  ): Promise<{ affected: number }> {
    let affected = 0;
    this.rows = this.rows.map((row) => {
      const matches = Object.entries(criteria).every(
        ([key, value]) => (row as any)[key] === value,
      );
      if (!matches) return row;
      affected += 1;
      return { ...row, ...patch, updatedAt: new Date() };
    });
    return { affected };
  }
}

function makeRow(overrides: Partial<AgentTeamTask> = {}): AgentTeamTask {
  const now = new Date("2026-12-25T00:00:00.000Z");
  return {
    id: randomUUID(),
    rootSessionId: ROOT,
    subject: "task",
    description: null,
    status: "pending",
    ownerSessionId: null,
    blockedBy: [],
    writeScopes: [],
    revision: 1,
    createdBy: "user:alice",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  } as AgentTeamTask;
}

function makeService(repo: InMemoryTeamTaskRepo) {
  const requireById = jest.fn(async (id: string) => ({
    id,
    createdBy: "user:alice",
  }));
  const sessions = { requireById } as unknown as AgentSessionService;
  const service = new AgentTeamTaskService(
    repo as unknown as Repository<AgentTeamTask>,
    sessions,
  );
  return { service, requireById };
}

function makeViewer(username = "alice"): AuthUser {
  return {
    id: 1,
    username,
    email: `${username}@example.test`,
    role: UserRole.USER,
    isActive: true,
  };
}

async function expectErrorCode(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toMatchObject({ errorCode: code });
}

describe("AgentTeamTaskService · create/list/get", () => {
  it("create 初始化 pending、revision=1、owner=null，并规范化 writeScopes", async () => {
    const repo = new InMemoryTeamTaskRepo();
    const { service } = makeService(repo);

    const view = await service.create(
      {
        rootSessionId: ROOT,
        subject: "  整理接口文档  ",
        description: "写 team-task 契约",
        writeScopes: [" src/api/ ", "src/api"],
      },
      makeViewer(),
    );

    expect(view.status).toBe("pending");
    expect(view.revision).toBe(1);
    expect(view.ownerSessionId).toBeNull();
    expect(view.subject).toBe("整理接口文档");
    expect(view.writeScopes).toEqual(["src/api"]);
    expect(view.createdBy).toBe("user:alice");
    expect(view.ready).toBe(true);
    expect(view.warnings).toEqual([]);
  });

  it("list 默认排除 deleted，可按 status / ownerSessionId 过滤", async () => {
    const repo = new InMemoryTeamTaskRepo();
    const { service } = makeService(repo);
    repo.rows.push(
      makeRow({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", subject: "p" }),
      makeRow({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        subject: "d",
        status: "deleted",
      }),
      makeRow({
        id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        subject: "i",
        status: "in_progress",
        ownerSessionId: S1,
        revision: 2,
      }),
    );

    expect((await service.list(ROOT)).map((t) => t.subject)).toEqual([
      "p",
      "i",
    ]);
    expect(
      (await service.list(ROOT, { status: "deleted" })).map((t) => t.subject),
    ).toEqual(["d"]);
    expect(
      (await service.list(ROOT, { ownerSessionId: S1 })).map((t) => t.subject),
    ).toEqual(["i"]);
    expect((await service.list(ROOT, { includeDeleted: true })).length).toBe(3);
  });

  it("get 不存在 → TEAM_TASK_NOT_FOUND 404", async () => {
    const repo = new InMemoryTeamTaskRepo();
    const { service } = makeService(repo);
    const missing = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    await expectErrorCode(service.get(missing), "TEAM_TASK_NOT_FOUND");
  });

  it("viewer 归属校验走 assertAgentSessionAccess：非本人 USER → AGENT_SESSION_NOT_FOUND", async () => {
    const repo = new InMemoryTeamTaskRepo();
    const { service } = makeService(repo);
    await expectErrorCode(
      service.list(ROOT, {}, makeViewer("bob")),
      ErrorCode.AGENT_SESSION_NOT_FOUND,
    );
    // ADMIN 全量放行（walk 到 requireById 的 createdBy 分支）
    const admin = { ...makeViewer("root"), role: UserRole.ADMIN };
    await expect(service.list(ROOT, {}, admin)).resolves.toEqual([]);
  });
});

describe("AgentTeamTaskService · claim CAS", () => {
  it("并发同任务只一胜：两个 service 共享同一 repo，另一路 409 TEAM_TASK_REVISION_CONFLICT", async () => {
    const repo = new InMemoryTeamTaskRepo();
    const { service: serviceA } = makeService(repo);
    const { service: serviceB } = makeService(repo);
    const task = await serviceA.create({ rootSessionId: ROOT, subject: "抢" });

    const [first, second] = await Promise.allSettled([
      serviceA.claim(task.id, { sessionId: S1, expectedRevision: 1 }),
      serviceB.claim(task.id, { sessionId: S2, expectedRevision: 1 }),
    ]);
    const fulfilled = [first, second].filter((r) => r.status === "fulfilled");
    const rejected = [first, second].filter((r) => r.status === "rejected");

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      errorCode: "TEAM_TASK_REVISION_CONFLICT",
    });
    expect((rejected[0] as PromiseRejectedResult).reason.getStatus()).toBe(409);
    const saved = repo.rows.find((r) => r.id === task.id)!;
    expect(saved.status).toBe("in_progress");
    expect(saved.revision).toBe(2);
    expect([S1, S2]).toContain(saved.ownerSessionId);
  });

  it("过期 revision（expectedRevision !== 当前）→ 409 TEAM_TASK_REVISION_CONFLICT", async () => {
    const repo = new InMemoryTeamTaskRepo();
    const { service } = makeService(repo);
    const task = await service.create({ rootSessionId: ROOT, subject: "过期" });

    await expectErrorCode(
      service.claim(task.id, { sessionId: S1, expectedRevision: 2 }),
      "TEAM_TASK_REVISION_CONFLICT",
    );
    await service.claim(task.id, { sessionId: S1, expectedRevision: 1 });
    await expectErrorCode(
      service.claim(task.id, { sessionId: S2, expectedRevision: 1 }),
      "TEAM_TASK_REVISION_CONFLICT",
    );
    expect(repo.rows.find((r) => r.id === task.id)!.ownerSessionId).toBe(S1);
  });

  it("blockedBy 未 completed 时认领 → 409 TEAM_TASK_BLOCKED，且状态/revision 未动", async () => {
    const repo = new InMemoryTeamTaskRepo();
    const { service } = makeService(repo);
    const blocker = await service.create({
      rootSessionId: ROOT,
      subject: "前置",
    });
    const blocked = await service.create({
      rootSessionId: ROOT,
      subject: "被阻塞",
      blockedBy: [blocker.id],
    });

    await expectErrorCode(
      service.claim(blocked.id, { sessionId: S1, expectedRevision: 1 }),
      "TEAM_TASK_BLOCKED",
    );
    const untouched = repo.rows.find((r) => r.id === blocked.id)!;
    expect(untouched.status).toBe("pending");
    expect(untouched.revision).toBe(1);
    expect(untouched.ownerSessionId).toBeNull();

    await service.claim(blocker.id, { sessionId: S1, expectedRevision: 1 });
    await service.complete(blocker.id, {
      sessionId: S1,
      expectedRevision: 2,
    });
    const claimed = await service.claim(blocked.id, {
      sessionId: S2,
      expectedRevision: 1,
    });
    expect(claimed.status).toBe("in_progress");
    expect(claimed.ownerSessionId).toBe(S2);
    expect(claimed.revision).toBe(2);
    expect(claimed.ready).toBe(false);
  });

  it("非 pending 的 claim 也被 TEAM_TASK_BLOCKED 拒绝", async () => {
    const repo = new InMemoryTeamTaskRepo();
    const { service } = makeService(repo);
    repo.rows.push(makeRow({ status: "completed", revision: 3 }));
    const task = repo.rows[0];
    await expectErrorCode(
      service.claim(task.id, { sessionId: S1, expectedRevision: 3 }),
      "TEAM_TASK_BLOCKED",
    );
  });
});

describe("AgentTeamTaskService · writeScopes 重叠 warning（不拦）", () => {
  it("与前缀重叠的 in_progress 任务返回 warnings；非重叠不报；认领仍成功", async () => {
    const repo = new InMemoryTeamTaskRepo();
    const { service } = makeService(repo);
    const a = await service.create({
      rootSessionId: ROOT,
      subject: "A",
      writeScopes: ["src/api"],
    });
    const b = await service.create({
      rootSessionId: ROOT,
      subject: "B",
      writeScopes: ["src/api/routes.ts"],
    });
    const c = await service.create({
      rootSessionId: ROOT,
      subject: "C",
      writeScopes: ["tests"],
    });
    await service.claim(a.id, { sessionId: S1, expectedRevision: 1 });

    const bView = await service.get(b.id);
    expect(bView.warnings).toHaveLength(1);
    expect(bView.warnings[0]).toContain(a.id);
    expect(bView.writeScopeWarnings).toEqual(bView.warnings);
    expect((await service.get(c.id)).warnings).toEqual([]);

    // 不拦：重叠的 B 仍可被另一 session 认领
    const claimedB = await service.claim(b.id, {
      sessionId: S2,
      expectedRevision: 1,
    });
    expect(claimedB.status).toBe("in_progress");
    expect(claimedB.warnings).toHaveLength(1);
  });

  it("writeScopesOverlap：相等/目录包含算重叠，兄弟目录不算", () => {
    expect(writeScopesOverlap("src/api", "src/api")).toBe(true);
    expect(writeScopesOverlap("src", "src/api/x.ts")).toBe(true);
    expect(writeScopesOverlap("src/api/x.ts", "src")).toBe(true);
    expect(writeScopesOverlap("src/api", "src/application")).toBe(false);
    expect(writeScopesOverlap("", "src")).toBe(false);
  });

  it("completed 的任务不再报 writeScopeWarnings", async () => {
    const repo = new InMemoryTeamTaskRepo();
    const { service } = makeService(repo);
    const a = await service.create({
      rootSessionId: ROOT,
      subject: "A",
      writeScopes: ["src/api"],
    });
    const b = await service.create({
      rootSessionId: ROOT,
      subject: "B",
      writeScopes: ["src/api"],
    });
    await service.claim(a.id, { sessionId: S1, expectedRevision: 1 });
    await service.complete(a.id, { sessionId: S1, expectedRevision: 2 });
    expect((await service.get(a.id)).warnings).toEqual([]);
    expect((await service.get(b.id)).warnings).toEqual([]);
  });
});

describe("AgentTeamTaskService · complete/release/reopen 流程", () => {
  it("claim → release(清 owner) → 再 claim → complete → reopen → 再 claim 的完整流转", async () => {
    const repo = new InMemoryTeamTaskRepo();
    const { service } = makeService(repo);
    const task = await service.create({ rootSessionId: ROOT, subject: "流转" });

    let view = await service.claim(task.id, {
      sessionId: S1,
      expectedRevision: 1,
    });
    expect(view).toMatchObject({
      status: "in_progress",
      ownerSessionId: S1,
      revision: 2,
    });

    await expectErrorCode(
      service.release(task.id, { sessionId: S2, expectedRevision: 2 }),
      "TEAM_TASK_NOT_OWNER",
    );
    view = await service.release(task.id, {
      sessionId: S1,
      expectedRevision: 2,
    });
    expect(view).toMatchObject({
      status: "pending",
      ownerSessionId: null,
      revision: 3,
    });

    view = await service.claim(task.id, {
      sessionId: S2,
      expectedRevision: 3,
    });
    expect(view.ownerSessionId).toBe(S2);
    view = await service.complete(task.id, {
      sessionId: S2,
      expectedRevision: 4,
    });
    expect(view).toMatchObject({ status: "completed", revision: 5 });
    expect(view.ownerSessionId).toBe(S2);

    view = await service.reopen(task.id, {
      sessionId: S2,
      expectedRevision: 5,
    });
    expect(view).toMatchObject({
      status: "pending",
      ownerSessionId: null,
      revision: 6,
    });

    view = await service.claim(task.id, {
      sessionId: S1,
      expectedRevision: 6,
    });
    expect(view.status).toBe("in_progress");
    expect(view.ownerSessionId).toBe(S1);
  });

  it("complete 仅 owner：非 owner → 403 TEAM_TASK_NOT_OWNER；pending 不可 complete → INVALID_TRANSITION", async () => {
    const repo = new InMemoryTeamTaskRepo();
    const { service } = makeService(repo);
    const task = await service.create({ rootSessionId: ROOT, subject: "权限" });

    await expectErrorCode(
      service.complete(task.id, { sessionId: S1, expectedRevision: 1 }),
      "TEAM_TASK_INVALID_TRANSITION",
    );
    await service.claim(task.id, { sessionId: S1, expectedRevision: 1 });
    await expectErrorCode(
      service.complete(task.id, { sessionId: S2, expectedRevision: 2 }),
      "TEAM_TASK_NOT_OWNER",
    );
    expect(repo.rows.find((r) => r.id === task.id)!.status).toBe("in_progress");
  });

  it("reopen 只有 completed 才可：pending → INVALID_TRANSITION", async () => {
    const repo = new InMemoryTeamTaskRepo();
    const { service } = makeService(repo);
    const task = await service.create({ rootSessionId: ROOT, subject: "重开" });
    await expectErrorCode(
      service.reopen(task.id, { sessionId: S1, expectedRevision: 1 }),
      "TEAM_TASK_INVALID_TRANSITION",
    );
  });
});

describe("AgentTeamTaskService · 每 root 256 条上限", () => {
  it("256 条（非 deleted）后第 257 条 → 409 TEAM_TASK_LIMIT；deleted 不占额度", async () => {
    const repo = new InMemoryTeamTaskRepo();
    const { service } = makeService(repo);
    for (let i = 0; i < 255; i += 1) repo.rows.push(makeRow());

    const last = await service.create({
      rootSessionId: ROOT,
      subject: "第256条",
    });
    expect(last.revision).toBe(1);
    expect(repo.rows).toHaveLength(256);
    await expectErrorCode(
      service.create({ rootSessionId: ROOT, subject: "第257条" }),
      "TEAM_TASK_LIMIT",
    );

    repo.rows[0].status = "deleted";
    await expect(
      service.create({ rootSessionId: ROOT, subject: "删除后可建" }),
    ).resolves.toMatchObject({ status: "pending" });
  });

  it("上限按 rootSessionId 隔离：另一 root 不受影响", async () => {
    const repo = new InMemoryTeamTaskRepo();
    const { service } = makeService(repo);
    for (let i = 0; i < 256; i += 1) repo.rows.push(makeRow());
    // requireById 对任意 id 都返回 createdBy=user:alice → 另一 root 也能过归属
    await expect(
      service.create({
        rootSessionId: "44444444-4444-4444-8444-444444444444",
        subject: "别的 root",
      }),
    ).resolves.toMatchObject({ status: "pending" });
  });
});
