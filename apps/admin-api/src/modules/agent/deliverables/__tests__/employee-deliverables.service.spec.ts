/**
 * Wave 38（W38-2）：交付物归属键写入 + 员工产出读面（单测 / 内存仓储替身）。
 *
 * 覆盖：写侧从会话上下文取 employeeId（取不到 NULL，不编造）；读侧按
 * 「ADMIN 或有效 grant 持有者」收窄、窗口/翻页/总数/排序与钳制。
 */
import type { Repository } from "typeorm";

import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import { AgentDeliverablesService } from "../deliverables.service";
import { AgentTurnDeliverable } from "../entities/agent-turn-deliverable.entity";

const EMP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_EMP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SID = "11111111-1111-4111-8111-111111111111";
const DAY = 24 * 60 * 60 * 1000;

const alice: AuthUser = {
  id: 1,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};
const bob: AuthUser = {
  id: 2,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};
const admin: AuthUser = {
  id: 9,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const employeeSession = {
  id: SID,
  createdBy: "user:1",
  contextJson: { employeeId: EMP },
};

function isFindOperator(
  value: unknown,
): value is { type: string; value: unknown } {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    "value" in value
  );
}

function matchesWhere(
  row: AgentTurnDeliverable,
  where: Record<string, unknown>,
): boolean {
  return Object.entries(where).every(([key, expected]) => {
    const actual = (row as unknown as Record<string, unknown>)[key];
    if (isFindOperator(expected)) {
      if (expected.type === "moreThanOrEqual") {
        return (
          new Date(actual as Date).getTime() >=
          new Date(expected.value as Date).getTime()
        );
      }
      throw new Error(`unsupported FindOperator: ${expected.type}`);
    }
    return actual === expected;
  });
}

/** 支持 find / upsert / findAndCount（含 FindOperator）的内存交付物仓储。 */
class OwnershipDeliverableRepo {
  rows: AgentTurnDeliverable[] = [];
  private seq = 0;

  async find(options?: {
    where?: Record<string, unknown>;
  }): Promise<AgentTurnDeliverable[]> {
    const where = options?.where ?? {};
    return this.rows.filter((row) => matchesWhere(row, where));
  }

  async upsert(
    entities: Array<Partial<AgentTurnDeliverable>>,
    conflictPaths: string[],
  ): Promise<unknown> {
    for (const entity of entities) {
      const existing = this.rows.find((row) =>
        conflictPaths.every(
          (key) =>
            (row as unknown as Record<string, unknown>)[key] ===
            (entity as unknown as Record<string, unknown>)[key],
        ),
      );
      if (existing) {
        Object.assign(existing, entity);
        continue;
      }
      this.seq += 1;
      this.rows.push({
        id: `00000000-0000-4000-8000-${String(this.seq).padStart(12, "0")}`,
        createdAt: new Date(1_700_000_000_000 + this.seq),
        ...entity,
      } as AgentTurnDeliverable);
    }
    return {};
  }

  async findAndCount(options?: {
    where?: Record<string, unknown>;
    skip?: number;
    take?: number;
  }): Promise<[AgentTurnDeliverable[], number]> {
    const where = options?.where ?? {};
    const matched = this.rows.filter((row) => matchesWhere(row, where));
    const sorted = [...matched].sort(
      (a, b) =>
        b.createdAt.getTime() - a.createdAt.getTime() ||
        String(b.id).localeCompare(String(a.id)),
    );
    const skip = options?.skip ?? 0;
    const take = options?.take ?? sorted.length;
    return [sorted.slice(skip, skip + take), matched.length];
  }
}

function buildService(
  opts: {
    session?: Record<string, unknown>;
    employeeExists?: boolean;
    grants?: Array<Record<string, unknown>>;
  } = {},
) {
  const repo = new OwnershipDeliverableRepo();
  const session = opts.session ?? employeeSession;
  const sessions = {
    requireById: jest.fn(async (id: string) => {
      if (id === SID) return session;
      throw new Error(`no session: ${id}`);
    }),
  };
  const employees = {
    findOne: jest.fn(async ({ where }: { where: { id: string } }) =>
      (opts.employeeExists ?? true) && where.id === EMP ? { id: EMP } : null,
    ),
  };
  const grants = {
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return (
        (opts.grants ?? []).find(
          (grant) =>
            grant.employeeId === where.employeeId &&
            grant.userId === where.userId &&
            grant.principalKind === where.principalKind &&
            grant.status === where.status,
        ) ?? null
      );
    }),
  };
  const service = new AgentDeliverablesService(
    repo as unknown as Repository<AgentTurnDeliverable>,
    sessions as unknown as AgentSessionService,
    employees as never,
    grants as never,
  );
  return { service, repo, sessions, employees, grants };
}

function seed(
  repo: OwnershipDeliverableRepo,
  overrides: Partial<AgentTurnDeliverable> & { id: string },
): AgentTurnDeliverable {
  const row = {
    employeeId: EMP,
    sessionId: SID,
    turnSeq: 1,
    path: `${overrides.id}.ts`,
    display: null,
    added: 1,
    deleted: 0,
    binary: false,
    source: "declared",
    beforeHash: null,
    afterHash: null,
    createdAt: new Date(),
    ...overrides,
  } as AgentTurnDeliverable;
  repo.rows.push(row);
  return row;
}

const activeGrant = {
  employeeId: EMP,
  userId: alice.id,
  principalKind: "user",
  status: "active",
  expiryAt: null,
};

describe("AgentDeliverablesService · employeeId 写入（从会话上下文取，不编造）", () => {
  it("员工会话：declared 与 changed 两种来源都带 employeeId", async () => {
    const { service, repo } = buildService();
    await service.recordDeclared(SID, 1, [{ path: "src/a.ts" }], alice);
    await service.recordWorkspaceChanges(
      SID,
      1,
      [{ path: "src/b.ts", added: 2 }],
      alice,
    );
    expect(repo.rows).toHaveLength(2);
    expect(repo.rows.every((row) => row.employeeId === EMP)).toBe(true);
  });

  it("顶层缺省时读 contextJson.extra.employeeId（workbench 形状）", async () => {
    const { service, repo } = buildService({
      session: {
        id: SID,
        createdBy: "system:employee_trigger",
        contextJson: { extra: { employeeId: EMP } },
      },
    });
    // system 主体会话由 ADMIN 视角写入（USER 只可达本人 createdBy 的会话）。
    await service.recordDeclared(SID, 1, [{ path: "a.ts" }], admin);
    expect(repo.rows[0].employeeId).toBe(EMP);
  });

  it("取不到（无 context / 无 employeeId）⇒ null，不编造", async () => {
    const { service, repo } = buildService({
      session: { id: SID, createdBy: "user:1", contextJson: { prompt: "hi" } },
    });
    await service.recordDeclared(SID, 1, [{ path: "a.ts" }], admin);
    expect(repo.rows[0].employeeId).toBeNull();
  });

  it("createdBy 不是服务器主体形态 ⇒ 不采信 contextJson.employeeId（fail-closed）", async () => {
    const { service, repo } = buildService({
      session: {
        id: SID,
        createdBy: "model:forged",
        contextJson: { employeeId: EMP },
      },
    });
    await service.recordDeclared(SID, 1, [{ path: "a.ts" }], admin);
    expect(repo.rows[0].employeeId).toBeNull();
  });

  it("contextJson.employeeId 不是 UUID ⇒ null（不把坏值写进 uuid 列）", async () => {
    const { service, repo } = buildService({
      session: {
        id: SID,
        createdBy: "user:1",
        contextJson: { employeeId: "not-a-uuid" },
      },
    });
    await service.recordDeclared(SID, 1, [{ path: "a.ts" }], alice);
    expect(repo.rows[0].employeeId).toBeNull();
  });
});

describe("AgentDeliverablesService · listForEmployee 收窄与窗口", () => {
  function seeded() {
    const built = buildService({ grants: [activeGrant] });
    const now = Date.now();
    seed(built.repo, {
      id: "row-new",
      path: "src/new.ts",
      // 12 小时前（不是整 1 天）：窗口下界断言不受测试执行毫秒差影响。
      createdAt: new Date(now - DAY / 2),
      added: 7,
      deleted: 3,
      source: "changed",
      display: "新文件",
    });
    seed(built.repo, {
      id: "row-mid",
      path: "src/mid.ts",
      createdAt: new Date(now - 2 * DAY),
    });
    seed(built.repo, {
      id: "row-old",
      path: "src/old.ts",
      createdAt: new Date(now - 40 * DAY),
    });
    seed(built.repo, {
      id: "row-other",
      employeeId: OTHER_EMP,
      path: "src/other.ts",
      createdAt: new Date(now - 1 * DAY),
    });
    seed(built.repo, {
      id: "row-null",
      employeeId: null,
      path: "src/null.ts",
      createdAt: new Date(now - 1 * DAY),
    });
    return built;
  }

  it("ADMIN 可读：按 createdAt 倒序，只回本员工窗口内行 + 同窗口总数", async () => {
    const { service } = seeded();
    const view = await service.listForEmployee(EMP, { days: 30 }, admin);
    expect(view.total).toBe(2);
    expect(view.data.map((item) => item.path)).toEqual([
      "src/new.ts",
      "src/mid.ts",
    ]);
    expect(view.limit).toBe(20);
    expect(view.offset).toBe(0);
    expect(view.days).toBe(30);
  });

  it("单条是窄投影：只含约定字段（无哈希/内部 id）", async () => {
    const { service } = seeded();
    const view = await service.listForEmployee(EMP, {}, admin);
    expect(Object.keys(view.data[0]).sort()).toEqual(
      [
        "added",
        "binary",
        "createdAt",
        "deleted",
        "display",
        "path",
        "sessionId",
        "source",
        "turnSeq",
      ].sort(),
    );
    expect(view.data[0]).toMatchObject({
      path: "src/new.ts",
      display: "新文件",
      source: "changed",
      sessionId: SID,
      turnSeq: 1,
      added: 7,
      deleted: 3,
      binary: false,
    });
    expect(typeof view.data[0].createdAt).toBe("string");
  });

  it("有效 grant 持有者（USER）可读；过期 grant 不可读（同形 404）", async () => {
    const active = buildService({ grants: [activeGrant] });
    seed(active.repo, { id: "row-1", createdAt: new Date(Date.now() - DAY) });
    await expect(
      active.service.listForEmployee(EMP, {}, alice),
    ).resolves.toMatchObject({ total: 1 });

    const expired = buildService({
      grants: [{ ...activeGrant, expiryAt: new Date(Date.now() - DAY) }],
    });
    await expect(
      expired.service.listForEmployee(EMP, {}, alice),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_NOT_FOUND" });
  });

  it("无 grant / 他人 / 无 viewer / 员工不存在：全部同形 404（不泄露存在性）", async () => {
    const { service } = seeded();
    const attempts = [
      () => service.listForEmployee(EMP, {}, bob),
      () => service.listForEmployee(EMP, {}, undefined),
      () => service.listForEmployee(EMP, {}, null),
      () =>
        service.listForEmployee(EMP, {}, { ...alice, id: undefined } as never),
      () => service.listForEmployee(OTHER_EMP, {}, admin),
      () => service.listForEmployee("not-a-uuid", {}, admin),
    ];
    for (const attempt of attempts) {
      const error = await attempt().catch((err: unknown) => err);
      const appError = error as {
        errorCode?: string;
        getStatus?: () => number;
      };
      expect(appError.errorCode).toBe("EMPLOYEE_NOT_FOUND");
      expect(appError.getStatus?.()).toBe(404);
    }
  });

  it("limit/offset 翻页；total 是窗口真实总数，不是当前页行数", async () => {
    const { service } = seeded();
    const page1 = await service.listForEmployee(
      EMP,
      { days: 30, limit: 1, offset: 0 },
      admin,
    );
    expect(page1.total).toBe(2);
    expect(page1.data.map((item) => item.path)).toEqual(["src/new.ts"]);
    expect(page1.limit).toBe(1);

    const page2 = await service.listForEmployee(
      EMP,
      { days: 30, limit: 1, offset: 1 },
      admin,
    );
    expect(page2.total).toBe(2);
    expect(page2.data.map((item) => item.path)).toEqual(["src/mid.ts"]);
    expect(page2.offset).toBe(1);

    const past = await service.listForEmployee(
      EMP,
      { days: 30, limit: 10, offset: 99 },
      admin,
    );
    expect(past.total).toBe(2);
    expect(past.data).toEqual([]);
  });

  it("days 窗口生效：40 天前的行在 30 天窗口外、365 天内", async () => {
    const { service } = seeded();
    const narrow = await service.listForEmployee(EMP, { days: 30 }, admin);
    expect(narrow.total).toBe(2);
    const wide = await service.listForEmployee(EMP, { days: 365 }, admin);
    expect(wide.total).toBe(3);
    expect(wide.data[wide.data.length - 1].path).toBe("src/old.ts");
  });

  it("越界参数钳制：days≤0→1、days>365→365、limit>100→100、offset<0→0", async () => {
    const { service } = seeded();
    const low = await service.listForEmployee(
      EMP,
      { days: 0, limit: 0, offset: -5 },
      admin,
    );
    expect(low.days).toBe(1);
    expect(low.limit).toBe(1);
    expect(low.offset).toBe(0);
    // 1 天窗口内只剩 12 小时前的那一行（2 天前 / 40 天前都在窗外）。
    expect(low.total).toBe(1);
    expect(low.data.map((item) => item.path)).toEqual(["src/new.ts"]);

    const high = await service.listForEmployee(
      EMP,
      { days: 999, limit: 999, offset: 999_999 },
      admin,
    );
    expect(high.days).toBe(365);
    expect(high.limit).toBe(100);
    expect(high.offset).toBe(10_000);
    expect(high.total).toBe(3);
  });

  it("查询按 employeeId 列收窄并带 createdAt 下界（不扫 JSON、不捞全员）", async () => {
    const { service, repo } = seeded();
    const spy = jest.spyOn(repo, "findAndCount");
    await service.listForEmployee(EMP, { days: 30 }, admin);
    const options = spy.mock.calls[0][0] as {
      where: { employeeId: string; createdAt: { type: string } };
      order: Record<string, string>;
      skip: number;
      take: number;
    };
    expect(options.where.employeeId).toBe(EMP);
    expect(options.where.createdAt.type).toBe("moreThanOrEqual");
    expect(options.order).toEqual({ createdAt: "DESC", id: "DESC" });
  });
});
