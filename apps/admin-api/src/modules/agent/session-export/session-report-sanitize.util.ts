import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { deriveSessionWaitingState } from "../runtime/agent-approval-waiting";
import {
  REPORT_REASONING_MAX_CHARS,
  REPORT_STEP_CONTENT_MAX_CHARS,
  REPORT_TOOL_ARGS_MAX_CHARS,
  REPORT_TOOL_OUTPUT_MAX_CHARS,
  type PreparedApprovalView,
  type PreparedDeliverableView,
  type PreparedSessionReport,
  type PreparedStepView,
  type PreparedToolCallView,
  type SessionExportApprovalInput,
  type SessionExportCostSummary,
  type SessionExportDeliverableItem,
  type SessionExportEmployeeMeta,
  type SessionExportSessionInput,
  type SessionExportStepInput,
  type SessionExportToolCallInput,
  type SessionReportBundle,
  type SessionReportFormat,
} from "./session-export.types";

const REVIEW_KEY_FIELD_RE = /^review[_-]?key$/i;
const REVIEW_KEY_INLINE_RE =
  /("review[_-]?key"\s*:\s*)"[^"]*"|(\breview[_-]?key\s*[=:]\s*)[^\s,;}\n]+/gi;
const SECRET_KEY_FIELD_RE =
  /token|password|passwd|secret|api[-_]?key|access[-_]?key|private[-_]?key|credential/i;

const FAILED_TOOL_STATUSES = new Set([
  "error",
  "timeout",
  "denied",
  "circuit_open",
]);

export interface RedactedTextResult {
  text: string;
  truncated: boolean;
  originalLength: number;
  omittedChars: number;
}

/** 递归剔除内部服务端去重键 `reviewKey`（不进入任何导出内容）。 */
export function stripReviewKeyDeep(value: unknown, depth = 0): unknown {
  if (depth > 32 || value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripReviewKeyDeep(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (REVIEW_KEY_FIELD_RE.test(k)) continue;
      out[k] = stripReviewKeyDeep(v, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * 文本脱敏 + 安全截断（强制顺序：先脱敏、后截断，避免跨边界凭据被切半后明文泄露）。
 */
export function redactText(
  raw: string | null | undefined,
  maxChars?: number,
  opts?: { preserveDigests?: boolean },
): RedactedTextResult {
  if (typeof raw !== "string" || raw.length === 0) {
    return { text: "", truncated: false, originalLength: 0, omittedChars: 0 };
  }
  const withoutReviewKey = raw.replace(
    REVIEW_KEY_INLINE_RE,
    (_m, jsonPrefix?: string, kvPrefix?: string) =>
      jsonPrefix ? `${jsonPrefix}"[REDACTED]"` : `${kvPrefix ?? ""}[REDACTED]`,
  );
  const sanitized = sanitizeSecrets(withoutReviewKey, {
    preserveDigests: opts?.preserveDigests ?? false,
  });
  if (maxChars !== undefined && sanitized.length > maxChars) {
    const omittedChars = sanitized.length - maxChars;
    return {
      text: sanitized.slice(0, maxChars),
      truncated: true,
      originalLength: sanitized.length,
      omittedChars,
    };
  }
  return {
    text: sanitized,
    truncated: false,
    originalLength: sanitized.length,
    omittedChars: 0,
  };
}

function sanitizeStructuredValue(
  value: unknown,
  depth: number,
  opts?: { preserveDigests?: boolean },
): unknown {
  if (depth > 32) return "[TRUNCATED_NESTED]";
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeStructuredValue(item, depth + 1, opts));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (REVIEW_KEY_FIELD_RE.test(k)) continue;
      if (SECRET_KEY_FIELD_RE.test(k)) {
        out[k] = "[REDACTED]";
        continue;
      }
      const safeKey = redactText(k, undefined, opts).text;
      out[safeKey] = sanitizeStructuredValue(v, depth + 1, opts);
    }
    return out;
  }
  if (typeof value === "string") {
    return redactText(value, undefined, opts).text;
  }
  return value;
}

/** 递归脱敏并格式化任意 JSON 结构，先剥 reviewKey 与凭据、再截断（保持合法 JSON 语法）。 */
export function redactAndFormatJson(
  value: unknown,
  maxChars: number,
  opts?: { preserveDigests?: boolean },
): RedactedTextResult {
  if (value === null || value === undefined) {
    return { text: "", truncated: false, originalLength: 0, omittedChars: 0 };
  }
  const sanitized = sanitizeStructuredValue(value, 0, opts);
  let serialized: string;
  if (typeof sanitized === "string") {
    serialized = sanitized;
  } else {
    try {
      serialized = JSON.stringify(sanitized, null, 2) ?? "";
    } catch {
      serialized = redactText(String(sanitized), undefined, opts).text;
    }
  }
  if (serialized.length > maxChars) {
    return {
      text: serialized.slice(0, maxChars),
      truncated: true,
      originalLength: serialized.length,
      omittedChars: serialized.length - maxChars,
    };
  }
  return {
    text: serialized,
    truncated: false,
    originalLength: serialized.length,
    omittedChars: 0,
  };
}

/**
 * 提取工具调用输出文本：兼容 `AgentToolCall.resultJson` 的截断信封
 * `{ truncated, sha256, preview, full? }` 与普通结构化 JSON。
 */
function extractToolOutput(tc: SessionExportToolCallInput): {
  text: string | null;
  truncated: boolean;
  truncatedInStorage: boolean;
  omittedChars: number;
} {
  const storageTruncated = Boolean(tc.resultTruncated);
  const raw = tc.resultJson;
  if (raw === null || raw === undefined) {
    return {
      text: null,
      truncated: storageTruncated,
      truncatedInStorage: storageTruncated,
      omittedChars: 0,
    };
  }

  let candidate: unknown = raw;
  let envelopeTruncated = false;
  if (typeof raw === "object" && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    if (rec.truncated === true) {
      envelopeTruncated = true;
    }
    if (typeof rec.full === "string" && rec.full.length > 0) {
      candidate = rec.full;
    } else if (typeof rec.preview === "string" && rec.preview.length > 0) {
      candidate = rec.preview;
    }
  }

  const formatted =
    typeof candidate === "string"
      ? redactText(candidate, REPORT_TOOL_OUTPUT_MAX_CHARS, {
          preserveDigests: true,
        })
      : redactAndFormatJson(candidate, REPORT_TOOL_OUTPUT_MAX_CHARS, {
          preserveDigests: true,
        });

  return {
    text: formatted.text.length > 0 ? formatted.text : null,
    truncated: storageTruncated || envelopeTruncated || formatted.truncated,
    truncatedInStorage: storageTruncated || envelopeTruncated,
    omittedChars: formatted.omittedChars,
  };
}

function toValidDate(
  value: Date | string | number | null | undefined,
): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 格式化为人类可读 UTC 时间戳（YYYY-MM-DD HH:mm:ss UTC）；缺席返回 `—`。 */
export function formatTimestamp(
  value: Date | string | number | null | undefined,
): string {
  const d = toValidDate(value);
  if (!d) return "—";
  return d
    .toISOString()
    .replace("T", " ")
    .replace(/\.\d{3}Z$/, " UTC");
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(2)}s`;
  const totalSec = Math.round(ms / 1_000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return `${mins}m ${secs}s`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h ${remMins}m ${secs}s`;
}

/** 微美元转 USD 展示；`null` 严格显示「未记录」，绝不伪造 `$0`。 */
export function formatMicroUsd(microUsd: number | null | undefined): string {
  if (
    microUsd === null ||
    microUsd === undefined ||
    !Number.isFinite(microUsd)
  ) {
    return "未记录";
  }
  const roundedMicro = Math.round(microUsd);
  if (roundedMicro === 0) return "$0.0000";
  const sign = roundedMicro < 0 ? "-" : "";
  const absMicro = Math.abs(roundedMicro);
  if (absMicro < 10_000) {
    const whole = Math.floor(absMicro / 1_000_000);
    const frac = String(absMicro % 1_000_000).padStart(6, "0");
    return `${sign}$${whole}.${frac}`;
  }
  const tenThousandths = Math.round(absMicro / 100);
  const whole = Math.floor(tenThousandths / 10_000);
  const frac = String(tenThousandths % 10_000).padStart(4, "0");
  return `${sign}$${whole}.${frac}`;
}

export function formatNumber(n: number | null | undefined): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "0";
  return n.toLocaleString("en-US");
}

/** 严格 HTML 转义，防止任意用户输入 / 工具输出 / 标题触发 XSS。 */
export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Markdown 表格单元格转义：处理竖线与换行，防止表格结构错乱。 */
export function escapeMarkdownCell(input: string): string {
  return input
    .replace(/\r\n?/g, "\n")
    .replace(/\|/g, "\\|")
    .replace(/\n+/g, "<br>");
}

/** 动态选择安全围栏长度（大于内容中最长连续反引号数），防止代码块逃逸。 */
export function wrapCodeFence(content: string, lang = ""): string {
  const matches = content.match(/`+/g);
  const maxRun = matches ? Math.max(...matches.map((m) => m.length)) : 0;
  const fence = "`".repeat(Math.max(3, maxRun + 1));
  const safeLang = lang.replace(/[^a-zA-Z0-9_-]/g, "");
  return `${fence}${safeLang}\n${content}\n${fence}`;
}

export function buildReportFilename(
  session: Pick<SessionExportSessionInput, "id" | "createdAt">,
  format: SessionReportFormat,
): string {
  const shortId =
    (session.id || "session").replace(/[^a-zA-Z0-9-]/g, "").slice(0, 12) ||
    "session";
  const d = toValidDate(session.createdAt) ?? new Date();
  const ymd = d.toISOString().slice(0, 10).replace(/-/g, "");
  const ext = format === "markdown" ? "md" : "html";
  return `agent-session-${shortId}-${ymd}.${ext}`;
}

/** 生成防头注入的 Content-Disposition 头值。 */
export function buildContentDisposition(
  filename: string,
  download: boolean,
): string {
  const safeAscii =
    filename
      .replace(/[\r\n"\\;/]/g, "_")
      .replace(/[^\x20-\x7e]/g, "_")
      .slice(0, 128) || "agent-session-report.txt";
  const disposition = download ? "attachment" : "inline";
  return `${disposition}; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(safeAscii)}`;
}

function readCleanString(value: unknown, maxLen = 128): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return redactText(trimmed, maxLen).text;
}

export function extractEmployeeMetaFromContext(
  contextJson: Record<string, unknown> | null | undefined,
): SessionExportEmployeeMeta | null {
  if (
    !contextJson ||
    typeof contextJson !== "object" ||
    Array.isArray(contextJson)
  ) {
    return null;
  }
  const extra =
    contextJson.extra &&
    typeof contextJson.extra === "object" &&
    !Array.isArray(contextJson.extra)
      ? (contextJson.extra as Record<string, unknown>)
      : null;

  const employeeId =
    readCleanString(contextJson.employeeId, 64) ??
    readCleanString(extra?.employeeId, 64);
  const employeeName =
    readCleanString(contextJson.employeeName, 128) ??
    readCleanString(extra?.employeeName, 128);
  const versionId =
    readCleanString(contextJson.employeeVersionId, 64) ??
    readCleanString(contextJson.versionId, 64) ??
    readCleanString(extra?.employeeVersionId, 64) ??
    readCleanString(extra?.versionId, 64);

  let versionLabel =
    readCleanString(contextJson.versionLabel, 64) ??
    readCleanString(contextJson.employeeVersion, 64) ??
    readCleanString(extra?.versionLabel, 64);
  if (!versionLabel) {
    const rawVer = contextJson.version ?? extra?.version;
    if (typeof rawVer === "number" && Number.isFinite(rawVer)) {
      versionLabel = `v${rawVer}`;
    } else if (typeof rawVer === "string" && rawVer.trim()) {
      versionLabel = readCleanString(rawVer, 64);
    }
  }

  if (!employeeId && !employeeName && !versionId && !versionLabel) {
    return null;
  }
  return { employeeId, employeeName, versionId, versionLabel };
}

export function computeCostSummary(
  session: Pick<SessionExportSessionInput, "totalTokensIn" | "totalTokensOut">,
  steps: readonly SessionExportStepInput[],
): SessionExportCostSummary {
  let stepTokensIn = 0;
  let stepTokensOut = 0;
  let totalCostMicroUsd = 0;
  let pricedStepCount = 0;
  let modelStepCount = 0;
  const models = new Set<string>();

  for (const step of steps) {
    const tIn =
      typeof step.tokensIn === "number" && step.tokensIn > 0
        ? step.tokensIn
        : 0;
    const tOut =
      typeof step.tokensOut === "number" && step.tokensOut > 0
        ? step.tokensOut
        : 0;
    stepTokensIn += tIn;
    stepTokensOut += tOut;

    const isModelStep =
      step.role === "assistant" ||
      Boolean(step.model) ||
      Boolean(step.provider) ||
      tIn > 0 ||
      tOut > 0;
    if (isModelStep) {
      modelStepCount += 1;
    }

    if (step.model || step.provider) {
      const label = [step.provider, step.model].filter(Boolean).join("/");
      if (label) models.add(redactText(label, 96).text);
    }

    if (
      typeof step.costMicroUsd === "number" &&
      Number.isFinite(step.costMicroUsd)
    ) {
      totalCostMicroUsd += step.costMicroUsd;
      pricedStepCount += 1;
    }
  }

  const totalTokensIn = Math.max(session.totalTokensIn ?? 0, stepTokensIn);
  const totalTokensOut = Math.max(session.totalTokensOut ?? 0, stepTokensOut);

  return {
    totalTokensIn,
    totalTokensOut,
    totalTokens: totalTokensIn + totalTokensOut,
    totalCostMicroUsd: pricedStepCount > 0 ? totalCostMicroUsd : null,
    pricedStepCount,
    modelStepCount,
    models: [...models],
  };
}

function prepareToolCall(tc: SessionExportToolCallInput): PreparedToolCallView {
  const args =
    tc.argsJson !== null && tc.argsJson !== undefined
      ? redactAndFormatJson(tc.argsJson, REPORT_TOOL_ARGS_MAX_CHARS)
      : { text: "", truncated: false, originalLength: 0, omittedChars: 0 };
  const output = extractToolOutput(tc);
  const err = tc.errorMessage
    ? redactText(tc.errorMessage, REPORT_TOOL_OUTPUT_MAX_CHARS).text
    : null;

  return {
    id: tc.id,
    stepId: tc.stepId ?? null,
    toolCallId: tc.toolCallId ?? null,
    toolName: redactText(tc.toolName, 128).text || "unknown_tool",
    tier: tc.tier ?? null,
    status: tc.status,
    durationMs: typeof tc.durationMs === "number" ? tc.durationMs : 0,
    approvalId: tc.approvalId ? redactText(tc.approvalId, 128).text : null,
    createdAt: formatTimestamp(tc.createdAt),
    stateChangedAt: tc.stateChangedAt
      ? formatTimestamp(tc.stateChangedAt)
      : null,
    argsText: args.text.length > 0 ? args.text : null,
    argsTruncated: args.truncated,
    argsOmittedChars: args.omittedChars,
    outputText: output.text,
    outputTruncated: output.truncated,
    outputTruncatedInStorage: output.truncatedInStorage,
    outputOmittedChars: output.omittedChars,
    errorMessage: err && err.length > 0 ? err : null,
  };
}

function buildApprovalNote(row: SessionExportApprovalInput): string | null {
  const parts: string[] = [];
  if (row.requiredApprovers && row.requiredApprovers > 1) {
    parts.push(
      `会签(${row.requiredApprovers}人/${row.cosignStatus ?? "none"})`,
    );
  }
  if (row.revokedBy || row.revokedAt) {
    const revoker = row.revokedBy ? redactText(row.revokedBy, 64).text : "系统";
    const at = row.revokedAt ? ` @ ${formatTimestamp(row.revokedAt)}` : "";
    parts.push(`已撤销(${revoker}${at})`);
  }
  if (row.consumedAt) {
    parts.push(`已执行 @ ${formatTimestamp(row.consumedAt)}`);
  }
  return parts.length > 0 ? parts.join("；") : null;
}

function prepareApproval(
  row: SessionExportApprovalInput,
): PreparedApprovalView {
  return {
    id: row.id,
    approvalKey: redactText(row.approvalKey, 128).text,
    toolName: redactText(row.toolName, 128).text,
    scope: row.scope ?? "once",
    status: row.status,
    decidedBy: row.decidedBy ? redactText(row.decidedBy, 64).text : null,
    reason: redactText(row.reason, 600).text || "—",
    note: buildApprovalNote(row),
    createdAt: formatTimestamp(row.createdAt),
    decidedAt: row.decidedAt ? formatTimestamp(row.decidedAt) : null,
    consumedAt: row.consumedAt ? formatTimestamp(row.consumedAt) : null,
    revokedBy: row.revokedBy ? redactText(row.revokedBy, 64).text : null,
    revokedAt: row.revokedAt ? formatTimestamp(row.revokedAt) : null,
    requiredApprovers: row.requiredApprovers ?? 1,
    cosignStatus: row.cosignStatus ?? "none",
  };
}

function prepareDeliverable(
  item: SessionExportDeliverableItem,
): PreparedDeliverableView {
  return {
    turnSeq: item.turnSeq,
    path: redactText(item.path, 512).text,
    display: item.display ? redactText(item.display, 512).text : null,
    source: item.source === "declared" ? "declared" : "changed",
    added: typeof item.added === "number" ? item.added : 0,
    deleted: typeof item.deleted === "number" ? item.deleted : 0,
    binary: Boolean(item.binary),
    createdAt: item.createdAt ? formatTimestamp(item.createdAt) : null,
  };
}

function prepareSessionResultSummary(
  resultJson: Record<string, unknown> | null | undefined,
): { text: string | null; truncated: boolean } {
  if (!resultJson || typeof resultJson !== "object") {
    return { text: null, truncated: false };
  }
  const cleaned = stripReviewKeyDeep(resultJson) as Record<string, unknown>;
  if (typeof cleaned.conclusion === "string" && cleaned.conclusion.trim()) {
    const r = redactText(
      cleaned.conclusion.trim(),
      REPORT_STEP_CONTENT_MAX_CHARS,
    );
    return { text: r.text, truncated: r.truncated };
  }
  if (Object.keys(cleaned).length === 0) {
    return { text: null, truncated: false };
  }
  const formatted = redactAndFormatJson(cleaned, REPORT_TOOL_OUTPUT_MAX_CHARS, {
    preserveDigests: true,
  });
  return {
    text: formatted.text.length > 0 ? formatted.text : null,
    truncated: formatted.truncated,
  };
}

/**
 * 将原始导出包归一、脱敏、配对并统计为渲染器消费的只读视图。
 * Markdown 与 HTML 渲染器共用同一份准备结果，确保指标与安全口径逐字一致。
 */
export function prepareSessionReport(
  bundle: SessionReportBundle,
): PreparedSessionReport {
  // 防御性再次剥离 reviewKey（即使调用方直接传实体也不泄露）。
  const { reviewKey: _strippedReviewKey, ...safeSession } = bundle.session;
  const waitingState = deriveSessionWaitingState({
    waitingFor: safeSession.waitingFor ?? null,
    updatedAt: safeSession.updatedAt,
  });

  const sortedSteps = [...bundle.steps].sort((a, b) => a.seq - b.seq);
  const preparedToolCalls = bundle.toolCalls.map(prepareToolCall);

  const toolCallsByStepId = new Map<string, PreparedToolCallView[]>();
  const orphanToolCalls: PreparedToolCallView[] = [];
  const stepIdSet = new Set(sortedSteps.map((s) => s.id));

  for (const tc of preparedToolCalls) {
    if (tc.stepId && stepIdSet.has(tc.stepId)) {
      const list = toolCallsByStepId.get(tc.stepId);
      if (list) {
        list.push(tc);
      } else {
        toolCallsByStepId.set(tc.stepId, [tc]);
      }
    } else {
      orphanToolCalls.push(tc);
    }
  }

  let truncatedSteps = 0;
  const preparedSteps: PreparedStepView[] = sortedSteps.map((step) => {
    const content = redactText(step.content, REPORT_STEP_CONTENT_MAX_CHARS, {
      preserveDigests: step.role === "tool",
    });
    const reasoning = redactText(step.reasoning, REPORT_REASONING_MAX_CHARS);
    const summary = step.summary
      ? redactText(step.summary, REPORT_REASONING_MAX_CHARS).text
      : null;
    if (content.truncated) {
      truncatedSteps += 1;
    }
    return {
      id: step.id,
      seq: step.seq,
      role: step.role,
      createdAt: formatTimestamp(step.createdAt),
      content: content.text.length > 0 ? content.text : null,
      contentTruncated: content.truncated,
      contentOmittedChars: content.omittedChars,
      reasoning: reasoning.text.length > 0 ? reasoning.text : null,
      reasoningTruncated: reasoning.truncated,
      reasoningOmittedChars: reasoning.omittedChars,
      summary: summary && summary.length > 0 ? summary : null,
      toolCallId: step.toolCallId
        ? redactText(step.toolCallId, 128).text
        : null,
      tokensIn: typeof step.tokensIn === "number" ? step.tokensIn : 0,
      tokensOut: typeof step.tokensOut === "number" ? step.tokensOut : 0,
      latencyMs: typeof step.latencyMs === "number" ? step.latencyMs : 0,
      provider: step.provider ? redactText(step.provider, 64).text : null,
      model: step.model ? redactText(step.model, 96).text : null,
      costMicroUsd:
        typeof step.costMicroUsd === "number" &&
        Number.isFinite(step.costMicroUsd)
          ? step.costMicroUsd
          : null,
      toolCalls: toolCallsByStepId.get(step.id) ?? [],
    };
  });

  const approvals = bundle.approvals.map(prepareApproval);
  const deliverables = (bundle.deliverables ?? []).map(prepareDeliverable);
  const cost = computeCostSummary(safeSession, sortedSteps);

  const employee =
    bundle.employee !== undefined
      ? bundle.employee
      : extractEmployeeMetaFromContext(safeSession.contextJson);

  const startedDate = toValidDate(
    safeSession.startedAt ?? safeSession.createdAt,
  );
  const finishedDate = toValidDate(safeSession.finishedAt);
  const durationMs =
    startedDate &&
    finishedDate &&
    finishedDate.getTime() >= startedDate.getTime()
      ? finishedDate.getTime() - startedDate.getTime()
      : null;

  const resultSummary = prepareSessionResultSummary(safeSession.resultJson);
  const truncatedToolOutputs = preparedToolCalls.filter(
    (tc) => tc.outputTruncated || tc.argsTruncated,
  ).length;
  const failedToolCalls = preparedToolCalls.filter((tc) =>
    FAILED_TOOL_STATUSES.has(tc.status),
  ).length;
  const pendingApprovals = approvals.filter(
    (a) => a.status === "pending",
  ).length;

  const titleClean = safeSession.title
    ? redactText(safeSession.title, 255).text
    : "未命名会话";
  const summaryClean = safeSession.summary
    ? redactText(safeSession.summary, REPORT_STEP_CONTENT_MAX_CHARS).text
    : null;
  const errorClean = safeSession.errorMessage
    ? redactText(safeSession.errorMessage, REPORT_TOOL_OUTPUT_MAX_CHARS).text
    : null;
  const waitingForClean = safeSession.waitingFor
    ? redactText(safeSession.waitingFor, 255).text
    : null;

  return {
    exportedAt: formatTimestamp(bundle.exportedAt),
    session: {
      id: safeSession.id,
      title: titleClean || "未命名会话",
      kind: safeSession.kind,
      status: safeSession.status,
      createdBy: safeSession.createdBy
        ? redactText(safeSession.createdBy, 128).text
        : null,
      triggerSource: redactText(safeSession.triggerSource, 128).text || "—",
      parentSessionId: safeSession.parentSessionId ?? null,
      waitingFor: waitingForClean,
      waitingKind: safeSession.waitingKind ?? waitingState.waitingKind,
      summary: summaryClean && summaryClean.length > 0 ? summaryClean : null,
      errorMessage: errorClean && errorClean.length > 0 ? errorClean : null,
      resultSummaryText: resultSummary.text,
      resultTruncated: resultSummary.truncated,
      createdAt: formatTimestamp(safeSession.createdAt),
      updatedAt: formatTimestamp(safeSession.updatedAt),
      startedAt: safeSession.startedAt
        ? formatTimestamp(safeSession.startedAt)
        : null,
      finishedAt: safeSession.finishedAt
        ? formatTimestamp(safeSession.finishedAt)
        : null,
      durationMs,
      totalStepsReported: Math.max(
        safeSession.totalSteps ?? 0,
        preparedSteps.length,
      ),
      totalToolCallsReported: Math.max(
        safeSession.totalToolCalls ?? 0,
        preparedToolCalls.length,
      ),
    },
    employee,
    cost,
    deliverables,
    deliverablesTruncated: Boolean(bundle.deliverablesTruncated),
    deliverablesUnavailable: Boolean(bundle.deliverablesUnavailable),
    steps: preparedSteps,
    orphanToolCalls,
    approvals,
    stats: {
      totalSteps: preparedSteps.length,
      totalToolCalls: preparedToolCalls.length,
      failedToolCalls,
      totalApprovals: approvals.length,
      pendingApprovals,
      totalDeliverables: deliverables.length,
      totalTokensIn: cost.totalTokensIn,
      totalTokensOut: cost.totalTokensOut,
      totalCostMicroUsd: cost.totalCostMicroUsd,
      truncatedToolOutputs,
      truncatedSteps,
      deliverablesTruncated: Boolean(bundle.deliverablesTruncated),
    },
  };
}

export const SESSION_KIND_LABELS: Record<string, string> = {
  ops_watch: "运维值守 (ops_watch)",
  incident: "事件处置 (incident)",
  sop_authoring: "SOP 起草 (sop_authoring)",
  sop_review: "SOP 复核 (sop_review)",
  app_scaffold: "应用脚手架 (app_scaffold)",
  chat: "人工对话 (chat)",
  plan: "方案规划 (plan)",
  employee_run: "数字员工定时执行 (employee_run)",
  employee_chat: "数字员工工位会话 (employee_chat)",
};

export const SESSION_STATUS_LABELS: Record<string, string> = {
  pending: "排队中 (pending)",
  running: "执行中 (running)",
  waiting_input: "等待人工/外部输入 (waiting_input)",
  succeeded: "已完成 (succeeded)",
  failed: "执行失败 (failed)",
  aborted: "已中止 (aborted)",
  budget_exceeded: "超出预算 (budget_exceeded)",
};

export const TOOL_STATUS_LABELS: Record<string, string> = {
  ok: "成功",
  denied: "已拒绝",
  awaiting_approval: "待审批",
  in_flight: "执行中/结果未知",
  timeout: "超时",
  error: "错误",
  circuit_open: "熔断",
};

export const APPROVAL_STATUS_LABELS: Record<string, string> = {
  pending: "待审批",
  granted: "已批准",
  consumed: "已批准并执行",
  denied: "已拒绝",
  expired: "已超时",
  revoked: "已撤销",
};

export function labelOf(
  map: Record<string, string>,
  value: string | null | undefined,
): string {
  if (!value) return "—";
  return map[value] ?? value;
}

export function formatEmployeeLabel(
  employee: SessionExportEmployeeMeta | null,
): string {
  if (!employee) return "—";
  const namePart = employee.employeeName
    ? employee.employeeId
      ? `${employee.employeeName} (${employee.employeeId})`
      : employee.employeeName
    : employee.employeeId;
  const verPart = employee.versionLabel
    ? employee.versionId
      ? `${employee.versionLabel} (${employee.versionId})`
      : employee.versionLabel
    : employee.versionId;
  if (namePart && verPart) return `${namePart} / ${verPart}`;
  return namePart ?? verPart ?? "—";
}

export function formatCostOverview(cost: SessionExportCostSummary): string {
  const tokenText = `输入 ${formatNumber(cost.totalTokensIn)} / 输出 ${formatNumber(cost.totalTokensOut)}（共 ${formatNumber(cost.totalTokens)} tokens）`;
  const priceText =
    cost.totalCostMicroUsd === null
      ? "费用：未记录"
      : cost.pricedStepCount < cost.modelStepCount
        ? `费用：${formatMicroUsd(cost.totalCostMicroUsd)}（已计价 ${cost.pricedStepCount}/${cost.modelStepCount} 个模型步）`
        : `费用：${formatMicroUsd(cost.totalCostMicroUsd)}`;
  const modelText =
    cost.models.length > 0 ? `；模型：${cost.models.join(", ")}` : "";
  return `${tokenText}；${priceText}${modelText}`;
}
