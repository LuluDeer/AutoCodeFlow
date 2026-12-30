import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
  VersionColumn,
} from "typeorm";
import { Task } from "./task.entity";
import { CancelReason } from "../../../common/utils/cancel-attribution";

export enum ExecutionStatus {
  PENDING = "pending",
  RUNNING = "running",
  /**
   * MUTEX-01（迁移 1790000000044）：互斥排队态。任务挂了互斥组、且候选设备
   * 上的组占用已满时，执行进入 waiting 等待唤醒重派（15s leader cron）。
   * 语义要点：
   * - **不是终态**也不进 stale sweep 的任何回收桶（PENDING/RUNNING 两桶都按
   *   status 精确过滤）——排队多久都不会被误杀；等待无超时，人工 kill/取消
   *   经 A1 终态门照常可用（WAITING 在 OPEN_EXECUTION_STATUSES 内）。
   * - 不消耗 BullMQ 重试预算：processor 命中互斥阻塞时把执行置 waiting 并
   *   正常结束 job（不 rethrow），唤醒后作为全新 job 重新入队。
   * - task.timeout 从真正开跑（startTime）起算，排队时间不计。
   */
  WAITING = "waiting",
  SUCCESS = "success",
  FAILED = "failed",
  TIMEOUT = "timeout",
  KILLED = "killed",
  CANCELLED = "cancelled",
}

/**
 * 「失败」的执行状态集合（**唯一事实源**，R280）。
 *
 * 为什么是这两个：告警口径（alerts.yml 的 status=~"failed|timeout"）与
 * docs/operations.md 的失败率定义都已经是这个集合；此前各查询各写一份
 * `status = FAILED`，导致超时风暴时「趋势曲线在涨、最近失败说没有」。
 *
 * ⚠️ KILLED / CANCELLED **不算失败**：那是人主动停的。
 * ⚠️ 为什么必须含 TIMEOUT：同一个 timeout 语义会分叉落两个桶——
 *    回调上报 ⇒ status=TIMEOUT（execution-callback.collaborator.ts:470）；
 *    stale sweep ⇒ status=FAILED + failureReason=TIMEOUT（scheduler.service.ts:1838）。
 *    只含 FAILED 会漏掉前者，只含 TIMEOUT 会漏掉后者。
 *
 * ⚠️ 其余调用点待迁移：本轮只钉 metrics 的三处（趋势已含 timeout、最近失败、
 *    成功率卡的失败计数）；以下仍未对齐，属后续批次：
 * ## 迁移状态（2026-11-20 复核，**这份清单曾是陷阱，已按实测重写**）
 *
 * ✅ **已全部迁移完毕**（此前这里列的都是「待迁移」，照它改会改错——故逐条改为完成态）：
 *
 *    - `modules/project/projects.service.ts` —— `failureRate` 分子已按本常量推导（R283）。
 *    - `modules/executor/executor.service.ts` 执行器 7 日面板 —— **刻意不合并**：
 *      同一 SQL 已并列返回 `failed`（FAILED 单桶）与 `timedOut`（TIMEOUT 桶），
 *      前端渲染成「成功 / 失败 / 超时 / 其他」四个独立格（R285）。
 *      ⚠️ 若把 `failed` 并入本常量 ⇒ 同一批超时行在「失败」与「超时」两格各计一次，
 *      且「脚本失败」那格再无真值。**别照本常量去改它。**
 *    - `modules/task/execution-read.collaborator.ts` 深链过滤 —— 已支持逗号多值（R281），
 *      单值仍生成等值（执行页下拉里 failed / timeout 是两个独立意图）。
 *    - `apps/admin-web/src/utils/failure-reason-aggregate.ts` —— 那是**另一个**常量
 *      `FAILURE_REASON_BUCKET_STATUSES`（含 KILLED，按原因分桶，R284 已改名以示不同）。
 *
 * ⚠️ **本常量的语义边界**：它回答「哪些 status 值等于『失败』」，
 * **不**回答「某个面板的某一格该显示什么」。面板若需要分桶明细（如失败 vs 超时），
 * 就该用分桶字段，**不要**把本常量套上去把两格合并。

 */
export const FAILED_EXECUTION_STATUSES = [
  ExecutionStatus.FAILED,
  ExecutionStatus.TIMEOUT,
] as const;

/**
 * correctness #3 根治（迁移 1790000000202）：读出执行行的**广播扇出目标集合**。
 *
 * 唯一事实源（scheduler 的活性探测 / 恢复扇出、artifacts 的上传鉴权都用它），
 * 语义刻意**窄**——只有「非空数组且元素是非空字符串」才算有目标集合：
 *   - `NULL` / 非数组 / 空数组 ⇒ `[]` = 「没有目标集合」= 本列引入前的广播行，
 *     消费侧一律退回**安全侧**行为（sweep 不自动恢复该行、产物上传 fail-closed）；
 *   - 非字符串元素被丢弃（脏数据：uuid 列写不成 jsonb 字符串的形态）；
 *   - **按 `executors.id` 去重**（保持首次出现顺序）：同一目标重复出现不会让
 *     「所有目标都已 kill / 已回调 / 已离线」的判据多算一个目标，也不会让产物
 *     鉴权多扫一次 bcrypt。
 *
 * 为什么不是 `JSON.parse`：TypeORM 的 jsonb 列已经是解析后的 JS 值；再次 parse
 * 会把 `'["a"]'` 这种被上游 double-encode 的脏数据救回来，但也会把「未解析」
 * 这个真实的不一致掩盖掉——本仓的读面一律按「已解析」处理（见 `result` /
 * `artifacts` 的既有用法）。
 */
export function readBroadcastTargetIds(
  row: Pick<TaskExecution, "broadcastTargetIds"> | null | undefined,
): string[] {
  const raw = row?.broadcastTargetIds;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of raw) {
    if (typeof value !== "string") continue;
    const id = value.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export enum ExecutionFailureReason {
  PACKAGE_FETCH_FAILED = "package_fetch_failed",
  SCRIPT_ERROR = "script_error",
  TIMEOUT = "timeout",
  EXECUTOR_OFFLINE = "executor_offline",
  EXECUTOR_RESTART = "executor_restart",
  /**
   * P2: stale sweep 赢得 RUNNING→FAILED 条件 UPDATE 时写入的可溯源标记——
   * 区别于执行器回调上报的 UNKNOWN，便于排查"worker 崩溃型故障 + sweep 兑现
   * 重试预算"的链路。命名沿用既有 snake_case 约定（对齐 executor_restart）。
   */
  STALE_RECOVERED = "stale_recovered",
  /** BUG-10 细化：依赖安装失败（npm install / uv pip install / uv venv） */
  DEPENDENCY_INSTALL_FAILED = "dependency_install_failed",
  /** BUG-10 细化：Git clone/fetch/checkout 失败（区别于包拉取） */
  GIT_FETCH_FAILED = "git_fetch_failed",
  /** BUG-10 细化：运行时/可执行文件不可用（spawn ENOENT、uv 缺失） */
  RUNTIME_MISSING = "runtime_missing",
  /**
   * python_task_multiversion（WS1 · CONTRACT §2.5 / D14）：声明的解释器版本
   * **无法获取**——解释器缓存缺失且下载失败/不可达/超时，或缓存损坏不可修复。
   *
   * 语义要点：
   * - **明确失败**（D14）：不无限等待、**不回退宿主解释器**——版本语义是硬
   *   约束，回退会掩盖版本不匹配问题。典型触发：声明 `3.7`（uv 在线下载
   *   必然失败，`No download found for request: cpython-3.7-<platform>`）
   *   而部署方未离线预填缓存卷。
   * - **执行器可上报**（不进 ADMIN_INTERNAL_FAILURE_REASONS）——触发条件
   *   只有执行器侧可见（缓存池 + 下载结果）。
   * - **不进默认重试集**：由执行器显式上报该 token，配合 task.retryableErrors
   *   白名单语义（RETRY-01 不变：白名单含该 token 时尊重用户选择）。
   * - 与 `RUNTIME_MISSING` 的区别：后者是 uv/解释器**本体**缺失（环境装错），
   *   本值特指**声明版本**不可获得（环境正确但拿不到该版本）。
   */
  INTERPRETER_UNAVAILABLE = "interpreter_unavailable",
  /**
   * SEC-NEW (F-1)：沙箱已配置但不可用（bwrap 缺失 / 用户命名空间被禁 / 在
   * Windows 上配了 TASK_SANDBOX=bwrap）。执行器 fail-closed 拒绝在无沙箱下
   * 运行任务，故这是**执行器侧配置问题**，与任务代码本身无关。
   *
   * 与 `RUNTIME_MISSING` 的区别：后者是 uv/git/python 本体缺失；本值特指
   * 沙箱后端不可用，处置动作是装 bubblewrap 或取消 TASK_SANDBOX。
   *
   * EXP-01（本轮体验审查）：python 执行器自 F-1 起就会产出该值
   * （`routers/execute.py:_refine_failure_reason`），但**三端枚举都没有它**
   * ——回调 DTO 的 @IsIn 命中即 400，而 python 侧把 4xx 当不可重试、
   * **整批放弃**（`_send_callback_batch_with_retry`）。于是一台配错沙箱的
   * 执行器会让该机**所有**任务的终态回调永远送不出去，连同批最多 99 个无关
   * 的成功任务一起丢失，用户看到它们永远停在「运行中」。现补齐枚举。
   */
  SANDBOX_UNAVAILABLE = "sandbox_unavailable",
  KILLED = "killed",
  UNKNOWN = "unknown",
  /**
   * P0（UX-AUDIT-2026-09-21 §P0-4）：任务引用的应用已不存在（被删除）。
   *
   * 此前这条路径抛的是 `Cannot resolve packageUrl ... application <uuid> not
   * found`，而失败原因由**正则链**从错误文本推断——该消息不含
   * `package fetch|download package|git clone` 等关键词，于是落到兜底的
   * UNKNOWN，用户只看到「未知原因：去查看执行日志定位根因」。
   *
   * 而原因是 100% 已知的：任务实体持 applicationId 弱引用，应用被删后
   * `onDelete: "SET NULL"` 只清空该列（任务不会消失），于是任务照旧按 cron
   * 调度、每次都失败。admin 内部专用（执行器根本不参与这条判定）。
   */
  APPLICATION_MISSING = "application_missing",
  /**
   * P0（UX-AUDIT-2026-09-21 §P0-8）：执行从未被派发出去（队列侧超时丢弃）。
   *
   * 与 STALE_RECOVERED 的差别是**语义更精确**：stale sweep 的 PENDING 桶只回收
   * 「从未被派发」的行（见 scheduler.service.ts 的注释），却沿用了泛化的
   * UNKNOWN，而同一次 sweep 的 RUNNING 桶已经升级为 STALE_RECOVERED——同一类
   * 失败按被哪个桶捡到而有不同分类，是内部不一致。
   *
   * 用户侧价值：这类执行**从未在任何机器上运行过**，提示"去看执行日志"是把
   * 排查方向指向一个不存在的东西；正确指向是"执行器为何没取件 / 是否离线"。
   */
  NEVER_DISPATCHED = "never_dispatched",
}

/**
 * A3（DEEP_REVIEW §七 · executor-protocol）：**执行器可上报**的 failureReason
 * 子集 = 全集 − admin 内部专用。
 *
 * `stale_recovered` 是 admin 的 stale sweep 在赢得 RUNNING→FAILED 条件 UPDATE
 * 时写入的可溯源标记，**语义上只有 admin 才该写**（执行器无从得知自己的执行是
 * 被谁终态化的）。此前回调 DTO 用 `@IsIn(Object.values(ExecutionFailureReason))`
 * ——用的是全集，等于允许执行器上报一个它不该产生的取值。
 *
 * 取值清单由 `packages/executor-protocol/protocol.json` 单一事实源钉死（三端
 * 各自断言与本常量一致），此处只做类型安全的派生。
 */
export const ADMIN_INTERNAL_FAILURE_REASONS: readonly ExecutionFailureReason[] =
  [
    ExecutionFailureReason.STALE_RECOVERED,
    // P0-4 / P0-8（UX 审计）：两者都只在 admin 内部产生——执行器既不参与
    // "引用的应用是否还存在"的判定，也无从得知"自己的派发是否已被队列丢弃"。
    ExecutionFailureReason.APPLICATION_MISSING,
    ExecutionFailureReason.NEVER_DISPATCHED,
  ];

export const EXECUTOR_REPORTABLE_FAILURE_REASONS: readonly ExecutionFailureReason[] =
  Object.values(ExecutionFailureReason).filter(
    (reason) => !ADMIN_INTERNAL_FAILURE_REASONS.includes(reason),
  );

/**
 * FEAT-05：单个执行产物（artifact）的清单条目。执行器在任务工作目录下约定
 * `artifacts/` 收集文件，任务结束回调随清单（name/size/sha256）上报，文件字节
 * 单独 PUT 上传到 admin 的 uploads/artifacts/<execId>/ 目录。清单是 best-effort
 * ——收集/上传失败绝不阻塞任务终态。
 */
export interface ExecutionArtifact {
  name: string;
  size: number;
  sha256: string;
}

/**
 * RT-BUDGET-01（迁移 1790000000090）：**重试成因类别**——双预算的分桶键。
 *
 * - `user`：用户侧事实导致的失败/重排（任务代码/配置，含任务自身 timeout 策略
 *   触发的 `timeout_retry`）；
 * - `internal`：引擎内部抖动/恢复（网络抖动、执行器重启、僵尸行回收）。
 *
 * 为什么只有这两个值（不是随便加桶）：`task.maxRetry` 此前是**一个**预算，
 * 「用户失败」与「引擎抖动」共用它 ⇒ 一次执行器重启就烧掉用户一格重试额度。
 * Hatchet 把 `app_retry_count` 与 `internal_retry_count` 分成两个独立计数器
 * （`sql/schema/v1-core.sql:538-540`），本类型是同一分离在 TS 侧的落点。
 *
 * 刻意用 `as const` 元组而不是 `enum`：本仓 `check-enum-drift` 要求每个 enum
 * 要么映射到 PG enum、要么带理由豁免；本值域是 varchar 列上的**业务标签**，
 * 不是 PG 类型（该守卫明确不把 const 元组纳入扫描面）。
 */
export const EXECUTION_RETRY_KINDS = ["user", "internal"] as const;
export type ExecutionRetryKind = (typeof EXECUTION_RETRY_KINDS)[number];

/**
 * ADR-048（S0-a）：一次执行由**什么主体/入口**创建。
 *
 * 刻意用 `as const` 元组而不是 enum：`task_executions.trigger_source` 是
 * varchar(16) 上的业务标签，不是 PG enum；本仓 `check-enum-drift` 只要求
 * `export enum` / const-object 形态登记映射，元组形式不在扫描面（同
 * `EXECUTION_RETRY_KINDS` 的既有选择）。
 */
export const EXECUTION_TRIGGER_SOURCES = [
  "human",
  "agent",
  "schedule",
  "webhook",
  "dependency",
  "system",
] as const;

/**
 * 运行期可枚举的同一值域（供调用方写 `ExecutionTriggerSource.AGENT` 这类
 * 常量引用；纯 TS 类型在运行期不存在，单测/日志需要真实对象）。
 * 刻意不用 `as const`/enum：前者会被 `check-enum-drift` 当枚举扫描，后者
 * 需要 PG enum 映射；普通显式类型对象不在该守卫扫描面（同值域由上面的
 * 元组与本对象双向对齐，`EXECUTION_TRIGGER_SOURCES` 是类型来源）。
 */
export const ExecutionTriggerSource = {
  HUMAN: "human",
  AGENT: "agent",
  SCHEDULE: "schedule",
  WEBHOOK: "webhook",
  DEPENDENCY: "dependency",
  SYSTEM: "system",
} as {
  readonly HUMAN: "human";
  readonly AGENT: "agent";
  readonly SCHEDULE: "schedule";
  readonly WEBHOOK: "webhook";
  readonly DEPENDENCY: "dependency";
  readonly SYSTEM: "system";
};

export type ExecutionTriggerSource = (typeof EXECUTION_TRIGGER_SOURCES)[number];

/**
 * ADR-048：传入 `TaskService.trigger` 的触发上下文，也是
 * `task_executions.trigger_context` 的内容来源。
 *
 * - `source` / `correlationId` / `parentExecutionId` 会分别落到同名列；
 *   `trigger_context` 自身只保留 actor 侧字段（见 `toExecutionTriggerColumns`）。
 * - `actorId` 等字段可空：内部 tool binder 在缺少会话上下文时如实留空，
 *   不伪造主体。
 */
export interface ExecutionTriggerContext {
  source: ExecutionTriggerSource;
  actorType: string;
  actorId?: string | null;
  actorLabel?: string | null;
  principalId?: number | null;
  apiKeyId?: number | null;
  agentSessionId?: string | null;
  client?: string | null;
  correlationId?: string | null;
  parentExecutionId?: string | null;
}

@Entity("task_executions")
@Index(["taskId"])
// NETOPT-3①: 下面两条必须与迁移 DDL 一一对应（名称/列序对齐
// migrations/1790000000029-AddTaskExecutionDeclaredIndexes.ts）。生产
// synchronize=false，迁移是 schema 唯一来源——实体 @Index 只在显式命名且与
// 迁移对齐时才有意义；未命名声明会被 TypeORM 生成哈希名、永不落库，纯属误导
// （原 @Index(["status"]) 独立单列声明即因此从未存在，PENDING 兜底清扫被迫
// O(全表) 游走）。复合索引左前缀已覆盖原单列消费面，故不再声明 ["status"]。
@Index("idx_task_executions_task_id_status", ["taskId", "status"])
@Index("idx_task_executions_status_created_at", ["status", "createdAt"])
@Index(["createdAt"])
@Index("idx_task_executions_executor_address_status", [
  "executorAddress",
  "status",
])
@Index("idx_task_executions_running", ["executorAddress", "startTime"], {
  where: "\"status\" = 'running'",
})
// ADR-017 阶段 3（迁移 1790000000055）：重启恢复查询形态 `executorId = $1
// AND status='running' ORDER BY startTime` 的部分索引。与上面按 address 的
// 那条同款——地址在 pull 同址多行并存时不再唯一，恢复必须按行身份走。
@Index("idx_task_executions_executor_id_running", ["executorId", "startTime"], {
  where: "\"status\" = 'running'",
})
// O-2: the stale sweep filters only on status='running' AND startTime < cutoff
// (no executorAddress predicate), so the (executorAddress, startTime) index
// above cannot be used. A leading-column (startTime) partial index serves it.
@Index("idx_task_executions_start_time_running", ["startTime"], {
  where: "\"status\" = 'running'",
})
// MUTEX-01（迁移 1790000000044）：组占用判定的部分索引——dispatch 占坑事务内
// 的 `WHERE executorAddress=:addr AND mutexGroupId=:g AND status='running'`
// 计数查询走它；只覆盖真正参与互斥的行（组为空的执行不进索引）。
@Index(
  "idx_task_executions_group_occupancy",
  ["executorAddress", "mutexGroupId"],
  { where: '"status" = \'running\' AND "mutexGroupId" IS NOT NULL' },
)
// A4（迁移 1790000000049）：执行历史确定性排序 (taskId, createdAt DESC, id
// DESC)——createdAt 打平（批量触发/扇出常态）时以 id 作稳定 tiebreaker。
// 注意：TypeORM IndexOptions 不支持列序声明，DESC/DESC 只落在迁移 DDL 里
// （同 1790000000022 先例：实体声明记录列集，方向以迁移为准）。
@Index("idx_task_executions_task_id_created_at_id", [
  "taskId",
  "createdAt",
  "id",
])
// 审计 C7（迁移 1790000000201）：漏跑补偿 `hasExecutionInWindow` 的计数形态是
// `WHERE "taskId" = $1 AND "startTime" > $2`。此前**没有**任何索引以
// `(taskId, startTime)` 开头，计划器只能走 `("taskId")` 前缀把该任务**全部历史**
// 扫一遍再回表过滤 startTime——而候选画像恰是「很久没跑的周期任务」，历史最多。
//
// 列序不可交换：等值列（taskId）在前、范围列（startTime）在后，`> $2` 才能落成
// 索引内的范围扫描。**不加** `WHERE "startTime" IS NOT NULL` 收窄：第二支计数
// （startTime IS NULL AND createdAt > …）由 `(taskId, createdAt DESC, id DESC)`
// 覆盖，收窄省不掉任何查询，只会让第一支的语义与索引不再一一对应。
//
// ⚠️ 与迁移 DDL 逐字对齐（名/列序），理由同上方 NETOPT-3① 注释：生产
// synchronize=false，未命名或不对齐的 @Index 永远不会落库，纯属误导。
@Index("idx_task_executions_task_start", ["taskId", "startTime"])
export class TaskExecution {
  @PrimaryGeneratedColumn("uuid") id: string;
  @Column() taskId: string;
  @Column() taskName: string;
  @Column({
    type: "enum",
    enum: ExecutionStatus,
    enumName: "execution_status_enum",
    default: ExecutionStatus.PENDING,
  })
  status: ExecutionStatus;

  /**
   * G2-风险 1（S7 §G2「风险 1」· 迁移 1790000000091）：本行是**为可见性而合成**的，
   * **不是一次真实尝试**。
   *
   * 什么是 synthetic：G2 为「未声明失败边」的下游在上游失败时落一条 `cancelled`
   * 行，只为让 `list_executions` 显示「它因为上游失败而没跑」。行里的
   * startTime / params / result / executorAddress / exitCode 全为 null——没有任何
   * 进程跑过它。它不是一次尝试，而是一句结论。
   *
   * 为什么它不参与依赖判定：`areDependenciesSatisfied` 看的是「依赖任务**最新**的
   * 执行行」。若合成行成为最新行，孙节点读到的就是 `cancelled` 而不是它上次的
   * `SUCCESS`，在孙节点未声明失败边（默认 `acceptFailure=false`）时 `cancelled`
   * 不算满足 ⇒ **孙节点静默不触发**——「为让没跑可见」反而让「本来会跑」的不跑，
   * 净负收益（与 Hatchet 的 cancelled 级联同一副作用）。故依赖闸门的「最新执行」
   * 查询一律带 `synthetic = false`，合成行对它如同不存在；`TaskService.triggerDependentTasks`
   * 里「别名哨兵取每个依赖的最新执行」同口径（同一「最新执行」语义，不另立一套）。
   *
   * 为什么列表里仍显示：合成行的**全部价值**就是可见性——`getExecutions` /
   * `getAllExecutions` 的列投影按「实体列全集 − 重型文本列」派生（见
   * execution-list-projection.ts），本列自动入选，列表查询**刻意不过滤** synthetic 行。
   *
   * DEFAULT false 且 NOT NULL：语义上只有两种事实（真实尝试 / 合成行），没有「不知
   * 道」；迁移前不存在合成建行路径，故存量行全部 = false（真实尝试）天然正确——
   * metadata-only，无需回填。真实尝试的判定因此与引入本列前**逐字节相同**。
   */
  @Column({ type: "boolean", default: false }) synthetic: boolean;

  // PK-10（DEEP_REVIEW 0ef3bbe）: FK 语义对齐 DB 迁移。迁移 1717473142679 实际为
  // `ON DELETE CASCADE`（taskId 列 NOT NULL，删任务级联删执行行），此前实体误声明
  // onDelete: "SET NULL"——一次 migration:generate 就会把 CASCADE 翻成 SET NULL
  // （列 NOT NULL，删任务即外键报错）。以迁移为准修正实体为 CASCADE。
  @ManyToOne("Task", "taskExecutions", { onDelete: "CASCADE", nullable: true })
  @JoinColumn({ name: "taskId" })
  task: Task | null;
  @Column({ nullable: true }) executorAddress: string;
  /**
   * ADR-017 阶段 3：派发到的那台执行器的 `executors.id`（行身份）。
   *
   * 为什么必须与 `executorAddress` 并存：阶段 3 把 `uq_executors_address` 收窄为
   * partial（仅 push 行），pull 模式**允许同地址多行并存**（ADR-017 §5）——此时
   * `executorAddress` 不再唯一指代一行，任何「按地址匹配执行行」的面都会命中
   * 别人的行：重启恢复会误杀、互斥占用会算错、产物归属会串台。
   *
   * 可空是刻意的：存量行（本次迁移前派发的）没有该值，那些面回落到地址匹配，
   * 行为与引入前逐字节一致；新派发一律写入。读面（决策 §7 读面富化）也靠它
   * 无歧义地展示「部署到哪台机器」。
   *
   * 不加 FK：执行器行可被删除（cleanupOfflineExecutors），而执行历史必须保留
   * （删行会让历史断裂——正是本 ADR 要消灭的故障）。故以裸 uuid 存快照语义。
   */
  @Column({ type: "uuid", nullable: true }) executorId: string | null;
  @Column({ type: "text", nullable: true }) logs: string;
  /** Where the detailed log lives: 'db' (execution_log_lines) or 's3' object. */
  @Column({ type: "varchar", nullable: true, default: "db" })
  logStorage: string | null;
  /** Gzipped object key when logStorage === 's3'. */
  @Column({ type: "varchar", nullable: true }) logObjectKey: string | null;
  @Column({ type: "jsonb", nullable: true }) result: Record<string, any>;
  @Column({ type: "jsonb", nullable: true }) params: Record<string, any>;
  @Column({ nullable: true }) startTime: Date;
  @Column({ nullable: true }) endTime: Date;
  @Column({ nullable: true }) duration: number;
  @Column({ type: "int", default: 0 }) retryCount: number;

  /**
   * G3（迁移 1790000000092）：**尝试世代**——本行被 claim 过的次数。
   *
   * ## 为什么「纯状态门」不够（本列存在的全部理由）
   *
   * 终态门（`execution-terminal.ts`）只看 `status IN (打开态)`，于是它只能回答
   * 「这行现在还开着吗」，回答不了「这是**第几回合**的开着」。而**同一条执行可以
   * 经历多个「打开态 → 终态」回合**（`execution-finalization.entity.ts` 的注释
   * 已逐字承认）：`task.processor` 的 claim 把 `FAILED` 也算可 claim（BullMQ 重试
   * 复用同一个 `{executionId}` job），三条入队点都给那个 job 配了 `attempts`，
   * 于是**同一个 executionId 会被重新 claim 成 RUNNING**，而 `retryCount` 在这条
   * 路径上**从不自增**（全仓唯一写入点是 recovery 的新建行）——「第几回合」此前
   * 在库里**没有任何列表达**。
   *
   * 后果：上一回合派出去、到现在才回来的回调，与本回合的正常回调在 SQL 上完全
   * 同形（同 id、同 executorAddress、同 status=running），纯状态门只能两者都放行
   * ——迟到回调把本回合提前终态化，本回合真实结果随后落到 `affected=0` 的
   * 「重复回调」分支被丢弃。跨执行器的迟到回调已被回调地址/行身份三级校验挡住，
   * **残留风险恰好只在同一执行器上**，而本列是目前唯一能区分「第几回合」的维度。
   *
   * ## 增量语义
   *
   * **只有 claim 写它**，且写成 `SET "attemptSeq" = "attemptSeq" + 1` 的 DB 侧自增
   * （TypeORM 函数式赋值），刻意**不是**「读出来 +1 再写回」：并发两次 claim 时
   * 读改写会双双读到 0、双双写 1，而 DB 侧自增让命中者恰好自增一次。claim 自己的
   * `status IN (pending, failed, waiting)` 谓词是「只有一个人命中」的那道闸
   * （RUNNING 不可 claim，见 `task.processor.ts` 的 CONSISTENCY-01 注释）。
   *
   * ## 默认值 0 的语义
   *
   * 0 = **第一次尝试**。迁移前不存在本列，存量行的第一回合就是 0，故 `DEFAULT 0`
   * 让零回填即天然正确（metadata-only，不重写表）。本列是行内单调计数器：终态门
   * 的 `AND "attemptSeq" = :expected` 永远在**同一行内**比较，所以「存量行第一回合
   * 记为 0、迁移后第一回合记为 1」这个基线上的偏移不影响任何判据的正确性。
   */
  @Column({ type: "int", default: 0 }) attemptSeq: number;

  /**
   * W38-3（r73 P0-1 中台半边）：**pull 领取回执时刻**（迁移 1790000000367）。
   *
   * pull 执行器在 `acceptExecution` 成功后调 `POST /api/executors/pull/ack`
   * 写入。`NULL` = 从未收到回执——与「回执到但已过期」必须区分，故不设默认值。
   *
   * 为什么它不是 `startTime` 的别名：`startTime` 在 claim/派发时由另一条写路径
   * 写入（那时执行器还未必接受），本列回答的是「执行器**确认接单**」这一事实；
   * 两者混用会让 stale sweep 无法区分「派了但没人领取」与「已领取但没回调」。
   */
  @Column({ type: "timestamptz", nullable: true })
  claimedAt: Date | null;

  /**
   * 回执对应的尝试世代——必须与 `attemptSeq` 联判才表示「**本次**尝试已 ack」。
   *
   * 为什么不能只存 `claimedAt`：claim 会把 `attemptSeq` 自增（见上），而 claim
   * 的写路径在本列之外（`task.processor`）；若只看时间戳，重投后的**新回合**
   * 会被误判成「已 ack」而永远不进 stale 候选。带上世代后，旧回执在下一次
   * claim 时**自动失效**（`claimedAttemptSeq !== attemptSeq`），无需改 claim 写路径。
   *
   * `NULL` = 从未收到回执；与 `claimedAt` 同批写入，二者要么都有值要么都为 NULL。
   */
  @Column({ type: "int", nullable: true })
  claimedAttemptSeq: number | null;

  /**
   * 执行快照：本次 claim 派发时任务的 executeMode（single / broadcast）。
   *
   * 为什么必须是**执行行自己的快照**而不是读 `task.executeMode` 当前值：任务在
   * 执行途中改模式时，历史执行的语义不可随之改变。回调侧据此释放广播占坑，
   * 若读当前值，改成 single 后所有在途广播执行都不再释放 → 槽位永久泄漏；
   * 反向改成 broadcast 又会让单播执行多减一次 → 容量虚低、超发任务。
   *
   * NULL = 迁移前存量行 / 快照缺失：此时回调按非广播处理（与引入本列前逐字节
   * 一致），绝不回读任务当前配置去猜。与 attemptSeq 同批在 claim 的原子 UPDATE
   * 上写入，因此与「这次是第几回合」共享同一个 winner 语义。
   */
  @Column({ type: "varchar", length: 16, nullable: true })
  executeMode: string | null;

  /**
   * 执行快照：本次派发是否为广播（claim 时由 executeMode 推导）。
   *
   * 与 `executeMode` 同批写入、同语义：回调只读本列释放每个执行器的广播坑，
   * 不读任务当前模式。NULL 的可空性与 executeMode 一致（存量行不回填，
   * 无法可靠还原历史模式，保守按非广播处理）。
   */
  @Column({ type: "boolean", nullable: true })
  isBroadcast: boolean | null;

  /**
   * 广播扇出**目标集合**（迁移 1790000000202）：本次广播实际接单的执行器
   * `executors.id` 数组。correctness-security #3 的根治面。
   *
   * ## 为什么必须落这一列（而不是继续用 `executorId` / `executorAddress`）
   *
   * 一个执行行的「执行器身份」列只能写**一个**值，而广播按定义扇出 N 台。
   * 此前 `dispatchBroadcast` 干脆两列都不写 ⇒ 下游三处全部瞎：
   *   1. `collectRunningLiveness` 在「两者皆空」处 `continue` ⇒ 机队还在跑也
   *      判不出活着 ⇒ 超阈值被置 TIMEOUT/FAILED + kill 空转 + 再广播一次
   *      （**真双跑**）；
   *   2. `notifyExecutorKill(exec.id, null, null)` 恒 no-op ⇒ 想杀也杀不到；
   *   3. 产物上传鉴权因 `executorAddress` 为空恒 403 ⇒ 广播任务永远传不了产物。
   *
   * ## 值的形状与去重键
   *
   * `string[]`（jsonb 数组），元素是 `executors.id`（**稳定主键**）。地址**不**
   * 作为集合元素：ADR-017 阶段 3 起 pull 模式允许同址多行并存
   * （`uq_executors_address` 已收窄为 partial），地址不再唯一指代一台执行器；
   * 地址只在消费侧作为「读出来做寻路」用，**去重键恒为 id**。
   *
   * ## NULL 语义（为什么不回填）
   *
   * `NULL` = 「未知 / 非广播目标」：存量行（本迁移之前派发的广播）与单播行都
   * 是 NULL。存量广播行**不回填**——扇出目标在派发当时就没落库，事后无从可靠
   * 还原，编一个出来就是假装知道。消费侧对 NULL 一律按「没有目标集合」处理，
   * 行为与引入本列前**逐字节一致**（sweep 侧仍走 `broadcastRowExclusion()` 的
   * 收窄形态：没有目标集合的广播行不参与 stale 自动恢复）。
   *
   * ## 写入时机
   *
   * `dispatchBroadcast` 在**扇出结果确定后**赋值（只含真正接单的目标），由
   * `task.processor` 的 ownedPatch 与派发结果同批落库；`claim` 时重置为 NULL
   * （新回合的目标集合必须由本回合重新写，绝不沿用上一回合的）。
   */
  @Column({ type: "jsonb", nullable: true })
  broadcastTargetIds: string[] | null;

  /**
   * RT-BUDGET-01：**本行为什么被重试**（`user` / `internal`）。
   *
   * NULL 的三种合法来源，都是「不假装知道」而不是漏写：
   * - 非重试行（首次触发/扇出/人工重跑直接建行）：它们不是"某次重试"；
   * - 迁移前的存量重试行：当时没有这一列，历史无法还原；
   * - 由不经过 ExecutorService.scheduleRetryAfterRecovery 的路径建的行。
   *
   * 读侧的 NULL 语义**保守**：NULL 行在两类预算上都被看作「已经用掉了
   * `retryCount` 格」（见 ExecutorService.retryBudgetExhausted 的注释）——
   * 方向是"宁可少给一次重试，也不凭猜测多给一次"（多给 = 静默多跑一次副作用）。
   */
  @Column({ type: "varchar", length: 16, nullable: true })
  retryKind: ExecutionRetryKind | null;
  /**
   * RT-BUDGET-01：本行之前**已由用户类失败消耗掉**的重试次数（累计链式计数）。
   *
   * 为什么用「用户已用」这一列表达拆分（而不是再加第三个计数器）：每条重试恰属
   * 一类，故 internal 已用 = `retryCount`（总数，语义不变）− `retryUserCount`
   * （≥0 截断），两个预算都能从行内数据精确还原，且不改变 `retryCount` 的既有
   * 口径（attempts 扣减、退避指数、读面展示都与改动前逐字节相同）。
   *
   * NULL = 存量行/未记录（迁移不做回填）：读侧按「全部已用」保守处理，与迁移前
   * 的单预算判定逐字节等价。
   */
  @Column({ type: "int", nullable: true })
  retryUserCount: number | null;
  @Column({ nullable: true }) errorMessage: string;
  @Column({ type: "varchar", nullable: true })
  failureReason: ExecutionFailureReason | null;
  /** Wave 100（迁移 1790000000465）：取消主体（登录用户名/actor；系统自动收口为 NULL）。 */
  @Column({
    name: "cancelled_by",
    type: "varchar",
    length: 128,
    nullable: true,
  })
  cancelledBy: string | null;
  /** Wave 100：结构化取消原因（CHECK 白名单；历史行 NULL 不臆造）。 */
  @Column({
    name: "cancel_reason",
    type: "varchar",
    length: 32,
    nullable: true,
  })
  cancelReason: CancelReason | null;
  /** Wave 100：有界补充文本（可选）。 */
  @Column({ name: "cancel_reason_detail", type: "text", nullable: true })
  cancelReasonDetail: string | null;
  /**
   * 改动2（可观测性补齐）：执行器回调上报的原始进程退出码（nullable=未上报）。
   * failureReason 是由 errorMessage/logs/exitCode 推断的分类，本列保留原始
   * 退出码用于失败溯源；幂等迁移见 migrations/1788800000000-AddExecutionExitCode.ts。
   */
  @Column({ type: "int", nullable: true }) exitCode: number | null;
  @Column({ type: "text", nullable: true }) aiAnalysis: string;
  /**
   * FEAT-05: 执行产物清单（见 ExecutionArtifact）。nullable=无产物/未上报。
   * 幂等迁移见 migrations/1789600000000-AddExecutionArtifacts.ts。
   */
  @Column({ type: "jsonb", nullable: true })
  artifacts: ExecutionArtifact[] | null;
  @Column({ nullable: true }) triggerType: string;
  /**
   * ADR-048（迁移 1790000000230）：执行触发来源的事实源。
   *
   * `triggerType` 保留为兼容粗分类（manual/cron/webhook/api/dependency）；
   * 本列回答「谁触发的」：human / agent / schedule / webhook / dependency /
   * system。NULL = 迁移前存量行或未接线的旧调用点，读面按 triggerType 回退。
   */
  @Index("idx_task_executions_trigger_source")
  @Column({
    name: "trigger_source",
    type: "varchar",
    length: 16,
    nullable: true,
  })
  triggerSource: ExecutionTriggerSource | null;
  /**
   * ADR-048：触发主体快照（actorType / actorId / actorLabel / principalId /
   * apiKeyId / agentSessionId / client）。NULL = 存量行或旧调用点。
   */
  @Column({ name: "trigger_context", type: "jsonb", nullable: true })
  triggerContext: ExecutionTriggerContext | null;
  /**
   * ADR-048：一次业务请求贯穿多次触发的关联 id。无上游时由服务端生成；
   * 依赖扇出等有父执行的路径继承父行。NULL = 迁移前存量行。
   */
  @Index("idx_task_executions_correlation_id")
  @Column({ name: "correlation_id", type: "uuid", nullable: true })
  correlationId: string | null;
  /**
   * ADR-048：直接因果父执行 id（依赖扇出=上游执行）。NULL = 无父。
   */
  @Index("idx_task_executions_parent_execution_id")
  @Column({ name: "parent_execution_id", type: "uuid", nullable: true })
  parentExecutionId: string | null;
  @Column({ nullable: true }) taskVersion: string;
  /**
   * OBS-01: W3C trace-id（traceparent 头的 trace-id 段，32 hex）。
   * 触发/入队侧生成（OTEL_ENABLED=true 时），dispatch traceparent 头透传
   * 执行器，终态行携带供 UI 展示与 Jaeger/Tempo 检索。NULL=追踪未开启或旧数据。
   * 迁移见 migrations/1789900000003-AddExecutionTraceId.ts。
   */
  @Column({ type: "varchar", length: 64, nullable: true }) traceId:
    string | null;
  /** QA-08: DB 已有列（迁移 1790000000040, uuid NULL），实体此前漏声明。 */
  @Column({ type: "uuid", nullable: true }) agentSessionId: string | null;
  /**
   * FEAT-22 方案 A v1 配套观测：派发时刻解析的应用包与版本（仅 zip 渠道，
   * git/glue 渠道恒 NULL）。任务执行永远跑应用「当前上传版本」——dispatch
   * 那一刻解析 applications.packageUrl（30s 正缓存）附加到下发载荷，执行器
   * 每次现下载。执行行此前不记录"本次到底用的哪个包/哪个版本"，应用连续
   * 上传多版后历史执行的版本不可回溯（「这台设备上次跑的是 v1 还是 v2」
   * 只能靠猜）。NULL=非 zip 渠道 / 解析失败（失败另有 failureReason）。
   * 迁移见 migrations/1790000000046-AddExecutionResolvedPackage.ts。
   */
  @Column({ type: "varchar", nullable: true }) resolvedPackageUrl:
    string | null;
  @Column({ type: "varchar", nullable: true }) resolvedPackageVersion:
    string | null;
  @CreateDateColumn() createdAt: Date;

  /**
   * NETOPT-3②（迁移 1790000000030）：依赖扇出完成标记（旁路标记，非终态、
   * 不参与 A1 状态机）。NULL = SUCCESS 终态已落定但扇出未确认完成——重复
   * 回调必须重放 triggerDependentTasks；非 NULL = 扇出全部成功，重放不再
   * 进行。仅 TaskService 在扇出全部成功后条件写入（depsFiredAt IS NULL →
   * now），失败/部分失败刻意不落，留 NULL 供重放与观测。
   */
  @Column({ type: "timestamptz", nullable: true })
  depsFiredAt: Date | null;

  /**
   * MUTEX-01（迁移 1790000000044）：创建执行时从 task→application 带下的
   * **互斥组快照**（无 FK）。调度侧互斥判定只读本列：
   * - 非空 → dispatch 占坑时检查「同设备同组占用 < 组内并发数」，满了置
   *   waiting 排队；
   * - NULL → 不参与互斥，派发行为与引入前逐字节一致。
   * 为什么是快照而不是运行时 join：占用判定是热路径单表查询；且组被删
   * （应用 FK SET NULL）后在途执行仍按创建时的组语义走完，历史不失真。
   */
  @Column({ type: "uuid", nullable: true }) mutexGroupId: string | null;

  /**
   * R-P0-007: Optimistic lock version for preventing concurrent updates
   *
   * S3-C5 的收尾协调记录（attempt/leaseOwner/leaseExpiresAt/controllerBootId/
   * recoveryHistory）**刻意不放在本实体上**，而是独立表 `execution_finalizations`
   * （实体见 `execution-finalization.entity.ts`）。原因有两条，都能机械复核：
   * ① 本仓有「实体列 ⊆ 执行读 DTO 声明」的机械不变量
   *    （`__tests__/execution-executor-id.dto.spec.ts`）。加列会把内部收尾细节
   *    （leaseOwner/controllerBootId/recoveryHistory）发布进公开执行响应契约，
   *    并迫使重生成 openapi.json 与 admin-web 的生成物；
   * ② 该表的写者只有 stale sweep 一个，竞争面与终态写路径不重叠。
   */
  @VersionColumn({ default: 1 }) version: number;
}
