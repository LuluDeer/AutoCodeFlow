// ALLOW: Wave 44–58 功能与测试集中本文件（buildRemediationChecklist@L352 函数体 356 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import {
  GROUP_LABELS,
  type ChangeImpactAffectedGroup,
  type ChangeImpactAffectedItem,
  type ChangeImpactDegradedSource,
  type ChangeImpactGroupKey,
  type ChangeImpactProposedAction,
  type ChangeImpactRemediationPriority,
  type ChangeImpactRemediationStep,
  type ChangeImpactRiskLevel,
  type ChangeImpactSeverity,
  type ChangeImpactSummary,
  type ChangeImpactTargetInfo,
} from "./change-impact.types";

const SEVERITY_RANK: Readonly<Record<ChangeImpactSeverity, number>> = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  info: 1,
};

const SEVERITY_POINTS: Readonly<Record<ChangeImpactSeverity, number>> = {
  critical: 20,
  high: 11,
  medium: 5,
  low: 2,
  info: 1,
};

const ACTION_MULTIPLIERS: Readonly<Record<ChangeImpactProposedAction, number>> =
  {
    delete: 1.2,
    disable: 1.05,
    deprecate: 0.85,
    maintenance: 0.75,
  };

const PRIORITY_RANK: Readonly<Record<ChangeImpactRemediationPriority, number>> =
  {
    p0: 0,
    p1: 1,
    p2: 2,
  };

function countCronFieldMatches(
  field: string,
  min: number,
  max: number,
): number | null {
  const trimmed = field.trim();
  if (!trimmed) return null;
  const total = max - min + 1;
  if (trimmed === "*" || trimmed === "?") return total;

  const matched = new Set<number>();
  const parts = trimmed.split(",");
  for (const rawPart of parts) {
    const part = rawPart.trim();
    if (!part) return null;
    const [rangePart, stepPart] = part.split("/");
    const step = stepPart !== undefined ? Number.parseInt(stepPart, 10) : 1;
    if (!Number.isInteger(step) || step <= 0) return null;

    let start = min;
    let end = max;
    if (rangePart === "*" || rangePart === "?") {
      start = min;
      end = max;
    } else if (rangePart.includes("-")) {
      const [loRaw, hiRaw] = rangePart.split("-");
      const lo = Number.parseInt(loRaw, 10);
      const hi = Number.parseInt(hiRaw, 10);
      if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo > hi) {
        return null;
      }
      start = Math.max(min, lo);
      end = Math.min(max, hi);
    } else {
      const single = Number.parseInt(rangePart, 10);
      if (!Number.isInteger(single)) return null;
      start = single;
      end = stepPart !== undefined ? max : single;
    }

    for (let v = start; v <= end; v += step) {
      if (v >= min && v <= max) matched.add(v);
    }
  }
  return matched.size;
}

/**
 * 估算标准 5 字段 cron 表达式的日均触发次数。
 * 无法解析时保守返回 1（代表「已启用周期任务但频次未知」）。
 */
export function estimateCronDailyRuns(
  cronExpression: string | null | undefined,
): number {
  if (typeof cronExpression !== "string") return 0;
  const trimmed = cronExpression.trim();
  if (!trimmed) return 0;
  const fields = trimmed.split(/\s+/);
  if (fields.length < 5) return 1;

  // 若为 6 字段秒级表达式，取后 5 字段保守估算；标准 5 字段取 0..4
  const offset = fields.length === 6 ? 1 : 0;
  const mins = countCronFieldMatches(fields[offset], 0, 59);
  const hours = countCronFieldMatches(fields[offset + 1], 0, 23);
  const doms = countCronFieldMatches(fields[offset + 2], 1, 31);
  const months = countCronFieldMatches(fields[offset + 3], 1, 12);
  const dows = countCronFieldMatches(fields[offset + 4], 0, 7);

  if (
    mins === null ||
    hours === null ||
    doms === null ||
    months === null ||
    dows === null
  ) {
    return 1;
  }

  const runsPerActiveDay = mins * hours;
  if (runsPerActiveDay <= 0) return 0;

  const domWild = fields[offset + 2] === "*" || fields[offset + 2] === "?";
  const dowWild = fields[offset + 4] === "*" || fields[offset + 4] === "?";
  const normalizedDow = Math.min(7, dows);

  let dayRatio = 1;
  if (!domWild && !dowWild) {
    // 标准 cron 中 dom 与 dow 同时限定时为并集，取上界近似
    dayRatio = Math.min(1, doms / 30.4375 + normalizedDow / 7);
  } else if (!domWild) {
    dayRatio = Math.min(1, doms / 30.4375);
  } else if (!dowWild) {
    dayRatio = Math.min(1, normalizedDow / 7);
  }

  const monthRatio = Math.min(1, months / 12);
  const raw = runsPerActiveDay * dayRatio * monthRatio;
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return raw >= 10 ? Math.round(raw) : Math.max(0.1, Math.round(raw * 10) / 10);
}

/** 估算 `tasks.fixedRate`（秒）对应的日均运行次数。 */
export function estimateFixedRateDailyRuns(
  fixedRateSeconds: number | null | undefined,
): number {
  const sec = Number(fixedRateSeconds);
  if (!Number.isFinite(sec) || sec <= 0) return 0;
  const raw = Math.min(86_400, 86_400 / sec);
  return raw >= 10 ? Math.round(raw) : Math.max(0.1, Math.round(raw * 10) / 10);
}

/** 估算值守章程 `intervalMinutes` 对应的日均巡检次数。 */
export function estimateIntervalMinutesDailyRuns(
  intervalMinutes: number | null | undefined,
): number {
  const minutes = Number(intervalMinutes);
  if (!Number.isFinite(minutes) || minutes <= 0) return 0;
  const raw = Math.min(1_440, 1_440 / minutes);
  return raw >= 10 ? Math.round(raw) : Math.max(0.1, Math.round(raw * 10) / 10);
}

export function sanitizeDegradedReason(err: unknown): string {
  const raw =
    err instanceof Error ? err.message : String(err ?? "query_failed");
  const singleLine = raw.replace(/[\r\n]+/g, " ").trim();
  const sanitized = sanitizeSecrets(singleLine, { maxLength: 200 });
  return sanitized || "query_failed";
}

/** 将扁平受影响条目按资产类型分组并排序。 */
export function buildAffectedGroups(
  items: readonly ChangeImpactAffectedItem[],
  truncatedGroups: ReadonlySet<ChangeImpactGroupKey> = new Set(),
): ChangeImpactAffectedGroup[] {
  const buckets = new Map<ChangeImpactGroupKey, ChangeImpactAffectedItem[]>();
  const seenPerGroup = new Map<ChangeImpactGroupKey, Set<string>>();

  for (const item of items) {
    let seen = seenPerGroup.get(item.assetType);
    if (!seen) {
      seen = new Set<string>();
      seenPerGroup.set(item.assetType, seen);
    }
    if (seen.has(item.id)) continue;
    seen.add(item.id);

    let list = buckets.get(item.assetType);
    if (!list) {
      list = [];
      buckets.set(item.assetType, list);
    }
    list.push(item);
  }

  const groups: ChangeImpactAffectedGroup[] = [];
  for (const [groupKey, list] of buckets.entries()) {
    list.sort((a, b) => {
      if (a.isSpof !== b.isSpof) return a.isSpof ? -1 : 1;
      const sevDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
      if (sevDiff !== 0) return sevDiff;
      if (b.estimatedDailyRuns !== a.estimatedDailyRuns) {
        return b.estimatedDailyRuns - a.estimatedDailyRuns;
      }
      return a.name.localeCompare(b.name);
    });

    const criticalCount = list.filter((i) => i.severity === "critical").length;
    const spofCount = list.filter((i) => i.isSpof).length;
    const dailyTotal = list.reduce(
      (sum, i) =>
        sum +
        (Number.isFinite(i.estimatedDailyRuns) ? i.estimatedDailyRuns : 0),
      0,
    );

    groups.push({
      groupKey,
      label: GROUP_LABELS[groupKey] ?? groupKey,
      count: list.length,
      criticalCount,
      spofCount,
      estimatedDailyRunsImpacted:
        dailyTotal > 0 ? Math.max(1, Math.round(dailyTotal)) : 0,
      truncated: truncatedGroups.has(groupKey),
      items: list,
    });
  }

  groups.sort((a, b) => {
    if (b.spofCount !== a.spofCount) return b.spofCount - a.spofCount;
    if (b.criticalCount !== a.criticalCount) {
      return b.criticalCount - a.criticalCount;
    }
    if (b.count !== a.count) return b.count - a.count;
    return a.groupKey.localeCompare(b.groupKey);
  });

  return groups;
}

export function computeBlastRadiusSummary(
  groups: readonly ChangeImpactAffectedGroup[],
  extraDailyRuns = 0,
): ChangeImpactSummary {
  let totalAffectedAssets = 0;
  let criticalCount = 0;
  let spofCount = 0;
  let dailySum =
    Number.isFinite(extraDailyRuns) && extraDailyRuns > 0 ? extraDailyRuns : 0;

  for (const group of groups) {
    totalAffectedAssets += group.count;
    criticalCount += group.criticalCount;
    spofCount += group.spofCount;
    for (const item of group.items) {
      if (
        Number.isFinite(item.estimatedDailyRuns) &&
        item.estimatedDailyRuns > 0
      ) {
        dailySum += item.estimatedDailyRuns;
      }
    }
  }

  return {
    totalAffectedAssets,
    criticalCount,
    spofCount,
    estimatedDailyRunsImpacted:
      dailySum > 0 ? Math.max(1, Math.round(dailySum)) : 0,
  };
}

export function riskLevelFromScore(score: number): ChangeImpactRiskLevel {
  if (score <= 0) return "safe";
  if (score < 25) return "low";
  if (score < 50) return "medium";
  if (score < 75) return "high";
  return "critical";
}

export function computeBlastRadiusScore(
  proposedAction: ChangeImpactProposedAction,
  groups: readonly ChangeImpactAffectedGroup[],
  summary: ChangeImpactSummary,
): { blastRadiusScore: number; riskLevel: ChangeImpactRiskLevel } {
  if (
    summary.totalAffectedAssets === 0 &&
    summary.estimatedDailyRunsImpacted === 0
  ) {
    return { blastRadiusScore: 0, riskLevel: "safe" };
  }

  let rawSeverityPoints = 0;
  for (const group of groups) {
    for (const item of group.items) {
      rawSeverityPoints += SEVERITY_POINTS[item.severity] ?? 1;
    }
  }

  // 当存在日均流量（如 AI 近期调用）但无显式配置绑定时，仍计入基础影响分
  const severityScore =
    rawSeverityPoints > 0
      ? Math.min(55, Math.round(55 * (1 - Math.exp(-rawSeverityPoints / 42))))
      : 0;
  const spofScore =
    summary.spofCount > 0 ? Math.min(30, 12 + (summary.spofCount - 1) * 6) : 0;
  const volumeScore =
    summary.estimatedDailyRunsImpacted > 0
      ? Math.min(
          18,
          Math.round(Math.log10(summary.estimatedDailyRunsImpacted + 1) * 6),
        )
      : 0;

  const multiplier = ACTION_MULTIPLIERS[proposedAction] ?? 1;
  const rawScore = Math.round(
    (severityScore + spofScore + volumeScore) * multiplier,
  );
  const blastRadiusScore = Math.max(1, Math.min(100, rawScore));

  return {
    blastRadiusScore,
    riskLevel: riskLevelFromScore(blastRadiusScore),
  };
}

interface RawRemediationStep {
  priority: ChangeImpactRemediationPriority;
  code: string;
  title: string;
  detail: string;
  route?: string;
}

/**
 * 基于受影响资产分组、SPOF 与目标类型生成有序可执行的变更前置缓解清单。
 */
export function buildRemediationChecklist(
  target: ChangeImpactTargetInfo,
  proposedAction: ChangeImpactProposedAction,
  groups: readonly ChangeImpactAffectedGroup[],
  summary: ChangeImpactSummary,
  degradedSources: readonly ChangeImpactDegradedSource[],
): ChangeImpactRemediationStep[] {
  const raw: RawRemediationStep[] = [];
  const seenCodes = new Set<string>();
  const pushStep = (step: RawRemediationStep): void => {
    if (seenCodes.has(step.code)) return;
    seenCodes.add(step.code);
    raw.push(step);
  };

  const groupMap = new Map<ChangeImpactGroupKey, ChangeImpactAffectedGroup>(
    groups.map((g) => [g.groupKey, g]),
  );

  // 目标特定缓解项
  if (target.kind === "executor") {
    const tasksGroup = groupMap.get("tasks");
    if (tasksGroup && tasksGroup.spofCount > 0) {
      pushStep({
        priority: "p0",
        code: "REASSIGN_PINNED_TASKS",
        title: `迁移 ${tasksGroup.spofCount} 个单点绑定自动化任务`,
        detail:
          "解除固定执行器绑定（executorId）或为对应 appName / groupName 扩容至少 1 台在线执行器，避免变更后任务派发立即失败。",
        route: "/tasks",
      });
    } else if (tasksGroup && tasksGroup.count > 0) {
      pushStep({
        priority: "p1",
        code: "VERIFY_TASK_POOL_CAPACITY",
        title: `核验 ${tasksGroup.count} 个关联任务的同组备援容量`,
        detail:
          "确认同组或同应用池剩余在线执行器的并发槽位足以承接高峰时段调度流量。",
        route: "/executors",
      });
    }

    const orchGroup = groupMap.get("orchestrationGraphs");
    if (orchGroup && orchGroup.count > 0) {
      pushStep({
        priority: orchGroup.spofCount > 0 ? "p0" : "p1",
        code: "UPDATE_ORCHESTRATION_EXECUTOR_REFS",
        title: `调整 ${orchGroup.count} 个编排图节点的执行器引用`,
        detail:
          "检查活跃编排图中硬编码 executorId 或绑定单点任务的节点，在变更前切换至可用执行池。",
        route: "/orchestration-graphs",
      });
    }

    const inboundGroup = groupMap.get("inboundTriggers");
    if (inboundGroup && inboundGroup.count > 0) {
      pushStep({
        priority: "p0",
        code: "PROTECT_INBOUND_TRIGGER_TASKS",
        title: `保护 ${inboundGroup.count} 条入站 Webhook 触发链路`,
        detail:
          "确保入站触发器下游任务已迁移至冗余执行器，防止外部事件回调积压或失败。",
        route: "/inbound-triggers",
      });
    }

    const sopAsgGroup = groupMap.get("sopAssignments");
    if (sopAsgGroup && sopAsgGroup.count > 0) {
      pushStep({
        priority: "p1",
        code: "DRAIN_ACTIVE_SOP_ASSIGNMENTS",
        title: `排空或转派 ${sopAsgGroup.count} 笔在途 SOP 指派工单`,
        detail:
          "等待正在执行的 SOP 工单收敛，或主动取消并重新指派至其他在线执行器。",
        route: "/sops",
      });
    }
  }

  if (target.kind === "mcp_server") {
    const grantGroup = groupMap.get("employeeGrants");
    const verGroup = groupMap.get("employeeVersions");
    if (
      (grantGroup && grantGroup.count > 0) ||
      (verGroup && verGroup.count > 0)
    ) {
      pushStep({
        priority: "p0",
        code: "MIGRATE_EMPLOYEE_MCP_BINDINGS",
        title: "更新依赖该 MCP 服务器的数字员工版本与工具授权",
        detail:
          "为受影响的数字员工发布新版本以替换 MCP 工具调用，或收回指向该服务器的细粒度工具授权并配置替代服务器。",
        route: "/employees",
      });
    }

    const sessGroup = groupMap.get("agentSessions");
    if (sessGroup && sessGroup.count > 0) {
      pushStep({
        priority: "p1",
        code: "DRAIN_ACTIVE_MCP_SESSIONS",
        title: `等待或妥善收敛 ${sessGroup.count} 个活跃 / 近期调用会话`,
        detail:
          "在低峰期执行停用操作，避免正在运行或等待审批的 Agent 会话因 MCP 工具不可达而中断。",
        route: "/agent-sessions",
      });
    }

    const sopGroup = groupMap.get("sops");
    if (sopGroup && sopGroup.count > 0) {
      pushStep({
        priority: "p1",
        code: "REVISE_DEPENDENT_SOPS",
        title: `修订 ${sopGroup.count} 份引用该 MCP 服务器的 SOP`,
        detail:
          "更新 SOP 契约与正文中的 MCP 工具依赖，并重新发布新版本后再移除原服务器。",
        route: "/sops",
      });
    }
  }

  if (target.kind === "ai_provider") {
    const aiRoutes = groupMap.get("aiRoutes");
    if (aiRoutes && aiRoutes.spofCount > 0) {
      pushStep({
        priority: "p0",
        code: "ENABLE_AI_FALLBACK_PROVIDER",
        title: `为 ${aiRoutes.spofCount} 条无备援的 AI 用途路由配置备选 Provider`,
        detail:
          "在 AI 路由与备选链设置中至少启用 1 个健康备选 Provider（或先切换主路由），避免分析 / Agent / 视频理解链路全线中断。",
        route: "/settings",
      });
    }

    const aliases = groupMap.get("llmGatewayAliases");
    const variants = groupMap.get("llmGatewayRoutingVariants");
    const policies = groupMap.get("llmGatewayKeyPolicies");
    if (
      (aliases && aliases.count > 0) ||
      (variants && variants.count > 0) ||
      (policies && policies.count > 0)
    ) {
      pushStep({
        priority:
          (aliases?.spofCount ?? 0) + (policies?.spofCount ?? 0) > 0
            ? "p0"
            : "p1",
        code: "CUTOVER_LLM_GATEWAY_POLICIES",
        title: "切换 LLM 网关别名映射、路由变体与 Key 白名单",
        detail:
          "先将受影响的 fast / balanced / reasoning 别名、A/B 权重变体及 API Key 允许模型白名单平滑切流至替代模型，并观察错误率。",
        route: "/settings/llm-gateway",
      });
    }

    const presets = groupMap.get("modelPresets");
    const prefs = groupMap.get("sessionModelPreferences");
    if ((presets && presets.count > 0) || (prefs && prefs.count > 0)) {
      pushStep({
        priority: "p1",
        code: "UPDATE_MODEL_PRESETS_AND_PREFS",
        title: "更新模型预设与活跃会话的模型偏好配置",
        detail:
          "将引用原 Provider 的模型预设及会话文件夹默认模型切换至新基座模型，通知活跃会话发起人切换偏好。",
        route: "/settings",
      });
    }
  }

  if (target.kind === "kb_doc") {
    const folders = groupMap.get("sessionFolders");
    const presets = groupMap.get("modelPresets");
    if ((folders && folders.count > 0) || (presets && presets.count > 0)) {
      pushStep({
        priority: "p0",
        code: "UNBIND_KB_REFERENCES",
        title: "解除工作区文件夹与模型预设对该知识库文档的显式绑定",
        detail:
          "将受影响会话文件夹（bound_kb_doc_ids）及模型预设替换指向新版替代文档，防止上下文检索命中空引用。",
        route: "/workbench",
      });
    }

    const shares = groupMap.get("kbShareLinks");
    if (shares && shares.count > 0) {
      pushStep({
        priority: "p1",
        code: "REVIEW_ACTIVE_KB_SHARES",
        title: `核查或撤销 ${shares.count} 条生效中的知识库外部分享链接`,
        detail:
          "确认是否需要保留只读快照或提前撤销分享链接，并告知外部查阅方文档已归档/替换。",
        route: "/kb-shares",
      });
    }

    const emps = groupMap.get("employeeVersions");
    const sops = groupMap.get("sops");
    if ((emps && emps.count > 0) || (sops && sops.count > 0)) {
      pushStep({
        priority: "p1",
        code: "REFRESH_EMPLOYEE_AND_SOP_KB_REFS",
        title: "同步更新引用该文档的数字员工提示词与 SOP",
        detail:
          "核对相关数字员工版本与 SOP 文档，确保业务规则与制度引用指向最新版本。",
        route: "/knowledge-base",
      });
    }
  }

  if (target.kind === "employee") {
    const charters = groupMap.get("dutyCharters");
    const triggers = groupMap.get("employeeTriggers");
    if ((charters && charters.count > 0) || (triggers && triggers.count > 0)) {
      pushStep({
        priority: "p0",
        code: "HANDOVER_DUTY_AND_SCHEDULES",
        title: "交接值守巡检章程与定时触发器",
        detail: `将 ${charters?.count ?? 0} 条值守章程与 ${triggers?.count ?? 0} 条定时触发器转交接任数字员工，或提前显式停用并登记值班接替计划。`,
        route: "/employee-duty",
      });
    }

    const inbound = groupMap.get("inboundTriggers");
    const channels = groupMap.get("channelRoutes");
    if ((inbound && inbound.count > 0) || (channels && channels.count > 0)) {
      pushStep({
        priority: "p0",
        code: "REROUTE_INBOUND_AND_IM_CHANNELS",
        title: "改派入站 Webhook 触发器与 IM 群聊路由规则",
        detail:
          "更新指向该员工的入站事件目标及 IM 平台兜底/群聊路由，避免告警与群消息落入无主员工。",
        route: "/inbound-triggers",
      });
    }

    const orch = groupMap.get("orchestrationGraphs");
    if (orch && orch.count > 0) {
      pushStep({
        priority: "p0",
        code: "REBIND_ORCHESTRATION_EMPLOYEE_NODES",
        title: `替换 ${orch.count} 个活跃编排图中的员工归属与节点绑定`,
        detail:
          "变更活跃 DAG 图的 owner_employee_id 及 employee_node 绑定关系，并验证新员工权限子集满足节点要求。",
        route: "/orchestration-graphs",
      });
    }

    const delegations = groupMap.get("employeeDelegations");
    const subs = groupMap.get("subordinateEmployees");
    if ((delegations && delegations.count > 0) || (subs && subs.count > 0)) {
      pushStep({
        priority: "p1",
        code: "CLOSE_DELEGATIONS_AND_REASSIGN_REPORTS",
        title: "收口在办跨员工委派并重设直属下级主管",
        detail:
          "先完成或改派在办委派单，并将直属下级数字员工的 manager_id 调整至接任主管，防止审批升级链断链。",
        route: "/employee-delegations",
      });
    }

    const grants = groupMap.get("employeeGrants");
    if (grants && grants.count > 0) {
      pushStep({
        priority: "p1",
        code: "NOTIFY_ACTIVE_GRANT_HOLDERS",
        title: `通知 ${grants.count} 个生效授权持有人并按需收回授权`,
        detail:
          "向持有该员工授权的业务用户与系统调度主体发布变更公告，并准备替代员工授权方案。",
        route: `/employees/${target.id}`,
      });
    }
  }

  if (target.kind === "sop") {
    const orch = groupMap.get("orchestrationGraphs");
    const tasks = groupMap.get("tasks");
    if ((orch && orch.count > 0) || (tasks && tasks.count > 0)) {
      pushStep({
        priority: "p0",
        code: "REPLACE_SOP_IN_WORKFLOWS_AND_TASKS",
        title: "替换编排 DAG 节点与活跃自动化任务中的 SOP 引用",
        detail:
          "将引用该 SOP 的编排图节点与定时/触发任务切换至新版 SOP 或兼容实现，确认干跑校验通过。",
        route: "/orchestration-graphs",
      });
    }

    const triggers = groupMap.get("employeeTriggers");
    const assignments = groupMap.get("sopAssignments");
    if (
      (triggers && triggers.count > 0) ||
      (assignments && assignments.count > 0)
    ) {
      pushStep({
        priority: "p1",
        code: "DRAIN_SOP_TRIGGERS_AND_ASSIGNMENTS",
        title: "清理员工触发器引用并排空在途 SOP 指派工单",
        detail:
          "等待进行中的 SOP 指派执行完毕，并更新依赖该 SOP 的数字员工定时触发参数。",
        route: "/sops",
      });
    }
  }

  // 若存在降级源，提示管理员手动复核
  if (degradedSources.length > 0) {
    pushStep({
      priority: "p1",
      code: "VERIFY_DEGRADED_DEPENDENCY_SOURCES",
      title: `人工复核 ${degradedSources.length} 个降级依赖数据源`,
      detail: `部分数据源查询降级（${degradedSources.map((d) => d.source).join("、")}），正式变更前请人工确认相关页面无遗漏绑定。`,
    });
  }

  // 操作窗口与回滚预案
  if (summary.totalAffectedAssets > 0) {
    if (proposedAction === "maintenance") {
      pushStep({
        priority: "p2",
        code: "SCHEDULE_MAINTENANCE_WINDOW",
        title: "配置维护窗口并提前公告变更时段",
        detail:
          "避开高频定时任务与巡检波峰时段执行维护，变更完成后通过健康探针核验依赖链路恢复正常。",
        route: target.route,
      });
    } else if (proposedAction === "delete") {
      pushStep({
        priority: "p2",
        code: "PRE_DELETE_SOFT_DISABLE_SOAK",
        title: "遵循「先停用观察 → 再永久删除」两阶段变更",
        detail:
          "建议先执行停用/废弃并观察至少 1 个完整调度周期（24 小时），确认零报错与零告警后再执行永久删除。",
        route: target.route,
      });
    } else {
      pushStep({
        priority: "p2",
        code: "PREPARE_ROLLBACK_PLAN",
        title: "留存变更前配置快照并准备一键回滚预案",
        detail:
          "记录变更前绑定关系与指标基线；变更后持续观测 15~30 分钟任务成功率与告警队列，异常立即回滚。",
        route: target.route,
      });
    }
  } else if (degradedSources.length === 0) {
    pushStep({
      priority: "p2",
      code: "SAFE_TO_PROCEED_WITH_AUDIT",
      title: "未发现活跃下游依赖，可按标准变更窗口执行",
      detail:
        "全部已检数据源均未发现强绑定或单点故障，建议直接记录变更原因并在操作后复核监控日志。",
      route: target.route,
    });
  }

  raw.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]);

  return raw.map((step, index) => ({
    order: index + 1,
    ...step,
  }));
}
