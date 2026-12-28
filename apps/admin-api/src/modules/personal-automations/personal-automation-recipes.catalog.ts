import type { PersonalAutomationRecipeDto } from "./dto/personal-automation-recipe.dto";

/**
 * Wave 42 Slice AUTO-1：内置精选个人自动化模板目录（6 条）。
 *
 * 全部面向真实企业自动化 / 数字员工场景（失败任务分诊、入站事件诊断、
 * 周报汇总、定时任务触发、审批预审、执行器巡检），不包含任何 OA（请假 /
 * 报销 / 用印等）审批模板。
 *
 * 目录为纯静态常量：模板只负责预填触发器与动作配置，`employeeId` / `taskId`
 * 需由用户在选择器里补齐（未预填时编辑器会校验必填）。
 */
const RECIPES: readonly PersonalAutomationRecipeDto[] = [
  {
    id: "morning-failed-tasks-triage",
    name: "晨间失败任务分诊（数字员工）",
    nameEn: "Morning Failed-Tasks Triage by Digital Employee",
    description:
      "工作日 9:00 由数字员工汇总过去 24 小时的失败任务、按项目归类并给出处置建议，随后推送摘要到站内通知。",
    descriptionEn:
      "Weekdays at 9:00 a digital employee triages failed tasks from the last 24 hours, groups them by project, suggests next actions, and posts a summary to your inbox.",
    category: "employee",
    triggerType: "schedule",
    triggerConfig: { cron: "0 9 * * 1-5", cooldownMs: 0 },
    actionType: "run_employee",
    actionConfig: {
      promptTemplate:
        "请汇总过去 24 小时内运行失败的任务：按项目归类，列出失败原因、影响范围与建议的下一步处置，并给出优先级排序。",
      notifySummary: true,
    },
    requiresWebhookToken: false,
  },
  {
    id: "webhook-incident-diagnosis",
    name: "入站 GitHub/Sentry Webhook → 数字员工诊断",
    nameEn: "Inbound GitHub/Sentry Webhook → Digital Employee Diagnosis",
    description:
      "接收 GitHub / Sentry 等系统推送的告警 Webhook，把事件标题与摘要注入提示词，由数字员工给出初步诊断与排查步骤。",
    descriptionEn:
      "Receives alert webhooks from systems such as GitHub or Sentry, injects the event title and summary into the prompt, and lets a digital employee produce an initial diagnosis and troubleshooting steps.",
    category: "webhook",
    triggerType: "webhook",
    triggerConfig: { cooldownMs: 5000 },
    actionType: "run_employee",
    actionConfig: {
      promptTemplate:
        "收到一条外部告警事件：\n- 标题：{{event.title}}\n- 摘要：{{event.summary}}\n- 来源：{{event.source}}\n请给出初步诊断、可能根因与按优先级排序的排查步骤。",
      notifySummary: true,
    },
    requiresWebhookToken: true,
    promptVariables: [
      "{{event.title}}",
      "{{event.summary}}",
      "{{event.source}}",
    ],
  },
  {
    id: "weekly-deliverable-cost-summary",
    name: "每周交付与成本摘要（发送到我的收件箱）",
    nameEn: "Weekly Deliverable & Cost Summary to My Inbox",
    description:
      "每周一 8:30 由数字员工整理上周交付物完成情况与执行成本消耗，把摘要推送到你的站内通知，便于周会前快速掌握进展。",
    descriptionEn:
      "Every Monday at 8:30 a digital employee compiles last week's deliverables and execution cost usage, then sends the summary to your inbox so you are ready for the weekly review.",
    category: "employee",
    triggerType: "schedule",
    triggerConfig: { cron: "30 8 * * 1", cooldownMs: 0 },
    actionType: "run_employee",
    actionConfig: {
      promptTemplate:
        "请整理上周的交付物完成情况与执行成本摘要：包含已完成 / 进行中 / 风险项、按任务或项目的成本消耗与环比变化，并输出 5 条以内的关键结论。",
      notifySummary: true,
    },
    requiresWebhookToken: false,
  },
  {
    id: "scheduled-script-task-trigger",
    name: "定时触发脚本任务 + 失败通知",
    nameEn: "Scheduled Script Task Trigger + Failure Notify",
    description:
      "每天凌晨 3:00 自动触发选定的脚本任务；建议再配一条「任务失败 → 站内通知」规则，任务异常时第一时间提醒你。",
    descriptionEn:
      "Triggers a selected script task automatically at 03:00 every day. Pair it with a 'task failed → in-app notification' rule so failures reach you immediately.",
    category: "task",
    triggerType: "schedule",
    triggerConfig: { cron: "0 3 * * *", cooldownMs: 60000 },
    actionType: "run_task",
    actionConfig: {},
    requiresWebhookToken: false,
  },
  {
    id: "approval-pending-employee-prereview",
    name: "待审批事项预审（数字员工）",
    nameEn: "Pending Approval Pre-Review by Digital Employee",
    description:
      "出现待审批事项时，让数字员工先做一轮背景梳理与风险预审，把要点推送到站内通知，帮助审批人更快决策。",
    descriptionEn:
      "When an approval is pending, a digital employee prepares context and a risk pre-review, then pushes the key points to your inbox to speed up the decision.",
    category: "employee",
    triggerType: "approval_pending",
    triggerConfig: {},
    actionType: "run_employee",
    actionConfig: {
      promptTemplate:
        "有一条审批事项待处理（审批键：{{event.approvalKey}}）。请结合上下文梳理申请背景、潜在风险与需要确认的关键问题，给出建议的审批关注点。",
      notifySummary: true,
    },
    requiresWebhookToken: false,
    promptVariables: ["{{event.approvalKey}}"],
  },
  {
    id: "hourly-executor-health-digest",
    name: "每小时执行器健康巡检（数字员工）",
    nameEn: "Hourly Executor Health Check by Digital Employee",
    description:
      "每小时整点由数字员工巡检执行器在线状态与近期异常，输出健康摘要并推送到站内通知，离线或异常波动及时可见。",
    descriptionEn:
      "Every hour a digital employee reviews executor online status and recent anomalies, then sends a health digest to your inbox so offline nodes or drift are visible early.",
    category: "employee",
    triggerType: "schedule",
    triggerConfig: { cron: "0 * * * *", cooldownMs: 0 },
    actionType: "run_employee",
    actionConfig: {
      promptTemplate:
        "请对执行器做一次健康巡检：汇总在线 / 离线节点、最近一小时异常与排队情况，指出需要人工关注的节点与建议动作。",
      notifySummary: true,
    },
    requiresWebhookToken: false,
  },
];

/** 返回模板目录的浅拷贝列表（防止调用方改写模块级常量）。 */
export function listPersonalAutomationRecipes(): PersonalAutomationRecipeDto[] {
  return RECIPES.map((recipe) => ({
    ...recipe,
    triggerConfig: { ...recipe.triggerConfig },
    actionConfig: { ...recipe.actionConfig },
    ...(recipe.promptVariables
      ? { promptVariables: [...recipe.promptVariables] }
      : {}),
  }));
}
