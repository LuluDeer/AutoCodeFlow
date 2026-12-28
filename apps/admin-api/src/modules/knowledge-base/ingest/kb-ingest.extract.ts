import { createHash } from "node:crypto";

/** 正文可读文本下限：低于此值视为"没有正文"（空壳页 / 纯脚本页）。 */
export const KB_INGEST_MIN_CONTENT_CHARS = 200;

/** 标题截断长度（与 `kb_docs.title` / `kb_sources.title` 列宽同口径）。 */
const MAX_TITLE_CHARS = 200;

/**
 * 整块丢弃的元素（含内容，不只标签）：脚本 / 样式 / 导航 / 页眉页脚 / 侧栏
 * 都是"页面壳"，混进正文会污染知识库。
 */
const BLOCK_TAGS: readonly string[] = [
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "iframe",
  "object",
  "embed",
  "form",
  "nav",
  "header",
  "footer",
  "aside",
];

/** 常见命名实体（HTML4 常用集 + 排版符号）。未收录的原样保留，不猜。 */
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201C",
  rdquo: "\u201D",
  middot: "\u00B7",
  bull: "\u2022",
  copy: "\u00A9",
  reg: "\u00AE",
  trade: "\u2122",
  times: "\u00D7",
  divide: "\u00F7",
  laquo: "\u00AB",
  raquo: "\u00BB",
  deg: "\u00B0",
  plusmn: "\u00B1",
  euro: "\u20AC",
  pound: "\u00A3",
  yen: "\u00A5",
  sect: "\u00A7",
  para: "\u00B6",
};

/** 解码结果（响应 DTO 同形）。 */
export interface ExtractedPage {
  /** `<title>` 文本（已解码 / 压空白 / 截断）；缺失或为空则 null。 */
  title: string | null;
  /** 去壳后的正文纯文本（空白已压缩，实体已解码）。 */
  text: string;
}

/** 码点安全转字符：非法码点 / 孤立代理项返回空串（不抛错、不产生乱码）。 */
function safeCodePoint(code: number): string {
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return "";
  if (code >= 0xd800 && code <= 0xdfff) return "";
  return String.fromCodePoint(code);
}

/**
 * 解码常见 HTML 实体（单趟，从左到右）：命名实体 / 十进制 `&#39;` / 十六进制
 * `&#x27;`。
 *
 * 单趟替换天然避免双重解码：`&amp;lt;` 里的 `&amp;` 先被换成 `&`，其后的
 * `lt;` 不再被当作实体——这是"用户写的是字面量 `&lt;`"的正确结果。
 */
export function decodeHtmlEntities(input: string): string {
  let out = input.replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) =>
    safeCodePoint(Number.parseInt(hex, 16)),
  );
  out = out.replace(/&#(\d+);/g, (_m, dec: string) =>
    safeCodePoint(Number.parseInt(dec, 10)),
  );
  out = out.replace(/&([a-z][a-z0-9]*);/gi, (whole, name: string) => {
    const mapped = NAMED_ENTITIES[name.toLowerCase()];
    return mapped === undefined ? whole : mapped;
  });
  return out;
}

/** 压缩空白：去掉零宽字符，把连续空白折叠成一个空格，去首尾。 */
export function collapseWhitespace(input: string): string {
  return input
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 提取 `<title>`（不存在 / 空白 ⇒ null）。 */
export function extractTitle(html: string): string | null {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html);
  if (!match) return null;
  const title = collapseWhitespace(decodeHtmlEntities(match[1]));
  return title ? title.slice(0, MAX_TITLE_CHARS) : null;
}

/**
 * 整块移除 `BLOCK_TAGS`（含其内容）。
 *
 * 跑两趟是为了处理嵌套（如 `<nav><nav>…</nav></nav>`）：一趟正则只配对最内层，
 * 第二趟收掉外壳。正则是非贪婪的，跨元素误删的风险由"同名标签成对"约束住。
 */
function stripBlockElements(html: string): string {
  let out = html.replace(/<!--[\s\S]*?-->/g, " ");
  for (let pass = 0; pass < 2; pass += 1) {
    for (const tag of BLOCK_TAGS) {
      out = out.replace(
        new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, "gi"),
        " ",
      );
      out = out.replace(new RegExp(`<${tag}\\b[^>]*\\/>`, "gi"), " ");
    }
  }
  return out;
}

/**
 * HTML → 可读正文（纯函数，单测直接喂样例）。
 *
 * 顺序不可颠倒：**先去标签、再解码实体**。反过来的话，正文里字面量写出的
 * `&lt;script&gt;` 会先变成 `<script>`，被后续去标签逻辑连同真正的脚本块
 * 一起吞掉——用户可见内容凭空消失。
 */
export function extractReadableText(html: string): ExtractedPage {
  const title = extractTitle(html);
  const withoutBlocks = stripBlockElements(html ?? "");
  const withoutTags = withoutBlocks.replace(/<[^>]*>/g, " ");
  const text = collapseWhitespace(decodeHtmlEntities(withoutTags));
  return { title, text };
}

/** 内容指纹：sha256 十六进制（64 字符，落 `kb_sources.contentHash`）。 */
export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}
