# Python SDK — autoflow-sdk

> 重组自 [packages/autoflow-sdk/README.md](https://github.com/LuluDeer/AutoCodeFlow/blob/main/packages/autoflow-sdk/README.md)
> 与 SDK 源码（`autoflow_sdk/context.py` / `callback.py` / `http.py` / `logger.py` / `result.py` / `models.py`）。

AutoCodeFlow 任务执行器（executor-python）侧的 Python SDK：提供任务上下文
（`TaskContext`）、日志（`ctx.log`）、Admin API 回调客户端
（`CallbackClient` + `ctx.report_success()` / `ctx.report_failure()`）与
通用 HTTP 客户端（`HttpClient` / `AsyncHttpClient`，基于 httpx）。

## 安装

```bash
pip install autoflow-sdk
# 内网私有 registry（apps/registry-pypi）：
pip install --index-url http://<registry-pypi-host>/simple autoflow-sdk
```

<!-- x-release-please-version -->
当前 2.8.0，要求 Python ≥ 3.10。<!-- x-release-please-version -->

> **Glue 脚本口径**：Glue 脚本走系统运行时、**不安装** `requirements`；需要 SDK
> 时必须在脚本里显式引入 `from autoflow_sdk import ...`。下面每段用到 `ctx.*` 的
> 示例都在围栏内写全了引入（占位变量按上下文替换），避免复制后 `NameError`。

运行时依赖 `httpx`、`pyyaml`、`pydantic>=2`（`autoflow_sdk.models` 的协议模型）。

## TaskContext

```python
from autoflow_sdk import TaskContext

ctx = TaskContext.from_env()
```

| 成员 | 说明 |
| --- | --- |
| `TaskContext.from_env()` | 读取 `EXECUTION_ID` / `TASK_ID` / `TASK_NAME`（缺失回落 `"unknown"`），优先解析 `AUTOFLOW_PARAMS_JSON`（旧执行器回落 `AUTOFLOW_*` 逐键通道）归一化进 `ctx.params`（小写键，凭据与身份变量除外） |
| `ctx.task_id` / `ctx.execution_id` / `ctx.task_name` | 任务标识 |
| `ctx.params` | 触发参数字典（小写键；协议 v5 起经 `AUTOFLOW_PARAMS_JSON` 保留真实类型） |
| `ctx.get_param(key, default=None)` | 按大小写不敏感方式读取触发参数（精确命中优先，再按大写等价回落） |
| `ctx.get_env(key, default="")` | 读环境变量（任务 env 优先，再 OS env） |
| `ctx.log` | 日志器（懒加载） |
| `ctx.callback` | 回调客户端（懒加载单例） |
| `ctx.admin_api_url` / `ctx.callback_token` / `ctx.executor_address` / `ctx.device_fingerprint` | 回调凭据与执行器身份专用字段，**绝不混入 params**；`repr` / `to_dict` 均脱敏 |

> `ctx.get_param(key, default=None)` 按**大小写不敏感**匹配（与 Node SDK `ctx.getParam()` 语义对齐）：精确命中优先，否则取第一个大写相等的键。

## CallbackClient（回调专用）

| API | 说明 |
| --- | --- |
| `ctx.callback.enabled` | 凭证齐备为 `True`；旧版执行器下任何上报调用抛 `CallbackDisabledError`（fail-closed，原因含缺失变量名） |
| `ctx.callback.report(items)` | 批量 POST `CallbackItemDto[]`；每批接受 **1–100** 条（空批次或超过 100 条在发起任何 HTTP 请求前本地抛 `ValueError`，对应服务端 `EXECUTION_CALLBACK_BATCH_EMPTY` / `EXECUTION_CALLBACK_BATCH_TOO_LARGE`）；`executionId` / `executorAddress` / `deviceFingerprint` 自动补齐（显式书写不覆盖）；返回**已解包** envelope `data`（`{results: [...]}`） |
| `ctx.report_success(summary=None, duration_ms=None)` | 成功上报便捷方法；`summary` 进回调项 `logs`（截断 512 KB，即按 `LOGS_MAX_LENGTH = 512_000` 个 UTF-16 code unit 截断，对齐 JavaScript `String.length` 口径且绝不拆断代理对，包含增补平面字符时可能略短于上限） |
| `ctx.report_failure(error, summary=None, duration_ms=None, failure_reason="script_error")` | 失败上报；`error` 字符串化截断 4 KB，`summary` 按 UTF-16 代理对安全截断至 512 KB；`failure_reason` **客户端白名单校验**（非法抛 `ValueError`；白名单 = 执行器可上报子集 **12 项**，admin 枚举全集 15 项减 admin 内部专用的 `stale_recovered` / `application_missing` / `never_dispatched`，见 `packages/executor-protocol/protocol.json`） |
| `ERROR_MESSAGE_MAX_LENGTH` / `LOGS_MAX_LENGTH` | 模块常量 `4096` / `512_000` |
| 默认超时 | 10 s |
| 重试 | **回调通道有界重试**：`ctx.callback.report()` / `report_success` / `report_failure` 对 5xx、429 与 `httpx.TransportError` 退避重试，`CALLBACK_MAX_ATTEMPTS=3`（**总 3 次尝试**、即重试 2 次），退避 0.5 s 起封顶 2 s（带抖动），尊重 `Retry-After` 但单次等待封顶 5 s；**4xx 单发即抛**（含 408——契约错误重试无收益） |

```python
from autoflow_sdk import TaskContext

ctx = TaskContext.from_env()

if ctx.callback.enabled:
    ctx.report_success(summary=f"{rows} rows written", duration_ms=1200)
```

```python
from autoflow_sdk import TaskContext

ctx = TaskContext.from_env()

try:
    rows = do_work(source_url)
except Exception as e:
    if ctx.callback.enabled:
        ctx.report_failure(e, failure_reason="script_error")
    raise
```

批量/自定义字段：

```python
from autoflow_sdk import TaskContext

ctx = TaskContext.from_env()

ctx.callback.report([
    {"status": "success", "durationMs": 800},
    {"status": "success", "durationMs": 900, "logs": "checkpoint 2"},
])
```

## HttpClient / AsyncHttpClient（通用请求）

```python
from autoflow_sdk import HttpClient, AsyncHttpClient

with HttpClient(
    base_url="http://admin-api:3105",
    timeout=30.0,
    headers={"Authorization": f"Bearer {token}"},
) as http:
    resp = http.get("/api/tasks")            # 返回原始 httpx.Response（含 envelope）

async with AsyncHttpClient(base_url=...) as ahttp:
    resp = await ahttp.post("/api/x", json={"a": 1})
```

| API | 说明 |
| --- | --- |
| `get/post/put/delete(path, **kwargs)` | 同步/异步双版本；返回**原始** `httpx.Response`（`raise_for_status` 已做，不替你拆信封） |
| 连接池复用与关闭 | `HttpClient` 每个实例**懒初始化一个** `httpx.Client` 并跨请求复用 keep-alive 连接池；用完请通过 `with HttpClient(...) as http:` 或显式 `http.close()` 释放。`close()` 幂等，关闭后再次发起请求会按需重建连接池；仅依赖 `__del__` 会把连接池释放推迟到 GC |
| `HttpClientError` | `httpx.HTTPStatusError` 子类——`isinstance` 可判「SDK 管辖的传输错误」；既有 `except httpx.HTTPStatusError` 零破坏 |
| `ResponseTooLargeError` / `DEFAULT_MAX_RESPONSE_BYTES` | 响应体默认有界保护（`50 MiB`，流式逐块累计，超限立即中止连接并抛 `ResponseTooLargeError`）；可在构造 `HttpClient` / `AsyncHttpClient` 时通过 `max_response_bytes` 调整或传 `None` 关闭 |
| 默认超时 | 30 s（通用客户端；回调客户端 10 s） |
| 重试 | **无自动重试**——通用 `HttpClient`/`AsyncHttpClient` 的失败原样抛给任务代码。注意与上面的回调通道**不同**：`ctx.callback.report()` 自带 3 次有界重试 |

## 日志

```python
from autoflow_sdk import TaskContext

ctx = TaskContext.from_env()
ctx.log.info(f"task {ctx.task_id} started")
ctx.log.warning("fallback used")
```

- `ctx.log` 即 `logging` 标准库 logger（`get_logger(task_name)`，stdout handler，
  `%(asctime)s [%(levelname)s] %(name)s - %(message)s` 格式）——**无内存 buffer**，
  stdout/stderr 由执行器采集为执行日志（与 node 侧采集路径不同，见[能力矩阵](capability-matrix)）。

## 结果构造器

```python
from autoflow_sdk import TaskResult

result = TaskResult.ok(message="done", data={"rows": 42})
failed = TaskResult.fail("boom")
```

`TaskResult.ok()/fail()` 为独立类方法（非 ctx 方法，与 node 的
`ctx.success()/failure()` 形态不同、实用面等价）。

## 协议模型（py 独有）

```python
from autoflow_sdk.models import TaskConfig

config = TaskConfig(
    name="weekday-report",
    runtime="python",
    entrypoint="tasks/report.py",
    timeout_seconds=300,        # snake/camel 归一化：config.timeout == 300 同真
    timezone="Asia/Shanghai",
    max_retry=3,
    retry_delay=15,
)
```

`TaskConfig` / `ExecuteRequest` / `ExecuteResult` 为 pydantic 模型，供执行器与
消费方导入校验协议体（node 执行器走手写校验，SDK 不承担）。

## 公开导出清单

`TaskContext`、`get_logger`、`HttpClient`、`AsyncHttpClient`、`HttpClientError`、
`ResponseTooLargeError`、`DEFAULT_MAX_RESPONSE_BYTES`、`TaskResult`、
`ExecuteRequest`、`ExecuteResult`、`TaskConfig`、`CallbackClient`、
`CallbackDisabledError`（`autoflow_sdk.__version__` 当前 `2.8.0`）。<!-- x-release-please-version -->

## 下一步

- [能力矩阵](capability-matrix)：与 node SDK 的差异逐条裁定
- [官方示例库](https://github.com/LuluDeer/AutoCodeFlow/tree/main/examples)
