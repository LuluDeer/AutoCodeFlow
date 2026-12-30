/**
 * R120-H3：启动/刷新恢复接线（消费 lib/recovery-navigation.ts）。
 *
 * main.tsx 在模块求值期调用一次 runStartupRecovery()：
 * ① 用真实 Navigation Timing API + sessionStorage 标记 + 登录态上下文分流 renderer-reload / cold-start；
 * ② 用 writeBackupViaStaging 写会话恢复标记备份（校验→staging→回读→一次性提交，失败保留原备份）；
 * ③ 用 evaluateRecoveryManifest 对启动关键证据做 fail-closed 决议，权威证据仍在时不得当新初始化；
 * ④ 把决议暴露到 document.documentElement.dataset，并写入 sessionStorage 标记供下次刷新形成第二信号。
 * 不阻塞渲染、不改首屏预取、不改 first-restore 不弹条语义。
 */
import { useAuthStore } from '../store/auth';
import {
  classifyNavigation,
  createRecoveryManifest,
  evaluateRecoveryManifest,
  writeBackupViaStaging,
  type NavigationDecision,
  type RecoveryDecision,
  type StagingStore,
} from './recovery-navigation';

export const STARTUP_RECOVERY_MARKER_KEY = 'acf.startup-recovery.marker.v1';
export const STARTUP_RECOVERY_BACKUP_KEY = 'acf.startup-recovery.backup.v1';
export const STARTUP_RECOVERY_STAGING_KEY = 'acf.startup-recovery.backup.v1.staging';
export const STARTUP_RECOVERY_COLD_START_KEY = 'acf.startup-recovery.cold-start.v1';
export const STARTUP_RECOVERY_MANIFEST_PATHS = [
  '/startup/session-marker',
  '/startup/session-backup',
] as const;

export interface StartupRecoveryDeps {
  store: StagingStore;
  navigationType: string | null;
  navigationApiAvailable: boolean;
  hasLiveSessionContext: boolean;
  explicitColdStart?: boolean;
  root?: HTMLElement | null;
  now?: () => number;
}

export interface StartupRecoveryResult {
  navigation: NavigationDecision;
  recovery: RecoveryDecision;
  backupCommitted: boolean;
}

function isValidBackup(raw: string): boolean {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return false;
    const rec = parsed as Record<string, unknown>;
    return typeof rec.kind === 'string' && rec.kind.length > 0 && typeof rec.at === 'number' && Number.isFinite(rec.at);
  } catch {
    return false;
  }
}

function safeRead(store: StagingStore, key: string): string | null {
  try {
    return store.read(key);
  } catch {
    return null;
  }
}

export function runStartupRecoveryWith(deps: StartupRecoveryDeps): StartupRecoveryResult {
  const { store, navigationType, navigationApiAvailable, hasLiveSessionContext, explicitColdStart, root, now } = deps;
  const marker = safeRead(store, STARTUP_RECOVERY_MARKER_KEY);
  const navigation = classifyNavigation({
    navigationType,
    navigationApiAvailable,
    hasSessionMarker: marker === '1',
    hasLiveSessionContext,
    explicitColdStart,
  });

  const candidate = JSON.stringify({ kind: navigation.kind, at: (now ?? (() => Date.now()))() });
  const staged = writeBackupViaStaging({
    store,
    backupKey: STARTUP_RECOVERY_BACKUP_KEY,
    stagingKey: STARTUP_RECOVERY_STAGING_KEY,
    candidate,
    validate: isValidBackup,
  });

  const backupRaw = safeRead(store, STARTUP_RECOVERY_BACKUP_KEY);
  const backupState = backupRaw === null ? 'missing' : isValidBackup(backupRaw) ? 'ok' : 'corrupt';
  const manifest = createRecoveryManifest({ runId: 'startup-recovery', paths: [...STARTUP_RECOVERY_MANIFEST_PATHS] });
  const recovery = evaluateRecoveryManifest(manifest, {
    authoritativeEvidencePresent: backupState === 'ok',
    manifestReadable: marker === '1',
    entryFacts: [
      { path: STARTUP_RECOVERY_MANIFEST_PATHS[0], status: marker === '1' ? 'ok' : 'missing' },
      { path: STARTUP_RECOVERY_MANIFEST_PATHS[1], status: backupState },
    ],
  });

  if (root?.dataset) {
    root.dataset.recoveryNavigation = navigation.kind;
    root.dataset.recoveryDecision = recovery.kind;
    root.dataset.recoveryMayInit = String(recovery.mayInitializeNewSession);
  }
  try {
    store.write(STARTUP_RECOVERY_MARKER_KEY, '1');
  } catch {
    /* 标记写入失败不影响本次启动与后续刷新分类 */
  }
  return { navigation, recovery, backupCommitted: staged.committed };
}

function browserSessionStore(): StagingStore {
  try {
    const raw = window.sessionStorage;
    if (raw) {
      return {
        read: (key) => raw.getItem(key),
        write: (key, value) => raw.setItem(key, value),
        remove: (key) => raw.removeItem(key),
      };
    }
  } catch {
    /* storage 不可用时退化为内存，不阻塞启动 */
  }
  const mem = new Map<string, string>();
  return {
    read: (key) => mem.get(key) ?? null,
    write: (key, value) => { mem.set(key, value); },
    remove: (key) => { mem.delete(key); },
  };
}

/** main.tsx 启动期调用一次；任何异常均 fail-closed 不阻塞渲染。 */
export function runStartupRecovery(): StartupRecoveryResult {
  let navigationType: string | null = null;
  let navigationApiAvailable = false;
  try {
    const entries = performance.getEntriesByType?.('navigation');
    if (entries && entries.length > 0) {
      navigationApiAvailable = true;
      navigationType = (entries[0] as PerformanceNavigationTiming).type ?? null;
    }
  } catch {
    /* Navigation Timing API 不可用 → 按少信号 fail-closed */
  }
  let token: string | null = null;
  try { token = useAuthStore.getState().token; } catch { /* fail-closed */ }
  const store = browserSessionStore();
  const explicitColdStart = safeRead(store, STARTUP_RECOVERY_COLD_START_KEY) === '1';
  return runStartupRecoveryWith({
    store,
    navigationType,
    navigationApiAvailable,
    hasLiveSessionContext: Boolean(token),
    explicitColdStart,
    root: typeof document !== 'undefined' ? document.documentElement : null,
  });
}