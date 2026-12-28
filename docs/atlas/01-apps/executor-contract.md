# 执行器 ↔ admin-api 协议契约（v9）

> 所属: docs/atlas/01-apps · 最后核对: 2026-12-28 · 对应代码: packages/executor-protocol/protocol.json（5,353 行，currentProtocolVersion=9）、apps/admin-api/src/modules/executor/executor.controller.ts、apps/admin-api/src/modules/task/execution-callback.controller.ts、apps/executor-node/src/、apps/executor-python/

本文是执行器（`executor-node` / `executor-python` / `executor-desktop` 内核）与 `admin-api` 之间机器接口的**双向核实契约文档**。协议单一事实源位于 `packages/executor-protocol/protocol.json`（当前线缆协议 **`currentProtocolVersion = 9`**，`$schemaVersion = 5`，`supportedMinProtocolVersion = 1`，全文件 **5,353 行**），Node 侧 zod 与 Python 侧 pydantic 模型均由该文件生成。全局前缀 `/api`；admin 响应恒为 `{code, message, data}` 信封。

## 协议版本演进速览（v1 → v9）

| 版本 | 关键增量 | 兼容语义 |
|---|---|---|
| v1 | 基线协议：register / heartbeat / callback / pull 既有字段 | 最低支持基线 |
| v2 | 控制面 pull 通道（`commands` 数组与 `POST /executors/command-result`） | `PROTOCOL_CONTROL_PLANE_MIN=2` |
| v3 | 稳定设备指纹 `deviceFingerprint`（64 位小写 hex）采集与定位 | 缺席按 legacy 兜底 |
| v4 | 心跳新增 `reservedSlots`（pull 取件预留槽位） | 缺席回落旧口径 |
| v5 | `params` → 子进程 env 注入口径（字符串裸值 + `AUTOFLOW_PARAMS_JSON`） | A-11R 双端逐字节一致 |
| v6 | 回调新增 `deviceFingerprint`（回调面行身份三级阶梯） | 缺席逐级回落，不拒合法回调 |
| v7 | 注册/心跳新增 `deployedApps` 与 `installedPackages` 设备级事实 | 缺席保留旧值，python 侧 fail-honest 省略 |
| v8 | 心跳新增 `registrationConflict: boolean`（`/token` 409 冲突自报，修复接管自愈死锁） | 缺席按 v7 行为不变 |
| **v9** | 心跳新增 **`taskSandbox: '' \| 'bwrap'`**（任务沙箱姿态三态可见）；同步契约化 **`attemptSeq`** 回调回传与 `RegisterPayload` 键集 | 缺席保留 NULL（未上报），绝不当直跑 |

## 1. 注册（执行器 → admin）：`POST /api/executors/register`

- 鉴权：`@Public()` + 共享引导 token（`Authorization: Bearer`，`verifyExecutorToken`）。执行器侧必须用**静态 token** 发送。
- 幂等：同 `(address, startupId)` 重复注册不轮换 token，只按白名单更新元数据；ADR-017 阶段 3 起以 `deviceFingerprint` 优先定位复用原行。

| 字段 | 类型 | 必填 | 发送方与约束 |
|---|---|---|---|
| `appName` | string | ✅ | node `config.appName` / python `settings.app_name` |
| `address` | string | ✅ | `EXECUTOR_ADDRESS_PUBLIC \|\| EXECUTOR_ADDRESS` |
| `protocolVersion` | integer | — | 当前两端上报 `9`（`PROTOCOL_VERSION`）；中台按兼容矩阵分支 |
| `type` | `"node"` \| `"python"` \| `"universal"` | — | node 由能力推导（有 python → `universal`，否则 `node`）；python 恒 `"python"`。仅展示，派发不读 |
| `version` | string | — | 执行器实现版本（与协议版本解耦） |
| `capabilities` | string[] | — | node：`[shell,node,python?]`（实跑验真）；python：`['python','shell']` |
| `runtime` | string[] | — | 仅 node 发送（同 capabilities 探测值） |
| `maxConcurrentTasks` / `maxConcurrent` | integer (`1..10000`) | — | 规范并发键 `maxConcurrentTasks`（两端均发送），`maxConcurrent` 为兼容别名 |
| `groupName` | string? | — | 可选分组键（node 直接发；python 由 `GROUP_NAME`/`EXECUTOR_GROUP` 条件展开；空串视为缺席） |
| `restartedAt` / `startupId` | string | — | 进程生命身份（`startup-identity.ts` / `startup_identity.py`） |
| `dispatchMode` | `"push"` \| `"pull"` | — | 派发模式自报（`pull` 经长轮询取件与控制命令，零入站） |
| `deviceFingerprint` | string（64 位 hex） | — | 稳定设备身份 `sha256(deviceId + ":" + installSalt)`；采集失败不发该键 |
| `deployedApps` | `DeployedAppDto[]?` | — | **v7 起**：设备已部署应用版本事实；node 扫描 `apps/<appId>/releases/` 上报，python 恒省略 |
| `installedPackages` | `InstalledPackageDto[]?` | — | **v7 起**：设备已安装执行器包清单；node 扫描 manifest 上报，python 恒省略 |

- 响应 `data`：执行器行 + `perExecutorToken`（新注册/重启时轮换，否则 null）+ `tokenHash`（回调令牌 HMAC 源）。

## 2. 动态令牌（执行器 → admin）：`POST /api/executors/token`

- 鉴权：`@Public()` + 共享 token；请求 `{ address, appName?, startupId? }`；响应 201 `{ token, tokenHash }`。
- 按 `(address, startupId)` 幂等；执行器每 30 分钟刷新（到期前 5 分钟），401 时单次强制刷新自愈。

## 3. 心跳（执行器 → admin）：`POST /api/executors/heartbeat`

- 鉴权：`@Public()` + per-executor 动态 token 或共享 token（`deviceFingerprint` 优先定位）；默认间隔 30s，连续 3 次未收到判 `OFFLINE`。

| 字段 | 类型 | 发送方与语义 |
|---|---|---|
| `address` | string | ✅ 两端 |
| `cpuUsage` / `memUsage` | number | node 经 `os` 采样；python 经 `psutil` |
| `runningTaskCount` | integer | 已占槽位（含 pull `reservedSlots`），派发闸门只读此值 |
| `runningExecutionIds` | string[]（≤10000） | **两端必须恒发送**（空数组 = 空闲），用于 stale sweep 活性保护；两端同封顶 10,000 |
| `reservedSlots` | integer（≥0） | **v4 起恒发送含 0**：pull 长轮询预留但尚未领到 id 的槽位，须 `<= runningTaskCount` |
| `deadLetterCount` | integer | 落盘回调死信积压数 |
| `maxConcurrentTasks` | integer（1..10000） | node 随心跳回报热更并发上限 |
| `restartedAt` / `startupId` | string | 进程生命身份 |
| `deviceFingerprint` | string（64 位 hex） | **v3 起**：三态采纳（缺席/非法保留 DB 旧值），驱动定位与冲突观测 |
| `deployedApps` / `installedPackages` | array? | **v7 起**：node 上报（缺席不变、`[]` 清空、非法拒）；python 恒省略（fail-honest） |
| `registrationConflict` | boolean? | **v8 起**：自最近一次 `/token` 409 起持续至取回 token 为 `true`，无冲突恒发 `false`，缺席=未上报；`true` 且指纹错位时中台不登记活性，解除接管死锁 |
| `taskSandbox` | `""` \| `"bwrap"`? | **v9 起（三态核心纪律）**：取自 `TASK_SANDBOX`。**键缺席** = 旧执行器未上报（中台列保持 `NULL`，显示「未上报」，绝不当直跑）；**`""`** = 已上报且直跑；**`"bwrap"`** = 已上报且在 fail-closed 沙箱内。其它值在生成 schema 闸直接拒绝，中台侧另做 fail-safe 兜底 |

- 响应 `data`：心跳后的执行器行 + `tokenHash` 回显。

## 4. 下线通知（执行器 → admin）：`POST /api/executors/offline`

请求 `{ address }`，鉴权同心跳；响应 `{ success: true }`。优雅停机最后一步调用。

## 5. 任务派发（admin → 执行器）：`POST http://<addr>/api/execute`

- `push` 模式直推（SSRF 校验前置）；`pull` 模式经长轮询响应下发，与 push 共用 `acceptExecution`。
- 请求体：`{ executionId, task, params, secrets?, attemptSeq? }`。其中顶层 **`attemptSeq`** 为 admin claim 世代整数，供终态回调原样回传校验。

| `task` 核心字段 | 说明 |
|---|---|
| `id` / `name` | 任务标识（per-task 串行与 `.venvs` / `.node_modules` 目录名来源） |
| `runtime` | `node` \| `python` \| `shell` |
| `entrypoint` | node 缺省 `index.js`；python 缺省 `main.py` |
| `timeout` | 秒；`0` = 不限时（node），python 夹取 `1..86400` |
| `requirements` | 依赖清单（node → npm，python → uv pip；glue 任务清空） |
| `gitRepo` / `gitCommit` / `gitBranch` | Git 载体（缺省 ref：`commit > branch > main`） |
| `glueSource` / `glueLanguage` | 内联脚本（`javascript` / `python` / `shell`） |

- 执行器响应：`{ status: 'accepted', executionId }`（python 另含 `executorAddress`）；容量满 429；排空/停机拒绝 503；重复领取 400。

### 5.1 `params` → 子进程 env 注入口径（v5 起）

| 通道 | 规则 |
|---|---|
| `AUTOFLOW_<KEY>`（逐键大写） | **字符串裸值**（不加引号）；布尔/数字/null/容器为紧凑 JSON 字面量 |
| `AUTOFLOW_PARAMS_JSON` | 整份 params 紧凑 JSON，在逐键循环后注入（不可覆盖平台变量）；空 params 不注入 |

两端由 `apps/executor-node/src/param-env.ts` 与 `apps/executor-python/js_json.py` 保证逐字节一致，契约向量见 `packages/contract-fixtures/contract.json`（`executorEnvSerializationV2`）。

## 6. 终止与配置热更（admin → 执行器）

- **终止 `POST /api/executions/:executionId/kill`**：共享 token、空体、3s 超时；响应严格经生成 schema `KillResponse`（`{ ok: boolean }`，`additionalProperties: false`）校验。
- **配置热更 `POST /api/config/reload`**：入参经 `ConfigReloadRequest` 校验（python `strict=True` 禁字符串→数字强转）；出参经 `ConfigReloadResponse`（`{ success, message, updated_fields, ignored_fields }`）校验，未知键显式回报于 `ignored_fields`。

## 7. 终态回调（执行器 → admin）：`POST /api/executions/callback`

- 鉴权：执行器 token / 每执行一次性令牌 `Bearer v1.<executionId>.<expiresAt>.<hmac>` / 兼容头 `X-Executor-Token`。
- 批量：`CallbackItemDto[]`（1..100 条，空批或超 100 条整批 400）。
- **行身份判定三级阶梯**：① `deviceFingerprint` 查库归属行 → ② per-executor 凭据归属行 → ③ `executorAddress` 相等；与 `task_executions.executorId` 不一致即拒（`executor_identity_mismatch`）。

| 字段 | 校验 | 说明 |
|---|---|---|
| `executionId` | UUID v4，必填 | 执行 ID |
| `status` | `success` \| `failed`，必填 | 终态 |
| `executorAddress` | 可选 string | 执行器地址（两端恒补齐） |
| `deviceFingerprint` | 可选 string（≤80） | **v6 起**：回调面行身份；缺席逐级回落，采集失败不发该键 |
| `attemptSeq` | 可选严格整数 | **v9 契约化**：派发时顶层 `attemptSeq`（admin claim 世代）原样回传；仅收到且为整数时才出现（不发 `null`/`undefined`，两端 strict 拒绝字符串强转） |
| `exitCode` | 可选 int | 进程退出码 |
| `logs` | 可选，≤512000 字符 | 原始日志（执行器先经流式密钥脱敏并截断至 ~10k，超限由 admin 回捞） |
| `errorMessage` | 可选，≤4096 字符 | 失败摘要（执行器截至 4000） |
| `failureReason` | 可选 enum（12 项执行器可用） | `package_fetch_failed` / `dependency_install_failed` / `git_fetch_failed` / `runtime_missing` / `script_error` / `timeout` / `executor_offline` / `executor_restart` / `killed` / `unknown` 等 |
| `durationMs` | 可选 int ≥0 | 墙钟耗时 |
| `artifacts` | 可选，≤20 项 | `[{ name, size, sha256 }]`（name 安全正则 + 64 位 hex） |
| `result` | 可选对象 | 任务结构化输出 |
| `traceparent` | W3C 追踪头 | 放回调 HTTP 头回传 |

## 8. 产物上传、日志回捞与双端运维面

- **产物上传**：`PUT /api/executions/:execId/artifacts/:name?sha256=<hex>`（multipart，落 `uploads/artifacts/<execId>/<name>`）。
- **日志回捞**：`GET http://<addr>/api/logs/:executionId?fromLine=&limit=`（`limit <= 2000`，响应严格过生成 `LogsResponse` schema：`{ lines, totalLines, hasMore }`）。
- **双端对齐运维与诊断面**（均已纳入 `protocol.json` 与双端路由）：
  - `GET /metrics`（Prometheus 指标）、`GET /api/diagnostics`（运行时/沙箱/磁盘体检）、`POST /api/drain`（优雅排空）；
  - `GET /api/config/effective`（脱敏生效配置）、`POST /api/gc-workdir`（受控工作目录清理）；
  - `POST /api/probe-egress`（出站代理与 SSRF 策略预检）、`POST /api/sandbox/self-test`（`bwrap` 与密钥清洗自检）、`GET /api/telemetry/runtime`（运行时遥测）。

## 兼容性红线（改动前必读）

1. `CallbackItemDto` 任一字段超限会导致整批 400；执行器侧按上限预截断并按 100 切批。
2. `runningExecutionIds` 与 `reservedSlots`（含 `0`）必须恒发送；绝不可用 `runningExecutionIds.length` 覆写 `runningTaskCount`。
3. `taskSandbox`（v9）与 `registrationConflict`（v8）必须严守「**缺席 ≠ 空/false**」三态纪律，防止旧执行器状态被误判为已确认直跑或无冲突。
4. `deployedApps` / `installedPackages` 在 `executor-python` 侧保持省略（fail-honest），禁止伪造空数组覆盖已有记录。
5. `attemptSeq` 仅在派发时收到整数值才回传，两侧生成 schema 恒 strict 拒绝类型强转。
6. 回调令牌算法三方共享同一测试向量，改协议一律先改 `packages/executor-protocol/protocol.json` 再生成双端代码。

## 相关文档

- [executor-protocol 契约包](../02-packages/executor-protocol.md) · [三种执行器对比](executors-comparison.md)
- [执行器注册流程](../04-flows/executor-registration.md) · [回调上报](../04-flows/execution-callback.md) · [任务生命周期](../04-flows/task-lifecycle.md)
