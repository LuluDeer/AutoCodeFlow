/**
 * P2-B 租约纯函数（无 IO、无 Nest 依赖，可独立单测）。
 *
 * 这里集中处理三件最容易在分支里写错的事：
 *   ① TTL 归一化——负数/小数/超上限一律返回 null，由 service 转成
 *      `VALIDATION_FAILED`，绝不静默截断成 1 秒或 1 天；
 *   ② fencing token 比较——PG bigint 驱动返回字符串，直接用 `===` 或
 *      `Number()` 比较会在超过 2^53 后失真，统一用 `BigInt`；
 *   ③ TypeORM `query()` 的两种返回形态（`rows` / `[rows, affected]`）。
 */

/** 租约默认 TTL（秒）：工具层 acquire 的契约值。 */
export const DEFAULT_LEASE_TTL_SECONDS = 120;

/** TTL 下限（秒）：0 会让 CHECK `expires_at > created_at` 失败。 */
export const MIN_LEASE_TTL_SECONDS = 1;

/** TTL 上限（秒）：1 天，避免调用方用「永久租约」绕开续租。 */
export const MAX_LEASE_TTL_SECONDS = 86_400;

/** resource_key 列宽（迁移 234）。 */
export const MAX_RESOURCE_KEY_LENGTH = 255;

/** holder_run_id 列宽（迁移 234）。 */
export const MAX_HOLDER_RUN_ID_LENGTH = 128;

/**
 * 归一化 TTL：缺省取 120s；非法（非整数、越界）返回 null。
 *
 * 返回 null 而不是抛错，是为了让 service 能把错误转成带稳定码的
 * `VALIDATION_FAILED`，同时保持本文件零 Nest/错误码依赖。
 */
export function normalizeLeaseTtlSeconds(raw: unknown): number | null {
  if (raw === undefined || raw === null) return DEFAULT_LEASE_TTL_SECONDS;
  const value = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isInteger(value)) return null;
  if (value < MIN_LEASE_TTL_SECONDS || value > MAX_LEASE_TTL_SECONDS) {
    return null;
  }
  return value;
}

/** 归一化 resource_key：去首尾空白，1–255 字符；非法返回 null。 */
export function normalizeResourceKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const key = raw.trim();
  if (key.length < 1 || key.length > MAX_RESOURCE_KEY_LENGTH) return null;
  return key;
}

/** 归一化 holder_run_id：去首尾空白，1–128 字符；非法返回 null。 */
export function normalizeHolderRunId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const holder = raw.trim();
  if (holder.length < 1 || holder.length > MAX_HOLDER_RUN_ID_LENGTH) {
    return null;
  }
  return holder;
}

/** 可接受的 fencing token 入参形态（HTTP header 是 string，JSON body 是 number）。 */
export type FencingTokenInput = string | number | bigint;

/**
 * 归一化 fencing token：只接受正整数的十进制形态，返回规范字符串。
 *
 * 用字符串承载而非 number：PG bigint 超过 `Number.MAX_SAFE_INTEGER` 后
 * `Number()` 会静默丢精度，两个不同 token 可能被比较成相等。
 */
export function normalizeFencingToken(raw: unknown): string | null {
  if (typeof raw === "bigint") {
    return raw > 0n ? raw.toString() : null;
  }
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw > 0 ? String(raw) : null;
  }
  if (typeof raw === "string") {
    const token = raw.trim();
    return /^[1-9]\d*$/.test(token) ? token : null;
  }
  return null;
}

/** 两个 fencing token 是否相等（BigInt 比较，规避 number 精度）。 */
export function fencingTokensEqual(left: unknown, right: unknown): boolean {
  const a = normalizeFencingToken(left);
  const b = normalizeFencingToken(right);
  if (a === null || b === null) return false;
  return BigInt(a) === BigInt(b);
}

/** 租约是否已到期（`expires_at <= now`；非法时间按到期处理，fail-closed）。 */
export function isLeaseExpired(expiresAt: unknown, now: Date): boolean {
  const at =
    expiresAt instanceof Date ? expiresAt : new Date(String(expiresAt ?? ""));
  if (!Number.isFinite(at.getTime())) return true;
  return at.getTime() <= now.getTime();
}

/** 时间值 → ISO 字符串（响应与错误参数统一口径）。 */
export function toIsoString(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value ?? ""));
  return Number.isFinite(date.getTime()) ? date.toISOString() : "";
}

/**
 * 兼容 TypeORM/PG 的两种 `query()` 返回形态：
 *   · pg 驱动：`rows[]`；
 *   · 某些驱动/旧版本：`[rows[], affected]`。
 */
export function unwrapQueryRows<T>(result: unknown): T[] {
  if (Array.isArray(result) && Array.isArray(result[0])) {
    return result[0] as T[];
  }
  return Array.isArray(result) ? (result as T[]) : [];
}

/** PG boolean 可能是 `true` / `"t"`（视驱动与 raw SQL 而定）。 */
export function isPgTrue(value: unknown): boolean {
  return value === true || value === "t" || value === "true";
}
