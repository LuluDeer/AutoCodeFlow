import { FindOperator } from "typeorm";

import { hashApiKey } from "../../api-keys/api-key.util";
import { AppError } from "../../../common/errors/app-error";
import { AppAuthorizationsService } from "../app-authorizations.service";

/**
 * 刷新令牌轮换（R40-S10）不变量——内存替身，不起 Nest、不连真库。
 *
 * 验收级别：**单测**。钉住：
 *   ① 正常轮换：旧行写 `rotatedAt`/`revokedAt`/`replacedByHash`，新行继承家族；
 *   ② 旧令牌二次使用（重放）：整族吊销 + 同意行撤销，且吊销落库不被事务回滚；
 *   ③ 过期 / 跨客户端 / 同意行已撤销 → 统一 `OAUTH_REFRESH_INVALID_GRANT`；
 * **不证明**：真 PG 的唯一索引/行锁、并发条件更新的真实仲裁、浏览器路径。
 */

const SECRET = "acfcs_" + "b".repeat(64);
const CLIENT_PUBLIC_ID = "acfc_" + "c".repeat(32);
const CLIENT_ID_UUID = "11111111-1111-4111-8111-111111111111";
const AUTH_ID = "22222222-2222-4222-8222-222222222222";
const FAMILY_ID = "33333333-3333-4333-8333-333333333333";
const OLD_REFRESH_PLAIN = "rt_" + "a".repeat(43);

type Row = Record<string, any>;

/** TypeORM where 操作符最小实现（`IsNull()`）。 */
function cellMatches(cell: any, cond: any): boolean {
  if (cond instanceof FindOperator) {
    if (cond.type === "isNull") return cell === null || cell === undefined;
    throw new Error("fakeRepo: unsupported operator " + String(cond.type));
  }
  return cell === cond;
}

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([k, v]) => cellMatches(row[k], v));
}

/** 内存仓储：`update` 命中 0 行时 `affected === 0`（抢占仲裁点）；忽略 `lock` 选项。 */
function fakeRepo(initial: Row[] = []) {
  const rows: Row[] = initial.map((r) => ({ ...r }));
  let seq = 0;
  return {
    rows,
    findOne: async (options?: any) =>
      rows.find((r) => matches(r, options?.where)) ?? null,
    update: async (where: Row, patch: Row) => {
      const hit = rows.filter((r) => matches(r, where));
      for (const row of hit) Object.assign(row, patch);
      return { affected: hit.length, raw: [] };
    },
    insert: async (values: Row) => {
      seq += 1;
      const row: Row = {
        id: "aaaaaaaa-0000-4000-8000-" + String(seq).padStart(12, "0"),
        ...values,
      };
      rows.push(row);
      return { identifiers: [{ id: row.id }] };
    },
  };
}

const authRow = (over: Row = {}): Row => ({
  id: AUTH_ID,
  appClientId: CLIENT_ID_UUID,
  userId: 7,
  scopes: ["task:read"],
  scopeFingerprint: "f".repeat(64),
  accessTokenHash: null,
  accessTokenExpiresAt: null,
  grantedAt: new Date("2026-12-23T00:00:00Z"),
  expiresAt: null,
  revokedAt: null,
  lastUsedAt: null,
  createdAt: new Date("2026-12-23T00:00:00Z"),
  updatedAt: new Date("2026-12-23T00:00:00Z"),
  ...over,
});

const refreshRow = (over: Row = {}): Row => ({
  id: "44444444-4444-4333-8444-444444444444",
  authorizationId: AUTH_ID,
  clientId: CLIENT_PUBLIC_ID,
  tokenHash: hashApiKey(OLD_REFRESH_PLAIN),
  familyId: FAMILY_ID,
  version: 1,
  issuedAt: new Date("2026-12-23T00:00:00Z"),
  expiresAt: new Date(Date.now() + 7 * 86_400_000),
  familyExpiresAt: new Date(Date.now() + 30 * 86_400_000),
  rotatedAt: null,
  revokedAt: null,
  replacedByHash: null,
  createdAt: new Date("2026-12-23T00:00:00Z"),
  ...over,
});

function build(auth: Row[], refresh: Row[], clientOver: Row = {}) {
  const repo = fakeRepo(auth);
  const refreshRepo = fakeRepo(refresh);
  const clientRepo = fakeRepo([
    {
      id: CLIENT_ID_UUID,
      name: "jira-bridge",
      clientId: CLIENT_PUBLIC_ID,
      secretHash: hashApiKey(SECRET),
      redirectUris: ["https://a.com/cb"],
      status: "active",
      revokedAt: null,
      ...clientOver,
    },
  ]);
  const clients = {
    verifySecret: async (clientId: string, secret: string) =>
      clientId === CLIENT_PUBLIC_ID && secret === SECRET,
  };
  const audit = { log: jest.fn(async () => undefined) };
  const svc = new AppAuthorizationsService(
    repo as never,
    fakeRepo([]) as never,
    clientRepo as never,
    refreshRepo as never,
    clients as never,
    audit as never,
  );
  return { svc, repo, refreshRepo, audit };
}

async function expectInvalidGrant(
  run: () => Promise<unknown>,
): Promise<AppError> {
  try {
    await run();
  } catch (err) {
    expect((err as AppError).errorCode).toBe("OAUTH_REFRESH_INVALID_GRANT");
    return err as AppError;
  }
  throw new Error("expected OAUTH_REFRESH_INVALID_GRANT but resolved");
}

const refreshInput = (over: Row = {}) => ({
  grantType: "refresh_token",
  code: "",
  clientId: CLIENT_PUBLIC_ID,
  clientSecret: SECRET,
  codeVerifier: "",
  redirectUri: "",
  refreshToken: OLD_REFRESH_PLAIN,
  ...over,
});

describe("AppAuthorizationsService.refreshToken（R40-S10）", () => {
  beforeAll(() => {
    // 测试环境不读 .env；显式清掉，保证 TTL 回落默认 7 天。
    delete process.env.OAUTH_REFRESH_TTL_DAYS;
  });

  it("正常轮换：旧行写 rotatedAt/revokedAt/replacedByHash，新行继承家族与上限", async () => {
    const { svc, repo, refreshRepo } = build([authRow()], [refreshRow()]);

    const res = await svc.refreshToken(refreshInput());

    expect(res.access_token.startsWith("aca_")).toBe(true);
    expect(res.refresh_token.startsWith("rt_")).toBe(true);
    expect(res.token_type).toBe("Bearer");
    expect(res.expires_in).toBe(900);
    expect(res.scope).toBe("task:read");
    expect(res.refresh_expires_in).toBe(7 * 86_400);

    // 旧行被条件抢占：终态三件套写齐
    const oldRow = refreshRepo.rows[0];
    expect(oldRow.rotatedAt).toBeInstanceOf(Date);
    expect(oldRow.revokedAt).toBeInstanceOf(Date);
    expect(oldRow.replacedByHash).toBe(hashApiKey(res.refresh_token));

    // 新行继承家族 / 同意行 / 客户端，版本 +1，自身未终态
    const newRow = refreshRepo.rows[1];
    expect(newRow.familyId).toBe(FAMILY_ID);
    expect(newRow.authorizationId).toBe(AUTH_ID);
    expect(newRow.clientId).toBe(CLIENT_PUBLIC_ID);
    expect(newRow.version).toBe(2);
    expect(newRow.rotatedAt).toBeNull();
    expect(newRow.revokedAt).toBeNull();
    expect(newRow.familyExpiresAt.getTime()).toBe(
      oldRow.familyExpiresAt.getTime(),
    );

    // 同意行访问令牌被轮换覆盖（旧 access 自然失效）
    expect(repo.rows[0].accessTokenHash).toBe(hashApiKey(res.access_token));
    expect(repo.rows[0].accessTokenExpiresAt).toBeInstanceOf(Date);
  });

  it("旧令牌二次使用（重放）：整族吊销 + 同意行撤销，吊销落库不被回滚", async () => {
    const { svc, repo, refreshRepo } = build([authRow()], [refreshRow()]);

    // 第一次正常轮换成功
    await svc.refreshToken(refreshInput());

    // 同一把旧令牌再次提交 → 重放
    await expectInvalidGrant(() => svc.refreshToken(refreshInput()));

    // 整族未撤销行全部落 revokedAt（事务外提交，不随异常回滚）
    for (const row of refreshRepo.rows) {
      expect(row.revokedAt).toBeInstanceOf(Date);
    }
    // 同意行被连带撤销，访问令牌列清空
    expect(repo.rows[0].revokedAt).toBeInstanceOf(Date);
    expect(repo.rows[0].accessTokenHash).toBeNull();
    expect(repo.rows[0].accessTokenExpiresAt).toBeNull();
  });

  it("过期刷新令牌 ⇒ 统一 OAUTH_REFRESH_INVALID_GRANT（不泄露原因）", async () => {
    const { svc, refreshRepo } = build(
      [authRow()],
      [refreshRow({ expiresAt: new Date(Date.now() - 1000) })],
    );
    await expectInvalidGrant(() => svc.refreshToken(refreshInput()));
    // 过期拒绝不产生新令牌行
    expect(refreshRepo.rows).toHaveLength(1);
  });

  it("家族绝对上限已过 ⇒ 统一 OAUTH_REFRESH_INVALID_GRANT", async () => {
    const { svc } = build(
      [authRow()],
      [refreshRow({ familyExpiresAt: new Date(Date.now() - 1000) })],
    );
    await expectInvalidGrant(() => svc.refreshToken(refreshInput()));
  });

  it("跨客户端使用 ⇒ 统一 OAUTH_REFRESH_INVALID_GRANT", async () => {
    const { svc } = build(
      [authRow()],
      [refreshRow({ clientId: "acfc_" + "d".repeat(32) })],
    );
    await expectInvalidGrant(() => svc.refreshToken(refreshInput()));
  });

  it("同意行已撤销 ⇒ 不可 refresh，统一 OAUTH_REFRESH_INVALID_GRANT", async () => {
    const { svc, refreshRepo } = build(
      [authRow({ revokedAt: new Date("2026-12-23T01:00:00Z") })],
      [refreshRow()],
    );
    await expectInvalidGrant(() => svc.refreshToken(refreshInput()));
    expect(refreshRepo.rows[0].rotatedAt).toBeNull();
  });

  it("查不到的令牌（伪造/哈希不匹配）⇒ 统一 OAUTH_REFRESH_INVALID_GRANT", async () => {
    const { svc } = build([authRow()], [refreshRow()]);
    await expectInvalidGrant(() =>
      svc.refreshToken(refreshInput({ refreshToken: "rt_" + "z".repeat(43) })),
    );
  });
});
