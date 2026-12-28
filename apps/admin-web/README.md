# AutoCodeFlow Admin Web

> **受众**：开发、调试或部署管理后台前端的工程师。
> **状态**：稳定 · **最后核对**：2026-12-28
> AutoCodeFlow 管理后台单页应用（`AGPL-3.0-only`），采用单一壳层角色自适应架构，同时承载普通用户 AI 工作台、数字员工协作空间与管理员企业级治理/SRE 运维驾驶舱。

## 技术栈与定位

- **核心框架**：React 19 + TypeScript + Vite 8 + Ant Design 6 + React Router 7
- **状态与数据**：TanStack React Query 5（服务端缓存）+ Zustand 5（客户端状态）+ Axios（含令牌刷新拦截器）
- **可视化与编辑**：Recharts 3（趋势与监控图表）+ Monaco Editor（在线 Glue 脚本编辑）+ 离线 Mermaid / 图表与并排 Diff 视图
- **样式与国际化**：Ant Design 6 主题令牌 + 原生 CSS（**不使用 Tailwind**）；`i18next` / `react-i18next` 中英文双语按路由分包与页面并行装载（`src/i18n/units.generated.ts`，配套漏译、翻译质量与硬编码 CI 守卫）
- **开发端口**：默认 `http://localhost:5176`，Vite 开发代理将 `/api` 转发至 `http://localhost:3105`

## 壳层视角与页面路由（111 条业务路由概览）

系统使用单一主布局（`src/layouts/MainLayout.tsx`），登录后按角色自动切换默认视图与导航域，唯一路由真值源为 `src/router.tsx`。全站共注册 **111 条业务路由**（含 `/login`、`/auth/sso/complete` 2 条公开认证入口，以及已登录壳层下 **62 条登录态可用业务路由** 与 **47 条 `<RequireAdmin>` 管理员路由**；另含 `/` 角色首页重定向与 `*` 兜底页）：

### 公开认证与壳层入口

| 路由 | 权限 | 说明 |
| --- | --- | --- |
| `/login` · `/auth/sso/complete` | 公开 | 账号密码 / TOTP 登录与 OIDC SSO 回调落地 |
| `/` · `*` | 登录 | 按角色重定向默认首页（普通用户进工作台，管理员进驾驶舱）与 404 兜底页 |

### 按业务域分组路由

| 业务域 | 权限 | 路由清单 | 说明 |
| --- | --- | --- | --- |
| 工作台与个人效率 | 登录（16） | `/workbench`、`/workbench-pins`、`/me/todo`、`/me/credentials`、`/me/notification-prefs`、`/me/agent-autonomy`、`/me/authorizations`、`/oauth/authorize`、`/inbox`、`/search`、`/model-presets`、`/run-presets`、`/personal-automations`、`/personal-automation-schedules`、`/shared-sessions/:token`、`/settings` | AI 工作台、固定上下文、待办收件箱、个人凭据/通知偏好/自治度/第三方授权同意与撤销、跨会话全局检索、预设方案、个人自动化与会话分享访问 |
| 调度、编排与执行 | 登录（19） | `/dashboard`、`/tasks`、`/tasks/new`、`/tasks/:id`、`/tasks/:id/edit`、`/tasks/:taskId/executions/:execId`、`/task-templates`、`/executions`、`/artifacts`、`/applications`、`/applications/:id`、`/projects`、`/projects/:id`、`/executors`、`/executors/:id`、`/registry`、`/bulk-ops`、`/automation-rules`、`/maintenance-windows` | 监控驾驶舱、任务与模板、执行记录/SSE 实时日志与产物库、应用与项目、执行器视图、私有仓库、批量操作、自动化规则与维护窗口 |
| 调度、编排与执行 | ADMIN（12） | `/orchestration-graphs`、`/orchestration-graphs/:id`、`/orchestration-runs/:id`、`/executors/install`、`/executor-packages`、`/executor-network-policies`、`/nodes`、`/sops`、`/sops/from-video`、`/inbound-triggers`、`/env-promotion`、`/delivery-diagnostics` | 显式编排图与运行态深链、执行器一键安装/升级包/网络策略、个人节点、SOP 起草与视频转 SOP、入站触发器、跨环境配置晋升与投递诊断 |
| 数字员工、圆桌与知识库 | 登录（15） | `/client-employees`、`/employee-my-usage`、`/employee-goals`、`/employee-delegations`、`/employee-digests`、`/roundtables`、`/agent-topic-bus`、`/knowledge-base`、`/kb-ingest`、`/kb-ingest-schedules`、`/kb-retrieval`、`/kb-shares`、`/skill-hub`、`/doc-review`、`/agent-evals` | 个人数字员工入口、我的用量、目标/委派/简报、多员工圆桌与主题总线、知识库批量入库/检索/共享、技能市场、文档审查与 Agent 评测 |
| 数字员工、圆桌与知识库 | ADMIN（16） | `/employees`、`/employees/:id`、`/employee-decisions`、`/employee-quota-layers`、`/employee-cost-report`、`/employee-duty`、`/capabilities`、`/activation-stats`、`/agent-sessions`、`/agent-sessions/:sessionId/plan`、`/agent-grants`、`/agent-quality`、`/agent-evals/candidates`、`/memory-governance`、`/mcp-servers`、`/a2a-callbacks` | 数字员工生命周期/裁决/配额层/成本报表/值班、能力注册与用量看板、Agent 会话/Plan 详情/免审授权/质量评测、记忆治理、MCP 服务与 A2A 回调 |
| 审批、安全与治理合规 | 登录（6） | `/approval-center`、`/approval-delegations`、`/permission-rules`、`/compliance-checks`、`/change-ledger`、`/privacy` | 审批中心与委托、权限规则视图、合规检查、变更账本与隐私 DSAR 自助入口 |
| 审批、安全与治理合规 | ADMIN（12） | `/users`、`/scim`、`/access-reviews`、`/asset-transfers`、`/audit`、`/evidence-packs`、`/data-retention`、`/guardrails`、`/sandbox-policies`、`/governance/change-impact`、`/notifications`、`/notification-templates` | 用户与 RBAC、SCIM 2.0、权限复核、资产移交、全量审计与哈希链证据包、数据保留、双向内容护栏、沙箱策略、变更影响面、通知渠道与模板 |
| LLM 网关与 SRE 作战室 | 登录（6） | `/incident-war-room`、`/incident-postmortems`、`/runbook-packs`、`/shift-roster`、`/briefing-schedules`、`/operation-quality` | 事故作战室与复盘、运行手册包、24×7 值班排班、定时运维简报与运营质量 |
| LLM 网关与 SRE 作战室 | ADMIN（7） | `/settings/llm-gateway`、`/llm-gateway/spend`、`/llm-gateway/routing-variants`、`/settings/loop-guard`、`/cost-attribution`、`/oncall`、`/ops-briefing` | 多协议 LLM 网关配置、消费监控、灰度路由变体、循环防线、成本归因、值班策略与运维简报管控 |

## AI 工作台核心特性

`/workbench` 面向业务与研发人员提供完整的对话式自动化与 Agent 调试体验：

- **产物与多模型体验**：右侧产物实时画布（代码/文档/预览联动）、多模型竞技场（同题并排对比输出与耗时）、离线 Mermaid 流程图 / 数据图表渲染与并排 Diff 审阅。
- **上下文工程与规划执行**：上下文窗口解剖仪（按类别可视化 Token 占比）、上下文固定（Context Pins）与压缩预览；Plan 模式逐步骤决策与团队任务清单（Team Task）。
- **会话生命周期与可观测性**：会话分支、会话对比、时间轴回放、只读分享与跨会话全文检索；子会话窥视面板；追踪瀑布图、会话火焰图剖析与混合 RAG（检索增强生成）忠实度面板。
- **工具演练与交互定制**：编程式工具调用（PTC）与多模态实验室、工具沙箱预演（无需触发真实副作用即可验证入参/策略）、多套外观主题引擎与全局快捷键面板。

## 快速开始

```bash
cd apps/admin-web
npm install
cp .env.example .env    # 模板默认 VITE_API_URL_INTERNAL=/api（同源反代），不要改为裸域 URL
npm run dev             # 启动开发服务器，默认 http://localhost:5176
```

## 常用环境变量

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `VITE_API_URL_INTERNAL` | Admin API 同源入口（开发经 Vite proxy，生产经 Nginx 反代；后端全局 `/api` 前缀不可省略） | `/api` |

生产环境通过 Nginx 提供静态资源与 `/api` 反向代理，配置见 `nginx.conf`。

## 构建、测试与布局验收

### 单元、类型与国际化校验

```bash
npm run build              # tsc -b && vite build（输出至 dist/）
npm run preview            # 预览生产构建产物
npx tsc -b                 # 仅类型检查（仓库根亦可运行 npm run typecheck:web）
npm test                   # Vitest 单元测试（等价于 npx vitest run）
npm run lint               # ESLint 检查
npm run lint:i18n          # 国际化漏译与硬编码扫描
npm run i18n:units         # 重新生成按路由分包的 i18n 单元清单（仓库根：make i18n-units）
npm run check:i18n:units   # 校验 i18n 单元清单无漂移（仓库根：make check-i18n-units）
npm run gen:api-types      # 从 ../admin-api/openapi.json 重新生成 API 类型
```

### 25 维前端几何与视觉审计探针

涉及页面布局、样式、响应式或新增路由验收时，先构建 `dist/`，再于**仓库根目录**运行统一确定性几何探针（覆盖 25 类布局/遮挡/排版/触控目标检测并输出红/黄/青辅助线叠层图至 `artifacts/verification/ui-audit/`）：

```bash
# 校验 25 类正样本与负样本 0 误报
make ui-audit-selftest

# 定向页面快速复核（或去掉 PAGES 跑全量）
make ui-audit TARGET=web PAGES=workbench,shift-roster

# 扩面交互子状态、压力数据、窄屏与吸顶滚动扫查
make ui-audit TARGET=web EXTENDED=1 INTERACTIONS=1
make ui-audit TARGET=web LOCALE=en DATA=stress NARROW=1 SCROLL_SWEEP=1

# 门禁模式与基线差集对比（err 上升即返回非零）
make ui-audit TARGET=web FAIL_ON=err
make ui-audit-diff BASE=<baseline-audit-report.json>
```

### E2E 测试

```bash
npx playwright install            # 首次安装 Playwright 浏览器
npx playwright test               # 运行默认 E2E 测试
npm run test:e2e:agent            # 仅验收中台 Agent 交互路径（127.0.0.1:4176，桩响应）
```

若使用本机系统 Chrome 而非 Playwright Chromium，可设置 `PLAYWRIGHT_CHROMIUM_CHANNEL=chrome`。

## 相关文档

- [部署指南](../../docs/deployment.md)
- [开发指南](../../docs/development.md)
- [API 参考](../../docs/api-reference.md)
- [架构图谱（Atlas）](../../docs/atlas/README.md)
