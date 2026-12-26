import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";

/** 单用户允许配置的最大静默 kind/前缀条数。 */
export const MUTED_KINDS_MAX_ITEMS = 50;

/** 单条静默模式最大长度（对齐 `user_notification.kind` 的 varchar(64)）。 */
export const MUTED_KIND_MAX_LENGTH = 64;

/**
 * 合法静默模式：非空 kind 精确名，或带非空前缀的尾部通配 `*`（如 `employee.duty.*`）。
 * 刻意拒绝裸 `*`、空白字符与中段通配，防止用户误静音全部关键通知。
 */
export const MUTED_KIND_PATTERN = /^[a-zA-Z0-9._:-]+\*?$/;

/** 校验单条静默模式是否合法。 */
export function isValidMutedKindPattern(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= MUTED_KIND_MAX_LENGTH &&
    MUTED_KIND_PATTERN.test(trimmed)
  );
}

/**
 * 归一化并校验 `mutedKinds` 数组：去首尾空白、校验格式与长度、保序去重、强制条数上限 50。
 * 任一条目非法或超限时抛出 400 BadRequestException。
 */
export function normalizeMutedKinds(raw: readonly unknown[]): string[] {
  if (!Array.isArray(raw)) {
    throw new AppError(ErrorCode.NOTIFICATION_MUTED_KINDS_INVALID, {
      reason: "必须为字符串数组",
    });
  }
  if (raw.length > MUTED_KINDS_MAX_ITEMS) {
    throw new AppError(ErrorCode.NOTIFICATION_MUTED_KINDS_TOO_MANY, {
      max: MUTED_KINDS_MAX_ITEMS,
    });
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      throw new AppError(ErrorCode.NOTIFICATION_MUTED_KINDS_INVALID, {
        reason: "条目必须为字符串",
      });
    }
    const trimmed = item.trim();
    if (!isValidMutedKindPattern(trimmed)) {
      throw new AppError(ErrorCode.NOTIFICATION_MUTED_KINDS_INVALID, {
        reason: `无效条目 "${trimmed}"：需为非空（最长 ${MUTED_KIND_MAX_LENGTH} 字符）的精确类别或尾部 * 前缀`,
      });
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      normalized.push(trimmed);
    }
  }
  return normalized;
}

/**
 * 纯函数判定：某通知 `kind` 是否命中用户的个人静默列表 `mutedKinds`。
 *
 * 规则：
 * - 支持精确匹配（如 `"employee.duty.succeeded"`）；
 * - 支持尾部 `*` 通配前缀匹配（如 `"employee.duty.*"` 匹配 `"employee.duty.succeeded"`）；
 * - 空列表 / 空白条目 / 裸 `"*"` 均不命中（安全兜底）。
 */
export function isKindMuted(
  kind: string,
  mutedKinds: readonly string[] | null | undefined,
): boolean {
  if (!kind || !Array.isArray(mutedKinds) || mutedKinds.length === 0) {
    return false;
  }
  for (const raw of mutedKinds) {
    if (typeof raw !== "string") continue;
    const pattern = raw.trim();
    if (!pattern) continue;
    if (pattern.endsWith("*")) {
      const prefix = pattern.slice(0, -1);
      if (prefix.length > 0 && kind.startsWith(prefix)) {
        return true;
      }
    } else if (kind === pattern) {
      return true;
    }
  }
  return false;
}
