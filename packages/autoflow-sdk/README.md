# autoflow-sdk

<p><a href="#english"><b>English</b></a> · <a href="#中文"><b>中文</b></a></p>

> **Package**: `autoflow-sdk` (import: `autoflow_sdk`) · **Version**: `2.8.0` <!-- x-release-please-version --> · **License**: `MIT` · **Runtime**: Python ≥ 3.10

## English

Official Python task SDK for AutoCodeFlow. It provides task context (`TaskContext`), structured logging (`get_logger`), an Admin API callback client (`CallbackClient`), and general-purpose HTTP clients (`HttpClient` / `AsyncHttpClient`), sharing the same callback contract as the Node.js SDK [`@autocodeflow/sdk`](../autocodeflow-node-sdk/README.md). See the [SDK Guide](../../docs/sdk-guide.md) for the complete reference.

### Installation

```bash
# Public PyPI
pip install autoflow-sdk

# Private intranet PyPI (apps/registry-pypi)
pip install --index-url http://<registry-pypi-host>:8003/simple/ autoflow-sdk
```

Requires **Python ≥ 3.10**; runtime dependencies: `httpx`, `pyyaml`, and `pydantic>=2`.

> **Glue Script Boundary**: Inline Glue scripts do not create a virtual environment and **do not install `requirements`**. If your task imports `autoflow_sdk`, deploy it as a Git/Zip application package or pre-install the dependency in the executor runtime.

### Core Exports

| Export | Kind | Description |
| --- | --- | --- |
| `TaskContext` | Class | Initializes task context from executor environment variables, reads parameters, logs, and reports results |
| `get_logger` | Function | Creates a standard formatted logger (same source as `ctx.log`) |
| `CallbackClient` | Class | Admin API execution callback client with bounded retries and automatic field population |
| `CallbackDisabledError` | Exception | Fail-closed exception raised when calling report methods without callback credentials |
| `HttpClient` / `AsyncHttpClient` | Classes | Synchronous / asynchronous general-purpose HTTP clients built on `httpx` (no implicit retries) |
| `HttpClientError` / `ResponseTooLargeError` | Exceptions | HTTP status/network error and response-size overflow error (bounded by `DEFAULT_MAX_RESPONSE_BYTES`) |
| `DEFAULT_MAX_RESPONSE_BYTES` | Constant | Default response body size cap (`50 MiB`) for `HttpClient` / `AsyncHttpClient` (override via `max_response_bytes` or set `None` to disable) |
| `TaskResult` | Model | Helper structure for task execution results |
| `ExecuteRequest` / `ExecuteResult` / `TaskConfig` | Pydantic models | Data models for execution requests, results, and task configuration |

### Quick Start

#### Task Context & Success Callback

`TaskContext.from_env()` automatically reads `EXECUTION_ID`, `TASK_ID`, `TASK_NAME`, and `AUTOFLOW_*` trigger parameters (callback credentials are exposed as dedicated properties rather than mixed into `ctx.params`):

```python
from autoflow_sdk import TaskContext

ctx = TaskContext.from_env()
ctx.log.info(f"task {ctx.task_id} started, execution={ctx.execution_id}")

source_url = ctx.get_param("source_url")
rows = do_work(source_url)

# Actively report back to Admin API; if callback credentials are not injected,
# ctx.callback.enabled is False and the executor reports the final outcome instead.
if ctx.callback.enabled:
    ctx.report_success(summary=f"{rows} rows written", duration_ms=1200)
```

#### Reporting Failures

`error` is mapped to `errorMessage` (truncated to 4 KB); `failure_reason` is validated locally against the server-accepted enum whitelist and raises `ValueError` on invalid values:

```python
from autoflow_sdk import TaskContext

ctx = TaskContext.from_env()
try:
    do_work(ctx.get_param("source_url"))
except Exception as err:
    if ctx.callback.enabled:
        ctx.report_failure(err, failure_reason="script_error")
    raise
```

#### Batch Callbacks & General-Purpose HTTP Clients

For batch reporting, call `ctx.callback.report()` directly. `executionId`, `executorAddress`, and `deviceFingerprint` are auto-populated (explicit values take precedence):

```python
from autoflow_sdk import TaskContext

ctx = TaskContext.from_env()
if ctx.callback.enabled:
    ctx.callback.report([
        {"status": "success", "durationMs": 800},
        {"status": "success", "durationMs": 900, "logs": "checkpoint 2"},
    ])
```

- `CallbackClient.report()` uses a 10-second default timeout and performs bounded retries on transient network errors (up to 3 attempts with exponential backoff and jitter).
- `CallbackClient.report()` accepts **1–100** items per batch; an empty batch or more than 100 items raises `ValueError` locally before any HTTP request (matching admin's `EXECUTION_CALLBACK_BATCH_EMPTY` / `EXECUTION_CALLBACK_BATCH_TOO_LARGE`).
- `report_success()` / `report_failure()` truncate the optional `summary` (`logs`) to `LOGS_MAX_LENGTH = 512000` **UTF-16 code units** (JavaScript `String.length`). Truncation never splits a surrogate pair, so logs may be slightly shorter than the cap.
- `HttpClient` / `AsyncHttpClient` **do not perform automatic retries**, leaving retry decisions to task code; response bodies are bounded by `DEFAULT_MAX_RESPONSE_BYTES` and raise `ResponseTooLargeError` if exceeded.
- `HttpClient` lazily creates **one** `httpx.Client` per instance and reuses its keep-alive connection pool across requests. Close it with a context manager (`with HttpClient(...) as http:`) or an explicit `http.close()`. `close()` is idempotent, and a later request lazily rebuilds the pool; relying on `__del__` alone defers release to the garbage collector.

```python
from autoflow_sdk import AsyncHttpClient, HttpClient

with HttpClient(
    base_url="http://admin-api:3105",
    timeout=30.0,
    headers={"Authorization": f"Bearer {token}"},
) as http:
    resp = http.get("/api/tasks")

async def call_api(token: str):
    async with AsyncHttpClient(
        base_url="http://admin-api:3105",
        headers={"Authorization": f"Bearer {token}"},
    ) as ahttp:
        return await ahttp.post("/api/tasks", json={"name": "demo"})
```

### Executor-Injected Environment Variables

| Variable | Description | Example |
| --- | --- | --- |
| `TASK_ID` | Unique identifier of the current task | `task_abc123` |
| `TASK_NAME` | Name of the current task | `fetch_data` |
| `EXECUTION_ID` | Unique identifier of the current execution record | `exec_xyz789` |
| `AUTOFLOW_<KEY>` | Trigger parameter (uppercase key); strings are raw values, other types are JSON literals | `AUTOFLOW_SOURCE_URL=https://api.example.com` |
| `AUTOFLOW_PARAMS_JSON` | Full JSON object of trigger parameters; `TaskContext.from_env()` reads this first to preserve types | `AUTOFLOW_PARAMS_JSON={"limit":100}` |
| `AUTOFLOW_ADMIN_API_URL` | Admin API base URL | `AUTOFLOW_ADMIN_API_URL=http://admin-api:3105` |
| `AUTOFLOW_CALLBACK_TOKEN` | One-time callback token bound to `executionId` (with expiration and HMAC signature) | `AUTOFLOW_CALLBACK_TOKEN=v1.<uuid>.<exp>.<hmac>` |
| `AUTOFLOW_EXECUTOR_ADDRESS` | Registered address of the current executor (exposed via `ctx.executor_address` and populated into callbacks) | `AUTOFLOW_EXECUTOR_ADDRESS=executor-python:8001` |
| `AUTOFLOW_DEVICE_FINGERPRINT` | Stable executor installation fingerprint (64-char lowercase hex, exposed via `ctx.device_fingerprint`) | `AUTOFLOW_DEVICE_FINGERPRINT=<64-hex>` |

> The Python SDK reads only `AUTOFLOW_ADMIN_API_URL` and `AUTOFLOW_CALLBACK_TOKEN`; it does not read legacy `ADMIN_API_URL` / `EXECUTOR_TOKEN`.

### Callback Contract

The callback endpoint is `POST {AUTOFLOW_ADMIN_API_URL}/api/executions/callback` accepting `CallbackItemDto[]` with supported fields: `executionId`, `status` (`success` / `failed`), `executorAddress`, `deviceFingerprint`, `exitCode`, `logs`, `errorMessage`, `failureReason`, `durationMs`, `artifacts`, and `result`. One-time callback tokens authorize only their bound `executionId`; expired or unauthorized tokens return `401`.

### Development & Release

```bash
cd packages/autoflow-sdk
pip install -e ".[dev]"
pytest -q
python3 -m build --wheel
```

- **Versioning**: Shares the **lockstep** major version line with `@autocodeflow/sdk`, `autocodeflow-mcp-server`, and `@autocodeflow/cli` (see the package header above).
- **Release pipeline**: Automated via [.github/workflows/release.yml](../../.github/workflows/release.yml) using PyPI Trusted Publishing (OIDC), with `pyproject.toml` as the single source of truth for package metadata.

---

## 中文

AutoCodeFlow Python 任务 SDK，提供任务上下文（`TaskContext`）、结构化日志（`get_logger`）、Admin API 回调客户端（`CallbackClient`）与通用 HTTP 客户端（`HttpClient` / `AsyncHttpClient`），与 Node.js SDK [`@autocodeflow/sdk`](../autocodeflow-node-sdk/README.md) 共用同一回调契约。完整说明见 [SDK 使用指南](../../docs/sdk-guide.md)。

### 安装

```bash
# 公共 PyPI
pip install autoflow-sdk

# 内网私有 PyPI（apps/registry-pypi）
pip install --index-url http://<registry-pypi-host>:8003/simple/ autoflow-sdk
```

要求 **Python ≥ 3.10**；运行时依赖 `httpx`、`pyyaml`、`pydantic>=2`。

> **Glue 脚本边界**：Glue 内联脚本不创建虚拟环境、**不安装 `requirements`**。若任务代码需要引入 `autoflow_sdk`，请使用 Git/Zip 应用包渠道或在执行器环境中预装。

### 核心导出

| 导出符号 | 类型 | 说明 |
| --- | --- | --- |
| `TaskContext` | 类 | 从执行器环境变量初始化任务上下文，读取参数、记录日志与上报结果 |
| `get_logger` | 函数 | 创建标准格式化日志记录器（`ctx.log` 同源） |
| `CallbackClient` | 类 | Admin API 执行回调客户端，内置有界重试与字段补全 |
| `CallbackDisabledError` | 异常 | 回调凭证缺失时调用上报方法抛出的异常（fail-closed） |
| `HttpClient` / `AsyncHttpClient` | 类 | 基于 `httpx` 的同步 / 异步通用 HTTP 客户端（不做隐式重试） |
| `HttpClientError` / `ResponseTooLargeError` | 异常 | HTTP 状态/网络错误与响应体超限错误（默认上限 `DEFAULT_MAX_RESPONSE_BYTES`） |
| `DEFAULT_MAX_RESPONSE_BYTES` | 常量 | `HttpClient` / `AsyncHttpClient` 默认响应体大小上限（`50 MiB`，可通过 `max_response_bytes` 调整或传 `None` 关闭） |
| `TaskResult` | 模型 | 任务执行结果辅助结构 |
| `ExecuteRequest` / `ExecuteResult` / `TaskConfig` | Pydantic 模型 | 执行请求、结果与任务配置数据结构 |

### 快速开始

#### 任务上下文与成功回调

`TaskContext.from_env()` 自动读取 `EXECUTION_ID`、`TASK_ID`、`TASK_NAME` 与 `AUTOFLOW_*` 触发参数（回调凭证暴露为专用属性，不混入 `ctx.params`）：

```python
from autoflow_sdk import TaskContext

ctx = TaskContext.from_env()
ctx.log.info(f"task {ctx.task_id} started, execution={ctx.execution_id}")

source_url = ctx.get_param("source_url")
rows = do_work(source_url)

# 主动回调 Admin API；若执行器未注入回调凭证，ctx.callback.enabled 为 False，结果由执行器统一上报
if ctx.callback.enabled:
    ctx.report_success(summary=f"{rows} rows written", duration_ms=1200)
```

#### 失败上报

`error` 会映射为 `errorMessage`（截断至 4 KB）；`failure_reason` 按服务端允许的可上报枚举集合在本地校验，非法值抛出 `ValueError`：

```python
from autoflow_sdk import TaskContext

ctx = TaskContext.from_env()
try:
    do_work(ctx.get_param("source_url"))
except Exception as err:
    if ctx.callback.enabled:
        ctx.report_failure(err, failure_reason="script_error")
    raise
```

#### 批量回调与通用 HTTP 客户端

批量上报时可直接调用 `ctx.callback.report()`，`executionId`、`executorAddress` 与 `deviceFingerprint` 自动补齐（显式传入值优先）：

```python
from autoflow_sdk import TaskContext

ctx = TaskContext.from_env()
if ctx.callback.enabled:
    ctx.callback.report([
        {"status": "success", "durationMs": 800},
        {"status": "success", "durationMs": 900, "logs": "checkpoint 2"},
    ])
```

- `CallbackClient.report()` 默认超时 10 秒，遇瞬态网络故障自动进行有界重试（最多 3 次尝试，指数退避加抖动）。
- `CallbackClient.report()` 每批接受 **1–100** 条；空批次或超过 100 条会在任何 HTTP 请求前本地抛出 `ValueError`（对应 admin 的 `EXECUTION_CALLBACK_BATCH_EMPTY` / `EXECUTION_CALLBACK_BATCH_TOO_LARGE`）。
- `report_success()` / `report_failure()` 将可选 `summary`（`logs`）截断到 `LOGS_MAX_LENGTH = 512000` 个 **UTF-16 code unit**（JavaScript `String.length` 口径）；截断不拆代理对，日志可能略短于上限。
- `HttpClient` / `AsyncHttpClient` **不做自动重试**，重试决策交由任务代码控制；响应体默认受 `DEFAULT_MAX_RESPONSE_BYTES` 有界保护，超限抛出 `ResponseTooLargeError`。
- `HttpClient` 每个实例**懒初始化一个** `httpx.Client`，跨请求复用其 keep-alive 连接池；用完通过上下文管理器（`with HttpClient(...) as http:`）或显式 `http.close()` 关闭。`close()` 幂等，关闭后再次请求会按需重建连接池；仅依赖 `__del__` 会把连接池释放推迟到 GC。

```python
from autoflow_sdk import AsyncHttpClient, HttpClient

with HttpClient(
    base_url="http://admin-api:3105",
    timeout=30.0,
    headers={"Authorization": f"Bearer {token}"},
) as http:
    resp = http.get("/api/tasks")

async def call_api(token: str):
    async with AsyncHttpClient(
        base_url="http://admin-api:3105",
        headers={"Authorization": f"Bearer {token}"},
    ) as ahttp:
        return await ahttp.post("/api/tasks", json={"name": "demo"})
```

### 执行器注入的环境变量

| 变量名 | 说明 | 示例值 |
| --- | --- | --- |
| `TASK_ID` | 当前任务唯一标识 | `task_abc123` |
| `TASK_NAME` | 当前任务名称 | `fetch_data` |
| `EXECUTION_ID` | 本次执行记录唯一标识 | `exec_xyz789` |
| `AUTOFLOW_<KEY>` | 触发参数（键名转大写）；字符串为裸值，其余类型为 JSON 字面量 | `AUTOFLOW_SOURCE_URL=https://api.example.com` |
| `AUTOFLOW_PARAMS_JSON` | 完整参数的 JSON 对象；`TaskContext.from_env()` 优先读取该通道还原类型 | `AUTOFLOW_PARAMS_JSON={"limit":100}` |
| `AUTOFLOW_ADMIN_API_URL` | Admin API 基地址 | `AUTOFLOW_ADMIN_API_URL=http://admin-api:3105` |
| `AUTOFLOW_CALLBACK_TOKEN` | 绑定本次 `executionId` 的一次性回调令牌（含过期时间与 HMAC 签名） | `AUTOFLOW_CALLBACK_TOKEN=v1.<uuid>.<exp>.<hmac>` |
| `AUTOFLOW_EXECUTOR_ADDRESS` | 当前执行器注册地址（经 `ctx.executor_address` 暴露并自动补入回调） | `AUTOFLOW_EXECUTOR_ADDRESS=executor-python:8001` |
| `AUTOFLOW_DEVICE_FINGERPRINT` | 执行器稳定安装指纹（64 位小写 hex，经 `ctx.device_fingerprint` 暴露） | `AUTOFLOW_DEVICE_FINGERPRINT=<64-hex>` |

> Python SDK 仅读取 `AUTOFLOW_ADMIN_API_URL` 与 `AUTOFLOW_CALLBACK_TOKEN`，不读取旧式 `ADMIN_API_URL` / `EXECUTOR_TOKEN`。

### 回调契约

回调端点为 `POST {AUTOFLOW_ADMIN_API_URL}/api/executions/callback`，请求体为 `CallbackItemDto[]`，支持字段：`executionId`、`status`（`success` / `failed`）、`executorAddress`、`deviceFingerprint`、`exitCode`、`logs`、`errorMessage`、`failureReason`、`durationMs`、`artifacts`、`result`。一次性回调令牌仅授权对应 `executionId`，过期或越权一律返回 `401`。

### 开发与发布

```bash
cd packages/autoflow-sdk
pip install -e ".[dev]"
pytest -q
python3 -m build --wheel
```

- **版本策略**：与 `@autocodeflow/sdk`、`autocodeflow-mcp-server`、`@autocodeflow/cli` 共用 **lockstep** 主版本线（见顶部包信息）。
- **发布流水线**：见 [.github/workflows/release.yml](../../.github/workflows/release.yml)，经 PyPI Trusted Publishing（OIDC）自动发布，元数据单一来源为 `pyproject.toml`。
