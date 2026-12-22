/**
 * R31 intervention / AskUserCard 局部文案（zh/en 成对；不编辑全局 texts.ts）。
 * 跟随 resolveRendererLocale 同一 locale 机制；缺键回退键名。
 */
import { resolveRendererLocale } from '../../i18n';
import type { InterventionStatus } from './intervention';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

export const INTERVENTION_TEXTS_ZH = {
  'intervention.status.pending': '待回答',
  'intervention.status.answered': '已回答',
  'intervention.status.declined': '已拒绝',
  'intervention.status.timed_out': '已超时',
  'intervention.status.withdrawn': '已撤回',
  'intervention.status.unavailable': '不可用',
  'intervention.ask.title': '请示',
  'intervention.ask.questionFallback': '需要你决定',
  'intervention.ask.optionsLabel': '选项',
  'intervention.ask.answerLabel': '你的回答',
  'intervention.ask.answerPlaceholder': '输入回答，或选择上面的选项',
  'intervention.ask.submit': '提交回答',
  'intervention.ask.decline': '拒绝',
  'intervention.ask.submitting': '提交中…',
  'intervention.ask.busy': '提交中，请稍候…',
  'intervention.ask.openDecision': '去工作台裁决',
  'intervention.ask.noChannel': '当前客户端没有提问提交通道，仅可查看；请前往工作台裁决。',
  'intervention.ask.answerRequired': '请先输入回答或选择一个选项',
  'intervention.ask.failedUnknown': '提交失败',
  'intervention.ask.terminal.answered': '此提问已回答，不能再提交。',
  'intervention.ask.terminal.declined': '此提问已拒绝，不能再提交。',
  'intervention.ask.terminal.timed_out': '此提问已超时，不能再回答。',
  'intervention.ask.terminal.withdrawn': '请求已撤回或已失效，不能再回答。',
  'intervention.ask.terminal.unavailable': '请求当前不可回答（状态未知或数据不完整）。',
} satisfies Record<string, TextEntry>;

export type InterventionTextKey = keyof typeof INTERVENTION_TEXTS_ZH;

export const INTERVENTION_TEXTS_EN: Record<InterventionTextKey, TextEntry> = {
  'intervention.status.pending': 'Awaiting answer',
  'intervention.status.answered': 'Answered',
  'intervention.status.declined': 'Declined',
  'intervention.status.timed_out': 'Timed out',
  'intervention.status.withdrawn': 'Withdrawn',
  'intervention.status.unavailable': 'Unavailable',
  'intervention.ask.title': 'Decision request',
  'intervention.ask.questionFallback': 'Your decision is needed',
  'intervention.ask.optionsLabel': 'Options',
  'intervention.ask.answerLabel': 'Your answer',
  'intervention.ask.answerPlaceholder': 'Type an answer, or choose an option above',
  'intervention.ask.submit': 'Submit answer',
  'intervention.ask.decline': 'Decline',
  'intervention.ask.submitting': 'Submitting…',
  'intervention.ask.busy': 'Submitting, please wait…',
  'intervention.ask.openDecision': 'Decide in workbench',
  'intervention.ask.noChannel': 'This client has no channel to submit an answer; view only, or decide in the workbench.',
  'intervention.ask.answerRequired': 'Enter an answer or choose an option first',
  'intervention.ask.failedUnknown': 'Submission failed',
  'intervention.ask.terminal.answered': 'This request was answered and can no longer be submitted.',
  'intervention.ask.terminal.declined': 'This request was declined and can no longer be submitted.',
  'intervention.ask.terminal.timed_out': 'This request timed out and can no longer be answered.',
  'intervention.ask.terminal.withdrawn': 'This request was withdrawn or is no longer valid; it cannot be answered.',
  'intervention.ask.terminal.unavailable': 'This request cannot be answered right now (unknown state or incomplete data).',
};

export function interventionT(
  key: InterventionTextKey,
  ...args: (string | number | boolean)[]
): string {
  const locale = typeof navigator === 'undefined'
    ? 'zh'
    : resolveRendererLocale(() => navigator.language);
  const table: Record<string, TextEntry> = locale === 'en' ? INTERVENTION_TEXTS_EN : INTERVENTION_TEXTS_ZH;
  const entry = table[key];
  if (entry == null) return key;
  return typeof entry === 'function' ? String(entry(...args)) : entry;
}

const STATUS_TEXT_KEYS: Record<InterventionStatus, InterventionTextKey> = {
  pending: 'intervention.status.pending',
  answered: 'intervention.status.answered',
  declined: 'intervention.status.declined',
  timed_out: 'intervention.status.timed_out',
  withdrawn: 'intervention.status.withdrawn',
  unavailable: 'intervention.status.unavailable',
};

/** 归一化状态 → 文案（ask 口径：pending=待回答）；未知状态回退键名。 */
export function interventionStatusText(status: InterventionStatus): string {
  return interventionT(STATUS_TEXT_KEYS[status] ?? 'intervention.status.unavailable');
}

const TERMINAL_HINT_KEYS: Record<Exclude<InterventionStatus, 'pending'>, InterventionTextKey> = {
  answered: 'intervention.ask.terminal.answered',
  declined: 'intervention.ask.terminal.declined',
  timed_out: 'intervention.ask.terminal.timed_out',
  withdrawn: 'intervention.ask.terminal.withdrawn',
  unavailable: 'intervention.ask.terminal.unavailable',
};

/** 终态解释（空串 = pending，仍可回答）。 */
export function interventionTerminalHint(status: InterventionStatus): string {
  if (status === 'pending') return '';
  return interventionT(TERMINAL_HINT_KEYS[status]);
}
