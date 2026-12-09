import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { NotFoundException } from "@nestjs/common";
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
  return { repo, rows, versions, versionRepo, triggerRepo };
};

describe("EmployeeService", () => {
  let service: EmployeeService;
  let repo: ReturnType<typeof makeRepos>["repo"];
  let rows: any[];
  let versions: any[];
  let versionRepo: ReturnType<typeof makeRepos>["versionRepo"];
  let triggerRepo: ReturnType<typeof makeRepos>["triggerRepo"];
  let audit: { log: jest.Mock };

  beforeEach(async () => {
    const repos = makeRepos();
    repo = repos.repo;
    rows = repos.rows;
    versions = repos.versions;
    versionRepo = repos.versionRepo;
    triggerRepo = repos.triggerRepo;
    audit = { log: jest.fn() };

    const module = await Test.createTestingModule({
      providers: [
        EmployeeService,
        { provide: getRepositoryToken(Employee), useValue: repo },
        { provide: getRepositoryToken(EmployeeVersion), useValue: versionRepo },
        { provide: getRepositoryToken(EmployeeTrigger), useValue: triggerRepo },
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
});
