import { HttpStatus, NotFoundException } from "@nestjs/common";
import type { DataSource } from "typeorm";
import { ErrorCode } from "../../../../common/errors/error-codes";
import type {
  ApiKeyUser,
  AuthUser,
} from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import { CredentialImpactController } from "../credential-impact.controller";
import {
  CredentialImpactService,
  type CredentialImpactViewer,
} from "../credential-impact.service";

const NOW = new Date("2026-08-01T12:00:00.000Z");
const CRED_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_CRED_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const EMP_FINANCE_ID = "11111111-1111-4111-8111-111111111111";
const EMP_OPS_ID = "22222222-2222-4222-8222-222222222222";
const GRANT_1_ID = "10000000-0000-4000-8000-000000000001";
const GRANT_2_ID = "10000000-0000-4000-8000-000000000002";
const MCP_1_ID = "30000000-0000-4000-8000-000000000001";
const MCP_2_ID = "30000000-0000-4000-8000-000000000002";

const OWNER: CredentialImpactViewer = {
  userId: 101,
  role: UserRole.USER,
};

const OTHER_USER: CredentialImpactViewer = {
  userId: 202,
  role: UserRole.USER,
};

const ADMIN: CredentialImpactViewer = {
  userId: 1,
  role: UserRole.ADMIN,
};

interface QueryCall {
  sql: string;
  params: unknown[];
}

interface FakeDbOptions {
  credential?: Record<string, unknown> | null;
  envBindings?: Array<Record<string, unknown>> | Error;
  activeGrants?: Array<Record<string, unknown>> | Error;
  mcpServers?: Array<Record<string, unknown>> | Error;
}

function makeFakeDataSource(opts: FakeDbOptions = {}) {
  const calls: QueryCall[] = [];
  const defaultCred =
    opts.credential === undefined
      ? {
          id: CRED_ID,
          userId: OWNER.userId,
          providerKey: "jira",
          label: "prod-bot",
          kind: "api_key",
          expiresAt: new Date("2026-12-31T00:00:00.000Z"),
          refreshState: "ok",
          revokedAt: null,
        }
      : opts.credential;

  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });

    if (sql.includes('FROM "user_credentials"')) {
      return defaultCred ? [defaultCred] : [];
    }

    if (sql.includes('FROM "employee_env_bindings"')) {
      if (opts.envBindings instanceof Error) throw opts.envBindings;
      return opts.envBindings ?? [];
    }

    if (sql.includes('FROM "credential_grants"')) {
      if (opts.activeGrants instanceof Error) throw opts.activeGrants;
      return opts.activeGrants ?? [];
    }

    if (sql.includes('FROM "mcp_client_servers"')) {
      if (opts.mcpServers instanceof Error) throw opts.mcpServers;
      return opts.mcpServers ?? [];
    }

    throw new Error(`Unexpected SQL query in test: ${sql}`);
  });

  return {
    dataSource: { query } as unknown as DataSource,
    calls,
    query,
  };
}

describe("CredentialImpactService", () => {
  it("returns riskLevel=none for an unreferenced active credential and never selects payloadEnc", async () => {
    const { dataSource, calls } = makeFakeDataSource();
    const service = new CredentialImpactService(dataSource);

    const result = await service.getImpact(CRED_ID, OWNER, NOW);

    expect(result).toEqual({
      credentialId: CRED_ID,
      name: "jira/prod-bot",
      kind: "api_key",
      status: "active",
      expiresAt: "2026-12-31T00:00:00.000Z",
      riskLevel: "none",
      totalReferences: 0,
      employeeEnvBindings: [],
      activeGrants: [],
      mcpServers: [],
      checklistZh: expect.any(Array),
      checklistEn: expect.any(Array),
      degradedSections: [],
    });

    expect(result.checklistZh.length).toBeGreaterThan(0);
    expect(result.checklistZh.length).toBe(result.checklistEn.length);

    expect(calls).toHaveLength(4);
    for (const call of calls) {
      expect(call.sql.toLowerCase()).not.toContain("payloadenc");
      expect(call.sql).toContain("$1");
      expect(call.params[0]).toBe(CRED_ID);
    }
  });

  it("classifies disabled-only references as riskLevel=low", async () => {
    const { dataSource } = makeFakeDataSource({
      envBindings: [
        {
          employeeId: EMP_FINANCE_ID,
          employeeName: "财务助手",
          envKey: "JIRA_API_TOKEN",
          enabled: false,
        },
      ],
      mcpServers: [
        {
          serverId: MCP_1_ID,
          name: "Legacy Jira MCP",
          enabled: false,
        },
      ],
    });
    const service = new CredentialImpactService(dataSource);

    const result = await service.getImpact(CRED_ID, OWNER, NOW);

    expect(result.riskLevel).toBe("low");
    expect(result.totalReferences).toBe(2);
    expect(result.employeeEnvBindings).toEqual([
      {
        employeeId: EMP_FINANCE_ID,
        employeeName: "财务助手",
        envKey: "JIRA_API_TOKEN",
        enabled: false,
      },
    ]);
    expect(result.mcpServers).toEqual([
      {
        serverId: MCP_1_ID,
        name: "Legacy Jira MCP",
        enabled: false,
      },
    ]);
    expect(result.checklistZh.length).toBe(result.checklistEn.length);
  });

  it("classifies a single live consumer as riskLevel=medium", async () => {
    const { dataSource } = makeFakeDataSource({
      activeGrants: [
        {
          grantId: GRANT_1_ID,
          subjectKind: "employee",
          subjectId: EMP_OPS_ID,
          employeeName: "运维巡检员",
          expiresAt: "2026-09-01T00:00:00.000Z",
        },
      ],
    });
    const service = new CredentialImpactService(dataSource);

    const result = await service.getImpact(CRED_ID, OWNER, NOW);

    expect(result.riskLevel).toBe("medium");
    expect(result.totalReferences).toBe(1);
    expect(result.activeGrants).toEqual([
      {
        grantId: GRANT_1_ID,
        employeeId: EMP_OPS_ID,
        employeeName: "运维巡检员",
        expiresAt: "2026-09-01T00:00:00.000Z",
      },
    ]);
  });

  it("classifies multi-surface live blast radius as riskLevel=high and preserves all references", async () => {
    const { dataSource } = makeFakeDataSource({
      envBindings: [
        {
          employeeId: EMP_FINANCE_ID,
          employeeName: "财务助手",
          envKey: "ERP_TOKEN",
          enabled: true,
        },
      ],
      activeGrants: [
        {
          grantId: GRANT_1_ID,
          subjectKind: "employee",
          subjectId: EMP_OPS_ID,
          employeeName: "运维巡检员",
          expiresAt: null,
        },
        {
          grantId: GRANT_2_ID,
          subjectKind: "user",
          subjectId: "42",
          employeeName: null,
          expiresAt: "2026-10-01T00:00:00.000Z",
        },
      ],
      mcpServers: [
        {
          serverId: MCP_1_ID,
          name: "Prod ERP MCP",
          enabled: true,
        },
        {
          serverId: MCP_2_ID,
          name: "Backup ERP MCP",
          enabled: false,
        },
      ],
    });
    const service = new CredentialImpactService(dataSource);

    const result = await service.getImpact(CRED_ID, ADMIN, NOW);

    expect(result.riskLevel).toBe("high");
    expect(result.totalReferences).toBe(5);
    expect(result.activeGrants).toEqual([
      {
        grantId: GRANT_1_ID,
        employeeId: EMP_OPS_ID,
        employeeName: "运维巡检员",
        expiresAt: null,
      },
      {
        grantId: GRANT_2_ID,
        employeeId: "42",
        employeeName: "user:42",
        expiresAt: "2026-10-01T00:00:00.000Z",
      },
    ]);
    expect(result.degradedSections).toEqual([]);
    expect(result.checklistZh.length).toBeGreaterThanOrEqual(4);
    expect(result.checklistZh.length).toBe(result.checklistEn.length);
  });

  it("derives revoked, expired, and refresh_failed credential statuses accurately", async () => {
    const revokedDs = makeFakeDataSource({
      credential: {
        id: CRED_ID,
        userId: OWNER.userId,
        providerKey: "openai",
        label: "default",
        kind: "api_key",
        expiresAt: null,
        refreshState: "none",
        revokedAt: new Date("2026-07-01T00:00:00.000Z"),
      },
    });
    const revoked = await new CredentialImpactService(
      revokedDs.dataSource,
    ).getImpact(CRED_ID, OWNER, NOW);
    expect(revoked.status).toBe("revoked");

    const expiredDs = makeFakeDataSource({
      credential: {
        id: CRED_ID,
        userId: OWNER.userId,
        providerKey: "github",
        label: "ci",
        kind: "oauth2",
        expiresAt: new Date("2026-07-15T00:00:00.000Z"),
        refreshState: "ok",
        revokedAt: null,
      },
    });
    const expired = await new CredentialImpactService(
      expiredDs.dataSource,
    ).getImpact(CRED_ID, OWNER, NOW);
    expect(expired.status).toBe("expired");

    const failedDs = makeFakeDataSource({
      credential: {
        id: CRED_ID,
        userId: OWNER.userId,
        providerKey: "slack",
        label: "ops",
        kind: "oauth2",
        expiresAt: new Date("2026-12-01T00:00:00.000Z"),
        refreshState: "failed",
        revokedAt: null,
      },
    });
    const failed = await new CredentialImpactService(
      failedDs.dataSource,
    ).getImpact(CRED_ID, OWNER, NOW);
    expect(failed.status).toBe("refresh_failed");
  });

  it("enforces owner-or-ADMIN authorization and returns same-shape 404 without fan-out queries", async () => {
    const unauthorizedDb = makeFakeDataSource();
    const unauthorizedSvc = new CredentialImpactService(
      unauthorizedDb.dataSource,
    );

    let unauthorizedErr: unknown;
    try {
      await unauthorizedSvc.getImpact(CRED_ID, OTHER_USER, NOW);
    } catch (err) {
      unauthorizedErr = err;
    }
    expect(unauthorizedErr).toBeInstanceOf(NotFoundException);
    expect((unauthorizedErr as NotFoundException).getStatus()).toBe(
      HttpStatus.NOT_FOUND,
    );
    expect((unauthorizedErr as NotFoundException).message).toBe("凭据不存在");
    // 越权必须在扇出前截断：只允许执行 1 次主凭据元数据查询
    expect(unauthorizedDb.calls).toHaveLength(1);

    const missingDb = makeFakeDataSource({ credential: null });
    const missingSvc = new CredentialImpactService(missingDb.dataSource);
    let missingErr: unknown;
    try {
      await missingSvc.getImpact(OTHER_CRED_ID, ADMIN, NOW);
    } catch (err) {
      missingErr = err;
    }
    expect(missingErr).toBeInstanceOf(NotFoundException);
    expect((missingErr as NotFoundException).getStatus()).toBe(
      HttpStatus.NOT_FOUND,
    );
    expect((missingErr as NotFoundException).message).toBe(
      (unauthorizedErr as NotFoundException).message,
    );

    const invalidIdDb = makeFakeDataSource();
    const invalidIdSvc = new CredentialImpactService(invalidIdDb.dataSource);
    await expect(
      invalidIdSvc.getImpact("not-a-uuid", ADMIN, NOW),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(invalidIdDb.calls).toHaveLength(0);
  });

  it("degrades fail-open via Promise.allSettled when downstream tables fail", async () => {
    const { dataSource } = makeFakeDataSource({
      envBindings: [
        {
          employeeId: EMP_FINANCE_ID,
          employeeName: "财务助手",
          envKey: "ERP_TOKEN",
          enabled: false,
        },
      ],
      activeGrants: new Error("relation credential_grants temporarily locked"),
      mcpServers: new Error("mcp_client_servers query timeout"),
    });
    const service = new CredentialImpactService(dataSource);

    const result = await service.getImpact(CRED_ID, OWNER, NOW);

    expect(result.degradedSections).toEqual(["active_grants", "mcp_servers"]);
    expect(result.employeeEnvBindings).toHaveLength(1);
    expect(result.activeGrants).toEqual([]);
    expect(result.mcpServers).toEqual([]);
    // 局部降级时不能报 low/none，至少提升到 medium 提示核查
    expect(result.riskLevel).toBe("medium");
    expect(result.checklistZh[0]).toContain("active_grants");
    expect(result.checklistZh[0]).toContain("mcp_servers");
    expect(result.checklistEn[0]).toContain("active_grants");
    expect(result.checklistEn[0]).toContain("mcp_servers");
  });
});

describe("CredentialImpactController", () => {
  it("rejects API Key principals and missing users with JWT-only error codes", async () => {
    const impactService = {
      getImpact: jest.fn(),
    } as unknown as CredentialImpactService;
    const controller = new CredentialImpactController(impactService);

    const apiKeyUser: ApiKeyUser = {
      type: "apiKey",
      userId: 101,
      keyPrefix: "acf_1234",
      apiKeyId: 7,
      scope: "manage",
    };

    await expect(
      controller.getImpact(CRED_ID, apiKeyUser),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.API_KEY_JWT_ONLY_SURFACE,
    });

    await expect(
      controller.getImpact(CRED_ID, undefined),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.INVALID_CREDENTIALS,
    });

    expect(impactService.getImpact).not.toHaveBeenCalled();
  });

  it("delegates authenticated JWT user to CredentialImpactService.getImpact", async () => {
    const expected = {
      credentialId: CRED_ID,
      name: "jira/prod-bot",
      kind: "api_key",
      status: "active",
      expiresAt: null,
      riskLevel: "none",
      totalReferences: 0,
      employeeEnvBindings: [],
      activeGrants: [],
      mcpServers: [],
      checklistZh: ["safe"],
      checklistEn: ["safe"],
      degradedSections: [],
    };
    const impactService = {
      getImpact: jest.fn().mockResolvedValue(expected),
    } as unknown as CredentialImpactService;
    const controller = new CredentialImpactController(impactService);

    const jwtUser: AuthUser = {
      id: 101,
      username: "alice",
      email: "alice@example.com",
      role: UserRole.USER,
      isActive: true,
    };

    const res = await controller.getImpact(CRED_ID, jwtUser);

    expect(res).toBe(expected);
    expect(impactService.getImpact).toHaveBeenCalledWith(CRED_ID, {
      userId: 101,
      role: UserRole.USER,
    });
  });
});
