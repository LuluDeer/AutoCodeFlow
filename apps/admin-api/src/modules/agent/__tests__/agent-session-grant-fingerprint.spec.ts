import {
  buildSessionGrantKey,
  isSessionScopeEligible,
} from "../runtime/agent-approvals.service";

/**
 * R92-F3 · 「本会话同参免审」的**精确指纹**（R6 范式：始终允许只认精确命令指纹，
 * 不放宽成通配）。
 *
 * 钉住的性质：
 *  ① 同 (session, tool, argsDigest) → 同一把键（确定性、可重复）；
 *  ② 同会话同工具、**参数不同** → 键不同（不会「同工具全免审」）；
 *  ③ 换会话或换工具 → 键不同；
 *  ④ 键形态 `aprs-<sessionId>-<16 位小写 hex>`（与一次性单 `apr-` 键空间不相交）；
 *  ⑤ 白名单：只有 3 个收敛操作可进；显式排除项 / 未知工具一律不进。
 */

const SESSION = "11111111-1111-1111-1111-111111111111";
const OTHER_SESSION = "22222222-2222-2222-2222-222222222222";
const DIGEST_A = "a".repeat(64);
// 只差最后一个字符：任何「只哈希前缀」的放宽都会让这两者撞成同一把键。
const DIGEST_B = "a".repeat(63) + "b";

describe("R92-F3 · session grant exact-args fingerprint", () => {
  it("same session + same tool + same args digest yields the same key (deterministic)", () => {
    const first = buildSessionGrantKey(SESSION, "stop_deployment", DIGEST_A);
    const second = buildSessionGrantKey(SESSION, "stop_deployment", DIGEST_A);
    expect(first).toBe(second);
  });

  it("same session + same tool + different args digest yields a different key (no wildcard)", () => {
    const a = buildSessionGrantKey(SESSION, "stop_deployment", DIGEST_A);
    const b = buildSessionGrantKey(SESSION, "stop_deployment", DIGEST_B);
    expect(a).not.toBe(b);
  });

  it("different session or different tool yields a different key", () => {
    const base = buildSessionGrantKey(SESSION, "stop_deployment", DIGEST_A);
    expect(
      buildSessionGrantKey(OTHER_SESSION, "stop_deployment", DIGEST_A),
    ).not.toBe(base);
    expect(
      buildSessionGrantKey(SESSION, "rollback_task_version", DIGEST_A),
    ).not.toBe(base);
  });

  it("key shape is aprs-<sessionId>-<16 lowercase hex> and never collides with apr- keys", () => {
    const key = buildSessionGrantKey(SESSION, "stop_deployment", DIGEST_A);
    expect(key.startsWith(`aprs-${SESSION}-`)).toBe(true);
    expect(key).toMatch(/^aprs-[0-9a-f-]+-[0-9a-f]{16}$/);
    expect(key.startsWith("apr-")).toBe(false);
  });

  it("only the three convergence tools are session-grant eligible; excluded/unknown are not", () => {
    expect(isSessionScopeEligible("stop_deployment")).toBe(true);
    expect(isSessionScopeEligible("rollback_task_version")).toBe(true);
    expect(isSessionScopeEligible("upgrade_deployment")).toBe(true);
    expect(isSessionScopeEligible("sop_publish")).toBe(false);
    expect(isSessionScopeEligible("update_task")).toBe(false);
    expect(isSessionScopeEligible("run_command")).toBe(false);
    expect(isSessionScopeEligible("")).toBe(false);
  });
});
