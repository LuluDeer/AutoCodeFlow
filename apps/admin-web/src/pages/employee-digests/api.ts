/**
 * R40-W2：员工周期汇总页面局部 api 模块。
 *
 * 为什么放页面目录、不复用 `src/api/*`：后端契约仍在冻结期，窄接口留在页面目录，
 * 契约一变只影响本切片（与 employee-goals / knowledge-base 同口径）。
 *
 * reject 形态：client 响应拦截器把 reject 值统一成响应体本身（带可选 `errorCode` /
 * `message`），页面 catch 用 `showApiError` / `getErrMsg` 归一。
 */
import { client } from '../../api/client';
import type {
  AccessibleEmployee,
  CreateSubscriptionBody,
  Digest,
  DigestListParams,
  DigestPage,
  GenerateDigestBody,
  Subscription,
  SubscriptionList,
  UpdateSubscriptionBody,
} from './types';

export const employeeDigestsApi = {
  /** 当前用户可访问的员工（汇总 / 订阅选择器）。 */
  listAccessibleEmployees(signal?: AbortSignal): Promise<AccessibleEmployee[]> {
    return client
      .get<{ data: AccessibleEmployee[] }>(
        '/employee-digests/accessible-employees',
        { signal, skipGlobalToast: true },
      )
      .then((res) => res.data);
  },

  /** 分页汇总列表（SQL 分页；后端 pageSize ≤ 100）。 */
  list(params: DigestListParams, signal?: AbortSignal): Promise<DigestPage> {
    return client.get<DigestPage>('/employee-digests', {
      params,
      signal,
      skipGlobalToast: true,
    });
  },

  /** 汇总详情。 */
  get(id: string): Promise<Digest> {
    return client.get<Digest>(`/employee-digests/${encodeURIComponent(id)}`);
  },

  /** 手动立即生成（同周期幂等更新）。 */
  generate(body: GenerateDigestBody): Promise<Digest> {
    return client.post<Digest>('/employee-digests/generate', body);
  },

  /** 订阅计划列表（USER 后端强制只返回自己创建的）。 */
  listSubscriptions(signal?: AbortSignal): Promise<SubscriptionList> {
    return client
      .get<SubscriptionList>('/employee-digests/subscriptions/list', {
        signal,
        skipGlobalToast: true,
      })
      .then((res) => res);
  },

  /** 新建订阅计划。 */
  createSubscription(body: CreateSubscriptionBody): Promise<Subscription> {
    return client.post<Subscription>('/employee-digests/subscriptions', body);
  },

  /** 更新订阅计划。 */
  updateSubscription(
    id: string,
    body: UpdateSubscriptionBody,
  ): Promise<Subscription> {
    return client.patch<Subscription>(
      `/employee-digests/subscriptions/${encodeURIComponent(id)}`,
      body,
    );
  },

  /** 删除订阅计划（204）。 */
  removeSubscription(id: string): Promise<void> {
    return client.delete<void>(
      `/employee-digests/subscriptions/${encodeURIComponent(id)}`,
    );
  },
};
