/**
 * 通知中心单一事实源（R16 范式 · R89-C4）——纯函数，无 React/无 IO。
 *
 * 规则：
 *  1. 条目不可变：normalizeNotification 产出新对象与 item 副本，不改入参；
 *  2. 已读单向：markRead 只把 false→true（已读原样返回同一引用），
 *     mergeReadState 拒绝「未读快照覆盖已读」（服务端旧响应不得把已读拉回未读）；
 *  3. 保留期：7 天内一律保留；更早的只保留最新已读 100 条（NOTIFICATION_RETENTION）；
 *  4. 源不可读：canRenderEntry 返回 false —— 该来源的条目一律不画（不补空、不猜测）。
 */
import type { UserNotificationItemDto } from "../../api/userNotifications";

/** 保留期常量：7 天窗口 + 已读最多留 100 条。 */
export const NOTIFICATION_RETENTION = {
  days: 7,
  readKeep: 100,
} as const;

/** 用户收件箱这一来源的稳定标识（对应 GET /api/user-notifications）。 */
export const NOTIFICATION_SOURCE_USER = "user-notifications";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface NotificationEntry {
  readonly key: string;
  readonly source: string;
  readonly kind: string;
  /** createdAt 的毫秒时间戳；解析失败为 0（按最旧处理，不抛错）。 */
  readonly at: number;
  readonly read: boolean;
  readonly item: UserNotificationItemDto;
}

function notificationTimeOf(iso: string | null | undefined): number {
  if (!iso) return 0;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : 0;
}

function compareEntries(a: NotificationEntry, b: NotificationEntry): number {
  if (b.at !== a.at) return b.at - a.at;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/** 把后端 DTO 规范化为不可变条目（新对象 + item 浅副本；不改入参）。 */
export function normalizeNotification(
  item: UserNotificationItemDto,
  source: string = NOTIFICATION_SOURCE_USER,
): NotificationEntry {
  return {
    key: item.id,
    source,
    kind: item.kind,
    at: notificationTimeOf(item.createdAt),
    read: Boolean(item.readAt),
    item: { ...item },
  };
}

/** 已读单向：false→true；已读条目原样返回（同一引用，不制造新对象）。 */
export function markRead(
  entry: NotificationEntry,
  readAt: string,
): NotificationEntry {
  if (entry.read) return entry;
  return {
    ...entry,
    read: true,
    item: { ...entry.item, readAt: entry.item.readAt ?? readAt },
  };
}

/**
 * 合并两份观测：已读是单调的 —— prev 已读而 next 未读（旧快照/陈旧响应）时
 * 拒绝回退，保留 prev 的 read 与 readAt。
 */
export function mergeReadState(
  prev: NotificationEntry,
  next: NotificationEntry,
): NotificationEntry {
  if (!prev.read) return next;
  if (next.read) return next;
  return {
    ...next,
    read: true,
    item: {
      ...next.item,
      readAt: prev.item.readAt ?? next.item.readAt ?? new Date(0).toISOString(),
    },
  };
}

/**
 * DTO 便捷入口（NotificationBell 的已读动作走这里）：
 *  - updated 为空 → 本地乐观置已读（readAtIso）；
 *  - updated 为未读旧快照 → 被 mergeReadState 拒绝，不回退已读。
 */
export function markItemRead(
  item: UserNotificationItemDto,
  updated: UserNotificationItemDto | null | undefined,
  readAtIso: string,
): UserNotificationItemDto {
  const marked = markRead(normalizeNotification(item), readAtIso);
  if (!updated) return marked.item;
  return mergeReadState(marked, normalizeNotification(updated)).item;
}

/** 保留期裁剪：7 天内全留；更早的只留最新已读 readKeep 条（按 at 降序）。 */
export function pruneNotifications(
  entries: readonly NotificationEntry[],
  now: number,
  retention: { readonly days: number; readonly readKeep: number } = NOTIFICATION_RETENTION,
): NotificationEntry[] {
  const cutoff = now - retention.days * DAY_MS;
  const sorted = [...entries].sort(compareEntries);
  const staleRead = sorted
    .filter((e) => e.at < cutoff && e.read)
    .slice(0, retention.readKeep);
  const kept = new Set<string>();
  for (const e of sorted) if (e.at >= cutoff) kept.add(e.key);
  for (const e of staleRead) kept.add(e.key);
  return sorted.filter((e) => kept.has(e.key));
}

/** 源不可读 ⇒ 该来源条目不画（readableSources 只应包含本次真正读成功的来源）。 */
export function canRenderEntry(
  entry: NotificationEntry,
  readableSources: ReadonlySet<string>,
): boolean {
  return readableSources.has(entry.source);
}

/**
 * 供组件消费：规范化 → 保留期裁剪（R91-E2 接入运行路径）→ 源可读过滤 → 回 DTO（不改入参数组）。
 * now 缺省为当前时间；测试可注入固定 now。
 */
export function selectRenderableItems(
  items: readonly UserNotificationItemDto[],
  readableSources: ReadonlySet<string>,
  source: string = NOTIFICATION_SOURCE_USER,
  now: number = Date.now(),
): UserNotificationItemDto[] {
  return pruneNotifications(
    items.map((it) => normalizeNotification(it, source)),
    now,
  )
    .filter((e) => canRenderEntry(e, readableSources))
    .map((e) => e.item);
}
