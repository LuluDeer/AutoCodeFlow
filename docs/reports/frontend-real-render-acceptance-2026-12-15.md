# 前端真实渲染验收报告（2026-12-15 第三轮）

## 结论

本轮在第二轮静态/单测收口后，实际启动 Vite、本地 admin-api、PostgreSQL/Redis 依赖与 Electron，使用真实 Chromium 和 Electron 主进程/preload 对双端页面做渲染、响应式、键盘和交互验收。

- 中台：42 个路由/状态 × 1440、1280、768、390 四档宽度，共 166 个浏览器会话；另由分页切片补做弹窗、抽屉、筛选、焦点、Esc 和修复后复验。
- 桌面：真实 Electron 45.3.2，6 个主 Tab × 1440×900、1280×800、768×700、760×560，加向导默认尺寸，共 25 个窗口状态；另补向导步骤、键盘 Tab/方向键、深链、登录门禁、配置分区、失败连接态和 Esc 闭环。
- 本轮新增修复 4 项，均有修复前后浏览器/Electron 证据；未通过放宽测试、删断言或全局格式化制造通过。
- 未 commit、未 push。

## 环境与数据边界

- 中台 dev server：`http://127.0.0.1:5176`，Vite 8。
- admin-api：`http://127.0.0.1:3105`，连接本机开发 PostgreSQL/Redis；使用本地签名的 admin access token 注入浏览器，未使用外部服务。
- 桌面：`apps/executor-desktop/dist/`（main/index.js + 最新 renderer，构建产物未入库），隔离临时 `userData/workDir`，真实 Electron 主进程、preload 和 Chromium。
- 本轮只做导航、读取、打开弹窗/抽屉、聚焦、Esc/取消和只读探活；没有提交创建、删除、审批、部署、上传、保存配置、启动执行器等写操作。
- 本地后端部分接口返回 500/502，快速连刷时部分接口返回 429。这些属于本地后端结构/限流/外部源问题，未修改后端或执行 migration；前端原位错误态、重试和复制错误信息在对应页面可见。

## 已修复问题

| 路径 | 复现与证据 | 修改 | 回归 |
|---|---|---|---|
| `/nodes` 节点管理，1280 宽 | 表格 `scroll.x` 大于容器，操作列未固定；“吊销”按钮初始右边界约 1338，超出 1280 视口，需要横向滚动才能操作。修复后按钮右边界 1173，操作列固定在右侧。证据：`apps/admin-web/test-results/real-render-round3/nodes-1280.png`、`final-integration/nodes-1280.png`。 | `src/pages/NodeManagementPage.tsx` 操作列补 `fixed: 'right'`。 | 真实 Chromium 1280/1440/768/390 复验；`node-management-page.test.tsx` 7/7；ESLint、tsc 通过。 |
| `/agent-grants` 免审授权，1440/390 | 页面缺少 h1/PageHeader，只有描述文本，信息层级和标题地标弱于同类系统页。修复后 h1 为“免审授权”，操作区保留，390 无文档横向溢出。证据：`r3b-agent-grants-*.png`、`r3b-grants-fixed-*.png`、`final-integration/agent-grants-*.png`。 | `src/pages/AgentGrantsPage.tsx` 接入既有 `PageHeader`，复用 `nav.agentGrants` 与原描述词条，保留导出/刷新按钮和 testid。 | 真实 Chromium 1440/390；`agent-grants-page` 22/22、`agent-grants-mobile` 等共 23/23；ESLint、tsc 通过。 |
| `/task-templates` “使用模板”弹窗 | 真实 Chromium 中 React 表单值已生成，但 DOM input 为空；jsdom 因直接反映 React prop 未暴露该挂载时序问题。修复后打开“定时备份”模板，输入框稳定显示 `定时备份-时间戳`，换模板重开名称正确重置。证据：`/tmp/acf-round3-task/shots8/use-name-value.png`、`/tmp/acf-round3-task/after/`、`final-integration/template-use-default-name.png`。 | `src/components/TemplateUseDialog.tsx` 将默认任务名/参数改为 Form `initialValues`，effect 只负责模板切换时复位 raw params/错误；保持 `destroyOnHidden`、`preserve={false}` 和提交载荷不变。 | 真实 Chromium 复验；模板相关 6 文件 53/53，任务域 13 文件 193/193；ESLint、tsc 通过。 |
| 桌面历史页头 `⋯` 菜单 | 原生 `<details>` 菜单展开后按 Esc 不关闭、焦点不归还触发按钮；行菜单和应用菜单已有同型处理，页头菜单遗漏。生产构建后真实 Electron 实测：打开 `open=true`，按 Esc 后 `open=false` 且焦点回到 `.historyx-menu-trigger`。证据：`apps/executor-desktop/test-results/real-electron-round4/history-menu-esc-*.png`、`final-esc-results.json`。 | `apps/executor-desktop/src/renderer/pages/history/HistoryHeaderActions.tsx` 增加 Esc keydown 闭环。 | 生产 `build:renderer` 后 Electron 真机回归；history nav selftest、renderer selftest、ESLint、renderer tsc 通过。 |

## 实测覆盖摘要

### 中台

自动矩阵覆盖：工作台、客户员工、仪表盘、收件箱、执行记录、任务列表/新建/详情/编辑、产物库、模板、项目、应用与详情、执行器/详情/安装向导/安装包、节点、员工/裁决/配额/成本、编排图、注册中心、用户、审计、能力、激活统计、通知、设置各 Tab、SOP、Agent 会话/授权、404 等。

分页交互补测包括：

- 任务导入/模板导入/使用模板弹窗、列设置、筛选、URL 深链、Esc 关闭、空表单校验和提交锁。
- 新建员工、创建应用、新建项目、快速添加执行器、上传安装包、节点吊销确认等弹窗的打开/Esc/禁用态；未提交。
- 审计详情、API Key、通知订阅、能力、Agent 会话、PyPI 包上传等弹窗/抽屉的打开、Esc、移动端宽度和焦点在弹层内。
- 员工成本、员工列表、编排、注册表等错误页的原位错误卡片、重试和复制原始错误入口。
- 390 宽度移动卡片、筛选表单、KPI/成本区、弹窗宽度和操作区；未发现文档级横向溢出。

### 桌面

- 状态、本地工作台、历史、应用、中台操作、配置六个面板在四档窗口尺寸下均无文档级横向溢出，无 renderer pageerror。
- 向导欢迎/连接/本机/下载源/确认步骤可前进/返回，空地址校验和 760×560 下操作条可达。
- 顶部 Tab 的方向键/Home/End 穿梭、`aria-selected` 和焦点同步通过；`#history` 深链重载可回到历史页。
- 中台登录门禁在空表单/仅用户名/账密齐全时分别为禁用/禁用/可提交状态；未提交真实登录。
- 配置六个分区可切换；不可达 API 下状态页异常态可渲染。
- 历史空态、工作目录长路径、配置长 URL/密钥/名称、工作台窄宽 Landing 均完成截图检查。

## 最终集成命令

以下命令在第三轮改动后串行执行并通过：

```bash
npm --prefix apps/admin-web run build
npm --prefix apps/executor-desktop run build:renderer
npm --prefix apps/admin-web run lint
npm --prefix apps/admin-web run lint:i18n
npm --prefix apps/executor-desktop run lint:renderer
npm --prefix apps/executor-desktop run check:i18n
npm --prefix apps/executor-desktop run test:renderer
cd apps/admin-web && npx vitest run \
  src/__tests__/node-management-page.test.tsx \
  src/__tests__/agent-grants-page.test.tsx \
  src/__tests__/agent-grants-mobile.test.tsx \
  src/__tests__/task-templates-page.test.tsx \
  src/__tests__/task-template-prefill.test.tsx
```

定向测试结果：5 个测试文件、62 个用例通过；桌面 renderer 聚合 selftest 通过。各切片另报告任务域 193 个用例、系统域 204 个用例及多个桌面 selftest 通过。

## 仍被后端、数据或副作用阻塞的路径

以下路径没有被表述为真机业务链路验收：

1. **本地后端 500/502**：`/employees`、`/employee-decisions`、`/employee-quota-layers`、`/employee-cost-events*`、`/tasks/executions/all`、`/tasks/:id/executions`、`/tasks/:id/stats`、`/executors/:id/executions`、`/orchestration-graphs`、`/orchestration/escalations/pending`、`/registry/pypi/packages`。本轮只验证前端错误态，未验证有数据时的表格/详情/图表。
2. **429 限流**：快速连续打开大量页面时，`/projects`、`/user-notifications/unread-count` 等顶栏/全局请求触发限流；这是验收脚本并发密度造成的环境现象，未改前端轮询策略。
3. **写操作副作用**：审批、任务触发/删除/导入、员工授权/版本、部署、API Key/价目/通知配置保存、执行器启动/安装包上传、桌面保存配置/删除历史/发送 Agent 消息等均未最终提交。
4. **桌面主进程与原生能力**：托盘菜单、窗口关闭驻留、系统文件选择器、密钥环、自动更新、真实执行器子进程和 IPC 副作用未覆盖；本轮 Electron 覆盖的是真实渲染层 + preload + 已启动主进程的导航/窗口行为。
5. **有活跃会话的桌面工作台**：审批卡、消息流、Inspector 抽屉、ConnectionPanel 浮层和文件上下文注入未用真实活跃会话覆盖。
6. **浏览器矩阵**：本轮使用 Chromium；未覆盖 Firefox/WebKit、真实触屏和系统缩放组合。

## 未修改的观察项

- 多个查询并发失败时，全局 axios toast 与页面内错误卡片可能同时出现；现有 `skipGlobalToast` 机制可逐接口静默，但批量调整需要明确哪些查询已有完整原位错误面，未在本轮全局改动。
- 收件箱搜索无命中时，分组标题仍显示后端总数；是否将计数随搜索结果收窄属于产品口径。
- 桌面历史无记录时不显示筛选条；空态是否保留筛选入口属于产品/信息架构决策。
- 执行器卡片网格在 390 宽下操作图标触控密度偏紧，但未达到溢出/裁剪缺陷，建议后续结合共享卡片组件统一调整。
- 开发模式右下角彩色悬浮球为 React Query Devtools，不是生产构建中的业务悬浮按钮。

## 证据目录

以下 `test-results/` 路径为本机验证证据（已被 `.gitignore` 排除、不入库）；干净检出中不存在属预期。

- 中台矩阵：`apps/admin-web/test-results/real-render-round3/`（results.json 与同目录 PNG）。
- 中台最终回归：`apps/admin-web/test-results/real-render-round3/final-integration/`。
- 桌面矩阵：`apps/executor-desktop/test-results/real-electron-round3/`。
- 桌面深度交互与最终 Esc：`apps/executor-desktop/test-results/real-electron-round4/`。
- 分页临时脚本和额外截图：`/tmp/acf-round3-task/`、`/tmp/acf-round3-resource/`、`/tmp/acf-round3-system/`。
