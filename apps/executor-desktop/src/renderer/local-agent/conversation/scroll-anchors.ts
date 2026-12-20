/**
 * 对话区滚动/审批折叠的纯函数（ConversationPane 外提）。
 *
 * 这里只做几何与文案拼接，不碰 DOM、不引 React：让 selftest 能直接真执行覆盖
 * CV-01 失败首屏判定、CV-03 回到最新文案、CV-04 展开锚点、CV-05 已处理过滤、
 * CV-08 resize 保可见增量；组件里只保留 ref/observer 接线。
 */
import type { LocalApproval, LocalSessionStatus } from '../types';

export interface AnchorRect {
  top: number;
  bottom: number;
  height: number;
}

/** CV-03：无新消息时只显示「回到最新」，有 newCount 才追加「N 条新消息」。 */
export function jumpLatestText(
  newCount: number,
  backToLatest: string,
  newMessages: (count: number) => string,
): string {
  return newCount > 0 ? `${backToLatest} · ${newMessages(newCount)}` : backToLatest;
}

/** CV-05：已处理审批 = granted/denied，保持传入顺序（C3 的 allApprovals 已排好）。 */
export function decidedApprovalsOf(approvals: readonly LocalApproval[] | null | undefined): LocalApproval[] {
  if (!Array.isArray(approvals)) return [];
  return approvals.filter((item) => item?.status === 'granted' || item?.status === 'denied');
}

/** CV-05：折叠区标题「已处理审批（N）」，只用既有文案片段拼接，避免新增 i18n 键。 */
export function decidedSummaryText(processedLabel: string, approvalsLabel: string, count: number): string {
  const processed = processedLabel.trim();
  const label = approvalsLabel.trim();
  const joiner = /[A-Za-z]$/.test(processed) ? ' ' : '';
  const ascii = /[A-Za-z]$/.test(label);
  return `${processed}${joiner}${label}${ascii ? '(' : '（'}${count}${ascii ? ')' : '）'}`;
}

/** CV-01：failed 会话首次进入不滚到底，先把失败卡/顶部上下文放进首屏。 */
export function shouldAnchorFailureFirstScreen(
  status: LocalSessionStatus,
  anchoredSessionId: string,
  sessionId: string,
): boolean {
  return status === 'failed' && anchoredSessionId !== sessionId;
}

/** 优先保留卡顶安全距离；恰能装下时让出间距，超长卡从标题开始读。 */
export function approvalTopDelta(card: AnchorRect, viewport: AnchorRect, safeGap: number): number {
  if (card.height <= 0 || viewport.height <= 0) return 0;
  const spare = viewport.height - card.height;
  const gap = spare < 0 ? safeGap : Math.min(safeGap, spare);
  return card.top - viewport.top - gap;
}

/**
 * CV-08：让审批卡完整回到视口的 scrollTop 增量。
 * 卡片高于视口时顶部对齐；否则只做最小位移，底部留 margin。
 */
export function keepCardVisibleDelta(card: AnchorRect, viewport: AnchorRect, margin = 12): number {
  if (card.height <= 0 || viewport.height <= 0) return 0;
  if (card.height + margin > viewport.height) return card.top - viewport.top - 8;
  if (card.bottom > viewport.bottom - margin) return card.bottom - (viewport.bottom - margin);
  if (card.top < viewport.top + 8) return card.top - viewport.top - 8;
  return 0;
}

/**
 * CV-04：展开执行过程后，首条工具行未完整进入视口时的最小 scrollTop 增量。
 * 优先按“行底刚好在视口底部上方 margin”补最小距离，避免把执行区整块顶到视口顶造成跳动。
 */
export function executionRevealDelta(firstRow: AnchorRect | null, viewport: AnchorRect, margin = 8): number {
  if (!firstRow) return 0;
  if (firstRow.top >= viewport.top && firstRow.bottom <= viewport.bottom) return 0;
  if (firstRow.bottom > viewport.bottom) return firstRow.bottom - (viewport.bottom - margin);
  return firstRow.top - viewport.top - margin;
}
