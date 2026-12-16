import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { NotFoundException } from "@nestjs/common";
import { DataSource } from "typeorm";
import { EmployeeService } from "../employee.service";
import { Employee } from "../entities/employee.entity";
import { EmployeeVersion } from "../entities/employee-version.entity";
import { EmployeeTrigger } from "../entities/employee-trigger.entity";
import { AuditService } from "../../audit/audit.service";

/**
 * 切片 A：EmployeeService 单测（假仓储）。
 * 覆盖：创建写审计 employee.create；归档置 archived 并停用触发器（幂等）；
 * 列表批量回填当前版本轻量快照（单次 IN 查询，非 N+1）；缺失 404。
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
      const op = cond as { type: string; value: unknown };
      if (op.type === "not" && row[k] === op.value) return false;
      continue;
    }
    if (row[k] !== cond) return false;
  }
  return true;
};

const sortRows = (rows: any[], order?: Record<string, "ASC" | "DESC">) => {
  if (!order) return rows;
  const entries = Object.entries(order);
  return [...rows].sort((a, b) => {
    for (const [key, dir] of entries) {
      const av = a[key] ?? "";
      const bv = b[key] ?? "";
      if (av === bv) continue;
      const cmp = av < bv ? -1 : 1;
      return dir === "DESC" ? -cmp : cmp;
    }
    return 0;
  });
};

const makeRepos = () => {
  const rows: any[] = [];
  const versions: any[] = [];
  const repo: any = {
    create: jest.fn((d) => ({ ...d })),
    save: jest.fn(async (e) => {
      const row = { id: `emp-${rows.length + 1}`, ...e };
      rows.push(row);
      return row;
    }),
    findOne: jest.fn(
      async ({ where }: any) => rows.find((r) => r.id === where.id) ?? null,
    ),
    find: jest.fn(async ({ where, order }: any) => {
      const matched = rows.filter((r) => matchWhere(where, r));
      return sortRows(matched, order);
    }),
    count: jest.fn(
      async ({ where }: any) => rows.filter((r) => matchWhere(where, r)).length,
    ),
    findAndCount: jest.fn(async () => [rows, rows.length]),
    update: jest.fn(async (where: any, patch: any) => {
      let affected = 0;
      rows.forEach((r) => {
        if (matchWhere(where, r)) {
          Object.assign(r, patch);
          affected += 1;
        }
      });
      return { affected };
    }),
  };
  const versionRepo: any = {
    find: jest.fn(async ({ where }: any) => {
      const ids: string[] = where.id?.value ?? [];
      return versions.filter((v) => ids.includes(v.id));
    }),
  };
  const triggerRepo: any = {
    update: jest.fn(async () => ({ affected: 1 })),
  };
  const manager: any = {
    getRepository: jest.fn(() => repo),
    query: jest.fn(async () => []),
  };
  const dataSource: any = {
    transaction: jest.fn(async (cb: (m: any) => Promise<unknown>) =>
      cb(manager),
    ),
  };
  return {
    repo,
    rows,
    versions,
    versionRepo,
    triggerRepo,
    manager,
    dataSource,
  };
};

async function expectAppError(
  promise: Promise<unknown>,
  code: string,
): Promise<any> {
  try {
    await promise;
    throw new Error(`expected ${code}, but promise resolved`);
  } catch (err: any) {
    expect(err?.errorCode).toBe(code);
    return err;
  }
}

describe("EmployeeService", () => {
  let service: EmployeeService;
  let repo: ReturnType<typeof makeRepos>["repo"];
  let rows: any[];
  let versions: any[];
  let versionRepo: ReturnType<typeof makeRepos>["versionRepo"];
  let triggerRepo: ReturnType<typeof makeRepos>["triggerRepo"];
  let dataSource: ReturnType<typeof makeRepos>["dataSource"];
  let audit: { log: jest.Mock };

  beforeEach(async () => {
    const repos = makeRepos();
    repo = repos.repo;
    rows = repos.rows;
    versions = repos.versions;
    versionRepo = repos.versionRepo;
    triggerRepo = repos.triggerRepo;
    dataSource = repos.dataSource;
    audit = { log: jest.fn() };

    const module = await Test.createTestingModule({
      providers: [
        EmployeeService,
        { provide: getRepositoryToken(Employee), useValue: repo },
        { provide: getRepositoryToken(EmployeeVersion), useValue: versionRepo },
        { provide: getRepositoryToken(EmployeeTrigger), useValue: triggerRepo },
        { provide: DataSource, useValue: dataSource },
        { provide: AuditService, useValue: audit },
      ],
    }).compile();
    service = module.get(EmployeeService);
  });

  it("create：落 draft 行并写审计 employee.create（createdBy=操作人）", async () => {
    const saved = await service.create({ name: "财务小美" }, USER as any);

    expect(saved.status).toBe("draft");
    expect(saved.createdBy).toBe("admin");
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: "财务小美", status: "draft" }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee.create",
        resource: "employee",
        resourceId: saved.id,
        userId: 1,
        username: "admin",
      }),
    );
  });

  it("archive：置 archived，停用该员工启用中的触发器，并写审计 employee.archive", async () => {
    rows.push({ id: "emp-1", name: "日报员工", status: "draft" });

    const archived = await service.archive("emp-1", USER as any);

    expect(archived.status).toBe("archived");
    // ADR-026：归档是条件写（status NOT archived），重复归档幂等。
    const where = repo.update.mock.calls[0][0];
    expect(where.id).toBe("emp-1");
    expect(where.status?.type).toBe("not");
    expect(repo.update.mock.calls[0][1]).toEqual({ status: "archived" });
    // D2：enabled=true 的触发器一律置 false（不删行）
    expect(triggerRepo.update).toHaveBeenCalledWith(
      { employeeId: "emp-1", enabled: true },
      { enabled: false },
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee.archive",
        resource: "employee",
        resourceId: "emp-1",
      }),
    );
  });

  it("archive 幂等：重复归档不报错，重复下发停用条件", async () => {
    rows.push({ id: "emp-1", name: "日报员工", status: "archived" });

    await expect(service.archive("emp-1", USER as any)).resolves.toBeDefined();
    await expect(service.archive("emp-1", USER as any)).resolves.toBeDefined();
    expect(triggerRepo.update).toHaveBeenCalledTimes(2);
  });

  it("update：条件写把读取时刻的状态带进 WHERE（ADR-026）", async () => {
    rows.push({ id: "emp-1", name: "旧名", status: "published" });

    await service.update("emp-1", { name: "新名" });

    expect(repo.update).toHaveBeenCalledWith(
      { id: "emp-1", status: "published" },
      { name: "新名" },
    );
  });

  it("列表：已发布员工回填 currentVersion 轻量快照，未发布为 null；只查一次版本表（非 N+1）", async () => {
    versions.push({ id: "v1", version: 1, status: "published" });
    rows.push({
      id: "emp-1",
      name: "已发布员工",
      status: "published",
      currentVersionId: "v1",
    });
    rows.push({
      id: "emp-2",
      name: "草稿员工",
      status: "draft",
      currentVersionId: null,
    });

    const result = await service.findAll({});

    expect(result.data[0].currentVersion).toEqual({
      id: "v1",
      version: 1,
      status: "published",
    });
    expect(result.data[1].currentVersion).toBeNull();
    // N+1 防护：当页两个员工只触发一次版本表 IN 查询
    expect(versionRepo.find).toHaveBeenCalledTimes(1);
  });

  it("列表：currentVersionId 指向的版本查不到时降级为 null，不抛", async () => {
    rows.push({
      id: "emp-1",
      name: "孤儿指针员工",
      status: "published",
      currentVersionId: "missing-v",
    });

    const result = await service.findAll({});

    expect(result.data[0].currentVersion).toBeNull();
    expect(versionRepo.find).toHaveBeenCalledTimes(1);
  });

  it("findById：缺失员工抛 NotFoundException", async () => {
    await expect(service.findById("missing")).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  // ── P3-A 级别与组织规则（7 条 + 字段透传） ─────────────────────────────

  it("create：managerId / grade 透传到仓库（默认 grade=L1）", async () => {
    rows.push({
      id: "mgr-1",
      name: "主管",
      grade: "L2",
      status: "published",
      managerId: null,
    });

    const saved = await service.create({
      name: "执行小美",
      managerId: "mgr-1",
      grade: "L2",
    });

    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ managerId: "mgr-1", grade: "L2" }),
    );
    expect(saved).toMatchObject({ managerId: "mgr-1", grade: "L2" });

    await service.create({ name: "缺省级别" });
    expect(repo.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ managerId: null, grade: "L1" }),
    );
  });

  it("规则 1：managerId === id → 409 EMPLOYEE_MANAGER_SELF，零写入", async () => {
    rows.push({ id: "emp-1", name: "A", grade: "L1", status: "draft" });

    const err = await expectAppError(
      service.update("emp-1", { managerId: "emp-1" }),
      "EMPLOYEE_MANAGER_SELF",
    );
    expect(err.params).toEqual({ employeeId: "emp-1" });
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("规则 2：主管不存在 → 404 EMPLOYEE_MANAGER_NOT_FOUND（managerId 参数）", async () => {
    rows.push({ id: "emp-1", name: "A", grade: "L1", status: "draft" });

    const err = await expectAppError(
      service.update("emp-1", { managerId: "missing-mgr" }),
      "EMPLOYEE_MANAGER_NOT_FOUND",
    );
    expect(err.params).toEqual({ managerId: "missing-mgr" });
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("规则 2：主管已归档 → 409 EMPLOYEE_MANAGER_ARCHIVED", async () => {
    rows.push(
      { id: "emp-1", name: "A", grade: "L1", status: "draft" },
      {
        id: "mgr-1",
        name: "归档主管",
        grade: "L2",
        status: "archived",
        managerId: null,
      },
    );

    const err = await expectAppError(
      service.update("emp-1", { managerId: "mgr-1" }),
      "EMPLOYEE_MANAGER_ARCHIVED",
    );
    expect(err.params).toEqual({ managerId: "mgr-1" });
  });

  it("规则 3：主管不是 L2 → 409 EMPLOYEE_MANAGER_NOT_SUPERVISOR", async () => {
    rows.push(
      { id: "emp-1", name: "A", grade: "L1", status: "draft" },
      {
        id: "mgr-1",
        name: "L1 员工",
        grade: "L1",
        status: "published",
        managerId: null,
      },
    );

    const err = await expectAppError(
      service.update("emp-1", { managerId: "mgr-1" }),
      "EMPLOYEE_MANAGER_NOT_SUPERVISOR",
    );
    expect(err.params).toEqual({ managerId: "mgr-1" });
  });

  it("规则 4：A→B→A 环 → 409 EMPLOYEE_MANAGER_CYCLE", async () => {
    rows.push(
      { id: "a", name: "A", grade: "L2", status: "published", managerId: null },
      {
        id: "b",
        name: "B",
        grade: "L2",
        status: "published",
        managerId: "a",
      },
    );

    const err = await expectAppError(
      service.update("a", { managerId: "b" }),
      "EMPLOYEE_MANAGER_CYCLE",
    );
    expect(err.params).toEqual({ managerId: "b" });
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("规则 5：四级链 → 409 EMPLOYEE_ORG_DEPTH_EXCEEDED", async () => {
    rows.push(
      { id: "a", name: "A", grade: "L1", status: "draft", managerId: null },
      { id: "b", name: "B", grade: "L2", status: "published", managerId: "c" },
      { id: "c", name: "C", grade: "L2", status: "published", managerId: "d" },
      { id: "d", name: "D", grade: "L2", status: "published", managerId: null },
    );

    const err = await expectAppError(
      service.update("a", { managerId: "b" }),
      "EMPLOYEE_ORG_DEPTH_EXCEEDED",
    );
    expect(err.params).toEqual({ managerId: "b", maxDepth: 3 });
  });

  it("规则 6：L2 有下级改 L1 → 409 EMPLOYEE_GRADE_HAS_REPORTS", async () => {
    rows.push(
      { id: "b", name: "B", grade: "L2", status: "published", managerId: null },
      { id: "a", name: "A", grade: "L1", status: "draft", managerId: "b" },
    );

    const err = await expectAppError(
      service.update("b", { grade: "L1" }),
      "EMPLOYEE_GRADE_HAS_REPORTS",
    );
    expect(err.params).toEqual({ employeeId: "b" });
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("规则 7：非法级别 → 400 EMPLOYEE_GRADE_INVALID（create / update 都拦截）", async () => {
    const err = await expectAppError(
      service.create({ name: "X", grade: "L3" as any }),
      "EMPLOYEE_GRADE_INVALID",
    );
    expect(err.params).toEqual({ grade: "L3" });
    expect(repo.create).not.toHaveBeenCalled();

    rows.push({ id: "emp-1", name: "A", grade: "L1", status: "draft" });
    await expectAppError(
      service.update("emp-1", { grade: "L9" as any }),
      "EMPLOYEE_GRADE_INVALID",
    );
  });

  it("update：grade / managerId 变更透传；managerId=null 清空主管不校验", async () => {
    rows.push({
      id: "emp-1",
      name: "A",
      grade: "L2",
      status: "published",
      managerId: "old-mgr",
    });

    await service.update("emp-1", { grade: "L2", managerId: null });
    expect(repo.update).toHaveBeenCalledWith(
      { id: "emp-1", status: "published" },
      { managerId: null, grade: "L2" },
    );
  });

  it("getOrgTree：返回 nodes / roots，directReportCount 与排序正确", async () => {
    rows.push(
      {
        id: "boss",
        name: "Boss",
        title: null,
        grade: "L2",
        status: "published",
        managerId: null,
      },
      {
        id: "lead",
        name: "Lead",
        title: null,
        grade: "L2",
        status: "published",
        managerId: "boss",
      },
      {
        id: "alice",
        name: "Alice",
        title: null,
        grade: "L1",
        status: "draft",
        managerId: "lead",
      },
      {
        id: "zed",
        name: "Zed",
        title: null,
        grade: "L1",
        status: "draft",
        managerId: null,
      },
    );

    const tree = await service.getOrgTree();

    expect(tree.nodes.map((n) => n.id)).toEqual([
      "boss",
      "lead",
      "alice",
      "zed",
    ]);
    expect(tree.roots).toEqual(["boss", "zed"]);
    expect(tree.nodes[0].directReportCount).toBe(1);
    expect(tree.nodes[1].directReportCount).toBe(1);
  });

  it("listReports：返回直接下级；员工不存在 → 404", async () => {
    rows.push(
      { id: "lead", name: "Lead", grade: "L2", status: "published" },
      { id: "b", name: "B", grade: "L1", status: "draft", managerId: "lead" },
      { id: "c", name: "C", grade: "L1", status: "draft", managerId: "lead" },
    );

    const reports = await service.listReports("lead");
    expect(reports.map((r) => r.id)).toEqual(["b", "c"]);
    expect(repo.find).toHaveBeenCalledWith(
      expect.objectContaining({ where: { managerId: "lead" } }),
    );

    await expectAppError(service.listReports("missing"), "EMPLOYEE_NOT_FOUND");
  });
});
