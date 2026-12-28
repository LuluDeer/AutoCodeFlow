/**
 * W4-4：资产移交前端契约——直接派生自 OpenAPI 生成类型（components['schemas']），避免手写漂移。
 *
 * baseURL 由 `client.ts` 的 axios 实例统一注入（`/api`），这里路径不再带 `/api` 前缀。
 */
import { client } from './client';
import type { components } from '../types/generated/api-types';

export type AssetTransferItem = components['schemas']['AssetTransferItemDto'];
export type AssetTransferResultEntry = components['schemas']['AssetTransferResultEntryDto'];
export type AssetTransferStatus = components['schemas']['AssetTransferReportDto']['status'];
export type AssetTransferReport = components['schemas']['AssetTransferReportDto'];
export type AssetTransferPage = components['schemas']['AssetTransferPageResponseDto'];
export type AssetTransferPreview = components['schemas']['AssetTransferPreviewResponseDto'];

export const assetTransfersApi = {
  preview(fromUserId: number): Promise<AssetTransferPreview> {
    return client.post<AssetTransferPreview>('/asset-transfers/preview', {
      fromUserId,
    });
  },

  create(payload: {
    fromUserId: number;
    toUserId: number;
    reason?: string;
  }): Promise<AssetTransferReport> {
    return client.post<AssetTransferReport>('/asset-transfers', payload);
  },

  confirm(id: string): Promise<AssetTransferReport> {
    return client.post<AssetTransferReport>(`/asset-transfers/${id}/confirm`);
  },

  reject(id: string): Promise<AssetTransferReport> {
    return client.post<AssetTransferReport>(`/asset-transfers/${id}/reject`);
  },

  cancel(id: string): Promise<AssetTransferReport> {
    return client.post<AssetTransferReport>(`/asset-transfers/${id}/cancel`);
  },

  list(params: {
    role?: 'from' | 'to' | 'all';
    page?: number;
    pageSize?: number;
  }): Promise<AssetTransferPage> {
    return client.get<AssetTransferPage>('/asset-transfers', { params: params });
  },

  get(id: string): Promise<AssetTransferReport> {
    return client.get<AssetTransferReport>(`/asset-transfers/${id}`);
  },
};
