/**
 * C5（Wave 30）SSE 连接状态行的局部双语文案。
 *
 * 与 `session-windowing-texts.ts` 同款（不进共享 texts.ts，zh/en 成对）。
 *
 * 文案口径（三种处置手段必须能被用户区分，见 r66 C5）：
 *  - 「重连中」= 等一会儿就好（主进程退避重连，最长 5s 一次）；
 *  - 「定时刷新」= 实时流已经不可用，界面靠 3s 轮询兜底，数据仍会更新；
 *  - 恢复后整行消失，不留一个「曾经断线」的历史噪声。
 *
 * 不写「网络错误」「连接失败」这类归因：渲染层并不知道断的是网络、后端还是鉴权，
 * 只知道实时流没接上。
 */
import { resolveRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'employee.stream.reconnecting': (
    attempt: string | number | boolean,
    seconds: string | number | boolean,
  ) => `第 ${attempt} 次重连，约 ${seconds} 秒`,
  'employee.stream.reconnectingNoDelay': (attempt: string | number | boolean) =>
    `第 ${attempt} 次重连`,
  'employee.stream.degraded': '实时更新已暂停，正在定时刷新',
  'employee.stream.badge.reconnecting': '重连中',
  'employee.stream.badge.degraded': '定时刷新',
  'employee.stream.statusLabel': '实时更新状态',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'employee.stream.reconnecting': (
    attempt: string | number | boolean,
    seconds: string | number | boolean,
  ) => `Reconnect #${attempt}, about ${seconds}s`,
  'employee.stream.reconnectingNoDelay': (attempt: string | number | boolean) =>
    `Reconnect #${attempt}`,
  'employee.stream.degraded': 'Live updates paused, refreshing on a timer',
  'employee.stream.badge.reconnecting': 'Reconnecting',
  'employee.stream.badge.degraded': 'Polling',
  'employee.stream.statusLabel': 'Live update status',
};

export type EmployeeStreamConnectionTextKey = keyof typeof ZH;

export const EMPLOYEE_STREAM_CONNECTION_TEXTS = { zh: ZH, en: EN } as const;

/** 与 tEmployee 同口径：无 navigator 时按 zh。 */
export function tStreamConnection(
  key: EmployeeStreamConnectionTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = EMPLOYEE_STREAM_CONNECTION_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}
