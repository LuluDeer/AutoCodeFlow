# 开发指南

> **受众**：在本地开发、调试或提交 PR 的贡献者。
> **状态**：稳定 · **最后核对**：2026-12-28
> 只改文档可直接看[验证命令](#验证测试与质量门)；调试服务从[本地启动](#本地开发环境启动)开始。只想体验产品请用[隔离演示栈](quickstart.md)。

## 环境要求

| 工具 | 版本要求 | 说明 |
|------|----------|------|
| Node.js + npm | Node.js `>=24` | 使用 [根清单](../package.json) 的 `engines.node` 与 `packageManager`；推荐与主要 CI 作业一致的 Node.js 24 |
| Python | 推荐 `3.12` | `make install` 优先用 `uv`，否则用 `python3 -m venv` 和 `pip`。文档检查也需要 `python3` 来解析示例 |
| Bash + Make | Linux / macOS 等环境 | 以下命令从仓库根目录运行；[dev.sh](../dev.sh) 的 `start` 直接转到 `make dev` |
| Docker + Docker Compose | 推荐 Compose `>=2.24.3` | 本地开发只用容器运行 PostgreSQL 和 Redis；只改文档不需要 Docker |

> **独立安装模型（禁止根目录 hoisting）与 TypeScript 版本共存**：仓库使用 npm（非 pnpm），根 `package.json` 仅作为统一命令入口，不承载任何运行或开发依赖，也不启用 workspace 提升（由 `scripts/check-no-hoisting.mjs` 守卫）。依赖必须在各应用/包目录独立安装。受 `@nestjs/schematics` peer 约束，`apps/admin-api` 锁定 **TypeScript 6（`^6.0.3`）**（由 `npm run check:admin-api-lock-consistency` / `scripts/check-admin-api-lock-consistency.mjs` 守护 manifest 与 lockfile 逐字一致），其余 JS/TS 应用与包维持 **TypeScript 5.9.x（`^5.9.3`）** 共存；执行类型检查时请使用各包独立 `tsc` 或根 `make typecheck`，切勿将 `admin-api` 降回 5.9 或跨包混用编译器。

---

## 仓库结构速览

服务放在 `apps/`，SDK、工具、跨端契约和文档站放在 `packages/`：

```text
AutoCodeFlow/
├── apps/
│   ├── admin-api/             # NestJS / TypeORM / BullMQ 控制面 API
│   ├── admin-web/             # React / Vite / Ant Design 管理前端
│   ├── executor-python/       # FastAPI + uv Python 执行器，支持可选 bwrap 沙箱 (:8001)
│   ├── executor-node/         # Express Node.js 执行器 (:8002)
│   ├── executor-desktop/      # Electron 桌面执行器（独立版本线 desktop-v*）
│   ├── registry-npm/          # 私有 npm 注册中心 (Verdaccio, :4873)
│   └── registry-pypi/         # 自研 FastAPI 私有 PyPI 注册中心 (:8003)
├── packages/
│   ├── autocodeflow-node-sdk/ # Node.js SDK (@autocodeflow/sdk)
│   ├── autoflow-sdk/          # Python 任务 SDK (autoflow-sdk)
│   ├── acf-cli/               # CLI 工具 (@autocodeflow/cli，bin: acf)
│   ├── mcp-server/            # MCP Server (autocodeflow-mcp-server)
│   ├── autocodeflow-ai/       # Python AI 辅助库
│   ├── autocodeflow-db/       # Python 数据库工具库
│   ├── autocodeflow-http/     # Python HTTP 客户端库
│   ├── autocodeflow-notify/   # Python 通知工具库
│   ├── workbench-ui/          # 桌面与 Web 工作台共享样式和基础组件（私有源码包）
│   ├── executor-protocol/     # 跨端执行器协议与网络策略契约
│   ├── contract-fixtures/     # 响应信封与失败分类跨端契约夹具
│   └── docs-site/             # VitePress 文档站
├── deploy/                    # 部署参考方案、隧道配置与预检脚本
├── examples/                  # 可运行任务示例
├── infra/                     # 本地开发基础设施 compose 与 nginx 镜像副本
├── scripts/                   # Demo、验收门、构建与 CI 守卫脚本
├── docs/                      # 用户指南、架构图谱与设计文档
├── Makefile                   # 本地开发统一入口
└── docker-compose*.yml        # 容器编排基线与叠加层
```

---

## 本地开发环境启动

### 1. 安装依赖

[Makefile](../Makefile) 的 `make install` 在 API、Web 和 Node 执行器目录分别运行 `npm install`，并在 Python 执行器的 `.venv` 安装运行依赖。只改一个有锁文件的 JS/TS 包时，可在该包内执行 `npm ci`，无需启动整套服务。

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow
git switch develop          # 贡献者以 develop 为基础创建工作分支
make install
```

桌面端、CLI、MCP、Node SDK 和文档站不在 `make install` 范围内。需要运行跨包检查时可一次安装：

```bash
for d in apps/executor-desktop packages/acf-cli packages/mcp-server \
         packages/autocodeflow-node-sdk packages/docs-site; do
  (cd "$d" && npm ci) || break
done
```

### 2. 初始化本地配置

开发时，只有 [PostgreSQL 和 Redis](../infra/docker-compose.yml) 跑在容器里。API、迁移命令和两个执行器都从各自的应用目录读取配置。**不要直接把根模板当作 API 配置**：里面的数据库主机名面向容器，而且两份模板的用户名、库名和密码都不同。

```bash
# 只为首次检出创建缺少的配置；已有文件或符号链接请先核对
for d in . apps/admin-api apps/executor-node apps/executor-python; do
  [ -e "$d/.env" ] || [ -L "$d/.env" ] || cp "$d/.env.example" "$d/.env"
done
```

启动前按下表填写**本地专用**的值。每个独立密钥可用 `openssl rand -hex 32` 单独生成，不要提交 `.env` 或复用生产凭据。

| 配置文件 | 要核对的值 |
|---|---|
| 根 `.env` | 保留 `POSTGRES_USER=autoflow`、`DB_DATABASE=autoflow`，替换 `POSTGRES_PASSWORD`。如还要用根 Compose，同步设置根 `DB_PASSWORD` |
| `apps/admin-api/.env` | `NODE_ENV=development`；`DB_HOST=127.0.0.1`、`DB_USERNAME=autoflow`、`DB_DATABASE=autoflow`，`DB_PASSWORD` 与根 `POSTGRES_PASSWORD` 相同。`REDIS_HOST=127.0.0.1`，开发用 Redis 的 `REDIS_PASSWORD` 留空 |
| `apps/admin-api/.env` 的认证项 | `JWT_SECRET`、`JWT_REFRESH_SECRET` 分别至少 32 字符；另设 `SEC_SECRETS_KEY`、`INITIAL_ADMIN_PASSWORD` 和至少 16 字符的 `EXECUTOR_SECRET` |
| `apps/executor-node/.env` 与 `apps/executor-python/.env` | `ADMIN_API_URL=http://localhost:3105`，`EXECUTOR_SECRET` 与 API 相同。同机调试建议两端都设 `EXECUTOR_PULL_MODE=true`，保留各自不同的 `EXECUTOR_ADDRESS` 和端口，分别指定本机可写的 `WORK_DIR` |

同机使用 PULL 时，执行器主动向 API 取任务。不要用 `localhost` 或 `127.0.0.1` 作为 API 主动推送的目标；回环地址不会因开启内网开关而放行，详见[升级手册](UPGRADING.md)。开发栈的 Python 执行器会监听 `0.0.0.0:8001`，请在受信网络中运行并限制入站访问。

### 3. 一键拉起开发环境

```bash
make dev
```

`make dev` 启动 PostgreSQL 和 Redis（仅绑定 `127.0.0.1`），用 `pg_isready` 轮询，再检查依赖、运行迁移，最后由 [开发进程管理脚本](../scripts/dev-supervisor.sh) 启动 API、Web 和两个执行器。

另开终端检查 API 就绪状态，预期 HTTP 200。访问 [管理界面](http://localhost:5176)，新库使用 `admin` 与刚设置的 `INITIAL_ADMIN_PASSWORD` 登录，确认执行器已上线。修改初始密码变量不会重置已有账号。就绪响应不代表任务已经执行成功。

```bash
curl -fsS http://127.0.0.1:3105/api/health/ready
```

**停止**：在 `make dev` 的终端按 `Ctrl-C` 结束应用进程，再运行 `make infra-down` 停止基础设施，保留数据卷。`make stop` 面向根 Compose，不是开发栈。

**只调试 API / Web**：不运行 `make dev`，先 `make infra-up`，等数据库就绪后运行 `make db-migrate`，再分两个终端执行 `npm --prefix apps/admin-api run start:dev` 和 `npm --prefix apps/admin-web run dev`。若迁移报认证失败，先检查两份配置和已有数据卷初始化时使用的账号密码；改 `.env` 不会重建已有数据库。

### 服务端口一览

| 服务 | 默认端口 | 说明 |
|------|----------|------|
| `admin-api` | `3105` | NestJS REST API，Swagger 文档位于 `/api/docs` |
| `admin-web` | `5176` (dev) / `80` (prod) | React 管理后台 |
| `executor-python` | `8001` | FastAPI Python 执行器 |
| `executor-node` | `8002` | Express Node.js 执行器 |
| `registry-pypi` / `registry-npm` | `8003` / `4873` | 私有 PyPI / npm 仓库（按需启动） |
| `executor-desktop` | 用户配置 | Electron 桌面执行器 |
| PostgreSQL / Redis | `5432` / `6379` | 主数据库与队列缓存 |

---

## 数据库迁移

迁移文件位于 `apps/admin-api/src/migrations/`，常用命令：

```bash
npm --prefix apps/admin-api run migration:show  # 先查看迁移状态
make db-migrate                               # 应用待运行迁移
```

新增迁移先在[时间戳分配表](PLAN-CLAIMS.md)登记在盘最大时间戳加一，再用 `npm --prefix apps/admin-api run migration:generate -- src/migrations/YourMigrationName --timestamp <已登记时间戳>` 指定路径和时间戳。审阅生成的 SQL，运行 `npm run check:migrations`。

**先迁移、再启动新代码**，避免写入尚不存在的列。`make db-migrate-revert` 会回滚最近一次迁移，仅在确认目标库、备份与回滚影响后使用。

---

## 验证、测试与质量门

### 改动后的日常快检

先按改动选择验证范围，再看输出里**实际运行了哪些测试**。以下命令互为选择，不必按顺序全跑：

| 改动 | 从仓库根目录运行 | 覆盖与边界 |
|---|---|---|
| 仅修改文档 | `npm run test:docs` | 检查站内链接、孤儿页、文档格式、README 切片、CLI 参数和示例语法；不验证外部网站或实际启动流程 |
| 日常 JS/TS 开发 | `make check` | 针对未提交改动做包级类型检查、改动文件 lint、相邻单测；有 Markdown 改动时也检查文档结构与样式。未命中测试不等于已验证 |
| 只查指定文件 | `make check FILES="apps/admin-api/src/main.ts"` | 多个路径用逗号分隔。默认同步 CodeGraph；本机未配置索引时可追加 `NO_SYNC=1` |
| 需要按 Git 变更找关联测试 | `npm run test:quick` | API、Web、Node 执行器、CLI、MCP、Node SDK 的 Jest / Vitest 变更模式，允许零命中；不含桌面端和 Python |
| 单个应用 | `npm run test:api`、`npm run test:web`、`npm run test:node`、`npm run test:python` 或 `npm run test:desktop` | 仅运行所选套件。桌面端命令串联主进程与渲染层自测，不是 Electron 真机验收 |
| 站点页面 | `npm run check:docs-site-sync`，再 `npm run build:docs-site` | 校验与源文档的一致性，再构建 VitePress 站点；构建前需在 `packages/docs-site` 安装依赖 |
| 前端视觉与布局验收 | `make ui-audit-selftest`、`make ui-audit`、`make ui-audit-diff BASE=<旧 json>` | 25 维确定性几何/遮挡/排版探针（`scripts/ui-audit/run-ui-audit.mjs`、`scripts/ui-audit/probe.selftest.mjs`、`scripts/ui-audit/compare-audits.mjs`），覆盖 `admin-web` 与 `executor-desktop`，产出叠层标注图与报告；支持 `TARGET=`/`PAGES=`/`FAIL_ON=err`/`EXTENDED=1`/`INTERACTIONS=1`/`LOCALE=en`/`DATA=stress`/`NARROW=1`/`SCROLL_SWEEP=1` |
| `admin-web` i18n 单元清单 | `make i18n-units` / `make check-i18n-units` | 重新生成与校验 `apps/admin-web` 的 `units.generated.ts`（`apps/admin-web/scripts/gen-i18n-units.mjs`），防止语言包文件与单元清单漂移 |
| 中文自然语言代码检索 | `make sem Q="<需求>" EN="<keywords>"`、`make sem-sync`、`make sem-index` | 基于本地 Embedding 服务与 `.codegraph/codegraph.db` 符号索引的中文语义检索（`scripts/sem-search.py`）；改完代码后跑 `make sem-sync` 同步 CodeGraph 与语义索引 |

`make install` 不含 `pytest`。首次运行 Python 执行器单测前，在其虚拟环境补装[开发依赖](../apps/executor-python/requirements-dev.txt)：

```bash
(
  cd apps/executor-python || exit 1
  if command -v uv >/dev/null 2>&1; then
    uv pip install --python .venv/bin/python -r requirements-dev.txt
  else
    .venv/bin/python -m pip install -r requirements-dev.txt
  fi
)
```

### 全量测试与守卫命令

| 命令 | 覆盖范围 |
|------|----------|
| `make test`（`npm run test:unit`） | 依次运行应用、SDK、CLI、MCP、PyPI 和 Python 辅助库的单测；需分别安装各包测试依赖，不包含端到端测试 |
| `make typecheck`（`npm run typecheck:all`） | 根清单列出的 TypeScript 项目类型检查（含 spec 与 e2e） |
| `make lint`（`npm run lint:all`） | 根清单列出的 JS/TS 项目 ESLint 检查 |
| `npm run check:precommit` | 可选的提交前检查：源码体积、检查脚本接线、文档、类型。不会自动运行，也不包含全量单测 |
| `npm run test:guards` | 仓库静态检查与集成自检脚本 |
| `npm run ci:preflight` | 仓库检查链 + `typecheck:all`，不等于完整 CI |

涉及数据库、队列或界面的改动，还需按[测试体系](atlas/07-testing/README.md)补充真实依赖或浏览器验证。例如在隔离测试环境运行 `npm --prefix apps/admin-api run test:e2e`。在 PR 中区分单测、集成和浏览器结果，并列出未覆盖项。

---

## 扩展组件与客户端包开发

### 桌面执行器（`apps/executor-desktop`）

基于 Electron + React 封装，开发前需先安装 Node 执行器和桌面端的依赖，再将 `executor-node` 打包进内嵌资源：

```bash
npm --prefix apps/executor-desktop ci
npm --prefix apps/executor-desktop run build:executor
npm --prefix apps/executor-desktop run dev
```

修改内嵌执行器或 Agent Worker 后，按 `npm run check:desktop-bundle-drift` 的提示核对源码摘要和打包产物；`npm run digest:regen` 只刷新源码摘要，不替代打包。构建安装包可按平台运行 `npm --prefix apps/executor-desktop run dist:mac`（或 `dist:win`、`dist:linux`）。

目录分工：`src/main/`（生命周期、托盘、子进程、IPC）、`src/preload/`（`contextBridge` 安全桥接）、`src/renderer/`（React UI）。详见 [executor-desktop/README.md](../apps/executor-desktop/README.md)。

### CLI 与 MCP Server

以下命令假设本地 API 已启动。`npm link` 会把本地构建的 `acf` 链接到全局命令目录；登录后先读取任务列表，确认指向的是开发环境。

```bash
(cd packages/acf-cli && npm ci && npm run build && npm link)
acf login --url http://localhost:3105 --user admin
acf task list
(cd packages/mcp-server && npm ci && npm run build)
```

要创建定时任务，先读[每日报表示例](../examples/daily-report/README.md)，再运行 `acf task create --file examples/daily-report/task.example.json`。将任务 ID 替换为返回值后用 `acf task trigger <taskId> --wait` 试跑。客户端配置见 [MCP Server 指南](../packages/mcp-server/README.md)。

### SDK（Python / Node.js）

```bash
(cd packages/autoflow-sdk && python3 -m venv .venv && .venv/bin/python -m pip install -e ".[dev]")
npm run test:sdk-py
(cd packages/autocodeflow-node-sdk && npm ci && npm test && npm run build)
```

---

## 核心架构约定与代码规范

### 配置读取规约（`apps/admin-api`）

为杜绝环境变量在模块加载期早于 `ConfigModule` 求值导致的静默失效，`apps/admin-api/eslint.config.js` 通过 `no-restricted-properties` 禁止在业务代码中直接读取 `process.env`：

1. 新增配置须先在 `apps/admin-api/src/app.module.ts` 的 Joi `validationSchema` 声明类型与默认值，并在 `apps/admin-api/src/config/configuration.ts` 映射，业务代码一律注入 `ConfigService` 读取。
2. 仅模块求值期（装饰器参数、模块级常量）或无 DI 场景（如 TypeORM CLI）允许调用 `apps/admin-api/src/config/env.ts` 的 `getEnvVar()` 并附注释说明原因；测试文件除外。
3. 入口文件预加载 `.env` 后再动态加载模块，顺序由 `apps/admin-api/src/__tests__/main-env-preload.spec.ts` 回归守护，请勿改回静态 `import`。

### 任务 Runtime 注册表

`python` / `node` / `shell` 三类运行时的能力元数据（glue 语言、依赖安装器、默认入口扩展名、执行器类型）集中声明在全局模块 `apps/admin-api/src/modules/runtime/task-runtime-registry.service.ts`（`TaskRuntimeRegistry`）：

- 注册表为**只读描述层**：查询未知 runtime 返回 `null`（fail-open），不作为存量任务的准入拦截条件；
- 新增 `TaskRuntime` 枚举值时必须同步在注册表登记，同名单测会断言枚举与注册表键集合一致；
- 实际执行逻辑仍由 `executor-node` 与 `executor-python` 各自承载。

### 代码风格与提交规范

- **TypeScript / JavaScript**：ESLint + Prettier，具体脚本以子包清单为准；公共 API 补充 JSDoc。
- **Python**：`black` 格式化、`flake8` 检查、遵循 PEP 8 并为所有函数签名添加类型注解。
- **Git 提交**：遵循 [Conventional Commits](https://www.conventionalcommits.org/)（`feat:` / `fix:` / `docs:` / `refactor:` / `test:` / `chore:`）。
- **分支策略**：日常 PR 默认合入 `develop`（详见 [CONTRIBUTING.md](../CONTRIBUTING.md)），验证稳定后合入 `main` 触发发布流。

---

## PR 检查、文档同步与发布流

### 提交 PR 前自查

提交 PR 时请按 [PR 模板](../.github/PULL_REQUEST_TEMPLATE.md) 逐项确认：

1. **接口变更**：同 PR 更新 [API 参考](api-reference.md)，同步检查是否影响客户端包（CLI、MCP、双 SDK）；
2. **环境变量变更**：同步更新 `configuration.ts`、Joi 校验、`.env.example` 与部署文档；
3. **数据库迁移**：登记时间戳并通过 `npm run check:migrations`；
4. **跨端契约与产物**：修改协议后运行 `npm run check:protocol-sync`（会重新生成文件并比对差异）；修改 `executor-node` 后检查桌面端内嵌产物；
5. **文档**：更新根 [README](../README.md) 时，按 [README Sync 工作流](../.github/workflows/readme-sync.yml) 的两个提取步骤重新生成英文和中文切片（含尾部导航），与主文件一同提交。推送前运行 `npm run test:docs`，不要等合入后自动同步。

### 版本与发布流水线

平台主线（根清单与 `@autocodeflow/sdk`、`@autocodeflow/cli`、`autocodeflow-mcp-server`、`autoflow-sdk`）共用 [version.txt](../version.txt) 的版本号。发布时由[发布配置](../release-please-config.json) 的 `extra-files` 同步到指定清单和文档；运行 `npm run check:release-config` 检查配置。

```text
合入 main ─→ .github/workflows/release-please.yml（维护 Release PR 与根级 CHANGELOG.md）
  └─ Release PR 合并 ─→ 自动创建 tag vX.Y.Z
       └─ .github/workflows/release.yml（版本校验 → 审批闸 → 发布 npm 与 PyPI）
```

> 四个仓内 Python 辅助库（`autocodeflow-{ai,db,http,notify}`）与桌面执行器（`desktop-v*`）各自维护独立版本线，详见 [SDK 指南](sdk-guide.md) 与 [发布检查清单](release-checklist.md)。
