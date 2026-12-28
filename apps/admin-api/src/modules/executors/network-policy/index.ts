/**
 * W16-6 执行器出网策略子域公共出口。
 *
 * 供 lead / 后续切片接线时从 `./modules/executors/network-policy` 单点引入：
 *  - 模块：`ExecutorNetworkPolicyModule`
 *  - 服务：`ExecutorNetworkPolicyService`（`effective()` 返回合并后生效策略）
 *  - 纯函数：`resolveEffectivePolicy` / `buildExecutorProcessEnv`（进程环境注入）
 */
export { ExecutorNetworkPolicyModule } from "./executor-network-policy.module";
export { ExecutorNetworkPolicyService } from "./executor-network-policy.service";
export { ExecutorNetworkPolicyController } from "./executor-network-policy.controller";
export { ExecutorNetworkPolicy } from "./entities/executor-network-policy.entity";
export type { ExecutorNetworkPolicyScope } from "./entities/executor-network-policy.entity";
export {
  EXECUTOR_CA_CERT_MASK,
  EXECUTOR_PROCESS_ENV_PASSTHROUGH_KEYS,
  MAX_ALLOW_HOSTS,
  MAX_CA_CERT_BYTES,
  MAX_HOSTNAME_CHARS,
  MAX_NO_PROXY_CHARS,
  MAX_PROXY_URL_CHARS,
  buildExecutorProcessEnv,
  resolveEffectivePolicy,
  toExecutorNetworkPolicyView,
  validateAllowHosts,
  validateCaCert,
  validateNoProxy,
  validateProxyUrl,
} from "./executor-network-policy.util";
export type {
  EffectiveExecutorNetworkPolicy,
  ExecutorNetworkPolicyFields,
  ExecutorNetworkPolicyView,
  ExecutorProcessEnvKey,
} from "./executor-network-policy.util";
export { executorNetworkPolicyError } from "./executor-network-policy.errors";
