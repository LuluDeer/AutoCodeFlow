import { describe, expect, it } from 'vitest';
import {
  assertWorkspaceOwnership,
  createWorkspaceScope,
  deriveTurnWorkspaceScope,
  isKnownWorkspaceScope,
  normalizeWorkspaceChannel,
  parseWorkspaceScopeMetadata,
  resolveTurnWorkspaceScope,
  serializeWorkspaceScope,
  verifyWorkspaceOwnership,
  workspaceScopeStorageKey,
  MAX_SCOPE_TURN,
  WORKSPACE_SCOPE_ID_PATTERN,
  WORKSPACE_SCOPE_VERSION,
  type CreateWorkspaceScopeInput,
  type WorkspaceOwnershipClaim,
  type WorkspaceScope,
} from './workspace-scope';
import {
  computeWorkspaceContextKey,
  versionedWorkspaceStorageKey,
} from './workspace-switch';

const AT = 1_700_000_000_000;

function makeScope(overrides: Partial<CreateWorkspaceScopeInput> = {}): WorkspaceScope {
  const scope = createWorkspaceScope({
    path: '/repo/app',
    channel: 'web',
    accessMode: 'read-write',
    sandboxStatus: 'ready',
    capabilities: ['read', 'write'],
    sessionIds: ['sess-1', 'sess-2'],
    at: AT,
    ...overrides,
  });
  if (scope === null) throw new Error('expected scope');
  return scope;
}

function claimFor(scope: WorkspaceScope, overrides: Partial<WorkspaceOwnershipClaim> = {}): WorkspaceOwnershipClaim {
  return {
    scopeId: scope.scopeId,
    contextKey: scope.contextKey,
    channel: scope.channel,
    turn: scope.turn,
    ...overrides,
  };
}

describe('normalizeWorkspaceChannel', () => {
  it('normalizes channel names and rejects unsafe values', () => {
    expect(normalizeWorkspaceChannel('  Web  ')).toBe('web');
    expect(normalizeWorkspaceChannel('desktop-app')).toBe('desktop-app');
    expect(normalizeWorkspaceChannel('')).toBeNull();
    expect(normalizeWorkspaceChannel('bad channel')).toBeNull();
    expect(normalizeWorkspaceChannel('a'.repeat(40))).toBeNull();
    expect(normalizeWorkspaceChannel('web\u0000')).toBeNull();
    expect(normalizeWorkspaceChannel(42)).toBeNull();
    expect(normalizeWorkspaceChannel(null)).toBeNull();
  });
});

describe('createWorkspaceScope', () => {
  it('binds a frozen scope to the workspace-switch context key', () => {
    const scope = makeScope();
    expect(scope.contextKey).toBe(computeWorkspaceContextKey('/repo/app'));
    expect(scope.contextKey).toMatch(/^ws-[0-9a-f]{64}$/);
    expect(scope.scopeId).toMatch(WORKSPACE_SCOPE_ID_PATTERN);
    expect(scope.version).toBe(WORKSPACE_SCOPE_VERSION);
    expect(scope.projectPath).toBe('/repo/app');
    expect(scope.channel).toBe('web');
    expect(isKnownWorkspaceScope(scope)).toBe(true);
    expect(Object.isFrozen(scope)).toBe(true);
  });

  it('applies fail-closed defaults for omitted optional fields', () => {
    const scope = createWorkspaceScope({ path: '/repo/app', channel: 'web' });
    expect(scope).not.toBeNull();
    expect(scope?.accessMode).toBe('read-only');
    expect(scope?.restrictToWorkspace).toBe(true);
    expect(scope?.sandboxStatus).toBe('unknown');
    expect(scope?.pinned).toBe(false);
    expect(scope?.turn).toBe(1);
    expect(scope?.generation).toBe(1);
    expect(scope?.capabilities).toEqual([]);
    expect(scope?.sessionIds).toEqual([]);
  });

  it('gives equivalent path spellings the same context key and scope id', () => {
    const a = makeScope({ path: '/repo/app' });
    const b = makeScope({ path: '/repo/app/' });
    const c = makeScope({ path: '\\repo\\app' });
    const d = makeScope({ path: '/repo/x/../app' });
    expect(b.contextKey).toBe(a.contextKey);
    expect(c.contextKey).toBe(a.contextKey);
    expect(d.contextKey).toBe(a.contextKey);
    expect(b.scopeId).toBe(a.scopeId);
    expect(c.scopeId).toBe(a.scopeId);
    expect(d.scopeId).toBe(a.scopeId);
  });

  it('isolates channels and turns with distinct scope ids', () => {
    const web = makeScope({ channel: ' Web ' });
    const desktop = makeScope({ channel: 'desktop' });
    const secondTurn = makeScope({ turn: 2 });
    expect(web.channel).toBe('web');
    expect(desktop.contextKey).toBe(web.contextKey);
    expect(desktop.scopeId).not.toBe(web.scopeId);
    expect(secondTurn.scopeId).not.toBe(web.scopeId);
  });

  it('accepts a context key without a path and rejects mismatched path/key pairs', () => {
    const contextKey = computeWorkspaceContextKey('/repo/app') as string;
    const fromKey = createWorkspaceScope({ contextKey, channel: 'web' });
    expect(fromKey?.projectPath).toBeNull();
    expect(fromKey?.contextKey).toBe(contextKey);
    expect(createWorkspaceScope({ path: '/repo/app', contextKey, channel: 'web' })).not.toBeNull();
    expect(createWorkspaceScope({ path: '/repo/other', contextKey, channel: 'web' })).toBeNull();
  });

  it('rejects invalid inputs fail-closed', () => {
    const contextKey = computeWorkspaceContextKey('/repo/app') as string;
    expect(createWorkspaceScope(null as unknown as CreateWorkspaceScopeInput)).toBeNull();
    expect(createWorkspaceScope({ channel: 'web' })).toBeNull();
    expect(createWorkspaceScope({ path: 'relative/path', channel: 'web' })).toBeNull();
    expect(createWorkspaceScope({ path: '/repo/\u0000bad', channel: 'web' })).toBeNull();
    expect(createWorkspaceScope({ contextKey: 'not-a-key', channel: 'web' })).toBeNull();
    expect(createWorkspaceScope({ contextKey, channel: 'bad channel' })).toBeNull();
    expect(createWorkspaceScope({ contextKey, channel: 'web', accessMode: 'admin' as never })).toBeNull();
    expect(createWorkspaceScope({ contextKey, channel: 'web', sandboxStatus: 'open' as never })).toBeNull();
    expect(createWorkspaceScope({ contextKey, channel: 'web', turn: 0 })).toBeNull();
    expect(createWorkspaceScope({ contextKey, channel: 'web', turn: 1.5 })).toBeNull();
    expect(createWorkspaceScope({ contextKey, channel: 'web', turn: MAX_SCOPE_TURN + 1 })).toBeNull();
    expect(createWorkspaceScope({ contextKey, channel: 'web', capabilities: 'read' as never })).toBeNull();
    expect(createWorkspaceScope({ contextKey, channel: 'web', capabilities: ['bad capability'] })).toBeNull();
    expect(createWorkspaceScope({ contextKey, channel: 'web', sessionIds: ['bad session'] })).toBeNull();
    expect(createWorkspaceScope({ contextKey, channel: 'web', restrictToWorkspace: 'yes' as never })).toBeNull();
  });

  it('caps list sizes and dedupes entries without partial acceptance', () => {
    const contextKey = computeWorkspaceContextKey('/repo/app') as string;
    const deduped = makeScope({ capabilities: ['read', 'read', 'write'] });
    expect(deduped.capabilities).toEqual(['read', 'write']);
    const tooManyCaps = Array.from({ length: 33 }, (_, i) => `cap-${i}`);
    expect(createWorkspaceScope({ contextKey, channel: 'web', capabilities: tooManyCaps })).toBeNull();
    const tooManySessions = Array.from({ length: 65 }, (_, i) => `sess-${i}`);
    expect(createWorkspaceScope({ contextKey, channel: 'web', sessionIds: tooManySessions })).toBeNull();
  });

  it('deep-freezes the scope and its nested arrays', () => {
    const scope = makeScope();
    expect(Object.isFrozen(scope.capabilities)).toBe(true);
    expect(Object.isFrozen(scope.sessionIds)).toBe(true);
    expect(() => {
      (scope as unknown as { turn: number }).turn = 9;
    }).toThrow(TypeError);
    expect(() => {
      (scope.capabilities as string[]).push('extra');
    }).toThrow(TypeError);
    expect(scope.turn).toBe(1);
    expect(scope.capabilities).toEqual(['read', 'write']);
  });
});

describe('deriveTurnWorkspaceScope', () => {
  it('derives a new turn scope without mutating the previous one', () => {
    const previous = makeScope();
    const next = deriveTurnWorkspaceScope(previous, { at: AT + 1000 });
    expect(next).not.toBeNull();
    expect(next).not.toBe(previous);
    expect(next?.turn).toBe(2);
    expect(next?.generation).toBe(2);
    expect(next?.scopeId).not.toBe(previous.scopeId);
    expect(next?.contextKey).toBe(previous.contextKey);
    expect(next?.channel).toBe(previous.channel);
    expect(next?.projectPath).toBe(previous.projectPath);
    expect(next?.createdAt).toBe(AT + 1000);
    expect(previous.turn).toBe(1);
    expect(previous.generation).toBe(1);
    expect(Object.isFrozen(next)).toBe(true);
    expect(isKnownWorkspaceScope(next)).toBe(true);
    expect(isKnownWorkspaceScope(previous)).toBe(true);
  });

  it('applies explicit overrides and enforces monotonic turns', () => {
    const previous = makeScope();
    const overridden = deriveTurnWorkspaceScope(previous, {
      accessMode: 'read-only',
      sandboxStatus: 'degraded',
      pinned: true,
      sessionIds: [],
      turn: 5,
    });
    expect(overridden?.accessMode).toBe('read-only');
    expect(overridden?.sandboxStatus).toBe('degraded');
    expect(overridden?.pinned).toBe(true);
    expect(overridden?.sessionIds).toEqual([]);
    expect(overridden?.turn).toBe(5);
    expect(overridden?.generation).toBe(2);
    expect(deriveTurnWorkspaceScope(previous, { turn: 1 })).toBeNull();
    expect(deriveTurnWorkspaceScope(previous, { turn: 0 })).toBeNull();
    expect(deriveTurnWorkspaceScope(previous, { turn: MAX_SCOPE_TURN + 1 })).toBeNull();
    const lastTurn = makeScope({ turn: MAX_SCOPE_TURN });
    expect(deriveTurnWorkspaceScope(lastTurn)).toBeNull();
  });

  it('refuses channel switches, forged scopes and invalid overrides', () => {
    const previous = makeScope();
    expect(deriveTurnWorkspaceScope(previous, { channel: 'desktop' })).toBeNull();
    expect(deriveTurnWorkspaceScope(previous, { channel: 'WEB' })).not.toBeNull();
    const forged = { ...previous };
    expect(isKnownWorkspaceScope(forged)).toBe(false);
    expect(deriveTurnWorkspaceScope(forged)).toBeNull();
    expect(deriveTurnWorkspaceScope(null)).toBeNull();
    expect(deriveTurnWorkspaceScope(previous, { accessMode: 'admin' as never })).toBeNull();
    expect(deriveTurnWorkspaceScope(previous, { capabilities: ['bad capability'] })).toBeNull();
  });
});

describe('verifyWorkspaceOwnership', () => {
  it('accepts matching claims with and without an owned session', () => {
    const scope = makeScope();
    expect(verifyWorkspaceOwnership(scope, claimFor(scope))).toEqual({ ok: true, scopeId: scope.scopeId });
    expect(verifyWorkspaceOwnership(scope, claimFor(scope, { sessionId: 'sess-1' }))).toEqual({
      ok: true,
      scopeId: scope.scopeId,
    });
  });

  it('fails closed on missing or unknown scopes', () => {
    const scope = makeScope();
    expect(verifyWorkspaceOwnership(null, claimFor(scope))).toEqual({ ok: false, reason: 'missing-scope' });
    expect(verifyWorkspaceOwnership(undefined, claimFor(scope))).toEqual({ ok: false, reason: 'missing-scope' });
    expect(verifyWorkspaceOwnership({ ...scope }, claimFor(scope))).toEqual({
      ok: false,
      reason: 'unknown-scope',
    });
    expect(verifyWorkspaceOwnership('scope', claimFor(scope))).toEqual({ ok: false, reason: 'unknown-scope' });
  });

  it('fails closed on missing or invalid claims', () => {
    const scope = makeScope();
    expect(verifyWorkspaceOwnership(scope, null)).toEqual({ ok: false, reason: 'missing-claim' });
    expect(verifyWorkspaceOwnership(scope, undefined)).toEqual({ ok: false, reason: 'missing-claim' });
    expect(verifyWorkspaceOwnership(scope, 'claim')).toEqual({ ok: false, reason: 'invalid-claim' });
    expect(verifyWorkspaceOwnership(scope, {})).toEqual({ ok: false, reason: 'invalid-claim' });
    expect(verifyWorkspaceOwnership(scope, claimFor(scope, { turn: 0 }))).toEqual({
      ok: false,
      reason: 'invalid-claim',
    });
    expect(verifyWorkspaceOwnership(scope, claimFor(scope, { contextKey: 'ws-bad' }))).toEqual({
      ok: false,
      reason: 'invalid-claim',
    });
    expect(verifyWorkspaceOwnership(scope, claimFor(scope, { sessionId: '' }))).toEqual({
      ok: false,
      reason: 'invalid-claim',
    });
  });

  it('rejects every mismatched claim field', () => {
    const scope = makeScope();
    const other = makeScope({ path: '/repo/other' });
    expect(verifyWorkspaceOwnership(scope, claimFor(scope, { scopeId: other.scopeId }))).toEqual({
      ok: false,
      reason: 'scope-mismatch',
    });
    expect(verifyWorkspaceOwnership(scope, claimFor(scope, { contextKey: other.contextKey }))).toEqual({
      ok: false,
      reason: 'context-mismatch',
    });
    expect(verifyWorkspaceOwnership(scope, claimFor(scope, { channel: 'desktop' }))).toEqual({
      ok: false,
      reason: 'channel-mismatch',
    });
    expect(verifyWorkspaceOwnership(scope, claimFor(scope, { turn: 2 }))).toEqual({
      ok: false,
      reason: 'turn-mismatch',
    });
  });

  it('rejects sessions that are not owned by the scope', () => {
    const scope = makeScope();
    expect(verifyWorkspaceOwnership(scope, claimFor(scope, { sessionId: 'sess-9' }))).toEqual({
      ok: false,
      reason: 'session-not-owned',
    });
    const noSessions = makeScope({ sessionIds: [] });
    expect(verifyWorkspaceOwnership(noSessions, claimFor(noSessions, { sessionId: 'sess-1' }))).toEqual({
      ok: false,
      reason: 'session-not-owned',
    });
  });

  it('assertWorkspaceOwnership passes valid claims and throws on rejection', () => {
    const scope = makeScope();
    expect(() => assertWorkspaceOwnership(scope, claimFor(scope))).not.toThrow();
    let caught: unknown;
    try {
      assertWorkspaceOwnership(scope, claimFor(scope, { turn: 7 }));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).name).toBe('WorkspaceOwnershipError');
    expect((caught as Error).message).toContain('turn-mismatch');
  });
});

describe('scope metadata serialization', () => {
  it('round-trips a scope and re-registers it as known', () => {
    const scope = makeScope();
    const meta = serializeWorkspaceScope(scope);
    expect(meta).not.toBeNull();
    expect(meta?.scopeId).toBe(scope.scopeId);
    expect(Object.isFrozen(meta)).toBe(true);
    const parsed = parseWorkspaceScopeMetadata(meta);
    expect(parsed).not.toBeNull();
    expect(parsed?.scopeId).toBe(scope.scopeId);
    expect(parsed?.contextKey).toBe(scope.contextKey);
    expect(parsed?.capabilities).toEqual(scope.capabilities);
    expect(parsed?.sessionIds).toEqual(scope.sessionIds);
    expect(isKnownWorkspaceScope(parsed)).toBe(true);
    expect(verifyWorkspaceOwnership(parsed, claimFor(scope))).toEqual({ ok: true, scopeId: scope.scopeId });
    const viaJson = parseWorkspaceScopeMetadata(JSON.parse(JSON.stringify(meta)));
    expect(viaJson?.scopeId).toBe(scope.scopeId);
  });

  it('fails closed on tampered or incomplete metadata', () => {
    const scope = makeScope();
    const meta = serializeWorkspaceScope(scope) as unknown as Record<string, unknown>;
    expect(parseWorkspaceScopeMetadata(null)).toBeNull();
    expect(parseWorkspaceScopeMetadata('meta')).toBeNull();
    expect(parseWorkspaceScopeMetadata([])).toBeNull();
    expect(parseWorkspaceScopeMetadata({ ...meta, version: WORKSPACE_SCOPE_VERSION + 1 })).toBeNull();
    expect(parseWorkspaceScopeMetadata({ ...meta, scopeId: 'wsc-0000000000000000' })).toBeNull();
    expect(parseWorkspaceScopeMetadata({ ...meta, contextKey: computeWorkspaceContextKey('/repo/other') })).toBeNull();
    expect(parseWorkspaceScopeMetadata({ ...meta, channel: 'desktop' })).toBeNull();
    expect(parseWorkspaceScopeMetadata({ ...meta, projectPath: 'relative/path' })).toBeNull();
    expect(parseWorkspaceScopeMetadata({ ...meta, sandboxStatus: 'open' })).toBeNull();
    expect(parseWorkspaceScopeMetadata({ ...meta, turn: 0 })).toBeNull();
    expect(parseWorkspaceScopeMetadata({ ...meta, capabilities: undefined })).toBeNull();
    expect(parseWorkspaceScopeMetadata({ ...meta, sessionIds: 'sess-1' })).toBeNull();
    expect(serializeWorkspaceScope({ ...scope })).toBeNull();
  });

  it('builds versioned storage keys compatible with workspace-switch', () => {
    const scope = makeScope();
    expect(workspaceScopeStorageKey(scope, 'tabs')).toBe(versionedWorkspaceStorageKey(scope.contextKey, 'tabs'));
    expect(workspaceScopeStorageKey(scope, 'tabs')).toBe(`acf.tabs.${scope.contextKey}.v1`);
    expect(workspaceScopeStorageKey({ ...scope }, 'tabs')).toBeNull();
    expect(workspaceScopeStorageKey(scope, 'Bad Key')).toBeNull();
  });
});

describe('resolveTurnWorkspaceScope', () => {
  it('prefers explicit context over inherited, metadata and default', () => {
    const inherited = makeScope({ path: '/repo/inherited' });
    const resolved = resolveTurnWorkspaceScope({
      channel: 'web',
      path: '/repo/explicit',
      inherited,
      sessionMeta: { channel: 'web', path: '/repo/meta' },
      defaultPath: '/repo/default',
      at: AT,
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.source).toBe('explicit');
    expect(resolved.scope.projectPath).toBe('/repo/explicit');
    expect(resolved.scope.turn).toBe(1);
  });

  it('fails closed on invalid explicit context without falling through', () => {
    const resolved = resolveTurnWorkspaceScope({
      channel: 'web',
      path: 'relative/path',
      defaultPath: '/repo/default',
    });
    expect(resolved).toEqual({ ok: false, reason: 'invalid-context' });
    expect(resolveTurnWorkspaceScope({ channel: 'bad channel' })).toEqual({ ok: false, reason: 'invalid-channel' });
    expect(resolveTurnWorkspaceScope(null as never)).toEqual({ ok: false, reason: 'invalid-channel' });
  });

  it('inherits a same-channel scope for the next turn', () => {
    const inherited = makeScope({ turn: 3 });
    const resolved = resolveTurnWorkspaceScope({
      channel: 'web',
      inherited,
      accessMode: 'read-only',
      at: AT + 500,
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.source).toBe('inherited');
    expect(resolved.scope.turn).toBe(4);
    expect(resolved.scope.generation).toBe(2);
    expect(resolved.scope.accessMode).toBe('read-only');
    expect(resolved.scope.contextKey).toBe(inherited.contextKey);
    expect(resolved.scope).not.toBe(inherited);
  });

  it('rejects cross-channel inheritance and unknown inherited scopes', () => {
    const inherited = makeScope({ channel: 'web' });
    expect(resolveTurnWorkspaceScope({ channel: 'desktop', inherited })).toEqual({
      ok: false,
      reason: 'cross-channel-inheritance',
    });
    expect(resolveTurnWorkspaceScope({ channel: 'web', inherited: { ...inherited } })).toEqual({
      ok: false,
      reason: 'unknown-inherited-scope',
    });
  });

  it('resolves session metadata only when its channel matches', () => {
    const ok = resolveTurnWorkspaceScope({
      channel: 'web',
      sessionMeta: { channel: 'web', path: '/repo/meta' },
      at: AT,
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.source).toBe('metadata');
      expect(ok.scope.projectPath).toBe('/repo/meta');
    }
    expect(
      resolveTurnWorkspaceScope({
        channel: 'web',
        sessionMeta: { channel: 'desktop', path: '/repo/meta' },
        defaultPath: '/repo/default',
      }),
    ).toEqual({ ok: false, reason: 'cross-channel-metadata' });
    expect(resolveTurnWorkspaceScope({ channel: 'web', sessionMeta: { path: '/repo/meta' } })).toEqual({
      ok: false,
      reason: 'invalid-context',
    });
    const fallback = resolveTurnWorkspaceScope({
      channel: 'web',
      sessionMeta: { channel: 'web' },
      defaultPath: '/repo/default',
      at: AT,
    });
    expect(fallback.ok).toBe(true);
    if (fallback.ok) expect(fallback.source).toBe('default');
  });

  it('falls back to default or fails closed when no source exists', () => {
    const fromDefault = resolveTurnWorkspaceScope({
      channel: 'web',
      defaultPath: '/repo/default',
      at: AT,
    });
    expect(fromDefault.ok).toBe(true);
    if (fromDefault.ok) {
      expect(fromDefault.source).toBe('default');
      expect(fromDefault.scope.projectPath).toBe('/repo/default');
    }
    expect(resolveTurnWorkspaceScope({ channel: 'web' })).toEqual({ ok: false, reason: 'no-scope-source' });
    expect(resolveTurnWorkspaceScope({ channel: 'web', defaultPath: 'relative/path' })).toEqual({
      ok: false,
      reason: 'invalid-context',
    });
  });
});
