/**
 * R7 · task-30：执行终止语义的**唯一出口**。
 *
 * 收敛前「这个执行该怎么结束」散在三处、各自判断：
 *   ① `runProcess` 入口的 abort 闸（拒绝启动文案按 `killedByRequest` 分支）；
 *   ② 树杀（kill 端点单执行 `killProcessTree` / 停机 `killRunningTaskProcesses` 全表）；
 *   ③ 归因（`runTask` 的 killed/signaled 分支、`runPrepared` 的 killed/停机分支）。
 * 本模块把三件事收进同一张 reason 表：调用方只给 reason（或读 entry 上已落下的
 * reason），不再各自判断「谁在什么时候杀、杀什么、上报什么」。
 *
 * ## 行为表（收敛前逐条核对；收敛后逐字保持，不新增语义）
 *
 * | reason | 触发入口 | 标记 | 杀什么 | 终态上报 |
 * |---|---|---|---|---|
 * | `killed_by_request` | kill 端点 | `killedByRequest=true`、`aborted=true`、`abortController.abort()` | 本执行登记在 `runningTaskProcesses` 的进程组（`killProcessTree(SIGKILL)`，不摘表——摘表仍由 close 的 unregister 做） | `failureReason=killed`；未启动文案「已按中台请求终止该执行」/ 运行中文案「任务进程树已按中台请求终止」 |
 * | `executor_shutdown` | 停机 grace 到期（abortAllLiveExecutions） | `aborted=true`、`abortController.abort()`（**不置** killedByRequest） | 本函数**不**树杀：prepare 阶段子进程由 abort signal 杀；任务进程组由同一 grace 步骤的 `killRunningTaskProcesses()` 全表回收 | prepare 阶段 `failureReason=executor_restart` + 「执行器正在停机，该执行尚未开始」；运行阶段保持进程退出文案，signal 归因为 `unknown`（既有中性值，避免 admin 的 TIMEOUT_PATTERN 误判） |
 *
 * 为什么停机树杀是登记表级 sweep 而不是逐 entry 杀：`runningTaskProcesses` 还包含
 * `pid-<pid>` 这类没有 live entry 的键，且 sweep 是「宽限到期」这一时刻的整体动作
 * （返回值用于停机日志的 killed 计数）。把它留在同一模块的 `killRunningTaskProcesses`
 * 里，语义仍只有一个来源；`abortExecution` 对停机 reason 只做标记，与收敛前
 * `abortAllLiveExecutions` 的行为逐字一致。
 *
 * ## 归因表（`abortFailureReason`）
 *
 * | reason | 阶段 | signaled | failureReason |
 * |---|---|---|---|
 * | `killed_by_request` | 任意 | 任意 | `killed`（kill 优先于信号） |
 * | 任意 | 任意 | true | `unknown`（既有中性值：外部 SIGKILL / OOM / 停机树杀） |
 * | `executor_shutdown` | prepare | false | `executor_restart`（停机可归因，可重试） |
 * | 其它（未 abort / 停机运行阶段未命中信号） | 任意 | false | `null` → 调用方走文本分类器 / admin 兜底 |
 */
import type { ChildProcess } from 'child_process';
import type { CallbackFailureReason } from '../callback';
import { killProcessTree } from '../run-command';

/** 一条执行被终止的原因。kill 端点与停机 drain 是仅有的两种来源。 */
export type ExecutionAbortReason = 'killed_by_request' | 'executor_shutdown';

/** 终态归因所在阶段：prepare 阶段尚未 spawn；running 阶段已有进程退出细节。 */
export type AbortPhase = 'prepare' | 'running';

/** `abortExecution` 需要的最小执行状态面（execute.ts 的 ExecutionEntry 结构兼容）。 */
export interface AbortableExecution {
  executionId: string;
  aborted: boolean;
  abortController: AbortController;
  killedByRequest: boolean;
}

/** 未启动阶段（runProcess 入口闸）的拒绝文案：按 reason 唯一决定。 */
const REFUSAL_MESSAGES: Record<ExecutionAbortReason, string> = {
  killed_by_request: '任务已按中台请求终止（任务进程尚未启动）',
  executor_shutdown: '执行器正在停机，该执行尚未启动',
};

/** prepare 阶段终态的文案：按 reason 唯一决定。 */
const PREPARE_MESSAGES: Record<ExecutionAbortReason, string> = {
  killed_by_request: '已按中台请求终止该执行',
  executor_shutdown: '执行器正在停机，该执行尚未开始',
};

/** running 阶段终态的文案；停机路径保留进程退出文案（describeProcessExit），故缺省。 */
const RUNNING_MESSAGES: Partial<Record<ExecutionAbortReason, string>> = {
  killed_by_request: '任务进程树已按中台请求终止',
};

/** Live task child processes keyed by executionId — lets graceful shutdown kill
 *  detached process groups instead of orphaning them on exit, and lets the kill
 *  endpoint find the process tree of one execution. */
const runningTaskProcesses = new Map<string, ChildProcess>();

/** 登记一个任务子进程（`pid` 缺失的 spawn 失败句柄不入表，保持旧语义）。 */
export function registerRunningTaskProcess(key: string, proc: ChildProcess): boolean {
  if (proc.pid === undefined) return false;
  runningTaskProcesses.set(key, proc);
  return true;
}

/** 摘除登记（close / error 的 unregister；对不存在的键是 no-op）。 */
export function unregisterRunningTaskProcess(key: string): void {
  runningTaskProcesses.delete(key);
}

/** 当前登记的任务进程数（仅测试/诊断用）。 */
export function runningTaskProcessCount(): number {
  return runningTaskProcesses.size;
}

export interface AbortOutcome {
  reason: ExecutionAbortReason;
  /** 本次调用是否首次进入 abort（重复调用为 false，供停机 sweep 计数）。 */
  firstAbort: boolean;
  /** 是否树杀了本执行登记的进程组（仅 killed_by_request 可能为 true）。 */
  killedProcess: boolean;
}

/**
 * **唯一出口**：决定并执行「这个执行该怎么结束」。
 *
 * - `killed_by_request`：置标记 + abort signal + 立即树杀本执行登记的进程组；
 * - `executor_shutdown`：只置标记 + abort signal（prepare 子进程随 signal 死，
 *   任务进程组由 grace-expiry 的 `killRunningTaskProcesses()` 统一回收）。
 *
 * 幂等：重复调用不重复 abort 信号；`firstAbort` 表达「本次是否首次」。
 * kill 在 shutdown 之后到达时仍会把 reason 升级为 killed（与旧 kill 端点
 * 无条件置 `killedByRequest` 的行为一致）。
 */
export function abortExecution(
  entry: AbortableExecution,
  reason: ExecutionAbortReason,
): AbortOutcome {
  const firstAbort = !entry.aborted;
  entry.aborted = true;
  if (reason === 'killed_by_request') entry.killedByRequest = true;
  if (!entry.abortController.signal.aborted) entry.abortController.abort();

  let killedProcess = false;
  if (reason === 'killed_by_request') {
    const proc = runningTaskProcesses.get(entry.executionId);
    if (proc) {
      killProcessTree(proc, 'SIGKILL');
      killedProcess = true;
    }
  }
  return { reason, firstAbort, killedProcess };
}

/** 从 entry 上读出已落下的终止原因（未 abort 返回 null）。 */
export function readAbortReason(
  entry: Pick<AbortableExecution, 'aborted' | 'killedByRequest'> | undefined,
): ExecutionAbortReason | null {
  if (!entry) return null;
  if (entry.killedByRequest) return 'killed_by_request';
  if (entry.aborted) return 'executor_shutdown';
  return null;
}

/** runProcess 入口闸：已 abort 时返回唯一决定的拒绝错误；否则 null（允许 spawn）。
 *  判据是 `aborted`（与 R6 闸逐字一致）：只置 killedByRequest 而尚未 abort 的
 *  中间态不拦，避免与旧行为产生可观察差异。 */
export function abortRefusalError(
  entry: Pick<AbortableExecution, 'aborted' | 'killedByRequest'> | undefined,
): Error | null {
  if (!entry?.aborted) return null;
  const reason: ExecutionAbortReason = entry.killedByRequest ? 'killed_by_request' : 'executor_shutdown';
  return new Error(REFUSAL_MESSAGES[reason]);
}

/**
 * 终态归因唯一入口：reason × 阶段 × 是否信号退出 → failureReason。
 * 返回 null 表示「执行器不表态」，调用方交给文本分类器 / admin infer 兜底。
 */
export function abortFailureReason(
  reason: 'killed_by_request',
  opts: { phase: AbortPhase; signaled: boolean },
): 'killed';
export function abortFailureReason(
  reason: 'executor_shutdown',
  opts: { phase: 'prepare'; signaled: false },
): 'executor_restart';
export function abortFailureReason(
  reason: ExecutionAbortReason | null,
  opts: { phase: AbortPhase; signaled: boolean },
): CallbackFailureReason | null;
export function abortFailureReason(
  reason: ExecutionAbortReason | null,
  opts: { phase: AbortPhase; signaled: boolean },
): CallbackFailureReason | null {
  if (reason === 'killed_by_request') return 'killed';
  if (opts.signaled) return 'unknown';
  if (reason === 'executor_shutdown' && opts.phase === 'prepare') return 'executor_restart';
  return null;
}

/** 终态文案唯一入口：未命中（停机运行阶段）返回 undefined，保留进程退出文案。 */
export function abortTerminalMessage(reason: ExecutionAbortReason, phase: 'prepare'): string;
export function abortTerminalMessage(
  reason: ExecutionAbortReason,
  phase: 'running',
): string | undefined;
export function abortTerminalMessage(
  reason: ExecutionAbortReason,
  phase: AbortPhase,
): string | undefined {
  return phase === 'prepare' ? PREPARE_MESSAGES[reason] : RUNNING_MESSAGES[reason];
}

/** Kill every running task's process group (POSIX) / process (win32).
 *  Called when the executor's graceful-shutdown grace period expires so
 *  detached children don't outlive the executor as unmanaged orphans.
 *  与 `abortExecution` 同属本模块：这是停机 reason 的登记表级树杀动作。 */
export function killRunningTaskProcesses(signal: NodeJS.Signals = 'SIGKILL'): number {
  let killed = 0;
  for (const [key, proc] of runningTaskProcesses) {
    runningTaskProcesses.delete(key);
    if (!proc.pid) continue;
    try {
      // W-03: delegate to killProcessTree for parity — on win32 it uses
      // taskkill /T /F so a timed-out task's grandchildren are reaped too,
      // matching the POSIX negative-pid group kill.
      killProcessTree(proc, signal);
      killed++;
    } catch (_) {
      /* already dead */
    }
  }
  return killed;
}
