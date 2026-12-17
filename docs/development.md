# 开发指南

> **受众**：在本地源码开发、调试或向仓库提交 PR 的贡献者 · **状态**：稳定 · **最后核对**：2026-12-17

## 环境要求

| 工具 | 版本要求 | 说明 |
|------|----------|------|
| Node.js | `>= 24` | 根 `package.json` `engines.node` 强制要求，CI 全量运行在 Node 24 |
| npm | `11.x` | 根 `package.json` 声明 `npm@11.19.0`，随 Node 24 自带 |
| Python + `uv` | Python `3.12` | `executor-python` 与 Python 包使用；缺少 `uv` 时回退 `venv + pip` |
| Docker + Docker Compose | Compose `>= 2.24.3` | 启动本地基础设施与覆盖层编排（需要 `!override` / `!reset`） |

> **独立安装模型（禁止根目录 hoisting）**：仓库使用 npm（非 pnpm），根 `package.json` 仅作为统一命令入口，不承载任何运行或开发依赖，也不启用 workspace 提升（由 `scripts/check-no-hoisting.mjs` 守卫）。依赖必须在各应用/包目录独立安装。

---

## 仓库结构速览

本仓库为多应用 monorepo，包含 **7 个应用**与 **11 个共享包**：

```text
AutoCodeFlow/
├── apps/
│   ├── admin-api/             # NestJS 12 / TypeORM 1.1 / BullMQ 6 控制面 API (:3105)
│   ├── admin-web/             # React 19 / Vite 8 / Ant Design 6 管理前端 (:5176 / :80)
│   ├── executor-python/       # FastAPI + uv Python 执行器，支持可选 bwrap 沙箱 (:8001)
│   ├── executor-node/         # Express 5 Node.js 执行器 (:8002)
│   ├── executor-desktop/      # Electron 45 桌面执行器（独立版本线 desktop-v*）
│   ├── registry-npm/          # 私有 npm 注册中心 (Verdaccio, :4873)
│   └── registry-pypi/         # 自研 FastAPI 私有 PyPI 注册中心 (:8003)
├── packages/
│   ├── autocodeflow-node-sdk/ # Node.js SDK (@autocodeflow/sdk)
│   ├── autoflow-sdk/          # Python 任务 SDK (autoflow-sdk)
│   ├── acf-cli/               # CLI 工具 (@autocodeflow/cli，bin: acf，74 命令)
│   ├── mcp-server/            # MCP Server (autocodeflow-mcp-server，63 工具)
│   ├── autocodeflow-ai/       # Python AI 辅助库（独立 0.3.x 线）
│   ├── autocodeflow-db/       # Python 数据库工具库（独立 0.3.x 线）
│   ├── autocodeflow-http/     # Python HTTP 客户端库（独立 0.3.x 线）
│   ├── autocodeflow-notify/   # Python 通知工具库（独立 0.3.x 线）
│   ├── executor-protocol/     # 跨端执行器协议与网络策略契约
│   ├── contract-fixtures/     # 响应信封与失败分类跨端契约夹具
│   └── docs-site/             # VitePress 文档站
├── deploy/                    # 部署参考方案、隧道配置与预检脚本
├── examples/                  # 8 组官方可运行任务示例
├── infra/                     # 本地开发基础设施 compose 与 nginx 镜像副本
├── scripts/                   # Demo、验收门、构建与 CI 守卫脚本
├── docs/                      # 用户指南、架构图谱与设计文档
├── Makefile                   # 本地开发统一入口
└── docker-compose*.yml        # 容器编排基线与叠加层
```

---

## 本地开发环境启动

### 1. 安装依赖

`Makefile` 是本地开发唯一推荐入口。执行 `make install` 会安装 4 个核心应用（`apps/admin-api`、`apps/admin-web`、`apps/executor-node` 与 `apps/executor-python` 的 `.venv`）：

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow
make install
```

如需开发桌面执行器或客户端共享包，按需在对应子目录执行 `npm ci`：

```bash
for d in apps/executor-desktop packages/acf-cli packages/mcp-server \
         packages/autocodeflow-node-sdk packages/docs-site; do
  (cd "$d" && npm ci)
done
```

### 2. 初始化本地配置

```bash
cp .env.example .env
cp apps/admin-api/.env.example apps/admin-api/.env
```

按需调整数据库密码与管理员初始密码（生产模式或校验要求强口令，请勿留默认值）。

### 3. 一键拉起开发环境

```bash
make dev
```

`make dev` 会按严格顺序自动完成以下动作：

1. 启动 `infra/docker-compose.yml` 中的 PostgreSQL 16 与 Redis 7（仅绑定 `127.0.0.1`）；
2. 用 `pg_isready` 轮询等待数据库就绪（最多 60 秒）；
3. 校验核心依赖已安装并执行数据库迁移；
4. 通过 `scripts/dev-supervisor.sh` 同时监督运行 4 个开发服务，按 `Ctrl-C` 可整组回收子进程。

如需只起停底座或按组件单独调试：

```bash
make infra-up              # 仅启动 Postgres + Redis
make infra-down            # 停止底座
make db-migrate            # 单独执行数据库迁移
```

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
make db-migrate            # 执行所有待运行迁移
make db-migrate-revert     # 回滚最近一次迁移
make db-migrate-gen        # 生成新迁移

# 或进入 apps/admin-api 使用明细脚本
cd apps/admin-api
npm run migration:show
npm run migration:generate -- src/migrations/YourMigrationName
```

> **执行顺序红线**：迁移必须先于新服务代码启动。涉及新增列且新代码立即写入的迁移，若先起服务再跑迁移，窗口期内写入会直接报 `42703 undefined column`。新增迁移前请先在 `docs/PLAN-CLAIMS.md` 登记递增时间戳（在盘最大时间戳 +1），本地用 `npm run check:migrations` 预检。

---

## 验证、测试与质量门

### 改动后的日常快检

日常开发推荐按改动范围运行增量/单模块检查，推送前补跑类型检查与文档守卫：

```bash
npm run test:quick                              # 仅运行受当前 git 变更影响的 JS/TS 测试
npm run test:api                                # 单独跑 admin-api 单测（另支持 test:web / test:node / test:python 等）
make typecheck                                  # 全仓 TypeScript 类型检查（等价 npm run typecheck:all）
make lint                                       # 全仓 ESLint 检查（等价 npm run lint:all）
npm run test:docs                               # 若改动了文档，校验链接、风格与新鲜度
```

### 全量测试与守卫命令

| 命令 | 覆盖范围 |
|------|----------|
| `make test`（`npm run test:unit`） | 全仓 14 个子项目单测套件（api、web、双执行器、desktop、cli、mcp、pypi、双 SDK、4 个 Python 库） |
| `npm run test:quick` | 仅跑受当前 git 变更影响的 JS/TS 测试 |
| `make typecheck`（`npm run typecheck:all`） | 全仓所有 TS 应用与包的类型检查（含 spec 与 e2e） |
| `make lint`（`npm run lint:all`） | 全仓 JS/TS ESLint 检查 |
| `npm run test:docs` | 文档死链、裸路径、风格、CLI 旗标、示例语法全量守卫 |
| `npm run test:guards` | 仓库离线静态守卫链 + 集成自检脚本 |
| `npm run ci:preflight` | 提交前预检（守卫链 + 全量 `typecheck:all`） |
| `npm run check:docs-site-sync` | 校验 `packages/docs-site` 与主文档同步状态 |

单模块常用测试示例：

```bash
cd apps/admin-api && npm run test:e2e                # Admin API 端到端测试
cd apps/executor-desktop && npm run test:main        # 桌面端主进程自测（该包无单一 test 脚本）
cd apps/executor-desktop && npm run test:renderer    # 桌面端渲染层自测
cd packages/autoflow-sdk && pytest                   # Python SDK 测试
cd packages/autocodeflow-node-sdk && npm test        # Node.js SDK 测试
```

---

## 扩展组件与客户端包开发

### 桌面执行器（`apps/executor-desktop`）

基于 Electron + React 封装，开发前需先将 `executor-node` 打包进内嵌资源：

```bash
cd apps/executor-desktop
npm ci
npm run build:executor     # 首次开发或修改 executor-node 后执行
npm run dev                # 启动 Electron + Vite HMR
npm run dist:mac           # 构建安装包（另支持 dist:win / dist:linux / dist）
```

目录分工：`src/main/`（生命周期、托盘、子进程、IPC）、`src/preload/`（`contextBridge` 安全桥接）、`src/renderer/`（React UI）。详见 [executor-desktop/README.md](../apps/executor-desktop/README.md)。

### CLI 与 MCP Server

```bash
# CLI 工具（packages/acf-cli）
cd packages/acf-cli && npm ci && npm run build && npm link
acf login --url http://localhost:3105 --user admin
acf task list
acf task create --file examples/daily-report/task.example.json
acf task trigger <taskId> --wait

# MCP Server（packages/mcp-server）
cd packages/mcp-server && npm ci && npm run build
# 客户端配置与工具清单详见 packages/mcp-server/README.md
```

### SDK（Python / Node.js）

```bash
cd packages/autoflow-sdk && pip install -e ".[dev]" && pytest
cd packages/autocodeflow-node-sdk && npm ci && npm test && npm run build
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

- **TypeScript / JavaScript**：ESLint + Prettier（子包内 `npm run lint` / `npm run format`）；公共 API 补充 JSDoc。
- **Python**：`black` 格式化、`flake8` 检查、遵循 PEP 8 并为所有函数签名添加类型注解。
- **Git 提交**：遵循 [Conventional Commits](https://www.conventionalcommits.org/)（`feat:` / `fix:` / `docs:` / `refactor:` / `test:` / `chore:`）。
- **分支策略**：日常 PR 默认合入 `develop`（详见 [CONTRIBUTING.md](../CONTRIBUTING.md)），验证稳定后合入 `main` 触发发布流。

---

## PR 检查、文档同步与发布流

### 提交 PR 前自查

提交 PR 时请按 `.github/PULL_REQUEST_TEMPLATE.md` 逐项确认：

1. **接口变更**：同 PR 更新 [API 参考](api-reference.md)，同步检查是否影响客户端包（CLI、MCP、双 SDK）；
2. **环境变量变更**：同步更新 `configuration.ts`、Joi 校验、`.env.example` 与部署文档；
3. **数据库迁移**：登记时间戳并通过 `npm run check:migrations`；
4. **跨端契约与产物**：修改协议、错误码或 `executor-node` 后同步重跑对应生成/守卫脚本（如 `npm run check:protocol-sync`、`npm run check:docs-site-sync`）。

### 版本与发布流水线

平台主线（根清单与 `@autocodeflow/sdk`、`@autocodeflow/cli`、`autocodeflow-mcp-server`、`autoflow-sdk` 四包）采用统一版本线，以 `version.txt` 为单一版本源，通过 `release-please-config.json` 的 `extra-files` 广播到所有包清单与文档（由 `npm run check:release-config` 守护，避免包间漂移）：

```text
合入 main ─→ .github/workflows/release-please.yml（维护 Release PR 与根级 CHANGELOG.md）
  └─ Release PR 合并 ─→ 自动创建 tag vX.Y.Z
       └─ .github/workflows/release.yml（版本校验 → 审批闸 → 发布 npm 与 PyPI）
```

> 四个仓内 Python 辅助库（`autocodeflow-{ai,db,http,notify}`）与桌面执行器（`desktop-v*`）各自维护独立版本线，详见 [SDK 指南](sdk-guide.md) 与 [发布检查清单](release-checklist.md)。
