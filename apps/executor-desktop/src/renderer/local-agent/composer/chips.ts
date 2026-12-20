/**
 * Composer 文件 chips 的路径归并：picker 勾选路径 + 正文字面 @ 提及路径，
 * 按「picker 在前、正文提及在后」去重保序。纯函数，不碰 DOM/React。
 */
export function mergeComposerPaths(
  selectedPaths: readonly string[] | null | undefined,
  textPaths: readonly string[] | null | undefined,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const list of [selectedPaths, textPaths]) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      if (typeof raw !== 'string') continue;
      const path = raw.trim();
      if (!path || seen.has(path)) continue;
      seen.add(path);
      out.push(path);
    }
  }
  return out;
}
