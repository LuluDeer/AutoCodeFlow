/**
 * R46-W9-1：领域事件 → 个人自动化 `triggerType` 的显式目录（唯一事实源）。
 *
 * 动机（参考 R6 的事件目录契约思路，不复制源码）：`DOMAIN_EVENTS` 是封闭常量集合，
 * 新增事件时若仅靠 listener 里的注释维护映射，很容易漏接、拼错事件名或挂错
 * 触发器。本文件把「每个领域事件是否触发个人自动化」提升为显式常量表，并由
 * `assertAutomationEventCatalog()` 在 listener 启动期 fail-closed 对账：
 *
 *  1. 目录事件集合 === `Object.values(DOMAIN_EVENTS)`（双向，不漏不多）；
 *  2. 已绑定事件的 `triggerType` 属于 `PERSONAL_AUTOMATION_TRIGGER_TYPES`；
 *  3. 目录内事件无重复键，且四条已接线事件各自写明归属解析策略；
 *  4. 每条绑定都必须由 listener 按表订阅（listener 在 `onModuleInit` 先自检再
 *     遍历 `AUTOMATION_EVENT_BINDINGS` 逐条 `bus.on`，不硬编码订阅清单）。
 *
 * `triggerType: null` 表示「暂不触发个人自动化」：这些事件仍被显式登记，
 * 因此新增 `DOMAIN_EVENTS` 条目时若不更新本表，进程启动即抛错，不会静默漏接。
 */
import {
  DOMAIN_EVENTS,
  type DomainEventName,
} from "../../common/events/domain-events";
import {
  PERSONAL_AUTOMATION_TRIGGER_TYPES,
  type PersonalAutomationTriggerType,
} from "./entities/personal-automation.entity";

/** 目录条目：一个领域事件对应一个触发器或显式不触发，并写明决策理由。 */
export interface AutomationEventBinding {
  event: DomainEventName;
  triggerType: PersonalAutomationTriggerType | null;
  reason: string;
}

/**
 * `DOMAIN_EVENTS` 全量事件 → `triggerType` 显式映射。
 *
 * 顺序与 `DOMAIN_EVENTS` 声明顺序一致，便于新增事件时对照补齐；四条已接线
 * 事件的 `reason` 记录归属解析策略（谁可获得分发、payload 取哪些标识）。
 */
export const AUTOMATION_EVENT_BINDINGS: readonly AutomationEventBinding[] = [
  {
    event: DOMAIN_EVENTS.EXECUTION_COMPLETED,
    triggerType: null,
    reason:
      "暂不触发个人自动化：执行成功终态由通知/漏斗域消费，个人自动化只接失败类终态",
  },
  {
    event: DOMAIN_EVENTS.EXECUTION_FAILED,
    triggerType: "task_failed",
    reason:
      "已接线：优先取载荷 ownerUserId，否则按 taskId 回查 tasks.ownerUserId；只分发数字 owner，viaRelay 跳过，payload 仅带 executionId/taskId/taskName/status",
  },
  {
    event: DOMAIN_EVENTS.EXECUTION_KILLED,
    triggerType: null,
    reason: "暂不触发个人自动化：管理员手动终止属运维动作，不视为任务失败规则",
  },
  {
    event: DOMAIN_EVENTS.EXECUTOR_OFFLINE,
    triggerType: null,
    reason: "暂不触发个人自动化：执行器运维态事件，由通知域消费",
  },
  {
    event: DOMAIN_EVENTS.EXECUTOR_ONLINE,
    triggerType: null,
    reason: "暂不触发个人自动化：执行器恢复为运维态事件，由通知域消费",
  },
  {
    event: DOMAIN_EVENTS.DEPLOYMENT_COMPLETED,
    triggerType: null,
    reason: "暂不触发个人自动化：部署终态由部署域消费，无明确个人归属",
  },
  {
    event: DOMAIN_EVENTS.EXECUTOR_COMMAND_FAILED,
    triggerType: null,
    reason:
      "暂不触发个人自动化：pull 命令级失败由部署域收敛，不涉及个人任务规则",
  },
  {
    event: DOMAIN_EVENTS.EXECUTOR_ADDRESS_DRIFTED,
    triggerType: null,
    reason: "暂不触发个人自动化：执行器地址快照漂移由部署域处理",
  },
  {
    event: DOMAIN_EVENTS.EXECUTOR_REGISTERED,
    triggerType: null,
    reason: "暂不触发个人自动化：首次注册是匿名安装漏斗事件，无个人归属",
  },
  {
    event: DOMAIN_EVENTS.EXECUTION_CONFIRMED,
    triggerType: null,
    reason: "暂不触发个人自动化：漏斗确认事件刻意匿名，不含用户标识",
  },
  {
    event: DOMAIN_EVENTS.CAPABILITY_CHANGED,
    triggerType: null,
    reason: "暂不触发个人自动化：能力注册表变更是进程内策略代际语义",
  },
  {
    event: DOMAIN_EVENTS.AGENT_SESSION_FINISHED,
    triggerType: null,
    reason: "暂不触发个人自动化：A2A 会话终态载荷不含个人归属且不带正文",
  },
  {
    event: DOMAIN_EVENTS.AGENT_SESSION_ESCALATED,
    triggerType: null,
    reason: "暂不触发个人自动化：会话升级是节点级运维事实，非任务失败终态",
  },
  {
    event: DOMAIN_EVENTS.WORK_ITEM_TERMINAL,
    triggerType: null,
    reason: "暂不触发个人自动化：工作项终态由记忆域消费，无个人规则映射",
  },
  {
    event: DOMAIN_EVENTS.ORCH_NODE_RUN_COMPLETED,
    triggerType: null,
    reason: "暂不触发个人自动化：节点级高频事件，避免触发风暴",
  },
  {
    event: DOMAIN_EVENTS.ORCH_RUN_FINISHED,
    triggerType: null,
    reason: "暂不触发个人自动化：整图收束由 A2A 订阅方消费，无个人归属",
  },
  {
    event: DOMAIN_EVENTS.ORCH_GATE_DECIDED,
    triggerType: null,
    reason: "暂不触发个人自动化：闸门裁决含机器面，与人工审批单事件不混用",
  },
  {
    event: DOMAIN_EVENTS.ORCH_MERGE_DECIDED,
    triggerType: null,
    reason: "暂不触发个人自动化：汇合节点裁决属编排域语义",
  },
  {
    event: DOMAIN_EVENTS.ORCH_TASK_COMPLETED,
    triggerType: null,
    reason:
      "暂不触发个人自动化：编排任务执行终态由编排域消费，避免与 execution.failed 双触发",
  },
  {
    event: DOMAIN_EVENTS.APPROVAL_DECIDED,
    triggerType: "approval_pending",
    reason:
      "已接线：仅当载荷带数字 owner 时分发（审批决定事件默认只有 decidedBy，上游未补 owner 则跳过）；viaRelay 跳过，payload 仅带 approvalKey/status/decidedBy",
  },
  {
    event: DOMAIN_EVENTS.AGENT_APPROVAL_REQUESTED,
    triggerType: "approval_pending",
    reason:
      "已接线：仅取载荷数字 owner（session 创建者）分发；viaRelay 跳过，payload 仅带 approvalKey/sessionId/toolName",
  },
  {
    event: DOMAIN_EVENTS.KB_COMMENT_MENTIONED,
    triggerType: "mention",
    reason:
      "已接线：逐 mentionUserIds 中数字 id 分发（被提及人各自归属）；viaRelay 跳过，payload 仅带 commentId/docId/authorUserId，不带评论正文",
  },
];

/** 按事件名查询目录条目（编译期已知全量事件，因此必然命中）。 */
export const AUTOMATION_EVENT_BINDING_BY_NAME: Readonly<
  Record<DomainEventName, AutomationEventBinding>
> = AUTOMATION_EVENT_BINDINGS.reduce(
  (acc, binding) => {
    acc[binding.event] = binding;
    return acc;
  },
  {} as Record<DomainEventName, AutomationEventBinding>,
);

/**
 * 启动期 fail-closed 自检：映射表与 `DOMAIN_EVENTS` 双向一致、绑定合法、无重复。
 *
 * 任何一条不满足即抛错（而不是日志告警），让漏登记 / 拼错键名 / 非法 triggerType
 * 在进程启动阶段直接暴露。listener 的 `onModuleInit` 必须先调用本函数再订阅。
 */
export function assertAutomationEventCatalog(): void {
  const declaredEvents = new Set<string>(Object.values(DOMAIN_EVENTS));
  const catalogEvents = new Set<string>();
  const validTriggers = new Set<string>(PERSONAL_AUTOMATION_TRIGGER_TYPES);

  for (const binding of AUTOMATION_EVENT_BINDINGS) {
    if (catalogEvents.has(binding.event)) {
      throw new Error(
        `automation event catalog: duplicate event "${binding.event}"`,
      );
    }
    catalogEvents.add(binding.event);
    if (
      binding.triggerType !== null &&
      !validTriggers.has(binding.triggerType)
    ) {
      throw new Error(
        `automation event catalog: invalid triggerType "${binding.triggerType}" for "${binding.event}"`,
      );
    }
  }

  const missing = [...declaredEvents].filter((e) => !catalogEvents.has(e));
  const extra = [...catalogEvents].filter((e) => !declaredEvents.has(e));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `automation event catalog out of sync with DOMAIN_EVENTS: missing=[${missing.join(", ")}], extra=[${extra.join(", ")}]`,
    );
  }
}
