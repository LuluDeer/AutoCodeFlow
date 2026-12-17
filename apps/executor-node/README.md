# AutoCodeFlow Node.js Executor

> **受众**：开发、调试或部署 Node.js / 通用执行器的工程师。
> **状态**：稳定 · **最后核对**：2026-12-17
> AutoCodeFlow 服务端 Node.js / 通用执行器（`2.0.0`，协议 `v9`，`AGPL-3.0-only`），同时也是桌面执行器内嵌执行引擎的唯一源码真值源。

## 技术栈与核心能力

- **运行环境**：Node.js `>= 24` + Express 5 + Zod 4，容器镜像基于 `node:24-alpine` 并预装 `bash`。
- **多运行时执行**：支持 `node`、`python`（经宿主 Python 或 `uv` 多版本解释器池）与 `shell`（POSIX 下由 `bash` 执行）任务，工具链探测与执行统一收敛在 `src/toolchain.ts`。
- **应用生命周期管理**：支持应用包部署、升级与卸载（`executor-node` 独有能力）。
- **Push / Pull 双模调度**：默认 Push 模式监听 HTTP 端口；设置 `EXECUTOR_PULL_MODE=true` 后改走长轮询拉取任务与控制命令，无需开放入站端口。
- **批量回调与死信队列**：执行终态与实时日志按批回传至 `admin-api`，连续失败条目自动落盘至死信队列并在恢复后重放。
- **依赖隔离与 Glue 边界**：
  - 应用包 / entrypoint 任务的 `requirements` 安装到隔离目录并按 `NPM_REGISTRY_URL` 临时生成 `0600` 权限配置（不写入持久任务目录）；
  - **Glue 脚本走系统运行时、不安装 `requirements`**，需要第三方包或 SDK 时请使用应用包渠道。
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

| 路由 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /health` · `/health/live` · `/health/ready` | 公开 | 存活与就绪探针 |
| `POST /api/execute` · `POST /api/kill/:executionId` | 执行器令牌 | 接收并执行任务 / 强制终止在跑任务 |
| `GET /api/logs/:executionId` | 执行器令牌 | 分页读取执行日志 |
| `POST /api/deploy` | 执行器令牌 | 应用部署、升级、停止与卸载 |
| `POST /api/update-package` · `GET /api/update-package/status` | 执行器令牌 | 执行器自更新与状态查询 |
| `POST /api/config/reload` | 执行器令牌 | 并发度、心跳周期等运行时配置热重载 |
| `POST /api/shutdown` | 执行器令牌 | 触发优雅停机排空在途任务与回调队列（返回 202） |

## 常用环境变量

配置定义位于 `src/config.ts`：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `BIND_ADDRESS` | `127.0.0.1` | 监听地址；容器环境需设为 `0.0.0.0` |
| `PORT` | `8002` | HTTP 监听端口 |
| `ADMIN_API_URL` | `http://admin-api:3105` | Admin API 基地址 |
| `EXECUTOR_ADDRESS` | `executor-node:8002` | 向中台注册的执行器内部地址 |
| `EXECUTOR_ADDRESS_PUBLIC` | 同 `EXECUTOR_ADDRESS` | 对外可达地址（Push 派发地址） |
| `EXECUTOR_SECRET` | — | 与 `admin-api` 对齐的共享注册密钥（兼容 `EXECUTOR_SHARED_TOKEN`） |
| `EXECUTOR_PULL_MODE` | `false` | 设为 `true` 启用 Pull 长轮询模式 |
| `MAX_CONCURRENT_TASKS` | `10` | 最大并发任务数（范围 `1..10000`） |
| `HEARTBEAT_INTERVAL_SECONDS` | `30` | 心跳间隔秒数（范围 `5..60`） |
| `NPM_REGISTRY_URL` | 空（公共 npm） | 私有 npm 仓库地址（不含内嵌凭据） |
| `NPM_REGISTRY_TOKEN` / `NPM_REGISTRY_USER` / `NPM_REGISTRY_PASS` | 空 | 私有 npm 仓库凭据（token 优先，Basic 回落） |
| `TASK_SANDBOX` | 空（直跑） | 可选 `bwrap` 沙箱模式（需宿主/容器支持） |
| `DISK_WARN_PERCENT` / `DISK_CRITICAL_PERCENT` | `90` / `95` | 磁盘水位告警（触发清理）与临界水位（拒收新任务） |
| `PACKAGE_DOWNLOAD_MAX_BYTES` | `209715200`（200 MiB） | 单包下载体积上限 |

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
