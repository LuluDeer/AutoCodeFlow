/**
 * C13 员工会话离线缓存 —— **electron 侧**（userData 落盘 + GuardedIpcMain 注册）。
 *
 * 契约（3 个字面量 channel，禁通用 call 转发；preload 同名方法一一对应）：
 *   `acfConsole:employeeSessionCacheGet`    入参 {sessionId}   → {ok:true,data:<detail|null>}
 *   `acfConsole:employeeSessionCachePut`    入参 {detail}      → {ok:true,data:{saved,sessionId?,reason?}}
 *   `acfConsole:employeeSessionCacheClear`  入参 {sessionId?}  → {ok:true,data:{cleared:number}}
 *
 * 安全与可靠性纪律：
 *  1. 文件只落在 `<userData>/employee-session-cache.json`（路径与 sessionId 无关 ⇒
 *     没有路径穿越面）；写入 **临时文件 + 同目录 rename**（原子替换，不出现半份 JSON），
 *     mode 一律 **0600**（create 时给 mode，落盘前后各 chmod 一次，绕开 umask）。
 *  2. **清洗**在 `employee-session-cache-pure` 完成：字段白名单投影 + 敏感模式替换
 *     （Bearer/JWT/accessEnc/refreshEnc/password|token 键值对/sk-/gh_ 前缀/URL 查询串）。
 *     本层不把任何 detail 原样写出。
 *  3. **限额**：单条 512KB（超限 saved:false，原文档不动）、最多 40 条（按最近写入
 *     淘汰）、文档总量 8MB。坏 JSON → 当作没有缓存（返回 null），绝不抛。
 *  4. **读失败/写失败都不阻断界面**：读失败 = 没缓存；写失败 = saved:false。
 *     唯一返回 {ok:false} 的情形是入参非法（get 的 sessionId 不是 UUID 形状）。
 *  5. 全部磁盘操作走**串行队列**（读-改-写不会被并发 put 覆盖）。
 *  6. 不做离线发送队列：发送仍 fail-closed（本模块只缓存「最后一次成功 detail」）。
 *
 * 注册调用点（由 lead 在 `main/acf-console/ipc.ts` 里加一行）：
 *   registerEmployeeSessionCacheIpcHandlers(acfIpc);
 */
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { app } from 'electron';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import {
  EMPLOYEE_SESSION_CACHE_MAX_DETAIL_BYTES,
  EMPLOYEE_SESSION_CACHE_MAX_ENTRIES,
  EMPLOYEE_SESSION_CACHE_MAX_TOTAL_BYTES,
  clearEmployeeSessionCacheEntry,
  employeeSessionCacheEntryCount,
  employeeSessionCacheFilePath,
  emptyEmployeeSessionCacheDocument,
  parseEmployeeSessionCacheDocument,
  parseSessionId,
  readEmployeeSessionCacheEntry,
  sanitizeCacheText,
  serializeEmployeeSessionCacheDocument,
  upsertEmployeeSessionCacheEntry,
  type CachedSessionSnapshot,
  type EmployeeSessionCacheDocument,
} from './employee-session-cache-pure';

/** channel 名保持字面量；preload 同名方法一一对应。 */
export const EMPLOYEE_SESSION_CACHE_CHANNELS = {
  get: 'acfConsole:employeeSessionCacheGet',
  put: 'acfConsole:employeeSessionCachePut',
  clear: 'acfConsole:employeeSessionCacheClear',
} as const;

/** 落盘文件权限：仅本用户可读写（selftest 会断言真实 mode 位）。 */
export const EMPLOYEE_SESSION_CACHE_FILE_MODE = 0o600;

export interface EmployeeSessionCacheDeps {
  /** userData 目录；selftest 注入临时目录。生产走 `app.getPath('userData')`。 */
  dirPath?: () => string;
  maxDetailBytes?: number;
  maxEntries?: number;
  maxTotalBytes?: number;
  /** 注入时钟（selftest 断言「最近写入优先」的淘汰顺序）。 */
  now?: () => number;
  log?: { warn: (message: string) => void };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * userData 惰性解析。裸 Node（selftest）里 `require('electron')` 不是 app 对象
 * ⇒ 回落到 os.tmpdir() 下的私有目录；生产恒为 Electron userData。
 */
export function defaultEmployeeSessionCacheDir(): string {
  try {
    if (app && typeof app.getPath === 'function') return app.getPath('userData');
  } catch {
    // 非 Electron 环境：忽略，走临时目录（进程内自用，权限仍 0600）。
  }
  return path.join(os.tmpdir(), 'autocodeflow-executor-userdata');
}

function resolveDir(deps: EmployeeSessionCacheDeps): string {
  return (deps.dirPath ?? defaultEmployeeSessionCacheDir)();
}

function resolveFilePath(deps: EmployeeSessionCacheDeps): string {
  return employeeSessionCacheFilePath(resolveDir(deps));
}

/** 串行队列：读-改-写与读都排队，保证同一进程内不出现「读到旧文档再覆盖新条目」。 */
let cacheIoChain: Promise<unknown> = Promise.resolve();

function serializeCacheIo<T>(job: () => Promise<T>): Promise<T> {
  const next = cacheIoChain.then(
    () => job(),
    () => job(),
  );
  cacheIoChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function warn(deps: EmployeeSessionCacheDeps, message: string): void {
  try {
    deps.log?.warn?.(message);
  } catch {
    // 日志面自身异常不得影响缓存读写。
  }
}

function errorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : '';
}

/** 读文档：缺失/坏 JSON/读盘失败一律 null（缓存缺失绝不阻断界面）。 */
async function readDocument(
  filePath: string,
  deps: EmployeeSessionCacheDeps,
): Promise<EmployeeSessionCacheDocument | null> {
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (err) {
    const code = errorCode(err);
    if (code !== 'ENOENT') warn(deps, `[employee-session-cache] 读取失败（按无缓存处理）: ${code || 'unknown'}`);
    return null;
  }
  const document = parseEmployeeSessionCacheDocument(raw);
  if (!document) {
    warn(deps, '[employee-session-cache] 缓存文件不是合法 JSON/形状，按无缓存处理');
    return null;
  }
  return document;
}

/**
 * 原子写：同目录临时文件（0600）→ rename 覆盖 → chmod 0600。
 * 失败时删临时文件再抛给调用方（put 会把它收敛成 saved:false）。
 */
async function writeDocumentAtomic(
  filePath: string,
  document: EmployeeSessionCacheDocument,
): Promise<void> {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tempPath = path.join(
    dir,
    `.employee-session-cache-${randomBytes(8).toString('hex')}.tmp`,
  );
  try {
    await writeFile(tempPath, serializeEmployeeSessionCacheDocument(document), {
      encoding: 'utf8',
      mode: EMPLOYEE_SESSION_CACHE_FILE_MODE,
    });
    // umask 可能放宽创建模式，落盘前再收紧一次（Windows 上为 no-op）。
    await chmod(tempPath, EMPLOYEE_SESSION_CACHE_FILE_MODE);
    await rename(tempPath, filePath);
    await chmod(filePath, EMPLOYEE_SESSION_CACHE_FILE_MODE);
  } catch (err) {
    try {
      await rm(tempPath, { force: true });
    } catch {
      // best-effort 清理；原始错误优先。
    }
    throw err;
  }
}

// ── 供 handler 与 selftest 直接调用的三个门面 ─────────────────────────────────

/** 读单条快照：非法/无缓存/读失败 → null（不抛）。 */
export async function getEmployeeSessionCacheEntry(
  sessionIdInput: unknown,
  deps: EmployeeSessionCacheDeps = {},
): Promise<CachedSessionSnapshot | null> {
  const sessionId = parseSessionId(sessionIdInput);
  if (!sessionId) return null;
  const filePath = resolveFilePath(deps);
  return serializeCacheIo(async () => {
    const document = await readDocument(filePath, deps);
    return readEmployeeSessionCacheEntry(document, sessionId);
  });
}

export interface PutOutcome {
  saved: boolean;
  sessionId?: string;
  reason?: string;
}

/**
 * 写单条快照（清洗 + 限额 + 原子写）。**任何失败都只回 saved:false**，
 * 不抛给 IPC 层（缓存写失败不该在界面上变成错误）。
 */
export async function putEmployeeSessionCacheEntry(
  detail: unknown,
  deps: EmployeeSessionCacheDeps = {},
): Promise<PutOutcome> {
  const filePath = resolveFilePath(deps);
  return serializeCacheIo(async () => {
    const document = await readDocument(filePath, deps);
    const result = upsertEmployeeSessionCacheEntry({
      document,
      detail,
      maxDetailBytes: deps.maxDetailBytes ?? EMPLOYEE_SESSION_CACHE_MAX_DETAIL_BYTES,
      maxEntries: deps.maxEntries ?? EMPLOYEE_SESSION_CACHE_MAX_ENTRIES,
      maxTotalBytes: deps.maxTotalBytes ?? EMPLOYEE_SESSION_CACHE_MAX_TOTAL_BYTES,
      now: deps.now ? deps.now() : undefined,
    });
    if (!result.saved) return { saved: false, reason: result.reason ?? 'rejected' };
    // 新文档的第 0 条就是本次写入（upsert 恒把新条目放头部）。
    const sessionId = result.document.entries[0]?.sessionId;
    try {
      await writeDocumentAtomic(filePath, result.document);
    } catch (err) {
      const code = errorCode(err);
      warn(deps, `[employee-session-cache] 写入失败（已忽略）: ${code || 'unknown'}`);
      return { saved: false, sessionId, reason: 'write_failed' };
    }
    return { saved: true, sessionId };
  });
}

/** 清缓存：给了合法 sessionId 删一条，否则清空整个文件。返回删除条数。 */
export async function clearEmployeeSessionCacheEntries(
  sessionIdInput: unknown,
  deps: EmployeeSessionCacheDeps = {},
): Promise<number> {
  const filePath = resolveFilePath(deps);
  const hasExplicitId = isRecord(sessionIdInput)
    ? 'sessionId' in sessionIdInput
    : typeof sessionIdInput === 'string';
  const sessionId = hasExplicitId ? parseSessionId(sessionIdInput) : null;
  if (hasExplicitId && !sessionId) return 0;
  return serializeCacheIo(async () => {
    const document = (await readDocument(filePath, deps)) ?? emptyEmployeeSessionCacheDocument();
    if (!sessionId) {
      const cleared = employeeSessionCacheEntryCount(document);
      try {
        await rm(filePath, { force: true });
      } catch (err) {
        warn(deps, `[employee-session-cache] 清理失败（已忽略）: ${errorCode(err) || 'unknown'}`);
        return 0;
      }
      return cleared;
    }
    const result = clearEmployeeSessionCacheEntry(document, sessionId);
    if (result.cleared === 0) return 0;
    try {
      await writeDocumentAtomic(filePath, result.document);
    } catch (err) {
      warn(deps, `[employee-session-cache] 清理落盘失败（已忽略）: ${errorCode(err) || 'unknown'}`);
      return 0;
    }
    return result.cleared;
  });
}

// ── IPC 注册 ────────────────────────────────────────────────────────────────

function errText(err: unknown): string {
  return sanitizeCacheText(err instanceof Error ? err.message : String(err)).slice(0, 200);
}

/**
 * 注册 3 个 employee-session-cache channel（复用 ipc.ts 里已包好 sender 闸的 acfIpc）。
 * 调用点：`registerAcfConsoleIpcHandlers()` 末尾 `registerEmployeeSessionCacheIpcHandlers(acfIpc);`
 */
export function registerEmployeeSessionCacheIpcHandlers(
  acfIpc: GuardedIpcMain,
  deps: EmployeeSessionCacheDeps = {},
): void {
  acfIpc.handle(EMPLOYEE_SESSION_CACHE_CHANNELS.get, async (_event, input: unknown) => {
    if (!parseSessionId(input)) return { ok: false, error: 'invalid session id' };
    try {
      const data = await getEmployeeSessionCacheEntry(input, deps);
      return { ok: true, data };
    } catch (err) {
      // 读异常 = 没有缓存（绝不把磁盘错误文案糊到会话面上）。
      warn(deps, `[employee-session-cache] get 异常: ${errText(err)}`);
      return { ok: true, data: null };
    }
  });

  acfIpc.handle(EMPLOYEE_SESSION_CACHE_CHANNELS.put, async (_event, input: unknown) => {
    const detail = isRecord(input) ? input.detail : null;
    try {
      const data = await putEmployeeSessionCacheEntry(detail, deps);
      return { ok: true, data };
    } catch (err) {
      warn(deps, `[employee-session-cache] put 异常: ${errText(err)}`);
      return { ok: true, data: { saved: false, reason: 'failed' } };
    }
  });

  acfIpc.handle(EMPLOYEE_SESSION_CACHE_CHANNELS.clear, async (_event, input: unknown) => {
    try {
      return { ok: true, data: { cleared: await clearEmployeeSessionCacheEntries(input, deps) } };
    } catch (err) {
      warn(deps, `[employee-session-cache] clear 异常: ${errText(err)}`);
      return { ok: true, data: { cleared: 0 } };
    }
  });
}
