/**
 * W16-8 检索问答前端纯函数：原文锚点切片与可选 docIds 解析。
 * 独立文件导出，避免组件文件的 `react-refresh/only-export-components` 警告。
 */

const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SourceSlice {
  before: string;
  hit: string;
  after: string;
}

/**
 * 以 startOffset/endOffset 切出原文上下文（前后各最多 400 字），
 * 保证 `hit` 逐字等于 `content.slice(startOffset, endOffset)`。
 */
export function sliceSourceContext(
  content: string,
  startOffset: number,
  endOffset: number,
): SourceSlice {
  const start = Math.max(0, Math.min(content.length, startOffset));
  const end = Math.max(start, Math.min(content.length, endOffset));
  return {
    before: (start > 0 ? '…' : '') + content.slice(Math.max(0, start - 400), start),
    hit: content.slice(start, end),
    after:
      content.slice(end, Math.min(content.length, end + 400)) +
      (end < content.length ? '…' : ''),
  };
}

/**
 * 解析可选文档 ID 列表：
 * - 空串 → `undefined`（不限定文档）；
 * - 全部合法 UUID（≤20 个）→ 去重后的数组；
 * - 含非法 UUID 或超量 → `null`（调用方提示并阻断提交）。
 */
export function parseDocIds(raw: string): string[] | undefined | null {
  const ids = raw
    .split(/[,，\s]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (ids.length > 20) return null;
  if (ids.some((id) => !UUID_SHAPE.test(id))) return null;
  if (ids.length === 0) return undefined;
  return [...new Set(ids.map((id) => id.toLowerCase()))];
}
