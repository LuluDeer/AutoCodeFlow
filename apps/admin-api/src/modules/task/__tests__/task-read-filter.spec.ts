import { TaskController } from "../task.controller";
import { TaskService } from "../task.service";
import { UserRole } from "../../users/entities/user.entity";

/**
 * Round16 红队缺陷修复：GET /tasks 读面按真实实体列收口。
 * Task 实体确有 executorId（R6 pinning）与 ownerUserId（NF-03 创建者），
 * 故非 ADMIN 可见集 = 本人创建 ∪ 绑定设备上的任务；ADMIN/缺省参数零变化。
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
const STRANGER = mkUser(4, UserRole.USER);
const PAGE = { page: 1, pageSize: 20 } as never;

const TASKS = [
  { id: "t-own", name: "own", ownerUserId: USER.id, executorId: "dev-me" },
  { id: "t-bound", name: "bound", ownerUserId: 9, executorId: "dev-me" },
  {
    id: "t-foreign",
    name: "foreign",
    ownerUserId: OTHER.id,
    executorId: "dev-other",
  },
  { id: "t-orphan", name: "orphan", ownerUserId: null, executorId: null },
];

function matchValue(actual: unknown, expected: unknown): boolean {
  if (expected && typeof expected === "object" && "type" in expected) {
    const op = expected as { type: string; value?: unknown };
    if (op.type === "in") return (op.value as unknown[]).includes(actual);
    if (op.type === "isNull") return actual === null;
    if (op.type === "not") return actual !== op.value;
  }
  return actual === expected;
}

function matchWhere(row: Record<string, unknown>, where: unknown): boolean {
  if (Array.isArray(where)) return where.some((w) => matchWhere(row, w));
  if (!where || typeof where !== "object") return true;
  return Object.entries(where as Record<string, unknown>).every(([k, v]) =>
    matchValue(row[k], v),
  );
}

const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);

function build(bound: string[] = ["dev-me"]) {
  const taskRepo = {
    findAndCount: jest.fn(async (opts: { where?: unknown }) => {
      const rows = TASKS.filter((t) => matchWhere(t as never, opts.where));
      return [rows, rows.length];
    }),
    createQueryBuilder: jest.fn(),
  };
  const execRepo = {
    find: jest.fn(async () => []),
    createQueryBuilder: jest.fn(),
  };
  const bindings = {
    listBoundExecutorIds: jest.fn(async () => [...bound]),
  };
  const svc = Object.create(TaskService.prototype) as TaskService;
  Object.assign(svc as unknown as Record<string, unknown>, {
    taskRepo,
    execRepo,
    bindings,
    logger: { warn: jest.fn() },
    secretsCrypto: { maskForResponse: (v: unknown) => v },
  });
  return { svc, taskRepo, execRepo, bindings };
}

describe("Round16 tasks 读面按创建者 ∪ 绑定设备过滤", () => {
  it("① ADMIN 全量零过滤：不查绑定，where 保持单对象", async () => {
    const { svc, bindings, taskRepo } = build();
    const out = await svc.findAll(PAGE, ADMIN);
    expect(ids(out.items)).toEqual([
      "t-own",
      "t-bound",
      "t-foreign",
      "t-orphan",
    ]);
    expect(bindings.listBoundExecutorIds).not.toHaveBeenCalled();
    expect(Array.isArray(taskRepo.findAndCount.mock.calls[0][0].where)).toBe(
      false,
    );
  });

  it("② 非 ADMIN = 本人创建 ∪ 绑定设备任务，跨用户任务不可见", async () => {
    const { svc, bindings } = build();
    const out = await svc.findAll(PAGE, USER);
    expect(ids(out.items)).toEqual(["t-own", "t-bound"]);
    expect(out.total).toBe(2);
    expect(bindings.listBoundExecutorIds).toHaveBeenCalledWith(USER.id);
  });

  it("③ 无绑定只看自己创建的；既无绑定也无创建行 ⇒ 空", async () => {
    const own = await build([]).svc.findAll(PAGE, USER);
    expect(ids(own.items)).toEqual(["t-own"]);
    const none = await build([]).svc.findAll(PAGE, STRANGER);
    expect(none.items).toEqual([]);
    expect(none.total).toBe(0);
  });

  it("④ 跨用户切换绑定设备不改变归属判定方向", async () => {
    const { svc } = build(["dev-other"]);
    const out = await svc.findAll(PAGE, USER);
    expect(ids(out.items)).toEqual(["t-own", "t-foreign"]);
    expect(ids(out.items)).not.toContain("t-bound");
  });

  it("⑤ 签名兼容：内部调用省略 user / 传 null 均保持全量、零绑定查询", async () => {
    const { svc, bindings } = build();
    expect(ids((await svc.findAll(PAGE)).items)).toHaveLength(4);
    expect(ids((await svc.findAll(PAGE, null)).items)).toHaveLength(4);
    expect(bindings.listBoundExecutorIds).not.toHaveBeenCalled();
  });

  it("⑥ keyset 分支同样带归属谓词（过滤后 total 与 items 一致）", async () => {
    const { svc } = build();
    let captured: unknown;
    const qb: Record<string, unknown> = {};
    const chain = () => qb;
    Object.assign(qb, {
      orderBy: chain,
      addOrderBy: chain,
      where(w: unknown) {
        captured = w;
        return qb;
      },
      getCount: async () =>
        TASKS.filter((t) => matchWhere(t as never, captured)).length,
      // C2：keyset 分支的 count 走 `qb.clone()` 分体（count 与页查询各持一份
      // builder）。克隆体只需要能回答「过滤后的全量行数」；游标是空串（起点），
      // 克隆发生时还没有游标谓词。
      clone: () => ({
        getCount: async () =>
          TASKS.filter((t) => matchWhere(t as never, captured)).length,
      }),
      take: chain,
      getMany: async () =>
        TASKS.filter((t) => matchWhere(t as never, captured)),
    });
    (
      svc as unknown as { taskRepo: { createQueryBuilder: unknown } }
    ).taskRepo.createQueryBuilder = jest.fn(() => qb);

    const out = await svc.findAll(
      { page: 1, pageSize: 20, cursor: "" } as never,
      USER,
    );
    expect(ids(out.items)).toEqual(["t-own", "t-bound"]);
    expect(out.total).toBe(2);
    expect(JSON.stringify(captured)).toContain("ownerUserId");
    expect(JSON.stringify(captured)).toContain("executorId");
  });

  it("⑦ lastStatus 手写 QB 分支同样带归属谓词", async () => {
    const { svc, execRepo } = build();
    const captured: string[] = [];
    const subQb: Record<string, unknown> = {};
    const chain = () => subQb;
    Object.assign(subQb, {
      select: chain,
      where: chain,
      andWhere: chain,
      orderBy: chain,
      addOrderBy: chain,
      limit: chain,
      setParameters: chain,
      getQuery: () => "1",
      getParameters: () => ({}),
    });
    execRepo.createQueryBuilder.mockImplementation(() => subQb);

    const taskQb: Record<string, unknown> = {};
    const taskChain = () => taskQb;
    Object.assign(taskQb, {
      where: taskChain,
      andWhere(cond: string) {
        captured.push(cond);
        return taskQb;
      },
      select: taskChain,
      orderBy: taskChain,
      addOrderBy: taskChain,
      skip: taskChain,
      take: taskChain,
      getManyAndCount: async () => [TASKS.slice(0, 2), 2],
    });
    (
      svc as unknown as { taskRepo: { createQueryBuilder: unknown } }
    ).taskRepo.createQueryBuilder = jest.fn(() => taskQb);

    const out = await svc.findAll(
      { page: 1, pageSize: 20, lastStatus: "SUCCESS" } as never,
      USER,
    );
    expect(captured.join(" ")).toContain("task.ownerUserId = :__viewerOwner");
    expect(captured.join(" ")).toContain(
      "task.executorId IN (:...__viewerExecutors)",
    );
    expect(ids(out.items)).toEqual(["t-own", "t-bound"]);
  });

  it("⑧ controller 把 @CurrentUser 身份透传到 service", async () => {
    const taskService = {
      findAll: jest.fn(async () => ({ items: [], total: 0 })),
    };
    const ctl = new TaskController(
      taskService as never,
      {} as never,
      {} as never,
    );
    await ctl.findAll(PAGE, USER);
    expect(taskService.findAll).toHaveBeenCalledWith(PAGE, USER);
  });
});
