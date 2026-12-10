/** 后端 preview 端点认定为文本时，content 才是可直接渲染的 UTF-8 前缀。 */
export function previewContent(preview: {
  kind: 'text' | 'image' | 'binary';
  content?: string | null;
}): string {
  return preview.kind === 'text' ? (preview.content ?? '') : '';
}

/**
 * 字符串的 UTF-8 字节数。
 *
 * 不能用 `content.length`：它数的是 UTF-16 码元，与 `size`（磁盘字节数）不同口径。
 * 中文 2 字 = 6 字节但 length=2；emoji 1 个 = 4 字节但 length=2（代理对）。直接
 * 比较会把完整的中文/emoji 文本误报成「已截断」。
 */
function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * 预览字节是否不足以覆盖完整文件（展示截断提示）。
 *
 * 后端 `truncated` 是权威判据（`stat.size > toRead`）；`size` 与 content 的兜底
 * 比较必须按 UTF-8 字节数，避免 UTF-16 码元数造成的误报。
 */
export function isPreviewTruncated(preview: {
  truncated: boolean;
  size: number;
  content?: string | null;
}): boolean {
  if (preview.truncated) return true;
  // 非文本预览 content 恒为 null：有没有内容只能看 size（既有语义）。
  if (preview.content == null) return preview.size > 0;
  return preview.size > utf8ByteLength(preview.content);
}
