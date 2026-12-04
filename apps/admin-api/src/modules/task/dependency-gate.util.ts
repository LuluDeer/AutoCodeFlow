import { In, Repository } from "typeorm";
import {
  ExecutionStatus,
  TaskExecution,
} from "./entities/task-execution.entity";

/**
 * B-6（调度域审计）：依赖满足判定的单一事实源。
 *
 * 背景：该判定此前只存在于 TaskService.checkDependencies（私有）——依赖
 * 扇出（triggerDependentTasks）触发下游前用它校验。而 scheduler 的 misfire
 * 补偿（checkMisfires → enqueue(task, "misfire")）**绕过** TaskService.trigger
 * 直接入队，FIRE_ONCE 任务在依赖未满足时被补偿路径强行触发——上游刚失败
 * 且缺口超阈时，补偿会无视依赖链直接入队。
 *
 * 抽成纯函数（仓储由调用方传入，无 service 依赖 → scheduler/task 两模块
 * 各自 import 工具即可，零模块环——与 block-strategy-gate / execution-terminal
 * 同款纪律），两个消费方判定永不漂移：
 * - TaskService.checkDependencies（依赖扇出触发前）；
 * - SchedulerService.checkMisfires（misfire 补偿入队前，B-6 新增闸）。
 *
 * 语义（自原 checkDependencies 平移，逐字节不变）：
 * - dependencies 为空（null / {} / value 集为空）→ 视为无依赖，满足；
 * - 契约（FIX-1.1 / 迁移 1790000000048）：**value 才是依赖任务 id**；
 * - 全部依赖的**最新一次**执行均为 SUCCESS 才算满足；
 * - 主查询带 take 上限防全量历史入内存；某依赖的最新行被截断挤出窗口时
 *   用按依赖的定向查询（隐式 LIMIT 1）兜底。
 *
 * ## G2-风险 1（迁移 1790000000091）：`synthetic` 行不算「最新一次执行」
 *
 * 「最新一次执行」在本文件里由**两条查询**共同产出（主扫描 + 定向兜底），故
 * `synthetic = false` 在**查询层**加了两遍，而不是在调用方各加一遍过滤：
 * 本函数的两个消费方（TaskService.checkDependencies 扇出前、
 * SchedulerService.checkMisfires 补偿前）拿到的判定因此永不漂移。
 *
 * 为什么必须排除：G2 为「未声明失败边」的下游落一条 `cancelled` 合成行（只为
 * 让 `list_executions` 可见「它没跑」，见 task-execution.entity 的 synthetic
 * 注释）。若该行成为依赖的最新行，孙节点读到的就是 `cancelled` 而不是它上次
 * 的 `SUCCESS` ⇒ 默认 `acceptFailure=false` 下 **孙节点静默不触发**。合成行
 * 从未被任何进程跑过，它是结论不是尝试，对依赖判定应当**如同不存在**。
 *
 * 既有语义的保护：`synthetic` 默认 false 且迁移前不存在合成建行路径 ⇒ 真实尝试
 * 的查询结果与引入本列前**逐字节相同**（只是多一个恒真的谓词）。凡是
 * `synthetic=false` 的 `cancelled` 行，行为与本改动前完全一样（仍不满足依赖）。
 */

/**
 * R4-P3: 单次扫描的执行行数上限。原实现无 take，会把依赖任务的全量历史
 * 拉进内存；加上限后内存有界。权衡：DESC 排序下"每个依赖的最新一次执行"
 * 几乎总落在最近 N 行内；极端场景（某个高频依赖把其余依赖的最新行挤出
 * 窗口）由下方按依赖定向兜底查询补齐，判定语义不变。
 */
export const MAX_DEPENDENCY_EXECUTION_SCAN = 500;

/** G6：失败边——依赖的「最新执行是失败终态」也算满足。 */
const FAILED_TERMINAL_STATUSES: readonly string[] = [
  ExecutionStatus.FAILED,
  ExecutionStatus.TIMEOUT,
  "killed",
  "cancelled",
];

/**
 * R9 · task-36：**单条语句**的依赖 id 上限（分批阈值）。
 *
 * Round 8 的 P1 修法把 `IN (:...ids)` 换成 `= ANY(:ids::uuid[])`——绑定参数个数
 * 从 W 变成 1，于是 PG 的 65535 参数上限不再是天花板。代价是**上限换了个维度**：
 * 不再是「参数个数」而是「单参数体积」+「一次 DISTINCT ON 扫描的去重依赖数」。
 * 实测（真 PG 16.15，单条语句；数据由 `dependency-fanout-real-pg.e2e-spec.ts` ④ 复核）：
 *
 * | 去重依赖数 | 单语句耗时 | 数组参数 | JS 堆增量 |
 * |---|---|---|---|
 * | 10,000 | 34 ms | 0.37 MB | 12.8 MB |
 * | 50,000 | 83 ms | 1.86 MB | 18.7 MB |
 * | 90,000 | 128 ms | 3.35 MB | 31.7 MB |
 * | 400,000 | 517 ms | 14.9 MB | 176 MB |
 *
 * 结论与决策（**不静默**）：
 * - 现实上界不高：单任务的依赖数被 `checkCircularDependency` 的
 *   `TASK_DEPENDENCY_TOO_DEEP`（`MAX_DEPENDENCY_DEPTH = 64`）卡住，故
 *   `allDepIds` ≈ 扇出宽度 W × 64；90,000 去重 id 需要 ≥1,400 个下游同时依赖
 *   同一个上游。
 * - 因此**不设硬 cap**（硬 cap 只能丢依赖 ⇒ 把「不满足」静默判成「满足」，
 *   方向错误）。改为**分批**：把一次大数组拆成若干条语句，单条语句的去重
 *   依赖数 ≤ 本常量，且**每次分批都打一条 warn**（带总数/批数/下游数），
 *   让「超大 DAG 正在走分批路径」在日志面可见。
 * - 分批**语义恒等**：DISTINCT ON 按 `taskId` 分区，各批的 id 集互不相交 ⇒
 *   合并各批结果与整批一次查询逐行相同（由 ④ 的「分批 vs 单条」对拍断言钉住）。
 * - 分批的代价是**总耗时**：9 万 id 由 1 条语句 128 ms 变为 5 条语句合计约 550 ms
 *   （真库实测）。换来的是单语句内存与参数体积有界（32 MB → 每批 ≤ 8 MB 量级）。
 */
export const MAX_DEP_IDS_PER_STATEMENT = 20_000;

/** R9 · task-36：分批时使用的日志面（窄签名，便于调用方直接传 Nest Logger）。 */
export interface DependencyGateLogger {
  warn(message: string): void;
}

/**
 * R10 · task-36②：**兜底**日志面——分批永不静默。
 *
 * 背景：R9 把 `allDepIds` 改成 2 万/条的分批，并约定「每次分批打一条 warn」。
 * 但类型上 `options.logger` 是**可选**的，新调用方漏传就退化成「静默分批」：
 * 语义恒等（分片结果合并 = 整批一次查），日志面上却与「静默截断」不可区分，
 * 违反仓库「不许静默降级」的纪律。
 *
 * 本默认实现把「漏传」从「静默」变成「console 可见」；生产入口
 * `resolveDependencyFanoutBatch` 的 `logger` 字段已改为**必填**（Nest Logger），
 * 类型层直接拦住新调用方。两者叠加：类型上漏传编译不过，运行期即使绕过类型
 * （纯 JS 调用方 / `as any`）也仍有一行 warn 落到 console。
 */
export const DEFAULT_DEPENDENCY_GATE_LOGGER: DependencyGateLogger = {
  warn: (message: string): void => console.warn(message),
};

export interface DependencySatisfactionOptions {
  /**
   * G6 失败边：true 时，依赖的最新执行若是**失败终态**
   * （FAILED/TIMEOUT/KILLED/CANCELLED）也算满足。
   *
   * 只对声明了 `runOnUpstreamFailure` 的任务开启（调用方按任务行传入）——
   * 不能全局开启：那会让所有依赖任务在上游失败时被误触发。
   */
  acceptFailure?: boolean;

  /**
   * R9 · task-36：分批日志面。**只有批读路径**（`areDependenciesSatisfiedBatch`）
   * 在触发分批时用它 warn；单任务路径恒不分批（它按依赖逐个兜底，没有大数组）。
   *
   * R10 · task-36②：不传不再是「不记日志」——回落
   * `DEFAULT_DEPENDENCY_GATE_LOGGER`（console.warn）。生产入口
   * `resolveDependencyFanoutBatch` 的 `logger` 已是**必填**，正常装配不会走到兜底；
   * 兜底只为「绕过类型的调用方 / 内存替身单测」保留可见性。
   */
  logger?: DependencyGateLogger;

  /**
   * R9 · task-36：分批阈值覆盖（**只给测试用**——生产恒取
   * `MAX_DEP_IDS_PER_STATEMENT`）。允许用很小的值在少量数据上验证「分批 ⇒
   * 多条语句 + 一条 warn + 结论与单条一致」，不必造 2 万行夹具。
   */
  chunkSize?: number;

  /**
   * DAG 批次标记（加性可选）：传入时，依赖的「最新执行」优先在同一批次内
   * 匹配——即 `exec.params?._dagRunId === dagRunId` 的执行；同批次找不到时
   * 才回落既有「全量最新执行」语义（保兼容，未标记的历史执行照常判定）。
   * 不传该字段时判定路径与改动前逐字节一致。
   */
  dagRunId?: string;

  /**
   * R16 · task-62：把本函数**已经取回**的「每个依赖的最新执行行」交给调用方
   * （只写不读，供扇出观测复用）。行的列集只含本查询本来就 select 的字段
   * （R16 只多取一列 `endTime`），**不新增任何语句**。
   *
   * 为什么要暴露：`triggerDependentTasks` 的 R15 跨实例 warn 需要「依赖的
   * 最新执行是否已在 claim 之后结束」来排除「极快依赖已跑完」的误报；这份行集
   * 在依赖闸的 `DISTINCT ON` 里已经查过，再查一次就违反 R7 的语句数预算。
   */
  latestOut?: Map<string, { status: string; endTime: Date | null }>;
}

/** 状态判定（单任务与批量两条路径共用的唯一谓词）。 */
export function isDependencyStatusSatisfied(
  status: string,
  acceptFailure: boolean,
): boolean {
  if (status === ExecutionStatus.SUCCESS) return true;
  return acceptFailure && FAILED_TERMINAL_STATUSES.includes(status);
}

/** 批量依赖闸的输入项（一个下游任务一条）。 */
export interface DependencyGateTask {
  id: string;
  dependencies: Record<string, unknown> | null | undefined;
  acceptFailure?: boolean;
}

/** 批量依赖闸的仓储面：真实装配是 Repository；内存替身可以只给 find/findOne。 */
export type DependencyGateRepo = Pick<
  Repository<TaskExecution>,
  "find" | "findOne"
> & {
  createQueryBuilder?: Repository<TaskExecution>["createQueryBuilder"];
};

/**
 * R7 · task-31①：**整批**依赖闸（扇出路径专用）。
 *
 * ## 为什么可以批读（与 `areDependenciesSatisfied` 的逐条等价）
 *
 * 单任务版本由两段查询组成：主扫描（`taskId IN (该任务的依赖)`、`synthetic=false`、
 * `createdAt DESC`、`take=MAX_DEPENDENCY_EXECUTION_SCAN`）+ 每个「窗口里缺席」的
 * 依赖一次定向 `findOne`（`ORDER BY createdAt DESC LIMIT 1`）。两段合起来的**净语义
 * 恒等于「每个依赖的最新一条真实执行」**：
 *   · 依赖的最新行落在 500 行窗口内 → 主扫描取到的就是它（窗口按 createdAt DESC 排序，
 *     同一依赖的首行即最新行）；
 *   · 不在窗口内 → 定向 findOne 取到的就是它。
 * 所以本函数用一条 `DISTINCT ON ("taskId") … ORDER BY "taskId", "createdAt" DESC,
 * "id" DESC` 直接把「每个依赖一条最新行」下推到 SQL：返回行数 ≤ 去重依赖数（不再有
 * 500 行窗口，也就不再需要定向兜底 findOne）。
 *
 * 逐条差异（如实登记，方向均为「更确定」而非「更宽松」）：
 *   ① createdAt 完全相同的两行：旧实现的主扫描/兜底都没有 id 决胜键 ⇒ PG 返回哪行
 *      是未定义的；新实现用 `id DESC` 固定决胜（与 attachLastExecutionSummary 同口径，
 *      并命中迁移 1790000000049 的 (taskId, createdAt DESC, id DESC) 索引）。只有
 *      毫秒级并列时才可能选到不同行，且旧实现本就不可复现。
 *   ② `dagRunId`：旧实现只在**该任务的 500 行窗口内**找 `params._dagRunId` 命中行，
 *      找不到才回落到「最新行」。新实现直接取该依赖**全历史最新的一条同批次行**
 *      （第二条 DISTINCT ON）。差异只在「同批次行被 >500 条更新的执行挤出窗口」时
 *      出现：旧实现会误用别的批次的最新行判定，新实现用同批次行——即 dagRunId
 *      选项的文档化意图（同批次优先）。该场景要求单个 DAG 批次的依赖累计 >500 条
 *      执行，实践不可达。
 *
 * ## 为什么保留 `find` 兜底分支
 *
 * 单测里的内存替身没有 QueryBuilder（`createQueryBuilder` 不存在），此时逐任务复用
 * `areDependenciesSatisfied`（逐字节旧语义）。真实装配（Repository）恒走批量分支；
 * 与 `attachLastExecutionSummary` 的「内存替身单测兜底」同款纪律。
 */
export async function areDependenciesSatisfiedBatch(
  execRepo: DependencyGateRepo,
  tasks: readonly DependencyGateTask[],
  options: DependencySatisfactionOptions = {},
): Promise<Map<string, boolean>> {
  const satisfied = new Map<string, boolean>();
  if (tasks.length === 0) return satisfied;

  const depsByTask = new Map<string, string[]>();
  const allDepIds = new Set<string>();
  for (const task of tasks) {
    const ids = Object.values(task.dependencies ?? {}).filter(
      (value): value is string => typeof value === "string",
    );
    depsByTask.set(task.id, ids);
    for (const id of ids) allDepIds.add(id);
  }
  // 无依赖（null / {} / 空值集）恒满足且零查询——与单任务版本逐字一致。
  if (allDepIds.size === 0) {
    for (const task of tasks) satisfied.set(task.id, true);
    return satisfied;
  }

  if (typeof execRepo.createQueryBuilder !== "function") {
    for (const task of tasks) {
      satisfied.set(
        task.id,
        await areDependenciesSatisfied(execRepo, task.dependencies, {
          ...(task.acceptFailure ? { acceptFailure: true } : {}),
          ...(options.dagRunId ? { dagRunId: options.dagRunId } : {}),
        }),
      );
    }
    return satisfied;
  }

  const ids = [...allDepIds];
  // R9 · task-36：分批（见 MAX_DEP_IDS_PER_STATEMENT 头注的数据与决策）。
  // 单条语句的 id 数 ≤ chunkSize；分片之间**不相交**，故合并结果与整批一次
  // 查询逐行相同。超阈值时**必须** warn——分批是可见的降级路径，不是静默截断。
  const chunkSize = Math.max(
    1,
    Math.trunc(options.chunkSize ?? MAX_DEP_IDS_PER_STATEMENT) ||
      MAX_DEP_IDS_PER_STATEMENT,
  );
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += chunkSize) {
    chunks.push(ids.slice(i, i + chunkSize));
  }
  if (chunks.length > 1) {
    // R10 · task-36②：`logger` 可缺省，但缺省时走 console 兜底（永不静默）。
    (options.logger ?? DEFAULT_DEPENDENCY_GATE_LOGGER).warn(
      `R9 dependency gate: ${ids.length} distinct dependency ids across ${tasks.length} downstream task(s) exceed ${chunkSize} per statement — issuing ${chunks.length} batched DISTINCT ON queries (semantics unchanged, per-chunk results merged)`,
    );
  }
  const selectColumns = [
    "dep.id",
    "dep.taskId",
    "dep.status",
    "dep.params",
    "dep.createdAt",
    // R16 · task-62：只多取这一列（不新增语句）——扇出观测用它判「最新执行
    // 是否已在 claim 之后结束」。endTime 由终态写入方用 JS `Date` 参数落库
    // （与 `lastTriggerTime` 同属进程墙钟口径），**不是** `DEFAULT now()` 的
    // `createdAt` 口径，因此两者可以直接比较（见 R11 ② / R12 的时钟结论）。
    "dep.endTime",
  ];
  /**
   * 对每个 id 分片跑同一条 `DISTINCT ON (taskId)`，把各片结果合并成
   * taskId → 行 的 Map。分片互不相交 ⇒ 不存在同名键冲突。
   */
  const selectLatestByChunk = async (extraWhere?: {
    sql: string;
    params: Record<string, unknown>;
  }): Promise<Map<string, TaskExecution>> => {
    const out = new Map<string, TaskExecution>();
    for (const chunk of chunks) {
      // R9-FIX（P1，真 PG 暴露）：`IN (:...ids)` 把每个依赖展开成**一个**绑定
      // 参数，而 PG 扩展协议的绑定参数上限是 **65535**（实测 65535 OK /
      // 65536 FAIL）。参数总量 = 所有下游 × 所有依赖的去重数：300 下游 × 300
      // 依赖 = 9 万 ⇒ 整批 `bind message ... requires 65536` 抛错，**一行都不
      // 返回**（不是变慢，是闸整批判定失败）。
      // 改 `= ANY(:ids::uuid[])`：整个 id 集是**一个**数组参数，参数个数恒为 1
      // （+dagRunId 那条的 1 个），与 W 无关；PG 的 ScalarArrayOp 仍走
      // `(taskId, createdAt DESC, id DESC)` 索引（等价于 `IN (…)` 的索引路径）。
      //
      // 语义等价（NULL 处理逐项核对）：
      //   · 列值 NULL：`x IN (a,b)` 与 `x = ANY(ARRAY[a,b])` 都是 NULL ⇒ 同样不命中；
      //   · 数组里含 NULL：`x IN (a,NULL)` 与 `x = ANY(ARRAY[a,NULL])` 都是「x=a 时
      //     TRUE，否则 NULL」⇒ 同样不命中；WHERE 只认 TRUE，两者过滤结果一致；
      //   · 空集：`IN ()` 是语法错误、`= ANY(ARRAY[]::uuid[])` 为 FALSE——本函数在
      //     `allDepIds.size === 0` 处已提前返回，两条路径都不会走到空数组，此差异
      //     不可达；即便走到，新行为（判不满足）也正是空集应有的结论。
      //   · 非 uuid 字符串：两者都会因 `uuid` 比较/转型报错（旧版按参数、新版按数组
      //     整体报错），差异只在错误文案与时机，都是「本批次失败」而非静默错判。
      let qb = execRepo
        .createQueryBuilder("dep")
        .select(selectColumns)
        .distinctOn(["dep.taskId"])
        .where("dep.taskId = ANY(:ids::uuid[])", { ids: chunk })
        .andWhere("dep.synthetic = false");
      if (extraWhere) qb = qb.andWhere(extraWhere.sql, extraWhere.params);
      const rows: TaskExecution[] = await qb
        .orderBy("dep.taskId", "ASC")
        .addOrderBy("dep.createdAt", "DESC")
        .addOrderBy("dep.id", "DESC")
        .getMany();
      for (const row of rows) {
        if (!out.has(row.taskId)) out.set(row.taskId, row);
      }
    }
    return out;
  };

  const latestByDep = await selectLatestByChunk();

  let taggedByDep: Map<string, TaskExecution> | null = null;
  if (typeof options.dagRunId === "string" && options.dagRunId.length > 0) {
    // 同上：单数组参数，参数个数恒为 2（ids 数组 + dagRunId），与 W 无关。
    taggedByDep = await selectLatestByChunk({
      sql: "(dep.params ->> '_dagRunId') = :dagRunId",
      params: { dagRunId: options.dagRunId },
    });
  }

  // R16 · task-62：把上面的行集（判定实际使用的「同批次优先 / 否则最新」那一行）
  // 交给调用方复用。内存替身路径没有 QueryBuilder、拿不到行集 ⇒ 不写；
  // 观测侧会退化为 R15 的旧口径（宁可多报，不假绿）。
  if (options.latestOut) {
    for (const depId of allDepIds) {
      const latestExec = taggedByDep?.get(depId) ?? latestByDep.get(depId);
      if (latestExec) options.latestOut.set(depId, latestExec);
    }
  }

  for (const task of tasks) {
    const depIds = depsByTask.get(task.id) ?? [];
    let ok = true;
    for (const depId of depIds) {
      // dagRunId：同批次行优先；没有则回落最新行（与单任务分支的 chosen 逻辑同义）。
      const latestExec = taggedByDep?.get(depId) ?? latestByDep.get(depId);
      if (!latestExec) {
        ok = false;
        break;
      }
      if (
        !isDependencyStatusSatisfied(
          latestExec.status as string,
          task.acceptFailure === true,
        )
      ) {
        ok = false;
        break;
      }
    }
    satisfied.set(task.id, ok);
  }
  return satisfied;
}

export async function areDependenciesSatisfied(
  execRepo: Pick<Repository<TaskExecution>, "find" | "findOne">,
  dependencies: Record<string, unknown> | null | undefined,
  options: DependencySatisfactionOptions = {},
): Promise<boolean> {
  if (!dependencies || Object.keys(dependencies).length === 0) {
    return true;
  }

  const dependencyIds = Object.values(dependencies);
  if (dependencyIds.length === 0) return true;

  // 既有路径（dagRunId 未传）逐字节不变：主扫描 + 定向兜底取每个依赖的最新真实执行。
  const recentExecutions = await execRepo.find({
    // G2-风险 1：`synthetic = false` —— 为可见性合成的行（如 G2 的 cancelled 行）
    // 不参与「最新执行」语义。真实尝试（false）的行集与判定与改动前逐字节相同。
    where: { taskId: In(dependencyIds as string[]), synthetic: false },
    order: { createdAt: "DESC" },
    take: MAX_DEPENDENCY_EXECUTION_SCAN,
  });

  // Group by taskId and get the most recent execution for each
  const latestByTask = new Map<string, TaskExecution>();
  for (const exec of recentExecutions) {
    if (!latestByTask.has(exec.taskId)) {
      latestByTask.set(exec.taskId, exec);
    }
  }

  // Check if all dependencies have successful executions
  for (const depId of dependencyIds) {
    let latestExec = latestByTask.get(depId as string);
    if (!latestExec) {
      // take 截断兜底：该依赖有历史但未落在本窗口内（或从未运行过），
      // 定向补查一次；仍为空则视作依赖未满足（保持原语义）。
      // G2-风险 1：兜底查询同样带 `synthetic = false`——两条查询必须同口径，
      // 否则合成行会从这条后门重新成为「最新执行」（主扫描有、兜底没有的漂移
      // 恰好是「换个窗口就变结论」的静默不一致）。
      latestExec = await execRepo.findOne({
        where: { taskId: depId as string, synthetic: false },
        order: { createdAt: "DESC" },
      });
      if (latestExec) {
        latestByTask.set(depId as string, latestExec);
      }
    }
    if (!latestExec) return false;

    const dagRunId = options.dagRunId;
    if (typeof dagRunId === "string" && dagRunId.length > 0) {
      // DAG 批次语义：同批次有执行时只认同批次的那条；同批次一条都没有时
      // 回落到上面的「最新执行」（未标记的历史执行照常判定，保兼容）。
      // 同批次内按 createdAt 倒序取最新一条（主扫描已倒序，兜底也倒序）。
      const tagged: TaskExecution | undefined = recentExecutions.find(
        (exec) =>
          exec.taskId === depId &&
          (exec.params?._dagRunId as unknown) === dagRunId,
      );
      let chosen = tagged;
      if (!chosen) {
        const fallback = await execRepo.findOne({
          where: {
            taskId: depId as string,
            synthetic: false,
          },
          order: { createdAt: "DESC" },
        });
        if (fallback && (fallback.params?._dagRunId as unknown) === dagRunId) {
          chosen = fallback;
        }
      }
      if (chosen) latestExec = chosen;
    }

    if (
      !isDependencyStatusSatisfied(
        latestExec.status as string,
        options.acceptFailure === true,
      )
    ) {
      return false;
    }
  }

  return true;
}
