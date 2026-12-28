/**
 * C13 员工会话离线缓存 —— **纯逻辑**（不 import electron / fs，可在裸 Node 单测）。
 *
 * 缺口（`notes/客户端与执行器缺口-r57.md` C13）：`SessionPane` 刷新失败只 `setError`，
 * 切会话即清空，应用重启后没有「上次看到的会话」⇒ 内网/移动场景断一次就丢上下文。
 *
 * 本模块只做四件事，全部是纯函数：
 *  1. **入参白名单**：sessionId 必须 UUID 形状（`parseSessionId`）；
 *  2. **清洗**：把服务端 detail 收窄成 `SessionDetailView` 的字段集
 *     （session/steps/toolCalls/childrenCount），并逐串做敏感模式替换
 *     （口径对齐 `client.ts::sanitizeText`：Bearer / JWT / accessEnc / refreshEnc；
 *     另加 password|secret|token|apiKey 键值对、sk-/gh*_ 前缀、绝对 URL 查询串）——
 *     落盘文件里**不允许**出现任何凭据或签名直链；
 *  3. **限额**：单条快照 512KB（超限拒绝保存）、最多 40 条（按最近写入淘汰）、
 *     文档总量上限 8MB（防止 40×512KB 把整份 JSON 撑到 20MB）；
 *  4. **文档读写模型**：坏 JSON → null（绝不抛），条目按 sessionId 覆盖写。
 *
 * 磁盘、原子写、0600 权限、串行队列在 `employee-session-cache.ts`（electron 侧）里。
 */
import * as path from 'node:path';

/** userData 下的专用缓存文件（不含用户输入片段，路径不可被 sessionId 影响）。 */
export const EMPLOYEE_SESSION_CACHE_FILE = 'employee-session-cache.json';
export const EMPLOYEE_SESSION_CACHE_VERSION = 1;

/** 单条快照字节上限（序列化后）；超限**拒绝保存**，不截断、不伪造残缺快照。 */
export const EMPLOYEE_SESSION_CACHE_MAX_DETAIL_BYTES = 512 * 1024;
/** 最多缓存多少个会话（按最近写入淘汰）。 */
export const EMPLOYEE_SESSION_CACHE_MAX_ENTRIES = 40;
/** 整份文档的字节上限（超出时从最旧条目开始淘汰，至少保留 1 条）。 */
export const EMPLOYEE_SESSION_CACHE_MAX_TOTAL_BYTES = 8 * 1024 * 1024;

/** 与后端 sessionId 长度上限同源（`employee-ipc` 侧 120）。 */
const SESSION_ID_MAX_CHARS = 120;
/** 与后端 AgentSessionDetailResponseDto 的量级对齐；超出部分丢弃并留计数。 */
const STEPS_MAX = 500;
const TOOL_CALLS_MAX = 500;
/** 单串上限：step.content 可能很长（渲染整段），其余字段短。 */
const STEP_CONTENT_MAX_CHARS = 200_000;
const STEP_SUMMARY_MAX_CHARS = 4_000;
const TOOL_ERROR_MAX_CHARS = 2_000;
const TITLE_MAX_CHARS = 1_024;
const SESSION_SUMMARY_MAX_CHARS = 20_000;
const SHORT_FIELD_MAX_CHARS = 512;

const UUID_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * 敏感串替换表（顺序有意义：先整段凭据，再键值对，最后 URL 查询串）。
 * `sanitizeText` 只做前三条 + 500 字截断；这里必须覆盖「键值对形状」与
 * 「绝对 URL 的签名查询串」，否则 detail 里的 `downloadUrl?signature=…` 会落盘。
 */
const SENSITIVE_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/Bearer\s+\S+/gi, 'Bearer ***'],
  [/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '<token>'],
  [/accessEnc[=:]\s*\S+/gi, 'accessEnc=***'],
  [/refreshEnc[=:]\s*\S+/gi, 'refreshEnc=***'],
  [
    /(password|passwd|secret|token|access[_-]?key|api[_-]?key|authorization)\s*[:=]\s*[^\s,;}"']+/gi,
    '$1=***',
  ],
  [/sk-[A-Za-z0-9_-]{8,}/g, '<secret>'],
  [/gh[pousr]_[A-Za-z0-9_-]{8,}/g, '<secret>'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '<private-key>'],
  // 绝对 URL 一律去掉查询串（downloadUrl / preview 直链的签名参数都在这里）。
  [/(\bhttps?:\/\/[^\s"'<>?#]+)\?[^\s"'<>#]*/gi, '$1'],
];

/** 单个字符串的敏感模式替换（不截断；截断由调用方按字段口径做）。 */
export function sanitizeCacheText(value: string): string {
  if (typeof value !== 'string' || value === '') return '';
  let out = value;
  for (const [pattern, replacement] of SENSITIVE_RULES) out = out.replace(pattern, replacement);
  return out;
}

export function isUuidShapedSessionId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= SESSION_ID_MAX_CHARS &&
    UUID_RE.test(value)
  );
}

/** IPC 入参 `{sessionId}`（或裸串）→ 归一 UUID；非法一律 null（调用方 fail-closed）。 */
export function parseSessionId(input: unknown): string | null {
  const raw =
    typeof input === 'string'
      ? input
      : isRecord(input) && typeof input.sessionId === 'string'
        ? input.sessionId
        : null;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return isUuidShapedSessionId(trimmed) ? trimmed.toLowerCase() : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 字符串归一：清洗 → 去首尾空白 → 上限截断；空串 / 非串 → null（与 model.ts 的 str 同口径）。 */
function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const clean = sanitizeCacheText(value).trim();
  if (!clean) return null;
  return clean.length > max ? clean.slice(0, max) : clean;
}

/** `content` 允许空串但要清洗；只有真串才留，非串一律 null（不透传任意对象）。 */
function contents(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const clean = sanitizeCacheText(value);
  return clean.length > max ? clean.slice(0, max) : clean;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// ── 快照结构（与 renderer/employee/model.ts 的 SessionDetailView 逐字段对齐）────

export interface CachedSessionStep {
  id: string;
  seq: number;
  role: string;
  content: string | null;
  summary: string | null;
  createdAt: string | null;
}

export interface CachedToolCall {
  id: string;
  toolName: string;
  status: string;
  errorMessage: string | null;
  durationMs: number | null;
  createdAt: string | null;
}

export interface CachedSessionSnapshot {
  session: {
    id: string;
    status: string;
    title: string | null;
    summary: string | null;
    errorMessage: string | null;
    waitingFor: string | null;
  };
  steps: CachedSessionStep[];
  toolCalls: CachedToolCall[];
  childrenCount: number;
}

export interface SanitizeSnapshotOptions {
  maxSteps?: number;
  maxToolCalls?: number;
}

/**
 * 服务端 detail（或其渲染层视图）→ 可落盘快照。
 *
 * 纪律：**白名单投影**（只读已知字段），任何未知字段（token/secret/Authorization/
 * downloadUrl 原文之类）自然消失；字符串逐条过敏感规则。session.id 必须是 UUID 形状，
 * 否则整份拒绝（返回 null）——缓存键必须是 UUID，避免脏键污染文件。
 */
export function sanitizeCachedSessionSnapshot(
  raw: unknown,
  options: SanitizeSnapshotOptions = {},
): CachedSessionSnapshot | null {
  if (!isRecord(raw) || !isRecord(raw.session)) return null;
  const session = raw.session;
  const sessionId = text(session.id, SESSION_ID_MAX_CHARS);
  if (!sessionId || !isUuidShapedSessionId(sessionId)) return null;

  const steps: CachedSessionStep[] = [];
  const maxSteps = options.maxSteps ?? STEPS_MAX;
  if (Array.isArray(raw.steps)) {
    for (const row of raw.steps) {
      if (steps.length >= maxSteps) break;
      if (!isRecord(row)) continue;
      const stepId = text(row.id, SHORT_FIELD_MAX_CHARS);
      if (!stepId) continue;
      steps.push({
        id: stepId,
        seq: finiteNumber(row.seq) ?? 0,
        role: text(row.role, SHORT_FIELD_MAX_CHARS) ?? 'assistant',
        content: contents(row.content, STEP_CONTENT_MAX_CHARS),
        summary: text(row.summary, STEP_SUMMARY_MAX_CHARS),
        createdAt: text(row.createdAt, SHORT_FIELD_MAX_CHARS),
      });
    }
  }
  steps.sort((a, b) => a.seq - b.seq);

  const toolCalls: CachedToolCall[] = [];
  const maxToolCalls = options.maxToolCalls ?? TOOL_CALLS_MAX;
  if (Array.isArray(raw.toolCalls)) {
    for (const row of raw.toolCalls) {
      if (toolCalls.length >= maxToolCalls) break;
      if (!isRecord(row)) continue;
      const callId = text(row.id, SHORT_FIELD_MAX_CHARS);
      const toolName = text(row.toolName, SHORT_FIELD_MAX_CHARS);
      if (!callId || !toolName) continue;
      toolCalls.push({
        id: callId,
        toolName,
        status: text(row.status, SHORT_FIELD_MAX_CHARS) ?? 'unknown',
        errorMessage: text(row.errorMessage, TOOL_ERROR_MAX_CHARS),
        durationMs: finiteNumber(row.durationMs),
        createdAt: text(row.createdAt, SHORT_FIELD_MAX_CHARS),
      });
    }
  }

  // childrenCount 来自后端 children 数组长度（渲染层已投影成数字时直接采用）。
  const childrenCount =
    finiteNumber(raw.childrenCount) ??
    (Array.isArray(raw.children) ? raw.children.length : 0);

  return {
    session: {
      id: sessionId.toLowerCase(),
      status: text(session.status, SHORT_FIELD_MAX_CHARS) ?? 'unknown',
      title: text(session.title, TITLE_MAX_CHARS),
      summary: text(session.summary, SESSION_SUMMARY_MAX_CHARS),
      errorMessage: text(session.errorMessage, TOOL_ERROR_MAX_CHARS),
      waitingFor: text(session.waitingFor, SHORT_FIELD_MAX_CHARS),
    },
    steps,
    toolCalls,
    childrenCount,
  };
}

/** 序列化后的 UTF-8 字节数（Node `Buffer` 在裸 Node 与 Electron 主进程里都在）。 */
export function employeeSessionSnapshotBytes(snapshot: unknown): number {
  return Buffer.byteLength(JSON.stringify(snapshot), 'utf8');
}

// ── 文档模型 ────────────────────────────────────────────────────────────────

export interface EmployeeSessionCacheEntry {
  sessionId: string;
  /** ISO 时间串；同时用作「最近使用」排序键。 */
  savedAt: string;
  snapshot: CachedSessionSnapshot;
}

export interface EmployeeSessionCacheDocument {
  version: number;
  entries: EmployeeSessionCacheEntry[];
}

export function emptyEmployeeSessionCacheDocument(): EmployeeSessionCacheDocument {
  return { version: EMPLOYEE_SESSION_CACHE_VERSION, entries: [] };
}

/** `<dir>/employee-session-cache.json`；dir 由调用方（生产 userData，测试临时目录）决定。 */
export function employeeSessionCacheFilePath(dir: string): string {
  return path.join(dir, EMPLOYEE_SESSION_CACHE_FILE);
}

/**
 * 读盘文本 → 文档；坏 JSON / 坏形状一律 null（**绝不抛**）。
 *
 * 这里只做**结构校验**（键是不是 UUID、数组是不是数组），不做逐串清洗：
 * 文档最多 40 条 8MB，每次读都全量清洗会拖慢失败路径；单条快照在
 * `readEmployeeSessionCacheEntry` 返回前再洗一次（落盘已洗，读时是二次防线）。
 */
export function parseEmployeeSessionCacheDocument(
  raw: string,
): EmployeeSessionCacheDocument | null {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.entries)) return null;
  const entries: EmployeeSessionCacheEntry[] = [];
  for (const row of parsed.entries) {
    if (!isRecord(row)) continue;
    const sessionId = parseSessionId(row.sessionId);
    if (!sessionId) continue;
    if (typeof row.savedAt !== 'string') continue;
    if (!isRecord(row.snapshot) || !isRecord(row.snapshot.session)) continue;
    const snapshotSessionId = parseSessionId(row.snapshot.session.id);
    if (!snapshotSessionId || snapshotSessionId !== sessionId) continue;
    entries.push({
      sessionId,
      savedAt: row.savedAt,
      // 结构已校验；逐串清洗在读取单条时再做（见上）。
      snapshot: row.snapshot as unknown as CachedSessionSnapshot,
    });
  }
  const version =
    typeof parsed.version === 'number' && Number.isFinite(parsed.version)
      ? parsed.version
      : EMPLOYEE_SESSION_CACHE_VERSION;
  return { version, entries };
}

export function serializeEmployeeSessionCacheDocument(
  document: EmployeeSessionCacheDocument,
): string {
  return JSON.stringify(document);
}

/** 取某会话的快照：键必须匹配（大小写不敏感）+ 二次清洗，任何不符 → null。 */
export function readEmployeeSessionCacheEntry(
  document: EmployeeSessionCacheDocument | null,
  sessionId: string,
): CachedSessionSnapshot | null {
  const id = parseSessionId({ sessionId });
  if (!id || !document) return null;
  const entry = document.entries.find((row) => row.sessionId === id);
  if (!entry) return null;
  const snapshot = sanitizeCachedSessionSnapshot(entry.snapshot);
  if (!snapshot || snapshot.session.id !== id) return null;
  return snapshot;
}

export interface TrimOptions {
  maxEntries?: number;
  maxTotalBytes?: number;
}

/**
 * 淘汰：① 去重（同一 sessionId 只留第一条=最新）；② 按 savedAt 倒序；
 * ③ 条数上限；④ 总量上限（至少留 1 条，绝不为了限额把文档清成空）。
 */
export function trimEmployeeSessionCacheDocument(
  document: EmployeeSessionCacheDocument,
  options: TrimOptions = {},
): EmployeeSessionCacheDocument {
  const maxEntries = clampLimit(options.maxEntries, EMPLOYEE_SESSION_CACHE_MAX_ENTRIES, 1);
  const maxTotalBytes = clampLimit(
    options.maxTotalBytes,
    EMPLOYEE_SESSION_CACHE_MAX_TOTAL_BYTES,
    1,
  );
  const seen = new Set<string>();
  const unique: EmployeeSessionCacheEntry[] = [];
  for (const entry of document.entries) {
    if (seen.has(entry.sessionId)) continue;
    seen.add(entry.sessionId);
    unique.push(entry);
  }
  // 稳定排序：savedAt 相同（同一毫秒）时保留原顺序。
  unique.sort((a, b) => (a.savedAt < b.savedAt ? 1 : a.savedAt > b.savedAt ? -1 : 0));
  const kept = unique.slice(0, maxEntries);
  while (kept.length > 1) {
    let total = 0;
    for (const entry of kept) total += employeeSessionSnapshotBytes(entry.snapshot);
    if (total <= maxTotalBytes) break;
    kept.pop();
  }
  return {
    version:
      typeof document.version === 'number' && Number.isFinite(document.version)
        ? document.version
        : EMPLOYEE_SESSION_CACHE_VERSION,
    entries: kept,
  };
}

function clampLimit(value: unknown, fallback: number, min: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.trunc(value));
}

export type CachePutRejection = 'invalid_session' | 'invalid_snapshot' | 'too_large';

export interface UpsertParams extends SanitizeSnapshotOptions, TrimOptions {
  document: EmployeeSessionCacheDocument | null;
  detail: unknown;
  /** 注入时钟（selftest 可断言排序）；默认 Date.now。 */
  now?: number;
  maxDetailBytes?: number;
}

export interface UpsertResult {
  document: EmployeeSessionCacheDocument;
  saved: boolean;
  /** saved=false 时的原因；超限/坏形状都**不动**原文档。 */
  reason?: CachePutRejection;
}

/**
 * 插入/覆盖一条快照（**纯**函数：返回新文档，不写盘）。
 *
 * 三种拒绝：非法 detail 形状（invalid_snapshot）、session.id 非 UUID（invalid_session）、
 * 序列化后超过单条上限（too_large）。拒绝时原文档原样返回（不会丢已有快照）。
 */
export function upsertEmployeeSessionCacheEntry(params: UpsertParams): UpsertResult {
  const base = params.document ?? emptyEmployeeSessionCacheDocument();
  const snapshot = sanitizeCachedSessionSnapshot(params.detail, {
    maxSteps: params.maxSteps,
    maxToolCalls: params.maxToolCalls,
  });
  if (!snapshot) return { document: base, saved: false, reason: 'invalid_snapshot' };
  const sessionId = parseSessionId({ sessionId: snapshot.session.id });
  if (!sessionId) return { document: base, saved: false, reason: 'invalid_session' };
  const maxDetailBytes = clampLimit(
    params.maxDetailBytes,
    EMPLOYEE_SESSION_CACHE_MAX_DETAIL_BYTES,
    1,
  );
  if (employeeSessionSnapshotBytes(snapshot) > maxDetailBytes) {
    return { document: base, saved: false, reason: 'too_large' };
  }
  const now = typeof params.now === 'number' && Number.isFinite(params.now) ? params.now : Date.now();
  const savedAt = new Date(now).toISOString();
  const others = base.entries.filter((row) => row.sessionId !== sessionId);
  const next = trimEmployeeSessionCacheDocument(
    { version: base.version, entries: [{ sessionId, savedAt, snapshot }, ...others] },
    { maxEntries: params.maxEntries, maxTotalBytes: params.maxTotalBytes },
  );
  return { document: next, saved: true };
}

export interface ClearResult {
  document: EmployeeSessionCacheDocument;
  cleared: number;
}

/** 删一条（sessionId 合法时）或全部（sessionId 为 null）；返回删除条数。 */
export function clearEmployeeSessionCacheEntry(
  document: EmployeeSessionCacheDocument | null,
  sessionId: string | null,
): ClearResult {
  const base = document ?? emptyEmployeeSessionCacheDocument();
  if (!sessionId) {
    return { document: emptyEmployeeSessionCacheDocument(), cleared: base.entries.length };
  }
  const id = parseSessionId({ sessionId });
  if (!id) return { document: base, cleared: 0 };
  const kept = base.entries.filter((row) => row.sessionId !== id);
  return {
    document: { version: base.version, entries: kept },
    cleared: base.entries.length - kept.length,
  };
}

/** 文档里已缓存多少条（selftest/日志用；不落盘）。 */
export function employeeSessionCacheEntryCount(
  document: EmployeeSessionCacheDocument | null,
): number {
  return document ? document.entries.length : 0;
}
