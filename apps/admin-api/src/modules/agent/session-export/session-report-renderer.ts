import {
  REPORT_STEP_CONTENT_MAX_CHARS,
  REPORT_TOOL_ARGS_MAX_CHARS,
  REPORT_TOOL_OUTPUT_MAX_CHARS,
  SESSION_REPORT_CONTENT_TYPES,
  type PreparedApprovalView,
  type PreparedDeliverableView,
  type PreparedSessionReport,
  type PreparedStepView,
  type PreparedToolCallView,
  type SessionReportBundle,
  type SessionReportExportPayload,
  type SessionReportFormat,
} from "./session-export.types";
import { SESSION_REPORT_HTML_CSS } from "./session-report-html-styles";
import {
  APPROVAL_STATUS_LABELS,
  buildReportFilename,
  escapeHtml,
  escapeMarkdownCell,
  formatCostOverview,
  formatDurationMs,
  formatEmployeeLabel,
  formatMicroUsd,
  formatNumber,
  labelOf,
  prepareSessionReport,
  SESSION_KIND_LABELS,
  SESSION_STATUS_LABELS,
  TOOL_STATUS_LABELS,
  wrapCodeFence,
} from "./session-report-sanitize.util";

const ERROR_TOOL_STATUSES = new Set([
  "error",
  "timeout",
  "denied",
  "circuit_open",
]);

function isErrorToolStatus(status: string): boolean {
  return ERROR_TOOL_STATUSES.has(status);
}

function stepRoleLabel(role: string): string {
  switch (role) {
    case "user":
      return "用户输入";
    case "assistant":
      return "助手回复";
    case "tool":
      return "工具回执";
    case "system":
      return "系统指令";
    default:
      return role;
  }
}

function toolStatusMarkdownIcon(status: string): string {
  switch (status) {
    case "ok":
      return "[OK]";
    case "error":
      return "[ERROR]";
    case "timeout":
      return "[TIMEOUT]";
    case "denied":
      return "[DENIED]";
    case "circuit_open":
      return "[CIRCUIT_OPEN]";
    case "awaiting_approval":
      return "[AWAITING_APPROVAL]";
    case "in_flight":
      return "[IN_FLIGHT]";
    default:
      return `[${status.toUpperCase()}]`;
  }
}

function badgeClassForSessionStatus(status: string): string {
  switch (status) {
    case "succeeded":
      return "badge-ok";
    case "running":
    case "pending":
      return "badge-info";
    case "waiting_input":
    case "budget_exceeded":
      return "badge-warn";
    case "failed":
      return "badge-err";
    default:
      return "badge-neutral";
  }
}

function badgeClassForToolStatus(status: string): string {
  switch (status) {
    case "ok":
      return "badge-ok";
    case "awaiting_approval":
    case "in_flight":
      return "badge-warn";
    case "error":
    case "timeout":
    case "denied":
    case "circuit_open":
      return "badge-err";
    default:
      return "badge-neutral";
  }
}

function badgeClassForApprovalStatus(status: string): string {
  switch (status) {
    case "granted":
    case "consumed":
      return "badge-ok";
    case "pending":
      return "badge-warn";
    case "denied":
      return "badge-err";
    default:
      return "badge-neutral";
  }
}

function formatDeliverableDiffMarkdown(d: PreparedDeliverableView): string {
  if (d.source === "declared") return "声明产出";
  if (d.binary) return "二进制变更";
  return `+${d.added} / -${d.deleted}`;
}

function renderToolCallMarkdown(tc: PreparedToolCallView): string {
  const statusLabel = labelOf(TOOL_STATUS_LABELS, tc.status);
  const tierPart = tc.tier ? ` · tier: ${tc.tier}` : "";
  const durPart = formatDurationMs(tc.durationMs);
  const truncFlag = tc.outputTruncated ? " · 输出已截断" : "";
  const openAttr = isErrorToolStatus(tc.status) ? " open" : "";

  const lines: string[] = [];
  lines.push(
    `<details${openAttr}>`,
    `<summary><strong>工具调用：</strong><code>${escapeHtml(tc.toolName)}</code> — ${escapeHtml(toolStatusMarkdownIcon(tc.status))} ${escapeHtml(statusLabel)}（耗时 ${escapeHtml(durPart)}${escapeHtml(tierPart)}${escapeHtml(truncFlag)}）</summary>`,
    "",
  );

  const metaBits: string[] = [`状态：\`${tc.status}\``, `耗时：${durPart}`];
  if (tc.createdAt !== "—") metaBits.push(`时间：${tc.createdAt}`);
  if (tc.approvalId) metaBits.push(`审批键：\`${tc.approvalId}\``);
  lines.push(`- ${metaBits.join(" | ")}`);

  if (tc.errorMessage) {
    lines.push(
      "",
      `> **执行错误**：${tc.errorMessage.replace(/\r?\n/g, "\n> ")}`,
    );
  }

  if (tc.argsText) {
    lines.push(
      "",
      "**调用参数（已脱敏）**：",
      "",
      wrapCodeFence(tc.argsText, "json"),
    );
    if (tc.argsTruncated) {
      lines.push(
        `> *参数已安全截断（省略 ${formatNumber(tc.argsOmittedChars)} 字符，上限 ${formatNumber(REPORT_TOOL_ARGS_MAX_CHARS)} 字符）。*`,
      );
    }
  }

  if (tc.outputText) {
    lines.push(
      "",
      "**工具输出（已脱敏）**：",
      "",
      wrapCodeFence(tc.outputText, "text"),
    );
    if (tc.outputOmittedChars > 0) {
      lines.push(
        `> *输出超长已安全截断（省略 ${formatNumber(tc.outputOmittedChars)} 字符，单条上限 ${formatNumber(REPORT_TOOL_OUTPUT_MAX_CHARS)} 字符）。*`,
      );
    } else if (tc.outputTruncatedInStorage) {
      lines.push("> *该工具输出在落库阶段已被截断，当前展示为脱敏摘要副本。*");
    }
  } else if (!tc.errorMessage) {
    lines.push("", "_（无结构化输出内容）_");
  }

  lines.push("", "</details>");
  return lines.join("\n");
}

function renderStepMarkdown(step: PreparedStepView): string {
  const lines: string[] = [];
  const metaParts: string[] = [`时间：${step.createdAt}`];
  if (step.model || step.provider) {
    metaParts.push(
      `模型：${[step.provider, step.model].filter(Boolean).join("/")}`,
    );
  }
  if (step.tokensIn > 0 || step.tokensOut > 0) {
    metaParts.push(
      `Tokens：${formatNumber(step.tokensIn)} in / ${formatNumber(step.tokensOut)} out`,
    );
  }
  if (step.latencyMs > 0) {
    metaParts.push(`延迟：${formatDurationMs(step.latencyMs)}`);
  }
  if (step.costMicroUsd !== null) {
    metaParts.push(`成本：${formatMicroUsd(step.costMicroUsd)}`);
  }
  if (step.toolCallId) {
    metaParts.push(`ToolCall ID：\`${step.toolCallId}\``);
  }

  lines.push(`### #${step.seq} · ${stepRoleLabel(step.role)}`);
  lines.push(`_${metaParts.join(" · ")}_`, "");

  if (step.summary) {
    lines.push(
      `> **上下文折叠小结**：${step.summary.replace(/\r?\n/g, "\n> ")}`,
      "",
    );
  }

  if (step.reasoning) {
    lines.push(
      "<details>",
      "<summary>模型推理过程（已脱敏）</summary>",
      "",
      wrapCodeFence(step.reasoning, "text"),
      ...(step.reasoningTruncated
        ? [
            `> *推理过程已安全截断（省略 ${formatNumber(step.reasoningOmittedChars)} 字符）。*`,
          ]
        : []),
      "",
      "</details>",
      "",
    );
  }

  if (step.content) {
    if (step.role === "system" || step.role === "tool") {
      const foldTitle =
        step.role === "system" ? "展开系统指令正文" : "展开工具回执正文";
      lines.push(
        "<details>",
        `<summary>${foldTitle}（${formatNumber(step.content.length)} 字符）</summary>`,
        "",
        wrapCodeFence(step.content, "text"),
        "",
        "</details>",
      );
    } else {
      lines.push(step.content);
    }
    if (step.contentTruncated) {
      lines.push(
        "",
        `> *该步骤正文超长，已安全截断（省略 ${formatNumber(step.contentOmittedChars)} 字符，单步上限 ${formatNumber(REPORT_STEP_CONTENT_MAX_CHARS)} 字符）。*`,
      );
    }
  } else if (step.toolCalls.length === 0) {
    lines.push("_（无正文内容）_");
  }

  for (const tc of step.toolCalls) {
    lines.push("", renderToolCallMarkdown(tc));
  }

  return lines.join("\n");
}

function renderPreparedMarkdown(report: PreparedSessionReport): string {
  const s = report.session;
  const lines: string[] = [];

  lines.push(`# Agent 会话执行报告：${s.title}`, "");
  lines.push(
    `> 导出时间：${report.exportedAt} | 会话 ID：\`${s.id}\` | 状态：**${labelOf(SESSION_STATUS_LABELS, s.status)}**`,
    "",
  );

  // 1. 元信息表
  lines.push("## 1. 会话元信息", "");
  lines.push("| 字段 | 内容 |");
  lines.push("| --- | --- |");
  const metaRows: Array<[string, string]> = [
    ["会话 ID", `\`${s.id}\``],
    ["标题", s.title],
    ["会话类型", labelOf(SESSION_KIND_LABELS, s.kind)],
    [
      "当前状态",
      s.waitingFor
        ? `${labelOf(SESSION_STATUS_LABELS, s.status)}（${s.waitingFor}）`
        : labelOf(SESSION_STATUS_LABELS, s.status),
    ],
    ["归属员工 / 版本", formatEmployeeLabel(report.employee)],
    ["发起人 / 触发源", `${s.createdBy ?? "—"} / ${s.triggerSource}`],
    ...(s.parentSessionId
      ? ([["父会话 ID", `\`${s.parentSessionId}\``]] as Array<[string, string]>)
      : []),
    ["创建时间", s.createdAt],
    ["更新时间", s.updatedAt],
    ...(s.startedAt || s.finishedAt
      ? ([
          [
            "执行起止 / 耗时",
            `${s.startedAt ?? "—"} → ${s.finishedAt ?? "—"}（${formatDurationMs(s.durationMs)}）`,
          ],
        ] as Array<[string, string]>)
      : []),
    [
      "总步数",
      `${formatNumber(report.stats.totalSteps)}（会话记录：${formatNumber(s.totalStepsReported)}）`,
    ],
    [
      "总工具调用",
      `${formatNumber(report.stats.totalToolCalls)}（失败/拦截：${formatNumber(report.stats.failedToolCalls)}）`,
    ],
    [
      "审批记录数",
      `${formatNumber(report.stats.totalApprovals)}（待处理：${formatNumber(report.stats.pendingApprovals)}）`,
    ],
    ["成本与令牌概览", formatCostOverview(report.cost)],
  ];
  for (const [k, v] of metaRows) {
    lines.push(`| ${escapeMarkdownCell(k)} | ${escapeMarkdownCell(v)} |`);
  }

  // 2. 执行摘要与交付物清单
  lines.push("", "## 2. 执行摘要与交付物清单", "");
  if (s.errorMessage) {
    lines.push(
      `> **异常 / 中止原因**：${s.errorMessage.replace(/\r?\n/g, "\n> ")}`,
      "",
    );
  }
  if (s.summary) {
    lines.push("### 执行摘要", "", s.summary, "");
  } else if (!s.resultSummaryText && !s.errorMessage) {
    lines.push("_本会话暂无摘要结论。_", "");
  }

  if (s.resultSummaryText && s.resultSummaryText !== s.summary) {
    lines.push("### 终态输出结论", "");
    lines.push(wrapCodeFence(s.resultSummaryText, "text"), "");
    if (s.resultTruncated) {
      lines.push("> *终态输出超长，已安全截断。*", "");
    }
  }

  lines.push("### 交付物清单", "");
  if (report.deliverables.length > 0) {
    lines.push("| 轮次 | 文件路径 | 来源 | 变更统计 | 摘要说明 | 记录时间 |");
    lines.push("| --- | --- | --- | --- | --- | --- |");
    for (const item of report.deliverables) {
      const sourceLabel =
        item.source === "declared" ? "声明交付" : "工作区变更";
      lines.push(
        `| #${item.turnSeq} | \`${escapeMarkdownCell(item.path)}\` | ${sourceLabel} | ${escapeMarkdownCell(formatDeliverableDiffMarkdown(item))} | ${escapeMarkdownCell(item.display ?? "—")} | ${escapeMarkdownCell(item.createdAt ?? "—")} |`,
      );
    }
    if (report.deliverablesTruncated) {
      lines.push(
        "",
        "> *提示：交付物清单已按导出上限截断，较早轮次或超出上限的条目未完整展开。*",
      );
    }
  } else if (report.deliverablesUnavailable) {
    lines.push(
      "_当前进程未挂载交付物服务或读取暂不可用，本次报告未包含交付物清单。_",
    );
  } else {
    lines.push("_本会话无交付物记录。_");
  }

  // 3. 完整对话与步骤时间线
  lines.push("", "## 3. 对话与步骤时间线", "");
  if (report.steps.length === 0) {
    lines.push("_本会话暂无执行步骤记录。_");
  } else {
    for (const step of report.steps) {
      lines.push(renderStepMarkdown(step), "", "---", "");
    }
  }

  if (report.orphanToolCalls.length > 0) {
    lines.push("### 未关联到具体步骤的工具调用", "");
    for (const tc of report.orphanToolCalls) {
      lines.push(renderToolCallMarkdown(tc), "");
    }
  }

  // 4. 审批与人工裁决记录表
  lines.push("## 4. 审批与人工裁决记录", "");
  if (report.approvals.length === 0) {
    lines.push("_本会话未触发人工审批。_");
  } else {
    lines.push(
      "| 工具名 | 授权范围 | 状态 | 审批人 | 申请理由与备注 | 申请时间 | 裁决时间 |",
    );
    lines.push("| --- | --- | --- | --- | --- | --- | --- |");
    for (const a of report.approvals) {
      const remark = a.note ? `${a.reason}（${a.note}）` : a.reason;
      const scopeLabel = a.scope === "session" ? "会话级" : "单次";
      lines.push(
        `| \`${escapeMarkdownCell(a.toolName)}\` | ${scopeLabel} | ${escapeMarkdownCell(labelOf(APPROVAL_STATUS_LABELS, a.status))} | ${escapeMarkdownCell(a.decidedBy ?? "—")} | ${escapeMarkdownCell(remark)} | ${escapeMarkdownCell(a.createdAt)} | ${escapeMarkdownCell(a.decidedAt ?? "—")} |`,
      );
    }
  }

  // 5. 安全截断与脱敏声明
  lines.push("", "## 5. 安全脱敏与截断声明", "");
  lines.push(
    "- **凭据与内部字段脱敏**：本报告已复用平台统一脱敏规则，对正文、工具参数、工具输出、错误信息及审批备注中的令牌（Bearer/JWT/API Key）、口令、连接串密码、PEM 私钥与高熵密钥执行打码处理，且已完全剥离服务端内部去重键（`reviewKey`）与审批策略指纹。",
  );
  const truncationNotes: string[] = [];
  if (report.stats.truncatedToolOutputs > 0) {
    truncationNotes.push(
      `${formatNumber(report.stats.truncatedToolOutputs)} 条工具调用参数/输出已截断（单条输出上限 ${formatNumber(REPORT_TOOL_OUTPUT_MAX_CHARS)} 字符，或落库时已截断）`,
    );
  }
  if (report.stats.truncatedSteps > 0) {
    truncationNotes.push(
      `${formatNumber(report.stats.truncatedSteps)} 条步骤正文超过 ${formatNumber(REPORT_STEP_CONTENT_MAX_CHARS)} 字符已安全截断`,
    );
  }
  if (report.deliverablesTruncated) {
    truncationNotes.push("交付物清单已按轮次/条目上限截断");
  }
  if (truncationNotes.length > 0) {
    lines.push(
      `- **安全截断提示**：${truncationNotes.join("；")}。截断一律在凭据脱敏之后执行。`,
    );
  } else {
    lines.push(
      `- **安全截断状态**：本次导出未触发报告侧长度截断（单条工具输出上限 ${formatNumber(REPORT_TOOL_OUTPUT_MAX_CHARS)} 字符，单步正文上限 ${formatNumber(REPORT_STEP_CONTENT_MAX_CHARS)} 字符）。`,
    );
  }
  lines.push("");

  return lines.join("\n");
}

function renderToolCallHtml(tc: PreparedToolCallView): string {
  const isErr = isErrorToolStatus(tc.status);
  const openAttr = isErr ? " open" : "";
  const foldClass = isErr ? "fold fold-error" : "fold";
  const statusCls = badgeClassForToolStatus(tc.status);
  const statusLabel = labelOf(TOOL_STATUS_LABELS, tc.status);

  const parts: string[] = [];
  parts.push(
    `<details class="${foldClass}"${openAttr}>`,
    `<summary>`,
    `<span class="mono">${escapeHtml(tc.toolName)}</span>`,
    `<span class="badge ${statusCls}">${escapeHtml(statusLabel)}</span>`,
    `<span class="mono" style="color:var(--text-muted)">${escapeHtml(formatDurationMs(tc.durationMs))}</span>`,
    ...(tc.tier
      ? [`<span class="badge badge-neutral">${escapeHtml(tc.tier)}</span>`]
      : []),
    ...(tc.outputTruncated
      ? [`<span class="badge badge-warn">已截断</span>`]
      : []),
    `</summary>`,
    `<div class="fold-body">`,
  );

  const metaBits: string[] = [`时间：${tc.createdAt}`];
  if (tc.approvalId) metaBits.push(`审批键：${tc.approvalId}`);
  if (tc.stateChangedAt) metaBits.push(`状态变更：${tc.stateChangedAt}`);
  parts.push(
    `<div class="step-meta" style="margin-bottom:8px">${escapeHtml(metaBits.join(" · "))}</div>`,
  );

  if (tc.errorMessage) {
    parts.push(
      `<div class="callout callout-error"><div class="callout-title">执行错误</div><div class="mono" style="white-space:pre-wrap">${escapeHtml(tc.errorMessage)}</div></div>`,
    );
  }

  if (tc.argsText) {
    parts.push(`<div class="fold-label">调用参数（已脱敏）</div>`);
    parts.push(`<pre class="code-block">${escapeHtml(tc.argsText)}</pre>`);
    if (tc.argsTruncated) {
      parts.push(
        `<div class="callout callout-warn">参数已安全截断（省略 ${escapeHtml(formatNumber(tc.argsOmittedChars))} 字符，上限 ${escapeHtml(formatNumber(REPORT_TOOL_ARGS_MAX_CHARS))} 字符）。</div>`,
      );
    }
  }

  if (tc.outputText) {
    parts.push(`<div class="fold-label">工具输出（已脱敏）</div>`);
    parts.push(`<pre class="code-block">${escapeHtml(tc.outputText)}</pre>`);
    if (tc.outputOmittedChars > 0) {
      parts.push(
        `<div class="callout callout-warn">输出超长已安全截断（省略 ${escapeHtml(formatNumber(tc.outputOmittedChars))} 字符，单条上限 ${escapeHtml(formatNumber(REPORT_TOOL_OUTPUT_MAX_CHARS))} 字符）。</div>`,
      );
    } else if (tc.outputTruncatedInStorage) {
      parts.push(
        `<div class="callout callout-info">该工具输出在落库阶段已被截断，当前展示为脱敏摘要副本。</div>`,
      );
    }
  } else if (!tc.errorMessage) {
    parts.push(`<div class="empty-state">无结构化输出内容</div>`);
  }

  parts.push(`</div></details>`);
  return parts.join("");
}

function renderStepHtml(step: PreparedStepView): string {
  const roleCls =
    step.role === "user"
      ? "step-user"
      : step.role === "assistant"
        ? "step-assistant"
        : step.role === "tool"
          ? "step-tool"
          : "step-system";
  const roleBadgeCls =
    step.role === "user"
      ? "badge-info"
      : step.role === "assistant"
        ? "badge-ok"
        : "badge-neutral";

  const metaItems: string[] = [step.createdAt];
  if (step.model || step.provider) {
    metaItems.push([step.provider, step.model].filter(Boolean).join("/"));
  }
  if (step.tokensIn > 0 || step.tokensOut > 0) {
    metaItems.push(
      `${formatNumber(step.tokensIn)} in / ${formatNumber(step.tokensOut)} out`,
    );
  }
  if (step.latencyMs > 0) {
    metaItems.push(formatDurationMs(step.latencyMs));
  }
  if (step.costMicroUsd !== null) {
    metaItems.push(formatMicroUsd(step.costMicroUsd));
  }

  const bodyParts: string[] = [];

  if (step.summary) {
    bodyParts.push(
      `<div class="callout callout-info"><div class="callout-title">上下文折叠小结</div><div style="white-space:pre-wrap">${escapeHtml(step.summary)}</div></div>`,
    );
  }

  if (step.reasoning) {
    bodyParts.push(
      `<details class="fold"><summary>模型推理过程（已脱敏）</summary><div class="fold-body"><pre class="code-block">${escapeHtml(step.reasoning)}</pre>${
        step.reasoningTruncated
          ? `<div class="callout callout-warn">推理过程已安全截断（省略 ${escapeHtml(formatNumber(step.reasoningOmittedChars))} 字符）。</div>`
          : ""
      }</div></details>`,
    );
  }

  if (step.content) {
    if (step.role === "system" || step.role === "tool") {
      const label =
        step.role === "system" ? "展开系统指令正文" : "展开工具回执正文";
      bodyParts.push(
        `<details class="fold"><summary>${escapeHtml(label)}（${escapeHtml(formatNumber(step.content.length))} 字符）</summary><div class="fold-body"><pre class="code-block">${escapeHtml(step.content)}</pre></div></details>`,
      );
    } else {
      bodyParts.push(
        `<div class="message-text">${escapeHtml(step.content)}</div>`,
      );
    }
    if (step.contentTruncated) {
      bodyParts.push(
        `<div class="callout callout-warn">该步骤正文超长，已安全截断（省略 ${escapeHtml(formatNumber(step.contentOmittedChars))} 字符，单步上限 ${escapeHtml(formatNumber(REPORT_STEP_CONTENT_MAX_CHARS))} 字符）。</div>`,
      );
    }
  } else if (step.toolCalls.length === 0) {
    bodyParts.push(`<div class="empty-state">无正文内容</div>`);
  }

  for (const tc of step.toolCalls) {
    bodyParts.push(renderToolCallHtml(tc));
  }

  return [
    `<article class="step-card ${roleCls}">`,
    `<header class="step-header">`,
    `<div class="step-role-group">`,
    `<span class="mono">#${step.seq}</span>`,
    `<span class="badge ${roleBadgeCls}">${escapeHtml(stepRoleLabel(step.role))}</span>`,
    ...(step.toolCallId
      ? [
          `<span class="mono" style="color:var(--text-muted)">${escapeHtml(step.toolCallId)}</span>`,
        ]
      : []),
    `</div>`,
    `<div class="step-meta">${metaItems.map((m) => `<span>${escapeHtml(m)}</span>`).join("")}</div>`,
    `</header>`,
    `<div class="step-body">${bodyParts.join("")}</div>`,
    `</article>`,
  ].join("");
}

function renderApprovalRowHtml(a: PreparedApprovalView): string {
  const statusCls = badgeClassForApprovalStatus(a.status);
  const scopeLabel = a.scope === "session" ? "会话级" : "单次";
  const remark = a.note ? `${a.reason}（${a.note}）` : a.reason;
  return [
    `<tr>`,
    `<td class="mono">${escapeHtml(a.toolName)}</td>`,
    `<td>${escapeHtml(scopeLabel)}</td>`,
    `<td><span class="badge ${statusCls}">${escapeHtml(labelOf(APPROVAL_STATUS_LABELS, a.status))}</span></td>`,
    `<td>${escapeHtml(a.decidedBy ?? "—")}</td>`,
    `<td>${escapeHtml(remark)}</td>`,
    `<td class="mono">${escapeHtml(a.createdAt)}</td>`,
    `<td class="mono">${escapeHtml(a.decidedAt ?? "—")}</td>`,
    `</tr>`,
  ].join("");
}

function renderDeliverableRowHtml(d: PreparedDeliverableView): string {
  const sourceBadge =
    d.source === "declared"
      ? `<span class="badge badge-info">声明交付</span>`
      : `<span class="badge badge-neutral">工作区变更</span>`;
  let diffCell: string;
  if (d.source === "declared") {
    diffCell = `<span style="color:var(--text-muted)">—</span>`;
  } else if (d.binary) {
    diffCell = `<span class="badge badge-neutral">二进制</span>`;
  } else {
    diffCell = `<span class="diff-add">+${d.added}</span> / <span class="diff-del">-${d.deleted}</span>`;
  }

  return [
    `<tr>`,
    `<td class="mono">#${d.turnSeq}</td>`,
    `<td class="mono">${escapeHtml(d.path)}</td>`,
    `<td>${sourceBadge}</td>`,
    `<td class="mono">${diffCell}</td>`,
    `<td>${escapeHtml(d.display ?? "—")}</td>`,
    `<td class="mono">${escapeHtml(d.createdAt ?? "—")}</td>`,
    `</tr>`,
  ].join("");
}

function renderPreparedHtml(report: PreparedSessionReport): string {
  const s = report.session;
  const statusCls = badgeClassForSessionStatus(s.status);
  const statusLabel = labelOf(SESSION_STATUS_LABELS, s.status);

  const metaRows: Array<[string, string]> = [
    ["会话 ID", s.id],
    ["会话类型", labelOf(SESSION_KIND_LABELS, s.kind)],
    [
      "当前状态",
      s.waitingFor ? `${statusLabel}（${s.waitingFor}）` : statusLabel,
    ],
    ["归属员工 / 版本", formatEmployeeLabel(report.employee)],
    ["发起人 / 触发源", `${s.createdBy ?? "—"} / ${s.triggerSource}`],
    ...(s.parentSessionId
      ? ([["父会话 ID", s.parentSessionId]] as Array<[string, string]>)
      : []),
    ["创建时间", s.createdAt],
    ["更新时间", s.updatedAt],
    ...(s.startedAt || s.finishedAt
      ? ([
          [
            "执行起止 / 耗时",
            `${s.startedAt ?? "—"} → ${s.finishedAt ?? "—"}（${formatDurationMs(s.durationMs)}）`,
          ],
        ] as Array<[string, string]>)
      : []),
    ["成本与令牌概览", formatCostOverview(report.cost)],
  ];

  const metaTableHtml = `<table class="meta-table"><tbody>${metaRows
    .map(
      ([k, v]) =>
        `<tr><th>${escapeHtml(k)}</th><td${k.includes("ID") ? ' class="mono"' : ""}>${escapeHtml(v)}</td></tr>`,
    )
    .join("")}</tbody></table>`;

  const deliverablesHtml =
    report.deliverables.length > 0
      ? [
          `<table class="data-table"><thead><tr><th>轮次</th><th>文件路径</th><th>来源</th><th>变更统计</th><th>摘要说明</th><th>记录时间</th></tr></thead><tbody>`,
          ...report.deliverables.map(renderDeliverableRowHtml),
          `</tbody></table>`,
          ...(report.deliverablesTruncated
            ? [
                `<div class="callout callout-warn">提示：交付物清单已按导出上限截断，较早轮次或超出上限的条目未完整展开。</div>`,
              ]
            : []),
        ].join("")
      : report.deliverablesUnavailable
        ? `<div class="empty-state">当前进程未挂载交付物服务或读取暂不可用，本次报告未包含交付物清单。</div>`
        : `<div class="empty-state">本会话无交付物记录。</div>`;

  const timelineHtml =
    report.steps.length > 0
      ? `<div class="timeline">${report.steps.map(renderStepHtml).join("")}</div>`
      : `<div class="empty-state">本会话暂无执行步骤记录。</div>`;

  const orphanToolsHtml =
    report.orphanToolCalls.length > 0
      ? `<div style="margin-top:16px"><h3 style="font-size:14px;margin:0 0 8px">未关联到具体步骤的工具调用</h3>${report.orphanToolCalls.map(renderToolCallHtml).join("")}</div>`
      : "";

  const approvalsHtml =
    report.approvals.length > 0
      ? `<table class="data-table"><thead><tr><th>工具名</th><th>范围</th><th>状态</th><th>审批人</th><th>申请理由与备注</th><th>申请时间</th><th>裁决时间</th></tr></thead><tbody>${report.approvals.map(renderApprovalRowHtml).join("")}</tbody></table>`
      : `<div class="empty-state">本会话未触发人工审批。</div>`;

  const truncationNotes: string[] = [];
  if (report.stats.truncatedToolOutputs > 0) {
    truncationNotes.push(
      `${formatNumber(report.stats.truncatedToolOutputs)} 条工具调用参数/输出已截断（单条输出上限 ${formatNumber(REPORT_TOOL_OUTPUT_MAX_CHARS)} 字符，或落库时已截断）`,
    );
  }
  if (report.stats.truncatedSteps > 0) {
    truncationNotes.push(
      `${formatNumber(report.stats.truncatedSteps)} 条步骤正文超过 ${formatNumber(REPORT_STEP_CONTENT_MAX_CHARS)} 字符已安全截断`,
    );
  }
  if (report.deliverablesTruncated) {
    truncationNotes.push("交付物清单已按轮次/条目上限截断");
  }

  return [
    `<!DOCTYPE html>`,
    `<html lang="zh-CN">`,
    `<head>`,
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<title>${escapeHtml(`Agent 会话执行报告 - ${s.title}`)}</title>`,
    `<style>${SESSION_REPORT_HTML_CSS}</style>`,
    `</head>`,
    `<body>`,
    `<main class="report-shell">`,
    `<header class="report-header">`,
    `<div class="report-eyebrow">`,
    `<span>AutoCodeFlow · Agent 会话执行审计报告</span>`,
    `<span class="mono">导出时间：${escapeHtml(report.exportedAt)}</span>`,
    `</div>`,
    `<div class="report-title-row">`,
    `<h1 class="report-title">${escapeHtml(s.title)}</h1>`,
    `<span class="badge ${statusCls}">${escapeHtml(statusLabel)}</span>`,
    `</div>`,
    `<div class="kpi-grid">`,
    `<div class="kpi-card"><div class="kpi-label">总步数</div><div class="kpi-value">${escapeHtml(formatNumber(report.stats.totalSteps))}</div><div class="kpi-sub">会话计数 ${escapeHtml(formatNumber(s.totalStepsReported))}</div></div>`,
    `<div class="kpi-card"><div class="kpi-label">工具调用</div><div class="kpi-value">${escapeHtml(formatNumber(report.stats.totalToolCalls))}</div><div class="kpi-sub">异常/拦截 ${escapeHtml(formatNumber(report.stats.failedToolCalls))}</div></div>`,
    `<div class="kpi-card"><div class="kpi-label">审批记录</div><div class="kpi-value">${escapeHtml(formatNumber(report.stats.totalApprovals))}</div><div class="kpi-sub">待处理 ${escapeHtml(formatNumber(report.stats.pendingApprovals))}</div></div>`,
    `<div class="kpi-card"><div class="kpi-label">交付物</div><div class="kpi-value">${escapeHtml(formatNumber(report.stats.totalDeliverables))}</div><div class="kpi-sub">${report.deliverablesTruncated ? "列表已截断" : "全部已展示"}</div></div>`,
    `<div class="kpi-card"><div class="kpi-label">成本概览</div><div class="kpi-value">${escapeHtml(formatMicroUsd(report.cost.totalCostMicroUsd))}</div><div class="kpi-sub">${escapeHtml(formatNumber(report.cost.totalTokens))} tokens</div></div>`,
    `</div>`,
    `</header>`,
    `<section class="section"><h2 class="section-title">1. 会话元信息</h2>${metaTableHtml}</section>`,
    `<section class="section">`,
    `<h2 class="section-title">2. 执行摘要与交付物清单<span class="section-count">${escapeHtml(formatNumber(report.deliverables.length))} 项交付物</span></h2>`,
    ...(s.errorMessage
      ? [
          `<div class="callout callout-error"><div class="callout-title">异常 / 中止原因</div><div style="white-space:pre-wrap">${escapeHtml(s.errorMessage)}</div></div>`,
        ]
      : []),
    ...(s.summary
      ? [`<div class="summary-box">${escapeHtml(s.summary)}</div>`]
      : !s.resultSummaryText && !s.errorMessage
        ? [`<div class="empty-state">本会话暂无摘要结论。</div>`]
        : []),
    ...(s.resultSummaryText && s.resultSummaryText !== s.summary
      ? [
          `<div class="fold-label" style="margin-top:10px">终态输出结论</div>`,
          `<pre class="code-block" style="margin-bottom:14px">${escapeHtml(s.resultSummaryText)}</pre>`,
          ...(s.resultTruncated
            ? [
                `<div class="callout callout-warn">终态输出超长，已安全截断。</div>`,
              ]
            : []),
        ]
      : []),
    `<h3 style="font-size:14px;margin:14px 0 8px">交付物清单</h3>`,
    deliverablesHtml,
    `</section>`,
    `<section class="section">`,
    `<h2 class="section-title">3. 对话与步骤时间线<span class="section-count">${escapeHtml(formatNumber(report.steps.length))} 步</span></h2>`,
    timelineHtml,
    orphanToolsHtml,
    `</section>`,
    `<section class="section">`,
    `<h2 class="section-title">4. 审批与人工裁决记录<span class="section-count">${escapeHtml(formatNumber(report.approvals.length))} 条</span></h2>`,
    approvalsHtml,
    `</section>`,
    `<footer class="security-footer">`,
    `<strong>安全脱敏与截断声明</strong>`,
    `<ul>`,
    `<li>本报告已复用平台统一脱敏规则，对正文、工具参数、工具输出、错误信息及审批备注中的令牌、口令、连接串密码、PEM 私钥与高熵密钥执行打码处理，且已剥离服务端去重键（<span class="mono">reviewKey</span>）与审批策略指纹。</li>`,
    truncationNotes.length > 0
      ? `<li><strong>安全截断提示：</strong>${escapeHtml(truncationNotes.join("；"))}。截断一律在凭据脱敏之后执行。</li>`
      : `<li>本次导出未触发报告侧长度截断（单条工具输出上限 ${escapeHtml(formatNumber(REPORT_TOOL_OUTPUT_MAX_CHARS))} 字符，单步正文上限 ${escapeHtml(formatNumber(REPORT_STEP_CONTENT_MAX_CHARS))} 字符）。</li>`,
    `</ul>`,
    `</footer>`,
    `</main>`,
    `</body>`,
    `</html>`,
  ].join("\n");
}

/**
 * 纯函数：将脱敏会话包渲染为适合文档、工单与 Git 粘贴的 Markdown 报告。
 */
export function renderSessionMarkdown(bundle: SessionReportBundle): string {
  return renderPreparedMarkdown(prepareSessionReport(bundle));
}

/**
 * 纯函数：将脱敏会话包渲染为自包含、无外部 CDN、支持打印导出 PDF 的企业风格 HTML 报告。
 */
export function renderSessionHtml(bundle: SessionReportBundle): string {
  return renderPreparedHtml(prepareSessionReport(bundle));
}

/**
 * 一次性渲染报告并计算完整响应信封（filename / contentType / content / exportedAt / stats）。
 */
export function renderSessionReport(
  bundle: SessionReportBundle,
  format: SessionReportFormat,
): SessionReportExportPayload {
  const prepared = prepareSessionReport(bundle);
  const content =
    format === "markdown"
      ? renderPreparedMarkdown(prepared)
      : renderPreparedHtml(prepared);
  return {
    filename: buildReportFilename(bundle.session, format),
    contentType: SESSION_REPORT_CONTENT_TYPES[format],
    content,
    exportedAt: bundle.exportedAt,
    stats: {
      ...prepared.stats,
      contentChars: content.length,
      contentBytes: Buffer.byteLength(content, "utf8"),
    },
  };
}
