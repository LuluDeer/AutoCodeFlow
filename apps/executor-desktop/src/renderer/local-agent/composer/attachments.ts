/** S3 Composer 附件模型：本地 File + 可选 localStorage 暂存，不引入 IPC。 */

export const ATTACHMENT_MAX_BYTES = 2 * 1024 * 1024;
export const ATTACHMENT_TOTAL_BYTES = 8 * 1024 * 1024;
export const LONG_PASTE_CHARS = 5120;
/** 单个文本附件进入 injectedMessages 的正文上限（含截断标记）。 */
export const ATTACHMENT_CONTENT_MAX_CHARS = 18_000;
/** 与 api.sendMessage 契约一致：单条 ≤20_000、最多 50 条。 */
export const ATTACHMENT_INJECTED_MAX_CHARS = 20_000;
export const ATTACHMENT_INJECTED_MAX_ITEMS = 50;
/** 纯附件发送的固定可见占位：只表示「有附件」，不写附件正文。 */
export const ATTACHMENT_ONLY_MESSAGE = '请查看附件';
const ATTACHMENT_TRUNCATED = '\n…（附件内容已截断）';
const STAGED_KEY = 'acf.composer.attachments.v1';

export interface ComposerAttachment {
  id: string;
  name: string;
  size: number;
  mime: string;
  kind: 'image' | 'text';
  preview: string;
  /** 仅文本附件保存有界正文；图片只保留 preview（object URL），绝不伪造多模态。 */
  content?: string;
}

export interface AttachmentResult {
  accepted: ComposerAttachment[];
  rejected: string[];
  error: string | null;
}

function isImage(mime: string, name: string): boolean {
  return mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg)$/i.test(name);
}

function isText(mime: string, name: string): boolean {
  return mime.startsWith('text/') || /\.(txt|md|csv|json|log|ya?ml|tsx?|jsx?|html?|css|xml)$/i.test(name);
}

export function attachmentKindOf(file: { type?: string; name: string }): 'image' | 'text' | null {
  const mime = file.type ?? '';
  if (isImage(mime, file.name)) return 'image';
  if (isText(mime, file.name)) return 'text';
  return null;
}

export function formatAttachmentSize(size: number): string {
  if (!Number.isFinite(size) || size < 0) return '0 B';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MiB`;
}

export function buildAttachment(
  file: { name: string; size: number; type?: string },
  content = '',
): ComposerAttachment {
  const mime = file.type || 'application/octet-stream';
  const kind = attachmentKindOf({ name: file.name, type: mime }) ?? 'text';
  const body = kind === 'text' && typeof content === 'string' ? boundedContent(content) : '';
  return {
    id: `att:${Date.now()}:${Math.random().toString(36).slice(2, 9)}`,
    name: file.name,
    size: file.size,
    mime,
    kind,
    preview: content.trim().slice(0, 160),
    ...(body ? { content: body } : {}),
  };
}

function boundedContent(raw: string): string {
  const text = raw.trim();
  if (text.length <= ATTACHMENT_CONTENT_MAX_CHARS) return text;
  const budget = ATTACHMENT_CONTENT_MAX_CHARS - ATTACHMENT_TRUNCATED.length;
  return `${text.slice(0, budget)}${ATTACHMENT_TRUNCATED}`;
}

export function acceptAttachments(
  existing: readonly ComposerAttachment[],
  incoming: readonly ComposerAttachment[],
  t: (key: string, ...args: (string | number | boolean)[]) => string,
): AttachmentResult {
  const accepted: ComposerAttachment[] = [];
  const rejected: string[] = [];
  let total = existing.reduce((sum, item) => sum + item.size, 0);
  let error: string | null = null;
  for (const item of incoming) {
    if (!attachmentKindOf({ name: item.name, type: item.mime })) {
      rejected.push(item.name);
      error ??= t('composer.attach.error.unsupported', item.name);
      continue;
    }
    if (item.size > ATTACHMENT_MAX_BYTES) {
      rejected.push(item.name);
      error ??= t('composer.attach.error.tooLarge', item.name, formatAttachmentSize(ATTACHMENT_MAX_BYTES));
      continue;
    }
    if (total + item.size > ATTACHMENT_TOTAL_BYTES) {
      rejected.push(item.name);
      error ??= t('composer.attach.error.total', formatAttachmentSize(ATTACHMENT_TOTAL_BYTES));
      continue;
    }
    total += item.size;
    accepted.push(item);
  }
  return { accepted, rejected, error };
}

export function longTextAttachment(text: string, name = 'pasted.txt'): ComposerAttachment {
  return buildAttachment({ name, size: text.length, type: 'text/plain' }, text);
}

export function isLongPaste(text: string): boolean {
  return text.length >= LONG_PASTE_CHARS;
}

export function attachmentAsCanonical(attachment: ComposerAttachment): string {
  return `@attachment:${attachment.name}`;
}

/**
 * 文本附件正文 → injectedMessages：带文件名标注、逐条有界、图片不注入（不伪造视觉能力）。
 * 与 buildInjectedMessages 同形，交给 controller 的 mergeInjectedMessages 去重/合流。
 */
export function attachmentInjectedMessages(
  attachments: readonly ComposerAttachment[] | null | undefined,
): string[] {
  if (!Array.isArray(attachments)) return [];
  const out: string[] = [];
  for (const attachment of attachments) {
    if (!attachment || attachment.kind !== 'text' || typeof attachment.content !== 'string') continue;
    const body = attachment.content.trim();
    if (!body) continue;
    const header = `附件：${attachment.name}\n`;
    const tail = '\n…（附件正文超长，已截断）';
    const budget = ATTACHMENT_INJECTED_MAX_CHARS;
    const injected = header.length + body.length <= budget
      ? `${header}${body}`
      : `${header}${body.slice(0, Math.max(0, budget - header.length - tail.length))}${tail}`;
    out.push(injected);
    if (out.length >= ATTACHMENT_INJECTED_MAX_ITEMS) break;
  }
  return out;
}

/** 有正文/附件时返回可见正文；纯附件用固定占位，避免空 message 被 api 拒绝。 */
export function resolveComposerText(
  value: string,
  attachments?: readonly ComposerAttachment[] | null,
): string {
  const text = typeof value === 'string' ? value.trim() : '';
  return text || (Array.isArray(attachments) && attachments.length > 0 ? ATTACHMENT_ONLY_MESSAGE : '');
}

let stagedCache: readonly ComposerAttachment[] | null = null;
let stagedRaw: string | null = null;
let stagedMemoryOnly = false;
const stagedListeners = new Set<() => void>();

/** 外部（controller 发送成功 / 切会话）清附件时，hook 与控制器都能收到通知。 */
export function subscribeStagedAttachments(listener: () => void): () => void {
  stagedListeners.add(listener);
  return () => { stagedListeners.delete(listener); };
}

function normalizeStagedAttachment(value: unknown): ComposerAttachment | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id.trim() : '';
  const name = typeof record.name === 'string' ? record.name.trim() : '';
  if (!id || !name) return null;
  const kind = record.kind === 'image' ? 'image' : 'text';
  const mime = typeof record.mime === 'string' ? record.mime : 'application/octet-stream';
  const size = typeof record.size === 'number' && Number.isFinite(record.size) && record.size >= 0
    ? record.size : 0;
  const item: ComposerAttachment = {
    id, name, size, mime, kind,
    preview: typeof record.preview === 'string' ? record.preview.slice(0, 160) : '',
  };
  if (kind === 'text' && typeof record.content === 'string') {
    const body = boundedContent(record.content);
    if (body) item.content = body;
  }
  return item;
}

export function readStagedAttachments(): ComposerAttachment[] {
  if (stagedMemoryOnly && stagedCache) return stagedCache as ComposerAttachment[];
  try {
    const raw = globalThis.localStorage?.getItem(STAGED_KEY) ?? null;
    if (stagedCache && raw === stagedRaw) return stagedCache as ComposerAttachment[];
    let items: ComposerAttachment[] = [];
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        items = parsed
          .map(normalizeStagedAttachment)
          .filter((item): item is ComposerAttachment => item !== null)
          .slice(0, ATTACHMENT_INJECTED_MAX_ITEMS);
      }
    }
    stagedCache = items;
    stagedRaw = raw;
    return items;
  } catch {
    return stagedCache ? stagedCache as ComposerAttachment[] : [];
  }
}

export function writeStagedAttachments(items: readonly ComposerAttachment[]): void {
  const next = (Array.isArray(items) ? items : [])
    .map(normalizeStagedAttachment)
    .filter((item): item is ComposerAttachment => item !== null)
    .slice(0, ATTACHMENT_INJECTED_MAX_ITEMS);
  const serialized = JSON.stringify(next);
  if (stagedCache && stagedRaw === serialized) return;
  stagedCache = next;
  stagedRaw = serialized;
  try {
    const storage = globalThis.localStorage;
    if (!storage) {
      stagedMemoryOnly = true;
    } else {
      storage.setItem(STAGED_KEY, serialized);
      stagedMemoryOnly = false;
    }
  } catch {
    // 隐私模式 / 配额不足时保持内存态即可。
    stagedMemoryOnly = true;
  }
  for (const listener of [...stagedListeners]) {
    try { listener(); } catch { /* 单个订阅者失败不影响其它订阅者 */ }
  }
}

export function clearStagedAttachments(): void {
  writeStagedAttachments([]);
}
