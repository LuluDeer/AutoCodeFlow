import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import type { ConfigService } from "@nestjs/config";
import type { Repository } from "typeorm";

import { IS_PUBLIC_KEY } from "../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import {
  WRITE_GUARD_KEY,
  type WriteGuardMetadata,
} from "../../../common/decorators/write-guard.decorator";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { SystemConfigService } from "../../config/config.service";
import { UserRole } from "../../users/entities/user.entity";
import { SandboxAuditEvent } from "../entities/sandbox-audit-event.entity";
import { SandboxPolicy } from "../entities/sandbox-policy.entity";
import { SandboxPolicyAuthHelper } from "../sandbox-policy-auth.helper";
import { SandboxPolicyController } from "../sandbox-policy.controller";
import {
  normalizeAllowedHosts,
  normalizePathList,
  normalizeScope,
  synthesizeEffectiveSandboxPolicy,
} from "../sandbox-policy-resolver.util";
import { SandboxPolicyError } from "../sandbox-policy.errors";
import { SandboxPolicyService } from "../sandbox-policy.service";

const ADMIN_USER: AuthUser = {
  id: 42,
  username: "sec-admin",
  email: "sec-admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

function makePolicy(overrides: Partial<SandboxPolicy>): SandboxPolicy {
  const now = new Date("2026-12-26T10:00:00.000Z");
  return {
    id: overrides.id ?? "10000000-0000-4000-8000-000000000001",
    scopeType: overrides.scopeType ?? "global",
    scopeId: overrides.scopeId ?? null,
    name: overrides.name ?? "Base Policy",
    mode: overrides.mode ?? "workspace_only",
    failClosedWhenUnavailable: overrides.failClosedWhenUnavailable ?? true,
    allowedReadPaths: overrides.allowedReadPaths ?? [],
    allowedWritePaths: overrides.allowedWritePaths ?? [],
    deniedCommands: overrides.deniedCommands ?? [],
    networkMode: overrides.networkMode ?? "none",
    allowedHosts: overrides.allowedHosts ?? [],
    maxMemoryMb: overrides.maxMemoryMb ?? null,
    maxCpuSeconds: overrides.maxCpuSeconds ?? null,
    enabled: overrides.enabled ?? true,
    updatedBy: overrides.updatedBy ?? 42,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
  };
}

describe("SandboxPolicy synthesis & validation", () => {
  const projectId = "00000000-0000-0000-0000-000000000001";
  const employeeId = "20000000-0000-4000-8000-000000000002";
  const capabilityId = "30000000-0000-4000-8000-000000000003";

  it("returns fail-closed baseline snapshot when no enabled policy matches", () => {
    const disabledGlobal = makePolicy({ enabled: false, mode: "disabled" });
    const snapshot = synthesizeEffectiveSandboxPolicy(
      [disabledGlobal],
      { projectId, employeeId: null, capabilityId: null },
      new Date("2026-12-26T12:00:00.000Z"),
    );

    expect(snapshot.hasMatchedPolicy).toBe(false);
    expect(snapshot.primaryPolicyId).toBeNull();
    expect(snapshot.mode).toBe("workspace_only");
    expect(snapshot.failClosedWhenUnavailable).toBe(true);
    expect(snapshot.networkMode).toBe("none");
    expect(snapshot.allowedReadPaths).toEqual([]);
    expect(snapshot.allowedWritePaths).toEqual([]);
    expect(snapshot.deniedCommands).toEqual([]);
    expect(snapshot.allowedHosts).toEqual([]);
    expect(snapshot.snapshotHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("synthesizes strictest intersection across capability > employee > project > global", () => {
    const globalPolicy = makePolicy({
      id: "aaaa0000-0000-4000-8000-000000000001",
      scopeType: "global",
      scopeId: null,
      name: "Global Baseline",
      mode: "standard",
      failClosedWhenUnavailable: false,
      allowedReadPaths: ["/workspace", "/shared/docs"],
      allowedWritePaths: ["/workspace", "/tmp/work"],
      deniedCommands: ["rm -rf", "mkfs"],
      networkMode: "allowlist",
      allowedHosts: ["*.corp.internal", "pypi.org"],
      maxMemoryMb: 4096,
      maxCpuSeconds: 300,
    });

    const projectPolicy = makePolicy({
      id: "aaaa0000-0000-4000-8000-000000000002",
      scopeType: "project",
      scopeId: projectId,
      name: "Finance Project",
      mode: "workspace_only",
      failClosedWhenUnavailable: true,
      allowedReadPaths: ["/workspace", "/shared/docs/finance"],
      allowedWritePaths: ["/workspace/out"],
      deniedCommands: ["curl"],
      networkMode: "allowlist",
      allowedHosts: ["erp.corp.internal", "pypi.org"],
      maxMemoryMb: 2048,
      maxCpuSeconds: 180,
    });

    const employeePolicy = makePolicy({
      id: "aaaa0000-0000-4000-8000-000000000003",
      scopeType: "employee",
      scopeId: employeeId,
      name: "Auditor Employee",
      mode: "strict_confined",
      failClosedWhenUnavailable: false,
      allowedReadPaths: ["/workspace/project-a", "/shared/docs/finance/q4"],
      allowedWritePaths: ["/workspace/out/reports"],
      deniedCommands: ["curl", "wget"],
      networkMode: "allowlist",
      allowedHosts: ["erp.corp.internal"],
      maxMemoryMb: 1024,
      maxCpuSeconds: null,
    });

    const capabilityPolicy = makePolicy({
      id: "aaaa0000-0000-4000-8000-000000000004",
      scopeType: "capability",
      scopeId: capabilityId,
      name: "Sensitive Script Cap",
      mode: "standard", // cannot downgrade strict_confined
      failClosedWhenUnavailable: false,
      allowedReadPaths: [],
      allowedWritePaths: [],
      deniedCommands: ["nc"],
      networkMode: "unrestricted", // cannot weaken allowlist
      allowedHosts: [],
      maxMemoryMb: 512,
      maxCpuSeconds: 60,
    });

    const snapshot = synthesizeEffectiveSandboxPolicy(
      [globalPolicy, projectPolicy, employeePolicy, capabilityPolicy],
      { projectId, employeeId, capabilityId },
    );

    expect(snapshot.hasMatchedPolicy).toBe(true);
    expect(snapshot.primaryPolicyId).toBe(capabilityPolicy.id);
    expect(snapshot.matchedScopes).toEqual([
      "capability",
      "employee",
      "project",
      "global",
    ]);
    expect(snapshot.mode).toBe("strict_confined");
    expect(snapshot.failClosedWhenUnavailable).toBe(true);
    expect(snapshot.allowedReadPaths).toEqual([
      "/shared/docs/finance/q4",
      "/workspace/project-a",
    ]);
    expect(snapshot.allowedWritePaths).toEqual(["/workspace/out/reports"]);
    expect(snapshot.deniedCommands).toEqual([
      "curl",
      "mkfs",
      "nc",
      "rm -rf",
      "wget",
    ]);
    expect(snapshot.networkMode).toBe("allowlist");
    expect(snapshot.allowedHosts).toEqual(["erp.corp.internal"]);
    expect(snapshot.maxMemoryMb).toBe(512);
    expect(snapshot.maxCpuSeconds).toBe(60);
  });

  it("converges disjoint path lists to empty and forces allowedHosts=[] when any layer sets networkMode=none", () => {
    const p1 = makePolicy({
      id: "bbbb0000-0000-4000-8000-000000000001",
      scopeType: "global",
      allowedReadPaths: ["/workspace/a"],
      networkMode: "allowlist",
      allowedHosts: ["api.example.com"],
    });
    const p2 = makePolicy({
      id: "bbbb0000-0000-4000-8000-000000000002",
      scopeType: "project",
      scopeId: projectId,
      allowedReadPaths: ["/workspace/b"],
      networkMode: "none",
      allowedHosts: [],
    });

    const snapshot = synthesizeEffectiveSandboxPolicy([p1, p2], {
      projectId,
      employeeId: null,
      capabilityId: null,
    });
    expect(snapshot.allowedReadPaths).toEqual([]);
    expect(snapshot.networkMode).toBe("none");
    expect(snapshot.allowedHosts).toEqual([]);
  });

  it("rejects invalid scope pairings, path traversal, and wildcard-all hosts", () => {
    expect(() => normalizeScope("global", projectId)).toThrow(
      SandboxPolicyError,
    );
    expect(() => normalizeScope("project", null)).toThrow(SandboxPolicyError);
    expect(() => normalizePathList(["/workspace/../etc/passwd"])).toThrow(
      SandboxPolicyError,
    );
    expect(() => normalizeAllowedHosts(["*"])).toThrow(SandboxPolicyError);
    expect(() => normalizeAllowedHosts(["https://api.example.com"])).toThrow(
      SandboxPolicyError,
    );
    expect(normalizeAllowedHosts(["API.Example.COM", "*.Corp.IO"])).toEqual([
      "*.corp.io",
      "api.example.com",
    ]);
  });
});

describe("SandboxPolicyService & SandboxPolicyAuthHelper", () => {
  it("persists integer updatedBy on createPolicy and aggregates audit summary counts", async () => {
    const savedPolicies: SandboxPolicy[] = [];
    const policyRepo = {
      create: jest.fn((data: Partial<SandboxPolicy>) => ({
        id: "cccc0000-0000-4000-8000-000000000001",
        createdAt: new Date("2026-12-26T10:00:00.000Z"),
        updatedAt: new Date("2026-12-26T10:00:00.000Z"),
        ...data,
      })),
      save: jest.fn(async (entity: SandboxPolicy) => {
        savedPolicies.push(entity);
        return entity;
      }),
    } as unknown as Repository<SandboxPolicy>;

    const makeAuditQb = (
      mode: "list" | "summary",
    ): Record<string, jest.Mock> => {
      const qb: Record<string, jest.Mock> = {
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        groupBy: jest.fn().mockReturnThis(),
        addGroupBy: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([
          {
            id: "dddd0000-0000-4000-8000-000000000001",
            executionId: null,
            sessionId: null,
            executorId: "eeee0000-0000-4000-8000-000000000001",
            employeeId: null,
            policyId: "cccc0000-0000-4000-8000-000000000001",
            eventKind: "fs_denied",
            target: "/etc/shadow",
            action: "blocked",
            details: { errno: "EACCES" },
            occurredAt: new Date("2026-12-26T11:00:00.000Z"),
          },
        ]),
        getRawMany: jest.fn().mockResolvedValue(
          mode === "summary"
            ? [
                { action: "blocked", eventKind: "fs_denied", cnt: "2" },
                { action: "allowed", eventKind: "policy_applied", cnt: "1" },
              ]
            : [],
        ),
      };
      return qb;
    };

    const auditQbs: Array<Record<string, jest.Mock>> = [];
    const auditEventRepo = {
      createQueryBuilder: jest.fn(() => {
        const qb = makeAuditQb(auditQbs.length === 0 ? "list" : "summary");
        auditQbs.push(qb);
        return qb;
      }),
      create: jest.fn((data: Partial<SandboxAuditEvent>) => ({
        id: "dddd0000-0000-4000-8000-000000000099",
        ...data,
      })),
      save: jest.fn(async (entity: SandboxAuditEvent) => entity),
    } as unknown as Repository<SandboxAuditEvent>;

    const service = new SandboxPolicyService(policyRepo, auditEventRepo);

    const created = await service.createPolicy(
      {
        scopeType: "global",
        name: "Global Default",
        mode: "strict_confined",
        allowedReadPaths: ["/workspace/"],
        deniedCommands: ["sudo", "sudo"],
        networkMode: "allowlist",
        allowedHosts: ["API.GITHUB.COM"],
        maxMemoryMb: 512,
      },
      ADMIN_USER,
    );

    expect(created.updatedBy).toBe(42);
    expect(created.allowedReadPaths).toEqual(["/workspace"]);
    expect(created.deniedCommands).toEqual(["sudo"]);
    expect(created.allowedHosts).toEqual(["api.github.com"]);

    const reported = await service.reportAuditEvent({
      eventKind: "cmd_denied",
      target: "rm -rf /",
      action: "blocked",
      details: { reason: "matched deniedCommands" },
    });
    expect(reported.id).toBe("dddd0000-0000-4000-8000-000000000099");
    expect(reported.eventKind).toBe("cmd_denied");

    const listed = await service.listAuditEvents({ action: "blocked" });
    expect(auditEventRepo.createQueryBuilder).toHaveBeenCalledTimes(2);
    expect(auditQbs[0].getMany).toHaveBeenCalledTimes(1);
    expect(auditQbs[1].groupBy).toHaveBeenCalledWith("e.action");
    expect(auditQbs[1].addGroupBy).toHaveBeenCalledWith("e.eventKind");
    expect(listed.total).toBe(3);
    expect(listed.items).toHaveLength(1);
    expect(listed.summary).toEqual({
      total: 3,
      byAction: { blocked: 2, warned: 0, allowed: 1 },
      byEventKind: {
        fs_denied: 2,
        cmd_denied: 0,
        net_denied: 0,
        sandbox_unavailable: 0,
        policy_applied: 1,
      },
    });
  });

  it("PERF-09: listAuditEvents derives total/byAction/byEventKind from single GROUP BY (action, eventKind) query", async () => {
    const policyRepo = {} as unknown as Repository<SandboxPolicy>;
    let callNum = 0;
    const auditEventRepo = {
      createQueryBuilder: jest.fn(() => {
        callNum += 1;
        const isList = callNum === 1;
        return {
          andWhere: jest.fn().mockReturnThis(),
          orderBy: jest.fn().mockReturnThis(),
          addOrderBy: jest.fn().mockReturnThis(),
          skip: jest.fn().mockReturnThis(),
          take: jest.fn().mockReturnThis(),
          select: jest.fn().mockReturnThis(),
          addSelect: jest.fn().mockReturnThis(),
          groupBy: jest.fn().mockReturnThis(),
          addGroupBy: jest.fn().mockReturnThis(),
          getMany: jest.fn().mockResolvedValue(isList ? [] : []),
          getRawMany: jest.fn().mockResolvedValue(
            isList
              ? []
              : [
                  { action: "blocked", eventKind: "fs_denied", cnt: "2" },
                  { action: "blocked", eventKind: "cmd_denied", cnt: "3" },
                  { action: "warned", eventKind: "net_denied", cnt: "4" },
                  { action: "allowed", eventKind: "policy_applied", cnt: "1" },
                ],
          ),
        };
      }),
    } as unknown as Repository<SandboxAuditEvent>;

    const service = new SandboxPolicyService(policyRepo, auditEventRepo);
    const res = await service.listAuditEvents({ page: 1, pageSize: 20 });

    expect(auditEventRepo.createQueryBuilder).toHaveBeenCalledTimes(2);
    expect(res.total).toBe(10);
    expect(res.summary).toEqual({
      total: 10,
      byAction: { blocked: 5, warned: 4, allowed: 1 },
      byEventKind: {
        fs_denied: 2,
        cmd_denied: 3,
        net_denied: 4,
        sandbox_unavailable: 0,
        policy_applied: 1,
      },
    });
  });

  it("PERF-09: resolveEffectivePolicy caches for 15s TTL and invalidates immediately on create/update/deletePolicy", async () => {
    const projectId = "00000000-0000-4000-8000-000000000010";
    const otherProjectId = "00000000-0000-4000-8000-000000000011";
    const stored: SandboxPolicy[] = [
      makePolicy({
        id: "10000000-0000-4000-8000-000000000001",
        scopeType: "global",
        mode: "standard",
      }),
    ];

    const getManyMock = jest.fn(async () => [...stored]);
    const policyRepo = {
      createQueryBuilder: jest.fn(() => ({
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getMany: getManyMock,
      })),
      create: jest.fn((data: Partial<SandboxPolicy>) =>
        makePolicy({
          id: "10000000-0000-4000-8000-000000000002",
          ...data,
        }),
      ),
      save: jest.fn(async (entity: SandboxPolicy) => {
        stored.push(entity);
        return entity;
      }),
      findOne: jest.fn(
        async ({ where }: { where: { id: string } }) =>
          stored.find((p) => p.id === where.id) ?? null,
      ),
      update: jest.fn(
        async ({ id }: { id: string }, patch: Partial<SandboxPolicy>) => {
          const target = stored.find((p) => p.id === id);
          if (target) Object.assign(target, patch);
          return { affected: target ? 1 : 0 };
        },
      ),
      delete: jest.fn(async ({ id }: { id: string }) => {
        const idx = stored.findIndex((p) => p.id === id);
        if (idx >= 0) stored.splice(idx, 1);
        return { affected: idx >= 0 ? 1 : 0 };
      }),
    } as unknown as Repository<SandboxPolicy>;
    const auditEventRepo = {} as unknown as Repository<SandboxAuditEvent>;

    const service = new SandboxPolicyService(policyRepo, auditEventRepo);

    // 首次并发查询合流为 1 次 DB 往返，随后命中 15s 缓存
    const [firstA, firstB] = await Promise.all([
      service.resolveEffectivePolicy({ projectId }),
      service.resolveEffectivePolicy({ projectId }),
    ]);
    expect(firstA.mode).toBe("standard");
    expect(firstB).toBe(firstA);
    expect(getManyMock).toHaveBeenCalledTimes(1);

    const cachedHit = await service.resolveEffectivePolicy({ projectId });
    expect(cachedHit).toBe(firstA);
    expect(getManyMock).toHaveBeenCalledTimes(1);

    // 不同参数键独立缓存
    await service.resolveEffectivePolicy({ projectId: otherProjectId });
    expect(getManyMock).toHaveBeenCalledTimes(2);

    // createPolicy 立即失效缓存
    await service.createPolicy(
      {
        scopeType: "project",
        scopeId: projectId,
        name: "Strict Project",
        mode: "strict_confined",
      },
      ADMIN_USER,
    );
    const afterCreate = await service.resolveEffectivePolicy({ projectId });
    expect(afterCreate.mode).toBe("strict_confined");
    expect(getManyMock).toHaveBeenCalledTimes(3);

    // updatePolicy 立即失效缓存
    await service.updatePolicy(
      "10000000-0000-4000-8000-000000000002",
      { enabled: false },
      ADMIN_USER,
    );
    const afterUpdate = await service.resolveEffectivePolicy({ projectId });
    expect(afterUpdate.mode).toBe("standard");
    expect(getManyMock).toHaveBeenCalledTimes(4);

    // deletePolicy 立即失效缓存
    await service.deletePolicy(
      "10000000-0000-4000-8000-000000000002",
      ADMIN_USER,
    );
    await service.resolveEffectivePolicy({ projectId });
    expect(getManyMock).toHaveBeenCalledTimes(5);

    // 超过 15s TTL 后失效并重新查询
    const nowSpy = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 16_000);
    try {
      await service.resolveEffectivePolicy({ projectId });
      expect(getManyMock).toHaveBeenCalledTimes(6);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("enforces fail-closed auth on reportAuditEvent and accepts valid executor shared token", async () => {
    const configService = {
      get: jest.fn((key: string) =>
        key === "executor.sharedToken" ? "test-shared-secret-token" : undefined,
      ),
    } as unknown as ConfigService;
    const systemConfigService = {
      get: jest.fn().mockResolvedValue(null),
    } as unknown as SystemConfigService;

    const helper = new SandboxPolicyAuthHelper(
      configService,
      systemConfigService,
    );

    await expect(helper.verifyAuditReporter({})).rejects.toThrow();
    await expect(
      helper.verifyAuditReporter({ authorization: "Bearer wrong-token" }),
    ).rejects.toThrow();

    const okViaBearer = await helper.verifyAuditReporter({
      authorization: "Bearer test-shared-secret-token",
    });
    expect(okViaBearer.channel).toBe("executor_shared_token");

    const okViaHeader = await helper.verifyAuditReporter({
      executorTokenHeader: "test-shared-secret-token",
    });
    expect(okViaHeader.channel).toBe("executor_shared_token");
  });

  it("complies with route-authz-matrix and write-guard-coverage metadata invariants", () => {
    const classRoles = Reflect.getMetadata(
      ROLES_KEY,
      SandboxPolicyController,
    ) as UserRole[] | undefined;
    expect(classRoles).toBeUndefined();
    expect(Reflect.getMetadata(PATH_METADATA, SandboxPolicyController)).toBe(
      "sandbox-policies",
    );

    const writeMethods = new Set([
      RequestMethod.POST,
      RequestMethod.PUT,
      RequestMethod.PATCH,
      RequestMethod.DELETE,
    ]);
    const proto = SandboxPolicyController.prototype as unknown as Record<
      string,
      unknown
    >;
    const routes: string[] = [];

    for (const prop of Object.getOwnPropertyNames(proto)) {
      if (prop === "constructor") continue;
      const fn = proto[prop];
      if (typeof fn !== "function") continue;
      const method = Reflect.getMetadata(METHOD_METADATA, fn) as
        RequestMethod | undefined;
      if (method === undefined) continue;
      routes.push(prop);

      const roles = Reflect.getMetadata(ROLES_KEY, fn) as
        UserRole[] | undefined;
      const isPublic = Boolean(Reflect.getMetadata(IS_PUBLIC_KEY, fn));
      const writeGuard = Reflect.getMetadata(WRITE_GUARD_KEY, fn) as
        WriteGuardMetadata | undefined;

      // Never coexist @Roles and @WriteGuard; never combine @Public with @Roles
      expect(Boolean(writeGuard && roles && roles.length > 0)).toBe(false);
      expect(Boolean(isPublic && roles && roles.length > 0)).toBe(false);

      if (writeMethods.has(method)) {
        expect(Boolean((roles && roles.length > 0) || writeGuard)).toBe(true);
      }
      if (writeGuard?.scope === "token") {
        expect(isPublic).toBe(true);
        expect(writeGuard.reason?.trim().length).toBeGreaterThan(0);
      }
    }

    expect(routes.sort()).toEqual([
      "createPolicy",
      "deletePolicy",
      "getPolicy",
      "listAuditEvents",
      "listPolicies",
      "reportAuditEvent",
      "resolveEffectivePolicy",
      "updatePolicy",
    ]);
  });
});
