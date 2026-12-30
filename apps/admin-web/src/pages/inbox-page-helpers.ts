/**
 * R87-A3：InboxPage 纯函数抽出（主组件函数体 > 300 行，抽到模块级）。
 */
import type { InboxSectionState } from '../api/inbox';

/**
 * 「查看全部收件箱」：清掉 `sections` 深链参数。
 * 没有该参数时返回 null（调用方无需更新 URL）。
 */
export function inboxParamsAfterShowAll(searchParams: URLSearchParams): URLSearchParams | null {
  if (!searchParams.has('sections')) return null;
  const remaining = new URLSearchParams(searchParams);
  remaining.delete('sections');
  return remaining;
}

/** 优先展开第一个有实际行的分组；队列快照不能抢占主操作的位置。 */
export function pickInboxDefaultExpandedKey<G extends { key: string; sections: InboxSectionState[] }>(
  visibleGroups: G[],
  folded: InboxSectionState[],
): G['key'] | undefined {
  return (
    visibleGroups.find((group) =>
      group.sections.some((section) => section.key !== 'queueStall' && section.items.length > 0),
    )?.key ??
    visibleGroups.find((group) => group.sections.some((section) => !folded.includes(section)))?.key
  );
}
