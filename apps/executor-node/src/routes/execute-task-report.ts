/**
 * 执行器拆分 R17 · task-69（切片 5）：**任务终态执行与结果上报面**
 * （`collectTerminalArtifacts` + `runTaskInner` 的终态收敛）。
 *
 * 本模块从 `routes/execute.ts` **逐字搬迁**而来（语句、判据顺序、注释一字未改），
 * 只把三处只能来自 `execute.ts` 的引用改成注入的窄上下文（见下「搬迁时的三处
 * 适配」）。
 *
 * ## 为什么是这一块（重新量过三个候选之后）
 *
 * R11 的切面报告把「结果上报段」判为不可选，理由是它会搬走
 * `scripts/check-failure-classifiers.mjs` 要求的 2 处
 * `...(failureReason ? { failureReason } : {})` 条件展开。R17 重算后逐行核对，
 * 这个理由**指的是另一段代码**：该形态全文件共 3 处，2 处在
 * `startExecutionInBackground` / `dispatchExecutionToWorker`（本模块不动），
 * `runTaskInner` 里是 0 处。因此本边界不会让那条守卫变红。
 *
 * 同时，R11 之后文件已从 1457 → 1161 非注释行、密度 25.9 → 25.2；本段
 * （`collectTerminalArtifacts` + `runTask` + `runTaskInner`，L2068–2206）
 * 重算为 92 非注释行 / 27 判定点 / 29.3，切走后文件密度 24.9（**下降**），
 * 不再触发 `ceiling.branchDensity` 棘轮。env 注入段（22.7）与执行记录段
 * （23.7）仍低于文件均值，切出会让文件密度升到 25.5 / 25.3，仍不可选。
 *
 * ## 为什么这个边界是干净的
 *
 *   · **语义完整**：`runTask` 是 `task-worker` 调用的唯一终态入口；本模块拥有
 *     它从「进程结果 → exec meta → 回调载荷」的全部收敛逻辑，以及终态产物
 *     清单这一私有步骤。不存在「搬一半、调用方还要补另一半」。
 *   · **失败语义自带**：成功回调、失败回调、killed 文案、信号归因、分类器
 *     附件、artifacts 收集失败的 best-effort 降级——全部在模块内闭环。
 *   · **无模块级可变状态**：没有 Map/缓存/单例；每次调用只读传入的 task/params
 *     与注入的上下文。
 *   · **不 import `execute.ts`**（否则成环）：只经 `TaskRunContext` 读取
 *     `writeExecMeta` / `withClassifiedFailureReason` / `liveExecutions` 三样。
 *
 * ## 搬迁时的三处适配（**唯一**的行为相关改动，均不改变语义）
 *
 *   ① `writeExecMeta(...)` → `ctx.writeExecMeta(...)`：`writeExecMeta` 是
 *      `execute.ts` 的模块私有函数（另外 7 个调用点在 prepare/kill 路径），
 *      不随本段搬走；以同签名函数注入，语义与搬迁前逐字相同。
 *   ② `withClassifiedFailureReason(message, logs)` → `ctx.classifyFailure(...)`：
 *      分类器 wrapper 必须留在 `execute.ts`（`check-failure-classifiers` 的
 *      源码文本判据钉住它）；以同签名函数注入。
 *   ③ `liveExecutions.get(id)` → `ctx.getExecution(id)`：窄查询只读
 *      `aborted` / `killedByRequest` / `traceparent` 三个字段，与搬迁前
 *      `liveExecutions.get()` 的读取面逐字相同。
 */
import { pushCallback, type CallbackFailureReason } from '../callback';
import { logger } from '../logger';
import { isExecutorShuttingDown } from '../shutdown-state';
import { gatherArtifacts, type ArtifactManifestEntry } from '../artifacts';
import { getCurrentToken } from '../middleware/auth';
import { getCurrentAdminUrl } from '../admin-client';
import {
  abortFailureReason,
  abortTerminalMessage,
  readAbortReason,
  type AbortableExecution,
} from './execution-abort';
import {
  runProcess,
  truncateCallbackLogs,
  truncateCallbackErrorMessage,
} from './execute-process-run';

/**
 * `runTaskInner` 需要的**窄上下文**。
 *
 * 刻意不 import `execute.ts` 的 `ExecutionEntry` 或私有函数：那会把本模块与
 * `execute.ts` 绑成循环依赖。三个字段的所有权仍在 `execute.ts`，本模块只读。
 */
export interface TaskRunContext {
  writeExecMeta(executionId: string, data: Record<string, unknown>): void;
  classifyFailure(
    message: string,
    logs?: string,
  ): { failureReason: CallbackFailureReason } | Record<string, never>;
  getExecution(
    executionId: string,
  ):
    | (Pick<AbortableExecution, 'aborted' | 'killedByRequest'> & { traceparent?: string })
    | undefined;
}

/**
 * FEAT-05: 终态回调前收集/上传产物清单，best-effort——任何异常只记日志返回 undefined。
 *
 * 发现 3（executor-runtime.md 2026-12-01 第 4 节）修复后的调用契约，**刻意不变**：
 * 这里仍然 `await` 到清单算完，才由调用方 `pushCallback`（回调载荷要带 artifacts）。
 * 改的只是产物阶段自身的实现（异步流式哈希 + 有界并发 4，见 artifacts.ts 头注）——
 * 「先回调、后补产物」会改变 admin 侧 DB/清单契约，不在本次范围。
 */
async function collectTerminalArtifacts(
  executionId: string,
  workDir: string,
): Promise<ArtifactManifestEntry[] | undefined> {
  try {
    const token = await getCurrentToken();
    const manifest = await gatherArtifacts(
      executionId,
      workDir,
      getCurrentAdminUrl(),
      token ?? null,
    );
    return manifest.length ? manifest : undefined;
  } catch (e) {
    logger.warn(`artifacts: 终态收集异常（忽略，不阻塞回调）: ${String(e)}`);
    return undefined;
  }
}

export async function runTaskInner(
  task: any,
  params: Record<string, any>,
  executionId: string,
  ctx: TaskRunContext,
): Promise<void> {
  const { cmd, args, workDir, env, timeout } = task;
  const startTime = Date.now();

  // Write start metadata
  ctx.writeExecMeta(executionId, {
    executionId,
    taskId: String(task.id || ''),
    taskName: String(task.name || task.id || executionId),
    startTime,
    status: 'running',
  });

  try {
    // R11 · task-46：abort 闸的**查询缝**——`runProcess` 已搬到
    // `execute-process-run.ts`，不能 import 本文件的 `liveExecutions`（会成环）。
    // 传入一个只读两个字段的窄查询：语义与搬迁前 `liveExecutions.get(id)` 逐字相同。
    const result = await runProcess(
      cmd,
      args,
      workDir,
      env,
      timeout,
      executionId,
      ctx.getExecution,
    );

    ctx.writeExecMeta(executionId, {
      status: 'success',
      endTime: Date.now(),
      exitCode: result.exitCode,
    });

    pushCallback({
      executionId,
      status: 'success',
      exitCode: result.exitCode,
      logs: truncateCallbackLogs(result.logs),
      durationMs: Date.now() - startTime,
      // NETOPT-D P3-3: 停机 drain 期间跳过终态 artifacts 收集（best-effort 变
      // 零成本）——gather 若超过回调 flush 窗口，stopCallbackThread 见空队列
      // 退出，随后入队的终态回调随进程退出丢失。停机路径的产物清单价值远
      // 低于终态回调本身。
      artifacts: isExecutorShuttingDown() ? undefined : await collectTerminalArtifacts(executionId, workDir),
      ...(ctx.getExecution(executionId)?.traceparent
        ? { traceparent: ctx.getExecution(executionId)!.traceparent }
        : {}),
    });
  } catch (err: unknown) {
    // Extract structured fields attached by the close handler; fall back for plain errors
    const processErr = err as any;
    const message = err instanceof Error ? err.message : String(err);
    const logs: string | undefined = typeof processErr?.logs === 'string' ? processErr.logs : undefined;
    const exitCode: number | undefined = typeof processErr?.exitCode === 'number' ? processErr.exitCode : undefined;
    // R7 · task-30：killed / signaled-unknown / 文本分类三段归因统一由
    // execution-abort 的 reason 表决定；这里只读 entry 上已落下的 reason。
    const abortReason = readAbortReason(ctx.getExecution(executionId));
    const killed = abortReason === 'killed_by_request';
    // 信号退出（describeProcessExit 的 SIGKILL 文案含「执行器超时/停机树杀」）：
    // 节点侧窄正则不命中 → 不设 failureReason ⇒ admin 的 TIMEOUT_PATTERN 会把
    // 外部 SIGKILL（OOM / kill -9）误标 timeout。显式带中性值 unknown，文案的证据
    // 价值照旧保留（cb.failureReason ?? infer 不再走兜底）。
    const signaled = typeof processErr?.signal === 'string';
    const abortReported = abortFailureReason(abortReason, { phase: 'running', signaled });
    const killedMessage = abortTerminalMessage('killed_by_request', 'running') ?? message;

    ctx.writeExecMeta(executionId, {
      status: 'failed',
      endTime: Date.now(),
      exitCode,
      errorMessage: message,
    });

    pushCallback({
      executionId,
      status: 'failed',
      exitCode,
      logs: truncateCallbackLogs(logs),
      errorMessage: truncateCallbackErrorMessage(killed ? killedMessage : message),
      // P2（双端一致性）：运行期失败细分类。python `_run_and_callback` 对
      // run_task 的失败结果调 `_refine_failure_reason`（BUG-10 运行期分支），
      // node 此前只在 prepare 阶段分类——bwrap fail-closed（buildTaskSandboxArgv
      // 抛错，发生在本阶段 spawn 前）等运行期失败从不携带 failureReason，
      // 而 python 侧同一载荷会带 sandbox_unavailable。与 python 同款纪律：
      // 分类器不命中（'unknown'）时**不设**字段交给 admin inferFailureReason
      // 兜底——超时/内存超限/退出码等既有载荷形状零变化。
      // P2-11: 传入 logs——运行期 bwrap 启动失败（bwrap 非零退出）的证据只在
      // 任务输出里，message-only 分类器接不住（python
      // `_sandbox_startup_failure_reason` 同款扫描对象）。
      ...(abortReported ? { failureReason: abortReported } : ctx.classifyFailure(message, logs)),
      durationMs: Date.now() - startTime,
      // NETOPT-D P3-3: 同成功路径——停机时跳过 artifacts 收集，防 flush 窗口
      // 被 gather 消耗导致终态回调丢失。
      artifacts: isExecutorShuttingDown() ? undefined : await collectTerminalArtifacts(executionId, workDir),
      ...(ctx.getExecution(executionId)?.traceparent
        ? { traceparent: ctx.getExecution(executionId)!.traceparent }
        : {}),
    });
  }
}
