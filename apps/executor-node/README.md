# AutoCodeFlow Node.js Executor

> **受众**：开发、调试或部署 Node.js / 通用执行器的工程师。
> **状态**：稳定 · **最后核对**：2026-12-28
> AutoCodeFlow 服务端 Node.js / 通用执行器（`2.0.0`，协议 `v9`，`AGPL-3.0-only`），同时也是桌面执行器内嵌执行引擎的唯一源码真值源。

## 技术栈与核心能力

- **运行环境**：Node.js `>= 24` + Express 5 + Zod 4，容器镜像基于 `node:24-alpine` 并预装 `bash`。
- **多运行时执行**：支持 `node`、`python`（经宿主 Python 或 `uv` 多版本解释器池）与 `shell`（POSIX 下由 `bash` 执行）任务，工具链探测与执行统一收敛在 `src/toolchain.ts`。
- **应用生命周期管理**：支持应用包部署、升级、启停、状态查询与卸载（`executor-node` 独有能力）。
- **Push / Pull 双模与多中台 HA**：默认 Push 模式监听 HTTP 端口；设置 `EXECUTOR_PULL_MODE=true` 后改走长轮询拉取任务与控制命令，无需开放入站端口；支持通过 `ADMIN_API_URLS` 配置逗号分隔的主备控制面列表实现自动故障切换。
- **批量回调与死信队列**：执行终态与实时日志按批回传至 `admin-api`，连续失败条目自动落盘至死信队列并在恢复后重放。
- **依赖隔离与 Glue 边界**：
  - 应用包 / entrypoint 任务的 `requirements` 安装到隔离目录并按 `NPM_REGISTRY_URL` 临时生成 `0600` 权限配置（不写入持久任务目录）；
  - **Glue 脚本走系统运行时、不安装 `requirements`**，需要第三方包或 SDK 时请使用应用包渠道。
- **安全加固与稳定性守卫**：
  - **fail-closed 默认认证**：未配置任何执行器令牌时默认拒绝受保护端点请求（仅本地开发可显式设置 `EXECUTOR_ALLOW_NO_TOKEN=true`）；
  - **DNS pinning SSRF 防护**：下载、Git 仓库拉取与出网探测路径实施 DNS 固定解析及私网/云元数据拦截，防止 DNS 重绑定，并支持 `EXECUTOR_EGRESS_ALLOW_HOSTS` 收窄出网主机；
  - **流式分块边界安全密钥脱敏**（`src/secret-stream-redactor.ts`）：在日志进入缓冲区、落盘文件、实时推送与错误回调前，对注入密钥（长度 `>= 6`）、`AUTOFLOW_CALLBACK_TOKEN` 及其 URL 编码形式实施跨任意分块边界脱敏；
  - **`bwrap` 沙箱遮蔽加固**：启用 `TASK_SANDBOX=bwrap` 时对工作根目录实施 `--tmpfs` 遮蔽，隔离同机并发任务工作区；
  - **内存看门狗与产物磁盘预算守卫**：通过进程树 RSS 看门狗（`src/memory-watchdog.ts`）与产物写入前磁盘预算校验（`src/routes/runtime-telemetry.ts`）防止单任务 OOM 或打满工作目录。
- **协议契约**：当前实现版本 `2.0.0`、协议版本 `9`，请求/响应与回调校验 Schema 由 `packages/executor-protocol/protocol.json` 生成至 `src/generated/protocol.schemas.ts`。

## 快速开始

前置要求：Node.js `>= 24`。

```bash
cd apps/executor-node
npm install

# 开发模式（热重载，默认绑定 127.0.0.1:8002）
npm run dev

# 生产构建与启动
npm run build
npm start
```

> 裸机默认监听 `127.0.0.1:8002`（防意外暴露局域网）；容器编排（`docker-compose.yml`）显式注入 `BIND_ADDRESS=0.0.0.0`。

## HTTP 路由

### 公开探针与指标

| 路由 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /health` · `GET /health/live` | 公开 | 进程健康与存活探针 |
| `GET /health/admin-status` | 公开 | 控制面注册态、心跳状态与冲突标识的结构化自校验载荷 |
| `GET /health/ready` · `GET /health/readiness` · `GET /ready` | 公开 | 就绪探针（规范路径 `/health/ready`，另保留兼容别名） |
| `GET /metrics` | 按 `EXECUTOR_METRICS_AUTH` | 零依赖 Prometheus 0.0.4 文本指标（默认走执行器令牌或 `EXECUTOR_METRICS_TOKEN`） |

### 任务执行、日志与控制

| 路由 | 鉴权 | 说明 |
| --- | --- | --- |
| `POST /api/execute` · `POST /api/executions/:executionId/kill` | 执行器令牌 | 接收并执行任务 / 强制终止在跑任务 |
| `GET /api/logs/:executionId` | 执行器令牌 | 分页读取执行日志 |
| `POST /api/update-package` · `GET /api/update-package/status` | 执行器令牌 | 执行器自更新与状态查询 |
| `POST /api/config/reload` | 执行器令牌 | 并发度、心跳周期等运行时配置热重载 |
| `POST /api/shutdown` | 执行器令牌 | 触发优雅停机排空在途任务与回调队列（返回 202） |

### Day-2 运维与 SRE 诊断

| 路由 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /api/diagnostics` | 执行器令牌 | 启动前置、运行时与沙箱白名单脱敏诊断快照 |
| `POST /api/drain` | 执行器令牌 | 手动排空 / 恢复切换，支持等待在途任务收尾 |
| `GET /api/config/effective` | 执行器令牌 | 脱敏后的生效配置与来源审计 |
| `POST /api/gc-workdir` | 执行器令牌 | 清理工作目录过期任务与残余目录（支持 dry-run） |
| `POST /api/probe-egress` | 执行器令牌 | 校验出网策略与目标主机可达性 |
| `POST /api/sandbox/self-test` | 执行器令牌 | `bwrap` 沙箱可用性与隔离自检 |
| `GET /api/telemetry/runtime` | 执行器令牌 | 进程内存、事件循环延迟（P50/P95/Max）、并发水位、磁盘余量与产物预算实时遥测 |

### Node 执行器独有面（运维日志与应用生命周期）

| 路由 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /api/oplog` | 执行器令牌 | 读取执行器自身近期运维日志尾部与保留元信息 |
| `POST /api/deploy` | 执行器令牌 | 应用包部署、升级与发布控制 |
| `GET /api/app-status` | 执行器令牌 | 查询本地已部署应用运行状态 |
| `POST /api/app-start` · `POST /api/app-stop` · `POST /api/app-uninstall` | 执行器令牌 | 本地已部署应用的启动、停止与卸载 |

## 常用环境变量

配置定义位于 `src/config.ts` 及各路由模块：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `BIND_ADDRESS` | `127.0.0.1` | 监听地址；容器环境需设为 `0.0.0.0` |
| `PORT` | `8002` | HTTP 监听端口 |
| `ADMIN_API_URL` | `http://admin-api:3105` | 单节点 Admin API 基地址 |
| `ADMIN_API_URLS` | 空 | 逗号分隔的多中台 HA 主备 URL 列表；留空回落 `ADMIN_API_URL_INTERNAL` / `ADMIN_API_URL` |
| `EXECUTOR_ADDRESS` | `executor-node:8002` | 向中台注册的执行器内部地址 |
| `EXECUTOR_ADDRESS_PUBLIC` | 同 `EXECUTOR_ADDRESS` | 对外可达地址（Push 派发地址） |
| `EXECUTOR_SECRET` | 空 | 与 `admin-api` 对齐的共享注册密钥（兼容 `EXECUTOR_SHARED_TOKEN`） |
| `EXECUTOR_ALLOW_NO_TOKEN` | `false` | 是否允许无令牌放行未认证请求（默认 fail-closed，**仅限本地开发**） |
| `EXECUTOR_METRICS_AUTH` | 强制认证 | `/metrics` 鉴权模式；设 `none` 关闭鉴权（仅集群内网），设 `token` 强制使用 `EXECUTOR_METRICS_TOKEN` |
| `EXECUTOR_METRICS_TOKEN` | 空 | `/metrics` 专用 Prometheus 采集 Bearer 令牌 |
| `EXECUTOR_EGRESS_ALLOW_HOSTS` | 空 | 任务出网允许主机白名单（逗号分隔）；留空按默认公网/私网策略执行 |
| `EXECUTOR_PULL_MODE` | `false` | 设为 `true` 启用 Pull 长轮询模式 |
| `MAX_CONCURRENT_TASKS` | `10` | 最大并发任务数（范围 `1..10000`） |
| `HEARTBEAT_INTERVAL_SECONDS` | `30` | 心跳间隔秒数（范围 `5..60`） |
| `TASK_SANDBOX` | 空（直跑） | 可选 `bwrap` 沙箱模式（需宿主/容器支持，启用工作根目录 `--tmpfs` 遮蔽） |
| `TASK_MEMORY_LIMIT_MB` | `2048` | 单任务进程树 RSS 内存看门狗上限（MiB；`0` 关闭，容器部署须严格小于容器 `mem_limit`） |
| `NPM_REGISTRY_URL` | 空（公共 npm） | 私有 npm 仓库地址（不含内嵌凭据） |
| `NPM_REGISTRY_TOKEN` / `NPM_REGISTRY_USER` / `NPM_REGISTRY_PASS` | 空 | 私有 npm 仓库凭据（token 优先，Basic 回落） |
| `DISK_WARN_PERCENT` / `DISK_CRITICAL_PERCENT` | `90` / `95` | 磁盘水位告警（触发清理）与临界水位（拒收新任务） |
| `PACKAGE_DOWNLOAD_MAX_BYTES` | `209715200`（200 MiB） | 单包下载体积上限 |
| `EXECUTOR_ARTIFACT_MAX_BYTES` | `104857600`（100 MiB） | 单产物最大字节预算上限 |
| `EXECUTOR_ARTIFACT_MIN_FREE_DISK_BYTES` | `268435456`（256 MiB） | `workDir` 产物写入前要求保留的最小可用磁盘空间（`0` 关闭下限） |

## 测试与校验

```bash
npx jest              # Jest 单元测试（覆盖率门禁见 package.json）
npm run lint          # ESLint 检查
npx tsc --noEmit      # TypeScript 类型检查
```

## 相关文档

- [执行器协议契约（executor-protocol）](../../packages/executor-protocol/README.md)
- [桌面执行器（executor-desktop）](../executor-desktop/README.md)
- [私有 npm 仓库（registry-npm）](../registry-npm/README.md)
- [SDK 使用指南](../../docs/sdk-guide.md)
- [部署指南](../../docs/deployment.md)
