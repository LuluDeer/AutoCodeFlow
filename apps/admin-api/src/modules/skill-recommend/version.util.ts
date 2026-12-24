/**
 * W3-6 · 版本号比较纯函数（技能升级判定用）。
 *
 * 仓内 `canAutoUpdate` 只判「是否不等」，不判新旧；升级提醒需要方向性比较。
 * 口径：按 `.` 分段的数字段比较（semver 主.次.修订）；任一段非纯数字（如 hash
 * 版本号）无法可靠判新旧，保守返回 false（不误报升级提醒）。
 */

/** 提取数字段；含非数字段返回 null。 */
function numericSegments(version: string): number[] | null {
  const parts = version.trim().split(".");
  const out: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    out.push(Number(part));
  }
  return out;
}

/**
 * `latest` 是否严格新于 `current`。
 *
 * 两段都是数字 semver：逐段比较，长者在前段相等时视为更新。任一段非数字 →
 * false（hash / 非标版本不判新旧）。
 */
export function isNewerVersion(latest: string, current: string): boolean {
  if (typeof latest !== "string" || typeof current !== "string") return false;
  const a = numericSegments(latest);
  const b = numericSegments(current);
  if (a === null || b === null) return false;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x > y) return true;
    if (x < y) return false;
  }
  return false;
}
