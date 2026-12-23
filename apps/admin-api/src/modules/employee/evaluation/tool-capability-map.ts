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
 * 为什么是显式静态表而不是「工具名即能力 key」的隐式推导：
 *   · 工具名与能力 key 是两个命名空间（今天恰好同名只是历史巧合），未来一个
 *     能力可能对应多个工具（如 `notify.send` / `notify.broadcast` 同属一个能力）；
 *   · 静态表让「白名单新增写工具却忘配能力」变成一次**显式的、可见的拒绝**，
 *     而不是静默按工具名放行——后者等于把「认识这个工具」当成「授予这个能力」，
 *     正是 fail-open。
 *
 * 纯函数、零 Nest / IO / DB 依赖，可直接单测（见同目录 __tests__）。
 */

/** 工具 → `Capability.key`。key 严格等于能力注册表里的 `capabilities.key`。 */
const TOOL_CAPABILITY_MAP: Readonly<Record<string, string>> = {
  // P1.2 受控外发例外；能力注册表 key 同名为 `notify.send`（ADR-047 §3 用例同款）。
  "notify.send": "notify.send",
  // P3-B 主管裁决：L2 主管员工的发布版本 capability_set 必须包含该 key，
  // 才可能通过 employee_run/employee_chat 的 E 层能力求值。
  resolve_subordinate_decision: "decision.resolve",
  // ADR-055：派活到本人 personal 执行器；员工发布版本 capability_set 必须
  // 包含该 key（管理员先在能力注册表登记），否则 employee_chat 门禁拒绝。
  dispatch_to_my_node: "node.dispatch",
};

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
