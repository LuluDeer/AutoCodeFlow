/**
 * 终端会话 id 的纯解析/拼装契约（主进程与 renderer 共用同一格式，但各自保有一份实现）。
 *
 * 格式：`${baseSessionId}`（第一 tab，保持旧 id 完全兼容）或
 * `${baseSessionId}::tab::${n}`（n=1..4，UI 只生成 2..4；1 由主进程宽容接受）。
 *
 * 安全边界：base 只接受短 sessionId 形状，绝不接受空白、路径分隔符、冒号、
 * 控制字符或额外 suffix；非法输入一律返回 null，由调用方映射为既有错误文案。
 */
const TAB_DELIMITER = '::tab::';
const MAX_BASE_SESSION_ID_LENGTH = 128;
const MAX_TERMINAL_SESSION_ID_LENGTH = 136;
const MIN_TAB_INDEX = 1;
const MAX_TAB_INDEX = 4;

const BASE_SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const TAB_SESSION_ID_RE = /^([A-Za-z0-9][A-Za-z0-9_-]{0,127})::tab::([1-4])$/;

export interface ParsedTerminalSessionId {
  baseSessionId: string;
  tabIndex: number | null;
  terminalId: string;
}

/** 解析 full id；普通 sessionId 的 tabIndex 为 null。任何非法输入返回 null。 */
export function parseTerminalSessionId(fullId: unknown): ParsedTerminalSessionId | null {
  if (
    typeof fullId !== 'string'
    || fullId.length === 0
    || fullId.length > MAX_TERMINAL_SESSION_ID_LENGTH
  ) {
    return null;
  }
  const tab = TAB_SESSION_ID_RE.exec(fullId);
  if (tab) {
    return {
      baseSessionId: tab[1],
      tabIndex: Number(tab[2]),
      terminalId: fullId,
    };
  }
  if (!BASE_SESSION_ID_RE.test(fullId)) return null;
  return { baseSessionId: fullId, tabIndex: null, terminalId: fullId };
}

/**
 * 生成 full id：index=1 返回无后缀 base（第一 tab 兼容旧 id），
 * index=2..4 返回 `${base}::tab::${index}`；非法输入返回 null。
 */
export function makeTabTerminalSessionId(base: unknown, index: unknown): string | null {
  if (
    typeof base !== 'string'
    || base.length === 0
    || base.length > MAX_BASE_SESSION_ID_LENGTH
    || !BASE_SESSION_ID_RE.test(base)
  ) {
    return null;
  }
  if (!Number.isInteger(index)) return null;
  const tabIndex = index as number;
  if (tabIndex < MIN_TAB_INDEX || tabIndex > MAX_TAB_INDEX) return null;
  if (tabIndex === MIN_TAB_INDEX) return base;
  const fullId = `${base}${TAB_DELIMITER}${tabIndex}`;
  return fullId.length <= MAX_TERMINAL_SESSION_ID_LENGTH ? fullId : null;
}

/** 是否带合法 tab suffix；普通 sessionId 与非法输入均为 false。 */
export function isTabTerminalSessionId(fullId: unknown): boolean {
  const parsed = parseTerminalSessionId(fullId);
  return parsed !== null && parsed.tabIndex !== null;
}
