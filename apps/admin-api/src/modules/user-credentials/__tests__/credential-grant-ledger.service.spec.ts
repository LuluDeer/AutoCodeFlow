import { FindOperator } from "typeorm";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  hasOwnershipAssertion,
  runOwnershipScope,
} from "../../../common/guards/ownership-assertion.store";
import type { ApiKeyUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  CredentialGrantLedgerService,
  type CredentialLedgerViewer,
} from "../credential-grant-ledger.service";
import { UserCredentialsLedgerController } from "../user-credentials.controller";

type Row = Record<string, any>;

const NOW = new Date("2026-06-15T12:00:00.000Z");
const DAY = 86_400_000;
const daysFromNow = (d: number) => new Date(NOW.getTime() + d * DAY);

const EMP_FINANCE_ID = "11111111-1111-4111-8111-111111111111";
const EMP_OPS_ID = "22222222-2222-4222-8222-222222222222";
const CRED_A_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CRED_B_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CRED_C_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const GRANT_1_ID = "10000000-0000-4000-8000-000000000001";
const GRANT_2_ID = "10000000-0000-4000-8000-000000000002";
const GRANT_3_ID = "10000000-0000-4000-8000-000000000003";
const GRANT_4_ID = "10000000-0000-4000-8000-000000000004";
const GRANT_OTHER_ID = "10000000-0000-4000-8000-000000000099";

const USER_1: CredentialLedgerViewer = {
  userId: 101,
  role: UserRole.USER,
  username: "alice",
  ip: "10.0.0.1",
};

const USER_2: CredentialLedgerViewer = {
  userId: 202,
  role: UserRole.USER,
  username: "bob",
  ip: "10.0.0.2",
};

const ADMIN: CredentialLedgerViewer = {
  userId: 1,
  role: UserRole.ADMIN,
  username: "secadmin",
  ip: "10.0.0.9",
};

function matchesWhere(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([field, cond]) => {
    if (cond instanceof FindOperator) {
      if (cond.type === "isNull") {
        return row[field] === null || row[field] === undefined;
      }
      if (cond.type === "in") {
        return (cond.value as unknown[]).includes(row[field]);
      }
      throw new Error(`Unsupported FindOperator: ${cond.type}`);
    }
    return row[field] === cond;
  });
}

function makeFakeRepo(initial: Row[]) {
  const rows: Row[] = initial.map((r) => ({ ...r }));

  const createQueryBuilder = () => {
    const preds: Array<(r: Row) => boolean> = [];
    const qb: any = {
      addSelect: () => qb,
      orderBy: () => qb,
      addOrderBy: () => qb,
      where: (sql: string, params: Row = {}) => {
        const eq = /\w+\.(\w+)\s*=\s*:(\w+)/.exec(sql);
        if (eq) {
          const [, col, p] = eq;
          preds.push((r) => r[col] === params[p]);
          return qb;
        }
        const inOp = /\w+\.(\w+)\s+IN\s*\(:\.\.\.(\w+)\)/i.exec(sql);
        if (inOp) {
          const [, col, p] = inOp;
          const list = params[p] as unknown[];
          preds.push((r) => list.includes(r[col]));
          return qb;
        }
        throw new Error(`Unsupported QB where: ${sql}`);
      },
      getMany: async () => rows.filter((r) => preds.every((fn) => fn(r))),
      getOne: async () => rows.find((r) => preds.every((fn) => fn(r))) ?? null,
    };
    return qb;
  };

  return {
    rows,
    createQueryBuilder,
    findOne: async (opts: { where: Row }) =>
      rows.find((r) => matchesWhere(r, opts.where)) ?? null,
    find: async (opts: { where?: Row }) =>
      rows.filter((r) => matchesWhere(r, opts.where)),
    update: async (where: Row, patch: Row) => {
      let affected = 0;
      for (const row of rows) {
        if (matchesWhere(row, where)) {
          Object.assign(row, patch);
          affected += 1;
        }
      }
      return { affected };
    },
  };
}

function buildFixture() {
  const credRepo = makeFakeRepo([
    {
      id: CRED_A_ID,
      userId: USER_1.userId,
      providerKey: "jira",
      label: "生产账号",
      kind: "api_key",
      payloadEnc: { apiKey: "enc:v1:SUPER_SECRET_RAW_TOKEN" },
      scopes: ["read:issue"],
      expiresAt: daysFromNow(20),
      refreshState: "none",
      version: 1,
      revokedAt: null,
      revokeReason: null,
      lastUsedAt: daysFromNow(-1),
      createdBy: "alice",
      createdAt: daysFromNow(-100), // >90 天未轮换
      updatedAt: daysFromNow(-2), // lastUsedAt 可能刷新过 updatedAt，但 version=1 仍算超期未轮换
    },
    {
      id: CRED_B_ID,
      userId: USER_1.userId,
      providerKey: "github",
      label: "CI 令牌",
      kind: "oauth2",
      payloadEnc: { accessToken: "enc:v1:GH_SECRET_123" },
      scopes: null,
      expiresAt: daysFromNow(60),
      refreshState: "ok",
      version: 3,
      revokedAt: null,
      revokeReason: null,
      lastUsedAt: null,
      createdBy: "alice",
      createdAt: daysFromNow(-120),
      updatedAt: daysFromNow(-10), // 10 天前已轮换，不超期
    },
    {
      id: CRED_C_ID,
      userId: USER_2.userId,
      providerKey: "smtp",
      label: "财务发信",
      kind: "basic",
      payloadEnc: {
        username: "enc:v1:BOB_MAIL",
        password: "enc:v1:BOB_PASS",
      },
      scopes: null,
      expiresAt: daysFromNow(5),
      refreshState: "none",
      version: 1,
      revokedAt: null,
      revokeReason: null,
      lastUsedAt: daysFromNow(-3),
      createdBy: "bob",
      createdAt: daysFromNow(-15),
      updatedAt: daysFromNow(-15),
    },
  ]);

  const grantRepo = makeFakeRepo([
    {
      id: GRANT_1_ID,
      credentialId: CRED_A_ID,
      subjectKind: "employee",
      subjectId: EMP_FINANCE_ID,
      allow: ["jira.acme.com"],
      expiresAt: daysFromNow(5), // 7 天内临期（早于凭据的 20 天）
      revokedAt: null,
      createdAt: daysFromNow(-30),
    },
    {
      id: GRANT_2_ID,
      credentialId: CRED_A_ID,
      subjectKind: "employee",
      subjectId: EMP_OPS_ID,
      allow: ["jira.acme.com", "api.jira.acme.com"],
      expiresAt: null, // 继承凭据 20 天到期（30 天内临期）
      revokedAt: null,
      createdAt: daysFromNow(-20),
    },
    {
      id: GRANT_3_ID,
      credentialId: CRED_B_ID,
      subjectKind: "agent_session",
      subjectId: "33333333-3333-4333-8333-333333333333",
      allow: ["api.github.com"],
      expiresAt: daysFromNow(-2), // 已过期
      revokedAt: null,
      createdAt: daysFromNow(-40),
    },
    {
      id: GRANT_4_ID,
      credentialId: CRED_B_ID,
      subjectKind: "employee",
      subjectId: EMP_FINANCE_ID,
      allow: ["api.github.com"],
      expiresAt: daysFromNow(45),
      revokedAt: daysFromNow(-1), // 已撤销
      createdAt: daysFromNow(-10),
    },
    {
      id: GRANT_OTHER_ID,
      credentialId: CRED_C_ID,
      subjectKind: "employee",
      subjectId: EMP_FINANCE_ID,
      allow: ["smtp.acme.com:587"],
      expiresAt: daysFromNow(10), // 凭据 5 天后过期 -> 生效截止应为 5 天
      revokedAt: null,
      createdAt: daysFromNow(-5),
    },
  ]);

  const employeeRepo = makeFakeRepo([
    { id: EMP_FINANCE_ID, name: "财务小美" },
    { id: EMP_OPS_ID, name: "运维值班员" },
  ]);

  const audit = { log: jest.fn<Promise<void>, [Row]>(async () => undefined) };

  const service = new CredentialGrantLedgerService(
    credRepo as any,
    grantRepo as any,
    audit as any,
    employeeRepo as any,
  );

  return { service, credRepo, grantRepo, employeeRepo, audit };
}

describe("CredentialGrantLedgerService", () => {
  it("普通用户仅可见本人凭据授权台账，且永不泄露明文或 enc:v1 密文", async () => {
    const { service } = buildFixture();
    const res = await service.getGrantLedger(USER_1, undefined, NOW);

    expect(res.total).toBe(4);
    expect(res.items.map((i) => i.grantId)).not.toContain(GRANT_OTHER_ID);

    const g1 = res.items.find((i) => i.grantId === GRANT_1_ID)!;
    expect(g1).toMatchObject({
      grantId: GRANT_1_ID,
      credentialId: CRED_A_ID,
      credentialName: "jira/生产账号",
      credentialKind: "api_key",
      version: 1,
      maskedPreview: "apiKey: ******",
      granteeType: "employee",
      granteeId: EMP_FINANCE_ID,
      granteeName: "财务小美",
      hostAllowlist: ["jira.acme.com"],
      daysUntilExpiry: 5,
      expiryState: "expiring_soon",
      rotationOverdue: true,
    });

    const serialized = JSON.stringify(res);
    expect(serialized).not.toContain("SUPER_SECRET_RAW_TOKEN");
    expect(serialized).not.toContain("enc:v1:");

    expect(res.summary).toEqual({
      totalCredentials: 2,
      totalActiveGrants: 2,
      expiringIn7Days: 1,
      expiringIn30Days: 2,
      expiredGrants: 1,
      rotationOverdueCount: 1,
    });
  });

  it("ADMIN 可看全局台账，且生效截止取凭据与授权两者中更早的时间", async () => {
    const { service } = buildFixture();
    const res = await service.getGrantLedger(ADMIN, undefined, NOW);

    expect(res.total).toBe(5);
    const other = res.items.find((i) => i.grantId === GRANT_OTHER_ID)!;
    expect(other.ownerUserId).toBe(USER_2.userId);
    expect(other.credentialName).toBe("smtp/财务发信");
    expect(other.daysUntilExpiry).toBe(5); // CRED_C 5 天到期 < GRANT_OTHER 10 天到期
    expect(other.expiryState).toBe("expiring_soon");
    expect(other.granteeName).toBe("财务小美");

    expect(res.summary).toEqual({
      totalCredentials: 3,
      totalActiveGrants: 3,
      expiringIn7Days: 2,
      expiringIn30Days: 3,
      expiredGrants: 1,
      rotationOverdueCount: 1,
    });
  });

  it("支持按 employeeId / status / expiringWithinDays / search 组合筛选", async () => {
    const { service } = buildFixture();

    const byEmp = await service.getGrantLedger(
      ADMIN,
      { employeeId: EMP_OPS_ID },
      NOW,
    );
    expect(byEmp.items.map((i) => i.grantId)).toEqual([GRANT_2_ID]);

    const byStatus = await service.getGrantLedger(
      ADMIN,
      { status: "expired" },
      NOW,
    );
    expect(byStatus.items.map((i) => i.grantId)).toEqual([GRANT_3_ID]);

    const byDays = await service.getGrantLedger(
      ADMIN,
      { expiringWithinDays: 7 },
      NOW,
    );
    expect(byDays.items.map((i) => i.grantId).sort()).toEqual(
      [GRANT_1_ID, GRANT_OTHER_ID].sort(),
    );

    const bySearch = await service.getGrantLedger(
      ADMIN,
      { search: "smtp.acme.com" },
      NOW,
    );
    expect(bySearch.items.map((i) => i.grantId)).toEqual([GRANT_OTHER_ID]);

    const byEmpName = await service.getGrantLedger(
      ADMIN,
      { search: "运维值班员" },
      NOW,
    );
    expect(byEmpName.items.map((i) => i.grantId)).toEqual([GRANT_2_ID]);
  });

  it("getExpiringAlerts 返回窗口内临期凭据、临期授权与超期未轮换凭据，并遵守作用域边界", async () => {
    const { service } = buildFixture();

    const adminAlerts = await service.getExpiringAlerts(ADMIN, 14, NOW);
    expect(adminAlerts.withinDays).toBe(14);
    expect(adminAlerts.credentials.map((c) => c.credentialId)).toEqual([
      CRED_C_ID,
    ]);
    expect(adminAlerts.credentials[0].severity).toBe("high");
    expect(adminAlerts.grants.map((g) => g.grantId).sort()).toEqual(
      [GRANT_1_ID, GRANT_OTHER_ID].sort(),
    );
    expect(
      adminAlerts.rotationOverdueCredentials.map((c) => c.credentialId),
    ).toEqual([CRED_A_ID]);

    const userAlerts = await service.getExpiringAlerts(USER_1, 14, NOW);
    expect(userAlerts.credentials).toEqual([]);
    expect(userAlerts.grants.map((g) => g.grantId)).toEqual([GRANT_1_ID]);
    expect(
      userAlerts.rotationOverdueCredentials.map((c) => c.credentialId),
    ).toEqual([CRED_A_ID]);
  });

  it("revokeGrantById：属主撤销写审计并落 ownership 证据，重复撤销幂等不重复写审计", async () => {
    const { service, audit } = buildFixture();

    let asserted = false;
    const first = await runOwnershipScope(async () => {
      const result = await service.revokeGrantById(
        USER_1,
        GRANT_1_ID,
        "员工离职 Bearer sk-secret-1234567890",
      );
      asserted = hasOwnershipAssertion("credential", "write");
      return result;
    });

    expect(asserted).toBe(true);
    expect(first.revoked).toBe(true);
    expect(first.alreadyRevoked).toBe(false);
    expect(audit.log).toHaveBeenCalledTimes(1);
    const auditPayload = audit.log.mock.calls[0]?.[0];
    expect(auditPayload).toBeDefined();
    expect(auditPayload?.action).toBe("credential.grant.revoke");
    expect(auditPayload?.detail.revokedByAdmin).toBe(false);
    expect(String(auditPayload?.detail.reason)).not.toContain(
      "sk-secret-1234567890",
    );

    const second = await service.revokeGrantById(USER_1, GRANT_1_ID);
    expect(second.revoked).toBe(true);
    expect(second.alreadyRevoked).toBe(true);
    expect(audit.log).toHaveBeenCalledTimes(1);
  });

  it("revokeGrantById：非属主普通用户越权撤销与不存在同形 422/404；ADMIN 可跨属主撤销", async () => {
    const { service, audit } = buildFixture();

    await expect(
      service.revokeGrantById(USER_1, GRANT_OTHER_ID),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.RELATED_RESOURCE_NOT_FOUND,
    });
    expect(audit.log).not.toHaveBeenCalled();

    const adminResult = await service.revokeGrantById(
      ADMIN,
      GRANT_OTHER_ID,
      "安全巡检紧急回收",
    );
    expect(adminResult.revoked).toBe(true);
    expect(adminResult.alreadyRevoked).toBe(false);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log.mock.calls[0]?.[0]?.detail.revokedByAdmin).toBe(true);
  });

  it("UserCredentialsLedgerController 拒绝 API Key 主体并正确声明 @WriteGuard", async () => {
    const { service } = buildFixture();
    const controller = new UserCredentialsLedgerController(service);

    const apiKeyUser: ApiKeyUser = {
      type: "apiKey",
      userId: 101,
      keyPrefix: "acf_live_",
      apiKeyId: 7,
      scope: "manage",
    };

    await expect(controller.getLedger({}, apiKeyUser)).rejects.toMatchObject({
      errorCode: ErrorCode.API_KEY_JWT_ONLY_SURFACE,
    });
    await expect(
      controller.getExpiring({ withinDays: 14 }, apiKeyUser),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.API_KEY_JWT_ONLY_SURFACE,
    });
    await expect(
      controller.revokeGrantById(GRANT_1_ID, undefined, apiKeyUser),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.API_KEY_JWT_ONLY_SURFACE,
    });

    const guardMeta = Reflect.getMetadata(
      WRITE_GUARD_KEY,
      UserCredentialsLedgerController.prototype.revokeGrantById,
    );
    expect(guardMeta).toEqual({
      resource: "credential",
      scope: "authenticated",
    });
  });
});
