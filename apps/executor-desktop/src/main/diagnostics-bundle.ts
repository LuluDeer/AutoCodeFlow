/**
 * C12：一键导出**脱敏诊断包**（zip，仅本地落盘；不上传、不发任何网络请求）。
 *
 * 产物固定三个条目（常量清单，绝不递归工作目录）：
 *   · `health.json` — 健康面板的行/摘要投影（`buildHealthPanel` 的输出）＋ runtime
 *   · `logs.txt`    — 最近 500 行桌面端主日志尾（逐行脱敏后才打包）
 *   · `config.json` — `projectConfigForRead` 的配置投影（既有掩码）再经二次脱敏
 *
 * 三条纪律：
 *   1. **纯函数可测**：本模块零 Electron 依赖；现场由调用方（diagnostics-ipc.ts）
 *      注入，showSaveDialog / fs 也走依赖注入，selftest 用真临时目录直接驱动。
 *   2. **脱敏在打包前逐值做**：已知凭据真值、Bearer/JWT、凭据赋值、URL 查询串、
 *      绝对路径（复用 `ipc-error-sanitize` 的路径口径）全部在 JSON.stringify
 *      / 拼 logs.txt **之前**替换——输出里永远不会有原串。
 *   3. **只写用户选定的路径**：showSaveDialog 取消 ⇒ 一个字节都不落盘；
 *      写入走同目录临时文件 + 原子 rename，失败清理临时文件；返回值只有
 *      `fileName`（basename）与 `bytes`，**绝不回传绝对路径**。
 *
 * ZIP 复用既有 `agent/zip-writer.ts` 的 store-only 写入器（本地头 + 中央目录 +
 * EOCD，CRC32，UTF-8 名）——不再造第二份 ZIP 格式实现；`writeDiagnosticsZip`
 * 自己只负责「条目清单固定」这道闸。
 */
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { buildZip } from './agent/zip-writer';
import { projectConfigForRead } from './config-read-projection';
import { sanitizeLogText } from './ipc-error-sanitize';
import type { HealthPanel } from './health-panel';

/** health.json 的 format 标记（诊断包自己的版本号，与 acf-diagnostic/1 不同物）。 */
export const DIAGNOSTICS_BUNDLE_FORMAT = 'acf-diagnostics-bundle/1';

/** 固定条目清单（顺序即 zip 条目顺序）。**唯一的**允许进入诊断包的条目名集合。 */
export const DIAGNOSTICS_BUNDLE_ENTRY_NAMES = ['health.json', 'logs.txt', 'config.json'] as const;
export type DiagnosticsBundleEntryName = (typeof DIAGNOSTICS_BUNDLE_ENTRY_NAMES)[number];

/** 最近 N 行日志（口径同 notes：500 行）。 */
export const DIAGNOSTICS_LOG_MAX_LINES = 500;
/** 单行上限（与既有诊断报告的 DIAGNOSTIC_LOG_LINE_MAX_CHARS 同值）。 */
export const DIAGNOSTICS_LOG_LINE_MAX_CHARS = 2_000;
/**
 * logs.txt 的字节预算：zip-writer 单成员上限 1MB；留出余量（多字节字符下
 * 2000 字 × 500 行可到 3MB，必须再有字节闸）。
 */
export const DIAGNOSTICS_LOG_MAX_BYTES = 512 * 1024;
/** JSON 条目（config.json）的字节预算：超限时退化为有界键名摘要（zip 单成员上限 1MB）。 */
export const DIAGNOSTICS_JSON_MAX_BYTES = 512 * 1024;
/** 任意字符串字段的脱敏后长度上限。 */
export const DIAGNOSTICS_STRING_MAX_CHARS = 2_000;
/** 与 export-flows 的 DIAGNOSTIC_REDACTED / EXPORT_TOKEN_MASK 同值的哨兵。 */
export const DIAGNOSTICS_REDACTED = '******';

const MAX_DEPTH = 8;
const MAX_ARRAY_ITEMS = 100;
const MAX_OBJECT_KEYS = 200;
/**
 * 进入正则脱敏前的预截断：尾读窗口允许一条 8MB 的「超长单行」，直接跑一堆
 * 全局正则会卡主进程。32k 足以覆盖任何有意义的日志前缀，之后还会再截到
 * `maxChars`（默认 2000）。
 */
const PRE_REDACT_MAX_CHARS = 32_768;

/** JWT（header.payload.signature 的 base64url 三连）——口径同 acf-console/client.ts。 */
const JWT_RE = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
/** Bearer 凭据：`Bearer <token>` → `Bearer ***`。 */
const BEARER_RE = /Bearer\s+[^\s"',;]+/gi;
/** Basic 凭据：`Basic <base64>` → `Basic ***`（不在通用赋值规则里，免得吃掉 Bearer 词）。 */
const BASIC_RE = /\bBasic\s+[A-Za-z0-9+/=]{8,}/gi;
/** safeStorage 信封：accessEnc / refreshEnc 一律不落诊断包。 */
const AUTH_ENVELOPE_RE = /\b(accessEnc|refreshEnc)\s*[:=]\s*\S+/gi;
/**
 * 凭据赋值：`token=…` / `"password": "…"` / `apiKey: …`。
 * 值可以是带引号串（JSON 形态）或裸 token；只替换值，保留键名便于排障。
 * 刻意**不含** `authorization`：`Authorization: Bearer ***` 已被 BEARER_RE 处理，
 * 若这里再按「Authorization: 值」吃掉 Bearer 词，脱敏形态就变成不可辨认的 `*** ***`。
 */
const CREDENTIAL_ASSIGN_RE =
  /(\b(?:access[_-]?token|refresh[_-]?token|executor[_-]?token|api[_-]?key|client[_-]?secret|private[_-]?key|password|passwd|secret|token|session[_-]?id)\b["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&"']+)/gi;
/** 绝对 URL 的查询串整段替换（`…/x?token=abc&y=1` → `…/x?[redacted]`）。 */
const URL_QUERY_RE = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s?#"'<>]+)\?[^\s"'<>]*/gi;
/** 相对 URL / 任意 `?key=value` 里敏感参数的值。 */
const QUERY_PARAM_RE =
  /([?&])(?:access[_-]?token|refresh[_-]?token|executor[_-]?token|api[_-]?key|apikey|token|secret|password|passwd|signature|sig|auth|code)=[^&#\s"'<>]*/gi;
/**
 * 补漏：`path:/Users/alice/x` 这种「冒号后紧跟绝对路径」——既有 `sanitizeLogText`
 * 的 POSIX 规则用 lookbehind 排除了 `:`（为的是不误伤 URL 的 `//authority`），
 * 于是 `:/Users/...` 漏网。这里要求前缀不是 `/` 且后面不是 `/`，URL 的
 * `scheme://host/...` 不命中（host 后的 `/` 前是 host 字符，不在前缀集合里）。
 */
const SUPPLEMENTARY_ABS_PATH_RE = /(^|[\s"'`(=:,])\/(?!\/)[^\s"'<>()[\]{},;]+/g;

/** 现场注入：health 行/摘要、runtime、最近日志行、原始配置、已知凭据真值。 */
export interface DiagnosticsBundleInput {
  now?: Date | string;
  health?: HealthPanel | null;
  runtime?: DiagnosticsRuntimeSummary | null;
  logs?: readonly string[];
  config?: object | null;
  knownSecrets?: readonly string[];
}

/** 面板用得到的 runtime 投影（与 HealthPanelReport.runtime 同形）。 */
export interface DiagnosticsRuntimeSummary {
  appVersion: string;
  electronVersion: string;
  nodeVersion: string;
  platform: string;
  arch: string;
}

export interface DiagnosticsBundleEntry {
  name: DiagnosticsBundleEntryName;
  content: string;
}

export interface DiagnosticsBundle {
  entries: DiagnosticsBundleEntry[];
}

/** 把任意字符串按诊断包口径脱敏（已知真值 → 凭据形态 → URL 查询 → 绝对路径 → 截长）。 */
export function redactDiagnosticText(
  raw: string,
  knownSecrets: readonly string[] = [],
  maxChars: number = DIAGNOSTICS_STRING_MAX_CHARS,
): string {
  let out = typeof raw === 'string' ? raw : String(raw ?? '');
  // 先抹已知真值（字面 split/join，不跑正则）再做预截断：反过来可能在 32k
  // 边界把一条凭据切成半截，正则再也匹配不到完整值。
  for (const secret of knownSecrets) {
    // 与 export-flows.scrubKnownSecrets 同阈值：太短的值做全局替换会把正常文本打碎。
    if (typeof secret !== 'string' || secret.length < 6) continue;
    if (!out.includes(secret)) continue;
    out = out.split(secret).join(DIAGNOSTICS_REDACTED);
  }
  if (out.length > PRE_REDACT_MAX_CHARS) out = out.slice(0, PRE_REDACT_MAX_CHARS);
  out = out
    .replace(BEARER_RE, 'Bearer ***')
    .replace(BASIC_RE, 'Basic ***')
    .replace(JWT_RE, '<token>')
    .replace(AUTH_ENVELOPE_RE, '$1=***')
    .replace(CREDENTIAL_ASSIGN_RE, '$1******')
    .replace(URL_QUERY_RE, '$1?[redacted]')
    .replace(QUERY_PARAM_RE, '$1[redacted]')
    .replace(SUPPLEMENTARY_ABS_PATH_RE, '$1[path]');
  // 既有路径口径（POSIX 绝对路径 / Windows 盘符 / UNC / file URL / URL userinfo）
  // + 最终长度截断。放在最后：先抹凭据再截断，避免半截凭据漏网。
  return sanitizeLogText(out, Math.max(1, maxChars));
}

/** 深走任意投影值：字符串脱敏、非有限数归 null、数组/对象有界（不破坏结构）。 */
function sanitizeDiagnosticValue(value: unknown, secrets: readonly string[], depth = 0): unknown {
  if (typeof value === 'string') return redactDiagnosticText(value, secrets);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || value === null) return value;
  if (value === undefined) return null;
  if (depth >= MAX_DEPTH) return '[truncated]';
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => sanitizeDiagnosticValue(item, secrets, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>).slice(0, MAX_OBJECT_KEYS);
    for (const [key, item] of entries) {
      out[key] = sanitizeDiagnosticValue(item, secrets, depth + 1);
    }
    return out;
  }
  return redactDiagnosticText(String(value), secrets);
}

function normalizeGeneratedAt(now: Date | string | undefined): string {
  if (now instanceof Date && !Number.isNaN(now.getTime())) return now.toISOString();
  if (typeof now === 'string') {
    const parsed = Date.parse(now);
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  }
  return new Date(0).toISOString();
}

function buildHealthJson(
  health: HealthPanel | null | undefined,
  runtime: DiagnosticsRuntimeSummary | null | undefined,
  generatedAt: string,
  secrets: readonly string[],
): string {
  const panel =
    health && typeof health === 'object'
      ? { rows: Array.isArray(health.rows) ? health.rows : [], summary: health.summary ?? null }
      : null;
  const doc = {
    format: DIAGNOSTICS_BUNDLE_FORMAT,
    generatedAt,
    // 导出链路不做任何网络探测：adminApi / localHealthLive / adminRegistration
    // 等依赖探测的行如实为 unknown（unknown = 未取到，不代表失败）。
    networkProbes: 'skipped',
    runtime: runtime ?? null,
    health: panel,
  };
  return `${JSON.stringify(sanitizeDiagnosticValue(doc, secrets), null, 2)}\n`;
}

function buildLogsText(logs: readonly string[] | undefined, secrets: readonly string[]): string {
  const raw = Array.isArray(logs) ? logs : [];
  const windowed = raw.slice(-DIAGNOSTICS_LOG_MAX_LINES);
  const lines: string[] = [];
  for (const entry of windowed) {
    let line = typeof entry === 'string' ? entry : String(entry ?? '');
    if (line.endsWith('\r')) line = line.slice(0, -1);
    lines.push(redactDiagnosticText(line, secrets, DIAGNOSTICS_LOG_LINE_MAX_CHARS));
  }
  // 字节预算：超限时丢最旧的行（不是截断最新一行——诊断看的是「最近发生了什么」）。
  let total = 0;
  for (const line of lines) total += Buffer.byteLength(line, 'utf8') + 1;
  let start = 0;
  while (start < lines.length && total > DIAGNOSTICS_LOG_MAX_BYTES) {
    total -= Buffer.byteLength(lines[start], 'utf8') + 1;
    start += 1;
  }
  const kept = lines.slice(start);
  return kept.length === 0 ? '' : `${kept.join('\n')}\n`;
}

function buildConfigJson(config: object | null | undefined, secrets: readonly string[]): string {
  // 既有读面投影：字段白名单 + executorToken/provider 密钥掩码 + 用户视图/绝对路径键剔除。
  const projected = projectConfigForRead((config ?? {}) as object);
  // 再走一遍逐值脱敏：workDir / uvPath 等绝对路径、adminApiUrl 的查询串等一律不外带。
  const safe = sanitizeDiagnosticValue(projected, secrets) as Record<string, unknown>;
  const text = `${JSON.stringify(safe, null, 2)}\n`;
  if (Buffer.byteLength(text, 'utf8') <= DIAGNOSTICS_JSON_MAX_BYTES) return text;
  // 极端超大配置（白名单数组仍可很长）：退化为有界的键名摘要文档——只列键名
  // （白名单常量），不带任何值，也不会撞 zip-writer 的 1MB 单成员上限。
  const keys = Object.keys(safe).slice(0, 200);
  return `${JSON.stringify(
    { format: DIAGNOSTICS_BUNDLE_FORMAT, truncated: true, keys }, // mutation-residue-ok: 超限降级文档的显式截断标记，由字节上限分支决定
    null,
    2,
  )}\n`;
}

/**
 * 纯函数：把注入的 health/logs/config 组装成固定 3 个条目的诊断包。
 * 不读时钟/环境（`now` 由调用方注入；非法/缺省 → epoch 0，保证确定性）。
 */
export function buildDiagnosticsBundle(input: DiagnosticsBundleInput = {}): DiagnosticsBundle {
  const generatedAt = normalizeGeneratedAt(input.now);
  const secrets = Array.isArray(input.knownSecrets)
    ? input.knownSecrets.filter((value): value is string => typeof value === 'string')
    : [];
  return {
    entries: [
      { name: 'health.json', content: buildHealthJson(input.health, input.runtime, generatedAt, secrets) },
      { name: 'logs.txt', content: buildLogsText(input.logs, secrets) },
      { name: 'config.json', content: buildConfigJson(input.config, secrets) },
    ],
  };
}

/** 固定条目闸：数量恰好 3、名字逐位等于常量清单、内容是字符串。 */
function assertFixedDiagnosticsEntries(entries: readonly DiagnosticsBundleEntry[]): void {
  const expected = DIAGNOSTICS_BUNDLE_ENTRY_NAMES;
  if (!Array.isArray(entries) || entries.length !== expected.length) {
    throw new Error(
      `诊断包条目清单必须恰好 ${expected.length} 个（收到 ${Array.isArray(entries) ? entries.length : 'n/a'}）`,
    );
  }
  for (let index = 0; index < expected.length; index += 1) {
    const entry = entries[index];
    if (!entry || entry.name !== expected[index]) {
      throw new Error(`诊断包条目清单非法：第 ${index + 1} 项必须是 ${expected[index]}`);
    }
    if (typeof entry.content !== 'string') {
      throw new Error(`诊断包条目 ${entry.name} 的内容必须是字符串`);
    }
  }
}

/**
 * 固定清单的 store-only ZIP 写入器（复用既有 zip-writer 的格式实现）。
 * 任何不在常量清单里的条目都会在这里被拒绝——这是「不夹带用户文件」的最后一道闸。
 */
export function writeDiagnosticsZip(
  entries: readonly DiagnosticsBundleEntry[],
  now: Date = new Date(),
): Buffer {
  assertFixedDiagnosticsEntries(entries);
  return buildZip(
    entries.map((entry) => ({ name: entry.name, data: Buffer.from(entry.content, 'utf8') })),
    now,
  );
}

/** 诊断包文件名：acf-diagnostics-YYYYMMDD-HHmmss.zip（本地时区，与既有报告文件名同形）。 */
export function diagnosticsBundleFileName(now: Date): string {
  const yyyymmdd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const hh = String(now.getHours()).padStart(2, '0');
  const mi = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  return `acf-diagnostics-${yyyymmdd}-${hh}${mi}${ss}.zip`;
}

export interface DiagnosticsBundleSaveDialogOptions {
  title: string;
  defaultPath: string;
  filters: { name: string; extensions: string[] }[];
}

export interface DiagnosticsBundleSaveDialogResult {
  canceled: boolean;
  filePath?: string;
}

export interface DiagnosticsBundleHealthCollection {
  panel: HealthPanel | null;
  runtime?: DiagnosticsRuntimeSummary | null;
}

export interface ExportDiagnosticsBundleDeps {
  now?: () => Date;
  collectHealth: () => DiagnosticsBundleHealthCollection | Promise<DiagnosticsBundleHealthCollection>;
  collectLogs: () => readonly string[] | Promise<readonly string[]>;
  collectConfig: () => object | Promise<object>;
  collectKnownSecrets?: () => readonly string[] | Promise<readonly string[]>;
  showSaveDialog: (
    options: DiagnosticsBundleSaveDialogOptions,
  ) => Promise<DiagnosticsBundleSaveDialogResult>;
  /** `app.getPath('downloads')`：默认文件名的目录（用户仍可改选）。 */
  downloadsDir: string;
  dialogTitle?: string;
  writeFile?: (filePath: string, data: Buffer) => Promise<void>;
  renameFile?: (from: string, to: string) => Promise<void>;
  removeFile?: (filePath: string) => Promise<void>;
  nonce?: () => string;
  log?: (message: string) => void;
}

export interface ExportDiagnosticsBundleResult {
  saved: boolean;
  fileName?: string;
  bytes?: number;
}

function defaultNonce(): string {
  return `${process.pid.toString(36)}-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
}

/**
 * 编排：收集 → 打包（固定条目）→ showSaveDialog → 原子写盘。
 *
 * · 取消（或对话框没给路径）→ `{saved:false}`，**不写任何文件**；
 * · 失败（收集/打包/写盘）→ 抛错（IPC 层转 `{ok:false,error}`），临时文件已清理；
 * · 成功 → `{saved:true, fileName: basename, bytes}`，绝不返回绝对路径。
 */
export async function exportDiagnosticsBundle(
  deps: ExportDiagnosticsBundleDeps,
): Promise<ExportDiagnosticsBundleResult> {
  const now = deps.now ? deps.now() : new Date();
  const [health, logs, config, knownSecrets] = await Promise.all([
    Promise.resolve(deps.collectHealth()),
    Promise.resolve(deps.collectLogs()),
    Promise.resolve(deps.collectConfig()),
    deps.collectKnownSecrets
      ? Promise.resolve(deps.collectKnownSecrets())
      : Promise.resolve([] as readonly string[]),
  ]);

  const bundle = buildDiagnosticsBundle({
    now,
    health: health.panel,
    runtime: health.runtime ?? null,
    logs,
    config,
    knownSecrets,
  });
  const zip = writeDiagnosticsZip(bundle.entries, now);

  const chosen = await deps.showSaveDialog({
    title: deps.dialogTitle ?? '导出诊断包',
    defaultPath: path.join(deps.downloadsDir, diagnosticsBundleFileName(now)),
    filters: [{ name: 'ZIP', extensions: ['zip'] }],
  });
  if (!chosen || chosen.canceled || typeof chosen.filePath !== 'string' || chosen.filePath.trim() === '') {
    return { saved: false };
  }

  const target = chosen.filePath;
  const tempPath = `${target}.${deps.nonce ? deps.nonce() : defaultNonce()}.tmp`;
  const writeFile = deps.writeFile ?? ((filePath: string, data: Buffer) => fs.promises.writeFile(filePath, data));
  const renameFile = deps.renameFile ?? ((from: string, to: string) => fs.promises.rename(from, to));
  const removeFile = deps.removeFile ?? ((filePath: string) => fs.promises.rm(filePath, { force: true }));

  try {
    await writeFile(tempPath, zip);
    await renameFile(tempPath, target);
  } catch (err) {
    try {
      await removeFile(tempPath);
    } catch {
      /* 清理失败不掩盖原始错误 */
    }
    throw err;
  }
  deps.log?.(`diagnostics bundle exported (${zip.length} bytes)`);
  return { saved: true, fileName: path.basename(target), bytes: zip.length };
}
