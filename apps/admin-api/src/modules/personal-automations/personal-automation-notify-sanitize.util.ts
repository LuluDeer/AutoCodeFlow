/**
 * W15-4：个人自动化 notify 动作的**出站内容脱敏**（模块内边界）。
 *
 * 背景：`performAction` 的 notify 分支把 `actionConfig.title/body` 与领域事件
 * payload 原样写入站内通知。事件 payload 来自 task / approval / mention 等
 * 领域事件，可能夹带 `apiKey=…`、`Authorization: Bearer …`、连接串用户信息等
 * 敏感值；原样落库会把它们复制到通知列表接口与排障链路里。
 *
 * 职责边界（重要）：本文件**不定义任何脱敏规则**。
 *  - 字符串一律经通知面薄封装 `sanitizeNotificationText`，规则本体唯一在
 *    `common/utils/sanitize-secrets.util.ts`（`check-sanitize-parity.mjs` 逐入口比对）；
 *  - 本文件只负责两件事：
 *    1) 给 `title` / `body` / 事件 payload 套同一份规则，并回报「哪些字段真的
 *       发生了脱敏」的**稳定路径**（`title` / `body` / `event.payload.error`），
 *       供 append-only 审计使用——**绝不返回或记录原文**；
 *    2) 把事件 payload 收敛成**有界**的 JSON 结构（深度 / 键数 / 数组长度 /
 *       单串长度上限），避免站内通知被超大或深层事件撑爆，也避免深层字符串
 *       绕过规则（超出上限的容器整体替换为占位标记，绝不原样透传）。
 *
 * 与 W11-1 通知出站口径一致：`matchCount` 以 `[REDACTED…]` 标记差值为准
 * （原文自带标记时按差值扣除，至少 1）。
 */
import { sanitizeNotificationText } from "../notification/sanitize-notification-text.util";

/** 事件结构上限：容器最多展开到该深度（根 `event` 计 0，字符串在 0–4 层均可脱敏）。 */
export const NOTIFY_EVENT_MAX_DEPTH = 4;

/** 单个对象的键上限（按键名排序后取前 N 个，保证截断结果稳定）。 */
export const NOTIFY_EVENT_MAX_OBJECT_KEYS = 50;

/** 单个数组的元素上限（保留前 N 项，超出部分直接丢弃）。 */
export const NOTIFY_EVENT_MAX_ARRAY_ITEMS = 20;

/** 单个字符串的上限：**先**截断再脱敏（避免超长正文拖垮正则与通知 payload）。 */
export const NOTIFY_EVENT_MAX_STRING_LENGTH = 2000;

/** 深度超限的容器占位（不含任何原文）。 */
export const NOTIFY_EVENT_DEPTH_PLACEHOLDER = "[TRUNCATED_DEPTH]";

/** 循环引用 / 重复引用的容器占位（不含任何原文）。 */
export const NOTIFY_EVENT_CIRCULAR_PLACEHOLDER = "[CIRCULAR]";

/** 无法反射展开的对象（Proxy 陷阱抛错等）占位（不含任何原文）。 */
export const NOTIFY_EVENT_UNSERIALIZABLE_PLACEHOLDER = "[UNSERIALIZABLE]";

/** 与 W11-1 通知出站同一口径的脱敏标记计数（只统计，不新增规则）。 */
const REDACTION_MARKER_RE = /\[REDACTED(?:_[A-Z_]+)?\]/g;

function countRedactionMarkers(text: string): number {
  return (text.match(REDACTION_MARKER_RE) ?? []).length;
}

/** 单条字符串脱敏结果（`redacted` = 规则确实改动了截断后的文本）。 */
interface StringSanitizeResult {
  value: string;
  redacted: boolean;
  matchCount: number;
}

/** 单条字符串：先按上限截断，再用通知面规则脱敏；命中次数按标记差值统计。 */
function sanitizeString(input: string): StringSanitizeResult {
  const truncated =
    input.length > NOTIFY_EVENT_MAX_STRING_LENGTH
      ? input.slice(0, NOTIFY_EVENT_MAX_STRING_LENGTH)
      : input;
  const sanitized = sanitizeNotificationText(truncated);
  if (sanitized === truncated) {
    return { value: sanitized, redacted: false, matchCount: 0 };
  }
  return {
    value: sanitized,
    redacted: true,
    matchCount: Math.max(
      1,
      countRedactionMarkers(sanitized) - countRedactionMarkers(truncated),
    ),
  };
}

/** 收集器：稳定路径 + 命中次数（不含原文）。 */
interface RedactionAccumulator {
  redactedFields: string[];
  matchCount: number;
}

function recordRedaction(
  acc: RedactionAccumulator,
  path: string,
  matchCount: number,
): void {
  acc.redactedFields.push(path);
  acc.matchCount += matchCount;
}

/**
 * 路径里的键名同样过一遍脱敏：事件键名理论上是代码常量，但审计是多人可见的
 * append-only 读面，不能假设键名一定不含敏感片段（例如 `apiKey=…` 被当作键）。
 */
function pathSegmentForKey(key: string): string {
  return sanitizeNotificationText(key);
}

/**
 * 递归收敛 + 脱敏单个事件值（内部的纯函数，由 `sanitizePersonalAutomationEvent`
 * 入口调用；调用方不要直接使用）。
 *
 * JSON 语义对齐：
 *  - `null` / boolean / 有限 number 原样；`NaN` / `±Infinity` → `null`；
 *  - `Date` → ISO 字符串（无效日期 → `null`）；
 *  - `undefined` / function / symbol → `undefined`（对象里省略，数组里写 `null`）；
 *  - bigint → 字符串形态再过脱敏（JSON 不能直接序列化 bigint）；
 *  - 循环引用 / 重复引用 → `[CIRCULAR]`（`seen` 为全遍历共享集合，顺带把
 *    共享子树的指数展开收敛为线性）；
 *  - 容器深度超限 → `[TRUNCATED_DEPTH]`（占位是纯标记，绝不透传深层原文）。
 */
function sanitizeEventValue(
  value: unknown,
  path: string,
  depth: number,
  seen: WeakSet<object>,
  acc: RedactionAccumulator,
): unknown {
  if (value === null) return null;

  const type = typeof value;
  if (type === "string") {
    const result = sanitizeString(value as string);
    if (result.redacted) recordRedaction(acc, path, result.matchCount);
    return result.value;
  }
  if (type === "number") {
    return Number.isFinite(value as number) ? value : null;
  }
  if (type === "boolean") return value;
  if (type === "bigint") {
    const result = sanitizeString(String(value));
    if (result.redacted) recordRedaction(acc, path, result.matchCount);
    return result.value;
  }
  // undefined / function / symbol：JSON 不可序列化，调用方按容器语义丢弃。
  if (type !== "object") return undefined;

  // 容器：超过深度上限整体替换为占位（深层字符串不再展开，也就不可能泄漏）。
  if (depth >= NOTIFY_EVENT_MAX_DEPTH) {
    return NOTIFY_EVENT_DEPTH_PLACEHOLDER;
  }

  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? value.toISOString() : null;
  }

  const container = value as object;
  if (seen.has(container)) return NOTIFY_EVENT_CIRCULAR_PLACEHOLDER;
  seen.add(container);

  if (Array.isArray(container)) {
    const out: unknown[] = [];
    const length = Math.min(container.length, NOTIFY_EVENT_MAX_ARRAY_ITEMS);
    for (let index = 0; index < length; index += 1) {
      const child = sanitizeEventValue(
        container[index],
        `${path}[${index}]`,
        depth + 1,
        seen,
        acc,
      );
      out.push(child === undefined ? null : child);
    }
    return out;
  }

  let keys: string[];
  try {
    // 排序后截断：同一份输入永远得到同一组保留键（路径与审计可复现）。
    keys = Object.keys(container).sort().slice(0, NOTIFY_EVENT_MAX_OBJECT_KEYS);
  } catch {
    // 极端对象（Proxy 反射陷阱抛错）：不展开，也不透传原文。
    return NOTIFY_EVENT_UNSERIALIZABLE_PLACEHOLDER;
  }

  const record: Record<string, unknown> = {};
  for (const key of keys) {
    let rawChild: unknown;
    try {
      rawChild = (container as Record<string, unknown>)[key];
    } catch {
      // getter 抛错：该键按不可序列化处理（省略），不影响同一层的其他键。
      continue;
    }
    const child = sanitizeEventValue(
      rawChild,
      `${path}.${pathSegmentForKey(key)}`,
      depth + 1,
      seen,
      acc,
    );
    if (child === undefined) continue;
    // defineProperty 而不是 `record[key] = child`：键名 `__proto__` 等不会触发
    // 原型 setter，避免把事件数据写进对象原型链。
    Object.defineProperty(record, key, {
      value: child,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return record;
}

/** 事件脱敏结果：值始终是 JSON 可序列化的有界结构。 */
export interface PersonalAutomationEventSanitizeResult {
  value: unknown;
  /** 发生实际脱敏的稳定路径（如 `event.payload.error`），不含原文。 */
  redactedFields: string[];
  /** 命中总次数（同一字段多个 secret 计多次）。 */
  matchCount: number;
}

/**
 * 事件 payload 递归脱敏（入口）。
 *
 * 根路径固定为 `event`，因此返回的 `redactedFields` 可直接与站内通知 payload
 * 的 `event` 字段对应；`depth = 0` 即根对象本身。
 */
export function sanitizePersonalAutomationEvent(
  event: unknown,
): PersonalAutomationEventSanitizeResult {
  const acc: RedactionAccumulator = { redactedFields: [], matchCount: 0 };
  const value = sanitizeEventValue(
    event,
    "event",
    0,
    new WeakSet<object>(),
    acc,
  );
  return {
    value,
    redactedFields: acc.redactedFields,
    matchCount: acc.matchCount,
  };
}

export interface PersonalAutomationNotifySanitizeInput {
  title: string;
  body: string;
  event: unknown;
}

/** 站内通知内容脱敏结果（title / body / event 均为脱敏后的最终值）。 */
export interface PersonalAutomationNotifySanitizeResult {
  title: string;
  body: string;
  /** 事件根不是对象时回落为 `{}`（payload 契约恒定是对象）。 */
  event: Record<string, unknown>;
  redactedFields: string[];
  matchCount: number;
}

/**
 * notify 动作出站内容脱敏（`performAction` 的唯一入口）。
 *
 * 顺序固定为 `title` → `body` → `event`（对象键按字母序、数组按下标），
 * `redactedFields` 因此稳定可复现，适合写 append-only 审计与测试断言。
 */
export function sanitizePersonalAutomationNotify(
  input: PersonalAutomationNotifySanitizeInput,
): PersonalAutomationNotifySanitizeResult {
  const acc: RedactionAccumulator = { redactedFields: [], matchCount: 0 };

  const title = sanitizeString(input.title);
  if (title.redacted) recordRedaction(acc, "title", title.matchCount);

  const body = sanitizeString(input.body);
  if (body.redacted) recordRedaction(acc, "body", body.matchCount);

  const event = sanitizeEventValue(
    input.event,
    "event",
    0,
    new WeakSet<object>(),
    acc,
  );
  const eventRecord =
    event !== null && typeof event === "object" && !Array.isArray(event)
      ? (event as Record<string, unknown>)
      : {};

  return {
    title: title.value,
    body: body.value,
    event: eventRecord,
    redactedFields: acc.redactedFields,
    matchCount: acc.matchCount,
  };
}
