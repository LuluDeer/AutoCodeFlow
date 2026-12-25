/**
 * C4（Wave 30）员工会话**会话内查找** —— 纯函数（无 React / 无 DOM / 无 IPC）。
 *
 * 缺口（r66 C4）：Wave25 交付的检索是**跨会话**的（`EmployeeModule` 的搜索抽屉 →
 * 后端 `session-query`），会话**内部**没有任何查找能力；长会话（Wave26 窗口化之后）
 * 用户最常做的事是「刚才那段报错/那个路径在哪」，现在只能滚。
 *
 * ## 命中模型
 *
 * 一条命中 = **一行**（不是一次出现）：UI 高亮整行、上下条按行跳，所以同一行里出现
 * 十次也只算一条，记首次出现的位置与片段。
 *
 *   - `kind: 'step'`     步骤行（`content` 优先，没有再搜 `summary`），带 `seq`：
 *                        UI 用 `[data-step-seq]` 定位滚动 + 高亮；
 *   - `kind: 'toolCall'` 工具调用条目（`toolName` / `errorMessage`），带 `toolCallId`：
 *                        UI 滚到工具调用折叠区并高亮该条 `<li>`。
 *
 * ## 「只搜已加载」是硬边界（诚实登记）
 *
 * 数据面只有当前 `SessionDetailView`（detail 整份拉取 + SSE 增量），更早的步骤
 * **不在本地**；窗口化更让 DOM 里只有一屏。所以：
 *   - 只搜 `detail.steps` 里**会被渲染的行**（与 `SessionPaneParts.renderableSteps`
 *     同一口径：跳过 `role === 'system'` 与无正文的行）——搜不到的行也滚不过去，
 *     假装命中等于给一个点了没反应的入口；
 *   - 结果里带 `loadedSteps`，由查找条显示「仅搜索已加载内容（N 步）」。
 *
 * ## 归一
 *
 * 大小写不敏感 + 全角空格（U+3000）/制表/换行 ⇒ 半角空格 + **连续空白折叠成一个空格**
 * （用户在手输查询时多打了一个空格仍然能命中）。归一过程维护「归一后下标 → 原文下标」
 * 的映射，所以片段仍是从**原文**里切出来的（保留原始大小写与排版）。
 *
 * 空 query / 纯空白 query ⇒ 无命中；超长 query（> `SESSION_FIND_QUERY_MAX`）截断后搜索，
 * 结果里 `queryTruncated: true` 让 UI 能说明「按前 N 字搜的」。
 */
import type { SessionDetailView, SessionStepView } from './model';

/** 查询串长度上限（截断而不是拒绝：粘贴一大段代码来找是真实用法）。 */
export const SESSION_FIND_QUERY_MAX = 200;
/** 命中条数上限（超过就停，`truncated: true`；避免一次查找把 UI 拖死）。 */
export const SESSION_FIND_HITS_MAX = 200;
/** 片段长度上限（含省略号）。 */
export const SESSION_FIND_SNIPPET_MAX = 80;
/** 片段里命中位置之前保留的上下文字符数。 */
export const SESSION_FIND_SNIPPET_LEAD = 24;

/** 命中来自哪个字段（UI 可据此显示「命中在工具名/报错」）。 */
export type SessionFindField = 'content' | 'summary' | 'toolName' | 'errorMessage';

/** 一条命中（= 一行）。 */
export interface SessionFindHit {
  /** 稳定键（React key / effect 依赖用）：`step:<seq>` 或 `tool:<toolCallId>`。 */
  key: string;
  kind: 'step' | 'toolCall';
  /** 步骤序号（仅 `kind === 'step'`）。 */
  seq: number | null;
  /** 工具调用 id（仅 `kind === 'toolCall'`）。 */
  toolCallId: string | null;
  /** 命中行的角色（步骤才有；工具调用为 null）。 */
  role: string | null;
  field: SessionFindField;
  /** 命中在**原文**里的起始下标。 */
  index: number;
  /** 命中片段（原文切片，两端可能带 `…`）。 */
  snippet: string;
}

/** 一次查找的结果。 */
export interface SessionFindResult {
  /** 截断 + trim 后的查询串（空 = 用户没输入）。 */
  query: string;
  /** 归一后的查询串（空白已折叠、已小写）；空 ⇒ 一定没有命中。 */
  normalizedQuery: string;
  hits: SessionFindHit[];
  /** 命中达到上限，后面可能还有（不是「搜完了」）。 */
  truncated: boolean;
  /** query 超长被截断（按前 N 字搜的）。 */
  queryTruncated: boolean;
  /** 参与搜索的已加载步骤数（「仅搜索已加载内容」提示用）。 */
  loadedSteps: number;
  /** 参与搜索的已加载工具调用条数。 */
  loadedToolCalls: number;
}

/** 空结果（query 为空 / detail 为空都返回它，只带计数）。 */
function emptyResult(query: string, loadedSteps: number, loadedToolCalls: number): SessionFindResult {
  return {
    query,
    normalizedQuery: '',
    hits: [],
    // 未截断是「已加载窗口内全量命中」这一分支的值；截断由窗口外的 loadedSteps 数推导。
    truncated: false, // mutation-residue-ok: 该分支确实无截断，值由 loadedSteps 与窗口边界推导
    queryTruncated: false,
    loadedSteps,
    loadedToolCalls,
  };
}

/** 会被折叠成单个空格（并被归一长度吃掉）的空白字符。 */
function isCollapsibleSpace(code: number): boolean {
  // 空格 / 制表 / 换行 / 回车 / 换页 / 不换行空格 / 全角空格
  return (
    code === 0x20 ||
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0d ||
    code === 0x0c ||
    code === 0xa0 ||
    code === 0x3000
  );
}

interface NormalizedText {
  /** 归一后的文本（小写、空白折叠）。 */
  text: string;
  /** 归一后第 i 个字符对应原文的下标。 */
  map: number[];
}

/**
 * 归一文本 + 下标映射。
 * 小写只对「小写后仍是单字符」的码点生效（`İ` 这类会展开成两个码点的字符保持原样），
 * 保证映射永远 1:1 可回查。
 */
export function normalizeFindText(text: string): NormalizedText {
  const source = typeof text === 'string' ? text : '';
  const out: string[] = [];
  const map: number[] = [];
  /** 待输出的单个空格对应的原文下标（连续空白只保留**首个**的下标）。 */
  let pendingSpaceIndex = -1;
  let started = false;
  for (let index = 0; index < source.length; index += 1) {
    const code = source.charCodeAt(index);
    if (isCollapsibleSpace(code)) {
      if (started && pendingSpaceIndex < 0) pendingSpaceIndex = index;
      continue;
    }
    if (pendingSpaceIndex >= 0) {
      out.push(' ');
      map.push(pendingSpaceIndex);
      pendingSpaceIndex = -1;
    }
    started = true;
    const ch = source[index];
    const lowered = ch.toLowerCase();
    out.push(lowered.length === 1 ? lowered : ch);
    map.push(index);
  }
  return { text: out.join(''), map };
}

/** 归一查询串：截断 → trim → 空白折叠 → 小写。空串表示「不搜」。 */
export function normalizeFindQuery(query: string): string {
  if (typeof query !== 'string') return '';
  const trimmed = query.trim();
  if (!trimmed) return '';
  const limited = trimmed.length > SESSION_FIND_QUERY_MAX
    ? trimmed.slice(0, SESSION_FIND_QUERY_MAX)
    : trimmed;
  return normalizeFindText(limited).text;
}

/**
 * 片段：以命中起点为中心、上下各留点上下文，两端越界处补 `…`。
 * 切的是**原文**（不是归一后的串），长度不超过 `SESSION_FIND_SNIPPET_MAX`。
 */
export function buildFindSnippet(
  text: string,
  index: number,
  length: number,
  max: number = SESSION_FIND_SNIPPET_MAX,
  lead: number = SESSION_FIND_SNIPPET_LEAD,
): string {
  const source = typeof text === 'string' ? text : '';
  if (source.length === 0) return '';
  const limit = Number.isFinite(max) && max > 2 ? Math.floor(max) : SESSION_FIND_SNIPPET_MAX;
  const leadChars = Number.isFinite(lead) && lead > 0 ? Math.floor(lead) : SESSION_FIND_SNIPPET_LEAD;
  const start = Math.max(0, Math.min(source.length, Number.isFinite(index) ? Math.trunc(index) : 0) - leadChars);
  const hitLength = Number.isFinite(length) && length > 0 ? Math.trunc(length) : 1;
  const take = Math.max(hitLength, limit - (start > 0 ? 1 : 0) - (start + limit < source.length ? 1 : 0));
  const end = Math.min(source.length, start + take);
  const body = source.slice(start, end).replace(/\s+/g, ' ').trim();
  const head = start > 0 ? '…' : '';
  const tail = end < source.length ? '…' : '';
  return `${head}${body}${tail}`;
}

/** 在原文里找首次命中：返回原文下标与命中长度；找不到 ⇒ null。 */
export function findInText(
  text: string,
  normalizedQuery: string,
): { index: number; length: number } | null {
  if (!normalizedQuery) return null;
  const normalized = normalizeFindText(text);
  if (!normalized.text) return null;
  const at = normalized.text.indexOf(normalizedQuery);
  if (at < 0) return null;
  const start = normalized.map[at] ?? 0;
  const last = normalized.map[at + normalizedQuery.length - 1] ?? start;
  return { index: start, length: Math.max(1, last - start + 1) };
}

/** 与 `SessionPaneParts.renderableSteps` 同一口径：`system` 与无正文的行不渲染、也不搜。 */
function isRenderableStep(step: SessionStepView): boolean {
  if (!step || typeof step.seq !== 'number') return false;
  if (step.role === 'system') return false;
  return Boolean((step.content ?? '') || (step.summary ?? ''));
}

/**
 * 在已加载的会话详情里查（见文件头的「只搜已加载」边界）。
 * 纯函数：不改入参；坏形状（detail 为 null / steps 非数组）⇒ 空结果，不抛。
 */
export function findInSession(
  detail: SessionDetailView | null | undefined,
  query: string,
): SessionFindResult {
  const steps: SessionStepView[] = Array.isArray(detail?.steps) ? detail.steps : [];
  const toolCalls = Array.isArray(detail?.toolCalls) ? detail.toolCalls : [];
  const rawQuery = typeof query === 'string' ? query.trim() : '';
  const queryText = rawQuery.length > SESSION_FIND_QUERY_MAX
    ? rawQuery.slice(0, SESSION_FIND_QUERY_MAX)
    : rawQuery;
  const normalizedQuery = normalizeFindQuery(queryText);
  const loadedSteps = steps.filter(isRenderableStep).length;
  if (!normalizedQuery) return emptyResult(queryText, loadedSteps, toolCalls.length);

  const hits: SessionFindHit[] = [];
  let truncated = false;

  for (const step of steps) {
    if (hits.length >= SESSION_FIND_HITS_MAX) {
      truncated = true;
      break;
    }
    if (!isRenderableStep(step)) continue;
    const fields: { field: SessionFindField; text: string | null }[] = [
      { field: 'content', text: step.content },
      { field: 'summary', text: step.summary },
    ];
    for (const candidate of fields) {
      const body = candidate.text;
      if (typeof body !== 'string' || body === '') continue;
      const found = findInText(body, normalizedQuery);
      if (!found) continue;
      hits.push({
        key: `step:${step.seq}`,
        kind: 'step',
        seq: step.seq,
        toolCallId: null,
        role: typeof step.role === 'string' ? step.role : null,
        field: candidate.field,
        index: found.index,
        snippet: buildFindSnippet(body, found.index, found.length),
      });
      break; // 一行一条命中：content 命中就不再拿 summary 重复计数
    }
  }

  if (!truncated) {
    for (const call of toolCalls) {
      if (hits.length >= SESSION_FIND_HITS_MAX) {
        truncated = true;
        break;
      }
      const fields: { field: SessionFindField; text: string | null }[] = [
        { field: 'toolName', text: call.toolName },
        { field: 'errorMessage', text: call.errorMessage },
      ];
      for (const candidate of fields) {
        const body = candidate.text;
        if (typeof body !== 'string' || body === '') continue;
        const found = findInText(body, normalizedQuery);
        if (!found) continue;
        hits.push({
          key: `tool:${call.id}`,
          kind: 'toolCall',
          seq: null,
          toolCallId: call.id,
          role: null,
          field: candidate.field,
          index: found.index,
          snippet: buildFindSnippet(body, found.index, found.length),
        });
        break;
      }
    }
  }

  return {
    query: queryText,
    normalizedQuery,
    hits,
    truncated,
    queryTruncated: rawQuery.length > SESSION_FIND_QUERY_MAX,
    loadedSteps,
    loadedToolCalls: toolCalls.length,
  };
}

/**
 * 下一个命中（**环绕**）：`count <= 0` ⇒ -1；`current` 越界/非数 ⇒ 从 0 开始。
 * 纯函数，调用方拿结果写游标（本模块不持有状态）。
 */
export function nextHit(current: number, count: number): number {
  const total = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
  if (total === 0) return -1;
  const index = Number.isFinite(current) ? Math.trunc(current) : -1;
  if (index < 0 || index >= total) return 0;
  return (index + 1) % total;
}

/** 上一个命中（**环绕**）：`count <= 0` ⇒ -1；`current` 越界 ⇒ 落到最后一个。 */
export function prevHit(current: number, count: number): number {
  const total = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
  if (total === 0) return -1;
  const index = Number.isFinite(current) ? Math.trunc(current) : -1;
  if (index < 0) return total - 1;
  if (index >= total) return total - 1;
  return (index - 1 + total) % total;
}

/** 游标 → 命中（越界钳到范围内；无命中 ⇒ null）。 */
export function resolveFindHit(
  result: SessionFindResult | null | undefined,
  current: number,
): SessionFindHit | null {
  const hits = Array.isArray(result?.hits) ? result.hits : [];
  if (hits.length === 0) return null;
  const index = Number.isFinite(current) ? Math.trunc(current) : 0;
  return hits[Math.min(Math.max(index, 0), hits.length - 1)] ?? null;
}
