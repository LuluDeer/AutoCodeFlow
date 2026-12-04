# 执行器 ↔ admin-api 协议契约
> 所属: docs/atlas/01-apps · 最后核对: 2026-10-25 · 对应代码: apps/admin-api/src/modules/executor/executor.controller.ts、apps/admin-api/src/modules/task/execution-callback.controller.ts 与 dto/execution-callback.dto.ts、apps/executor-node/src（admin-client.ts/callback.ts/main.ts/device-identity.ts/deployed-apps.ts/installed-packages.ts）、apps/executor-python（main.py/routers/execute.py/scheduler.py/device_identity.py）

本文是执行器（node/python/desktop 内核）与 admin-api 之间机器接口的**双向核实字段表**：左侧为字段，"发送方/接收方"标注实现位置。全局前缀 `/api`；admin 响应恒为 `{code, message, data}` 信封（执行器侧 `unwrapAdminResponseData` / `_unwrap_envelope` 解包）。

## 1. 注册（执行器 → admin）：POST /api/executors/register

- 鉴权：`@Public()` + 共享引导 token（`Authorization: Bearer`，`verifyExecutorToken`）。执行器侧用**静态 token** 发送（node `postWithStaticToken`；python `get_static_token`——动态 token 会被 401 拒绝）。
- 幂等：同 `(address, startupId)` 重复注册不轮换 token（N4），只按白名单更新元数据。

| 字段 | 类型 | 必填 | 发送方 |
|---|---|---|---|
| `appName` | string | ✅ | node `config.appName` / python `settings.app_name` |
| `address` | string | ✅ | `EXECUTOR_ADDRESS_PUBLIC \|\| EXECUTOR_ADDRESS` |
| `type` | `"node"` / `"python"` / `"universal"` | — | node 侧**由探测结果推导**：有 python 能力 → `universal`，否则 `node`（`reportedExecutorType()`）。python 侧恒 `"python"`。**仅展示用，派发不读此字段** |
| `version` | string（`1.0.0`） | — | 硬编码 |
| `capabilities` | string[] | — | node：探测 `[shell,node,python?]`（python = 系统解释器实跑可用 **或** 自带 uv 可用）；python：`['python','shell']` |
| `runtime` | string[] | — | 仅 node 发送（同 capabilities 探测值） |
| `maxConcurrentTasks` / `maxConcurrent` | number | — | node 发 `maxConcurrent`；python 发 `maxConcurrentTasks` |
| `groupName` / `tags` / `description` | string / string[] | — | node 发 groupName；tags/description 仅 admin Swagger 示例可见，两个执行器均未发送 |
| `restartedAt` / `startupId` | string | — | 进程生命身份（startup-identity.ts / startup_identity.py） |
| `dispatchMode` | `"push"` / `"pull"` | — | ARCH-32 派发模式自报（node：pull 模式经长轮询取件，NAT 内零入站） |
| `deployedApps` | `DeployedAppDto[]?` | — | **协议 v7 起（R3-A）**：设备级应用版本事实（`{appId, version, updatedAt?}` 等），语义与心跳完全一致——缺省 → 不动；`[]` → 设备无已部署应用；非法 → 整字段拒绝。node 侧由 `deployed-apps.ts` 扫描 `apps/<appId>/releases/`（双布局识别）落 TTL 缓存上报；**python 侧恒省略**（事实源缺失，fail-honest 不硬造，见下） |
| `installedPackages` | `InstalledPackageDto[]?` | — | **协议 v7 起（P10）**：设备已安装执行器包清单（`{name, version, …}`）。node 侧事实源为 update-package 路由 checksum 验证通过后落盘的 manifest（`installed-packages.ts` 扫描上报）；**python 侧恒省略**（update-package 路由不存在 → 无事实源） |
| `deviceFingerprint` | string（64 位小写十六进制） | — | **协议 v3 起**：稳定设备身份 `sha256(deviceId + ":" + installSalt)`（node `device-identity.ts` / python `device_identity.py`）。**ADR-017 阶段 3 起是注册/心跳的定位键**——同机换 IP 再注册时中台按指纹命中原行、复用并更新地址（不产生新设备）；采集失败**不发该键**（不是发 null）——admin 侧字段缺省即按 legacy 兜底（`legacy:{address}`），行为与引入前一致。组成与三平台取值见 [ADR-017](../../adr/adr-017-executor-unique-identity.md) |

- 响应 `data`：执行器行（id/appName/address/status/…）+ `perExecutorToken`（新注册/重启时轮换，否则 null）+ `tokenHash`（N26，执行器采纳为回调令牌 HMAC 源）。

## 2. 动态令牌（执行器 → admin）：POST /api/executors/token

- 鉴权：`@Public()` + 共享 token。响应 201：`{ token, tokenHash }`。
- 请求体：`{ address, appName?, startupId? }`（node/python 均带 startupId）。
- 语义：`issueToken()` 按 `(address, startupId)` 幂等——同进程重取返回**当前** token；轮换只发生在首次签发、新 startupId（重启）或存量哈希失配。执行器侧 30 分钟刷新（到期前 5 分钟）、失败 30s 退避（node `middleware/auth.ts`；python `auth.py` 对等实现）。

## 3. 心跳（执行器 → admin）：POST /api/executors/heartbeat

- 鉴权：`@Public()` + per-executor 动态 token 或共享 token（`validateTokenByAddress(address, token, deviceFingerprint?)`——**指纹优先定位**，pull 同址多行/换 IP 竞态下命中自己的行）；无效 401。
- 间隔：默认 30s（admin 侧注释 `EXECUTOR_HEARTBEAT_INTERVAL` 默认 30s = 2 次/分/执行器；连续 3 次未收到判 OFFLINE）。

| 字段 | 类型 | 发送方 |
|---|---|---|
| `address` | string | ✅ 两者 |
| `cpuUsage` / `memUsage` | number | node：os 采样（CPU 500ms 差分）；python：psutil |
| `runningTaskCount` | number | 运行计数（node Atomics / python 锁内计数）。**含 E-01 取件预留**——语义是「已占槽位」，不是「在跑执行」；派发闸门（`selectLeastLoaded` / 容量守卫）只读它 |
| `runningExecutionIds` | string[]（≤10000） | 两者（STALE-01/E1：**必须恒发送**，空数组=空闲；admin 据此做"回调只是迟到"的活性保护）。语义是「在跑执行」，与 `runningTaskCount` 来自**两个不同账本**（node `liveExecutions` Map / python `_live_executions`）。两端同封顶 **MAX_RUNNING_EXECUTION_IDS=10000**（NETOPT-C P2-1；python 侧曾误按 200 截断，注释还谎称 "node parity"——并发 >200 时第 201+ 个在跑执行从本数组消失，失去 stale sweep 活性宽限而被误判 FAILED）；越界截顶会 warn（不静默） |
| `reservedSlots` | number | **协议 v4 起**两者（E-01-RPT）。pull 长轮询「已预留但尚未认领」的槽位数：E-01 让 pull 循环在发起 25s 长轮询**之前**先原子预留一个槽位并计入同一并发账本，故 `runningTaskCount` 诚实包含它，而 `runningExecutionIds` 不含（尚未领取到 id）。空闲 pull 执行器稳态上报「`runningTaskCount=1` + `runningExecutionIds=[]`」——**两个数字都对**，却度量不同的东西；中台据此把「已占槽位」换算为「实际运行 = `runningTaskCount` − `reservedSlots`」用于展示与告警，**派发闸门仍只读 `runningTaskCount`**。**必须恒发送（含 `0`）**；admin 采纳域为非负整数且 `≤ runningTaskCount`（子集约束），越界即拒绝采纳、库内原值不动 |
| `deadLetterCount` | number | 两者（落盘回调死信积压） |
| `maxConcurrentTasks` | number | 仅 node（E9：热更容量随心跳上报，1..10000 校验在 admin service） |
| `diskUsage` / `networkLatency` / `totalTaskCount` / `failedTaskCount` | number | admin DTO 支持但执行器未发送（diskUsage 仅 node `/health` 本地返回） |
| `restartedAt` / `startupId` | string | 两者 |
| `deviceFingerprint` | string（64 位小写十六进制） | **协议 v3 起**两者（ARCH-36 / ADR-017 阶段 2/3）。admin 侧三态采纳：**缺省 / 形态非法一律保留 DB 旧值**（不是置 NULL——否则旧执行器每 30s 的心跳会把已存指纹历史擦光）。**阶段 3 起驱动注册/心跳的定位**（命中即复用原行 + 更新 address），并驱动中台侧的冲突/漂移观测（push 同址异指纹 → 注册 409；pull → 各自成行） |
| `deployedApps` | `DeployedAppDto[]?` | **协议 v7 起（R3）**：设备级应用版本事实，admin 落 `executors.deployedApps`（jsonb）供 releases devices 读面与派发版本跟随切设备事实。三态语义：缺省 → 不动；`[]` → 整替为空；非法 → 整字段拒绝。node 由 `deployed-apps.ts` 扫描 `apps/<appId>/releases/`（5c 双布局：新 `releases/<version>/<deploymentId>/` 两段 + 旧单段并存识别）+ TTL 缓存（心跳 30s 一拍）上报。**python 侧恒省略（2026-10-24 裁定，fail-honest）**：事实源（deploy 路由落盘的 `apps/<appId>/` 目录）在本侧不存在，不带键 = 「未上报」，admin 保留旧值——不硬造 |
| `installedPackages` | `InstalledPackageDto[]?` | **协议 v7 起（P10）**：设备已安装执行器包清单，落 `executors.installedPackages`（jsonb）。node 侧 update-package 路由在 checksum 验证通过后落盘 manifest，`installed-packages.ts` 扫描上报（版本收敛事实源）。**python 侧恒省略**：本侧无 update-package 路由，无事实源（同上裁定） |

- 响应 `data`：心跳后的执行器行 + `tokenHash` 回显（R9/W3：执行器每次心跳采纳，保持回调令牌密钥与 admin 侧轮换同步）。

## 4. 下线通知（执行器 → admin）：POST /api/executors/offline

请求 `{ address }`，鉴权同心跳；响应 `{ success: true }`。优雅停机最后一步调用（node main.ts `notifyOffline` / python main.py `notify_offline`）。

## 5. 任务派发（admin → 执行器）：POST http://<executorAddress>/api/execute

- 调用方：admin `ExecutorService.dispatchExecution / dispatchBroadcast`（HTTP 超时 `(task.timeout || 300) + 10` 秒；`assertSafeExecutorUrl` SSRF 前置）。**pull 模式（ARCH-32）下此通道不使用**：node 执行器 `dispatchMode: 'pull'` 时改为长轮询取件（25s，E-01 先原子预留槽位），两种来源共用 `acceptExecution`。
- 鉴权：`Authorization: Bearer <共享 token>`；`traceparent` 头（admin OTEL 开启时注入，执行器 fail-open 读取）。
- 请求体：`{ executionId, task, params }`。`task` 关键字段（TaskPayload / CreateTask DTO 对齐）：

| task 字段 | 说明 |
|---|---|
| `id` / `name` | 任务标识（per-task 串行与 venv/.node_modules 目录名来源） |
| `runtime` | `node` / `python` / `shell`（缺省 node/python 各自默认） |
| `entrypoint` | node 缺省 `index.js`；python 缺省 `main.py` |
| `timeout` | 秒；`0`=不限时（node），python 侧夹取 1..86400 |
| `requirements` | 依赖清单（node→npm，python→uv pip；glue 任务强制清空） |
| `gitRepo` / `gitCommit` / `gitBranch` | git 载体（缺省 ref：commit > branch > `main`） |
| `glueSource` / `glueLanguage` | 内联脚本（`javascript`/`python`/`shell`；snake_case 别名兼容） |

- 执行器响应：`{ status: 'accepted', executionId }`（python 额外 `executorAddress`）；同步校验失败 400；容量满 `429 {error:'Executor is at capacity'}`；重复领取 400。

### 5.1 `params` → 子进程 env 的注入口径（协议 v5 起 = A-11R）

`params` 以两种形态注入子进程，两端**逐字节一致**：

| 通道 | 规则 |
|---|---|
| `AUTOFLOW_<KEY>`（逐键，键名转大写） | **字符串裸值**（`欧盟` → `欧盟`，不加引号）；布尔/数字/null/容器为 JSON 字面量（`true`/`3`/`null`/`[1,"a"]`） |
| `AUTOFLOW_PARAMS_JSON` | 整个 params 一份紧凑 JSON；**在逐键循环之后注入**（用户参数不得覆盖平台变量）；空/缺省 params **不注入** |

- 类型化通道存在的唯一理由：逐键通道的值**恒为字符串**，原理上无法区分字符串
  `"true"` 与布尔 `true`。需要精确类型的消费方（SDK 的 `fromEnv()` / `from_env()`）
  读它做类型还原。
- 字节一致由 `apps/executor-node/src/param-env.ts`（node 原生 `JSON.stringify`）与
  `apps/executor-python/js_json.py`（python 实现 `JSON.stringify` 自身规则：浮点指数
  排版、JS 整数键序）保证。**A-11 自称的"两端逐字节一致"此前并未做到**——
  `json.dumps` 给 `1e-07`、node 给 `1e-7`。
- ⚠️ **A-11（2026-10-02 ~ 10-14）的历史形态**：字符串也曾被 JSON 化（带首尾双引号，
  空串成 `'""'`，**真值**），导致所有经中台 UI 配置的参数与按官方文档裸读的脚本
  失效（生产实证：`tk-ship-notify` 静默停摆 12 天）。**v4 被两种语义共用**（A-11
  上线时未 bump 版本），故不能用 v4 判断字符串是否带引号——这正是 v5 必须新增
  版本号的原因。详见 [ADR-023](../../adr/adr-023-params-env-injection-contract.md)。
- 契约向量：`packages/contract-fixtures/contract.json` 的 `executorEnvSerializationV2`
  （在用语义）与 `executorEnvSerialization`（A-11 冻结档案，不再对实现断言）。

## 6. 终止（admin → 执行器）：POST http://<addr>/api/executions/:executionId/kill

admin 侧 `notifyExecutorKill`：共享 token、空请求体、3s 超时、best-effort（失败仅 warn）。执行器：200 `{ok:true}`（已终止/已结束/已取消）或 404 `{ok:false}`（不在运行表）。响应形状由 executor-protocol 的 **`KillResponse`**（`{ok:boolean}`，`additionalProperties:false` → zod `.strict()` / pydantic `extra="forbid"`）钉死：node 五个返回点经 `killBody()`、python 三处经 `_kill_body()` 过**生成的** schema 后才发送，多/缺字段或非布尔即服务端 500（不发 admin 无法解析的载荷）。

## 7. 配置热更（admin → 执行器）：POST http://<addr>/api/config/reload

admin 入口 `POST /api/executors/:id/reload-config`（ADMIN-only，R11：重用当前动态 token 而非轮换；401 最多重签重试一次）。推送体：`{ maxConcurrentTasks?, taskTimeoutSeconds?, heartbeatIntervalSeconds?, adminApiUrl?, adminApiUrlInternal?, adminApiUrlExternal? }`；node 额外接受 `adminApiUrls` 与 `workDir/WORK_DIR`（热切换带绝对路径/symlink/运行中执行守卫）；python 侧 `heartbeatIntervalSeconds` 校验 ≥5。两侧请求在数值下界手检之后、任何写入之前还过一道**生成的** `ConfigReloadRequest` 协议闸门（兜手检抓不到的类型/形状错误；python 用 `strict=True` 以与 zod 一致、不做字符串→数字强转）。响应（字段名以 executor-protocol 为准，snake_case，两侧一致）：`{ success, message, updated_fields, ignored_fields }`，出参均经生成的 `ConfigReloadResponse` 校验后才发送；`ignored_fields` 显式回报请求里本端不认识的键，不静默成功。

## 8. 终态回调（执行器 → admin）：POST /api/executions/callback

- 鉴权（三选一）：① 执行器 per-executor/共享 token（Bearer，`verifyExecutorToken`）；② 每执行一次性令牌 `Authorization: Bearer v1.<executionId>.<expiresAt>.<hmac>`（N23，HMAC 校验限定本批 executionId，过期 401）；③ 兼容头 `X-Executor-Token`（node admin-client 恒随发）。
- 限流：默认 60 次/分/IP（`THROTTLE_CALLBACK_LIMIT/TTL` 可调）。
- 批量：`CallbackItemDto[]`，**>100 条整批 400**，空批 400（执行器侧按 100 切批）。
- 响应：`{ results: [{ executionId, success, error? }] }`（逐条处理结果，如 "Execution not found"）。

CallbackItemDto 字段（apps/admin-api/src/modules/task/dto/execution-callback.dto.ts，执行器 `CallbackRequest`/payload 与之一一对应）：

| 字段 | 校验 | 说明 |
|---|---|---|
| `executionId` | UUID v4，必填 | 执行 ID |
| `status` | `success` \| `failed`，必填 | 终态 |
| `executorAddress` | 可选 string | per-address token 校验/审计（node/python 恒补齐） |
| `deviceFingerprint` | 可选 string，≤80 | **协议 v6 起（ADR-017 阶段 3 方案 C）**：稳定安装身份 `sha256(deviceId + ":" + installSalt)`，与 register/heartbeat 上报值同源。**回调面的行身份**——admin 按它把回调精确归到 dispatcher 派发的那一行（`task_executions.executorId`）。缺省（旧执行器/采集失败/SDK 任务代码）→ 逐级回落（凭据归属行 → 地址相等），**绝不因此拒绝合法回调**。采集失败**不发该键**（不是发 null） |

**行身份判定（三级阶梯）**：① `deviceFingerprint` → 行（服务端查库，按 **executionId** 分键）→ ② 凭据归属行（`resolveCredentialExecutorId`，仅 per-executor 令牌）→ ③ `executorAddress` 相等。拿到行身份后要求 `row === task_executions.executorId`，不一致即拒（`executor_identity_mismatch`）。
- 为什么需要 ①：shared/legacy token 是**全机队单一密钥、不绑定任何行**（② 对它恒 null），而 pull 同址多行并存（ADR-017 §5）让 ③ 的地址相等恒真、无法区分行。
- 生产该字段的三类生产者：执行器本体（node `withExecutorAddress` 单一入参口 / python 各回调构造点）、任务代码经 SDK 直接回调（取 env `AUTOFLOW_DEVICE_FINGERPRINT`）。
- 安全边界（如实）：指纹自报且对登录用户可见，与地址同等可探知——本方案解决**诚实执行器的归属**，不提升对抗"已持共享令牌"攻击者的强度。
| `exitCode` | 可选 int | 进程退出码 |
| `logs` | 可选，≤512000 字符 | 原始日志（执行器侧先截到 ~10k，超限触发 admin LOG-01 全量回捞） |
| `errorMessage` | 可选，≤4096 字符 | 失败信息（执行器截到 4000） |
| `failureReason` | 可选，enum | `package_fetch_failed` / `dependency_install_failed` / `git_fetch_failed` / `runtime_missing` / `script_error` / `timeout` / `executor_offline` / `executor_restart` / `killed` / `unknown` |
| `durationMs` | 可选 int ≥0 | 墙钟耗时 |
| `artifacts` | 可选，≤20 项 | `[{name, size, sha256}]`；name 匹配 `^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$`，sha256 为 64 位十六进制 |
| `traceparent` | 非 DTO 字段 | node 放在回调头回传（OBS-01）；python 放头，载荷字段被 DTO whitelist 剥离 |

## 9. 产物上传（执行器 → admin）：PUT /api/executions/:execId/artifacts/:name

- 实现：admin `artifacts.controller.ts`（multipart，落 `uploads/artifacts/<execId>/<name>`）；查询串带 `?sha256=<hex>`。
- 鉴权：Bearer 执行器 token（node `artifacts.ts uploadOne` / python `artifacts.py` 同一 token 链）。
- 下载（人/前端侧）：`GET /api/tasks/executions/:execId/artifacts/:name`（流式）。

## 10. 日志回捞（admin → 执行器）：GET http://<addr>/api/logs/:executionId?fromLine=&limit=

admin LOG-01 触发：`limit=2000` 分页推进，依赖 `hasMore`。执行器响应 `{ lines: string[], totalLines: number, hasMore: boolean }`（`totalLines` 为整份日志总行数、非本页；两侧均逐行流式，只保留落在窗口内的行——E-21 起 python 不再全量读入内存）。该响应形状由 executor-protocol 的 **`LogsResponse`**（`lines:string[]`、`totalLines:integer≥0`、`hasMore:boolean`，`additionalProperties:false`）钉死：node 成功页过 `LogsResponseSchema`、python 返回前过生成的 `ProtocolLogsResponse`，缺字段/改字段名/多余键即服务端报错。executionId 均做路径穿越防护。查询参数两端有**已知行为差异**（不在响应契约内）：node 对 `fromLine/limit` 做 clamp（负值归 0、limit 夹到 1..2000），python 用 FastAPI `Query(ge/le)` 越界直接 422。

## 兼容性红线（改动前必读）

1. `CallbackItemDto` 任一字段超限 → **整批**被 ParseArrayPipe 拒绝；执行器侧已按 DTO 上限预截断（logs 10k / errorMessage 4000 / 批 100）。
2. 心跳缺省 `runningExecutionIds` = 旧版执行器语义，admin 会跳过 prepare 期活性保护——字段可以短，不能省。
2b. 心跳缺省 `reservedSlots` = 旧版执行器语义，中台详情页回落「按已占槽位显示」的旧口径。**绝不可**用 `runningExecutionIds.length` 覆盖 `runningTaskCount` 来消除「计数与活性条数不一致」告警：那会让中台在预留窗口内误判有空槽 → push 派发进已被预留的槽位 → 执行器 accept 返回 429 → 任务被误判永久失败，恰是 E-01 要关闭的竞态。
2c. **协议 v7 两键（`deployedApps` / `installedPackages`）python 侧恒省略是裁定不是缺陷**（2026-10-24 落地核查，fail-honest：无事实源不硬造）——admin 侧对缺省键的语义是「保留旧值」而非「清空」。若在 python 侧造 `[]` 或伪造行，会把设备上真实存在的部署/包清单**擦掉**。待 python 侧事实源（apps 落盘 / update-package）落地后再启用扫描 + TTL 缓存（node 同款）。
3. 回调令牌算法三方钉死（node `execution-callback-token.ts`、python `execution_callback_token.py`、admin `execution-callback-token.util.ts` 共享同一测试向量），单侧改动即红测试。
4. 派发响应必须是 2xx + `{status:'accepted'}` 形态；admin 把非 2xx 视为派发失败并回滚容量占坑。

## 相关文档

- [执行器注册流程](../04-flows/executor-registration.md) · [回调上报](../04-flows/execution-callback.md) · [任务生命周期](../04-flows/task-lifecycle.md)
- [admin-api executor 模块](admin-api/modules/executor.md) · [admin-api artifacts 模块](admin-api/modules/artifacts.md)
- [executor-node 执行管线](executor-node/execution-pipeline.md) · [三种执行器对比](executors-comparison.md)
