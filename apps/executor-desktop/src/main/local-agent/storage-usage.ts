/**
 * R31 refs（本地数据占用扫描 + 安全清理）：纯 Node helper，零 Electron 依赖。
 *
 * 路径事实源（逐一对齐现有写入方，不新造目录）：
 *  - userData 根：ConfigStore.configFilePath() 的 dirname（app.getPath('userData')）；
 *  - config.json：ConfigStore；settings-resources.json：settings-resources.ts 的 user 目标；
 *  - local-agent/trusted-roots.json：ipc.ts 的工作区信任登记簿；
 *  - local-agent/workspace-approval-rules.json + local-agent/workspace-rules/：LocalSessionStore；
 *  - local-agent/sessions：LocalSessionStore.getSessionsDir()；
 *  - logs：logger.ts（<userData>/logs）；
 *  - interpreters：uv-paths.ts（<userData>/interpreters，可由 uvPythonInstallDir 覆盖）；
 *  - runtime：runtime-downloader.ts（<userData>/runtime）；
 *  - tasks：ConfigStore 的 workDir 默认值（<userData>/tasks，可被 config.workDir 覆盖）；
 *  - caches：Electron/Chromium 在 userData 根下真实生成的缓存目录（Cache / Code Cache /
 *    GPUCache / DawnGraphiteCache / DawnWebGPUCache / GPUPersistentCache），以及 uv 下载缓存
 *    （executor-node 把 UV_CACHE_DIR 指到 <解释器池>/.cache；.uv-cache 是旧布局）。
 *
 * 安全纪律：
 *  - scan 只读：lstat + readdir，不跟随符号链接，不写盘、不建目录；
 *  - 遍历有深度/条目上限，触顶置 truncated=true（返回部分和，不抛）；
 *  - clean 只清「明确的缓存目录」的内容，永不触碰 sessions / config / logs / 解释器本体 /
 *    runtime / tasks；候选必须是允许根的严格子路径，路径组件含符号链接或 realpath 逃出
 *    允许根一律拒绝；删除时逐条 lstat，符号链接只跳过、不跟随、不删除；
 *  - 返回值不含绝对路径（只有类别与相对 id），可直接投影给 renderer。
 */
import { promises as fsp } from 'node:fs';
import * as path from 'node:path';

export const STORAGE_USAGE_CATEGORIES = [
  'config',
  'sessions',
  'logs',
  'caches',
  'interpreters',
  'runtime',
  'tasks',
] as const;

export type StorageUsageCategory = (typeof STORAGE_USAGE_CATEGORIES)[number];

/** Electron/Chromium 在 userData 根下生成的缓存目录名（纯缓存，可重建）。 */
export const CHROMIUM_CACHE_DIR_NAMES = [
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'GPUPersistentCache',
] as const;

/** executor-node 的 UV_CACHE_DIR（<解释器池>/.cache；.uv-cache 是旧部署位置）。 */
export const UV_CACHE_DIR_NAMES = ['.cache', '.uv-cache'] as const;

/** 可清理的类别（只有 caches；其余类别只读统计）。 */
export const CLEANABLE_STORAGE_CATEGORIES: readonly StorageUsageCategory[] = ['caches'];

/** clean 的固定策略标识（UI 文案由 renderer i18n 映射）。 */
export const LOCAL_STORAGE_CLEAN_POLICY = 'explicit-cache-dirs-only' as const;

export const DEFAULT_STORAGE_USAGE_LIMITS = { maxDepth: 16, maxEntries: 50_000 } as const;

export interface StorageUsageLimits {
  maxDepth: number;
  maxEntries: number;
}

/** helper 用到的最小 fs 面（默认 node:fs/promises；selftest 可注入失败）。 */
export interface StorageUsageFsEntry {
  name: string;
  isSymbolicLink(): boolean;
  isDirectory(): boolean;
  isFile(): boolean;
}

export interface StorageUsageFsStat {
  size: number;
  isSymbolicLink(): boolean;
  isDirectory(): boolean;
  isFile(): boolean;
}

export interface StorageUsageFs {
  lstat(target: string): Promise<StorageUsageFsStat>;
  readdir(target: string): Promise<StorageUsageFsEntry[]>;
  realpath(target: string): Promise<string>;
  unlink(target: string): Promise<void>;
  rmdir(target: string): Promise<void>;
}

const defaultFs: StorageUsageFs = {
  lstat: (target) => fsp.lstat(target),
  readdir: (target) => fsp.readdir(target, { withFileTypes: true }),
  realpath: (target) => fsp.realpath(target),
  unlink: (target) => fsp.unlink(target),
  rmdir: (target) => fsp.rmdir(target),
};

export interface StorageUsageDeps {
  /** Electron `app.getPath('userData')`（生产由 ConfigStore.configFilePath() 的 dirname 派生）。 */
  userDataDir: string;
  /** 可选：config.workDir；缺省 `<userDataDir>/tasks`（ConfigStore 默认值）。只读统计。 */
  workDir?: string;
  /** 可选：解释器池根（resolveInterpretersDir(config.uvPythonInstallDir, userDataDir)）；缺省 `<userDataDir>/interpreters`。 */
  interpretersDir?: string;
  /** 可选：运行时下载根（runtime-downloader）；缺省 `<userDataDir>/runtime`。 */
  runtimeDir?: string;
  /** 可选：额外明确声明的缓存目录（绝对路径；只读扫描始终计入，清理仍需在 allowedRoots 内）。 */
  extraCacheDirs?: readonly string[];
  /** 可选：允许清理的额外根（绝对路径）；userDataDir 恒为允许根。 */
  allowedRoots?: readonly string[];
  /** 可选：遍历上限（默认 DEFAULT_STORAGE_USAGE_LIMITS）。 */
  limits?: Partial<StorageUsageLimits>;
  /** 可选：注入最小 fs 面（测试用）。 */
  fs?: StorageUsageFs;
}

export interface StorageUsageCategoryUsage {
  category: StorageUsageCategory;
  bytes: number;
  files: number;
  truncated: boolean;
}

export interface LocalStorageUsage {
  categories: StorageUsageCategoryUsage[];
  totalBytes: number;
  truncated: boolean;
  scannedEntries: number;
  limits: StorageUsageLimits;
}

export interface CleanedCacheItem {
  /** 相对允许根的稳定 id（不返回绝对路径），如 `Cache` / `interpreters/.cache`。 */
  id: string;
  bytes: number;
  files: number;
}

export interface LocalStorageCleanResult {
  removedBytes: number;
  items: CleanedCacheItem[];
  /** 候选缓存根被 containment / 符号链接检查拒绝或不是目录的数量（缺失目录不计）。 */
  skippedItems: number;
  /** 处理过程中出现失败的候选缓存根数量（部分失败也计入）。 */
  failedItems: number;
  /** 删除失败的单个文件/目录条目数。 */
  failedEntries: number;
  /** 被跳过的符号链接/特殊条目数（不跟随、不删除）。 */
  skippedEntries: number;
  /** 命中遍历上限提前停止（只删了一部分）。 */
  truncated: boolean;
  policy: typeof LOCAL_STORAGE_CLEAN_POLICY;
}

interface ResolvedLayout {
  userDataDir: string;
  configTargets: string[];
  sessionsTarget: string;
  logsTarget: string;
  cacheTargets: string[];
  interpretersDir: string;
  runtimeDir: string;
  tasksDir: string;
  allowedRoots: string[];
}

function absolutePath(raw: unknown, code: string): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.includes('\0') || !path.isAbsolute(raw)) {
    throw new Error(code);
  }
  return path.resolve(raw);
}

function optionalPath(raw: unknown, fallback: string, code: string): string {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === 'string' && !raw.trim()) return fallback;
  return absolutePath(raw, code);
}

function resolveLayout(deps: StorageUsageDeps): ResolvedLayout {
  const userDataDir = absolutePath(deps.userDataDir, 'storage_usage_invalid_user_data_dir');
  if (path.parse(userDataDir).root === userDataDir) {
    throw new Error('storage_usage_invalid_user_data_dir');
  }
  const interpretersDir = optionalPath(
    deps.interpretersDir,
    path.join(userDataDir, 'interpreters'),
    'storage_usage_invalid_interpreters_dir',
  );
  const runtimeDir = optionalPath(
    deps.runtimeDir,
    path.join(userDataDir, 'runtime'),
    'storage_usage_invalid_runtime_dir',
  );
  const tasksDir = optionalPath(
    deps.workDir,
    path.join(userDataDir, 'tasks'),
    'storage_usage_invalid_work_dir',
  );

  const cacheTargets: string[] = [];
  const seenCache = new Set<string>();
  const addCache = (target: string): void => {
    const resolved = path.resolve(target);
    if (seenCache.has(resolved)) return;
    seenCache.add(resolved);
    cacheTargets.push(resolved);
  };
  for (const name of CHROMIUM_CACHE_DIR_NAMES) addCache(path.join(userDataDir, name));
  for (const name of UV_CACHE_DIR_NAMES) addCache(path.join(interpretersDir, name));
  for (const raw of Array.isArray(deps.extraCacheDirs) ? deps.extraCacheDirs : []) {
    if (typeof raw !== 'string' || !raw.trim() || raw.includes('\0') || !path.isAbsolute(raw)) continue;
    addCache(raw);
  }

  const allowedRoots: string[] = [];
  const seenRoot = new Set<string>();
  const addRoot = (target: string): void => {
    const resolved = path.resolve(target);
    if (seenRoot.has(resolved)) return;
    seenRoot.add(resolved);
    allowedRoots.push(resolved);
  };
  addRoot(userDataDir);
  for (const raw of Array.isArray(deps.allowedRoots) ? deps.allowedRoots : []) {
    if (typeof raw !== 'string' || !raw.trim() || raw.includes('\0') || !path.isAbsolute(raw)) continue;
    addRoot(raw);
  }

  return {
    userDataDir,
    configTargets: [
      path.join(userDataDir, 'config.json'),
      path.join(userDataDir, 'settings-resources.json'),
      path.join(userDataDir, 'local-agent', 'trusted-roots.json'),
      path.join(userDataDir, 'local-agent', 'workspace-approval-rules.json'),
      path.join(userDataDir, 'local-agent', 'workspace-rules'),
    ],
    sessionsTarget: path.join(userDataDir, 'local-agent', 'sessions'),
    logsTarget: path.join(userDataDir, 'logs'),
    cacheTargets,
    interpretersDir,
    runtimeDir,
    tasksDir,
    allowedRoots,
  };
}

function resolveLimits(input: Partial<StorageUsageLimits> | undefined): StorageUsageLimits {
  const maxDepth = input && typeof input.maxDepth === 'number'
    && Number.isInteger(input.maxDepth) && input.maxDepth >= 0
    ? input.maxDepth
    : DEFAULT_STORAGE_USAGE_LIMITS.maxDepth;
  const maxEntries = input && typeof input.maxEntries === 'number'
    && Number.isInteger(input.maxEntries) && input.maxEntries > 0
    ? input.maxEntries
    : DEFAULT_STORAGE_USAGE_LIMITS.maxEntries;
  return { maxDepth, maxEntries };
}

interface ScanBudget {
  remaining: number;
  entries: number;
}

interface WalkStats {
  bytes: number;
  files: number;
  truncated: boolean;
}

async function scanPath(
  fs: StorageUsageFs,
  target: string,
  depth: number,
  limits: StorageUsageLimits,
  budget: ScanBudget,
  skip: ReadonlySet<string>,
): Promise<WalkStats> {
  if (budget.remaining <= 0) return { bytes: 0, files: 0, truncated: true };  // mutation-residue-ok: 预算或深度耗尽早退：truncated=true 表示扫描被截断，语义正确
  budget.remaining -= 1;
  budget.entries += 1;
  let st: StorageUsageFsStat;
  try {
    st = await fs.lstat(target);
  } catch {
    return { bytes: 0, files: 0, truncated: false };  // mutation-residue-ok: 扫描早退默认值：零字节零文件且未截断，非派生钉常量
  }
  if (st.isSymbolicLink()) return { bytes: 0, files: 0, truncated: false };  // mutation-residue-ok: 扫描早退默认值：零字节零文件且未截断，非派生钉常量
  if (st.isFile()) return { bytes: st.size, files: 1, truncated: false };  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
  if (!st.isDirectory()) return { bytes: 0, files: 0, truncated: false };  // mutation-residue-ok: 扫描早退默认值：零字节零文件且未截断，非派生钉常量
  if (depth >= limits.maxDepth) return { bytes: 0, files: 0, truncated: true };  // mutation-residue-ok: 预算或深度耗尽早退：truncated=true 表示扫描被截断，语义正确
  let entries: StorageUsageFsEntry[];
  try {
    entries = await fs.readdir(target);
  } catch {
    return { bytes: 0, files: 0, truncated: false };  // mutation-residue-ok: 扫描早退默认值：零字节零文件且未截断，非派生钉常量
  }
  let bytes = 0;
  let files = 0;
  let truncated = false;
  for (const entry of entries) {
    if (budget.remaining <= 0) {
      truncated = true;
      break;
    }
    const child = path.join(target, entry.name);
    if (skip.has(path.resolve(child))) continue;
    const childStats = await scanPath(fs, child, depth + 1, limits, budget, skip);
    bytes += childStats.bytes;
    files += childStats.files;
    if (childStats.truncated) truncated = true;
  }
  return { bytes, files, truncated };
}

/** 只读扫描：按类别返回字节数/文件数；缺失目录为 0，不抛、不写盘。 */
export async function scanLocalStorageUsage(deps: StorageUsageDeps): Promise<LocalStorageUsage> {
  if (!deps || typeof deps !== 'object') throw new Error('storage_usage_invalid_deps');
  const layout = resolveLayout(deps);
  const limits = resolveLimits(deps.limits);
  const fs = deps.fs ?? defaultFs;
  const budget: ScanBudget = { remaining: limits.maxEntries, entries: 0 };
  const skip = new Set(layout.cacheTargets);

  const stats: Record<StorageUsageCategory, WalkStats> = {
    config: { bytes: 0, files: 0, truncated: false },  // mutation-residue-ok: 扫描早退默认值：零字节零文件且未截断，非派生钉常量
    sessions: { bytes: 0, files: 0, truncated: false },  // mutation-residue-ok: 扫描早退默认值：零字节零文件且未截断，非派生钉常量
    logs: { bytes: 0, files: 0, truncated: false },  // mutation-residue-ok: 扫描早退默认值：零字节零文件且未截断，非派生钉常量
    caches: { bytes: 0, files: 0, truncated: false },  // mutation-residue-ok: 扫描早退默认值：零字节零文件且未截断，非派生钉常量
    interpreters: { bytes: 0, files: 0, truncated: false },  // mutation-residue-ok: 扫描早退默认值：零字节零文件且未截断，非派生钉常量
    runtime: { bytes: 0, files: 0, truncated: false },  // mutation-residue-ok: 扫描早退默认值：零字节零文件且未截断，非派生钉常量
    tasks: { bytes: 0, files: 0, truncated: false },  // mutation-residue-ok: 扫描早退默认值：零字节零文件且未截断，非派生钉常量
  };
  const merge = (category: StorageUsageCategory, part: WalkStats): void => {
    const total = stats[category];
    total.bytes += part.bytes;
    total.files += part.files;
    total.truncated = total.truncated || part.truncated;
  };

  for (const target of layout.configTargets) {
    merge('config', await scanPath(fs, target, 0, limits, budget, skip));
  }
  merge('sessions', await scanPath(fs, layout.sessionsTarget, 0, limits, budget, skip));
  merge('logs', await scanPath(fs, layout.logsTarget, 0, limits, budget, skip));
  for (const target of layout.cacheTargets) {
    merge('caches', await scanPath(fs, target, 0, limits, budget, skip));
  }
  merge('interpreters', await scanPath(fs, layout.interpretersDir, 0, limits, budget, skip));
  merge('runtime', await scanPath(fs, layout.runtimeDir, 0, limits, budget, skip));
  merge('tasks', await scanPath(fs, layout.tasksDir, 0, limits, budget, skip));

  const categories: StorageUsageCategoryUsage[] = STORAGE_USAGE_CATEGORIES.map((category) => ({
    category,
    bytes: stats[category].bytes,
    files: stats[category].files,
    truncated: stats[category].truncated,
  }));
  return {
    categories,
    totalBytes: categories.reduce((sum, item) => sum + item.bytes, 0),
    truncated: categories.some((item) => item.truncated),
    scannedEntries: budget.entries,
    limits,
  };
}

interface CleanBudget {
  remaining: number;
}

interface CleanAccumulator {
  bytes: number;
  files: number;
  failedEntries: number;
  skippedEntries: number;
  truncated: boolean;
}

type TargetVerdict =
  | { kind: 'missing' }
  | { kind: 'rejected' }
  | { kind: 'ok'; root: string; realTarget: string };

function isStrictlyInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function errnoCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object' || !('code' in err)) return undefined;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function isNotFound(err: unknown): boolean {
  const code = errnoCode(err);
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** 从 root 到 candidate 的路径组件中是否有符号链接（root 本身不算；root 是可信入参）。 */
async function hasSymlinkComponent(
  fs: StorageUsageFs,
  root: string,
  candidate: string,
): Promise<boolean> {
  const rel = path.relative(root, candidate);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return true;
  let current = root;
  for (const part of rel.split(path.sep)) {
    if (!part) continue;
    current = path.join(current, part);
    let st: StorageUsageFsStat;
    try {
      st = await fs.lstat(current);
    } catch {
      return true;
    }
    if (st.isSymbolicLink()) return true;
  }
  return false;
}

async function inspectCacheTarget(
  fs: StorageUsageFs,
  candidate: string,
  allowedRoots: readonly string[],
): Promise<TargetVerdict> {
  const lexicalRoots = allowedRoots
    .filter((root) => isStrictlyInside(root, candidate))
    .sort((a, b) => a.length - b.length);
  if (lexicalRoots.length === 0) return { kind: 'rejected' };
  let st: StorageUsageFsStat;
  try {
    st = await fs.lstat(candidate);
  } catch (err) {
    return isNotFound(err) ? { kind: 'missing' } : { kind: 'rejected' };
  }
  if (st.isSymbolicLink() || !st.isDirectory()) return { kind: 'rejected' };
  let realTarget: string;
  try {
    realTarget = await fs.realpath(candidate);
  } catch {
    return { kind: 'rejected' };
  }
  for (const root of lexicalRoots) {
    try {
      const realRoot = await fs.realpath(root);
      if (!isStrictlyInside(realRoot, realTarget)) continue;
      if (await hasSymlinkComponent(fs, root, candidate)) continue;
      return { kind: 'ok', root, realTarget };
    } catch {
      /* 试下一个允许根 */
    }
  }
  return { kind: 'rejected' };
}

async function cleanDirectoryContents(
  fs: StorageUsageFs,
  dir: string,
  realTarget: string,
  depth: number,
  limits: StorageUsageLimits,
  budget: CleanBudget,
  acc: CleanAccumulator,
): Promise<void> {
  if (depth >= limits.maxDepth) {
    acc.truncated = true;
    return;
  }
  let entries: StorageUsageFsEntry[];
  try {
    entries = await fs.readdir(dir);
  } catch (err) {
    if (!isNotFound(err)) acc.failedEntries += 1;
    return;
  }
  for (const entry of entries) {
    if (budget.remaining <= 0) {
      acc.truncated = true;
      return;
    }
    budget.remaining -= 1;
    const child = path.join(dir, entry.name);
    let st: StorageUsageFsStat;
    try {
      st = await fs.lstat(child);
    } catch (err) {
      if (!isNotFound(err)) acc.failedEntries += 1;
      continue;
    }
    if (st.isSymbolicLink()) {
      acc.skippedEntries += 1;
      continue;
    }
    if (st.isDirectory()) {
      let realChild: string;
      try {
        realChild = await fs.realpath(child);
      } catch (err) {
        if (!isNotFound(err)) acc.failedEntries += 1;
        continue;
      }
      if (!isStrictlyInside(realTarget, realChild)) {
        acc.skippedEntries += 1;
        continue;
      }
      await cleanDirectoryContents(fs, child, realTarget, depth + 1, limits, budget, acc);
      try {
        await fs.rmdir(child);
      } catch (err) {
        const code = errnoCode(err);
        if (code !== 'ENOTEMPTY' && code !== 'EEXIST' && code !== 'ENOENT') acc.failedEntries += 1;
      }
      continue;
    }
    if (st.isFile()) {
      const size = st.size;
      try {
        await fs.unlink(child);
        acc.bytes += size;
        acc.files += 1;
      } catch (err) {
        if (!isNotFound(err)) acc.failedEntries += 1;
      }
      continue;
    }
    acc.skippedEntries += 1;
  }
}

function cacheItemId(candidate: string, allowedRoots: readonly string[]): string {
  let best: string | null = null;
  for (const root of allowedRoots) {
    if (!isStrictlyInside(root, candidate)) continue;
    const label = path.relative(root, candidate).split(path.sep).join('/');
    if (best === null || label.length < best.length) best = label;
  }
  return best ?? 'cache';
}

/**
 * 只清理「明确的缓存目录」的内容（缓存根目录本身保留，子目录删空后移除）。
 * 失败 best-effort 不中断并计数；每个候选先做 containment / 符号链接校验；
 * 没有安全候选时返回 `{ removedBytes: 0, items: [] }`（外加计数与 policy）。
 */
export async function cleanLocalStorageCache(deps: StorageUsageDeps): Promise<LocalStorageCleanResult> {
  if (!deps || typeof deps !== 'object') throw new Error('storage_usage_invalid_deps');
  const layout = resolveLayout(deps);
  const limits = resolveLimits(deps.limits);
  const fs = deps.fs ?? defaultFs;
  const budget: CleanBudget = { remaining: limits.maxEntries };
  const items: CleanedCacheItem[] = [];
  let removedBytes = 0;
  let skippedItems = 0;
  let failedItems = 0;
  let failedEntries = 0;
  let skippedEntries = 0;
  let truncated = false;

  for (const candidate of layout.cacheTargets) {
    const verdict = await inspectCacheTarget(fs, candidate, layout.allowedRoots);
    if (verdict.kind === 'missing') continue;
    if (verdict.kind === 'rejected') {
      skippedItems += 1;
      continue;
    }
    const acc: CleanAccumulator = {
      bytes: 0,
      files: 0,
      failedEntries: 0,
      skippedEntries: 0,
      truncated: false,  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
    };
    await cleanDirectoryContents(fs, candidate, verdict.realTarget, 0, limits, budget, acc);
    removedBytes += acc.bytes;
    failedEntries += acc.failedEntries;
    skippedEntries += acc.skippedEntries;
    if (acc.truncated) truncated = true;
    if (acc.failedEntries > 0) failedItems += 1;
    if (acc.files > 0) {
      items.push({
        id: cacheItemId(candidate, layout.allowedRoots),
        bytes: acc.bytes,
        files: acc.files,
      });
    }
  }

  return {
    removedBytes,
    items,
    skippedItems,
    failedItems,
    failedEntries,
    skippedEntries,
    truncated,
    policy: LOCAL_STORAGE_CLEAN_POLICY,
  };
}
