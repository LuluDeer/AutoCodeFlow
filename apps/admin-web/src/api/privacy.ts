/**
 * W6-9 数据合规导出 / 匿名化删除 API 客户端。
 *
 * 后端路由前缀 `/api/privacy-requests`（client baseURL 已含 /api，这里不再重复加）。
 *
 * 契约类型定义在 `pages/privacy/types`：`check-web-type-drift` 把
 * `src/api/*.ts` 的顶层 interface / type 声明算作手写契约欠账。
 */
import { client } from './client';
import type {
  CreatePrivacyRequestRequest,
  ListPrivacyRequestsParams,
  PrivacyRequestListResponse,
  PrivacyRequestView,
} from '../pages/privacy/types';

export type {
  CreatePrivacyRequestRequest,
  ListPrivacyRequestsParams,
  PrivacyRequestListResponse,
  PrivacyRequestStatus,
  PrivacyRequestType,
  PrivacyRequestView,
} from '../pages/privacy/types';

export const privacyApi = {
  /** 查询隐私请求（本人看与自己相关的；ADMIN 看全部）。 */
  list(params: ListPrivacyRequestsParams, signal?: AbortSignal): Promise<PrivacyRequestListResponse> {
    return client.get<PrivacyRequestListResponse>('/privacy-requests', { params, signal });
  },

  /** 详情（含导出快照 / 删除摘要）。 */
  get(id: string, signal?: AbortSignal): Promise<PrivacyRequestView> {
    return client.get<PrivacyRequestView>(`/privacy-requests/${id}`, { signal });
  },

  /** 发起请求（export 本人可申请；erasure 仅 ADMIN 且必须带 confirm）。 */
  create(body: CreatePrivacyRequestRequest): Promise<PrivacyRequestView> {
    return client.post<PrivacyRequestView>('/privacy-requests', body);
  },

  /** 审批通过（ADMIN）。 */
  approve(id: string): Promise<PrivacyRequestView> {
    return client.post<PrivacyRequestView>(`/privacy-requests/${id}/approve`);
  },

  /** 驳回（ADMIN）。 */
  reject(id: string): Promise<PrivacyRequestView> {
    return client.post<PrivacyRequestView>(`/privacy-requests/${id}/reject`);
  },

  /** 执行已审批请求（导出生成快照 / 删除匿名化）。 */
  execute(id: string): Promise<PrivacyRequestView> {
    return client.post<PrivacyRequestView>(`/privacy-requests/${id}/execute`);
  },

  /**
   * 下载导出快照。
   *
   * 后端用 `@Res()` 直写附件、不经全局信封 ⇒ 必须 `responseType: 'blob'`，
   * 否则 axios 按 JSON 解析，拿到的是被解析过的对象而不是可下载字节。
   */
  download(id: string): Promise<Blob> {
    return client.get<Blob>(`/privacy-requests/${id}/download`, { responseType: 'blob' });
  },
};

/** 触发浏览器保存（与 api/tasks.ts 的任务导出同款：objectURL + <a download>）。 */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // 立即回收会让部分浏览器取消下载；一拍之后再释放（既有导出实现同款）。
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
