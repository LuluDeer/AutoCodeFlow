/**
 * S9-BRIDGE：设置类资源（mcp/plugins/skills/commands/hooks）的持久化事实源。
 *
 * 纪律：
 *  - 纯 Node 模块（无 Electron 依赖），selftest 可直跑；user 根目录由 ConfigStore
 *    的 configFilePath() 派生，workspace 根目录由 IPC 层用既有
 *    resolveIpcWorkspaceRoot 信任闸解析后传入，本模块绝不信任 renderer 给的路径。
 *  - 缺目录 / 坏 JSON 一律降级空列表；写入先 tmp 后 rename（原子），失败不留半成品。
 *  - config 递归白名单：token/key/secret/env 等敏感键直接丢弃，错误一律固定码，
 *    任何绝对路径都不回桥。
 *  - 条目 id 内嵌 target 前缀 `t:<targetId>:<recordId>`，兼容 S9 UI 当前的
 *    save(payload) / delete(id) 调用形态；显式 target 参数优先。
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

export const SETTINGS_RESOURCE_KINDS = ['mcp', 'plugins', 'skills', 'commands', 'hooks'] as const;
export type SettingsResourceKind = (typeof SETTINGS_RESOURCE_KINDS)[number];
export const USER_TARGET_ID = 'local-user';
export const REMOTE_TARGET_ID = 'remote';
const WORKSPACE_TARGET_PREFIX = 'ws-';
const ENTRY_ID_RE = /^t:([A-Za-z0-9_-]+):(.+)$/;
const MAX_STORAGE_BYTES = 64 * 1024;
const MAX_RECORDS = 200;
/** R31：workspace 设置存储路径越界 / 符号链接拒绝码（不回传绝对路径）。 */
export const SETTINGS_PATH_UNSAFE = 'settings_path_unsafe';
const SETTINGS_DIR_NAME = '.acf';
const SETTINGS_FILE_NAME = 'settings-resources.json';

export type SettingsBridgeEnvelope<T> = { ok: true; data: T } | { ok: false; error: string };

export interface SettingsTargetView {
  id: string;
  label: string;
  kind: 'user' | 'workspace' | 'remote';
}

export interface SettingsResourceView {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  status: 'active' | 'inactive';
  error: string;
  source: string;
  trusted: boolean;
  config?: unknown;
}

interface ResourceRecord {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  config?: unknown;
  source?: string;
  trusted?: boolean;
  error?: string;
}

interface PersistedState {
  version: 1;
  resources: Partial<Record<SettingsResourceKind, ResourceRecord[]>>;
  trustedHooks: string[];
}

export interface SettingsResourcesDeps {
  /** user 目标根目录（生产由 ConfigStore.configFilePath() 的 dirname 派生）。 */
  userRoot: string;
  /** 把 ws-<base64url> target 解析为可信目录；必须校验信任闸，非法返回 null。 */
  resolveWorkspaceRoot: (targetId: string) => string | null | Promise<string | null>;
}

export interface SettingsResourcesService {
  listTargets(recentRoots: readonly unknown[]): Promise<SettingsBridgeEnvelope<SettingsTargetView[]>>;
  list(kind: SettingsResourceKind, target?: unknown): Promise<SettingsBridgeEnvelope<SettingsResourceView[]>>;
  save(kind: SettingsResourceKind, payload: unknown, target?: unknown): Promise<SettingsBridgeEnvelope<SettingsResourceView>>;
  remove(kind: SettingsResourceKind, id: unknown, target?: unknown): Promise<SettingsBridgeEnvelope<{ id: string }>>;
  setEnabled(kind: SettingsResourceKind, id: unknown, enabled: unknown, target?: unknown): Promise<SettingsBridgeEnvelope<SettingsResourceView>>;
  listHookTrust(target: unknown): Promise<SettingsBridgeEnvelope<string[]>>;
  setHookTrust(target: unknown, id: unknown, trusted: unknown): Promise<SettingsBridgeEnvelope<{ id: string; trusted: boolean }>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isSettingsResourceKind(value: unknown): value is SettingsResourceKind {
  return typeof value === 'string'
    && (SETTINGS_RESOURCE_KINDS as readonly string[]).includes(value);
}

function bounded(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/** workspace target id：可逆 base64url，明文路径不进 renderer；每次使用仍过信任闸。 */
export function encodeWorkspaceTarget(root: string): string {
  const normalized = path.resolve(root);
  return WORKSPACE_TARGET_PREFIX + Buffer.from(normalized, 'utf8').toString('base64url');
}

export function decodeWorkspaceTarget(id: unknown): string | null {
  if (typeof id !== 'string' || !id.startsWith(WORKSPACE_TARGET_PREFIX)) return null;
  const payload = id.slice(WORKSPACE_TARGET_PREFIX.length);
  if (!payload || payload.length > 1024) return null;
  try {
    const raw = Buffer.from(payload, 'base64url').toString('utf8');
    if (!raw || !path.isAbsolute(raw) || raw.includes('\0')) return null;
    // 拒绝非法/污染编码：必须能无损往返，避免 renderer 塞垃圾后缀绕过信任判定。
    if (Buffer.from(raw, 'utf8').toString('base64url') !== payload) return null;
    return path.resolve(raw);
  } catch {
    return null;
  }
}

/** 目标列表：user + 最近工作区（最多 8 个）+ remote；id 去重、label 只留 basename。 */
export function projectSettingsTargets(recentRoots: readonly unknown[]): SettingsTargetView[] {
  const out: SettingsTargetView[] = [{
    id: USER_TARGET_ID,
    label: 'settings.scope.user',
    kind: 'user',
  }];
  const seen = new Set<string>([USER_TARGET_ID]);
  for (const raw of Array.isArray(recentRoots) ? recentRoots : []) {
    if (typeof raw !== 'string' || !raw.trim() || out.length >= 9) continue;
    const root = path.resolve(raw.trim());
    const id = encodeWorkspaceTarget(root);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label: (path.basename(root) || id).slice(0, 80),
      kind: 'workspace',
    });
  }
  if (!seen.has(REMOTE_TARGET_ID)) {
    out.push({ id: REMOTE_TARGET_ID, label: 'settings.scope.remote', kind: 'remote' });
  }
  return out;
}

const SENSITIVE_KEY_RE = /(api[_-]?key|token|secret|password|passwd|authorization|credential|bearer|env(ironment)?)/i;
const SAFE_KEY_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/;

/** config 递归白名单：敏感键/危险键直接丢弃，字符串有界，深度/数组有上限。 */
function sanitizeConfig(value: unknown, depth = 0): unknown {
  if (depth > 6) return null;
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return value.slice(0, 2_000);
  if (Array.isArray(value)) {
    return value.slice(0, 100).map((item) => sanitizeConfig(item, depth + 1));
  }
  if (!isRecord(value)) return null;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value).slice(0, 100)) {
    if (SENSITIVE_KEY_RE.test(key) || !SAFE_KEY_RE.test(key)) continue;
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    out[key] = sanitizeConfig(item, depth + 1);
  }
  return out;
}

function normalizeRecord(raw: unknown): ResourceRecord | null {
  if (!isRecord(raw)) return null;
  const id = bounded(raw.id, 240);
  if (!id) return null;
  const record: ResourceRecord = {
    id,
    name: bounded(raw.name, 200) || id,
    description: bounded(raw.description, 500),
    enabled: raw.enabled === true || raw.status === 'active',
  };
  if (raw.config !== undefined) record.config = sanitizeConfig(raw.config);
  const source = bounded(raw.source, 40);
  if (source) record.source = source;
  if (raw.trusted === true) record.trusted = true;
  const error = bounded(raw.error, 200);
  if (error) record.error = error;
  return record;
}

function emptyState(): PersistedState {
  return { version: 1, resources: {}, trustedHooks: [] };
}

interface ResolvedTarget {
  id: string;
  file: string;
  kind: 'user' | 'workspace';
  /** workspace 信任根；user 目标不走 `.acf` 逐段闸。 */
  root?: string;
}

function errnoCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | null | undefined)?.code;
}

function settingsPathUnsafe(): NodeJS.ErrnoException {
  const err = new Error(SETTINGS_PATH_UNSAFE) as NodeJS.ErrnoException;
  err.code = SETTINGS_PATH_UNSAFE;
  return err;
}

function isSettingsPathUnsafe(err: unknown): boolean {
  return errnoCode(err) === SETTINGS_PATH_UNSAFE;
}

/** realpath 后的 candidate 必须严格位于 realRoot 内（root 本身不算）。 */
function isRealPathInside(realRoot: string, realCandidate: string): boolean {
  const rel = path.relative(realRoot, realCandidate);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * R31：workspace 的 settings 存储只允许落在 <root>/.acf/settings-resources.json。
 *
 * 逐段 lstat：`.acf` 必须是真目录（符号链接 / 普通文件 / 其他一律拒），最终
 * 文件必须是普通文件（符号链接 / 目录 / FIFO 一律拒）；已存在的段再用
 * realpath 校验必须仍在 realpath(root) 内。缺失的 `.acf` 或最终文件是合法
 * 初始状态（读按空、写由 writeState 过闸后创建），不能误拒。
 * 任何不满足都抛 code=SETTINGS_PATH_UNSAFE（不回传路径）。
 */
function assertWorkspaceSettingsPath(root: string): void {
  const base = path.resolve(root);
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(base);
  } catch {
    throw settingsPathUnsafe();
  }
  const acfDir = path.join(base, SETTINGS_DIR_NAME);
  let acfStat: fs.Stats;
  try {
    acfStat = fs.lstatSync(acfDir);
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return;
    throw settingsPathUnsafe();
  }
  if (acfStat.isSymbolicLink() || !acfStat.isDirectory()) throw settingsPathUnsafe();
  let realAcf: string;
  try {
    realAcf = fs.realpathSync(acfDir);
  } catch {
    throw settingsPathUnsafe();
  }
  if (!isRealPathInside(realRoot, realAcf)) throw settingsPathUnsafe();

  const file = path.join(acfDir, SETTINGS_FILE_NAME);
  let fileStat: fs.Stats;
  try {
    fileStat = fs.lstatSync(file);
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return;
    throw settingsPathUnsafe();
  }
  if (fileStat.isSymbolicLink() || !fileStat.isFile()) throw settingsPathUnsafe();
  let realFile: string;
  try {
    realFile = fs.realpathSync(file);
  } catch {
    throw settingsPathUnsafe();
  }
  if (!isRealPathInside(realRoot, realFile)) throw settingsPathUnsafe();
}

function assertTargetPath(target: ResolvedTarget): void {
  if (target.kind !== 'workspace') return;
  if (!target.root) throw settingsPathUnsafe();
  assertWorkspaceSettingsPath(target.root);
}

function readState(target: ResolvedTarget): PersistedState {
  assertTargetPath(target);
  const file = target.file;
  try {
    const raw = fs.readFileSync(file, 'utf8');
    if (!raw.trim()) return emptyState();
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return emptyState();
    const state = emptyState();
    if (isRecord(parsed.resources)) {
      for (const kind of SETTINGS_RESOURCE_KINDS) {
        const list = parsed.resources[kind];
        if (!Array.isArray(list)) continue;
        const records = list
          .slice(0, MAX_RECORDS)
          .map(normalizeRecord)
          .filter((rec): rec is ResourceRecord => rec !== null);
        if (records.length) state.resources[kind] = records;
      }
    }
    if (Array.isArray(parsed.trustedHooks)) {
      state.trustedHooks = parsed.trustedHooks
        .slice(0, MAX_RECORDS)
        .map((entry) => bounded(entry, 240))
        .filter(Boolean);
    }
    return state;
  } catch {
    // 缺文件 / 坏 JSON / 权限问题 → 默认空列表（fail-open 读，fail-closed 写）。
    return emptyState();
  }
}

function writeState(target: ResolvedTarget, state: PersistedState): void {
  const content = JSON.stringify(state);
  if (Buffer.byteLength(content, 'utf8') > MAX_STORAGE_BYTES) throw new Error('settings_storage_full');
  const file = target.file;
  const dir = path.dirname(file);
  const workspace = target.kind === 'workspace';
  // 过闸：读之后到 mkdir 之前，`.acf` 仍可能被换成符号链接。
  assertTargetPath(target);
  if (workspace) {
    // 只创建 <root>/.acf 这一级；root 已由信任闸 + realpath 闸确认存在。
    try {
      fs.mkdirSync(dir);
    } catch (err) {
      if (errnoCode(err) !== 'EEXIST') throw err;
    }
  } else {
    fs.mkdirSync(dir, { recursive: true });
  }
  // mkdir 之后、open tmp 之前再过闸（防 `.acf` 被替换成符号链接）。
  assertTargetPath(target);
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    // open tmp 之前：`.acf` / 最终文件都不允许是符号链接。
    assertTargetPath(target);
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, content, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    // rename 之前：`.acf` 若已变符号链接，rename 会把文件送进外部目录。
    assertTargetPath(target);
    fs.renameSync(tmp, file);
    // rename 之后复核最终落点仍在 root 内（不满足则报错，由调用方 fail-closed）。
    assertTargetPath(target);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* 临时文件清理失败不影响主错误 */ }
    throw err;
  }
}

type StateLoad = { ok: true; state: PersistedState } | { ok: false; error: string };

function loadState(target: ResolvedTarget): StateLoad {
  try {
    return { ok: true, state: readState(target) };
  } catch (err) {
    if (isSettingsPathUnsafe(err)) return { ok: false, error: SETTINGS_PATH_UNSAFE };
    throw err;
  }
}

/** 返回 null 表示成功；否则为稳定错误码（路径闸 → settings_path_unsafe，其余写失败）。 */
function storeState(target: ResolvedTarget, state: PersistedState): string | null {
  try {
    writeState(target, state);
    return null;
  } catch (err) {
    return isSettingsPathUnsafe(err) ? SETTINGS_PATH_UNSAFE : 'settings_write_failed';
  }
}

function entryId(targetId: string, recordId: string): string {
  return `t:${targetId}:${recordId}`;
}

/** 从条目 id 解 target；显式 target 参数优先，兼容当前 UI 不传参的调用。 */
function parseEntryId(rawId: unknown, explicitTarget: unknown): { targetId: string; recordId: string } | null {
  const text = bounded(rawId, 2_000);
  if (!text) return null;
  const parsed = ENTRY_ID_RE.exec(text);
  const recordId = parsed ? parsed[2] : text;
  if (!recordId) return null;
  const explicit = bounded(explicitTarget, 256);
  return { targetId: explicit || (parsed ? parsed[1] : USER_TARGET_ID), recordId };
}

export function createSettingsResourcesService(deps: SettingsResourcesDeps): SettingsResourcesService {
  const fail = <T>(error: string): SettingsBridgeEnvelope<T> => ({ ok: false, error });
  const ok = <T>(data: T): SettingsBridgeEnvelope<T> => ({ ok: true, data });

  async function resolveTarget(rawTarget: unknown): Promise<ResolvedTarget | null> {
    const id = bounded(rawTarget, 256) || USER_TARGET_ID;
    if (id === USER_TARGET_ID) {
      return { id, file: path.join(deps.userRoot, SETTINGS_FILE_NAME), kind: 'user' };
    }
    if (id === REMOTE_TARGET_ID || !id.startsWith(WORKSPACE_TARGET_PREFIX)) return null;
    let root: string | null = null;
    try {
      root = await deps.resolveWorkspaceRoot(id);
    } catch {
      return null;
    }
    if (typeof root !== 'string' || !path.isAbsolute(root)) return null;
    const resolvedRoot = path.resolve(root);
    return {
      id,
      root: resolvedRoot,
      file: path.join(resolvedRoot, SETTINGS_DIR_NAME, SETTINGS_FILE_NAME),
      kind: 'workspace',
    };
  }

  function project(
    record: ResourceRecord,
    target: { id: string; kind: string },
    kind: SettingsResourceKind,
    trusted: boolean,
  ): SettingsResourceView {
    const view: SettingsResourceView = {
      id: entryId(target.id, record.id),
      name: record.name,
      description: record.description,
      enabled: record.enabled,
      status: record.enabled ? 'active' : 'inactive',
      error: record.error ?? '',
      source: record.source ?? target.kind,
      trusted,
    };
    if (record.config !== undefined) view.config = record.config;
    return view;
  }

  function isTrusted(state: PersistedState, kind: SettingsResourceKind, recordId: string): boolean {
    if (kind === 'hooks') return state.trustedHooks.includes(recordId);
    return false;
  }

  return {
    async listTargets(recentRoots) {
      return ok(projectSettingsTargets(recentRoots));
    },

    async list(kind, target) {
      if (!isSettingsResourceKind(kind)) return fail('invalid_resource_kind');
      const resolved = await resolveTarget(target);
      if (!resolved) return fail('invalid_target');
      const loaded = loadState(resolved);
      if (!loaded.ok) return fail(loaded.error);
      const state = loaded.state;
      const records = state.resources[kind] ?? [];
      return ok(records.map((rec) => project(rec, resolved, kind, isTrusted(state, kind, rec.id))));
    },

    async save(kind, payload, target) {
      if (!isSettingsResourceKind(kind)) return fail('invalid_resource_kind');
      if (!isRecord(payload)) return fail('invalid_payload');
      const parsed = parseEntryId(payload.id, target);
      if (!parsed) return fail('invalid_id');
      const resolved = await resolveTarget(parsed.targetId);
      if (!resolved) return fail('invalid_target');
      const record = normalizeRecord({
        ...payload,
        id: parsed.recordId,
        name: bounded(payload.name, 200) || bounded(payload.id, 240) || parsed.recordId,
      });
      if (!record) return fail('invalid_payload');
      const loaded = loadState(resolved);
      if (!loaded.ok) return fail(loaded.error);
      const state = loaded.state;
      const list = state.resources[kind] ?? [];
      const index = list.findIndex((entry) => entry.id === record.id);
      if (index >= 0) list[index] = record;
      else list.push(record);
      state.resources[kind] = list.slice(0, MAX_RECORDS);
      const writeError = storeState(resolved, state);
      if (writeError) return fail(writeError);
      return ok(project(record, resolved, kind, isTrusted(state, kind, record.id)));
    },

    async remove(kind, id, target) {
      if (!isSettingsResourceKind(kind)) return fail('invalid_resource_kind');
      const parsed = parseEntryId(id, target);
      if (!parsed) return fail('invalid_id');
      const resolved = await resolveTarget(parsed.targetId);
      if (!resolved) return fail('invalid_target');
      const loaded = loadState(resolved);
      if (!loaded.ok) return fail(loaded.error);
      const state = loaded.state;
      const list = state.resources[kind] ?? [];
      state.resources[kind] = list.filter((entry) => entry.id !== parsed.recordId);
      if (kind === 'hooks') {
        state.trustedHooks = state.trustedHooks.filter((entry) => entry !== parsed.recordId);
      }
      const writeError = storeState(resolved, state);
      if (writeError) return fail(writeError);
      return ok({ id: entryId(resolved.id, parsed.recordId) });
    },

    async setEnabled(kind, id, enabled, target) {
      if (!isSettingsResourceKind(kind)) return fail('invalid_resource_kind');
      if (typeof enabled !== 'boolean') return fail('invalid_enabled');
      const parsed = parseEntryId(id, target);
      if (!parsed) return fail('invalid_id');
      const resolved = await resolveTarget(parsed.targetId);
      if (!resolved) return fail('invalid_target');
      const loaded = loadState(resolved);
      if (!loaded.ok) return fail(loaded.error);
      const state = loaded.state;
      const list = state.resources[kind] ?? [];
      const record = list.find((entry) => entry.id === parsed.recordId);
      if (!record) return fail('not_found');
      record.enabled = enabled;
      const writeError = storeState(resolved, state);
      if (writeError) return fail(writeError);
      return ok(project(record, resolved, kind, isTrusted(state, kind, record.id)));
    },

    async listHookTrust(target) {
      const resolved = await resolveTarget(target);
      if (!resolved || resolved.id === REMOTE_TARGET_ID) return fail('invalid_target');
      const loaded = loadState(resolved);
      if (!loaded.ok) return fail(loaded.error);
      const state = loaded.state;
      return ok(state.trustedHooks.map((id) => entryId(resolved.id, id)));
    },

    async setHookTrust(target, id, trusted) {
      if (typeof trusted !== 'boolean') return fail('invalid_trusted');
      const resolved = await resolveTarget(target);
      if (!resolved) return fail('invalid_target');
      const text = bounded(id, 2_000);
      if (!text) return fail('invalid_id');
      // 带 target 前缀的 id 必须属于当前 target；裸 id 才按显式 target 归属。
      const parsedEntry = ENTRY_ID_RE.exec(text);
      if (parsedEntry && parsedEntry[1] !== resolved.id) return fail('invalid_target');
      const recordId = parsedEntry ? parsedEntry[2] : text;
      if (!recordId) return fail('invalid_id');
      const loaded = loadState(resolved);
      if (!loaded.ok) return fail(loaded.error);
      const state = loaded.state;
      const next = state.trustedHooks.filter((entry) => entry !== recordId);
      if (trusted) next.push(recordId);
      state.trustedHooks = next.slice(0, MAX_RECORDS);
      const writeError = storeState(resolved, state);
      if (writeError) return fail(writeError);
      return ok({ id: entryId(resolved.id, recordId), trusted });
    },
  };
}
