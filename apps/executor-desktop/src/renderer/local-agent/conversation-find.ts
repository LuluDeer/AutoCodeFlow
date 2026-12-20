/**
 * D12 对话内查找纯函数（无 React / DOM / Electron 依赖）。
 *
 * 把 conversationTurnGroups() 的轮次投影成「按屏幕阅读顺序」排列的纯文本片段：
 *   用户问题 → 助手正文 → 各 activity 的步骤摘要 → 审批标题 → 审批详情 → 审批原因。
 * 只在内存中读输入，不改任何 step / approval / 模块级状态。
 *
 * 匹配语义：
 * - 空 query、纯空白 query（trim 后为空）→ []；
 * - query 首尾空白先 trim；大小写用 toLowerCase 做无 locale 折叠（中文按原样子串）；
 * - 返回的 start/end 是原 text 的 UTF-16 下标，end 不含；同片段内不重叠、自左向右；
 * - 顺序固定：turnIndex 升序 → 片段在 turn 内的投影顺序 → start 升序。
 */
import type { ConversationTurnGroup } from './conversation/turn-units';

export type ConversationFindSegmentKind =
  | 'question'
  | 'assistant'
  | 'step'
  | 'approval-title'
  | 'approval-detail'
  | 'approval-reason';

export interface ConversationFindSegment {
  key: string;
  turnIndex: number;
  kind: ConversationFindSegmentKind;
  text: string;
}

export interface ConversationFindMatch {
  key: string;
  turnIndex: number;
  text: string;
  start: number;
  end: number;
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** 消息 unit 的片段 key（ConversationPane 用同一函数把消息文本与命中关联）。 */
export function conversationFindMessageSegmentKey(groupKey: string, unitIndex: number): string {
  return `${groupKey}:unit:${unitIndex}:message`;
}

/** 从 match.key（`<segmentKey>@<start>-<end>`）取回所属片段 key。 */
export function conversationFindSegmentKeyOfMatch(match: Pick<ConversationFindMatch, 'key'>): string {
  const at = typeof match?.key === 'string' ? match.key.lastIndexOf('@') : -1;
  return at < 0 ? '' : match.key.slice(0, at);
}

export function conversationFindSegments(
  turnGroups: readonly ConversationTurnGroup[] | null | undefined,
): ConversationFindSegment[] {
  const groups = Array.isArray(turnGroups) ? turnGroups : [];
  const out: ConversationFindSegment[] = [];
  for (let gi = 0; gi < groups.length; gi += 1) {
    const group = groups[gi];
    if (!group || typeof group !== 'object') continue;
    const turnIndex = typeof group.index === 'number' ? group.index : gi;
    const groupKey = typeof group.key === 'string' && group.key !== '' ? group.key : `turn-${turnIndex}`;
    const units = Array.isArray(group.units) ? group.units : [];
    for (let ui = 0; ui < units.length; ui += 1) {
      const unit = units[ui];
      if (!unit || typeof unit !== 'object') continue;
      if (unit.kind === 'message') {
        const text = textOf(unit.step?.summary);
        if (text === '') continue;
        out.push({
          key: conversationFindMessageSegmentKey(groupKey, ui),
          turnIndex,
          kind: unit.step?.kind === 'user' ? 'question' : 'assistant',
          text,
        });
      } else if (unit.kind === 'activity') {
        const activitySteps = Array.isArray(unit.steps) ? unit.steps : [];
        for (let si = 0; si < activitySteps.length; si += 1) {
          const text = textOf(activitySteps[si]?.summary);
          if (text === '') continue;
          out.push({
            key: `${groupKey}:unit:${ui}:step:${si}:summary`,
            turnIndex,
            kind: 'step',
            text,
          });
        }
      }
    }
    const approvals = Array.isArray(group.approvals) ? group.approvals : [];
    for (let ai = 0; ai < approvals.length; ai += 1) {
      const item = approvals[ai];
      if (!item || typeof item !== 'object') continue;
      const fields: Array<[ConversationFindSegmentKind, string, string]> = [
        ['approval-title', 'title', textOf(item.title)],
        ['approval-detail', 'detail', textOf(item.detail)],
        ['approval-reason', 'reason', textOf(item.reason)],
      ];
      for (const [kind, suffix, text] of fields) {
        if (text === '') continue;
        out.push({
          key: `${groupKey}:approval:${ai}:${suffix}`,
          turnIndex,
          kind,
          text,
        });
      }
    }
  }
  return out;
}

export function findConversationMatches(
  turnGroups: readonly ConversationTurnGroup[] | null | undefined,
  query: string,
): ConversationFindMatch[] {
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : '';
  if (needle === '') return [];
  const out: ConversationFindMatch[] = [];
  for (const segment of conversationFindSegments(turnGroups)) {
    const hay = segment.text.toLowerCase();
    let from = 0;
    while (from <= hay.length - needle.length) {
      const start = hay.indexOf(needle, from);
      if (start < 0) break;
      const end = start + needle.length;
      out.push({
        key: `${segment.key}@${start}-${end}`,
        turnIndex: segment.turnIndex,
        text: segment.text,
        start,
        end,
      });
      from = end;
    }
  }
  return out;
}

/** prev/next 回环：current + delta 对 total 取模（负数也回到合法区间）；total<=0 → -1。 */
export function cycleConversationFindIndex(current: number, delta: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return -1;
  const n = Math.trunc(total);
  const base = Number.isFinite(current) ? Math.trunc(current) : 0;
  const step = Number.isFinite(delta) ? Math.trunc(delta) : 0;
  return ((base + step) % n + n) % n;
}
