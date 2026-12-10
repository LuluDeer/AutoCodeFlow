import { QueryFailedError } from "typeorm";

import { EmployeeTaskBoardService } from "../employee-task-board.service";
import { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";

/**
 * R358 工作事实看板 v1（切片 A）：EmployeeTaskBoardService 单测。
 *
 * 覆盖契约 §2.1 A-3：创建/读/不存在/无 grant/409 冲突（currentVersion +
 * currentState）/成功 version+1/state 非 object/超 64 KiB/审计 detail 不含
 * state 明文。仓储用内存替身（level 2），真 PG 约束由切片 C 覆盖。
 */

const USER: AuthUser = {
  id: 1,
  username: "alice",
  email: "alice@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};

const ADMIN: AuthUser = {
  id: 9,
  username: "admin",
  email: "admin@autoflow.local",
  role: UserRole.ADMIN,
  isActive: true,
};

interface FakeState {
  employees: any[];
  grants: any[];
  rows: any[];
}

function matchWhere(row: any, where: any): boolean {
  for (const [key, cond] of Object.entries(where ?? {})) {
    if (row[key] !== cond) return false;
  }
  return true;
}

function makeService(state: FakeState) {
  const employeeRepo: any = {
    findOne: jest.fn(
      async ({ where }: any) =>
        state.employees.find((r) => matchWhere(r, where)) ?? null,
    ),
  };
  const grantRepo: any = {
    findOne: jest.fn(
      async ({ where }: any) =>
        state.grants.find((r) => matchWhere(r, where)) ?? null,
    ),
  };
  let seq = 0;
  const boardRepo: any = {
    findOne: jest.fn(
      async ({ where }: any) =>
        state.rows.find((r) => matchWhere(r, where)) ?? null,
    ),
    findAndCount: jest.fn(async ({ where, skip = 0, take = 20 }: any) => {
      const matched = state.rows.filter((r) => matchWhere(r, where));
      matched.sort(
        (a, b) =>
          b.updatedAt.getTime() - a.updatedAt.getTime() ||
          b.id.localeCompare(a.id),
      );
      return [matched.slice(skip, skip + take), matched.length];
    }),
    create: jest.fn((value: any) => ({
      id: `row-${++seq}`,
      createdAt: new Date("2026-12-11T00:00:00Z"),
      updatedAt: new Date("2026-12-11T00:00:00Z"),
      ...value,
    })),
    save: jest.fn(async (row: any) => {
      const duplicate = state.rows.some(
        (r) =>
          r.employeeId === row.employeeId &&
          r.entityType === row.entityType &&
          r.entityId === row.entityId,
      );
      if (duplicate) {
        const err = new QueryFailedError("INSERT", [], new Error("duplicate"));
        (err as any).code = "23505";
        throw err;
      }
      state.rows.push(row);
      return row;
    }),
    createQueryBuilder: jest.fn(() => {
      let patch: any;
      let params: any;
      const qb: any = {
        update: () => qb,
        set: (value: any) => {
          patch = value;
          return qb;
        },
        where: (_sql: string, value: any) => {
          params = value;
          return qb;
        },
        execute: async () => {
          const row = state.rows.find(
            (r) =>
              r.employeeId === params.employeeId &&
              r.entityType === params.entityType &&
              r.entityId === params.entityId,
          );
          if (!row || row.version !== params.expected) return { affected: 0 };
          row.state = patch.state;
          row.version += 1;
          row.updatedByUserId = patch.updatedByUserId;
          row.updatedByThread = patch.updatedByThread;
          row.updatedAt = new Date("2026-12-11T01:00:00Z");
          return { affected: 1 };
        },
      };
      return qb;
    }),
  };
  const audit: any = { log: jest.fn(async () => undefined) };
  const service = new EmployeeTaskBoardService(
    boardRepo,
    employeeRepo,
    grantRepo,
    audit,
  );
  return { service, boardRepo, grantRepo, audit };
}

function baseState(): FakeState {
  return {
    employees: [{ id: "emp-a", status: "published" }],
    grants: [
      {
        id: "grant-1",
        employeeId: "emp-a",
        userId: 1,
        principalKind: "user",
        status: "active",
        expiryAt: null,
      },
    ],
    rows: [],
  };
}

async function expectAppError(
  promise: Promise<unknown>,
  code: string,
  params?: Record<string, unknown>,
): Promise<any> {
  try {
    await promise;
    throw new Error(`expected AppError ${code}, but promise resolved`);
  } catch (err: any) {
    expect(err?.errorCode).toBe(code);
    if (params) expect(err?.params).toMatchObject(params);
    return err;
  }
}

describe("EmployeeTaskBoardService", () => {
  it("创建：不存在 + expectedVersion 省略 ⇒ version=1，审计 create 不含 state 明文", async () => {
    const state = baseState();
    const { service, audit } = makeService(state);
    const result = await service.upsert(
      "emp-a",
      "customer",
      "C-001",
      { state: { name: "张三", amount: 42 } },
      USER,
    );

    expect(result.created).toBe(true);
    expect(result.row).toMatchObject({
      employeeId: "emp-a",
      entityType: "customer",
      entityId: "C-001",
      version: 1,
      updatedByUserId: 1,
      updatedByThread: null,
    });
    expect(result.row.state).toEqual({ name: "张三", amount: 42 });
    expect(state.rows).toHaveLength(1);
    expect(state.rows[0].version).toBe(1);

    expect(audit.log).toHaveBeenCalledTimes(1);
    const payload = audit.log.mock.calls[0][0];
    expect(payload).toMatchObject({
      action: "employee.task_board.create",
      resource: "employee",
      resourceId: "emp-a",
    });
    expect(payload.detail).toEqual({
      employeeId: "emp-a",
      entityType: "customer",
      entityId: "C-001",
      version: 1,
    });
    expect(JSON.stringify(payload.detail)).not.toContain("张三");
    expect(payload.detail).not.toHaveProperty("state");
  });

  it("读：GET 单条返回完整行；列表按 updated_at DESC, id DESC 分页", async () => {
    const state = baseState();
    state.rows = [
      {
        id: "row-b",
        employeeId: "emp-a",
        entityType: "order",
        entityId: "O-1",
        state: { status: "new" },
        version: 3,
        updatedByUserId: 1,
        updatedByThread: null,
        createdAt: new Date("2026-12-10T00:00:00Z"),
        updatedAt: new Date("2026-12-10T00:00:00Z"),
      },
      {
        id: "row-a",
        employeeId: "emp-a",
        entityType: "customer",
        entityId: "C-1",
        state: { name: "李四" },
        version: 2,
        updatedByUserId: 1,
        updatedByThread: null,
        createdAt: new Date("2026-12-09T00:00:00Z"),
        updatedAt: new Date("2026-12-11T00:00:00Z"),
      },
    ];
    const { service } = makeService(state);

    const one = await service.getOne("emp-a", "customer", "C-1", USER);
    expect(one).toMatchObject({ id: "row-a", version: 2 });
    expect(one.state).toEqual({ name: "李四" });

    const list = await service.list("emp-a", USER, { page: 1, pageSize: 20 });
    expect(list.total).toBe(2);
    expect(list.page).toBe(1);
    expect(list.pageSize).toBe(20);
    expect(list.data.map((r) => r.id)).toEqual(["row-a", "row-b"]);
  });

  it("不存在：GET 单条 404 TASK_BOARD_NOT_FOUND", async () => {
    const { service } = makeService(baseState());
    await expectAppError(
      service.getOne("emp-a", "customer", "missing", USER),
      "TASK_BOARD_NOT_FOUND",
      { employeeId: "emp-a", entityType: "customer", entityId: "missing" },
    );
  });

  it("无 grant：403 EMPLOYEE_GRANT_MISSING（ADMIN 不受限）", async () => {
    const state = baseState();
    state.grants = [];
    const { service } = makeService(state);

    await expectAppError(
      service.list("emp-a", USER),
      "EMPLOYEE_GRANT_MISSING",
      { employeeId: "emp-a" },
    );
    await expect(service.list("emp-a", ADMIN)).resolves.toMatchObject({
      data: [],
      total: 0,
    });
  });

  it("grant 已过期：按无授权处理 403", async () => {
    const state = baseState();
    state.grants[0].expiryAt = new Date("2020-01-01T00:00:00Z");
    const { service } = makeService(state);
    await expectAppError(
      service.getOne("emp-a", "customer", "C-1", USER),
      "EMPLOYEE_GRANT_MISSING",
    );
  });

  it("更新冲突：旧 expectedVersion ⇒ 409 带 currentVersion/currentState", async () => {
    const state = baseState();
    state.rows = [
      {
        id: "row-1",
        employeeId: "emp-a",
        entityType: "customer",
        entityId: "C-001",
        state: { name: "当前事实", version: 2 },
        version: 2,
        updatedByUserId: 1,
        updatedByThread: null,
        createdAt: new Date("2026-12-10T00:00:00Z"),
        updatedAt: new Date("2026-12-10T00:00:00Z"),
      },
    ];
    const { service, audit } = makeService(state);

    const err = await expectAppError(
      service.upsert(
        "emp-a",
        "customer",
        "C-001",
        { state: { name: "旧客户端" }, expectedVersion: 1 },
        USER,
      ),
      "TASK_BOARD_VERSION_CONFLICT",
      {
        employeeId: "emp-a",
        entityType: "customer",
        entityId: "C-001",
        currentVersion: 2,
      },
    );
    expect(err.params.currentState).toEqual({
      name: "当前事实",
      version: 2,
    });
    // 冲突不落库、不写审计。
    expect(state.rows[0].state).toEqual({ name: "当前事实", version: 2 });
    expect(state.rows[0].version).toBe(2);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("更新成功：expectedVersion 命中 ⇒ version+1，审计 update 不含 state 明文", async () => {
    const state = baseState();
    state.rows = [
      {
        id: "row-1",
        employeeId: "emp-a",
        entityType: "customer",
        entityId: "C-001",
        state: { name: "旧" },
        version: 1,
        updatedByUserId: 1,
        updatedByThread: "thread-old",
        createdAt: new Date("2026-12-10T00:00:00Z"),
        updatedAt: new Date("2026-12-10T00:00:00Z"),
      },
    ];
    const { service, audit } = makeService(state);

    const result = await service.upsert(
      "emp-a",
      "customer",
      "C-001",
      { state: { name: "新" }, expectedVersion: 1 },
      USER,
    );
    expect(result.created).toBe(false);
    expect(result.row.version).toBe(2);
    expect(result.row.state).toEqual({ name: "新" });
    expect(result.row.updatedByThread).toBeNull();

    expect(audit.log).toHaveBeenCalledTimes(1);
    const payload = audit.log.mock.calls[0][0];
    expect(payload.action).toBe("employee.task_board.update");
    expect(payload.detail).toEqual({
      employeeId: "emp-a",
      entityType: "customer",
      entityId: "C-001",
      version: 2,
    });
    expect(JSON.stringify(payload.detail)).not.toContain("新");
    expect(payload.detail).not.toHaveProperty("state");
  });

  it("已存在但按新建提交（expectedVersion 省略）⇒ 409 TASK_BOARD_ALREADY_EXISTS", async () => {
    const state = baseState();
    state.rows = [
      {
        id: "row-1",
        employeeId: "emp-a",
        entityType: "customer",
        entityId: "C-001",
        state: { name: "已有" },
        version: 1,
        updatedByUserId: 1,
        updatedByThread: null,
        createdAt: new Date("2026-12-10T00:00:00Z"),
        updatedAt: new Date("2026-12-10T00:00:00Z"),
      },
    ];
    const { service } = makeService(state);
    await expectAppError(
      service.upsert(
        "emp-a",
        "customer",
        "C-001",
        { state: { name: "重复新建" } },
        USER,
      ),
      "TASK_BOARD_ALREADY_EXISTS",
    );
    expect(state.rows[0].version).toBe(1);
  });

  it("state 非 object（数组/null/字符串）⇒ 400 TASK_BOARD_INVALID_STATE", async () => {
    const { service } = makeService(baseState());
    for (const state of [[], null, "text", 42]) {
      await expectAppError(
        service.upsert(
          "emp-a",
          "customer",
          "C-001",
          { state: state as any },
          USER,
        ),
        "TASK_BOARD_INVALID_STATE",
      );
    }
  });

  it("state 超 64 KiB（UTF-8 字节）⇒ 400 TASK_BOARD_INVALID_STATE", async () => {
    const { service, boardRepo } = makeService(baseState());
    const oversized = { payload: "x".repeat(64 * 1024) };
    await expectAppError(
      service.upsert("emp-a", "customer", "C-001", { state: oversized }, USER),
      "TASK_BOARD_INVALID_STATE",
    );
    expect(boardRepo.save).not.toHaveBeenCalled();
  });

  it("跨员工隔离：查询恒带 employeeId，同 entityKey 不会串员工", async () => {
    const state = baseState();
    state.employees.push({ id: "emp-b", status: "published" });
    state.grants.push({
      id: "grant-2",
      employeeId: "emp-b",
      userId: 1,
      principalKind: "user",
      status: "active",
      expiryAt: null,
    });
    state.rows = [
      {
        id: "row-a",
        employeeId: "emp-a",
        entityType: "customer",
        entityId: "C-1",
        state: { owner: "A" },
        version: 1,
        updatedByUserId: 1,
        updatedByThread: null,
        createdAt: new Date("2026-12-10T00:00:00Z"),
        updatedAt: new Date("2026-12-10T00:00:00Z"),
      },
    ];
    const { service } = makeService(state);

    await expectAppError(
      service.getOne("emp-b", "customer", "C-1", USER),
      "TASK_BOARD_NOT_FOUND",
      { employeeId: "emp-b" },
    );
    expect(state.rows).toHaveLength(1);
    expect(state.rows[0].employeeId).toBe("emp-a");
  });
});
