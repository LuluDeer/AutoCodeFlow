import type { ChangeLedgerDiffField } from "./entities/change-ledger-entry.entity";

/**
 * 变更账本字段级 diff 与脱敏纯函数（无 Nest 依赖，便于单测）。
 *
 * 脱敏口径：
 *  - 键名命中敏感正则（secret / password / token / apiKey / private /
 *    credential / authorization / cookie 等）→ 快照与 diff 里值一律记 `'***'`，
 *    但保留「该键有变化」的事实（changeType 仍如实记录）；
 *  - 值本身为 Bearer 凭据 / 私钥形态的，同样脱敏。
 */

/** 敏感键名正则（大小写不敏感，驼峰 / 蛇形 / 横线都覆盖）。 */
export const SENSITIVE_KEY_PATTERN =
  /secret|password|passwd|token|api_?key|private|credential|authorization|cookie/i;

/** Bearer 凭据形态（值本身即敏感，与键名无关）。 */
const BEARER_VALUE_PATTERN = /^Bearer\s+\S+/i;

/** 私钥形态。 */
const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;

/** 易变噪声字段：不参与 diff 对比（时间戳 / 乐观锁版本 / 归属人等）。 */
export const DEFAULT_NOISE_FIELDS: ReadonlySet<string> = new Set([
  "id",
  "createdAt",
  "updatedAt",
  "version",
  "archivedAt",
  "updatedByUserId",
  "ownerUserId",
]);

/** 判断键名是否为敏感键。 */
export function isSensitiveKey(key: string): boolean {
  // `isSecret` 是布尔标记位（是否敏感），不是敏感值本身，不参与脱敏。
  if (key === "isSecret") return false;
  return SENSITIVE_KEY_PATTERN.test(key);
}

/** 判断值本身是否为敏感凭据形态（Bearer / 私钥）。 */
export function isSensitiveValue(value: unknown): boolean {
  if (typeof value !== "string") return false;
  return (
    BEARER_VALUE_PATTERN.test(value.trim()) || PRIVATE_KEY_PATTERN.test(value)
  );
}

function deepCloneRedacted(input: unknown, keyHint?: string): unknown {
  if (input === null || input === undefined) return input;
  if (Array.isArray(input)) {
    return input.map((item) => deepCloneRedacted(item, keyHint));
  }
  if (typeof input === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (isSensitiveKey(k)) {
        out[k] = "***";
        continue;
      }
      out[k] = deepCloneRedacted(v, k);
    }
    return out;
  }
  if (keyHint && isSensitiveKey(keyHint)) return "***";
  if (isSensitiveValue(input)) return "***";
  return input;
}

/**
 * 深拷贝快照并脱敏：敏感键 / 敏感值替换为 `'***'`，结构与其余值原样保留。
 * 落库前对 before / after 快照调用本函数。
 */
export function redactSnapshot<T>(input: T): T {
  return deepCloneRedacted(input) as T;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return `{${keys
      .map(
        (k) =>
          `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`,
      )
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function valueEqual(before: unknown, after: unknown): boolean {
  if (before === after) return true;
  if (before === null || after === null) return false;
  if (typeof before !== "object" || typeof after !== "object") return false;
  return stableStringify(before) === stableStringify(after);
}

/**
 * 计算两个快照的顶层字段级差异。
 *
 * - 噪声字段（时间戳 / 版本号等）按 `noiseFields` 剔除；
 * - before 缺键 → `added`；after 缺键 → `removed`；值不等 → `changed`；
 * - 入参快照应已脱敏；本函数不二次改写入参对象。
 */
export function diffSnapshots(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
  options?: { noiseFields?: ReadonlySet<string> },
): ChangeLedgerDiffField[] {
  const noiseFields = options?.noiseFields ?? DEFAULT_NOISE_FIELDS;
  const beforeObj = before ?? {};
  const afterObj = after ?? {};
  const keys = new Set<string>([
    ...Object.keys(beforeObj),
    ...Object.keys(afterObj),
  ]);
  const diffs: ChangeLedgerDiffField[] = [];

  for (const field of keys) {
    if (noiseFields.has(field)) continue;
    const beforeVal = Object.prototype.hasOwnProperty.call(beforeObj, field)
      ? beforeObj[field]
      : undefined;
    const afterVal = Object.prototype.hasOwnProperty.call(afterObj, field)
      ? afterObj[field]
      : undefined;

    if (beforeVal === undefined && afterVal === undefined) continue;

    let changeType: ChangeLedgerDiffField["changeType"];
    if (beforeVal === undefined) changeType = "added";
    else if (afterVal === undefined) changeType = "removed";
    else if (valueEqual(beforeVal, afterVal)) continue;
    else changeType = "changed";

    // 敏感字段保留「有变化」的事实，diff 前后值统一记 ***。
    const sensitive = isSensitiveKey(field);
    diffs.push({
      field,
      before: sensitive && beforeVal !== undefined ? "***" : beforeVal,
      after: sensitive && afterVal !== undefined ? "***" : afterVal,
      changeType,
    });
  }

  return diffs;
}
