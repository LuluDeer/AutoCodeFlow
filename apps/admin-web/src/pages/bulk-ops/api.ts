/**
 * W4-10 批量操作 API 客户端。
 *
 * 后端路由前缀 `/api/bulk-ops`（client baseURL 已含 /api，这里不再重复加）。
 * 三组端点都支持 `dryRun` 预览：先预览确认，再真跑；逐项结果带失败明细。
 */
import { client } from '../../api/client';

/** 工作项批量动作值域（与后端 DTO 对齐）。 */
export type WorkItemBulkAction = 'assign' | 'set_status' | 'set_priority' | 'close';
/** 通知批量动作值域。 */
export type NotificationBulkAction = 'mark_read';
/** 委派批量动作值域。 */
export type DelegationBulkAction = 'cancel';

/** 工作项批量动作参数（按动作取用对应字段）。 */
export interface BulkWorkItemParams {
  employeeId?: string;
  status?: string;
  priority?: number;
}

export interface BulkWorkItemsBody {
  action: WorkItemBulkAction;
  ids: string[];
  params?: BulkWorkItemParams;
  dryRun?: boolean;
}

export interface BulkNotificationsBody {
  action: NotificationBulkAction;
  ids: string[];
  dryRun?: boolean;
}

export interface BulkDelegationsBody {
  action: DelegationBulkAction;
  ids: string[];
  dryRun?: boolean;
}

/** 逐项结果。 */
export interface BulkItemResult {
  id: string;
  ok: boolean;
  errorCode?: string;
  message?: string;
}

/** 批量操作汇总信封。 */
export interface BulkRunResult {
  total: number;
  succeeded: number;
  failed: number;
  dryRun: boolean;
  results: BulkItemResult[];
}

/** 工作项状态值域（与后端 `WORK_ITEM_STATES` 同值）。 */
export const WORK_ITEM_STATUS_OPTIONS: string[] = [
  'created',
  'assigned',
  'running',
  'blocked',
  'escalated',
  'done',
  'failed',
  'cancelled',
];

/** 工作项批量操作。 */
export function runBulkWorkItems(body: BulkWorkItemsBody): Promise<BulkRunResult> {
  return client.post<BulkRunResult>('/bulk-ops/work-items', body);
}

/** 通知批量标已读。 */
export function runBulkNotifications(body: BulkNotificationsBody): Promise<BulkRunResult> {
  return client.post<BulkRunResult>('/bulk-ops/notifications', body);
}

/** 委派批量取消。 */
export function runBulkDelegations(body: BulkDelegationsBody): Promise<BulkRunResult> {
  return client.post<BulkRunResult>('/bulk-ops/delegations', body);
}
