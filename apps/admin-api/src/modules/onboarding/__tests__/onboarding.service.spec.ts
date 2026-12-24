import { MS_PER_DAY } from "../onboarding.constants";
import { OnboardingService } from "../onboarding.service";
import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";

/**
 * W6-3 入职清单服务单测（假仓储 + 内存替身，未接真实 PG）。
 *
 * 覆盖：
 *  (a) 模板项 key 去重（重复 key → ONBOARDING_DUPLICATE_ITEM_KEY）；
 *  (b) 实例化时按 dueOffsetDays 由 startedAt 算绝对 dueAt，整套 dueAt 取最大值；
 *  (c) 非员工 / 非主管 / 非 ADMIN 改清单项 → 403（读面同形 404）；
 *  (d) 重复 complete 幂等（completedAt 不被刷新），完成后 cancel → 409；
 *  (e) 模板停用不能实例化、已有实例的模板不能删除；
 *  (f) 创建后给员工与主管各发一条站内通知，通知失败不阻断创建。
 */

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@x",
  role: UserRole.ADMIN,
  isActive: true,
};
const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};
const BOB: AuthUser = {
  id: 3,
  username: "bob",
  email: "bob@x",
  role: UserRole.USER,
  isActive: true,
};

const baseDate = new Date("2026-12-24T00:00:00Z");

interface TemplateItemRow {
  key: string;
  title: string;
  description: string | null;
  ownerRole: string | null;
  dueOffsetDays: number | null;
}

interface TemplateRow {
  id: string;
  name: string;
  description: string | null;
  department: string | null;
  roleKey: string | null;
  items: TemplateItemRow[];
  enabled: boolean;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

interface RunItemRow extends TemplateItemRow {
  dueAt: string | null;
  done: boolean;
  doneAt: string | null;
  note: string | null;
}

interface RunRow {
  id: string;
  templateId: string;
  employeeUserId: string;
  managerUserId: string | null;
  status: "active" | "completed" | "cancelled";
  startedAt: Date;
  dueAt: Date | null;
  items: RunItemRow[];
  completedAt: Date | null;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

type AnyRow = Record<string, unknown>;

const asRow = (value: object): AnyRow => value as AnyRow;

function matchesWhere(where: unknown, row: object): boolean {
  if (Array.isArray(where)) {
    return where.some((clause) => matchesWhere(clause, row));
  }
  if (!where || typeof where !== "object") return true;
  const record = asRow(row);
  return Object.entries(where as AnyRow).every(
    ([key, value]) => record[key] === value,
  );
}

function sortRows<T extends object>(
  rows: T[],
  order?: Record<string, "ASC" | "DESC">,
): T[] {
  if (!order) return rows;
  const entries = Object.entries(order);
  return [...rows].sort((a, b) => {
    for (const [key, direction] of entries) {
      const av = asRow(a)[key];
      const bv = asRow(b)[key];
      const cmp =
        av instanceof Date && bv instanceof Date
          ? av.getTime() - bv.getTime()
          : String(av).localeCompare(String(bv));
      if (cmp !== 0) return direction === "ASC" ? cmp : -cmp;
    }
    return 0;
  });
}

function makeRepo<T extends object>(rows: T[], prefix: string) {
  let seq = rows.length;
  const nextId = () => `${prefix}-${++seq}`;
  const repo = {
    rows,
    find: jest.fn(
      async (
        opts: { where?: unknown; order?: Record<string, "ASC" | "DESC"> } = {},
      ) =>
        sortRows(
          rows.filter((row) => matchesWhere(opts.where, row)),
          opts.order,
        ),
    ),
    findOne: jest.fn(
      async (opts: { where: unknown }) =>
        rows.find((row) => matchesWhere(opts.where, row)) ?? null,
    ),
    findOneOrFail: jest.fn(async (opts: { where: unknown }) => {
      const found = rows.find((row) => matchesWhere(opts.where, row));
      if (!found) throw new Error("not found");
      return found;
    }),
    count: jest.fn(
      async (opts: { where?: unknown } = {}) =>
        rows.filter((row) => matchesWhere(opts.where, row)).length,
    ),
    create: jest.fn((entity: object) => ({ ...entity })),
    insert: jest.fn(async (entity: object) => {
      const row = {
        ...entity,
        id: asRow(entity).id ?? nextId(),
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.push(row as unknown as T);
      return { identifiers: [{ id: asRow(row).id }] };
    }),
    save: jest.fn(async (entity: object) => {
      const row = {
        ...entity,
        id: asRow(entity).id ?? nextId(),
        createdAt: asRow(entity).createdAt ?? new Date(),
        updatedAt: new Date(),
      };
      rows.push(row as unknown as T);
      return row;
    }),
    update: jest.fn(async (criteria: object, patch: object) => {
      let affected = 0;
      for (const row of rows) {
        if (!matchesWhere(criteria, row)) continue;
        Object.assign(asRow(row), patch, { updatedAt: new Date() });
        affected += 1;
      }
      return { affected };
    }),
    delete: jest.fn(async (criteria: object) => {
      const index = rows.findIndex((row) => matchesWhere(criteria, row));
      if (index >= 0) rows.splice(index, 1);
      return { affected: index >= 0 ? 1 : 0 };
    }),
  };
  return repo;
}

const templateItem = (
  key: string,
  dueOffsetDays: number | null,
): TemplateItemRow => ({
  key,
  title: `任务 ${key}`,
  description: null,
  ownerRole: "hr",
  dueOffsetDays,
});

function seedTemplates(): TemplateRow[] {
  return [
    {
      id: "tpl-1",
      name: "标准入职",
      description: null,
      department: "研发",
      roleKey: null,
      items: [
        templateItem("account", 0),
        templateItem("device", 3),
        templateItem("training", null),
      ],
      enabled: true,
      createdByUserId: String(ADMIN.id),
      createdAt: baseDate,
      updatedAt: baseDate,
    },
    {
      id: "tpl-off",
      name: "已停用模板",
      description: null,
      department: null,
      roleKey: null,
      items: [templateItem("account", 0)],
      enabled: false,
      createdByUserId: String(ADMIN.id),
      createdAt: baseDate,
      updatedAt: baseDate,
    },
  ];
}

function runItem(key: string, dueAt: string | null): RunItemRow {
  return {
    key,
    title: `任务 ${key}`,
    description: null,
    ownerRole: "hr",
    dueOffsetDays: null,
    dueAt,
    done: false,
    doneAt: null,
    note: null,
  };
}

function seedRuns(): RunRow[] {
  // 截止时间以「当前时刻」为基准构造：逾期项恒在过去、未逾期项恒在未来，
  // 断言不依赖测试跑在哪一天（用固定 baseDate 会让「account 是否逾期」随日期漂移）。
  const now = Date.now();
  return [
    {
      id: "run-1",
      templateId: "tpl-1",
      employeeUserId: String(ALICE.id),
      managerUserId: String(BOB.id),
      status: "active",
      startedAt: baseDate,
      dueAt: new Date(now + 3 * MS_PER_DAY),
      items: [
        runItem("account", new Date(now + 2 * MS_PER_DAY).toISOString()),
        runItem("device", new Date(now + 3 * MS_PER_DAY).toISOString()),
        // 逾期项：截止时间在当前时刻之前。
        runItem("overdue", new Date(now - MS_PER_DAY).toISOString()),
      ],
      completedAt: null,
      createdByUserId: String(ADMIN.id),
      createdAt: baseDate,
      updatedAt: baseDate,
    },
  ];
}

function makeService(
  opts: {
    templates?: TemplateRow[];
    runs?: RunRow[];
    notifications?: { create: jest.Mock } | null;
  } = {},
) {
  const templatesRepo = makeRepo(opts.templates ?? seedTemplates(), "tpl");
  const runsRepo = makeRepo(opts.runs ?? seedRuns(), "run");
  const usersRepo = {
    // 与 TypeORM 同形：入参是 { where: { id } }，不是裸条件对象。
    findOne: jest.fn(
      async (opts: { where: { id: number } }) =>
        [
          { id: ADMIN.id, isActive: true },
          { id: ALICE.id, isActive: true },
          { id: BOB.id, isActive: true },
        ].find((row) => row.id === opts.where.id) ?? null,
    ),
  };
  const dataSource = {
    transaction: async (cb: (manager: unknown) => Promise<unknown>) =>
      cb({ getRepository: () => runsRepo }),
  };
  const notifications =
    opts.notifications === undefined
      ? { create: jest.fn(async () => ({ id: "notification-1" })) }
      : opts.notifications;

  const service = new OnboardingService(
    templatesRepo as never,
    runsRepo as never,
    usersRepo as never,
    dataSource as never,
    null,
    notifications as never,
  );
  return { service, templatesRepo, runsRepo, usersRepo, notifications };
}

describe("OnboardingService", () => {
  it("模板项 key 重复 → ONBOARDING_DUPLICATE_ITEM_KEY（含首尾空白归一后的重复）", async () => {
    const { service } = makeService();
    await expect(
      service.createTemplate(ADMIN, {
        name: "重复 key",
        items: [
          { key: "account", title: "开通账号" },
          { key: " account ", title: "再次开通" },
        ],
      }),
    ).rejects.toMatchObject({
      errorCode: "ONBOARDING_DUPLICATE_ITEM_KEY",
      params: { key: "account" },
    });
  });

  it("实例化：按 dueOffsetDays 由 startedAt 算 dueAt，整套 dueAt 取最大值", async () => {
    const { service, notifications } = makeService();
    const run = await service.createRun(ADMIN, {
      templateId: "tpl-1",
      employeeUserId: String(ALICE.id),
      managerUserId: String(BOB.id),
    });

    expect(run.status).toBe("active");
    expect(run.items).toHaveLength(3);
    const byKey = Object.fromEntries(run.items.map((item) => [item.key, item]));
    const startedAt = new Date(run.startedAt).getTime();

    expect(byKey["account"].dueAt).toBe(new Date(startedAt).toISOString());
    expect(byKey["device"].dueAt).toBe(
      new Date(startedAt + 3 * MS_PER_DAY).toISOString(),
    );
    expect(byKey["training"].dueAt).toBeNull();
    expect(new Date(run.dueAt as unknown as string).getTime()).toBe(
      startedAt + 3 * MS_PER_DAY,
    );
    expect(byKey["account"].done).toBe(false);
    expect(byKey["account"].doneAt).toBeNull();

    // 员工与主管各一条通知。
    expect(notifications?.create).toHaveBeenCalledTimes(2);
    const kinds = (notifications?.create.mock.calls ?? []).map(
      (call) => (call[0] as { kind: string }).kind,
    );
    expect(kinds).toEqual(["onboarding.run_created", "onboarding.run_created"]);
  });

  it("非员工 / 非主管改清单项 → 403；员工本人可勾选并记 doneAt / note", async () => {
    const { service } = makeService();
    // run-1 的员工是 ALICE、主管是 BOB；CAROL 两者都不是。
    const carol: AuthUser = { ...BOB, id: 42, username: "carol" };

    await expect(
      service.patchRunItem(carol, "run-1", "account", { done: true }),
    ).rejects.toMatchObject({ errorCode: "ONBOARDING_FORBIDDEN" });
    // 主管可改（管理视角勾选也是合法路径）。
    await expect(
      service.patchRunItem(BOB, "run-1", "device", { done: true }),
    ).resolves.toMatchObject({ id: "run-1" });

    const patched = await service.patchRunItem(ALICE, "run-1", "account", {
      done: true,
      note: " 已开通 ",
    });
    const account = patched.items.find((item) => item.key === "account");
    expect(account?.done).toBe(true);
    expect(account?.doneAt).not.toBeNull();
    expect(account?.note).toBe("已开通");
  });

  it("重复 complete 幂等（completedAt 不刷新）；完成后 cancel → 409", async () => {
    const { service } = makeService();
    const first = await service.completeRun(ALICE, "run-1");
    expect(first.status).toBe("completed");
    expect(first.completedAt).not.toBeNull();

    const second = await service.completeRun(ALICE, "run-1");
    expect(second.status).toBe("completed");
    expect(second.completedAt).toEqual(first.completedAt);

    await expect(service.cancelRun(ALICE, "run-1")).rejects.toMatchObject({
      errorCode: "ONBOARDING_INVALID_STATE",
      params: { status: "completed" },
    });
  });

  it("停用模板不能实例化；已有实例的模板不能删除", async () => {
    const { service } = makeService();
    await expect(
      service.createRun(ADMIN, {
        templateId: "tpl-off",
        employeeUserId: String(ALICE.id),
      }),
    ).rejects.toMatchObject({ errorCode: "ONBOARDING_TEMPLATE_DISABLED" });

    await expect(service.removeTemplate(ADMIN, "tpl-1")).rejects.toMatchObject({
      errorCode: "ONBOARDING_TEMPLATE_IN_USE",
      params: { count: 1 },
    });
  });

  it("读隔离：非参与者与不存在同形 404；ADMIN 可读；进度统计逾期项", async () => {
    const { service } = makeService();
    await expect(service.getRun(BOB, "run-1")).resolves.toMatchObject({
      id: "run-1",
    });
    await expect(service.getRun(ADMIN, "run-1")).resolves.toMatchObject({
      id: "run-1",
    });

    const outsider: AuthUser = { ...BOB, id: 99, username: "carol" };
    await expect(service.getRun(outsider, "run-1")).rejects.toMatchObject({
      errorCode: "ONBOARDING_RUN_NOT_FOUND",
    });
    await expect(service.getRun(outsider, "no-such-run")).rejects.toMatchObject(
      { errorCode: "ONBOARDING_RUN_NOT_FOUND" },
    );

    const progress = await service.getRunProgress(ALICE, "run-1");
    expect(progress).toMatchObject({
      total: 3,
      done: 0,
      overdue: 1,
      percent: 0,
    });
  });

  it("通知失败 fail-open：创建仍成功，仅 warn", async () => {
    const notifications = {
      create: jest.fn(async () => {
        throw new Error("inbox down");
      }),
    };
    const { service } = makeService({ notifications });
    await expect(
      service.createRun(ADMIN, {
        templateId: "tpl-1",
        employeeUserId: String(ALICE.id),
      }),
    ).resolves.toMatchObject({ status: "active" });
    expect(notifications.create).toHaveBeenCalledTimes(1);
  });
});
