# autocodeflow-http

> **包名**：`autocodeflow-http`（导入名：`autocodeflow_http`） · **版本与依赖**：[pyproject.toml](pyproject.toml) · **许可**：`MIT` · **运行时**：Python ≥ 3.10
> AutoCodeFlow 任务脚本的异步 HTTP 客户端库，基于 `httpx` + `tenacity` 构建，内置幂等重试、Bearer 鉴权、熔断器与有界响应体保护。当前属仓内独立版本线，**不对外发布至公共 PyPI**（见 `scripts/version-lines.json`）。

## 安装

在虚拟环境中任选一种方式。源码安装从仓库根目录执行；私有 PyPI 安装要求已上传 wheel，并将示例变量 `PRIVATE_PYPI_URL` 设置为可信的私有索引地址（如 `https://pypi.example.org/simple/`）。

```bash
# 方式一：源码可编辑安装
python -m pip install -e packages/autocodeflow-http
```

```bash
# 方式二：从私有 PyPI 安装
python -m pip install --index-url "${PRIVATE_PYPI_URL:?请先配置私有索引}" autocodeflow-http
```

```bash
# 查看当前环境的版本与安装位置
python -m pip show autocodeflow-http
```

## 核心导出与特性

导出符号：`AutoFlowHttpClient`、`RetryConfig`、`CircuitBreaker`、`ApiHttpStatusError`、`CircuitBreakerOpenError`、`ResponseTooLargeError`、`DEFAULT_MAX_RESPONSE_BYTES`、`SAFE_METHODS`。

- **幂等安全重试**：默认仅对安全方法（`GET` / `HEAD` / `OPTIONS`，`safe_methods_only=True`）在 `429/5xx` 或瞬态网络异常时指数退避重试，并尊重 `Retry-After` 响应头：默认最多等待 `300s`（超长值会被钳制并记录告警）；显式传 `max_retry_after_sec=None` 恢复逐字遵从的无上限旧语义。
- **熔断器与单探针半开**：连续失败达到阈值后进入开路态快速抛出 `CircuitBreakerOpenError`；冷却期过后半开态同时只放行 1 个探测请求，避免恢复期并发雪崩。
- **结构化状态错误与响应上限**：非成功响应携带后端 `error_code` 与 `params`（`ApiHttpStatusError`）；流式读取限制单次响应体上限（默认 `50 MiB`），超限抛出 `ResponseTooLargeError`。
- **连接池与显式生命周期**：懒初始化实例级 `httpx.AsyncClient` 且设置 `trust_env=False`（不隐式继承宿主代理环境变量），推荐配合 `async with` 使用自动释放连接池。

## 最小可运行示例

```python
import asyncio
from autocodeflow_http import AutoFlowHttpClient, CircuitBreaker, RetryConfig

async def main() -> None:
    async with AutoFlowHttpClient(
        base_url="https://api.example.com",
        auth_token="your-bearer-token",
        retry_config=RetryConfig(max_retries=5, max_retry_after_sec=60.0),
        circuit_breaker=CircuitBreaker(failure_threshold=3, reset_timeout_sec=30.0),
    ) as client:
        resp = await client.get("/data")
        print(resp.json())

asyncio.run(main())
```

## 主要配置项

| 类 / 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `AutoFlowHttpClient.base_url` | `""` | 目标服务基地址 |
| `AutoFlowHttpClient.auth_token` | `None` | Bearer 鉴权令牌（可经 `set_auth_token()` 动态更新） |
| `AutoFlowHttpClient.timeout_sec` | `30.0` | 单次请求超时秒数 |
| `AutoFlowHttpClient.max_response_bytes` | `52428800`（50 MiB） | 单次响应体字节上限（`None` 表示不限） |
| `RetryConfig.max_retries` | `3` | 最大重试次数（总尝试 `1 + max_retries` 次） |
| `RetryConfig.min_wait_sec` / `max_wait_sec` | `1.0` / `30.0` | 指数退避下限与上限（秒） |
| `RetryConfig.safe_methods_only` | `True` | 仅安全幂等方法自动重试 |
| `RetryConfig.max_retry_after_sec` | `300.0` | 服务端 `Retry-After` 等待上限（超出被钳制并告警；显式 `None` 恢复无上限的逐字遵从；不影响 `max_wait_sec` 的自身退避上限） |
| `CircuitBreaker.failure_threshold` | `5` | 连续失败触发熔断次数 |
| `CircuitBreaker.reset_timeout_sec` | `60.0` | 熔断打开后进入半开探测的冷却秒数 |

> 行为变更：`max_retry_after_sec` 的默认值由 `None` 收紧为 `300.0`，避免服务端一句 `Retry-After: 3600` 把逻辑请求钉住一小时。依赖超长 `Retry-After` 的调用方需显式传入 `None`；`max_wait_sec` 仍只约束自身指数退避（默认 `30.0`）。

## 测试与开发

```bash
cd packages/autocodeflow-http
pip install -e ".[dev]"
pytest tests -q
```

也可在仓库根目录运行 `npm run test:lib-http`。
