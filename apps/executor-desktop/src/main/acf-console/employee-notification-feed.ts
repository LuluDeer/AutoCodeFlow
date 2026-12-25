/**
 * C6（Wave 26）员工抽屉「通知中心」—— main 侧**只读**多源聚合 IPC。
 *
 * 字面量 channel：`acfConsole:employeeNotificationFeed`
 *   入参 { employeeId?: uuid }
 *   → 并行拉三路读面（互不依赖、各自容错）：
 *     ① GET /api/agent/approvals/pending?limit=20 —— 待审批单
 *        （agent-inbox.dto.ts：approvalKey / sessionId / sessionTitle / toolName /
 *          reason / preview / createdAt / degraded / truncated）
 *     ② GET /api/agent/inbox/counts —— 待办计数摘要条
 *        （只用 pendingApprovals / degraded；非 ADMIN 的其它全局计数按后端口径为
 *          null=不适用，本切片不暴露）
 *     ③ GET /api/employee-proactive/:employeeId/reports?page=1&pageSize=10 —— 员工
 *        主动汇报（复用既有 employee-desk.getEmployeeProactiveReports 数据面；
 *        **未给 employeeId 时该源为 skipped**，不伪造空列表）
 *   → { ok:true, data:{ items, sources, counts, fetchedAt } } | { ok:false, error }
 *
 * 降级语义（与 agent-inbox.dto.ts 的 null 纪律同源，绝不被当成 0）：
 *  - **请求失败 / 抛异常 / 形状不可信** ⇒ 该源 `degraded:true`，items 为空、
 *    counts 为 null（不是 0）；
 *  - **HTTP 200 但 DTO 自带 degraded** ⇒ 源仍标 `degraded:true`，但**保留 items**
 *    （那是「部分子查询读失败」，行本身仍是真数据；抹掉行等于丢事实）；
 *  - 计数读不到 ⇒ `counts:null` + `sources.counts:'degraded'`；
 *  - 三源独立容错：任一路失败**不牵连**其它两路。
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
 * 一条跨 IPC 的通知行（**未合并排序**，顺序由渲染层纯函数统一处理）。
 *  - `source` 由渲染层映射成 `kind`（approval / proactive）；
 *  - `title` / `label` / `detail` 都是后端已给的展示字段，null = 后端确实没有；
 *  - `createdAt` 恒为 ISO 字符串或 null（null = 该行没有可用时间，渲染层排最后）。
 */
export interface EmployeeNotificationFeedItem {
  source: 'approval' | 'proactive';
  /** 稳定去重键：`approval:<approvalKey>` / `proactive:<reportId>`。 */
  key: string;
  sessionId: string | null;
  /** 只有汇报行能确定员工 id；审批单 DTO 没有该字段 ⇒ null（不猜）。 */
  employeeId: string | null;
  title: string | null;
  /** 审批：工具名；汇报：状态码（sent / suppressed_*）。 */
  label: string | null;
  /** 审批：reason 优先、否则 preview；汇报：null。 */
  detail: string | null;
  createdAt: string | null;
}

export interface EmployeeNotificationFeedData {
  items: EmployeeNotificationFeedItem[];
  sources: EmployeeNotificationFeedSources;
  counts: EmployeeNotificationFeedCounts | null;
  /** 本次聚合时刻（ISO）。 */
  fetchedAt: string;
}

export interface EmployeeNotificationFeedDeps {
  /** 同 operations.acfRequest 的请求通道（带 Bearer + 401 刷新）。 */
  request?: (path: string) => Promise<AcfResult<unknown>>;
  /** 员工主动汇报读面（默认复用 employee-desk.getEmployeeProactiveReports）。 */
  loadProactiveReports?: (employeeId: string) => Promise<AcfResult<unknown>>;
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
 * 注意：`stalled`（审批已通过待生效）**不在本切片范围**，由 attention 角标覆盖。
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
  fetchedAt: string;
}

/**
 * 纯函数：三路原始响应 → 跨 IPC 聚合载荷。三源完全独立：
 * 一路失败只把它自己标 degraded，不影响其它路的状态与内容。
 */
export function buildEmployeeNotificationFeed(
  input: BuildEmployeeNotificationFeedInput,
): EmployeeNotificationFeedData {
  const sources: EmployeeNotificationFeedSources = {
    approvals: 'degraded',
    proactive: input.employeeId === null ? 'skipped' : 'degraded',
    counts: 'degraded',
  };
  const items: EmployeeNotificationFeedItem[] = [];

  const approvals = input.approvalsRaw === null ? null : approvalFeedItemsOf(input.approvalsRaw);
  if (approvals !== null) {
    items.push(...approvals.items);
    sources.approvals = approvals.degraded ? 'degraded' : 'ok';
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

  const [approvalsRaw, countsRaw, proactiveRaw] = await Promise.all([
    safeRequest(request, `/api/agent/approvals/pending?limit=${EMPLOYEE_NOTIFICATION_APPROVALS_LIMIT}`),
    safeRequest(request, '/api/agent/inbox/counts'),
    employeeId === null
      ? Promise.resolve(null)
      : loadProactive(employeeId)
          .then((result) => (result.ok ? result.data : null))
          .catch(() => null),
  ]);

  const fetchedAt = (deps.now ?? (() => new Date()))().toISOString();
  return buildEmployeeNotificationFeed({
    approvalsRaw,
    countsRaw,
    proactiveRaw,
    employeeId,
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
