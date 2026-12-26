import { RuntimeSecretScrubber } from "../../../common/utils/runtime-secret-scrubber.util";
import {
  ExecutionFailureReason,
  ExecutionStatus,
} from "../entities/task-execution.entity";
import type {
  ExecutionTriageBaselineDiffDto,
  ExecutionTriageFingerprintDto,
  ExecutionTriageKnowledgeItemDto,
  ExecutionTriageParamKeysDeltaDto,
  ExecutionTriageRecurrenceDto,
  ExecutionTriageResponseDto,
  ExecutionTriageSuggestedActionDto,
  TriageActionPriority,
  TriageFailureCategory,
} from "./dto/execution-triage.dto";

/** 错误日志尾保留最大行数。 */
export const TRIAGE_ERROR_LOG_TAIL_LIMIT = 20;

/** 特征行最大字符长度（脱敏后截断）。 */
export const TRIAGE_SIGNATURE_LINE_MAX_CHARS = 300;

/** 单条日志尾最大字符长度（脱敏后截断）。 */
export const TRIAGE_LOG_LINE_MAX_CHARS = 500;

/** 排障启动 Prompt 最大字符长度（低于工作台 4000 字符硬上限）。 */
export const TRIAGE_LAUNCH_PROMPT_MAX_CHARS = 3800;

/** 故障分类正则规则表（严格按优先级从最具根因指向性到通用错误排列）。 */
const CATEGORY_PATTERNS: ReadonlyArray<{
  readonly category: Exclude<TriageFailureCategory, "unknown">;
  readonly pattern: RegExp;
}> = [
  {
    category: "oom",
    pattern:
      /\b(?:out of memory|oom[- ]?kill(?:ed)?|cannot allocate memory|memoryerror|javascript heap out of memory|allocation failed|fatal error:[^\n]*heap|sigkill[^\n]*memory|exit(?:ed)?(?: with)? (?:code|status)\s*137)\b|内存不足|内存溢出/i,
  },
  {
    category: "dns",
    pattern:
      /\b(?:enotfound|eai_again|eai_noname|getaddrinfo|name or service not known|temporary failure in name resolution|could not resolve host|dns(?: resolution)?(?: failed| error| timeout)?|nxdomain|no such host)\b|域名解析失败|无法解析主机/i,
  },
  {
    category: "network",
    pattern:
      /\b(?:econnrefused|econnreset|ehostunreach|enetunreach|epipe|socket hang up|connection refused|connection reset|network is unreachable|bad gateway|http\s*50[234]\b|status(?:\s+code)?\s*[:=]?\s*50[234]\b|service unavailable|gateway timeout|fetch failed|ssl handshake|tls handshake|cert_has_expired|unable_to_verify_leaf_signature)\b|连接被拒绝|网络不可达|连接重置/i,
  },
  {
    category: "auth",
    pattern:
      /\b(?:http\s*401\b|status(?:\s+code)?\s*[:=]?\s*401\b|\b401\s+unauthorized\b|\bunauthorized\b|authentication failed|invalid[_ -]?(?:token|credentials?|api[_ -]?key|signature)|token expired|jwt expired|expired token|bad credentials|auth(?:entication)? error)\b|未授权|认证失败|凭据无效|令牌已过期/i,
  },
  {
    category: "permission",
    pattern:
      /\b(?:http\s*403\b|status(?:\s+code)?\s*[:=]?\s*403\b|\b403\s+forbidden\b|\bforbidden\b|permission denied|access denied|eacces|eperm|operation not permitted|insufficient permissions?|not authorized)\b|权限不足|无权访问|拒绝访问/i,
  },
  {
    category: "timeout",
    pattern:
      /\b(?:etimedout|timed?\s*out|deadline exceeded|context deadline exceeded|timeout(?:error|exception)?|read timeout|connect timeout|socket timeout|exit(?:ed)?(?: with)? (?:code|status)\s*124)\b|执行超时|已超时|请求超时/i,
  },
  {
    category: "syntax",
    pattern:
      /\b(?:syntaxerror|indentationerror|taberror|unexpected token|unexpected end of (?:json )?input|parse error|parsing error|invalid syntax|compileerror|syntax error)\b|语法错误/i,
  },
  {
    category: "runtime",
    pattern:
      /\b(?:typeerror|referenceerror|rangeerror|valueerror|keyerror|attributeerror|indexerror|nameerror|importerror|modulenotfounderror|no module named|cannot find module|runtimeerror|zerodivisionerror|filenotfounderror|enoent|nullpointerexception|unhandled(?:promiserejection| error)|traceback \(most recent call last\)|panic:|segmentation fault|sigsegv|fatal error|assertionerror|exception|error:)\b|脚本错误|运行异常/i,
  },
];

const GENERIC_ERROR_LINE_RE =
  /\b(?:error|exception|fatal|failed|failure|traceback|panic|killed|refused|denied|timeout|timed out|unauthorized|forbidden|enotfound|econnrefused|eacces|eperm|oom)\b|错误|异常|失败|超时|拒绝|权限不足|未授权/i;

const CATEGORY_PATTERN_MAP: ReadonlyMap<TriageFailureCategory, RegExp> =
  new Map(CATEGORY_PATTERNS.map((item) => [item.category, item.pattern]));

const CATEGORY_SEARCH_KEYWORDS: Readonly<
  Record<TriageFailureCategory, string>
> = {
  oom: "OOM 内存溢出 137",
  timeout: "timeout 超时 124",
  permission: "403 permission EACCES 权限",
  network: "ECONNREFUSED network 连接失败",
  dns: "DNS ENOTFOUND 域名解析",
  auth: "401 unauthorized 凭据 认证",
  syntax: "SyntaxError 语法错误",
  runtime: "runtime exception 脚本异常",
  unknown: "执行失败 排障",
};

const CATEGORY_LABELS_ZH: Readonly<Record<TriageFailureCategory, string>> = {
  oom: "内存溢出 (OOM / 137)",
  timeout: "执行超时 (Timeout / 124)",
  permission: "权限拒绝 (Permission / 403)",
  network: "网络连接异常 (Network / ECONNREFUSED)",
  dns: "域名解析失败 (DNS / ENOTFOUND)",
  auth: "认证与凭据失败 (Auth / 401)",
  syntax: "代码或配置语法错误 (Syntax)",
  runtime: "脚本运行时异常 (Runtime)",
  unknown: "未归类异常 (Unknown)",
};

const PRIORITY_ORDER: Readonly<Record<TriageActionPriority, number>> = {
  high: 0,
  medium: 1,
  low: 2,
};

/** 故障指纹分类输入。 */
export interface ClassifyTriageFailureInput {
  exitCode?: number | null;
  status?: ExecutionStatus | string | null;
  failureReason?: ExecutionFailureReason | string | null;
  errorMessage?: string | null;
  logLines?: readonly string[];
  dynamicSecrets?: Iterable<string | null | undefined>;
}

/** 构造已登记动态机密（如有）的运行期擦除器。 */
export function createTriageScrubber(
  dynamicSecrets?: Iterable<string | null | undefined>,
): RuntimeSecretScrubber {
  const scrubber = new RuntimeSecretScrubber();
  if (dynamicSecrets) {
    scrubber.rememberMany(dynamicSecrets);
  }
  return scrubber;
}

/**
 * 确定性故障指纹分类 + 脱敏错误日志尾提取。
 *
 * 1. 先按原始错误文本与退出码判定故障类别（确保不会被脱敏占位符掩盖根因信号）；
 * 2. 再用 `RuntimeSecretScrubber` 对 `signatureLine` 与 `errorLogTail` 逐行兜底擦除，
 *    绝不向前端或 Prompt 外泄 Bearer / API Key / URL 密码等敏感片段。
 */
export function buildTriageFingerprint(
  input: ClassifyTriageFailureInput,
): ExecutionTriageFingerprintDto {
  const exitCode =
    typeof input.exitCode === "number" && Number.isFinite(input.exitCode)
      ? Math.trunc(input.exitCode)
      : null;

  const rawLines = normalizeNonEmptyLines(input.logLines);
  const rawErrorLines = normalizeNonEmptyLines(
    typeof input.errorMessage === "string"
      ? input.errorMessage.split(/\r?\n/)
      : [],
  );

  const combinedText = [...rawErrorLines, ...rawLines.slice(-80)].join("\n");
  const failureCategory = classifyFailureCategory({
    exitCode,
    status: input.status ?? null,
    failureReason: input.failureReason ?? null,
    combinedText,
  });

  const scrubber = createTriageScrubber(input.dynamicSecrets);
  const tailSource =
    rawLines.length > 0
      ? rawLines.slice(-TRIAGE_ERROR_LOG_TAIL_LIMIT)
      : rawErrorLines.slice(-TRIAGE_ERROR_LOG_TAIL_LIMIT);

  const errorLogTail = tailSource.map((line) =>
    scrubber.scrub(line, {
      preserveDigests: true,
      maxLength: TRIAGE_LOG_LINE_MAX_CHARS,
    }),
  );

  const rawSignature = pickSignatureLine(
    failureCategory,
    rawErrorLines,
    rawLines,
  );
  const signatureLine = rawSignature
    ? scrubber.scrub(rawSignature, {
        preserveDigests: true,
        maxLength: TRIAGE_SIGNATURE_LINE_MAX_CHARS,
      })
    : null;

  return {
    failureCategory,
    exitCode,
    signatureLine,
    errorLogTail,
  };
}

/** 纯函数：基于退出码、状态、失败原因与文本确定故障类别。 */
export function classifyFailureCategory(input: {
  exitCode: number | null;
  status: string | null;
  failureReason: string | null;
  combinedText: string;
}): TriageFailureCategory {
  if (input.exitCode === 137) return "oom";
  if (input.exitCode === 124) return "timeout";
  if (
    input.status === ExecutionStatus.TIMEOUT ||
    input.failureReason === ExecutionFailureReason.TIMEOUT
  ) {
    return "timeout";
  }

  const text = input.combinedText;
  if (text) {
    for (const rule of CATEGORY_PATTERNS) {
      if (rule.pattern.test(text)) {
        return rule.category;
      }
    }
  }

  if (
    input.failureReason === ExecutionFailureReason.SCRIPT_ERROR ||
    input.failureReason === ExecutionFailureReason.PACKAGE_FETCH_FAILED
  ) {
    return "runtime";
  }
  if (input.exitCode !== null && input.exitCode !== 0) {
    return "runtime";
  }
  return "unknown";
}

function normalizeNonEmptyLines(lines?: readonly string[]): string[] {
  if (!lines || lines.length === 0) return [];
  const out: string[] = [];
  for (const raw of lines) {
    if (typeof raw !== "string") continue;
    const cleaned = raw.replace(/\r$/, "").trimEnd();
    if (cleaned.trim().length > 0) {
      out.push(cleaned);
    }
  }
  return out;
}

function pickSignatureLine(
  category: TriageFailureCategory,
  errorLines: readonly string[],
  logLines: readonly string[],
): string | null {
  const recentLogs = logLines.slice(-60);
  const candidates = [...recentLogs, ...errorLines];
  if (candidates.length === 0) return null;

  const categoryPattern = CATEGORY_PATTERN_MAP.get(category);
  if (categoryPattern) {
    for (let i = candidates.length - 1; i >= 0; i -= 1) {
      if (categoryPattern.test(candidates[i])) {
        return candidates[i].trim();
      }
    }
  }

  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    if (GENERIC_ERROR_LINE_RE.test(candidates[i])) {
      return candidates[i].trim();
    }
  }

  if (errorLines.length > 0) {
    return errorLines[0].trim();
  }
  return recentLogs[recentLogs.length - 1]?.trim() ?? null;
}

/** 参与基线对比的最小执行快照形状。 */
export interface BaselineExecutionSnapshot {
  id: string;
  taskVersion?: string | null;
  resolvedPackageVersion?: string | null;
  executorId?: string | null;
  executorAddress?: string | null;
  params?: Record<string, unknown> | null;
  duration?: number | null;
}

/** 规范化任意 JSON 值为稳定字符串，用于参数值变更比对（不输出原值）。 */
function stableSerialize(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSerialize(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableSerialize(obj[k])}`)
    .join(",")}}`;
}

/** 对比两次执行的参数顶层键名差异（绝不回显参数值）。 */
export function computeParamKeysDelta(
  baselineParams: Record<string, unknown> | null | undefined,
  currentParams: Record<string, unknown> | null | undefined,
): ExecutionTriageParamKeysDeltaDto {
  const base =
    baselineParams && typeof baselineParams === "object" ? baselineParams : {};
  const curr =
    currentParams && typeof currentParams === "object" ? currentParams : {};

  const baseKeys = new Set(Object.keys(base));
  const currKeys = new Set(Object.keys(curr));

  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];

  for (const key of currKeys) {
    if (!baseKeys.has(key)) {
      added.push(key);
    } else if (stableSerialize(base[key]) !== stableSerialize(curr[key])) {
      changed.push(key);
    }
  }
  for (const key of baseKeys) {
    if (!currKeys.has(key)) {
      removed.push(key);
    }
  }

  added.sort();
  removed.sort();
  changed.sort();
  return { added, removed, changed };
}

/** 计算当前执行相对最近一次成功执行的基线差异摘要。 */
export function computeBaselineDiff(
  current: BaselineExecutionSnapshot,
  lastSuccess: BaselineExecutionSnapshot | null,
): ExecutionTriageBaselineDiffDto {
  if (!lastSuccess) {
    return {
      lastSuccessExecutionId: null,
      versionChanged: false,
      executorChanged: false,
      paramKeysDelta: { added: [], removed: [], changed: [] },
      durationDeltaMs: null,
    };
  }

  const currentVersion =
    current.taskVersion ?? current.resolvedPackageVersion ?? null;
  const baselineVersion =
    lastSuccess.taskVersion ?? lastSuccess.resolvedPackageVersion ?? null;
  const versionChanged =
    (currentVersion !== null || baselineVersion !== null) &&
    currentVersion !== baselineVersion;

  const currentExecutor = current.executorId ?? current.executorAddress ?? null;
  const baselineExecutor =
    lastSuccess.executorId ?? lastSuccess.executorAddress ?? null;
  const executorChanged =
    (currentExecutor !== null || baselineExecutor !== null) &&
    currentExecutor !== baselineExecutor;

  const durationDeltaMs =
    typeof current.duration === "number" &&
    Number.isFinite(current.duration) &&
    typeof lastSuccess.duration === "number" &&
    Number.isFinite(lastSuccess.duration)
      ? Math.round(current.duration - lastSuccess.duration)
      : null;

  return {
    lastSuccessExecutionId: lastSuccess.id,
    versionChanged,
    executorChanged,
    paramKeysDelta: computeParamKeysDelta(lastSuccess.params, current.params),
    durationDeltaMs,
  };
}

/** 构造用于企业知识库与历史复盘检索的安全关键词（已去噪并脱敏）。 */
export function buildTriageSearchQuery(input: {
  taskName: string;
  failureCategory: TriageFailureCategory;
  signatureLine: string | null;
}): { query: string; tokens: string[] } {
  const scrubber = new RuntimeSecretScrubber();
  const safeTaskName = scrubber.scrub(input.taskName, { maxLength: 60 }).trim();
  const categoryTerms = CATEGORY_SEARCH_KEYWORDS[input.failureCategory];
  const safeSig = input.signatureLine
    ? scrubber
        .scrub(input.signatureLine, { maxLength: 160 })
        .replace(
          /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
          " ",
        )
        .replace(/\b0x[0-9a-f]+\b/gi, " ")
        .replace(
          /\b\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g,
          " ",
        )
        .replace(/\[REDACTED(?:_[A-Z0-9]+)?\]/g, " ")
    : "";

  const rawSegments = [safeTaskName, categoryTerms, safeSig]
    .filter((s) => s.length > 0)
    .join(" ");

  const tokenSet = new Set<string>();
  const rawTokens = rawSegments.match(
    /[A-Za-z0-9_.-]{3,}|[\u4e00-\u9fa5]{2,}/g,
  );
  if (rawTokens) {
    for (const token of rawTokens) {
      const normalized = token.trim();
      if (normalized.length < 2) continue;
      if (
        /^\d+$/.test(normalized) &&
        normalized !== "137" &&
        normalized !== "124" &&
        normalized !== "401" &&
        normalized !== "403"
      ) {
        continue;
      }
      tokenSet.add(normalized);
      if (tokenSet.size >= 8) break;
    }
  }

  const tokens = Array.from(tokenSet);
  const query = (tokens.join(" ") || safeTaskName || categoryTerms).slice(
    0,
    160,
  );
  return { query, tokens };
}

/** 转义 SQL ILIKE 通配符（与 kb-retrieval 同口径）。 */
export function escapeSqlLikePattern(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

/** 确定性可行动修复建议生成器。 */
export function buildSuggestedActions(input: {
  taskId: string;
  executionId: string;
  executorId?: string | null;
  fingerprint: ExecutionTriageFingerprintDto;
  recurrence: ExecutionTriageRecurrenceDto;
  baselineDiff: ExecutionTriageBaselineDiffDto;
  relatedKnowledge: readonly ExecutionTriageKnowledgeItemDto[];
}): ExecutionTriageSuggestedActionDto[] {
  const {
    taskId,
    executionId,
    executorId,
    fingerprint,
    recurrence,
    baselineDiff,
    relatedKnowledge,
  } = input;
  const actions: ExecutionTriageSuggestedActionDto[] = [];
  const taskLink = `/tasks/${encodeURIComponent(taskId)}`;
  const execLink = `/tasks/${encodeURIComponent(taskId)}/executions/${encodeURIComponent(executionId)}`;
  const executorLink = executorId
    ? `/executors/${encodeURIComponent(executorId)}`
    : "/executors";

  if (baselineDiff.versionChanged) {
    actions.push({
      kind: "rollback_version",
      title: "回滚到最近一次成功版本",
      description:
        "检测到任务版本或依赖包版本较最近一次成功执行发生变化，建议优先比对变更并回滚到稳定版本。",
      priority: "high",
      deepLink: taskLink,
    });
  } else if (fingerprint.failureCategory === "syntax") {
    actions.push({
      kind: "rollback_version",
      title: "检查脚本语法或回滚历史版本",
      description:
        "故障指纹命中语法解析错误（Syntax），请核对最近一次脚本/配置修改或回滚至上一稳定版本。",
      priority: "high",
      deepLink: taskLink,
    });
  }

  if (
    fingerprint.failureCategory === "auth" ||
    fingerprint.failureCategory === "permission"
  ) {
    const isAuth = fingerprint.failureCategory === "auth";
    actions.push({
      kind: "check_credentials",
      title: isAuth ? "检查任务凭据与令牌有效期" : "检查目标资源访问权限",
      description: isAuth
        ? "检测到认证失败（401 / Token 失效），请核对任务关联密钥、OAuth 令牌或上游 API Key 是否过期或已轮换。"
        : "检测到权限拒绝（403 / EACCES），请核对执行账号对目标文件、接口或项目的访问授权范围。",
      priority: "high",
      deepLink: "/me/credentials",
    });
  }

  if (
    fingerprint.failureCategory === "oom" ||
    fingerprint.failureCategory === "network" ||
    fingerprint.failureCategory === "dns" ||
    fingerprint.failureCategory === "timeout" ||
    baselineDiff.executorChanged
  ) {
    let title = "检查承载执行器状态与环境";
    let description =
      "检测到本次执行切换了执行器或命中运行环境类故障，请检查目标执行器资源负载、网络策略与运行时依赖。";
    if (fingerprint.failureCategory === "oom") {
      title = "检查执行器内存配额与峰值占用";
      description =
        "进程命中 OOM（退出码 137 或内存耗尽），请检查执行器可用内存、批处理分片大小或调高容器内存限制。";
    } else if (fingerprint.failureCategory === "dns") {
      title = "检查执行器 DNS 解析与目标域名";
      description =
        "执行器无法解析目标主机（ENOTFOUND / DNS），请核对目标域名配置、内网 DNS 服务器及执行器网络出口策略。";
    } else if (fingerprint.failureCategory === "network") {
      title = "检查执行器网络连通性与下游服务";
      description =
        "检测到连接被拒绝或网络中断（ECONNREFUSED / 5xx），请排查执行器网络策略、白名单及目标上游健康状态。";
    } else if (fingerprint.failureCategory === "timeout") {
      title = "检查执行器耗时瓶颈与超时阈值";
      description =
        "执行命中超时（退出码 124 / Timeout），请结合耗时增量评估上游慢查询、锁等待或适当调大任务超时配置。";
    } else if (baselineDiff.executorChanged) {
      title = "核对新旧执行器环境差异";
      description =
        "本次执行调度到了与最近成功基线不同的执行器，请核对两台执行器的系统依赖、网络出口与本地环境变量。";
    }
    actions.push({
      kind: "check_executor",
      title,
      description,
      priority: "high",
      deepLink: executorLink,
    });
  }

  if (relatedKnowledge.length > 0) {
    const top = relatedKnowledge[0];
    actions.push({
      kind: "view_knowledge",
      title: `查看相关${top.source === "postmortem" ? "故障复盘" : "知识库文档"}：${top.title}`,
      description: `已匹配 ${relatedKnowledge.length} 条相关排障资料，建议优先参考「${top.title}」中的根因与处置步骤。`,
      priority: top.source === "postmortem" ? "high" : "medium",
      deepLink: top.deepLink,
    });
  }

  const isTransient =
    fingerprint.failureCategory === "network" ||
    fingerprint.failureCategory === "dns" ||
    fingerprint.failureCategory === "timeout";
  const retryPriority: TriageActionPriority =
    isTransient && recurrence.consecutiveFailures < 3 ? "medium" : "low";
  const retryDescription =
    recurrence.consecutiveFailures >= 3
      ? `该任务已连续失败 ${recurrence.consecutiveFailures} 次，建议先完成上述根因修复后再触发重试，避免放大失败风暴。`
      : isTransient
        ? "该故障可能由上游抖动或瞬时网络超时引起，确认下游恢复后可安全重试本次执行。"
        : "完成参数、凭据或代码修正后，可直接重跑以验证修复效果。";
  actions.push({
    kind: "retry_execution",
    title: "验证修复后重试执行",
    description: retryDescription,
    priority: retryPriority,
    deepLink: execLink,
  });

  return actions.sort(
    (a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority],
  );
}

/** 构造数字员工排障会话标题（安全截断）。 */
export function buildTriageSessionTitle(
  employeeName: string,
  taskName: string,
  failureCategory: TriageFailureCategory,
): string {
  const scrubber = new RuntimeSecretScrubber();
  const safeTask = scrubber.scrub(taskName, { maxLength: 48 }).trim();
  const raw = `${employeeName} · 排障 ${safeTask} (${failureCategory})`;
  return raw.length > 120 ? raw.slice(0, 120) : raw;
}

/** 构造经 RuntimeSecretScrubber 全面脱敏的工作台排障证据 Prompt。 */
export function buildTriageLaunchPrompt(input: {
  taskName: string;
  taskId: string;
  runtime: string;
  currentVersion?: string | null;
  executorAddress?: string | null;
  triage: ExecutionTriageResponseDto;
  extraNote?: string | null;
}): string {
  const scrubber = new RuntimeSecretScrubber();
  const { triage } = input;
  const { fingerprint, recurrence, baselineDiff, relatedKnowledge } = triage;
  const categoryLabel = CATEGORY_LABELS_ZH[fingerprint.failureCategory];

  const paramSummaryParts: string[] = [];
  if (baselineDiff.paramKeysDelta.added.length > 0) {
    paramSummaryParts.push(
      `新增键: ${baselineDiff.paramKeysDelta.added.join(", ")}`,
    );
  }
  if (baselineDiff.paramKeysDelta.removed.length > 0) {
    paramSummaryParts.push(
      `移除键: ${baselineDiff.paramKeysDelta.removed.join(", ")}`,
    );
  }
  if (baselineDiff.paramKeysDelta.changed.length > 0) {
    paramSummaryParts.push(
      `变更键: ${baselineDiff.paramKeysDelta.changed.join(", ")}`,
    );
  }
  const paramSummary =
    paramSummaryParts.length > 0 ? paramSummaryParts.join("；") : "无变化";

  const lines: string[] = [
    `请协助排查自动化任务执行异常：`,
    `- 任务：${input.taskName} (taskId=${input.taskId}, runtime=${input.runtime}, version=${input.currentVersion ?? "unknown"})`,
    `- 执行：executionId=${triage.executionId}, status=${triage.status}, exitCode=${fingerprint.exitCode ?? "null"}, executor=${input.executorAddress ?? "unknown"}`,
    `- 故障指纹：${categoryLabel}`,
    `- 特征行：${fingerprint.signatureLine ?? "无明显特征行"}`,
    `- 复发态势：连续失败 ${recurrence.consecutiveFailures} 次，近 24h 失败 ${recurrence.failuresLast24h} 次，最近成功时间 ${recurrence.lastSuccessAt ?? "无记录"}`,
    `- 基线变更（对照最近成功 ${baselineDiff.lastSuccessExecutionId ?? "无"}）：版本变更=${baselineDiff.versionChanged ? "是" : "否"}，执行器变更=${baselineDiff.executorChanged ? "是" : "否"}，参数键差异=${paramSummary}，耗时增量=${baselineDiff.durationDeltaMs !== null ? `${baselineDiff.durationDeltaMs}ms` : "未知"}`,
  ];

  if (relatedKnowledge.length > 0) {
    lines.push("- 相关知识库/历史复盘参考：");
    for (const item of relatedKnowledge) {
      lines.push(
        `  * [${item.source === "postmortem" ? "复盘" : "知识库"}] ${item.title} (${item.deepLink})`,
      );
    }
  }

  if (fingerprint.errorLogTail.length > 0) {
    lines.push("- 脱敏错误日志尾：");
    lines.push("```text");
    lines.push(...fingerprint.errorLogTail.slice(-15));
    lines.push("```");
  }

  const trimmedNote =
    typeof input.extraNote === "string" ? input.extraNote.trim() : "";
  if (trimmedNote) {
    lines.push(`- 操作员补充说明：${trimmedNote}`);
  }

  lines.push(
    "请先给出最可能的根因排序，对照上述基线变更与历史案例说明验证步骤，并提出最小风险的修复方案。",
  );

  return scrubber.scrub(lines.join("\n"), {
    preserveDigests: true,
    maxLength: TRIAGE_LAUNCH_PROMPT_MAX_CHARS,
  });
}
