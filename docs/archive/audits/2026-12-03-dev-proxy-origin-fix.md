# dev proxy Origin 改写与本地 CORS 白名单漂移 —— 修复与实测（2026-12-03）

- **任务**：共享任务板 `task-9`（P1，owner：owner-web）
- **来源**：`docs/archive/audits/2026-12-03-mac-fullstack.md` §8 **B2**（默认配置下浏览器登录 POST 403，靠 `VITE_API_PROXY_ORIGIN_REWRITE=http://localhost:5176` workaround 才通过）
- **改动文件**：`apps/admin-web/vite.config.ts`、`apps/admin-web/.env.example`、本报告
- **未改动**：`Makefile` / `dev.sh`（另一任务 owner 正在改）、`apps/admin-api/.env`（本地密钥文件）、任何 `apps/admin-api` 源码
- **最高证据级别**：**真实进程内集成**（真 vite dev server + 真 admin-api + 真 PG/Redis，HTTP 层带浏览器同款 `Origin` 头；**未**跑浏览器/Playwright）

---

## 1. 症状（修复前，真实复现）

栈：admin-api `:3105`（`npm run start`，`/api/health/ready` → `database: pass`、`redis: pass`）+ vite dev `:5176`（默认配置，`apps/admin-web/.env` 未设任何 proxy 变量）。

```bash
# 经 dev proxy 登录，带浏览器同源写请求会携带的 Origin
curl -i -X POST http://localhost:5176/api/auth/login \
  -H 'Content-Type: application/json' \
  -H 'Origin: http://localhost:5176' \
  -d '{"username":"admin","password":"<INITIAL_ADMIN_PASSWORD>"}'
```

| 场景 | 结果 |
|---|---|
| 经 proxy，**带** `Origin: http://localhost:5176` | **HTTP 403** `errorCode=CORS_ORIGIN_NOT_ALLOWED`，`params.origin=http://127.0.0.1:8088` |
| 经 proxy，**不带** Origin（普通 curl） | HTTP **201**，返回 `accessToken`（256 字符） |

admin-api 日志（同一时刻）：

```text
{"level":"warn",...,"message":"Origin http://127.0.0.1:8088 not allowed by CORS (403 CORS_ORIGIN_NOT_ALLOWED)","context":"CORS"}
```

→ 即报告 §8 B2 的**分层陷阱**：接口本身通（curl 无 Origin），但浏览器对**同源** POST/PUT/PATCH/DELETE 也会携带 Origin，dev proxy 改写后落进白名单外。

## 2. 根因（代码级）

1. `apps/admin-web/vite.config.ts`（修复前 :174）：dev proxy 对所有带 Origin 的请求**无条件改写**为
   `process.env.VITE_API_PROXY_ORIGIN_REWRITE || 'http://127.0.0.1:8088'`。
   这个 8088 默认值是 **demo 栈 nginx 形态**（`docker-compose.demo.yml`：`CORS_ALLOWED_ORIGINS=${ACF_DEMO_CORS:-http://localhost:8088,http://127.0.0.1:8088}`）。
2. 本地 admin-api 的白名单是 `apps/admin-api/.env:53` → `CORS_ORIGINS=http://localhost:5176,http://localhost:3105`
   （`configuration.ts:243` 优先读 `CORS_ALLOWED_ORIGINS`，回退 `CORS_ORIGINS`）。
3. `corsOriginValidator` 的「开发环境默认放行 `localhost/127.0.0.1 任意端口`」只在**白名单为空**时生效
   （`cors-origin.util.ts:44-53`，`allowedOrigins.length === 0` 条件）。本地 `.env` 显式配了白名单 ⇒ 8088 不被放行 ⇒ 403。
4. 结论：**默认值（demo 栈端口）与默认本地启动形态（dev server 端口）不是同一个 origin**，属于配置漂移；`Origin` 是代理层主动伪造的，浏览器侧完全无感。

## 3. 修复

`apps/admin-web/vite.config.ts`：

- 引入单一事实源 `WEB_PORT = Number(process.env.VITE_PORT || 5176)`，`server.port` 与 proxy 默认改写共用（避免两处表达式再次漂移）。
- **默认改写目标从 demo 栈的 `http://127.0.0.1:8088` 改为本 dev server 自身的 origin `http://localhost:${WEB_PORT}`**。
  - 命中默认本地白名单 `http://localhost:5176` ⇒ 默认 `make dev` 下登录/写链路可用；
  - 把 `http://127.0.0.1:5176`、局域网 IP 访问**统一收敛**为白名单里的 `localhost:5176`（本地白名单只列了 localhost 形态）；
  - 显式 `VITE_API_PROXY_ORIGIN_REWRITE` 仍然**优先**（demo 8088 / e2e / playwright 等白名单不同的栈不受影响）。
- 注释同步改写，说明旧默认为何错、覆盖方式、以及「仅 dev server 生效」。

`apps/admin-web/.env.example`：补充 `VITE_API_PROXY_TARGET` 与 `VITE_API_PROXY_ORIGIN_REWRITE` 的留空语义与覆盖场景（demo 栈 8088 示例）。

### 为什么选「默认值 = 自身 dev origin」而不是其他两种

| 方案 | 评价 |
|---|---|
| a) **默认值改为与 dev 端口一致**（采用） | 与本地白名单的写法（`http://localhost:5176`）天然对齐；`VITE_PORT` 改端口时自动跟随；`127.0.0.1:5176` 访问也被收敛，比「不改写」覆盖面更广；不在部署产物里写死任何端口（仅 dev）。 |
| b) 无显式配置时从请求 Origin 派生（= 不改写） | 能修 `localhost:5176`，但浏览器以 `http://127.0.0.1:5176` 打开时 Origin 是 `127.0.0.1:5176`，本地白名单只有 `localhost:5176` ⇒ **仍 403**。 |
| c) 本地开发默认关闭 origin rewrite | 等价于 b，且丢掉 demo/e2e 默认行为的连续解释；同样有 `127.0.0.1` 漏洞。 |

## 4. 验证（修复后默认配置，无任何覆盖环境变量）

同一栈：admin-api `:3105`（`/api/health/ready` → db/redis pass）+ vite `:5176`（`apps/admin-web/.env` 无 proxy 变量）。

| # | 请求（经 `http://localhost:5176` proxy） | 结果 |
|---|---|---|
| C | `POST /api/auth/login`，`Origin: http://localhost:5176` | **HTTP 201**，`code=201`，`accessToken` 长度 256，含 `refreshToken` |
| D | `POST /api/auth/login`，`Origin: http://127.0.0.1:5176` | **HTTP 201**（被收敛为 `localhost:5176`） |
| E | `OPTIONS /api/auth/login`（预检：`Access-Control-Request-Method: POST`） | **HTTP 204**，`Access-Control-Allow-Origin: http://localhost:5176`、`Allow-Methods: GET,HEAD,PUT,PATCH,POST,DELETE` |
| — | 新增 CORS 拒绝日志 | **0 条**（基线那 1 条仍是最初复现留下的） |
| — | `GET /`（SPA 首页） | 200 |

## 5. 反证（改回旧默认 ⇒ 403）

清掉 vite 进程，用**旧默认值**作为显式覆盖重启（等价于修复前的代码路径）：

```bash
VITE_API_PROXY_ORIGIN_REWRITE=http://127.0.0.1:8088 npx vite --port 5176 --strictPort
```

```bash
curl -i -X POST http://localhost:5176/api/auth/login \
  -H 'Content-Type: application/json' -H 'Origin: http://localhost:5176' -d '...'
```

| 结果 | 详情 |
|---|---|
| **HTTP 403** | `{"code":403,"errorCode":"CORS_ORIGIN_NOT_ALLOWED","params":{"origin":"http://127.0.0.1:8088"},...}` |
| admin-api CORS 日志 | `Origin http://127.0.0.1:8088 not allowed by CORS (403 CORS_ORIGIN_NOT_ALLOWED)` 新增一条 |

⇒ 同一请求、同一后端、同一白名单，仅默认改写值不同：`8088` 403、`localhost:5176` 201。**修复确实作用在「改写默认值」这一条因上**。

## 6. 影响面

| 形态 | 影响 | 依据 |
|---|---|---|
| 本地 `make dev` / `npm run dev`（默认） | **修复**：默认配置下浏览器登录/写链路不再 403 | 第 4 节实测 |
| 生产构建 / 镜像部署 | **无影响** | `server.proxy` 只属于 dev server，不参与构建产物；部署走 nginx 反代（`apps/admin-web/nginx.conf`） |
| docker demo 栈（UI 在 `:8088`，nginx 反代） | **无影响** | 不经 vite dev server；白名单与 origin 同源 |
| 用 vite dev 连 demo 栈 admin-api（白名单 8088） | 需显式 `VITE_API_PROXY_ORIGIN_REWRITE=http://127.0.0.1:8088`（已写入 `.env.example` 注释） | 本改动把默认值从「demo 栈」改回「本地 dev」，非默认形态显式声明 |
| e2e / playwright / 验收脚本 | **无影响** | 7 处入口均显式设置 `VITE_API_PROXY_ORIGIN_REWRITE`（`scripts/e2e-full.sh`、`scripts/verify-hardening-browser.sh`、`scripts/fullstack-verify-workbench.sh`、`apps/admin-web/playwright.{northstar,telemetry,ux-real}.config.ts` 等），不依赖默认值 |
| `VITE_PORT` 非 5176 | 默认改写跟随端口 `http://localhost:<port>`；若后端白名单非空且不含该 origin，仍需显式覆盖（错误体里的 `params.origin` 现在就是真实 dev origin，可直接对账） | 代码 `WEB_PORT` 单一事实源 |
| 局域网 IP 访问 dev server | 由 403 变为放行（改写为白名单里的 `localhost:5176`），dev-only、与旧行为（改写成 8088 放行）同等性质 | 第 4 节 D 项 |

## 7. 证据级别与未覆盖面

- **证据级别 = 真实进程内集成**：真 `admin-api:3105`（真 PG/Redis，`health/ready` pass）+ 真 `vite:5176` dev server + HTTP 请求带浏览器同款 `Origin`（及预检）。
- **未覆盖**：本轮**未**跑 Playwright/浏览器；§5 报告里的浏览器 9/9 是在 workaround 下取得的，本修复后应由 owner-verify **在不设任何覆盖环境变量的前提下**复跑同一套浏览器脚本再升格结论。复验口径：
  ```bash
  make dev   # 或最小栈：admin-api npm run start + admin-web npm run dev（均不加任何 VITE_API_PROXY_* 覆盖）
  # 浏览器打开 http://localhost:5176 → 管理员登录 → 工作台 → 任务列表
  ```
- 静态检查：`npx tsc -b` exit 0；`npx eslint vite.config.ts` exit 0；仓库无针对 `vite.config.ts` 的 vitest 用例（`test.include` 仅 `src/**`），故以真实栈实测为准。
- 注：`node scripts/check-size-caps.mjs` 本轮在**其他模块**（`apps/admin-api/.../tasks-keyset-pagination.spec.ts`，并行开发中）报红；本改动的 3 个文件不在其列。

## 8. 遗留风险 / 后续建议

1. **未浏览器级验证**（见 §7）：建议 owner-verify 用默认配置复跑 `docs/archive/audits/2026-12-03-mac-fullstack-scripts/mac-fullstack-2026-12-03-browser-check.mjs`，把结论从「真实进程内集成」升格到浏览器级。
2. `apps/admin-api/.env` 的白名单仍是 `localhost:5176,localhost:3105`（**127.0.0.1 形态靠代理收敛**才可用）；若将来 dev proxy 被移除或换用直连 API（`VITE_API_URL_EXTERNAL`），`http://127.0.0.1:5176` 仍会被拒。建议在本地 `.env` 示例（仓库根 `.env.example`）同时列 `127.0.0.1` 形态，或在 admin-api 侧把「本机回环任意端口」的开发默认再讨论一次（涉及安全口径，另任务）。
3. demo 栈「用 vite dev 直连 demo admin-api」的用法现在需要显式 env（已写进 `.env.example`）；若该用法有文档入口（quickstart/demo 文档），应补一行说明——本轮文件边界不含 docs/deployment 等文档，留给文档 owner。
4. `VITE_PORT` 与后端白名单的联动仍靠人工：若 `VITE_PORT` 被改而白名单未同步，仍会 403；现在错误体里的 `params.origin` 会显示真实 dev origin，排障成本已降。

## 附录：实测环境与进程收口

- 版本：Node v26.14.0、Vite 8.3.8；infra（PG/Redis，Docker）为本机常驻，本轮**未**启停。
- 本轮临时起的 `admin-api:3105` 与 `vite:5176` 进程已在验证完成后**全部停止**，端口已释放（仅保留 infra），以配合 owner-platform 的端口协调（3105/5176/8001/8002）。
- 未 `git commit` / `git push`；未触碰 `Makefile` / `dev.sh` / `apps/admin-api/.env`。
