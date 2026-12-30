import { client } from './client';
// N-04：分页校验的诊断文案走 i18n。这些 Error.message 由 TaskListPage 的
// `useTasksList` error 交给 StateError 直接渲染（StateError 读 error.message），
// 属**用户可见**面——英文界面下不能露中文。非组件文件引用 i18n 单例，
// 与 api/client.ts 的 http.error.* 同模式。
import i18n from '../i18n';
// PK-02（DEEP_REVIEW 0ef3bbe）: 改用生成的 DTO 类型，删除 Partial<Task> hack。
import type { components } from '../types/generated/api-types';

/**
 * FEAT-06: 任务级维护窗口条目（tasks.maintenanceWindows jsonb）。
 * start/end 均为 5 字段 cron：start 最近触达开窗、end 最近触达关窗
 * （半开区间 [start, end)，跨午夜按最近触达自然成立）。
 * 命中窗口时调度计划触发被跳过（计入 scheduler metrics 的
 * triggersSkippedMaintenance）；手动/API 触发不受窗口约束。
 */
export interface MaintenanceWindow {
  start: string;
  end: string;
  description?: string;
}

/**
 * CORE-04: 超时后动作（tasks.timeoutAction 可空 varchar，与后端
 * admin-api task/timeout-policy.util.ts 的 TimeoutAction 值域对齐）。
 *  - kill（缺省/null）：执行器到时树杀进程树（既有行为）；
 *  - kill_retry：同样树杀，admin 侧按任务重试预算 re-enqueue 一次；
 *  - notify_only：admin 不额外下发终止指令、只保证超时告警——执行器
 *    自身硬超时仍在，进程仍会被执行器杀掉（notify_only ≠ 不超时）。
 */
export type TimeoutAction = 'kill' | 'kill_retry' | 'notify_only';

/**
 * 批量任务操作的单项结果。后端把每项失败吸收进 payload
 * （`{ id, error }`），整体仍回 200——所以调用方**必须**检查 error，
 * 不能只看 HTTP 状态。成功项只有 id。
 */
export interface BatchItemResult {
  id: string;
  error?: string;
}

// ── FEAT-21: 任务 webhook 管理读模型 ─────────────────────────────────────
// secret 永不出现在 status 响应里；明文只在 enable/rotate 响应中出现一次。

export interface TaskWebhookStatus {
  enabled: boolean;
  url: string;
}

export interface TaskWebhookSecretIssued {
  url: string;
  /** 明文密钥——仅本次响应可见，后端只存加密信封，关闭弹窗后不可再取。 */
  secret: string;
}

/** 批量结果汇总，供 UI 如实呈现「N 成功 / M 失败」。 */
export interface BatchOutcome {
  succeeded: number;
  failed: number;
  /** 失败项的 id → 原因（最多保留前 3 条用于提示，避免 toast 过长）。 */
  failures: Array<{ id: string; error: string }>;
}

/** POST /api/tasks/dag/trigger-roots 的响应（前端手写：generated 类型尚未覆盖该端点）。 */
export type TriggerDagRootsResult =
  components['schemas']['TriggerDagRootsResponseDto'];

export function summarizeBatch(results: BatchItemResult[] | undefined | null): BatchOutcome {
  const list = Array.isArray(results) ? results : [];
  const failures = list
    .filter((r) => r && r.error)
    .map((r) => ({ id: r.id, error: String(r.error) }));
  return {
    succeeded: list.length - failures.length,
    failed: failures.length,
    failures: failures.slice(0, 3),
  };
}

// F-29（DEEP_REVIEW 0ef3bbe）：原此处的 TIMEOUT_ACTION_OPTIONS（中文 label 硬编码）已删除——
// UI 实际消费的是 pages/timeout-policy.ts 的同名导出（TaskFormPage.tsx:46 引自该模块），
// api 层这份 label 无任何消费方，属重复死代码。

export interface Task {
  id: string;
  name: string;
  description?: string;
  runtime: string;
  entrypoint: string;
  /**
   * A4（第三轮审计）：上一轮触发未结束时新触发的处置策略（与后端
   * task.entity.ts BlockStrategy 对齐）：serial=排队等待（默认）、
   * discard=丢弃本轮触发、cover_early=取消旧执行改跑新触发。
   * null = 存量行未声明（后端默认 serial）。
   */
  blockStrategy?: 'serial' | 'discard' | 'cover_early' | null;
  /**
   * F-2（R140）：计划落点被错过（调度器停机 / 维护窗口 / 执行器满）时的
   * 补偿策略，与后端 task.entity.ts 的 MisfireStrategy 逐值对齐：
   *  - ignore（列默认值、业务侧选定）：**不补跑**，只记告警——补跑会造成
   *    数据时序错乱；
   *  - fire_once：错过后补跑一次（多个落点只补一次）。
   * 该列 NOT NULL（default ignore），故写面**不接受 null**；表单在非 cron /
   * fixed_rate 触发下不提交该键（PATCH 缺省=保留旧值）。
   */
  misfireStrategy?: 'ignore' | 'fire_once';
  /**
   * W-21: 依赖声明（后端 tasks.requirements jsonb）。python runtime 任务由
   * executor-python 装进 per-task uv venv；node runtime 由 executor-node 安装。
   * 仅 entrypoint 任务有意义，glue 脚本任务在执行器侧被清零。
   */
  requirements?: string[] | null;
  /**
   * TASK-PROJ-01: 归属项目。后端 tasks.projectId 列一直存在（迁移
   * 1790000000008）且详情读面原样回传，只是此前 DTO 未接、前端类型也未声明，
   * 于是"项目隔离"对所有新任务都塌缩到默认项目视图。
   * null = 显式未分配（读面归入默认项目视图）。
   */
  projectId?: string | null;
  status: string;
  triggerType: string;
  /**
   * P1-2（UX-AUDIT-2026-09-21）：上次触发时刻（调度器维护，DB 列一直存在，
   * 且**已在后端排序白名单里**——但界面从不显示它）。
   *
   * 后果：调度产品最核心的问题"这个任务上次跑是什么时候"答不出来，于是
   * 「任务其实早就不跑了」这种静默故障在上百个任务里根本发现不了。
   */
  lastTriggerTime?: string | null;
  /**
   * P1-1（UX 评审 2026-11-15）：最近一次**真实执行**的行内摘要（后端按当前页
   * 批量查询回填，非 N+1）。无真实执行时为 null；合成行（synthetic=true）不参与，
   * 与 lastStatus 筛选同口径。列表「上次执行」列的结果/耗时/深链数据源。
   */
  lastExecution?: TaskLastExecution | null;
  fixedRate?: number;
  cronExpression?: string;
  timezone?: string | null;
  /**
   * A-11R：参数值可以是任意 JSON 类型。此前这里声明为
   * `Record<string, string | number | boolean>`，而 ParamsEditor 的旧契约是
   * `Record<string, string>`——控制台**只能**产出字符串，这正是 A-11 引号事故
   * 的中台半边根因（需要在注入时区分字符串与 JSON 字面量，而中台表达不了）。
   * 现在编辑器支持显式类型（文本/数字/布尔/JSON），故类型放宽到 `unknown`，
   * 与 admin-api 的 `Task.params`（jsonb，`Record<string, any>`）如实对齐。
   */
  params?: Record<string, unknown>;
  /**
   * SEC-02 续（生产故障）：任务级凭据。读路径永久脱敏——每个叶子都是字面量
   * `******`，真实值（密文或明文）不经过 API 回传；未知键集合 = 该任务没配凭据。
   *
   * 声明它是编辑态"显示既有键"的前提（类型层不声明 = 该字段在读面不存在，
   * 与 alarmEmail 那次同类）：不显示的话用户以为平台没生效而反复重配。
   * 它**不**进表单值——表单值只表达"本次要写什么"，已有键由后端逐键合并保留。
   */
  secrets?: Record<string, string> | null;
  /** CORE-01：DTO 收数字 1-4，PG enum 读回 label 字符串——双形态，见 utils/priority */
  priority?: string | number;
  maxRetry: number;
  retryDelay?: number;
  retryableErrors?: string[];
  timeout: number;
  /**
   * 任务级失败告警配置。两列是任务失败通知的**唯一**来源——
   * `notification.service.notifyFailureWithConfig(..., task.alarmEmail,
   * task.alarmChannels, ...)` 直接读 task 实体的这两列（后端
   * execution-events.listener.ts 回查 task 后透传）。
   *
   * 此前本读模型**没有声明这两个字段**，于是 TaskFormPage 编辑态无法回填
   * （`task.alarmEmail` 在类型层面就是 undefined），打开已有任务的编辑页时
   * 告警区恒为空态；用户改个无关字段再保存就会把已配好的告警清掉。声明它们
   * 是回填修复的前提（类型层不声明 = 该字段在读面不存在）。
   */
  alarmEmail?: string | null;
  alarmChannels?: string[] | null;
  /** CORE-04: 超时动作（null/缺省 = kill）；表单提交 undefined = 保留旧值 */
  timeoutAction?: TimeoutAction | null;
  /** CORE-04: 超时预警阈值（timeout 的百分数 0-90；null = 未启用） */
  timeoutWarnRatio?: number | null;
  /**
   * CORE-05（F-9）：预估执行时长（秒，0/缺省 = 未知）。仅作调度侧执行器
   * loadScore 的加权输入（预估越长，繁忙执行器被惩罚越大），执行链路不消费。
   * 声明它是编辑态回填的前提（类型层不声明 = 该字段在读面不存在）。
   */
  estimatedDurationSec?: number | null;
  applicationId?: string | null;
  executeMode?: string | null;
  executorAppName?: string | null;
  // R6/R7: 任务级 executor pinning——非空时 dispatch 只派给该执行器（uuid），
  // 与 executeMode=broadcast 互斥。admin-web 表单需感知并回写该字段（N19）。
  executorId?: string | null;
  executorGroup?: string | null;
  executorTags?: string[] | null;
  /** NF-04: soft routing affinity; any matching executor tag is eligible. */
  executorAffinityTags?: string[] | null;
  /** NF-04: exclude executors carrying any of these tags. */
  executorAntiAffinityTags?: string[] | null;
  /**
   * FEAT-22 方案 A v2: 任务级部署约束模式（'strict'=部署设备集合硬约束，
   * 集合不可用排队不换机；'prefer'=软偏好；null=跟随全局
   * EXECUTOR_DEPLOYMENT_POLICY）。优先级：executorId pin > appName > 本约束。
   */
  deploymentPolicy?: "strict" | "prefer" | null;
  dependencies?: Record<string, string> | null;
  /** G6 失败边：上游依赖进入失败终态时也触发本任务（默认 false）。 */
  runOnUpstreamFailure?: boolean;
  /** FEAT-06: 维护窗口（null/[] = 未配置；表单未填写时提交 null 以清空） */
  maintenanceWindows?: MaintenanceWindow[] | null;
  /** FEAT-11: markdown 运行手册——失败排障知识，详情页展示并随失败通知附链接 */
  runbook?: string | null;
  gitRepo?: string | null;
  gitBranch?: string | null;
  gitCommit?: string | null;
  /** RETRIGGER-TERMINAL: 任务当前版本（GET /tasks/:id 响应含该实体列；
   * 执行行的 taskVersion 即派发时刻的本列快照，供重跑确认 Modal 对比）。 */
  currentVersion?: string | null;
  glueSource?: string | null;
  glueLanguage?: string | null;
  /**
   * python_task_multiversion（FR-06）：任务声明的 Python **主.次**版本
   * （如 "3.7" / "3.12"；null = 不声明，走执行器宿主默认解释器）。
   *
   * ## 与生成类型的关系（2026-10-27 校正）
   *
   * 这里此前写的是「admin-api 的响应里没有 Task schema，openapi.json 602 个
   * schema 中只有请求体」——**这个断言是错的**：生成物里有
   * `components["schemas"]["TaskResponseDto"]`（53 字段，见
   * `src/types/generated/api-types.ts`），它与 `apps/admin-api/openapi.json`
   * 同批导出、受 CI drift 门禁保护。
   *
   * 准确口径：**这份手写读模型只保留前端真实消费的字段子集**，字段增删以
   * `TaskResponseDto` 为准——不要凭注释推断后端有没有某字段，去读生成物。
   * 同一批还删掉了后端从不返回的 `timeoutSeconds`（读面只有 `timeout`（秒）；
   * `timeoutSeconds` 只出现在**请求 DTO / 模板 config** 的桥接里）。
   */
  runtimeVersion?: string | null;
  /**
   * python_task_multiversion（FR-18）：代码来源渠道三选一。
   * null = 未声明（存量语义：按 gitRepo/glueSource/applicationId 谁非空隐式推断）。
   * 同上：读模型手写字段，不可删。
   */
  codeSource?: 'git' | 'glue' | 'application_zip' | null;
  // WEB-TYPE-FIELD-DRIFT 收缩：以下字段不再靠 baseline 冻结，字段类型直接从
  // TaskResponseDto 派生；声明为 optional 保持存量调用方兼容，读面形状随生成物走。
  deletedAt?: components['schemas']['TaskResponseDto']['deletedAt'];
  ownerUserId?: components['schemas']['TaskResponseDto']['ownerUserId'];
  project?: components['schemas']['TaskResponseDto']['project'];
  webhookSecret?: components['schemas']['TaskResponseDto']['webhookSecret'];
  createdAt: string;
  updatedAt: string;
}

// 与后端 ExecutionStatus 枚举对齐（apps/admin-api/src/modules/task/entities/task-execution.entity.ts），
// 含 'killed' 手动终止终态、'waiting' 互斥/部署约束排队态（MUTEX-01，开放态可终止）。
export type TaskExecutionStatus =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'success'
  | 'failed'
  | 'timeout'
  | 'killed'
  | 'cancelled';

/**
 * ADR-048（S0-c）：执行触发来源事实源。与后端
 * `ExecutionTriggerSource` 枚举逐字一致；存量行该字段为 null，读面回退
 * `triggerType`（见 ExecutionInfoCard / execTableColumns）。
 */
export type ExecutionTriggerSource = NonNullable<
  components['schemas']['TaskExecutionResponseDto']['triggerSource']
>;

/**
 * ADR-048：`task_executions.trigger_context` 的读面形状。
 *
 * 这是后端落库的 actor 侧上下文（`source` / `correlationId` /
 * `parentExecutionId` 在独立列，不在本对象内）。全部字段可空：内部 tool
 * binder 在缺少会话上下文时如实留空，前端不得据此伪造主体。
 */
export type ExecutionTriggerContext = NonNullable<
  components['schemas']['TaskExecutionResponseDto']['triggerContext']
> & {
  actorType?: string;
  actorId?: string | number | null;
  actorLabel?: string | null;
  principalId?: number | null;
  apiKeyId?: number | null;
  agentSessionId?: string | null;
  client?: string | null;
};

/**
 * P1-1：任务列表行内联的最近一次真实执行摘要。类型直接派生自生成 schema
 * `TaskLastExecutionSummaryDto`（不另建手写 interface，避免 web-type-drift 棘轮）。
 * duration 单位毫秒，与执行行 duration 同口径；startTime 可能为空（排队中），
 * createdAt 作为相对时间兜底。
 */
export type TaskLastExecution = components['schemas']['TaskLastExecutionSummaryDto'];

export interface TaskExecution {
  id: string;
  taskId: string;
  taskName: string;
  status: TaskExecutionStatus;
  triggerType: string;
  /**
   * ADR-048（S0-c）：触发来源事实源。null = ADR-048 迁移前的存量行，读面按
   * `triggerSource ?? triggerType` 回退；不要把它当必填字段。
   */
  triggerSource?: ExecutionTriggerSource | null;
  /** ADR-048：结构化触发者上下文；null = 存量行或未采集。 */
  triggerContext?: ExecutionTriggerContext | null;
  /** ADR-048：贯穿一次业务请求的关联 id（服务端生成/继承）；null = 存量行。 */
  correlationId?: string | null;
  /** ADR-048：直接因果父执行 id（依赖扇出等）；无父为 null。 */
  parentExecutionId?: string | null;
  executorAddress?: string | null;
  /**
   * ADR-017 阶段 3（决策 §7 读面富化）：派发到的执行器**行身份**
   * （`executors.id`）。阶段 3 起 pull 允许同址多行并存（ADR-017 §5），
   * `executorAddress` 已不能唯一指代一行——解析执行器**可读名**必须优先用它
   * （`useExecutorNames` 的口径），地址仅在缺失时回落。存量行（迁移 0055 前
   * 派发）为 null。
   */
  executorId?: string | null;
  /**
   * correctness #3（2026-12-02）：广播执行扇出的目标执行器行 id 集合。
   * 广播行没有单一 `executorAddress`（N 台同时在跑），stale sweep 的活性判定
   * 与产物上传鉴权都按本集合逐个比对；存量广播行与单播行为 null。
   *
   * ⚠️ **仅详情/报告端点填充**（`GET /tasks/:id/executions/:execId`、
   * `GET .../report`）。列表端点（`GET /tasks/:id/executions`、
   * `GET /tasks/executions/all`、`stats.recentExecutions`）走 PERF-03 读投影，
   * 该列已在 `EXECUTION_LIST_EXCLUDED_COLUMNS` 里被排除——jsonb 最多 1000 个
   * uuid ≈ 37 KB/行，一页 100 行 ≈ 3.7 MB，列表页从不渲染它。列表消费方必须按
   * 「可能 undefined」处理；需要目标集合请取详情。
   *
   * 为什么不给列表另立一个不含该字段的类型：本类型同时服务列表与详情，拆成
   * `Omit<TaskExecution, 'broadcastTargetIds'>` 只会把「可选」变成「不可读」，
   * 而 20+ 处既有夹具/组件都按本类型书写，收益与改动面不成比例。真正的保证在
   * 服务端——列表读投影连 SQL 都不选这一列，响应里该键**不出现**；字段本身
   * optional，列表侧也确实无人填充它（全仓读取该列的只有 admin-api 的服务端
   * 实体读路径 `readBroadcastTargetIds`）。将来列表若要展示目标集合，应走详情
   * 端点或单列窄读面，而不是在列表行里复活整列。
   */
  broadcastTargetIds?: string[] | null;
  startTime?: string;
  endTime?: string;
  duration?: number;
  params?: Record<string, unknown> | null;
  logs?: string;
  errorMessage?: string;
  /** R115-C2 / migration 1790000000465: structured cancellation attribution. */
  cancelledBy?: string | null;
  cancelReason?:
    | 'user_cancel'
    | 'admin_kill'
    | 'timeout'
    | 'budget_exceeded'
    | 'supervisor_cancel'
    | null;
  cancelReasonDetail?: string | null;
  failureReason?: string | null;
  /** 非零/非空退出码（后端终态回调入库；null=旧数据未采集） */
  exitCode?: number | null;
  aiAnalysis?: string;
  retryCount?: number;
  /** 该执行由哪个 Agent 会话触发（Agent 触发路径可空；存量行恒 null） */
  agentSessionId?: string | null;
  taskVersion?: string | null;
  /** OBS-01: W3C trace-id（admin OTEL_ENABLED=true 时落库；null=未追踪） */
  traceId?: string | null;
  /**
   * S8：本行是**为可见性而合成**的（`synthetic=true`）还是真实尝试。
   * 例：上游任务失败时，为「因上游坏而没跑」的下游补的那条 `cancelled` 行——
   * 从未运行过，排障动作与 COVER_EARLY 覆盖的 `cancelled` **完全相反**
   * （见 pages/failure-runbook.ts）。后端 getExecution 原样返回该列；旧数据恒 false。
   */
  synthetic?: boolean;
  /**
   * FEAT-22 配套观测：派发时刻解析的应用包/版本（仅 zip 渠道；null=git/glue
   * 渠道或旧数据）。任务恒跑应用「当前上传版本」，命中部署设备时按方案 B
   * 跑该设备部署行记录的当版——本字段是「这次执行到底跑的哪版」的事实源。
   */
  resolvedPackageUrl?: string | null;
  resolvedPackageVersion?: string | null;
  /**
   * 执行结果 jsonb 自由列（后端 task_executions.result）。python_task_multiversion
   * 起，失败执行会写入结构化解释器留痕 `{ interpreter: {requested, resolved,
   * reason, detail, pool} }`（CONTRACT §3.3）。
   *
   * 类型刻意保持 `unknown` 而非结构化接口：该列**无 schema 约束**，且历史执行
   * 记录里可能是 null/{}/旧结构/被人工订正过的脏值。结构化读取与逐层判类型由
   * pages/interpreter-context.ts 的 extractInterpreterContext 独占负责（防御式），
   * 页面只消费它的归一结果——这样"多一层形状认知"不会散落到调用点。
   * 后端 DTO 可能尚未回传该列：整个字段可缺省，消费方必须容忍 undefined。
   */
  result?: unknown;
  // WEB-TYPE-FIELD-DRIFT 收缩：执行读面字段逐项从 TaskExecutionResponseDto 派生，
  // optional 只表达「旧响应可能缺席」，类型语义仍由生成 schema 单一持有。
  artifacts?: components['schemas']['TaskExecutionResponseDto']['artifacts'];
  attemptSeq?: components['schemas']['TaskExecutionResponseDto']['attemptSeq'];
  claimedAt?: components['schemas']['TaskExecutionResponseDto']['claimedAt'];
  claimedAttemptSeq?: components['schemas']['TaskExecutionResponseDto']['claimedAttemptSeq'];
  depsFiredAt?: components['schemas']['TaskExecutionResponseDto']['depsFiredAt'];
  executeMode?: components['schemas']['TaskExecutionResponseDto']['executeMode'];
  isBroadcast?: components['schemas']['TaskExecutionResponseDto']['isBroadcast'];
  logObjectKey?: components['schemas']['TaskExecutionResponseDto']['logObjectKey'];
  logStorage?: components['schemas']['TaskExecutionResponseDto']['logStorage'];
  mutexGroupId?: components['schemas']['TaskExecutionResponseDto']['mutexGroupId'];
  retryKind?: components['schemas']['TaskExecutionResponseDto']['retryKind'];
  retryUserCount?: components['schemas']['TaskExecutionResponseDto']['retryUserCount'];
  task?: components['schemas']['TaskExecutionResponseDto']['task'];
  version?: components['schemas']['TaskExecutionResponseDto']['version'];
  createdAt: string;
}

export interface TaskVersion {
  id: string;
  taskId: string;
  version: string;
  gitCommit?: string | null;
  snapshot: Record<string, unknown>;
  createdBy?: string | null;
  description?: string | null;
  createdAt: string;
}

export interface VersionDiff {
  [key: string]: { old: unknown; new: unknown };
}

/**
 * GET /tasks/:id/stats 响应（FIX-5.1 统计口径收口）。
 *
 * - successRate / succeeded / failed / totalRuns：**全量**口径（后端 GROUP BY）。
 *   failed = FAILED + TIMEOUT（killed/cancelled 是人工/调度动作，不计入失败率）。
 * - recentSuccessRate：近 20 次窗口口径（字段名即窗口标注，趋势参考）。
 * - recentExecutions：近 20 次读投影（列表投影 − result 大对象列）。
 */
export interface TaskStats {
  recentExecutions: TaskExecution[];
  successRate: number;
  succeeded: number;
  failed: number;
  recentSuccessRate: number;
  avgDuration: number;
  totalRuns: number;
}

/**
 * `GET /tasks/executions/export` 的过滤参数（**逐字**对齐后端
 * `ExportExecutionsQueryDto`，见
 * `apps/admin-api/src/modules/task/dto/execution-query.dto.ts`）。
 *
 * 刻意**没有** `page` / `pageSize`：导出是"一次带走整个结果集"，后端 DTO 也
 * 没有这两个字段（挂上它们会被全局 `forbidNonWhitelisted` 判 400）。把缺省做成
 * 类型层面的事实，比在文档里写一句"别传分页"更难被绕过。
 *
 * 命名陷阱：`startTime` / `endTime` 过滤的是**创建时间**（`createdAt`）范围，
 * 不是 `startTime` 列——与列表端点同源（后端口径一致，见 DTO 注释）。
 * 同理页面上的「任务名搜索」映射到 `taskName`（后端对它做模糊匹配），
 * 「执行器筛选」映射到 `executorAddress`（模糊匹配），不是 `executorId`。
 */
export interface ExecutionExportFilters {
  status?: string;
  /** 任务 id 精确过滤（页面当前不提供，保留给调用方） */
  taskId?: string;
  /** 任务名模糊匹配 —— 对应页面上的「搜索任务名」输入框 */
  taskName?: string;
  /** 执行器地址模糊匹配 —— 对应页面上的「执行器地址」输入框 */
  executorAddress?: string;
  /** createdAt >= 该 ISO 8601 时刻 */
  startTime?: string;
  /** createdAt <= 该 ISO 8601 时刻 */
  endTime?: string;
  /** P1-2：所属项目过滤（"default" = 未分配 + 默认项目；省略 = 全部项目）。 */
  projectId?: string;
  /** P2-2：任务运行时等值过滤（经任务关联派生，tasks.runtime；python/node/shell）。 */
  runtime?: string;
  /** P2-2：执行行记录的触发方式精确匹配（task_executions.triggerType，自由 varchar）。 */
  triggerType?: string;
  /** 行数上限（安全阀，不是分页）；只能调小，后端硬顶 50000 */
  limit?: number;
}

export interface PageResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages?: number;
  /**
   * keyset（游标）分页的「下一页」游标；`null` = 已到末页。
   *
   * **这个键可能根本不存在**：仅当请求带 `cursor` 参数时后端才走 keyset 分支
   * 并追加该键；不带 `cursor` 的 OFFSET 分支响应与加游标分页之前**逐字节一致**
   * （连这个键都没有，见 `PaginatedExecutionListDto.nextCursor` 的
   * `@ApiPropertyOptional` 说明）。
   *
   * 故类型是 `?:` 而不是 `| null`——`undefined`（键缺失 = 走的 OFFSET 路径）
   * 与 `null`（keyset 路径且已翻完）是**两种不同语义**，读侧必须分开处理，
   * 不能用 `?? null` 糊成一团。游标本身**不透明**，禁止前端解析。
   */
  nextCursor?: string | null;
}

export type TaskListParams = {
  page?: number;
  pageSize?: number;
  /**
   * 通用关键字检索（name OR description）。任务列表页搜索框用这个——
   * 占位符承诺的是「搜索任务名、描述」，而 `name` 只搜任务名。
   */
  q?: string;
  /** 只按任务名模糊匹配（向后兼容通道：CLI `-k` / MCP list_tasks 在用）。 */
  name?: string;
  status?: string;
  triggerType?: string;
  /**
   * P2-18（生产审查）：按最近一次执行结果筛任务（后端 GET /tasks 新增 lastStatus
   * 查询参数，@IsEnum(ExecutionStatus)：pending/running/waiting/success/failed/
   * timeout/killed/cancelled）。生成文件 api-types.ts 的 query 类型尚无该字段，
   * 待 openapi 重导出后并入生成类型。
   */
  lastStatus?: string;
  /**
   * P1-2：按所属项目过滤。`"default"` 命中未分配 + 默认项目两类任务；
   * 省略 = 全部项目。后端 GET /tasks 已支持（list-tasks-query.dto.ts）。
   */
  projectId?: string;
  /**
   * §2.1 keyset（游标）分页令牌——**三态**，且三态必须在状态层就分开：
   *
   *   · `undefined`（键缺省）→ 请求里**没有** `cursor` 这个键 → 后端走既有
   *     OFFSET 分支，响应与加游标分页之前逐字节相同（连 `nextCursor` 都
   *     不出现）。这是「稳定翻页」开关关闭时的零风险路径。
   *   · `''`（空串）→ `?cursor=` → 后端 keyset 分支的**起点**。
   *   · 非空串 → keyset 的中途页。
   *
   * ⚠️ 绝不能写 `if (cursor)` 或 `cursor ?? ''` 归一：前者把空串当"没传"，
   * keyset 起点永远进不去（页面表现为"开了开关但一直停在第 1 页"，且不报错）；
   * 后者把 OFFSET 路径也变成 keyset 路径，"旧路径逐字节不变"当场破功。
   *
   * 游标**不透明**：前端只搬运，不解析、不截断、不重新编码。
   *
   * 与 `lastStatus` / `sortBy` 互斥（后端 `assertCursorCompatibleWithQuery`
   * 直接 400 VALIDATION_FAILED）：调用方必须自己保证不同时发这两组参数，
   * 见 TaskListPage 的「稳定翻页 ⇒ 禁用最近执行筛选」。
   */
  cursor?: string;
  runtime?: string;
  applicationId?: string;
  /** F-10: 逗号分隔的投影字段白名单（如 'id,name'）。 */
  fields?: string;
};

/** GET /tasks 的后端 pageSize 上限（PaginationDto.@Max(100)）。 */
export const TASK_LIST_PAGE_SIZE = 100;

/**
 * R22/task-89（P3）：任务列表的单次请求超时。
 *
 * 全局 `client` 的 30s 超时 + 传输层「网络层失败重试 1 次」⇒ 无响应场景最坏
 * 30s + 1s + 30s ≈ 61s 骨架屏。列表读面是首屏关键路径，用户会把「等 61s」
 * 误读成页面卡死。10s 对一页 ≤100 条的任务摘要足够；保留传输层重试，弱网
 * 下的成功率不降（最坏 10s + 1s + 10s ≈ 21s）。
 */
export const TASK_LIST_TIMEOUT_MS = 10_000;

/**
 * R-10/F-10（DEEP_REVIEW 0ef3bbe）: listAll 分页并发度。从 6 降到 3——
 * 千级任务时 6 并发 = 请求风暴；3 并发在 DAG/依赖下拉场景下仍可接受，
 * 且配合 React Query staleTime=60s 会话内只拉一次。后续如后端增加
 * 轻量端点 ?fields=id,name 可进一步降本。
 */
export const TASK_LIST_PAGE_CONCURRENCY = 3;

/**
 * listAll 分页拉取的安全页数上限（页大小 TASK_LIST_PAGE_SIZE=100 → 2000 条）。
 *
 * 第四轮审计收敛：此前 100_000 页（≈千万级任务）形同虚设——真到那个量级，
 * 全量拉取要发几十万个请求早已拖垮浏览器，DAG/依赖下拉也根本渲染不动。
 * 20 页与 usersApi.listAll 的 maxPages=20 默认值同口径。
 *
 * 达上限时**抛错而非静默截断**（调用方如 TaskDependencyGraph 的
 * useAllTasksForDag 走错误路径渲染错误态，不会画出缺边 DAG），
 * 并 console.warn 留诊断痕迹（见 listAllTasks）。
 *
 * 后端闭包/全量轻量端点（一次请求返回全量 id+name+dependencies）属未来项，
 * 落地后此护栏可整体移除。仅防 total 畸形的守卫，不影响正常大列表的
 * 常规分页读取。
 */
export const TASK_LIST_MAX_PAGES = 20;

/**
 * U2: GET /tasks/:id/executions/:execId/logs 响应形状
 * （task.service.ts getExecutionLogs：按行分页，limit 后端上限 2000）。
 */
export type ExecutionLogsPage = components['schemas']['ExecutionLogsPageResponseDto'] & {
  /**
   * R284-LOGPURGE-01：日志是否**已被保留期清理**（日志行留 logRetention.days，
   * 默认 30 天；执行行留 90 天 ⇒ 31~90 天前的执行详情日志区是空的）。
   *
   * 三态，**不可互相替代**（R278 的 null≠0 纪律）：
   *   · `true`  = 已按策略清理（配 logsPurgedAt 给出截止时刻）；
   *   · `false` = 日志为空/存在，但不是清理造成的（**真没输出**）；
   *   · `null`/`undefined` = **未知**（旧后端、保留期不可读、请求失败）。
   * 消费方必须把「未知」渲染成第三种文案，不许并入上面任一种。
   *
   * 为什么这两个字段**手写在交叉类型里**而不是直接等生成物：本轮硬约束
   * 是不跑 `gen:api-types`（生成链由主会话统一收），而后端 DTO 已先行带上
   * 它们 ⇒ 生成物要下一轮才追平。派生 + 局部叠加让类型**现在**就可用，
   * 且不伪造合同（生成物一旦追平，这两个字段与生成侧逐字相同，无需改动）。
   */
  logsPurged?: boolean | null;
  /** 清理截止时刻（ISO）；仅 `logsPurged === true` 时非 null。 */
  logsPurgedAt?: string | null;
};

/**
 * `GET /tasks` 的请求配置——**游标三态的唯一落点**。
 *
 * ## 为什么需要一个专门的装配函数，而不是把 params 原样交给 axios
 *
 * `cursor` 是**三态**的，而"这个键存不存在"在后端是有语义的：
 *   · 键不出现 → 既有 OFFSET 分支（响应逐字节不变）；
 *   · `cursor=` → keyset 起点；
 *   · `cursor=<令牌>` → keyset 中途页。
 *
 * 若把 `params` 原样交给 axios，"`undefined` 的键会被整个丢掉"就成了
 * **库的序列化细节**，而不是我们这边的保证：升个 axios 小版本、或某天换成
 * 别的 HTTP 层，旧路径就可能悄悄变成 `?cursor=undefined`（后端会把它当非法
 * 游标 400）。所以：`cursor === undefined` 时在这里把键**显式构造掉**，
 * 非 `undefined`（含空串）时原样保留。这是"关闭开关时请求里没有 cursor 键"
 * 的**代码保证**，不押在库行为上。
 *
 * 其余参数照旧整体透传——本次改动对它们零影响。
 */
function taskListRequestConfig(params: TaskListParams | undefined, signal?: AbortSignal) {
  const normalized: TaskListParams | undefined = params
    ? withExplicitCursor(params)
    : params;
  const config = { params: normalized, timeout: TASK_LIST_TIMEOUT_MS };
  return signal ? { ...config, signal } : config;
}

/**
 * 按三态规则产出一个新的参数对象。
 *
 * 用 `{ ...rest }` 解构而不是 `delete`：`delete` 会改写调用方传进来的对象
 * （TanStack 的 queryKey/params 是同一个引用，被就地改掉会让缓存键与实际
 * 请求漂移——那是比 undefined 序列化更难查的一类缺陷）。
 */
function withExplicitCursor(params: TaskListParams): TaskListParams {
  const { cursor, ...rest } = params;
  // 注意判据是 `undefined` 本身，**不是** truthy：空串必须保留。
  return cursor === undefined ? rest : { ...rest, cursor };
}

function invalidTaskListResponse(reason: string): Error {
  return new Error(
    i18n.t('taskList.invalidResponse', { reason }),
  );
}

/**
 * R22/task-89（P2）：单页分页信封的运行时形状校验。
 *
 * `client` 只把 JSON body 原样返回，TS 的 `as Promise<PageResult<T>>` 是纯
 * 编译期断言——后端契约漂移/网关改包成 `{}`、`null` 或非 JSON 时，读侧
 * `data?.items ?? []` 会把「读坏了」误读成「真的没有任务」。这里在 API 层
 * 就抛错，页面走既有 StateError，绝不返回假空列表。
 *
 * 只校验不变量（items 数组、total 非负整数）；page/pageSize 的严格一致性
 * 仍由 `listAllTasks` 的 `validateTaskListPage` 负责。
 */
function assertTaskPageShape<T>(result: unknown, page: number): asserts result is PageResult<T> {
  if (
    !result ||
    typeof result !== 'object' ||
    Array.isArray(result) ||
    !Array.isArray((result as { items?: unknown }).items)
  ) {
    throw invalidTaskListResponse(i18n.t('taskList.itemsNotArray', { page }));
  }
  const total = (result as { total?: unknown }).total;
  if (typeof total !== 'number' || !Number.isInteger(total) || total < 0) {
    throw invalidTaskListResponse(i18n.t('taskList.totalNotNumber', { page }));
  }
}

function throwIfTaskListAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  throw signal.reason ?? new Error(i18n.t('taskList.requestCancelled'));
}

function validateTaskListPage(
  result: PageResult<Task>,
  expectedPage: number,
  expectedTotal: number,
  expectedTotalPages: number,
): void {
  if (!result || !Array.isArray(result.items)) {
    throw invalidTaskListResponse(i18n.t('taskList.pageMissingItems', { page: expectedPage }));
  }
  if (result.page !== expectedPage) {
    throw invalidTaskListResponse(
      i18n.t('taskList.pageMismatch', { expected: expectedPage, actual: String(result.page) }),
    );
  }
  if (result.pageSize !== TASK_LIST_PAGE_SIZE) {
    throw invalidTaskListResponse(
      i18n.t('taskList.pageSizeMismatch', { page: expectedPage, actual: String(result.pageSize), expected: TASK_LIST_PAGE_SIZE }),
    );
  }
  if (result.total !== expectedTotal) {
    throw invalidTaskListResponse(
      i18n.t('taskList.pageTotalMismatch', { page: expectedPage, actual: String(result.total), expected: expectedTotal }),
    );
  }
  if (result.totalPages !== undefined && result.totalPages !== expectedTotalPages) {
    throw invalidTaskListResponse(
      i18n.t('taskList.pageTotalPagesMismatch', { page: expectedPage, actual: String(result.totalPages), expected: expectedTotalPages }),
    );
  }
  if (result.items.length > TASK_LIST_PAGE_SIZE) {
    throw invalidTaskListResponse(
      i18n.t('taskList.pageOverPageSize', { page: expectedPage, count: result.items.length }),
    );
  }
}

/**
 * Fetch the complete task list without exceeding the backend page-size cap.
 * Every response is checked before aggregation so a changing or malformed
 * paginated response cannot silently produce a partial task list.
 */
async function listAllTasks(
  params: Omit<TaskListParams, 'page' | 'pageSize'> = {},
  signal?: AbortSignal,
): Promise<PageResult<Task>> {
  throwIfTaskListAborted(signal);
  // F-10（DEEP_REVIEW 0ef3bbe）: 依赖下拉/DAG 等轻量消费方只需 id+name——
  // 默认注入 ?fields=id,name 走后端投影白名单，跳过 params/secrets/glueSource
  // 等重量列。调用方可显式传 params.fields 覆盖（如需更多列）。
  //
  // PERF-02（本轮体验审查）: 这里的 `{ fields: 'id,name', ...params }` 本意是
  // 「调用方可覆盖」，但 TaskDependencyGraph 的消费方**没有**传 fields，于是
  // 投影把 `dependencies` 一并裁掉——而 dag-layout.ts:58 的边集完全依赖该
  // 字段，undefined 直接 `continue`，导致图边恒为空、永远渲染「该任务没有
  // 依赖其他任务」。这是 F-10 性能修复引入的**静默功能损坏**：单元测试 mock
  // 掉了 tasksApi.listAll 并自行造 dependencies 字段，绕过了 API 层，所以全绿。
  //
  // 修法：默认投影保持 'id,name'（F-10 的收益不变），DAG 消费方显式传
  // `fields: 'id,name,dependencies'`——见 useAllTasksForDag。
  const paramsWithProjection = { fields: 'id,name', ...params };
  const first = await tasksApi.list(
    { ...paramsWithProjection, page: 1, pageSize: TASK_LIST_PAGE_SIZE },
    signal,
  );
  throwIfTaskListAborted(signal);
  if (!Number.isInteger(first.total) || first.total < 0) {
    throw invalidTaskListResponse(i18n.t('taskList.firstTotalInvalid', { total: String(first.total) }));
  }
  const expectedTotalPages = Math.ceil(first.total / TASK_LIST_PAGE_SIZE);
  if (expectedTotalPages > TASK_LIST_MAX_PAGES) {
    // 第四轮审计：达上限**抛错而非静默截断**——DAG（useAllTasksForDag）走
    // 错误路径渲染错误态，绝不画缺边图；console.warn 留诊断痕迹，线上排障
    // 不必复现即可在 DevTools 看到护栏触发。诊断文案复用与抛错同一条
    // i18n 消息（单一事实源，i18n 守卫不认裸中文模板串）。
    console.warn(
      `[tasks.listAll] ${i18n.t('taskList.tooManyPages', { total: first.total, pages: expectedTotalPages, max: TASK_LIST_MAX_PAGES })}`,
    );
    throw invalidTaskListResponse(
      i18n.t('taskList.tooManyPages', { total: first.total, pages: expectedTotalPages, max: TASK_LIST_MAX_PAGES }),
    );
  }
  if (
    first.totalPages !== undefined &&
    (!Number.isInteger(first.totalPages) || first.totalPages !== expectedTotalPages)
  ) {
    throw invalidTaskListResponse(
      i18n.t('taskList.totalPagesMismatch', { total: first.total, expected: expectedTotalPages, actual: String(first.totalPages) }),
    );
  }
  validateTaskListPage(first, 1, first.total, expectedTotalPages);

  if (expectedTotalPages === 0) {
    if (first.items.length !== 0) {
      throw invalidTaskListResponse(i18n.t('taskList.totalZeroButItems'));
    }
    return { ...first, items: [], page: 1, pageSize: TASK_LIST_PAGE_SIZE, totalPages: 0 };
  }

  const pages: PageResult<Task>[] = [];
  let nextPage = 2;
  while (nextPage <= expectedTotalPages) {
    throwIfTaskListAborted(signal);
    const batchPages = Array.from(
      { length: Math.min(TASK_LIST_PAGE_CONCURRENCY, expectedTotalPages - nextPage + 1) },
      (_, index) => nextPage + index,
    );
    const batch = await Promise.all(
      batchPages.map((page) => {
        throwIfTaskListAborted(signal);
        return tasksApi.list(
          {
            ...paramsWithProjection,
            page,
            pageSize: TASK_LIST_PAGE_SIZE,
          },
          signal,
        );
      }),
    );
    throwIfTaskListAborted(signal);
    pages.push(...batch);
    nextPage += batchPages.length;
  }
  const allPages = [first, ...pages];
  allPages.slice(1).forEach((page, index) => {
    const expectedPage = index + 2;
    validateTaskListPage(page, expectedPage, first.total, expectedTotalPages);
  });

  const expectedItemsOnPage = (page: number) =>
    page < expectedTotalPages
      ? TASK_LIST_PAGE_SIZE
      : first.total - TASK_LIST_PAGE_SIZE * (expectedTotalPages - 1);
  allPages.forEach((page, index) => {
    const expectedPage = index + 1;
    if (page.items.length !== expectedItemsOnPage(expectedPage)) {
      throw invalidTaskListResponse(
        i18n.t('taskList.pageItemCountMismatch', { page: expectedPage, expected: expectedItemsOnPage(expectedPage), actual: page.items.length }),
      );
    }
  });

  const items = allPages.flatMap((page) => page.items);
  const ids = new Set<string>();
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || item.id.length === 0) {
      throw invalidTaskListResponse(i18n.t('taskList.itemMissingId'));
    }
    if (ids.has(item.id)) {
      throw invalidTaskListResponse(i18n.t('taskList.itemDuplicated', { id: item.id }));
    }
    ids.add(item.id);
  }
  if (items.length !== first.total) {
    throw invalidTaskListResponse(
      i18n.t('taskList.aggregateCountMismatch', { expected: first.total, actual: items.length }),
    );
  }

  return {
    ...first,
    items,
    page: 1,
    pageSize: TASK_LIST_PAGE_SIZE,
    totalPages: expectedTotalPages,
  };
}

/**
 * E-1（F-5 收口）：任务定义导出 —— `Content-Disposition` 与文件名安全化。
 *
 * ## 这个端点的三个「不是默认形态」之处
 *
 * ① **不经全局信封**：后端 `task.controller.ts#exportDefinition` 用 `@Res()`
 *    library mode 直写附件，响应体就是 JSON 文件本身（没有 `{code,data}`）。
 *    ⇒ 必须 `responseType: 'blob'`，否则 axios 按文本/JSON 处理，这一步就已经错了。
 * ② **响应头是文件名的唯一权威来源**：后端 `buildExportFilename` 用任务名
 *    slug 化（非法字符折叠为 `-`、截 60 字符）后写进
 *    `Content-Disposition: attachment; filename="task-<slug>.json"`。
 *    前端自己拼名字与它**不可能**逐字一致（slug 规则在后端）。
 * ③ **取不到头时必须回落**：跨域未 expose、代理改写都会让头丢失——此时用
 *    `<task.name>-<timestamp>.json`，且**剔除路径分隔符与非法字符**：名字里
 *    一个 `/` 会被浏览器当成子目录（或被静默丢弃），`\`、换行同理是坏名字。
 */

/** 响应头读取：兼容 `AxiosHeaders`（`.get()`）与普通对象两种形态。 */
function readResponseHeader(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined;
  const rec = headers as Record<string, unknown> & { get?: (n: string) => unknown };
  const value = typeof rec.get === 'function' ? rec.get(name) : rec[name];
  return typeof value === 'string' && value ? value : undefined;
}

/**
 * `Content-Disposition` → filename。
 *
 * 按 RFC 6266 两级回退：先 `filename*=UTF-8''<pct-encoded>`（扩展参数，
 * 非 ASCII 名的正确编码），再 `filename="..."`（引号形态）/ `filename=...`。
 * 前者 percent-decoding 失败时不中断——**头畸形不该让下载失败**，落回普通参数。
 */
export function filenameFromContentDisposition(header: string | undefined | null): string | null {
  if (!header) return null;
  const extended = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(header);
  if (extended) {
    try {
      return decodeURIComponent(extended[2].trim());
    } catch {
      // percent-encoding 非法：继续看普通 filename= 参数
    }
  }
  const quoted = /filename\s*=\s*"([^"]*)"/i.exec(header);
  if (quoted) return quoted[1];
  const bare = /filename\s*=\s*([^;]+)/i.exec(header);
  return bare ? bare[1].trim() : null;
}

/**
 * 文件名安全化：路径分隔符 → `-`，控制字符（含换行）与 Windows 保留字符剔除。
 * 结果为空串表示「这个名字不可用」，由调用方回落（绝不返回 `null` 以外的哨兵）。
 *
 * 控制字符按**码点**剔除而不是写进正则：`[\u0000-\u001f]` 会被 eslint 的
 * `no-control-regex` 判红（该规则是对的——控制字符字面量在正则里几乎总是
 * 意图不明）。这里是**唯一**需要它们的地方，按码点过滤意图更直白。
 */
export function sanitizeExportFilename(raw: string | null | undefined): string {
  if (!raw) return '';
  const withoutControls = Array.from(raw)
    .filter((ch) => ch.codePointAt(0)! >= 0x20 && ch.codePointAt(0)! !== 0x7f)
    .join('');
  return withoutControls
    .replace(/[\\/]/g, '-')
    .replace(/[<>:"|?*]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 120)
    .trim();
}

/**
 * 导出文件名：响应头优先，取不到回落 `<task.name>-<timestamp>.json`。
 *
 * `now` 可注入（纯函数、可单测）；时间戳用 `_` 与 `-` 分隔——文件名里不许有
 * `:`（Windows 保留）与 `.`（会与扩展名混淆）。
 */
export function resolveExportFilename(
  contentDisposition: string | null | undefined,
  taskName: string | undefined,
  now: Date = new Date(),
): string {
  const fromHeader = sanitizeExportFilename(filenameFromContentDisposition(contentDisposition));
  if (fromHeader) return fromHeader;
  const stamp = now.toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '-');
  // 任务名本身可能已带 `.json` 尾巴（用户手起的名）：去掉再拼，避免 `a.json-<ts>.json`
  const base = sanitizeExportFilename(taskName ?? '').replace(/\.json$/i, '') || 'task';
  return `${base}-${stamp}.json`;
}

/**
 * 任务写接口（create / update）跳过 client.ts 的全局错误 toast：错误提示由
 * 调用方自己承担——`useTaskFormSubmit` 的 catch 会 `message.error(getErrMsg(...))`
 * （409 另有专门分支），`TaskListPage` 克隆的 catch 走 `showApiError`。否则
 * 一次 400/409 会被拦截器与页面 catch 各弹一条。
 *
 * 注意：client.ts 对带 `skipGlobalToast` 的请求**仍会**打 `__toastedByClient`
 * 标（用于抑制页面 `showApiError` 兜底），但本接口实际没有弹过全局 toast：
 * 该标记会让克隆路径静默丢提示、也会让 `useTaskFormSubmit` 的 409 分支直接
 * return。因此在 API 层撤掉该标记，把唯一的提示权交还调用方。
 */
const TASK_WRITE_REQUEST_CONFIG = { skipGlobalToast: true } as const;

async function taskWrite<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (err: unknown) {
    if (err !== null && typeof err === 'object') {
      delete (err as Record<string, unknown>).__toastedByClient;
    }
    throw err;
  }
}

export const tasksApi = {
  list: async (params?: TaskListParams, signal?: AbortSignal): Promise<PageResult<Task>> => {
    const result: unknown = await client.get('/tasks', taskListRequestConfig(params, signal));
    assertTaskPageShape<Task>(result, params?.page ?? 1);
    return result;
  },
  listAll: listAllTasks,
  get: (id: string, signal?: AbortSignal) =>
    signal
      ? client.get(`/tasks/${id}`, { signal }) as Promise<Task>
      : client.get(`/tasks/${id}`) as Promise<Task>,
  create: (data: components["schemas"]["CreateTaskDto"]) =>
    taskWrite(
      client.post('/tasks', data, TASK_WRITE_REQUEST_CONFIG) as Promise<Task>,
    ),
  /**
   * P1-5：导入任务定义（`POST /tasks/import`）。
   *
   * 后端契约（不可在前端假装超出）：**单条**定义创建；名称冲突由后端自动追加
   * ` (imported)` 后缀、**绝不覆盖**既有任务；无 dry-run、无批量跳过/覆盖选项；
   * 新任务初始为暂停状态。响应 `{ taskId, name, warnings }`，warnings 始终含
   * 「重新配置密钥」提示。
   */
  importDefinition: (data: components["schemas"]["ImportTaskDto"]) =>
    client.post('/tasks/import', data) as Promise<
      components["schemas"]["TaskImportResultDto"]
    >,
  update: (id: string, data: components["schemas"]["UpdateTaskDto"]) =>
    taskWrite(
      client.patch(`/tasks/${id}`, data, TASK_WRITE_REQUEST_CONFIG) as Promise<Task>,
    ),
  delete: (id: string) => client.delete(`/tasks/${id}`),
  /**
   * E-1（F-5 收口）：**导出任务定义**（`GET /tasks/:id/export`）→ 触发浏览器保存。
   *
   * 读面操作：权限与 `GET /tasks/:id` 一致（类级 `JwtAuthGuard`，无 `@Roles`），
   * 故调用方**不需要**管理员门控。导出的载荷可被 `POST /tasks/import` 原样接受，
   * 但本切片只做「导出」单入口（导入需要读本地文件，控制台没有对应场景）。
   *
   * ## 为什么 `responseType: 'blob'`
   *
   * 见上方 `resolveExportFilename` 的头注：该端点用 `@Res()` 直写附件、**绕过全局
   * 信封**。若按默认 json 解析，axios 的 `transformResponse` 会尝试 `JSON.parse`，
   * 拿到的是「被解析过的对象」而不是可下载的原字节——文件名与字节都错。
   *
   * ## 为什么用 `transformResponse` 偷头
   *
   * 共享 `client` 的响应拦截器把 `AxiosResponse` 拆成 `res.data` 返回（信封解包），
   * **响应头在那一层就丢了**；而文件名只存在于 `Content-Disposition`。per-request
   * 的 `transformResponse` 是拦截器之前**唯一**还能看到响应头的钩子，故在这里
   * 把 `content-disposition` 读进闭包变量，再把 `data`（Blob）原样交回。
   *
   * 浏览器在 objectURL 下载下**不读** `Content-Disposition`（既有注释口径，见
   * `exportExecutions` / api/audit.ts）——所以头里的名字必须由本层取出来写进
   * `<a download>`，否则后端 slug 化的名字永远不会生效。
   */
  exportDefinition: async (id: string, taskName?: string): Promise<string> => {
    let contentDisposition: string | undefined;
    const blob = await client.get<Blob>(`/tasks/${id}/export`, {
      responseType: 'blob',
      transformResponse: [
        (data: Blob, headers: unknown) => {
          contentDisposition = readResponseHeader(headers, 'content-disposition');
          return data;
        },
      ],
    });
    const filename = resolveExportFilename(contentDisposition, taskName);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    return filename;
  },
  // 技术债 A 组（2026-10-01）·按原版本重放：version = 任务版本号 N（对应
  // 快照 v<N>），仅重跑确认 Modal 勾选「按原版本重放」时携带；不传时与
  // 既有载荷完全一致（行为不变）。
  //
  // A6b（`docs/OPEN-DECISIONS.md:18`）·提前触发并消耗下一个 cron 计划点：
  // 第 4 参 `options.consumeNextFirePoint === true` 才往 body 里加
  // `consumeNextFirePoint: true`。**未传 / 传 false ⇒ body 逐字节同改动前**
  // （不出现该键）：后端按 `dto.consumeNextFirePoint === true` 分支，缺键与
  // false 同义，但「缺键」才是产品写死的「行为逐字节不变」判据，故在**这一层**
  // 保证键不出现，而不是把 false 发出去让后端忽略。与 version 可共存（同一
  // body 对象，互不覆盖）。
  trigger: (
    id: string,
    params?: Record<string, unknown>,
    version?: number,
    options?: { consumeNextFirePoint?: boolean },
  ) => {
    const body: Record<string, unknown> = version != null ? { params, version } : { params };
    if (options?.consumeNextFirePoint === true) body.consumeNextFirePoint = true;
    return client.post(`/tasks/${id}/trigger`, body);
  },
  executions: async (
    id: string,
    p?: { page?: number; pageSize?: number; status?: string },
    signal?: AbortSignal,
  ): Promise<PageResult<TaskExecution>> => {
    const result: unknown = await (signal
      ? client.get(`/tasks/${id}/executions`, { params: p, signal })
      : client.get(`/tasks/${id}/executions`, { params: p }));
    assertTaskPageShape<TaskExecution>(result, p?.page ?? 1);
    return result;
  },
  // F-29（DEEP_REVIEW 0ef3bbe）：原 executionsWithStatus 与上方 executions 逐字节相同
  // （同 GET /tasks/:id/executions），已删除；唯一调用方 queries.ts useExecutionRetryChain
  // 改用 executions 传 status/page/pageSize。
  execution: (taskId: string, execId: string, signal?: AbortSignal) =>
    signal
      ? client.get(`/tasks/${taskId}/executions/${execId}`, { signal }) as Promise<TaskExecution>
      : client.get(`/tasks/${taskId}/executions/${execId}`) as Promise<TaskExecution>,
  rollback: (id: string, gitCommit: string, params?: Record<string, unknown>) =>
    client.post(`/tasks/${id}/rollback`, { gitCommit, params }),
  rollbackToVersion: (taskId: string, versionId: string) =>
    client.post(`/tasks/${taskId}/versions/${versionId}/rollback`) as Promise<Task>,
  compareVersions: (taskId: string, versionId1: string, versionId2: string) =>
    client.get(`/tasks/${taskId}/versions/${versionId1}/compare/${versionId2}`) as Promise<VersionDiff>,
  versions: (id: string) =>
    client.get(`/tasks/${id}/versions`) as Promise<TaskVersion[]>,
  // 后端 pause/resume 返回保存后的 Task 实体（task.service.ts），并非 {success,message} 包装
  pause: (id: string) =>
    client.post(`/tasks/${id}/pause`) as Promise<Task>,
  resume: (id: string) =>
    client.post(`/tasks/${id}/resume`) as Promise<Task>,
  // 批量端点**不是**全成功/全失败语义：后端 task.controller.ts 用
  // Promise.all(...catch(err => ({ id, error: err.message }))) 把每项失败
  // 吸收进 payload，整体仍返回 HTTP 200（见 batch/trigger、pause、resume、
  // delete 四处）。因此返回类型必须暴露 per-item error，调用方才能区分
  // 「20 项全成」与「20 项里 7 项被拒」。此前声明为隐式 void，UI 无条件弹
  // 成功提示，属静默的部分失败。
  /**
   * POST /api/tasks/dag/trigger-roots —— 只触发子图内零前驱的根节点。
   * 服务层注入 `_dagRunId`；非根节点由根执行终态经依赖扇出自动触发。
   */
  triggerDagRoots: (
    taskIds: string[],
    params?: Record<string, unknown>,
  ) =>
    client.post('/tasks/dag/trigger-roots', {
      taskIds,
      ...(params ? { params } : {}),
    }) as Promise<TriggerDagRootsResult>,
  batchTrigger: (taskIds: string[]) =>
    client.post('/tasks/batch/trigger', { taskIds }) as Promise<BatchItemResult[]>,
  batchPause: (taskIds: string[]) =>
    client.post('/tasks/batch/pause', { taskIds }) as Promise<BatchItemResult[]>,
  batchResume: (taskIds: string[]) =>
    client.post('/tasks/batch/resume', { taskIds }) as Promise<BatchItemResult[]>,
  batchDelete: (taskIds: string[]) =>
    client.post('/tasks/batch/delete', { taskIds }) as Promise<BatchItemResult[]>,
  // FIX-5.1（统计口径收口）：后端以 GROUP BY 给出全量计数——successRate/
  // succeeded/failed 全量口径（failed = FAILED + TIMEOUT），近窗成功率另给
  // recentSuccessRate。前端不再用 totalRuns×(1−rate) 派生失败数。
  stats: (id: string, signal?: AbortSignal): Promise<TaskStats> =>
    signal
      ? client.get(`/tasks/${id}/stats`, { signal }) as Promise<TaskStats>
      : client.get(`/tasks/${id}/stats`) as Promise<TaskStats>,
  updateGlue: (id: string, source: string, language?: string) =>
    client.put(`/tasks/${id}/glue`, { source, language }),
  /**
   * GET /tasks/executions/all —— 全局执行记录（OFFSET / keyset 双路径）。
   *
   * `cursor` 的三态语义（**不许混成一个**）：
   *   · `undefined`（或键不存在）→ 请求里**没有** `cursor` 参数 → 后端走**原
   *     OFFSET 路径**，响应逐字节不变（连 `nextCursor` 键都不出现）；
   *   · `''`（空串）→ 序列化成 `cursor=` → 后端识别为「keyset 起点」，从最新
   *     一行开始翻（响应含 `nextCursor`）；注意空串**不是** falsy 判断能兜住的
   *     ——`if (cursor)` 会把 `''` 当成「没传」，正好踩掉起点语义；
   *   · 非空串 → 上一页响应的 `nextCursor`，**当作不透明令牌原样回传**，禁止
   *     解析；非法游标后端返回 400（VALIDATION_FAILED），不会静默退回第一页。
   *
   * 第 ① 条不依赖 axios 的序列化细节：下面显式把 `undefined` 的 cursor 键删掉
   * （并断言删除可用），使"不带参数"成为本函数自己的保证，而非某个库版本的
   * 未成文行为——旧路径逐字节不变是硬要求，不该押在别人身上。
   */
  allExecutions: async (
    params?: { page?: number; pageSize?: number; status?: string; taskId?: string; taskName?: string; startTime?: string; endTime?: string; executorAddress?: string; projectId?: string; runtime?: string; triggerType?: string; cursor?: string },
    signal?: AbortSignal,
  ): Promise<PageResult<TaskExecution>> => {
    // 显式归一：三态里的第 ① 态落在这里，二/三态（含空串）原样透传。
    // 注意判据是 `=== undefined` 而不是 `!params.cursor`——后者会把空串一起删掉。
    let query = params;
    if (query && query.cursor === undefined) {
      const { cursor: _omit, ...rest } = query;
      void _omit;
      query = rest;
    }
    const result: unknown = await (signal
      ? client.get('/tasks/executions/all', { params: query, signal })
      : client.get('/tasks/executions/all', { params: query }));
    assertTaskPageShape<TaskExecution>(result, query?.page ?? 1);
    return result;
  },
  /**
   * GET /tasks/executions/export —— **全量**执行记录 CSV（后端 4cc26327，真流式）。
   *
   * 与 `allExecutions` 的关系：**过滤器同源**（status/taskId/taskName/
   * executorAddress/startTime/endTime/projectId/runtime/triggerType，后端由
   * `applyAllExecutionFilters` 保证两条路径的谓词逐字相同），但**不共享分页语义**——导出是"把整个结果集带走"，
   * 没有第 N 页。
   *
   * ## 为什么用 axios blob + objectURL 而不是 `<a href>`
   *
   * 本端点挂在 `JwtAuthGuard` 之后且 JWT **只从 Authorization 头提取**，`<a>`
   * 直链带不了鉴权头，必然 401。与 `api/executor-packages.ts#download`、
   * `api/audit.ts#exportAuditCsv` 同一写法（先例已存在，不另造一套）。
   *
   * ## 为什么显式白名单装配 params，而不是 spread 调用方对象
   *
   * 后端 `ExportExecutionsQueryDto` **刻意没有** page/pageSize（传了会被全局
   * `forbidNonWhitelisted` 判 400——静默忽略分页参数正是 API-07 记录的那类
   * 缺陷）。把"请求里不可能出现分页参数"做成**本函数自己的保证**，而不是
   * 押在"调用方不会传"上：逐字段白名单让任何多余键在源头就进不来。
   */
  exportExecutions: async (filters?: ExecutionExportFilters): Promise<void> => {
    const params: Record<string, string | number> = {};
    if (filters) {
      if (filters.status) params.status = filters.status;
      if (filters.taskId) params.taskId = filters.taskId;
      if (filters.taskName) params.taskName = filters.taskName;
      if (filters.executorAddress) params.executorAddress = filters.executorAddress;
      if (filters.startTime) params.startTime = filters.startTime;
      if (filters.endTime) params.endTime = filters.endTime;
      if (filters.projectId) params.projectId = filters.projectId;
      if (filters.runtime) params.runtime = filters.runtime;
      if (filters.triggerType) params.triggerType = filters.triggerType;
      if (typeof filters.limit === 'number') params.limit = filters.limit;
    }
    const blob = await client.get<Blob>('/tasks/executions/export', {
      params,
      responseType: 'blob',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    // 文件名带导出日期便于归档（后端响应头给的是固定 task-executions.csv，
    // 浏览器在 objectURL 下载下不读 Content-Disposition，故由本层决定）。
    a.download = `task-executions-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
  killExecution: (taskId: string, execId: string) =>
    client.post(`/tasks/${taskId}/executions/${execId}/kill`) as Promise<{ success: boolean; message: string }>,
  analyzeExecution: (taskId: string, execId: string) =>
    client.post(`/tasks/${taskId}/executions/${execId}/analyze`) as Promise<{ aiAnalysis: string }>,
  /** U2: 分页拉取持久化日志行（截断兜底"加载完整日志"用），limit 后端上限 2000。
   * OBS-03: level（ERROR/WARN/INFO/DEBUG）为服务端过滤——过滤模式下 fromLine
   * 语义是"过滤后序列的偏移量"（后端 skip/OFFSET，行号游标失效），totalLines
   * 为过滤后计数，客户端翻页循环契约不变（offset += lines.length）。 */
  executionLogs: (
    taskId: string,
    execId: string,
    params?: { fromLine?: number; limit?: number; level?: string },
  ) =>
    client.get(`/tasks/${taskId}/executions/${execId}/logs`, { params }) as Promise<ExecutionLogsPage>,
  schedulerStats: (signal?: AbortSignal) =>
    signal
      ? client.get('/tasks/scheduler/stats', { signal }) as Promise<{ healthy: boolean; activeTimers: number; activeCronTasks: number; runningTaskCount: number; totalScheduledTasks: number; uptime: number }>
      : client.get('/tasks/scheduler/stats') as Promise<{ healthy: boolean; activeTimers: number; activeCronTasks: number; runningTaskCount: number; totalScheduledTasks: number; uptime: number }>,
  // ── FEAT-21: 任务 webhook 管理（secret 永不回传；enable/rotate 一次性回显明文）──
  webhookStatus: (id: string, signal?: AbortSignal) =>
    signal
      ? client.get(`/tasks/${id}/webhook`, { signal }) as Promise<TaskWebhookStatus>
      : client.get(`/tasks/${id}/webhook`) as Promise<TaskWebhookStatus>,
  webhookEnable: (id: string) =>
    client.post(`/tasks/${id}/webhook/enable`) as Promise<TaskWebhookSecretIssued>,
  webhookRotate: (id: string) =>
    client.post(`/tasks/${id}/webhook/rotate`) as Promise<TaskWebhookSecretIssued>,
  webhookDisable: (id: string) =>
    client.post(`/tasks/${id}/webhook/disable`) as Promise<{ enabled: false }>,
};
