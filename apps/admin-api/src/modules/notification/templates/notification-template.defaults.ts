import { EVENT_VARIABLE_CATALOG } from "./notification-template.catalog";
import {
  BuiltinNotificationTemplate,
  CORE_NOTIFICATION_EVENT_TYPES,
  CoreNotificationEventType,
  EventCatalogEntry,
} from "./notification-template.types";

export { EVENT_VARIABLE_CATALOG };

/**
 * 7 大核心企业自动化事件的开箱即用内置默认模板（中/英双语，Markdown 格式）。
 */
export const DEFAULT_NOTIFICATION_TEMPLATES: Readonly<
  Record<CoreNotificationEventType, BuiltinNotificationTemplate>
> = {
  "task.failed": {
    eventType: "task.failed",
    channel: "all",
    name: "任务执行失败（默认）",
    nameEn: "Task Execution Failed (Default)",
    format: "markdown",
    titleTemplate: "[告警] 任务执行失败：{{taskName}}（{{ticketNo}}）",
    bodyTemplate: [
      "### 任务执行失败告警",
      "- **任务名称**：{{taskName}} (`{{taskId}}`)",
      "- **所属项目**：{{projectName}}",
      "- **执行记录**：`{{executionId}}`（退出码：`{{exitCode}}`）",
      "- **执行器**：{{executorName}}",
      "- **关联工单**：{{ticketNo}}",
      "- **发生时间**：{{occurredAt}}",
      "- **错误摘要**：{{errorMessage}}",
      "- **处理指引**：{{handlingGuide}}",
      "",
      "[点击查看执行详情]({{detailUrl}})",
    ].join("\n"),
    titleTemplateEn: "[Alert] Task Failed: {{taskName}} ({{ticketNo}})",
    bodyTemplateEn: [
      "### Task Execution Failed",
      "- **Task**: {{taskName}} (`{{taskId}}`)",
      "- **Project**: {{projectName}}",
      "- **Execution**: `{{executionId}}` (Exit Code: `{{exitCode}}`)",
      "- **Executor**: {{executorName}}",
      "- **Ticket**: {{ticketNo}}",
      "- **Occurred At**: {{occurredAt}}",
      "- **Error**: {{errorMessage}}",
      "- **Handling Guide**: {{handlingGuide}}",
      "",
      "[View Execution Details]({{detailUrl}})",
    ].join("\n"),
  },
  "task.succeeded": {
    eventType: "task.succeeded",
    channel: "all",
    name: "任务执行成功（默认）",
    nameEn: "Task Execution Succeeded (Default)",
    format: "markdown",
    titleTemplate: "[完成] 任务执行成功：{{taskName}}",
    bodyTemplate: [
      "### 任务执行完成通知",
      "- **任务名称**：{{taskName}} (`{{taskId}}`)",
      "- **所属项目**：{{projectName}}",
      "- **执行记录**：`{{executionId}}`",
      "- **执行器**：{{executorName}}",
      "- **耗时**：{{durationMs}} ms",
      "- **完成时间**：{{completedAt}}",
      "- **结果摘要**：{{summary}}",
      "",
      "[点击查看执行结果]({{detailUrl}})",
    ].join("\n"),
    titleTemplateEn: "[Completed] Task Succeeded: {{taskName}}",
    bodyTemplateEn: [
      "### Task Execution Succeeded",
      "- **Task**: {{taskName}} (`{{taskId}}`)",
      "- **Project**: {{projectName}}",
      "- **Execution**: `{{executionId}}`",
      "- **Executor**: {{executorName}}",
      "- **Duration**: {{durationMs}} ms",
      "- **Completed At**: {{completedAt}}",
      "- **Summary**: {{summary}}",
      "",
      "[View Execution Result]({{detailUrl}})",
    ].join("\n"),
  },
  "approval.pending": {
    eventType: "approval.pending",
    channel: "all",
    name: "审批待处理（默认）",
    nameEn: "Approval Pending (Default)",
    format: "markdown",
    titleTemplate: "[待审批] {{title}}（单号 {{approvalId}}）",
    bodyTemplate: [
      "### 新的审批请求待处理",
      "- **审批单号**：`{{approvalId}}`（工单：{{ticketNo}}）",
      "- **审批事项**：{{title}}",
      "- **申请人**：{{applicantName}}",
      "- **风险等级**：{{riskLevel}}",
      "- **目标资源**：{{resourceName}}",
      "- **申请说明**：{{reason}}",
      "- **截止时间**：{{deadlineAt}}",
      "- **审批指引**：{{handlingGuide}}",
      "",
      "[立即前往审批]({{detailUrl}})",
    ].join("\n"),
    titleTemplateEn: "[Approval Required] {{title}} ({{approvalId}})",
    bodyTemplateEn: [
      "### Pending Approval Request",
      "- **Approval ID**: `{{approvalId}}` (Ticket: {{ticketNo}})",
      "- **Title**: {{title}}",
      "- **Applicant**: {{applicantName}}",
      "- **Risk Level**: {{riskLevel}}",
      "- **Target Resource**: {{resourceName}}",
      "- **Reason**: {{reason}}",
      "- **Deadline**: {{deadlineAt}}",
      "- **Review Guide**: {{handlingGuide}}",
      "",
      "[Open Approval Center]({{detailUrl}})",
    ].join("\n"),
  },
  "approval.escalated": {
    eventType: "approval.escalated",
    channel: "all",
    name: "审批超时升级（默认）",
    nameEn: "Approval Escalated (Default)",
    format: "markdown",
    titleTemplate:
      "[超时升级] 审批单 {{approvalId}} 已超时 {{overdueMinutes}} 分钟",
    bodyTemplate: [
      "### 审批超时升级提醒",
      "- **审批单号**：`{{approvalId}}`（工单：{{ticketNo}}）",
      "- **审批事项**：{{title}}",
      "- **申请人**：{{applicantName}}",
      "- **原审批人**：{{previousApprover}}",
      "- **升级接管人**：{{escalatedTo}}",
      "- **已超时**：{{overdueMinutes}} 分钟",
      "- **处置指引**：{{handlingGuide}}",
      "",
      "[立即接管审批]({{detailUrl}})",
    ].join("\n"),
    titleTemplateEn:
      "[Escalated] Approval {{approvalId}} Overdue by {{overdueMinutes}}m",
    bodyTemplateEn: [
      "### Approval Escalation Notice",
      "- **Approval ID**: `{{approvalId}}` (Ticket: {{ticketNo}})",
      "- **Title**: {{title}}",
      "- **Applicant**: {{applicantName}}",
      "- **Previous Approver**: {{previousApprover}}",
      "- **Escalated To**: {{escalatedTo}}",
      "- **Overdue**: {{overdueMinutes}} minutes",
      "- **Escalation Guide**: {{handlingGuide}}",
      "",
      "[Take Over Approval]({{detailUrl}})",
    ].join("\n"),
  },
  "employee.duty_missed": {
    eventType: "employee.duty_missed",
    channel: "all",
    name: "数字员工值守漏班（默认）",
    nameEn: "Employee Duty Missed (Default)",
    format: "markdown",
    titleTemplate: "[值守异常] {{employeeName}} 漏班：{{dutyTitle}}",
    bodyTemplate: [
      "### 数字员工值守漏班告警",
      "- **数字员工**：{{employeeName}} (`{{employeeId}}`)",
      "- **值守班次**：{{dutyTitle}}",
      "- **计划履职时间**：{{scheduledAt}}",
      "- **责任人**：{{ownerName}}",
      "- **漏班原因**：{{missedReason}}",
      "- **补救指引**：{{handlingGuide}}",
      "",
      "[查看值守记录]({{detailUrl}})",
    ].join("\n"),
    titleTemplateEn: "[Duty Missed] {{employeeName}}: {{dutyTitle}}",
    bodyTemplateEn: [
      "### Digital Employee Duty Missed",
      "- **Employee**: {{employeeName}} (`{{employeeId}}`)",
      "- **Duty Shift**: {{dutyTitle}}",
      "- **Scheduled At**: {{scheduledAt}}",
      "- **Owner**: {{ownerName}}",
      "- **Reason**: {{missedReason}}",
      "- **Handling Guide**: {{handlingGuide}}",
      "",
      "[Inspect Duty Record]({{detailUrl}})",
    ].join("\n"),
  },
  "budget.threshold": {
    eventType: "budget.threshold",
    channel: "all",
    name: "预算阈值告警（默认）",
    nameEn: "Budget Threshold Alert (Default)",
    format: "markdown",
    titleTemplate:
      "[预算预警] {{scopeName}} 已消耗 {{usagePercent}}%（阈值 {{thresholdPercent}}%）",
    bodyTemplate: [
      "### 预算消耗阈值告警",
      "- **预算对象**：{{scopeName}}",
      "- **统计账期**：{{period}}",
      "- **当前消耗**：{{currentUsage}} / {{budgetLimit}}（**{{usagePercent}}%**）",
      "- **告警阈值**：{{thresholdPercent}}%",
      "- **触发时间**：{{triggeredAt}}",
      "- **控费建议**：{{handlingGuide}}",
      "",
      "[打开成本治理看板]({{detailUrl}})",
    ].join("\n"),
    titleTemplateEn:
      "[Budget Alert] {{scopeName}} Reached {{usagePercent}}% (Threshold {{thresholdPercent}}%)",
    bodyTemplateEn: [
      "### Budget Threshold Alert",
      "- **Scope**: {{scopeName}}",
      "- **Period**: {{period}}",
      "- **Current Spend**: {{currentUsage}} / {{budgetLimit}} (**{{usagePercent}}%**)",
      "- **Threshold**: {{thresholdPercent}}%",
      "- **Triggered At**: {{triggeredAt}}",
      "- **Cost Control Guide**: {{handlingGuide}}",
      "",
      "[Open Cost Dashboard]({{detailUrl}})",
    ].join("\n"),
  },
  "executor.offline": {
    eventType: "executor.offline",
    channel: "all",
    name: "执行器离线告警（默认）",
    nameEn: "Executor Offline Alert (Default)",
    format: "markdown",
    titleTemplate: "[节点离线] 执行器 {{executorName}} 已失联（{{address}}）",
    bodyTemplate: [
      "### 执行器离线告警",
      "- **执行器**：{{executorName}} (`{{executorId}}`)",
      "- **节点地址**：`{{address}}`",
      "- **最后心跳**：{{lastHeartbeatAt}}",
      "- **离线原因**：{{offlineReason}}",
      "- **受影响任务数**：{{affectedTasksCount}}",
      "- **关联工单**：{{ticketNo}}",
      "- **排障指引**：{{handlingGuide}}",
      "",
      "[查看执行器状态]({{detailUrl}})",
    ].join("\n"),
    titleTemplateEn:
      "[Offline] Executor {{executorName}} Unreachable ({{address}})",
    bodyTemplateEn: [
      "### Executor Offline Alert",
      "- **Executor**: {{executorName}} (`{{executorId}}`)",
      "- **Address**: `{{address}}`",
      "- **Last Heartbeat**: {{lastHeartbeatAt}}",
      "- **Reason**: {{offlineReason}}",
      "- **Affected Tasks**: {{affectedTasksCount}}",
      "- **Ticket**: {{ticketNo}}",
      "- **Troubleshooting Guide**: {{handlingGuide}}",
      "",
      "[Inspect Executor Status]({{detailUrl}})",
    ].join("\n"),
  },
};

export function isCoreNotificationEventType(
  value: string,
): value is CoreNotificationEventType {
  return Object.prototype.hasOwnProperty.call(EVENT_VARIABLE_CATALOG, value);
}

export function getEventCatalogEntry(
  eventType: string,
): EventCatalogEntry | undefined {
  if (!isCoreNotificationEventType(eventType)) return undefined;
  return EVENT_VARIABLE_CATALOG[eventType];
}

export function getBuiltinDefaultTemplate(
  eventType: string,
): BuiltinNotificationTemplate | undefined {
  if (!isCoreNotificationEventType(eventType)) return undefined;
  return DEFAULT_NOTIFICATION_TEMPLATES[eventType];
}

export function getAllowedVariablesForEvent(
  eventType: string,
): readonly string[] | undefined {
  const entry = getEventCatalogEntry(eventType);
  return entry ? entry.variables.map((v) => v.key) : undefined;
}

export function getDefaultSampleVariables(
  eventType: string,
): Record<string, string> {
  const entry = getEventCatalogEntry(eventType);
  if (!entry) return {};
  const sample: Record<string, string> = {};
  for (const descriptor of entry.variables) {
    sample[descriptor.key] = descriptor.example;
  }
  return sample;
}

export function listEventCatalog(): EventCatalogEntry[] {
  return CORE_NOTIFICATION_EVENT_TYPES.map(
    (eventType) => EVENT_VARIABLE_CATALOG[eventType],
  );
}
