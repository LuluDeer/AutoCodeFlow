import { FindOperator } from "typeorm";

import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { WorkbenchPinsService } from "../workbench-pins.service";

/**
 * W5-6 置顶快捷入口服务单测（假仓储 + 内存替身，未接真实 PG）。
 *
 * 覆盖：
 *  (a) 列表按 sortOrder 升序，只返回当前用户条目；
 *  (b) 新增：本人 task / 官方模板 / 站内页面可置顶；重复目标幂等返回；
 *  (c) 不可见目标（他人 task / 他人自定义模板）、非法 uuid、`javascript:` 页面 400；
 *  (d) 超上限 30 条 → 409；
 *  (e) 删除：本人条目删除；他人 / 缺失条目 404；
 *  (f) 重排：集合一致且无重复时落 sortOrder；重复 id / 集合不一致 → 400。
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

const TASK_OWNED = "11111111-1111-4111-8111-111111111111";
const TASK_OTHER = "22222222-2222-4111-8222-222222222222";
const TEMPLATE_OFFICIAL = "33333333-3333-4111-8333-333333333333";
const TEMPLATE_OWNED = "44444444-4444-4111-8444-444444444444";
const TEMPLATE_OTHER = "55555555-5555-4111-8555-555555555555";

interface PinRow {
  id: string;
  userId: number;
  targetType: "task" | "task_template" | "page";
  targetRef: string;
  title: string | null;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

const matchField = (whereVal: unknown, rowVal: unknown): boolean => {
  if (whereVal instanceof FindOperator) {
    if (whereVal.type === "in") {
      return (whereVal.value as unknown[]).includes(rowVal);
    }
    return rowVal === whereVal.value;
  }
  if (Array.isArray(whereVal)) return whereVal.includes(rowVal);
  return rowVal === whereVal;
};

const matchEq = (
  where: Record<string, unknown>,
  row: Record<string, unknown>,
  keys: string[],
): boolean =>
  keys.every((k) =>
    where[k] === undefined ? true : matchField(where[k], row[k]),
  );

function makePinsRepo(source: PinRow[]) {
  const rows = source.map((r) => ({ ...r }));
  return {
    rows,
    find: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
      rows
        .filter((r) =>
          matchEq(where, r, ["userId", "id", "targetType", "targetRef"]),
        )
        .slice()
        .sort(
          (a, b) =>
            a.sortOrder - b.sortOrder ||
            a.createdAt.getTime() - b.createdAt.getTime(),
        ),
    ),
    findOne: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        rows.find((r) =>
          matchEq(where, r, ["userId", "id", "targetType", "targetRef"]),
        ) ?? null,
    ),
    findOneOrFail: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        rows.find((r) => matchEq(where, r, ["id"])) ?? { id: "missing" },
    ),
    count: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        rows.filter((r) => matchEq(where, r, ["userId"])).length,
    ),
    create: jest.fn(
      (entity: Omit<PinRow, "id" | "createdAt" | "updatedAt">) => ({
        ...entity,
        id: `pin-${rows.length + 1}`,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    ),
    insert: jest.fn(async (entity: PinRow) => {
      rows.push(entity);
      return { identifiers: [{ id: entity.id }] };
    }),
    delete: jest.fn(async (where: Record<string, unknown>) => {
      const idx = rows.findIndex((r) => matchEq(where, r, ["id", "userId"]));
      if (idx >= 0) rows.splice(idx, 1);
      return { affected: idx >= 0 ? 1 : 0 };
    }),
    update: jest.fn(
      async (
        where: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        let affected = 0;
        rows.forEach((r) => {
          if (!matchEq(where, r, ["id", "userId"])) return;
          Object.assign(r, patch);
          affected += 1;
        });
        return { affected };
      },
    ),
  };
}

function makeTargetRepo(rows: Record<string, unknown>[]) {
  return {
    findOne: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        rows.find((r) => matchEq(where, r, ["id"])) ?? null,
    ),
  };
}

function makeService(pins: PinRow[], tasks: unknown[], templates: unknown[]) {
  const pinsRepo = makePinsRepo(pins as PinRow[]);
  const taskRepo = makeTargetRepo(tasks as Record<string, unknown>[]);
  const templateRepo = makeTargetRepo(templates as Record<string, unknown>[]);
  const service = new WorkbenchPinsService(
    pinsRepo as never,
    taskRepo as never,
    templateRepo as never,
  );
  return { service, pinsRepo, taskRepo, templateRepo };
}

const baseDate = new Date("2026-12-24T00:00:00Z");

const seedPins: PinRow[] = [
  {
    id: "pin-1",
    userId: ALICE.id,
    targetType: "page",
    targetRef: "/me/todo",
    title: null,
    sortOrder: 1,
    createdAt: baseDate,
    updatedAt: baseDate,
  },
  {
    id: "pin-2",
    userId: ALICE.id,
    targetType: "task",
    targetRef: TASK_OWNED,
    title: "我的任务",
    sortOrder: 0,
    createdAt: baseDate,
    updatedAt: baseDate,
  },
  {
    id: "pin-3",
    userId: BOB.id,
    targetType: "page",
    targetRef: "/run-presets",
    title: null,
    sortOrder: 0,
    createdAt: baseDate,
    updatedAt: baseDate,
  },
];

const tasks = [
  { id: TASK_OWNED, ownerUserId: ALICE.id },
  { id: TASK_OTHER, ownerUserId: BOB.id },
];

const templates = [
  { id: TEMPLATE_OFFICIAL, isOfficial: true, createdBy: null },
  {
    id: TEMPLATE_OWNED,
    isOfficial: false,
    createdBy: `user:${ALICE.id}|alice`,
  },
  { id: TEMPLATE_OTHER, isOfficial: false, createdBy: `user:${BOB.id}|bob` },
];

describe("WorkbenchPinsService", () => {
  it("列表只返回当前用户条目并按 sortOrder 升序", async () => {
    const { service } = makeService(seedPins, tasks, templates);
    const list = await service.list(ALICE);
    expect(list.items.map((p) => p.id)).toEqual(["pin-2", "pin-1"]);
    expect(list.items.every((p) => p.userId === ALICE.id)).toBe(true);
  });

  it("新增本人 task / 官方模板 / 站内页面成功；重复目标幂等返回", async () => {
    const { service, pinsRepo } = makeService([], tasks, templates);

    const taskPin = await service.create(ALICE, {
      targetType: "task",
      targetRef: TASK_OWNED,
    });
    expect(taskPin.targetType).toBe("task");

    const pagePin = await service.create(ALICE, {
      targetType: "page",
      targetRef: "/tasks",
    });
    expect(pagePin.targetRef).toBe("/tasks");

    const tplPin = await service.create(ALICE, {
      targetType: "task_template",
      targetRef: TEMPLATE_OFFICIAL,
    });
    expect(tplPin.targetType).toBe("task_template");

    // 重复 page 幂等返回已有，不新增行
    const again = await service.create(ALICE, {
      targetType: "page",
      targetRef: "/tasks",
    });
    expect(again.id).toBe(pagePin.id);
    expect(pinsRepo.rows.filter((r) => r.targetType === "page")).toHaveLength(
      1,
    );
  });

  it("不可见目标 / 非法 uuid / 脚本协议页面一律 400", async () => {
    const { service } = makeService([], tasks, templates);

    await expect(
      service.create(ALICE, { targetType: "task", targetRef: TASK_OTHER }),
    ).rejects.toMatchObject({ errorCode: "WORKBENCH_PIN_TARGET_INVALID" });

    await expect(
      service.create(ALICE, { targetType: "task", targetRef: "not-a-uuid" }),
    ).rejects.toMatchObject({ errorCode: "WORKBENCH_PIN_TARGET_INVALID" });

    await expect(
      service.create(ALICE, {
        targetType: "task_template",
        targetRef: TEMPLATE_OTHER,
      }),
    ).rejects.toMatchObject({ errorCode: "WORKBENCH_PIN_TARGET_INVALID" });

    await expect(
      service.create(ALICE, {
        targetType: "page",
        targetRef: "javascript:alert(1)",
      }),
    ).rejects.toMatchObject({ errorCode: "WORKBENCH_PIN_TARGET_INVALID" });

    await expect(
      service.create(ALICE, {
        targetType: "page",
        targetRef: "//evil.example.com",
      }),
    ).rejects.toMatchObject({ errorCode: "WORKBENCH_PIN_TARGET_INVALID" });
  });

  it("自定义模板属主本人可置顶；管理员可见他人 task", async () => {
    const { service } = makeService([], tasks, templates);

    const ownedTpl = await service.create(ALICE, {
      targetType: "task_template",
      targetRef: TEMPLATE_OWNED,
    });
    expect(ownedTpl.targetType).toBe("task_template");

    const adminTask = await service.create(ADMIN, {
      targetType: "task",
      targetRef: TASK_OTHER,
    });
    expect(adminTask.targetType).toBe("task");
  });

  it("超过 30 条上限 → 409", async () => {
    const full: PinRow[] = Array.from({ length: 30 }, (_, i) => ({
      id: `pin-${i}`,
      userId: ALICE.id,
      targetType: "page",
      targetRef: `/page-${i}`,
      title: null,
      sortOrder: i,
      createdAt: baseDate,
      updatedAt: baseDate,
    }));
    const { service } = makeService(full, tasks, templates);
    await expect(
      service.create(ALICE, { targetType: "page", targetRef: "/extra" }),
    ).rejects.toMatchObject({ errorCode: "WORKBENCH_PIN_LIMIT_EXCEEDED" });
  });

  it("删除本人条目成功；他人 / 缺失条目 404", async () => {
    const { service, pinsRepo } = makeService(seedPins, tasks, templates);

    await service.remove(ALICE, "pin-1");
    expect(pinsRepo.rows.find((r) => r.id === "pin-1")).toBeUndefined();

    await expect(service.remove(ALICE, "pin-3")).rejects.toMatchObject({
      errorCode: "WORKBENCH_PIN_NOT_FOUND",
    });
    await expect(service.remove(ALICE, "pin-missing")).rejects.toMatchObject({
      errorCode: "WORKBENCH_PIN_NOT_FOUND",
    });
  });

  it("重排：集合一致无重复时落 sortOrder；重复 / 集合不一致 → 400", async () => {
    const { service, pinsRepo } = makeService(seedPins, tasks, templates);

    const reordered = await service.reorder(ALICE, {
      ids: ["pin-1", "pin-2"],
    });
    expect(reordered.items.map((p) => p.id)).toEqual(["pin-1", "pin-2"]);
    const byId = Object.fromEntries(
      pinsRepo.rows.map((r) => [r.id, r.sortOrder]),
    );
    expect(byId["pin-1"]).toBe(0);
    expect(byId["pin-2"]).toBe(1);

    await expect(
      service.reorder(ALICE, { ids: ["pin-2", "pin-2"] }),
    ).rejects.toMatchObject({ errorCode: "WORKBENCH_PIN_ORDER_INVALID" });

    await expect(
      service.reorder(ALICE, { ids: ["pin-1", "pin-3"] }),
    ).rejects.toMatchObject({ errorCode: "WORKBENCH_PIN_ORDER_INVALID" });
  });
});
