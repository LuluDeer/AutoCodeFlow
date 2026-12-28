/**
 * C6（Wave 26）员工抽屉「通知中心」—— 渲染层纯函数（无 React / 无 IPC / 无 window）。
 *
 * 四类合并成一条可读列表：
 *  ① 待审批（main 透传的 approvals/pending 行，kind='approval'）；
 *  ② 审批已通过待生效（同响应的 `stalled` 行，kind='stalled'，原因是 consumeFailure）；
 *  ③ 员工主动汇报（kind='proactive'）；
 *  ④ 待办计数（`counts` 摘要条；**只有「计数已知但审批列表读不到」时才合成一条
 *     kind='summary' 的说明行**，其余情况绝不强行造条目）。
 *
 * 合并口径（C6 边界明确要求）：三源时间戳先各自归一到 ISO 再排同一时钟，
 * 缺失时间的行放最后（不是「当成现在」）；同 key 去重；未知 ≠ 0。
 *
 * 归属口径（C2）：`scope === 'employee'` 表示审批/卡点行已按当前员工会话收口；
 * 但 `counts` / `stalledTotal` **仍是全平台计数**，文案必须标注「全平台」，不得
 * 冒充「该员工的待办数」。
 *
 * 已读水位（Wave 30 / C8 起）：**优先读主进程投影**（`acfConsole:employeeNotificationSeenGet`
 * 的 `{employeeId, keys, seenAt, updatedAt, revision, source:'main'}`，写后由
 * `acfConsole:employeeNotificationSeenChanged` 广播给所有窗口 ⇒ 主窗与独立窗口同一份水位），
 * 本文件的 `notificationSeenProjectionOf` / `notificationSeenChangedOf` /
 * `shouldApplyNotificationSeenProjection` 只负责**解析与收敛**（纯函数，不碰 IPC）。
 * 桥缺失/失败时退回本机 localStorage 集合 `acf.employee.notifications.seen.<employeeId>`
 * （读写一律 try/catch，存储不可用时退化成本进程内存 Map），并在界面上明确标注
 * 「仅本机」——降级保留，但不假装已同步。不做服务端已读、不写任何业务状态。
 */
import { formatLocaleDateTime } from '../i18n';

export const NOTIFICATION_SEEN_KEY_PREFIX = 'acf.employee.notifications.seen.';
/** 已读水位集合上限（超出淘汰最旧的 key，避免无限膨胀）。 */
export const NOTIFICATION_SEEN_MAX = 500;
/** 单个 key 上限（approvalKey / reportId 都远小于此）。 */
export const NOTIFICATION_KEY_MAX = 240;
/** 跨 IPC 文本上限（与 main 的 EMPLOYEE_NOTIFICATION_TEXT_MAX 同口径）。 */
export const NOTIFICATION_TEXT_MAX = 240;

export type NotificationSourceState = 'ok' | 'degraded';
export type NotificationProactiveSourceState = 'ok' | 'degraded' | 'skipped';
export type NotificationSourceName = 'approvals' | 'proactive' | 'counts';
/** main 聚合口径：employee = 审批/卡点行已按当前员工会话收口。 */
export type NotificationFeedScope = 'global' | 'employee';
/** 会话归属集合获取结果：skipped = 未收口；degraded = 归属不可知（审批行已隐藏）。 */
export type NotificationScopeState = 'ok' | 'degraded' | 'skipped';

export interface NotificationCenterSources {
  approvals: NotificationSourceState;
  proactive: NotificationProactiveSourceState;
  counts: NotificationSourceState;
}

export interface NotificationCenterCounts {
  /** 待审批单总数；null = 读不到（不是 0）。 */
  pendingApprovals: number | null;
  degraded: boolean;
}

/** main 透传的一行（未合并）。 */
export interface NotificationFeedRow {
  source: 'approval' | 'proactive' | 'stalled';
  key: string;
  sessionId: string | null;
  employeeId: string | null;
  title: string | null;
  label: string | null;
  detail: string | null;
  createdAt: string | null;
}

/** 校验通过的 main 载荷（形状非法 ⇒ null，调用方显示错误态）。 */
export interface NotificationFeedData {
  rows: NotificationFeedRow[];
  sources: NotificationCenterSources;
  counts: NotificationCenterCounts | null;
  /** 全平台卡点单总数；null = 未知（不是 0）。 */
  stalledTotal: number | null;
  /** 审批/卡点行是否已按当前员工收口（见 `NotificationFeedScope`）。 */
  scope: NotificationFeedScope;
  /** 会话集合获取结果；degraded 时组件要明确说明「审批行已隐藏」。 */
  employeeScope: NotificationScopeState;
  fetchedAt: string | null;
}

export type NotificationKind = 'approval' | 'stalled' | 'proactive' | 'summary';

export interface NotificationItemView {
  key: string;
  kind: NotificationKind;
  /** kind 中文标签（待审批 / 待生效 / 汇报 / 摘要）。 */
  kindLabel: string;
  /** 主标题（后端无标题时用稳定的兜底文案，不伪造会话 id 当标题）。 */
  title: string;
  /** 副标题：审批=工具名/理由/预览，汇报=状态，摘要=说明。 */
  subtitle: string;
  sessionId: string | null;
  employeeId: string | null;
  /** ISO；null = 该行没有可用时间（排最后）。 */
  createdAt: string | null;
}

/** 合并后的只读视图。 */
export interface NotificationCenterView {
  items: NotificationItemView[];
  sources: NotificationCenterSources;
  counts: NotificationCenterCounts | null;
  /** 全平台卡点单总数；null = 未知（不是 0）。 */
  stalledTotal: number | null;
  /** 'employee' ⇒ 审批/卡点行已按当前员工收口，counts 仍是全平台口径。 */
  scope: NotificationFeedScope;
  /** 会话集合获取结果（degraded = 归属不可知）。 */
  employeeScope: NotificationScopeState;
  fetchedAt: string | null;
}

/** 只依赖 getItem/setItem 的最小存储面（selftest 可注入假实现）。 */
export interface NotificationCenterStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function textOrNull(value: unknown, max = NOTIFICATION_TEXT_MAX): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function countOrNull(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.floor(value);
}

function sourceStateOf(value: unknown): NotificationSourceState {
  return value === 'ok' ? 'ok' : 'degraded';
}

function proactiveSourceOf(value: unknown): NotificationProactiveSourceState {
  if (value === 'ok') return 'ok';
  if (value === 'skipped') return 'skipped';
  return 'degraded';
}

/** 已读水位存储 key（导出供 selftest 断言命名稳定性）。 */
export function notificationSeenStorageKey(employeeId: string): string {
  return `${NOTIFICATION_SEEN_KEY_PREFIX}${employeeId}`;
}

/** 水位集合归一：只留非空短字符串，去重，超出上限保留最近的（尾部）。 */
export function normalizeSeenKeys(
  keys: readonly unknown[] | null | undefined,
  max = NOTIFICATION_SEEN_MAX,
): string[] {
  if (!Array.isArray(keys)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of keys) {
    if (typeof raw !== 'string') continue;
    const key = raw.trim();
    if (!key || key.length > NOTIFICATION_KEY_MAX) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out.length > max ? out.slice(out.length - max) : out;
}

/** JSON 解析水位（坏 JSON / 非数组 ⇒ []，不抛）。 */
export function parseSeenKeys(raw: unknown): string[] {
  if (typeof raw !== 'string' || raw.trim() === '') return [];
  try {
    return normalizeSeenKeys(JSON.parse(raw) as unknown[]);
  } catch {
    return [];
  }
}

/** 内存兜底（localStorage 不可用 / 抛异常时仍能工作，只是不跨刷新）。 */
const memorySeenKeys = new Map<string, string[]>();

/** 读水位：storage 缺失或抛异常 ⇒ 内存兜底；员工 id 为空 ⇒ []（不共用一条记录）。 */
export function readNotificationSeenKeys(
  employeeId: string,
  storage?: NotificationCenterStorage | null,
): string[] {
  const id = typeof employeeId === 'string' ? employeeId.trim() : '';
  if (!id) return [];
  const storageKey = notificationSeenStorageKey(id);
  if (storage === undefined || storage === null) return memorySeenKeys.get(storageKey) ?? [];
  try {
    const raw = storage.getItem(storageKey);
    return parseSeenKeys(raw);
  } catch {
    return memorySeenKeys.get(storageKey) ?? [];
  }
}

/**
 * 写水位：空员工 id ⇒ false（不落盘）；写失败静默降级到内存并返回 false。
 * 返回 true 表示真的写进了调用方给的 storage。
 */
export function writeNotificationSeenKeys(
  employeeId: string,
  keys: readonly unknown[] | null | undefined,
  storage?: NotificationCenterStorage | null,
): boolean {
  const id = typeof employeeId === 'string' ? employeeId.trim() : '';
  if (!id) return false;
  const storageKey = notificationSeenStorageKey(id);
  const normalized = normalizeSeenKeys(keys);
  memorySeenKeys.set(storageKey, normalized);
  if (storage === undefined || storage === null) return false;
  try {
    storage.setItem(storageKey, JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}

/**
 * 已读真相源：
 *  - `main`    = 主进程单一存储（同一账号的所有窗口共用一份水位，Wave 30 起的默认路径）；
 *  - `local`   = 本机 localStorage 降级（桥缺失或主进程写失败时，界面必须标注「仅本机」）；
 *  - `pending` = 已向主进程取水位但还没回来（此时**不**显示任何来源标注，避免闪一下「仅本机」）。
 */
export type NotificationSeenSource = 'main' | 'local' | 'pending';

/** 员工 id 上限（与 main 的 `EMPLOYEE_NOTIFICATION_SEEN_ID_MAX` 同口径）。 */
export const NOTIFICATION_SEEN_EMPLOYEE_ID_MAX = 120;

/** main 读回/广播的已读投影（与 `main/acf-console/employee-notification-seen.ts` 同形）。 */
export interface NotificationSeenProjection {
  employeeId: string;
  keys: string[];
  seenAt: string | null;
  updatedAt: string | null;
  /** 每次写成功 +1（单调）；渲染层据此丢弃乱序广播。 */
  revision: number;
  source: 'main';
}

/** 渲染层的水位视图：未读角标与通知中心列表**共用这一份投影**（不另开真相源）。 */
export interface NotificationSeenView {
  keys: string[];
  source: NotificationSeenSource;
  revision: number;
}

/** 空视图（本机降级 / 尚未取到投影时用；keys 仍走与 main 同口径的归一）。 */
export function emptyNotificationSeenView(
  source: NotificationSeenSource,
  keys?: readonly unknown[] | null,
): NotificationSeenView {
  return { keys: normalizeSeenKeys(keys ?? []), source, revision: 0 };
}

/**
 * main 投影解析：接受三种入参形状（读回 `{ok:true,data:投影}`、写回
 * `{ok:true,data:{projection,added,dropped}}`、广播的裸投影）。
 * 坏形状 / `ok:false` / 员工 id 不符 / `source` 不是 `main` ⇒ null（调用方保持本机水位，
 * **绝不**用空集合冒充「主进程说全未读」，否则一次坏包就把已读全清）。
 */
export function notificationSeenProjectionOf(
  raw: unknown,
  expectedEmployeeId = '',
): NotificationSeenProjection | null {
  const envelope = isRecord(raw) && typeof raw.ok === 'boolean' ? raw : null;
  if (envelope !== null && envelope.ok !== true) return null;
  const payload = envelope !== null ? envelope.data : raw;
  const data = isRecord(payload) && isRecord(payload.projection) ? payload.projection : payload;
  if (!isRecord(data) || !Array.isArray(data.keys)) return null;
  const employeeId = typeof data.employeeId === 'string' ? data.employeeId.trim() : '';
  if (employeeId === '' || employeeId.length > NOTIFICATION_SEEN_EMPLOYEE_ID_MAX) return null;
  const expected = typeof expectedEmployeeId === 'string' ? expectedEmployeeId.trim() : '';
  if (expected !== '' && employeeId !== expected) return null;
  if (data.source !== 'main') return null;
  return {
    employeeId,
    keys: normalizeSeenKeys(data.keys as readonly unknown[]),
    seenAt: isoOrNull(data.seenAt),
    updatedAt: isoOrNull(data.updatedAt),
    revision: countOrNull(data.revision) ?? 0,
    source: 'main',
  };
}

/** 广播载荷 → 投影（`acfConsole:employeeNotificationSeenChanged` 的入参）。 */
export function notificationSeenChangedOf(raw: unknown): NotificationSeenProjection | null {
  return notificationSeenProjectionOf(raw, '');
}

/**
 * 是否把 incoming 并进当前视图：同员工、`source='main'`、且 revision **不比当前旧**。
 * 乱序到达的广播（另一窗口更早一次写）被丢弃，水位只前进不倒退。
 */
export function shouldApplyNotificationSeenProjection(
  employeeId: string,
  current: Pick<NotificationSeenView, 'revision' | 'source'>,
  incoming: NotificationSeenProjection | null,
): boolean {
  if (incoming === null) return false;
  const expected = typeof employeeId === 'string' ? employeeId.trim() : '';
  if (expected === '' || incoming.employeeId !== expected) return false;
  if (incoming.source !== 'main') return false;
  if (current.source === 'pending') return true;
  return incoming.revision >= current.revision;
}

/** 来源标注：`local` 必须明说「仅本机」，`pending` 不渲染（避免闪一下错误来源）。 */
export function notificationSeenSourceLabel(source: NotificationSeenSource): string | null {
  if (source === 'main') return '已读状态：主进程同步（同一账号的所有窗口共用一份水位）';
  if (source === 'local') return '已读状态：仅本机（主进程通道不可用，其他窗口的已读水位不会同步）';
  return null;
}

/** 关注 next 集合的并集（previous 顺序在前，新 key 追加在后，超上限淘汰最旧）。 */
export function markAllSeen(
  previous: readonly string[] | null | undefined,
  items: readonly Pick<NotificationItemView, 'key'>[],
  max = NOTIFICATION_SEEN_MAX,
): string[] {
  const merged = normalizeSeenKeys([...(previous ?? []), ...items.map((item) => item.key)]);
  return merged.length > max ? merged.slice(merged.length - max) : merged;
}

/** 单条已读：并集只加一条（点击某条后把它的 key 记进水位）。 */
export function markSeen(
  previous: readonly string[] | null | undefined,
  key: string,
): string[] {
  return markAllSeen(previous, [{ key }]);
}

/** 未读 key：水位集合里没有出现过即未读。 */
export function unreadNotificationKeys(
  items: readonly Pick<NotificationItemView, 'key'>[],
  seenKeys: readonly string[] | ReadonlySet<string> | null | undefined,
): string[] {
  const seen =
    seenKeys instanceof Set
      ? seenKeys
      : new Set(
          Array.isArray(seenKeys)
            ? (seenKeys as readonly string[])
            : [],
        );
  const out: string[] = [];
  for (const item of items) if (!seen.has(item.key)) out.push(item.key);
  return out;
}

/** 未读数（顶部角标）。 */
export function newNotificationCount(
  items: readonly Pick<NotificationItemView, 'key'>[],
  seenKeys: readonly string[] | ReadonlySet<string> | null | undefined,
): number {
  return unreadNotificationKeys(items, seenKeys).length;
}

/** kind 标签。 */
export function notificationKindLabel(kind: NotificationKind): string {
  if (kind === 'approval') return '待审批';
  if (kind === 'stalled') return '待生效';
  if (kind === 'proactive') return '汇报';
  return '摘要';
}

/** 汇报状态 → 人话（未知状态不假装已知，显示原始码）。 */
export function notificationProactiveStatusLabel(status: string | null): string {
  if (status === null) return '汇报';
  if (status === 'sent') return '已送达';
  if (status === 'suppressed_rate_limited') return '限流抑制';
  if (status === 'suppressed_muted') return '静音抑制';
  return status;
}

/** 审批副标题：工具名 + 理由/预览（都缺 ⇒ 空串）。 */
export function notificationApprovalSubtitle(
  label: string | null,
  detail: string | null,
): string {
  const parts: string[] = [];
  if (label) parts.push(`工具 ${label}`);
  if (detail) parts.push(detail);
  return parts.join(' · ');
}

/**
 * 卡点原因 → 人话。main 已把 `consumeFailure` 归一成中文；这里再做一层防御：
 * 万一上层直接给了原始码，仍翻成中文；真正未知的码原样显示（不假装已知）。
 */
export function notificationStalledFailureLabel(detail: string | null): string {
  if (detail === null) return '审批已通过但尚未生效';
  if (detail === 'policy_changed') return '审批策略已变更，需重新审批';
  if (detail === 'not_granted') return '审批已失效（不再处于可生效状态）';
  if (detail === 'missing') return '审批记录已不存在（可能已过期或被清理）';
  return detail;
}

/** 卡点副标题：「审批已通过待生效」+ 工具名 + 原因（原因缺失给通用文案）。 */
export function notificationStalledSubtitle(label: string | null, detail: string | null): string {
  const head = label ? `审批已通过待生效（工具 ${label}）` : '审批已通过待生效';
  return detail ? `${head}：${detail}` : head;
}

/** 单行归一：缺 key 的坏行丢弃（不猜、不占位）。 */
export function normalizeNotificationRow(raw: unknown): NotificationItemView | null {
  if (!isRecord(raw)) return null;
  const key = textOrNull(raw.key, NOTIFICATION_KEY_MAX);
  if (!key) return null;
  const source: 'approval' | 'proactive' | 'stalled' =
    raw.source === 'proactive'
      ? 'proactive'
      : raw.source === 'stalled'
        ? 'stalled'
        : 'approval';
  const kind: NotificationKind = source;
  const title = textOrNull(raw.title);
  const label = textOrNull(raw.label, 120);
  const detail = textOrNull(raw.detail);
  const fallbackTitle =
    kind === 'proactive'
      ? '员工汇报'
      : kind === 'stalled'
        ? '审批已通过待生效'
        : '待审批（会话无标题）';
  const subtitle =
    kind === 'proactive'
      ? notificationProactiveStatusLabel(label)
      : kind === 'stalled'
        ? notificationStalledSubtitle(label, notificationStalledFailureLabel(detail))
        : notificationApprovalSubtitle(label, detail);
  return {
    key,
    kind,
    kindLabel: notificationKindLabel(kind),
    title: title ?? fallbackTitle,
    subtitle,
    sessionId: textOrNull(raw.sessionId, 120),
    employeeId: textOrNull(raw.employeeId, 120),
    createdAt: isoOrNull(raw.createdAt),
  };
}

/** main 载荷解析：`items` 不是数组 ⇒ null（整页错误，不伪造空列表）。 */
export function notificationFeedDataOf(raw: unknown): NotificationFeedData | null {
  if (!isRecord(raw) || !Array.isArray(raw.items)) return null;
  const sourcesRaw = isRecord(raw.sources) ? raw.sources : null;
  const sources: NotificationCenterSources = {
    approvals: sourceStateOf(sourcesRaw?.approvals),
    proactive: proactiveSourceOf(sourcesRaw?.proactive),
    counts: sourceStateOf(sourcesRaw?.counts),
  };
  const countsRaw = isRecord(raw.counts) ? raw.counts : null;
  const counts: NotificationCenterCounts | null =
    countsRaw === null
      ? null
      : {
          pendingApprovals: countOrNull(countsRaw.pendingApprovals),
          degraded: countsRaw.degraded === true,
        };
  const scope: NotificationFeedScope = raw.scope === 'employee' ? 'employee' : 'global';
  return {
    rows: raw.items,
    sources,
    counts,
    stalledTotal: countOrNull(raw.stalledTotal),
    scope,
    employeeScope:
      scope === 'employee' ? (raw.employeeScope === 'ok' ? 'ok' : 'degraded') : 'skipped',
    fetchedAt: textOrNull(raw.fetchedAt, 120),
  };
}

/**
 * 「计数已知但审批列表读不到」时的合成说明行：这是**唯一**允许造条目的场景
 * （它表达的是「有 3 条待审批，但列表此刻拿不到」这一事实，不是编造行）。
 * 其它情况（列表 ok / 列表有行 / 计数未知）一律不合成。
 */
export function summaryNotificationItem(
  data: Pick<NotificationFeedData, 'counts' | 'sources'> & {
    scope?: NotificationFeedScope;
  },
  items: readonly NotificationItemView[],
): NotificationItemView | null {
  if (data.sources.approvals !== 'degraded') return null;
  if (items.some((item) => item.kind === 'approval')) return null;
  const pending = data.counts?.pendingApprovals ?? null;
  if (pending === null || pending <= 0) return null;
  const employeeScope = data.scope === 'employee';
  return {
    key: 'summary:pending-approvals',
    kind: 'summary',
    kindLabel: notificationKindLabel('summary'),
    // 员工视图里的 counts 是全平台口径：合成行也必须说清，不冒充该员工专属。
    title: `${employeeScope ? '全平台 ' : ''}${pending} 条待审批`,
    subtitle: employeeScope
      ? '全平台审批列表暂不可用，仅显示全平台计数'
      : '审批列表暂不可用，仅显示计数',
    sessionId: null,
    employeeId: null,
    createdAt: null,
  };
}

function sortKeyOf(item: NotificationItemView): number | null {
  if (item.createdAt === null) return null;
  const ms = Date.parse(item.createdAt);
  return Number.isFinite(ms) ? ms : null;
}

const KIND_RANK: Readonly<Record<NotificationKind, number>> = {
  approval: 0,
  stalled: 1,
  proactive: 2,
  summary: 3,
};

/**
 * 合并排序：按 ISO 时间倒序（新 → 旧）；无时间的行排最后（时间缺失 ≠ 最新）；
 * 同 key 去重（**保留有时间的那个**，都不带时间去先到者）；同时间按 kind / key
 * 稳定排序，保证同一输入恒得同一顺序。
 */
export function mergeNotificationItems(
  items: readonly NotificationItemView[],
): NotificationItemView[] {
  const byKey = new Map<string, NotificationItemView>();
  for (const item of items) {
    const existing = byKey.get(item.key);
    if (!existing) {
      byKey.set(item.key, item);
      continue;
    }
    if (existing.createdAt === null && item.createdAt !== null) byKey.set(item.key, item);
  }
  const unique = [...byKey.values()];
  unique.sort((a, b) => {
    const ak = sortKeyOf(a);
    const bk = sortKeyOf(b);
    if (ak !== null && bk !== null && ak !== bk) return bk - ak;
    if (ak === null && bk !== null) return 1;
    if (ak !== null && bk === null) return -1;
    if (KIND_RANK[a.kind] !== KIND_RANK[b.kind]) return KIND_RANK[a.kind] - KIND_RANK[b.kind];
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
  return unique;
}

/** 载荷 → 合并视图（归一 → 合成摘要行 → 去重排序）。 */
export function buildNotificationCenterView(data: NotificationFeedData): NotificationCenterView {
  const rows: NotificationItemView[] = [];
  for (const row of data.rows) {
    const item = normalizeNotificationRow(row);
    if (item) rows.push(item);
  }
  const summary = summaryNotificationItem(data, rows);
  const items = mergeNotificationItems(summary === null ? rows : [...rows, summary]);
  return {
    items,
    sources: data.sources,
    counts: data.counts,
    stalledTotal: data.stalledTotal,
    scope: data.scope,
    employeeScope: data.employeeScope,
    fetchedAt: data.fetchedAt,
  };
}

const SOURCE_LABELS: Readonly<Record<NotificationSourceName, string>> = {
  approvals: '审批列表',
  proactive: '汇报',
  counts: '待办计数',
};

/** 降级来源名（skipped 不算降级）。 */
export function degradedNotificationSources(
  sources: NotificationCenterSources,
): NotificationSourceName[] {
  const out: NotificationSourceName[] = [];
  if (sources.approvals === 'degraded') out.push('approvals');
  if (sources.proactive === 'degraded') out.push('proactive');
  if (sources.counts === 'degraded') out.push('counts');
  return out;
}

/**
 * 降级提示：`部分来源暂不可用` + 具体来源。**绝不写成「0 条」**——读不到不是没有。
 * 无降级 ⇒ null（组件不渲染这条）。
 */
export function notificationDegradedLabel(
  sources: NotificationCenterSources,
): string | null {
  const degraded = degradedNotificationSources(sources);
  if (degraded.length === 0) return null;
  return `部分来源暂不可用（${degraded.map((name) => SOURCE_LABELS[name]).join('、')}）`;
}

/**
 * 归属边界说明（只有「给了员工但会话集合读不到 / 超过 500 条上限」时出现）：
 * 用户必须知道审批/待生效行为什么空了，以及上方计数是全平台而非本员工。
 */
export function notificationScopeLabel(
  scope: NotificationFeedScope,
  employeeScope: NotificationScopeState,
): string | null {
  if (scope !== 'employee' || employeeScope !== 'degraded') return null;
  return '审批归属暂不可确认（本员工会话读取失败或超过 500 条上限），已隐藏审批/待生效行；上方计数为全平台口径';
}

/**
 * 待办计数摘要条：未知就明说未知，不回落 0。
 * 员工视图（scope='employee'）里这些计数是**全平台**口径 ⇒ 前缀「全平台」，
 * 不冒充「该员工的待办数」。
 * `stalledTotal` 已知时追加「待生效 N 条」；null（未知）时不追加，绝不写成 0。
 */
export function notificationCountsLabel(
  counts: NotificationCenterCounts | null,
  scope: NotificationFeedScope = 'global',
  stalledTotal: number | null = null,
): string {
  let label: string;
  if (counts === null) {
    label = '待办计数暂不可用';
  } else {
    const note = counts.degraded ? '（部分子查询读失败）' : '';
    label =
      counts.pendingApprovals === null
        ? `待审批数量未知${note}`
        : `待审批 ${counts.pendingApprovals} 条${note}`;
  }
  if (stalledTotal !== null) label += ` · 待生效 ${stalledTotal} 条`;
  return scope === 'employee' ? `全平台${label}` : label;
}

/** 条目时间展示（无时间 ⇒ 空串，组件据此隐藏时间列）。 */
export function notificationTimeLabel(createdAt: string | null): string {
  if (createdAt === null) return '';
  const ms = Date.parse(createdAt);
  if (!Number.isFinite(ms)) return '';
  return formatLocaleDateTime(new Date(ms));
}

export type NotificationFeedOutcome =
  | { kind: 'ok'; view: NotificationCenterView }
  | { kind: 'error'; message: string };

/**
 * IPC 包络（{ok:true,data} / {ok:false,error}）→ 三态。
 * 坏形状与错误一律走 error（绝不用空列表冒充「没有通知」）。
 */
export function notificationFeedOutcome(raw: unknown): NotificationFeedOutcome {
  if (!isRecord(raw)) return { kind: 'error', message: '通知中心返回格式异常' };
  if (raw.ok === true) {
    const data = notificationFeedDataOf(raw.data);
    if (!data) return { kind: 'error', message: '通知中心数据形状异常' };
    return { kind: 'ok', view: buildNotificationCenterView(data) };
  }
  if (raw.ok === false) {
    const message =
      typeof raw.error === 'string' && raw.error.trim() !== ''
        ? raw.error.trim()
        : '加载通知中心失败';
    return { kind: 'error', message };
  }
  return { kind: 'error', message: '通知中心返回格式异常' };
}
