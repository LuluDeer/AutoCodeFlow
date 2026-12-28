/**
 * W16-6 执行器出网策略前端类型（与后端 DTO 一一对应，非生成类型）。
 *
 * 放在 `pages/executor-network-policies/types.ts` 以避开 `src/api` 手写类型
 * 的 `check-web-type-drift` 棘轮（与 `pages/access-reviews/types.ts` 同款）。
 */

export interface ExecutorNetworkPolicyView {
  id: string;
  scope: 'global' | 'executor';
  executorId: string | null;
  proxyUrl: string | null;
  noProxy: string | null;
  /** 脱敏占位符或 null，不回显完整证书。 */
  caCert: string | null;
  caCertConfigured: boolean;
  allowHosts: string[];
  denyPrivateNetwork: boolean;
  enabled: boolean;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExecutorNetworkPolicyListResponse {
  items: ExecutorNetworkPolicyView[];
}

/**
 * 写入载荷：字段省略 = 继承/保留；敏感字段显式 null = 清空且不继承全局值。
 */
export interface UpsertExecutorNetworkPolicyPayload {
  proxyUrl?: string | null;
  noProxy?: string | null;
  caCert?: string | null;
  allowHosts?: string[];
  denyPrivateNetwork?: boolean;
  enabled?: boolean;
}

export interface ExecutorNetworkPolicyEffective {
  executorId: string | null;
  source: 'global' | 'executor' | 'default';
  proxyUrl: string | null;
  noProxy: string | null;
  caCert: string | null;
  caCertConfigured: boolean;
  allowHosts: string[];
  denyPrivateNetwork: boolean;
  enabled: boolean;
  processEnv: Record<string, string>;
}
