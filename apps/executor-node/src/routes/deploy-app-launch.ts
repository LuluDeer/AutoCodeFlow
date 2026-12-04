/**
 * R6 · task-27：`startApp` 的 **spawn 边界闸**与「登记/进程」原子性。
 *
 * ## 为什么需要它（现状与两种语义的代价）
 *
 * `/api/deploy` 的 provisioning 在「发布 release → 切 current → 写 app.json →
 * 裁剪旧 release」之后才调用 `startApp`。R5 的检查点只到
 * `throwIfDeployAborted('依赖安装')`——也就是说，**发布已经发生**，之后才 spawn。
 * 若停机信号恰在这个区间到达，有两种可能的语义：
 *
 *   A. **拒绝并上报可归因失败**：不 spawn，由 catch 回滚 current、上报 failed
 *      （文案含「执行器正在停机」→ 分类器命中 `executor_restart`）。代价：一次
 *      已经落盘的 release 白发布（目录仍在，但 current 已回滚），用户看到一次
 *      可重试的失败。
 *   B. **照常登记并纳入下一次停机回收**：spawn 成功就登记进 runningApps /
 *      daemonSpecs，让它成为「已启动的 daemon」。代价：执行器**马上要退出**，
 *      而这个进程刚被拉起、admin 侧已收到 running；执行器退出后没有任何人再
 *      给它发心跳，`/app-stop` 也随执行器一起消失——进程成了**无人管理的孤儿**，
 *      且停机日志会把它算作"存活 daemon"（用户以为有人管）。
 *
 * 选定 **A（spawn 前拒绝）**，理由是可归因性优先：B 的代价（孤儿进程 + 假
 * running）落在用户生产环境上且不可回收，A 的代价（白发布一次）是可重试的、
 * 且在 catch 里已被 `restoreCurrentRelease` + `describeDeployFailure` 兜住。
 *
 * ## 为什么 spawn **之后**不做事（明确结论，不是遗漏）
 *
 * 一旦 spawn 返回，进程就存在了。此时若已经停机，只有两条路：杀掉它（把用户
 * 刚部署的服务在启动瞬间打死，且与「daemon 生命周期独立于执行器」的既有契约
 * 冲突），或登记它（= 语义 B）。既然 B 被否掉，就只剩「登记并保持运行」——
 * 这与**非竞态**路径完全一致：daemon 进程在 spawn 的同一个同步段内登记进
 * `runningApps`/`daemonSpecs`，执行器退出时按既有契约保留（main.ts 打印存活
 * 数量），`/app-status` / `/app-stop` / `/app-uninstall` / 升级都能定位它。
 * 也就是说：**登记表与进程之间不存在任何可观察的空窗**（见下方
 * `registerAppProcess` 与 `startApp` 里的相邻两行）。
 *
 * ## 同一闸门也约束回滚重启与 daemon 自动重启（刻意的，代价已权衡）
 *
 * `restartPreviousAppAfterRollback` 与 `scheduleDaemonRestart` 都走 `startApp`，
 * 因此停机时同样被拒绝。后者本来就有 `if (deployAbort.signal.aborted) return`
 * ——本闸只是把同一条纪律落到**唯一的启动出口**上，避免两条路径各写一份。
 * 回滚重启被拒的代价是「旧版本应用停着」，但另一条路更差：停机窗口里起来的
 * 进程在新执行器里**既看不见也停不掉**（`daemonSpecs`/`runningAppRoots` 是内存
 * 态，重启后为空），下一次升级会再拉一个实例撞端口；`/app-uninstall` 也只能
 * rm -rf 而进程继续持有已删除的文件。故选择「拒绝 + 上报可归因失败」
 * （失败文案含「正在停机」⇒ `executor_restart`，运维可据此重试或 /app-start）。
 *
 * ## 这个闸是「回归锁」，不是「补一层没人能验证的锁」
 *
 * 从最后一个检查点到 `startApp` 之间当前**全是同步代码**（.env 写、mkdir、
 * rename、切软链、写 app.json、裁剪、spawn），JS 单线程 ⇒ abort 结构上插不
 * 进来，窗口现在是**关闭**的。本闸的价值是：一旦将来有人在这个区间里插入一个
 * `await`（非常容易发生——例如"发布前再 ping 一次 admin"），窗口会**静默**
 * 重新打开，而这条路径的失败形态是「部署成功 + 孤儿进程」，线上极难归因。
 * 闸把「发布后必须立刻 spawn，且 spawn 前再问一次」变成可执行、可测的不变量：
 * 测试经 `setAppLaunchHooksForTest({ onBeforeSpawn })` 在**恰好这个位置**注入
 * abort，从而在单测里真实构造出那个窗口。
 */
import type { ChildProcess } from 'child_process';

/** 测试注入点：仅 `onBeforeSpawn` 一项，生产恒为空对象。 */
export interface AppLaunchHooks {
  /** 在 spawn 之前、发布之后调用——用于在单测里构造「停机信号恰在此刻到达」。 */
  onBeforeSpawn?: (deploymentId: string) => void;
}

let hooks: AppLaunchHooks = {};

/** 测试出口：注入/清除 spawn 前钩子（与 `resetDeployAbortForTest` 同风格）。 */
export function setAppLaunchHooksForTest(next: AppLaunchHooks): void {
  hooks = { ...next };
}

export function resetAppLaunchHooksForTest(): void {
  hooks = {};
}

/** 停机中拒绝启动的失败文案：含「正在停机」，使分类器命中 `executor_restart`。 */
export const APP_LAUNCH_ABORTED_CODE = 'executor_shutting_down';

/**
 * R7 · task-30：可识别的停机拒绝错误。`/app-start` 需要把它映射成 **503 +
 * 可重试语义**（而不是 500「真启动失败」），所以错误必须可判别；文案与 R6
 * 逐字保持一致（分类器/既有用例都依赖「部署已中止：执行器正在停机（阶段：启动应用 X）」）。
 */
export class AppLaunchAbortedError extends Error {
  readonly code = APP_LAUNCH_ABORTED_CODE;
  constructor(deploymentId: string) {
    super(`部署已中止：执行器正在停机（阶段：启动应用 ${deploymentId}）`);
    this.name = 'AppLaunchAbortedError';
  }
}

export function appLaunchAbortedError(deploymentId: string): AppLaunchAbortedError {
  return new AppLaunchAbortedError(deploymentId);
}

/** 判定「停机拒绝」：instanceof 失效（跨模块副本）时回退 code 判定。 */
export function isAppLaunchAbortedError(err: unknown): err is AppLaunchAbortedError {
  if (err instanceof AppLaunchAbortedError) return true;
  return (
    err instanceof Error &&
    (err as { code?: unknown }).code === APP_LAUNCH_ABORTED_CODE
  );
}

/**
 * spawn 前的最后一道闸 + 实际 spawn。
 *
 * 两次 `isAborted()` 之间是**同一同步段**：前一次挡住「发布前就已停机」（理论上
 * 由 `throwIfDeployAborted` 先挡，这里是对绕过该检查的调用方——回滚重启、重启
 * 定时器、selftest 直驱——的兜底），后一次挡住「发布之后、spawn 之前」到达的
 * 信号（即本任务要求构造的窗口；生产上因同步段而不可达，测试用钩子可达）。
 *
 * 抛错发生在 spawn **之前** ⇒ 不会有子进程、也不会有登记表条目，调用方的
 * catch 负责回滚 current 并上报 failed。
 */
export function launchAppProcess<T extends ChildProcess>(
  deploymentId: string,
  isAborted: () => boolean,
  spawnFn: () => T,
): T {
  if (isAborted()) throw appLaunchAbortedError(deploymentId);
  hooks.onBeforeSpawn?.(deploymentId);
  if (isAborted()) throw appLaunchAbortedError(deploymentId);
  return spawnFn();
}

/**
 * 把「进程已起」这件事一次性写进两张登记表，并保证**不留幽灵条目**。
 *
 * `pid === undefined` 表示 spawn 失败（Node 对 ENOENT 不抛同步异常，而是给出
 * 一个 pid 缺失的 ChildProcess 并在下一 tick emit 'error'）。此时**不登记**：
 *   · 否则 `/app-status` 会报 `{pid: undefined, running: true}`——"登记表有、
 *     进程没起"；
 *   · 执行器停机日志按 `runningApps.size` 报「存活 daemon 数」，会把它算进去；
 *   · `stopRunningApp` 拿到 pid 缺失的 child，`killProcessTree` 直接返回，
 *     删除条目后静默成功——用户以为停掉了。
 * 失败仍会被 'error' 处理器上报为 failed（它不依赖登记表），`startedAppSpecs`
 * 也照常记录（回滚/重启需要完整参数）。
 *
 * 返回是否登记成功，供调用方/测试断言。
 */
export function registerAppProcess(
  runningApps: Map<string, ChildProcess>,
  runningAppRoots: Map<string, string>,
  deploymentId: string,
  appRoot: string,
  child: ChildProcess,
): boolean {
  if (child.pid === undefined) return false;
  runningApps.set(deploymentId, child);
  runningAppRoots.set(deploymentId, appRoot);
  return true;
}

/** `/app-start` 的失败结果（结构兼容 deploy.ts 的 AppStartResult 失败支）。 */
export interface AppStartFailureResult {
  ok: false;
  status: number;
  error: string;
  retryable?: true;
}

/**
 * R7 · task-30：把 `startApp` 的抛错归类成 HTTP 语义：
 *  - 停机拒绝（AppLaunchAbortedError）⇒ **503** + `retryable: true`：控制台按
 *    「稍后重试」呈现，而不是「启动失败」；
 *  - 其它任何启动异常 ⇒ **500**（真启动失败，保持既有文案前缀与行为）。
 *
 * 判定**只认类型化错误**，不按状态码一刀切：真失败（runtime 缺失 / entrypoint
 * 非法 / spawn 异常）在任何时候都必须是 500；也不把「执行器正在停机」当作
 * 所有异常的兜底（否则停机窗口内的真失败会被误报成可重试）。
 */
export function appStartFailureResult(err: unknown): AppStartFailureResult {
  if (isAppLaunchAbortedError(err)) {
    return {
      ok: false,
      status: 503,
      error: '执行器正在停机，应用未启动，请稍后重试',
      retryable: true,
    };
  }
  const reason = err instanceof Error ? err.message : String(err);
  return { ok: false, status: 500, error: `启动应用失败：${reason}` };
}

/** `/app-start` 失败响应 body——503 时显式携带 retryable（可重试语义）。 */
export function appStartErrorBody(result: AppStartFailureResult): Record<string, unknown> {
  return {
    ok: false,
    error: result.error,
    ...(result.retryable === true ? { retryable: true } : {}),
  };
}
