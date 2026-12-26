import { client } from './client';

/**
 * W47-1 / UI-29：AI Key 池三态健康、模型级隔离冷却与 Provider 级窗口预算 API 客户端。
 *
 * 后端来源：`apps/admin-api/src/modules/ai/ai-ops.controller.ts`（ADMIN-only）。
 * `client` 的 baseURL 已含 `/api`，本模块统一使用 `/ai/ops/...` 相对路径。
 *
 * 安全契约：
 * - 所有 Key 池接口仅传输与展示 16 位 hex 指纹、掩码预览与非密状态元数据，绝不含明文密钥。
 * - `PUT /ai/ops/provider-budgets` 为整体覆盖写入，单条编辑必须先合并其他 Provider 的已有规则。
 */

export const AI_KEY_STATUSES = [
  'ok',
  'cooldown',
  'exhausted',
  'disabled',
] as const;

export type AiKeyStatus = (typeof AI_KEY_STATUSES)[number];

export const AI_KEY_POOL_STRATEGIES = [
  'round_robin',
  'drain',
  'weighted',
  'least_error',
] as const;

export type AiKeyPoolStrategy = (typeof AI_KEY_POOL_STRATEGIES)[number];

export const PROVIDER_BUDGET_HEALTH_STATES = [
  'ok',
  'warning',
  'exceeded',
  'unlimited',
] as const;

export type ProviderBudgetHealthState =
  (typeof PROVIDER_BUDGET_HEALTH_STATES)[number];

export const MIN_KEY_WEIGHT = 1;
export const MAX_KEY_WEIGHT = 100;
export const MAX_KEY_LABEL_LENGTH = 64;
export const DEFAULT_BUDGET_WARN_THRESHOLD_PERCENT = 80;
export const MAX_BUDGET_NOTE_LENGTH = 200;
export const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** 单把 Key 状态视图（对齐后端 `AiKeyViewResponseDto`）。 */
export interface AiKeyPoolEntry {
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
  status: AiKeyStatus;
  weight: number;
  label: string | null;
  lastErrorKind: string | null;
  cooldownReason: string | null;
}

/** `PATCH /api/ai/ops/keys/:providerId/:fingerprint` 请求体（对齐 `UpdateKeyStateDto`）。 */
export interface UpdateAiKeyStatePayload {
  weight?: number;
  label?: string | null;
  disabled?: boolean;
  resetStatus?: boolean;
  status?: 'ok' | 'disabled';
}

/** 模型级隔离冷却条目（对齐后端 `ModelCooldownViewResponseDto`）。 */
export interface ModelCooldownItem {
  providerId: string;
  model: string;
  keyFingerprint: string | null;
  cooldownUntil: string;
  remainingMs: number;
  reason: string;
  refusalCount: number;
  updatedAt: string;
}

/** `GET /api/ai/ops/model-cooldowns` 查询参数。 */
export interface ListModelCooldownsQuery {
  providerId?: string;
  model?: string;
}

/** `DELETE /api/ai/ops/model-cooldowns` 过滤条件（全部省略表示一键全部解除）。 */
export interface ClearModelCooldownFilter {
  providerId?: string;
  model?: string;
  keyFingerprint?: string;
}

/** `DELETE /api/ai/ops/model-cooldowns` 响应体（对齐 `ClearModelCooldownResponseDto`）。 */
export interface ClearModelCooldownResult {
  cleared: number;
  remaining: ModelCooldownItem[];
}

/** 单条 Provider 窗口预算规则写模型（对齐后端 `ProviderBudgetRuleDto`）。 */
export interface ProviderBudgetRuleInput {
  providerId: string;
  dailyBudgetUsd?: number | null;
  monthlyBudgetUsd?: number | null;
  enabled?: boolean;
  warnThresholdPercent?: number;
  note?: string | null;
}

/** `PUT /api/ai/ops/provider-budgets` 请求体（对齐 `SaveProviderBudgetsDto`）。 */
export interface SaveProviderBudgetsPayload {
  budgets: ProviderBudgetRuleInput[];
}

/** Provider 窗口预算实时状态视图（对齐后端 `ProviderBudgetStatusResponseDto`）。 */
export interface ProviderBudgetStatus {
  providerId: string;
  enabled: boolean;
  dailyBudgetUsd: number | null;
  monthlyBudgetUsd: number | null;
  warnThresholdPercent: number;
  note: string | null;
  dailySpendUsd: number;
  monthlySpendUsd: number;
  dailySpendMicroUsd: string;
  monthlySpendMicroUsd: string;
  dailyTokens: number;
  monthlyTokens: number;
  dailyCalls: number;
  monthlyCalls: number;
  unpricedMonthlyCalls: number;
  dailyUtilizationPercent: number | null;
  monthlyUtilizationPercent: number | null;
  overDailyBudget: boolean;
  overMonthlyBudget: boolean;
  overBudget: boolean;
  status: ProviderBudgetHealthState;
  dayWindowStart: string;
  monthWindowStart: string;
  evaluatedAt: string;
}

/** 看板内单 Provider 的 Key 池聚合摘要。 */
export interface AiOpsProviderKeyPoolSummary {
  total: number;
  healthy: number;
  cooled: number;
  exhausted: number;
  disabled: number;
  strategy: AiKeyPoolStrategy;
  keys: AiKeyPoolEntry[];
}

/** 看板内单 Provider 卡片（本面板消费的关键字段子集）。 */
export interface AiOpsProviderCardSnapshot {
  id: string;
  label: string;
  transport: string;
  enabled: boolean;
  keyPool: AiOpsProviderKeyPoolSummary;
  budget: ProviderBudgetStatus | null;
}

/** `GET /api/ai/ops/health-dashboard` 聚合视图（本面板消费子集）。 */
export interface AiKeyPoolDashboardSnapshot {
  generatedAt: string;
  providers: AiOpsProviderCardSnapshot[];
  modelCooldowns: ModelCooldownItem[];
  providerBudgets: ProviderBudgetStatus[];
}

/** 判断某 Provider 是否存在显式持久化的预算规则（区别于默认未设上限的占位状态）。 */
export function hasConfiguredProviderBudget(item: ProviderBudgetStatus): boolean {
  return (
    item.enabled ||
    item.dailyBudgetUsd != null ||
    item.monthlyBudgetUsd != null ||
    (item.note != null && item.note.trim().length > 0) ||
    item.warnThresholdPercent !== DEFAULT_BUDGET_WARN_THRESHOLD_PERCENT
  );
}

function normalizeBudgetUsd(value: number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * 1_000_000) / 1_000_000;
}

function normalizeWarnPercent(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_BUDGET_WARN_THRESHOLD_PERCENT;
  }
  return Math.min(100, Math.max(1, Math.round(value)));
}

/**
 * 将单条 Provider 预算规则变更安全合并进全量规则列表。
 *
 * 后端 `PUT /api/ai/ops/provider-budgets` 采用整体覆盖语义；本函数保留其他 Provider
 * 的已有规则，仅替换或移除目标 Provider，避免单条编辑误删其余配置。
 */
export function mergeProviderBudgetRules(
  existingStatuses: readonly ProviderBudgetStatus[],
  nextRule: ProviderBudgetRuleInput | null,
  removeProviderId?: string,
): ProviderBudgetRuleInput[] {
  const targetId = (nextRule?.providerId ?? removeProviderId ?? '')
    .trim()
    .toLowerCase();
  const out: ProviderBudgetRuleInput[] = [];
  const seen = new Set<string>();

  for (const status of existingStatuses) {
    const pid = status.providerId.trim().toLowerCase();
    if (!pid || pid === targetId || seen.has(pid)) continue;
    if (!hasConfiguredProviderBudget(status)) continue;
    seen.add(pid);
    out.push({
      providerId: pid,
      dailyBudgetUsd: status.dailyBudgetUsd,
      monthlyBudgetUsd: status.monthlyBudgetUsd,
      enabled: status.enabled,
      warnThresholdPercent: normalizeWarnPercent(status.warnThresholdPercent),
      note: status.note?.trim() ? status.note.trim().slice(0, MAX_BUDGET_NOTE_LENGTH) : null,
    });
  }

  if (nextRule && targetId && !seen.has(targetId)) {
    const cleanedNote = nextRule.note?.trim()
      ? nextRule.note.trim().slice(0, MAX_BUDGET_NOTE_LENGTH)
      : null;
    out.push({
      providerId: targetId,
      dailyBudgetUsd: normalizeBudgetUsd(nextRule.dailyBudgetUsd),
      monthlyBudgetUsd: normalizeBudgetUsd(nextRule.monthlyBudgetUsd),
      enabled: nextRule.enabled !== false,
      warnThresholdPercent: normalizeWarnPercent(nextRule.warnThresholdPercent),
      note: cleanedNote,
    });
  }

  return out.sort((a, b) => a.providerId.localeCompare(b.providerId));
}

function formatGroupedInteger(n: number): string {
  return String(Math.trunc(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 格式化 USD 金额（不依赖浏览器 locale；小额 Token 成本保留 4 位有效精度）。 */
export function formatUsdAmount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—';
  }
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs === 0) return '$0.00';
  if (abs < 0.0001) return `${sign}$${abs.toFixed(6).replace(/0+$/, '')}`;
  if (abs < 1) return `${sign}$${abs.toFixed(4)}`;
  if (abs < 100) {
    const fixed4 = abs.toFixed(4);
    const trimmed = fixed4.replace(/0+$/, '');
    const [, dec = ''] = trimmed.split('.');
    return `${sign}$${dec.length <= 2 ? abs.toFixed(2) : trimmed}`;
  }
  const [intPart, decPart] = abs.toFixed(2).split('.');
  return `${sign}$${formatGroupedInteger(Number(intPart))}.${decPart}`;
}

/** 紧凑展示 Token 数量（例如 `1.25M` / `48.2K` / `640`）。 */
export function formatCompactTokens(tokens: number | null | undefined): string {
  if (tokens === null || tokens === undefined || !Number.isFinite(tokens)) {
    return '—';
  }
  const abs = Math.abs(tokens);
  if (abs >= 1_000_000_000) return `${(tokens / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return formatGroupedInteger(tokens);
}

export const aiKeyPoolOpsApi = {
  /** 拉取 AI Ops 健康看板（含各 Provider Key 池三态分布、策略、预算与模型冷却聚合）。 */
  getHealthDashboard: (windowHours = 1) =>
    client.get<AiKeyPoolDashboardSnapshot>(
      `/ai/ops/health-dashboard?windowHours=${encodeURIComponent(String(windowHours))}`,
    ),

  /** 查询指定 Provider 的 Key 池状态列表（指纹 / 掩码 / 三态健康 / 权重 / 备注）。 */
  listProviderKeys: async (providerId: string): Promise<AiKeyPoolEntry[]> => {
    const res = await client.get<AiKeyPoolEntry[]>(
      `/ai/ops/providers/${encodeURIComponent(providerId)}/keys`,
    );
    return Array.isArray(res) ? res : [];
  },

  /** 更新单把 Key 的权重、备注、禁用态或手动重置 `exhausted` / `cooldown` -> `ok`。 */
  updateKeyState: (
    providerId: string,
    fingerprint: string,
    payload: UpdateAiKeyStatePayload,
  ) =>
    client.patch<AiKeyPoolEntry>(
      `/ai/ops/keys/${encodeURIComponent(providerId)}/${encodeURIComponent(fingerprint)}`,
      payload,
    ),

  /** 查看当前生效的模型级隔离冷却清单（支持按 providerId / model 过滤）。 */
  listModelCooldowns: async (
    query?: ListModelCooldownsQuery,
  ): Promise<ModelCooldownItem[]> => {
    const params = new URLSearchParams();
    const providerId = query?.providerId?.trim();
    const model = query?.model?.trim();
    if (providerId) params.set('providerId', providerId);
    if (model) params.set('model', model);
    const qs = params.toString();
    const res = await client.get<ModelCooldownItem[]>(
      `/ai/ops/model-cooldowns${qs ? `?${qs}` : ''}`,
    );
    return Array.isArray(res) ? res : [];
  },

  /** 一键清除指定（或全部）模型级隔离冷却，返回清除条数与剩余生效清单。 */
  clearModelCooldowns: async (
    filter?: ClearModelCooldownFilter,
  ): Promise<ClearModelCooldownResult> => {
    const params = new URLSearchParams();
    const providerId = filter?.providerId?.trim();
    const model = filter?.model?.trim();
    const keyFingerprint = filter?.keyFingerprint?.trim();
    if (providerId) params.set('providerId', providerId);
    if (model) params.set('model', model);
    if (keyFingerprint) params.set('keyFingerprint', keyFingerprint);
    const qs = params.toString();
    const res = await client.delete<ClearModelCooldownResult>(
      `/ai/ops/model-cooldowns${qs ? `?${qs}` : ''}`,
    );
    return {
      cleared: typeof res?.cleared === 'number' ? res.cleared : 0,
      remaining: Array.isArray(res?.remaining) ? res.remaining : [],
    };
  },

  /** 查询 Provider 级日/月预算上限、实耗 USD、利用率与超限出池状态。 */
  listProviderBudgets: async (
    providerId?: string,
  ): Promise<ProviderBudgetStatus[]> => {
    const pid = providerId?.trim();
    const qs = pid ? `?providerId=${encodeURIComponent(pid)}` : '';
    const res = await client.get<ProviderBudgetStatus[]>(
      `/ai/ops/provider-budgets${qs}`,
    );
    return Array.isArray(res) ? res : [];
  },

  /** 保存 Provider 级日/月预算上限配置（整体覆盖），返回最新评估状态列表。 */
  saveProviderBudgets: async (
    budgets: ProviderBudgetRuleInput[],
  ): Promise<ProviderBudgetStatus[]> => {
    const payload: SaveProviderBudgetsPayload = { budgets };
    const res = await client.put<ProviderBudgetStatus[]>(
      '/ai/ops/provider-budgets',
      payload,
    );
    return Array.isArray(res) ? res : [];
  },
};
