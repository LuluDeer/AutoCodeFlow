# autocodeflow-notify

> **版本与发布状态**：`0.3.3`（独立版本线，仓内冻结，**不对外发布至公共 PyPI**；详见 `scripts/version-lines.json`）。

AutoCodeFlow 任务脚本的告警通知库：任务代码经 admin-api 的
`/api/notification/send` 发送告警，支持官方渠道表（PK-12）。

## 特性

- 渠道枚举与服务端对齐：`NotifyChannel`（email / dingtalk / wecom / slack /
  webhook / feishu）镜像 admin-api `notification.service.ts` 的
  `AlertChannel`，单测有枚举全集契约测试防漂移；
- 投递不抛异常：`notify()` 返回 `bool`（admin-api 是否 2xx **受理**；单渠道
  `failed` / `blocked` 仍可能返回 `True`）；"为什么没送到"从 `client.last_error`
  （最近一次传输失败的原始异常对象）与 `client.last_status_code`（最近一次响应
  状态码）读出，逐渠道回执见 `client.last_results`（sent/failed/blocked/skipped），
  传输失败的 traceback 同时进日志；
- 参数错误响亮失败（R134-A1）：`channels` 接受 `NotifyChannel` 或等价字符串
  （`"email"`），拼错的渠道名在**任何 I/O 之前**抛 `ValueError` 并列出合法值——
  渠道名拼错是调用方 bug，静默返回 `False` 只会把排障引向网络层；
- 连接池复用：实例级懒初始化 `httpx.AsyncClient` + `trust_env=False`
  （通知出站与回调/HTTP 客户端同一「不走代理」策略，NETOPT-C P3）；
- 单阶段超时默认 45s：`timeout` 是**单次 HTTP 阶段**超时，不是端到端投递
  期限。服务端扇出最坏约 33s（渠道 3 次 ×10s + 1s/2s 退避），默认 45s
  故意大于它，避免客户端先超时返回 False 而服务端仍在投递（假阴性）；
  部署扇出预算更长时显式传更大的 `timeout`；
- 鉴权口径：`/api/notification/send` 是 `@Roles(ADMIN)`，`auth_token` **通常必填**
  ——需管理员用户 JWT（manage scope API Key 目前过不了 `@Roles(ADMIN)`：
  `RolesGuard` 只读 `user.role`，API Key 主体没有该字段）。执行器注入的
  `AUTOFLOW_CALLBACK_TOKEN` 只用于 `/api/executions/callback`，**不能**调用本
  端点（会 401/403）。`NotifyClient(auth_token=None)` 仍可构造（兼容老执行器
  与测试），但调用会被服务端拒绝；
- 默认地址：`admin_api_url` 省略时读取执行器注入的 `AUTOFLOW_ADMIN_API_URL`
  （自动兼容尾部 `/api`），未设置时回退 `http://localhost:3105`；
- 按次 webhook：`webhook_url` 参数服务端会自动补 webhook 渠道。

## 安装

本包未发布至公共 PyPI，请从本仓库源码安装，或先构建并推送至私有 PyPI（`apps/registry-pypi`）后安装：

```bash
# 方式一：从本仓库根目录源码安装
pip install -e packages/autocodeflow-notify

# 方式二：上传至私有 PyPI 后安装
pip install --index-url http://<registry-pypi-host>:8003/simple/ autocodeflow-notify
# 若在任务 requirements 中声明 ["autocodeflow-notify"]，需先将 wheel 发布到执行器所配置的私有 PyPI
```

## 最小示例

```python
import os
from autocodeflow_notify import NotifyChannel, NotifyClient

async def run():
    async with NotifyClient(
        admin_api_url="http://localhost:3105",
        auth_token=os.environ["AUTOFLOW_ADMIN_TOKEN"],  # 管理员用户 JWT（manage scope API Key 目前过不了 @Roles(ADMIN)）
    ) as client:
        ok = await client.notify(
            task_name="daily-report",
            message="Report generation completed",
            level="info",
            channels=[NotifyChannel.WECOM],
        )
        if not ok:
            print("alert not delivered")
```

`AUTOFLOW_ADMIN_TOKEN` 需由调用方提供管理员凭据；执行器注入的
`AUTOFLOW_CALLBACK_TOKEN` 不适用于本端点。缺少 `auth_token` 时请求会 401，
`notify()` 返回 `False`（不抛异常）。

失败告警（带任务 id，便于中台聚合）：

```python
ok = await client.notify(
    task_name="daily-report",
    message=f"task failed: {error}",
    level="error",
    task_id=task_id,
    webhook_url="https://hooks.example.com/xyz",  # 可选
)
```

## 开发

```bash
pip install -e ".[dev]"
pytest
```
