# 三执行器测试（node / python / desktop）

> 所属: docs/atlas/07-testing · 最后核对: 2026-12-28 · 对应代码: apps/executor-node/、apps/executor-python/、apps/executor-desktop/package.json 与 src/main/*.selftest.ts

## executor-node（Jest）

- **怎么跑**：`cd apps/executor-node && npx jest`（根目录 `npm run test:node`）；CI 的 `executor-node-test` job 依次跑 `npm run lint`（`node scripts lint: eslint src --ext .ts`）→ `npm run build`（**build 即 tsc 全量类型检查**）→ `npm test -- --coverage`（显式带 `--coverage` 才会触发覆盖率门）。
- **配置**：package.json `"jest"` 键内联：`preset: ts-jest`、`testRegex: ".*\\.spec\\.ts$"`、testEnvironment=node；`collectCoverageFrom` 覆盖 `src/**/*.ts` 并排除 `src/main.ts`、`src/generated/**`、`*.spec.ts`、`__tests__/**`；`coverageThreshold.global`：**statements 78 / branches 62 / functions 80 / lines 80**（%）。结构上不读 `.env`（测试从不导入 `src/main.ts`），由 `check:executor-node-env-hermetic` 守卫钉住。
- **规模**：`src/` 下 **114** 个 `*.spec.ts`，`it/test` **1841** 处（静态统计，2026-12-28 复核；实跑数以 CI 输出为准）。

### spec 清单（守护什么，节选——`src/*.spec.ts`、`src/__tests__/*.spec.ts`、`src/routes/*.spec.ts`、`src/lib/*.spec.ts` 就近分布）

| spec | 守护点 |
|---|---|
| `task-worker.spec.ts` | 任务执行主循环（领任务→跑→上报） |
| `scheduler.spec.ts` | 定时任务拉取与调度窗口 |
| `callback.spec.ts` | 执行回调上报 |
| `callback.sharding.spec.ts` | 回调分片写（大结果集切批） |
| `file-logger.spec.ts` | 本地文件日志写入与轮转 |
| `routes/logs.spec.ts` | 日志查询路由 |
| `middleware/auth.spec.ts` | 共享密钥（EXECUTOR_SECRET）认证中间件 |
| `env-whitelist.spec.ts` | 任务环境变量白名单（防注入面） |
| `zip-guard.spec.ts` | 压缩包/路径防护 |
| `execution-callback-token.spec.ts` | 回调 token 生成与校验 |
| `admin-client.spec.ts` | 与 admin-api 通信的客户端封装 |
| `artifacts.spec.ts` | 产物上传 |
| `lib/download.spec.ts` | 下载（运行机包等） |
| `config.spec.ts` | 配置解析/默认值 |
| `routes/execute.spec.ts` | 执行入口路由 |
| `routes/execute.traceparent.spec.ts` | 执行入口的 traceparent 链路追踪 |
| `routes/health.spec.ts` | 健康检查端点 |
| `routes/config.spec.ts` | 配置下发/热更新路由 |
| `routes/update-package.spec.ts` | 运行机包自更新 |
| `routes/deploy.spec.ts` | 应用部署接收面 |
| `routes/prepare-failure-reason.spec.ts` | 失败原因归类准备 |
| `egress-sandbox-probe.spec.ts` | 出网策略干跑探测与 SSRF 防护（`POST /api/probe-egress`） |
| `diagnostics-metrics.spec.ts` / `runtime-telemetry.spec.ts` | 原生 Prometheus `/metrics`（默认 fail-closed）、`/api/diagnostics`、磁盘余额与运行时遥测 |
| `executor-protocol-contract.spec.ts` / `executor-protocol-endpoints.spec.ts` / `protocol-schemas.spec.ts` | `packages/executor-protocol/protocol.json` 双端契约与端点登记 |

- **失败时先看**：先跑 `npm run build` 排除类型错误；lint 红跑 `npm run lint`；覆盖率红看 `--coverage` 摘要与阈值 78/62/80/80；POSIX 假设类失败（taskkill 树杀、SIGBREAK、.cmd glue）看 CI `windows-node-tests` job——那是 Windows 兼容修复的防回退闸（含 executor-node / acf-cli / mcp-server 三包矩阵），深挖见 [WINDOWS-TESTING-PLAN](../../archive/plans/windows-testing-plan.md)。执行链路语义背景见 [executor-node README](../01-apps/executor-node/README.md) 与 [execution-pipeline](../01-apps/executor-node/execution-pipeline.md)。

## executor-python（pytest）

- **怎么跑**：`cd apps/executor-python && python -m pytest -q`（根目录 `npm run test:python`）；CI 装 `pytest pytest-cov httpx pytest-asyncio` 后 `python -m pytest --tb=short`。
- **配置**：`apps/executor-python/pytest.ini`——`testpaths = tests`、`addopts = -q --cov=. --cov-report=term-missing --cov-fail-under=86`（启用 pytest-cov，源码侧防倒退地板 **86%**；`filterwarnings = error` 全量 strict，仅对 starlette.testclient / anyio 两条三方库噪声精确豁免，升级三方库后应复核回收）。`apps/executor-python/.coveragerc` 的 `[run] omit = tests/*` 把测试代码从分母剔除（否则测试比源码还多会虚增覆盖率）。`tests/conftest.py` 的 autouse fixture `_close_asyncio_loops` 在用例结束当场 close loop + gc.collect，支撑 ResourceWarning strict。
- **规模**：**97** 个 `test_*.py`（`tests/` 平铺），`def test_` 共 **1480** 个（静态同步方法）+ **232** 处 `async def test_`，两类合计 **1712**（parametrize 展开后的实跑数以 CI 输出为准）。

### test 文件清单（守护什么，节选）

| 文件 | 守护点 |
|---|---|
| `test_registration.py` | 注册与身份初始化 |
| `test_re_register.py` | 重注册与身份延续（[executor-registration](../04-flows/executor-registration.md)） |
| `test_execute.py` | 任务执行主体 |
| `test_kill.py` | 终止（进程树杀） |
| `test_concurrency.py` | 并发上限与队列行为 |
| `test_callback_persistence.py` | 回调持久化 |
| `test_callback_drain_cancel.py` | 排空/停机期间的排空取消与槽位释放语义 |
| `test_execution_callback_token.py` | 回调 token |
| `test_auth.py` | 鉴权 |
| `test_health.py` | 健康端点 |
| `test_logs.py` | 日志上报 |
| `test_artifacts.py` | 产物上传 |
| `test_scheduler.py` | 定时拉取 |
| `test_config_reload.py` | 配置热更新 |
| `test_maintenance.py` | 维护窗口语义 |
| `test_admin_api.py` | 对 admin-api 的客户端调用 |
| `test_traceparent.py` | 链路追踪头透传 |
| `test_sandbox.py` | `bwrap` 沙箱隔离与挂载顺序 |
| `test_egress_sandbox_probe.py` / `test_diagnostics_metrics.py` / `test_runtime_telemetry.py` | 出网探测、Prometheus `/metrics`、诊断与磁盘预算遥测 |
| `test_executor_protocol_contract.py` / `test_protocol_schemas.py` | 与 Node 侧对等的 `protocol.json` 契约与 schema 对拍 |

- **失败时先看**：`ResourceWarning`/`DeprecationWarning` 升级为报错时，先分辨是自身代码还是三方库（对照 pytest.ini 豁免清单注释）；覆盖率跌破 86 看 `--cov-report=term-missing` 的源码侧未覆盖行（`tests/*` 已在 `.coveragerc` 排除）；执行语义改动要跑真机验证（[VERIFY-MATRIX](../../VERIFY-MATRIX.md)）。执行器契约背景见 [executor-contract](../01-apps/executor-contract.md) 与 [executor-python README](../01-apps/executor-python/README.md)。

## executor-desktop（自测脚本 + Electron 冒烟）

无 jest/vitest，全部走 package.json scripts：

| 命令 | 内容 |
|---|---|
| `npm run test:main`（根 `test:desktop` 前半） | **144 步**串行：`npm run build:agent-worker` → `tsc -p tsconfig.selftest.json`（把 `src/main/**/*.selftest.ts` 共 **139 个文件**编译到 `dist-selftest/`）→ 依次跑 **139 个 `dist-selftest/*.selftest.js` 入口** + `apps/executor-desktop/scripts/check-i18n-keys.mjs`、`src/main/acf-console/employee-attention.selftest.mjs`、`apps/executor-desktop/scripts/gen-runtime-manifest.selftest.mjs`（path-domain / token-crypto / updater / 各 agent-* / local-agent / acf-console / gui / protocol 等；`check-selftests-wired` 类守卫拦「文件存在但未接链」） |
| `npm run test:renderer` | **67 步**：`apps/executor-desktop/scripts/ui-design-system-guard.mjs` 主跑与 `--selftest` + 51 份 `src/renderer/**/*.selftest.*` + 14 份 `tests/*.selftest.mjs`（本地工作区工具、hunk/终端桥、备份库/退出守卫、文件监听、MRU 切换、桌面 vault/doctor、布局预设、片段库、shell 策略/plan-exit、本地任务注册表、OSC 133/预览、本地浏览器桥、本地 Hooks、worktree/块 UI） |
| `npm run test:e2e` | `playwright test --config=e2e/playwright.config.js` → `e2e/desktop-smoke.spec.js`，共 **8 例**（首启渲染无白屏 / preload 桥脱敏 token 恒 `******` 且通道白名单不漂移 / 干净退出 close 后进程结束 / locale 无关化等），Playwright `_electron` 驱动 |

- 代表性子集：`path-domain.selftest.ts`（路径域边界）、`token-crypto.selftest.ts`（令牌加解密）、`updater.selftest.ts`（更新链）、`agent/*.selftest.ts`（Agent 循环/闸门/GUI 驱动/打包）、`local-agent/*.selftest.ts`（本地工作台）、`acf-console/*.selftest.ts`（中台操作台）、`agent-worker-*.selftest.ts`（子进程协议与生命周期）。**自测文件与被测代码同目录就近放置**是该应用既定模式（无独立 test 目录）；`dist-selftest/` 是编译产物目录。
- CI 挂载：
  - `desktop-linux-bundle` job：跑 `test:main` 后打 AppImage/deb（仅 PR/手动）。
  - `desktop-e2e-smoke` job：跑 `test:e2e`（**每次 develop push**，windows-latest，`ELECTRON_DISABLE_GPU=1` 软渲染兜底）。此前曾因 PR/手动门控导致 6/6 develop push 全 skip、守卫腐烂（首次真跑即暴露 locale 未钉死 + preload 通道白名单漂移两个根因）。
  - `desktop-bundle-drift` job：离线重打 ncc bundle 与入库产物 `git diff`，防 `resources/executor-node` 与 executor-node 源码漂移（W-18）。
  - `test:desktop`（`test:main` + `test:renderer`）已并入根 `npm run test:unit` 链，不再游离在 `test:unit` 之外。
- 失败时先看：`test:main` 失败看 dist-selftest 某一个自测的断言输出（tsc 编译失败则看 `tsconfig.selftest.json` 是否漏了新自测文件）；`test:e2e` 失败看 Playwright 截图与 GPU 兜底变量。桌面端结构见 [executor-desktop README](../01-apps/executor-desktop/README.md) 与 [ipc-and-security](../01-apps/executor-desktop/ipc-and-security.md)。