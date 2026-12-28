# executor-node 应用总览（Node.js 执行器）

> 所属: docs/atlas/01-apps/executor-node · 最后核对: 2026-12-28 · 对应代码: apps/executor-node/src

## 一句话定位

executor-node 是 AutoCodeFlow 的 **Express 5 单进程任务执行器**：启动时向 `admin-api` 注册并按**协议 v9** 心跳保活，支持 push 派发（`POST /api/execute`）与 pull 长轮询回连，完成 Git 拉取、manifest 合并、依赖安装、可选 `bwrap` 沙箱执行、流式密钥脱敏、日志与产物回收，以及应用部署、包自升级与全套诊断/遥测/排空运维面。它同时也是 `executor-desktop` 内置的执行内核（经 ncc 打包分发）。

## 技术栈与版本（摘自 apps/executor-node/package.json）

| 类别 | 依赖 | 版本 |
|---|---|---|
| HTTP 服务 | express | `^5.3.0` |
| HTTP 客户端 | axios | `1.22.0` |
| 契约校验 | zod（配合 `executor-protocol` 生成 schema） | `^4.6.7` |
| 配置 / 解析 / 日志 | dotenv · js-yaml · winston | `^18.0.10` / `^5.6.1` / `3.19.0` |
| 测试 | jest + ts-jest + supertest | `^30.5.2` / `^29.4.15` / `^7.3.2` |
| 语言 | typescript | `^5.9.3` |

常用命令（`apps/executor-node` 下）：`npm run build`（tsc）、`npm start`（`node dist/main.js`）、`npm run dev`（`ts-node-dev`）、`npm test`（Jest，`src/` 下共 **114 个** `*.spec.ts` / **1,841** 例）。

## 启动引导链（`src/main.ts`）

```text
main.ts
 ├─ 1. 预载 .env（SELFTEST_SKIP_ENV_FILE=1 时跳过）+ crypto polyfill + 2MB JSON 上限
 ├─ 2. 挂载路由
 │      app.use('/', healthRouter)               /health /health/live /health/ready /health/readiness /ready /health/admin-status
 │      app.use('/', metricsRouter)              GET /metrics（Prometheus 文本指标，独立鉴权门）
 │      app.use('/api', verifyToken, ...)        execute / logs / oplog / deploy / update-package
 │      app.use('/api', configRouter)            POST /api/config/reload（内置 verifyToken + 协议 schema 闸）
 │      app.use('/api', diagnosticsRouter)       GET /api/diagnostics · POST /api/drain
 │      app.use('/api', maintenanceOpsRouter)    GET /api/config/effective · POST /api/gc-workdir
 │      app.use('/api', egressSandboxProbeRouter)POST /api/probe-egress · POST /api/sandbox/self-test
 │      app.use('/api', runtimeTelemetryRouter)  GET /api/telemetry/runtime
 │      app.post('/api/shutdown', ...)           本机凭证优雅停机入口（202）
 ├─ 3. 启动期领取账本恢复 reconcileClaimsOnStartup() 后 app.listen(config.port)（默认 8002）：
 │      ├─ initAdminClients(config.adminApiUrls) 多 admin URL HA 初始化
 │      ├─ checkAdminApiConnectivity()           GET /api/health 探活（3 次指数退避）
 │      ├─ setOnTokenAcquired(maybeReRegister)   token 恢复补注册钩子
 │      ├─ registerExecutor()                    POST /api/executors/register（静态 token，协议 v9）
 │      ├─ startHeartbeat()                      心跳（默认 30s；上报 taskSandbox 三态、registrationConflict、deployedApps 等）
 │      ├─ startPullLoop()（pull 模式时）        长轮询领任务与控制面命令
 │      ├─ startCallbackThread()                 回调发送/重试/落盘/死信重放线程
 │      └─ startLogCleanup / startWorkDirCleanup 日志与 workDir TTL 回收
 └─ 4. 优雅停机：SIGTERM/SIGINT/SIGBREAK/HTTP_SHUTDOWN → createShutdownCoordinator
        （进入 draining → 停心跳与 pull → 关 HTTP → 等 30s → 树杀残留任务 → drain 回调 → POST /api/executors/offline）
```

运行时能力探测由 `runtime-detection.ts` + `toolchain.ts`（唯一真值源）**实跑验真**：`shell` 恒有，`node` 为宿主 node 或 Electron 复用，`python` 为宿主解释器实跑通过或自带 `uv` 可用；上报的 `type` 同源推导（有 python 能力 → `universal`，否则 `node`，仅展示用）。

## 运维诊断、排空与安全加固面

| 端点 / 能力 | 源文件 | 职责与安全约束 |
|---|---|---|
| `GET /metrics` | `src/routes/diagnostics-metrics.ts` | Prometheus 指标：在线/排空态、活跃作业、终态计数、进程内存/CPU、事件循环延迟、pull 预留槽位 |
| `GET /api/diagnostics` | `src/routes/diagnostics-metrics.ts` | 运行时版本、协议版本（v9）、排空状态、活跃任务数、脱敏 admin 拓扑、沙箱可用性与 workDir 磁盘空间 |
| `POST /api/drain` | `src/routes/diagnostics-metrics.ts`、`src/drain-state.ts` | 切换优雅排空态（拒收新任务、停止 pull 取件、可选等待在跑任务清零），支撑零停机滚动升级 |
| `GET /api/config/effective` | `src/routes/maintenance-ops.ts` | 输出当前生效运行参数快照（敏感 token/密码强制脱敏，仅回源/状态标记） |
| `POST /api/gc-workdir` | `src/routes/maintenance-ops.ts` | 按需触发受控 workDir 清理（支持 dryRun，严格保护活跃执行目录与路径边界） |
| `POST /api/probe-egress` | `src/routes/egress-sandbox-probe.ts` | 企业出站代理与目标白名单预检（默认 `dryRunPolicyOnly=true`，强 SSRF 校验与代理脱敏） |
| `POST /api/sandbox/self-test` | `src/routes/egress-sandbox-probe.ts` | 无破坏预检 `bwrap` 可用性、workDir 可写性、挂载序不变量与 canary 环境变量密钥清洗 |
| `GET /api/telemetry/runtime` | `src/routes/runtime-telemetry.ts` | 事件循环滞后分位、堆/RSS 内存、活跃句柄与运行时健康遥测 |
| `bwrap` 隔离加固 | `src/routes/execute-process-run.ts` | `TASK_SANDBOX=bwrap` 启用 bubblewrap 命名空间与只读根挂载，缺失或不可用时 **fail-closed 报错拒绝降级直跑**；经心跳 v9 `taskSandbox` 三态向控制面回报 |
| 流式密钥脱敏 | `src/secret-stream-redactor.ts`、`src/sanitize-log-text.ts` | 在子进程 stdout/stderr 逐块流式输出时实时擦除注册的凭据/secret 原文（含跨 chunk 边界），防止密钥落入实时日志、磁盘或终态回调 |

## 目录结构与关键文件

```text
apps/executor-node/src/
├── main.ts                       启动引导、路由装配、注册/补注册、pull 循环、优雅停机
├── config.ts                     全部环境变量解析（含 TASK_SANDBOX、JSON_BODY_LIMIT、双键校验）
├── admin-client.ts · admin-envelope.ts · admin-api-url.ts · admin-http-agent.ts
├── middleware/auth.ts            动态 per-executor token 获取/校验与 401 自愈
├── execution-callback-token.ts   v1.<executionId>.<expiresAt>.<hmac> 每执行回调令牌
├── env-whitelist.ts · secret-env.ts · secret-stream-redactor.ts · sanitize-log-text.ts · redact-url.ts
│                                 子进程 env 白名单、凭据注入、流式密钥脱敏与 URL 脱敏
├── scheduler.ts · deployed-apps.ts · installed-packages.ts · heartbeat-state.ts
│                                 协议 v9 心跳组装（含 taskSandbox/registrationConflict/deployedApps/installedPackages）
├── callback.ts · callback-attemptseq.ts · dead-letter-sidecar.ts · claim-ledger.ts
│                                 批量回调、attemptSeq 回传、落盘死信重放与启动领取账本恢复
├── drain-state.ts · shutdown-state.ts · task-worker.ts · pull.ts · pull-ack.ts · pull-schedule.ts
├── artifacts.ts · file-logger.ts · log-stream-pusher.ts · log-page-index.ts · manifest.ts · oplog.ts
├── toolchain.ts · runtime-detection.ts · interpreters.ts · python-venv.ts · memory-watchdog.ts · process-rlimits.ts
├── git-cache.ts · git-repo-credentials.ts · git-repo-dns-resolver.ts · git-repo-network-policy.ts · pkg-cache.ts
├── safe-path.ts · path-safety.ts · zip-guard.ts · zip-safety.ts · param-env.ts · device-identity.ts · task-channel.ts
├── lib/ · generated/             SSRF/下载/地址分类工具；executor-protocol 生成的 zod schema（勿手改）
└── routes/
    ├── execute.ts（及 execute-*.ts） POST /api/execute + POST /api/executions/:id/kill
    ├── health.ts                     /health /health/live /health/ready /health/readiness /ready /health/admin-status
    ├── logs.ts · oplog.ts            GET /api/logs/:executionId · GET /api/oplog
    ├── deploy.ts（及 deploy-*.ts）   POST /api/deploy · /api/app-start|stop|uninstall · GET /api/app-status
    ├── update-package.ts             POST /api/update-package · GET /api/update-package/status
    ├── config.ts                     POST /api/config/reload
    ├── diagnostics-metrics.ts        GET /metrics · GET /api/diagnostics · POST /api/drain
    ├── maintenance-ops.ts            GET /api/config/effective · POST /api/gc-workdir
    ├── egress-sandbox-probe.ts       POST /api/probe-egress · POST /api/sandbox/self-test
    └── runtime-telemetry.ts          GET /api/telemetry/runtime
```

## 关键环境变量（核实于 `config.ts` 与 `.env.example`）

| 变量 | 默认值 | 说明 |
|---|---|---|
| `APP_NAME` / `PORT` | `executor-node-1` / `8002` | 注册显示名与监听端口 |
| `EXECUTOR_ADDRESS` / `EXECUTOR_ADDRESS_PUBLIC` | `executor-node:8002` / 同前 | 回调与对外注册地址 |
| `ADMIN_API_URL` / `_INTERNAL` / `_EXTERNAL` / `ADMIN_API_URLS` | `http://admin-api:3105` | 单/多地址 HA 控制面基址 |
| `EXECUTOR_SHARED_TOKEN` / `EXECUTOR_SECRET` | 空 | 共享引导 token（缺省 fail-closed；本地免 token 须显式 `EXECUTOR_ALLOW_NO_TOKEN=true`） |
| `EXECUTION_CALLBACK_SECRET` | 空 | 每执行回调令牌 HMAC 源（缺省回退 `tokenHash` → 共享 token） |
| `EXECUTOR_PULL_MODE` | `false` | 启用 pull 长轮询取件与控制面命令通道（零入站暴露） |
| `TASK_SANDBOX` | 空（直跑） | 设为 `bwrap` 启用 fail-closed 沙箱隔离，并随协议 v9 心跳三态上报 |
| `WORK_DIR` / `MAX_CONCURRENT_TASKS` / `TASK_TIMEOUT_SECONDS` | `/tmp/autocodeflow/tasks` / `10` / `300` | 工作目录、并发上限与默认超时 |
| `HEARTBEAT_INTERVAL_SECONDS` / `LOG_RETENTION_DAYS` | `30` / `7` | 心跳周期与日志/工作目录/死信 TTL |
| `NPM_REGISTRY_URL` / `NPM_REGISTRY_TOKEN` / `NPM_REGISTRY_USER` / `NPM_REGISTRY_PASS` | 空 | 私有 npm 源与凭据（写入临时 `.npmrc`，永不进子进程 env/日志） |
| `PYPI_REGISTRY_URL` / `PYPI_EXTRA_INDEX_URL` / `PYPI_REGISTRY_USERNAME` / `PYPI_REGISTRY_PASSWORD` | 空 | 私有 PyPI 源与 0600 `NETRC` 凭据通道（不穿透宿主 `NETRC`） |

## 与其他组件的关系

- **依赖 `admin-api`**：遵循 [执行器协议契约](../executor-contract.md)（v9），契约 schema 由 [executor-protocol](../../02-packages/executor-protocol.md) 生成。
- **依赖 `registry-npm` / `registry-pypi`（可选）**：安装任务与部署应用的内部依赖。
- **被 `executor-desktop` 托管**：经 ncc 打包内置于桌面客户端子进程中运行（见 [executor-desktop](../executor-desktop/README.md)）。

## 相关文档

- [执行管线细节](execution-pipeline.md) · [执行器协议契约](../executor-contract.md) · [三种执行器对比](../executors-comparison.md)
- [Verdaccio 私服](../registry-npm.md) · [PyPI 私服](../registry-pypi/README.md)
