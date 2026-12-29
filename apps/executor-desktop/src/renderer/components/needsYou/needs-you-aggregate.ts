/**
 * R16：「待我处理」全会话聚合（纯函数层，零副作用）。
 *
 * 数据来源：
 *  - 当前本地会话的审批投影（由宿主从 activeSession.approvals 映射后传入）；
 *  - 其它等待审批的本地会话（经既有 localAgent.getSession 读取该会话 approvals）；
 *  - 中台跨会话待审批信封（经既有 acfConsole.listPendingApprovals 读取）。
 *
 * 纪律：
 *  - 不新造后端端点、不伪造审批键；缺 approvalKey 的行整行丢弃；
 *  - 按「会话 + item」去重，先到的来源优先（本地当前会话 > 本地其它会话 > 中台）；
 *  - 已读水位键按「会话::item」派生（seenKey），保证跨会话同名 id 不互相污染；
 *  - 排序：等待中优先、等待最久的在前；非等待项按时间新 → 旧；有界上限。
 */
import { needsYouStatusOf, type NeedsYouItem } from './needs-you-model';

export const NEEDS_YOU_AGGREGATE_MAX = 200;
/** 轮询其它本地会话详情时的单轮上限，避免一次唤醒打爆 IPC。 */
export const NEEDS_YOU_PEER_SESSION_LIMIT = 12;

export type NeedsYouSessionLabelMap =
  | ReadonlyMap<string, string | null | undefined>
  | Readonly<Record<string, string | null | undefined>>;

export interface AggregateNeedsYouOptions {
  /** 会话 id → 展示标签（通常取会话列表的 title）。 */
  sessionLabels?: NeedsYouSessionLabelMap | null;
  /** 聚合结果上限（缺省 NEEDS_YOU_AGGREGATE_MAX）。 */
  max?: number;
}

export interface NeedsYouSessionSummaryLike {
  id: string;
  title?: string | null;
  status?: string | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function cleanText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function labelFor(sessionId: string, labels: NeedsYouSessionLabelMap | null | undefined): string | null {
  if (!labels || !sessionId) return null;
  if (typeof (labels as ReadonlyMap<string, string | null | undefined>).get === 'function') {
    return cleanText((labels as ReadonlyMap<string, string | null | undefined>).get(sessionId));
  }
  return cleanText((labels as Readonly<Record<string, string | null | undefined>>)[sessionId]);
}

/** 已读水位键：会话 + item；无会话时退回原始 id。 */
export function needsYouSeenKeyFor(sessionId: string, id: string): string {
  const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
  return sid ? `${sid}::${id}` : id;
}

function timeOf(iso: string | null | undefined): number | null {
  if (typeof iso !== 'string' || iso.trim() === '') return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function compareUrgency(a: NeedsYouItem, b: NeedsYouItem): number {
  const aw = a.status === 'waiting' ? 0 : 1;
  const bw = b.status === 'waiting' ? 0 : 1;
  if (aw !== bw) return aw - bw;
  const at = timeOf(a.createdAt);
  const bt = timeOf(b.createdAt);
  if (at !== null && bt !== null && at !== bt) {
    // 等待中：等得最久的排最前；已决项：最新处理的排前。
    return aw === 0 ? at - bt : bt - at;
  }
  if (at !== null && bt === null) return -1;
  if (at === null && bt !== null) return 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * 多来源合并 → 去重（会话 + item）→ 补 sessionLabel / seenKey → 排序 → 有界截断。
 * sources 顺序即优先级：先出现的来源在重复键上胜出。
 */
export function aggregateNeedsYouItems(
  sources: readonly (readonly NeedsYouItem[])[],
  options: AggregateNeedsYouOptions = {},
): NeedsYouItem[] {
  const max = typeof options.max === 'number' && Number.isFinite(options.max)
    ? Math.max(0, Math.floor(options.max))
    : NEEDS_YOU_AGGREGATE_MAX;
  const seen = new Set<string>();
  const out: NeedsYouItem[] = [];
  for (const source of sources) {
    if (!Array.isArray(source)) continue;
    for (const item of source) {
      if (!item || typeof item.id !== 'string' || item.id.trim() === '') continue;
      const sessionId = typeof item.sessionId === 'string' ? item.sessionId.trim() : '';
      const key = needsYouSeenKeyFor(sessionId, item.id);
      if (seen.has(key)) continue;
      seen.add(key);
      const sessionLabel = cleanText(item.sessionLabel)
        ?? labelFor(sessionId, options.sessionLabels)
        ?? cleanText(item.sessionTitle);
      out.push({
        ...item,
        sessionId,
        sessionLabel,
        seenKey: cleanText(item.seenKey) ?? key,
      });
    }
  }
  out.sort(compareUrgency);
  return max > 0 ? out.slice(0, max) : [];
}

/**
 * 中台待审批信封（GET /api/agent/approvals/pending 的 data）→ NeedsYouItem[]。
 * 兼容信封 { items: [...] } 与裸数组；缺 approvalKey / sessionId / toolName 的行丢弃。
 */
export function needsYouItemsFromPendingApprovals(raw: unknown): NeedsYouItem[] {
  const rows = Array.isArray(raw)
    ? raw
    : (() => {
        const root = asRecord(raw);
        return root && Array.isArray(root.items) ? root.items : [];
      })();
  const out: NeedsYouItem[] = [];
  for (const row of rows) {
    const rec = asRecord(row);
    if (!rec) continue;
    const id = textOf(rec.approvalKey);
    const sessionId = textOf(rec.sessionId);
    const toolName = textOf(rec.toolName);
    if (!id || !sessionId || !toolName) continue;
    out.push({
      id,
      sessionId,
      sessionTitle: textOf(rec.sessionTitle),
      employeeId: null,
      employeeName: null,
      toolName,
      reason: textOf(rec.reason),
      preview: textOf(rec.preview),
      createdAt: textOf(rec.createdAt),
      status: 'waiting',
      scope: 'once',
    });
  }
  return out;
}

/**
 * 本地会话 approvals（LocalApproval[]）→ NeedsYouItem[]。
 * 用于其它等待审批的本地会话（getSession 详情）的只读投影。
 */
export function needsYouItemsFromLocalApprovals(
  sessionId: string,
  sessionTitle: string | null | undefined,
  approvals: readonly unknown[] | null | undefined,
): NeedsYouItem[] {
  const sid = textOf(sessionId);
  if (!sid || !Array.isArray(approvals)) return [];
  const title = textOf(sessionTitle);
  const out: NeedsYouItem[] = [];
  for (const row of approvals) {
    const rec = asRecord(row);
    if (!rec) continue;
    const id = textOf(rec.key);
    if (!id) continue;
    const toolName = textOf(rec.tool) ?? textOf(rec.title) ?? 'approval';
    out.push({
      id,
      sessionId: sid,
      sessionTitle: title,
      employeeId: null,
      employeeName: null,
      toolName,
      reason: textOf(rec.reason),
      preview: textOf(rec.detail),
      createdAt: textOf(rec.createdAt),
      status: needsYouStatusOf(rec.status),
      scope: rec.scope === 'session' ? 'session' : 'once',
    });
  }
  return out;
}

/** 从会话列表里挑出需要读取详情补全审批的本地会话（等待审批、非当前会话、有界）。 */
export function pendingPeerSessionIds(
  sessions: readonly NeedsYouSessionSummaryLike[],
  activeSessionId: string | null | undefined,
  limit: number = NEEDS_YOU_PEER_SESSION_LIMIT,
): string[] {
  const cap = typeof limit === 'number' && Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const session of sessions) {
    if (!session || typeof session.id !== 'string' || session.id === '' ) continue;
    if (session.id === activeSessionId) continue;
    if (session.status !== 'waiting_approval') continue;
    if (seen.has(session.id)) continue;
    seen.add(session.id);
    out.push(session.id);
    if (out.length >= cap) break;
  }
  return out;
}

/**
 * R79：聚合结果 + 陈旧标记。
 * `stale` 只在「至少一个来源最近一次读失败」时为 true —— 此时 items 是上次已知值，
 * 不是实时值；UI 必须显式说明，不能把它当新鲜数据展示。
 */
export interface NeedsYouAggregationResult {
  items: NeedsYouItem[];
  stale: boolean;
  lastFetchedAt: number | null;
  lastError: string | null;
  refresh: () => void;
}

/**
 * 兼容两种形状：新 hook 返回对象；旧桩/旧调用可能仍返回数组。
 * 保守口径：缺字段 ≠ 新鲜 —— `stale` 只在显式 true 时成立，`lastFetchedAt` 只在有限数字时成立；
 * `refresh` 缺省为 noop（不伪造一次成功读取）。
 */
export function normalizeNeedsYouAggregation(raw: unknown): NeedsYouAggregationResult {
  if (Array.isArray(raw)) {
    return {
      items: raw as NeedsYouItem[],
      stale: false,
      lastFetchedAt: null,
      lastError: null,
      refresh: () => {},
    };
  }
  const rec = asRecord(raw);
  const items = Array.isArray(rec?.items) ? (rec.items as NeedsYouItem[]) : [];
  const fetchedAt = rec?.lastFetchedAt;
  const error = rec?.lastError;
  return {
    items,
    stale: rec?.stale === true,
    lastFetchedAt: typeof fetchedAt === 'number' && Number.isFinite(fetchedAt) ? fetchedAt : null,
    lastError: typeof error === 'string' && error.trim() !== '' ? error : null,
    refresh: typeof rec?.refresh === 'function' ? (rec.refresh as () => void) : () => {},
  };
}

