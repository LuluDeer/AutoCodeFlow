# AutoCodeFlow Admin Web

> **受众**：开发、调试或部署管理后台前端的工程师。
> **状态**：稳定 · **最后核对**：2026-12-17
> AutoCodeFlow 管理后台单页应用（`AGPL-3.0-only`），采用单一壳层角色自适应架构，同时承载普通用户工作台与管理员运维驾驶舱。

## 技术栈与定位

- **核心框架**：React 19 + TypeScript + Vite 8 + Ant Design 6 + React Router 7
- **状态与数据**：TanStack React Query 5（服务端缓存）+ Zustand 5（客户端状态）+ Axios（含 Token 刷新拦截器）
- **可视化与编辑**：Recharts 3（趋势与监控图表）+ Monaco Editor（在线 Glue 脚本编辑）
- **样式与国际化**：Ant Design 6 主题令牌 + 原生 CSS（**不使用 Tailwind**）；`i18next` / `react-i18next` 中英文双语（配套漏译与硬编码 CI 守卫）
- **开发端口**：默认 `http://localhost:5176`，Vite 开发代理将 `/api` 转发至 `http://localhost:3105`

## 壳层视角与页面路由

系统使用单一主布局（`src/layouts/MainLayout.tsx`），登录后按角色自动切换默认视图与导航域，唯一路由真值源为 `src/router.tsx`：

### 公开与通用入口

| 路由 | 权限 | 说明 |
| --- | --- | --- |
| `/login` · `/auth/sso/complete` | 公开 | 账号密码 / TOTP 登录与 OIDC SSO 回调落地 |
| `/` | 登录 | 按角色重定向默认首页（普通用户进工作台，管理员进驾驶舱） |
| `/workbench` | 登录 | 普通用户业务工作台；管理员通过 `/workbench?view=cockpit` 进入工作台驾驶舱 |
| `/client-employees` | 登录 | 普通用户可见的个人数字员工入口 |
| `/executions` · `/tasks/:taskId/executions/:execId` | 登录 | 执行记录列表与执行详情（实时 SSE 日志、时间线、重试链、产物） |
| `/inbox` | 登录 | 待办收件箱（普通用户只读本人待处理项，管理员执行审批与处置） |
| `/artifacts` | 登录 | 产物库（普通用户按归属与项目角色过滤） |
| `/settings` | 登录 | 个人与系统设置、作用域 API Keys |

### 管理员四大管理域

| 管理域 | 主要路由 | 权限 | 说明 |
| --- | --- | --- | --- |
| 执行中心 | `/dashboard`、`/tasks`、`/tasks/new`、`/tasks/:id`、`/tasks/:id/edit`、`/orchestration-graphs`、`/orchestration-graphs/:id`、`/orchestration-runs/:id`、`/agent-sessions`、`/agent-grants` | 登录 / ADMIN | 监控驾驶舱、任务管理、显式编排图与运行态深链、Agent 会话及免审授权盘点 |
| SOP 与模板 | `/sops`、`/sops/from-video`、`/task-templates` | 登录 / ADMIN | SOP 起草/版本/发布、视频转 SOP、任务模板库 |
| 资源与员工 | `/executors`、`/executors/install`、`/executors/:id`、`/executor-packages`、`/nodes`、`/applications`、`/applications/:id`、`/projects`、`/projects/:id`、`/capabilities`、`/activation-stats`、`/employees`、`/employees/:id`、`/employee-decisions`、`/employee-quota-layers`、`/employee-cost-report`、`/registry` | 登录 / ADMIN | 执行器与一键安装向导、个人节点管理、应用与互斥组、项目、能力注册与用量、数字员工（组织/裁决/配额层/成本报表）、私有仓库 |
| 系统与治理 | `/notifications`、`/audit`、`/users` | ADMIN | 告警通知渠道与静默规则、审计日志、用户与角色管理 |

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

## 构建、测试与校验

```bash
npm run build             # tsc -b && vite build（输出至 dist/）
npm run preview           # 预览生产构建产物
npx tsc -b                # 仅类型检查（仓库根亦可运行 npm run typecheck:web）
npx vitest run            # Vitest 单元测试（等价于 npm test）
npm run lint              # ESLint 检查
npm run lint:i18n         # 国际化漏译与硬编码扫描
npm run gen:api-types     # 从 ../admin-api/openapi.json 重新生成 API 类型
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
