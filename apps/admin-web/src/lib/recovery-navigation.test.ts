import { describe, expect, it } from 'vitest';
import {
  classifyNavigation,
  createRecoveryManifest,
  evaluateRecoveryManifest,
  isImmutableManifest,
  isRendererReloadNavigation,
  MIN_RELOAD_SIGNALS,
  RECOVERY_MANIFEST_VERSION,
  writeBackupViaStaging,
  type RecoveryEvidence,
  type StagingStore,
} from './recovery-navigation';

function memoryStore(initial: Record<string, string> = {}): StagingStore & { data: Map<string, string>; writes: string[] } {
  const data = new Map(Object.entries(initial));
  const writes: string[] = [];
  return {
    data,
    writes,
    read(key) { return data.get(key) ?? null; },
    write(key, value) { writes.push(key); data.set(key, value); },
    remove(key) { data.delete(key); },
  };
}

function makeEvidence(overrides: Partial<RecoveryEvidence> = {}): RecoveryEvidence {
  return {
    authoritativeEvidencePresent: false,
    manifestReadable: true,
    entryFacts: [],
    ...overrides,
  };
}

describe('classifyNavigation', () => {
  it('requires at least two independent signals for renderer reload', () => {
    expect(MIN_RELOAD_SIGNALS).toBe(2);
    const decision = classifyNavigation({
      navigationType: 'reload',
      navigationApiAvailable: true,
      hasSessionMarker: true,
      hasLiveSessionContext: true,
    });
    expect(decision.kind).toBe('renderer-reload');
    expect(decision.positiveSignals).toBe(3);
    expect(isRendererReloadNavigation({ navigationType: 'reload', hasSessionMarker: true })).toBe(true);
  });

  it('uses independent session facts when navigation timing API is unavailable', () => {
    expect(isRendererReloadNavigation({
      navigationApiAvailable: false,
      hasSessionMarker: true,
      hasLiveSessionContext: true,
    })).toBe(true);
  });

  it('never recovers on a single unreliable signal', () => {
    expect(classifyNavigation({ navigationType: 'reload', navigationApiAvailable: true }).kind).toBe('uncertain');
    expect(isRendererReloadNavigation({ hasSessionMarker: true })).toBe(false);
    expect(classifyNavigation({ navigationApiAvailable: false, hasSessionMarker: true }).kind).toBe('uncertain');
  });

  it('treats explicit cold start and navigate/back_forward as cold start', () => {
    expect(classifyNavigation({
      navigationType: 'reload',
      hasSessionMarker: true,
      hasLiveSessionContext: true,
      explicitColdStart: true,
    }).kind).toBe('cold-start');
    expect(classifyNavigation({ navigationType: 'navigate', hasSessionMarker: true }).kind).toBe('cold-start');
    expect(classifyNavigation({ navigationType: 'back_forward', hasSessionMarker: true }).kind).toBe('cold-start');
    expect(classifyNavigation({}).kind).toBe('cold-start');
  });
});

describe('writeBackupViaStaging', () => {
  const isValid = (raw: string) => {
    try { return typeof JSON.parse(raw) === 'object' && JSON.parse(raw) !== null; } catch { return false; }
  };

  it('validates candidate, writes staging, re-reads, then replaces backup once', () => {
    const store = memoryStore({ main: '{"v":1}' });
    const candidate = '{"v":2}';
    const result = writeBackupViaStaging({ store, backupKey: 'main', stagingKey: 'staging', candidate, validate: isValid });
    expect(result).toEqual({ ok: true, committed: true });
    expect(store.data.get('main')).toBe(candidate);
    expect(store.data.has('staging')).toBe(false);
    expect(store.writes).toEqual(['staging', 'main']);
  });

  it('keeps original backup untouched when candidate is invalid', () => {
    const store = memoryStore({ main: '{"v":1}' });
    const result = writeBackupViaStaging({ store, backupKey: 'main', stagingKey: 'staging', candidate: '{broken', validate: isValid });
    expect(result).toEqual({ ok: false, committed: false, reason: 'invalid-candidate' });
    expect(store.data.get('main')).toBe('{"v":1}');
    expect(store.writes).toEqual([]);
  });

  it('keeps original backup and cleans staging when staged readback is corrupted', () => {
    const store = memoryStore({ main: '{"v":1}' });
    store.write = ((key: string, value: string) => {
      store.writes.push(key);
      store.data.set(key, key === 'staging' ? '{half-written' : value);
    }) as StagingStore['write'];
    const result = writeBackupViaStaging({ store, backupKey: 'main', stagingKey: 'staging', candidate: '{"v":2}', validate: isValid });
    expect(result.reason).toBe('staging-readback-failed');
    expect(result.committed).toBe(false);
    expect(store.data.get('main')).toBe('{"v":1}');
    expect(store.data.has('staging')).toBe(false);
  });

  it('keeps original backup when commit write throws and cleans staging', () => {
    const store = memoryStore({ main: '{"v":1}' });
    store.write = ((key: string, value: string) => {
      if (key === 'main') throw new Error('quota');
      store.writes.push(key);
      store.data.set(key, value);
    }) as StagingStore['write'];
    const result = writeBackupViaStaging({ store, backupKey: 'main', stagingKey: 'staging', candidate: '{"v":2}', validate: isValid });
    expect(result).toEqual({ ok: false, committed: false, reason: 'commit-failed' });
    expect(store.data.get('main')).toBe('{"v":1}');
    expect(store.data.has('staging')).toBe(false);
  });

  it('rejects aliased backup/staging keys', () => {
    const store = memoryStore({ main: '{"v":1}' });
    const result = writeBackupViaStaging({ store, backupKey: 'main', stagingKey: 'main', candidate: '{"v":2}', validate: isValid });
    expect(result).toEqual({ ok: false, committed: false, reason: 'commit-failed' });
    expect(store.data.get('main')).toBe('{"v":1}');
  });
});

describe('createRecoveryManifest', () => {
  it('returns a frozen, deduplicated, sorted manifest', () => {
    const manifest = createRecoveryManifest({ runId: ' run-1 ', paths: ['/b/journal', '/a/main', '/a/main'] });
    expect(manifest.version).toBe(RECOVERY_MANIFEST_VERSION);
    expect(manifest.runId).toBe('run-1');
    expect(manifest.entries).toEqual(['/a/main', '/b/journal']);
    expect(Object.isFrozen(manifest)).toBe(true);
    expect(Object.isFrozen(manifest.entries)).toBe(true);
    expect(isImmutableManifest(manifest)).toBe(true);
  });

  it('rejects empty runId, empty paths and non-absolute paths', () => {
    expect(() => createRecoveryManifest({ runId: '  ', paths: ['/a'] })).toThrow();
    expect(() => createRecoveryManifest({ runId: 'r', paths: [] })).toThrow();
    expect(() => createRecoveryManifest({ runId: 'r', paths: ['relative/path'] })).toThrow();
  });

  it('rejects mutable or partially frozen manifests', () => {
    expect(isImmutableManifest({ version: 1, runId: 'r', entries: ['/a'] })).toBe(false);
    const frozenShallow = Object.freeze({ version: 1, runId: 'r', entries: ['/a'] });
    expect(isImmutableManifest(frozenShallow)).toBe(false);
  });
});

describe('evaluateRecoveryManifest (fail-closed)', () => {
  const manifest = createRecoveryManifest({ runId: 'run-1', paths: ['/db/main', '/db/journal'] });
  const okFacts = [
    { path: '/db/main', status: 'ok' as const },
    { path: '/db/journal', status: 'ok' as const },
  ];

  it('allows auto restore only when every manifest entry is present and ok', () => {
    const decision = evaluateRecoveryManifest(manifest, makeEvidence({ entryFacts: okFacts }));
    expect(decision.kind).toBe('restore');
    expect(decision.autoRestoreAllowed).toBe(true);
    expect(decision.mayInitializeNewSession).toBe(false);
  });

  it('requires triage when any entry is missing or corrupt (never fresh init)', () => {
    for (const status of ['missing', 'corrupt'] as const) {
      const decision = evaluateRecoveryManifest(manifest, makeEvidence({
        entryFacts: [okFacts[0], { path: '/db/journal', status }],
      }));
      expect(decision.kind).toBe('needs-triage');
      expect(decision.autoRestoreAllowed).toBe(false);
      expect(decision.mayInitializeNewSession).toBe(false);
      expect(decision.reasons).toContain(status + ':/db/journal');
    }
  });

  it('requires triage for uncovered, unlisted or duplicate entry facts', () => {
    const uncovered = evaluateRecoveryManifest(manifest, makeEvidence({ entryFacts: [okFacts[0]] }));
    expect(uncovered.kind).toBe('needs-triage');
    expect(uncovered.reasons).toContain('uncovered:/db/journal');
    const unlisted = evaluateRecoveryManifest(manifest, makeEvidence({ entryFacts: [...okFacts, { path: '/other', status: 'ok' }] }));
    expect(unlisted.kind).toBe('needs-triage');
    const duplicate = evaluateRecoveryManifest(manifest, makeEvidence({ entryFacts: [...okFacts, okFacts[0]] }));
    expect(duplicate.kind).toBe('needs-triage');
  });

  it('requires triage when manifest is unreadable or mutable', () => {
    const unreadable = evaluateRecoveryManifest(manifest, makeEvidence({ manifestReadable: false, entryFacts: okFacts }));
    expect(unreadable.kind).toBe('needs-triage');
    expect(unreadable.mayInitializeNewSession).toBe(false);
    const mutable = evaluateRecoveryManifest(
      { version: 1, runId: 'run-1', entries: ['/db/main', '/db/journal'] } as unknown as typeof manifest,
      makeEvidence({ entryFacts: okFacts }),
    );
    expect(mutable.kind).toBe('needs-triage');
    expect(mutable.mayInitializeNewSession).toBe(false);
  });

  it('requires triage when scene is damaged without a manifest', () => {
    const decision = evaluateRecoveryManifest(null, makeEvidence({
      entryFacts: [{ path: '/db/main', status: 'corrupt' }],
    }));
    expect(decision.kind).toBe('needs-triage');
    expect(decision.mayInitializeNewSession).toBe(false);
  });

  it('never treats authoritative evidence as fresh initialization', () => {
    const withMissing = evaluateRecoveryManifest(manifest, makeEvidence({
      authoritativeEvidencePresent: true,
      entryFacts: [okFacts[0], { path: '/db/journal', status: 'missing' }],
    }));
    expect(withMissing.kind).toBe('authoritative-recovery-required');
    expect(withMissing.mayInitializeNewSession).toBe(false);
    const withoutManifest = evaluateRecoveryManifest(null, makeEvidence({
      authoritativeEvidencePresent: true,
    }));
    expect(withoutManifest.kind).toBe('authoritative-recovery-required');
    expect(withoutManifest.mayInitializeNewSession).toBe(false);
    const unreadable = evaluateRecoveryManifest(manifest, makeEvidence({
      authoritativeEvidencePresent: true,
      manifestReadable: false,
    }));
    expect(unreadable.kind).toBe('authoritative-recovery-required');
    expect(unreadable.mayInitializeNewSession).toBe(false);
  });

  it('permits fresh initialization only with no manifest, no evidence, no damage', () => {
    const decision = evaluateRecoveryManifest(null, makeEvidence());
    expect(decision.kind).toBe('fresh-initialization');
    expect(decision.mayInitializeNewSession).toBe(true);
    expect(decision.autoRestoreAllowed).toBe(false);
  });
});

