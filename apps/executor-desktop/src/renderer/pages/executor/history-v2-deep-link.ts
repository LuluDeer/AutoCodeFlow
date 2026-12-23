/**
 * 历史 V2 深链的翻页纯函数：目标执行不在首屏时，沿 `getHistoryBefore` 游标继续取，
 * 命中即停；有硬上限，游标不前进/无更多立即停，绝不把 UI 挂在无限循环里。
 * 只做数据合并与游标推进，不碰 React 状态，便于裸 Node selftest 覆盖。
 */
import { oldestHistoryCursor } from '../history/history-cursor';
import type { HistoryV2Record } from './history-v2-data';

export interface HistoryV2DeepLinkPage {
  records: HistoryV2Record[];
  nextBefore?: string | number | null;
  hasMore?: boolean;
}

export interface HistoryV2DeepLinkResult {
  status: 'found' | 'missing' | 'error';
  records: HistoryV2Record[];
  cursor: string | number | null;
  hasMore: boolean;
  pages: number;
  error?: string;
}

/** 与旧历史页 DEEPLINK_PAGING_MAX_PAGES 同口径（每页约 40–500 条）。 */
export const HISTORY_V2_DEEPLINK_MAX_PAGES = 50;

export async function pageV2UntilFound({
  executionId,
  records,
  cursor,
  fetchPage,
  maxPages = HISTORY_V2_DEEPLINK_MAX_PAGES,
}: {
  executionId: string;
  records: readonly HistoryV2Record[];
  cursor: string | number | null;
  fetchPage: (before: string | number) => Promise<HistoryV2DeepLinkPage>;
  maxPages?: number;
}): Promise<HistoryV2DeepLinkResult> {
  const all = records.slice();
  const seen = new Set(all.map((record) => record.executionId));
  const initial = cursor ?? oldestHistoryCursor(all);
  let next: string | number | null = initial;
  let hasMore = initial !== null;
  let pages = 0;
  const result = (status: HistoryV2DeepLinkResult['status'], extra: Partial<HistoryV2DeepLinkResult> = {}): HistoryV2DeepLinkResult => ({
    status,
    records: all,
    cursor: next,
    hasMore,
    pages,
    ...extra,
  });

  if (all.some((record) => record.executionId === executionId)) return result('found');

  while (next !== null && pages < maxPages) {
    const before = next;
    let page: HistoryV2DeepLinkPage;
    try {
      page = await fetchPage(before);
    } catch (err) {
      return result('error', { error: err instanceof Error ? err.message : String(err) });
    }
    pages += 1;
    const incoming = Array.isArray(page?.records) ? page.records : [];
    for (const record of incoming) {
      if (!record || typeof record.executionId !== 'string' || !record.executionId) continue;
      if (seen.has(record.executionId)) continue;
      seen.add(record.executionId);
      all.push(record);
    }
    const rawNext = page?.nextBefore;
    const declaredNext = typeof rawNext === 'number'
      ? rawNext
      : typeof rawNext === 'string' && rawNext.trim() !== '' ? rawNext : null;
    // 服务端声明「还有更多」但没给游标时才回退计算（与列表页同口径）；
    // 明确 hasMore=false 时立即停，避免用本地游标多拉一页。游标不前进也停。
    const pageHasMore = page?.hasMore === true;
    hasMore = pageHasMore;
    const advanced: string | number | null = declaredNext ?? (pageHasMore ? oldestHistoryCursor(all) : null);
    next = advanced;
    if (all.some((record) => record.executionId === executionId)) return result('found');
    if (advanced === null || String(advanced) === String(before)) break;
  }
  return result('missing');
}
