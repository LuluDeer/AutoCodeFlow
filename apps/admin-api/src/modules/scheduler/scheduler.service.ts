import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
  Optional,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import {
  And,
  DataSource,
  EntityManager,
  Equal,
  In,
  IsNull,
  LessThan,
  MoreThan,
  Raw,
  Repository,
  FindOptionsSelect,
} from "typeorm";
import { InjectQueue } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import { ConfigService } from "@nestjs/config";
import { Cron, CronExpression } from "@nestjs/schedule";
// S3-C5：收尾协调记录的租约持有者/进程启动标识（先例：app-deployment 的
// ROLLOUT_INSTANCE_ID、execution-events-relay 的实例随机 id）。
import { hostname } from "os";
import { randomBytes } from "crypto";
import * as nodeCron from "node-cron";
import {
  Task,
  TaskStatus,
  TaskTriggerType,
  MisfireStrategy,
  normalizeTaskPriority,
} from "../task/entities/task.entity";
import {
  findActiveMaintenanceWindow,
  lastWindowCronFireBefore,
  MAINTENANCE_WINDOW_LOOKBACK_MINUTES,
} from "../task/maintenance-window.util";
// B-6: misfire 补偿入队前的依赖闸（与 TaskService.checkDependencies 同一实现）
import { areDependenciesSatisfied } from "../task/dependency-gate.util";
// CORE-02: 重试退避抖动——±20% 摊开同周期失败任务的的重试时刻
import { jitteredRetryDelayMs } from "../task/retry-backoff.util";
// A4: DB 优先级(4=紧急) → BullMQ 出队优先级(1=最高)的方向换算——此前入队
// 直传 DB 原值，方向倒置（紧急任务反而最后出队）。
import { toBullPriority } from "../../common/utils/task-priority.util";
// rt-5（CRON-GUARD）：@Cron 方法体的顶层异常闸（全仓唯一实现；本文件的
// guardTick 在此之上只加重入闸，不再自带第二份 try/catch）
import { guardedCron } from "../../common/utils/cron-guard.util";
import {
  TaskExecution,
  ExecutionStatus,
  ExecutionFailureReason,
  // correctness #3 根治（阶段 ③/④）：广播目标集合的**唯一**读取口径
  // （与 artifacts 的上传鉴权共用一份实现）。
  readBroadcastTargetIds,
} from "../task/entities/task-execution.entity";
// A1: 终态跃迁（条件 UPDATE + RETURNING + 驱动兜底）与开放态常量的单一事实源。
import {
  OPEN_EXECUTION_STATUSES,
  isTerminalStatus,
  transitionToTerminal,
} from "../task/execution-terminal";
// S3-C5: 收尾门禁拒绝的监控面计数（运行时值导入，无模块环——同 task/execution-terminal
// 与 agent 运行时的既有用法）。
import { recordRuntime } from "../metrics/runtime-metrics-entry";
// 仅类型导入（编译期擦除）：把门禁产出的 reason 钉在指标字典的取值联合上。
import type { RuntimeStaleFinalizationDeferredReason } from "../metrics/runtime-metrics";
// correctness #4：同上——超时桶的动作分档钉在 RUNTIME_COUNTERS 的 `action` 标签闭集上
// （新增一档策略而忘记登记标签 ⇒ 编译期红，而不是让新取值变成裸 label）。
import type { SweepTimeoutActionLabel } from "../metrics/runtime-metrics";
// N-14：blockStrategy 闸门单一事实源（与 TaskService.trigger 共享）
import {
  applyBlockStrategyGate,
  releaseExecutorSlotByAddress,
} from "../task/block-strategy-gate";
// MUTEX-01：互斥组快照解析（执行入队时从 task→application 带下）。
import { resolveTaskMutexGroupId } from "../task/execution-mutex";
import { buildScheduleExecutionTriggerColumns } from "../task/execution-trigger.util";
import { Executor, ExecutorStatus } from "../executor/entities/executor.entity";
import { ExecutorService } from "../executor/executor.service";
import {
  RedisLockService,
  Lock,
} from "../../common/services/redis-lock.service";
import {
  SchedulerMetricsService,
  SchedulerMetricsSnapshot,
  SchedulerMetricsDerived,
} from "./scheduler-metrics.service";
// OBS-01: 调度入队链路追踪（disabled 时全短路零开销）
import { TracingService } from "../../common/tracing/tracing.service";
import { AuditService } from "../audit/audit.service";
import { assertPinnedNodeOwner } from "../node/personal-node-dispatch";
import * as ack from "./stale-claim-grace.util";

/** TASK-006: Leader Election 锁 key（RedisLockService 会加 lock: 前缀） */
export const SCHEDULER_LEADER_LOCK_KEY = "scheduler:leader";
/**
 * Leader 锁 TTL；RedisLockService 内置 watchdog 以 TTL/3 周期续期。
 *
 * INCIDENT-2026-10-28（P1-3）：30s → 90s。10-28 11:59 的事件循环冻结实测
 * 28~40s，30s TTL 会被直接打穿（丢锁 → demote → 丢落点）。90s 覆盖该量级；
 * 10-26 那次 87s 卡顿仍在边缘，但 P0-1（demote 不再清定时器）已使"丢锁"
 * 不再等于"丢调度"，所以这里只需降低触发频率，不再承担正确性。
 */
export const SCHEDULER_LEADER_TTL_MS = 90_000;
/**
 * 非 Leader（跟随者）重试竞选间隔。
 *
 * INCIDENT-2026-10-28（P1-3）：15s → 3s。丢锁后越快拿回，调度真空越短。
 * 竞选尝试是单次 `SET NX`，3s 间隔的额外 Redis 压力可忽略。
 */
export const SCHEDULER_LEADER_RETRY_MS = 3_000;
/**
 * INCIDENT-2026-10-28（P1-3）：Leader 租约校验周期——**固定值，不随 TTL 缩放**。
 *
 * 此前校验周期 = `SCHEDULER_LEADER_TTL_MS / 2`，于是"TTL 越长，真故障时发现
 * 并切换得越慢"：TTL 提到 90s 会让校验变成 45s。解耦后校验恒为 15s。
 */
export const SCHEDULER_LEADER_VERIFY_MS = 15_000;
/**
 * INCIDENT-2026-10-28（P1-3）：连续 N 次 extendLock 失败才 demote。
 *
 * 单次失败可能只是 Redis 抖动/命令超时（`commandTimeout: 3000`）；此前一次
 * 失败即 demote，会让一次网络毛刺升级成调度中断。取 2 次（≥1 个校验周期）。
 *
 * 与 RedisLockService 的 `REDIS_LOCK_WATCHDOG_MAX_CONSECUTIVE_FAILURES = 3`
 * 区分：那个数的是**续期**失败，本常量数的是**归属校验**失败，两者独立。
 */
export const SCHEDULER_LEADER_VERIFY_MAX_FAILURES = 2;
/**
 * fail-open 降级期间（isLeader 但 leaderLock === null，Redis 不可用）的重试
 * 间隔：Redis 恢复后 5s 内补拿真实锁并收敛为单 Leader，把"多实例同时降级
 * 运行"的窗口压到最短。正确性本身由 DB 条件 claim 兜底（claimTaskTrigger /
 * transitionToTerminal），此项只压缩重复扫描开销的持续时长。
 */
export const SCHEDULER_LEADER_FAILOPEN_RETRY_MS = 5_000;

/**
 * N5: 单个任务的 stale 回收阈值：max(2 × taskTimeout, 60s)。executor /
 * processor 负责硬超时，stale 扫描只负责抢救 dispatch/callback 丢失的行，
 * 因此保守地等待两个超时周期（下限 60s）后才置 FAILED。
 */
function staleThresholdMs(timeoutSec: number): number {
  return Math.max(timeoutSec * 2, 60) * 1000;
}

/**
 * correctness-security #3：广播执行行的「不参与 stale 自动恢复」排除项。
 *
 * ## 两个阶段（先止血、后根治，本函数同时承载）
 *
 * **阶段 1（止血，上一轮）**：`ExecutorService.dispatchBroadcast` 当时**既不写**
 * `executorId` 也不写 `executorAddress`（一个执行行的占用标记只能落一个地址，
 * 扇出目标没有落点），于是 `collectRunningLiveness` 在
 * `const addr = c.exec.executorAddress; if (!addr) continue;` 处直接跳过该行——
 * 活性探测**永远走不到**。机队明明还在心跳里上报 `runningExecutionIds` 含该
 * executionId，也判不出"还活着"：超过 stale 阈值即被判
 * `TIMEOUT` / `FAILED(stale_recovered)`；随后 `notifyExecutorKill` 因地址为空
 * 直接 return（**零 kill**），`scheduleRetryAfterRecovery` 再广播一次 ⇒
 * **真双跑**。止血 = 这种行**一律**不进候选集。
 *
 * **阶段 2（根治，迁移 1790000000202）**：扇出目标集合真的落到行上了
 * （`broadcastTargetIds`），于是排除项**收窄**为「**没有**目标集合的广播行」：
 *   - 有目标集合 ⇒ **不再排除**，回到扫描候选集，由 `collectRunningLiveness`
 *     按目标逐个判定活性（任一目标 ONLINE 且上报含该 executionId ⇒ defer），
 *     并由恢复路径按目标扇出 kill / 释放（见 `recoverStaleExecutionsBody`）；
 *   - 没有目标集合（`NULL` / 非数组 / 空数组）⇒ 仍然排除。这些是**存量**广播行
 *     与超上限没落集合的行：它们的扇出目标事后无从还原，放进来只会重演双跑
 *     （kill 依旧 no-op）。这是**刻意选择的失败方向**：宁可留一条僵尸行等人工，
 *     也不要让机队双跑。
 *
 * ## 观测
 *
 * 被本排除项挡下的行数经 `REC-01-broadcast` 暴露（0 时不刷 warn），语义是
 * **「无目标集合的广播行数」**——恒 0 才说明机队里没有「sweep 管不到的广播行」
 * 在积压。
 *
 * ## NULL 语义
 *
 * `isBroadcast` 可空且存量行不回填（实体注释约定「保守按非广播处理」），故用
 * `IS NOT TRUE` 而不是 `= false`：后者在 SQL 三值逻辑下会让 NULL 行既不在
 * 排除集、也不在候选集（`NULL = false` 为 NULL）——存量行将永久失去自动恢复。
 *
 * ## 形态（为何是 Raw）
 *
 * find 的对象语法只能表达 AND，顶层 OR 只能靠 where 数组；而这里需要
 * "AND 内部嵌一个跨列 OR"。`Raw` 的 getSql 返回值会**整体替换**该键的条件，
 * 因此表达式自带括号（不会与既有的 `status AND startTime` 抢优先级），且
 * `aliasPath` 形如 `TaskExecution.isBroadcast`——PG 下未加引号的 camelCase 列名
 * 会被折叠成小写（列名找不到），故按段重建带引号的形式。
 *
 * `jsonb_typeof` 守卫是**必须的**：`jsonb_array_length` 对非数组输入直接报错
 * （`cannot get array length of a scalar`），脏数据会让整个 sweep 查询红掉。
 */
function broadcastRowExclusion() {
  return Raw((aliasPath: string) => {
    const [tableAlias] = aliasPath.split(".");
    const col = (name: string) => `"${tableAlias}"."${name}"`;
    // SQL：("TaskExecution"."isBroadcast" IS NOT TRUE
    //   OR "TaskExecution"."executorAddress" IS NOT NULL
    //   OR ("TaskExecution"."broadcastTargetIds" IS NOT NULL
    //       AND jsonb_typeof("TaskExecution"."broadcastTargetIds") = 'array'
    //       AND jsonb_array_length("TaskExecution"."broadcastTargetIds") > 0))
    return (
      `(${col("isBroadcast")} IS NOT TRUE` +
      ` OR ${col("executorAddress")} IS NOT NULL` +
      ` OR (${col("broadcastTargetIds")} IS NOT NULL` +
      ` AND jsonb_typeof(${col("broadcastTargetIds")}) = 'array'` +
      ` AND jsonb_array_length(${col("broadcastTargetIds")}) > 0))`
    );
  });
}

/**
 * correctness #3 根治（阶段 ④）：广播槽位释放的**一次性闸**键。
 *
 * 与回调侧（`execution-callback.collaborator.ts` 的 `releaseBroadcastSlotOnce`）
 * **必须是同一个键** `slot-release:<executionId>:<address>`（TTL 10min，覆盖执行器
 * 的重试窗）：sweep 逐目标释放之后，那个目标**仍可能**迟到一个回调（重复回调分支
 * 也会释放一次），两边共用一份闸才能做到「一个目标只减一格」。
 *
 * 为什么把字面量抄在这个文件里而不是从回调侧 import：scheduler 是上游模块
 * （task 模块的执行器协作面不被 scheduler 反向依赖），为一个字符串建立
 * scheduler → task/execution-callback 的 import 会把模块依赖图拧成双向。
 * 代价是"两处必须一致"，故 spec 里有一条**源码级契约断言**钉住两边的键模板
 * （与 `protocol-version-consistency.spec.ts` 读源文本钉三端常量同一手法）。
 */
function broadcastSlotReleaseKey(executionId: string, address: string): string {
  return `slot-release:${executionId}:${address}`;
}

/**
 * N6: 跨实例触发去重锁 TTL 的下限（毫秒）。去重窗口语义是"同一触发周期内
 * 至多一次触发"，取 1s 下限用于抵御亚秒级重复回调；fixed_rate 在减去
 * 抖动缓冲后（如 fixedRate=1s → 500ms）也以此下限兜底。
 */
export const TRIGGER_DEDUP_MIN_TTL_MS = 1_000;

/**
 * N6 残留（round5v2 §2.3）：fixed_rate 去重窗口的相位滞后缓冲（毫秒）。
 * 定时器 tick 在 t 时刻回调，enqueue 内 acquireLock 要到 t+δ 才真正拿到锁
 * （δ = tick→锁获取的异步滞后，几十 ms 量级），锁在 t+δ+TTL 过期。若
 * TTL 恰等于周期 P，下一 tick（t+P）落入锁剩余的 δ 窗口被 NX 拒绝 → 该
 * 周期被跳过，实测表现为 15s/30s 混合节奏。TTL 取 P - 缓冲，保证锁在
 * 下一 tick 前必定过期。
 */
export const TRIGGER_DEDUP_JITTER_BUFFER_MS = 500;

/**
 * FIX-2.3: 短周期档上限（毫秒）。fixed_rate 周期 ≤ 此值时，「周期 - 抖动
 * 缓冲」的既有公式会被 MIN_TTL 下限抵消（TTL==周期，相位陷阱回归），改用
 * clamp(period×0.5, 200, 1000) 缩窗——详见 computeTriggerDedupTtlMs。
 */
export const TRIGGER_DEDUP_SHORT_PERIOD_MAX_MS = 1_500;

/**
 * F-3/F-6（调度域审计）：Node 定时器与 Redis PEXPIRE 的毫秒上限（2^31-1）。
 * setInterval/setTimeout 的 delay 经 int32 强转——超过 2^31-1 ms 的值会
 * **回绕成负数 = 立即触发**（1ms 定时器风暴）；Redis PEXPIRE 同样只接受
 * int4 毫秒。DTO 的 fixedRate 已用 @Max(2147483) 秒双重封顶（int4 列 +
 * 本上限，见 create-task.dto.ts 的 TASK_FIXED_RATE_MAX_SECONDS），这里是
 * 对**存量行**（封顶前写入）与未来其他调用方的纵深防御。
 */
export const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

/**
 * N5: stale 扫描的固定兜底窗口——timeout=0（不限时）任务的最短回收延迟。
 */
export const STALE_SCAN_FALLBACK_MS = 60 * 60 * 1000;

/**
 * S3-C5：收尾租约存活期（毫秒）。
 *
 * **必须 < staleThresholdMs 的下限（60s）**：租约只用于挡「另一个正在收尾的
 * 实例」这一个瞬时窗口，绝不能把同一条执行的**下一回合**挡在门外——一条被
 * 收尾成 FAILED 的执行仍可被 processor 重新 claim（legacy 语义），它再一次变成
 * stale RUNNING 至少要再过 60s（stale 阈值下限）。30s 既足够覆盖一次收尾事务，
 * 又保证 60s 后租约必定已过期、下一回合可正常收尾。
 */
export const STALE_FINALIZATION_LEASE_MS = 30_000;

/**
 * S3-C5：收尾记录追加时用到的 JSON 包含键（去重用，不含 `at`）。
 *
 * 为什么按包含键去重：被拒绝的行每个 tick（2 分钟）都会被重扫一次，若每次都
 * 追加一条 deferral 记录，`recoveryHistory` 会以 720 条/天的速度膨胀。用
 * `recoveryHistory @> :deferralKey` 判据把「同一原因 + 同一 successor」的重复
 * 拒绝折叠成一条（successor 变化时才会追加新条目）。
 */
export const FINALIZATION_DEFERRED_KIND = "finalization_deferred";

/**
 * S3-C5：被拒绝收尾行的诊断查询（只读）。
 *
 * 必须在**事务外**执行：PG 事务里任何一条语句报错都会把事务打成 aborted，
 * 一个纯诊断查询失败不该把同批已赢下的收尾一起回滚。
 */
const FINALIZATION_DEFERRAL_DIAGNOSTIC_SQL = `
  SELECT e."id"::text AS "id",
         e."status"::text AS "status",
         f."leaseOwner"::text AS "leaseOwner",
         f."leaseExpiresAt" AS "leaseExpiresAt",
         succ."id"::text AS "successorId",
         EXISTS (
           SELECT 1 FROM "task_executions" AS "open_run"
           WHERE "open_run"."taskId" = e."taskId"
             AND "open_run"."id" <> e."id"
             AND "open_run"."status"::text = ANY($2::text[])
         ) AS "taskOccupied"
  FROM "task_executions" AS e
  LEFT JOIN "execution_finalizations" AS f ON f."executionId" = e."id"
  LEFT JOIN LATERAL (
    SELECT n."id" FROM "task_executions" AS n
    WHERE n."taskId" = e."taskId"
      AND n."id" <> e."id"
      AND n."createdAt" >= e."createdAt"
    ORDER BY n."createdAt" ASC, n."id" ASC
    LIMIT 1
  ) AS succ ON TRUE
  WHERE e."id" = ANY($1::uuid[])
`;

/**
 * S3-C5：收尾记录写入（只为**赢得终态写入的行**调用，且与其同一事务）。
 *
 * 两条性质由这条语句保证：
 * ① 「一行一次收尾尝试」= 一次执行一行（`executionId` 主键），`attempt` 与
 *    `recoveryHistory` 在冲突分支里由 DB 自增/追加（`f."attempt" + 1`、
 *    `f."recoveryHistory" || EXCLUDED."recoveryHistory"`）——没有
 *    `findOne → save` 的读改写窗口，也不会整列回写覆盖并发的别的追加。
 * ② 「恰好一条」不靠应用层去重：只有终态门的 winner 会走到这里（同一事务内），
 *    而 winner 对同一「打开态 → 终态」回合只有一个。
 */
const FINALIZATION_RECORD_SQL = `
  INSERT INTO "execution_finalizations" AS f (
    "executionId", "taskId", "attempt", "leaseOwner", "leaseExpiresAt",
    "controllerBootId", "recoveryHistory", "createdAt", "updatedAt"
  )
  SELECT e."id", e."taskId", 1, $2, $3, $4, $5::jsonb, now(), now()
  FROM "task_executions" AS e
  WHERE e."id" = ANY($1::uuid[])
  ON CONFLICT ("executionId") DO UPDATE SET
    "attempt" = f."attempt" + 1,
    "leaseOwner" = EXCLUDED."leaseOwner",
    "leaseExpiresAt" = EXCLUDED."leaseExpiresAt",
    "controllerBootId" = EXCLUDED."controllerBootId",
    "recoveryHistory" = f."recoveryHistory" || EXCLUDED."recoveryHistory",
    "updatedAt" = now()
  RETURNING "executionId"::text AS "executionId"
`;

/**
 * S3-C5：拒绝收尾的证据写入（只写收尾类列，**绝不碰 `status`**）。
 *
 * 谓词都在 SQL 里：① 行仍在打开态（并发回调刚把它终态化 → 0 命中，不会给终态行
 * 盖一条「被拒绝」的假记录）；② 同一（原因 + successor）的 deferral 记录尚不存在
 * （INSERT 分支用 `NOT EXISTS ... @>`、冲突分支用 `DO UPDATE ... WHERE NOT ... @>`）
 * ——防止每个 tick（2 分钟）重复追加把 `recoveryHistory` 灌爆。
 * 刻意**不写租约**（`leaseOwner`/`leaseExpiresAt` 保持 NULL/原值）：deferred 行
 * 永远是「没有收尾正在进行」，不会被误读成一次在途收尾。
 */
const FINALIZATION_DEFERRAL_RECORD_SQL = `
  INSERT INTO "execution_finalizations" AS f (
    "executionId", "taskId", "attempt", "leaseOwner", "leaseExpiresAt",
    "controllerBootId", "recoveryHistory", "createdAt", "updatedAt"
  )
  SELECT e."id", e."taskId", 0, NULL, NULL, $1, $2::jsonb, now(), now()
  FROM "task_executions" AS e
  WHERE e."id" = $3
    AND e."status"::text = ANY($4::text[])
    AND NOT EXISTS (
      SELECT 1 FROM "execution_finalizations" AS "existing"
      WHERE "existing"."executionId" = e."id"
        AND "existing"."recoveryHistory" @> $5::jsonb
    )
  ON CONFLICT ("executionId") DO UPDATE SET
    "controllerBootId" = EXCLUDED."controllerBootId",
    "recoveryHistory" = f."recoveryHistory" || EXCLUDED."recoveryHistory",
    "updatedAt" = now()
  WHERE NOT (f."recoveryHistory" @> $5::jsonb)
  RETURNING "executionId"::text AS "executionId"
`;

/** S3-C5：本 tick 未被置态的候选行（事务外诊断用）。 */
interface FinalizationDeferral {
  id: string;
  taskId: string;
  /** 该行所属的恢复桶：timeout / stale_recovered。 */
  outcome: string;
}

/** S3-C5：诊断查询返回的行（原因判定 + 运维线索）。 */
interface DeferredFinalizationDiagnosis {
  id: string;
  status: string;
  leaseOwner: string | null;
  leaseExpiresAt: Date | null;
  successorId: string | null;
  taskOccupied: boolean;
}

/** E-P1-R1/E-P2-R3: active-task keyset 分页页大小（按 id 升序推进）。 */
export const ACTIVE_TASK_PAGE_SIZE = 1000;

/**
 * C6 调度扫描投影（`docs/archive/audits/2026-12-01-optimization/api-perf.md` C6）。
 *
 * ## 修的是什么
 *
 * 三处周期扫描此前用**无投影**的 `find`/`findBy` 把整行 `Task` 读进内存：
 * misfire 两支（`checkMisfires` 每 5 分钟 + `auditMissedFirePoints` 每 5 分钟，
 * 各扫一遍全部 ACTIVE 任务）、互斥唤醒（每 10 s，扫积压执行涉及的任务行）；
 * 每次 cron/fixed_rate 触发还把同一行读两次。行宽的大头是 `glueSource`
 * （脚本正文 text）、`runbook`（text）与 `params`/`requirements` 等 jsonb，
 * 这些列在**判定链上一次都没被读过**——纯属库→进程搬运 + 实体水合（含 GC）。
 *
 * ## 为什么按「谁读什么」切成多份而不是一份并集
 *
 * 扫描侧与派发侧要的列不是子集关系：扫描**刻意不读** `params`，而派发必须有
 * 它。若用一份并集，扫描循环又要把载荷读回来——C6 想省掉的正是这部分。所以
 * 扫描投影按各自的判定链取最小集，派发载荷在**选中之后**按 id 单行取
 * （`TASK_DISPATCH_SELECT`），定时器回调再把这一行的读取合并成一次
 * （`TASK_FIRE_SELECT`）。
 *
 * ## 危险面（漏列 = 静默改变判定）
 *
 * TypeORM 的 `select` 不参与类型检查（返回类型仍是 `Task`），漏一列不会编译
 * 失败，只会让那一列在内存里是 `undefined`、判定静默走偏。因此每条列都带
 * 「谁在读」注释，且 `scheduler.service.spec.ts` 的 C6 用例把列集**逐列钉死**
 * （改判定链时同步改这里，用例会按住）。
 */

/**
 * `auditMissedFirePointsBody` 的扫描投影（落点存在性对账）。
 *
 * 读点：`lastTriggerTime`（已触发过的落点不算漏）、`cronExpression`+`timezone`
 * （`lastWindowCronFireBefore` 反查落点）、`maintenanceWindows`
 * （`findActiveMaintenanceWindow`：窗口内的落点是被有意抑制的）、`name`
 * （告警文案）、`id`（keyset 游标）。`status`/`triggerType` 也在 `where` 里
 * 用到，一并投影以免 TypeORM 之外的误读。
 */
const TASK_AUDIT_SCAN_SELECT: FindOptionsSelect<Task> = {
  id: true,
  name: true,
  status: true,
  triggerType: true,
  cronExpression: true,
  timezone: true,
  lastTriggerTime: true,
  maintenanceWindows: true,
};

/**
 * `checkMisfiresBody` 的扫描投影（漏跑判定 + FIRE_ONCE 补偿候选收集）。
 *
 * 读点：`lastTriggerTime`/`triggerType`/`cronExpression`/`fixedRate`/`timezone`
 * （`computeMisfireThresholdMs`）、`misfireStrategy`（FIRE_ONCE vs IGNORE）、
 * `consumedFirePointAt`（A6b：被登记消耗的落点不算漏跑）、`maintenanceWindows`
 * （窗口内的落点不补偿）、`dependencies`+`runOnUpstreamFailure`（B-6 依赖闸）、
 * `name`（日志）、`id`（游标 + 补偿候选身份）。
 *
 * **刻意不含 `params`**：补偿派发所需的载荷列在 `enqueue` 里按 id 单行取
 * （`TASK_DISPATCH_SELECT`）——扫描阶段只决定「要不要补偿」。
 */
const TASK_MISFIRE_SCAN_SELECT: FindOptionsSelect<Task> = {
  id: true,
  name: true,
  status: true,
  triggerType: true,
  cronExpression: true,
  fixedRate: true,
  timezone: true,
  lastTriggerTime: true,
  misfireStrategy: true,
  consumedFirePointAt: true,
  maintenanceWindows: true,
  dependencies: true,
  runOnUpstreamFailure: true,
};

/**
 * `wakeMutexQueuedExecutionsBody` 的任务行投影。
 *
 * 读点只有四处：`status`（B-11：非 ACTIVE 任务的 WAITING 行不唤醒）、
 * `maxRetry`（唤醒 job 的 `attempts` 预算）、`priority`（A4 换算后的出队
 * 优先级）、`id`（索引键）。
 */
const TASK_MUTEX_WAKE_SELECT: FindOptionsSelect<Task> = {
  id: true,
  status: true,
  maxRetry: true,
  priority: true,
};

/**
 * 派发载荷投影：`enqueue` 的「触发时重读」（N8）与定时器回调的读取共用。
 *
 * 这些列是 `enqueue` 真正要用的**全部**：`params`（执行行载荷 + blockStrategy
 * 闸门比较维度）、`currentVersion`（执行行版本快照）、`maxRetry`/`retryDelay`
 * （队列重试预算）、`priority`（出队优先级）、`blockStrategy`（N-14 闸门）、
 * `applicationId`（MUTEX-01 互斥组快照）、`maintenanceWindows`+`timezone`
 * （FEAT-06 窗口闸，在读取**之前**就要用，故必须由调用方传入的行携带）、
 * `triggerType`/`cronExpression`/`fixedRate`（去重窗口 TTL）、`name`/`id`
 * （日志与主键）、`status`（N8 的 ACTIVE 复查）、`executorId`/`ownerUserId`
 * （C4-c 的 pinned personal-node owner 闸）。
 *
 * 仍然排除 `glueSource`/`runbook`/`requirements`/`secrets`/`description`：
 * 派发不需要脚本正文（processor 从 DB 按 executionId 重读）。
 */
const TASK_DISPATCH_SELECT: FindOptionsSelect<Task> = {
  id: true,
  name: true,
  status: true,
  triggerType: true,
  cronExpression: true,
  fixedRate: true,
  timezone: true,
  maintenanceWindows: true,
  blockStrategy: true,
  params: true,
  currentVersion: true,
  applicationId: true,
  maxRetry: true,
  retryDelay: true,
  priority: true,
  executorId: true,
  ownerUserId: true,
};

/**
 * 定时器回调（cron / fixed_rate）的**唯一**一次任务行读取投影：派发载荷列
 * 再加 A6b 的落点消耗判定列 `consumedFirePointAt`。
 *
 * 读到的行同时承担两件事——回调自己的「这一拍是否已被人工提前触发消耗」判定，
 * 以及作为 `enqueue` 的第 4 参（`freshTask`）充当 N8 的「触发时重读」。于是
 * 一次触发只查一次库（修前：回调读整行 + enqueue 内再读一次整行 = 2 次）。
 */
const TASK_FIRE_SELECT: FindOptionsSelect<Task> = {
  ...TASK_DISPATCH_SELECT,
  consumedFirePointAt: true,
};

/**
 * F-1（HA 审计）：注册指纹对账周期——reload tick 每 N 轮做一次「DB 触发配置
 * vs 本地注册表」的指纹比对（N 可配 SCHEDULER_RECONCILE_EVERY，默认 5）。
 *
 * 背景：多实例部署下 task.service 的 update/pause/resume/rollback/维护窗口
 * 都是 stop+scheduleOne——LB 把写请求打到 follower 时 follower 只 stop 本地
 * （本就没有注册）且 scheduleOne 对非 Leader 早退，真正注册在 Leader 上的
 * 旧表达式定时器要等任务停用/重启用才能刷新。指纹对账让 Leader 在 N 轮内
 * 自愈：DB 侧表达式/周期/时区已改而本地注册仍是旧值的任务被逐个重排。
 */
export const SCHEDULER_RECONCILE_EVERY = 5;

/**
 * F-1: 任务触发配置的注册指纹（纯函数，便于单测）。
 *
 * 指纹 = `${triggerType}|${cron}|${fixedRate}|${timezone}`，cron/fixedRate
 * 仅在各自的 triggerType 下取值（与 scheduleOne 的注册分支同构——triggerType
 * 改变时指纹必然改变，即使 cron 字段残留旧值）；cron 与 timezone 做 trim
 * 归一（scheduleOne 的注册语义同样容忍首尾空白）。
 */
export function taskTriggerFingerprint(task: {
  triggerType: TaskTriggerType;
  cronExpression?: string | null;
  fixedRate?: number | null;
  timezone?: string | null;
}): string {
  const cron =
    task.triggerType === TaskTriggerType.CRON
      ? (task.cronExpression?.trim() ?? "")
      : "";
  const fixedRate =
    task.triggerType === TaskTriggerType.FIXED_RATE
      ? (task.fixedRate ?? "")
      : "";
  const timezone = task.timezone?.trim() || "";
  return `${task.triggerType}|${cron}|${fixedRate}|${timezone}`;
}

/**
 * B-4: 互斥唤醒 sweep 的分页参数。页大小沿用旧单页 take:200（行为兼容）；
 * 轮数上限是防极端情形死循环的安全阀（每 tick 至多唤醒 200×10 条，上限内
 * 未处理行交由下一 tick——10s 粒度的唤醒保证不变）。
 */
export const MUTEX_WAKE_PAGE_SIZE = 200;
export const MUTEX_WAKE_MAX_ROUNDS = 10;

/**
 * CONSISTENCY-02: 执行器活性探测的绝对兜底参数。当候选 stale 行所属执行器在线
 * 且心跳上报"仍在执行该 executionId"时，本轮跳过误判恢复；但该跳过不是无限的
 * ——一旦 stale 时长超过 max(6 × taskTimeout, ABSOLUTE_FLOOR_MS)，无视上报仍强制
 * 恢复，防止执行器 bug（谎报 running）导致行永久悬挂。timeout=0（无显式超时）
 * 或算得的绝对兜底短于该行 stale 阈值时，回退到 stale 阈值（保持既有回收行为，
 * 不因探测而放宽无限时任务的回收）。
 *
 * O-3（中台↔执行器深度审查）：绝对兜底 30min → 5min。旧值对短超时任务过宽：
 * 10s 超时的任务 6×timeout=60s，但绝对兜底仍压到 30min——一个谎报 running 的
 * 执行器 bug 会让该执行悬挂 30 分钟才被强制恢复。5min 仍远大于正常心跳/回调
 * 节奏（健康任务通常在 timeout 内回调），只收紧"谎报者"的收敛上界，不误伤
 * 真实长时任务（长任务由 6×timeout 主导）。
 */
export const STALE_LIVENESS_ABSOLUTE_FLOOR_MS = 5 * 60 * 1000; // 5 min（O-3）
export const STALE_LIVENESS_ABSOLUTE_TIMEOUT_MULTIPLIER = 6;

/**
 * N6: 计算触发去重锁的 TTL。去重窗口必须由"触发周期"决定而非任务超时：
 * 旧实现 lockTTL=max(taskTimeout, interval) 使短周期任务（如 15s）在默认
 * timeout=300s 下被压制成 300s 才触发一次。现在：
 * - fixed_rate：周期 - 抖动缓冲（TTL 恰等于周期时，tick→acquireLock 的相位
 *   滞后会让下一 tick 落入锁剩余窗口被 NX 拒绝，实测 15s/30s 混合节奏，
 *   见 TRIGGER_DEDUP_JITTER_BUFFER_MS），并不低于 MIN_TTL 下限
 * - cron：**周期 - 抖动缓冲**（R1 阶段 1 · 1-D 改；此前恒取 1s 下限，与真实
 *   周期解耦 ⇒ Leader 切换后两实例定时器相位差 > 1s 时同一 cron 落点会被
 *   **双派**，见下方 cron 分支的完整论证）。周期估算失败（解析失败 / 周期超过
 *   7 天回看窗）时回退 1s 下限（= 旧行为，方向安全）。
 * - 其他（api/manual）：5s 保守窗口
 * 窗口略短于周期不引入重复触发：定时器只在 Leader 上注册（scheduleOne 有
 * isLeader 门），同一任务在一个周期内本就只有 Leader 的一次 tick；Redis 锁
 * 与 claimTaskTrigger 只是 Leader 竞态过渡期（旧 Leader 残余定时器与新
 * Leader 并存）的双保险。claimTaskTrigger 的 lockTtlMs 与本 TTL 在 enqueue
 * 顶部同源计算，Redis 锁窗口与 DB claim 窗口自动保持一致。
 * R126-A1 补充：上面的"双保险"现为**强**关系——DB claim 是每条入队路径的唯一
 * 判决（不依赖 Redis 可用性），本 TTL 只决定"去重窗口多宽"，不再决定"谁说了
 * 算"。因此窗口宽度直接决定「同一落点能否被认领两次」——cron 档的 1s 下限
 * 只挡"同一拍内的重放"，挡不住跨秒的重复源；1-D 把它收敛到「周期 - 缓冲」，
 * 而跨落点的重复源另由 checkMisfiresBody 的补偿前复核 + claimTaskTrigger 的
 * 窗口裁决共同收口。
 * 导出仅供单元测试，视为模块内部函数。
 */
export function computeTriggerDedupTtlMs(task: Task): number {
  if (task.triggerType === TaskTriggerType.FIXED_RATE && task.fixedRate) {
    const periodMs = task.fixedRate * 1000;
    // FIX-2.3: 短周期档（≤1.5s）下「周期 - 抖动缓冲」会被 MIN_TTL=1000ms
    // 抵消，TTL 重新等于周期——tick→acquireLock 的相位滞后 δ>0 时下一 tick
    // 落入锁剩余窗口被 NX 拒绝，正是 N6 要消灭的跳周期（在 1s 档回归）。
    // 短周期档改为按周期比例缩窗：TTL = clamp(period×0.5, 200, 1000)，保证
    // TTL 严格小于周期（1s 档 → 500ms），下一 tick 前锁必已过期。窗口缩短
    // 不引入重复触发：定时器只注册在 Leader 上，同周期内本就只有一次 tick，
    // 去重锁只需覆盖「同一次 tick 的跨实例重放」（亚秒级），500ms 足够。
    if (periodMs <= TRIGGER_DEDUP_SHORT_PERIOD_MAX_MS) {
      // clamp(period×0.5, 200, 1000)：下限 200ms 保证极短周期仍有一个
      // 可用的跨实例去重窗口；上限 = MIN_TTL（1s）。
      return Math.min(
        Math.max(Math.floor(periodMs / 2), 200),
        TRIGGER_DEDUP_MIN_TTL_MS,
      );
    }
    // F-3/F-6 防御性 clamp：对超长 period（DTO @Max(2147483) 封顶前写入的
    // 存量行）返回的 TTL 可能超过 PEXPIRE 的 int4 上限——部分 Redis 客户端
    // 会静默取整/拒绝。DTO 封顶后本分支正常不可达越界值，这里钳到
    // MAX_TIMER_DELAY_MS（2^31-1 ms）兜底其他调用方。
    return Math.min(
      Math.max(
        periodMs - TRIGGER_DEDUP_JITTER_BUFFER_MS,
        TRIGGER_DEDUP_MIN_TTL_MS,
      ),
      MAX_TIMER_DELAY_MS,
    );
  }
  if (task.triggerType === TaskTriggerType.CRON) {
    // R1 阶段 1 · 1-D：cron 去重窗口改为**按真实周期**推导（与 fixed_rate 分支
    // 同构），修 P-10「注册相位差 > 1s ⇒ claim 拦不住 ⇒ 双派」。
    //
    // ## 旧行为为什么是缺陷
    //
    // cron 档此前恒返回 `TRIGGER_DEDUP_MIN_TTL_MS`（1s），**与真实周期解耦**。
    // 而 `claimTaskTrigger` 的条件 UPDATE 判据是
    // `lastTriggerTime < (now - windowStart)` —— 窗口只有 1s 时，**两实例的定时器
    // 只要相位差 > 1s**（Leader 切换后新实例 `reload` 注册的起点与旧实例残余
    // 定时器的起点不同），同一 cron 落点就会**被派发两次**：
    //   ① 实例 A 在 t 派发（lastTriggerTime = t）；
    //   ② 实例 B 在 t+1.5s 派发同一落点 → 窗口(1s)已过 → claim 放行 → **双派**。
    // 分钟级 cron 上「同一分钟内两次 fire」是真实可达的（注册相位差），不是理论。
    //
    // ## 为什么按周期推导是**更安全**的方向（不是新增风险）
    //
    // 窗口变宽 ⇒ 「同一落点被认领多次」更难发生。代价是**窗口必须严格小于周期**，
    // 否则下一 tick 落入锁剩余窗口被 NX 拒绝 ⇒ 该周期被跳过（fixed_rate 分支
    // 踩过的「相位陷阱」，TRIGGER_DEDUP_JITTER_BUFFER_MS 的注释即该事故记录）。
    // 故取 `period - 抖动缓冲`，与 fixed_rate 长周期档逐字同构。
    //
    // ## 周期估算失败时回退保守值
    //
    // `estimateCronPeriodMs` 在解析失败 / 7 天回看内触达不足两次（周期超过 7 天的
    // cron，如月级）时返回 null ⇒ 回退到 **1s 下限**（= 旧行为）。这是**方向安全**
    // 的：月级 cron 一个月才一次，双派代价远小于「窗口算错导致跳过周期」。
    const cronPeriodMs = estimateCronPeriodMs(
      task.cronExpression?.trim() ?? "",
      task.timezone ?? null,
    );
    if (!cronPeriodMs || cronPeriodMs <= 0) {
      return TRIGGER_DEDUP_MIN_TTL_MS;
    }
    return Math.min(
      Math.max(
        cronPeriodMs - TRIGGER_DEDUP_JITTER_BUFFER_MS,
        TRIGGER_DEDUP_MIN_TTL_MS,
      ),
      MAX_TIMER_DELAY_MS,
    );
  }
  return 5_000;
}

/**
 * B-1: cron 周期估算（毫秒）——**回看窗口内相邻落点间隔的最小值**。
 *
 * 复用 maintenance-window.util 的 lastWindowCronFireBefore（同一套
 * node-cron.validate 口径的解析器，时区语义与调度注册一致）枚举落点。
 *
 * ## 为什么必须取「最小间隔」（INCIDENT-2026-11-10，漏单事故）
 *
 * 旧实现取的是「now 的最近一次触达」与「它的上一次触达」的间隔，并把它当作
 * 触发周期。对**多点、且跨夜落点稀疏**的 cron 这是错的：
 *
 *   `0 10,12,14,16,18 * * *` 在 10:00 触发时，最近触达 = 今天 10:00，上一次
 *   = **昨天 18:00** ⇒ 估出 16h，而真实白天周期是 2h。这个被放大的「周期」
 *   直接喂给 `computeTriggerDedupTtlMs` 当作 Redis 去重锁 TTL：
 *   锁从 10:00 一直持有到次日 02:00，期间 12/14/16/18 四个落点全部被
 *   `SET NX` 拒绝 ⇒ `enqueue` 在 debug 级 early-return（生产 LOG_LEVEL=info
 *   完全不可见）⇒ **不建 execution 行、不推进 lastTriggerTime**，且 DB
 *   claim 的窗口同源（`lastTriggerTime < now - lockTTL`）**二次**挡掉，
 *   连 misfire 补偿都因 lastTriggerTime 停滞而看不出来。
 *
 *   生产实测（2026-11-10，Redis `PTTL lock:task:trigger:<id>` 反解）：
 *   `0 10,12,14,16,18` → 15.9999h、`0 9,18` → 14.9999h、
 *   `0 10,18` → 15.9999h、`0 15,17,19,21` → 17.9999h、`0 10,16` → 5.9999h
 *   —— 每个值都精确等于「该拍的上一次触达（昨日末拍/今日前一拍）→ 该拍」
 *   的间隔减去 500ms 抖动缓冲，锁确由那次成功 enqueue 自建。
 *
 * 取最小间隔而非最近间隔，是因为**「周期」的语义是「最小重复单元」**：
 * 一小时内每 2h 一拍的任务，其重复单元就是 2h，跨夜空档只是「当天最后一拍
 * 到次日第一拍」的休止，不改变重复单元。用最小间隔后：
 *   · 均匀 cron（每 N 分钟、每小时、单点每日）结果与旧实现**逐字相同**；
 *   · 多点密集 cron（`0 10,12,14,16,18`）从 15.9999h 回到真实的 2h ⇒ 锁不再吞点；
 *   · 多点稀疏 cron（`0 9,18`）从 14.9999h 回到真实的 9h。
 *
 * ## 边界
 * - 解析失败 / 回看窗口内触达不足两次（周期超过窗口的 cron）返回 null
 *   → 调用方回退保守阈值（方向安全）。
 * - 枚举跨度上限见 `CRON_PERIOD_SCAN_SPAN_MS`（2 个自然日）：已足以覆盖任何
 *   5 段 cron 的「最小重复单元」，同时把最坏计算量钳在亚毫秒级。
 * - 最小值下限 1 分钟（cron 的物理粒度），避免空档边界算出 0 或负值。
 *
 * 结果按 (表达式|时区) 缓存并带 TTL：周期估算服务于 misfire 阈值 / 去重锁
 * TTL / 漏跑容错窗口三处启发式，10 分钟的陈旧窗口（跨 DST 时刻周期漂移
 * 一档）对这些用途无正确性影响；无 TTL 的话进程生命周期内一次性缓存会让
 * DST 前后的估算永久偏离。
 */
const CRON_PERIOD_ESTIMATE_TTL_MS = 10 * 60 * 1000;
const CRON_PERIOD_ESTIMATE_CACHE = new Map<
  string,
  { value: number | null; at: number }
>();
const CRON_PERIOD_ESTIMATE_CACHE_MAX = 512;
/**
 * 周期枚举的**时间跨度上限**（毫秒）——性能闸门，不是回看窗口。
 *
 * 由近及远枚举落点时，单次 `lastWindowCronFireBefore` 的代价就是「距上一落点
 * 的分钟数」，因此枚举总代价 = Σ相邻间隔 ≈ **枚举跨度**（而非「落点数 ×
 * 回看窗口」，后者是朴素实现的陷阱：每分钟触发的 cron 会退化成上亿步）。
 *
 * ## 为什么 2 个自然日足够
 *
 * 「周期」= 最小重复单元，它必然出现在落点序列的本地相邻对中。任何 5 段 cron
 * 的匹配只依赖「分/时/日/月/周」字段，其最小重复结构在一个**星期**内必然完整
 * 出现一次。取 2 天作为跨度上限，是因为：
 *   · 日级/周级 cron：最少 2 个落点就得出结论（24h/7d），远不会触到上限；
 *   · 一天内多点（`0 10,12,14,16,18`）：2 天 = 10 个落点，完整覆盖「日内
 *     相邻间隔」与「跨夜空档」两类间隔 ⇒ 最小值必为日内 2h；
 *   · 极稀疏（月级）：7 天回看内不足两点 ⇒ 返回 null（调用方回退保守值，
 *     与旧实现的边界语义一致）。
 * 2 天上的最坏代价 ≈ 2880 次分钟匹配，合计亚毫秒级；且结果按 (表达式|时区)
 * 缓存 10 分钟 ⇒ 每个表达式最多每 10 分钟付一次。
 */
const CRON_PERIOD_SCAN_SPAN_MS = 2 * 24 * 60 * 60 * 1000;
/** cron 的物理最小粒度（分钟）——最小间隔的下限，避免空档边界算出 0。 */
const CRON_MIN_PERIOD_MS = 60_000;

export function estimateCronPeriodMs(
  expr: string,
  timeZone?: string | null,
  now: Date = new Date(),
): number | null {
  const key = `${expr}|${timeZone ?? ""}`;
  const cached = CRON_PERIOD_ESTIMATE_CACHE.get(key);
  if (cached && Date.now() - cached.at < CRON_PERIOD_ESTIMATE_TTL_MS) {
    return cached.value;
  }
  // 逐落点回扫并记录**相邻间隔的最小值**（不是「最近一次的间隔」）。
  // lastWindowCronFireBefore 每次返回「严格早于 before」的最近落点，所以
  // 从 now 开始反复以 older-1ms 为新的上界，即可由近及远枚举落点。
  let value: number | null = null;
  const spanFloor = now.getTime() - CRON_PERIOD_SCAN_SPAN_MS;
  let prev: Date | null = lastWindowCronFireBefore(
    expr,
    now,
    MAINTENANCE_WINDOW_LOOKBACK_MINUTES,
    timeZone,
  );
  while (prev && prev.getTime() > spanFloor) {
    const older = lastWindowCronFireBefore(
      expr,
      new Date(prev.getTime() - 1),
      MAINTENANCE_WINDOW_LOOKBACK_MINUTES,
      timeZone,
    );
    if (!older) break;
    const gap = prev.getTime() - older.getTime();
    // gap 恒为正（older 严格早于 prev）；取最小值即为重复单元。
    if (gap >= CRON_MIN_PERIOD_MS && (value === null || gap < value)) {
      value = gap;
      // 已经到 cron 物理粒度（每分钟）⇒ 不可能有更小的重复单元，提前收敛。
      if (value === CRON_MIN_PERIOD_MS) break;
    }
    prev = older;
  }
  if (CRON_PERIOD_ESTIMATE_CACHE.size >= CRON_PERIOD_ESTIMATE_CACHE_MAX) {
    CRON_PERIOD_ESTIMATE_CACHE.clear();
  }
  CRON_PERIOD_ESTIMATE_CACHE.set(key, { value, at: Date.now() });
  return value;
}

/**
 * B-1: misfire 判定阈值 = 2 × 任务的真实触发周期。
 *
 * 旧实现对 cron 任务恒用 2min（只有 fixed_rate 用 2×fixedRate）——周期
 * 大于 7min 的 cron（小时/日级）在健康状态下 gap 几乎恒超 2min，每轮
 * 5 分钟级 checkMisfires 都误判 misfire：FIRE_ONCE 任务被 enqueue(task,
 * "misfire") 在计划时刻外补偿入队（cron 去重锁 TTL 仅 1s 挡不住），任务
 * 退化为高频触发；IGNORE 任务则每轮刷 warn。现在 cron 任务按其表达式的
 * 真实周期推导阈值（周期估算见 estimateCronPeriodMs；解析失败回退旧的
 * 2min 保守值）；fixed_rate 维持 2×fixedRate 既有语义。
 * 导出仅供单元测试，视为模块内部函数。
 */
export function computeMisfireThresholdMs(task: Task): number {
  if (task.triggerType === TaskTriggerType.FIXED_RATE) {
    return (task.fixedRate || 60) * 2000;
  }
  if (
    task.triggerType === TaskTriggerType.CRON &&
    task.cronExpression?.trim()
  ) {
    const periodMs = estimateCronPeriodMs(
      task.cronExpression.trim(),
      task.timezone?.trim() || undefined,
    );
    if (periodMs != null && Number.isFinite(periodMs) && periodMs > 0) {
      return 2 * periodMs;
    }
  }
  return 2 * 60 * 1000;
}

/**
 * A6（调度补偿的过度抑制）：闸 3「窗口内已有执行 ⇒ 不补偿」的**告警节流**。
 *
 * 闸 3 命中 = 一个计划落点被**静默吞掉**（改前只有 debug，生产不可见）。
 * 升为 warn 后必须限流，否则重演 INCIDENT-2026-10-28（2.4 天 12,342 条告警，
 * 真丢点被淹没）：停机恢复后整批 FIRE_ONCE 任务会在同一轮 tick 里一起命中
 * 闸 3，且同一任务在随后每 5 分钟 tick 里继续命中（直到有执行把窗口推后）。
 *
 * 策略 = **按 task 维度去重**（与 `common/middleware/ip-ceiling` 同一套
 * 「Map<key, 上次告警时刻> + 间隔 + size 上限」写法）：同一任务 30 分钟至多
 * 一条 warn；被节流掉的重复命中退回 debug（保留可追溯性，不污染值班视角）。
 * 告警量上界 ≈ 命中任务数 × 2 条/小时，与 tick 频率、停机时长都解耦。
 *
 * 为什么不是「全局每分钟 N 条」：全局桶在「万级 active 任务 + 大面积停机」
 * 时会把同一任务的两条压成一条、又把不同任务混在一起，反而看不清到底是
 * 哪个任务的落点被吞——按 task 去重既不放大也不串味。
 * 导出仅供单元测试，视为模块内部常量。
 */
export const MISFIRE_SUPPRESS_WARN_DEDUP_MS = 30 * 60 * 1000;
/** 节流表条目上限（超出直接清空：最坏只是提前再告警一次，不会无界增长）。 */
const MISFIRE_SUPPRESS_WARN_TRACK_MAX = 1000;

/**
 * INCIDENT-2026-10-28（P0-3）：node-cron 的漏跑容错窗口。
 *
 * 引擎默认 1000ms：定时器迟醒 ≤1s 仍执行该落点，超出记 missed。生产上事件
 * 循环被钉住 28~40s，1s 窗口形同虚设——落点被静默丢弃，且引擎的 warn 走的是
 * node-cron 内部 logger，不进我们的结构化日志。
 *
 * 取值 min(30s, period/2)：
 *  - 上限 30s：覆盖本次实测的 28s 冻结，并与 event-loop lag 告警阈值对齐
 *    （>1s 即告警，>30s 即确认丢拍）。再长会让"确实该丢的落点"被延迟执行，
 *    与下一次落点挤在一起。
 *  - 下限 period/2 是**保守选择，不是引擎的硬性要求**：planBeat 的判定是
 *    `lateBy <= toleranceMs && lateBy < gap`，其中 `lateBy < gap`（gap = 到
 *    下一落点的间隔）已经保证了容错窗口不会越过后一个落点。取 period/2 的
 *    理由是语义上的克制：容错窗口不应超过半个周期。
 *  - 最小 1s：与引擎默认值对齐，避免把容错关掉。
 *
 * 导出仅供单元测试，视为模块内部函数。
 */
export function computeMissedToleranceMs(task: Task): number {
  const periodMs =
    task.triggerType === TaskTriggerType.CRON && task.cronExpression?.trim()
      ? estimateCronPeriodMs(
          task.cronExpression.trim(),
          task.timezone?.trim() || undefined,
        )
      : task.triggerType === TaskTriggerType.FIXED_RATE
        ? (task.fixedRate || 60) * 1000
        : null;
  const cap =
    periodMs != null && Number.isFinite(periodMs) && periodMs > 0
      ? Math.min(30_000, Math.floor(periodMs / 2))
      : 30_000;
  return Math.max(1_000, cap);
}

/**
 * 终态保护门（TASK-004 / R4-P1）：所有把执行推进到终态的写路径都只允许命中
 * 仍处于打开状态（pending/running）的行——并发回调已写入的终态绝不被覆盖。
 *
 * A1: 常量已收口到 `../task/execution-terminal` 的 `OPEN_EXECUTION_STATUSES`
 * （此前 task.service 两处各写一份字面量，加状态必漏改）。如需在本文件内引用，
 * 请从那里 import，勿在此重复定义。
 */

/**
 * correctness #4：超时桶（task 级超时判定）在 stale sweep 里的**动作决策**。
 *
 * 形状刻意不用 `timeout-policy.util.ts` 的 `normalizeTimeoutAction`：那个函数把
 * 「未知值」折成 `kill`，正是本缺陷的一半（未知策略被静默当成缺省 kill，还
 * 顺带重排一次）。sweep 侧必须**区分**「显式 kill」与「未知/缺失」，才能对后者
 * 走保守方向（kill 但不重排 + warn），因此这里保留原始形态再自行判定。
 *
 * 决策表与理由见 `recoverStaleExecutionsBody` 里的 1c 注释（语义唯一权威处）。
 */
interface TimeoutBucketActionDecision {
  /**
   * 观测标签（= `RUNTIME_COUNTERS.autoflow_sweep_timeout_action_total` 的
   * `action` 维度闭集）：`notify_only` / `kill` / `kill_retry` / `default` / `unknown`。
   */
  label: SweepTimeoutActionLabel;
  /** 是否向执行器下发终止指令（best-effort kill） */
  kill: boolean;
  /** kill 之后是否允许 re-enqueue 一次新执行 */
  retry: boolean;
  /** 是否需要 warn 一次（每任务一档）——缺省/未知/notify_only 需要，显式策略不需要 */
  warn: boolean;
  /** warn 文案（说明该档为什么这样判） */
  reason: string;
}

/** 把原始 timeoutAction 渲染成日志可读形态（null/undefined/空串/类型错都能区分）。 */
function describeRawTimeoutAction(raw: unknown): string {
  if (raw === undefined) return "<undefined>";
  if (raw === null) return "<null>";
  if (typeof raw === "string")
    return raw === "" ? "<empty>" : JSON.stringify(raw);
  return `<${{}.toString.call(raw)}:${String(raw)}>`;
}

@Injectable()
export class SchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SchedulerService.name);
  // fixed_rate timers
  private timers = new Map<string, NodeJS.Timeout>();
  // cron tasks
  private cronTasks = new Map<string, nodeCron.ScheduledTask>();
  // B-04: Track whether a fixed_rate task is currently executing to prevent re-entry
  private runningTasks = new Map<string, boolean>();
  // Prevent reload() and scheduleOne() from registering the same task concurrently.
  private schedulingTasks = new Set<string>();

  /**
   * R126-A1: 扫描型 tick 的在飞登记表（重入闸）。@nestjs/schedule 的 cron 回调
   * 不 await 返回值，扫描体超周期时下一拍会并发进入——见 guardTick。
   */
  private readonly inFlightTicks = new Set<string>();
  // F-1: 本地注册指纹表——scheduleOne 注册时记录该次注册所依据的触发配置
  // 指纹，reload 的对账轮把它与 DB 侧指纹比对，漂移者重排。stop 时同步删除
  // （与 timers/cronTasks 的清理语义一致，防 inactive 任务残留泄漏）。
  private registeredFingerprints = new Map<string, string>();
  // F-1: reload tick 计数（仅 Leader 走到 reloadActiveTasks，故只在 Leader 侧推进）
  private reloadTickCount = 0;

  /**
   * A6：闸 3 抑制补偿告警的节流表（taskId → 上次 warn 的毫秒时刻）。
   * 见 `MISFIRE_SUPPRESS_WARN_DEDUP_MS` 的策略论证。
   */
  private readonly misfireSuppressWarnAt = new Map<string, number>();

  // TASK-006: Leader Election 状态
  private leaderLock: Lock | null = null;
  private isLeader = false;
  private leaderRetryTimer: NodeJS.Timeout | null = null;
  private leaderVerifyTimer: NodeJS.Timeout | null = null;
  /**
   * INCIDENT-2026-10-28（P1-3）：连续归属校验失败计数。
   * 成功即清零；达 `SCHEDULER_LEADER_VERIFY_MAX_FAILURES` 才 demote。
   */
  private leaderVerifyFailures = 0;

  /**
   * INCIDENT-2026-10-28 §2.5：调度代际号，每次 demote 递增。
   *
   * 用途：让"卡在旧回调里、demote 之后才恢复"的触发识别出自己属于上一代，
   * 从而放弃入队——否则 demote 里 runningTasks.clear() 会让它在恢复后补一次
   * enqueue，与 demote 后的新落点叠加成重复执行（且那一行可能已被 stale
   * sweep 判为 NEVER_DISPATCHED，因为 worker 的 claimable 含 FAILED）。
   *
   * 为什么用代际号而不是"检查 isLeader"：isLeader 在 demote 后可能因重新
   * 竞选而变回 true，届时旧回调会误判为"我是现任"；代际号单调递增则不会。
   *
   * 已知覆盖边界：本检查点在 enqueue() **之前**，因此挡不住"已进入 enqueue、
   * 卡在 queue.add() 内部"的情形（见 §2.5.5 残余风险与 §11.3 的收敛方案）。
   */
  private runGeneration = 0;

  /**
   * S3-C5：本进程的控制面启动标识（每次 boot 一个随机值）。
   *
   * 与 `SCHEDULER_LEADER_LOCK_KEY` 那套「谁是 Leader」无关：leader 锁回答的是
   * 「谁在调度」，本标识回答的是「这次收尾是**哪一次进程启动**做的」——同机同
   * pid 重启后会得到一个全新值，因此陈旧租约/陈旧收尾记录可以追溯到具体那次
   * boot（对齐 paperclip native_run_finalizations 的 controllerBootId）。
   * 先例：execution-events-relay 的实例随机 id。
   */
  private readonly controllerBootId = randomBytes(12).toString("hex");

  /**
   * S3-C5：收尾租约持有者（`<hostname>:<pid>`）。写进 `task_executions.leaseOwner`，
   * 供多副本下判定「这行是不是别人正在收尾」（先例：app-deployment 的
   * ROLLOUT_INSTANCE_ID）。
   */
  private readonly finalizationLeaseOwner = `${hostname()}:${process.pid}`;

  constructor(
    @InjectRepository(Task) private taskRepo: Repository<Task>,
    @InjectRepository(TaskExecution)
    private execRepo: Repository<TaskExecution>,
    @InjectQueue("task-queue") private queue: Queue,
    private redisLockService: RedisLockService,
    private dataSource: DataSource,
    private schedulerMetrics: SchedulerMetricsService,
    // P2: stale sweep 的重试兑现（scheduleRetryAfterRecovery/hasRetryBudget）
    // 与 re-enqueue 前的 best-effort kill 通知（notifyExecutorKill）。
    private executorService: ExecutorService,
    private configService: ConfigService,
    // OBS-01: 调度入队 span（@Global 恒提供；disabled 时全短路）。
    // @Optional 仅为既有单测装配兼容（provider 缺失 → null → no-op）。
    @Optional()
    private tracing: TracingService | null,
    // C4-c：D-11 派发闸的审计旁路。@Optional 保持既有单测装配兼容；
    // 生产由 @Global AuditModule 注入。
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  // ---------------------------------------------------------------------------
  // TASK-006: Leader Election
  //
  // 多实例部署时，扫描型 tick（reload / checkMisfires / recoverStaleExecutions）
  // 只允许 Leader 执行，避免每个实例都注册一遍定时器并重复触发任务。
  //
  // - 锁 key: "scheduler:leader"（实际 Redis key 为 lock:scheduler:leader）
  // - TTL: 30s；RedisLockService.acquireLock 内置 watchdog 以 TTL/3（10s）续期，
  //   本服务另设 TTL/2（15s）的校验定时器，用 extendLock 探测锁是否仍归本实例，
  //   失败即 demote 并清空本地调度，由其他实例在重试周期内接管。
  // - 降级：Redis 完全不可用（acquireLock 抛错）时按 Leader 运行（fail-open），
  //   保持与单实例部署一致的行为——调度不会因 Redis 故障而整体停摆；
  //   跨实例去重退化为 enqueue() 内的 DB 条件 UPDATE claim 兜底。
  // - BullMQ worker（TaskProcessor）消费路径与 Leader 无关，不受影响。
  // ---------------------------------------------------------------------------

  async onModuleInit() {
    // boot 容错（第四轮 CI 教训）：api-types-drift 等「空库起 AppModule」的
    // 场景（无迁移、无表）里，这三个启动步骤都会因表不存在而抛错并炸掉整个
    // boot；生产里 DB/Redis 瞬时抖动同理。调度器的契约是「不因依赖故障而
    // 整体停摆」（见上方注释）——启动步骤失败只 warn，等 cron tick 下一轮
    // reload/补偿自然收敛。DB 正常时行为完全不变。
    await this.initLeaderElection();
    const bootSteps: Array<[string, () => Promise<void>]> = [
      ["reload", () => this.reload()],
      ["checkMisfires", () => this.checkMisfires()],
      ["recoverStaleExecutions", () => this.recoverStaleExecutions()],
    ];
    for (const [name, run] of bootSteps) {
      try {
        await run();
      } catch (err: unknown) {
        this.logger.warn(
          `scheduler boot step "${name}" failed (will retry on next tick): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  }

  /** TASK-006: 启动 Leader 竞选；结果落在 isLeader 上，供扫描型 tick 判断 */
  async initLeaderElection(): Promise<void> {
    await this.tryAcquireLeadership();
  }

  private async tryAcquireLeadership(): Promise<void> {
    try {
      const lock = await this.redisLockService.acquireLock(
        SCHEDULER_LEADER_LOCK_KEY,
        SCHEDULER_LEADER_TTL_MS,
      );
      if (lock) {
        const wasLeader = this.isLeader;
        this.leaderLock = lock;
        this.isLeader = true;
        this.startLeaderVerification();
        if (!wasLeader) {
          this.logger.log(
            "Scheduler leadership acquired — this node is now the leader",
          );
          // NETOPT-3③: checkMisfires 此前只在 onModuleInit 跑一次——多实例
          // 部署下 Leader failover 后，新 Leader 永远不会再做 misfire 补偿，
          // FIRE_ONCE 策略的错失触发就此静默丢失。晋升瞬间补跑一轮（此时
          // isLeader 已置位，门禁通过）；fire-and-forget，不阻塞竞选路径，
          // 失败仅记日志——FIX-2.2 起本方法挂了 5 分钟级 @Cron，本轮失败由
          // 下一轮周期 tick 覆盖，不再是「仅此一次」的孤注。
          void this.checkMisfires().catch((err: unknown) => {
            this.logger.warn(
              `Post-promotion misfire check failed: ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
          });
        }
        return;
      }
      // 锁被其他实例持有
      if (this.isLeader && !this.leaderLock) {
        // 降级（fail-open）期间其他实例已真正拿到锁——让位，避免双 Leader
        this.demote("another instance acquired the leader lock");
      } else if (!this.isLeader) {
        this.logger.debug(
          "Scheduler leader lock held by another instance; staying follower",
        );
      }
    } catch (err: unknown) {
      // 降级（fail-open）：Redis 不可用时按 Leader 运行，避免调度整体停摆；
      // 重复触发风险由 enqueue() 的 DB 条件 claim 兜底（见 claimTaskTrigger）。
      const message = err instanceof Error ? err.message : String(err);
      if (!this.isLeader) {
        this.isLeader = true;
        this.leaderLock = null;
        this.logger.warn(
          `Leader election unavailable (${message}); degrading to leader so scheduling is not stopped`,
        );
      }
    }
    this.scheduleLeaderRetry();
  }

  /** Leader 周期性校验租约：锁已易主/丢失则 demote，本地调度交由新 Leader 重建 */
  private startLeaderVerification(): void {
    this.stopLeaderVerification();
    if (!this.leaderLock) return;
    this.leaderVerifyFailures = 0;
    this.leaderVerifyTimer = setInterval(() => {
      void this.verifyLeadership();
    }, SCHEDULER_LEADER_VERIFY_MS);
    this.leaderVerifyTimer.unref();
  }

  /**
   * 用 extendLock 探测 Leader 租约是否仍归本实例（同一 lockId 才会续期成功）。
   *
   * Redis 抖动时保留租约（RedisLockService 内部 watchdog 会继续续期），下一个
   * 校验周期再判定，避免单次网络抖动造成无谓的 Leader 切换。
   *
   * INCIDENT-2026-10-28（P1-3）：连续 `SCHEDULER_LEADER_VERIFY_MAX_FAILURES`
   * 次归属校验失败才 demote。此前一次 `false` 即 demote——而 extendLock 返回
   * false 只说明"此刻锁不归我"，可能是一次命令超时后被误判，也可能是锁刚
   * 被 watchdog 续上。多观察一拍能挡掉绝大多数毛刺。
   */
  private async verifyLeadership(): Promise<void> {
    const lock = this.leaderLock;
    if (!lock || lock.released) return;
    try {
      const ok = await this.redisLockService.extendLock(
        SCHEDULER_LEADER_LOCK_KEY,
        lock.lockId,
        SCHEDULER_LEADER_TTL_MS,
      );
      if (ok) {
        this.leaderVerifyFailures = 0;
        return;
      }
      this.leaderVerifyFailures += 1;
      if (this.leaderVerifyFailures >= SCHEDULER_LEADER_VERIFY_MAX_FAILURES) {
        this.logger.warn(
          `Leader lease check failed ${this.leaderVerifyFailures} consecutive ` +
            `time(s) — demoting`,
        );
        this.demote("leader lease expired");
      } else {
        this.logger.warn(
          `Leader lease check failed once (${this.leaderVerifyFailures}/` +
            `${SCHEDULER_LEADER_VERIFY_MAX_FAILURES}) — keeping leadership, ` +
            `will re-check in ${SCHEDULER_LEADER_VERIFY_MS}ms`,
        );
      }
    } catch (err: unknown) {
      // 异常路径沿用既有语义：不据此 demote（RedisLockService 的 watchdog
      // 仍在续期），仅记 debug——连不上时没有可靠信息可判断归属。
      this.logger.debug(
        `Leader lease check failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private stopLeaderVerification(): void {
    if (this.leaderVerifyTimer) {
      clearInterval(this.leaderVerifyTimer);
      this.leaderVerifyTimer = null;
    }
  }

  private scheduleLeaderRetry(): void {
    if (this.leaderRetryTimer) return;
    // fail-open 降级期间（isLeader 但无真实锁）用短间隔快速重试竞选：Redis
    // 恢复后尽快收敛为单 Leader，缩短多实例同时降级运行的窗口（正确性由
    // DB 条件 claim 兜底，此项只压缩重复扫描开销的持续时长）。
    const delayMs =
      this.isLeader && !this.leaderLock
        ? SCHEDULER_LEADER_FAILOPEN_RETRY_MS
        : SCHEDULER_LEADER_RETRY_MS;
    this.leaderRetryTimer = setTimeout(() => {
      this.leaderRetryTimer = null;
      // 降级 Leader 也周期性重试：Redis 恢复后补拿真实锁，或让位于新 Leader
      void this.tryAcquireLeadership();
    }, delayMs);
    this.leaderRetryTimer.unref();
  }

  /** 交出 Leader 身份：停本地全部调度，非 Leader 只保留竞选重试 */
  private demote(reason: string): void {
    this.isLeader = false;
    this.stopLeaderVerification();
    const lock = this.leaderLock;
    this.leaderLock = null;
    if (lock) {
      lock.release().catch((): undefined => undefined);
    }
    // INCIDENT-2026-10-28（P0-1）：**不再清空定时器**。
    //
    // 旧实现无条件 stop() 掉全部 timers/cronTasks，代价是丢失整个调度落点：
    // 10-28 11:59 进程冻结 28s 打穿 30s 租约 → demote 清掉 56 个 cron 定时器
    // → 12:00:00.000 那拍 reload 因 isLeader=false 早退 → 12:01 才重建，而
    // node-cron 从"注册时刻"起算 getNextMatch → 12:00 永久跳过。
    //
    // 现在保留定时器：存活期间照常 fire，跨实例/跨 Leader 的重复派发由
    // enqueue() → claimTaskTrigger() 的 DB 条件 UPDATE 判决（ADR-002：DB claim
    // 是判决，Redis 锁只是快筛）。这正是 fail-open 路径早已采用的语义。
    //
    // ⚠️ 不要在 fire 回调里加 `isLeader` 门禁：事故中 isLeader 到 12:00:00.91
    // 才恢复，加门禁等于复现事故。
    //
    // ⚠️ 必须同步清 runningTasks：旧实现靠 stop() 顺带清它（stop 内部有
    // runningTasks.delete），不再调 stop() 后这个 Map 失去唯一的整表清理点。
    // 而 cron 回调的重入闸是 `if (runningTasks.get(id)) return`——一旦某任务在
    // demote 瞬间卡在 set(true) 与 delete 之间，会被**永久**判为"仍在运行"，
    // 此后每次落点都静默跳过。
    //
    // 为什么是 clear() 而不是逐个 delete：demote 语义是"本节点放弃 Leader
    // 身份"，此刻**所有**在飞标记都不再可信（既无法确认对应回调还在跑，也无法
    // 确认它何时结束）；逐个删需要知道哪些是"真在跑"，而我们恰恰不知道。
    // 代价是可能放过一次并发，由 DB claim 兜底，与 P0-1 整体取舍一致。
    //
    // runGeneration 递增：让"卡在旧回调里、demote 之后才恢复"的触发识别出
    // 自己属于上一代并放弃入队（见 scheduleOne 的 cron/fixed_rate 回调）。
    this.runGeneration += 1;
    this.runningTasks.clear();
    this.logger.warn(
      `Scheduler leadership lost (${reason}) — local schedules KEPT (dedup falls ` +
        `back to the DB claim), will re-contend later`,
    );
    this.scheduleLeaderRetry();
  }

  private getCronOptions(task: Task): { timezone: string } | undefined {
    const timezone = task.timezone?.trim();
    if (!timezone) return undefined;

    try {
      new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(
        new Date(),
      );
      return { timezone };
    } catch {
      this.logger.warn(
        `Invalid timezone for task "${task.name}": ${timezone}; scheduling with server default timezone`,
      );
      return undefined;
    }
  }

  async onModuleDestroy() {
    this.timers.forEach((t) => clearInterval(t));
    this.cronTasks.forEach((t) => t.stop());
    // TASK-006: 停止竞选/续期定时器并主动释放 Leader 锁，加快 failover
    if (this.leaderRetryTimer) {
      clearTimeout(this.leaderRetryTimer);
      this.leaderRetryTimer = null;
    }
    this.stopLeaderVerification();
    const lock = this.leaderLock;
    this.leaderLock = null;
    this.isLeader = false;
    if (lock) {
      lock.release().catch((): undefined => undefined);
    }
  }

  /**
   * B-1（双保险第二道）：cron 任务错失的调度点是否确实落在
   * (lastTriggerTime, now] 内 —— 命中则返回**那个落点本身**。
   *
   * 背景：misfire 补偿此前只看 gap 超阈——lastTriggerTime 可能被依赖扇出
   * claim（TaskService.claimDependencyTrigger 复用同列）等**计划外**触发
   * 推进，补偿入队发生在任意时刻而非 cron 的计划触达点。现在补偿前用
   * lastWindowCronFireBefore 反查「now 之前最近一次计划触达」：该触达晚于
   * lastTriggerTime 才是真错失（lastTriggerTime 未跟上计划进度）；反查
   * 不到（表达式非法 / 触达超出 7 天回看）按「无法确认错失」处理——宁可
   * 少补一次（下轮 tick 自然重查），不在计划外入队。扫描本身被 B-1 阈值
   * 推导前置过滤（gap ≤ 2×周期不会走到这里），且回扫在最近触达处即停
   * （分钟级 cron ≤ 几十步），开销可忽略。
   *
   * A6：返回值从 boolean 放宽成 `Date | null`——闸 2 只需要「有没有」，
   * 闸 3 需要「是哪一刻」（窗口起点），两者共用同一次反查结果，见
   * `cronHasMissedFirePoint`（boolean 包装，语义逐字不变）。
   */
  private lastMissedCronFirePoint(
    task: Task,
    lastTriggerTime: Date,
    now: Date,
  ): Date | null {
    const expr = task.cronExpression?.trim();
    if (!expr) return null; // 无法判定 → 不补偿（scheduleOne 对缺表达式任务本就拒绝注册）
    const lastFire = lastWindowCronFireBefore(
      expr,
      now,
      MAINTENANCE_WINDOW_LOOKBACK_MINUTES,
      task.timezone?.trim() || undefined,
    );
    return lastFire != null && lastFire.getTime() > lastTriggerTime.getTime()
      ? lastFire
      : null;
  }

  /** B-1：落点存在性判据（闸 2）。语义与 A6 前逐字一致。 */
  private cronHasMissedFirePoint(
    task: Task,
    lastTriggerTime: Date,
    now: Date,
  ): boolean {
    return this.lastMissedCronFirePoint(task, lastTriggerTime, now) != null;
  }

  /**
   * A6：闸 3 的窗口起点 = **最近一个被错失的计划落点**。
   *
   * ## 为什么要收紧（缺陷）
   *
   * 改前闸 3 的窗口是 `(anchor, now]`，`anchor = lastTriggerTime`；而进入
   * 补偿的前提就是 `now - lastTriggerTime > threshold（= 2×周期）`。两个
   * 条件一乘，窗口天然可长达**数天**（停机 2 天 = 48h 窗口）⇒ 「过去 N 天
   * 内这任务跑过**任意一次**（哪怕运维手工跑在某个无关时刻）」就被判成
   * 「已覆盖」，把真正漏掉的**计划落点**静默吞掉（改前只有 debug 日志）。
   * 设计意图是「**这个**计划落点已被执行」，不是「窗口内任意执行」。
   *
   * ## 收紧后的口径
   *
   * - cron：窗口起点 = 闸 2 反查到的**最近一个错失落点**（同一份反查结果
   *   复用，不额外查询）。语义变成：「该落点之后已有执行 ⇒ 该落点确实被
   *   认领过」。落点之前的任何执行（含停机期间的手工跑）都不再算覆盖。
   * - fixed_rate：没有可枚举的落点表（定时器是 setInterval，网格锚在
   *   `lastTriggerTime` 上），退回**按网格推算的最近一个落点**：周期
   *   `= threshold/2`（computeMisfireThresholdMs 对 fixed_rate 恒返回
   *   2×周期），落点 `= anchor + k×周期`（k = floor((now-anchor)/周期)，
   *   若恰等于 now 则回退一格，保证窗口非空 ⇒ 该落点的执行仍能被看见）。
   *   窗口宽度因此**至多一个真实周期**，而不是原实现的「数天」。
   *
   * ## 代价
   *
   * 查询次数不变：仍是一次 `hasExecutionInWindow`（内部 2 次 count），只是
   * `anchor` 换值；cron 路径的落点来自闸 2 已算过的反查（命中 7 天回看
   * 缓存，第二次是 Map 命中，无 DB/IO）。
   */
  private misfireExecutionWindowStart(
    anchor: Date,
    threshold: number,
    now: number,
    missedFirePoint: Date | null,
  ): Date {
    if (missedFirePoint) return missedFirePoint;
    // 非 cron（此处只剩 fixed_rate）：按网格推算最近一个落点。
    const periodMs = Math.max(1, Math.floor(threshold / 2));
    const elapsed = now - anchor.getTime();
    let k = Math.floor(elapsed / periodMs);
    // 落点必须**严格早于** now：否则窗口 (now, now] 为空 ⇒ 该落点的执行
    // （startTime 必然 ≤ now）永远看不见 ⇒ 会误判成「未覆盖」而重复补偿。
    if (anchor.getTime() + k * periodMs >= now) k -= 1;
    // gap > threshold ⇒ elapsed > 2×period ⇒ k ≥ 2（防御性取 max）。
    const slot = anchor.getTime() + Math.max(1, k) * periodMs;
    return new Date(Math.max(anchor.getTime(), Math.min(slot, now - 1)));
  }

  /**
   * A6：闸 3 抑制补偿时，**按 task 维度节流**的 warn（见
   * `MISFIRE_SUPPRESS_WARN_DEDUP_MS` 的策略论证）。
   *
   * 返回 true = 本次允许输出（并已在节流表里记账）；false = 被节流，调用方
   * 退回 debug。节流表超上限直接清空（最坏只是提前再告警一次）。
   */
  private shouldWarnMisfireSuppressed(taskId: string, at: number): boolean {
    const last = this.misfireSuppressWarnAt.get(taskId);
    if (last !== undefined && at - last < MISFIRE_SUPPRESS_WARN_DEDUP_MS) {
      return false;
    }
    this.misfireSuppressWarnAt.set(taskId, at);
    if (this.misfireSuppressWarnAt.size > MISFIRE_SUPPRESS_WARN_TRACK_MAX) {
      this.misfireSuppressWarnAt.clear();
    }
    return true;
  }

  /**
   * A6：闸 3 命中后的可观测性出口——把「补偿被自己吞掉」这件事从 debug
   * 升为 warn（含 taskId / 窗口 / now / 命中执行 id 与时刻）。
   *
   * 命中执行只在**真正要出告警时**补一次查询（节流后，至多每任务 30 分钟
   * 一次）⇒ 决策路径仍然是固定的 2 次 count，不因可观测性而放大 IO。
   * 该查询失败不影响补偿主流程（异常吞掉，降级成没有执行明细的 warn）。
   */
  private async reportMisfireSuppressedByExecution(
    task: Task,
    windowStart: Date,
    now: number,
  ): Promise<void> {
    const window = `(${windowStart.toISOString()}, ${new Date(now).toISOString()}]`;
    if (!this.shouldWarnMisfireSuppressed(task.id, now)) {
      this.logger.debug(
        `Misfire for "${task.name}" was already covered by an execution in window ` +
          `${window} — not compensating (warn throttled)`,
      );
      return;
    }
    let hit = "";
    try {
      const exec = await this.execRepo.findOne({
        where: [
          { taskId: task.id, startTime: MoreThan(windowStart) },
          {
            taskId: task.id,
            startTime: IsNull(),
            createdAt: MoreThan(windowStart),
          },
        ],
        order: { createdAt: "DESC" },
        select: { id: true, startTime: true, createdAt: true },
      });
      if (exec) {
        const at = exec.startTime ?? exec.createdAt;
        hit = ` by execution ${exec.id} at ${at ? new Date(at).toISOString() : "unknown"}`;
      }
    } catch {
      // 明细查询失败不影响告警本身（也不影响补偿判定——判定已由 count 完成）
    }
    this.logger.warn(
      `Misfire compensation SUPPRESSED for "${task.name}" (taskId=${task.id}): ` +
        `the missed fire point ${windowStart.toISOString()} is already covered${hit} — ` +
        `window=${window}, now=${new Date(now).toISOString()}, ` +
        `strategy=${task.misfireStrategy}. The planned slot will NOT be re-run by ` +
        `misfire compensation; if that run did not actually cover the slot, trigger it manually`,
    );
  }

  /**
   * Detect misfires on startup and compensate according to policy.
   *
   * FIX-2.2：此前本方法**只在启动与 Leader 晋升时**被调用（无 @Cron 装饰器，
   * 旧注释声称的「下一轮 cron tick 会再覆盖」并不存在）——运行期一次补偿失败
   * 即成孤注，FIRE_ONCE 的错失触发要等下次 failover 才有第二次机会。现挂
   * 5 分钟级 @Cron 作为运行期兜底：扫描本身是 status 索引上的 keyset 分页读 +
   * lastTriggerTime 内存判定，无写放大；真正的补偿入队仍受 enqueue 内
   * 维护窗口/去重锁/DB claim/blockStrategy 全套闸门约束，且 Redis 锁
   * `task:trigger:*`（TTL=触发周期）保证周期内至多一次触发——Leader 短暂
   * 双活或 tick 与晋升钩子重叠时重复扫描是安全的（重复补偿会被去重吸收），
   * 幂等成立。
   *
   * B-1/B-6（调度域审计）：判定链升级为「gap 超阈（阈值=2×真实周期）→
   * cron 落点校验 → 依赖闸 → FIRE_ONCE 补偿」，见各函数注释。
   */
  @Cron("0 */5 * * * *")
  async checkMisfires() {
    // TASK-006: 扫描型 tick 仅 Leader 执行
    if (!this.isLeader) {
      this.logger.debug("checkMisfires skipped: not the scheduler leader");
      return;
    }
    // CRON-GUARD：顶层异常闸门——DB 抖动不得升级为未处理 rejection（进程退出）。
    await this.guardTick("checkMisfires", () => this.checkMisfiresBody());
  }

  /**
   * INCIDENT-2026-10-28（P1-1）：计划的 cron 落点是否被静默丢弃 —— **只告警，
   * 不补偿**。
   *
   * ## 与 checkMisfires 的分工
   *
   * `checkMisfires` 的判据是"距上次触发超过 2×周期"，对多点 cron 的语义是错的：
   * `0 8,12,17 * * *` 的"最近两落点间隔"会随当前时刻漂移（09:00 时算出 15h、
   * 12:30 时算出 4h），于是 12:00 真丢点静默（只隔 4h）、而每晚 03:00~08:00
   * 误报 59 条。生产实测 2.4 天 12,342 条告警，真问题被完全淹没。
   *
   * 本方法改用**落点存在性**作判据（`lastWindowCronFireBefore` 反查"最近一个
   * 计划落点"），与时刻无关：最近落点已过 grace 却晚于 lastTriggerTime →
   * 确实漏了。这条判据与周期形状无关，对 `0 8,12,17` 这类多点表达式同样成立。
   *
   * ## 为什么不做补偿
   *
   * 业务侧 2026-10-28 已明确：默认只告警、不自动补跑。汇总任务是日报，补跑会
   * 造成数据时序错乱；且单次运行 1.8~44 分钟，可能与下一批撞车。详见事故方案
   * 文档 §10。补偿仅对显式 opt-in（`misfireStrategy=fire_once`）的任务生效，
   * 那条路径由 `checkMisfires` 负责。
   *
   * ## 排除项
   *
   * 维护窗口内的落点不算漏跑——窗口本就要抑制触发，否则每个窗口都告警。
   */
  @Cron("0 */5 * * * *")
  async auditMissedFirePoints() {
    if (!this.isLeader) {
      this.logger.debug(
        "auditMissedFirePoints skipped: not the scheduler leader",
      );
      return;
    }
    await this.guardTick("auditMissedFirePoints", () =>
      this.auditMissedFirePointsBody(),
    );
  }

  /** auditMissedFirePoints 的扫描体（异常由 guardTick 统一兜住）。 */
  private async auditMissedFirePointsBody(): Promise<void> {
    const now = new Date();
    // grace：给事件循环抖动/入队延迟留余量。取 90s——大于 30s 的
    // missedExecutionTolerance，确保"引擎还能补跑"的落点不被提前告警。
    const GRACE_MS = 90_000;
    let idCursor = "";
    for (;;) {
      const where: Record<string, unknown> = {
        status: TaskStatus.ACTIVE,
        triggerType: TaskTriggerType.CRON,
      };
      if (idCursor) where.id = MoreThan(idCursor);
      const tasks = await this.taskRepo.find({
        where,
        // C6：只取落点判定列——不把 glueSource/runbook/params 读进扫描循环。
        select: TASK_AUDIT_SCAN_SELECT,
        order: { id: "ASC" },
        take: ACTIVE_TASK_PAGE_SIZE,
      });
      if (tasks.length === 0) break;
      for (const task of tasks) {
        if (!task.lastTriggerTime) continue;
        const expr = task.cronExpression?.trim();
        if (!expr) continue;

        const lastFire = lastWindowCronFireBefore(
          expr,
          now,
          MAINTENANCE_WINDOW_LOOKBACK_MINUTES,
          task.timezone?.trim() || undefined,
        );
        // 反查不到（表达式非法 / 超出回看窗口）→ 无法判定，不告警
        if (!lastFire) continue;
        // 落点还没到 grace，或该落点之前已经触发过 → 正常
        if (now.getTime() - lastFire.getTime() < GRACE_MS) continue;
        if (lastFire.getTime() <= task.lastTriggerTime.getTime()) continue;
        // 维护窗口内的落点是被有意抑制的，不算漏跑
        if (
          findActiveMaintenanceWindow(
            task.maintenanceWindows,
            lastFire,
            task.timezone?.trim() || undefined,
          )
        ) {
          continue;
        }

        const lateMs = now.getTime() - lastFire.getTime();
        this.logger.warn(
          `Scheduled fire point MISSED for "${task.name}" at ` +
            `${lastFire.toISOString()} (expression=${expr}, ` +
            `late by ${Math.round(lateMs / 1000)}s, ` +
            `lastTriggerTime=${task.lastTriggerTime.toISOString()}) — ` +
            `no compensation will be attempted (strategy=ignore by default)`,
        );
        this.schedulerMetrics.recordCronSlotMissed();
      }
      if (tasks.length < ACTIVE_TASK_PAGE_SIZE) break;
      idCursor = tasks[tasks.length - 1].id;
    }
  }

  /** checkMisfires 的扫描体（异常由 guardTick 统一兜住）。 */
  private async checkMisfiresBody(): Promise<void> {
    const now = Date.now();
    // P2-8：先收集命中 FIRE_ONCE 补偿的任务，再 Promise.allSettled 并发入队。
    // 每任务使用独立 Redis 锁 key / DB claim（互不依赖），并发安全；单个任务
    // 入队失败不再中断其余任务的补偿（原串行循环中 enqueue 抛错会中断整轮）。
    const misfired: Task[] = [];
    // E-P2-R3: 旧 take:10000 截断——active 超万级时 misfire 补偿漏行。改 id
    // keyset 分页循环覆盖全部 active 任务（不截断），每页有界、主键范围扫描。
    let idCursor = "";
    for (;;) {
      // 空串游标绝不能拼 `id > ''`（uuid 列 PG 报错）
      const where: Record<string, unknown> = { status: TaskStatus.ACTIVE };
      if (idCursor) where.id = MoreThan(idCursor);
      const tasks = await this.taskRepo.find({
        where,
        // C6：投射到判定列。补偿派发所需的 params/版本/预算在 enqueue 里按 id
        // 单行取（TASK_DISPATCH_SELECT）——扫描阶段不碰脚本正文与载荷。
        select: TASK_MISFIRE_SCAN_SELECT,
        order: { id: "ASC" },
        take: ACTIVE_TASK_PAGE_SIZE,
      });
      if (tasks.length === 0) break;
      for (const task of tasks) {
        if (!task.lastTriggerTime) continue;
        // INCIDENT-2026-10-28（P2-2）：manual/api/webhook 任务**没有"计划落点"**，
        // computeMisfireThresholdMs 对它们恒返回 2min（非 cron/fixed_rate 分支），
        // 于是只要 2 分钟没跑就被判一次 misfire。实测 2.4 天产生 12,342 条告警
        // （单任务最高 570 条），真丢点被完全淹没——值班视角下这批任务等于静音。
        // 只对真正有周期语义的触发类型做判定。
        if (
          task.triggerType !== TaskTriggerType.CRON &&
          task.triggerType !== TaskTriggerType.FIXED_RATE
        ) {
          continue;
        }
        const gap = now - task.lastTriggerTime.getTime();
        // B-1: 阈值按任务真实触发周期推导（cron 不再恒用 2min，长周期
        // cron 不再被每轮 tick 误判；见 computeMisfireThresholdMs）。
        const threshold = computeMisfireThresholdMs(task);
        if (gap > threshold) {
          if (task.misfireStrategy === MisfireStrategy.FIRE_ONCE) {
            // R126-A1：上面判 gap 用的 lastTriggerTime 是本轮**分页扫描开始时的
            // 快照**，而补偿入队发生在扫描末尾的 Promise.allSettled——万级 active
            // 表上「读快照 → 入队」的滞后远超 cron 的去重窗口（computeTriggerDedupTtlMs
            // 对 cron 恒为 TRIGGER_DEDUP_MIN_TTL_MS = 1s，与真实周期解耦）。
            // 这期间定时器完全可能已经按点正常触发过，于是同一个落点被
            // 「正常触发 + 补偿」各执行一次，去重锁早已过期挡不住。
            // 处置：补偿是**不可撤销的副作用**，兑现前必须按主键复核一次真实
            // 状态（单行读，毫秒级，远小于 1s 去重窗口）——陈旧快照不得直接兑现。
            const fresh = await this.taskRepo.findOne({
              where: { id: task.id },
              select: { id: true, lastTriggerTime: true },
            });
            const anchor = fresh?.lastTriggerTime ?? task.lastTriggerTime;
            if (now - anchor.getTime() <= threshold) {
              this.logger.debug(
                `Misfire for "${task.name}" was already covered by a trigger at ` +
                  `${anchor.toISOString()} (scan snapshot was stale) — not compensating`,
              );
              continue;
            }
            // B-1 落点校验：错失的计划触达点必须确实落在
            // (lastTriggerTime, now] 内，才允许在计划外补偿入队。
            //
            // A6：反查结果（**那个落点本身**）留给闸 3 当窗口起点——同一份
            // 反查、零额外查询。判定语义不变：非 cron（fixed_rate）不做本闸，
            // cron 反查不到落点 ⇒ 不补偿。
            const missedFirePoint =
              task.triggerType === TaskTriggerType.CRON
                ? this.lastMissedCronFirePoint(task, anchor, new Date(now))
                : null;
            if (
              task.triggerType === TaskTriggerType.CRON &&
              missedFirePoint == null
            ) {
              this.logger.debug(
                `Misfire window for "${task.name}" contains no scheduled cron fire point — not compensating`,
              );
              continue;
            }
            // A6b：**被登记消耗的落点不算漏跑**。
            //
            // 运维勾选「提前触发并消耗下一个计划点」后，到点那一拍会被调度器
            // 跳过一次。若补偿逻辑不知道这件事，就会把那**同一个落点**当成漏跑
            // 补派 ⇒ 「跳过一次」被补偿抵消 ⇒ 那一拍照跑 ⇒ **A6b 的承诺落空**
            // （且用户毫不知情）。
            //
            // 判定用**落点等值**（与消费侧 `consumeFirePointIfRegistered` 同一
            // 口径）：登记的落点 == 最近一个错失落点 ⇒ 这一拍是「被有意跳过」
            // ⇒ 不补偿。登记的是**别的**落点（还没到 / 已过）⇒ 不影响本闸。
            if (
              missedFirePoint &&
              task.consumedFirePointAt &&
              task.consumedFirePointAt.getTime() === missedFirePoint.getTime()
            ) {
              this.logger.debug(
                `Misfire for "${task.name}" not compensated: the missed fire point ` +
                  `${missedFirePoint.toISOString()} was explicitly consumed by a ` +
                  `manual early trigger (consumeNextFirePoint) — it is a ` +
                  `deliberate skip, not a miss`,
              );
              continue;
            }
            // R1 阶段 1 · 1-C：**窗口内已有执行 ⇒ 视为已覆盖，不补偿**。
            //
            // ## 为什么需要这一道（补上 A1 的真实缺口）
            //
            // 前面两道复核都只看 `lastTriggerTime`（= 上一次**定时**触发时刻）。
            // 但**手动/API 触发不推进 `lastTriggerTime`**（`TaskService.trigger`
            // 全程不写该列）⇒ 于是存在这样一条路径：
            //   ① 服务重启 / 长期无定时触发 → `lastTriggerTime` 是 2 小时前；
            //   ② 运维手动跑一次（**不推进** lastTriggerTime）；
            //   ③ 补偿扫描判 `gap > threshold` 成立（lastTriggerTime 仍旧）；
            //   ④ 落点校验也成立（最近 cron 落点确实在 lastTriggerTime 之后）；
            //   ⑤ ⇒ **补偿入队** ⇒ 手动执行 + 补偿执行 = 同一窗口跑两次。
            // 这条路径**没有任何幂等机制**拦它——补偿走 `enqueue`（有 claim），
            // 手动走 `trigger`（无 claim），两条路径不竞争。
            //
            // ## 为什么「查窗口内有无执行」是根治而非打补丁
            //
            // `lastTriggerTime` 是**间接推断**（「有没有人跑过」只能靠它猜），
            // 而执行记录是**直接事实**。改成查事实 ⇒ 「窗口内已有人跑过」这件事
            // 不再依赖任何列的维护纪律 ⇒ 手动/API/webhook/定时**四种来源**一视同仁。
            //
            // ## 代价
            //
            // 每个候选任务多一条索引查询（`task_executions.taskId` 有索引）。
            // 只对**已命中前两道判据的候选**查（不是每轮每任务）⇒ 不构成 N+1
            // 全表扫描。补偿扫描本就每 5 分钟一轮，代价可忽略。
            //
            // ⚠️ 窗口的取法（A6 修复）：窗口起点不再用 `anchor`（= 最近一次
            // **定时**触发时刻）——`anchor` 距 now 恒 > threshold（这正是进入
            // 补偿的前提），窗口因此可长达数天，「窗口内任意一次执行（含停机
            // 期间的手工跑）」都会把真正漏掉的落点静默吞掉。现改为
            // **最近一个被错失的计划落点**（cron）/一个真实周期（fixed_rate），
            // 见 `misfireExecutionWindowStart` 的口径论证。
            // 查询次数不变：仍是这一次 `hasExecutionInWindow`（内部 2 次 count）。
            const windowStart = this.misfireExecutionWindowStart(
              anchor,
              threshold,
              now,
              missedFirePoint,
            );
            const covered = await this.hasExecutionInWindow(
              task.id,
              windowStart,
            );
            if (covered) {
              // A6：抑制 = 吞掉一个计划落点，必须**可见**且**不刷屏**。
              await this.reportMisfireSuppressedByExecution(
                task,
                windowStart,
                now,
              );
              continue;
            }
            // B-6: 依赖任务补偿前补依赖闸——补偿路径经 enqueue 直接入队，
            // 绕过 TaskService.trigger 的 checkDependencies；依赖未满足时
            // （如上游刚失败）绝不强行触发。计入 skipped 指标 + debug 日志
            // （不刷 warn 告警：依赖未满足是预期态，下轮 tick 再查）。
            if (
              task.dependencies &&
              Object.keys(task.dependencies).length > 0
            ) {
              const satisfied = await areDependenciesSatisfied(
                this.execRepo,
                task.dependencies,
                { acceptFailure: task.runOnUpstreamFailure === true },
              );
              if (!satisfied) {
                this.logger.debug(
                  `Misfire compensation for "${task.name}" skipped: dependencies not satisfied`,
                );
                this.schedulerMetrics.recordMisfireSkippedDependencies();
                continue;
              }
            }
            this.logger.warn(
              `Misfire detected for "${task.name}", firing once`,
            );
            misfired.push(task);
          } else {
            this.logger.warn(
              `Misfire detected for "${task.name}", strategy=IGNORE`,
            );
          }
        }
      }
      if (tasks.length < ACTIVE_TASK_PAGE_SIZE) break;
      idCursor = tasks[tasks.length - 1].id;
    }
    if (misfired.length > 0) {
      await Promise.allSettled(
        misfired.map((task) => this.enqueue(task, "misfire")),
      );
    }
  }

  /**
   * R1 阶段 1 · 1-C：窗口 `(anchor, now]` 内是否已存在**任意来源**的执行。
   *
   * ## 语义
   *
   * 「这个计划落点已经有人跑过了」是**事实**，而 `lastTriggerTime` 只是**推断**
   * （它只记录**定时**触发，手动/API 触发不写它）。补偿路径必须按事实判断，
   * 否则「手动跑过一次 → 补偿再补一次」的重复执行无幂等机制可拦。
   *
   * ## 为什么用 `startTime` 而不是 `createdAt`
   *
   * `startTime` 是执行的**实际开始时刻**（补偿/手动/定时三条路径建行时都会落），
   * `createdAt` 是建行时刻。两者在补偿场景下几乎相同，但 `startTime` 更贴近
   * 「这个落点真的被跑过」这一语义。窗口判据用**半开区间** `(anchor, now]`：
   * 起点排除（避免把「上次定时触发」本身算成已覆盖），终点包含（now 这一刻
   * 建的行也算数）。
   *
   * ## 索引
   *
   * `task_executions.taskId` 上有索引（见 `task-execution.entity.ts` 的
   * `@Index`），本查询按 `taskId + startTime` 过滤 ⇒ 走索引前缀，无全表扫。
   * 只对**已通过前两道判据的候选**调用 ⇒ 不是每轮每任务一次。
   *
   * A6：窗口起点由调用方给（= `misfireExecutionWindowStart`：cron 取最近
   * 一个**错失落点**，fixed_rate 取一个真实周期），不再是 lastTriggerTime。
   * 本方法只负责「窗口内有没有执行」这一事实查询，窗口口径不在这里决定。
   *
   * @param taskId 任务 id
   * @param windowStart 窗口起点（**最近一个被错失的计划落点**，A6 前为
   *   最近一次定时触发时刻）
   * @returns 窗口内是否已有执行
   */
  private async hasExecutionInWindow(
    taskId: string,
    windowStart: Date,
  ): Promise<boolean> {
    const count = await this.execRepo.count({
      where: {
        taskId,
        startTime: MoreThan(windowStart),
      },
    });
    if (count > 0) return true;
    // `startTime` 可能为 null（尚未开始的执行行）——回退查建行时刻。
    // 建行即代表「已占坑并入队」，同样算「这个落点已被认领」。
    const created = await this.execRepo.count({
      where: {
        taskId,
        startTime: IsNull(),
        createdAt: MoreThan(windowStart),
      },
    });
    return created > 0;
  }

  /**
   * REC-01: Periodically find executions stuck in RUNNING (e.g. from a crash)
   * and mark them FAILED so the UI never shows permanently-running tasks.
   * Runs on startup and every 2 minutes thereafter.
   *
   * 频率说明（原 10 分钟）：staleScanWindowMs() 已按活跃任务中最短超时动态
   * 计算扫描窗口（短超时任务如 10s 的僵尸行在窗口内即被捞出），find() 带
   * startTime 过滤，扫描本身是轻量索引查询；2 分钟粒度把"短超时任务的僵尸
   * 行最多等 10 分钟"压缩到最多 2 分钟，DB 压力增加可忽略。
   *
   * P2: sweep 赢得 RUNNING→FAILED 后还兑现重试预算——预算未耗尽的执行经
   * ExecutorService.scheduleRetryAfterRecovery 创建新 PENDING execution 并
   * 入队（re-enqueue 前先 best-effort kill 原执行器进程），开关见
   * STALE_RECOVERY_RETRY_ENABLED。
   *
   * correctness #4: **超时桶**不再无条件 kill + 重排——它按任务的
   * `timeoutAction` 分流（`notify_only` 既不 kill 也不重排；未知值只 kill 不
   * 重排；`kill`/`kill_retry`/缺省维持 kill + 预算重排，即改前行为）。终态
   * 语义（TIMEOUT + failureReason=TIMEOUT）不因策略改变。心跳失联的 stale 桶
   * 不参与该分流。决策表见 recoverStaleExecutionsBody 的 1c 段。
   *
   * Timeout logic:
   * - If the associated task has a timeout > 0, use that as the stale threshold.
   * - Otherwise fall back to a 1-hour global grace window.
   */
  @Cron("0 */2 * * * *")
  async recoverStaleExecutions() {
    // TASK-006: 扫描型 tick 仅 Leader 执行
    if (!this.isLeader) {
      this.logger.debug(
        "recoverStaleExecutions skipped: not the scheduler leader",
      );
      return;
    }
    // CRON-GUARD：顶层异常闸门——DB 抖动不得升级为未处理 rejection（进程退出）。
    await this.guardTick("recoverStaleExecutions", () =>
      this.recoverStaleExecutionsBody(),
    );
  }

  /** recoverStaleExecutions 的扫描体（异常由 guardTick 统一兜住）。 */
  private async recoverStaleExecutionsBody(): Promise<void> {
    // Medium-1.2: scan only RUNNING rows whose startTime is older than the
    // initial cutoff — the rest are presumed healthy and should not be
    // materialized into memory. The per-task timeout refinement below may
    // still rescue individual rows older than that, but we cap the initial
    // find() to keep the cron cheap even with millions of rows.
    //
    // N5: the cutoff is now tied to task timeouts instead of a fixed 1h —
    // a stuck execution for a short-timeout task (e.g. 10s) must not wait up
    // to 1h before being recovered. Per-task stale threshold =
    // max(2 × taskTimeout, 60s): the executor/processor own the hard timeout,
    // so the sweep deliberately waits out two timeout periods (60s floor) and
    // only rescues rows whose dispatch/callback was lost. The scan cutoff is
    // the smallest such threshold (bounded by the 1h fallback used for
    // timeout=0 tasks), so short-timeout tasks are swept promptly while the
    // scan stays cheap.
    const now = Date.now();
    const initialCutoff = new Date(now - (await this.staleScanWindowMs()));
    // #3 止血观测：被 `broadcastRowExclusion()` 挡在候选集之外的广播行数。
    await this.reportExcludedBroadcastRows(initialCutoff);
    // NETOPT-D P3-5: take 提到与 E9 maxConcurrentTasks(≤10000) 同一档位并加
    // order 保证确定性——单执行器 10000 并发时旧 take:1000 每 10 分钟只恢复
    // 前 1000 行，第 1001+ 行滞留 RUNNING 直到后续 tick（恢复吞吐 < 故障规模
    // 时永不自收敛）。分页循环：每页 1000、总量封顶 20000 防极端膨胀目录一次
    // 物化过多；O-2 的"下一 tick 自收敛"承诺在单 tick 取全量后依然成立
    // （恢复行离开 RUNNING 谓词，循环条件自然收敛）。
    const STALE_SWEEP_PAGE = 1000;
    const STALE_SWEEP_MAX = 20_000;
    const runningExecs: TaskExecution[] = [];
    // F-2（调度域审计）: 旧实现 order {startTime,id} + skip 翻页仍是 offset
    // 分页——本 sweep 自己把恢复行移出 RUNNING 谓词（并发回调/恢复竞态同理），
    // 谓词命中集一变，skip 便会跳过尚未扫描的行（offset 分页经典漏扫）。改
    // (startTime,id) keyset 游标（范式先例：同文件 wakeMutexQueuedExecutions）
    // ——游标推进到本页最后一行，与行状态翻转无关，翻多少页都不漏行。
    let staleCursor: { startTime: Date; id: string } | null = null;
    while (runningExecs.length < STALE_SWEEP_MAX) {
      const baseWhere = {
        status: ExecutionStatus.RUNNING,
        startTime: LessThan(initialCutoff),
        // #3（止血 → 根治收窄）：只把「**没有目标集合**的广播行」挡在候选集
        // 之外——有 `broadcastTargetIds` 的广播行照常进扫描，由
        // collectRunningLiveness 按目标逐个判活性。理由见 broadcastRowExclusion()。
        isBroadcast: broadcastRowExclusion(),
      };
      // 游标条件 `(startTime,id) > (cursor.startTime, cursor.id)`（字典序）
      // 在 find 的 OR 数组形态下展开为两个分支：startTime 更晚，或 startTime
      // 相等且 id 更大。被恢复行离开谓词不影响游标推进。
      const page = await this.execRepo.find({
        where: staleCursor
          ? [
              {
                ...baseWhere,
                startTime: And(
                  LessThan(initialCutoff),
                  MoreThan(staleCursor.startTime),
                ),
              },
              {
                status: ExecutionStatus.RUNNING,
                startTime: Equal(staleCursor.startTime),
                id: MoreThan(staleCursor.id),
                // 本分支刻意不 spread baseWhere（startTime 要换 Equal 谓词），
                // 因此 #3 的排除项必须在这里**同写一份**：漏写会让 startTime
                // 恰好等于游标的「无目标集合广播行」绕过排除、重新回到误判双跑路径。
                isBroadcast: broadcastRowExclusion(),
              },
            ]
          : baseWhere,
        order: { startTime: "ASC", id: "ASC" },
        take: STALE_SWEEP_PAGE,
      });
      if (page.length === 0) break;
      runningExecs.push(...page);
      // 游标推进到本页最后一行（其 startTime 由 where 谓词保证非空；防御性
      // 回落 createdAt——只影响不可能经本扫描出现的 NULL startTime 行）。
      const lastRow = page[page.length - 1];
      staleCursor = {
        startTime: lastRow.startTime ?? lastRow.createdAt,
        id: lastRow.id,
      };
      if (page.length < STALE_SWEEP_PAGE) break;
    }

    // Get all unique taskIds and fetch their timeouts
    const taskIds = [...new Set(runningExecs.map((e) => e.taskId))];
    const tasks =
      taskIds.length > 0 ? await this.taskRepo.findBy({ id: In(taskIds) }) : [];
    const taskTimeouts = new Map<string, number>();
    for (const t of tasks) {
      if (t.timeout && t.timeout > 0) {
        taskTimeouts.set(t.id, t.timeout);
      }
    }
    // P2: re-enqueue 需要完整 task 行（maxRetry/retryDelay 预算语义）与原执行
    // 快照（retryCount/params/triggerType）——循环外各索引一次。
    const taskById = new Map(tasks.map((t) => [t.id, t]));
    const execById = new Map(runningExecs.map((e) => [e.id, e]));

    // TASK-004: 在内存中按"超时类型"分组，随后用单事务内的条件批量 UPDATE
    // 一次性恢复（替代原先逐行 save 的 N 条独立 UPDATE）。
    // 终态保护：UPDATE 仅命中 status IN (pending, running) 的行，与
    // handleCallback / killExecution 的保护语义一致——已进入终态的行
    // （如并发回调刚写入 SUCCESS）绝不会被置为 FAILED。
    const timedOut = new Map<number, TaskExecution[]>(); // taskTimeoutSec -> execs
    const recovered: TaskExecution[] = [];

    // CONSISTENCY-02: 先收集"超阈值候选"，再对候选做一次批量执行器活性探测，
    // 命中"执行器在线且上报仍在执行该 executionId"的行本轮跳过（改到绝对兜底仍
    // 未上报时才恢复）。先聚合候选再探测，避免把无谓的执行器查询塞进行循环。
    type StaleCandidate = {
      exec: TaskExecution;
      taskTimeoutSec?: number;
      staleMs: number;
      ageMs: number;
    };
    const candidates: StaleCandidate[] = [];
    for (const exec of runningExecs) {
      const anchor = exec.startTime ?? exec.createdAt;
      if (!anchor) continue;

      // Prefer per-task timeout (seconds → ms); fall back to global default.
      // N5: use max(2 × taskTimeout, 60s) — matching the scan cutoff formula —
      // so the sweep never races the processor's own hard-timeout kill.
      const taskTimeoutSec = taskTimeouts.get(exec.taskId);
      const staleMs =
        taskTimeoutSec && taskTimeoutSec > 0
          ? staleThresholdMs(taskTimeoutSec)
          : STALE_SCAN_FALLBACK_MS;

      const ageMs = now - anchor.getTime();
      if (ageMs > ack.staleThresholdForExecution(exec, staleMs)) {
        candidates.push({ exec, taskTimeoutSec, staleMs, ageMs });
      }
    }

    const liveness = await this.collectRunningLiveness(candidates);
    for (const c of candidates) {
      // 活性命中：执行器在线且明确上报仍在跑该 executionId，且未到绝对兜底 →
      // 本轮跳过，交由后续心跳 / 真实回调收敛。
      if (liveness.deferredIds.has(c.exec.id)) continue;
      if (ack.isTimeoutBucketCandidate(c)) {
        const bucket = timedOut.get(c.taskTimeoutSec) ?? [];
        bucket.push(c.exec);
        timedOut.set(c.taskTimeoutSec, bucket);
      } else {
        recovered.push(c.exec);
      }
    }

    // 跳过本轮的行不计入 recovered，故 totalRecovered 自动不含它们。

    const finishedAt = new Date();
    // A1: 终态跃迁统一走 transitionToTerminal——竞态中已被回调写成终态的行
    // 不会出现在受影响集合里，executor 槽位只对确实被恢复的行释放。相比此前
    // 的手写 UPDATE，额外获得「驱动未返回 RETURNING 行」的快照兜底（旧实现
    // 直接读 result.raw，该场景会静默漏释放槽位）。
    const recoveredRows: Array<{
      id: string;
      executorAddress: string | null;
    }> = [];
    /**
     * correctness #4：本 tick 里**由超时桶（task 级超时判定）**赢得终态的行 id。
     *
     * 为什么必须单独留一份：`recoveredRows` 把超时桶（`timedOut` → TIMEOUT）与
     * stale 桶（`recovered` → FAILED/stale_recovered）的 winner 合在一起，而
     * `timeoutAction` 只对**超时桶**有语义（超时策略是「超时后做什么」；心跳
     * 失联的 stale 桶是另一条判据，不受 `timeoutAction` 约束，见本方法末尾的
     * 分流注释）。没有这份集合，分流就只能靠 `failureReason` 反推——而两者在
     * 恢复阶段尚未回读，且 `recovered` 桶的 patch 里也没有该字段可依赖。
     *
     * 只由 `transitionToTerminal` 真正命中的行（RETURNING winner）进入，因此
     * 并发回调赢下的输家行不会被误分流（与既有的 retry/kill 幂等护栏同源）。
     */
    const timedOutRowIds = new Set<string>();
    /**
     * S3-C5: 本 tick 被「不得覆盖更新工作」判据拒绝、**没有**被置态的行。
     *
     * 诊断 + 留证据都放在**事务提交之后**：诊断是纯只读查询，放在事务里一旦
     * 报错会把 PG 事务打成 aborted（连带回滚已经赢下的收尾）；留证据也不是
     * 恢复动作的一部分，不该与恢复同生共死。
     */
    const deferredCandidates: FinalizationDeferral[] = [];
    const guardNewerWork = this.staleFinalizationGuardEnabled();

    if (timedOut.size > 0 || recovered.length > 0) {
      // 单事务：部分失败整体回滚，恢复动作要么全部生效要么全部不变
      await this.dataSource.transaction(async (manager) => {
        const runUpdate = async (
          execs: TaskExecution[],
          patch: Record<string, unknown> & { status: ExecutionStatus },
          outcome: string,
        ): Promise<void> => {
          if (execs.length === 0) return;
          // S1：终态写入 + 「不得覆盖更新工作」判据（同一条 UPDATE 的 WHERE）。
          // 门禁只可能让**不该写的写入变成 no-op**：被拒绝的行不出现在 rows 里，
          // 因此既不释放执行器槽位、也不兑现重试预算、更不写收尾记录。
          const { rows } = await transitionToTerminal(this.execRepo, {
            ids: execs.map((e) => e.id),
            patch,
            // 槽位释放类调用：必须给快照，供「命中但驱动未返回行」时兜底。
            addressSnapshot: new Map(
              execs.map((e) => [e.id, e.executorAddress ?? null]),
            ),
            manager,
            finalizationGuard: {
              leaseOwner: this.finalizationLeaseOwner,
              guardNewerWork,
            },
          });
          recoveredRows.push(...rows);
          // correctness #4：打桶标——`outcome` 是本方法内部唯一的桶身份来源
          // （"timeout" = 超时桶，"stale_recovered" = 心跳失联桶），比事后按
          // failureReason 反推更可靠（driver 未返回该列时反推会静默失配）。
          if (outcome === "timeout") {
            for (const r of rows) timedOutRowIds.add(r.id);
          }
          // S2：收尾协调记录——**只为 winner 写**，且与终态同一个事务。因此
          // 「有协调行但没终态」不是一种可持久存在的状态（提交前不可见，回滚
          // 一起消失），而 recoveryHistory 的「恰好一条」由 winner 语义保证。
          if (rows.length > 0) {
            await this.recordFinalizations(
              manager,
              rows.map((r) => r.id),
              outcome,
            );
          }
          // 未被 RETURNING 命中的行：要么被并发回调终态化（输家），要么被本判据
          // 拒绝。两者都在事务外统一诊断，区分开再分别记日志/留证据。
          const winners = new Set(rows.map((r) => r.id));
          const skipped = execs.filter((e) => !winners.has(e.id));
          if (skipped.length > 0) {
            deferredCandidates.push(
              ...skipped.map((e) => ({ id: e.id, taskId: e.taskId, outcome })),
            );
          }
        };

        for (const [timeoutSec, execs] of timedOut) {
          await runUpdate(
            execs,
            {
              // TIMEOUT 口径统一（本轮）：sweep 按任务超时回收的行此前落
              // FAILED + failureReason=TIMEOUT，而执行器超时回调落 TIMEOUT
              // + failureReason=TIMEOUT。同一个「超时」在详情状态上分裂成两种，
              // 只看 status=FAILED 的读面于是「趋势说失败、详情说没有」。
              // 两路统一落 TIMEOUT；FAILED_EXECUTION_STATUSES 同时含两者，
              // 失败统计口径不变。
              status: ExecutionStatus.TIMEOUT,
              endTime: finishedAt,
              errorMessage: `Execution timed out after ${timeoutSec}s`,
              failureReason: ExecutionFailureReason.TIMEOUT,
            },
            "timeout",
          );
        }
        // P2: 本桶是 sweep 自行定案的"worker 崩溃型/回调丢失型"恢复行，
        // failureReason 用 STALE_RECOVERED 取代泛化的 UNKNOWN，使"sweep 恢复 +
        // 重试预算兑现/耗尽"全链路可溯源。timedOut 桶保留 TIMEOUT——超时分类
        // 本身有语义且被下游消费，sweep 归属由 REC-01 日志承载。
        await runUpdate(
          recovered,
          {
            status: ExecutionStatus.FAILED,
            endTime: finishedAt,
            errorMessage: ack.claimedOrphanErrorMessageSql(),
            failureReason: ExecutionFailureReason.STALE_RECOVERED,
          },
          "stale_recovered",
        );
      });

      // S3-C5: 事务外诊断被拒绝的行（并发输家 vs 判据拒绝），只对后者留证据 + warn。
      await this.reportDeferredFinalizations(deferredCandidates);

      // P2 (sweep 重试预算兑现): task.processor 已把 RUNNING 移出 claimable，
      // worker 在 claim 后崩溃的执行只能等本 sweep 收敛——若只置 FAILED 不
      // re-enqueue，task.maxRetry>0 的任务实际拿不到任何重试。此处对 sweep
      // 赢家兑现预算。
      //
      // 幂等/竞态护栏：recoveredRows 来自 UPDATE ... RETURNING，只含条件
      // UPDATE（status IN open）真正命中的行——并发回调已写终态的输家行不在
      // 其中，绝不触发 re-enqueue；新 execution 由 execRepo.create 生成全新
      // uuid，同一 execution 不会被重复 re-enqueue。
      //
      // timeout=0（不限时）任务不做特判：它们只有在"执行器在线且活性上报仍
      // 含该 execution"被 defer 到绝对兜底（5min，O-3 从 30min 收紧）之后才会进入本恢复路径，
      // 上报已不可信（谎报/僵死），与其余行同等对待——kill 通知尽力而为，
      // 预算未耗尽则重试。取舍：极端情况下可能与仍在运行的原进程并行一次，
      // 由 kill 通知兜底；相比"静默丢重试"，这是更安全的失败方向。
      const retryOnRecovery = this.staleRecoveryRetryEnabled();
      // R-15（DEEP_REVIEW 0ef3bbe）: 此前对每个失联执行器串行 await kill HTTP
      // （3s 超时/行），大规模宕机（如 100 执行器）一轮恢复最多 300s（5 分钟）
      // 阻塞 cron tick。改为：先并发释放全部槽位，再按并发上限分批处理
      // kill→retry（同一行 kill 必须先于 retry，但跨行互不依赖可并发）。
      // notifyExecutorKill 内部已 catch 所有异常仅 warn，故 Promise.allSettled
      // 不会因单执行器失败而中断整批。
      const STALE_RECOVERY_KILL_CONCURRENCY = 10;

      // 1) 并发释放全部槽位（DB 快操作，无 HTTP）
      //
      // 单播面：按 RETURNING 的 `executorAddress` 减 `runningTaskCount`
      //（广播行该列恒为 null ⇒ 这里的 `releaseExecutorSlot(null)` 是**刻意的
      // no-op**，不是漏释放——广播占坑根本不在那一列上，见下面 1b）。
      await Promise.allSettled(
        recoveredRows.map((row) =>
          this.releaseExecutorSlot(row.executorAddress),
        ),
      );
      // 1b) correctness #3 根治（阶段 ④）：广播行**逐目标**释放广播占坑。
      //
      // 为什么单播那次释放对广播行无效：广播扇出时对每个接单执行器加的是
      // `executors.broadcastReservedCount`（R124/ADR-038 把广播占坑搬出了
      // `runningTaskCount`，否则 ADR-037 的心跳行数下限会把它抹掉），而本行
      // 只有一个空地址 ⇒ 旧实现从头到尾**一格都没释放**，N 格容量一直扣到执行器
      // 重启（`register` 才清零）——审计 §3 记的正是这条泄漏。
      //
      // 为什么按 **id** 释放而不是地址：占坑当初就是按 `id` 加的，而 ADR-017
      // 阶段 3 起 pull 允许同址多行 ⇒ 按地址减会命中兄弟行（减别人的坑、自己
      // 的坑还在），故走 `releaseBroadcastSlotById`（GREATEST(...,0) 兜底不出现
      // 负数；best-effort，单目标失败只 warn，不拖垮收尾）。
      await Promise.allSettled(
        recoveredRows.flatMap((row) => {
          const targets = liveness.broadcastTargets.get(row.id);
          return (targets ?? []).map((target) =>
            // 走与回调侧**共用的一次性闸**：sweep 释放后迟到的那次回调（重复
            // 回调分支按 cb.executorAddress 释放）会被同一个 SETNX 拦下，避免
            // 一个目标被减两格（少计 ⇒ 容量虚高 ⇒ 超发）。
            this.releaseBroadcastSlotOnceById(
              row.id,
              target.id,
              target.address,
            ),
          );
        }),
      );
      for (const row of recoveredRows) {
        this.logger.warn(`REC-01: execution ${row.id} recovered as FAILED`);
      }

      // 1c) correctness #4：【只对超时桶】按 `tasks.timeoutAction` 分流 kill /
      // retry 动作，并做观测。**stale 桶（心跳失联）不参与分流**——那是另一条
      // 判据（worker 崩溃 / 队列丢 job），与「超时后做什么」无关，行为逐字节
      // 保持改前（kill + 预算重试）。
      //
      // 决策表与逐条理由**唯一权威**见 `resolveTimeoutBucketAction` 的文档
      // （语义写在那里，避免同一张表出现两份口径）。此处只做：分组 → 计数 →
      // 每任务一档 warn，然后把 gates 交给下面的 kill/retry 编排。
      const timeoutBucketGates = new Map<string, TimeoutBucketActionDecision>();
      const timeoutActionCounts = new Map<string, number>();
      const warnedTimeoutActionTasks = new Set<string>();
      for (const row of recoveredRows) {
        if (!timedOutRowIds.has(row.id)) continue; // 只分流超时桶
        const exec = execById.get(row.id);
        const task = exec ? taskById.get(exec.taskId) : undefined;
        const decision = this.resolveTimeoutBucketAction(task?.timeoutAction);
        timeoutBucketGates.set(row.id, decision);
        timeoutActionCounts.set(
          decision.label,
          (timeoutActionCounts.get(decision.label) ?? 0) + 1,
        );
        // warn 粒度＝「每任务每策略一次」：sweep 单 tick 上限 20000 行，逐行
        // warn 会淹没日志；同一任务的同一策略重复 20000 次也是同一条信息。
        const warnKey = `${exec?.taskId ?? "unknown-task"}:${decision.label}`;
        if (decision.warn && !warnedTimeoutActionTasks.has(warnKey)) {
          warnedTimeoutActionTasks.add(warnKey);
          this.logger.warn(
            `REC-01-timeout-action:${decision.label} task=${exec?.taskId ?? "unknown-task"} exec=${row.id} ` +
              `timeoutAction=${describeRawTimeoutAction(task?.timeoutAction)} — ${decision.reason}`,
          );
        }
      }
      // ③ 动作分布指标（Reviewer 要求）：`autoflow_sweep_timeout_action_total{action}`
      // ——每档记**本 tick 的行数**（不是每 tick 恒 +1），因此
      // `sum by (action) (increase(...[1h]))` 就是这一小时"被超时桶恢复的执行
      // 按策略分布"。计数名/标签已登记进 metrics/runtime-metrics.ts 的
      // RUNTIME_COUNTERS（未登记会被 recordRuntime 静默忽略——那正是此前只能
      // 走 logger 的原因）。
      //
      // 为什么仍然保留 logger：
      //   · `notify_only` / `unknown` 两档每任务再发一条 warn（含 taskId/execId
      //     与原始值），那是**定位到具体行**的唯一线索，指标只有聚合面；
      //   · 指标侧在 LOG_LEVEL=info 的默认部署里照样可见，两者互补不重复。
      // 观测失败不得拖垮恢复主流程（与 liveness 探测同款降级方向）：recordRuntime
      // 纯内存自增且不抛错，无需 try/catch。
      for (const [label, count] of timeoutActionCounts) {
        recordRuntime(
          "autoflow_sweep_timeout_action_total",
          { action: label },
          count,
        );
      }

      if (!retryOnRecovery) return;

      // 2) 收集需要重试的行（预算检查在内存中完成，无 I/O）
      const retryables: Array<{
        id: string;
        exec: TaskExecution;
        task: Task;
        /**
         * correctness #4：本行是否允许在 kill 之后 re-enqueue。
         * 非超时桶（stale 桶）恒 true＝改前语义；超时桶取决策表。
         */
        retry: boolean;
      }> = [];
      for (const row of recoveredRows) {
        const exec = execById.get(row.id);
        const task = exec ? taskById.get(exec.taskId) : undefined;
        if (!exec || !task) continue;
        const gate = timeoutBucketGates.get(row.id);
        // 超时桶的 notify_only：**连 kill 都不进队列**（kill 与 retry 在下面
        // 同一批里成对下发，进队就意味着至少会 kill）。运维可见性已由 1c 的
        // warn + 计数承担。
        if (gate && !gate.kill) continue;
        // 预算语义与 executor-restart 路径同源（ExecutorService）。预算耗尽
        // 时连 kill 都不发——没有新执行就不会双跑。
        if (!ack.claimedRetryGate(exec, this.executorService, task)) continue;
        retryables.push({
          id: row.id,
          exec,
          task,
          // 未打进超时桶的行（stale 桶）保持改前的「预算满足即重试」。
          retry: gate ? gate.retry : true,
        });
      }

      // 3) 分批并发 kill→retry：每批内并发，批间串行，限制同时在飞的 HTTP 数。
      for (
        let i = 0;
        i < retryables.length;
        i += STALE_RECOVERY_KILL_CONCURRENCY
      ) {
        const batch = retryables.slice(i, i + STALE_RECOVERY_KILL_CONCURRENCY);
        await Promise.allSettled(
          batch.map(async ({ exec, task, retry }) => {
            // correctness #3 根治（阶段 ④）：广播行**扇出 kill**，并在重试前
            // 要求「所有目标都已 kill / 已回调 / 已离线超阈值」。
            //
            // 旧实现对广播行只调一次 `notifyExecutorKill(exec.id, null, null)`
            // ⇒ 地址为空直接 return（**零 kill**）⇒ 紧接着 re-enqueue ⇒ 机队上
            // 出现同一任务的第二副本（真双跑）。现在按目标集合逐个下发（每个
            // 目标带自己的 id，pull 同址多行也不会进错队列）。
            const broadcastTargets = liveness.broadcastTargets.get(exec.id);
            if (broadcastTargets !== undefined) {
              if (
                !(await this.killAndGateBroadcastTargets(
                  exec,
                  broadcastTargets,
                ))
              ) {
                // 「只释放、不重派」：占坑已在 1b 逐目标释放，这里直接返回 ⇒
                // **本回合的重试预算就此作废**（本行已离开 RUNNING，下一拍不会再
                // 评估它）。这是刻意的失败方向：宁可不重试，也不要让机队上出现
                // 同一任务的第二副本。可观测见 killAndGateBroadcastTargets 的
                // warn（`REC-01-broadcast-retry`，点名卡住的目标 id）。
                return;
              }
            } else {
              // 单播 / 无目标集合的存量广播行：维持既有单目标 kill 语义。
              // kill 必须在 re-enqueue 之前：防"执行器谎报/进程僵死但仍存活"
              // 场景下原进程与新执行双跑。best-effort——离线/404/超时不阻塞重试。
              // P2-3（2026-10-26 第三轮审计）：透传行身份 exec.executorId——这是
              // stale sweep 防双跑的关键防线，pull 同址多行时按 address 寻路会进
              // 别行的命令队列（任一行获胜），错误机器查无此执行且无任何痕迹。
              // 存量行 executorId 为空 → 上层回落 address 寻路并 warn。
              try {
                await this.executorService.notifyExecutorKill(
                  exec.id,
                  exec.executorAddress,
                  exec.executorId,
                );
              } catch (err: unknown) {
                this.logger.warn(
                  `REC-01: kill notification before retry failed for ${exec.id}: ${
                    err instanceof Error ? err.message : String(err)
                  }`,
                );
              }
            }
            // correctness #4：决策表里「kill 但不得重排」的两档（缺省/未知）在
            // 这里收口——kill 已尽力发出，**绝不**再 re-enqueue。位置与广播闸门
            // 的「只释放、不重派」同源：宁可少一次重试，也不要让语义未被配置
            // 认可的策略产生第二条并发执行。
            if (!retry) {
              this.logger.debug(
                `REC-01-timeout-action:no-retry task=${task.id} exec=${exec.id} — kill dispatched, re-enqueue skipped by timeoutAction policy`,
              );
              return;
            }
            try {
              await this.executorService.scheduleRetryAfterRecovery(
                task,
                exec,
                "stale_recovery",
              );
            } catch (err: unknown) {
              this.logger.warn(
                `REC-01: retry scheduling failed for recovered execution ${exec.id}: ${
                  err instanceof Error ? err.message : String(err)
                }`,
              );
            }
          }),
        );
      }
    }

    // P1: sweep PENDING executions never picked up by a worker (queue lost
    // the job / Redis flushed) — after a grace window mark them FAILED.
    // TASK-004: 同样改为单条条件批量 UPDATE（终态保护：仅 PENDING 可被清理）。
    //
    // R-10（DEEP_REVIEW 0ef3bbe）: 此前 find({ status: PENDING }) 无 SQL 级
    // cutoff（时间范围）和 take（行数限制）——系统恢复/大规模积压时数万行
    // PENDING 全量进内存。现在把 grace cutoff 下推到 SQL（createdAt < cutoff），
    // 并按 PENDING_SWEEP_BATCH_SIZE 分批循环：每批标记 FAILED 后状态即脱离
    // PENDING，下一批 find 自然推进，单轮 cron 最多处理 N 行避免长事务/内存峰值。
    //
    // S3-C5 的收尾协调记录与门禁**有意不覆盖本桶**（只覆盖 RUNNING 两桶）：本桶
    // 只把「从未被派发过」的行就地置 FAILED，既不释放执行器槽位、也不兑现重试
    // （没有「再入」），因此不具备「用旧快照重跑、覆盖更新工作」的能力；给它加
    // 门禁只会让「已被重触发过的任务」遗留一批永远清不掉的 PENDING 行，收益为零。
    const PENDING_GRACE_MS = 10 * 60 * 1000;
    const pendingCutoff = new Date(now - PENDING_GRACE_MS);
    let recoveredPending = 0;
    // R-10: 单批最多捞多少行 stale PENDING（循环直至某批不足批大小）。
    const PENDING_SWEEP_BATCH_SIZE = 1000;
    for (;;) {
      const stalePending = await this.execRepo.find({
        where: {
          status: ExecutionStatus.PENDING,
          createdAt: LessThan(pendingCutoff),
        },
        take: PENDING_SWEEP_BATCH_SIZE,
      });
      const stalePendingIds = stalePending.map((exec) => exec.id);
      if (stalePendingIds.length === 0) break;
      // A1: 走统一入口。本桶只回收「从未被派发」的行，故门槛显式收窄为
      // PENDING（而非默认开放态）——PENDING 行不可能持有执行器槽位，无需
      // 传 addressSnapshot。
      const result = await transitionToTerminal(this.execRepo, {
        ids: stalePendingIds,
        patch: {
          status: ExecutionStatus.FAILED,
          endTime: finishedAt,
          errorMessage:
            "Execution was never dispatched by the queue (recovered by stale sweep)",
          // P0-8（UX-AUDIT-2026-09-21）：本桶只回收「从未被派发」的行（见上），
          // 此前写泛化的 UNKNOWN，用户看到「未知原因：去查看执行日志定位根因」——
          // 而这类执行**从未在任何机器上运行过，根本没有日志可看**，提示把排查
          // 方向指向了一个不存在的东西。同一次 sweep 的 RUNNING 桶早已升级为
          // STALE_RECOVERED，此处补齐以消除"同一类失败按桶分类不同"的不一致。
          failureReason: ExecutionFailureReason.NEVER_DISPATCHED,
        },
        from: [ExecutionStatus.PENDING],
      });
      const batchRecovered = result.rows.length;
      recoveredPending += batchRecovered > 0 ? batchRecovered : result.affected;
      // 这批捞满了但一条都没真正命中（竞态：并发回调已写终态）→ 再捞一次
      // 推进游标；否则若本批未捞满说明已无更多 stale PENDING，退出。
      if (stalePendingIds.length < PENDING_SWEEP_BATCH_SIZE) break;
    }
    if (recoveredPending > 0) {
      this.logger.warn(
        `REC-01: ${recoveredPending} pending execution(s) never dispatched, marked FAILED`,
      );
    }

    const totalRecovered = recoveredRows.length + recoveredPending;
    if (totalRecovered > 0) {
      this.logger.warn(
        `REC-01: recovered ${totalRecovered} stale execution(s)`,
      );
    }
  }

  /**
   * #3 的**可观测面**：本 tick 被 `broadcastRowExclusion()` 挡在候选集之外的
   * 广播行数——语义是**「无目标集合的广播行数」**（谓词与排除项**严格互补**：
   * `isBroadcast = true AND executorAddress IS NULL AND 没有目标集合`，所以两个
   * 口径不会各自漂移）。
   *
   * ## 为什么必须记
   *
   * 有目标集合的广播行现在**参与**扫描（按目标判活性），但**没有**目标集合的那
   * 些仍然是单边排除的：只能靠 ① 执行器回调落终态；② 人工 kill/取消。若执行器
   * 崩溃且永不回调，该行会一直停在 RUNNING——这是刻意的失败方向（宁可留一条僵尸
   * 行等人工，也不要让机队双跑）。本日志是运维发现"管不到的广播行正在积压"的
   * 唯一信号：恒 0 才说明没有积压；非 0 且不下降 ⇒ 该升到「人工收尾」或「查为什么
   * 新派发的广播没落集合」（例如扇出目标数超过 `BROADCAST_TARGET_IDS_MAX`）。
   *
   * 记录口径用 logger（`recordRuntime` 要求计数器名先注册进
   * `metrics/runtime-metrics.ts` 的 `RUNTIME_COUNTERS`，否则按既有契约被静默
   * 忽略；那个文件不在本切片的写域内，故走既有日志口径）。
   *
   * 观测失败**不得**拖垮恢复主流程（与 liveness 探测同款降级方向）：计数异常只
   * 落一条 debug，sweep 照常继续。
   */
  private async reportExcludedBroadcastRows(cutoff: Date): Promise<void> {
    const where = {
      status: ExecutionStatus.RUNNING,
      startTime: LessThan(cutoff),
      isBroadcast: true,
      executorAddress: IsNull(),
      // 「没有目标集合」= NULL 或空数组。`jsonb_array_length` 只对数组合法，故
      // 非数组也要算进"没有集合"（它们同样被排除项挡在外面）——用 Raw 表达
      // 「不是非空数组」，与排除项里的正判据严格互补。
      broadcastTargetIds: Raw((aliasPath: string) => {
        const [tableAlias] = aliasPath.split(".");
        const col = `"${tableAlias}"."broadcastTargetIds"`;
        return `(${col} IS NULL OR jsonb_typeof(${col}) <> 'array' OR jsonb_array_length(${col}) = 0)`;
      }),
    };
    let excluded = 0;
    try {
      excluded = await this.execRepo.count({ where });
    } catch (err: unknown) {
      this.logger.debug(
        `REC-01-broadcast: failed to count broadcast executions without a target set: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return;
    }
    if (excluded <= 0) {
      this.logger.debug(
        "REC-01-broadcast: no running broadcast execution without a target set is excluded from the stale sweep",
      );
      return;
    }
    this.logger.warn(
      `REC-01-broadcast: ${excluded} running broadcast execution(s) have NO broadcastTargetIds and are excluded from the stale sweep (pre-migration rows / over the fan-out cap; they can only be closed by a callback or a manual kill — see correctness-security #3)`,
    );
  }

  /**
   * CONSISTENCY-02: 对超阈值候选做一次执行器活性探测。返回本轮应"跳过恢复"的
   * executionId 集合（deferredIds）。跳过条件——候选行所属执行器 status=ONLINE
   * 且其心跳上报的 runningExecutionIds 命中该 executionId，且 stale 时长未超过
   * 绝对兜底 max(6×timeout, 5min)（O-3 从 30min 收紧）。执行器离线 / 无记录 / 未上报（runningExecutionIds
   * 为 null 或不含该 id）→ 不跳过，维持既有恢复行为。
   *
   * 探测失败（执行器表查询异常）时降级为"不跳过"（空集），宁可对疑似仍健康的行
   * 恢复一次，也不放大容量误判。
   *
   * ## ADR-017 阶段 3（复查补口）：活性探测必须按**行身份**定位执行器
   *
   * 阶段 3 把 `uq_executors_address` 收窄为 partial（仅 push 行），pull 模式
   * **允许同地址多行并存**（ADR-017 §5）。此前实现用 `new Map(rows.map(ex =>
   * [ex.address, ex]))` 建地址索引——**同址多行时 Map 静默折叠为最后一行**：
   * A 的候选执行去读 B 的 `runningExecutionIds`，命中与否全凭「B 恰好也在跑
   * 同名 id」这个巧合。两个方向都错：
   * - B 的数组不含 A 的 executionId → A 的健康长任务**失去存活宽限**，被提前
   *   恢复成 FAILED（正是 E1/CONSISTENCY-02 引入该字段要消灭的误判）；
   * - B 的数组含该 id（同名/串台）→ 错误地延后一条其实已死的执行。
   *
   * 修法：候选行**有 `executorId`**（阶段 3 起新派发一律有）时按 id 精确定位；
   * 无该值（存量行）才回落地址匹配，且**只在该地址唯一对应一行时**采用——
   * 同址多行且候选无行身份时无法判定归属，按"不跳过"处置（= 本方法既有的
   * 保守失败方向：宁可恢复一次，也不放大容量误判）。
   *
   * 单行部署（引入本改动前的全部现实形态）行为与原来逐字节一致。
   *
   * ## correctness #3 根治（阶段 ③）：广播行按**目标集合**判定
   *
   * 广播行的两个身份列恒为空（一个执行行的身份列只能落一个值，扇出 N 台没有
   * 落点），此前直接在「两者皆空 → continue」处被跳过 ⇒ 活性探测走不到 ⇒ 机队
   * 还在跑也被判 TIMEOUT/FAILED。迁移 1790000000202 起它带 `broadcastTargetIds`
   * （`executors.id` 数组），本方法对有该集合的行改走**目标维度**：
   *
   *   任一目标执行器 ONLINE 且其 `runningExecutionIds` 含该 executionId
   *   ⇒ 判定「仍活着」⇒ defer（与单播同一条绝对兜底 `max(6×timeout, 5min)`
   *   判据，`resolvedBy` 记 `broadcastTargets=<命中的 id...>`）。
   *
   * 与单播判定**共享**同一份快照：目标 id 与单播的 `executorId` 一起进
   * `executorIds` 一条 `IN` 查询，不额外加一次 DB 往返。
   *
   * 返回给调用方的 `broadcastTargets` 是**目标行快照**（id/address/status），
   * 供阶段 ④ 的恢复路径逐目标释放占坑 + 扇出 kill（地址只能由 id 反查，
   * ADR-017 阶段 3 起地址不再唯一）。**键存在**即表示「这一行声明了目标集合」，
   * 值是**已解析到**的目标行——目标已被删除时数组里没有它（调用方据此判
   * 「有集合但解析不出任何目标」⇒ 不重试）。
   */
  private async collectRunningLiveness(
    candidates: Array<{
      exec: TaskExecution;
      taskTimeoutSec?: number;
      staleMs: number;
      ageMs: number;
    }>,
  ): Promise<{
    deferredIds: Set<string>;
    /**
     * 执行行 id → 该行**声明的**广播目标执行器行（阶段 ④ 的收尾输入）。
     * 键存在 = 该行有目标集合；值为空数组 = 集合里的行都已被删除（无法 kill）。
     */
    broadcastTargets: Map<
      string,
      Array<{ id: string; address: string; status: ExecutorStatus }>
    >;
  }> {
    const deferredIds = new Set<string>();
    const broadcastTargets = new Map<
      string,
      Array<{ id: string; address: string; status: ExecutorStatus }>
    >();
    if (candidates.length === 0) return { deferredIds, broadcastTargets };

    // 分层收集：有行身份走 id，其余走地址（两条谓词各自可下推索引）。
    // 广播目标 id 与单播的行身份**同一个维度**（都是 `executors.id`）⇒ 并进
    // 同一条 `IN` 查询，不为广播多付一次 DB 往返。
    const executorIds = [
      ...new Set([
        ...candidates
          .map((c) => c.exec.executorId)
          .filter((id): id is string => Boolean(id)),
        ...candidates.flatMap((c) => readBroadcastTargetIds(c.exec)),
      ]),
    ];
    // 只有**缺行身份**的候选才需要地址维度（有 id 的已被精确覆盖）。
    const addressesNeeded = [
      ...new Set(
        candidates
          .filter((c) => !c.exec.executorId)
          .map((c) => c.exec.executorAddress)
          .filter((a): a is string => Boolean(a)),
      ),
    ];
    if (executorIds.length === 0 && addressesNeeded.length === 0) {
      return { deferredIds, broadcastTargets };
    }

    let executors: Array<{
      id: string;
      address: string;
      status: ExecutorStatus;
      runningExecutionIds: string[] | null;
    }> = [];
    try {
      // 一次查询覆盖两个维度（任一命中即取回）；两条谓词都不成立的行不参与
      // 判定，语义与原来的 address-only 查询一致。
      executors = await this.dataSource.getRepository(Executor).find({
        where: [
          ...(executorIds.length > 0 ? [{ id: In(executorIds) }] : []),
          ...(addressesNeeded.length > 0
            ? [{ address: In(addressesNeeded) }]
            : []),
        ],
        select: {
          id: true,
          address: true,
          status: true,
          runningExecutionIds: true,
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `recoverStaleExecutions liveness probe degraded (recover normally): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { deferredIds, broadcastTargets };
    }

    // 行身份索引：id 是主键，恒无歧义。
    const byId = new Map(executors.map((ex) => [ex.id, ex] as const));
    // 地址索引：**仅供无行身份的存量候选**使用，且必须唯一——同址多行时
    // 该地址无法指代一行，从索引里剔除（查不到 → 不跳过，见方法头注）。
    const byAddress = new Map<string, (typeof executors)[number]>();
    const ambiguousAddresses = new Set<string>();
    for (const ex of executors) {
      if (byAddress.has(ex.address)) {
        // 第二行同址 → 地址维度作废（连先前那一条一起撤下，否则"先到的
        // 一行"会被当成唯一行，正是本次要修的错行判定）。
        byAddress.delete(ex.address);
        ambiguousAddresses.add(ex.address);
      } else if (!ambiguousAddresses.has(ex.address)) {
        byAddress.set(ex.address, ex);
      }
    }
    // NETOPT-D P3: 候选循环内对 ≤10000 数组逐条 includes() 是 O(N×10000) 热路径
    // ——批次 C 把截顶从 200 提到 10000 后成本放大 50×。按**行身份**预建 Set、
    // 循环内 O(1) 命中；Set 缺失（= 未上报该字段）语义与原 `!isArray` 分支一致。
    const runningIdSets = new Map<string, Set<string>>();
    for (const ex of executors) {
      if (Array.isArray(ex.runningExecutionIds)) {
        runningIdSets.set(ex.id, new Set(ex.runningExecutionIds));
      }
    }
    for (const c of candidates) {
      // ── correctness #3 根治（阶段 ③）：广播行按**目标集合**判定 ──────
      //
      // 与单播的判定链**正交**：广播行的 `executorId` / `executorAddress` 天然
      // 为空（扇出 N 台，身份列只能落一个值），所以必须走这条分支，否则下面
      // 的 `if (!addr) continue` 会把它们静默跳过——正是本项要消灭的那条路径。
      //
      // 判定：**任一**目标 ONLINE 且上报含该 executionId ⇒ 仍活着 ⇒ defer。
      // 用「任一」而不是「全部」：扇出目标是**独立**的执行副本，只要还有一台在
      // 跑，这条执行行就没死；「全部」会把「一半机器已经杀干净」误判成已死。
      const targetIds = readBroadcastTargetIds(c.exec);
      if (targetIds.length > 0) {
        // 先记录「这一行声明了目标集合」以及能解析到的目标行（阶段 ④ 用）：
        // 即使本轮被判 alive（defer）也要记，调用方按需消费。
        const resolvedTargets: Array<{
          id: string;
          address: string;
          status: ExecutorStatus;
        }> = [];
        const liveTargetIds: string[] = [];
        for (const targetId of targetIds) {
          const target = byId.get(targetId);
          if (!target) continue; // 目标行已被删除 ⇒ 无法 kill，也不参与活性判定
          resolvedTargets.push({
            id: target.id,
            address: target.address,
            status: target.status,
          });
          if (target.status !== ExecutorStatus.ONLINE) continue;
          const targetRunning = runningIdSets.get(target.id);
          if (!targetRunning || !targetRunning.has(c.exec.id)) continue;
          liveTargetIds.push(targetId);
        }
        broadcastTargets.set(c.exec.id, resolvedTargets);
        if (liveTargetIds.length === 0) continue; // 无目标在跑 ⇒ 不 defer，维持恢复
        const broadcastResolvedBy = `broadcastTargets=${liveTargetIds.slice(0, 3).join(",")}${
          liveTargetIds.length > 3 ? `,…(+${liveTargetIds.length - 3})` : ""
        }`;
        // 绝对兜底与单播**同一份**判据/常量：活性上报再可信也有限（谎报/僵死），
        // 超过 max(6×timeout, 5min) 一律强制恢复，避免广播行被永久宽限。
        const absoluteFloorMs = Math.max(
          c.taskTimeoutSec && c.taskTimeoutSec > 0
            ? c.taskTimeoutSec *
                1000 *
                STALE_LIVENESS_ABSOLUTE_TIMEOUT_MULTIPLIER
            : 0,
          STALE_LIVENESS_ABSOLUTE_FLOOR_MS,
          c.staleMs,
        );
        if (c.ageMs > absoluteFloorMs) {
          this.logger.warn(
            `REC-01: broadcast execution ${c.exec.id} reported still-running by ${broadcastResolvedBy} but exceeded the absolute fallback — recovering anyway`,
          );
          continue;
        }
        deferredIds.add(c.exec.id);
        continue;
      }

      // ADR-017 阶段 3：优先按行身份定位；无则该候选只能靠地址（唯一时）。
      let ex: (typeof executors)[number] | undefined;
      let resolvedBy: string;
      const rowId = c.exec.executorId;
      if (rowId) {
        ex = byId.get(rowId);
        resolvedBy = `executorId=${rowId}`;
      } else {
        const addr = c.exec.executorAddress;
        if (!addr) continue;
        ex = byAddress.get(addr);
        resolvedBy = `address=${addr}`;
      }
      // 执行器离线 / 无记录（含地址歧义）→ 不跳过。
      if (!ex || ex.status !== ExecutorStatus.ONLINE) continue;
      const runningIds = runningIdSets.get(ex.id);
      if (!runningIds) continue;
      if (!runningIds.has(c.exec.id)) continue;

      // 活性命中，但设绝对兜底：超过 max(6×timeout, 5min) 仍强制恢复（O-3）。
      // ageMs 以 anchor（startTime ?? createdAt）为基准，与 stale 判定同锚。
      const absoluteFloorMs = Math.max(
        c.taskTimeoutSec && c.taskTimeoutSec > 0
          ? c.taskTimeoutSec * 1000 * STALE_LIVENESS_ABSOLUTE_TIMEOUT_MULTIPLIER
          : 0,
        STALE_LIVENESS_ABSOLUTE_FLOOR_MS,
        c.staleMs,
      );
      if (c.ageMs > absoluteFloorMs) {
        this.logger.warn(
          `REC-01: execution ${c.exec.id} reported still-running by ${resolvedBy} but exceeded the absolute fallback — recovering anyway`,
        );
        continue;
      }
      deferredIds.add(c.exec.id);
    }
    return { deferredIds, broadcastTargets };
  }

  /**
   * correctness #3 根治（阶段 ④）：按 (executionId, targetId/address) **一次性**
   * 释放广播占坑。
   *
   * SETNX 闸与回调侧共用同一键（见 `broadcastSlotReleaseKey` 头注）：先写键成功者
   * 才减 `broadcastReservedCount`，另一侧被拦。Redis 不可用 ⇒ **fail-open 照常
   * 释放**（与 `releaseBroadcastSlotOnce` 的既有取舍逐字一致：宁可少防一次，
   * 也不让槽位永久泄漏）。
   */
  private async releaseBroadcastSlotOnceById(
    executionId: string,
    targetId: string,
    address: string,
  ): Promise<void> {
    let shouldRelease = true;
    try {
      shouldRelease = await this.redisLockService.setIfAbsent(
        broadcastSlotReleaseKey(executionId, address),
        10 * 60_000,
      );
    } catch (err: unknown) {
      this.logger.warn(
        `Broadcast slot-release claim unavailable for ${executionId}/${targetId} (releasing anyway): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      shouldRelease = true;
    }
    if (!shouldRelease) {
      this.logger.debug(
        `Broadcast slot-release for ${executionId}/${targetId} already claimed (callback or an earlier sweep) — skipping`,
      );
      return;
    }
    await this.executorService.releaseBroadcastSlotById(targetId);
  }

  /**
   * correctness #3 根治（阶段 ④）：对广播行**逐目标**下发 kill，并回答
   * 「这一回合可以重试吗」。
   *
   * ## 判据（"所有目标已 kill / 已回调 / 已离线超阈值"的可执行化）
   *
   * 逐个目标下发 `kill-execution`（带目标自己的 `executorId`——ADR-017 阶段 3
   * 起地址不唯一，按地址寻路会进兄弟行的命令队列），随后**复探**：
   *
   *   · 目标行不存在（被删）        ⇒ 无处可跑 ⇒ 视为已终止；
   *   · 目标 OFFLINE               ⇒ 进程不在 ⇒ 视为已离线（不再参与复探）；
   *   · kill 后复探未上报该 id     ⇒ 已终止（**回调也会把它从
   *     `runningExecutionIds` 里摘掉**，故"已回调"天然落在这一支）。
   *
   * 只要**还有任一目标**在线且仍上报本 executionId ⇒ 返回 `false`（本轮不重试）。
   * 探测本身失败（DB 抖动 / 目标集合解析为空）⇒ 同样 `false`：无法证明已终止
   * 就不重派——与 `collectRunningLiveness` 的降级方向相反，这是**故意的**
   * （那边的降级方向是"宁可多恢复一次"，这边的代价是双跑，只能选保守侧）。
   *
   * ## 为什么复探紧跟在 kill 之后而不是等下一拍
   *
   * 本行在本函数返回前就已经被终态化（`timedOut` / `recovered` 桶的 UPDATE 在
   * 前面），**不会**再进入下一拍的候选集——没有"下一拍再评估"这条退路。因此
   * "复探仍在上报"的直接后果是**这一回合不重试**（预算作废）。这是刻意的取舍：
   * 双跑会同时写两套副作用且事后无法分辨哪一套有效，重试丢失只是"少跑一次"
   * （用户可手动重跑，且 `REC-01-broadcast-retry` 的 warn 点名了卡住的目标）。
   */
  private async killAndGateBroadcastTargets(
    exec: TaskExecution,
    targets: Array<{ id: string; address: string; status: ExecutorStatus }>,
  ): Promise<boolean> {
    for (const target of targets) {
      try {
        await this.executorService.notifyExecutorKill(
          exec.id,
          target.address,
          target.id,
        );
      } catch (err: unknown) {
        // notifyExecutorKill 内部已把异常收敛为 warn；这里再兜一层是防"未来把
        // 它改成会抛"时整批被 Promise.allSettled 吞掉、连日志都没有。
        this.logger.warn(
          `REC-01-broadcast-retry: kill notification to target ${target.id} failed for ${exec.id}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    if (targets.length === 0) {
      this.logger.warn(
        `REC-01-broadcast-retry: broadcast execution ${exec.id} declares broadcastTargetIds but none of them resolves to an existing executor row — cannot prove the fan-out stopped, so this round does NOT retry (release only)`,
      );
      return false;
    }

    const stillRunning = await this.anyBroadcastTargetStillRunning(
      exec.id,
      targets.map((t) => t.id),
    );
    if (stillRunning === null) {
      this.logger.warn(
        `REC-01-broadcast-retry: liveness re-probe failed for broadcast execution ${exec.id} — cannot prove the fan-out stopped, so this round does NOT retry (release only)`,
      );
      return false;
    }
    if (stillRunning.length > 0) {
      this.logger.warn(
        `REC-01-broadcast-retry: broadcast execution ${exec.id} still reported as running by ${stillRunning
          .slice(0, 3)
          .join(
            ", ",
          )}${stillRunning.length > 3 ? ` (+${stillRunning.length - 3})` : ""} after kill fan-out — this round does NOT retry (release only); rerun the task manually if the retry is needed`,
      );
      return false;
    }
    return true;
  }

  /**
   * kill 之后复探：返回**仍在线且仍上报该 executionId** 的目标 id。
   *
   * 返回 `null` = 探测失败（不知道 ⇒ 调用方按"无法证明已终止"处置）。
   * 与 `collectRunningLiveness` 共用同一份「ONLINE + runningExecutionIds 命中」
   * 判据（同一语义只能有一处定义，否则会漂移成"defer 说是活的、retry 说可以
   * 重跑"的自相矛盾）。
   */
  private async anyBroadcastTargetStillRunning(
    executionId: string,
    targetIds: string[],
  ): Promise<string[] | null> {
    if (targetIds.length === 0) return [];
    try {
      const rows = await this.dataSource.getRepository(Executor).find({
        where: [{ id: In(targetIds) }],
        select: {
          id: true,
          status: true,
          runningExecutionIds: true,
        },
      });
      const stillRunning: string[] = [];
      for (const row of rows) {
        if (row.status !== ExecutorStatus.ONLINE) continue;
        if (!Array.isArray(row.runningExecutionIds)) continue;
        if (!row.runningExecutionIds.includes(executionId)) continue;
        stillRunning.push(row.id);
      }
      return stillRunning;
    } catch (err: unknown) {
      this.logger.warn(
        `recoverStaleExecutions broadcast retry gate degraded: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  /**
   * P2: stale sweep 重试兑现开关（env STALE_RECOVERY_RETRY_ENABLED，默认
   * true）。仅显式 false 关闭；ConfigService 未注册/未命中（如单测环境）时
   * 按默认开启处理，保证生产默认行为与设计一致。
   */
  private staleRecoveryRetryEnabled(): boolean {
    return (
      this.configService.get<boolean>("scheduler.staleRecoveryRetryEnabled") !==
      false
    );
  }

  /**
   * correctness #4：把 `tasks.timeoutAction` 的**原始值**判成超时桶的三元动作
   * （kill / retry / warn）。**纯函数**（不读 DB、不读配置、无副作用），决策表
   * 与理由见下方决策表（`recoverStaleExecutionsBody` 的 1c 段只留一行指针，
   * 避免同一张表出现两份口径）。
   *
   * 为什么不用 `normalizeTimeoutAction`：见 `TimeoutBucketActionDecision` 的注释
   * ——归一化会把「未知」折成 `kill` 从而丢掉「未知 ⇒ 保守不重排」这一档。
   * 这里**复用**它的值域常量语义（大小写不敏感 + 两侧空白容忍），但对无法识别
   * 的输入返回 `unknown` 而不是 `kill`。
   *
   * ## 决策表（可评审决定，本切片唯一的语义权威）
   *
   * | tasks.timeoutAction | 下发 kill | 重排 retry | 观测 |
   * |---------------------|-----------|------------|------|
   * | notify_only         | ✗         | ✗          | warn（每任务一次，含 task/exec）+ `{action="notify_only"}` |
   * | kill_retry          | ✓         | ✓          | `{action="kill_retry"}` |
   * | kill（显式）        | ✓         | ✓          | `{action="kill"}` |
   * | NULL / 缺失 / 空串  | ✓         | ✓          | `{action="default"}` |
   * | 其它任何值（未知）  | ✓         | ✗          | warn（每任务一次，含原始值）+ `{action="unknown"}` |
   *
   * 观测列统一指 `autoflow_sweep_timeout_action_total{action=…}`（每 tick 每档记
   * **行数**；登记面见 metrics/runtime-metrics.ts 的 `SWEEP_TIMEOUT_ACTION_LABELS`）。
   *
   * ### 逐条理由
   *
   * ① `notify_only`：契约原文（task/timeout-policy.util.ts）是「**不向执行器
   *    下发任何终止指令**……适用『宁可跑完也别杀』的批任务」。超时桶此前对它
   *    照发 kill + 重排，等于把用户显式选择的「别杀」反转成「杀掉再跑一遍」。
   *    现在：**既不 kill 也不 retry**，只发告警（本服务没有 NotificationService
   *    注入点 ⇒ 走 `logger.warn` 定位到具体行 + `autoflow_sweep_timeout_action_total`
   *    聚合计数；计数器名与 `action` 维度闭集已登记进 metrics/runtime-metrics.ts
   *    的 RUNTIME_COUNTERS）。执行器自身的硬超时仍在，进程树照常被执行器杀掉
   *    并回调——本策略只改 admin 侧行为（契约原文一致）。
   *
   * ② `kill_retry`：契约就是「树杀 + 按既有预算 re-enqueue」，与回调侧
   *    （execution-callback.collaborator.ts 的 CORE-04 分支）同源，保持不动。
   *
   * ### 已评审口径（Lead 2026-12-02 裁决，本表为准）
   *
   * **「默认保持 kill + retry；显式 `kill` 与 `kill_retry` 同向；仅 `notify_only`
   * 与未知值不重排。」**
   *
   * ⚠️ `kill` 与 `kill_retry` 在 **sweep 侧当前同向**（都是 kill + 预算内重排）；
   * 与 `task/timeout-policy.util.ts`（「kill＝绝不重试」）及回调侧 CORE-04
   * （只有 kill_retry 才 re-enqueue）在 **policy util 侧的口径差异待独立收口**
   * ——那会改变现网默认行为（默认任务超时回收后的重试次数由 `maxRetry` 变 0）
   * 并需要发布说明，故不在本切片。
   *
   * ③ `kill`（显式值）：kill + 允许 retry（改前行为不变）。理由：它是现网契约，
   *    且 `maxRetry` 的既有语义就是"失败/超时后按预算重试"；单方面在 sweep 侧
   *    翻转会让"填 kill"与"不填"两种配置在超时回收后行为分裂。
   *
   * ④ NULL / 缺失（实体列默认，**存量任务全部是这一档**）：与 ③ 同口径——
   *    kill + 预算内重排，即**改前行为逐字节不变**（Lead 已裁决不翻转）。
   *    依据：既有 251 条里
   *    `recoverStaleExecutions broadcast recovery fan-out` 的两条用例
   *    （`timeout: 300` ⇒ 超时桶 + 任务未配 `timeoutAction`）已把该行为钉成期望。
   *    审计 §4 里「缺省 kill 也被重排」的**默认档**因此是本切片显式保留的取舍
   *    （收口它 = 独立决策 + 发布说明 + 连带改上述两条断言）。
   *
   * ⑤ 未知值（脏数据/手工改库/未来新增枚举而本 sweep 未跟进）：按 `kill`
   *    处理但**不 retry**（保守方向：宁可少一次重试，也不要让一个语义未知
   *    的策略凭空产生第二条并发执行），warn 一次并计数——未知策略必须先被
   *    人看见，而不是被静默当成 kill_retry。
   *
   * 不在本表的两个「非策略」输入：读取任务失败（`task` 缺失，如任务已被
   * 删除）不进入 kill/retry 编排（既有语义，见下方 `if (!exec || !task)`），
   * 因此也不会被本分流误判成未知值。
   *
   * ### 终态语义不变
   *
   * 无论 action 取何值，超时桶的终态与 failureReason **一律保持现状**
   * （`status=TIMEOUT` + `failureReason=TIMEOUT`，见上方 runUpdate）：策略只
   * 决定「终态之后 admin 还做什么」，不允许改写「这一行到底是什么结局」。
   */
  private resolveTimeoutBucketAction(
    raw: unknown,
  ): TimeoutBucketActionDecision {
    // ① 缺失档：实体列默认 null（迁移零回填 ⇒ 存量任务全部落在这一档）。
    //    空串按「未配置」处理，与 normalizeTimeoutAction 的口径一致。
    //    口径＝与显式 `kill` 同向（kill + 预算内重排，即改前行为逐字节不变）：
    //    既有 251 条里两条超时桶 fan-out 用例已把该行为钉成期望，翻转属于跨切片
    //    行为面变更，须连带改断言并单独评审（理由见 1c 决策表的 ④）。
    if (
      raw === undefined ||
      raw === null ||
      (typeof raw === "string" && raw.trim() === "")
    ) {
      return {
        label: "default",
        kill: true,
        retry: true,
        warn: false,
        reason:
          "timeoutAction 未配置（缺省 kill 语义）：与显式 kill 同口径——kill + 预算内重排（改前行为不变；保守化需连同既有断言一起评审）",
      };
    }

    const normalized =
      typeof raw === "string" ? raw.trim().toLowerCase() : null;

    switch (normalized) {
      // ② 契约原文：「不向执行器下发任何终止指令……适用『宁可跑完也别杀』」。
      case "notify_only":
        return {
          label: "notify_only",
          kill: false,
          retry: false,
          warn: true,
          reason:
            "notify_only：用户显式选择「宁可跑完也别杀」——不下发 kill、不重排，仅告警（执行器自身硬超时仍在，进程树由执行器侧终结）",
        };
      // ③ 契约原文：「同样树杀，但按任务既有重试预算 re-enqueue 一次」。
      case "kill_retry":
        return {
          label: "kill_retry",
          kill: true,
          retry: true,
          warn: false,
          reason: "kill_retry：树杀 + 按既有预算重排一次（契约行为，未改动）",
        };
      // ④ 显式 kill：保留改前行为（kill + 预算内重排）。与契约文字的差异是
      //    本切片的**可评审决定**，理由与收口方式见 1c 决策表的 ③。
      case "kill":
        return {
          label: "kill",
          kill: true,
          retry: true,
          warn: false,
          reason:
            "kill：保留改前行为（kill + 允许重排）；与契约「绝不重试」的差异已记入 1c 决策表，收口只需把 retry 置 false",
        };
      // ⑤ 未知值（脏数据 / 手工改库 / 未来新增枚举且本 sweep 未跟进）。
      default:
        return {
          label: "unknown",
          kill: true,
          retry: false,
          warn: true,
          reason:
            "timeoutAction 取值未知：按 kill 处理（保守：不下发额外终止语义缺失的指令集）但**不重排**——语义未知的策略不得凭空产生第二条并发执行",
        };
    }
  }

  /**
   * S3-C5: 「不得覆盖更新工作」门禁开关（env `STALE_FINALIZATION_GUARD_ENABLED`，
   * **默认开**）。
   *
   * 为什么默认开：门禁挡的是**数据丢失**（旧 run 的快照重跑一遍、覆盖新 run 的
   * 成果），默认关等于把这条缺陷留在生产里。
   *
   * 为什么必须留开关（规格给的回退）：门禁的代价是「存在更新工作的僵尸行会被
   * 推迟收尾」（见 reportDeferredFinalizations 的 warn 文案）。真出问题时，
   * 置 `STALE_FINALIZATION_GUARD_ENABLED=false` 即回到「只写收尾记录、不做门禁」
   * 的形态——记录仍在（审计链不断），只是判据不再拦任何人。
   *
   * 读法与既有先例一致（artifacts.service 的 SEC-1 开关、configuration.ts 的
   * `staleRecoveryRetryEnabled`）：优先 ConfigService（本仓惯例，运行时配置不
   * 直读 process.env），该键未在 configuration.ts 注册时 Nest 按同名环境变量
   * 兜底，因此运维置环境变量即生效、无需改代码。只有显式的否值才关闭。
   */
  private staleFinalizationGuardEnabled(): boolean {
    const raw = this.configService.get<string | boolean>(
      "STALE_FINALIZATION_GUARD_ENABLED",
    );
    if (raw === undefined || raw === null || raw === "") return true;
    if (raw === true) return true;
    if (raw === false) return false;
    return !["false", "0", "no", "off"].includes(
      String(raw).trim().toLowerCase(),
    );
  }

  /**
   * S3-C5: 为**赢得终态写入的执行**追加一条收尾协调记录（与终态同一事务）。
   *
   * 调用契约：`ids` 必须来自 `transitionToTerminal` 的 RETURNING（winner）。
   * 这条约束是「恰好一条」的全部机制——本方法自己不做任何去重读，只做一条
   * upsert（`attempt` 自增、`recoveryHistory` 追加都由 SQL 完成）。
   */
  private async recordFinalizations(
    manager: EntityManager,
    ids: string[],
    outcome: string,
  ): Promise<void> {
    if (ids.length === 0) return;
    const entry = JSON.stringify([
      {
        kind: "stale_finalization",
        outcome,
        leaseOwner: this.finalizationLeaseOwner,
        controllerBootId: this.controllerBootId,
        at: new Date().toISOString(),
      },
    ]);
    await manager.query(FINALIZATION_RECORD_SQL, [
      ids,
      this.finalizationLeaseOwner,
      new Date(Date.now() + STALE_FINALIZATION_LEASE_MS),
      this.controllerBootId,
      entry,
    ]);
  }

  /**
   * S3-C5: 事务外诊断被拒绝的行，并给其中「判据拒绝」（而非并发输家）的行留证据。
   *
   * 为什么必须区分两类：被 RETURNING 落下的行有两种——
   *   ① **并发输家**：另一个写者（回调/人工 kill）刚把它终态化。这是 winner 语义
   *      的正常结果，只记 debug，绝不写「被拒绝」的假记录；
   *   ② **判据拒绝**：本行仍在打开态，是门禁（更新 run / 被别的在跑执行占用 /
   *      活跃租约）主动放弃收尾。这一类才追加 `finalization_deferred` 证据并 warn
   *      ——运维据此定位「这条僵尸为什么没被清掉」，并走逃生门（人工 kill 或关开关）。
   *
   * 全部是条件写（只碰收尾类列、谓词含 status），且失败只会降级为日志：诊断留证
   * 是观测面，不允许把恢复动作拖红（事务已提交，此处异常只 warn）。
   */
  private async reportDeferredFinalizations(
    deferred: FinalizationDeferral[],
  ): Promise<void> {
    if (deferred.length === 0) return;
    const openStatuses = [...OPEN_EXECUTION_STATUSES];
    const byId = new Map(deferred.map((d) => [d.id, d]));
    let diagnosis: DeferredFinalizationDiagnosis[];
    try {
      diagnosis = (await this.dataSource.query(
        FINALIZATION_DEFERRAL_DIAGNOSTIC_SQL,
        [deferred.map((d) => d.id), openStatuses],
      )) as DeferredFinalizationDiagnosis[];
    } catch (err: unknown) {
      // 诊断失败不改变事实（这些行确实没被置态），但必须留痕。
      this.logger.warn(
        `REC-01/S3-C5: failed to diagnose ${deferred.length} un-finalized stale execution(s): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return;
    }

    for (const row of diagnosis) {
      const candidate = byId.get(row.id);
      const outcome = candidate?.outcome ?? "stale_recovered";
      if (isTerminalStatus(row.status as ExecutionStatus)) {
        // 并发输家：正常竞争结果，不是「被拒绝」。
        this.logger.debug(
          `REC-01/S3-C5: execution ${row.id} was finalized concurrently (status=${row.status}) — sweep no-op for this row`,
        );
        continue;
      }
      const now = Date.now();
      const leaseLive =
        !!row.leaseOwner &&
        !!row.leaseExpiresAt &&
        new Date(row.leaseExpiresAt).getTime() > now &&
        row.leaseOwner !== this.finalizationLeaseOwner;
      // 类型钉在指标字典的取值联合上（import type，零运行时依赖）：新增门禁分支
      // 而忘记在 RUNTIME_COUNTERS 登记标签，会先在编译期红。
      const reason: RuntimeStaleFinalizationDeferredReason = row.successorId
        ? "newer_execution_exists"
        : row.taskOccupied
          ? "task_occupied_by_another_run"
          : leaseLive
            ? "lease_held"
            : "unknown_guard";
      const detail =
        `REC-01/S3-C5: execution ${row.id} (bucket=${outcome}) NOT finalized — ${reason}` +
        (row.successorId
          ? `; a newer execution ${row.successorId} already exists for this task`
          : "") +
        `; row keeps status=${row.status} and no retry is enqueued` +
        ` (refusing to re-run an old snapshot over newer work). ` +
        `Escape hatches: kill/cancel the execution manually, or set STALE_FINALIZATION_GUARD_ENABLED=false`;

      let recorded = false;
      try {
        // 去重键刻意不含 `at`：同一（原因 + successor）的拒绝只留一条证据。
        const deferralKey = JSON.stringify([
          {
            kind: FINALIZATION_DEFERRED_KIND,
            reason,
            successorExecutionId: row.successorId ?? null,
          },
        ]);
        const entry = JSON.stringify([
          {
            kind: FINALIZATION_DEFERRED_KIND,
            reason,
            outcome,
            executionId: row.id,
            successorExecutionId: row.successorId ?? null,
            controllerBootId: this.controllerBootId,
            at: new Date().toISOString(),
          },
        ]);
        const result = await this.dataSource.query(
          FINALIZATION_DEFERRAL_RECORD_SQL,
          [this.controllerBootId, entry, row.id, openStatuses, deferralKey],
        );
        // TypeORM 1.x postgres：写语句经 query() 返回 [rows, affected] 元组。
        const affected = Array.isArray(result)
          ? Array.isArray(result[0])
            ? (result[1] as number)
            : (result as unknown[]).length
          : 0;
        recorded = (affected ?? 0) > 0;
      } catch (err: unknown) {
        this.logger.warn(
          `${detail}; failed to persist the deferral record: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        continue;
      }
      // 只有「新出现的拒绝状态」才 warn（同一原因+successor 每个 tick 都来，
      // 重复 warn 会把值班视角淹没——与 P2-2 misfire 静音的教训同源）。
      if (recorded) {
        // S3-C5：监控面信号。**只在证据真的新写入时 +1**，与 recoveryHistory
        // 的条数同源（同一 reason+successor 的重复拒绝不重复计数）：这样
        // `increase(...[1h]) > 0` 表达的是「这一小时里新出现了被挡住的僵尸行」，
        // 而不是「某条僵尸行还在」——后者会让告警在存量积压期间永远响着。
        // 恒 0 = 门禁没造成积压；存量积压的例行巡检见 docs/operations.md。
        recordRuntime("autoflow_stale_finalization_deferred_total", {
          reason,
        });
        this.logger.warn(detail);
      } else {
        this.logger.debug(`${detail} (deferral already recorded)`);
      }
    }
  }

  private async releaseExecutorSlot(address?: string | null): Promise<void> {
    // N-14：实现挪到 task/block-strategy-gate.ts（手动触发路径的 cover 同样
    // 需要槽位冲销），此处保留薄委托以不动全部调用点。
    //
    // R260（第 260 轮）：此处改为 **best-effort**。ADR-017 阶段 3 起 pull
    // 允许同址多行，按地址冲槽的标量子查询会抛 PG 21000
    //（cardinality_violation）；util 刻意保持这个保守失败语义（宁可不冲销，
    // 也不盲减兄弟行），但冲销只是收尾动作——绝不能让它阻断后面的 best-effort
    // kill / 新触发入队（COVER_EARLY 经 hooks.releaseSlot 调到这里，sweep
    // 的失联恢复也走这里）。错误只 warn 留证，util 本身不改。
    if (!address) return; // 零地址（WAITING/广播行）早退：无槽位可冲销，不查询也不 warn。
    try {
      await releaseExecutorSlotByAddress(this.dataSource, address);
    } catch (err: unknown) {
      this.logger.warn(
        `REC-01/COVER: failed to release executor slot for ${address}: ${
          err instanceof Error ? err.message : String(err)
        } — kill/notify proceeds (best-effort slot release)`,
      );
    }
  }

  /**
   * MUTEX-01（应用互斥组）：互斥排队唤醒。
   *
   * WAITING 执行的唤醒语义：任意同组执行在任意设备上终态释放后，排队的执行
   * 就应该被重新尝试派发。本 sweep 是**唯一唤醒机制**（刻意不做终态钩子）：
   * - 正确性：每 10s 无条件重试所有 WAITING——组占用是否真的释放由 dispatch
   *   占坑事务重新判定（竞态输家再次 WAITING，下轮 sweep 收敛），唤醒本身
   *   不做任何「占用已释放」的推断，因此不可能漏唤醒，也不需要与终态写路径
   *   （A1 终态门、多处调用点）耦合出新的通知链路；
   * - 同组短路（P3 惊群修复）：单轮内每个互斥组只唤醒**最早的一条**作为探针，
   *   其余同组候选本轮跳过。dispatch 的组满判定是逐候选一次 FOR UPDATE 占坑
   *   事务（claimExecutorSlotForExecution）——组满时同组其余候选**必然同样
   *   失败**，全量唤醒只是每 10s 白烧 take:200 个 job。探针失败会回 WAITING
   *   （MutexWaitError 路径）或离线排队（processor 互斥执行回 WAITING 路径），
   *   下轮 sweep 再试；组有容量时探针成功占用、下轮唤醒下一条，以 10s 粒度
   *   逐条排空——组级唤醒保证不变，只是把"同一判断重复 N 次"收敛为 1 次。
   *   无组（mutexGroupId=null）候选不受影响，照旧全量唤醒。
   * - 延迟：≤10s + 队列延迟，相对浏览器自动化任务的分钟级时长可忽略；
   * - 多实例：与 reload/checkMisfires 同款 isLeader 门，单 Leader 执行。
   *
   * WAITING → PENDING 用条件 UPDATE 独占唤醒权（并发/重复触发只入队一次），
   * 入队失败回滚为 WAITING（否则该执行沦为无 job 的 PENDING，10 分钟后被
   * stale sweep 误标 never_dispatched）。唤醒 job 带任务完整重试预算（等待
   * 期间 attempts 一次都没消耗，语义等同一次全新派发尝试）。
   */
  @Cron(CronExpression.EVERY_10_SECONDS)
  async wakeMutexQueuedExecutions() {
    if (!this.isLeader) return;
    // CRON-GUARD：顶层异常闸门——DB 抖动不得升级为未处理 rejection（进程退出）。
    await this.guardTick("wakeMutexQueuedExecutions", () =>
      this.wakeMutexQueuedExecutionsBody(),
    );
  }

  /** wakeMutexQueuedExecutions 的扫描体（异常由 guardTick 统一兜住）。 */
  private async wakeMutexQueuedExecutionsBody(): Promise<void> {
    // B-4（调度域审计）：分页循环——旧实现单次 take:200 无翻页，积压 > 200
    // 且最早 200 条同属满组时（组内探针翻转后很快被 dispatch 失败退回
    // WAITING，回到页首），第 201+ 条永远拿不到探针。改为 (createdAt,id)
    // keyset 游标分页：每轮游标推进到本页最后一行（无论该行翻转与否——
    // 翻转成功的行已离开 WAITING，被有意跳过的行见下方各自注释），直至取空
    // 或到达安全轮数上限（防极端情形下的死循环；上限内的未处理行交由下一
    // tick 继续，10s 粒度不丢唤醒保证）。翻页安全：翻转是条件 UPDATE 独占
    // 唤醒权（幂等），重复处理同一行不会重复入队。
    let woken = 0;
    let skippedSameGroup = 0;
    // B-11: 非 ACTIVE（PAUSED）任务的排队执行被跳过的计数
    let skippedNotActive = 0;
    // 同组短路：本次 sweep（跨所有分页轮）已唤醒过探针的互斥组。
    const probedGroups = new Set<string>();
    let cursor: { createdAt: Date; id: string } | null = null;
    for (let round = 0; round < MUTEX_WAKE_MAX_ROUNDS; round++) {
      const pageQb = this.execRepo
        .createQueryBuilder("e")
        .where("e.status = :waiting", { waiting: ExecutionStatus.WAITING })
        .orderBy("e.createdAt", "ASC")
        .addOrderBy("e.id", "ASC")
        .take(MUTEX_WAKE_PAGE_SIZE);
      if (cursor) {
        pageQb.andWhere(
          "(e.createdAt > :cursorAt OR (e.createdAt = :cursorAt AND e.id > :cursorId))",
          { cursorAt: cursor.createdAt, cursorId: cursor.id },
        );
      }
      const waiting = await pageQb.getMany();
      if (waiting.length === 0) break;

      const taskIds = [...new Set(waiting.map((e) => e.taskId))];
      // C6：任务行只用来判 ACTIVE + 取重试预算/优先级——投射到四列。`findBy`
      // 不支持 select，故改用 `find`（where 语义不变）。
      const tasks = await this.taskRepo.find({
        where: { id: In(taskIds) },
        select: TASK_MUTEX_WAKE_SELECT,
      });
      // B-11: 任务行按 id 索引——唤醒前校验任务仍为 ACTIVE（PAUSED 跳过）。
      const taskById = new Map(tasks.map((t) => [t.id, t] as const));
      const attemptsByTask = new Map(
        tasks.map((t) => [t.id, Math.max(1, t.maxRetry ?? 1)]),
      );
      const priorityByTask = new Map(
        // A4: 地图值直接换算为 BullMQ 出队优先级（DB 4=紧急 → BullMQ 1=最先
        // 出队）。任务行被并发删除时 .get() 仍回 undefined，沿用旧缺省行为。
        tasks.map((t) => [
          t.id,
          toBullPriority(normalizeTaskPriority(t.priority)),
        ]),
      );

      for (const exec of waiting) {
        // B-11（调度域审计）：PAUSED（及一切非 ACTIVE）任务的排队执行不再
        // 被唤醒派发——行保持 WAITING 不动，resume 落 ACTIVE 后由下一轮
        // sweep 正常唤醒（resume 语义衔接）。任务行缺席（并发删除/软删）
        // 维持旧行为照常唤醒：dispatch 阶段按 "Task not found" 收敛为
        // FAILED，避免行永久悬挂。
        const taskRow = taskById.get(exec.taskId);
        if (taskRow && taskRow.status !== TaskStatus.ACTIVE) {
          skippedNotActive += 1;
          continue;
        }
        // 同组短路：本次 sweep 已唤醒过探针的互斥组（组 id → 已探）。
        if (exec.mutexGroupId) {
          if (probedGroups.has(exec.mutexGroupId)) {
            skippedSameGroup += 1;
            continue;
          }
          probedGroups.add(exec.mutexGroupId);
        }
        // 条件翻转独占唤醒权：同一执行不会被重复入队（sweep 重叠 / 与用户
        // kill 竞态时，kill 赢家先把行终态化，本 UPDATE affected=0 跳过）。
        // errorMessage（排队原因）一并清空——后续失败由各自路径写自己的原因。
        const flipped = await this.execRepo
          .createQueryBuilder()
          .update(TaskExecution)
          .set({ status: ExecutionStatus.PENDING, errorMessage: null })
          .where("id = :id AND status = :waiting", {
            id: exec.id,
            waiting: ExecutionStatus.WAITING,
          })
          .execute();
        if (!flipped.affected) continue;
        try {
          await this.queue.add(
            "execute",
            { executionId: exec.id },
            {
              attempts: attemptsByTask.get(exec.taskId) ?? 1,
              priority: priorityByTask.get(exec.taskId),
            },
          );
          woken += 1;
        } catch (err: unknown) {
          // 回滚为 WAITING：保住「排队等唤醒」的状态，下轮 sweep 再试。
          await this.execRepo
            .createQueryBuilder()
            .update(TaskExecution)
            .set({ status: ExecutionStatus.WAITING })
            .where("id = :id AND status = :pending", {
              id: exec.id,
              pending: ExecutionStatus.PENDING,
            })
            .execute();
          this.logger.warn(
            `MUTEX-01: wake re-enqueue failed for execution ${exec.id}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }

      // 游标推进到本页最后一行；本页不足页大小 = 已无更多 WAITING，收工。
      const lastRow = waiting[waiting.length - 1];
      cursor = { createdAt: lastRow.createdAt, id: lastRow.id };
      if (waiting.length < MUTEX_WAKE_PAGE_SIZE) break;
    }
    if (woken > 0 || skippedSameGroup > 0 || skippedNotActive > 0) {
      this.logger.log(
        `MUTEX-01: woke ${woken} mutex-queued execution(s) for re-dispatch` +
          (skippedSameGroup > 0
            ? ` (skipped ${skippedSameGroup} same-group candidate(s) this sweep — group probe already in flight)`
            : "") +
          (skippedNotActive > 0
            ? ` (skipped ${skippedNotActive} candidate(s) of non-active tasks — B-11)`
            : ""),
      );
    }
  }

  /**
   * CRON-GUARD（审计 P2，2026-10-17）：定时回调的**顶层**异常闸门。
   *
   * 缺陷现场：四个 `@Cron` 方法（checkMisfires / recoverStaleExecutions /
   * wakeMutexQueuedExecutions / reload）都是直接 `async` 体，体内任何一次
   * 未捕获的 DB 异常（连接池抖动、语句超时、序列化冲突重试耗尽）都会变成
   * **未处理的 Promise rejection**。@nestjs/schedule 的 cron 回调不 await
   * 返回的 Promise，于是：
   *   · Node 20 默认 `--unhandled-rejections=throw` → 进程直接退出；
   *   · 即使被宿主兜住，该轮 tick 也静默丢失、无日志可循。
   * 一次短暂的数据库抖动就能把整个 admin-api 打挂（所有 API 一起 503），
   * 而正确的处置只是「记日志 + 下一轮重试」。
   *
   * rt-5（2026-10-29 第 3 轮）：**异常闸的实现在 `common/utils/cron-guard.util.ts`
   * 的 `guardedCron`，本方法只保留重入闸**。此前这里自带一份 try/catch，全仓
   * 于是有第二处「异常该不该上抛」的判据；抽出公共 util 后 auth / audit /
   * executor ×2 / app-deployment 五个站点共用同一实现，
   * `scripts/check-cron-guard.mjs` 也只剩一个判据词。
   *
   * 仍然刻意**不重试本轮**：这些 tick 全是幂等扫描，下一轮 5s/10s/1min/2min
   * 后重跑比在本轮内紧循环重试更安全（不放大 DB 压力）。
   */
  private async guardTick(
    name: string,
    body: () => Promise<void>,
  ): Promise<boolean> {
    // R126-A1（重入闸）：上面说的「cron 回调不 await 返回的 Promise」还有另一面
    // ——扫描体跑得比周期长时，下一拍的实例必然**与上一拍并发**。异常有 catch
    // 兜住，重叠此前完全没人管：
    //   · 万级 active 表上并发跑 2 份 keyset 全表扫描（DB 压力 ×2，且可能叠加
    //     到 3 份、4 份，没有上界）；
    //   · 两份 reload 并发推进 reloadTickCount → F-1 对账轮次漂移；
    //   · 两份 reload 都把同一批任务判为「未注册」→ 后一份 scheduleOne 先 stop
    //     再重排刚注册的定时器，node-cron 相位被重置，短周期 cron 丢一拍。
    // 丢弃重叠轮是安全的：四个 tick 都是幂等扫描，下一拍自然接上（与异常路径
    // 的处理一致），不会漏掉终态收敛——最坏只是延后一个周期。
    // 返回值语义：true = 本轮真的跑了扫描体（调用方据此决定是否记 tick 指标）。
    if (this.inFlightTicks.has(name)) {
      this.logger.warn(
        `Scheduler tick "${name}" is still in flight — overlapping invocation skipped`,
      );
      return false;
    }
    this.inFlightTicks.add(name);
    try {
      // 异常闸在 guardedCron 内（warn + 不上抛）。失败轮同样返回 true：那一拍
      // **确实消耗了扫描资源**，按「跑了」记账才不会让 tick 数与真实扫描次数
      // 脱钩（异常轮次以 scheduler.<name> 的 warn 单独可见）。
      await guardedCron(`scheduler.${name}`, this.logger, body);
      return true;
    } finally {
      this.inFlightTicks.delete(name);
    }
  }

  /**
   * N5: stale 扫描的初始窗口 = min(所有 active 任务中最短的
   * max(2×timeout, 60s) 阈值, 1h 兜底)。timeout=0（不限时）任务不参与收缩，
   * 仍由 1h 兜底覆盖；没有任何短 timeout 任务时窗口保持 1h，扫描开销不变。
   * 轻量查询仅取 id/timeout 两列。
   */
  private async staleScanWindowMs(): Promise<number> {
    // E-P1-R1: 窗口只需所有 active 任务中的最短阈值。staleThresholdMs(timeout)
    // = max(timeout*2,60)*1000 对 timeout 单调非降，故取 timeout>0 中 timeout
    // 最小的一行（ORDER BY timeout ASC LIMIT 1）即可——这正面满足旧注释「不能
    // take 截断否则漏掉最短 timeout」的约束：我们要的就是最短那一个，不再把
    // 全表 id/timeout 拉进内存。timeout=0（不限时）不参与收缩，仍由 1h 兜底覆盖。
    const shortest = await this.taskRepo.findOne({
      where: { status: TaskStatus.ACTIVE, timeout: MoreThan(0) },
      select: { id: true, timeout: true },
      order: { timeout: "ASC" },
    });
    if (!shortest || !shortest.timeout || shortest.timeout <= 0) {
      return STALE_SCAN_FALLBACK_MS;
    }
    const shortestMs = staleThresholdMs(shortest.timeout);
    // 上限仍为 1h 兜底：超长 timeout 任务的行会被扫描到但被逐行阈值过滤
    return Math.min(shortestMs, STALE_SCAN_FALLBACK_MS);
  }

  /** Re-scan active tasks every minute and register any unscheduled tasks */
  @Cron(CronExpression.EVERY_MINUTE)
  async reload() {
    // TASK-006: 扫描型 tick 仅 Leader 执行（非 Leader 节点不注册任何定时器）
    if (!this.isLeader) {
      this.logger.debug("reload skipped: not the scheduler leader");
      return;
    }
    // CRON-GUARD：顶层异常闸门——DB 抖动不得升级为未处理 rejection（进程退出）。
    // 计时/指标仍包住扫描体本身（recordTick 在 finally 里，异常路径同样记账）。
    const tickStart = Date.now();
    let ran = false;
    try {
      ran = await this.guardTick("reload", () => this.reloadActiveTasks());
    } finally {
      // R126-A1: 被重入闸丢弃的重叠轮不计入 tick 指标（否则 tick 数与真实
      // 扫描次数脱钩，tick 时延分位数被一堆 0ms 的空转污染）。
      if (ran) this.schedulerMetrics.recordTick(Date.now() - tickStart);
    }
  }

  /** reload 的实际扫描体（抽出以便 tick 计时只包住扫描工作本身） */
  private async reloadActiveTasks(): Promise<void> {
    // F-1（HA 审计）：每 N 轮（scheduler.reconcileEvery，默认 5）做一次注册
    // 指纹对账。非对账轮保持 id-only 轻扫描；对账轮只是把**既有** keyset
    // 扫描的 select 加宽 4 个触发配置列——不新增 DB 查询次数，指纹构建与
    // 比对纯内存，漂移者的重排每轮至多一次（In 一批取整行后逐个 scheduleOne）。
    const reconcileEvery = this.resolveReconcileEvery();
    const reconcileRound =
      reconcileEvery > 0 && ++this.reloadTickCount % reconcileEvery === 0;
    const dbFingerprints = reconcileRound ? new Map<string, string>() : null;
    // O-4 修正：活跃集合的 id-only 扫描**仍必须收齐全部 active id**——一旦截断，
    // 超过上限的已注册任务会因不在 activeIds 里被下方的清理循环误 stop，调度静默
    // 丢失。E-P1-R1：把单次无界 find 改为按 id 升序 keyset 分页循环拉全量——
    // 语义上与旧版等价（仍收齐全部 id），只是每批有界、用主键范围扫描，避免万级
    // active 单次大结果集。完整行只对「尚未注册的新任务」按 id 定向补拉。
    const activeIds: string[] = [];
    let idCursor = "";
    for (;;) {
      // id 是 uuid 列，idCursor 为空串时绝不能拼 `id > ''`（PG 报 invalid input syntax for type uuid）
      const where: Record<string, unknown> = { status: TaskStatus.ACTIVE };
      if (idCursor) where.id = MoreThan(idCursor);
      const rows = await this.taskRepo.find({
        where,
        select: dbFingerprints
          ? {
              id: true,
              triggerType: true,
              cronExpression: true,
              fixedRate: true,
              timezone: true,
            }
          : { id: true },
        order: { id: "ASC" },
        take: ACTIVE_TASK_PAGE_SIZE,
      });
      if (rows.length === 0) break;
      for (const row of rows) {
        activeIds.push(row.id);
        // F-1: 对账轮顺手构建 DB 侧指纹（同一批行，无额外查询）。
        dbFingerprints?.set(row.id, taskTriggerFingerprint(row));
      }
      if (rows.length < ACTIVE_TASK_PAGE_SIZE) break;
      idCursor = rows[rows.length - 1].id;
    }
    const activeSet = new Set(activeIds);

    // BUG-01: Stop and clean up timers for tasks that are no longer active
    // This prevents memory leaks from accumulating inactive task references
    for (const id of this.timers.keys()) {
      if (!activeSet.has(id)) this.stop(id);
    }
    for (const id of this.cronTasks.keys()) {
      if (!activeSet.has(id)) this.stop(id);
    }

    // BUG-01: Clean up running tasks map for tasks that are no longer active
    for (const id of this.runningTasks.keys()) {
      if (!activeSet.has(id)) this.runningTasks.delete(id);
    }

    const missingIds = activeIds.filter(
      (id) => !this.timers.has(id) && !this.cronTasks.has(id),
    );
    if (missingIds.length === 0) {
      // F-1: 无缺失注册时也要走对账轮（漂移的恰恰是「已注册但配置已改」的任务）。
      if (dbFingerprints) {
        await this.reconcileTriggerFingerprints(dbFingerprints);
      }
      return;
    }
    const tasks = await this.taskRepo.find({
      where: { id: In(missingIds) },
    });
    for (const task of tasks) {
      await this.scheduleOne(task);
    }
    // F-1: 对账轮——本 tick 刚补注册的任务指纹已在 scheduleOne 里同步到
    // DB 值，比对天然通过；比对只可能命中「DB 配置已改而本地注册是旧的」。
    if (dbFingerprints) {
      await this.reconcileTriggerFingerprints(dbFingerprints);
    }
  }

  /**
   * F-1（HA 审计）：注册指纹对账。DB 侧指纹（reloadActiveTasks 对账轮随 id
   * 扫描构建）与本地注册指纹逐任务比对，漂移者逐个 scheduleOne 重排
   * （scheduleOne 内部先 stop 旧注册再按新配置注册）。
   *
   * 跳过规则：
   * - 本地未注册（timers/cronTasks 均无）的任务不进对账——它们归 missingIds
   *   路径补注册（注册失败如非法 cron 的，下一轮 reload 仍走 missing 重试）；
   * - 指纹比对在内存完成，漂移者的整行重取按 In 一批（每轮对账至多一次）。
   *
   * 边界：对账只发生在 Leader（reloadActiveTasks 的唯一调用方 reload 有
   * isLeader 门）；scheduleOne 内部的 isLeader 门沿用现有逻辑——与对账
   * 之间 demote 的竞态下 scheduleOne 会自跳过，新 Leader 的 reload 会重建。
   */
  private async reconcileTriggerFingerprints(
    dbFingerprints: Map<string, string>,
  ): Promise<void> {
    const drifted: string[] = [];
    for (const [id, fp] of dbFingerprints) {
      if (!this.timers.has(id) && !this.cronTasks.has(id)) continue;
      if (this.registeredFingerprints.get(id) !== fp) drifted.push(id);
    }
    if (drifted.length === 0) return;
    this.logger.log(
      `Trigger fingerprint reconciliation: ${drifted.length} task(s) drifted from the local registry — re-scheduling`,
    );
    const driftedTasks = await this.taskRepo.find({
      where: { id: In(drifted) },
    });
    for (const task of driftedTasks) {
      await this.scheduleOne(task);
    }
  }

  /**
   * F-1: 对账周期 N 的解析（scheduler.reconcileEvery，env
   * SCHEDULER_RECONCILE_EVERY，默认 5）。非法/缺省回退默认值——对账是
   * 自愈路径，配置坏了宁可多做也不能关掉（0/负数/非整数一律回退）。
   */
  private resolveReconcileEvery(): number {
    const raw = this.configService.get<number>("scheduler.reconcileEvery");
    return typeof raw === "number" && Number.isInteger(raw) && raw > 0
      ? raw
      : SCHEDULER_RECONCILE_EVERY;
  }

  async enqueue(
    task: Task,
    triggerType: string,
    /** CORE-06：定时器计划触发的时刻（Date.now()），用于 fire→入队延迟分布 */
    fireTime?: number,
    /**
     * C6：**同一触发拍**刚读到的任务行（`TASK_FIRE_SELECT` 投影），由定时器
     * 回调下沉传入，充当 N8 的「触发时重读」。
     *
     * 为什么允许传：修前每次 cron/fixed_rate 触发读同一行**两次**（回调一次、
     * 这里再读一次），两次都是整行水合。回调那次读取的谓词
     * （`id + status = ACTIVE`）与本方法内部的谓词**逐字相同**，且回调在读取
     * 前后已有代际闸（demote 放弃）与 re-entry 闸，因此把它的结果下沉不改变
     * 任何判定语义，只省掉一次重复 I/O。
     *
     * 约束：
     * - 传入时仍**显式复查** `status === ACTIVE`（下方），N8 的「不得按陈旧
     *   快照派发」保证不因参数化而消失；
     * - 调用方必须传**本拍刚读到**的行，且必须来自带 ACTIVE 谓词的查询——
     *   扫描循环（misfire 补偿）刻意**不传**：那时行是分页快照，补偿前必须
     *   按主键重读，由本方法自己查。
     */
    freshTask?: Task,
  ) {
    // FEAT-06: 任务级维护窗口——命中即跳过（不 claim 去重锁、不建
    // executions 行、不推进 lastTriggerTime），窗口关闭后的下一个调度点
    // 正常触发。检查放在去重锁之前：被窗口抑制的触发不应消耗本周期的
    // 去重窗口。范围取舍：仅约束调度入队路径（cron/fixed_rate/misfire
    // 补偿）；手动/API 触发与依赖扇出走 TaskService.trigger，不受窗口
    // 约束（发布窗口内人工补跑是预期操作）。可观测性：metrics 的
    // triggersSkippedMaintenance + 本日志，executions 不建行（窗口内
    // 每个触发点都会跳过，建行会淹没执行记录）。
    // 时区：窗口 cron 与调度主 cron 同一语义——按任务自身 timezone 的分区
    // 壁钟评估（P2 修复：此前按服务器本地时区评估，UTC 容器下窗口错位数
    // 小时）。未配置/空串/存量非法值由 util 内部降级服务端本地时区（非法值
    // 的写面拦截见 timezone.constraint.ts）。
    const activeWindow = findActiveMaintenanceWindow(
      task.maintenanceWindows,
      undefined,
      task.timezone?.trim() || undefined,
    );
    if (activeWindow) {
      this.logger.log(
        `Task "${task.name}" trigger skipped: inside maintenance window ` +
          `(start=${activeWindow.start}, end=${activeWindow.end}` +
          `${activeWindow.description ? `, ${activeWindow.description}` : ""})`,
      );
      this.schedulerMetrics.recordTriggerSkippedMaintenance();
      return null;
    }
    // N6: the dedup window is derived from the trigger period, NOT the task
    // timeout (the old max(timeout, interval) TTL silently suppressed
    // short-period tasks down to the task timeout). See computeTriggerDedupTtlMs.
    const lockTTL = computeTriggerDedupTtlMs(task);

    // R126-A1（去重权威单一化）：触发去重的**唯一权威是 DB 条件 claim**
    // （claimTaskTrigger 的条件 UPDATE）。Redis 锁 task:trigger:* 降级为
    // 「先手快筛」——它能在不写库的情况下挡掉绝大多数跨实例重复，但不能
    // 单独充任去重。
    //
    // 缺陷现场（旧写法）：只有 acquireLock **抛错**时才走 DB claim，Redis
    // 正常时入队完全不读 lastTriggerTime。于是「部分 Redis 故障」（连接池
    // 耗尽 / 单次超时，而不是整个 Redis 挂掉）会同时激活两条互不相认的
    // 权威：实例 A 超时 → DB claim 推进 lastTriggerTime → 入队；实例 B
    // Redis 正常 → 拿到 task:trigger:<id>（A 从未持有过它）→ 同一去重窗口
    // 内再派一次。跨实例去重实际由「谁先拿到 Redis 锁」单点决定，DB 侧的
    // CAS 只在 Redis 全挂时生效——两条路径不同源就是没有权威。
    //
    // 现在无论 Redis 是否可用，入队前都必须赢得同一条条件 UPDATE：Redis
    // 锁只是快筛，DB claim 是判决。写入次数不增加（原先入队成功后本来就有
    // 一次无条件 UPDATE lastTriggerTime，现由 claim 取代）。
    let lock: Lock | null = null;
    let redisUnavailable = false;
    try {
      // R4-P0: renew:false — this lock is never released (see finally): its
      // TTL IS the cross-instance dedup window. A renewing watchdog would
      // keep it alive forever, so each scheduled task would only ever fire
      // once per process lifetime.
      lock = await this.redisLockService.acquireLock(
        `task:trigger:${task.id}`,
        lockTTL,
        { renew: false },
      );
    } catch (err: unknown) {
      // TASK-006 降级路径：Redis 不可用时不能因此丢掉调度——快筛失效，
      // 交由下方统一的 DB 条件 claim 独自裁决。
      redisUnavailable = true;
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Redis trigger lock unavailable for "${task.name}" (${message}); falling back to the DB conditional claim`,
      );
    }
    if (!lock && !redisUnavailable) {
      this.logger.debug(
        `Task "${task.name}" recently triggered by another instance, skip`,
      );
      this.schedulerMetrics.recordTriggerSkippedLockHeld();
      return null;
    }

    try {
      // N8: re-fetch task state to avoid acting on a stale trigger snapshot
      // (a paused/deleted task must not be enqueued).
      //
      // C6：这次读取同时是**派发载荷的唯一来源**——扫描/入队调用方可能只持有
      // 判定列投影（misfire 补偿的分页快照），载荷列（params/版本/预算/优先级/
      // blockStrategy/applicationId）在这里按 id 单行取；投影排除了
      // glueSource/runbook（脚本正文派发不需要，processor 按 executionId 重读）。
      // 定时器回调已在本拍读过同一行时走 freshTask（见参数文档），此时零查询。
      const taskRecord =
        freshTask ??
        (await this.taskRepo.findOne({
          where: { id: task.id, status: TaskStatus.ACTIVE },
          select: TASK_DISPATCH_SELECT,
        }));
      // freshTask 来自带 `status = ACTIVE` 谓词的读取，这里再显式复查一次：
      // 参数化不得削弱 N8 的「按主键复核 + 必须 ACTIVE」保证。
      if (!taskRecord || taskRecord.status !== TaskStatus.ACTIVE) {
        this.logger.debug(`Task "${task.name}" is no longer active, skip`);
        this.schedulerMetrics.recordTriggerSkippedInactive();
        return null;
      }

      // C4-c（D-11）：cron/fixed_rate/misfire 是独立于 TaskService.trigger 的
      // 派发入口，必须在这里补同一道 pinned personal-node owner 闸。放在
      // claimTaskTrigger / blockStrategy 之前：被拒的拍不消耗去重窗口、
      // 不建执行行、不入队、不 kill 任何在跑执行。
      try {
        await assertPinnedNodeOwner(
          taskRecord,
          this.dataSource,
          this.audit,
          this.logger,
        );
      } catch (err: unknown) {
        if (
          (err as { errorCode?: unknown } | null)?.errorCode ===
          "PERSONAL_NODE_TASK_FORBIDDEN"
        ) {
          this.logger.warn(
            `Task "${task.name}" (${task.id}) trigger skipped: pinned executor ` +
              `${taskRecord.executorId ?? "-"} belongs to another user's personal node`,
          );
          return null;
        }
        throw err;
      }

      // R126-A1: 与 Redis 是否可用无关的**唯一**去重判决。放在 blockStrategy
      // 闸门之前是刻意的：闸门会做 kill/覆盖等**副作用**（COVER_EARLY 会杀掉
      // 在跑执行），若先过闸门再输掉 claim，就会出现「杀了人家却没派新的」。
      // 领取窗口与 Redis 锁 TTL 同源（lockTTL），两者语义保持一致。
      const claimed = await this.claimTaskTrigger(task, lockTTL);
      if (!claimed) {
        this.logger.debug(
          `Task "${task.name}" trigger already claimed inside the dedup window (db claim), skip`,
        );
        this.schedulerMetrics.recordTriggerSkippedDbClaim();
        return null;
      }

      // N-14：blockStrategy 闸门抽到共享 util（task/block-strategy-gate.ts），
      // 手动/API/依赖触发（TaskService.trigger）与调度路径同规则。比较维度=
      // 「任务+参数」：仅同参在跑/排队才覆盖/丢弃，异参放行并发（发货程序按
      // 订单传参场景）。调度触发恒用 task.params——对本路径行为不变（历史
      // 执行行的 params 同源）。
      // MUTEX-01 语义保留：WAITING（互斥/部署约束排队）计入「前一轮还没跑
      // 完」；PENDING 刻意不计入（BullMQ backlog 是常态，计入会改变既有
      // 语义）。与互斥组正交：闸门管触发层重复工作，互斥组管执行层串行。
      const gateOutcome = await applyBlockStrategyGate(
        taskRecord,
        taskRecord.params,
        this.execRepo,
        {
          warn: (message) => this.logger.warn(message),
          releaseSlot: (address) => this.releaseExecutorSlot(address),
          notifyKill: (executionId, address, executorId) =>
            // P2-3: 透传被覆盖行的行身份（pull 同址多行时按行寻路 kill）。
            this.executorService.notifyExecutorKill(
              executionId,
              address,
              executorId,
            ),
          onDiscardSkip: () =>
            this.schedulerMetrics.recordTriggerSkippedBlockStrategy(),
        },
      );
      if (gateOutcome === "skip") return null;

      // C6：执行行的载荷列一律取 `taskRecord`（派发投影 / 本拍刚读到的行），
      // 不取调用方手里的快照——扫描路径的快照只带判定列，读 `task.params`
      // 会得到 undefined（执行行 params 静默变 null）。
      const exec = await this.execRepo.save(
        this.execRepo.create({
          taskId: task.id,
          taskName: taskRecord.name,
          status: ExecutionStatus.PENDING,
          params: taskRecord.params,
          triggerType,
          // ADR-048：调度触发的来源谱系（source=schedule、client=internal、
          // 服务端生成 correlationId；无父执行）。
          ...buildScheduleExecutionTriggerColumns((message) =>
            this.logger.warn(message),
          ),
          taskVersion: taskRecord.currentVersion,
          // MUTEX-01：互斥组快照（task→application 一次主键查询；任务未挂
          // 应用/应用未挂组时为 null，零额外查询）。
          mutexGroupId: await resolveTaskMutexGroupId(
            this.dataSource,
            taskRecord,
          ),
          // OBS-01: 追踪开启时由入队侧生成 trace 根（NULL=追踪未开启）。
          traceId: this.newExecutionTraceId(),
        }),
      );

      const queueOptions = {
        attempts: Math.max(1, taskRecord.maxRetry ?? 1),
        backoff:
          taskRecord.retryDelay > 0
            ? {
                type: "exponential" as const,
                // CORE-02: 首次尝试即预乘指数基座并加 ±20% 抖动，摊开同周期
                // 失败任务的重试时刻（thundering herd）。
                delay: jitteredRetryDelayMs(taskRecord.retryDelay, 1),
              }
            : undefined,
        // N2: DB 里 priority 是 PG 字符串枚举，TypeORM 读回 'normal' 等
        // label——原样传给 BullMQ 会被 lua 校验拒绝（"Priority should not
        // be float"），导致所有调度触发入队失败。入队边界强制归一化为数字。
        // A4: 归一化后再做方向换算——BullMQ 数值越小越先出队，DB 4=紧急
        // 必须映射为 BullMQ 1，否则紧急任务反而排最后。
        priority: toBullPriority(normalizeTaskPriority(taskRecord.priority)),
      };
      try {
        // R-29（DEEP_REVIEW 0ef3bbe）: 入队载荷瘦身——只传 executionId。
        // 旧实现把整行 task entity（含 params/secrets 密文）序列化进 Redis，
        // 但 processor 统一从 DB 按 executionId 重读 task（task.processor.ts
        // 仅解构 job.data.executionId），载荷里的 task 是死重量且把密文驻留
        // Redis 数据面。trigger/rollback 入队本就只传 { executionId }，此处对齐。
        await this.queue.add("execute", { executionId: exec.id }, queueOptions);
      } catch (err: unknown) {
        // P1: compensate the committed PENDING row so it cannot hang forever
        const message = err instanceof Error ? err.message : String(err);
        await this.execRepo.update(exec.id, {
          status: ExecutionStatus.FAILED,
          endTime: new Date(),
          errorMessage: `Failed to enqueue execution: ${message}`,
          // F-3（调度域审计）: 补偿行从未进入队列派发（queue.add 抛错），
          // 与同 sweep 的 PENDING 桶（P0-8 决策）统一写 NEVER_DISPATCHED
          // ——此前写泛化 UNKNOWN，用户被「未知原因」引向根本不存在的执行日志。
          failureReason: ExecutionFailureReason.NEVER_DISPATCHED,
        });
        this.logger.error(`Failed to enqueue execution ${exec.id}: ${message}`);
        // R4-§5.5: 已创建 PENDING 行但入队失败（含补偿路径）计为触发失败
        this.schedulerMetrics.recordTriggerFailed();
        return null;
      }
      // P1: lastTriggerTime 供 checkMisfires() 使用（该列历史上从未被写，
      // 使 misfire 补偿成为死代码）。R126-A1: 该列现由上面的 claimTaskTrigger
      // 在**领取触发时原子写入**，这里不再重复无条件 UPDATE——一来省一次写，
      // 二来入队延迟（queue.add 可能几百 ms）不再污染去重窗口的起点，避免
      // 「上一次的 lastTriggerTime 落到下一个窗口内」把合法的一拍压掉。
      // R4-§5.5: 触发成功（claim 赢家且执行已入队）
      this.schedulerMetrics.recordTriggerClaimed();
      // CORE-06：定时触发的 fire→入队延迟（手动触发无计划时刻，不记录）
      if (fireTime != null) {
        this.schedulerMetrics.recordTriggerLatency(Date.now() - fireTime);
      }
      // OBS-01: 调度入队 span（traceId 来自刚落库的执行行；null=no-op）
      this.tracing?.startSpan(exec.traceId, "scheduler.enqueue", {
        executionId: exec.id,
        triggerType,
      })?.();
      return exec;
    } finally {
      // P1: deliberately do NOT release the dedup lock — its TTL is the
      // dedup window across instances. Releasing it milliseconds after
      // acquisition made it useless against clock skew between instances.
    }
  }

  /**
   * TASK-006 / R126-A1: DB 层原子触发 claim——**每条入队路径的唯一去重判决**。
   * 条件 UPDATE：仅当任务仍为 ACTIVE 且上一触发窗口（与 Redis 锁 TTL 同窗）
   * 之外未被领取过时，本实例才能推进 lastTriggerTime 并获得触发权；
   * affected=0 表示另一实例（或旧 Leader 残余定时器、或另一条触发路径）已
   * 领取，跳过本次触发。
   *
   * R126-A1 之前它只作为「Redis 抛错时的兜底」被调用，于是 Redis 健康的那条
   * 路径完全不读 lastTriggerTime——两条路径不同源，部分 Redis 故障时同一窗口
   * 会派两次。现在它与 Redis 锁的可用性无关：Redis 锁是快筛，本方法是判决。
   * 语义仍与 Redis 锁的"不释放、靠 TTL 去重"保持一致（窗口同源）。
   */
  private async claimTaskTrigger(
    task: Task,
    lockTtlMs: number,
  ): Promise<boolean> {
    const windowStart = new Date(Date.now() - lockTtlMs);
    const result = await this.taskRepo
      .createQueryBuilder()
      .update(Task)
      .set({ lastTriggerTime: new Date() })
      .where(
        '"id" = :id AND "status" = :status AND ("lastTriggerTime" IS NULL OR "lastTriggerTime" < :windowStart)',
        {
          id: task.id,
          status: TaskStatus.ACTIVE,
          windowStart,
        },
      )
      .execute();
    return (result?.affected ?? 0) > 0;
  }

  /**
   * A6b：**这一拍是否已被人工提前触发登记消耗**？若是 ⇒ 原子「用掉」它
   * （跳过一次 + 清除登记）。
   *
   * ## 为什么是**一条**原子条件 UPDATE（而不是「先读后写」）
   *
   * 判定与清除必须是一个原子动作：
   *   · 判定（读 `consumedFirePointAt`）与清除（写 NULL）分离 ⇒ 两个实例
   *     同时读到「已登记」⇒ **都跳过一次** ⇒ 这一拍被跳了两次（漏跑一拍）；
   *   · 反过来，先清后判 ⇒ 第二个实例读到 NULL ⇒ 照常触发 ⇒ 这一拍被跑。
   * ⇒ 用**条件 UPDATE**（`WHERE "consumedFirePointAt" = :firePoint`）把
   * 「判定 + 清除」压成一次写：affected=1 ⇒ 我用掉了它（跳过）；affected=0
   * ⇒ 不是这一拍 / 已被别人用掉（照常触发）。这与 `claimTaskTrigger` /
   * `claimDependencyTrigger` 是**同款**范式。
   *
   * ## 多实例语义
   *
   * 判定只在 **cron Leader 侧**发生（`scheduleOne` 的 `isLeader` 早退保证
   * 只有 Leader 注册定时器），且**不依赖进程内状态**（登记落在 DB 列上）
   * ⇒ 重启后登记仍有效；跨实例也不会重复跳过。
   *
   * @param task 当前任务行（来自触发时刻的 findOne）
   * @param firePoint 这一拍的落点时刻（node-cron 的 `ctx.date`）
   * @returns true = 这一拍被登记消耗 ⇒ 应跳过（登记已同时被清除）
   */
  private async consumeFirePointIfRegistered(
    task: Task,
    firePoint: Date,
  ): Promise<boolean> {
    // 未登记 ⇒ 零写入路径（绝大多数拍走这里）。
    if (!task.consumedFirePointAt) return false;
    const registered = task.consumedFirePointAt.getTime();
    // 不相等 ⇒ 登记的是**别的**落点（要么已过、要么还没到）⇒ 本拍照常触发。
    // 用等值而非「范围」比较：登记的落点与到点的落点是**同一个 cron 表达式
    // 算出的同一个分钟值**，等值是精确语义（范围比较会把「上一拍」误判成
    // 「这一拍」）。
    if (registered !== firePoint.getTime()) return false;
    const result = await this.taskRepo
      .createQueryBuilder()
      .update(Task)
      .set({ consumedFirePointAt: null })
      .where('"id" = :id AND "consumedFirePointAt" = :firePoint', {
        id: task.id,
        firePoint,
      })
      .execute();
    return (result?.affected ?? 0) > 0;
  }

  /**
   * OBS-01: 追踪开启时为新建执行生成 trace 根并返回 traceId（落库）。
   * disabled 恒返回 null——零行为变化。
   */
  private newExecutionTraceId(): string | null {
    const traceparent = this.tracing?.startTrace() ?? null;
    return this.tracing?.extractContext(traceparent) ?? null;
  }

  /** Stop and remove all schedules for the given task */
  stop(taskId: string) {
    const timer = this.timers.get(taskId);
    if (timer) {
      clearInterval(timer);
      this.timers.delete(taskId);
    }

    const cronTask = this.cronTasks.get(taskId);
    if (cronTask) {
      cronTask.stop();
      this.cronTasks.delete(taskId);
    }

    this.runningTasks.delete(taskId);
    // F-1: 注册指纹随注册本体一并清理（保持「timers/cronTasks 有 ⇒ 指纹有」
    // 的不变式，防 inactive 任务在指纹表残留泄漏）。
    this.registeredFingerprints.delete(taskId);
  }

  /** Register scheduling for a single task; call after TaskService update to avoid waiting for the next reload */
  async scheduleOne(task: Task) {
    // TASK-003/TASK-006: 注册路径统一在 Leader 保护下执行。非 Leader 节点
    // 不注册定时器（改动由 Leader 的分钟级 reload 收编）；跨进程重复注册
    // 由 enqueue 的 Redis 锁 + DB claim 兜底。
    if (!this.isLeader) {
      this.logger.debug(
        `scheduleOne("${task.name}") skipped: not the scheduler leader`,
      );
      return;
    }
    if (this.schedulingTasks.has(task.id)) return;
    this.schedulingTasks.add(task.id);
    try {
      this.stop(task.id);
      // F-1: 记录本次注册依据的触发配置指纹（对账轮据此与 DB 侧比对）。
      // 放在 stop 之后（stop 会清指纹）且与注册本体同步——即使后续因非法
      // cron 等原因未注册成功，指纹也只是「无注册的孤儿」，对账轮按
      // 「本地未注册」跳过，missingIds 路径下一轮会重试注册。
      this.registeredFingerprints.set(task.id, taskTriggerFingerprint(task));

      // FIX-1.3: active 任务缺触发配置的日志面暴露——写面配对校验
      // （task.service.assertTriggerConfigConsistent）落地前创建的存量行、或
      // 内部调用方绕过 DTO 的行，会走到这里**静默不注册任何定时器**：任务在
      // UI 显示「计划中」却永不触发，misfire 补偿也因 lastTriggerTime 恒空而
      // 失明。warn 让该配置缺陷每次 reload 都可见（reload 每分钟重扫）。
      if (
        task.triggerType === TaskTriggerType.CRON &&
        !task.cronExpression?.trim()
      ) {
        this.logger.warn(
          `Task "${task.name}" (${task.id}) is active with triggerType=cron but has no cronExpression — NOT scheduling, it will never fire`,
        );
      }
      if (
        task.triggerType === TaskTriggerType.FIXED_RATE &&
        !(task.fixedRate && task.fixedRate >= 1)
      ) {
        this.logger.warn(
          `Task "${task.name}" (${task.id}) is active with triggerType=fixed_rate but has no fixedRate — NOT scheduling, it will never fire`,
        );
      }

      if (task.triggerType === TaskTriggerType.FIXED_RATE && task.fixedRate) {
        const taskId = task.id;
        const timer = setInterval(
          async () => {
            // INCIDENT-2026-10-28 §2.5：在**回调开始时刻**取代际快照（不是注册
            // 时刻）。demote 之前注册的定时器在 demote 之后照常触发是期望行为
            // （正是 P0-1 要保住的落点）；只有"回调已开始、跨过 demote 才恢复"
            // 的那一次才应放弃。
            const generationAtFire = this.runGeneration;
            // B-04: Prevent re-entry
            if (this.runningTasks.get(taskId)) {
              this.logger.warn(
                `Fixed_rate task "${task.name}" still running, skipping trigger`,
              );
              return;
            }
            // CORE-06：计划触发时刻——回调第一行取样，延迟含事件循环滞后 +
            // findOne + 去重锁 + 入队全链
            const fireTime = Date.now();
            this.runningTasks.set(taskId, true);
            try {
              const latest = await this.taskRepo.findOne({
                where: { id: taskId, status: TaskStatus.ACTIVE },
                // C6：本拍**唯一**一次任务行读取——投影含派发载荷列，行本身
                // 下沉给 enqueue 充当 N8 的重读（见 enqueue 的 freshTask）。
                select: TASK_FIRE_SELECT,
              });
              // INCIDENT-2026-10-28 §2.5：demote 会让本代作废——旧回调恢复后
              // 不得再入队，否则与 demote 后的新落点叠加成重复执行。
              if (this.runGeneration !== generationAtFire) {
                this.logger.warn(
                  `Fixed_rate "${task.name}" fire abandoned: generation changed ` +
                    `(${generationAtFire} -> ${this.runGeneration}) while the ` +
                    `callback was in flight — superseded by demote`,
                );
                return;
              }
              if (latest) {
                // C6：本拍已读过的行下沉给 enqueue（第 4 参）⇒ 单次触发只查
                // 一次任务行（修前回调一次 + enqueue 内 N8 一次 = 2 次整行）。
                await this.enqueue(latest, "fixed_rate", fireTime, latest);
              }
            } catch (err: unknown) {
              this.logger.error(
                `Fixed_rate task "${task.name}" (${taskId}) tick failed: ${
                  err instanceof Error ? err.message : String(err)
                }`,
                err instanceof Error ? err.stack : undefined,
              );
            } finally {
              this.runningTasks.delete(taskId);
            }
          },
          Math.min(task.fixedRate * 1000, MAX_TIMER_DELAY_MS),
        );
        this.timers.set(task.id, timer);
        this.logger.log(
          `Re-scheduled fixed_rate task "${task.name}" every ${task.fixedRate}s`,
        );
      }

      if (task.triggerType === TaskTriggerType.CRON && task.cronExpression) {
        if (!nodeCron.validate(task.cronExpression)) {
          this.logger.warn(
            `Invalid cron expression for task "${task.name}": ${task.cronExpression}`,
          );
          return;
        }
        // N8: re-fetch task at trigger time to avoid stale closure snapshot
        const taskId = task.id;
        // INCIDENT-2026-10-28 §3.3：改用 createTask（不自动 start）——schedule()
        // 会同步 start()，导致首拍 execution:missed 事件无人接收。
        const cronTask = nodeCron.createTask(
          task.cronExpression,
          async (ctx) => {
            // A6b：**这一拍是否已被人工提前触发登记消耗**？
            // `ctx.date` 是 node-cron 给出的**该落点时刻本身**（实测秒/毫秒恒为 0，
            // 与 `computeNextCronFirePoint` 用 `getNextRuns(1)` 算出的值**逐字节相同**）
            // ⇒ 两端对「落点」的定义天然同源，不可能漂移。
            //
            // ⚠️ 这里**没有**「ctx 缺失时用 now 兜底」的分支（上一版有过，已删）：
            // node-cron 的 `createContext` **恒**传 ctx ⇒ 缺失分支生产不可达，
            // 留着只会让后来者以为存在「无 ctx 的真实路径」而据此误判。
            // 测试侧已如实传 ctx（`cronCtx()` 辅助函数）。
            const firePoint = ctx.date;
            // INCIDENT-2026-10-28 §2.5：回调开始时刻的代际快照（非注册时刻，
            // 理由见 fixed_rate 分支同名注释）。
            const generationAtFire = this.runGeneration;
            // B-04: Prevent re-entry — mirror the fixed_rate branch. When a
            // previous cron tick is still inside its findOne/enqueue chain, a
            // close-spaced schedule must not fire a second overlapping DB query
            // and enqueue attempt (enqueue's own dedupe still double-guards).
            if (this.runningTasks.get(taskId)) {
              this.logger.warn(
                `Cron task "${task.name}" still running, skipping trigger`,
              );
              return;
            }
            const fireTime = Date.now();
            this.runningTasks.set(taskId, true);
            try {
              const latest = await this.taskRepo.findOne({
                where: { id: taskId, status: TaskStatus.ACTIVE },
                // C6：本拍**唯一**一次任务行读取——投影含派发载荷列 + A6b 的
                // 落点消耗判定列；行本身下沉给 enqueue 充当 N8 的重读。
                select: TASK_FIRE_SELECT,
              });
              // INCIDENT-2026-10-28 §2.5：demote 会让本代作废——旧回调恢复后
              // 不得再入队，否则与 demote 后的新落点叠加成重复执行。
              if (this.runGeneration !== generationAtFire) {
                this.logger.warn(
                  `Cron "${task.name}" fire abandoned: generation changed ` +
                    `(${generationAtFire} -> ${this.runGeneration}) while the ` +
                    `callback was in flight — superseded by demote`,
                );
                return;
              }
              if (!latest) return;
              // A6b：这一拍被登记消耗 ⇒ **跳过一次**并清除登记（一次性）。
              // 判定与清除是**一条原子条件 UPDATE**（`WHERE consumedFirePointAt
              // = :firePoint`）⇒ 多实例下只有一个能「用掉」它（affected=0
              // ⇒ 不是这一拍 ⇒ 照常触发）。
              const consumed = await this.consumeFirePointIfRegistered(
                latest,
                firePoint,
              );
              if (consumed) {
                this.logger.warn(
                  `Cron "${task.name}" fire point ${firePoint.toISOString()} ` +
                    `SKIPPED: it was explicitly consumed by a manual early ` +
                    `trigger (consumeNextFirePoint) — the registration is now ` +
                    `cleared; the next scheduled fire point runs normally`,
                );
                this.schedulerMetrics.recordCronSlotConsumed();
                return;
              }
              // C6：本拍已读过该行（上面的投影读取）⇒ 作为 freshTask 下沉，
              // 单次 cron 触发只查一次任务行（修前 2 次整行水合）。
              await this.enqueue(latest, "cron", fireTime, latest);
            } catch (err: unknown) {
              this.logger.error(
                `Cron task "${task.name}" (${taskId}) tick failed: ${
                  err instanceof Error ? err.message : String(err)
                }`,
                err instanceof Error ? err.stack : undefined,
              );
            } finally {
              this.runningTasks.delete(taskId);
            }
          },
          {
            ...this.getCronOptions(task),
            // INCIDENT-2026-10-28 §3.2：漏跑容错窗口。引擎默认 1s，生产上事件
            // 循环被钉住 28~40s，1s 窗口形同虚设——落点被静默丢弃。
            missedExecutionTolerance: computeMissedToleranceMs(task),
            // 挂了 execution:missed 监听后引擎不再自打 warn（node-cron.js:577），
            // 由我们的监听器统一走结构化日志 + 指标。
            suppressMissedWarning: true,
          },
        );

        // INCIDENT-2026-10-28 §3.2：漏跑落点显式记账。context.date 是丢失的
        // 那个落点。这是本次事故唯一"丢了就一定能看到"的信号——12:00 丢点时
        // task_executions 无行、misfire 告警静默、日志里什么都没有。
        cronTask.on("execution:missed", (ctx) => {
          const missedAt =
            ctx.date instanceof Date ? ctx.date : new Date(ctx.date);
          const lagMs = Date.now() - missedAt.getTime();
          this.logger.warn(
            `Cron fire point MISSED for "${task.name}" at ${missedAt.toISOString()} ` +
              `(expression=${task.cronExpression}, late by ${lagMs}ms — event loop was blocked)`,
          );
          this.schedulerMetrics.recordCronSlotMissed();
        });

        // 先挂监听再启动（§3.3：createTask 不自动 start）
        void cronTask.start();
        this.cronTasks.set(task.id, cronTask);
        this.logger.log(
          `Re-scheduled cron task "${task.name}" with expression: ${task.cronExpression}`,
        );
      }
    } finally {
      this.schedulingTasks.delete(task.id);
    }
  }

  /** Get scheduler runtime statistics */
  getStats() {
    return {
      healthy: true, // Scheduler is considered healthy if it's not crashed
      isLeader: this.isLeader,
      activeTimers: this.timers.size,
      activeCronTasks: this.cronTasks.size,
      runningTaskCount: this.runningTasks.size,
      totalScheduledTasks: this.timers.size + this.cronTasks.size,
      uptime: process.uptime(),
    };
  }

  /**
   * R4-§5.5: BullMQ 队列深度（waiting / active / delayed / failed / completed）。
   * getJobCounts 由 Redis 侧聚合，无需扫描队列；失败时返回 null 字段值，
   * 让调用方（metrics 端点）显式区分"Redis 不可用"与"队列为空"。
   */
  async getQueueDepth(): Promise<{
    waiting: number | null;
    active: number | null;
    delayed: number | null;
    failed: number | null;
    completed: number | null;
  }> {
    try {
      const counts = await this.queue.getJobCounts(
        "waiting",
        "active",
        "delayed",
        "failed",
        "completed",
      );
      return {
        waiting: counts.waiting ?? 0,
        active: counts.active ?? 0,
        delayed: counts.delayed ?? 0,
        failed: counts.failed ?? 0,
        completed: counts.completed ?? 0,
      };
    } catch (err: unknown) {
      this.logger.debug(
        `Queue depth unavailable: ${err instanceof Error ? err.message : String(err)}`,
      );
      return {
        waiting: null,
        active: null,
        delayed: null,
        failed: null,
        completed: null,
      };
    }
  }

  /** R4-§5.5: 调度可观测性快照（tick / trigger 计数 + 队列深度） */
  async getSchedulerMetrics(): Promise<{
    counters: SchedulerMetricsSnapshot;
    derived: SchedulerMetricsDerived;
    queue: Awaited<ReturnType<SchedulerService["getQueueDepth"]>>;
  }> {
    const [counters, queue] = await Promise.all([
      Promise.resolve(this.schedulerMetrics.snapshot),
      this.getQueueDepth(),
    ]);
    return {
      counters,
      derived: this.schedulerMetrics.derived,
      queue,
    };
  }
}
