// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1032 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { createHash } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { RuntimeSecretScrubber } from "../../common/utils/runtime-secret-scrubber.util";
import {
  SHIFT_HANDOVER_DEFAULT_WINDOW_HOURS,
  SHIFT_HANDOVER_MAX_ITEMS,
  SHIFT_HANDOVER_MAX_NOTE_LENGTH,
  SHIFT_HANDOVER_MAX_WINDOW_HOURS,
  SHIFT_HANDOVER_MIN_WINDOW_HOURS,
  type GenerateShiftHandoverDto,
  type ShiftHandoverActiveSessionDto,
  type ShiftHandoverChecklistItemDto,
  type ShiftHandoverChecklistSeverity,
  type ShiftHandoverCompletedSummaryDto,
  type ShiftHandoverDossierDto,
  type ShiftHandoverLang,
  type ShiftHandoverPendingApprovalDto,
  type ShiftHandoverRecentTriggerDto,
  type ShiftHandoverUnresolvedFailureDto,
} from "./dto/shift-handover.dto";

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;

/** 脱敏后单条错误摘要最大长度。 */
export const MAX_ERROR_PREVIEW_LENGTH = 240;
/** 脱敏后审批风险提示最大长度。 */
export const MAX_RISK_HINT_LENGTH = 200;
/** 脱敏后标题/名称最大长度。 */
export const MAX_LABEL_LENGTH = 160;
/** 脱敏后停机闸摘要最大长度。 */
export const MAX_KILL_SWITCH_SUMMARY_LENGTH = 300;

const SEVERITY_RANK: Readonly<Record<ShiftHandoverChecklistSeverity, number>> =
  {
    critical: 0,
    high: 1,
    medium: 2,
    info: 3,
  };

interface RawKillSwitchRow {
  scope: string | null;
  scopeId: string | null;
  reason: string | null;
  by: string | null;
  updatedAt: Date | string | null;
}

interface RawActiveSessionRow {
  sessionId: string;
  title: string | null;
  kind: string | null;
  status: string | null;
  employeeName: string | null;
  updatedAt: Date | string | null;
}

interface RawPendingApprovalRow {
  approvalId: string;
  toolName: string | null;
  sessionId: string;
  reason: string | null;
  requiredApprovers: number | string | null;
  cosignStatus: string | null;
  createdAt: Date | string | null;
}

interface RawUnresolvedFailureRow {
  taskId: string;
  taskName: string | null;
  executionId: string;
  exitCode: number | string | null;
  failedAt: Date | string | null;
  errorText: string | null;
}

interface RawRecentTriggerRow {
  triggerId: string;
  name: string | null;
  recentCount: number | string | null;
  failedCount: number | string | null;
}

interface RawCompletedSummaryRow {
  succeededExecutions: number | string | null;
  failedExecutions: number | string | null;
  succeededSessions: number | string | null;
  failedSessions: number | string | null;
}

interface KillSwitchQueryResult {
  active: boolean;
  summary: string | null;
}

/** 参与规范化 SHA-256 完整性计算的交接单结构化载荷（不含 `integritySha256` 与 `markdown`）。 */
export type ShiftHandoverIntegrityPayload = Omit<
  ShiftHandoverDossierDto,
  "integritySha256" | "markdown"
>;

function toNonNegInt(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

function toOptionalInt(value: unknown): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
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

function stripUnsafeControlChars(
  text: string,
  preserveNewlines: boolean,
): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x7f) continue;
    if (code < 0x20) {
      if (preserveNewlines && (code === 0x0a || code === 0x09)) {
        out += text[i];
      } else if (code === 0x0d || code === 0x0a || code === 0x09) {
        out += " ";
      }
      continue;
    }
    out += text[i];
  }
  return out;
}

function escapeMarkdownCell(text: string): string {
  return text
    .replace(/[\r\n]+/g, " ")
    .replace(/\|/g, "\\|")
    .replace(/`/g, "'")
    .trim();
}

/** 规范化并钳制回顾时间窗口（1..72 小时，默认 12）。 */
export function clampShiftHandoverWindowHours(windowHours?: number): number {
  if (typeof windowHours !== "number" || !Number.isFinite(windowHours)) {
    return SHIFT_HANDOVER_DEFAULT_WINDOW_HOURS;
  }
  const rounded = Math.trunc(windowHours);
  if (rounded < SHIFT_HANDOVER_MIN_WINDOW_HOURS) {
    return SHIFT_HANDOVER_MIN_WINDOW_HOURS;
  }
  if (rounded > SHIFT_HANDOVER_MAX_WINDOW_HOURS) {
    return SHIFT_HANDOVER_MAX_WINDOW_HOURS;
  }
  return rounded;
}

/** 规范化交接单输出语言（默认 zh）。 */
export function normalizeShiftHandoverLang(lang?: string): ShiftHandoverLang {
  return lang === "en" ? "en" : "zh";
}

/**
 * 单行运维文本脱敏并截断：先经 `RuntimeSecretScrubber` 擦除敏感信息，再折行与截断，
 * 避免截断切碎凭据导致漏脱敏。
 */
export function sanitizeShiftHandoverInline(
  raw: unknown,
  maxLength = MAX_ERROR_PREVIEW_LENGTH,
  scrubber: RuntimeSecretScrubber = new RuntimeSecretScrubber(),
): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const scrubbed = scrubber.scrub(trimmed);
  const compact = stripUnsafeControlChars(scrubbed, false)
    .replace(/\s+/g, " ")
    .trim();
  if (!compact) return undefined;
  if (compact.length <= maxLength) return compact;
  return `${compact.slice(0, Math.max(1, maxLength - 1))}…`;
}

/**
 * 交班备注多行脱敏：保留换行结构便于 Markdown 块引用，同时擦除控制字符与所有机密凭据。
 */
export function sanitizeShiftHandoverNote(
  raw: unknown,
  scrubber: RuntimeSecretScrubber = new RuntimeSecretScrubber(),
): string | null {
  if (typeof raw !== "string") return null;
  const normalized = stripUnsafeControlChars(
    raw.replace(/\r\n?/g, "\n"),
    true,
  ).trim();
  if (!normalized) return null;
  const scrubbed = scrubber.scrub(normalized, {
    maxLength: SHIFT_HANDOVER_MAX_NOTE_LENGTH,
  });
  const trimmed = scrubbed.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * 递归规范化 JSON 序列化（按 UTF-16 码元升序排列对象键，忽略 `undefined` 属性，
 * 消除 `-0` 差异），确保跨运行时与字段插入顺序差异下的 SHA-256 指纹完全确定。
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "null";
    return Object.is(value, -0) ? "0" : String(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? "null"
      : JSON.stringify(value.toISOString());
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    const pairs = keys.map(
      (key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`,
    );
    return `{${pairs.join(",")}}`;
  }
  return "null";
}

/** 计算结构化交接单载荷的 64 位小写 SHA-256 完整性摘要。 */
export function computeShiftHandoverIntegritySha256(
  payload: ShiftHandoverIntegrityPayload,
): string {
  const serialized = canonicalJson(payload);
  return createHash("sha256").update(serialized, "utf8").digest("hex");
}

function resolveActorLabel(
  actor: RequestUser | string | null | undefined,
  scrubber: RuntimeSecretScrubber,
): string {
  if (typeof actor === "string") {
    return sanitizeShiftHandoverInline(actor, 128, scrubber) ?? "system";
  }
  if (!actor || typeof actor !== "object") {
    return "system";
  }
  if (isApiKeyUser(actor)) {
    const raw = actor.keyPrefix
      ? `api-key:${actor.keyPrefix}`
      : `user:${actor.userId}`;
    return sanitizeShiftHandoverInline(raw, 128, scrubber) ?? "system";
  }
  const raw =
    actor.username?.trim() ||
    actor.email?.trim() ||
    (typeof actor.id === "number" ? `user:${actor.id}` : "system");
  return sanitizeShiftHandoverInline(raw, 128, scrubber) ?? "system";
}

/** 根据实时运维态势自动生成按严重度排序的值班交接核对条目。 */
export function buildShiftHandoverChecklist(input: {
  windowHours: number;
  killSwitchActive: boolean;
  killSwitchSummary: string | null;
  activeSessions: readonly ShiftHandoverActiveSessionDto[];
  pendingApprovals: readonly ShiftHandoverPendingApprovalDto[];
  unresolvedFailures: readonly ShiftHandoverUnresolvedFailureDto[];
  recentTriggers: readonly ShiftHandoverRecentTriggerDto[];
  outgoingNote: string | null;
  degradedSections: readonly string[];
}): ShiftHandoverChecklistItemDto[] {
  const {
    windowHours,
    killSwitchActive,
    killSwitchSummary,
    activeSessions,
    pendingApprovals,
    unresolvedFailures,
    recentTriggers,
    outgoingNote,
    degradedSections,
  } = input;

  const items: ShiftHandoverChecklistItemDto[] = [];

  if (killSwitchActive) {
    const suffixZh = killSwitchSummary ? `（${killSwitchSummary}）` : "";
    const suffixEn = killSwitchSummary ? ` (${killSwitchSummary})` : "";
    items.push({
      id: "kill-switch-active",
      severity: "critical",
      textZh: `紧急停机闸当前处于生效状态${suffixZh}，接班后请核实处置进展并在确认风险消除后再解除拉闸。`,
      textEn: `Runtime kill switch is currently active${suffixEn}; verify incident status and resume only after confirming safety.`,
      route: "/settings",
    });
  }

  if (pendingApprovals.length > 0) {
    const longestWait = pendingApprovals.reduce(
      (max, item) => Math.max(max, item.waitingMinutes),
      0,
    );
    const severity: ShiftHandoverChecklistSeverity =
      longestWait >= 120 || pendingApprovals.length >= 10
        ? "critical"
        : longestWait >= 30 || pendingApprovals.length >= 3
          ? "high"
          : "medium";
    items.push({
      id: "pending-approvals-review",
      severity,
      textZh: `核查并处置 ${pendingApprovals.length} 条待人工审批的 Agent 工具调用（最久已等待 ${longestWait} 分钟），防止自动化流程持续挂起。`,
      textEn: `Review and resolve ${pendingApprovals.length} pending Agent tool approval(s) (longest wait ${longestWait} min) to unblock stalled workflows.`,
      route: "/inbox",
    });
  }

  if (unresolvedFailures.length > 0) {
    const topTask = unresolvedFailures[0];
    const severity: ShiftHandoverChecklistSeverity =
      unresolvedFailures.length >= 5
        ? "critical"
        : unresolvedFailures.length >= 2
          ? "high"
          : "medium";
    items.push({
      id: "unresolved-task-failures",
      severity,
      textZh: `跟进近 ${windowHours} 小时内 ${unresolvedFailures.length} 个最新执行仍失败的自动化任务（首项：${topTask.taskName}），定位根因并验证恢复。`,
      textEn: `Follow up on ${unresolvedFailures.length} task(s) whose latest execution in the last ${windowHours}h is still failing (first: ${topTask.taskName}), identify root cause, and verify recovery.`,
      route: "/executions",
    });
  }

  if (activeSessions.length > 0) {
    const waitingCount = activeSessions.filter(
      (s) => s.status === "waiting_input",
    ).length;
    const runningCount = activeSessions.length - waitingCount;
    const severity: ShiftHandoverChecklistSeverity =
      waitingCount >= 3 ? "high" : waitingCount > 0 ? "medium" : "info";
    items.push({
      id: "active-sessions-handoff",
      severity,
      textZh: `交接 ${activeSessions.length} 个未结数字员工会话（运行/排队 ${runningCount} 个，等待审批或人工输入 ${waitingCount} 个），跟踪终态收敛与预算余量。`,
      textEn: `Track ${activeSessions.length} active digital employee session(s) (${runningCount} running/pending, ${waitingCount} waiting for approval/input) through completion.`,
      route: "/agent-sessions",
    });
  }

  const failingTriggers = recentTriggers.filter((t) => t.failedCount > 0);
  if (failingTriggers.length > 0) {
    const totalTriggerFailures = failingTriggers.reduce(
      (sum, t) => sum + t.failedCount,
      0,
    );
    const topTrigger = failingTriggers[0];
    const severity: ShiftHandoverChecklistSeverity =
      totalTriggerFailures >= 5 || failingTriggers.length >= 2
        ? "high"
        : "medium";
    items.push({
      id: "inbound-trigger-failures",
      severity,
      textZh: `排查 ${failingTriggers.length} 条入站事件触发器的 ${totalTriggerFailures} 次投递失败（如 ${topTrigger.name}），核对下游目标任务/员工状态。`,
      textEn: `Investigate ${totalTriggerFailures} failed inbound trigger delivery(ies) across ${failingTriggers.length} trigger(s) (e.g., ${topTrigger.name}) and verify target health.`,
      route: "/inbound-triggers",
    });
  }

  if (degradedSections.length > 0) {
    items.push({
      id: "degraded-telemetry-sections",
      severity: degradedSections.length >= 3 ? "high" : "medium",
      textZh: `本次交接单有 ${degradedSections.length} 个聚合数据源查询降级（${degradedSections.join(", ")}），接班后请人工核验缺失维度并检查数据库健康。`,
      textEn: `${degradedSections.length} dossier telemetry section(s) degraded (${degradedSections.join(", ")}); manually verify missing sections and inspect database health.`,
      route: "/settings",
    });
  }

  if (outgoingNote) {
    items.push({
      id: "outgoing-note-review",
      severity: "info",
      textZh:
        "已附交班工程师补充备注，接班人请确认其中的变更窗口、临时豁免与跟进事项。",
      textEn:
        "Outgoing on-call engineer note is attached; incoming engineer should review special instructions and active change windows.",
    });
  }

  const hasNonInfoIssue = items.some((item) => item.severity !== "info");
  if (!hasNonInfoIssue && activeSessions.length === 0) {
    items.push({
      id: "all-clear-steady-state",
      severity: "info",
      textZh: `近 ${windowHours} 小时平台自动化运行平稳，无停机闸激活、无积压审批与未解失败任务，按常规巡检接班即可。`,
      textEn: `Automation state is steady over the last ${windowHours}h with no active kill switches, pending approvals, or unresolved failures; proceed with routine patrol.`,
      route: "/executions",
    });
  }

  return items.sort(
    (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity],
  );
}

/** 将结构化交接单渲染为可直接发送至值班群或运维工单的 Markdown 文本。 */
export function renderShiftHandoverMarkdown(
  dossier: Omit<ShiftHandoverDossierDto, "markdown">,
  lang: ShiftHandoverLang,
): string {
  const isZh = lang === "zh";
  const lines: string[] = [];

  lines.push(
    isZh
      ? `# 企业自动化运维值班交接单（近 ${dossier.windowHours} 小时）`
      : `# Enterprise Automation Ops Shift Handover Dossier (Last ${dossier.windowHours}h)`,
  );
  lines.push("");

  const killSwitchDisplay = dossier.killSwitchActive
    ? isZh
      ? `🔴 已拉闸${dossier.killSwitchSummary ? ` — ${escapeMarkdownCell(dossier.killSwitchSummary)}` : ""}`
      : `🔴 ACTIVE${dossier.killSwitchSummary ? ` — ${escapeMarkdownCell(dossier.killSwitchSummary)}` : ""}`
    : isZh
      ? "🟢 未拉闸（运行正常）"
      : "🟢 Inactive (Normal)";

  lines.push(
    isZh
      ? `> **生成时间**：\`${dossier.generatedAt}\` | **交接窗口**：近 ${dossier.windowHours} 小时 | **生成人**：\`${escapeMarkdownCell(dossier.generatedBy)}\``
      : `> **Generated At**: \`${dossier.generatedAt}\` | **Window**: Last ${dossier.windowHours}h | **Generated By**: \`${escapeMarkdownCell(dossier.generatedBy)}\``,
  );
  lines.push(
    isZh
      ? `> **停机闸状态**：${killSwitchDisplay}`
      : `> **Kill Switch**: ${killSwitchDisplay}`,
  );
  lines.push(
    isZh
      ? `> **完整性指纹 (SHA-256)**：\`${dossier.integritySha256}\``
      : `> **Integrity Digest (SHA-256)**: \`${dossier.integritySha256}\``,
  );
  lines.push("");

  // 1. Checklist
  lines.push(isZh ? "## 1. 接班核对清单" : "## 1. Incoming Shift Checklist");
  lines.push("");
  for (const item of dossier.checklist) {
    const tag = item.severity.toUpperCase();
    const text = isZh ? item.textZh : item.textEn;
    const routeSuffix = item.route ? ` (\`${item.route}\`)` : "";
    lines.push(`- [ ] **[${tag}]** ${text}${routeSuffix}`);
  }
  lines.push("");

  // 2. Outgoing note (if present)
  if (dossier.outgoingNote) {
    lines.push(isZh ? "## 2. 交班人备注" : "## 2. Outgoing Engineer Note");
    lines.push("");
    for (const noteLine of dossier.outgoingNote.split("\n")) {
      lines.push(`> ${noteLine}`);
    }
    lines.push("");
  }

  // 3. Active digital employee sessions
  lines.push(
    isZh
      ? `## 未结数字员工会话（${dossier.activeSessions.length}）`
      : `## Active Digital Employee Sessions (${dossier.activeSessions.length})`,
  );
  lines.push("");
  if (dossier.activeSessions.length === 0) {
    lines.push(
      isZh
        ? "_当前无进行中或等待审批的数字员工会话。_"
        : "_No in-flight or waiting digital employee sessions._",
    );
  } else {
    lines.push(
      isZh
        ? "| 会话 ID | 标题 | 状态 | 数字员工 | 更新时间 |"
        : "| Session ID | Title | Status | Digital Employee | Updated At |",
    );
    lines.push("| --- | --- | --- | --- | --- |");
    for (const s of dossier.activeSessions) {
      const emp = s.employeeName ? escapeMarkdownCell(s.employeeName) : "-";
      lines.push(
        `| \`${escapeMarkdownCell(s.sessionId)}\` | ${escapeMarkdownCell(s.title)} | \`${escapeMarkdownCell(s.status)}\` | ${emp} | \`${escapeMarkdownCell(s.updatedAt)}\` |`,
      );
    }
  }
  lines.push("");

  // 4. Pending approvals
  lines.push(
    isZh
      ? `## 待人工审批队列（${dossier.pendingApprovals.length}）`
      : `## Pending Tool Approvals (${dossier.pendingApprovals.length})`,
  );
  lines.push("");
  if (dossier.pendingApprovals.length === 0) {
    lines.push(
      isZh ? "_当前无待审批的工具调用请求。_" : "_No pending tool approvals._",
    );
  } else {
    lines.push(
      isZh
        ? "| 审批键 | 工具名 | 会话 ID | 等待时长(分) | 风险/审批说明 |"
        : "| Approval ID | Tool | Session ID | Waiting (min) | Risk Hint |",
    );
    lines.push("| --- | --- | --- | ---: | --- |");
    for (const a of dossier.pendingApprovals) {
      const hint = a.riskHint ? escapeMarkdownCell(a.riskHint) : "-";
      lines.push(
        `| \`${escapeMarkdownCell(a.approvalId)}\` | \`${escapeMarkdownCell(a.toolName)}\` | \`${escapeMarkdownCell(a.sessionId)}\` | ${a.waitingMinutes} | ${hint} |`,
      );
    }
  }
  lines.push("");

  // 5. Unresolved failures
  lines.push(
    isZh
      ? `## 窗口内最新仍失败任务（${dossier.unresolvedFailures.length}）`
      : `## Unresolved Task Failures (${dossier.unresolvedFailures.length})`,
  );
  lines.push("");
  if (dossier.unresolvedFailures.length === 0) {
    lines.push(
      isZh
        ? `_近 ${dossier.windowHours} 小时内无未解决的任务执行失败。_`
        : `_No unresolved task execution failures in the last ${dossier.windowHours}h._`,
    );
  } else {
    lines.push(
      isZh
        ? "| 任务名称 | 执行 ID | 退出码 | 失败时间 | 错误预览（已脱敏） |"
        : "| Task | Execution ID | Exit Code | Failed At | Error Preview (Redacted) |",
    );
    lines.push("| --- | --- | ---: | --- | --- |");
    for (const f of dossier.unresolvedFailures) {
      const exitCell = f.exitCode !== undefined ? String(f.exitCode) : "-";
      const errCell = f.errorPreview
        ? escapeMarkdownCell(f.errorPreview)
        : isZh
          ? "无错误摘要"
          : "N/A";
      lines.push(
        `| ${escapeMarkdownCell(f.taskName)} | \`${escapeMarkdownCell(f.executionId)}\` | ${exitCell} | \`${escapeMarkdownCell(f.failedAt)}\` | ${errCell} |`,
      );
    }
  }
  lines.push("");

  // 6. Recent inbound triggers
  lines.push(
    isZh
      ? `## 近期入站事件触发器（${dossier.recentTriggers.length}）`
      : `## Recent Inbound Triggers (${dossier.recentTriggers.length})`,
  );
  lines.push("");
  if (dossier.recentTriggers.length === 0) {
    lines.push(
      isZh
        ? `_近 ${dossier.windowHours} 小时内无入站触发器投递记录。_`
        : `_No inbound trigger deliveries recorded in the last ${dossier.windowHours}h._`,
    );
  } else {
    lines.push(
      isZh
        ? "| 触发器 | 近期投递次数 | 失败次数 |"
        : "| Trigger | Recent Deliveries | Failed |",
    );
    lines.push("| --- | ---: | ---: |");
    for (const t of dossier.recentTriggers) {
      lines.push(
        `| ${escapeMarkdownCell(t.name)} | ${t.recentCount} | ${t.failedCount} |`,
      );
    }
  }
  lines.push("");

  // 7. Optional completed summary
  if (dossier.completedSummary) {
    const cs = dossier.completedSummary;
    const totalExec = cs.succeededExecutions + cs.failedExecutions;
    const passRate =
      totalExec > 0
        ? Math.round((cs.succeededExecutions / totalExec) * 10_000) / 100
        : 100;
    lines.push(
      isZh ? "## 窗口内已完成作业概况" : "## Window Completed Summary",
    );
    lines.push("");
    if (isZh) {
      lines.push(
        `- 自动化任务终态执行：成功 **${cs.succeededExecutions}** 次 / 失败或超时 **${cs.failedExecutions}** 次（终态通过率 **${passRate}%**）`,
      );
      lines.push(
        `- 数字员工终态会话：正常结束 **${cs.succeededSessions}** 个 / 失败或超预算 **${cs.failedSessions}** 个`,
      );
    } else {
      lines.push(
        `- Completed task executions: **${cs.succeededExecutions}** succeeded / **${cs.failedExecutions}** failed or timed out (**${passRate}%** pass rate)`,
      );
      lines.push(
        `- Completed digital employee sessions: **${cs.succeededSessions}** succeeded / **${cs.failedSessions}** failed or budget-exceeded`,
      );
    }
    lines.push("");
  }

  // 8. Degraded telemetry sections
  if (dossier.degradedSections.length > 0) {
    lines.push(
      isZh
        ? `> ⚠️ **降级数据源**：\`${dossier.degradedSections.join(", ")}\`（部分维度采集失败，请接班后人工复核）`
        : `> ⚠️ **Degraded Sections**: \`${dossier.degradedSections.join(", ")}\` (some telemetry queries failed; verify manually)`,
    );
    lines.push("");
  }

  return lines.join("\n").trimEnd() + "\n";
}

/**
 * 企业自动化运维「一键值班交接单（Shift Handover Dossier）」只读聚合服务。
 *
 * 设计约束：
 * - 零迁移、纯只读：复用 `@InjectDataSource()`，全部 SQL 参数化；
 * - 强韧 fail-open：所有数据源聚合经 `Promise.allSettled` 独立降级，任一表/查询异常
 *   仅记录 `degradedSections` 并脱敏告警，绝不让交接单生成 500；
 * - 机密擦除：所有自由文本（交班备注、错误摘要、审批提示、停机闸原因与降级日志）
 *   均过 `RuntimeSecretScrubber`；
 * - 完整性摘要：对结构化交接单规范化 JSON 计算 SHA-256 指纹并嵌入 Markdown。
 */
@Injectable()
export class ShiftHandoverService {
  private readonly logger = new Logger(ShiftHandoverService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  async generate(
    input?: GenerateShiftHandoverDto,
    actor?: RequestUser | string | null,
    now: Date = new Date(),
  ): Promise<ShiftHandoverDossierDto> {
    const windowHours = clampShiftHandoverWindowHours(input?.windowHours);
    const lang = normalizeShiftHandoverLang(input?.lang);
    const includeCompletedSummary = input?.includeCompletedSummary === true;
    const since = new Date(now.getTime() - windowHours * MS_PER_HOUR);
    const scrubber = new RuntimeSecretScrubber();
    const degradedSections: string[] = [];

    const generatedAt = now.toISOString();
    const generatedBy = resolveActorLabel(actor, scrubber);
    const outgoingNote = sanitizeShiftHandoverNote(
      input?.outgoingNote,
      scrubber,
    );

    const [
      killSwitchRes,
      activeSessionsRes,
      pendingApprovalsRes,
      unresolvedFailuresRes,
      recentTriggersRes,
      completedSummaryRes,
    ] = await Promise.allSettled([
      this.runSectionQuery(
        "kill_switch",
        () => this.queryKillSwitch(lang, scrubber),
        { active: false, summary: null },
        degradedSections,
        scrubber,
      ),
      this.runSectionQuery(
        "active_sessions",
        () => this.queryActiveSessions(now, scrubber),
        [],
        degradedSections,
        scrubber,
      ),
      this.runSectionQuery(
        "pending_approvals",
        () => this.queryPendingApprovals(now, scrubber),
        [],
        degradedSections,
        scrubber,
      ),
      this.runSectionQuery(
        "unresolved_failures",
        () => this.queryUnresolvedFailures(since, now, scrubber),
        [],
        degradedSections,
        scrubber,
      ),
      this.runSectionQuery(
        "recent_triggers",
        () => this.queryRecentTriggers(since, scrubber),
        [],
        degradedSections,
        scrubber,
      ),
      includeCompletedSummary
        ? this.runSectionQuery<ShiftHandoverCompletedSummaryDto | undefined>(
            "completed_summary",
            () => this.queryCompletedSummary(since),
            {
              succeededExecutions: 0,
              failedExecutions: 0,
              succeededSessions: 0,
              failedSessions: 0,
            },
            degradedSections,
            scrubber,
          )
        : Promise.resolve(undefined),
    ]);

    const killSwitch = this.unwrapSettled(
      killSwitchRes,
      "kill_switch",
      { active: false, summary: null },
      degradedSections,
      scrubber,
    );
    const activeSessions = this.unwrapSettled(
      activeSessionsRes,
      "active_sessions",
      [],
      degradedSections,
      scrubber,
    );
    const pendingApprovals = this.unwrapSettled(
      pendingApprovalsRes,
      "pending_approvals",
      [],
      degradedSections,
      scrubber,
    );
    const unresolvedFailures = this.unwrapSettled(
      unresolvedFailuresRes,
      "unresolved_failures",
      [],
      degradedSections,
      scrubber,
    );
    const recentTriggers = this.unwrapSettled(
      recentTriggersRes,
      "recent_triggers",
      [],
      degradedSections,
      scrubber,
    );
    const completedSummary = includeCompletedSummary
      ? this.unwrapSettled(
          completedSummaryRes,
          "completed_summary",
          {
            succeededExecutions: 0,
            failedExecutions: 0,
            succeededSessions: 0,
            failedSessions: 0,
          },
          degradedSections,
          scrubber,
        )
      : undefined;

    const checklist = buildShiftHandoverChecklist({
      windowHours,
      killSwitchActive: killSwitch.active,
      killSwitchSummary: killSwitch.summary,
      activeSessions,
      pendingApprovals,
      unresolvedFailures,
      recentTriggers,
      outgoingNote,
      degradedSections,
    });

    const integrityPayload: ShiftHandoverIntegrityPayload = {
      generatedAt,
      windowHours,
      generatedBy,
      killSwitchActive: killSwitch.active,
      killSwitchSummary: killSwitch.summary,
      activeSessions,
      pendingApprovals,
      unresolvedFailures,
      recentTriggers,
      checklist,
      outgoingNote,
      ...(completedSummary ? { completedSummary } : {}),
      degradedSections,
    };

    const integritySha256 =
      computeShiftHandoverIntegritySha256(integrityPayload);
    const markdown = renderShiftHandoverMarkdown(
      { ...integrityPayload, integritySha256 },
      lang,
    );

    return {
      ...integrityPayload,
      integritySha256,
      markdown,
    };
  }

  private async runSectionQuery<T>(
    section: string,
    fn: () => Promise<T>,
    fallback: T,
    degradedSections: string[],
    scrubber: RuntimeSecretScrubber,
  ): Promise<T> {
    try {
      return await fn();
    } catch (err: unknown) {
      this.recordSectionDegraded(section, err, degradedSections, scrubber);
      return fallback;
    }
  }

  private unwrapSettled<T>(
    result: PromiseSettledResult<T>,
    section: string,
    fallback: T,
    degradedSections: string[],
    scrubber: RuntimeSecretScrubber,
  ): T {
    if (result.status === "fulfilled") {
      return result.value;
    }
    this.recordSectionDegraded(
      section,
      result.reason,
      degradedSections,
      scrubber,
    );
    return fallback;
  }

  private recordSectionDegraded(
    section: string,
    err: unknown,
    degradedSections: string[],
    scrubber: RuntimeSecretScrubber,
  ): void {
    const safeMsg =
      sanitizeShiftHandoverInline(
        scrubber.scrubError(err, { maxLength: MAX_ERROR_PREVIEW_LENGTH }),
        MAX_ERROR_PREVIEW_LENGTH,
        scrubber,
      ) ?? "query_failed";
    this.logger.warn(
      `[shift-handover] section "${section}" degraded: ${safeMsg}`,
    );
    if (!degradedSections.includes(section)) {
      degradedSections.push(section);
    }
  }

  private async runQuery<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const rows = await this.dataSource.query(sql, params);
    return Array.isArray(rows) ? (rows as T[]) : [];
  }

  private async queryKillSwitch(
    lang: ShiftHandoverLang,
    scrubber: RuntimeSecretScrubber,
  ): Promise<KillSwitchQueryResult> {
    const rows = await this.runQuery<RawKillSwitchRow>(
      `SELECT
         k."scope" AS "scope",
         k."scopeId" AS "scopeId",
         k."reason" AS "reason",
         k."by" AS "by",
         k."updatedAt" AS "updatedAt"
       FROM "runtime_kill_switches" k
       WHERE k."paused" = true
       ORDER BY
         CASE WHEN k."scope" = 'global' THEN 0 ELSE 1 END ASC,
         k."updatedAt" DESC
       LIMIT $1`,
      [SHIFT_HANDOVER_MAX_ITEMS],
    );

    if (rows.length === 0) {
      return { active: false, summary: null };
    }

    const globalRow = rows.find((r) => r.scope === "global");
    const projectRows = rows.filter((r) => r.scope !== "global");
    const isZh = lang === "zh";

    let rawSummary: string;
    if (globalRow) {
      const by =
        sanitizeShiftHandoverInline(globalRow.by, 64, scrubber) ?? "unknown";
      const reason =
        sanitizeShiftHandoverInline(globalRow.reason, 160, scrubber) ??
        (isZh ? "未填写原因" : "no reason provided");
      if (projectRows.length > 0) {
        rawSummary = isZh
          ? `全局停机闸已拉闸（操作人：${by}，原因：${reason}），另有 ${projectRows.length} 个项目级停机闸生效`
          : `Global kill switch active (by ${by}; reason: ${reason}), plus ${projectRows.length} project kill switch(es) active`;
      } else {
        rawSummary = isZh
          ? `全局停机闸已拉闸（操作人：${by}，原因：${reason}）`
          : `Global kill switch active (by ${by}; reason: ${reason})`;
      }
    } else {
      const scopeLabels = projectRows
        .slice(0, 3)
        .map(
          (r) =>
            sanitizeShiftHandoverInline(r.scopeId, 64, scrubber) ?? "project",
        )
        .join(", ");
      const firstReason = sanitizeShiftHandoverInline(
        projectRows[0]?.reason,
        140,
        scrubber,
      );
      if (isZh) {
        rawSummary = `${projectRows.length} 个项目级停机闸生效（${scopeLabels}${projectRows.length > 3 ? " 等" : ""}${firstReason ? `；原因：${firstReason}` : ""}）`;
      } else {
        rawSummary = `${projectRows.length} project kill switch(es) active (${scopeLabels}${projectRows.length > 3 ? ", ..." : ""}${firstReason ? `; reason: ${firstReason}` : ""})`;
      }
    }

    const summary =
      sanitizeShiftHandoverInline(
        rawSummary,
        MAX_KILL_SWITCH_SUMMARY_LENGTH,
        scrubber,
      ) ?? null;

    return { active: true, summary };
  }

  private async queryActiveSessions(
    now: Date,
    scrubber: RuntimeSecretScrubber,
  ): Promise<ShiftHandoverActiveSessionDto[]> {
    const rows = await this.runQuery<RawActiveSessionRow>(
      `SELECT
         s."id" AS "sessionId",
         s."title" AS "title",
         s."kind" AS "kind",
         s."status" AS "status",
         s."updatedAt" AS "updatedAt",
         COALESCE(
           emp."employeeName",
           NULLIF(TRIM(s."contextJson"->>'employeeName'), '')
         ) AS "employeeName"
       FROM "agent_sessions" s
       LEFT JOIN LATERAL (
         SELECT e."name" AS "employeeName"
         FROM "agent_thread" t
         INNER JOIN "employee" e ON e."id" = t."employee_id"
         WHERE t."session_id" = s."id"
         ORDER BY t."updated_at" DESC
         LIMIT 1
       ) emp ON TRUE
       WHERE s."status" IN ('pending', 'running', 'waiting_input')
       ORDER BY
         CASE s."status"
           WHEN 'waiting_input' THEN 0
           WHEN 'running' THEN 1
           ELSE 2
         END ASC,
         s."updatedAt" DESC,
         s."id" DESC
       LIMIT $1`,
      [SHIFT_HANDOVER_MAX_ITEMS],
    );

    return rows
      .filter((row) => Boolean(row?.sessionId))
      .slice(0, SHIFT_HANDOVER_MAX_ITEMS)
      .map((row) => {
        const sessionId = String(row.sessionId);
        const fallbackTitle = row.kind
          ? `[${String(row.kind)}] ${sessionId.slice(0, 8)}`
          : sessionId.slice(0, 8);
        const title =
          sanitizeShiftHandoverInline(row.title, MAX_LABEL_LENGTH, scrubber) ??
          fallbackTitle;
        const employeeName = sanitizeShiftHandoverInline(
          row.employeeName,
          MAX_LABEL_LENGTH,
          scrubber,
        );
        const updatedAt = (toDate(row.updatedAt) ?? now).toISOString();

        const item: ShiftHandoverActiveSessionDto = {
          sessionId,
          title,
          status:
            typeof row.status === "string" && row.status.trim().length > 0
              ? row.status.trim()
              : "running",
          updatedAt,
        };
        if (employeeName !== undefined) {
          item.employeeName = employeeName;
        }
        return item;
      });
  }

  private async queryPendingApprovals(
    now: Date,
    scrubber: RuntimeSecretScrubber,
  ): Promise<ShiftHandoverPendingApprovalDto[]> {
    const rows = await this.runQuery<RawPendingApprovalRow>(
      `SELECT
         COALESCE(NULLIF(TRIM(a."approvalKey"), ''), a."id"::text) AS "approvalId",
         a."toolName" AS "toolName",
         a."sessionId" AS "sessionId",
         a."reason" AS "reason",
         a."requiredApprovers" AS "requiredApprovers",
         a."cosignStatus" AS "cosignStatus",
         a."createdAt" AS "createdAt"
       FROM "agent_approvals" a
       WHERE a."status" = 'pending'
         AND (a."expiresAt" IS NULL OR a."expiresAt" > $1)
       ORDER BY a."createdAt" ASC, a."id" ASC
       LIMIT $2`,
      [now, SHIFT_HANDOVER_MAX_ITEMS],
    );

    return rows
      .filter((row) => Boolean(row?.approvalId) && Boolean(row?.sessionId))
      .slice(0, SHIFT_HANDOVER_MAX_ITEMS)
      .map((row) => {
        const createdAt = toDate(row.createdAt);
        const waitingMinutes = createdAt
          ? Math.max(
              0,
              Math.floor((now.getTime() - createdAt.getTime()) / MS_PER_MINUTE),
            )
          : 0;
        const requiredApprovers = toNonNegInt(row.requiredApprovers);
        const reasonText = sanitizeShiftHandoverInline(
          row.reason,
          MAX_RISK_HINT_LENGTH,
          scrubber,
        );
        const cosignPrefix =
          requiredApprovers >= 2 ? `[cosign:${requiredApprovers}] ` : "";
        const riskHint =
          reasonText || cosignPrefix
            ? sanitizeShiftHandoverInline(
                `${cosignPrefix}${reasonText ?? "multi-approver required"}`,
                MAX_RISK_HINT_LENGTH,
                scrubber,
              )
            : undefined;

        const item: ShiftHandoverPendingApprovalDto = {
          approvalId: String(row.approvalId),
          toolName:
            sanitizeShiftHandoverInline(row.toolName, 120, scrubber) ??
            "unknown",
          sessionId: String(row.sessionId),
          waitingMinutes,
        };
        if (riskHint !== undefined) {
          item.riskHint = riskHint;
        }
        return item;
      });
  }

  private async queryUnresolvedFailures(
    since: Date,
    now: Date,
    scrubber: RuntimeSecretScrubber,
  ): Promise<ShiftHandoverUnresolvedFailureDto[]> {
    const rows = await this.runQuery<RawUnresolvedFailureRow>(
      `WITH latest_per_task AS (
         SELECT
           e."taskId" AS "taskId",
           e."taskName" AS "taskName",
           e."id" AS "executionId",
           e."status" AS "status",
           e."exitCode" AS "exitCode",
           COALESCE(e."endTime", e."createdAt") AS "failedAt",
           COALESCE(NULLIF(TRIM(e."errorMessage"), ''), e."failureReason") AS "errorText",
           ROW_NUMBER() OVER (
             PARTITION BY e."taskId"
             ORDER BY COALESCE(e."endTime", e."createdAt") DESC, e."createdAt" DESC, e."id" DESC
           ) AS "rn"
         FROM "task_executions" e
         WHERE e."createdAt" >= $1
           AND e."synthetic" = false
           AND e."status" IN ('success', 'failed', 'timeout')
       )
       SELECT
         l."taskId",
         l."taskName",
         l."executionId",
         l."exitCode",
         l."failedAt",
         l."errorText"
       FROM latest_per_task l
       WHERE l."rn" = 1
         AND l."status" IN ('failed', 'timeout')
       ORDER BY l."failedAt" DESC, l."executionId" DESC
       LIMIT $2`,
      [since, SHIFT_HANDOVER_MAX_ITEMS],
    );

    return rows
      .filter((row) => Boolean(row?.taskId) && Boolean(row?.executionId))
      .slice(0, SHIFT_HANDOVER_MAX_ITEMS)
      .map((row) => {
        const taskId = String(row.taskId);
        const exitCode = toOptionalInt(row.exitCode);
        const errorPreview = sanitizeShiftHandoverInline(
          row.errorText,
          MAX_ERROR_PREVIEW_LENGTH,
          scrubber,
        );
        const item: ShiftHandoverUnresolvedFailureDto = {
          taskId,
          taskName:
            sanitizeShiftHandoverInline(
              row.taskName,
              MAX_LABEL_LENGTH,
              scrubber,
            ) ?? taskId,
          executionId: String(row.executionId),
          failedAt: (toDate(row.failedAt) ?? now).toISOString(),
        };
        if (exitCode !== undefined) {
          item.exitCode = exitCode;
        }
        if (errorPreview !== undefined) {
          item.errorPreview = errorPreview;
        }
        return item;
      });
  }

  private async queryRecentTriggers(
    since: Date,
    scrubber: RuntimeSecretScrubber,
  ): Promise<ShiftHandoverRecentTriggerDto[]> {
    const rows = await this.runQuery<RawRecentTriggerRow>(
      `SELECT
         t."id" AS "triggerId",
         t."name" AS "name",
         COUNT(d."id")::int AS "recentCount",
         COUNT(d."id") FILTER (WHERE d."status" = 'failed')::int AS "failedCount"
       FROM "agent_inbound_trigger_deliveries" d
       INNER JOIN "agent_inbound_triggers" t ON t."id" = d."trigger_id"
       WHERE d."received_at" >= $1
       GROUP BY t."id", t."name"
       ORDER BY
         COUNT(d."id") FILTER (WHERE d."status" = 'failed') DESC,
         COUNT(d."id") DESC,
         t."id" ASC
       LIMIT $2`,
      [since, SHIFT_HANDOVER_MAX_ITEMS],
    );

    return rows
      .filter((row) => Boolean(row?.triggerId))
      .slice(0, SHIFT_HANDOVER_MAX_ITEMS)
      .map((row) => {
        const triggerId = String(row.triggerId);
        return {
          triggerId,
          name:
            sanitizeShiftHandoverInline(row.name, MAX_LABEL_LENGTH, scrubber) ??
            triggerId,
          recentCount: toNonNegInt(row.recentCount),
          failedCount: toNonNegInt(row.failedCount),
        };
      });
  }

  private async queryCompletedSummary(
    since: Date,
  ): Promise<ShiftHandoverCompletedSummaryDto> {
    const rows = await this.runQuery<RawCompletedSummaryRow>(
      `SELECT
         (
           SELECT COUNT(*)::int
           FROM "task_executions" e
           WHERE e."createdAt" >= $1
             AND e."synthetic" = false
             AND e."status" = 'success'
         ) AS "succeededExecutions",
         (
           SELECT COUNT(*)::int
           FROM "task_executions" e
           WHERE e."createdAt" >= $1
             AND e."synthetic" = false
             AND e."status" IN ('failed', 'timeout')
         ) AS "failedExecutions",
         (
           SELECT COUNT(*)::int
           FROM "agent_sessions" s
           WHERE s."status" = 'succeeded'
             AND COALESCE(s."finishedAt", s."updatedAt", s."createdAt") >= $1
         ) AS "succeededSessions",
         (
           SELECT COUNT(*)::int
           FROM "agent_sessions" s
           WHERE s."status" IN ('failed', 'budget_exceeded')
             AND COALESCE(s."finishedAt", s."updatedAt", s."createdAt") >= $1
         ) AS "failedSessions"`,
      [since],
    );
    const row = rows[0];
    return {
      succeededExecutions: toNonNegInt(row?.succeededExecutions),
      failedExecutions: toNonNegInt(row?.failedExecutions),
      succeededSessions: toNonNegInt(row?.succeededSessions),
      failedSessions: toNonNegInt(row?.failedSessions),
    };
  }
}
