import { UserOffboardingService } from "../user-offboarding.service";
import { User, UserRole } from "../entities/user.entity";
import { EmployeeGrant } from "../../employee/entities/employee-grant.entity";
import { AgentThread } from "../../employee/entities/agent-thread.entity";
import { Node } from "../../node/entities/node.entity";
import { ProjectMember } from "../../project/entities/project-member.entity";
import { UserCredential } from "../../user-credentials/entities/user-credential.entity";
import { AppAuthorization } from "../../app-authorizations/entities/app-authorization.entity";
import { ApiKey } from "../../api-keys/entities/api-key.entity";
import { ImIdentity } from "../../im-identity/entities/im-identity.entity";
import { UserOffboardingReport } from "../offboarding/entities/user-offboarding-report.entity";

type MockRepo = {
  findOne: jest.Mock;
  find: jest.Mock;
  createQueryBuilder: jest.Mock;
  manager: { transaction: jest.Mock };
};

const makeRepo = (): MockRepo => ({
  findOne: jest.fn(),
  find: jest.fn().mockResolvedValue([]),
  createQueryBuilder: jest.fn(),
  manager: { transaction: jest.fn() },
});

const makeUpdateQb = (ids: string[] = []) => {
  const qb: any = {};
  for (const method of ["update", "set", "where", "andWhere", "returning"]) {
    qb[method] = jest.fn().mockReturnValue(qb);
  }
  qb.execute = jest.fn().mockResolvedValue({
    raw: ids.map((id) => ({ id })),
    affected: ids.length,
  });
  return qb;
};

const makeDeleteQb = (affected = 0) => {
  const qb: any = {};
  qb.delete = jest.fn().mockReturnValue(qb);
  qb.where = jest.fn().mockReturnValue(qb);
  qb.execute = jest.fn().mockResolvedValue({ affected });
  return qb;
};

const makeLockQb = (admins: Array<{ id: number; role: UserRole }>) => {
  const qb: any = {};
  for (const method of ["setLock", "where"]) {
    qb[method] = jest.fn().mockReturnValue(qb);
  }
  qb.getMany = jest.fn().mockResolvedValue(admins);
  return qb;
};

const adminActor = { id: 1, username: "admin" } as const;

describe("UserOffboardingService", () => {
  let usersRepo: MockRepo;
  let grantRepo: MockRepo;
  let nodeRepo: MockRepo;
  let threadRepo: MockRepo;
  let credRepo: MockRepo;
  let authzRepo: MockRepo;
  let keyRepo: MockRepo;
  let imRepo: MockRepo;
  let projectMemberRepo: MockRepo;
  let manager: { getRepository: jest.Mock };
  let reportRepo: { create: jest.Mock; save: jest.Mock };
  let audit: { log: jest.Mock };
  let service: UserOffboardingService;

  beforeEach(() => {
    usersRepo = makeRepo();
    grantRepo = makeRepo();
    nodeRepo = makeRepo();
    threadRepo = makeRepo();
    credRepo = makeRepo();
    authzRepo = makeRepo();
    keyRepo = makeRepo();
    imRepo = makeRepo();
    projectMemberRepo = makeRepo();
    manager = {
      getRepository: jest.fn((entity: unknown) => {
        if (entity === User) return usersRepo;
        if (entity === EmployeeGrant) return grantRepo;
        if (entity === Node) return nodeRepo;
        if (entity === AgentThread) return threadRepo;
        if (entity === UserCredential) return credRepo;
        if (entity === AppAuthorization) return authzRepo;
        if (entity === ApiKey) return keyRepo;
        if (entity === ImIdentity) return imRepo;
        if (entity === ProjectMember) return projectMemberRepo;
        if (entity === UserOffboardingReport) return reportRepo;
        throw new Error("unexpected entity");
      }),
    };
    reportRepo = {
      create: jest.fn((entry: unknown) => entry),
      save: jest.fn().mockResolvedValue({ id: "report-1" }),
    };
    usersRepo.manager.transaction.mockImplementation(async (cb: any) =>
      cb(manager),
    );
    // 默认空回收 QB，保证既有用例的条件 UPDATE/DELETE 链可走通。
    credRepo.createQueryBuilder.mockReturnValue(makeUpdateQb());
    authzRepo.createQueryBuilder.mockReturnValue(makeUpdateQb());
    keyRepo.createQueryBuilder.mockReturnValue(makeUpdateQb());
    imRepo.createQueryBuilder.mockReturnValue(makeDeleteQb());
    audit = { log: jest.fn().mockResolvedValue(undefined) };
    service = new UserOffboardingService(usersRepo as any, audit as any);
  });

  it("runs the four writes and returns per-category counts", async () => {
    usersRepo.findOne.mockResolvedValue({
      id: 5,
      role: UserRole.USER,
      isActive: true,
    });
    const userQb = makeUpdateQb(["5"]);
    usersRepo.createQueryBuilder.mockReturnValue(userQb);
    const grantQb = makeUpdateQb(["g1", "g2"]);
    grantRepo.createQueryBuilder.mockReturnValue(grantQb);
    const nodeQb = makeUpdateQb(["n1", "n2"]);
    nodeRepo.createQueryBuilder.mockReturnValue(nodeQb);
    const threadQb = makeUpdateQb(["t1", "t2"]);
    threadRepo.createQueryBuilder.mockReturnValue(threadQb);
    const credQb = makeUpdateQb(["c1"]);
    credRepo.createQueryBuilder.mockReturnValue(credQb);
    const authzQb = makeUpdateQb(["a1", "a2"]);
    authzRepo.createQueryBuilder.mockReturnValue(authzQb);
    const keyQb = makeUpdateQb(["k1"]);
    keyRepo.createQueryBuilder.mockReturnValue(keyQb);
    imRepo.createQueryBuilder.mockReturnValue(makeDeleteQb(3));

    const result = await service.offboard(5, adminActor, {
      reason: "组织调整",
    });

    expect(result).toEqual(
      expect.objectContaining({
        userId: 5,
        deactivated: true,
        grantsRevoked: 2,
        nodesOrphaned: 2,
        threadsClosed: 2,
        reportId: "report-1",
      }),
    );
    expect(result.summary).toEqual(
      expect.objectContaining({
        disabledUser: true,
        revokedEmployeeGrants: 2,
        orphanedPersonalNodes: 2,
        closedThreads: 2,
        revokedCredentials: 1,
        revokedAppAuthorizations: 2,
        revokedApiKeys: 1,
        removedImIdentities: 3,
        warnings: ["offboarding.warning.nodesOrphaned"],
      }),
    );

    // 账号：条件 UPDATE + sessionVersion 原子自增。
    const userSet = userQb.set.mock.calls[0][0];
    expect(userSet.isActive).toBe(false);
    expect(userSet.sessionVersion()).toBe('"sessionVersion" + 1');
    expect(userSet.updatedAt()).toBe("now()");
    expect(userQb.where).toHaveBeenCalledWith("id = :id", { id: 5 });
    expect(userQb.andWhere).toHaveBeenCalledWith("isActive = true");
    expect(userQb.returning).toHaveBeenCalledWith("id");

    // 授权：active → revoked，revoked_at/updated_at 同事务写 now()。
    const grantSet = grantQb.set.mock.calls[0][0];
    expect(grantSet.status).toBe("revoked");
    expect(grantSet.revokedAt()).toBe("now()");
    expect(grantSet.updatedAt()).toBe("now()");
    expect(grantQb.where).toHaveBeenCalledWith("user_id = :userId", {
      userId: 5,
    });
    expect(grantQb.andWhere).toHaveBeenCalledWith("status = 'active'");
    expect(grantQb.returning).toHaveBeenCalledWith("id");

    // 节点：只动 personal 的 online/offline，shared 不命中。
    const nodeSet = nodeQb.set.mock.calls[0][0];
    expect(nodeSet.status).toBe("orphaned");
    expect(nodeQb.where).toHaveBeenCalledWith("owner_user_id = :userId", {
      userId: 5,
    });
    expect(nodeQb.andWhere).toHaveBeenCalledWith(
      "capability_profile = 'personal'",
    );
    expect(nodeQb.andWhere).toHaveBeenCalledWith(
      "status IN ('online', 'offline')",
    );

    // 线程：active/idle → closed，closed/system 不命中。
    const threadSet = threadQb.set.mock.calls[0][0];
    expect(threadSet.status).toBe("closed");
    expect(threadSet.closedAt()).toBe("now()");
    expect(threadQb.where).toHaveBeenCalledWith("user_id = :userId", {
      userId: 5,
    });
    expect(threadQb.andWhere).toHaveBeenCalledWith(
      "status IN ('active', 'idle')",
    );

    // 凭据：只撤未撤行，version +1 使派生票据失效。
    const credSet = credQb.set.mock.calls[0][0];
    expect(credSet.revokeReason).toBe("user offboarded");
    expect(credSet.version()).toBe('"version" + 1');
    expect(credQb.where).toHaveBeenCalledWith('"userId" = :userId', {
      userId: 5,
    });
    expect(credQb.andWhere).toHaveBeenCalledWith('"revokedAt" IS NULL');

    // 应用授权：撤同意即阻断 refresh，并清空在途令牌影子。
    const authzSet = authzQb.set.mock.calls[0][0];
    expect(authzSet.accessTokenHash).toBeNull();
    expect(authzSet.accessTokenExpiresAt).toBeNull();
    expect(authzQb.where).toHaveBeenCalledWith('"userId" = :userId', {
      userId: 5,
    });
    expect(authzQb.andWhere).toHaveBeenCalledWith('"revokedAt" IS NULL');

    // API Key：按用户归属精确过滤，只写 revokedAt；不误撤 system/agent 主体。
    const keySet = keyQb.set.mock.calls[0][0];
    expect(Object.keys(keySet)).toEqual(["revokedAt"]);
    expect(keyQb.where).toHaveBeenCalledWith('"userId" = :userId', {
      userId: 5,
    });
    expect(keyQb.andWhere).toHaveBeenCalledWith('"revokedAt" IS NULL');

    // IM 绑定：硬删 platformUserId 对应行（无软撤列）。
    const imDeleteQb = imRepo.createQueryBuilder.mock.results[0].value;
    expect(imDeleteQb.delete).toHaveBeenCalledTimes(1);
    expect(imDeleteQb.where).toHaveBeenCalledWith(
      '"platformUserId" = :userId',
      { userId: 5 },
    );

    // 审计在事务提交后写，detail 精确到各类计数 + reason。
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 1,
        username: "admin",
        action: "user.offboard",
        resource: "user",
        resourceId: "5",
        detail: expect.objectContaining({
          deactivated: true,
          grantsRevoked: 2,
          nodesOrphaned: 2,
          threadsClosed: 2,
          revokedCredentials: 1,
          revokedAppAuthorizations: 2,
          revokedApiKeys: 1,
          removedImIdentities: 3,
          reportId: "report-1",
          reason: "组织调整",
        }),
      }),
    );
    expect(
      usersRepo.manager.transaction.mock.invocationCallOrder[0],
    ).toBeLessThan(audit.log.mock.invocationCallOrder[0]);

    // 报告在事务内落库：载荷计数与 summary 一致，operator = 办理管理员。
    expect(reportRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        targetUserId: 5,
        operatorUserId: 1,
        status: "completed",
        summary: expect.objectContaining({
          revokedCredentials: 1,
          revokedAppAuthorizations: 2,
          revokedApiKeys: 1,
          removedImIdentities: 3,
        }),
      }),
    );
    expect(reportRepo.save).toHaveBeenCalledTimes(1);
  });

  it("is idempotent for an already-inactive user (no sessionVersion bump)", async () => {
    usersRepo.findOne.mockResolvedValue({
      id: 5,
      role: UserRole.USER,
      isActive: false,
    });
    grantRepo.createQueryBuilder.mockReturnValue(makeUpdateQb());
    nodeRepo.createQueryBuilder.mockReturnValue(makeUpdateQb());
    threadRepo.createQueryBuilder.mockReturnValue(makeUpdateQb());

    const result = await service.offboard(5, adminActor);

    expect(result).toEqual(
      expect.objectContaining({
        userId: 5,
        deactivated: false,
        grantsRevoked: 0,
        nodesOrphaned: 0,
        threadsClosed: 0,
      }),
    );
    // 幂等：第二次执行时已撤行被 revokedAt IS NULL 条件归零，各类回收计数为 0。
    expect(result.summary).toEqual(
      expect.objectContaining({
        disabledUser: false,
        revokedCredentials: 0,
        revokedAppAuthorizations: 0,
        revokedApiKeys: 0,
        removedImIdentities: 0,
      }),
    );
    // 已禁用账号不再执行 UPDATE，sessionVersion 不会二次 bump。
    expect(usersRepo.createQueryBuilder).not.toHaveBeenCalled();
    expect(grantRepo.createQueryBuilder).toHaveBeenCalledTimes(1);
    expect(nodeRepo.createQueryBuilder).toHaveBeenCalledTimes(1);
    expect(threadRepo.createQueryBuilder).toHaveBeenCalledTimes(1);
    expect(credRepo.createQueryBuilder).toHaveBeenCalledTimes(1);
    expect(authzRepo.createQueryBuilder).toHaveBeenCalledTimes(1);
    expect(keyRepo.createQueryBuilder).toHaveBeenCalledTimes(1);
    expect(imRepo.createQueryBuilder).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "user.offboard",
        detail: expect.objectContaining({
          deactivated: false,
          grantsRevoked: 0,
          nodesOrphaned: 0,
          threadsClosed: 0,
          revokedCredentials: 0,
          revokedAppAuthorizations: 0,
          revokedApiKeys: 0,
          removedImIdentities: 0,
          reason: null,
        }),
      }),
    );
  });

  it("rejects self-offboarding with 400 and no writes", async () => {
    usersRepo.findOne.mockResolvedValue({
      id: 1,
      role: UserRole.USER,
      isActive: true,
    });

    await expect(service.offboard(1, adminActor)).rejects.toThrow(
      "不能对自己的账号执行离职处理",
    );

    expect(usersRepo.createQueryBuilder).not.toHaveBeenCalled();
    expect(grantRepo.createQueryBuilder).not.toHaveBeenCalled();
    expect(nodeRepo.createQueryBuilder).not.toHaveBeenCalled();
    expect(threadRepo.createQueryBuilder).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("rejects offboarding the last administrator under FOR UPDATE lock", async () => {
    const target = { id: 7, role: UserRole.ADMIN, isActive: true };
    usersRepo.findOne.mockResolvedValue(target);
    const lockQb = makeLockQb([target]);
    usersRepo.createQueryBuilder.mockReturnValue(lockQb);

    await expect(
      service.offboard(7, { id: 1, username: "admin" }),
    ).rejects.toThrow("不能对最后一个管理员执行离职处理");

    expect(lockQb.setLock).toHaveBeenCalledWith("pessimistic_write");
    expect(lockQb.where).toHaveBeenCalledWith("u.role = :role", {
      role: UserRole.ADMIN,
    });
    expect(grantRepo.createQueryBuilder).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("allows offboarding an admin when another admin remains", async () => {
    const target = { id: 7, role: UserRole.ADMIN, isActive: true };
    usersRepo.findOne.mockResolvedValue(target);
    const lockQb = makeLockQb([target, { id: 8, role: UserRole.ADMIN }]);
    const userQb = makeUpdateQb(["7"]);
    usersRepo.createQueryBuilder
      .mockReturnValueOnce(lockQb)
      .mockReturnValueOnce(userQb);
    grantRepo.createQueryBuilder.mockReturnValue(makeUpdateQb());
    nodeRepo.createQueryBuilder.mockReturnValue(makeUpdateQb());
    threadRepo.createQueryBuilder.mockReturnValue(makeUpdateQb());

    await expect(service.offboard(7, adminActor)).resolves.toEqual(
      expect.objectContaining({
        userId: 7,
        deactivated: true,
        grantsRevoked: 0,
        nodesOrphaned: 0,
        threadsClosed: 0,
      }),
    );
  });

  it("R33-C1: rejects offboarding the last active project admin with 409 and zero writes", async () => {
    const target = { id: 7, role: UserRole.USER, isActive: true };
    usersRepo.findOne.mockResolvedValue(target);
    projectMemberRepo.find.mockResolvedValue([
      { projectId: "p1", userId: 7, role: "admin" },
    ]);
    const lockQb: any = {
      setLock: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getMany: jest
        .fn()
        .mockResolvedValue([{ projectId: "p1", userId: 7, role: "admin" }]),
    };
    projectMemberRepo.createQueryBuilder.mockReturnValue(lockQb);
    usersRepo.find.mockResolvedValue([{ id: 7, isActive: true }]);

    const err = await service.offboard(7, adminActor).catch((e) => e);

    expect(err.errorCode).toBe("PROJECT_LAST_ADMIN");
    expect(err.getStatus()).toBe(409);
    expect(err.params).toEqual({ userId: 7, projectId: "p1" });
    expect(lockQb.setLock).toHaveBeenCalledWith("pessimistic_write");
    expect(lockQb.orderBy).toHaveBeenCalledWith("m.id", "ASC");
    expect(usersRepo.createQueryBuilder).not.toHaveBeenCalled();
    expect(grantRepo.createQueryBuilder).not.toHaveBeenCalled();
    expect(nodeRepo.createQueryBuilder).not.toHaveBeenCalled();
    expect(threadRepo.createQueryBuilder).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("R33-C1: allows offboarding a project admin when another active admin remains", async () => {
    const target = { id: 7, role: UserRole.USER, isActive: true };
    usersRepo.findOne.mockResolvedValue(target);
    projectMemberRepo.find.mockResolvedValue([
      { projectId: "p1", userId: 7, role: "admin" },
    ]);
    projectMemberRepo.createQueryBuilder.mockReturnValue({
      setLock: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([
        { projectId: "p1", userId: 7, role: "admin" },
        { projectId: "p1", userId: 8, role: "admin" },
      ]),
    });
    usersRepo.find.mockResolvedValue([
      { id: 7, isActive: true },
      { id: 8, isActive: true },
    ]);
    const userQb = makeUpdateQb(["7"]);
    usersRepo.createQueryBuilder.mockReturnValue(userQb);
    grantRepo.createQueryBuilder.mockReturnValue(makeUpdateQb());
    nodeRepo.createQueryBuilder.mockReturnValue(makeUpdateQb());
    threadRepo.createQueryBuilder.mockReturnValue(makeUpdateQb());

    await expect(service.offboard(7, adminActor)).resolves.toEqual(
      expect.objectContaining({
        userId: 7,
        deactivated: true,
        grantsRevoked: 0,
        nodesOrphaned: 0,
        threadsClosed: 0,
      }),
    );
    expect(usersRepo.createQueryBuilder).toHaveBeenCalledTimes(1);
  });

  it("R33-C1: an inactive co-admin does not count as a usable admin (409)", async () => {
    const target = { id: 7, role: UserRole.USER, isActive: true };
    usersRepo.findOne.mockResolvedValue(target);
    projectMemberRepo.find.mockResolvedValue([
      { projectId: "p1", userId: 7, role: "admin" },
    ]);
    projectMemberRepo.createQueryBuilder.mockReturnValue({
      setLock: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([
        { projectId: "p1", userId: 7, role: "admin" },
        { projectId: "p1", userId: 8, role: "admin" },
      ]),
    });
    // 8 的 admin 行还在，但账号已停用（isActive=false），users.find 只返回 7。
    usersRepo.find.mockResolvedValue([{ id: 7, isActive: true }]);

    const err = await service.offboard(7, adminActor).catch((e) => e);
    expect(err.errorCode).toBe("PROJECT_LAST_ADMIN");
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("R33-C1: an already-inactive target skips the project guard (idempotent offboard)", async () => {
    usersRepo.findOne.mockResolvedValue({
      id: 5,
      role: UserRole.USER,
      isActive: false,
    });
    grantRepo.createQueryBuilder.mockReturnValue(makeUpdateQb());
    nodeRepo.createQueryBuilder.mockReturnValue(makeUpdateQb());
    threadRepo.createQueryBuilder.mockReturnValue(makeUpdateQb());

    const result = await service.offboard(5, adminActor);

    expect(result.deactivated).toBe(false);
    expect(projectMemberRepo.find).not.toHaveBeenCalled();
    expect(projectMemberRepo.createQueryBuilder).not.toHaveBeenCalled();
  });

  it("R33-C1: stale pre-lock isActive:false but locked target is active → guard still rejects (409)", async () => {
    usersRepo.findOne
      .mockResolvedValueOnce({
        id: 7,
        role: UserRole.USER,
        isActive: false,
      })
      .mockResolvedValueOnce({
        id: 7,
        role: UserRole.USER,
        isActive: true,
      });
    projectMemberRepo.find.mockResolvedValue([
      { projectId: "p1", userId: 7, role: "admin" },
    ]);
    projectMemberRepo.createQueryBuilder.mockReturnValue({
      setLock: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getMany: jest
        .fn()
        .mockResolvedValue([{ projectId: "p1", userId: 7, role: "admin" }]),
    });
    usersRepo.find.mockResolvedValue([{ id: 7, isActive: true }]);

    const err = await service.offboard(7, adminActor).catch((e) => e);

    expect(err.errorCode).toBe("PROJECT_LAST_ADMIN");
    expect(err.getStatus()).toBe(409);
    expect(usersRepo.createQueryBuilder).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("returns 404 USER_ID_NOT_FOUND for a missing target with zero side effects", async () => {
    usersRepo.findOne.mockResolvedValue(null);

    await expect(service.offboard(42, adminActor)).rejects.toThrow(
      "用户 #42 不存在",
    );

    expect(usersRepo.createQueryBuilder).not.toHaveBeenCalled();
    expect(grantRepo.createQueryBuilder).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("propagates a mid-transaction write failure without writing audit", async () => {
    usersRepo.findOne.mockResolvedValue({
      id: 5,
      role: UserRole.USER,
      isActive: true,
    });
    usersRepo.createQueryBuilder.mockReturnValue(makeUpdateQb(["5"]));
    const failingGrantQb = makeUpdateQb(["g1"]);
    failingGrantQb.execute.mockRejectedValue(new Error("db down"));
    grantRepo.createQueryBuilder.mockReturnValue(failingGrantQb);

    await expect(service.offboard(5, adminActor)).rejects.toThrow("db down");
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("keeps the offboarding result when the post-commit audit write fails", async () => {
    usersRepo.findOne.mockResolvedValue({
      id: 5,
      role: UserRole.USER,
      isActive: true,
    });
    usersRepo.createQueryBuilder.mockReturnValue(makeUpdateQb(["5"]));
    grantRepo.createQueryBuilder.mockReturnValue(makeUpdateQb());
    nodeRepo.createQueryBuilder.mockReturnValue(makeUpdateQb());
    threadRepo.createQueryBuilder.mockReturnValue(makeUpdateQb());
    audit.log.mockRejectedValue(new Error("audit db down"));

    await expect(service.offboard(5, adminActor)).resolves.toEqual(
      expect.objectContaining({
        userId: 5,
        deactivated: true,
        grantsRevoked: 0,
        nodesOrphaned: 0,
        threadsClosed: 0,
      }),
    );
  });
});
