import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { Repository } from "typeorm";

import { ErrorCode } from "../../../../common/errors/error-codes";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import type {
  AuditLogPayload,
  AuditService,
} from "../../../audit/audit.service";
import type { ProjectMember } from "../../../project/entities/project-member.entity";
import type { CredentialGrant } from "../../../user-credentials/entities/credential-grant.entity";
import type { UserCredential } from "../../../user-credentials/entities/user-credential.entity";
import { UserRole } from "../../../users/entities/user.entity";
import type { Employee } from "../../entities/employee.entity";
import { EmployeeEnvBindingsService } from "../employee-env-bindings.service";
import type { EmployeeEnvBinding } from "../entities/employee-env-binding.entity";
import {
  detectSuspectedSecretInPlainConfig,
  validateEnvKey,
} from "../env-binding.validation";

const EMP_ID = "11111111-1111-4111-8111-111111111111";
const PROJ_ID = "22222222-2222-4222-8222-222222222222";
const CRED_ACTIVE_ID = "33333333-3333-4333-8333-333333333333";
const CRED_REVOKED_ID = "44444444-4444-4444-8444-444444444444";
const CRED_EXPIRED_ID = "55555555-5555-4555-8555-555555555555";

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const MANAGER: AuthUser = {
  id: 10,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const OUTSIDER: AuthUser = {
  id: 99,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};

function makeHarness() {
  const bindings: EmployeeEnvBinding[] = [];
  let seq = 1;

  const employees = new Map<string, Employee>([
    [
      EMP_ID,
      {
        id: EMP_ID,
        projectId: PROJ_ID,
        name: "财务小美",
        title: "财务专员",
        avatar: null,
        managerId: null,
        grade: "L1",
        currentVersionId: null,
        status: "published",
        createdBy: "owner-other",
        publishedBy: "admin",
        publishedAt: new Date(),
        hiredAt: null,
        regularizedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        versions: [],
      } as Employee,
    ],
  ]);

  const credentials = new Map<string, UserCredential>([
    [
      CRED_ACTIVE_ID,
      {
        id: CRED_ACTIVE_ID,
        userId: ADMIN.id,
        providerKey: "erp",
        label: "财务报表专用令牌",
        kind: "api_key",
        scopes: ["reports:read"],
        expiresAt: new Date(Date.now() + 86_400_000),
        refreshState: "none",
        version: 2,
        refreshLeaseUntil: null,
        refreshAttemptedAt: null,
        refreshLastError: null,
        revokedAt: null,
        revokeReason: null,
        lastUsedAt: null,
        createdBy: "admin",
        createdAt: new Date(),
        updatedAt: new Date(),
      } as UserCredential,
    ],
    [
      CRED_REVOKED_ID,
      {
        id: CRED_REVOKED_ID,
        userId: ADMIN.id,
        providerKey: "jira",
        label: "已撤销凭据",
        kind: "api_key",
        scopes: null,
        expiresAt: null,
        refreshState: "none",
        version: 3,
        refreshLeaseUntil: null,
        refreshAttemptedAt: null,
        refreshLastError: null,
        revokedAt: new Date(Date.now() - 60_000),
        revokeReason: "rotated",
        lastUsedAt: null,
        createdBy: "admin",
        createdAt: new Date(),
        updatedAt: new Date(),
      } as UserCredential,
    ],
    [
      CRED_EXPIRED_ID,
      {
        id: CRED_EXPIRED_ID,
        userId: ADMIN.id,
        providerKey: "oauth-svc",
        label: "已过期凭据",
        kind: "oauth2",
        scopes: null,
        expiresAt: new Date(Date.now() - 60_000),
        refreshState: "none",
        version: 1,
        refreshLeaseUntil: null,
        refreshAttemptedAt: null,
        refreshLastError: null,
        revokedAt: null,
        revokeReason: null,
        lastUsedAt: null,
        createdBy: "admin",
        createdAt: new Date(),
        updatedAt: new Date(),
      } as UserCredential,
    ],
  ]);

  const projectMembers: ProjectMember[] = [
    {
      id: "pm-1",
      projectId: PROJ_ID,
      userId: MANAGER.id,
      role: "admin",
      createdAt: new Date(),
    } as ProjectMember,
  ];

  const grants: CredentialGrant[] = [
    {
      id: "cg-1",
      credentialId: CRED_ACTIVE_ID,
      subjectKind: "employee",
      subjectId: EMP_ID,
      allow: ["erp.example.com"],
      expiresAt: null,
      revokedAt: null,
      createdAt: new Date(),
    } as CredentialGrant,
  ];

  const auditLogs: AuditLogPayload[] = [];

  const bindingRepo = {
    find: jest.fn(async (opts?: { where?: Partial<EmployeeEnvBinding> }) => {
      return bindings
        .filter((b) => {
          if (opts?.where?.employeeId && b.employeeId !== opts.where.employeeId)
            return false;
          if (
            opts?.where?.enabled !== undefined &&
            b.enabled !== opts.where.enabled
          )
            return false;
          return true;
        })
        .sort((a, b) => a.envKey.localeCompare(b.envKey));
    }),
    findOne: jest.fn(async (opts: { where: Partial<EmployeeEnvBinding> }) => {
      return (
        bindings.find(
          (b) =>
            b.employeeId === opts.where.employeeId &&
            b.envKey === opts.where.envKey,
        ) ?? null
      );
    }),
    create: jest.fn((data: Partial<EmployeeEnvBinding>) => {
      const now = new Date();
      return {
        id: `00000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`,
        createdAt: now,
        updatedAt: now,
        ...data,
      } as EmployeeEnvBinding;
    }),
    save: jest.fn(async (entity: EmployeeEnvBinding) => {
      const idx = bindings.findIndex((b) => b.id === entity.id);
      entity.updatedAt = new Date();
      if (idx >= 0) {
        bindings[idx] = entity;
      } else {
        bindings.push(entity);
      }
      return entity;
    }),
    delete: jest.fn(async (criteria: { id: string }) => {
      const idx = bindings.findIndex((b) => b.id === criteria.id);
      if (idx >= 0) bindings.splice(idx, 1);
      return { affected: idx >= 0 ? 1 : 0 };
    }),
  } as unknown as Repository<EmployeeEnvBinding>;

  const employeeRepo = {
    findOne: jest.fn(async (opts: { where: { id: string } }) => {
      return employees.get(opts.where.id) ?? null;
    }),
  } as unknown as Repository<Employee>;

  const credentialRepo = {
    findOne: jest.fn(async (opts: { where: { id: string } }) => {
      return credentials.get(opts.where.id) ?? null;
    }),
    find: jest.fn(async (opts: { where: { id: { _value?: string[] } } }) => {
      const ids: string[] = opts?.where?.id?._value ?? [];
      return ids
        .map((id) => credentials.get(id))
        .filter((c): c is UserCredential => Boolean(c));
    }),
  } as unknown as Repository<UserCredential>;

  const credentialGrantRepo = {
    createQueryBuilder: jest.fn(() => {
      let subjectId: string | undefined;
      let ids: string[] = [];
      const qb = {
        addSelect: () => qb,
        where: () => qb,
        andWhere: (sql: string, params?: Record<string, unknown>) => {
          if (params?.employeeId) subjectId = String(params.employeeId);
          if (Array.isArray(params?.ids)) ids = params.ids as string[];
          return qb;
        },
        getMany: async () =>
          grants.filter(
            (g) =>
              g.subjectKind === "employee" &&
              g.subjectId === subjectId &&
              g.revokedAt === null &&
              ids.includes(g.credentialId),
          ),
      };
      return qb;
    }),
  } as unknown as Repository<CredentialGrant>;

  const projectMemberRepo = {
    findOne: jest.fn(
      async (opts: { where: { projectId: string; userId: number } }) => {
        return (
          projectMembers.find(
            (m) =>
              m.projectId === opts.where.projectId &&
              m.userId === opts.where.userId,
          ) ?? null
        );
      },
    ),
  } as unknown as Repository<ProjectMember>;

  const audit = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      auditLogs.push(payload);
    }),
  } as unknown as AuditService;

  const service = new EmployeeEnvBindingsService(
    bindingRepo,
    employeeRepo,
    credentialRepo,
    credentialGrantRepo,
    projectMemberRepo,
    audit,
  );

  return { service, bindings, credentials, auditLogs };
}

describe("env-binding.validation", () => {
  it("严格校验 envKey 格式并拒绝危险系统/平台保留变量", () => {
    expect(validateEnvKey("ERP_API_BASE_URL")).toEqual({
      ok: true,
      envKey: "ERP_API_BASE_URL",
    });
    expect(validateEnvKey("JIRA_PROJECT_KEY")).toEqual({
      ok: true,
      envKey: "JIRA_PROJECT_KEY",
    });

    for (const bad of [
      "a",
      "lower_case",
      "123_NUM",
      "BAD-DASH",
      "PATH",
      "NODE_OPTIONS",
      "LD_PRELOAD",
      "SEC_SECRETS_KEY",
      "AUTOFLOW_PARAM",
      "PYTHONIOENCODING",
      "DYLD_INSERT_LIBRARIES",
    ]) {
      expect(validateEnvKey(bad).ok).toBe(false);
    }
  });

  it("自动拒绝 plain_config 疑似密钥模式并放行正常端点与项目键", () => {
    expect(
      detectSuspectedSecretInPlainConfig(
        "ERP_API_BASE_URL",
        "https://erp.example.com/api/v1",
      ).suspected,
    ).toBe(false);
    expect(
      detectSuspectedSecretInPlainConfig("JIRA_PROJECT_KEY", "FINOPS")
        .suspected,
    ).toBe(false);
    expect(
      detectSuspectedSecretInPlainConfig(
        "OAUTH_TOKEN_URL",
        "https://idp.example.com/oauth/token",
      ).suspected,
    ).toBe(false);

    // 敏感键名强制走 credential_ref
    expect(
      detectSuspectedSecretInPlainConfig("REPORT_API_TOKEN", "short-val")
        .suspected,
    ).toBe(true);
    // 已知厂商前缀
    expect(
      detectSuspectedSecretInPlainConfig(
        "CUSTOM_CFG",
        "sk-proj-abcdefghijklmnopqrstuvwxyz123456",
      ).suspected,
    ).toBe(true);
    // URL 内嵌口令
    expect(
      detectSuspectedSecretInPlainConfig(
        "ERP_API_BASE_URL",
        "https://admin:hunter2@erp.example.com/api",
      ).suspected,
    ).toBe(true);
    // 裸 JWT
    expect(
      detectSuspectedSecretInPlainConfig(
        "CUSTOM_CFG",
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.c2lnbmF0dXJlMTIzNDU2Nzg5MA",
      ).suspected,
    ).toBe(true);
    // 平台 API Key 前缀
    expect(
      detectSuspectedSecretInPlainConfig(
        "CUSTOM_CFG",
        "acf_secretkeyvalue1234567890",
      ).suspected,
    ).toBe(true);
  });
});

describe("EmployeeEnvBindingsService", () => {
  it("支持 plain_config 与 credential_ref 写入、安全视图脱敏与写审计日志", async () => {
    const { service, auditLogs } = makeHarness();

    const plain = await service.upsertBinding(
      EMP_ID,
      {
        envKey: "ERP_API_BASE_URL",
        valueKind: "plain_config",
        plainValue: "https://erp.example.com/api/v1",
        description: "ERP 业务系统基础地址",
      },
      ADMIN,
    );
    expect(plain.valueKind).toBe("plain_config");
    expect(plain.plainValue).toBe("https://erp.example.com/api/v1");
    expect(plain.credential).toBeNull();
    expect(plain.effective).toBe(true);

    const ref = await service.upsertBinding(
      EMP_ID,
      {
        envKey: "REPORT_API_TOKEN",
        valueKind: "credential_ref",
        credentialId: CRED_ACTIVE_ID,
        description: "月报接口令牌",
      },
      ADMIN,
    );
    expect(ref.valueKind).toBe("credential_ref");
    expect(ref.plainValue).toBeNull();
    expect(ref.credential?.label).toBe("财务报表专用令牌");
    expect(ref.credential?.status).toBe("active");
    expect(ref.credential?.valid).toBe(true);
    expect(ref.credential?.ref).toBe(`ref:user_credential:${CRED_ACTIVE_ID}`);

    const list = await service.listForEmployee(EMP_ID, ADMIN);
    expect(list.total).toBe(2);
    expect(
      list.items.find((i) => i.envKey === "REPORT_API_TOKEN")?.plainValue,
    ).toBeNull();
    expect(auditLogs.map((a) => a.action)).toEqual([
      "employee.env_binding.create",
      "employee.env_binding.create",
    ]);
  });

  it("仅允许 ADMIN 或员工管理者写入，越权普通用户被 403 拒绝", async () => {
    const { service } = makeHarness();

    await expect(
      service.upsertBinding(
        EMP_ID,
        {
          envKey: "JIRA_PROJECT_KEY",
          valueKind: "plain_config",
          plainValue: "FIN",
        },
        OUTSIDER,
      ),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.upsertBinding(
        EMP_ID,
        {
          envKey: "JIRA_PROJECT_KEY",
          valueKind: "plain_config",
          plainValue: "FIN",
        },
        OUTSIDER,
      ),
    ).rejects.toMatchObject({ errorCode: ErrorCode.EMPLOYEE_GRANT_MISSING });

    // 疑似密钥在写面直接被 400 拒绝
    await expect(
      service.upsertBinding(
        EMP_ID,
        {
          envKey: "REPORT_API_TOKEN",
          valueKind: "plain_config",
          plainValue: "sk-proj-abcdefghijklmnopqrstuvwxyz123456",
        },
        ADMIN,
      ),
    ).rejects.toThrow(BadRequestException);

    // 危险系统变量被 400 拒绝
    await expect(
      service.upsertBinding(
        EMP_ID,
        {
          envKey: "LD_PRELOAD",
          valueKind: "plain_config",
          plainValue: "/tmp/evil.so",
        },
        ADMIN,
      ),
    ).rejects.toThrow(BadRequestException);

    // 项目 admin 可写
    const ok = await service.upsertBinding(
      EMP_ID,
      {
        envKey: "JIRA_PROJECT_KEY",
        valueKind: "plain_config",
        plainValue: "FIN",
      },
      MANAGER,
    );
    expect(ok.createdBy).toBe(MANAGER.id);
  });

  it("拒绝绑定已撤销/已过期/不存在的凭据（422 RELATED_RESOURCE_NOT_FOUND）", async () => {
    const { service } = makeHarness();

    for (const credentialId of [
      CRED_REVOKED_ID,
      CRED_EXPIRED_ID,
      "99999999-9999-4999-8999-999999999999",
    ]) {
      await expect(
        service.upsertBinding(
          EMP_ID,
          {
            envKey: "REPORT_API_TOKEN",
            valueKind: "credential_ref",
            credentialId,
          },
          ADMIN,
        ),
      ).rejects.toThrow(UnprocessableEntityException);
    }
  });

  it("resolveSafeSummaryForPrompt 仅输出可用键名与描述，不含任何配置值或凭据信息", async () => {
    const { service } = makeHarness();

    await service.upsertBinding(
      EMP_ID,
      {
        envKey: "ERP_API_BASE_URL",
        valueKind: "plain_config",
        plainValue: "https://erp.example.com/api/v1",
        description: "ERP 端点",
      },
      ADMIN,
    );
    await service.upsertBinding(
      EMP_ID,
      {
        envKey: "REPORT_API_TOKEN",
        valueKind: "credential_ref",
        credentialId: CRED_ACTIVE_ID,
        description: "月报凭据",
      },
      ADMIN,
    );
    await service.upsertBinding(
      EMP_ID,
      {
        envKey: "DISABLED_KEY",
        valueKind: "plain_config",
        plainValue: "ignored",
        enabled: false,
      },
      ADMIN,
    );

    const summary = await service.resolveSafeSummaryForPrompt(EMP_ID);
    expect(summary.keys).toEqual([
      {
        envKey: "ERP_API_BASE_URL",
        valueKind: "plain_config",
        description: "ERP 端点",
      },
      {
        envKey: "REPORT_API_TOKEN",
        valueKind: "credential_ref",
        description: "月报凭据",
      },
    ]);
    expect(summary.promptBlock).toContain("ERP_API_BASE_URL");
    expect(summary.promptBlock).toContain("REPORT_API_TOKEN");
    expect(summary.promptBlock).not.toContain("https://erp.example.com");
    expect(summary.promptBlock).not.toContain(CRED_ACTIVE_ID);
    expect(summary.promptBlock).not.toContain("DISABLED_KEY");
  });

  it("resolveRuntimeEnv 在凭据撤销后即刻自动跳过并写入审计警告", async () => {
    const { service, credentials, auditLogs } = makeHarness();

    await service.upsertBinding(
      EMP_ID,
      {
        envKey: "ERP_API_BASE_URL",
        valueKind: "plain_config",
        plainValue: "https://erp.example.com/api/v1",
      },
      ADMIN,
    );
    await service.upsertBinding(
      EMP_ID,
      {
        envKey: "REPORT_API_TOKEN",
        valueKind: "credential_ref",
        credentialId: CRED_ACTIVE_ID,
      },
      ADMIN,
    );

    const beforeRevoke = await service.resolveRuntimeEnv(EMP_ID);
    expect(beforeRevoke.plainEnv).toEqual({
      ERP_API_BASE_URL: "https://erp.example.com/api/v1",
    });
    expect(beforeRevoke.credentialRefs.REPORT_API_TOKEN).toMatchObject({
      credentialId: CRED_ACTIVE_ID,
      ref: `ref:user_credential:${CRED_ACTIVE_ID}`,
      hasEmployeeGrant: true,
    });
    expect(beforeRevoke.skipped).toEqual([]);

    // 模拟凭据被撤销 → 立即失效
    credentials.get(CRED_ACTIVE_ID)!.revokedAt = new Date();

    const afterRevoke = await service.resolveRuntimeEnv(EMP_ID);
    expect(afterRevoke.credentialRefs.REPORT_API_TOKEN).toBeUndefined();
    expect(afterRevoke.skipped).toEqual([
      {
        envKey: "REPORT_API_TOKEN",
        credentialId: CRED_ACTIVE_ID,
        reason: "revoked",
      },
    ]);
    expect(
      auditLogs.some(
        (a) =>
          a.action === "employee.env_binding.runtime_credential_skipped" &&
          a.detail?.reason === "revoked",
      ),
    ).toBe(true);

    // 读面同样即刻反映 revoked / valid=false / effective=false
    const listAfter = await service.listForEmployee(EMP_ID, ADMIN);
    const refView = listAfter.items.find(
      (i) => i.envKey === "REPORT_API_TOKEN",
    );
    expect(refView?.credential?.status).toBe("revoked");
    expect(refView?.credential?.valid).toBe(false);
    expect(refView?.effective).toBe(false);
  });

  it("removeBinding 正常删除并记录审计日志，不存在时返回 404", async () => {
    const { service, auditLogs } = makeHarness();

    await service.upsertBinding(
      EMP_ID,
      {
        envKey: "JIRA_PROJECT_KEY",
        valueKind: "plain_config",
        plainValue: "OPS",
      },
      ADMIN,
    );

    const removed = await service.removeBinding(
      EMP_ID,
      "JIRA_PROJECT_KEY",
      ADMIN,
    );
    expect(removed).toEqual({
      employeeId: EMP_ID,
      envKey: "JIRA_PROJECT_KEY",
      removed: true,
    });
    expect(
      auditLogs.some((a) => a.action === "employee.env_binding.remove"),
    ).toBe(true);

    await expect(
      service.removeBinding(EMP_ID, "JIRA_PROJECT_KEY", ADMIN),
    ).rejects.toThrow(NotFoundException);
  });
});
