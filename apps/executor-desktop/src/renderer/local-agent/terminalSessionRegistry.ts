/**
 * S5 工作台可输入终端的会话状态底座。
 *
 * 契约：
 * - key = JSON.stringify([sessionId, workspaceRoot])，两个维度都参与隔离；
 * - ensure 保活 scrollback / 命令历史 / cwd，组件卸载只 detach，不丢数据；
 * - close 调 release 才真正删除；
 * - 最多 4 个会话，ensure 新会话时淘汰最久未用（LRU，由 touch 维护）；
 * - Module singleton 与工厂并存：工厂便于测试/隔离，单例供组件默认使用。
 */
import type { TerminalTexts } from './terminal-texts';

/** 一行 scrollback；kind 区分输入回显与输出，供 UI 做轻量着色。 */
export interface TerminalScrollLine {
  id: string;
  text: string;
  kind: 'input' | 'output' | 'system';
}

/** 注册表里保活的会话状态（跨组件挂载/卸载）。 */
export interface TerminalSessionState {
  readonly sessionId: string;
  readonly workspaceRoot: string;
  readonly key: string;
  lines: TerminalScrollLine[];
  history: string[];
  cwd: string | null;
  pid: number | null;
  liveSessionId: string | null;
  error: string | null;
  /** 组件挂载次数；>0 表示有活着的订阅者。 */
  attached: number;
  lastUsed: number;
}

/** 一个 tab 的持久化记录：label 不入库，按 index + 当前语言在渲染时派生。 */
export interface TerminalTabRecord {
  id: string;
  index: number;
  draft: string;
  historyIndex: number | null;
  draftBeforeHistory: string;
}

/** 一个 base session 的 tab 列表 + 当前选中 tab；卸载重开后按会话恢复。 */
export interface TerminalTabSnapshot {
  tabs: TerminalTabRecord[];
  activeTabId: string;
}

export interface TerminalSessionRegistry {
  ensure(key: string): TerminalSessionState;
  get(key: string): TerminalSessionState | undefined;
  release(key: string): void;
  /** 读取 tab 快照（返回副本，不触碰 PTY）；首次进入的会话返回 undefined。 */
  getTabs(key: string): TerminalTabSnapshot | undefined;
  /** 保存 tab 快照（深拷贝 + 最多 4 个 tab；空列表等价于清空）。 */
  saveTabs(key: string, snapshot: TerminalTabSnapshot): void;
  /** 只清 tab 元数据，不 kill PTY：关闭最后一个 tab / 显式清理时用。 */
  releaseTabs(key: string): void;
}

export const TERMINAL_SESSION_LIMIT = 4;
export const TERMINAL_HISTORY_LIMIT = 50;
export const TERMINAL_SCROLLBACK_LIMIT = 800;
/** 与 terminal-session-id 的 MAX_INDEX 同口径：每个 base session 最多 4 个 tab。 */
export const TERMINAL_TAB_LIMIT = 4;

/** key 由调用方拼：字面 JSON 数组，避免 `a:b` / `a:b` 的拼接碰撞。 */
export function terminalSessionKey(sessionId: string, workspaceRoot: string): string {
  return JSON.stringify([sessionId, workspaceRoot]);
}

interface StoredSession extends TerminalSessionState {
  seq: number;
}

function createState(key: string, now: number): StoredSession {
  let sessionId = '';
  let workspaceRoot = '';
  try {
    const parsed: unknown = JSON.parse(key);
    if (Array.isArray(parsed) && parsed.length === 2) {
      sessionId = typeof parsed[0] === 'string' ? parsed[0] : '';
      workspaceRoot = typeof parsed[1] === 'string' ? parsed[1] : '';
    }
  } catch {
    // 非法 key 不崩：调用方始终经 terminalSessionKey 生成，此处只兜底。
  }
  return {
    key,
    sessionId,
    workspaceRoot,
    lines: [],
    history: [],
    cwd: null,
    pid: null,
    liveSessionId: null,
    error: null,
    attached: 0,
    lastUsed: now,
    seq: 0,
  };
}

/** 快照深拷贝：过滤坏项、限制上限 4、activeTabId 不在列表时回退首个。 */
export function cloneTerminalTabSnapshot(snapshot: TerminalTabSnapshot): TerminalTabSnapshot {
  const tabs: TerminalTabRecord[] = [];
  if (snapshot && Array.isArray(snapshot.tabs)) {
    for (const tab of snapshot.tabs) {
      if (tabs.length >= TERMINAL_TAB_LIMIT) break;
      if (!tab || typeof tab.id !== 'string' || typeof tab.index !== 'number') continue;
      tabs.push({
        id: tab.id,
        index: tab.index,
        draft: typeof tab.draft === 'string' ? tab.draft : '',
        historyIndex: typeof tab.historyIndex === 'number' && Number.isInteger(tab.historyIndex) && tab.historyIndex >= 0
          ? tab.historyIndex : null,
        draftBeforeHistory: typeof tab.draftBeforeHistory === 'string' ? tab.draftBeforeHistory : '',
      });
    }
  }
  const activeTabId = typeof snapshot?.activeTabId === 'string' ? snapshot.activeTabId : '';
  if (tabs.length > 0 && !tabs.some((tab) => tab.id === activeTabId)) {
    return { tabs, activeTabId: tabs[0].id };
  }
  return { tabs, activeTabId };
}

let clock: () => number = () => Date.now();
/** 仅 selftest 使用：固定时钟，避免依赖真实时间。 */
export function setTerminalClockForTest(fn: () => number): void {
  clock = fn;
}

/** 工厂：每个 registry 独立 Map / 计数器，测试互不污染。 */
export function createTerminalSessionRegistry(): TerminalSessionRegistry {
  const sessions = new Map<string, StoredSession>();
  const tabSnapshots = new Map<string, TerminalTabSnapshot>();
  let sequence = 0;
  let touched = 0;

  function touch(state: StoredSession): void {
    touched += 1;
    state.lastUsed = touched; // 用单调计数而非墙钟：时钟回拨也不破坏 LRU 顺序
  }

  function evictIfNeeded(): void {
    while (sessions.size > TERMINAL_SESSION_LIMIT) {
      let oldestKey: string | null = null;
      let oldestAt = Number.POSITIVE_INFINITY;
      for (const [candidateKey, candidate] of sessions) {
        if (candidate.attached > 0) continue; // 正在展示的会话不可淘汰
        if (candidate.lastUsed < oldestAt) {
          oldestKey = candidateKey;
          oldestAt = candidate.lastUsed;
        }
      }
      if (oldestKey === null) break; // 全在展示中：宁可暂时超限，也不丢活动数据
      sessions.delete(oldestKey);
    }
  }

  return {
    ensure(key: string): TerminalSessionState {
      const existing = sessions.get(key);
      if (existing) {
        touch(existing);
        return existing;
      }
      const state = createState(key, clock());
      state.seq = ++sequence;
      touch(state);
      sessions.set(key, state);
      evictIfNeeded();
      return state;
    },
    get(key: string): TerminalSessionState | undefined {
      const state = sessions.get(key);
      if (state) touch(state);
      return state;
    },
    release(key: string): void {
      sessions.delete(key); // close 才 release：无条件删除，不保活
    },
    getTabs(key: string): TerminalTabSnapshot | undefined {
      const snapshot = tabSnapshots.get(key);
      return snapshot ? cloneTerminalTabSnapshot(snapshot) : undefined;
    },
    saveTabs(key: string, snapshot: TerminalTabSnapshot): void {
      const copy = cloneTerminalTabSnapshot(snapshot);
      if (copy.tabs.length === 0) {
        tabSnapshots.delete(key);
        return;
      }
      tabSnapshots.set(key, copy);
    },
    releaseTabs(key: string): void {
      tabSnapshots.delete(key); // 只清元数据：这里没有 bridge，也绝不 kill 任何 PTY
    },
  };
}

/** 默认单例：组件未注入 registry 时使用。 */
export const terminalSessionRegistry = createTerminalSessionRegistry();

/** 纯历史追加：trim / 空串不记 / 连续重复去重 / 上限 50 丢最旧。 */
export function appendTerminalHistory(history: readonly string[], input: string): string[] {
  const text = typeof input === 'string' ? input.trim() : '';
  if (!text || history[history.length - 1] === text) return [...history];
  return [...history, text].slice(-TERMINAL_HISTORY_LIMIT);
}

/** 纯历史导航：null 起点 previous 取最新；到头保持；next 到底回 null。 */
export function navigateTerminalHistory(
  history: readonly string[],
  index: number | null,
  direction: 1 | -1,
): { index: number | null; text: string | null } {
  if (history.length === 0) return { index: null, text: null };
  if (index === null) {
    if (direction === -1) {
      const at = history.length - 1;
      return { index: at, text: history[at] };
    }
    return { index: null, text: null };
  }
  if (direction === 1) {
    if (index >= history.length - 1) return { index: null, text: null };
    return { index: index + 1, text: history[index + 1] };
  }
  const at = index <= 0 ? 0 : index - 1;
  return { index: at, text: history[at] };
}

/** 追加一行 scrollback 并截断到上限；返回新数组，不改入参。 */
export function appendTerminalLine(
  lines: readonly TerminalScrollLine[],
  text: string,
  kind: TerminalScrollLine['kind'],
  seq: number,
): TerminalScrollLine[] {
  const next = [...lines, { id: `l-${seq}`, text, kind }];
  return next.length > TERMINAL_SCROLLBACK_LIMIT
    ? next.slice(next.length - TERMINAL_SCROLLBACK_LIMIT)
    : next;
}

/** 文案按键走 terminal-texts.ts；此处不重复中英文，避免两份词表漂移。 */
export type { TerminalTexts };
