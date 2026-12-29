import {
  Injectable,
  Logger,
  ConflictException,
  ForbiddenException,
  Inject,
  Optional,
  forwardRef,
  OnModuleInit,
} from "@nestjs/common";
// LANG-ERR-01: 用户可见失败一律抛 AppError（稳定码 + 结构化参数），文案由前端
// 按用户语言翻译；`zh` 仅作不翻译消费者（CLI/MCP/日志/落库）的兜底。
import { AppError } from "../../common/errors/app-error";
// R32-B1：执行类写面的「判定不可用」必须抛出稳定码（503），故按规范用取值形态。
import { ErrorCode } from "../../common/errors/error-codes";
// 失败归因的**共享裁决入口**——回调路径与派发失败路径共用同一份判据与顺序。
import { InjectRepository } from "@nestjs/typeorm";
import {
  assertAndPinExecutorUrl,
  assertSafeGitRepoUrl,
  pinnedAxiosConfig,
} from "../../common/utils/safe-http.util";
// A2-B: 属主/项目角色校验的运行时证据落点
import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import { attachMissingLogsRetentionHint } from "./task-execution-logs-retention.util";
import {
  DataSource,
  // A6b：登记与执行行落库同一事务 ⇒ 需要事务内的 EntityManager 形参类型
  EntityManager,
  And,
  ILike,
  In,
  IsNull,
  Not,
  Or,
  Repository,
} from "typeorm";
import { InjectQueue } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import { ConfigService } from "@nestjs/config";
import { createHash } from "node:crypto";
import {
  Task,
  TaskStatus,
  TaskTriggerType,
  TaskRuntime,
  TaskCodeSource,
  ExecuteMode,
  BlockStrategy,
  normalizeTaskPriority,
} from "./entities/task.entity";
import { UserRole } from "../users/entities/user.entity";
import { assertPinnedNodeOwner } from "../node/personal-node-dispatch";
// W40-8（r76 X-8）：执行级「本次改派」协作者（判据/授权两道闸/幂等/补偿与全部
// 注释都在那个文件；本文件只留一行委托，因为 check-size-caps 的余量只有 2 行）。
import { RetryExecution } from "./retry-execution.collaborator";
import type { RetryExecutionCall } from "./retry-execution.collaborator";
// Round16 读面过滤：只读复用绑定服务的 listBoundExecutorIds（不改绑定服务）。
import type { ExecutorBindingService } from "../executor/executor-binding.service";
import {
  TaskExecution,
  ExecutionStatus,
  ExecutionFailureReason,
  type ExecutionTriggerContext,
} from "./entities/task-execution.entity";
// A1: 终态跃迁（条件 UPDATE + RETURNING + 驱动兜底）的单一入口。
import {
  OPEN_EXECUTION_STATUSES,
  transitionToTerminal,
  transitionOneToTerminal,
} from "./execution-terminal";
// MUTEX-01：互斥组快照解析（执行创建时从 task→application 带下）。
import { resolveTaskMutexGroupId } from "./execution-mutex";
// N-14：blockStrategy 闸门（与调度路径共享，比较维度=任务+参数）
import {
  applyBlockStrategyGate,
  canonicalizeParams,
  releaseExecutorSlotByAddress,
  releaseExecutorSlotById,
  releaseBroadcastSlotByAddress,
} from "./block-strategy-gate"; // A4: DB 优先级(4=紧急) → BullMQ 出队优先级(1=最高)的方向换算。
import { toBullPriority } from "../../common/utils/task-priority.util";
import { ExecutionLogLine } from "./entities/execution-log-line.entity";
import { TaskVersion } from "./entities/task-version.entity";
// ARTIFACTS-INDEX-46: 产物元数据索引行（跨模块 forFeature 同款纪律——只
// import 实体类，TypeORM 元数据无运行时依赖环，注册在 task.module.ts）。
import { ExecutionArtifactRow } from "../artifacts/entities/execution-artifact.entity";
// python_task_multiversion（FR-19 / AC-19a）：zip 来源的 runtime 一致性校验
// 需读 applications 行。**刻意经 dataSource.getRepository(Application)** 而非
// @InjectRepository：ApplicationModule imports forwardRef(() => TaskModule)，
// 在 TaskModule 里 import ApplicationModule 会构成模块环；dataSource 已注入
// （见构造器），且先例同 scheduler.service.ts:726 的 getRepository(Executor)。
// 只 import 实体类（TypeORM 元数据，无运行时依赖环）——与 task.module.ts 的
// ExecutionReport / Project 跨模块 forFeature 同款纪律。
import { Application } from "../application/entities/application.entity";
import { CreateTaskDto } from "./dto/create-task.dto";
import { UpdateTaskDto } from "./dto/update-task.dto";
import { TriggerTaskDto } from "./dto/trigger-task.dto";
// FEAT-RENAME：名称的服务层守卫（编程式调用方绕过全局 ValidationPipe，见 create()）。
import { describeTaskNameProblem } from "./dto/task-name.constraint";
// E-1: 任务定义导入/导出（纯函数层：白名单装配/映射/重名后缀推导）
import {
  buildTaskExportResult,
  importNameCandidate,
  mapExportToCreateDto,
  TASK_IMPORT_MAX_NAME_CONFLICTS,
  type TaskExportResult,
  type TaskImportResult,
} from "./task-definition.util";
import { ImportTaskDto } from "./dto/task-definition-import.dto";
// cron 写边界规范化：裸 n/step（POSIX 语义）等价改写为调度器可注册的规范式
import { normalizeCron5Field } from "./cron-normalize.util";
// T2-B4 第一刀：执行记录读面与导出协作者（纯读簇）。
import { ExecutionRead } from "./execution-read.collaborator";
// T2-B4 第二刀：回调处理与终态事件协作者。
import { ExecutionCallback } from "./execution-callback.collaborator";
// T2-B4 第三刀：执行日志读面与写入协作者。
import { ExecutionLog } from "./execution-log.collaborator";
// T2-B4 第四刀：任务版本快照 + 依赖图校验协作者。
import {
  TaskVersioning,
  type SaveVersionOptions,
} from "./task-version.collaborator";
// T2-B4 收尾刀：执行日志读面协作者（分页 / SSE / AI 分析）。
import { ExecutionLogRead } from "./execution-log-read.collaborator";
// E-02（D-33）：日志读面主体判定入口的入参类型（JWT 会话 / API-Key 联合）。
import type { RequestUser } from "../../common/interfaces/auth-user.interface";
// R284-LOGPURGE-01：日志保留期配置服务（@Optional + 置尾 ⇒ 既有 11 处位置装配不错位）
import { SystemConfigService } from "../config/config.service";
// A6b：与调度器同源的「下一个 cron 落点」计算（登记侧与消费侧共用同一实现）
import { computeNextCronFirePoint } from "./fire-point.util";
// T2-B4 收尾：23505 判据与约束名读取的**唯一事实源**（收尾前有三份副本，
// 各自漂移的风险高于「重复」本身）。
import {
  isUniqueViolation,
  uniqueConstraintName,
} from "../../common/utils/pg-unique-violation.util";
import { PaginationDto, paginate } from "../../common/dto/pagination.dto";
import {
  ListTasksQueryDto,
  TASK_PROJECTION_WHITELIST,
} from "./dto/list-tasks-query.dto";
// T2-B4 第一刀：执行列表读投影与 CSV 导出实现已迁至 `ExecutionRead` 协作者
// （`execution-list-projection` / `execution-csv` / `csv-export.util` 的 import
// 随之迁走）。本文件不再需要它们。
// rt-3：终态事件载荷只带日志首行摘要（硬切 500，与告警 errorSummary 共用同一
// 常量/函数）；事件广播不传日志全文，全文留在 DB/S3 数据面。
import { logHeadOf } from "../../common/utils/execution-summary.util";
// §2.1 游标分页：keyset 游标的编解码（纯函数，非法输入一律 400 VALIDATION_FAILED）。
// 推广到 GET /tasks 后**只有一份实现**——`*KeysetCursor*` 是通用名，
// `*ExecutionCursor*` 是 executions 端点沿用下来的别名（转调，不是副本）。
import {
  decodeKeysetCursor,
  nextKeysetCursor,
} from "../../common/utils/keyset-cursor.util";
import {
  isValidRuntimeVersionFormat,
  isRuntimeVersionSupported,
  buildUnsupportedVersionMessage,
} from "./runtime-version.util";
import { SchedulerService } from "../scheduler/scheduler.service";
import { AiService } from "../ai/ai.service";
// ARCH-30: on-demand 分析同走服务化封装（重试 + autoflow_ai_analysis_total
// 指标 + fail-open），processor 直调点与手动分析点共用同一降级/观测策略。
import { AiAnalysisService } from "../ai/ai-analysis.service";
import { ExecutorService } from "../executor/executor.service";
// R-28（DEEP_REVIEW 0ef3bbe）: 依赖触发链路补审计。TaskService 此前不注入
// AuditService（notifyCallbackFailure 审计已迁 listener）；此处仅为「依赖触发
// 无 user 主体、绕过控制器审计」的系统动作补 best-effort 审计。@Optional 与
// eventBus/projectAccess 同先例——存量单测未提供时降级 null，主链不变。
import {
  AuditService,
  // NETOPT-3⑤: API-09 的 LIKE 元字符转义 util 第三处落点（同模块函数导入，
  // 不新增依赖）——getAllExecutions 的 taskName/executorAddress 两个 ILIKE
  // 此前直接 `%${input}%` 裸插值，`_`/`%` 被当通配符，搜索结果静默变宽。
  escapeLikePattern,
} from "../audit/audit.service";
// ARCH-21: 领域事件总线——终态事件（execution.completed/failed）发布入口。
// 主链由此与 NotificationService 彻底解耦（验收红线：本文件不再 import 它）。
import { DomainEventBus } from "../../common/services/domain-event-bus.service";
import {
  DOMAIN_EVENTS,
  ExecutionTerminalEventPayload,
} from "../../common/events/domain-events";
// ARCH-21: AuditService import 随注入移除（唯一消费方 notifyCallbackFailure 已迁监听器）。
import { S3LogStorage } from "./log-storage/s3-log-storage";
// SEC-02: 任务级 secrets 落库加密 / 读脱敏 / 派发解密的统一入口
import { SecretsCryptoService } from "../../common/secrets/secrets-crypto.service";
// AUTH-01: 默认项目 uuid（"default" 过滤映射目标，与迁移 1790000000008
// 回填值共享同一常量出处 project.entity.ts）。
import { DEFAULT_PROJECT_ID, Project } from "../project/project.entity";
// AUTH-02: 项目级角色（写面/执行类写面归属判定）
import {
  ProjectAccessService,
  type ProjectRoleResolution,
} from "../project/project-access.service";
// CORE-04: 超时策略归一化（DTO 边界之外的运行态兜底——编程式/旧数据形态）
// FIX-3.1: timeoutWarnThresholdMs 首次接入运行期消费点（超时预警，见
// maybeNotifyTimeoutWarning）。
import {
  normalizeTimeoutAction,
  normalizeTimeoutWarnRatio,
  timeoutWarnThresholdMs,
} from "./timeout-policy.util";
// FIX-4.2: 执行终态唤醒（Redis pub/sub）——webhook 同步等待的事件化通道。
import { ExecutionWakeService } from "./execution-wake.service";
// FIX-3.1: 超时预警的每执行至多一次 SETNX 闸（acquireLock 即 SET NX+TTL）。
import {
  RedisLockService,
  // B-5: 闸门 TOCTOU 锁（Lock 仅为类型引用）
  Lock,
} from "../../common/services/redis-lock.service";

/**
 * B-5（调度域审计）：触发闸门 TOCTOU 锁的 TTL（毫秒）。持锁窗口只需覆盖
 * 「闸门检查 + 执行行落库」——秒级即可；进程崩溃时锁随 TTL 自然过期，不
 * 会像去重锁那样刻意滞留。
 */
export const TRIGGER_GATE_LOCK_TTL_MS = 5_000;
/**
 * FIX-3.1（ARCH-21 红线的**显式例外**）：NotificationService 重新进入本文件。
 * ARCH-21 红线针对的是「终态事件 → 通知」主链解耦——该链路仍走事件总线
 * （emitTerminalEvent → ExecutionEventsListener），未被破坏。本次新增的是
 * 另一条独立旁路：运行中执行的超时预警（用户指令指定直调
 * NotificationService.notifyTimeout；A-11 起签名扩展了可选 alarmChannels
 * 尾参用于与失败告警同源渠道路由，缺省行为不变）。约束自我收紧为：
 * 仅 maybeNotifyTimeoutWarning 一个调用点、fire-and-forget、任何失败吞掉、
 * 不进入任何终态写路径。
 */
import { NotificationService } from "../notification/notification.service";
// OBS-03: 日志行级别推断（纯函数）——写入落库 + S3 读取后过滤共用同一实现
// CORE-02: 重试退避抖动——±20% 摊开同时刻重试，避免 thundering herd
import { jitteredRetryDelayMs } from "./retry-backoff.util";
// OBS-04: 执行时间线映射（纯函数）——report 端点与 mcp-server timeline 同语义
// OBS-04: execution_reports 当日聚合行读侧（写方为 MetricsService.generateReport）
import { ExecutionReport } from "../metrics/entities/execution-report.entity";
// 可观测性补齐轮：运行时计数器埋点入口（模块级纯内存自增，无模块环，
// 见 metrics/runtime-metrics-entry.ts 注释）。
import {
  recordRuntime,
  setRuntimeGauge,
} from "../metrics/runtime-metrics-entry";
// OBS-01: OpenTelemetry 追踪（@Global；OTEL_ENABLED=false 时全方法短路）
import { TracingService } from "../../common/tracing/tracing.service";

/**
 * TASK-007: 依赖环检测的深度/访问节点上限。数据库中若存在超长依赖链
 * （例如 100 层），无上限的逐层递归会触发串行 N+1 查询，构成 DoS 向量；
 * 超过上限直接抛 BadRequestException("dependency chain too deep")。
 */
export const MAX_DEPENDENCY_DEPTH = 64;

/**
 * F-03（本轮审计）: findAll 的排序字段白名单。
 *
 * 只放行 **Task 实体真实存在的可排序列**（逐一核对 task.entity.ts 列清单）——
 * TypeORM 的 order 键非法会直接抛错，白名单让"请求即 400"且语义清晰，同时
 * 防止未来给 order 键传入任意表达式（order 键注入面收口）。priority 为 PG enum
 * label（'low'/'normal'/'high'/'critical'），按 label 排序是稳定可用的。
 */
const TASK_SORT_WHITELIST = [
  "id",
  "name",
  "status",
  "runtime",
  "runtimeVersion",
  "triggerType",
  "timeout",
  "maxRetry",
  "priority",
  "lastTriggerTime",
  "estimatedDurationSec",
  "createdAt",
  "updatedAt",
] as const;

type TaskSortKey = (typeof TASK_SORT_WHITELIST)[number];

/**
 * R4-P3: 依赖扇出短窗 DB claim 的窗口（毫秒）。只需覆盖"两个上游回调
 * 并发完成、双方 checkDependencies 都判满足"的竞态窗口；10s 足够，
 * 同时把对 tasks.lastTriggerTime 共享语义的影响压到最小（见
 * dependency-claim.util.ts 头注的权衡说明）。
 */
export const DEPENDENCY_TRIGGER_CLAIM_WINDOW_MS = 10_000;

// B-6: 依赖满足判定/扫描上限迁至 dependency-gate.util（scheduler misfire
// 补偿闸共用）；此处保留 re-export 维持既有 import 面（task.service.spec 等）。
// R7 task-31①: 扇出路径改用 批读闸（areDependenciesSatisfiedBatch）+ 批量 claim
// （dependency-claim.util）——单任务版 areDependenciesSatisfied 仍是 scheduler
// misfire 闸的唯一实现，两条路径共用 isDependencyStatusSatisfied 判定谓词。
import {
  areDependenciesSatisfied,
  MAX_DEPENDENCY_EXECUTION_SCAN,
} from "./dependency-gate.util";
import {
  resolveDependencyClaimForTask,
  resolveDependencyFanoutBatch,
  toFanoutTask,
} from "./dependency-claim.util";
import { ClaimExecutionWatch } from "./dependency-fanout-observability.util";
import { loadPrevLastTriggerTimes } from "./dependency-fanout-prev-read.util";
import { triggerClaimedDependent } from "./dependency-fanout-exec.util";
import {
  buildDependencyTriggerContext,
  prepareExecutionTriggerProvenance,
  saveExecutionWithTriggerProvenance,
  toExecutionTriggerColumns,
} from "./execution-trigger.util";
export { MAX_DEPENDENCY_EXECUTION_SCAN };

/**
 * FEAT-21: 依赖触发链的上游结果透传（opt-in）。
 *
 * triggerDependentTasks 此前以 this.trigger(task.id, {}) 触发下游——下游永远
 * 拿不到上游的执行结果，"跑应用 → 依赖任务回写结果"这类链在平台内串不起来。
 * 透传走 **opt-in 哨兵**而非无条件注入：下游任务 params 里值为 `$upstream`
 * （整个上游上下文对象）或 `$upstream.<dot-path>`（取上下文字段，路径落空
 * 归 null）的字符串在触发时被替换。未声明哨兵的下游行为逐字节不变——
 * 不注入即不走 dto.params 覆盖语义，仍用任务默认 params。
 */
// B-9: TASK_PARAMS_MAX_BYTES 迁至 params-size.util（DTO 校验器共用，避免
// DTO → service 模块环）；此处 re-export 维持既有 import 面（task-webhook 等）。
import { TASK_PARAMS_MAX_BYTES } from "./params-size.util";
export { TASK_PARAMS_MAX_BYTES };

/**
 * `GET /tasks/executions/export` 的行上限（安全阀）。
 *
 * 取 5 万而不是对齐审计导出的 1 万：执行记录是**按天增长、按 90 天硬删**的
 * 运维事实表，1 万行在中等规模的实例上连三天都不到，导出会变成"永远被截断"
 * ——一个永远触发截断提示的能力等于没有能力。5 万行 × 平均 300 字节 ≈ 15 MB，
 * 对一个手动触发的 ADMIN 导出是可接受的量级；真需要更多请按 `startTime`/
 * `endTime` 分段导出（那是有意义的切分，OFFSET 式的"第 N 页"不是）。
 */
export const EXECUTION_EXPORT_ROW_CAP = 50_000;

export const UPSTREAM_SENTINEL = "$upstream";

export interface UpstreamExecutionContext {
  executionId: string;
  status: string;
  result: Record<string, unknown> | null;
  errorMessage: string | null;
  failureReason: string | null;
  startTime: Date | null;
  endTime: Date | null;
  duration: number | null;
  executorAddress: string | null;
  exitCode: number | null;
}

/** 从上游执行行取透传上下文（结构化子集——logs 等大字段不进扇出路径）。 */
export function buildUpstreamContext(exec: {
  id: string;
  status: string;
  result?: Record<string, unknown> | null;
  errorMessage?: string | null;
  failureReason?: string | null;
  startTime?: Date | null;
  endTime?: Date | null;
  duration?: number | null;
  executorAddress?: string | null;
  exitCode?: number | null;
}): UpstreamExecutionContext {
  return {
    executionId: exec.id,
    status: exec.status,
    result: exec.result ?? null,
    errorMessage: exec.errorMessage ?? null,
    failureReason: exec.failureReason ?? null,
    startTime: exec.startTime ?? null,
    endTime: exec.endTime ?? null,
    duration: exec.duration ?? null,
    executorAddress: exec.executorAddress ?? null,
    exitCode: exec.exitCode ?? null,
  };
}

/**
 * G2（对照调研 S7 §2 G2 · Hatchet `initial_state='CANCELLED'`）：给「因上游失败
 * 而**没跑**」的下游执行行写一句可直接复核的原因。
 *
 * 为什么这行不是「失败」而是「取消」：没有任何进程跑过它——`errorMessage` 装的
 * 不是本任务的报错，而是「**谁**把我按下了、**为什么**」。三个要素缺一，运维就
 * 得回去翻上游的历史：上游**任务 id**（哪条边）、上游**执行 id**（哪一次）、
 * 上游**终态**（failed 还是 timeout/killed/cancelled）。
 *
 * 原因部分复用 `buildUpstreamContext` 的三个字段（errorMessage / failureReason /
 * exitCode）——这正是我们比 Hatchet 强的一维（它的 on-failure task 只拿
 * `finishedTaskRunIds()`，失败原因被包进 DAG 整体错误串、被取消的父输出不可见）。
 * **实现 G2 时不许把这一维丢掉**。
 *
 * 长度：上游 errorMessage 可能是几百 KB 的堆栈，`task_executions.errorMessage` 是
 * 无长度上限的 varchar——不截断会让一次扇出把几十 MB 文本写进执行历史表，故按
 * `UPSTREAM_CANCEL_REASON_MAX` 截断并显式标注（截断必须留痕，不能让读者以为
 * 原文就这么短）。
 */
export const UPSTREAM_CANCEL_REASON_MAX = 1000;

export function buildUpstreamCancellationMessage(params: {
  upstreamTaskId: string;
  upstreamStatus: string;
  executionId?: string | null;
  /** 本任务 `dependencies` 里指向该上游的键（显示名）——多上游时用于定位是哪条边。 */
  dependencyKeys?: readonly string[];
  errorMessage?: string | null;
  failureReason?: string | null;
  exitCode?: number | null;
}): string {
  const exec = params.executionId ? ` 的执行 ${params.executionId}` : "";
  const keys = params.dependencyKeys?.length
    ? `（依赖键：${params.dependencyKeys.join(", ")}）`
    : "";
  const head =
    `因上游失败而未执行：上游任务 ${params.upstreamTaskId}${exec} 以 ${params.upstreamStatus} 结束${keys}` +
    `；本任务未声明 runOnUpstreamFailure（失败边），故不触发执行，执行行按 cancelled 记录`;

  const detail: string[] = [];
  if (params.failureReason)
    detail.push(`failureReason=${params.failureReason}`);
  if (typeof params.exitCode === "number") {
    detail.push(`exitCode=${params.exitCode}`);
  }

  const raw = (params.errorMessage ?? "").trim();
  const err =
    raw.length > UPSTREAM_CANCEL_REASON_MAX
      ? `${raw.slice(0, UPSTREAM_CANCEL_REASON_MAX)}…（上游 errorMessage 已截断）`
      : raw;

  return [
    head,
    detail.length > 0 ? `（${detail.join(", ")}）` : "",
    err ? `上游原因：${err}` : "",
  ]
    .filter((part) => part.length > 0)
    .join("；");
}

/** walk 内部标记："该字符串不是哨兵，原样保留"。 */
const SENTINEL_SKIP = Symbol("sentinel-skip");

/**
 * G6 第二步：按**依赖别名**取上游输出——`$upstream("别名")` /
 * `$upstream("别名").result.foo`。
 *
 * 为什么需要：legacy `$upstream` 只透传「本次触发扇出的那一个上游」的上下文，
 * 无法表达「这条边传哪个上游的哪个字段」。别名 = `dependencies` 的键
 * （显示名），因此不需要迁移、不影响 GIN 索引。
 *
 * 解析期不做「别名必须存在」的强校验：dependencies 与 params 可分次 PATCH，
 * 校验会把「先存 params 后存依赖」的正常编辑顺序判 400。运行时未知别名解析为
 * null（显式缺失，脚本侧可判断），而不是保留哨兵字符串（那会被当普通参数）。
 */
const UPSTREAM_ALIAS_SENTINEL_RE =
  /^\$upstream\("([^"\\]{1,64})"\)(?:\.([A-Za-z0-9_.-]+))?$/;

/** 解析 `$upstream("alias")[.path]`；非该形态返回 null。 */
function parseUpstreamAliasSentinel(
  value: string,
): { alias: string; path: string | null } | null {
  const m = UPSTREAM_ALIAS_SENTINEL_RE.exec(value);
  if (!m) return null;
  return { alias: m[1], path: m[2] ?? null };
}

/** params 是否声明了**别名**哨兵（扇出侧据此决定是否批量取上游执行行）。 */
export function paramsDeclareUpstreamAlias(
  params: Record<string, unknown> | null | undefined,
): boolean {
  if (!params) return false;
  const walk = (node: unknown): boolean => {
    if (typeof node === "string")
      return parseUpstreamAliasSentinel(node) !== null;
    if (Array.isArray(node)) return node.some(walk);
    if (node !== null && typeof node === "object") {
      return Object.values(node).some(walk);
    }
    return false;
  };
  return walk(params);
}

/**
 * 深遍历判定 params 是否声明了 $upstream 哨兵（含 dot-path 变体）。
 * triggerDependentTasks 用它做**查询门**：本批下游无人 opt-in 时不读上游
 * 执行行——无声明场景连一笔查询都不产生（存量扇出逐字节零变化）。
 */
export function paramsDeclareUpstreamSentinel(
  params: Record<string, unknown> | null | undefined,
): boolean {
  if (!params) return false;
  const walk = (node: unknown): boolean => {
    if (typeof node === "string") {
      return (
        node === UPSTREAM_SENTINEL ||
        node.startsWith(`${UPSTREAM_SENTINEL}.`) ||
        parseUpstreamAliasSentinel(node) !== null
      );
    }
    if (Array.isArray(node)) return node.some(walk);
    if (node !== null && typeof node === "object") {
      return Object.values(node).some(walk);
    }
    return false;
  };
  return walk(params);
}

/**
 * 深遍历 params，把哨兵字符串替换为上游上下文（整对象或 dot-path 取值）。
 * 未命中任何哨兵时**返回原引用**（调用方据此判定"未注入"），命中时返回
 * 深拷贝后的新对象。ctx 内的 Date 原样保留（jsonb 序列化由驱动统一处理）。
 */
export function injectUpstreamContext(
  params: Record<string, unknown> | null | undefined,
  ctx: UpstreamExecutionContext | null,
  aliases: Record<string, UpstreamExecutionContext | null> = {},
): Record<string, unknown> | null {
  if (!params) return null;
  let touched = false;
  const resolvePath = (
    root: UpstreamExecutionContext,
    path: string,
  ): unknown => {
    let cur: unknown = root;
    for (const seg of path.split(".")) {
      if (cur === null || cur === undefined || typeof cur !== "object") {
        cur = null;
        break;
      }
      cur = (cur as Record<string, unknown>)[seg];
    }
    return cur === undefined ? null : cur;
  };
  const resolveString = (value: string): unknown => {
    const alias = parseUpstreamAliasSentinel(value);
    if (alias) {
      const root = aliases[alias.alias] ?? null;
      if (!root) return null;
      return alias.path === null ? root : resolvePath(root, alias.path);
    }
    if (!ctx) return SENTINEL_SKIP;
    if (value === UPSTREAM_SENTINEL) return ctx;
    if (value.startsWith(`${UPSTREAM_SENTINEL}.`)) {
      let cur: unknown = ctx;
      for (const seg of value.slice(UPSTREAM_SENTINEL.length + 1).split(".")) {
        if (cur === null || cur === undefined || typeof cur !== "object") {
          cur = null;
          break;
        }
        cur = (cur as Record<string, unknown>)[seg];
      }
      return cur === undefined ? null : cur;
    }
    return SENTINEL_SKIP;
  };
  const walk = (node: unknown): unknown => {
    if (typeof node === "string") {
      const resolved = resolveString(node);
      if (resolved !== SENTINEL_SKIP) {
        touched = true;
        return resolved;
      }
      return node;
    }
    if (Array.isArray(node)) return node.map(walk);
    if (node !== null && typeof node === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node)) out[k] = walk(v);
      return out;
    }
    return node;
  };
  const replaced = walk(params) as Record<string, unknown>;
  return touched ? replaced : params;
}

/**
 * 失败分类判据与裁决入口的**重新导出**（兼容门面）。
 *
 * ## 为什么判据搬到了 `common/failure-classification/`
 *
 * 此前这两条判据定义在本文件里，由 `task.processor.ts`（派发失败路径）反向
 * import——于是「失败归因」这个**跨两条路径的横切概念**的物理归属处在一个
 * **业务模块**里，而它的消费者恰好是另一个业务模块（task ↔ executor 两侧都
 * 牵连）。本轮把判据与裁决一并收拢到 `common/failure-classification/`，让
 * `task.service.ts` 与 `task.processor.ts` 都只依赖那**一个**入口。
 *
 * ## 为什么这里保留 `export`
 *
 * 仓内既有 spec 与 `oidc.controller.ts` 的注释都引用这两个名字（外部可见的
 * 契约面）。**保留 re-export** ⇒ 零调用点改动，且它们从此**指向同一份实现**
 * （此前 `task.processor.ts` import 的就是这里的导出，语义不变；变的只是**物理
 * 归属**与「两条路径共用同一个裁决函数」这件事）。
 */
export {
  INTERPRETER_UNAVAILABLE_PATTERN,
  EXECUTOR_OFFLINE_PATTERN,
  SANDBOX_UNAVAILABLE_PATTERN,
  APPLICATION_MISSING_PATTERN,
  TIMEOUT_PATTERN,
  PACKAGE_FETCH_PATTERN,
  SCRIPT_ERROR_PATTERN,
} from "../../common/failure-classification/failure-patterns";

/**
 * FEAT-TRIGGER-FILTER：`GET /tasks` 的**等值过滤**列。
 *
 * 三列语义同构（列 = 值，缺省不参与）。收成常量是为了让「OFFSET/keyset 的对象
 * where」与「lastStatus 的手写 qb 链」共用同一份清单——后者是逐项镜像，此前
 * 新增一个过滤项必须记得改两处，漏一处就是某个组合下悄悄不过滤且 200。
 */
const TASK_LIST_EQUALITY_FILTERS = [
  "runtime",
  "triggerType",
  "applicationId",
] as const;

/**
 * Round16 GET /tasks 读面归属判据（全部来自真实实体列）：
 * - `ownerUserId`：Task 实体列（NF-03，create 时落 user.id）；
 * - `executorId`：Task 实体列（R6 任务级 pinning），与绑定设备 id 同域可比。
 * null = 不过滤（ADMIN / 内部调用）；userId+executorIds = OR 归属。
 */
type TaskListReadFilterUser =
  { id?: number; role?: UserRole } | null | undefined;
type TaskListReadFilter = { userId?: number; executorIds: string[] } | null;

@Injectable()
export class TaskService implements OnModuleInit {
  private readonly logger = new Logger(TaskService.name);
  /**
   * T2-B4 第一刀：**执行记录读面与导出**协作者（懒构造）。
   *
   * 懒构造：协作者需要本类的 `execRepo`/`taskRepo`/`reportRepo`，而这三个都是
   * **构造器注入**的 readonly 字段 ⇒ 必须等构造器跑完才能取到（不能放在
   * field initializer 里）。
   *
   * 缓存单例：与 `ExecutorService.maintenance` 同款（懒构造 + 单例缓存）。
   */
  private executionReadCollaborator?: ExecutionRead;

  private get executionRead(): ExecutionRead {
    if (!this.executionReadCollaborator) {
      this.executionReadCollaborator = new ExecutionRead({
        execRepo: this.execRepo,
        taskRepo: this.taskRepo,
        reportRepo: this.reportRepo,
      });
    }
    return this.executionReadCollaborator;
  }

  /**
   * T2-B4 第二刀：**回调处理与终态事件**协作者（懒构造）。
   *
   * 懒构造：协作者需要本类的 `execRepo`/`taskRepo`/`dataSource`/`eventBus` 等
   * **构造器注入**的 readonly 字段 ⇒ 必须等构造器跑完才能取到。
   *
   * 注入面**窄签名**（不把 `this` 整体传进去——否则 Facade 只是换了个名字）：
   * 每个回调只给协作者真正用到的那几个参数。逐条的「为什么留 Facade」见
   * `ExecutionCallback` 类头注的「注入面」表。
   */
  private executionCallbackCollaborator?: ExecutionCallback;

  /**
   * T2-B4 第三刀：**执行日志读面与写入**协作者（懒构造）。
   *
   * 懒构造：协作者需要本类的 `dataSource`/`execRepo`/`logLineRepo` 等
   * **构造器注入**的 readonly 字段 ⇒ 必须等构造器跑完才能取到。
   *
   * ⚠️ 注入面里 `storeLogLines` / `hasStreamedLogLines` 注入的是 **Facade 的
   * 同名转发方法**（不是协作者自己的实现）——因为既有 spec 对它们做**赋值式
   * 覆写**（`execution-attempt-seq.spec.ts:576`/`:577`、
   * `failure-classification.consumer-e2e.spec.ts:171`/`:172`）⇒ 经它们调用，
   * 覆写仍然生效（真正的写入不会发生）。
   */
  private executionLogCollaborator?: ExecutionLog;

  /**
   * T2-B4 第四刀：**任务版本快照** + **依赖图校验**协作者（懒构造）。
   *
   * 懒构造：协作者需要本类的 `taskRepo`/`versionRepo` 等**构造器注入**的
   * readonly 字段 ⇒ 必须等构造器跑完才能取到。
   *
   * 注入面**窄签名**：`patchTaskColumns` / `getVersion` /
   * `assertCanWriteProjectAware` / `schedulerService` / `maxDependencyDepth`
   * 留 Facade（各属别的职责，见协作者头注）。
   */
  private taskVersioningCollaborator?: TaskVersioning;

  /**
   * T2-B4 收尾刀：**执行日志读面**协作者（懒构造）。
   *
   * 注入面**窄签名**：`resolveS3Storage`（S3 运行态 + 缓存）/
   * `acquireSseSlot`（SSE 并发闸）/`maybeNotifyTimeoutWarning`（通知副作用）/
   * `assertCanWriteExecution`（AUTH 守卫）留 Facade。
   *
   * ⚠️ **S3 本轮真机未验** ⇒ S3 后端解析**留 Facade**（排查路径不变）。
   */
  private executionLogReadCollaborator?: ExecutionLogRead;

  private get executionLogRead(): ExecutionLogRead {
    if (!this.executionLogReadCollaborator) {
      this.executionLogReadCollaborator = new ExecutionLogRead({
        execRepo: this.execRepo,
        logLineRepo: this.logLineRepo,
        taskRepo: this.taskRepo,
        logger: this.logger,
        aiAnalysisService: this.aiAnalysisService,
        // S3 运行态留 Facade（configService + 两个缓存字段）。
        resolveS3Storage: () => this.resolveS3Storage(),
        // SSE 并发闸留 Facade（运行态）。
        acquireSseSlot: (execId) => this.acquireSseSlot(execId),
        // 通知副作用留 Facade。
        maybeNotifyTimeoutWarning: (exec, task) =>
          this.maybeNotifyTimeoutWarning(exec, task),
        // AUTH 守卫留 Facade。
        assertCanWriteExecution: (execution, user) =>
          this.assertCanWriteExecution(execution, user),
        // E-02（D-33）：读面项目角色三态（与写面同一入口，含二态替身垫片）。
        resolveLogReadRoleState: (userId, projectId) =>
          this.resolveOperateRoleState(userId, projectId),
        configService: this.configService,
        systemConfig: this.taskModuleSystemConfig ?? null,
      });
    }
    return this.executionLogReadCollaborator;
  }

  private get taskVersioning(): TaskVersioning {
    if (!this.taskVersioningCollaborator) {
      this.taskVersioningCollaborator = new TaskVersioning({
        taskRepo: this.taskRepo,
        versionRepo: this.versionRepo,
        logger: this.logger,
        // 写面 / 版本读面 / AUTH 守卫：留 Facade（属别的职责）。
        patchTaskColumns: (id, patch, expectedVersionMs) =>
          this.patchTaskColumns(id, patch, expectedVersionMs),
        getVersion: (taskId, versionId) => this.getVersion(taskId, versionId),
        assertCanWriteProjectAware: (row, user) =>
          this.assertCanWriteProjectAware(row, user),
        schedulerService: {
          scheduleOne: (task) => this.schedulerService.scheduleOne(task),
          stop: (taskId) => this.schedulerService.stop(taskId),
        },
        // 它是 task.service.ts 的**导出** ⇒ 留 Facade（外部 import 面依赖它）。
        maxDependencyDepth: MAX_DEPENDENCY_DEPTH,
      });
    }
    return this.taskVersioningCollaborator;
  }

  private get executionLog(): ExecutionLog {
    if (!this.executionLogCollaborator) {
      this.executionLogCollaborator = new ExecutionLog({
        dataSource: this.dataSource,
        execRepo: this.execRepo,
        logLineRepo: this.logLineRepo,
        logger: this.logger,
        // S3 运行态（configService + 两个缓存字段）留 Facade。
        resolveS3Storage: () => this.resolveS3Storage(),
        s3GetExistingLog: (s3, executionId) =>
          this.s3GetExistingLog(s3, executionId),
        // ⚠️ 这两个注入的是 **Facade 的转发方法**（被既有 spec 赋值式覆写）
        // ⇒ 覆写仍生效。
        storeLogLines: (executionId, logs, startLineNumber, opts) =>
          this.storeLogLines(executionId, logs, startLineNumber, opts),
        hasStreamedLogLines: (executionId) =>
          this.hasStreamedLogLines(executionId),
        // 被既有 spec spy 在 private 上 ⇒ 留 Facade。
        backfillFullLogsFromExecutor: (execution, executorAddress) =>
          this.backfillFullLogsFromExecutor(execution, executorAddress),
      });
    }
    return this.executionLogCollaborator;
  }

  private get executionCallback(): ExecutionCallback {
    if (!this.executionCallbackCollaborator) {
      this.executionCallbackCollaborator = new ExecutionCallback({
        execRepo: this.execRepo,
        taskRepo: this.taskRepo,
        artifactIndexRepo: this.artifactIndexRepo,
        dataSource: this.dataSource,
        eventBus: this.eventBus,
        aiAnalysisService: this.aiAnalysisService,
        logger: this.logger,
        redisLockService: this.redisLockService,
        executorService: this.executorService,
        // ⚠️ `releaseSlot` 注入的是 **Facade 自己的 private 方法**：
        // `killExecution` 也调它 ⇒ 两个调用者 ⇒ 必须有共同入口（Facade 侧
        // 的 private 转调协作者；协作者内部另有自己的 private 版本）。
        releaseSlot: (address) => this.releaseExecutorSlot(address),
        // R125（ADR-038 步骤 3/4）：广播占坑的释放走**独立列**（见 util 头注）。
        releaseBroadcastSlot: (address) =>
          releaseBroadcastSlotByAddress(this.dataSource, address),
        // ⚠️ 同上：`publishTerminalEventForDispatch` 与既有 spec 的**赋值式
        // 覆写**（`execution-attempt-seq.spec.ts:574`
        // `service.emitTerminalEvent = jest.fn()`）都打在 Facade ⇒ 实现留本类。
        emitTerminalEvent: (
          execution,
          status,
          failureReason,
          cb,
          durationMs,
          finishedAt,
        ) =>
          this.emitTerminalEvent(
            execution,
            status,
            failureReason,
            cb,
            durationMs,
            finishedAt,
          ),
        // 日志簇：留 Facade（本刀不搬日志簇）。
        storeLogLines: (executionId, logs, startLineNumber, opts) =>
          this.storeLogLines(executionId, logs, startLineNumber, opts),
        persistCallbackLogsIfMissing: (execution, cb) =>
          this.persistCallbackLogsIfMissing(execution, cb),
        // ⚠️ 这个方法**被既有 spec spy**（task.service.spec.ts:5751/@5796 打的是
        // Facade 的 private）⇒ 必须留 Facade，否则那些断言会**假过**。
        backfillFullLogsFromExecutor: (execution, executorAddress) =>
          this.backfillFullLogsFromExecutor(execution, executorAddress),
        hasStreamedLogLines: (executionId) =>
          this.hasStreamedLogLines(executionId),
        // 多调用者（trigger / rollback / killExecution 都调它）⇒ 留 Facade。
        publishExecutionWake: (executionId) =>
          this.publishExecutionWake(executionId),
        // 依赖扇出簇（下一刀）⇒ 留 Facade。
        triggerDependentTasks: (
          completedTaskId,
          completedExecutionId,
          completedStatus,
        ) =>
          this.triggerDependentTasks(
            completedTaskId,
            completedExecutionId,
            completedStatus,
          ),
      });
    }
    return this.executionCallbackCollaborator;
  }

  /** Lazily-initialized optional S3/MinIO log backend (LOG_STORAGE_DRIVER=s3). */
  private s3LogStorage: S3LogStorage | null = null;
  private s3StorageResolved = false;

  /**
   * R7 (N17): pinning 与 broadcast 语义互斥——broadcast = "所有在线执行器"，
   * pinning = "仅此一个"，同时成立无法调和。抽成独立断言，供 create（请求体
   * 两键齐全）与 update（合并后的实体态）复用，保证消息一致。
   */
  private assertPinBroadcastExclusive(
    executorId?: string | null,
    executeMode?: ExecuteMode,
  ): void {
    if (executorId && executeMode === ExecuteMode.BROADCAST) {
      throw new AppError("TASK_PIN_BROADCAST_EXCLUSIVE");
    }
  }

  /**
   * A-1（执行器域审计 P1）：broadcast 与互斥组互斥——写面直接 400 拒绝。
   *
   * 背景：互斥组挂在**应用**上（applications.mutexGroupId），执行行创建时经
   * resolveTaskMutexGroupId 快照带下；dispatchBroadcast 派发时全程不调
   * claimExecutorSlotForExecution 占坑闸，「broadcast + 应用挂互斥组」的任务
   * 会静默绕过组内并发约束（同一秒 N 台全跑）。广播的语义就是"同时扇出全部
   * 在线执行器"，与互斥"组内串行/限并发"在调度语义上不可调和（单执行行的
   * 占用标记 executorAddress 无法表达 N 目标并发，强行占坑会破坏唤醒/释放
   * 链路），故选择在**写面拒绝**而不是运行时半吊子执行：任务创建/编辑时
   * 声明 broadcast 且其应用挂有互斥组 → 400。
   *
   * 判定对象是 applicationId 指向应用的当前组配置；应用不存在 → 无互斥组
   * （与 resolveTaskMutexGroupId 的「组查不到 = 不参与互斥」同口径，应用的
   * 存在性由 zip 渠道校验/派发链各自负责，不在此重复报错）。
   */
  private async assertBroadcastMutexCompatible(
    executeMode: ExecuteMode | null | undefined,
    applicationId: string | null | undefined,
    context: string,
  ): Promise<void> {
    if (executeMode !== ExecuteMode.BROADCAST) return;
    if (!applicationId) return;
    const appRepo = this.dataSource.getRepository(Application);
    const app = await appRepo
      .findOne({
        where: { id: applicationId },
        select: { id: true, name: true, mutexGroupId: true },
      })
      .catch((): null => null);
    if (!app?.mutexGroupId) return;
    throw new AppError("TASK_BROADCAST_MUTEX_INCOMPATIBLE", {
      appName: app.name,
      appId: applicationId,
      mutexGroupId: app.mutexGroupId,
      context,
    });
  }

  /**
   * python_task_multiversion（FR-06 / AC-06b / NFR-05）：`runtimeVersion`
   * 写面校验——**格式 + 区间 + runtime 一致性**。
   *
   * 只做静态校验，**刻意不做**执行器缓存预检（AC-06c）：解释器"先下载后有"，
   * 首跑获取失败在运行时体现（分因 `interpreter_unavailable`，D14 明确失败）。
   * 写面若预检就等于把"先下载后有"变成同步依赖，且多执行器缓存不一致时判定
   * 必然失真。
   *
   * 校验对象是**合并后终态**（create = 请求体；PATCH = 旧行 + 增量），故
   * "非 python runtime 不得声明版本"能被正确判定——增量 DTO 看不到旧行的
   * runtime（先例：assertPinBroadcastExclusive 的 R7/N17 合并态兜底）。
   *
   * NFR-05 边界：空值（undefined/null/空串）一律放行——存量任务与不声明版本
   * 的路径零行为变化。`""` 视为"未声明"而非非法格式（历史数据/表单清空）。
   */
  private assertRuntimeVersionValid(
    runtimeVersion: string | null | undefined,
    runtime: TaskRuntime | string | null | undefined,
  ): void {
    if (runtimeVersion === null || runtimeVersion === undefined) return;
    // 空串 = 未声明（表单清空/存量脏值），不是"非法格式"——放行并交由
    // 既有语义处理（执行器侧按 falsy 走缺省解释器，AC-10a 逐字节不变）。
    if (typeof runtimeVersion === "string" && runtimeVersion.trim() === "") {
      return;
    }
    if (!isValidRuntimeVersionFormat(runtimeVersion)) {
      // 与 DTO 的 @Matches 同源判据（RUNTIME_VERSION_PATTERN）；service 层
      // 兜底覆盖内部调用方（application.service 自动注册 / 模板 / 回滚），
      // 它们绕过全局 ValidationPipe。
      throw new AppError("TASK_RUNTIME_VERSION_UNSUPPORTED", {
        detail: buildUnsupportedVersionMessage(runtimeVersion),
      });
    }
    // runtime 缺省 = 实体列默认值 python（`@Column({ enum: TaskRuntime,
    // default: TaskRuntime.PYTHON })`）——create 不传 runtime 时不得误判为
    // "非 python"。显式 null 同款处理（实体列为 NOT NULL，落库仍按既有行为
    // 报错，本校验不改变该失败面）。
    const effectiveRuntime = runtime ?? TaskRuntime.PYTHON;
    if (effectiveRuntime !== TaskRuntime.PYTHON) {
      throw new AppError("TASK_RUNTIME_VERSION_REQUIRES_PYTHON", {
        runtime: String(effectiveRuntime),
      });
    }
    if (!isRuntimeVersionSupported(runtimeVersion)) {
      throw new AppError("TASK_RUNTIME_VERSION_UNSUPPORTED", {
        detail: buildUnsupportedVersionMessage(runtimeVersion),
      });
    }
  }

  /**
   * python_task_multiversion（FR-18 / FR-19 / AC-17b / AC-19a）：代码来源与
   * runtime 一致性的**合并终态**校验。
   *
   * ① 代码来源三选一互斥（FR-18 / AC-17b）：
   *    `gitRepo` / `glueSource` / `codeSource='application_zip'`（配 applicationId）
   *    恰好一种。`requirements`（PyPI）属**依赖型**渠道，可与任一来源并存
   *    （AC-18b）——故不参与互斥。
   *
   * ② `codeSource='application_zip'` 时 `applicationId` 必填（CONTRACT §2.1）。
   *
   * ③ FR-19 / AC-19a：整包上传（zip）来源要求被引用 Application 的 `runtime`
   *    与任务 `runtime` **一致**，不一致给明确配置错误（而非运行期莫名失败）。
   *    只对 `codeSource='application_zip'` 生效——存量"裸 applicationId"
   *    （应用部署清单自动注册，application.service 两条路径）不查库、不判定，
   *    否则会给既有部署链引入新的失败面（NFR-05/FR-06 零破坏）。
   *
   * **作用域门（NFR-05 关键）**：CONTRACT §2.1 的定语是"只约束新建/编辑"——
   * 规则只在**本次请求确实在编辑相关字段**时生效，否则既有任务会被新规则追溯
   * 而突然不可 PATCH。具体两个门：
   * - `touchesCodeSource`（请求体含 gitRepo/glueSource/applicationId/codeSource
   *   任一键）→ 才做互斥与声明自洽判定。存量行 gitRepo+glueSource 并存（历史
   *   `updateGlue` 不清 gitRepo 所致；迁移按 §2.1 优先级回填 codeSource='git'，
   *   glueSource 成死数据）只改 timeout 时必须仍可 PATCH。
   * - FR-19 另加 `touchesRuntime`：只改 runtime 也会把 (zip, runtime) 变成不
   *   一致态，故两侧任一变动都要校验。
   *
   * 注意这与"PATCH 看合并终态"并不矛盾：合并态是**判定对象**，作用域门决定
   * **是否判定**——两者正交，R7/N17 的漏判（旧行 broadcast + 增量 executorId）
   * 恰好因为增量确实编辑了互斥字段，仍然会被拦住。
   */
  private async assertCodeSourceConsistent(
    state: {
      gitRepo?: string | null;
      glueSource?: string | null;
      applicationId?: string | null;
      codeSource?: TaskCodeSource | null;
      runtime?: TaskRuntime | string | null;
    },
    opts: {
      /** 本次请求是否编辑了任一代码来源字段（create 恒 true）。 */
      touchesCodeSource: boolean;
      /** 本次请求是否编辑了 runtime（create 恒 true）。 */
      touchesRuntime: boolean;
      /** 报错上下文（"create" / "task <id>"）。 */
      context: string;
    },
  ): Promise<void> {
    const codeSource = state.codeSource ?? null;
    const hasGit = Boolean(state.gitRepo);
    const hasGlue = Boolean(state.glueSource);
    const isZip = codeSource === TaskCodeSource.APPLICATION_ZIP;

    // ② 显式声明 zip 来源却无 applicationId —— 自相矛盾，任何路径都拒
    // （不受作用域门约束：该组合只可能由本次声明产生，且必然导致派发拿不到
    // packageUrl）。
    if (isZip && !state.applicationId) {
      throw new AppError("TASK_CODE_SOURCE_ZIP_REQUIRES_APPLICATION", {
        context: opts.context,
      });
    }

    if (opts.touchesCodeSource) {
      const declaredChannels: string[] = [];
      if (hasGit) declaredChannels.push("gitRepo");
      if (hasGlue) declaredChannels.push("glueSource");
      if (isZip) declaredChannels.push("codeSource=application_zip");
      if (declaredChannels.length > 1) {
        throw new AppError("TASK_CODE_SOURCE_EXCLUSIVE", {
          channels: declaredChannels.join(", "),
        });
      }
      // 显式声明了 codeSource 时，终态必须与该声明自洽（不允许"声明 git 却
      // 只有 glueSource"这类漂移——否则读面按 codeSource 判定会与执行器实际
      // 选用的来源不一致）。
      if (codeSource !== null) {
        const consistent =
          (codeSource === TaskCodeSource.GIT && hasGit) ||
          (codeSource === TaskCodeSource.GLUE && hasGlue) ||
          (codeSource === TaskCodeSource.APPLICATION_ZIP &&
            Boolean(state.applicationId));
        if (!consistent) {
          throw new AppError("TASK_CODE_SOURCE_MISMATCH", {
            codeSource,
            hasGit: hasGit ? "set" : "empty",
            hasGlue: hasGlue ? "set" : "empty",
            hasApplicationId: state.applicationId ? "set" : "empty",
          });
        }
      }
    }

    // ③ FR-19 / AC-19a：仅对显式 zip 来源、且本次确实在编辑来源或 runtime 时
    // 做 runtime 一致性校验。
    if (!isZip || !state.applicationId) return;
    if (!opts.touchesCodeSource && !opts.touchesRuntime) return;
    // runtime 缺省 = 实体列默认值 python（与 assertRuntimeVersionValid 同款
    // 兜底）：create 不传 runtime 时 state.runtime 为 undefined，若直接与
    // app.runtime（'python'）比较会误报不一致——把正常路径判成配置错误。
    const effectiveRuntime = state.runtime ?? TaskRuntime.PYTHON;
    const appRepo = this.dataSource.getRepository(Application);
    const app = await appRepo.findOne({
      where: { id: state.applicationId },
      select: { id: true, runtime: true, name: true },
    });
    if (!app) {
      // 弱引用（无 FK 强约束）指向不存在的应用——执行器侧必然拿不到
      // packageUrl。早失败成 400，而不是派发期才炸。
      throw new AppError("TASK_CODE_SOURCE_APPLICATION_NOT_FOUND", {
        applicationId: state.applicationId,
      });
    }
    if (app.runtime !== effectiveRuntime) {
      throw new AppError("TASK_CODE_SOURCE_RUNTIME_MISMATCH", {
        appName: app.name,
        appRuntime: app.runtime,
        taskRuntime: String(effectiveRuntime),
      });
    }
  }

  private normalizeTaskDto<T extends CreateTaskDto | UpdateTaskDto>(dto: T): T {
    const normalized = { ...dto } as T & {
      timeout?: number;
      timeoutSeconds?: number;
      timeoutAction?: string | null;
      timeoutWarnRatio?: number | null;
    };
    if (normalized.timeoutSeconds !== undefined) {
      normalized.timeout = normalized.timeoutSeconds;
      delete normalized.timeoutSeconds;
    }
    // CORE-04: 超时策略字段在持久化边界归一化。timeoutAction 缺省 undefined
    // = PATCH 保留旧值（不写键）；显式 null = 回到缺省 kill（归一化为 null
    // 落库，读路径 normalizeTimeoutAction 再兜底）。timeoutWarnRatio 非
    // 0-90 整数一律归 null（未启用）——DTO @Min/@Max 之外的运行态防线。
    if (normalized.timeoutAction !== undefined) {
      normalized.timeoutAction =
        normalized.timeoutAction === null
          ? null
          : normalizeTimeoutAction(normalized.timeoutAction);
    }
    if (normalized.timeoutWarnRatio !== undefined) {
      normalized.timeoutWarnRatio = normalizeTimeoutWarnRatio(
        normalized.timeoutWarnRatio,
      );
    }
    // cron UX 统一：裸 n/step（如 12/20，POSIX 语义）在写边界等价改写为
    // node-cron 可注册的规范式（12-59/20）——DTO 门已按「规范化后校验」放行，
    // 这里保证**落库的永远是调度器可注册的形态**，调度注册（nodeCron.schedule）
    // 与维护窗口匹配（parseWindowCron）零特判。规范化语义上是严格等价展开，
    // 只改写形态；结构不可解析时 fail-closed 400（DTO 放行的输入到不了这里，
    // 属于对非 DTO 调用方的纵深防御）。维护窗口 start/end 同款处理——否则
    // 窗口 cron 会重演「存得进去、parseWindowCron 解析不了、窗口静默不生效」。
    if (
      normalized.cronExpression !== undefined &&
      normalized.cronExpression !== null
    ) {
      // 显式 null = 清空（PATCH 语义，@IsOptional 同样放行），不参与规范化
      normalized.cronExpression = this.assertNormalizableCron(
        normalized.cronExpression,
        "cronExpression",
      );
    }
    if (Array.isArray(normalized.maintenanceWindows)) {
      normalized.maintenanceWindows = normalized.maintenanceWindows.map(
        (w, i) => ({
          ...w,
          start: this.assertNormalizableCron(
            w.start,
            `maintenanceWindows[${i}].start`,
          ),
          end: this.assertNormalizableCron(
            w.end,
            `maintenanceWindows[${i}].end`,
          ),
        }),
      );
    }
    // W-21: requirements reach `uv pip install` / `npm install` as argv on
    // the executor. Reject option-shaped specs (`--index-url http://evil`
    // would hijack the package index) and blank entries here, mirroring the
    // executors' own guards so a bad spec 400s at create instead of burning a
    // queued execution. Trim normalizes harmless surrounding whitespace.
    if (Array.isArray(normalized.requirements)) {
      normalized.requirements = normalized.requirements.map((raw) => {
        const spec = typeof raw === "string" ? raw.trim() : raw;
        if (typeof spec !== "string" || spec.length === 0) {
          throw new AppError("TASK_REQUIREMENT_EMPTY");
        }
        if (spec.startsWith("-")) {
          throw new AppError("TASK_REQUIREMENT_OPTION_LIKE", { spec });
        }
        return spec;
      });
    }
    // R6: 请求体自身两键齐全时直接拒绝（create 路径覆盖此洞）。update 的
    // PATCH 合并路径由 assertPinBroadcastExclusive 在合并后实体态兜底（N17）。
    this.assertPinBroadcastExclusive(
      normalized.executorId,
      normalized.executeMode,
    );
    return normalized as T;
  }

  /**
   * cron 写边界规范化（见 normalizeTaskDto 内注释）。null（结构不可解析）
   * 属于「DTO 门不可能放行」的纵深防御分支：显式 400 拒绝，绝不静默落库
   * 调度器跑不了的表达式——那比 400 糟糕得多（存进去却永不触发）。
   */
  private assertNormalizableCron(value: unknown, field: string): string {
    const normalized = normalizeCron5Field(value);
    if (normalized === null) {
      throw new AppError("TASK_CRON_FIELD_INVALID", { field });
    }
    return normalized;
  }

  constructor(
    @InjectRepository(Task) private taskRepo: Repository<Task>,
    @InjectRepository(TaskExecution)
    private execRepo: Repository<TaskExecution>,
    @InjectRepository(ExecutionLogLine)
    private logLineRepo: Repository<ExecutionLogLine>,
    @InjectRepository(TaskVersion) private versionRepo: Repository<TaskVersion>,
    @InjectQueue("task-queue") private taskQueue: Queue,
    private dataSource: DataSource,
    @Inject(forwardRef(() => SchedulerService))
    private schedulerService: SchedulerService,
    private aiService: AiService,
    // ARCH-30: AI 分析服务化封装（手动 analyzeExecution 路径消费）
    private aiAnalysisService: AiAnalysisService,
    private configService: ConfigService,
    // ARCH-02：模块环解开后 task→executor 单向依赖，provider 注入无需 forwardRef。
    private executorService: ExecutorService,
    // ARCH-21: 事件总线（@Global 模块恒提供）。@Optional 仅为既有单测装配
    // 兼容（provider 缺失 → null → 终态事件静默不发，主链行为不变），
    // 先例同 001/OBS-04 的 reportRepo。
    @Optional()
    private readonly eventBus: DomainEventBus | null,
    // ARCH-21: AuditService 注入已随 notifyCallbackFailure 迁出删除——其在
    // 本服务的唯一消费方（NOTIFICATION_FAILED 审计兜底）现由
    // notification 模块 ExecutionEventsListener 持有。
    // SEC-02: secrets 落库加密/读脱敏（providers 由 TaskModule 提供）
    private secretsCrypto: SecretsCryptoService,
    // OBS-01: OpenTelemetry 追踪（@Global 恒提供）。@Optional 仅为既有单测
    // 装配兼容（provider 缺失 → null → 全方法短路，与 disabled 等价），
    // 先例同 eventBus/reportRepo。
    @Optional()
    private tracing: TracingService | null,
    // OBS-04: execution_reports 读侧（只读——写方在 MetricsService）。
    // @Optional：既有单测模块（task.service.spec / s3 integration spec）
    // 未提供该仓储时回退 null，零破坏——report 端点在缺失时返回 null 行。
    @Optional()
    @InjectRepository(ExecutionReport)
    private reportRepo: Repository<ExecutionReport> | null,
    // TASK-PROJ-01: 归属项目存在性校验。@Optional 同上述先例——既有单测装配
    // 未提供该仓储时回退 null；此时 assertCanAssignProject 对非 ADMIN 一律拒绝
    // （不 fail-open，宁严不松），而默认的"不传 projectId"路径完全不受影响。
    @Optional()
    @InjectRepository(Project)
    private projectRepo: Repository<Project> | null,
    // AUTH-02: 项目级角色（ProjectAccessService）。@Optional 同上述先例——
    // provider 缺失（单测装配）时整体旁路，写面判定逐字节保持既有行为。
    @Optional()
    private projectAccess: ProjectAccessService | null,
    // R-28: 依赖触发系统动作审计（@Optional，先例 eventBus/projectAccess）。
    @Optional()
    private readonly audit: AuditService | null,
    // FIX-3.1: 超时预警消费面（@Optional —— 既有单测按位置传参的装配缺省
    // undefined 时预警静默跳过，主链零变化；生产装配 TaskModule providers /
    // NotificationModule export 均已提供）。
    @Optional()
    private readonly redisLockService?: RedisLockService | null,
    @Optional()
    private readonly notificationService?: NotificationService | null,
    // FIX-4.2: 终态唤醒发布侧（@Optional 同上；缺席时 webhook 等待退化为
    // 纯退避轮询，行为与引入前等价）。
    @Optional()
    private readonly executionWakeService?: ExecutionWakeService | null,
    // ARTIFACTS-INDEX-46: 产物元数据索引表写侧（终态回调 jsonb 清单与新表
    // 双轨写）。@Optional 同 reportRepo/projectRepo 先例——既有单测装配未提供
    // 该仓储时回退 null，此时新表不写、jsonb 主链逐字节不变（读面回落 jsonb）。
    @Optional()
    @InjectRepository(ExecutionArtifactRow)
    private readonly artifactIndexRepo?: Repository<ExecutionArtifactRow> | null,
    @Optional()
    private readonly taskModuleSystemConfig?: SystemConfigService | null,
    // Round16：追加末尾且 @Optional——既有 spec 的定位参数装配不位移；
    // 生产由 TaskModule 已 import 的 ExecutorModule 导出该 provider。
    @Optional()
    private readonly bindings?: ExecutorBindingService | null,
  ) {
    // R-26（DEEP_REVIEW 0ef3bbe）: 关键 @Optional 依赖缺失时降级不可观测——
    // 事件总线/审计静默缺失会让终态事件不发、依赖触发审计不写。生产装配下这些
    // @Global provider 恒在；此处仅在缺失时一次性 warn，使静默降级在日志面可见
    // （每进程一次，不刷屏；单测装配缺 provider 时同样命中该观测面）。
    if (!this.eventBus) {
      this.logger.warn(
        "R-26: DomainEventBus 未装配——终态事件将静默不发（检查事件总线模块是否注册）",
      );
    }
    if (!this.audit) {
      this.logger.warn(
        "R-26: AuditService 未装配——依赖触发系统动作审计将静默不写（检查 AuditModule 是否导出）",
      );
    }
  }

  /**
   * NF-03（任务级 RBAC 预研）：写面属主守卫。三态语义：
   * - ADMIN 全量放行；
   * - 行 ownerUserId 为 NULL（无主/存量行）→ 仅 ADMIN（保守默认，方向安全）；
   * - ownerUserId 非 NULL 且 ≠ 当前用户 → 403（悬垂 id 同样按非本人处理）。
   * 只拦 update/remove 等配置写面；trigger 等执行类写面不在预研范围
   * （见 NF-03 认领行缩水声明）。user 为 null（API-Key 主体等）按非 ADMIN。
   */
  assertCanWrite(
    row: { ownerUserId: number | null },
    user: { id: number; role: UserRole } | null | undefined,
  ): void {
    // A2-B: 先落证再判定——「判定过」本身就是证据（ADMIN 放行同样是授权决策），
    // 落证在放行分支之前，保证任何分支都留下痕迹。HTTP 请求外为 no-op。
    recordOwnershipAssertion("task", "write");
    if (user?.role === UserRole.ADMIN) return;
    if (row.ownerUserId === null) {
      throw new AppError("TASK_HAS_NO_OWNER");
    }
    if (row.ownerUserId !== user?.id) {
      throw new AppError("TASK_NOT_OWNER");
    }
  }

  /**
   * AUTH-02: 在 NF-03 属主守卫之上叠加**项目角色放行**（只增放行、不收紧）。
   *
   * 项目 editor/admin 可写该项目内的任务——含他人创建的行与无主（存量）行，
   * 这是团队协作形态的真实缺口（此前只有 ADMIN 与属主本人能改）。viewer 与
   * 非成员维持「属主守卫」原判定，绝不因本方法新增任何拒绝。
   * ProjectAccessService 缺席（单测/未接线）时与 assertCanWrite 完全等价。
   */
  async assertCanWriteProjectAware(
    row: { ownerUserId: number | null; projectId?: string | null },
    user: { id: number; role: UserRole } | null | undefined,
  ): Promise<void> {
    try {
      this.assertCanWrite(row, user);
      return;
    } catch (e: unknown) {
      if (!(e instanceof ForbiddenException)) throw e;
      if (!this.projectAccess || !user?.id) throw e;
      const allowed = await this.projectAccess.hasProjectRole(
        user.id,
        row.projectId ?? null,
        "editor",
      );
      if (!allowed) throw e;
    }
  }

  /**
   * AUTH-02 + TASK-SCOPE-01: 执行类写面（trigger/pause/resume）归属。
   *
   * 两层语义：
   *  1. **始终拒绝项目 viewer**（AUTH-02 硬约束，与开关无关）—— viewer 的定义
   *     即只读，这是角色模型唯一的硬约束点；
   *  2. **可选收紧到属主/项目 editor**（TASK-SCOPE-01，经 `TASK_OPERATE_SCOPE`
   *     配置）：默认 `any` 保留既有「任何已登录用户可 trigger」的宽松语义（零
   *     行为变化，ADR-013 登记的已知缺口）；置为 `owner` 后，只有 ADMIN、任务
   *     属主、或该项目内 editor 及以上角色可以操作。
   *
   * 为什么做成开关：这是行为变更，硬改会让现有依赖"我能跑同事任务"的团队全体撞
   * 403。给运维显式选择权比单方面替他们决定更稳妥。
   */
  async assertCanOperate(
    row: { ownerUserId: number | null; projectId?: string | null },
    // A-6（R3-A 审计）: 放宽入参形状——API-Key 主体（ApiKeyUser）只带
    // userId 不带 id/role，此前签名把它排除在属主判定之外。
    user: { id?: number; userId?: number; role?: UserRole } | null | undefined,
  ): Promise<void> {
    // A-6: 属主判定/放行兜底按 `id ?? userId` 归一主体 id——ApiKeyUser 只有
    // userId，旧代码 `user?.id` 恒 undefined：owner 档属主分支被跳过、再经
    // 下方放行兜底（!user?.id → return）直接放行，trigger/manage scope 的
    // key 可无视 TASK_OPERATE_SCOPE=owner 触发任意任务。归一后 API-Key 按
    // 其 key 属主 userId 参与属主/项目角色判定；JWT 用户（id 恒有值）行为
    // 逐字节不变，user 为 null 的内部调用同样维持既有旁路。
    const principalId = user?.id ?? user?.userId;

    // SEC-R3-5（第 3 轮安全审计）：**主体缺失的内部调用不落证**。
    //
    // 旧实现把 `recordOwnershipAssertion("task","operate")` 放在第一行，于是
    // `assertCanOperate(row, null)`（webhook 触发等机器面）会在**没有做任何
    // 判定**的情况下留下「已校验」证据。当前 webhook 路由是 scope:"public"
    // 不需要该证据，所以不可利用；但只要将来有一条 project-role 路由复用
    // `trigger(...)` 而漏传 user（R-02 已发生过两次真实漏传），A2-B 拦截器
    // 会读到这条假证据并放行——缺省拒绝的强制点失效。
    //
    // 证据的语义应是「判定为允许」（OPA/Cedar 的 decision log 只记结论），
    // 不是「进过这个函数」。主体缺失属于「无法判定」：保留既有旁路（机器面
    // 行为零变化）但不留证——真被 project-role 路由漏传时拦截器会拒绝。
    if (principalId === undefined) return;

    // A2-B: 落 'operate' 证（区别于 'write'）——本方法只拒 viewer / 可选的属主
    // 校验，落同一种证据会让 project-role 端点冒充 ownership。落证在主体缺失
    // 判定之后、其余分支（含拒绝分支）之前：拒绝分支本就以异常收尾，拦截器
    // 的 next 不会被调用，证据不会造成放行。
    recordOwnershipAssertion("task", "operate");

    // TASK-SCOPE-01: `owner` 档在既有 viewer 拒绝之上叠加属主判定。
    // 与 assertCanWriteProjectAware 同款姿态：先试属主/项目 editor，不通即拒。
    if (this.isOperateScopeOwner() && principalId !== undefined) {
      const allowed = await this.canOperateAsOwner(row, {
        id: principalId,
        role: user?.role,
      });
      if (!allowed) {
        throw new AppError("TASK_OPERATE_SCOPE_OWNER");
      }
      return;
    }

    if (!this.projectAccess || principalId === undefined) return;
    if (user?.role === UserRole.ADMIN) return;
    // R32-B1（fail-closed）：判定是**三态**的，先回答「判定到底做完了没有」。
    // 旧代码在这里直接拿二态 `resolveRole`：DB 抖动 → null → 与「非成员」同形 →
    // 下面的 `role === "viewer"` 不成立 → 函数自然返回 = **放行**。也就是说权限
    // 检查在故障窗口里不存在（R32-A5 登记的 fail-open）。
    const resolution = await this.resolveOperateRoleState(
      principalId,
      row.projectId ?? null,
    );
    if (resolution.status === "unavailable") {
      // 判定没做完 ≠ 没有权限关系。对执行类写面唯一安全的答案是拒绝，且必须是
      // 503（依赖暂时不可用、重试即可）而不是 403——403 会把用户引向"找管理员
      // 申请权限"，而他的权限其实一直都在，只是这一秒查不到。
      throw new AppError(ErrorCode.PROJECT_ROLE_UNAVAILABLE);
    }
    if (resolution.status === "role" && resolution.role === "viewer") {
      throw new AppError("TASK_OPERATE_VIEWER_READONLY");
    }
  }

  /**
   * TASK-PROJ-01（本轮审计）：任务归属项目的写入校验。
   *
   * 背景：`tasks.projectId` 列由迁移 1790000000008 建立并回填了**存量**任务，但
   * 该迁移注释写明「新建任务在 DTO 未接 projectId 前一律落 NULL」——收尾项一直
   * 没做。于是新建任务永远 NULL，而 project-access.service 把 NULL 按
   * DEFAULT_PROJECT_ID 判定，「项目隔离」对所有新任务都塌缩到默认项目、形同虚设。
   *
   * 本方法只做两件事，且**都是纯增量**（不填 projectId 的老调用方零影响）：
   *  1. 传了具体 UUID → 校验项目**真实存在**（否则 FK 违例会变成裸 500）；
   *  2. 校验调用方**有权把任务放进该项目** —— ADMIN，或该项目的 editor/admin。
   *     否则任何人都能把自己的任务塞进别人的项目（或把任务从别人项目里"捞走"），
   *     归属校验就形同虚设。
   *
   * 省略 / null 一律放行：语义是"未分配"，读面归入默认项目视图，与既有行为一致。
   */
  private async assertCanAssignProject(
    projectId: string | null | undefined,
    user: { id: number; role?: UserRole } | null | undefined,
  ): Promise<void> {
    if (projectId === null || projectId === undefined) return;

    // 1) 存在性：早失败成 400，而不是让 FK 违例冒成 500
    if (!this.projectRepo) {
      // 仓储缺席（既有单测装配）——无法校验存在性，故拒绝而非放行（宁严不松）。
      throw new AppError("TASK_PROJECT_UNSUPPORTED");
    }
    const exists = await this.projectRepo.findOne({
      where: { id: projectId },
      select: { id: true },
    });
    if (!exists) {
      throw new AppError("TASK_PROJECT_NOT_FOUND", { projectId });
    }

    // 2) 授权：ADMIN 无条件；其余须为该项目 editor/admin
    if (user?.role === UserRole.ADMIN) return;
    if (!user?.id) {
      // 无用户主体（内部/机器调用且非 ADMIN）——不允许改归属，避免绕过授权。
      throw new AppError("TASK_PROJECT_ASSIGN_ADMIN_ONLY");
    }
    if (!this.projectAccess) {
      // 项目权限服务缺席：与 assertCanWriteProjectAware 同款姿态——不 fail-open，
      // 退化为「仅 ADMIN 可设置」（上面已放行 ADMIN）。
      throw new AppError("TASK_PROJECT_ASSIGN_ADMIN_ONLY");
    }
    // R32-B1 的最后一处残余（本批）：这里此前仍走**二态** `resolveRole` —— DB
    // 抖动 ⇒ null ⇒ 与「非成员」同形 ⇒ 403 TASK_PROJECT_ASSIGN_FORBIDDEN。
    // 方向上是 fail-closed（不越权），但结论是错的：用户的权限一直都在，只是这一
    // 秒查不到，403 会把他引向「找管理员申请权限」。改为三态：
    // unavailable ⇒ 503 PROJECT_ROLE_UNAVAILABLE（可重试），
    // none / viewer ⇒ 403（语义未变）。
    const resolution = await this.resolveOperateRoleState(user.id, projectId);
    if (resolution.status === "unavailable") {
      throw new AppError(ErrorCode.PROJECT_ROLE_UNAVAILABLE);
    }
    const role = resolution.status === "role" ? resolution.role : "none";
    if (role !== "editor" && role !== "admin") {
      throw new AppError("TASK_PROJECT_ASSIGN_FORBIDDEN");
    }
  }

  /** TASK-SCOPE-01: 读配置判定执行类写面是否收紧到属主口径。 */ private isOperateScopeOwner(): boolean {
    try {
      // 审计 E-P1-S1：configuration.ts 对未设置 env 现在默认返回 "owner"，
      // 故未配置即收紧；仅运维显式 TASK_OPERATE_SCOPE=any 才走宽松档。
      return this.configService?.get<string>("taskScope.operate") === "owner";
    } catch {
      // 配置读取异常按收紧处理（安全缺省，与翻转后的默认一致）——配置抖动
      // 不再 fail-open 成「任意登录用户可操作任意任务」。
      return true;
    }
  }

  /**
   * TASK-SCOPE-01: `owner` 档的放行判定 —— ADMIN / 属主 / 项目 editor 及以上。
   * projectAccess 缺席（单测或未接线）时退化为「ADMIN 或属主」，不 fail-open。
   */
  private async canOperateAsOwner(
    row: { ownerUserId: number | null; projectId?: string | null },
    // A-6: role 可缺省——API-Key 主体没有 role（undefined ≠ ADMIN，
    // 语义即「API-Key 不享有 ADMIN 短路」），属主/项目角色判定不受影响。
    user: { id: number; role?: UserRole },
  ): Promise<boolean> {
    if (user.role === UserRole.ADMIN) return true;
    if (row.ownerUserId !== null && row.ownerUserId === user.id) return true;
    if (!this.projectAccess) return false;
    // R32-B1：owner 档同样走三态。旧代码把「判定不可用」折成 null 后按非成员
    // 拒绝——方向上已经是 fail-closed（不会放行），但给出的结论是错的：数据库
    // 抖动窗口里用户会收到 403「你不是该任务的属主」，而真实原因与他的权限无关。
    // 这里只把 unavailable 这一支从 403 改成 503，其余分支逐字节不变。
    const resolution = await this.resolveOperateRoleState(
      user.id,
      row.projectId ?? null,
    );
    if (resolution.status === "unavailable") {
      throw new AppError(ErrorCode.PROJECT_ROLE_UNAVAILABLE);
    }
    // editor / admin 放行；viewer 与「非成员」（status: "none"）拒绝。
    return (
      resolution.status === "role" &&
      (resolution.role === "editor" || resolution.role === "admin")
    );
  }

  /**
   * R32-B1：执行类写面的三态判定入口（`assertCanOperate` 与其 owner 档分支共用）。
   *
   * 为什么不直接调 `this.projectAccess.resolveRoleState`：本仓三处既有单测把
   * projectAccess 铸成 `{ hasProjectRole, resolveRole }` 这样的**二态替身**
   * （`modules/api-keys/__tests__/api-key-owner-scope.spec.ts`、
   * `common/guards/__tests__/ownership-assertion-recording.spec.ts` 等），
   * 它们对「查询失败」没有表达能力。故对这类替身退化为二态折叠（与改动前逐字节
   * 一致）；**生产装配注入的是真实的 ProjectAccessService**，永远命中三态分支。
   * 这条不变量由 `__tests__/task-operate-role-unavailable.spec.ts` 用真服务钉住
   * （它同时断言替身路径仍然可用，防止"垫片"变成新的静默降级点）。
   */
  private async resolveOperateRoleState(
    userId: number,
    projectId: string | null,
  ): Promise<ProjectRoleResolution> {
    const access: {
      resolveRoleState?: ProjectAccessService["resolveRoleState"];
      resolveRole: ProjectAccessService["resolveRole"];
    } = this.projectAccess as never;
    if (typeof access.resolveRoleState === "function") {
      return access.resolveRoleState(userId, projectId);
    }
    const role = await access.resolveRole(userId, projectId);
    return role === null || role === undefined
      ? { status: "none" }
      : { status: "role", role };
  }

  /**
   * A2-B：执行记录（`task_executions` 行）写面的属主校验。
   *
   * 供 killExecution / analyzeExecution 等「按 executionId 操作」的写面复用——
   * 这两个端点此前完全不做属主校验（任意登录用户可终止他人任务的执行），
   * 而它们声明的 scope 是 `ownership`；A2-B 的运行时强制把它们暴露出来了。
   *
   * 判定对象上提到 execution 所属的 **task** 行（属主语义只在 task 上）：
   * - execution.taskId 缺失 → 403（拿不到归属，保守拒绝，不退化成放行）；
   * - task 行不存在 → 404（悬垂 execution，与既有「Execution not found」同档）。
   */
  private async assertCanWriteExecution(
    execution: { taskId?: string | null },
    user: { id: number; role: UserRole } | null | undefined,
  ): Promise<void> {
    if (!execution.taskId) {
      throw new AppError("TASK_EXECUTION_SCOPE_UNKNOWN");
    }
    const task = await this.taskRepo.findOne({
      where: { id: execution.taskId },
    });
    if (!task) {
      throw new AppError("TASK_NOT_FOUND", {
        taskId: execution.taskId,
      });
    }
    await this.assertCanWriteProjectAware(task, user);
  }

  /**
   * TASKCORE-TX-01：创建任务的写事务边界。
   *
   * task 行与初始版本快照必须同生共死：生产装配恒有真 DataSource，走
   * `dataSource.transaction`，两个仓储都从同一个 EntityManager 取。
   * 兼容分支仅为既有内存替身单测（直接 `new TaskService(..., dataSource: {})`）
   * 保留旧装配形态，不代表生产可降级为两次写。
   */
  private async runTaskCreateWrite<T>(
    work: (
      taskRepo: Repository<Task>,
      versionRepo: Repository<TaskVersion>,
    ) => Promise<T>,
  ): Promise<T> {
    if (typeof this.dataSource?.transaction === "function") {
      let executed = false;
      const result = await this.dataSource.transaction(async (manager) => {
        executed = true;
        return work(
          manager.getRepository(Task),
          manager.getRepository(TaskVersion),
        );
      });
      // 真 DataSource 必然执行回调。既有单测里 transaction 只是 jest.fn()
      // 空桩（不调用回调）时回落，避免 create 拿到 undefined 后误报脱敏错误。
      if (executed) return result;
    }
    return work(this.taskRepo, this.versionRepo);
  }

  /**
   * SOFTDEL-TX-01：软删两步（status 迁移 + softDelete）的**同一事务边界**。
   *
   * 与 `runTaskCreateWrite` 完全同款兼容范式：生产装配恒有真 DataSource ⇒
   * 两步从**同一个事务 manager** 取仓储、同生共死（任一步抛错整事务回滚，
   * status 不会停在 DELETED 而 deletedAt 为空的中间态）；既有内存替身单测
   * （`dataSource.transaction` 为不执行回调的 jest.fn()）回落到直调
   * `this.taskRepo`，保留旧装配形态与全部断言口径。
   *
   * `inTransaction` 交回调用方：真事务里第二步失败**只抛错**（回滚交给 DB，
   * 不再发补偿 UPDATE）；直调回落里没有 DB 事务，仍由调用方按旧口径条件回滚。
   */
  private async runTaskSoftDeleteWrite<T>(
    work: (taskRepo: Repository<Task>, inTransaction: boolean) => Promise<T>,
  ): Promise<T> {
    if (typeof this.dataSource?.transaction === "function") {
      let executed = false;
      const result = await this.dataSource.transaction(async (manager) => {
        executed = true;
        return work(manager.getRepository(Task), true);
      });
      // 真 DataSource 必然执行回调。单测里 transaction 只是空桩（不调用回调）
      // 时回落，避免 work 从未执行、remove 静默返回成功。
      if (executed) return result;
    }
    return work(this.taskRepo, false);
  }

  async create(dto: CreateTaskDto, user?: { id: number } | null) {
    // FEAT-RENAME：名称的服务层守卫。
    //
    // 为什么 DTO 的 @IsTaskName 不够：create() 有一批**编程式调用方**绕过
    // 全局 ValidationPipe——最典型的是 application.service 的 manifest.json
    // 自动注册（`name: taskDef.name || taskDef.id`，直接构造对象调 create）。
    // 没有本守卫时，manifest 里的名字可以带首尾空白/控制字符（进日志行与
    // 通知标题），或超过 255 字符 → PG 报 22001 → 笼统 500。
    //
    // 与本文件既有的 assertRuntimeVersionValid / assertTriggerConfigConsistent
    // 同一纪律（见 548 行注释：服务层守卫存在的理由正是这些内部调用方）。
    const nameProblem = describeTaskNameProblem(dto?.name);
    if (nameProblem) {
      throw new AppError("TASK_NAME_UNAVAILABLE", {
        reason: nameProblem,
      });
    }
    if (dto.dependencies && Object.keys(dto.dependencies).length > 0) {
      // FIX-1.1（依赖链契约）：先校验 value 是真实存在的任务 id——value 是
      // 扇出/环检测的**语义位**，坏 value 必须在写面 400，而不是落库后
      // 让 checkDependencies 永远判不满足（旧契约 {taskId: name} 就是这么
      // 静默失效的）。环/自依赖检测在其后（value=id 后既有代码自然生效）。
      await this.assertDependencyValuesExist(dto.dependencies);
      await this.checkCircularDependency(dto.id, dto.dependencies);
    }
    const normalized = this.normalizeTaskDto(dto);
    // TASKCORE-STATUS-01: 三端口径（DTO/Swagger → 控制器文案 → 实体默认值）
    // 统一为「缺省 paused，显式 status 优先」。服务层显式写入而非依赖 DB
    // DEFAULT：编程式调用方（模板/manifest/MCP）同样拿到 paused，且不受
    // 存量库迁移里旧的 ACTIVE DEFAULT 影响。null 视为缺省。
    if (normalized.status == null) {
      normalized.status = TaskStatus.PAUSED;
    }
    // FIX-1.3: triggerType 与触发配置配对校验（cron ⇒ cronExpression、
    // fixed_rate ⇒ fixedRate≥1）。此前缺校验：API/MCP/自动注册路径可创建
    // 「active 但永不触发」的任务且无任何告警（调度注册条件不满足即静默跳过，
    // misfire 补偿又因 lastTriggerTime 恒空而永久失明）。
    this.assertTriggerConfigConsistent(normalized);
    // python_task_multiversion（FR-06/FR-18/FR-19）：create 路径的终态就是
    // 请求体本身，直接校验。顺序刻意在归属/SSRF 守卫之后、落库之前——保证
    // 既有守卫的报错优先级与消息零变化（既有用例断言 file:// 被拒且不落库）。
    this.assertRuntimeVersionValid(
      normalized.runtimeVersion,
      normalized.runtime,
    );
    // create 的终态就是请求体，作用域门恒 true（全量字段即本次编辑面）。
    await this.assertCodeSourceConsistent(normalized, {
      touchesCodeSource: true,
      touchesRuntime: true,
      context: "create",
    });
    // TASK-PROJ-01: 归属项目校验（存在性 + 授权），见 assertCanAssignProject
    await this.assertCanAssignProject(normalized.projectId, user);
    // A-1: create 的终态就是请求体——broadcast + 应用挂互斥组在写面直接 400
    //（派发面 dispatchBroadcast 不执行互斥占坑，见方法头注）。
    await this.assertBroadcastMutexCompatible(
      normalized.executeMode,
      normalized.applicationId,
      "create",
    );
    // SEC-NEW-2 对齐（W-21 后续）：git 源在**任务写面**即校验。executor 派发时只放行
    // https?://|git@|ssh:// 且拒绝 loopback/私有网段（execute.ts:363-376，python 侧对等）
    // ——此前 admin 不做同类校验，导致「任务创建成功、派发才 400」的两端不一致。
    // 复用部署链同一实现（application.service 亦用 assertSafeGitRepoUrl）。
    if (normalized.gitRepo) {
      await assertSafeGitRepoUrl(normalized.gitRepo);
    }
    // NF-03: 创建即落 owner（含 ADMIN 创建——可追溯，也为 AUTH-02 读面预铺）。
    // normalized 是 CreateTaskDto 形态，ownerUserId 在实体列上——save 前并入。
    (normalized as unknown as Record<string, unknown>)["ownerUserId"] =
      user?.id ?? null;
    // SEC-02: secrets 在持久化边界统一加密（key 未配置时降级明文并 warn）
    normalized.secrets = this.secretsCrypto.encryptForStorage(
      normalized.secrets,
    ) as Record<string, unknown> | null | undefined;
    // R6: 客户端自带 id 时先查重——软删除行对普通 findOne 不可见但同样
    // 占用主键，必须 withDeleted；预检查之外，save 处仍兜底捕获 23505
    //（覆盖并发创建的 TOCTOU 窗口），两者都返回 409 而非裸 500。
    if (normalized.id) {
      const existing = await this.taskRepo.findOne({
        where: { id: normalized.id },
        withDeleted: true,
      });
      if (existing) {
        // LANG-ZH-01 / LANG-ERR-01：本消息同时被
        // `application.service.ts` 的清单自动注册路径以 `.includes("已存在")`
        // 判据识别为「正常跳过」，故迁移到错误码后渲染出的 `zh` **仍然必须
        // 含「已存在」**（`TASK_ID_EXISTS.zh` = 任务 ID「{{id}}」已存在 ✓）
        // ——否则「任务已存在」这个正常场景会被记成 error 级故障。
        throw new AppError("TASK_ID_EXISTS", { id: normalized.id });
      }
    }
    try {
      // TASKCORE-TX-01: task 行 + 初始 v1 快照同一事务。任一步失败整体回滚，
      // 不会留下「列表可见但没有版本快照」的幽灵任务；成功时两者同时在库。
      const saved = await this.runTaskCreateWrite(
        async (taskRepo, versionRepo) => {
          const row = await taskRepo.save(taskRepo.create(normalized));
          await this.saveVersion(row.id, undefined, undefined, row, {
            taskRepo,
            versionRepo,
            requireVersion: true,
          });
          return row;
        },
      );
      // F-4（SEC-02 安全红线）：create 是写路径唯一漏脱敏的返回点——
      // update/pause/resume/updateGlue 经 maskSecretsForResponse，findOne 直接
      // 调 secretsCrypto.maskForResponse（同一个掩码函数、同一契约）；
      // 契约是「API 读取永久脱敏（叶子值回 ******）」。save 返回的是含
      // 明文/密文的原始行，控制器原样回传会把真实凭据带给调用方（并随审计
      // 日志/代理日志落盘）。importDefinition 复用本方法，其响应只取
      // taskId/name，一并覆盖。
      return this.maskSecretsForResponse(saved);
    } catch (err) {
      if (isUniqueViolation(err)) {
        // 技术债 A 组（2026-10-01）：迁移 1790000000050 起 tasks.name 有唯一
        // 索引 idx_tasks_name_unique——预检查窗口外的**并发同名创建**在此落网，
        // 按约束名分流给可读文案（其余唯一冲突维持 R6 既有口径）。
        if (uniqueConstraintName(err) === "idx_tasks_name_unique") {
          throw new AppError("TASK_NAME_EXISTS", {
            name: normalized.name,
          });
        }
        throw normalized.id
          ? new AppError("TASK_ID_EXISTS", { id: normalized.id })
          : new AppError("RESOURCE_EXISTS");
      }
      throw err;
    }
  }

  // ── E-1: 任务定义导入/导出 ──────────────────────────────────────────────
  // 纯逻辑在 task-definition.util.ts（白名单装配/映射/后缀推导，可独立单测）；
  // 本服务层只负责取数、复用 create 链路与重名冲突重试。

  /**
   * E-1: 任务定义导出——返回可下载 JSON 的 payload 与文件名。
   *
   * 取数走既有脱敏读路径 findOne（secrets 先被掩码）+ 导出白名单整键剔除
   * + assertNoSecretMaterial 运行时不变量（/secret/i 键名命中即 fail-closed）
   * ——三层防线保证 SEC-02 红线：secrets 值与键名 alike 绝不出现在导出物中。
   * 权限语义与 GET /tasks/:id 读面完全一致（控制器类级 JwtAuthGuard）。
   */
  async exportDefinition(
    id: string,
    user?: TaskListReadFilterUser,
  ): Promise<TaskExportResult> {
    const task = await this.findOne(id, user);
    return buildTaskExportResult(task);
  }

  /**
   * E-1: 任务定义导入——导出物映射回 CreateTaskDto 后复用 create 链路
   * （DTO 校验在 HTTP 边界由 ImportTaskDto→CreateTaskDto 嵌套完成，normalize/
   * 触发配置配对/代码来源互斥/归属校验等由 create 全量执行）。
   *
   * 名称冲突策略：**绝不覆盖同名任务**。create 只在名称唯一索引
   * （idx_tasks_name_unique）上抛 ConflictException——本导入映射剔除了 id，
   * 不存在 id 冲突面，故捕获 ConflictException 即可断定为重名，按
   * importNameCandidate 追加 ` (imported)` / ` (imported) N` 后缀重试
   * （预检查+重试双保险：预检查不做，重试天然覆盖并发窗口；上限
   * TASK_IMPORT_MAX_NAME_CONFLICTS 次后放弃 409）。
   *
   * secrets 红线对称语义：导入物携带的 secrets 键被映射整体忽略（绝不落库），
   * 导入任务 secrets 为空；响应 warnings 常驻"需重新配置"提示。
   */
  async importDefinition(
    payload: ImportTaskDto,
    user?: { id: number; role?: UserRole } | null,
  ): Promise<TaskImportResult> {
    const { dto, warnings } = mapExportToCreateDto(payload);
    let name = dto.name;
    for (let attempt = 0; ; attempt++) {
      try {
        const created = await this.create({ ...dto, name }, user);
        return { taskId: created.id, name: created.name, warnings };
      } catch (err) {
        if (
          err instanceof ConflictException &&
          attempt < TASK_IMPORT_MAX_NAME_CONFLICTS
        ) {
          name = importNameCandidate(dto.name, attempt + 1);
          continue;
        }
        throw err;
      }
    }
  }

  /**
   * T2-B4 第四刀：实现已迁至 `TaskVersioning` 协作者（**转发层**）。
   *
   * ⚠️ `checkCircularDependency` 是 **private**，被 `create` / `update` 调用；
   * 既有 spec 对它**零耦合**（扫描器实测 0 处）⇒ 转发即零影响。
   */
  private async checkCircularDependency(
    taskId: string,
    dependencies: Record<string, string>,
  ): Promise<void> {
    await this.taskVersioning.checkCircularDependency(taskId, dependencies);
  }

  /**
   * T2-B4 第四刀：实现已迁至 `TaskVersioning` 协作者（**转发层**）。
   *
   * ⚠️ `assertDependencyValuesExist` 是 **private**，被 `create` / `update` 调用；
   * 既有 spec 对它**零耦合**（扫描器实测 0 处）⇒ 转发即零影响。
   */
  private async assertDependencyValuesExist(
    dependencies: Record<string, string>,
  ): Promise<void> {
    await this.taskVersioning.assertDependencyValuesExist(dependencies);
  }

  /**
   * FIX-1.3: triggerType 与触发配置的**配对校验**（create=请求体终态；
   * update=合并后实体终态，故缺省字段保留旧值后仍能判出不一致）。
   *
   *  - triggerType=cron ⇒ cronExpression 非空（非空值自身的合法性由 DTO
   *    IsCron5Field / 调度注册同源校验把关，这里只拦「缺配置」）；
   *  - triggerType=fixed_rate ⇒ fixedRate ≥ 1。
   *
   * 不校验的后果不是报错而是**静默失效**：调度注册条件不满足即不注册任何
   * 定时器（scheduleOne），任务在 UI 显示「计划中」却永不触发，misfire
   * 补偿也因 lastTriggerTime 恒空而永久失明——这比 400 糟糕得多。
   */
  private assertTriggerConfigConsistent(state: {
    triggerType: TaskTriggerType;
    cronExpression?: string | null;
    fixedRate?: number | null;
  }): void {
    if (state.triggerType === TaskTriggerType.CRON) {
      const expr = (state.cronExpression ?? "").trim();
      if (!expr) {
        throw new AppError("TASK_TRIGGER_CRON_CONFIG_REQUIRED");
      }
    }
    if (state.triggerType === TaskTriggerType.FIXED_RATE) {
      const rate = state.fixedRate;
      if (typeof rate !== "number" || !Number.isFinite(rate) || rate < 1) {
        throw new AppError("TASK_TRIGGER_FIXED_RATE_CONFIG_REQUIRED");
      }
    }
  }

  /**
   * T2-B4 第四刀：实现已迁至 `TaskVersioning` 协作者（**转发层**）。
   *
   * ⚠️ `renameDependencyAlias` 是 **private**，被 `update` / `rollbackToVersion`
   * 调用；既有 spec 对它**零耦合**（扫描器实测 0 处）⇒ 转发即零影响。
   */
  private async renameDependencyAlias(
    taskId: string,
    oldName: string,
    newName: string,
  ): Promise<void> {
    await this.taskVersioning.renameDependencyAlias(taskId, oldName, newName);
  }

  /** ADMIN / 无主体 → null（零变化）；其他用户 → 本人创建 ∪ 绑定设备上的任务。 */
  private async readFilterForList(
    user: TaskListReadFilterUser,
  ): Promise<TaskListReadFilter> {
    if (!user || user.role === UserRole.ADMIN) return null;
    const executorIds =
      this.bindings && user.id
        ? await this.bindings.listBoundExecutorIds(user.id)
        : [];
    return { userId: user.id, executorIds };
  }

  /**
   * 读面归属判据（与 GET /tasks 列表口径一致）：
   * - user 为空（内部/工具调用）或 ADMIN → 放行；
   * - 否则需 task.ownerUserId === user.id 或 task.executorId ∈
   *   listBoundExecutorIds(user.id)。
   * 越权抛 403 TASK_READ_FORBIDDEN（不用 404 掩盖，保持与日志读面一致）。
   */
  private async assertTaskReadable(
    task: {
      id: string;
      ownerUserId?: number | null;
      executorId?: string | null;
    },
    user?: TaskListReadFilterUser,
  ): Promise<void> {
    if (!user || user.role === UserRole.ADMIN) return;
    const readFilter = await this.readFilterForList(user);
    if (!readFilter) return;
    const ownerId = task.ownerUserId ?? null;
    const ownerVisible =
      readFilter.userId !== undefined && ownerId === readFilter.userId;
    const executorVisible =
      typeof task.executorId === "string" &&
      task.executorId.length > 0 &&
      readFilter.executorIds.includes(task.executorId);
    if (ownerVisible || executorVisible) return;
    throw new AppError("TASK_READ_FORBIDDEN", { taskId: task.id });
  }

  /**
   * 按 taskId 取任务后做读面归属判定。
   * ADMIN / 无主体直接放行（不查库，保持旧行为）；非 ADMIN 时任务不存在 → 404，
   * 存在但不可见 → 403。
   */
  private async assertTaskReadableById(
    taskId: string,
    user?: TaskListReadFilterUser,
  ): Promise<void> {
    if (!user || user.role === UserRole.ADMIN) return;
    const task = await this.taskRepo.findOne({
      where: { id: taskId, status: Not(TaskStatus.DELETED) },
      select: { id: true, ownerUserId: true, executorId: true },
    });
    if (!task) throw new AppError("TASK_NOT_FOUND", { taskId });
    await this.assertTaskReadable(task, user);
  }

  async findAll(p: ListTasksQueryDto, user?: TaskListReadFilterUser) {
    const readFilter = await this.readFilterForList(user);
    // F-10（DEEP_REVIEW 0ef3bbe）: 轻量投影——?fields=id,name 时只 select
    // 白名单列，跳过 params/secrets/glueSource 等重量列。非法字段 400。
    // （前置解析与 lastStatus 分支共用：两条路径的投影/排序语义必须一致。）
    let select: Record<string, true> | undefined;
    if (p.fields) {
      const requested = p.fields
        .split(",")
        .map((f) => f.trim())
        .filter(Boolean);
      const whitelist = new Set<string>(TASK_PROJECTION_WHITELIST);
      const illegal = requested.filter((f) => !whitelist.has(f));
      if (illegal.length) {
        throw new AppError("TASK_PROJECTION_FIELD_INVALID", {
          fields: illegal.join(", "),
          allowed: TASK_PROJECTION_WHITELIST.join(", "),
        });
      }
      select = Object.fromEntries(requested.map((f) => [f, true])) as Record<
        string,
        true
      >;
    }

    // F-03（本轮审计）: 排序——缺省 createdAt DESC（旧行为逐字节不变）；显式
    // sortBy 走白名单校验（非法字段 400，对齐 fields 投影的既有错误风格）。
    // sortOrder 由 DTO @IsIn(["asc","desc"]) 把关，此处兜底归一为 ASC/DESC。
    //
    // db-8（第 3 轮 db 审计残差）：OFFSET 分页的排序必须是**稳定全序**，故一律
    // 带次级键 `id`。原实现是单键（缺省 `{ createdAt: "DESC" }`，显式 sortBy 则
    // `{ [sortBy]: dir }`）：`createdAt` 虽为微秒精度，但批量创建/同事务写入会让
    // 多条任务落在**同一时刻**，此时 PG 对并列行的返回顺序是**未定义**的（取决于
    // 计划：seq scan / index scan、并行 worker 的完成顺序，甚至换页时统计信息变化
    // 导致换计划）。于是 `skip/take` 翻页会：
    //   · 第 1 页取到 {A,B}、第 2 页的 offset 又落在 {B,C} 上 → **重复**；
    //   · 或 {A,B} → {D,E}，B 与 C 之间的行**再也不会出现** → **遗漏**。
    // 两种都是静默的：HTTP 200、total 也正确，只有把两页拼起来逐行核对才发现。
    // 补 `id` 后 (sortKey, id) 构成全序（id 是 uuid 主键），翻页可重复。
    //
    // 兼容性：行集 / 过滤 / total / 字段全不变，只有"并列行之间"的顺序由未定义
    // 变为确定（次级方向与主排序一致：DESC 主排序 → id DESC）。
    let order: Record<string, "ASC" | "DESC"> = {
      createdAt: "DESC",
      id: "DESC",
    };
    if (p.sortBy) {
      const sortKey = p.sortBy.trim() as TaskSortKey;
      if (!TASK_SORT_WHITELIST.includes(sortKey as never)) {
        throw new AppError("TASK_SORT_FIELD_INVALID", {
          sortBy: p.sortBy,
          allowed: TASK_SORT_WHITELIST.join(", "),
        });
      }
      const dir: "ASC" | "DESC" =
        (p.sortOrder ?? "desc").toUpperCase() === "ASC" ? "ASC" : "DESC";
      // sortBy 自身就是 id 时对象字面量会把同名键折叠成单键；单键 id 本就是
      // 全序，无需也不该再追加次级键。
      order = sortKey === "id" ? { id: dir } : { [sortKey]: dir, id: dir };
    }

    // §2.1（本轮推广）: 游标分页分支——必须在**排序解析之后、过滤装配之前**接入，
    // 因为"游标能不能用"取决于 this.sortKey 的解析结果（见 assertCursorCompatible）。
    // 不带 cursor 时下面一行都不执行，旧路径逐字节不变。
    if (p.cursor !== undefined && p.cursor !== null) {
      this.assertCursorCompatibleWithQuery(p);
      return this.findAllByKeyset(p, select, readFilter);
    }

    // P2-18: lastStatus（最近一次执行状态）——执行维度的派生过滤，Task 实体
    // 无冗余列（刻意不改 schema），走 QueryBuilder 关联子查询分支；不带
    // lastStatus 时保持 findAndCount 既有路径逐字节不变。
    if (p.lastStatus) {
      // order 恒为单键（缺省 createdAt 或校验后的 sortBy）
      const [[sortKey, dir]] = Object.entries(order) as Array<
        [string, "ASC" | "DESC"]
      >;
      return this.findAllByLastStatus(p, select, sortKey, dir, readFilter);
    }

    // 过滤条件装配（抽成私有方法，keyset 分支复用同一份，杜绝两套过滤漂移）
    const where = this.buildTaskListWhere(p, readFilter);

    const [list, total] = await this.taskRepo.findAndCount({
      where,
      select,
      skip: (p.page - 1) * p.pageSize,
      take: p.pageSize,
      order,
    });
    this.maskListSecrets(list, select);
    await this.attachLastExecutionSummary(list);
    return paginate(list, total, p.page, p.pageSize);
  }

  /**
   * `findAll` 的过滤条件装配（**唯一**真值源，OFFSET / lastStatus / keyset 三条
   * 路径共用）。
   *
   * 提取动机：§2.1 推广引入第三条分支时，若把这段复制过去，任何一处过滤语义
   * 变更（例如新加一个 `triggerType` 过滤）都必须记得改三遍——漏一处就是"某个
   * 端点悄悄不过滤"，而这类缺陷在 mock 掉 API 层的单测里全是绿的。故只留一份。
   *
   * 语义：
   *   · 基线 `status != DELETED`；显式 `p.status`（除 `DELETED` 外）精确等值
   *     **替换**基线；显式 `status=DELETED` 走"恒不命中"谓词——见方法内注；
   *   · `q`（name OR description）走**数组 where**（TypeORM 数组 = 元素间 OR、
   *     元素内 AND）；无 q 时保持单对象 where，既有路径逐字节不变。
   *     NETOPT-3⑤：ILIKE 的 `_`/`%` 一律转义按字面量匹配。
   *   · `name` + `q` 同时给出取**交集**（DTO 明文契约）：q 的 name 分支用
   *     `And()` 并列而非展开覆盖（展开会把 p.name 静默丢弃、结果集变宽）。
   *   · AUTH-01：`projectId="default"` → 未分配行与默认项目行一起命中。
   */
  private buildTaskListWhere(
    p: ListTasksQueryDto,
    readFilter?: TaskListReadFilter,
  ): Record<string, unknown> | Record<string, unknown>[] {
    const base: Record<string, unknown> = {
      status: Not(TaskStatus.DELETED),
    };
    if (p.status) {
      // 读面兜底（SOFT-DELETE-READ-GUARD）：`status=DELETED` 的行绝不从列表读面
      // 外泄——尤其 remove() 两步之间可能残留「status=deleted + deletedAt=NULL」
      // 的中间态（softDelete 失败且补偿写未命中时，TypeORM 的自动软删过滤挡不住
      // deletedAt=NULL）。status 是非空列，IsNull() 恒不命中 ⇒ 该筛选退化为安全
      // 空集；其余状态仍是精确等值替换基线，既有 `?status=active/paused` 语义不变。
      base.status =
        p.status === TaskStatus.DELETED
          ? (IsNull() as never)
          : (p.status as TaskStatus);
    }
    if (p.name) base.name = ILike(`%${escapeLikePattern(p.name)}%`);
    const nameFilter = base.name as never;
    // 等值过滤：runtime / triggerType / applicationId 同构，逐列写入 base。
    // FEAT-TRIGGER-FILTER：triggerType 此前**一行没被读**——DTO 用
    // @IsEnum(TaskTriggerType) 严格校验（= 已对外承诺），实现却忽略 ⇒ 前端选
    // 「触发方式=Cron」拿到未过滤全量（200 + 全量 total），连"筛选没生效"都不说。
    // 进 base 即对 q 的两个 OR 元素自动生效（元素内 AND）。
    for (const k of TASK_LIST_EQUALITY_FILTERS) if (p[k]) base[k] = p[k];
    if (p.projectId)
      base.projectId =
        p.projectId === "default"
          ? Or(IsNull(), In([DEFAULT_PROJECT_ID]))
          : p.projectId;

    // 关键字检索：name OR description。两个数组元素各自带上 base 的全部
    // AND 条件（TypeORM 的数组语义是元素间 OR，元素内 AND）——否则
    // runtime/projectId 等过滤会被 OR 短路掉。
    const branches: Record<string, unknown>[] = p.q
      ? [
          // name 分支：base 已有 name 过滤时并列（And）而非覆盖。
          {
            ...base,
            name:
              nameFilter !== undefined
                ? And(nameFilter, ILike(`%${escapeLikePattern(p.q)}%`) as never)
                : ILike(`%${escapeLikePattern(p.q)}%`),
          },
          // description 可空：NULL ILIKE x 结果为 NULL（非 true），自然不命中，
          // 无需 COALESCE。base.name（若存在）仍在此分支生效（元素内 AND）。
          { ...base, description: ILike(`%${escapeLikePattern(p.q)}%`) },
        ]
      : [base];
    if (!readFilter) return branches.length === 1 ? branches[0] : branches;
    // 归属谓词与 q 的 OR 分支做笛卡尔积：数组 where 元素内 AND、元素间 OR，
    // 故搜索与归属两个维度都不会被对方短路。
    const owners: Record<string, unknown>[] = [];
    if (readFilter.userId) owners.push({ ownerUserId: readFilter.userId });
    if (readFilter.executorIds.length)
      owners.push({ executorId: In(readFilter.executorIds) });
    if (!owners.length) owners.push({ id: IsNull() }); // PK 非空 ⇒ 恒不命中
    return branches.flatMap((b) => owners.map((o) => ({ ...b, ...o })));
  }

  /**
   * §2.1（推广到 GET /tasks）：**游标与本次查询是否可组合**的唯一判定点。
   *
   * 只做"能不能用"的判定，不碰游标内容——格式合法性由 `decodeKeysetCursor`
   * 负责（纯函数，见 common/utils/keyset-cursor.util.ts）。两个组合一律 400：
   *
   * ## ① `cursor` + 显式 `sortBy`（哪怕写的正是 `createdAt`）
   *
   * keyset 游标编码的是**某一组排序键的原值**。本端点的 `sortBy` 白名单有 14 个
   * 键、且方向可正可反，而游标只对 `(createdAt DESC, id DESC)` 这一套序有意义。
   * 放开自由组合的结果不是报错，而是**语义错乱**：查询按 `priority` 序返回，游标
   * 里的 `createdAt` 在该序里毫无位置 → "继续"的起点无意义 → 漏行/重行，且每页
   * 都是 200。故宁可显式拒绝。
   *
   * 为什么连 `sortBy=createdAt` 也拒：调用方传它就说明它认为"可以自定义排序 +
   * 游标"，这个心智模型本身就是错的；而放行它还要额外确认 `sortOrder` 也是
   * `desc`（`asc` 时游标方向相反，必然错乱）。与其做一串"恰好正确才放行"的
   * 条件判断，不如让契约只有一种正确姿势：**带 cursor 就不许带 sortBy**。
   *
   * ## ② `cursor` + `lastStatus`
   *
   * `lastStatus` 走独立的 QueryBuilder 分支（EXISTS 关联子查询，见
   * findAllByLastStatus）。技术上并非不可支持——外层 task 的过滤与排序和 keyset
   * 完全正交，把元组谓词加到同一 qb 上即可。**但本轮不做**，理由是范围与风险：
   * 那条分支的 where 装配是手写的 qb 链（与 findAndCount 的 where 对象是两套
   * 表达），要复核它 6 个过滤项与 keyset 谓词的 AND 优先级、投影形态、count 语义
   * （getManyAndCount 会剥掉 take 但保留 where），属于"再写一条新查询路径"。
   * 在无法保证同等的漏/重验证覆盖之前，**拒绝比静默错乱好**——这与本模块头注
   * "非法一律 400，绝不静默降级"是同一取舍。
   *
   * ⚠️ 拒绝这两组合是**加性**的：不带 cursor 时它们的行为一个字节都没变
   * （`sortBy` / `lastStatus` 单独使用照常工作）。
   */
  private assertCursorCompatibleWithQuery(p: ListTasksQueryDto): void {
    if (p.sortBy !== undefined && p.sortBy !== null) {
      throw new AppError("VALIDATION_FAILED", {
        detail:
          "cursor 不能与 sortBy 同时使用（分页游标绑定固定的排序键 createdAt DESC, id DESC；自定义排序请改用 page/pageSize 的 OFFSET 分页）",
      });
    }
    if (p.lastStatus !== undefined && p.lastStatus !== null) {
      throw new AppError("VALIDATION_FAILED", {
        detail:
          "cursor 不能与 lastStatus 同时使用（按最近一次执行状态过滤走独立的子查询分支，暂不支持游标分页；请改用 page/pageSize 的 OFFSET 分页）",
      });
    }
  }

  /**
   * §2.1（推广到 GET /tasks）keyset 分支：`(createdAt, id) < (cursorAt, cursorId)`
   * 的元组游标翻页。
   *
   * ## 与 executions 分支（getExecutionsByKeyset）的关系
   *
   * 形态与论证**照抄**那边，两处差异都是本端点（任务列表）特有的：
   *   · 过滤条件来自 `buildTaskListWhere`（status/name/q/runtime/applicationId/
   *     projectId），不是 executions 的 `{taskId, status}`；
   *   · 排序**只有一种**：`(createdAt DESC, id DESC)`——`sortBy` 已被
   *     `assertCursorCompatibleWithQuery` 拒掉，故这里的排序键与游标元组**必然
   *     同源**（这正是 keyset 正确性的前提）。
   *
   * ## 为什么 SQL 里用"行值比较 + 子查询取游标行"，而不是毫秒区间
   *
   * 与 `getExecutionsByKeyset` 同一结论（那里有完整实测与证伪记录，此处不重复
   * 长篇论证）。要点：
   *
   *   · `tasks."createdAt"` 是 **naive** `timestamp`，`information_schema` 给出
   *     `datetime_precision = 6`（微秒）；建表迁移 `"createdAt" TIMESTAMP NOT
   *     NULL DEFAULT now()`（未限定精度 = PG 默认 `timestamp(6)`），实体是裸
   *     `@CreateDateColumn()`，全量迁移史里**没有** `ALTER COLUMN ... TYPE` 降精度；
   *   · 写路径不显式赋值 createdAt → 取 `now()`（**事务开始时间**）。同事务批量
   *     插入共享同一微秒值，**跨事务**的同毫秒插入会得到不同微秒值（实测
   *     autoflow_test 里 3/3 行都带非零微秒分量，如 `…:01.357218`）；实体读出后
   *     被截成毫秒（`…:01.357`）。
   *
   * 故 **不能**用下面这种"毫秒半开区间"（704f749e 的原实现，已用真 PG 证伪）：
   *
   *      (createdAt < :at OR (createdAt < :atNext AND id < :cursorId))
   *
   * 分支②隐含"同毫秒内排序完全由 id 决定"，**只在同毫秒行的微秒值恰好相等时
   * 成立**。
   *
   * #### 精确触发条件
   *
   * 同毫秒内存在「**微秒更小**（时间上在游标之后）但 **id 更大**（`> cursorId`）」
   * 的行 → 分支② 的 `id < cursorId` 判它"不满足" → **静默漏行**；反向则会把
   * 时间上在游标**之前**的行误返回（游标行被再次返回 → 原地打转）。
   * ⚠️ **id 与微秒同序时不显形**，故能同时骗过 CI 与人工冒烟。
   *
   * 实测（同毫秒 4 行微秒 .000100/.000200/.000300/.000400，取 .000400 做游标）：
   * 半开区间返回 **4 行**（含游标行本身）❌，行值比较返回 **3 行** ✅。
   *
   * 现在用的写法：
   *
   *      (task.createdAt, task.id) < (
   *        SELECT c."createdAt", c.id FROM tasks c WHERE c.id = :cursorId
   *      )
   *
   * 游标只带 `id`，精确时间由子查询按主键取**库内原值**（含微秒）——DB 值比
   * DB 值，JS 毫秒截断不参与运算，零精度损失；子查询是 PK 单行查找，外层仍走
   * (createdAt, id) 范围扫描。
   *
   * #### 已知且**有意**的语义：游标行被删除 → 该页为空
   *
   * 上面的子查询依赖"游标行仍在库里"。若调用方翻页期间该任务被删除（或硬删），
   * 子查询无行 → 行值比较得 NULL → WHERE 为假 → **本页返回空 items**，
   * `nextCursor: null`。这是刻意选择的**安全提前结束**：
   *   · 不会错行、不会重复（对比：用毫秒近似值硬续会重新引入精度缺陷）；
   *   · 调用方看到"空页 + nextCursor:null"即可判定翻完，语义自洽；
   *   · 任务列表是**软删**（`status=deleted`）为主，硬删极少，实际触发面很小。
   * 有一条用例专门钉住这个行为（tasks-keyset-pagination.spec.ts「游标行被删除」），
   * 将来若有人想改回半开区间，会先撞上它。
   *
   * ### 附带消除的两个坑
   *
   * ① **时区**：早期实现把游标里的 UTC ISO 串**当字符串**绑定。naive
   *    `timestamp` 列上，PG 把带 `Z` 的文本强转时会**丢弃时区**、按会话本地墙钟
   *    解释；`TimeZone=Asia/Shanghai` 下比较值比真实值早 8 小时。实测（同一游标
   *    行，`WHERE "createdAt" < $1` 命中行数，真值 2 行）：字符串参数 → **0 行**
   *    （静默漏行），`Date` 参数 → **2 行**。正偏移时区漏行、负偏移时区重复返回，
   *    `TZ=UTC` 容器里完全隐形 —— 故测试必须用**与时区无关**的断言。
   * ② **精度**：见上，半开区间本身不成立。
   *
   * 现行写法**完全不把时间下传**（由子查询取库内值），两类问题从根上消失；游标
   * 载荷仍保留 ISO 串（毫秒）只为排障可读与 forward-compat，不参与比较运算。
   *
   * ## `total` / `page` 的口径
   *
   * 与 executions 分支一致：`getManyAndCount()` 会剥掉 take/limit 再 COUNT（见
   * typeorm `executeCountQuery`），故 `total` 仍是**同过滤条件下的真实总数**，
   * 不返回 -1/近似值；`page` 回显 1（keyset 与 OFFSET 的"第 N 页"不是同一套
   * 坐标系，回显调用方的 page 会诱导混用）。
   */
  private async findAllByKeyset(
    p: ListTasksQueryDto,
    select: Record<string, true> | undefined,
    readFilter?: TaskListReadFilter,
  ) {
    // 空串 = 调用方显式声明的 keyset 起点（见 getExecutions 的同款约定）；
    // 非空则必须是合法游标，否则 400 —— 绝不降级到 OFFSET 分支。
    const cursor = p.cursor === "" ? null : decodeKeysetCursor(p.cursor);

    const qb = this.taskRepo
      .createQueryBuilder("task")
      // 排序键与游标元组必须同源（createdAt DESC, id DESC）——sortBy 已在
      // assertCursorCompatibleWithQuery 拒掉，故此处恒为该序。
      .orderBy("task.createdAt", "DESC")
      .addOrderBy("task.id", "DESC");

    // 过滤条件：与 OFFSET 分支共用 buildTaskListWhere（单对象或 OR 数组）。
    // qb.where 接受对象**数组**并按 "(a) OR (b)" 加括号拼接（实测 typeorm
    // 1.1.1 getWhereCondition → createWhereConditionExpression），与
    // findAndCount 的数组 where 语义完全一致——故两条路径不会漂移。
    qb.where(this.buildTaskListWhere(p, readFilter) as never);

    // total 必须在加游标谓词**之前**定格（理由同 getExecutionsByKeyset：typeorm
    // 的 COUNT 保留 WHERE，getManyAndCount 会把「共 N 条」算成「剩余 N 条」）。
    // 旧实现在加了游标之后调 getManyAndCount，缺陷被 mock 掩盖——那个 mock
    // 的注释写着「真实的 COUNT 也不含游标」（错的），比生产"更正确"。
    //
    // 这里 clone 出一份**独立的** count builder（快照 = 过滤装配 + 排序，不含
    // 游标、不含 take），页查询继续用原 qb；两条查询在 Promise.all 里同拍下发。
    // 分体的意义：count 与页查询各持一份可变 expressionMap，total 的语义不再
    // 依赖 typeorm「getCount() 在第一个 await 之前同步拼好 count SQL」这一内部
    // 时序（`QueryExpressionMap.clone()` 逐项拷贝 wheres/parameters/orderBys/take，
    // 见 node_modules/typeorm/query-builder/QueryExpressionMap.js:263）。并行化
    // 本身不改变语义：count 仍是「同过滤条件下、不含游标的全量行数」。
    const countQb = qb.clone();
    const totalPromise = countQb.getCount();

    if (cursor) {
      // 元组游标——**行值比较**，游标那一行的精确 (createdAt, id) 由子查询按
      // 主键从库里取回（含微秒）。**不要**改回"毫秒半开区间"：那版在同毫秒内
      // 微秒不同的行上会漏行/返回游标之前的行，已用真 PG 实测证伪，完整论证见
      // `getExecutionsByKeyset` 头注「已证伪的写法 / 现在的写法」两节。
      //
      // 精度：DB 值比 DB 值，JS Date 的毫秒截断完全不参与运算 → 零精度损失。
      // 索引：子查询是 PK 单行查找，外层仍走 (createdAt, id) 范围扫描。
      // 游标行被并发删除：子查询无行 → 比较得 NULL → WHERE 为假 → 本页为空，
      // 调用方看到 nextCursor: null 即视为翻完（安全地提前结束，不错行不重复）。
      qb.andWhere(
        `(task.createdAt, task.id) < (
           SELECT c."createdAt", c.id FROM tasks c WHERE c.id = :cursorId
         )`,
        { cursorId: cursor.id },
      );
    }

    // F-10 投影（QB 形态：task.<col> 列表）——白名单校验已在 findAll 前置段完成，
    // secrets 永不可能出现在 select 内。不投影时 qb 实体化全部列，与
    // findAndCount 的默认投影一致（含 secrets，随后由 maskListSecrets 脱敏）。
    //
    // ⚠️ 游标续页的边界：keyset 必须能从本页最后一行取到 (createdAt, id)。
    // TypeORM 对 partial select 只自动补**虚拟**主键（hydrate 后即剔除），
    // createdAt 更不会自动补——若 ?fields= 未请求这两列，rows 里就没有它们，
    // nextKeysetCursor 会返回 null；此时 hasMore=true 却下发「末页」游标，
    // 客户端静默少翻所有后续页。故 SQL 恒取两列，编完游标后再从响应剔除未
    // 请求的那几列，保持 ?fields= 的投影契约（与不带 cursor 时逐键一致）。
    if (select) {
      const projected = Object.keys(select).map((col) => `task.${col}`);
      if (!select.createdAt) projected.push("task.createdAt");
      if (!select.id) projected.push("task.id");
      qb.select(projected);
    }

    // 多取一行：用"有没有第 N+1 行"判断 hasMore，避免额外的 exists 查询。
    qb.take(p.pageSize + 1);

    // 两条查询同拍下发：count 在克隆体上、页查询在原件上，互不共享可变状态。
    const [total, rows] = await Promise.all([totalPromise, qb.getMany()]);

    const hasMore = rows.length > p.pageSize;
    const list = hasMore ? rows.slice(0, p.pageSize) : rows;
    this.maskListSecrets(list, select);
    await this.attachLastExecutionSummary(list);
    // 游标必须先编（依赖 createdAt/id，此时还在），再把 ?fields= 未请求的
    // 游标列从响应里剔除——否则投影契约被破坏（多出未请求的列）。
    // 用浅拷贝而非原地 delete：仓储可能复用行对象引用（内存替身即如此），
    // 原地删会污染下一次查询的入参，且 paginate 返回的就是同一批对象。
    const nextCursor = hasMore ? nextKeysetCursor(list) : null;
    let responseList = list;
    if (select) {
      responseList = list.map((t) => {
        const clone = { ...t } as Partial<Task> & Record<string, unknown>;
        if (!select.createdAt) delete clone.createdAt;
        if (!select.id) delete clone.id;
        return clone as Task;
      });
    }
    return paginate(responseList, total, 1, p.pageSize, {
      // 还有下一页 → 用本页最后一行编游标；否则显式 null（末页标记）。
      nextCursor,
    });
  }

  /**
   * SEC-02/F-10 列表后处理（findAndCount 与 lastStatus QB 两分支共用同一段）：
   * 默认投影下列表响应 secrets 永久脱敏（叶子值回 ******，密文不外泄）；
   * 投影模式下 secrets 不在 select 内，不进入该循环（maskForResponse 收到
   * undefined 仍是 no-op，不会把 undefined 写成掩码——语义与内联版一致）。
   */
  private maskListSecrets(
    list: Task[],
    select: Record<string, true> | undefined,
  ): void {
    if (select) return;
    list.forEach((t) => {
      t.secrets = this.secretsCrypto.maskForResponse(t.secrets) as
        Record<string, unknown> | null | undefined;
    });
  }

  /**
   * P1-1（UX 评审 2026-11-15）: 列表行内联「最近一次真实执行」摘要。
   *
   * 背景：任务列表首屏必须回答「上次跑成什么样 / 耗时多久 / 能否直达那次执行」，
   * 此前 lastRun 列只有 lastTriggerTime 相对时间，没有结果、耗时与深链；前端再逐
   * 任务拉执行历史会形成 N 次请求（N+1）。这里按当前页 taskId 集合做**一次**批量
   * 查询，JS 侧按 taskId 取最新一条；口径与 lastStatus 筛选一致——synthetic 合成行
   * （因上游失败而没轮到跑的 cancelled 占位）不参与「最新执行」。
   *
   * 失败兜底：摘要查询异常不拖垮列表——记 warn，各行 lastExecution 置 null，前端
   * 回落到「从未执行 / 仅相对时间」的既有展示。?fields= 投影模式下照常回填：摘要
   * 属于读面派生视图，不在字段白名单内裁剪。
   */
  private async attachLastExecutionSummary(list: Task[]): Promise<void> {
    const ids = [...new Set(list.map((t) => t.id).filter(Boolean))];
    if (ids.length === 0) return;

    let rows: TaskExecution[];
    try {
      if (typeof this.execRepo.createQueryBuilder === "function") {
        // PERF-LASTEXEC-01: 每任务只取最新一条。DISTINCT ON 的首个 ORDER BY
        // 键必须与 DISTINCT 键一致，随后 (createdAt DESC, id DESC) 正好命中
        // 迁移 1790000000049 的 idx_task_executions_task_id_created_at_id
        // (taskId, createdAt DESC, id DESC)；返回行数恒 ≤ 任务数 N，不随每个
        // 任务的历史执行条数线性放大。
        rows = await this.execRepo
          .createQueryBuilder("e")
          .select([
            "e.id",
            "e.taskId",
            "e.status",
            "e.startTime",
            "e.endTime",
            "e.duration",
            "e.createdAt",
          ])
          .distinctOn(["e.taskId"])
          .where("e.taskId IN (:...ids)", { ids })
          .andWhere("e.synthetic = false")
          .orderBy("e.taskId", "ASC")
          .addOrderBy("e.createdAt", "DESC")
          .addOrderBy("e.id", "DESC")
          .getMany();
      } else {
        // 内存替身单测兜底：真实装配恒有 QueryBuilder；这里保留 take 上界，
        // 避免测试桩把全量历史喂进映射逻辑（生产语义以上方 DISTINCT ON 为准）。
        rows = await this.execRepo.find({
          where: { taskId: In(ids), synthetic: false },
          order: { createdAt: "DESC", id: "DESC" },
          take: ids.length,
          select: {
            id: true,
            taskId: true,
            status: true,
            startTime: true,
            endTime: true,
            duration: true,
            createdAt: true,
          },
        });
      }
    } catch (err) {
      this.logger.warn(
        `attachLastExecutionSummary 批量查询失败，列表行 lastExecution 置空: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      for (const t of list) {
        (t as Task & { lastExecution: unknown }).lastExecution = null;
      }
      return;
    }

    const latest = new Map<string, TaskExecution>();
    for (const row of rows) {
      if (!latest.has(row.taskId)) latest.set(row.taskId, row);
    }
    for (const t of list) {
      const row = latest.get(t.id);
      (
        t as Task & {
          lastExecution: {
            id: string;
            status: ExecutionStatus;
            startTime: Date | null;
            endTime: Date | null;
            duration: number | null;
            createdAt: Date;
          } | null;
        }
      ).lastExecution = row
        ? {
            id: row.id,
            status: row.status,
            startTime: row.startTime,
            endTime: row.endTime,
            duration: row.duration ?? null,
            createdAt: row.createdAt,
          }
        : null;
    }
  }

  /**
   * P2-18: findAll 的 lastStatus 分支（QueryBuilder 版）。
   *
   * 语义对齐 findAndCount 路径的全部约定——status!=DELETED 基线（显式非 DELETED
   * status 时精确等值替换基线；显式 status=DELETED 走恒假谓词，见方法内注）、
   * name ILIKE、
   * runtime/applicationId 等值、projectId "default"→(IS NULL OR 默认项目)、
   * F-03 排序白名单与方向归一、F-10 投影、分页 skip/take、SEC-02 脱敏后处理
   * （maskListSecrets 同段共用）——仅多一个 EXISTS 子查询：
   *
   *   该任务最近一次执行（task_executions 中该 taskId 下 createdAt DESC、
   *   tie-break id DESC 的第一条）的 status = :lastStatus。
   *
   * 最近一次还在 pending/running 也如实参与筛选（值班看到的就是当前真实状态）。
   *
   * ⚠️ 过滤项**不复用** `buildTaskListWhere`——本方法是手写 qb 链逐项镜像那份
   * 对象 where。故任何新过滤项都必须在此再写一次（FEAT-TRIGGER-FILTER 的
   * triggerType 即补的第二处），否则「lastStatus + 新过滤项」会静默丢弃新条件、
   * 并与 OFFSET/keyset 两路给出不同结果集。
   *
   * S8（迁移 1790000000091）：子查询里的「最新执行」带 `te2.synthetic = false` ——
   * 合成行（G2 为「因上游失败而没跑」的下游补的 cancelled 行）**从未运行**，
   * 不能代表「上次执行状态」。只影响筛选，不影响列表返回的行集。
   *
   * 索引注记（核实于 task-execution.entity.ts @Index 声明 + 迁移史）：
   * - EXISTS 外层（te）：te."taskId" = task."id" AND te."status" = :lastStatus
   *   命中复合索引 idx_task_executions_task_id_status(taskId, status)；
   * - 最内标量子查询（te2）：按 IDX_task_executions_taskId（taskId 单列索引，
   *   1717473142679 建立）定位该任务的执行行后排序取 TOP1——行数规模 = 单任务
   *   执行数，无 (taskId, createdAt) 复合索引可接受；如生产画像显示单任务执行
   *   数巨大再评估迁移，本轮不加。
   * - 子查询经 TypeORM QB API 生成（本仓无自定义 namingStrategy，物理列名为
   *   驼峰 "taskId"/"createdAt"——切勿手写 snake_case 的 task_id/created_at）。
   */
  private async findAllByLastStatus(
    p: ListTasksQueryDto,
    select: Record<string, true> | undefined,
    sortKey: string,
    dir: "ASC" | "DESC",
    readFilter?: TaskListReadFilter,
  ) {
    const qb = this.taskRepo.createQueryBuilder("task");

    // where 基线与过滤项逐项镜像 findAndCount 路径
    if (p.status && p.status !== TaskStatus.DELETED) {
      qb.where("task.status = :__status", { __status: p.status });
    } else if (p.status === TaskStatus.DELETED) {
      // 与 findAndCount/keyset 共用 buildTaskListWhere 的读面兜底同口径：
      // 显式 status=deleted 也必须取不到「status=deleted + deletedAt=NULL」的
      // 中间态行。恒假谓词（同一非空列既等于又不等于 DELETED）⇒ 安全空集。
      qb.where("task.status = :__deleted AND task.status != :__deleted", {
        __deleted: TaskStatus.DELETED,
      });
    } else {
      qb.where("task.status != :__deleted", { __deleted: TaskStatus.DELETED });
    }
    if (p.name) {
      // NETOPT-3⑤ 同源：转义 LIKE 元字符，按字面量匹配（见 findAll 注释）。
      qb.andWhere("task.name ILIKE :__name", {
        __name: `%${escapeLikePattern(p.name)}%`,
      });
    }
    // q（关键字，name OR description）——与 findAndCount 分支逐项镜像。
    // 括号必须显式：不加会把 OR 的右半边提到与前面所有 AND 同级，使
    // runtime/projectId 等过滤被 OR 短路（"搜索能用了，但筛选器失效"）。
    if (p.q) {
      const like = `%${escapeLikePattern(p.q)}%`;
      qb.andWhere("(task.name ILIKE :__q OR task.description ILIKE :__q)", {
        __q: like,
      });
    }
    // 等值过滤：与 buildTaskListWhere **逐个镜像**——本分支不复用那份对象
    // where（手写 qb 链），故同一份列清单必须再走一遍；两边共用常量，
    // 新增过滤项不会再出现"某条路径悄悄不过滤"（triggerType 即这样漏掉的）。
    for (const k of TASK_LIST_EQUALITY_FILTERS)
      if (p[k]) qb.andWhere(`task.${k} = :__${k}`, { [`__${k}`]: p[k] });
    // AUTH-01 同款语义："default" → 未分配行与默认项目行一起命中
    if (p.projectId) {
      if (p.projectId === "default") {
        qb.andWhere(
          "(task.projectId IS NULL OR task.projectId = :__defaultPid)",
          { __defaultPid: DEFAULT_PROJECT_ID },
        );
      } else {
        qb.andWhere("task.projectId = :__projectId", {
          __projectId: p.projectId,
        });
      }
    }

    // Round16 归属过滤：手写 qb 分支必须与对象 where 同口径。
    if (readFilter) {
      const parts: string[] = [];
      const params: Record<string, unknown> = {};
      if (readFilter.userId) {
        parts.push("task.ownerUserId = :__viewerOwner");
        params.__viewerOwner = readFilter.userId;
      }
      if (readFilter.executorIds.length) {
        parts.push("task.executorId IN (:...__viewerExecutors)");
        params.__viewerExecutors = readFilter.executorIds;
      }
      qb.andWhere(
        parts.length ? `(${parts.join(" OR ")})` : "task.id IS NULL",
        params,
      );
    }

    // lastStatus EXISTS：关联子查询（te/te2 引用外层别名 task 的行）
    const latestSub = this.execRepo
      .createQueryBuilder("te2")
      .select("te2.id")
      .where("te2.taskId = task.id")
      // S8（迁移 1790000000091）：**「最新执行」= 最新的真实尝试**，合成行不参与。
      //
      // 为什么：`lastStatus` 的语义是「这个任务上次到底跑成什么样」。G2 为「因上游
      // 失败而没跑」的下游补的那条 cancelled 行（synthetic=true）**从未运行**，
      // 若让它顶替「最新执行」，`lastStatus=cancelled` 会筛出一个「上次其实是成功」
      // 的任务——运维按「上次取消了」去排查，而事实是「它上次跑成功了，只是这一轮
      // 因上游坏而没轮到」，方向完全错。故谓词加在**取最新行的那个子查询**上
      // （te2），te 只是按 id 回查该行的 status，无需重复。
      //
      // 注意口径边界：这里只改**筛选**（哪些任务命中 lastStatus），不改任何列表
      // 返回的行集——合成行在 list_executions 里照旧可见（那是它存在的全部价值）。
      .andWhere("te2.synthetic = false")
      .orderBy("te2.createdAt", "DESC")
      .addOrderBy("te2.id", "DESC")
      .limit(1);
    const existsSub = this.execRepo
      .createQueryBuilder("te")
      .select("1")
      .where("te.taskId = task.id")
      .andWhere("te.status = :lastStatus", { lastStatus: p.lastStatus })
      .andWhere(`te.id = (${latestSub.getQuery()})`)
      .setParameters(latestSub.getParameters());
    qb.andWhere(`EXISTS (${existsSub.getQuery()})`, existsSub.getParameters());

    // F-10 投影（QB 形态：task.<col> 列表）——白名单校验已在 findAll 前置段
    // 完成，secrets 永不可能出现在 select 内。
    if (select) {
      qb.select(Object.keys(select).map((col) => `task.${col}`));
    }
    // F-03 排序（sortKey 已过白名单，无注入面）
    //
    // db-8：与 findAll 的 OFFSET 分支同款——本分支同样用 skip/take，故排序也
    // 必须是稳定全序，必须补 `id` 决胜键（否则同刻行翻页重复/遗漏，理由逐条
    // 见 findAll 里 db-8 那段注释）。sortKey 本身是 id 时已全序，不重复追加。
    qb.orderBy(`task.${sortKey}`, dir);
    if (sortKey !== "id") qb.addOrderBy("task.id", dir);
    qb.skip((p.page - 1) * p.pageSize).take(p.pageSize);

    const [list, total] = await qb.getManyAndCount();
    this.maskListSecrets(list, select);
    await this.attachLastExecutionSummary(list);
    return paginate(list, total, p.page, p.pageSize);
  }

  async findOne(id: string, user?: TaskListReadFilterUser) {
    const t = await this.taskRepo.findOne({
      where: { id, status: Not(TaskStatus.DELETED) },
    });
    if (!t) throw new AppError("TASK_NOT_FOUND", { taskId: id });
    await this.assertTaskReadable(t, user);
    // SEC-02: 详情响应同样脱敏；写路径（update）走独立归一化，不受影响
    t.secrets = this.secretsCrypto.maskForResponse(t.secrets) as
      Record<string, unknown> | null | undefined;
    return t;
  }

  /**
   * R-01: 写路径专用取数——返回**未经 maskForResponse 脱敏**的原始实体
   * （secrets 保持库中密文/明文原值），status 过滤与 findOne 完全一致
   * （排除 DELETED）。凡把 findOne() 的脱敏结果直接 save 回库的写路径，
   * 都会把字面量 "******" 整体覆盖到真实 secrets 上（不可逆损毁）——
   * 与 application.service R1 同型修复：写面一律走本方法取数，返回体
   * 再统一经 maskSecretsForResponse 脱敏（读面 findOne 保持脱敏不变）。
   */
  private async findByIdRaw(id: string): Promise<Task> {
    const t = await this.taskRepo.findOne({
      where: { id, status: Not(TaskStatus.DELETED) },
    });
    if (!t) throw new AppError("TASK_NOT_FOUND", { taskId: id });
    return t;
  }

  /**
   * R-01: 写路径返回体统一脱敏——写路径内部消费 RAW 行（findByIdRaw），
   * HTTP 面返回前把 secrets 掩码回 ******，响应契约与既往（消费脱敏副本
   * 时的偶然结果）逐字节一致。
   */
  private maskSecretsForResponse<
    T extends { secrets?: Record<string, unknown> | null | undefined },
  >(t: T): T {
    t.secrets = this.secretsCrypto.maskForResponse(t.secrets) as
      Record<string, unknown> | null | undefined;
    return t;
  }

  async update(
    id: string,
    dto: UpdateTaskDto,
    user?: { id: number; role: UserRole } | null,
    fencingToken?: string,
  ) {
    // R-01: 写路径走 RAW 取数——findOne 的脱敏副本一旦 save 回库，会把
    // "******" 字面量覆盖到真实 secrets（PATCH 不带 secrets 时必现）。
    const t = await this.findByIdRaw(id);
    // NF-03: 写面属主守卫（ADMIN 全量/属主自己/无主仅 ADMIN）
    await this.assertCanWriteProjectAware(t, user);
    // A4（第三轮审计·中）：乐观锁（可选）——DTO 显式带 expectedUpdatedAt 时
    // 与库内行 updatedAt 比对，不符 → 409，防两个控制台标签页互踩写丢。
    // **缺省（undefined/null）= 跳过检查**：MCP/CLI/SDK 等旧调用方零影响。
    // 比较两侧同一 hydrated Date 的毫秒值（PG 微秒精度在 hydration 时截断，
    // API 序列化与本次比对读的是同一形态，毫秒比较稳定）；不可解析的时间串
    // 按「版本不符」处理（fail-closed，同样 409）。
    // R52（ADR-026 规则 2）：**乐观锁下沉到写谓词**，不再「读后比对」。
    //
    // 旧实现在这里比一次、再在 patchTaskColumns 里无条件写——两次之间的窗口仍是
    // TOCTOU：另一个标签页的写可以**正好**落在这段间隙里，于是「检查通过但覆盖了
    // 别人的更新」，乐观锁形同虚设。现在把期望版本作为**行谓词**下发，判据的解释权
    // 归数据库（与 pause/resume/remove 同一姿态）。
    //
    // 为什么用区间而不是等值：PG 的 timestamptz 存**微秒**，而 hydration 到 JS Date
    // 会截到毫秒；直接等值（哪怕 date_trunc）在不同驱动/时区下都容易出现「差 1μs
    // 永不命中」。区间 [expectedMs, expectedMs + 1ms) 精确对应「同一个毫秒桶」，
    // 既覆盖微秒尾数，也不依赖任何 PG 函数。
    // 不可解析的时间串仍按「版本不符」处理（fail-closed，同旧语义）。
    let expectedVersionMs: number | null = null;
    if (dto.expectedUpdatedAt != null) {
      const ms = new Date(dto.expectedUpdatedAt).getTime();
      if (!Number.isFinite(ms)) throw new AppError("TASK_UPDATE_STALE");
      expectedVersionMs = ms;
      // 读时**预判**只用于「省掉一次注定失败的写」，**不是**判据的最终解释权：
      // 现在是快照与期望值不符就立刻 409（零写入）；而快照看起来一致的情况，
      // 真正的裁决发生在写谓词上（见 patchTaskColumns）——那一段才是关掉 TOCTOU
      // 的地方。两层是分工，不是重复。
      if (expectedVersionMs !== t.updatedAt.getTime()) {
        throw new AppError("TASK_UPDATE_STALE");
      }
    }
    const normalized = this.normalizeTaskDto(dto);
    // F-1（安全红线）：PATCH 请求体不允许重写主键 id。UpdateTaskDto 经
    // PartialType 继承了 CreateTaskDto 的可选 @IsUUID id——不剔除的话，
    // 下方 Object.assign 会把内存实体的主键改掉，taskPatchFromDto 还会把
    // id 写进列级 patch（UPDATE ... SET "id" = ...，改写主键）。
    // 刻意放在 update 路径而非 normalizeTaskDto：create 的 R6 契约（客户端
    // 自带 id + 查重/TASK_ID_EXISTS）合法消费 normalized.id（见 create 内
    // 预检），而 normalizeTaskDto 是 create/update 共享的。形态与同函数既有
    // `delete normalized.secrets` / expectedUpdatedAt 的消费即弃一致。
    delete normalized.id;
    // 同 create：PATCH 显式带 gitRepo 时即校验（缺省 = 保留旧值，不重复校验既有列）
    if (normalized.gitRepo) {
      await assertSafeGitRepoUrl(normalized.gitRepo);
    }
    // FIX-1.1: PATCH 的 dependencies 是整体替换语义（Object.assign 透传）——
    // 本次请求显式带**非空映射**时按 create 同一契约校验 value（必须为存在的
    // 任务 id）；显式 null / 缺省 = 清空/保留，无 value 可校验。
    if (
      normalized.dependencies &&
      typeof normalized.dependencies === "object" &&
      Object.keys(normalized.dependencies).length > 0
    ) {
      await this.assertDependencyValuesExist(normalized.dependencies);
      // F-2: update 路径此前缺环/自依赖检测（checkCircularDependency 只有
      // create 一个调用点）——PATCH 一个自依赖或 A↔B 双环映射会落库成
      // triggerDependentTasks 的永动死链。整体替换语义下显式提供即终态，
      // 按 create 同一契约检测；自身 id 传入使自环也被拒。缺省（不带
      // dependencies）= 保留旧值，存量映射不重复检测。
      await this.checkCircularDependency(id, normalized.dependencies);
    }
    // TASK-PROJ-01: 改变归属项目同样需要授权（缺省 = 保留旧归属，不重复校验）
    if (normalized.projectId !== undefined) {
      await this.assertCanAssignProject(normalized.projectId, user);
    }
    // SEC-02 续（生产故障）：PATCH 语义三态——
    //   · 缺省（undefined）  = 保留旧值（不触碰既有列；R-01: 保留 RAW 原值而非掩码副本）；
    //   · 显式 null          = 清空全部；
    //   · 对象               = **逐键合并**（不是整体替换）。
    // 逐键合并的理由：读路径对所有叶子回 `******`，控制台要显示既有键就必然持有
    // 掩码；整体替换会把掩码当作真实值落库（真实凭据被不可逆覆盖，而 UI 上键还
    // 在——正是本次生产故障的形状）。合并规则与掩码/删除语义见
    // secret-crypto.util.ts 的 mergeSecretsOnUpdate。
    /** R49-A1（S2）：本次请求是否**真的带了** secrets —— 带才写该列。 */
    let secretsPatch: Record<string, unknown> | null | undefined;
    if (normalized.secrets !== undefined) {
      t.secrets =
        normalized.secrets === null
          ? null
          : (this.secretsCrypto.applyPatch(
              t.secrets,
              normalized.secrets as Record<string, unknown>,
            ) as Record<string, unknown>);
      secretsPatch = t.secrets ?? null;
    }
    delete normalized.secrets;
    // A4: expectedUpdatedAt 只服务并发检查（消费即弃，同 timeoutSeconds 模式）
    // ——normalizeTaskDto 是 {...dto} 展开，不删会把检查字段一并 Object.assign
    // 到实体上（非列属性污染实体，R-01 同型问题）。cast：normalizeTaskDto 的
    // 泛型约束是 CreateTaskDto | UpdateTaskDto，仅后者声明了该字段。
    delete (normalized as { expectedUpdatedAt?: unknown }).expectedUpdatedAt;
    // NF-04: 亲和/反亲和为可空列，PATCH null 清除语义直接依赖 Object.assign
    // 的透传（显式 null 覆盖旧数组 → 列落 NULL = 无约束）——normalizeTaskDto
    // 不触碰这两个键；undefined（缺省）不会出现在合并结果上，旧值自然保留。
    // 改名（FEAT-RENAME）：捕获旧名，供 save 后刷新引用方的依赖显示名 key。
    // `Object.assign` 之后 t.name 已是新值，故必须在此**之前**读取。
    const previousName = t.name;
    const updated = Object.assign(t, normalized);
    // R7 (N17): PATCH 合并路径的互斥校验必须看合并后的实体态——请求体只带
    // executorId（已有任务 executeMode=broadcast）或只带 executeMode=broadcast
    // （已有任务已 pin）时，normalizeTaskDto 看不到另一半，会漏判产生
    // "broadcast+已 pin" 非法状态（dispatchBroadcast 不读 executorId，pinning
    // 被静默丢弃）。save 前兜底，消息与 create 路径一致。
    this.assertPinBroadcastExclusive(updated.executorId, updated.executeMode);
    // A-1: PATCH 合并路径的 broadcast × 互斥组互斥校验——看合并后实体态
    //（R7/N17 先例：增量 DTO 看不到另一半）。作用域门（NFR-05 先例）：只在
    // 本次请求确实编辑了 executeMode / applicationId 时判定，存量历史行
    //（写面门上线前创建）连改 timeout 都被拒会把合法 PATCH 一起挡死——
    // 存量行由 dispatchBroadcast 的运行时 warn 兜底可观测。
    if ("executeMode" in dto || "applicationId" in dto) {
      await this.assertBroadcastMutexCompatible(
        updated.executeMode,
        updated.applicationId,
        `task ${id}`,
      );
    }
    // FIX-1.3: PATCH 配对校验看合并后实体态（R7/N17 先例）——增量只带
    // triggerType 或只清 cronExpression 时，增量 DTO 看不到另一半。
    this.assertTriggerConfigConsistent(updated);
    // python_task_multiversion（FR-06/FR-18/FR-19 + CONTRACT §2.1「PATCH 必须按
    // 合并后终态校验」）：同 R7/N17 先例——增量 DTO 看不到旧行的 runtime /
    // applicationId / codeSource，必须看 `updated`（合并态）才能正确判定
    // "非 python runtime 不得声明版本"与三选一互斥。
    this.assertRuntimeVersionValid(updated.runtimeVersion, updated.runtime);
    // NFR-05 作用域门：只有本次请求**确实编辑**了代码来源/runtime 字段时才
    // 判定（CONTRACT §2.1"只约束新建/编辑"）——否则存量 gitRepo+glueSource
    // 并存的历史行连改 timeout 都会被拒。判定对象仍是合并后的终态。
    await this.assertCodeSourceConsistent(updated, {
      touchesCodeSource:
        "gitRepo" in dto ||
        "glueSource" in dto ||
        "applicationId" in dto ||
        "codeSource" in dto,
      touchesRuntime: "runtime" in dto,
      context: `task ${id}`,
    });
    // R49-A1（S2 · ADR-026 规则 4）：**列级条件写**取代整行 `save(updated)`。
    //
    // patch 的键 = normalizeTaskDto 之后 DTO 里真正出现的键（被 normalize 的
    // timeoutSeconds→timeout 映射算"出现的键"；显式 null 照写以保留清除语义）。
    // status **只有 DTO 显式带它时**才进 patch —— 这一点是本次修复的核心：
    // 旧实现把方法早期快照里的 status 一并写回，窗口内并发的 pause/remove 会被
    // 静默盖掉（暂停"自己恢复"、软删行"复活"）。secrets 同理：不带就不写。
    const writePatch = this.taskPatchFromDto(
      normalized as unknown as Record<string, unknown>,
    );
    if (secretsPatch !== undefined) writePatch.secrets = secretsPatch;

    let applied: boolean;
    try {
      applied = await this.patchTaskColumns(
        id,
        writePatch,
        expectedVersionMs,
        fencingToken,
      );
    } catch (err) {
      // 改名撞唯一索引：tasks.name 上有全局唯一索引 idx_tasks_name_unique
      // （迁移 1790000000050，**含软删除行**）。create 早就有这条分流
      // （见下方 23505 处理），update 此前没有——用户改名撞重名时拿到的是
      // 全局过滤器的笼统 "Resource already exists"，完全不知道撞的是什么，
      // 也不知道"重名可能来自回收站里的任务"。
      if (
        isUniqueViolation(err) &&
        uniqueConstraintName(err) === "idx_tasks_name_unique"
      ) {
        throw new AppError("TASK_NAME_TAKEN", { name: updated.name });
      }
      throw err;
    }
    // 返回体必须是**库里的当前行**，不是本次方法的早期快照：并发写赢家的列要
    // 如实回给调用方（pause/resume 已是同款做法）。
    const saved = await this.taskRepo.findOne({ where: { id } });
    if (!saved) {
      // 规则 3：行谓词不成立的唯一现实来源是窗口内并发 remove 把它软删了。
      // 对外与"先 remove 再 PATCH"的顺序执行同解（404），**绝不**把行写活。
      throw new AppError("TASK_NOT_FOUND", { taskId: id });
    }
    if (!applied) {
      // P2-B-2：持有租约的写面在列级条件里带了 resource_lease 谓词；0 行
      // 首先意味着 token 已过期/被接管（fencing 失效），必须 409，不能落到
      // 下面「值未变，按回读成功」的分支——那会把旧持有者的写伪装成成功。
      if (fencingToken) {
        throw new AppError("RESOURCE_LEASE_FENCED", {
          resourceKey: `task:${id}`,
        });
      }
      // 写未命中行谓词，但行仍在（否则上面已 404）。两种来源，**语义不同**：
      //   · 带了 expectedUpdatedAt ⇒ 版本已被别人推进 ⇒ 409（乐观锁成立的唯一含义）；
      //   · 没带（旧调用方）⇒ PG 仅在"值完全相同"时报 0，属无变化的成功，按回读返回。
      if (expectedVersionMs !== null) {
        throw new AppError("TASK_UPDATE_STALE");
      }
      this.logger.warn(
        `update ${id}: 列级写未命中行谓词（值未变），按回读结果返回`,
      );
    }
    // A6b：**编辑 cron 表达式/时区 ⇒ 旧的未消耗登记失效并清除**。
    //
    // 为什么必须清：登记的落点是用**旧**表达式算出来的。改了表达式后，那个
    // 时刻**本来就不该跑**（新表达式的落点表里没有它）——若不清，到点时调度器
    // 仍会跳过那一拍 ⇒ **白白吞掉一次执行**（且用户毫无感知）。
    //
    // 判定口径 = 「本次请求确实编辑了表达式或时区」⇒ 只在真编辑时清
    // （PATCH 其它字段不动登记）。
    if (
      ("cronExpression" in dto || "timezone" in dto) &&
      saved.consumedFirePointAt != null
    ) {
      await this.clearConsumedFirePoint(saved.id, "cron/timezone edited");
    }
    await this.saveVersion(saved.id, undefined, undefined, saved);
    // 改名后刷新所有引用方的依赖**显示名** key：dependencies 是
    // Record<显示名快照, 上游任务id>，key 仅作展示别名（语义位是 value=id，
    // 环检测/依赖满足/扇出全部读 value）。不刷新的话 DAG 与依赖页会一直显示
    // 旧名——功能正常但"图上有个不存在的任务"，排查时误导人。
    if (previousName !== saved.name) {
      await this.renameDependencyAlias(saved.id, previousName, saved.name);
    }
    // Stop old schedule, then re-register based on new status without waiting for reload
    this.schedulerService.stop(id);
    if (saved.status === TaskStatus.ACTIVE) {
      await this.schedulerService.scheduleOne(saved);
    }
    // R-01: 返回体统一脱敏（内部消费 RAW 行，响应面语义与既往一致）
    return this.maskSecretsForResponse(saved);
  }

  async updateGlue(
    id: string,
    source: string,
    language?: string,
    user?: { id: number; role: UserRole } | null,
  ) {
    // R-01: RAW 取数（findOne 的掩码副本 save 回库 = secrets 不可逆损毁）
    const t = await this.findByIdRaw(id);
    // R-03: 写面归属守卫（镜像 update/remove 口径）——updateGlue 等价于
    // 改写任务执行的代码，此前完全绕过归属守卫。
    await this.assertCanWriteProjectAware(t, user);
    // ---------------------------------------------------------------------
    // P0（UX-AUDIT-2026-09-21 §P0-1）：拒绝空脚本。
    //
    // 此前是 `t.glueSource = source` 直赋，空串照收。写成空串后任务进入一个
    // 自相矛盾的状态：本方法**总是**把 codeSource 声明为 glue、并清空 gitRepo，
    // 于是终态是"代码来源=glue，但没有任何代码"。而执行器侧 `if (glueSource)`
    // 对空串为假 → 整个 glue 分支被跳过 → 任务**静默改用 entrypoint**
    // （main.py / index.js）执行：用户的内联脚本既没跑、也无从找回。
    //
    // 触发路径不止前端一处：控制器端点（task.controller.ts:517）收的是裸内联
    // 类型、没有 class-validator DTO，CLI/MCP/curl 同样能清空。故防线设在
    // service 层（写面唯一入口），且必须在**任何赋值之前**——拒绝时脚本、
    // gitRepo、codeSource 全部保持原样。
    //
    // 纯空白同样拒绝：`"  \n "` 在 `if (glueSource)` 下是真值，会被写成脚本
    // 文件并当成 entrypoint，任务每次都以"空脚本"运行——比空串更隐蔽。
    // 注意：**不**影响"还没有 glue 脚本"的合法状态（那是 glueSource 为
    // null/undefined，从不经过本方法）。
    // ---------------------------------------------------------------------
    if (typeof source !== "string" || source.trim().length === 0) {
      throw new AppError("TASK_GLUE_SOURCE_EMPTY");
    }
    // python_task_multiversion（FR-18 / AC-17b）：glue 写入必须同时**声明**
    // codeSource 并**清空** gitRepo，否则终态变成"gitRepo + glueSource 并存"
    // ——正是三选一互斥要禁止的歧义态（读面按 codeSource 判定会与实际来源
    // 漂移；执行器侧 git clone 分支先跑，glue 代码根本不会生效）。
    // 这里就地收敛而非调用 assertCodeSourceConsistent：本方法的**语义**就是
    // "把代码来源切到 glue"，收敛是确定的，无需把合法请求判成 400。
    //
    // R49-A1（S2 · ADR-026 规则 4）：改成**列级条件写**——只写本方法真正改变的
    // 四列，绝不把方法早期快照里的 status / name / secrets 整行回写（并发 pause
    // 会在一次"只改脚本"的请求里被悄悄恢复）。
    const gluePatch: Record<string, unknown> = {
      glueSource: source,
      codeSource: TaskCodeSource.GLUE,
      gitRepo: null,
    };
    // 缺省 language = 保留旧值（不写该列，而不是写回快照里的旧值）
    if (language) gluePatch.glueLanguage = language;
    const applied = await this.patchTaskColumns(id, gluePatch);
    const saved = await this.taskRepo.findOne({ where: { id } });
    if (!saved) {
      // 同 update：窗口内并发 remove 已把行软删 —— 与顺序执行同解（404）
      throw new AppError("TASK_NOT_FOUND", { taskId: id });
    }
    if (!applied) {
      this.logger.warn(
        `updateGlue ${id}: 列级写未命中行谓词（行已被并发推进或值未变），按回读结果返回`,
      );
    }
    await this.saveVersion(saved.id, undefined, undefined, saved);
    return this.maskSecretsForResponse(saved);
  }

  /**
   * R49-A1（S1 · ADR-026 规则 1/2/3/4）+ SOFTDEL-TX-01：删除 =
   * **同一事务内的条件状态迁移 + 独立软删**。
   *
   * ## 判定一：哪些状态可删（按现有业务，不收严）
   *
   * `TaskStatus` 只有 active / paused / deleted 三态，**没有"运行中"的任务态**
   * ——执行态在 task_executions 上。故可删起点 = `{active, paused}`：
   *   · 此前 active/paused 都能删，删除也不 kill 在跑的执行（stop 只摘定时器），
   *     本轮维持该业务口径，不凭空收严；
   *   · deleted 不是可删起点：findByIdRaw 已把它当"不存在"（404），且行谓词里
   *     还有 `deletedAt IS NULL`，已软删的行永远不可能被"再删一次"写成别的值。
   *
   * ## 判定二：两步之间第二步失败，原子性怎么保证（SOFTDEL-TX-01）
   *
   * 旧实现「先 transitionTaskStatus(to DELETED) 再 taskRepo.softDelete(id)」
   * 没有事务包裹：第二步失败或进程崩溃 ⇒ 行停在 `status='deleted' 且
   * deletedAt IS NULL` 的中间态（TypeORM 读面看得见、status 却说已删除，最易
   * 被误当成"已由运维清理"）。本轮把两步放进**同一个 `dataSource.transaction`**
   * （`runTaskSoftDeleteWrite`）：status 写与 softDelete 都从同一 manager 取
   * 仓储，任一步抛错整事务回滚 ⇒ status 写自动撤销，**不留中间态**。
   *
   * 兼容回落（仅替身单测：`dataSource.transaction` 是不执行回调的空桩）里仍
   * 保留旧的条件回滚：`WHERE status='deleted' AND deletedAt IS NULL`，from=deleted
   * 保证不覆盖并发赢家；回滚失败只记 error（best-effort）。生产恒走真事务，
   * 不依赖补偿。
   *
   * 顺序为什么是"先状态、后软删"：第一步的谓词要求 `deletedAt IS NULL`，
   * 软删一旦先做，条件状态写就必然命中 0（永远写不进去）。
   */
  async remove(id: string, user?: { id: number; role: UserRole } | null) {
    // R-01: RAW 取数——软删落库同样不得把掩码副本写进 secrets 列
    const t = await this.findByIdRaw(id);
    // NF-03: 写面属主守卫（同 update）
    await this.assertCanWriteProjectAware(t, user);
    // Stop schedule immediately without waiting for reload
    this.schedulerService.stop(id);

    // SOFTDEL-TX-01：两步同事务。真 DataSource 从同一 manager 取仓储，任一步
    // 抛错整事务回滚（status 自动撤销）；替身单测回落到直调 this.taskRepo。
    await this.runTaskSoftDeleteWrite(async (taskRepo, inTransaction) => {
      // 第一步：只写 status 一列；判据（可删起点集合 + 软删过滤）在数据库行谓词上。
      const applied = await this.transitionTaskStatus(
        id,
        {
          from: [TaskStatus.ACTIVE, TaskStatus.PAUSED],
          to: TaskStatus.DELETED,
        },
        taskRepo,
      );
      if (!applied) {
        // 规则 3：命中 0 = 并发收敛（行已被别的 remove 软删，或状态已被移出可删
        // 集合）。与"顺序执行时第二次 remove"同解：404，绝不再按旧快照写回。
        this.logger.warn(
          `remove ${id}: status 已被并发迁移或行已软删，跳过写入以保留并发结果`,
        );
        throw new AppError("TASK_NOT_FOUND", { taskId: id });
      }
      // 第二步：DB-001 —— 独立写入 TypeORM 软删除列，此后 Repository
      // find/findOne 自动排除该行；status='deleted' 保留以兼容 raw query 消费方。
      try {
        await taskRepo.softDelete(id);
      } catch (err) {
        // 真事务：抛错即整事务回滚，status 写自动撤销⇒无需（也不应）再发补偿写。
        // 直调回落（无 DB 事务）：仍按旧口径条件回滚到进入时的起点，避免中间态。
        if (!inTransaction) {
          const rolledBack = await this.transitionTaskStatus(
            id,
            { from: TaskStatus.DELETED, to: t.status },
            taskRepo,
          );
          if (!rolledBack) {
            this.logger.error(
              `remove ${id}: softDelete 失败后 status 回滚未命中（行已被并发推进），该行可能停在 status=deleted 且 deletedAt 为空，需人工核对`,
            );
          } else {
            this.logger.warn(
              `remove ${id}: softDelete 失败，已把 status 条件回滚为 ${t.status} 以消除中间态`,
            );
          }
        }
        throw err;
      }
    });
    return { deleted: true };
  }

  /**
   * R46-A1（四轴审计 · ADR-026 规则 1/2/4）：`tasks` 行状态迁移的**唯一**写入口。
   *
   * 为什么不能「findByIdRaw 判一下 → 赋 status → save(t)」（本方法取代的旧实现）：
   *
   * 1. **read-then-write 不是条件写**（规则 2 点名的反例）：判与写之间是可乘之机，
   *    两个并发 pause、或 pause 与 remove 并发时，双方都能在"自己看来合法"的
   *    前提下走完，最后谁 save 谁赢；
   * 2. `save(entity)` 的语义是**整行回写**（规则 4）：实体是方法早期读到的快照，
   *    窗口内并发 PATCH 写下的 name / timeout / cronExpression / params / secrets
   *    会被静默盖回旧值；并发的 remove 写入的 status='deleted' 也会被盖回
   *    paused/active —— 即**软删行复活**（TypeORM 的 save 仍会写 status 列）；
   * 3. 条件不命中必须是"跳过写"而不是"照写"（规则 3）。
   *
   * 故这里的证据全部交给数据库行谓词：`WHERE id AND status = :from AND "deletedAt"
   * IS NULL`，且**只写 status 一列**（+ 库时钟 updatedAt）——本次动作真正改变的
   * 列只有它。返回 false = 状态已被别人推进（并发收敛），调用方按各自业务语义
   * 决定对外错误码，但**绝不能**再按旧快照回写。
   *
   * @returns true = 本次动作赢得迁移（affected > 0）
   */
  private async transitionTaskStatus(
    id: string,
    transition: {
      /**
       * 合法起始态。单一状态用等值谓词（最易读）；**集合**（例：remove 的可删
       * 起点 {active, paused}）用 IN —— 两者都把判据放在数据库行谓词上。
       */
      from: TaskStatus | readonly TaskStatus[];
      to: TaskStatus;
    },
    /**
     * 写入使用的仓储。默认 `this.taskRepo`（pause/resume 等既有调用方零改动）；
     * 软删路径显式传入事务 manager 的仓储，保证 status 写与 softDelete 同事务。
     */
    repo: Repository<Task> = this.taskRepo,
  ): Promise<boolean> {
    const rawFrom = transition.from;
    const fromStatuses: TaskStatus[] =
      typeof rawFrom === "string" ? [rawFrom] : [...rawFrom];
    const qb = repo
      .createQueryBuilder()
      .update(Task)
      .set({
        status: transition.to,
        // 规则 4：时间戳用**库时钟**。QueryBuilder 的 UPDATE 不像 save() 那样
        // 自动刷新 @UpdateDateColumn，漏了它会让 updatedAt 停在旧值——而
        // PATCH 的乐观锁（expectedUpdatedAt）正是拿它比对的。
        updatedAt: () => "CURRENT_TIMESTAMP",
      })
      .where('"id" = :id', { id });
    if (fromStatuses.length === 1) {
      qb.andWhere('"status" = :from', { from: fromStatuses[0] });
    } else {
      qb.andWhere('"status" IN (:...fromStatuses)', { fromStatuses });
    }
    const result = await qb.andWhere('"deletedAt" IS NULL').execute();
    return (result?.affected ?? 0) > 0;
  }

  /**
   * R49-A1（S2 · ADR-026 规则 1/2/4）：**列级条件写** —— 只写 patch 里给出的
   * 列，且行谓词恒带 `deletedAt IS NULL`。
   *
   * 为什么不是 `repo.save(entity)`：save 的语义是**整行回写**（规则 4），entity
   * 是方法早期读到的快照。窗口内并发 pause / remove / 另一个 PATCH 写下的
   * status / name / timeout 会被静默盖回旧值（含"已软删行复活"）——PATCH 与
   * updateGlue 真正改变的列只有有限几列，没有任何理由写全行。
   *
   * 为什么显式写 updatedAt：QueryBuilder 的 UPDATE **不会**像 save() 那样自动
   * 刷新 `@UpdateDateColumn`（R46-A1 已踩过）。漏了它，PATCH 的乐观锁
   * （expectedUpdatedAt）会读到恒定的 updatedAt，两个标签页可以无限互踩。
   *
   * @returns true = 行谓词成立且写落库（affected > 0）
   */
  private async patchTaskColumns(
    id: string,
    patch: Record<string, unknown>,
    expectedVersionMs: number | null = null,
    fencingToken?: string,
  ): Promise<boolean> {
    let qb = this.taskRepo
      .createQueryBuilder()
      .update(Task)
      .set({ ...patch, updatedAt: () => "CURRENT_TIMESTAMP" })
      .where('"id" = :id', { id })
      .andWhere('"deletedAt" IS NULL');
    if (expectedVersionMs !== null) {
      // 乐观锁的行谓词（R52）：锁在「同一个毫秒桶」——见 update() 头注里为什么是区间。
      qb = qb.andWhere('"updatedAt" >= :tsFrom AND "updatedAt" < :tsTo', {
        tsFrom: new Date(expectedVersionMs),
        tsTo: new Date(expectedVersionMs + 1),
      });
    }
    if (fencingToken) {
      // P2-B-2：写入侧 fencing。token 由租约协调器经 ctx 注入；谓词与
      // `EmployeeLeaseService.assertFencingToken` 同源——key 必须是本任务
      // 的 `task:<id>`，expires_at > now() 保证过期租约不能继续写。
      qb = qb.andWhere(
        `EXISTS (SELECT 1 FROM "resource_lease" lease
                  WHERE lease."resource_key" = :leaseResourceKey
                    AND lease."fencing_token" = CAST(:leaseFencingToken AS bigint)
                    AND lease."expires_at" > now())`,
        {
          leaseResourceKey: `task:${id}`,
          leaseFencingToken: fencingToken,
        },
      );
    }
    const result = await qb.execute();
    return (result?.affected ?? 0) > 0;
  }

  /**
   * R49-A1（S2）：把 normalizeTaskDto 的结果投影成**列级 patch**。
   *
   * 只取本次请求真的带来的键：`undefined` = 没带（保留旧值，不写，语义同
   * "NOT NULL 列不可置空"）；`null` = 显式清空，照写（可空列的 PATCH 清除
   * 语义）。这里不再"补全"任何键——补全就是把快照写回库。
   */
  private taskPatchFromDto(
    dto: Record<string, unknown>,
  ): Record<string, unknown> {
    const patch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(dto)) {
      if (value === undefined) continue;
      // F-1 防御性兜底：主键 id 永不进列级 patch——本方法的所有调用方里只有
      // update 携带 DTO 原键，上游漏删时这里拦下，避免 UPDATE 改写主键。
      // updateGlue 等手工 patch 不含该键，不受影响。
      if (key === "id") continue;
      patch[key] = value;
    }
    return patch;
  }

  async pause(id: string, user?: { id: number; role: UserRole } | null) {
    // R-01: RAW 取数——响应体要脱敏，而写面不得消费脱敏副本（"******" 落库）。
    const t = await this.findByIdRaw(id);
    // AUTH-02: 执行类写面归属（viewer 只读；其余维持既有行为）
    await this.assertCanOperate(t, user);
    // R46-A1: 这里的前置判定只为「顺序执行时给出稳定错误码」而保留；**判据的
    // 最终解释权在数据库**（transitionTaskStatus 的行谓词），不再靠它决定写。
    if (t.status === TaskStatus.PAUSED) {
      throw new AppError("TASK_ALREADY_PAUSED");
    }
    this.schedulerService.stop(id);
    const applied = await this.transitionTaskStatus(id, {
      from: TaskStatus.ACTIVE,
      to: TaskStatus.PAUSED,
    });
    if (!applied) {
      // 规则 3：命中 0 = 并发收敛（行已被别的动作推进/软删），不是 500，
      // 更不许按旧快照盖回去。对外与「顺序执行时第二次 pause」同解（同码同 400），
      // 使"输了竞态"和"来晚了"对调用方不可区分——这正是幂等该有的样子。
      this.logger.warn(
        `pause ${id}: status 已被并发迁移（不再是 active），跳过写入以保留并发结果`,
      );
      throw new AppError("TASK_ALREADY_PAUSED");
    }
    // 返回读侧视图：重新取数（而非返回方法早期快照），避免把窗口内已被别人
    // 改掉的列当成"本次写的结果"回给调用方。
    const saved = await this.taskRepo.findOne({ where: { id } });
    return this.maskSecretsForResponse(saved ?? t);
  }

  async resume(id: string, user?: { id: number; role: UserRole } | null) {
    // R-01: RAW 取数（同 pause）
    const t = await this.findByIdRaw(id);
    // AUTH-02: 执行类写面归属（viewer 只读；其余维持既有行为）
    await this.assertCanOperate(t, user);
    // R46-A1: 同 pause——前置判定只为稳定错误码，写面的判据是行谓词。
    if (t.status !== TaskStatus.PAUSED) {
      throw new AppError("TASK_NOT_PAUSED");
    }
    const applied = await this.transitionTaskStatus(id, {
      from: TaskStatus.PAUSED,
      to: TaskStatus.ACTIVE,
    });
    if (!applied) {
      this.logger.warn(
        `resume ${id}: status 已被并发迁移（不再是 paused），跳过写入以保留并发结果`,
      );
      throw new AppError("TASK_NOT_PAUSED");
    }
    const saved = await this.taskRepo.findOne({ where: { id } });
    const row = saved ?? t;
    await this.schedulerService.scheduleOne(row);
    return this.maskSecretsForResponse(row);
  }

  /**
   * A6b：清除该任务的「未消耗落点」登记。
   *
   * 唯一的调用场景 = **编辑了 cron 表达式/时区**（旧登记的落点已不成立 ⇒
   * 若不清会白白吞掉一次执行，见 update() 处的注释）。
   *
   * 写成条件 UPDATE（`WHERE "consumedFirePointAt" IS NOT NULL`）⇒ 幂等
   * （已清 ⇒ affected=0，无副作用），且与并发登记不互相覆盖。
   */
  private async clearConsumedFirePoint(
    taskId: string,
    reason: string,
  ): Promise<void> {
    const result = await this.taskRepo
      .createQueryBuilder()
      .update(Task)
      .set({ consumedFirePointAt: null })
      .where('"id" = :id AND "consumedFirePointAt" IS NOT NULL', { id: taskId })
      .execute();
    if ((result?.affected ?? 0) > 0) {
      this.logger.log(
        `A6b: cleared the pending fire-point consumption for task ${taskId} ` +
          `(${reason}) — the previously registered fire point no longer ` +
          `exists under the current cron/timezone configuration`,
      );
    }
  }

  /**
   * A6b：按**登记的落点值**撤销登记（CAS 清）。
   *
   * 与 `clearConsumedFirePoint`（cron 编辑时用 `IS NOT NULL` 清）的区别：
   * 这里只清「**我写的那一条**」（`WHERE "consumedFirePointAt" = :firePoint`）
   * ——入队失败发生在「登记已提交、执行行已标 FAILED」之后，此间完全可能有
   * 并发/重试把登记换成了另一个落点；无条件清会**误清别人的承诺**。
   *
   * @returns true = 确实清掉了一条（affected>0）
   */
  private async clearConsumedFirePointForValue(
    taskId: string,
    firePointAt: Date,
    reason: string,
  ): Promise<boolean> {
    const result = await this.taskRepo
      .createQueryBuilder()
      .update(Task)
      .set({ consumedFirePointAt: null })
      .where('"id" = :id AND "consumedFirePointAt" = :firePoint', {
        id: taskId,
        firePoint: firePointAt,
      })
      .execute();
    const affected = (result?.affected ?? 0) > 0;
    if (affected) {
      this.logger.warn(
        `A6b: cleared the pending fire-point consumption for task ${taskId} ` +
          `(${reason}) — this run did NOT go through, so the next scheduled ` +
          `fire point is NOT consumed and will run normally`,
      );
    }
    return affected;
  }

  /**
   * A6b：**解析并校验**「要消耗的下一个 cron 落点」——纯读，不落库。
   *
   * ## 为什么和「落库」拆开
   *
   * 校验（400）必须**早于** blockStrategy 闸门：闸门有**副作用**（cover_early
   * 会 kill 在跑的同参执行并冲销槽位），非 cron 的非法请求不该触发那些副作用。
   * 而落库（条件 UPDATE）必须**晚于**闸门、且与执行行落库**同一事务**
   * （否则闸门 reject 时登记已写入 ⇒ 静默副作用，见 `commitConsumedFirePoint`）。
   *
   * ## 校验链（顺序即语义）
   *
   * 1. **非 cron ⇒ 400**（fixed_rate / webhook / manual 没有「计划落点」可消耗
   *    ——明确报错，不静默忽略）。
   * 2. **算不出下一个落点 ⇒ 400**（cron 表达式非法/为空 ⇒ 无从消耗）。
   *
   * @param task 已过 `findOne` + `assertCanOperate` 的任务行
   * @returns 要登记的落点时刻
   * @throws AppError 400（非 cron / 算不出落点）
   */
  private resolveConsumedFirePoint(task: Task): Date {
    if (task.triggerType !== TaskTriggerType.CRON) {
      throw new AppError("TASK_FIRE_POINT_NOT_CRON", {
        triggerType: task.triggerType,
      });
    }
    const next = computeNextCronFirePoint(task.cronExpression, task.timezone);
    if (!next) {
      throw new AppError("TASK_FIRE_POINT_UNRESOLVABLE", {
        cronExpression: task.cronExpression ?? "",
      });
    }
    return next;
  }

  /**
   * A6b：**在事务内**登记「下一个 cron 落点被人工提前触发消耗掉」。
   *
   * ## 为什么必须在 trigger 的事务里（本轮修正）
   *
   * 上一版把登记放在 `applyBlockStrategyGate` **之前**、且**不在事务里**：
   * 闸门 reject（`TASK_BLOCK_STRATEGY_REJECTED` 409）时**登记已经写进库**了
   * ⇒ 运维看到 409 以为「什么都没发生」，实际却「下一拍会被跳过」——
   * **静默副作用**。方向虽然安全（宁可少跑一拍），但它会让运维对 409 的语义
   * 产生错误认知，必须修。
   *
   * 现在登记与「执行行落库」在**同一个 dataSource.transaction** 里：
   *   · 闸门 reject ⇒ 事务**根本没开始**（闸门在事务之前）⇒ 无登记；
   *   · 登记冲突（409）⇒ 事务回滚 ⇒ **执行行也不落** ⇒ 两边一致；
   *   · 登记成功 ⇒ 执行行一定也成功 ⇒ **原子性由 DB 给，不靠补偿**。
   *
   * ## 为什么不是「先触发成功再登记」
   *
   * 那会在「执行行已落、登记未写」之间留一个窗口：同一秒的 misfire 补偿扫描
   * 可能已经按「这个落点没跑」补派了一次 ⇒ 与本次手动执行**撞车**。
   *
   * ## 原子性（多实例 / 重复勾选）
   *
   * 条件 UPDATE（WHERE consumedFirePointAt IS NULL）⇒ affected=0 即
   * 「已有登记 / 并发赢家已登记」⇒ 409。**不用进程内状态** ⇒ 重启后登记仍
   * 有效，多实例下也只有一个能登记成功。
   *
   * @param manager trigger 事务的 EntityManager（**不是** this.taskRepo——
   *   后者不在事务里，回滚时不会撤销）
   * @param task 任务行
   * @param next 已解析的落点（resolveConsumedFirePoint 的返回值）
   * @throws AppError 409（已有未消耗登记 ⇒ 事务回滚）
   */
  private async commitConsumedFirePoint(
    manager: EntityManager,
    task: Task,
    next: Date,
  ): Promise<void> {
    const result = await manager
      .createQueryBuilder()
      .update(Task)
      .set({ consumedFirePointAt: next })
      .where('"id" = :id AND "consumedFirePointAt" IS NULL', { id: task.id })
      .execute();
    if ((result?.affected ?? 0) <= 0) {
      // 已有未消耗登记 ⇒ 409（不静默覆盖）。抛出 ⇒ 事务回滚 ⇒ 执行行不落。
      throw new AppError("TASK_FIRE_POINT_ALREADY_CONSUMED", {
        firePointAt: next.toISOString(),
      });
    }
    this.logger.log(
      `A6b: registered fire point ${next.toISOString()} as consumed for task ` +
        `"${task.name}" (${task.id}) — the scheduled run at that point will be ` +
        `skipped once`,
    );
  }

  /**
   * A6b：登记成功**之后**的留痕（审计）。**在事务外**调用。
   *
   * 为什么不在事务内：审计是**留痕**不是**闸门**——审计表写失败绝不该把
   * 「登记 + 执行行」一起回滚（那会让一次合法的手动触发因为审计表抖动而
   * 失败）。故 best-effort：失败只 warn。
   */
  private async auditConsumedFirePoint(
    task: Task,
    next: Date,
    user?: { id?: number; userId?: number; role?: UserRole } | null,
  ): Promise<void> {
    // ADR-048 起 user 形参也承载 API Key（只有 userId）——审计主体按
    // id ?? userId 归一，缺主体时如实写 system。
    const userId = user?.id ?? user?.userId;
    try {
      await this.audit?.log({
        userId,
        // trigger() 的 user 形参只有 id/userId/role（无 username）——不假装
        // 知道用户名，用主体 id 定位即可（审计行仍可读）。
        username: userId !== undefined ? `user:${userId}` : "system",
        action: "task.fire_point_consumed",
        resource: "task",
        resourceId: task.id,
        detail: {
          taskId: task.id,
          firePointAt: next.toISOString(),
          cronExpression: task.cronExpression ?? "",
          timezone: task.timezone ?? "",
        },
      });
    } catch (auditErr) {
      this.logger.warn(
        `A6b: fire-point-consumed audit write failed for task ${task.id} ` +
          `(best-effort, ignored): ${
            auditErr instanceof Error ? auditErr.message : String(auditErr)
          }`,
      );
    }
  }

  async trigger(
    id: string,
    dto: TriggerTaskDto,
    user?: { id?: number; userId?: number; role?: UserRole } | null,
    // R-28（DEEP_REVIEW 0ef3bbe）: triggerType 覆盖——依赖触发链路（
    // triggerDependentTasks）此前经 this.trigger(id, {}) 把 execution.triggerType
    // 错记为 "manual"。默认仍 "manual"（手动/控制器/API-Key 路径不变），
    // 依赖触发方传入 "dependency"。
    triggerTypeOverride?: string,
    // ADR-048（S0-a）：触发来源/谱系。缺省（旧调用点）四列保持 NULL 语义，
    // 由读面按 triggerType 回退；新入口一律显式传入。
    triggerContext?: ExecutionTriggerContext | null,
  ) {
    // F-10（语义钉死，2026-10-25 审计）：trigger 刻意**只排除 DELETED**——
    // findOne 的行谓词是 Not(DELETED)，PAUSED 任务手动/API/依赖触发照常
    // **成功**。这是与维护窗口同一款设计哲学（见 scheduler.enqueue 头注：
    // 「手动/API 触发不受窗口约束——发布窗口内人工补跑是预期操作」）：
    // 暂停只停**调度**（schedulerService.stop 移除定时器），不拦人工显式
    // 触发。若将来要改成「PAUSED 拒绝手动触发」，必须显式产品决策——
    // 回归 spec（task.service.spec「trigger PAUSED 任务手动触发成功」）
    // 会转红，防止无意识收紧。
    const task = await this.findOne(id);
    // AUTH-02: 执行类写面归属（viewer 只读；其余维持既有行为）
    await this.assertCanOperate(task, user);
    // C4-b（D-11）：pinned executor 若经 node.executor_id 关联到 personal 节点，
    // 只允许节点 owner 触发。放在所有副作用（fire-point / blockStrategy）之前。
    await assertPinnedNodeOwner(task, this.dataSource, this.audit, this.logger);
    // ADR-048：链深校验与四列构造在闸门副作用之前——超深链直接拒绝，不
    // 消耗 fire-point、不触发 blockStrategy 的 kill/覆盖动作。
    const triggerProvenance = await prepareExecutionTriggerProvenance(
      this.execRepo,
      triggerContext,
      (message) => this.logger.warn(message),
    );
    // A6b：**提前触发并消耗下一个计划落点**（产品 2026-11-03 拍板）。
    //
    // 口径：「手动执行不算覆盖计划落点；**除非**给一个入口**提前触发**，去
    // **消耗最近 1 次 cron**」⇒ 缺省（`consumeNextFirePoint` 未给 / false）
    // **完全走既有路径**（不查新列、不写新列、行为逐字节不变）。
    //
    // ## 为什么这里**只解析校验、不落库**
    //
    // ① 校验（400）要早于 blockStrategy 闸门——闸门有**副作用**（cover_early
    //    会 kill 在跑的同参执行并冲销槽位），非 cron 的非法请求不该触发它们；
    // ② 落库要**晚于**闸门、且与执行行**同一事务**——否则闸门 reject 时登记
    //    已写入 ⇒ 静默副作用（见 `commitConsumedFirePoint` 的头注）。
    let consumedFirePointAt: Date | null = null;
    if (dto?.consumeNextFirePoint === true) {
      consumedFirePointAt = this.resolveConsumedFirePoint(task);
    }
    // 技术债 A 组（2026-10-01）·按原版本重放：dto.version 指定以版本历史的
    // v<N> 快照派发本次执行（钉定）。校验（存在且属于该任务）在此完成，
    // 不存在 → 404；不传 version 时 pinnedVersion 为 null，后续路径零变化。
    const pinnedVersion =
      dto?.version != null
        ? await this.resolvePinnedVersionForTrigger(task, dto.version)
        : null;
    // N-14：blockStrategy 闸门（与调度路径同规则，task/block-strategy-gate.ts）。
    // 比较维度=「任务+参数」：仅同参在跑/排队才按策略生效，异参放行并发——
    // 参数化任务（如发货程序按订单传参）的合法并发不受影响。在创建执行行
    // 之前施加：discard 命中不落行（409）；cover_early 命中先取消同参执行
    // （含 RUNNING 的 kill 下发与槽位冲销）再落新行。互斥组正交不受影响。
    const effectiveParams = dto.params ?? task.params;
    // B-5（调度域审计）：闸门 TOCTOU 收口——检查+落行套 per-(任务+参数)
    // 短 Redis 锁（语义与取舍见 acquireTriggerGateLockOrThrow 注释）。
    const gateLock = await this.acquireTriggerGateLockOrThrow(
      task,
      effectiveParams,
    );
    let exec: TaskExecution;
    let endSpan: ((error?: string) => void) | undefined;
    try {
      const gateOutcome = await applyBlockStrategyGate(
        task,
        effectiveParams,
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
        },
      );
      if (gateOutcome === "skip") {
        throw new AppError("TASK_BLOCK_STRATEGY_REJECTED", {
          name: task.name,
        });
      }
      // OBS-01: 追踪开启时生成 trace 根，traceId 落库（null=追踪未开启）。
      const traceparent = this.tracing?.startTrace() ?? null;
      const traceId = this.tracing?.extractContext(traceparent) ?? null;
      endSpan = this.tracing?.startSpan(traceId, "task.trigger", {
        taskId: task.id,
        taskName: task.name,
      });
      exec = await this.dataSource.transaction(async (manager) => {
        // A6b：登记与执行行落库**同一事务**（原子性由 DB 给）。
        // 登记冲突（409）在这里抛出 ⇒ 事务回滚 ⇒ 执行行不落 ⇒ 两边一致。
        if (consumedFirePointAt) {
          await this.commitConsumedFirePoint(
            manager,
            task,
            consumedFirePointAt,
          );
        }
        return saveExecutionWithTriggerProvenance(
          manager,
          {
            taskId: task.id,
            taskName: task.name,
            status: ExecutionStatus.PENDING,
            // N-14：与闸门比较同源——行 params 即生效参数
            params: effectiveParams,
            // R-28: 默认 manual；依赖触发方传入 "dependency"。
            triggerType: triggerTypeOverride ?? "manual",
            // 技术债 A 组：钉定重放时执行记录记**钉定版本号**（如 "v3"），
            // 而非任务 currentVersion——详情页/版本对比据此可读出「这次跑的
            // 是哪个版本的快照」。不钉定时维持原值。
            taskVersion: pinnedVersion
              ? pinnedVersion.version
              : task.currentVersion,
            // MUTEX-01：互斥组快照（task→application；未挂组为 null）。
            mutexGroupId: await resolveTaskMutexGroupId(manager, task),
            traceId: this.tracing?.isValidTraceId(traceId) ? traceId : null,
          },
          triggerProvenance,
          (message) => this.logger.warn(message),
        );
      });
    } finally {
      // B-5: 持锁窗口覆盖「闸门检查 + 执行行落库」，落行完成即释放——后续
      // queue.add 是幂等性无关的旁路（行已存在，闸门对 PENDING 本就不计）。
      // 释放失败仅吞掉：锁有 TTL 兜底（秒级），不阻断触发主链。
      if (gateLock) {
        try {
          await gateLock.release();
        } catch {
          /* TTL 兜底，忽略 */
        }
      }
    }
    // A6b：登记已随事务提交 ⇒ 现在补留痕（**事务外**，best-effort）。
    // 审计写失败绝不回滚「登记 + 执行行」（见 auditConsumedFirePoint 头注）。
    if (consumedFirePointAt) {
      await this.auditConsumedFirePoint(task, consumedFirePointAt, user);
    }
    try {
      await this.taskQueue.add(
        "execute",
        // 技术债 A 组：钉定重放把版本行 id 随 job 数据透传 processor——
        // processor 据此取快照覆盖**派发载荷**（applyPinnedVersionSnapshot），
        // 任务当前配置零影响。只随 job 走、不落库；BullMQ 重试复用同一
        // job 数据故钉定不丢；互斥唤醒/stale 恢复的重新入队走既有「当前
        // 配置派发」语义（与所有执行行的恢复路径一致，见 processor 注释）。
        // 不钉定时与旧载荷逐字节一致（既有用例断言精确匹配）。
        pinnedVersion
          ? { executionId: exec.id, pinnedVersionId: pinnedVersion.id }
          : { executionId: exec.id },
        {
          // Bull requires attempts >= 1; guard against maxRetry=0
          attempts: Math.max(1, task.maxRetry ?? 1),
          // CORE-02: delay 预乘指数基座并加 ±20% 抖动（首次尝试 attempt=1）。
          // 返回 0（retryDelay<=0）保持既有 backoff: undefined 不延迟语义。
          backoff:
            task.retryDelay > 0
              ? {
                  type: "exponential",
                  delay: jitteredRetryDelayMs(task.retryDelay, 1),
                }
              : undefined,
          // N2: unify with scheduler.enqueue — always pass a normalized numeric
          // priority (DB stores the PG string enum; a raw label must never
          // reach BullMQ, which rejects non-integer priorities).
          // A4: 再经方向换算——BullMQ 数值越小越先出队，DB 4=紧急 → 1。
          priority: toBullPriority(normalizeTaskPriority(task.priority)),
        },
      );
      endSpan?.();
    } catch (err: unknown) {
      // P1: the PENDING row is already committed — without compensation it
      // would hang forever when Redis/the queue is down.
      const message = err instanceof Error ? err.message : String(err);
      endSpan?.(message);
      // A1: 入队失败补偿走统一终态门（W-7 窗口内无并发回调，但保持一致性）
      await transitionOneToTerminal(this.execRepo, {
        id: exec.id,
        patch: {
          status: ExecutionStatus.FAILED,
          endTime: new Date(),
          errorMessage: `任务入队失败：${message}`,
          failureReason: ExecutionFailureReason.UNKNOWN,
        },
        from: [ExecutionStatus.PENDING],
      });
      // A6b：**入队失败 ⇒ 撤销「消耗下一拍」的登记**。
      //
      // 为什么必须撤：登记已随事务提交，而这一跑**没能真正派发**（执行行已标
      // FAILED）⇒ 若不撤，运维会看到「这一跑失败了」**同时**看到「下一拍没跑」，
      // 而这两件事的因果在系统里**不存在**（用户从没答应用一个失败的跑顶掉下一拍）。
      // 这不是「安全方向」能解释的：它制造了一条**无法解释的状态**。
      //
      // 只清**自己写的那条**（WHERE "consumedFirePointAt" = :firePoint）——
      // 绝不用 IS NOT NULL 之类无条件清，否则会误清别人后来登记的（并发/重试）。
      if (consumedFirePointAt) {
        await this.clearConsumedFirePointForValue(
          task.id,
          consumedFirePointAt,
          "enqueue failed",
        );
      }

      // FIX-4.2: 补偿终态已落库，同样唤醒 webhook wait 等待方。
      this.publishExecutionWake(exec.id);
      this.logger.error(`Failed to enqueue execution ${exec.id}: ${message}`);
      throw new AppError("TASK_ENQUEUE_FAILED", { message });
    }
    endSpan?.();
    return exec;
  }

  /**
   * B-5（调度域审计）：blockStrategy 闸门的 TOCTOU 收口——触发路径套
   * per-(taskId + canonicalParams) 短 Redis 锁。
   *
   * 背景：闸门是 find（在跑/排队执行）→ 判定 → 落行的三步**非原子**操作。
   * 手动/API/webhook 并发同参触发时，双方都可能读到「无在跑」而双双放行：
   * discard 语义下落两行重复执行；cover_early 语义下两方各自「取消同参在跑」
   * ——先落终态者赢，后到者 cover 落空仍照样落新行 → 同参双重派发。调度
   * 路径无此洞：enqueue 的 task:trigger 去重锁（不释放、TTL=去重窗）天然
   * 把同任务触发串行化。
   *
   * 语义取舍：
   * - 持锁窗口覆盖「闸门检查 + 执行行落库」（trigger 主链内 try/finally），
   *   锁被占用 = 同参并发触发在途 → 与 discard 命中同语义拒绝（手动/API 面
   *   409；webhook / 依赖触发同走本方法受益）。已持锁方正常放行。
   * - Redis 故障 fail-open（与仓库既有纪律一致）：acquireLock 抛错仅 warn
   *   并退回既有非原子行为——绝不因 Redis 停摆阻断触发。
   * - SERIAL 不取锁：闸门对 SERIAL 本就直通（触发层不拦，串行由互斥组
   *   执行层承担），无需串行化检查窗口。
   * - redisLockService 为 null（@Optional 装配缺席的存量单测/降级装配）
   *   同样 fail-open。
   *
   * @returns 取到的锁（调用方负责在落行后 release）；null = 无需锁 / fail-open
   * @throws ConflictException 同参触发锁被占用（并发去重语义）
   */
  private async acquireTriggerGateLockOrThrow(
    task: Pick<Task, "id" | "name" | "blockStrategy">,
    effectiveParams: Record<string, unknown> | null | undefined,
  ): Promise<Lock | null> {
    if (task.blockStrategy === BlockStrategy.SERIAL || !this.redisLockService) {
      return null;
    }
    // 锁 key 含参数规范化摘要（与闸门同参判定同源），异参触发互不阻塞。
    const key = `task:trigger-gate:${task.id}:${createHash("sha256")
      .update(canonicalizeParams(effectiveParams))
      .digest("hex")
      .slice(0, 24)}`;
    let lock: Lock | null = null;
    try {
      lock = await this.redisLockService.acquireLock(
        key,
        TRIGGER_GATE_LOCK_TTL_MS,
      );
    } catch (err: unknown) {
      this.logger.warn(
        `Trigger gate lock unavailable for task "${task.name}" (${err instanceof Error ? err.message : String(err)}); proceeding without trigger serialization (fail-open)`,
      );
      return null;
    }
    if (!lock) {
      throw new AppError("TASK_TRIGGER_CONCURRENT", {
        name: task.name,
      });
    }
    return lock;
  }

  /**
   * 技术债 A 组（2026-10-01）·按原版本重放：定位 (taskId, v<N>) 的版本
   * 快照行。快照表按 taskId 过滤——「存在」与「属于该任务」一并校验，
   * 不满足即 404（含数字越界/版本从未生成两种情形，不区分报错避免泄露
   * 版本空间信息）。版本行不可删除（VER-DIFF-02 已移除删除面），job 数据
   * 里只带版本行 id 是稳定引用。
   */
  private async resolvePinnedVersionForTrigger(
    task: Task,
    versionNumber: number,
  ): Promise<TaskVersion> {
    const row = await this.versionRepo.findOne({
      where: { taskId: task.id, version: `v${versionNumber}` },
    });
    if (!row) {
      throw new AppError("TASK_VERSION_NOT_FOUND", {
        taskId: task.id,
        version: versionNumber,
      });
    }
    return row;
  }

  /**
   * T2-B4 第一刀：实现已迁至 `ExecutionRead` 协作者（**纯读**簇：无事务、无写）。
   *
   * 转发层**零预检**：`execRepo` 的调用次数与顺序由协作者原样保持 ⇒ 既有 spec
   * 里 `mock.results[0]` 型的索引断言仍然指向同一次调用（见协作者头注）。
   */
  async getExecutions(
    taskId: string,
    p: PaginationDto & { status?: string; cursor?: string },
    user?: TaskListReadFilterUser,
  ) {
    await this.assertTaskReadableById(taskId, user);
    return this.executionRead.getExecutions(taskId, p);
  }

  /**
   * T2-B4 第一刀：实现已迁至 `ExecutionRead` 协作者（转发层）。
   */
  async getAllExecutions(
    p: PaginationDto & {
      status?: string;
      taskId?: string;
      taskName?: string;
      executorAddress?: string;
      startTime?: string;
      endTime?: string;
      projectId?: string;
      runtime?: string;
      triggerType?: string;
      cursor?: string;
    },
    user?: TaskListReadFilterUser,
  ) {
    const readFilter = await this.readFilterForList(user);
    return this.executionRead.getAllExecutions(p, readFilter);
  }

  /**
   * T2-B4 第一刀：实现已迁至 `ExecutionRead` 协作者（转发层）。
   *
   * ⚠️ `execRepo` 的调用次数与顺序**原样保持**（协作者内直接用
   * `this.deps.execRepo`）——既有 spec 用 `mock.results[0]` 断言「绝不 OFFSET」，
   * 任何额外调用都会让该断言**假过**（不是变红）。
   */
  async streamExecutionsCsv(
    filters: {
      status?: string;
      taskId?: string;
      taskName?: string;
      executorAddress?: string;
      startTime?: string;
      endTime?: string;
      projectId?: string;
      runtime?: string;
      triggerType?: string;
    },
    write: (chunk: string) => Promise<void>,
    options: { limit?: number; signal?: AbortSignal } = {},
  ): Promise<{ rows: number; truncated: boolean }> {
    return this.executionRead.streamExecutionsCsv(filters, write, options);
  }

  /**
   * AI-powered schedule suggestion.
   * Reads the last 50 executions and asks the LLM to recommend an optimal cron expression.
   */
  async suggestSchedule(
    taskId: string,
    user?: { id: number; role: UserRole } | null,
  ): Promise<{
    taskId: string;
    currentCron: string | null;
    suggestedCron: string;
    reasoning: string;
    fallback?: boolean;
  }> {
    const task = await this.taskRepo.findOne({ where: { id: taskId } });
    if (!task) throw new AppError("TASK_NOT_FOUND", { taskId });
    // A2-B: 本端点声明 scope='ownership'，此前完全未校验（任意登录用户可拉取
    // 他人任务的执行历史交给 AI 分析）；补上与 update 同档的属主守卫。
    await this.assertCanWriteProjectAware(task, user);

    const executions = await this.execRepo.find({
      where: { taskId },
      order: { createdAt: "DESC" },
      take: 50,
    });

    const successCount = executions.filter(
      (e) => e.status === ExecutionStatus.SUCCESS,
    ).length;
    const failCount = executions.filter(
      (e) =>
        e.status === ExecutionStatus.FAILED ||
        e.status === ExecutionStatus.TIMEOUT,
    ).length;
    const durations = executions
      .filter((e) => e.duration != null)
      .map((e) => e.duration!);
    const avgDuration =
      durations.length > 0
        ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
        : 0;
    const p95Duration =
      durations.length > 0
        ? durations.sort((a, b) => a - b)[Math.floor(durations.length * 0.95)]
        : 0;

    // Build time-of-day distribution for successes
    const hourCounts: number[] = new Array(24).fill(0);
    executions
      .filter((e) => e.status === ExecutionStatus.SUCCESS)
      .forEach((e) => {
        const h = new Date(e.createdAt).getUTCHours();
        hourCounts[h]++;
      });
    const bestHours = hourCounts
      .map((c, h) => ({ h, c }))
      .sort((a, b) => b.c - a.c)
      .slice(0, 3)
      .map(({ h }) => h);

    const summaryLog = [
      `Task: ${task.name} (${task.id})`,
      `Current cron: ${task.cronExpression || "none"}`,
      `Total executions sampled: ${executions.length}`,
      `Successes: ${successCount}, Failures/Timeouts: ${failCount}`,
      `Avg duration: ${avgDuration}ms, P95 duration: ${p95Duration}ms`,
      `Timeout setting: ${task.timeout || "default"}ms`,
      `Hours with most successes (UTC): ${bestHours.join(", ")}`,
    ].join("\n");
    this.logger.debug(`Schedule optimization sample:\n${summaryLog}`);

    const { suggestedCron, reasoning, fallback } =
      await this.aiService.suggestSchedule(
        task.name,
        task.cronExpression || null,
        {
          total: executions.length,
          successes: successCount,
          failures: failCount,
          avgDurationMs: avgDuration,
          p95DurationMs: p95Duration,
          bestHoursUtc: bestHours,
        },
      );

    return {
      taskId: task.id,
      currentCron: task.cronExpression || null,
      suggestedCron,
      reasoning,
      // AI-002: 透传 fallback 标记，调用方可区分「AI 建议」与「回退到当前值」
      fallback,
    };
  }

  /**
   * T2-B4 第一刀：实现已迁至 `ExecutionRead` 协作者（转发层）。
   */
  async getExecutionStats(taskId: string, user?: TaskListReadFilterUser) {
    await this.assertTaskReadableById(taskId, user);
    return this.executionRead.getExecutionStats(taskId);
  }

  /** FIX-5.2: 统计卡读投影 = 列表投影 − result（大对象 jsonb 列）。 */

  /**
   * T2-B4 第一刀：实现已迁至 `ExecutionRead` 协作者（转发层）。
   */
  async getExecution(
    id: string,
    taskId?: string,
    user?: TaskListReadFilterUser,
  ) {
    const execution = await this.executionRead.getExecution(id, taskId);
    await this.assertTaskReadableById(execution.taskId, user);
    return execution;
  }

  /**
   * T2-B4 第一刀：实现已迁至 `ExecutionRead` 协作者（转发层）。
   *
   * ⚠️ 本方法是全仓**唯一被 spy 的**簇方法（`execution-report.spec.ts:265`
   * `jest.spyOn(service, "getExecutionReport")`）⇒ Facade 上必须**保留同名
   * public 方法**，且**不得**在转发前做任何预检（spy 的 `mockResolvedValue`
   * 必须在协作者实现被调用**之前**拦截）。
   */
  async getExecutionReport(
    id: string,
    taskId?: string,
    user?: TaskListReadFilterUser,
  ) {
    const result = await this.executionRead.getExecutionReport(id, taskId);
    await this.assertTaskReadableById(result.execution.taskId, user);
    return result;
  }

  /**
   * Paged execution log fetch.
   *
   * OBS-03: `level`（可选，ERROR/WARN/INFO/DEBUG）为等值过滤：
   * - DB 路径在 SQL 层下推（level = :level），与 fromLine/limit 同一语义；
   * - totalLines / hasMore 按"过滤后"的行集计算——分页元数据必须描述
   *   调用方实际能翻到的行，而不是全量行数（CODE-01 语义在过滤下的自然
   *   延伸）；
   * - level=null（未过滤）时行为与 OBS-03 之前完全一致；
   * - 过滤时 level IS NULL 的行（存量行/推断不到的行 = 未知级别）不返回。
   */

  /**
   * E-02（D-33）：执行日志读面的主体判定（**转发层**，实现在协作者）。
   *
   * 三条路径（REST / compat alias / SSE）在控制器里调用本方法，判定发生在
   * 读日志**之前**；SSE 因此在写出响应头之前就能以标准 JSON 403/503 拒绝。
   * 语义见 `ExecutionLogRead.assertCanReadExecutionLogs`。
   */
  async assertCanReadExecutionLogs(
    execution: { id: string; taskId?: string | null },
    user: RequestUser | null | undefined,
  ): Promise<void> {
    return this.executionLogRead.assertCanReadExecutionLogs(execution, user);
  }

  /** E-02：compat alias（只有 execId）的主体判定——由执行行反查 taskId。 */
  async assertCanReadExecutionLogsById(
    execId: string,
    user: RequestUser | null | undefined,
  ): Promise<void> {
    return this.executionLogRead.assertCanReadExecutionLogsById(execId, user);
  }

  /**
   * T2-B4 收尾刀：实现已迁至 `ExecutionLogRead` 协作者（**转发层**）。
   *
   * ⚠️ 本方法是 **public** 且被既有 spec **直接调用 14 处**（全 ① 直调）
   * ⇒ 转发即零影响，**零既有 spec 改动**。
   */
  async getExecutionLogs(
    execId: string,
    fromLine = 0,
    limit = 500,
    level?: string | null,
  ) {
    const page = await this.executionLogRead.getExecutionLogs(
      execId,
      fromLine,
      limit,
      level,
    );
    return attachMissingLogsRetentionHint(
      page,
      execId,
      fromLine,
      this.execRepo,
      this.executorService,
    );
  }

  /**
   * T2-B4 收尾刀：实现已迁至 `ExecutionLogRead` 协作者（**转发层**）。
   *
   * ⚠️ 本方法是 **public** 且被既有 spec **直接调用 8 处**（全 ① 直调）
   * ⇒ 转发即零影响。
   */
  async streamExecutionLogs(
    execId: string,
    send: (line: string) => void,
    done: () => void,
    signal: AbortSignal,
    preAcquiredSlot?: () => void,
    // QA3: raw-socket sink for SSE comment frames. The controller's `send`
    // wraps content in `data:` frames; the idle heartbeat must bypass that
    // wrapper so EventSource clients ignore the frame per the SSE spec.
    ping?: () => void,
    // LOG-HARDEN: 断线重连起点 + 带行号帧出口（纯接线，实现在协作者）。
    fromLine = 0,
    emitFrame?: (frame: { lineNumber: number; content: string }) => void,
  ): Promise<void> {
    return this.executionLogRead.streamExecutionLogs(
      execId,
      send,
      done,
      signal,
      preAcquiredSlot,
      ping,
      fromLine,
      emitFrame ? (frame) => emitFrame(frame) : undefined,
    );
  }

  /**
   * T2-B4 收尾刀：实现已迁至 `ExecutionLogRead` 协作者（**转发层**）。
   *
   * ⚠️ 本方法是 **public** 且被既有 spec **直接调用 5 处**（全 ① 直调）
   * ⇒ 转发即零影响。
   */
  async analyzeExecution(
    execId: string,
    user?: { id: number; role: UserRole } | null,
  ): Promise<TaskExecution> {
    return this.executionLogRead.analyzeExecution(execId, user);
  }

  /**
   * TASK-008: SSE 日志流并发上限注册表。
   * 每个连接在开始轮询前必须持有槽位；连接结束（正常完成 / abort / 异常）
   * 时释放。两级限制防止大量客户端同时轮询把数据库打垮：
   * - 单 execution 最多 SSE_MAX_STREAMS_PER_EXECUTION 个连接；
   * - 全局最多 SSE_MAX_STREAMS_GLOBAL 个连接。
   */
  private sseStreamsPerExecution = new Map<string, number>();
  private sseStreamsGlobal = 0;

  private static readonly SSE_MAX_PER_EXECUTION_DEFAULT = 4;
  private static readonly SSE_MAX_GLOBAL_DEFAULT = 64;
  // FIX-3.1: 超时预警 SETNX 闸的 TTL——远大于任何执行生命周期，锁不释放
  // 即「每执行至多一次」的去重窗口（acf:timeout-warn:{executionId}）。
  private static readonly TIMEOUT_WARN_LOCK_TTL_MS = 24 * 60 * 60 * 1000;

  /**
   * OBS3-03（第 3 轮观测审计）：SSE 容量 gauges 在**启动时**发布一次。
   *
   * 原实现只在 acquireSseSlot 成功时写 `autoflow_sse_streams_limit`——从未
   * 开过日志流的副本完全没有 limit series，容量告警的 `Σ(active)/Σ(limit)`
   * 分母缺项，占用率被放大最多「副本数」倍（与 README「per-instance 线性
   * 叠加」的承诺相反）。启动即发 active=0 + limit（配置值），每个副本都参与
   * 分母；活跃值仍由占用/释放两点更新。
   */
  onModuleInit(): void {
    setRuntimeGauge("autoflow_sse_streams_active", this.sseStreamsGlobal);
    setRuntimeGauge("autoflow_sse_streams_limit", this.sseMaxGlobal);
  }

  private get sseMaxPerExecution(): number {
    const raw = this.configService.get<number | string>(
      "sse.maxStreamsPerExecution",
    );
    const n = typeof raw === "string" ? parseInt(raw, 10) : raw;
    return Number.isFinite(n) && n > 0
      ? n
      : TaskService.SSE_MAX_PER_EXECUTION_DEFAULT;
  }

  private get sseMaxGlobal(): number {
    const raw = this.configService.get<number | string>("sse.maxStreamsGlobal");
    const n = typeof raw === "string" ? parseInt(raw, 10) : raw;
    return Number.isFinite(n) && n > 0 ? n : TaskService.SSE_MAX_GLOBAL_DEFAULT;
  }

  /** 尝试为 execId 占用一个 SSE 流槽位；超限抛 ServiceUnavailableException。 */
  acquireSseSlot(execId: string): () => void {
    const perExec = this.sseMaxPerExecution;
    const global = this.sseMaxGlobal;
    const currentForExec = this.sseStreamsPerExecution.get(execId) ?? 0;

    if (currentForExec >= perExec) {
      // 可观测性补齐：并发拒绝计数（autoflow_sse_streams_rejected_total）——
      // 只在超限抛错路径记录，成功占用不计数。
      recordRuntime("autoflow_sse_streams_rejected_total");
      throw new AppError("TASK_LOG_STREAM_LIMIT_PER_EXECUTION", {
        executionId: execId,
        max: perExec,
      });
    }
    if (this.sseStreamsGlobal >= global) {
      recordRuntime("autoflow_sse_streams_rejected_total");
      throw new AppError("TASK_LOG_STREAM_LIMIT_GLOBAL", {
        max: global,
      });
    }

    this.sseStreamsPerExecution.set(execId, currentForExec + 1);
    this.sseStreamsGlobal++;
    // BUG-05：活跃流 gauge（瞬时值）——占用/释放两点同步写，渲染侧
    // PrometheusMetricsService 读快照 set() 绝对值。limit 一并透出，
    // 抓取方可直接算占用率 active/limit。
    setRuntimeGauge("autoflow_sse_streams_active", this.sseStreamsGlobal);
    setRuntimeGauge("autoflow_sse_streams_limit", global);

    let released = false;
    return () => {
      if (released) return;
      released = true;
      const n = (this.sseStreamsPerExecution.get(execId) ?? 1) - 1;
      if (n <= 0) this.sseStreamsPerExecution.delete(execId);
      else this.sseStreamsPerExecution.set(execId, n);
      this.sseStreamsGlobal = Math.max(0, this.sseStreamsGlobal - 1);
      setRuntimeGauge("autoflow_sse_streams_active", this.sseStreamsGlobal);
    };
  }

  async rollback(
    id: string,
    dto: { gitCommit: string; params?: Record<string, any> },
    user?: { id: number; role: UserRole } | null,
  ) {
    // R-01: RAW 取数——事务内 manager.save(Task, task) 消费该实体，
    // findOne 的掩码副本会把 "******" 整体落库。
    const task = await this.findByIdRaw(id);
    // R-03: 写面归属守卫（镜像 update 口径——rollback 改写 gitCommit）。
    // rollback 同时触发执行，叠加执行类写面同一口径的 assertCanOperate
    // （仅拒绝项目 viewer，不为执行面新增更严语义）。
    await this.assertCanWriteProjectAware(task, user);
    await this.assertCanOperate(task, user);
    // C4-d：rollback 直接建执行行/入队，是独立于 trigger 的派发入口；
    // 复用同一 D-11 闸，403 + 审计后再进入事务。
    await assertPinnedNodeOwner(task, this.dataSource, this.audit, this.logger);
    const prevCommit = task.gitCommit;

    const exec = await this.dataSource.transaction(async (manager) => {
      // R63-A1（ADR-026 规则 4）：这里此前是
      //   `task.gitCommit = dto.gitCommit; await manager.save(Task, task);`
      // ——把**方法早期读到的快照**整行写回：窗口内并发 PATCH 写的 name /
      // cronExpression / params、并发 pause 写的 status、并发 remove 写的
      // status='deleted' 与 deletedAt 都会被盖回旧值（save 连 deletedAt 一起写
      // NULL ⇒ 软删行复活）。本动作真正改变的列只有 gitCommit 一列。
      //
      // 行谓词带 deletedAt IS NULL（规则 1/2）：命中 0 = 行已被并发软删 ——
      // 按规则 3 让位（与"顺序执行时任务已不存在"同解：404），事务整体回滚，
      // 执行行也不会落库——不给已删除的任务再派一次执行。
      const applied = await manager.update(
        Task,
        { id: task.id, deletedAt: IsNull() },
        { gitCommit: dto.gitCommit },
      );
      if ((applied?.affected ?? 0) === 0) {
        throw new AppError("TASK_NOT_FOUND", { taskId: id });
      }
      // 内存视图同步（响应与版本快照取自该对象；写面已不再消费它）
      task.gitCommit = dto.gitCommit;

      // Create execution record
      return manager.save(
        manager.create(TaskExecution, {
          taskId: task.id,
          taskName: task.name,
          status: ExecutionStatus.PENDING,
          params: dto.params ?? task.params,
          triggerType: "rollback",
          taskVersion: dto.gitCommit,
          // MUTEX-01：互斥组快照（task→application；未挂组为 null）。
          mutexGroupId: await resolveTaskMutexGroupId(manager, task),
        }),
      );
    });

    try {
      await this.taskQueue.add(
        "execute",
        { executionId: exec.id },
        {
          // Bull requires attempts >= 1; guard against maxRetry=0
          attempts: Math.max(1, task.maxRetry ?? 1),
          // CORE-02: delay 预乘指数基座并加 ±20% 抖动（首次尝试 attempt=1）。
          backoff:
            task.retryDelay > 0
              ? {
                  type: "exponential",
                  delay: jitteredRetryDelayMs(task.retryDelay, 1),
                }
              : undefined,
          // N2: normalized numeric priority (see trigger()).
          // A4: 再经方向换算——BullMQ 数值越小越先出队，DB 4=紧急 → 1。
          priority: toBullPriority(normalizeTaskPriority(task.priority)),
        },
      );
    } catch (err: unknown) {
      // P1: compensate the committed PENDING row so it cannot hang forever
      const message = err instanceof Error ? err.message : String(err);
      // A1: 入队失败补偿走统一终态门（W-7 窗口内无并发回调，但保持一致性）
      await transitionOneToTerminal(this.execRepo, {
        id: exec.id,
        patch: {
          status: ExecutionStatus.FAILED,
          endTime: new Date(),
          errorMessage: `任务入队失败：${message}`,
          failureReason: ExecutionFailureReason.UNKNOWN,
        },
        from: [ExecutionStatus.PENDING],
      });
      // FIX-4.2: 补偿终态已落库，同样唤醒 webhook wait 等待方。
      this.publishExecutionWake(exec.id);
      this.logger.error(`Failed to enqueue execution ${exec.id}: ${message}`);
      throw new AppError("TASK_ENQUEUE_FAILED", { message });
    }
    await this.saveVersion(task.id, undefined, undefined, task);
    // N11: re-schedule so active cron/fixed-rate tasks pick up the new commit immediately
    if (task.status === TaskStatus.ACTIVE) {
      await this.schedulerService.scheduleOne(task);
    }
    return {
      execution: exec,
      rolledBackFrom: prevCommit,
      rolledBackTo: dto.gitCommit,
    };
  }

  /**
   * ADR-017 阶段 3：同地址多行并存（pull 模式，ADR-017 §5）时按地址无界冲销会
   * 把**别人的** `runningTaskCount` 也减 1。委托共享 util（单一事实源）：地址
   * 命中多行时保守跳过。单行命中时行为与引入前逐字节一致。
   *
   * ## T2-B4 第二刀：**实现留在本类（Facade），不搬进协作者**
   *
   * 两个硬理由：
   * 1. **多调用者**：`handleCallback`（本簇 3 处）+ `killExecution`（本文件）
   *    ⇒ 必须有一个共同入口；
   * 2. **既有 spec 直接断言它**：`execution-attempt-seq.spec.ts:623`
   *    `expect(service["releaseExecutorSlot"]).toHaveBeenCalledWith(...)`
   *    ⇒ 若实现搬进协作者、而 `handleCallback` 调协作者自己的同名 private，
   *    这条断言会**变红**（实测）；若改成 Facade 转发而协作者仍自调自己的，
   *    则是**假过**（更危险）。
   *
   * ⇒ 协作者经 **`deps.releaseSlot` 回调**调本方法；四步链的**调用点**仍全部
   *   在协作者内（`handleCallback`），顺序不变量（终态落库 → 释放槽位）
   *   因而不受影响。
   *
   * R255-P2/D1：新增可选 `executorId`——持有行身份时走按 id 的无歧义冲销
   * （不经地址标量子查询，同址多 pull executor 不会 PG 21000）；只有没有
   * executorId（存量行）才回退按地址。既有两个调用点都只传 address ⇒ 语义不变，
   * 「地址多行时按地址冲销保守失败」的语义保留在 block-strategy-gate。
   *
   * R261（第 261 轮）：**按地址**冲销降级为 best-effort。同址多 pull executor
   * 时 util 的标量子查询抛 PG 21000（cardinality_violation）；util 刻意保持
   * 保守失败语义不动（其它调用点照旧抛错），但本 wrapper 的调用方
   * （`ExecutionCallback` 的 release→emitTerminalEvent/notify、kill 主链）绝不能
   * 被收尾冲销阻断——只 warn 留证。有 executorId 时仍走按 id 无歧义冲销
   * （既有分支，不吞错）；零地址早退（无槽位可冲销，不查询也不 warn）。
   */
  private async releaseExecutorSlot(
    address?: string | null,
    executorId?: string | null,
  ): Promise<void> {
    if (executorId) {
      await releaseExecutorSlotById(this.dataSource, executorId);
      return;
    }
    if (!address) return;
    try {
      await releaseExecutorSlotByAddress(this.dataSource, address);
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to release executor slot for ${address} (task callback path): ${
          err instanceof Error ? err.message : String(err)
        } — terminal event / notify proceeds (best-effort slot release)`,
      );
    }
  }

  /**
   * DAG 批次接线：读取已完成执行的 `params._dagRunId`。
   * 非字符串 / 查询失败一律返回 null——批次标记是增强而非依赖，
   * 旧执行与历史链路照常走「全量最新执行」判定。
   */
  private async loadDagRunId(executionId: string): Promise<string | null> {
    try {
      const row = await this.execRepo.findOne({
        where: { id: executionId },
        select: { params: true },
      });
      const value = row?.params?._dagRunId;
      return typeof value === "string" && value.length > 0 ? value : null;
    } catch {
      return null;
    }
  }

  /**
   * FEAT-21: 读上游执行行的透传上下文（结构化子集）。行不存在/查询失败一律
   * 返回 null——透传是增强而非依赖，绝不阻断扇出主链。
   */
  private async loadUpstreamContext(
    executionId: string,
  ): Promise<UpstreamExecutionContext | null> {
    try {
      const row = await this.execRepo.findOne({
        where: { id: executionId },
        select: {
          id: true,
          status: true,
          result: true,
          errorMessage: true,
          failureReason: true,
          startTime: true,
          endTime: true,
          duration: true,
          executorAddress: true,
          exitCode: true,
        },
      });
      return row ? buildUpstreamContext(row) : null;
    } catch (err: unknown) {
      this.logger.warn(
        `FEAT-21: failed to load upstream execution ${executionId} for context injection: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  /**
   * R4-P0: check and trigger tasks that depend on the completed task.
   * Invoked from handleCallback on the unique SUCCESS-transition winner path
   * (moved from TaskProcessor, where the exec.status === SUCCESS condition
   * could never be true). Best-effort: failures are logged, never propagated
   * to the callback result — the execution itself is already terminal.
   *
   * R4-P3: 下游触发前先做短窗 DB claim——两个上游依赖几乎同时成功时，
   * 两个回调的 checkDependencies 都可能读到"全部依赖已满足"的快照并各自
   * 触发下游；条件 UPDATE 的行级锁串行化保证只有一个赢家真正 trigger。
   *
   * NETOPT-3②（扇出静默丢失治理，迁移 1790000000030 depsFiredAt）：
   * - 单个下游 trigger() 失败不再中断其余扇出（此前外层 catch 一断全断），
   *   记为部分失败并**回滚该下游的 claim**（见 rollbackDependencyClaim）；
   * - 扇出全部成功（含"无可触发的下游"的空成功）后，条件 UPDATE 落
   *   depsFiredAt = now 标记；失败/部分失败刻意不落，留 NULL：
   *   handleCallback 的重复回调分支（affected=0）读到 SUCCESS + NULL 标记
   *   时重放本方法——覆盖「trigger 失败」「终态提交后扇出前崩溃」两类
   *   此前永久静默丢失的窗口。
   * - residual（如实记录）：不建周期对账 sweeper。执行器整批重试覆盖崩溃
   *   窗口；静默失败窗现可由 `depsFiredAt IS NULL 的 SUCCESS 行` + error
   *   日志观测。并发双重复回调下"败者先落标记、胜者 trigger 失败"的窄
   *   竞态仍可丢一次扇出（标记语义是"扇出尝试已收敛"），不做跨行协议。
   *
   * @param completedTaskId   完成（SUCCESS）的上游任务 id
   * @param completedExecutionId 上游执行行 id——用于落 depsFiredAt 标记
   */
  private async triggerDependentTasks(
    completedTaskId: string,
    completedExecutionId?: string,
    // G6：上游终态。非 SUCCESS 时只扇出声明了 `runOnUpstreamFailure` 的下游
    //（失败补偿/清理链）；未声明的下游保持既有语义（失败不触发）。
    completedStatus: ExecutionStatus = ExecutionStatus.SUCCESS,
  ) {
    let fanoutFailed = false;
    try {
      // Find tasks that list completedTaskId as one of their dependency values.
      //
      // B-3（调度域审计）：旧实现对 `dependencies IS NOT NULL` 的全部任务做
      // 无 take 全表拉取后内存过滤——每次 SUCCESS 回调唯一赢家分支都要把
      // 全量有依赖的任务行物化进内存，行数随业务线性增长。现改为 JSONB
      // containment 谓词把过滤下推到 SQL，吃迁移
      // 1790000000053（idx_tasks_dependencies_values_gin，表达式
      // jsonb_path_query_array(dependencies,'$.keyvalue().value') 上的 GIN
      // jsonb_path_ops 索引）：
      // - dependencies 契约 = {显示名: 上游任务id}（FIX-1.1 / 迁移 0048），
      //   **value 才是依赖任务 id**；「任一 value == completedTaskId」对
      //   object 形态没有直接的列级 @> 形态（键未知），故用 IMMUTABLE 表达式
      //   （PG13+ 起 jsonb_path_query_array 非 _tz 变体为 IMMUTABLE）把 values
      //   投影成数组后做数组包含 `@> '["<id>"]'`——索引表达式与谓词左操作数
      //   逐字对齐（对齐关系由迁移 spec 断言，漂移即红）。
      // - 内存过滤保留为兜底（下方 filter）：谓词与索引漂移 / 脏形态行时
      //   行为与旧实现一致，不因优化引入漏扇出。
      // - jsonb_typeof 守卫把数组/标量等脏形态挡在 jsonpath 之外。
      const depProbe = JSON.stringify([completedTaskId]);
      const candidateTasks = await this.taskRepo
        .createQueryBuilder("t")
        .select([
          "t.id",
          // G2：CANCELLED 行要带 taskName（`task_executions.taskName` NOT NULL，
          // 且执行列表就按它显示「哪个任务没跑」）——同一次扫描里多取一列，
          // 比落行时再按 id 反查一次节省一次往返。
          "t.name",
          "t.dependencies",
          "t.params",
          // G6：失败边筛选需要该列（未声明 = 失败不扇出）
          "t.runOnUpstreamFailure",
        ])
        .where("t.dependencies IS NOT NULL")
        .andWhere("jsonb_typeof(t.dependencies) = 'object'")
        .andWhere(
          "jsonb_path_query_array(t.dependencies, '$.keyvalue().value') @> CAST(:depProbe AS jsonb)",
          { depProbe },
        )
        .getMany();

      // Keep only tasks that list completedTaskId as one of their dependency values
      // （B-3: 内存兜底过滤，语义与旧实现逐字节一致）
      const dependentTasks = candidateTasks.filter(
        (t) =>
          t.dependencies &&
          Object.values(t.dependencies).includes(completedTaskId) &&
          (completedStatus === ExecutionStatus.SUCCESS ||
            t.runOnUpstreamFailure === true),
      );
      // ADR-048：依赖扇出的来源上下文一次构造、本批复用——父执行存在时
      // 继承其 correlationId，无父（历史/防御分支）则生成新链。
      const dependencyTriggerContext = await buildDependencyTriggerContext(
        this.execRepo,
        completedExecutionId,
        (message) => this.logger.warn(message),
      );
      const dependencyTriggerColumns = toExecutionTriggerColumns(
        dependencyTriggerContext,
        (message) => this.logger.warn(message),
      );

      // FEAT-21: 上游执行上下文（opt-in 哨兵注入用）。**查询门**：仅当本批
      // 下游有任务声明哨兵时才读上游执行行——无人 opt-in 的存量扇出零新增
      // 查询；行缺席（历史防御分支）时 ctx=null，哨兵按"未声明"处理。
      const upstreamCtx =
        completedExecutionId &&
        dependentTasks.some((t) => paramsDeclareUpstreamSentinel(t.params))
          ? await this.loadUpstreamContext(completedExecutionId)
          : null;

      // ── G2（S7 §2 G2 · 对照 Hatchet `pkg/operator/dagoperator/dag.go:445-451`
      // → `pkg/repository/trigger.go:1450-1455` 的 `initial_state='CANCELLED'`）──
      //
      // 上游进入**失败终态**时，本函数上面那道 `dependentTasks` 过滤会把「未声明
      // `runOnUpstreamFailure`」的下游**整批丢掉**——不留任何执行行，于是
      // `list_executions` 里连「它因为这个原因没跑」都查不到，运维只能靠推断。
      // Hatchet 的做法是**行照建**、初始态即 `CANCELLED`（行可见、可追、可统计），
      // 本块照此补齐。
      //
      // 为什么必须是「建行」而不是继续「不建行」：
      //   ① `cancelled` 本身就是结论——「因上游坏而没跑」是一个**终态事实**，不是
      //      「什么都没发生」；只有落一行，它才进得了执行历史、失败统计与审计面。
      //      （对照语义：`cancelled`（因上游坏）与 `skipped`（有意不跑）必须是两个
      //      不同的终态，不能都退化成「查无此行」。）
      //   ② 只有存在这一行，「因为**哪个上游的什么**失败而取消」才有地方写。
      //      `buildUpstreamCancellationMessage` 把上游任务 id / 执行 id / 终态 /
      //      errorMessage / failureReason / exitCode 一并写进 `errorMessage`。
      //
      //      ⚠ 措辞校正（2026-11-01，对抗式复核）：此处曾写「这是我们比 Hatchet 强
      //      的一维（它只传 finishedTaskRunIds()）」——**那句是错的**。Hatchet 另有
      //      专用通道 `step_run_errors`：`pkg/repository/input.go:135-176` 把失败父的
      //      `ErrorMessage` 逐个填进 `stepRunErrors[stepReadableId]`，由
      //      `pkg/worker/context.go:258` 暴露给 Go/Python SDK。`dag.go:886` 的
      //      `finishedTaskRunIds()` 只是**其中一半**——上个调研只读了那一半就下了
      //      「我们领先」的结论。**真实差距是「同级」，不是领先。**
      //      教训：跨项目比较里「它只有 X」这种全称断言，必须先枚举它**全部**通道。
      //      （与 `open_sourse/agent_talk/00_charter.md` 的 R2c 同源。）
      //
      // 为什么不放宽触发语义（这是既有的、已论证的边界）：本块**只建行、绝不调用
      // `trigger()`**。声明了失败边的下游照旧被触发（补偿/清理链，迁移 0079 的
      // 全部价值），未声明的下游照旧**不执行**——差别只在于「不执行」这件事现在
      // 在库里有据可查。若给「没跑的下游」也扇出，一次失败会把整张图逐层引爆成
      // 待跑队列（Hatchet 同样只把 cancelled 记成终态并向下传播「已终态」，不派发）。
      const cancelledDependents =
        completedStatus === ExecutionStatus.SUCCESS
          ? []
          : candidateTasks.filter(
              (t) =>
                t.dependencies &&
                Object.values(t.dependencies).includes(completedTaskId) &&
                // 与 `dependentTasks` 严格互补：声明失败边的走触发，未声明的走取消。
                t.runOnUpstreamFailure !== true,
            );

      if (cancelledDependents.length > 0 && completedExecutionId) {
        try {
          await this.recordCancelledDependentExecutions({
            tasks: cancelledDependents,
            upstreamTaskId: completedTaskId,
            upstreamStatus: completedStatus,
            upstreamExecutionId: completedExecutionId,
            // 复用上面为哨兵注入取的同一份上下文（无人声明哨兵时为 null，
            // helper 内部会按需补读——见其注释）。
            upstreamContext: upstreamCtx,
            // ADR-048：合成 cancelled 行同样属于依赖来源，父执行/关联链一致。
            triggerColumns: dependencyTriggerColumns,
          });
        } catch (err: unknown) {
          // 建行失败 = 扇出未完成：不落 depsFiredAt，留给重复回调重放
          //（与 trigger 失败的 NETOPT-3② 口径一致：宁可重放一次，不可静默少一行）。
          fanoutFailed = true;
          this.logger.error(
            `G2: failed to record CANCELLED execution rows for downstream of ${completedTaskId}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }

      // G6 第二步：别名哨兵需要「每个依赖的最新执行」。只在有下游声明别名时
      // 才批量取（一次 IN 查询 + 500 行帽，与依赖闸门同口径）；无别名声明
      // 的存量扇出零新增查询。
      const aliasDeclared = dependentTasks.some((t) =>
        paramsDeclareUpstreamAlias(t.params),
      );
      const latestByDependency = new Map<string, TaskExecution>();
      if (aliasDeclared) {
        const dependencyIds = [
          ...new Set(
            dependentTasks.flatMap((t) => Object.values(t.dependencies ?? {})),
          ),
        ].filter((id): id is string => typeof id === "string");
        if (dependencyIds.length > 0) {
          const recent = await this.execRepo.find({
            // G2-风险 1：与依赖闸门同口径——「最新执行」只认真实尝试
            // （synthetic=false）。否则某个依赖的最新行若是 G2 的合成 cancelled
            // 行，别名哨兵会把「它因上游失败没跑」的那句结论当成它的执行结果
            // 注入下游 params（该行 params/result 全 null）。对既有数据这是**恒等
            // 变换**（迁移把存量行全置 false），只影响新产生的合成行。
            where: { taskId: In(dependencyIds), synthetic: false },
            order: { createdAt: "DESC" },
            take: MAX_DEPENDENCY_EXECUTION_SCAN,
          });
          for (const row of recent) {
            if (!latestByDependency.has(row.taskId)) {
              latestByDependency.set(row.taskId, row);
            }
          }
        }
      }

      // NETOPT-4②（本轮）: prevLastTriggerTime 批读——旧实现进循环逐下游
      // findOne，扇出 D 个下游就是 D 条点查；现循环外一条 In() 批量取回。
      // 把读取提到循环外是安全的：rollbackDependencyClaim 的 CAS WHERE 钉住
      // lastTriggerTime = 本次 claimedAt——批读与 claim 之间若有并发赢家推进
      // 了 lastTriggerTime，本侧 claim 的 recency 条件（IS NULL OR < 窗口起点）
      // 必然失败（跳过、不走回滚）；claim 成功后 trigger 失败时若又有人推进，
      // 回滚 CAS 不命中自然 no-op。陈旧 prev 任何情形下都写不回去。
      //
      // R15 · task-58：id 集从「下游自己」扩成「下游 ∪ 它们的依赖」——**同一条
      // 语句**，只是多回 D 行。这是跨实例观测的全部数据来源（R14 以为要新增一条
      // SELECT，实际复用本条即可；判据见 dependency-fanout-observability.util 的
      // `collectCrossInstanceClaims` 头注）。语句数不变。
      const prevLastTriggerTimeById = await loadPrevLastTriggerTimes(
        this.taskRepo,
        dependentTasks,
        this.logger,
      );

      // 主控接线：DAG 标记批次内扇出时，依赖闸只认同批 `_dagRunId` 的执行，
      // 消除跨 run 菱形汇合误触发；未携带标记的历史链路走原语义。
      const completedDagRunId =
        completedExecutionId && typeof completedExecutionId === "string"
          ? await this.loadDagRunId(completedExecutionId)
          : null;
      // ── R7 · task-31①：整批闸 + 整批 claim（2 条语句，与扇出宽度 W 无关）──
      // 旧实现每个下游 2 条语句（`checkDependencies` 的 find + 定向兜底 findOne、
      // 以及 `claimDependencyTrigger` 的条件 UPDATE）⇒ W 个下游 = 2W 条串行往返。
      // 语义逐条对齐与**已知不等价点**（锁顺序 / claim 提前量 / 驱动无 RETURNING 时
      // 降级）见 dependency-gate.util.ts 与 dependency-claim.util.ts 的头注；批内
      // 兄弟依赖（菱形）不进批量路径，理由见 resolveDependencyFanoutBatch 注释。
      const fanoutCtx = {
        taskRepo: this.taskRepo,
        execRepo: this.execRepo,
        windowMs: DEPENDENCY_TRIGGER_CLAIM_WINDOW_MS,
        ...(completedDagRunId ? { dagRunId: completedDagRunId } : {}),
      };
      const fanoutBatch = await resolveDependencyFanoutBatch({
        ...fanoutCtx,
        tasks: dependentTasks.map(toFanoutTask),
        // R9 · task-36：批读闸分批时的 warn 出口（**接线必需**——分批若不可见，
        // 就与「静默截断」在日志面无法区分）。传本服务的 logger 实例。
        logger: this.logger,
      });
      // R10 · task-36①：按 `orderedIds`（同拍内「依赖先于被依赖者」拓扑序）派发。
      // 兄弟任务的二次判定只能看见**已落地**的执行行——若下游排在它同批依赖之前被
      // 判定，读到的会是上一轮的 SUCCESS（Round 9 实测两序相反）。顺序钉死后，
      // candidateTasks 的行序不再影响结论（零新增语句，见 dependency-claim.util）。
      const taskById = new Map(dependentTasks.map((t) => [t.id, t]));
      // R14 · task-54（批次号缓解 ①）：本拍「claim 了兄弟但执行行未落」的观测器。
      // **零新增语句**（只用循环里已有的 claim 返回值 / outcome / 遍历位置）。
      // R15 · task-58：同一个观测器还判「依赖在窗口内被别的 fan-out/实例 claim」
      // ——数据全部来自上面那条已扩宽的 prev 批读，**仍然零新增语句**。
      const claimWatch = new ClaimExecutionWatch({
        lastTriggerTimeByTaskId: prevLastTriggerTimeById,
        // R16 · task-62：依赖闸同一条 DISTINCT ON 已取回的最新执行（status/endTime），
        // 用于排除「极快依赖已跑完」的跨实例误报；零新增语句。
        latestExecutionByTaskId: fanoutBatch.latestByDependency,
        completedTaskId,
        windowMs: DEPENDENCY_TRIGGER_CLAIM_WINDOW_MS,
      });
      for (const taskId of fanoutBatch.orderedIds) {
        const task = taskById.get(taskId) as Task;
        // NETOPT-3②/4②: claim 前先读原 lastTriggerTime，trigger 失败时按它
        // 回滚（CAS 保护见 rollbackDependencyClaim）——原值已循环外批读
        //（NETOPT-4②）；行已删除时 get 不到 → 按 NULL 回滚（与旧 findOne
        // 返回 undefined 的行为一致）。
        const prevLastTriggerTime = prevLastTriggerTimeById.get(task.id);
        // 批量路径零语句；批内兄弟依赖退回逐任务「闸 → claim」（旧语义）。
        const claimedAt = await resolveDependencyClaimForTask({
          ...fanoutCtx,
          task: toFanoutTask(task),
          batch: fanoutBatch,
        });
        if (!claimedAt) {
          this.logger.log(
            `Dependency trigger for task ${task.id} claimed by a concurrent fan-out within the dedup window, skip`,
          );
          continue;
        }
        this.logger.log(
          `All dependencies satisfied for task ${task.id}, triggering`,
        );
        // R14 · task-54：派发前记下「本拍 claim 成功」与「它的兄弟此刻的执行行状态」。
        claimWatch.claim(task.id, claimedAt);
        claimWatch.inspect(task);
        // R7 task-31①: payload 组装（哨兵注入 + 别名上下文 + DAG 标记）抽成
        // 私有助手——**逐字节搬迁**，只为不让本函数顶穿 source-size-baseline 的
        // 函数体上限。注释随实现一起搬走。
        const triggerPayload = this.buildDependencyTriggerPayload({
          task,
          upstreamCtx,
          aliasDeclared,
          latestByDependency,
          completedTaskId,
          completedDagRunId,
        });
        // R7 task-31①: 「触发 + 失败回滚 + 审计」整段搬到私有助手（**逐字节
        // 搬迁**，含 N-14 / NETOPT-3② / R-28 的原注释与日志文案）。返回
        // "failed" 时本批不落 depsFiredAt（部分失败 ⇒ 留给重复回调重放）。
        const outcome = await triggerClaimedDependent({
          task,
          triggerPayload,
          claimedAt,
          prevLastTriggerTime: prevLastTriggerTime?.lastTriggerTime ?? null,
          completedTaskId,
          // ADR-048：依赖来源（父执行 id + 继承的 correlationId）。
          triggerContext: dependencyTriggerContext,
          // 回调都指向搬迁前调用的同一个方法 ⇒ 行为零变化（见 util 头注）。
          trigger: (taskId, payload, user, triggerType, context) =>
            this.trigger(taskId, payload, user, triggerType, context),
          rollbackClaim: (taskId, claimed, prev) =>
            this.rollbackDependencyClaim(taskId, claimed, prev),
          auditLog: (entry) => this.audit?.log(entry) ?? Promise.resolve(),
          logger: this.logger,
        });
        claimWatch.settle(task.id, outcome);
        if (outcome === "failed") fanoutFailed = true;
      }
      // R14 · task-54：一拍结束**只 warn 一次**（汇总条数，不是每兄弟一条）。
      claimWatch.warn(this.logger, completedTaskId);
    } catch (err) {
      // NETOPT-3②: 扫描/判定层失败同样视为扇出未完成——不落标记，留给
      // 重复回调重放。
      fanoutFailed = true;
      this.logger.error(
        `Failed to trigger dependent tasks: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    // NETOPT-3②: 扇出全部成功才落 depsFiredAt（失败/部分失败不落）。
    if (!fanoutFailed && completedExecutionId) {
      await this.markDependencyFanoutComplete(completedExecutionId);
    }
  }

  /**
   * G2：为「上游失败 ⇒ 本任务连行都不建」的下游补一条 **CANCELLED** 执行行。
   *
   * 与 `trigger()` 的边界（本方法是全仓唯一「不执行却落行」的写点）：
   * - **不调用 `trigger()`**，因此不写 `lastTriggerTime`、不做 blockStrategy 闸门、
   *   不碰 BullMQ、不占执行器槽位——它连一次「触发」都不算，只是把「这一轮它
   *   没跑，因为上游 X 失败了」记成事实。
   * - **插入即终态**（`status = CANCELLED`），刻意不经过 PENDING：
   *   `status IN (pending, running, waiting)` 在 blockStrategy 闸门 / stale sweep
   *   眼里是「在途」，`insert → UPDATE` 之间的崩溃会留下一条**假在途行**，反过来
   *   压住该任务下一次正常触发（比漏一行更糟）。本行从诞生起就没有旧值可被覆盖，
   *   故也不适用 ADR-026 的「状态写必须条件 UPDATE」——该规则约束的是**改写**，
   *   而这里是 `create(...)` 之后批量 `insert` 的创建形态（不是整行回写快照）。
   * - 因为不触发，**它自己的下游不会被它引爆**：下游的触发只可能来自真正的终态
   *   回调扇出（`handleCallback` 的 winner 分支）或调度/人工，本行不产生任何回调。
   */
  private async recordCancelledDependentExecutions(input: {
    tasks: Task[];
    upstreamTaskId: string;
    upstreamStatus: ExecutionStatus;
    upstreamExecutionId: string;
    upstreamContext: UpstreamExecutionContext | null;
    triggerColumns: ReturnType<typeof toExecutionTriggerColumns>;
  }): Promise<void> {
    const { tasks, upstreamTaskId, upstreamStatus, upstreamExecutionId } =
      input;
    if (tasks.length === 0) return;

    // ① 「在途的下游」不算「没跑」：它可能是人工/调度另行触发的（与这条边的
    //    失败无关）。给它补一条「因上游失败而取消」会让审计面撒谎，还会把它
    //    **最新执行**压成 cancelled，进而误挡它自己的下游。一次 IN 查询批量判定
    //    （只取 taskId/status，不吃行体）。
    //    查询失败按「无在途」放行：漏一条可见行是旁路损失，不该让整批建行失败。
    const inFlightTaskIds = new Set<string>();
    try {
      const openRows = await this.execRepo.find({
        where: {
          taskId: In(tasks.map((t) => t.id)),
          status: In([...OPEN_EXECUTION_STATUSES]),
        },
        select: { taskId: true, status: true },
      });
      for (const row of openRows) {
        if (OPEN_EXECUTION_STATUSES.includes(row.status)) {
          inFlightTaskIds.add(row.taskId);
        }
      }
    } catch (err: unknown) {
      this.logger.warn(
        `G2: failed to check in-flight executions for failed-edge downstream of ${upstreamTaskId} (recording cancelled rows anyway): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    // ② 失败原因：优先复用扇出路径已取到的上下文（有下游声明哨兵时），否则
    //    按需补读一次**该上游执行行**——只走 `loadUpstreamContext`（结构化子集，
    //    logs 不进这条路径）。读不到（行被删/查询失败）不是阻断条件：原因退化为
    //    「上游任务 X 以 STATUS 结束」，行照建。
    const ctx =
      input.upstreamContext ??
      (await this.loadUpstreamContext(upstreamExecutionId));

    // ③ 批量建行（审计 R4）：旧实现逐行 `save(create(...))`，往返次数 = 扇出宽度
    //    W，而这段整条链都在**终态回调**上（C4 已指出该路径本来就很长）——W=100
    //    就是 100 次串行 INSERT。现在先在内存里把每一行算好，再按 chunk 一次
    //    `insert()`（PG 单语句多值）：W ≤ 500 一次往返，W=600 两次。
    //
    //    为什么字段可以逐字不动：`save(e)` 与 `insert(rows)` 最终都走同一条
    //    InsertQueryBuilder，`@PrimaryGeneratedColumn("uuid")` 的 id 都在**客户端**
    //    由 TypeORM 生成（PG 的 `isUUIDGenerationSupported() === false`，两条路径
    //    同用 `RandomGenerator.uuidv4()`），`@CreateDateColumn` 在两条路径上都靠
    //    库端 DEFAULT 填充（builder 里那一支是显式注释掉的）。故 id 生成方式与
    //    「谁填 createdAt」都不变，无需显式 uuid。
    //
    //    顺序：本循环内**没有任何逐行副作用**（不发事件、不写日志、不触发依赖 —
    //    只建行、绝不调 `trigger()`，见上方边界说明），因此不存在「逐行写 + 逐行
    //    发事件」需要拆开的情况；建行仍是本方法唯一写点，且发生在同一位置（在途
    //    判定与上游上下文读取之后）。
    //
    //    CHUNK=500 与 `execution-log.collaborator.ts` 的既有先例同口径。
    const CHUNK = 500;
    const rows = tasks
      .filter((task) => !inFlightTaskIds.has(task.id))
      .map((task) => {
        // 多上游时定位「是哪条边坏了我」：dependencies 里 value === 上游 id 的键。
        const dependencyKeys = Object.entries(task.dependencies ?? {})
          .filter(([, depId]) => depId === upstreamTaskId)
          .map(([alias]) => alias);

        return this.execRepo.create({
          taskId: task.id,
          // 扫描时已投影 `t.name`（见 candidateTasks 的 select）——执行列表按
          // taskName 显示，缺失会让行在列表里没有名字。
          taskName: task.name,
          status: ExecutionStatus.CANCELLED,
          // 触发来源仍是「依赖」：与真正被扇出触发的行同源，差别只由 status
          // （cancelled）与 errorMessage 表达——不新造 triggerType 取值，避免
          // 三端枚举/前端类型漂移。
          triggerType: "dependency",
          // ADR-048：依赖来源四列（parentExecutionId=上游执行、correlationId 继承）。
          ...input.triggerColumns,
          // G2-风险 1（S7 §G2「风险 1」· 迁移 1790000000091）：**为可见性而合成**，
          // 不是一次真实尝试。这一行让 `list_executions` 能显示「它因上游失败而
          // 没跑」，但绝不能让依赖闸门把它当成该下游的「最新一次执行」——否则孙
          // 节点读到的就是 cancelled 而非它上次的 SUCCESS，在默认
          // acceptFailure=false 下**静默不触发**（为了让没跑可见，反而让本来会跑
          // 的不跑）。故标记 synthetic=true：依赖判定（dependency-gate.util 的两条
          // 「最新执行」查询）与别名哨兵的同类查询都会跳过它，列表读面照旧显示。
          synthetic: true,
          // 没有任何进程跑过：startTime/params/result/executorAddress 保持 null，
          // exitCode 保持 null（null = 从未上报）。endTime = 判定取消的时刻。
          endTime: new Date(),
          errorMessage: buildUpstreamCancellationMessage({
            upstreamTaskId,
            upstreamStatus,
            executionId: upstreamExecutionId,
            dependencyKeys,
            errorMessage: ctx?.errorMessage ?? null,
            failureReason: ctx?.failureReason ?? null,
            exitCode: ctx?.exitCode ?? null,
          }),
        });
      });

    for (let i = 0; i < rows.length; i += CHUNK) {
      await this.execRepo.insert(rows.slice(i, i + CHUNK));
    }
  }

  /**
   * NETOPT-3②: 扇出全部成功后的完成标记（幂等条件 UPDATE：仅当仍为 NULL
   * 时落 now）。best-effort：标记写失败只记日志——重复回调的重放判据读
   * 不到标记时宁可多重放一次（扇出自身有 claim 去重，重放是安全的）。
   */
  private async markDependencyFanoutComplete(
    executionId: string,
  ): Promise<void> {
    try {
      await this.execRepo.update(
        { id: executionId, depsFiredAt: IsNull() },
        { depsFiredAt: new Date() },
      );
    } catch (err) {
      this.logger.warn(
        `NETOPT-3②: failed to mark depsFiredAt on execution ${executionId} (replay will re-attempt): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * R7 · task-31①：依赖扇出的 trigger payload 组装（**逐字节搬迁**自
   * `triggerDependentTasks`，含原注释）。
   *
   * 搬迁的唯一动机是体量：`triggerDependentTasks` 已签在 source-size-baseline 的
   * 函数体上限上，而本轮只该把「记账」从 W 条语句压成 2 条，不该顺手把它撑大。
   * 行为零变化：返回 `{}`（未声明哨兵）或 `{ params }`（注入成功 / 带 `_dagRunId`）。
   */
  private buildDependencyTriggerPayload(input: {
    task: Task;
    upstreamCtx: UpstreamExecutionContext | null;
    aliasDeclared: boolean;
    latestByDependency: Map<string, TaskExecution>;
    completedTaskId: string;
    completedDagRunId: string | null;
  }): { params?: Record<string, unknown> } {
    const {
      task,
      upstreamCtx,
      aliasDeclared,
      latestByDependency,
      completedTaskId,
      completedDagRunId,
    } = input;
    // R-28（DEEP_REVIEW 0ef3bbe）: 依赖触发链路补审计日志，triggerType 记为
    // "dependency" 而非 "manual"——旧实现 this.trigger(task.id, {}) 使下游执行
    // 行 triggerType 错记 manual、且因无 user 主体绕过控制器审计。这里：
    // ① 透传 triggerType="dependency"；② best-effort 写一条系统审计（无 user
    // 主体，username 标 system:dependency；审计自身抛错绝不影响主链触发）。
    // FEAT-21: 哨兵命中才注入（走 dto.params 覆盖语义）；未声明哨兵的
    // 下游保持 this.trigger(id, {}) 逐字节不变。注入后总体积超
    // TASK_PARAMS_MAX_BYTES 时放弃注入（warn + 默认 params 触发）——
    // 上游 result 过大不该阻断扇出。

    let triggerPayload: { params?: Record<string, unknown> } = {};
    // 别名上下文：本任务 dependencies 的每个别名 → 最新执行（本次触发的
    // 上游直接用刚完成的执行行，避免与 latest 查询结果不一致）。
    const aliasCtxs: Record<string, UpstreamExecutionContext | null> = {};
    if (aliasDeclared && task.dependencies) {
      for (const [alias, depId] of Object.entries(task.dependencies)) {
        if (typeof depId !== "string" || depId.length === 0) continue;
        if (depId === completedTaskId && upstreamCtx) {
          aliasCtxs[alias] = upstreamCtx;
        } else {
          const row = latestByDependency.get(depId);
          aliasCtxs[alias] = row ? buildUpstreamContext(row) : null;
        }
      }
    }
    const injected = injectUpstreamContext(task.params, upstreamCtx, aliasCtxs);
    if (injected !== null && injected !== task.params) {
      let injectedSize = 0;
      try {
        injectedSize = Buffer.byteLength(
          JSON.stringify(injected) ?? "",
          "utf8",
        );
      } catch {
        injectedSize = TASK_PARAMS_MAX_BYTES + 1;
      }
      if (injectedSize > TASK_PARAMS_MAX_BYTES) {
        this.logger.warn(
          `FEAT-21: upstream context injection for task ${task.id} exceeds ${TASK_PARAMS_MAX_BYTES} bytes — falling back to default params`,
        );
      } else {
        triggerPayload = { params: injected };
      }
    }
    if (completedDagRunId) {
      triggerPayload.params = {
        ...(triggerPayload.params ?? {}),
        _dagRunId: completedDagRunId,
      };
    }
    return triggerPayload;
  }

  /**
   * NETOPT-3②: claimDependencyTrigger 的失败补偿——把 lastTriggerTime 回滚
   * 到 claim 前的原值（prev 为 NULL 时恢复 NULL）。CAS 保护：WHERE 钉住
   * 本次的 claimedAt，若期间又有并发写（另一个扇出/调度触发）推进了
   * lastTriggerTime，则本次回滚 no-op——绝不覆盖他人的新状态。
   */
  private async rollbackDependencyClaim(
    taskId: string,
    claimedAt: Date,
    prev: Date | null,
  ): Promise<void> {
    try {
      await this.taskRepo
        .createQueryBuilder()
        .update(Task)
        .set({ lastTriggerTime: prev })
        .where('"id" = :id AND "lastTriggerTime" = :claimedAt', {
          id: taskId,
          claimedAt,
        })
        .execute();
    } catch (err) {
      this.logger.warn(
        `NETOPT-3②: dependency claim rollback failed for task ${taskId} (claim stays, window-limited): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * Check if all dependencies of a task have completed successfully.
   * B-6: 判定体抽至 dependency-gate.util（scheduler 的 misfire 补偿闸共用
   * 同一实现，两处永不漂移）；本方法保留为扇出路径的语义入口。
   */
  private async checkDependencies(
    task: Task,
    dagRunId?: string,
  ): Promise<boolean> {
    return areDependenciesSatisfied(this.execRepo, task.dependencies, {
      acceptFailure: task.runOnUpstreamFailure === true,
      ...(dagRunId ? { dagRunId } : {}),
    });
  }

  /**
   * T2-B4 第三刀：实现已迁至 `ExecutionLog` 协作者（**转发层**）。
   *
   * ⚠️ **本方法必须保留同名 public/private 属性**：既有 spec 对它做**赋值式
   * 覆写**（`execution-attempt-seq.spec.ts:576`、
   * `failure-classification.consumer-e2e.spec.ts:171`）⇒ 协作者内部**一律经
   * `deps.storeLogLines` 回调**调**本方法** ⇒ 覆写打在转发方法上 ⇒ **覆写仍然
   * 生效**（真正的写入不会发生）。
   *
   * 若协作者直调自己的实现 ⇒ 覆写打不到 ⇒ 隔离性**静默丢失**（测试仍绿但断言
   * 变弱——比变红危险）。
   *
   * C3：`opts` 新增可选的背填会话令牌 `session`（由
   * `executionLog.backfillLogPages` 开启）：带令牌时协作者只**累积**不落盘，
   * 背填末尾一次 PUT。令牌透传即可，本层不解释它的语义。
   */
  private async storeLogLines(
    executionId: string,
    logs: string | string[],
    startLineNumber = 0,
    opts: { append?: boolean; session?: number } = {},
  ): Promise<void> {
    await this.executionLog.storeLogLines(
      executionId,
      logs,
      startLineNumber,
      opts,
    );
  }

  /**
   * RT-LOG: 执行行的 executorAddress 查询——回调鉴权的 per-executor HMAC 兜底
   * 需要它（N26 形态），但仓储本身不对外暴露（收口在 service 内）。
   * 返回 null 表示执行行不存在。
   */
  async findExecutionAddress(executionId: string): Promise<string | null> {
    const exec = await this.execRepo.findOne({
      where: { id: executionId },
      select: { id: true, executorAddress: true },
    });
    return exec?.executorAddress ?? null;
  }

  /**
   * T2-B4 第三刀：实现已迁至 `ExecutionLog` 协作者（**转发层**）。
   *
   * ⚠️ `appendLogChunk` 是 **public** 且被 `execution-callback.controller.ts:421`
   * 直调 ⇒ Facade 必须保留同名 public 方法。
   *
   * 事务边界：本方法的**事务体整体在协作者内**（`dataSource.transaction`），
   * **不与 `storeLogLines` 的事务交织**（实测二者互不调用，各自独立事务）⇒
   * 事务没有被拆到两个 owner。
   */
  async appendLogChunk(
    executionId: string,
    fromLine: number,
    lines: string[],
  ): Promise<{ count: number }> {
    return this.executionLog.appendLogChunk(executionId, fromLine, lines);
  }

  /**
   * Fetch the current S3 log object for an execution, or null when it does
   * not exist yet (first append page) / cannot be read. Used by the append
   * path of storeLogLines to concatenate multi-page backfills.
   */
  private async s3GetExistingLog(
    s3: S3LogStorage,
    executionId: string,
  ): Promise<string | null> {
    try {
      return await s3.get(s3.objectKey(executionId));
    } catch (err: unknown) {
      // 巡查·静默吞错收口：这里同时承接「对象不存在（首页 append，正常）」
      // 与「S3 故障 / 超过 MAX_LOG_BYTES（异常）」两类结局，此前 bare catch
      // 一律 null——后者会把 BUG-06 内容并集的 existing 静默置空，fallback
      // 落库的日志从此缺前几页且日志面零痕迹。best-effort 保留 null 语义
      // （不炸主链），但异常必须可见：warn 一次（外层 put 失败时还会再 warn
      // 一次回退原因，两行日志共同定位存储侧故障）。
      this.logger.warn(
        `S3 existing log read failed for execution ${executionId} (${err instanceof Error ? err.message : String(err)}) — append fallback may lose prior pages`,
      );
      return null;
    }
  }

  /** Lazily resolve the optional S3 log backend from config. */
  private resolveS3Storage(): S3LogStorage | null {
    if (!this.s3StorageResolved) {
      this.s3LogStorage = S3LogStorage.fromConfig(this.configService);
      this.s3StorageResolved = true;
    }
    return this.s3LogStorage;
  }

  /**
   * Fetch full logs from the executor (backed by its local log files) via
   * GET /api/logs/{executionId} and persist them.
   *
   * C3：持久化的**写策略**（DB 批量插入 / S3 单对象一次 PUT）全部由
   * `ExecutionLog.backfillLogPages` 决定；本方法只提供「第 N 页」的出站取数。
   * Returns true on success; any failure is non-fatal (returns false).
   */
  private async backfillFullLogsFromExecutor(
    execution: TaskExecution,
    executorAddress: string,
  ): Promise<boolean> {
    if (!executorAddress) return false;
    try {
      // DB-first via ExecutorService so rotation propagates to log backfill
      // too — a raw env read would be rejected by the executor's own
      // DB-first verification (same consistency rule as push/dispatch).
      const token = await this.executorService.getSharedToken();
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      const { default: axios } = await import("axios");
      const url = this.executorService.getExecutorUrl(
        executorAddress,
        `api/logs/${execution.id}`,
      );
      // SEC-SSRF-01：本处此前是执行器调用面里**唯一**漏掉 SSRF 守卫的
      // axios 出站（executor.service.ts dispatch/broadcast、controller
      // reload-config、app-deployment 两处、executor-package 均已守卫）。
      // executorAddress 来自执行器自报的 register/heartbeat 字段，未做归一；
      // 且本方法由执行器自己的终态回调触发（handleCallback → winnerAddress），
      // 因此远端执行器可令 admin-api 带着共享 token 去请求
      // 169.254.169.254（云元数据）等内部地址，并把响应体当作日志行持久化后
      // 展示给用户——是可读出的外泄原语，而非仅盲 SSRF。
      // F-3 (SEC-NEW): validate + pin to the validated IP (Host/SNI kept).
      const pinned = await assertAndPinExecutorUrl(url);
      const pinCfg = pinnedAxiosConfig(pinned);
      // High-6.3: hard cap on what a single executor response may carry
      // (Node executor previously could return the entire log in one chunk —
      // we now refuse anything above 64 MB to protect admin-api memory).
      const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;
      // C3（optimization-2026-12-01/api-perf.md）：**分页循环搬进**
      // `ExecutionLog.backfillLogPages`。出站面（执行器 token / SSRF 钉住 /
      // 超时 / 单页体积帽）留在本类——那是执行器调用面的职责；而「逐页
      // append 是读-改-写还是累计后一次 PUT」取决于 S3 是否启用、对象键与
      // 读取面帽，唯一 owner 是 S3 写面协作者。改前每页都
      // GET→拼接→gzip→PUT 同一对象（O(P²)，100 页 ≈100× 写入放大），
      // 现在一次背填只 PUT 一次（兼容矩阵见协作者头注）。
      const { persisted } = await this.executionLog.backfillLogPages(
        execution.id,
        async (fromLine, limit) => {
          const resp = await axios.get(url, {
            headers,
            timeout: 10_000,
            maxContentLength: MAX_DOWNLOAD_BYTES,
            maxBodyLength: MAX_DOWNLOAD_BYTES,
            params: { fromLine, limit },
            ...pinCfg,
          });
          return {
            lines: Array.isArray(resp.data?.lines)
              ? resp.data.lines.filter((l: unknown) => typeof l === "string")
              : [],
            totalLines:
              typeof resp.data?.totalLines === "number"
                ? resp.data.totalLines
                : null,
          };
        },
      );
      if (persisted === 0) return false;
      this.logger.log(
        `Backfilled ${persisted} full log lines for execution ${execution.id}`,
      );
      return true;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Failed to backfill full logs for execution ${execution.id} from ${executorAddress}: ${message} — keeping truncated callback logs`,
      );
      return false;
    }
  }

  /**
   * ARCH-21：终态落库（唯一 winner）之后发布领域事件，副作用与主链解耦。
   *
   * - SUCCESS → execution.completed；FAILED/TIMEOUT → execution.failed。
   *   迁移前的「改动1」失败告警（notifyCallbackFailure 直调）现由
   *   notification 模块 ExecutionEventsListener 订阅 execution.failed 复刻
   *   同款语义（含 taskRepo 回查告警配置与 NOTIFICATION_FAILED 审计兜底）。
   * - emit 时机 = 迁移前通知直调的时机（fan-out/日志持久化之前）：即便后续
   *   步骤抛错被 catch 成 success:false（执行器会重试整批），事件也已派发
   *   一次；重试回调走 affected=0 分支不再 emit——「每个失败执行一次告警」
   *   的旧不变量原样保持。
   * - fail-open：总线对监听器抛错只记日志（同步/异步都吞），绝不影响主链
   *   结果（测试断言）；payload 带全监听器所需 id 级信息，实体配置由监听器
   *   自行回查——common 层不反向依赖 task 实体（见 domain-events.ts）。
   * - eventBus 为 null（@Optional 兜底）时静默跳过：主链行为与迁移前一致，
   *   仅事件不发（既有旧单测装配兼容，先例 OBS-04 reportRepo）。
   */
  /**
   * BUG-21（由 nginx SSE 真机验证暴露）：**派发失败**终态的领域事件发布出口。
   *
   * 背景：execution.completed/failed 一直只由回调路径（handleCallback）发布。
   * 派发阶段就失败的执行（执行器离线 / 无匹配执行器 / 派发超时——即 executor
   * 根本没接单的场景）在 processor 里直接写终态 + 直调通知，**从不发领域
   * 事件**，导致三类消费者全部漏掉这类失败：
   *   - `GET /api/executions/stream`（Dashboard 终态加速流）
   *   - FEAT-07 出站 webhook（event_subscriptions 订阅 execution.failed）
   *   - ARCH-21 的 notification 订阅者（processor 的直调绕过了统一语义）
   *
   * 现在 processor 在**终态落库成功后**调用本方法，通知改由订阅者统一发出
   * （顺带修掉直调版本 taskId 传 undefined 的字段缺失）。payload 构造复用
   * emitTerminalEvent，避免两处实现漂移。
   *
   * 幂等边界：只在「最后一次尝试 + 终态落库成功」时调用（processor 侧把关）；
   * 与回调路径不会双发——派发失败的执行不可能再收到回调。
   */
  publishTerminalEventForDispatch(
    execution: TaskExecution,
    cb: { errorMessage?: string; logs?: string },
  ): void {
    const finishedAt = execution.endTime ?? new Date();
    const durationMs =
      execution.duration ??
      (execution.startTime
        ? finishedAt.getTime() - execution.startTime.getTime()
        : null);
    this.emitTerminalEvent(
      execution,
      execution.status,
      execution.failureReason ?? null,
      cb,
      durationMs,
      finishedAt,
    );
  }

  /**
   * FIX-4.2: 执行终态唤醒的发布入口（webhook wait 事件化，见
   * execution-wake.service.ts）。调用方契约：**终态已落库后**调用——唤醒即
   * 意味着等待方复查 DB 一定可见终态。@Optional 装配缺席时 no-op；任何异常
   * 吞掉（旁路增强，绝不影响主链——webhook 侧退避轮询兜底仍在）。
   */
  publishExecutionWake(executionId: string): void {
    try {
      this.executionWakeService?.publishTerminal(executionId);
    } catch {
      /* best-effort：唤醒失败由轮询兜底 */
    }
  }

  /**
   * FIX-3.1（timeout-policy.util ②「超时预警」的运行期消费点）：按
   * elapsed ≥ timeout×ratio 判定并发送一次 WARNING 预警
   * （NotificationService.notifyTimeout；A-11 起透传任务级 alarmChannels，
   * 与失败告警 notifyFailureWithConfig 同源路由）。
   *
   * 「每执行至多一次」由 Redis SETNX 闸保证（acquireLock 即 SET NX PX，
   * key = acf:timeout-warn:{executionId}，TTL 24h 远大于任何执行生命周期、
   * 锁不释放即去重窗口；renew:false——watchdog 会把一次性窗口续成永久锁，
   * 参见 redis-lock.service High-5.1 注）。闸先行：未拿到闸的调用零额外
   * 查询直接返回；Redis 不可用时预警静默跳过（旁路，无新失败面）。
   *
   * ARCH-21 红线的**显式例外**（与构造器注记同源）：本方法是
   * NotificationService 在本文件的唯一调用点，fire-and-forget、任何失败
   * 吞掉、不进入任何终态写路径——「终态事件 → 通知」主链仍走事件总线。
   */
  private async maybeNotifyTimeoutWarning(
    exec: TaskExecution,
    task: Task,
  ): Promise<void> {
    const lockService = this.redisLockService;
    const notifyService = this.notificationService;
    if (!lockService || !notifyService) return;
    if (!exec.startTime) return;
    const elapsedMs = Date.now() - new Date(exec.startTime).getTime();
    const thresholdMs = timeoutWarnThresholdMs(
      task.timeout,
      task.timeoutWarnRatio,
      elapsedMs,
    );
    // null = 未启用预警（ratio 缺失/非法）或未达阈值——下次观察点再判。
    if (thresholdMs === null) return;
    let lock: { release: () => Promise<boolean> } | null = null;
    try {
      lock = await lockService.acquireLock(
        `acf:timeout-warn:${exec.id}`,
        TaskService.TIMEOUT_WARN_LOCK_TTL_MS,
        { renew: false },
      );
    } catch {
      return;
    }
    if (!lock) return; // 已有实例为该执行发过预警
    try {
      await notifyService.notifyTimeout(
        task.name,
        exec.id,
        Math.round(thresholdMs / 1000),
        task.id,
        // NETOPT-5①: applicationId 透传（scope=application 静默判定同源）。
        task.applicationId ?? undefined,
        // A-11: 超时预警与失败告警同源渠道路由——透传 task.alarmChannels
        // （notifyFailureWithConfig 同款入口）；空/缺省回落全渠道（原行为）。
        task.alarmChannels ?? undefined,
      );
    } catch (err: unknown) {
      this.logger.warn(
        `FIX-3.1: timeout warn notification failed for execution ${exec.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * FIX-7.1: 终态回调失败/超时分支的自动 AI 分析（脚本阶段失败）。
   *
   * - 输入与 analyzeExecution 同源：净化日志 + 平台已判定的 failureReason /
   *   exitCode + 任务级 runbook（FIX-6.2 的结构化上下文，AI 结论与运维沉淀
   *   对齐）；task 行不可得（无 taskId / 已删除）时跳过分析返回 ""。
   * - fail-open 双保险：AiAnalysisService.analyzeFailure 内部永不抛错
   *   （ARCH-30 契约），这里的 try/catch 兜住其外的任何意外——分析的任何
   *   失败都只跳过分析，绝不阻塞终态落库（调用点在 transitionToTerminal 前）。
   */
  private async autoAnalyzeCallbackFailure(
    task: Task | null,
    cb: { logs?: string; exitCode?: number },
    failureReason: ExecutionFailureReason,
  ): Promise<string> {
    if (!task) return "";
    try {
      return await this.aiAnalysisService.analyzeFailure(
        { name: task.name, runtime: task.runtime },
        cb.logs ?? "",
        {
          failureReason,
          exitCode: typeof cb.exitCode === "number" ? cb.exitCode : null,
          runbook: task.runbook ?? null,
        },
      );
    } catch (err: unknown) {
      this.logger.warn(
        `FIX-7.1: auto analysis skipped (terminal state unaffected): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return "";
    }
  }

  private emitTerminalEvent(
    execution: TaskExecution,
    status: ExecutionStatus,
    failureReason: ExecutionFailureReason | null,
    cb: { errorMessage?: string; logs?: string },
    durationMs: number | null,
    finishedAt: Date,
  ): void {
    if (!this.eventBus) return;
    const payload: ExecutionTerminalEventPayload = {
      executionId: execution.id,
      taskId: execution.taskId ?? null,
      taskName: execution.taskName ?? execution.taskId,
      // ExecutionStatus 枚举值即小写字面量（"success"/"failed"/"timeout"），
      // 载荷类型以字面量联合表达——common 层不 import task 实体（见上注）。
      status: status as ExecutionTerminalEventPayload["status"],
      failureReason: failureReason ?? null,
      errorMessage: cb.errorMessage,
      // rt-3：只带**首行摘要**（硬切 500，与 listener 的 errorSummary 同常量
      // EXECUTION_SUMMARY_MAX_CHARS），不再携带回调原始 logs。事件会被逐副本
      // PUBLISH 到 Redis、并被每条 SSE 连接各自再 JSON.stringify 一遍，而唯一
      // 消费方只取首行做告警回退——全文留在数据面（DB logs 列 / S3 对象），
      // 需要全文的消费方走 GET .../executions/:execId/logs 一次性拉取。
      logHead: logHeadOf(cb.logs),
      aiAnalysis: execution.aiAnalysis ?? null,
      durationMs,
      finishedAt: finishedAt.toISOString(),
    };
    // 总线自身契约即 fail-open（emit 永不外抛）；此 try/catch 是第二道保险丝，
    // 保证「发布事件」这一新增步骤在任何意外实现下也绝不改变主链结果。
    try {
      this.eventBus.emit(
        status === ExecutionStatus.SUCCESS
          ? DOMAIN_EVENTS.EXECUTION_COMPLETED
          : DOMAIN_EVENTS.EXECUTION_FAILED,
        payload,
      );
    } catch {
      /* never reached with DomainEventBus's fail-open contract */
    }
  }

  /**
   * T2-B4 第二刀说明：`emitTerminalEvent` 的**实现留在本类**，协作者经
   * `deps.emitTerminalEvent` 回调调用它。
   *
   * 两个硬理由：
   * 1. `publishTerminalEventForDispatch`（本类，**public**，被 task.processor
   *    直调）需要它；
   * 2. **既有 spec 有赋值式覆写**：`execution-attempt-seq.spec.ts:574`
   *    `service.emitTerminalEvent = jest.fn()` ⇒ 若实现搬进协作者，那条覆写
   *    会**静默失效**（测试仍绿但断言变弱——正是本批反复强调的那类危险）。
   *
   * 四步链的**调用点**仍在协作者内（`handleCallback`），顺序不变量不受影响。
   */

  /**
   * T2-B4 第三刀：实现已迁至 `ExecutionLog` 协作者（转发层）。
   *
   * 本方法**无自己的事务**（只调 `storeLogLines` / `hasStreamedLogLines` /
   * `backfillFullLogsFromExecutor`）⇒ 随簇搬迁无事务风险。
   */
  private async persistCallbackLogsIfMissing(
    execution: TaskExecution,
    cb: {
      executionId: string;
      logs?: string;
      executorAddress?: string;
    },
  ): Promise<void> {
    await this.executionLog.persistCallbackLogsIfMissing(execution, cb);
  }

  /**
   * T2-B4 第三刀：实现已迁至 `ExecutionLog` 协作者（**转发层**）。
   *
   * ⚠️ 同 `storeLogLines`：既有 spec 对它做**赋值式覆写**
   * （`execution-attempt-seq.spec.ts:577` 等 3 处）⇒ 必须保留同名属性，
   * 且协作者经 `deps.hasStreamedLogLines` 回调调**本方法** ⇒ 覆写仍生效。
   */
  private async hasStreamedLogLines(executionId: string): Promise<boolean> {
    return this.executionLog.hasStreamedLogLines(executionId);
  }

  /**
   * 改动5：kill 命中后，best-effort 通知执行器真正终止进程。
   *
   * 地址来源为库中实际值（RETURNING 结果，快照作兜底）；拿不到地址则跳过。
   * 任何失败（离线 / 超时 / 404 / 网络错）一律吞掉并 logger.warn，绝不影响
   * kill 的结果返回——执行器侧 /kill 返回 200=已终止或已结束、404=不在运行，
   * 均无需回传给管理员。
   *
   * P2: HTTP 实现收敛至 ExecutorService.notifyExecutorKill（scheduler stale
   * sweep re-enqueue 前的 kill 通知共用，避免两份逻辑）。本包装保留调用点
   * 契约：空地址跳过、异常兜底吞掉。
   *
   * P2-3（2026-10-26 第三轮审计）：透传执行行的 executorId（行身份）——pull
   * 同址多行时 kill 必须按行寻路（进别行命令队列 = 静默 miss，而这是 stale
   * sweep 防双跑的关键防线）。存量行（迁移 0055 前派发）executorId 为空，
   * 上层回落 address 寻路 + warn，行为与引入前一致。
   */
  private async notifyExecutorKill(
    executionId: string,
    executorAddress?: string | null,
    executorId?: string | null,
  ): Promise<void> {
    if (!executorAddress) return;
    try {
      await this.executorService.notifyExecutorKill(
        executionId,
        executorAddress,
        executorId,
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Failed to notify executor ${executorAddress} to kill execution ${executionId}: ${message}`,
      );
    }
  }

  /**
   * T2-B4 第二刀：实现已迁至 `ExecutionCallback` 协作者（**回调簇**）。
   *
   * 转发层**零预检**：既有 142 处直调全是 public API，转发即可；既有 spec 里
   * 打在 Facade private 上的 spy（`backfillFullLogsFromExecutor` @5751/@5796）
   * 仍然有效——因为该方法**留 Facade**（见协作者头注的「注入面」表）。
   */
  async handleCallback(
    callbacks: Array<{
      executionId: string;
      status: "success" | "failed";
      exitCode?: number;
      logs?: string;
      errorMessage?: string;
      failureReason?: ExecutionFailureReason;
      durationMs?: number;
      executorAddress?: string;
      /**
       * 尝试世代（协议顶层 attemptSeq）：执行器终态回调原样回传，协作者用它
       * 做终态写入的世代门禁。Facade 此前的回调项类型漏了本字段 ⇒ 内部类型化
       * 调用无法透传，只能回退「服务端读行快照」门禁（迟到回调可被误接受）。
       * 这里补齐字段；callbacks 对象原样转发给协作者，无需额外接线。
       */
      attemptSeq?: number;
      deviceFingerprint?: string;
      artifacts?: Array<{ name: string; size: number; sha256: string }>;
      result?: Record<string, unknown>;
    }>,
    credentialExecutorIdByAddress?: Map<string, string | null>,
    fingerprintExecutorIdByExecution?: Map<string, string | null>,
  ) {
    return this.executionCallback.handleCallback(
      callbacks,
      credentialExecutorIdByAddress,
      fingerprintExecutorIdByExecution,
    );
  }

  /**
   * T2-B4 第四刀：实现已迁至 `TaskVersioning` 协作者（**转发层**）。
   *
   * ⚠️ 本方法是 **public** 且被既有 spec **直接调用 13 处**
   * （`task.service.spec.ts:6173` 等 + `task.state-write-guards.spec.ts:1084`
   * + `task.service.export-import.spec.ts:159`）——**全部是 ① 直调 public API**
   * ⇒ 转发即零影响，**零既有 spec 改动**。
   */
  async saveVersion(
    taskId: string,
    createdBy?: string,
    description?: string,
    taskSnapshot?: Task,
    options?: SaveVersionOptions,
  ): Promise<TaskVersion | null> {
    return this.taskVersioning.saveVersion(
      taskId,
      createdBy,
      description,
      taskSnapshot,
      options,
    );
  }

  async getVersions(
    taskId: string,
    user?: TaskListReadFilterUser,
  ): Promise<TaskVersion[]> {
    // SOFTDEL-READ-GUARD: 版本列表是任务的**关联读面**——详情 findOne、
    // exportDefinition 均已排除已软删任务，其配置快照同样不得经本端点继续
    // 可见。findByIdRaw 的判据（status != DELETED + Repository 自动排除
    // deletedAt 非空）与详情读面同口径；命中 0 抛 TASK_NOT_FOUND，与"任务
    // 不存在"同形，不泄漏该任务曾存在。
    const task = await this.findByIdRaw(taskId);
    await this.assertTaskReadable(task, user);
    // O-7：版本表无上限拉取会随历史版本数线性膨胀；固定取最近 100 条
    // （已按 createdAt DESC），避免长尾任务一次性把全部版本读入内存。
    return this.versionRepo.find({
      where: { taskId },
      order: { createdAt: "DESC" },
      take: 100,
    });
  }

  async getVersion(taskId: string, versionId: string): Promise<TaskVersion> {
    const version = await this.versionRepo.findOne({
      where: { id: versionId, taskId },
    });
    if (!version) {
      throw new AppError("TASK_VERSION_ID_NOT_FOUND", { taskId });
    }
    return version;
  }

  /**
   * T2-B4 第四刀：实现已迁至 `TaskVersioning` 协作者（**转发层**）。
   *
   * ⚠️ 本方法是 **public** 且被既有 spec **直接调用 15 处**
   * （`task.service.spec.ts:6341` 等 + `task.state-write-guards.spec.ts:1019` 等）
   * ⇒ 转发即零影响。
   */
  async rollbackToVersion(
    taskId: string,
    versionId: string,
    user?: { id: number; role: UserRole } | null,
  ): Promise<Task> {
    return this.taskVersioning.rollbackToVersion(taskId, versionId, user);
  }

  async compareVersions(
    taskId: string,
    versionId1: string,
    versionId2: string,
    user?: TaskListReadFilterUser,
  ): Promise<Record<string, { old: unknown; new: unknown }>> {
    // SOFTDEL-READ-GUARD: 与 getVersions 同口径——差异读面亦不得暴露已软删
    // 任务的快照（getVersion 只按 versionId/taskId 查版本行，本身不校验任务
    // 可见性，且被回滚/内部调用复用，故守卫放在本读面入口而非 getVersion）。
    const task = await this.findByIdRaw(taskId);
    await this.assertTaskReadable(task, user);
    const v1 = await this.getVersion(taskId, versionId1);
    const v2 = await this.getVersion(taskId, versionId2);

    const allKeys = new Set([
      ...Object.keys(v1.snapshot),
      ...Object.keys(v2.snapshot),
    ]);
    const diff: Record<string, { old: unknown; new: unknown }> = {};

    for (const key of allKeys) {
      if (
        JSON.stringify(v1.snapshot[key]) !== JSON.stringify(v2.snapshot[key])
      ) {
        diff[key] = {
          old: v1.snapshot[key],
          new: v2.snapshot[key],
        };
      }
    }

    return diff;
  }

  // VER-DIFF-02（本轮审计）：原先此处有一个 `deleteVersion(taskId, versionId)`
  // 方法，但**全仓无任何调用方、controller 也没有对应路由**（版本面只暴露
  // 列表 / 对比 / 回滚三条）——是纯死代码，且它是本服务唯一一个**不带归属守卫**
  // 的变更方法，构成潜在陷阱：将来有人顺手接一条
  // `DELETE /tasks/:id/versions/:versionId`，就会让任意已登录用户删掉别人任务的
  // 版本历史（版本历史是回滚能力的依托，删掉不可恢复）。
  //
  // 选择**删除**而不是补守卫：补守卫需要给定「无 user 内部调用」的语义，而该
  // 约定此前不存在、也无从验证（assertCanWrite 对 ownerUserId 非 null + user
  // 缺省是拒绝的）。删除死代码同时消除陷阱，比发明一个没有消费方的契约更诚实。
  // 若日后确需删除版本，请带 user 参数接线并复用 assertCanWriteProjectAware。

  /** Get scheduler running status statistics */
  getSchedulerStats() {
    return this.schedulerService.getStats();
  }

  /**
   * FEAT-18（ARCH-21 预留补发）：killExecution 的 KILLED 翻转落库后发布
   * `execution.killed` 领域事件。
   *
   * - 时机：条件 UPDATE（status IN (PENDING,RUNNING)）命中（affected>0）之后，
   *   即"已提交的既成事实"——与 ARCH-21 总线时序契约一致。
   * - 载荷形状对齐 emitTerminalEvent 的 ExecutionTerminalEventPayload
   *   （taskId/taskName/failureReason/durationMs/finishedAt），使 notification
   *   listener 与 FEAT-07 出站派发器可复用同一条失败类消费路径。
   * - fail-open：@Optional 注入的 eventBus 为 null 时静默跳过（既有单测装配
   *   兼容，先例同 emitTerminalEvent）；emit 本身被总线兜底 + try/catch 二道
   *   保险丝，绝不影响 kill 主链结果。
   */
  private emitKilledEvent(
    execution: TaskExecution,
    durationMs: number | null,
    finishedAt: Date,
  ): void {
    if (!this.eventBus) return;
    const payload: ExecutionTerminalEventPayload = {
      executionId: execution.id,
      taskId: execution.taskId ?? null,
      taskName: execution.taskName ?? execution.taskId,
      status: "killed",
      failureReason: ExecutionFailureReason.KILLED,
      errorMessage: "管理员手动终止",
      aiAnalysis: execution.aiAnalysis ?? null,
      durationMs,
      finishedAt: finishedAt.toISOString(),
    };
    try {
      this.eventBus.emit(DOMAIN_EVENTS.EXECUTION_KILLED, payload);
    } catch {
      /* never reached with DomainEventBus's fail-open contract */
    }
  }

  /** Force-terminate a running execution */
  async killExecution(
    execId: string,
    user?: { id: number; role: UserRole } | null,
  ): Promise<{ success: boolean; message: string }> {
    const execution = await this.execRepo.findOne({ where: { id: execId } });
    if (!execution) {
      throw new AppError("TASK_EXECUTION_NOT_FOUND", {
        executionId: execId,
      });
    }
    // A2-B: 终止执行是写面且声明 'ownership'——此前任何登录用户都能终止他人
    // 任务的执行。补上属主守卫（project editor/admin 同样放行，与 update 同档）。
    await this.assertCanWriteExecution(execution, user);

    // R-P0-007: Use conditional update instead of save() to prevent race conditions
    // Only allow killing PENDING or RUNNING executions
    const now = new Date();
    const duration = execution.startTime
      ? Date.now() - new Date(execution.startTime).getTime()
      : null;

    // A1: 走统一入口。RETURNING 取库中实际 executorAddress——快照
    // execution.executorAddress 可能因 dispatch 尚未落库而为 null，用它决定
    // 释放/终止目标会 no-op（槽位虚高、执行器继续空跑）；快照仅作为「驱动命中
    // 但未返回行」时的兜底（该兜底现由 transitionToTerminal 统一提供）。
    const result = await transitionToTerminal(this.execRepo, {
      ids: [execId],
      patch: {
        status: ExecutionStatus.KILLED,
        endTime: now,
        duration: duration,
        errorMessage: "管理员手动终止",
        failureReason: ExecutionFailureReason.KILLED,
      },
      addressSnapshot: { [execId]: execution.executorAddress ?? null },
    });

    if (!result.affected || result.affected === 0) {
      throw new AppError("TASK_EXECUTION_TERMINAL", {
        status: execution.status,
      });
    }

    // FEAT-18: KILLED 终态已落库（UPDATE 命中 winner），发布 execution.killed。
    // emit 在通知执行器/释放槽位之前——事件即既成事实，后续步骤全是 best-effort
    // 副作用，任何失败都不回头改库（与 ARCH-21「落库后即 emit」时序契约一致）。
    this.emitKilledEvent(execution, duration, now);
    // FIX-4.2: 终态唤醒（webhook wait 等待方；与 emit 同为落库后的旁路副作用）。
    this.publishExecutionWake(execId);

    // 改动4: 优先用 RETURNING 的库中实际地址，快照作 fallback。
    // A1: raw 的形状归一化（数组/单对象/空）与「驱动命中但未返回行」的兜底
    // 都由统一入口完成，此处不再自行解析（旧实现在本文件里重复了两版解析）。
    const executorAddress =
      result.rows[0]?.executorAddress ?? execution.executorAddress ?? null;
    // R255-P2/D1：行身份同样优先取 RETURNING 的库中实际行、再退读时快照；一次
    // 算出同时供槽位冲销（按 id 无歧义）与执行器通知使用，二者目标必须一致。
    const executorId = result.rows[0]?.executorId ?? execution.executorId;

    // R256-P2/D1-A：槽位释放降级为 best-effort。仍按 `releaseExecutorSlot` 的既有
    // 优先级——有 executorId 时按 id 无歧义冲销；只有存量行（无 id）才回退按地址。
    // 按地址冲销经 block-strategy-gate 的标量子查询，同址多行会 PG 21000；它在该
    // util 内部保持**保守失败**语义不动（其它调用点照旧抛错），但本处（kill 主链）
    // 只 warn 不抛出，绝不阻断后续 notify/audit。KILLED 终态已先落库，槽位虚高
    // 是可观测的运维问题，而 500 + 无 kill 命令是用户可感知的事故。
    try {
      await this.releaseExecutorSlot(executorAddress, executorId);
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to release executor slot for execution ${execId} ` +
          `(address=${executorAddress ?? "n/a"}, executorId=${executorId ?? "n/a"}): ` +
          `${err instanceof Error ? err.message : String(err)} — ` +
          `continuing with kill notification (best-effort; DB terminal state unaffected)`,
      );
    }
    // 改动5: 通知执行器真正终止进程（best-effort；地址为空则跳过，
    // 任何失败都在 notifyExecutorKill 内被吞掉）。
    // P2-3: 优先透传 RETURNING 命中的库中行身份（覆盖 dispatch 落库窗口），
    // 读时快照仅在该列未取到时兜底（存量行为 null → 上层回落 address 寻路）。
    await this.notifyExecutorKill(execId, executorAddress, executorId);
    this.logger.warn(`Execution ${execId} has been manually terminated`);
    return { success: true, message: "Execution marked as terminated" };
  }

  /**
   * W40-8（r76 X-8）：**本次改派重试**——把这一条执行重新入队，可指定「本次」派往
   * 哪台执行器；tasks.executorId（持久 pin）**一个字都不动**。
   *
   * 实现整体在 RetryExecution 协作者（授权两道闸、幂等条件 UPDATE、入队与补偿，
   * 以及「为什么两条授权都必须走」的完整论证，全部逐字搬迁）；本文件只留一行委托——
   * 该文件的 check-size-caps 基线余量只有 2 行，而这段逻辑本身有 120+ 行。
   */
  retryExecution(call: RetryExecutionCall): Promise<TaskExecution> {
    return new RetryExecution(
      {
        dataSource: this.dataSource,
        taskQueue: this.taskQueue,
        executorService: this.executorService,
        logger: this.logger,
      },
      this,
    ).run(call);
  }
}
