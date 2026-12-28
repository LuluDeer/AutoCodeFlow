/**
 * Wave 42 DESK-3 — 桌面端「本地文件夹 → 企业知识库」自动同步引擎（watcher + reconciler）。
 *
 * 职责：
 *  1. 规则与逐规则清单持久化在 `<userData>/kb-folder-sync.json`（原子 tmp + rename，mode 0600）。
 *  2. 规则级 `fs.watch(recursive: true)`（平台不支持时降级周期扫描 fallback）+ 去抖（默认 1500ms）
 *     + 启动同步 / 手动 `syncNow(ruleId)`。
 *  3. 通过 acfRequest（带用户 Bearer + 401 刷新 + 脱敏，URL 只来自 ConfigStore.adminApiUrl）
 *     对账 admin-api 既有接口：
 *       - POST  /api/kb-docs                （新建，body: title/content/folder/tags/visibility）
 *       - PATCH /api/kb-docs/:id            （更新，body 必带 version 乐观锁；409 记 conflict）
 *       - POST  /api/kb-docs/:id/archive    （本地文件删除 → 软归档）
 *       - GET   /api/kb-docs/:id            （仅冲突重试前刷新远端当前版本；404 则重建）
 *  4. 409 乐观锁冲突处理：**不盲目覆盖**——记录条目状态 `conflict` 与错误文案并计入
 *     errorCount；自动同步不再重试冲突条目，只有手动「立即同步」才先 GET 刷新远端版本再 PATCH。
 *  5. 状态变化向所有窗口广播 `acfConsole:kbSyncStatusChanged`
 *     `{ rules: [{ id, folderPath, kbFolder, visibility, paused, syncedCount, pendingCount,
 *        errorCount, lastSyncAt, lastError }] }`。
 *
 * 安全/隐私纪律：不写任何日志包含文件正文/路径/令牌；错误串统一 sanitizeText 截断 300。
 * 本模块不直接注册 IPC（见 kb-folder-sync-ipc.ts），也不改 preload / ipc.ts / index.ts。
 */
import { BrowserWindow, app } from 'electron';
import { randomBytes, randomUUID } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { sanitizeText } from './client';
import { acfRequest } from './operations';
import type { AcfResult } from './types';
import {
  KB_FOLDER_SYNC_MANIFEST_VERSION,
  KB_SYNC_DOC_TAG,
  clampKbDocContent,
  countKbSyncManifestStatuses,
  createEmptyKbSyncManifest,
  defaultKbFolderForPath,
  isKbDocNotFoundMessage,
  isKbDocVersionConflictMessage,
  isKbSyncRuleId,
  kbSyncDocTitleForFile,
  normalizeKbSyncFolder,
  normalizeKbSyncManifest,
  normalizeKbSyncVisibility,
  planKbSyncDiff,
  scanKbFolder,
  type KbFolderScanOptions,
  type KbFolderScanResult,
  type KbSyncManifest,
  type KbSyncManifestEntry,
  type KbSyncVisibility,
  type ScannedKbFile,
} from './kb-folder-sync-pure';

/** userData 下的持久化文件名。 */
export const KB_FOLDER_SYNC_FILE = 'kb-folder-sync.json';
export const KB_FOLDER_SYNC_VERSION = 1;
/** main → renderer 状态广播 channel（字面量，禁通用 call 转发）。 */
export const KB_FOLDER_SYNC_STATUS_CHANNEL = 'acfConsole:kbSyncStatusChanged';

/** 文件监听去抖（ms）：连续写盘合并为一次对账。 */
export const KB_FOLDER_SYNC_DEBOUNCE_MS = 1_500;
/** recursive watch 不可用时的降级周期扫描间隔（ms）。 */
export const KB_FOLDER_SYNC_POLL_INTERVAL_MS = 30_000;

export interface KbFolderSyncRule {
  id: string;
  folderPath: string;
  kbFolder: string;
  visibility: KbSyncVisibility;
  paused: boolean;
  createdAt: string;
  manifest: KbSyncManifest;
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface KbFolderSyncDocument {
  version: typeof KB_FOLDER_SYNC_VERSION;
  rules: KbFolderSyncRule[];
}

/** 跨 IPC / 广播的规则状态快照（字段固定，renderer 直接渲染）。 */
export interface KbSyncRuleStatus {
  id: string;
  folderPath: string;
  kbFolder: string;
  visibility: KbSyncVisibility;
  paused: boolean;
  syncedCount: number;
  pendingCount: number;
  errorCount: number;
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface KbSyncStatusSnapshot {
  rules: KbSyncRuleStatus[];
}

export type KbSyncRequestFn = <T = unknown>(
  path: string,
  options?: { method?: string; body?: unknown },
) => Promise<AcfResult<T>>;

export interface KbFolderSyncDeps {
  /** 请求通道（默认 operations.acfRequest：带 Bearer + 401 刷新 + 脱敏）。 */
  request?: KbSyncRequestFn;
  /** 状态广播（默认向所有 BrowserWindow 发送 acfConsole:kbSyncStatusChanged）。 */
  broadcast?: (snapshot: KbSyncStatusSnapshot) => void;
  /** 持久化文件路径（默认 `<userData>/kb-folder-sync.json`）。 */
  filePath?: () => string;
  now?: () => Date;
  watchFactory?: typeof watch;
  scanFn?: (rootPath: string, options?: KbFolderScanOptions) => Promise<KbFolderScanResult>;
  debounceMs?: number;
  pollIntervalMs?: number;
  logWarn?: (message: string) => void;
}

function errText(err: unknown): string {
  return sanitizeText(err instanceof Error ? err.message : String(err));
}

function defaultLogWarn(message: string): void {
  try {
    console.warn(message);
  } catch {
    /* 日志面异常不影响主流程 */
  }
}

/** 默认持久化路径：Electron userData；裸 Node 兜底 ~/.autocodeflow。 */
export function defaultKbFolderSyncFilePath(): string {
  try {
    if (app && typeof app.getPath === 'function') {
      return path.join(app.getPath('userData'), KB_FOLDER_SYNC_FILE);
    }
  } catch {
    /* 非 Electron 环境：忽略，走兜底目录 */
  }
  return path.join(os.homedir() || os.tmpdir(), '.autocodeflow', KB_FOLDER_SYNC_FILE);
}

interface ElectronWindowLike {
  isDestroyed?: () => boolean;
  webContents?: { send?: (channel: string, payload: unknown) => void };
}

/** 向所有窗口投递状态快照（窗口销毁竞态一律静默跳过）。 */
export function broadcastKbSyncStatus(snapshot: KbSyncStatusSnapshot): void {
  let windows: ElectronWindowLike[] = [];
  try {
    windows = BrowserWindow.getAllWindows() as unknown as ElectronWindowLike[];
  } catch {
    return;
  }
  for (const win of windows) {
    try {
      if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) continue;
      win.webContents?.send?.(KB_FOLDER_SYNC_STATUS_CHANNEL, snapshot);
    } catch {
      /* 窗口销毁竞态：忽略 */
    }
  }
}

function sameFolderPath(a: string, b: string): boolean {
  const fold = (p: string): string => {
    const resolved = path.resolve(p);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return fold(a) === fold(b);
}

/** 防御性归一持久化文档（坏条目丢弃，永不抛）。 */
export function normalizeKbFolderSyncDocument(raw: unknown): KbFolderSyncDocument {
  const rules: KbFolderSyncRule[] = [];
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const list = (raw as { rules?: unknown }).rules;
    if (Array.isArray(list)) {
      const seenIds = new Set<string>();
      const seenFolders: string[] = [];
      for (const item of list.slice(0, 50)) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        const id = isKbSyncRuleId(rec.id) ? rec.id : null;
        if (!id || seenIds.has(id)) continue;
        const folderPath = typeof rec.folderPath === 'string' ? rec.folderPath.trim() : '';
        if (!folderPath || !path.isAbsolute(folderPath)) continue;
        if (seenFolders.some((existing) => sameFolderPath(existing, folderPath))) continue;
        seenIds.add(id);
        seenFolders.push(folderPath);
        const visibility = normalizeKbSyncVisibility(rec.visibility) ?? 'private';
        const kbFolder = normalizeKbSyncFolder(rec.kbFolder) || defaultKbFolderForPath(folderPath);
        const lastSyncAt =
          typeof rec.lastSyncAt === 'string' && rec.lastSyncAt ? rec.lastSyncAt.slice(0, 40) : null;
        const lastError =
          typeof rec.lastError === 'string' && rec.lastError.trim()
            ? sanitizeText(rec.lastError).slice(0, 300)
            : null;
        rules.push({
          id,
          folderPath: folderPath,
          kbFolder,
          visibility,
          paused: rec.paused === true,
          createdAt: typeof rec.createdAt === 'string' ? rec.createdAt.slice(0, 40) : '',
          manifest: normalizeKbSyncManifest(rec.manifest),
          lastSyncAt,
          lastError,
        });
      }
    }
  }
  return { version: KB_FOLDER_SYNC_VERSION, rules };
}

function parseKbDocIdentity(data: unknown): { id: string | null; version: number | null } {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { id: null, version: null };
  const rec = data as Record<string, unknown>;
  const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim().slice(0, 128) : null;
  const version =
    typeof rec.version === 'number' && Number.isFinite(rec.version) && rec.version >= 1
      ? Math.trunc(rec.version)
      : null;
  return { id, version };
}

export class KbFolderSyncEngine {
  private readonly request: KbSyncRequestFn;
  private readonly broadcastFn: (snapshot: KbSyncStatusSnapshot) => void;
  private readonly filePathFn: () => string;
  private readonly nowFn: () => Date;
  private readonly watchFn: typeof watch;
  private readonly scanFn: (rootPath: string, options?: KbFolderScanOptions) => Promise<KbFolderScanResult>;
  private readonly debounceMs: number;
  private readonly pollIntervalMs: number;
  private readonly logWarn: (message: string) => void;

  private doc: KbFolderSyncDocument | null = null;
  private loadPromise: Promise<void> | null = null;
  private initPromise: Promise<void> | null = null;
  private persistChain: Promise<void> = Promise.resolve();
  private watchers = new Map<string, FSWatcher>();
  private pollTimers = new Map<string, ReturnType<typeof setInterval>>();
  private debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private syncing = new Map<string, Promise<void>>();
  private disposed = false;
  private lastEmittedJson = '';

  constructor(deps: KbFolderSyncDeps = {}) {
    this.request = deps.request ?? (acfRequest as KbSyncRequestFn);
    this.broadcastFn = deps.broadcast ?? broadcastKbSyncStatus;
    this.filePathFn = deps.filePath ?? defaultKbFolderSyncFilePath;
    this.nowFn = deps.now ?? (() => new Date());
    this.watchFn = deps.watchFactory ?? watch;
    this.scanFn = deps.scanFn ?? scanKbFolder;
    this.debounceMs =
      typeof deps.debounceMs === 'number' && deps.debounceMs >= 0
        ? Math.trunc(deps.debounceMs)
        : KB_FOLDER_SYNC_DEBOUNCE_MS;
    this.pollIntervalMs =
      typeof deps.pollIntervalMs === 'number' && deps.pollIntervalMs >= 1_000
        ? Math.trunc(deps.pollIntervalMs)
        : KB_FOLDER_SYNC_POLL_INTERVAL_MS;
    this.logWarn = deps.logWarn ?? defaultLogWarn;
  }

  // ── 生命周期 ────────────────────────────────────────────────────────────────

  private ensureLoaded(): Promise<void> {
    if (this.doc) return Promise.resolve();
    if (!this.loadPromise) {
      this.loadPromise = this.loadDocument().finally(() => {
        this.loadPromise = null;
      });
    }
    return this.loadPromise;
  }

  private async loadDocument(): Promise<void> {
    const file = this.filePathFn();
    let raw: unknown = null;
    try {
      const text = await readFile(file, 'utf8');
      if (text.trim()) raw = JSON.parse(text) as unknown;
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      if (code !== 'ENOENT') {
        this.logWarn(`[kb-folder-sync] 读取配置失败（按空配置继续）：${errText(err)}`);
      }
    }
    this.doc = normalizeKbFolderSyncDocument(raw);
  }

  /** 幂等启动：加载配置 → 为未暂停规则挂 watcher 并排队启动对账。 */
  init(): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      await this.ensureLoaded();
      if (this.disposed) return;
      const doc = this.doc;
      if (!doc) return;
      for (const rule of doc.rules) {
        if (rule.paused) continue;
        this.startWatching(rule);
        this.scheduleRuleSync(rule.id, 0);
      }
    })().catch((err: unknown) => {
      this.logWarn(`[kb-folder-sync] 启动失败：${errText(err)}`);
    });
    return this.initPromise;
  }

  /** 退出清理：关闭全部 watcher / 定时器（幂等）。 */
  dispose(): void {
    this.disposed = true;
    for (const timer of this.debounceTimers.values()) clearTimeout(timer);
    this.debounceTimers.clear();
    for (const timer of this.pollTimers.values()) clearInterval(timer);
    this.pollTimers.clear();
    for (const watcher of this.watchers.values()) {
      try {
        watcher.close();
      } catch {
        /* 已关闭 */
      }
    }
    this.watchers.clear();
  }

  // ── 查询 ────────────────────────────────────────────────────────────────────

  private findRule(ruleId: string): KbFolderSyncRule | undefined {
    return this.doc?.rules.find((rule) => rule.id === ruleId);
  }

  private ruleStatus(rule: KbFolderSyncRule): KbSyncRuleStatus {
    const counts = countKbSyncManifestStatuses(rule.manifest);
    return {
      id: rule.id,
      folderPath: rule.folderPath,
      kbFolder: rule.kbFolder,
      visibility: rule.visibility,
      paused: rule.paused,
      syncedCount: counts.syncedCount,
      pendingCount: counts.pendingCount,
      errorCount: counts.errorCount,
      lastSyncAt: rule.lastSyncAt,
      lastError: rule.lastError,
    };
  }

  getSnapshot(): KbSyncStatusSnapshot {
    const rules = this.doc ? this.doc.rules.map((rule) => this.ruleStatus(rule)) : [];
    return { rules };
  }

  async listStatus(): Promise<KbSyncStatusSnapshot> {
    await this.ensureLoaded();
    return this.getSnapshot();
  }

  private emit(): void {
    const snapshot = this.getSnapshot();
    let serialized = '';
    try {
      serialized = JSON.stringify(snapshot);
    } catch {
      serialized = '';
    }
    if (serialized && serialized === this.lastEmittedJson) return;
    this.lastEmittedJson = serialized;
    try {
      this.broadcastFn(snapshot);
    } catch {
      /* 广播面异常不影响同步主流程 */
    }
  }

  // ── 持久化（原子 tmp + rename，串行队列） ────────────────────────────────────

  private persist(): Promise<void> {
    const run = async (): Promise<void> => {
      if (!this.doc) return;
      const file = this.filePathFn();
      const dir = path.dirname(file);
      const payload = JSON.stringify(this.doc, null, 2);
      const tmp = path.join(
        dir,
        `.${path.basename(file)}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`,
      );
      try {
        await mkdir(dir, { recursive: true });
        await writeFile(tmp, payload, { encoding: 'utf8', mode: 0o600 });
        try {
          await chmod(tmp, 0o600);
        } catch {
          /* Windows 不支持 chmod：忽略 */
        }
        await rename(tmp, file);
      } catch (err) {
        try {
          await rm(tmp, { force: true });
        } catch {
          /* 清理失败不掩盖原始错误 */
        }
        this.logWarn(`[kb-folder-sync] 写入配置失败：${errText(err)}`);
      }
    };
    this.persistChain = this.persistChain.then(run, run);
    return this.persistChain;
  }

  // ── 规则管理 ────────────────────────────────────────────────────────────────

  async addRuleFromFolder(
    folderPath: string,
    options: { kbFolder?: unknown; visibility?: unknown } = {},
  ): Promise<{ ok: true; rule: KbSyncRuleStatus } | { ok: false; error: string }> {
    await this.ensureLoaded();
    const rawPath = typeof folderPath === 'string' ? folderPath.trim() : '';
    if (!rawPath || !path.isAbsolute(rawPath)) {
      return { ok: false, error: '文件夹路径必须是绝对路径' };
    }
    const resolved = path.resolve(rawPath);
    let st;
    try {
      st = await lstat(resolved);
    } catch {
      return { ok: false, error: '文件夹不存在或无法访问' };
    }
    if (st.isSymbolicLink()) return { ok: false, error: '不允许添加符号链接文件夹' };
    if (!st.isDirectory()) return { ok: false, error: '所选路径不是文件夹' };

    if (!this.doc) this.doc = { version: KB_FOLDER_SYNC_VERSION, rules: [] };
    if (this.doc.rules.some((rule) => sameFolderPath(rule.folderPath, resolved))) {
      return { ok: false, error: '该文件夹已在同步列表中' };
    }
    const visibility =
      options.visibility === undefined ? 'private' : normalizeKbSyncVisibility(options.visibility);
    if (!visibility) return { ok: false, error: '可见范围仅支持 private 或 team' };
    const kbFolder = normalizeKbSyncFolder(options.kbFolder) || defaultKbFolderForPath(resolved);

    const rule: KbFolderSyncRule = {
      id: `kbs_${randomUUID().replace(/-/g, '')}`,
      folderPath: resolved,
      kbFolder,
      visibility,
      paused: false,
      createdAt: this.nowFn().toISOString(),
      manifest: createEmptyKbSyncManifest(),
      lastSyncAt: null,
      lastError: null,
    };
    this.doc.rules.push(rule);
    await this.persist();
    this.startWatching(rule);
    this.emit();
    this.scheduleRuleSync(rule.id, 0);
    return { ok: true, rule: this.ruleStatus(rule) };
  }

  async removeRule(ruleId: string): Promise<boolean> {
    await this.ensureLoaded();
    if (!this.doc || !isKbSyncRuleId(ruleId)) return false;
    const index = this.doc.rules.findIndex((rule) => rule.id === ruleId);
    if (index < 0) return false;
    this.stopWatching(ruleId);
    this.doc.rules.splice(index, 1);
    await this.persist();
    this.emit();
    return true;
  }

  async togglePause(ruleId: string, paused?: boolean): Promise<KbSyncRuleStatus | null> {
    await this.ensureLoaded();
    const rule = this.findRule(ruleId);
    if (!rule) return null;
    const next = typeof paused === 'boolean' ? paused : !rule.paused;
    rule.paused = next;
    if (next) {
      this.stopWatching(ruleId);
    } else {
      this.startWatching(rule);
      this.scheduleRuleSync(ruleId, 0);
    }
    await this.persist();
    this.emit();
    return this.ruleStatus(rule);
  }

  /** 手动立即同步：即使规则处于暂停也可触发；冲突条目会先刷新远端版本再重试。 */
  async syncNow(ruleId?: string): Promise<KbSyncStatusSnapshot> {
    await this.ensureLoaded();
    if (!this.disposed) void this.init();
    if (ruleId !== undefined) {
      if (!isKbSyncRuleId(ruleId) || !this.findRule(ruleId)) {
        throw new Error('同步规则不存在');
      }
      await this.enqueueSync(ruleId, { manual: true });
    } else {
      const ids = this.doc?.rules.map((rule) => rule.id) ?? [];
      for (const id of ids) await this.enqueueSync(id, { manual: true });
    }
    return this.getSnapshot();
  }

  // ── 监听（fs.watch 去抖 + 降级周期扫描） ─────────────────────────────────────

  private stopWatching(ruleId: string): void {
    const watcher = this.watchers.get(ruleId);
    if (watcher) {
      try {
        watcher.close();
      } catch {
        /* 已关闭 */
      }
      this.watchers.delete(ruleId);
    }
    const poll = this.pollTimers.get(ruleId);
    if (poll) {
      clearInterval(poll);
      this.pollTimers.delete(ruleId);
    }
    const debounce = this.debounceTimers.get(ruleId);
    if (debounce) {
      clearTimeout(debounce);
      this.debounceTimers.delete(ruleId);
    }
  }

  private startWatching(rule: KbFolderSyncRule): void {
    this.stopWatching(rule.id);
    if (this.disposed || rule.paused) return;
    try {
      const watcher = this.watchFn(rule.folderPath, { recursive: true }, () => {
        this.scheduleRuleSync(rule.id);
      });
      watcher.on('error', (err: unknown) => {
        this.logWarn(`[kb-folder-sync] 监听异常（${rule.id}）：${errText(err)}`);
        this.stopWatching(rule.id);
        const current = this.findRule(rule.id);
        if (!current || current.paused) return;
        current.lastError = sanitizeText(`文件夹监听失败：${errText(err)}`).slice(0, 300);
        void this.persist();
        this.emit();
        if (!this.disposed) this.startPollingFallback(rule.id);
      });
      this.watchers.set(rule.id, watcher);
    } catch (err) {
      // recursive watch 不受支持（部分 Linux / 网络盘）→ 降级周期扫描
      this.logWarn(`[kb-folder-sync] recursive watch 不可用，降级周期扫描（${rule.id}）：${errText(err)}`);
      this.startPollingFallback(rule.id);
    }
  }

  private startPollingFallback(ruleId: string): void {
    if (this.disposed || this.pollTimers.has(ruleId)) return;
    const timer = setInterval(() => {
      const rule = this.findRule(ruleId);
      if (!rule || rule.paused) return;
      void this.autoSyncRule(ruleId);
    }, this.pollIntervalMs);
    if (typeof (timer as { unref?: () => void }).unref === 'function') {
      (timer as { unref: () => void }).unref();
    }
    this.pollTimers.set(ruleId, timer);
  }

  private scheduleRuleSync(ruleId: string, delayMs = this.debounceMs): void {
    if (this.disposed) return;
    const existing = this.debounceTimers.get(ruleId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.debounceTimers.delete(ruleId);
      void this.autoSyncRule(ruleId);
    }, Math.max(0, delayMs));
    if (typeof (timer as { unref?: () => void }).unref === 'function') {
      (timer as { unref: () => void }).unref();
    }
    this.debounceTimers.set(ruleId, timer);
  }

  private async autoSyncRule(ruleId: string): Promise<void> {
    const rule = this.findRule(ruleId);
    if (!rule || rule.paused || this.disposed) return;
    await this.enqueueSync(ruleId, { manual: false });
  }

  private enqueueSync(ruleId: string, opts: { manual: boolean }): Promise<void> {
    const previous = this.syncing.get(ruleId) ?? Promise.resolve();
    const run = (): Promise<void> => this.performSync(ruleId, opts);
    const next = previous.then(run, run);
    const wrapped = next.catch((err: unknown) => {
      this.logWarn(`[kb-folder-sync] 同步异常（${ruleId}）：${errText(err)}`);
    });
    this.syncing.set(ruleId, wrapped);
    void wrapped.then(() => {
      if (this.syncing.get(ruleId) === wrapped) this.syncing.delete(ruleId);
    });
    return wrapped;
  }

  // ── 对账主流程 ──────────────────────────────────────────────────────────────

  private async performSync(ruleId: string, opts: { manual: boolean }): Promise<void> {
    const rule = this.findRule(ruleId);
    if (!rule) return;
    if (!opts.manual && rule.paused) return;

    const startedIso = this.nowFn().toISOString();
    let scan: KbFolderScanResult;
    try {
      scan = await this.scanFn(rule.folderPath);
    } catch (err) {
      scan = {
        rootPath: rule.folderPath,
        files: [],
        skippedCount: 0,
        skippedByReason: {},
        truncated: false, // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
        error: errText(err) || '扫描异常',
      };
    }
    if (scan.error) {
      rule.lastSyncAt = startedIso;
      rule.lastError = sanitizeText(`扫描失败：${scan.error}`).slice(0, 300);
      await this.persist();
      this.emit();
      return;
    }
    const currentRule = this.findRule(ruleId);
    if (!currentRule) return; // 扫描期间规则被移除

    const diff = planKbSyncDiff(scan.files, currentRule.manifest);
    const plannedCreates = diff.toCreate;
    // 自动同步跳过冲突条目（需用户手动「立即同步」刷新远端版本后重试），绝不盲目覆盖
    const plannedUpdates = diff.toUpdate.filter(
      (item) => opts.manual || item.previous.status !== 'conflict',
    );
    const plannedArchives = diff.toArchive;

    const entries: Record<string, KbSyncManifestEntry> = { ...currentRule.manifest.entries };
    for (const item of plannedCreates) {
      const prev = entries[item.relPath];
      entries[item.relPath] = {
        sha256: item.file.sha256,
        sizeBytes: item.file.sizeBytes,
        mtimeMs: item.file.mtimeMs,
        kbDocId: null,
        kbVersion: null,
        status: 'pending',
        lastError: null,
        syncedAt: prev?.syncedAt ?? null,
        updatedAt: startedIso,
      };
    }
    for (const item of plannedUpdates) {
      const prev = entries[item.relPath] ?? item.previous;
      entries[item.relPath] = {
        ...prev,
        sha256: item.file.sha256,
        sizeBytes: item.file.sizeBytes,
        mtimeMs: item.file.mtimeMs,
        status: 'pending',
        lastError: null,
        updatedAt: startedIso,
      };
    }
    const setManifest = (): void => {
      currentRule.manifest = { version: KB_FOLDER_SYNC_MANIFEST_VERSION, entries };
      this.emit();
    };
    setManifest();

    const failures: string[] = [];
    const failedEntry = (
      file: ScannedKbFile,
      kbDocId: string | null,
      kbVersion: number | null,
      status: 'error' | 'conflict',
      message: string,
      syncedAt: string | null,
    ): KbSyncManifestEntry => ({
      sha256: file.sha256,
      sizeBytes: file.sizeBytes,
      mtimeMs: file.mtimeMs,
      kbDocId,
      kbVersion,
      status,
      lastError: sanitizeText(message).slice(0, 300),
      syncedAt,
      updatedAt: this.nowFn().toISOString(),
    });

    const createDoc = async (file: ScannedKbFile, relPath: string, syncedAt: string | null): Promise<KbSyncManifestEntry> => {
      let res: AcfResult<unknown>;
      try {
        res = await this.request<unknown>('/api/kb-docs', {
          method: 'POST',
          body: {
            title: kbSyncDocTitleForFile(relPath),
            content: clampKbDocContent(file.content),
            folder: currentRule.kbFolder,
            tags: [KB_SYNC_DOC_TAG],
            visibility: currentRule.visibility,
          },
        });
      } catch (err) {
        res = { ok: false, error: errText(err) || '创建请求失败' };
      }
      if (!res.ok) {
        failures.push(`${relPath}：${res.error}`);
        return failedEntry(file, null, null, 'error', res.error, syncedAt);
      }
      const identity = parseKbDocIdentity(res.data);
      if (!identity.id) {
        const msg = '创建响应缺少文档 ID';
        failures.push(`${relPath}：${msg}`);
        return failedEntry(file, null, null, 'error', msg, syncedAt);
      }
      const doneAt = this.nowFn().toISOString();
      return {
        sha256: file.sha256,
        sizeBytes: file.sizeBytes,
        mtimeMs: file.mtimeMs,
        kbDocId: identity.id,
        kbVersion: identity.version ?? 1,
        status: 'synced',
        lastError: null,
        syncedAt: doneAt,
        updatedAt: doneAt,
      };
    };

    const fetchLatestVersion = async (
      docId: string,
    ): Promise<{ kind: 'ok'; version: number | null } | { kind: 'missing' } | { kind: 'error'; error: string }> => {
      try {
        const res = await this.request<unknown>(`/api/kb-docs/${encodeURIComponent(docId)}`, {
          method: 'GET',
        });
        if (res.ok) return { kind: 'ok', version: parseKbDocIdentity(res.data).version };
        if (isKbDocNotFoundMessage(res.error)) return { kind: 'missing' };
        return { kind: 'error', error: res.error };
      } catch (err) {
        return { kind: 'error', error: errText(err) || '查询版本失败' };
      }
    };

    // ① 新建
    for (const item of plannedCreates) {
      entries[item.relPath] = await createDoc(item.file, item.relPath, null);
      setManifest();
    }

    // ② 更新（PATCH 必带乐观锁 version；409 记 conflict 不覆盖）
    for (const item of plannedUpdates) {
      const prevEntry = entries[item.relPath] ?? item.previous;
      const docId = prevEntry.kbDocId ?? item.previous.kbDocId;
      const baseSyncedAt = prevEntry.syncedAt ?? item.previous.syncedAt ?? null;
      if (!docId) {
        entries[item.relPath] = await createDoc(item.file, item.relPath, baseSyncedAt);
        setManifest();
        continue;
      }
      let version =
        typeof prevEntry.kbVersion === 'number' && prevEntry.kbVersion >= 1
          ? prevEntry.kbVersion
          : typeof item.previous.kbVersion === 'number' && item.previous.kbVersion >= 1
            ? item.previous.kbVersion
            : null;

      // 冲突重试（仅手动）或版本缺失：先 GET 刷新远端当前版本再改，绝不拿旧版本盲目覆盖
      if (item.previous.status === 'conflict' || version === null) {
        const latest = await fetchLatestVersion(docId);
        if (latest.kind === 'missing') {
          entries[item.relPath] = await createDoc(item.file, item.relPath, baseSyncedAt);
          setManifest();
          continue;
        }
        if (latest.kind === 'error') {
          failures.push(`${item.relPath}：${latest.error}`);
          entries[item.relPath] = failedEntry(
            item.file,
            docId,
            version,
            item.previous.status === 'conflict' ? 'conflict' : 'error',
            latest.error,
            baseSyncedAt,
          );
          setManifest();
          continue;
        }
        if (latest.version !== null) version = latest.version;
      }

      if (version === null) {
        const msg = '缺少远端文档版本号';
        failures.push(`${item.relPath}：${msg}`);
        entries[item.relPath] = failedEntry(item.file, docId, null, 'error', msg, baseSyncedAt);
        setManifest();
        continue;
      }

      let res: AcfResult<unknown>;
      try {
        res = await this.request<unknown>(`/api/kb-docs/${encodeURIComponent(docId)}`, {
          method: 'PATCH',
          body: {
            version,
            title: kbSyncDocTitleForFile(item.relPath),
            content: clampKbDocContent(item.file.content),
            folder: currentRule.kbFolder,
            visibility: currentRule.visibility,
          },
        });
      } catch (err) {
        res = { ok: false, error: errText(err) || '更新请求失败' };
      }

      if (res.ok) {
        const identity = parseKbDocIdentity(res.data);
        const doneAt = this.nowFn().toISOString();
        entries[item.relPath] = {
          sha256: item.file.sha256,
          sizeBytes: item.file.sizeBytes,
          mtimeMs: item.file.mtimeMs,
          kbDocId: docId,
          kbVersion: identity.version ?? version,
          status: 'synced',
          lastError: null,
          syncedAt: doneAt,
          updatedAt: doneAt,
        };
      } else if (isKbDocVersionConflictMessage(res.error)) {
        // 409 乐观锁冲突：只记录 conflict（不覆盖远端）；下次手动「立即同步」先刷新版本
        entries[item.relPath] = failedEntry(item.file, docId, version, 'conflict', res.error, baseSyncedAt);
        failures.push(`${item.relPath}：版本冲突，已在知识库被他人修改，请点「立即同步」刷新后重试`);
      } else if (isKbDocNotFoundMessage(res.error)) {
        // 远端文档已不存在（被归档/删除）→ 重新创建
        entries[item.relPath] = await createDoc(item.file, item.relPath, baseSyncedAt);
      } else {
        entries[item.relPath] = failedEntry(item.file, docId, version, 'error', res.error, baseSyncedAt);
        failures.push(`${item.relPath}：${res.error}`);
      }
      setManifest();
    }

    // ③ 归档（本地已删除 → POST /api/kb-docs/:id/archive；404 视为已归档并移出清单）
    for (const item of plannedArchives) {
      const docId = item.entry.kbDocId;
      if (!docId) {
        delete entries[item.relPath];
        setManifest();
        continue;
      }
      let res: AcfResult<unknown>;
      try {
        res = await this.request<unknown>(`/api/kb-docs/${encodeURIComponent(docId)}/archive`, {
          method: 'POST',
        });
      } catch (err) {
        res = { ok: false, error: errText(err) || '归档请求失败' };
      }
      if (res.ok || isKbDocNotFoundMessage(res.error)) {
        delete entries[item.relPath];
      } else {
        entries[item.relPath] = {
          ...item.entry,
          status: 'error',
          lastError: sanitizeText(res.error).slice(0, 300),
          updatedAt: this.nowFn().toISOString(),
        };
        failures.push(`${item.relPath}：归档失败 ${res.error}`);
      }
      setManifest();
    }

    // ④ 收尾：落盘 + 广播最终状态
    const finishedIso = this.nowFn().toISOString();
    currentRule.manifest = { version: KB_FOLDER_SYNC_MANIFEST_VERSION, entries };
    currentRule.lastSyncAt = finishedIso;
    currentRule.lastError =
      failures.length > 0
        ? sanitizeText(`${failures.length} 项失败：${failures[0]}`).slice(0, 300)
        : null;
    await this.persist();
    this.emit();
  }
}

// ── main 进程单例 ─────────────────────────────────────────────────────────────

let sharedEngine: KbFolderSyncEngine | null = null;

export function getKbFolderSyncEngine(deps?: KbFolderSyncDeps): KbFolderSyncEngine {
  if (!sharedEngine) sharedEngine = new KbFolderSyncEngine(deps);
  return sharedEngine;
}

/**
 * main/index.ts 在 app ready 后调用一次（幂等）：加载配置 → 给未暂停规则挂 watcher →
 * 排队启动同步。未调用时 IPC 首次访问也会惰性 init（list/syncNow 等内部 ensureLoaded）。
 */
export async function startKbFolderSync(deps?: KbFolderSyncDeps): Promise<KbFolderSyncEngine> {
  const engine = getKbFolderSyncEngine(deps);
  await engine.init();
  return engine;
}

/** before-quit 清理：关闭全部 watcher / 定时器。 */
export function stopKbFolderSync(): void {
  sharedEngine?.dispose();
  sharedEngine = null;
}