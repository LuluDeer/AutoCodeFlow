/** S3 Composer 附件模型：本地 File + 可选 localStorage 暂存，不引入 IPC。 */

export const ATTACHMENT_MAX_BYTES = 2 * 1024 * 1024;
export const ATTACHMENT_TOTAL_BYTES = 8 * 1024 * 1024;
export const LONG_PASTE_CHARS = 5120;
const STAGED_KEY = 'acf.composer.attachments.v1';

export interface ComposerAttachment {
  id: string;
  name: string;
  size: number;
  mime: string;
  kind: 'image' | 'text';
  preview: string;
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
  return {
    id: `att:${Date.now()}:${Math.random().toString(36).slice(2, 9)}`,
    name: file.name,
    size: file.size,
    mime,
    kind,
    preview: content.trim().slice(0, 160),
  };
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

export function readStagedAttachments(): ComposerAttachment[] {
  try {
    const raw = globalThis.localStorage?.getItem(STAGED_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed as ComposerAttachment[] : [];
  } catch {
    return [];
  }
}

export function writeStagedAttachments(items: readonly ComposerAttachment[]): void {
  try {
    globalThis.localStorage?.setItem(STAGED_KEY, JSON.stringify(items));
  } catch {
    // 隐私模式 / 配额不足时保持内存态即可。
  }
}
