import {
  DEFAULT_RELIABILITY_LIMIT,
  DEFAULT_RELIABILITY_WINDOW_DAYS,
  ExecutorReliabilityBreakdownDto,
  ExecutorSkewDiagnosticDto,
  FlakinessGrade,
  MAX_RELIABILITY_LIMIT,
  MAX_RELIABILITY_WINDOW_DAYS,
  MIN_RELIABILITY_LIMIT,
  MIN_RELIABILITY_WINDOW_DAYS,
  TaskCurrentConfigSnapshotDto,
  TaskDiagnosisCode,
  TaskFlakinessReportDto,
  TaskReliabilityItemDto,
  TaskTuningPatchDto,
  TaskTuningSuggestionDto,
  TerminalOutcome,
  TuningSuggestionPriority,
  TuningSuggestionType,
} from "./dto/task-reliability.dto";

/** 执行器偏斜：疑似异常执行器最低失败率门槛（≥ 60%）。 */
export const EXECUTOR_SKEW_SUSPECT_MIN_FAILURE_RATE = 0.6;
/** 执行器偏斜：健康对照执行器最高失败率门槛（≤ 15%）。 */
export const EXECUTOR_SKEW_HEALTHY_MAX_FAILURE_RATE = 0.15;
/** 执行器偏斜：参与对照的每台执行器最少有效样本数，避免 1/1 噪声误报。 */
export const EXECUTOR_SKEW_MIN_RUNS_PER_EXECUTOR = 3;

/** 达到满置信度的样本执行次数（< 6 次按线性样本置信度平滑衰减）。 */
export const FLAKINESS_FULL_CONFIDENCE_RUNS = 6;
/** 单任务响应中最多保留的执行器明细条数，防大集群响应膨胀。 */
export const MAX_BREAKDOWN_EXECUTORS_PER_TASK = 10;

/** 与 CreateTaskDto / UpdateTaskDto 对齐的写面配置硬边界。 */
export const TASK_MAX_RETRY_UPPER_BOUND = 10;
export const TASK_TIMEOUT_MAX_SECONDS = 86_400;
export const TASK_RETRY_DELAY_MAX_SECONDS = 86_400;

/** 高超时风险摘要门槛。 */
export const HIGH_TIMEOUT_RATE_THRESHOLD = 0.15;
export const HIGH_TIMEOUT_MIN_COUNT = 2;

const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PRIORITY_RANK: Record<TuningSuggestionPriority, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

const SUGGESTION_TYPE_RANK: Record<TuningSuggestionType, number> = {
  executor_pinning: 0,
  timeout: 1,
  retry_policy: 2,
  retry_backoff: 3,
};

export interface TaskReliabilityAggregateInput {
  taskId: string;
  taskName: string;
  taskStatus: string;
  triggerType: string;
  timeoutSec: number;
  maxRetry: number;
  retryDelaySec: number;
  timeoutAction: string | null;
  pinnedExecutorId: string | null;
  totalRuns: number;
  successCount: number;
  failedCount: number;
  timeoutCount: number;
  transitionCount: number;
  flipCount: number;
  retryUsedRuns: number;
  avgDurationMs: number | null;
  p95DurationMs: number | null;
  maxDurationMs: number | null;
  lastOutcome: TerminalOutcome;
  lastExecutionAt: string | null;
}

export interface ExecutorReliabilityAggregateInput {
  taskId: string;
  executorKey: string;
  executorId: string | null;
  executorAddress: string | null;
  executorName: string | null;
  totalRuns: number;
  successCount: number;
  failedCount: number;
  timeoutCount: number;
  avgDurationMs: number | null;
}

export interface OutcomeTransitionStats {
  totalRuns: number;
  successCount: number;
  failedCount: number;
  timeoutCount: number;
  transitionCount: number;
  flipCount: number;
  flipRate: number;
}

export interface FlakinessScoreInput {
  totalRuns: number;
  failureRate: number;
  timeoutRate: number;
  flipRate: number;
  executorSkew: ExecutorSkewDiagnosticDto | null;
}

export interface TuningSuggestionInput {
  totalRuns: number;
  failedCount: number;
  timeoutCount: number;
  failureRate: number;
  timeoutRate: number;
  flipCount: number;
  transitionCount: number;
  flipRate: number;
  retryUsedRuns: number;
  avgDurationMs: number | null;
  p95DurationMs: number | null;
  maxDurationMs: number | null;
  currentConfig: TaskCurrentConfigSnapshotDto;
  executorSkew: ExecutorSkewDiagnosticDto | null;
}

export function clampReliabilityWindowDays(days?: number): number {
  if (typeof days !== "number" || !Number.isFinite(days)) {
    return DEFAULT_RELIABILITY_WINDOW_DAYS;
  }
  const intVal = Math.trunc(days);
  return Math.min(
    MAX_RELIABILITY_WINDOW_DAYS,
    Math.max(MIN_RELIABILITY_WINDOW_DAYS, intVal),
  );
}

export function clampReliabilityLimit(limit?: number): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) {
    return DEFAULT_RELIABILITY_LIMIT;
  }
  const intVal = Math.trunc(limit);
  return Math.min(
    MAX_RELIABILITY_LIMIT,
    Math.max(MIN_RELIABILITY_LIMIT, intVal),
  );
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function round4(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10_000) / 10_000;
}

function round1(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10) / 10;
}

function toNonNegativeInt(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.trunc(value);
}

function toSafeDurationMs(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return null;
  }
  if (value < 0) return null;
  return Math.round(value);
}

function formatPct(rate: number): string {
  return `${(clamp01(rate) * 100).toFixed(1)}%`;
}

function roundCleanSeconds(rawSeconds: number): number {
  const safe = Math.max(30, Math.ceil(rawSeconds));
  let rounded: number;
  if (safe <= 60) {
    rounded = Math.ceil(safe / 10) * 10;
  } else if (safe <= 600) {
    rounded = Math.ceil(safe / 30) * 30;
  } else if (safe <= 3600) {
    rounded = Math.ceil(safe / 60) * 60;
  } else {
    rounded = Math.ceil(safe / 300) * 300;
  }
  return Math.min(TASK_TIMEOUT_MAX_SECONDS, rounded);
}

/**
 * 纯函数计算按时间顺序排列的执行结果序列的 `success ↔ failed` 状态翻转率。
 * - `failed` 与 `timeout` 同归为失败态（对齐 `FAILED_EXECUTION_STATUSES`）；
 * - 非终态与人工终止态（pending/running/waiting/killed/cancelled）忽略不计。
 */
export function computeOutcomeTransitions(
  chronologicalStatuses: ReadonlyArray<string>,
): OutcomeTransitionStats {
  let totalRuns = 0;
  let successCount = 0;
  let failedCount = 0;
  let timeoutCount = 0;
  let flipCount = 0;
  let prevIsSuccess: boolean | null = null;

  for (const raw of chronologicalStatuses) {
    const status = raw.trim().toLowerCase();
    let isSuccess: boolean;
    if (status === "success") {
      isSuccess = true;
      successCount += 1;
    } else if (status === "failed") {
      isSuccess = false;
      failedCount += 1;
    } else if (status === "timeout") {
      isSuccess = false;
      failedCount += 1;
      timeoutCount += 1;
    } else {
      continue;
    }

    totalRuns += 1;
    if (prevIsSuccess !== null && prevIsSuccess !== isSuccess) {
      flipCount += 1;
    }
    prevIsSuccess = isSuccess;
  }

  const transitionCount = Math.max(0, totalRuns - 1);
  const flipRate =
    transitionCount > 0 ? round4(clamp01(flipCount / transitionCount)) : 0;

  return {
    totalRuns,
    successCount,
    failedCount,
    timeoutCount,
    transitionCount,
    flipCount,
    flipRate,
  };
}

/**
 * 计算综合抖动/脆弱度评分（0..100 整数）。
 *
 * 四项正交分量总和严格封顶 100：
 * 1. 状态翻转分量（0..48）：`48 * flipRate * sampleConfidence`，直接刻画 `success ↔ failed` 高频抖动；
 * 2. 失败脆弱分量（0..22）：`22 * max(4 * p * (1 - p), p) * sampleConfidence`，
 *    兼顾间歇抖动（p=0.5 峰值）与持续性故障（p=1.0 脆弱性）；
 * 3. 超时风险分量（0..18）：`18 * min(1, timeoutRate / 0.5) * sampleConfidence`；
 * 4. 执行器偏斜分量（0..12）：命中偏斜时按 `failureRateDelta` 加权。
 */
export function computeFlakinessScore(input: FlakinessScoreInput): number {
  const runs = toNonNegativeInt(input.totalRuns);
  if (runs === 0) return 0;

  const failureRate = clamp01(input.failureRate);
  const timeoutRate = clamp01(input.timeoutRate);
  const flipRate = clamp01(input.flipRate);

  // 低样本（< 6 次）线性衰减，避免 2 次执行出现 1 次偶发抖动就虚高霸榜。
  const sampleConfidence = Math.min(1, runs / FLAKINESS_FULL_CONFIDENCE_RUNS);

  const flipComponent = 48 * flipRate * sampleConfidence;
  const instability = Math.max(
    4 * failureRate * (1 - failureRate),
    failureRate,
  );
  const failureComponent = 22 * clamp01(instability) * sampleConfidence;
  const timeoutComponent =
    18 * Math.min(1, timeoutRate / 0.5) * sampleConfidence;
  const skewComponent = input.executorSkew?.detected
    ? 12 * Math.min(1, clamp01(input.executorSkew.failureRateDelta) / 0.75)
    : 0;

  const raw =
    flipComponent + failureComponent + timeoutComponent + skewComponent;
  return Math.min(100, Math.max(0, Math.round(raw)));
}

export function classifyFlakinessGrade(score: number): FlakinessGrade {
  if (score >= 70) return "critical";
  if (score >= 40) return "flaky";
  if (score >= 20) return "watch";
  return "healthy";
}

function buildExecutorBreakdownItem(
  row: ExecutorReliabilityAggregateInput,
): ExecutorReliabilityBreakdownDto {
  const totalRuns = toNonNegativeInt(row.totalRuns);
  const successCount = Math.min(totalRuns, toNonNegativeInt(row.successCount));
  const failedCount = Math.min(
    totalRuns - successCount,
    Math.max(0, toNonNegativeInt(row.failedCount)),
  );
  const timeoutCount = Math.min(
    failedCount,
    toNonNegativeInt(row.timeoutCount),
  );
  const failureRate = totalRuns > 0 ? round4(failedCount / totalRuns) : 0;
  const timeoutRate = totalRuns > 0 ? round4(timeoutCount / totalRuns) : 0;

  const trimmedName = row.executorName?.trim();
  const trimmedAddress = row.executorAddress?.trim() || null;
  const executorId = row.executorId?.trim() || null;
  const executorKey =
    row.executorKey?.trim() || executorId || trimmedAddress || "unknown";
  const executorName =
    trimmedName || trimmedAddress || executorId || executorKey;

  return {
    executorKey,
    executorId,
    executorAddress: trimmedAddress,
    executorName,
    totalRuns,
    successCount,
    failedCount,
    timeoutCount,
    failureRate,
    timeoutRate,
    avgDurationMs: toSafeDurationMs(row.avgDurationMs),
  };
}

/**
 * 识别同一任务的「执行器偏斜」：
 * - 存在执行器 A（样本数 ≥ 3）失败率 ≥ 60%，且
 * - 存在另一台执行器 B（样本数 ≥ 3）失败率 ≤ 15%。
 */
export function detectExecutorSkew(
  executors: ReadonlyArray<ExecutorReliabilityBreakdownDto>,
): ExecutorSkewDiagnosticDto | null {
  const eligible = executors.filter(
    (e) => e.totalRuns >= EXECUTOR_SKEW_MIN_RUNS_PER_EXECUTOR,
  );
  if (eligible.length < 2) return null;

  const suspects = eligible
    .filter((e) => e.failureRate >= EXECUTOR_SKEW_SUSPECT_MIN_FAILURE_RATE)
    .sort((a, b) => {
      if (b.failureRate !== a.failureRate) return b.failureRate - a.failureRate;
      if (b.failedCount !== a.failedCount) return b.failedCount - a.failedCount;
      if (b.totalRuns !== a.totalRuns) return b.totalRuns - a.totalRuns;
      return a.executorKey.localeCompare(b.executorKey);
    });

  if (suspects.length === 0) return null;
  const suspect = suspects[0];

  const healthyCandidates = eligible
    .filter(
      (e) =>
        e.executorKey !== suspect.executorKey &&
        e.failureRate <= EXECUTOR_SKEW_HEALTHY_MAX_FAILURE_RATE,
    )
    .sort((a, b) => {
      if (a.failureRate !== b.failureRate) return a.failureRate - b.failureRate;
      if (b.totalRuns !== a.totalRuns) return b.totalRuns - a.totalRuns;
      const durA = a.avgDurationMs ?? Number.MAX_SAFE_INTEGER;
      const durB = b.avgDurationMs ?? Number.MAX_SAFE_INTEGER;
      if (durA !== durB) return durA - durB;
      return a.executorKey.localeCompare(b.executorKey);
    });

  if (healthyCandidates.length === 0) return null;
  const healthy = healthyCandidates[0];

  const failureRateDelta = round4(
    clamp01(suspect.failureRate - healthy.failureRate),
  );
  const severity =
    suspect.failureRate >= 0.75 || failureRateDelta >= 0.65 ? "high" : "medium";

  const suspectPct = formatPct(suspect.failureRate);
  const healthyPct = formatPct(healthy.failureRate);

  return {
    detected: true,
    severity,
    suspectExecutor: suspect,
    healthyExecutor: healthy,
    failureRateDelta,
    summaryZh:
      `执行器「${suspect.executorName}」失败率高达 ${suspectPct}（${suspect.failedCount}/${suspect.totalRuns}），` +
      `而同任务在执行器「${healthy.executorName}」失败率仅 ${healthyPct}（${healthy.failedCount}/${healthy.totalRuns}），` +
      `疑似存在节点依赖、运行时环境、网络或凭据偏斜。`,
    summaryEn:
      `Executor "${suspect.executorName}" fails at ${suspectPct} (${suspect.failedCount}/${suspect.totalRuns}) ` +
      `while "${healthy.executorName}" fails at only ${healthyPct} (${healthy.failedCount}/${healthy.totalRuns}), ` +
      `indicating node-specific environment, dependency, network, or credential skew.`,
  };
}

function deriveDiagnosisCodes(input: {
  totalRuns: number;
  failedCount: number;
  timeoutCount: number;
  failureRate: number;
  timeoutRate: number;
  flipCount: number;
  transitionCount: number;
  flipRate: number;
  retryUsedRuns: number;
  executorSkew: ExecutorSkewDiagnosticDto | null;
}): TaskDiagnosisCode[] {
  const codes: TaskDiagnosisCode[] = [];
  if (input.flipCount >= 2 && input.flipRate >= 0.25) {
    codes.push("high_state_flip");
  }
  if (
    input.timeoutCount >= HIGH_TIMEOUT_MIN_COUNT &&
    input.timeoutRate >= HIGH_TIMEOUT_RATE_THRESHOLD
  ) {
    codes.push("high_timeout_rate");
  }
  if (input.executorSkew?.detected) {
    codes.push("executor_skew");
  }
  if (
    input.totalRuns >= 3 &&
    input.retryUsedRuns >= 2 &&
    input.retryUsedRuns / input.totalRuns >= 0.25 &&
    input.failedCount > 0
  ) {
    codes.push("retry_strain");
  }
  if (
    input.totalRuns >= 4 &&
    input.failureRate >= 0.9 &&
    input.flipRate < 0.15
  ) {
    codes.push("persistent_failure");
  }
  return codes;
}

/**
 * 基于任务当前配置与观测稳定性指标，自动生成具体可落地的调优建议
 * （重试次数 `maxRetry`、退避间隔 `retryDelay`、超时阈值 `timeout`/`timeoutAction`、执行器绑定 `executorId`）。
 */
export function generateTuningSuggestions(
  input: TuningSuggestionInput,
): TaskTuningSuggestionDto[] {
  const suggestions: TaskTuningSuggestionDto[] = [];
  const { currentConfig, executorSkew } = input;
  let effectiveTargetMaxRetry = currentConfig.maxRetry;

  // 1. 执行器偏斜隔离 / 固定绑定健康执行器
  if (executorSkew?.detected) {
    const { suspectExecutor, healthyExecutor } = executorSkew;
    const canPinHealthyUuid =
      !!healthyExecutor.executorId &&
      UUID_SHAPE_RE.test(healthyExecutor.executorId) &&
      healthyExecutor.executorId !== currentConfig.pinnedExecutorId;

    const currentValues: TaskTuningPatchDto = {};
    const recommendedValues: TaskTuningPatchDto = {};
    if (canPinHealthyUuid && healthyExecutor.executorId) {
      if (currentConfig.pinnedExecutorId) {
        currentValues.executorId = currentConfig.pinnedExecutorId;
      }
      recommendedValues.executorId = healthyExecutor.executorId;
    }

    suggestions.push({
      type: "executor_pinning",
      priority: "high",
      titleZh: canPinHealthyUuid
        ? `隔离异常执行器并临时固定至健康节点「${healthyExecutor.executorName}」`
        : `排查并隔离高失败执行器「${suspectExecutor.executorName}」`,
      titleEn: canPinHealthyUuid
        ? `Pin task temporarily to healthy executor "${healthyExecutor.executorName}"`
        : `Isolate high-failure executor "${suspectExecutor.executorName}"`,
      rationaleZh:
        `同任务在「${suspectExecutor.executorName}」失败率 ${formatPct(suspectExecutor.failureRate)}` +
        `（${suspectExecutor.failedCount}/${suspectExecutor.totalRuns}），在「${healthyExecutor.executorName}」仅 ` +
        `${formatPct(healthyExecutor.failureRate)}（${healthyExecutor.failedCount}/${healthyExecutor.totalRuns}）。` +
        (canPinHealthyUuid
          ? `建议先将任务 executorId 绑定至 ${healthyExecutor.executorId} 止血，同时检查异常节点的依赖包、运行时版本与网络连通性。`
          : `建议为异常节点添加反亲和标签或先将其下线排查依赖包、运行时版本与网络连通性。`),
      rationaleEn:
        `Failure rate is ${formatPct(suspectExecutor.failureRate)} (${suspectExecutor.failedCount}/${suspectExecutor.totalRuns}) on ` +
        `"${suspectExecutor.executorName}" versus ${formatPct(healthyExecutor.failureRate)} ` +
        `(${healthyExecutor.failedCount}/${healthyExecutor.totalRuns}) on "${healthyExecutor.executorName}". ` +
        (canPinHealthyUuid
          ? `Pin executorId to ${healthyExecutor.executorId} for immediate mitigation while auditing the suspect node's runtime, dependencies, and network.`
          : `Exclude the suspect node via anti-affinity tags or drain it while auditing its runtime, dependencies, and network.`),
      currentValues,
      recommendedValues,
    });
  }

  // 2. 超时阈值与超时后策略调优
  const hasTimeoutRisk =
    (input.timeoutCount >= HIGH_TIMEOUT_MIN_COUNT &&
      input.timeoutRate >= 0.1) ||
    (input.timeoutCount >= 1 && input.timeoutRate >= 0.2);

  if (hasTimeoutRisk) {
    const observedPeakMs =
      input.p95DurationMs ?? input.maxDurationMs ?? input.avgDurationMs ?? 0;
    const observedPeakSec =
      observedPeakMs > 0 ? Math.ceil(observedPeakMs / 1000) : 0;

    let recommendedTimeoutSec: number;
    if (currentConfig.timeout > 0) {
      const targetRaw = Math.max(
        Math.ceil(currentConfig.timeout * 1.5),
        observedPeakSec > 0 ? Math.ceil(observedPeakSec * 1.35) : 0,
      );
      recommendedTimeoutSec = roundCleanSeconds(
        Math.max(targetRaw, currentConfig.timeout + 30),
      );
    } else {
      recommendedTimeoutSec = roundCleanSeconds(
        observedPeakSec > 0 ? Math.ceil(observedPeakSec * 1.5) : 300,
      );
    }

    const recommendKillRetry =
      input.flipRate >= 0.25 && currentConfig.timeoutAction !== "kill_retry";

    const timeoutIncreased =
      currentConfig.timeout === 0 ||
      recommendedTimeoutSec > currentConfig.timeout;

    if (timeoutIncreased || recommendKillRetry) {
      const currentValues: TaskTuningPatchDto = {
        timeout: currentConfig.timeout,
      };
      const recommendedValues: TaskTuningPatchDto = {
        timeout: timeoutIncreased
          ? recommendedTimeoutSec
          : currentConfig.timeout,
      };
      if (recommendKillRetry) {
        currentValues.timeoutAction = currentConfig.timeoutAction ?? "kill";
        recommendedValues.timeoutAction = "kill_retry";
      }

      const peakLabelZh =
        observedPeakSec > 0 ? `观测 P95/峰值耗时约 ${observedPeakSec}s，` : "";
      const peakLabelEn =
        observedPeakSec > 0
          ? `Observed P95/peak duration is ~${observedPeakSec}s; `
          : "";

      suggestions.push({
        type: "timeout",
        priority: input.timeoutRate >= 0.25 ? "high" : "medium",
        titleZh:
          currentConfig.timeout > 0
            ? `将执行超时从 ${currentConfig.timeout}s 上调至 ${recommendedValues.timeout}s` +
              (recommendKillRetry ? "并启用超时重试（kill_retry）" : "")
            : `设置显式执行超时 ${recommendedValues.timeout}s` +
              (recommendKillRetry ? "并启用超时重试（kill_retry）" : ""),
        titleEn:
          currentConfig.timeout > 0
            ? `Increase timeout from ${currentConfig.timeout}s to ${recommendedValues.timeout}s` +
              (recommendKillRetry ? " and set timeoutAction=kill_retry" : "")
            : `Set explicit timeout to ${recommendedValues.timeout}s` +
              (recommendKillRetry ? " and set timeoutAction=kill_retry" : ""),
        rationaleZh:
          `近窗超时率达 ${formatPct(input.timeoutRate)}（${input.timeoutCount}/${input.totalRuns} 次）。` +
          `${peakLabelZh}建议将 timeout 调整为 ${recommendedValues.timeout}s 以预留 ≥35% 长尾缓冲` +
          (recommendKillRetry
            ? `；由于超时呈间歇性（翻转率 ${formatPct(input.flipRate)}），建议将 timeoutAction 设为 kill_retry 自动兑现重试预算。`
            : "。"),
        rationaleEn:
          `Timeout rate reached ${formatPct(input.timeoutRate)} (${input.timeoutCount}/${input.totalRuns} runs). ` +
          `${peakLabelEn}set timeout to ${recommendedValues.timeout}s to leave ≥35% tail-latency headroom` +
          (recommendKillRetry
            ? `, and switch timeoutAction to kill_retry since timeouts are intermittent (flip rate ${formatPct(input.flipRate)}).`
            : "."),
        currentValues,
        recommendedValues,
      });
    }
  }

  // 3. 重试次数（maxRetry）调优：区分「瞬态抖动需加试」与「确定性持续失败需快速失败」
  const isTransientFlaky =
    input.flipCount >= 2 && input.flipRate >= 0.2 && input.failureRate < 0.9;
  const isPersistentFailure =
    input.totalRuns >= 4 && input.failureRate >= 0.9 && input.flipRate < 0.15;

  if (isTransientFlaky) {
    let recommendedMaxRetry: number | null = null;
    if (currentConfig.maxRetry === 0) {
      recommendedMaxRetry = input.flipRate >= 0.4 ? 3 : 2;
    } else if (
      currentConfig.maxRetry < 5 &&
      (input.flipRate >= 0.35 ||
        (input.retryUsedRuns > 0 && input.failureRate >= 0.2))
    ) {
      recommendedMaxRetry = Math.min(
        5,
        Math.min(
          TASK_MAX_RETRY_UPPER_BOUND,
          Math.max(currentConfig.maxRetry + 2, 3),
        ),
      );
    }

    if (
      recommendedMaxRetry !== null &&
      recommendedMaxRetry > currentConfig.maxRetry
    ) {
      effectiveTargetMaxRetry = recommendedMaxRetry;
      suggestions.push({
        type: "retry_policy",
        priority:
          currentConfig.maxRetry === 0 || input.flipRate >= 0.45
            ? "high"
            : "medium",
        titleZh: `将最大重试次数（maxRetry）从 ${currentConfig.maxRetry} 调整至 ${recommendedMaxRetry}`,
        titleEn: `Increase maxRetry from ${currentConfig.maxRetry} to ${recommendedMaxRetry}`,
        rationaleZh:
          `任务状态在成功与失败间频繁翻转（翻转率 ${formatPct(input.flipRate)}，${input.flipCount}/${input.transitionCount} 次切换，失败率 ${formatPct(input.failureRate)}），` +
          `呈现典型瞬态故障特征。将 maxRetry 调整至 ${recommendedMaxRetry} 可显著吸收偶发网络/上游抖动。`,
        rationaleEn:
          `Frequent success↔failed transitions detected (flip rate ${formatPct(input.flipRate)}, ${input.flipCount}/${input.transitionCount} transitions, failure rate ${formatPct(input.failureRate)}), ` +
          `indicating transient failures. Raising maxRetry to ${recommendedMaxRetry} improves recovery without risking queue exhaustion.`,
        currentValues: { maxRetry: currentConfig.maxRetry },
        recommendedValues: { maxRetry: recommendedMaxRetry },
      });
    }
  } else if (isPersistentFailure && currentConfig.maxRetry > 1) {
    const failFastRetry = 1;
    effectiveTargetMaxRetry = failFastRetry;
    suggestions.push({
      type: "retry_policy",
      priority: "medium",
      titleZh: `持续性失败建议将 maxRetry 从 ${currentConfig.maxRetry} 收敛至 ${failFastRetry}（快速失败）`,
      titleEn: `Lower maxRetry from ${currentConfig.maxRetry} to ${failFastRetry} to fail fast`,
      rationaleZh:
        `窗口内失败率高达 ${formatPct(input.failureRate)}（${input.failedCount}/${input.totalRuns}）且几乎无成功翻转（翻转率 ${formatPct(input.flipRate)}），` +
        `属于确定性故障而非偶发抖动。当前 maxRetry=${currentConfig.maxRetry} 会重复占用执行器槽位，建议先降为 ${failFastRetry} 并优先修复脚本/依赖根因。`,
      rationaleEn:
        `Failure rate is ${formatPct(input.failureRate)} (${input.failedCount}/${input.totalRuns}) with minimal recovery transitions (flip rate ${formatPct(input.flipRate)}), ` +
        `pointing to a deterministic defect rather than transient flakiness. Reduce maxRetry from ${currentConfig.maxRetry} to ${failFastRetry} to avoid wasting executor slots while fixing the root cause.`,
      currentValues: { maxRetry: currentConfig.maxRetry },
      recommendedValues: { maxRetry: failFastRetry },
    });
  }

  // 4. 重试退避间隔（retryDelay）调优
  const needsBackoffTuning =
    effectiveTargetMaxRetry > 0 &&
    !isPersistentFailure &&
    (isTransientFlaky ||
      hasTimeoutRisk ||
      (input.retryUsedRuns > 0 && input.failedCount > 0));

  if (needsBackoffTuning) {
    let targetDelaySec: number | null = null;
    if (input.flipRate >= 0.5 || input.timeoutRate >= 0.2) {
      if (currentConfig.retryDelay < 30) {
        targetDelaySec = Math.min(
          300,
          Math.max(30, currentConfig.retryDelay * 2),
        );
      } else if (
        currentConfig.retryDelay < 60 &&
        input.retryUsedRuns >= 2 &&
        input.failureRate >= 0.35
      ) {
        targetDelaySec = 60;
      }
    } else if (currentConfig.retryDelay < 15) {
      targetDelaySec = Math.min(
        180,
        Math.max(15, currentConfig.retryDelay * 2),
      );
    }

    if (
      targetDelaySec !== null &&
      targetDelaySec > currentConfig.retryDelay &&
      targetDelaySec <= TASK_RETRY_DELAY_MAX_SECONDS
    ) {
      const secondAttemptSec = targetDelaySec * 2;
      suggestions.push({
        type: "retry_backoff",
        priority: currentConfig.retryDelay === 0 ? "medium" : "low",
        titleZh: `将重试初始退避（retryDelay）从 ${currentConfig.retryDelay}s 调整至 ${targetDelaySec}s`,
        titleEn: `Increase retryDelay backoff from ${currentConfig.retryDelay}s to ${targetDelaySec}s`,
        rationaleZh:
          currentConfig.retryDelay === 0
            ? `当前 retryDelay=0s（立即重试），下游限流或瞬时拥塞尚未恢复即再次冲击。建议设为 ${targetDelaySec}s，配合调度器指数退避抖动（约 ${targetDelaySec}s → ${secondAttemptSec}s…）错开故障波峰。`
            : `当前 retryDelay=${currentConfig.retryDelay}s 在高抖动/超时场景下偏短，建议提升至 ${targetDelaySec}s 以拉长退避窗口（约 ${targetDelaySec}s → ${secondAttemptSec}s…），降低连续重试失败率。`,
        rationaleEn:
          currentConfig.retryDelay === 0
            ? `retryDelay is currently 0s (immediate retry), which can hammer rate-limited or congested downstreams. Set retryDelay to ${targetDelaySec}s to activate jittered exponential backoff (~${targetDelaySec}s → ${secondAttemptSec}s...).`
            : `Current retryDelay (${currentConfig.retryDelay}s) is short for the observed flakiness/timeout profile. Raise retryDelay to ${targetDelaySec}s (~${targetDelaySec}s → ${secondAttemptSec}s...) to give transient faults time to recover.`,
        currentValues: { retryDelay: currentConfig.retryDelay },
        recommendedValues: { retryDelay: targetDelaySec },
      });
    }
  }

  suggestions.sort((a, b) => {
    const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (pDiff !== 0) return pDiff;
    return SUGGESTION_TYPE_RANK[a.type] - SUGGESTION_TYPE_RANK[b.type];
  });

  return suggestions;
}

export function buildTaskReliabilityItem(
  task: TaskReliabilityAggregateInput,
  rawExecutors: ReadonlyArray<ExecutorReliabilityAggregateInput>,
): TaskReliabilityItemDto {
  const totalRuns = toNonNegativeInt(task.totalRuns);
  const successCount = Math.min(totalRuns, toNonNegativeInt(task.successCount));
  const failedCount = Math.min(
    totalRuns - successCount,
    Math.max(0, toNonNegativeInt(task.failedCount)),
  );
  const timeoutCount = Math.min(
    failedCount,
    toNonNegativeInt(task.timeoutCount),
  );
  const transitionCount = Math.min(
    Math.max(0, totalRuns - 1),
    toNonNegativeInt(task.transitionCount),
  );
  const flipCount = Math.min(transitionCount, toNonNegativeInt(task.flipCount));
  const retryUsedRuns = Math.min(
    totalRuns,
    toNonNegativeInt(task.retryUsedRuns),
  );

  const failureRate = totalRuns > 0 ? round4(failedCount / totalRuns) : 0;
  const timeoutRate = totalRuns > 0 ? round4(timeoutCount / totalRuns) : 0;
  const flipRate =
    transitionCount > 0 ? round4(flipCount / transitionCount) : 0;
  const retryUsageRate = totalRuns > 0 ? round4(retryUsedRuns / totalRuns) : 0;

  const avgDurationMs = toSafeDurationMs(task.avgDurationMs);
  const p95DurationMs = toSafeDurationMs(task.p95DurationMs);
  const maxDurationMs = toSafeDurationMs(task.maxDurationMs);

  const executorBreakdownAll = rawExecutors
    .map(buildExecutorBreakdownItem)
    .filter((e) => e.totalRuns > 0)
    .sort((a, b) => {
      if (b.failureRate !== a.failureRate) return b.failureRate - a.failureRate;
      if (b.failedCount !== a.failedCount) return b.failedCount - a.failedCount;
      if (b.totalRuns !== a.totalRuns) return b.totalRuns - a.totalRuns;
      return a.executorKey.localeCompare(b.executorKey);
    });

  const executorSkew = detectExecutorSkew(executorBreakdownAll);

  // 确保命中偏斜的健康对照执行器即使不在按失败率降序的前 10 中也能被看到。
  let executorBreakdown = executorBreakdownAll.slice(
    0,
    MAX_BREAKDOWN_EXECUTORS_PER_TASK,
  );
  if (
    executorSkew?.detected &&
    !executorBreakdown.some(
      (e) => e.executorKey === executorSkew.healthyExecutor.executorKey,
    )
  ) {
    executorBreakdown = [
      ...executorBreakdown.slice(0, MAX_BREAKDOWN_EXECUTORS_PER_TASK - 1),
      executorSkew.healthyExecutor,
    ];
  }

  const flakinessScore = computeFlakinessScore({
    totalRuns,
    failureRate,
    timeoutRate,
    flipRate,
    executorSkew,
  });
  const grade = classifyFlakinessGrade(flakinessScore);

  const currentConfig: TaskCurrentConfigSnapshotDto = {
    timeout: toNonNegativeInt(task.timeoutSec),
    maxRetry: Math.min(
      TASK_MAX_RETRY_UPPER_BOUND,
      toNonNegativeInt(task.maxRetry),
    ),
    retryDelay: Math.min(
      TASK_RETRY_DELAY_MAX_SECONDS,
      toNonNegativeInt(task.retryDelaySec),
    ),
    timeoutAction: task.timeoutAction?.trim() || null,
    pinnedExecutorId: task.pinnedExecutorId?.trim() || null,
  };

  const diagnosisCodes = deriveDiagnosisCodes({
    totalRuns,
    failedCount,
    timeoutCount,
    failureRate,
    timeoutRate,
    flipCount,
    transitionCount,
    flipRate,
    retryUsedRuns,
    executorSkew,
  });

  const suggestions = generateTuningSuggestions({
    totalRuns,
    failedCount,
    timeoutCount,
    failureRate,
    timeoutRate,
    flipCount,
    transitionCount,
    flipRate,
    retryUsedRuns,
    avgDurationMs,
    p95DurationMs,
    maxDurationMs,
    currentConfig,
    executorSkew,
  });

  return {
    taskId: task.taskId,
    taskName: task.taskName,
    taskStatus: task.taskStatus,
    triggerType: task.triggerType,
    flakinessScore,
    grade,
    totalRuns,
    successCount,
    failedCount,
    timeoutCount,
    failureRate,
    timeoutRate,
    flipCount,
    transitionCount,
    flipRate,
    retryUsedRuns,
    retryUsageRate,
    avgDurationMs,
    p95DurationMs,
    maxDurationMs,
    lastOutcome: task.lastOutcome,
    lastExecutionAt: task.lastExecutionAt,
    diagnosisCodes,
    currentConfig,
    executorSkew,
    executorBreakdown,
    suggestions,
  };
}

export function buildTaskFlakinessReport(
  tasks: ReadonlyArray<TaskReliabilityAggregateInput>,
  executorsByTask: ReadonlyMap<
    string,
    ReadonlyArray<ExecutorReliabilityAggregateInput>
  >,
  options: {
    now?: Date;
    windowDays?: number;
    limit?: number;
    truncated?: boolean;
  } = {},
): TaskFlakinessReportDto {
  const now = options.now ?? new Date();
  const windowDays = clampReliabilityWindowDays(options.windowDays);
  const limit = clampReliabilityLimit(options.limit);

  const scoredItems = tasks
    .filter((t) => toNonNegativeInt(t.totalRuns) > 0)
    .map((task) =>
      buildTaskReliabilityItem(task, executorsByTask.get(task.taskId) ?? []),
    );

  scoredItems.sort((a, b) => {
    if (b.flakinessScore !== a.flakinessScore) {
      return b.flakinessScore - a.flakinessScore;
    }
    const skewA = a.executorSkew?.detected ? 1 : 0;
    const skewB = b.executorSkew?.detected ? 1 : 0;
    if (skewB !== skewA) return skewB - skewA;
    if (b.flipRate !== a.flipRate) return b.flipRate - a.flipRate;
    if (b.failureRate !== a.failureRate) return b.failureRate - a.failureRate;
    if (b.totalRuns !== a.totalRuns) return b.totalRuns - a.totalRuns;
    return a.taskId.localeCompare(b.taskId);
  });

  let totalExecutionsAnalyzed = 0;
  let flakyTaskCount = 0;
  let criticalTaskCount = 0;
  let executorSkewTaskCount = 0;
  let highTimeoutTaskCount = 0;
  let totalScore = 0;

  for (const item of scoredItems) {
    totalExecutionsAnalyzed += item.totalRuns;
    totalScore += item.flakinessScore;
    if (item.flakinessScore >= 40) flakyTaskCount += 1;
    if (item.flakinessScore >= 70) criticalTaskCount += 1;
    if (item.executorSkew?.detected) executorSkewTaskCount += 1;
    if (
      item.timeoutCount >= HIGH_TIMEOUT_MIN_COUNT &&
      item.timeoutRate >= HIGH_TIMEOUT_RATE_THRESHOLD
    ) {
      highTimeoutTaskCount += 1;
    }
  }

  const items = scoredItems.slice(0, limit);
  const avgFlakinessScore =
    scoredItems.length > 0 ? round1(totalScore / scoredItems.length) : 0;

  return {
    generatedAt: now.toISOString(),
    windowDays,
    limit,
    summary: {
      analyzedTaskCount: scoredItems.length,
      returnedTaskCount: items.length,
      totalExecutionsAnalyzed,
      flakyTaskCount,
      criticalTaskCount,
      executorSkewTaskCount,
      highTimeoutTaskCount,
      avgFlakinessScore,
      truncated: Boolean(options.truncated),
    },
    items,
  };
}
