import { client } from './client';
import type { AxiosRequestConfig } from 'axios';
import type { components } from '../types/generated/api-types';

/**
 * R285-B 节点（设备/工位）管理读面。
 *
 * 类型派生自生成的 OpenAPI schema `NodeResponseDto`；后端 `GET /nodes` 是
 * ADMIN-only 的**全量数组**（`NodeResponseDto[]`，服务端按 createdAt DESC），
 * 分页在页面侧完成（当前节点规模为设备级，不做服务端分页）。
 *
 * 写动作只有两条管理员状态机迁移：
 *   - `POST /nodes/:id/orphaned`：`online/offline → orphaned`（停止派发新任务）；
 *   - `POST /nodes/:id/revoke`：`online/offline/orphaned → revoked`（不可恢复）。
 * 两条都返回迁移后的节点行。
 */
export type NodeItem = components['schemas']['NodeResponseDto'];
export type NodeStatus = components['schemas']['NodeResponseDto']['status'];
export type NodeCapabilityProfile =
  components['schemas']['NodeResponseDto']['capabilityProfile'];

export const nodesApi = {
  /** 全部节点（ADMIN）。 */
  list(signal?: AbortSignal, feedback?: Pick<AxiosRequestConfig, 'skipGlobalToast'>): Promise<NodeItem[]> {
    return client.get<NodeItem[]>('/nodes', { signal, ...feedback });
  },

  /** 当前账号的节点，含历史状态。 */
  listMine(signal?: AbortSignal, feedback?: Pick<AxiosRequestConfig, 'skipGlobalToast'>): Promise<NodeItem[]> {
    return client.get<NodeItem[]>('/nodes/mine', { signal, ...feedback });
  },

  /** 标记 orphaned（ADMIN；停止派发新任务，记录保留可再吊销）。 */
  markOrphaned(id: string): Promise<NodeItem> {
    return client.post<NodeItem>(`/nodes/${id}/orphaned`);
  },

  /** 吊销节点（ADMIN；revoked 不可恢复）。 */
  revoke(id: string): Promise<NodeItem> {
    return client.post<NodeItem>(`/nodes/${id}/revoke`);
  },
};
