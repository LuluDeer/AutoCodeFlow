import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 16 W16-6 执行器出网策略（`executor-network-policy`）域错误码分片。
 *
 * 归属：`modules/executors/network-policy/`。新增码只改本分片；合并点
 * `error-codes.ts` 由 lead 统一接线。占位符统一双花括号且 zh/en 一致。
 */
export const EXECUTOR_NETWORK_POLICY_CODES = {
  /** 代理地址非法（仅允许 http/https，且不得内嵌凭据）。 */
  EXECUTOR_NETWORK_POLICY_INVALID_PROXY: {
    status: 400,
    zh: "代理地址非法：仅支持 http/https 且不得包含凭据",
    en: "Invalid proxy URL: only http/https without embedded credentials is supported",
  },
  /** CA 证书长度超限或内容为空。 */
  EXECUTOR_NETWORK_POLICY_INVALID_CERT: {
    status: 400,
    zh: "CA 证书非法：长度不得超过 64KB 且非空",
    en: "Invalid CA certificate: must be non-empty and at most 64 KB",
  },
  /** allowHosts 含非法主机名或过宽通配符。 */
  EXECUTOR_NETWORK_POLICY_INVALID_HOST: {
    status: 400,
    zh: "白名单主机 {{host}} 非法：仅接受具体主机名，禁止通配符",
    en: "Invalid allowlist host {{host}}: only concrete hostnames are accepted, wildcards are forbidden",
  },
  /** NO_PROXY 串非法（过长或含控制字符）。 */
  EXECUTOR_NETWORK_POLICY_INVALID_NO_PROXY: {
    status: 400,
    zh: "NO_PROXY 配置非法：长度不得超过 4096 且不得含控制字符",
    en: "Invalid NO_PROXY value: at most 4096 characters and no control characters",
  },
  /** 非管理员执行策略写操作。 */
  EXECUTOR_NETWORK_POLICY_FORBIDDEN: {
    status: 403,
    zh: "只有管理员可以管理执行器出网策略",
    en: "Only administrators can manage executor network policies",
  },
  /** 按执行器的覆写策略不存在。 */
  EXECUTOR_NETWORK_POLICY_NOT_FOUND: {
    status: 404,
    zh: "执行器 {{executorId}} 的出网覆写策略不存在",
    en: "No network policy override exists for executor {{executorId}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
