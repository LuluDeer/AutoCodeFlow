/**
 * R399 SEC-03/04：IPC 错误文案与主进程日志路径的统一脱敏（纯函数，零 Electron 依赖）。
 *
 * 背景：R396 审计发现少量 IPC catch 把原始 `Error.message`（截断但未脱敏）回传渲染层，
 * 且 `log:open-file` / `apps:log:read` 的拒绝日志把渲染层给的被拒路径原文写进主进程日志。
 * 两者都可能把用户目录名、Windows 盘符、URL userinfo 暴露到不可信/持久化面。
 *
 * 纪律：
 *  · 只替「路径类」token，中文业务类别（无法读取日志文件 / 无权限 / 配置保存失败 …）
 *    逐字保留——渲染层靠这些文案判断失败并重试，错误码/信封形状一律不动；
 *  · 相对路径（`logs/2026-01-01/app.log`、`src/a.ts`）不误伤；
 *  · 日志侧只保留 basename 用于排障；basename 本身就是用户名（`/Users/alice`）时
 *    退化为 `[path]`，绝不落用户名。
 */

/** 错误文案上限（与既有 personalNode:reconnect 的 slice(0,300) 语义一致）。 */
const MAX_ERROR_LENGTH = 300;

/**
 * 路径 token 的终止集：空白、引号、括号、常见标点（中英文）。
 * 不含 `/` 与 `\`——多级路径要整体吃掉；不含 `:`——scheme 先由专用规则处理。
 */
const PATH_STOP = '^\\s\'\"<>(){}\\[\\],;，。；：？！、“”';

/** URL userinfo：`scheme://user:pass@host` → `scheme://[redacted]@host` */
const URL_USERINFO_RE = /([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^/@\s'"<>]+@/g;
/** file URL 的 path 部分：`file:///Users/alice/x` → `file://[path]` */
const FILE_URL_PATH_RE = new RegExp(`(file://)[${PATH_STOP}]+`, 'gi');
/** Windows 盘符路径（`C:\Users\alice\x` / `C:/Users/alice/x`） */
const WIN_DRIVE_RE = new RegExp(`\\b[A-Za-z]:[\\\\/][${PATH_STOP}]+`, 'g');
/** UNC 路径（`\\server\share\x`） */
const UNC_RE = new RegExp(`\\\\\\\\[${PATH_STOP}]+`, 'g');
/**
 * POSIX 绝对路径。lookbehind 排除 `:` 与 `/` 前导——`https://host/a` 的 `//`
 * 不能被人话路径规则吃掉（那是 URL authority，不是用户目录）。
 */
const POSIX_ABS_RE = new RegExp(`(?<![A-Za-z0-9_.$:/\\\\])/[${PATH_STOP}]+`, 'g');
/** 裸用户目录片段（`Users/alice/x` / `home/alice/x`，相对写法也要脱敏） */
const USER_DIR_RE = new RegExp(`\\b(?:Users|home)[\\\\/][${PATH_STOP}]+`, 'gi');

/** 依次套用各条脱敏规则；顺序固定：先 URL，再 Windows，最后 POSIX/用户目录。 */
function sanitizeText(raw: string): string {
  return raw
    .replace(URL_USERINFO_RE, '$1[redacted]@')
    .replace(FILE_URL_PATH_RE, '$1[path]')
    .replace(WIN_DRIVE_RE, '[path]')
    .replace(UNC_RE, '[path]')
    .replace(POSIX_ABS_RE, '[path]')
    .replace(USER_DIR_RE, '[path]');
}

/**
 * 把任意异常形态收敛为可回渲染层的安全文案。
 *
 * @param fallback 原始消息为空/非字符串且无可读文本时的稳定类别（如「重连失败」）
 */
export function sanitizeIpcError(err: unknown, fallback = '操作失败'): string {
  if (err === null || err === undefined) return fallback;
  const raw = typeof err === 'string' ? err : err instanceof Error ? err.message : String(err);
  const safe = sanitizeText(raw).trim();
  return (safe || fallback).slice(0, MAX_ERROR_LENGTH);
}

/**
 * 主进程崩溃日志的文案脱敏：与 IPC 同源规则，但保留更长的 stack 供排障
 * （stack 里的绝对路径由同一套规则替换为 `[path]`）。
 */
export function sanitizeLogText(text: unknown, maxLength = 4000): string {
  const raw = typeof text === 'string' ? text : String(text);
  return sanitizeText(raw).slice(0, maxLength);
}

/**
 * 主进程日志里的被拒路径：只保留 basename（排障用），不保留绝对路径/用户名。
 * 若 basename 本身就是用户目录名（`Users/alice` 的 `alice`）则退化为 `[path]`。
 */
export function sanitizeLogPath(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') return '[path]';
  const clean = value.split(/[?#]/)[0];
  const segments = clean.split(/[\\/]/).filter(Boolean);
  const base = segments[segments.length - 1] ?? '';
  const parent = (segments[segments.length - 2] ?? '').toLowerCase();
  if (!base || parent === 'users' || parent === 'home') return '[path]';
  // basename 里若还带着 URL userinfo / 盘符 / 路径分隔符，说明它不是纯文件名。
  if (/[@\\/]/.test(base) || /^[A-Za-z]:$/.test(base)) return '[path]';
  const safe = base.replace(URL_USERINFO_RE, '[redacted]@');
  return safe.length > 120 ? `${safe.slice(0, 117)}…` : safe;
}
