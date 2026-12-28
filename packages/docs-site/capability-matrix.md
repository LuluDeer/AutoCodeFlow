# 能力矩阵（Node.js / Python 双 SDK 对照）

> 重组自 [docs/sdk-guide.md「能力矩阵」](https://github.com/LuluDeer/AutoCodeFlow/blob/main/docs/sdk-guide.md)。
> 每项断言均标注证据文件路径；矩阵之后逐条解释差异。✅=两侧等价，
> ⚠️=有差异（差异格说明语义）。

| 能力项 | Node `@autocodeflow/sdk` | Python `autoflow-sdk` | 状态 |
| --- | --- | --- | --- |
| **http: get/post/put/delete** | ✅ `HttpClient.get/post/put/delete`（泛型返回已解包 body） — `packages/autocodeflow-node-sdk/src/http-client.ts` | ✅ `HttpClient.get/post/put/delete` + **Async 双版本**（返回 `httpx.Response`，`raise_for_status` 已做） — `packages/autoflow-sdk/autoflow_sdk/http.py` | ⚠️ py 多异步客户端；node 多 envelope 解包（见下） |
| **http: 默认超时** | 10 s（axios，注释对齐 py） — `packages/autocodeflow-node-sdk/src/http-client.ts` | 回调客户端 10 s（`callback.py`）；通用 `HttpClient` 30 s（`http.py`） | ⚠️ 通用客户端默认值不同（node 无独立通用客户端，10 s 全局） |
| **http: 错误类型可识别** | axios error 携带 `response.status`；拦截器把 envelope `message` 追加进 `error.message` — `packages/autocodeflow-node-sdk/src/http-client.ts` | ✅ `HttpClientError`（`httpx.HTTPStatusError` 子类，`isinstance` 可判 SDK 管辖错误；既有 `except httpx.HTTPStatusError` 零破坏） — `packages/autoflow-sdk/autoflow_sdk/http.py` | ✅ 对等 |
| **http: envelope 解包** | get/post/put/delete 全部自动解包 `{code,message,data}`（严格三元组） — `packages/autocodeflow-node-sdk/src/http-client.ts` | ⚠️ 仅 `CallbackClient.report` 解包（`unwrap_envelope`，同样严格三元组）；通用 `HttpClient` 返回原始 `httpx.Response` — `packages/autoflow-sdk/autoflow_sdk/callback.py` | ⚠️ node 通用客户端也解包，py 通用客户端不解（回调路径两侧一致严格） |
| **log: 级别** | `debug/info/warn/error` 四级（`console.*` + 内存 buffer） — `packages/autocodeflow-node-sdk/src/logger.ts` | `logging` 全级别（DEBUG/…/CRITICAL），stdout handler — `packages/autoflow-sdk/autoflow_sdk/logger.py` | ✅ 实用面等价（py 侧底层 logging 能力更宽） |
| **log: 结构化 buffer** | ✅ `getLogs()/clear()`，随 `ctx.success()/failure()` 进 `TaskResult.logs` — `logger.ts`、`context.ts` | ❌ 无内存 buffer（stdout/stderr 由执行器采集为执行日志） — `logger.py` | ⚠️ node 独有（执行器采集路径不同：executor-node 消费 handler 返回的 logs，executor-python 捕获 stdout） |
| **log: meta 字段** | ✅ `logger.info(msg, {meta})` 结构化元数据 | ❌ printf 风格（`ctx.log.info("%s", x)`） | ⚠️ node 独有；py 侧结构化信息走返回值 |
| **callback: report_success** | ✅ `ctx.reportSuccess({ summary?, durationMs? })` — `packages/autocodeflow-node-sdk/src/context.ts` | ✅ `ctx.report_success(summary=..., duration_ms=...)` — `packages/autoflow-sdk/autoflow_sdk/context.py` | ✅ 对等 |
| **callback: report_failure** | ✅ `ctx.reportFailure(error, { summary?, durationMs?, failureReason? })`（默认 `script_error`） — `packages/autocodeflow-node-sdk/src/context.ts` | ✅ `ctx.report_failure(error, summary=..., duration_ms=..., failure_reason=...)`（默认 `script_error`） — `packages/autoflow-sdk/autoflow_sdk/context.py` | ✅ 对等：两侧都在客户端做 12 项白名单早拒（node 抛 `TypeError`、py 抛 `ValueError`；白名单 = `protocol.json` 的 `failureReason.executorReportable`）。**差异只在抛错形态**：py 在 `report_failure` 内 `raise`，node 的 `reportFailure` 是**非 async** 方法、非法值**同步 throw**——`try { await f() } catch` 一致可用，`f().catch(...)` 接不到 |
| **callback: 批量/自定义字段** | ✅ `ctx.http.post('/api/executions/callback', [items])`（`executorAddress` 仅对 callback URL 自动补齐） — `packages/autocodeflow-node-sdk/src/http-client.ts` | ✅ `ctx.callback.report([items])`（每批 1–100 条，`executionId`/`executorAddress`/`deviceFingerprint` 自动补齐） — `packages/autoflow-sdk/autoflow_sdk/callback.py` | ✅ 对等 |
| **callback: 截断上限** | ✅ `ERROR_MESSAGE_MAX_LENGTH=4096` / `LOGS_MAX_LENGTH=512_000`（UTF-16 代理对安全截断，与 py 同值） — `packages/autocodeflow-node-sdk/src/context.ts` | 同值常量（UTF-16 code unit 截断，不拆代理对） — `packages/autoflow-sdk/autoflow_sdk/callback.py` | ✅ 对等 |
| **callback: 不可用异常** | 请求方法 rejects `HttpClientDisabledError`（继承 `Error`，包入口已导出，原因含缺失变量名） — `packages/autocodeflow-node-sdk/src/http-client.ts` | `CallbackDisabledError`（原因含缺失变量名） — `packages/autoflow-sdk/autoflow_sdk/callback.py` | ✅ 语义等价 fail-closed（各自导出专用错误类） |
| **env 注入: AUTOFLOW_\* 参数** | ✅ `ctx.getParam(key, fallback?)` 优先读 `AUTOFLOW_PARAMS_JSON`（**真实类型**），旧执行器回落逐键 `AUTOFLOW_<KEY>` 并做尽力而为的类型还原；`process.env.AUTOFLOW_X` 直读仍可用（字符串裸值） — `context.ts` | ✅ `from_env()` 优先读 `AUTOFLOW_PARAMS_JSON` 归一化为 `ctx.params`（小写键）；旧执行器回落逐键通道（含旧版引号形态容错） — `context.py` | ✅ 语义对等（协议 v5 起两端都优先类型化通道；差异：py 收敛进 `ctx.params`，node 走 `ctx.getParam()` 且允许直读 env） |
| **env 注入: 凭证三件套** | ✅ `AUTOFLOW_ADMIN_API_URL`+`AUTOFLOW_CALLBACK_TOKEN`→enabled；`AUTOFLOW_EXECUTOR_ADDRESS`→`ctx.executorAddress`；legacy `ADMIN_API_URL`/`EXECUTOR_TOKEN` 优先 — `packages/autocodeflow-node-sdk/src/context.ts` | ✅ 同名三键→`ctx.admin_api_url`/`callback_token`/`executor_address` 专用字段，**绝不混入 params**（泄漏面）；`repr`/`to_dict` 均脱敏 — `packages/autoflow-sdk/autoflow_sdk/context.py` | ✅ 语义对等（差异：node 有 legacy 变量回退，py 无——py 执行器标准注入 `AUTOFLOW_*`，无需 legacy 兼容） |
| **env 注入: 缺变量行为** | `fromEnv()` 缺 `EXECUTION_ID`/`TASK_ID`/`TASK_NAME` **抛错** — `packages/autocodeflow-node-sdk/src/context.ts` | `from_env()` 缺失回落 `"unknown"` — `packages/autoflow-sdk/autoflow_sdk/context.py` | ⚠️ node 严格抛错 vs py 宽松兜底（node 语境下 fromEnv 抛错在 worker 侧早失败更利于排障；py 脚本形态常见手工直跑，兜底更友好） |
| **可靠性层: 重试 + 熔断** | ✅ **有自动重试**：幂等方法（`GET`/`HEAD`/`OPTIONS`）在 `429/500/502/503/504` 与网络层错误上重试 `maxRetries=3`（**总 4 次尝试**），指数退避 `1s→2s→4s` 封顶 `30s` 并与 `Retry-After` 取大；**终态回调 POST（`/api/executions/callback`）也重试**（豁免 `safeMethodsOnly`，任何 `≥500` + 429 + 网络层错误，单次等待封顶 `CALLBACK_MAX_WAIT_MS=5s`）；另有进程内熔断器（连续 5 次可熔断失败 → open 60s → half-open 单探测）。`new HttpClient(..., {retry: null})` 归一为 `maxRetries:0` + `breakerEnabled:false`（零重试 + 不熔断），`{retry: undefined}` 才是走默认 — `http-client.ts`（`DEFAULT_HTTP_RETRY` / `normalizeRetry` / `send()`） | ⚠️ **分两条通道**：通用 `HttpClient`/`AsyncHttpClient` **无自动重试**（单实例复用连接池，超限抛 `ResponseTooLargeError`）；但 `CallbackClient.report()` **有**有界重试——`CALLBACK_MAX_ATTEMPTS=3`（总 3 次尝试）、5xx/429 + `httpx.TransportError`、退避 `0.5s` 起封顶 `2s` + 抖动、尊重 `Retry-After`（封顶 5s），4xx 单发即抛 — `callback.py` | ⚠️ 两侧**都有**回调重试（node 4 次 / py 3 次，两边都封顶 5s 等待）；差别在：node 的**通用**方法也重试 + 有熔断器，py 通用客户端不重试、无熔断。写跨语言任务时按「最少」的那一侧设计，别把重试次数当契约 |
| **禁用语义: 构造** | disabled 客户端可构造（不建 axios 实例），`enabled=false` + `disabledReason` — `packages/autocodeflow-node-sdk/src/http-client.ts` | 同构：可构造、`enabled=False` + `disabled_reason` — `packages/autoflow-sdk/autoflow_sdk/callback.py` | ✅ 对等 |
| **错误传播: envelope message** | 拦截器把 4xx/5xx envelope `message`（string）追加进 `error.message` — `packages/autocodeflow-node-sdk/src/http-client.ts` | 4xx/5xx 抛 `HTTPStatusError`，message（str 或 str[]）进异常文案 — `packages/autoflow-sdk/autoflow_sdk/callback.py` | ⚠️ 小分歧：node 只采纳 string message；py 兼容 message 数组 join。对 admin-api 实际响应（string message）行为一致——见 `contract.knownDivergence` 注记 |
| **models / 协议模型** | ❌ 无（类型定义在 `types.ts`，`TaskResult` 结构化输出） — `packages/autocodeflow-node-sdk/src/types.ts` | ✅ pydantic 模型（`TaskConfig`/`ExecuteRequest`/`ExecuteResult`，snake/camel 归一化） — `packages/autoflow-sdk/autoflow_sdk/models.py` | ⚠️ py 独有（供执行器/消费方导入校验协议体；node 执行器走独立校验，SDK 不承担） |
| **结果构造器** | ✅ `ctx.success(msg, output)` / `ctx.failure(msg, output)`（自动附 logs） — `packages/autocodeflow-node-sdk/src/context.ts` | `TaskResult.ok()/fail()`（独立类，非 ctx 方法） — `packages/autoflow-sdk/autoflow_sdk/result.py` | ✅ 实用面等价（形态不同） |
| **Artifacts 目录感知** | ❌（`AUTOFLOW_ARTIFACTS_DIR` 由执行器注入，SDK 未包装） | ❌ 同 | ✅ 对等缺口（执行器直接注入 env，任务 `os.environ`/`process.env` 直读即可；SDK 包装留后续需求） |

## 差异逐条说明与裁定

1. **node 无独立通用 HTTP 客户端**：node 侧 `HttpClient` 一身二职（admin
   回调 + 通用请求），py 侧拆成 `HttpClient/AsyncHttpClient`（通用，
   返回原始 Response）与 `CallbackClient`（回调专用，解包 envelope）。
   行为后果：node 的 `ctx.http.get()` 拿到的 body 已解包，py 的
   `HttpClient.get()` 拿到的是原始 httpx Response（含 envelope）。任务
   代码若跨语言移植，注意这一格。**不收敛裁定**：py 返回 Response 对象
   是刻意的（保留 headers/status 全量信息），收敛会破坏既有任务。
2. **信封拆包严格度（已统一）**：四端（`acf-cli` / `mcp-server` /
   `@autocodeflow/sdk` / `autoflow-sdk`）的信封拆包判据已完全一致：
   **载荷是对象、含 `data` 键、且 `code` 为数值**（`message` 不再参与判定）；
   [packages/contract-fixtures/contract.json](https://github.com/LuluDeer/AutoCodeFlow/blob/main/packages/contract-fixtures/contract.json)
   的 `knownDivergence` 仅保留为早期旧版 cli/mcp 宽松启发式的历史档案。详见[契约页](contract)。
3. **failureReason 校验位置**：**两侧都在客户端早拒**，白名单同源
   （`packages/executor-protocol/protocol.json` 的
   `failureReason.executorReportable`，12 项；admin 枚举全集 15 项 = 可上报
   12 + admin 内部专用 3 项：`stale_recovered` / `application_missing` /
   `never_dispatched`，上报方不得使用）：py 抛 `ValueError`，node 抛
   `TypeError`。**唯一差异是抛错形态**：node 的 `reportFailure` 是非 `async`
   方法，非法值**同步 throw**（`ctx.reportFailure(...).catch(...)` 接不到）；
   `try { await ctx.reportFailure(...) } catch {}` 两侧写法一致。
4. **可靠性层（重试 + 熔断）**：node 侧默认开启（幂等方法 + 终态回调
   POST 都有界重试，并带进程内熔断）；py 只有 `CallbackClient.report()` 有界
   重试（3 次尝试），通用 `HttpClient` 无重试；两侧都没有「按请求关闭重试」的
   参数（node 只在**构造期** `{retry: ...}` 生效）。**不收敛裁定**：node 多
   一层熔断是为「任务进程内直报终态、没有落盘重放兜底」这条路径兜底；py 执行器
   侧另有重试编排，SDK 层不再叠加。任务代码不要把重试次数当契约。
5. **缺变量行为**：node `fromEnv` 抛错 / py `from_env` 兜底 `"unknown"`。
   这是唯一的「失败模式」分歧；执行器恒注入三变量，实际执行不受影响，
   仅影响手工裸跑脚本的行为。
6. **双端对称性补齐**：
   - node 端提供 `reportSuccess` / `reportFailure` 便捷方法（对齐 Python 侧体验）——`context.ts`；
   - py 端提供 `HttpClientError` 可识别错误子类（继承 `httpx.HTTPStatusError`）——`autoflow_sdk/http.py`。

## 缺口与计划

- **任务参数类型还原（已落地）**：自协议 v5 起，两个执行器额外注入
  `AUTOFLOW_PARAMS_JSON`（完整 JSON 对象），两个 SDK 的 `from_env()` /
  `getParam()` 优先读取该通道并还原原始类型；逐键 `AUTOFLOW_<KEY>` 通道
  保留兼容（字符串裸值）。旧执行器（< v5）上 SDK 回落逐键通道并尽力还原类型。
- **node 侧 `TaskResult` → 平台结构化输出的契约固化**：node 任务返回值经
  worker 序列化上报，`TaskResult.output` 的 schema 尚未在 SDK 层校验，
  后续随运行时扩展一并评估。
- **Artifacts 目录 SDK 包装**（`AUTOFLOW_ARTIFACTS_DIR` helper）：
  按需评估，当前通过环境变量直接读写即可。
- **自动重试策略可插拔（构造期已支持）**：node 侧可通过 `{retry: {...}}`
  覆盖默认值或 `{retry: null}` 整体关闭；按请求级覆盖暂未开放。
