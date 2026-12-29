/**
 * Wave 60 · R16 净室：审批执行期连续复核的**工具层适配**。
 *
 * 纯判定在 `runtime/approval-execution-recheck.ts`（无 IO）；本文件只做两件
 * 不能放进纯函数的事：
 *   1. 读最新审批行（fail-closed：读取异常 → uncertain）；
 *   2. 长执行的周期复核调度（注入 timing，测试不用等真实时间）。
 */
import {
  evaluateApprovalRecheck,
  type ApprovalRecheckResult,
  type ApprovalRecheckSnapshot,
} from "../runtime/approval-execution-recheck";

/** 读审批单的最小端口（AgentApprovalsService.findByKey 的结构子集）。 */
export interface ApprovalRecheckReadPort {
  findByKey(
    approvalKey: string,
  ): Promise<(ApprovalRecheckSnapshot & { approvalKey?: string }) | null>;
}

export interface ApprovalRecheckLoggerPort {
  warn(message: string): void;
}

/** 复核调度参数：now 供过期判定；intervalMs <= 0 关闭周期复核。 */
export interface ApprovalRecheckTiming {
  now: () => Date;
  intervalMs: number;
}

export interface ApprovalRecheckRunOptions {
  /** 本次调用是否已通过 consume 领取了这张一次性单（consumed 为正常态）。 */
  claimedByThisCall: boolean;
  /** 按生效参数现算的 argsDigest；有 modifiedArgs 改参批准时传 null。 */
  expectedArgsDigest: string | null;
}

/**
 * 读最新审批行并求值（fail-closed）。
 *
 * 只接受**确实是这张票**的行：装配替身的 findByKey 可能返回无关行
 * （approvalKey 不匹配）——那不能当作本票的最新事实，回退到调用方快照。
 */
export async function recheckApprovalExecutionNow(
  read: ApprovalRecheckReadPort,
  logger: ApprovalRecheckLoggerPort,
  approvalKey: string,
  fallback: ApprovalRecheckSnapshot | null,
  opts: ApprovalRecheckRunOptions,
  currentPolicyFingerprint: string | null,
  now: Date,
): Promise<ApprovalRecheckResult> {
  let fresh: (ApprovalRecheckSnapshot & { approvalKey?: string }) | null = null;
  try {
    fresh = await read.findByKey(approvalKey);
  } catch (err: unknown) {
    logger.warn(
      `Agent approval execution recheck read failed (fail-closed): approval=${approvalKey} — ` +
        `${err instanceof Error ? err.message : String(err)}`,
    );
    return {
      decision: "uncertain",
      reason: "read_error",
      permit: false,
      approvalStatus: null,
      message: "复核读取审批单失败（fail-closed）：无法证明授权仍成立。",
    };
  }
  const freshKey = fresh?.approvalKey;
  const usableFresh =
    fresh && (freshKey === undefined || freshKey === approvalKey)
      ? fresh
      : null;
  return evaluateApprovalRecheck({
    approval: usableFresh ?? fallback ?? null,
    currentPolicyFingerprint,
    now,
    claimedByThisCall: opts.claimedByThisCall,
    expectedArgsDigest: opts.expectedArgsDigest,
  });
}

export interface ApprovalRecheckWatch {
  /** 停止周期复核（执行结束后必须调用；幂等）。 */
  stop(): void;
  /** 已观测到的复核失败（null = 仍通过/未触发）。 */
  failure(): ApprovalRecheckResult | null;
}

/**
 * 长执行的周期复核：每 intervalMs 读一次最新审批行并求值；一旦失效即
 * 回调 onRevoked（仅一次）并停止定时器。
 */
export function startApprovalExecutionWatch(input: {
  approvalKey: string;
  fallback: ApprovalRecheckSnapshot | null;
  opts: ApprovalRecheckRunOptions;
  timing: ApprovalRecheckTiming;
  read: ApprovalRecheckReadPort;
  logger: ApprovalRecheckLoggerPort;
  currentPolicyFingerprint: () => string | null;
  onRevoked: (result: ApprovalRecheckResult) => void;
}): ApprovalRecheckWatch {
  let failed: ApprovalRecheckResult | null = null;
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  const stop = () => {
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };
  const intervalMs = input.timing.intervalMs;
  if (Number.isFinite(intervalMs) && intervalMs > 0) {
    timer = setInterval(() => {
      if (stopped || failed) return;
      void recheckApprovalExecutionNow(
        input.read,
        input.logger,
        input.approvalKey,
        input.fallback,
        input.opts,
        input.currentPolicyFingerprint(),
        input.timing.now(),
      )
        .then((verdictNow) => {
          if (stopped || failed) return;
          if (verdictNow.permit) return;
          failed = verdictNow;
          stop();
          input.onRevoked(verdictNow);
        })
        .catch(() => {
          /* recheckApprovalExecutionNow 内部已 fail-closed，不会走到这里 */
        });
    }, intervalMs);
    const timerWithUnref = timer as unknown as { unref?: () => void };
    if (typeof timerWithUnref.unref === "function") timerWithUnref.unref();
  }
  return {
    stop,
    failure: () => failed,
  };
}
