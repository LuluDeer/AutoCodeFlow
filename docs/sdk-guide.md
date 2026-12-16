# SDK 使用指南

> **受众**：在任务脚本里接入 Node/Python SDK 的开发者 · **状态**：稳定 · **最后核对**：2026-11-22
> 本文件是 SDK 文档的**源头事实**（ECO-01 能力矩阵/差异裁定/缺口计划）。
> ECO-05 起另有按导航重组的 VitePress 文档站（`packages/docs-site/`，
> 内容全部镜像自本文件与双 SDK README/examples——修改请改本文件后同步）：
> 本地 `cd packages/docs-site && npm install && npm run dev` 即可浏览，
> 构建说明见该目录 README。

## 一行接入（CLI / MCP）

服务端就绪后，除了在脚本里用 SDK，还可以用 CLI / MCP **一行接入**创建任务或让 AI 客户端托管任务管理。完整的可复制命令、MCP `mcpServers.autocodeflow` JSON 片段、环境变量口径与「高频工具速查」表统一放在 [快速上手指南 · 一行接入](quickstart.md#一行接入cli--mcp)，本文件不重复。两个关键口径先在此对齐，避免与 quickstart 漂移：

- CLI：`npm install -g @autocodeflow/cli` → `acf login` → `acf task create --file <task.example.json>`；载荷旗标是 `--file` / `--body`，**没有 `-f` 短选项**（`packages/acf-cli/src/commands/tasks.ts:579,581`）。示例可直接用 [examples/daily-report/task.example.json](../examples/daily-report/task.example.json)、[examples/intranet-inspection/task.example.json](../examples/intranet-inspection/task.example.json)、[examples/desktop-data-entry/task.example.json](../examples/desktop-data-entry/task.example.json)。
- MCP：bin 名 `autocodeflow-mcp`，stdio 传输；环境变量真名 `AUTOCODEFLOW_API_URL`（默认 `http://localhost:3105`）、`AUTOCODEFLOW_API_TOKEN`（必填）、`AUTOCODEFLOW_API_REFRESH_TOKEN`（可选），见 `packages/mcp-server/src/api.ts:12,40,65`。

## SDK 矩阵

双 SDK（Node/Python）回调契约已于第九轮对齐：同一 `CallbackItemDto` 请求体、
同一 per-execution token 鉴权链（N23/N26/N27）、同一 enabled/disabled
fail-closed 语义。能力对照如下：

| 能力 | Node.js `@autocodeflow/sdk` | Python `autoflow-sdk` |
|------|------------------------|----------------------|
| 包目录 | `packages/autocodeflow-node-sdk` | `packages/autoflow-sdk` |
| 安装 | `npm install @autocodeflow/sdk` | `pip install autoflow-sdk` |
| 运行时 | Node ≥ 18（executor-node 注入 env） | Python ≥ 3.10（executor-python 注入 env） |
| 执行上下文 | `TaskContext.fromEnv()`（缺 `EXECUTION_ID`/`TASK_ID`/`TASK_NAME` 抛错）；`TaskContext.create(env)` 显式构造 | `TaskContext.from_env()`（缺失变量回落 `"unknown"`）；`AUTOFLOW_*` 归入 `ctx.params`，凭证三件套除外 |
| HTTP 客户端 | `ctx.http` / `new HttpClient(baseURL, token, traceId?, executorAddress?)`（axios；`enabled`/`disabledReason`） | `autoflow_sdk.HttpClient` / `AsyncHttpClient`（httpx，通用请求）+ `ctx.callback`（`CallbackClient`，回调专用） |
| 回调上报 | `ctx.http.post('/api/executions/callback', [item])`，`executorAddress` 自动补齐（N27）；**ECO-01 起**另有 `ctx.reportSuccess()` / `ctx.reportFailure()` 便捷方法 | `ctx.report_success()` / `ctx.report_failure(e, failure_reason=...)` / `ctx.callback.report([item])`，`executionId`/`executorAddress` 自动补齐 |
| 回调契约 | `CallbackItemDto`：`executionId` / `status: success\|failed` / `executorAddress` / `deviceFingerprint` / `exitCode` / `logs` / `errorMessage` / `failureReason` / `durationMs` / `artifacts` / `result` | 同左（字段逐一对齐；`failureReason` **两侧**都在客户端做 12 项白名单早拒） |
| 日志 | `ctx.logger`（`TaskLogger`，结构化，随 `ctx.success()/failure()` 附带进 `TaskResult.logs`） | `ctx.log`（`get_logger(task_name)`，stdout/stderr 由执行器采集） |
| README | [packages/autocodeflow-node-sdk/README.md](../packages/autocodeflow-node-sdk/README.md) | [packages/autoflow-sdk/README.md](../packages/autoflow-sdk/README.md) |
| 发布渠道 | npm（scoped 公开包，`publishConfig.access=public`） | PyPI（`pyproject.toml` 为元数据单一来源） |
| 发布 job | `release.yml → publish-npm`（node 24，secret `NPM_TOKEN`） | `release.yml → publish-pypi`（python 3.12，PyPI Trusted Publishing OIDC，`id-token: write`，无需 `PYPI_API_TOKEN`） |

### 能力矩阵（ECO-01，第十六轮逐项对齐）

> 每项断言均标注证据文件路径；矩阵之后逐条解释差异。✅=两侧等价，
> ⚠️=有差异（差异格说明语义）。

| 能力项 | Node `@autocodeflow/sdk` | Python `autoflow-sdk` | 状态 |
|--------|--------------------------|----------------------|------|
| **http: get/post/put/delete** | ✅ `HttpClient.get/post/put/delete`（泛型返回已解包 body） — `packages/autocodeflow-node-sdk/src/http-client.ts` | ✅ `HttpClient.get/post/put/delete` + **Async 双版本**（返回 `httpx.Response`，`raise_for_status` 已做） — `packages/autoflow-sdk/autoflow_sdk/http.py` | ⚠️ py 多异步客户端；node 多 envelope 解包（见下） |
| **http: 默认超时** | 10 s（axios，注释对齐 py） — `http-client.ts:62` | 回调客户端 10 s（`callback.py`）；通用 `HttpClient` 30 s（`http.py`） | ⚠️ 通用客户端默认值不同（node 无独立通用客户端，10 s 全局） |
| **http: 错误类型可识别** | axios error 携带 `response.status`；拦截器把 envelope `message` 追加进 `error.message` — `http-client.ts:81-94` | ✅ **ECO-01 起** `HttpClientError`（`httpx.HTTPStatusError` 子类，`isinstance` 可判 SDK 管辖错误；既有 `except httpx.HTTPStatusError` 零破坏） — `autoflow_sdk/http.py` | ✅ 对等（py 原直抛 HTTPStatusError，为 node 可识别性补了子类） |
| **http: envelope 解包** | get/post/put/delete 全部自动解包 `{code,message,data}`（严格三元组） — `http-client.ts:157-169` | ⚠️ 仅 `CallbackClient.report` 解包（`unwrap_envelope`，同样严格三元组）；通用 `HttpClient` 返回原始 `httpx.Response` — `autoflow_sdk/callback.py:70` | ⚠️ node 通用客户端也解包，py 通用客户端不解（回调路径两侧一致严格） |
| **log: 级别** | `debug/info/warn/error` 四级（`console.*` + 内存 buffer） — `packages/autocodeflow-node-sdk/src/logger.ts` | `logging` 全级别（DEBUG/…/CRITICAL），stdout handler — `autoflow_sdk/logger.py` | ✅ 实用面等价（py 侧底层 logging 能力更宽） |
| **log: 结构化 buffer** | ✅ `getLogs()/clear()`，随 `ctx.success()/failure()` 进 `TaskResult.logs` — `logger.ts`、`context.ts` | ❌ 无内存 buffer（stdout/stderr 由执行器采集为执行日志） — `logger.py` | ⚠️ node 独有（执行器采集路径不同：executor-node 消费 handler 返回的 logs，executor-python 捕获 stdout） |
| **log: meta 字段** | ✅ `logger.info(msg, {meta})` 结构化元数据 | ❌ printf 风格（`ctx.log.info("%s", x)`） | ⚠️ node 独有；py 侧结构化信息走返回值 |
| **callback: report_success** | ✅ `ctx.reportSuccess({ summary?, durationMs? })`（ECO-01 补齐） — `packages/autocodeflow-node-sdk/src/context.ts` | ✅ `ctx.report_success(summary=..., duration_ms=...)` — `autoflow_sdk/context.py:84` | ✅ 对等 |
| **callback: report_failure** | ✅ `ctx.reportFailure(error, { summary?, durationMs?, failureReason? })`（ECO-01 补齐，默认 `script_error`） — `context.ts` | ✅ `ctx.report_failure(error, summary=..., duration_ms=..., failure_reason=...)`（默认 `script_error`） — `context.py:92` | ✅ 对等：两侧都在客户端做 12 项白名单早拒（node 抛 `TypeError`、py 抛 `ValueError`；白名单 = `protocol.json` 的 `failureReason.executorReportable`）。**差异只在抛错形态**：py 在 `report_failure` 内 `raise`（调用方 `await` 后拿到 reject），node 的 `reportFailure` 是**非 async** 方法、非法值**同步 throw**——`try { await f() } catch` 写法一致可用，但 `f().catch(...)` 接不到 |
| **callback: 批量/自定义字段** | ✅ `ctx.http.post('/api/executions/callback', [items])`（executorAddress 仅对 callback URL 自动补齐） — `http-client.ts:122-138` | ✅ `ctx.callback.report([items])`（executionId/executorAddress 全量自动补齐） — `callback.py:195-208` | ✅ 对等 |
| **callback: 截断上限** | ✅ `ERROR_MESSAGE_MAX_LENGTH=4096` / `LOGS_MAX_LENGTH=512_000`（ECO-01 起导出，与 py 同值） — `context.ts` | 同值常量 — `callback.py:44-45` | ✅ 对等（ECO-01 前 node 无便捷方法故无上限常量） |
| **callback: 不可用异常** | 请求方法 rejects `HttpClientDisabledError`（继承 `Error`，包入口已导出，原因含缺失变量名） — `http-client.ts:272-277` | `CallbackDisabledError`（原因含缺失变量名） — `callback.py:66,155-156` | ✅ 语义等价 fail-closed（各自导出专用错误类） |
| **env 注入: AUTOFLOW_\* 参数** | ✅ `ctx.getParam(key, fallback?)` 优先读 `AUTOFLOW_PARAMS_JSON`（**真实类型**），旧执行器回落逐键 `AUTOFLOW_<KEY>` 并做尽力而为的类型还原；`process.env.AUTOFLOW_X` 直读仍可用（字符串裸值） — `context.ts` | ✅ `from_env()` 优先读 `AUTOFLOW_PARAMS_JSON` 归一化为 `ctx.params`（小写键）；旧执行器回落逐键通道（含 A-11 引号容错） — `context.py` | ✅ 语义对等（A-11R 起两端都优先类型化通道；SDK-DX-09 起两端 `getParam()`/`get_param()` 都**大小写不敏感**；差异：py 收敛进 `ctx.params`，node 允许直读 env） |
| **env 注入: 凭证三件套** | ✅ `AUTOFLOW_ADMIN_API_URL`+`AUTOFLOW_CALLBACK_TOKEN`→enabled；`AUTOFLOW_EXECUTOR_ADDRESS`→`ctx.executorAddress`；legacy `ADMIN_API_URL`/`EXECUTOR_TOKEN` 优先 — `context.ts:82-94` | ✅ 同名三键→`ctx.admin_api_url`/`callback_token`/`executor_address` 专用字段，**绝不混入 params**（泄漏面）；repr/to_dict 均脱敏（N40/N27） — `context.py:14-18,40-42` | ✅ 语义对等（差异：node 有 legacy 变量回退，py 无——py 执行器从 N23 起注入，无需 legacy 兼容） |
| **env 注入: 缺变量行为** | `fromEnv()` 缺 `EXECUTION_ID`/`TASK_ID`/`TASK_NAME` **抛错** — `context.ts:72-80` | `from_env()` 缺失回落 `"unknown"` — `context.py:139-142` | ⚠️ node 严格抛错 vs py 宽松兜底（node 语境下 fromEnv 抛错在 worker 侧早失败更利于排障；py 脚本形态常见手工直跑，兜底更友好） |
| **可靠性层: 重试 + 熔断** | ✅ **有自动重试**：幂等方法（`GET`/`HEAD`/`OPTIONS`）在 `429/500/502/503/504` 与网络层错误上重试 `maxRetries=3`（**总 4 次尝试**），指数退避 `1s→2s→4s` 封顶 `30s` 并与 `Retry-After` 取大；**终态回调 POST（`/api/executions/callback`）也重试**（豁免 `safeMethodsOnly`，任何 `≥500` + 429 + 网络层错误，单次等待封顶 `CALLBACK_MAX_WAIT_MS=5s`）；另有进程内熔断器（连续 5 次可熔断失败 → open 60s → half-open 单探测）。`new HttpClient(..., {retry: null})` 归一为 `maxRetries:0` + `breakerEnabled:false`（零重试 + 不熔断），`{retry: undefined}` 才是走默认 — `http-client.ts`（`DEFAULT_HTTP_RETRY` / `normalizeRetry` / `send()`） | ⚠️ **分两条通道**：通用 `HttpClient`/`AsyncHttpClient` **无自动重试**（`http.py:154` BUG-15 复审已把错 docstring 改准）；但 `CallbackClient.report()` **有**有界重试——`CALLBACK_MAX_ATTEMPTS=3`（总 3 次尝试）、5xx/429 + `httpx.TransportError`、退避 `0.5s` 起封顶 `2s` + 抖动、尊重 `Retry-After`（封顶 5s），4xx 单发即抛 — `callback.py:68,340-390` | ⚠️ 两侧**都有**回调重试（node 4 次 / py 3 次，两边都封顶 5s 等待）；差别在：node 的**通用**方法也重试 + 有熔断器，py 通用客户端不重试、无熔断。写跨语言任务时按「最少」的那一侧设计，别把重试次数当契约 |
| **禁用语义: 构造** | disabled 客户端可构造（不建 axios 实例），`enabled=false` + `disabledReason` — `http-client.ts:50-61` | 同构：可构造、`enabled=False` + `disabled_reason` — `callback.py:112-129` | ✅ 对等 |
| **错误传播: envelope message** | 拦截器把 4xx/5xx envelope `message`（string）追加进 `error.message` — `http-client.ts:81-94` | 4xx/5xx 抛 `HTTPStatusError`，message（str 或 str[]）进异常文案 — `callback.py:168-193` | ⚠️ 小分歧：node 只采纳 string message；py 兼容 message 数组 join。对 admin-api 实际响应（string message）行为一致——见 contract.knownDivergence 注记 |
| **models / 协议模型** | ❌ 无（类型定义在 `types.ts`，`TaskResult` 结构化输出） — `packages/autocodeflow-node-sdk/src/types.ts` | ✅ pydantic 模型（`TaskConfig`/`ExecuteRequest`/`ExecuteResult`，snake/camel 归一化） — `autoflow_sdk/models.py` | ⚠️ py 独有（供执行器/消费方导入校验协议体；node 执行器走 zod-free 手写校验，SDK 不承担） |
| **结果构造器** | ✅ `ctx.success(msg, output)` / `ctx.failure(msg, output)`（自动附 logs） — `context.ts:112-137` | `TaskResult.ok()/fail()`（独立类，非 ctx 方法） — `result.py` | ✅ 实用面等价（形态不同） |
| **Artifacts 目录感知** | ❌（`AUTOFLOW_ARTIFACTS_DIR` 由执行器注入，SDK 未包装） | ❌ 同 | ✅ 对等缺口（执行器直接注入 env，任务 `os.environ`/`process.env` 直读即可；SDK 包装留后续需求） |

#### 差异逐条说明与裁定

1. **node 无独立通用 HTTP 客户端**：node 侧 `HttpClient` 一身二职（admin
   回调 + 通用请求），py 侧拆成 `HttpClient/AsyncHttpClient`（通用，
   返回原始 Response）与 `CallbackClient`（回调专用，解包 envelope）。
   行为后果：node 的 `ctx.http.get()` 拿到的 body 已解包，py 的
   `HttpClient.get()` 拿到的是原始 httpx Response（含 envelope）。任务
   代码若跨语言移植，注意这一格。**不收敛裁定**：py 返回 Response 对象
   是刻意的（保留 headers/status 全量信息），收敛会破坏既有任务。
2. **unwrap 严格度（PK-06 已关闭）**：自 2026-09-14（PK-06 统一批次）起，四端
   （`acf-cli` / `mcp-server` / `@autocodeflow/sdk` / `autoflow-sdk`）的信封拆包判据
   已完全一致：**载荷是对象、含 `data` 键、且 `code` 为数值**（`message` 是否存在不再
   参与判定）。`packages/contract-fixtures/contract.json` 的 `knownDivergence`
   仅保留为 2026-09-13 之前旧版 cli/mcp 宽松启发式的历史档案。
3. **failureReason 校验位置**：**两侧都在客户端早拒**，白名单同源
   （`packages/executor-protocol/protocol.json` 的
   `failureReason.executorReportable`，12 项）：py 抛 `ValueError`
   （`callback.py:514`），node 抛 `TypeError`（`context.ts:451`，NETOPT-F
   P3-2 起）。**唯一差异是抛错形态**：node 的 `reportFailure` 是非 `async`
   方法，非法值**同步 throw**（`ctx.reportFailure(...).catch(...)` 接不到）；
   `try { await ctx.reportFailure(...) } catch {}` 两侧写法一致。
4. **可靠性层（重试 + 熔断）**：node 自 B-4 起默认开启（幂等方法 + 终态回调
   POST 都有界重试，并带进程内熔断）；py 只有 `CallbackClient.report()` 有界
   重试（3 次尝试），通用 `HttpClient` 无重试、两侧都无「按请求关闭重试」的
   参数（node 只在**构造期** `{retry: ...}` 生效）。**不收敛裁定**：node 多
   一层熔断是为「任务进程内直报终态、没有落盘重放兜底」这条路径兜底；py 执行器
   侧另有重试编排，SDK 层不再叠加。任务代码不要把重试次数当契约。
5. **缺变量行为**：node `fromEnv` 抛错 / py `from_env` 兜底 `"unknown"`。
   这是唯一的"失败模式"分歧；执行器恒注入三变量，实际执行不受影响，
   仅影响手工裸跑脚本的行为。
6. **ECO-01 已补齐**（此前单侧缺失的小能力）：
   - node 端 `reportSuccess`/`reportFailure` 便捷方法（原 py 独有，
     node 任务只能手拼 `ctx.http.post` payload）——`context.ts`，+8 测试
     `src/__tests__/context.test.ts`（条目形态/截断上限/地址缺省不发/
     disabled 拒绝）；
   - py 端 `HttpClientError` 可识别错误子类（原 node 错误对象天然带
     `response.status` 可判别，py 只能裸 catch HTTPStatusError 无法区分
     SDK 管辖与否）——`autoflow_sdk/http.py`，+5 测试 `tests/test_http.py`。

#### 缺口与计划（大能力，本轮不实现）

- ~~**py 侧任务参数类型还原**~~：**A-11R（2026-10-14）已落地**。两个执行器自协议
  v5 起额外注入 `AUTOFLOW_PARAMS_JSON`（整个 params 一份 JSON），两个 SDK 的
  `from_env()` / `getParam()` 优先读它并做类型还原；逐键 `AUTOFLOW_<KEY>` 通道
  保留兼容（字符串裸值）。旧执行器（< v5）上 SDK 回落逐键通道并尽力而为地还原
  类型，对 A-11 的引号形态也做了剥离容错。
- **node 侧 TaskResult → 平台结构化输出的契约固化**：node 任务返回值经
  worker 序列化上报，`TaskResult.output` 的 schema 未在 SDK 层校验；
  与 ARCH-25（插件化 runtime）一并考虑。
- **Artifacts 目录 SDK 包装**（`AUTOFLOW_ARTIFACTS_DIR` helper）——
  需求出现时再评估。
- ~~**自动重试策略可插拔**~~：**B-4 已落地**（`{retry: {...}}` 覆盖默认值 /
  `{retry: null}` 整体关闭）。仍缺的是**按请求**覆盖（当前只在构造期
  生效）——需要再说。

### 官方示例（examples/）

仓库提供 **8 组**自包含官方示例（含 3 组 v2.3.0 零依赖业务场景示例、4 组双 SDK 回调/私服示例与 1 组桌面 RPA 脚本集合），总索引见 [examples/README.md](../examples/README.md)：

| 示例 | 语言 | 演示内容 | 目录 |
|------|------|---------|------|
| 每日报表导出 | Node | 定时 cron + CSV 文件产物 + 告警占位（零依赖 TTFV 首跑） | [examples/daily-report](../examples/daily-report) |
| 内网巡检 | Node | 批量 TCP 连通性并发探测 + 结果汇总回调（零依赖） | [examples/intranet-inspection](../examples/intranet-inspection) |
| 桌面数据填报 | Node | 桌面执行器标签路由 + 本地 CSV 校验与 JSON 产物输出 | [examples/desktop-data-entry](../examples/desktop-data-entry) |
| 回调示例 | Python | 能力探测（`ctx.callback.enabled`）+ `report_success`/`report_failure` 双路径 + `CallbackDisabledError` 降级 | [examples/callback-report](../examples/callback-report) |
| 回调示例 | Node | 同上对等实现（`ctx.http.enabled` + `ctx.reportSuccess`/`reportFailure`） | [examples/callback-report-node](../examples/callback-report-node) |
| 私服依赖示例 | Python | 任务 `requirements` + executor `PYPI_REGISTRY_URL` → per-task venv `uv pip install --index-url` | [examples/private-registry-deps](../examples/private-registry-deps) |
| 私服依赖示例 | Node | 任务 `requirements` + executor `NPM_REGISTRY_URL`（可选 `NPM_REGISTRY_TOKEN` / Basic）→ 隔离目录 `.npmrc` + `npm install --prefix` | [examples/private-registry-deps-node](../examples/private-registry-deps-node) |
| 桌面自动化集合 | Python / Node | 浏览器（Selenium/Puppeteer）、桌面 GUI、文件系统与系统集成 RPA 多脚本 | [examples/desktop-automation](../examples/desktop-automation) |

前 7 组示例均自包含：入口脚本 + README（前置条件与运行命令）+ `task.example.json`（最小任务配置）。

`task.example.json` 是**可直接当作 `POST /api/tasks` 请求体**的 `CreateTaskDto`
载荷（键集 ⊆ DTO 白名单、必填 `name`/`triggerType` 齐全、`cronExpression` 是
5 段纯数字 cron），由 `node examples/scripts/check-task-examples.mjs` 以 DTO
源码为事实源对账（`--selftest` 带反例）——2026-10-29 前那份 node 私服示例
既带自造 `id`（DTO 是 `@IsUUID("4")`）又缺 `triggerType`，还写着 Quartz 风格
6 段 cron，三处都会被 400 拒绝。

### 版本与发布流程

四包（`@autocodeflow/sdk`、`autoflow-sdk`、`autocodeflow-mcp-server`、
`@autocodeflow/cli`）走 **lockstep** 单版本线（当前 `2.6.0`）。<!-- x-release-please-version -->
版本号由 release-please 从 `release-please-config.json` 的单一 root 条目（`.`）
统一广播到下列各文件；发布只由 push tag `vX.Y.Z` 触发
[.github/workflows/release.yml](../.github/workflows/release.yml)：

1. `version-guard`：校验 tag 与上述各包 `package.json` / `pyproject.toml` /
   `__init__.py` 的 version 完全一致，不一致即 fail（无 `workflow_dispatch`，
   杜绝手动误触发真发布）；
2. `publish-npm` / `publish-pypi` 并行发布（各自先跑 `--dry-run` /
   `python -m build` 结构校验），并经 GitHub
   `environment: release` 人工审批闸门。

**tag 级联前提（2026-09-11 v1.1.1 实测修正）**：release-please 打 tag 使用
`secrets.RELEASE_PLEASE_TOKEN || github.token`。GitHub 会抑制所有由 `GITHUB_TOKEN`
产生的事件（含 `on: push: tags`）以防递归，因此**未配置 `RELEASE_PLEASE_TOKEN`
时 tag 不会触发 release.yml**（实测：tag 已生成、Release 流水线零 run）。故：
① 一次性配置仓库 secret `RELEASE_PLEASE_TOKEN`（fine-grained PAT：Contents
read/write + Pull requests read/write）→ 此后 Release PR 合并即全自动发布；
② 未配置时的恢复路径：以人工凭据重推同名 tag（内容不变、且**尚未发布任何产物**
时安全）——`git push origin --delete vX.Y.Z` 后
`git push origin <sha>:refs/tags/vX.Y.Z`。
③ **2026-09-13 补充（R19 根因修复）**：v1.1.1/v1.2.0 需人工推 tag 的另一半根因
是 release-please-action@v4 缺 `command: github-release` step（只有默认
release-pr，无人创建 tag）——workflow 已补双 step 形态，v1.3.0 起 Release PR
合并 → 自动打 tag → 自动触发 release.yml（人工重推降级为兜底恢复路径）。
v1.3.0 发布轮按 release-checklist.md 验证。

**幂等与恢复**：版本号一经发布即不可复用——同版本重发 npm 必报
EP409、PyPI 必回 400（File already exists），发布链无覆盖逻辑。发布
部分失败后的标准恢复路径是修复后 `gh run rerun <run-id> --failed`
（只重跑失败的 publish job，已成功的 job 与 version-guard 不重跑，
审批门需重新 Approve）；仅当需要更换 tag 指向的内容时才删 tag 重打，
且已发布成功的一侧必须 bump 版本换新 tag（详见 release.yml 头注释）。

> 四包（含已改名为 `@autocodeflow/cli` 的 CLI，勿用被占用的 `@autoflow/*`）均已接入
> `release.yml` lockstep 发布矩阵；桌面执行器（`apps/executor-desktop`）独立走
> `desktop-v*` tag 与 `.github/workflows/release-desktop.yml`。本地演练（不真发布）：
> `npm publish --access public --dry-run`（node 包）、
> `python -m build --wheel`（python 包，产物 `dist/` 已 gitignore）。

## 概述

AutoCodeFlow 支持 Python 和 Node.js 两种执行器。每个执行器通过 `manifest` 文件声明自身能力；任务脚本通过执行器注入的环境变量获取执行上下文和触发参数。

## 注入的环境变量

执行器运行任务时，只向子进程注入任务作用域变量，避免泄露执行器密钥：

| 变量名 | 说明 | 示例值 |
|--------|------|--------|
| `TASK_ID` | 当前任务的唯一标识 | `task_abc123` |
| `TASK_NAME` | 当前任务名称 | `fetch_data` |
| `EXECUTION_ID` | 本次执行记录的唯一标识 | `exec_xyz789` |
| `AUTOFLOW_<KEY>` | 触发参数，按参数名转大写后注入。**字符串是裸值**（不加引号），数字/布尔/数组/对象是对应 JSON 字面量 | `AUTOFLOW_SOURCE_URL=https://api.example.com` |
| `AUTOFLOW_PARAMS_JSON` | 整个参数的 JSON 对象（A-11R 起，协议 v5）。**需要精确类型时读它**：逐键通道的值恒为字符串，无法区分字符串 `"true"` 与布尔 `true` | `AUTOFLOW_PARAMS_JSON={"limit":100}` |
| `AUTOFLOW_ADMIN_API_URL` | Admin API 基地址（非机密路由信息，N23 起注入） | `AUTOFLOW_ADMIN_API_URL=http://admin-api:3105` |
| `AUTOFLOW_CALLBACK_TOKEN` | 本次执行的一次性回调 token（`v1.` HMAC，绑定 executionId、随 TTL 过期，N23 起注入） | `AUTOFLOW_CALLBACK_TOKEN=v1.<uuid>.<exp>.<hmac>` |
| `AUTOFLOW_EXECUTOR_ADDRESS` | 当前执行器注册地址（非机密路由信息，N27 起注入；SDK 经 `ctx.executorAddress`（Node）/ `ctx.executor_address`（Python）暴露并自动填入回调请求） | `AUTOFLOW_EXECUTOR_ADDRESS=executor-node:8002` |
| `AUTOFLOW_DEVICE_FINGERPRINT` | 当前执行器的稳定安装身份（非机密，协议 v6 起注入；SDK 经 `ctx.deviceFingerprint`（Node）/ `ctx.device_fingerprint`（Python）暴露并自动填入回调请求）。**回调的行身份**——两台执行器共用同一地址时（pull 模式允许），仅靠地址无法判断回调来自哪一行 | `AUTOFLOW_DEVICE_FINGERPRINT=<64 位小写十六进制>` |

例如触发参数 `{ "source_url": "https://api.example.com", "limit": 100 }` 会注入为：

```bash
AUTOFLOW_SOURCE_URL=https://api.example.com
AUTOFLOW_LIMIT=100
```

参数值的注入形态（协议 v5 起）：

| 参数值 | `AUTOFLOW_<KEY>` | 说明 |
|--------|------------------|------|
| `"欧盟"`（字符串） | `欧盟` | **裸值**，直接 `os.environ[...]` 读即可 |
| `""`（空串） | 空串 | 是**假值**——`if os.environ.get(...)` 判断正确 |
| `100`（数字） | `100` | JSON 字面量 |
| `true`（布尔） | `true` | JSON 字面量（**不是** Python 的 `True`） |
| `["a",1]` | `["a",1]` | 紧凑 JSON，与 Node `JSON.stringify` 逐字节一致 |

> ⚠️ **历史坑（2026-10-02 ~ 10-14，A-11）**：那段时间执行器把**所有**参数值都做了
> JSON 序列化，**字符串也带上一对首尾双引号**——`{"region":"欧盟"}` 注入成
> `AUTOFLOW_REGION='"欧盟"'`，按本文档裸读的脚本直接报错，空串更会变成 `'""'`
> （一个**真值**）。生产实证：`tk-ship-notify` 因此静默停摆 12 天。
> 协议 v5（A-11R）已恢复字符串裸值；仍停留在 A-11 版本的执行器需升级。SDK 的
> `from_env()` / `getParam()` 对两种形态都做了容错。

在脚本中读取示例：

```python
import os

task_id = os.environ["TASK_ID"]
execution_id = os.environ["EXECUTION_ID"]
source_url = os.environ["AUTOFLOW_SOURCE_URL"]
limit = int(os.environ.get("AUTOFLOW_LIMIT", "100"))
```

> 执行结果回调仍由执行器进程统一处理，任务脚本无需自行上报。但自 N23 起，任务脚本可以**安全地主动回调 Admin API**（如 `POST /api/executions/callback` 上报中间进度、或使用 SDK 的回调客户端——Node `ctx.http` / Python `ctx.callback`，见上方 SDK 矩阵）：执行器会注入仅绑定**本次执行**的一次性 token（`AUTOFLOW_CALLBACK_TOKEN`）、Admin API 地址（`AUTOFLOW_ADMIN_API_URL`）与执行器注册地址（`AUTOFLOW_EXECUTOR_ADDRESS`，N27）。该 token 由执行器侧密钥派生 HMAC 签名（优先 `EXECUTION_CALLBACK_SECRET`，其次注册时下发的 per-executor tokenHash，最后执行器共享 token，N26），只能用于本 `executionId` 的回调且随任务超时+15 分钟宽限过期；执行器共享 token 本身依旧绝不进入任务子进程（SEC-01）。旧版执行器不注入这些变量，任务脚本应通过能力探测判断回调是否可用——**分语言判据**（N39，第十轮修正：python `TaskContext` 没有 `ctx.http` 属性，照 Node 写法会直接 `AttributeError`）：Node 用 `ctx.http.enabled`（不可用时原因见 `ctx.http.disabledReason`）；Python 用 `ctx.callback.enabled`（见下方 Python 专节示例）。
>
> **多节点部署约束（N26）**：若各执行器使用独立 `--secret` 安装，per-execution 回调 token 以注册时下发的 tokenHash 为签名密钥，Admin API 按地址回查同一值验签。管理员在后台**轮换执行器 token 后**无需重启执行器：executor-node 在下一次出站请求收到 401 时即时以注册凭证重取并对齐新密钥（R10，默认 ≤30s）；executor-python 自 R11 起同样具备 401 即时自愈（`request_with_self_heal`：出站心跳 401 时立即重取并对齐新 Token 与 tokenHash，重试原心跳恰一次），两端收敛均 ≤ 一个心跳间隔（默认 30s）。窗口期内以旧密钥签发的任务回调 token 会验签失败（401）。若两端都配置了相同的 `EXECUTION_CALLBACK_SECRET`，则始终优先使用该密钥，不受轮换影响。

## 任务级调度策略

平台任务配置支持独立于 manifest 的运行策略，用于覆盖具体任务实例的调度、超时和重试行为：

| 字段 | 单位/格式 | 说明 |
|------|-----------|------|
| `timeoutSeconds` | 秒 | 推荐字段，任务执行超过该时长后执行器终止进程并上报超时；旧字段 `timeout` 仍兼容 |
| `timezone` | IANA 时区 | 仅 Cron 任务使用，例如 `Asia/Shanghai`、`UTC`；留空使用服务端默认时区 |
| `maxRetry` | 次数 | 重试预算（0–10）：服务端 `attempts = Math.max(1, maxRetry)`，即 `0` 表示不重试（仅 1 次尝试），`1` 表示最多尝试 1 次（不额外重试） |
| `retryDelay` | 秒 | 队列指数退避的起始延迟，`0` 表示不配置 backoff |
| `requirements` | 字符串数组 | 任务级依赖声明（W-21）。python runtime → 执行器建 per-task venv 并 `uv pip install`（executor-python）；node runtime → 执行器安装 npm 包（executor-node）。仅 entrypoint（打包）任务生效，glue 脚本任务忽略。空数组/null 表示无额外依赖；拒绝以 `-` 开头的 option 形条目 |

Python SDK 同时支持 snake_case 与 API camelCase，并会归一化到 API 字段：

```python
from autoflow_sdk.models import TaskConfig

config = TaskConfig(
    name="weekday-report",
    runtime="python",
    entrypoint="tasks/report.py",
    timeout_seconds=300,
    timezone="Asia/Shanghai",
    max_retry=3,
    retry_delay=15,
)

assert config.timeout == 300
assert config.timeoutSeconds == 300
```

Node/API payload 推荐使用 camelCase：

```json
{
  "timeoutSeconds": 300,
  "timezone": "Asia/Shanghai",
  "maxRetry": 3,
  "retryDelay": 15
}
```

> 注意：SDK HTTP client 的 `timeout` / `timeoutMs` 表示请求超时；任务执行超时请使用 `timeoutSeconds`（或兼容旧字段 `timeout`）。manifest 中的 `timeout` 是任务模板默认值，平台任务配置可按实例覆盖。

## manifest.yaml 格式

`manifest.yaml` 用于向平台声明执行器支持的任务类型和参数结构。

```yaml
# manifest.yaml
name: my-python-executor          # 执行器唯一名称
version: "1.0.0"                  # 版本号
runtime: python                   # 运行时类型：python | node
description: "数据处理执行器"      # 执行器描述

tasks:
  - name: fetch_data              # 任务名称（全局唯一建议加前缀）
    description: "从外部 API 拉取数据并存储"
    entry: tasks/fetch_data.py    # 入口文件路径（相对于执行器根目录）
    timeout: 300                  # 超时秒数（默认 60）
    params:                       # 参数 Schema（JSON Schema 子集）
      - name: source_url
        type: string
        required: true
        description: "数据源 URL"
      - name: limit
        type: integer
        required: false
        default: 100
        description: "最大拉取条数"

  - name: process_data
    description: "清洗并转换数据"
    entry: tasks/process_data.py
    timeout: 600
    params:
      - name: input_file
        type: string
        required: true
      - name: output_format
        type: string
        required: false
        default: "json"
        enum: ["json", "csv", "parquet"]
```

## manifest.json 格式

与 `manifest.yaml` 等价，适用于偏好 JSON 的场景：

```json
{
  "name": "my-node-executor",
  "version": "1.0.0",
  "runtime": "node",
  "description": "Node.js 通用执行器",
  "tasks": [
    {
      "name": "send_notification",
      "description": "发送通知消息",
      "entry": "tasks/sendNotification.js",
      "timeout": 30,
      "params": [
        {
          "name": "channel",
          "type": "string",
          "required": true,
          "description": "通知渠道（email/sms/webhook）",
          "enum": ["email", "sms", "webhook"]
        },
        {
          "name": "message",
          "type": "string",
          "required": true,
          "description": "消息内容"
        },
        {
          "name": "recipients",
          "type": "array",
          "required": true,
          "description": "收件人列表"
        }
      ]
    }
  ]
}
```

## Python SDK 使用示例

### 安装

Python 执行器会直接运行任务脚本；如果任务需要第三方依赖，请在 manifest 的 `requirements` 中声明，或在执行器镜像中预装。

### 基础任务脚本（tasks/fetch_data.py）

```python
import os
import json
import requests
from typing import Any


def main() -> dict[str, Any]:
    """
    任务入口函数，平台调用此函数执行任务。
    返回值会作为执行结果记录到平台。
    """
    # 读取平台注入的上下文
    task_id = os.environ["TASK_ID"]
    task_name = os.environ.get("TASK_NAME", "")
    execution_id = os.environ["EXECUTION_ID"]

    print(f"Starting task={task_id} name={task_name} execution={execution_id}")

    # 从 AUTOFLOW_ 参数中获取配置
    source_url = os.environ["AUTOFLOW_SOURCE_URL"]
    limit = int(os.environ.get("AUTOFLOW_LIMIT", "100"))

    # 执行业务逻辑
    response = requests.get(source_url, params={"limit": limit}, timeout=30)
    response.raise_for_status()
    data = response.json()

    # 记录中间进度（可选）：stdout/stderr 会被执行器采集为执行日志
    print("progress=50% 数据拉取完成，开始处理")

    processed = [{"id": item["id"], "value": item["value"]} for item in data]

    print(f"Task completed, processed {len(processed)} records")

    return {
        "success": True,
        "count": len(processed),
        "data": processed[:10],
    }


if __name__ == "__main__":
    result = main()
    print(json.dumps(result, ensure_ascii=False))
```

### 错误处理示例

```python
import os
import logging

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


def main() -> dict:
    try:
        result = do_work()
        return {"success": True, "result": result}
    except ValueError as e:
        logger.error("参数错误: %s", e)
        # 抛出异常会被执行器捕获并通过回调将执行状态置为 FAILED
        raise
    except Exception:
        logger.exception("任务执行异常")
        raise


def do_work() -> dict:
    required_field = os.environ.get("AUTOFLOW_REQUIRED_FIELD")
    if not required_field:
        raise ValueError("缺少必填参数 required_field")
    return {"processed": True, "required_field": required_field}
```

### 任务内回调 Admin API（Python SDK，N23 per-execution token）

`autoflow_sdk` 的 `TaskContext.from_env()` 会自动识别执行器注入的
`AUTOFLOW_ADMIN_API_URL` + `AUTOFLOW_CALLBACK_TOKEN` + `AUTOFLOW_EXECUTOR_ADDRESS`
三个变量，将它们暴露为 `ctx.admin_api_url` / `ctx.callback_token` /
`ctx.executor_address` 专用字段（**不会**混入 `ctx.params`，避免任务参数被
凭证与路由信息污染），并提供 `ctx.callback` 回调客户端与
`ctx.report_success()` / `ctx.report_failure()` 便捷方法。

回调凭证齐备时 `ctx.callback.enabled` 为 `True`；旧版执行器（或未注入凭证的
手动运行环境）下客户端处于 disabled 状态，任何上报调用都会抛出
`CallbackDisabledError` 并指明缺失的变量——任务脚本应先用
`ctx.callback.enabled` 判断，再决定是否主动回调。

```python
from autoflow_sdk import TaskContext, CallbackDisabledError


def main() -> dict:
    ctx = TaskContext.from_env()

    if not ctx.callback.enabled:
        # 旧版执行器未注入回调凭证：跳过主动回调，结果仍由执行器统一上报
        ctx.log.warning("callback capability unavailable on this executor")
        return {"ok": True}

    try:
        rows = do_work()
        # 例：向平台回报一次成功回调（POST /api/executions/callback）。
        # executionId / executorAddress 由 SDK 自动补齐；summary 写入 logs 字段。
        ctx.report_success(summary=f"{rows} rows written", duration_ms=1234)
        return {"ok": True, "rows": rows}
    except Exception as e:
        # 失败上报：error 映射为 errorMessage（截断至 4 KB），
        # failure_reason 取 admin-api 的 ExecutionFailureReason 枚举
        # （默认 script_error，可选 timeout / killed / unknown 等）。
        ctx.report_failure(e, failure_reason="script_error")
        raise


if __name__ == "__main__":
    main()
```

回调请求体与 Node SDK 完全一致，遵循 `CallbackItemDto` 字段
（`executionId` / `status: success|failed` / `executorAddress` /
`deviceFingerprint` / `exitCode` / `logs` / `errorMessage` /
`failureReason` / `durationMs` / `artifacts` / `result`）。需要更细粒度控制（如批量
上报或自定义字段）时，可直接使用底层客户端：

```python
from autoflow_sdk import TaskContext

ctx = TaskContext.from_env()  # 与上一段示例同一个 ctx；片段里显式给出，避免「ctx 从哪来」的歧义
ctx.callback.report([
    {"status": "success", "durationMs": 800},
])  # executionId / executorAddress 自动补齐，显式书写的值不会被覆盖
```

> 注意：per-execution token 只对 `POST /api/executions/callback` 的回调鉴权
> 有意义，不能访问其他需要用户 JWT 的管理端点；它绑定单次 execution 且随任务
> 超时+15 分钟宽限过期，任何越权或过期使用都会被 Admin API 拒绝（401，
> fail-closed）。执行器共享 token 本身绝不进入任务子进程（SEC-01）。

## Node.js SDK 使用示例

### 基础任务脚本（tasks/sendNotification.js）

```javascript
const axios = require('axios');

/**
 * 任务入口函数，平台以 module.exports 方式调用。
 * 返回 Promise，resolve 的值作为执行结果。
 */
async function main() {
  // 读取平台注入的上下文
  const taskId = process.env.TASK_ID;
  const taskName = process.env.TASK_NAME || '';
  const executionId = process.env.EXECUTION_ID;

  console.log(`Starting task=${taskId} name=${taskName} execution=${executionId}`);

  const channel = process.env.AUTOFLOW_CHANNEL;
  const message = process.env.AUTOFLOW_MESSAGE;
  const recipients = (process.env.AUTOFLOW_RECIPIENTS || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  if (!channel || !message || !recipients.length) {
    throw new Error('缺少必填参数: channel, message, recipients');
  }

  const results = await Promise.allSettled(
    recipients.map((recipient) => sendMessage(channel, recipient, message))
  );

  const succeeded = results.filter((r) => r.status === 'fulfilled').length;
  const failed = results.filter((r) => r.status === 'rejected').length;

  console.log(`progress=100% Done: ${succeeded} succeeded, ${failed} failed`);

  return {
    success: failed === 0,
    total: recipients.length,
    succeeded,
    failed,
  };
}

async function sendMessage(channel, recipient, message) {
  switch (channel) {
    case 'webhook':
      await axios.post(recipient, { message }, { timeout: 10000 });
      break;
    case 'email':
      // 调用邮件服务...
      break;
    default:
      throw new Error(`不支持的渠道: ${channel}`);
  }
}

module.exports = main;
```

### 使用 TypeScript（tasks/processData.ts）

```typescript
interface TaskResult {
  success: boolean;
  outputFile: string;
  rowCount: number;
}

export default async function main(): Promise<TaskResult> {
  const inputFile = process.env.AUTOFLOW_INPUT_FILE;
  const outputFormat = process.env.AUTOFLOW_OUTPUT_FORMAT || 'json';

  if (!inputFile) {
    throw new Error('缺少必填参数: input_file');
  }

  const outputFile = await processFile(inputFile, outputFormat);

  return {
    success: true,
    outputFile,
    rowCount: 1000,
  };
}

async function processFile(input: string, format: string): Promise<string> {
  // 实际处理逻辑...
  return `output.${format}`;
}
```

### 任务内回调 Admin API（N23，per-execution token）

`@autocodeflow/sdk` 的 `TaskContext.fromEnv()` 会自动识别执行器注入的
`AUTOFLOW_ADMIN_API_URL` + `AUTOFLOW_CALLBACK_TOKEN`，此时 `ctx.http` 直接可用；
token 仅授权对**本次 executionId** 的回调，过期或越权会被 Admin API 拒绝（401）。

```typescript
import { TaskContext } from '@autocodeflow/sdk';

export default async function main() {
  const ctx = TaskContext.fromEnv();

  if (!ctx.http.enabled) {
    // 旧版执行器未注入回调凭证：跳过主动回调，结果仍由执行器统一上报
    ctx.logger.warn('callback capability unavailable on this executor');
    return { ok: true };
  }

  // 例：向平台回报一次执行结果回调。请求体每条必须携带本 execution 的
  // executionId（服务端按 token 绑定的 executionId 校验）；executorAddress
  // 由 ctx.http 自动用执行器注入的 AUTOFLOW_EXECUTOR_ADDRESS 补齐，
  // 无需硬编码（N27）——手写时请用 ctx.executorAddress，地址随部署
  // 变化，硬编码必然在重注册后 mismatch。
  await ctx.http.post('/api/executions/callback', [
    {
      executionId: ctx.executionId,
      status: 'success',
      durationMs: 1234,
    },
  ]);

  // 显式书写同样可行：
  // await ctx.http.post('/api/executions/callback', [
  //   {
  //     executionId: ctx.executionId,
  //     status: 'success',
  //     executorAddress: ctx.executorAddress,
  //     durationMs: 1234,
  //   },
  // ]);

  return ctx.success('callback delivered');
}
```

> 注意：per-execution token 只对 `POST /api/executions/callback` 的回调鉴权有意义，
> 不能访问其他需要用户 JWT 的管理端点；也不要将其持久化或跨执行复用——它绑定
> 单次 execution 且会过期，任何越权使用都会 fail-closed。

## 执行器注册与任务包上传流程

执行器采用**自注册 + 心跳保活**机制，无需在后台手工上传执行器 manifest：

1. **接入执行器**：在管理后台「执行器管理 → 安装向导」（`/executors/install`，ADMIN）复制一键安装命令，或在目标主机部署 `executor-node` / `executor-python` / `executor-desktop` 并配置 `ADMIN_API_URL` 与 `EXECUTOR_SECRET`。
2. **自动注册与能力上报**：执行器启动后向 `POST /api/executors/register` 自注册，自动上报支持的运行时（`node` / `python` / `shell`）、协议版本、设备指纹及并发上限，并按心跳周期持续保活（NAT/内网可设 `EXECUTOR_PULL_MODE=true` 免开放入站端口）。
3. **部署任务代码**：
   - 轻量脚本可直接在「任务管理 → 新建任务」粘贴 Glue 脚本或从官方模板实例化；
   - 带第三方依赖或需要 `manifest.yaml` 的打包任务，将 `manifest.yaml` 置于 zip 包根目录，通过管理后台「应用管理」或 `POST /api/applications/upload`（亦可用 `acf app upload`）上传后关联到任务。
