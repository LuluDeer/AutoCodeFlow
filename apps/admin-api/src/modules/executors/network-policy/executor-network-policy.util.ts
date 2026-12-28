/**
 * W16-6 执行器出网策略纯函数集（校验 / 分层合并 / 进程环境注入 / 视图脱敏）。
 *
 * 分层思路（R6 / R13）：全局策略给默认基线，执行器覆写只带必要字段；
 * 进程环境注入只从策略对象取白名单键（R12），**从不读取或转发本机其它 env**，
 * 避免把管理员终端的代理或证书配置误带到执行器任务进程。
 */
import type { ExecutorNetworkPolicy } from "./entities/executor-network-policy.entity";
import { executorNetworkPolicyError } from "./executor-network-policy.errors";

/** 允许透出到任务进程的唯一环境变量白名单。 */
export const EXECUTOR_PROCESS_ENV_PASSTHROUGH_KEYS = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "NODE_EXTRA_CA_CERTS",
] as const;

export type ExecutorProcessEnvKey =
  (typeof EXECUTOR_PROCESS_ENV_PASSTHROUGH_KEYS)[number];

/** 读面对 `caCert` 的统一脱敏占位，绝不回显证书内容。 */
export const EXECUTOR_CA_CERT_MASK = "***REDACTED***";

export const MAX_PROXY_URL_CHARS = 2048;
export const MAX_CA_CERT_BYTES = 64 * 1024;
export const MAX_NO_PROXY_CHARS = 4096;
export const MAX_ALLOW_HOSTS = 200;
export const MAX_HOSTNAME_CHARS = 253;

/** RFC 1123 主机名标签：禁止通配符、斜杠、端口、空白与下划线。 */
const HOSTNAME_RE =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;

/** 策略持久字段（undefined = 未设置/继承；null = 显式清空敏感值）。 */
export interface ExecutorNetworkPolicyFields {
  proxyUrl?: string | null;
  noProxy?: string | null;
  caCert?: string | null;
  allowHosts?: string[] | null;
  denyPrivateNetwork?: boolean | null;
  enabled?: boolean | null;
}

/** 合并后的生效策略（所有字段已归一，不再有 undefined）。 */
export interface EffectiveExecutorNetworkPolicy {
  executorId: string | null;
  source: "global" | "executor" | "default";
  proxyUrl: string | null;
  noProxy: string | null;
  caCert: string | null;
  /** 由执行器侧把 caCert 落盘后填入的**文件路径**；绝不把 PEM 文本写进 env。 */
  caCertPath?: string | null;
  allowHosts: string[];
  denyPrivateNetwork: boolean;
  enabled: boolean;
}

/** API 读面视图（caCert 已脱敏）。 */
export interface ExecutorNetworkPolicyView {
  id: string;
  scope: "global" | "executor";
  executorId: string | null;
  proxyUrl: string | null;
  noProxy: string | null;
  /** 有证书时为固定占位符，无证书时为 null。 */
  caCert: string | null;
  caCertConfigured: boolean;
  allowHosts: string[];
  denyPrivateNetwork: boolean;
  enabled: boolean;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** 校验代理地址：仅 http/https，必须有主机名，不得内嵌凭据或 query/hash。 */
export function validateProxyUrl(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw !== "string") {
    throw executorNetworkPolicyError("EXECUTOR_NETWORK_POLICY_INVALID_PROXY");
  }
  const value = raw.trim();
  if (!value || value.length > MAX_PROXY_URL_CHARS) {
    throw executorNetworkPolicyError("EXECUTOR_NETWORK_POLICY_INVALID_PROXY");
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw executorNetworkPolicyError("EXECUTOR_NETWORK_POLICY_INVALID_PROXY");
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw executorNetworkPolicyError("EXECUTOR_NETWORK_POLICY_INVALID_PROXY");
  }
  return value;
}

/** 校验白名单主机：仅具体主机名，禁通配符、端口、路径与空串。 */
export function validateAllowHosts(raw: unknown): string[] {
  if (raw === null || raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_ALLOW_HOSTS) {
    throw executorNetworkPolicyError("EXECUTOR_NETWORK_POLICY_INVALID_HOST", {
      host: String(raw).slice(0, 120),
    });
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      throw executorNetworkPolicyError("EXECUTOR_NETWORK_POLICY_INVALID_HOST", {
        host: String(item).slice(0, 120),
      });
    }
    const host = item.trim().toLowerCase();
    if (
      !host ||
      host.length > MAX_HOSTNAME_CHARS ||
      host.includes("*") ||
      !HOSTNAME_RE.test(host)
    ) {
      throw executorNetworkPolicyError("EXECUTOR_NETWORK_POLICY_INVALID_HOST", {
        host: host.slice(0, 120),
      });
    }
    if (!out.includes(host)) out.push(host);
  }
  return out;
}

/** 校验 CA 证书：非空且 UTF-8 字节长度 ≤ 64KB。 */
export function validateCaCert(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw !== "string") {
    throw executorNetworkPolicyError("EXECUTOR_NETWORK_POLICY_INVALID_CERT");
  }
  const value = raw.trim();
  if (!value || Buffer.byteLength(value, "utf8") > MAX_CA_CERT_BYTES) {
    throw executorNetworkPolicyError("EXECUTOR_NETWORK_POLICY_INVALID_CERT");
  }
  return value;
}

/** 校验 NO_PROXY 串：限长且不得含控制字符（防 CRLF 注入）。 */
export function validateNoProxy(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw !== "string" || raw.length > MAX_NO_PROXY_CHARS) {
    throw executorNetworkPolicyError(
      "EXECUTOR_NETWORK_POLICY_INVALID_NO_PROXY",
    );
  }
  const value = raw.trim();
  if (!value) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw executorNetworkPolicyError(
      "EXECUTOR_NETWORK_POLICY_INVALID_NO_PROXY",
    );
  }
  return value;
}

/**
 * 合并全局与执行器策略：`executor` 覆盖 `global`，`undefined` 继承。
 *
 * 敏感字段口径：`proxyUrl` / `noProxy` / `caCert` 在 executor 层显式为 `null`
 * 时表示「显式清空、不继承 global 的代理或 CA」；只有字段缺省（undefined）才
 * 继承。这样可对特定执行器关掉代理直连，而不会悄悄回退到全局出口。
 */
export function resolveEffectivePolicy(
  globalPolicy?: ExecutorNetworkPolicyFields | null,
  executorPolicy?: ExecutorNetworkPolicyFields | null,
  executorId: string | null = null,
): EffectiveExecutorNetworkPolicy {
  const pick = <K extends keyof ExecutorNetworkPolicyFields>(
    key: K,
    fallback: NonNullable<ExecutorNetworkPolicyFields[K]>,
  ): NonNullable<ExecutorNetworkPolicyFields[K]> => {
    const override = executorPolicy?.[key];
    if (override !== undefined) {
      return override === null || override === undefined
        ? (fallback as NonNullable<ExecutorNetworkPolicyFields[K]>)
        : (override as NonNullable<ExecutorNetworkPolicyFields[K]>);
    }
    const base = globalPolicy?.[key];
    return base === undefined || base === null
      ? fallback
      : (base as NonNullable<ExecutorNetworkPolicyFields[K]>);
  };

  // 敏感三字段需要区分 null（显式清空）与 undefined（继承），单独求解。
  const sensitive = <K extends "proxyUrl" | "noProxy" | "caCert">(
    key: K,
  ): string | null => {
    if (executorPolicy && executorPolicy[key] !== undefined) {
      return executorPolicy[key] ?? null;
    }
    return globalPolicy?.[key] ?? null;
  };

  const allowHostsRaw = executorPolicy?.allowHosts ?? globalPolicy?.allowHosts;
  const allowHosts = Array.isArray(allowHostsRaw)
    ? allowHostsRaw.filter((h): h is string => typeof h === "string")
    : [];

  return {
    executorId,
    source: executorPolicy ? "executor" : globalPolicy ? "global" : "default",
    proxyUrl: sensitive("proxyUrl"),
    noProxy: sensitive("noProxy"),
    caCert: sensitive("caCert"),
    caCertPath: null,
    allowHosts,
    denyPrivateNetwork: pick("denyPrivateNetwork", true),
    enabled: pick("enabled", true),
  };
}

/**
 * 生成任务进程的出网环境变量对象。
 *
 * 仅含 `EXECUTOR_PROCESS_ENV_PASSTHROUGH_KEYS` 中的键；读取范围严格限于传入的
 * `effective` 对象，**不读取/不转发 `process.env` 或其它本机变量**。
 * `NODE_EXTRA_CA_CERTS` 只接受证书**文件路径**（由执行器侧先落盘后通过
 * `effective.caCertPath` 或 `options.caCertPath` 传入），绝不把 PEM 文本塞进 env。
 * `enabled=false` 时返回空对象（策略关闭 ⇒ 不注入任何出网变量）。
 */
export function buildExecutorProcessEnv(
  effective: EffectiveExecutorNetworkPolicy | null | undefined,
  options?: { caCertPath?: string | null },
): Partial<Record<ExecutorProcessEnvKey, string>> {
  const env: Partial<Record<ExecutorProcessEnvKey, string>> = {};
  if (!effective || !effective.enabled) return env;

  if (effective.proxyUrl) {
    env.HTTP_PROXY = effective.proxyUrl;
    env.HTTPS_PROXY = effective.proxyUrl;
  }
  if (effective.noProxy) {
    env.NO_PROXY = effective.noProxy;
  }
  const caCertPath = options?.caCertPath ?? effective.caCertPath;
  if (effective.caCert && caCertPath) {
    env.NODE_EXTRA_CA_CERTS = caCertPath;
  }
  return env;
}

/** 实体行 → 读面视图：caCert 恒脱敏，避免完整证书经 API 或日志外泄。 */
export function toExecutorNetworkPolicyView(
  row: ExecutorNetworkPolicy,
): ExecutorNetworkPolicyView {
  return {
    id: row.id,
    scope: row.scope,
    executorId: row.executorId ?? null,
    proxyUrl: row.proxyUrl ?? null,
    noProxy: row.noProxy ?? null,
    caCert: row.caCert ? EXECUTOR_CA_CERT_MASK : null,
    caCertConfigured: Boolean(row.caCert),
    allowHosts: Array.isArray(row.allowHosts) ? row.allowHosts : [],
    denyPrivateNetwork: row.denyPrivateNetwork,
    enabled: row.enabled,
    updatedBy: row.updatedBy ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
