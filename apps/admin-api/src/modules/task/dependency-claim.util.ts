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
  /** 批内兄弟依赖的下游 id：**不进**批读闸/批 claim，由调用方逐任务处理。 */
  siblingIds: Set<string>;
  /** 批量路径的依赖闸结论（不含 siblingIds 里的任务）。 */
  gatePassed: Map<string, boolean>;
  /** 批量路径的 claim 结果（只含「闸通过」的那些 id）。 */
  claims: DependencyClaimBatch;
}

/**
 * R7 · task-31①：把「整批闸 + 整批 claim」收成一次调用（2 条语句，与 W 无关）。
 *
 * 抽成独立函数（而不是留在 `triggerDependentTasks` 里）有两个理由：① 那个函数
 * 已经在体量基线上，再加 40 行会把最长函数体顶穿；② 「先闸后 claim」这两步的
 * 语义与等价性论证都在本模块头注里，与调度路径的循环体分开更不容易被误改。
 *
 * **批内兄弟依赖**（下游 B 也依赖同批另一个下游 A）必须排除在批量路径之外：
 * 旧实现里 A 的 trigger 会先落一条 PENDING 执行行，B 的闸随后读到它（PENDING 不算
 * 满足）⇒ B 被跳过、等 A 完成后再由 A 的回调触发。批读只有一个快照，看不到这条
 * 新行 ⇒ 这类任务交回调用方逐任务处理，逐字节保留旧语义。
 */
export async function resolveDependencyFanoutBatch(input: {
  taskRepo: Pick<Repository<Task>, "createQueryBuilder">;
  execRepo: DependencyGateRepo;
  tasks: readonly DependencyFanoutTask[];
  windowMs: number;
  dagRunId?: string;
  /**
   * R9 · task-36：批读闸分批时的日志面（`areDependenciesSatisfiedBatch` 的
   * `options.logger`）。**必须由生产调用方传入**——分批是可见的降级路径，
   * 静默分批与静默截断在日志面上无法区分，等于没有兜底。
   */
  logger?: DependencyGateLogger;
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
  const batchTasks = tasks.filter((task) => !siblingIds.has(task.id));
  const gatePassed = await areDependenciesSatisfiedBatch(
    execRepo,
    batchTasks,
    dagRunId ? { dagRunId, logger } : { logger },
  );
  const claims = await claimDependencyTriggers(
    taskRepo,
    batchTasks
      .filter((task) => gatePassed.get(task.id) === true)
      .map((task) => task.id),
    windowMs,
  );
  return { siblingIds, gatePassed, claims };
}

/**
 * R7 · task-31①：**单个**下游的「该不该派、抢没抢到」判定（两条路径的统一出口）。
 *
 * · 批量路径（绝大多数）：结论已经在 `batch.gatePassed` / `batch.claims` 里，
 *   这里只做一次 Map 查询——**零语句**。
 * · 批内兄弟依赖：退回逐任务「闸 → claim」（2 条语句），与旧实现逐字节一致
 *   （理由见 `resolveDependencyFanoutBatch`）。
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
