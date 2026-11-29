/**
 * A-CORE 依赖注入缝：把 ConfigStore 与全局 fetch 收口到一处，生产惰性接真实
 * ConfigStore（与 local-agent/service.ts 同款 lazy require，import 本模块不产生
 * Electron 副作用），selftest 注入内存替身与假 fetch（绝不真发网）。
 */
import type { AcfSession } from './types';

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
