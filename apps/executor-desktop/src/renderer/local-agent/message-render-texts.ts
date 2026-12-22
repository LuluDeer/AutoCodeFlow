/**
 * R30 对话/消息渲染组件可见文案（zh/en 成对，跟随 getRendererLocale）。
 *
 * 只服务 step-row-parts / conversation-message-parts / ConversationStep /
 * WorkbenchDock / MarkdownProse / WorkbenchComposer 六个组件；不编辑全局 texts.ts。
 * 文案与原硬编码逐字一致（中文），缺键回退键名。
 */
import { getRendererLocale } from '../i18n';

const ZH = {
  'messageRender.copy': '复制',
  'messageRender.copied': '已复制',
  'messageRender.copyMessage': '复制消息',
  'messageRender.copyCommand': '复制命令',
  'messageRender.copyCode': '复制代码',
  'messageRender.editMessage': '编辑消息',
  'messageRender.time': '时间',
  'messageRender.prevApproval': '上一条',
  'messageRender.nextApproval': '下一条',
  'messageRender.expandAll': '展开全部',
  'messageRender.collapse': '收起',
  'messageRender.selectHint': '↑↓ 选择 · Enter 确认',
  'messageRender.shortcutDeny': '快捷键 N',
  'messageRender.shortcutGrant': '快捷键 Y / Enter',
  'messageRender.stop': '停止',
  'messageRender.send': '发送',
} as const satisfies Record<string, string>;

const EN: Record<keyof typeof ZH, string> = {
  'messageRender.copy': 'Copy',
  'messageRender.copied': 'Copied',
  'messageRender.copyMessage': 'Copy message',
  'messageRender.copyCommand': 'Copy command',
  'messageRender.copyCode': 'Copy code',
  'messageRender.editMessage': 'Edit message',
  'messageRender.time': 'Time',
  'messageRender.prevApproval': 'Previous',
  'messageRender.nextApproval': 'Next',
  'messageRender.expandAll': 'Expand all',
  'messageRender.collapse': 'Collapse',
  'messageRender.selectHint': '↑↓ to select · Enter to confirm',
  'messageRender.shortcutDeny': 'Shortcut: N',
  'messageRender.shortcutGrant': 'Shortcut: Y / Enter',
  'messageRender.stop': 'Stop',
  'messageRender.send': 'Send',
};

export type MessageRenderTextKey = keyof typeof ZH;

export const MESSAGE_RENDER_TEXTS_ZH = ZH;
export const MESSAGE_RENDER_TEXTS_EN = EN;

/** 当前界面语言的消息渲染文案；缺键回退键名（与既有本地 texts 同口径）。 */
export function messageRenderT(key: MessageRenderTextKey): string {
  const table: Record<string, string> = getRendererLocale() === 'en' ? EN : ZH;
  return table[key] ?? key;
}
