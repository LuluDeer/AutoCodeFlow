import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { EmployeeVersionService } from "../employee-version.service";
import { Employee } from "../entities/employee.entity";
import { EmployeeVersion } from "../entities/employee-version.entity";
import { EmployeeGrant } from "../entities/employee-grant.entity";
import { AuditService } from "../../audit/audit.service";
import { EmployeeTriggerService } from "../trigger/employee-trigger.service";

/**
 * 切片 A：EmployeeVersionService 单测（假仓储）。
 * 覆盖任务书 §2.6 四条：
 *  (a) 版本号自增：连续创建两个草稿 → 2、3，列表倒序；
 *  (b) 发布唯一性：发布 v2 后 v1 变 deprecated，current_version_id 指向 v2；
 *  (c) 非 draft 版本 PATCH 返回业务错误；
 *  (d) 归档后不可再创建版本。
 */
const USER = {
  id: 1,
  username: "admin",
  email: "admin@autoflow.local",
  role: "admin",
  isActive: true,
} as const;

const matchWhere = (where: any, row: any): boolean => {
  for (const [k, cond] of Object.entries(where ?? {})) {
    if (cond && typeof cond === "object" && "type" in cond) {
      // TypeORM FindOperator：Not(...)
      const op = cond as { type: string; value: unknown };
      if (op.type === "not" && row[k] === op.value) return false;
      continue;
    }
    if (row[k] !== cond) return false;
  }
  return true;
};

const makeRepos = () => {
  const employees: any[] = [];
  const versions: any[] = [];
  const grants: any[] = [];

  const employeeRepo: any = {
    findOne: jest.fn(
      async ({ where }: any) =>
        employees.find((r) => r.id === where.id) ?? null,
    ),
    update: jest.fn(async (where: any, patch: any) => {
      let affected = 0;
      employees.forEach((r) => {
        if (matchWhere(where, r)) {
          Object.assign(r, patch);
          affected += 1;
        }
      });
      return { affected };
    }),
  };

  const versionRepo: any = {
    create: jest.fn((d) => ({ ...d })),
    save: jest.fn(async (e) => {
      const row = { id: `v-${versions.length + 1}`, ...e };
      versions.push(row);
      return row;
    }),
    findOne: jest.fn(
      async ({ where }: any) =>
        versions.find((r) => matchWhere(where, r)) ?? null,
    ),
    find: jest.fn(async ({ where, order }: any) => {
      const rows = versions.filter((r) => matchWhere(where, r));
      if (order?.version === "DESC") rows.sort((a, b) => b.version - a.version);
      return rows;
    }),
    update: jest.fn(async (where: any, patch: any) => {
      let affected = 0;
      versions.forEach((r) => {
        if (matchWhere(where, r)) {
          Object.assign(r, patch);
          affected += 1;
        }
      });
      return { affected };
    }),
    maximum: jest.fn(async (col: keyof EmployeeVersion) =>
      versions.length ? Math.max(...versions.map((r) => Number(r[col]))) : null,
    ),
  };

  const grantRepo: any = {
    find: jest.fn(async ({ where }: any) =>
      grants.filter((r) => matchWhere(where, r)),
    ),
  };

  return { employeeRepo, versionRepo, grantRepo, employees, versions, grants };
};

describe("EmployeeVersionService", () => {
  let service: EmployeeVersionService;
  let employeeRepo: ReturnType<typeof makeRepos>["employeeRepo"];
  let versionRepo: ReturnType<typeof makeRepos>["versionRepo"];
  let grantRepo: ReturnType<typeof makeRepos>["grantRepo"];
  let employees: any[];
  let versions: any[];
  let grants: any[];
  let audit: { log: jest.Mock };
  let triggerSync: { syncTriggers: jest.Mock };
  let managerQuery: jest.Mock;
  // 桩 DataSource：transaction 直接跑回调（≈ 提交），回调抛错即 reject（≈ 回滚）。
  // 这里不模拟真 PG 的 abort/回滚语义——那一层由 *.real-pg.spec.ts 的真库用例钉住。
  let dataSourceStub: { transaction: jest.Mock };

  beforeEach(async () => {
    const repos = makeRepos();
    employeeRepo = repos.employeeRepo;
    versionRepo = repos.versionRepo;
    grantRepo = repos.grantRepo;
    employees = repos.employees;
    versions = repos.versions;
    grants = repos.grants;
    audit = { log: jest.fn() };
    triggerSync = { syncTriggers: jest.fn(async () => undefined) };
    managerQuery = jest.fn(async () => undefined);

    dataSourceStub = {
      transaction: jest.fn(async (cb: (manager: any) => Promise<void>) => {
        const manager = {
          // R284-C：publishVersion 事务开头取同员工 advisory lock。
          query: managerQuery,
          getRepository: (entity: any) => {
            if (entity === EmployeeVersion) return versionRepo;
            if (entity === EmployeeGrant) return grantRepo;
            return employeeRepo;
          },
        };
        return cb(manager);
      }),
    };

    const module = await Test.createTestingModule({
      providers: [
        EmployeeVersionService,
        { provide: getRepositoryToken(Employee), useValue: employeeRepo },
        { provide: getRepositoryToken(EmployeeVersion), useValue: versionRepo },
        { provide: AuditService, useValue: audit },
        { provide: EmployeeTriggerService, useValue: triggerSync },
        { provide: DataSource, useValue: dataSourceStub },
      ],
    }).compile();
    service = module.get(EmployeeVersionService);
  });

  const seedEmployee = (over: Partial<any> = {}) => {
    employees.push({
      id: "emp-1",
      status: "draft",
      currentVersionId: null,
      ...over,
    });
  };
  const seedVersion = (over: Partial<any>) => {
    versions.push({
      employeeId: "emp-1",
      status: "draft",
      ...over,
    });
  };

  it("(a) 版本号自增：连续两个草稿 → 2、3；列表版本号倒序", async () => {
    seedEmployee();
    seedVersion({ id: "v1", version: 1 });

    const second = await service.createDraft("emp-1", {}, USER as any);
    const third = await service.createDraft("emp-1", {}, USER as any);

    expect(second.version).toBe(2);
    expect(third.version).toBe(3);

    const list = await service.listVersions("emp-1");
    expect(list.map((v) => v.version)).toEqual([3, 2, 1]);
    expect(versionRepo.find).toHaveBeenCalledWith({
      where: { employeeId: "emp-1" },
      order: { version: "DESC" },
    });
  });

  it("(b) 发布唯一性：发布 v2 后 v1 置 deprecated，current_version_id 指向 v2，员工 published", async () => {
    seedEmployee();
    seedVersion({ id: "v1", version: 1, status: "published" });
    seedVersion({ id: "v2", version: 2 });

    const published = await service.publish("emp-1", "v2", USER as any);

    expect(published.status).toBe("published");
    const v1 = versions.find((v) => v.id === "v1")!;
    const v2 = versions.find((v) => v.id === "v2")!;
    expect(v1.status).toBe("deprecated");
    expect(v2.status).toBe("published");

    const employee = employees[0];
    expect(employee.currentVersionId).toBe("v2");
    expect(employee.status).toBe("published");

    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee.version.publish",
        resource: "employee",
        resourceId: "v2",
      }),
    );
    // P2.3：①②③ + 触发器重建包在一次显式事务内。
    expect(dataSourceStub.transaction).toHaveBeenCalledTimes(1);
    // SLICE-B HOOK：触发器同步是必填依赖，发布路径**必然**调用一次
    // （停用旧触发器 → 按新版本插入）；漏接线会在装配期报错，这里守耦合。
    // 事务内调用：第三个参数是传入的 EntityManager（参与同一事务）。
    expect(triggerSync.syncTriggers).toHaveBeenCalledTimes(1);
    expect(triggerSync.syncTriggers).toHaveBeenCalledWith(
      employee,
      published,
      expect.anything(),
    );
  });

  it("(b2) 未发布（createDraft）不调用触发器同步", async () => {
    seedEmployee();
    seedVersion({ id: "v1", version: 1 });

    await service.createDraft("emp-1", {}, USER as any);

    expect(triggerSync.syncTriggers).not.toHaveBeenCalled();
  });

  it("(b4) 发布守卫：active grant 子集未被新版本覆盖 → EMPLOYEE_GRANT_PUBLISH_BLOCKED，且不写状态", async () => {
    seedEmployee({ status: "published", currentVersionId: "v1" });
    seedVersion({
      id: "v1",
      version: 1,
      status: "published",
      capabilitySet: ["notify.send", "file.read"],
    });
    seedVersion({
      id: "v2",
      version: 2,
      status: "draft",
      capabilitySet: ["notify.send"],
    });
    grants.push({
      id: "g-1",
      employeeId: "emp-1",
      status: "active",
      capabilitySubset: ["file.read"],
    });

    await expect(
      service.publish("emp-1", "v2", USER as any),
    ).rejects.toMatchObject({
      errorCode: "EMPLOYEE_GRANT_PUBLISH_BLOCKED",
      message: expect.stringContaining("g-1"),
    });

    // 事务内、写状态前被拒：版本仍 draft、员工指针未变、不触发同步、不写审计。
    expect(versions.find((v) => v.id === "v2")!.status).toBe("draft");
    expect(employees[0].currentVersionId).toBe("v1");
    expect(triggerSync.syncTriggers).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("(b5) 发布守卫：空子集与 revoked grant 不阻塞（空子集 = 不额外收窄）", async () => {
    seedEmployee({ status: "published", currentVersionId: "v1" });
    seedVersion({
      id: "v1",
      version: 1,
      status: "published",
      capabilitySet: ["notify.send", "file.read"],
    });
    seedVersion({
      id: "v2",
      version: 2,
      status: "draft",
      capabilitySet: ["notify.send"],
    });
    grants.push({
      id: "g-empty",
      employeeId: "emp-1",
      status: "active",
      capabilitySubset: [],
    });
    grants.push({
      id: "g-revoked",
      employeeId: "emp-1",
      status: "revoked",
      capabilitySubset: ["file.read"],
    });

    const published = await service.publish("emp-1", "v2", USER as any);
    expect(published.status).toBe("published");
    expect(employees[0].currentVersionId).toBe("v2");
  });

  it("(b6) 发布守卫：新版本覆盖全部 active grant 子集 → 发布通过", async () => {
    seedEmployee({ status: "published", currentVersionId: "v1" });
    seedVersion({
      id: "v1",
      version: 1,
      status: "published",
      capabilitySet: ["notify.send", "file.read"],
    });
    seedVersion({
      id: "v2",
      version: 2,
      status: "draft",
      capabilitySet: ["notify.send", "file.read", "crm.query"],
    });
    grants.push({
      id: "g-1",
      employeeId: "emp-1",
      status: "active",
      capabilitySubset: ["notify.send", "file.read"],
    });

    const published = await service.publish("emp-1", "v2", USER as any);
    expect(published.status).toBe("published");
    expect(triggerSync.syncTriggers).toHaveBeenCalledTimes(1);
  });

  it("(b8) 发布事务开头先取同员工 advisory lock，再读 active grant（R284-C）", async () => {
    seedEmployee();
    seedVersion({ id: "v1", version: 1 });

    await service.publish("emp-1", "v1", USER as any);

    expect(dataSourceStub.transaction).toHaveBeenCalledTimes(1);
    expect(managerQuery).toHaveBeenCalledWith(
      "SELECT pg_advisory_xact_lock(hashtext($1)::bigint)",
      ["emp-1"],
    );
    // 锁必须早于 active grant 查询（否则读到旧快照后 grant 才提交，窗口仍存在）。
    expect(managerQuery.mock.invocationCallOrder[0]).toBeLessThan(
      grantRepo.find.mock.invocationCallOrder[0],
    );
  });

  it("(b7) 并发状态变化：条件写命中 0 行 → EMPLOYEE_VERSION_NOT_DRAFT", async () => {
    seedEmployee();
    seedVersion({ id: "v1", version: 1 });
    versionRepo.update.mockImplementationOnce(async () => ({ affected: 0 }));

    await expect(
      service.updateDraft("emp-1", "v1", { changelog: "x" }),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_VERSION_NOT_DRAFT" });
  });

  it("(b3) 事务内触发器同步抛错：错误上抛，审计不落库（真实回滚见 real-pg 用例）", async () => {
    seedEmployee();
    seedVersion({ id: "v1", version: 1, status: "published" });
    seedVersion({ id: "v2", version: 2 });
    triggerSync.syncTriggers.mockRejectedValueOnce(new Error("trigger boom"));

    await expect(service.publish("emp-1", "v2", USER as any)).rejects.toThrow(
      "trigger boom",
    );

    // 审计在事务提交之后：事务失败未提交 ⇒ 不进入 writeAudit。
    expect(audit.log).not.toHaveBeenCalled();
    expect(dataSourceStub.transaction).toHaveBeenCalledTimes(1);
  });

  it("(c) 非 draft 版本 PATCH 返回业务错误", async () => {
    seedEmployee();
    seedVersion({ id: "v1", version: 1, status: "published" });

    await expect(
      service.updateDraft("emp-1", "v1", { changelog: "x" }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("(d) 归档员工不可再创建版本", async () => {
    seedEmployee({ status: "archived" });

    await expect(
      service.createDraft("emp-1", {}, USER as any),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("(d2) 归档员工的草稿版本不可发布", async () => {
    seedEmployee({ status: "archived" });
    seedVersion({ id: "v1", version: 1 });

    await expect(
      service.publish("emp-1", "v1", USER as any),
    ).rejects.toBeInstanceOf(BadRequestException);
    // 守卫在事务/触发器同步之前：既不进事务，也不重建触发器、不写审计。
    expect(dataSourceStub.transaction).not.toHaveBeenCalled();
    expect(triggerSync.syncTriggers).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("版本不存在抛 NotFoundException", async () => {
    seedEmployee();
    await expect(service.findVersion("emp-1", "nope")).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
