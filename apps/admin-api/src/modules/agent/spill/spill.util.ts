/**
 * Wave 21（w21-spill）：大工具结果溢写存储的纯函数层。
 *
 * 本文件不依赖 Nest / TypeORM：阈值判定、定位符、文本分页与路径约束都在这里
 * 集中定义，单测可直接 import。
 */
import * as path from "node:path";

/** 默认溢写阈值（字符数）：严格大于才溢写。 */
export const SPILL_DEFAULT_MAX_CHARS = 8000;

/** 默认保留期：7 天。 */
export const SPILL_DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** 读取游标的默认每页字符数。 */
export const SPILL_DEFAULT_READ_LIMIT = 4000;

export const AGENT_SPILL_DIR_ENV = "AGENT_SPILL_DIR";
export const AGENT_SPILL_MAX_CHARS_ENV = "AGENT_SPILL_MAX_CHARS";
export const AGENT_SPILL_TTL_MS_ENV = "AGENT_SPILL_TTL_MS";

/** 默认溢出根目录的目录名（位于 os.tmpdir() 之下）。 */
export const SPILL_DEFAULT_DIR_NAME = "acf-agent-spill";

/** 模型可读的读取提示。 */
export const SPILL_RETRIEVAL_HINT =
  "调用 read_spill 工具并传入该溢写定位符读取全文：可用 offset 与 limit 分页，或用 grep 做纯文本子串筛选。";

export interface ShouldSpillOptions {
  maxChars?: number;
}

/** 非法阈值回落到默认值，避免把 0 / NaN 当成「全部溢写」。 */
export function normalizeSpillMaxChars(maxChars: number | undefined): number {
  if (
    typeof maxChars === "number" &&
    Number.isFinite(maxChars) &&
    maxChars >= 0
  ) {
    return Math.floor(maxChars);
  }
  return SPILL_DEFAULT_MAX_CHARS;
}

/**
 * 是否需要溢写：字符数严格大于 maxChars 才溢写。
 * 边界：恰好等于 maxChars 不溢写（保持原样内联）。
 */
export function shouldSpill(
  content: string,
  options: ShouldSpillOptions = {},
): boolean {
  if (typeof content !== "string") return false;
  return content.length > normalizeSpillMaxChars(options.maxChars);
}

/** 生成模型可读的溢写定位符：`[SPILL:<id>]`。 */
export function buildSpillLocator(id: string): string {
  return `[SPILL:${id}]`;
}

/**
 * 从定位符中解析出 id；不是合法定位符返回 null。
 * 只做形状解析，不代表有权限：真正的读取仍需 service 查表并校验会话归属。
 */
export function parseSpillLocator(locator: string): string | null {
  if (typeof locator !== "string") return null;
  const match = /\[SPILL:([A-Za-z0-9_-]{1,128})\]/.exec(locator);
  return match ? match[1] : null;
}

const SPILL_ARTIFACT_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 是否为本模块生成的 UUID 形状 id（路径只允许由它派生）。 */
export function isSpillArtifactId(id: string): boolean {
  return typeof id === "string" && SPILL_ARTIFACT_ID_RE.test(id);
}

/**
 * 兼容解析 `[SPILL:<uuid>]` 定位符或裸 UUID 字符串；非法格式返回 null。
 */
export function extractSpillArtifactId(locatorOrId: string): string | null {
  if (typeof locatorOrId !== "string") return null;
  const trimmed = locatorOrId.trim();
  if (!trimmed) return null;
  if (isSpillArtifactId(trimmed)) return trimmed;
  const parsed = parseSpillLocator(trimmed);
  return parsed && isSpillArtifactId(parsed) ? parsed : null;
}

/**
 * 校验并归一化溢写根目录：必须显式给出绝对路径。
 * 相对路径一律拒绝——目录由调用方配置，绝不能跟着当前工作目录漂走。
 */
export function assertSpillDirectory(raw: string | null | undefined): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) throw new Error("溢写目录不能为空");
  if (!path.isAbsolute(trimmed)) {
    throw new Error("溢写目录必须是绝对路径");
  }
  return path.resolve(trimmed);
}

/**
 * 由 id 派生受控目录下的文件路径。
 * 路径**只**来自 UUID 形状的 id 与已校验的绝对目录，绝不接受调用方传路径；
 * 同时做一次「必须仍在根目录内」的包含性检查作为纵深防御。
 */
export function spillArtifactPath(baseDir: string, id: string): string {
  if (!isSpillArtifactId(id)) throw new Error("溢写标识必须是 UUID");
  const root = assertSpillDirectory(baseDir);
  const candidate = path.resolve(root, `${id}.txt`);
  const relative = path.relative(root, candidate);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("溢写文件路径越出受控目录");
  }
  return candidate;
}

export interface SpillSliceOptions {
  offset?: number;
  limit?: number;
  grep?: string | null;
  /**
   * 是否以正则模式解释 `grep`（支持 `/pattern/flags` 显式正则或直接正则；
   * 含灾难性回溯形态或语法非法时自动降级为字面量子串包含）。
   * 默认 `false`（保持纯文本子串语义向后兼容）。
   */
  regex?: boolean;
}

export interface SpillSliceResult {
  text: string;
  nextOffset: number | null;
  total: number;
  matchLines?: number[];
}

const SLASH_REGEX_RE = /^\/(.+)\/([a-z]*)$/;
const ALLOWED_REGEX_FLAGS = new Set(["i", "m", "u"]);
/**
 * 静态守卫：拦截典型嵌套量词（如 `(a+)+`、`(.*)*`、`(\w+){2,}`）与连续重复量词，
 * 避免模型生成的病态正则在超长日志上触发 ReDoS 卡死事件循环。
 */
const NESTED_QUANTIFIER_RE = /\([^)]*[+*][^)]*\)[+*{]|([+*?])\s*\1/;
const MAX_GREP_REGEX_LENGTH = 256;

/**
 * 将 `grep` 表达式安全编译为行过滤正则（支持 `/pattern/flags` 与裸正则）。
 * 剔除带状态的 `g`/`y` flag；超长、含嵌套量词或语法非法时返回 `null`（调用方降级字面量包含）。
 */
export function compileSafeSpillRegex(pattern: string): RegExp | null {
  if (
    typeof pattern !== "string" ||
    pattern.length === 0 ||
    pattern.length > MAX_GREP_REGEX_LENGTH
  ) {
    return null;
  }
  let source = pattern;
  let flags = "";
  const slashMatch = SLASH_REGEX_RE.exec(pattern);
  if (slashMatch) {
    source = slashMatch[1];
    flags = [
      ...new Set(
        slashMatch[2].split("").filter((f) => ALLOWED_REGEX_FLAGS.has(f)),
      ),
    ].join("");
  }
  if (!source || NESTED_QUANTIFIER_RE.test(source)) {
    return null;
  }
  try {
    return new RegExp(source, flags);
  } catch {
    return null;
  }
}

function requireSpillInteger(value: number, name: string, min: number): number {
  if (!Number.isInteger(value) || value < min) {
    throw new RangeError(`${name} 必须是${min === 0 ? "非负" : "正"}整数`);
  }
  return value;
}

/**
 * 在全文上按字符偏移分页读取，或在 grep 模式下按行筛选。
 *
 * - 普通模式：`text` 是 `[offset, offset+limit)` 的切片，`nextOffset` 为下一页
 *   的起始偏移（没有更多时为 null），`total` 为全文总字符数。
 * - grep 模式：默认按字面量子串包含筛行；当 `options.regex === true` 时按安全正则
 *   筛行（支持 `/pattern/flags` 与关键词/正则，非法或高危正则自动回落字面量包含），
 *   `matchLines` 是 1 起的命中行号。
 */
export function sliceSpillText(
  text: string,
  options: SpillSliceOptions = {},
): SpillSliceResult {
  const source = typeof text === "string" ? text : String(text ?? "");
  const offset = requireSpillInteger(options.offset ?? 0, "offset", 0);
  const limit = requireSpillInteger(
    options.limit ?? SPILL_DEFAULT_READ_LIMIT,
    "limit",
    1,
  );
  const total = source.length;

  if (typeof options.grep === "string" && options.grep.length > 0) {
    const matcherRe = options.regex
      ? compileSafeSpillRegex(options.grep)
      : null;
    const lines = source.split(/\r?\n/);
    const matchLines: number[] = [];
    const hits: string[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      const matched = matcherRe
        ? matcherRe.test(lines[i])
        : lines[i].includes(options.grep);
      if (matched) {
        matchLines.push(i + 1);
        hits.push(lines[i]);
      }
    }
    const matchedText = hits.join("\n");
    const end = Math.min(matchedText.length, offset + limit);
    const page = matchedText.slice(offset, end);
    return {
      text: page,
      nextOffset: end < matchedText.length ? end : null,
      total,
      matchLines,
    };
  }

  const end = Math.min(total, offset + limit);
  const page = source.slice(offset, end);
  return {
    text: page,
    nextOffset: end < total ? end : null,
    total,
  };
}
