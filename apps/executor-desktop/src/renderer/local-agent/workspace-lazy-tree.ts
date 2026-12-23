/**
 * R29 文件树懒加载的 renderer 侧纯逻辑、目录缓存模型与当前树宿主登记。
 *
 * 设计取舍：
 * - 默认（bridge 有 listWorkspaceDir）只拉根目录，展开某目录才拉它的直接子项；
 *   已加载目录的条目常驻缓存，折叠不清缓存，重展开零 IPC。
 * - 搜索词 / 仅变更需要全量才能正确命中未加载目录 ⇒ 树通过宿主通知 hook 走
 *   `listWorkspaceFiles` 全量回退；清空后回到懒加载缓存（展开态/滚动不受影响）。
 * - watcher 事件只重取「已加载目录」；全量回退态才重取全量列表。
 * - R31：全量回退按来源 key 聚合（树内筛选 / Inspector 外层仅变更），带 loading/error
 *   状态；失败后不自动重试，显式 refresh（手动刷新 / 重试按钮）才重试。
 * - 本模块不 import React / electron；类型 import 在转译后被擦除，selftest 可裸跑。
 */
import type { WorkspaceDirEntry, WorkspaceDirListing, WorkspaceFileEntry } from './types';

export interface LazyWorkspaceTreeHost {
  /** true = 懒加载模式（树默认折叠、展开触发按目录加载）；false = 全量回退 / 旧桥。 */
  isLazy(): boolean;
  /** 用户展开目录：未加载 / 失败都重试。 */
  requestDir(relDir: string): void;
  /** 渲染后补齐展开态（已加载 / 在途 / 失败都 no-op，避免失败目录无限重试）。 */
  ensureDirLoaded(relDir: string): void;
  /** 搜索 / 仅变更需要全量列表；source 区分来源，按来源 key 聚合（任一来源为 true 即需要）。 */
  setFullListNeeded(needed: boolean, source?: string): void;
}

let activeHost: LazyWorkspaceTreeHost | null = null;

export function setActiveLazyTreeHost(host: LazyWorkspaceTreeHost | null): void {
  activeHost = host;
}

/** 仅当登记的正是该宿主才清除，避免旧 hook 卸载时误清新宿主。 */
export function clearActiveLazyTreeHost(host: LazyWorkspaceTreeHost): void {
  if (activeHost === host) activeHost = null;
}

export function getActiveLazyTreeHost(): LazyWorkspaceTreeHost | null {
  return activeHost;
}

/** R31：全量回退需求来源 key（同一来源重复登记不会重复触发；全部来源清零才退出）。 */
export const LAZY_TREE_DEMAND_TREE_FILTER = 'tree-filter';
export const LAZY_TREE_DEMAND_INSPECTOR_CHANGED = 'inspector-changed';

/**
 * R31：登记某个来源是否需要全量列表。外层「仅本次改动」与树内搜索/仅看变更共用
 * 这一入口，避免只过滤已加载的懒加载条目而漏掉未加载目录里的命中。
 */
export function setLazyTreeFullListDemand(source: string, needed: boolean): void {
  const host = activeHost;
  if (!host) return;
  host.setFullListNeeded(needed === true, source);
}

/**
 * R31：全量回退 loading/error 期间 FilesTreePanel 会卸载文件树；按宿主作用域记住
 * 树内本地筛选态（仅看变更 / 展开覆盖），重挂后恢复，避免状态归零把全量需求又关掉。
 */
export interface LazyTreeFilterState {
  onlyChanged: boolean;
  dirOverrides: Record<string, boolean>;
}
const treeFilterStates = new WeakMap<LazyWorkspaceTreeHost, LazyTreeFilterState>();

export function readLazyTreeFilterState(host: LazyWorkspaceTreeHost | null): LazyTreeFilterState | undefined {
  return host ? treeFilterStates.get(host) : undefined;
}

export function rememberLazyTreeFilterState(
  host: LazyWorkspaceTreeHost | null,
  patch: Partial<LazyTreeFilterState>,
): void {
  if (!host) return;
  const prev = treeFilterStates.get(host);
  treeFilterStates.set(host, {
    onlyChanged: prev?.onlyChanged === true,
    dirOverrides: prev?.dirOverrides ?? {},
    ...patch,
  });
}

/**
 * 只输出从根目录可达的已加载目录条目：父目录被隐藏 / 删除后，旧子目录缓存
 * 不会再以孤儿路径出现在树里。按 path 去重 + 稳定排序。
 */
export function flattenLazyWorkspaceDirs(
  dirs: Readonly<Record<string, readonly WorkspaceDirEntry[]>>,
): WorkspaceFileEntry[] {
  const out: WorkspaceFileEntry[] = [];
  const seen = new Set<string>();
  const queue: string[] = [''];
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const list = Array.isArray(dirs[queue[cursor]]) ? dirs[queue[cursor]] : [];
    for (const entry of list) {
      if (!entry || typeof entry.path !== 'string' || !entry.path || seen.has(entry.path)) continue;
      seen.add(entry.path);
      const item: WorkspaceFileEntry = { path: entry.path, type: entry.type === 'dir' ? 'dir' : 'file' };
      if (item.type === 'file' && typeof entry.size === 'number' && Number.isFinite(entry.size)) {
        item.size = entry.size;
      }
      out.push(item);
      if (item.type === 'dir' && Object.prototype.hasOwnProperty.call(dirs, entry.path)) {
        queue.push(entry.path);
      }
    }
  }
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return out;
}

export interface DirAliasNode {
  type: string;
  path: string;
  /** 合并行的显示名（含 `/` 表示由多条目录链合并而来）；缺省时不产生别名。 */
  name?: string;
  children?: readonly DirAliasNode[];
}

/**
 * R21 单子目录链合并后，行 path 是最深目录真实路径、name 是「父/子」显示名；
 * 由合并行的 name 段数反推被合并的中间目录 path（如 src/core/utils 的 name 有
 * 3 段 ⇒ 别名 src、src/core → src/core/utils），让懒加载前记录的展开态（如
 * src=true）在加载出唯一子目录 core 后仍能命中合并行 src/core。
 */
export function collectDirChainAliases(nodes: readonly DirAliasNode[]): Map<string, string> {
  const out = new Map<string, string>();
  const visit = (list: readonly DirAliasNode[]): void => {
    for (const node of list) {
      if (!node || node.type !== 'dir' || typeof node.path !== 'string') continue;
      if (typeof node.name === 'string' && node.name.includes('/')) {
        const pathParts = node.path.split('/').filter(Boolean);
        const nameParts = node.name.split('/').filter(Boolean);
        if (nameParts.length > 1 && nameParts.length <= pathParts.length) {
          for (let count = pathParts.length - nameParts.length + 1; count < pathParts.length; count += 1) {
            out.set(pathParts.slice(0, count).join('/'), node.path);
          }
        }
      }
      if (Array.isArray(node.children)) visit(node.children);
    }
  };
  visit(nodes);
  return out;
}

/**
 * 展开判定：显式 override > 别名来源 override（取最深来源）> 默认值。
 * 默认值：过滤态（搜索 / 仅变更）全展开；懒加载模式默认折叠；旧全量模式 depth<2 展开。
 */
export function isDirExpandedWithAliases(
  overrides: Record<string, boolean>,
  dirPath: string,
  depth: number,
  filtering: boolean,
  lazyMode: boolean,
  aliases: ReadonlyMap<string, string>,
): boolean {
  if (Object.prototype.hasOwnProperty.call(overrides, dirPath)) return overrides[dirPath] === true;
  let aliasValue: boolean | undefined;
  let aliasFromLength = -1;
  for (const [from, to] of aliases) {
    if (to !== dirPath || from.length <= aliasFromLength) continue;
    if (!Object.prototype.hasOwnProperty.call(overrides, from)) continue;
    aliasValue = overrides[from] === true;
    aliasFromLength = from.length;
  }
  if (aliasValue !== undefined) return aliasValue;
  return filtering ? true : !lazyMode && depth < 2;
}

/**
 * R29：懒加载下未加载目录里仍可能有变更文件（git entries / steps changedPaths）。
 * 用路径前缀为这些目录补聚合状态与变更计数；已作为条目加载的文件不重复计。
 */
export function collectUnloadedDirStatuses(
  entryPaths: ReadonlySet<string>,
  changedPaths: readonly string[],
  gitStatusByPath: ReadonlyMap<string, string>,
  knownDirPaths?: ReadonlySet<string>,
): Map<string, { statuses: string[]; count: number }> {
  const pathStatus = new Map<string, string>();
  for (const path of changedPaths) {
    if (typeof path === 'string' && path && !entryPaths.has(path)) pathStatus.set(path, 'M');
  }
  for (const [path, code] of gitStatusByPath) {
    if (!path || entryPaths.has(path) || typeof code !== 'string') continue;
    pathStatus.set(path, code);
  }
  const out = new Map<string, { statuses: string[]; count: number }>();
  for (const [path, code] of pathStatus) {
    const parts = path.split('/').filter(Boolean);
    let target = '';
    for (let i = parts.length - 1; i >= 1; i -= 1) {
      const dir = parts.slice(0, i).join('/');
      if (!knownDirPaths || knownDirPaths.has(dir)) { target = dir; break; }
    }
    if (!target) continue;
    let bucket = out.get(target);
    if (!bucket) {
      bucket = { statuses: [], count: 0 };
      out.set(target, bucket);
    }
    bucket.statuses.push(code);
    bucket.count += 1;
  }
  return out;
}

export interface LazyWorkspaceSnapshot {
  entries: WorkspaceFileEntry[];
  fullMode: boolean;
  loading: boolean;
  truncated: boolean;
  total: number;
  shown: number;
  error: string | null;
}

export interface LazyWorkspaceTreeDeps {
  listDir(relDir: string): Promise<WorkspaceDirListing>;
  listAll(): Promise<{ entries: WorkspaceFileEntry[]; truncated: boolean; total: number }>;
  onUpdate(): void;
  describeError?(err: unknown): string;
}

interface DirMeta {
  total: number;
  truncated: boolean;
}

/**
 * 目录缓存 + 全量回退状态机（不依赖 React）。hook 只负责建/销毁实例并订阅
 * onUpdate；所有请求带会话序号，切会话 dispose 后迟到响应一律丢弃。
 */
export class LazyWorkspaceTreeModel {
  private dirs: Record<string, WorkspaceDirEntry[]> = {};
  private metas: Record<string, DirMeta> = {};
  private loaded = new Set<string>();
  private failed = new Set<string>();
  private inflight = new Map<string, Promise<void>>();
  private seq = 0;
  private disposed = false;
  private fullNeeded = false;
  private fullReady = false;
  private fullFiles: WorkspaceFileEntry[] = [];
  private fullTotal = 0;
  private fullTruncated = false;
  private fullPromise: Promise<void> | null = null;
  private fullLoading = false;
  private fullError: string | null = null;
  private reloadPromise: Promise<void> | null = null;
  private initialLoading = false;
  private error: string | null = null;
  private cached: LazyWorkspaceSnapshot | null = null;

  constructor(private readonly deps: LazyWorkspaceTreeDeps) {}

  private describe(err: unknown): string {
    if (this.deps.describeError) return this.deps.describeError(err);
    return err instanceof Error ? err.message : String(err ?? '');
  }

  private notify(): void {
    this.cached = null;
    this.deps.onUpdate();
  }

  getSnapshot(): LazyWorkspaceSnapshot {
    if (this.cached) return this.cached;
    if (this.fullNeeded) {
      this.cached = {
        entries: this.fullFiles,
        fullMode: true,
        loading: this.initialLoading || (this.fullLoading && !this.fullReady),
        truncated: this.fullTruncated,
        total: this.fullTotal,
        shown: this.fullFiles.length,
        error: this.fullError,
      };
      return this.cached;
    }
    const entries = flattenLazyWorkspaceDirs(this.dirs);
    let total = 0;
    let truncated = false;
    for (const key of this.loaded) {
      const meta = this.metas[key];
      if (!meta) continue;
      total += meta.total;
      if (meta.truncated) truncated = true;
    }
    this.cached = {
      entries,
      fullMode: false,
      loading: this.initialLoading,
      truncated,
      total: Math.max(total, entries.length),
      shown: entries.length,
      error: this.error,
    };
    return this.cached;
  }

  getLoadedDirs(): string[] {
    return Array.from(this.loaded);
  }

  async init(): Promise<void> {
    if (this.disposed) return;
    this.initialLoading = true;
    this.error = null;
    this.notify();
    await this.requestDir('', true);
    if (this.disposed) return;
    this.initialLoading = false;
    this.notify();
  }

  requestDir(relDir: string, force = false): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const existing = this.inflight.get(relDir);
    if (existing) return existing;
    if (!force && (this.loaded.has(relDir) || this.failed.has(relDir))) return Promise.resolve();
    if (force) this.failed.delete(relDir);
    const seq = this.seq;
    const task = (async () => {
      try {
        const listing = await this.deps.listDir(relDir);
        if (this.disposed || seq !== this.seq) return;
        this.dirs = { ...this.dirs, [relDir]: Array.isArray(listing.entries) ? listing.entries : [] };
        this.metas = { ...this.metas, [relDir]: { total: listing.total, truncated: listing.truncated === true } };
        this.loaded.add(relDir);
        this.failed.delete(relDir);
        if (relDir === '') this.error = null;
      } catch (err) {
        if (this.disposed || seq !== this.seq) return;
        this.failed.add(relDir);
        if (relDir === '') this.error = this.describe(err);
      } finally {
        if (seq === this.seq) {
          this.inflight.delete(relDir);
          this.notify();
        }
      }
    })();
    this.inflight.set(relDir, task);
    this.notify();
    return task;
  }

  ensureDirLoaded(relDir: string): Promise<void> {
    return this.requestDir(relDir, false);
  }

  async setFullNeeded(needed: boolean): Promise<void> {
    if (this.disposed) return;
    const next = needed === true;
    if (this.fullNeeded === next) return;
    this.fullNeeded = next;
    if (!next) {
      this.fullReady = false;
      this.fullError = null;
      this.fullLoading = false;
    }
    this.notify();
    if (next) await this.loadFull(false);
    else await this.reloadLoaded();
  }

  private async loadFull(force: boolean): Promise<void> {
    if (this.disposed) return;
    if (this.fullReady && !force) return;
    if (this.fullPromise) {
      await this.fullPromise;
      if (this.disposed) return;
      if (!this.fullNeeded) return;
      if (!force) return;
      if (this.fullReady) return;
    }
    if (!this.fullNeeded) return;
    // 失败后不自动重试：只有显式 refresh（force=true）才重新拉取全量。
    if (!force && this.fullError !== null) return;
    const seq = this.seq;
    this.fullLoading = true;
    this.fullError = null;
    this.notify();
    const task = (async () => {
      try {
        const result = await this.deps.listAll();
        if (this.disposed || seq !== this.seq || !this.fullNeeded) return;
        this.fullFiles = Array.isArray(result.entries) ? result.entries : [];
        this.fullTotal = typeof result.total === 'number' && Number.isFinite(result.total)
          ? Math.max(0, Math.trunc(result.total))
          : this.fullFiles.length;
        this.fullTruncated = result.truncated === true;
        this.fullReady = true;
        this.fullError = null;
      } catch (err) {
        if (this.disposed || seq !== this.seq || !this.fullNeeded) return;
        this.fullReady = false;
        this.fullError = this.describe(err) || 'list failed';
      } finally {
        if (!this.disposed && seq === this.seq && this.fullNeeded) {
          this.fullLoading = false;
          this.notify();
        }
      }
    })();
    this.fullPromise = task;
    await task;
    if (this.fullPromise === task) this.fullPromise = null;
  }

  /** R31：auto=true 的自动刷新在失败后不自动重试；手动刷新（默认）允许重试。 */
  refresh(options?: { auto?: boolean }): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.fullNeeded) {
      if (options?.auto === true && (this.fullError !== null || this.fullPromise !== null)) {
        return Promise.resolve();
      }
      return this.loadFull(true);
    }
    return this.reloadLoaded();
  }

  /** watcher / 刷新 / 退出全量回退：只重取已加载目录（不全量递归）。 */
  reloadLoaded(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.reloadPromise) return this.reloadPromise;
    const seq = this.seq;
    const keys = Array.from(this.loaded);
    if (keys.length === 0) return this.requestDir('', true);
    const task = (async () => {
      await Promise.all(keys.map(async (key) => {
        try {
          const listing = await this.deps.listDir(key);
          if (this.disposed || seq !== this.seq) return;
          this.dirs = { ...this.dirs, [key]: Array.isArray(listing.entries) ? listing.entries : [] };
          this.metas = { ...this.metas, [key]: { total: listing.total, truncated: listing.truncated === true } };
          this.failed.delete(key);
          if (key === '') this.error = null;
        } catch (err) {
          if (this.disposed || seq !== this.seq) return;
          if (key === '') {
            this.error = this.describe(err);
          } else {
            this.loaded.delete(key);
            const nextDirs = { ...this.dirs };
            delete nextDirs[key];
            this.dirs = nextDirs;
            const nextMetas = { ...this.metas };
            delete nextMetas[key];
            this.metas = nextMetas;
          }
        }
        if (seq === this.seq) this.notify();
      }));
    })();
    this.reloadPromise = task;
    void task.finally(() => {
      if (this.reloadPromise === task) this.reloadPromise = null;
    });
    return task;
  }

  /** 隐藏开关切换：按新口径重取根 + 所有已加载目录，成功后原子换缓存。 */
  async reloadAll(): Promise<void> {
    if (this.disposed) return;
    const seq = this.seq + 1;
    this.seq = seq;
    this.inflight.clear();
    this.failed.clear();
    this.reloadPromise = null;
    this.fullReady = false;
    this.fullError = null;
    this.fullLoading = false;
    const keys = Array.from(new Set(['', ...this.loaded]));
    const results = await Promise.all(keys.map(async (key) => {
      try {
        return { key, listing: await this.deps.listDir(key) as WorkspaceDirListing | null };
      } catch (err) {
        return { key, listing: null, error: err };
      }
    }));
    if (this.disposed || this.seq !== seq) return;
    const root = results.find((item) => item.key === '');
    if (!root || root.listing === null) {
      this.error = this.describe(root?.error ?? new Error('list failed'));
      this.notify();
      return;
    }
    const nextDirs: Record<string, WorkspaceDirEntry[]> = {};
    const nextMetas: Record<string, DirMeta> = {};
    const nextLoaded = new Set<string>();
    for (const item of results) {
      if (item.listing === null) continue;
      nextDirs[item.key] = Array.isArray(item.listing.entries) ? item.listing.entries : [];
      nextMetas[item.key] = { total: item.listing.total, truncated: item.listing.truncated === true };
      nextLoaded.add(item.key);
    }
    this.dirs = nextDirs;
    this.metas = nextMetas;
    this.loaded = nextLoaded;
    this.error = null;
    this.notify();
    if (this.fullNeeded) await this.loadFull(true);
  }

  dispose(): void {
    this.disposed = true;
    this.seq += 1;
    this.inflight.clear();
    this.reloadPromise = null;
    this.fullPromise = null;
    this.cached = null;
  }
}
