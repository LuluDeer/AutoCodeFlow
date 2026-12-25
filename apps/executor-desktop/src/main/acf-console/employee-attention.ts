/**
 * C1（Wave 22）：数字员工待办角标 + 员工会话本地通知的 attention 源。
 *
 * 数据面（只读、复用 acfRequest 同一条 Bearer/401 刷新通道）：
 *  - `GET /api/agent/inbox/counts`             —— 全局待办计数（含 degraded / null 语义）；
 *  - `GET /api/agent/approvals/pending?limit=20` —— 待审批单（含 sessionId / approvalKey）。
 *
 * 归属求交：后端这两个端点的可见范围是「当前用户可读的会话」，**不是**「我名下
 * 数字员工会话」。本地缓存（EmployeeSessionDirectory，可由渲染层 remember 注入）
 * 记着「我加载过的员工会话 id」；只有 sessionId 在缓存里的审批单才计入员工待办。
 * 缓存未水合（null）⇒ total=null + degraded=true，绝不把「不知道」渲染成 0。
 *
 * 诚实语义（与 agent-inbox.dto.ts 的 null 纪律同源）：
 *  - `total === null` ⇒ `degraded === true`（读不到 ≠ 没有）；
 *  - pending 截断（returned < total）⇒ 员工侧计数不可知 ⇒ total=null；
 *  - counts 明确说全平台 0 条待审批 ⇒ 即便 pending 子查询失败也可断言员工侧 0，
 *    但仍 degraded=true（有一路源读不到）。
 *
 * 隐私：本模块只保留 approvalKey / sessionId / 员工名 —— **不读** sessionTitle、
 * preview、toolName、reason 或 prompt 正文。通知文案（employeeAttentionCopy）
 * 只含「员工名 + 通用动作」。
 *
 * 纯函数与 service 分离：所有副作用（request / 通知 / 定时器 / 时钟）可注入，
 * selftest 用内存替身即可驱动整条决策链。
 */
import type { AcfResult } from './types';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import {
  hasSensitiveTitleContent,
  inQuietHours,
  notifyCoalesceKey,
  sanitizeNotifyText,
} from '../notifier-rules';

/** 轮询间隔：30s 足够（审批等待以分钟计），也不会把中台读面打热。 */
export const EMPLOYEE_ATTENTION_POLL_INTERVAL_MS = 30_000;
/** 审批列表拉取上限（与后端 limit 上限 100 的默认值无关，这里固定 20）。 */
export const EMPLOYEE_ATTENTION_PENDING_LIMIT = 20;
/** 通知文案里员工名的最大长度（比会话标题 40 同口径）。 */
export const EMPLOYEE_ATTENTION_NAME_MAX = 40;
/** 本地员工会话目录的防膨胀上限。 */
export const EMPLOYEE_ATTENTION_DIRECTORY_MAX = 2_000;

export type EmployeeAttentionKind = 'approval' | 'stalled';

export interface EmployeeAttentionByKind {
  approval: number | null;
  stalled: number | null;
}

/**
 * 跨 IPC 的公开视图：**只有计数**（无标题、无参数、无正文）。
 * total === null 表示「未知」，调用方必须隐藏角标而不是显示 0。
 */
export interface EmployeeAttentionView {
  total: number | null;
  byKind: EmployeeAttentionByKind;
  degraded: boolean;
}

/** 主进程内部的待办项（去重 / 通知用）；绝不整体跨 IPC。 */
export interface EmployeeAttentionItem {
  kind: EmployeeAttentionKind;
  /** 去重键：`<kind>:<approvalKey>`。 */
  key: string;
  approvalKey: string;
  sessionId: string;
  employeeName: string | null;
}

export interface EmployeeAttentionSnapshot extends EmployeeAttentionView {
  items: EmployeeAttentionItem[];
}

/** 交给 notifier 的通知载荷：没有标题 / 预览 / prompt 正文。 */
export interface EmployeeAttentionNotice {
  kind: EmployeeAttentionKind;
  key: string;
  approvalKey: string;
  sessionId: string;
  employeeName: string | null;
}

/** `GET /api/agent/inbox/counts` 的防御性投影（只用 pendingApprovals / degraded）。 */
export interface EmployeeAttentionCounts {
  pendingApprovals: number | null;
  degraded: boolean;
}

export interface EmployeeAttentionPendingItem {
  approvalKey: string;
  sessionId: string;
}

/** `GET /api/agent/approvals/pending` 的防御性投影（只保留定位字段）。 */
export interface EmployeeAttentionPending {
  items: EmployeeAttentionPendingItem[];
  stalled: EmployeeAttentionPendingItem[];
  total: number | null;
  truncated: boolean;
  degraded: boolean;
}

/** 本地员工会话目录的只读视图；null = 尚未水合（未知）。 */
export interface EmployeeAttentionDirectoryView {
  ids: ReadonlySet<string>;
  nameOf(sessionId: string): string | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function countOrNull(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.floor(value);
}

/** 解析 counts 响应；形状不对（非对象）⇒ null（按「读不到」处理）。 */
export function parseEmployeeAttentionCounts(raw: unknown): EmployeeAttentionCounts | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  return {
    pendingApprovals: countOrNull(rec.pendingApprovals),
    degraded: rec.degraded === true,
  };
}

function pendingItemsOf(raw: unknown): EmployeeAttentionPendingItem[] | null {
  if (!Array.isArray(raw)) return null;
  const out: EmployeeAttentionPendingItem[] = [];
  for (const entry of raw) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const approvalKey = typeof rec.approvalKey === 'string' ? rec.approvalKey.trim() : '';
    const sessionId = typeof rec.sessionId === 'string' ? rec.sessionId.trim() : '';
    if (!approvalKey || !sessionId) continue;
    out.push({ approvalKey, sessionId });
  }
  return out;
}

/** 解析 pending 响应；items 不是数组 ⇒ null（整包不可信）。 */
export function parseEmployeeAttentionPending(raw: unknown): EmployeeAttentionPending | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const items = pendingItemsOf(rec.items);
  if (items === null) return null;
  const stalled = pendingItemsOf(rec.stalled) ?? [];
  const total = countOrNull(rec.total);
  const returned = countOrNull(rec.returned);
  const truncated =
    rec.truncated === true ||
    (total !== null && (returned !== null ? returned < total : items.length < total));
  return {
    items,
    stalled,
    total,
    truncated,
    degraded: rec.degraded === true,
  };
}

function unknownSnapshot(): EmployeeAttentionSnapshot {
  return { total: null, byKind: { approval: null, stalled: null }, degraded: true, items: [] }; // mutation-residue-ok: 由输入长度或数据可用性推导的契约字段，非钉死常量
}

/**
 * 纯函数：两份响应 × 本地员工会话目录 ⇒ 员工待办快照。
 *
 * - directory === null（缓存未水合）⇒ 未知（total=null, degraded=true）；
 * - pending 读不到 / total=null / 被截断 ⇒ 未知（除非 counts 明确说全平台 0）；
 * - 否则按 sessionId 求交，total = approval + stalled（均为员工会话）。
 */
export function buildEmployeeAttentionSnapshot(input: {
  counts: EmployeeAttentionCounts | null;
  pending: EmployeeAttentionPending | null;
  directory: EmployeeAttentionDirectoryView | null;
}): EmployeeAttentionSnapshot {
  const { counts, pending, directory } = input;
  if (directory === null) return unknownSnapshot();

  const countsSayZero =
    counts !== null && counts.degraded !== true && counts.pendingApprovals === 0;

  if (pending === null || pending.total === null) {
    if (countsSayZero) {
      // 全平台明确 0 条待审批 ⇒ 员工侧必为 0；但另一路源没读到，仍如实标 degraded。
      return { total: 0, byKind: { approval: 0, stalled: 0 }, degraded: true, items: [] }; // mutation-residue-ok: 由输入长度或数据可用性推导的契约字段，非钉死常量
    }
    return unknownSnapshot();
  }
  if (pending.truncated) {
    // 被截断 ⇒ 员工侧真实计数不可知（counts 的全平台 0 与它矛盾，不得拿来说 0）。
    return unknownSnapshot();
  }

  const items = new Map<string, EmployeeAttentionItem>();
  let approvals = 0;
  let stalled = 0;
  for (const row of pending.items) {
    if (!directory.ids.has(row.sessionId)) continue;
    approvals += 1;
    const key = `approval:${row.approvalKey}`;
    items.set(key, {
      kind: 'approval',
      key,
      approvalKey: row.approvalKey,
      sessionId: row.sessionId,
      employeeName: directory.nameOf(row.sessionId),
    });
  }
  for (const row of pending.stalled) {
    if (!directory.ids.has(row.sessionId)) continue;
    stalled += 1;
    const key = `stalled:${row.approvalKey}`;
    if (items.has(key)) continue;
    items.set(key, {
      kind: 'stalled',
      key,
      approvalKey: row.approvalKey,
      sessionId: row.sessionId,
      employeeName: directory.nameOf(row.sessionId),
    });
  }

  return {
    total: approvals + stalled,
    byKind: { approval: approvals, stalled },
    degraded: counts === null || counts.degraded || pending.degraded,
    items: [...items.values()],
  };
}

/** 公开视图：剥掉 items，只留计数。 */
export function toEmployeeAttentionView(snapshot: EmployeeAttentionSnapshot): EmployeeAttentionView {
  return { total: snapshot.total, byKind: snapshot.byKind, degraded: snapshot.degraded };
}

/**
 * 本地员工会话目录：渲染层把已加载的员工会话（员工名 + sessionId 列表）remember
 * 进来。**未 remember 过 ⇒ view() === null（未知）**，不是「空集 = 0」。
 */
export class EmployeeSessionDirectory {
  private sessions = new Map<string, string | null>();
  private hydrated = false;

  /** 渲染层已加载的某员工的会话 → 合并进缓存。返回本次记住的会话数。 */
  remember(input: unknown): number {
    const rec = asRecord(input);
    if (!rec) return 0;
    const name = typeof rec.employeeName === 'string' ? rec.employeeName.trim().slice(0, 120) : '';
    const ids = Array.isArray(rec.sessionIds) ? rec.sessionIds : [];
    let remembered = 0;
    for (const raw of ids) {
      const id = typeof raw === 'string' ? raw.trim() : '';
      if (!id || id.length > 120) continue;
      this.sessions.set(id, name || null);
      remembered += 1;
    }
    // 一次有效的 remember（哪怕该员工 0 条会话）即视为「目录已水合」——
    // 此时「0」才是事实，而不是「没加载」。
    this.hydrated = true;
    this.prune();
    return remembered;
  }

  clear(): void {
    this.sessions = new Map();
    this.hydrated = false;
  }

  size(): number {
    return this.sessions.size;
  }

  isHydrated(): boolean {
    return this.hydrated;
  }

  view(): EmployeeAttentionDirectoryView | null {
    if (!this.hydrated) return null;
    const sessions = this.sessions;
    return {
      ids: new Set(sessions.keys()),
      nameOf: (sessionId: string) => sessions.get(sessionId) ?? null,
    };
  }

  private prune(): void {
    if (this.sessions.size <= EMPLOYEE_ATTENTION_DIRECTORY_MAX) return;
    const keep = Math.floor(EMPLOYEE_ATTENTION_DIRECTORY_MAX * 0.8);
    const drop = this.sessions.size - keep;
    let i = 0;
    for (const key of this.sessions.keys()) {
      if (i >= drop) break;
      this.sessions.delete(key);
      i += 1;
    }
  }
}

/**
 * 通知开关 / 静默时段的纯判定（复用 notifier-rules.inQuietHours，不另造一套）。
 * 返回 false 时轮询**不消费**去重 key：静默结束后仍会补一条（不会静默吞掉待办）。
 */
export function employeeAttentionNotificationsAllowed(input: {
  enabled: boolean;
  quietHoursEnabled: boolean;
  quietStart: string;
  quietEnd: string;
  now: Date;
}): boolean {
  if (!input.enabled) return false;
  if (!input.quietHoursEnabled) return true;
  return !inQuietHours(input.now, input.quietStart, input.quietEnd);
}

export interface EmployeeAttentionNotificationDecision {
  toNotify: EmployeeAttentionNotice[];
  nextNotifiedKeys: Set<string>;
  baselineDone: boolean;
}

/**
 * 纯函数：本轮快照 → 该发哪些通知 + 新的去重集合。
 *
 * - snapshot.total === null（未知）⇒ 不增发也不清水位（读不到 ≠ 已处理）；
 * - 首轮成功快照 ⇒ 只建基线（记录当前 keys、不弹通知：重启前就挂着的旧待办
 *   不该在启动时炸一屏）；baselineDone 只在拿到确定快照后才置 true；
 * - allowed=false（关开关 / 静默时段）⇒ 不消费新 key（下次允许时会补发）；
 * - 其余 ⇒ 当前 keys − 已通知 keys = 新待办，逐个发；已处理的 key 被清掉。
 */
export function decideEmployeeAttentionNotifications(input: {
  snapshot: EmployeeAttentionSnapshot;
  lastNotifiedKeys: ReadonlySet<string>;
  baselineDone: boolean;
  allowed: boolean;
}): EmployeeAttentionNotificationDecision {
  const { snapshot, lastNotifiedKeys, baselineDone, allowed } = input;
  if (snapshot.total === null) {
    return { toNotify: [], nextNotifiedKeys: new Set(lastNotifiedKeys), baselineDone };
  }
  const current = new Set(snapshot.items.map((item) => item.key));
  const kept = new Set<string>();
  for (const key of lastNotifiedKeys) if (current.has(key)) kept.add(key);
  if (!baselineDone) {
    return { toNotify: [], nextNotifiedKeys: new Set(current), baselineDone: true };
  }
  if (!allowed) {
    return { toNotify: [], nextNotifiedKeys: kept, baselineDone: true };
  }
  const toNotify: EmployeeAttentionNotice[] = [];
  for (const item of snapshot.items) {
    if (kept.has(item.key)) continue;
    kept.add(item.key);
    toNotify.push({
      kind: item.kind,
      key: item.key,
      approvalKey: item.approvalKey,
      sessionId: item.sessionId,
      employeeName: item.employeeName,
    });
  }
  return { toNotify, nextNotifiedKeys: kept, baselineDone: true };
}

/** 员工名清洗：敏感闸命中（路径 / URL / 凭据 / 控制字符）⇒ null → 通用文案。 */
export function employeeAttentionName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (hasSensitiveTitleContent(trimmed)) return null;
  return sanitizeNotifyText(trimmed, EMPLOYEE_ATTENTION_NAME_MAX);
}

/**
 * 通知文案：只带「员工名 + 通用动作」，绝不含会话标题 / 工具名 / 审批预览 /
 * prompt 正文。员工名缺失或被敏感闸拦下时回退无主语通用文案。
 */
export function employeeAttentionCopy(
  locale: 'zh' | 'en',
  kind: EmployeeAttentionKind,
  employeeName?: unknown,
): { title: string; body: string } {
  const name = employeeAttentionName(employeeName);
  if (locale === 'en') {
    if (kind === 'stalled') {
      return {
        title: 'Employee approval pending effect',
        body: name
          ? `${name} has an approved action waiting to take effect. Open Employees.`
          : 'An approved employee action is waiting to take effect. Open Employees.',
      };
    }
    return {
      title: 'Employee approval waiting',
      body: name
        ? `${name} has an item awaiting your approval. Open Employees.`
        : 'An employee session is awaiting your approval. Open Employees.',
    };
  }
  if (kind === 'stalled') {
    return {
      title: '数字员工审批待生效',
      body: name
        ? `${name} 有审批已通过但尚未生效，点击打开数字员工查看`
        : '有员工审批已通过但尚未生效，点击打开数字员工查看',
    };
  }
  return {
    title: '数字员工待审批',
    body: name
      ? `${name} 有新的待审批，点击打开数字员工处理`
      : '有数字员工会话等待你的审批，点击打开数字员工处理',
  };
}

/** 合并键：同一员工会话 + 同一 kind 的通知在 5s 窗口内合并成一条（复用 notifyCoalesceKey）。 */
export function employeeAttentionCoalesceKey(
  notice: Pick<EmployeeAttentionNotice, 'kind' | 'sessionId'>,
): string {
  return `employee:${notifyCoalesceKey({ taskId: notice.sessionId, status: notice.kind })}`;
}

export interface EmployeeAttentionServiceDeps {
  /** 同 operations.acfRequest 的请求通道（带 Bearer + 401 刷新）。 */
  request: (path: string) => Promise<AcfResult<unknown>>;
  directory: () => EmployeeAttentionDirectoryView | null;
  notify: (notice: EmployeeAttentionNotice) => void;
  /** 由 notifier 注入：开关 + 静默时段是否允许现在消费新 key。缺省视为允许。 */
  isNotificationAllowed?: () => boolean;
  intervalMs?: number;
  log?: { debug?: (msg: string) => void; warn?: (msg: string) => void };
}

const EMPTY_VIEW: EmployeeAttentionView = {
  total: null, // mutation-residue-ok: 由输入长度或数据可用性推导的契约字段，非钉死常量
  byKind: { approval: null, stalled: null },
  degraded: true, // mutation-residue-ok: 由输入长度或数据可用性推导的契约字段，非钉死常量
};

function sameView(a: EmployeeAttentionView, b: EmployeeAttentionView): boolean {
  return (
    a.total === b.total &&
    a.degraded === b.degraded &&
    a.byKind.approval === b.byKind.approval &&
    a.byKind.stalled === b.byKind.stalled
  );
}

/**
 * 轮询服务：拉两份响应 → 纯函数求交 → 通知（去重）→ 推送视图。
 * 定时器 / 时钟 / 请求 / 通知全是注入的副作用；selftest 直接 await poll()。
 */
export class EmployeeAttentionService {
  private view: EmployeeAttentionView = EMPTY_VIEW;
  private notifiedKeys = new Set<string>();
  private baselineDone = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inflight: Promise<EmployeeAttentionView> | null = null;
  private readonly listeners = new Set<(view: EmployeeAttentionView) => void>();

  constructor(private readonly deps: EmployeeAttentionServiceDeps) {}

  getView(): EmployeeAttentionView {
    return this.view;
  }

  subscribe(listener: (view: EmployeeAttentionView) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 启动轮询（幂等）。立即拉一次，之后每 intervalMs 一次。 */
  start(): void {
    if (this.timer !== null) return;
    const interval = this.deps.intervalMs ?? EMPLOYEE_ATTENTION_POLL_INTERVAL_MS;
    this.timer = setInterval(() => {
      void this.poll().catch(() => {
        this.deps.log?.warn?.('employee attention poll failed');
      });
    }, interval);
    this.timer.unref?.();
    void this.poll().catch(() => {
      this.deps.log?.warn?.('employee attention poll failed');
    });
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** 单飞：同一时刻只跑一轮。返回最新公开视图。 */
  poll(): Promise<EmployeeAttentionView> {
    if (this.inflight) return this.inflight;
    const run = this.doPoll().finally(() => {
      this.inflight = null;
    });
    this.inflight = run;
    return run;
  }

  private async doPoll(): Promise<EmployeeAttentionView> {
    const [countsRaw, pendingRaw] = await Promise.all([
      this.safeRequest('/api/agent/inbox/counts'),
      this.safeRequest(`/api/agent/approvals/pending?limit=${EMPLOYEE_ATTENTION_PENDING_LIMIT}`),
    ]);
    const counts = countsRaw === null ? null : parseEmployeeAttentionCounts(countsRaw);
    const pending = pendingRaw === null ? null : parseEmployeeAttentionPending(pendingRaw);
    const snapshot = buildEmployeeAttentionSnapshot({
      counts,
      pending,
      directory: this.deps.directory(),
    });
    this.applySnapshot(snapshot);
    return this.view;
  }

  private async safeRequest(path: string): Promise<unknown | null> {
    try {
      const result = await this.deps.request(path);
      return result.ok ? result.data : null;
    } catch (err: unknown) {
      this.deps.log?.debug?.(
        `employee attention request failed: ${err instanceof Error ? err.name : 'error'}`,
      );
      return null;
    }
  }

  private applySnapshot(snapshot: EmployeeAttentionSnapshot): void {
    let allowed = true;
    try {
      allowed = this.deps.isNotificationAllowed ? this.deps.isNotificationAllowed() : true;
    } catch {
      allowed = true;
    }
    const decision = decideEmployeeAttentionNotifications({
      snapshot,
      lastNotifiedKeys: this.notifiedKeys,
      baselineDone: this.baselineDone,
      allowed,
    });
    this.notifiedKeys = decision.nextNotifiedKeys;
    this.baselineDone = decision.baselineDone;
    for (const notice of decision.toNotify) {
      try {
        this.deps.notify(notice);
      } catch {
        this.deps.log?.warn?.('employee attention notify failed');
      }
    }
    const next = toEmployeeAttentionView(snapshot);
    if (sameView(this.view, next)) return;
    this.view = next;
    for (const listener of [...this.listeners]) {
      try {
        listener(next);
      } catch {
        /* 单个订阅者异常不得影响其它订阅者 */
      }
    }
  }
}

export interface EmployeeAttentionIpcDeps {
  service: Pick<EmployeeAttentionService, 'getView' | 'poll'>;
  directory: EmployeeSessionDirectory;
}

/**
 * 字面量 channel + 调用方传入的 GuardedIpcMain（sender guard 与 acfConsole:*
 * 同源，独立 partition 的 workbench 窗口发来的请求会被闸拒）。
 *
 * channel：
 *  - `acfConsole:employeeAttentionGet`      → {ok:true,data: EmployeeAttentionView}
 *  - `acfConsole:employeeAttentionRemember` → 渲染层把已加载的员工会话 id 注入本地缓存
 *  - `acfConsole:employeeAttentionRefresh`  → 立即拉一轮（返回最新 view）
 * 推送（main → renderer，由 wiring 的广播发出）：
 *  - `acfConsole:employeeAttentionChanged`  → EmployeeAttentionView
 */
export function registerEmployeeAttentionIpcHandlers(
  acfIpc: GuardedIpcMain,
  deps: EmployeeAttentionIpcDeps,
): void {
  acfIpc.handle('acfConsole:employeeAttentionGet', async () => ({
    ok: true,
    data: deps.service.getView(),
  }));

  acfIpc.handle('acfConsole:employeeAttentionRemember', async (_event, input: unknown) => {
    const remembered = deps.directory.remember(input);
    // 缓存变化后立刻重算一轮（不等待下一个 30s tick）。
    void deps.service.poll().catch(() => {});
    return { ok: true, data: { remembered } };
  });

  acfIpc.handle('acfConsole:employeeAttentionRefresh', async () => ({
    ok: true,
    data: await deps.service.poll(),
  }));
}
