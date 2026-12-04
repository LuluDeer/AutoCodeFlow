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
 * R15 · task-58 起，本文件同时覆盖**跨实例**形态（R14 曾登记为「需一次额外查询，
 * 与 R7 硬冲突，故不做」）。R15 的复核推翻了那个判断的**代价前提**，但不是靠
 * 新查询 —— 见下方 `CrossInstanceClaimFinding` 的头注：`prevLastTriggerTimeById`
 * 那条 `tasks` 批读**本来每拍就发**，把它取 id 的集合从「下游自己」扩到「下游
 * ∪ 下游的依赖」即可，**语句数一条不涨**（真 PG 实测 W=1/10/300 均仍 4 条）。
 * 代价只有**行数**：多回 D 行（D = 去重依赖数），W=300 时实测 p50 0.57→0.80ms。
 *
 * **仍然不做**的部分（与 R14 相同结论，原因不同）：不比较「依赖的 lastTriggerTime」
 * 与「它的最新执行行 createdAt」——那是**两条写入口径**（JS `Date` 绑定 vs
 * `DEFAULT now()`），R11 ② 实测在非 UTC 主机上相差整个时区偏移；R12 把**生产**
 * 会话时区钉成进程时区后两者同钟，但这是一条脆弱的隐式依赖，P2 观测不该建立在
 * 它上面。R16 的误报收窄改看 **`endTime`**（终态写入方也是 JS `Date` 参数，与
 * `lastTriggerTime` 同口径），且数据来自依赖闸本来就要跑的 `DISTINCT ON`，不新增
 * 语句。除此之外本判据只回答「该依赖在本拍 claim 窗口内被**别人**claim 过，而下游
 * 正被派发」这一事实（`lastTriggerTime` 与 `now` 同为 JS `Date` 口径；跨实例时
 * 还隐含一条 NTP 级时钟假设 —— 主机间秒级漂移不会翻转 10s 窗口的结论），不做
 * 「行一定没落」的强断言，文案因此写「possible」。
 *
 * 另外两个**有意不报**的形态（报了就是刷屏，且都已有结论）：
 *   · 兄弟**闸未通过**（本拍根本没 claim 它）⇒ 不是本条要抓的中间态，且
 *     「未跑即不满足」会让下游在兄弟长期不跑时永久卡死（R13 判定为可接受边界）；
 *   · 兄弟**已完成并落行**（`triggered`）⇒ 下游的二次判定读到的是本拍的真实状态，
 *     不存在多跑。
 */

import { isTerminalStatus } from "./execution-terminal";
import type { ExecutionStatus } from "./entities/task-execution.entity";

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

/**
 * R15 · task-58：**跨实例** claim 缺口的观测事实。
 *
 * ## 它回答什么
 *
 * 一个下游 D 即将被派发，而它的某个依赖 B 在**本拍的 claim 窗口内**被别人
 * claim 过（`B.lastTriggerTime >= now - windowMs`），且 B 不是本次扇出 claim 的
 * —— 那么 D 的这一拍判定读到的很可能是 B **上一轮**的 SUCCESS，而 B 本轮的执行
 * 行尚未落地（R11 ① 实测的中间态）。这正是 R14 登记为「跨实例多跑仍不可观测」
 * 的形态：另一实例 claim 了 B、B 的 PENDING 行还没 INSERT，本实例按 B 旧 SUCCESS
 * 派发 D，随后 B 完成又扇出 D ⇒ D 多跑一次。
 *
 * ## 为什么这条判据**不需要任何新查询**（推翻 R14 的代价前提）
 *
 * R14 的结论是「补它需要一次 `SELECT id, "lastTriggerTime" FROM tasks WHERE id =
 * ANY(...)`，与 R7 硬冲突，故不做」。R15 逐条核实：
 *
 *   ① `resolveDependencyFanoutBatch` 的 `DISTINCT ON` 查的是 **`task_executions`**
 *      （`dep.id/taskId/status/params/createdAt`），确实**不带** `tasks.lastTriggerTime`
 *      —— R14 这一半是对的，不能从它复用；
 *   ② 但**另一条语句本来就存在**：`triggerDependentTasks` 的
 *      `prevLastTriggerTimeById`（NETOPT-4② 的 prev 批读）就是
 *      `SELECT id, lastTriggerTime FROM tasks WHERE id IN (...)`，**每拍都发**，
 *      R7 的 4 条语句预算里已经算过它；
 *   ③ 它的 `id` 集原先只含「下游自己」。把它扩成「下游 ∪ 下游的依赖」
 *      （`collectFanoutWatchIds`），仍是**同一条** `find` ⇒ **语句数一条不涨**
 *      （真 PG 实测 W=1/10/300 均仍为 4 条）。代价只有**返回行数**：
 *      多回 D 行（D = 去重依赖数）。实测 W=300（300 下游 × 1 依赖 ⇒ 600 id）
 *      p50 0.566 → 0.797ms（+0.23ms，4% 量级）。
 *
 * 所以 R14 的「硬冲突」只在「新增一条 SELECT」这个实现下成立；**复用已有的 prev
 * 批读**（R7 称之为「不涨语句数」的那条）就把冲突消掉了。
 *
 * ## 为什么只比较 `lastTriggerTime` 与 `now`（以及 R16 的 `endTime` 收窄）
 *
 * 执行行的 **`createdAt`** 是 `DEFAULT now()` 口径（会话墙钟），`lastTriggerTime`
 * 是 JS `Date` 参数口径（进程墙钟），两者在非 UTC 主机上相差整个时区偏移（R11 ②
 * 实测 28,800,004ms）。R12 把**生产**会话时区钉成进程时区后两者同钟，但那是连接
 * 参数级的隐式依赖（有 `check:pg-session-timezone-wiring` 守卫），P2 观测不该把
 * 正确性压在上面。所以本判据**从不比较 `createdAt`**。
 *
 * R16 · task-62 的误报收窄只用 **`endTime`**：它由终态写入方用 JS `Date` 参数
 * 落库（`new Date()`），与 `lastTriggerTime` **同属进程墙钟口径**，比较是安全的；
 * 且这份 `{ status, endTime }` 来自依赖闸那条 `DISTINCT ON` **本来就要查**的行集
 * （只多 select 一列），**零新增语句**。见 `collectCrossInstanceClaims`。
 *
 * ## 已知误报（R15 登记，R16 已收窄）
 *
 * 依赖 B 在窗口内被 claim、但它是一个**极快任务**且已经跑完：此时 D 的派发是
 * 合法的（gate 读到的是 B 本轮的 SUCCESS）。R16 用上述 `endTime >= claimedAt`
 * 排除「最新执行已在 claim 之后结束」的形态；仍无法排除的只剩「B 的终态行
 * endTime 缺失」或「B 正在跑（PENDING/RUNNING）」——前者保守保留 warn。
 * 误报是**一条 warn**，不改变任何派发判定。
 */
export interface CrossInstanceClaimFinding {
  /** 被派发的下游。 */
  downstreamTaskId: string;
  /** 在窗口内被别人 claim 过的依赖。 */
  dependencyTaskId: string;
  /** 该依赖最近一次 claim 的时刻（来自 `tasks.lastTriggerTime`）。 */
  claimedAt: Date;
}

/** 跨实例预警文案的稳定前缀（用例与运维 grep 都按它筛）。 */
export const CROSS_INSTANCE_CLAIM_PREFIX = "R15 cross-instance claim gap";

/**
 * 纯函数、零 I/O：从**已读**数据里挑出「依赖在窗口内被别人 claim」的事实。
 *
 * R16 · task-62：额外传入依赖闸**已查回**的最新执行行（`status` / `endTime`）。
 * 若该行是终态且 `endTime >= claimedAt`，说明这次 claim 对应的执行已在 claim
 * 之后跑完（极快任务的常见形态）⇒ 下游读到的是它本轮的终态，不是「在途」，
 * 不再报跨实例缺口。只收窄误报，不改变任何派发判定；没有这份数据（内存替身
 * / sibling 任务）时退回 R15 口径。
 *
 * @param lastTriggerTimeByTaskId `prevLastTriggerTimeById`（已扩宽到含依赖 id）
 * @param latestExecutionByTaskId 依赖闸同一次 `DISTINCT ON` 取回的最新执行
 * @param claimedByThisFanout     本拍 claim 成功的任务集（`ClaimExecutionWatch.entries`）
 * @param completedTaskId         刚完成的上游 —— 它自己的 `lastTriggerTime` 在窗口内
 *                                是正常的（它刚被触发过），不算缺口，必须排除
 */
export function collectCrossInstanceClaims(input: {
  downstreamTaskId: string;
  dependencies: Record<string, unknown> | null | undefined;
  lastTriggerTimeByTaskId: ReadonlyMap<
    string,
    { lastTriggerTime: Date | null }
  >;
  latestExecutionByTaskId?: ReadonlyMap<
    string,
    { status: string; endTime: Date | null }
  >;
  claimedByThisFanout: ReadonlySet<string>;
  completedTaskId: string;
  windowStart: Date;
}): CrossInstanceClaimFinding[] {
  const {
    downstreamTaskId,
    dependencies,
    lastTriggerTimeByTaskId,
    latestExecutionByTaskId,
    claimedByThisFanout,
    completedTaskId,
    windowStart,
  } = input;
  if (!dependencies) return [];
  const out: CrossInstanceClaimFinding[] = [];
  for (const depId of new Set(Object.values(dependencies))) {
    if (typeof depId !== "string") continue;
    // 自依赖（历史脏数据）不是缺口。
    if (depId === downstreamTaskId) continue;
    // 刚完成的上游被触发过是正常的，不是「别人 claim」。
    if (depId === completedTaskId) continue;
    // 本拍自己 claim 的依赖由 R14 缓解①覆盖，这里不重复报。
    if (claimedByThisFanout.has(depId)) continue;
    const row = lastTriggerTimeByTaskId.get(depId);
    const claimedAt = row?.lastTriggerTime ?? null;
    if (!claimedAt || claimedAt.getTime() < windowStart.getTime()) continue;
    const latestExecution = latestExecutionByTaskId?.get(depId);
    if (
      latestExecution &&
      latestExecution.endTime &&
      isTerminalStatus(latestExecution.status as ExecutionStatus) &&
      latestExecution.endTime.getTime() >= claimedAt.getTime()
    ) {
      // R16 · task-62：最新执行已在 claim 之后结束 ⇒ 不是「在途」。
      continue;
    }
    out.push({ downstreamTaskId, dependencyTaskId: depId, claimedAt });
  }
  return out;
}

/**
 * 摊宽 prev 批读的 id 集：`下游自己 ∪ 它们的依赖`。
 *
 * 这是「复用已有语句」的唯一接线点 —— 结果直接喂给**本来就会执行**的那条
 * `taskRepo.find({ where: { id: In(...) } })`，因此语句数不变（R7）。
 * 去重、跳过非字符串（历史脏 dependencies），空输入返回空数组。
 */
export function collectFanoutWatchIds(
  tasks: readonly {
    id: string;
    dependencies?: Record<string, unknown> | null;
  }[],
): string[] {
  const ids = new Set<string>();
  for (const task of tasks) {
    ids.add(task.id);
    for (const depId of Object.values(task.dependencies ?? {})) {
      if (typeof depId === "string") ids.add(depId);
    }
  }
  return [...ids];
}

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
 * R15 · task-58：跨实例预警的汇总文案（无事实 ⇒ null）。
 *
 * 与 R14 的文案分属两个前缀：两者的**判据不同**（① 本拍 claim 但行未落；
 * ② 依赖在窗口内被别人 claim），混在一条里会让运维无法区分该查哪一侧。
 * 仍然是「一拍每类最多一条」，不随 W 增长。
 */
export function formatCrossInstanceClaimWarning(input: {
  upstreamTaskId: string;
  findings: readonly CrossInstanceClaimFinding[];
}): string | null {
  const { upstreamTaskId, findings } = input;
  if (findings.length === 0) return null;
  const downstreams = [...new Set(findings.map((f) => f.downstreamTaskId))];
  const dependencies = [...new Set(findings.map((f) => f.dependencyTaskId))];
  const listed = findings
    .slice(0, MAX_LISTED_FINDINGS)
    .map(
      (f) =>
        `${f.downstreamTaskId}<-${f.dependencyTaskId}@${f.claimedAt.toISOString()}`,
    )
    .join(",");
  const more =
    findings.length > MAX_LISTED_FINDINGS
      ? ` +${findings.length - MAX_LISTED_FINDINGS} more`
      : "";
  return (
    `${CROSS_INSTANCE_CLAIM_PREFIX}: upstream ${upstreamTaskId} dispatched ` +
    `${downstreams.length} downstream(s) whose ${dependencies.length} dependency(ies) were ` +
    `claimed within the dedup window by another fan-out/instance (possible duplicate run): ` +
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
export interface ClaimExecutionWatchContext {
  /**
   * `prevLastTriggerTimeById` —— 已由 `collectFanoutWatchIds` 扩宽到含依赖 id，
   * 因此本类**不需要**任何额外查询就能判「依赖在窗口内被别人 claim」。
   */
  lastTriggerTimeByTaskId: ReadonlyMap<
    string,
    { lastTriggerTime: Date | null }
  >;
  /**
   * R16 · task-62：依赖闸同一条 `DISTINCT ON` 已取回的最新执行（可选；内存替身
   * / sibling 路径没有时退回 R15 口径）。用于排除「极快依赖已跑完」的误报。
   */
  latestExecutionByTaskId?: ReadonlyMap<
    string,
    { status: string; endTime: Date | null }
  >;
  /** 刚完成的上游（其 lastTriggerTime 在窗口内是正常的，必须排除）。 */
  completedTaskId: string;
  /** claim 去重窗口（毫秒）。 */
  windowMs: number;
  /** 时钟注入（测试用；生产缺省 `() => new Date()`）。 */
  now?: () => Date;
}

export class ClaimExecutionWatch {
  private readonly entries = new Map<string, ClaimWatchEntry>();
  private readonly findings: ClaimWithoutExecutionFinding[] = [];
  private readonly crossInstanceFindings: CrossInstanceClaimFinding[] = [];
  private readonly context: ClaimExecutionWatchContext | null;

  constructor(context?: ClaimExecutionWatchContext) {
    this.context = context ?? null;
  }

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
    if (!this.context) return;
    const now = (this.context.now ?? (() => new Date()))();
    this.crossInstanceFindings.push(
      ...collectCrossInstanceClaims({
        downstreamTaskId: task.id,
        dependencies: task.dependencies,
        lastTriggerTimeByTaskId: this.context.lastTriggerTimeByTaskId,
        ...(this.context.latestExecutionByTaskId
          ? { latestExecutionByTaskId: this.context.latestExecutionByTaskId }
          : {}),
        claimedByThisFanout: new Set(this.entries.keys()),
        completedTaskId: this.context.completedTaskId,
        windowStart: new Date(now.getTime() - this.context.windowMs),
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
   *
   * R15 · task-58：两类事实分两条 warn（前缀不同、判据不同），**每类一拍最多一条**；
   * 无事实的那类静默。仍然零新增语句（全部来自内存）。
   */
  warn(logger: { warn(message: string): void }, upstreamTaskId: string): void {
    const message = this.formatWarning(upstreamTaskId);
    if (message) logger.warn(message);
    const crossInstance = formatCrossInstanceClaimWarning({
      upstreamTaskId,
      findings: this.crossInstanceFindings,
    });
    if (crossInstance) logger.warn(crossInstance);
  }

  /** 供用例断言（只读快照）。 */
  snapshot(): {
    entries: ReadonlyMap<string, ClaimWatchEntry>;
    findings: readonly ClaimWithoutExecutionFinding[];
    crossInstanceFindings: readonly CrossInstanceClaimFinding[];
  } {
    return {
      entries: this.entries,
      findings: this.findings,
      crossInstanceFindings: this.crossInstanceFindings,
    };
  }
}
