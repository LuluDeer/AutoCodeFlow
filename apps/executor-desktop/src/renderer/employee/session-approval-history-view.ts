/**
 * C9 会话「审批历史」只读视图（纯函数 + 局部双语文案）。
 *
 * ## 为什么是独立模块
 *
 * 审批的**待办**（`PendingApprovalView`）与**历史**是两份形状不同的数据：
 * 待办行只有 toolName/reason/preview/createdAt，决定事实（status/scope/decidedBy/
 * decidedAt/consumedAt）只在历史行里。把两者揉进同一个 interface 会让「这张单
 * 到底批没批」变成靠字段缺失来猜——本仓明确反对这种假事实。
 *
 * 因此这里定义历史行自己的形状（与主进程 `employee-session-approvals.ts` 的
 * `EmployeeSessionApprovalRow` 逐字段对齐），并只做四件纯事：
 *
 *  1. **归一**：IPC 回包不可信（preload 可能被旧版本替换），逐列白名单 + 降级；
 *  2. **筛选**：历史小节只列**已决**行（`status !== 'pending'`），待决仍在既有
 *     「待审批」区块，两个区块不重复；
 *  3. **描述**：状态 → 决定标签 / 范围标签 / 是否真的执行过（`consumedAt`）；
 *  4. **导出合并**：按 `approvalKey` 去重，**已决行覆盖待决行**（同一张单批过之后
 *     导出文档必须写「已批准」，不能还写「待决」）。
 *
 * 不碰 React / DOM / window：selftest 用裸 Node 逐值断言。
 */
import type { PendingApprovalView } from './model';
import type { EmployeeSessionExportApproval } from './employee-session-export';
import { resolveRendererLocale } from '../i18n';

// ── 行形状（与 main/acf-console/employee-session-approvals.ts 对齐）──────────

export type ApprovalHistoryScope = 'once' | 'session';

export interface SessionApprovalHistoryRow {
  approvalKey: string;
  toolName: string;
  /** 后端原始状态（granted/consumed/denied/expired/pending/…）；缺失时为 'unknown'。 */
  status: string;
  scope: ApprovalHistoryScope | null;
  reason: string | null;
  preview: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  consumedAt: string | null;
  createdAt: string | null;
  /**
   * C8：时效到期时刻（中台算好的绝对值）。
   *
   * 与 `createdAt` 分开两个字段：`createdAt + 7 天` 是**客户端的猜测**，而口径在
   * 服务端；只有服务端给的 `expiresAt` 才能当事实用。null = 旧中台没给。
   */
  expiresAt: string | null;
  /** C8：系统收口时刻；仅 `status='expired'` 时非 null（后端 `expiredAt`）。 */
  expiredAt: string | null;
}

/** 历史小节里的一句话结论（只描述**已决**行）。 */
export type ApprovalHistoryDecision = 'grant' | 'deny' | 'expired' | 'unknown';

// ── 文案（zh/en 成对；键集由 ApprovalHistoryTextKey 收口）───────────────────

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'employee.approvalHistory.title': '审批历史',
  'employee.approvalHistory.loading': '读取审批历史…',
  'employee.approvalHistory.empty': '本会话还没有已处置的审批',
  'employee.approvalHistory.error': '审批历史读取失败',
  'employee.approvalHistory.retry': '重试',
  'employee.approvalHistory.readonly': '只读记录：这里不能批准或拒绝',
  'employee.approvalHistory.tool': '工具',
  'employee.approvalHistory.decision': '决定',
  'employee.approvalHistory.scope': '范围',
  'employee.approvalHistory.operator': '操作者',
  'employee.approvalHistory.decidedAt': '决定时间',
  'employee.approvalHistory.createdAt': '申请时间',
  'employee.approvalHistory.reason': '理由',
  'employee.approvalHistory.decision.grant': '已批准',
  'employee.approvalHistory.decision.deny': '已拒绝',
  'employee.approvalHistory.decision.expired': '已超时（系统收口）',
  'employee.approvalHistory.decision.unknown': '未知状态',
  'employee.approvalHistory.scope.once': '一次性',
  'employee.approvalHistory.scope.session': '本会话',
  'employee.approvalHistory.scope.none': '未记录',
  'employee.approvalHistory.executed': '已执行',
  'employee.approvalHistory.notExecuted': '批准后未执行',
  'employee.approvalHistory.operatorUnknown': '未记录',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'employee.approvalHistory.title': 'Approval history',
  'employee.approvalHistory.loading': 'Loading approval history…',
  'employee.approvalHistory.empty': 'No decided approvals in this session yet',
  'employee.approvalHistory.error': 'Failed to load approval history',
  'employee.approvalHistory.retry': 'Retry',
  'employee.approvalHistory.readonly': 'Read-only record: approvals cannot be granted here',
  'employee.approvalHistory.tool': 'Tool',
  'employee.approvalHistory.decision': 'Decision',
  'employee.approvalHistory.scope': 'Scope',
  'employee.approvalHistory.operator': 'Decided by',
  'employee.approvalHistory.decidedAt': 'Decided at',
  'employee.approvalHistory.createdAt': 'Requested at',
  'employee.approvalHistory.reason': 'Reason',
  'employee.approvalHistory.decision.grant': 'Approved',
  'employee.approvalHistory.decision.deny': 'Denied',
  'employee.approvalHistory.decision.expired': 'Expired (closed by system)',
  'employee.approvalHistory.decision.unknown': 'Unknown status',
  'employee.approvalHistory.scope.once': 'Once',
  'employee.approvalHistory.scope.session': 'This session',
  'employee.approvalHistory.scope.none': 'Not recorded',
  'employee.approvalHistory.executed': 'Executed',
  'employee.approvalHistory.notExecuted': 'Approved but never executed',
  'employee.approvalHistory.operatorUnknown': 'Not recorded',
};

export type ApprovalHistoryTextKey = keyof typeof ZH;

export const APPROVAL_HISTORY_TEXTS = { zh: ZH, en: EN } as const;

/** 与 tEmployee 同口径：无 navigator 时按 zh。 */
export function tApprovalHistory(
  key: ApprovalHistoryTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = APPROVAL_HISTORY_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}

// ── 归一 ───────────────────────────────────────────────────────────────────

const MAX_KEY = 200;
const MAX_SHORT = 500;
const MAX_PREVIEW = 2_048;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!s) return null;
  return s.length > max ? s.slice(0, max) : s;
}

function timeText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  return s && !Number.isNaN(Date.parse(s)) ? s : null;
}

function scopeOf(value: unknown): ApprovalHistoryScope | null {
  return value === 'once' || value === 'session' ? value : null;
}

/** 一行归一：缺 approvalKey/toolName 整行丢弃；其它坏列降级为 null/unknown。 */
export function normalizeApprovalHistoryRowView(row: unknown): SessionApprovalHistoryRow | null {
  if (!isRecord(row)) return null;
  const approvalKey = text(row.approvalKey, MAX_KEY);
  const toolName = text(row.toolName, MAX_SHORT);
  if (!approvalKey || !toolName) return null;
  return {
    approvalKey,
    toolName,
    status: text(row.status, 16) ?? 'unknown',
    scope: scopeOf(row.scope),
    reason: text(row.reason, MAX_SHORT),
    preview: text(row.preview, MAX_PREVIEW),
    decidedBy: text(row.decidedBy, MAX_SHORT),
    decidedAt: timeText(row.decidedAt),
    consumedAt: timeText(row.consumedAt),
    createdAt: timeText(row.createdAt),
    // C8：时效两列逐列白名单；坏值/缺键 → null（「未提供时效」，不猜）。
    expiresAt: timeText(row.expiresAt),
    expiredAt: timeText(row.expiredAt),
  };
}

/** 列表归一：非数组 → null（坏形状，调用方报错，不用空列表冒充）。 */
export function normalizeApprovalHistoryView(raw: unknown): SessionApprovalHistoryRow[] | null {
  if (!Array.isArray(raw)) return null;
  const out: SessionApprovalHistoryRow[] = [];
  for (const row of raw) {
    const view = normalizeApprovalHistoryRowView(row);
    if (view) out.push(view);
  }
  return out;
}

// ── 筛选与描述 ─────────────────────────────────────────────────────────────

/**
 * 是否已处置。
 *
 * `pending` 是唯一「还要人动手」的状态（既有待审批区块负责渲染它）；其余状态
 * （granted/consumed/denied/expired/revoked/未知）都属于历史事实。
 */
export function isDecidedApproval(row: SessionApprovalHistoryRow): boolean {
  return row.status !== 'pending';
}

/**
 * 历史小节数据：只留已决行，**保持后端 createdAt ASC 顺序**（不倒序——审批历史是
 * 时间线，读者按发生顺序读）。同一 approvalKey 重复时保留第一条（后端不该有重复，
 * 有也只是同键重放，展示一次即可）。
 */
export function selectDecidedApprovals(
  rows: readonly SessionApprovalHistoryRow[],
): SessionApprovalHistoryRow[] {
  const seen = new Set<string>();
  const out: SessionApprovalHistoryRow[] = [];
  for (const row of rows) {
    if (!isDecidedApproval(row)) continue;
    if (seen.has(row.approvalKey)) continue;
    seen.add(row.approvalKey);
    out.push(row);
  }
  return out;
}

/** 状态 → 结论。`consumed` 与 `granted` 同属「批准过」（是否执行由 consumedAt 说）。 */
export function decisionOfstatus(status: string): ApprovalHistoryDecision {
  if (status === 'granted' || status === 'consumed') return 'grant';
  if (status === 'denied') return 'deny';
  if (status === 'expired') return 'expired';
  return 'unknown';
}

export interface ApprovalHistoryRowView {
  row: SessionApprovalHistoryRow;
  decision: ApprovalHistoryDecision;
  decisionLabel: string;
  scopeLabel: string;
  operator: string;
  decidedAt: string | null;
  /** 批准过之后是否真的执行过：`null` = 不适用（拒绝/超时/未知）。 */
  execution: 'executed' | 'notExecuted' | null;
  executionLabel: string | null;
}

/**
 * 一行 → 可直接渲染的描述。
 *
 * 弃权与未执行必须能被读出来：`grant` + 无 `consumedAt` = 「批准了但从未执行」
 * （审计最关心的一类）；这与「拒绝」是两件不同的事，不能都渲染成一句「已处置」。
 */
export function describeApprovalHistoryRow(row: SessionApprovalHistoryRow): ApprovalHistoryRowView {
  const decision = decisionOfstatus(row.status);
  const decisionLabel = tApprovalHistory(`employee.approvalHistory.decision.${decision}`);
  const scopeLabel = row.scope
    ? tApprovalHistory(`employee.approvalHistory.scope.${row.scope}`)
    : tApprovalHistory('employee.approvalHistory.scope.none');
  const execution: ApprovalHistoryRowView['execution'] =
    decision === 'grant' ? (row.consumedAt ? 'executed' : 'notExecuted') : null;
  return {
    row,
    decision,
    decisionLabel,
    scopeLabel,
    operator: row.decidedBy ?? tApprovalHistory('employee.approvalHistory.operatorUnknown'),
    decidedAt: row.decidedAt,
    execution,
    executionLabel: execution ? tApprovalHistory(`employee.approvalHistory.${execution}`) : null,
  };
}

// ── 导出合并 ───────────────────────────────────────────────────────────────

/**
 * 导出用的决定：与 `EmployeeSessionExportDecision` 同值域。
 *
 * `revoked` / 未知状态回落到 `pending`——导出 view-model 对未知 decision 的既有
 * 降级就是 `pending`（见 `employee-session-export.ts` 的 decisionOf）；但历史小节
 * 会照实显示「未知状态」，不靠导出文档兜底。
 */
export function exportDecisionOf(status: string): 'grant' | 'deny' | 'expired' | 'pending' {
  if (status === 'pending') return 'pending';
  const decision = decisionOfstatus(status);
  return decision === 'unknown' ? 'pending' : decision;
}

/**
 * 把「待办」与「历史」合并成导出的审批段：按 `approvalKey` 去重。
 *
 * 优先级：**历史行覆盖待办行**（同一张单一旦有决定事实，导出就必须写那个决定）；
 * 只有待办、没有历史行时仍导出为 `pending`（用户还没批的单也是会话事实）。
 * 顺序按 `createdAt` 升序（缺时间排最后），与导出文档「先申请后决定」的阅读顺序一致。
 */
/**
 * 合并后的导出行：在导出 view-model 的入参上**多带 approvalKey**。
 *
 * 键只服务于这里的去重：`employeeSessionView` 逐字段投影，从来不把 approvalKey
 * 写进文档（selftest 钉住「导出里没有审批键」），所以多带这一列不会外泄内部标识。
 */
export interface SessionApprovalExportRow extends EmployeeSessionExportApproval {
  approvalKey: string;
}

export function mergeApprovalsForExport(
  pending: readonly PendingApprovalView[],
  history: readonly SessionApprovalHistoryRow[],
): SessionApprovalExportRow[] {
  const byKey = new Map<string, SessionApprovalExportRow>();

  for (const row of pending) {
    if (!row.approvalKey) continue;
    byKey.set(row.approvalKey, {
      approvalKey: row.approvalKey,
      toolName: row.toolName,
      decision: 'pending',
      scope: null,
      reason: row.reason,
      preview: row.preview,
      createdAt: row.createdAt,
      decidedAt: null,
      decidedBy: null,
    });
  }

  for (const row of history) {
    if (!row.approvalKey) continue;
    byKey.set(row.approvalKey, {
      approvalKey: row.approvalKey,
      toolName: row.toolName,
      decision: exportDecisionOf(row.status),
      scope: row.scope,
      reason: row.reason,
      preview: row.preview,
      createdAt: row.createdAt,
      decidedAt: row.decidedAt,
      decidedBy: row.decidedBy,
    });
  }

  return [...byKey.values()].sort((a, b) => {
    const left = a.createdAt ? Date.parse(a.createdAt) : Number.POSITIVE_INFINITY;
    const right = b.createdAt ? Date.parse(b.createdAt) : Number.POSITIVE_INFINITY;
    if (left === right) return 0;
    return left < right ? -1 : 1;
  });
}
