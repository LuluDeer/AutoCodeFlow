import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  clampPage,
  clampPageSize,
} from "../../../common/utils/pagination-bounds.util";

const MAX_DEDUPE_KEY_LENGTH = 255;
const MAX_POLICY_VERSION_LENGTH = 64;

function bad(detail: string): AppError {
  return new AppError(ErrorCode.VALIDATION_FAILED, { detail });
}

/** 分页参数归一化（内部调用方也走同一钳制，不依赖 HTTP 管道）。 */
export function normalizePageParams(
  page: unknown,
  pageSize: unknown,
  fallbackPageSize = 20,
): { page: number; pageSize: number } {
  return {
    page: clampPage(page),
    pageSize: clampPageSize(pageSize, fallbackPageSize),
  };
}

/**
 * `dedupe_key` 归一化：去首尾空白，空串视同未传（NULL 不参与幂等）。
 * 超过 255 字符直接 400，避免 PG 22001 冒泡成 500。
 */
export function normalizeDedupeKey(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    throw bad("dedupeKey 必须是字符串");
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_DEDUPE_KEY_LENGTH) {
    throw bad(`dedupeKey 不能超过 ${MAX_DEDUPE_KEY_LENGTH} 字符`);
  }
  return trimmed;
}

/** 必填文本：去首尾空白后校验 1..max 字符。 */
export function normalizeRequiredText(
  raw: unknown,
  field: string,
  max: number,
): string {
  if (typeof raw !== "string") throw bad(`${field} 必须是字符串`);
  const trimmed = raw.trim();
  if (!trimmed) throw bad(`${field} 不能为空`);
  if (trimmed.length > max) throw bad(`${field} 不能超过 ${max} 字符`);
  return trimmed;
}

/** 可选文本：undefined/null/空白串 → null；否则去空白并校验长度。 */
export function normalizeOptionalText(
  raw: unknown,
  field: string,
  max: number,
): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") throw bad(`${field} 必须是字符串`);
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > max) throw bad(`${field} 不能超过 ${max} 字符`);
  return trimmed;
}

/** `policy_version` 列上限 64；空串视同 NULL。 */
export function normalizePolicyVersion(raw: unknown): string | null {
  return normalizeOptionalText(raw, "policyVersion", MAX_POLICY_VERSION_LENGTH);
}

/** `acceptance_criteria` 必须是 JSON object（非 null / 非数组）。 */
export function normalizeJsonObject(
  raw: unknown,
  field: string,
): Record<string, unknown> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw bad(`${field} 必须是 JSON object`);
  }
  try {
    JSON.stringify(raw);
  } catch {
    throw bad(`${field} 必须可 JSON 序列化`);
  }
  return raw as Record<string, unknown>;
}

/** 可空时间戳：接受 Date 或 ISO 字符串；非法输入 400 而不是 PG 22007。 */
export function parseOptionalDate(raw: unknown, field: string): Date | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) throw bad(`${field} 不是合法时间`);
    return raw;
  }
  if (typeof raw !== "string") throw bad(`${field} 必须是 ISO 时间字符串`);
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) throw bad(`${field} 不是合法时间`);
  return date;
}

/** `blocked` / `escalated` 必须有 SLA（服务层 400 闸；DB CHECK 是第二道）。 */
export function slaExpired(
  slaAt: Date | null | undefined,
  now: Date = new Date(),
): boolean {
  return slaAt instanceof Date && slaAt.getTime() <= now.getTime();
}

/**
 * class-transformer 的严格整数转换：只把「纯十进制整数字符串」转成 number。
 *
 * 为什么不用 `@Type(() => Number)`：它会把 `false`/`true` 分别转成 0/1，
 * 让 `expectedVersion: true` / `priority: false` 通过 `@IsInt`。本函数保留
 * 字符串表单的兼容（旧客户端/表单），但布尔、对象、数组原样返回交给
 * class-validator 拒绝。
 */
export function toStrictInt({ value }: { value: unknown }): unknown {
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    return Number(value);
  }
  return value;
}
