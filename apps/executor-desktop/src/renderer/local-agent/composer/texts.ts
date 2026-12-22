/**
 * S3 Composer 本地文案（zh/en 成对）。新增文案只落本目录，不改全局 texts.ts/i18n.ts。
 */
import { resolveRendererLocale } from '../../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);
type Table = Record<string, TextEntry>;

const ZH = {
  'composer.mention.title': '引用工作区文件',
  'composer.mention.close': '关闭文件引用面板',
  'composer.mention.closeHint': '关闭 (Esc)',
  'composer.mention.empty': '当前工作区暂无可引用文件',
  'composer.mention.noMatch': '未找到匹配「{query}」的文件',
  'composer.mention.selected': '已选 {count}',
  'composer.mention.selectedMark': '已引用',
  'composer.mention.hintNav': '↑↓ 选择 · Enter 引用',
  'composer.mention.hintClose': 'Esc 关闭',
  'composer.mention.group.files': '文件',
  'composer.mention.group.dirs': '目录',
  'composer.slash.title': '快捷指令',
  'composer.slash.trigger': '快捷指令 (/)',
  'composer.slash.close': '关闭快捷指令面板',
  'composer.slash.closeHint': '关闭 (Esc)',
  'composer.slash.empty': '未找到匹配的指令',
  'composer.slash.hintNav': '↑↓ 选择 · Enter 确认',
  'composer.slash.hintClose': 'Esc 关闭',
  'composer.attach.add': '添加附件',
  'composer.attach.remove': '移除附件 {name}',
  'composer.attach.error.tooLarge': '附件「{name}」超过单个文件上限 {limit}',
  'composer.attach.error.total': '附件总大小超过上限 {limit}',
  'composer.attach.error.unsupported': '附件「{name}」类型不支持：仅图片与文本文件',
  'composer.attach.error.read': '附件「{name}」读取失败',
  'composer.attach.longPasted': '长文本已转为附件',
  'composer.attach.preview': '预览 {name}',
  'composer.context.label': '上下文',
  'composer.context.unknown': '—',
  'composer.context.unknownTitle': '上下文窗口未知',
  'composer.context.title': '已用 {used} / 窗口 {window} · {percent}%',
  'composer.thought.label': '思考档位',
  'composer.thought.title': '会话级思考档位，覆盖模型默认配置',
  'composer.thought.relayDisabled': '中继模型不支持思考档位（仅本地模型可设置）',
  'composer.thought.default': '跟随模型',
  'composer.thought.off': '关闭',
  'composer.permission.aria': '会话权限模式：{label}',
  'composer.permission.title': '会话权限模式：{label}（{description}）',
  'composer.permission.menu': '选择会话权限模式',
  'composer.permission.guarded.label': '按需审批',
  'composer.permission.guarded.description': '写入文件或执行命令前先弹窗确认',
  'composer.permission.plan.label': '计划只读',
  'composer.permission.plan.description': '仅阅读与分析代码，不修改文件也不执行命令',
  'composer.permission.full.label': '全部允许',
  'composer.permission.full.description': '自动执行命令与文件改动，不再逐项弹窗确认',
  'composer.permission.full.confirm': '开启后本会话将自动执行命令与文件改动，不再逐项弹窗',
  'composer.permission.confirm.cancel': '取消',
  'composer.permission.confirm.accept': '确认开启',
} as const satisfies Table;

const EN: Table = {
  'composer.mention.title': 'Reference workspace files',
  'composer.mention.close': 'Close file references',
  'composer.mention.closeHint': 'Close (Esc)',
  'composer.mention.empty': 'No referenceable files in this workspace',
  'composer.mention.noMatch': 'No files match “{query}”',
  'composer.mention.selected': '{count} selected',
  'composer.mention.selectedMark': 'Referenced',
  'composer.mention.hintNav': '↑↓ navigate · Enter reference',
  'composer.mention.hintClose': 'Esc to close',
  'composer.mention.group.files': 'Files',
  'composer.mention.group.dirs': 'Directories',
  'composer.slash.title': 'Quick commands',
  'composer.slash.trigger': 'Quick commands (/)',
  'composer.slash.close': 'Close quick commands',
  'composer.slash.closeHint': 'Close (Esc)',
  'composer.slash.empty': 'No matching commands',
  'composer.slash.hintNav': '↑↓ navigate · Enter confirm',
  'composer.slash.hintClose': 'Esc to close',
  'composer.attach.add': 'Add attachment',
  'composer.attach.remove': 'Remove attachment {name}',
  'composer.attach.error.tooLarge': 'Attachment “{name}” exceeds the {limit} per-file limit',
  'composer.attach.error.total': 'Attachments exceed the {limit} total limit',
  'composer.attach.error.unsupported': 'Unsupported attachment “{name}”: images and text files only',
  'composer.attach.error.read': 'Failed to read attachment “{name}”',
  'composer.attach.longPasted': 'Long text converted to an attachment',
  'composer.attach.preview': 'Preview {name}',
  'composer.context.label': 'Context',
  'composer.context.unknown': '—',
  'composer.context.unknownTitle': 'Context window unknown',
  'composer.context.title': 'Used {used} / window {window} · {percent}%',
  'composer.thought.label': 'Thinking level',
  'composer.thought.title': 'Session thinking level overrides the model default',
  'composer.thought.relayDisabled': 'Relay models do not support a thinking level (local models only)',
  'composer.thought.default': 'Follow model',
  'composer.thought.off': 'Off',
  'composer.permission.aria': 'Session permission: {label}',
  'composer.permission.title': 'Session permission: {label} ({description})',
  'composer.permission.menu': 'Choose session permission',
  'composer.permission.guarded.label': 'Ask each time',
  'composer.permission.guarded.description': 'Confirm before writing files or running commands',
  'composer.permission.plan.label': 'Plan / read-only',
  'composer.permission.plan.description': 'Read and analyze only; no file edits or commands',
  'composer.permission.full.label': 'Full access',
  'composer.permission.full.description': 'Run commands and edit files without per-item prompts',
  'composer.permission.full.confirm': 'This session will run commands and edit files without per-item confirmation',
  'composer.permission.confirm.cancel': 'Cancel',
  'composer.permission.confirm.accept': 'Enable',
};

export type ComposerTextKey = keyof typeof ZH;

export type ComposerLocale = 'zh' | 'en';

export function resolveComposerLocale(): ComposerLocale {
  return resolveRendererLocale(() => (
    typeof navigator === 'undefined' ? '' : navigator.language
  ));
}

function interpolate(entry: TextEntry, args: readonly (string | number | boolean)[]): string {
  if (typeof entry === 'function') return String(entry(...args));
  const namedOrder: string[] = [];
  return entry.replace(/\{(\d+|[A-Za-z]+)\}/g, (match, token: string) => {
    const index = /^\d+$/.test(token)
      ? Number(token)
      : (namedOrder.includes(token) ? namedOrder.indexOf(token) : (namedOrder.push(token) - 1));
    const value = args[index];
    return value === undefined ? match : String(value);
  });
}

export function tComposer(
  key: string,
  ...args: (string | number | boolean)[]
): string {
  const table: Table = resolveComposerLocale() === 'en' ? EN : ZH;
  const entry = table[key];
  return entry == null ? key : interpolate(entry, args);
}

export const COMPOSER_ZH_KEYS = Object.keys(ZH).sort();
export const COMPOSER_EN_KEYS = Object.keys(EN).sort();
