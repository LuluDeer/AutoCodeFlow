# 任务全生命周期（创建 → 调度/触发 → 派发 → 执行 → 回调 → 终态 → 事件/通知）

> 所属: docs/atlas/04-flows · 最后核对: 2026-12-04 · 对应代码: apps/admin-api/src/modules/task、apps/admin-api/src/modules/scheduler、apps/admin-api/src/modules/executor、apps/executor-node/src

## 全链路时序图

```text
 用户/CI          admin-api                       PostgreSQL         BullMQ/Redis       Executor            通知/订阅方
   │                 │                                │                  │                  │                   │
   │──POST /api/tasks────────────────▶ task.service.create ──────────▶ tasks + task_versions(快照)│                  │
   │                 │  (task.service.ts create() / saveVersion())       │                  │                   │
   │  ├─ 触发源 A: POST /api/tasks/:id/trigger (task.controller.ts, NF-01 双凭据面)
   │  ├─ 触发源 B: cron/fixed_rate → scheduler.enqueue (scheduler.service.ts, Leader 独占)
   │  ├─ 触发源 C: 依赖扇出 triggerDependentTasks (task.service.ts；成功边 + 声明 runOnUpstreamFailure 的失败边)
   │                 │──事务建 PENDING TaskExecution ─▶ task_executions │                  │                   │
   │                 │──queue.add("execute",{executionId},            ─▶ task-queue          │                   │
   │                 │   attempts/backoff±20%/priority) (task.service.ts 触发段)          │                   │
   │                 │        入队失败 → 补偿行置 FAILED (P1, task.service.ts 补偿段)          │                   │
   │                 │                                │                  ▼                  │                   │
   │                 │  TaskProcessor.handle (task.processor.ts)         │ 原子 claim:                      │
   │                 │──UPDATE ... SET running WHERE status IN (pending,failed) (task.processor.ts claim 段)│
   │                 │──ExecutorService.dispatch (executor.service.ts):过滤链→评分→条件 UPDATE 占坑│
   │                 │──POST http://<addr>/api/execute {executionId,task,params} ─▶ routes/execute.ts    │
   │                 │◀── 200 {status:'accepted',executionId}            │ 同步段校验+登记                 │
   │                 │                                │                  │  prepareExecution(routes/execute.ts):
   │                 │                                │                  │  git clone → manifest → glue     │
   │                 │                                │                  │  → npm install → buildChildEnv   │
   │                 │                                │                  │  runProcess spawn（execute-process-run.ts，超时树杀）│
   │                 │◀──POST /api/executions/callback (批量≤100, HMAC/执行器 token)──────────┤                 │
   │                 │  handleCallback (task.service.ts)             │ winner 条件 UPDATE(status IN open)│
   │                 │──storeLogLines(DB/S3) + releaseExecutorSlot + triggerDependentTasks │                  │
   │                 │──emitTerminalEvent ──────────────────────────────────────────────────────────────▶ DomainEventBus
   │                 │                                │                  │                  │    ├─ notification.ExecutionEventsListener
   │                 │                                │                  │                  │    └─ event-subscriptions.OutboundEventDispatcher
```

## 分步代码锚点

| 步骤 | 代码锚点 | 要点 |
|---|---|---|
| 创建任务 | `apps/admin-api/src/modules/task/task.service.ts` `create()` | 任务初始 paused；secrets 经 `SecretsCryptoService` 加密（`enc:v1:`） |
| 版本快照 | `task.service.ts` `saveVersion()`（create/update/rollback 均调） | `task_versions` 存 config 快照，回滚据此重建 |
| 手动触发 | `task.controller.ts` `:id/trigger` → `task.service.ts` `trigger()` | JWT 用户或 `task:trigger` API Key（审计动作 `task.trigger_api`） |
| 调度触发 | `scheduler.service.ts` `enqueue()`；`reload()`、`checkMisfires()` | Leader 门控；触发去重锁 `task:trigger:<taskId>`；维护窗口跳过 |
| 入队 | `task.service.ts` 触发段与 `scheduler.enqueue`：`queue.add("execute", {executionId}, {attempts, backoff: exponential ±20% 抖动, priority})` | 队列 `task-queue` 双模块注册（`task.module.ts`、`scheduler.module.ts`） |
| 消费与 claim | `task.processor.ts` `@Processor("task-queue", {concurrency:5})`；claim 条件 UPDATE | 条件 UPDATE `status IN (pending,failed)`；RUNNING 不可 claim（CONSISTENCY-01 防双派发） |
| 派发选址 | `executor.service.ts` `dispatch()`（pinning → appName → group → tags AND → affinity OR → antiAffinity → runtime） | 候选池 cap 500；评分 `executor-score.util.ts`（负载50%+CPU25%+内存25%+长任务惩罚10%） |
| 占坑 | `executor.service.ts` `dispatch()` 内条件 UPDATE `runningTaskCount+1 WHERE status='online' AND runningTaskCount < maxConcurrentTasks` | 失败回滚 `GREATEST(runningTaskCount-1,0)` 换下一候选；广播 `dispatchBroadcast` 不占坑 |
| 执行器领取 | `apps/executor-node/src/routes/execute.ts`（同步段：容量 Atomics 预检 429 / 重复领取 400 / git SSRF 校验） | 2xx+`{status:'accepted'}` 才算派发成功 |
| 载体解析与依赖 | `apps/executor-node/src/routes/execute.ts` `prepareExecution()` | git 裸仓缓存 → manifest 合并 → glue 落盘 → `npm install --prefix .node_modules/<taskId>`（300s 超时） |
| 执行 | `apps/executor-node/src/routes/execute-process-run.ts` `runProcess()`；env 白名单 `apps/executor-node/src/env-whitelist.ts`（SEC-01） | 注入 `AUTOFLOW_CALLBACK_TOKEN`（v1 HMAC）、`AUTOFLOW_ADMIN_API_URL` 等；超时 `killProcessTree` |
| 回调 | `execution-callback.controller.ts` `callback()` → `task.service.ts` `handleCallback()` | 详见 [execution-callback](execution-callback.md) |
| 终态落库 | `handleCallback` winner 条件 UPDATE（`status IN (pending,running)`，RETURNING executorAddress） | SUCCESS 只能由回调写入；worker finally 用同款守卫写派发失败终态 |
| 事件发布 | `task.service.ts` `publishTerminalEventForDispatch` / `emitTerminalEvent` | 常量 `src/common/events/domain-events.ts`：`execution.completed` / `execution.failed` / `execution.killed` |
| 通知 | `notification/execution-events.listener.ts` `onExecutionFailed` 订阅 failed/killed | 详见 [notification-flow](notification-flow.md) |

## 互斥排队态 waiting（MUTEX-01，迁移 1790000000044）

任务所属应用挂了**互斥组**、且候选设备上的组占用已达 `maxConcurrentPerDevice` 时，执行不进 RUNNING，而是落到 `waiting`：

- **不是终态**，也不进任何 stale sweep 回收桶（PENDING/RUNNING 两桶按 status 精确过滤）——排队多久都不会被误杀；无排队超时，人工 kill/取消经 A1 终态门照常可用（waiting 在 `OPEN_EXECUTION_STATUSES` 内）。
- **不烧 BullMQ 重试预算**：processor 命中互斥阻塞时把执行置 `waiting` 并正常结束 job（不 rethrow）；15s leader cron 扫描待唤醒执行，作为**全新 job** 重新入队。
- `task.timeout` 从真正开跑（`startTime`）起算，排队时间不计。
- 占用从执行行推导（`status='running'` + `executorAddress` + `mutexGroupId`），占坑事务内用 executors 行锁串行化，终态跃迁自动释放——没有第二计数器可泄露。

## 依赖扇出与上游数据契约（G6）

上游终态 → 下游是否被自动触发、以及下游拿到什么数据，全部由「依赖边 + 两个开关」决定（实现：`task.service.ts` `triggerDependentTasks`、`injectUpstreamContext`）：

| 维度 | 事实 | 锚点 |
|---|---|---|
| 扇出入口 | `handleCallback` winner 分支在终态落定后调用；**5 个终态**（`success` + `failed`/`timeout`/`killed`/`cancelled`）都进这个入口 | `task.service.ts` `handleCallback` winner 分支 |
| 默认语义 | 上游 **SUCCESS** 才扇出（无 `runOnUpstreamFailure` 的下游在失败终态下不进候选集） | `task.service.ts` `triggerDependentTasks` 默认分支 |
| 失败边开关 | `tasks.runOnUpstreamFailure`（boolean，默认 false，迁移 `1790000000079`）：true 时上游**失败终态**也触发本任务（补偿/清理链） | `entities/task.entity.ts`；`create-task.dto.ts`；`task-response.dto.ts` |
| 依赖闸门 | **全部**依赖的最新一次执行须 SUCCESS；该下游开启失败边时，失败终态也算满足（可与 SUCCESS 混合） | `dependency-gate.util.ts` `areDependenciesSatisfied`（`acceptFailure` 选项） |
| 调度补偿闸 | misfire 补偿入队前用同一个纯函数，口径永不与扇出漂移 | `scheduler.service.ts` `checkMisfiresBody` |
| 去重 | 短窗 CAS：两个上游几乎同时终态时只有一个赢家真触发 | `dependency-claim.util.ts` `claimDependencyTriggers` |
| 哨兵查询门 | 仅当本批下游有人声明哨兵时才读上游执行行；无声明 = 零新增查询 | `task.service.ts` 扇出批读段 |
| 上下文形状 | `{executionId, status, result, errorMessage, failureReason, startTime, endTime, duration, executorAddress, exitCode}`（大字段 logs 不进扇出路径） | `injectUpstreamContext` 构造的 upstreamCtx |
| 三种语法 | `$upstream`（本次触发我的那一个上游）/ `$upstream.<dot-path>` / **`$upstream("别名")` / `$upstream("别名").<dot-path>`** | `injectUpstreamContext` 内别名正则 |
| 别名从哪来 | 本任务 `dependencies` 映射的**键**（契约 `Record<显示名快照, 上游任务id>`——value 才是任务 id，key 就是别名；无独立 alias 字段） | `dependency-map.constraint.ts` |
| 未知别名 | 解析为 `null`（显式缺失；不保留哨兵字符串、不报错） | `injectUpstreamContext` 别名缺失分支 |
| 多上游 | 每个别名独立解析：本次触发的那一个 → 用**该执行行**；其它依赖 → 各自最新执行（批量 IN，单次上限 `MAX_DEPENDENCY_EXECUTION_SCAN=500` 行，**无**按依赖定向兜底） | `triggerDependentTasks` 批读段 |
| 体积闸 | 注入后 params > `TASK_PARAMS_MAX_BYTES`(65536) → 放弃注入、按默认 params 触发（warn，不阻断扇出） | `params-size.util.ts`；`triggerDependentTasks` 体积判断 |
| 注入结果 | 命中即深拷贝替换（数组/嵌套对象内的字符串都替换）；未命中 → 返回原引用（零变化） | `injectUpstreamContext` 替换段 |

下游 params 写法（`dependencies` = `{"build": "<上游任务id>", "publish": "<上游任务id>"}`）：

```json
{
  "artifact": "$upstream(\"build\").result.artifactUrl",
  "buildStatus": "$upstream(\"build\").status",
  "logTail": "$upstream.result.logTail"
}
```

失败边触发时，`$upstream` 拿到的是**那条失败执行行**（`status=failed`，`errorMessage`/`failureReason`/`exitCode` 有值，`result` 可能为 null）——下游据此分支补偿。手工/API/webhook 触发（无上游执行行）时：别名哨兵 → `null`，legacy `$upstream` → 保留原字符串。

> 逐条跳过条件（依赖未满足 / claim 被抢 / `blockStrategy=discard` 409 / 体积超限 / 执行行读不到）与 API 字段级说明见 [API 参考 · 依赖扇出与上游数据契约（G6）](../../api-reference.md)。

## 失败分支与自愈

- **派发失败重试**：`task.processor.ts` 按消息正则分类 `timeout/executor_offline/package_fetch_failed/script_error/unknown` → 抛回 BullMQ 按 attempts 退避重试；`failureReason=timeout` 抛 `UnrecoverableError`（执行器可能仍在跑，禁止二次派发）；`task.retryableErrors` 非空时按 allow-list 过滤。
- **入队失败**：Redis 挂 → PENDING 行已提交，`trigger` 的 catch 补偿置 FAILED（P1，`task.service.ts` 触发补偿段）。
- **worker 终态保存失败**：事务回滚后走 REPAIR-01 独立事务重放同款条件 UPDATE（`task.processor.ts` finally）。
- **kill**：`POST /api/tasks/:id/executions/:execId/kill`（`task.controller.ts` kill 端点）→ `task.service.ts` `killExecution` 条件 UPDATE + `emitKilledEvent` → `executor.service.ts` `notifyExecutorKill` best-effort 树杀；回调永远无法覆盖 KILLED（handleCallback open 状态守卫排除）。
- **stale 回收**：`scheduler.service.ts` `recoverStaleExecutions()`（每 10 分钟）——RUNNING 超 `max(2×timeout,60s)` 判 stale，活性探测（心跳 `runningExecutionIds` 含该 id 则跳过，绝对兜底 `max(6×timeout,30min)`）；超时桶置 TIMEOUT、worker 崩溃型置 STALE_RECOVERED，再按预算 `scheduleRetryAfterRecovery`（`executor.service.ts`）重入队。
- **回调迟到**：执行器在线且心跳声称仍在跑 → stale sweep 本轮跳过，等真实回调（winner 语义天然幂等）。
- **失败边扇出（G6）**：`runOnUpstreamFailure=true` 的下游在上游进入失败终态（`failed`/`timeout`/`killed`/`cancelled`）时**也会被扇出**；未声明的下游仍是「失败不触发」（默认语义未变）。扇出后仍过依赖闸门，且**全部**依赖的最新执行都须是 SUCCESS 或失败终态——失败边不等于无视依赖。上游上下文注入与成功边同一条路径，下游可用 `$upstream.status` / `$upstream.errorMessage` 分支补偿，详见上节「依赖扇出与上游数据契约（G6）」。

## 相关配置项（环境变量）

| 变量 | 默认 | 作用 | 出处 |
|---|---|---|---|
| `EXECUTOR_HEARTBEAT_INTERVAL` / `_TIMEOUT_MULTIPLIER` | 30000 / 3 | 心跳节奏与 stale-offline 判定 | `apps/admin-api/src/config/configuration.ts` |
| `THROTTLE_CALLBACK_LIMIT` / `_TTL` | 60 / 60000 | 回调限流（per IP） | `execution-callback.controller.ts` 限流段 |
| `SSE_MAX_STREAMS_PER_EXECUTION` / `_GLOBAL` | 4 / 64 | 日志流并发闸门 | `configuration.ts` SSE 段 |
| `LOG_STORAGE_DRIVER` | `db` | `s3` 时日志写 gzip 对象 | `configuration.ts` 日志存储段 |
| `LOG_RETENTION_DAYS` | 30 | 日志行保留期（每日 03:30 清理） | `configuration.ts` 保留期段 |
| `STALE_RECOVERY_RETRY_ENABLED` | true | stale sweep 重试兑现开关 | `scheduler.service.ts` 常量 |

## 常见改动场景

- **改 claim/终态守卫条件**：`task.processor.ts` claim 段与 `handleCallback` 两处 `status IN (...)` 必须同步评估——放宽 RUNNING 可 claim 会复活双派发。
- **新增失败分类**：`ExecutionFailureReason` 枚举 + processor 分类正则 + 回调路径 `inferFailureReason` 两处。
- **改派发过滤链**：`dispatch` 与 `dispatchBroadcast` 是两份实现（executor.md 已标注），需同步修改。
- **调整重试语义**：BullMQ 侧（processor）与 stale sweep 侧（scheduler/executor 的 `scheduleRetryAfterRecovery`）是两条恢复路径。

## 相关文档

- [executors 实体](../03-data/entities/executor.md) · [task-execution 实体](../03-data/entities/task-execution.md) · [task 实体](../03-data/entities/task.md)
- [task 模块](../01-apps/admin-api/modules/task.md) · [scheduler 模块](../01-apps/admin-api/modules/scheduler.md) · [executor 模块](../01-apps/admin-api/modules/executor.md)
- [执行器协议契约](../01-apps/executor-contract.md) · [executor-node 执行管线](../01-apps/executor-node/execution-pipeline.md)
- [回调上报](execution-callback.md) · [通知链路](notification-flow.md) · [安全模型](security-model.md)
