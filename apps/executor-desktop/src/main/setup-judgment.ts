/**
 * FR-09 主进程判据：托盘「打开配置」与 second-instance 共用的
 * 「用户已经走过连接流程」判定。
 *
 * 安全不变量（不可动摇）：`configured` 是向导完成置位点，且在
 * `config-sanitize.ts` 的 `RENDERER_IMMUTABLE_KEYS` 里——渲染层 / 注入脚本
 * 不可写，防止自称完成向导、跳过空 token / 空地址的启动检查。本模块
 * **绝不写 configured、也不放宽它的不可写性**；只在主进程「读配置决定
 * 要不要再弹向导」时，把配置页保存后可观察的事实 `adminApiUrl` 非空
 * 一并纳入判据。这样已通过配置页连接（configured 仍为 false）的用户
 * 不会再被重复弹 5 步向导。
 *
 * 纯函数、零依赖（不 import electron / config-store），selftest 可直接执行。
 */
export interface SetupConfigLike {
  configured?: unknown;
  adminApiUrl?: unknown;
}

/**
 * 「用户已走完连接流程」判据：
 *   - configured === true —— 向导完成置位点（主进程独占写入）；
 *   - adminApiUrl 非空字符串 —— 配置页保存后的可观察事实。
 * 二者取或；任何一侧非法/缺失都回落 false（fail-closed：宁可再弹一次向导，
 * 也不把空地址当成「已连接」）。
 */
export function hasCompletedSetup(config: SetupConfigLike | null | undefined): boolean {
  if (!config) return false;
  if (config.configured === true) return true;
  return typeof config.adminApiUrl === 'string' && config.adminApiUrl.trim().length > 0;
}

export type SetupEntryMode = 'wizard' | 'configured';

/**
 * 入口判据：托盘「打开配置」与 second-instance 必须共用本函数。
 * `forceWizard`（ACF_FORCE_WIZARD=1）**优先**走向导，既有 E2E 平台连接链路
 * 继续可用；否则已走完连接流程 → 'configured'（配置页 / 状态窗），
 * 未走完 → 'wizard'（首次连接流程）。
 */
export function setupEntryMode(config: SetupConfigLike | null | undefined, forceWizard: boolean): SetupEntryMode {
  if (forceWizard) return 'wizard';
  return hasCompletedSetup(config) ? 'configured' : 'wizard';
}
