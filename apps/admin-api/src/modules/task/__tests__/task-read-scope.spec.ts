import { TaskController } from "../task.controller";
import { TaskService } from "../task.service";
import { UserRole } from "../../users/entities/user.entity";
import { ExecutionStatus } from "../entities/task-execution.entity";

/**
 * 任务读面归属收口（与 GET /tasks 列表口径一致）。
 *
 * 非 ADMIN 只能读：本人创建（ownerUserId）∪ 已绑定执行器上的任务
 * （executorId ∈ listBoundExecutorIds）。ADMIN 恒全量；内部调用不传 user
 * 维持旧口径（向后兼容）。不存在 → 404；存在但越权 → 403 TASK_READ_FORBIDDEN。
 */

const mkUser = (id: number, role: UserRole) => ({
  id,
  username: `u${id}`,
  email: `u${id}@local`,
  role,
  isActive: true,
});
const ADMIN = mkUser(1, UserRole.ADMIN);
const USER = mkUser(2, UserRole.USER);
const OTHER = mkUser(3, UserRole.USER);

const TASKS = [
  {
    id: "t-own",
    name: "own",
    ownerUserId: USER.id,
    executorId: "dev-me",
    status: "active",
  },
  {
    id: "t-bound",
    name: "bound",
    ownerUserId: 9,
    executorId: "dev-me",
    status: "active",
  },
  {
    id: "t-foreign",
    name: "foreign",
    ownerUserId: OTHER.id,
    executorId: "dev-other",
    status: "active",
  },
  {
    id: "t-orphan",
    name: "orphan",
    ownerUserId: null,
    executorId: null,
    status: "active",
  },
];

const EXECUTIONS = [
  {
    id: "e-own",
    taskId: "t-own",
    taskName: "own",
    status: ExecutionStatus.SUCCESS,
    synthetic: false,
    triggerType: "manual",
    executorAddress: "10.0.0.1",
    createdAt: new Date("2026-01-04T00:00:00.000Z"),
    duration: 10,
    logs: "own logs",
    aiAnalysis: null,
  },
  {
    id: "e-bound",
    taskId: "t-bound",
    taskName: "bound",
    status: ExecutionStatus.FAILED,
    synthetic: false,
    triggerType: "manual",
    executorAddress: "10.0.0.1",
    createdAt: new Date("2026-01-03T00:00:00.000Z"),
    duration: 20,
    logs: "bound logs",
    aiAnalysis: null,
  },
  {
    id: "e-foreign",
    taskId: "t-foreign",
    taskName: "foreign",
    status: ExecutionStatus.SUCCESS,
    synthetic: false,
    triggerType: "cron",
    executorAddress: "10.0.0.2",
    createdAt: new Date("2026-01-02T00:00:00.000Z"),
    duration: 30,
    logs: "foreign logs",
    aiAnalysis: "foreign analysis",
  },
  {
    id: "e-orphan",
    taskId: "t-orphan",
    taskName: "orphan",
    status: ExecutionStatus.SUCCESS,
    synthetic: false,
    triggerType: "manual",
    executorAddress: "10.0.0.3",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    duration: 40,
    logs: "orphan logs",
    aiAnalysis: null,
  },
];

function matchWhere(row: Record<string, unknown>, where: unknown): boolean {
  if (!where || typeof where !== "object") return true;
  return Object.entries(where as Record<string, unknown>).every(([k, v]) => {
    if (
      v &&
      typeof v === "object" &&
      "type" in (v as Record<string, unknown>)
    ) {
      const op = v as { type: string; value?: unknown };
      if (op.type === "in")
        return (op.value as unknown[] | undefined)?.includes(row[k]) ?? false;
      if (op.type === "not") return row[k] !== op.value;
      if (op.type === "isNull") return row[k] === null;
    }
    return row[k] === v;
  });
}

function matchesClause(
  row: Record<string, unknown>,
  sql: string,
  params: Record<string, unknown>,
): boolean {
  if (sql === "1 = 0") return false;
  if (sql.includes('"scope_t"')) {
    const task = TASKS.find((t) => t.id === row["taskId"]);
    if (!task) return false;
    const ownerId = params["__readOwnerUserId"];
    const executorIds = (params["__readExecutorIds"] ?? []) as string[];
    const ownerOk =
      ownerId !== undefined && task.ownerUserId === (ownerId as number);
    const executorOk =
      task.executorId !== null && executorIds.includes(task.executorId);
    return ownerOk || executorOk;
  }
  const eqParam = /^e\.(\w+) = :(\w+)$/.exec(sql);
  if (eqParam) return row[eqParam[1]] === params[eqParam[2]];
  const eqLiteral = /^e\.(\w+) = (true|false)$/.exec(sql);
  if (eqLiteral) return row[eqLiteral[1]] === (eqLiteral[2] === "true");
  const inParam = /^e\.(\w+) IN \(:\.\.\.(\w+)\)$/.exec(sql);
  if (inParam)
    return (
      (params[inParam[2]] as unknown[] | undefined)?.includes(
        row[inParam[1]],
      ) ?? false
    );
  return true;
}

function makeTaskRepo() {
  return {
    findOne: jest.fn(async (opts: { where?: Record<string, unknown> }) => {
      const id = opts?.where?.["id"];
      return TASKS.find((t) => t.id === id) ?? null;
    }),
    find: jest.fn(async () => TASKS.map((t) => ({ id: t.id, name: t.name }))),
    findAndCount: jest.fn(async () => [[], 0]),
  };
}

function makeExecRepo() {
  const metadata = {
    columns: [
      "id",
      "taskId",
      "taskName",
      "status",
      "synthetic",
      "triggerType",
      "executorAddress",
      "createdAt",
      "duration",
      "logs",
      "aiAnalysis",
    ].map((propertyName) => ({ propertyName })),
  };

  const makeQb = (initial?: {
    conditions: Array<{ sql: string; params: Record<string, unknown> }>;
    skip: number;
    take?: number;
  }) => {
    const conditions = [...(initial?.conditions ?? [])];
    let skip = initial?.skip ?? 0;
    let take = initial?.take;
    const filtered = () =>
      EXECUTIONS.filter((row) =>
        conditions.every((c) =>
          matchesClause(row as Record<string, unknown>, c.sql, c.params),
        ),
      );
    const page = (rows: typeof EXECUTIONS) =>
      rows.slice(skip, take !== undefined ? skip + take : undefined);
    const qb: Record<string, unknown> = {
      select: () => qb,
      addSelect: () => qb,
      leftJoin: () => qb,
      groupBy: () => qb,
      orderBy: () => qb,
      addOrderBy: () => qb,
      where: (sql: string, params: Record<string, unknown> = {}) => {
        conditions.push({ sql, params });
        return qb;
      },
      andWhere: (sql: string, params: Record<string, unknown> = {}) => {
        conditions.push({ sql, params });
        return qb;
      },
      skip: (n: number) => {
        skip = n;
        return qb;
      },
      take: (n: number) => {
        take = n;
        return qb;
      },
      clone: () => makeQb({ conditions: [...conditions], skip, take }),
      getMany: async () => page(filtered()),
      getCount: async () => filtered().length,
      getManyAndCount: async () => {
        const all = filtered();
        return [page(all), all.length];
      },
      getRawMany: async () => {
        const counts = new Map<string, number>();
        for (const row of filtered())
          counts.set(row.status, (counts.get(row.status) ?? 0) + 1);
        return [...counts.entries()].map(([status, count]) => ({
          status,
          count: String(count),
        }));
      },
    };
    return qb;
  };

  return {
    metadata,
    findOne: jest.fn(async (opts: { where?: Record<string, unknown> }) => {
      return (
        EXECUTIONS.find((e) =>
          matchWhere(e as Record<string, unknown>, opts?.where),
        ) ?? null
      );
    }),
    findAndCount: jest.fn(
      async (opts: {
        where?: Record<string, unknown>;
        skip?: number;
        take?: number;
      }) => {
        const rows = EXECUTIONS.filter((e) =>
          matchWhere(e as Record<string, unknown>, opts?.where),
        );
        const skip = opts?.skip ?? 0;
        const take = opts?.take;
        return [
          rows.slice(skip, take !== undefined ? skip + take : undefined),
          rows.length,
        ];
      },
    ),
    find: jest.fn(
      async (opts: { where?: Record<string, unknown>; take?: number }) => {
        const rows = EXECUTIONS.filter((e) =>
          matchWhere(e as Record<string, unknown>, opts?.where),
        );
        return opts?.take ? rows.slice(0, opts.take) : rows;
      },
    ),
    count: jest.fn(async (opts: { where?: Record<string, unknown> }) => {
      return EXECUTIONS.filter((e) =>
        matchWhere(e as Record<string, unknown>, opts?.where),
      ).length;
    }),
    createQueryBuilder: jest.fn(() => makeQb()),
  };
}

function build() {
  const taskRepo = makeTaskRepo();
  const execRepo = makeExecRepo();
  const versionRepo = {
    find: jest.fn(async () => []),
    findOne: jest.fn(async () => null),
  };
  const bindings = {
    listBoundExecutorIds: jest.fn(async (userId: number) =>
      userId === USER.id ? ["dev-me"] : [],
    ),
  };
  const svc = Object.create(TaskService.prototype) as TaskService;
  Object.assign(svc as unknown as Record<string, unknown>, {
    taskRepo,
    execRepo,
    versionRepo,
    reportRepo: null,
    bindings,
    logger: { warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
    secretsCrypto: { maskForResponse: (v: unknown) => v },
    executionReadCollaborator: undefined,
  });
  return { svc, taskRepo, execRepo, versionRepo, bindings };
}

async function captureError(promise: Promise<unknown>) {
  return promise.then(
    () => null,
    (err: unknown) => err as { getStatus?: () => number; errorCode?: string },
  );
}

async function expectForbidden(promise: Promise<unknown>) {
  const err = await captureError(promise);
  expect(err).toBeTruthy();
  expect(err?.getStatus?.()).toBe(403);
  expect(err?.errorCode).toBe("TASK_READ_FORBIDDEN");
}

describe("任务读面归属收口（与列表口径一致）", () => {
  describe("GET /tasks/:id（findOne）", () => {
    it("① 普通用户读他人任务详情 → 403 TASK_READ_FORBIDDEN", async () => {
      const { svc } = build();
      await expectForbidden(svc.findOne("t-foreign", USER));
    });

    it("② 任务属主读自己 → 200", async () => {
      const { svc } = build();
      await expect(svc.findOne("t-own", USER)).resolves.toMatchObject({
        id: "t-own",
      });
    });

    it("③ ADMIN 读任意（他人 / 无主）→ 200 且不查绑定", async () => {
      const { svc, bindings } = build();
      await expect(svc.findOne("t-foreign", ADMIN)).resolves.toMatchObject({
        id: "t-foreign",
      });
      await expect(svc.findOne("t-orphan", ADMIN)).resolves.toMatchObject({
        id: "t-orphan",
      });
      expect(bindings.listBoundExecutorIds).not.toHaveBeenCalled();
    });

    it("④ 已绑定执行器上的他人任务对绑定用户可见 → 200", async () => {
      const { svc, bindings } = build();
      await expect(svc.findOne("t-bound", USER)).resolves.toMatchObject({
        id: "t-bound",
      });
      expect(bindings.listBoundExecutorIds).toHaveBeenCalledWith(USER.id);
    });

    it("⑤ 无主任务 / 未绑定设备上的他人任务对普通用户 → 403", async () => {
      const { svc } = build();
      await expectForbidden(svc.findOne("t-foreign", USER));
      await expectForbidden(svc.findOne("t-orphan", USER));
    });

    it("⑥ 内部调用不传 user 维持旧口径（放行、零绑定查询）", async () => {
      const { svc, bindings } = build();
      await expect(svc.findOne("t-foreign")).resolves.toMatchObject({
        id: "t-foreign",
      });
      expect(bindings.listBoundExecutorIds).not.toHaveBeenCalled();
    });

    it("⑦ 任务不存在仍是 404 TASK_NOT_FOUND（不用 404 掩盖越权）", async () => {
      const { svc } = build();
      const err = await captureError(svc.findOne("missing", USER));
      expect(err?.getStatus?.()).toBe(404);
      expect(err?.errorCode).toBe("TASK_NOT_FOUND");
    });
  });

  describe("单任务其他读端点（export / versions / stats / compare）", () => {
    it("exportDefinition / getVersions / getExecutionStats 对他人任务 → 403", async () => {
      const { svc } = build();
      await expectForbidden(svc.exportDefinition("t-foreign", USER));
      await expectForbidden(svc.getVersions("t-foreign", USER));
      await expectForbidden(svc.getExecutionStats("t-foreign", USER));
    });

    it("compareVersions 对他人任务 → 403（版本快照不外泄）", async () => {
      const { svc } = build();
      await expectForbidden(svc.compareVersions("t-foreign", "v1", "v2", USER));
    });

    it("属主 / ADMIN 可读 export / versions / stats", async () => {
      const { svc } = build();
      await expect(svc.exportDefinition("t-own", USER)).resolves.toMatchObject({
        payload: expect.any(Object),
      });
      await expect(svc.getVersions("t-own", USER)).resolves.toEqual([]);
      await expect(svc.getExecutionStats("t-own", USER)).resolves.toMatchObject(
        { totalRuns: 1 },
      );
      await expect(
        svc.exportDefinition("t-foreign", ADMIN),
      ).resolves.toMatchObject({ payload: expect.any(Object) });
    });
  });

  describe("执行读端点", () => {
    it("getExecution 对他人任务执行 → 403", async () => {
      const { svc } = build();
      await expectForbidden(svc.getExecution("e-foreign", undefined, USER));
      await expectForbidden(svc.getExecution("e-orphan", undefined, USER));
    });

    it("getExecution 对本人 / 绑定任务执行 → 200；ADMIN 任意 → 200", async () => {
      const { svc } = build();
      await expect(
        svc.getExecution("e-own", undefined, USER),
      ).resolves.toMatchObject({
        id: "e-own",
      });
      await expect(
        svc.getExecution("e-bound", undefined, USER),
      ).resolves.toMatchObject({
        id: "e-bound",
      });
      await expect(
        svc.getExecution("e-foreign", undefined, ADMIN),
      ).resolves.toMatchObject({
        id: "e-foreign",
      });
    });

    it("getExecution 不传 user（日志读面等内部调用）维持旧口径", async () => {
      const { svc } = build();
      await expect(svc.getExecution("e-foreign")).resolves.toMatchObject({
        id: "e-foreign",
      });
    });

    it("getExecutionReport 对他人执行 → 403", async () => {
      const { svc } = build();
      await expectForbidden(
        svc.getExecutionReport("e-foreign", "t-foreign", USER),
      );
    });

    it("getExecutions（/tasks/:id/executions）对他人任务 → 403", async () => {
      const { svc } = build();
      await expectForbidden(
        svc.getExecutions(
          "t-foreign",
          { page: 1, pageSize: 20 } as never,
          USER,
        ),
      );
      const own = await svc.getExecutions(
        "t-own",
        { page: 1, pageSize: 20 } as never,
        USER,
      );
      expect(own.items.map((e: { id: string }) => e.id)).toEqual(["e-own"]);
    });
  });

  describe("getAllExecutions 列表按可见任务收窄", () => {
    it("普通用户只返回可见任务（自己 + 绑定设备）的执行", async () => {
      const { svc } = build();
      const res = await svc.getAllExecutions(
        { page: 1, pageSize: 20 } as never,
        USER,
      );
      expect(res.items.map((e: { id: string }) => e.id).sort()).toEqual([
        "e-bound",
        "e-own",
      ]);
      expect(res.total).toBe(2);
    });

    it("ADMIN 与内部调用（无 user）维持全量", async () => {
      const { svc } = build();
      const admin = await svc.getAllExecutions(
        { page: 1, pageSize: 20 } as never,
        ADMIN,
      );
      expect(admin.total).toBe(4);
      const internal = await svc.getAllExecutions({
        page: 1,
        pageSize: 20,
      } as never);
      expect(internal.total).toBe(4);
    });

    it("keyset 分支（cursor=）同样按可见任务收窄且 total 一致", async () => {
      const { svc } = build();
      const res = await svc.getAllExecutions(
        { page: 1, pageSize: 20, cursor: "" } as never,
        USER,
      );
      expect(res.items.map((e: { id: string }) => e.id).sort()).toEqual([
        "e-bound",
        "e-own",
      ]);
      expect(res.total).toBe(2);
      expect(res.nextCursor).toBeNull();
    });

    it("既有 status 过滤与归属过滤 AND 组合（不互相短路）", async () => {
      const { svc } = build();
      const res = await svc.getAllExecutions(
        { page: 1, pageSize: 20, status: "success" } as never,
        USER,
      );
      expect(res.items.map((e: { id: string }) => e.id)).toEqual(["e-own"]);
      expect(res.total).toBe(1);
    });
  });

  describe("控制器透传 @CurrentUser() user", () => {
    it("所有受影响读端点把 user 传给 service", async () => {
      const taskService = {
        findOne: jest.fn().mockResolvedValue({}),
        exportDefinition: jest.fn().mockResolvedValue({
          filename: "x.json",
          payload: {},
        }),
        getExecutionStats: jest.fn().mockResolvedValue({}),
        getVersions: jest.fn().mockResolvedValue([]),
        compareVersions: jest.fn().mockResolvedValue({}),
        getExecutions: jest.fn().mockResolvedValue({ items: [], total: 0 }),
        getAllExecutions: jest.fn().mockResolvedValue({ items: [], total: 0 }),
        getExecution: jest.fn().mockResolvedValue({}),
        getExecutionReport: jest.fn().mockResolvedValue({}),
      };
      const controller = new TaskController(
        taskService as never,
        {} as never,
        { log: jest.fn() } as never,
      );
      const res = {
        setHeader: jest.fn(),
        send: jest.fn(),
      } as never;
      const page = { page: 1, pageSize: 20 } as never;

      await controller.findOne("t-1", USER);
      expect(taskService.findOne).toHaveBeenCalledWith("t-1", USER);

      await controller.exportDefinition("t-1", res, USER);
      expect(taskService.exportDefinition).toHaveBeenCalledWith("t-1", USER);

      await controller.getStats("t-1", USER);
      expect(taskService.getExecutionStats).toHaveBeenCalledWith("t-1", USER);

      await controller.getVersions("t-1", USER);
      expect(taskService.getVersions).toHaveBeenCalledWith("t-1", USER);

      await controller.compareVersions("t-1", "v1", "v2", USER);
      expect(taskService.compareVersions).toHaveBeenCalledWith(
        "t-1",
        "v1",
        "v2",
        USER,
      );

      await controller.executions("t-1", page, USER);
      expect(taskService.getExecutions).toHaveBeenCalledWith("t-1", page, USER);

      await controller.allExecutions(page, USER);
      expect(taskService.getAllExecutions).toHaveBeenCalledWith(page, USER);

      await controller.execution("t-1", "e-1", USER);
      expect(taskService.getExecution).toHaveBeenCalledWith("e-1", "t-1", USER);

      await controller.executionReport("t-1", "e-1", USER);
      expect(taskService.getExecutionReport).toHaveBeenCalledWith(
        "e-1",
        "t-1",
        USER,
      );

      await controller.executionByExecId("e-1", USER);
      expect(taskService.getExecution).toHaveBeenCalledWith(
        "e-1",
        undefined,
        USER,
      );
    });
  });
});
