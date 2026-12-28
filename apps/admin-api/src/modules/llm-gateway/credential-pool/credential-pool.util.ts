// ALLOW: Wave 44–58 功能与测试集中本文件（selectPoolKey@L643 函数体 378 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { createHash } from "node:crypto";
import { isIP } from "node:net";

import { isLoopbackHostname } from "../../../common/utils/address-category.util";
import {
  classifyAddressRisk,
  isMetadataAddress,
} from "../../../common/utils/safe-http.util";
import {
  MAX_POOL_BASE_URL_LENGTH,
  type LlmPoolAccountTier,
  type LlmPoolCircuitState,
  type LlmPoolRoutingStrategy,
} from "./entities/llm-provider-pool-key.entity";

/** 跳过候选凭据的结构化原因码（与 FE/BE 契约逐字对齐，不含任何密钥）。 */
export const LLM_POOL_SKIP_REASON_CODES = [
  "disabled",
  "circuit_open",
  "excluded_or_down",
  "rpm_exceeded",
  "tpm_exceeded",
  "daily_budget_exceeded",
] as const;

export type LlmPoolSkipReasonCode = (typeof LLM_POOL_SKIP_REASON_CODES)[number];

/** 凭据脱敏结果：只含安全展示掩码与 16 位 SHA-256 指纹，绝不回显中间明文。 */
export interface MaskedProviderApiKey {
  keyMask: string;
  keySha256Prefix: string;
  keyFingerprint: string;
}

/** Base URL 校验结果（失败原因绝不回显原始 URL 或内嵌凭据）。 */
export type BaseUrlValidationResult =
  | { valid: true; normalizedUrl: string | null }
  | { valid: false; reason: string };

/** 单把凭据的实时内存利用率快照（按 60s 滑窗 RPM/TPM + UTC 当日消耗统计）。 */
export interface PoolKeyRuntimeStats {
  rpmUsed: number;
  tpmUsed: number;
  dailySpentMicroUsd: number;
  /** 可选 UTC 日期键 `YYYY-MM-DD`。 */
  dayKey?: string;
  /** 可选累计调度次数（供 `weighted_round_robin` 在有实测流量时做加权公平排班）。 */
  dispatchCount?: number;
}

/** 参与纯函数路由决策的凭据元数据（有意不含 `encryptedApiKey`，从类型层面杜绝泄密）。 */
export interface PoolKeyCandidateInput {
  id: string;
  providerId: string;
  label: string;
  accountTier: LlmPoolAccountTier;
  keyMask: string;
  keySha256Prefix: string;
  baseUrlOverride: string | null;
  weight: number;
  priority: number;
  rpmLimit: number;
  tpmLimit: number;
  dailyBudgetMicroUsd: number | null;
  enabled: boolean;
  circuitState: LlmPoolCircuitState;
  cooldownUntil: Date | string | null;
  consecutiveFailures: number;
  lastErrorCode: string | null;
}

export interface SelectPoolKeyOptions {
  providerId: string;
  strategy?: LlmPoolRoutingStrategy;
  stickyKey?: string | null;
  estimatedTokens?: number;
  excludeKeyIds?: readonly string[];
  now?: Date | number;
  /** `weighted_round_robin` 的无状态轮转游标（默认 0）。 */
  roundRobinCounter?: number;
}

export interface SelectedPoolCandidate {
  id: string;
  providerId: string;
  label: string;
  accountTier: LlmPoolAccountTier;
  keyMask: string;
  keyFingerprint: string;
  baseUrlOverride: string | null;
  weight: number;
  priority: number;
  effectiveCircuitState: LlmPoolCircuitState;
  rpmUsed: number;
  rpmLimit: number;
  tpmUsed: number;
  tpmLimit: number;
  utilizationScore: number;
  rank: number;
  selectionReason: string;
}

export interface SkippedPoolKeyReason {
  id: string;
  label: string;
  keyMask: string;
  keyFingerprint: string;
  accountTier: LlmPoolAccountTier;
  reasonCode: LlmPoolSkipReasonCode;
  reasonDetail: string;
  cooldownUntil: string | null;
}

export interface PoolSelectionResult {
  providerId: string;
  strategy: LlmPoolRoutingStrategy;
  stickyKeyHash: string | null;
  estimatedTokens: number;
  selectedKey: SelectedPoolCandidate | null;
  cacheAffinityPreserved: boolean;
  affinityPreferredKeyId: string | null;
  fallbackOrder: SelectedPoolCandidate[];
  skippedReasons: SkippedPoolKeyReason[];
  exhausted: boolean;
  decisionSummary: string;
  evaluatedAt: string;
}

export interface EffectiveCircuitResolution {
  effectiveCircuitState: LlmPoolCircuitState;
  inCooldown: boolean;
  cooldownUntilIso: string | null;
}

const KNOWN_KEY_PREFIX_RE = /^([A-Za-z]{2,4}[-_])/;
const CONTROL_OR_WHITESPACE_RE = /[\u0000-\u0020\u007f]/;
const PROVIDER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

/** 云厂商元数据域名黑名单（恒拒，不受 allowPrivateNetwork 放宽）。 */
const CLOUD_METADATA_HOSTNAMES: ReadonlySet<string> = new Set([
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "metadata.azure.internal",
  "metadata.packet.net",
  "metadata.platformequinix.com",
  "instance-data",
  "instance-data.ec2.internal",
]);

/** 常见云元数据 IPv4/IPv6 字面量兜底表（配合 `isMetadataAddress` 覆盖全栈）。 */
const EXTRA_CLOUD_METADATA_IPS: ReadonlySet<string> = new Set([
  "169.254.169.254",
  "169.254.170.2",
  "100.100.100.200",
  "fd00:ec2::254",
]);

/** 返回当前 UTC 自然日键（`YYYY-MM-DD`）。 */
export function getUtcDayKey(now: Date | number = Date.now()): string {
  const date = now instanceof Date ? now : new Date(now);
  return date.toISOString().slice(0, 10);
}

/** 规范化并校验 `providerId` 格式（非空、≤80 字符、安全标识符字符集）。 */
export function isValidProviderId(providerId: string): boolean {
  const trimmed = providerId.trim();
  return PROVIDER_ID_RE.test(trimmed);
}

/**
 * 脱敏 Provider API Key 并生成 16 位 SHA-256 指纹。
 *
 * 规则：
 *  - 绝不回显中间明文；短密钥（≤6 字符）完全隐藏为 `***`；
 *  - 常见前缀（如 `sk-` / `gsk_` / `xai-` / `hf_`）且总长 ≥ prefix + 8 时输出
 *    `${prefix}***${last4}`（如 `sk-***9a2f`）；
 *  - 其余长度 ≥ 12 时输出 `${first3}***${last4}`，长度 11 输出 `***${last4}`，
 *    长度 7..10 仅保留末 2 位 `***${last2}`；
 *  - 输出长度恒 ≤ 32 字符，安全适配 `key_mask varchar(32)`。
 */
export function maskProviderApiKey(rawKey: string): MaskedProviderApiKey {
  if (typeof rawKey !== "string") {
    throw new Error("API Key 必须为非空字符串");
  }
  const trimmed = rawKey.trim();
  if (trimmed.length === 0) {
    throw new Error("API Key 不能为空");
  }
  if (CONTROL_OR_WHITESPACE_RE.test(trimmed)) {
    throw new Error("API Key 不能包含空白或控制字符");
  }

  const sha256Prefix = createHash("sha256")
    .update(trimmed, "utf8")
    .digest("hex")
    .slice(0, 16);

  let keyMask: string;
  if (trimmed.length <= 6) {
    keyMask = "***";
  } else if (trimmed.length <= 10) {
    keyMask = `***${trimmed.slice(-2)}`;
  } else {
    const last4 = trimmed.slice(-4);
    const prefixMatch = KNOWN_KEY_PREFIX_RE.exec(trimmed);
    if (prefixMatch && trimmed.length >= prefixMatch[1].length + 8) {
      keyMask = `${prefixMatch[1]}***${last4}`;
    } else if (trimmed.length >= 12) {
      keyMask = `${trimmed.slice(0, 3)}***${last4}`;
    } else {
      keyMask = `***${last4}`;
    }
  }

  if (keyMask.length > 32) {
    keyMask = keyMask.slice(0, 32);
  }

  return {
    keyMask,
    keySha256Prefix: sha256Prefix,
    keyFingerprint: sha256Prefix,
  };
}

/**
 * 识别疑似脱敏占位串（防止前端把读接口返回的 `sk-***9a2f` 或 `******` 误当作新密钥提交覆盖）。
 */
export function looksLikeMaskedApiKey(rawKey: string): boolean {
  const trimmed = rawKey.trim();
  if (!trimmed) return false;
  if (trimmed === "******" || trimmed === "***") return true;
  return /^[A-Za-z0-9_-]{0,12}\*{3,}[A-Za-z0-9_-]{0,8}$/.test(trimmed);
}

/**
 * 规范化主机名（去 IPv6 方括号、末尾点号、转小写；提取 IPv4-mapped IPv6 内嵌 IPv4）。
 */
function normalizeHostForSsrf(rawHost: string): string {
  const cleaned = rawHost
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  return cleaned;
}

/** 提取 IPv4-mapped IPv6（如 `::ffff:169.254.169.254` 或 `::ffff:a9fe:a9fe`）中的点分十进制 IPv4。 */
function extractMappedIpv4(host: string): string | null {
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(host);
  if (dotted) return dotted[1];
  const hexForm = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
  if (hexForm) {
    const hi = parseInt(hexForm[1], 16);
    const lo = parseInt(hexForm[2], 16);
    if (hi <= 0xffff && lo <= 0xffff) {
      return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    }
  }
  return null;
}

/** 校验主机是否为云元数据目标（恒拒）。 */
function isCloudMetadataHost(normalizedHost: string): boolean {
  if (!normalizedHost) return true;
  if (isMetadataAddress(normalizedHost)) return true;
  if (CLOUD_METADATA_HOSTNAMES.has(normalizedHost)) return true;
  if (normalizedHost.endsWith(".metadata.google.internal")) return true;
  if (EXTRA_CLOUD_METADATA_IPS.has(normalizedHost)) return true;

  const mappedV4 = extractMappedIpv4(normalizedHost);
  if (mappedV4) {
    if (isMetadataAddress(mappedV4) || EXTRA_CLOUD_METADATA_IPS.has(mappedV4)) {
      return true;
    }
  }
  return false;
}

/**
 * 校验 `baseUrlOverride`（纯函数）：
 *  - 允许 `null` / `undefined` / 空串 → 归一化为 `null`；
 *  - 仅允许 `http:` / `https:`；
 *  - 严禁 URL 内嵌用户名/密码（`user:pass@host`）或查询串/片段；
 *  - 恒拒云元数据地址/域名（169.254.169.254、100.100.100.200、fd00:ec2::254、
 *    metadata.google.internal 等）、回环地址（localhost / 127.0.0.0/8 / ::1）、
 *    链路本地（169.254/16 / fe80::/10）、未指定/组播/保留网段；
 *  - 默认拒绝内网私网地址（10/8、172.16/12、192.168/16、100.64/10、fc00::/7），
 *    仅在显式 `allowPrivateNetwork: true` 时放行私网自托管模型网关。
 */
export function validateBaseUrlOverride(
  rawUrl: string | null | undefined,
  options?: { allowPrivateNetwork?: boolean },
): BaseUrlValidationResult {
  if (rawUrl === null || rawUrl === undefined) {
    return { valid: true, normalizedUrl: null };
  }
  if (typeof rawUrl !== "string") {
    return { valid: false, reason: "baseUrlOverride 必须为字符串或 null" };
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return { valid: true, normalizedUrl: null };
  }
  if (trimmed.length > MAX_POOL_BASE_URL_LENGTH) {
    return {
      valid: false,
      reason: `baseUrlOverride 长度不能超过 ${MAX_POOL_BASE_URL_LENGTH} 字符`,
    };
  }
  if (CONTROL_OR_WHITESPACE_RE.test(trimmed)) {
    return {
      valid: false,
      reason: "baseUrlOverride 不能包含空白或控制字符",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      reason: "baseUrlOverride 必须是合法的 http(s) URL",
    };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      valid: false,
      reason: "baseUrlOverride 仅允许 http:// 或 https:// 协议",
    };
  }

  const authorityPortion = trimmed
    .slice(parsed.protocol.length + 2)
    .split(/[/?#]/, 1)[0];
  if (
    parsed.username ||
    parsed.password ||
    (authorityPortion && authorityPortion.includes("@"))
  ) {
    return {
      valid: false,
      reason: "baseUrlOverride 不允许内嵌用户名或密码凭据",
    };
  }

  if (parsed.search || parsed.hash) {
    return {
      valid: false,
      reason: "baseUrlOverride 不允许携带查询参数或 URL 片段",
    };
  }

  const host = normalizeHostForSsrf(parsed.hostname);
  if (!host) {
    return { valid: false, reason: "baseUrlOverride 缺少合法主机名" };
  }

  if (isCloudMetadataHost(host)) {
    return {
      valid: false,
      reason: "baseUrlOverride 命中云元数据 SSRF 禁令，已拒绝",
    };
  }

  if (isLoopbackHostname(host)) {
    return {
      valid: false,
      reason: "baseUrlOverride 不允许指向回环主机（localhost）",
    };
  }

  const allowPrivateNetwork = options?.allowPrivateNetwork === true;
  const candidateIps = [host];
  const mappedV4 = extractMappedIpv4(host);
  if (mappedV4) candidateIps.push(mappedV4);

  for (const ip of candidateIps) {
    if (isIP(ip) === 0) continue;
    const risk = classifyAddressRisk(ip);
    if (risk === "loopback") {
      return {
        valid: false,
        reason: "baseUrlOverride 不允许指向回环地址（SSRF 防护）",
      };
    }
    if (
      risk === "link-local" ||
      risk === "unspecified" ||
      risk === "multicast" ||
      risk === "reserved"
    ) {
      return {
        valid: false,
        reason: `baseUrlOverride 命中禁止地址段（${risk}），已拒绝`,
      };
    }
    if (
      !allowPrivateNetwork &&
      (risk === "private-lan" || risk === "restricted")
    ) {
      return {
        valid: false,
        reason: `baseUrlOverride 默认禁止内网/受限网段（${risk}）`,
      };
    }
  }

  // 归一化输出（去除路径末尾多余斜杠，保证存储整洁）
  const normalizedPath = parsed.pathname.replace(/\/+$/, "");
  const normalizedUrl = `${parsed.protocol}//${parsed.host.toLowerCase()}${normalizedPath}`;
  if (normalizedUrl.length > MAX_POOL_BASE_URL_LENGTH) {
    return {
      valid: false,
      reason: `baseUrlOverride 长度不能超过 ${MAX_POOL_BASE_URL_LENGTH} 字符`,
    };
  }
  return { valid: true, normalizedUrl };
}

/** 计算百分比利用率（保留 1 位小数，limit <= 0 时按 100 兜底防除零）。 */
export function computeUtilizationPct(used: number, limit: number): number {
  const safeUsed = Number.isFinite(used) && used > 0 ? used : 0;
  const safeLimit = Number.isFinite(limit) && limit > 0 ? limit : 0;
  if (safeLimit === 0) return safeUsed > 0 ? 100 : 0;
  return Math.round((safeUsed / safeLimit) * 1000) / 10;
}

/** 将 `Date | string | null | undefined` 解析为毫秒时间戳。 */
function toTimestampMs(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/**
 * 计算单把凭据在 `nowMs` 时刻的实时熔断态：
 *  - `open` 且 `cooldownUntil > now` → `open`（冷却中，fail-closed 跳过）；
 *  - `open` 且 `cooldownUntil <= now` → 自动转为 `half_open`（允许探测恢复）；
 *  - `open` 且 `cooldownUntil === null` → `open`（无自动到期，需人工重置）。
 */
export function resolveEffectiveCircuitState(
  key: Pick<PoolKeyCandidateInput, "circuitState" | "cooldownUntil">,
  nowMs: number,
): EffectiveCircuitResolution {
  const cooldownMs = toTimestampMs(key.cooldownUntil);
  const cooldownUntilIso =
    cooldownMs !== null ? new Date(cooldownMs).toISOString() : null;

  if (key.circuitState === "open") {
    if (cooldownMs === null || cooldownMs > nowMs) {
      return {
        effectiveCircuitState: "open",
        inCooldown: true,
        cooldownUntilIso,
      };
    }
    return {
      effectiveCircuitState: "half_open",
      inCooldown: false,
      cooldownUntilIso,
    };
  }

  return {
    effectiveCircuitState: key.circuitState,
    inCooldown: false,
    cooldownUntilIso,
  };
}

function readRuntimeStats(
  runtimeStats:
    | ReadonlyMap<string, PoolKeyRuntimeStats>
    | Readonly<Record<string, PoolKeyRuntimeStats>>
    | null
    | undefined,
  keyId: string,
  todayKey: string,
): {
  rpmUsed: number;
  tpmUsed: number;
  dailySpentMicroUsd: number;
  dispatchCount: number;
} {
  const raw =
    runtimeStats instanceof Map
      ? runtimeStats.get(keyId)
      : runtimeStats
        ? (runtimeStats as Record<string, PoolKeyRuntimeStats | undefined>)[
            keyId
          ]
        : undefined;
  if (!raw) {
    return { rpmUsed: 0, tpmUsed: 0, dailySpentMicroUsd: 0, dispatchCount: 0 };
  }
  const dayMatch = !raw.dayKey || raw.dayKey === todayKey;
  return {
    rpmUsed: Math.max(
      0,
      Number.isFinite(raw.rpmUsed) ? Math.trunc(raw.rpmUsed) : 0,
    ),
    tpmUsed: Math.max(
      0,
      Number.isFinite(raw.tpmUsed) ? Math.trunc(raw.tpmUsed) : 0,
    ),
    dailySpentMicroUsd: dayMatch
      ? Math.max(
          0,
          Number.isFinite(raw.dailySpentMicroUsd)
            ? Math.trunc(raw.dailySpentMicroUsd)
            : 0,
        )
      : 0,
    dispatchCount: Math.max(
      0,
      Number.isFinite(raw.dispatchCount ?? 0)
        ? Math.trunc(raw.dispatchCount ?? 0)
        : 0,
    ),
  };
}

/**
 * 确定性加权 Rendezvous Hash（HRW）得分：
 *  - 使用 SHA-256(`${providerId}:${stickyKey}:${keyId}`) 派生 `(0, 1)` 均匀数 `u`；
 *  - 返回 `weight / (-Math.log(u))`，高权重按精确概率 `w_i / sum(w)` 胜出，
 *    同时在单把 Key 下线/熔断时保证最小扰动（保留其他会话的 KV-Cache 亲和）。
 */
export function computeWeightedHrwScore(
  providerId: string,
  stickyKey: string,
  keyId: string,
  weight: number,
): number {
  const digest = createHash("sha256")
    .update(`${providerId}:${stickyKey}:${keyId}`, "utf8")
    .digest();
  // 取前 53 位组成严格落在 (0, 1) 的双精度浮点，避免 log(0) 或 log(1)=0
  const hi = digest.readUInt32BE(0);
  const lo = digest.readUInt32BE(4) >>> 11; // 21 bits
  const int53 = hi * 2_097_152 + lo; // 0 .. 2^53 - 1
  const u = (int53 + 1) / (9_007_199_254_740_992 + 1); // strictly in (0, 1)
  const safeWeight = Math.max(1, Number.isFinite(weight) ? weight : 1);
  return safeWeight / -Math.log(u);
}

/** 对 `stickyKey` 做单向 16 位 hex 摘要（用于模拟响应与排障，不回显潜在敏感会话键原文）。 */
export function hashStickyKey(providerId: string, stickyKey: string): string {
  return createHash("sha256")
    .update(`${providerId}:${stickyKey}`, "utf8")
    .digest("hex")
    .slice(0, 16);
}

interface EvaluatedCandidate {
  key: PoolKeyCandidateInput;
  effectiveCircuitState: LlmPoolCircuitState;
  rpmUsed: number;
  tpmUsed: number;
  dailySpentMicroUsd: number;
  dispatchCount: number;
  rpmRatio: number;
  tpmRatio: number;
  combinedRatio: number;
  utilizationScore: number;
}

function compareCanonicalOrder(
  a: Pick<PoolKeyCandidateInput, "priority" | "weight" | "id">,
  b: Pick<PoolKeyCandidateInput, "priority" | "weight" | "id">,
): number {
  if (a.priority !== b.priority) return a.priority - b.priority;
  if (a.weight !== b.weight) return b.weight - a.weight;
  return a.id.localeCompare(b.id);
}

function circuitRank(state: LlmPoolCircuitState): number {
  return state === "closed" ? 0 : 1;
}

function toSelectedCandidate(
  ev: EvaluatedCandidate,
  rank: number,
  selectionReason: string,
): SelectedPoolCandidate {
  return {
    id: ev.key.id,
    providerId: ev.key.providerId,
    label: ev.key.label,
    accountTier: ev.key.accountTier,
    keyMask: ev.key.keyMask,
    keyFingerprint: ev.key.keySha256Prefix,
    baseUrlOverride: ev.key.baseUrlOverride,
    weight: ev.key.weight,
    priority: ev.key.priority,
    effectiveCircuitState: ev.effectiveCircuitState,
    rpmUsed: ev.rpmUsed,
    rpmLimit: ev.key.rpmLimit,
    tpmUsed: ev.tpmUsed,
    tpmLimit: ev.key.tpmLimit,
    utilizationScore: ev.utilizationScore,
    rank,
    selectionReason,
  };
}

/**
 * 纯函数多凭据池路由与 KV-Cache 粘性亲和引擎。
 *
 * 严格 fail-closed 过滤顺序：
 *  1. `excludeKeyIds` 显式排除 / 模拟故障；
 *  2. `enabled === false` 已停用；
 *  3. `effectiveCircuitState === "open"` 熔断冷却期内；
 *  4. `rpmUsed >= rpmLimit` RPM 配额饱和；
 *  5. `tpmUsed >= tpmLimit` 或 `tpmUsed + estimatedTokens > tpmLimit` TPM 配额饱和；
 *  6. `dailyBudgetMicroUsd !== null && dailySpentMicroUsd >= dailyBudgetMicroUsd` 日预算耗尽。
 *
 * 支持策略：
 *  - `sticky_cache_affinity`：对 `(providerId, stickyKey)` 做加权 Rendezvous 一致哈希，
 *    优先命中热 Key 保留上游 Prompt/KV-Cache；若目标 Key 冷却/饱和则按 HRW 顺序故障切换；
 *  - `least_utilized`：优先选择 `(rpmUsed/rpmLimit) + (tpmUsed/tpmLimit)` 最低的健康 Key；
 *  - `priority_failover`：按 `priority ASC`（越小越优先）→ `weight DESC` 排序；
 *  - `weighted_round_robin`：有实时调度计数时按加权公平队列 `(dispatchCount+1)/weight` 排班，
 *    无计数时按 `roundRobinCounter` 落入累计权重槽位并循环排定备选链。
 */
export function selectPoolKey(
  keys: readonly PoolKeyCandidateInput[],
  runtimeStats:
    | ReadonlyMap<string, PoolKeyRuntimeStats>
    | Readonly<Record<string, PoolKeyRuntimeStats>>,
  options: SelectPoolKeyOptions,
): PoolSelectionResult {
  const providerId = options.providerId.trim();
  const strategy: LlmPoolRoutingStrategy =
    options.strategy ?? "sticky_cache_affinity";
  const nowMs =
    options.now instanceof Date
      ? options.now.getTime()
      : typeof options.now === "number" && Number.isFinite(options.now)
        ? options.now
        : Date.now();
  const evaluatedAt = new Date(nowMs).toISOString();
  const todayKey = getUtcDayKey(nowMs);
  const estimatedTokens = Math.max(
    0,
    Number.isFinite(options.estimatedTokens ?? 0)
      ? Math.trunc(options.estimatedTokens ?? 0)
      : 0,
  );
  const trimmedSticky =
    typeof options.stickyKey === "string" ? options.stickyKey.trim() : "";
  const stickyKeyHash =
    trimmedSticky.length > 0 ? hashStickyKey(providerId, trimmedSticky) : null;
  const excludeSet = new Set(
    (options.excludeKeyIds ?? []).map((id) => id.trim()).filter(Boolean),
  );
  const roundRobinCounter =
    typeof options.roundRobinCounter === "number" &&
    Number.isFinite(options.roundRobinCounter)
      ? Math.trunc(options.roundRobinCounter)
      : 0;

  // 仅评估目标 providerId 下的凭据，并按规范顺序预排以保证跨进程确定性
  const providerKeys = keys
    .filter((k) => k.providerId === providerId)
    .sort(compareCanonicalOrder);

  const eligible: EvaluatedCandidate[] = [];
  const skippedReasons: SkippedPoolKeyReason[] = [];

  for (const key of providerKeys) {
    const circuit = resolveEffectiveCircuitState(key, nowMs);
    const stats = readRuntimeStats(runtimeStats, key.id, todayKey);
    const pushSkip = (
      reasonCode: LlmPoolSkipReasonCode,
      reasonDetail: string,
    ) => {
      skippedReasons.push({
        id: key.id,
        label: key.label,
        keyMask: key.keyMask,
        keyFingerprint: key.keySha256Prefix,
        accountTier: key.accountTier,
        reasonCode,
        reasonDetail,
        cooldownUntil: circuit.cooldownUntilIso,
      });
    };

    if (excludeSet.has(key.id)) {
      pushSkip(
        "excluded_or_down",
        "Key excluded or marked simulated-down for this routing decision",
      );
      continue;
    }

    if (!key.enabled) {
      pushSkip("disabled", "Key is administratively disabled");
      continue;
    }

    if (circuit.effectiveCircuitState === "open") {
      pushSkip(
        "circuit_open",
        circuit.cooldownUntilIso
          ? `Circuit breaker open until ${circuit.cooldownUntilIso}`
          : "Circuit breaker open (manual reset required)",
      );
      continue;
    }

    const safeRpmLimit = Math.max(1, key.rpmLimit);
    const safeTpmLimit = Math.max(1, key.tpmLimit);

    if (stats.rpmUsed >= safeRpmLimit) {
      pushSkip(
        "rpm_exceeded",
        `RPM limit saturated (${stats.rpmUsed}/${safeRpmLimit})`,
      );
      continue;
    }

    if (
      stats.tpmUsed >= safeTpmLimit ||
      (estimatedTokens > 0 && stats.tpmUsed + estimatedTokens > safeTpmLimit)
    ) {
      pushSkip(
        "tpm_exceeded",
        estimatedTokens > 0
          ? `TPM limit would be exceeded (${stats.tpmUsed} + ${estimatedTokens} > ${safeTpmLimit})`
          : `TPM limit saturated (${stats.tpmUsed}/${safeTpmLimit})`,
      );
      continue;
    }

    if (
      key.dailyBudgetMicroUsd !== null &&
      stats.dailySpentMicroUsd >= key.dailyBudgetMicroUsd
    ) {
      pushSkip(
        "daily_budget_exceeded",
        `Daily micro-USD budget exhausted (${stats.dailySpentMicroUsd}/${key.dailyBudgetMicroUsd})`,
      );
      continue;
    }

    const rpmRatio = stats.rpmUsed / safeRpmLimit;
    const tpmRatio = (stats.tpmUsed + estimatedTokens) / safeTpmLimit;
    const combinedRatio = rpmRatio + tpmRatio;
    const utilizationScore = Math.round((combinedRatio / 2) * 10_000) / 10_000;

    eligible.push({
      key,
      effectiveCircuitState: circuit.effectiveCircuitState,
      rpmUsed: stats.rpmUsed,
      tpmUsed: stats.tpmUsed,
      dailySpentMicroUsd: stats.dailySpentMicroUsd,
      dispatchCount: stats.dispatchCount,
      rpmRatio,
      tpmRatio,
      combinedRatio,
      utilizationScore,
    });
  }

  // 计算 sticky_cache_affinity 的理想亲和目标 Key（覆盖同 Provider 下已启用的 Key；若全禁用则取全部）
  let affinityPreferredKeyId: string | null = null;
  if (
    strategy === "sticky_cache_affinity" &&
    trimmedSticky.length > 0 &&
    providerKeys.length > 0
  ) {
    const affinityUniverse = providerKeys.some((k) => k.enabled)
      ? providerKeys.filter((k) => k.enabled)
      : providerKeys;
    let bestKeyId: string | null = null;
    let bestScore = -1;
    for (const k of affinityUniverse) {
      const score = computeWeightedHrwScore(
        providerId,
        trimmedSticky,
        k.id,
        k.weight,
      );
      if (
        score > bestScore ||
        (score === bestScore &&
          bestKeyId !== null &&
          k.id.localeCompare(bestKeyId) < 0)
      ) {
        bestScore = score;
        bestKeyId = k.id;
      }
    }
    affinityPreferredKeyId = bestKeyId;
  }

  if (eligible.length === 0) {
    const decisionSummary =
      providerKeys.length === 0
        ? `No pooled credentials configured for provider "${providerId}"`
        : `All ${providerKeys.length} credential(s) for provider "${providerId}" were skipped (fail-closed)`;
    return {
      providerId,
      strategy,
      stickyKeyHash,
      estimatedTokens,
      selectedKey: null,
      cacheAffinityPreserved: false,
      affinityPreferredKeyId,
      fallbackOrder: [],
      skippedReasons,
      exhausted: true,
      decisionSummary,
      evaluatedAt,
    };
  }

  let ordered: EvaluatedCandidate[];
  let cacheAffinityPreserved = false;
  const reasonForRank = (ev: EvaluatedCandidate, idx: number): string => {
    if (strategy === "sticky_cache_affinity") {
      if (trimmedSticky.length === 0) {
        return idx === 0
          ? "No stickyKey provided; selected lowest utilization key"
          : "Least-utilized fallback candidate";
      }
      if (idx === 0 && ev.key.id === affinityPreferredKeyId) {
        return "Deterministic KV-cache affinity hit for stickyKey";
      }
      if (idx === 0) {
        return "Preferred affinity key unavailable; deterministic HRW failover";
      }
      return "Deterministic HRW fallback candidate";
    }
    if (strategy === "least_utilized") {
      return idx === 0
        ? `Lowest combined RPM+TPM utilization (${Math.round(ev.utilizationScore * 1000) / 10}%)`
        : `Fallback by utilization (${Math.round(ev.utilizationScore * 1000) / 10}%)`;
    }
    if (strategy === "priority_failover") {
      return idx === 0
        ? `Highest priority failover slot (priority=${ev.key.priority}, weight=${ev.key.weight})`
        : `Priority failover backup (priority=${ev.key.priority}, weight=${ev.key.weight})`;
    }
    return idx === 0
      ? `Weighted round-robin turn (weight=${ev.key.weight})`
      : `Weighted round-robin fallback (weight=${ev.key.weight})`;
  };

  if (strategy === "sticky_cache_affinity") {
    if (trimmedSticky.length > 0) {
      const hrwScores = new Map<string, number>();
      for (const ev of eligible) {
        hrwScores.set(
          ev.key.id,
          computeWeightedHrwScore(
            providerId,
            trimmedSticky,
            ev.key.id,
            ev.key.weight,
          ),
        );
      }
      const preferredEligible = eligible.find(
        (ev) => ev.key.id === affinityPreferredKeyId,
      );
      if (preferredEligible) {
        cacheAffinityPreserved = true;
        const rest = eligible
          .filter((ev) => ev.key.id !== preferredEligible.key.id)
          .sort((a, b) => {
            const cDiff =
              circuitRank(a.effectiveCircuitState) -
              circuitRank(b.effectiveCircuitState);
            if (cDiff !== 0) return cDiff;
            const sDiff =
              (hrwScores.get(b.key.id) ?? 0) - (hrwScores.get(a.key.id) ?? 0);
            if (sDiff !== 0) return sDiff;
            return compareCanonicalOrder(a.key, b.key);
          });
        ordered = [preferredEligible, ...rest];
      } else {
        ordered = [...eligible].sort((a, b) => {
          const cDiff =
            circuitRank(a.effectiveCircuitState) -
            circuitRank(b.effectiveCircuitState);
          if (cDiff !== 0) return cDiff;
          const sDiff =
            (hrwScores.get(b.key.id) ?? 0) - (hrwScores.get(a.key.id) ?? 0);
          if (sDiff !== 0) return sDiff;
          return compareCanonicalOrder(a.key, b.key);
        });
      }
    } else {
      ordered = [...eligible].sort((a, b) => {
        const cDiff =
          circuitRank(a.effectiveCircuitState) -
          circuitRank(b.effectiveCircuitState);
        if (cDiff !== 0) return cDiff;
        if (a.combinedRatio !== b.combinedRatio) {
          return a.combinedRatio - b.combinedRatio;
        }
        return compareCanonicalOrder(a.key, b.key);
      });
    }
  } else if (strategy === "least_utilized") {
    ordered = [...eligible].sort((a, b) => {
      const cDiff =
        circuitRank(a.effectiveCircuitState) -
        circuitRank(b.effectiveCircuitState);
      if (cDiff !== 0) return cDiff;
      if (a.combinedRatio !== b.combinedRatio) {
        return a.combinedRatio - b.combinedRatio;
      }
      return compareCanonicalOrder(a.key, b.key);
    });
  } else if (strategy === "priority_failover") {
    ordered = [...eligible].sort((a, b) => {
      const cDiff =
        circuitRank(a.effectiveCircuitState) -
        circuitRank(b.effectiveCircuitState);
      if (cDiff !== 0) return cDiff;
      if (a.key.priority !== b.key.priority) {
        return a.key.priority - b.key.priority;
      }
      if (a.key.weight !== b.key.weight) return b.key.weight - a.key.weight;
      if (a.combinedRatio !== b.combinedRatio) {
        return a.combinedRatio - b.combinedRatio;
      }
      return a.key.id.localeCompare(b.key.id);
    });
  } else {
    // weighted_round_robin: 优先闭合熔断组，半开探测组排在后面作为备选
    const closedGroup = eligible.filter(
      (ev) => ev.effectiveCircuitState === "closed",
    );
    const halfOpenGroup = eligible.filter(
      (ev) => ev.effectiveCircuitState !== "closed",
    );
    const sortWeightedGroup = (
      group: EvaluatedCandidate[],
    ): EvaluatedCandidate[] => {
      if (group.length <= 1) return [...group];
      const hasDispatches = group.some((ev) => ev.dispatchCount > 0);
      if (hasDispatches) {
        return [...group].sort((a, b) => {
          const scoreA = (a.dispatchCount + 1) / Math.max(1, a.key.weight);
          const scoreB = (b.dispatchCount + 1) / Math.max(1, b.key.weight);
          if (scoreA !== scoreB) return scoreA - scoreB;
          if (a.key.weight !== b.key.weight) return b.key.weight - a.key.weight;
          return compareCanonicalOrder(a.key, b.key);
        });
      }
      const canonical = [...group].sort((a, b) =>
        compareCanonicalOrder(a.key, b.key),
      );
      const totalWeight = canonical.reduce(
        (acc, ev) => acc + Math.max(1, ev.key.weight),
        0,
      );
      const slot =
        ((roundRobinCounter % totalWeight) + totalWeight) % totalWeight;
      let acc = 0;
      let chosenIdx = 0;
      for (let i = 0; i < canonical.length; i += 1) {
        acc += Math.max(1, canonical[i].key.weight);
        if (slot < acc) {
          chosenIdx = i;
          break;
        }
      }
      return [...canonical.slice(chosenIdx), ...canonical.slice(0, chosenIdx)];
    };
    ordered = [
      ...sortWeightedGroup(closedGroup),
      ...sortWeightedGroup(halfOpenGroup),
    ];
  }

  const ranked = ordered.map((ev, idx) =>
    toSelectedCandidate(ev, idx + 1, reasonForRank(ev, idx)),
  );
  const selectedKey = ranked[0];
  const fallbackOrder = ranked.slice(1);

  const decisionSummary =
    strategy === "sticky_cache_affinity" && trimmedSticky.length > 0
      ? cacheAffinityPreserved
        ? `Selected "${selectedKey.label}" (${selectedKey.keyMask}) via sticky KV-cache affinity (${fallbackOrder.length} fallback, ${skippedReasons.length} skipped)`
        : `Affinity key unavailable; failed over to "${selectedKey.label}" (${selectedKey.keyMask}) (${fallbackOrder.length} fallback, ${skippedReasons.length} skipped)`
      : `Selected "${selectedKey.label}" (${selectedKey.keyMask}) via ${strategy} (${fallbackOrder.length} fallback, ${skippedReasons.length} skipped)`;

  return {
    providerId,
    strategy,
    stickyKeyHash,
    estimatedTokens,
    selectedKey,
    cacheAffinityPreserved,
    affinityPreferredKeyId,
    fallbackOrder,
    skippedReasons,
    exhausted: false,
    decisionSummary,
    evaluatedAt,
  };
}
