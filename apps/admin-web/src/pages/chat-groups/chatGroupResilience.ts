/**
 * 群聊消息流的「极端链路」纯判据（W-7 轮询退避分级 + W-8 窗口缺口检测/补齐）。
 *
 * 设计口径：
 * - 服务端 listMessages 返回的是「最新 limit 条可见消息」窗口（按 seq 升序），并非增量游标。
 *   本地累积态与服务器窗口一旦不再重叠（窗口滑过本地最大值），中间那段就被永久跳过——
 *   界面看起来完整、其实缺段。本模块只做判定与补齐编排，不做任何状态管理。
 * - 可见性过滤（私语）会让窗口内出现 seq 空洞，这是正常现象，**不能**据此判缺口；
 *   只有「服务器窗口最小 seq > 本地最大 seq + 1」才是真实缺口，
 *   再经 afterSeq/beforeSeq 区间回捞确认该段有没有可见消息。
 */

import type { ChatGroupMessage } from './chatGroupTypes';

/** 轮询基准间隔（ms）。 */
export const CHAT_GROUP_POLL_BASE_MS = 5000;
/** 轮询退避封顶（ms）。 */
export const CHAT_GROUP_POLL_MAX_MS = 15000;
/** 区间补齐单页大小（与首屏窗口一致）。 */
export const CHAT_GROUP_GAP_PAGE_LIMIT = 50;
/** 区间补齐最多翻页数（防病态数据下无限回捞）。 */
export const CHAT_GROUP_GAP_MAX_PAGES = 4;

/** 轮询分级状态：失败次数 / 下次间隔 / 是否降级。 */
export interface ChatGroupPollState {
  failures: number;
  delayMs: number;
  degraded: boolean;
}

export const CHAT_GROUP_POLL_OK: ChatGroupPollState = {
  failures: 0,
  delayMs: CHAT_GROUP_POLL_BASE_MS,
  degraded: false,
};

/** 连续失败 N 次后的下一次轮询间隔：5s → 10s → 15s（封顶），成功回 5s。 */
export function chatGroupPollDelay(failures: number): number {
  const n = Number.isFinite(failures) && failures > 0 ? Math.floor(failures) : 0;
  if (n === 0) return CHAT_GROUP_POLL_BASE_MS;
  return Math.min(CHAT_GROUP_POLL_MAX_MS, CHAT_GROUP_POLL_BASE_MS * 2 ** Math.min(n, 3));
}

/** 由连续失败次数推导分级状态。 */
export function chatGroupPollState(failures: number): ChatGroupPollState {
  const n = Number.isFinite(failures) && failures > 0 ? Math.floor(failures) : 0;
  return { failures: n, delayMs: chatGroupPollDelay(n), degraded: n > 0 };
}

/** 本地窗口与服务器最新窗口之间的 seq 缺口（闭区间，两端都可确定时才算）。 */
export interface ChatGroupGap {
  fromSeq: number;
  toSeq: number;
}

/**
 * 判定「窗口滑过」缺口：服务器最新窗口的最小 seq 比本地最大 seq 还大 1 以上 ⇒ 中间那段丢了。
 * 任一侧为空、或 seq 非法 ⇒ 不判定（返回 null，宁可漏报也不误报）。
 */
export function detectChatGroupGap(
  current: readonly ChatGroupMessage[],
  incoming: readonly ChatGroupMessage[],
): ChatGroupGap | null {
  if (current.length === 0 || incoming.length === 0) return null;
  let currentMax = Number.NEGATIVE_INFINITY;
  for (const m of current) {
    if (Number.isFinite(m.seq) && m.seq > currentMax) currentMax = m.seq;
  }
  let incomingMin = Number.POSITIVE_INFINITY;
  for (const m of incoming) {
    if (Number.isFinite(m.seq) && m.seq < incomingMin) incomingMin = m.seq;
  }
  if (!Number.isFinite(currentMax) || !Number.isFinite(incomingMin)) return null;
  if (incomingMin > currentMax + 1) {
    return { fromSeq: currentMax + 1, toSeq: incomingMin - 1 };
  }
  return null;
}

export interface ChatGroupGapFillResult {
  /** 区间是否已处理完（含「区间内没有任何可见消息」这种已确认的空洞）。 */
  ok: boolean;
  /** 回捞到的消息（调用方负责合并排序）。 */
  messages: ChatGroupMessage[];
  /** 仍未覆盖的缺口（ok=false 或翻页预算耗尽时非 null）。 */
  remaining: ChatGroupGap | null;
}

function minSeqOf(messages: readonly ChatGroupMessage[]): number {
  let min = Number.POSITIVE_INFINITY;
  for (const m of messages) {
    if (Number.isFinite(m.seq) && m.seq < min) min = m.seq;
  }
  return min;
}

function remainingOf(gap: ChatGroupGap, collected: readonly ChatGroupMessage[]): ChatGroupGap | null {
  const min = minSeqOf(collected);
  if (!Number.isFinite(min)) return gap;
  if (min > gap.fromSeq) return { fromSeq: gap.fromSeq, toSeq: min - 1 };
  return null;
}

/**
 * 按区间回捞缺口：afterSeq = fromSeq-1（排他下界）、beforeSeq 由 toSeq+1 起步逐页收窄。
 * 服务端在区间内按 seq 取「最高的 limit 条」，所以一页不足 limit ⇒ 区间已取尽（ok）。
 * 单页满 limit 说明区间还有更低段 ⇒ 把 beforeSeq 收到本页最小 seq 继续翻页，最多 MAX_PAGES 页。
 */
export async function fillChatGroupGap(
  gap: ChatGroupGap,
  fetchRange: (query: {
    afterSeq: number;
    beforeSeq: number;
    limit: number;
  }) => Promise<readonly ChatGroupMessage[]>,
): Promise<ChatGroupGapFillResult> {
  const collected: ChatGroupMessage[] = [];
  let beforeSeq = gap.toSeq + 1;
  for (let page = 0; page < CHAT_GROUP_GAP_MAX_PAGES; page += 1) {
    const raw = await fetchRange({
      afterSeq: gap.fromSeq - 1,
      beforeSeq,
      limit: CHAT_GROUP_GAP_PAGE_LIMIT,
    });
    const items = Array.isArray(raw) ? raw : [];
    collected.push(...items);
    if (items.length < CHAT_GROUP_GAP_PAGE_LIMIT) {
      return { ok: true, messages: collected, remaining: null };
    }
    const min = minSeqOf(items);
    if (!Number.isFinite(min) || min >= beforeSeq) {
      // 没有向上推进：交回剩余区间，不空转。
      return { ok: false, messages: collected, remaining: remainingOf(gap, collected) };
    }
    beforeSeq = min;
  }
  const remaining = remainingOf(gap, collected);
  return { ok: remaining === null, messages: collected, remaining };
}
