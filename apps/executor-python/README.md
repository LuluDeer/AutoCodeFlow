# AutoCodeFlow Python Executor

> **受众**：开发、调试或部署 Python 执行器的工程师。
> **状态**：稳定 · **最后核对**：2026-12-17
> AutoCodeFlow 服务端 Python 执行器（`2.0.0`，协议 `v9`，`AGPL-3.0-only`），基于 FastAPI + Python 3.12 + `uv` 构建，提供多版本解释器池与任务级虚拟环境隔离。

## 技术栈与核心能力

- **运行环境**：Python 3.12（开发兼容 Python `>= 3.10`）+ FastAPI + uvicorn + pydantic-settings + 内置 `uv`（`0.13.4`）。
- **多版本解释器与 venv 隔离**：支持任务声明 `runtimeVersion` 与 `requirements`，由 `uv` 按需获取并缓存对应版本 Python 解释器、为每次任务准备独立虚拟环境；拒绝以 `-` 开头的选项形态依赖条目（防索引劫持）。
- **Glue 脚本边界**：**Glue 脚本不创建虚拟环境、不安装 `requirements`**，直接在系统/默认运行时执行；需要第三方依赖或 SDK 的任务请使用应用包渠道。
- **可选 `bubblewrap` 沙箱**：默认不启用沙箱（直跑）；设置 `TASK_SANDBOX=bwrap`（或通过 `docker-compose.secure.yml` 叠加启用）后以只读根文件系统 + 用户命名空间隔离任务进程，并配合子进程内存看门狗（`task_memory_watchdog.py`）防内存失控。
- **Push / Pull 双模调度**：默认 Push 模式监听 HTTP 端口；设置 `EXECUTOR_PULL_MODE=true` 后经 `POST /executors/pull` 长轮询取件，无需开放入站端口。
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

| 路由模块 | 主要端点 | 说明 |
| --- | --- | --- |
| `routers/health.py` | `GET /health` · `/health/live` · `/health/ready` | 存活与就绪探针 |
| `routers/execute.py` | `POST /api/execute` · `POST /api/kill/{execution_id}` | 协议闸门校验、venv 安装、子进程执行与终止 |
| `routers/logs.py` | `GET /api/logs/{execution_id}` | 分页拉取执行日志 |
| `routers/config.py` | `POST /api/config/reload` | 并发上限、心跳周期等运行时配置热重载 |

## 常用环境变量

配置定义位于 `config.py`：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `APP_NAME` | `executor-python-1` | 执行器名称 |
| `BIND_ADDRESS` | `127.0.0.1` | 裸机默认监听地址；容器环境设为 `0.0.0.0` |
| `PORT` | `8001` | HTTP 监听端口 |
| `ADMIN_API_URL` | `http://admin-api:3105` | Admin API 基地址 |
| `EXECUTOR_ADDRESS` | `executor-python:8001` | 向中台注册的执行器内部地址 |
| `EXECUTOR_ADDRESS_PUBLIC` | 空 | 对外可达地址（留空回落 `EXECUTOR_ADDRESS`） |
| `EXECUTOR_SECRET` | 空 | 与 `admin-api` 对齐的共享注册密钥（兼容 `EXECUTOR_SHARED_TOKEN`） |
| `EXECUTOR_PULL_MODE` | `false` | 设为 `true` 启用 Pull 长轮询模式 |
| `TASK_SANDBOX` | 空（直跑） | 设为 `bwrap` 启用 `bubblewrap` 沙箱（可经 `docker-compose.secure.yml` 开启） |
| `WORK_DIR` | `/tmp/autocodeflow/tasks` | 任务工作目录与临时日志路径 |
| `MAX_CONCURRENT_TASKS` | `10` | 最大并发任务数（范围 `1..10000`） |
| `TASK_TIMEOUT_SECONDS` | `300` | 默认任务超时秒数 |
| `HEARTBEAT_INTERVAL_SECONDS` | `30` | 心跳间隔秒数（范围 `5..60`） |
| `PYPI_REGISTRY_URL` | 空（公共 PyPI） | 私有 PyPI 索引地址（如 `http://registry-pypi:8003/simple/`，禁止内嵌凭据） |
| `PKG_CACHE_MAX_BYTES` | `4294967296`（4 GiB） | 依赖缓存目录配额上限 |
| `PACKAGE_DOWNLOAD_MAX_BYTES` | `209715200`（200 MiB） | 单包下载体积上限 |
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
