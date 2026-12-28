# executor-python 应用总览（Python 执行器）

> 所属: docs/atlas/01-apps/executor-python · 最后核对: 2026-12-28 · 对应代码: apps/executor-python（main.py、routers/、config.py、sandbox.py 等）

## 一句话定位

executor-python 是 **FastAPI + uvicorn 异步任务执行器**：以 Python 为主运行时（`uv` 虚拟环境隔离依赖），兼容执行 node / shell 载体，与 `executor-node` 共享 **`packages/executor-protocol/protocol.json`（v9）** 单一事实源生成模型，并对等提供 `bwrap` 沙箱隔离、流式密钥脱敏与全套诊断/遥测/排空/自检运维面。

## 技术栈与版本（摘自 apps/executor-python/requirements.txt）

| 类别 | 依赖 | 版本 |
|---|---|---|
| Web / ASGI | fastapi · uvicorn | `0.141.1` / `0.53.0` |
| HTTP / 指标 / 重试 | httpx · psutil · tenacity | `0.28.1` / `7.2.2` / `>=8.2.0` |
| 配置 / manifest | pydantic-settings · PyYAML | `2.15.0` / `6.0.3` |
| 依赖安装器 | uv（支持 `uv venv --no-project`） | `0.13.4` |

常用命令（`apps/executor-python` 下）：`python main.py`（uvicorn 启动，默认 `BIND_ADDRESS=127.0.0.1`、容器 compose 覆盖 `0.0.0.0`，端口 `8001`）、`pytest`（`tests/` 下 **97 个** `test_*.py` / **1,480** 例）。请求模型保持为 `routers/execute.py` 本地模型，禁止混用客户端 SDK 的 `ExecuteRequest`。

## 启动引导链（`main.py` lifespan）

```text
python main.py → uvicorn main:app (port=settings.port，默认 8001，2MB 请求体上限中间件)
  路由挂载：
    /                    health.router (/health /health/live /health/ready /health/readiness /health/admin-status)
                         diagnostics_metrics.metrics_router (GET /metrics)
    /api                 execute · logs · config · diagnostics_metrics.api_router (/diagnostics /drain)
                         maintenance_ops (/config/effective /gc-workdir)
                         egress_sandbox_probe (/probe-egress /sandbox/self-test)
                         runtime_telemetry (/telemetry/runtime)
  lifespan 启动段：
    ├─ install_signal_drain_gate()             串联 SIGTERM/SIGINT 排空闸门
    ├─ check_admin_api_connectivity()          GET /api/health 探活（3 次指数退避）
    ├─ set_on_token_acquired(maybe_re_register)token 恢复补注册钩子
    ├─ register_executor()                     POST /api/executors/register（静态 token，协议 v9）
    ├─ heartbeat_task()                        心跳协程（默认 30s；含 taskSandbox 三态与活性列表）
    ├─ pull 循环（启用 pull 模式时）           长轮询领任务与控制面命令（pull_ack.py）
    ├─ execute.start_callback_retry_task()     回调落盘重放循环（1s 扫描）
    └─ maintenance.start_disk_cleanup_task()   磁盘 TTL 回收（6h 周期）
  lifespan 关停段：
    └─ 进入排空态 → 停心跳与 pull → 等 30s → 树杀残留任务 → 等待终态回调窗口 →
       stop_callback_retry_task()（drain）→ 停磁盘清理 → POST /api/executors/offline
```

## 运维诊断、排空与安全加固面

| 端点 / 能力 | 源文件 | 职责与安全约束 |
|---|---|---|
| `GET /metrics` | `routers/diagnostics_metrics.py` | Prometheus 文本指标（在线/排空、活跃作业、终态计数、CPU/RSS 内存、协程状态），独立指标鉴权 |
| `GET /api/diagnostics` | `routers/diagnostics_metrics.py` | 运行时/Python/协议版本（v9）、排空时间戳、活跃作业数、admin 拓扑、沙箱姿态与 workDir 磁盘空间 |
| `POST /api/drain` | `routers/diagnostics_metrics.py`、`main.py` | 切换优雅排空态（拒新派发、停 pull、可选等待活跃任务归零），与进程信号排空门共用状态 |
| `GET /api/config/effective` | `routers/maintenance_ops.py` | 返回脱敏生效配置快照（凭据字段仅输出已设置标记） |
| `POST /api/gc-workdir` | `routers/maintenance_ops.py` | 受控触发工作目录与过期缓存垃圾回收（支持 dryRun，保护在跑执行目录） |
| `POST /api/probe-egress` | `routers/egress_sandbox_probe.py` | 企业出站代理与白名单策略预检（强 SSRF 防护 + 代理 URL 脱敏，默认只评估策略） |
| `POST /api/sandbox/self-test` | `routers/egress_sandbox_probe.py` | 无破坏自检 `bwrap` 可用性、workDir 可写性、挂载序与 canary 凭据环境清洗 |
| `GET /api/telemetry/runtime` | `routers/runtime_telemetry.py` | 事件循环滞后、线程/协程、RSS 与运行时健康遥测 |
| `bwrap` 隔离与 RLIMIT 加固 | `sandbox.py`、`task_launcher.py`、`task_memory_watchdog.py` | `TASK_SANDBOX=bwrap` 启用 `--unshare-all --share-net --ro-bind / / --tmpfs /tmp --bind <work_dir> --die-with-parent`，缺失或不可用时 **fail-closed 拒绝降级**；POSIX 恒生效 `RLIMIT_AS/CPU` 与进程树 RSS 看护；经心跳 v9 `taskSandbox` 三态回报 |
| 流式密钥脱敏 | `secret_stream_redactor.py`、`secret_env.py` | 在子进程实时输出流上逐块擦除注入的 secrets 与凭据片段（含跨块边界处理），杜绝日志与回调泄漏 |

## 目录结构与关键文件

```text
apps/executor-python/
├── main.py                       FastAPI 装配、信号排空门、注册/补注册、优雅停机、CORS、2MB 上限
├── config.py · config_env_file.py · config_pull.py
├── admin_api.py · auth.py · scheduler.py · startup_identity.py · device_identity.py · executor_instance_id.py
├── execution_callback_token.py   v1.<executionId>.<expiresAt>.<hmac> 三方同向量回调令牌
├── sandbox.py · task_launcher.py · task_memory_watchdog.py · network_policy.py · zip_safety.py
├── secret_env.py · secret_stream_redactor.py · js_json.py · traceparent.py
├── manifest.py · artifacts.py · maintenance.py · interpreters.py · pkg_cache.py
├── commands.py · pull_ack.py · capabilities.py · log_stream_pusher.py · request_size_limit.py
├── lib/                          file_lock.py（flock 跨进程锁）· log_page_index.py
├── generated/                    由 packages/executor-protocol/protocol.json 生成，勿手改
│   ├── protocol_schemas.py       pydantic 模型（与 node 侧 zod 同源）
│   ├── failure_classifier.py     failureReason 分类器
│   ├── protocol_categories.py · protocol_metadata_addresses.py
├── routers/
│   ├── execute.py                核心执行管线：/execute、/executions/{executionId}/kill、uv 依赖、回调与重放
│   ├── health.py                 /health /health/live /health/ready /health/readiness /health/admin-status
│   ├── logs.py                   GET /api/logs/{execution_id}?fromLine=&limit=（≤2000）
│   ├── config.py                 POST /api/config/reload（strict 协议闸）
│   ├── diagnostics_metrics.py    GET /metrics · GET /api/diagnostics · POST /api/drain
│   ├── maintenance_ops.py        GET /api/config/effective · POST /api/gc-workdir
│   ├── egress_sandbox_probe.py   POST /api/probe-egress · POST /api/sandbox/self-test
│   └── runtime_telemetry.py      GET /api/telemetry/runtime
└── tests/                        97 个 test_*.py（1,480 例）
```

## 执行管线摘要（`routers/execute.py`）

1. **准入**：`verify_token` 鉴权 → 排空/容量检查（429/503）→ `register_live_execution()` 重复领取守卫（400）→ 立即返回 `{status:'accepted', executionId, executorAddress}`。
2. **准备与隔离**：按 `task.id` 取 `asyncio.Lock` 串行 → `work_dir` 路径守卫与 0700 权限 → Git 拉取（含 SSRF 守卫与 `.git_cache` `flock` 缓存）→ manifest 合并 → `uv venv --no-project` + `uv pip install`（隔离宿主 pip/uv 配置，可选 0600 `NETRC` 私有源凭据）。
3. **运行与脱敏**：环境变量最小白名单 + `AUTOFLOW_*` 参数（v5 规则）+ `AUTOFLOW_CALLBACK_TOKEN` + secrets 注入 → 视 `TASK_SANDBOX` 包装 `bwrap` 与 `task_launcher.py` RLIMIT → 流式日志经 `secret_stream_redactor.py` 实时脱敏与 `log_stream_pusher.py` 推送 → 超时按进程组/进程树强杀。
4. **终态回调**：上传产物（≤20 个 / ≤100MB）→ 构造 `CallbackPayload`（含 `deviceFingerprint` 与原样回传的 `attemptSeq`）→ 3 次指数退避提交 `POST /api/executions/callback`，失败落盘 `WORK_DIR/callbacks/` 并由重放循环/死信队列承接。

## 关键环境变量（核实于 `config.py` 与 `.env.example`）

| 变量 | 默认值 | 说明 |
|---|---|---|
| `APP_NAME` / `PORT` / `BIND_ADDRESS` | `executor-python-1` / `8001` / `127.0.0.1` | 名称、端口与绑定地址（容器显式设 `0.0.0.0`） |
| `EXECUTOR_ADDRESS` / `EXECUTOR_ADDRESS_PUBLIC` | `executor-python:8001` / 空 | 回调与对外注册地址 |
| `ADMIN_API_URL` / `_INTERNAL` / `_EXTERNAL` | `http://admin-api:3105` | admin-api 基址 |
| `EXECUTOR_SHARED_TOKEN` / `EXECUTOR_SECRET` | 空 | 共享引导 token（缺省 fail-closed；开发免 token 需 `EXECUTOR_ALLOW_NO_TOKEN=true`） |
| `TASK_SANDBOX` | 空（直跑） | 仅放行 `''` 或 `'bwrap'`（非法值启动即失败）；`bwrap` 下 fail-closed，随 v9 心跳三态上报 |
| `WORK_DIR` / `MAX_CONCURRENT_TASKS` / `TASK_TIMEOUT_SECONDS` | `/tmp/autocodeflow/tasks` / `10` / `300` | 工作目录、并发上限与默认超时 |
| `HEARTBEAT_INTERVAL_SECONDS` / `DISK_CLEANUP_TTL_DAYS` | `30` / `7` | 心跳间隔与磁盘 TTL 回收 |
| `PYPI_REGISTRY_URL` / `PYPI_REGISTRY_USERNAME` / `PYPI_REGISTRY_PASSWORD` | 空 | uv 私有源（禁 URL userinfo）与 0600 `NETRC` 凭据通道 |
| `EXECUTOR_ALLOW_PRIVATE_NETWORK` / `CORS_ORIGINS` | `false` / `http://localhost:5176` | gitRepo 私网放行开关（loopback 恒拒）与 CORS 白名单 |

## 相关文档

- [执行器协议契约](../executor-contract.md) · [三种执行器对比](../executors-comparison.md)
- [执行器注册流程](../../04-flows/executor-registration.md) · [回调上报](../../04-flows/execution-callback.md)
- [PyPI 私服](../registry-pypi/README.md) · [executor-protocol](../../02-packages/executor-protocol.md)
