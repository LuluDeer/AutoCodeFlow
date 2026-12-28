# autocodeflow-notify

> **包名**：`autocodeflow-notify`（导入名：`autocodeflow_notify`） · **版本与依赖**：[pyproject.toml](pyproject.toml) · **许可**：`MIT` · **运行时**：Python ≥ 3.10
> AutoCodeFlow 任务脚本的多渠道告警通知库，通过控制面 `/api/notification/send` 端点投递告警。当前属仓内独立版本线，**不对外发布至公共 PyPI**（见 `scripts/version-lines.json`）。

## 安装

在虚拟环境中任选一种方式。源码安装从仓库根目录执行；私有 PyPI 安装要求已上传 wheel，并将示例变量 `PRIVATE_PYPI_URL` 设置为可信的私有索引地址（如 `https://pypi.example.org/simple/`）。

```bash
# 方式一：源码可编辑安装
python -m pip install -e packages/autocodeflow-notify
```

```bash
# 方式二：从私有 PyPI 安装
python -m pip install --index-url "${PRIVATE_PYPI_URL:?请先配置私有索引}" autocodeflow-notify
```

```bash
# 查看当前环境的版本与安装位置
python -m pip show autocodeflow-notify
```

## 核心导出与特性

导出符号：`NotifyClient`、`NotifyChannel`。

- **与控制面对齐的渠道枚举**：`NotifyChannel` 支持 `email`、`dingtalk`、`wecom`、`slack`、`webhook`、`feishu`；传入非法渠道名在发起 I/O 前直接抛出 `ValueError`。
- **投递非阻塞返回与诊断字段**：`notify()`、`notify_success()` 与 `notify_failure()` 返回 `bool` 表示控制面是否 2xx 受理（不抛出网络异常）；诊断信息可通过 `client.last_error`、`client.last_status_code` 与逐渠道回执 `client.last_results` 读取。
- **连接池与合理默认超时**：实例级复用 `httpx.AsyncClient`（`trust_env=False`），默认单次阶段超时 `45.0` 秒，覆盖服务端多渠道重试扇出窗口。
- **鉴权说明**：`/api/notification/send` 要求管理员用户 JWT（执行器注入的 `AUTOFLOW_CALLBACK_TOKEN` 仅限执行回调端点，不可用于本库）。

## 最小可运行示例

```python
import asyncio
import os
from autocodeflow_notify import NotifyChannel, NotifyClient

async def main() -> None:
    async with NotifyClient(
        admin_api_url="http://localhost:3105",
        auth_token=os.environ["AUTOFLOW_ADMIN_TOKEN"],
    ) as client:
        ok = await client.notify(
            task_name="daily-report",
            message="Report generation completed",
            level="info",
            channels=[NotifyChannel.WECOM],
        )
        if not ok:
            print("delivery failed:", client.last_status_code, client.last_error)

asyncio.run(main())
```

快捷失败/成功告警与按次 Webhook：

```python
import asyncio
import os
from autocodeflow_notify import NotifyClient

async def notify_error(task_id: str, error: Exception) -> None:
    async with NotifyClient(auth_token=os.environ["AUTOFLOW_ADMIN_TOKEN"]) as client:
        await client.notify(
            task_name="daily-report",
            message=f"task failed: {error}",
            level="error",
            task_id=task_id,
            webhook_url="https://hooks.example.com/alert",
        )

asyncio.run(notify_error("task_123", RuntimeError("timeout")))
```

## 主要配置项

| 参数 / 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `admin_api_url` | 读取 `AUTOFLOW_ADMIN_API_URL`，否则 `http://localhost:3105` | Admin API 基地址（自动兼容是否携带 `/api` 尾段） |
| `auth_token` | `None` | 管理员用户 JWT（生产调用必填，缺失时返回 401 且 `notify()` 返回 `False`） |
| `timeout` | `45.0` | 单次 HTTP 阶段超时秒数 |

## 测试与开发

```bash
cd packages/autocodeflow-notify
pip install -e ".[dev]"
pytest tests -q
```

也可在仓库根目录运行 `npm run test:lib-notify`。
