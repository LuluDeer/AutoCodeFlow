/**
 * R16 · 身份悬浮卡路径显示工具。
 *
 * 目录过长时「保尾截头」：保留末尾若干段，头部以省略号收敛，
 * 让执行节点/工作目录的末段（真正定位目标的片段）始终可见。
 */

export const SESSION_PREVIEW_PATH_MAX_CHARS = 34;

/** 保尾截头：优先在路径分隔符处切分，无法切分时按字符保尾。 */
export function truncateHeadKeepTail(
  value: string,
  maxChars = SESSION_PREVIEW_PATH_MAX_CHARS,
): string {
  const text = value.trim();
  if (text.length <= maxChars || maxChars < 4) return text;
  const tail = text.slice(-(maxChars - 1));
  const slash = tail.search(/[\\/]/);
  const kept = slash >= 0 ? tail.slice(slash) : tail;
  return `…${kept}`;
}

/** 一键复制负载：统一「标签: 值」口径。 */
export function formatIdentityCopy(label: string, value: string): string {
  return `${label}: ${value}`;
}
