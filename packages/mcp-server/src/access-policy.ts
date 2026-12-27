/**
 * PKG-03（S4-4）：MCP 工具面的破坏性收敛闸。
 *
 * ## 背景
 * 此前 67 个工具凭一个环境变量凭据全权可用，其中含 delete_* / kill_execution /
 * approve_deployment / rollback_task_version 等破坏性动作；MCP 侧没有只读开关、
 * 没有工具级白名单，唯一闸门是后端角色校验。CLI 侧同类动作有 `-y/--yes` 硬闸，
 * MCP 侧此前无对应物。
 *
 * ## 三档分级
 * - `readonly`：只读（GET / 纯检索）。任何模式下始终可用。
 * - `mutating`：写操作（创建 / 更新配置 / 触发 / 重跑 / 导入 / 发消息）。默认可用；
 *   只读模式下被拒绝。
 * - `destructive`：破坏性 / 高影响动作（删除、强杀、停部署、审批驳回、版本回滚、
 *   取消会话等）。**默认禁用**，必须显式开启；只读模式下同样被拒绝。
 *
 * ## 环境变量
 * - `AUTOCODEFLOW_MCP_READONLY=1`：只读模式，拒绝全部 mutating / destructive 工具，
 *   readonly 工具不受影响。
 * - `AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE`：破坏性工具显式白名单，逗号分隔；
 *   `*` 或 `all` 放行全部破坏性工具。未设置 / 为空时，破坏性工具默认拒绝。
 *
 * 本模块不碰 MCP / zod，分级表与判定都是纯函数，便于单测注入策略。
 */

/** 工具分级。 */
export type ToolTier = "readonly" | "mutating" | "destructive";

/**
 * 100 个已注册工具的静态分级表（事实源）。
 *
 * 定级依据：SDK 注解（readOnlyHint / destructiveHint）+ HTTP 方法 + 语义复核。
 * `access-policy.test.ts` 守两条不变量：
 *  1. 本表键集合 == 运行时 `register*Tools` 实际注册集合（防新增工具漏定级）；
 *  2. 注解 readOnlyHint:true 的工具必须落在 readonly，destructiveHint:true 的必须落在 destructive。
 */
export const TOOL_TIERS: Readonly<Record<string, ToolTier>> = {
  // ---- 只读（66） ----
  tool_search: "readonly",
  list_applications: "readonly",
  get_application: "readonly",
  list_mutex_groups: "readonly",
  get_execution_timeline: "readonly",
  list_dead_letters: "readonly",
  get_scheduler_health: "readonly",
  sop_list: "readonly",
  sop_get: "readonly",
  sop_assignments_pending: "readonly",
  agent_session_list: "readonly",
  agent_session_get: "readonly",
  list_audit_logs: "readonly",
  list_pending_approvals: "readonly",
  list_deployments: "readonly",
  list_executors: "readonly",
  get_executor: "readonly",
  get_executor_metrics: "readonly",
  list_projects: "readonly",
  get_project_members: "readonly",
  get_my_project_roles: "readonly",
  list_tasks: "readonly",
  get_task: "readonly",
  list_executions: "readonly",
  get_execution: "readonly",
  get_execution_stats: "readonly",
  get_execution_logs: "readonly",
  export_task: "readonly",
  list_task_templates: "readonly",
  list_task_versions: "readonly",
  compare_task_versions: "readonly",
  list_artifacts: "readonly",
  employee_list: "readonly",
  employee_sessions: "readonly",
  employee_task_board: "readonly",
  get_presence_overview: "readonly",
  export_session_markdown: "readonly",
  list_prompt_snippets: "readonly",
  get_event_subscriptions_health: "readonly",
  list_expiring_credentials: "readonly",
  search_mcp_cached_tools: "readonly",
  verify_evidence_pack: "readonly",
  compare_task_executions: "readonly",
  get_ops_briefing: "readonly",
  preflight_employee: "readonly",
  diff_sop_versions: "readonly",
  explain_policy: "readonly",
  simulate_change_impact: "readonly",
  check_maintenance_windows: "readonly",
  get_delivery_diagnostics: "readonly",
  run_control_plane_doctor: "readonly",
  preview_doctor_fix: "readonly",
  preview_env_promotion: "readonly",
  list_orchestration_blueprints: "readonly",
  classify_shell_readonly: "readonly",
  inspect_cron_fleet_clashes: "readonly",
  inspect_capability_surface: "readonly",
  search_mcp_tools_bm25: "readonly",
  get_dependency_dag_graph: "readonly",
  get_employee_skill_matrix: "readonly",
  preflight_tool_call_sandbox: "readonly",
  simulate_llm_failover_chaos: "readonly",
  list_mcp_hub_profiles: "readonly",
  list_employee_roundtables: "readonly",
  get_kb_index_health: "readonly",
  get_traffic_lanes_status: "readonly",

  // ---- 可变写操作（15） ----
  create_application: "mutating",
  analyze_application: "mutating",
  create_mutex_group: "mutating",
  trigger_task: "mutating",
  analyze_execution: "mutating",
  suggest_schedule: "mutating",
  retry_execution: "mutating",
  resume_task: "mutating",
  import_task: "mutating",
  create_task_from_template: "mutating",
  create_task: "mutating",
  send_agent_message: "mutating",
  employee_chat_start: "mutating",
  render_prompt_snippet: "mutating",
  probe_mcp_server: "mutating",

  // ---- 破坏性 / 高影响（19） ----
  update_application: "destructive",
  delete_application: "destructive",
  update_mutex_group: "destructive",
  delete_mutex_group: "destructive",
  sop_clarification_reply: "destructive",
  approve_deployment: "destructive",
  reject_deployment: "destructive",
  cancel_deployment: "destructive",
  deploy_application: "destructive",
  deploy_app: "destructive",
  upgrade_deployment: "destructive",
  stop_deployment: "destructive",
  kill_execution: "destructive",
  pause_task: "destructive",
  update_task: "destructive",
  rollback_task_version: "destructive",
  delete_task: "destructive",
  cancel_agent_session: "destructive",
  decide_agent_approval: "destructive",
};

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

/** 未登记进分级表的工具按破坏性处理（fail-closed：新增工具不会默认放行）。 */
export function tierOf(toolName: string): ToolTier {
  return TOOL_TIERS[toolName] ?? "destructive";
}

/** 收敛后的访问策略。 */
export interface AccessPolicy {
  /** 只读模式：拒绝全部 mutating / destructive。 */
  readonlyMode: boolean;
  /** 破坏性工具白名单；`"*"` 表示放行全部。 */
  allowDestructive: Set<string> | "*";
}

const TRUTHY = new Set(["1", "true", "yes", "on"]);

function isTruthy(value: string | undefined): boolean {
  return typeof value === "string" && TRUTHY.has(value.trim().toLowerCase());
}

/**
 * 从环境变量解析访问策略。env 可注入便于单测；默认读 `process.env`。
 * 懒读取：每次启动解析一次，测试可直接构造 AccessPolicy 传入守卫。
 */
export function readAccessPolicy(
  env: NodeJS.ProcessEnv = process.env,
): AccessPolicy {
  const readonlyMode = isTruthy(env.AUTOCODEFLOW_MCP_READONLY);
  const raw = (env.AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE ?? "").trim();
  if (/^\*$|^all$/i.test(raw)) {
    return { readonlyMode, allowDestructive: "*" };
  }
  const allowDestructive = new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
  return { readonlyMode, allowDestructive };
}

/** 拒绝原因机读码（与既有工具错误面同口径，供 agent 按码分支）。 */
export type DenyReason = "readonly_mode" | "destructive_disabled";

/** 拒绝错误码（与 text 载荷 `error` 及 structuredContent.errorCode 同口径）。 */
export type DenyErrorCode =
  | "MCP_READONLY_MODE"
  | "MCP_DESTRUCTIVE_TOOL_DISABLED"
  | "ACCESS_DENIED";

export interface AccessDecision {
  allowed: boolean;
  tier?: ToolTier;
  denyReason?: DenyReason;
  errorCode?: DenyErrorCode;
}

/**
 * 纯函数判定：某工具在给定策略下是否放行。
 * - readonly：始终放行。
 * - 只读模式：mutating / destructive 一律拒绝。
 * - destructive：仅在白名单或 wildcard 下放行，否则默认拒绝。
 * - mutating：默认放行（只读模式除外）。
 */
export function decideAccess(
  toolName: string,
  tier: ToolTier,
  policy: AccessPolicy,
): AccessDecision {
  if (tier === "readonly") return { allowed: true, tier };
  if (policy.readonlyMode) {
    return {
      allowed: false,
      tier,
      denyReason: "readonly_mode",
      errorCode: "MCP_READONLY_MODE",
    };
  }
  if (tier === "destructive") {
    const allowed =
      policy.allowDestructive === "*" || policy.allowDestructive.has(toolName);
    return allowed
      ? { allowed: true, tier }
      : {
          allowed: false,
          tier,
          denyReason: "destructive_disabled",
          errorCode: "MCP_DESTRUCTIVE_TOOL_DISABLED",
        };
  }
  return { allowed: true, tier };
}

/** 拒绝回执：与既有 `JSON_ERROR` 同形（isError:true + 结构化 JSON 文本 + structuredContent）。 */
export function denyAccessResult(
  toolName: string,
  tier: ToolTier,
  reason: DenyReason,
): {
  content: Array<{ type: "text"; text: string }>;
  isError: true;
  structuredContent: {
    ok: false;
    errorCode: DenyErrorCode;
    tier: ToolTier;
    tool: string;
  };
} {
  const errorCode: DenyErrorCode =
    reason === "readonly_mode"
      ? "MCP_READONLY_MODE"
      : reason === "destructive_disabled"
        ? "MCP_DESTRUCTIVE_TOOL_DISABLED"
        : "ACCESS_DENIED";
  const guidance =
    reason === "readonly_mode"
      ? `The server is running in read-only mode (AUTOCODEFLOW_MCP_READONLY=1), which rejects every write/destructive tool. Re-start without AUTOCODEFLOW_MCP_READONLY to allow write tools; read-only tools remain available.`
      : `This destructive tool is disabled by default. To enable it, restart with AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE="${toolName}" (comma-separated list, or "*" to allow all destructive tools). Read-only tools are always available.`;
  const body = {
    error: errorCode,
    tool: toolName,
    tier,
    message: `Tool "${toolName}" is blocked: ${guidance}`,
    guidance,
  };
  return {
    content: [{ type: "text" as const, text: JSON.stringify(body, null, 2) }],
    isError: true as const,
    structuredContent: {
      ok: false as const,
      errorCode,
      tier,
      tool: toolName,
    },
  };
}

/**
 * PKG-03：在注册层包一层访问闸。
 *
 * 拦截 `server.tool(...)` 注册，在原 handler 之前先跑 `decideAccess`；拒绝时直接返回
 * 结构化错误回执，**不发 HTTP**。只读工具不受影响；既有注册块的 name/description/
 * schema/注解逐字不动（与 `withStructuredToolErrors` 同一 Proxy 套路，可叠加）。
 */
export function withAccessGuard(server: McpServer, policy: AccessPolicy): McpServer {
  return new Proxy(server, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      if (prop !== "tool" || typeof value !== "function") return value;
      const register = value as (...args: unknown[]) => unknown;
      return (...args: unknown[]) => {
        const toolName = String(args[0]);
        const tier = tierOf(toolName);
        const handler = args[args.length - 1];
        if (typeof handler !== "function") {
          return register.apply(target, args);
        }
        args[args.length - 1] = async (...handlerArgs: unknown[]) => {
          const decision = decideAccess(toolName, tier, policy);
          if (!decision.allowed) {
            return denyAccessResult(
              toolName,
              tier,
              decision.denyReason ?? "destructive_disabled",
            );
          }
          return (handler as (...a: unknown[]) => unknown)(...handlerArgs);
        };
        return register.apply(target, args);
      };
    },
  });
}
