/**
 * C8：`@` 引用的局部双语文案（与 artifact-texts / employee-local-attachment-texts
 * 同款：zh/en 成对、键集由 MentionTextKey 收口，selftest 核对键位一致）。
 *
 * 不进共享 texts.ts：不同切片的键位互不拖累；这里只服务 composer 的引用浮层
 * 与「插不进草稿」的提示。
 */
import { resolveRendererLocale } from '../i18n';
import { EMPLOYEE_MENTION_DRAFT_MAX, type EmployeeMentionInsertReason } from './employee-mention';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

/** 提示色调（与既有 AttachmentNotice / Badge 的 tone 语义一致）。 */
export type MentionNoticeTone = 'warning' | 'danger' | 'neutral';

export interface MentionNotice {
  tone: MentionNoticeTone;
  message: string;
}

const ZH = {
  'mention.title': '@ 引用本会话',
  'mention.close': '关闭引用面板',
  'mention.group.artifact': '本会话产物',
  'mention.group.step': '最近步骤',
  'mention.artifact.unavailable': '暂无可引用产物',
  'mention.artifact.empty': '本会话还没有产物',
  'mention.step.empty': '还没有可引用的步骤',
  'mention.step.label': (seq: string | number | boolean) => `第 ${seq} 步`,
  'mention.step.untitled': '（该步骤暂无摘要）',
  'mention.hintNav': '↑/↓ 选择 · Enter 插入',
  'mention.hintClose': 'Esc 关闭',
  'mention.insert.noSpace': (limit: string | number | boolean) =>
    `草稿剩余空间不足（整条消息上限 ${limit} 字），未插入引用，原有内容未改动。`,
  'mention.insert.invalid': '引用位置已失效（草稿被改动过），请重新输入 @ 再选。',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'mention.title': '@ mention this session',
  'mention.close': 'Close the mention panel',
  'mention.group.artifact': 'Session artifacts',
  'mention.group.step': 'Recent steps',
  'mention.artifact.unavailable': 'No artifacts available to mention',
  'mention.artifact.empty': 'This session has no artifacts yet',
  'mention.step.empty': 'No steps to mention yet',
  'mention.step.label': (seq: string | number | boolean) => `Step ${seq}`,
  'mention.step.untitled': '(this step has no summary)',
  'mention.hintNav': '↑/↓ to move · Enter to insert',
  'mention.hintClose': 'Esc to close',
  'mention.insert.noSpace': (limit: string | number | boolean) =>
    `Not enough room left in the draft (message limit ${limit} characters), so nothing was inserted and your text is unchanged.`,
  'mention.insert.invalid': 'That mention spot is no longer valid (the draft changed). Type @ again and pick a row.',
};

export const EMPLOYEE_MENTION_TEXTS = { zh: ZH, en: EN } as const;

export type MentionTextKey = keyof typeof ZH;

/** 本地化取词（locale 判定与其它 employee texts 一致，异常回落 zh）。 */
export function tMention(
  key: MentionTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language) === 'en' ? 'en' : 'zh';
  } catch {
    locale = 'zh';
  }
  const entry = EMPLOYEE_MENTION_TEXTS[locale][key] as TextEntry | undefined;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}

/** 插入被拒 → 提示（预算不足是 danger，位置失效是 warning）。 */
export function describeMentionRejected(
  reason: EmployeeMentionInsertReason,
  limit: number = EMPLOYEE_MENTION_DRAFT_MAX,
): MentionNotice {
  switch (reason) {
    case 'no-space':
      return { tone: 'danger', message: tMention('mention.insert.noSpace', limit) };
    case 'invalid':
    default:
      return { tone: 'warning', message: tMention('mention.insert.invalid') };
  }
}
