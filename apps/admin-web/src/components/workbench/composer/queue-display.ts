/**
 * R16 · 队列条显示文本与编辑原文分离（Wave 60 交互切片 4）。
 *
 * 队列项原文（item.text）保留后端可消费的原始 token（如 `@employee:<uuid>`、
 * `@kb:<slug>`、`/command`），编辑时仍回原文；展示层只做「去 id 化」美化，
 * 不改变发送内容。纯函数，无 React/DOM 依赖；本地化标签由调用方经 labels 注入。
 */

export const QUEUE_MENTION_LABEL_KEYS: Record<string, string> = {
  employee: 'workbench.queue.mention.employee',
  emp: 'workbench.queue.mention.employee',
  user: 'workbench.queue.mention.user',
  member: 'workbench.queue.mention.member',
  kb: 'workbench.queue.mention.kb',
  task: 'workbench.queue.mention.task',
  exec: 'workbench.queue.mention.exec',
  execution: 'workbench.queue.mention.exec',
  preset: 'workbench.queue.mention.preset',
  file: 'workbench.queue.mention.file',
  sop: 'workbench.queue.mention.sop',
};

export interface FormatQueueDisplayTextOptions {
  /** 调用方按 QUEUE_MENTION_LABEL_KEYS 本地化后的 kind → 标签。 */
  labels?: Partial<Record<string, string>>;
}

const MENTION_TOKEN_RE = /@([a-zA-Z_-]+):([^\s,，。;；]+)/g;

/**
 * 只对「看起来是原始 id」的后半段（UUID / 长十六进制 / 纯数字）做去 id 化：
 * 例如 `@employee:3f2a...` → `@<label>`；而可读 slug（`@kb:incident-triage`）保留原样，
 * 避免把用户可读的 slug 一并抹掉。
 */
export function formatQueueDisplayText(
  text: string,
  options: FormatQueueDisplayTextOptions = {},
): string {
  if (!text) return '';
  const labels = options.labels ?? {};
  return text.replace(MENTION_TOKEN_RE, (full, kindRaw: string, rest: string) => {
    const kind = kindRaw.toLowerCase();
    const label = labels[kind];
    if (!label) return full;
    const looksLikeRawId =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rest) ||
      /^[0-9a-f]{12,}$/i.test(rest) ||
      /^\d+$/.test(rest);
    if (!looksLikeRawId) return full;
    return `@${label}`;
  });
}

/** 显示文本与编辑原文分离：编辑区始终回原文，展示行才美化。 */
export function queueEditDraftOf(item: { text: string }): string {
  return item.text;
}

/** 队列条拖拽改序：把 draggedId 移到 targetId 之前/之后，越界返回 null。 */
export function reorderQueueIds(
  orderedIds: readonly string[],
  draggedId: string,
  targetId: string,
): string[] | null {
  if (!draggedId || !targetId || draggedId === targetId) return null;
  const from = orderedIds.indexOf(draggedId);
  const target = orderedIds.indexOf(targetId);
  if (from < 0 || target < 0) return null;
  const next = orderedIds.slice();
  next.splice(from, 1);
  next.splice(target, 0, draggedId);
  if (next.every((id, i) => id === orderedIds[i])) return null;
  return next;
}

export interface QueueItemFlags {
  /** 推送连接不可用（离线/断连）：不给假按钮。 */
  locked: boolean;
  /** 已送达但等待服务端回执：避免重复发送。 */
  awaitingReceipt: boolean;
  /** 「立即发送」按 Steer 立即插队（受控耗尽时也可立即纠偏）。 */
  sendNowSteers: boolean;
}

export function resolveQueueItemFlags(input: {
  connected?: boolean;
  awaitingReceipt?: boolean;
  sendNowSteers?: boolean;
} = {}): QueueItemFlags {
  const locked = input.connected === false;
  return {
    locked,
    awaitingReceipt: !locked && Boolean(input.awaitingReceipt),
    sendNowSteers: Boolean(input.sendNowSteers),
  };
}
