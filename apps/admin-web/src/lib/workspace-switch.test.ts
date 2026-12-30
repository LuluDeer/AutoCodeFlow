import { describe, expect, it } from 'vitest';
import {
  computeWorkspaceContextKey,
  createWorkspaceKeyedCache,
  createWorkspaceSwitchController,
  isSafeWorkspaceCacheKey,
  isValidWorkspaceContextKey,
  normalizeWorkspacePath,
  sha256Hex,
  versionedWorkspaceStorageKey,
  WORKSPACE_CONTEXT_KEY_VERSION,
  type WorkspaceSwitchToken,
} from './workspace-switch';

const KEY_APP = computeWorkspaceContextKey('/repo/app') as string;
const KEY_OTHER = computeWorkspaceContextKey('/repo/other') as string;
const KEY_REPO = computeWorkspaceContextKey('/repo') as string;

describe('sha256Hex', () => {
  it('matches standard SHA-256 vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('caf\u00e9')).toBe('850f7dc43910ff890f8879c0ed26fe697c93a067ad93a7d50f466a7028a9bf4e');
    expect(sha256Hex('\ud83d\ude00')).toBe('f0443a342c5ef54783a111b51ba56c938e474c32324d90c3a60c9c8e3a37e2d9');
  });

  it('matches the local: prefixed workspace vectors', () => {
    expect(sha256Hex('local:/repo/app')).toBe('0b3f13ce1c288d1295db7d856a3d917ff07b3d6c13ba8d69c37cfd335eb2425e');
    expect(sha256Hex('local:c:/repo')).toBe('989678b047db6f2c7231aa1b4111beb95478d5abc3364213de38fcb7e538ddb5');
  });
});

describe('normalizeWorkspacePath', () => {
  it('normalizes equivalent absolute path spellings to the same string', () => {
    expect(normalizeWorkspacePath('/repo/app/')).toBe('/repo/app');
    expect(normalizeWorkspacePath('/repo//app')).toBe('/repo/app');
    expect(normalizeWorkspacePath('/repo/./app')).toBe('/repo/app');
    expect(normalizeWorkspacePath('/repo/x/../app')).toBe('/repo/app');
    expect(normalizeWorkspacePath('\\repo\\app')).toBe('/repo/app');
    expect(normalizeWorkspacePath('  /repo/app  ')).toBe('/repo/app');
  });

  it('normalizes drive-letter paths and lowercases only the drive letter', () => {
    expect(normalizeWorkspacePath('C:\\repo\\app')).toBe('c:/repo/app');
    expect(normalizeWorkspacePath('c:/repo/app/')).toBe('c:/repo/app');
    expect(normalizeWorkspacePath('D:\\')).toBe('d:/');
    expect(normalizeWorkspacePath('C:\\Repo\\App')).toBe('c:/Repo/App');
  });

  it('clamps parent traversal at root and strips trailing slashes', () => {
    expect(normalizeWorkspacePath('/../../repo')).toBe('/repo');
    expect(normalizeWorkspacePath('/')).toBe('/');
    expect(normalizeWorkspacePath('///')).toBe('/');
    expect(normalizeWorkspacePath('/repo/')).toBe('/repo');
  });

  it('keeps segment case so POSIX-distinct paths do not collide', () => {
    expect(normalizeWorkspacePath('/Repo/app')).toBe('/Repo/app');
    expect(normalizeWorkspacePath('/Repo/app')).not.toBe(normalizeWorkspacePath('/repo/app'));
  });

  it('fails closed for relative paths, empty values, control chars and non-strings', () => {
    expect(normalizeWorkspacePath('repo/app')).toBeNull();
    expect(normalizeWorkspacePath('./repo')).toBeNull();
    expect(normalizeWorkspacePath('')).toBeNull();
    expect(normalizeWorkspacePath('   ')).toBeNull();
    expect(normalizeWorkspacePath('/repo\u0000/app')).toBeNull();
    expect(normalizeWorkspacePath('/repo\napp')).toBeNull();
    expect(normalizeWorkspacePath(null)).toBeNull();
    expect(normalizeWorkspacePath(undefined)).toBeNull();
    expect(normalizeWorkspacePath(42)).toBeNull();
    expect(normalizeWorkspacePath('/' + 'a'.repeat(4096))).toBeNull();
    expect(normalizeWorkspacePath('/' + 'a'.repeat(4095))).not.toBeNull();
  });
});

describe('computeWorkspaceContextKey', () => {
  it('derives ws-<sha256> from the normalized local: prefixed path', () => {
    expect(computeWorkspaceContextKey('/repo/app')).toBe(
      'ws-0b3f13ce1c288d1295db7d856a3d917ff07b3d6c13ba8d69c37cfd335eb2425e',
    );
    expect(computeWorkspaceContextKey('/repo/app/')).toBe(KEY_APP);
    expect(computeWorkspaceContextKey('C:\\repo')).toBe(
      'ws-989678b047db6f2c7231aa1b4111beb95478d5abc3364213de38fcb7e538ddb5',
    );
  });

  it('gives equivalent paths the same key and distinct paths different keys', () => {
    expect(computeWorkspaceContextKey('/repo/app/')).toBe(KEY_APP);
    expect(computeWorkspaceContextKey('/repo//app')).toBe(KEY_APP);
    expect(computeWorkspaceContextKey('/repo/x/../app')).toBe(KEY_APP);
    expect(KEY_OTHER).not.toBe(KEY_APP);
    expect(computeWorkspaceContextKey('/Repo/app')).not.toBe(KEY_APP);
    expect(KEY_REPO).not.toBe(KEY_APP);
  });

  it('returns null for invalid paths and validates produced keys', () => {
    expect(computeWorkspaceContextKey('relative/path')).toBeNull();
    expect(computeWorkspaceContextKey('')).toBeNull();
    expect(isValidWorkspaceContextKey(KEY_APP)).toBe(true);
    expect(isValidWorkspaceContextKey('ws-abc')).toBe(false);
    expect(isValidWorkspaceContextKey('__proto__')).toBe(false);
    expect(isValidWorkspaceContextKey('ws-' + 'A'.repeat(64))).toBe(false);
    expect(isValidWorkspaceContextKey(undefined)).toBe(false);
  });
});

describe('versionedWorkspaceStorageKey', () => {
  it('builds a versioned storage key from valid parts', () => {
    expect(versionedWorkspaceStorageKey(KEY_APP, 'workbench-tabs')).toBe(
      `acf.workbench-tabs.${KEY_APP}.v${WORKSPACE_CONTEXT_KEY_VERSION}`,
    );
    expect(versionedWorkspaceStorageKey(KEY_APP, 'workbench-tabs', 3)).toBe(
      `acf.workbench-tabs.${KEY_APP}.v3`,
    );
    expect(versionedWorkspaceStorageKey(KEY_APP, 'workbench-tabs', 3)).not.toBe(
      versionedWorkspaceStorageKey(KEY_APP, 'workbench-tabs', 1),
    );
  });

  it('rejects invalid context keys, logical keys and versions', () => {
    expect(versionedWorkspaceStorageKey('ws-abc', 'workbench-tabs')).toBeNull();
    expect(versionedWorkspaceStorageKey('__proto__', 'workbench-tabs')).toBeNull();
    expect(versionedWorkspaceStorageKey(KEY_APP, 'WorkbenchTabs')).toBeNull();
    expect(versionedWorkspaceStorageKey(KEY_APP, '../x')).toBeNull();
    expect(versionedWorkspaceStorageKey(KEY_APP, '')).toBeNull();
    expect(versionedWorkspaceStorageKey(KEY_APP, 'workbench-tabs', 0)).toBeNull();
    expect(versionedWorkspaceStorageKey(KEY_APP, 'workbench-tabs', 1000)).toBeNull();
    expect(versionedWorkspaceStorageKey(KEY_APP, 'workbench-tabs', 1.5)).toBeNull();
    expect(versionedWorkspaceStorageKey(KEY_APP, 'workbench-tabs', Number.NaN)).toBeNull();
    expect(versionedWorkspaceStorageKey(KEY_APP, 'workbench-tabs', '1')).toBeNull();
  });
});

describe('createWorkspaceSwitchController', () => {
  it('makes the newest switch current and marks earlier token stale', () => {
    const controller = createWorkspaceSwitchController();
    const first = controller.beginSwitch({ contextKey: KEY_APP, trigger: 'user', at: 1000 });
    expect(first).not.toBeNull();
    expect(first?.isCurrent()).toBe(true);
    expect(first?.earlier).toBe(false);
    const second = controller.beginSwitch({ contextKey: KEY_OTHER, trigger: 'user', at: 2000 });
    expect(second?.requestId).toBe((first?.requestId ?? 0) + 1);
    expect(second?.earlier).toBe(true);
    expect(first?.isCurrent()).toBe(false);
    expect(second?.isCurrent()).toBe(true);
    expect(controller.current()).toEqual({ requestId: second?.requestId, contextKey: KEY_OTHER, trigger: 'user', startedAt: 2000 });
    expect(controller.isCurrent(first as WorkspaceSwitchToken)).toBe(false);
  });

  it('discards stale or mismatched responses and rejects forged tokens', () => {
    const controller = createWorkspaceSwitchController();
    const first = controller.beginSwitch({ contextKey: KEY_APP, trigger: 'user' }) as WorkspaceSwitchToken;
    const second = controller.beginSwitch({ contextKey: KEY_OTHER, trigger: 'user' }) as WorkspaceSwitchToken;
    expect(controller.acceptResponse(first, KEY_APP)).toBe(false);
    expect(controller.acceptResponse(second, KEY_APP)).toBe(false);
    expect(controller.acceptResponse(second, KEY_OTHER)).toBe(true);
    const forged: WorkspaceSwitchToken = {
      requestId: second.requestId,
      contextKey: second.contextKey,
      trigger: second.trigger,
      startedAt: second.startedAt,
      earlier: false,
      isCurrent: () => true,
      finish: () => undefined,
    };
    expect(controller.isCurrent(forged)).toBe(false);
    expect(controller.acceptResponse(forged, KEY_OTHER)).toBe(false);
  });

  it('settles only its own switch and reports pending state', () => {
    const controller = createWorkspaceSwitchController();
    const first = controller.beginSwitch({ contextKey: KEY_APP, trigger: 'user' }) as WorkspaceSwitchToken;
    expect(controller.isPending()).toBe(true);
    first.finish();
    expect(controller.isPending()).toBe(false);
    expect(first.isCurrent()).toBe(true);
    first.finish();
    expect(controller.isPending()).toBe(false);
    const second = controller.beginSwitch({ contextKey: KEY_OTHER, trigger: 'user' }) as WorkspaceSwitchToken;
    expect(second.earlier).toBe(false);
    expect(controller.isPending()).toBe(true);
    first.finish();
    expect(controller.isPending()).toBe(true);
    expect(second.isCurrent()).toBe(true);
  });

  it('never lets auto-restore preempt a pending user switch or record user activity', () => {
    const controller = createWorkspaceSwitchController();
    const user = controller.beginSwitch({ contextKey: KEY_APP, trigger: 'user', at: 3000 }) as WorkspaceSwitchToken;
    expect(controller.beginSwitch({ contextKey: KEY_OTHER, trigger: 'auto-restore', at: 3100 })).toBeNull();
    expect(controller.current()?.requestId).toBe(user.requestId);
    expect(controller.lastUserSwitch()?.contextKey).toBe(KEY_APP);
    user.finish();
    const auto = controller.beginSwitch({ contextKey: KEY_OTHER, trigger: 'auto-restore', at: 3200 });
    expect(auto?.trigger).toBe('auto-restore');
    expect(auto?.earlier).toBe(false);
    expect(controller.lastUserSwitch()?.requestId).toBe(user.requestId);
    expect(controller.current()?.trigger).toBe('auto-restore');
  });

  it('lets a user switch supersede a pending auto-restore and records it', () => {
    const controller = createWorkspaceSwitchController();
    const auto = controller.beginSwitch({ contextKey: KEY_OTHER, trigger: 'auto-restore', at: 100 }) as WorkspaceSwitchToken;
    expect(controller.lastUserSwitch()).toBeNull();
    const user = controller.beginSwitch({ contextKey: KEY_APP, trigger: 'user', at: 5000 }) as WorkspaceSwitchToken;
    expect(user.earlier).toBe(true);
    expect(auto.isCurrent()).toBe(false);
    expect(controller.acceptResponse(auto, KEY_OTHER)).toBe(false);
    expect(controller.lastUserSwitch()).toEqual({ requestId: user.requestId, contextKey: KEY_APP, trigger: 'user', startedAt: 5000 });
  });

  it('cancels the current switch and invalidates its token', () => {
    const controller = createWorkspaceSwitchController();
    const first = controller.beginSwitch({ contextKey: KEY_APP, trigger: 'user' }) as WorkspaceSwitchToken;
    expect(controller.cancelCurrent()).toBe(true);
    expect(first.isCurrent()).toBe(false);
    expect(controller.current()).toBeNull();
    expect(controller.isPending()).toBe(false);
    expect(controller.acceptResponse(first, KEY_APP)).toBe(false);
    expect(controller.cancelCurrent()).toBe(false);
    const next = controller.beginSwitch({ contextKey: KEY_OTHER, trigger: 'user' }) as WorkspaceSwitchToken;
    expect(next.earlier).toBe(false);
    expect(controller.current()?.requestId).toBe(next.requestId);
  });

  it('rejects invalid inputs without disturbing the current switch', () => {
    const controller = createWorkspaceSwitchController();
    const current = controller.beginSwitch({ contextKey: KEY_APP, trigger: 'user' }) as WorkspaceSwitchToken;
    expect(controller.beginSwitch({ contextKey: '__proto__', trigger: 'user' })).toBeNull();
    expect(controller.beginSwitch({ contextKey: 'ws-abc', trigger: 'user' })).toBeNull();
    expect(controller.beginSwitch({ contextKey: KEY_OTHER, trigger: 'bogus' as never })).toBeNull();
    expect(controller.beginSwitch(null as never)).toBeNull();
    expect(controller.current()?.requestId).toBe(current.requestId);
    expect(current.isCurrent()).toBe(true);
    const fallback = controller.beginSwitch({ contextKey: KEY_OTHER, trigger: 'user', at: Number.NaN }) as WorkspaceSwitchToken;
    expect(Number.isFinite(fallback.startedAt)).toBe(true);
  });
});

describe('createWorkspaceKeyedCache', () => {
  it('returns new caches on set and remove without mutating originals', () => {
    const empty = createWorkspaceKeyedCache<number>();
    const one = empty.set(KEY_APP, 1);
    expect(empty.size).toBe(0);
    expect(one.size).toBe(1);
    expect(one.get(KEY_APP)).toBe(1);
    const two = one.set(KEY_OTHER, 2);
    expect(one.size).toBe(1);
    expect(two.size).toBe(2);
    const removed = two.remove(KEY_APP);
    expect(two.size).toBe(2);
    expect(removed.size).toBe(1);
    expect(removed.has(KEY_APP)).toBe(false);
    expect(removed.get(KEY_OTHER)).toBe(2);
    expect(removed.remove(KEY_APP)).toBe(removed);
    expect(empty.keys()).toEqual([]);
    expect(two.keys()).toEqual([KEY_APP, KEY_OTHER]);
  });

  it('freezes snapshots with own properties and a null prototype', () => {
    const cache = createWorkspaceKeyedCache<number>().set(KEY_APP, 1).set(KEY_OTHER, 2);
    const snapshot = cache.snapshot();
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.getPrototypeOf(snapshot)).toBeNull();
    expect(Object.prototype.hasOwnProperty.call(snapshot, KEY_APP)).toBe(true);
    expect(snapshot[KEY_APP]).toBe(1);
    expect(cache.snapshot()).toBe(snapshot);
    expect(Object.isFrozen(cache.keys())).toBe(true);
    expect(() => {
      (snapshot as Record<string, number>)[KEY_APP] = 9;
    }).toThrow();
  });

  it('rejects prototype-polluting reserved keys and control chars', () => {
    const cache = createWorkspaceKeyedCache<number>();
    for (const bad of ['__proto__', 'constructor', 'prototype', '', 'a\u0000b', 'x'.repeat(201)]) {
      expect(() => cache.set(bad, 1)).toThrow('WORKSPACE_CACHE_INVALID_KEY');
    }
    expect(isSafeWorkspaceCacheKey('__proto__')).toBe(false);
    expect(isSafeWorkspaceCacheKey('toString')).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getOwnPropertyNames(Object.prototype)).not.toContain('polluted');
    expect(cache.set(KEY_APP, 5).get(KEY_APP)).toBe(5);
  });

  it('treats Object.prototype names as ordinary own entries', () => {
    const cache = createWorkspaceKeyedCache<number>().set('toString', 7).set('hasOwnProperty', 8);
    const snapshot = cache.snapshot();
    expect(Object.prototype.hasOwnProperty.call(snapshot, 'toString')).toBe(true);
    expect(snapshot.toString).toBe(7);
    expect(Reflect.get(snapshot, 'hasOwnProperty')).toBe(8);
    expect(cache.has('toString')).toBe(true);
    expect(cache.keys()).toEqual(['toString', 'hasOwnProperty']);
  });

  it('accepts initial entries and rejects invalid initial keys or pairs', () => {
    const fromPairs = createWorkspaceKeyedCache<number>([
      [KEY_APP, 1],
      [KEY_OTHER, 2],
    ]);
    expect(fromPairs.size).toBe(2);
    expect(fromPairs.get(KEY_OTHER)).toBe(2);
    const fromObject = createWorkspaceKeyedCache<number>({ [KEY_APP]: 3 });
    expect(fromObject.get(KEY_APP)).toBe(3);
    expect(() => createWorkspaceKeyedCache<number>([['__proto__', 1]])).toThrow('WORKSPACE_CACHE_INVALID_KEY');
    expect(() => createWorkspaceKeyedCache<number>([['only-key'] as never])).toThrow('WORKSPACE_CACHE_INVALID_ENTRY');
  });

  it('isolates reads for unsafe keys without throwing', () => {
    const cache = createWorkspaceKeyedCache<number>().set(KEY_APP, 1);
    expect(cache.get('__proto__')).toBeUndefined();
    expect(cache.has('__proto__')).toBe(false);
    expect(cache.remove('__proto__')).toBe(cache);
    expect(cache.get('constructor')).toBeUndefined();
  });
});
