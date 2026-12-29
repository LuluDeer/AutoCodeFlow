/**
 * 员工的一天（Wave 63 · 合同 docs/plan/digital-employee-closeloop-v1.md §2）。
 *
 * 类型定义放 pages 目录（与 chatGroupTypes.ts / roundtablesTypes.ts 同款）：
 * check-web-type-drift 只扫 apps/admin-web/src/api/*.ts 的顶格类型声明。
 * 服务端响应可能因降级区块缺省字段，normalizeEmployeeDay 把未知输入收敛成
 * 完整结构，页面永远按完整结构渲染（缺字段不崩）。
 */

export interface EmployeeDayEmployeeSummary {
  id: string;
  name: string;
  title: string | null;
  status: string;
  grade: string | null;
  projectId: string | null;
}

export interface EmployeeDayShiftSummary {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  status: string | null;
}

export interface EmployeeDayPresence {
  onDuty: boolean;
  shifts: EmployeeDayShiftSummary[];
  nextShiftAt: string | null;
}

export interface EmployeeDayWorkItemSummary {
  id: string;
  title: string;
  status: string;
  dueAt: string | null;
  priority: number | null;
}

export interface EmployeeDayWorkItems {
  open: number;
  dueSoon: number;
  overdue: number;
  recent: EmployeeDayWorkItemSummary[];
}

export interface EmployeeDayApprovalSummary {
  id: string;
  source: string;
  title: string;
  status: string | null;
  createdAt: string | null;
}

export interface EmployeeDayApprovals {
  pending: number;
  recent: EmployeeDayApprovalSummary[];
}

export interface EmployeeDayDeliverySummary {
  id: string;
  title: string;
  deliveryStatus: string | null;
  summary: string | null;
  createdAt: string | null;
  /**
   * 群回执状态（由 GET /api/employee-deliveries 合并进来；day 聚合本身不含）。
   * 缺失 = 该条不是交付回推记录（例如 turn deliverable）或回执读面不可用。
   */
  notice?: EmployeeDayDeliveryNotice | null;
}

export interface EmployeeDayDeliveryNotice {
  status: string;
  error: string | null;
  attemptedAt: string | null;
}

export interface EmployeeDayCapabilityHealth {
  total: number;
  ready: number;
  missingGrants: string[];
  missingCredentials: string[];
}

export interface EmployeeDayCost {
  todayUsd: number | null;
  monthUsd: number | null;
}

export interface EmployeeDayQuickActions {
  startSession: boolean;
  proposeDelegation: boolean;
}

export interface EmployeeDay {
  employee: EmployeeDayEmployeeSummary;
  presence: EmployeeDayPresence;
  workItems: EmployeeDayWorkItems;
  approvals: EmployeeDayApprovals;
  deliveries: EmployeeDayDeliverySummary[];
  capabilityHealth: EmployeeDayCapabilityHealth;
  cost: EmployeeDayCost;
  quickActions: EmployeeDayQuickActions;
  degraded: string[];
}

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as UnknownRecord)
    : {};
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asBoolean(value: unknown): boolean {
  return value === true;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function asRecordArray(value: unknown): UnknownRecord[] {
  return Array.isArray(value)
    ? value.filter(
        (v): v is UnknownRecord => v !== null && typeof v === 'object' && !Array.isArray(v),
      )
    : [];
}

function normalizeShift(raw: UnknownRecord): EmployeeDayShiftSummary {
  return {
    id: asString(raw.id),
    title: asString(raw.title),
    startsAt: asString(raw.startsAt),
    endsAt: asString(raw.endsAt),
    status: asNullableString(raw.status),
  };
}

function normalizeWorkItem(raw: UnknownRecord): EmployeeDayWorkItemSummary {
  return {
    id: asString(raw.id),
    title: asString(raw.title),
    status: asString(raw.status),
    dueAt: asNullableString(raw.dueAt),
    priority: asNullableNumber(raw.priority),
  };
}

function normalizeApproval(raw: UnknownRecord): EmployeeDayApprovalSummary {
  return {
    id: asString(raw.id),
    source: asString(raw.source),
    title: asString(raw.title),
    status: asNullableString(raw.status),
    createdAt: asNullableString(raw.createdAt),
  };
}

function normalizeDelivery(raw: UnknownRecord): EmployeeDayDeliverySummary {
  return {
    id: asString(raw.id),
    title: asString(raw.title),
    deliveryStatus: asNullableString(raw.deliveryStatus),
    summary: asNullableString(raw.summary),
    createdAt: asNullableString(raw.createdAt),
    notice: normalizeDeliveryNotice(raw.notice),
  };
}

function normalizeDeliveryNotice(raw: unknown): EmployeeDayDeliveryNotice | null {
  const record = asRecord(raw);
  const status = asNullableString(record.status);
  if (!status) return null;
  return {
    status,
    error: asNullableString(record.error),
    attemptedAt: asNullableString(record.attemptedAt),
  };
}

/** 把 GET /api/employee-deliveries 的列表收敛成 deliveryId → 回执状态 的映射。 */
export function normalizeDeliveryNoticeMap(
  raw: unknown,
): Record<string, EmployeeDayDeliveryNotice> {
  const root = asRecord(raw);
  const out: Record<string, EmployeeDayDeliveryNotice> = {};
  for (const item of asRecordArray(root.items)) {
    const id = asString(item.id);
    const status = asNullableString(item.noticeStatus);
    if (!id || !status) continue;
    out[id] = {
      status,
      error: asNullableString(item.noticeError),
      attemptedAt: asNullableString(item.noticeAttemptedAt),
    };
  }
  return out;
}

/** 把 GET /employee-desk/:employeeId/day 的未知响应收敛为完整结构。 */
export function normalizeEmployeeDay(raw: unknown): EmployeeDay {
  const root = asRecord(raw);
  const employee = asRecord(root.employee);
  const presence = asRecord(root.presence);
  const workItems = asRecord(root.workItems);
  const approvals = asRecord(root.approvals);
  const capability = asRecord(root.capabilityHealth);
  const cost = asRecord(root.cost);
  const quickActions = asRecord(root.quickActions);

  return {
    employee: {
      id: asString(employee.id),
      name: asString(employee.name),
      title: asNullableString(employee.title),
      status: asString(employee.status),
      grade: asNullableString(employee.grade),
      projectId: asNullableString(employee.projectId),
    },
    presence: {
      onDuty: asBoolean(presence.onDuty),
      shifts: asRecordArray(presence.shifts).map(normalizeShift),
      nextShiftAt: asNullableString(presence.nextShiftAt),
    },
    workItems: {
      open: asNumber(workItems.open),
      dueSoon: asNumber(workItems.dueSoon),
      overdue: asNumber(workItems.overdue),
      recent: asRecordArray(workItems.recent).map(normalizeWorkItem),
    },
    approvals: {
      pending: asNumber(approvals.pending),
      recent: asRecordArray(approvals.recent).map(normalizeApproval),
    },
    deliveries: asRecordArray(root.deliveries).map(normalizeDelivery),
    capabilityHealth: {
      total: asNumber(capability.total),
      ready: asNumber(capability.ready),
      missingGrants: asStringArray(capability.missingGrants),
      missingCredentials: asStringArray(capability.missingCredentials),
    },
    cost: {
      todayUsd: asNullableNumber(cost.todayUsd),
      monthUsd: asNullableNumber(cost.monthUsd),
    },
    quickActions: {
      startSession: asBoolean(quickActions.startSession),
      proposeDelegation: asBoolean(quickActions.proposeDelegation),
    },
    degraded: asStringArray(root.degraded),
  };
}
