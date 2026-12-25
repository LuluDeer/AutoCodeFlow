/**
 * C3（Wave 28）员工会话标题 —— 模块局部双语文案（不进共享 texts.ts，不新增
 * EmployeeTextKey；口径与其它模块局部文案（session-paging / archive）一致）。
 */
import { resolveRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'title.rename': '重命名',
  'title.save': '保存',
  'title.cancel': '取消',
  'title.saving': '保存中…',
  'title.regenerate': '重新生成',
  'title.regenerating': '生成中…',
  'title.manualBadge': '已手动命名',
  'title.manualHint': '已手动命名：自动标题不会再覆盖它',
  'title.regenerateHint': '用首条消息重新生成自动标题（不会改动已手动命名的标题）',
  'title.current': (title: string | number | boolean) => `当前会话：${title}`,
  'title.untitled': '未命名会话',
  'title.inputLabel': '会话标题（1 到 255 字）',
  'title.placeholder': '输入新的会话标题',
  'title.empty': '标题不能为空',
  'title.tooLong': (max: string | number | boolean) => `标题最多 ${max} 字`,
  'title.count': (n: string | number | boolean, max: string | number | boolean) => `${n}/${max}`,
  'title.renameSuccess': '已重命名',
  'title.regenerateSuccess': '已重新生成标题',
  'title.renameUnavailable': '当前版本不支持重命名会话标题，请更新桌面端后重试。',
  'title.regenerateUnavailable': '当前版本不支持重新生成标题，请更新桌面端后重试。',
  'title.renameFailed': '重命名失败，请重试',
  'title.regenerateFailed': '重新生成失败，请重试',
} satisfies Record<string, TextEntry>;

export type SessionTitleTextKey = keyof typeof ZH;

const EN: Record<SessionTitleTextKey, TextEntry> = {
  'title.rename': 'Rename',
  'title.save': 'Save',
  'title.cancel': 'Cancel',
  'title.saving': 'Saving…',
  'title.regenerate': 'Regenerate',
  'title.regenerating': 'Generating…',
  'title.manualBadge': 'Manually named',
  'title.manualHint': 'Manually named: automatic titles no longer overwrite it',
  'title.regenerateHint': 'Regenerate an automatic title from the first message (a manually named title is never changed)',
  'title.current': (title: string | number | boolean) => `Current conversation: ${title}`,
  'title.untitled': 'Untitled conversation',
  'title.inputLabel': 'Conversation title (1 to 255 characters)',
  'title.placeholder': 'Enter a new conversation title',
  'title.empty': 'Title cannot be empty',
  'title.tooLong': (max: string | number | boolean) => `Title is limited to ${max} characters`,
  'title.count': (n: string | number | boolean, max: string | number | boolean) => `${n}/${max}`,
  'title.renameSuccess': 'Renamed',
  'title.regenerateSuccess': 'Title regenerated',
  'title.renameUnavailable': 'This version cannot rename conversation titles; update the desktop app and retry.',
  'title.regenerateUnavailable': 'This version cannot regenerate titles; update the desktop app and retry.',
  'title.renameFailed': 'Rename failed, please retry',
  'title.regenerateFailed': 'Regeneration failed, please retry',
};

export const SESSION_TITLE_TEXTS = { zh: ZH, en: EN } as const;

/** 当前界面语言下的会话标题文案（locale 判定失败一律回落中文，与 texts.ts 一致）。 */
export function tSessionTitle(
  key: SessionTitleTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = SESSION_TITLE_TEXTS[locale][key] as TextEntry;
  return typeof entry === 'function' ? entry(...args) : entry;
}
