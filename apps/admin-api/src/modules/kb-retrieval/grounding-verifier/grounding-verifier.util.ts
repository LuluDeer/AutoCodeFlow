// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1349 > 900、verifyReplyGrounding@L1265 函数体 312 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { normalizeKbDocSensitivity } from "../../knowledge-base/entities/kb-doc.entity";
import {
  CONFIDENTIAL_GROUNDING_MASKED_SNIPPET,
  GROUNDING_MAX_MATCHED_TERMS,
  GROUNDING_MAX_SNIPPET_CHARS,
  GROUNDING_MAX_SUGGESTED_CITATIONS,
  GROUNDING_PARTIAL_OVERLAP_THRESHOLD,
  GROUNDING_SUGGESTION_OVERLAP_THRESHOLD,
  GROUNDING_SUPPORTED_OVERLAP_THRESHOLD,
  type ExtractedReplyClaim,
  type FactualEntity,
  type GroundingClaimReport,
  type GroundingClaimStatus,
  type GroundingConfidentialityAlert,
  type GroundingNumericCheck,
  type GroundingSourceSummary,
  type GroundingSuggestedCitation,
  type GroundingVerdict,
  type GroundingVerificationReport,
  type GroundingVerificationSource,
} from "./grounding-verifier.types";

const CJK_RUN_RE = /[\u3400-\u9fff\uf900-\ufaff]+/g;
const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/g;
const CITATION_BRACKET_RE =
  /(?:\[|【)\s*(\d+(?:\s*[,，;；]\s*\d+)*)\s*(?:\]|】)/g;
const LEADING_CITATION_RE =
  /^\s*(?:\[|【)\s*\d+(?:\s*[,，;；]\s*\d+)*\s*(?:\]|】)/;
const TRAILING_CITATION_CLUSTER_RE =
  /^(\s*(?:\[|【)\s*\d+(?:\s*[,，;；]\s*\d+)*\s*(?:\]|】))+/;

const MARKDOWN_HEADING_RE = /^\s*#{1,6}\s+/;
const MARKDOWN_HR_RE = /^\s*(?:[-*_]\s*){3,}$/;
const MARKDOWN_TABLE_SEP_RE =
  /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/;
const MARKDOWN_LINK_RE = /\[([^\]]+)\]\((?:[^()\s]+|\([^()]*\))*\)/g;
const CODE_FENCE_RE = /(?:```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$))/g;

const EN_STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "to",
  "of",
  "in",
  "on",
  "at",
  "for",
  "with",
  "by",
  "from",
  "as",
  "that",
  "this",
  "these",
  "those",
  "it",
  "its",
  "and",
  "or",
  "but",
  "if",
  "then",
  "than",
  "so",
  "do",
  "does",
  "did",
  "has",
  "have",
  "had",
  "can",
  "could",
  "will",
  "would",
  "should",
  "may",
  "might",
  "must",
  "into",
  "onto",
  "about",
  "over",
  "under",
  "between",
  "through",
  "during",
  "before",
  "after",
  "above",
  "below",
  "all",
  "any",
  "each",
  "more",
  "most",
  "other",
  "some",
  "such",
  "only",
  "own",
  "same",
  "too",
  "very",
  "just",
  "also",
  "via",
  "per",
]);

const CJK_SINGLE_STOP = new Set([
  "的",
  "了",
  "和",
  "是",
  "在",
  "有",
  "为",
  "与",
  "及",
  "等",
  "这",
  "那",
  "个",
  "也",
  "都",
  "就",
  "而",
  "或",
  "但",
  "于",
  "之",
  "把",
  "被",
  "给",
  "从",
  "对",
  "向",
  "到",
  "着",
  "过",
  "吗",
  "呢",
  "吧",
  "啊",
]);

const EN_ABBREVIATIONS = new Set([
  "e.g",
  "i.e",
  "etc",
  "vs",
  "mr",
  "mrs",
  "ms",
  "dr",
  "prof",
  "no",
  "fig",
  "inc",
  "ltd",
  "st",
  "approx",
  "ref",
  "vol",
  "v",
]);

const BOILERPLATE_EXACT = new Set([
  "sure",
  "certainly",
  "of course",
  "thanks",
  "thank you",
  "hope this helps",
  "i hope this helps",
  "let me know if you have any questions",
  "please let me know if you need anything else",
  "here is the answer",
  "here are the details",
  "here is a summary",
  "below is the summary",
  "below are the details",
  "in summary",
  "to summarize",
  "in conclusion",
  "as requested",
  "based on the provided documents",
  "based on the provided sources",
  "based on the knowledge base",
  "references",
  "sources",
  "citations",
  "好的",
  "当然",
  "谢谢",
  "感谢",
  "以下是",
  "以下为",
  "如下",
  "如下所示",
  "详细如下",
  "总结如下",
  "综上所述",
  "总而言之",
  "总之",
  "希望对你有帮助",
  "希望对您有帮助",
  "希望这能帮到您",
  "希望以上内容对您有帮助",
  "如有其他问题请随时告诉我",
  "如有疑问请随时联系",
  "如需进一步帮助请告知",
  "根据提供的文档",
  "根据提供的资料",
  "根据知识库内容",
  "根据上述文档",
  "参考来源",
  "参考资料",
  "参考文献",
  "引用来源",
  "引用列表",
]);

const BOILERPLATE_PREFIXES = [
  "here is ",
  "here are ",
  "below is ",
  "below are ",
  "based on the provided ",
  "let me know if ",
  "hope this helps",
  "以下是",
  "以下为",
  "下面为您",
  "下面是",
  "根据提供的",
  "根据知识库",
  "希望对你",
  "希望对您",
  "如有其他问题",
  "如需进一步",
];

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Convert full-width ASCII digits/letters/punctuation into standard ASCII. */
export function normalizeFullwidth(input: string): string {
  return input
    .replace(/\u3000/g, " ")
    .replace(/[\uFF01-\uFF5E]/g, (ch) =>
      String.fromCharCode(ch.charCodeAt(0) - 0xfee0),
    );
}

/** Normalize numeric literal strings (remove grouping commas & trailing .0). */
function normalizeNumberLiteral(raw: string): string {
  const noCommas = raw.replace(/,/g, "");
  if (!noCommas.includes(".")) {
    return noCommas.replace(/^0+(?=\d)/, "");
  }
  const trimmed = noCommas
    .replace(/^0+(?=\d)/, "")
    .replace(/(\.\d*?[1-9])0+$/, "$1")
    .replace(/\.0+$/, "");
  return trimmed;
}

/** Extract all deduplicated integer citation indices from `[n]` / `[n, m]` / `【n】`. */
export function extractCitationIndices(text: string): number[] {
  const indices: number[] = [];
  const seen = new Set<number>();
  for (const match of text.matchAll(CITATION_BRACKET_RE)) {
    const inner = match[1];
    if (!inner) continue;
    for (const part of inner.split(/[,，;；]/)) {
      const n = Number.parseInt(part.trim(), 10);
      if (Number.isFinite(n) && !seen.has(n)) {
        seen.add(n);
        indices.push(n);
      }
    }
  }
  return indices;
}

/** Strip inline citation markers to obtain pure claim text for lexical & numeric checks. */
function stripCitationBrackets(text: string): string {
  return text
    .replace(CITATION_BRACKET_RE, " ")
    .replace(/\s+([,.;:!?。，；：！？])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** Clean inline markdown formatting while preserving factual text and `[n]` citations. */
function cleanMarkdownLine(line: string): string {
  let out = line.replace(/^(?:\s*>\s*)+/, "");
  // Strip bullet or ordered list prefix without disturbing `[1]` citations.
  out = out.replace(
    /^\s*(?:[-*+]\s+|(?:\d+[.)]|\(\d+\)|[①-⑩])\s+|第\s*\d+\s*[条点步项][：:\s]+)/,
    "",
  );
  // Convert markdown links: keep `[1]` if anchor text is pure integer, else keep label.
  out = out.replace(MARKDOWN_LINK_RE, (_full, label: string) => {
    const trimmed = label.trim();
    return /^\d+$/.test(trimmed) ? `[${trimmed}]` : trimmed;
  });
  // Unwrap inline code and emphasis markers.
  out = out
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1");
  return out.replace(/\s+/g, " ").trim();
}

function isSentenceBoundaryAt(text: string, idx: number): boolean {
  const ch = text[idx];
  if (ch === "。" || ch === "！" || ch === "？" || ch === "；") {
    return true;
  }
  if (ch !== "." && ch !== "!" && ch !== "?" && ch !== ";") {
    return false;
  }

  const prev = idx > 0 ? text[idx - 1] : "";
  const next = idx + 1 < text.length ? text[idx + 1] : "";

  if (ch === ".") {
    // Decimal number, semver, IP address (e.g. 99.9, v1.2.3, 127.0.0.1).
    if (/\d/.test(prev) && /\d/.test(next)) return false;
    // Domain name, filename, module path (e.g. app.module.ts, example.com).
    if (/[a-zA-Z0-9_-]/.test(prev) && /[a-zA-Z0-9_-]/.test(next)) return false;
    // Known abbreviations like e.g., i.e., etc., vs., Dr., No.
    const prefixWindow = text.slice(Math.max(0, idx - 10), idx).toLowerCase();
    const abbrMatch = prefixWindow.match(
      /(?:^|[\s([{"'（])([a-z]+(?:\.[a-z]+)?)$/,
    );
    if (abbrMatch && EN_ABBREVIATIONS.has(abbrMatch[1])) {
      return false;
    }
  }

  // Must be followed by end-of-line, whitespace, closing quote/bracket, or citation bracket.
  if (
    !next ||
    /\s/.test(next) ||
    `"'”’」』）)`.includes(next) ||
    next === "[" ||
    next === "【"
  ) {
    return true;
  }
  return false;
}

/** Split a cleaned single line into sentences, preserving trailing `[n]` attachment. */
function splitLineIntoSentences(line: string): string[] {
  const results: string[] = [];
  let start = 0;
  let i = 0;

  while (i < line.length) {
    if (!isSentenceBoundaryAt(line, i)) {
      i += 1;
      continue;
    }

    let end = i + 1;
    // Consume repeated punctuation & closing quotes/brackets.
    while (end < line.length && `.!?。！？；"'”’」』）)`.includes(line[end])) {
      end += 1;
    }

    // Attach trailing `[n]` citations unless the sentence already started with a leading `[n]`
    // AND there is separating whitespace (e.g. `[1] First. [2] Second.`).
    const candidateSoFar = line.slice(start, end);
    const hasLeadingCitation = LEADING_CITATION_RE.test(candidateSoFar);
    const tail = line.slice(end);
    const trailingMatch = tail.match(TRAILING_CITATION_CLUSTER_RE);
    if (trailingMatch) {
      const startsWithSpace = /^\s/.test(trailingMatch[0]);
      if (!hasLeadingCitation || !startsWithSpace) {
        end += trailingMatch[0].length;
      }
    }

    const segment = line.slice(start, end).trim();
    if (segment) results.push(segment);

    while (end < line.length && /\s/.test(line[end])) {
      end += 1;
    }
    start = end;
    i = end;
  }

  const remainder = line.slice(start).trim();
  if (remainder) results.push(remainder);
  return results;
}

function isBoilerplateSentence(
  plainText: string,
  citationIndices: readonly number[],
): boolean {
  const normalized = normalizeFullwidth(plainText)
    .toLowerCase()
    .replace(/^[\s\-—–:：]+/, "")
    .replace(
      /^(?:好的|当然|没问题|明白了|收到|sure|certainly|of course|okay|ok)[,，!！.。\s]+/i,
      "",
    )
    .replace(/[\s.。!！?？:：,，;；~～]+$/g, "")
    .trim();

  if (!normalized) return true;

  // Preserve short statements if they contain factual numbers/codes or explicit citations
  // alongside meaningful words.
  const strippedNoise = normalized.replace(/[^\p{L}\p{N}]/gu, "");
  if (strippedNoise.length === 0) return true;

  const cjkChars = normalized.match(CJK_CHAR_RE) ?? [];
  const hasFactual = extractFactualEntities(plainText).length > 0;

  // Pure boilerplate without factual values or citations.
  if (citationIndices.length === 0 && !hasFactual) {
    if (BOILERPLATE_EXACT.has(normalized)) return true;
    if (
      normalized.length <= 42 &&
      BOILERPLATE_PREFIXES.some((prefix) => normalized.startsWith(prefix)) &&
      /[：:]$/.test(plainText.trim())
    ) {
      return true;
    }
    if (
      normalized.length <= 28 &&
      BOILERPLATE_PREFIXES.some((prefix) => normalized === prefix.trim())
    ) {
      return true;
    }
  }

  // Skip ultra-short fragments without substance (e.g. "OK", "是", "N/A").
  if (!hasFactual && cjkChars.length < 3 && strippedNoise.length < 4) {
    return true;
  }

  return false;
}

/**
 * Splits a bilingual ZH/EN markdown reply into verifiable factual claims,
 * ignoring fenced code blocks, headings, horizontal rules, table scaffolding,
 * and conversational boilerplate, while extracting inline `[n]` citation indices.
 */
export function splitReplyClaims(replyText: string): ExtractedReplyClaim[] {
  if (!replyText || !replyText.trim()) return [];

  // Strip fenced code blocks while keeping newlines to avoid merging paragraphs.
  const withoutFences = replyText.replace(CODE_FENCE_RE, "\n");
  const rawLines = withoutFences.split(/\r?\n/);

  const claims: ExtractedReplyClaim[] = [];
  let nextIndex = 1;

  for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx += 1) {
    const rawLine = rawLines[lineIdx];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (MARKDOWN_HEADING_RE.test(trimmed)) continue;
    if (MARKDOWN_HR_RE.test(trimmed)) continue;
    if (MARKDOWN_TABLE_SEP_RE.test(trimmed)) continue;

    // Skip markdown table header row directly preceding a `|---|---|` separator.
    const nextLine = rawLines[lineIdx + 1]?.trim() ?? "";
    if (trimmed.includes("|") && MARKDOWN_TABLE_SEP_RE.test(nextLine)) {
      continue;
    }

    let working = trimmed;
    if (working.includes("|") && /^\|.*\|$/.test(working)) {
      working = working
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((cell) => cell.trim())
        .filter((cell) => cell.length > 0)
        .join(" ");
    }

    const cleaned = cleanMarkdownLine(working);
    if (!cleaned) continue;

    for (const sentence of splitLineIntoSentences(cleaned)) {
      const citationIndices = extractCitationIndices(sentence);
      const plainText = stripCitationBrackets(sentence);
      if (isBoilerplateSentence(plainText, citationIndices)) {
        continue;
      }

      claims.push({
        index: nextIndex,
        text: sentence,
        plainText,
        citationIndices,
      });
      nextIndex += 1;
    }
  }

  return claims;
}

/**
 * Extracts normalized verification tokens:
 * - CJK continuous runs → 2-grams (single char kept unless pure stop particle);
 * - Latin / alphanumeric identifiers → normalized lowercase tokens + camelCase/delimiter subtokens.
 */
export function extractVerificationTokens(text: string): string[] {
  if (!text) return [];
  const normalized = normalizeFullwidth(text);
  const tokens: string[] = [];
  const seen = new Set<string>();
  const add = (tok: string): void => {
    if (!tok || seen.has(tok)) return;
    seen.add(tok);
    tokens.push(tok);
  };

  // 1. CJK bigrams.
  for (const match of normalized.matchAll(CJK_RUN_RE)) {
    const run = match[0];
    if (run.length === 1) {
      if (!CJK_SINGLE_STOP.has(run)) add(run);
    } else {
      for (let i = 0; i < run.length - 1; i += 1) {
        add(run.slice(i, i + 2));
      }
    }
  }

  // 2. Latin / alphanumeric tokens (preserving identifiers + splitting camelCase & delimiters).
  const latinMatches = normalized.matchAll(
    /[A-Za-z0-9]+(?:[_./-][A-Za-z0-9]+)*/g,
  );
  const nonStopLatin: string[] = [];
  const allLatin: string[] = [];

  for (const match of latinMatches) {
    const raw = match[0];
    if (!raw) continue;
    const lower = raw.toLowerCase();
    allLatin.push(lower);
    if (!EN_STOPWORDS.has(lower) && (lower.length >= 2 || /\d/.test(lower))) {
      nonStopLatin.push(lower);
    }

    // Split compound identifiers (`KB_RETRIEVAL_NOT_FOUND`, `JwtAuthGuard`, `v2.4.1`).
    const parts = raw.replace(/([a-z])([A-Z])/g, "$1 $2").split(/[_./\-\s]+/);
    if (parts.length > 1) {
      for (const part of parts) {
        const sub = part.toLowerCase();
        if (!sub) continue;
        allLatin.push(sub);
        if (!EN_STOPWORDS.has(sub) && (sub.length >= 2 || /\d/.test(sub))) {
          nonStopLatin.push(sub);
        }
      }
    }
  }

  const chosenLatin = nonStopLatin.length > 0 ? nonStopLatin : allLatin;
  for (const tok of chosenLatin) {
    add(tok);
  }

  return tokens;
}

interface ConsumedSpan {
  start: number;
  end: number;
}

function overlapsSpan(
  spans: readonly ConsumedSpan[],
  start: number,
  end: number,
): boolean {
  for (const s of spans) {
    if (start < s.end && end > s.start) return true;
  }
  return false;
}

/**
 * Extracts structured factual entities (`error_code`, `port`, `percentage`, `version`, `number`)
 * for exact consistency checking between claims and sources.
 */
export function extractFactualEntities(text: string): FactualEntity[] {
  if (!text) return [];
  const normalized = normalizeFullwidth(text);
  const entities: FactualEntity[] = [];
  const seen = new Set<string>();
  const spans: ConsumedSpan[] = [];

  const pushEntity = (
    kind: FactualEntity["kind"],
    value: string,
    start: number,
    end: number,
  ): void => {
    const cleanValue = value.trim();
    if (!cleanValue) return;
    const key = `${kind}:${cleanValue.toLowerCase()}`;
    spans.push({ start, end });
    if (seen.has(key)) return;
    seen.add(key);
    entities.push({ kind, value: cleanValue });
  };

  // 1a. UPPER_SNAKE_CASE error / domain codes (e.g. KB_RETRIEVAL_NOT_FOUND, ERR_TIMEOUT, E_TIMEOUT).
  for (const m of normalized.matchAll(
    /\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]{2,})+)\b/g,
  )) {
    const start = m.index ?? 0;
    const val = m[1];
    pushEntity("error_code", val, start, start + val.length);
  }

  // 1b. Prefixed alphanumeric codes (e.g. ERR-503, CVE-2025-1234, E1001, HTTP429).
  for (const m of normalized.matchAll(
    /\b((?:ERR|ERROR|CVE|RFC|SQLSTATE|HTTP)[-_]?[A-Z0-9]*\d{2,6}|E\d{3,5})\b/gi,
  )) {
    const start = m.index ?? 0;
    const val = m[1];
    if (overlapsSpan(spans, start, start + val.length)) continue;
    pushEntity("error_code", val.toUpperCase(), start, start + val.length);
  }

  // 1c. Contextual HTTP/status/error codes (e.g. `HTTP 429`, `错误码 403`, `status 502`).
  for (const m of normalized.matchAll(
    /(?:HTTP|status(?:\s+code)?|error(?:\s+code)?|错误码|状态码|返回码|报错)\s*[:：#]?\s*(\d{3,5})\b/gi,
  )) {
    const full = m[0];
    const code = m[1];
    const start = (m.index ?? 0) + full.lastIndexOf(code);
    const end = start + code.length;
    if (overlapsSpan(spans, start, end)) continue;
    pushEntity("error_code", code, start, end);
  }

  // 2a. Explicit ports (`port 8080`, `端口 5432`, `监听在 8443`).
  for (const m of normalized.matchAll(
    /(?:ports?|端口(?:号|为|是)?|监听(?:在|于)?)\s*[:：#]?\s*(\d{2,5})\b/gi,
  )) {
    const full = m[0];
    const portStr = m[1];
    const portNum = Number.parseInt(portStr, 10);
    if (portNum < 1 || portNum > 65535) continue;
    const start = (m.index ?? 0) + full.lastIndexOf(portStr);
    const end = start + portStr.length;
    if (overlapsSpan(spans, start, end)) continue;
    pushEntity("port", String(portNum), start, end);
  }

  // 2b. Chinese suffix ports (`8080 端口`, `5432端口`).
  for (const m of normalized.matchAll(/\b(\d{2,5})\s*端口/gi)) {
    const portStr = m[1];
    const portNum = Number.parseInt(portStr, 10);
    if (portNum < 1 || portNum > 65535) continue;
    const start = m.index ?? 0;
    const end = start + portStr.length;
    if (overlapsSpan(spans, start, end)) continue;
    pushEntity("port", String(portNum), start, end);
  }

  // 2c. Host:port notation (`localhost:3000`, `127.0.0.1:5432`, `api.internal:8443`).
  for (const m of normalized.matchAll(
    /(?:localhost|127\.0\.0\.1|0\.0\.0\.0|[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+):(\d{2,5})\b/g,
  )) {
    const full = m[0];
    const portStr = m[1];
    const portNum = Number.parseInt(portStr, 10);
    if (portNum < 1 || portNum > 65535) continue;
    const start = (m.index ?? 0) + full.lastIndexOf(portStr);
    const end = start + portStr.length;
    if (overlapsSpan(spans, start, end)) continue;
    pushEntity("port", String(portNum), start, end);
  }

  // 3. Percentages (`99.9%`, `45%`, `0.5%`).
  for (const m of normalized.matchAll(/\b(\d+(?:\.\d+)?)\s*%/g)) {
    const num = normalizeNumberLiteral(m[1]);
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (overlapsSpan(spans, start, end)) continue;
    pushEntity("percentage", `${num}%`, start, end);
  }

  // 4a. Semantic versions (`v2.4.1`, `1.2.3-beta.1`, `16.4.0`).
  for (const m of normalized.matchAll(
    /(?<![0-9.])v?(\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?)(?![0-9.])/gi,
  )) {
    const full = m[0];
    const ver = m[1].toLowerCase();
    const start = m.index ?? 0;
    const end = start + full.length;
    if (overlapsSpan(spans, start, end)) continue;
    pushEntity("version", ver, start, end);
  }

  // 4b. Major.minor versions with version cue (`v2.0`, `TLS 1.3`, `PostgreSQL 16.2`, `版本 3.5`).
  for (const m of normalized.matchAll(
    /(?:(?:version|ver|版本|node(?:\.js)?|python|postgres(?:ql)?|tls|ssl|http\/|oauth|redis|mysql|jdk|go|rust|react|nest(?:js)?)\s*v?|\bv)(\d+\.\d+)(?![0-9.%])/gi,
  )) {
    const full = m[0];
    const ver = m[1].toLowerCase();
    const start = (m.index ?? 0) + full.lastIndexOf(m[1]);
    const end = start + m[1].length;
    if (overlapsSpan(spans, start, end)) continue;
    pushEntity("version", ver, start, end);
  }

  // 5. Remaining standalone numbers (including common SI/time/size units like 100ms, 16GB).
  for (const m of normalized.matchAll(
    /(?<![a-zA-Z0-9_.])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(?=(?:ms|s|sec|secs|min|mins|hr|hrs|kb|mb|gb|tb|rps|qps|tps|rpm)\b|(?![a-zA-Z0-9_.%]))/gi,
  )) {
    const rawNum = m[1];
    const start = m.index ?? 0;
    const end = start + rawNum.length;
    if (overlapsSpan(spans, start, end)) continue;
    const norm = normalizeNumberLiteral(rawNum);
    pushEntity("number", norm, start, end);
  }

  return entities;
}

/** Check whether a single factual entity from a claim is consistently present in source text. */
function isEntityMatchedInSource(
  entity: FactualEntity,
  normalizedSourceText: string,
  sourceEntityKeySet: ReadonlySet<string>,
): boolean {
  const exactKey = `${entity.kind}:${entity.value.toLowerCase()}`;
  if (sourceEntityKeySet.has(exactKey)) {
    return true;
  }

  if (entity.kind === "error_code") {
    const escaped = escapeRegExp(entity.value.toLowerCase());
    const re = new RegExp(`(?<![a-z0-9_])${escaped}(?![a-z0-9_])`, "i");
    return re.test(normalizedSourceText);
  }

  if (entity.kind === "percentage") {
    const numPart = entity.value.replace(/%$/, "");
    const escaped = escapeRegExp(numPart);
    const re = numPart.includes(".")
      ? new RegExp(`(?<![0-9.])${escaped}0*\\s*%`)
      : new RegExp(`(?<![0-9.])${escaped}(?:\\.0+)?\\s*%`);
    return re.test(normalizedSourceText);
  }

  if (entity.kind === "version") {
    const escaped = escapeRegExp(entity.value.toLowerCase());
    const re = new RegExp(`(?<![0-9.])v?${escaped}(?![0-9.])`, "i");
    return re.test(normalizedSourceText);
  }

  // Both `port` and `number` match exact numeric boundaries in the normalized source
  // (e.g. `port 8080` matches `8080` even if the source phrased it as `端口为 8080`,
  // while `808` will NOT falsely match `8080`).
  const escaped = escapeRegExp(entity.value);
  const re = entity.value.includes(".")
    ? new RegExp(`(?<![0-9.])${escaped}0*(?![0-9.])`)
    : new RegExp(`(?<![0-9.])${escaped}(?:\\.0+)?(?![0-9.])`);
  return re.test(normalizedSourceText);
}

/** Normalize source text once for numeric consistency matching (strip commas in numbers). */
function normalizeSourceForNumericMatch(text: string): string {
  return normalizeFullwidth(text)
    .replace(/(\d),(\d{3})(?!\d)/g, "$1$2")
    .replace(/(\d),(\d{3})(?!\d)/g, "$1$2")
    .toLowerCase();
}

/** Split source text into localized sentence/window segments for localized precision/recall. */
function buildSourceWindows(title: string, content: string): string[] {
  const segments: string[] = [];
  if (title.trim()) segments.push(title.trim());

  const lines = content.split(/\r?\n/);
  const sentences: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const split = splitLineIntoSentences(cleanMarkdownLine(trimmed));
    for (const s of split) {
      if (s.trim()) sentences.push(s.trim());
    }
  }

  for (const s of sentences) {
    segments.push(s);
  }
  // Add 2-sentence sliding windows so claims synthesizing adjacent source sentences localize cleanly.
  for (let i = 0; i + 1 < sentences.length; i += 1) {
    segments.push(`${sentences[i]} ${sentences[i + 1]}`);
  }

  if (segments.length === 0 && content.trim()) {
    segments.push(content.trim());
  }
  return segments;
}

interface PreparedSource {
  source: GroundingVerificationSource;
  fullText: string;
  tokenSet: ReadonlySet<string>;
  windowTokenSets: ReadonlyArray<ReadonlySet<string>>;
  numericText: string;
  entityKeySet: ReadonlySet<string>;
}

function prepareSource(source: GroundingVerificationSource): PreparedSource {
  const fullText = source.title
    ? `${source.title}\n${source.content}`
    : source.content;
  const tokenSet = new Set(extractVerificationTokens(fullText));
  const windows = buildSourceWindows(source.title, source.content);
  const windowTokenSets = windows
    .map((w) => new Set(extractVerificationTokens(w)))
    .filter((set) => set.size > 0);
  const numericText = normalizeSourceForNumericMatch(fullText);
  const entityKeySet = new Set(
    extractFactualEntities(fullText).map(
      (e) => `${e.kind}:${e.value.toLowerCase()}`,
    ),
  );

  return {
    source,
    fullText,
    tokenSet,
    windowTokenSets,
    numericText,
    entityKeySet,
  };
}

export interface OverlapEvaluation {
  overlapScore: number;
  matchedTerms: string[];
  numericChecks: GroundingNumericCheck[];
  hasNumericMismatch: boolean;
}

/**
 * Evaluates a claim against one or more prepared sources using CJK bigrams +
 * normalized Latin token precision/recall overlap + exact numeric/identifier consistency.
 */
function evaluateClaimAgainstPreparedSources(
  claimPlainText: string,
  claimTokens: readonly string[],
  claimEntities: readonly FactualEntity[],
  preparedSources: readonly PreparedSource[],
): OverlapEvaluation {
  if (preparedSources.length === 0) {
    return {
      overlapScore: 0,
      matchedTerms: [],
      numericChecks: claimEntities.map((e) => ({ ...e, matched: false })),
      hasNumericMismatch: claimEntities.length > 0,
    };
  }

  // Union of tokens across all target sources (supports multi-source synthesis like `[1][2]`).
  const combinedTokenSet = new Set<string>();
  const combinedWindows: Array<ReadonlySet<string>> = [];
  for (const ps of preparedSources) {
    for (const tok of ps.tokenSet) combinedTokenSet.add(tok);
    for (const w of ps.windowTokenSets) combinedWindows.push(w);
  }

  const matchedTerms: string[] = [];
  for (const tok of claimTokens) {
    if (combinedTokenSet.has(tok)) {
      matchedTerms.push(tok);
    }
  }

  const claimPrecision =
    claimTokens.length > 0 ? matchedTerms.length / claimTokens.length : 0;

  // Localized window precision/recall F1 to reward coherent support over scattered collisions.
  let bestLocalizedScore = 0;
  if (claimTokens.length > 0) {
    for (const wSet of combinedWindows) {
      let hits = 0;
      for (const tok of claimTokens) {
        if (wSet.has(tok)) hits += 1;
      }
      if (hits === 0) continue;
      const pW = hits / claimTokens.length;
      const rW = hits / wSet.size;
      const f1W = pW + rW > 0 ? (2 * pW * rW) / (pW + rW) : 0;
      const localized = 0.5 * pW + 0.5 * f1W;
      if (localized > bestLocalizedScore) {
        bestLocalizedScore = localized;
      }
    }
  }

  // Combine global claim coverage (0.65) + localized window precision/recall (0.35).
  const overlapScore = round4(
    clamp01(0.65 * claimPrecision + 0.35 * bestLocalizedScore),
  );

  // Exact numeric/identifier consistency across the target sources.
  const numericChecks: GroundingNumericCheck[] = claimEntities.map((entity) => {
    const matched = preparedSources.some((ps) =>
      isEntityMatchedInSource(entity, ps.numericText, ps.entityKeySet),
    );
    return { kind: entity.kind, value: entity.value, matched };
  });

  const hasNumericMismatch = numericChecks.some((c) => !c.matched);

  return {
    overlapScore,
    matchedTerms: matchedTerms
      .slice(0, GROUNDING_MAX_MATCHED_TERMS)
      .map((term) => sanitizeSecrets(term)),
    numericChecks,
    hasNumericMismatch,
  };
}

/** Public helper for unit testing claim-vs-source overlap directly. */
export function computeClaimSourceOverlap(
  claimText: string,
  sourceContent: string,
  sourceTitle = "",
): OverlapEvaluation {
  const plain = stripCitationBrackets(claimText);
  const claimTokens = extractVerificationTokens(plain);
  const claimEntities = extractFactualEntities(plain);
  const prepared = prepareSource({
    citationIndex: 1,
    origin: "inline",
    docId: null,
    chunkId: null,
    title: sourceTitle,
    content: sourceContent,
    sensitivity: "internal",
  });
  return evaluateClaimAgainstPreparedSources(
    plain,
    claimTokens,
    claimEntities,
    [prepared],
  );
}

/** Normalize text for contiguous verbatim leak checks without leaking source content. */
function normalizeForVerbatimCheck(text: string): string {
  return normalizeFullwidth(text)
    .replace(CITATION_BRACKET_RE, " ")
    .replace(/[`*_~#>|]/g, " ")
    .replace(/\s+/g, " ")
    .replace(
      /([\u3400-\u9fff\uf900-\ufaff])\s+([\u3400-\u9fff\uf900-\ufaff])/g,
      "$1$2",
    )
    .trim()
    .toLowerCase();
}

/**
 * Finds the longest contiguous verbatim substring shared between `replyNorm` and `sourceNorm`
 * that exceeds the confidentiality quote threshold (CJK: >=12 chars with >=8 Han; Latin: >=24 chars & >=4 words).
 * Runs in near-linear time using 10-char step-2 anchors.
 */
function findLongestConfidentialVerbatimMatch(
  replyNorm: string,
  sourceNorm: string,
): number {
  const ANCHOR_LEN = 10;
  if (replyNorm.length < ANCHOR_LEN || sourceNorm.length < ANCHOR_LEN) {
    return 0;
  }

  // Index positions of 10-char substrings in `sourceNorm` (capped for safety).
  const maxSourceScan = Math.min(sourceNorm.length, 20_000);
  const anchorPositions = new Map<string, number[]>();
  for (let i = 0; i <= maxSourceScan - ANCHOR_LEN; i += 1) {
    const gram = sourceNorm.slice(i, i + ANCHOR_LEN);
    const list = anchorPositions.get(gram);
    if (list) {
      if (list.length < 8) list.push(i);
    } else {
      anchorPositions.set(gram, [i]);
    }
  }

  let bestQualifyingLen = 0;
  const maxReplyScan = Math.min(replyNorm.length, 20_000);

  for (let r = 0; r <= maxReplyScan - ANCHOR_LEN; r += 2) {
    const gram = replyNorm.slice(r, r + ANCHOR_LEN);
    const positions = anchorPositions.get(gram);
    if (!positions) continue;

    for (const s of positions) {
      let leftR = r;
      let leftS = s;
      while (
        leftR > 0 &&
        leftS > 0 &&
        replyNorm[leftR - 1] === sourceNorm[leftS - 1]
      ) {
        leftR -= 1;
        leftS -= 1;
      }
      let rightR = r + ANCHOR_LEN;
      let rightS = s + ANCHOR_LEN;
      while (
        rightR < maxReplyScan &&
        rightS < maxSourceScan &&
        replyNorm[rightR] === sourceNorm[rightS]
      ) {
        rightR += 1;
        rightS += 1;
      }

      const candidate = replyNorm
        .slice(leftR, rightR)
        .replace(/^[\s.,;:!?()[\]{}"'，。；：！？（）【】]+/, "")
        .replace(/[\s.,;:!?()[\]{}"'，。；：！？（）【】]+$/, "");

      if (candidate.length <= bestQualifyingLen) continue;

      const cjkCount = (candidate.match(CJK_CHAR_RE) ?? []).length;
      const isCjkLeak = cjkCount >= 8 && candidate.length >= 12;
      const wordCount = candidate
        .split(/\s+/)
        .filter((w) => w.length >= 2).length;
      const isLatinLeak = candidate.length >= 24 && wordCount >= 4;

      if (isCjkLeak || isLatinLeak) {
        bestQualifyingLen = candidate.length;
      }
    }
  }

  return bestQualifyingLen;
}

/** Build a safe, secret-scrubbed excerpt for non-confidential sources. */
export function buildSafeSourceSnippet(
  content: string,
  sensitivity: GroundingVerificationSource["sensitivity"],
): { snippet: string; isMasked: boolean } {
  const normalizedSensitivity = normalizeKbDocSensitivity(sensitivity);
  if (normalizedSensitivity === "confidential") {
    return {
      snippet: CONFIDENTIAL_GROUNDING_MASKED_SNIPPET,
      isMasked: true,
    };
  }
  const compact = content.replace(/\s+/g, " ").trim();
  const scrubbed = sanitizeSecrets(compact);
  const snippet =
    scrubbed.length <= GROUNDING_MAX_SNIPPET_CHARS
      ? scrubbed
      : `${scrubbed.slice(0, GROUNDING_MAX_SNIPPET_CHARS - 1)}…`;
  return { snippet, isMasked: false };
}

/**
 * Detects confidentiality leaks (verbatim quoting from `confidential` sources)
 * and unredacted secret exposure (via `sanitizeSecrets`) in the reply.
 */
export function detectConfidentialityAlerts(
  replyText: string,
  claims: readonly ExtractedReplyClaim[],
  sources: readonly GroundingVerificationSource[],
): GroundingConfidentialityAlert[] {
  const alerts: GroundingConfidentialityAlert[] = [];
  const replyNorm = normalizeForVerbatimCheck(replyText);

  // 1. Verbatim substring leaks from confidential sources.
  for (const source of sources) {
    if (normalizeKbDocSensitivity(source.sensitivity) !== "confidential") {
      continue;
    }
    const sourceNorm = normalizeForVerbatimCheck(source.content);
    const fullMatchLen = findLongestConfidentialVerbatimMatch(
      replyNorm,
      sourceNorm,
    );
    if (fullMatchLen <= 0) continue;

    // Attribute to first matching claim when possible.
    let attributedClaimIndex: number | null = null;
    for (const claim of claims) {
      const claimNorm = normalizeForVerbatimCheck(claim.plainText);
      if (findLongestConfidentialVerbatimMatch(claimNorm, sourceNorm) > 0) {
        attributedClaimIndex = claim.index;
        break;
      }
    }

    alerts.push({
      kind: "confidential_verbatim_quote",
      severity: "high",
      claimIndex: attributedClaimIndex,
      sourceIndex: source.citationIndex,
      docId: source.docId,
      sourceTitle: sanitizeSecrets(source.title),
      matchedLength: fullMatchLen,
      redactedPreview: null,
      message: `回复直接复述了机密来源 [${source.citationIndex}] 的原文片段（连续重合 ${fullMatchLen} 字符），存在机密外泄风险。`,
    });
  }

  // 2. Unredacted secret detection via canonical `sanitizeSecrets`.
  let foundClaimSecret = false;
  for (const claim of claims) {
    const scrubbed = sanitizeSecrets(claim.text);
    if (scrubbed !== claim.text) {
      foundClaimSecret = true;
      alerts.push({
        kind: "unredacted_secret",
        severity: "critical",
        claimIndex: claim.index,
        sourceIndex: null,
        docId: null,
        sourceTitle: null,
        matchedLength: null,
        redactedPreview: sanitizeSecrets(claim.text, { maxLength: 160 }),
        message: `主张 #${claim.index} 包含未脱敏密钥或凭据（已在输出中自动打码），请脱敏后再外发。`,
      });
    }
  }

  // Also scan full raw reply (catches secrets hidden inside fenced code blocks or headings).
  if (!foundClaimSecret) {
    const scrubbedFull = sanitizeSecrets(replyText);
    if (scrubbedFull !== replyText) {
      alerts.push({
        kind: "unredacted_secret",
        severity: "critical",
        claimIndex: null,
        sourceIndex: null,
        docId: null,
        sourceTitle: null,
        matchedLength: null,
        redactedPreview: sanitizeSecrets(
          replyText.replace(/\s+/g, " ").trim(),
          {
            maxLength: 160,
          },
        ),
        message:
          "回复正文（含代码块或标题）检测到未脱敏密钥或凭据（已拦截并打码），请脱敏后再外发。",
      });
    }
  }

  return alerts;
}

function classifyOverlapAndNumerics(
  overlapScore: number,
  hasNumericMismatch: boolean,
): GroundingClaimStatus {
  if (hasNumericMismatch) return "unsupported";
  if (overlapScore >= GROUNDING_SUPPORTED_OVERLAP_THRESHOLD) return "supported";
  if (overlapScore >= GROUNDING_PARTIAL_OVERLAP_THRESHOLD) {
    return "partially_supported";
  }
  return "unsupported";
}

function buildClaimReason(args: {
  status: GroundingClaimStatus;
  overlapScore: number;
  validCitations: readonly number[];
  brokenCitations: readonly number[];
  numericChecks: readonly GroundingNumericCheck[];
  hasNumericMismatch: boolean;
  uncited: boolean;
  suggestedCount: number;
}): string {
  if (args.status === "broken_citation") {
    return `引用编号 [${args.brokenCitations.join("], [")}] 超出有效来源范围。`;
  }
  if (args.hasNumericMismatch) {
    const mismatched = args.numericChecks
      .filter((c) => !c.matched)
      .map((c) => `${c.kind}:${c.value}`)
      .slice(0, 4)
      .join(", ");
    return `关键数值或标识与核验来源不一致（${mismatched}）。`;
  }
  const pct = Math.round(args.overlapScore * 100);
  if (args.status === "supported") {
    return args.uncited
      ? `未标注内联引用，但与候选来源高度一致（重合度 ${pct}%），建议补充引用标注。`
      : `与所引来源 [${args.validCitations.join("], [")}] 事实一致（重合度 ${pct}%）。`;
  }
  if (args.status === "partially_supported") {
    return args.uncited
      ? `未标注内联引用，与候选来源仅部分重合（重合度 ${pct}%），建议复核并补充引用。`
      : `与所引来源 [${args.validCitations.join("], [")}] 仅部分重合（重合度 ${pct}%），建议人工复核。`;
  }
  if (args.suggestedCount > 0) {
    return `所引来源不足以支撑该主张（重合度 ${pct}%），但在未引用来源中发现潜在支撑证据。`;
  }
  return `未在核验来源中找到足够支撑证据（重合度 ${pct}%）。`;
}

/**
 * Pure Hybrid RAG Citation Verifier & Grounding Faithfulness Scorer.
 *
 * Evaluates every verifiable factual claim in `replyText` against its cited source(s),
 * suggests unreferenced supporting sources, verifies exact numeric/identifier consistency,
 * flags confidential verbatim quotes & unredacted secrets, and computes faithfulness metrics.
 */
export function verifyReplyGrounding(
  replyText: string,
  sources: readonly GroundingVerificationSource[],
): GroundingVerificationReport {
  const normalizedSources: GroundingVerificationSource[] = sources.map(
    (src, idx) => ({
      ...src,
      citationIndex: idx + 1,
      sensitivity: normalizeKbDocSensitivity(src.sensitivity),
      title: src.title?.trim() || `Source #${idx + 1}`,
    }),
  );

  const preparedSources = normalizedSources.map(prepareSource);
  const preparedByIndex = new Map<number, PreparedSource>(
    preparedSources.map((ps) => [ps.source.citationIndex, ps]),
  );

  const extractedClaims = splitReplyClaims(replyText);
  const citedByCounts = new Map<number, number>();
  const claimReports: GroundingClaimReport[] = [];

  for (const claim of extractedClaims) {
    const claimTokens = extractVerificationTokens(claim.plainText);
    const claimEntities = extractFactualEntities(claim.plainText);

    const validCitations: number[] = [];
    const brokenCitations: number[] = [];
    for (const idx of claim.citationIndices) {
      if (idx >= 1 && idx <= preparedSources.length) {
        validCitations.push(idx);
        citedByCounts.set(idx, (citedByCounts.get(idx) ?? 0) + 1);
      } else {
        brokenCitations.push(idx);
      }
    }

    const validSet = new Set(validCitations);
    const isUncited = claim.citationIndices.length === 0;

    // Evaluate against unreferenced sources (or all sources when uncited / broken).
    const unreferencedCandidates: Array<{
      ps: PreparedSource;
      evalRes: OverlapEvaluation;
    }> = [];
    for (const ps of preparedSources) {
      if (validSet.has(ps.source.citationIndex)) continue;
      const evalRes = evaluateClaimAgainstPreparedSources(
        claim.plainText,
        claimTokens,
        claimEntities,
        [ps],
      );
      unreferencedCandidates.push({ ps, evalRes });
    }
    unreferencedCandidates.sort(
      (a, b) =>
        Number(a.evalRes.hasNumericMismatch) -
          Number(b.evalRes.hasNumericMismatch) ||
        b.evalRes.overlapScore - a.evalRes.overlapScore ||
        a.ps.source.citationIndex - b.ps.source.citationIndex,
    );

    let status: GroundingClaimStatus;
    let primaryEval: OverlapEvaluation;

    if (brokenCitations.length > 0) {
      const validPrepared = validCitations
        .map((i) => preparedByIndex.get(i))
        .filter((ps): ps is PreparedSource => ps !== undefined);
      primaryEval =
        validPrepared.length > 0
          ? evaluateClaimAgainstPreparedSources(
              claim.plainText,
              claimTokens,
              claimEntities,
              validPrepared,
            )
          : {
              overlapScore: 0,
              matchedTerms: [],
              numericChecks: claimEntities.map((e) => ({
                ...e,
                matched: false,
              })),
              hasNumericMismatch: false,
            };
      status = "broken_citation";
    } else if (!isUncited) {
      const citedPrepared = validCitations
        .map((i) => preparedByIndex.get(i))
        .filter((ps): ps is PreparedSource => ps !== undefined);
      const combinedEval = evaluateClaimAgainstPreparedSources(
        claim.plainText,
        claimTokens,
        claimEntities,
        citedPrepared,
      );
      // Also check individual cited sources so adding a second source never lowers overlap.
      let bestEval = combinedEval;
      for (const ps of citedPrepared) {
        const single = evaluateClaimAgainstPreparedSources(
          claim.plainText,
          claimTokens,
          claimEntities,
          [ps],
        );
        if (
          (!single.hasNumericMismatch && bestEval.hasNumericMismatch) ||
          (single.hasNumericMismatch === bestEval.hasNumericMismatch &&
            single.overlapScore > bestEval.overlapScore)
        ) {
          bestEval = single;
        }
      }
      // Keep union numeric verification when combining multiple cited sources.
      if (citedPrepared.length > 1 && !combinedEval.hasNumericMismatch) {
        bestEval = {
          ...bestEval,
          overlapScore: Math.max(
            bestEval.overlapScore,
            combinedEval.overlapScore,
          ),
          numericChecks: combinedEval.numericChecks,
          hasNumericMismatch: false,
        };
      }
      primaryEval = bestEval;
      status = classifyOverlapAndNumerics(
        primaryEval.overlapScore,
        primaryEval.hasNumericMismatch,
      );
    } else {
      // Uncited claim: evaluate against best matching candidate source (if any).
      const bestUnref = unreferencedCandidates[0];
      if (bestUnref) {
        primaryEval = bestUnref.evalRes;
        status = classifyOverlapAndNumerics(
          primaryEval.overlapScore,
          primaryEval.hasNumericMismatch,
        );
      } else {
        primaryEval = {
          overlapScore: 0,
          matchedTerms: [],
          numericChecks: claimEntities.map((e) => ({ ...e, matched: false })),
          hasNumericMismatch: false,
        };
        status = "unsupported";
      }
    }

    // Build suggested unreferenced citations (up to 3).
    const suggestedCitations: GroundingSuggestedCitation[] = [];
    for (const candidate of unreferencedCandidates) {
      if (suggestedCitations.length >= GROUNDING_MAX_SUGGESTED_CITATIONS) break;
      if (candidate.evalRes.hasNumericMismatch) continue;
      if (
        candidate.evalRes.overlapScore < GROUNDING_SUGGESTION_OVERLAP_THRESHOLD
      ) {
        continue;
      }
      // When already strongly supported by explicit citations, only suggest an unreferenced
      // source if it beats the cited overlap noticeably.
      if (
        !isUncited &&
        status === "supported" &&
        candidate.evalRes.overlapScore <= primaryEval.overlapScore + 0.1
      ) {
        continue;
      }
      const isMasked = candidate.ps.source.sensitivity === "confidential";
      suggestedCitations.push({
        citationIndex: candidate.ps.source.citationIndex,
        docId: candidate.ps.source.docId,
        title: sanitizeSecrets(candidate.ps.source.title),
        overlapScore: candidate.evalRes.overlapScore,
        sensitivity: candidate.ps.source.sensitivity,
        isMasked,
      });
    }

    claimReports.push({
      index: claim.index,
      text: sanitizeSecrets(claim.text),
      citationIndices: claim.citationIndices,
      validCitations,
      brokenCitations,
      status,
      overlapScore: primaryEval.overlapScore,
      matchedTerms: primaryEval.matchedTerms,
      numericChecks: primaryEval.numericChecks,
      hasNumericMismatch: primaryEval.hasNumericMismatch,
      suggestedCitations,
      reason: buildClaimReason({
        status,
        overlapScore: primaryEval.overlapScore,
        validCitations,
        brokenCitations,
        numericChecks: primaryEval.numericChecks,
        hasNumericMismatch: primaryEval.hasNumericMismatch,
        uncited: isUncited,
        suggestedCount: suggestedCitations.length,
      }),
    });
  }

  const confidentialityAlerts = detectConfidentialityAlerts(
    replyText,
    extractedClaims,
    normalizedSources,
  );

  // Build masked & scrubbed source summaries.
  let maskedSourceCount = 0;
  const sourceSummaries: GroundingSourceSummary[] = normalizedSources.map(
    (src) => {
      const { snippet, isMasked } = buildSafeSourceSnippet(
        src.content,
        src.sensitivity,
      );
      if (isMasked) maskedSourceCount += 1;
      return {
        citationIndex: src.citationIndex,
        origin: src.origin,
        docId: src.docId,
        chunkId: src.chunkId,
        title: sanitizeSecrets(src.title),
        sensitivity: src.sensitivity,
        isMasked,
        snippet,
        citedByCount: citedByCounts.get(src.citationIndex) ?? 0,
      };
    },
  );

  const totalClaims = claimReports.length;
  const citedClaimCount = claimReports.filter(
    (c) => c.citationIndices.length > 0,
  ).length;
  const supportedCount = claimReports.filter(
    (c) => c.status === "supported",
  ).length;
  const partiallySupportedCount = claimReports.filter(
    (c) => c.status === "partially_supported",
  ).length;
  const unsupportedCount = claimReports.filter(
    (c) => c.status === "unsupported",
  ).length;
  const brokenCitationCount = claimReports.filter(
    (c) => c.status === "broken_citation",
  ).length;

  const citationCoveragePct =
    totalClaims === 0 ? 0 : round1((citedClaimCount / totalClaims) * 100);

  let faithfulnessScore = 0;
  if (totalClaims > 0) {
    let weightedSum = 0;
    for (const c of claimReports) {
      const hasCitation = c.citationIndices.length > 0;
      if (c.status === "supported") {
        weightedSum += hasCitation ? 1.0 : 0.85;
      } else if (c.status === "partially_supported") {
        weightedSum += hasCitation ? 0.5 : 0.45;
      }
    }
    faithfulnessScore = Math.round((weightedSum / totalClaims) * 100);
    // Apply bounded security deduction for unredacted secret / confidential quote alerts.
    if (confidentialityAlerts.length > 0) {
      const alertPenalty = Math.min(30, confidentialityAlerts.length * 10);
      faithfulnessScore = Math.max(0, faithfulnessScore - alertPenalty);
    }
  }

  let verdict: GroundingVerdict;
  const hasCriticalSecretAlert = confidentialityAlerts.some(
    (a) => a.severity === "critical",
  );

  if (totalClaims === 0) {
    verdict = hasCriticalSecretAlert ? "hallucination_risk" : "needs_review";
  } else {
    const failedRatio = (unsupportedCount + brokenCitationCount) / totalClaims;
    if (faithfulnessScore < 50 || failedRatio >= 0.5) {
      verdict = "hallucination_risk";
    } else if (
      faithfulnessScore >= 80 &&
      unsupportedCount === 0 &&
      brokenCitationCount === 0 &&
      confidentialityAlerts.length === 0 &&
      citedClaimCount > 0
    ) {
      verdict = "grounded";
    } else {
      verdict = "needs_review";
    }
  }

  return {
    faithfulnessScore,
    citationCoveragePct,
    verdict,
    totalClaims,
    citedClaimCount,
    supportedCount,
    partiallySupportedCount,
    unsupportedCount,
    brokenCitationCount,
    maskedSourceCount,
    claims: claimReports,
    sources: sourceSummaries,
    confidentialityAlerts,
  };
}
