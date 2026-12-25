/**
 * C10（Wave 26）：系统级热键（只注册「唤起/回主窗口」一个动作）。
 *
 * 设计：
 *  · 本文件不 import electron 运行时（只在真正注册时惰性 require），
 *    selftest 可在裸 Node 里注入假 registry / 假 app / 假 configStore 直接驱动；
 *  · 状态三态：enabled（配置期望） / registered（真实注册成功） / reason（最近失败原因）；
 *  · 注册失败如实返回 unsupported | conflict | invalid，不静默吞；
 *  · `setEnabled(true)` 失败回滚配置为 false（由 IPC 层调用）；
 *  · `install()` 使用 app.whenReady() 恢复上次启用，app.on('will-quit') 注销。
 */
export const DEFAULT_GLOBAL_SHORTCUT_ACCELERATOR = 'CommandOrControl+Shift+E';

export type GlobalShortcutFailureReason = 'unsupported' | 'conflict' | 'invalid';

export interface GlobalShortcutRegisterResult {
  ok: boolean;
  reason?: GlobalShortcutFailureReason;
  detail?: string;
}

export interface GlobalShortcutStatus {
  /** 配置期望是否启用（失败回滚后为 false） */
  enabled: boolean;
  /** 当前是否真的注册成功 */
  registered: boolean;
  /** 当前尝试/已注册的 Electron accelerator */
  accelerator: string;
  /** 最近一次失败原因；成功或未启用时为 null（失败回滚后保留原因供 UI 展示） */
  reason: GlobalShortcutFailureReason | null;
  /** 失败详情（脱敏后的错误串，可选） */
  detail: string | null;
}

export interface GlobalShortcutRegistry {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
}

/** 只暴露热键需要的两个 configStore 能力（便于测试注入）。 */
export interface GlobalShortcutConfigStore {
  get(key: 'globalShortcutEnabled' | 'globalShortcutAccelerator'): unknown;
  save(patch: { globalShortcutEnabled?: boolean }): void;
}

export interface GlobalShortcutAppLike {
  whenReady(): Promise<unknown>;
  on(event: 'will-quit', listener: () => void): unknown;
}

export interface GlobalShortcutRuntimeDeps {
  configStore: GlobalShortcutConfigStore;
  onTrigger: () => void;
  /** undefined → 惰性 require electron.globalShortcut；null → 明确不支持。 */
  registry?: GlobalShortcutRegistry | null;
  /** undefined → 惰性 require electron.app；null → 不装生命周期。 */
  app?: GlobalShortcutAppLike | null;
  log?: (message: string) => void;
}

export interface GlobalShortcutRuntime {
  registerGlobalShortcut(
    accelerator: string,
    onTrigger?: () => void,
  ): GlobalShortcutRegisterResult;
  unregisterGlobalShortcut(): void;
  getGlobalShortcutStatus(): GlobalShortcutStatus;
  setEnabled(enabled: boolean): GlobalShortcutRegisterResult;
  install(): void;
}

let browserElectronGlobalShortcut: GlobalShortcutRegistry | null | undefined;

function resolveElectronGlobalShortcut(): GlobalShortcutRegistry | null {
  if (browserElectronGlobalShortcut !== undefined) return browserElectronGlobalShortcut;
  try {
    // 惰性 require：selftest 注入替身时永远不会走到这里。
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electron = require('electron') as {
      globalShortcut?: {
        register?: (accelerator: string, callback: () => void) => boolean;
        unregister?: (accelerator: string) => void;
      };
    };
    const gs = electron.globalShortcut;
    if (!gs || typeof gs.register !== 'function' || typeof gs.unregister !== 'function') {
      browserElectronGlobalShortcut = null;
      return null;
    }
    browserElectronGlobalShortcut = {
      register: (accelerator, callback) => gs.register!(accelerator, callback) === true,
      unregister: (accelerator) => {
        gs.unregister!(accelerator);
      },
    };
    return browserElectronGlobalShortcut;
  } catch {
    browserElectronGlobalShortcut = null;
    return null;
  }
}

function resolveElectronApp(): GlobalShortcutAppLike | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electron = require('electron') as {
      app?: {
        whenReady?: () => Promise<unknown>;
        on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
      };
    };
    const app = electron.app;
    if (!app || typeof app.whenReady !== 'function' || typeof app.on !== 'function') return null;
    return {
      whenReady: () => app.whenReady!(),
      on: (event, listener) => app.on!(event, listener as (...args: unknown[]) => void),
    };
  } catch {
    return null;
  }
}

/**
 * Electron accelerator 粗校验：非空、无控制字符、不是只有修饰键、不是悬空 `+`。
 * 真正的语法合法性仍交给 Electron（非法会抛/返回 false）。
 */
export function isPlausibleAccelerator(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const raw = value.trim();
  if (!raw || raw.length > 100) return false;
  if (/[\r\n\t]/.test(raw)) return false;
  const parts = raw.split('+').map((part) => part.trim());
  if (parts.some((part) => part === '')) return false;
  const last = parts[parts.length - 1] ?? '';
  if (
    /^(ctrl|control|cmd|command|alt|option|shift|meta|super|commandorcontrol|cmdorctrl)$/i.test(last)
  ) {
    return false;
  }
  return true;
}

export function createGlobalShortcutController(
  deps: GlobalShortcutRuntimeDeps,
): GlobalShortcutRuntime {
  let registry: GlobalShortcutRegistry | null | undefined = deps.registry;
  let appLike: GlobalShortcutAppLike | null | undefined = deps.app;
  let active: { accelerator: string; registry: GlobalShortcutRegistry } | null = null;
  let lastReason: GlobalShortcutFailureReason | null = null;
  let lastDetail: string | null = null;
  let installed = false;

  const log = (message: string): void => {
    try {
      deps.log?.(message);
    } catch {
      /* logging must never break shortcut handling */
    }
  };

  const resolvedRegistry = (): GlobalShortcutRegistry | null => {
    if (registry === undefined) registry = resolveElectronGlobalShortcut();
    return registry ?? null;
  };
  const resolvedApp = (): GlobalShortcutAppLike | null => {
    if (appLike === undefined) appLike = resolveElectronApp();
    return appLike ?? null;
  };
  const readEnabled = (): boolean => deps.configStore.get('globalShortcutEnabled') === true;
  const readAccelerator = (): string => {
    const raw = deps.configStore.get('globalShortcutAccelerator');
    return typeof raw === 'string' && raw.trim() !== ''
      ? raw.trim()
      : DEFAULT_GLOBAL_SHORTCUT_ACCELERATOR;
  };

  const fail = (
    reason: GlobalShortcutFailureReason,
    detail: string,
  ): GlobalShortcutRegisterResult => {
    lastReason = reason;
    lastDetail = detail;
    return { ok: false, reason, detail };
  };

  const unregister = (): void => {
    if (active) {
      try {
        active.registry.unregister(active.accelerator);
      } catch (err: unknown) {
        log(
          `[global-shortcut] unregister failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      active = null;
    }
    lastReason = null;
    lastDetail = null;
  };

  const attempt = (
    accelerator: string,
    trigger: () => void,
  ): GlobalShortcutRegisterResult => {
    const value = typeof accelerator === 'string' ? accelerator.trim() : '';
    if (!isPlausibleAccelerator(value)) {
      return fail('invalid', 'accelerator must be a non-empty Electron accelerator');
    }
    const reg = resolvedRegistry();
    if (!reg) {
      return fail('unsupported', 'globalShortcut API is unavailable in this environment');
    }
    if (active) {
      try {
        active.registry.unregister(active.accelerator);
      } catch (err: unknown) {
        log(
          `[global-shortcut] unregister previous failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      active = null;
    }
    try {
      const ok = reg.register(value, trigger);
      if (!ok) {
        // Electron 的 register 返回 false 无法区分「被占用」与「系统拒绝」；
        // 统一按 conflict 回报并在 detail 里写明可能是占用或系统不支持。
        return fail(
          'conflict',
          `globalShortcut.register returned false for ${value} (taken by another app, or unsupported on this desktop)`,
        );
      }
      active = { accelerator: value, registry: reg };
      lastReason = null;
      lastDetail = null;
      return { ok: true };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      const reason: GlobalShortcutFailureReason =
        /invalid|parse|accelerator/i.test(message) ? 'invalid' : 'unsupported';
      return fail(reason, message || 'globalShortcut.register threw');
    }
  };

  const runtime: GlobalShortcutRuntime = {
    registerGlobalShortcut(accelerator, onTrigger) {
      return attempt(accelerator, onTrigger ?? deps.onTrigger);
    },
    unregisterGlobalShortcut: unregister,
    getGlobalShortcutStatus() {
      const enabled = readEnabled();
      const accelerator = active?.accelerator ?? readAccelerator();
      const registered = active !== null;
      return {
        enabled,
        registered,
        accelerator,
        reason: registered ? null : lastReason,
        detail: registered ? null : lastDetail,
      };
    },
    setEnabled(enabled) {
      if (!enabled) {
        unregister();
        try {
          deps.configStore.save({ globalShortcutEnabled: false });
        } catch (err: unknown) {
          return fail(
            'unsupported',
            `failed to persist global shortcut setting: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
        return { ok: true };
      }
      const result = attempt(readAccelerator(), deps.onTrigger);
      if (!result.ok) {
        // 启用失败：回滚配置为关闭，保留 lastReason 让 UI 能显示原因。
        try {
          deps.configStore.save({ globalShortcutEnabled: false });
        } catch (err: unknown) {
          log(
            `[global-shortcut] rollback persist failed: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
        return result;
      }
      try {
        deps.configStore.save({ globalShortcutEnabled: true });
      } catch (err: unknown) {
        unregister();
        return fail(
          'unsupported',
          `failed to persist global shortcut setting: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      return { ok: true };
    },
    install() {
      if (installed) return;
      installed = true;
      const restore = (): void => {
        if (!readEnabled()) return;
        const result = attempt(readAccelerator(), deps.onTrigger);
        if (!result.ok) {
          log(`[global-shortcut] restore at app ready failed: ${result.reason ?? 'unknown'} ${result.detail ?? ''}`);
        }
      };
      const app = resolvedApp();
      if (app) {
        try {
          app.on('will-quit', () => {
            unregister();
          });
          void Promise.resolve(app.whenReady())
            .then(restore)
            .catch((err: unknown) => {
              fail(
                'unsupported',
                `app.whenReady failed: ${err instanceof Error ? err.message : String(err)}`,
              );
              log(`[global-shortcut] app.whenReady failed: ${err instanceof Error ? err.message : String(err)}`);
            });
          return;
        } catch (err: unknown) {
          log(
            `[global-shortcut] app lifecycle wiring failed: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
      restore();
    },
  };
  return runtime;
}

let currentRuntime: GlobalShortcutRuntime | null = null;

/** 生产入口：由 global-shortcut-ipc 用真实 app/configStore/windowManager 调用一次。 */
export function installGlobalShortcutRuntime(
  deps: GlobalShortcutRuntimeDeps,
): GlobalShortcutRuntime {
  if (currentRuntime) return currentRuntime;
  currentRuntime = createGlobalShortcutController(deps);
  currentRuntime.install();
  return currentRuntime;
}

/** 测试/重新接线用：替换当前 runtime（不自动 install）。 */
export function configureGlobalShortcutRuntime(
  deps: GlobalShortcutRuntimeDeps,
): GlobalShortcutRuntime {
  currentRuntime = createGlobalShortcutController(deps);
  return currentRuntime;
}

export function registerGlobalShortcut(
  accelerator: string,
  onTrigger: () => void,
): GlobalShortcutRegisterResult {
  if (!currentRuntime) {
    return { ok: false, reason: 'unsupported', detail: 'global shortcut runtime not installed' };
  }
  return currentRuntime.registerGlobalShortcut(accelerator, onTrigger);
}

export function unregisterGlobalShortcut(): void {
  currentRuntime?.unregisterGlobalShortcut();
}

export function getGlobalShortcutStatus(): GlobalShortcutStatus {
  if (currentRuntime) return currentRuntime.getGlobalShortcutStatus();
  return {
    enabled: false,
    registered: false,
    accelerator: DEFAULT_GLOBAL_SHORTCUT_ACCELERATOR,
    reason: null,
    detail: null,
  };
}

export function setGlobalShortcutEnabled(enabled: boolean): GlobalShortcutRegisterResult {
  if (!currentRuntime) {
    return { ok: false, reason: 'unsupported', detail: 'global shortcut runtime not installed' };
  }
  return currentRuntime.setEnabled(enabled);
}
