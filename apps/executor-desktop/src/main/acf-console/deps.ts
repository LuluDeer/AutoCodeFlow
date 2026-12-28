/**
 * A-CORE 依赖注入缝：把 ConfigStore 与全局 fetch 收口到一处，生产惰性接真实
 * ConfigStore（与 local-agent/service.ts 同款 lazy require，import 本模块不产生
 * Electron 副作用），selftest 注入内存替身与假 fetch（绝不真发网）。
 */
import type { AcfSession } from './types';
import type { EmployeeSessionWindowResult } from '../employee-window';

export interface AcfConsoleStore {
  getAcfConsoleSession(): AcfSession | undefined;
  setAcfConsoleSession(session: AcfSession): void;
  clearAcfConsoleSession(): void;
  getAdminApiUrl(): string;
}

let injectedStore: AcfConsoleStore | null = null;
let defaultStore: AcfConsoleStore | null = null;
let injectedFetch: typeof fetch | null = null;

/** selftest 用：注入内存 store；传 null 恢复真实 ConfigStore。 */
export function setAcfConsoleStore(store: AcfConsoleStore | null): void {
  injectedStore = store;
  if (!store) defaultStore = null;
}

export function getAcfConsoleStore(): AcfConsoleStore {
  if (injectedStore) return injectedStore;
  if (!defaultStore) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('../config-store') as typeof import('../config-store');
    const cs = new mod.ConfigStore();
    defaultStore = {
      getAcfConsoleSession: () => cs.getAcfConsoleSession(),
      setAcfConsoleSession: (s: AcfSession) => cs.setAcfConsoleSession(s),
      clearAcfConsoleSession: () => cs.clearAcfConsoleSession(),
      getAdminApiUrl: () => {
        const raw = cs.get('adminApiUrl');
        return typeof raw === 'string' ? raw : '';
      },
    };
  }
  return defaultStore;
}

/** selftest 用：注入假 fetch；传 null 恢复全局 fetch。 */
export function setAcfFetchImpl(fn: typeof fetch | null): void {
  injectedFetch = fn;
}

export function getAcfFetchImpl(): typeof fetch {
  return injectedFetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
}

/**
 * C12（Wave 29）：员工会话独立窗口的**窗口层注入缝**。
 *
 * 为什么不用模块级 import：windowManager 是 index.ts 里 new WindowManager() 的
 * 单实例，而 ipc 注册在 ipc-handlers.ts 更早就完成了；直接 import window-manager 会
 * 让 acf-console 反向依赖窗口层并形成环。这里沿用本文件既有的「注入缝」纪律：
 * 生产由 index.ts 在创建 windowManager 后设置一次，selftest 注入替身。
 *
 * 未注入（极早启动/被清空）时调用方拿到 null ⇒ 回 rejected/create-failed
 * （不建窗、不抛错），绝不静默当作成功。
 */
let employeeWindowOpener: ((input: unknown) => EmployeeSessionWindowResult) | null = null;

export function setEmployeeWindowOpener(
  fn: ((input: unknown) => EmployeeSessionWindowResult) | null,
): void {
  employeeWindowOpener = fn;
}

export function getEmployeeWindowOpener(): ((input: unknown) => EmployeeSessionWindowResult) | null {
  return employeeWindowOpener;
}
