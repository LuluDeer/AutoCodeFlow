import { edgeConditionMatches } from "../intervention/intervention-branch.util";
import { isObject } from "../join/orchestration-shared.util";

/**
 * 编排图失败触发边（`on_failure`）与有界重规划策略纯函数（零 DI、零 IO）。
 *
 * 与运行面及干跑校验保持单一事实源：
 * - 边触发条件 `condition.triggerOn` 闭集：`'succeeded' | 'failed' | 'always'`，缺省 `'succeeded'`；
 * - 图级重规划策略 `replanPolicy: { maxReplans: 0..3, escalateOnExhausted?: boolean }`；
 * - 失败上下文脱敏摘要 `failureContext`，剥离凭据与控制字符，供兜底/重规划下游安全消费。
 */

export const EDGE_TRIGGER_MODES = ["succeeded", "failed", "always"] as const;
export type EdgeTriggerMode = (typeof EDGE_TRIGGER_MODES)[number];
export const DEFAULT_EDGE_TRIGGER_MODE: EdgeTriggerMode = "succeeded";

export const MIN_REPLANS = 0;
export const MAX_REPLANS_CAP = 3;
export const DEFAULT_MAX_REPLANS = 1;
export const MAX_ERROR_SUMMARY_LENGTH = 512;

export const FAILURE_CATEGORIES = [
  "timeout",
  "rate_limit",
  "network",
  "auth",
  "validation",
  "budget",
  "tool_error",
  "upstream_rejected",
  "runtime_error",
  "unknown",
] as const;
export type FailureCategory = (typeof FAILURE_CATEGORIES)[number];

const EDGE_TRIGGER_MODE_SET = new Set<string>(EDGE_TRIGGER_MODES);
const FAILURE_CATEGORY_SET = new Set<string>(FAILURE_CATEGORIES);

export interface ReplanPolicy {
  maxReplans: number;
  escalateOnExhausted: boolean;
}

export interface FailureContextEnvelope {
  failedNodeKey: string;
  failedNodeId: string;
  failedNodeRunId: string;
  failureCategory: FailureCategory;
  errorSummary: string;
  remainingReplans: number;
  triggeredBy: "on_failure";
}

export interface ReplanValidationIssue {
  code: string;
  path: string;
  message: string;
}

const BEARER_SECRET_RE = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const KNOWN_TOKEN_PREFIX_RE =
  /\b(?:sk|pk|rk|ghp|gho|ghu|ghs|ghr|glpat|xox[baprs]|AKIA|AIza)[A-Za-z0-9_-]{8,}\b/g;
const KEY_VALUE_SECRET_RE =
  /\b(api[_-]?key|secret|token|password|passwd|pwd|authorization|access[_-]?key|private[_-]?key)\s*([:=])\s*(?:"[^"]*"|'[^']*'|[^\s,;}\]]+)/gi;
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * 解析边条件上的 `triggerOn` 字段：
 * - 未设置或为 null/undefined ⇒ 缺省 `'succeeded'`（100% 向后兼容）；
 * - 合法闭集值 ⇒ 返回对应字面值；
 * - 非法类型或越界值 ⇒ 返回 `null`（校验报错，运行期 fail-closed）。
 */
export function parseEdgeTriggerOn(condition: unknown): EdgeTriggerMode | null {
  if (!isObject(condition)) return DEFAULT_EDGE_TRIGGER_MODE;
  const raw = condition.triggerOn;
  if (raw === undefined || raw === null) return DEFAULT_EDGE_TRIGGER_MODE;
  if (typeof raw !== "string") return null;
  const normalized = raw.trim();
  return EDGE_TRIGGER_MODE_SET.has(normalized)
    ? (normalized as EdgeTriggerMode)
    : null;
}

/**
 * 剥离边条件中的路由控制元数据键（如 `triggerOn`），仅保留参与结果匹配的业务谓词。
 */
export function stripEdgeTriggerMetadata(
  condition: unknown,
): Record<string, unknown> {
  if (!isObject(condition)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(condition)) {
    if (key === "triggerOn") continue;
    out[key] = value;
  }
  return out;
}

export function edgeMatchesTriggerState(
  triggerOn: EdgeTriggerMode,
  nodeState: string,
): boolean {
  if (triggerOn === "succeeded") return nodeState === "succeeded";
  if (triggerOn === "failed") return nodeState === "failed";
  return nodeState === "succeeded" || nodeState === "failed";
}

/**
 * 统一评估单条边在给定上游节点终态与产出下是否命中：
 * 1. 先检查 `triggerOn`（非法值一律 fail-closed 返回 false）；
 * 2. 再检查除 `triggerOn` 外的其余条件字段（失败态下允许按 `failureCategory` / `errorCode` 路由）。
 */
export function edgeMatchesNodeOutcome(
  condition: unknown,
  nodeState: string,
  result: unknown,
  failureEvalFields?: Record<string, unknown> | null,
): boolean {
  const triggerOn = parseEdgeTriggerOn(condition);
  if (!triggerOn) return false;
  if (!edgeMatchesTriggerState(triggerOn, nodeState)) return false;

  const dataCondition = stripEdgeTriggerMetadata(condition);
  if (Object.keys(dataCondition).length === 0) return true;

  if (nodeState === "failed" && isObject(failureEvalFields)) {
    const merged: Record<string, unknown> = {
      ...failureEvalFields,
      ...(isObject(result) ? result : {}),
    };
    return edgeConditionMatches(dataCondition, merged);
  }
  return edgeConditionMatches(dataCondition, result);
}

/**
 * 干跑校验边条件上的 `triggerOn` 字段。
 */
export function validateEdgeTriggerOn(
  condition: unknown,
  basePath: string,
): ReplanValidationIssue[] {
  if (!isObject(condition)) return [];
  if (condition.triggerOn === undefined || condition.triggerOn === null) {
    return [];
  }
  if (parseEdgeTriggerOn(condition) === null) {
    return [
      {
        code: "INVALID_EDGE_TRIGGER_ON",
        path: `${basePath}.triggerOn`,
        message: `非法边触发条件 triggerOn="${String(condition.triggerOn)}"，允许值：${EDGE_TRIGGER_MODES.join(", ")}`,
      },
    ];
  }
  return [];
}

/**
 * 干跑校验图级 `replanPolicy`：`maxReplans` 必须为 0..3 整数，`escalateOnExhausted` 可选布尔。
 */
export function validateReplanPolicy(
  policy: unknown,
  basePath = "spec.replanPolicy",
): ReplanValidationIssue[] {
  if (policy === undefined || policy === null) return [];
  if (!isObject(policy)) {
    return [
      {
        code: "INVALID_REPLAN_POLICY",
        path: basePath,
        message: "replanPolicy 必须是 JSON 对象",
      },
    ];
  }

  const issues: ReplanValidationIssue[] = [];
  const rawMax = policy.maxReplans;
  if (
    typeof rawMax !== "number" ||
    !Number.isInteger(rawMax) ||
    rawMax < MIN_REPLANS ||
    rawMax > MAX_REPLANS_CAP
  ) {
    issues.push({
      code: "INVALID_REPLAN_POLICY",
      path: `${basePath}.maxReplans`,
      message: `replanPolicy.maxReplans 必须是 ${MIN_REPLANS}..${MAX_REPLANS_CAP} 的整数`,
    });
  }

  const rawEscalate = policy.escalateOnExhausted;
  if (
    rawEscalate !== undefined &&
    rawEscalate !== null &&
    typeof rawEscalate !== "boolean"
  ) {
    issues.push({
      code: "INVALID_REPLAN_POLICY",
      path: `${basePath}.escalateOnExhausted`,
      message: "replanPolicy.escalateOnExhausted 必须是布尔值",
    });
  }

  return issues;
}

function parseValidReplanPolicy(raw: unknown): ReplanPolicy | null {
  if (!isObject(raw)) return null;
  const maxReplans = raw.maxReplans;
  if (
    typeof maxReplans !== "number" ||
    !Number.isInteger(maxReplans) ||
    maxReplans < MIN_REPLANS ||
    maxReplans > MAX_REPLANS_CAP
  ) {
    return null;
  }
  return {
    maxReplans,
    escalateOnExhausted: raw.escalateOnExhausted === true,
  };
}

/**
 * 运行期解析有界重规划策略：优先读取 `graph.spec.replanPolicy`，其次 `run.contextSnapshot.replanPolicy`，
 * 均缺席时使用保守默认值 `{ maxReplans: 1, escalateOnExhausted: false }`。
 */
export function resolveReplanPolicy(sources: {
  graphSpec?: unknown;
  runContext?: unknown;
}): ReplanPolicy {
  if (isObject(sources.graphSpec)) {
    const fromGraph = parseValidReplanPolicy(sources.graphSpec.replanPolicy);
    if (fromGraph) return fromGraph;
  }
  if (isObject(sources.runContext)) {
    const fromRun = parseValidReplanPolicy(sources.runContext.replanPolicy);
    if (fromRun) return fromRun;
  }
  return {
    maxReplans: DEFAULT_MAX_REPLANS,
    escalateOnExhausted: false,
  };
}

/**
 * 统计当前 run 已消耗的重规划次数（按已通过 `on_failure` 创建的节点回溯，零额外 DB 字段）。
 * 同一失败节点的扇出恢复记为 1 次重规划波次；若 `runContext` 带 `replanCount`/`usedReplans` 取较大值。
 */
export function countUsedReplans(
  nodeRuns: ReadonlyArray<{ id?: string; inputSnapshot?: unknown }>,
  runContext?: unknown,
): number {
  const failureWaves = new Set<string>();
  let fallbackCount = 0;

  for (let i = 0; i < nodeRuns.length; i++) {
    const nr = nodeRuns[i];
    if (!isObject(nr?.inputSnapshot)) continue;
    const fc = nr.inputSnapshot.failureContext;
    if (!isObject(fc) || fc.triggeredBy !== "on_failure") continue;

    const failedNodeRunId = nonEmptyString(fc.failedNodeRunId);
    if (failedNodeRunId) {
      failureWaves.add(failedNodeRunId);
    } else {
      fallbackCount += 1;
    }
  }

  let count = failureWaves.size + fallbackCount;
  if (isObject(runContext)) {
    for (const key of ["replanCount", "usedReplans"] as const) {
      const val = runContext[key];
      if (typeof val === "number" && Number.isInteger(val) && val > count) {
        count = val;
      }
    }
  }
  return count;
}

/**
 * 脱敏错误摘要：遮蔽凭据/令牌、剥离控制字符、折叠空白并截断至安全上限。
 */
export function sanitizeFailureSummary(
  raw: string,
  maxLen: number = MAX_ERROR_SUMMARY_LENGTH,
): string {
  const cleaned = raw
    .replace(CONTROL_CHARS_RE, " ")
    .replace(BEARER_SECRET_RE, "Bearer [REDACTED]")
    .replace(KNOWN_TOKEN_PREFIX_RE, "[REDACTED]")
    .replace(KEY_VALUE_SECRET_RE, "$1$2[REDACTED]")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return "Node execution failed without error details";
  if (cleaned.length <= maxLen) return cleaned;
  const keep = Math.max(1, maxLen - 3);
  return `${cleaned.slice(0, keep)}...`;
}

function extractRawErrorInfo(result: unknown): {
  explicitCategory: string | null;
  errorCode: string | null;
  rawSummary: string | null;
} {
  if (!isObject(result)) {
    return {
      explicitCategory: null,
      errorCode: null,
      rawSummary: nonEmptyString(result),
    };
  }

  const nestedError = isObject(result.error) ? result.error : null;
  const explicitCategory =
    nonEmptyString(result.failureCategory) ??
    nonEmptyString(nestedError?.category);
  const errorCode =
    nonEmptyString(result.errorCode) ??
    nonEmptyString(nestedError?.code) ??
    nonEmptyString(result.code);
  const rawSummary =
    nonEmptyString(result.errorSummary) ??
    nonEmptyString(result.errorMessage) ??
    nonEmptyString(result.message) ??
    nonEmptyString(result.reason) ??
    nonEmptyString(result.error) ??
    nonEmptyString(nestedError?.message) ??
    errorCode;

  return { explicitCategory, errorCode, rawSummary };
}

/**
 * 基于失败产出确定性归类 `failureCategory`。
 */
export function classifyFailureCategory(result: unknown): FailureCategory {
  const { explicitCategory, errorCode, rawSummary } =
    extractRawErrorInfo(result);
  if (explicitCategory) {
    const normalized = explicitCategory.toLowerCase();
    if (FAILURE_CATEGORY_SET.has(normalized)) {
      return normalized as FailureCategory;
    }
  }

  const probe = `${errorCode ?? ""} ${rawSummary ?? ""}`
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .trim();
  if (!probe) return "unknown";

  if (/\b(timeout|timed\s+out|etimedout|sla|deadline)\b/.test(probe)) {
    return "timeout";
  }
  if (/\b(rate\s+limit|429|too\s+many\s+requests|throttl\w*)\b/.test(probe)) {
    return "rate_limit";
  }
  if (
    /\b(econnrefused|econnreset|enotfound|ehostunreach|network|502|503|504|bad\s+gateway|service\s+unavailable|upstream\s+unavailable)\b/.test(
      probe,
    )
  ) {
    return "network";
  }
  if (
    /\b(401|403|unauthorized|forbidden|auth\w*|credential\w*|permission\s+denied)\b/.test(
      probe,
    )
  ) {
    return "auth";
  }
  if (/\b(budget|quota|insufficient|credit)\b/.test(probe)) {
    return "budget";
  }
  if (
    /\b(validation|invalid|schema|400|422|bad\s+request|parse\s+error)\b/.test(
      probe,
    )
  ) {
    return "validation";
  }
  if (/\b(tool|script|command|exit\s+code|nonzero)\b/.test(probe)) {
    return "tool_error";
  }
  if (/\b(reject\w*|denied|policy|blocked|veto)\b/.test(probe)) {
    return "upstream_rejected";
  }
  return "runtime_error";
}

export function extractFailureEvalFields(
  result: unknown,
): Record<string, unknown> {
  const { errorCode, rawSummary } = extractRawErrorInfo(result);
  const failureCategory = classifyFailureCategory(result);
  const errorSummary = sanitizeFailureSummary(rawSummary ?? "");
  return {
    failureCategory,
    errorSummary,
    ...(errorCode ? { errorCode } : {}),
  };
}

/**
 * 构造脱敏的 `failureContext` 信封，随 `on_failure` 路由注入兜底/重规划下游节点。
 */
export function buildSanitizedFailureContext(params: {
  failedNodeKey: string;
  failedNodeId: string;
  failedNodeRunId: string;
  result: unknown;
  remainingReplans: number;
}): FailureContextEnvelope {
  const { rawSummary } = extractRawErrorInfo(params.result);
  const failureCategory = classifyFailureCategory(params.result);
  const errorSummary = sanitizeFailureSummary(rawSummary ?? "");
  return {
    failedNodeKey: params.failedNodeKey,
    failedNodeId: params.failedNodeId,
    failedNodeRunId: params.failedNodeRunId,
    failureCategory,
    errorSummary,
    remainingReplans: Math.max(0, Math.floor(params.remainingReplans)),
    triggeredBy: "on_failure",
  };
}
