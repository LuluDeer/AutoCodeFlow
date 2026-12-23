import { BusinessObjectService } from "../business-object.service";
import { WorkItemService } from "../work-item.service";
import { makeFakeRepo } from "./fake-repository";

const EMP = "11111111-1111-4111-8111-111111111111";
const OTHER_EMP = "99999999-9999-4999-8999-999999999999";
const OBJ_ID = "22222222-2222-4222-8222-222222222222";
const EMP_NAME = "对象小美";
const PAST = "2020-01-01T00:00:00.000Z";
const FUTURE = "2099-01-01T00:00:00.000Z";

const OBJECT = {
  id: OBJ_ID,
  objectType: "customer",
  externalRef: "C-001",
  name: "张三",
  ownerUserId: null,
  aclScope: {},
  version: 1,
  createdAt: new Date("2026-12-14T00:00:00Z"),
  updatedAt: new Date("2026-12-14T00:00:00Z"),
};

const ITEM = {
  id: "wi-1",
  employeeId: EMP,
  cloneId: null,
  businessObjectId: OBJ_ID,
  parentWorkItemId: null,
  employeeVersionId: null,
  policyVersion: null,
  source: "human",
  state: "created",
  acceptanceCriteria: {},
  priority: 0,
  dedupeKey: null,
  dueAt: null,
  slaAt: null,
  createdAt: new Date("2026-12-14T00:00:00Z"),
  updatedAt: new Date("2026-12-14T00:00:00Z"),
};

function makeService(
  items: any[] = [],
  objects: any[] = [{ ...OBJECT }],
  enrich: {
    employees?: any[];
    cloneOwners?: { cloneId: string; username: string }[];
  } = {},
) {
  const itemRepo = makeFakeRepo(items, {
    unique: (row, all) =>
      row.dedupeKey &&
      all.some(
        (r) =>
          r.id !== row.id &&
          r.employeeId === row.employeeId &&
          r.dedupeKey === row.dedupeKey,
      )
        ? "uq_work_item_employee_dedupe"
        : null,
  });
  const objectRepo = makeFakeRepo(objects, {
    unique: (row, all) =>
      all.some(
        (r) =>
          r.id !== row.id &&
          r.objectType === row.objectType &&
          r.externalRef === row.externalRef,
      )
        ? "uq_business_object_type_ref"
        : null,
  });
  const employeeRepo = {
    findOne: jest.fn(async ({ where }: any) =>
      where.id === EMP ? { id: EMP } : null,
    ),
    find: jest.fn(async ({ where }: any) => {
      const ids: string[] = where?.id?.value ?? [];
      return (enrich.employees ?? [{ id: EMP, name: EMP_NAME }]).filter(
        (employee) => ids.includes(employee.id),
      );
    }),
  };
  // BusinessObject 走 dataSource.getRepository；clone→owner 走一条 JOIN 查询。
  (objectRepo as any).find = jest.fn(async ({ where }: any) => {
    const ids: string[] = where?.id?.value ?? [];
    return objects.filter((object) => ids.includes(object.id));
  });
  const dataSource = {
    getRepository: jest.fn(() => objectRepo),
    query: jest.fn(async (_sql: string, params: any[]) => {
      const ids: string[] = params?.[0] ?? [];
      return (enrich.cloneOwners ?? []).filter((owner) =>
        ids.includes(owner.cloneId),
      );
    }),
  };
  const businessObjects = new BusinessObjectService(objectRepo as never);
  const service = new WorkItemService(
    itemRepo as never,
    employeeRepo as never,
    businessObjects,
    dataSource as never,
    { emit: jest.fn() } as never,
  );
  return { service, itemRepo, objectRepo, employeeRepo, dataSource };
}

async function expectAppError(
  promise: Promise<unknown>,
  code: string,
  params?: Record<string, unknown>,
) {
  try {
    await promise;
    throw new Error(`expected ${code}, but resolved`);
  } catch (err: any) {
    expect(err?.errorCode).toBe(code);
    if (params) expect(err?.params).toMatchObject(params);
    return err;
  }
}

describe("WorkItemService", () => {
  describe("创建 / 幂等", () => {
    it("businessObjectId 直连：默认 created / human / priority=0，deduped=false", async () => {
      const { service, itemRepo } = makeService();
      const result = await service.create({
        employeeId: EMP,
        businessObjectId: OBJ_ID,
        acceptanceCriteria: { done: "客户确认" },
      });
      expect(result.deduped).toBe(false);
      expect(result.row).toMatchObject({
        employeeId: EMP,
        businessObjectId: OBJ_ID,
        state: "created",
        source: "human",
        priority: 0,
        dedupeKey: null,
      });
      expect(itemRepo.rows).toHaveLength(1);
    });

    it("dedupeKey 命中：返回既有行（deduped=true），不查员工、不新建对象", async () => {
      const existing = {
        ...ITEM,
        id: "wi-existing",
        dedupeKey: "order:42",
        state: "running",
      };
      const { service, itemRepo, employeeRepo, objectRepo } = makeService([
        existing,
      ]);
      const result = await service.create({
        employeeId: EMP,
        objectType: "customer",
        externalRef: "NEW-REF",
        dedupeKey: " order:42 ",
      });
      expect(result.deduped).toBe(true);
      expect(result.row.id).toBe("wi-existing");
      expect(result.row.state).toBe("running");
      expect(employeeRepo.findOne).not.toHaveBeenCalled();
      expect(objectRepo.save).not.toHaveBeenCalled();
      expect(itemRepo.save).not.toHaveBeenCalled();
    });

    it("并发窗口：预检查漏过 + 23505 → 回读胜者，deduped=true", async () => {
      const existing = {
        ...ITEM,
        id: "wi-winner",
        dedupeKey: "order:42",
      };
      const { service, itemRepo } = makeService([existing]);
      itemRepo.findOne.mockResolvedValueOnce(null);
      const result = await service.create({
        employeeId: EMP,
        businessObjectId: OBJ_ID,
        dedupeKey: "order:42",
      });
      expect(result.deduped).toBe(true);
      expect(result.row.id).toBe("wi-winner");
    });

    it("businessObjectId 与 objectType/externalRef 都缺 → 400，零写入", async () => {
      const { service, itemRepo } = makeService();
      await expectAppError(
        service.create({ employeeId: EMP }),
        "VALIDATION_FAILED",
      );
      expect(itemRepo.save).not.toHaveBeenCalled();
    });

    it("员工不存在 → 404 EMPLOYEE_NOT_FOUND", async () => {
      const { service } = makeService();
      await expectAppError(
        service.create({
          employeeId: OTHER_EMP,
          businessObjectId: OBJ_ID,
        }),
        "EMPLOYEE_NOT_FOUND",
      );
    });

    it("businessObjectId 不存在 → 404 BUSINESS_OBJECT_NOT_FOUND", async () => {
      const { service } = makeService();
      await expectAppError(
        service.create({
          employeeId: EMP,
          businessObjectId: "33333333-3333-4333-8333-333333333333",
        }),
        "BUSINESS_OBJECT_NOT_FOUND",
      );
    });

    it("objectType/externalRef 缺省对象时自动建对象（name=externalRef）", async () => {
      const { service, objectRepo } = makeService([], []);
      const result = await service.create({
        employeeId: EMP,
        objectType: "internal",
        externalRef: `employee:${EMP}`,
        source: "trigger",
        priority: 5,
        dueAt: FUTURE,
      });
      expect(result.row.businessObjectId).toBeTruthy();
      expect(objectRepo.rows[0]).toMatchObject({
        objectType: "internal",
        externalRef: `employee:${EMP}`,
        name: `employee:${EMP}`,
      });
      expect(result.row).toMatchObject({ source: "trigger", priority: 5 });
    });
  });

  describe("状态机 / SLA", () => {
    it("to === from 幂等返回当前行，不发 UPDATE", async () => {
      const row = { ...ITEM, state: "running" };
      const { service, itemRepo } = makeService([row]);
      const dto = await service.transition("wi-1", { to: "running" });
      expect(dto.state).toBe("running");
      expect(itemRepo.createQueryBuilder).not.toHaveBeenCalled();
    });

    it("非法迁移 → 409 WORK_ITEM_STATE_INVALID（不落库）", async () => {
      const row = { ...ITEM, state: "created" };
      const { service, itemRepo } = makeService([row]);
      await expectAppError(
        service.transition("wi-1", { to: "running" }),
        "WORK_ITEM_STATE_INVALID",
        { from: "created", to: "running" },
      );
      expect(itemRepo.rows[0].state).toBe("created");
      expect(itemRepo.createQueryBuilder).not.toHaveBeenCalled();
    });

    it("blocked 缺 slaAt → 400 WORK_ITEM_SLA_REQUIRED 且不落库", async () => {
      const row = { ...ITEM, state: "running" };
      const { service, itemRepo } = makeService([row]);
      await expectAppError(
        service.transition("wi-1", { to: "blocked" }),
        "WORK_ITEM_SLA_REQUIRED",
        { workItemId: "wi-1", to: "blocked" },
      );
      expect(itemRepo.rows[0].state).toBe("running");
      expect(itemRepo.createQueryBuilder).not.toHaveBeenCalled();
    });

    it("blocked + 未来 slaAt：迁移成功，slaExpired=false", async () => {
      const row = { ...ITEM, state: "running" };
      const { service, itemRepo } = makeService([row]);
      const dto = await service.transition("wi-1", {
        to: "blocked",
        slaAt: FUTURE,
      });
      expect(dto.state).toBe("blocked");
      expect(dto.slaAt?.toISOString()).toBe(FUTURE);
      expect(dto.slaExpired).toBe(false);
      expect(itemRepo.rows[0].state).toBe("blocked");
    });

    it("blocked + 过期 slaAt：允许入库，响应 slaExpired=true", async () => {
      const row = { ...ITEM, state: "running" };
      const { service } = makeService([row]);
      const dto = await service.transition("wi-1", {
        to: "blocked",
        slaAt: PAST,
      });
      expect(dto.state).toBe("blocked");
      expect(dto.slaExpired).toBe(true);
    });

    it("并发迁移：0 行且对手已到同一目标 → 幂等返回；否则 409", async () => {
      const row = { ...ITEM, state: "created" };
      const { service, itemRepo } = makeService([row]);
      const qb: any = {
        update: () => qb,
        set: () => qb,
        where: () => qb,
        execute: async () => {
          itemRepo.rows[0].state = "assigned";
          return { affected: 0 };
        },
      };
      itemRepo.createQueryBuilder.mockReturnValueOnce(qb);
      await expectAppError(
        service.transition("wi-1", { to: "cancelled" }),
        "WORK_ITEM_STATE_INVALID",
        { from: "assigned", to: "cancelled" },
      );

      const row2 = { ...ITEM, id: "wi-2", state: "created" };
      const second = makeService([row2]);
      const qb2: any = {
        update: () => qb2,
        set: () => qb2,
        where: () => qb2,
        execute: async () => {
          second.itemRepo.rows[0].state = "cancelled";
          return { affected: 0 };
        },
      };
      second.itemRepo.createQueryBuilder.mockReturnValueOnce(qb2);
      const dto = await second.service.transition("wi-2", { to: "cancelled" });
      expect(dto.state).toBe("cancelled");
    });

    it("工作项不存在 → 404", async () => {
      const { service } = makeService();
      await expectAppError(
        service.transition("missing", { to: "assigned" }),
        "WORK_ITEM_NOT_FOUND",
      );
    });
  });

  describe("读面", () => {
    it("列表按 updatedAt DESC，支持 employeeId/state 过滤", async () => {
      const { service } = makeService([
        { ...ITEM, id: "a", updatedAt: new Date("2026-12-14T00:00:00Z") },
        {
          ...ITEM,
          id: "b",
          state: "running",
          updatedAt: new Date("2026-12-14T02:00:00Z"),
        },
      ]);
      const all = await service.list({ page: 1, pageSize: 20 });
      expect(all.total).toBe(2);
      expect(all.data.map((r) => r.id)).toEqual(["b", "a"]);
      const running = await service.list({
        employeeId: EMP,
        state: "running",
        page: 1,
        pageSize: 20,
      });
      expect(running.data.map((r) => r.id)).toEqual(["b"]);
    });

    it("详情不存在 → 404", async () => {
      const { service } = makeService();
      await expectAppError(service.get("missing"), "WORK_ITEM_NOT_FOUND");
    });
  });

  describe("读模型三字段（P1.5）", () => {
    const OBJ2 = "22222222-2222-4222-8222-222222222223";
    const CLONE_A = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const CLONE_B = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const OBJECTS = [
      { ...OBJECT },
      { ...OBJECT, id: OBJ2, name: "读模型对象" },
    ];
    const ENRICH = {
      employees: [{ id: EMP, name: EMP_NAME }],
      cloneOwners: [
        { cloneId: CLONE_A, username: "alice" },
        { cloneId: CLONE_B, username: "bob" },
      ],
    };

    it("list / get / create 回填三字段，clone 经 owner_user_id 取 username", async () => {
      const { service } = makeService(
        [
          { ...ITEM, id: "wi-a", cloneId: CLONE_A },
          { ...ITEM, id: "wi-b", cloneId: CLONE_B, businessObjectId: OBJ2 },
        ],
        OBJECTS,
        ENRICH,
      );
      const list = await service.list({ page: 1, pageSize: 20 });
      expect(
        list.data.map((row) => [
          row.businessObjectName,
          row.employeeName,
          row.cloneOwnerName,
        ]),
      ).toEqual([
        ["读模型对象", EMP_NAME, "bob"],
        ["张三", EMP_NAME, "alice"],
      ]);
      expect(await service.get("wi-b")).toMatchObject({
        businessObjectName: "读模型对象",
        employeeName: EMP_NAME,
        cloneOwnerName: "bob",
      });
      const created = await service.create({
        employeeId: EMP,
        businessObjectId: OBJ_ID,
        cloneId: CLONE_A,
        dedupeKey: "p15:create",
      });
      expect(created.row).toMatchObject({
        businessObjectName: "张三",
        employeeName: EMP_NAME,
        cloneOwnerName: "alice",
      });
    });

    it("关联行缺失 / cloneId=null → 字段 null，不抛错", async () => {
      const { service } = makeService(
        [
          {
            ...ITEM,
            id: "wi-missing",
            employeeId: OTHER_EMP,
            businessObjectId: "33333333-3333-4333-8333-333333333333",
            cloneId: CLONE_A,
          },
          { ...ITEM, id: "wi-no-clone", cloneId: null },
        ],
        OBJECTS,
        { employees: [{ id: EMP, name: EMP_NAME }], cloneOwners: [] },
      );
      const missing = await service.get("wi-missing");
      expect(missing).toMatchObject({
        businessObjectName: null,
        employeeName: null,
        cloneOwnerName: null,
      });
      const noClone = await service.get("wi-no-clone");
      expect(noClone.cloneOwnerName).toBeNull();
      expect(noClone.businessObjectName).toBe("张三");
      expect(noClone.employeeName).toBe(EMP_NAME);
    });

    it("批量查询固定 3 次（object / employee / clone+user），不随行数增长", async () => {
      async function countQueries(rows: number) {
        const items = Array.from({ length: rows }, (_, index) => ({
          ...ITEM,
          id: `wi-${index}`,
          cloneId: CLONE_A,
        }));
        const { service, objectRepo, employeeRepo, dataSource } = makeService(
          items,
          OBJECTS,
          ENRICH,
        );
        await service.list({ page: 1, pageSize: 100 });
        return {
          objects: (objectRepo as any).find.mock.calls.length,
          employees: employeeRepo.find.mock.calls.length,
          cloneOwners: dataSource.query.mock.calls.length,
        };
      }
      const one = await countQueries(1);
      const many = await countQueries(12);
      expect(one).toEqual({ objects: 1, employees: 1, cloneOwners: 1 });
      expect(many).toEqual(one);
    });
  });
});

describe("WorkItemService.setBudgetReservation", () => {
  const ALLOC = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

  function withAllocation(itemRepo: any, rows: any[]) {
    itemRepo.manager.query.mockResolvedValue(rows);
  }

  it("合法 allocation：绑定成功并回读 budgetReservationId", async () => {
    const row = { ...ITEM, budgetReservationId: null };
    const { service, itemRepo } = makeService([row]);
    withAllocation(itemRepo, [{ scope: "work_item", scopeId: "wi-1" }]);
    const dto = await service.setBudgetReservation("wi-1", ALLOC);
    expect(dto.budgetReservationId).toBe(ALLOC);
    expect(itemRepo.rows[0].budgetReservationId).toBe(ALLOC);
    expect(itemRepo.manager.query).toHaveBeenCalledTimes(1);
  });

  it("allocationId=null：清空列，不查 allocation", async () => {
    const row = { ...ITEM, budgetReservationId: ALLOC };
    const { service, itemRepo } = makeService([row]);
    withAllocation(itemRepo, []);
    const dto = await service.setBudgetReservation("wi-1", null);
    expect(dto.budgetReservationId).toBeNull();
    expect(itemRepo.rows[0].budgetReservationId).toBeNull();
    expect(itemRepo.manager.query).not.toHaveBeenCalled();
  });

  it("错 scope / 错 scope_id / allocation 不存在 → 400 WORK_ITEM_BUDGET_RESERVATION_INVALID 且不改列", async () => {
    for (const rows of [
      [{ scope: "employee", scopeId: "wi-1" }],
      [{ scope: "work_item", scopeId: "another" }],
      [],
    ]) {
      const row = { ...ITEM, budgetReservationId: null };
      const { service, itemRepo } = makeService([row]);
      withAllocation(itemRepo, rows);
      await expectAppError(
        service.setBudgetReservation("wi-1", ALLOC),
        "WORK_ITEM_BUDGET_RESERVATION_INVALID",
      );
      expect(itemRepo.rows[0].budgetReservationId).toBeNull();
    }
  });

  it("工作项不存在 → 404 WORK_ITEM_NOT_FOUND", async () => {
    const { service } = makeService();
    await expectAppError(
      service.setBudgetReservation("missing", ALLOC),
      "WORK_ITEM_NOT_FOUND",
    );
  });
});
