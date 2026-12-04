# Mac 本地全栈真机验收报告（2026-12-03）

- **任务**：共享任务板 `task-6`（Mac 本地全栈真机验收：infra + admin-api/web + 浏览器关键路径）
- **执行人**：owner-verify（全栈验收）
- **分支/目录**：`develop` / `/Users/zou/project/AutoCodeFlow`
- **验收窗口**：2026-12-03 00:26–00:59（Asia/Shanghai）
- **结论（一句话）**：在 **infra(本机 Docker PG/Redis) + admin-api(:3105) + admin-web(:5176)** 的最小组合下，**真实浏览器（Chrome 158 + Playwright 1.65）完整走通「登录页 → 管理员登录 → 工作台 → 任务列表」**，最高证据级别 = **浏览器级**；但官方启动入口 `make dev` 在 stock macOS 上**必失败**（bash 3.2 不支持 `wait -n`），且本地 dev 代理的 Origin 改写默认值与本地 CORS 白名单**漂移**，导致浏览器写链路（登录 POST）在默认配置下 403。两项均属**环境/脚本/配置缺陷**，不是业务代码缺陷，本轮未改任何应用源码。

---

## 1. 验收范围与定级

| 级别 | 本轮是否执行 | 说明 |
|---|---|---|
| 静态探查 | 辅助使用 | 仅用于确认启动脚本、env 加载、登录接口、路由与 testid；**不作为验收结论** |
| 单测 | 未执行 | 非本轮任务（交接记录已有 639/640、447/449 结果） |
| 真实进程内集成 | ✅ 执行并全部通过 | 真实 Vite dev server + 真实 Nest admin-api + 真实 PG/Redis，断言 HTTP 与 **DB 副作用** |
| 浏览器/真机 | ✅ 执行并全部通过（带运行时配置覆盖） | 真实 Chrome（非 jsdom/内存替身），截图见 §6 |

**最高证据级别：浏览器级**（但见 §9 的边界：依赖一个运行时环境变量覆盖，默认 `make dev` 路径仍阻塞）。

---

## 2. 环境事实（只写位置/版本，不写密钥值）

- macOS 27.2.1（arm64）；Node v26.14.0 / npm 11.21.3；Python 3.9.6（系统）
- Docker 29.10.1 + Docker Compose v5.8.1；CLI 实际路径 `/Applications/Docker.app/Contents/Resources/bin/docker`（bash PATH 默认没有，**所有命令前显式 export PATH**）
- 浏览器：系统 Google Chrome **158.0.8127.108**；Playwright **1.65.1**（`apps/admin-web/node_modules`）
  - ⚠️ `~/Library/Caches/ms-playwright` **为空**（未安装 Playwright 自带 Chromium）→ 本轮用 `channel: 'chrome'` 复用系统 Chrome，未下载浏览器。后续跑 `apps/admin-web/playwright.config.ts` 的权威套件前需 `npx playwright install chromium` 或显式改用 channel。
- infra（本机 Docker）：`infra-postgres-1` healthy `127.0.0.1:5432`，`infra-redis-1` healthy `127.0.0.1:6379`
- env 事实（**只记录变量名与来源**）：admin-api 进程 cwd 为 `apps/admin-api`，加载的是 `apps/admin-api/.env`（不是仓库根 `.env`）；管理员种子来自 `INITIAL_ADMIN_PASSWORD`（`apps/admin-api/.env` 与根 `.env` 值一致）；管理员 **用户名 = `admin`**，邮箱默认 `admin@autoflow.local`。

---

## 3. 无侵入准备与结论

### 3.1 `make doctor`（即 `./deploy.sh doctor`）

```bash
export PATH="/Applications/Docker.app/Contents/Resources/bin:$PATH"
./deploy.sh doctor        # exit 0
```

- 结论：**可部署，但有警告**（启动 admin-api 前 5 条，启动后复查 3 条）
- 预期警告（macOS 迁移的正常噪声）：
  - 平台：macOS（源码模式 systemd 不可用，改用 launchd/手动）
  - 端口 5432 / 6379 被 docker 占用（既有实例复用，属预期）
- 通过项：Docker 可用、磁盘 178 GB、`.env` 存在、5/5 必填项齐全、`JWT_SECRET` 64 字符强度、admin-api 启动后 DB+Redis 连通性正常。

### 3.2 docker / 端口

```text
infra-postgres-1   Up (healthy)   127.0.0.1:5432->5432
infra-redis-1      Up (healthy)   127.0.0.1:6379->6379
验收时：3105 node(LISTEN) / 5176 node(LISTEN) / 5432、6379 docker(LISTEN)
```

### 3.3 迁移

`make dev` 在失败前已跑完迁移（这也是唯一被它完成的一步）：`[migration-lock] No migrations are pending`（160 条历史迁移，无 pending）。

---

## 4. 官方启动入口：`make dev` 失败（最小可复现）

```bash
export PATH="/Applications/Docker.app/Contents/Resources/bin:$PATH"
make dev        # exit code 2
```

日志（完整日志 `/tmp/acf-verify/make-dev.log`，关键行）：

```text
==> 启动基础设施（Postgres + Redis）...           # 通过
==> 等待基础设施就绪（pg_isready，最多 60s）...    # 通过
==> 校验依赖已安装...                             # 通过（apps/*/node_modules、executor-python/.venv 齐全）
==> 运行数据库迁移...                             # 通过：[migration-lock] No migrations are pending
==> 启动所有开发服务...
  admin-api:       http://localhost:3105
  admin-web:       http://localhost:5176
  executor-python: http://localhost:8001
  executor-node:   http://localhost:8002
bash: line 0: wait: -n: invalid option
wait: usage: wait [n]
make: *** [dev] Error 2
```

- **根因（已复现确认）**：`Makefile:61` 的监工逻辑用 `bash -c '...; wait -n; ...'`，而 macOS 自带 `/bin/bash` 是 **GNU bash 3.2.57**，`wait -n` 需要 bash ≥ 4.3 → 解析期直接报 `invalid option`，**四服务一个都没起来**（端口 3105/5176/8001/8002 全部 free）。本机也没有 `/opt/homebrew/bin/bash`。
- `./dev.sh start` 是 `Makefile` 的薄转发（`exec make dev`），因此**同样失败**，不是独立问题。
- 影响：Mac 迁移后「唯一规范启动入口」`make dev` / `./dev.sh start` **在当前 macOS 上 100% 不可用**，与交接记录「未跑 make dev 全栈」一致。
- 修复建议（交给 Makefile owner，见 §8 B1）：把 `wait -n` 换成 bash 3.2 兼容的监督写法，或显式选择 bash≥4.3 并在缺失时 fail-fast 给出可操作提示。

---

## 5. 最小可验证组合启动（本轮采用）

因官方入口阻塞，采用「admin-api + admin-web」最小组合（**执行器按任务约定可选，本轮未起**）：

```bash
# 1) 依赖与迁移（make dev 已完成的步骤，单独确认）
cd apps/admin-api && npm run migration:run     # No migrations are pending

# 2) admin-api（nest start --watch）
cd apps/admin-api && npm run start:dev          # → http://localhost:3105

# 3) admin-web（vite）
cd apps/admin-web && \
  VITE_API_PROXY_ORIGIN_REWRITE=http://localhost:5176 npm run dev   # → http://localhost:5176
```

启动结果（真实进程）：

| 服务 | 端口 | 证据 |
|---|---|---|
| admin-api | 3105 | 日志 `Nest application successfully started` + `Application is running on: http://localhost:3105`；`/api/health/live` 200；`/api/health/ready` 200（`database: pass`、`redis: pass`） |
| admin-web | 5176 | `VITE v8.3.8 ready`；`GET /login` 200，HTML lang=zh-CN，标题「AutoCodeFlow 控制台 · 任务编排与执行器管理」 |
| 管理员种子 | — | 日志 `Initial admin user created (username: admin, email: admin@autoflow.local)`；PG `users` 表 1 行（username=admin, role=admin, isActive=t） |

> ⚠️ `VITE_API_PROXY_ORIGIN_REWRITE=http://localhost:5176` 是**运行时覆盖**，不是仓库默认值；原因与修复建议见 §8 B2。它不修改任何源码/.env，只在该进程内生效。

---

## 6. 真实进程内集成（HTTP + DB 副作用）

脚本：`docs/archive/audits/2026-12-03-mac-fullstack-scripts/mac-fullstack-2026-12-03-http-check.mjs`（原始结果 `docs/archive/audits/assets/mac-fullstack-2026-12-03/mac-fullstack-2026-12-03-evidence.json` 的 `httpChecks` 字段）
入口走**浏览器实际路径**：`http://localhost:5176/api/...`（vite dev proxy）→ admin-api:3105 → PG/Redis。

| # | 断言 | 结果 | 证据 |
|---|---|---|---|
| 1 | 经 vite proxy `POST /api/auth/login` 2xx | ✅ | HTTP 201 |
| 2 | 响应含 accessToken | ✅ | tokenLen=256 |
| 3 | 响应含 refreshToken | ✅ | len=257 |
| 4 | `GET /api/auth/profile` 200 且身份一致 | ✅ | username=admin, email=admin@autoflow.local, role=admin |
| 5 | `GET /api/tasks` 200 且返回列表结构 | ✅ | total=0, items=[] |
| 6 | **错误口令被拒 401**（负向，证明登录不是无脑放行） | ✅ | HTTP 401「用户名或密码错误」 |

**DB 副作用断言**（不是「接口返回成功」代替）：
- `users`：1 行种子管理员（`username=admin`、`role=admin`、`isActive=t`），浏览器登录后 `loginFailCount=0`（失败计数被成功登录清零）
- `refresh_tokens`：9 行（本轮多次真实登录签发；最后一条时间戳与浏览器登录吻合）
- `audit_logs`：19 行，全部 `action=auth.login`（登录成功审计）
- 数据范围：仅本机 Docker `infra-postgres-1` 内的 `autoflow` 开发库；**未触碰生产/远端库**，未创建业务任务数据。

> 说明：登录标识是 **username=`admin`**；用种子邮箱 `admin@autoflow.local` 登录返回 401（`auth.service.ts` 只按 username 查），详见 §8 B4。

---

## 7. 真实浏览器验收（最高证据级别）

- 工具：Playwright 1.65.1 + **系统 Google Chrome 158.0.8127.108**，`headless`，viewport 1440×900，`locale: zh-CN`
- 脚本：`docs/archive/audits/2026-12-03-mac-fullstack-scripts/mac-fullstack-2026-12-03-browser-check.mjs`（结果 `docs/archive/audits/assets/mac-fullstack-2026-12-03/mac-fullstack-2026-12-03-evidence.json` 的 `browserChecks` 字段）
- 结果：**9/9 通过**（00:44 最终运行；早前 00:38 的一次运行因 §8 B2 的 CORS 403 失败，失败截图保留为证据）

| # | 浏览器断言 | 结果 | 关键值 |
|---|---|---|---|
| 1 | 登录页可达并真实渲染表单 | ✅ | HTTP 200，URL `/login`，标题「AutoCodeFlow 控制台 · 任务编排与执行器管理」 |
| 2 | 用户名/密码/提交按钮可见 | ✅ | `input[autocomplete=username/password]` + `button[type=submit]` |
| 3 | **错误口令 → 页内 `role=alert` 错误、仍停留 /login** | ✅ | 文案「用户名或密码错误」 |
| 4 | 用 `.env` 管理员账号真实登录并离开 /login | ✅ | 跳转 `/` →（RoleHomeRedirect 拉 profile）→ `/workbench` |
| 5 | 会话真实落地 | ✅ | `localStorage['autoflow-auth'].state.token` 长度 256 |
| 6 | **工作台真实渲染** | ✅ | `[data-testid="workbench-page"]` 可见；正文含「工作台 / AI Agent 工作台 / 发起任务 / 会话」 |
| 7 | 刷新后仍停留工作台（会话持久化） | ✅ | URL `/workbench`，非登录页 |
| 8 | **任务列表可达且真实渲染** | ✅ | URL `/tasks`；标题「任务调度 共 0 个任务」，表格 9 列表头 + 空态「暂无任务/创建第一个任务/共 0 条」，无 403/404/错误页 |
| 9 | 浏览器控制台无未捕获异常 | ✅ | pageErrors=0；仅 1 条 401 资源错误（来自第 3 步**故意**错误口令），2 条导航中止（benign） |

**截图（全部为本轮真实浏览器产物）**

| 截图 | 内容 |
|---|---|
| [mac-fullstack-login-2026-12-03.png](assets/mac-fullstack-2026-12-03/mac-fullstack-login-2026-12-03.png) | 登录页（1440×900，中文界面，账号 admin） |
| [mac-fullstack-workbench-2026-12-03.png](assets/mac-fullstack-2026-12-03/mac-fullstack-workbench-2026-12-03.png) | 登录后工作台（顶栏 admin/管理员，侧栏完整，空态 Composer） |
| [mac-fullstack-tasks-2026-12-03.png](assets/mac-fullstack-2026-12-03/mac-fullstack-tasks-2026-12-03.png) | 任务列表（任务调度、表格、空态、分页） |
| [mac-fullstack-cors-blocked-2026-12-03.png](assets/mac-fullstack-2026-12-03/mac-fullstack-cors-blocked-2026-12-03.png) | **失败证据**：默认配置下登录 POST 被 CORS 白名单拒绝（§8 B2） |

---

## 8. 阻塞项与修复建议（按严重度）

### B1（P0，阻塞官方启动入口）`make dev` / `./dev.sh start` 在 stock macOS 必失败

- 证据：§4；`bash: line 0: wait: -n: invalid option`，exit 2，四服务未启动。
- 位置：`Makefile:61`（设计注释在 `Makefile:52`）；`./dev.sh` 只是 `exec make dev`。
- 建议（owner：构建/基础设施，Makefile 维护者）：
  1. **首选**：用 bash 3.2 兼容的监督循环替换 `wait -n`（轮询 `kill -0` 判断首个退出子进程并拿 `$?`），保持「任一服务退出则整体非零退出、收到 INT/TERM 时回收全部子进程」语义；或
  2. 解析期探测 bash 版本：`BASH_BIN := $(shell [ -x /opt/homebrew/bin/bash ] && echo /opt/homebrew/bin/bash || echo /bin/bash)`，版本 < 4.3 时**启动前 fail-fast** 并提示 `brew install bash`（不要像今天这样等到四服务全挂才报错）；或
  3. 把监工逻辑收进一个 Node 脚本（跨平台，天然无 bash 版本问题），Makefile 只调用它。
- 复验口径：`make dev` 在 macOS 上退出码 0/端口 3105+5176+8001+8002 全监听；`Ctrl-C` 后端口全部释放。

### B2（P1，阻塞浏览器写链路）dev 代理 Origin 改写值与本地 CORS 白名单漂移

- 现场：默认启动方式下，浏览器点「登录」→ 页内报 `请求来源未被 API 跨域白名单放行（CORS_ALLOWED_ORIGINS）`；admin-api 日志：`Origin http://127.0.0.1:8088 not allowed by CORS (403 CORS_ORIGIN_NOT_ALLOWED)` ×2。curl 直接 POST 却成功（无 Origin 头，代理不改写）——**这是「接口能通、浏览器不能通」的典型分层陷阱**。
- 位置：
  - `apps/admin-web/vite.config.ts:174`：dev proxy 对带 Origin 的请求**默认改写为 `http://127.0.0.1:8088`**（demo 栈 nginx 形态）；
  - `apps/admin-api/.env:53`：本地开发白名单是 `http://localhost:5176,http://localhost:3105`（不含 8088）。
- 已验证 workaround（本轮采用，不改源码/.env）：`VITE_API_PROXY_ORIGIN_REWRITE=http://localhost:5176 npm run dev` → 浏览器 9/9 通过。
- 建议（owner：admin-web 构建配置 + 本地 dev 文档）：
  1. 让 `make dev` 的 admin-web 启动显式带上 `VITE_API_PROXY_ORIGIN_REWRITE=http://localhost:5176`（或按 `VITE_PORT` 派生），并在 `apps/admin-web/.env` 增加注释项；或
  2. 本地白名单显式加入 `http://127.0.0.1:8088`（与 demo 栈对齐，一处配置解决两种形态）；或
  3. 更彻底：proxy 改写目标从「请求自身 Origin」派生（`localhost:5176` 这类本地同源直连形态），不再写死 demo 栈端口——需评估对 demo/8088 部署形态的影响。
- 复验口径：**不设任何覆盖环境变量**，默认 `npm run dev` 下浏览器登录成功（本轮做不到，这是与「默认开发者路径可用」的差距）。

### B3（P2，噪声/稳定性）验收窗口内 admin-api watch 反复重启

- 现场：`admin-api.log` 出现 8 次 `Nest application successfully started`、7 次 `[SHUTDOWN] Graceful shutdown did not finish within 15000ms — forcing exit(1)`；对应其他 agent 正在改 `apps/admin-api/src/modules/task-template/*`（`git status` 可见）。最终实例（pid 23711）稳定，浏览器 9/9 跑在最终实例上。
- 判断：**不是本轮验收失败项**，属并行编辑下的 `nest start --watch` 预期抖动；但 `SHUTDOWN` 卡满 15s 值得记一笔（长连接/定时器未释放）。
- 建议（owner：admin-api 基础设施/生命周期）：排查 watch 重启时 shutdown 卡住的持有者（Scheduler/队列/Outbox 轮询）；验收类任务尽量在编辑静默窗口跑，或给验收脚本加重试（本轮浏览器脚本已重跑 2 次）。

### B4（P2，文档/验收口径）管理员登录标识是 username，不是邮箱

- 现场：`admin@autoflow.local` + 正确口令 → 401；`admin` + 相同口令 → 201 并签发 token。
- 位置：`apps/admin-api/src/modules/auth/auth.service.ts:75-77`（`findByUsernameWithTotp(loginDto.username)`，仅按用户名）；种子账号 `apps/admin-api/src/modules/users/users.service.ts`（username 固定 `admin`，email 取默认 `admin@autoflow.local`，见 `apps/admin-api/src/config/configuration.ts:705-710`）。
- 影响：后续验收/交接若写「用 .env 管理员账号（邮箱）登录」会误判为登录坏掉。建议在交接/README/验收脚本里明确 **username=admin**，或（产品决策）让登录同时支持邮箱。

### B5（P2，既有噪声，非本轮引入）启动日志中的既有告警

- `Unsupported route path: "/api/*"`（Nest 11 + path-to-regexp 新语法）8 次；`Scheduler tick "checkMisfires" is still in flight — overlapping invocation skipped` 5 次。
- 与本轮环境无关、不影响登录/工作台/任务列表；建议由 admin-api owner 在后续清理（wildcard 路由改 `{*path}` 语法；检查 misfire 扫描耗时）。

---

## 9. 未覆盖 / 边界（必须与「通过」区分）

- **执行器未启动**：`make dev` 在监工行失败，未进入四服务并行段；本轮按任务约定最小组合 = admin-api + admin-web，**executor-python:8001 / executor-node:8002 健康、执行器注册、任务真实执行链路未验证**。
- **未跑 `apps/admin-web` 权威 Playwright 套件与 `e2e/legacy`**：前者缺 Playwright Chromium（见 §2），后者依赖 `scripts/e2e-full.sh` 全链编排（3105 + 8002 + 单 worker）。本轮用等价的最小真实浏览器脚本覆盖了任务要求的关键路径，并记录该取舍。
- **未验证**：任务创建/触发/执行、SOP、审批、通知、暗色主题、多视口响应式、SSO/OIDC。
- **依赖 workaround**：浏览器级通过是在 §5 的 `VITE_API_PROXY_ORIGIN_REWRITE` 覆盖下取得的；**默认配置下浏览器登录仍 403（B2）**。因此「默认可用的本地全栈」这一目标**尚未达成**，需先落 B1/B2。
- **未改业务代码/.env/锁文件**：本轮只新增 `docs/audit/**`（报告、截图、证据 JSON、验收脚本）；`git status` 中 apps/* 的改动来自其他并行 agent，非本任务。

---

## 10. 复跑方法

```bash
cd /Users/zou/project/AutoCodeFlow
export PATH="/Applications/Docker.app/Contents/Resources/bin:$PATH"

# 0) 环境体检 + infra
./deploy.sh doctor
make infra-up            # 已 healthy 则跳过

# 1) 迁移（幂等）
(cd apps/admin-api && npm run migration:run)

# 2) 最小组合启动（B1 修复前，不要用 make dev）
(cd apps/admin-api && npm run start:dev) &
(cd apps/admin-web && VITE_API_PROXY_ORIGIN_REWRITE=http://localhost:5176 npm run dev) &

# 3) 证据复跑（脚本读 apps/admin-api/.env 的 INITIAL_ADMIN_PASSWORD，不回显密钥）
node docs/audit/scripts/mac-fullstack-2026-12-03-http-check.mjs
node docs/audit/scripts/mac-fullstack-2026-12-03-browser-check.mjs
```

> 脚本内路径按本机 checkout `/Users/zou/project/AutoCodeFlow` 写死；换机器/目录时改脚本顶部的 `ROOT`/`root` 常量。脚本用系统 Chrome（`channel: 'chrome'`），无需下载 Playwright 浏览器。

---

## 11. 证据文件清单

| 文件 | 说明 |
|---|---|
| [assets/mac-fullstack-2026-12-03-evidence.json](assets/mac-fullstack-2026-12-03/mac-fullstack-2026-12-03-evidence.json) | 汇总证据：环境/doctor/make dev 失败/HTTP 检查/浏览器检查/DB 副作用/截图列表 |
| [assets/mac-fullstack-login-2026-12-03.png](assets/mac-fullstack-2026-12-03/mac-fullstack-login-2026-12-03.png) | 登录页截图 |
| [assets/mac-fullstack-workbench-2026-12-03.png](assets/mac-fullstack-2026-12-03/mac-fullstack-workbench-2026-12-03.png) | 工作台截图（已登录） |
| [assets/mac-fullstack-tasks-2026-12-03.png](assets/mac-fullstack-2026-12-03/mac-fullstack-tasks-2026-12-03.png) | 任务列表截图 |
| [assets/mac-fullstack-cors-blocked-2026-12-03.png](assets/mac-fullstack-2026-12-03/mac-fullstack-cors-blocked-2026-12-03.png) | 默认配置 CORS 403 失败截图 |
| [scripts/mac-fullstack-2026-12-03-http-check.mjs](2026-12-03-mac-fullstack-scripts/mac-fullstack-2026-12-03-http-check.mjs) | 真实进程内集成检查脚本（6 断言） |
| [scripts/mac-fullstack-2026-12-03-browser-check.mjs](2026-12-03-mac-fullstack-scripts/mac-fullstack-2026-12-03-browser-check.mjs) | 真实浏览器检查脚本（9 断言，输出截图） |

原始运行日志（本机临时目录，未入库）：`/tmp/acf-verify/{make-dev,admin-api,admin-web,admin-web-override}.log`、`doctor.txt`、`environment.txt`。

---

## 12. 收尾

- 验收结束后已停止本轮启动的 admin-api(:3105) / admin-web(:5176) 进程，避免与其他 agent 的 e2e/测试端口冲突；`infra-postgres-1` / `infra-redis-1` 保持运行。
- 本轮仅向本机开发库写入「种子管理员 1 行 + 登录会话 refresh_tokens 9 行 + auth.login 审计 19 行」，无业务数据；未触碰生产/远端库。
- 给 Lead 的建议优先级：**先修 B1（Makefile:61）与 B2（vite proxy Origin 默认值），再宣布「Mac 本地全栈可一键启动」**；B3–B5 可并行排期。修复后建议由本角色复跑同一套脚本（无需覆盖环境变量）再升格结论。
