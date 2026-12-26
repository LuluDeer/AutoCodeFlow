/**
 * Unified Blast-Radius Change Impact Simulator — 领域类型与目录定义。
 *
 * 严格只读、零迁移：通过参数化只读 SQL 遍历 AutoCodeFlow 既有资产依赖图，
 * 在管理员执行停用、删除、废弃或维护窗口操作前量化爆炸半径、单点故障（SPOF）、
 * 预估日运行受影响量与有序前置缓解清单。
 */

export const CHANGE_IMPACT_TARGET_KINDS = [
  "executor",
  "mcp_server",
  "ai_provider",
  "kb_doc",
  "employee",
  "sop",
] as const;

export type ChangeImpactTargetKind =
  (typeof CHANGE_IMPACT_TARGET_KINDS)[number];

export const CHANGE_IMPACT_PROPOSED_ACTIONS = [
  "disable",
  "delete",
  "deprecate",
  "maintenance",
] as const;

export type ChangeImpactProposedAction =
  (typeof CHANGE_IMPACT_PROPOSED_ACTIONS)[number];

export const CHANGE_IMPACT_RISK_LEVELS = [
  "safe",
  "low",
  "medium",
  "high",
  "critical",
] as const;

export type ChangeImpactRiskLevel = (typeof CHANGE_IMPACT_RISK_LEVELS)[number];

export const CHANGE_IMPACT_SEVERITIES = [
  "info",
  "low",
  "medium",
  "high",
  "critical",
] as const;

export type ChangeImpactSeverity = (typeof CHANGE_IMPACT_SEVERITIES)[number];

export type ChangeImpactRemediationPriority = "p0" | "p1" | "p2";

export type ChangeImpactGroupKey =
  | "tasks"
  | "orchestrationGraphs"
  | "inboundTriggers"
  | "sopAssignments"
  | "sessionFolders"
  | "employeeVersions"
  | "employeeGrants"
  | "agentSessions"
  | "sops"
  | "aiRoutes"
  | "llmGatewayAliases"
  | "llmGatewayRoutingVariants"
  | "llmGatewayKeyPolicies"
  | "modelPresets"
  | "sessionModelPreferences"
  | "kbShareLinks"
  | "dutyCharters"
  | "employeeTriggers"
  | "channelRoutes"
  | "employeeDelegations"
  | "subordinateEmployees";

export interface ChangeImpactTargetInfo {
  kind: ChangeImpactTargetKind;
  id: string;
  name: string;
  status: string | null;
  route: string;
  metadata?: Record<string, unknown>;
}

export interface ChangeImpactAffectedItem {
  id: string;
  name: string;
  assetType: ChangeImpactGroupKey;
  status: string | null;
  severity: ChangeImpactSeverity;
  isSpof: boolean;
  reason: string;
  route: string;
  estimatedDailyRuns: number;
  metadata?: Record<string, unknown>;
}

export interface ChangeImpactAffectedGroup {
  groupKey: ChangeImpactGroupKey;
  label: string;
  count: number;
  criticalCount: number;
  spofCount: number;
  estimatedDailyRunsImpacted: number;
  truncated: boolean;
  items: ChangeImpactAffectedItem[];
}

export interface ChangeImpactSummary {
  totalAffectedAssets: number;
  criticalCount: number;
  spofCount: number;
  estimatedDailyRunsImpacted: number;
}

export interface ChangeImpactRemediationStep {
  order: number;
  priority: ChangeImpactRemediationPriority;
  code: string;
  title: string;
  detail: string;
  route?: string;
}

export interface ChangeImpactDegradedSource {
  source: string;
  reason: string;
}

export interface ChangeImpactSimulationResult {
  simulatedAt: string;
  target: ChangeImpactTargetInfo;
  proposedAction: ChangeImpactProposedAction;
  blastRadiusScore: number;
  riskLevel: ChangeImpactRiskLevel;
  summary: ChangeImpactSummary;
  affectedGroups: ChangeImpactAffectedGroup[];
  remediationChecklist: ChangeImpactRemediationStep[];
  degradedSources: ChangeImpactDegradedSource[];
}

export interface ChangeImpactTargetKindCatalogItem {
  kind: ChangeImpactTargetKind;
  label: string;
  description: string;
  idHint: string;
  inspectedSources: readonly string[];
}

export interface ChangeImpactActionCatalogItem {
  action: ChangeImpactProposedAction;
  label: string;
  description: string;
  severityWeight: number;
}

export interface ChangeImpactTargetsCatalog {
  targetKinds: readonly ChangeImpactTargetKindCatalogItem[];
  proposedActions: readonly ChangeImpactActionCatalogItem[];
}

export const CHANGE_IMPACT_TARGET_CATALOG: readonly ChangeImpactTargetKindCatalogItem[] =
  [
    {
      kind: "executor",
      label: "执行器节点",
      description:
        "评估下线、停用或维护执行器对定时/周期/Webhook 任务、编排 DAG 节点、入站触发器、在途 SOP 指派与默认工作区的影响，并识别无备援的固定绑定单点故障（SPOF）。",
      idHint: "执行器 UUID 或 appName",
      inspectedSources: [
        "executors",
        "tasks",
        "orchestration_node",
        "agent_inbound_triggers",
        "sop_assignments",
        "agent_session_folders",
      ],
    },
    {
      kind: "mcp_server",
      label: "外部 MCP 服务器",
      description:
        "评估停用或删除外部 MCP 服务器对数字员工发布版本能力集、细粒度工具授权、活跃 Agent 会话、近期工具调用频次与依赖 SOP 的影响。",
      idHint: "MCP 服务器 UUID 或名称",
      inspectedSources: [
        "mcp_client_servers",
        "employee_version",
        "employee_grant",
        "agent_sessions",
        "agent_tool_calls",
        "sops",
      ],
    },
    {
      kind: "ai_provider",
      label: "AI 模型接入 / Provider",
      description:
        "评估停用、废弃或维护 AI Provider（或 provider/model）对用途路由、备选链覆盖率、LLM 网关别名与变体策略、会话模型偏好、模型预设及日均调用量的影响。",
      idHint: "Provider 标识（如 openai、qwen）或 provider/model",
      inspectedSources: [
        "system_configs",
        "llm_gateway_routing_variants",
        "llm_gateway_key_policies",
        "agent_session_model_preferences",
        "model_presets",
        "agent_session_folders",
        "employee_version",
        "ai_usage_ledger",
        "llm_gateway_call_logs",
      ],
    },
    {
      kind: "kb_doc",
      label: "知识库文档",
      description:
        "评估归档或删除知识库文档对会话文件夹知识绑定、模型预设引用、生效中的外部分享链接、同项目数字员工与关联 SOP 的影响。",
      idHint: "知识库文档 UUID",
      inspectedSources: [
        "kb_docs",
        "agent_session_folders",
        "model_presets",
        "kb_share_links",
        "employee",
        "sops",
      ],
    },
    {
      kind: "employee",
      label: "数字员工",
      description:
        "评估退役或停用数字员工对生效授权、值守巡检章程、定时触发器、入站 Webhook 触发器、IM 群聊路由规则、编排 DAG 节点绑定、在办委派单与下属汇报链的影响。",
      idHint: "数字员工 UUID",
      inspectedSources: [
        "employee",
        "employee_grant",
        "employee_duty_charters",
        "employee_trigger",
        "agent_inbound_triggers",
        "channel_route_rules",
        "orchestration_graph",
        "employee_node",
        "employee_delegations",
        "agent_session_folders",
      ],
    },
    {
      kind: "sop",
      label: "标准作业程序（SOP）",
      description:
        "评估废弃或删除 SOP 对活跃任务、编排 DAG 的 SOP 节点绑定、数字员工定时触发器与在途 SOP 指派工单的影响。",
      idHint: "SOP UUID 或 slug",
      inspectedSources: [
        "sops",
        "tasks",
        "orchestration_node",
        "employee_trigger",
        "sop_assignments",
      ],
    },
  ];

export const CHANGE_IMPACT_ACTION_CATALOG: readonly ChangeImpactActionCatalogItem[] =
  [
    {
      action: "delete",
      label: "永久删除 / 退役",
      description:
        "不可逆移除资产或彻底退役，风险系数最高，必须先清零全部单点绑定与在途依赖。",
      severityWeight: 1.25,
    },
    {
      action: "disable",
      label: "停用 / 下线",
      description:
        "立即停止资产对外服务或调度接单，依赖方若无自动备援将直接失败。",
      severityWeight: 1.1,
    },
    {
      action: "deprecate",
      label: "标记废弃",
      description: "逐步退出生产并阻止新引用，存量绑定仍需按迁移清单分批替换。",
      severityWeight: 0.85,
    },
    {
      action: "maintenance",
      label: "计划维护",
      description:
        "短时维护窗口或升级重启，重点关注高并发定时任务、值守巡检与无备援单点。",
      severityWeight: 0.75,
    },
  ];

export const GROUP_LABELS: Readonly<Record<ChangeImpactGroupKey, string>> = {
  tasks: "关联自动化任务",
  orchestrationGraphs: "关联编排图（DAG）",
  inboundTriggers: "入站 Webhook 触发器",
  sopAssignments: "在途 SOP 指派工单",
  sessionFolders: "会话工作区文件夹",
  employeeVersions: "数字员工发布版本",
  employeeGrants: "生效员工授权",
  agentSessions: "活跃 Agent 会话",
  sops: "关联标准作业程序（SOP）",
  aiRoutes: "平台 AI 用途路由",
  llmGatewayAliases: "LLM 网关模型别名",
  llmGatewayRoutingVariants: "LLM 网关路由变体",
  llmGatewayKeyPolicies: "LLM 网关 Key 白名单策略",
  modelPresets: "关联模型预设",
  sessionModelPreferences: "会话级模型偏好",
  kbShareLinks: "生效外部分享链接",
  dutyCharters: "值守巡检章程",
  employeeTriggers: "数字员工定时触发器",
  channelRoutes: "IM 群聊入站路由规则",
  employeeDelegations: "在办跨员工委派单",
  subordinateEmployees: "直属下级数字员工",
};
