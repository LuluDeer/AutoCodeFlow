/**
 * Executor shutdown state shared between main.ts (writer) and the route tree
 * (reader). Kept in its own module so routes/execute.ts can consult the flag
 * without importing main.ts — a main <-> routes import would pull server
 * startup into every route import and create a cycle.
 *
 * NETOPT-9-1: the graceful-drain window used to be invisible to
 * acceptExecution — a push POST /execute arriving on an already-established
 * keep-alive connection during the 30s drain was still accepted with 200 and
 * registered into liveExecutions, only to be SIGKILLed when the grace expired
 * (final callback likely lost, admin left with a zombie RUNNING row). The
 * accept guard in routes/execute.ts consults this flag and returns 503 before
 * touching the capacity ledger.
 *
 * R256（终态竞态）：除「读当前值」外还需要「停机开始」这一**边沿**。终态产物
 * 收集（artifacts.ts，单文件预算 10s × 20 个 / 4 路并发 ≈ 50s）在停机开始时
 * 可能已在途；只查布尔值的调用方只能做到「进入前跳过」，在途的那一段会把终态
 * 回调拖到 main.ts 的 flush 窗口（30s grace + waitForRunningCountZero(5s) →
 * stopCallbackThread）之外——node 侧没有 python `_persist_giving_up` 的等价物，
 * 回调在排空循环退出后入队即永久丢失（admin 只能等 stale sweep）。故这里补一个
 * 一次性通知口，供「在途工作可放弃」的调用方竞速退出。
 */
let shuttingDown = false;

/** 「停机开始」的一次性监听器（首次置 true 时全部触发并清空）。 */
type ShutdownListener = () => void;
const shutdownListeners = new Set<ShutdownListener>();

export function isExecutorShuttingDown(): boolean {
  return shuttingDown;
}

/**
 * 注册「执行器开始停机」通知，返回取消函数。
 *
 * 已处于停机态时**同步**回调一次（调用方不必再判一次布尔值，也就不存在
 * 「先查 false、注册前刚好置 true」的漏通知窗口）。触发后监听器集合清空：
 * 停机是单向边沿，不会再来第二次。
 */
export function onExecutorShutdown(listener: ShutdownListener): () => void {
  if (shuttingDown) {
    listener();
    return () => undefined;
  }
  shutdownListeners.add(listener);
  return () => {
    shutdownListeners.delete(listener);
  };
}

export function setExecutorShuttingDown(value: boolean): void {
  const wasShuttingDown = shuttingDown;
  shuttingDown = value;
  // 只在 false → true 的边沿通知；重复置 true（测试/重复信号）不重复触发。
  if (!value || wasShuttingDown) return;
  const listeners = [...shutdownListeners];
  shutdownListeners.clear();
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* 通知失败不得影响停机主流程 */
    }
  }
}

/** Test hook (mirrors heartbeat-state's resetAdminStatusForTest). */
export function resetShutdownStateForTest(): void {
  shuttingDown = false;
  shutdownListeners.clear();
}
