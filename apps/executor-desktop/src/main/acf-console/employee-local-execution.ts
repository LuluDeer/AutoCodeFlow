/**
 * C14 员工会话产物 → 本机执行日志跳转（main 侧，**只读**）。
 *
 * 一个用途：渲染层拿着产物行上的 `executionId` 问一句「这次执行在本机跑过吗」。
 *  - 在 → `{ok:true,data:{found:true, executionId, taskId}}`，渲染层复用既有
 *    `requestTabSwitch('history', { historyExecutionId })` 跳到本机历史详情；
 *  - 不在 → `{ok:true,data:{found:false, executionId}}`，渲染层**明说**「该执行
 *    不在本机（可能由其它执行器运行）」，绝不伪造一份空日志；
 *  - 判断不了（未配工作目录 / meta 读取失败）→ `{ok:false, code:'unavailable'}`。
 *    这一条是刻意的：**读不到本机历史时不许回落成 found:false**，否则用户会把
 *    「客户端读不到」误读成「这次执行不在本机」。
 *
 * 本机历史的唯一数据源是既有 `history-paging.ts::readHistoryEntries(metaDir)`
 * （meta 目录 = `path.join(workDir, 'meta')`，与 `history:get` /
 * `notifier.scanMetaDir` / `metaDirFor` 同口径）。本模块**不写任何文件**，也不
 * 新增持久化/索引；它就是历史页那一份记录的另一条读取入口。
 *
 * taskId 口径（避免拿执行 ID 冒充任务 ID）：`normalizeEntry` 在 meta 缺 taskId
 * 时用 executionId 兜底（历史页展示需要），那**不是**真 taskId —— 这里视为未知
 * （null）。只有 meta 里真有、且与执行 ID 不同的 taskId 才采纳；真缺时可选用
 * acfRequest 只读 `GET /api/tasks/executions/:executionId` 补一次（失败即 null，
 * **不影响 found**）。
 *
 * IPC：字面量 channel（禁通用转发），与 acf-console 其余 channel 同形信封
 * `{ok:true,data} | {ok:false,error}`，由 `registerAcfConsoleIpcHandlers` 里已包好
 * sender 闸的 acfIpc 注册。
 */
import type { GuardedIpcMain } from '../ipc-sender-guard';
import { readHistoryEntries } from '../history-paging';
import { metaDirFor } from '../history-watcher';
import { acfRequest } from './operations';

/** channel 名保持字面量；渲染层经 `window.electronAPI.acfConsole` 同名方法调用。 */
export const EMPLOYEE_LOCAL_EXECUTION_CHANNEL = 'acfConsole:employeeLocalExecutionLookup' as const;

const UUID_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
/** UUID 长 36；给到 64 只为容纳两端空白，任何更长的串都直接拒。 */
const EXECUTION_ID_MAX_CHARS = 64;
/** 后端按执行 ID 取详情的只读路径（controller `@Controller("tasks")` + 全局 `/api`）。 */
const EXECUTION_DETAIL_PATH = '/api/tasks/executions';

/** 失败原因收窄成两枚，渲染层据此给人话（不是「不在本机」）。 */
export type LocalExecutionFailureCode = 'invalid' | 'unavailable';

export type LocalExecutionLookupEnvelope =
  | { ok: true; data: LocalExecutionLookupData }
  | { ok: false; error: string; code: LocalExecutionFailureCode };

export type LocalExecutionLookupData =
  | { found: true; executionId: string; taskId: string | null }
  | { found: false; executionId: string };

/** 本机历史记录的最小结构面（`history-paging` 的 HistoryEntry 结构上兼容）。 */
export interface LocalHistoryEntryLike {
  file?: string;
  record?: Record<string, unknown> | null;
}

export interface EmployeeLocalExecutionDeps {
  /** 本机工作目录（meta 目录的父级）；默认惰性取 ConfigStore.workDir。 */
  getWorkDir?: () => string | null;
  /** 本机历史记录读取；默认 `readHistoryEntries`。 */
  readEntries?: (metaDir: string) => Promise<readonly LocalHistoryEntryLike[]>;
  /** meta 缺真 taskId 时的可选补查；默认 acfRequest 只读执行详情，失败即 null。 */
  resolveTaskId?: (executionId: string) => Promise<string | null>;
}

// ── 纯函数：入参白名单 / 记录查找 / taskId 口径 ────────────────────────────

export type ExecutionIdParse =
  | { ok: true; executionId: string }
  | { ok: false; error: string };

/** 入参必须是 `{executionId}` 且值为 UUID 形状（去空白、限长，ASCII 之外的字符无法通过）。 */
export function parseExecutionIdInput(input: unknown): ExecutionIdParse {
  const record = input !== null && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown>
    : null;
  const raw = record?.executionId;
  if (typeof raw !== 'string') return { ok: false, error: 'invalid executionId' };
  const id = raw.trim();
  if (id === '' || id.length > EXECUTION_ID_MAX_CHARS) return { ok: false, error: 'invalid executionId' };
  if (!UUID_RE.test(id)) return { ok: false, error: 'invalid executionId' };
  return { ok: true, executionId: id };
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value.trim());
}

/**
 * 从本机历史记录里取**真** taskId：
 *  - 非 UUID / 缺字段 → null；
 *  - 与 executionId 相同 → null（那是 `normalizeEntry` 的兜底，不是任务 ID）。
 */
export function pickLocalTaskId(record: Record<string, unknown> | null | undefined): string | null {
  if (!record) return null;
  const raw = record.taskId;
  if (!isUuid(raw)) return null;
  const taskId = raw.trim();
  const executionId = typeof record.executionId === 'string' ? record.executionId.trim() : '';
  if (executionId && taskId.toLowerCase() === executionId.toLowerCase()) return null;
  return taskId;
}

export type LocalExecutionHit =
  | { found: true; executionId: string; taskId: string | null }
  | { found: false };

/**
 * 在既有本机历史记录里按 executionId 找这次执行（大小写不敏感，返回值用**记录里
 * 的原样 ID**——历史页按该字符串定位，不能让大小写漂移导致跳过去找不到）。
 * 坏 meta（corrupt/incomplete）只要文件对应同一执行 ID 也算「本机有这一行」：
 * 文件确实在本机，历史页会如实把它显示成读取失败，不替它编内容。
 */
export function findLocalExecution(
  entries: readonly LocalHistoryEntryLike[],
  executionId: string,
): LocalExecutionHit {
  const want = executionId.trim().toLowerCase();
  if (want === '') return { found: false };
  for (const entry of entries ?? []) {
    const record = entry?.record ?? null;
    if (!record) continue;
    const got = typeof record.executionId === 'string' ? record.executionId.trim() : '';
    if (got === '' || got.toLowerCase() !== want) continue;
    return { found: true, executionId: got, taskId: pickLocalTaskId(record) };
  }
  return { found: false };
}

// ── 默认依赖（惰性，import 本模块不产生 Electron 副作用） ───────────────────

interface ConfigGetter {
  get: (key: string) => unknown;
}

let cachedConfigStore: ConfigGetter | null = null;

function configStoreOrNull(): ConfigGetter | null {
  if (cachedConfigStore) return cachedConfigStore;
  try {
    // 与 acf-console/deps.ts 同款 lazy require：只在真 Electron 主进程里成立。
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('../config-store') as { ConfigStore: new () => ConfigGetter };
    cachedConfigStore = new mod.ConfigStore();
    return cachedConfigStore;
  } catch {
    return null; // 非 Electron 环境（selftest）走注入替身
  }
}

function defaultWorkDir(): string | null {
  const raw = configStoreOrNull()?.get('workDir');
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null;
}

async function defaultReadEntries(metaDir: string): Promise<readonly LocalHistoryEntryLike[]> {
  return readHistoryEntries(metaDir);
}

/** 只读补查 taskId：失败/未登录/坏形状一律 null，绝不因此把 found 改掉。 */
async function defaultResolveTaskId(executionId: string): Promise<string | null> {
  try {
    const res = await acfRequest<Record<string, unknown>>(
      `${EXECUTION_DETAIL_PATH}/${encodeURIComponent(executionId)}`,
    );
    if (!res.ok) return null;
    const data = res.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    return pickLocalTaskId({ taskId: data.taskId, executionId });
  } catch {
    return null;
  }
}

// ── 编排：本机历史查找（只读，不落盘） ─────────────────────────────────────

/**
 * 查这次执行是否在本机历史里。
 * 判断顺序：入参合法性 → 工作目录（读不到 = unavailable，不谎报 not found）
 * → meta 目录读取（抛错 = unavailable）→ 按 executionId 命中 → 可选补 taskId。
 */
export async function lookupLocalExecution(
  input: unknown,
  deps: EmployeeLocalExecutionDeps = {},
): Promise<LocalExecutionLookupEnvelope> {
  const parsed = parseExecutionIdInput(input);
  if (!parsed.ok) return { ok: false, code: 'invalid', error: parsed.error };

  const workDir = (deps.getWorkDir ?? defaultWorkDir)();
  const metaDir = workDir ? metaDirFor(workDir) : null;
  if (!metaDir) {
    return { ok: false, code: 'unavailable', error: 'local history unavailable: work dir is not configured' };
  }

  let entries: readonly LocalHistoryEntryLike[];
  try {
    entries = await (deps.readEntries ?? defaultReadEntries)(metaDir);
  } catch {
    return { ok: false, code: 'unavailable', error: 'local history unavailable: meta read failed' };
  }

  const hit = findLocalExecution(entries, parsed.executionId);
  if (!hit.found) return { ok: true, data: { found: false, executionId: parsed.executionId } };

  let taskId = hit.taskId;
  if (!taskId) {
    try {
      taskId = await (deps.resolveTaskId ?? defaultResolveTaskId)(hit.executionId);
    } catch {
      taskId = null;
    }
  }
  return { ok: true, data: { found: true, executionId: hit.executionId, taskId } };
}

// ── IPC 注册（由 ipc.ts 的 registerAcfConsoleIpcHandlers 调用一次） ──────────

/**
 * 注册唯一 channel `acfConsole:employeeLocalExecutionLookup`（复用 ipc.ts 里已
 * 包好 sender 闸的 acfIpc）。handler 自身永不抛：意外异常一律落成 {ok:false}。
 */
export function registerEmployeeLocalExecutionIpcHandlers(acfIpc: GuardedIpcMain): void {
  acfIpc.handle(EMPLOYEE_LOCAL_EXECUTION_CHANNEL, async (_event, input: unknown) => {
    try {
      return await lookupLocalExecution(input);
    } catch {
      return { ok: false as const, code: 'unavailable' as const, error: 'local execution lookup failed' };
    }
  });
}
