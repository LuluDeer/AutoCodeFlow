/**
 * R79（Wave 64）断流事实 → 一行可见状态（纯函数，无 React / 无 DOM）。
 *
 * 判据：
 *   1. 没有 lost 事实 ⇒ null（不占位；「没收到」不等于「健康」，只是没有这条事实）；
 *   2. 会话已是终态（succeeded/failed/aborted/budget_exceeded）⇒ null
 *      （终态页自己说话，断流提示不再喧宾夺主）；
 *   3. `recovered=true`（重连后的 synced 带回原因）⇒ 恢复提示（info）；
 *   4. 其余 ⇒ 中断提示；`resumable=false` 用 danger 且给「重新连接」动作。
 *
 * 纪律：不推断原因、不把 lost 当终态、不改会话 status（那是服务端的唯一事实）。
 */
import type { EmployeeStreamLostInfo, EmployeeStreamState } from './employee-stream-merge';
import { tStreamLost, type EmployeeStreamLostTextKey } from './employee-stream-lost-texts';

export type StreamLostKind = 'interrupted' | 'recovered';
export type StreamLostTone = 'warning' | 'danger' | 'info';

export interface StreamLostNotice {
  kind: StreamLostKind;
  tone: StreamLostTone;
  badge: string;
  text: string;
  /** 仅中断态有意义：服务端是否允许自动重连。 */
  resumable: boolean;
}

/** 组件与 selftest 共用的测试锚（改名即断言红）。 */
export const EMPLOYEE_STREAM_LOST_TESTID = 'employee-session-stream-lost';

const TERMINAL_STATUSES = new Set(['succeeded', 'failed', 'aborted', 'budget_exceeded']);

const REASON_KEYS: Record<string, EmployeeStreamLostTextKey> = {
  worker_exit: 'employee.stream.lost.reason.worker_exit',
  network_lost: 'employee.stream.lost.reason.network_lost',
  generation_lost: 'employee.stream.lost.reason.generation_lost',
  server_shutdown: 'employee.stream.lost.reason.server_shutdown',
};

function reasonText(reason: string): string {
  const key = REASON_KEYS[reason];
  return key ? tStreamLost(key) : tStreamLost('employee.stream.lost.reason.unknown');
}

function detailText(info: EmployeeStreamLostInfo): string {
  const parts: string[] = [];
  if (typeof info.exitCode === 'number') parts.push(`exitCode ${info.exitCode}`);
  if (typeof info.signal === 'string' && info.signal) parts.push(info.signal);
  return parts.length > 0 ? `（${parts.join(' / ')}）` : '';
}

export function streamLostNotice(
  state: EmployeeStreamState | null | undefined,
): StreamLostNotice | null {
  const lost = state?.lost ?? null;
  if (!lost) return null;
  const status = state?.detail?.session.status ?? '';
  if (TERMINAL_STATUSES.has(status)) return null;
  const reason = reasonText(lost.reason);
  if (lost.recovered) {
    return {
      kind: 'recovered',
      tone: 'info',
      badge: tStreamLost('employee.stream.lost.badgeRecovered'),
      text: tStreamLost('employee.stream.lost.recovered', reason),
      resumable: true,
    };
  }
  const tail = lost.resumable
    ? tStreamLost('employee.stream.lost.resuming')
    : tStreamLost('employee.stream.lost.notResumable');
  return {
    kind: 'interrupted',
    tone: lost.resumable ? 'warning' : 'danger',
    badge: tStreamLost('employee.stream.lost.badge'),
    text: tStreamLost('employee.stream.lost.interrupted', reason, detailText(lost), tail),
    resumable: lost.resumable,
  };
}