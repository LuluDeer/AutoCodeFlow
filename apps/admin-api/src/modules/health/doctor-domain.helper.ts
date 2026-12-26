import {
  loadModelPriceRows,
  lookupModelPrice,
} from "../cost-attribution/cost-attribution.pricing";
import { parseSecretsKey } from "../../common/utils/secret-crypto.util";
import type { DoctorState } from "./dto/doctor.dto";
import type { DoctorCheckResultPayload } from "./doctor-ai.helper";
import { classifySecretsKeyFormat, sanitizeDoctorText } from "./doctor.util";

const MAX_MISSING_MODELS_DISPLAY = 50;
const MAX_AFFECTED_MCP_SERVERS = 20;

/** 识别 MCP 服务器 `lastError` 中的鉴权失败 / 需重新认证信号。 */
const MCP_AUTH_REQUIRED_ERROR_RE =
  /\b(401|403|unauthorized|forbidden|auth[_\s-]?required|invalid[_\s-]?token|authentication\s+required)\b/i;

export interface LedgerModelRow {
  providerId: string | null;
  model: string | null;
}

export interface GatewayModelRow {
  model: string | null;
}

export interface ModelPriceRow {
  provider: string;
  model: string;
  inputMicroUsdPer1k: string | number;
  outputMicroUsdPer1k: string | number;
  effectiveFrom: Date | string | null;
}

export interface CredentialsSummaryRow {
  activeCount: number | string;
  refreshFailedCount: number | string;
  expiredCount: number | string;
  expiringWithin7dCount: number | string;
}

export interface McpServerDoctorRow {
  id: string;
  name: string;
  enabled: boolean;
  allowPrivateNetwork: boolean;
  status: string;
  lastError: string | null;
  credentialId: string | null;
  boundCredentialFoundId: string | null;
  boundCredentialRevokedAt: Date | string | null;
  boundCredentialRefreshState: string | null;
  boundCredentialExpiresAt: Date | string | null;
}

export interface InfraProbeResults {
  db: { status: "healthy" | "unhealthy"; details?: string };
  redis: { status: "healthy" | "unhealthy"; details?: string };
  queue: {
    status: "healthy" | "degraded" | "unhealthy";
    size?: number;
    details?: string;
  };
  executors: {
    status: "healthy" | "degraded" | "unhealthy";
    onlineCount: number;
    totalCount: number;
    details?: string;
  };
  scheduler: { status: "healthy" | "unhealthy"; details?: string };
  disk: {
    status: "healthy" | "degraded" | "unhealthy";
    usedPercent?: number;
    details?: string;
  };
  memory: {
    status: "healthy" | "degraded" | "unhealthy";
    heapUsedPercent?: number;
    details?: string;
  };
}

function toInt(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function toTimestampMs(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const ms =
    value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

export function evaluateInfraCheck(
  probes: InfraProbeResults,
): DoctorCheckResultPayload {
  const { db, redis, queue, executors, scheduler, disk, memory } = probes;
  const components: Array<{
    name: string;
    status: "healthy" | "degraded" | "unhealthy";
  }> = [
    { name: "database", status: db.status },
    { name: "redis", status: redis.status },
    { name: "queue", status: queue.status },
    { name: "executors", status: executors.status },
    { name: "scheduler", status: scheduler.status },
    { name: "disk", status: disk.status },
    { name: "memory", status: memory.status },
  ];

  const unhealthy = components
    .filter((c) => c.status === "unhealthy")
    .map((c) => c.name);
  const degraded = components
    .filter((c) => c.status === "degraded")
    .map((c) => c.name);

  const onlineRatio =
    executors.totalCount > 0
      ? Math.round((executors.onlineCount / executors.totalCount) * 1_000) /
        1_000
      : null;
  const onlinePct =
    onlineRatio !== null ? `${Math.round(onlineRatio * 100)}%` : "N/A";

  let state: DoctorState = "ok";
  if (unhealthy.length > 0) state = "problem";
  else if (degraded.length > 0) state = "warn";

  const summary =
    state === "ok"
      ? `基础设施健康：DB=${db.status}，Redis=${redis.status}，调度器=${scheduler.status}，执行器在线 ${executors.onlineCount}/${executors.totalCount}（${onlinePct}），队列深度=${queue.size ?? 0}`
      : `基础设施存在异常/降级（unhealthy=${unhealthy.join(",") || "无"}；degraded=${degraded.join(",") || "无"}；执行器在线 ${executors.onlineCount}/${executors.totalCount}）`;

  const remediation =
    state === "problem"
      ? `优先恢复异常基础设施组件（${unhealthy.join(", ")}），核查 DB/Redis 连通性、BullMQ Worker 与在线执行器状态。`
      : state === "warn"
        ? `关注降级组件（${degraded.join(", ")}），检查执行器在线率、队列积压及磁盘/堆内存水位。`
        : undefined;

  return {
    state,
    summary,
    remediation,
    metrics: {
      database: db.status,
      redis: redis.status,
      scheduler: scheduler.status,
      queue: { status: queue.status, size: queue.size ?? 0 },
      executors: {
        status: executors.status,
        onlineCount: executors.onlineCount,
        totalCount: executors.totalCount,
        onlineRatio,
      },
      disk: { status: disk.status, usedPercent: disk.usedPercent ?? null },
      memory: {
        status: memory.status,
        heapUsedPercent: memory.heapUsedPercent ?? null,
      },
      unhealthyComponents: unhealthy,
      degradedComponents: degraded,
    },
  };
}

export function evaluatePricingCoverageCheck(input: {
  ledgerRows: readonly LedgerModelRow[];
  gatewayRows: readonly GatewayModelRow[];
  priceRows: readonly ModelPriceRow[];
}): DoctorCheckResultPayload {
  const { ledgerRows, gatewayRows, priceRows } = input;
  const priceBook = loadModelPriceRows(priceRows);

  const qualifiedModels = new Set<string>();
  const bareModelsFromQualified = new Set<string>();
  for (const row of ledgerRows) {
    const model = (row.model ?? "").trim();
    const providerId = (row.providerId ?? "").trim();
    if (!model) continue;
    if (model.includes("/")) {
      qualifiedModels.add(model);
      bareModelsFromQualified.add(model.slice(model.indexOf("/") + 1));
    } else if (providerId) {
      qualifiedModels.add(`${providerId}/${model}`);
      bareModelsFromQualified.add(model);
    } else {
      qualifiedModels.add(model);
    }
  }

  const activeSet = new Set<string>(qualifiedModels);
  for (const row of gatewayRows) {
    const model = (row.model ?? "").trim();
    if (!model) continue;
    if (!model.includes("/") && bareModelsFromQualified.has(model)) continue;
    activeSet.add(model);
  }

  const activeModels = [...activeSet].sort();
  const missingModels = activeModels.filter(
    (candidate) => !lookupModelPrice(priceBook, candidate),
  );
  const pricedModelCount = activeModels.length - missingModels.length;
  const coverageRatio =
    activeModels.length > 0
      ? Math.round((pricedModelCount / activeModels.length) * 1_000) / 1_000
      : 1;

  let state: DoctorState;
  let summary: string;
  let remediation: string | undefined;

  if (activeModels.length === 0) {
    state = "ok";
    summary = `近 7 天无活跃模型调用（model_prices 已登记 ${priceRows.length} 条单价）`;
  } else if (missingModels.length === 0) {
    state = "ok";
    summary = `近 7 天 ${activeModels.length} 个活跃模型全部已覆盖单价（覆盖率 100%）`;
  } else if (pricedModelCount === 0) {
    state = "problem";
    summary = `近 7 天全部 ${activeModels.length} 个活跃模型均缺失单价（静默零计费）：${missingModels.slice(0, 5).join(", ")}${missingModels.length > 5 ? " 等" : ""}`;
    remediation =
      "尽快在 LLM 网关单价表（model_prices）补录缺失模型的输入/输出单价，避免预算上限与成本归因失效。";
  } else {
    state = "warn";
    summary = `近 7 天 ${missingModels.length}/${activeModels.length} 个活跃模型缺失单价（覆盖率 ${Math.round(coverageRatio * 100)}%）：${missingModels.slice(0, 5).join(", ")}${missingModels.length > 5 ? " 等" : ""}`;
    remediation = "在 model_prices 中补充上述模型单价，消灭静默漏计费盲区。";
  }

  return {
    state,
    summary,
    remediation,
    metrics: {
      windowDays: 7,
      priceEntriesCount: priceRows.length,
      activeModelCount: activeModels.length,
      pricedModelCount,
      missingModelCount: missingModels.length,
      coverageRatio,
      missingModels: missingModels.slice(0, MAX_MISSING_MODELS_DISPLAY),
      missingModelsTruncated: missingModels.length > MAX_MISSING_MODELS_DISPLAY,
    },
  };
}

export function evaluateCredentialsCheck(
  row?: CredentialsSummaryRow,
): DoctorCheckResultPayload {
  const activeCount = toInt(row?.activeCount);
  const refreshFailedCount = toInt(row?.refreshFailedCount);
  const expiredCount = toInt(row?.expiredCount);
  const expiringWithin7dCount = toInt(row?.expiringWithin7dCount);

  let state: DoctorState;
  let summary: string;
  let remediation: string | undefined;

  if (refreshFailedCount > 0) {
    state = "problem";
    summary = `活跃凭据 ${activeCount} 条中存在 ${refreshFailedCount} 条刷新失败（refreshState=failed），已过期 ${expiredCount} 条，7 天内到期 ${expiringWithin7dCount} 条`;
    remediation =
      "请通知对应凭据属主重新授权/轮换 refreshState=failed 的凭据，避免关联 MCP 或任务调用失败。";
  } else if (expiredCount > 0 || expiringWithin7dCount > 0) {
    state = "warn";
    summary = `活跃凭据 ${activeCount} 条中存在已过期 ${expiredCount} 条、7 天内即将到期 ${expiringWithin7dCount} 条（刷新失败 0 条）`;
    remediation =
      "提前轮换即将到期或已过期的用户凭据（可查阅 GET /api/user-credentials/expiring）。";
  } else {
    state = "ok";
    summary = `活跃凭据 ${activeCount} 条状态健康：刷新失败 0 条，7 天内到期 0 条`;
  }

  return {
    state,
    summary,
    remediation,
    metrics: {
      windowDays: 7,
      activeCount,
      refreshFailedCount,
      expiredCount,
      expiringWithin7dCount,
    },
  };
}

export function evaluateMcpCheck(
  now: Date,
  rows: readonly McpServerDoctorRow[],
): DoctorCheckResultPayload {
  const nowMs = now.getTime();
  const totalCount = rows.length;
  let enabledCount = 0;
  let disabledCount = 0;
  let connectedCount = 0;
  let disconnectedCount = 0;
  let connectingCount = 0;
  let errorCount = 0;
  let authRequiredCount = 0;
  let unhealthyEnabledCount = 0;

  const affectedServers: Array<{
    name: string;
    status: string;
    authRequired: boolean;
  }> = [];

  for (const row of rows) {
    if (!row.enabled) {
      disabledCount += 1;
      continue;
    }
    enabledCount += 1;

    const credExpiresMs = toTimestampMs(row.boundCredentialExpiresAt);
    const boundCredentialInvalid =
      Boolean(row.credentialId) &&
      (!row.boundCredentialFoundId ||
        row.boundCredentialRevokedAt !== null ||
        row.boundCredentialRefreshState === "failed" ||
        (credExpiresMs !== null && credExpiresMs <= nowMs));

    const statusLower = (row.status ?? "").trim().toLowerCase();
    const authRequired =
      statusLower === "auth_required" ||
      boundCredentialInvalid ||
      MCP_AUTH_REQUIRED_ERROR_RE.test(row.lastError ?? "");

    if (authRequired) authRequiredCount += 1;
    if (statusLower === "disconnected") disconnectedCount += 1;
    else if (statusLower === "connecting") connectingCount += 1;
    else if (statusLower === "error") errorCount += 1;
    else if (statusLower === "connected" && !authRequired) connectedCount += 1;

    if (statusLower !== "connected" || authRequired) {
      unhealthyEnabledCount += 1;
      if (affectedServers.length < MAX_AFFECTED_MCP_SERVERS) {
        affectedServers.push({
          name: sanitizeDoctorText(row.name, 64),
          status: statusLower || "unknown",
          authRequired,
        });
      }
    }
  }

  let state: DoctorState;
  let summary: string;
  let remediation: string | undefined;

  if (enabledCount === 0) {
    state = "ok";
    summary =
      totalCount === 0
        ? "未登记外部 MCP Server"
        : `已登记 ${totalCount} 个 MCP Server，当前均处于停用状态`;
  } else if (errorCount > 0 || authRequiredCount > 0) {
    state = "problem";
    summary = `已启用 ${enabledCount} 个 MCP Server 中有 ${unhealthyEnabledCount} 个不可用（异常 error=${errorCount}，需认证 authRequired=${authRequiredCount}，断连 disconnected=${disconnectedCount}）`;
    remediation =
      "检查异常或 authRequired 的 MCP Server 凭据/Token 授权与网络可达性，并重新执行握手连接。";
  } else if (disconnectedCount > 0 || connectingCount > 0) {
    state = "warn";
    summary = `已启用 ${enabledCount} 个 MCP Server 中有 ${unhealthyEnabledCount} 个未就绪（断连 disconnected=${disconnectedCount}，连接中 connecting=${connectingCount}，已连接 ${connectedCount}）`;
    remediation =
      "对处于 disconnected 状态的 MCP Server 触发一次连接握手以刷新工具缓存。";
  } else {
    state = "ok";
    summary = `全部 ${enabledCount} 个已启用 MCP Server 均已连接且认证有效`;
  }

  return {
    state,
    summary,
    remediation,
    metrics: {
      totalCount,
      enabledCount,
      disabledCount,
      connectedCount,
      disconnectedCount,
      connectingCount,
      errorCount,
      authRequiredCount,
      unhealthyEnabledCount,
      affectedServers,
    },
  };
}

export function evaluateEncryptionCheck(
  rawSecretsKey: string | null | undefined,
): DoctorCheckResultPayload {
  const rawKey = (rawSecretsKey ?? "").trim();
  const keyFormat = classifySecretsKeyFormat(rawKey);

  if (!rawKey) {
    return {
      state: "problem",
      summary:
        "未配置 SEC_SECRETS_KEY，密钥与用户凭据处于明文落库降级风险（SEC-02 degraded mode）",
      remediation:
        "请生成 32 字节随机密钥（例如 openssl rand -hex 32）并配置环境变量 SEC_SECRETS_KEY 后重启控制面。",
      metrics: {
        configured: false,
        mode: "degraded_plaintext",
        keyFormat: "none",
      },
    };
  }

  parseSecretsKey(rawKey);

  return {
    state: "ok",
    summary: `静态加密主密钥 SEC_SECRETS_KEY 已配置（AES-256-GCM，格式=${keyFormat}）`,
    metrics: {
      configured: true,
      mode: "aes_256_gcm",
      keyFormat,
    },
  };
}
