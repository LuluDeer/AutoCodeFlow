import {
  normalizeRevokeReason,
  readRevokeReason,
} from "../agent-grant-revoke-reason";

/**
 * R307-A · 撤销原因写端归一化 / 读端投影的纯函数边界钉子。
 *
 * 写端 `normalizeRevokeReason`：先 `sanitizeSecrets` 脱敏 → trim → 判空；脱敏后为空
 * 或非字符串 ⇒ `undefined`（不落 `reason` 键）。读端 `readRevokeReason`：只做宽松类型
 * 回落，**不二次脱敏**；非字符串 / 空串 / 超长 / 缺失 ⇒ `null`，不抛异常。
 *
 * 装配：纯函数直调，不经控制器 / 守卫 / 管道；1..200 的 400 拒绝由 DTO 校验层负责
 * （见 `__tests__/agent-session-grant-revoke-reason.spec.ts`）。
 */

describe("R307-A · normalizeRevokeReason（写端：脱敏 → trim → 判空）", () => {
  it("① 正常中文原因原样保留（trim 首尾空白）", () => {
    expect(normalizeRevokeReason("策略收紧，主动收回")).toBe(
      "策略收紧，主动收回",
    );
    expect(normalizeRevokeReason("  策略收紧，主动收回  ")).toBe(
      "策略收紧，主动收回",
    );
  });

  it("② 凭据被脱敏：落库文本不含原 token / Bearer 值，占位符存在", () => {
    const out = normalizeRevokeReason("登录异常 token=abc123456 Bearer xyz789");
    expect(out).toBeDefined();
    expect(out).not.toContain("abc123456");
    expect(out).not.toContain("xyz789");
    expect(out).toContain("[REDACTED]");
  });

  it("②-b 批量同款凭据赋值同样脱敏", () => {
    const out = normalizeRevokeReason("回收泄漏 token=secret987654");
    expect(out).not.toContain("secret987654");
    expect(out).toContain("[REDACTED]");
  });

  it("③ 空串 / 纯空格 / 非字符串 / 缺省 ⇒ undefined（不写 reason 键）", () => {
    expect(normalizeRevokeReason("")).toBeUndefined();
    expect(normalizeRevokeReason("   ")).toBeUndefined();
    expect(normalizeRevokeReason(undefined)).toBeUndefined();
    expect(normalizeRevokeReason(null)).toBeUndefined();
    expect(normalizeRevokeReason(12345)).toBeUndefined();
    expect(normalizeRevokeReason({ text: "x" })).toBeUndefined();
  });

  it("④ 超长输入：脱敏后按 200 兜底截断，不抛", () => {
    const out = normalizeRevokeReason("x".repeat(300));
    expect(out).toBeDefined();
    expect(out?.length).toBeLessThanOrEqual(200);
  });
});

describe("R307-A · readRevokeReason（读端：宽松回落，不二次脱敏）", () => {
  it("① 字符串 trim 后透出", () => {
    expect(readRevokeReason({ reason: "  主动收回，策略已切换  " })).toBe(
      "主动收回，策略已切换",
    );
  });

  it("② 旧审计行无 reason 键 / detail 为 null / 非对象 ⇒ null，不抛", () => {
    expect(readRevokeReason({ sessionId: "s-1" })).toBeNull();
    expect(readRevokeReason(null)).toBeNull();
    expect(readRevokeReason(undefined)).toBeNull();
    expect(readRevokeReason("not-an-object")).toBeNull();
    expect(readRevokeReason(123)).toBeNull();
  });

  it("③ reason 非字符串（数字 / 对象）⇒ null，不抛", () => {
    expect(readRevokeReason({ reason: 12345 })).toBeNull();
    expect(readRevokeReason({ reason: { text: "x" } })).toBeNull();
  });

  it("④ 空串 / 纯空格 / 超长（>200）⇒ null，不抛（脏数据兜底）", () => {
    expect(readRevokeReason({ reason: "" })).toBeNull();
    expect(readRevokeReason({ reason: "   " })).toBeNull();
    expect(readRevokeReason({ reason: "x".repeat(201) })).toBeNull();
    expect(readRevokeReason({ reason: "x".repeat(200) })).toBe("x".repeat(200));
  });

  it("⑤ 读面不二次脱敏：已脱敏文本原样返回，占位符不被改写", () => {
    const alreadySanitized = "策略收紧 [REDACTED] 主动收回";
    expect(readRevokeReason({ reason: alreadySanitized })).toBe(
      alreadySanitized,
    );
  });
});
