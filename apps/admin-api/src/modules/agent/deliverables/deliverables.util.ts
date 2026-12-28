/**
 * Wave 21（w21-deliverables）：每轮交付物与工作区变更摘要的纯函数层。
 *
 * 本文件不依赖 Nest / TypeORM，单测可直接 import。
 * 口径：
 *   · 路径一律规范成斜杠分隔的相对路径（绝对路径保留前导 `/`）；
 *     任何试图用 `..` 向上逃出根/工作区的路径返回 null（调用方据此拒绝）。
 *   · 行数只接受非负整数；二进制文件与超大文件的增删行数记 0。
 *   · 逐行 diff 只做 `+`/`-` 行计数（简单的统一 diff 计数，不解析 hunk 范围）。
 *   · 不在 Git 工作区内的路径没有可算的 diff —— 给出一条纯中文说明，不编造行数。
 */

/** 每次记录的文件数上限（按会话+轮次计）。 */
export const DELIVERABLES_MAX_FILES = 200;

/** 路径列宽（实体 varchar(1024)）。 */
export const DELIVERABLES_MAX_PATH_LENGTH = 1024;

/** display 列宽（实体 varchar(512)）。 */
export const DELIVERABLES_MAX_DISPLAY_LENGTH = 512;

/** 文本裁剪的缺省上限（字符数）。 */
export const DELIVERABLES_TEXT_MAX_LENGTH = 2000;

/** 非 Git 路径的统一说明（没有可算的逐行 diff）。 */
export const NON_GIT_PATH_NOTE =
  "非 Git 路径：该路径不在 Git 工作区内，无法计算增删行数，仅记录文件清单。";

/** 服务存储的两种交付物来源。 */
export const DELIVERABLE_SOURCES = ["declared", "changed"] as const;
export type DeliverableSource = (typeof DELIVERABLE_SOURCES)[number];

export function isDeliverableSource(
  value: unknown,
): value is DeliverableSource {
  return (
    typeof value === "string" &&
    (DELIVERABLE_SOURCES as readonly string[]).includes(value)
  );
}

export interface WorkspaceChangeFile {
  path: string;
  display?: string | null;
  added?: number | null;
  deleted?: number | null;
  binary?: boolean | null;
}

export interface WorkspaceChangeByFile {
  added: number;
  deleted: number;
  binary: boolean;
}

export interface WorkspaceChangesSummary {
  total: number;
  added: number;
  deleted: number;
  byFile: Record<string, WorkspaceChangeByFile>;
  /** 仅在显式声明非 Git 场景时带上：说明无法计算行数。 */
  notice?: string;
}

function toNonNegativeCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  return Math.floor(value);
}

/**
 * 工作区变更汇总（纯函数）：
 *   total = 传入文件条数；
 *   added / deleted = 所有文件的行数合计（非负整数）；
 *   byFile = 按路径的逐文件 {added, deleted, binary} 明细。
 */
export function summarizeWorkspaceChanges(
  files: readonly WorkspaceChangeFile[],
  options?: { git?: boolean },
): WorkspaceChangesSummary {
  const byFile: Record<string, WorkspaceChangeByFile> = {};
  let added = 0;
  let deleted = 0;

  for (const file of files ?? []) {
    const path = typeof file?.path === "string" ? file.path : "";
    const fileAdded = toNonNegativeCount(file?.added);
    const fileDeleted = toNonNegativeCount(file?.deleted);
    const binary = file?.binary === true;
    added += fileAdded;
    deleted += fileDeleted;
    const current = byFile[path];
    if (current) {
      current.added += fileAdded;
      current.deleted += fileDeleted;
      current.binary = current.binary || binary;
    } else {
      byFile[path] = { added: fileAdded, deleted: fileDeleted, binary };
    }
  }

  const summary: WorkspaceChangesSummary = {
    total: files ? files.length : 0,
    added,
    deleted,
    byFile,
  };
  if (options?.git === false) summary.notice = NON_GIT_PATH_NOTE;
  return summary;
}

/**
 * 判定一个路径是否属于常见的二进制文件（按扩展名，大小写无关）。
 * 不做内容探测：没有读到文件字节时，这是唯一能做的保守判定。
 */
const BINARY_PATH_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "ico",
  "tif",
  "tiff",
  "pdf",
  "zip",
  "gz",
  "tgz",
  "tar",
  "7z",
  "rar",
  "bz2",
  "xz",
  "zst",
  "jar",
  "war",
  "class",
  "exe",
  "dll",
  "so",
  "dylib",
  "bin",
  "o",
  "a",
  "obj",
  "pyc",
  "pyd",
  "wasm",
  "sqlite",
  "sqlite3",
  "db",
  "mp3",
  "mp4",
  "m4a",
  "mov",
  "avi",
  "mkv",
  "wav",
  "flac",
  "ogg",
  "webm",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "eot",
  "xls",
  "xlsx",
  "doc",
  "docx",
  "ppt",
  "pptx",
]);

export function isBinaryPath(path: unknown): boolean {
  if (typeof path !== "string" || path.length === 0) return false;
  const basename = path.replace(/\\/g, "/").split("/").pop() ?? "";
  const dot = basename.lastIndexOf(".");
  if (dot < 0 || dot === basename.length - 1) return false;
  return BINARY_PATH_EXTENSIONS.has(basename.slice(dot + 1).toLowerCase());
}

/**
 * 把任意文本按字符数（Unicode 码点）裁到 maxLength 以内：
 * 超长时末尾保留一个 `…`（总长仍 <= maxLength）。空值返回空串。
 */
export function capText(
  text: unknown,
  maxLength = DELIVERABLES_TEXT_MAX_LENGTH,
): string {
  const value =
    typeof text === "string"
      ? text
      : text === null || text === undefined
        ? ""
        : String(text);
  const limit = Number.isFinite(maxLength)
    ? Math.floor(maxLength)
    : DELIVERABLES_TEXT_MAX_LENGTH;
  if (limit <= 0) return "";
  const chars = Array.from(value);
  if (chars.length <= limit) return value;
  if (limit === 1) return "…";
  return `${chars.slice(0, limit - 1).join("")}…`;
}

export interface UnifiedDiffStat {
  added: number;
  deleted: number;
}

/**
 * 从 unified diff 文本里统计增删行数（简单的 `+`/`-` 行计数）：
 *   · 忽略 `diff --git` / `index` / `--- a/...` / `+++ b/...` / `@@ ... @@` 头行；
 *   · 只数以 `+`（非 `+++`）或 `-`（非 `---`）开头的正文行；
 *   · 空输入返回 {added:0, deleted:0}，不抛错。
 */
export function diffStatFromUnifiedDiff(diff: unknown): UnifiedDiffStat {
  if (typeof diff !== "string" || diff.length === 0)
    return { added: 0, deleted: 0 };
  let added = 0;
  let deleted = 0;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (
      line.startsWith("@@") ||
      line.startsWith("diff --git") ||
      line.startsWith("index ")
    ) {
      continue;
    }
    if (line.startsWith("+")) added += 1;
    else if (line.startsWith("-")) deleted += 1;
  }
  return { added, deleted };
}

/**
 * 规范化交付物路径：
 *   · 统一 `\` → `/`，去掉空白；空路径 / 含 NUL / 超长（>1024）返回 null；
 *   · 解析 `.` 与 `..` 段：向上越过根的 `..` 直接判为逃逸，返回 null；
 *   · 绝对路径保留前导 `/`（绝对路径也在白名单里，但同样不允许靠 `..` 越界）；
 *   · 返回去掉多余斜杠的规范化路径（`.` 段被消除）。
 */
export function normalizeDeliverablePath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.includes("\0")) return null;
  const slashed = trimmed.replace(/\\/g, "/");
  const absolute = slashed.startsWith("/");
  const stack: string[] = [];
  for (const segment of slashed.split("/")) {
    if (segment.length === 0 || segment === ".") continue;
    if (segment === "..") {
      if (stack.length === 0) return null;
      stack.pop();
      continue;
    }
    stack.push(segment);
  }
  if (stack.length === 0) return null;
  const normalized = `${absolute ? "/" : ""}${stack.join("/")}`;
  if (normalized.length > DELIVERABLES_MAX_PATH_LENGTH) return null;
  return normalized;
}

/**
 * 非 Git 路径的说明：这类路径没有 Git 快照可算逐行 diff，只能记路径，
 * 不能编造增删行数。返回纯中文说明（含截断后的路径）。
 */
export function describeNonGitPath(path: string): string {
  return `非 Git 路径：${capText(path, 256)} 不在 Git 工作区内，无法计算增删行数，仅记录该文件。`;
}

/** 空 diff 的固定说明（`getDiff` 用：库内只存哈希与统计，没有全量 diff）。 */
export const DELIVERABLES_DIFF_UNAVAILABLE_NOTE =
  "未保存文件全文：仅存前后哈希与增删行统计，无法生成逐行差异。";
