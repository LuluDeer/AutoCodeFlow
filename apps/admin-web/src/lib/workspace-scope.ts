/**
 * R103-Q2 · 每轮不可变 WorkspaceScope 与归属校验（纯函数模型，不接生产 UI）。
 *
 * 按 R101-O3 的 A 级范式：
 *   - R4：每轮不可变 WorkspaceScope（projectPath / accessMode / restrictToWorkspace /
 *     sandboxStatus / channel），按 channel 解析（显式 > 继承 > 会话元数据 > 默认）；
 *     任何渠道都不继承别的渠道 scope，会话元数据渠道不符直接 fail-closed。
 *   - R11：分组键归一 + `ws-<hash>` 稳定上下文键与资产隔离（复用 workspace-switch.ts，
 *     不重新定义归一/哈希规则）。
 *   - R6：清理/切换前断言未变化——本模块落成归属校验 fail-closed：缺失 scope、
 *     未登记的伪造 scope、缺失/非法 claim、字段不匹配、过期轮次、未归属会话一律拒绝。
 *
 * 与 `workspace-switch.ts` 互通：上下文键由 `computeWorkspaceContextKey` 派生，
 * 持久化键由 `versionedWorkspaceStorageKey` 生成，scope 可序列化进消息元数据并回读。
 */

import {
  computeWorkspaceContextKey,
  isValidWorkspaceContextKey,
  normalizeWorkspacePath,
  sha256Hex,
  versionedWorkspaceStorageKey,
  WORKSPACE_CONTEXT_KEY_VERSION,
} from './workspace-switch';

export const WORKSPACE_SCOPE_VERSION = 1;
export const WORKSPACE_SCOPE_ID_PATTERN = /^wsc-[0-9a-f]{16}$/;
export const MAX_SCOPE_TURN = 1_000_000;

const MAX_SCOPE_CAPABILITIES = 32;
const MAX_SCOPE_SESSIONS = 64;
const CHANNEL_PATTERN = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const CAPABILITY_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,63}$/i;
const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const SANDBOX_STATUSES: readonly WorkspaceSandboxStatus[] = ['ready', 'degraded', 'unavailable', 'unknown'];

export type WorkspaceAccessMode = 'read-only' | 'read-write';
export type WorkspaceSandboxStatus = 'ready' | 'degraded' | 'unavailable' | 'unknown';

export interface WorkspaceScope {
  readonly version: number;
  readonly scopeId: string;
  readonly contextKey: string;
  readonly projectPath: string | null;
  readonly channel: string;
  readonly accessMode: WorkspaceAccessMode;
  readonly restrictToWorkspace: boolean;
  readonly sandboxStatus: WorkspaceSandboxStatus;
  readonly turn: number;
  readonly generation: number;
  readonly pinned: boolean;
  readonly capabilities: readonly string[];
  readonly sessionIds: readonly string[];
  readonly createdAt: number;
}

export interface CreateWorkspaceScopeInput {
  readonly path?: string;
  readonly contextKey?: string;
  readonly channel: string;
  readonly accessMode?: WorkspaceAccessMode;
  readonly restrictToWorkspace?: boolean;
  readonly sandboxStatus?: WorkspaceSandboxStatus;
  readonly pinned?: boolean;
  readonly capabilities?: readonly string[];
  readonly sessionIds?: readonly string[];
  readonly turn?: number;
  readonly generation?: number;
  readonly at?: number;
}

export interface DeriveTurnScopeOptions {
  readonly channel?: string;
  readonly accessMode?: WorkspaceAccessMode;
  readonly restrictToWorkspace?: boolean;
  readonly sandboxStatus?: WorkspaceSandboxStatus;
  readonly pinned?: boolean;
  readonly capabilities?: readonly string[];
  readonly sessionIds?: readonly string[];
  readonly turn?: number;
  readonly at?: number;
}

export interface WorkspaceOwnershipClaim {
  readonly scopeId: string;
  readonly contextKey: string;
  readonly channel: string;
  readonly turn: number;
  readonly sessionId?: string;
}

export type WorkspaceOwnershipFailure =
  | 'missing-scope'
  | 'unknown-scope'
  | 'missing-claim'
  | 'invalid-claim'
  | 'scope-mismatch'
  | 'context-mismatch'
  | 'channel-mismatch'
  | 'turn-mismatch'
  | 'session-not-owned';

export type WorkspaceOwnershipResult =
  | { readonly ok: true; readonly scopeId: string }
  | { readonly ok: false; readonly reason: WorkspaceOwnershipFailure };

export interface WorkspaceScopeMetadata {
  readonly version: number;
  readonly scopeId: string;
  readonly contextKey: string;
  readonly projectPath: string | null;
  readonly channel: string;
  readonly accessMode: WorkspaceAccessMode;
  readonly restrictToWorkspace: boolean;
  readonly sandboxStatus: WorkspaceSandboxStatus;
  readonly turn: number;
  readonly generation: number;
  readonly pinned: boolean;
  readonly capabilities: readonly string[];
  readonly sessionIds: readonly string[];
  readonly createdAt: number;
}

export interface ResolveTurnScopeInput {
  readonly channel: string;
  readonly path?: string;
  readonly contextKey?: string;
  readonly inherited?: unknown;
  readonly sessionMeta?: unknown;
  readonly defaultPath?: string;
  readonly accessMode?: WorkspaceAccessMode;
  readonly restrictToWorkspace?: boolean;
  readonly sandboxStatus?: WorkspaceSandboxStatus;
  readonly pinned?: boolean;
  readonly capabilities?: readonly string[];
  readonly sessionIds?: readonly string[];
  readonly turn?: number;
  readonly at?: number;
}

export type TurnScopeResolution =
  | { readonly ok: true; readonly scope: WorkspaceScope; readonly source: 'explicit' | 'inherited' | 'metadata' | 'default' }
  | {
      readonly ok: false;
      readonly reason:
        | 'invalid-channel'
        | 'invalid-context'
        | 'cross-channel-inheritance'
        | 'unknown-inherited-scope'
        | 'cross-channel-metadata'
        | 'no-scope-source'
        | 'scope-creation-failed';
    };

/** 已由本模块工厂/解析器签发的 scope 对象；结构相同但未登记的副本一律不认。 */
const KNOWN_SCOPES = new WeakSet<object>();

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveTurn(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_SCOPE_TURN;
}

function normalizeStringList(raw: unknown, pattern: RegExp, cap: number): readonly string[] | null {
  if (raw === undefined) return Object.freeze([]);
  if (!Array.isArray(raw)) return null;
  if (raw.length > cap) return null;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') return null;
    const text = item.trim();
    if (!pattern.test(text)) return null;
    if (seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return Object.freeze(out);
}

function computeScopeId(contextKey: string, channel: string, turn: number, generation: number): string {
  const digest = sha256Hex(`workspace-scope|${contextKey}|${channel}|${turn}|${generation}`).slice(0, 16);
  return `wsc-${digest}`;
}

interface ScopeFields {
  contextKey: string;
  projectPath: string | null;
  channel: string;
  accessMode: WorkspaceAccessMode;
  restrictToWorkspace: boolean;
  sandboxStatus: WorkspaceSandboxStatus;
  turn: number;
  generation: number;
  pinned: boolean;
  capabilities: readonly string[];
  sessionIds: readonly string[];
  createdAt: number;
}

function buildScope(fields: ScopeFields): WorkspaceScope {
  const scope: WorkspaceScope = Object.freeze({
    version: WORKSPACE_SCOPE_VERSION,
    scopeId: computeScopeId(fields.contextKey, fields.channel, fields.turn, fields.generation),
    contextKey: fields.contextKey,
    projectPath: fields.projectPath,
    channel: fields.channel,
    accessMode: fields.accessMode,
    restrictToWorkspace: fields.restrictToWorkspace,
    sandboxStatus: fields.sandboxStatus,
    turn: fields.turn,
    generation: fields.generation,
    pinned: fields.pinned,
    capabilities: fields.capabilities,
    sessionIds: fields.sessionIds,
    createdAt: fields.createdAt,
  });
  KNOWN_SCOPES.add(scope);
  return scope;
}

/** 渠道名归一：trim + 小写 + 安全字符集；非法返回 null（fail-closed）。 */
export function normalizeWorkspaceChannel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim().toLowerCase();
  return CHANNEL_PATTERN.test(text) ? text : null;
}

export function isKnownWorkspaceScope(scope: unknown): scope is WorkspaceScope {
  return typeof scope === 'object' && scope !== null && KNOWN_SCOPES.has(scope);
}

function resolveScopeContext(input: CreateWorkspaceScopeInput): { contextKey: string; projectPath: string | null } | null {
  const hasPath = input.path !== undefined;
  const hasKey = input.contextKey !== undefined;
  if (!hasPath && !hasKey) return null;
  if (!hasPath) {
    if (!isValidWorkspaceContextKey(input.contextKey)) return null;
    return { contextKey: input.contextKey, projectPath: null };
  }
  const normalized = normalizeWorkspacePath(input.path);
  if (normalized === null) return null;
  const derived = computeWorkspaceContextKey(normalized);
  if (derived === null) return null;
  if (hasKey && input.contextKey !== derived) return null;
  return { contextKey: derived, projectPath: normalized };
}

export function createWorkspaceScope(input: CreateWorkspaceScopeInput): WorkspaceScope | null {
  if (!isPlainObject(input)) return null;
  const channel = normalizeWorkspaceChannel(input.channel);
  if (channel === null) return null;
  const context = resolveScopeContext(input);
  if (context === null) return null;
  const accessMode = input.accessMode === undefined ? 'read-only' : input.accessMode;
  if (accessMode !== 'read-only' && accessMode !== 'read-write') return null;
  const restrictToWorkspace = input.restrictToWorkspace === undefined ? true : input.restrictToWorkspace;
  if (typeof restrictToWorkspace !== 'boolean') return null;
  const sandboxStatus = input.sandboxStatus === undefined ? 'unknown' : input.sandboxStatus;
  if (!SANDBOX_STATUSES.includes(sandboxStatus)) return null;
  const turn = input.turn === undefined ? 1 : input.turn;
  if (!isPositiveTurn(turn)) return null;
  const generation = input.generation === undefined ? 1 : input.generation;
  if (!isPositiveTurn(generation)) return null;
  const pinned = input.pinned === undefined ? false : input.pinned;
  if (typeof pinned !== 'boolean') return null;
  const capabilities = normalizeStringList(input.capabilities, CAPABILITY_PATTERN, MAX_SCOPE_CAPABILITIES);
  if (capabilities === null) return null;
  const sessionIds = normalizeStringList(input.sessionIds, SESSION_ID_PATTERN, MAX_SCOPE_SESSIONS);
  if (sessionIds === null) return null;
  const createdAt = Number.isFinite(input.at) ? (input.at as number) : Date.now();
  return buildScope({
    contextKey: context.contextKey,
    projectPath: context.projectPath,
    channel,
    accessMode,
    restrictToWorkspace,
    sandboxStatus,
    turn,
    generation,
    pinned,
    capabilities,
    sessionIds,
    createdAt,
  });
}

function pickAccessMode(raw: unknown, fallback: WorkspaceAccessMode): WorkspaceAccessMode | null {
  const value = raw === undefined ? fallback : raw;
  return value === 'read-only' || value === 'read-write' ? value : null;
}

function pickSandboxStatus(raw: unknown, fallback: WorkspaceSandboxStatus): WorkspaceSandboxStatus | null {
  const value = raw === undefined ? fallback : raw;
  return SANDBOX_STATUSES.includes(value as WorkspaceSandboxStatus) ? (value as WorkspaceSandboxStatus) : null;
}

export function deriveTurnWorkspaceScope(
  previous: unknown,
  options: DeriveTurnScopeOptions = {},
): WorkspaceScope | null {
  if (!isKnownWorkspaceScope(previous)) return null;
  if (!isPlainObject(options)) return null;
  if (options.channel !== undefined && normalizeWorkspaceChannel(options.channel) !== previous.channel) return null;
  const turn = options.turn === undefined ? previous.turn + 1 : options.turn;
  if (!isPositiveTurn(turn) || turn <= previous.turn) return null;
  const generation = previous.generation + 1;
  if (!isPositiveTurn(generation)) return null;
  const accessMode = pickAccessMode(options.accessMode, previous.accessMode);
  if (accessMode === null) return null;
  const restrictToWorkspace =
    options.restrictToWorkspace === undefined ? previous.restrictToWorkspace : options.restrictToWorkspace;
  if (typeof restrictToWorkspace !== 'boolean') return null;
  const sandboxStatus = pickSandboxStatus(options.sandboxStatus, previous.sandboxStatus);
  if (sandboxStatus === null) return null;
  const pinned = options.pinned === undefined ? previous.pinned : options.pinned;
  if (typeof pinned !== 'boolean') return null;
  const capabilities =
    options.capabilities === undefined
      ? previous.capabilities
      : normalizeStringList(options.capabilities, CAPABILITY_PATTERN, MAX_SCOPE_CAPABILITIES);
  if (capabilities === null) return null;
  const sessionIds =
    options.sessionIds === undefined
      ? previous.sessionIds
      : normalizeStringList(options.sessionIds, SESSION_ID_PATTERN, MAX_SCOPE_SESSIONS);
  if (sessionIds === null) return null;
  const createdAt = Number.isFinite(options.at) ? (options.at as number) : Date.now();
  return buildScope({
    contextKey: previous.contextKey,
    projectPath: previous.projectPath,
    channel: previous.channel,
    accessMode,
    restrictToWorkspace,
    sandboxStatus,
    turn,
    generation,
    pinned,
    capabilities,
    sessionIds,
    createdAt,
  });
}

function rejectOwnership(reason: WorkspaceOwnershipFailure): WorkspaceOwnershipResult {
  return { ok: false, reason };
}

function isValidClaim(claim: unknown): claim is WorkspaceOwnershipClaim {
  if (!isPlainObject(claim)) return false;
  if (typeof claim.scopeId !== 'string' || claim.scopeId.length === 0) return false;
  if (typeof claim.contextKey !== 'string' || !isValidWorkspaceContextKey(claim.contextKey)) return false;
  if (typeof claim.channel !== 'string' || claim.channel.length === 0) return false;
  if (!isPositiveTurn(claim.turn)) return false;
  if (claim.sessionId !== undefined && (typeof claim.sessionId !== 'string' || claim.sessionId.length === 0)) {
    return false;
  }
  return true;
}

/** 归属校验（fail-closed）：缺失/伪造 scope、缺失/非法 claim、任何字段不匹配或会话未归属都拒绝。 */
export function verifyWorkspaceOwnership(scope: unknown, claim: unknown): WorkspaceOwnershipResult {
  if (scope === null || scope === undefined) return rejectOwnership('missing-scope');
  if (!isKnownWorkspaceScope(scope)) return rejectOwnership('unknown-scope');
  if (claim === null || claim === undefined) return rejectOwnership('missing-claim');
  if (!isValidClaim(claim)) return rejectOwnership('invalid-claim');
  if (claim.scopeId !== scope.scopeId) return rejectOwnership('scope-mismatch');
  if (claim.contextKey !== scope.contextKey) return rejectOwnership('context-mismatch');
  if (claim.channel !== scope.channel) return rejectOwnership('channel-mismatch');
  if (claim.turn !== scope.turn) return rejectOwnership('turn-mismatch');
  if (claim.sessionId !== undefined && !scope.sessionIds.includes(claim.sessionId)) {
    return rejectOwnership('session-not-owned');
  }
  return { ok: true, scopeId: scope.scopeId };
}

export function assertWorkspaceOwnership(scope: unknown, claim: unknown): void {
  const result = verifyWorkspaceOwnership(scope, claim);
  if (result.ok) return;
  const error = new Error(`WORKSPACE_OWNERSHIP_REJECTED:${result.reason}`);
  error.name = 'WorkspaceOwnershipError';
  throw error;
}

export function serializeWorkspaceScope(scope: unknown): WorkspaceScopeMetadata | null {
  if (!isKnownWorkspaceScope(scope)) return null;
  return Object.freeze({
    version: scope.version,
    scopeId: scope.scopeId,
    contextKey: scope.contextKey,
    projectPath: scope.projectPath,
    channel: scope.channel,
    accessMode: scope.accessMode,
    restrictToWorkspace: scope.restrictToWorkspace,
    sandboxStatus: scope.sandboxStatus,
    turn: scope.turn,
    generation: scope.generation,
    pinned: scope.pinned,
    capabilities: Object.freeze([...scope.capabilities]),
    sessionIds: Object.freeze([...scope.sessionIds]),
    createdAt: scope.createdAt,
  });
}

export function parseWorkspaceScopeMetadata(raw: unknown): WorkspaceScope | null {
  if (!isPlainObject(raw)) return null;
  if (raw.version !== WORKSPACE_SCOPE_VERSION) return null;
  const channel = normalizeWorkspaceChannel(raw.channel);
  if (channel === null || channel !== raw.channel) return null;
  if (typeof raw.contextKey !== 'string' || !isValidWorkspaceContextKey(raw.contextKey)) return null;
  if (typeof raw.scopeId !== 'string' || !WORKSPACE_SCOPE_ID_PATTERN.test(raw.scopeId)) return null;
  let projectPath: string | null = null;
  if (raw.projectPath !== null && raw.projectPath !== undefined) {
    if (typeof raw.projectPath !== 'string') return null;
    projectPath = normalizeWorkspacePath(raw.projectPath);
    if (projectPath === null) return null;
    if (computeWorkspaceContextKey(projectPath) !== raw.contextKey) return null;
  }
  if (raw.accessMode !== 'read-only' && raw.accessMode !== 'read-write') return null;
  if (typeof raw.restrictToWorkspace !== 'boolean') return null;
  if (!SANDBOX_STATUSES.includes(raw.sandboxStatus as WorkspaceSandboxStatus)) return null;
  if (!isPositiveTurn(raw.turn) || !isPositiveTurn(raw.generation)) return null;
  if (typeof raw.pinned !== 'boolean') return null;
  if (!Array.isArray(raw.capabilities) || !Array.isArray(raw.sessionIds)) return null;
  const capabilities = normalizeStringList(raw.capabilities, CAPABILITY_PATTERN, MAX_SCOPE_CAPABILITIES);
  if (capabilities === null) return null;
  const sessionIds = normalizeStringList(raw.sessionIds, SESSION_ID_PATTERN, MAX_SCOPE_SESSIONS);
  if (sessionIds === null) return null;
  if (typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt)) return null;
  if (computeScopeId(raw.contextKey, channel, raw.turn, raw.generation) !== raw.scopeId) return null;
  return buildScope({
    contextKey: raw.contextKey,
    projectPath,
    channel,
    accessMode: raw.accessMode,
    restrictToWorkspace: raw.restrictToWorkspace,
    sandboxStatus: raw.sandboxStatus as WorkspaceSandboxStatus,
    turn: raw.turn,
    generation: raw.generation,
    pinned: raw.pinned,
    capabilities,
    sessionIds,
    createdAt: raw.createdAt,
  });
}

function createFieldsFrom(input: ResolveTurnScopeInput) {
  return {
    accessMode: input.accessMode,
    restrictToWorkspace: input.restrictToWorkspace,
    sandboxStatus: input.sandboxStatus,
    pinned: input.pinned,
    capabilities: input.capabilities,
    sessionIds: input.sessionIds,
    turn: input.turn === undefined ? 1 : input.turn,
    at: input.at,
  };
}

function readMetaContext(meta: Record<string, unknown>): { path?: string; contextKey?: string } | null {
  const out: { path?: string; contextKey?: string } = {};
  if (meta.path !== undefined) {
    if (typeof meta.path !== 'string') return null;
    out.path = meta.path;
  }
  if (meta.contextKey !== undefined) {
    if (typeof meta.contextKey !== 'string') return null;
    out.contextKey = meta.contextKey;
  }
  return out;
}

/**
 * 每轮 scope 解析（R4 for_turn）：显式参数 > 同渠道继承 > 同渠道会话元数据 > 默认路径。
 * 显式上下文非法时直接失败，不静默回退；跨渠道继承/跨渠道元数据一律拒绝。
 */
export function resolveTurnWorkspaceScope(input: ResolveTurnScopeInput): TurnScopeResolution {
  if (!isPlainObject(input)) return { ok: false, reason: 'invalid-channel' };
  const channel = normalizeWorkspaceChannel(input.channel);
  if (channel === null) return { ok: false, reason: 'invalid-channel' };
  if (input.path !== undefined || input.contextKey !== undefined) {
    const scope = createWorkspaceScope({
      ...createFieldsFrom(input),
      channel,
      path: input.path,
      contextKey: input.contextKey,
    });
    return scope === null ? { ok: false, reason: 'invalid-context' } : { ok: true, scope, source: 'explicit' };
  }
  if (input.inherited !== undefined && input.inherited !== null) {
    if (!isKnownWorkspaceScope(input.inherited)) return { ok: false, reason: 'unknown-inherited-scope' };
    if (input.inherited.channel !== channel) return { ok: false, reason: 'cross-channel-inheritance' };
    const scope = deriveTurnWorkspaceScope(input.inherited, {
      channel,
      accessMode: input.accessMode,
      restrictToWorkspace: input.restrictToWorkspace,
      sandboxStatus: input.sandboxStatus,
      pinned: input.pinned,
      capabilities: input.capabilities,
      sessionIds: input.sessionIds,
      turn: input.turn,
      at: input.at,
    });
    return scope === null
      ? { ok: false, reason: 'scope-creation-failed' }
      : { ok: true, scope, source: 'inherited' };
  }
  if (input.sessionMeta !== undefined && input.sessionMeta !== null) {
    if (!isPlainObject(input.sessionMeta)) return { ok: false, reason: 'invalid-context' };
    const metaChannel = normalizeWorkspaceChannel(input.sessionMeta.channel);
    if (metaChannel === null) return { ok: false, reason: 'invalid-context' };
    if (metaChannel !== channel) return { ok: false, reason: 'cross-channel-metadata' };
    const metaContext = readMetaContext(input.sessionMeta);
    if (metaContext === null) return { ok: false, reason: 'invalid-context' };
    if (metaContext.path !== undefined || metaContext.contextKey !== undefined) {
      const scope = createWorkspaceScope({
        ...createFieldsFrom(input),
        channel,
        path: metaContext.path,
        contextKey: metaContext.contextKey,
      });
      return scope === null ? { ok: false, reason: 'invalid-context' } : { ok: true, scope, source: 'metadata' };
    }
  }
  if (input.defaultPath !== undefined) {
    const scope = createWorkspaceScope({ ...createFieldsFrom(input), channel, path: input.defaultPath });
    return scope === null ? { ok: false, reason: 'invalid-context' } : { ok: true, scope, source: 'default' };
  }
  return { ok: false, reason: 'no-scope-source' };
}

/** 按 scope 的稳定上下文键生成版本化持久化键（与 workspace-switch 的契约一致）。 */
export function workspaceScopeStorageKey(
  scope: unknown,
  logicalKey: unknown,
  version: unknown = WORKSPACE_CONTEXT_KEY_VERSION,
): string | null {
  if (!isKnownWorkspaceScope(scope)) return null;
  return versionedWorkspaceStorageKey(scope.contextKey, logicalKey, version);
}
