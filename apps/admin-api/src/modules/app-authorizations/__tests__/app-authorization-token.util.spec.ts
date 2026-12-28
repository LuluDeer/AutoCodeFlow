import { createHash } from "node:crypto";
import { hashApiKey } from "../../api-keys/api-key.util";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  APP_ACCESS_TOKEN_PREFIX,
  APP_REFRESH_TOKEN_PREFIX,
  REFRESH_TOKEN_TTL_DAYS_MAX,
  REFRESH_TOKEN_TTL_DAYS_MIN,
  accessTokenHashOf,
  buildRedirectUrl,
  checkPkce,
  generateAccessToken,
  generateRefreshToken,
  isAccessTokenRejected,
  isPkceRejected,
  parseRefreshTtlDays,
  refreshTokenHashOf,
  verifyPkceS256,
} from "../app-authorization-token.util";

/**
 * PKCE 与不透明令牌的形态判据。
 *
 * 验收级别：**单测**（纯函数）。它钉住"收 plain 必拒"、"S256 摘要可比对"、
 * "acf_ API Key 不得被当作本面令牌"三条，不证明真实 OAuth 客户端行为。
 */

const base64url = (buf: Buffer): string =>
  buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const s256 = (verifier: string): string =>
  base64url(createHash("sha256").update(verifier, "utf8").digest());

const VERIFIER = "a".repeat(43) + "B7-x_9.z";

describe("checkPkce", () => {
  it("缺 code_challenge ⇒ 拒（reason=missing_code_challenge）", () => {
    for (const challenge of [undefined, null, "", "   "]) {
      const checked = checkPkce(challenge, "S256");
      expect(checked.ok).toBe(false);
      if (!isPkceRejected(checked)) throw new Error("unreachable");
      expect(checked.reason).toBe("missing_code_challenge");
    }
  });

  it("method=plain（以及 s256 变体）⇒ 拒：只认 S256", () => {
    const plain = checkPkce(s256(VERIFIER), "plain");
    expect(plain.ok).toBe(false);
    if (!isPkceRejected(plain)) throw new Error("unreachable");
    expect(plain.reason).toBe("unsupported_method");

    const lower = checkPkce(s256(VERIFIER), "s256");
    expect(lower.ok).toBe(false);

    const missingMethod = checkPkce(s256(VERIFIER), undefined);
    expect(missingMethod.ok).toBe(false);
    if (!isPkceRejected(missingMethod)) throw new Error("unreachable");
    expect(missingMethod.reason).toBe("missing_method");
  });

  it("长度不在 43~128 或含非法字符 ⇒ 拒（code_challenge_shape）", () => {
    const short = checkPkce("abc", "S256");
    if (!isPkceRejected(short)) throw new Error("unreachable");
    expect(short.reason).toBe("code_challenge_shape");
    const bad = checkPkce("a".repeat(43) + "!", "S256");
    if (!isPkceRejected(bad)) throw new Error("unreachable");
    expect(bad.reason).toBe("code_challenge_shape");
  });
});

describe("verifyPkceS256", () => {
  it("base64url(sha256(verifier)) 与存储摘要相同 ⇒ 通过；换 verifier 即失败", () => {
    const challenge = s256(VERIFIER);
    expect(verifyPkceS256(VERIFIER, challenge)).toBe(true);
    expect(verifyPkceS256(VERIFIER + "x", challenge)).toBe(false);
    // 把 verifier 本身当摘要（即 plain 混淆）必须失败
    expect(verifyPkceS256(VERIFIER, VERIFIER)).toBe(false);
    // 长度不足的 verifier 直接否掉，不做摘要比较
    expect(verifyPkceS256("short", challenge)).toBe(false);
  });
});

describe("不透明访问令牌", () => {
  it("只认 aca_ 前缀；acf_ API Key / JWT / 空串不产生查询哈希", () => {
    const apiKey = accessTokenHashOf("acf_" + "a".repeat(64));
    expect(apiKey.ok).toBe(false);
    if (!isAccessTokenRejected(apiKey)) throw new Error("unreachable");
    expect(apiKey.reason).toBe("missing_prefix");

    const jwt = accessTokenHashOf("eyJhbGciOiJIUzI1NiJ9.e30.sig");
    expect(jwt.ok).toBe(false);

    const truncated = accessTokenHashOf(APP_ACCESS_TOKEN_PREFIX + "abc");
    if (!isAccessTokenRejected(truncated)) throw new Error("unreachable");
    expect(truncated.reason).toBe("bad_length");

    const empty = accessTokenHashOf(undefined);
    if (!isAccessTokenRejected(empty)) throw new Error("unreachable");
    expect(empty.reason).toBe("not_a_string");
  });

  it("签发的令牌以 aca_ 开头、43+ 位，哈希即 sha256 明文（库里只存它）", () => {
    const token = generateAccessToken();
    expect(token.plaintext.startsWith(APP_ACCESS_TOKEN_PREFIX)).toBe(true);
    expect(token.plaintext).toHaveLength(APP_ACCESS_TOKEN_PREFIX.length + 43);
    expect(token.hash).toBe(hashApiKey(token.plaintext));
    expect(token.hash).not.toContain(token.plaintext);
    const shape = accessTokenHashOf(token.plaintext);
    expect(shape.ok).toBe(true);
    if (!shape.ok) throw new Error("unreachable");
    expect(shape.hash).toBe(token.hash);
    expect(ACCESS_TOKEN_TTL_SECONDS).toBe(900);
  });
});

describe("刷新令牌（R40-S10）", () => {
  it("签发的令牌以 rt_ 开头、43+ 位，哈希即 sha256 明文（库里只存它）", () => {
    const token = generateRefreshToken();
    expect(token.plaintext.startsWith(APP_REFRESH_TOKEN_PREFIX)).toBe(true);
    expect(token.plaintext).toHaveLength(APP_REFRESH_TOKEN_PREFIX.length + 43);
    expect(token.hash).toBe(hashApiKey(token.plaintext));
    expect(token.hash).not.toContain(token.plaintext);
    const shape = refreshTokenHashOf(token.plaintext);
    expect(shape.ok).toBe(true);
    if (!shape.ok) throw new Error("unreachable");
    expect(shape.hash).toBe(token.hash);
  });

  it("形态闸：aca_/acf_/空串不产生刷新令牌查询哈希", () => {
    const access = refreshTokenHashOf("aca_" + "a".repeat(43));
    expect(access.ok).toBe(false);
    const apiKey = refreshTokenHashOf("acf_" + "a".repeat(64));
    expect(apiKey.ok).toBe(false);
    const empty = refreshTokenHashOf(undefined);
    if (!isAccessTokenRejected(empty)) throw new Error("unreachable");
    expect(empty.reason).toBe("not_a_string");
  });

  it("parseRefreshTtlDays：缺省/非法回落 7；越界限幅到 1..30", () => {
    expect(parseRefreshTtlDays(undefined)).toBe(7);
    expect(parseRefreshTtlDays("")).toBe(7);
    expect(parseRefreshTtlDays("abc")).toBe(7);
    expect(parseRefreshTtlDays("3")).toBe(3);
    expect(parseRefreshTtlDays("0")).toBe(REFRESH_TOKEN_TTL_DAYS_MIN);
    expect(parseRefreshTtlDays("-5")).toBe(REFRESH_TOKEN_TTL_DAYS_MIN);
    expect(parseRefreshTtlDays("99")).toBe(REFRESH_TOKEN_TTL_DAYS_MAX);
  });
});

describe("buildRedirectUrl", () => {
  it("保留原有查询串并逐项设置 code/state；不重复出现 '?'", () => {
    const url = buildRedirectUrl("https://a.com/cb?tenant=t1", {
      code: "abc",
      state: "s1",
    });
    expect(url.startsWith("https://a.com/cb?")).toBe(true);
    expect(url.split("?").length).toBe(2);
    const parsed = new URL(url);
    expect(parsed.searchParams.get("tenant")).toBe("t1");
    expect(parsed.searchParams.get("code")).toBe("abc");
    expect(parsed.searchParams.get("state")).toBe("s1");
    // undefined 参数不下发（deny 分支没有 code）
    const denied = new URL(
      buildRedirectUrl("https://a.com/cb", {
        error: "access_denied",
        state: undefined,
      }),
    );
    expect(denied.searchParams.get("state")).toBeNull();
    expect(denied.searchParams.get("error")).toBe("access_denied");
  });
});
