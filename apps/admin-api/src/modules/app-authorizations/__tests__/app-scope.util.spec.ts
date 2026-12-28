import { createHash } from "node:crypto";
import {
  APP_SCOPE_LABELS,
  canonicalScopeOrder,
  describeScopes,
  isScopeRejected,
  normalizeScopes,
  parseScopeParameter,
  riskNotes,
  scopeFingerprint,
} from "../app-scope.util";
import { stableStringify } from "../../sop/sop-frontmatter";

/**
 * scope 词表的三条不变量：未注册词整请求拒、空集不构成授权、指纹与顺序无关。
 *
 * 验收级别：**单测**（纯函数，无 IO）。它不证明库层 CHECK 与并发行为。
 */

const base64url = (buf: Buffer): string =>
  buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

describe("app-scope.util", () => {
  it("未注册词 ⇒ 整请求拒（不做'认识的收下、不认识的忽略'）", () => {
    const checked = normalizeScopes(["task:read", "admin:everything"]);
    // strictNullChecks:false 下 `ok` 不收窄，故走显式守卫（同生产代码的读法）
    if (!isScopeRejected(checked)) throw new Error("expected rejection");
    expect(checked.reason).toBe("unknown_scope");
    // 具体未注册词要回传给调用方（不是静默丢弃）
    expect(checked.unknown).toEqual(["admin:everything"]);
  });

  it("空 scope 数组 / 只有空白词 ⇒ 拒（空集不构成授权）", () => {
    expect(normalizeScopes([]).ok).toBe(false);
    expect(normalizeScopes(["  ", ""]).ok).toBe(false);
    expect(normalizeScopes(undefined).ok).toBe(false);
    expect(normalizeScopes("task:read").ok).toBe(false);
    // 反证：哪怕带上合法的 1 个词，空白词也不影响通过（去空白后仍合法）
    const ok = normalizeScopes([" task:read "]) as {
      ok: true;
      scopes: string[];
    };
    expect(ok.ok).toBe(true);
    expect(ok.scopes).toEqual(["task:read"]);
  });

  it("scopeFingerprint 对顺序不敏感，对内容敏感", () => {
    const a = scopeFingerprint(["task:read", "execution:read"]);
    const b = scopeFingerprint(["execution:read", "task:read"]);
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    // 改任一词即换指纹（这是"再次同意时范围变了没有"的判据）
    expect(scopeFingerprint(["task:read"])).not.toBe(a);
    // 与 stableStringify 口径一致：任何调用方都能用同一份序列化复算出同一指纹
    const recomputed = createHash("sha256")
      .update(
        stableStringify({
          scopes: canonicalScopeOrder(["execution:read", "task:read"]),
        }),
      )
      .digest("hex");
    expect(recomputed).toBe(a);
  });

  it("词表 6 个词、中文标签可解释、风险提示只对写面与读日志", () => {
    expect(Object.keys(APP_SCOPE_LABELS)).toHaveLength(6);
    const described = describeScopes(["execution:read", "task:trigger"]);
    expect(described).toEqual([
      { key: "task:trigger", label: "触发我的任务" },
      { key: "execution:read", label: "读我的执行日志" },
    ]);
    const notes = riskNotes(["task:trigger", "a2a:task:create"]);
    expect(notes.join("|")).toContain("触发你的任务");
    expect(notes.join("|")).toContain("派活");
    // 纯读目录不应出现"能触发"这类最坏情况描述
    expect(riskNotes(["capability:read"]).join("|")).not.toContain("触发");
  });

  it("parseScopeParameter 兼容空格与 + 分隔（表单编码残留）", () => {
    expect(parseScopeParameter("task:read execution:read")).toEqual([
      "task:read",
      "execution:read",
    ]);
    expect(parseScopeParameter("task:read+execution:read")).toEqual([
      "task:read",
      "execution:read",
    ]);
    expect(parseScopeParameter(undefined)).toEqual([]);
    // 与 base64url 的 PKCE 口径无关，这里只是确认测试工具函数可用
    expect(base64url(createHash("sha256").update("x").digest())).toHaveLength(
      43,
    );
  });
});
