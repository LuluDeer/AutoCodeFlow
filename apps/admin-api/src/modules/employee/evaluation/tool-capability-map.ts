/**
 * 数字员工 Phase 1 · `employee_run` 副作用工具 → `Capability.key` 静态映射（R287-A）。
 *
 * ⚠️ **新增写/外发工具必须同时在本表登记映射，否则 fail-closed。**
 * `SESSION_TOOL_ALLOWLIST.employee_run` 的只读面由 tier 自动放行，无需登记；
 * 但任何非 read tier（`write` / `dangerous`）的白名单工具都必须在此给出
 * **能力注册表的 `Capability.key`**（不是工具名、不是自定义串）。未登记的工具
 * 经 `resolveToolCapability` 返回 `unmapped`，`EmployeeEvaluationService`
 * 按 `NOT_IN_EMPLOYEE` + `details.reasonDetail='UNMAPPED_TOOL'` fail-closed 拒绝，
 * 并在 `audit_action` 以 `tool:<name>` 留下可检索的拒绝行。
 *
 * ## 表从哪来（Wave 33 · C01：只留一处真值）
 *
 * 本文件的「工具 → 能力」表是**派生**的，唯一的字面量在
 * `agent/tools/tool-surface-projection.ts` 的 `CAPABILITY_TO_TOOLS`（能力 → 工具）。
 *
 * 为什么不再手写第二张表：能力面与工具面要的是**同一份**映射的两个方向——
 * 求值侧读「这次调用需要什么能力」（工具 → 能力），投影侧读「这份授予能看见哪些工具」
 * （能力 → 工具）。两张手写表一旦有人只改一边，就会出现「求值放行 A 能力、
 * 投影却按 B 能力裁剪」的静默漂移，而两边的测试都各自绿。派生保证：改一处，
 * 两个方向同时变，且 `__tests__/tool-capability-map.spec.ts` 的白名单覆盖断言仍然有效。
 *
 * 为什么是显式静态表而不是「工具名即能力 key」的隐式推导：
 *   · 工具名与能力 key 是两个命名空间（今天恰好同名只是历史巧合），未来一个
 *     能力可能对应多个工具（如 `notify.send` / `notify.broadcast` 同属一个能力）；
 *   · 静态表让「白名单新增写工具却忘配能力」变成一次**显式的、可见的拒绝**，
 *     而不是静默按工具名放行——后者等于把「认识这个工具」当成「授予这个能力」，
 *     正是 fail-open。
 *
 * 纯函数、零 Nest / IO / DB 依赖，可直接单测（见同目录 __tests__）。
 */

import { CAPABILITY_TO_TOOLS } from "../../agent/tools/tool-surface-projection";

/**
 * 由 {@link CAPABILITY_TO_TOOLS} 反演出的「工具 → `Capability.key`」。
 *
 * 反函数要求**一个工具只挂一个能力**：若两个能力都映射到同一个工具，这里无法
 * 决定该用哪个 key 求值——那种歧义必须在模块加载时炸掉（装配错误应当显式失败），
 * 而不是按 `Object.entries` 的顺序静默取最后一个。
 */
const TOOL_CAPABILITY_MAP: Readonly<Record<string, string>> = (() => {
  const out: Record<string, string> = {};
  for (const [capabilityKey, tools] of Object.entries(CAPABILITY_TO_TOOLS)) {
    for (const toolName of tools) {
      const existing = out[toolName];
      if (existing !== undefined && existing !== capabilityKey) {
        throw new Error(
          `CAPABILITY_TO_TOOLS 不自洽：工具 ${toolName} 同时挂在能力 ` +
            `${existing} 与 ${capabilityKey} 上——「工具 → 能力」不是反函数，` +
            `求值侧无法判定该用哪个 key。`,
        );
      }
      out[toolName] = capabilityKey;
    }
  }
  return Object.freeze(out);
})();

export type ToolCapabilityResolution =
  | { status: "not-required" }
  | { status: "mapped"; capabilityKey: string }
  | { status: "unmapped" };

/**
 * 解析一次 `employee_run` 工具调用需要的能力 key。
 *
 * - `tier === "read"` ⇒ `not-required`：只读工具不要求能力、不写审计、不进求值；
 * - 非 read 且在表内 ⇒ `mapped`，`capabilityKey` 为 `Capability.key`；
 * - 非 read 且不在表内 ⇒ `unmapped`（上层必须 fail-closed 拒绝）。
 *
 * `toolName` 为空/非字符串也归 `unmapped`——不能因为坏参数退化成「无需能力」。
 */
export function resolveToolCapability(
  toolName: string,
  tier: string,
): ToolCapabilityResolution {
  if (tier === "read") return { status: "not-required" };
  const trimmed = toolName.trim();
  if (!trimmed) return { status: "unmapped" };
  const capabilityKey = TOOL_CAPABILITY_MAP[trimmed];
  return typeof capabilityKey === "string" && capabilityKey.trim()
    ? { status: "mapped", capabilityKey }
    : { status: "unmapped" };
}

/** 已登记的工具名（供守卫/单测核对白名单覆盖，不用于放行判定）。 */
export function mappedToolNames(): readonly string[] {
  return Object.keys(TOOL_CAPABILITY_MAP);
}
