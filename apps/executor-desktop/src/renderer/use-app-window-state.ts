import { useEffect, type Dispatch, type SetStateAction } from 'react';
import { TAB_SWITCH_EVENT, normalizeTabSwitchDetail } from './tab-switch';
import type { Tab } from './components/shell/nav';

const TAB_STORAGE_KEY = 'autoflow-executor-tab';
const SIDEBAR_STORAGE_KEY = 'acf-sidebar-collapsed';

export type PaletteSession = {
  id: string;
  title: string;
  workspaceRoot?: string;
  status?: string;
  updatedAt?: string | number;
  transcript?: string[];
  /** 摘要自带的目标文本（真机 listSessions 有 goal，但无 transcript/steps）。 */
  goal?: string;
  summary?: string;
  lastMessage?: string;
  changedFiles?: string[];
};

type SetPaletteSessions = Dispatch<SetStateAction<PaletteSession[]>>;

/** 摘要文本有界投影：桥侧已经过 preload 白名单，这里只再收口长度，防脏 IPC 撑爆检索。 */
const PALETTE_SUMMARY_MAX = 4_096;
function paletteSummaryText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text ? text.slice(0, PALETTE_SUMMARY_MAX) : undefined;
}

/** 窗口状态、页签持久化、侧栏折叠持久化与 IPC 切页桥（原 MainWindow 266-325 行）。 */
export function useAppWindowPersistenceEffects({
  tab,
  collapsed,
  setMaximized,
}: {
  tab: Tab;
  collapsed: boolean;
  setMaximized: (value: boolean) => void;
}): void {
  useEffect(() => {
    const api = window.electronAPI;
    let mounted = true;
    if (typeof api?.getWindowState === 'function') {
      void api
        .getWindowState()
        .then((state: { maximized?: boolean }) => {
          if (mounted) setMaximized(state?.maximized === true);
        })
        .catch(() => {});
    }
    const off =
      typeof api?.onWindowMaximizeChange === 'function'
        ? api.onWindowMaximizeChange((value: boolean) => setMaximized(value))
        : null;
    return () => {
      mounted = false;
      if (typeof off === 'function') off();
    };
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(TAB_STORAGE_KEY, tab);
    } catch {
      /* ignore */
    }
  }, [tab]);

  useEffect(() => {
    try {
      if (window.location.hash !== `#${tab}`) {
        window.history.replaceState(null, '', `#${tab}`);
      }
    } catch {
      /* ignore */
    }
  }, [tab]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? '1' : '0');
    } catch {
      /* ignore */
    }
  }, [collapsed]);

  useEffect(() => {
    const api = window.electronAPI;
    if (typeof api?.onSwitchTab === 'function') {
      const unsub = api.onSwitchTab((payload: unknown) => {
        const detail = normalizeTabSwitchDetail(payload);
        if (!detail) return;
        window.dispatchEvent(new CustomEvent(TAB_SWITCH_EVENT, { detail }));
      });
      return () => unsub?.();
    }
  }, []);
}

/** 命令面板开启时加载会话列表与最近变更（原 MainWindow 368-413 行）。 */
export function useAppWindowPaletteEffects({
  paletteOpen,
  setPaletteSessions,
}: {
  paletteOpen: boolean;
  setPaletteSessions: SetPaletteSessions;
}): void {
  useEffect(() => {
    if (!paletteOpen) return undefined;
    const api = window.electronAPI;
    if (typeof api?.listSessions !== 'function') return undefined;
    let alive = true;
    void Promise.resolve(api.listSessions()).then((res) => {
      if (!alive || !res?.ok || !Array.isArray(res.data)) return;
      setPaletteSessions((res.data as unknown as Array<Record<string, unknown>>).map((s) => {
        const title = String(s.title ?? s.goal ?? '').slice(0, 256);
        const goal = paletteSummaryText(s.goal);
        const summary = paletteSummaryText(s.summary);
        const lastMessage = paletteSummaryText(s.lastMessage);
        const rawTranscript = Array.isArray(s.transcript) ? s.transcript.map(String) : undefined;
        // 真机 listSessions 摘要不带 transcript/steps：用已过 preload 白名单的
        // title/goal/lastMessage 构造最小可检索文本，让 searchTranscript 的本地兜底真机可达。
        // 这只是会话定位文本，不伪造正文；摘要自带 transcript 时仍以它为准。
        const fallbackText = [title, goal, lastMessage].filter((value): value is string => Boolean(value));
        return {
          id: String(s.id ?? ''),
          title,
          workspaceRoot: typeof s.workspaceRoot === 'string' ? s.workspaceRoot : undefined,
          status: typeof s.status === 'string' ? s.status : undefined,
          updatedAt: typeof s.updatedAt === 'string' || typeof s.updatedAt === 'number'
            ? s.updatedAt
            : undefined,
          transcript: rawTranscript?.length ? rawTranscript : fallbackText,
          goal,
          summary,
          lastMessage,
          changedFiles: Array.isArray(s.changedFiles) ? s.changedFiles.map(String) : undefined,
        };
      }).filter((s: { id: string }) => s.id));
    }).catch(() => undefined);
    // 当前任务最近变更：listSessions 摘要不带 steps，按已选会话再读一次 detail，
    // 从 writtenFiles / toolPart.change.path 派生（仅命令中心首页 Recent changes 用）。
    let selectedId = '';
    try { selectedId = window.sessionStorage.getItem('localwb.v1.selected') || ''; } catch { /* ignore */ }
    if (selectedId && typeof api.getSession === 'function') {
      void Promise.resolve(api.getSession(selectedId)).then((res) => {
        if (!alive || !res?.ok || !res.data) return;
        const steps = (res.data as unknown as { steps?: Array<Record<string, unknown>> }).steps;
        const paths: string[] = [];
        const seen = new Set<string>();
        const add = (value: unknown): void => {
          if (typeof value !== 'string') return;
          const path = value.trim();
          if (!path || seen.has(path)) return;
          seen.add(path);
          paths.push(path);
        };
        for (const step of Array.isArray(steps) ? steps : []) {
          if (Array.isArray(step.writtenFiles)) for (const path of step.writtenFiles) add(path);
          const change = (step.toolPart as { change?: { path?: unknown } } | undefined)?.change;
          if (change) add(change.path);
        }
        if (paths.length === 0) return;
        setPaletteSessions((prev) => prev.map((session) => (
          session.id === selectedId ? { ...session, changedFiles: paths.slice(0, 20) } : session
        )));
      }).catch(() => undefined);
    }
    return () => { alive = false; };
  }, [paletteOpen]);
}

/** 侧栏 daemon 在线指示器的状态订阅（原 MainWindow 475-494 行）。 */
export function useAppWindowDaemonStatus(setDaemonOnline: (value: boolean) => void): void {
  useEffect(() => {
    const api = window.electronAPI;
    let alive = true;
    if (typeof api?.getStatus === 'function') {
      void api.getStatus()
        .then((res: { running?: boolean; status?: string }) => {
          if (alive) setDaemonOnline(Boolean(res?.running || res?.status === 'online'));
        })
        .catch(() => {});
    }
    const off = typeof api?.onStatusChange === 'function'
      ? api.onStatusChange((st: string) => {
          if (alive) setDaemonOnline(st === 'online');
        })
      : null;
    return () => {
      alive = false;
      if (typeof off === 'function') off();
    };
  }, []);
}
