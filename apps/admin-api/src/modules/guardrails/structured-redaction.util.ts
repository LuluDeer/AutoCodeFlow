/**
 * W9-2：结构化容器 fail-closed 脱敏的纯函数部分。
 *
 * 只负责「键名归一化 + 敏感键全量替换 + DSN userinfo 密码段替换 + 深度/规模
 * 上限保护」与树形遍历；规则判定仍由 GuardrailsService 调用既有 evaluateText
 * 完成，不引入第二套正则规则源。
 *
 * 借鉴思路见 opensource/notes/内容护栏与凭据脱敏-r45.md（仅结构，不复制实现）。
 */

import {
  DEFAULT_REDACTION,
  GUARDRAIL_STRUCTURED_KINDS,
  MAX_EVALUATE_TEXT_LENGTH,
  MAX_STRUCTURED_DEPTH,
  MAX_STRUCTURED_ENTRIES,
  MAX_STRUCTURED_KEYS,
  MAX_STRUCTURED_STRING_BYTES,
  MAX_STRUCTURED_TOTAL_BYTES,
  STRUCTURED_TRUNCATED_MARKER,
  type GuardrailStructuredKind,
} from "./constants";

/** 需要交给 evaluateText 评估的叶子文本。 */
export interface StructuredLeafEvaluation {
  /** 供 hits / redactedKeys 展示的点分路径（数组下标写作 [i]）。 */
  path: string;
  /** 用于回写 redacted 的路径片段。 */
  segments: Array<string | number>;
  text: string;
  /** true 表示来自敏感键：值已全量替换，仅用于策略 block 判定，不回写原文/摘录。 */
  sensitive: boolean;
}

export interface StructuredRedactionPlan {
  redacted: Record<string, unknown>;
  /** 发生全量替换、DSN 密码段替换或超限截断的路径。 */
  redactedKeys: string[];
  /** 因深度/规模上限被截断的路径。 */
  truncatedKeys: string[];
  /** 待 evaluateText 判定的叶子文本。 */
  leaves: StructuredLeafEvaluation[];
}

interface RedactionState {
  redactedKeys: string[];
  truncatedKeys: string[];
  leaves: StructuredLeafEvaluation[];
  remainingEntries: number;
  remainingBytes: number;
}

/** 键名切词后的敏感词干；只做键名识别，不参与值形态正则判定。 */
const SENSITIVE_KEY_TOKENS = new Set([
  "key",
  "token",
  "secret",
  "password",
  "passwd",
  "pwd",
  "passphrase",
  "credential",
  "credentials",
  "authorization",
  "cookie",
  "auth",
  "session",
  "dsn",
  "signature",
  "signing",
  "encryption",
  "bearer",
]);

/** 拼接键名的归一化全名（补充词干未覆盖的常见写法）。 */
const SENSITIVE_EXACT_KEYS = new Set([
  "apikey",
  "xapikey",
  "authorization",
  "proxyauthorization",
  "cookie",
  "setcookie",
  "token",
  "password",
  "passwd",
  "pwd",
  "secret",
  "privatekey",
  "credential",
  "credentials",
  "databaseurl",
  "connectionstring",
  "connectionurl",
  "pgpassword",
  "mysqlpassword",
  "sessionid",
]);

/**
 * 非敏感例外：仅用于避免计数/署名等字段被词干误伤（如 author 含 auth、
 * input_tokens 含 token）。这些键的值仍会走 evaluateText。
 */
const NON_SENSITIVE_EXACT_KEYS = new Set([
  "author",
  "inputtokens",
  "outputtokens",
  "totaltokens",
  "prompttokens",
  "completiontokens",
  "tokencount",
  "tokenusage",
  "keyboard",
  "monkey",
  // 连接串字段：按值形态替换 userinfo/query 凭据，保留 host / db 便于排障。
  "databaseurl",
  "connectionstring",
  "connectionurl",
  "dsn",
]);

/** scheme://userinfo@host/path?query 形态（不匹配裸邮箱）。 */
const DSN_USERINFO_RE = /^([A-Za-z][A-Za-z0-9+.-]*:\/\/)([^/@\s]+)@(\S+)$/;

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function normalizeKey(key: string): {
  compact: string;
  tokens: string[];
} {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const tokens = words ? words.split(/\s+/) : [];
  return { compact: tokens.join(""), tokens };
}

/** 键名是否属于敏感键（大小写与常见分隔符归一）。 */
export function isSensitiveKey(key: string): boolean {
  const { compact, tokens } = normalizeKey(key);
  if (NON_SENSITIVE_EXACT_KEYS.has(compact)) return false;
  if (SENSITIVE_EXACT_KEYS.has(compact)) return true;
  return tokens.some((token) => SENSITIVE_KEY_TOKENS.has(token));
}

/**
 * 替换 DSN/URL 的 userinfo 密码段（保留 user、host、port、db 与路径），
 * 并脱敏 query 中的敏感参数；非 DSN 字符串原样返回。
 */
export function redactDsnUserinfo(text: string): string {
  const match = DSN_USERINFO_RE.exec(text);
  if (!match) return text;
  const [, scheme, userinfo, tail] = match;

  const hashIndex = tail.indexOf("#");
  const withoutHash = hashIndex >= 0 ? tail.slice(0, hashIndex) : tail;
  const fragment = hashIndex >= 0 ? tail.slice(hashIndex) : "";
  const queryIndex = withoutHash.indexOf("?");
  const authorityAndPath =
    queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;
  const query = queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : null;

  const colon = userinfo.indexOf(":");
  const safeUserinfo =
    colon >= 0
      ? userinfo.slice(0, colon + 1) + DEFAULT_REDACTION
      : DEFAULT_REDACTION;

  let safeQuery = query;
  if (query !== null) {
    safeQuery = query
      .split("&")
      .map((pair) => {
        const eq = pair.indexOf("=");
        if (eq < 0) return pair;
        const name = pair.slice(0, eq);
        let decoded = name;
        try {
          decoded = decodeURIComponent(name);
        } catch {
          // 非法百分号编码时按原片段判断，不抛穿。
        }
        return isSensitiveKey(decoded) ? `${name}=${DEFAULT_REDACTION}` : pair;
      })
      .join("&");
  }

  return (
    scheme +
    safeUserinfo +
    "@" +
    authorityAndPath +
    (safeQuery !== null ? `?${safeQuery}` : "") +
    fragment
  );
}

function appendPath(path: string, segment: string | number): string {
  return typeof segment === "number"
    ? `${path}[${segment}]`
    : path
      ? `${path}.${segment}`
      : segment;
}

function markTruncated(path: string, state: RedactionState): string {
  if (!state.truncatedKeys.includes(path)) state.truncatedKeys.push(path);
  if (!state.redactedKeys.includes(path)) state.redactedKeys.push(path);
  return STRUCTURED_TRUNCATED_MARKER;
}

function charge(bytes: number, state: RedactionState): boolean {
  if (bytes > state.remainingBytes) return false;
  state.remainingBytes -= bytes;
  return true;
}

function visit(
  value: unknown,
  path: string,
  segments: Array<string | number>,
  key: string | null,
  depth: number,
  state: RedactionState,
): unknown {
  // 敏感键优先于一切上限：即使嵌套过深或超限，也绝不透出原值。
  // 仍把原文送入 leaves 供策略 block 判定，但标记 sensitive=true，
  // 服务层不会把原文或其 excerpt 暴露到结果中。
  if (key !== null && isSensitiveKey(key)) {
    if (!state.redactedKeys.includes(path)) state.redactedKeys.push(path);
    if (typeof value === "string") {
      state.leaves.push({
        path,
        segments,
        text: value.slice(0, MAX_EVALUATE_TEXT_LENGTH),
        sensitive: true,
      });
    } else if (value !== null && typeof value === "object") {
      collectSensitiveStrings(value, path, segments, 0, state);
    }
    return DEFAULT_REDACTION;
  }

  if (
    depth > MAX_STRUCTURED_DEPTH ||
    state.remainingEntries <= 0 ||
    !charge(24, state)
  ) {
    return markTruncated(path || "*", state);
  }
  state.remainingEntries -= 1;

  if (typeof value === "string") {
    if (
      byteLength(value) > MAX_STRUCTURED_STRING_BYTES ||
      !charge(byteLength(value), state)
    ) {
      return markTruncated(path || "*", state);
    }
    const dsnSafe = redactDsnUserinfo(value);
    if (dsnSafe !== value) {
      if (!state.redactedKeys.includes(path)) state.redactedKeys.push(path);
    }
    state.leaves.push({ path, segments, text: dsnSafe, sensitive: false });
    return dsnSafe;
  }

  if (value === null || typeof value !== "object") {
    return value;
  }

  if (Array.isArray(value)) {
    const limit = Math.min(value.length, MAX_STRUCTURED_KEYS);
    const out: unknown[] = [];
    for (let i = 0; i < limit; i += 1) {
      const childPath = appendPath(path, i);
      if (!charge(byteLength(childPath), state)) {
        out.push(markTruncated(childPath, state));
        continue;
      }
      out.push(
        visit(value[i], childPath, [...segments, i], null, depth + 1, state),
      );
    }
    if (value.length > limit) {
      const overflowPath = appendPath(path, "*");
      out.push(markTruncated(overflowPath, state));
    }
    return out;
  }

  const out: Record<string, unknown> = {};
  const entries = Object.entries(value as Record<string, unknown>);
  const limit = Math.min(entries.length, MAX_STRUCTURED_KEYS);
  for (let i = 0; i < limit; i += 1) {
    const [childKey, childValue] = entries[i];
    const childPath = appendPath(path, childKey);
    const childSegments = [...segments, childKey];
    if (!charge(byteLength(childKey), state)) {
      out[childKey] = markTruncated(childPath, state);
      continue;
    }
    out[childKey] = visit(
      childValue,
      childPath,
      childSegments,
      childKey,
      depth + 1,
      state,
    );
  }
  if (entries.length > limit) {
    out[STRUCTURED_TRUNCATED_MARKER] = markTruncated(
      appendPath(path, "*"),
      state,
    );
  }
  return out;
}

/** 有界收集敏感键下的原始字符串，只用于策略 block 判定，绝不回写结果。 */
function collectSensitiveStrings(
  value: unknown,
  path: string,
  segments: Array<string | number>,
  depth: number,
  state: RedactionState,
): void {
  if (
    depth > MAX_STRUCTURED_DEPTH ||
    state.leaves.length >= MAX_STRUCTURED_ENTRIES
  ) {
    return;
  }
  if (typeof value === "string") {
    state.leaves.push({
      path,
      segments,
      text: value.slice(0, MAX_EVALUATE_TEXT_LENGTH),
      sensitive: true,
    });
    return;
  }
  if (!value || typeof value !== "object") return;
  const entries = Array.isArray(value)
    ? value.map((item, index): [string | number, unknown] => [index, item])
    : Object.entries(value as Record<string, unknown>);
  for (const [segment, child] of entries.slice(0, MAX_STRUCTURED_KEYS)) {
    collectSensitiveStrings(
      child,
      appendPath(path, segment),
      [...segments, segment],
      depth + 1,
      state,
    );
  }
}

/** 构造结构化容器的脱敏计划（纯函数，不读策略、不落库）。 */
export function planStructuredRedaction(
  kind: GuardrailStructuredKind,
  record: Record<string, unknown>,
): StructuredRedactionPlan {
  const state: RedactionState = {
    redactedKeys: [],
    truncatedKeys: [],
    leaves: [],
    remainingEntries: MAX_STRUCTURED_ENTRIES,
    remainingBytes: MAX_STRUCTURED_TOTAL_BYTES,
  };
  const safeKind = GUARDRAIL_STRUCTURED_KINDS.includes(kind) ? kind : "unknown";
  const safeRecord =
    record && typeof record === "object" && !Array.isArray(record)
      ? record
      : {};
  // kind 作为容器来源标注保留；所有容器统一按 fail-closed 口径处理，
  // 避免 unknown 容器因类型误判而放松脱敏。
  void safeKind;
  const redacted = visit(safeRecord, "", [], null, 0, state) as Record<
    string,
    unknown
  >;
  return {
    redacted,
    redactedKeys: state.redactedKeys,
    truncatedKeys: state.truncatedKeys,
    leaves: state.leaves,
  };
}

/** 按路径片段把评估后的文本写回 redacted 树。 */
export function setBySegments(
  target: Record<string, unknown>,
  segments: Array<string | number>,
  value: unknown,
): void {
  if (segments.length === 0) return;
  let cursor: unknown = target;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const segment = segments[i];
    if (Array.isArray(cursor)) {
      cursor = cursor[Number(segment)];
    } else if (cursor && typeof cursor === "object") {
      cursor = (cursor as Record<string, unknown>)[String(segment)];
    } else {
      return;
    }
  }
  const last = segments[segments.length - 1];
  if (Array.isArray(cursor)) {
    cursor[Number(last)] = value;
  } else if (cursor && typeof cursor === "object") {
    (cursor as Record<string, unknown>)[String(last)] = value;
  }
}
