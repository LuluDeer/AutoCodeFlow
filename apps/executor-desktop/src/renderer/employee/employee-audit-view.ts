/**
 * C3（Wave 25）员工/授权维度活动记录 —— 渲染层纯函数（无 React / 无 window）。
 *
 * 后端 `GET /api/audit/resource/:resource/:resourceId` 的响应与 `GET /audit`
 * 同形：`{data: AuditLogDto[], total: number}`（裸 `{data,total}` 信封）。
 * AuditLogDto 字段（已核对 audit-response.dto.ts / audit-log.entity.ts）：
 *   id:number  userId:number|null  username:string|null  action:string
 *   resource:string|null  resourceId:string|null  detail:object|null
 *   ip:string|null  result:string  createdAt:Date
 * 注意：**没有 principalId**（那是 GET /audit-actions 的 DTO 字段）；操作者用
 * username，缺失时回落 `#userId`，两者都无 → 「系统」。
 *
 * 边界：这个读面只覆盖 employee / employee_grant / employee_grant_request，
 * **不含 agent session** —— 文案必须是「员工与授权的活动记录」，不是会话审计。
 */

/** 「活动记录」每次加载 20 条（与主进程默认 pageSize 一致）。 */
export const EMPLOYEE_AUDIT_PAGE_SIZE = 20;

export type EmployeeAuditResource =
  | 'employee'
  | 'employee_grant'
  | 'employee_grant_request';

export interface EmployeeAuditQuery {
  resource: EmployeeAuditResource;
  resourceId: string;
  page?: number;
  pageSize?: number;
  action?: string;
  result?: 'success' | 'failure';
}

export interface EmployeeAuditItemView {
  /** audit_logs.id 是自增整数；统一成字符串做去重键 / React key。 */
  id: string;
  /** 原始点分 action 码（永远展示，便于排障）。 */
  action: string;
  /** 已知 action 的中文人话；未知 → null（界面只显示原始码）。 */
  actionLabel: string | null;
  /** 原始 result（后端列默认 'success'，值域是自由 string）。 */
  result: string;
  resultLabel: string;
  resultTone: 'success' | 'danger' | 'neutral';
  /** 操作者：username → #userId → 系统。 */
  operator: string;
  createdAt: string;
}

export interface EmployeeAuditPageView {
  items: EmployeeAuditItemView[];
  total: number;
}

/** IPC 包络（{ok:true,data} / {ok:false,error,status?}）归一后的三态。 */
export type EmployeeAuditOutcome =
  | { kind: 'ok'; page: EmployeeAuditPageView }
  | { kind: 'forbidden' }
  | { kind: 'error'; message: string };

/**
 * 已知 action 的人话映射（取自 admin-web 审计页中文案，按员工/授权域收敛）。
 * 未知 action 不猜：返回 null，界面照常显示原始码。
 */
export const EMPLOYEE_AUDIT_ACTION_LABELS: Readonly<Record<string, string>> = {
  'employee.create': '创建数字员工',
  'employee.archive': '归档数字员工',
  'employee.version.publish': '发布员工版本',
  'employee.run': '触发数字员工运行',
  'employee.session.start': '发起员工会话',
  'employee.trigger.enable': '启用员工定时计划',
  'employee.trigger.disable': '停用员工定时计划',
  'employee.trigger.run': '立即运行员工定时计划',
  'employee.trigger.auto_paused': '员工定时计划自动暂停',
  'employee.task_board.create': '新建工作事实',
  'employee.task_board.update': '更新工作事实',
  'employee.memory.create': '新增员工私人记忆',
  'employee.memory.update': '更新员工私人记忆',
  'employee.memory.delete': '删除员工私人记忆',
  'employee.memory.promote': '批准记忆升格',
  'employee.memory.promote_reject': '拒绝记忆升格',
  'employee.memory.promote_request': '申请记忆升格',
  'employee.memory.experience': '记录员工经验',
  'employee.memory.episode': '记录员工经历片段',
  'employee.grant.create': '创建员工授权',
  'employee.grant.revoke': '撤销员工授权',
  'employee.grant.quota.updated': '调整员工授权配额',
  'employee.grant.batch_create': '批量发放员工授权',
  'employee.grant.batch_revoke': '批量撤销员工授权',
  'employee.grant.expire': '员工授权到期失效',
  'employee.grant.request.create': '员工授权申请',
  'employee.grant.request.approve': '批准员工授权申请',
  'employee.grant.request.reject': '拒绝员工授权申请',
  'employee.grant.request.cancel': '撤回员工授权申请',
  'employee.usage.export': '导出员工使用情况',
  'employee.cost_event.export': '导出员工成本事件',
};

/** 与主进程同一口径的 403 文案（status 缺失时的兜底判据）。 */
const FORBIDDEN_TEXTS = [
  '审计资源不存在或无权访问',
  'Audit resource not found or access denied',
  'AUDIT_RESOURCE_FORBIDDEN',
];

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function employeeAuditActionLabel(action: unknown): string | null {
  if (typeof action !== 'string') return null;
  return EMPLOYEE_AUDIT_ACTION_LABELS[action.trim()] ?? null;
}

export function employeeAuditResultLabel(result: unknown): string {
  if (result === 'success') return '成功';
  if (result === 'failure') return '失败';
  if (typeof result === 'string' && result.trim() !== '') return result.trim();
  return '—';
}

export function employeeAuditResultTone(result: unknown): 'success' | 'danger' | 'neutral' {
  if (result === 'success') return 'success';
  if (result === 'failure') return 'danger';
  return 'neutral';
}

/** 操作者：username → #userId → 系统（后端没有 principalId 字段）。 */
export function employeeAuditOperator(username: unknown, userId: unknown): string {
  if (typeof username === 'string' && username.trim() !== '') return username.trim();
  if (typeof userId === 'number' && Number.isFinite(userId)) return `#${userId}`;
  if (typeof userId === 'string' && userId.trim() !== '') return `#${userId.trim()}`;
  return '系统';
}

/** 单行归一：缺 id 或 action 的坏行直接丢弃（不猜、不占位）。 */
export function normalizeEmployeeAuditItem(raw: unknown): EmployeeAuditItemView | null {
  const value = recordOf(raw);
  if (!value) return null;

  const idValue = value.id;
  const id =
    typeof idValue === 'number' && Number.isFinite(idValue)
      ? String(idValue)
      : typeof idValue === 'string'
        ? idValue.trim()
        : '';
  const action = typeof value.action === 'string' ? value.action.trim() : '';
  if (!id || !action) return null;

  const result = typeof value.result === 'string' ? value.result : '';
  return {
    id,
    action,
    actionLabel: employeeAuditActionLabel(action),
    result,
    resultLabel: employeeAuditResultLabel(result),
    resultTone: employeeAuditResultTone(result),
    operator: employeeAuditOperator(value.username, value.userId),
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : '',
  };
}

/**
 * 响应归一：`{data: AuditLogDto[], total:number}` → {items,total}。
 * 不是 `{data: [...]}` 的坏信封 → null（调用方显示错误态，绝不当作空列表）。
 * total 缺失/坏值回落当前页行数；负值/小数按 0 / 向下取整。
 */
export function normalizeEmployeeAuditPage(raw: unknown): EmployeeAuditPageView | null {
  const value = recordOf(raw);
  if (!value || !Array.isArray(value.data)) return null;

  const items: EmployeeAuditItemView[] = [];
  for (const row of value.data) {
    const item = normalizeEmployeeAuditItem(row);
    if (item) items.push(item);
  }

  const totalValue = value.total;
  const total =
    typeof totalValue === 'number' && Number.isFinite(totalValue) && totalValue >= 0
      ? Math.floor(totalValue)
      : items.length;
  return { items, total };
}

/** 分页合并：按 id 去重、保留先来顺序（重试/翻页重复行不会双显）。 */
export function mergeEmployeeAuditItems(
  previous: readonly EmployeeAuditItemView[] | null | undefined,
  next: readonly EmployeeAuditItemView[],
): EmployeeAuditItemView[] {
  const seen = new Set<string>();
  const out: EmployeeAuditItemView[] = [];
  for (const item of [...(previous ?? []), ...next]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

export function mergeEmployeeAuditPages(
  previous: EmployeeAuditPageView | null | undefined,
  next: EmployeeAuditPageView,
): EmployeeAuditPageView {
  return {
    items: mergeEmployeeAuditItems(previous?.items, next.items),
    total: next.total,
  };
}

/** 是否还有下一页：已加载条数 < 服务端 total（total 非有限数一律 false）。 */
export function hasMoreEmployeeAudit(loadedCount: number, total: number): boolean {
  if (!Number.isFinite(total) || total <= 0) return false;
  return loadedCount < total;
}

/** status 缺失时的 403 文本兜底（与 main 的 isEmployeeAuditForbidden 同口径）。 */
export function isEmployeeAuditForbiddenText(error: unknown): boolean {
  if (typeof error !== 'string') return false;
  return FORBIDDEN_TEXTS.some((text) => error.includes(text)) || /^HTTP 403\b/.test(error.trim());
}

/**
 * IPC 包络 → 三态。**403 必须单独成 forbidden**：不能降级成空列表，
 * 也不能与「暂无活动记录」混用。其它失败给可重试的错误文案。
 *
 * 优先看 main 附的 `status === 403`；若 preload 的 invokeAcfConsole 把 status
 * 丢了，后端 403 的固定文案（「审计资源不存在或无权访问」）仍在 error 里，
 * 文本兜底照样识别 —— 两条路都不依赖「空 data」冒充无权限。
 */
export function employeeAuditOutcome(raw: unknown): EmployeeAuditOutcome {
  const value = recordOf(raw);
  if (!value) return { kind: 'error', message: '活动记录返回格式异常' };

  if (value.ok === true) {
    const page = normalizeEmployeeAuditPage(value.data);
    if (!page) return { kind: 'error', message: '活动记录数据形状异常' };
    return { kind: 'ok', page };
  }

  if (value.ok === false) {
    if (value.status === 403 || isEmployeeAuditForbiddenText(value.error)) {
      return { kind: 'forbidden' };
    }
    const message =
      typeof value.error === 'string' && value.error.trim() !== ''
        ? value.error.trim()
        : '加载活动记录失败';
    return { kind: 'error', message };
  }

  return { kind: 'error', message: '活动记录返回格式异常' };
}
