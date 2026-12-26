/**
 * C10：系统级热键 IPC 接线。
 *
 * 字面量 channel（复用 acfConsole 的 guarded IpcMain，sender 闸不变）：
 *   · acfConsole:globalShortcutStatus      → { ok:true, data:GlobalShortcutStatus }
 *   · acfConsole:globalShortcutSet         → 入参 { enabled:boolean }
 *     成功 { ok:true, data:GlobalShortcutStatus }
 *     失败 { ok:false, reason, error, data:GlobalShortcutStatus }（配置已回滚为关闭）
 *
 * Wave 42 DESK-1 双槽位（focusMain 原样保留 + quickAsk 独立注册/冲突回报）：
 *   · acfConsole:quickAskShortcutStatus    → { ok:true, data:GlobalShortcutStatus }
 *   · acfConsole:quickAskShortcutSet       → 入参 { enabled:boolean }，返回形状同上
 * quickAsk 槽位默认 accelerator = CommandOrControl+Shift+Space，配置键落盘在
 * configStore 同文件（globalShortcutQuickAskEnabled / Accelerator，缺失时回落默认/关闭）。
 *
 * 由 lead 在 main/acf-console/ipc.ts 的 registerAcfConsoleIpcHandlers 末尾加一行：
 *   registerGlobalShortcutIpcHandlers(acfIpc);
 *
 * 生命周期：本函数在 registerIpcHandlers() 内执行（此时 app 已 ready），
 * 调用 installGlobalShortcutRuntime 安装「app.whenReady 后按配置恢复 +
 * app.on('will-quit') 注销」；focusMain 触发回调是 windowManager.focusOrOpenStatus()，
 * quickAsk 触发回调是 toggleQuickAskWindow()。
 */
import { app } from 'electron';
import type { GuardedIpcMain } from './ipc-sender-guard';
import { configStore, windowManager } from './index';
import {
  getGlobalShortcutStatus,
  getQuickAskShortcutStatus,
  installGlobalShortcutRuntime,
  setGlobalShortcutEnabled,
  setQuickAskShortcutEnabled,
  type GlobalShortcutConfigStore,
  type GlobalShortcutFailureReason,
  type GlobalShortcutStatus,
} from './global-shortcut';
import { toggleQuickAskWindow } from './quick-ask-window';
import { sanitizeIpcError } from './ipc-error-sanitize';
import log from './logger';

export const GLOBAL_SHORTCUT_STATUS_CHANNEL = 'acfConsole:globalShortcutStatus' as const;
export const GLOBAL_SHORTCUT_SET_CHANNEL = 'acfConsole:globalShortcutSet' as const;
export const QUICK_ASK_SHORTCUT_STATUS_CHANNEL = 'acfConsole:quickAskShortcutStatus' as const;
export const QUICK_ASK_SHORTCUT_SET_CHANNEL = 'acfConsole:quickAskShortcutSet' as const;

type GlobalShortcutIpcResult =
  | { ok: true; data: GlobalShortcutStatus }
  | {
      ok: false;
      error: string;
      reason?: GlobalShortcutFailureReason;
      data?: GlobalShortcutStatus;
    };

/** 仅用于读写 configStore 中尚未进入 AppConfig 类型的 quickAsk 配置键。 */
interface RawShortcutConfigAccess {
  get(key: string): unknown;
  setRaw(key: string, value: unknown): void;
}

let installed = false;

function shortcutConfigAdapter(): GlobalShortcutConfigStore {
  const raw = configStore as unknown as RawShortcutConfigAccess;
  return {
    get: (key) => {
      if (
        key === 'globalShortcutQuickAskEnabled' ||
        key === 'globalShortcutQuickAskAccelerator'
      ) {
        return raw.get(key);
      }
      return configStore.get(key);
    },
    save: (patch) => {
      const legacy: { globalShortcutEnabled?: boolean; globalShortcutAccelerator?: string } = {};
      if (typeof patch.globalShortcutEnabled === 'boolean') {
        legacy.globalShortcutEnabled = patch.globalShortcutEnabled;
      }
      if (typeof patch.globalShortcutAccelerator === 'string') {
        legacy.globalShortcutAccelerator = patch.globalShortcutAccelerator;
      }
      if (Object.keys(legacy).length > 0) {
        configStore.saveGlobalShortcutConfig(legacy);
      }
      let quickAskTouched = false;
      if (typeof patch.globalShortcutQuickAskEnabled === 'boolean') {
        raw.setRaw('globalShortcutQuickAskEnabled', patch.globalShortcutQuickAskEnabled);
        quickAskTouched = true;
      }
      if (typeof patch.globalShortcutQuickAskAccelerator === 'string') {
        raw.setRaw(
          'globalShortcutQuickAskAccelerator',
          patch.globalShortcutQuickAskAccelerator.trim(),
        );
        quickAskTouched = true;
      }
      if (quickAskTouched) {
        // 与 saveGlobalShortcutConfig 同口径收紧配置文件权限（同时兼容旧配置）。
        configStore.saveGlobalShortcutConfig({});
      }
    },
  };
}

function ensureGlobalShortcutRuntime(): void {
  if (installed) return;
  installed = true;
  installGlobalShortcutRuntime({
    configStore: shortcutConfigAdapter(),
    app: {
      whenReady: () => app.whenReady(),
      on: (event, listener) => app.on(event, listener),
    },
    onTrigger: () => windowManager.focusOrOpenStatus(),
    onQuickAskTrigger: () => toggleQuickAskWindow(),
    log: (message) => log.warn(message),
  });
}

function registerStatusHandler(
  acfIpc: GuardedIpcMain,
  channel: string,
  readStatus: () => GlobalShortcutStatus,
): void {
  acfIpc.handle(channel, (): GlobalShortcutIpcResult => {
    try {
      return { ok: true, data: readStatus() };
    } catch (err: unknown) {
      return {
        ok: false,
        error: sanitizeIpcError(err, 'failed to read global shortcut status'),
      };
    }
  });
}

function registerSetHandler(
  acfIpc: GuardedIpcMain,
  channel: string,
  setEnabled: (enabled: boolean) => { ok: boolean; reason?: GlobalShortcutFailureReason; detail?: string },
  readStatus: () => GlobalShortcutStatus,
): void {
  acfIpc.handle(channel, (_event, input: unknown): GlobalShortcutIpcResult => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return { ok: false, error: 'invalid global shortcut payload' };
    }
    const enabled = (input as { enabled?: unknown }).enabled;
    if (typeof enabled !== 'boolean') {
      return { ok: false, error: 'invalid global shortcut payload' };
    }
    try {
      const result = setEnabled(enabled);
      const status = readStatus();
      if (!result.ok) {
        return {
          ok: false,
          reason: result.reason,
          error: result.detail
            ? sanitizeIpcError(result.detail, 'global shortcut registration failed')
            : `global shortcut registration failed: ${result.reason ?? 'unknown'}`,
          data: status,
        };
      }
      return { ok: true, data: status };
    } catch (err: unknown) {
      return {
        ok: false,
        error: sanitizeIpcError(err, 'failed to update global shortcut'),
      };
    }
  });
}

export function registerGlobalShortcutIpcHandlers(acfIpc: GuardedIpcMain): void {
  ensureGlobalShortcutRuntime();

  // focusMain 槽位（既有行为/返回形状保持不变）
  registerStatusHandler(acfIpc, GLOBAL_SHORTCUT_STATUS_CHANNEL, getGlobalShortcutStatus);
  registerSetHandler(acfIpc, GLOBAL_SHORTCUT_SET_CHANNEL, setGlobalShortcutEnabled, getGlobalShortcutStatus);

  // quickAsk 槽位（独立注册/状态/冲突回报）
  registerStatusHandler(acfIpc, QUICK_ASK_SHORTCUT_STATUS_CHANNEL, getQuickAskShortcutStatus);
  registerSetHandler(acfIpc, QUICK_ASK_SHORTCUT_SET_CHANNEL, setQuickAskShortcutEnabled, getQuickAskShortcutStatus);
}