/**
 * C10（Wave 26）：系统级热键（只注册「唤起/回主窗口」一个动作）。
 *
 * Wave 42 DESK-1：在同一 runtime 上扩展**双槽位**（向后兼容）：
 *  · focusMain —— 原有槽位，默认 CommandOrControl+Shift+E，触发主窗口唤起；
 *  · quickAsk  —— 新增槽位，默认 CommandOrControl+Shift+Space，触发 Quick-Ask 悬浮启动器。
 * 两个槽位独立注册 / 独立注销 / 独立状态与冲突回报：任一槽位失败（被其他应用
 * 占用等）不影响另一个槽位，也不改变原 focusMain 的返回值形状（既有 selftest
 * 对 getGlobalShortcutStatus() 做整对象 deepStrictEqual）。
 *
 * 设计：
 *  · 本文件不 import electron 运行时（只在真正注册时惰性 require），
 *    selftest 可在裸 Node 里注入假 registry / 假 app / 假 configStore 直接驱动；
 *  · 状态三态：enabled（配置期望） / registered（真实注册成功） / reason（最近失败原因）；
 *  · 注册失败如实返回 unsupported | conflict | invalid，不静默吞；
 *  · `setEnabled(true)` / `setQuickAskEnabled(true)` 失败回滚配置为 false（由 IPC 层调用）；
 *  · `install()` 使用 app.whenReady() 恢复上次启用，app.on('will-quit') 注销两个槽位。
 */
export const DEFAULT_GLOBAL_SHORTCUT_ACCELERATOR = 'CommandOrControl+Shift+E';
export const DEFAULT_QUICK_ASK_SHORTCUT_ACCELERATOR = 'CommandOrControl+Shift+Space';

export type GlobalShortcutSlot = 'focusMain' | 'quickAsk';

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

export type GlobalShortcutConfigKey =
  | 'globalShortcutEnabled'
  | 'globalShortcutAccelerator'
  | 'globalShortcutQuickAskEnabled'
  | 'globalShortcutQuickAskAccelerator';

/** 只暴露热键需要的 configStore 能力（便于测试注入）。 */
export interface GlobalShortcutConfigStore {
  get(key: GlobalShortcutConfigKey): unknown;
  save(patch: {
    globalShortcutEnabled?: boolean;
    globalShortcutAccelerator?: string;
    globalShortcutQuickAskEnabled?: boolean;
    globalShortcutQuickAskAccelerator?: string;
  }): void;
}

export interface GlobalShortcutAppLike {
  whenReady(): Promise<unknown>;
  on(event: 'will-quit', listener: () => void): unknown;
}

export interface GlobalShortcutRuntimeDeps {
  configStore: GlobalShortcutConfigStore;
  onTrigger: () => void;
  /** Wave 42 DESK-1：quickAsk 槽位触发回调（生产接 toggleQuickAskWindow）。 */
  onQuickAskTrigger?: () => void;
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
  /** Wave 42 DESK-1：quickAsk 槽位（独立注册/状态/回滚）。 */
  registerQuickAskShortcut(
    accelerator: string,
    onTrigger?: () => void,
  ): GlobalShortcutRegisterResult;
  unregisterQuickAskShortcut(): void;
  getQuickAskShortcutStatus(): GlobalShortcutStatus;
  setQuickAskEnabled(enabled: boolean): GlobalShortcutRegisterResult;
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

interface ActiveShortcut {
  accelerator: string;
  registry: GlobalShortcutRegistry;
}

interface SlotDefinition {
  enabledKey: 'globalShortcutEnabled' | 'globalShortcutQuickAskEnabled';
  acceleratorKey: 'globalShortcutAccelerator' | 'globalShortcutQuickAskAccelerator';
  defaultAccelerator: string;
}

const SLOT_DEFINITIONS: Readonly<Record<GlobalShortcutSlot, SlotDefinition>> = {
  focusMain: {
    enabledKey: 'globalShortcutEnabled',
    acceleratorKey: 'globalShortcutAccelerator',
    defaultAccelerator: DEFAULT_GLOBAL_SHORTCUT_ACCELERATOR,
  },
  quickAsk: {
    enabledKey: 'globalShortcutQuickAskEnabled',
    acceleratorKey: 'globalShortcutQuickAskAccelerator',
    defaultAccelerator: DEFAULT_QUICK_ASK_SHORTCUT_ACCELERATOR,
  },
};

interface SlotState {
  active: ActiveShortcut | null;
  lastReason: GlobalShortcutFailureReason | null;
  lastDetail: string | null;
}

function emptySlotState(): SlotState {
  return { active: null, lastReason: null, lastDetail: null };
}

export function createGlobalShortcutController(
  deps: GlobalShortcutRuntimeDeps,
): GlobalShortcutRuntime {
  let registry: GlobalShortcutRegistry | null | undefined = deps.registry;
  let appLike: GlobalShortcutAppLike | null | undefined = deps.app;
  const slots: Record<GlobalShortcutSlot, SlotState> = {
    focusMain: emptySlotState(),
    quickAsk: emptySlotState(),
  };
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
  const readEnabled = (slot: GlobalShortcutSlot): boolean =>
    deps.configStore.get(SLOT_DEFINITIONS[slot].enabledKey) === true;
  const readAccelerator = (slot: GlobalShortcutSlot): string => {
    const raw = deps.configStore.get(SLOT_DEFINITIONS[slot].acceleratorKey);
    return typeof raw === 'string' && raw.trim() !== ''
      ? raw.trim()
      : SLOT_DEFINITIONS[slot].defaultAccelerator;
  };
  const triggerFor = (slot: GlobalShortcutSlot): (() => void) => {
    if (slot === 'quickAsk') {
      return (
        deps.onQuickAskTrigger ??
        ((): void => {
          log('[global-shortcut] quickAsk trigger is not configured');
        })
      );
    }
    return deps.onTrigger;
  };

  const fail = (
    slot: GlobalShortcutSlot,
    reason: GlobalShortcutFailureReason,
    detail: string,
  ): GlobalShortcutRegisterResult => {
    slots[slot].lastReason = reason;
    slots[slot].lastDetail = detail;
    return { ok: false, reason, detail };
  };

  const unregisterSlot = (slot: GlobalShortcutSlot): void => {
    const state = slots[slot];
    if (state.active) {
      try {
        state.active.registry.unregister(state.active.accelerator);
      } catch (err: unknown) {
        log(
          `[global-shortcut] unregister ${slot} failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      state.active = null;
    }
    state.lastReason = null;
    state.lastDetail = null;
  };

  const attempt = (
    slot: GlobalShortcutSlot,
    accelerator: string,
    trigger: () => void,
  ): GlobalShortcutRegisterResult => {
    const value = typeof accelerator === 'string' ? accelerator.trim() : '';
    if (!isPlausibleAccelerator(value)) {
      return fail(slot, 'invalid', 'accelerator must be a non-empty Electron accelerator');
    }
    const reg = resolvedRegistry();
    if (!reg) {
      return fail(slot, 'unsupported', 'globalShortcut API is unavailable in this environment');
    }
    const state = slots[slot];
    if (state.active) {
      try {
        state.active.registry.unregister(state.active.accelerator);
      } catch (err: unknown) {
        log(
          `[global-shortcut] unregister previous ${slot} failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      state.active = null;
    }
    try {
      const ok = reg.register(value, trigger);
      if (!ok) {
        // Electron 的 register 返回 false 无法区分「被占用」与「系统拒绝」；
        // 统一按 conflict 回报并在 detail 里写明可能是占用或系统不支持。
        return fail(
          slot,
          'conflict',
          `globalShortcut.register returned false for ${value} (taken by another app, or unsupported on this desktop)`,
        );
      }
      state.active = { accelerator: value, registry: reg };
      state.lastReason = null;
      state.lastDetail = null;
      return { ok: true };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      const reason: GlobalShortcutFailureReason =
        /invalid|parse|accelerator/i.test(message) ? 'invalid' : 'unsupported';
      return fail(slot, reason, message || 'globalShortcut.register threw');
    }
  };

  const statusFor = (slot: GlobalShortcutSlot): GlobalShortcutStatus => {
    const state = slots[slot];
    const enabled = readEnabled(slot);
    const accelerator = state.active?.accelerator ?? readAccelerator(slot);
    const registered = state.active !== null;
    return {
      enabled,
      registered,
      accelerator,
      reason: registered ? null : state.lastReason,
      detail: registered ? null : state.lastDetail,
    };
  };

  const persistEnabled = (slot: GlobalShortcutSlot, enabled: boolean): void => {
    if (slot === 'quickAsk') {
      deps.configStore.save({ globalShortcutQuickAskEnabled: enabled });
      return;
    }
    deps.configStore.save({ globalShortcutEnabled: enabled });
  };

  const setSlotEnabled = (
    slot: GlobalShortcutSlot,
    enabled: boolean,
  ): GlobalShortcutRegisterResult => {
    if (!enabled) {
      unregisterSlot(slot);
      try {
        persistEnabled(slot, false);
      } catch (err: unknown) {
        return fail(
          slot,
          'unsupported',
          `failed to persist global shortcut setting: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      return { ok: true };
    }
    const result = attempt(slot, readAccelerator(slot), triggerFor(slot));
    if (!result.ok) {
      // 启用失败：回滚配置为关闭，保留 lastReason 让 UI 能显示原因。
      try {
        persistEnabled(slot, false);
      } catch (err: unknown) {
        log(
          `[global-shortcut] rollback persist ${slot} failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      return result;
    }
    try {
      persistEnabled(slot, true);
    } catch (err: unknown) {
      unregisterSlot(slot);
      return fail(
        slot,
        'unsupported',
        `failed to persist global shortcut setting: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    return { ok: true };
  };

  const restoreSlot = (slot: GlobalShortcutSlot): void => {
    if (!readEnabled(slot)) return;
    const result = attempt(slot, readAccelerator(slot), triggerFor(slot));
    if (!result.ok) {
      log(
        `[global-shortcut] restore ${slot} at app ready failed: ${result.reason ?? 'unknown'} ${result.detail ?? ''}`,
      );
    }
  };

  const runtime: GlobalShortcutRuntime = {
    registerGlobalShortcut(accelerator, onTrigger) {
      return attempt('focusMain', accelerator, onTrigger ?? deps.onTrigger);
    },
    unregisterGlobalShortcut() {
      unregisterSlot('focusMain');
    },
    getGlobalShortcutStatus() {
      return statusFor('focusMain');
    },
    setEnabled(enabled) {
      return setSlotEnabled('focusMain', enabled);
    },
    registerQuickAskShortcut(accelerator, onTrigger) {
      return attempt('quickAsk', accelerator, onTrigger ?? triggerFor('quickAsk'));
    },
    unregisterQuickAskShortcut() {
      unregisterSlot('quickAsk');
    },
    getQuickAskShortcutStatus() {
      return statusFor('quickAsk');
    },
    setQuickAskEnabled(enabled) {
      return setSlotEnabled('quickAsk', enabled);
    },
    install() {
      if (installed) return;
      installed = true;
      const restore = (): void => {
        restoreSlot('focusMain');
        restoreSlot('quickAsk');
      };
      const app = resolvedApp();
      if (app) {
        try {
          app.on('will-quit', () => {
            unregisterSlot('focusMain');
            unregisterSlot('quickAsk');
          });
          void Promise.resolve(app.whenReady())
            .then(restore)
            .catch((err: unknown) => {
              fail(
                'focusMain',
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

export function registerQuickAskGlobalShortcut(
  accelerator: string,
  onTrigger?: () => void,
): GlobalShortcutRegisterResult {
  if (!currentRuntime) {
    return { ok: false, reason: 'unsupported', detail: 'global shortcut runtime not installed' };
  }
  return currentRuntime.registerQuickAskShortcut(accelerator, onTrigger);
}

export function unregisterQuickAskGlobalShortcut(): void {
  currentRuntime?.unregisterQuickAskShortcut();
}

export function getQuickAskShortcutStatus(): GlobalShortcutStatus {
  if (currentRuntime) return currentRuntime.getQuickAskShortcutStatus();
  return {
    enabled: false,
    registered: false,
    accelerator: DEFAULT_QUICK_ASK_SHORTCUT_ACCELERATOR,
    reason: null,
    detail: null,
  };
}

export function setQuickAskShortcutEnabled(enabled: boolean): GlobalShortcutRegisterResult {
  if (!currentRuntime) {
    return { ok: false, reason: 'unsupported', detail: 'global shortcut runtime not installed' };
  }
  return currentRuntime.setQuickAskEnabled(enabled);
}