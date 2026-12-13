/**
 * TR-07：主进程一次性「关闭窗口 = 应用留在系统托盘」教育文案与判定。
 *
 * 背景（R392 托盘审计）：首次关闭教育原先只挂在渲染层自定义 X 的
 * `requestClose()`；Alt+F4 / Cmd+W / 任务栏关闭直接走 `BrowserWindow.close()`，
 * 窗口被销毁前没有任何主进程拦截，用户从未见过「应用会留在托盘」。
 *
 * 本模块保持零 electron 依赖（同 tray-texts / ui-texts 的可测性纪律）：
 * 文案 zh/en 成对、标记文件解析、close 拦截决策都是纯函数，selftest 可直接
 * 驱动；真正的 `dialog.showMessageBox` 与文件 I/O 留在 window-manager.ts。
 *
 * TR-06 的「打开工作台但未配置中台地址」原生提示文案也收在这里——两处都是
 * 主进程面向用户的一次性教育/提示，避免再往渲染层 i18n.ts 加键（本轮要求
 * renderer/i18n.ts 0 增量）。
 */
import type { UiLocale } from './ui-language';

/** TR-07：关闭窗口前的一次性托盘驻留教育。 */
export interface CloseTipTexts {
  title: string;
  message: string;
  detail: string;
  confirm: string;
}

export const CLOSE_TIP_TEXTS: Record<UiLocale, CloseTipTexts> = {
  zh: {
    title: '关闭窗口',
    message: '窗口会关闭，应用会留在系统托盘。',
    detail: '右键点击托盘图标可以随时打开窗口或退出应用。',
    confirm: '知道了',
  },
  en: {
    title: 'Close window',
    message: 'The window will close and the app will stay in the system tray.',
    detail: 'Right-click the tray icon to reopen the window or quit the app.',
    confirm: 'Got it',
  },
};

/** TR-06：adminApiUrl 缺失/非法时，托盘「打开工作台」的用户可见回落。 */
export interface WorkbenchSetupTexts {
  title: string;
  message: string;
  detail: string;
  configure: string;
  cancel: string;
}

export const WORKBENCH_SETUP_TEXTS: Record<UiLocale, WorkbenchSetupTexts> = {
  zh: {
    title: '打开工作台',
    message: '请先配置中台地址',
    detail: '尚未配置有效的中台地址（adminApiUrl），无法打开工作台。请先完成配置后再试。',
    configure: '去配置',
    cancel: '取消',
  },
  en: {
    title: 'Open Workbench',
    message: 'Please configure the Admin API URL first',
    detail: 'A valid admin API URL (adminApiUrl) is not configured, so the workbench cannot be opened. Complete the setup and try again.',
    configure: 'Configure',
    cancel: 'Cancel',
  },
};

/**
 * 与渲染层 App.tsx 共用的 localStorage 键——**同一个一次性教育标记**。
 * 渲染层自定义 X 在气泡出现时先置 '1'；主进程读取它来放行本次关闭（不重复
 * 弹原生对话框），主进程教育后也会把 '1' 镜像回渲染层。
 */
export const CLOSE_TIP_STORAGE_KEY = 'acf-close-tip-shown';

/** 主进程持久化标记文件名（userData 下；跨重启仍然只教育一次）。 */
export const CLOSE_TIP_MARKER_FILE = 'close-tip-shown.json';

/** 解析主进程标记文件；损坏 / 缺字段一律按「未提示过」fail-open 到教育。 */
export function parseCloseTipMarker(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.trim() === '') return false;
  try {
    const parsed = JSON.parse(raw) as { shown?: unknown } | null;
    return parsed?.shown === true;
  } catch {
    return false;
  }
}

/** 写入主进程标记文件的序列化形态（只存布尔事实，不存用户/窗口信息）。 */
export function serializeCloseTipMarker(): string {
  return JSON.stringify({ shown: true });
}

export type CloseInterceptAction = 'allow' | 'block-pending' | 'educate';

/**
 * TR-07 的核心决策（纯函数）：
 *   · 正在退出（before-quit 后）→ 放行，绝不能把退出流程拦死；
 *   · 本会话/历史已提示过 → 放行（第二次关闭不再弹）；
 *   · 已有一次教育对话框在飞 → 吞掉重复 close（避免连点弹两次）；
 *   · 其余 → 拦截并展示一次性教育。
 */
export function shouldInterceptClose(input: {
  isQuitting: boolean;
  alreadyShown: boolean;
  pending: boolean;
}): CloseInterceptAction {
  // 退出优先级最高：哪怕教育框正在显示，退出流程也必须能关窗（否则 app.quit
  // 会被一个等待用户点击的 native sheet 卡住）。
  if (input.isQuitting) return 'allow';
  if (input.pending) return 'block-pending';
  if (input.alreadyShown) return 'allow';
  return 'educate';
}
