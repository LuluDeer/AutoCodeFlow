import {
  MAX_REDIRECT_URIS,
  checkRedirectUri,
  checkRedirectUriList,
  decideRedirect,
  matchesRedirectUri,
} from "../app-client-redirect.util";

/**
 * P0-1 回调白名单纯判定的**反证矩阵**。
 *
 * 每条用例只证明一件事：这个形状会不会被放行。核心断言是「精确匹配」——
 * 只要有任何一条放宽（前缀 / 通配 / 子域 / 归一化后相等），授权码将来就能被
 * 投递到攻击者域名，等价于令牌分发。
 */

const ACTIVE_CLIENT = {
  status: "active" as const,
  revokedAt: null,
  redirectUris: ["https://a.com/cb"],
};

const REVOKED_CLIENT = {
  status: "revoked" as const,
  revokedAt: new Date("2026-12-23T00:00:00Z"),
  redirectUris: ["https://a.com/cb"],
};

describe("app-client-redirect.util — 单条校验", () => {
  it("接受规范形态的 https 绝对地址（含路径查询串）", () => {
    for (const uri of [
      "https://a.com/cb",
      "https://a.com/cb?x=1&y=2",
      "https://a.com:8443/callback/path",
      "https://a.com/",
    ]) {
      const r = checkRedirectUri(uri);
      expect(r).toEqual({ ok: true, uri });
    }
  });

  it("拒绝非 https（http / 自定义 scheme 一律拒——回调必须是加密信道）", () => {
    expect(checkRedirectUri("http://a.com/cb")).toEqual({
      ok: false,
      reason: "not_https",
    });
    expect(checkRedirectUri("ftp://a.com/cb")).toEqual({
      ok: false,
      reason: "not_https",
    });
    expect(checkRedirectUri("javascript:alert(1)")).toEqual({
      ok: false,
      reason: "not_https",
    });
  });

  it("拒绝通配写法（防「注册根域名、匹配所有子路径」）", () => {
    expect(checkRedirectUri("https://a.com/*")).toEqual({
      ok: false,
      reason: "wildcard_not_allowed",
    });
    expect(checkRedirectUri("https://*.a.com/cb")).toEqual({
      ok: false,
      reason: "wildcard_not_allowed",
    });
  });

  it("拒绝 fragment 与 userinfo", () => {
    expect(checkRedirectUri("https://a.com/cb#frag")).toEqual({
      ok: false,
      reason: "has_fragment",
    });
    expect(checkRedirectUri("https://user:pw@a.com/cb")).toEqual({
      ok: false,
      reason: "has_userinfo",
    });
  });

  it("拒绝非规范形态：.. 相对段、大写主机、默认端口、空路径", () => {
    expect(checkRedirectUri("https://a.com/cb/../evil")).toEqual({
      ok: false,
      reason: "not_canonical",
    });
    expect(checkRedirectUri("https://a.com/./cb")).toEqual({
      ok: false,
      reason: "not_canonical",
    });
    expect(checkRedirectUri("https://A.com/cb")).toEqual({
      ok: false,
      reason: "not_canonical",
    });
    expect(checkRedirectUri("https://a.com:443/cb")).toEqual({
      ok: false,
      reason: "not_canonical",
    });
    expect(checkRedirectUri("https://a.com")).toEqual({
      ok: false,
      reason: "not_canonical",
    });
  });

  it("拒绝空 / 非字符串 / 超长", () => {
    expect(checkRedirectUri("")).toEqual({ ok: false, reason: "blank" });
    expect(checkRedirectUri("   ")).toEqual({ ok: false, reason: "blank" });
    expect(checkRedirectUri(42)).toEqual({ ok: false, reason: "not_a_string" });
    expect(checkRedirectUri(null)).toEqual({
      ok: false,
      reason: "not_a_string",
    });
    expect(checkRedirectUri("https://a.com/" + "x".repeat(2100))).toEqual({
      ok: false,
      reason: "too_long",
    });
  });

  it("首尾空白被修剪（复制粘贴噪声），修剪后仍是规范形态才接受", () => {
    expect(checkRedirectUri("  https://a.com/cb  ")).toEqual({
      ok: true,
      uri: "https://a.com/cb",
    });
  });
});

describe("app-client-redirect.util — 整份白名单", () => {
  it("逐条校验并返回规范化后的数组", () => {
    expect(
      checkRedirectUriList([" https://a.com/cb ", "https://b.com/cb2"]),
    ).toEqual({ ok: true, uris: ["https://a.com/cb", "https://b.com/cb2"] });
  });

  it("给出失败条目的 0 基下标（上层据此渲染 1 基提示）", () => {
    expect(
      checkRedirectUriList(["https://a.com/cb", "http://b.com/cb"]),
    ).toEqual({ ok: false, index: 1, reason: "not_https" });
  });

  it("拒绝重复项（同一地址写两遍会让「行内容 = 用户看到的白名单」不再成立）", () => {
    expect(
      checkRedirectUriList(["https://a.com/cb", " https://a.com/cb "]),
    ).toEqual({ ok: false, index: 1, reason: "duplicate" });
  });

  it("拒绝超过上限的条数", () => {
    const many = Array.from(
      { length: MAX_REDIRECT_URIS + 1 },
      (_, i) => `https://a.com/cb${i}`,
    );
    // 用 toMatchObject 而不是先 if (!r.ok) 再读 r.reason：本仓 tsconfig 关掉了
    // strictNullChecks，判别联合不会自动收窄（同 checkRedirectUri 的类型守卫注释）。
    expect(checkRedirectUriList(many)).toMatchObject({
      ok: false,
      reason: "too_many",
    });
  });

  it("空数组合法（空集不构成授权：不是错误，但也匹配不了任何回调）", () => {
    expect(checkRedirectUriList([])).toEqual({ ok: true, uris: [] });
  });
});

describe("app-client-redirect.util — 精确匹配（反证）", () => {
  it("逐字节相等才命中", () => {
    expect(matchesRedirectUri(["https://a.com/cb"], "https://a.com/cb")).toBe(
      true,
    );
  });

  it("不匹配「同址的另一种写法」：尾斜杠、大写主机、默认端口", () => {
    expect(matchesRedirectUri(["https://a.com/cb"], "https://a.com/cb/")).toBe(
      false,
    );
    expect(matchesRedirectUri(["https://a.com/cb"], "https://A.com/cb")).toBe(
      false,
    );
    expect(
      matchesRedirectUri(["https://a.com/cb"], "https://a.com:443/cb"),
    ).toBe(false);
  });

  it("不匹配子域（前缀/后缀都不得放宽）", () => {
    expect(
      matchesRedirectUri(["https://a.com/cb"], "https://sub.a.com/cb"),
    ).toBe(false);
    expect(
      matchesRedirectUri(["https://a.com/cb"], "https://a.com.evil.com/cb"),
    ).toBe(false);
  });

  it("不匹配路径穿越形态 https://a.com/cb/../evil", () => {
    expect(
      matchesRedirectUri(["https://a.com/cb"], "https://a.com/cb/../evil"),
    ).toBe(false);
    // 反向：即便白名单里（历史脏数据）存了穿越形态，也不等于放行别的路径。
    expect(
      matchesRedirectUri(["https://a.com/cb/../evil"], "https://a.com/cb"),
    ).toBe(false);
  });

  it("空白名单恒不匹配（空集不构成任何授权）", () => {
    expect(matchesRedirectUri([], "https://a.com/cb")).toBe(false);
  });
});

describe("app-client-redirect.util — decideRedirect（唯一入口判据）", () => {
  it("active + 已登记 → allowed，并回显规范化后的地址", () => {
    expect(decideRedirect(ACTIVE_CLIENT, " https://a.com/cb ")).toEqual({
      allowed: true,
      redirectUri: "https://a.com/cb",
    });
  });

  it("未登记 → unregistered_redirect_uri（不回退到「同主机任意路径」）", () => {
    expect(decideRedirect(ACTIVE_CLIENT, "https://a.com/cb2")).toEqual({
      allowed: false,
      reason: "unregistered_redirect_uri",
    });
  });

  it("非法形态 → invalid_redirect_uri，并带具体原因", () => {
    expect(decideRedirect(ACTIVE_CLIENT, "https://a.com/cb/../evil")).toEqual({
      allowed: false,
      reason: "invalid_redirect_uri",
      detail: "not_canonical",
    });
    expect(decideRedirect(ACTIVE_CLIENT, "http://a.com/cb")).toEqual({
      allowed: false,
      reason: "invalid_redirect_uri",
      detail: "not_https",
    });
  });

  it("已撤销 → client_revoked（**即使回调地址完全匹配**，撤销压过白名单）", () => {
    expect(decideRedirect(REVOKED_CLIENT, "https://a.com/cb")).toEqual({
      allowed: false,
      reason: "client_revoked",
    });
  });
});
