import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";

export const REDACTED_VALUE = "[REDACTED]";

const SENSITIVE_EXACT_WORDS = new Set([
  "password",
  "passwd",
  "pwd",
  "passphrase",
  "secret",
  "secrets",
  "apikey",
  "credential",
  "credentials",
  "authorization",
  "cookie",
  "cookies",
  "jwt",
  "bearer",
  "dsn",
  "privatekey",
  "accesskey",
  "secretkey",
  "signingkey",
  "encryptionkey",
  "clientsecret",
  "webhooksecret",
]);

const SENSITIVE_KEY_QUALIFIERS = new Set([
  "api",
  "access",
  "private",
  "secret",
  "signing",
  "encryption",
  "session",
  "auth",
  "master",
  "ssh",
  "tls",
  "ssl",
  "client",
  "webhook",
  "service",
]);

const NON_SECRET_TOKEN_QUALIFIERS = new Set([
  "max",
  "min",
  "limit",
  "budget",
  "count",
  "window",
  "rate",
  "quota",
  "cost",
  "usage",
  "prompt",
  "completion",
  "input",
  "output",
  "total",
]);

export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}

/** 递归克隆为 JSON-safe 纯对象（剔除 undefined；非对象归一为空对象 `{}`）。 */
function cloneJsonValue(value: unknown): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((item) =>
      item === undefined ? null : cloneJsonValue(item),
    );
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        out[k] = cloneJsonValue(v);
      }
    }
    return out;
  }
  return String(value);
}

export function normalizeConfigSnapshot(raw: unknown): Record<string, unknown> {
  if (!isPlainObject(raw)) return {};
  return cloneJsonValue(raw) as Record<string, unknown>;
}

/** 判断配置键名（或点分路径）是否属于敏感凭据字段。 */
export function isSensitiveConfigKey(keyOrPath: string): boolean {
  if (!keyOrPath) return false;
  const segments = keyOrPath.split(".").filter(Boolean);
  for (const segment of segments) {
    const words = segment
      .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean);

    if (words.some((w) => SENSITIVE_EXACT_WORDS.has(w))) {
      return true;
    }

    if (
      words.includes("token") &&
      !words.some((w) => NON_SECRET_TOKEN_QUALIFIERS.has(w))
    ) {
      return true;
    }

    if (
      words.includes("key") &&
      words.some((w) => SENSITIVE_KEY_QUALIFIERS.has(w))
    ) {
      return true;
    }

    if (words.includes("connection") && words.includes("string")) {
      return true;
    }

    if (
      words.includes("auth") &&
      (words.length === 1 ||
        words.some((w) =>
          ["header", "value", "code", "token", "key", "secret"].includes(w),
        ))
    ) {
      return true;
    }
  }
  return false;
}

export interface RedactResult {
  value: unknown;
  sensitive: boolean;
}

/** 递归脱敏配置值：敏感键整体打码，非敏感字符串走全仓 `sanitizeSecrets` 兜底。 */
export function redactConfigValue(value: unknown, keyPath = ""): RedactResult {
  if (keyPath && isSensitiveConfigKey(keyPath)) {
    if (value === null || value === undefined) {
      return { value: value ?? null, sensitive: true };
    }
    return { value: REDACTED_VALUE, sensitive: true };
  }

  if (typeof value === "string") {
    const masked = sanitizeSecrets(value, { preserveDigests: true });
    return { value: masked, sensitive: masked !== value };
  }

  if (Array.isArray(value)) {
    let sensitive = false;
    const mapped = value.map((item) => {
      const res = redactConfigValue(item, "");
      if (res.sensitive) sensitive = true;
      return res.value;
    });
    return { value: mapped, sensitive };
  }

  if (isPlainObject(value)) {
    let sensitive = false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const childPath = keyPath ? `${keyPath}.${k}` : k;
      const res = redactConfigValue(v, childPath);
      if (res.sensitive) sensitive = true;
      out[k] = res.value;
    }
    return { value: out, sensitive };
  }

  return { value, sensitive: false };
}

/** 对外读面使用的快照脱敏（不修改入参）。 */
export function redactConfigSnapshot(
  snapshot: unknown,
): Record<string, unknown> {
  if (!isPlainObject(snapshot)) return {};
  return redactConfigValue(snapshot, "").value as Record<string, unknown>;
}

/** 键序无关的结构深等（用于对比 raw 配置快照，确保敏感值变动不会被脱敏掩盖）。 */
export function deepEqualJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqualJson(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
    const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
      if (!deepEqualJson(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

export interface RevisionConfigAddedEntry {
  path: string;
  value: unknown;
  sensitive: boolean;
}

export interface RevisionConfigRemovedEntry {
  path: string;
  value: unknown;
  sensitive: boolean;
}

export interface RevisionConfigModifiedEntry {
  path: string;
  before: unknown;
  after: unknown;
  sensitive: boolean;
}

export interface RevisionConfigDiff {
  added: RevisionConfigAddedEntry[];
  modified: RevisionConfigModifiedEntry[];
  removed: RevisionConfigRemovedEntry[];
}

export interface RevisionVersionDiff {
  changed: boolean;
  from: string;
  to: string;
}

export interface RevisionDiffSummary {
  versionChanged: boolean;
  addedCount: number;
  modifiedCount: number;
  removedCount: number;
}

export interface RevisionDiffResult {
  installationId: string;
  capabilityId: string;
  fromRevision: number;
  toRevision: number;
  fromVersion: string;
  toVersion: string;
  version: RevisionVersionDiff;
  configDiff: RevisionConfigDiff;
  hasChanges: boolean;
  summary: RevisionDiffSummary;
}

function diffObjects(
  fromObj: Record<string, unknown>,
  toObj: Record<string, unknown>,
  prefix: string,
  out: RevisionConfigDiff,
): void {
  const keys = Array.from(
    new Set([...Object.keys(fromObj), ...Object.keys(toObj)]),
  ).sort();

  for (const key of keys) {
    const hasFrom =
      Object.prototype.hasOwnProperty.call(fromObj, key) &&
      fromObj[key] !== undefined;
    const hasTo =
      Object.prototype.hasOwnProperty.call(toObj, key) &&
      toObj[key] !== undefined;
    const path = prefix ? `${prefix}.${key}` : key;

    if (!hasFrom && hasTo) {
      const redacted = redactConfigValue(toObj[key], path);
      out.added.push({
        path,
        value: redacted.value,
        sensitive: redacted.sensitive,
      });
      continue;
    }

    if (hasFrom && !hasTo) {
      const redacted = redactConfigValue(fromObj[key], path);
      out.removed.push({
        path,
        value: redacted.value,
        sensitive: redacted.sensitive,
      });
      continue;
    }

    const fromVal = fromObj[key];
    const toVal = toObj[key];
    if (deepEqualJson(fromVal, toVal)) continue;

    if (isPlainObject(fromVal) && isPlainObject(toVal)) {
      diffObjects(fromVal, toVal, path, out);
      continue;
    }

    const beforeRedacted = redactConfigValue(fromVal, path);
    const afterRedacted = redactConfigValue(toVal, path);
    out.modified.push({
      path,
      before: beforeRedacted.value,
      after: afterRedacted.value,
      sensitive: beforeRedacted.sensitive || afterRedacted.sensitive,
    });
  }
}

/** 计算两个修订快照之间的结构化字段级 diff（原始值比对，输出脱敏）。 */
export function computeConfigDiff(
  fromSnapshot: unknown,
  toSnapshot: unknown,
): RevisionConfigDiff {
  const diff: RevisionConfigDiff = { added: [], modified: [], removed: [] };
  diffObjects(
    normalizeConfigSnapshot(fromSnapshot),
    normalizeConfigSnapshot(toSnapshot),
    "",
    diff,
  );
  return diff;
}

export function computeRevisionDiff(
  from: {
    installationId: string;
    capabilityId: string;
    revisionNo: number;
    version: string;
    configSnapshot: Record<string, unknown>;
  },
  to: {
    installationId: string;
    capabilityId: string;
    revisionNo: number;
    version: string;
    configSnapshot: Record<string, unknown>;
  },
): RevisionDiffResult {
  const versionChanged = from.version !== to.version;
  const configDiff = computeConfigDiff(from.configSnapshot, to.configSnapshot);
  const hasChanges =
    versionChanged ||
    configDiff.added.length > 0 ||
    configDiff.modified.length > 0 ||
    configDiff.removed.length > 0;

  return {
    installationId: from.installationId,
    capabilityId: from.capabilityId,
    fromRevision: from.revisionNo,
    toRevision: to.revisionNo,
    fromVersion: from.version,
    toVersion: to.version,
    version: {
      changed: versionChanged,
      from: from.version,
      to: to.version,
    },
    configDiff,
    hasChanges,
    summary: {
      versionChanged,
      addedCount: configDiff.added.length,
      modifiedCount: configDiff.modified.length,
      removedCount: configDiff.removed.length,
    },
  };
}
