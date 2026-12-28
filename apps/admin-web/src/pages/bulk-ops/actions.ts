/**
 * W4-10 批量操作动作元数据：资源类型 → 可选动作 → 参数形态。
 *
 * 纯数据映射，工具条与独立面板共用；新增动作只在此登记，不散落组件内。
 */
import type { BulkWorkItemParams } from './api';

/** 批量资源类型。 */
export type BulkResourceKey = 'work-items' | 'notifications' | 'delegations';

/** 动作需要采集的参数形态（null 表示无需参数）。 */
export type BulkParamKind = 'status' | 'priority' | 'employeeId' | null;

export interface BulkActionMeta {
  key: string;
  /** i18n 词条键（label） */
  i18nKey: string;
  needsParams: BulkParamKind;
}

export const BULK_RESOURCE_ACTIONS: Record<BulkResourceKey, BulkActionMeta[]> = {
  'work-items': [
    { key: 'close', i18nKey: 'bulkOps.action.close', needsParams: null },
    { key: 'set_status', i18nKey: 'bulkOps.action.setStatus', needsParams: 'status' },
    { key: 'set_priority', i18nKey: 'bulkOps.action.setPriority', needsParams: 'priority' },
    { key: 'assign', i18nKey: 'bulkOps.action.assign', needsParams: 'employeeId' },
  ],
  notifications: [
    { key: 'mark_read', i18nKey: 'bulkOps.action.markRead', needsParams: null },
  ],
  delegations: [
    { key: 'cancel', i18nKey: 'bulkOps.action.cancel', needsParams: null },
  ],
};

/** 动作 → 参数对象的取值（空值字段不上送）。 */
export function paramsToBody(params: BulkWorkItemParams): BulkWorkItemParams {
  const body: BulkWorkItemParams = {};
  if (params.employeeId) body.employeeId = params.employeeId;
  if (params.status) body.status = params.status;
  if (params.priority !== undefined) body.priority = params.priority;
  return body;
}
