# 三种执行器横向对比

> 所属: docs/atlas/01-apps · 最后核对: 2026-12-28 · 对应代码: apps/executor-node/src、apps/executor-python、apps/executor-desktop/src

## 选型对比表

| 维度 | executor-node | executor-python | executor-desktop |
|---|---|---|---|
| 技术栈 | Express 5 + axios + Zod 4 + ts-node | FastAPI + uvicorn + httpx + uv | **Electron 45 + React 19 + Tailwind CSS 4 + Radix UI**（托管 node 内核） |
| 默认端口 | 8002（`PORT`） | 8001（`PORT`） | 8002（内置内核端口，`config.executorPort`） |
| 注册 `type` | 推导：有 python 能力 → `universal`，否则 `node`（仅展示） | `python` | 同 node 内核 |
| 注册 capabilities | 实跑探测：`shell`/`node`/`python?`（系统解释器或 `uv`） | 恒 `['python','shell']` | 同 node 内核 |
| 可执行运行时 | node / python / shell | python（主）/ node / shell | 同 node 内核 + 本地 Agent 工作台/SOP Agent |
| 依赖安装 | npm `--prefix` 到 `.node_modules/<taskId>`（支持私服 `.npmrc` + token/Basic） | `uv venv` `.venvs/<taskId>` + `uv pip install`（支持 0600 `NETRC`；不装 npm 包） | 同 node 内核 |
| 沙箱与密钥脱敏 | `bwrap`（fail-closed）+ 心跳 v9 `taskSandbox` + 流式密钥脱敏 | `bwrap`（fail-closed）+ RLIMIT + 心跳 v9 `taskSandbox` + 流式密钥脱敏 | 托管内核继承 + 桌面路径域/IPC 沙箱 + Shell AST 策略 |
| 诊断与排空面 | `/metrics`、`/api/diagnostics`、`/api/drain`、`/api/config/effective`、`/api/gc-workdir`、`/api/probe-egress`、`/api/sandbox/self-test`、`/api/telemetry/runtime` | 同左（8 个运维与自检端点双端完全对齐） | 托管内核接口 + 桌面 `Local Doctor`（7 维体检）+ `quit-guard` 排空退出 |
| 额外职责 | 应用部署（`deploy.ts`）、包自升级（`update-package.ts`）、`/api/oplog` | 磁盘 TTL 回收（`maintenance.py`）、`flock` 缓存锁 | 三模壳（本地工作台 / 原生员工模式 / 执行器 6 tab）、`personal-node` 绑定、QuickAsk、加密备份库、本地文件触发器、自更新 |
| 平台 | Linux 容器 + Windows | Linux 容器（non-root）+ Windows | Windows / macOS / Linux 桌面安装包 |
| 测试规模 | Jest：**114** 个 `*.spec.ts` / **1,841** 例 | pytest：**97** 个 `test_*.py` / **1,480** 例 | **`test:main` 144 步 + `test:renderer` 67 步** + Playwright 冒烟 + `ui-audit` |
| 典型场景 | 服务端常态任务、Node 生态、应用部署与容器集群 | Python 数据/运维脚本、uv venv 隔离与容器集群 | 个人办公机/内网桌面接入、离线 Agent、数字员工工位客户端 |

> 三者对 `admin-api` 协议（当前 **v9**）完全对齐，schema 与向量同源于 `packages/executor-protocol/protocol.json`。

## 能力与安全姿态细节

- **glue 支持**：三者均支持 `glueSource` 内联脚本（`glue_script.js/.py/.sh|.cmd`），glue 任务不装依赖直接使用系统运行时。
- **双端运维与排空面**：`executor-node` 与 `executor-python` 对称实现 Prometheus `/metrics`、`/api/diagnostics`、`/api/drain`（优雅排空拒新派发）、`/api/config/effective`（脱敏快照）、`/api/gc-workdir`（受控清盘）、`/api/probe-egress`（出站代理预检）、`/api/sandbox/self-test`（`bwrap` 与密钥清洗自检）和 `/api/telemetry/runtime`（事件循环与内存遥测）。
- **沙箱与流式脱敏对齐**：两端均通过 `TASK_SANDBOX=bwrap` 开启 bubblewrap fail-closed 沙箱并通过心跳 v9 `taskSandbox` 三态回报控制面；两端均引入 `secret-stream-redactor` 在子进程 stdout/stderr 流式输出阶段实时擦除 secrets 原文（含跨块边界）。
- **入站安全基线**：`/api/*` 均为 Bearer 门且**缺省 fail-closed**（无 token 时 503，本地免 token 需显式设 `EXECUTOR_ALLOW_NO_TOKEN=true`）；gitRepo 带 SSRF 守卫；`AUTOFLOW_CALLBACK_TOKEN` 在用户参数之后注入不可覆盖。
- **node 独有能力**：`POST /api/deploy` 应用部署、`/api/app-start|stop|uninstall`、`/api/app-status`、`POST /api/update-package`（及 status）、`GET /api/oplog` 与 `POST /api/shutdown`（共 16 条登记在 `protocol.json` 的 `executorNodeOnly` 分区）。
- **desktop 独有能力**：除托管 node 内核外，提供三模桌面界面（`workbench` / `employee` / 执行器 6 tab）、`personal-node` 自动绑定与心跳、独立员工会话窗与 QuickAsk、本地浏览器桥接、Hooks/MCP 引擎、Git Worktree、OSC 133 终端导轨、加密备份库、Local Doctor 与文件监听触发器。

## 共享协议（v9：注册 / 心跳 / 派发 / 回调）

```text
                 ┌──────────────────── admin-api (NestJS :3105 /api) ──────────────────────┐
                 │  POST /executors/register   POST /executors/token                       │
                 │  POST /executors/heartbeat  POST /executors/offline                     │
                 │  POST /executions/callback（批≤100，含 attemptSeq）                     │
                 │  PUT /executions/:id/artifacts/:name                                    │
                 └─────────────────────────────────────────────────────────────────────────┘
                      ▲ 静态共享 token 引导 → 动态 per-executor token（30min 刷新）
                      │ 心跳 v9：runningExecutionIds / reservedSlots / registrationConflict / taskSandbox
   executor-node ─────┤
   executor-python ───┤  派发：push POST /api/execute 或 pull 长轮询（均带 attemptSeq）
   executor-desktop ──┘  控制：kill / config/reload / pull commands（v2+）
```

完整字段与版本兼容矩阵见 [执行器协议契约](executor-contract.md) 与 [executor-protocol](../02-packages/executor-protocol.md)。

## 行为一致性对照（同一事件的三个实现）

| 事件 | executor-node | executor-python | executor-desktop |
|---|---|---|---|
| 启动注册失败 | `maybeReRegister` 钩子（token 恢复后补注册） | `maybe_re_register`（30s 退避 + in-flight 去重） | 随内核（另含 `personal-node` 独立生命周期） |
| token 被轮换 | 401 → `forceTokenRefresh()` 单次重试 | `request_with_self_heal` 对等重试 | 随内核 |
| 重复派发同 executionId | `liveExecutions.has` → 400 | `register_live_execution` → 400 | 随内核 |
| 同任务并发 | `TaskWorkerManager` 按 taskId 串行队列 | per-task `asyncio.Lock` | 随内核 |
| 超时与强杀 | `killProcessTree`（POSIX 组杀 / win32 `taskkill /T /F`） | `_kill_process_tree`（同两分支） | 随内核 |
| 回调投递失败 | 内存退避重试 → 落盘 → 重放 → 死信 | 退避重试 → 落盘 → 1s 扫描重放 → 死信 | 随内核 |
| 排空与停机 | `POST /api/drain` + 30s 宽限 → 树杀 → drain 回调 → offline | `POST /api/drain` + 信号排空门 + 30s 宽限 → 树杀 → drain → offline | `quit-guard` 活跃拦截 + 等内核 `stop()`（8s 兜底） |
| 密钥脱敏 | `ENV_WHITELIST` + `secret-stream-redactor.ts` | `_ENV_WHITELIST` + `secret_stream_redactor.py` | 随内核 + 桌面 IPC/错误串脱敏 |

## 跨进程缓存互斥边界（D-20 现状）

同机共享缓存目录（`.git_cache/<repo>` / `.pkg-cache/<sha256(url)>`）时，`executor-python` 已接入 `flock` 跨进程锁（`apps/executor-python/lib/file_lock.py`），`executor-node` 的 `shared-cache-lock.ts` 当前仅导出同源锁命名规则（Node core 无 `flock` 原生 API，且 `O_EXCL` 与 `flock` 不互通）。因此：

- **python ↔ python**：互斥成立；
- **python ↔ node**：不成立（compose 默认部署下两端使用独立数据卷不受影响，仅裸机共享同一 `WORK_DIR` 时存在该窗口）。

## 如何选择与组合

- **容器集群默认**：`executor-node` + `executor-python` 组合，按任务 `runtime` 路由，并开启 `TASK_SANDBOX=bwrap` 与 `/metrics` 监控采集。
- **内网办公机与数字员工工位**：`executor-desktop`（配合回连模式 `pull` 与 `personal-node` 自动绑定），零命令行接入且兼得本地工作台与原生数字员工界面。
- **同机混跑**：`executor-python` 默认 8001、`executor-node` 与 `executor-desktop` 内核默认 8002，同机部署需错开端口（桌面设置页内置端口探测）。

## 相关文档

- [executor-node](executor-node/README.md) · [执行管线](executor-node/execution-pipeline.md)
- [executor-python](executor-python/README.md)
- [executor-desktop](executor-desktop/README.md) · [窗口与页面](executor-desktop/desktop-surfaces.md)
- [执行器协议契约](executor-contract.md) · [admin-api executor 模块](admin-api/modules/executor.md)
