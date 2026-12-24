/**
 * W4-10 批量操作执行编排：按资源类型分发到对应后端端点，统一预览 / 执行两段。
 *
 * 不在 hook 内做归属判断——归属由后端逐项校验；前端只负责请求编排与结果回传。
 */
import { useCallback, useState } from 'react';

import {
  runBulkDelegations,
  runBulkNotifications,
  runBulkWorkItems,
  type DelegationBulkAction,
  type NotificationBulkAction,
  type BulkRunResult,
  type BulkWorkItemParams,
  type WorkItemBulkAction,
} from './api';
import type { BulkResourceKey } from './actions';

export interface BulkRunRequest {
  resource: BulkResourceKey;
  action: string;
  ids: string[];
  params?: BulkWorkItemParams;
}

/** 按资源类型调用对应端点；dryRun 为 true 时后端不落库。 */
async function callEndpoint(req: BulkRunRequest, dryRun: boolean): Promise<BulkRunResult> {
  const params = req.params ?? {};
  switch (req.resource) {
    case 'work-items':
      return runBulkWorkItems({
        action: req.action as WorkItemBulkAction,
        ids: req.ids,
        params,
        dryRun,
      });
    case 'notifications':
      return runBulkNotifications({
        action: req.action as NotificationBulkAction,
        ids: req.ids,
        dryRun,
      });
    case 'delegations':
      return runBulkDelegations({
        action: req.action as DelegationBulkAction,
        ids: req.ids,
        dryRun,
      });
  }
}

export function useBulkOpsRunner() {
  const [running, setRunning] = useState(false);

  const preview = useCallback(async (req: BulkRunRequest) => callEndpoint(req, true), []);
  const run = useCallback(async (req: BulkRunRequest) => {
    setRunning(true);
    try {
      return await callEndpoint(req, false);
    } finally {
      setRunning(false);
    }
  }, []);

  return { running, preview, run };
}
