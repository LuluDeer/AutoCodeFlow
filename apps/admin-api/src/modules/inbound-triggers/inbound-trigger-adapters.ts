import { createHash, createHmac, timingSafeEqual } from "crypto";

import type {
  InboundTriggerMatchRule,
  InboundTriggerSourceType,
} from "./inbound-trigger.types";

/**
 * W45-6（F6）：企业级入站事件验签适配器、规则引擎与模板渲染（纯函数集）。
 *
 * 安全基线：
 *  1. 全部签名/令牌比对强制经由 `crypto.timingSafeEqual`，绝不做普通 `===` 比较；
 *  2. 任意长度共享令牌先经 SHA-256 归一定长再恒时比较，消除长度时序侧信道；
 *  3. 路径取值器严格禁止 `__proto__` / `constructor` / `prototype` 与继承属性访问，防原型污染；
 *  4. 正则规则做长度上限 + 嵌套量词 ReDoS 预检 + 输入长度截断；
 *  5. 模板渲染单遍替换且只开放 `{{payload}}` / `{{payload.*}}` 命名空间，无二次模板注入风险。
 */

const FORBIDDEN_PATH_SEGMENTS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);

const MAX_PATH_LENGTH = 160;
const MAX_PATH_DEPTH = 16;
const MAX_REGEX_PATTERN_LENGTH = 256;
const MAX_REGEX_INPUT_LENGTH = 4096;
const MAX_RENDERED_VALUE_LENGTH = 2000;
const MAX_RENDERED_WHOLE_PAYLOAD_LENGTH = 4096;
const MAX_DELIVERY_ID_LENGTH = 128;
const MAX_DEDUP_KEY_LENGTH = 200;

/** 粗粒度嵌套量词预检，拦截典型的指数级回溯 ReDoS 表达式（如 `(a+)+`、`(.*a){10}`）。 */
const NESTED_QUANTIFIER_RE =
  /\([^()]*[+*][^()]*\)\s*[+*?]|\([^()]*\{\d+,\d*\}[^()]*\)\s*[+*?{]/;

export interface InboundAdapterInput {
  rawBody?: Buffer;
  headers: Record<string, string | string[] | undefined>;
  payload: unknown;
  secret: string;
}

export interface InboundAdapterResult {
  verified: boolean;
  failureReason?: string;
  deliveryId: string | null;
  defaultDedupKey: string | null;
  eventType: string | null;
}

export interface MatchRuleEvaluationItem {
  rule: InboundTriggerMatchRule;
  matched: boolean;
  actualPreview: string | null;
}

export interface MatchEvaluationResult {
  matched: boolean;
  results: MatchRuleEvaluationItem[];
}

// ── 恒时比较与签名验签 ────────────────────────────────────────────────────

/**
 * 恒时字符串比较：
 * 先对双方做 SHA-256（定长 32 字节）执行 `timingSafeEqual`，避免任意长度密钥因长度
 * 短路泄露长度信息；哈希相等且原始字节长度一致时，再对原始字节执行 `timingSafeEqual`。
 */
export function safeStringEqual(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const hashA = createHash("sha256").update(provided, "utf8").digest();
  const hashB = createHash("sha256").update(expected, "utf8").digest();
  const hashMatch = timingSafeEqual(hashA, hashB);
  const bufA = Buffer.from(provided, "utf8");
  const bufB = Buffer.from(expected, "utf8");
  if (!hashMatch || bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * 验证 `sha256=<64-hex>` 格式的 HMAC-SHA256 原始字节签名。
 * 缺 `rawBody` / 缺签名 / 格式错误一律 fail-closed。
 */
export function verifyHmacSha256Signature(
  rawBody: Buffer | undefined,
  secret: string,
  signatureHeader: string | undefined,
): { valid: boolean; reason?: string } {
  if (!secret) {
    return { valid: false, reason: "empty_secret" };
  }
  if (!signatureHeader) {
    return { valid: false, reason: "missing_signature" };
  }
  if (!rawBody) {
    return { valid: false, reason: "no_raw_body" };
  }
  const match = /^sha256=([0-9a-fA-F]{64})$/.exec(signatureHeader.trim());
  if (!match) {
    return { valid: false, reason: "malformed_signature" };
  }
  const providedBuf = Buffer.from(match[1].toLowerCase(), "hex");
  const expectedBuf = createHmac("sha256", secret).update(rawBody).digest();
  if (providedBuf.length !== expectedBuf.length) {
    return { valid: false, reason: "signature_mismatch" };
  }
  const valid = timingSafeEqual(providedBuf, expectedBuf);
  return valid
    ? { valid: true }
    : { valid: false, reason: "signature_mismatch" };
}

/** 大小写无关读取单个请求头（数组取首项并 trim）。 */
export function readHeaderValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== target) continue;
    const raw = Array.isArray(value) ? value[0] : value;
    if (typeof raw !== "string") return undefined;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

function truncateNullable(
  value: string | undefined | null,
  maxLen: number,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

function extractBearerToken(authorization: string | undefined): string | null {
  if (!authorization) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  if (!match) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

function toPrimitiveString(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return String(value);
  return null;
}

/**
 * Alertmanager 默认去重键提取：
 * 优先 `groupKey`，其次 `commonLabels.alertname`，兜底首条告警 `alerts[0].labels.alertname`。
 */
export function extractAlertmanagerDefaultDedupKey(
  payload: unknown,
): string | null {
  const candidates = [
    getSafePathValue(payload, "groupKey"),
    getSafePathValue(payload, "commonLabels.alertname"),
    getSafePathValue(payload, "alerts.0.labels.alertname"),
  ];
  for (const candidate of candidates) {
    const str = toPrimitiveString(candidate);
    if (str && str.trim().length > 0) {
      return str.trim().slice(0, MAX_DEDUP_KEY_LENGTH);
    }
  }
  return null;
}

/**
 * 按事件源类型执行恒时验签并抽取投递 ID、事件类型与默认去重键。
 */
export function verifyAndExtractInboundEvent(
  sourceType: InboundTriggerSourceType,
  input: InboundAdapterInput,
): InboundAdapterResult {
  const { rawBody, headers, payload, secret } = input;

  if (!secret) {
    return {
      verified: false,
      failureReason: "empty_secret",
      deliveryId: null,
      defaultDedupKey: null,
      eventType: null,
    };
  }

  switch (sourceType) {
    case "github": {
      const sig = readHeaderValue(headers, "x-hub-signature-256");
      const check = verifyHmacSha256Signature(rawBody, secret, sig);
      return {
        verified: check.valid,
        failureReason: check.reason,
        deliveryId: truncateNullable(
          readHeaderValue(headers, "x-github-delivery"),
          MAX_DELIVERY_ID_LENGTH,
        ),
        defaultDedupKey: null,
        eventType: truncateNullable(
          readHeaderValue(headers, "x-github-event"),
          64,
        ),
      };
    }

    case "gitlab": {
      const token = readHeaderValue(headers, "x-gitlab-token");
      const valid = token ? safeStringEqual(token, secret) : false;
      return {
        verified: valid,
        failureReason: valid
          ? undefined
          : token
            ? "token_mismatch"
            : "missing_gitlab_token",
        deliveryId: truncateNullable(
          readHeaderValue(headers, "x-gitlab-event-uuid"),
          MAX_DELIVERY_ID_LENGTH,
        ),
        defaultDedupKey: null,
        eventType: truncateNullable(
          readHeaderValue(headers, "x-gitlab-event"),
          64,
        ),
      };
    }

    case "alertmanager": {
      const sig = readHeaderValue(headers, "x-acf-signature");
      const bearer = extractBearerToken(
        readHeaderValue(headers, "authorization"),
      );
      let verified = false;
      let failureReason: string | undefined;

      if (sig !== undefined) {
        // 显式携带签名头时严格按 HMAC 验签，不降级到 Bearer。
        const check = verifyHmacSha256Signature(rawBody, secret, sig);
        verified = check.valid;
        failureReason = check.reason;
      } else if (bearer !== null) {
        verified = safeStringEqual(bearer, secret);
        failureReason = verified ? undefined : "bearer_mismatch";
      } else {
        verified = false;
        failureReason = "missing_auth";
      }

      const statusRaw = toPrimitiveString(getSafePathValue(payload, "status"));
      return {
        verified,
        failureReason,
        deliveryId: truncateNullable(
          readHeaderValue(headers, "x-acf-delivery-id"),
          MAX_DELIVERY_ID_LENGTH,
        ),
        defaultDedupKey: extractAlertmanagerDefaultDedupKey(payload),
        eventType: truncateNullable(statusRaw, 64),
      };
    }

    case "hmac_generic": {
      const sig = readHeaderValue(headers, "x-acf-signature");
      const check = verifyHmacSha256Signature(rawBody, secret, sig);
      return {
        verified: check.valid,
        failureReason: check.reason,
        deliveryId: truncateNullable(
          readHeaderValue(headers, "x-acf-delivery-id"),
          MAX_DELIVERY_ID_LENGTH,
        ),
        defaultDedupKey: null,
        eventType: truncateNullable(
          readHeaderValue(headers, "x-acf-event-type"),
          64,
        ),
      };
    }
  }
}

// ── 安全路径访问器（防原型污染） ──────────────────────────────────────────

/**
 * 将 `a.b[0].c` / `a.b.0.c` 规范化为安全路径段数组；发现越界或原型链保留字返回 null。
 */
export function parseSafePathSegments(rawPath: string): string[] | null {
  if (typeof rawPath !== "string") return null;
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > MAX_PATH_LENGTH) return null;

  // 支持 `alerts[0].labels.severity` -> `alerts.0.labels.severity`
  const normalized = trimmed.replace(/\[(\d+)\]/g, ".$1").replace(/^\./, "");
  if (!normalized) return null;

  const segments = normalized.split(".");
  if (segments.length === 0 || segments.length > MAX_PATH_DEPTH) {
    return null;
  }

  for (const seg of segments) {
    if (!seg || FORBIDDEN_PATH_SEGMENTS.has(seg)) {
      return null;
    }
  }
  return segments;
}

/** 校验用户配置的路径字段（返回错误描述，合法返回 null）。 */
export function validateSafePath(rawPath: string): string | null {
  if (typeof rawPath !== "string" || !rawPath.trim()) {
    return "路径不能为空";
  }
  if (rawPath.trim().length > MAX_PATH_LENGTH) {
    return `路径长度不能超过 ${MAX_PATH_LENGTH} 个字符`;
  }
  const segments = parseSafePathSegments(rawPath);
  if (!segments) {
    return "路径包含非法段、原型保留字段或层级过深";
  }
  return null;
}

/**
 * 原型污染安全的嵌套路径取值器。
 * 仅遍历对象自有属性（`Object.prototype.hasOwnProperty`）与数组非负整型下标。
 */
export function getSafePathValue(root: unknown, rawPath: string): unknown {
  if (root === null || root === undefined || typeof root !== "object") {
    return undefined;
  }
  const segments = parseSafePathSegments(rawPath);
  if (!segments) return undefined;

  let current: unknown = root;
  for (const seg of segments) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(seg)) return undefined;
      const idx = Number(seg);
      if (!Number.isSafeInteger(idx) || idx < 0 || idx >= current.length) {
        return undefined;
      }
      current = current[idx];
      continue;
    }
    if (typeof current !== "object") return undefined;
    if (!Object.prototype.hasOwnProperty.call(current, seg)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[seg];
  }
  return current;
}

/**
 * 按触发器配置的 `dedupKeyPath` 提取去重合并键，缺省或未命中时回落适配器默认值。
 */
export function resolveDedupKey(
  payload: unknown,
  dedupKeyPath: string | null | undefined,
  defaultDedupKey: string | null,
): string | null {
  if (dedupKeyPath && dedupKeyPath.trim().length > 0) {
    const val = getSafePathValue(payload, dedupKeyPath);
    const str = toPrimitiveString(val);
    if (str && str.trim().length > 0) {
      return str.trim().slice(0, MAX_DEDUP_KEY_LENGTH);
    }
  }
  return truncateNullable(defaultDedupKey, MAX_DEDUP_KEY_LENGTH);
}

// ── 规则匹配引擎 ──────────────────────────────────────────────────────────

/** 校验 regex 匹配规则的正则合法性与基础 ReDoS 防护（合法返回 null）。 */
export function validateRegexPattern(
  pattern: string | undefined,
): string | null {
  if (typeof pattern !== "string" || pattern.length === 0) {
    return "regex 规则必须提供非空 value";
  }
  if (pattern.length > MAX_REGEX_PATTERN_LENGTH) {
    return `正则表达式长度不能超过 ${MAX_REGEX_PATTERN_LENGTH} 个字符`;
  }
  if (NESTED_QUANTIFIER_RE.test(pattern)) {
    return "正则表达式包含潜在高危嵌套量词，请简化表达式";
  }
  try {
    // 仅验证编译合法性
    void new RegExp(pattern);
    return null;
  } catch {
    return "正则表达式语法无效";
  }
}

function previewActualValue(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const prim = toPrimitiveString(value);
  if (prim !== null) return prim.slice(0, 120);
  try {
    return JSON.stringify(value).slice(0, 120);
  } catch {
    return "[unserializable]";
  }
}

function evaluateSingleRule(
  payload: unknown,
  rule: InboundTriggerMatchRule,
): MatchRuleEvaluationItem {
  const actual = getSafePathValue(payload, rule.path);
  const actualPreview = previewActualValue(actual);
  const expected = rule.value ?? "";

  switch (rule.op) {
    case "exists":
      return {
        rule,
        matched: actual !== undefined && actual !== null,
        actualPreview,
      };

    case "eq": {
      const prim = toPrimitiveString(actual);
      return {
        rule,
        matched: prim !== null && prim === expected,
        actualPreview,
      };
    }

    case "contains": {
      if (typeof actual === "string") {
        return { rule, matched: actual.includes(expected), actualPreview };
      }
      if (Array.isArray(actual)) {
        const matched = actual.some((el) => {
          const itemStr = toPrimitiveString(el);
          return itemStr !== null && itemStr === expected;
        });
        return { rule, matched, actualPreview };
      }
      const prim = toPrimitiveString(actual);
      return {
        rule,
        matched: prim !== null && prim.includes(expected),
        actualPreview,
      };
    }

    case "regex": {
      const prim = toPrimitiveString(actual);
      if (prim === null) {
        return { rule, matched: false, actualPreview };
      }
      if (validateRegexPattern(rule.value) !== null) {
        return { rule, matched: false, actualPreview };
      }
      try {
        const re = new RegExp(expected);
        const boundedInput = prim.slice(0, MAX_REGEX_INPUT_LENGTH);
        return { rule, matched: re.test(boundedInput), actualPreview };
      } catch {
        return { rule, matched: false, actualPreview };
      }
    }

    default:
      return { rule, matched: false, actualPreview };
  }
}

/**
 * 评估全部匹配规则（AND 逻辑；空规则数组默认全量放行）。
 */
export function evaluateMatchRules(
  payload: unknown,
  rules: readonly InboundTriggerMatchRule[] | null | undefined,
): MatchEvaluationResult {
  if (!rules || rules.length === 0) {
    return { matched: true, results: [] };
  }
  const results = rules.map((rule) => evaluateSingleRule(payload, rule));
  return {
    matched: results.every((item) => item.matched),
    results,
  };
}

// ── 提示词模板渲染（防原型污染 & 单遍替换） ───────────────────────────────

function formatTemplateValue(value: unknown, maxLen: number): string {
  if (value === undefined || value === null) return "";
  const prim = toPrimitiveString(value);
  if (prim !== null) {
    return prim.length > maxLen ? `${prim.slice(0, maxLen)}…` : prim;
  }
  try {
    const json = JSON.stringify(value);
    if (!json) return "";
    return json.length > maxLen ? `${json.slice(0, maxLen)}…` : json;
  } catch {
    return "";
  }
}

/**
 * 单遍渲染 `prompt_template`，支持 `{{payload.xxx}}` 与 `{{payload}}`。
 *
 * - 使用单次正则回调替换，入站载荷内部包含 `{{payload.xxx}}` 也不会触发二次解析；
 * - 路径解析经 `getSafePathValue`，拒绝原型链保留字；
 * - 未命中或非 `payload` 命名空间的占位符渲染为空字符串。
 */
export function renderTriggerPrompt(
  template: string,
  payload: unknown,
): string {
  if (typeof template !== "string" || template.length === 0) return "";
  return template.replace(
    /\{\{\s*([^{}]+?)\s*\}\}/g,
    (_match, rawExpr: string) => {
      const expr = rawExpr.trim();
      if (expr === "payload") {
        return formatTemplateValue(payload, MAX_RENDERED_WHOLE_PAYLOAD_LENGTH);
      }
      if (expr.startsWith("payload.")) {
        const subPath = expr.slice("payload.".length);
        const val = getSafePathValue(payload, subPath);
        return formatTemplateValue(val, MAX_RENDERED_VALUE_LENGTH);
      }
      return "";
    },
  );
}

// ── 有界载荷摘要构造 ──────────────────────────────────────────────────────

function pickSafeString(payload: unknown, path: string): string | undefined {
  const val = toPrimitiveString(getSafePathValue(payload, path));
  return val && val.trim().length > 0 ? val.trim().slice(0, 200) : undefined;
}

/**
 * 为 `agent_inbound_trigger_deliveries.payload_summary` 生成紧凑且安全的摘要对象，
 * 避免将大型原始 Webhook 载荷整包写入流水表。
 */
export function buildPayloadSummary(
  sourceType: InboundTriggerSourceType,
  payload: unknown,
  eventType: string | null,
  rawByteLength?: number,
): Record<string, unknown> {
  const summary: Record<string, unknown> = {
    sourceType,
  };
  if (eventType) summary.eventType = eventType;
  if (typeof rawByteLength === "number" && Number.isFinite(rawByteLength)) {
    summary.payloadBytes = rawByteLength;
  }
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    summary.topLevelKeys = Object.keys(
      payload as Record<string, unknown>,
    ).slice(0, 20);
  }

  switch (sourceType) {
    case "alertmanager": {
      const status = pickSafeString(payload, "status");
      const receiver = pickSafeString(payload, "receiver");
      const groupKey = pickSafeString(payload, "groupKey");
      const alertname = pickSafeString(payload, "commonLabels.alertname");
      const severity = pickSafeString(payload, "commonLabels.severity");
      const alerts = getSafePathValue(payload, "alerts");
      if (status) summary.status = status;
      if (receiver) summary.receiver = receiver;
      if (groupKey) summary.groupKey = groupKey;
      if (alertname) summary.alertname = alertname;
      if (severity) summary.severity = severity;
      if (Array.isArray(alerts)) {
        summary.alertCount = alerts.length;
        const names = alerts
          .slice(0, 10)
          .map((a) => pickSafeString(a, "labels.alertname"))
          .filter((x): x is string => Boolean(x));
        if (names.length > 0) summary.alertnames = [...new Set(names)];
      }
      break;
    }

    case "github": {
      const action = pickSafeString(payload, "action");
      const repo = pickSafeString(payload, "repository.full_name");
      const ref = pickSafeString(payload, "ref");
      const sender = pickSafeString(payload, "sender.login");
      const workflow =
        pickSafeString(payload, "workflow_run.name") ??
        pickSafeString(payload, "workflow_job.name");
      const conclusion =
        pickSafeString(payload, "workflow_run.conclusion") ??
        pickSafeString(payload, "workflow_job.conclusion");
      if (action) summary.action = action;
      if (repo) summary.repository = repo;
      if (ref) summary.ref = ref;
      if (sender) summary.sender = sender;
      if (workflow) summary.workflow = workflow;
      if (conclusion) summary.conclusion = conclusion;
      break;
    }

    case "gitlab": {
      const objectKind = pickSafeString(payload, "object_kind");
      const project = pickSafeString(payload, "project.path_with_namespace");
      const ref =
        pickSafeString(payload, "ref") ??
        pickSafeString(payload, "object_attributes.ref");
      const status = pickSafeString(payload, "object_attributes.status");
      if (objectKind) summary.objectKind = objectKind;
      if (project) summary.project = project;
      if (ref) summary.ref = ref;
      if (status) summary.status = status;
      break;
    }

    case "hmac_generic": {
      for (const field of [
        "event",
        "type",
        "action",
        "id",
        "title",
        "severity",
        "status",
      ]) {
        const val = pickSafeString(payload, field);
        if (val) summary[field] = val;
      }
      break;
    }
  }

  return summary;
}
