# autoflow-sdk — Python SDK

> 所属: docs/atlas/02-packages · 最后核对: 2026-12-28 · 对应代码: packages/autoflow-sdk

## 职责

PyPI 包 `autoflow-sdk`（当前版本 **`2.8.0`**，与 `@autocodeflow/sdk`、`@autocodeflow/cli`、`autocodeflow-mcp-server` 四包 lockstep 同版本）：Python 任务脚本在执行器里拿到的**运行时基础件**——执行上下文（`TaskContext`）、结构化日志、执行结果封装，以及向 `admin-api` 回报执行结果/日志的回调客户端。服务于执行器自动注入 env（平台路径）与任务作者手工构造（自测路径）。

依赖（`packages/autoflow-sdk/pyproject.toml` 核实）：`httpx>=0.24.0`、`pyyaml>=6.0`、`pydantic>=2.0`；`requires-python >= 3.10`；dev extras 带 pytest / pytest-asyncio / respx。测试：包内 `pytest -q`（根目录 `npm run test:sdk-py`）。

## 目录结构与关键文件

```text
packages/autoflow-sdk/
├── pyproject.toml            version = "2.8.0"（lockstep + release.yml 守卫）
├── setup.py
├── autoflow_sdk/
│   ├── __init__.py           __version__ = "2.8.0"  # x-release-please-version（守卫点）
│   ├── context.py            TaskContext（from_env / get_param / report_*）
│   ├── callback.py           CallbackClient + CallbackDisabledError + unwrap_envelope
│   ├── http.py               HttpClient / AsyncHttpClient / HttpClientError
│   ├── logger.py             get_logger
│   ├── models.py             TaskConfig / ExecuteRequest / ExecuteResult（pydantic）
│   └── result.py             TaskResult（ok/fail 工厂）
└── tests/                    test_contract.py 消费 contract-fixtures
```

## 公开 API 面（`__all__` 核实，共 10 个导出符号）

### `TaskContext`（`context.py`）

- `TaskContext(task_id, execution_id, task_name, params, env, callback_token=None, admin_api_url=None, executor_address=None)`（dataclass）。
- `TaskContext.from_env()`：必需 `EXECUTION_ID` / `TASK_ID` / `TASK_NAME`；按协议 v5 优先解析 `AUTOFLOW_PARAMS_JSON` 还原精确类型并兼容逐键 `AUTOFLOW_<KEY>`；回调凭证 `AUTOFLOW_CALLBACK_TOKEN`、`AUTOFLOW_ADMIN_API_URL`、`AUTOFLOW_EXECUTOR_ADDRESS`（及可选 `AUTOFLOW_DEVICE_FINGERPRINT`）刻意排除在 `params` 外，且敏感字段 `repr=False` 防止 `print(ctx)` 泄密。
- `get_param(key, default)` / `get_env(key, default)` / `log` / `to_dict()` / `callback()` / `report_success(...)` / `report_failure(...)`。
- 结果构建：`TaskResult.ok(message, data)` / `TaskResult.fail(error, exit_code)` / `.to_dict()`。

### `CallbackClient`（`callback.py`）— 回调与降级

- `POST {base}/api/executions/callback`，Bearer 回调 token；经 `unwrap_envelope` 拆 `{code, message, data}` 信封。
- **enabled 降级语义**（与 Node SDK 对齐）：`admin_api_url` 与 `token` 二者齐备才 `enabled=True`；缺任一则禁用，调用时抛 `CallbackDisabledError`。
- 字段截断上限（与 `admin-api` `execution-callback.dto` 对齐）：`ERROR_MESSAGE_MAX_LENGTH = 4096`、`LOGS_MAX_LENGTH = 512_000`；`failure_reason` 执行 12 项白名单早拒（非法值 `ValueError`）。
- **重试说明**：SDK 自身的 `HttpClient` / `CallbackClient` 无内置自动重试；带重试/熔断的通用 HTTP 客户端在姊妹库 [autocodeflow-http](python-libs/http.md)。

### `HttpClient` / `AsyncHttpClient`（`http.py`）与其余导出

- `HttpClient` / `AsyncHttpClient`：`get/post/put/delete` 薄封装，非 2xx 统一 raise `HttpClientError`。
- `get_logger(name="autocodeflow")`：结构化日志；`models.py`：`TaskConfig`、`ExecuteRequest`、`ExecuteResult`。

### 最小使用示例

```python
from autoflow_sdk import TaskContext, TaskResult

ctx = TaskContext.from_env()
ctx.log.info("start sync", extra={"batch": ctx.get_param("batch")})
try:
    ...
    ctx.report_success(summary=f"synced {n} rows", duration_ms=elapsed)
    result = TaskResult.ok("done", {"rows": n})
except Exception as e:
    ctx.report_failure(e)
    result = TaskResult.fail(str(e))
```

### 环境变量一览

| 变量 | 必需 | 作用 |
|---|---|---|
| `EXECUTION_ID` / `TASK_ID` / `TASK_NAME` | 是（`from_env` 缺失即抛错） | 执行身份 |
| `AUTOFLOW_PARAMS_JSON` / `AUTOFLOW_<KEY>` | 否 | 协议 v5 参数还原通道 |
| `AUTOFLOW_CALLBACK_TOKEN` | 否（缺则回调禁用） | 一次性 v1. HMAC 回调凭证 |
| `AUTOFLOW_ADMIN_API_URL` | 否（与上者同进退） | `admin-api` 回调基址 |
| `AUTOFLOW_EXECUTOR_ADDRESS` / `AUTOFLOW_DEVICE_FINGERPRINT` | 否 | 自动盖在回调项上的执行器地址与设备指纹 |

## 与其他组件的关系

- **被依赖**：`apps/executor-python` 与用户任务脚本通过 `pip install autoflow-sdk` 或 [私有 PyPI](../01-apps/registry-pypi/README.md) 使用。
- **镜像对齐**：与 [autocodeflow-node-sdk](autocodeflow-node-sdk.md) 按 ECO-01 能力矩阵逐项对齐，契约向量固化于 [contract-fixtures](contract-fixtures.md)。

## 常见改动场景

对照 Node SDK 确认镜像语义（见 [扩展 SDK 能力](../08-workflows/add-new-sdk-capability.md)）→ 实现并导出到 `__all__` → 在 `tests/` 用 respx 补测并同步 `contract-fixtures` → 四发布包 lockstep 发版（见 [包生态总览](README.md)）。

## 相关文档

- [包生态总览](README.md) · [Node SDK 镜像](autocodeflow-node-sdk.md) · [Python 工具库](python-libs/README.md)
- [executor-python](../01-apps/executor-python/README.md) · [SDK 能力矩阵](../05-interfaces/sdks.md)
