# executor 模块 — 执行器注册 / 心跳 / 派发 / 身份

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-04 · 对应代码: apps/admin-api/src/modules/executor

## 职责

执行器机群的管理面与派发面：注册（含 per-executor token 签发）、心跳采集、在线状态维护（stale offline / 优雅停机）、任务派发选址（过滤 + 负载评分 + 容量占坑）、token 轮换与校验、安装命令下发。是 admin-api 与三种执行器之间的信任锚点。

## 目录结构与关键文件

```text
modules/executor/                      39 个 .ts（不含 dto/entities 内的文件）
├── executor.module.ts (115)           装配；export ExecutorService（task/scheduler/artifacts 共用）
├── executor.controller.ts (1905)      @Controller("executors") 全部路由
├── executor.service.ts (9221)         核心服务（register / heartbeat / dispatch / token / 维护）
├── executor-pull.service.ts (773)     ARCH-32 pull 模式派发队列（NAT 内执行器主动取件）
├── token-cache-sync.service.ts (170)  ARCH-31 §3.7 令牌缓存的跨实例驱逐广播
├── executor-binding.service.ts (132)  执行器-用户绑定
├── executor-binding.guard.ts (445)    绑定关系守卫
├── install-script.content.ts          install.sh 单一事实源（与仓库根 scripts/install.sh 互为拷贝）
├── entities/                          executor / executor-user-binding / executor-metrics-history
└── dto/                               注册、心跳、派发的入参出参
```

### 按面拆出的协作者（2026-12-04 核对）

`executor.service.ts` 九千行里，有六块被拆成**同一个 owner** 的协作者——边界是「一件事的判定与执行不许跨文件」，不是按行数切的：

| 文件 | 行数 | 面 |
|---|---|---|
| `executor-credentials.collaborator.ts` | 606 | 凭据：签发 / 轮换 / epoch / 校验（T1-B1b） |
| `executor-heartbeat-report.collaborator.ts` | 466 | 心跳上报值的校验、采纳与 patch 投影（T1-B3c） |
| `executor-register-report.collaborator.ts` | 303 | 注册上报的身份字段与能力采纳 |
| `executor-dispatch-ranking.collaborator.ts` | 261 | 派发候选排序（负载分 + 部署归属分区） |
| `executor-dispatch-slot.collaborator.ts` | 265 | 占坑与补偿（派发槽位面的唯一 owner，T1-B3b） |
| `executor-dispatch-payload.collaborator.ts` | 222 | 派发载荷组装与参数键裁剪 |
| `executor-heartbeat-restart.collaborator.ts` | 166 | 心跳判活与重启判定（只判，不做） |
| `executor-maintenance.collaborator.ts` | 173 | 保留期清理的纯逻辑（`@Cron` 与 leaderGate 不在此） |
| `executor-maintenance.types.ts` | 17 | 维护协作者的最小依赖类型（避免循环 import） |

### 纯 util 索引（零 IO、有界）

`executor-score.util.ts`（CORE-05 加权评分）、`executor-scoring.util.ts`（预计时长索引）、`executor-address-conflict.util.ts`（ARCH-34 地址冲突时序）、`executor-deployment-affinity.util.ts`（ARCH-35 部署归属分区）、`deployed-apps.util.ts`、`executor-fingerprint.util.ts`（ARCH-36 指纹校验与漂移）、`executor-config-fingerprint.util.ts`、`executor-register-validate.util.ts`、`executor-runtime-config.util.ts`、`executor-removal-impact.util.ts`、`executor-filters.util.ts`、`heartbeat-count.util.ts`、`interpreter-match.util.ts`（402 行，解释器/运行时匹配）、`protocol-compat.util.ts`、`version-compare.util.ts`、`token-epoch-derivation.util.ts`、`token-issue-serializer.util.ts`、`dispatch-task-payload.util.ts`、`dispatch-params-keys.util.ts`、`dispatch-rejection.util.ts`、`dispatch-decision-log.schema.ts`、`executor-constants.ts`。

上述 util 均为**纯内存、零 IO、有界**的观测/决策辅助，状态放在 `ExecutorService` 的**实例字段**
（Nest provider 单例）而非模块级单例——模块级可变状态会跨测试文件泄漏（仓库已有
`__resetTruncationWarnStateForTest` 的前科）。

## 路由（controller 前缀 `executors`，实际路径 `/api/executors`）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/register` | `@Public()` | 注册/重注册；同一 (address,startupId) 幂等，同进程重注册不轮换 token |
| POST | `/heartbeat` | `@Public()`（处理器内 `validateTokenByAddress`） | 指标 + `runningExecutionIds`/`deadLetterCount`/热更新 `maxConcurrentTasks` |
| POST | `/token` | `@Public()` | 机器凭据签发/校验通道 |
| POST | `/offline` | `@Public()` | 优雅停机下线（emit `executor.offline`） |
| GET | `/` `/groups` `/tags` | JWT | 列表与去重集合 |
| GET | `/install-cmd` | `@Roles(ADMIN)` | 生成 `curl …/install.sh \| bash -s -- --api-url … --secret …` |
| GET | `/install.sh` | `@Public()` + 空 `@Roles()` | 下发安装脚本常量 |
| GET | `/artifact/executor-node.tar.gz` | `@Public()` + 共享 token（**仅** `Authorization: Bearer`；`?token=` 需 `EXECUTOR_ARTIFACT_QUERY_TOKEN_COMPAT=true`，默认关） | 内置 node 执行器分发包 |
| PATCH | `/:id`、POST `/:id/reload-config`、`/:id/set-offline`、POST `/:id/rotate-token`、DELETE `/:id` | `@Roles(ADMIN)` | 管理干预 |
| GET | `/:id/executions`、`/:id/metrics` | JWT | 该执行器执行记录与指标 |

## 关键机制

### 派发选址（ExecutorService.dispatch）

```text
task.executorId 非空 ──► pinning：只投该执行器（离线/满载即失败，不回退机群）
否则按序过滤：
  executorAppName 精确匹配 → executorGroup → executorTags（AND 子集，硬性能力）
  → executorAffinityTags（OR，软路由意向）→ executorAntiAffinityTags（排除）
  → capabilities 含 task.runtime（执行器未声明 capabilities 时放行）
候选池 cap 500 → computeExecutorLoadScore 排序（负载 50% + CPU 25% + 内存 25%
  + 长任务惩罚 10%，CORE-05：惩罚项由 tasks.estimatedDurationSec 聚合而来）
→ ARCH-35 P1 部署归属偏好分区（partitionByDeploymentAffinity，开关
  EXECUTOR_PREFER_DEPLOYED 默认 true）：查 app_deployments 中 status='running'
  且命中本任务 applicationId 的行 → 命中的执行器整体前置（组内保持评分序）
  **must 插在排序之后**（排序前分区会被随后的全量 sort 打散）；**不改评分**
  （决策日志的 score 必须始终是真实负载分，否则"为什么选这台"无法回溯）
逐候选原子占坑（QA-05/BUG-22：无版本谓词，容量与在线同条 UPDATE 内复查）：
  UPDATE executors SET runningTaskCount = runningTaskCount + 1
  WHERE id=? AND status='online' AND runningTaskCount < maxConcurrentTasks
命中 → axios POST <address>/api/execute  {executionId, task, params}
       timeout=(task.timeout||300+10)s，Authorization: Bearer 共享 token，
       traceparent 透传（OBS-01），SSRF 守卫 assertSafeExecutorUrl（F-3）
失败 → GREATEST(runningTaskCount-1,0) 回滚占坑后重试下一候选 / 抛错
```

`dispatchBroadcast`（`executeMode=broadcast`）：同样过滤后 `Promise.allSettled` 并行投全体候选（亲和标签把广播收窄为命中子集），不占坑。

### 注册与身份（SEC-03 / N4 / ADR-017 阶段 3）

- `register()`：**先按 `deviceFingerprint` 定位行**（ADR-017 阶段 3 起），`address` 兜底——命中即复用原行并**更新 `address`**（执行器换 IP = 同机换地址，不产生「新设备幽灵行」，部署/执行历史不断裂）。新行走字段白名单 `repo.create`（F-7：绝不透传 caller 数据，防 `id`/`tokenHash`/`status` 注入；未上报指纹落 `legacy:{address}` 兜底键）；重启检测（`restartedAt`/`startupId` 基线变化）→ `failRunningExecutionsAfterRestart` + `runningTaskCount=0`。**冲突分叉**：push 模式同地址不同真实指纹 → 保留先注册者、后到者 **409**；pull 模式同地址允许各自成行（地址只是标签，ADR-017 §4/§5）。
- `registerExecutor()`：注册 + 首次/重启时 `rotateToken()`（`randomBytes(32).hex`，bcrypt cost 12 存 `tokenHash`）；同进程重注册返回 `perExecutorToken=null`（防轮换风暴）；prior 解析与 register 同源（指纹优先）。
- 校验：`validateTokenByAddress(address, token, deviceFingerprint?)`——可选指纹参数使定位**指纹优先**（pull 同址多行命中自己的行、换 IP 注册竞态时心跳仍可认证）；先 bcrypt 比对 `tokenHash`，失败回退共享 token `EXECUTOR_SECRET`（timingSafeEqual）；正结果缓存 60s（负结果不缓存）。共享 token 来源顺序：DB 轮转值 → env。注册响应回显的 `tokenHash` 按 `executor.id` 取（`getCallbackSecretById`）。

#### 身份冲突观测（ARCH-34 / ARCH-36）

两个跟踪器**并存不互替**，且都必须在任何 DB 写入**之前**调用（register 会就地改写被共享行的
`appName`/`capabilities`/`startupId`，而「本次上报是否新增了一个指纹」这个事件只在本刻可见）：

| 跟踪器 | 判据 | 判定结果 | 处置 |
|---|---|---|---|
| `observeAddressConflict`（ARCH-34 P0） | 「**被顶替的**进程生命重新上报」——**不是**「同 address 出现不同 startupId」（后者是正常重启的形状，会致每次重启误报） | 两台机器的进程生命在并存 | ERROR 日志 + 通知，10min 按 `(address,startupId)` 节流 |
| `observeDeviceFingerprint`（ARCH-36 / ADR-017 阶段 2/3） | 同 `address` 出现**第二个不同**指纹 | 两台机器/两份安装共用一行（**直接证据**，不依赖上报节奏） | ERROR 日志 + 通知（载荷列出**全部**并存指纹），10min 按 `(address,fingerprint)` 节流；**阶段 3 起 push 模式在注册面升级为 409 拒绝**（ADR-017 §4） |
| 同上 | 同一指纹上报了一个**新** `address` | 机器换网/换 IP，**正常**（阶段 3 起注册/心跳直接采纳新地址、复用同一行） | 仅 info 日志，**不告警**（否则每次换网都告警＝狼来了） |

- **分工**：ARCH-34 管**进程生命**、不依赖新字段（对未上报 `startupId` 的存量执行器仍有效）；
  ARCH-36 管**安装身份**、判据更硬但要求协议 v3。迁移期两者并存；阶段 3 落地后 ARCH-34 仍保留作
  交叉校验——它覆盖一种指纹判不出的形态（**同机同 kind 同 workDir 的两个实例会共享指纹**）。
- 两者**独立外发、刻意不去重**：一台机器同时命中两条判据会收到两条告警（证据面不同）；运营侧用
  **同一条**处置动作收敛两者——给每台机器唯一的 `EXECUTOR_ADDRESS_PUBLIC`。
- 两者都 **fail-open**：观测/通知的任何失败（含 `notificationService` 缺席、`sendAll` 同步抛错）
  都绝不影响注册/心跳主链。观测设施本身不能成为新的故障源。
- **pull 同址并存的读面注意**：阶段 3 起 `executorAddress` 读面可能对应多行（pull 允许重复），
  按地址取单行（`findByAddress`/`getCallbackSecretByAddress`）会命中任一行——回调密钥回显已改按 id。

#### 读面富化（ADR-017 决策 §7，2026-10-15 落地）

阶段 3 起同址多行并存使「按地址聚合/过滤」的读面不再指代一行。已收敛的面与新口径：

| 面 | 修法 |
|---|---|
| `getExecutorExecutions(id, …)` | 原**接收 id 却按 address 过滤** → 行身份优先，存量行才按地址回落：`executorId = :id OR (executorId IS NULL AND executorAddress = :addr)` |
| `getExecutorMetrics(id)` 7 日统计 | 同款并集（否则成功率/均值被同址另一台污染） |
| `getTerminalStates(address, {executorId})` | 新增可选 `executorId`：控制器把**刚认证出的行身份**传入（解析入口 `findByAddress(address, fingerprint)` 与鉴权同源）；缺省 → 纯地址，行为与引入前一致 |
| `estimatedDurationsByExecutor` | 样本池改为**按行身份归组**（存量行按地址），并通过 `forExecutor(executor)` 取值器交付——两个来源的合并收进方法内，调用方无从只读一支 |

**地址支的 `executorId IS NULL` 守卫是必需的**：否则同址另一台的**新派发**行会被卷进来，退回修复前的错配（该守卫已在多处以注释与测试钉住）。

**刻意不在服务端做 `executorAppName` join**：两个最热的列表端点（`getExecutions`/`getAllExecutions`）受 PERF-03 读投影纪律约束；名字解析统一由前端 `useExecutorNames` hook 完成（id 优先、地址回落、匹配不到返回 null 并如实显示地址），服务端再算一遍会形成第二套机制而必然漂移。

**未做且如实登记**：`executor_metrics_history` 表**只有** `executorAddress`、无行身份列，其 24h 趋势图在同址多行时物理上无法拆分到行——修复需一次迁移（回填同样面对地址→行歧义）。影响面仅限趋势图混画；派发闸门/恢复/槽位均不读该表。

### 心跳与活性

- `markStaleOffline()` `@Cron("*/30 * * * * *")`：`lastHeartbeat` 早于 `EXECUTOR_HEARTBEAT_INTERVAL`(默认 30000ms) × `EXECUTOR_HEARTBEAT_TIMEOUT_MULTIPLIER`(默认 3) 的 ONLINE 行置 OFFLINE，随后逐台 emit `executor.offline` 领域事件 + `notifyExecutorOffline` 通知。
- `detectLostExecutions()` `@Cron("0 */5 * * * *")`：核对执行器本地在跑与 DB RUNNING 的差集。
- `cleanupOfflineExecutors()` 每小时删除 OFFLINE 超 7 天的行。
- 心跳采纳白名单：`maxConcurrentTasks` 仅收 1..10000 整数（E9）、`deadLetterCount` 0..100000（U16）、`runningExecutionIds` 逐项 `^[A-Za-z0-9_-]+$` 且裁剪至 10000（CONSISTENCY-02 / NETOPT-C P2-1）、`reservedSlots` 非负整数且必须 `≤ runningTaskCount`（E-01-RPT：预留是已占槽位的**子集**，越界即拒绝采纳、库内原值不动；**只供展示与告警换算，派发闸门不读**）、`deviceFingerprint` 仅收 64 位小写十六进制（ARCH-36；**缺省/非法一律不动 DB**——否则旧执行器每 30s 的心跳会把已存指纹历史擦成 NULL）。

## 与其他模块的关系

- 依赖 [task](task.md)：Task/TaskExecution 实体读侧 + `SecretsCryptoService`（`forwardRef` 双向环，task 模块 export 加密服务）。
- 被 [task](task.md)（dispatch/kill/日志回填 token）、[scheduler](scheduler.md)（stale sweep 重试兑现）、[artifacts](artifacts.md)（上传凭据校验）、notification（executor 上/下线通知）依赖。
- 发布事件：`executor.offline`（三路翻转点：心跳超时 sweep / 优雅停机 markOffline / 管理台 setOfflineById），被 event-subscriptions / notification 消费。

## 常见改动场景

- 调整派发策略：`dispatch` 过滤链 + `executor-score.util.ts` 权重；注意广播路径 `dispatchBroadcast` 的过滤链需同步修改（两处实现）。
- 新增心跳字段：entity 加列 + 迁移 + heartbeat 白名单采纳函数（范围校验模式照抄 `isAdoptableMaxConcurrentTasks`）。
- 新增执行器自报**身份**类字段（非指标列）：除上面三步外还要定「三态采纳」——**缺省/非法一律不动 DB**（照抄 `interpreters`/`deviceFingerprint`），并想清楚观测点是否必须在 DB 写入**之前**。
- 安装脚本改动：`install-script.content.ts` 与仓库根 `scripts/install.sh` 必须两处同步（有测试守卫做逐字节比对）。

## 近期新增文件（2026-11 ~ 12，本次核对补记）

| 文件 | 行数 | 职责 |
|---|---|---|
| `executor-binding.guard.ts` | 445 | 设备-用户归属守卫（ADMIN 绕过、非属主统一 404） |
| `executor-binding.service.ts` | 132 | executor_user_bindings 读写（source=login\|direct） |
| `dispatch-decision-log.schema.ts` | 215 | 调度决策日志 schema（单一事实源） |
| `dispatch-task-payload.util.ts` | 119 | 派发体 task 字段白名单（A4，防越界字段外泄） |
| `dispatch-rejection.util.ts` | 142 | 派发响应的确定性拒绝判据（R3-ADMIN-WIRE · A3） |
| `dispatch-params-keys.util.ts` | 120 | 派发参数键归一 |
| `executor-config-fingerprint.util.ts` | 56 | 执行器配置指纹（配置漂移检测） |

## 相关文档

- [task](task.md) · [scheduler](scheduler.md) · [executor-package](executor-package.md) · [artifacts](artifacts.md)
- [执行器注册流程](../../../04-flows/executor-registration.md)（规划路径）
- [executor-node](../../executor-node/README.md) / [executor-python](../../executor-python/README.md)（规划路径）
