// @vitest-environment jsdom
/**
 * R120-H3：recovery-navigation 接真实启动/恢复路径——刷新/冷启动分流、
 * staging 校验失败保留原备份、权威证据仍在不得当新初始化、卸载/无定时器泄漏。
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  STARTUP_RECOVERY_BACKUP_KEY,
  STARTUP_RECOVERY_COLD_START_KEY,
  STARTUP_RECOVERY_MARKER_KEY,
  STARTUP_RECOVERY_STAGING_KEY,
  runStartupRecoveryWith,
} from '../lib/startup-recovery';
import type { StagingStore } from '../lib/recovery-navigation';

function makeStore(initial: Record<string, string> = {}): StagingStore & { data: Map<string, string> } {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    read: (key) => data.get(key) ?? null,
    write: (key, value) => { data.set(key, value); },
    remove: (key) => { data.delete(key); },
  };
}

beforeEach(() => {
  document.documentElement.removeAttribute('data-recovery-navigation');
  document.documentElement.removeAttribute('data-recovery-decision');
  document.documentElement.removeAttribute('data-recovery-may-init');
});

describe('startup recovery wiring', () => {
  it('classifies renderer reload with two independent signals and commits marker backup', () => {
    const store = makeStore({ [STARTUP_RECOVERY_MARKER_KEY]: '1' });
    const res = runStartupRecoveryWith({
      store,
      navigationType: 'reload',
      navigationApiAvailable: true,
      hasLiveSessionContext: true,
      root: document.documentElement,
      now: () => 1234,
    });
    expect(res.navigation.kind).toBe('renderer-reload');
    expect(res.navigation.positiveSignals).toBeGreaterThanOrEqual(2);
    expect(res.backupCommitted).toBe(true);
    expect(store.data.get(STARTUP_RECOVERY_MARKER_KEY)).toBe('1');
    expect(store.data.get(STARTUP_RECOVERY_STAGING_KEY)).toBeUndefined();
    expect(document.documentElement.dataset.recoveryNavigation).toBe('renderer-reload');
    expect(document.documentElement.dataset.recoveryDecision).toBe('restore');
    expect(document.documentElement.dataset.recoveryMayInit).toBe('false');
  });

  it('explicit cold start overrides reload signals', () => {
    const store = makeStore({
      [STARTUP_RECOVERY_MARKER_KEY]: '1',
      [STARTUP_RECOVERY_COLD_START_KEY]: '1',
    });
    const res = runStartupRecoveryWith({
      store,
      navigationType: 'reload',
      navigationApiAvailable: true,
      hasLiveSessionContext: true,
      explicitColdStart: true,
      root: document.documentElement,
    });
    expect(res.navigation.kind).toBe('cold-start');
    expect(res.navigation.reasons).toContain('explicit-cold-start');
    expect(document.documentElement.dataset.recoveryNavigation).toBe('cold-start');
  });

  it('staging readback failure preserves the original backup', () => {
    const original = JSON.stringify({ kind: 'renderer-reload', at: 1 });
    const store = makeStore({ [STARTUP_RECOVERY_BACKUP_KEY]: original });
    const failing: StagingStore = {
      read: (key) => (key === STARTUP_RECOVERY_STAGING_KEY ? '{bad' : store.read(key)),
      write: (key, value) => store.write(key, value),
      remove: (key) => store.remove(key),
    };
    const res = runStartupRecoveryWith({
      store: failing,
      navigationType: 'reload',
      navigationApiAvailable: true,
      hasLiveSessionContext: true,
      root: document.documentElement,
      now: () => 9999,
    });
    expect(res.backupCommitted).toBe(false);
    expect(store.data.get(STARTUP_RECOVERY_BACKUP_KEY)).toBe(original);
    expect(store.data.get(STARTUP_RECOVERY_STAGING_KEY)).toBeUndefined();
    expect(res.recovery.mayInitializeNewSession).toBe(false);
  });

  it('authoritative evidence present without manifest never initializes a new session', () => {
    const store = makeStore({
      [STARTUP_RECOVERY_BACKUP_KEY]: JSON.stringify({ kind: 'renderer-reload', at: 1 }),
    });
    const res = runStartupRecoveryWith({
      store,
      navigationType: 'navigate',
      navigationApiAvailable: true,
      hasLiveSessionContext: false,
      root: document.documentElement,
    });
    expect(res.navigation.kind).toBe('cold-start');
    expect(res.recovery.kind).toBe('authoritative-recovery-required');
    expect(res.recovery.mayInitializeNewSession).toBe(false);
    expect(res.recovery.autoRestoreAllowed).toBe(false);
    expect(document.documentElement.dataset.recoveryDecision).toBe('authoritative-recovery-required');
  });

  it('main.tsx wires startup recovery before bootstrap prefetch and leaves no timers', () => {
    const src = readFileSync(path.resolve(__dirname, '../main.tsx'), 'utf-8');
    expect(src).toMatch(/import \{ runStartupRecovery \} from '\.\/lib\/startup-recovery';/);
    expect(src.indexOf('runStartupRecovery()')).toBeGreaterThan(-1);
    expect(src.indexOf('runStartupRecovery()')).toBeLessThan(src.indexOf('prefetchBootstrap();'));
    const impl = readFileSync(path.resolve(__dirname, '../lib/startup-recovery.ts'), 'utf-8');
    expect(impl).not.toMatch(/\bsetTimeout\b|\bsetInterval\b/);
  });
});