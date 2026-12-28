/**
 * Wave 42 DESK-1 & UX-F8：Quick-Ask 悬浮启动器 IPC（6 条字面量 guarded channel）。
 *
 *   · acfConsole:quickAskClipboardRead → { ok:true, data:{ text, truncated } }（≤8KB）
 *   · quickAsk:readClipboardImage      → { ok:true, data:{ dataUrl, bytes, width, height } | null }（PNG ≤2MB，空图 null）
 *   · quickAsk:readDroppedFileExcerpt  → { ok:true, data:{ name, text, truncated } }（安全只读文本摘录 ≤16KB，不泄露路径）
 *   · acfConsole:quickAskTogglePin     → { ok:true, data:{ pinned } }
 *   · acfConsole:quickAskHide          → { ok:true, data:null }
 *   · acfConsole:quickAskExpand        → { ok:true, data:{ delivered } }
 *       focus 主窗口并给主窗口渲染层推 `quick-ask:expand`（白名单载荷；
 *       成功后隐藏 quick-ask 窗口）。
 *
 * 注册：由 lead 在 main/index.ts 的 registerIpcHandlers() 之后调用
 *   registerQuickAskIpc();
 * 无参调用会用独立 guarded ipcMain（sender 白名单与 acfConsole 同源策略）注册 6 条
 * handler，并预创建隐藏的 quick-ask 窗口（零延迟首次唤起）；若传入既有 acfIpc 则复用。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { app, BrowserWindow, clipboard, ipcMain as electronIpcMain, nativeImage } from 'electron';
import {
  createGuardedIpcMain,
  isTrustedSenderUrl,
  type GuardedIpcMain,
  type TrustedSenderPolicy,
} from './ipc-sender-guard';
import { sanitizeIpcError } from './ipc-error-sanitize';
import log from './logger';
import { windowManager } from './index';
import { resolveRendererIndex } from './window-manager';
import {
  getQuickAskWindow,
  hideQuickAskWindow,
  preloadQuickAskWindow,
  toggleQuickAskPin,
} from './quick-ask-window';
import {
  EMPLOYEE_FILE_MAX_BYTES,
  captureSelectedEmployeeFile,
  supportsSecureEmployeeFileReads,
  type SelectedEmployeeFile,
} from './workbench-local-file-access-reader';
import {
  EMPLOYEE_EXCERPT_MAX_CHARS,
  employeeExcerptFileName,
  truncateEmployeeExcerpt,
} from './acf-console/employee-local-file-excerpt-pure';

export const QUICK_ASK_CLIPBOARD_READ_CHANNEL = 'acfConsole:quickAskClipboardRead' as const;
export const QUICK_ASK_READ_CLIPBOARD_IMAGE_CHANNEL = 'quickAsk:readClipboardImage' as const;
export const QUICK_ASK_READ_DROPPED_FILE_EXCERPT_CHANNEL = 'quickAsk:readDroppedFileExcerpt' as const;
export const QUICK_ASK_TOGGLE_PIN_CHANNEL = 'acfConsole:quickAskTogglePin' as const;
export const QUICK_ASK_HIDE_CHANNEL = 'acfConsole:quickAskHide' as const;
export const QUICK_ASK_EXPAND_CHANNEL = 'acfConsole:quickAskExpand' as const;
/** 主进程 → 主窗口渲染层的深链通知（preload 的 quickAsk.onExpand 订阅）。 */
export const QUICK_ASK_EXPAND_EVENT = 'quick-ask:expand' as const;
export const QUICK_ASK_CLIPBOARD_MAX_BYTES = 8 * 1024;
export const QUICK_ASK_CLIPBOARD_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const QUICK_ASK_CLIPBOARD_IMAGE_MAX_EDGE = 4096;
export const QUICK_ASK_CLIPBOARD_IMAGE_MAX_PIXELS =
  QUICK_ASK_CLIPBOARD_IMAGE_MAX_EDGE * QUICK_ASK_CLIPBOARD_IMAGE_MAX_EDGE;
export const QUICK_ASK_DROPPED_FILE_MAX_BYTES = EMPLOYEE_FILE_MAX_BYTES;
export const QUICK_ASK_DROPPED_EXCERPT_MAX_CHARS = EMPLOYEE_EXCERPT_MAX_CHARS;
export const QUICK_ASK_PROMPT_MAX_CHARS = 2000;

const QUICK_ASK_CLIPBOARD_PNG_DATA_URL_PREFIX = 'data:image/png;base64,';
const QUICK_ASK_FILE_PATH_MAX_CHARS = 4_096;
const QUICK_ASK_DROPPED_FILE_READ_TIMEOUT_MS = 5_000;
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const SAFE_PLAYBOOK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export const QUICK_ASK_EXPAND_TABS = [
  'status',
  'logs',
  'history',
  'apps',
  'console',
  'employee',
  'workbench',
  'config',
] as const;
export type QuickAskExpandTab = (typeof QUICK_ASK_EXPAND_TABS)[number];
const QUICK_ASK_EXPAND_TAB_SET: ReadonlySet<string> = new Set(QUICK_ASK_EXPAND_TABS);

/** 拖放摘录允许的文本/源码扩展名白名单（排除二进制、媒体、可执行与密钥/环境/凭据文件）。 */
const QUICK_ASK_ALLOWED_TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
  '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.jsonl', '.xml', '.yaml', '.yml',
  '.toml', '.ini', '.cfg', '.conf', '.log', '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx',
  '.mts', '.cts', '.py', '.rb', '.go', '.rs', '.java', '.kt', '.kts', '.c', '.cc', '.cpp',
  '.h', '.hpp', '.cs', '.php', '.sh', '.bash', '.zsh', '.fish', '.sql', '.html', '.htm',
  '.css', '.scss', '.less', '.vue', '.svelte', '.graphql', '.gql', '.proto', '.diff',
  '.patch', '.tex', '.rst', '.properties', '.gradle', '.cmake', '.tf', '.hcl', '.nix',
  '.lua', '.r', '.swift', '.dart', '.scala', '.ex', '.exs', '.erl', '.clj', '.pl', '.pm',
  '.ps1', '.dockerfile', '.gitignore', '.gitattributes', '.editorconfig', '.nvmrc',
  '.prettierrc', '.eslintrc',
]);

/** 拖放摘录严格禁止的敏感文件名（精确匹配，小写）。 */
const QUICK_ASK_SENSITIVE_EXACT_NAMES: ReadonlySet<string> = new Set([
  '.npmrc',
  '.env',
  '.pypirc',
  '.netrc',
  '_netrc',
  '.git-credentials',
  'id_rsa',
  'id_ed25519',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519_sk',
  'id_ecdsa_sk',
]);

/** 拖放摘录严格禁止的敏感文件名前缀（匹配 `<prefix>*`，如 `.env.local` / `.env.json` / `id_rsa.txt`）。 */
const QUICK_ASK_SENSITIVE_DOT_PREFIXES: readonly string[] = [
  '.env.',
  '.npmrc.',
  '.pypirc.',
  '.netrc.',
  '_netrc.',
  '.git-credentials.',
  'id_rsa.',
  'id_ed25519.',
  'id_dsa.',
  'id_ecdsa.',
  'id_ed25519_sk.',
  'id_ecdsa_sk.',
];

/** 拖放摘录严格禁止的敏感扩展名 / 后缀（小写）。 */
const QUICK_ASK_SENSITIVE_SUFFIXES: readonly string[] = [
  '.pem',
  '.key',
  '.npmrc',
  '.pypirc',
  '.netrc',
];

/** 拖放摘录严格禁止的敏感目录段（任意层级出现均拒绝，大小写不敏感）。 */
const QUICK_ASK_SENSITIVE_DIR_SEGMENTS: ReadonlySet<string> = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
]);

/** 常见无扩展名纯文本文件名白名单（小写匹配）。 */
const QUICK_ASK_ALLOWED_EXTENSIONLESS_NAMES: ReadonlySet<string> = new Set([
  'readme', 'license', 'licence', 'changelog', 'contributing', 'makefile', 'dockerfile',
  'procfile', 'gemfile', 'rakefile', 'brewfile', 'vagrantfile', 'justfile', 'cname',
  'authors', 'notice', 'todo',
]);

export interface QuickAskClipboardImageResizeOptions {
  width?: number;
  height?: number;
  quality?: 'good' | 'better' | 'best';
}

export interface QuickAskClipboardImageLike {
  isEmpty(): boolean;
  toPNG(): Buffer;
  getSize(): { width: number; height: number };
  resize?(options: QuickAskClipboardImageResizeOptions): QuickAskClipboardImageLike;
}

export interface QuickAskWindowLike {
  webContents: unknown;
  isDestroyed?: () => boolean;
}

export interface QuickAskClipboardImageData {
  dataUrl: string;
  bytes: number;
  width: number;
  height: number;
}

export interface QuickAskDroppedFileExcerptData {
  name: string;
  text: string;
  truncated: boolean;
}

export interface QuickAskExpandPayload {
  target: 'employee' | 'local';
  sessionId?: string;
  employeeId?: string;
  prompt?: string;
  tab?: QuickAskExpandTab;
  playbookId?: string;
}

interface QuickAskIpcSuccess<T> {
  ok: true;
  data: T;
}

interface QuickAskIpcFailure {
  ok: false;
  error: string;
}

type QuickAskIpcResult<T> = QuickAskIpcSuccess<T> | QuickAskIpcFailure;

export interface QuickAskIpcDeps {
  clipboard?: {
    readText(): string | Promise<string>;
    readImage?: () => QuickAskClipboardImageLike | Promise<QuickAskClipboardImageLike | null>;
  };
  captureFile?: (filePath: string) => Promise<SelectedEmployeeFile | null>;
  supportsSecureRead?: () => boolean;
  getQuickAskWindow?: () => QuickAskWindowLike | null;
  getUserDataDir?: () => string | null;
  hide?: () => void;
  togglePin?: () => boolean;
  focusMain?: () => void;
  notifyRenderer?: (payload: QuickAskExpandPayload) => boolean;
  preload?: () => void;
}

/**
 * 截断剪贴板文本到 UTF-8 字节上限（不切断多字节字符，不产生替换符）。
 * 返回实际文本与是否发生截断。
 */
export function boundQuickAskClipboardText(
  raw: unknown,
  maxBytes: number = QUICK_ASK_CLIPBOARD_MAX_BYTES,
): { text: string; truncated: boolean } {
  if (typeof raw !== 'string' || raw.length === 0) return { text: '', truncated: false }; // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
  const limit = Math.max(1, Math.floor(maxBytes));
  const encoded = Buffer.from(raw, 'utf8');
  if (encoded.length <= limit) return { text: raw, truncated: false }; // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
  let end = limit;
  // UTF-8 continuation bytes are 10xxxxxx；回退到字符首字节边界。
  while (end > 0 && (encoded[end] & 0xc0) === 0x80) end -= 1;
  return { text: encoded.subarray(0, end).toString('utf8'), truncated: true }; // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
}

function readClipboardImageDimensions(
  image: QuickAskClipboardImageLike,
): { ok: true; width: number; height: number } | { ok: false } {
  if (typeof image.getSize !== 'function') {
    return { ok: true, width: 0, height: 0 };
  }
  const rawSize = image.getSize();
  if (!rawSize || typeof rawSize !== 'object') {
    return { ok: true, width: 0, height: 0 };
  }
  if (
    (typeof rawSize.width === 'number' && !Number.isFinite(rawSize.width)) ||
    (typeof rawSize.height === 'number' && !Number.isFinite(rawSize.height))
  ) {
    return { ok: false };
  }
  const width = typeof rawSize.width === 'number' && rawSize.width > 0 ? Math.trunc(rawSize.width) : 0;
  const height = typeof rawSize.height === 'number' && rawSize.height > 0 ? Math.trunc(rawSize.height) : 0;
  return { ok: true, width, height };
}

function exceedsClipboardImagePixelLimit(width: number, height: number): boolean {
  return (
    width > QUICK_ASK_CLIPBOARD_IMAGE_MAX_EDGE ||
    height > QUICK_ASK_CLIPBOARD_IMAGE_MAX_EDGE ||
    width * height > QUICK_ASK_CLIPBOARD_IMAGE_MAX_PIXELS
  );
}

/**
 * 读取剪贴板图片并编码为 PNG DataURL：空图返回 `{ ok: true, data: null }`，
 * 在主线程同步调用 `toPNG()` 前先校验尺寸（超过单边 4096 或 4096*4096 像素先按比例降采样，
 * 无 resize 能力或降采样后仍超限时拒绝），再按 Base64 4/3 膨胀率预判原始 PNG 上限，
 * 避免 5K/8K 剪贴板大图触发主线程 OOM 与无意义的大 Base64 分配。
 */
export function readQuickAskClipboardImageData(
  image: QuickAskClipboardImageLike | null | undefined,
  maxBytes: number = QUICK_ASK_CLIPBOARD_IMAGE_MAX_BYTES,
): QuickAskIpcResult<QuickAskClipboardImageData | null> {
  if (!image || typeof image.isEmpty !== 'function' || image.isEmpty()) {
    return { ok: true, data: null };
  }
  const limit = Math.max(1, Math.floor(maxBytes));
  const maxRawBytes = Math.floor(
    ((limit - QUICK_ASK_CLIPBOARD_PNG_DATA_URL_PREFIX.length) * 3) / 4,
  );
  if (maxRawBytes <= 0) {
    return { ok: false, error: 'clipboard image exceeds 2MB limit' };
  }

  const initialSize = readClipboardImageDimensions(image);
  if (!initialSize.ok) {
    return { ok: false, error: 'clipboard image dimensions are invalid' };
  }
  let workingImage: QuickAskClipboardImageLike = image;
  let { width, height } = initialSize;
  if (exceedsClipboardImagePixelLimit(width, height)) {
    if (typeof image.resize !== 'function' || width <= 0 || height <= 0) {
      return { ok: false, error: 'clipboard image dimensions exceed 4096px limit' };
    }
    const edgeScale = Math.min(
      QUICK_ASK_CLIPBOARD_IMAGE_MAX_EDGE / width,
      QUICK_ASK_CLIPBOARD_IMAGE_MAX_EDGE / height,
    );
    const areaScale = Math.sqrt(QUICK_ASK_CLIPBOARD_IMAGE_MAX_PIXELS / (width * height));
    const scale = Math.min(1, edgeScale, areaScale);
    const targetWidth = Math.max(1, Math.floor(width * scale));
    const targetHeight = Math.max(1, Math.floor(height * scale));
    const resized = image.resize({
      width: targetWidth,
      height: targetHeight,
      quality: 'good',
    });
    if (!resized || typeof resized.isEmpty !== 'function' || resized.isEmpty()) {
      return { ok: false, error: 'clipboard image dimensions exceed 4096px limit' };
    }
    const resizedSize = readClipboardImageDimensions(resized);
    if (!resizedSize.ok || exceedsClipboardImagePixelLimit(resizedSize.width, resizedSize.height)) {
      return { ok: false, error: 'clipboard image dimensions exceed 4096px limit' };
    }
    workingImage = resized;
    width = resizedSize.width;
    height = resizedSize.height;
  }

  const png = workingImage.toPNG();
  if (!Buffer.isBuffer(png) || png.byteLength === 0) {
    return { ok: true, data: null };
  }
  if (png.byteLength > maxRawBytes) {
    return { ok: false, error: 'clipboard image exceeds 2MB limit' };
  }
  const dataUrl = `${QUICK_ASK_CLIPBOARD_PNG_DATA_URL_PREFIX}${png.toString('base64')}`;
  if (Buffer.byteLength(dataUrl, 'utf8') > limit) {
    return { ok: false, error: 'clipboard image exceeds 2MB limit' };
  }
  return {
    ok: true,
    data: {
      dataUrl,
      bytes: png.byteLength,
      width,
      height,
    },
  };
}

/**
 * 敏感凭据/私钥文件名黑名单判定（BUG-PLAT-01）：
 * 拒绝 `.npmrc`、`.env`、`.env.*`、`.pypirc`、`.netrc`、`.git-credentials`、
 * `id_rsa`/`id_ed25519`、`*.pem`/`*.key` 等，优先于扩展名白名单生效。
 */
export function isSensitiveQuickAskFileName(rawName: string): boolean {
  if (typeof rawName !== 'string') return false;
  const base = path.basename(rawName.replace(/\\/g, '/')).trim();
  if (!base || base === '.' || base === '..') return false;
  const lower = base.toLowerCase();
  const canonical = lower.replace(/[. ]+$/, '');
  for (const candidate of canonical && canonical !== lower ? [lower, canonical] : [lower]) {
    if (QUICK_ASK_SENSITIVE_EXACT_NAMES.has(candidate)) return true;
    if (QUICK_ASK_SENSITIVE_DOT_PREFIXES.some((prefix) => candidate.startsWith(prefix))) {
      return true;
    }
    if (QUICK_ASK_SENSITIVE_SUFFIXES.some((suffix) => candidate.endsWith(suffix))) {
      return true;
    }
  }
  return false;
}

function normalizePathForCompare(rawPath: string): string {
  const resolved = path.resolve(rawPath);
  return process.platform === 'win32' || process.platform === 'darwin'
    ? resolved.toLowerCase()
    : resolved;
}

function isPathWithinDirectory(candidatePath: string, rootDir: string): boolean {
  const trimmedRoot = rootDir.trim();
  if (!trimmedRoot) return false;
  const candidate = normalizePathForCompare(candidatePath);
  const root = normalizePathForCompare(trimmedRoot).replace(/[\\/]+$/, '');
  if (!root) return false;
  return candidate === root || candidate.startsWith(`${root}${path.sep}`);
}

/**
 * 敏感路径黑名单判定（BUG-PLAT-01）：
 * 拒绝敏感文件名、敏感目录段（`.ssh`/`.aws`/`.gnupg`/`.kube`/`.docker`）
 * 以及 Electron `userData` 目录及其任意子路径。
 */
export function isSensitiveQuickAskPath(
  candidatePath: string,
  blockedRoots: readonly string[] = [],
): boolean {
  if (typeof candidatePath !== 'string' || !candidatePath.trim()) return true;
  if (isSensitiveQuickAskFileName(candidatePath)) return true;
  const segments = new Set<string>();
  for (const raw of [candidatePath, path.resolve(candidatePath)]) {
    for (const part of raw.split(/[\\/]+/)) {
      const normalized = part.trim().replace(/[. ]+$/, '').toLowerCase();
      if (normalized) segments.add(normalized);
    }
  }
  for (const seg of segments) {
    if (QUICK_ASK_SENSITIVE_DIR_SEGMENTS.has(seg)) return true;
  }
  for (const root of blockedRoots) {
    if (root && isPathWithinDirectory(candidatePath, root)) return true;
  }
  return false;
}

function defaultGetUserDataDir(): string | null {
  try {
    if (app && typeof app.getPath === 'function') {
      const dir = app.getPath('userData');
      if (typeof dir === 'string' && dir.trim()) return dir.trim();
    }
  } catch {
    // app 尚未就绪或无 Electron 运行时（bare Node selftest）
  }
  return null;
}

async function resolveBlockedRoots(userDataDir: string | null): Promise<string[]> {
  if (!userDataDir || !userDataDir.trim()) return [];
  const resolved = path.resolve(userDataDir.trim());
  const roots = [resolved];
  try {
    const realRoot = await fs.promises.realpath(resolved);
    if (realRoot && !roots.includes(realRoot)) roots.push(realRoot);
  } catch {
    // userData 目录尚不存在时保留词法路径校验即可
  }
  return roots;
}

/**
 * 拖放文件名白名单判定：只看 basename，不信任目录路径。
 * 先走敏感凭据/私钥黑名单，再放行常见 UTF-8 文本/源码/配置扩展名与无扩展名纯文本文件，
 * 拒绝二进制/可执行/密钥/凭据文件。
 */
export function isAllowedQuickAskTextFileName(rawName: string): boolean {
  if (typeof rawName !== 'string') return false;
  const base = path.basename(rawName.replace(/\\/g, '/')).trim();
  if (!base || base === '.' || base === '..') return false;
  if (isSensitiveQuickAskFileName(base)) return false;
  const lower = base.toLowerCase();
  const ext = path.extname(lower);
  if (ext) return QUICK_ASK_ALLOWED_TEXT_EXTENSIONS.has(ext);
  // 点开头但无第二段扩展名（如 `.gitignore` / `.editorconfig`）：在 extname('') 分支按全名判白名单。
  if (lower.startsWith('.')) return QUICK_ASK_ALLOWED_TEXT_EXTENSIONS.has(lower);
  return QUICK_ASK_ALLOWED_EXTENSIONLESS_NAMES.has(lower);
}

function extractDroppedFilePath(input: unknown): string | null {
  const raw = typeof input === 'string'
    ? input
    : input && typeof input === 'object' && !Array.isArray(input)
      ? (input as { filePath?: unknown }).filePath
      : null;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > QUICK_ASK_FILE_PATH_MAX_CHARS) return null;
  if (trimmed.includes('\u0000')) return null;
  if (!path.isAbsolute(trimmed)) return null;
  return trimmed;
}

/**
 * 安全只读摘录拖入的本机文本文件：
 *  - 先走敏感文件名/敏感目录/Electron `userData` 黑名单 + 父目录/目标 realpath 复核（防符号链接绕过）；
 *  - 复用 `captureSelectedEmployeeFile`（`O_NOFOLLOW | O_NONBLOCK`、常规文件、≤16KB、
 *    TOCTOU `sameFile` 复核、NUL 字节拒绝、严格 UTF-8 解码）；
 *  - 叠加文本文件名白名单与 `employeeExcerptFileName` / `truncateEmployeeExcerpt`；
 *  - 绝不向渲染层透出完整绝对目录路径，仅返回单行化文件名与摘录正文。
 */
export async function readQuickAskDroppedFileExcerpt(
  input: unknown,
  deps: Pick<QuickAskIpcDeps, 'captureFile' | 'supportsSecureRead' | 'getUserDataDir'> = {},
): Promise<QuickAskIpcResult<QuickAskDroppedFileExcerptData>> {
  const filePath = extractDroppedFilePath(input);
  if (!filePath) {
    return { ok: false, error: 'dropped file path is invalid' };
  }
  const normalizedPath = path.resolve(filePath);
  const userDataDir = (deps.getUserDataDir ?? defaultGetUserDataDir)();
  const blockedRoots = await resolveBlockedRoots(userDataDir);
  if (isSensitiveQuickAskPath(normalizedPath, blockedRoots)) {
    return { ok: false, error: 'sensitive or restricted file path is not allowed' };
  }
  const baseName = path.basename(normalizedPath);
  if (!isAllowedQuickAskTextFileName(baseName)) {
    return { ok: false, error: 'only plain text or source files are supported' };
  }
  const supportsSecure = deps.supportsSecureRead ?? supportsSecureEmployeeFileReads;
  if (!supportsSecure()) {
    return { ok: false, error: 'secure local file reading is unavailable on this platform' };
  }
  let pathToCapture = normalizedPath;
  try {
    const realParent = await fs.promises.realpath(path.dirname(normalizedPath));
    const resolvedViaParent = path.join(realParent, baseName);
    if (isSensitiveQuickAskPath(resolvedViaParent, blockedRoots)) {
      return { ok: false, error: 'sensitive or restricted file path is not allowed' };
    }
    try {
      const realTarget = await fs.promises.realpath(resolvedViaParent);
      if (
        isSensitiveQuickAskPath(realTarget, blockedRoots) ||
        !isAllowedQuickAskTextFileName(path.basename(realTarget))
      ) {
        return { ok: false, error: 'sensitive or restricted file path is not allowed' };
      }
    } catch {
      // 目标不存在或无权限时交由下方 capture/O_NOFOLLOW 统一 fail-closed
    }
    pathToCapture = resolvedViaParent;
  } catch {
    if (!deps.captureFile) {
      return { ok: false, error: 'file must be a regular UTF-8 text file within 16 KB' };
    }
  }
  const capture = deps.captureFile ?? captureSelectedEmployeeFile;
  const selected = await capture(pathToCapture);
  if (!selected) {
    return { ok: false, error: 'file must be a regular UTF-8 text file within 16 KB' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), QUICK_ASK_DROPPED_FILE_READ_TIMEOUT_MS);
  timer.unref?.();
  try {
    const text = await selected.read(controller.signal);
    if (typeof text !== 'string' || !text.trim()) {
      return { ok: false, error: 'file is empty or not valid UTF-8 text' };
    }
    const name = employeeExcerptFileName(selected.name);
    if (!name) {
      return { ok: false, error: 'invalid file name' };
    }
    const excerpt = truncateEmployeeExcerpt(text, QUICK_ASK_DROPPED_EXCERPT_MAX_CHARS);
    if (!excerpt.text.trim()) {
      return { ok: false, error: 'file is empty or not valid UTF-8 text' };
    }
    return {
      ok: true,
      data: {
        name,
        text: excerpt.text,
        truncated: excerpt.truncated,
      },
    };
  } catch {
    return { ok: false, error: 'failed to read dropped file excerpt' };
  } finally {
    clearTimeout(timer);
  }
}

function readSafeId(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!SAFE_ID_RE.test(trimmed)) return null;
  return trimmed;
}

function readSafePlaybookId(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!SAFE_PLAYBOOK_ID_RE.test(trimmed)) return null;
  return trimmed;
}

function readExpandTab(value: unknown): QuickAskExpandTab | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!QUICK_ASK_EXPAND_TAB_SET.has(trimmed)) return null;
  return trimmed as QuickAskExpandTab;
}

/** 字面量白名单归一：非法形状一律 null（fail-closed，不产生副作用）。 */
export function normalizeQuickAskExpandInput(raw: unknown): QuickAskExpandPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;

  const tab = readExpandTab(record.tab);
  if (tab === null) return null;
  const playbookId = readSafePlaybookId(record.playbookId);
  if (playbookId === null) return null;

  let target: 'employee' | 'local';
  if (record.target === 'employee' || record.target === 'local') {
    target = record.target;
  } else if (record.target === undefined && (tab !== undefined || playbookId !== undefined)) {
    target = tab === 'employee' ? 'employee' : 'local';
  } else {
    return null;
  }

  const sessionId = readSafeId(record.sessionId);
  if (sessionId === null) return null;
  const employeeId = readSafeId(record.employeeId);
  if (employeeId === null) return null;
  if (target === 'local' && employeeId !== undefined) return null;

  let prompt: string | undefined;
  if (record.prompt !== undefined) {
    if (typeof record.prompt !== 'string') return null;
    const trimmed = record.prompt.trim();
    if (trimmed.length > QUICK_ASK_PROMPT_MAX_CHARS) return null;
    if (trimmed.length > 0) prompt = trimmed;
  }

  return {
    target,
    ...(sessionId ? { sessionId } : {}),
    ...(employeeId ? { employeeId } : {}),
    ...(prompt ? { prompt } : {}),
    ...(tab ? { tab } : {}),
    ...(playbookId ? { playbookId } : {}),
  };
}

function trustedSenderPolicy(): TrustedSenderPolicy {
  return {
    devServerUrl: process.env.VITE_DEV_SERVER_URL ?? null,
    rendererIndexPath: resolveRendererIndex(),
  };
}

function hashOfUrl(rawUrl: string): string {
  const index = rawUrl.indexOf('#');
  return index >= 0 ? rawUrl.slice(index) : '';
}

function hashRouteKey(rawUrl: string): string {
  const hash = hashOfUrl(rawUrl);
  const queryIndex = hash.indexOf('?');
  return queryIndex >= 0 ? hash.slice(0, queryIndex) : hash;
}

export function isTrustedMainRendererUrl(
  url: string,
  options: { isStatusWindow?: boolean } = {},
): boolean {
  if (url === '') return false;
  if (!isTrustedSenderUrl(url, trustedSenderPolicy())) return false;
  const routeHash = hashRouteKey(url);
  if (routeHash === '#quick-ask' || routeHash === '#wizard') return false;
  // P1 #4：仅对非主状态窗的独立员工 popout 窗排除 `#employee`；主状态窗本身停在 `#employee` 时仍可接收展开事件。
  if (routeHash === '#employee' && options.isStatusWindow !== true) return false;
  return true;
}

/**
 * 主窗口渲染层候选：可信来源 + 主 frame 所在页，排除向导/非主状态窗的员工独立窗/quick-ask 自身。
 * 员工独立窗口与主窗口都渲染同一个 entry，靠入口 hash 与 statusWin 身份区分。
 * 冷启动场景下 `focusOrOpenStatus()` 刚创建主状态窗时 `wc.getURL()` 仍为空串，此时允许命中
 * 主状态窗并在 `did-finish-load` 后再二次校验 URL 后投递。
 */
export function isMainRendererWindow(win: BrowserWindow, statusWin: BrowserWindow | null): boolean {
  if (win.isDestroyed()) return false;
  const wc = win.webContents;
  if (wc.isDestroyed()) return false;
  let url = '';
  try {
    url = wc.getURL();
  } catch {
    return false;
  }
  const isStatusWindow = statusWin !== null && win === statusWin;
  if (url === '') {
    return statusWin !== null ? isStatusWindow : wc.isLoading();
  }
  return isTrustedMainRendererUrl(url, { isStatusWindow });
}

export function sendExpandToWindow(
  win: BrowserWindow,
  payload: QuickAskExpandPayload,
  statusWin: BrowserWindow | null = null,
): boolean {
  if (win.isDestroyed()) return false;
  const wc = win.webContents;
  if (wc.isDestroyed()) return false;
  const isStatusWindow = statusWin !== null && win === statusWin;
  const send = (): void => {
    if (win.isDestroyed() || wc.isDestroyed()) return;
    let loadedUrl = '';
    try {
      loadedUrl = wc.getURL();
    } catch {
      return;
    }
    if (!isTrustedMainRendererUrl(loadedUrl, { isStatusWindow })) return;
    wc.send(QUICK_ASK_EXPAND_EVENT, payload);
  };
  try {
    let currentUrl = '';
    try {
      currentUrl = wc.getURL();
    } catch {
      currentUrl = '';
    }
    if (wc.isLoading() || currentUrl === '') {
      wc.once('did-finish-load', send);
    } else {
      send();
    }
    return true;
  } catch (err: unknown) {
    log.warn(
      `[quick-ask] expand notify failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return false;
  }
}

function defaultNotifyRenderer(payload: QuickAskExpandPayload): boolean {
  const quickAskWin = getQuickAskWindow();
  const statusWin =
    typeof windowManager?.getStatusWindow === 'function' ? windowManager.getStatusWindow() : null;
  const candidates = new Set<BrowserWindow>(BrowserWindow.getAllWindows());
  if (statusWin && !statusWin.isDestroyed()) candidates.add(statusWin);
  let delivered = false;
  for (const win of candidates) {
    if (win === quickAskWin) continue;
    if (!isMainRendererWindow(win, statusWin)) continue;
    if (sendExpandToWindow(win, payload, statusWin)) delivered = true;
  }
  return delivered;
}

function defaultFocusMain(): void {
  windowManager.focusOrOpenStatus();
}

function createOwnGuardedIpc(): GuardedIpcMain {
  return createGuardedIpcMain(electronIpcMain, {
    policy: () => ({
      devServerUrl: process.env.VITE_DEV_SERVER_URL ?? null,
      rendererIndexPath: resolveRendererIndex(),
    }),
    log,
  });
}

export function registerQuickAskIpc(
  acfIpc?: GuardedIpcMain,
  deps: QuickAskIpcDeps = {},
): void {
  const ipc = acfIpc ?? createOwnGuardedIpc();
  // 预创建隐藏窗口：首次热键/调用零延迟（注册时机在 app ready 之后，幂等）。
  (deps.preload ?? preloadQuickAskWindow)();

  const readClipboard = (): string | Promise<string> =>
    deps.clipboard ? deps.clipboard.readText() : clipboard.readText();
  const readClipboardImage = async (): Promise<QuickAskIpcResult<QuickAskClipboardImageData | null>> => {
    if (deps.clipboard?.readImage) {
      const image = await deps.clipboard.readImage();
      return readQuickAskClipboardImageData(image);
    }
    // 兼容经典 Electron clipboard.readImage() 与 Electron 45 异步 clipboard.read() API。
    const legacy = clipboard as unknown as { readImage?: () => QuickAskClipboardImageLike };
    if (typeof legacy.readImage === 'function') {
      return readQuickAskClipboardImageData(legacy.readImage());
    }
    const items = await clipboard.read();
    for (const item of items) {
      const mimeType =
        item.types.find((t) => t === 'image/png') ??
        item.types.find((t) => t.startsWith('image/'));
      if (!mimeType) continue;
      const blob = await item.getType(mimeType);
      if (!(blob instanceof Blob) || blob.size === 0) return { ok: true, data: null };
      if (blob.size > QUICK_ASK_CLIPBOARD_IMAGE_MAX_BYTES) {
        return { ok: false, error: 'clipboard image exceeds 2MB limit' };
      }
      const rawBuffer = Buffer.from(await blob.arrayBuffer());
      return readQuickAskClipboardImageData(nativeImage.createFromBuffer(rawBuffer));
    }
    return { ok: true, data: null };
  };
  const resolveQuickAskWin = deps.getQuickAskWindow ?? getQuickAskWindow;
  const hide = deps.hide ?? hideQuickAskWindow;
  const togglePin = deps.togglePin ?? toggleQuickAskPin;
  const focusMain = deps.focusMain ?? defaultFocusMain;
  const notifyRenderer = deps.notifyRenderer ?? defaultNotifyRenderer;

  ipc.handle(
    QUICK_ASK_CLIPBOARD_READ_CHANNEL,
    async (): Promise<QuickAskIpcResult<{ text: string; truncated: boolean }>> => {
      try {
        const raw = await readClipboard();
        return { ok: true, data: boundQuickAskClipboardText(raw) };
      } catch (err: unknown) {
        return {
          ok: false,
          error: sanitizeIpcError(err, 'failed to read clipboard'),
        };
      }
    },
  );

  ipc.handle(
    QUICK_ASK_READ_CLIPBOARD_IMAGE_CHANNEL,
    async (): Promise<QuickAskIpcResult<QuickAskClipboardImageData | null>> => {
      try {
        return await readClipboardImage();
      } catch (err: unknown) {
        return {
          ok: false,
          error: sanitizeIpcError(err, 'failed to read clipboard image'),
        };
      }
    },
  );

  ipc.handle(
    QUICK_ASK_READ_DROPPED_FILE_EXCERPT_CHANNEL,
    async (
      event: { sender?: unknown } | null | undefined,
      input: unknown,
    ): Promise<QuickAskIpcResult<QuickAskDroppedFileExcerptData>> => {
      const quickAskWin = resolveQuickAskWin();
      if (
        !quickAskWin ||
        (typeof quickAskWin.isDestroyed === 'function' && quickAskWin.isDestroyed()) ||
        !event?.sender ||
        event.sender !== quickAskWin.webContents
      ) {
        return { ok: false, error: 'dropped file excerpt is only allowed from the quick ask window' };
      }
      try {
        return await readQuickAskDroppedFileExcerpt(input, {
          captureFile: deps.captureFile,
          supportsSecureRead: deps.supportsSecureRead,
          getUserDataDir: deps.getUserDataDir,
        });
      } catch {
        // 不把原始路径或系统错误正文透给渲染层
        return { ok: false, error: 'failed to read dropped file excerpt' };
      }
    },
  );

  ipc.handle(QUICK_ASK_TOGGLE_PIN_CHANNEL, (): QuickAskIpcResult<{ pinned: boolean }> => {
    try {
      return { ok: true, data: { pinned: togglePin() } };
    } catch (err: unknown) {
      return {
        ok: false,
        error: sanitizeIpcError(err, 'failed to toggle quick ask pin'),
      };
    }
  });

  ipc.handle(QUICK_ASK_HIDE_CHANNEL, (): QuickAskIpcResult<null> => {
    try {
      hide();
      return { ok: true, data: null };
    } catch (err: unknown) {
      return {
        ok: false,
        error: sanitizeIpcError(err, 'failed to hide quick ask'),
      };
    }
  });

  ipc.handle(
    QUICK_ASK_EXPAND_CHANNEL,
    (_event, input: unknown): QuickAskIpcResult<{ delivered: boolean }> => {
      const payload = normalizeQuickAskExpandInput(input);
      if (!payload) return { ok: false, error: 'invalid quick ask expand payload' };
      try {
        focusMain();
        const delivered = notifyRenderer(payload);
        hide();
        return { ok: true, data: { delivered } };
      } catch (err: unknown) {
        return {
          ok: false,
          error: sanitizeIpcError(err, 'failed to expand quick ask in desk'),
        };
      }
    },
  );
}