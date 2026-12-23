/**
 * A2A 鉴权纯判定层单测：能力词 + 版本协商 + 主体读取。
 */
import { AppError } from "../../../common/errors/app-error";
import {
  assertA2aProtocolVersion,
  hasA2aWord,
  readA2aPrincipal,
  requireA2aPrincipal,
  type A2aPrincipal,
} from "../a2a-auth.util";
import { A2A_PRINCIPAL_REQUEST_KEY } from "../a2a-auth.util";

function principal(): A2aPrincipal {
  return {
    apiKeyId: 3,
    userId: 9,
    keyPrefix: "acf_1234",
    scope: "readonly",
    words: ["a2a:task:create"],
    principalKind: "user",
    agentRef: null,
  };
}

describe("a2a-auth.util · 能力词", () => {
  it("精确词匹配（不做前缀/通配）", () => {
    expect(hasA2aWord(["a2a:task:create"], "a2a:task:create")).toBe(true);
    expect(hasA2aWord(["a2a:task:create"], "a2a:task:read")).toBe(false);
    expect(hasA2aWord(["a2a"], "a2a:task:create")).toBe(false);
    expect(hasA2aWord([], "a2a:task:create")).toBe(false);
    expect(hasA2aWord(null, "a2a:task:create")).toBe(false);
  });

  it("旧 scope 三档不参与判定：readonly 的 key 带词即可派活", () => {
    const p = principal();
    expect(p.scope).toBe("readonly");
    expect(hasA2aWord(p.words, "a2a:task:create")).toBe(true);
  });
});

describe("a2a-auth.util · 版本协商", () => {
  it("头缺席 / 空值 ⇒ 按当前版本处理", () => {
    expect(() => assertA2aProtocolVersion(undefined)).not.toThrow();
    expect(() => assertA2aProtocolVersion(null)).not.toThrow();
    expect(() => assertA2aProtocolVersion("  ")).not.toThrow();
  });

  it("支持版本 ⇒ 通过", () => {
    expect(() => assertA2aProtocolVersion("1")).not.toThrow();
  });

  it("未知版本 ⇒ 400 A2A_UNSUPPORTED_PROTOCOL_VERSION 且回支持区间", () => {
    try {
      assertA2aProtocolVersion("9");
      throw new Error("应当抛错");
    } catch (err: unknown) {
      // 注意：AppError 构造时会改写原型链（挂到 NestJS 内置异常上），
      // 故这里按 errorCode + HTTP 状态断言，而不是 instanceof AppError。
      const appError = err as AppError;
      expect(appError).toHaveProperty(
        "errorCode",
        "A2A_UNSUPPORTED_PROTOCOL_VERSION",
      );
      expect(appError.getStatus()).toBe(400);
      expect(JSON.stringify(appError.params)).toContain("1");
    }
  });

  it("重复头（数组）不给歧义留口子 ⇒ 拒绝", () => {
    expect(() => assertA2aProtocolVersion(["1", "2"])).toThrow(
      /不支持的 A2A 协议版本/,
    );
  });
});

describe("a2a-auth.util · 主体读取", () => {
  it("读不到主体 ⇒ requireA2aPrincipal 抛 401（不是 500）", () => {
    try {
      requireA2aPrincipal({});
      throw new Error("应当抛错");
    } catch (err: unknown) {
      expect(err).toHaveProperty("errorCode", "API_KEY_INVALID");
      expect((err as AppError).getStatus()).toBe(401);
    }
  });

  it("挂上主体后原样取回", () => {
    const p = principal();
    const req = { [A2A_PRINCIPAL_REQUEST_KEY]: p };
    expect(readA2aPrincipal(req)).toBe(p);
    expect(requireA2aPrincipal(req)).toBe(p);
  });
});
