/**
 * C8（Wave 30）通知已读水位 —— 主进程**单一存储**（纯逻辑 + 注入 fs / 路径）。
 *
 * 缺口（`notes/客户端与执行器缺口-r66.md` C8）：Wave 26 的通知中心把已读水位放在
 * 渲染层 localStorage（`renderer/employee/notification-center-view.ts`）。Wave 29
 * 「员工会话独立窗口」落地（e04999ebe）后，同一员工会同时有两个 renderer：
 * 主窗点「全部已读」，独立窗的未读角标不会变 —— 两份水位互相矛盾。
 * 本模块把水位收敛到**主进程唯一一份 JSON**，写成功后由
 * `employee-notification-seen-ipc.ts` 广播给所有窗口（两窗同水位）。
 *
 * ## 存储形状（`<userData>/employee-notification-seen.json`，mode 0600，原子写）
 * ```json
 * {
 *   "version": 1,
 *   "employees": {
 *     "<employeeId>": {
 *       "keys": ["approval:<approvalKey>", "stalled:<approvalKey>", "proactive:<reportId>"],
 *       "seenAt": "2026-12-26T02:00:00.000Z",
 *       "updatedAt": "2026-12-26T02:00:00.000Z",
 *       "revision": 3
 *     }
 *   }
 * }
 * ```
 *  - `keys`：已读 key 集合，key 形态沿用 `employee-notification-feed.ts` 产出的
 *    `approval:<approvalKey>` / `stalled:<approvalKey>` / `proactive:<reportId>` /
 *    `summary:pending-approvals`（渲染层只比对字符串，不解析前缀）。
 *    上限与渲染层同口径：每员工 `EMPLOYEE_NOTIFICATION_SEEN_MAX=500`、
 *    单 key `EMPLOYEE_NOTIFICATION_SEEN_KEY_MAX=240`，超出淘汰**最旧的（数组头部）**。
 *  - `seenAt`：时间戳水位（「全部已读」那一刻的 ISO）。本轮 UI 只写 `keys`；
 *    该字段先立形状，`set` 的 `seenBefore` 入参写这里，供后续按时间判定已读时复用，
 *    避免以后改协议（**目前没有任何判定逻辑读它**，见回报的「未验证/未使用边界」）。
 *  - `revision`：该员工每次写成功 +1，单调递增。读回的投影与广播都带它，
 *    渲染层据此丢弃乱序广播（不会把水位倒退）。
 *
 * ## 降级纪律（与 `employee-session-cache.ts` 同源）
 *  - **坏文件 / 坏形状 / 读失败** ⇒ 按「没有水位」处理（返回空集合），永不抛。
 *    方向是保守的：读不到已读 ⇒ 显示未读，而不是假装已读。
 *  - **写失败**（权限、磁盘满、rename 竞态） ⇒ `{ok:false, reason:'write_failed'}`，
 *    不抛给 IPC；渲染层据此退回「仅本机」并标注，不把磁盘错误糊到通知列表上。
 *  - **读-改-写走串行队列**：同一进程内并发写不会互相覆盖（后到者基于最新文档）。
 *  - **不保留内存副本**：磁盘即唯一真相，避免「内存说有、磁盘说没有」两套状态。
 *  - 文件路径与 employeeId **无关**（所有员工在同一个文件里按 key 分区）⇒
 *    没有路径穿越面。
 *
 * 本文件不 import electron（fs / 路径 / 时钟全部可注入），selftest 用真临时目录跑。
 */
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

/** userData 下的专用水位文件（不含用户输入片段，路径不可被 employeeId 影响）。 */
export const EMPLOYEE_NOTIFICATION_SEEN_FILE = 'employee-notification-seen.json';
export const EMPLOYEE_NOTIFICATION_SEEN_VERSION = 1;
/** 每员工已读 key 上限（与渲染层 `NOTIFICATION_SEEN_MAX` 同口径）。 */
export const EMPLOYEE_NOTIFICATION_SEEN_MAX = 500;
/** 单个已读 key 的上限（与渲染层 `NOTIFICATION_KEY_MAX` 同口径）。 */
export const EMPLOYEE_NOTIFICATION_SEEN_KEY_MAX = 240;
/** 文档最多保留多少员工的已读水位（按最近写入淘汰，防无限膨胀）。 */
export const EMPLOYEE_NOTIFICATION_SEEN_MAX_EMPLOYEES = 200;
/** 落盘文件权限：仅本用户可读写。 */
export const EMPLOYEE_NOTIFICATION_SEEN_FILE_MODE = 0o600;
/** 员工 id 长度上限（与既有 `acfText(employeeId, 120)` 同界）。 */
export const EMPLOYEE_NOTIFICATION_SEEN_ID_MAX = 120;

/** 单个已读 key 的额外约束：可打印、不含空白/控制字符（key 恒为 `前缀:id`）。 */
const KEY_SHAPE = /^[^\s\x00-\x1f\x7f\u00a0]+$/;
/**
 * 员工 id 形状：trim 后 1..120，只允许 `[A-Za-z0-9._-]`。
 *
 * 既有通道里 employeeId 的口径并不统一：`employee-notification-feed.ts` 用严格
 * UUID 形状，其余（employee-ipc / proactive）用 `acfText(...,120)` 的宽松口径。
 * 这里取「UUID ⊆ 本形状」的中间界：只额外封住空白、控制字符与路径分隔符，不把
 * 非 UUID 的真实 id 挡在门外（挡在门外会让这些用户的写入永远静默退回本机水位）。
 */
const ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export type EmployeeNotificationSeenSource = 'main';

/** 读回/广播的投影（渲染层唯一的已读真相形状）。 */
export interface EmployeeNotificationSeenProjection {
  employeeId: string;
  keys: string[];
  seenAt: string | null;
  updatedAt: string | null;
  revision: number;
  source: EmployeeNotificationSeenSource;
}

/** 单员工水位条目（落盘形状的一半）。 */
export interface EmployeeNotificationSeenEntry {
  keys: string[];
  seenAt: string | null;
  updatedAt: string;
  revision: number;
}

export interface EmployeeNotificationSeenDocument {
  version: number;
  employees: Record<string, EmployeeNotificationSeenEntry>;
}

/** 归一后的 key 集合（dropped = 被拒的条数，用于回报而不是静默吞掉）。 */
export interface NormalizedSeenKeys {
  keys: string[];
  dropped: number;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 员工 id 归一：接受 `{employeeId}` 包络或裸字符串；非法 ⇒ null（调用方 fail-closed）。
 */
export function parseEmployeeNotificationSeenId(input: unknown): string | null {
  const raw = isRecord(input) ? (input as Record<string, unknown>).employeeId : input;
  if (typeof raw !== 'string') return null;
  const id = raw.trim();
  if (id.length === 0 || id.length > EMPLOYEE_NOTIFICATION_SEEN_ID_MAX) return null;
  return ID_SHAPE.test(id) ? id : null;
}

/** 单个 key 归一：trim 后 1..max、可打印、无空白 ⇒ 原样，否则 null。 */
export function normalizeNotificationSeenKey(
  value: unknown,
  max = EMPLOYEE_NOTIFICATION_SEEN_KEY_MAX,
): string | null {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  if (key.length === 0 || key.length > max) return null;
  return KEY_SHAPE.test(key) ? key : null;
}

/**
 * key 集合归一：只留合法字符串、去重（保留首次出现位置）、超出上限保留**最近的尾部**
 * （与渲染层 `normalizeSeenKeys` 一致，水位淘汰口径两边必须相同）。
 */
export function normalizeNotificationSeenKeys(
  keys: unknown,
  max = EMPLOYEE_NOTIFICATION_SEEN_MAX,
): NormalizedSeenKeys {
  if (!Array.isArray(keys)) return { keys: [], dropped: 0 };
  const out: string[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const raw of keys) {
    const key = normalizeNotificationSeenKey(raw);
    if (key === null) {
      dropped += 1;
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  if (out.length > max) {
    dropped += out.length - max;
    return { keys: out.slice(out.length - max), dropped };
  }
  return { keys: out, dropped };
}

/** 并集：previous 顺序在前、新 key 追加在后；超过上限淘汰最旧（头部）。 */
export function mergeNotificationSeenKeys(
  previous: readonly string[],
  next: readonly string[],
  max = EMPLOYEE_NOTIFICATION_SEEN_MAX,
): { keys: string[]; added: string[] } {
  const out = [...previous];
  const seen = new Set(previous);
  const added: string[] = [];
  for (const key of next) {
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    added.push(key);
  }
  return { keys: out.length > max ? out.slice(out.length - max) : out, added };
}

/** ISO 时刻校验（只用于 `seenBefore` 入参，1..40 字符且可被 Date.parse 解析）。 */
export function isIsoInstant(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (text.length === 0 || text.length > 40) return false;
  return Number.isFinite(Date.parse(text));
}

export function emptyEmployeeNotificationSeenDocument(): EmployeeNotificationSeenDocument {
  return { version: EMPLOYEE_NOTIFICATION_SEEN_VERSION, employees: {} };
}

/** 单条目归一（坏字段降级：keys 为空、revision 归 0，updatedAt 缺失 ⇒ 用 now）。 */
function parseSeenEntry(raw: unknown, nowMs: number): EmployeeNotificationSeenEntry | null {
  if (!isRecord(raw)) return null;
  const { keys } = normalizeNotificationSeenKeys(raw.keys);
  const seenAt = isIsoInstant(raw.seenAt) ? new Date(Date.parse(raw.seenAt)).toISOString() : null;
  const updatedAt = isIsoInstant(raw.updatedAt)
    ? new Date(Date.parse(raw.updatedAt)).toISOString()
    : new Date(nowMs).toISOString();
  const revisionRaw = typeof raw.revision === 'number' ? raw.revision : 0;
  const revision =
    Number.isFinite(revisionRaw) && revisionRaw >= 0 ? Math.floor(revisionRaw) : 0;
  return { keys, seenAt, updatedAt, revision };
}

/**
 * 文档解析：接受 JSON 文本或已解析对象。
 * 坏 JSON / 非对象 / `employees` 不是对象 ⇒ null（按没有水位处理，绝不抛）；
 * 单条目坏字段则逐字段降级（不因一条坏条目丢掉整份水位）。
 */
export function parseEmployeeNotificationSeenDocument(
  raw: unknown,
  nowMs = Date.now(),
): EmployeeNotificationSeenDocument | null {
  let value = raw;
  if (typeof raw === 'string') {
    if (raw.trim() === '') return null;
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }
  if (!isRecord(value)) return null;
  const employeesRaw = (value as Record<string, unknown>).employees;
  if (!isRecord(employeesRaw)) return null;
  const employees: Record<string, EmployeeNotificationSeenEntry> = {};
  for (const [employeeIdRaw, entryRaw] of Object.entries(employeesRaw)) {
    const employeeId = parseEmployeeNotificationSeenId(employeeIdRaw);
    if (employeeId === null) continue;
    const entry = parseSeenEntry(entryRaw, nowMs);
    if (entry === null) continue;
    employees[employeeId] = entry;
  }
  return { version: EMPLOYEE_NOTIFICATION_SEEN_VERSION, employees };
}

export function serializeEmployeeNotificationSeenDocument(
  document: EmployeeNotificationSeenDocument,
): string {
  return JSON.stringify({
    version: EMPLOYEE_NOTIFICATION_SEEN_VERSION,
    employees: document.employees,
  });
}

/** 水位文件绝对路径（`<dirPath>/employee-notification-seen.json`）。 */
export function employeeNotificationSeenFilePath(dirPath: string): string {
  return path.join(dirPath, EMPLOYEE_NOTIFICATION_SEEN_FILE);
}

/** 取单员工条目（缺失 ⇒ null，不是空条目）。 */
export function readEmployeeNotificationSeenEntry(
  document: EmployeeNotificationSeenDocument | null,
  employeeId: string,
): EmployeeNotificationSeenEntry | null {
  if (!document) return null;
  return document.employees[employeeId] ?? null;
}

/** 条目 → 投影（缺失 ⇒ keys 空、revision 0；这就是「主进程说没有水位」的真值）。 */
export function employeeNotificationSeenProjectionOf(
  employeeId: string,
  entry: EmployeeNotificationSeenEntry | null,
): EmployeeNotificationSeenProjection {
  return {
    employeeId,
    keys: entry === null ? [] : [...entry.keys],
    seenAt: entry === null ? null : entry.seenAt,
    updatedAt: entry === null ? null : entry.updatedAt,
    revision: entry === null ? 0 : entry.revision,
    source: 'main',
  };
}

/** 文档里超过员工上限时按 updatedAt（新的在前）淘汰最旧，返回新文档（不改入参）。 */
export function trimEmployeeNotificationSeenDocument(
  document: EmployeeNotificationSeenDocument,
  maxEmployees = EMPLOYEE_NOTIFICATION_SEEN_MAX_EMPLOYEES,
): EmployeeNotificationSeenDocument {
  const entries = Object.entries(document.employees);
  if (entries.length <= maxEmployees) return document;
  entries.sort(([, a], [, b]) => {
    const at = Date.parse(a.updatedAt);
    const bt = Date.parse(b.updatedAt);
    if (Number.isFinite(at) && Number.isFinite(bt) && at !== bt) return bt - at;
    if (a.revision !== b.revision) return b.revision - a.revision;
    return 0;
  });
  const employees: Record<string, EmployeeNotificationSeenEntry> = {};
  for (const [id, entry] of entries.slice(0, Math.max(1, maxEmployees))) employees[id] = entry;
  return { version: EMPLOYEE_NOTIFICATION_SEEN_VERSION, employees };
}

export type EmployeeNotificationSeenUpsertResult =
  | {
      ok: true;
      document: EmployeeNotificationSeenDocument;
      entry: EmployeeNotificationSeenEntry;
      added: string[];
      dropped: number;
    }
  | { ok: false; reason: 'invalid_employee_id' | 'invalid_keys' | 'nothing_to_write' };

/**
 * 并集写入单员工水位（纯函数，返回新文档；落盘由 store 负责）。
 * `seenBefore` 只写时间戳水位 `seenAt`，不参与 keys 判定（见文件头）。
 */
export function upsertEmployeeNotificationSeenEntry(args: {
  document: EmployeeNotificationSeenDocument | null;
  employeeId: unknown;
  keys?: unknown;
  seenBefore?: unknown;
  now?: number;
  maxKeys?: number;
}): EmployeeNotificationSeenUpsertResult {
  const employeeId = parseEmployeeNotificationSeenId(args.employeeId);
  if (employeeId === null) return { ok: false, reason: 'invalid_employee_id' };
  const nowMs = args.now ?? Date.now();
  const maxKeys = args.maxKeys ?? EMPLOYEE_NOTIFICATION_SEEN_MAX;
  const hasKeys = args.keys !== undefined && args.keys !== null;
  if (hasKeys && !Array.isArray(args.keys)) return { ok: false, reason: 'invalid_keys' };
  const seenBefore = args.seenBefore ?? null;
  if (seenBefore !== null && !isIsoInstant(seenBefore)) {
    return { ok: false, reason: 'invalid_keys' };
  }

  const normalized = hasKeys
    ? normalizeNotificationSeenKeys(args.keys, maxKeys)
    : { keys: [], dropped: 0 };
  // keys 给了但一个都不合法 ⇒ fail-closed（不写「空水位」把用户已有的已读擦掉）。
  if (hasKeys && Array.isArray(args.keys) && args.keys.length > 0 && normalized.keys.length === 0) {
    return { ok: false, reason: 'invalid_keys' };
  }
  if (normalized.keys.length === 0 && seenBefore === null) {
    return { ok: false, reason: 'nothing_to_write' };
  }

  const document = args.document ?? emptyEmployeeNotificationSeenDocument();
  const previous = readEmployeeNotificationSeenEntry(document, employeeId);
  const merged = mergeNotificationSeenKeys(previous?.keys ?? [], normalized.keys, maxKeys);
  const entry: EmployeeNotificationSeenEntry = {
    keys: merged.keys,
    seenAt:
      seenBefore !== null
        ? new Date(Date.parse(seenBefore)).toISOString()
        : (previous?.seenAt ?? null),
    updatedAt: new Date(nowMs).toISOString(),
    revision: (previous?.revision ?? 0) + 1,
  };
  const employees = { ...document.employees, [employeeId]: entry };
  return {
    ok: true,
    document: { version: EMPLOYEE_NOTIFICATION_SEEN_VERSION, employees },
    entry,
    added: merged.added,
    dropped: normalized.dropped,
  };
}

/** 清单员工水位（返回新文档 + 删掉的 key 数；员工不存在 ⇒ cleared 0、原文档）。 */
export function clearEmployeeNotificationSeenEntry(
  document: EmployeeNotificationSeenDocument | null,
  employeeId: string,
): { document: EmployeeNotificationSeenDocument; cleared: number } {
  const employees = { ...(document?.employees ?? {}) };
  const existing = employees[employeeId];
  if (!existing) {
    return {
      document: document ?? emptyEmployeeNotificationSeenDocument(),
      cleared: 0,
    };
  }
  delete employees[employeeId];
  return {
    document: { version: EMPLOYEE_NOTIFICATION_SEEN_VERSION, employees },
    cleared: existing.keys.length,
  };
}

function errorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : '';
}

// ── 可注入 IO（生产默认实现走 node:fs；selftest 用真临时目录或故意失败的替身）──

export interface EmployeeNotificationSeenIo {
  /** 读文本；文件不存在 ⇒ null（其它错误抛给调用方降级）。 */
  readText(filePath: string): Promise<string | null>;
  /** 原子写（同目录临时文件 + rename + 0600）。 */
  writeTextAtomic(filePath: string, text: string): Promise<void>;
  /** 删文件（不存在不报错）。 */
  remove(filePath: string): Promise<void>;
}

const defaultIo: EmployeeNotificationSeenIo = {
  async readText(filePath) {
    try {
      return await readFile(filePath, 'utf8');
    } catch (err) {
      if (errorCode(err) === 'ENOENT') return null;
      throw err;
    }
  },
  async writeTextAtomic(filePath, text) {
    const dir = path.dirname(filePath);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const tempPath = path.join(
      dir,
      `.${EMPLOYEE_NOTIFICATION_SEEN_FILE}.${randomBytes(8).toString('hex')}.tmp`,
    );
    try {
      await writeFile(tempPath, text, { encoding: 'utf8', mode: EMPLOYEE_NOTIFICATION_SEEN_FILE_MODE });
      // umask 可能放宽创建模式，落盘前再收紧一次（Windows 上为 no-op）。
      await chmod(tempPath, EMPLOYEE_NOTIFICATION_SEEN_FILE_MODE);
      await rename(tempPath, filePath);
      await chmod(filePath, EMPLOYEE_NOTIFICATION_SEEN_FILE_MODE);
    } catch (err) {
      try {
        await rm(tempPath, { force: true });
      } catch {
        // best-effort 清理；原始错误优先。
      }
      throw err;
    }
  },
  async remove(filePath) {
    await rm(filePath, { force: true });
  },
};

export interface EmployeeNotificationSeenDeps {
  /** 水位文件所在目录；生产注入 `app.getPath('userData')`。 */
  dirPath?: () => string;
  io?: Partial<EmployeeNotificationSeenIo>;
  /** 注入时钟（selftest 断言 updatedAt / revision 顺序）。 */
  now?: () => number;
  maxKeys?: number;
  maxEmployees?: number;
  /** 日志面（默认 console.warn；写失败/坏文件各留一条，便于现场排查）。 */
  log?: { warn: (message: string) => void };
}

/** 裸 Node（selftest / 非 Electron）下的兜底目录；生产恒为 userData。 */
export function fallbackEmployeeNotificationSeenDir(): string {
  return path.join(os.tmpdir(), 'autocodeflow-executor-userdata');
}

export type EmployeeNotificationSeenResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; reason?: string };

export interface EmployeeNotificationSeenSetOutcome {
  projection: EmployeeNotificationSeenProjection;
  /** 本次新写入的 key 数（并集增量）。 */
  added: number;
  /** 被拒（非字符串/空/超长/超上限）的条数。 */
  dropped: number;
}

export interface EmployeeNotificationSeenStore {
  get(employeeIdInput?: unknown): Promise<EmployeeNotificationSeenResult<EmployeeNotificationSeenProjection>>;
  set(input: unknown): Promise<EmployeeNotificationSeenResult<EmployeeNotificationSeenSetOutcome>>;
  /** 「全部已读」的批量入口：一次把整批 key 记已读（并集写，与 set 同一条落盘队列）。 */
  markAll(
    employeeIdInput: unknown,
    keys: unknown,
  ): Promise<EmployeeNotificationSeenResult<EmployeeNotificationSeenSetOutcome>>;
  /** 清空：给了合法 employeeId 清该员工，缺省清整份文件（维护面，本轮 IPC 不暴露）。 */
  clear(employeeIdInput?: unknown): Promise<EmployeeNotificationSeenResult<{ cleared: number }>>;
}

/**
 * 建 store（每实例一条串行队列）。所有方法**不抛**：失败一律收敛成 `ok:false` +
 * `reason`，由 IPC 层决定成包络还是走降级。
 */
export function createEmployeeNotificationSeenStore(
  deps: EmployeeNotificationSeenDeps = {},
): EmployeeNotificationSeenStore {
  const io: EmployeeNotificationSeenIo = { ...defaultIo, ...deps.io };
  const now = deps.now ?? (() => Date.now());
  const maxKeys = deps.maxKeys ?? EMPLOYEE_NOTIFICATION_SEEN_MAX;
  const maxEmployees = deps.maxEmployees ?? EMPLOYEE_NOTIFICATION_SEEN_MAX_EMPLOYEES;
  const resolveDir = deps.dirPath ?? fallbackEmployeeNotificationSeenDir;
  const warn = (message: string): void => {
    try {
      deps.log?.warn?.(message);
    } catch {
      // 日志面自身异常不得影响水位读写。
    }
  };

  let chain: Promise<unknown> = Promise.resolve();
  function serialize<T>(job: () => Promise<T>): Promise<T> {
    const next = chain.then(
      () => job(),
      () => job(),
    );
    chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /** 读文档：缺失/坏 JSON/读失败 ⇒ 空文档（水位读不到 = 全未读，保守方向）。 */
  async function readDocument(filePath: string): Promise<EmployeeNotificationSeenDocument> {
    let raw: string | null;
    try {
      raw = await io.readText(filePath);
    } catch (err) {
      warn(`[employee-notification-seen] 读取失败（按无水位处理）: ${errorCode(err) || 'unknown'}`);
      return emptyEmployeeNotificationSeenDocument();
    }
    if (raw === null) return emptyEmployeeNotificationSeenDocument();
    const document = parseEmployeeNotificationSeenDocument(raw, now());
    if (document === null) {
      warn('[employee-notification-seen] 水位文件不是合法 JSON/形状，按无水位处理');
      return emptyEmployeeNotificationSeenDocument();
    }
    return document;
  }

  async function writeDocument(filePath: string, document: EmployeeNotificationSeenDocument): Promise<boolean> {
    try {
      await io.writeTextAtomic(filePath, serializeEmployeeNotificationSeenDocument(document));
      return true;
    } catch (err) {
      warn(`[employee-notification-seen] 写入失败（已降级）: ${errorCode(err) || 'unknown'}`);
      return false;
    }
  }

  async function write(input: unknown): Promise<EmployeeNotificationSeenResult<EmployeeNotificationSeenSetOutcome>> {
    if (!isRecord(input)) return { ok: false, error: 'invalid seen payload' };
    const employeeId = parseEmployeeNotificationSeenId(input);
    if (employeeId === null) return { ok: false, error: 'invalid employee id' };
    const hasKeys = input.keys !== undefined;
    const hasSeenBefore = input.seenBefore !== undefined && input.seenBefore !== null;
    if (hasKeys && !Array.isArray(input.keys)) return { ok: false, error: 'invalid seen keys' };
    if (hasKeys && Array.isArray(input.keys) && input.keys.length === 0 && !hasSeenBefore) {
      return { ok: false, error: 'nothing to write' };
    }
    if (hasSeenBefore && !isIsoInstant(input.seenBefore)) {
      return { ok: false, error: 'invalid seen before' };
    }
    if (!hasKeys && !hasSeenBefore) return { ok: false, error: 'nothing to write' };

    const filePath = employeeNotificationSeenFilePath(resolveDir());
    return serialize(async () => {
      const document = await readDocument(filePath);
      const result = upsertEmployeeNotificationSeenEntry({
        document,
        employeeId,
        keys: hasKeys ? input.keys : undefined,
        seenBefore: hasSeenBefore ? input.seenBefore : undefined,
        now: now(),
        maxKeys,
      });
      if (!result.ok) {
        return {
          ok: false as const,
          error: result.reason === 'invalid_keys' ? 'invalid seen keys' : 'nothing to write',
        };
      }
      const trimmed = trimEmployeeNotificationSeenDocument(result.document, maxEmployees);
      const written = await writeDocument(filePath, trimmed);
      if (!written) {
        return { ok: false as const, error: 'seen store write failed', reason: 'write_failed' };
      }
      return {
        ok: true as const,
        data: {
          projection: employeeNotificationSeenProjectionOf(
            employeeId,
            readEmployeeNotificationSeenEntry(trimmed, employeeId),
          ),
          added: result.added.length,
          dropped: result.dropped,
        },
      };
    });
  }

  return {
    async get(employeeIdInput) {
      const employeeId = parseEmployeeNotificationSeenId(employeeIdInput);
      if (employeeId === null) return { ok: false as const, error: 'invalid employee id' };
      const filePath = employeeNotificationSeenFilePath(resolveDir());
      return serialize(async () => {
        const document = await readDocument(filePath);
        return {
          ok: true as const,
          data: employeeNotificationSeenProjectionOf(
            employeeId,
            readEmployeeNotificationSeenEntry(document, employeeId),
          ),
        };
      });
    },

    set(input) {
      return write(input);
    },

    markAll(employeeIdInput, keys) {
      const employeeId = parseEmployeeNotificationSeenId(employeeIdInput);
      if (employeeId === null) return Promise.resolve({ ok: false as const, error: 'invalid employee id' });
      if (!Array.isArray(keys)) return Promise.resolve({ ok: false as const, error: 'invalid seen keys' });
      return write({ employeeId, keys });
    },

    async clear(employeeIdInput) {
      const hasExplicitId = employeeIdInput !== undefined && employeeIdInput !== null;
      const employeeId = hasExplicitId ? parseEmployeeNotificationSeenId(employeeIdInput) : null;
      if (hasExplicitId && employeeId === null) {
        return { ok: false as const, error: 'invalid employee id' };
      }
      const filePath = employeeNotificationSeenFilePath(resolveDir());
      return serialize(async () => {
        if (employeeId === null) {
          const document = await readDocument(filePath);
          const cleared = Object.values(document.employees).reduce(
            (sum, entry) => sum + entry.keys.length,
            0,
          );
          try {
            await io.remove(filePath);
          } catch (err) {
            warn(`[employee-notification-seen] 清理失败（已忽略）: ${errorCode(err) || 'unknown'}`);
            return { ok: false as const, error: 'seen store clear failed', reason: 'write_failed' };
          }
          return { ok: true as const, data: { cleared } };
        }
        const document = await readDocument(filePath);
        const result = clearEmployeeNotificationSeenEntry(document, employeeId);
        if (result.cleared === 0) return { ok: true as const, data: { cleared: 0 } };
        const written = await writeDocument(filePath, result.document);
        if (!written) {
          return { ok: false as const, error: 'seen store clear failed', reason: 'write_failed' };
        }
        return { ok: true as const, data: { cleared: result.cleared } };
      });
    },
  };
}
