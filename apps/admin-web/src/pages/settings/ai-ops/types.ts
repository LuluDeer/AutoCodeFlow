/**
 * W3-2：AI Ops 管理面类型（与后端 ai-ops.service / quota / key-pool 视图对齐）。
 *
 * 字段命名与后端返回 JSON 保持一致；bigint 经 pg 驱动以字符串返回，前端展示时
 * 再 Number() 收敛。Key 池视图只含指纹 / 掩码，绝不含明文。
 */

export type AiPurpose = 'analysis' | 'agent' | 'video';
export type AiQuotaTargetType = 'purpose' | 'user' | 'provider';
export type AiQuotaPeriod = 'day' | 'month';
export type AiUsageStatus = 'succeeded' | 'failed' | 'quota_rejected';

/** 单把 Key 的非密状态视图（后端 AiKeyView）。 */
export interface KeyView {
  fingerprint: string;
  maskedPreview: string;
  inPool: boolean;
  inCooldown: boolean;
  cooldownUntil: string | null;
  consecutiveFailures: number;
  totalCalls: number;
  totalFailures: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
}

/** Provider 健康快照（后端 ProviderHealthView）。 */
export interface HealthView {
  providerId: string;
  inCooldown: boolean;
  cooldownUntil: string | null;
  lastErrorKind: string | null;
  consecutiveFailures: number;
  updatedAt: string;
}

/** 近窗口单 provider 用量聚合行（后端 ProviderUsageSummary）。 */
export interface UsageSummary {
  providerId: string;
  totalCalls: number;
  succeeded: number;
  failed: number;
  quotaRejected: number;
  avgTokens: number;
  avgLatencyMs: number;
}

/** 一条消耗台账记录（后端 AiUsageLedger）。 */
export interface LedgerRecord {
  id: string;
  purpose: AiPurpose;
  providerId: string;
  model: string;
  status: AiUsageStatus;
  tokensIn: string;
  tokensOut: string;
  cachedTokens: string;
  callCount: number;
  latencyMs: number;
  errorKind: string | null;
  callerUserId: string | null;
  callerRef: string | null;
  createdAt: string;
}

/** 看板单 provider 卡片（后端 AiOpsProviderCard）。 */
export interface ProviderCard {
  id: string;
  label: string;
  transport: string;
  enabled: boolean;
  health: HealthView | null;
  keyPool: {
    total: number;
    healthy: number;
    cooled: number;
    keys: KeyView[];
  };
  usage: UsageSummary | null;
}

/** GET /ai/ops/health-dashboard 返回体。 */
export interface Dashboard {
  generatedAt: string;
  providers: ProviderCard[];
  usageSummary: UsageSummary[];
  recentLedger: LedgerRecord[];
  fallbacks: {
    fallbacks: Record<AiPurpose, unknown[]>;
    health: HealthView[];
  };
}

/** POST /ai/ops/health-probe 单 provider 探测结果。 */
export interface ProbeResult {
  providerId: string;
  ok: boolean;
  message: string;
  latencyMs: number;
}

/** 配额规则 + 当前周期已用量 / 剩余量（后端 ruleUsageView 行）。 */
export interface QuotaRuleView {
  id: string;
  purpose: AiPurpose;
  targetType: AiQuotaTargetType;
  targetId: string | null;
  period: AiQuotaPeriod;
  tokenBudget: string;
  callBudget: string | null;
  enabled: boolean;
  periodBucket: string;
  usedTokens: number;
  usedCalls: number;
  remainingTokens: number | null;
  remainingCalls: number | null;
  createdAt: string;
  updatedAt: string;
}

/** POST/PUT /ai/ops/quota-rules 载荷。 */
export interface SaveQuotaRulePayload {
  purpose: AiPurpose;
  targetType?: AiQuotaTargetType;
  targetId?: string | null;
  period: AiQuotaPeriod;
  tokenBudget: number;
  callBudget?: number | null;
  enabled?: boolean;
}
