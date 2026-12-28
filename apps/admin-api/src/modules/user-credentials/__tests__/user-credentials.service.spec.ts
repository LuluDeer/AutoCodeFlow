import { FindOperator } from "typeorm";

import {
  normalizeAllowEntries,
  grantAllowsHost,
} from "../credential-host-allow.util";
import { UserCredentialsService } from "../user-credentials.service";
import { CredentialRefreshService } from "../credential-refresh.service";

// 出站主机闸要真实 DNS，而这一层只该证明「白名单/状态位判定」，故打桩。
jest.mock("../../../common/utils/safe-http.util", () => ({
  assertSafeHttpUrl: jest.fn(async () => undefined),
}));

/**
 * P0-3 凭据库的七条核心不变量（内存替身，不起 Nest、不连真库）。
 *
 * 验收级别：**单测**。它钉住「读面永不含明文/密文」「撤销是终态且轮换不能续命」
 * 「撤销的审计失败必须让请求失败」「allow 白名单不合格整请求拒且零写入」
 * 「refreshState=failed 不降级」「别人的行与不存在同形」。
 *
 * **不证明**：真 PG 的 CHECK/部分唯一索引、并发条件更新的真实仲裁、
 * `assertSafeHttpUrl` 的 SSRF 判定（本文件已打桩）、真实的加密信封。
 */

const PLAINTEXT = "s3cret-from-jira";
const ENC_PREFIX = "enc:v1:";

type Row = Record<string, any>;

/** TypeORM 的 where 操作符（`IsNull()`）在替身里的最小实现。 */
function cellMatches(cell: unknown, cond: unknown): boolean {
  if (cond instanceof FindOperator) {
    if (cond.type === "isNull") return cell === null || cell === undefined;
    if (cond.type === "in") return (cond.value as unknown[]).includes(cell);
    throw new Error("fakeRepo: unsupported operator " + String(cond.type));
  }
  return cell === cond;
}

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([k, v]) => cellMatches(row[k], v));
}

/**
 * 假加密器：信封**不含明文**（base64 也能被读面误传，故断言里同时查明文与 `enc:v1:`）。
 */
const fakeSecrets = {
  encryptionEnabled: true,
  encryptValue: (plaintext: string) =>
    ENC_PREFIX + Buffer.from(plaintext, "utf8").toString("base64"),
  decryptValue: (envelope: string) => {
    if (!envelope.startsWith(ENC_PREFIX)) throw new Error("not an envelope");
    return Buffer.from(envelope.slice(ENC_PREFIX.length), "base64").toString(
      "utf8",
    );
  },
};

/** 条件更新的 SQL 片段解析（service 只写这几种谓词形状）。 */
function parsePredicates(
  sql: string,
  params: Row,
): Array<(row: Row) => boolean> {
  const out: Array<(row: Row) => boolean> = [];
  for (const part of sql.split(/\s+AND\s+/i)) {
    const p = part.trim();
    const eq = /^(?:\w+\.)?"?(\w+)"?\s*=\s*:(\w+)$/.exec(p);
    if (eq) {
      const field = eq[1];
      const value = params[eq[2]];
      out.push((row) => row[field] === value);
      continue;
    }
    const isNull = /^(?:\w+\.)?"?(\w+)"?\s+IS\s+NULL$/i.exec(p);
    if (isNull) {
      const field = isNull[1];
      out.push((row) => row[field] === null || row[field] === undefined);
      continue;
    }
    throw new Error("fakeQueryBuilder: unsupported predicate " + p);
  }
  return out;
}

/** 内存仓储：只实现本 service 用到的形态，保留「命中 0 行 ⇒ affected 0」这一语义。 */
function fakeRepo(initial: Row[] = []) {
  const rows: Row[] = initial.map((r) => ({ ...r }));
  let seq = 0;

  const applyPatch = (row: Row, patch: Row) => {
    for (const [field, value] of Object.entries(patch)) {
      if (typeof value === "function") {
        // `version: () => '"version" + 1'` / `updatedAt: () => 'now()'`
        row[field] = field === "version" ? (row[field] ?? 0) + 1 : new Date();
      } else {
        row[field] = value;
      }
    }
  };

  const createQueryBuilder = () => {
    const conds: Array<(row: Row) => boolean> = [];
    let skipN = 0;
    let takeN = Number.MAX_SAFE_INTEGER;
    const hit = () => rows.filter((row) => conds.every((c) => c(row)));
    const qb: any = {
      addSelect: () => qb,
      orderBy: () => qb,
      addOrderBy: () => qb,
      where: (sql: string, params: Row = {}) => {
        conds.push(...parsePredicates(sql, params));
        return qb;
      },
      andWhere: (sql: string, params: Row = {}) => {
        conds.push(...parsePredicates(sql, params));
        return qb;
      },
      skip: (n: number) => {
        skipN = n;
        return qb;
      },
      take: (n: number) => {
        takeN = n;
        return qb;
      },
      getOne: async () => hit()[0] ?? null,
      getManyAndCount: async () => {
        const all = hit();
        return [all.slice(skipN, skipN + takeN), all.length];
      },
      update: () => {
        const upd: any = {
          set: () => upd,
          where: (sql: string, params: Row = {}) => {
            conds.push(...parsePredicates(sql, params));
            return upd;
          },
          andWhere: (sql: string, params: Row = {}) => {
            conds.push(...parsePredicates(sql, params));
            return upd;
          },
          execute: async () => ({ affected: 0, raw: [] }),
        };
        return upd;
      },
    };
    return qb;
  };

  return {
    rows,
    create: (values: Row) => ({ ...values }),
    save: async (row: Row) => {
      if (!row.id) {
        seq += 1;
        row.id = "aaaaaaaa-0000-4000-8000-" + String(seq).padStart(12, "0");
      }
      row.createdAt = row.createdAt ?? new Date("2026-01-01T00:00:00.000Z");
      row.updatedAt = new Date("2026-01-01T00:00:00.000Z");
      rows.push(row);
      return row;
    },
    findOne: async (options?: Row) =>
      rows.find((r) => matches(r, options?.where)) ?? null,
    update: async (where: Row, patch: Row) => {
      const hitRows = rows.filter((r) => matches(r, where));
      for (const row of hitRows) applyPatch(row, patch);
      return { affected: hitRows.length, raw: [] };
    },
    createQueryBuilder,
  };
}

/** 让 createQueryBuilder().update().set(patch) 真正写进 rows 的补丁版替身。 */
function fakeUpdateCapableRepo(initial: Row[] = []) {
  const repo = fakeRepo(initial);
  const original = repo.createQueryBuilder;
  repo.createQueryBuilder = () => {
    const qb = original();
    const conds: Array<(row: Row) => boolean> = [];
    qb.update = () => {
      let patch: Row = {};
      const upd: any = {
        set: (next: Row) => {
          patch = next;
          return upd;
        },
        where: (sql: string, params: Row = {}) => {
          conds.push(...parsePredicates(sql, params));
          return upd;
        },
        andWhere: (sql: string, params: Row = {}) => {
          conds.push(...parsePredicates(sql, params));
          return upd;
        },
        execute: async () => {
          const hitRows = repo.rows.filter((row) => conds.every((c) => c(row)));
          for (const row of hitRows) {
            for (const [field, value] of Object.entries(patch)) {
              row[field] =
                typeof value === "function"
                  ? field === "version"
                    ? (row[field] ?? 0) + 1
                    : new Date()
                  : value;
            }
          }
          return { affected: hitRows.length, raw: [] };
        },
      };
      return upd;
    };
    return qb;
  };
  return repo;
}

const credentialRow = (over: Row = {}): Row => ({
  id: "11111111-1111-4111-8111-111111111111",
  userId: 7,
  providerKey: "jira",
  label: "工作账号",
  kind: "basic",
  payloadEnc: {
    username: fakeSecrets.encryptValue("me@example.com"),
    password: fakeSecrets.encryptValue(PLAINTEXT),
  },
  scopes: null,
  expiresAt: null,
  refreshState: "none",
  version: 1,
  revokedAt: null,
  revokeReason: null,
  lastUsedAt: null,
  createdBy: "alice",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  ...over,
});

const grantRow = (over: Row = {}): Row => ({
  id: "22222222-2222-4222-8222-222222222222",
  credentialId: "11111111-1111-4111-8111-111111111111",
  subjectKind: "employee",
  subjectId: "33333333-3333-4333-8333-333333333333",
  allow: ["jira.example.com"],
  expiresAt: null,
  revokedAt: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  ...over,
});

const ACTOR = { userId: 7, username: "alice" };
const EMPLOYEE_ID = "33333333-3333-4333-8333-333333333333";

function build(
  options: {
    credentials?: Row[];
    grants?: Row[];
    auditFail?: boolean;
    refreshService?: any;
  } = {},
) {
  const credRepo = fakeUpdateCapableRepo(options.credentials ?? []);
  const grantRepo = fakeUpdateCapableRepo(options.grants ?? []);
  const audit = {
    log: jest.fn(async () => {
      if (options.auditFail) throw new Error("audit down");
    }),
  };
  const svc = new UserCredentialsService(
    credRepo as any,
    grantRepo as any,
    fakeSecrets as any,
    audit as any,
    options.refreshService ?? null,
  );
  return { svc, credRepo, grantRepo, audit };
}

describe("UserCredentialsService", () => {
  it("读面只回掩码：序列化结果既无明文也无 enc:v1 密文", async () => {
    const { svc } = build({ credentials: [credentialRow()] });
    const page = await svc.list(ACTOR, 1, 20);
    const serialized = JSON.stringify(page);
    expect(serialized).not.toContain(PLAINTEXT);
    expect(serialized).not.toContain(ENC_PREFIX);
    // 键名保留，用户才知道自己填过哪几项
    expect(page.items[0].payloadMasked).toEqual({
      username: "******",
      password: "******",
    });
  });

  it("撤销是终态：revokedAt + version+1，且之后 rotate 与不存在同形", async () => {
    const { svc, credRepo, audit } = build({ credentials: [credentialRow()] });
    await svc.revoke(
      ACTOR,
      "11111111-1111-4111-8111-111111111111",
      "误授给外包",
    );
    expect(credRepo.rows[0].revokedAt).toBeInstanceOf(Date);
    expect(credRepo.rows[0].version).toBe(2);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: "credential.revoke" }),
    );

    await expect(
      svc.rotate(ACTOR, "11111111-1111-4111-8111-111111111111", {
        payload: { username: "me@example.com", password: "next" },
      }),
    ).rejects.toMatchObject({ errorCode: "RELATED_RESOURCE_NOT_FOUND" });
    // 撤销后 payload 保持原样（没有被"续命"写入新值）
    expect(credRepo.rows[0].version).toBe(2);
  });

  it("撤销的审计写失败 ⇒ 请求失败（可追责动作不许 fail-open）", async () => {
    const { svc } = build({ credentials: [credentialRow()], auditFail: true });
    await expect(
      svc.revoke(ACTOR, "11111111-1111-4111-8111-111111111111"),
    ).rejects.toThrow("audit down");
  });

  it("allow 白名单不合格：整请求拒且零写入", async () => {
    const { svc, grantRepo } = build({ credentials: [credentialRow()] });
    await expect(
      svc.createGrant(ACTOR, "11111111-1111-4111-8111-111111111111", {
        subjectKind: "employee",
        subjectId: EMPLOYEE_ID,
        allow: ["jira.example.com", "https://evil.example.com/hook?x=1"],
      }),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    expect(grantRepo.rows).toHaveLength(0);
    // 纯判定的边界也一并钉住：路径/通配/IPv6 字面量都不收
    expect(
      normalizeAllowEntries(["*.example.com", "a.com/x", "[::1]"]).invalid,
    ).toHaveLength(3);
    expect(
      grantAllowsHost(["jira.example.com"], "https://jira.example.com:443"),
    ).toBe(true);
    expect(grantAllowsHost(["jira.example.com"], "jira.example.com:8443")).toBe(
      false,
    );
  });

  it("refreshState=failed 时 resolveForSubject 拒绝（不降级用旧令牌）", async () => {
    const { svc } = build({
      credentials: [credentialRow({ refreshState: "failed" })],
      grants: [grantRow()],
    });
    await expect(
      svc.resolveForSubject({
        credentialId: "11111111-1111-4111-8111-111111111111",
        subjectKind: "employee",
        subjectId: EMPLOYEE_ID,
        host: "jira.example.com",
      }),
    ).rejects.toMatchObject({ errorCode: "RELATED_RESOURCE_NOT_FOUND" });
  });

  it("resolveForSubject 正向：三重校验通过才吐明文，host 不在白名单即拒", async () => {
    const { svc } = build({
      credentials: [credentialRow()],
      grants: [grantRow()],
    });
    const resolved = await svc.resolveForSubject({
      credentialId: "11111111-1111-4111-8111-111111111111",
      subjectKind: "employee",
      subjectId: EMPLOYEE_ID,
      host: "https://jira.example.com",
    });
    expect(resolved.payload.password).toBe(PLAINTEXT);

    await expect(
      svc.resolveForSubject({
        credentialId: "11111111-1111-4111-8111-111111111111",
        subjectKind: "employee",
        subjectId: EMPLOYEE_ID,
        host: "evil.example.com",
      }),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });

    // 别人的主体拿不到授权：授权行按 subject 精确匹配，不存在就是拒
    await expect(
      svc.resolveForSubject({
        credentialId: "11111111-1111-4111-8111-111111111111",
        subjectKind: "employee",
        subjectId: "44444444-4444-4444-8444-444444444444",
        host: "jira.example.com",
      }),
    ).rejects.toMatchObject({ errorCode: "RELATED_RESOURCE_NOT_FOUND" });
  });

  describe("needsRefresh 判定矩阵（单测）", () => {
    let refreshSvc: CredentialRefreshService;
    beforeEach(() => {
      refreshSvc = new CredentialRefreshService(
        { manager: undefined } as any,
        fakeSecrets as any,
        { log: jest.fn() } as any,
        null,
      );
    });

    it("oauth2 + refreshToken + 已过期 → 需要刷新", () => {
      expect(
        refreshSvc.needsRefresh(
          "oauth2",
          { refreshToken: "rt" },
          new Date(Date.now() - 60_000),
        ),
      ).toBe(true);
    });

    it("basic 凭据 → 不刷新", () => {
      expect(
        refreshSvc.needsRefresh(
          "basic",
          { refreshToken: "rt" },
          new Date(Date.now() - 60_000),
        ),
      ).toBe(false);
    });

    it("oauth2 无 refreshToken → 不刷新（按原过期语义拒绝）", () => {
      expect(
        refreshSvc.needsRefresh("oauth2", {}, new Date(Date.now() - 60_000)),
      ).toBe(false);
    });

    it("expiresAt 为 null → 不刷新", () => {
      expect(
        refreshSvc.needsRefresh("oauth2", { refreshToken: "rt" }, null),
      ).toBe(false);
    });

    it("距到期仍在安全余量之外 → 不刷新", () => {
      expect(
        refreshSvc.needsRefresh(
          "oauth2",
          { refreshToken: "rt" },
          new Date(Date.now() + 3_600_000),
        ),
      ).toBe(false);
    });
  });

  it("resolveForSubject 命中自动刷新：授权/白名单通过后调用刷新服务并返回新令牌", async () => {
    const expired = new Date(Date.now() - 5 * 60_000);
    const oauthCred = credentialRow({
      kind: "oauth2",
      expiresAt: expired,
      payloadEnc: {
        accessToken: fakeSecrets.encryptValue("old-access"),
        refreshToken: fakeSecrets.encryptValue("old-refresh"),
      },
    });
    const refreshStub = {
      needsRefresh: jest.fn(() => true),
      refresh: jest.fn(async () => ({
        payload: { accessToken: "new-access", refreshToken: "old-refresh" },
        expiresAt: new Date(Date.now() + 3_600_000),
        version: 2,
      })),
    };
    const { svc } = build({
      credentials: [oauthCred],
      grants: [grantRow()],
      refreshService: refreshStub,
    });
    const resolved = await svc.resolveForSubject({
      credentialId: "11111111-1111-4111-8111-111111111111",
      subjectKind: "employee",
      subjectId: EMPLOYEE_ID,
      host: "jira.example.com",
    });
    expect(refreshStub.needsRefresh).toHaveBeenCalled();
    expect(refreshStub.refresh).toHaveBeenCalledTimes(1);
    expect(resolved.payload.accessToken).toBe("new-access");
    expect(resolved.version).toBe(2);
  });

  it("别人的凭据 id 与不存在同形（不泄露存在性）", async () => {
    const { svc } = build({ credentials: [credentialRow({ userId: 99 })] });
    const notMine = () =>
      svc.rotate(ACTOR, "11111111-1111-4111-8111-111111111111", {
        payload: { username: "me@example.com", password: "next" },
      });
    const missing = () =>
      svc.rotate(ACTOR, "55555555-5555-4555-8555-555555555555", {
        payload: { username: "me@example.com", password: "next" },
      });
    await expect(notMine()).rejects.toMatchObject({
      errorCode: "RELATED_RESOURCE_NOT_FOUND",
    });
    await expect(missing()).rejects.toMatchObject({
      errorCode: "RELATED_RESOURCE_NOT_FOUND",
    });
  });
});
