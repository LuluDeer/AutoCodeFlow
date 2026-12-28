/**
 * D13 消息队列文案（zh/en 成对，跟随 getRendererLocale 同一 locale 机制）。
 * 不编辑全局 texts.ts；缺键回退键名。
 */
import { getRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'messageQueue.aria': '消息队列',
  'messageQueue.title': '待发送队列',
  'messageQueue.count': (n) => `排队 ${n} 条`,
  'messageQueue.running': '运行中',
  'messageQueue.queued': '本轮排队中',
  'messageQueue.approvalDraft': '等待审批 · 可先起草，暂不能发送',
  'messageQueue.composerHint': 'Enter 入队 · 本轮成功后自动发送队首',
  'messageQueue.composerPaused': 'Enter 入队 · 自动发送已暂停',
  'messageQueue.enqueue': '入队',
  'messageQueue.enqueueHint': 'Enter 入队',
  'messageQueue.expand': '查看全文',
  'messageQueue.collapse': '收起',
  'messageQueue.autoHint': '本轮成功结束后自动发送队首',
  'messageQueue.manualHint': '点队首「立即发送」可继续这条排队消息',
  'messageQueue.pausedModeHint': '自动发送已暂停',
  'messageQueue.pausedHint': '自动发送已暂停：本轮成功后不会自动发送下一条；可点「立即发送」或恢复自动发送。',
  'messageQueue.pause': '暂停自动发送',
  'messageQueue.resume': '恢复自动发送',
  'messageQueue.sendNow': '立即发送',
  'messageQueue.sendAria': (text) => `立即发送：${text}`,
  'messageQueue.sendBlockedOrder': '请先发送队首消息，保持队列顺序',
  'messageQueue.up': '上移',
  'messageQueue.down': '下移',
  'messageQueue.upAria': (index, text) => `上移第 ${index} 条：${text}`,
  'messageQueue.downAria': (index, text) => `下移第 ${index} 条：${text}`,
  'messageQueue.reorderBlocked': '发送中或处理中，暂不可重排',
  'messageQueue.edit': '编辑',
  'messageQueue.editAria': (text) => `编辑排队消息：${text}`,
  'messageQueue.remove': '删除',
  'messageQueue.removeAria': (text) => `删除排队消息：${text}`,
  'messageQueue.clear': '清空队列',
  'messageQueue.clearConfirm': (n) => `确认清空 ${n} 条`,
  'messageQueue.editPaused': '编辑时已暂停，结束后可手动恢复',
  'messageQueue.collapseQueue': '收起待发送队列',
  'messageQueue.expandQueue': '展开待发送队列',
  'messageQueue.files': (n) => `${n} 条快照`,
  'messageQueue.editInputAria': '编辑排队消息',
  'messageQueue.editSave': '保存',
  'messageQueue.editCancel': '取消',
  'messageQueue.editHint': 'Ctrl/⌘ + Enter 保存，Esc 取消',
  'messageQueue.sending': '发送中…',
  'messageQueue.retry': '重试发送',
  'messageQueue.full': (limit) => `队列已满（最多 ${limit} 条），请先发送或删除一条。`,
  'messageQueue.injected': (n) => `含 ${n} 条文件上下文快照`,
  'messageQueue.error': (message) => `发送失败，队列项已保留：${message}`,
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'messageQueue.aria': 'Message queue',
  'messageQueue.title': 'Queued messages',
  'messageQueue.count': (n) => `${n} queued`,
  'messageQueue.running': 'Running',
  'messageQueue.queued': 'Run queued',
  'messageQueue.approvalDraft': 'Awaiting approval · You can draft a message, but not send it yet',
  'messageQueue.composerHint': 'Enter to queue · The next message is sent when this run succeeds',
  'messageQueue.composerPaused': 'Enter to queue · Auto-send paused',
  'messageQueue.enqueue': 'Queue',
  'messageQueue.enqueueHint': 'Enter to queue',
  'messageQueue.expand': 'View full text',
  'messageQueue.collapse': 'Collapse',
  'messageQueue.autoHint': 'The first queued message is sent automatically after this run succeeds',
  'messageQueue.manualHint': 'Use Send now on the first item to continue this queued message',
  'messageQueue.pausedModeHint': 'Auto-send is paused',
  'messageQueue.pausedHint': 'Auto-send is paused: the next queued message will not be sent automatically after this run succeeds. Use Send now or resume auto-send.',
  'messageQueue.pause': 'Pause auto-send',
  'messageQueue.resume': 'Resume auto-send',
  'messageQueue.sendNow': 'Send now',
  'messageQueue.sendAria': (text) => `Send now: ${text}`,
  'messageQueue.sendBlockedOrder': 'Send the first queued message first to keep queue order',
  'messageQueue.up': 'Move up',
  'messageQueue.down': 'Move down',
  'messageQueue.upAria': (index, text) => `Move item ${index} up: ${text}`,
  'messageQueue.downAria': (index, text) => `Move item ${index} down: ${text}`,
  'messageQueue.reorderBlocked': 'Reordering is disabled while sending or busy',
  'messageQueue.edit': 'Edit',
  'messageQueue.editAria': (text) => `Edit queued message: ${text}`,
  'messageQueue.remove': 'Remove',
  'messageQueue.removeAria': (text) => `Remove queued message: ${text}`,
  'messageQueue.clear': 'Clear queue',
  'messageQueue.clearConfirm': (n) => `Clear ${n} queued?`,
  'messageQueue.editPaused': 'Paused for editing. Resume manually when ready.',
  'messageQueue.collapseQueue': 'Collapse queue',
  'messageQueue.expandQueue': 'Expand queue',
  'messageQueue.files': (n) => `${n} snapshot${Number(n) === 1 ? '' : 's'}`,
  'messageQueue.editInputAria': 'Edit queued message',
  'messageQueue.editSave': 'Save',
  'messageQueue.editCancel': 'Cancel',
  'messageQueue.editHint': 'Ctrl/⌘ + Enter to save, Esc to cancel',
  'messageQueue.sending': 'Sending…',
  'messageQueue.retry': 'Retry send',
  'messageQueue.full': (limit) => `Queue is full (max ${limit}). Send or remove an item first.`,
  'messageQueue.injected': (n) => `${n} file-context snapshot${Number(n) === 1 ? '' : 's'}`,
  'messageQueue.error': (message) => `Send failed, item kept in queue: ${message}`,
};

export type MessageQueueTextKey = keyof typeof ZH;

export const MESSAGE_QUEUE_TEXTS_ZH = ZH;
export const MESSAGE_QUEUE_TEXTS_EN = EN;

export function messageQueueT(
  key: MessageQueueTextKey,
  ...args: (string | number | boolean)[]
): string {
  const locale = getRendererLocale();
  const table: Record<string, TextEntry> = locale === 'en' ? EN : ZH;
  const entry = table[key] ?? key;
  return typeof entry === 'function' ? String(entry(...args)) : String(entry);
}

/** 只投影已知的提交门禁，不自行决定是否发送或取消。 */
export function queueComposerCopy(state: {
  approvalBlocked: boolean;
  queued: boolean;
  panelVisible?: boolean;
  paused?: boolean;
  busy: boolean;
}): { status: string; queueLabel?: string } {
  if (state.approvalBlocked) return { status: messageQueueT('messageQueue.approvalDraft') };
  const run = messageQueueT(state.queued ? 'messageQueue.queued' : 'messageQueue.running');
  if (state.busy) return { status: run };
  const hint = state.panelVisible
    ? messageQueueT('messageQueue.enqueueHint')
    : messageQueueT(state.paused ? 'messageQueue.composerPaused' : 'messageQueue.composerHint');
  return { status: `${run} · ${hint}`, queueLabel: messageQueueT('messageQueue.enqueue') };
}
