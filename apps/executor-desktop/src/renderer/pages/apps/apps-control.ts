/**
 * B-UI 应用启停纯逻辑（主线 B §B-UI）。
 *
 * 只放不依赖 React / IPC 的判据与定位函数，供 AppsPage 消费、selftest 直接驱动。
 * 与 status-helpers.appControlVisibility 共用同一组可选方法别名，保证「判据说
 * buttons」与「handleAppControl 真能调到方法」永远一致，不会出现可见却点了没反应。
 */
import type { AppEntry, AppGroup, DisplayRunStatus, RunningMap } from './apps-helpers';

/** 与 appControlVisibility 同序同源的方法别名（B-BRIDGE 暴露 startApp/stopApp）。 */
export const START_METHOD_ALIASES = ['startApp', 'appStart'] as const;
export const STOP_METHOD_ALIASES = ['stopApp', 'appStop'] as const;

export type AppControlAction = 'start' | 'stop';
/**
 * B-BRIDGE 契约：channel apps:start / apps:stop 的签名是 (appId, releaseKey)，
 * 主进程从 listDeployedApps 权威清单按这两个字段解析 deploymentId，
 * 渲染层传来的 deploymentId 一律忽略（防伪造）。绝不手拼定位字段。
 */
export type AppControlInvoke = (
  appId: string,
  releaseKey: string,
) => Promise<{ ok?: boolean; error?: string } | void>;
export type AppControlLocator = { appId: string; releaseKey: string };

function pickInvoke(api: unknown, aliases: readonly string[]): AppControlInvoke | null {
  if (!api || typeof api !== 'object') return null;
  const record = api as Record<string, unknown>;
  for (const key of aliases) {
    if (typeof record[key] === 'function') return record[key] as AppControlInvoke;
  }
  return null;
}

/** 解析本次动作真正要调用的 IPC 方法；缺一即返回 null（fail-closed）。 */
export function resolveAppControlInvoke(
  api: unknown,
  action: AppControlAction,
): AppControlInvoke | null {
  return action === 'start'
    ? pickInvoke(api, START_METHOD_ALIASES)
    : pickInvoke(api, STOP_METHOD_ALIASES);
}

/**
 * 真按钮判据：start 与 stop 两个方法都在才返回 true。
 * 与 status-helpers.appControlVisibility 的 'buttons' 分支严格同义，
 * selftest 交叉断言两条路径不会漂移。
 */
export function hasRealAppControl(api: unknown): boolean {
  return Boolean(
    resolveAppControlInvoke(api, 'start') && resolveAppControlInvoke(api, 'stop'),
  );
}

/**
 * IPC 定位元组：只从该行 app 记录里取权威字段，禁止拼接/猜测。
 * deploymentId 属于主进程权威清单字段，渲染层不传、也不参与 IPC 参数。
 */
export function controlLocatorOf(
  entry: Pick<AppEntry, 'appId' | 'releaseKey'> | null | undefined,
): AppControlLocator | null {
  if (!entry || typeof entry.appId !== 'string' || !entry.appId) return null;
  if (typeof entry.releaseKey !== 'string' || !entry.releaseKey) return null;
  return { appId: entry.appId, releaseKey: entry.releaseKey };
}

/**
 * 启停目标必须从该行 app 记录的权威字段取，绝不手拼/猜测。
 * - stop：优先命中 running map 里真正在跑的那条（用该行的 deploymentId 查，
 *   deploymentId 只作本地运行态定位，不进 IPC）。
 * - start：取当前版本 current，无 current 退回第一条。
 */
export function controlTargetOf(
  group: Pick<AppGroup, 'appId' | 'entries' | 'current'>,
  running: RunningMap,
  action: AppControlAction,
): AppEntry | null {
  const entries = group.entries ?? [];
  if (action === 'stop') {
    const live = entries.find((entry) => Boolean(running[entry.deploymentId]?.running));
    if (live) return live;
  }
  return group.current ?? entries[0] ?? null;
}

/** 行内状态徽标 / 紧凑行共用的状态 → i18n 键映射。 */
export const STATUS_LABEL_KEY: Record<DisplayRunStatus, string> = {
  running: 'appx.status.running',
  scheduled: 'appx.status.scheduled',
  stopped: 'appx.status.stopped',
  unknown: 'appx.runningUnknownStatus',
};

export function controlStatusLabelKey(status: DisplayRunStatus): string {
  return STATUS_LABEL_KEY[status];
}
