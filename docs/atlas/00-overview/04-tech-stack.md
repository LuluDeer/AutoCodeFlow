# 技术栈与运行时要求

> 所属: docs/atlas/00-overview · 最后核对: 2026-12-28 · 对应代码: 根与各 app/package 的 package.json / pyproject.toml、Makefile、docker-compose.yml

## 技术栈矩阵

| 组件 | 语言 / 框架 | 存储 / 中间件 | 测试 | 构建 |
|---|---|---|---|---|
| admin-api | TypeScript (`^6.0.3`) · NestJS (`^12.7.3`) · TypeORM (`^1.1.4`) | PostgreSQL 16 · Redis 7 · BullMQ (`^6.9.0`) | Jest | nest build (`tsc`) |
| admin-web | TypeScript (`^5.9.3`) · React 19 (`^19.3.1`) · Vite 8 (`^8.4.1`) · Ant Design 6 (`^6.7.2`) · React Router 7 | — | Vitest + Playwright + `ui-audit` | `tsc -b && vite build` |
| executor-node | Node.js · TypeScript (`5.9.3`) · Express 5 (`^5.3.0`) · Zod 4 (`^4.6.7`) | 本地工作目录 / 缓存 | Jest | tsc |
| executor-python | Python · FastAPI (`0.141.1`) · uvicorn (`0.53.0`) · uv (`0.13.4`) | 本地工作目录 / uv venv | pytest | — |
| executor-desktop | Electron 45 (`^45.8.2`) · React 19 (`^19.3.1`) · Tailwind CSS 4 (`^4.3.5`) · Radix UI (`^1.9.1`) · electron-store 12 (`^12.0.0`) · Vite 8 | 本地加密存储 / SQLite 备份库 | selftest (main + renderer) + Playwright + `ui-audit` | ncc + tsc + vite + electron-builder |
| registry-pypi | Python · FastAPI | 本地包目录 | pytest | Docker |
| registry-npm | Verdaccio（现成软件） | 本地存储 | selftest | Docker |
| acf-cli | TypeScript · Commander.js (`15.1.0`) · conf 15 | 用户配置目录（0600） | Vitest | tsc |
| mcp-server | TypeScript · MCP SDK (`1.32.3`) · Zod 4（100 工具 / 27 分域） | — | Vitest | tsc |
| workbench-ui | TypeScript · React (`>=18`) · 跨端设计令牌与工作台原语 | — | 随消费端验证 | TS 源码导出 |
| autoflow-sdk | Python · httpx · Pydantic 2 | — | pytest | pyproject |
| autocodeflow-node-sdk | TypeScript · axios | — | Jest | tsup (`cjs,esm,dts`) |
| autocodeflow-ai/db/http/notify | Python（统一 `0.4.1`） | 各自职责域 | pytest | pyproject |

## 运行时版本要求

- **容器部署**：Docker >= 24，Docker Compose v2（>= 2.20）。
- **Node.js >= 24**（根 `engines.node: ">=24"`），**npm 11.x**（**全仓禁用 `pnpm`**，由 `scripts/check-no-hoisting.mjs` 守卫），Python >= 3.11（本地开发；`autoflow-sdk` 运行兼容 Python >= 3.10）。
- 各 app / package **独立** `npm ci` / `npm install`（monorepo 刻意不做 workspace hoisting，ARCH-20 / ARCH-28b）。

## 关键依赖选型理由（速记）

| 选型 | 理由 |
|---|---|
| BullMQ + Redis | 分布式调度队列与多实例协作（ARCH-31 outbox/claim） |
| TypeORM migrations（`migrationsRun: false`） | 生产统一配置 `migrationsRun: false`（`apps/admin-api/src/config/configuration.ts`），由 `deploy.sh` / `npm run migration:run:prod` 或 `main.ts` 引导期经 `pg_advisory_lock` 加锁执行，避免多实例并发执行迁移 |
| React 19 + Vite 8 + AntD 6 / Tailwind 4 + Radix UI | Web 管理台以 AntD 6 承载高密度业务表单与表格；桌面端以 Tailwind CSS 4 + Radix UI 打造轻量化、高响应三模客户端，并通过 `packages/workbench-ui` 共享工作台令牌 |
| Electron 45 + electron-store 12 | 内置 Node 24 同步加载 ESM 配置库，且能以 `ELECTRON_RUN_AS_NODE=1` 直接托管 ncc 打包的 `executor-node` 内核 |
| 双 SDK 分包 | `autoflow-sdk` 与 `@autocodeflow/sdk` 走 lockstep 版本线（`2.8.0`），镜像对齐回调信封与截断契约 |
| Verdaccio + 自建 FastAPI PyPI | 私有 npm 采用成熟 Verdaccio；PyPI 选用轻量化 FastAPI 服务便于离线私有化部署 |
| MCP SDK（100 工具） | 原生 stdio 协议服务外部 AI Agent，提供 100 工具、7 Prompts、5 只读 Resources、分级访问策略与 `--doctor` 体检 |

## 命令入口约定

- 根 `package.json`：`test:*` / `typecheck:*` / `lint:*` / `build:*` / `check:*` 按组件命名，统一做 `cd <子目录> && ...` 转发。
- `Makefile` 常用入口：
  - **开发与迁移**：`make install`、`make dev`、`make db-migrate`（含 `db-migrate-revert` / `db-migrate-gen`）、`make build`、`make test`、`make lint`、`make typecheck`、`make logs`、`make status`、`make help`。
  - **代码检索与增量验收**：`make check`（改动后 sync + 受影响包 typecheck + lint + 相邻测试）、`make sem`（中文自然语言语义检索）、`make sem-sync`（同步 CodeGraph 与语义索引）。
  - **前端视觉与几何审计**：`make ui-audit`（双端真浏览器 25 维几何/遮挡/排版扫描）、`make ui-audit-selftest`、`make ui-audit-diff`。
  - **演示与部署体检**：`make demo`（隔离端口一键演示栈，含 `demo-down` / `demo-reset`）、`make deploy`（支持 `deploy-source` / `deploy-dry-run`）、`make doctor`（环境体检）。
- 单元测试总入口：`npm run test:unit`；仓库守卫总入口：`npm run test:guards:repo`。

## 相关文档

- 仓库布局: [03-repo-layout.md](03-repo-layout.md)
- 部署与环境变量: [../06-infra/README.md](../06-infra/README.md)
- 测试策略: [../07-testing/README.md](../07-testing/README.md)
