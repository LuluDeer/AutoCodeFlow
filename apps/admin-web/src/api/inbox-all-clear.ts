import type { InboxSectionState } from './inbox';

export function isInboxCountUncertain(section: InboxSectionState): boolean {
  return section.total === null || section.degraded === true;
}

export function isInboxSectionClear(section: InboxSectionState): boolean {
  if (section.status !== 'ready' || isInboxCountUncertain(section)) return false;
  // 探针触顶时，即使探到 0 条也只是下界。独立计数也可能大于已返回的行数。
  if (section.truncated || (typeof section.total === 'number' && section.total !== 0)) return false;

  // loadInbox 的队列横幅携带 snapshot（可为 null）。旧式仅含 items 的小节沿用行数判空。
  if (section.key === 'queueStall' && 'snapshot' in section) {
    const snapshot = section.snapshot;
    return snapshot?.stalled === false
      && snapshot.degraded === false
      && snapshot.degradedCounts === false
      && snapshot.workersKnown === true;
  }
  return section.items.length === 0;
}
