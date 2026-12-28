import { AppError } from "../../common/errors/app-error";
import { escapeLikePattern } from "../audit/audit.service";

/**
 * 统一企业分面搜索（Faceted Enterprise Search）纯函数层：
 *  - 内联分面语法解析（`kind:` / `after:` / `before:` / `status:` / `tag:` / `emp:` / `in:`）
 *  - 安全 `ILIKE` 元字符转义（复用 `audit.service` 单一事实源）
 *  - 严格日历日期校验（拒绝 `2026-02-30` 等伪 ISO 日期）
 *  - 跨源确定性相关性评分与正文摘要截窗
 *
 * 零 I/O，便于直接单测并保证多端（Web / ⌘K / CLI）解析语义完全一致。
 */

/** 支持的 6 类统一企业搜索资源（顺序即缺省并列优先级）。 */
export const FACETED_KINDS = [
  "session",
  "kb",
  "sop",
  "task",
  "employee",
  "artifact",
] as const;

export type FacetedKind = (typeof FACETED_KINDS)[number];

export const FACETED_DEFAULT_LIMIT = 20;
export const FACETED_MAX_LIMIT = 50;
export const FACETED_MAX_KEYWORDS_LENGTH = 120;
export const FACETED_MAX_KEYWORD_TOKENS = 6;
export const FACETED_MAX_FACET_VALUE_LENGTH = 80;
export const FACETED_MAX_TAGS = 8;

const FACET_KEY_SET = new Set([
  "kind",
  "after",
  "before",
  "status",
  "tag",
  "emp",
  "in",
]);

const KIND_ALIASES: Readonly<Record<string, FacetedKind>> = {
  session: "session",
  sessions: "session",
  kb: "kb",
  kbdoc: "kb",
  kbdocs: "kb",
  kb_doc: "kb",
  kb_docs: "kb",
  doc: "kb",
  docs: "kb",
  sop: "sop",
  sops: "sop",
  task: "task",
  tasks: "task",
  employee: "employee",
  employees: "employee",
  emp: "employee",
  artifact: "artifact",
  artifacts: "artifact",
};

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 前端自动补全与语法帮助目录项（`GET /search/facets` 响应条目）。 */
export interface SearchFacetTokenSpec {
  token: string;
  label: string;
  example: string;
  description: string;
}

/** 面向命令面板与全局搜索输入框的分面语法目录。 */
export const SEARCH_FACET_TOKENS: readonly SearchFacetTokenSpec[] = [
  {
    token: "kind:",
    label: "资源类型",
    example: "kind:session",
    description:
      "限定资源类型：session / kb / sop / task / employee / artifact（可重复或逗号分隔）",
  },
  {
    token: "after:",
    label: "晚于日期",
    example: "after:2026-01-01",
    description: "仅返回指定日期及之后更新的条目（YYYY-MM-DD，UTC 零点起）",
  },
  {
    token: "before:",
    label: "早于日期",
    example: "before:2026-12-31",
    description: "仅返回指定日期及之前更新的条目（YYYY-MM-DD，含当日全天）",
  },
  {
    token: "status:",
    label: "状态",
    example: "status:published",
    description:
      "按状态筛选（active / paused / published / draft / running / failed / succeeded 等）",
  },
  {
    token: "tag:",
    label: "标签",
    example: "tag:prod",
    description: "按标签或产物文件后缀精确匹配（大小写不敏，可重复取交集）",
  },
  {
    token: "emp:",
    label: "数字员工",
    example: "emp:财务小美",
    description: "按数字员工姓名、头衔或 ID 筛选员工及关联会话/SOP",
  },
  {
    token: "in:",
    label: "项目 / 目录",
    example: "in:Default",
    description: "按项目名/ID 或知识库目录路径收窄范围（含空格可用引号包裹）",
  },
];

/** 面向响应契约的公开分面对象。 */
export interface PublicParsedSearchFacets {
  kinds: FacetedKind[];
  after?: string;
  before?: string;
  status?: string;
  tags: string[];
  emp?: string;
  inScope?: string;
  keywords: string;
}

/** 内部完整解析结果（含分词列表、多值状态与诊断元数据）。 */
export interface ParsedFacetedSearchQuery extends PublicParsedSearchFacets {
  raw: string;
  statuses: string[];
  keywordTokens: string[];
  hasFacets: boolean;
  invalidTokens: string[];
}

interface RawToken {
  text: string;
  key?: string;
  value?: string;
  wholeQuoted: boolean;
}

/** 将分面别名归一到封闭的 `FacetedKind` 白名单。 */
export function normalizeFacetedKind(raw: string): FacetedKind | null {
  const key = raw.trim().toLowerCase();
  return KIND_ALIASES[key] ?? null;
}

/**
 * 校验并解析 `YYYY-MM-DD` 为 UTC 日期边界：
 *  - `start` → `T00:00:00.000Z`
 *  - `end`   → `T23:59:59.999Z`
 *
 * 严格反算年月日以拒绝 `2026-02-30` / `2026-13-01` 等 JS Date 自动回绕的伪日期。
 */
export function parseIsoDateBoundary(
  raw: string | undefined | null,
  bound: "start" | "end",
): Date | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const match = ISO_DATE_RE.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (
    year < 1970 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }

  const date =
    bound === "start"
      ? new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0))
      : new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

/** 校验 `YYYY-MM-DD` 是否为真实存在的日历日期。 */
export function isValidIsoDateString(raw: string): boolean {
  return parseIsoDateBoundary(raw, "start") !== null;
}

/**
 * 确定性词法切分器：
 *  - 支持引号短语（`"error timeout"` / `'q1 report'`）
 *  - 支持分面值引号（`in:"人事/考勤"`、`emp:"财务 小美"`、`tag:'release v2'`）
 *  - 整段加引号的 `"status:failed"` 视为自由文本关键词，不误触发分面
 */
function tokenizeInput(raw: string): RawToken[] {
  const tokens: RawToken[] = [];
  const len = raw.length;
  let i = 0;

  while (i < len) {
    while (i < len && /\s/.test(raw[i])) i += 1;
    if (i >= len) break;

    const firstChar = raw[i];
    if (firstChar === '"' || firstChar === "'") {
      const quote = firstChar;
      i += 1;
      let buf = "";
      while (i < len && raw[i] !== quote) {
        if (raw[i] === "\\" && i + 1 < len && raw[i + 1] === quote) {
          buf += quote;
          i += 2;
        } else {
          buf += raw[i];
          i += 1;
        }
      }
      if (i < len && raw[i] === quote) i += 1;
      if (buf.trim()) {
        tokens.push({ text: buf.trim(), wholeQuoted: true });
      }
      continue;
    }

    const start = i;
    let colonPos = -1;
    while (i < len && !/\s/.test(raw[i])) {
      if (raw[i] === ":" && colonPos === -1) {
        colonPos = i;
        const candidateKey = raw.slice(start, colonPos).toLowerCase();
        if (FACET_KEY_SET.has(candidateKey)) {
          i += 1;
          let value = "";
          if (i < len && (raw[i] === '"' || raw[i] === "'")) {
            const quote = raw[i];
            i += 1;
            while (i < len && raw[i] !== quote) {
              if (raw[i] === "\\" && i + 1 < len && raw[i + 1] === quote) {
                value += quote;
                i += 2;
              } else {
                value += raw[i];
                i += 1;
              }
            }
            if (i < len && raw[i] === quote) i += 1;
          } else {
            const valStart = i;
            while (i < len && !/\s/.test(raw[i])) i += 1;
            value = raw.slice(valStart, i);
          }
          tokens.push({
            text: raw.slice(start, i),
            key: candidateKey,
            value: value.trim(),
            wholeQuoted: false,
          });
          colonPos = -2;
          break;
        }
      }
      i += 1;
    }

    if (colonPos !== -2) {
      const piece = raw.slice(start, i).trim();
      if (piece) {
        tokens.push({ text: piece, wholeQuoted: false });
      }
    }
  }

  return tokens;
}

/**
 * 解析内联分面搜索查询。
 *
 * 示例：
 *   `kind:kb kind:sop after:2026-01-01 tag:prod in:"人事/考勤" 报销 审批`
 */
export function parseFacetedSearchQuery(
  raw: string | undefined | null,
): ParsedFacetedSearchQuery {
  const input = typeof raw === "string" ? raw.trim() : "";
  if (!input) {
    return {
      raw: "",
      kinds: [],
      tags: [],
      statuses: [],
      keywords: "",
      keywordTokens: [],
      hasFacets: false,
      invalidTokens: [],
    };
  }

  const tokens = tokenizeInput(input);
  const kindSet = new Set<FacetedKind>();
  const tagList: string[] = [];
  const tagSeenLower = new Set<string>();
  const statusList: string[] = [];
  const statusSeenLower = new Set<string>();
  const freeTokens: string[] = [];
  const invalidTokens: string[] = [];

  let after: string | undefined;
  let before: string | undefined;
  let emp: string | undefined;
  let inScope: string | undefined;
  let hasFacets = false;

  for (const token of tokens) {
    if (!token.key || token.wholeQuoted) {
      if (token.text) freeTokens.push(token.text);
      continue;
    }

    const val = (token.value ?? "")
      .slice(0, FACETED_MAX_FACET_VALUE_LENGTH)
      .trim();
    if (!val) {
      invalidTokens.push(token.text);
      continue;
    }

    switch (token.key) {
      case "kind": {
        const parts = val
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean);
        let matchedAny = false;
        for (const part of parts) {
          const normalized = normalizeFacetedKind(part);
          if (normalized) {
            kindSet.add(normalized);
            matchedAny = true;
            hasFacets = true;
          } else {
            invalidTokens.push(`kind:${part}`);
          }
        }
        if (!matchedAny && parts.length === 0) {
          invalidTokens.push(token.text);
        }
        break;
      }

      case "after": {
        if (isValidIsoDateString(val)) {
          after = val;
          hasFacets = true;
        } else {
          invalidTokens.push(token.text);
        }
        break;
      }

      case "before": {
        if (isValidIsoDateString(val)) {
          before = val;
          hasFacets = true;
        } else {
          invalidTokens.push(token.text);
        }
        break;
      }

      case "status": {
        const normalized = val.toLowerCase();
        if (!statusSeenLower.has(normalized)) {
          statusSeenLower.add(normalized);
          statusList.push(normalized);
        }
        hasFacets = true;
        break;
      }

      case "tag": {
        const lower = val.toLowerCase();
        if (tagList.length < FACETED_MAX_TAGS && !tagSeenLower.has(lower)) {
          tagSeenLower.add(lower);
          tagList.push(val);
        }
        hasFacets = true;
        break;
      }

      case "emp": {
        emp = val;
        hasFacets = true;
        break;
      }

      case "in": {
        inScope = val;
        hasFacets = true;
        break;
      }

      default:
        freeTokens.push(token.text);
        break;
    }
  }

  const kinds = FACETED_KINDS.filter((k) => kindSet.has(k));
  const boundedKeywords = freeTokens
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, FACETED_MAX_KEYWORDS_LENGTH);

  const keywordTokens: string[] = [];
  let remainingBudget = FACETED_MAX_KEYWORDS_LENGTH;
  for (const rawWord of freeTokens) {
    if (
      keywordTokens.length >= FACETED_MAX_KEYWORD_TOKENS ||
      remainingBudget <= 0
    ) {
      break;
    }
    const clean = rawWord.replace(/\s+/g, " ").trim().slice(0, remainingBudget);
    if (!clean) continue;
    keywordTokens.push(clean);
    remainingBudget -= clean.length + 1;
  }

  const result: ParsedFacetedSearchQuery = {
    raw: input,
    kinds,
    tags: tagList,
    statuses: statusList,
    keywords: boundedKeywords,
    keywordTokens,
    hasFacets,
    invalidTokens,
  };
  if (after !== undefined) result.after = after;
  if (before !== undefined) result.before = before;
  if (statusList.length > 0) result.status = statusList[0];
  if (emp !== undefined) result.emp = emp;
  if (inScope !== undefined) result.inScope = inScope;
  return result;
}

/** 投影为 HTTP 响应契约的 `parsedFacets` 形状。 */
export function toPublicParsedFacets(
  parsed: ParsedFacetedSearchQuery,
  effectiveKinds?: readonly FacetedKind[],
): PublicParsedSearchFacets {
  const out: PublicParsedSearchFacets = {
    kinds: effectiveKinds ? [...effectiveKinds] : [...parsed.kinds],
    tags: [...parsed.tags],
    keywords: parsed.keywords,
  };
  if (parsed.after !== undefined) out.after = parsed.after;
  if (parsed.before !== undefined) out.before = parsed.before;
  if (parsed.status !== undefined) out.status = parsed.status;
  if (parsed.emp !== undefined) out.emp = parsed.emp;
  if (parsed.inScope !== undefined) out.inScope = parsed.inScope;
  return out;
}

/**
 * 解析显式 `kinds` 查询参数（逗号分隔）；未知值抛 400 `SEARCH_INVALID_TYPE`，
 * 与 `GET /search` 保持同一错误口径。
 */
export function parseExplicitFacetedKinds(
  raw: string | undefined | null,
): FacetedKind[] {
  const parts = (raw ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return [];

  const selected = new Set<FacetedKind>();
  for (const part of parts) {
    const normalized = normalizeFacetedKind(part);
    if (!normalized) {
      throw new AppError("SEARCH_INVALID_TYPE", {
        type: part,
        allowed: FACETED_KINDS.join(","),
      });
    }
    selected.add(normalized);
  }
  return FACETED_KINDS.filter((k) => selected.has(k));
}

/**
 * 合并显式 `?kinds=` 与内联 `kind:`：
 *  - 两者皆空 → 搜索全部 6 类；
 *  - 仅其一非空 → 用该集合；
 *  - 两者皆非空 → 取交集（面板勾选全集时输入 `kind:sop` 能自然收窄到 `sop`）。
 */
export function resolveEffectiveKinds(
  inlineKinds: readonly FacetedKind[],
  explicitKinds: readonly FacetedKind[],
): FacetedKind[] {
  if (inlineKinds.length === 0 && explicitKinds.length === 0) {
    return [...FACETED_KINDS];
  }
  if (inlineKinds.length === 0) {
    return FACETED_KINDS.filter((k) => explicitKinds.includes(k));
  }
  if (explicitKinds.length === 0) {
    return FACETED_KINDS.filter((k) => inlineKinds.includes(k));
  }
  const explicitSet = new Set(explicitKinds);
  return FACETED_KINDS.filter(
    (k) => inlineKinds.includes(k) && explicitSet.has(k),
  );
}

/** 将 `limit` 安全归一到 `[1, FACETED_MAX_LIMIT]`。 */
export function clampFacetedLimit(
  raw: number | string | undefined | null,
): number {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return FACETED_DEFAULT_LIMIT;
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) return FACETED_DEFAULT_LIMIT;
  const intVal = Math.floor(num);
  if (intVal < 1) return FACETED_DEFAULT_LIMIT;
  return Math.min(intVal, FACETED_MAX_LIMIT);
}

/** 安全 `ILIKE` 元字符转义（复用 audit 域单一事实源）。 */
export function escapeFacetLikeTerm(term: string): string {
  return escapeLikePattern(term.trim().slice(0, FACETED_MAX_KEYWORDS_LENGTH));
}

/** 生成用于 `ILIKE :pat ESCAPE '\\'` 的安全包含匹配模式串。 */
export function buildFacetLikePattern(term: string): string {
  return `%${escapeFacetLikeTerm(term)}%`;
}

/**
 * 生成命中聚焦摘要：
 *  - 折叠换行与多空白；
 *  - 若正文较长且关键词出现在后段，围绕首个命中点截取约 `maxLength` 字符窗口，
 *    让用户在命令面板一眼看到上下文。
 */
export function extractFacetedSnippet(
  text: string | null | undefined,
  keywordTokens: readonly string[],
  maxLength = 160,
): string {
  if (!text) return "";
  const compact = text.replace(/\s+/g, " ").trim();
  if (!compact) return "";
  if (compact.length <= maxLength) return compact;

  const lower = compact.toLowerCase();
  let bestPos = -1;
  for (const token of keywordTokens) {
    const t = token.trim().toLowerCase();
    if (!t) continue;
    const pos = lower.indexOf(t);
    if (pos !== -1 && (bestPos === -1 || pos < bestPos)) {
      bestPos = pos;
    }
  }

  if (bestPos <= Math.floor(maxLength / 3)) {
    return compact.slice(0, maxLength - 1) + "…";
  }

  const lead = Math.floor(maxLength / 3);
  const start = Math.max(0, bestPos - lead);
  const end = Math.min(compact.length, start + maxLength - 2);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < compact.length ? "…" : "";
  return `${prefix}${compact.slice(start, end).trim()}${suffix}`;
}

export interface RankableFacetedItem {
  id: string;
  kind: FacetedKind;
  title: string;
  snippet: string;
  status?: string | null;
  updatedAt: string;
  route: string;
  tags?: string[];
  score?: number;
  metadata?: Record<string, unknown>;
}

const KIND_ORDER_MAP: Readonly<Record<FacetedKind, number>> = {
  session: 0,
  kb: 1,
  sop: 2,
  task: 3,
  employee: 4,
  artifact: 5,
};

/**
 * 计算单条结果的确定性相关性分数（供跨 6 源统一排序）：
 *  - 精确标题命中 (+120) > 标题前缀 (+80) > 标题整词包含 (+55)
 *  - 逐词标题 (+25)、标签 (+15)、摘要 (+10) 命中加权
 *  - 活跃分面匹配加分（status / tag）
 *  - 平滑时间衰减（0..20 分，14 天半衰期）保证新鲜条目在同分时胜出
 */
export function scoreFacetedItem(
  item: RankableFacetedItem,
  parsed: Pick<
    ParsedFacetedSearchQuery,
    "keywords" | "keywordTokens" | "statuses" | "tags"
  >,
  nowMs = Date.now(),
): number {
  let score = 0;
  const titleLower = item.title.toLowerCase();
  const snippetLower = item.snippet.toLowerCase();
  const tagsLower = (item.tags ?? []).map((t) => t.toLowerCase());
  const fullKw = parsed.keywords.trim().toLowerCase();

  if (fullKw) {
    if (titleLower === fullKw) {
      score += 120;
    } else if (titleLower.startsWith(fullKw)) {
      score += 80;
    } else if (titleLower.includes(fullKw)) {
      score += 55;
    }
  }

  for (const rawTok of parsed.keywordTokens) {
    const tok = rawTok.trim().toLowerCase();
    if (!tok) continue;
    if (titleLower.includes(tok)) {
      score += 25;
    } else if (tagsLower.some((t) => t.includes(tok))) {
      score += 15;
    } else if (snippetLower.includes(tok)) {
      score += 10;
    }
  }

  if (
    parsed.statuses.length > 0 &&
    item.status &&
    parsed.statuses.includes(item.status.toLowerCase())
  ) {
    score += 10;
  }

  if (parsed.tags.length > 0 && tagsLower.length > 0) {
    for (const wantedTag of parsed.tags) {
      if (tagsLower.includes(wantedTag.toLowerCase())) {
        score += 10;
      }
    }
  }

  const ts = Date.parse(item.updatedAt);
  if (Number.isFinite(ts)) {
    const ageDays = Math.max(0, (nowMs - ts) / 86_400_000);
    score += 20 / (1 + ageDays / 14);
  }

  return Math.round(score * 100) / 100;
}

/** 跨源打分、稳定排序并截断至 `limit`。 */
export function rankFacetedItems<T extends RankableFacetedItem>(
  items: readonly T[],
  parsed: Pick<
    ParsedFacetedSearchQuery,
    "keywords" | "keywordTokens" | "statuses" | "tags"
  >,
  limit: number,
  nowMs = Date.now(),
): T[] {
  const scored = items.map((item) => ({
    ...item,
    score: scoreFacetedItem(item, parsed, nowMs),
  }));

  scored.sort((a, b) => {
    const scoreDiff = (b.score ?? 0) - (a.score ?? 0);
    if (scoreDiff !== 0) return scoreDiff;
    const tsA = Date.parse(a.updatedAt) || 0;
    const tsB = Date.parse(b.updatedAt) || 0;
    if (tsB !== tsA) return tsB - tsA;
    const kindDiff = KIND_ORDER_MAP[a.kind] - KIND_ORDER_MAP[b.kind];
    if (kindDiff !== 0) return kindDiff;
    return b.id.localeCompare(a.id);
  });

  return scored.slice(0, limit);
}
