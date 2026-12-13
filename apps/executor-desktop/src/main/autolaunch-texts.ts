/**
 * TR-04：开机自启 enable/disable 失败时的用户可见文案（zh/en）。
 *
 * 失败反馈从 `autolaunch.ts` 统一走 `dialog.showErrorBox`（设置页与托盘两条
 * 入口共用同一实现——托盘没有行内 UI，原生对话框是两条路径都能承载的最小面）。
 * 文案单独成模块以便 selftest 直接驱动（不 import electron）。
 */

export type AutoLaunchAction = 'enable' | 'disable';

export interface AutoLaunchFailureText {
  title: string;
  body: string;
}

/** 失败详情上限：避免把超长 OS 错误原样灌进原生对话框。 */
export const AUTO_LAUNCH_ERROR_DETAIL_MAX = 200;

export function autoLaunchFailureText(
  locale: string | undefined,
  action: AutoLaunchAction,
  detail?: unknown,
): AutoLaunchFailureText {
  const en = String(locale ?? '').trim().toLowerCase().startsWith('en');
  const reason = typeof detail === 'string' && detail.trim() !== ''
    ? detail.trim().slice(0, AUTO_LAUNCH_ERROR_DETAIL_MAX)
    : '';
  if (en) {
    return {
      title: 'Launch at login could not be updated',
      body: `Failed to ${action} launch at login. Please check system permissions and try again.`
        + (reason ? `\n\nDetails: ${reason}` : ''),
    };
  }
  return {
    title: '开机自启设置失败',
    body: `无法${action === 'enable' ? '开启' : '关闭'}开机自动启动。请检查系统权限后重试。`
      + (reason ? `\n\n详情：${reason}` : ''),
  };
}
