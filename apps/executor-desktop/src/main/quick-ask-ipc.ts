/**
 * Wave 42 DESK-1：Quick-Ask 悬浮启动器 IPC（4 条字面量 guarded channel）。
 *
 *   · acfConsole:quickAskClipboardRead → { ok:true, data:{ text, truncated } }（≤8KB）
 *   · acfConsole:quickAskTogglePin     → { ok:true, data:{ pinned } }
 *   · acfConsole:quickAskHide          → { ok:true, data:null }
 *   · acfConsole:quickAskExpand        → { ok:true, data:{ delivered } }
 *       focus 主窗口并给主窗口渲染层推 `quick-ask:expand`（白名单载荷；
 *       成功后隐藏 quick-ask 窗口）。
 *
 * 注册：由 lead 在 main/index.ts 的 registerIpcHandlers() 之后调用
 *   registerQuickAskIpc();
 * 无参调用会用独立 guarded ipcMain（sender 白名单与 acfConsole 同源策略）注册 4 条
 * handler，并预创建隐藏的 quick-ask 窗口（零延迟首次唤起）；若传入既有 acfIpc 则复用。
 */
import { BrowserWindow, clipboard, ipcMain as electronIpcMain } from 'electron';
import {
  createGuardedIpcMain,
  isTrustedSenderUrl,
  type GuardedIpcMain,
  type TrustedSenderPolicy,
} from './ipc-sender-guard';
import { sanitizeIpcError } from './ipc-error-sanitize';
import log from './logger';
import { windowManager } from './index';
import { resolveRendererIndex } from './window-manager';
import {
  getQuickAskWindow,
  hideQuickAskWindow,
  preloadQuickAskWindow,
  toggleQuickAskPin,
} from './quick-ask-window';

export const QUICK_ASK_CLIPBOARD_READ_CHANNEL = 'acfConsole:quickAskClipboardRead' as const;
export const QUICK_ASK_TOGGLE_PIN_CHANNEL = 'acfConsole:quickAskTogglePin' as const;
export const QUICK_ASK_HIDE_CHANNEL = 'acfConsole:quickAskHide' as const;
export const QUICK_ASK_EXPAND_CHANNEL = 'acfConsole:quickAskExpand' as const;
/** 主进程 → 主窗口渲染层的深链通知（preload 的 quickAsk.onExpand 订阅）。 */
export const QUICK_ASK_EXPAND_EVENT = 'quick-ask:expand' as const;
export const QUICK_ASK_CLIPBOARD_MAX_BYTES = 8 * 1024;
export const QUICK_ASK_PROMPT_MAX_CHARS = 2000;

const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export interface QuickAskExpandPayload {
  target: 'employee' | 'local';
  sessionId?: string;
  employeeId?: string;
  prompt?: string;
}

interface QuickAskIpcSuccess<T> {
  ok: true;
  data: T;
}

interface QuickAskIpcFailure {
  ok: false;
  error: string;
}

type QuickAskIpcResult<T> = QuickAskIpcSuccess<T> | QuickAskIpcFailure;

export interface QuickAskIpcDeps {
  clipboard?: { readText(): string };
  hide?: () => void;
  togglePin?: () => boolean;
  focusMain?: () => void;
  notifyRenderer?: (payload: QuickAskExpandPayload) => boolean;
  preload?: () => void;
}

/**
 * 截断剪贴板文本到 UTF-8 字节上限（不切断多字节字符，不产生替换符）。
 * 返回实际文本与是否发生截断。
 */
export function boundQuickAskClipboardText(
  raw: unknown,
  maxBytes: number = QUICK_ASK_CLIPBOARD_MAX_BYTES,
): { text: string; truncated: boolean } {
  if (typeof raw !== 'string' || raw.length === 0) return { text: '', truncated: false }; // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
  const limit = Math.max(1, Math.floor(maxBytes));
  const encoded = Buffer.from(raw, 'utf8');
  if (encoded.length <= limit) return { text: raw, truncated: false }; // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
  let end = limit;
  // UTF-8 continuation bytes are 10xxxxxx；回退到字符首字节边界。
  while (end > 0 && (encoded[end] & 0xc0) === 0x80) end -= 1;
  return { text: encoded.subarray(0, end).toString('utf8'), truncated: true }; // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
}

function readSafeId(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!SAFE_ID_RE.test(trimmed)) return null;
  return trimmed;
}

/** 字面量白名单归一：非法形状一律 null（fail-closed，不产生副作用）。 */
export function normalizeQuickAskExpandInput(raw: unknown): QuickAskExpandPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const target = record.target;
  if (target !== 'employee' && target !== 'local') return null;

  const sessionId = readSafeId(record.sessionId);
  if (sessionId === null) return null;
  const employeeId = readSafeId(record.employeeId);
  if (employeeId === null) return null;
  if (target === 'local' && employeeId !== undefined) return null;

  let prompt: string | undefined;
  if (record.prompt !== undefined) {
    if (typeof record.prompt !== 'string') return null;
    const trimmed = record.prompt.trim();
    if (trimmed.length > QUICK_ASK_PROMPT_MAX_CHARS) return null;
    if (trimmed.length > 0) prompt = trimmed;
  }

  return {
    target,
    ...(sessionId ? { sessionId } : {}),
    ...(employeeId ? { employeeId } : {}),
    ...(prompt ? { prompt } : {}),
  };
}

function trustedSenderPolicy(): TrustedSenderPolicy {
  return {
    devServerUrl: process.env.VITE_DEV_SERVER_URL ?? null,
    rendererIndexPath: resolveRendererIndex(),
  };
}

function hashOfUrl(rawUrl: string): string {
  const index = rawUrl.indexOf('#');
  return index >= 0 ? rawUrl.slice(index) : '';
}

/**
 * 主窗口渲染层候选：可信来源 + 主 frame 所在页，排除向导/员工独立窗/quick-ask 自身。
 * 员工独立窗口与主窗口都渲染同一个 entry，靠入口 hash 区分（#employee / #wizard / #quick-ask）。
 */
function isMainRendererWindow(win: BrowserWindow): boolean {
  if (win.isDestroyed()) return false;
  const wc = win.webContents;
  if (wc.isDestroyed()) return false;
  let url = '';
  try {
    url = wc.getURL();
  } catch {
    return false;
  }
  if (url === '') return false;
  if (!isTrustedSenderUrl(url, trustedSenderPolicy())) return false;
  const hash = hashOfUrl(url);
  return hash !== '#quick-ask' && hash !== '#employee' && hash !== '#wizard';
}

function sendExpandToWindow(win: BrowserWindow, payload: QuickAskExpandPayload): boolean {
  if (win.isDestroyed()) return false;
  const wc = win.webContents;
  if (wc.isDestroyed()) return false;
  const send = (): void => {
    if (!wc.isDestroyed()) wc.send(QUICK_ASK_EXPAND_EVENT, payload);
  };
  try {
    if (wc.isLoading()) {
      wc.once('did-finish-load', send);
    } else {
      send();
    }
    return true;
  } catch (err: unknown) {
    log.warn(
      `[quick-ask] expand notify failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return false;
  }
}

function defaultNotifyRenderer(payload: QuickAskExpandPayload): boolean {
  const quickAskWin = getQuickAskWindow();
  let delivered = false;
  for (const win of BrowserWindow.getAllWindows()) {
    if (win === quickAskWin) continue;
    if (!isMainRendererWindow(win)) continue;
    if (sendExpandToWindow(win, payload)) delivered = true;
  }
  return delivered;
}

function defaultFocusMain(): void {
  windowManager.focusOrOpenStatus();
}

function createOwnGuardedIpc(): GuardedIpcMain {
  return createGuardedIpcMain(electronIpcMain, {
    policy: () => ({
      devServerUrl: process.env.VITE_DEV_SERVER_URL ?? null,
      rendererIndexPath: resolveRendererIndex(),
    }),
    log,
  });
}

export function registerQuickAskIpc(
  acfIpc?: GuardedIpcMain,
  deps: QuickAskIpcDeps = {},
): void {
  const ipc = acfIpc ?? createOwnGuardedIpc();
  // 预创建隐藏窗口：首次热键/调用零延迟（注册时机在 app ready 之后，幂等）。
  (deps.preload ?? preloadQuickAskWindow)();

  const readClipboard = (): string | Promise<string> =>
    deps.clipboard ? deps.clipboard.readText() : clipboard.readText();
  const hide = deps.hide ?? hideQuickAskWindow;
  const togglePin = deps.togglePin ?? toggleQuickAskPin;
  const focusMain = deps.focusMain ?? defaultFocusMain;
  const notifyRenderer = deps.notifyRenderer ?? defaultNotifyRenderer;

  ipc.handle(
    QUICK_ASK_CLIPBOARD_READ_CHANNEL,
    async (): Promise<QuickAskIpcResult<{ text: string; truncated: boolean }>> => {
      try {
        const raw = await readClipboard();
        return { ok: true, data: boundQuickAskClipboardText(raw) };
      } catch (err: unknown) {
        return {
          ok: false,
          error: sanitizeIpcError(err, 'failed to read clipboard'),
        };
      }
    },
  );

  ipc.handle(QUICK_ASK_TOGGLE_PIN_CHANNEL, (): QuickAskIpcResult<{ pinned: boolean }> => {
    try {
      return { ok: true, data: { pinned: togglePin() } };
    } catch (err: unknown) {
      return {
        ok: false,
        error: sanitizeIpcError(err, 'failed to toggle quick ask pin'),
      };
    }
  });

  ipc.handle(QUICK_ASK_HIDE_CHANNEL, (): QuickAskIpcResult<null> => {
    try {
      hide();
      return { ok: true, data: null };
    } catch (err: unknown) {
      return {
        ok: false,
        error: sanitizeIpcError(err, 'failed to hide quick ask'),
      };
    }
  });

  ipc.handle(
    QUICK_ASK_EXPAND_CHANNEL,
    (_event, input: unknown): QuickAskIpcResult<{ delivered: boolean }> => {
      const payload = normalizeQuickAskExpandInput(input);
      if (!payload) return { ok: false, error: 'invalid quick ask expand payload' };
      try {
        focusMain();
        const delivered = notifyRenderer(payload);
        hide();
        return { ok: true, data: { delivered } };
      } catch (err: unknown) {
        return {
          ok: false,
          error: sanitizeIpcError(err, 'failed to expand quick ask in desk'),
        };
      }
    },
  );
}