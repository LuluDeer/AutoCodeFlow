/**
 * R14 · task-54（P2）—— 批次号缓解 ①：**「本拍刚 claim 了某个兄弟、但该兄弟的执行行
 * 还没落」的显式 warn**（纯内存判定，**零新增语句**）。
 *
 * ## 为什么是「warn」而不是「判定修正」
 *
 * R13 的结论是**不立项批次号**（代价远超一个 P2：加列 + 迁移 + 4 条建行路径打戳 +
 * 3 个读方改口径 + 历史行回落 + 灰度），先做两条不改判定语义的缓解。本条是缓解 ①：
 * 让「多跑」在日志面**可观测**，而不是静默。
 *
 * 这里**不改任何派发判定**——改判定需要「本轮批次号」这个事实，而它不存在（见
 * `dependency-claim.util.ts` 头注的代价评估）。warn 只回答一个问题：
 * **这一拍里，有没有下游是在「它依赖的某个兄弟已被本拍 claim、但执行行还没落」的
 * 状态下被派发的？** 有，就说明跨拍/跨实例多跑的**中间态**真实到达过。
 *
 * ## 为什么这条判据**不需要任何新查询**（R7 的 W=300 → 4 条语句不能再涨）
 *
 * 判据只用循环里**已经产生**的三份内存事实：
 *
 *   ① `resolveDependencyClaimForTask` 的返回值 —— 本拍每个下游的 claim 时刻
 *      （`Date | null`，null = 没抢到 ⇒ 不派）；
 *   ② `triggerClaimedDependent` 的返回值 —— `"triggered" | "discarded" | "failed"`，
 *      它直接回答「执行行落了没有」：`triggered` 落了，另两个都没落（claim 已回滚）；
 *   ③ `orderedIds` 的遍历位置 —— 还没轮到的任务就是「claim 了但还没派」。
 *
 * 三者都是本拍循环的自然副产物，**没有一条 SQL**。语句数与 R10 **逐字相同**
 * （由 `dependency-fanout-batch.spec.ts` 的 W=300 用例钉住 4 条）。
 *
 * ## 覆盖边界（**如实登记，不要读成「多跑全被看见」**）
 *
 * 本判据只覆盖**同一次 `triggerDependentTasks` 调用内**的兄弟。R11 实测的
 * **跨实例**形态（另一个实例 claim 了 B、B 的 PENDING 行还没 INSERT，本实例按 B
 * 上一轮的 SUCCESS 派发了 D）**不在本判据内**：那个事实（「B 的 `lastTriggerTime`
 * 在 claim 窗口内，但 B 的最新执行行很旧」）只能靠一次**额外查询**得到——
 * `tasks.lastTriggerTime` 只在 `prevLastTriggerTimeById` 里为**下游自己**批读过，
 * 没有任何已读数据包含「下游的**依赖**的 claim 时刻」。代价与取舍见
 * `docs` 侧登记（约 1 条 `SELECT id, "lastTriggerTime" FROM tasks WHERE id = ANY(...)`
 * 的额外往返，与 R7「扇出宽度不涨语句数」的硬约束直接冲突，故**不做**）。
 *
 * 另外两个**有意不报**的形态（报了就是刷屏，且都已有结论）：
 *   · 兄弟**闸未通过**（本拍根本没 claim 它）⇒ 不是本条要抓的中间态，且
 *     「未跑即不满足」会让下游在兄弟长期不跑时永久卡死（R13 判定为可接受边界）；
 *   · 兄弟**已完成并落行**（`triggered`）⇒ 下游的二次判定读到的是本拍的真实状态，
 *     不存在多跑。
 */

/** 兄弟此刻的状态（决定「执行行落了没有」）。 */
export type ClaimedSiblingState =
  "not-dispatched-yet" | "triggered" | "trigger-discarded" | "trigger-failed";

/** 本拍 claim 记录（`claimedAt` 来自 `resolveDependencyClaimForTask`）。 */
export interface ClaimWatchEntry {
  claimedAt: Date;
  state: ClaimedSiblingState;
}

/** 一条「兄弟刚 claim、执行行未落」的观测事实。 */
export interface ClaimWithoutExecutionFinding {
  /** 被派发的下游（这一拍要去触发它）。 */
  downstreamTaskId: string;
  /** 它依赖的、本拍刚被 claim 的兄弟。 */
  claimedSiblingId: string;
  /** 该兄弟被 claim 的时刻（同一拍内多个兄弟共享或各自不同）。 */
  claimedAt: Date;
  /** 该兄弟此刻为什么没有执行行。 */
  siblingState: Exclude<ClaimedSiblingState, "triggered">;
}

/**
 * 判定一个**即将派发**的下游：它依赖的兄弟里，有没有「本拍刚 claim、执行行未落」的。
 *
 * 纯函数、零 I/O。`watch` 是循环里逐步填的（**只含已处理过的任务**），因此
 * 「兄弟还没轮到」天然表现为 `not-dispatched-yet`。
 */
export function collectClaimWithoutExecution(input: {
  downstreamTaskId: string;
  dependencies: Record<string, unknown> | null | undefined;
  watch: ReadonlyMap<string, ClaimWatchEntry>;
}): ClaimWithoutExecutionFinding[] {
  const { downstreamTaskId, dependencies, watch } = input;
  if (!dependencies || watch.size === 0) return [];
  const out: ClaimWithoutExecutionFinding[] = [];
  for (const depId of new Set(Object.values(dependencies))) {
    if (typeof depId !== "string") continue;
    // 自己依赖自己不是有效 DAG（`checkCircularDependency` 在写入面拦截），
    // 但历史脏数据不能假设：跳过，避免把自己的 claim 当成「兄弟」。
    if (depId === downstreamTaskId) continue;
    const entry = watch.get(depId);
    if (!entry || entry.state === "triggered") continue;
    out.push({
      downstreamTaskId,
      claimedSiblingId: depId,
      claimedAt: entry.claimedAt,
      siblingState: entry.state,
    });
  }
  return out;
}

/** warn 文案的稳定前缀（用例与运维 grep 都按它筛）。 */
export const CLAIM_WITHOUT_EXECUTION_PREFIX = "R14 claim/exec gap";

/** 单条 warn 里最多列几个下游（超过只报条数，防一条日志几 KB）。 */
export const MAX_LISTED_FINDINGS = 5;

/**
 * 把一拍的全部观测事实汇总成**一条** warn（无事实 ⇒ null，绝不空打）。
 *
 * 「只 warn 一次」是硬要求：一次扇出里若有 W 个下游都命中，逐条打就是刷屏，
 * 而运维真正要看的是「这一拍有多少、哪几个」。
 */
export function formatClaimWithoutExecutionWarning(input: {
  upstreamTaskId: string;
  findings: readonly ClaimWithoutExecutionFinding[];
}): string | null {
  const { upstreamTaskId, findings } = input;
  if (findings.length === 0) return null;
  const downstreams = [...new Set(findings.map((f) => f.downstreamTaskId))];
  const siblings = [...new Set(findings.map((f) => f.claimedSiblingId))];
  const listed = findings
    .slice(0, MAX_LISTED_FINDINGS)
    .map(
      (f) =>
        `${f.downstreamTaskId}<-${f.claimedSiblingId}(${f.siblingState}@${f.claimedAt.toISOString()})`,
    )
    .join(",");
  const more =
    findings.length > MAX_LISTED_FINDINGS
      ? ` +${findings.length - MAX_LISTED_FINDINGS} more`
      : "";
  return (
    `${CLAIM_WITHOUT_EXECUTION_PREFIX}: upstream ${upstreamTaskId} dispatched ` +
    `${downstreams.length} downstream(s) while ${siblings.length} sibling(s) claimed by this ` +
    `fan-out had no execution row yet (possible duplicate run; no batch epoch): ` +
    `${listed}${more}`
  );
}

/**
 * 一拍扇出的**观测器**：把「claim → 派发 → 结算」的中间态攒在内存里，
 * 结束时产出一条 warn。
 *
 * 为什么是类而不是三个散函数：调用点（`triggerDependentTasks` 的派发循环）已签在
 * `source-size-baseline` 的**函数体上限**与**分支密度**上，每多一个 `if` / 三元
 * 都要重新签字。把所有判定（含 `outcome → state` 的三元）收进这里，调用点只剩
 * 三条无分支语句 ⇒ **零新增判定点**、零新增语句。
 */
export class ClaimExecutionWatch {
  private readonly entries = new Map<string, ClaimWatchEntry>();
  private readonly findings: ClaimWithoutExecutionFinding[] = [];

  /** 本拍抢到了 `taskId`（`claimedAt` 来自 `resolveDependencyClaimForTask`）。 */
  claim(taskId: string, claimedAt: Date): void {
    this.entries.set(taskId, { claimedAt, state: "not-dispatched-yet" });
  }

  /** 派发前看一眼：它依赖的兄弟里有没有「已 claim、执行行未落」的。 */
  inspect(task: {
    id: string;
    dependencies?: Record<string, unknown> | null;
  }): void {
    this.findings.push(
      ...collectClaimWithoutExecution({
        downstreamTaskId: task.id,
        dependencies: task.dependencies,
        watch: this.entries,
      }),
    );
  }

  /** 派发后结算：`triggered` = 执行行已落；其余两种 = claim 已回滚、没有行。 */
  settle(taskId: string, outcome: "triggered" | "discarded" | "failed"): void {
    const entry = this.entries.get(taskId);
    if (!entry) return;
    entry.state =
      outcome === "triggered"
        ? "triggered"
        : outcome === "discarded"
          ? "trigger-discarded"
          : "trigger-failed";
  }

  /** 一拍结束：有事实才产文案（无事实 ⇒ null，绝不空打）。 */
  formatWarning(upstreamTaskId: string): string | null {
    return formatClaimWithoutExecutionWarning({
      upstreamTaskId,
      findings: this.findings,
    });
  }

  /**
   * 一拍结束的**唯一出口**：有事实才 warn（无事实 ⇒ 静默）。
   *
   * 收进本类而不是留在调用点，是为了让 `triggerDependentTasks` 的派发循环
   * **零新增判定点**（那个函数已签在 `source-size-baseline` 的分支密度上）。
   */
  warn(logger: { warn(message: string): void }, upstreamTaskId: string): void {
    const message = this.formatWarning(upstreamTaskId);
    if (message) logger.warn(message);
  }

  /** 供用例断言（只读快照）。 */
  snapshot(): {
    entries: ReadonlyMap<string, ClaimWatchEntry>;
    findings: readonly ClaimWithoutExecutionFinding[];
  } {
    return { entries: this.entries, findings: this.findings };
  }
}
