# @autocodeflow/sdk

<p><a href="#english"><b>English</b></a> · <a href="#中文"><b>中文</b></a></p>

> **Package**: `@autocodeflow/sdk` · **Version**: `2.7.0` <!-- x-release-please-version --> · **License**: `MIT` · **Runtime**: Node.js `>= 20`

## English

Official Node.js / TypeScript task SDK for AutoCodeFlow. It provides task context (`TaskContext`), structured logging (`TaskLogger`), and an Admin API callback/HTTP client (`HttpClient`), sharing the same callback contract as the Python SDK [`autoflow-sdk`](../autoflow-sdk/README.md). See the [SDK Guide](../../docs/sdk-guide.md) for the complete reference.

### Installation

```bash
npm install @autocodeflow/sdk
```

This package is built with `tsup` and ships CJS, ESM, and TypeScript declaration files (`dist/`).

> **Glue Script Boundary**: Inline Glue scripts execute directly in the executor's system runtime and **do not install `requirements`**. If your task imports `@autocodeflow/sdk`, deploy it as a Git/Zip application package or pre-install the dependency in the target executor runtime.

### Core Exports

| Export | Kind | Description |
| --- | --- | --- |
| `TaskContext` | Class | Initializes task context from executor environment variables, reads parameters, logs, and reports callbacks |
| `TaskLogger` | Class | Structured log collector supporting `debug` / `info` / `warn` / `error` |
| `HttpClient` | Class | Admin API HTTP / callback client with idempotent retries and circuit breaker enabled by default |
| `CircuitBreakerOpenError` | Error class | Fail-fast error thrown when the circuit breaker is open |
| `HttpClientDisabledError` | Error class | Fail-closed error thrown when invoking request methods without a callback base URL or token |
| `getErrorCode` / `getErrorParams` / `attachErrorCode` | Functions | Read or attach stable server error codes (`errorCode`) and interpolation parameters (`params`) |
| `normalizeRetry` / `DEFAULT_HTTP_RETRY` | Function / Constant | Normalize and validate retry configuration (`undefined` / `null` / custom object) |
| `ERROR_MESSAGE_MAX_LENGTH` / `LOGS_MAX_LENGTH` | Constants | Truncation limits for callback error messages (4096) and logs (512000 UTF-16 code units; logs may be slightly shorter, but a surrogate pair is never split) |
| `TaskEnv` / `TaskResult` / `LogEntry` / `LogLevel` / `HttpRetryConfig` / `HttpClientError` | Types | Full TypeScript contract type definitions |

### Quick Start

#### Task Context & Success Callback

Executors run task scripts as child processes. `TaskContext.fromEnv()` reads `EXECUTION_ID`, `TASK_ID`, `TASK_NAME`, and `AUTOFLOW_*` environment variables:

```ts
import { TaskContext } from '@autocodeflow/sdk';

export default async function main() {
  const ctx = TaskContext.fromEnv();
  const limit = ctx.getParam<number>('limit', 100);
  ctx.logger.info('task started', { executionId: ctx.executionId, limit });

  const rows = await doWork(limit);

  // Actively report back to Admin API; if callback credentials are not injected,
  // ctx.http.enabled is false and the executor reports the final outcome instead.
  if (ctx.http.enabled) {
    await ctx.reportSuccess({ summary: `report done: ${rows} rows`, durationMs: 1200 });
  }

  return ctx.success('all done', { rows });
}
```

#### Reporting Failures

`ctx.reportFailure(error, { failureReason })` validates `failureReason` locally against the allowed enum whitelist and throws `TypeError` synchronously on invalid values:

```ts
import { TaskContext } from '@autocodeflow/sdk';

export default async function main() {
  const ctx = TaskContext.fromEnv();
  try {
    await doWork();
    return ctx.success('done');
  } catch (err) {
    if (ctx.http.enabled) {
      await ctx.reportFailure(err, { failureReason: 'script_error' });
    }
    return ctx.failure('work failed');
  }
}
```

`reportSuccess()` / `reportFailure()` truncate the optional `summary` (`logs`) to `LOGS_MAX_LENGTH = 512000` **UTF-16 code units** (the JavaScript `String.length` budget). Truncation never splits a surrogate pair, so a summary containing astral characters (e.g. emoji) may end slightly shorter than the cap.

#### Standalone `HttpClient` with Retry & Circuit Breaker Control

```ts
import {
  HttpClient,
  CircuitBreakerOpenError,
  HttpClientDisabledError,
  getErrorCode,
  getErrorParams,
} from '@autocodeflow/sdk';

const http = new HttpClient(process.env.ADMIN_API_URL, process.env.EXECUTOR_TOKEN);

if (!http.enabled) {
  throw new Error(http.disabledReason);
}

try {
  const tasks = await http.get('/api/tasks');
  console.log(tasks);
} catch (err) {
  if (err instanceof CircuitBreakerOpenError || err instanceof HttpClientDisabledError) {
    throw err;
  }
  if (getErrorCode(err) === 'TASK_NOT_FOUND') {
    console.warn('task missing', getErrorParams(err));
  }
  throw err;
}
```

Retry and circuit breaker behavior:

- **Default policy**: Automatically retries idempotent methods (`GET` / `HEAD`, etc., `safeMethodsOnly: true`) on `429/500/502/503/504` or network errors with `maxRetries = 3` (up to 4 total attempts), exponential backoff `1s → 2s → 4s` (capped at `30s`), honoring `Retry-After`, with the circuit breaker enabled.
- **Non-idempotent protection**: `POST` / `PUT` / `DELETE` are never implicitly retried to prevent duplicate side effects (the direct callback reporting channel provides its own bounded retry).
- **Explicit opt-out**: Passing `new HttpClient(baseURL, token, traceId, executorAddress, { retry: null })` normalizes via `normalizeRetry(null)` to `{ ...DEFAULT_HTTP_RETRY, maxRetries: 0, breakerEnabled: false }`. Omitting `options` or passing `{ retry: undefined }` keeps defaults; pass `{ retry: { maxRetries: 0 } }` to disable retries while keeping the circuit breaker enabled.

### Executor-Injected Environment Variables

| Variable | Description | Example |
| --- | --- | --- |
| `TASK_ID` | Unique identifier of the current task | `task_abc123` |
| `TASK_NAME` | Name of the current task | `fetch_data` |
| `EXECUTION_ID` | Unique identifier of the current execution record | `exec_xyz789` |
| `AUTOFLOW_<KEY>` | Trigger parameter (uppercase key); strings are raw values, other types are JSON literals | `AUTOFLOW_SOURCE_URL=https://api.example.com` |
| `AUTOFLOW_PARAMS_JSON` | Full JSON object of trigger parameters; `ctx.getParam()` reads this first to preserve types | `AUTOFLOW_PARAMS_JSON={"limit":100}` |
| `AUTOFLOW_ADMIN_API_URL` | Admin API base URL | `AUTOFLOW_ADMIN_API_URL=http://admin-api:3105` |
| `AUTOFLOW_CALLBACK_TOKEN` | One-time callback token bound to `executionId` (with expiration and HMAC signature) | `AUTOFLOW_CALLBACK_TOKEN=v1.<uuid>.<exp>.<hmac>` |
| `AUTOFLOW_EXECUTOR_ADDRESS` | Registered address of the current executor (automatically populated into callbacks) | `AUTOFLOW_EXECUTOR_ADDRESS=executor-node:8002` |
| `AUTOFLOW_DEVICE_FINGERPRINT` | Stable executor installation fingerprint (64-char lowercase hex, automatically populated into callbacks) | `AUTOFLOW_DEVICE_FINGERPRINT=<64-hex>` |

For local debugging, explicitly setting `ADMIN_API_URL`, `EXECUTOR_TOKEN`, and `TRACE_ID` is also supported.

### Development & Release

```bash
cd packages/autocodeflow-node-sdk
npm install
npm test
npm run lint
npm run build
npm publish --access public --dry-run
```

- **Versioning**: Shares the **lockstep** major version line with `autoflow-sdk`, `autocodeflow-mcp-server`, and `@autocodeflow/cli` (see the package header above).
- **Release pipeline**: Automated via [.github/workflows/release.yml](../../.github/workflows/release.yml), publishing to npmjs after version-consistency verification on `vX.Y.Z` tags.

---

## 中文

AutoCodeFlow Node.js / TypeScript 任务 SDK，提供任务上下文（`TaskContext`）、结构化日志（`TaskLogger`）与 Admin API 回调客户端（`HttpClient`），与 Python SDK [`autoflow-sdk`](../autoflow-sdk/README.md) 共用同一回调契约。完整说明见 [SDK 使用指南](../../docs/sdk-guide.md)。

### 安装

```bash
npm install @autocodeflow/sdk
```

本包通过 `tsup` 输出 CJS、ESM 与 TypeScript 类型声明（`dist/`）。

> **Glue 脚本边界**：Glue 内联脚本直接运行在执行器的系统运行时中，**不安装 `requirements`**。若任务代码需要引入 `@autocodeflow/sdk`，请使用 Git/Zip 应用包渠道或在目标执行器运行环境中预装依赖。

### 核心导出

| 导出符号 | 类型 | 说明 |
| --- | --- | --- |
| `TaskContext` | 类 | 从执行器环境变量初始化任务上下文，读取参数、写日志并主动回调 |
| `TaskLogger` | 类 | 结构化日志收集器，支持 `debug` / `info` / `warn` / `error` |
| `HttpClient` | 类 | Admin API HTTP / 回调客户端，默认带幂等重试与熔断器 |
| `CircuitBreakerOpenError` | 错误类 | 熔断器打开时快速失败抛出的错误 |
| `HttpClientDisabledError` | 错误类 | 缺少回调基址或令牌时调用请求方法抛出的错误（fail-closed） |
| `getErrorCode` / `getErrorParams` / `attachErrorCode` | 函数 | 读取或附加服务端稳定错误码（`errorCode`）与插值参数（`params`） |
| `normalizeRetry` / `DEFAULT_HTTP_RETRY` | 函数 / 常量 | 归一化并校验重试配置（`undefined` / `null` / 自定义对象） |
| `ERROR_MESSAGE_MAX_LENGTH` / `LOGS_MAX_LENGTH` | 常量 | 回调错误消息（4096）与日志（512000 个 UTF-16 code unit；日志可能略短，但不拆代理对）截断上限 |
| `TaskEnv` / `TaskResult` / `LogEntry` / `LogLevel` / `HttpRetryConfig` / `HttpClientError` | 类型 | 完整 TypeScript 契约类型定义 |

### 快速开始

#### 任务上下文与成功回调

任务脚本由执行器以子进程方式运行，`TaskContext.fromEnv()` 读取 `EXECUTION_ID`、`TASK_ID`、`TASK_NAME` 与 `AUTOFLOW_*` 环境变量：

```ts
import { TaskContext } from '@autocodeflow/sdk';

export default async function main() {
  const ctx = TaskContext.fromEnv();
  const limit = ctx.getParam<number>('limit', 100);
  ctx.logger.info('task started', { executionId: ctx.executionId, limit });

  const rows = await doWork(limit);

  // 主动回调 Admin API；若执行器未注入回调凭证，ctx.http.enabled 为 false，结果由执行器统一上报
  if (ctx.http.enabled) {
    await ctx.reportSuccess({ summary: `report done: ${rows} rows`, durationMs: 1200 });
  }

  return ctx.success('all done', { rows });
}
```

#### 失败上报

`ctx.reportFailure(error, { failureReason })` 会在本地校验 `failureReason` 白名单，非法枚举值同步抛出 `TypeError`：

```ts
import { TaskContext } from '@autocodeflow/sdk';

export default async function main() {
  const ctx = TaskContext.fromEnv();
  try {
    await doWork();
    return ctx.success('done');
  } catch (err) {
    if (ctx.http.enabled) {
      await ctx.reportFailure(err, { failureReason: 'script_error' });
    }
    return ctx.failure('work failed');
  }
}
```

`reportSuccess()` / `reportFailure()` 会把可选 `summary`（`logs`）截断到 `LOGS_MAX_LENGTH = 512000` 个 **UTF-16 code unit**（JavaScript `String.length` 口径）。截断不拆代理对，因此含 emoji 等增补平面字符的日志可能略短于上限。

#### 独立使用 `HttpClient` 与重试/熔断控制

```ts
import {
  HttpClient,
  CircuitBreakerOpenError,
  HttpClientDisabledError,
  getErrorCode,
  getErrorParams,
} from '@autocodeflow/sdk';

const http = new HttpClient(process.env.ADMIN_API_URL, process.env.EXECUTOR_TOKEN);

if (!http.enabled) {
  throw new Error(http.disabledReason);
}

try {
  const tasks = await http.get('/api/tasks');
  console.log(tasks);
} catch (err) {
  if (err instanceof CircuitBreakerOpenError || err instanceof HttpClientDisabledError) {
    throw err;
  }
  if (getErrorCode(err) === 'TASK_NOT_FOUND') {
    console.warn('task missing', getErrorParams(err));
  }
  throw err;
}
```

重试与熔断行为说明：

- **默认策略**：仅对幂等方法（`GET` / `HEAD` 等，`safeMethodsOnly: true`）在 `429/500/502/503/504` 或网络错误时自动重试，`maxRetries = 3`（最多 4 次尝试），指数退避 `1s → 2s → 4s`（封顶 `30s`）并尊重 `Retry-After`；同时启用熔断器。
- **非幂等保护**：`POST` / `PUT` / `DELETE` 不会隐式重试，避免重复触发副作用（回调直报通道单独提供有界重试）。
- **显式关闭重试与熔断**：传入 `new HttpClient(baseURL, token, traceId, executorAddress, { retry: null })` 会经 `normalizeRetry(null)` 归一化为 `{ ...DEFAULT_HTTP_RETRY, maxRetries: 0, breakerEnabled: false }`；不传 `options` 或 `{ retry: undefined }` 沿用默认配置；仅关闭重试而保留熔断可传 `{ retry: { maxRetries: 0 } }`。

### 执行器注入的环境变量

| 变量名 | 说明 | 示例值 |
| --- | --- | --- |
| `TASK_ID` | 当前任务唯一标识 | `task_abc123` |
| `TASK_NAME` | 当前任务名称 | `fetch_data` |
| `EXECUTION_ID` | 本次执行记录唯一标识 | `exec_xyz789` |
| `AUTOFLOW_<KEY>` | 触发参数（键名转大写）；字符串为裸值，其余类型为 JSON 字面量 | `AUTOFLOW_SOURCE_URL=https://api.example.com` |
| `AUTOFLOW_PARAMS_JSON` | 完整参数的 JSON 对象；`ctx.getParam()` 优先读取该通道还原类型 | `AUTOFLOW_PARAMS_JSON={"limit":100}` |
| `AUTOFLOW_ADMIN_API_URL` | Admin API 基地址 | `AUTOFLOW_ADMIN_API_URL=http://admin-api:3105` |
| `AUTOFLOW_CALLBACK_TOKEN` | 绑定本次 `executionId` 的一次性回调令牌（含过期时间与 HMAC 签名） | `AUTOFLOW_CALLBACK_TOKEN=v1.<uuid>.<exp>.<hmac>` |
| `AUTOFLOW_EXECUTOR_ADDRESS` | 当前执行器注册地址（自动补入回调载荷） | `AUTOFLOW_EXECUTOR_ADDRESS=executor-node:8002` |
| `AUTOFLOW_DEVICE_FINGERPRINT` | 执行器稳定安装指纹（64 位小写 hex，自动补入回调载荷） | `AUTOFLOW_DEVICE_FINGERPRINT=<64-hex>` |

手动调试时也兼容显式设置 `ADMIN_API_URL`、`EXECUTOR_TOKEN` 与 `TRACE_ID`。

### 开发与发布

```bash
cd packages/autocodeflow-node-sdk
npm install
npm test
npm run lint
npm run build
npm publish --access public --dry-run
```

- **版本策略**：与 `autoflow-sdk`、`autocodeflow-mcp-server`、`@autocodeflow/cli` 共用 **lockstep** 主版本线（见顶部包信息）。
- **发布流水线**：见 [.github/workflows/release.yml](../../.github/workflows/release.yml)，由 `vX.Y.Z` tag 触发版本一致性校验后发布至 npmjs。
