# 仓库目录结构逐层拆解

> 所属: docs/atlas/00-overview · 最后核对: 2026-12-28 · 对应代码: 仓库根目录

```text
AutoCodeFlow/
├── apps/                        ← 可独立部署的应用（7 个）
│   ├── admin-api/               NestJS 后端控制面（核心）
│   │   └── src/
│   │       ├── modules/         113 个业务模块（task/sop/agent/employee/llm-gateway/approval-center/oncall/...）
│   │       ├── common/          守卫/拦截器/过滤器/装饰器/DomainEventBus/OTel 追踪
│   │       ├── config/          配置加载与 Joi 校验（ARCH-27）
│   │       ├── migrations/      391 个 TypeORM 迁移（含 migrations.spec.ts 守护）
│   │       ├── data-source.ts   TypeORM 迁移 CLI 数据源定义
│   │       └── main.ts          启动入口
│   ├── admin-web/               React 19 管理台与 AI 工作台（Vite 8 / Ant Design 6）
│   │   ├── src/
│   │   │   ├── pages/           100 个 *Page.tsx（对应 100 个路由描述 / 111 个业务路由）
│   │   │   ├── routes/          route-registry.ts（100 路由描述符、角色可见性与侧栏分组）
│   │   │   ├── components/      通用组件（命令面板、工作台原语、DAG、编辑器等）
│   │   │   ├── api/             后端 API 封装层与 TanStack Query 封装
│   │   │   ├── store/ hooks/    状态、SSE 流与表单 hooks
│   │   │   ├── i18n/ locales/   国际化（locales/groups/ 下 98 组中英分包）
│   │   │   └── theme/ styles/   设计令牌与全局样式
│   │   └── e2e/                 Playwright 用例（含 e2e/legacy/ 全链路与移动端回归 spec）
│   ├── executor-node/           Node.js 执行器（Express 5，:8002）
│   ├── executor-python/         Python 执行器（FastAPI + uv，:8001）
│   ├── executor-desktop/        Electron 45 桌面客户端（三模架构：工作台/员工/执行器，独立版本线）
│   ├── registry-npm/            Verdaccio 私有 npm 服务（:4873）
│   └── registry-pypi/           自建 PyPI 私有服务（FastAPI，:8003）
├── packages/                    ← 可复用包（12 个）
│   ├── acf-cli/                 `@autocodeflow/cli` 命令行工具（bin: `acf`，145 子命令 / 161 叶子动作）
│   ├── mcp-server/              `autocodeflow-mcp-server` MCP Server（100 工具 / 27 分域 + 7 Prompts + 5 Resources）
│   ├── autoflow-sdk/            `autoflow-sdk` Python 任务 SDK（httpx，已发布 PyPI）
│   ├── autocodeflow-node-sdk/   `@autocodeflow/sdk` Node.js 任务 SDK（axios，已发布 npm）
│   ├── workbench-ui/            `@autocodeflow/workbench-ui` 跨 Web/桌面共享工作台 UI 令牌与原语（仓内私有）
│   ├── autocodeflow-ai/         AI 分析引擎（Python，仓内）
│   ├── autocodeflow-db/         数据库连接工具（Python，仓内）
│   ├── autocodeflow-http/       HTTP 客户端封装（Python，仓内）
│   ├── autocodeflow-notify/     多通道通知发送（Python，仓内）
│   ├── executor-protocol/       跨端执行器协议与网络策略契约（protocol.json v9，5,353 行）
│   ├── contract-fixtures/       跨端响应信封与失败分类契约夹具（contract.json）
│   └── docs-site/               VitePress SDK 文档站（GitHub Pages）
├── examples/                    ← 官方示例库（9 个示例，含通用 scripts/ 示例）
│   ├── daily-report/            每日报表导出（场景示例）
│   ├── intranet-inspection/     内网巡检（场景示例）
│   ├── desktop-data-entry/      桌面数据填报（场景示例）
│   ├── desktop-automation/      桌面自动化（RPA）示例
│   ├── callback-report/         Python 回调上报示例
│   ├── callback-report-node/    Node.js 回调上报示例
│   ├── private-registry-deps/      Python 私服依赖示例
│   ├── private-registry-deps-node/ Node.js 私服依赖示例
│   └── scripts/                 POSIX/Windows 脚本任务示例（shell 载体）
├── deploy/                      内网穿透与本地部署辅助（frp / gost / local）
├── design-system/               设计系统规范与品牌视觉源资产
├── infra/                       nginx 反代与本地基础设施 compose
├── config/                      共享配置
├── scripts/                     338 个根脚本 + 6 个子目录（api-i18n/ brand/ docs/ fixtures/ lib/ ui-audit/）
│   ├── check.mjs                改动后增量验收门（sync + typecheck + lint + 相邻测试）
│   ├── sem-search.py            本地中文语义代码检索（依赖 .codegraph/ 索引）
│   └── ui-audit/                双端真浏览器 25 维几何/遮挡/排版探针与基线差集比对
├── docs/                        项目文档（含 AGENT_HANDOFF.md、adr/、plan/、archive/ 与本 atlas 图谱）
├── .github/                     CI/发版/治理 workflows 与社区模板
├── docker-compose.yml           生产/staging 全量部署（含 .ha/.secure/.staging/.demo overlay）
├── deploy.sh · dev.sh · start-dev.sh · init-db.sh
├── Makefile                     常用开发/验收/语义检索/UI 审计/部署快捷入口
├── .env.example                 环境变量模板（根级，compose 用）
└── pytest.ini · playwright.e2e.config.js · release-please-config.json · version.txt
```

## 目录分类心法

| 类别 | 位置 | 特点 |
|---|---|---|
| 部署单元 | `apps/*` | 7 个独立应用，各自独立安装依赖、独立测试/构建命令，互不 hoisting（ARCH-20） |
| 复用单元 | `packages/*` | 12 个包：CLI / MCP / 双 SDK / 共享工作台 UI / 4 个 Python 库 / 2 份契约夹具 / 文档站 |
| 集成与守卫 | `apps/admin-web/e2e/legacy/` + `scripts/*selftest*` + `scripts/ui-audit/` | 跨服务 E2E（由根 `playwright.e2e.config.js` 指向 `apps/admin-web/e2e/legacy/`）、仓库守卫链与前端几何审计 |
| 文档 | `docs/` | 主文档（quickstart/deployment/...）、`docs/AGENT_HANDOFF.md`、ADR 与 219 篇 atlas 图谱 |

## 注意事项

- 根 `package.json` 不装业务依赖，只做**命令转发**（`cd <app> && ...`），依赖在各 app/package 内独立安装（npm-only，禁 pnpm）。
- `node_modules` 不应承载根级业务依赖，依赖分散在各独立子项目的 `node_modules` 内（`check:no-hoisting` 守护）。
- `docs/AGENT_HANDOFF.md` 是多会话协作的交接快照，体量大，**不要**当作代码文档阅读入口；找结构与模块边界先看 `docs/atlas/README.md` 与 `docs/README.md`。
- `uploads/` 与 `apps/artifacts/` 是运行时产物或验证输出目录，不入库。

## 相关文档

- 各应用细节: [../01-apps/](../01-apps)
- 包生态: [../02-packages/README.md](../02-packages/README.md)
- 技术栈与命令入口: [04-tech-stack.md](04-tech-stack.md)
