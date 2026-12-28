import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import {
  ExecutionStatus,
  FAILED_EXECUTION_STATUSES,
  TaskExecution,
} from "../entities/task-execution.entity";
import {
  DiffLineDto,
  DiffSummaryBulletDto,
  ExecutionDiffDeltasDto,
  ExecutionDiffSummaryDto,
  ExecutionLogDiffDto,
  FirstDivergenceDto,
  LogDiffHunkDto,
  ParamDiffEntryDto,
} from "./dto/execution-diff.dto";

/** 单侧默认与硬上限日志行数（防止极端大日志导致 OOM 或 diff 退化）。 */
export const DEFAULT_MAX_LOG_LINES = 1500;
export const HARD_MAX_LOG_LINES = 1500;
export const DEFAULT_CONTEXT_LINES = 3;
export const MAX_CONTEXT_LINES = 20;
export const MAX_DIVERGED_SNIPPET_LINES = 20;
export const MAX_MYERS_EDIT_DISTANCE = 800;
export const REDACTED_VALUE = "[REDACTED]";
const MAX_PARAM_DEPTH = 16;

const ISO_TIMESTAMP_RE =
  /\b\d{4}[-/]\d{2}[-/]\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})?\b/g;
const TIME_ONLY_RE =
  /\b\d{2}:\d{2}:\d{2}(?:[.,]\d{1,9})\b|\b\d{2}:\d{2}:\d{2}\b/g;
const UUID_RE =
  /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g;
const HEX_PTR_RE = /\b0x[0-9a-fA-F]{4,16}\b/g;
const AT_PTR_RE = /@[0-9a-fA-F]{6,16}\b/g;

/** 拆词后精确命中的敏感键词表（避免 "author" / "keyboard" 等误伤）。 */
const SENSITIVE_KEY_TOKENS: ReadonlySet<string> = new Set(
  "secret secrets token tokens password passwords passwd pwd key keys apikey accesskey secretkey privatekey clientsecret webhooksecret credential credentials creds auth authorization cookie cookies bearer dsn passphrase signature signing cert certificate pem jwt oauth".split(
    " ",
  ),
);

const SENSITIVE_CONCAT_RE =
  /(secret|token|password|passwd|apikey|accesskey|privatekey|credential|passphrase|authorization|bearer)/i;

type ErrorKeywordRule = readonly [string, string, string, RegExp];

const ERROR_KEYWORD_RULES: readonly ErrorKeywordRule[] = [
  [
    "OOM",
    "内存溢出 / OOM Kill",
    "Out of Memory / OOM Kill",
    /\b(out of memory|oom[- ]?kill(?:ed|er)?|memoryerror|heap out of memory|cannot allocate memory|killed\s*signal\s*9|sigkill)\b/i,
  ],
  [
    "TIMEOUT",
    "执行或网络超时（Timeout）",
    "Execution or Network Timeout",
    /\b(timed?\s*out|deadline exceeded|etimedout|socket timeout|read timeout|connect timeout|context deadline exceeded)\b/i,
  ],
  [
    "PERMISSION_DENIED",
    "权限不足 / 认证拒绝（Permission Denied / 401 / 403）",
    "Permission Denied / Unauthorized (401/403)",
    /\b(permission denied|eacces|eperm|access denied|401 unauthorized|403 forbidden|unauthorized|forbidden)\b/i,
  ],
  [
    "CONNECTION_REFUSED",
    "网络连接拒绝或中断（Connection Refused / Reset）",
    "Connection Refused / Network Reset",
    /\b(connection refused|econnrefused|econnreset|connection reset by peer|broken pipe|enotfound|dns lookup failed|no route to host)\b/i,
  ],
  [
    "DISK_FULL",
    "磁盘空间耗尽（No Space Left on Device）",
    "Disk Space Exhausted (ENOSPC)",
    /\b(no space left on device|enospc|disk full|quota exceeded)\b/i,
  ],
  [
    "MISSING_DEPENDENCY",
    "依赖或命令缺失（Module / Command Not Found）",
    "Missing Dependency or Command (Not Found)",
    /\b(modulenotfounderror|cannot find module|command not found|no such file or directory|enoent)\b/i,
  ],
  [
    "TLS_CERT_ERROR",
    "TLS / 证书校验失败",
    "TLS / Certificate Verification Error",
    /\b(certificate has expired|self[- ]signed certificate|unable to verify the first certificate|sslerror|tls handshake)\b/i,
  ],
  [
    "RATE_LIMITED",
    "上游限流（429 / Rate Limit）",
    "Upstream Rate Limit (429)",
    /\b(429 too many requests|rate limit(?:ed| exceeded)?|throttl(?:ed|ing))\b/i,
  ],
];

const EXIT_CODE_HINTS: Readonly<Record<number, readonly [string, string]>> = {
  137: [
    "（SIGKILL / 常见于 OOM Killer 或强制中止）",
    " (SIGKILL / often OOM killer or forced kill)",
  ],
  143: ["（SIGTERM / 进程收到终止信号）", " (SIGTERM / process terminated)"],
  124: ["（命令执行超时退出）", " (command timed out)"],
  126: [
    "（目标脚本不可执行或权限不足）",
    " (command invoked cannot execute / permission issue)",
  ],
  127: ["（命令或解释器未找到）", " (command or binary not found)"],
};

/** 将单行日志做归一化处理：剥离行尾 CR，并替换动态时间戳、UUID 与内存地址。 */
export function normalizeLogLine(line: string): string {
  return line
    .replace(/\r$/, "")
    .replace(ISO_TIMESTAMP_RE, "<TS>")
    .replace(TIME_ONLY_RE, "<TIME>")
    .replace(UUID_RE, "<UUID>")
    .replace(HEX_PTR_RE, "<ADDR>")
    .replace(AT_PTR_RE, "@<ADDR>");
}

/** 拆解 `exec.logs` 原始文本为日志行数组（统一兼容 CRLF/LF，丢弃末尾空行）。 */
export function splitRawLogs(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** 判断参数键名或路径段是否属于敏感凭据键。 */
export function isSensitiveParamKey(key: string): boolean {
  if (!key) return false;
  if (SENSITIVE_CONCAT_RE.test(key)) return true;
  const tokens = key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return tokens.some((tok) => SENSITIVE_KEY_TOKENS.has(tok));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.prototype.toString.call(value) === "[object Object]"
  );
}

function deepEqual(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) return true;
  if (depth >= MAX_PARAM_DEPTH || typeof a !== typeof b || !a || !b) {
    return false;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return (
      a.length === b.length &&
      a.every((item, idx) => deepEqual(item, b[idx], depth + 1))
    );
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every(
        (k) =>
          Object.prototype.hasOwnProperty.call(b, k) &&
          deepEqual(a[k], b[k], depth + 1),
      )
    );
  }
  return false;
}

function sanitizeParamValue(
  value: unknown,
  forceRedact: boolean,
  depth = 0,
): { value: unknown; redacted: boolean } {
  if (value === undefined) return { value: null, redacted: forceRedact };
  if (forceRedact) {
    return { value: value === null ? null : REDACTED_VALUE, redacted: true };
  }
  if (typeof value === "string") {
    const masked = sanitizeSecrets(value);
    return { value: masked, redacted: masked !== value };
  }
  if (depth >= MAX_PARAM_DEPTH) {
    return { value: "[MAX_DEPTH]", redacted: false };
  }
  if (Array.isArray(value)) {
    const res = value.map((item) => sanitizeParamValue(item, false, depth + 1));
    return {
      value: res.map((r) => r.value),
      redacted: res.some((r) => r.redacted),
    };
  }
  if (isPlainObject(value)) {
    let redacted = false;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort()) {
      const r = sanitizeParamValue(value[k], isSensitiveParamKey(k), depth + 1);
      redacted = redacted || r.redacted;
      out[k] = r.value;
    }
    return { value: out, redacted };
  }
  return { value, redacted: false };
}

/** 递归对比两次执行的运行参数与环境变量覆盖（敏感键自动脱敏，绝不泄露明文）。 */
export function diffParams(
  baseParams: Record<string, unknown> | null | undefined,
  targetParams: Record<string, unknown> | null | undefined,
): ParamDiffEntryDto[] {
  const out: ParamDiffEntryDto[] = [];

  const appendLeaf = (
    path: string,
    kind: "added" | "removed",
    val: unknown,
    sens: boolean,
    depth: number,
  ): void => {
    if (isPlainObject(val) && depth < MAX_PARAM_DEPTH) {
      const keys = Object.keys(val).sort();
      if (keys.length > 0) {
        for (const k of keys) {
          const p = path ? `${path}.${k}` : k;
          const cs = sens || isSensitiveParamKey(k);
          appendLeaf(p, kind, val[k], cs, depth + 1);
        }
        return;
      }
    }
    const s = sanitizeParamValue(val, sens, depth);
    out.push({
      path,
      kind,
      baseValue: kind === "removed" ? s.value : null,
      targetValue: kind === "added" ? s.value : null,
      redacted: s.redacted,
    });
  };

  const walk = (
    path: string,
    baseVal: unknown,
    targetVal: unknown,
    sens: boolean,
    depth: number,
  ): void => {
    if (deepEqual(baseVal, targetVal)) return;
    const nextDepth = depth + 1;
    if (
      depth < MAX_PARAM_DEPTH &&
      isPlainObject(baseVal) &&
      isPlainObject(targetVal)
    ) {
      const keys = [
        ...new Set([...Object.keys(baseVal), ...Object.keys(targetVal)]),
      ].sort();
      for (const k of keys) {
        const p = path ? `${path}.${k}` : k;
        const cs = sens || isSensitiveParamKey(k);
        if (!Object.prototype.hasOwnProperty.call(baseVal, k)) {
          appendLeaf(p, "added", targetVal[k], cs, nextDepth);
        } else if (!Object.prototype.hasOwnProperty.call(targetVal, k)) {
          appendLeaf(p, "removed", baseVal[k], cs, nextDepth);
        } else {
          walk(p, baseVal[k], targetVal[k], cs, nextDepth);
        }
      }
      return;
    }
    if (
      depth < MAX_PARAM_DEPTH &&
      Array.isArray(baseVal) &&
      Array.isArray(targetVal)
    ) {
      const maxLen = Math.max(baseVal.length, targetVal.length);
      for (let i = 0; i < maxLen; i += 1) {
        const p = `${path}[${i}]`;
        if (i >= baseVal.length)
          appendLeaf(p, "added", targetVal[i], sens, nextDepth);
        else if (i >= targetVal.length)
          appendLeaf(p, "removed", baseVal[i], sens, nextDepth);
        else walk(p, baseVal[i], targetVal[i], sens, nextDepth);
      }
      return;
    }
    const b = sanitizeParamValue(baseVal, sens, depth);
    const t = sanitizeParamValue(targetVal, sens, depth);
    out.push({
      path,
      kind: "changed",
      baseValue: b.value,
      targetValue: t.value,
      redacted: b.redacted || t.redacted,
    });
  };

  walk(
    "",
    isPlainObject(baseParams) ? baseParams : {},
    isPlainObject(targetParams) ? targetParams : {},
    false,
    0,
  );
  return out;
}

type RawEditOp =
  | readonly ["equal", number, number]
  | readonly ["remove", number]
  | readonly ["add", number];

/** Myers Shortest Edit Script（带编辑距离上限，超限时回退线性窗口对齐）。 */
function runBoundedMyers(
  a: readonly string[],
  b: readonly string[],
  maxD: number,
): RawEditOp[] | null {
  const [n, m] = [a.length, b.length];
  const max = Math.min(n + m, maxD);
  const v = new Int32Array(2 * max + 1);
  const trace: Int32Array[] = [];

  let foundD = -1;
  for (let d = 0; d <= max; d += 1) {
    const snap = new Int32Array(2 * d + 1);
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[max + k - 1] < v[max + k + 1])
          ? v[max + k + 1]
          : v[max + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[max + k] = x;
      snap[k + d] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    trace.push(snap);
    if (foundD >= 0) break;
  }
  if (foundD < 0) return null;

  const rev: RawEditOp[] = [];
  let [x, y] = [n, m];
  for (let d = foundD; d > 0; d -= 1) {
    const prev = trace[d - 1];
    const off = d - 1;
    const k = x - y;
    const prevK =
      k === -d || (k !== d && prev[off + k - 1] < prev[off + k + 1])
        ? k + 1
        : k - 1;
    const prevX = prev[off + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) rev.push(["equal", --x, --y]);
    rev.push(x === prevX ? ["add", --y] : ["remove", --x]);
  }
  while (x > 0 && y > 0) rev.push(["equal", --x, --y]);
  return rev.reverse();
}

/** 极端大差异日志的 O(N+M) 线性兜底对齐器（前瞻窗口锚定）。 */
function runWindowedFallbackDiff(
  a: readonly string[],
  b: readonly string[],
): RawEditOp[] {
  const ops: RawEditOp[] = [];
  let [i, j] = [0, 0];
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      ops.push(["equal", i++, j++]);
      continue;
    }
    let [bestI, bestJ, bestCost] = [-1, -1, Number.MAX_SAFE_INTEGER];
    for (let ii = i; ii < Math.min(a.length, i + 32); ii += 1) {
      for (let jj = j; jj < Math.min(b.length, j + 32); jj += 1) {
        const cost = ii - i + (jj - j);
        if (cost >= bestCost) break;
        if (a[ii] === b[jj]) {
          [bestCost, bestI, bestJ] = [cost, ii, jj];
          break;
        }
      }
    }
    if (bestI >= 0) {
      while (i < bestI) ops.push(["remove", i++]);
      while (j < bestJ) ops.push(["add", j++]);
    } else {
      ops.push(["remove", i++], ["add", j++]);
    }
  }
  while (i < a.length) ops.push(["remove", i++]);
  while (j < b.length) ops.push(["add", j++]);
  return ops;
}

export interface ComputeLogDiffInput {
  baseLines: readonly string[];
  targetLines: readonly string[];
  baseTotalLines?: number;
  targetTotalLines?: number;
  baseTruncated?: boolean;
  targetTruncated?: boolean;
  baseLogsPurged?: boolean | null;
  targetLogsPurged?: boolean | null;
  maxLines?: number;
  contextLines?: number;
  normalize?: boolean;
}

export interface ComputedLogDiffResult {
  logDiff: ExecutionLogDiffDto;
  addedEntries: Array<{ lineNumber: number; content: string }>;
  comparedBaseLines: string[];
}

/** 计算归一化行级日志 Diff、首个分歧锚点与合并后的 Unified/Split Hunk 列表。 */
export function computeLogDiff(
  input: ComputeLogDiffInput,
): ComputedLogDiffResult {
  const maxLines = Math.min(
    Math.max(1, input.maxLines ?? DEFAULT_MAX_LOG_LINES),
    HARD_MAX_LOG_LINES,
  );
  const contextLines = Math.min(
    Math.max(0, input.contextLines ?? DEFAULT_CONTEXT_LINES),
    MAX_CONTEXT_LINES,
  );
  const normalize = input.normalize ?? true;
  const trim = (ls: readonly string[]) =>
    ls.slice(0, maxLines).map((l) => l.replace(/\r$/, ""));
  const [baseRaw, targetRaw] = [trim(input.baseLines), trim(input.targetLines)];
  const baseKeys = normalize ? baseRaw.map(normalizeLogLine) : baseRaw;
  const targetKeys = normalize ? targetRaw.map(normalizeLogLine) : targetRaw;

  let prefixLen = 0;
  const minLen = Math.min(baseKeys.length, targetKeys.length);
  while (prefixLen < minLen && baseKeys[prefixLen] === targetKeys[prefixLen]) {
    prefixLen += 1;
  }
  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    baseKeys[baseKeys.length - 1 - suffixLen] ===
      targetKeys[targetKeys.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const midA = baseKeys.slice(prefixLen, baseKeys.length - suffixLen);
  const midB = targetKeys.slice(prefixLen, targetKeys.length - suffixLen);
  const midOps: RawEditOp[] =
    midA.length === 0
      ? midB.map((_, idx): RawEditOp => ["add", idx])
      : midB.length === 0
        ? midA.map((_, idx): RawEditOp => ["remove", idx])
        : (runBoundedMyers(midA, midB, MAX_MYERS_EDIT_DISTANCE) ??
          runWindowedFallbackDiff(midA, midB));

  const allLines: DiffLineDto[] = [];
  const addedEntries: Array<{ lineNumber: number; content: string }> = [];
  let [addedLines, removedLines, unchangedCount] = [0, 0, 0];
  const push = (
    type: DiffLineDto["type"],
    baseLineNumber: number | null,
    targetLineNumber: number | null,
    content: string,
  ) => allLines.push({ type, baseLineNumber, targetLineNumber, content });

  for (let i = 0; i < prefixLen; i += 1) {
    push("context", i + 1, i + 1, targetRaw[i]);
    unchangedCount += 1;
  }
  for (const op of midOps) {
    if (op[0] === "equal") {
      const [bi, ti] = [prefixLen + op[1], prefixLen + op[2]];
      push("context", bi + 1, ti + 1, targetRaw[ti]);
      unchangedCount += 1;
    } else if (op[0] === "remove") {
      const bi = prefixLen + op[1];
      push("remove", bi + 1, null, baseRaw[bi]);
      removedLines += 1;
    } else {
      const ti = prefixLen + op[1];
      push("add", null, ti + 1, targetRaw[ti]);
      addedEntries.push({ lineNumber: ti + 1, content: targetRaw[ti] });
      addedLines += 1;
    }
  }
  const [bSuf, tSuf] = [
    baseRaw.length - suffixLen,
    targetRaw.length - suffixLen,
  ];
  for (let i = 0; i < suffixLen; i += 1) {
    push("context", bSuf + i + 1, tSuf + i + 1, targetRaw[tSuf + i]);
    unchangedCount += 1;
  }

  const baseTotalLines = input.baseTotalLines ?? input.baseLines.length;
  const targetTotalLines = input.targetTotalLines ?? input.targetLines.length;
  return {
    logDiff: {
      normalized: normalize,
      maxLinesApplied: maxLines,
      baseTotalLines,
      targetTotalLines,
      baseTruncated:
        Boolean(input.baseTruncated) ||
        input.baseLines.length > maxLines ||
        baseTotalLines > maxLines,
      targetTruncated:
        Boolean(input.targetTruncated) ||
        input.targetLines.length > maxLines ||
        targetTotalLines > maxLines,
      baseLogsPurged: input.baseLogsPurged ?? null,
      targetLogsPurged: input.targetLogsPurged ?? null,
      addedLines,
      removedLines,
      unchangedCount,
      firstDivergence: buildFirstDivergence(allLines, contextLines),
      hunks: buildMergedHunks(allLines, contextLines),
    },
    addedEntries,
    comparedBaseLines: baseRaw,
  };
}

function buildFirstDivergence(
  allLines: readonly DiffLineDto[],
  contextLines: number,
): FirstDivergenceDto | null {
  const firstIdx = allLines.findIndex((line) => line.type !== "context");
  if (firstIdx < 0) return null;
  let blockEnd = firstIdx;
  while (blockEnd < allLines.length && allLines[blockEnd].type !== "context") {
    blockEnd += 1;
  }
  const contextBefore = allLines.slice(
    Math.max(0, firstIdx - contextLines),
    firstIdx,
  );
  const block = allLines.slice(firstIdx, blockEnd);
  const firstRem = block.find((l) => l.type === "remove");
  const firstAdd = block.find((l) => l.type === "add");
  const prev = contextBefore[contextBefore.length - 1];
  return {
    baseLineNumber:
      firstRem?.baseLineNumber ??
      (prev?.baseLineNumber != null ? prev.baseLineNumber + 1 : null),
    targetLineNumber:
      firstAdd?.targetLineNumber ??
      (prev?.targetLineNumber != null ? prev.targetLineNumber + 1 : null),
    baseLine: firstRem?.content ?? null,
    targetLine: firstAdd?.content ?? null,
    contextBefore,
    divergedLines: block.slice(0, MAX_DIVERGED_SNIPPET_LINES),
    contextAfter: allLines.slice(
      blockEnd,
      Math.min(allLines.length, blockEnd + contextLines),
    ),
  };
}

function buildMergedHunks(
  allLines: readonly DiffLineDto[],
  contextLines: number,
): LogDiffHunkDto[] {
  const windows: Array<{ start: number; end: number }> = [];
  for (let idx = 0; idx < allLines.length;) {
    if (allLines[idx].type === "context") {
      idx += 1;
      continue;
    }
    const start = idx;
    while (idx < allLines.length && allLines[idx].type !== "context") idx += 1;
    const winStart = Math.max(0, start - contextLines);
    const winEnd = Math.min(allLines.length - 1, idx - 1 + contextLines);
    const prev = windows[windows.length - 1];
    if (prev && winStart <= prev.end + 1) prev.end = Math.max(prev.end, winEnd);
    else windows.push({ start: winStart, end: winEnd });
  }
  return windows.map((win) => {
    const lines = allLines.slice(win.start, win.end + 1);
    let baseStart = 0;
    let baseCount = 0;
    let targetStart = 0;
    let targetCount = 0;
    for (const line of lines) {
      if (line.baseLineNumber !== null) {
        if (baseStart === 0) baseStart = line.baseLineNumber;
        baseCount += 1;
      }
      if (line.targetLineNumber !== null) {
        if (targetStart === 0) targetStart = line.targetLineNumber;
        targetCount += 1;
      }
    }
    return {
      header: `@@ -${baseStart},${baseCount} +${targetStart},${targetCount} @@`,
      baseStart,
      baseCount,
      targetStart,
      targetCount,
      lines,
    };
  });
}

function toIsoOrNull(d: Date | string | null | undefined): string | null {
  if (!d) return null;
  const date = d instanceof Date ? d : new Date(d);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function resolveDurationMs(exec: TaskExecution): number | null {
  if (typeof exec.duration === "number" && Number.isFinite(exec.duration)) {
    return exec.duration;
  }
  if (exec.startTime && exec.endTime) {
    const delta =
      new Date(exec.endTime).getTime() - new Date(exec.startTime).getTime();
    if (Number.isFinite(delta)) return Math.max(0, delta);
  }
  return null;
}

/** 构造单次执行摘要（错误信息自动做凭据脱敏）。 */
export function buildExecutionSummary(
  exec: TaskExecution,
): ExecutionDiffSummaryDto {
  return {
    id: exec.id,
    taskId: exec.taskId,
    taskName: exec.taskName,
    status: exec.status,
    exitCode: typeof exec.exitCode === "number" ? exec.exitCode : null,
    durationMs: resolveDurationMs(exec),
    executorId: exec.executorId ?? null,
    executorAddress: exec.executorAddress ?? null,
    triggerType: exec.triggerType ?? null,
    taskVersion: exec.taskVersion ?? null,
    failureReason: exec.failureReason ?? null,
    startedAt: toIsoOrNull(exec.startTime),
    finishedAt: toIsoOrNull(exec.endTime),
    createdAt: toIsoOrNull(exec.createdAt) ?? new Date(0).toISOString(),
    errorMessage: exec.errorMessage
      ? sanitizeSecrets(exec.errorMessage, { maxLength: 1000 })
      : null,
  };
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
const effectiveExecutorKey = (s: ExecutionDiffSummaryDto): string | null =>
  s.executorId ?? s.executorAddress ?? null;
const isFailedStatus = (status: ExecutionStatus): boolean =>
  (FAILED_EXECUTION_STATUSES as readonly ExecutionStatus[]).includes(status);

/** 计算两次执行的核心增量与变化标记。 */
export function buildExecutionDeltas(
  base: ExecutionDiffSummaryDto,
  target: ExecutionDiffSummaryDto,
): ExecutionDiffDeltasDto {
  const hasDurations = base.durationMs !== null && target.durationMs !== null;
  const durationDeltaMs = hasDurations
    ? (target.durationMs as number) - (base.durationMs as number)
    : null;
  const hasPosBase = hasDurations && (base.durationMs as number) > 0;
  return {
    durationDeltaMs,
    durationDeltaPct: hasPosBase
      ? round2(
          ((durationDeltaMs as number) / (base.durationMs as number)) * 100,
        )
      : null,
    durationRatio: hasPosBase
      ? round2((target.durationMs as number) / (base.durationMs as number))
      : null,
    statusChanged: base.status !== target.status,
    exitCodeChanged: base.exitCode !== target.exitCode,
    executorChanged:
      effectiveExecutorKey(base) !== effectiveExecutorKey(target),
    taskVersionChanged:
      (base.taskVersion ?? null) !== (target.taskVersion ?? null),
    sameTask: base.taskId === target.taskId,
  };
}

export interface BuildSummaryBulletsInput {
  base: ExecutionDiffSummaryDto;
  target: ExecutionDiffSummaryDto;
  deltas: ExecutionDiffDeltasDto;
  paramDiffs: readonly ParamDiffEntryDto[];
  logDiff: ExecutionLogDiffDto;
  addedEntries: ReadonlyArray<{ lineNumber: number; content: string }>;
  comparedBaseLines: readonly string[];
}

function buildStatusBullet(
  base: ExecutionDiffSummaryDto,
  target: ExecutionDiffSummaryDto,
): DiffSummaryBulletDto {
  const evidence = { baseStatus: base.status, targetStatus: target.status };
  if (
    base.status === ExecutionStatus.SUCCESS &&
    isFailedStatus(target.status)
  ) {
    return {
      code: "STATUS_REGRESSION",
      category: "status",
      severity: "critical",
      zh: `执行结果发生回退：由 ${base.status} 变为 ${target.status}`,
      en: `Execution regressed from ${base.status} to ${target.status}`,
      evidence,
    };
  }
  if (
    isFailedStatus(base.status) &&
    target.status === ExecutionStatus.SUCCESS
  ) {
    return {
      code: "STATUS_RECOVERED",
      category: "status",
      severity: "info",
      zh: `执行状态已恢复：由 ${base.status} 变为 ${target.status}`,
      en: `Execution recovered from ${base.status} to ${target.status}`,
      evidence,
    };
  }
  return {
    code: "STATUS_CHANGED",
    category: "status",
    severity: "warning",
    zh: `执行状态发生变化：${base.status} → ${target.status}`,
    en: `Execution status changed: ${base.status} -> ${target.status}`,
    evidence,
  };
}

function detectNewErrorBullets(
  base: ExecutionDiffSummaryDto,
  target: ExecutionDiffSummaryDto,
  addedEntries: ReadonlyArray<{ lineNumber: number; content: string }>,
  comparedBaseLines: readonly string[],
): DiffSummaryBulletDto[] {
  const baseCorpus = [
    ...comparedBaseLines,
    ...(base.errorMessage ? [base.errorMessage] : []),
  ].join("\n");
  const candidates: Array<{ lineNumber: number | null; content: string }> = [
    ...addedEntries,
    ...(target.errorMessage
      ? [{ lineNumber: null, content: target.errorMessage }]
      : []),
  ];
  const out: DiffSummaryBulletDto[] = [];
  for (const [code, labelZh, labelEn, pattern] of ERROR_KEYWORD_RULES) {
    const hit = candidates.find((c) => pattern.test(c.content));
    if (!hit || pattern.test(baseCorpus)) continue;
    const refZh =
      hit.lineNumber !== null ? `（目标日志第 ${hit.lineNumber} 行）` : "";
    const refEn =
      hit.lineNumber !== null ? ` (target log line ${hit.lineNumber})` : "";
    out.push({
      code: `NEW_ERROR_KEYWORD_${code}`,
      category: "error_keyword",
      severity: "critical",
      zh: `目标执行新增错误特征「${labelZh}」${refZh}`,
      en: `New error signature detected in target execution: ${labelEn}${refEn}`,
      evidence: {
        keyword: code,
        lineNumber: hit.lineNumber,
        sampleLine: sanitizeSecrets(hit.content.trim(), { maxLength: 200 }),
      },
    });
  }
  return out;
}

/** 自动提炼中/英双口径结构化根因线索数组。 */
export function buildSummaryBullets(
  input: BuildSummaryBulletsInput,
): DiffSummaryBulletDto[] {
  const { base, target, deltas, paramDiffs, logDiff } = input;
  const bullets: DiffSummaryBulletDto[] = [];

  if (deltas.statusChanged) bullets.push(buildStatusBullet(base, target));

  if (deltas.exitCodeChanged) {
    const hint =
      target.exitCode !== null ? EXIT_CODE_HINTS[target.exitCode] : undefined;
    bullets.push({
      code: "EXIT_CODE_CHANGED",
      category: "exit_code",
      severity:
        target.exitCode !== null && target.exitCode !== 0 ? "critical" : "info",
      zh: `进程退出码变化：${base.exitCode ?? "null"} → ${target.exitCode ?? "null"}${hint?.[0] ?? ""}`,
      en: `Process exit code changed: ${base.exitCode ?? "null"} -> ${target.exitCode ?? "null"}${hint?.[1] ?? ""}`,
      evidence: {
        baseExitCode: base.exitCode,
        targetExitCode: target.exitCode,
      },
    });
  }

  if (deltas.executorChanged) {
    const bEx = effectiveExecutorKey(base) ?? "unknown";
    const tEx = effectiveExecutorKey(target) ?? "unknown";
    bullets.push({
      code: "EXECUTOR_CHANGED",
      category: "executor",
      severity: "warning",
      zh: `派发执行器发生切换：${bEx} → ${tEx}（建议核查目标节点环境、依赖版本与网络连通性）`,
      en: `Dispatched executor switched from ${bEx} to ${tEx} (check target node environment, dependencies, and network access)`,
      evidence: {
        baseExecutorId: base.executorId,
        baseExecutorAddress: base.executorAddress,
        targetExecutorId: target.executorId,
        targetExecutorAddress: target.executorAddress,
      },
    });
  }

  if (deltas.taskVersionChanged) {
    bullets.push({
      code: "TASK_VERSION_CHANGED",
      category: "version",
      severity: "warning",
      zh: `任务版本发生变化：${base.taskVersion ?? "未记录"} → ${target.taskVersion ?? "未记录"}`,
      en: `Task version changed: ${base.taskVersion ?? "unknown"} -> ${target.taskVersion ?? "unknown"}`,
      evidence: {
        baseVersion: base.taskVersion,
        targetVersion: target.taskVersion,
      },
    });
  }

  if (paramDiffs.length > 0) {
    const preview = paramDiffs
      .slice(0, 5)
      .map((d) => d.path)
      .join(", ");
    const redactedCount = paramDiffs.filter((d) => d.redacted).length;
    const extra = paramDiffs.length > 5 ? paramDiffs.length - 5 : 0;
    bullets.push({
      code: "PARAMS_CHANGED",
      category: "params",
      severity: "warning",
      zh: `运行参数/环境变量存在 ${paramDiffs.length} 处差异：${preview}${extra ? ` 等共 ${paramDiffs.length} 项` : ""}${redactedCount ? `（含 ${redactedCount} 项已脱敏敏感键）` : ""}`,
      en: `${paramDiffs.length} runtime parameter/env difference(s) detected: ${preview}${extra ? ` (+${extra} more)` : ""}${redactedCount ? ` (including ${redactedCount} redacted sensitive key(s))` : ""}`,
      evidence: {
        count: paramDiffs.length,
        redactedCount,
        paths: paramDiffs.slice(0, 10).map((d) => d.path),
      },
    });
  }

  if (
    deltas.durationRatio !== null &&
    base.durationMs !== null &&
    target.durationMs !== null
  ) {
    const durEv = {
      baseDurationMs: base.durationMs,
      targetDurationMs: target.durationMs,
      durationDeltaMs: deltas.durationDeltaMs,
      durationRatio: deltas.durationRatio,
    };
    if (deltas.durationRatio > 2) {
      bullets.push({
        code: "DURATION_SPIKE",
        category: "duration",
        severity: "warning",
        zh: `执行耗时暴涨 ${deltas.durationRatio}x（${base.durationMs}ms → ${target.durationMs}ms，+${deltas.durationDeltaMs}ms）`,
        en: `Execution duration spiked ${deltas.durationRatio}x (${base.durationMs}ms -> ${target.durationMs}ms, +${deltas.durationDeltaMs}ms)`,
        evidence: durEv,
      });
    } else if (
      deltas.durationRatio < 0.5 &&
      base.durationMs >= 1000 &&
      isFailedStatus(target.status)
    ) {
      bullets.push({
        code: "DURATION_FAST_FAIL",
        category: "duration",
        severity: "warning",
        zh: `耗时骤降至 ${deltas.durationRatio}x（${base.durationMs}ms → ${target.durationMs}ms），疑似在启动或前置校验阶段快速失败`,
        en: `Duration dropped sharply to ${deltas.durationRatio}x (${base.durationMs}ms -> ${target.durationMs}ms), indicating an early/fast failure`,
        evidence: durEv,
      });
    }
  }

  bullets.push(
    ...detectNewErrorBullets(
      base,
      target,
      input.addedEntries,
      input.comparedBaseLines,
    ),
  );

  if (!deltas.sameTask) {
    bullets.push({
      code: "DIFFERENT_TASKS",
      category: "logs",
      severity: "info",
      zh: `本次对比跨越两个不同任务：${base.taskName} vs ${target.taskName}`,
      en: `Comparing executions across two different tasks: ${base.taskName} vs ${target.taskName}`,
      evidence: { baseTaskId: base.taskId, targetTaskId: target.taskId },
    });
  }

  if (
    bullets.length === 0 &&
    logDiff.addedLines === 0 &&
    logDiff.removedLines === 0
  ) {
    bullets.push({
      code: "NO_SIGNIFICANT_DIFF",
      category: "logs",
      severity: "info",
      zh: "两次执行在状态、退出码、执行器、参数及归一化日志上均无显著差异",
      en: "No significant differences detected across status, exit code, executor, parameters, or normalized logs",
    });
  }

  return bullets;
}
