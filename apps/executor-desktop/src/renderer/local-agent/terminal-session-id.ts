/**
 * R5 终端多 tab 的纯 id helper（renderer 侧）。
 *
 * 与主进程契约严格一致：
 * - make(base, 1) === base（第一 tab 保留原 sessionId，老 UI/测试不回归）
 * - make(base, n>1) === `${base}::tab::${n}`，n 只接受 1..4
 * - make / parse 的坏值都返回 null（与主进程 helper 失败语义一致）
 * - base 形状与主进程一致：首字符字母/数字，仅字母数字/下划线/连字符，≤128 字符
 * 本文件不依赖 React / Electron / 全局状态，便于 selftest 直接加载。
 */

export const TERMINAL_TAB_MIN_INDEX = 1;
export const TERMINAL_TAB_MAX_INDEX = 4;
const MAX_BASE_SESSION_ID_LENGTH = 128;
const MAX_TERMINAL_SESSION_ID_LENGTH = 136;

const TAB_SEPARATOR = '::tab::';
const BASE_SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const TAB_SESSION_ID_RE = /^([A-Za-z0-9][A-Za-z0-9_-]{0,127})::tab::([1-4])$/;

export interface ParsedTerminalTabSessionId {
  baseSessionId: string;
  index: number;
}

export function makeTabTerminalSessionId(baseSessionId: string, index: number): string | null {
  if (
    typeof baseSessionId !== 'string'
    || baseSessionId.length === 0
    || baseSessionId.length > MAX_BASE_SESSION_ID_LENGTH
    || !BASE_SESSION_ID_RE.test(baseSessionId)
    || !Number.isInteger(index)
  ) return null;
  if (index === TERMINAL_TAB_MIN_INDEX) return baseSessionId;
  if (index < TERMINAL_TAB_MIN_INDEX || index > TERMINAL_TAB_MAX_INDEX) return null;
  const fullId = `${baseSessionId}${TAB_SEPARATOR}${index}`;
  return fullId.length <= MAX_TERMINAL_SESSION_ID_LENGTH ? fullId : null;
}

export function parseTabTerminalSessionId(fullId: string): ParsedTerminalTabSessionId | null {
  if (typeof fullId !== 'string' || fullId.length === 0 || fullId.length > MAX_TERMINAL_SESSION_ID_LENGTH) return null;
  const tab = TAB_SESSION_ID_RE.exec(fullId);
  if (tab) return { baseSessionId: tab[1], index: Number(tab[2]) };
  if (!BASE_SESSION_ID_RE.test(fullId)) return null;
  return { baseSessionId: fullId, index: TERMINAL_TAB_MIN_INDEX };
}
