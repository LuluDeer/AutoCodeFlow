import { Injectable, Logger } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import {
  OPS_BRIEFING_DEFAULT_WINDOW_HOURS,
  OPS_BRIEFING_MAX_WINDOW_HOURS,
  OPS_BRIEFING_MIN_WINDOW_HOURS,
  type OpsBriefingActionItemDto,
  type OpsBriefingActionSeverity,
  type OpsBriefingApprovalsDto,
  type OpsBriefingExecutionsDto,
  type OpsBriefingHealthLevel,
  type OpsBriefingIntegrationsDto,
  type OpsBriefingLang,
  type OpsBriefingMarkdownResponseDto,
  type OpsBriefingSessionsDto,
  type OpsBriefingSummaryResponseDto,
  type OpsBriefingTopFailingTaskDto,
} from "./dto/ops-briefing.dto";

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

/** Top 高频失败任务返回上限。 */
export const MAX_TOP_FAILING_TASKS = 5;
/** 脱敏后的单条错误摘要最大长度。 */
export const MAX_BRIEFING_ERROR_LENGTH = 240;
/** 凭据临期巡检窗口（天，与凭据授权台账默认告警窗口 14 天保持一致）。 */
export const CREDENTIAL_EXPIRY_ALERT_WINDOW_DAYS = 14;
/** 事件订阅连续失败告警阈值（与订阅健康服务 failing 口径对齐）。 */
export const SUBSCRIPTION_FAILING_CONSECUTIVE_THRESHOLD = 3;

const SEVERITY_RANK: Readonly<Record<OpsBriefingActionSeverity, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  info: 3,
};

interface RawExecutionOverviewRow {
  total: number | string | null;
  succeeded: number | string | null;
  failed: number | string | null;
  running: number | string | null;
}

interface RawTopFailingTaskRow {
  taskId: string;
  taskName: string | null;
  failCount: number | string | null;
  lastError: string | null;
}

interface RawApprovalsRow {
  pendingCount: number | string | null;
  oldestCreatedAt: Date | string | null;
}

interface RawSessionsRow {
  totalInWindow: number | string | null;
  runningCount: number | string | null;
  waitingApprovalCount: number | string | null;
  failedCount: number | string | null;
}

interface RawCountRow {
  count: number | string | null;
}

function toNonNegInt(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

function toDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

function escapeMarkdownCell(text: string): string {
  return text
    .replace(/[\r\n]+/g, " ")
    .replace(/\|/g, "\\|")
    .replace(/`/g, "'")
    .trim();
}

/** 规范化并钳制统计窗口（1..168 小时，默认 24）。 */
export function clampWindowHours(windowHours?: number): number {
  if (typeof windowHours !== "number" || !Number.isFinite(windowHours)) {
    return OPS_BRIEFING_DEFAULT_WINDOW_HOURS;
  }
  const rounded = Math.trunc(windowHours);
  if (rounded < OPS_BRIEFING_MIN_WINDOW_HOURS) {
    return OPS_BRIEFING_MIN_WINDOW_HOURS;
  }
  if (rounded > OPS_BRIEFING_MAX_WINDOW_HOURS) {
    return OPS_BRIEFING_MAX_WINDOW_HOURS;
  }
  return rounded;
}

/** 规范化简报语言（默认 zh）。 */
export function normalizeBriefingLang(lang?: string): OpsBriefingLang {
  return lang === "en" ? "en" : "zh";
}

/** 计算窗口内终态通过率（0..100，保留至多两位小数；无终态样本时为 100）。 */
export function computePassRatePct(succeeded: number, failed: number): number {
  const completed = succeeded + failed;
  if (completed <= 0) return 100;
  return Math.round((succeeded / completed) * 10_000) / 100;
}

/** 脱敏并截断错误摘要，避免原始令牌或凭据进入简报与日志。 */
export function sanitizeBriefingError(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const redacted = sanitizeSecrets(trimmed);
  const compact = redacted.replace(/[\r\n\t]+/g, " ").trim();
  if (!compact) return undefined;
  return compact.length > MAX_BRIEFING_ERROR_LENGTH
    ? `${compact.slice(0, MAX_BRIEFING_ERROR_LENGTH - 1)}…`
    : compact;
}

/** 根据汇总指标生成按严重度排序的自动化运维处置建议。 */
export function buildOpsBriefingActionItems(input: {
  windowHours: number;
  executions: OpsBriefingExecutionsDto;
  approvals: OpsBriefingApprovalsDto;
  sessions: OpsBriefingSessionsDto;
  integrations: OpsBriefingIntegrationsDto;
  degradedSections: readonly string[];
}): OpsBriefingActionItemDto[] {
  const {
    windowHours,
    executions,
    approvals,
    sessions,
    integrations,
    degradedSections,
  } = input;
  const items: OpsBriefingActionItemDto[] = [];

  if (executions.failed > 0) {
    const isCritical =
      (executions.failed >= 5 && executions.passRatePct < 80) ||
      (executions.failed >= 3 && executions.passRatePct < 60);
    const isHigh = executions.failed >= 3 || executions.passRatePct < 90;
    const topTask = executions.topFailingTasks[0];
    const topZh = topTask
      ? `；高频失败任务：${topTask.taskName}（${topTask.failCount} 次）`
      : "";
    const topEn = topTask
      ? `; top failing task: ${topTask.taskName} (${topTask.failCount}x)`
      : "";

    items.push({
      severity: isCritical ? "critical" : isHigh ? "high" : "medium",
      category: "executions",
      titleZh: `近 ${windowHours} 小时有 ${executions.failed} 次任务执行失败或超时`,
      titleEn: `${executions.failed} task execution(s) failed or timed out in the last ${windowHours}h`,
      detailZh: `窗口内总执行 ${executions.total} 次，终态通过率 ${executions.passRatePct}%${topZh}`,
      detailEn: `${executions.total} total execution(s) in window, pass rate ${executions.passRatePct}%${topEn}`,
      route: "/executions",
      count: executions.failed,
    });
  }

  if (approvals.pendingCount > 0) {
    const oldest = approvals.oldestPendingMinutes ?? 0;
    const isCritical = oldest >= 120 || approvals.pendingCount >= 10;
    const isHigh = oldest >= 30 || approvals.pendingCount >= 5;
    const waitZh =
      approvals.oldestPendingMinutes !== null
        ? `最久已等待 ${approvals.oldestPendingMinutes} 分钟，请尽快前往收件箱审批放行或拒绝。`
        : "请前往收件箱尽快审批处置，避免自动化链路长期挂起。";
    const waitEn =
      approvals.oldestPendingMinutes !== null
        ? `Oldest request has been waiting ${approvals.oldestPendingMinutes} min; review in Inbox to unblock paused workflows.`
        : "Review pending requests in Inbox to prevent stalled automation runs.";

    items.push({
      severity: isCritical ? "critical" : isHigh ? "high" : "medium",
      category: "approvals",
      titleZh: `当前有 ${approvals.pendingCount} 条 Agent 工具审批待处置`,
      titleEn: `${approvals.pendingCount} pending Agent approval(s) awaiting review`,
      detailZh: waitZh,
      detailEn: waitEn,
      route: "/inbox",
      count: approvals.pendingCount,
    });
  }

  if (integrations.unhealthyMcpCount > 0) {
    items.push({
      severity: integrations.unhealthyMcpCount >= 2 ? "critical" : "high",
      category: "integrations",
      titleZh: `${integrations.unhealthyMcpCount} 台已启用 MCP 服务异常或需重新鉴权`,
      titleEn: `${integrations.unhealthyMcpCount} enabled MCP server(s) unhealthy or require re-authentication`,
      detailZh:
        "存在状态为 error/disconnected 或 authRequired 的外部 MCP 工具服务，建议立即探活并核对凭据。",
      detailEn:
        "Enabled MCP servers reported error/disconnected or auth-required state; run health probe and verify credentials.",
      route: "/mcp-servers",
      count: integrations.unhealthyMcpCount,
    });
  }

  if (
    integrations.failingSubscriptionsCount > 0 ||
    integrations.deadLetterCount > 0
  ) {
    const isCritical =
      integrations.failingSubscriptionsCount >= 2 ||
      integrations.deadLetterCount >= 20;
    const isHigh =
      integrations.failingSubscriptionsCount > 0 ||
      integrations.deadLetterCount >= 5;
    const titleZh =
      integrations.failingSubscriptionsCount > 0 &&
      integrations.deadLetterCount > 0
        ? `${integrations.failingSubscriptionsCount} 条事件订阅持续失败，且积压 ${integrations.deadLetterCount} 条死信`
        : integrations.failingSubscriptionsCount > 0
          ? `${integrations.failingSubscriptionsCount} 条事件订阅连续投递失败`
          : `事件订阅队列积压 ${integrations.deadLetterCount} 条未重放死信`;
    const titleEn =
      integrations.failingSubscriptionsCount > 0 &&
      integrations.deadLetterCount > 0
        ? `${integrations.failingSubscriptionsCount} failing event subscription(s) and ${integrations.deadLetterCount} dead-letter event(s)`
        : integrations.failingSubscriptionsCount > 0
          ? `${integrations.failingSubscriptionsCount} event subscription(s) experiencing consecutive delivery failures`
          : `${integrations.deadLetterCount} un-replayed event subscription dead-letter(s) queued`;

    items.push({
      severity: isCritical ? "critical" : isHigh ? "high" : "medium",
      category: "integrations",
      titleZh,
      titleEn,
      detailZh:
        "请在系统设置中检查下游回调端点可用性，并在恢复后批量重放死信事件。",
      detailEn:
        "Inspect webhook endpoint availability in Settings and replay queued dead-letter events once recovered.",
      route: "/settings",
      count:
        integrations.deadLetterCount > 0
          ? integrations.deadLetterCount
          : integrations.failingSubscriptionsCount,
    });
  }

  if (integrations.expiringCredentialsCount > 0) {
    items.push({
      severity: integrations.expiringCredentialsCount >= 3 ? "high" : "medium",
      category: "credentials",
      titleZh: `${integrations.expiringCredentialsCount} 份外部凭据即将到期或刷新失败`,
      titleEn: `${integrations.expiringCredentialsCount} external credential(s) expiring soon or failed to refresh`,
      detailZh: `包含 ${CREDENTIAL_EXPIRY_ALERT_WINDOW_DAYS} 天内到期、已过期未撤销或自动刷新失败的凭据，请及时轮换以防自动化任务中断。`,
      detailEn: `Includes active credentials expiring within ${CREDENTIAL_EXPIRY_ALERT_WINDOW_DAYS} days, already expired, or with failed token refresh; rotate before automation fails.`,
      route: "/me/credentials",
      count: integrations.expiringCredentialsCount,
    });
  }

  if (sessions.failedCount > 0) {
    items.push({
      severity: sessions.failedCount >= 3 ? "high" : "medium",
      category: "sessions",
      titleZh: `近 ${windowHours} 小时有 ${sessions.failedCount} 个数字员工会话失败或超预算`,
      titleEn: `${sessions.failedCount} digital employee session(s) failed or exceeded budget in the last ${windowHours}h`,
      detailZh: `当前运行中 ${sessions.runningCount} 个，等待审批/输入 ${sessions.waitingApprovalCount} 个，建议检查失败会话轨迹与预算配额。`,
      detailEn: `${sessions.runningCount} currently running and ${sessions.waitingApprovalCount} waiting for approval/input; inspect failed traces and budget limits.`,
      route: "/agent-sessions",
      count: sessions.failedCount,
    });
  }

  if (degradedSections.length > 0) {
    items.push({
      severity: degradedSections.length >= 3 ? "medium" : "info",
      category: "integrations",
      titleZh: `${degradedSections.length} 个监控维度查询降级，当前简报为部分结果`,
      titleEn: `${degradedSections.length} telemetry section(s) degraded; briefing reflects partial data`,
      detailZh: `降级维度：${degradedSections.join(", ")}。请检查数据库表结构与连接状态。`,
      detailEn: `Degraded sections: ${degradedSections.join(", ")}. Verify database connectivity and schema health.`,
      route: "/settings",
      count: degradedSections.length,
    });
  }

  return items.sort((a, b) => {
    const rankDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (rankDiff !== 0) return rankDiff;
    return (b.count ?? 0) - (a.count ?? 0);
  });
}

/** 计算平台自动化运行综合健康分（0..100）与健康等级。 */
export function computeOpsBriefingHealth(input: {
  executions: OpsBriefingExecutionsDto;
  approvals: OpsBriefingApprovalsDto;
  sessions: OpsBriefingSessionsDto;
  integrations: OpsBriefingIntegrationsDto;
  actionItems: readonly OpsBriefingActionItemDto[];
  degradedSections: readonly string[];
}): { healthScore: number; healthLevel: OpsBriefingHealthLevel } {
  const {
    executions,
    approvals,
    sessions,
    integrations,
    actionItems,
    degradedSections,
  } = input;

  let penalty = 0;

  // 1. 自动化任务执行可靠性（封顶扣 35 分）
  if (executions.failed > 0) {
    const ratePenalty = Math.min(
      25,
      Math.round((100 - executions.passRatePct) * 0.5),
    );
    const volumePenalty = Math.min(10, executions.failed * 2);
    penalty += Math.min(35, ratePenalty + volumePenalty);
  }

  // 2. 待人工审批积压与时延（封顶扣 20 分）
  if (approvals.pendingCount > 0) {
    const countPenalty = Math.min(10, approvals.pendingCount * 2);
    const waitMin = approvals.oldestPendingMinutes ?? 0;
    const waitPenalty =
      waitMin >= 120 ? 10 : waitMin >= 60 ? 6 : waitMin >= 30 ? 3 : 0;
    penalty += Math.min(20, countPenalty + waitPenalty);
  }

  // 3. 数字员工会话失败与挂起（封顶扣 15 分）
  const sessionFailPenalty = Math.min(10, sessions.failedCount * 3);
  const sessionWaitPenalty = Math.min(5, sessions.waitingApprovalCount);
  penalty += Math.min(15, sessionFailPenalty + sessionWaitPenalty);

  // 4. 外部集成、订阅死信与凭据到期（封顶扣 30 分）
  const mcpPenalty = Math.min(12, integrations.unhealthyMcpCount * 6);
  const subPenalty = Math.min(10, integrations.failingSubscriptionsCount * 5);
  const dlPenalty =
    integrations.deadLetterCount > 0
      ? Math.min(8, Math.ceil(integrations.deadLetterCount / 2) * 2)
      : 0;
  const credPenalty = Math.min(8, integrations.expiringCredentialsCount * 2);
  penalty += Math.min(30, mcpPenalty + subPenalty + dlPenalty + credPenalty);

  // 5. 监控维度降级（封顶扣 10 分，避免残缺数据误报满分）
  if (degradedSections.length > 0) {
    penalty += Math.min(10, degradedSections.length * 3);
  }

  const healthScore = Math.max(0, Math.min(100, Math.round(100 - penalty)));
  const hasCritical = actionItems.some((item) => item.severity === "critical");
  const hasHigh = actionItems.some((item) => item.severity === "high");

  let healthLevel: OpsBriefingHealthLevel;
  if (healthScore < 60 || hasCritical) {
    healthLevel = "critical";
  } else if (healthScore < 85 || hasHigh) {
    healthLevel = "attention";
  } else {
    healthLevel = "healthy";
  }

  return { healthScore, healthLevel };
}

/** 构造安全的归档文件名。 */
export function buildOpsBriefingFilename(
  generatedAt: string,
  windowHours: number,
  lang: OpsBriefingLang,
): string {
  const dateStamp = /^\d{4}-\d{2}-\d{2}/.test(generatedAt)
    ? generatedAt.slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  return `ops-briefing-${dateStamp}-${windowHours}h-${lang}.md`;
}

/** 将结构化运行简报渲染为可直接粘贴进值班群/交接单的 Markdown 文本。 */
export function renderOpsBriefingMarkdown(
  summary: OpsBriefingSummaryResponseDto,
  lang: OpsBriefingLang,
): string {
  const isZh = lang === "zh";
  const levelLabel = isZh
    ? summary.healthLevel === "healthy"
      ? "健康 (healthy)"
      : summary.healthLevel === "attention"
        ? "关注 (attention)"
        : "严重告警 (critical)"
    : summary.healthLevel === "healthy"
      ? "Healthy"
      : summary.healthLevel === "attention"
        ? "Attention"
        : "Critical";

  const lines: string[] = [];
  if (isZh) {
    lines.push(`# 企业自动化运维运行简报（近 ${summary.windowHours} 小时）`);
    lines.push("");
    lines.push(
      `- **生成时间**：\`${summary.generatedAt}\`  |  **综合健康分**：**${summary.healthScore}/100**（${levelLabel}）`,
    );
    lines.push("");
    lines.push("## 核心运行态势");
    lines.push("");
    lines.push("| 运维维度 | 核心指标 | 状态摘要 |");
    lines.push("| --- | --- | --- |");
    lines.push(
      `| 自动化任务执行 | 总计 ${summary.executions.total} · 成功 ${summary.executions.succeeded} · 失败/超时 ${summary.executions.failed} · 运行中 ${summary.executions.running} | 通过率 **${summary.executions.passRatePct}%** |`,
    );
    lines.push(
      `| Agent 工具审批 | 待审批 ${summary.approvals.pendingCount} 条 | ${
        summary.approvals.oldestPendingMinutes !== null
          ? `最久等待 ${summary.approvals.oldestPendingMinutes} 分钟`
          : "无积压"
      } |`,
    );
    lines.push(
      `| 数字员工会话 | 窗口新建 ${summary.sessions.totalInWindow} · 运行中 ${summary.sessions.runningCount} · 待审批 ${summary.sessions.waitingApprovalCount} · 失败 ${summary.sessions.failedCount} | ${
        summary.sessions.failedCount > 0 ? "存在失败会话" : "运行平稳"
      } |`,
    );
    lines.push(
      `| 集成与凭据健康 | 异常 MCP ${summary.integrations.unhealthyMcpCount} · 失败订阅 ${summary.integrations.failingSubscriptionsCount} · 死信 ${summary.integrations.deadLetterCount} · 临期/异常凭据 ${summary.integrations.expiringCredentialsCount} | ${
        summary.integrations.unhealthyMcpCount +
          summary.integrations.failingSubscriptionsCount +
          summary.integrations.deadLetterCount +
          summary.integrations.expiringCredentialsCount >
        0
          ? "需关注集成与凭据"
          : "全部正常"
      } |`,
    );
  } else {
    lines.push(
      `# Enterprise Automation Ops Briefing (Last ${summary.windowHours}h)`,
    );
    lines.push("");
    lines.push(
      `- **Generated At**: \`${summary.generatedAt}\`  |  **Health Score**: **${summary.healthScore}/100** (${levelLabel})`,
    );
    lines.push("");
    lines.push("## Core Operational Snapshot");
    lines.push("");
    lines.push("| Dimension | Metrics | Status |");
    lines.push("| --- | --- | --- |");
    lines.push(
      `| Task Executions | Total ${summary.executions.total} · Succeeded ${summary.executions.succeeded} · Failed/Timeout ${summary.executions.failed} · Running ${summary.executions.running} | Pass Rate **${summary.executions.passRatePct}%** |`,
    );
    lines.push(
      `| Agent Approvals | Pending ${summary.approvals.pendingCount} | ${
        summary.approvals.oldestPendingMinutes !== null
          ? `Oldest waiting ${summary.approvals.oldestPendingMinutes} min`
          : "No backlog"
      } |`,
    );
    lines.push(
      `| Digital Employee Sessions | Window ${summary.sessions.totalInWindow} · Running ${summary.sessions.runningCount} · Waiting ${summary.sessions.waitingApprovalCount} · Failed ${summary.sessions.failedCount} | ${
        summary.sessions.failedCount > 0 ? "Failures detected" : "Nominal"
      } |`,
    );
    lines.push(
      `| Integrations & Credentials | Unhealthy MCP ${summary.integrations.unhealthyMcpCount} · Failing Subs ${summary.integrations.failingSubscriptionsCount} · Dead Letters ${summary.integrations.deadLetterCount} · Expiring Creds ${summary.integrations.expiringCredentialsCount} | ${
        summary.integrations.unhealthyMcpCount +
          summary.integrations.failingSubscriptionsCount +
          summary.integrations.deadLetterCount +
          summary.integrations.expiringCredentialsCount >
        0
          ? "Action required"
          : "All healthy"
      } |`,
    );
  }

  if (summary.executions.topFailingTasks.length > 0) {
    lines.push("");
    lines.push(isZh ? "## 高频失败任务 Top 列表" : "## Top Failing Tasks");
    lines.push("");
    lines.push(
      isZh
        ? "| 任务名称 | 失败次数 | 最近错误摘要 |"
        : "| Task Name | Failures | Latest Error |",
    );
    lines.push("| --- | ---: | --- |");
    for (const task of summary.executions.topFailingTasks) {
      const safeName = escapeMarkdownCell(task.taskName || task.taskId);
      const safeErr = task.lastError
        ? escapeMarkdownCell(task.lastError)
        : isZh
          ? "无错误摘要"
          : "N/A";
      lines.push(`| ${safeName} | ${task.failCount} | ${safeErr} |`);
    }
  }

  lines.push("");
  lines.push(isZh ? "## 优先处置建议" : "## Prioritized Action Items");
  lines.push("");
  if (summary.actionItems.length === 0) {
    lines.push(
      isZh
        ? "- 暂无待处置异常，自动化任务、数字员工与外部集成整体运行平稳。"
        : "- No open action items; automated tasks, digital employees, and external integrations are operating normally.",
    );
  } else {
    for (const item of summary.actionItems) {
      const sevTag = item.severity.toUpperCase();
      const title = isZh ? item.titleZh : item.titleEn;
      const detail = isZh ? item.detailZh : item.detailEn;
      lines.push(
        `- [ ] **[${sevTag}]** ${title} (\`${item.route}\`)${detail ? ` — ${detail}` : ""}`,
      );
    }
  }

  if (summary.degradedSections.length > 0) {
    lines.push("");
    lines.push(
      isZh
        ? `> ⚠️ **降级提示**：以下统计维度本次查询失败并已自动降级：\`${summary.degradedSections.join("`, `")}\`。`
        : `> ⚠️ **Degraded Telemetry**: The following sections failed to query and degraded gracefully: \`${summary.degradedSections.join("`, `")}\`.`,
    );
  }

  lines.push("");
  return lines.join("\n");
}

/**
 * FEAT-OPS-BRIEFING：企业自动化运维运行简报聚合服务（纯只读、零迁移）。
 *
 * 严格解耦与 Fail-Open 设计：
 * - 通过 `@InjectDataSource()` 直接执行轻量参数化只读聚合 SQL，不引入任何业务模块 DI 环；
 * - 全部 8 个子查询并发经 `Promise.allSettled` + 独立 `try/catch` 隔离执行，任一子表缺失或查询
 *   异常时仅将该维度记入 `degradedSections` 并以零值回退，绝不导致简报接口 500；
 * - 绝不读取凭据密文或订阅密钥列，错误摘要统一经 `sanitizeSecrets` 脱敏。
 */
@Injectable()
export class OpsBriefingService {
  private readonly logger = new Logger(OpsBriefingService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  async getSummary(
    windowHours?: number,
    now: Date = new Date(),
  ): Promise<OpsBriefingSummaryResponseDto> {
    const resolvedWindowHours = clampWindowHours(windowHours);
    const since = new Date(now.getTime() - resolvedWindowHours * MS_PER_HOUR);
    const credExpiryCutoff = new Date(
      now.getTime() + CREDENTIAL_EXPIRY_ALERT_WINDOW_DAYS * MS_PER_DAY,
    );
    const degradedSections: string[] = [];

    const [
      execOverviewRes,
      topFailingRes,
      approvalsRes,
      sessionsRes,
      unhealthyMcpRes,
      failingSubsRes,
      deadLettersRes,
      expiringCredsRes,
    ] = await Promise.allSettled([
      this.runSectionQuery(
        "executions",
        () => this.queryExecutionsOverview(since),
        { total: 0, succeeded: 0, failed: 0, running: 0 },
        degradedSections,
      ),
      this.runSectionQuery(
        "executions_top_failing",
        () => this.queryTopFailingTasks(since),
        [],
        degradedSections,
      ),
      this.runSectionQuery(
        "approvals",
        () => this.queryPendingApprovals(now),
        { pendingCount: 0, oldestPendingMinutes: null },
        degradedSections,
      ),
      this.runSectionQuery(
        "sessions",
        () => this.querySessionsSummary(since),
        {
          totalInWindow: 0,
          runningCount: 0,
          waitingApprovalCount: 0,
          failedCount: 0,
        },
        degradedSections,
      ),
      this.runSectionQuery(
        "mcp_servers",
        () => this.queryUnhealthyMcpCount(),
        0,
        degradedSections,
      ),
      this.runSectionQuery(
        "event_subscriptions",
        () => this.queryFailingSubscriptionsCount(),
        0,
        degradedSections,
      ),
      this.runSectionQuery(
        "event_dead_letters",
        () => this.queryDeadLetterCount(),
        0,
        degradedSections,
      ),
      this.runSectionQuery(
        "user_credentials",
        () => this.queryExpiringCredentialsCount(credExpiryCutoff),
        0,
        degradedSections,
      ),
    ]);

    const execOverview = this.unwrapSettled(
      execOverviewRes,
      "executions",
      { total: 0, succeeded: 0, failed: 0, running: 0 },
      degradedSections,
    );
    const topFailingTasks = this.unwrapSettled(
      topFailingRes,
      "executions_top_failing",
      [],
      degradedSections,
    );
    const approvals = this.unwrapSettled(
      approvalsRes,
      "approvals",
      { pendingCount: 0, oldestPendingMinutes: null },
      degradedSections,
    );
    const sessions = this.unwrapSettled(
      sessionsRes,
      "sessions",
      {
        totalInWindow: 0,
        runningCount: 0,
        waitingApprovalCount: 0,
        failedCount: 0,
      },
      degradedSections,
    );
    const unhealthyMcpCount = this.unwrapSettled(
      unhealthyMcpRes,
      "mcp_servers",
      0,
      degradedSections,
    );
    const failingSubscriptionsCount = this.unwrapSettled(
      failingSubsRes,
      "event_subscriptions",
      0,
      degradedSections,
    );
    const deadLetterCount = this.unwrapSettled(
      deadLettersRes,
      "event_dead_letters",
      0,
      degradedSections,
    );
    const expiringCredentialsCount = this.unwrapSettled(
      expiringCredsRes,
      "user_credentials",
      0,
      degradedSections,
    );

    const executions: OpsBriefingExecutionsDto = {
      total: execOverview.total,
      succeeded: execOverview.succeeded,
      failed: execOverview.failed,
      running: execOverview.running,
      passRatePct: computePassRatePct(
        execOverview.succeeded,
        execOverview.failed,
      ),
      topFailingTasks,
    };

    const integrations: OpsBriefingIntegrationsDto = {
      unhealthyMcpCount,
      failingSubscriptionsCount,
      deadLetterCount,
      expiringCredentialsCount,
    };

    const actionItems = buildOpsBriefingActionItems({
      windowHours: resolvedWindowHours,
      executions,
      approvals,
      sessions,
      integrations,
      degradedSections,
    });

    const { healthScore, healthLevel } = computeOpsBriefingHealth({
      executions,
      approvals,
      sessions,
      integrations,
      actionItems,
      degradedSections,
    });

    return {
      generatedAt: now.toISOString(),
      windowHours: resolvedWindowHours,
      healthScore,
      healthLevel,
      executions,
      approvals,
      sessions,
      integrations,
      actionItems,
      degradedSections,
    };
  }

  async getMarkdown(
    windowHours?: number,
    lang?: OpsBriefingLang,
    now: Date = new Date(),
  ): Promise<OpsBriefingMarkdownResponseDto> {
    const resolvedLang = normalizeBriefingLang(lang);
    const summary = await this.getSummary(windowHours, now);
    const markdown = renderOpsBriefingMarkdown(summary, resolvedLang);
    const filename = buildOpsBriefingFilename(
      summary.generatedAt,
      summary.windowHours,
      resolvedLang,
    );

    return {
      markdown,
      generatedAt: summary.generatedAt,
      healthScore: summary.healthScore,
      windowHours: summary.windowHours,
      lang: resolvedLang,
      filename,
    };
  }

  private async runSectionQuery<T>(
    section: string,
    fn: () => Promise<T>,
    fallback: T,
    degradedSections: string[],
  ): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      this.recordSectionDegraded(section, err, degradedSections);
      return fallback;
    }
  }

  private unwrapSettled<T>(
    result: PromiseSettledResult<T>,
    section: string,
    fallback: T,
    degradedSections: string[],
  ): T {
    if (result.status === "fulfilled") {
      return result.value;
    }
    this.recordSectionDegraded(section, result.reason, degradedSections);
    return fallback;
  }

  private recordSectionDegraded(
    section: string,
    err: unknown,
    degradedSections: string[],
  ): void {
    const rawMsg =
      err instanceof Error ? err.message : String(err ?? "unknown error");
    const safeMsg = sanitizeBriefingError(rawMsg) ?? "query_failed";
    this.logger.warn(
      `[ops-briefing] section "${section}" degraded: ${safeMsg}`,
    );
    if (!degradedSections.includes(section)) {
      degradedSections.push(section);
    }
  }

  private async runQuery<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const rows = await this.dataSource.query(sql, params);
    return Array.isArray(rows) ? (rows as T[]) : [];
  }

  private async queryExecutionsOverview(since: Date): Promise<{
    total: number;
    succeeded: number;
    failed: number;
    running: number;
  }> {
    const rows = await this.runQuery<RawExecutionOverviewRow>(
      `SELECT
         COUNT(*)::int AS "total",
         COUNT(*) FILTER (WHERE e."status" = 'success')::int AS "succeeded",
         COUNT(*) FILTER (WHERE e."status" IN ('failed', 'timeout'))::int AS "failed",
         COUNT(*) FILTER (WHERE e."status" = 'running')::int AS "running"
       FROM "task_executions" e
       WHERE e."createdAt" >= $1
         AND e."synthetic" = false`,
      [since],
    );
    const row = rows[0];
    return {
      total: toNonNegInt(row?.total),
      succeeded: toNonNegInt(row?.succeeded),
      failed: toNonNegInt(row?.failed),
      running: toNonNegInt(row?.running),
    };
  }

  private async queryTopFailingTasks(
    since: Date,
  ): Promise<OpsBriefingTopFailingTaskDto[]> {
    const rows = await this.runQuery<RawTopFailingTaskRow>(
      `WITH ranked AS (
         SELECT
           e."taskId" AS "taskId",
           e."taskName" AS "taskName",
           COALESCE(NULLIF(TRIM(e."errorMessage"), ''), e."failureReason") AS "errorText",
           e."createdAt" AS "createdAt",
           COUNT(*) OVER (PARTITION BY e."taskId")::int AS "failCount",
           ROW_NUMBER() OVER (PARTITION BY e."taskId" ORDER BY e."createdAt" DESC, e."id" DESC) AS "rn"
         FROM "task_executions" e
         WHERE e."createdAt" >= $1
           AND e."synthetic" = false
           AND e."status" IN ('failed', 'timeout')
       )
       SELECT
         r."taskId",
         r."taskName",
         r."failCount",
         r."errorText" AS "lastError"
       FROM ranked r
       WHERE r."rn" = 1
       ORDER BY r."failCount" DESC, r."createdAt" DESC
       LIMIT $2`,
      [since, MAX_TOP_FAILING_TASKS],
    );

    return rows
      .filter((row) => Boolean(row?.taskId))
      .map((row) => {
        const lastError = sanitizeBriefingError(row.lastError);
        const item: OpsBriefingTopFailingTaskDto = {
          taskId: String(row.taskId),
          taskName:
            typeof row.taskName === "string" && row.taskName.trim().length > 0
              ? row.taskName.trim()
              : String(row.taskId),
          failCount: toNonNegInt(row.failCount),
        };
        if (lastError !== undefined) {
          item.lastError = lastError;
        }
        return item;
      });
  }

  private async queryPendingApprovals(
    now: Date,
  ): Promise<OpsBriefingApprovalsDto> {
    const rows = await this.runQuery<RawApprovalsRow>(
      `SELECT
         COUNT(*)::int AS "pendingCount",
         MIN(a."createdAt") AS "oldestCreatedAt"
       FROM "agent_approvals" a
       WHERE a."status" = 'pending'
         AND (a."expiresAt" IS NULL OR a."expiresAt" > $1)`,
      [now],
    );
    const row = rows[0];
    const pendingCount = toNonNegInt(row?.pendingCount);
    const oldestDate = pendingCount > 0 ? toDate(row?.oldestCreatedAt) : null;
    const oldestPendingMinutes = oldestDate
      ? Math.max(
          0,
          Math.floor((now.getTime() - oldestDate.getTime()) / MS_PER_MINUTE),
        )
      : null;

    return {
      pendingCount,
      oldestPendingMinutes,
    };
  }

  private async querySessionsSummary(
    since: Date,
  ): Promise<OpsBriefingSessionsDto> {
    const rows = await this.runQuery<RawSessionsRow>(
      `SELECT
         COUNT(*) FILTER (WHERE s."createdAt" >= $1)::int AS "totalInWindow",
         COUNT(*) FILTER (WHERE s."status" = 'running')::int AS "runningCount",
         COUNT(*) FILTER (WHERE s."status" = 'waiting_input')::int AS "waitingApprovalCount",
         COUNT(*) FILTER (
           WHERE s."status" IN ('failed', 'budget_exceeded')
             AND COALESCE(s."finishedAt", s."updatedAt", s."createdAt") >= $1
         )::int AS "failedCount"
       FROM "agent_sessions" s
       WHERE s."createdAt" >= $1
          OR s."status" IN ('running', 'waiting_input')
          OR (
            s."status" IN ('failed', 'budget_exceeded')
            AND COALESCE(s."finishedAt", s."updatedAt") >= $1
          )`,
      [since],
    );
    const row = rows[0];
    return {
      totalInWindow: toNonNegInt(row?.totalInWindow),
      runningCount: toNonNegInt(row?.runningCount),
      waitingApprovalCount: toNonNegInt(row?.waitingApprovalCount),
      failedCount: toNonNegInt(row?.failedCount),
    };
  }

  private async queryUnhealthyMcpCount(): Promise<number> {
    const rows = await this.runQuery<RawCountRow>(
      `SELECT COUNT(*)::int AS "count"
       FROM "mcp_client_servers" m
       WHERE m."enabled" = true
         AND (
           m."status" IN ('error', 'disconnected')
           OR m."authRequired" = true
         )`,
    );
    return toNonNegInt(rows[0]?.count);
  }

  private async queryFailingSubscriptionsCount(): Promise<number> {
    const rows = await this.runQuery<RawCountRow>(
      `SELECT COUNT(*)::int AS "count"
       FROM "event_subscriptions" s
       WHERE s."enabled" = true
         AND s."consecutiveFailures" >= $1`,
      [SUBSCRIPTION_FAILING_CONSECUTIVE_THRESHOLD],
    );
    return toNonNegInt(rows[0]?.count);
  }

  private async queryDeadLetterCount(): Promise<number> {
    const rows = await this.runQuery<RawCountRow>(
      `SELECT COUNT(*)::int AS "count"
       FROM "event_subscription_dead_letters"`,
    );
    return toNonNegInt(rows[0]?.count);
  }

  private async queryExpiringCredentialsCount(
    expiryCutoff: Date,
  ): Promise<number> {
    const rows = await this.runQuery<RawCountRow>(
      `SELECT COUNT(*)::int AS "count"
       FROM "user_credentials" c
       WHERE c."revokedAt" IS NULL
         AND (
           (c."expiresAt" IS NOT NULL AND c."expiresAt" <= $1)
           OR c."refreshState" = 'failed'
         )`,
      [expiryCutoff],
    );
    return toNonNegInt(rows[0]?.count);
  }
}
