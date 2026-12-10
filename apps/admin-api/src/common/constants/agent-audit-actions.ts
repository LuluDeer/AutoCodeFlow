/**
 * R300/R302：Agent 域写入 `audit_logs` 的 action/resource 字面量。
 *
 * 放在 common 层而不是 agent 模块内部，是为了避免 audit 模块为了读面谓词
 * 反向依赖 agent 模块（AgentModule ↔ AuditModule 已单向：controller 持有
 * AuditService，AuditModule 只 exports AuditService，不 import AgentModule）。
 * 两个字面量是「撤销会话级免审授权」这一事实的唯一事实源：写入侧
 * （agent controller）、读面侧（AuditService）、e2e 断言共用同一份，不允许
 * 各自内联字符串漂移。
 */

/** `audit_logs.action`：撤销会话级免审授权（R300 写入 / R302 读面）。 */
export const AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION =
  "agent.session_grant.revoke";

/** `audit_logs.resource`：被撤销的对象类型 = 会话级免审授权行。 */
export const AGENT_SESSION_GRANT_AUDIT_RESOURCE = "agent_session_grant";

/**
 * `audit_logs.action`：导出会话级免审授权清单（R315 写入）。
 *
 * 与撤销动作分开：导出是**读**行为，不能混进撤销历史（`R302` 的读面按
 * action+resource 过滤，混用会让撤销时间线出现「导出」噪音）。
 * resource 仍复用 `agent_session_grant`，便于按对象类型聚合。
 */
export const AGENT_SESSION_GRANT_EXPORT_AUDIT_ACTION =
  "agent.session_grant.export";
