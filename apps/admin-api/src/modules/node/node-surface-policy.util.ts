import { timingSafeEqual } from "node:crypto";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { getEnvVar } from "../../config/env";

/** 单个命令名的合法格式（点分命名空间，小写字母开头，最长 80 字符）。 */
export const NODE_COMMAND_NAME_RE =
  /^[a-z][a-z0-9_-]{0,31}(?:\.[a-z][a-z0-9_-]{0,47}){0,3}$/;

/** 单次申报/审批允许的命令数量上限，防止超大载荷膨胀 JSONB。 */
export const MAX_NODE_COMMANDS = 128;

/** 设备公钥 SHA-256 十六进制摘要格式（64 位小写 hex）。 */
export const PUBLIC_KEY_SHA256_RE = /^[a-f0-9]{64}$/;

/**
 * 平台默认允许的个人节点命令白名单基线。
 *
 * 生效命令始终遵循三方严格交集：`declared ∩ approved ∩ platformAllowlist`。
 * 运维可通过环境变量 `NODE_COMMAND_PLATFORM_ALLOWLIST`（逗号分隔）显式收紧或覆盖；
 * 当环境变量被显式设为空字符串时，按 fail-closed 返回空数组（全部禁止）。
 */
export const DEFAULT_NODE_PLATFORM_ALLOWLIST: readonly string[] = Object.freeze(
  [
    "app.launch",
    "browser.click",
    "browser.navigate",
    "browser.open",
    "browser.snapshot",
    "clipboard.read",
    "clipboard.write",
    "fs.list",
    "fs.read",
    "fs.search",
    "fs.stat",
    "fs.write",
    "gui.click",
    "gui.hotkey",
    "gui.type",
    "notify.send",
    "process.list",
    "screen.capture",
    "shell.exec",
    "system.info",
  ],
);

/**
 * 归一化命令集合：去空白、转小写、过滤非字符串与空项、去重并按字典序排序。
 * 适用于容错读取数据库历史 JSONB 列或策略白名单。
 */
export function normalizeCommandList(
  raw: readonly unknown[] | null | undefined,
): string[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const unique = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().toLowerCase();
    if (!trimmed) continue;
    unique.add(trimmed);
  }
  return [...unique].sort();
}

/**
 * 严格校验客户端/接口传入的命令列表，全部归一化并去重排序；
 * 任一非法命令名或数量超限立即 fail-fast 抛出 `VALIDATION_FAILED`。
 */
export function assertValidCommandList(
  raw: readonly string[] | null | undefined,
  fieldName = "commands",
): string[] {
  if (raw === null || raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `${fieldName} must be an array of command names`,
    });
  }
  if (raw.length > MAX_NODE_COMMANDS) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `${fieldName} exceeds maximum allowed count (${MAX_NODE_COMMANDS})`,
    });
  }
  const unique = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `${fieldName} must contain only strings`,
      });
    }
    const normalized = item.trim().toLowerCase();
    if (
      !normalized ||
      normalized.length > 80 ||
      !NODE_COMMAND_NAME_RE.test(normalized)
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `invalid command name '${item}' in ${fieldName}`,
      });
    }
    unique.add(normalized);
  }
  return [...unique].sort();
}

/**
 * 归一化设备公钥 SHA-256 摘要（空值返回 `null`，非空必须为 64 位十六进制串）。
 */
export function normalizePublicKeySha256(
  raw: string | null | undefined,
): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  if (!PUBLIC_KEY_SHA256_RE.test(trimmed)) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail:
        "publicKeySha256 must be a 64-character lowercase hex SHA-256 digest",
    });
  }
  return trimmed;
}

/**
 * 恒定时间比较两个公钥 SHA-256 摘要是否一致（空值语义：`null === null` 视为一致，
 * 一侧为空一侧非空视为变更，触发前序 pending 取代）。
 */
export function publicKeyDigestsEqual(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  const a = typeof left === "string" ? left.trim().toLowerCase() : "";
  const b = typeof right === "string" ? right.trim().toLowerCase() : "";
  if (a.length === 0 && b.length === 0) return true;
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

/**
 * 解析平台级命令白名单：
 *  - 显式传入 `override` 时优先使用（空数组按 fail-closed 保留为空）；
 *  - 否则读取 `NODE_COMMAND_PLATFORM_ALLOWLIST`（若显式设为空串则 fail-closed 返回 `[]`）；
 *  - 未配置时回落 `DEFAULT_NODE_PLATFORM_ALLOWLIST`。
 */
export function resolvePlatformCommandAllowlist(
  override?: readonly string[] | null,
  envValue: string | undefined = getEnvVar("NODE_COMMAND_PLATFORM_ALLOWLIST"),
): string[] {
  if (override !== undefined && override !== null) {
    return normalizeCommandList(override);
  }
  if (envValue !== undefined) {
    const trimmed = envValue.trim();
    if (!trimmed) return [];
    return normalizeCommandList(trimmed.split(","));
  }
  return [...DEFAULT_NODE_PLATFORM_ALLOWLIST];
}

/**
 * 三方严格交集：`declared ∩ approved ∩ platformAllowlist`。
 *
 * 零漂移 fail-closed 语义：三方中任意一方为空或缺失，最终生效集合必为空数组，
 * 绝不会将空白名单误解为「全部放行」。
 */
export function computeEffectiveCommands(
  declared: readonly string[] | null | undefined,
  approved: readonly string[] | null | undefined,
  platformAllowlist: readonly string[] | null | undefined,
): string[] {
  const declaredList = normalizeCommandList(declared);
  const approvedList = normalizeCommandList(approved);
  const platformList = normalizeCommandList(platformAllowlist);
  if (
    declaredList.length === 0 ||
    approvedList.length === 0 ||
    platformList.length === 0
  ) {
    return [];
  }
  const approvedSet = new Set(approvedList);
  const platformSet = new Set(platformList);
  return declaredList.filter(
    (cmd) => approvedSet.has(cmd) && platformSet.has(cmd),
  );
}

/** 节点声明命令面与已批命令面的差集快照。 */
export interface CommandSurfaceDiff {
  /** 归一化后的最新声明命令集合。 */
  declared: string[];
  /** 原封不动保留的已批命令集合（升级申报新命令不中断已有授权）。 */
  preservedApproved: string[];
  /** 同时存在于 `declared` 与 `prevApproved` 中的已批命令。 */
  activeApproved: string[];
  /** 曾获批准但本次声明中已下线/移除的命令。 */
  removedFromDeclared: string[];
  /** 仅包含本次新增、尚未批准的命令（落入 `pending_commands_json`）。 */
  newlyPending: string[];
  /** 是否存在待审批的新增能力漂移。 */
  hasPendingDrift: boolean;
}

/**
 * 计算桌面端升级上报 `nextDeclared` 相对既有 `prevApproved` 的零漂移差集：
 *  - `preservedApproved` 保持不变，确保既有已批能力零中断；
 *  - 仅 `nextDeclared \ prevApproved` 进入 `newlyPending` 挂起待审；
 *  - 曾经挂起但本次不再声明的命令自动从 `newlyPending` 清除，消除过期噪音。
 */
export function diffDeclaredCommandSurface(
  prevApproved: readonly string[] | null | undefined,
  nextDeclared: readonly string[] | null | undefined,
): CommandSurfaceDiff {
  const preservedApproved = normalizeCommandList(prevApproved);
  const declared = normalizeCommandList(nextDeclared);
  const approvedSet = new Set(preservedApproved);
  const declaredSet = new Set(declared);

  const activeApproved = declared.filter((cmd) => approvedSet.has(cmd));
  const newlyPending = declared.filter((cmd) => !approvedSet.has(cmd));
  const removedFromDeclared = preservedApproved.filter(
    (cmd) => !declaredSet.has(cmd),
  );

  return {
    declared,
    preservedApproved,
    activeApproved,
    removedFromDeclared,
    newlyPending,
    hasPendingDrift: newlyPending.length > 0,
  };
}
