import { Repository } from "typeorm";
import {
  areDependenciesSatisfied,
  areDependenciesSatisfiedBatch,
  type DependencyGateLogger,
  type DependencyGateRepo,
} from "./dependency-gate.util";
import { Task } from "./entities/task.entity";
/**
 * R7 · task-31①：依赖扇出的**批量 claim**（短窗去重写）。
 *
 * ## 它替换了什么
 *
 * 旧实现（`TaskService.claimDependencyTrigger`）在扇出循环里逐下游执行：
 *
 * ```sql
 * UPDATE "tasks" SET "lastTriggerTime" = :claimedAt
 *  WHERE "id" = :id
 *    AND ("lastTriggerTime" IS NULL OR "lastTriggerTime" < :windowStart)
 * ```
 *
 * W 个下游 = W 条串行往返。本模块把它合成**一条**语句：
 *
 * ```sql
 * UPDATE "tasks" SET "lastTriggerTime" = $1
 *  WHERE "id" IN ($2…$n)
 *    AND ("lastTriggerTime" IS NULL OR "lastTriggerTime" < $n+1)
 *  RETURNING "id"
 * ```
 *
 * ## 语义逐条对齐（为什么等价）
 *
 * ① **原子性 / 谁抢到谁派**：单语句的多行 UPDATE 在 READ COMMITTED 下对**每一行**
 *    单独求值谓词；并发批次抢同一行时，后到者阻塞在行锁上，等前者提交后按新行
 *    版本重新求值谓词（EvalPlanQual）——看到刚写入的 `lastTriggerTime = claimedAt`
 *    （≥ windowStart）⇒ 该行不再命中。与逐行 UPDATE 的「一行恰好一个赢家」完全
 *    相同；RETURNING 的行集就是本次真正的赢家集。
 * ② **跳过已 claim 的**：谓词原样照搬（`IS NULL OR < windowStart`），窗口内已被
 *    别人推进的行不会出现在 RETURNING 里 ⇒ 调用方按 id 查 Map、查不到即跳过，
 *    与旧实现 `affected===0 → null` 的判定同义。
 * ③ **失败回退**：trigger 失败时仍按任务走 `rollbackDependencyClaim` 的 CAS
 *    （`WHERE id = :id AND lastTriggerTime = :claimedAt`）。本批所有赢家共享同一个
 *    `claimedAt`（见 ④），CAS 仍逐行钉死「本次写入的值」，语义不变。
 * ④ **时间戳**：旧实现每个任务各自 `new Date()`（毫秒级不同）；批量版整批一个
 *    `claimedAt`。它同时是 SET 值与回退 CAS 的锚点——写成什么就按什么回退，因此
 *    「每个任务自己的 claim 时刻」这层信息本来就不被任何读方消费，合并无副作用。
 *    唯一的可观测差异是同一批赢家的 `lastTriggerTime` 完全相同（旧实现相差 0–数 ms），
 *    对 10s 窗口与 misfire 缺口计算都不构成语义差别。
 * ⑤ **顺序**：RETURNING 的行序不作保证（PG 不承诺），调用方按 `dependentTasks`
 *    原序消费赢家集，因此**触发顺序与旧实现逐条相同**；claim 本身没有可观测顺序
 *    （不同行互相独立）。
 *
 * ## 如实登记的不等价点（取舍）
 *
 * · **锁顺序**：单条多行 UPDATE 按执行计划顺序取行锁（典型是主键索引顺序），而不是
 *   旧实现「按 dependentTasks 顺序、一次一行」。两个并发批次若以不同计划顺序覆盖
 *   同一批 id，理论上可死锁（PG 检测到会以 40P01 中止其中一条）。旧实现逐行
 *   autocommit、不跨语句持锁 ⇒ 不可能死锁。取舍：为把 W 条往返压成 1 条，接受这一
 *   极低概率的死锁；发生时该批**整体回滚**（单语句原子），外层 catch 标
 *   `fanoutFailed=true`、不落 depsFiredAt，由重复回调重放。
 * · **claim 提前量**：旧实现是「check → claim → trigger」逐任务交错；批量版是
 *   「整批 claim → 逐个 trigger」。若某个 trigger 极慢，后面任务的 claim 会在
 *   「已 claim、未 trigger」状态多停留一段（最坏 = 前面所有 trigger 的耗时）。窗口
 *   （10s）内的并发 fanout 会被这段停留吸收——即被压掉一次重复触发，方向是**更少**
 *   重复而不是更多。若进程在中间崩溃，本批最多 W 个下游的 claim 会保留到窗口过期
 *   （旧实现只有当前那一个）。窗口 10s 后自动失效，且 depsFiredAt 未落 ⇒ 可重放。
 * · **驱动兜底**：RETURNING 不可用（非 PG 驱动/某些代理）且 affected 只命中一部分时，
 *   无法从结果里认出是哪几行赢了。此时**降级为逐任务旧路径**（见下方
 *   `claimDependencyTriggerOne`），绝不「猜」赢家（猜错的代价是把没抢到的任务也
 *   派发出去，正是 claim 要防的重复触发）。
 *
 * ## R10 · task-36①：同拍兄弟依赖的「提前一拍」（Round 9 P2）与修法
 *
 * Round 9 用真实出口 `resolveDependencyClaimForTask` 做了确定性对照：
 * A → (B, C) 且 C 也依赖 B，同一拍内 B、C 同批触发。若 B 先被处理，B 落的 PENDING
 * 行会让 C 的二次判定读不到「B 本轮未完成」⇒ C 不派（正确）；若 C 先被处理，C 读到
 * B **上一轮**的 SUCCESS ⇒ C 被提前一拍派发（错误）。两序相反，而 `candidateTasks`
 * 查询没有 ORDER BY ⇒ 结果取决于行序（首版 6 次重复测到 1/6 次提前触发）。
 *
 * 为什么不选「批次号（epoch）进入全部下游判定」：那需要给 `task_executions` 加列 +
 * 迁移 + 给**所有**建行路径（依赖扇出 / scheduler / 手动 / API）打戳，并让全部
 * 「最新执行」读方（依赖闸、misfire 闸、列表摘要）改口径；历史行没有批次号只能
 * 回落旧语义 ⇒ 上线瞬间在途 DAG 要么整批卡死、要么退回旧行为。代价与风险都远超
 * 一个 P2。
 *
 * 选「同拍内二次判定」：二次判定**本来就有**（`resolveDependencyClaimForTask` 对
 * sibling 会按单任务重读一次）——缺的不是再查一条，而是**查的时机**。所以修法
 * 不是加查询，而是把派发序钉成 `orderDependencyDispatch` 的拓扑序（依赖先于被
 * 依赖者）：这样每个 sibling 的二次判定一定发生在它所有同批依赖的 trigger **之后**，
 * 读到的必然是本轮刚落的状态。**零新增语句**（语句数与 R9 完全相同），并且一次性
 * 覆盖两序——不再依赖 1/6 的概率。
 *
 * 没有解决什么（如实登记）：
 *   · 没有批次号 ⇒ **跨拍并发**仍可能读到别人在途的旧 SUCCESS：两个不同上游的
 *     fanout 同时判同一个下游时，各自看不到对方「正在派发」这件事（10s claim 窗口
 *     只能压掉重复派发，压不掉这一次判定）。要根治这条仍需 epoch 进判定。
 *   · 「同批兄弟本轮**闸未通过**」时，下游仍按该兄弟的历史 SUCCESS 判定（与 Round 6
 *     逐任务实现逐字一致）——即「兄弟本轮没跑」不会被当成不满足。
 *   · 只覆盖同一 `triggerDependentTasks` 调用内的兄弟；scheduler misfire 闸
 *     （`areDependenciesSatisfied` 单任务路径）没有批的概念，不在本修复范围内。
 */

export interface DependencyClaimBatch {
  /** 本批统一的 claim 时间戳；未命中任何行时也会返回（调用方不消费）。 */
  claimedAt: Date;
  /** 真正抢到的任务 id。 */
  claimedIds: Set<string>;
}

function normalizeReturningIds(raw: unknown): string[] {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const out: string[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const id = (item as { id?: unknown }).id;
    if (typeof id === "string") out.push(id);
    else if (typeof id === "number") out.push(String(id));
  }
  return out;
}

/**
 * 批量 claim：一条语句抢 `taskIds` 里所有仍在窗口外的行。
 *
 * `taskIds` 为空时**零语句**返回（W=0 的扇出不该产生一条 `IN ()` 空更新）。
 */
export async function claimDependencyTriggers(
  taskRepo: Pick<Repository<Task>, "createQueryBuilder">,
  taskIds: readonly string[],
  windowMs: number,
): Promise<DependencyClaimBatch> {
  const claimedAt = new Date();
  const windowStart = new Date(claimedAt.getTime() - windowMs);
  if (taskIds.length === 0) {
    return { claimedAt, claimedIds: new Set() };
  }
  const ids = [...taskIds];

  // R9-FIX（P2，真 PG 暴露）：`IN (:...ids)` 会把 W 个 id 展开成 W 个绑定参数，
  // 而 PG 扩展协议的绑定参数上限是 **65535**（实测 65535 OK / 65536 FAIL）。
  // W ≥ 65535 时（W + windowStart = 65536）**整批 UPDATE 被拒**
  // （`bind message has N parameter formats`）——扇出永久卡死，重放仍越界，因为
  // 宽度由数据决定而不是代码。改 `= ANY(:ids::uuid[])`：整批 id 是**一个**数组
  // 参数，参数个数恒为 3（SET 值 + ids 数组 + windowStart），与 W 无关。
  //
  // 语义等价（逐项核对 NULL 处理）：
  //   · `"id"` 是 NOT NULL 主键 ⇒ 「列值为 NULL」这一分支不可达；
  //   · ids 数组里若混入 NULL：`"id" IN (a, NULL)` 与 `"id" = ANY(ARRAY[a,NULL])`
  //     都是「命中 a 时 TRUE，否则 NULL」⇒ WHERE 只认 TRUE，结果一致；
  //   · 空数组：`IN ()` 语法错误、`= ANY(ARRAY[]::uuid[])` 为 FALSE——本函数在
  //     `taskIds.length === 0` 处已提前返回零语句，此差异不可达；
  //   · 并发语义不变：仍是**一条**多行条件 UPDATE，READ COMMITTED 下逐行求值 +
  //     行锁重求值（EvalPlanQual）⇒ 「谁抢到谁派」与 `IN (…)` 版本逐字相同，
  //     `RETURNING` 行集仍是本次真正的赢家集。
  const result = await taskRepo
    .createQueryBuilder()
    .update(Task)
    .set({ lastTriggerTime: claimedAt })
    .where(
      '"id" = ANY(:ids::uuid[]) AND ("lastTriggerTime" IS NULL OR "lastTriggerTime" < :windowStart)',
      { ids, windowStart },
    )
    .returning(["id"])
    .execute();

  const returnedIds = normalizeReturningIds(
    (result as { raw?: unknown } | undefined)?.raw,
  );
  if (returnedIds.length > 0) {
    const wanted = new Set(ids);
    return {
      claimedAt,
      claimedIds: new Set(returnedIds.filter((id) => wanted.has(id))),
    };
  }

  const affected = (result as { affected?: number } | undefined)?.affected ?? 0;
  if (affected === 0) return { claimedAt, claimedIds: new Set() };
  if (affected === ids.length) {
    // 驱动没有回 RETURNING 行但命中数 == 请求数 ⇒ 全批通过谓词，命名无歧义
    //（与 execution-terminal.transitionToTerminal 的同款兜底判据）。
    return { claimedAt, claimedIds: new Set(ids) };
  }

  // 部分命中且没有 RETURNING：无法逐行归因 ⇒ 降级逐任务旧路径，绝不猜。
  const claimedIds = new Set<string>();
  for (const id of ids) {
    const one = await claimDependencyTriggerOne(
      taskRepo,
      id,
      windowMs,
      claimedAt,
    );
    if (one) claimedIds.add(id);
  }
  return { claimedAt, claimedIds };
}

/**
 * 单任务 claim（旧实现的逐行形态）：仅作为驱动不支持 RETURNING 时的降级路径。
 * 语义与历史实现逐字一致。
 */
async function claimDependencyTriggerOne(
  taskRepo: Pick<Repository<Task>, "createQueryBuilder">,
  taskId: string,
  windowMs: number,
  claimedAt: Date,
): Promise<Date | null> {
  const windowStart = new Date(claimedAt.getTime() - windowMs);
  const result = await taskRepo
    .createQueryBuilder()
    .update(Task)
    .set({ lastTriggerTime: claimedAt })
    // 单行降级路径本就只有一个 id（无参数上限问题），保持 `=` 形态。
    .where(
      '"id" = :id AND ("lastTriggerTime" IS NULL OR "lastTriggerTime" < :windowStart)',
      { id: taskId, windowStart },
    )
    .execute();
  return (result?.affected ?? 0) > 0 ? claimedAt : null;
}

/** 一个下游任务的批量扇出判定输入。 */
export interface DependencyFanoutTask {
  id: string;
  dependencies: Record<string, unknown> | null | undefined;
  acceptFailure: boolean;
}

/**
 * 任务行 → 判定输入的投影（唯一一处把 `runOnUpstreamFailure` 翻成
 * `acceptFailure`；两处调用共用，避免同一映射写两遍后漂移）。
 */
export function toFanoutTask(task: {
  id: string;
  dependencies: Record<string, unknown> | null | undefined;
  runOnUpstreamFailure?: boolean | null;
}): DependencyFanoutTask {
  return {
    id: task.id,
    dependencies: task.dependencies,
    acceptFailure: task.runOnUpstreamFailure === true,
  };
}

export interface DependencyFanoutBatch {
  /** 批量路径的依赖闸结论（不含 siblingIds 里的任务）。 */
  gatePassed: Map<string, boolean>;
  /** 批量路径的 claim 结果（只含「闸通过」的那些 id）。 */
  claims: DependencyClaimBatch;
  /**
   * 批内兄弟依赖的下游 id：**依赖了本批另一个下游**（观测/日志口径）。
   *
   * R10 · task-36① 起它**不再决定判定路径**：这些任务仍在批量路径之外（批读快照
   * 看不到本拍刚落的行为由二次判定负责），但本拍的派发序由 `orderedIds` 钉死。
   */
  siblingIds: Set<string>;
  /**
   * 本拍的**确定性派发序**（R10 · task-36①，`resolveDependencyClaimForTask` 的唯一
   * 合法消费顺序）：若 X 的依赖包含本批里的 Y，则 Y 必在 X 之前。
   *
   * 为什么它是修复的一部分：兄弟任务走的是「派发前按单任务重读一次」的二次判定
   * （`areDependenciesSatisfied`），它只能看见**已经落地**的执行行。若 X 排在 Y 之前
   * 被判定，Y 这一拍的 PENDING 行还没写 ⇒ X 读到的是 Y **上一轮**的 SUCCESS ⇒
   * 提前一拍触发（Round 9 实测两序结论相反，而 `candidateTasks` 没有 ORDER BY）。
   * 按依赖先于被依赖者派发后，X 的判定一定发生在 Y 的 trigger 之后，两种行序同结论。
   */
  orderedIds: readonly string[];
  /**
   * R16 · task-62：依赖闸那条 `DISTINCT ON` 已经取回的「每个依赖的最新执行」
   * （`status` / `endTime`，仅批量路径有；内存替身路径为空）。扇出观测用它
   * 排除「极快依赖已跑完」的 R15 跨实例误报——**零新增语句**（同一查询多取
   * 一列），调用方不得据此改变派发判定。
   */
  latestByDependency: ReadonlyMap<
    string,
    { status: string; endTime: Date | null }
  >;
}

/**
 * R10 · task-36①：计算本拍的**确定性派发序**（Kahn 拓扑排序，批内依赖先于下游）。
 *
 * 只有「依赖了本批另一个下游」边才参与排序；与批外依赖无关（它们不随本拍变化）。
 * 同一层（互不依赖）的任务保持传入顺序——它们的判定互不影响，换序不改变任何结论。
 *
 * 环在结构上不可达（`checkCircularDependency` 在写入面拦截），但历史脏数据不能假设：
 * 环上的任务按传入序追加到末尾，由调用方 `logger.warn`（**不静默**），且它们仍按
 * 单任务二次判定逐条执行——不会死循环。
 */
export function orderDependencyDispatch(
  tasks: readonly DependencyFanoutTask[],
): { ordered: string[]; cyclicIds: string[] } {
  const taskIds = new Set(tasks.map((task) => task.id));
  const indegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const task of tasks) {
    const inBatchDeps = new Set(
      Object.values(task.dependencies ?? {}).filter(
        (value): value is string =>
          typeof value === "string" && taskIds.has(value),
      ),
    );
    indegree.set(task.id, inBatchDeps.size);
    for (const depId of inBatchDeps) {
      const list = dependents.get(depId);
      if (list) list.push(task.id);
      else dependents.set(depId, [task.id]);
    }
  }
  const ordered: string[] = [];
  const ready = tasks
    .filter((task) => (indegree.get(task.id) ?? 0) === 0)
    .map((task) => task.id);
  while (ready.length > 0) {
    const id = ready.shift() as string;
    ordered.push(id);
    for (const dependentId of dependents.get(id) ?? []) {
      const next = (indegree.get(dependentId) ?? 0) - 1;
      indegree.set(dependentId, next);
      if (next === 0) ready.push(dependentId);
    }
  }
  const placed = new Set(ordered);
  const cyclicIds = tasks
    .filter((task) => !placed.has(task.id))
    .map((task) => task.id);
  return { ordered: [...ordered, ...cyclicIds], cyclicIds };
}

/**
 * R7 · task-31①：把「整批闸 + 整批 claim」收成一次调用（2 条语句，与 W 无关）。
 *
 * 抽成独立函数（而不是留在 `triggerDependentTasks` 里）有两个理由：① 那个函数
 * 已经在体量基线上，再加 40 行会把最长函数体顶穿；② 「先闸后 claim」这两步的
 * 语义与等价性论证都在本模块头注里，与调度路径的循环体分开更不容易被误改。
 *
 * **批内兄弟依赖**（下游 B 也依赖同批另一个下游 A）不进批量闸：批读只有一个快照，
 * 看不到 A 这一拍刚落的 PENDING 行。它们改走 `resolveDependencyClaimForTask` 的
 * **同拍内二次判定**（派发前按单任务重读一次）——前提是调用方按 `orderedIds`
 * （依赖先于被依赖者）派发，否则二次判定读到的仍是 A 上一轮的 SUCCESS（R10 修复）。
 *
 * R10 · task-36②：`logger` 改为**必填**。分批（`MAX_DEP_IDS_PER_STATEMENT`）是可见的
 * 降级路径，新调用方漏传就静默分批——类型层直接拦（漏传 = TS2345，与「广播释放
 * 依赖改为必填」同款纪律）。运行期另有 console 兜底（见 dependency-gate.util）。
 */
export async function resolveDependencyFanoutBatch(input: {
  taskRepo: Pick<Repository<Task>, "createQueryBuilder">;
  execRepo: DependencyGateRepo;
  tasks: readonly DependencyFanoutTask[];
  windowMs: number;
  dagRunId?: string;
  /**
   * R9 · task-36 / R10 · task-36②：批读闸分批时的日志面（**必填**）。
   * 生产调用方传 Nest Logger（`task.service.ts` 已传 `this.logger`）。
   */
  logger: DependencyGateLogger;
}): Promise<DependencyFanoutBatch> {
  const { taskRepo, execRepo, tasks, windowMs, dagRunId, logger } = input;
  const taskIds = new Set(tasks.map((task) => task.id));
  const siblingIds = new Set(
    tasks
      .filter((task) =>
        Object.values(task.dependencies ?? {}).some(
          (depId) => typeof depId === "string" && taskIds.has(depId),
        ),
      )
      .map((task) => task.id),
  );
  const { ordered, cyclicIds } = orderDependencyDispatch(tasks);
  if (cyclicIds.length > 0) {
    logger.warn(
      `R10 dependency fanout: ${cyclicIds.length} task(s) form an intra-batch dependency cycle (${cyclicIds.join(",")}) — dispatching them in input order; check checkCircularDependency`,
    );
  }
  const batchTasks = tasks.filter((task) => !siblingIds.has(task.id));
  // R16 · task-62：承载闸查询已取回的最新执行行（不新增查询，见 latestOut 头注）。
  const latestByDependency = new Map<
    string,
    { status: string; endTime: Date | null }
  >();
  const gatePassed = await areDependenciesSatisfiedBatch(execRepo, batchTasks, {
    ...(dagRunId ? { dagRunId, logger } : { logger }),
    latestOut: latestByDependency,
  });
  const claims = await claimDependencyTriggers(
    taskRepo,
    batchTasks
      .filter((task) => gatePassed.get(task.id) === true)
      .map((task) => task.id),
    windowMs,
  );
  return {
    gatePassed,
    claims,
    siblingIds,
    orderedIds: ordered,
    latestByDependency,
  };
}

/**
 * R7 · task-31①：**单个**下游的「该不该派、抢没抢到」判定（两条路径的统一出口）。
 *
 * · 批量路径（绝大多数）：结论已经在 `batch.gatePassed` / `batch.claims` 里，
 *   这里只做一次 Map 查询——**零语句**。
 * · 批内兄弟依赖（`batch.siblingIds`）：**同拍内二次判定**——派发前按单任务重读
 *   一次依赖状态（2 条语句），语义与 Round 6 之前的逐任务实现逐字节一致。
 *
 * ## R10 · task-36①：二次判定必须按 `batch.orderedIds` 调用
 *
 * 二次判定读的是**当时的**库状态：同批兄弟若还没 trigger，它的 PENDING 行就不存在，
 * 这里读到的会是它上一轮的 SUCCESS ⇒ 提前一拍派发。所以调用方必须按
 * `orderedIds`（依赖先于被依赖者）派发——这样每次二次判定都发生在它所有同批
 * 依赖的 trigger 之后，无论 `candidateTasks` 的行序如何。顺序错了不会报错，只会
 * 退化成 Round 9 的「两序相反」；钉住这一点的用例见 `dependency-fanout-real-pg`
 * 的「B 先 / C 先」对照。
 *
 * 返回本次 claim 的时间戳（trigger 失败时回滚 CAS 用它做锚点）；null = 不派。
 */
export async function resolveDependencyClaimForTask(input: {
  task: DependencyFanoutTask;
  batch: DependencyFanoutBatch;
  taskRepo: Pick<Repository<Task>, "createQueryBuilder">;
  execRepo: DependencyGateRepo;
  windowMs: number;
  dagRunId?: string;
}): Promise<Date | null> {
  const { task, batch, taskRepo, execRepo, windowMs, dagRunId } = input;
  if (!batch.siblingIds.has(task.id)) {
    if (batch.gatePassed.get(task.id) !== true) return null;
    return batch.claims.claimedIds.has(task.id) ? batch.claims.claimedAt : null;
  }
  const satisfied = await areDependenciesSatisfied(
    execRepo,
    task.dependencies,
    {
      acceptFailure: task.acceptFailure === true,
      ...(dagRunId ? { dagRunId } : {}),
    },
  );
  if (!satisfied) return null;
  const single = await claimDependencyTriggers(taskRepo, [task.id], windowMs);
  return single.claimedIds.has(task.id) ? single.claimedAt : null;
}
