/**
 * Wave 24 / C6：原生数字员工模块「询问本地目录」的可裸 Node 导入纯逻辑。
 *
 * 与单文件通道（employee-local-file-access-pure.ts）的关系：
 *  - 入参校验、票据解析、isCurrent 判据、结果归一、编排顺序**全部复用**单文件
 *    模块（`runEmployeeLocalFileAsk` 的 runtime 是注入式的，本模块只换 runtime）；
 *  - 本模块只补「目录」这一层：扩展名白名单、顶层枚举、逐文件 64 KiB 前缀、
 *    15360 字节（UTF-8）总预算聚合、确认摘要名与 scope=directory 的票据创建纯函数。
 *  - 不 import electron；只用 node:fs / node:path / node:util，selftest 可在裸
 *    Node 下用真临时目录逐条驱动。
 *
 * 安全纪律：
 *  - 只枚举给定目录的**顶层**普通文件（不递归）；目录本身是符号链接 → 拒绝；
 *    条目是符号链接 / 目录 / 设备等非普通文件 → 跳过；
 *  - 枚举与摘要阶段只读元数据（lstat），**不读正文**；正文只在原生确认「允许」
 *    且 decision=approved 之后由 `read` 读取；
 *  - 读前复核目录与每个候选文件的 dev/ino/size/mtimeNs/ctimeNs（防换包），打开
 *    时 O_NOFOLLOW + fstat 复核；任何不一致 → 整个 read 返回 null（fail-closed）；
 *  - 正文含 NUL 或非法 UTF-8 → 视为二进制跳过该文件；空白正文同样跳过；
 *  - 摘要/确认名只用目录 basename（不含完整路径），不写日志、不落盘。
 */
import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { TextDecoder } from 'node:util';
import type { BigIntStats } from 'node:fs';
import type { UiLocale } from '../ui-language';
import {
  singleLineForConsent,
  supportsSecureEmployeeFileReads,
} from '../workbench-local-file-access-reader';
import {
  EMPLOYEE_LOCAL_FILE_ERRORS,
  EMPLOYEE_LOCAL_FILE_SESSIONS_PATH,
  runEmployeeLocalFileAsk,
  type EmployeeLocalFileAskResponse,
  type EmployeeLocalFileAskRuntime,
  type EmployeeLocalFileTicketOutcome,
} from './employee-local-file-access-pure';

/** 与渲染层共享的字面量 channel（守卫在 acf-console/ipc.ts 的 createGuardedIpcMain 上）。 */
export const EMPLOYEE_LOCAL_DIRECTORY_ASK_CHANNEL = 'acfConsole:employeeLocalDirectoryAsk';

/**
 * 允许进入聚合的顶层文件扩展名（大小写不敏感）。
 * 与单文件通道不同：单文件由用户在系统选择器里点名，这里枚举整个目录，
 * 所以只收「明确是文本」的扩展名，其余（.ts/.sqlite/.zip/无扩展名）一律不读。
 */
export const EMPLOYEE_DIRECTORY_TEXT_EXTENSIONS = [
  '.txt',
  '.md',
  '.log',
  '.json',
  '.csv',
  '.yaml',
  '.yml',
  '.xml',
  '.ini',
  '.conf',
  '.toml',
] as const;

/** 一次最多纳入的文本文件数（按文件名升序取前 N 个）。 */
export const EMPLOYEE_DIRECTORY_MAX_FILES = 20;

/** 单文件最多读取的字节数；超过时只读前缀并加文件级截断标记。 */
export const EMPLOYEE_DIRECTORY_FILE_MAX_BYTES = 64 * 1024;

/**
 * 聚合文本总预算：**UTF-8 字节**（含小标题与截断标记）。
 *
 * 后端 `EmployeeLocalFileAnalysis.answer` 以 `Buffer.byteLength(text, 'utf8') > 16384`
 * 直接拒绝（DTO 的 @Length 按 UTF-16 码元是另一重判据）。中文 3 字节/字，按字符
 * 预算 16000 会让约 5400 个汉字就 400 —— 所以真正的硬约束是**字节**：这里取
 * 15360 字节（16384 留 1 KiB 余量），由主进程强制，不依赖服务端兜底。
 */
export const EMPLOYEE_DIRECTORY_TEXT_MAX_BYTES = 15_360;

/** 后端 DTO 的 UTF-16 码元上界（16384）的客户端余量；字节预算更强，码元数自然更小。 */
export const EMPLOYEE_DIRECTORY_TEXT_MAX_CHARS = 16_000;

/** 单文件超过 64 KiB 时的截断标记（追加在该文件正文之后）。 */
export const EMPLOYEE_DIRECTORY_FILE_TRUNCATION_MARKER =
  '\n\n[内容已截断：该文件超过 64 KiB，仅包含前 64 KiB / truncated at 64 KiB]';

/** 聚合文本超过 15360 字节（UTF-8）时的截断标记（追加在聚合文本末尾）。 */
export const EMPLOYEE_DIRECTORY_TOTAL_TRUNCATION_MARKER =
  '\n\n[目录文本已截断：达到 15360 字节（UTF-8）上限 / truncated at 15360 UTF-8 bytes]';

/** 合格文件多于 20 个时的省略标记（追加在聚合文本末尾，按剩余预算决定是否保留）。 */
export function employeeDirectoryOmittedMarker(count: number): string {
  const n = Math.max(0, Math.floor(count));
  return `\n\n[另有 ${n} 个合格文本文件未包含：每次最多读取 ${EMPLOYEE_DIRECTORY_MAX_FILES} 个 / ${n} more text files omitted: limit ${EMPLOYEE_DIRECTORY_MAX_FILES}]`;
}

const EXTENSION_SET: ReadonlySet<string> = new Set(EMPLOYEE_DIRECTORY_TEXT_EXTENSIONS);

/**
 * 扩展名白名单判据（大小写不敏感）。
 * 只接受不含路径分隔符的顶层文件名；`.` / `..` / 无 basename 的 `.txt` 一律拒绝。
 */
export function isEmployeeDirectoryTextName(name: unknown): name is string {
  if (typeof name !== 'string' || !name) return false;
  if (name.includes('/') || name.includes('\\') || name.includes('\0')) return false;
  if (name === '.' || name === '..') return false;
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return false;
  return EXTENSION_SET.has(name.slice(dot).toLowerCase());
}

/** 一个通过元数据筛选的顶层候选文件（pick 时捕获，不含正文）。 */
export interface EmployeeDirectoryCandidate {
  /** 用于 `### ` 小标题与摘要的显示名（已 singleLineForConsent，不含路径）。 */
  name: string;
  /** 绝对路径：只在主进程内部用于读取，绝不进入确认框 / 日志 / 渲染层。 */
  path: string;
  /** pick 时捕获的元数据，批准后读正文前用于复核（防换包）。 */
  stats: BigIntStats;
}

/** 目录元数据快照（只含展示名与候选元数据，不读正文）。 */
export interface EmployeeDirectoryInspection {
  /** 目录 basename（已 singleLineForConsent；根目录等为空串）。 */
  directoryName: string;
  /** 绝对路径（仅内部使用）。 */
  directoryPath: string;
  /** 目录本身的元数据（读前复核 dev/ino，拒绝被替换/变符号链接）。 */
  directoryStats: BigIntStats;
  /** 通过筛选并按文件名升序取前 20 个的候选（未读正文）。 */
  candidates: EmployeeDirectoryCandidate[];
  /** 合格但超过 20 个、被省略的文件数。 */
  omittedCount: number;
  /** 入选候选的字节总数（用于「约 M KiB」）。 */
  totalBytes: number;
}

/** 目录选择后的 `SelectedEmployeeFile` 形状（与单文件 flow 的 file 参数结构兼容）。 */
export interface SelectedEmployeeDirectory {
  /** 目录摘要名（目录名 + N 个文本文件，约 M KiB），直接进原生确认框。 */
  name: string;
  /** 批准后才调用：复核元数据 → 读顶层文件 → 聚合（超预算截断）。 */
  read: (signal: AbortSignal) => Promise<string | null>;
}

/** pick 返回的目录选择结果（与 EmployeeFileSelection 结构兼容）。 */
export type EmployeeDirectorySelection =
  | { status: 'selected'; file: SelectedEmployeeDirectory }
  | { status: 'cancelled' | 'unsupported' };

function sameDirectoryIdentity(expected: BigIntStats, current: BigIntStats): boolean {
  return current.isDirectory()
    && !current.isSymbolicLink()
    && expected.dev === current.dev
    && expected.ino === current.ino;
}

/** 文件元数据是否完全一致（dev/ino/size/mtime/ctime；任何一项变化都视为换包）。 */
function sameFileMetadata(expected: BigIntStats, current: BigIntStats): boolean {
  return current.isFile()
    && !current.isSymbolicLink()
    && expected.dev === current.dev
    && expected.ino === current.ino
    && expected.size === current.size
    && expected.mtimeNs === current.mtimeNs
    && expected.ctimeNs === current.ctimeNs;
}

/**
 * 顶层枚举（只读元数据）。
 *
 *  - `lstat` 目录本身：符号链接 / 非目录 → null（整个选择 rejected）；
 *  - 逐条目：dirent 先挡符号链接；扩展名白名单；再 lstat 复核 isFile（非普通
 *    文件、符号链接、ino=0、空文件均跳过）；
 *  - 按文件名升序（code unit，非 localeCompare，跨环境确定）取前 20 个，
 *    其余计入 omittedCount；
 *  - **绝不递归**：子目录本身被跳过，里面的文件看不到。
 */
export async function inspectEmployeeDirectory(
  directoryPath: string,
): Promise<EmployeeDirectoryInspection | null> {
  if (typeof directoryPath !== 'string' || !isAbsolute(directoryPath)) return null;
  try {
    const directoryStats = await lstat(directoryPath, { bigint: true });
    if (!directoryStats.isDirectory() || directoryStats.isSymbolicLink() || directoryStats.ino === 0n) {
      return null;
    }
    const entries = await readdir(directoryPath, { withFileTypes: true });
    const raw: Array<{ rawName: string; stats: BigIntStats }> = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (!isEmployeeDirectoryTextName(entry.name)) continue;
      let stats: BigIntStats;
      try {
        stats = await lstat(join(directoryPath, entry.name), { bigint: true });
      } catch {
        continue;
      }
      if (stats.isSymbolicLink() || !stats.isFile() || stats.ino === 0n) continue;
      // 空文件没有正文可聚合，不计入「N 个文本文件」，也不浪费确认框的信任。
      if (stats.size <= 0n) continue;
      raw.push({ rawName: entry.name, stats });
    }
    raw.sort((a, b) => (a.rawName < b.rawName ? -1 : a.rawName > b.rawName ? 1 : 0));
    const omittedCount = Math.max(0, raw.length - EMPLOYEE_DIRECTORY_MAX_FILES);
    const candidates: EmployeeDirectoryCandidate[] = raw
      .slice(0, EMPLOYEE_DIRECTORY_MAX_FILES)
      .map(({ rawName, stats }) => ({
        name: singleLineForConsent(rawName).trim() || rawName,
        path: join(directoryPath, rawName),
        stats,
      }));
    const totalBytes = candidates.reduce((sum, candidate) => sum + Number(candidate.stats.size), 0);
    return {
      directoryName: singleLineForConsent(basename(directoryPath)).trim(),
      directoryPath,
      directoryStats,
      candidates,
      omittedCount,
      totalBytes,
    };
  } catch {
    return null;
  }
}

/** 「约 M KiB」：向上取整，最小 1 KiB（空目录不会走到这里，candidates.length > 0）。 */
function approxKiB(totalBytes: number): number {
  return Math.max(1, Math.ceil(Math.max(0, totalBytes) / 1024));
}

/**
 * 确认摘要名：目录 basename + 「N 个文本文件，约 M KiB」。
 * 只含 basename，绝不拼完整路径；超过 20 个时补「另有 K 个未包含」。
 */
export function formatEmployeeDirectorySummary(
  inspection: Pick<EmployeeDirectoryInspection, 'directoryName' | 'candidates' | 'omittedCount' | 'totalBytes'>,
  locale: UiLocale = 'zh',
): string {
  const directoryName = inspection.directoryName.trim()
    || (locale === 'en' ? 'Selected folder' : '所选目录');
  const count = inspection.candidates.length;
  const kib = approxKiB(inspection.totalBytes);
  if (locale === 'en') {
    const omitted = inspection.omittedCount > 0 ? `; ${inspection.omittedCount} more not included` : '';
    return `${directoryName} (${count} text file${count === 1 ? '' : 's'}, ~${kib} KiB${omitted})`;
  }
  const omitted = inspection.omittedCount > 0 ? `；另有 ${inspection.omittedCount} 个未包含` : '';
  return `${directoryName}（${count} 个文本文件，约 ${kib} KiB${omitted}）`;
}

/** 聚合输入的一段（正文已读，truncated 表示该文件只读了 64 KiB 前缀）。 */
export interface EmployeeDirectoryTextPart {
  name: string;
  text: string;
  truncated?: boolean;
}

/**
 * 按 UTF-8 字节截断，但只在**码点边界**切：逐码点累计 Buffer.byteLength，
 * 放不下下一个码点就停（不会切出半个多字节字符，也不会切出孤立代理）。
 */
function sliceUtf8ToBytes(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value;
  let out = '';
  let used = 0;
  for (const codePoint of value) {
    const bytes = Buffer.byteLength(codePoint, 'utf8');
    if (used + bytes > maxBytes) break;
    out += codePoint;
    used += bytes;
  }
  return out;
}

/**
 * 目录聚合：每文件 `### <文件名>\n<正文>`，段间空行；按传入顺序（调用方已按
 * 文件名升序）拼接。UTF-8 字节数超过 budgetBytes 时按码点安全截到
 * `budgetBytes - 总截断标记字节数` 并追加明确的总截断标记，保证
 * `Buffer.byteLength(result, 'utf8') ≤ budgetBytes`（码元数自然更小）。
 */
export function aggregateEmployeeDirectoryText(
  parts: ReadonlyArray<EmployeeDirectoryTextPart>,
  omittedCount = 0,
  budgetBytes: number = EMPLOYEE_DIRECTORY_TEXT_MAX_BYTES,
): string {
  const blocks: string[] = [];
  for (const part of parts) {
    const name = singleLineForConsent(part.name).trim();
    const truncated = part.truncated === true ? EMPLOYEE_DIRECTORY_FILE_TRUNCATION_MARKER : '';
    blocks.push(`### ${name}\n${part.text}${truncated}`);
  }
  if (omittedCount > 0) blocks.push(employeeDirectoryOmittedMarker(omittedCount));
  const full = blocks.join('\n\n');
  if (Buffer.byteLength(full, 'utf8') <= budgetBytes) return full;
  const marker = EMPLOYEE_DIRECTORY_TOTAL_TRUNCATION_MARKER;
  const markerBytes = Buffer.byteLength(marker, 'utf8');
  if (budgetBytes <= markerBytes) return sliceUtf8ToBytes(full, budgetBytes);
  return `${sliceUtf8ToBytes(full, budgetBytes - markerBytes)}${marker}`;
}

type CandidateReadOutcome =
  | { kind: 'text'; text: string; truncated: boolean }
  | { kind: 'skip' }
  | { kind: 'changed' };

/**
 * 读一个候选文件（批准之后才调用）。
 *
 *  - open 用 O_RDONLY | O_NOFOLLOW | O_NONBLOCK：换包成符号链接会 ELOOP；
 *  - 打开后 fstat 复核 pick 时元数据，读完再 fstat 复核（mtime/ctime/size/ino）；
 *  - 超过 64 KiB 只读前 64 KiB 前缀（decoder stream:true 容忍被切断的多字节字符）；
 *  - NUL 或非法 UTF-8 → skip（二进制）；空白 → skip；
 *  - 元数据不一致 / 打开失败 → changed（整个目录 read fail-closed）。
 */
async function readEmployeeDirectoryCandidate(
  candidate: EmployeeDirectoryCandidate,
  signal: AbortSignal,
): Promise<CandidateReadOutcome> {
  if (signal.aborted) return { kind: 'changed' };
  try {
    const file = await open(candidate.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await file.stat({ bigint: true });
      if (!sameFileMetadata(candidate.stats, before)) return { kind: 'changed' };
      const size = Number(candidate.stats.size);
      const truncated = candidate.stats.size > BigInt(EMPLOYEE_DIRECTORY_FILE_MAX_BYTES);
      const wanted = truncated ? EMPLOYEE_DIRECTORY_FILE_MAX_BYTES : size;
      const buffer = Buffer.alloc(wanted);
      let length = 0;
      while (length < wanted) {
        if (signal.aborted) return { kind: 'changed' };
        const { bytesRead } = await file.read(buffer, length, wanted - length, length);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      const after = await file.stat({ bigint: true });
      if (!sameFileMetadata(candidate.stats, after)) return { kind: 'changed' };
      if (length !== wanted) return { kind: 'changed' };
      const bytes = buffer.subarray(0, length);
      if (bytes.includes(0)) return { kind: 'skip' };
      let text: string;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: truncated });
      } catch {
        return { kind: 'skip' };
      }
      if (!text.trim()) return { kind: 'skip' };
      return { kind: 'text', text, truncated };
    } finally {
      await file.close();
    }
  } catch {
    return { kind: 'changed' };
  }
}

/**
 * 批准后的目录读取：先复核目录与**所有**候选的元数据（任何一项变了就整个
 * fail-closed 返回 null，不读也不发），再逐个读取、跳过二进制，最后聚合。
 * 若一个可用文本都没有（全二进制 / 全空白 / 全空）→ null（handler 折成 unsupported）。
 */
export async function readEmployeeDirectoryText(
  inspection: EmployeeDirectoryInspection,
  signal: AbortSignal,
  budgetBytes: number = EMPLOYEE_DIRECTORY_TEXT_MAX_BYTES,
): Promise<string | null> {
  if (signal.aborted) return null;
  try {
    const currentDirectory = await lstat(inspection.directoryPath, { bigint: true });
    if (!sameDirectoryIdentity(inspection.directoryStats, currentDirectory)) return null;
    for (const candidate of inspection.candidates) {
      if (signal.aborted) return null;
      let current: BigIntStats;
      try {
        current = await lstat(candidate.path, { bigint: true });
      } catch {
        return null;
      }
      if (!sameFileMetadata(candidate.stats, current)) return null;
    }
    const parts: EmployeeDirectoryTextPart[] = [];
    for (const candidate of inspection.candidates) {
      if (signal.aborted) return null;
      const outcome = await readEmployeeDirectoryCandidate(candidate, signal);
      if (outcome.kind === 'changed') return null;
      if (outcome.kind === 'text') {
        parts.push({ name: candidate.name, text: outcome.text, truncated: outcome.truncated });
      }
    }
    if (parts.length === 0) return null;
    // 读完再复核一次目录身份：读取期间目录被替换/移走 → 整单放弃。
    const finalDirectory = await lstat(inspection.directoryPath, { bigint: true });
    if (!sameDirectoryIdentity(inspection.directoryStats, finalDirectory)) return null;
    const text = aggregateEmployeeDirectoryText(parts, inspection.omittedCount, budgetBytes);
    return text.trim() ? text : null;
  } catch {
    return null;
  }
}

/**
 * 目录选择后的捕获：只做元数据枚举（不读正文），返回确认摘要名与延迟 read。
 * 目录是符号链接 / 非目录 / 无合格文件（含全空文件）/ 平台不支持安全只读 → null
 * （wiring 折成 pick 的 `unsupported`，不弹确认、不读正文）。
 */
export async function captureSelectedEmployeeDirectory(
  directoryPath: string,
  locale: UiLocale = 'zh',
): Promise<SelectedEmployeeDirectory | null> {
  if (!supportsSecureEmployeeFileReads()) return null;
  const inspection = await inspectEmployeeDirectory(directoryPath);
  if (!inspection || inspection.candidates.length === 0) return null;
  return {
    name: formatEmployeeDirectorySummary(inspection, locale),
    read: (signal) => readEmployeeDirectoryText(inspection, signal),
  };
}

/** 可注入的 `acfRequest` 结构子集（selftest 用假 fetch，wiring 注入真 acfRequest）。 */
export type EmployeeLocalDirectoryRequest = (
  path: string,
  options: { method?: string; body?: unknown },
) => Promise<{ ok: true; data: unknown } | { ok: false; error: string }>;

/**
 * 目录级票据创建：`POST /api/employee-desk/local-file-access/sessions/:sessionId`
 * 且 body 必须是 `{scope:'directory'}`（与单文件流程的空 body 区分）。
 * 失败一律折算成 `unavailable` 的静态文案（不回显中台原文、不落路径）。
 */
export async function createEmployeeLocalDirectoryTicket(
  sessionId: string,
  request: EmployeeLocalDirectoryRequest,
): Promise<EmployeeLocalFileTicketOutcome> {
  if (typeof sessionId !== 'string' || !sessionId) {
    return { ok: false, error: EMPLOYEE_LOCAL_FILE_ERRORS.invalidInput };
  }
  try {
    const result = await request(
      `${EMPLOYEE_LOCAL_FILE_SESSIONS_PATH}/${encodeURIComponent(sessionId)}`,
      { method: 'POST', body: { scope: 'directory' } },
    );
    if (!result.ok) {
      return { ok: false, error: EMPLOYEE_LOCAL_FILE_ERRORS.ticketRejected, unavailable: true };
    }
    return { ok: true, data: result.data };
  } catch {
    return { ok: false, error: EMPLOYEE_LOCAL_FILE_ERRORS.ticketRejected, unavailable: true };
  }
}

/**
 * 目录级「询问」的编排入口：与单文件完全同一条流程（入参校验 → canOpen →
 * 建票据 → 票据形状/时效校验 → handle[bind/pick/confirm/decision/read/answer]）。
 * 仅 createTicket 的 body 由 wiring 换成 scope=directory；其余语义一致。
 */
export function runEmployeeLocalDirectoryAsk(
  input: unknown,
  runtime: EmployeeLocalFileAskRuntime,
): Promise<EmployeeLocalFileAskResponse> {
  return runEmployeeLocalFileAsk(input, runtime);
}
