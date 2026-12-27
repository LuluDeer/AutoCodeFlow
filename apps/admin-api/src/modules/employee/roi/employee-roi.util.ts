// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1147 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  DEFAULT_ROI_WINDOW_DAYS,
  MAX_ROI_WINDOW_DAYS,
  MIN_ROI_WINDOW_DAYS,
  type EmployeeRoiItemDto,
  type EmployeeRoiRecommendationDto,
  type EmployeeRoiRecommendationSeverity,
  type EmployeeRoiScoreBreakdownDto,
  type EmployeeRoiScorecardDto,
  type EmployeeRoiSummaryDto,
  type EmployeeRoiTier,
  type EmployeeRoiTierDistributionDto,
} from "./dto/employee-roi.dto";

/** 五维综合效能评分权重（总和 = 1.0）。 */
export const ROI_SCORE_WEIGHTS = {
  success: 0.35,
  autonomy: 0.2,
  deliverable: 0.2,
  speed: 0.1,
  cost: 0.15,
} as const;

/** 基准人工时薪（$50 / 小时 = 50_000_000 微美元 / 小时），用于折算估算节省价值。 */
export const BENCHMARK_HUMAN_HOURLY_RATE_MICRO_USD = 50_000_000;

/** 节省工时估算参数（小时）。 */
export const HOURS_SAVED_PER_AUTONOMOUS_SUCCESS = 0.35;
export const HOURS_SAVED_PER_CHAT_SUCCESS = 0.2;
export const HOURS_SAVED_PER_BLENDED_SUCCESS = 0.25;
export const HOURS_SAVED_PER_DELIVERABLE = 0.25;
export const MAX_DELIVERABLES_CREDITED_PER_SUCCEEDED_SESSION = 3;
export const HOURS_OVERHEAD_PER_APPROVAL = 0.05;

/** 缺失耗时或单价样本时的中性维度基准分（既不虚高奖励也不无故扣分）。 */
export const NEUTRAL_DIMENSION_SCORE = 70;

/** 交付物产出率达到该阈值即得满分（兼顾正常只读巡检/问询会话）。 */
export const FULL_DELIVERABLE_RATE_BENCHMARK = 0.8;

/** 档位判定阈值。 */
export const TIER_S_MIN_SCORE = 85;
export const TIER_S_MIN_SUCCESS_RATE = 0.85;
export const TIER_S_MAX_INTERVENTION_RATE = 0.25;
export const TIER_A_MIN_SCORE = 70;
export const TIER_A_MIN_SUCCESS_RATE = 0.7;
export const TIER_B_MIN_SCORE = 55;

const MAX_RECOMMENDATIONS_PER_EMPLOYEE = 4;

const SEVERITY_RANK: Readonly<
  Record<EmployeeRoiRecommendationSeverity, number>
> = {
  high: 0,
  medium: 1,
  low: 2,
};

export interface EmployeeRosterRow {
  readonly employeeId: string;
  readonly name: string;
  readonly title: string | null;
  readonly avatar: string | null;
  readonly grade: string;
  readonly status: string;
  readonly projectId: string | null;
}

export interface EmployeeSessionAggregateRow {
  readonly employeeId: string;
  readonly totalSessions: number;
  readonly terminalSessions: number;
  readonly succeededSessions: number;
  readonly failedSessions: number;
  readonly abortedSessions: number;
  readonly budgetExceededSessions: number;
  readonly activeSessions: number;
  readonly autonomousRuns: number;
  readonly interactiveChats: number;
  readonly totalSteps: number;
  readonly totalToolCalls: number;
  readonly totalTokensIn: number;
  readonly totalTokensOut: number;
  readonly durationSampleCount: number;
  readonly totalDurationMs: number;
  readonly lastActiveAt: string | null;
}

export interface EmployeeDeliverableAggregateRow {
  readonly employeeId: string;
  readonly totalDeliverables: number;
  readonly declaredDeliverables: number;
  readonly changedDeliverables: number;
  readonly sessionsWithDeliverables: number;
  readonly totalLinesChanged: number;
}

export interface EmployeeApprovalAggregateRow {
  readonly employeeId: string;
  readonly totalApprovals: number;
  readonly sessionsWithApprovals: number;
  readonly grantedApprovals: number;
  readonly deniedApprovals: number;
  readonly expiredApprovals: number;
  readonly pendingApprovals: number;
}

export interface EmployeeUsageLedgerRow {
  readonly employeeId: string;
  readonly providerId: string;
  readonly model: string;
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly cachedTokens: number;
  readonly callCount: number;
  readonly latencyMs: number;
}

export interface RoiModelPriceEntry {
  readonly provider: string;
  readonly model: string;
  readonly inputMicroUsdPer1k: number;
  readonly outputMicroUsdPer1k: number;
  readonly cacheReadMicroUsdPer1k: number | null;
  readonly cacheWriteMicroUsdPer1k: number | null;
}

export interface RoiPriceCatalog {
  readonly byProviderModel: ReadonlyMap<string, RoiModelPriceEntry>;
  readonly byModel: ReadonlyMap<string, RoiModelPriceEntry>;
}

export interface EmployeeRoiMetricsInput {
  readonly employeeId: string;
  readonly name?: string;
  readonly totalSessions: number;
  readonly terminalSessions?: number;
  readonly succeededSessions: number;
  readonly failedSessions?: number;
  readonly abortedSessions?: number;
  readonly budgetExceededSessions?: number;
  readonly activeSessions?: number;
  readonly autonomousRuns?: number;
  readonly interactiveChats?: number;
  readonly deliverableCount: number;
  readonly sessionsWithDeliverables?: number;
  readonly approvalCount: number;
  readonly sessionsWithApprovals?: number;
  readonly deniedApprovalCount?: number;
  readonly pendingApprovalCount?: number;
  readonly avgDurationMs: number;
  readonly hasDurationSamples?: boolean;
  readonly totalCostMicroUsd: number;
  readonly costPriced?: boolean;
  readonly unpricedCallCount?: number;
  readonly totalTokensIn?: number;
  readonly totalTokensOut?: number;
}

export interface EmployeeRoiEvaluation {
  readonly tier: EmployeeRoiTier;
  readonly effectivenessScore: number;
  readonly scoreBreakdown: EmployeeRoiScoreBreakdownDto;
  readonly successRate: number;
  readonly humanInterventionRate: number;
  readonly deliverableRate: number;
  readonly deliverablesPerSession: number;
  readonly avgDurationMs: number;
  readonly avgCostPerSessionMicroUsd: number;
  readonly costPerDeliverableMicroUsd: number | null;
  readonly costPriced: boolean;
  readonly estimatedSavedHours: number;
  readonly estimatedValueSavedMicroUsd: number;
  readonly roiMultiple: number | null;
  readonly recommendations: EmployeeRoiRecommendationDto[];
}

export interface BuildEmployeeRoiScorecardInput {
  readonly generatedAt: string;
  readonly windowDays: number;
  readonly employees: readonly EmployeeRosterRow[];
  readonly sessions: readonly EmployeeSessionAggregateRow[];
  readonly deliverables: readonly EmployeeDeliverableAggregateRow[];
  readonly approvals: readonly EmployeeApprovalAggregateRow[];
  readonly usageLedger: readonly EmployeeUsageLedgerRow[];
  readonly prices: readonly RoiModelPriceEntry[];
  readonly degradedSections: readonly string[];
}

export function clampWindowDays(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_ROI_WINDOW_DAYS;
  }
  const truncated = Math.trunc(raw);
  if (truncated < MIN_ROI_WINDOW_DAYS) return MIN_ROI_WINDOW_DAYS;
  if (truncated > MAX_ROI_WINDOW_DAYS) return MAX_ROI_WINDOW_DAYS;
  return truncated;
}

export function toNonNegativeInt(value: unknown): number {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
  }
  if (typeof value === "bigint") {
    if (value <= 0n) return 0;
    const asNum = Number(value);
    return Number.isFinite(asNum) ? Math.trunc(asNum) : 0;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return 0;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : 0;
  }
  return 0;
}

export function toNonNegativeFloat(value: unknown): number {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? value : 0;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return 0;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }
  return 0;
}

export function toOptionalNonNegativeInt(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null;
  }
  if (typeof value === "bigint") {
    if (value < 0n) return null;
    const asNum = Number(value);
    return Number.isFinite(asNum) ? Math.trunc(asNum) : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : null;
  }
  return null;
}

export function toIsoStringOrNull(value: unknown): string | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  return null;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function clampScore(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 100) return 100;
  return Math.round(value);
}

function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function formatPct(rate: number): string {
  return `${roundTo(clamp01(rate) * 100, 1)}%`;
}

function formatUsdFromMicro(microUsd: number): string {
  const usd = Math.max(0, microUsd) / 1_000_000;
  if (usd >= 100) return `$${usd.toFixed(0)}`;
  if (usd >= 1) return `$${usd.toFixed(2)}`;
  if (usd >= 0.01) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(4)}`;
}

function formatDurationSeconds(ms: number): string {
  const sec = Math.max(0, ms) / 1000;
  if (sec >= 60) {
    return `${roundTo(sec / 60, 1)} min`;
  }
  return `${roundTo(sec, 1)}s`;
}

/** 分段线性插值评分（值越小越好，用于耗时与单次成本维度）。 */
function interpolateDescendingScore(
  value: number,
  anchors: readonly (readonly [number, number])[],
): number {
  if (!Number.isFinite(value) || value <= anchors[0][0]) {
    return anchors[0][1];
  }
  for (let i = 1; i < anchors.length; i += 1) {
    const [x0, y0] = anchors[i - 1];
    const [x1, y1] = anchors[i];
    if (value <= x1) {
      const t = (value - x0) / (x1 - x0);
      return clampScore(y0 + t * (y1 - y0));
    }
  }
  return anchors[anchors.length - 1][1];
}

const SPEED_SCORE_ANCHORS: readonly (readonly [number, number])[] = [
  [30_000, 100],
  [120_000, 80],
  [300_000, 50],
  [600_000, 20],
  [900_000, 10],
];

const COST_SCORE_ANCHORS: readonly (readonly [number, number])[] = [
  [20_000, 100], // <= $0.02 / session
  [100_000, 85], // $0.10 / session
  [500_000, 55], // $0.50 / session
  [2_000_000, 20], // $2.00 / session
  [5_000_000, 10], // >= $5.00 / session
];

export function buildPriceCatalog(
  rows: readonly RoiModelPriceEntry[],
): RoiPriceCatalog {
  const byProviderModel = new Map<string, RoiModelPriceEntry>();
  const byModel = new Map<string, RoiModelPriceEntry>();

  for (const row of rows) {
    const provider = row.provider.trim().toLowerCase();
    const model = row.model.trim();
    if (!model) continue;

    const normalized: RoiModelPriceEntry = {
      provider,
      model,
      inputMicroUsdPer1k: Math.max(0, Math.trunc(row.inputMicroUsdPer1k)),
      outputMicroUsdPer1k: Math.max(0, Math.trunc(row.outputMicroUsdPer1k)),
      cacheReadMicroUsdPer1k:
        row.cacheReadMicroUsdPer1k == null
          ? null
          : Math.max(0, Math.trunc(row.cacheReadMicroUsdPer1k)),
      cacheWriteMicroUsdPer1k:
        row.cacheWriteMicroUsdPer1k == null
          ? null
          : Math.max(0, Math.trunc(row.cacheWriteMicroUsdPer1k)),
    };

    const pmKey = `${provider}::${model.toLowerCase()}`;
    if (!byProviderModel.has(pmKey)) {
      byProviderModel.set(pmKey, normalized);
    }
    const modelKey = model.toLowerCase();
    if (!byModel.has(modelKey)) {
      byModel.set(modelKey, normalized);
    }
  }

  return { byProviderModel, byModel };
}

export function lookupCatalogPrice(
  catalog: RoiPriceCatalog,
  providerId: string,
  model: string,
): RoiModelPriceEntry | null {
  const provider = providerId.trim().toLowerCase();
  const modelLower = model.trim().toLowerCase();
  if (!modelLower) return null;

  if (provider) {
    const exact = catalog.byProviderModel.get(`${provider}::${modelLower}`);
    if (exact) return exact;
  }

  const byBareModel = catalog.byModel.get(modelLower);
  if (byBareModel) return byBareModel;

  const slashIdx = modelLower.indexOf("/");
  if (slashIdx > 0) {
    const prefix = modelLower.slice(0, slashIdx);
    const stripped = modelLower.slice(slashIdx + 1);
    const bySplit = catalog.byProviderModel.get(`${prefix}::${stripped}`);
    if (bySplit) return bySplit;
    const byStripped = catalog.byModel.get(stripped);
    if (byStripped) return byStripped;
  }

  return null;
}

/**
 * 整数微美元计价（BigInt 向上取整，与全仓 `model_prices` 计费口径严格一致）。
 * 未命中价目表时返回 `null`（绝不编造单价）。
 */
export function computeTokensSpendMicroUsd(
  tokensIn: number,
  tokensOut: number,
  price: RoiModelPriceEntry | null,
  cachedTokens = 0,
): number | null {
  if (!price) return null;
  const safeIn = Math.max(0, Math.trunc(tokensIn));
  const safeOut = Math.max(0, Math.trunc(tokensOut));
  const safeCached = Math.min(safeIn, Math.max(0, Math.trunc(cachedTokens)));
  const nonCachedIn = safeIn - safeCached;
  const cacheReadRate =
    price.cacheReadMicroUsdPer1k != null
      ? price.cacheReadMicroUsdPer1k
      : price.inputMicroUsdPer1k;

  const numerator =
    BigInt(nonCachedIn) * BigInt(price.inputMicroUsdPer1k) +
    BigInt(safeCached) * BigInt(cacheReadRate) +
    BigInt(safeOut) * BigInt(price.outputMicroUsdPer1k);

  if (numerator <= 0n) return 0;
  const microUsd = (numerator + 999n) / 1000n;
  const asNum = Number(microUsd);
  return Number.isSafeInteger(asNum) ? asNum : Number.MAX_SAFE_INTEGER;
}

export function scoreSuccess(successRate: number): number {
  return clampScore(clamp01(successRate) * 100);
}

export function scoreAutonomy(
  humanInterventionRate: number,
  approvalCount: number,
  deniedApprovalCount: number,
): number {
  const base = (1 - clamp01(humanInterventionRate)) * 100;
  const deniedRatio =
    approvalCount > 0 ? clamp01(deniedApprovalCount / approvalCount) : 0;
  const denialPenalty = deniedRatio * 15;
  return clampScore(base - denialPenalty);
}

export function scoreDeliverables(deliverableRate: number): number {
  if (FULL_DELIVERABLE_RATE_BENCHMARK <= 0) return 0;
  const normalized = clamp01(deliverableRate) / FULL_DELIVERABLE_RATE_BENCHMARK;
  return clampScore(Math.min(1, normalized) * 100);
}

export function scoreSpeed(
  avgDurationMs: number,
  hasDurationSamples: boolean,
): number {
  if (!hasDurationSamples) return NEUTRAL_DIMENSION_SCORE;
  return interpolateDescendingScore(
    Math.max(0, avgDurationMs),
    SPEED_SCORE_ANCHORS,
  );
}

export function scoreCost(
  avgCostPerSessionMicroUsd: number,
  hasCostData: boolean,
): number {
  if (!hasCostData) return NEUTRAL_DIMENSION_SCORE;
  return interpolateDescendingScore(
    Math.max(0, avgCostPerSessionMicroUsd),
    COST_SCORE_ANCHORS,
  );
}

export function resolveRoiTier(params: {
  readonly totalSessions: number;
  readonly effectivenessScore: number;
  readonly successRate: number;
  readonly humanInterventionRate: number;
}): EmployeeRoiTier {
  if (params.totalSessions <= 0) {
    return "needs_tuning";
  }
  if (
    params.effectivenessScore >= TIER_S_MIN_SCORE &&
    params.successRate >= TIER_S_MIN_SUCCESS_RATE &&
    params.humanInterventionRate <= TIER_S_MAX_INTERVENTION_RATE
  ) {
    return "S";
  }
  if (
    params.effectivenessScore >= TIER_A_MIN_SCORE &&
    params.successRate >= TIER_A_MIN_SUCCESS_RATE
  ) {
    return "A";
  }
  if (params.effectivenessScore >= TIER_B_MIN_SCORE) {
    return "B";
  }
  return "needs_tuning";
}

/**
 * 基于真实可观测产出估算团队节省人工工时与价值：
 * - 成功会话按无人值守（employee_run）与工位对话（employee_chat）加权折算基础工时；
 * - 交付物按件叠加（按成功会话数封顶 3 件/次，防止批量变更文件虚增工时）；
 * - 扣除人工审批上下文切换成本（每单 3 分钟）。
 */
export function estimateSavedHours(params: {
  readonly succeededSessions: number;
  readonly autonomousRuns: number;
  readonly interactiveChats: number;
  readonly deliverableCount: number;
  readonly approvalCount: number;
}): {
  readonly estimatedSavedHours: number;
  readonly estimatedValueSavedMicroUsd: number;
} {
  const succeeded = Math.max(0, Math.trunc(params.succeededSessions));
  const autonomous = Math.max(0, Math.trunc(params.autonomousRuns));
  const chats = Math.max(0, Math.trunc(params.interactiveChats));
  const typedTotal = autonomous + chats;

  const hoursPerSuccess =
    typedTotal > 0
      ? (autonomous * HOURS_SAVED_PER_AUTONOMOUS_SUCCESS +
          chats * HOURS_SAVED_PER_CHAT_SUCCESS) /
        typedTotal
      : HOURS_SAVED_PER_BLENDED_SUCCESS;

  const creditedDeliverables = Math.min(
    Math.max(0, Math.trunc(params.deliverableCount)),
    Math.max(succeeded, 1) * MAX_DELIVERABLES_CREDITED_PER_SUCCEEDED_SESSION,
  );
  const deliverableCredit =
    succeeded > 0 ? creditedDeliverables * HOURS_SAVED_PER_DELIVERABLE : 0;
  const approvalOverhead =
    Math.max(0, Math.trunc(params.approvalCount)) * HOURS_OVERHEAD_PER_APPROVAL;

  const rawHours = Math.max(
    0,
    succeeded * hoursPerSuccess + deliverableCredit - approvalOverhead,
  );
  const estimatedSavedHours = roundTo(rawHours, 2);
  const estimatedValueSavedMicroUsd = Math.round(
    estimatedSavedHours * BENCHMARK_HUMAN_HOURLY_RATE_MICRO_USD,
  );

  return { estimatedSavedHours, estimatedValueSavedMicroUsd };
}

export function buildEmployeeRecommendations(
  input: {
    readonly employeeId: string;
    readonly totalSessions: number;
    readonly terminalSessions: number;
    readonly succeededSessions: number;
    readonly failedSessions: number;
    readonly abortedSessions: number;
    readonly budgetExceededSessions: number;
    readonly deliverableCount: number;
    readonly approvalCount: number;
    readonly deniedApprovalCount: number;
    readonly totalTokensIn: number;
    readonly totalTokensOut: number;
    readonly unpricedCallCount: number;
  },
  evalResult: {
    readonly tier: EmployeeRoiTier;
    readonly effectivenessScore: number;
    readonly successRate: number;
    readonly humanInterventionRate: number;
    readonly deliverableRate: number;
    readonly avgDurationMs: number;
    readonly avgCostPerSessionMicroUsd: number;
    readonly costPerDeliverableMicroUsd: number | null;
    readonly costPriced: boolean;
    readonly estimatedSavedHours: number;
  },
  windowDays: number,
): EmployeeRoiRecommendationDto[] {
  const employeeRoute = `/employees/${input.employeeId}`;
  const recs: EmployeeRoiRecommendationDto[] = [];

  if (input.totalSessions <= 0) {
    recs.push({
      code: "zero_activity",
      severity: "medium",
      titleZh: `近 ${windowDays} 天无运行记录，建议核查定时触发或工位授权`,
      titleEn: `No activity in the last ${windowDays} days; verify schedules or desk grants`,
      detailZh: `该数字员工在过去 ${windowDays} 天内尚未产生任何会话。建议检查是否已发布版本、配置定时触发器或开放团队成员授权；若已不再使用，可归档以收敛治理面。`,
      detailEn: `This digital employee recorded 0 sessions over the past ${windowDays} days. Verify its published version, trigger schedules, or team grants—or archive it if no longer needed.`,
      actionRoute: employeeRoute,
    });
    return recs;
  }

  if (input.terminalSessions >= 2 && evalResult.successRate < 0.85) {
    const severity: EmployeeRoiRecommendationSeverity =
      evalResult.successRate < 0.65 ? "high" : "medium";
    const failedTotal =
      input.failedSessions +
      input.abortedSessions +
      input.budgetExceededSessions;
    recs.push({
      code: "low_success_rate",
      severity,
      titleZh: `任务成功率偏低（${formatPct(evalResult.successRate)}），建议排查失败根因并收紧提示词`,
      titleEn: `Low task success rate (${formatPct(evalResult.successRate)}); investigate failures and refine instructions`,
      detailZh: `近 ${windowDays} 天终态会话 ${input.terminalSessions} 次，其中非成功 ${failedTotal} 次（失败 ${input.failedSessions} / 中止 ${input.abortedSessions} / 预算超限 ${input.budgetExceededSessions}）。建议复核人设指令边界、补齐依赖工具凭据或为易错步骤增加前置校验。`,
      detailEn: `Across ${input.terminalSessions} terminal sessions in ${windowDays}d, ${failedTotal} did not succeed (${input.failedSessions} failed, ${input.abortedSessions} aborted, ${input.budgetExceededSessions} budget exceeded). Review persona instructions, verify tool credentials, and add guardrails for error-prone steps.`,
      actionRoute: employeeRoute,
    });
  }

  if (input.budgetExceededSessions >= 1) {
    const budgetRatio =
      input.terminalSessions > 0
        ? input.budgetExceededSessions / input.terminalSessions
        : 0;
    const severity: EmployeeRoiRecommendationSeverity =
      budgetRatio >= 0.2 || input.budgetExceededSessions >= 3
        ? "high"
        : "medium";
    recs.push({
      code: "budget_exceeded_frequent",
      severity,
      titleZh: `存在 ${input.budgetExceededSessions} 次触达预算闸门，建议拆分任务并明确终止条件`,
      titleEn: `${input.budgetExceededSessions} session(s) hit budget gates; narrow scope and add explicit stop criteria`,
      detailZh: `共有 ${input.budgetExceededSessions} 次会话因步数、Token 或墙钟超限被预算闸门中止。建议在岗位提示词中增加收敛条件与分段输出要求，避免无效循环重试。`,
      detailEn: `${input.budgetExceededSessions} session(s) terminated at step, token, or wall-clock budget gates. Add clear convergence criteria in the persona prompt or split large tasks to avoid runaway tool loops.`,
      actionRoute: employeeRoute,
    });
  }

  if (evalResult.humanInterventionRate >= 0.25) {
    const severity: EmployeeRoiRecommendationSeverity =
      evalResult.humanInterventionRate >= 0.45 ? "high" : "medium";
    const deniedNoteZh =
      input.deniedApprovalCount > 0
        ? `，其中 ${input.deniedApprovalCount} 单被人工驳回`
        : "";
    const deniedNoteEn =
      input.deniedApprovalCount > 0
        ? ` (${input.deniedApprovalCount} denied by reviewers)`
        : "";
    recs.push({
      code: "high_human_intervention",
      severity,
      titleZh: `人工审批介入率达 ${formatPct(evalResult.humanInterventionRate)}，建议优化权限边界以提升自治度`,
      titleEn: `Human approval intervention at ${formatPct(evalResult.humanInterventionRate)}; tune capability policies for higher autonomy`,
      detailZh: `近 ${windowDays} 天共触发 ${input.approvalCount} 次审批请求${deniedNoteZh}。建议将高频低风险动作收敛为只读能力或配置细粒度能力策略，并针对被驳回的工具调用补充操作禁忌约束。`,
      detailEn: `${input.approvalCount} approval request(s) were triggered in ${windowDays}d${deniedNoteEn}. Scope frequent low-risk actions to read-only capabilities or pre-approved policies, and add explicit prompt constraints for rejected tool calls.`,
      actionRoute: employeeRoute,
    });
  }

  if (input.totalSessions >= 3 && evalResult.deliverableRate < 0.35) {
    recs.push({
      code: "low_deliverable_yield",
      severity: "medium",
      titleZh: `交付物产出率仅 ${formatPct(evalResult.deliverableRate)}，建议固化结构化产出规范`,
      titleEn: `Low deliverable yield (${formatPct(evalResult.deliverableRate)}); standardize structured deliverable outputs`,
      detailZh: `${input.totalSessions} 次会话仅沉淀 ${input.deliverableCount} 份交付物。建议在员工人设中明确要求每轮任务产出可追踪的报告、清单或变更文件并声明交付物，提升结果复用价值。`,
      detailEn: `Only ${input.deliverableCount} deliverable(s) were produced across ${input.totalSessions} sessions. Instruct the employee to emit and declare structured reports, checklists, or workspace artifacts so outcomes remain auditable and reusable.`,
      actionRoute: employeeRoute,
    });
  }

  if (
    evalResult.costPriced &&
    evalResult.avgCostPerSessionMicroUsd >= 150_000
  ) {
    const severity: EmployeeRoiRecommendationSeverity =
      evalResult.avgCostPerSessionMicroUsd >= 500_000 ? "high" : "medium";
    const perDelivZh =
      evalResult.costPerDeliverableMicroUsd != null
        ? `，单交付物成本约 ${formatUsdFromMicro(evalResult.costPerDeliverableMicroUsd)}`
        : "";
    const perDelivEn =
      evalResult.costPerDeliverableMicroUsd != null
        ? ` (~${formatUsdFromMicro(evalResult.costPerDeliverableMicroUsd)} per deliverable)`
        : "";
    recs.push({
      code: "high_cost_per_session",
      severity,
      titleZh: `单次会话成本偏高（均耗 ${formatUsdFromMicro(evalResult.avgCostPerSessionMicroUsd)}），建议下调路由模型或精简上下文`,
      titleEn: `High per-session cost (avg ${formatUsdFromMicro(evalResult.avgCostPerSessionMicroUsd)}); consider lighter models or tighter context`,
      detailZh: `该员工单次会话均耗 ${formatUsdFromMicro(evalResult.avgCostPerSessionMicroUsd)}${perDelivZh}。建议将例行汇总/巡检路由至经济型模型、精简超长提示词，并利用 Prompt Cache 降低重复输入开销。`,
      detailEn: `Average session spend is ${formatUsdFromMicro(evalResult.avgCostPerSessionMicroUsd)}${perDelivEn}. Route routine checks to an economy model, trim verbose system prompts, and leverage prompt caching for repeated context.`,
      actionRoute: "/settings?tab=ai",
    });
  }

  if (evalResult.avgDurationMs >= 120_000) {
    const severity: EmployeeRoiRecommendationSeverity =
      evalResult.avgDurationMs >= 180_000 ? "medium" : "low";
    recs.push({
      code: "slow_turnaround",
      severity,
      titleZh: `平均完成耗时偏长（${formatDurationSeconds(evalResult.avgDurationMs)}），建议压缩多轮往返`,
      titleEn: `Slow average turnaround (${formatDurationSeconds(evalResult.avgDurationMs)}); reduce multi-turn overhead`,
      detailZh: `平均会话耗时达 ${formatDurationSeconds(evalResult.avgDurationMs)}。建议减少串行工具探测步数、为慢速查询限定时间窗，或选用更低延迟的推理模型。`,
      detailEn: `Sessions average ${formatDurationSeconds(evalResult.avgDurationMs)} end-to-end. Consolidate redundant tool probes, bound query time windows, or switch to a lower-latency model.`,
      actionRoute: employeeRoute,
    });
  }

  if (
    !evalResult.costPriced &&
    (input.totalTokensIn + input.totalTokensOut > 0 ||
      input.unpricedCallCount > 0)
  ) {
    recs.push({
      code: "unpriced_models",
      severity: "low",
      titleZh: "尚未匹配到模型单价，建议补齐 model_prices 以启用精确 ROI 核算",
      titleEn:
        "Model pricing not configured; add model_prices entries for exact ROI accounting",
      detailZh:
        "当前时间窗内已采集到 Token 用量但未命中模型价目表，成本维度暂按中性基准计分且不编造花费金额。请在 AI 设置中配置对应模型单价以获得准确的单交付物成本与回报倍数。",
      detailEn:
        "Token usage was recorded without matching model_prices entries, so cost is scored neutrally without fabricating spend. Configure model unit prices in AI Settings to unlock exact cost-per-deliverable and ROI multiples.",
      actionRoute: "/settings?tab=ai",
    });
  }

  if (
    evalResult.tier === "S" &&
    !recs.some((item) => item.severity === "high" || item.severity === "medium")
  ) {
    recs.push({
      code: "star_performer",
      severity: "low",
      titleZh: `标杆 S 档数字员工（综合 ${evalResult.effectivenessScore} 分），建议扩大团队复用与定时覆盖`,
      titleEn: `Top-tier S performer (score ${evalResult.effectivenessScore}); candidate to scale grants and scheduled coverage`,
      detailZh: `该员工保持 ${formatPct(evalResult.successRate)} 成功率与 ${formatPct(evalResult.deliverableRate)} 交付物产出率，近 ${windowDays} 天估算节省 ${evalResult.estimatedSavedHours} 人时。建议扩大成员授权范围或作为岗位模板推广至更多项目。`,
      detailEn: `Sustaining ${formatPct(evalResult.successRate)} success and ${formatPct(evalResult.deliverableRate)} deliverable yield with ~${evalResult.estimatedSavedHours}h saved over ${windowDays}d. Consider broadening team grants or replicating this persona across other projects.`,
      actionRoute: employeeRoute,
    });
  }

  recs.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  return recs.slice(0, MAX_RECOMMENDATIONS_PER_EMPLOYEE);
}

/**
 * 纯函数效能评分引擎：基于成功率、人工审批介入率、交付物产出率、平均耗时与单次微美元成本，
 * 评定 `S | A | B | needs_tuning` 档位、估算节省工时与单交付物成本，并输出中英文调优建议。
 */
export function scoreEmployeeRoi(
  input: EmployeeRoiMetricsInput,
  windowDays = DEFAULT_ROI_WINDOW_DAYS,
): EmployeeRoiEvaluation {
  const totalSessions = Math.max(0, Math.trunc(input.totalSessions));
  const succeededSessions = Math.max(0, Math.trunc(input.succeededSessions));
  const failedSessions = Math.max(0, Math.trunc(input.failedSessions ?? 0));
  const abortedSessions = Math.max(0, Math.trunc(input.abortedSessions ?? 0));
  const budgetExceededSessions = Math.max(
    0,
    Math.trunc(input.budgetExceededSessions ?? 0),
  );
  const inferredTerminal =
    succeededSessions +
    failedSessions +
    abortedSessions +
    budgetExceededSessions;
  const terminalSessions = Math.max(
    inferredTerminal,
    Math.trunc(input.terminalSessions ?? 0),
  );
  const autonomousRuns = Math.max(0, Math.trunc(input.autonomousRuns ?? 0));
  const interactiveChats = Math.max(0, Math.trunc(input.interactiveChats ?? 0));

  const deliverableCount = Math.max(0, Math.trunc(input.deliverableCount));
  const sessionsWithDeliverables = Math.min(
    totalSessions,
    Math.max(
      0,
      Math.trunc(
        input.sessionsWithDeliverables ??
          Math.min(totalSessions, deliverableCount),
      ),
    ),
  );
  const approvalCount = Math.max(0, Math.trunc(input.approvalCount));
  const sessionsWithApprovals = Math.min(
    totalSessions,
    Math.max(
      0,
      Math.trunc(
        input.sessionsWithApprovals ?? Math.min(totalSessions, approvalCount),
      ),
    ),
  );
  const deniedApprovalCount = Math.max(
    0,
    Math.trunc(input.deniedApprovalCount ?? 0),
  );

  const avgDurationMs = Math.max(0, Math.round(input.avgDurationMs));
  const hasDurationSamples =
    input.hasDurationSamples ?? (totalSessions > 0 && avgDurationMs > 0);
  const totalCostMicroUsd = Math.max(0, Math.round(input.totalCostMicroUsd));
  const costPriced = input.costPriced ?? totalCostMicroUsd > 0;
  const totalTokensIn = Math.max(0, Math.trunc(input.totalTokensIn ?? 0));
  const totalTokensOut = Math.max(0, Math.trunc(input.totalTokensOut ?? 0));
  const unpricedCallCount = Math.max(
    0,
    Math.trunc(input.unpricedCallCount ?? 0),
  );

  const successDenominator =
    terminalSessions > 0 ? terminalSessions : totalSessions;
  const successRate =
    successDenominator > 0
      ? roundTo(clamp01(succeededSessions / successDenominator), 4)
      : 0;
  const humanInterventionRate =
    totalSessions > 0
      ? roundTo(clamp01(sessionsWithApprovals / totalSessions), 4)
      : 0;
  const deliverableRate =
    totalSessions > 0
      ? roundTo(clamp01(sessionsWithDeliverables / totalSessions), 4)
      : 0;
  const deliverablesPerSession =
    totalSessions > 0 ? roundTo(deliverableCount / totalSessions, 2) : 0;

  const avgCostPerSessionMicroUsd =
    totalSessions > 0 && costPriced
      ? Math.round(totalCostMicroUsd / totalSessions)
      : 0;
  const costPerDeliverableMicroUsd =
    deliverableCount > 0 && costPriced
      ? Math.round(totalCostMicroUsd / deliverableCount)
      : null;

  const scoreBreakdown: EmployeeRoiScoreBreakdownDto =
    totalSessions === 0
      ? {
          successScore: 0,
          autonomyScore: 0,
          deliverableScore: 0,
          speedScore: 0,
          costScore: 0,
        }
      : {
          successScore: scoreSuccess(successRate),
          autonomyScore: scoreAutonomy(
            humanInterventionRate,
            approvalCount,
            deniedApprovalCount,
          ),
          deliverableScore: scoreDeliverables(deliverableRate),
          speedScore: scoreSpeed(avgDurationMs, hasDurationSamples),
          costScore: scoreCost(avgCostPerSessionMicroUsd, costPriced),
        };

  const effectivenessScore =
    totalSessions === 0
      ? 0
      : clampScore(
          scoreBreakdown.successScore * ROI_SCORE_WEIGHTS.success +
            scoreBreakdown.autonomyScore * ROI_SCORE_WEIGHTS.autonomy +
            scoreBreakdown.deliverableScore * ROI_SCORE_WEIGHTS.deliverable +
            scoreBreakdown.speedScore * ROI_SCORE_WEIGHTS.speed +
            scoreBreakdown.costScore * ROI_SCORE_WEIGHTS.cost,
        );

  const tier = resolveRoiTier({
    totalSessions,
    effectivenessScore,
    successRate,
    humanInterventionRate,
  });

  const { estimatedSavedHours, estimatedValueSavedMicroUsd } =
    estimateSavedHours({
      succeededSessions,
      autonomousRuns,
      interactiveChats,
      deliverableCount,
      approvalCount,
    });

  const roiMultiple =
    costPriced && totalCostMicroUsd > 0
      ? roundTo(estimatedValueSavedMicroUsd / totalCostMicroUsd, 2)
      : null;

  const recommendations = buildEmployeeRecommendations(
    {
      employeeId: input.employeeId,
      totalSessions,
      terminalSessions,
      succeededSessions,
      failedSessions,
      abortedSessions,
      budgetExceededSessions,
      deliverableCount,
      approvalCount,
      deniedApprovalCount,
      totalTokensIn,
      totalTokensOut,
      unpricedCallCount,
    },
    {
      tier,
      effectivenessScore,
      successRate,
      humanInterventionRate,
      deliverableRate,
      avgDurationMs,
      avgCostPerSessionMicroUsd,
      costPerDeliverableMicroUsd,
      costPriced,
      estimatedSavedHours,
    },
    clampWindowDays(windowDays),
  );

  return {
    tier,
    effectivenessScore,
    scoreBreakdown,
    successRate,
    humanInterventionRate,
    deliverableRate,
    deliverablesPerSession,
    avgDurationMs,
    avgCostPerSessionMicroUsd,
    costPerDeliverableMicroUsd,
    costPriced,
    estimatedSavedHours,
    estimatedValueSavedMicroUsd,
    roiMultiple,
    recommendations,
  };
}

interface UsageAccumulator {
  tokensIn: number;
  tokensOut: number;
  callCount: number;
  pricedCallCount: number;
  unpricedCallCount: number;
  totalCostMicroUsd: number;
}

/** 聚合各数据分区结果，构建完整的组织级数字员工 ROI 记分卡。 */
export function buildEmployeeRoiScorecard(
  input: BuildEmployeeRoiScorecardInput,
): EmployeeRoiScorecardDto {
  const windowDays = clampWindowDays(input.windowDays);
  const priceCatalog = buildPriceCatalog(input.prices);

  const sessionMap = new Map<string, EmployeeSessionAggregateRow>();
  for (const row of input.sessions) {
    const id = row.employeeId.trim().toLowerCase();
    if (!id) continue;
    sessionMap.set(id, row);
  }

  const deliverableMap = new Map<string, EmployeeDeliverableAggregateRow>();
  for (const row of input.deliverables) {
    const id = row.employeeId.trim().toLowerCase();
    if (!id) continue;
    deliverableMap.set(id, row);
  }

  const approvalMap = new Map<string, EmployeeApprovalAggregateRow>();
  for (const row of input.approvals) {
    const id = row.employeeId.trim().toLowerCase();
    if (!id) continue;
    approvalMap.set(id, row);
  }

  const usageMap = new Map<string, UsageAccumulator>();
  for (const row of input.usageLedger) {
    const id = row.employeeId.trim().toLowerCase();
    if (!id) continue;
    let acc = usageMap.get(id);
    if (!acc) {
      acc = {
        tokensIn: 0,
        tokensOut: 0,
        callCount: 0,
        pricedCallCount: 0,
        unpricedCallCount: 0,
        totalCostMicroUsd: 0,
      };
      usageMap.set(id, acc);
    }
    const calls = Math.max(0, Math.trunc(row.callCount));
    acc.tokensIn += Math.max(0, Math.trunc(row.tokensIn));
    acc.tokensOut += Math.max(0, Math.trunc(row.tokensOut));
    acc.callCount += calls;

    const price = lookupCatalogPrice(priceCatalog, row.providerId, row.model);
    const spend = computeTokensSpendMicroUsd(
      row.tokensIn,
      row.tokensOut,
      price,
      row.cachedTokens,
    );
    if (spend !== null) {
      acc.totalCostMicroUsd += spend;
      acc.pricedCallCount += calls > 0 ? calls : 1;
    } else {
      acc.unpricedCallCount += calls > 0 ? calls : 1;
    }
  }

  const rosterMap = new Map<string, EmployeeRosterRow>();
  for (const emp of input.employees) {
    const id = emp.employeeId.trim().toLowerCase();
    if (!id) continue;
    rosterMap.set(id, emp);
  }

  // 若 employee 分区降级或存在孤儿活跃会话，仍保留有会话事实的员工 ID（fail-open）。
  const allEmployeeIds = new Set<string>(rosterMap.keys());
  for (const id of sessionMap.keys()) {
    allEmployeeIds.add(id);
  }

  const items: EmployeeRoiItemDto[] = [];

  for (const normalizedId of allEmployeeIds) {
    const roster = rosterMap.get(normalizedId);
    const session = sessionMap.get(normalizedId);
    const deliverable = deliverableMap.get(normalizedId);
    const approval = approvalMap.get(normalizedId);
    const usage = usageMap.get(normalizedId);

    const totalSessions = session?.totalSessions ?? 0;

    // 已归档且在时间窗内零运行的员工不挤占在岗记分卡。
    if (roster?.status === "archived" && totalSessions === 0) {
      continue;
    }

    const avgDurationMs =
      session && session.durationSampleCount > 0
        ? Math.round(session.totalDurationMs / session.durationSampleCount)
        : 0;
    const hasDurationSamples = Boolean(
      session && session.durationSampleCount > 0,
    );

    const totalTokensIn =
      usage && usage.tokensIn > 0
        ? usage.tokensIn
        : (session?.totalTokensIn ?? 0);
    const totalTokensOut =
      usage && usage.tokensOut > 0
        ? usage.tokensOut
        : (session?.totalTokensOut ?? 0);
    const totalCostMicroUsd = usage?.totalCostMicroUsd ?? 0;
    const costPriced = (usage?.pricedCallCount ?? 0) > 0;
    const unpricedCallCount = usage?.unpricedCallCount ?? 0;

    const employeeId =
      roster?.employeeId ?? session?.employeeId ?? normalizedId;
    const evaluation = scoreEmployeeRoi(
      {
        employeeId,
        name: roster?.name,
        totalSessions,
        terminalSessions: session?.terminalSessions ?? 0,
        succeededSessions: session?.succeededSessions ?? 0,
        failedSessions: session?.failedSessions ?? 0,
        abortedSessions: session?.abortedSessions ?? 0,
        budgetExceededSessions: session?.budgetExceededSessions ?? 0,
        activeSessions: session?.activeSessions ?? 0,
        autonomousRuns: session?.autonomousRuns ?? 0,
        interactiveChats: session?.interactiveChats ?? 0,
        deliverableCount: deliverable?.totalDeliverables ?? 0,
        sessionsWithDeliverables: deliverable?.sessionsWithDeliverables ?? 0,
        approvalCount: approval?.totalApprovals ?? 0,
        sessionsWithApprovals: approval?.sessionsWithApprovals ?? 0,
        deniedApprovalCount: approval?.deniedApprovals ?? 0,
        pendingApprovalCount: approval?.pendingApprovals ?? 0,
        avgDurationMs,
        hasDurationSamples,
        totalCostMicroUsd,
        costPriced,
        unpricedCallCount,
        totalTokensIn,
        totalTokensOut,
      },
      windowDays,
    );

    items.push({
      employeeId,
      name: roster?.name ?? employeeId.slice(0, 8),
      title: roster?.title ?? null,
      avatar: roster?.avatar ?? null,
      grade: roster?.grade ?? "L1",
      status: roster?.status ?? "published",
      projectId: roster?.projectId ?? null,
      tier: evaluation.tier,
      effectivenessScore: evaluation.effectivenessScore,
      scoreBreakdown: evaluation.scoreBreakdown,
      totalSessions,
      terminalSessions: session?.terminalSessions ?? 0,
      succeededSessions: session?.succeededSessions ?? 0,
      failedSessions: session?.failedSessions ?? 0,
      abortedSessions: session?.abortedSessions ?? 0,
      budgetExceededSessions: session?.budgetExceededSessions ?? 0,
      activeSessions: session?.activeSessions ?? 0,
      autonomousRuns: session?.autonomousRuns ?? 0,
      interactiveChats: session?.interactiveChats ?? 0,
      successRate: evaluation.successRate,
      humanInterventionRate: evaluation.humanInterventionRate,
      deliverableRate: evaluation.deliverableRate,
      deliverableCount: deliverable?.totalDeliverables ?? 0,
      sessionsWithDeliverables: Math.min(
        totalSessions,
        deliverable?.sessionsWithDeliverables ?? 0,
      ),
      deliverablesPerSession: evaluation.deliverablesPerSession,
      approvalCount: approval?.totalApprovals ?? 0,
      sessionsWithApprovals: Math.min(
        totalSessions,
        approval?.sessionsWithApprovals ?? 0,
      ),
      deniedApprovalCount: approval?.deniedApprovals ?? 0,
      pendingApprovalCount: approval?.pendingApprovals ?? 0,
      avgDurationMs: evaluation.avgDurationMs,
      totalTokensIn,
      totalTokensOut,
      llmCallCount: usage?.callCount ?? 0,
      totalCostMicroUsd,
      avgCostPerSessionMicroUsd: evaluation.avgCostPerSessionMicroUsd,
      costPerDeliverableMicroUsd: evaluation.costPerDeliverableMicroUsd,
      costPriced: evaluation.costPriced,
      unpricedCallCount,
      estimatedSavedHours: evaluation.estimatedSavedHours,
      estimatedValueSavedMicroUsd: evaluation.estimatedValueSavedMicroUsd,
      roiMultiple: evaluation.roiMultiple,
      lastActiveAt: session?.lastActiveAt ?? null,
      recommendations: evaluation.recommendations,
    });
  }

  // 活跃员工在前，按综合得分降序、会话量降序、名称升序确定性排序。
  items.sort((a, b) => {
    const aActive = a.totalSessions > 0 ? 0 : 1;
    const bActive = b.totalSessions > 0 ? 0 : 1;
    if (aActive !== bActive) return aActive - bActive;
    if (b.effectivenessScore !== a.effectivenessScore) {
      return b.effectivenessScore - a.effectivenessScore;
    }
    if (b.totalSessions !== a.totalSessions) {
      return b.totalSessions - a.totalSessions;
    }
    return a.name.localeCompare(b.name);
  });

  const summary = buildSummary(items);
  const uniqueDegraded = Array.from(new Set(input.degradedSections));

  return {
    generatedAt: input.generatedAt,
    windowDays,
    summary,
    employees: items,
    methodology: {
      benchmarkHumanHourlyRateMicroUsd: BENCHMARK_HUMAN_HOURLY_RATE_MICRO_USD,
      weights: { ...ROI_SCORE_WEIGHTS },
    },
    degradedSections: uniqueDegraded,
  };
}

function buildSummary(
  items: readonly EmployeeRoiItemDto[],
): EmployeeRoiSummaryDto {
  const tierDistribution: EmployeeRoiTierDistributionDto = {
    S: 0,
    A: 0,
    B: 0,
    needs_tuning: 0,
  };

  let activeEmployees = 0;
  let totalSessions = 0;
  let totalTerminalSessions = 0;
  let succeededSessions = 0;
  let totalDeliverables = 0;
  let totalSessionsWithDeliverables = 0;
  let totalApprovals = 0;
  let totalSessionsWithApprovals = 0;
  let activeScoreSum = 0;
  let totalCostMicroUsd = 0;
  let anyCostPriced = false;
  let totalSavedHours = 0;
  let totalValueSavedMicroUsd = 0;

  for (const item of items) {
    tierDistribution[item.tier] += 1;
    totalSessions += item.totalSessions;
    totalTerminalSessions += item.terminalSessions;
    succeededSessions += item.succeededSessions;
    totalDeliverables += item.deliverableCount;
    totalSessionsWithDeliverables += item.sessionsWithDeliverables;
    totalApprovals += item.approvalCount;
    totalSessionsWithApprovals += item.sessionsWithApprovals;
    totalCostMicroUsd += item.totalCostMicroUsd;
    if (item.costPriced) anyCostPriced = true;
    totalSavedHours += item.estimatedSavedHours;
    totalValueSavedMicroUsd += item.estimatedValueSavedMicroUsd;

    if (item.totalSessions > 0) {
      activeEmployees += 1;
      activeScoreSum += item.effectivenessScore;
    }
  }

  const successDenominator =
    totalTerminalSessions > 0 ? totalTerminalSessions : totalSessions;
  const avgSuccessRate =
    successDenominator > 0
      ? roundTo(clamp01(succeededSessions / successDenominator), 4)
      : 0;
  const avgHumanInterventionRate =
    totalSessions > 0
      ? roundTo(clamp01(totalSessionsWithApprovals / totalSessions), 4)
      : 0;
  const avgDeliverableRate =
    totalSessions > 0
      ? roundTo(clamp01(totalSessionsWithDeliverables / totalSessions), 4)
      : 0;
  const avgEffectivenessScore =
    activeEmployees > 0 ? Math.round(activeScoreSum / activeEmployees) : 0;
  const avgCostPerSessionMicroUsd =
    totalSessions > 0 && anyCostPriced
      ? Math.round(totalCostMicroUsd / totalSessions)
      : 0;
  const costPerDeliverableMicroUsd =
    totalDeliverables > 0 && anyCostPriced
      ? Math.round(totalCostMicroUsd / totalDeliverables)
      : null;
  const totalEstimatedSavedHours = roundTo(totalSavedHours, 2);
  const overallRoiMultiple =
    anyCostPriced && totalCostMicroUsd > 0
      ? roundTo(totalValueSavedMicroUsd / totalCostMicroUsd, 2)
      : null;

  return {
    totalEmployees: items.length,
    activeEmployees,
    totalSessions,
    succeededSessions,
    totalDeliverables,
    totalApprovals,
    avgSuccessRate,
    avgHumanInterventionRate,
    avgDeliverableRate,
    avgEffectivenessScore,
    totalCostMicroUsd,
    avgCostPerSessionMicroUsd,
    costPerDeliverableMicroUsd,
    totalEstimatedSavedHours,
    totalEstimatedValueSavedMicroUsd: totalValueSavedMicroUsd,
    overallRoiMultiple,
    tierDistribution,
  };
}
