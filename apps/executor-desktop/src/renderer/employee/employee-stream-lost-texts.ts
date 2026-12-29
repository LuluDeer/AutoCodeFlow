/**
 * R79（Wave 64）断流/恢复提示的局部双语文案。
 *
 * 与 `employee-stream-connection-texts.ts` 同款：不进共享 texts.ts，zh/en 成对。
 * 口径：只说服务端真的下发的事实（reason/exitCode/signal）；未知原因写「原因未知」，
 * 不把 IPC/网络/后端混为一谈。
 */
import { resolveRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'employee.stream.lost.badge': '实时更新已中断',
  'employee.stream.lost.badgeRecovered': '实时更新已恢复',
  'employee.stream.lost.ariaLabel': '实时流状态',
  'employee.stream.lost.retry': '重新连接',
  'employee.stream.lost.reason.worker_exit': '执行器进程已退出',
  'employee.stream.lost.reason.network_lost': '与执行器的连接中断',
  'employee.stream.lost.reason.generation_lost': '事件流世代丢失',
  'employee.stream.lost.reason.server_shutdown': '服务端已关闭',
  'employee.stream.lost.reason.unknown': '原因未知',
  'employee.stream.lost.interrupted': (
    reason: string | number | boolean,
    detail: string | number | boolean,
    tail: string | number | boolean,
  ) => `原因：${reason}${detail}${tail}`,
  'employee.stream.lost.resuming': '，正在自动重连',
  'employee.stream.lost.notResumable': '，不会自动重连，请手动重新连接',
  'employee.stream.lost.recovered': (reason: string | number | boolean) =>
    `实时更新已恢复（上次中断：${reason}）`,
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'employee.stream.lost.badge': 'Live updates interrupted',
  'employee.stream.lost.badgeRecovered': 'Live updates recovered',
  'employee.stream.lost.ariaLabel': 'Live stream status',
  'employee.stream.lost.retry': 'Reconnect',
  'employee.stream.lost.reason.worker_exit': 'Executor process exited',
  'employee.stream.lost.reason.network_lost': 'Connection to the executor was lost',
  'employee.stream.lost.reason.generation_lost': 'Stream generation lost',
  'employee.stream.lost.reason.server_shutdown': 'Server shut down',
  'employee.stream.lost.reason.unknown': 'Reason unknown',
  'employee.stream.lost.interrupted': (
    reason: string | number | boolean,
    detail: string | number | boolean,
    tail: string | number | boolean,
  ) => `Reason: ${reason}${detail}${tail}`,
  'employee.stream.lost.resuming': ', reconnecting automatically',
  'employee.stream.lost.notResumable': ', will not reconnect automatically. Reconnect manually.',
  'employee.stream.lost.recovered': (reason: string | number | boolean) =>
    `Live updates recovered (last interruption: ${reason})`,
};

export type EmployeeStreamLostTextKey = keyof typeof ZH;

export const EMPLOYEE_STREAM_LOST_TEXTS = { zh: ZH, en: EN } as const;

/** 与 tEmployee 同口径：无 navigator 时按 zh。 */
export function tStreamLost(
  key: EmployeeStreamLostTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = EMPLOYEE_STREAM_LOST_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}