import { createHash } from "node:crypto";
import { FindOperator } from "typeorm";

import { hashApiKey } from "../../api-keys/api-key.util";
import { AppError } from "../../../common/errors/app-error";
import { AppAuthorizationsService } from "../app-authorizations.service";

/**
 * 授权码流程的六条不变量（内存替身，不起 Nest、不连真库）。
 *
 * 验收级别：**单测**。它钉住「码一次性（条件更新命中 0 行）」「回跳地址逐字节相等」
 * 「PKCE 只收 S256」「空/未注册 scope 整请求拒」「撤销后不能再换令牌」「令牌只存哈希」。
 * **不证明**：真 PG 的 CHECK/唯一索引、并发条件更新的真实仲裁、浏览器同意页路径。
 */

const base64url = (buf: Buffer): string =>
  buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const s256 = (verifier: string): string =>
  base64url(createHash("sha256").update(verifier, "utf8").digest());

const VERIFIER = "v".repeat(43) + "Aa0-._~9";
const SECRET = "acfcs_" + "b".repeat(64);
const AUTH_ID = "22222222-2222-4222-8222-222222222222";
const CLIENT_ID_UUID = "11111111-1111-4111-8111-111111111111";

type Row = Record<string, any>;

/** TypeORM 的 where 操作符（`IsNull()` / `In()`）在替身里的最小实现。 */
function cellMatches(cell: any, cond: any): boolean {
  if (cond instanceof FindOperator) {
    if (cond.type === "isNull") return cell === null || cell === undefined;
    if (cond.type === "in") return (cond.value as any[]).includes(cell);
    throw new Error("fakeRepo: unsupported operator " + String(cond.type));
  }
  return cell === cond;
}

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([k, v]) => cellMatches(row[k], v));
}

/**
 * 内存仓储：只实现本 service 用到的五个方法，且保留真实语义里最关键的一条
 * ——`update` 命中 0 行时 `affected === 0`（"码一次性"的仲裁点）。
 */
function fakeRepo(initial: Row[] = []) {
  const rows: Row[] = initial.map((r) => ({ ...r }));
  let seq = 0;
  return {
    rows,
    findOne: async (options?: any) =>
      rows.find((r) => matches(r, options?.where)) ?? null,
    find: async (options?: any) =>
      rows.filter((r) => matches(r, options?.where)),
    findAndCount: async (options?: any) => {
      const hit = rows.filter((r) => matches(r, options?.where));
      return [hit, hit.length];
    },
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

const clientRow = (over: Row = {}): Row => ({
  id: CLIENT_ID_UUID,
  name: "jira-bridge",
  clientId: "acfc_" + "c".repeat(32),
  secretHash: hashApiKey(SECRET),
  secretPrefix: "acfcs_bb",
  redirectUris: ["https://a.com/cb"],
  ownerUserId: 7,
  status: "active",
  createdBy: 7,
  revokedAt: null,
  createdAt: new Date("2026-12-23T00:00:00Z"),
  updatedAt: new Date("2026-12-23T00:00:00Z"),
  ...over,
});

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

const codeRow = (over: Row = {}): Row => ({
  id: "33333333-3333-4333-8333-333333333333",
  codeHash: hashApiKey("code-plain"),
  appClientId: CLIENT_ID_UUID,
  userId: 7,
  scopes: ["task:read"],
  redirectUri: "https://a.com/cb",
  codeChallenge: s256(VERIFIER),
  codeChallengeMethod: "S256",
  expiresAt: new Date(Date.now() + 5 * 60 * 1000),
  consumedAt: null,
  createdAt: new Date(),
  ...over,
});

async function expectCode(
  run: () => Promise<unknown>,
  code: string,
): Promise<AppError> {
  try {
    await run();
  } catch (err) {
    // `AppError` 会把自己的原型换成对应的 Nest 内置异常类（保住 `instanceof
    // BadRequestException` 的既有断言），因此这里不能判 `instanceof AppError`——
    // 稳定判据是它自己的 `errorCode` 字段。
    expect((err as AppError).errorCode).toBe(code);
    return err as AppError;
  }
  throw new Error("expected AppError " + code + " but resolved");
}

function build(auth: Row[] = [], codes: Row[] = [], client: Row = clientRow()) {
  const repo = fakeRepo(auth);
  const codeRepo = fakeRepo(codes);
  const refreshRepo = fakeRepo([]);
  const clientRepo = fakeRepo([client]);
  const clients = {
    verifySecret: async (clientId: string, secret: string) =>
      clientId === client.clientId && secret === SECRET,
  };
  const audit = { log: jest.fn(async () => undefined) };
  const svc = new AppAuthorizationsService(
    repo as never,
    codeRepo as never,
    clientRepo as never,
    refreshRepo as never,
    clients as never,
    audit as never,
  );
  return { svc, repo, codeRepo, refreshRepo, clientRepo, clients, audit };
}

const consentQuery = (over: Row = {}) => ({
  clientId: clientRow().clientId,
  redirectUri: "https://a.com/cb",
  responseType: "code",
  scope: "task:read",
  codeChallenge: s256(VERIFIER),
  codeChallengeMethod: "S256",
  ...over,
});

describe("AppAuthorizationsService", () => {
  it("码只能兑一次：第二次命中 0 行 ⇒ OAUTH_INVALID_GRANT（不落第二把令牌）", async () => {
    const { svc, repo, codeRepo } = build([authRow()], [codeRow()]);
    const first = await svc.exchangeCode({
      grantType: "authorization_code",
      code: "code-plain",
      clientId: clientRow().clientId,
      clientSecret: SECRET,
      codeVerifier: VERIFIER,
      redirectUri: "https://a.com/cb",
    });
    expect(first.access_token.startsWith("aca_")).toBe(true);
    expect(first.token_type).toBe("Bearer");
    expect(first.expires_in).toBe(900);
    expect(first.scope).toBe("task:read");
    // 实际副作用：库里只存 sha256，且 lastUsedAt 被条件更新写上
    const stored = repo.rows[0];
    expect(stored.accessTokenHash).toBe(hashApiKey(first.access_token));
    expect(stored.accessTokenHash).not.toBe(first.access_token);
    expect(stored.lastUsedAt).toBeInstanceOf(Date);
    expect(codeRepo.rows[0].consumedAt).toBeInstanceOf(Date);

    const replay = await expectCode(
      () =>
        svc.exchangeCode({
          grantType: "authorization_code",
          code: "code-plain",
          clientId: clientRow().clientId,
          clientSecret: SECRET,
          codeVerifier: VERIFIER,
          redirectUri: "https://a.com/cb",
        }),
      "OAUTH_INVALID_GRANT",
    );
    // 令牌未被第二把覆盖（重放不产生新令牌）
    expect(repo.rows[0].accessTokenHash).toBe(stored.accessTokenHash);
    expect(replay.errorCode).toBe("OAUTH_INVALID_GRANT");
  });

  it("回调地址必须逐字节相等：'../' 变形与多一个 '/' 都拒，且不回跳", async () => {
    const { svc } = build([authRow()]);
    // 正例：登记过的那一个地址可以通过（否证"一律拒"）
    const view = await svc.describeConsent(consentQuery());
    expect(view.redirectUri).toBe("https://a.com/cb");
    for (const bad of [
      "https://a.com/cb/../evil",
      "https://a.com/cb/",
      "https://a.com/cb?x=1",
      "http://a.com/cb",
    ]) {
      await expectCode(
        () => svc.describeConsent(consentQuery({ redirectUri: bad })),
        "OAUTH_REDIRECT_URI_MISMATCH",
      );
    }
    // 兑换侧同样逐字节：多一个查询串即拒
    const { svc: svc2 } = build([authRow()], [codeRow()]);
    await expectCode(
      () =>
        svc2.exchangeCode({
          grantType: "authorization_code",
          code: "code-plain",
          clientId: clientRow().clientId,
          clientSecret: SECRET,
          codeVerifier: VERIFIER,
          redirectUri: "https://a.com/cb?x=1",
        }),
      "OAUTH_REDIRECT_URI_MISMATCH",
    );
  });

  it("PKCE：method=plain 与缺 code_challenge 都 ⇒ OAUTH_PKCE_REQUIRED（同意前后同判）", async () => {
    const { svc, repo, codeRepo } = build();
    await expectCode(
      () => svc.describeConsent(consentQuery({ codeChallengeMethod: "plain" })),
      "OAUTH_PKCE_REQUIRED",
    );
    await expectCode(
      () => svc.describeConsent(consentQuery({ codeChallenge: undefined })),
      "OAUTH_PKCE_REQUIRED",
    );
    // POST 面：客户端若在第二步又传 plain，也必须拒，且不落任何行
    await expectCode(
      () =>
        svc.grantConsent(
          {
            clientId: clientRow().clientId,
            redirectUri: "https://a.com/cb",
            scopes: ["task:read"],
            codeChallenge: s256(VERIFIER),
            codeChallengeMethod: "plain",
            decision: "allow",
          },
          { userId: 7 },
        ),
      "OAUTH_PKCE_REQUIRED",
    );
    expect(repo.rows).toHaveLength(0);
    expect(codeRepo.rows).toHaveLength(0);
  });

  it("scope：未注册词与空集整请求拒，且不落任何行", async () => {
    const { svc, repo, codeRepo } = build();
    await expectCode(
      () => svc.describeConsent(consentQuery({ scope: "task:read admin:all" })),
      "OAUTH_SCOPE_DENIED",
    );
    await expectCode(
      () =>
        svc.grantConsent(
          {
            clientId: clientRow().clientId,
            redirectUri: "https://a.com/cb",
            scopes: [],
            codeChallenge: s256(VERIFIER),
            decision: "allow",
          },
          { userId: 7 },
        ),
      "OAUTH_SCOPE_DENIED",
    );
    expect(repo.rows).toHaveLength(0);
    expect(codeRepo.rows).toHaveLength(0);
  });

  it("撤销后再换令牌 ⇒ OAUTH_AUTHORIZATION_REVOKED；解析令牌也恒 null", async () => {
    const { svc } = build(
      [authRow({ revokedAt: new Date("2026-12-23T01:00:00Z") })],
      [codeRow()],
    );
    await expectCode(
      () =>
        svc.exchangeCode({
          grantType: "authorization_code",
          code: "code-plain",
          clientId: clientRow().clientId,
          clientSecret: SECRET,
          codeVerifier: VERIFIER,
          redirectUri: "https://a.com/cb",
        }),
      "OAUTH_AUTHORIZATION_REVOKED",
    );
    expect(await svc.resolveAccessToken("aca_" + "z".repeat(43))).toBeNull();
  });

  it("resolveAccessToken 只认 aca_：过期/撤销/API Key 一律 null", async () => {
    const token = "aca_" + "Q".repeat(43);
    const live = build([
      authRow({
        accessTokenHash: hashApiKey(token),
        accessTokenExpiresAt: new Date(Date.now() + 60_000),
      }),
    ]);
    const principal = await live.svc.resolveAccessToken(token);
    expect(principal).not.toBeNull();
    expect(principal?.userId).toBe(7);
    expect(principal?.scopes).toEqual(["task:read"]);

    const expired = build([
      authRow({
        accessTokenHash: hashApiKey(token),
        accessTokenExpiresAt: new Date(Date.now() - 1000),
      }),
    ]);
    expect(await expired.svc.resolveAccessToken(token)).toBeNull();

    const revoked = build([
      authRow({
        accessTokenHash: hashApiKey(token),
        accessTokenExpiresAt: new Date(Date.now() + 60_000),
        revokedAt: new Date(),
      }),
    ]);
    expect(await revoked.svc.resolveAccessToken(token)).toBeNull();

    // acf_ API Key 连查询都不该发生（形态闸在查询前）
    await expect(
      live.svc.resolveAccessToken("acf_" + "a".repeat(64)),
    ).resolves.toBeNull();
  });

  it("deny 不落行且回跳带 access_denied；重复同意只留一行（唯一 (client,user)）", async () => {
    const { svc, repo, codeRepo } = build();
    const denied = await svc.grantConsent(
      {
        clientId: clientRow().clientId,
        redirectUri: "https://a.com/cb",
        scopes: ["task:read"],
        state: "st1",
        decision: "deny",
      },
      { userId: 7, username: "root" },
    );
    expect(denied.redirectTo).toBe(
      "https://a.com/cb?error=access_denied&state=st1",
    );
    expect(repo.rows).toHaveLength(0);
    expect(codeRepo.rows).toHaveLength(0);

    const allowed = await svc.grantConsent(
      {
        clientId: clientRow().clientId,
        redirectUri: "https://a.com/cb",
        scopes: ["execution:read", "task:read"],
        state: "st2",
        codeChallenge: s256(VERIFIER),
        decision: "allow",
      },
      { userId: 7, username: "root" },
    );
    const redirect = new URL(allowed.redirectTo);
    expect(redirect.searchParams.get("state")).toBe("st2");
    const plain = redirect.searchParams.get("code");
    expect(plain).toBeTruthy();
    // 库里只有哈希，明文只出现在回跳串
    expect(codeRepo.rows[0].codeHash).toBe(hashApiKey(String(plain)));
    expect(JSON.stringify(codeRepo.rows[0])).not.toContain(String(plain));
    // 范围被规范化成词表顺序
    expect(repo.rows[0].scopes).toEqual(["task:read", "execution:read"]);

    await svc.grantConsent(
      {
        clientId: clientRow().clientId,
        redirectUri: "https://a.com/cb",
        scopes: ["task:read"],
        codeChallenge: s256(VERIFIER),
        decision: "allow",
      },
      { userId: 7, username: "root" },
    );
    // 第二次同意走覆盖：仍然只有一行授权、但两行码
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].scopes).toEqual(["task:read"]);
    expect(codeRepo.rows).toHaveLength(2);
  });
});
