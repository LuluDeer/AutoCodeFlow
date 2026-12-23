/**
 * 失败轮次重试入口的独立文案（zh/en 成对）。
 * 不碰全局 texts.ts；缺键回退键名，口径与 texts-diag.ts 一致。
 */
import { resolveRendererLocale } from '../i18n';
import type { RetryTurnReason } from './conversation/retry-turn';

export type RetryTurnTextKey =
  | 'retryTurn.action'
  | 'retryTurn.description'
  | 'retryTurn.created'
  | `retryTurn.reason.${RetryTurnReason}`;

export const ZH: Record<string, string> = {
  'retryTurn.action': '重试本轮（新分支）',
  'retryTurn.description': '从本轮最近的用户提问创建新会话并自动起跑，原会话保持不变',
  'retryTurn.created': '已创建新分支并自动起跑',
  'retryTurn.reason.no-step': '本轮没有可用于分叉的用户步骤 ID',
  'retryTurn.reason.no-bridge': '当前执行器版本不支持分叉，请更新桌面端',
  'retryTurn.reason.busy': '正在处理，请稍候',
};

export const EN: Record<string, string> = {
  'retryTurn.action': 'Retry turn (new branch)',
  'retryTurn.description': 'Create a new session from the latest user prompt in this turn and start it; the original stays unchanged',
  'retryTurn.created': 'New branch created and started',
  'retryTurn.reason.no-step': 'No user step ID is available for this turn',
  'retryTurn.reason.no-bridge': 'This executor build does not support branching; update the desktop app',
  'retryTurn.reason.busy': 'Working, please wait',
};

export function tRetryTurn(key: RetryTurnTextKey): string {
  const locale = typeof navigator === 'undefined' ? 'zh' : resolveRendererLocale(() => navigator.language);
  return (locale === 'en' ? EN : ZH)[key] ?? key;
}

export function retryTurnReasonText(reason: RetryTurnReason): string {
  return tRetryTurn(`retryTurn.reason.${reason}`);
}
