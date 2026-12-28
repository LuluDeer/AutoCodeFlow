/**
 * C9 员工任务板就地更新的局部双语文案（与 proactive-texts.ts 同款：不进共享
 * texts.ts，zh/en 成对，键集由 TaskBoardEditTextKey 收口）。
 *
 * 文案纪律：「打回」是把状态改回排队中，**不是删除**——不得出现「删除」字样。
 */
import { resolveRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'taskboardEdit.action.done': '完成',
  'taskboardEdit.action.reopen': '打回',
  'taskboardEdit.action.note': '备注',
  'taskboardEdit.action.noteHide': '收起备注',
  'taskboardEdit.action.saveNote': '保存备注',
  'taskboardEdit.action.doneTitle': '把这条工作事实标记为已完成',
  'taskboardEdit.action.reopenTitle': '把状态改回排队中，可再次处理',
  'taskboardEdit.notePlaceholder': '一行备注，回车前的补充说明',
  'taskboardEdit.noteLabel': (note: string | number | boolean) => `备注：${note}`,
  'taskboardEdit.noteAria': '这一行的工作备注',
  'taskboardEdit.sending': '正在保存…',
  'taskboardEdit.conflict': '任务已被更新，请刷新后重试',
  'taskboardEdit.error.versionMissing': '这条记录缺少版本号，无法安全更新，请刷新后重试',
  'taskboardEdit.error.emptyNote': '备注为空时无需保存',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'taskboardEdit.action.done': 'Complete',
  'taskboardEdit.action.reopen': 'Reopen',
  'taskboardEdit.action.note': 'Note',
  'taskboardEdit.action.noteHide': 'Hide note',
  'taskboardEdit.action.saveNote': 'Save note',
  'taskboardEdit.action.doneTitle': 'Mark this work fact as completed',
  'taskboardEdit.action.reopenTitle': 'Set the status back to queued so it can be picked up again',
  'taskboardEdit.notePlaceholder': 'One-line note',
  'taskboardEdit.noteLabel': (note: string | number | boolean) => `Note: ${note}`,
  'taskboardEdit.noteAria': 'Work note for this row',
  'taskboardEdit.sending': 'Saving…',
  'taskboardEdit.conflict': 'This task was updated elsewhere. Refresh and try again.',
  'taskboardEdit.error.versionMissing': 'This row has no version, so it cannot be updated safely. Refresh and try again.',
  'taskboardEdit.error.emptyNote': 'The note is empty, nothing to save.',
};

export type TaskBoardEditTextKey = keyof typeof ZH;

export const TASK_BOARD_EDIT_TEXTS = { zh: ZH, en: EN } as const;

/** 与 tEmployee 同口径：无 navigator 时按 zh。 */
export function tTaskBoardEdit(
  key: TaskBoardEditTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = TASK_BOARD_EDIT_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}
