/**
 * Wave 20（w20-session-telemetry）：会话遥测的纯函数层——共享级别解析、事件
 * 白名单、脱敏瀑布与 4MB 字节预算。本文件不依赖 Nest / TypeORM，单测可直接
 * import。
 *
 * 脱敏规则只有一处实现：`common/utils/sanitize-secrets.util.ts` 的
 * `sanitizeSecrets`（import 调用，不在此复制任何规则正则）。本文件在它外面
 * 只做三件事：深层遍历、键名命中、结构上限。
 */
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";

/** 读取共享级别的环境变量名。 */
export const SESSION_TELEMETRY_SHARING_ENV = "SESSION_TELEMETRY_SHARING";

export type TelemetrySharing = "full" | "feedback-only" | "disabled";

export const TELEMETRY_SHARING_VALUES: readonly TelemetrySharing[] = [
  "full",
  "feedback-only",
  "disabled",
];

/** 缺省 = 不采集（fail-closed）：缺失、拼错或非法取值都落到这一档。 */
export const DEFAULT_TELEMETRY_SHARING: TelemetrySharing = "disabled";

export function isTelemetrySharing(value: unknown): value is TelemetrySharing {
  return (
    typeof value === "string" &&
    (TELEMETRY_SHARING_VALUES as readonly string[]).includes(value)
  );
}

/**
 * 解析 `SESSION_TELEMETRY_SHARING`：full | feedback-only | disabled。
 * 两端空白与大小写宽容；任何不认识的取值一律回落到 disabled（绝不默认放开）。
 */
export function parseTelemetrySharing(
  raw: string | null | undefined,
): TelemetrySharing {
  if (typeof raw !== "string") return DEFAULT_TELEMETRY_SHARING;
  const normalized = raw.trim().toLowerCase();
  return isTelemetrySharing(normalized)
    ? normalized
    : DEFAULT_TELEMETRY_SHARING;
}

/**
 * 可上报事件类型白名单（限定数组）：不在表里的 kind 一律 accepted:false。
 * 新增 kind 时必须同步评估其 payload 是否可能含正文。
 */
export const SESSION_TELEMETRY_KINDS = [
  "session.started",
  "session.finished",
  "session.failed",
  "tool.error",
  "feedback.rating",
  "feedback.comment",
  "quality.signal",
  "eval.signal",
] as const;

export type SessionTelemetryKind = (typeof SESSION_TELEMETRY_KINDS)[number];

/**
 * feedback-only 档只放行「用户反馈 + 质量信号」两类前缀：`feedback.*` 与
 * `quality.*`。会话生命周期、工具错误（可能带错误原文）等工程细节只在 full
 * 档上报；`eval.signal` 属评测信号，同理只在 full 档。
 */
export const FEEDBACK_ONLY_KIND_PREFIXES = ["feedback.", "quality."] as const;

export function isKindAllowed(
  kind: string,
  sharing: TelemetrySharing,
): boolean {
  if (sharing === "disabled") return false;
  if (!(SESSION_TELEMETRY_KINDS as readonly string[]).includes(kind)) {
    return false;
  }
  if (sharing === "full") return true;
  return FEEDBACK_ONLY_KIND_PREFIXES.some((prefix) => kind.startsWith(prefix));
}

/** 单条记录与整批预算的字节上限（4,000,000 字节）。 */
export const TELEMETRY_MAX_BYTES = 4_000_000;

/** 结构上限：防止恶意嵌套把一次递归变成栈爆/内存爆；超限用占位截断。 */
export const TELEMETRY_MAX_DEPTH = 8;
export const TELEMETRY_MAX_ARRAY_ITEMS = 200;
export const TELEMETRY_MAX_OBJECT_KEYS = 100;
export const TELEMETRY_MAX_STRING_LENGTH = 4_000;

export const TELEMETRY_REDACTED = "[REDACTED]";
export const TELEMETRY_DEPTH_PLACEHOLDER = "[TRUNCATED_DEPTH]";

/** 脱敏瀑布内部失败：调用方（Service.record）必须 catch 后丢弃整条。 */
export class TelemetrySanitizeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TelemetrySanitizeError";
  }
}

/**
 * 用共享脱敏规则做「键名探针」：不写新的规则正则，只把 `key=probe-value`
 * 交给 `sanitizeSecrets`，看它是否把值打码。命中 ⇒ 这个键名在共享规则里
 * 就是凭据词（token / secret / password / apiKey / authorization ...）。
 */
export function isSensitiveTelemetryKey(key: string): boolean {
  if (!key) return false;
  const probe = `${key}=probe-value`;
  return sanitizeSecrets(probe) !== probe;
}

function sanitizeTelemetryString(value: string): string {
  return sanitizeSecrets(value, { maxLength: TELEMETRY_MAX_STRING_LENGTH });
}

function sanitizeTelemetryValue(
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
): unknown {
  if (value === null) return null;
  const kind = typeof value;
  if (kind === "string") return sanitizeTelemetryString(value as string);
  if (kind === "number") return Number.isFinite(value as number) ? value : null;
  if (kind === "boolean") return value;
  if (kind === "bigint") return sanitizeTelemetryString(String(value));
  if (kind === "undefined" || kind === "function" || kind === "symbol") {
    return undefined;
  }
  if (depth >= TELEMETRY_MAX_DEPTH) return TELEMETRY_DEPTH_PLACEHOLDER;
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? value.toISOString() : null;
  }

  const container = value as object;
  if (seen.has(container)) {
    throw new TelemetrySanitizeError("会话遥测载荷存在循环引用");
  }
  seen.add(container);

  if (Array.isArray(container)) {
    const out: unknown[] = [];
    const length = Math.min(container.length, TELEMETRY_MAX_ARRAY_ITEMS);
    for (let index = 0; index < length; index += 1) {
      let child: unknown;
      try {
        child = container[index];
      } catch {
        throw new TelemetrySanitizeError("会话遥测载荷不可读取");
      }
      const cleaned = sanitizeTelemetryValue(child, depth + 1, seen);
      out.push(cleaned === undefined ? null : cleaned);
    }
    seen.delete(container);
    return out;
  }

  let keys: string[];
  try {
    keys = Object.keys(container).sort().slice(0, TELEMETRY_MAX_OBJECT_KEYS);
  } catch {
    throw new TelemetrySanitizeError("会话遥测载荷不可序列化");
  }
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    let child: unknown;
    try {
      child = (container as Record<string, unknown>)[key];
    } catch {
      throw new TelemetrySanitizeError("会话遥测载荷含不可读取的字段");
    }
    const safeKey = sanitizeSecrets(key);
    const cleaned = isSensitiveTelemetryKey(key)
      ? TELEMETRY_REDACTED
      : sanitizeTelemetryValue(child, depth + 1, seen);
    if (cleaned === undefined) continue;
    Object.defineProperty(out, safeKey, {
      value: cleaned,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  seen.delete(container);
  return out;
}

/**
 * 深层脱敏：字符串叶子过 `sanitizeSecrets`；键名命中共享凭据词时整值打码
 * （`{"apiKey":"whatever"}` 这种值本身不像密钥的形态也能拦住）；数组/对象
 * 逐层递归，超出深度/条数上限以占位截断。
 *
 * 任何读不出来的形态（getter 抛错、Proxy 抛错、循环引用）抛
 * `TelemetrySanitizeError` —— 调用方 catch 后必须**整条丢弃**（fail-closed）。
 */
export function sanitizeTelemetryPayload(payload: unknown): unknown {
  return sanitizeTelemetryValue(payload, 0, new WeakSet<object>());
}

/** 脱敏后 payload 的 JSON UTF-8 字节数（sizeBytes 的唯一算法）。 */
export function telemetryPayloadSizeBytes(payload: unknown): number {
  let json: string | undefined;
  try {
    json = JSON.stringify(payload);
  } catch {
    throw new TelemetrySanitizeError("会话遥测载荷不可序列化");
  }
  if (json === undefined) return 0;
  return Buffer.byteLength(json, "utf8");
}

export interface TelemetryBudgetRecord {
  sizeBytes: number;
}

function normalizedTelemetrySize(sizeBytes: unknown): number {
  return typeof sizeBytes === "number" &&
    Number.isFinite(sizeBytes) &&
    sizeBytes > 0
    ? Math.floor(sizeBytes)
    : 0;
}

/**
 * 4MB 预算：把 newRecord 追加到 `records`（按时间升序、最旧在前）尾部；总量
 * 超过 maxBytes 时从最旧的开始丢。newRecord 自己就超预算 ⇒ 直接拒绝（返回的
 * 列表不含它）。返回保留列表，不修改入参数组。
 */
export function enforceTelemetryBudget<T extends TelemetryBudgetRecord>(
  records: readonly T[],
  newRecord: T,
  maxBytes: number = TELEMETRY_MAX_BYTES,
): T[] {
  const budget =
    Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : TELEMETRY_MAX_BYTES;
  if (normalizedTelemetrySize(newRecord.sizeBytes) > budget) {
    return [...records];
  }
  const kept = [...records, newRecord];
  let total = kept.reduce(
    (sum, item) => sum + normalizedTelemetrySize(item.sizeBytes),
    0,
  );
  while (total > budget && kept.length > 1) {
    const dropped = kept.shift() as T;
    total -= normalizedTelemetrySize(dropped.sizeBytes);
  }
  return kept;
}
