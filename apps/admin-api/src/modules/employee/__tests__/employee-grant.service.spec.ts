import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { DataSource, QueryFailedError } from "typeorm";

import { EmployeeGrantService } from "../employee-grant.service";
import { EmployeeGrant } from "../entities/employee-grant.entity";
import { Employee } from "../entities/employee.entity";
import { AuditService } from "../../audit/audit.service";

/**
 * 切片 2（R283-A）：EmployeeGrantService 单测（假仓储）。
 *
 * 覆盖：
 *  (a) 创建成功落 active 行 + 审计 `employee.grant.create`；
 *  (b) SQLSTATE `ACF42`（DB 收窄触发器）→ `EMPLOYEE_GRANT_INVALID` 400，reason 透传；
 *  (c) `23505`（部分唯一索引）→ `EMPLOYEE_GRANT_ALREADY_ACTIVE` 409；
 *  (d) 撤销是条件写（status='active'）→ revoked + revokedAt，审计 `employee.grant.revoke`；
 *  (e) 撤销非 active → `EMPLOYEE_GRANT_NOT_ACTIVE` 409；不存在 → `EMPLOYEE_GRANT_NOT_FOUND` 404；
 *  (f) 员工不存在 → `EMPLOYEE_NOT_FOUND` 404。
 *  (g) R284-C：create 在 dataSource.transaction 内先校验员工、再加同员工
 *      advisory lock（hashtext(employeeId)::bigint）、后 insert/读回；审计在事务外。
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
    if (row[k] !== cond) return false;
  }
  return true;
};

const makeRepos = () => {
  const employees: any[] = [];
  const grants: any[] = [];
  const users: any[] = [];

  const grantRepo: any = {
    insert: jest.fn(async (row: any) => {
      const now = new Date();
      grants.push({
        grantedAt: now,
        createdAt: now,
        updatedAt: now,
        ...row,
      });
      return { identifiers: [{ id: row.id }] };
    }),
    findOne: jest.fn(
      async ({ where }: any) =>
        grants.find((r) => matchWhere(where, r)) ?? null,
    ),
    find: jest.fn(async ({ where }: any) =>
      grants.filter((r) => matchWhere(where, r)),
    ),
    update: jest.fn(async (where: any, patch: any) => {
      let affected = 0;
      grants.forEach((r) => {
        if (matchWhere(where, r)) {
          Object.assign(r, patch);
          affected += 1;
        }
      });
      return { affected };
    }),
  };
  const employeeRepo: any = {
    findOne: jest.fn(
      async ({ where }: any) =>
        employees.find((r) => r.id === where.id) ?? null,
    ),
  };
  const userRepo: any = {
    find: jest.fn(async ({ where }: any) =>
      users.filter((u) => (where.id as any).value.includes(u.id)),
    ),
  };
  return { grantRepo, employeeRepo, userRepo, grants, employees, users };
};

describe("EmployeeGrantService", () => {
  let service: EmployeeGrantService;
  let repos: ReturnType<typeof makeRepos>;
  let audit: { log: jest.Mock };
  let dataSourceStub: {
    transaction: jest.Mock;
    query: jest.Mock;
    getRepository: jest.Mock;
  };
  let managerQuery: jest.Mock;

  beforeEach(async () => {
    repos = makeRepos();
    audit = { log: jest.fn(async () => undefined) };
    repos.employees.push({ id: "emp-1", status: "published" });

    // 桩 DataSource：transaction 直接跑回调（≈ 提交），回调抛错即 reject（≈ 回滚）。
    // manager.getRepository 映射到同一批假仓储；manager.query 记录 advisory lock 调用，
    // 懒失效 UPDATE 默认返回空集（无过期行）。
    managerQuery = jest.fn(async (sql: string) => {
      if (typeof sql === "string" && sql.includes('UPDATE "employee_grant"')) {
        return [[], 0];
      }
      return undefined;
    });
    dataSourceStub = {
      transaction: jest.fn(async (cb: (manager: any) => Promise<unknown>) => {
        const manager = {
          query: managerQuery,
          getRepository: (entity: any) =>
            entity === EmployeeGrant ? repos.grantRepo : repos.employeeRepo,
        };
        return cb(manager);
      }),
      query: jest.fn(async () => [[], 0]),
      getRepository: jest.fn((entity: any) =>
        entity.name === "User" ? repos.userRepo : repos.grantRepo,
      ),
    };

    const module = await Test.createTestingModule({
      providers: [
        EmployeeGrantService,
        {
          provide: getRepositoryToken(EmployeeGrant),
          useValue: repos.grantRepo,
        },
        { provide: getRepositoryToken(Employee), useValue: repos.employeeRepo },
        { provide: DataSource, useValue: dataSourceStub },
        { provide: AuditService, useValue: audit },
      ],
    }).compile();
    service = module.get(EmployeeGrantService);
  });

  it("(a) 创建成功：落 active 行，grantedBy=操作人，审计 employee.grant.create", async () => {
    const saved = await service.create(
      "emp-1",
      {
        userId: 2,
        capabilitySubset: ["notify.send"],
        scopeJson: { projects: ["42"] },
      },
      USER as any,
    );

    expect(repos.grantRepo.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        employeeId: "emp-1",
        userId: 2,
        capabilitySubset: ["notify.send"],
        scopeJson: { projects: ["42"] },
        status: "active",
        grantedBy: "admin",
      }),
    );
    expect(saved.status).toBe("active");
    expect(saved.id).toBeTruthy();
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee.grant.create",
        resource: "employee",
        resourceId: saved.id,
        userId: 1,
        username: "admin",
        detail: expect.objectContaining({ employeeId: "emp-1", userId: 2 }),
      }),
    );
  });

  it("(a2) system 主体创建：user_id NULL、principal_ref 落库，审计带主体", async () => {
    const saved = await service.create(
      "emp-1",
      {
        principalKind: "system",
        principalRef: "system:schedule",
        capabilitySubset: [],
      },
      USER as any,
    );

    expect(repos.grantRepo.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        employeeId: "emp-1",
        principalKind: "system",
        principalRef: "system:schedule",
        userId: null,
        status: "active",
      }),
    );
    expect(saved).toMatchObject({
      principalKind: "system",
      principalRef: "system:schedule",
      userId: null,
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: expect.objectContaining({
          principalKind: "system",
          principalRef: "system:schedule",
        }),
      }),
    );
  });

  it("(a3) 主体字段错配 → EMPLOYEE_GRANT_INVALID 400", async () => {
    await expect(
      service.create("emp-1", {
        principalKind: "system",
        userId: 2,
      } as any),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_GRANT_INVALID" });
    await expect(
      service.create("emp-1", {
        principalRef: "system:schedule",
      } as any),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_GRANT_INVALID" });
    await expect(
      service.create("emp-1", { principalKind: "user" } as any),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_GRANT_INVALID" });
  });

  it("(b) ACF42（DB 收窄触发器）→ EMPLOYEE_GRANT_INVALID 400，reason 透传", async () => {
    repos.grantRepo.insert.mockRejectedValueOnce(
      new QueryFailedError("INSERT", [], {
        code: "ACF42",
        message:
          'employee_grant: capability "admin.delete" is outside employee current published capability set',
      } as any),
    );

    await expect(
      service.create("emp-1", {
        userId: 2,
        capabilitySubset: ["admin.delete"],
      }),
    ).rejects.toMatchObject({
      errorCode: "EMPLOYEE_GRANT_INVALID",
      params: {
        reason: expect.stringContaining(
          "outside employee current published capability set",
        ),
      },
    });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("(c) 23505（部分唯一索引）→ EMPLOYEE_GRANT_ALREADY_ACTIVE 409", async () => {
    repos.grantRepo.insert.mockRejectedValueOnce(
      new QueryFailedError("INSERT", [], {
        code: "23505",
        message:
          'duplicate key value violates unique constraint "uq_employee_grant_active"',
      } as any),
    );

    await expect(service.create("emp-1", { userId: 2 })).rejects.toMatchObject({
      errorCode: "EMPLOYEE_GRANT_ALREADY_ACTIVE",
      params: { employeeId: "emp-1", userId: 2 },
    });
  });

  it("(d) 撤销：条件写 status='active' → revoked + revokedAt，审计 employee.grant.revoke", async () => {
    repos.grants.push({
      id: "g-1",
      employeeId: "emp-1",
      userId: 2,
      capabilitySubset: [],
      status: "active",
      revokedAt: null,
      grantedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const revoked = await service.revoke("emp-1", "g-1", USER as any);

    expect(repos.grantRepo.update).toHaveBeenCalledWith(
      { id: "g-1", employeeId: "emp-1", status: "active" },
      { status: "revoked", revokedAt: expect.any(Date) },
    );
    expect(revoked.status).toBe("revoked");
    expect(revoked.revokedAt).toBeInstanceOf(Date);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee.grant.revoke",
        resource: "employee",
        resourceId: "g-1",
      }),
    );
  });

  it("(e) 撤销非 active → EMPLOYEE_GRANT_NOT_ACTIVE 409", async () => {
    repos.grants.push({
      id: "g-1",
      employeeId: "emp-1",
      userId: 2,
      status: "revoked",
      revokedAt: new Date(),
    });

    await expect(service.revoke("emp-1", "g-1")).rejects.toMatchObject({
      errorCode: "EMPLOYEE_GRANT_NOT_ACTIVE",
      params: { grantId: "g-1" },
    });
  });

  it("(e2) 撤销不存在 → EMPLOYEE_GRANT_NOT_FOUND 404", async () => {
    await expect(service.revoke("emp-1", "missing")).rejects.toMatchObject({
      errorCode: "EMPLOYEE_GRANT_NOT_FOUND",
      params: { grantId: "missing" },
    });
  });

  it("(f) 员工不存在 → EMPLOYEE_NOT_FOUND 404（list/create 同口径）", async () => {
    await expect(service.list("missing")).rejects.toMatchObject({
      errorCode: "EMPLOYEE_NOT_FOUND",
    });
    await expect(
      service.create("missing", { userId: 2 }),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_NOT_FOUND" });
    // 员工校验失败时不应拿锁（顺序：校验 → 加锁）。
    expect(managerQuery).not.toHaveBeenCalled();
  });

  it("(g) create 包在 dataSource.transaction：先校验员工、再拿同员工 advisory lock、后 insert；审计在事务外", async () => {
    const saved = await service.create(
      "emp-1",
      { userId: 2, capabilitySubset: ["notify.send"] },
      USER as any,
    );

    expect(dataSourceStub.transaction).toHaveBeenCalledTimes(1);
    // 锁 key = hashtext(employeeId)::bigint，与 EmployeeVersionService 同一 SQL。
    expect(managerQuery).toHaveBeenCalledWith(
      "SELECT pg_advisory_xact_lock(hashtext($1)::bigint)",
      ["emp-1"],
    );
    // 加锁必须早于 insert（否则「先插后锁」不能闭合并发窗口）。
    expect(managerQuery.mock.invocationCallOrder[0]).toBeLessThan(
      repos.grantRepo.insert.mock.invocationCallOrder[0],
    );
    // 审计在事务结束之后（事务调用先于审计写入）。
    expect(dataSourceStub.transaction.mock.invocationCallOrder[0]).toBeLessThan(
      audit.log.mock.invocationCallOrder[0],
    );
    expect(saved.id).toBeTruthy();
  });

  it("list：按员工返回授权行（查询带 employeeId 谓词）", async () => {
    repos.grants.push(
      { id: "g-1", employeeId: "emp-1", status: "active" },
      { id: "g-2", employeeId: "emp-2", status: "active" },
    );

    const rows = await service.list("emp-1");

    expect(rows.map((r) => r.id)).toEqual(["g-1"]);
    expect(repos.grantRepo.find).toHaveBeenCalledWith({
      where: { employeeId: "emp-1" },
      order: { grantedAt: "DESC" },
    });
  });

  // ── 工位 v1（§2.2A/§2.2B-4）：findActiveForUser 只读闸门 ──────────────────

  it("findActiveForUser：active 且未过期的 user 授权返回行", async () => {
    repos.grants.push({
      id: "g-1",
      employeeId: "emp-1",
      userId: 2,
      principalKind: "user",
      capabilitySubset: [],
      expiryAt: new Date(Date.now() + 3600_000),
      status: "active",
    });

    const grant = await service.findActiveForUser("emp-1", 2);
    expect(grant?.id).toBe("g-1");
  });

  it("findActiveForUser：过期 / revoked / 他人授权 / 无行 → null（不抛错）", async () => {
    const past = new Date(Date.now() - 3600_000);
    repos.grants.push(
      {
        id: "g-exp",
        employeeId: "emp-1",
        userId: 2,
        principalKind: "user",
        capabilitySubset: [],
        expiryAt: past,
        status: "active",
      },
      {
        id: "g-rev",
        employeeId: "emp-1",
        userId: 2,
        principalKind: "user",
        capabilitySubset: [],
        expiryAt: null,
        status: "revoked",
      },
      {
        id: "g-other",
        employeeId: "emp-1",
        userId: 3,
        principalKind: "user",
        capabilitySubset: [],
        expiryAt: null,
        status: "active",
      },
    );

    expect(await service.findActiveForUser("emp-1", 2)).toBeNull();
    expect(await service.findActiveForUser("emp-1", 99)).toBeNull();
    expect(await service.findActiveForUser("emp-missing", 2)).toBeNull();
  });
});
