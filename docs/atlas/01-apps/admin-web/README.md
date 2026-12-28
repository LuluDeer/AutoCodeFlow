# admin-web 应用总览

> 所属: docs/atlas/01-apps/admin-web · 最后核对: 2026-12-28 · 对应代码: apps/admin-web

## 一句话定位

admin-web 是 AutoCodeFlow 的 **React 19 管理台与 AI 工作台前端**，承载全量业务与平台治理界面：业务人员与团队成员在**工作台**发起目标、使用数字员工、管理个人待办/凭据/自动化与知识库；管理员在同一壳层中统管任务与模板、执行与日志、执行器与个人工位节点、应用部署、SOP 与编排图、多协议 LLM 网关、统一审批中心、24×7 值守作战室、权限规则、沙箱策略与审计合规。所有请求经 axios 调用 `admin-api`（开发态默认经 Vite 代理到 `http://localhost:3105`，全局前缀 `/api`）。

## 技术栈与版本（摘自 apps/admin-web/package.json）

| 类别 | 依赖 | 版本 |
|---|---|---|
| 框架 | react / react-dom | `^19.3.1` |
| 路由 | react-router-dom | `^7.18.7` |
| UI 库 | antd / @ant-design/icons | `^6.7.2` / `^6.3.4` |
| 服务端状态 | @tanstack/react-query | `^5.108.6` |
| 客户端状态 | zustand（persist 中间件） | `^5.1.0` |
| HTTP | axios | `^1.22.0` |
| i18n | i18next / react-i18next | `^27.2.11` / `^18.0.3` |
| 图表 / 编辑器 | recharts / monaco-editor + @monaco-editor/react | `^3.11.3` / `^0.58.0` + `^4.7.0` |
| 错误边界 | react-error-boundary | `^6.1.6` |
| 构建 | vite / typescript | `^8.4.1` / `^5.9.3` |
| 测试与审计 | vitest + @testing-library/react、@playwright/test、`make ui-audit` | `^5.0.1` + `^16.3.3` / `^1.65.2` |

## 常用命令（apps/admin-web 与仓库根）

```bash
# 在 apps/admin-web 下
npm run dev            # Vite 开发服务器（VITE_PORT 默认 5176，/api 代理到 localhost:3105）
npm run build          # tsc -b && vite build
npm run lint           # eslint .
npm run lint:i18n      # i18n 扫描与 key 完整性守卫
npm run test           # vitest run（单测在 src/__tests__/，jsdom 环境）
npm run gen:api-types  # openapi-typescript ../admin-api/openapi.json → src/types/generated/api-types.ts

# 在仓库根：真浏览器 25 维几何/遮挡/排版确定性探针
make ui-audit TARGET=web PAGES=workbench,shift-roster
make ui-audit EXTENDED=1 INTERACTIONS=1
```

E2E（Playwright）测试位于 `apps/admin-web/e2e/`（含 `e2e/legacy/` 下的全链路与移动端回归 spec，由仓库根 `playwright.e2e.config.js` 统管），详见 [e2e-and-conventions.md](e2e-and-conventions.md)。

## 目录结构

```text
apps/admin-web/
├── src/
│   ├── main.tsx            入口：QueryClientProvider + ThemedProviders + RouterProvider + ErrorBoundary
│   ├── router.tsx          全量路由装配（111 个业务路由 + 登录/SSO/通配；lazy + RouteI18nGate + RouteErrorBoundary）
│   ├── routes/             route-registry.ts（100 个路由描述符、角色可见性与 ADMIN_SHELL_GROUPS 四域分组）
│   ├── api/                axios 封装 + 分域 API 模块 + queries.ts（TanStack Query 薄层）
│   ├── store/auth.ts       鉴权 zustand store（persist 到 localStorage 'autoflow-auth'）
│   ├── hooks/              SSE 流 hooks + 表单引用缓存 + 工作台交互 hooks
│   ├── layouts/            MainLayout（侧栏/顶栏/命令面板）+ buildShellMenu.tsx（IA-v2 分组）
│   ├── pages/              100 个 *Page.tsx（覆盖工作台、数字员工、审批中心、LLM 网关、值守作战室、治理与系统页）
│   ├── components/         公共组件（CommandPalette/PageHeader/StateError/守卫/Monaco/DAG/审批卡片等）
│   ├── theme/              设计令牌 tokens.ts + 主题 store + ThemeProviders
│   ├── i18n/ + locales/    i18next 初始化 + locales/groups/ 下 98 组按路由分包词条（zh/en 成对）
│   ├── styles/ + index.css 全局样式与 a11y 焦点样式
│   ├── utils/              纯函数工具（日志分级/时间线/触发预览/优先级/agent-label 等）
│   └── types/generated/    openapi-typescript 生成物（勿手改，CI 校验 drift）
├── e2e/                    Playwright 用例（含 e2e/legacy/ 全链路/Python 执行器/移动端/发布链 spec）
└── vite.config.ts          端口/代理/manualChunks/vitest 配置
```

## i18n 分包（按路由按需装载）

词条单一事实源为**按路由分组的单元文件**，不再堆入巨型单文件：

| 位置 | 数量 | 说明 |
|---|---|---|
| `apps/admin-web/src/locales/groups/<unit>.{zh,en}.ts` | **98 组 × 2 = 196 文件** | 生产路径唯一事实源；新增或修改词条均写在此处 |
| `apps/admin-web/src/locales/zh.ts` / `en.ts` | 2 文件 | barrel 聚合导出，供测试与构建期校验穿透 |
| `apps/admin-web/src/locales/merged.ts` | 1 文件 | 测试专用完整字典入口，生产构建不走 |
| `apps/admin-web/src/locales/generated/error-codes.{zh,en}.ts` | 2 文件 | 错误码文案，随后端错误码表生成 |
| `apps/admin-web/src/i18n/units.generated.ts` | 自动生成 | 单元动态加载器清单（`make i18n-units` 生成、`make check-i18n-units` 校验无漂移） |

首屏只**同步**注册 `groups/shell`（`i18n/index.ts` 静态 import），其余单元由 `router.tsx` 的 `RouteI18nGate` 在路由渲染前 `await` 动态装载，避免首屏体积膨胀与裸 key 闪烁。

## 路由规模与壳层信息架构（IA-v2）

- **路由规模**：`src/routes/route-registry.ts` 登记 **100 个路由描述符**，`src/router.tsx` 挂载 **111 个业务路由**（含详情页与子路径参数路由，另含 `/login`、`/auth/sso/complete` 与 `*` 兜底），对应 `src/pages/` 下 **100 个 `*Page.tsx`**。
- **权限守卫**：除 `/login` 与 `/auth/sso/complete` 外均挂在 `PrivateRoute + MainLayout` 下，首页 `/` 经 `RoleHomeRedirect` 统一落地 `/workbench`；管理面路由额外包 `RequireAdmin`；深链向导页（如 `/executors/install`、`/sops/from-video`）设置 `shellVisible: []`，不占侧栏位置但可通过 ⌘K 命令面板直达。
- **壳层分组（`ADMIN_SHELL_GROUPS`）**：**工作台**为独立首项叶子，其余按使用动线归入 **4 个业务域**；非管理员只见平级业务入口，不暴露管理域。

| 域 | 代表路径与覆盖能力 |
|---|---|
| **工作台（独立叶子）** | `/workbench`：AI 工作台主入口（目标提交、方案卡、实时会话画布、我的员工、对话与审批交互、个人置顶） |
| **执行中心** (`g-adm-exec`) | `/dashboard`、`/ops-briefing`、`/briefing-schedules`、`/incident-war-room`、`/roundtables`、`/inbox`、`/executions`、`/tasks`、`/artifacts`、`/orchestration-graphs`、`/agent-sessions`、`/agent-grants`、`/approval-center`、`/oncall`、`/shift-roster`、`/maintenance-windows`、`/me/agent-autonomy`、`/me/todo`、`/bulk-ops`、`/workbench-pins`、`/memory-governance`、`/employee-digests`、`/approval-delegations`、`/guardrails`、`/agent-evals`、`/compliance-checks`、`/personal-automations`、`/operation-quality`、`/search` 等 |
| **SOP 与模板** (`g-adm-sop`) | `/sops`、`/runbook-packs`、`/automation-rules`、`/task-templates`、`/knowledge-base`、`/run-presets`、`/kb-ingest`、`/doc-review` |
| **资源** (`g-adm-res`) | `/executors`、`/nodes`、`/client-employees`、`/registry`、`/applications`、`/employees`、`/employee-decisions`、`/employee-quota-layers`、`/employee-cost-report`、`/employee-my-usage`、`/executor-packages`、`/employee-goals`、`/employee-delegations`、`/asset-transfers`、`/employee-duty` |
| **系统** (`g-adm-sys`) | `/settings`、`/settings/loop-guard`、`/settings/llm-gateway`、`/llm-gateway/spend`、`/llm-gateway/routing-variants`、`/model-presets`、`/users`、`/notifications`、`/notification-templates`、`/audit`、`/projects`、`/capabilities`、`/skill-hub`、`/activation-stats`、`/me/credentials`、`/me/notification-prefs`、`/mcp-servers`、`/a2a-callbacks`、`/agent-topic-bus`、`/inbound-triggers`、`/change-ledger`、`/agent-quality`、`/access-reviews`、`/privacy`、`/cost-attribution`、`/data-retention`、`/evidence-packs`、`/permission-rules`、`/sandbox-policies`、`/incident-postmortems`、`/kb-shares`、`/env-promotion`、`/delivery-diagnostics`、`/governance/change-impact` 等 |

详见 [routing-and-auth.md](routing-and-auth.md)。

## 与 admin-api 的对接方式

- **统一客户端**：`src/api/client.ts` 导出 axios 实例 `client`，`baseURL` 取 `import.meta.env.VITE_API_URL_INTERNAL || '/api'`；支持经 localStorage `autoflow_use_external_api` 切换至 `VITE_API_URL_EXTERNAL`。
- **鉴权 token 存取**：zustand `useAuthStore`（persist 到 `autoflow-auth`）维护 `token` / `refreshToken` / `user`；请求拦截器注入 `Authorization: Bearer <token>`；401 时单飞刷新 `POST /auth/refresh` 后重放原请求，失败则登出并重定向 `/login?redirect=<原路径>`。
- **响应信封**：响应拦截器自动剥离 `{ code, data, message }` 信封为 `data`。
- **类型与视觉守卫**：`npm run gen:api-types` 同步 OpenAPI 类型（CI 守卫 drift）；样式/布局/响应式改动前后端构建后须跑 `make ui-audit`（25 维几何探针 + 叠层标注图 + `make ui-audit-diff` 基线差集）。

## 相关文档

- 页面拆解：[pages-tasks.md](pages-tasks.md) / [pages-executions.md](pages-executions.md) / [pages-executors.md](pages-executors.md) / [pages-business.md](pages-business.md) / [pages-governance.md](pages-governance.md) / [pages-system.md](pages-system.md)
- 基础设施：[api-layer.md](api-layer.md) / [store-and-hooks.md](store-and-hooks.md) / [components-and-layout.md](components-and-layout.md) / [routing-and-auth.md](routing-and-auth.md) / [domain-modules.md](domain-modules.md)
- 流程与规范：[任务生命周期](../../04-flows/task-lifecycle.md)、[执行回调](../../04-flows/execution-callback.md)、[新增前端页面流程](../../08-workflows/add-new-web-page.md)
