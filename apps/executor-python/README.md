# AutoCodeFlow Python Executor

> **受众**：开发、调试或部署 Python 执行器的工程师。
> **状态**：稳定 · **最后核对**：2026-12-28
> AutoCodeFlow 服务端 Python 执行器（`2.0.0`，协议 `v9`，`AGPL-3.0-only`），基于 FastAPI + Python 3.12 + `uv` 构建，提供多版本解释器池、任务级虚拟环境隔离、流式密钥脱敏与企业级 SRE 诊断遥测。

## 技术栈与核心能力

- **运行环境**：Python 3.12（开发兼容 Python `>= 3.10`）+ FastAPI + uvicorn + pydantic-settings + 内置 `uv`（`0.13.4`）。
- **多版本解释器与 venv 隔离**：支持任务声明 `runtimeVersion` 与 `requirements`，由 `uv` 按需获取并缓存对应版本 Python 解释器、为每次任务准备独立虚拟环境；拒绝以 `-` 开头的选项形态依赖条目（防索引劫持）。
- **Glue 脚本边界**：**Glue 脚本不创建虚拟环境、不安装 `requirements`**，直接在系统/默认运行时执行；需要第三方依赖或 SDK 的任务请使用应用包渠道。
- **Push / Pull 双模与多中台 HA**：默认 Push 模式监听 HTTP 端口；设置 `EXECUTOR_PULL_MODE=true` 后经 `POST /executors/pull` 长轮询取件，无需开放入站端口；支持通过 `ADMIN_API_URLS` 配置逗号分隔的主备控制面列表实现自动故障切换（`admin_api.py`）。
- **安全加固与资源隔离**：
  - **fail-closed 默认认证**：未配置执行器令牌时默认拒绝受保护端点请求（仅本地开发可显式设置 `EXECUTOR_ALLOW_NO_TOKEN=true`）；
  - **流式密钥脱敏**（`secret_stream_redactor.py`）：在输出进入内存日志缓冲、落盘日志文件、实时日志推送与错误回调前，对注入密钥（长度 `>= 6`）、`AUTOFLOW_CALLBACK_TOKEN` 及其 URL 编码形式实施跨任意分块边界脱敏；
  - **DNS pinning SSRF 防重绑定与出网策略**（`network_policy.py`）：拦截私网、回环及云元数据地址并防 DNS 重绑定，支持按 `EXECUTOR_EGRESS_ALLOW_HOSTS` 声明允许出网主机白名单；
  - **`bwrap` `--tmpfs` 遮蔽与独立单线程 `task_launcher.py` RLIMIT 隔离**：开启 `TASK_SANDBOX=bwrap`（或叠加 `docker-compose.secure.yml`）时以只读根文件系统 + 用户命名空间 + 工作根目录 `--tmpfs` 遮蔽隔离任务进程；同时通过独立单线程启动器 `task_launcher.py` 在 `exec` 前施加 `RLIMIT_AS` / `RLIMIT_CPU` / `RLIMIT_FSIZE` / `RLIMIT_NOFILE` / `RLIMIT_NPROC` 上限，配合 `task_memory_watchdog.py` 看门狗与产物磁盘预算守卫防失控。
- **协议契约**：当前实现版本 `2.0.0`、协议版本 `9`，与 `admin-api`、`executor-node` 共用 `packages/executor-protocol/protocol.json`，Pydantic 严格校验模型由生成器输出至 `generated/protocol_schemas.py`。

## 快速开始

前置要求：Python `>= 3.10`（生产容器基于 Python 3.12，并预装 `uv` 与 `bubblewrap`）。

```bash
cd apps/executor-python

# 使用 uv（推荐）或 pip 安装运行与开发依赖
uv venv
uv pip install -r requirements.txt -r requirements-dev.txt

# 启动开发服务（监听 8001）
.venv/bin/uvicorn main:app --host 127.0.0.1 --port 8001 --reload
```

> 直接运行 `python main.py` 时默认绑定 `127.0.0.1:8001`；容器编排（`docker-compose.yml`）显式绑定 `0.0.0.0:8001`。

## HTTP 路由

路由模块位于 `routers/`：

| 路由模块 | 端点 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| `routers/health.py` | `GET /health` · `GET /health/live` · `GET /health/admin-status` · `GET /health/ready` · `GET /health/readiness` | 公开 | 存活探针、控制面注册/心跳结构化状态与就绪探针 |
| `routers/diagnostics_metrics.py` | `GET /metrics` | 按 `EXECUTOR_METRICS_AUTH` | 零依赖 Prometheus 0.0.4 文本指标（默认走执行器令牌或 `EXECUTOR_METRICS_TOKEN`） |
| `routers/diagnostics_metrics.py` | `GET /api/diagnostics` · `POST /api/drain` | 执行器令牌 | 运行时与沙箱脱敏诊断快照 / 优雅排空与恢复切换 |
| `routers/execute.py` | `POST /api/execute` · `POST /api/executions/{executionId}/kill` | 执行器令牌 | 协议闸门校验、venv 安装、子进程执行与强制终止 |
| `routers/logs.py` | `GET /api/logs/{execution_id}` | 执行器令牌 | 分页拉取执行日志 |
| `routers/config.py` | `POST /api/config/reload` | 执行器令牌 | 并发上限、心跳周期等运行时配置热重载 |
| `routers/maintenance_ops.py` | `GET /api/config/effective` · `POST /api/gc-workdir` | 执行器令牌 | 生效配置与来源审计 / 清理工作目录过期任务与可选 venv 缓存 |
| `routers/egress_sandbox_probe.py` | `POST /api/probe-egress` · `POST /api/sandbox/self-test` | 执行器令牌 | 出网策略与目标可达性探测 / `bwrap` 沙箱隔离自检 |
| `routers/runtime_telemetry.py` | `GET /api/telemetry/runtime` | 执行器令牌 | 进程内存、事件循环延迟、并发水位、磁盘余量与产物磁盘预算实时遥测 |

## 常用环境变量

配置定义位于 `config.py`、`sandbox.py` 及各路由模块：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `APP_NAME` | `executor-python-1` | 执行器名称 |
| `BIND_ADDRESS` | `127.0.0.1` | 裸机默认监听地址；容器环境设为 `0.0.0.0` |
| `PORT` | `8001` | HTTP 监听端口 |
| `ADMIN_API_URL` | `http://admin-api:3105` | 单节点 Admin API 基地址 |
| `ADMIN_API_URLS` | 空 | 逗号分隔的多中台 HA 主备 URL 列表；留空回落 `ADMIN_API_URL` |
| `EXECUTOR_ADDRESS` | `executor-python:8001` | 向中台注册的执行器内部地址 |
| `EXECUTOR_ADDRESS_PUBLIC` | 空 | 对外可达地址（留空回落 `EXECUTOR_ADDRESS`） |
| `EXECUTOR_SECRET` | 空 | 与 `admin-api` 对齐的共享注册密钥（兼容 `EXECUTOR_SHARED_TOKEN`） |
| `EXECUTOR_ALLOW_NO_TOKEN` | `false` | 是否允许无令牌放行未认证请求（默认 fail-closed，**仅限本地开发**） |
| `EXECUTOR_METRICS_AUTH` | 强制认证 | `/metrics` 鉴权模式；设 `none` 关闭鉴权（仅集群内网），设 `token` 强制校验 `EXECUTOR_METRICS_TOKEN` |
| `EXECUTOR_METRICS_TOKEN` | 空 | `/metrics` 专用 Prometheus 采集 Bearer 令牌 |
| `EXECUTOR_EGRESS_ALLOW_HOSTS` | 空 | 任务出网允许主机白名单（逗号分隔）；留空按默认公网/私网策略执行 |
| `EXECUTOR_PULL_MODE` | `false` | 设为 `true` 启用 Pull 长轮询模式 |
| `TASK_SANDBOX` | 空（直跑） | 设为 `bwrap` 启用 `bubblewrap` 沙箱（含工作根目录 `--tmpfs` 遮蔽，可经 `docker-compose.secure.yml` 开启） |
| `WORK_DIR` | `/tmp/autocodeflow/tasks` | 任务工作目录与临时日志路径 |
| `MAX_CONCURRENT_TASKS` | `10` | 最大并发任务数（范围 `1..10000`） |
| `TASK_TIMEOUT_SECONDS` | `300` | 默认任务超时秒数 |
| `TASK_MEMORY_LIMIT_MB` | `2048` | 单任务 `RLIMIT_AS` 与内存看门狗上限（MiB；`0` 不限，容器部署须严格小于容器 `mem_limit`） |
| `TASK_CPU_CONCURRENCY_ALLOWANCE` | `4`（下限 `1`） | 推导 `RLIMIT_CPU` 软限的并发系数（公式：`墙钟超时 × 并发系数 + 余量秒数`） |
| `TASK_CPU_LIMIT_MARGIN_SECONDS` | `60`（下限 `0`） | 推导 `RLIMIT_CPU` 软限的额外余量秒数 |
| `HEARTBEAT_INTERVAL_SECONDS` | `30` | 心跳间隔秒数（范围 `5..60`） |
| `PYPI_REGISTRY_URL` | 空（公共 PyPI） | 私有 PyPI 索引地址（如 `http://registry-pypi:8003/simple/`，禁止内嵌凭据） |
| `PKG_CACHE_MAX_BYTES` | `4294967296`（4 GiB） | 依赖缓存目录配额上限 |
| `PACKAGE_DOWNLOAD_MAX_BYTES` | `209715200`（200 MiB） | 单包下载体积上限 |
| `EXECUTOR_ARTIFACT_MAX_BYTES` | `104857600`（100 MiB） | 单产物最大字节预算上限 |
| `EXECUTOR_ARTIFACT_MIN_FREE_DISK_BYTES` | `268435456`（256 MiB） | `WORK_DIR` 产物写入前要求保留的最小可用磁盘空间（`0` 关闭下限） |
| `LOG_LEVEL` / `LOG_FORMAT` | `INFO` / `text` | 日志级别与输出格式（设 `json` 输出单行结构化 JSON） |

## 测试与校验

```bash
cd apps/executor-python

# 隔离本地 .env 运行单元测试（仓库根亦可运行 npm run test:python）
SELFTEST_SKIP_ENV_FILE=1 pytest -q
```

## 相关文档

- [执行器协议契约（executor-protocol）](../../packages/executor-protocol/README.md)
- [私有 PyPI 仓库（registry-pypi）](../registry-pypi/README.md)
- [SDK 使用指南](../../docs/sdk-guide.md)
- [部署指南](../../docs/deployment.md)
