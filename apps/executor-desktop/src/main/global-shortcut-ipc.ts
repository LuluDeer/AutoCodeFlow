/**
 * C10：系统级热键 IPC 接线。
 *
 * 两条字面量 channel（复用 acfConsole 的 guarded IpcMain，sender 闸不变）：
 *   · acfConsole:globalShortcutStatus → { ok:true, data:GlobalShortcutStatus }
 *   · acfConsole:globalShortcutSet    → 入参 { enabled:boolean }
 *     成功 { ok:true, data:GlobalShortcutStatus }
 *     失败 { ok:false, reason, error, data:GlobalShortcutStatus }（配置已回滚为关闭）
 *
 * 由 lead 在 main/acf-console/ipc.ts 的 registerAcfConsoleIpcHandlers 末尾加一行：
 *   registerGlobalShortcutIpcHandlers(acfIpc);
 *
 * 生命周期：本函数在 registerIpcHandlers() 内执行（此时 app 已 ready），
 * 调用 installGlobalShortcutRuntime 安装「app.whenReady 后按配置恢复 +
 * app.on('will-quit') 注销」；触发回调是 windowManager.focusOrOpenStatus()。
 */
import { app } from 'electron';
import type { GuardedIpcMain } from './ipc-sender-guard';
import { configStore, windowManager } from './index';
import {
  getGlobalShortcutStatus,
  installGlobalShortcutRuntime,
  setGlobalShortcutEnabled,
  type GlobalShortcutConfigStore,
  type GlobalShortcutFailureReason,
  type GlobalShortcutStatus,
} from './global-shortcut';
import { sanitizeIpcError } from './ipc-error-sanitize';
import log from './logger';

export const GLOBAL_SHORTCUT_STATUS_CHANNEL = 'acfConsole:globalShortcutStatus' as const;
export const GLOBAL_SHORTCUT_SET_CHANNEL = 'acfConsole:globalShortcutSet' as const;

type GlobalShortcutIpcResult =
  | { ok: true; data: GlobalShortcutStatus }
  | {
      ok: false;
      error: string;
      reason?: GlobalShortcutFailureReason;
      data?: GlobalShortcutStatus;
    };

let installed = false;

function shortcutConfigAdapter(): GlobalShortcutConfigStore {
  return {
    get: (key) => configStore.get(key),
    save: (patch) => configStore.saveGlobalShortcutConfig(patch),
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
    log: (message) => log.warn(message),
  });
}

export function registerGlobalShortcutIpcHandlers(acfIpc: GuardedIpcMain): void {
  ensureGlobalShortcutRuntime();

  acfIpc.handle(GLOBAL_SHORTCUT_STATUS_CHANNEL, (): GlobalShortcutIpcResult => {
    try {
      return { ok: true, data: getGlobalShortcutStatus() };
    } catch (err: unknown) {
      return {
        ok: false,
        error: sanitizeIpcError(err, 'failed to read global shortcut status'),
      };
    }
  });

  acfIpc.handle(
    GLOBAL_SHORTCUT_SET_CHANNEL,
    (_event, input: unknown): GlobalShortcutIpcResult => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return { ok: false, error: 'invalid global shortcut payload' };
      }
      const enabled = (input as { enabled?: unknown }).enabled;
      if (typeof enabled !== 'boolean') {
        return { ok: false, error: 'invalid global shortcut payload' };
      }
      try {
        const result = setGlobalShortcutEnabled(enabled);
        const status = getGlobalShortcutStatus();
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
    },
  );
}
