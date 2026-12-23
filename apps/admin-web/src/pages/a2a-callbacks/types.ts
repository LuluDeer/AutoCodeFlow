/**
 * A2A 出站回调管理页窄契约（R40-W2）。
 *
 * 与后端 `a2a-callback.dto.ts` 对齐：配置视图永不下发 secret 密文/明文；账本视图只带
 * 投递状态、尝试次数与最近一次失败原因。
 */

/** 投递账本状态机（与后端实体一致）。 */
export type CallbackDeliveryStatus =
  'pending' | 'delivering' | 'succeeded' | 'dead';

/** 可订阅的对外终态事件（与后端 A2A_CALLBACK_EVENTS 一致）。 */
export const A2A_CALLBACK_EVENT_OPTIONS = [
  'done',
  'failed',
  'cancelled',
] as const;

/** 回调配置视图（不含任何 secret 字段）。 */
export interface CallbackConfig {
  id: string;
  taskId: string;
  callbackUrl: string;
  events: string[];
  enabled: boolean;
  createdByApiKeyId: number | null;
  createdByUserId: number | null;
  createdAt: string;
  updatedAt: string;
}

/** 投递账本视图。 */
export interface CallbackDelivery {
  id: string;
  callbackId: string;
  taskId: string;
  event: string;
  status: CallbackDeliveryStatus;
  attemptCount: number;
  lastStatusCode: number | null;
  lastError: string | null;
  lastDurationMs: number | null;
  succeededAt: string | null;
  nextAttemptAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 分页信封（双键 list/items 与后端一致）。 */
export interface CallbackPage {
  list: CallbackConfig[];
  items: CallbackConfig[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface DeliveryPage {
  list: CallbackDelivery[];
  items: CallbackDelivery[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 新建/绑定回调请求体。 */
export interface CreateCallbackBody {
  taskId: string;
  callbackUrl: string;
  secret?: string;
  events?: string[];
  enabled?: boolean;
}

/** 创建响应：`secret` 仅一次性返回明文。 */
export interface CreateCallbackResult {
  callback: CallbackConfig;
  secret?: string;
}

/** 连通性测试请求体。 */
export interface TestCallbackBody {
  callbackUrl: string;
  secret?: string;
}

/** 连通性测试结果（不落账本）。 */
export interface TestCallbackResult {
  statusCode: number;
  durationMs: number;
  ok: boolean;
}
