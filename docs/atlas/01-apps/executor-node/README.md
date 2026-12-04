# executor-node 应用总览（Node.js 执行器）
> 所属: docs/atlas/01-apps/executor-node · 最后核对: 2026-12-04 · 对应代码: apps/executor-node/src

## 一句话定位

executor-node 是 AutoCodeFlow 的 **Express 4 单进程任务执行器**：启动时向 admin-api 注册并心跳保活，接收 `POST /api/execute` 派发，完成 git 拉取 / manifest 合并 / 依赖安装 / 子进程执行 / 日志与产物回收，通过批量回调接口上报终态。它同时也是桌面执行器（executor-desktop）内置的执行内核（经 ncc 打包后随桌面端分发）。

## 技术栈与版本（摘自 apps/executor-node/package.json）

| 类别 | 依赖 | 版本 |
|---|---|---|
| HTTP 服务 | express | 4.22.2 |
| HTTP 客户端 | axios | 1.21.0 |
| 配置 | dotenv | ^17.4.2 |
| manifest 解析 | js-yaml | ^4.1.0 |
| 进程日志 | winston | 3.19.0 |
| 测试 | jest + ts-jest + supertest | 29.7.0 / 29.4.12 / 7.2.2 |
| 语言 | typescript | 5.8.3 |

常用命令（apps/executor-node 下）：`npm run build`（tsc）、`npm start`（node dist/main.js）、`npm run dev`（ts-node-dev）、`npm test`（jest，测试文件为 `src/**/*.spec.ts`）。

## 启动引导链（src/main.ts）

```text
main.ts
 ├─ 1. dotenv.config(../.env)                  预载 .env（先于任何 config 读取）
 ├─ 2. crypto polyfill（Node < 19 补 globalThis.crypto）
 ├─ 3. 挂载路由
 │      app.use('/', healthRouter)             /health /health/live /health/ready（免鉴权）
 │      app.use('/api', verifyToken, ...)      execute / logs / deploy / update-package
 │      app.use('/api', configRouter)          /api/config/reload（内部自带 verifyToken）
 ├─ 4. app.listen(config.port)（默认 8002）后：
 │      ├─ initAdminClients(config.adminApiUrls)   多 admin 地址 HA 初始化
 │      ├─ checkAdminApiConnectivity()             GET /api/health 探活（3 次指数退避）
 │      ├─ setOnTokenAcquired(maybeReRegister)     token 恢复钩子（N41 补注册）
 │      ├─ registerExecutor()                      POST /api/executors/register（静态 token）
 │      ├─ startHeartbeat()                        心跳（默认 30s，1s 轮询器驱动）
 │      ├─ startCallbackThread()                   回调发送/重试/落盘线程（1s 循环）
 │      └─ startLogCleanup / startWorkDirCleanup   日志与 workDir 7 天 TTL 回收
 └─ 5. 优雅停机：SIGTERM/SIGINT/SIGBREAK/uncaughtException → gracefulShutdown
        （停心跳 → 关 HTTP → 停 worker → 等 30s → 树杀残留任务 → drain 回调 → POST /api/executors/offline）
```

注册时上报的运行时能力由 `runtime-detection.ts` 的 `detectRuntimesOnHost()` 探测，
其真值来自 `toolchain.ts`（**运行时工具链单一真值源**）：`shell` 恒有（系统
cmd/bash 提供）；`node` 与 `python` 由**实跑结论**决定——`node` 为"宿主 node
实跑通过 **或** Electron 自身可复用"，python 走**双通道**（宿主 `python3`/`python`/
`py` 实跑 `--version` 成功，**或**自带 uv 可用）。

> **为什么必须收敛到 `toolchain.ts`**（2026-10 生产事故修复）：此前能力上报与
> 任务执行是**两套代码、两个真值源**，"上报的"与"能兑现的"可以互不一致且双方都
> 不报错。两个实证形态：①`node` 被当"自证"（本进程跑在 Node 里），而桌面端执行器
> 实际由 Electron 以 `ELECTRON_RUN_AS_NODE=1` 启动、任务侧硬编码裸 `node.exe`
> → 没装 Node 的机器仍上报 `node`、任务必 ENOENT；②python 无版本任务的宿主兜底在
> Windows 上常命中 **Microsoft Store 的 App Execution Alias 占位 stub**（文件存在、
> spawn 命中、实跑 exit 9009）。现判定一律**实跑验真**，且能力上报与任务执行
> **共用同一解析器**。**残余**：`git`/`npm` 仍是宿主依赖（已探测但调用点未消费），
> 详见 `docs/design/desktop-self-contained-runtime/DESIGN.md` 的「遗留动作」。

> 历史坑（已修）：原实现用 `which python3|python` 判定。**Windows 上没有
> `which`**（`spawnSync` 返回 ENOENT、`status === null`），而代码只判
> `status === 0`，于是 Windows 客户端**恒定**上报 `shell,node` —— 哪怕机器上
> 装了 Python。由于 admin 侧派发只按 `capabilities` 过滤、且任务 runtime 缺省
> 是 `python`，后果是新设备"注册成功但任务永远派不过来"。现改为实跑探测，
> 并对不存在命令正确回落。

上报的 `type` 由同一份 runtimes 同源推导（`reportedExecutorType()`）：
具备 python 能力 → `universal`，否则 `node`。`type` **只用于后台展示，不参与
派发**；派发只看 `capabilities`。

## 目录结构与关键文件

```text
apps/executor-node/src/
├── main.ts                       启动引导、注册/补注册、pull 模式取件循环、优雅停机
├── config.ts                     全部环境变量集中解析（WORK_DIR 大小写不敏感 getter；
│                                 PYPI_REGISTRY_USERNAME/PASSWORD 双键校验，见环境变量表）
├── admin-client.ts               多 admin URL 故障转移 + 401 自愈（request/forceTokenRefresh）
├── admin-envelope.ts / admin-api-url.ts / admin-http-agent.ts
│                                 admin 信封解包 + tokenHash 采纳；base URL 归一化；HTTP agent
├── middleware/auth.ts            执行器动态 token 获取/校验（verifyToken 门 + fetchToken）
├── execution-callback-token.ts   v1.<executionId>.<expiresAt>.<hmac> 每执行回调令牌（N23）
├── env-whitelist.ts / secret-env.ts / redact-url.ts
│                                 子进程 env 白名单（SEC-01）、secret 注入与 URL 脱敏
├── scheduler.ts                  心跳报文组装（CPU/内存/运行数/活性上报/死信数；
│                                 协议 v7 起随心跳上报 deployedApps/installedPackages）
├── deployed-apps.ts / installed-packages.ts
│                                 协议 v7 事实源：apps/<appId>/releases/ 扫描（5c 双布局：
│                                 新 releases/<version>/<deploymentId>/ 两段 + 旧单段识别）
│                                 与执行器包 manifest 扫描，各带 TTL 缓存（心跳 30s 一拍）
├── callback.ts / dead-letter-sidecar.ts
│                                 回调队列/批量/退避/落盘/死信；死信 sidecar 对账重放
├── task-worker.ts                按 taskId 串行的 TaskWorker 池 + 空闲回收（5 分钟）
├── pull.ts                       ARCH-32 pull 模式长轮询取件（25s；E-01 先预留槽位）
├── artifacts.ts                  产物收集（≤20 个、单个 ≤100MB）与 PUT 上传
├── file-logger.ts / log-stream-pusher.ts
│                                 logs/<日期>/<executionId>.log 缓冲写 + TTL；日志流推送
├── manifest.ts                   manifest.yaml/yml 加载与任务字段合并
├── toolchain.ts / runtime-detection.ts / interpreters.ts / python-venv.ts / python-defaults.ts
│                                 运行时工具链单一真值源、能力探测（实跑验真）、多版本解释器池与 venv
├── memory-watchdog.ts / process-rlimits.ts / commands.ts / run-command.ts
│                                 内存看护、进程 rlimit、命令封装与子进程运行
├── heartbeat-state.ts / startup-identity.ts / executor-instance-id.ts / device-identity.ts
│                                 心跳状态、进程生命身份、实例 ID、设备指纹
├── safe-path.ts / path-safety.ts / zip-guard.ts / zip-safety.ts / param-env.ts
│                                 路径与 zip 安全（safe-path 187→path-safety 统一判据）、params→env 注入（A-11R）
├── git-cache.ts / git-repo-credentials.ts / git-repo-dns-resolver.ts / git-repo-network-policy.ts
│                                 gitRepo 任务：裸仓库缓存（558）、凭据注入、DNS 解析钩子、
│                                 DNS rebinding/私网出网策略（284，与 python 侧同判据）
├── pkg-cache.ts / shared-cache-lock.ts
│                                 执行器包与依赖缓存（297）、跨进程缓存锁（132）
├── task-channel.ts               R75：任务走哪条下载通道的判定（此前 node 侧散落成三份，现为唯一事实源）
├── log-page-index.ts / callback-attemptseq.ts / pull-schedule.ts
│                                 日志行号分页索引（392）、回调 attempt 序号单调（32）、pull 轮询节流（120）
├── capabilities.ts / shutdown-state.ts / logger.ts
│                                 能力集合归一（39）、停机阶段状态机（28）、进程级 logger（62）
├── lib/ · generated/             内部工具库；executor-protocol 生成的 zod schema（勿手改，见
│                                 [executor-protocol](../../02-packages/executor-protocol.md)）
└── routes/
    ├── execute.ts                POST /execute + POST /executions/:id/kill（核心管线，见 execution-pipeline.md）
    ├── health.ts                 /health /health/live /health/ready
    ├── logs.ts                   GET /logs/:executionId?fromLine=&limit=（≤2000/页）
    ├── deploy.ts                 应用部署接收（git/zip 包 → 装依赖 → once/daemon/scheduled；
    │                             releases/ 按版本组 prune：KEEP_VERSIONS=3 组、组内全保，
    │                             EXECUTOR_KEEP_VERSIONS 可调；current 软链切活版本）
    ├── update-package.ts         POST /update-package（下载→SHA-256 校验→解压替换→回调确认）
    └── config.ts                 POST /config/reload 配置热更（含 workDir 安全切换）
```

## 环境变量表（config.ts + .env.example 核实）

| 变量 | 默认值 | 说明 |
|---|---|---|
| `APP_NAME` | `executor-node-1` | 注册显示名 |
| `PORT` | `8002` | HTTP 监听端口 |
| `EXECUTOR_ADDRESS` | `executor-node:8002` | admin-api 回调本执行器的地址 |
| `EXECUTOR_ADDRESS_PUBLIC` | 同 `EXECUTOR_ADDRESS` | 对外注册地址（注册/心跳/回调均携带它） |
| `ADMIN_API_URL` | `http://admin-api:3105` | admin-api 基础地址 |
| `ADMIN_API_URL_INTERNAL` / `_EXTERNAL` / `ADMIN_API_URLS` | 空 | 内网/外网地址、多地址 HA（优先级 URLS > INTERNAL > URL） |
| `EXECUTOR_SHARED_TOKEN` / `EXECUTOR_SECRET` / `--token` | 空 | 共享引导 token（三者优先级从左到右） |
| `EXECUTION_CALLBACK_SECRET` | 空 | 每执行回调令牌的专用 HMAC 源（N26 缺省回退 tokenHash→共享 token） |
| `WORK_DIR` | `/tmp/autocodeflow/tasks` | 任务工作根目录（键名大小写不敏感回退） |
| `MAX_CONCURRENT_TASKS` | `10` | 并发上限（心跳随 E9 上报热更值） |
| `TASK_TIMEOUT_SECONDS` | `300` | 默认任务超时 |
| `HEARTBEAT_INTERVAL_SECONDS` | `30` | 心跳间隔 |
| `LOG_RETENTION_DAYS` | `7` | 日志/工作目录/死信 TTL |
| `NPM_REGISTRY_URL` | 空 | 任务 npm 依赖私服（写入临时 .npmrc） |
| `NPM_REGISTRY_TOKEN` | 空 | 私服 `_authToken`（Bearer，永不进子进程 env、不打日志） |
| `NPM_REGISTRY_USER` / `NPM_REGISTRY_PASS` | 空 | 私服 Basic 凭据（`_auth` 行，N-1：与 token 二者配一即可，token 优先；compose 缺省回落 `REGISTRY_USER`/`REGISTRY_PASS`） |
| `PYTHON_REGISTRY_URL` | 空 | deploy.ts 的 pip 安装索引（旧别名，PYPI_REGISTRY_URL 优先） |
| `PYPI_REGISTRY_URL` / `PYPI_EXTRA_INDEX_URL` | 空 | 私有 PyPI 源 / 附加索引（对齐 python 侧命名；留空 pypi.org） |
| `PYPI_REGISTRY_USERNAME` / `PYPI_REGISTRY_PASSWORD` | 空 | **P1（2026-10-25）netrc 凭据通道**：两键必须同时配置且至少一索引已设，否则启动告警。凭据写成 0600 netrc 文件，仅以 `NETRC` env 键注入 uv/pip install 子进程——不进 argv/日志/URL userinfo/主进程环境；宿主 `NETRC` 不穿透（测试钉住）。node/python 同语义注入（node 挂 uv 池目录）。留空 = 无凭据通道（私有源匿名 401，与历史一致） |
| `REQUIRE_TOKEN` | 空 | `true` 时无 token 则拒绝 /api/*（默认 dev 放行） |
| `LOG_LEVEL` | `info` | winston 级别 |

## 与其他组件的关系

- **依赖 admin-api**：注册/心跳/回调/令牌/日志回捞全部走 admin-api（契约见 [执行器协议契约](../executor-contract.md)、[执行器注册流程](../../04-flows/executor-registration.md)、[回调上报](../../04-flows/execution-callback.md)）；模块级拆解见 [admin-api executor 模块](../admin-api/modules/executor.md)。
- **依赖 registry-npm / registry-pypi（可选）**：任务依赖经 `NPM_REGISTRY_URL` 指向 Verdaccio（见 [registry-npm](../registry-npm.md)）；应用部署的 pip 走 `PYTHON_REGISTRY_URL`（见 [registry-pypi](../registry-pypi/README.md)）。
- **被 executor-desktop 依赖**：桌面端把本执行器经 `apps/executor-desktop/scripts/bundle-executor.sh`（@vercel/ncc）打包为 `resources/executor-node/index.js` 子进程运行（见 [executor-desktop](../executor-desktop/README.md)）。
- **被 admin-api 的 executor-package 模块分发**：`GET /api/executors/artifact/executor-node.tar.gz` 安装脚本通道即本应用的打包产物。

## 常见改动场景

- **新增任务入参/字段**：改 `routes/execute.ts` 的 `ExecuteRequest` + `prepareExecution()`，同步 admin 侧派发载荷（`executor.service.ts dispatchExecution`）与 [执行器协议契约](../executor-contract.md)。
- **调整依赖安装策略**：npm 安装在 `routes/execute.ts`（`.node_modules/<taskId>`、临时 .npmrc、`--ignore-scripts`）；pip 安装在 `routes/deploy.ts installDeps()`。
- **接入新私服鉴权**：改 `buildNpmRcContent()`（scope 行/`_authToken` 行生成）；私服侧配置见 [registry-npm](../registry-npm.md)。
- **换心跳字段**：改 `scheduler.ts sendHeartbeat()` 并保持 admin `executor.controller.ts heartbeat()` 白名单同步（额外字段会被丢弃）。

## 相关文档

- [执行管线细节](execution-pipeline.md) —— 领取/prepare/子进程/回调全链路
- [执行器协议契约](../executor-contract.md) —— 注册/心跳/派发/回调字段表
- [三种执行器对比](../executors-comparison.md)
- [Verdaccio 私服](../registry-npm.md) · [PyPI 私服](../registry-pypi/README.md)
