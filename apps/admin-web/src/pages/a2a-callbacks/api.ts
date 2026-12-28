/**
 * A2A 出站回调管理页前端窄契约（R40-W2）。
 *
 * 后端面是平台 JWT / ADMIN（`/a2a-callbacks`），与外部 A2A 机器面
 * （`/a2a/tasks`，acf_ API Key 鉴权）严格分开。失败态由拦截器统一 reject 成
 * `{ errorCode, message, params }`，页面 catch 后交 showApiError 渲染。
 */
import { client } from '../../api/client';
import type {
  CallbackPage,
  CreateCallbackBody,
  CreateCallbackResult,
  DeliveryPage,
  TestCallbackBody,
  TestCallbackResult,
} from './types';

export interface CallbackListParams {
  page: number;
  pageSize: number;
  taskId?: string;
}

export interface DeliveryListParams extends CallbackListParams {
  status?: string;
}

export const a2aCallbacksApi = {
  /** 分页查询回调配置（可按 taskId 过滤；脱敏，不下发 secret）。 */
  listCallbacks(params: CallbackListParams, signal?: AbortSignal) {
    return client.get<CallbackPage>('/a2a-callbacks', { params, signal });
  },

  /** 为指定任务创建/绑定回调；`secret` 明文仅本次响应返回。 */
  createCallback(body: CreateCallbackBody) {
    return client.post<CreateCallbackResult>('/a2a-callbacks', body);
  },

  /** 分页查询投递账本（可按 taskId / status 过滤）。 */
  listDeliveries(params: DeliveryListParams, signal?: AbortSignal) {
    return client.get<DeliveryPage>('/a2a-callbacks/deliveries', {
      params,
      signal,
    });
  },

  /** 手动重投一条账本记录（后端重置 pending 并立即异步投递一次）。 */
  redeliver(id: string) {
    return client.post<void>(
      `/a2a-callbacks/deliveries/${encodeURIComponent(id)}/redeliver`,
    );
  },

  /** 连通性测试：发一条 test.ping，返回状态码与耗时（不落账本）。 */
  testUrl(body: TestCallbackBody) {
    return client.post<TestCallbackResult>('/a2a-callbacks/test', body);
  },
};
