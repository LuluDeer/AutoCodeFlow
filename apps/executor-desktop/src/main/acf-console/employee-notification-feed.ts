/**
 * C6（Wave 26）员工抽屉「通知中心」—— main 侧**只读**多源聚合 IPC。
 *
 * 字面量 channel：`acfConsole:employeeNotificationFeed`
 *   入参 { employeeId?: uuid }
 *   → 并行拉三路读面（互不依赖、各自容错）：
 *     ① GET /api/agent/approvals/pending?limit=20 —— 待审批单
 *        （agent-inbox.dto.ts：approvalKey / sessionId / sessionTitle / toolName /
 *          reason / preview / createdAt / degraded / truncated）
 *        **同一响应里的 `stalled`（审批已通过待生效）也在这里解析**：它是用户必须
 *        处理的卡点，不是「审批通过就结束了」（`stalledTotal` 缺失/null ⇒ 未知，不冒充 0）。
 *     ② GET /api/agent/inbox/counts —— 待办计数摘要条
 *        （只用 pendingApprovals / degraded；非 ADMIN 的其它全局计数按后端口径为
 *          null=不适用，本切片不暴露）
 *     ③ GET /api/employee-proactive/:employeeId/reports?page=1&pageSize=10 —— 员工
 *        主动汇报（复用既有 employee-desk.getEmployeeProactiveReports 数据面；
 *        **未给 employeeId 时该源为 skipped**，不伪造空列表）
 *     ④ 归属收口（仅给 employeeId 时）：GET /api/employee-desk/:employeeId/sessions
 *        分页取该员工会话 id 集合（最多 5 页 / 500 条），审批与卡点行按
 *        `sessionId ∈ 集合` 过滤；**取不到集合 ⇒ 审批源 degraded 且不展示任何
 *        审批/卡点行**（宁可说「读不到」也不把别的员工的待办摆在 A 员工面前）。
 *   → { ok:true, data:{ items, sources, counts, stalledTotal, scope, fetchedAt } }
 *     | { ok:false, error }
 *
 * 降级语义（与 agent-inbox.dto.ts 的 null 纪律同源，绝不被当成 0）：
 *  - **请求失败 / 抛异常 / 形状不可信** ⇒ 该源 `degraded:true`，items 为空、
 *    counts 为 null（不是 0）；
 *  - **HTTP 200 但 DTO 自带 degraded** ⇒ 源仍标 `degraded:true`，但**保留 items**
 *    （那是「部分子查询读失败」，行本身仍是真数据；抹掉行等于丢事实）；
 *  - 计数读不到 ⇒ `counts:null` + `sources.counts:'degraded'`；
 *  - 三源独立容错：任一路失败**不牵连**其它两路。
 *  - `counts`（/inbox/counts）**恒为全平台口径**：员工视图里不冒充该员工专属计数，
 *    渲染层以「全平台待审批 N 条」标注（`data.scope === 'employee'`）。
 *
 * 只读：不写任何业务状态、不新增后端表、不做服务端已读（已读水位纯客户端）。
 * 隐私：本模块把审批/汇报里后端已脱敏且本来就给前端看的字段（sessionTitle /
 * toolName / reason / preview）原样透出；不再新增序列化面，也不读 prompt 正文。
 */
import type { GuardedIpcMain } from '../ipc-sender-guard';
import { acfRequest } from './operations';
import { getEmployeeProactiveReports } from './employee-desk';
import type { AcfResult } from './types';

/** channel 名保持字面量（禁通用 call 转发）；preload 同名方法一一对应。 */
export const EMPLOYEE_NOTIFICATION_FEED_CHANNEL =
  'acfConsole:employeeNotificationFeed' as const;

/** 待审批单拉取上限（与 employee-attention 的 20 同口径，后端上限 100）。 */
export const EMPLOYEE_NOTIFICATION_APPROVALS_LIMIT = 20;
/** 员工主动汇报一次拉取的条数（与 EmployeeProactiveSection 的 10 同口径）。 */
export const EMPLOYEE_NOTIFICATION_PROACTIVE_PAGE_SIZE = 10;
/** 标题 / 副标题 / 字面量上限（跨 IPC 的文本收紧，避免巨大字符串压渲染）。 */
export const EMPLOYEE_NOTIFICATION_TEXT_MAX = 240;
/** 归属收口时每次取员工会话的条数（后端 pageSize 上限 100）。 */
export const EMPLOYEE_NOTIFICATION_SCOPE_PAGE_SIZE = 100;
/** 归属收口最多取 5 页 / 500 条；仍取不全 ⇒ 归属不可知（按降级处理，不猜）。 */
export const EMPLOYEE_NOTIFICATION_SCOPE_MAX = 500;

/** 来源状态：ok / degraded（请求失败或 DTO 自带 degraded）。 */
export type EmployeeNotificationSourceState = 'ok' | 'degraded';
/** 汇报源多一个 skipped：未给 employeeId 时该源根本没有参与聚合。 */
export type EmployeeNotificationProactiveState = 'ok' | 'degraded' | 'skipped';

export interface EmployeeNotificationFeedSources {
  approvals: EmployeeNotificationSourceState;
  proactive: EmployeeNotificationProactiveState;
  counts: EmployeeNotificationSourceState;
}

/** `GET /api/agent/inbox/counts` 的防御性投影（只用 pendingApprovals / degraded）。 */
export interface EmployeeNotificationFeedCounts {
  /** 待审批单总数；null = 读不到（**不是 0**）。 */
  pendingApprovals: number | null;
  /** 该来源是否有子查询读失败（DTO 的 degraded）。 */
  degraded: boolean;
}

/**
 * 聚合口径：
 *  - `global`   —— 入参未给员工，审批/卡点行未收口（历史无员工视图调用）；
 *  - `employee` —— 入参给了员工，审批/卡点行已按该员工会话归属过滤（或收口失败
 *    而全部隐藏）。`counts` / `stalledTotal` **仍是全平台计数**，渲染层必须标注。
 */
export type EmployeeNotificationFeedScope = 'global' | 'employee';

/**
 * 员工会话归属集合的获取结果：
 *  - `skipped`  —— 未给 employeeId，本次不做收口；
 *  - `ok`       —— 已拿到该员工会话集合（含空集合）；
 *  - `degraded` —— 读取失败 / 形状不可信 / 超过 500 条上限 ⇒ 归属不可知，
 *                  审批与卡点行一律隐藏（UI 会明确说明）。
 */
export type EmployeeNotificationScopeState = 'ok' | 'degraded' | 'skipped';

/**
 * 一条跨 IPC 的通知行（**未合并排序**，顺序由渲染层纯函数统一处理）。
 *  - `source` 由渲染层映射成 `kind`（approval / stalled / proactive）；
 *  - `title` / `label` / `detail` 都是后端已给的展示字段，null = 后端确实没有；
 *  - `createdAt` 恒为 ISO 字符串或 null（null = 该行没有可用时间，渲染层排最后）。
 */
export interface EmployeeNotificationFeedItem {
  source: 'approval' | 'proactive' | 'stalled';
  /** 稳定去重键：`approval:<approvalKey>` / `stalled:<approvalKey>` / `proactive:<reportId>`。 */
  key: string;
  sessionId: string | null;
  /** 只有汇报行能确定员工 id；审批单 DTO 没有该字段 ⇒ null（不猜）。 */
  employeeId: string | null;
  title: string | null;
  /** 审批 / 卡点：工具名；汇报：状态码（sent / suppressed_*）。 */
  label: string | null;
  /** 审批：reason 优先、否则 preview；卡点：consumeFailure 的中文人话；汇报：null。 */
  detail: string | null;
  createdAt: string | null;
}

export interface EmployeeNotificationFeedData {
  items: EmployeeNotificationFeedItem[];
  sources: EmployeeNotificationFeedSources;
  counts: EmployeeNotificationFeedCounts | null;
  /**
   * `GET /api/agent/approvals/pending` 的 `stalledTotal`（**全平台**卡点单总数）。
   * null = 读不到 / DTO 没给 ⇒ 未知（渲染层不得显示 0）。
   */
  stalledTotal: number | null;
  /** 是否已按员工会话归属收口（见 `EmployeeNotificationFeedScope`）。 */
  scope: EmployeeNotificationFeedScope;
  /** 会话集合获取结果（degraded = 归属不可知，审批/卡点行已隐藏）。 */
  employeeScope: EmployeeNotificationScopeState;
  /** 本次聚合时刻（ISO）。 */
  fetchedAt: string;
}

export interface EmployeeNotificationFeedDeps {
  /** 同 operations.acfRequest 的请求通道（带 Bearer + 401 刷新）。 */
  request?: (path: string) => Promise<AcfResult<unknown>>;
  /** 员工主动汇报读面（默认复用 employee-desk.getEmployeeProactiveReports）。 */
  loadProactiveReports?: (employeeId: string) => Promise<AcfResult<unknown>>;
  /** 员工会话分页读面（归属收口用；默认走 request 的 employee-desk sessions）。 */
  loadEmployeeSessions?: (
    employeeId: string,
    page: number,
    pageSize: number,
  ) => Promise<AcfResult<unknown>>;
  /** 时钟（selftest 注入固定值）。 */
  now?: () => Date;
}

/** 通用 UUID 形状（8-4-4-4-12，大小写均可；与后端 ParseUuidShapePipe 同界）。 */
const UUID_SHAPE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** 文本字段：trim 后截断到上限；空串 ⇒ null（不把空串当标题）。 */
function textOrNull(value: unknown, max = EMPLOYEE_NOTIFICATION_TEXT_MAX): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

/** 时间归一：任意可解析输入 → ISO 字符串；缺失 / 坏值 ⇒ null（不伪造时间）。 */
export function notificationIsoOrNull(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function countOrNull(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.floor(value);
}

/** 同名键去重：先到先得（同一 approvalKey 重复出现不会双显）。 */
export function dedupeNotificationFeedItems(
  items: readonly EmployeeNotificationFeedItem[],
): EmployeeNotificationFeedItem[] {
  const seen = new Set<string>();
  const out: EmployeeNotificationFeedItem[] = [];
  for (const item of items) {
    if (seen.has(item.key)) continue;
    seen.add(item.key);
    out.push(item);
  }
  return out;
}

/**
 * 解析 `GET /api/agent/approvals/pending`：items 不是数组 ⇒ null（整包不可信）。
 * 保留行内的全部展示字段；`approvalKey` 优先，兼容 `key` 别名。
 * `stalled`（审批已通过待生效）由同响应的 `stalledFeedItemsOf` 解析（同一切片）。
 */
export function approvalFeedItemsOf(
  raw: unknown,
): { items: EmployeeNotificationFeedItem[]; degraded: boolean } | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  if (!Array.isArray(rec.items)) return null;
  const items: EmployeeNotificationFeedItem[] = [];
  for (const entry of rec.items) {
    const row = asRecord(entry);
    if (!row) continue;
    const approvalKey =
      textOrNull(row.approvalKey, 200) ?? textOrNull(row.key, 200) ?? null;
    if (!approvalKey) continue;
    const sessionId = textOrNull(row.sessionId, 120);
    const reason = textOrNull(row.reason);
    items.push({
      source: 'approval',
      key: `approval:${approvalKey}`,
      sessionId,
      // approvals/pending 的 DTO 没有 employeeId；不做归属猜测。
      employeeId: null,
      title: textOrNull(row.sessionTitle),
      label: textOrNull(row.toolName, 80),
      detail: reason ?? textOrNull(row.preview),
      createdAt: notificationIsoOrNull(row.createdAt),
    });
  }
  return { items: dedupeNotificationFeedItems(items), degraded: rec.degraded === true };
}

/**
 * `consumeFailure` 三态闭集 → 中文人话。未知码保守显示原文（不假装已知）；
 * 缺失 ⇒ 通用文案（不编造具体原因）。
 */
export function stalledConsumeFailureLabel(value: unknown): string {
  const code = typeof value === 'string' ? value.trim() : '';
  if (code === 'policy_changed') return '审批策略已变更，需重新审批';
  if (code === 'not_granted') return '审批已失效（不再处于可生效状态）';
  if (code === 'missing') return '审批记录已不存在（可能已过期或被清理）';
  if (code) return code;
  return '审批已通过但尚未生效';
}

export interface EmployeeStalledFeedItems {
  items: EmployeeNotificationFeedItem[];
  /** `stalledTotal`：null = 未知（不是 0）。 */
  total: number | null;
}

/**
 * 解析 `GET /api/agent/approvals/pending` 同一响应里的 `stalled`（审批已通过待生效）。
 * 纪律：`stalled` 缺失 / 非数组 / 行畸形 ⇒ **空数组，不是错误**（pending 语义不变）；
 * `stalledTotal` 缺失 / null / 坏值 ⇒ null（未知，绝不冒充 0）；注意 `stalled` 数组
 * 本身也被 pending 的 `limit` 截断，所以「数组长度」不是总数，只有 `stalledTotal` 是。
 */
export function stalledFeedItemsOf(raw: unknown): EmployeeStalledFeedItems {
  const rec = asRecord(raw);
  if (!rec) return { items: [], total: null }; // mutation-residue-ok: stalledTotal 缺失/null 必须返回 null（未知）而不是 0，这里正是该语义的显式返回
  const total = countOrNull(rec.stalledTotal);
  if (!Array.isArray(rec.stalled)) return { items: [], total };
  const items: EmployeeNotificationFeedItem[] = [];
  for (const entry of rec.stalled) {
    const row = asRecord(entry);
    if (!row) continue;
    const approvalKey =
      textOrNull(row.approvalKey, 200) ?? textOrNull(row.key, 200) ?? null;
    if (!approvalKey) continue;
    items.push({
      source: 'stalled',
      key: `stalled:${approvalKey}`,
      sessionId: textOrNull(row.sessionId, 120),
      // 卡点行 DTO 同样没有 employeeId；归属由 sessionId 求交，不猜。
      employeeId: null,
      title: textOrNull(row.sessionTitle),
      label: textOrNull(row.toolName, 80),
      detail: stalledConsumeFailureLabel(row.consumeFailure),
      // 卡点单没有「申请时刻」的展示价值：用批准时刻（decidedAt）排序。
      createdAt: notificationIsoOrNull(row.decidedAt),
    });
  }
  return { items: dedupeNotificationFeedItems(items), total };
}

/**
 * 解析 `GET /api/employee-desk/:employeeId/sessions`（信封 `{data,total,page,pageSize}`）。
 * `data` 不是数组 ⇒ null（归属不可知）。行内 `sessionId` 优先、兼容 `id` 别名。
 */
export function employeeSessionIdsOf(
  raw: unknown,
): { ids: string[]; total: number | null } | null {
  const rec = asRecord(raw);
  if (!rec || !Array.isArray(rec.data)) return null;
  const ids = new Set<string>();
  for (const entry of rec.data) {
    const row = asRecord(entry);
    if (!row) continue;
    const id = textOrNull(row.sessionId, 120) ?? textOrNull(row.id, 120);
    if (id) ids.add(id);
  }
  return { ids: [...ids], total: countOrNull(rec.total) };
}

/**
 * 解析 `GET /api/employee-proactive/:employeeId/reports`：裸信封 `{data,total}`。
 * `data` 不是数组 ⇒ null。rows 里缺 id 的坏行丢弃（不占位）。
 */
export function proactiveFeedItemsOf(
  raw: unknown,
  employeeId: string,
): { items: EmployeeNotificationFeedItem[]; degraded: boolean } | null {
  const rec = asRecord(raw);
  if (!rec || !Array.isArray(rec.data)) return null;
  const items: EmployeeNotificationFeedItem[] = [];
  for (const entry of rec.data) {
    const row = asRecord(entry);
    if (!row) continue;
    const id = textOrNull(row.id, 120);
    if (!id) continue;
    const status = textOrNull(row.status, 40);
    items.push({
      source: 'proactive',
      key: `proactive:${id}`,
      // subjectId 不是会话 id（可能是业务实体）；这里不透传，避免误导跳转。
      sessionId: null,
      employeeId,
      title: textOrNull(row.title),
      label: status,
      detail: null,
      createdAt: notificationIsoOrNull(row.createdAt),
    });
  }
  return { items: dedupeNotificationFeedItems(items), degraded: rec.degraded === true };
}

/** 解析 counts：非对象 ⇒ null（按「读不到」处理）。 */
export function countsOf(raw: unknown): EmployeeNotificationFeedCounts | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  return {
    pendingApprovals: countOrNull(rec.pendingApprovals),
    degraded: rec.degraded === true,
  };
}

export interface BuildEmployeeNotificationFeedInput {
  /** null = 该路请求失败 / 抛异常（**不是空数据**）。 */
  approvalsRaw: unknown | null;
  countsRaw: unknown | null;
  /** null = 该路请求失败；仅在 employeeId 非空时才参与聚合。 */
  proactiveRaw: unknown | null;
  employeeId: string | null;
  /**
   * 该员工会话 id 集合（**仅 employeeId 非空时参与**）：
   *  - 数组（可为空）⇒ 审批/卡点行按 `sessionId ∈ 集合` 过滤；
   *  - null / undefined ⇒ 归属不可知 ⇒ approvals 源 degraded、审批与卡点行一条不露
   *    （fail-closed：宁可说「读不到」，也不把别的员工待办摆到当前员工面前）。
   */
  employeeSessionIds?: readonly string[] | null;
  fetchedAt: string;
}

/**
 * 纯函数：三路原始响应 → 跨 IPC 聚合载荷。三源完全独立：
 * 一路失败只把它自己标 degraded，不影响其它路的状态与内容。
 *
 * 归属收口（C2）：`employeeId` 非空时只保留 `sessionId` 属于该员工会话集合的
 * approval / stalled 行；集合读取失败或超过上限 ⇒ 两类行全部隐藏 + approvals
 * degraded。proactive 行本来就带 employeeId，不受影响。
 */
export function buildEmployeeNotificationFeed(
  input: BuildEmployeeNotificationFeedInput,
): EmployeeNotificationFeedData {
  const scope: EmployeeNotificationFeedScope =
    input.employeeId === null ? 'global' : 'employee';
  const scoped = scope === 'employee';
  const scopeIds =
    scoped && Array.isArray(input.employeeSessionIds)
      ? new Set(
          input.employeeSessionIds.filter(
            (id): id is string => typeof id === 'string' && id !== '',
          ),
        )
      : null;
  const employeeScope: EmployeeNotificationScopeState = scope === 'global'
    ? 'skipped'
    : scopeIds === null
      ? 'degraded'
      : 'ok';
  const sources: EmployeeNotificationFeedSources = {
    approvals: 'degraded',
    proactive: input.employeeId === null ? 'skipped' : 'degraded',
    counts: 'degraded',
  };
  const items: EmployeeNotificationFeedItem[] = [];
  let stalledTotal: number | null = null;

  if (input.approvalsRaw !== null) {
    const approvals = approvalFeedItemsOf(input.approvalsRaw);
    const stalled = stalledFeedItemsOf(input.approvalsRaw);
    stalledTotal = stalled.total;
    if (approvals !== null) {
      let approvalItems = approvals.items;
      let stalledItems = stalled.items;
      if (scoped) {
        if (scopeIds === null) {
          // 归属不可知 ⇒ 一条都不能露（这可能包含其它员工的 reason/sessionTitle）。
          approvalItems = [];
          stalledItems = [];
          sources.approvals = 'degraded';
        } else {
          approvalItems = approvalItems.filter(
            (item) => item.sessionId !== null && scopeIds.has(item.sessionId),
          );
          stalledItems = stalledItems.filter(
            (item) => item.sessionId !== null && scopeIds.has(item.sessionId),
          );
          sources.approvals = approvals.degraded ? 'degraded' : 'ok';
        }
      } else {
        sources.approvals = approvals.degraded ? 'degraded' : 'ok';
      }

      // 同一 approvalKey 同时出现在 items 与 stalled（后端异常）⇒ 以待审批行为准，
      // 不让同一张单同时显示「待审批」和「已通过待生效」。
      const approvalKeys = new Set(
        approvalItems.map((item) => item.key.slice('approval:'.length)),
      );
      stalledItems = stalledItems.filter(
        (item) => !approvalKeys.has(item.key.slice('stalled:'.length)),
      );
      items.push(...approvalItems, ...stalledItems);
    }
  }

  let counts: EmployeeNotificationFeedCounts | null = null;
  if (input.countsRaw !== null) {
    counts = countsOf(input.countsRaw);
    if (counts !== null) sources.counts = counts.degraded ? 'degraded' : 'ok';
  }

  if (input.employeeId !== null && input.proactiveRaw !== null) {
    const proactive = proactiveFeedItemsOf(input.proactiveRaw, input.employeeId);
    if (proactive !== null) {
      items.push(...proactive.items);
      sources.proactive = proactive.degraded ? 'degraded' : 'ok';
    }
  }

  return {
    items: dedupeNotificationFeedItems(items),
    sources,
    counts,
    stalledTotal,
    scope,
    employeeScope,
    fetchedAt: input.fetchedAt,
  };
}

/** 入参归一：undefined/缺省 ⇒ 未给员工；非法形状 ⇒ error（不静默吞掉）。 */
export function parseEmployeeNotificationFeedInput(
  input: unknown,
): { employeeId: string | null } | { error: string } {
  if (input === undefined || input === null) return { employeeId: null };
  const rec = asRecord(input);
  if (!rec) return { error: 'invalid notification feed payload' };
  const raw = rec.employeeId;
  if (raw === undefined || raw === null) return { employeeId: null };
  if (typeof raw !== 'string') return { error: 'invalid employee id' };
  const id = raw.trim();
  if (!id) return { employeeId: null };
  if (!UUID_SHAPE.test(id)) return { error: 'invalid employee id' };
  return { employeeId: id };
}

async function safeRequest(
  request: (path: string) => Promise<AcfResult<unknown>>,
  path: string,
): Promise<unknown | null> {
  try {
    const result = await request(path);
    return result.ok ? result.data : null;
  } catch {
    return null;
  }
}

/**
 * 分页取该员工的会话 id 集合（最多 `EMPLOYEE_NOTIFICATION_SCOPE_MAX` 条 / 5 页）。
 * 任一分页请求失败、形状不可信、或超过上限仍取不全 ⇒ null（归属不可知）。
 * 空集合是**合法事实**（该员工确实没有会话），返回 `[]` 而不是 null。
 */
async function loadEmployeeSessionScope(
  load: (employeeId: string, page: number, pageSize: number) => Promise<AcfResult<unknown>>,
  employeeId: string,
): Promise<string[] | null> {
  const pageSize = EMPLOYEE_NOTIFICATION_SCOPE_PAGE_SIZE;
  const maxPages = Math.ceil(EMPLOYEE_NOTIFICATION_SCOPE_MAX / pageSize);
  const ids = new Set<string>();
  let loadedRows = 0;
  let total: number | null = null;
  let complete = false;
  for (let page = 1; page <= maxPages; page += 1) {
    let result: AcfResult<unknown>;
    try {
      result = await load(employeeId, page, pageSize);
    } catch {
      return null;
    }
    if (!result.ok) return null;
    const parsed = employeeSessionIdsOf(result.data);
    if (parsed === null) return null;
    for (const id of parsed.ids) ids.add(id);
    loadedRows += parsed.ids.length;
    if (parsed.total !== null) total = parsed.total;
    if (parsed.ids.length < pageSize) {
      // 不满一页 ⇒ 已是最后一页；total 缺失时也按「取完了」处理（后端没再给行）。
      complete = total === null || loadedRows >= total;
      break;
    }
    if (total !== null && loadedRows >= total) {
      complete = true;
      break;
    }
  }
  // 达到上限仍取不全 ⇒ 归属不可知：不拿「前 500 条」冒充全量过滤（会漏掉自己的单）。
  return complete ? [...ids] : null;
}

/** 拉三路读面并聚合；任一路失败只标自己 degraded。真网络在这里发生。 */
export async function fetchEmployeeNotificationFeed(
  input: { employeeId?: string | null } = {},
  deps: EmployeeNotificationFeedDeps = {},
): Promise<EmployeeNotificationFeedData> {
  const request = deps.request ?? ((path: string) => acfRequest<unknown>(path));
  const employeeId = input.employeeId ?? null;
  const loadProactive =
    deps.loadProactiveReports ??
    ((id: string) =>
      getEmployeeProactiveReports(id, {
        page: 1,
        pageSize: EMPLOYEE_NOTIFICATION_PROACTIVE_PAGE_SIZE,
      }));
  const loadSessions =
    deps.loadEmployeeSessions ??
    ((id: string, page: number, pageSize: number) =>
      request(
        `/api/employee-desk/${encodeURIComponent(id)}/sessions?page=${page}&pageSize=${pageSize}`,
      ));

  const [approvalsRaw, countsRaw, proactiveRaw, employeeSessionIds] = await Promise.all([
    safeRequest(request, `/api/agent/approvals/pending?limit=${EMPLOYEE_NOTIFICATION_APPROVALS_LIMIT}`),
    safeRequest(request, '/api/agent/inbox/counts'),
    employeeId === null
      ? Promise.resolve(null)
      : loadProactive(employeeId)
          .then((result) => (result.ok ? result.data : null))
          .catch(() => null),
    employeeId === null ? Promise.resolve(null) : loadEmployeeSessionScope(loadSessions, employeeId),
  ]);

  const fetchedAt = (deps.now ?? (() => new Date()))().toISOString();
  return buildEmployeeNotificationFeed({
    approvalsRaw,
    countsRaw,
    proactiveRaw,
    employeeId,
    employeeSessionIds,
    fetchedAt,
  });
}

/**
 * 注册字面量 channel（sender guard 与 acfConsole:* 同源）。
 * 入参非法 ⇒ {ok:false,error}；聚合本身**永远** {ok:true,data}（部分来源不可用由
 * sources/counts 表达，不把「一路降级」升级成「整页失败」）。
 */
export function registerEmployeeNotificationFeedIpcHandlers(
  acfIpc: GuardedIpcMain,
  deps: EmployeeNotificationFeedDeps = {},
): void {
  acfIpc.handle(EMPLOYEE_NOTIFICATION_FEED_CHANNEL, async (_event, input: unknown) => {
    const parsed = parseEmployeeNotificationFeedInput(input);
    if ('error' in parsed) return { ok: false, error: parsed.error };
    const data = await fetchEmployeeNotificationFeed({ employeeId: parsed.employeeId }, deps);
    return { ok: true, data };
  });
}
