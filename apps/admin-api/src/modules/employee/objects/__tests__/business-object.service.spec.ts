import { BusinessObjectService } from "../business-object.service";
import { makeFakeRepo } from "./fake-repository";

const OBJ = {
  id: "obj-1",
  objectType: "customer",
  externalRef: "C-001",
  name: "张三",
  ownerUserId: 7,
  aclScope: { users: [7] },
  version: 1,
  createdAt: new Date("2026-12-14T00:00:00Z"),
  updatedAt: new Date("2026-12-14T00:00:00Z"),
};

function makeService(rows: any[] = []) {
  const repo = makeFakeRepo(rows, {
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
  return { service: new BusinessObjectService(repo as never), repo };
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

describe("BusinessObjectService", () => {
  it("创建：version=1，ACL 归一，owner 可空", async () => {
    const { service } = makeService();
    const dto = await service.create({
      objectType: "customer",
      externalRef: " C-001 ",
      name: " 张三 ",
      aclScope: { users: [7, 7], roles: ["admin"] },
    });
    expect(dto).toMatchObject({
      objectType: "customer",
      externalRef: "C-001",
      name: "张三",
      ownerUserId: null,
      aclScope: { users: [7], roles: ["admin"] },
      version: 1,
    });
  });

  it("创建：同 (objectType, externalRef) 已存在 → 409", async () => {
    const { service } = makeService([{ ...OBJ }]);
    await expectAppError(
      service.create({
        objectType: "customer",
        externalRef: "C-001",
        name: "李四",
      }),
      "BUSINESS_OBJECT_ALREADY_EXISTS",
      { objectType: "customer", externalRef: "C-001" },
    );
  });

  it("创建：并发窗口由 23505 兜底成 409（预检查漏过后）", async () => {
    const { service, repo } = makeService([{ ...OBJ }]);
    // 模拟预检查发生在对手提交之前：本次 findOne 返回 null。
    repo.findOne.mockResolvedValueOnce(null);
    await expectAppError(
      service.create({
        objectType: "customer",
        externalRef: "C-001",
        name: "李四",
      }),
      "BUSINESS_OBJECT_ALREADY_EXISTS",
    );
  });

  it("详情：不存在 → 404", async () => {
    const { service } = makeService();
    await expectAppError(service.get("missing"), "BUSINESS_OBJECT_NOT_FOUND", {
      objectId: "missing",
    });
  });

  it("更新：expectedVersion 命中 → version+1、updatedAt 前进", async () => {
    const { service, repo } = makeService([{ ...OBJ }]);
    const before = repo.rows[0].updatedAt.getTime();
    const dto = await service.update("obj-1", {
      expectedVersion: 1,
      name: "张三（已核实）",
      ownerUserId: null,
      aclScope: { roles: ["viewer"] },
    });
    expect(dto.version).toBe(2);
    expect(dto.name).toBe("张三（已核实）");
    expect(dto.ownerUserId).toBeNull();
    expect(dto.aclScope).toEqual({ roles: ["viewer"] });
    expect(repo.rows[0].updatedAt.getTime()).toBeGreaterThan(before);
  });

  it("更新：0 行 → 409 且 params.currentVersion 是服务端最新版本", async () => {
    const { service } = makeService([{ ...OBJ }]);
    await expectAppError(
      service.update("obj-1", { expectedVersion: 5, name: "覆盖" }),
      "BUSINESS_OBJECT_VERSION_CONFLICT",
      { objectId: "obj-1", currentVersion: 1 },
    );
  });

  it("更新：行不存在 → 404；expectedVersion 非法 → 400", async () => {
    const { service } = makeService();
    await expectAppError(
      service.update("missing", { expectedVersion: 1 }),
      "BUSINESS_OBJECT_NOT_FOUND",
    );
    await expectAppError(
      service.update("obj-1", { expectedVersion: 0 }),
      "VALIDATION_FAILED",
    );
  });

  it("getOrCreate：命中返回既有行；缺省创建（name=externalRef）", async () => {
    const { service } = makeService([{ ...OBJ }]);
    const hit = await service.getOrCreate("customer", "C-001");
    expect(hit.id).toBe("obj-1");

    const created = await service.getOrCreate("ticket", "T-9");
    expect(created).toMatchObject({
      objectType: "ticket",
      externalRef: "T-9",
      name: "T-9",
      version: 1,
      aclScope: {},
    });
  });

  it("列表：过滤 + updatedAt DESC 分页", async () => {
    const { service } = makeService([
      { ...OBJ, id: "a", updatedAt: new Date("2026-12-14T00:00:00Z") },
      {
        ...OBJ,
        id: "b",
        externalRef: "C-002",
        updatedAt: new Date("2026-12-14T02:00:00Z"),
      },
      {
        ...OBJ,
        id: "c",
        objectType: "order",
        externalRef: "O-1",
        updatedAt: new Date("2026-12-14T03:00:00Z"),
      },
    ]);
    const all = await service.list({ page: 1, pageSize: 2 });
    expect(all.total).toBe(3);
    expect(all.data.map((r) => r.id)).toEqual(["c", "b"]);
    const filtered = await service.list({
      objectType: "customer",
      externalRef: "C-002",
      page: 1,
      pageSize: 20,
    });
    expect(filtered.data.map((r) => r.id)).toEqual(["b"]);
  });
});
