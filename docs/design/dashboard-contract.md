# 执行总览（/dashboard）· 行为契约与测试钉子清单

> 只读探查产出（未改任何源码）。用途：UI 全面重构时的「可删 / 必留 / 会连锁红」基线。

> **文档性质**：**活文档**——本文随代码更新维护；与实现冲突时以代码为准，并回头改本文（改完更新文首日期）。
> **口径提示（2026-12-04 补）**：本文写作时 i18n 还是 `src/locales/zh.ts` + `en.ts` 两个大文件，文中相关的文件路径、键数与「三处同改」说法均按当时布局。2026-12-01 的 F1 分包后，词条的事实源是 `src/locales/groups/<unit>.{zh,en}.ts`（33 组），`zh.ts`/`en.ts` 退化为 83 行 barrel，生产按路由动态装载（`RouteI18nGate`）。现行结构见 [admin-web i18n 分包](../atlas/01-apps/admin-web/README.md#i18n-分包f12026-12-01-起)。本文其余部分属设计时点记录，读时以「当时的判断」为准。

>
> **探查手段**：`codegraph explore` / `node`（CLI 1.6.4，MCP 未在本会话暴露）；源码未由 CodeGraph 返回的部分才 Read；testid/i18n/CSS 用 grep；另跑相关测试作为「钉子当前是否仍有牙」的证据。
>
> **实测基线（2026-11-30，历史）**：27 个 dashboard 相关文件 233 例通过。当时工作区有未提交的 V4 重构（`+507/−559`）。
>
> **现状校准（2026-12-04）**：V4 重构已于 2026-12-01 提交（`a1ba8ca3` 执行总览按 cx 设计系统重写信息层级；`53a1f26d` 补路由级 i18n 装载）。本清单**逐条复核后仍有效**：
>
> - 13 个 `data-testid` 断言在源码中全部存在（含 `dashboard-empty-guide-create` 这类走 `data-testid={guideCta.testId}` 动态赋值的）；
> - 31 个被引用的测试文件全部存在；
> - `dashboard-*` 前缀用例本轮实跑 **14 文件 / 93 例通过**；
> - 路由已改为 `gatedPage([...], () => import(...))`（`router.tsx:91`），不再是 `withSuspense`；下文行号属当时快照。

> **R268 口径校准（2026-12-08）**：后端 `degraded` 是「任一子查询失败」的聚合标志；只有字段本身为 `null` 才代表该字段未知。前端据此修正两处：`ApprovalQueueCard` 的未知态只看 `pendingApprovals == null`；`ActionCenterSection` 的 stuck 三项只看各自 `typeof === 'number'`，不再要求 `degraded !== true`。红/绿由 `boss-cockpit.test.tsx`、`dashboard-consistency-cross-page.test.tsx` 钉住。

路由注册：`src/router.tsx:91` → `{ path: 'dashboard', element: gatedPage(['dashboard'], () => import('./pages/DashboardPage')) }`（写作时为 `:76` 的 `withSuspense`，i18n 分包后改 `gatedPage`）；`index` 由 `RoleHomeRedirect` 决定首页（不再是默认 dashboard）。
页面根：`<div className="console-v4 dash-ux-page">`（`DashboardPage.tsx:409`），样式只 import `styles/dashboard-v2.css` + `styles/console-v4.css`（`:44-45`）。

---

## 1. 数据来源（hooks → API → 字段 → 是否真实后端契约）

| # | Hook（调用点） | 端点 | 消费字段 | 刷新语义 | 契约判定 |
|---|---|---|---|---|---|
| 1 | `useMetricsSummary(backendProjectId)` `DashboardPage.tsx:143` | `GET /metrics/summary[?projectId]` | `MetricsSummary`：`totalTasks` `todayRuns?` `totalExecutors` `onlineExecutors` `executions{total,success,failed,running}` `successRate` `avgDurationMs`（`api/metrics.ts:4-12`） | SSE `live` 时停轮询，否则 30s（`queries.ts:213-222`） | **真实契约**（类型即后端 DTO） |
| 2 | `useMetricsSummary()` `:144`（全局口径，不传 projectId） | 同 #1 | 只用 `onlineExecutors` / `totalExecutors` | 同上 | **真实契约**；未选项目时与 #1 同 queryKey → 合并为 1 路请求（`dashboard-scope-grouping` 断言） |
| 3 | `useMetricsTrend(trendDays, backendProjectId)` `:145` | `GET /metrics/trend?days=N[&projectId]` | `DailyTrend[]`：`date` `success` `failed` `timeout`（`api/metrics.ts:14-20`） | **恒定 30s**（SSE 不含 trend，`queries.ts:225-236`） | 真实契约 |
| 4 | `useMetricsTrend(7, backendProjectId)` `:146`（sparkline 复用） | 同 #3 | 同上 | 同 #3 | 真实契约；7 天档与 #3 同 key 合并，14/30 档多一路 |
| 5 | `useExecutorStats()` `:147` | `GET /metrics/executors` | `ExecutorStat[]`：`id` `appName` `address` `status` `cpuUsage` `memUsage` `runningTaskCount` `lastHeartbeat`（`api/metrics.ts:22-31`） | SSE live 停轮询，否则 30s | 真实契约；`runningTaskCount` = **已占槽位**（含 pull 取件预留），不是「在跑任务数」 |
| 6 | `useRecentFailures(backendProjectId)` `:148` | `GET /metrics/failures[?projectId]` | `RecentFailure[]`：`id` `taskId` `taskName` `errorMessage` `failureReason?` `exitCode?` `createdAt` `duration`（`api/metrics.ts:33-44`） | 恒定 30s | 真实契约（最多 10 条 → 榜单次数上限） |
| 7 | `useSchedulerMetrics()` `:149` | `GET /metrics/scheduler` | `SchedulerMetricsResponse.counters.triggerLatencyCount` / `.lastTriggerLatencyMs`、`derived.p99TriggerLatencyMs` / `.avgTriggerLatencyMs`（`api/metrics.ts:47-97`） | SSE live 停轮询，否则 30s | 真实契约 |
| 8 | `useSchedulerStats()` `:150` | `GET /tasks/scheduler/stats` | `{ healthy, activeTimers, activeCronTasks, runningTaskCount, totalScheduledTasks, uptime }`（`queries.ts:273-287`，`api/tasks.ts:1100`） | 30s | 真实契约 |
| 9 | `useExecutionsList({page:1,pageSize:8,projectId})` `:151-156` | `GET /tasks/executions/all?page=1&pageSize=8[&project]` | `{ items: TaskExecution[], total, nextCursor? }`（`TaskExecution`：`id` `taskId` `taskName` `status` `startTime?` `createdAt` `duration?` `errorMessage?` `failureReason?`，`api/tasks.ts:274+`） | 无 refetchInterval（页面只手动 retry 本路） | 真实契约 |
| 10 | `useInboxCounts()`（`ActionCenterSection.tsx:51` **与** `ApprovalQueueCard.tsx:21` 同 key 各挂一次 → 实际 1 请求） | `GET /agent/inbox/counts` | `pendingApprovals?` `stalled?` `backlogged?` `queueStall?` `degraded?` `stalledTotal?`（`api/agent.ts:314`，`AgentInboxCountsResponseDto`） | `retry:false` | 真实契约；字段 `null` = 该字段未知，**不是 0**；`degraded` 只是「任一子查询失败」的聚合标志，**不否决**已读到的数字（R268 修正：审批卡只看 `pendingApprovals == null`，stuck 只看三项各自 `typeof === 'number'`） |
| 11 | `usePendingApprovals(5)`（`ApprovalQueueCard.tsx:22`） | `GET /agent/approvals/pending?limit=5` | `items[]`：`approvalKey` `toolName` `reason?`（`api/agent.ts:301`） | `retry:false` | 真实契约；`items.length` 不得顶替 #10 的计数 |
| 12 | `useNorthStarReport()`（`NorthStarCard.tsx:164`，**仅 ADMIN 挂载**） | `GET /agent/north-star/metrics` | `NorthStarReport`（openapi 生成物：`business_confirmed` / `business_results_proxy` / `promotionEligibility` / `warnings` / `gate`） | 5min + `gcTime` 10min | 真实契约；非 admin **零请求**（`dashboard-role-cards` #3 钉死） |
| 13 | `useMetricsStream()` / `useMetricsStreamDegraded()` `:140-141` | `SSE GET /metrics/stream?ticket=…`（`hooks/useMetricsStream.ts:96-99`） | 状态 `connecting` / `live` / `reconnecting`；`degraded` 布尔；快照写 `summary` / `executors` / `scheduler` 缓存 | 浏览器原生重连 + 退避 | 真实契约（只影响状态徽章与降级提示） |

### 前端派生（非后端字段，可随重构改）
- `DashboardSummary` 影子 interface + `as unknown as` 双重 cast（`DashboardPage.tsx:158-168`）：仅为兼容跨页缓存快照，`api/metrics.ts` 已有 `MetricsSummary` → **可删**。
- `buildTrendSeries(trend, days)`（`utils/trendSeries.ts`）：按 UTC 日键补零；`failed = failed + timeout`；`rate = success/(success+failed+timeout)`，分母 0 → `null`；`undefined` → 空序列（不伪造零平线）。
- `buildSparklineData` / `recentDateKeys`（`KpiSparkline.tsx:36-66`）：UTC 日键 + 7 天补零，与后端 `toISOString().slice(0,10)` 逐字对齐。
- `FailureTopList` 聚合（`FailureTopList.tsx:39-66`）：按 `taskId` 聚合 → `failCount` 降序 → `lastFailedAt` 降序 → `topN=5`。
- `stuckCount = stalled + backlogged + queueStall`（`ActionCenterSection.tsx:65-73`）；三项各自 `typeof === 'number'` 才算已知，任一非 number → `null`（未知）；**不再要求 `degraded !== true`**（R268 修正：degraded 是聚合标志，字段 null 才是该字段未知）。
- 「在线执行器」取**全局** summary（`KpiRow.tsx:69-74`），不取项目口径。
- 失败窗口 `SUMMARY_WINDOW_DAYS = 30`（`dashboardLinks.ts:9`），深链补 `from/to`。

---

## 2. 用户可见行为（触发元素 → 行为 → 目标）

| 行为 | 触发元素（逐字） | 实际动作 | 目标 |
|---|---|---|---|
| 刷新全部 | PageHeader `extra` 内 `<Button icon={<ReloadOutlined/>}>`，文案 `dashboard.refresh`（zh「刷新」），**无 testid**（ui04 用 `getByRole('button',{name:/刷新/})` 命中） | `refetchAll()`：summary / globalSummary / trend / executors / failures / schedMetrics / schedStats / recent 共 8 路 | 无导航 |
| 时间范围切换 | 趋势面板 `Segmented`，选项 `dashboard.trend.7d`（7天）/`14d`/`30d`，默认 7 | `setTrendDays(Number(v))` → `useMetricsTrend(days, projectId)` 重取 + `buildTrendSeries` 重算 | 无导航 |
| 项目范围切换 | **不在本页**：顶栏全局项目切换器（`MainLayout` → `useProjectFilter().setProjectId`），写 URL `?project=<uuid\|default\|all>`，`replace:true` | 本页只读 `useProjectFilter()`：`backendProjectId` 变 → #1/#3/#6/#9 带 `projectId`；#5/#7/#8/#10 不带；`isScoped` 只影响 §4 的 desc 文案与徽章 | 同路由 `?project=` |
| 去工作台发起 | 行动带 `<Button type="primary" data-testid="dashboard-workbench-cta">`（`dashboard.openWorkbench`） | `nav('/workbench')` | `/workbench` |
| 去工作台（快捷入口） | 快捷区第 3 个 `Link` 按钮（同 key，**无 testid**） | `nav('/workbench')` | `/workbench` |
| 全部失败（行动带卡） | `<Link data-testid="dashboard-attention-failed" to={failedHref}>`，含 `dashboard-attention-failed-window`＝`dashboard.window.last30d` | `executionsHref('failed,timeout', 30)` → `/executions?status=failed%2Ctimeout&from=…&to=…[&project=…]` | `/executions` |
| 全部失败（失败 Top 面板头） | `<Link to={executionsHref('failed,timeout', 30)}>`，文案 `dashboard.failureTop.all` | 同上 | `/executions` |
| 全部记录 | 失败 Top 面板头 `<Link to={executionsHref()}>`，文案 `dashboard.recentFailures.all` | **刻意不带 status** → `/executions[?project=…]`（反向深链契约） | `/executions` |
| 查看详情（失败 Top 行） | `div[data-testid="failure-top-row"][role=button][tabIndex=0]`，Enter/Space（Space 先 `preventDefault`） | `nav(\`/tasks/${taskId}\`)` | `/tasks/:id` |
| 查看详情（最近执行） | `<Link data-testid="dashboard-recent-executions-detail">`，`onClick` `preventDefault` 后 `onOpenExecution` | `nav(\`/tasks/${taskId}/executions/${id}\`)`；行本身**不可点** | `/tasks/:taskId/executions/:id` |
| 执行器详情 | `div[data-testid="executor-heat-row"][role=button][tabIndex=0]`，Enter/Space | `nav(\`/executors/${id}\`)` | `/executors/:id` |
| 全部执行器 | 执行器面板头 `<Link to="/executors">`，文案 `dashboard.executors.all` | 路由跳转 | `/executors` |
| 审批入口 | `boss-approval-link` 按钮（`dashboard.cockpit.approval.openInbox`） | `nav('/inbox')` | `/inbox` |
| 卡住入口 | `<Link data-testid="dashboard-attention-stuck" to="/inbox?sections=stalled,backlogged,queueStall">` | 路由跳转（href 字面被测试全等断言） | `/inbox?...` |
| 运行中入口 | `<Link data-testid="dashboard-attention-running" to={runningHref}>` | `executionsHref('running')` → `/executions?status=running[&project=…]` | `/executions` |
| 快捷入口·任务 | `<Button data-testid="quick-tasks">`（`nav.tasks`） | `nav(buildTasksHref(projectId))` → `/tasks[?project=…]` | `/tasks` |
| 快捷入口·执行 | `<Button data-testid="quick-executions">`（`nav.executions`） | `nav(executionsHref())` → `/executions[?project=…]` | `/executions` |
| 最近执行·全部 | 面板头 `<Link to={executionsHref()}>`，文案 `palette.viewFullList`；表格 footer 同款 Link | 路由跳转 | `/executions` |
| 引导 CTA（welcome） | `data-testid="dashboard-empty-guide-create"`（`dashGuide.createFirst`，容器 `dashboard-empty-guide`） | `nav(isAdmin ? '/tasks/new' : '/workbench')` | `/tasks/new` 或 `/workbench` |
| 引导 CTA（taskCreated） | `data-testid="onboarding-guide-cta"`（`onboarding.taskCreated.cta`） | `nav(buildTasksHref(projectId))` | `/tasks?project=…` |
| 引导 CTA（firstRun） | `data-testid="onboarding-guide-cta"`（`onboarding.firstRun.cta`） | `nav(executionsHref())` | `/executions[?project=…]` |
| 关闭引导 | 快捷区内 `<Button type="text">×</Button>`，`aria-label` = `onboarding.dismiss` | `guide.dismiss()`（localStorage 信封收口，`hooks/useOnboardingGuide`） | 无导航 |
| 重试（聚合错误） | 聚合 `<Alert type="error" data-testid="dashboard-aggregate-error">` 内 `StateError`（testid `state-error`）的按钮 | `refetchAll()` | 无导航 |
| 重试（行动带未知态） | `dashboard-attention-unknown` 内 `<Button>{dashboard.attention.retry}</Button>` | `refetchAll()` | 无导航 |
| 重试（最近执行读失败） | `dashboard-recent-executions-read-failed` 内重试按钮 | `refetchRecent()` | 无导航 |

错误聚合口径：`dashboardError = [summaryError, trendError, execError, failError, schedMetricsError, schedStatsError].find(Boolean)`（`:171`）——**`recentError` 不在内**，最近执行失败只在自己的分区显示，不整页盖错误块。

---

## 3. data-testid 全量清单（77 个，逐字）

统计：**58 个被 `src/__tests__` 引用**，1 个仅 e2e 引用，18 个无任何引用（含 2 个模板表达式）。

### 3.1 页面骨架 / 页头 / 提示
`dashboard-page-canvas`✓ · `dashboard-situation-strip`（无引用） · `dashboard-aggregate-error`（无引用；但内部 `state-error`✓ 被 ui16 用） · `metrics-stream-status`✓ · `metrics-stream-degraded`（无引用） · `scope-group-project`✓ · `scope-group-global`✓ · `scope-badge-project`✓ · `scope-badge-global`✓ · `dashboard-empty-guide`✓ · `dashboard-empty-guide-create`✓ · `onboarding-guide-cta`✓（同一元素二选一）

### 3.2 KPI 行（`KpiRow` / `KpiSparkline`）
`kpi-success-rate`✓ · `kpi-today-runs`✓ · `kpi-running`✓ · `kpi-sparkline`✓ · `kpi-sparkline-empty`✓
（第 4 张「在线执行器」卡**无 testid**，靠文本 `/9 \/ 12/` 断言）

### 3.3 趋势
`dashboard-trend-unavailable`✓

### 3.4 失败 Top
`failure-top-list`✓ · `failure-top-row`✓ · `failure-top-count`✓ · `failure-top-read-failed`✓ · `failure-top-empty`✓

### 3.5 执行器热力
`executor-heat-list`（无引用） · `executor-heat-row`✓ · `executor-heat-read-failed`✓ · `executor-heat-empty`✓ · `heat-track-${label}`（无引用） · `heat-fill-${label}`✓ —— **`${label}` 取 i18n 值**：zh → `heat-fill-CPU` / `heat-fill-内存`，en → `heat-fill-CPU` / `heat-fill-Memory`（`heatBars.cpuLabel` / `heatBars.memLabel`）。

### 3.6 调度延迟
`scheduler-latency-card`✓

### 3.7 行动带（`ActionCenterSection`）
`dashboard-attention`✓ · `dashboard-workbench-cta`✓ · `dashboard-attention-failed`✓ · `dashboard-attention-failed-window`✓ · `dashboard-attention-stuck`✓ · `dashboard-attention-stuck-breakdown`✓ · `dashboard-attention-running`✓ · `dashboard-attention-unknown`✓ · `dashboard-attention-clear`✓ · `dashboard-attention-recent`（无引用） · `dashboard-attention-failure`（无引用）

### 3.8 审批卡（`ApprovalQueueCard`）
`boss-approval-card`✓ · `boss-approval-count`✓ · `boss-approval-empty`✓ · `boss-approval-unknown`✓ · `boss-approval-link`✓ · `boss-approval-stalled`✓ · `boss-approval-item`（无引用） · `boss-approval-loading`（无引用）

### 3.9 北极星（仅 ADMIN，`NorthStarCard`）
`north-star-card`✓ · `north-star-strict`✓ · `north-star-proxy`✓ · `north-star-warnings`✓ · `north-star-warning`✓ · `north-star-strict-tag`✓ · `north-star-strict-uncollected`✓ · `north-star-confirmed`✓ · `north-star-installs`✓ · `north-star-proxy-tag`✓ · `north-star-proxy-executions`✓ · `north-star-global-tag`✓ · `north-star-promotion`✓ · `north-star-promotion-tag`✓ · `north-star-promotion-detail`✓ · `north-star-promotion-reasons`✓ · `north-star-empty`✓ · `north-star-read-failed`✓ · `north-star-loading`（仅 e2e）

### 3.10 最近执行
`dashboard-recent-executions` · `-row` · `-status` · `-detail` · `-loading` · `-empty` · `-read-failed` —— **7 个全部无单测引用**（仅 `dashboard-ui04` 间接通过文本断言；e2e 未用）。

### 3.11 布局壳
`boss-cockpit`✓（`DashboardCockpitSection.tsx:62`）

---

## 4. i18n key 全量清单（125 个，逐字；**zh.ts + en.ts 全部存在，缺失 0**）

> 校验方式：正则抽取 `t('…')` / `labelKey: '…'` / 三元两分支，逐个比对 `locales/zh.ts`、`locales/en.ts` 的扁平键集（均为 `'key': 'value'` 形式）。`dashboard-positioning#9` 另有 `Object.keys(zh)==Object.keys(en)` 全量相等断言。

- **[dashboard] 71**：`dashboard.attention.allClear` `dashboard.attention.failed` `dashboard.attention.retry` `dashboard.attention.running` `dashboard.attention.stuckBreakdown` `dashboard.attention.title` `dashboard.attention.unknown` `dashboard.cockpit.approval.count` `dashboard.cockpit.approval.empty` `dashboard.cockpit.approval.noReason` `dashboard.cockpit.approval.openInbox` `dashboard.cockpit.approval.queueHint` `dashboard.cockpit.approval.queueItem` `dashboard.cockpit.approval.stalledHint` `dashboard.cockpit.approval.stalledUnknown` `dashboard.cockpit.approval.title` `dashboard.cockpit.approval.unknown` `dashboard.cockpit.approval.unknownTooltip` `dashboard.cockpit.title` `dashboard.description` `dashboard.error.title` `dashboard.executors` `dashboard.executors.all` `dashboard.failed` `dashboard.failureTop` `dashboard.failureTop.all` `dashboard.kpi.offline` `dashboard.kpi.onlineExecutors` `dashboard.kpi.running` `dashboard.kpi.scheduled` `dashboard.kpi.scheduledHint` `dashboard.kpi.todayRuns` `dashboard.monitor.userHint` `dashboard.noFailures` `dashboard.openWorkbench` `dashboard.quick.title` `dashboard.recentFailures.all` `dashboard.recentFailures.readFailed` `dashboard.refresh` `dashboard.scheduler` `dashboard.scheduler.healthy` `dashboard.scheduler.unhealthy` `dashboard.schedulerLatency` `dashboard.schedulerLatencyReadFailed` `dashboard.schedulerUnknown` `dashboard.scope.groupGlobal.desc` `dashboard.scope.groupGlobal.title` `dashboard.scope.groupProject.desc` `dashboard.scope.groupProject.title` `dashboard.stream.connecting` `dashboard.stream.degraded` `dashboard.stream.degradedTooltip` `dashboard.stream.live` `dashboard.stream.reconnecting` `dashboard.stream.tooltip` `dashboard.success` `dashboard.successRate` `dashboard.successRateHint` `dashboard.title` `dashboard.trend` `dashboard.trend.14d` `dashboard.trend.30d` `dashboard.trend.7d` `dashboard.trend.failed` `dashboard.trend.rate` `dashboard.trend.rateHint` `dashboard.trend.success` `dashboard.trend.tooltip.countUnit` `dashboard.trend.unavailable` `dashboard.unknownError` `dashboard.window.last30d`
- **[execs] 14**：`execs.action.detail` `execs.col.duration` `execs.col.startTime` `execs.col.status` `execs.col.task` `execs.empty` `execs.status.cancelled` `execs.status.failed` `execs.status.killed` `execs.status.pending` `execs.status.running` `execs.status.success` `execs.status.timeout` `execs.status.waiting`
- **[heatBars] 11**：`heatBars.cpuLabel` `heatBars.empty` `heatBars.memLabel` `heatBars.occupied` `heatBars.occupiedAria` `heatBars.occupiedTip` `heatBars.readFailed` `heatBars.rowTitle` `heatBars.status.online` `heatBars.status.busy` `heatBars.status.offline`
- **[schedLatency] 5**：`schedLatency.avg` `schedLatency.last` `schedLatency.noSamples` `schedLatency.p99.tooltip` `schedLatency.samples`
- **[onboarding] 5**：`onboarding.dismiss` `onboarding.firstRun.cta` `onboarding.firstRun.subtitle` `onboarding.taskCreated.cta` `onboarding.taskCreated.subtitle`
- **[failureTop] 4**：`failureTop.count` `failureTop.empty` `failureTop.readFailed` `failureTop.unknown`
- **[nav] 3**：`nav.executions` `nav.group.execution` `nav.tasks`
- **[projectCtx] 3**：`projectCtx.globalScope` `projectCtx.globalScope.tooltip` `projectCtx.scopedScope`
- **[dashGuide] 2**：`dashGuide.createFirst` `dashGuide.subtitle`
- **[inbox] 2**：`inbox.action.viewDetail` `inbox.empty.title`
- **[单键] 5**：`agents.stalled.label` `audit.col.result` `kpiSpark.empty` `palette.viewFullList` `taskList.lastRunAll`

> 合计 71+14+11+5+5+4+3+3+2+2+5 = **125**。

### 4.1 测试直接按 key 断言 / 按中文串断言（改名即红）
| key | zh 值（逐字） | 断言位置 |
|---|---|---|
| `nav.group.execution` | 执行中心 | `dashboard-positioning#1/#2/#9` |
| `dashboard.description` | 写目标 → 确认计划 → 审批后执行 → 每步留痕：你定义做到什么算完成，Agent 在真实桌面执行。 | 同上 |
| `dashboard.title` | 用一句话发起重复工作，Agent 自动执行并留下证据（sr-only） | `dashboard-positioning#9`（键存在性） |
| `dashboard.monitor.title` | 运行监控 | `#9`（键存在性；页面已不渲染该文案） |
| `dashboard.cockpit.title` | 执行与审批概览（sr-only，`DashboardCockpitSection:64`） | `#9` |
| `taskList.lastRunAll` / `palette.viewFullList` / `dashboard.openWorkbench` | 最近执行 / 查看完整列表 / 打开工作台 | `#9`；`#5b/#7` 用 `getByLabelText` 命中「最近执行」 |
| `dashboard.attention.title` | 现在需要处理 | `#5`、`#7`（`aria-label`） |
| `inbox.empty.title` | 当前没有待你处理的事项 | `dashboard-positioning#5c` 文案 `toContain` |
| `dashboard.window.last30d` | 近 30 天 | `dashboard-consistency#1`、`-failed-deeplink` |
| `dashboard.trend.unavailable` | 数据暂不可用 | `dashboard-consistency#5`、`dashboard-trend-tooltip` |
| `dashboard.attention.stuckBreakdown` | 卡住 {{stalled}} / 积压 {{backlogged}} / 队列停摆 {{queueStall}}，合计 {{total}} | `dashboard-consistency#4`（分别断言 卡住 2 / 积压 3 / 队列停摆 1 / 合计 6） |
| `dashboard.cockpit.approval.stalledHint` / `.stalledUnknown` | 另有卡点单 {{count}} / 卡点单数量待后端提供 | `dashboard-consistency#3` |
| `heatBars.occupied` / `.occupiedAria` | 已占 {{count}} / 已占槽位 {{count}} 个（含取件预留），不是实际在跑任务数 | `dashboard-heatbars-occupancy` ① ② |
| `heatBars.cpuLabel` / `.memLabel` | CPU / 内存 | `dashboard-ui04`（`heat-fill-CPU` / `heat-fill-内存` 选择器） |
| `failureTop.empty` / `dashboard.noFailures` / `heatBars.empty` | 近期无失败任务 / 近期无失败记录 / 暂无执行器 | `ui16` 断言**不得出现** |
| `dashboard.error.title` | 首页数据加载失败 | `ui16`（`getByText`） |
| `dashboard.attention.retry` / 全局「重试」 | 重试 | `ui16` `getByRole('button',{name:/重试/})` |
| `dashboard.refresh` | 刷新 | `dashboard-ui04` `getByRole('button',{name:/刷新/})` |
| `dashboard.kpi.todayRuns` / `.running` | 今日执行 / 运行中 | `ui09`（`findAllByText`） |
| `dashboard.trend` | 执行趋势 | `ui09`（`findByText`） |

---

## 5. 测试钉子（27 个相关文件，逐文件）

判定列：**契约** = 行为/数据/请求/可访问性必须保留；**结构** = 纯视觉/布局/实现细节，可随重构更新（但必须同步改测试）。

| 文件（行数） | 断言什么（关键行号） | 判定 |
|---|---|---|
| `boss-cockpit.test.tsx`（400） | `boss-cockpit` 存在（:300）；审批卡常驻（:301）；`boss-cost-*`/`boss-ttfv-*` **缺席**（:304-307、:351-379）；审批三态 unknown/empty/count+link→`/inbox`（:310-348）；北极星在 `boss-cockpit` 内**全页仅 1 实例**（:382-392）；`kpi-today-runs`/`kpi-running`/`kpi-success-rate`/`scope-group-*` 仍在（:394-398） | 契约（角色/三态/单实例）；「cost/ttfv 不上驾驶舱」= 产品决策 |
| `dashboard-ui04.test.tsx`（459） | sparkline ≥2 且 `.recharts-line` ≥2（:242-255）；空态 ≥2 且文案「暂无数据」≥2（:256-266）；失败 Top 聚合降序/点击跳任务/空态（:270-316）；热力条 2 行 4 填充、`heat-fill-CPU`=destructive / `heat-fill-内存`=accent、点击跳执行器（:319-352）；调度延迟 P99/平均/最近 + 无样本文案（:356-395）；空态引导 CTA→`/tasks/new`、totalTasks>0 不渲染（:399-431）；刷新四路全量 refetch（:437-459） | **混合**：聚合/跳转/空态/刷新 = 契约；sparkline 数量、内联颜色字符串、`heat-fill-*` 选择器 = 结构钉子（换图表库或改 testid 生成方式必红） |
| `dashboard-role-cards.test.tsx`（347） | admin 见审批+北极星、无 cost/ttfv（:261-275）；user 仅审批（:276-283）；**user 零发 `getNorthStar`/`getActivationStats`**（:284-296）；`user=undefined` 首帧不误渲染、不闪 403（:297-310）；审批卡 N/0/degraded（:311-344） | **契约**（角色分支 + 请求面） |
| `dashboard-positioning.test.tsx`（273） | zh/en 页头标题与四步描述（:145-162）；双角色 workbench CTA→`/workbench`（:163-178）；行动区标题/CTA/失败/运行入口/`dashboard-attention-clear` 空态（:179-221）；监视区默认可见且 `dashboard-monitor-panel/toggle/collapse` **整体缺席**（:223-233）；三列 + 最近执行 + 北极星可见（:234-247）；legacy testid 齐（:248-258）；i18n 键存在 + `Object.keys(zh)==Object.keys(en)`（:259-273） | 契约（文案/CTA/无折叠/i18n parity）；「三列同排/`isVisible`」= 结构（jsdom 恒 true，弱断言） |
| `dashboard-scope-grouping.test.tsx`（236） | 两个分区头文案（:160-168）；`scope-badge-project`/`scope-badge-global` **各恰好 1**（:169-178）；scoped 时 summary/trend/failures 带 `projectId`、executors/scheduler/schedulerStats 不带（:179-201）；在线执行器显示全局 `9 / 12`、不显示项目 `2 / 4`（:202-211）；全局徽章 tooltip 说明（:212-223）；未选项目 summary **只 1 路**（:224-236） | 契约（请求口径）+ 徽章数量（结构） |
| `dashboard-scheduler-read-failure.test.tsx`（268） | `schedulerStats` 失败→健康 Tag 显示「未知（读取失败）」+ 页内报错（:173-186）；`schedulerMetrics` 失败→「读取失败」不冒充「暂无样本」（:187-197）；控制组（:198-214）；`failError`/`execError`/`summaryError` 三路诚实性（:216-241）；`successRate=0` 真 0 不被吞（:256-268） | **契约**（读失败 ≠ 0） |
| `dashboard-consistency-cross-page.test.tsx`（266） | 「近 30 天」标注（:201-207）；`quick-tasks`→`/tasks?project=…`、`quick-executions`→`/executions?project=…`（:208-223）；审批 pending 4 + stalledTotal 7（:224-231）；stalledTotal 缺→「待后端提供」（:232-238）；stuck href 全等 `?sections=stalled,backlogged,queueStall` + breakdown 四值（:239-255）；trend 读失败占位且无 `trend-area`/`trend-line`/「0 次」（:256-265） | **契约** |
| `dashboard-failed-deeplink-multistatus.test.tsx`（347） | 失败 Top「全部失败」href 含 `status=failed,timeout`（:275-293）；「全部记录」**不带 status**（:294-306）；两者真点击导航（:307-330）；project 并存（:331-346） | **契约** |
| `dashboard-trend-zerofill.test.tsx`（108） | `buildTrendSeries`：补零长度=days（:29-43）、`undefined`→空序列（:44-47）、空数组→全零+rate null（:48-53）、升序（:54-71）、14 天档（:72-80）、`timeout` 并入 failed（:81-90）、缺 `timeout` 不产 NaN（:91-97）、rate 规则（:98-107） | **契约**（数据层纯函数） |
| `dashboard-color-tokens.ux01.test.ts`（152） | `heatColor`/`latencyColor`/`failureCountColor` 阈值与返回 token 字面（:66-98）；CSS `--color-warning` 双主题存在且 ≠`#22c55e`（:100-110）；5 个 dashboard 文件禁止 `color: 'var(--color-secondary)'`（:113-133）；`--chart-axis-text` 双档（:135-141） | **契约**（可访问性/语义色） |
| `dashboard-heatbars-occupancy.test.tsx`（106） | 不得出现「运行 N」，须「已占 N」（:77-85）；`aria-label` 含「已占槽位」且匹配 `取件预留\|预留`（:86-94）；夹带 `reservedSlots` 仍按 `runningTaskCount`（:95-105） | **契约**（语义诚实） |
| `dashboard-trend-tooltip.ux.test.tsx`（79） | `CHART_COLORS.tooltip(dark)` 三色与 `axisText` 同源（:37-51）；暗/亮面 formatter：`rate` 拼 `%`、计数拼 `dashboard.trend.tooltip.countUnit`（:52-70）；`readFailed` 显示占位不画线（:71-78） | 混合：tooltip 配色=结构；单位/读失败=契约 |
| `dashboardLinks.test.ts`（48） | `summaryWindowParams` 与 30 天窗口一致（:13-20）；深链 = `status=failed,timeout`+`from/to`+`project`（:21-34）；无 `windowDays` 不带 `from/to`（:35-42）；`buildTasksHref` 带/不带 project（:43-48） | **契约** |
| `trend-series.test.ts`（110） | `recentDateKeys` UTC 日键（:28-42）；`dailySuccessRate` 分母含 timeout、分母 0→null（:44-61）；`buildTrendSeries` 全部分支（:63-109） | **契约** |
| `failed-deeplink-invariant.test.tsx`（457） | 「卡片数 == 点进去条数」：3 条 timeout 在真实执行页渲染 3 行（:337-392）；旧 `?status=failed` 拿不到 timeout 的反证 + Dashboard 不得再产出该形态（:393-424）；`%2C` 只解一层（:425-446）；「全部记录」href 恰为 `/executions`（:447-457） | **契约** |
| `notification-bell-error-state.test.tsx`（240） | 铃只跳 `/inbox`（:184-199）；`RecentFailuresCard` 读失败/空态/重试（:200-232，直接渲染该组件，不经 DashboardPage） | **契约**（但组件已不在页面组合中，见 §8） |
| `notification-bell-failed-deeplink-multistatus.test.tsx`（308） | 铃单一入口（:230-245）；Dashboard 多值失败深链 href 字面全等/点击/无 project（:246-307） | **契约** |
| `ui09-mobile-pages.test.tsx`（520） | KPI 卡挂 `.ui09-kpi-stat` 且**恰好 3 个**、`kpi-today-runs` 内该类、`9,876,543` 原样（:316-332）；`metrics-stream-status` 存在、PageHeader 子容器含 `acf-page-header-row`、「执行趋势」+`svg.recharts-surface`>0（:333-348） | 混合：testid/大数值格式=契约；`.ui09-kpi-stat` 计数、recharts surface、`acf-page-header-row`=结构钉子 |
| `ui16-batch4-error-state.test.tsx`（249） | failError+execError → 三卡读失败、**不得**出「近期无失败任务/近期无失败记录/暂无执行器」、`state-error` 在场（:204-227）；聚合错误 + 重试 → summary 调用 2 次、错误块消失（:228-249） | **契约** |
| `onboarding-guide.test.tsx`（208） | `DashboardEmptyGuide` 适配层：welcome/taskCreated/firstRun CTA 出口、completed/dismiss 不渲染、`dashboard-empty-guide`/`dashboard-empty-guide-create`（:160-207） | **契约**（组件级；页面已用内联 CTA，共用同一 hook） |
| `motion-reduced-ux.test.tsx`（222） | `ExecutorHeatBars`/`FailureTopList` 行 `role=button`：Space 先 `preventDefault` 再导航、Enter 不额外拦截（:177-210） | **契约**（可访问性） |
| `design-audit-shard-a-stream.test.ts`（33） | `streamStatusBadge` 三态色 = `SEMANTIC_COLORS.success/warning/neutral`，三色互异（:11-31） | **契约**（源码级） |
| `design-audit-shard-a.ux.test.ts`（160） | D-P2-04：`streamStatusBadge` 函数体（按 `indexOf('export function streamStatusBadge')` + 第一个 `\n}` 切片）不得含 `#22c55e`/`#f59e0b`/`#94a3b8`，必须含三个 `SEMANTIC_COLORS.*`（:89-101） | **契约**（源码切片；改名/挪文件即红） |
| `first-paint-no-unused-vendor.test.ts`（192） | 产物级：`index.html` 无 `vendor-charts`/`recharts`/`monaco`/`GlueEditor`（:91-119）；recharts 必须存在于**非首屏** chunk（>200KB 且含 `categoricalChart`）（:136-147）；首屏 JS 总字节 < **1,950,000**（:148-186）；`vite.config.ts` 无 `vendor-charts`/`vendor-monaco` manualChunks（:188-192）。`hasBuild=false` 且非 CI → skip；CI 里缺失直接 throw（:57-66） | **契约**（性能预算；dashboard 是 recharts 消费方，页面必须保持 lazy） |
| `primary-button-contrast.ux.test.ts`（222） | 只约束 `index.css` 的 `.ant-btn-primary`/危险按钮三态与 `workbench-v2.css` 的 `.wb2-primary`（:107-221）——**无 dashboard 直接引用**；只间接决定主按钮配色 | 非本页钉子 |
| `i18n-migration-verify.test.tsx`（344） | `TARGETS` 只含 `CapabilitiesPage` / `ActivationStatsPage` / `WorkbenchPage` / `MainLayout`（:94-98）——**不扫描 dashboard**；本页中文硬编码不会在此处显形 | 非本页钉子 |
| `positioning-ux-overhaul.test.tsx`（269） | 路由注册表角色、工作台提交/命令面板/SSO 文案——**无 dashboard 断言**（:87-269） | 非本页钉子 |
| `north-star-card.test.tsx`（267） / `north-star-honest.test.tsx`（200） | 组件级：严格/代理双区、warnings 常驻、`gate_off` 未采集态、promotion reasons、读失败（`north-star-*` 全套） | **契约**（经 admin 挂载间接生效） |

---

## 6. 全局守卫（逐条检测逻辑）

| 守卫 | 检测逻辑（精确） | 对本页的硬约束 |
|---|---|---|
| `eslint.config.js` `no-restricted-syntax`（:107-124） | 仅对 `src/pages/DashboardPage.tsx`、`page-kit.tsx`、`WorkbenchPage.tsx`、`workbench/*.tsx` 生效：`Literal[value=/^#(?:[0-9a-f]{3}\|[0-9a-f]{6}\|[0-9a-f]{8})$/i]` → **error** | 页面内不得出现纯 hex 字面量；`components/dashboard/*` **不在覆盖内**（把硬编码色搬进子组件会绕过守卫——重构需自觉走 `theme.useToken()` / `SEMANTIC_COLORS`） |
| `react-refresh/only-export-components` `allowExportNames`（:62-99） | 白名单含 `streamStatusBadge`、`buildTrendData`、`shouldShowEmptyGuide` 等 | 删除 `streamStatusBadge` 导出 → `design-audit-shard-a-stream`/`.ux` 直接红；新增非组件导出 → eslint warning |
| `scripts/north-star-health.mjs` `checkDashboard`（:360-377） | 读 `DashboardPage.tsx`：必须匹配 `import NorthStarCard from '…/NorthStarCard'` 且含 `<NorthStarCard />`；读 `NorthStarCard.tsx` 必须有 `north-star-strict`/`north-star-proxy`/`warnings.map(`+`north-star-warning`；读 `north-star-card.test.tsx` 必须有「`getNorthStar` 第一参 undefined」反证锚点 | **当前已 FAIL**：页面把 `<NorthStarCard />` 移入 `DashboardCockpitSection.tsx:72`，脚本仍只读 `DashboardPage.tsx`（本会话实测：`FAIL: DashboardPage 未 import NorthStarCard; 未渲染 <NorthStarCard />`）。任何重构都要么改脚本读 `DashboardCockpitSection`，要么保持页面内直挂 |
| `apps/admin-web/scripts/i18n-key-check.mjs`（`npm run lint:i18n` → `i18n-scan --check` + key-check） | 抽取 src 中 `t()` 键集，与 `locales/zh.ts` / `en.ts` 键集求差：`missingBoth`/`missingZh`/`missingEn` 任一非空即违规 | 新增/删除 key 必须**源码 + zh + en 三处同改** |
| `dashboard-positioning#9`（:259-273） | `for key of [...]: expect(zhDict[key]).toBeTruthy(); expect(enDict[key]).toBeTruthy();` + `expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())` | 比 lint:i18n 更严：**不允许任何单边多键**（含本页不用的 `dashboard.monitor.title`） |
| `antd-deprecation-clean.test.tsx`（:532-541） | `walkTsx(src)` 全量扫 5 类弃用 prop（`Alert message=`、`Drawer width=` 等），offenders 必须为空 | 页面聚合错误必须继续 `<Alert title={…}>`；空态/卡片不得回退 `message=` |
| `first-paint-no-unused-vendor.test.ts` | 见 §5：读 `dist/index.html` 的 modulepreload/stylesheet/script；断言首屏无 charts/monaco；首屏 JS < 1,950,000 B；配置层禁 `vendor-charts` | DashboardPage 必须保持路由级 `lazy`（`router.tsx:91`：`gatedPage(['dashboard'], () => import('./pages/DashboardPage'))`——F1b 后页面 importer 内联在 `router.tsx` 路由表里，`lazy()` 由 `gatedPage` 内的 `loadPageWithUnits` 合成；语义等价于原先「页面句柄模块导出 `lazy(() => import(…))`」），recharts 不得被静态引入首屏链路 |
| `dashboard-color-tokens.ux01.test.ts`（:113-133） | 对 5 个文件逐行匹配 `/color:\s*'var\(--color-secondary\)'/`，命中即红 | 这 5 个文件的正文色只能用 `--chart-axis-text` / `--acf-color-text-secondary` |
| `design-audit-shard-a.ux.test.ts`（:89-101） | 提取 `streamStatusBadge` 函数体做负向 hex 断言 | 见上 |
| e2e `north-star-real-backend.spec.ts`（CI job `north-star-real-e2e`，`.github/workflows/ci.yml:2471/2545`） | `page.getByTestId('dashboard-monitor-toggle').click()` → `aria-expanded=true` → `north-star-card` visible | **当前必然失败**：V4 页面无折叠钩子（`dashboard-positioning#6` 反而断言三锚点缺席）。重构需一并改 e2e |
| e2e `onboarding-guide.spec.ts`（:162-190） / `boss-cockpit.spec.ts` / `legacy/e2e-ui09-mobile.spec.js`（`.ui09-kpi-stat`） | welcome 引导 CTA、`boss-approval-*`、`.ui09-kpi-stat` 可见 | 与单测同源的 testid/类名钉子 |

---

## 7. CSS 层

### 7.1 `styles/dashboard-v2.css`（116 行，仅 DashboardPage + DashboardCockpitSection 引入）
| 类 | 行 | 用处 |
|---|---|---|
| `.dash-v2-card-title` / `.dash-v2-approval-title` | 12 / 19 | 北极星、审批卡标题排版 |
| `.dash-v2-sr-only` | 26 | 页内 sr-only 兼容锚点（`dashboard.title`、`dashboard.cockpit.title`） |
| `.v4-cockpit` | 37 | 控制台纵向流容器 |
| `.v4-main-grid` / `.v4-secondary-grid` / `.v4-tail-grid` + `> .ant-col` / `> *` | 38-43 | 三套栅格的 flex 拉伸 |
| 三套栅格 `.v4-panel-body` 的 `max-height` + `overflow:auto` | 46-48 | 面板内滚动上限 |
| `.v4-band-head/-label/-link(:hover)/-recent/-clear` + `.v4-band .ant-btn-link/.ant-card*` 复位 | 51-63 | 行动带条带化（去卡片边框） |
| `.v4-northstar*` | 66-70 | 北极星紧凑横条（含 `max-height` 滚动） |
| `.v4-quick` / `.v4-quick-guide` | 73-74 | 快捷入口横排 + 引导 CTA 行 |
| `.v4-notices` | 77 | 降级/角色提示常驻位 |
| `.v4-timeline*`（`-grid/-head/-row/-cell/-detail/-status(-success\|failed\|timeout\|running\|pending\|waiting)/-state/-footer/-duration`） | 80-104 | 最近执行紧凑表格 |
| `tabular-nums` / `:focus-visible` / `prefers-reduced-motion` | 107-116 | 数字对齐、焦点环、动效降级 |

### 7.2 `styles/console-v4.css`（129 行，**dashboard 与 workbench 共用**）
| 类 | 行 | 用处 |
|---|---|---|
| `.console-v4` | 9 | 控制台壳（页面根 + `DashboardCockpitSection` 根都用） |
| `.v4-strip` | 18 | 区1 态势条（无边框大数字） |
| `.v4-kpi` / `.v4-kpi-label` / `.v4-kpi-value` / `.v4-kpi-hint` | 28-42 | KPI 单元格与其标签/数值/脚注 |
| `.v4-band` / `.v4-band-item` / `.v4-band-value` | 45-55 | 行动带外壳与数值 |
| `.v4-panel` / `.v4-panel--accent` / `.v4-panel-title` / `.v4-panel-body` | 58-68 | 面板基元（趋势/失败/执行器/延迟/快捷/最近执行全用） |
| `.v4-section-head` / `.v4-section-title` | 71-80 | 面板头（标题 + 右侧操作） |
| `.v4-msg*` / `.v4-workspace*` / `.v4-col*` / `.v4-composer` | 83-110+ | **workbench 专用**（`workbench-ux-visible-composer.test.tsx:194-231` 断言 `v4-workspace`/`v4-col`/`v4-col-scroll`）→ 整文件不可重写 |

### 7.3 `styles/acf-page-overrides.css`（419 行）中与 dashboard 相关的类
| 类 | 行 | 状态 |
|---|---|---|
| `.acf-dashboard-grid/-kpi/-actions/-status/-recent/-shortcuts` | 11-26 | **0 个 TSX 引用** → 死 CSS |
| `.dash-v2-page`, `.dash-ux-page` | 51-52 | `.dash-ux-page` 仍挂在页面根；`.dash-v2-page` 已无引用（仅选择器共存） |
| `.dash-ux-attention*`, `.dash-ux-overview`, `.dash-ux-monitor-hint`, `.dash-ux-workbench-cta`, `.dash-ux-quick*` | 60-94 | **0 个 TSX 引用** → 死 CSS |
| `.dash-v2-page/.dash-ux-page` 内 `.ant-statistic-content-value/-title`、`.ant-typography-secondary`、`.recharts-wrapper` | 96-112 | `.dash-ux-page` 部分生效 |
| `.dashboard-header/-title-group/-title/-subtitle/-actions/-kpi-grid/-content-grid` | 115-136 | **0 个 TSX 引用** → 死 CSS（`.dash-v2-page .acf-page-header` 仍在） |

### 7.4 类名是不是钉子？
只有 **`.ui09-kpi-stat`** 被断言（`ui09-mobile-pages.test.tsx:328` `querySelectorAll('.ui09-kpi-stat').length === 3`；legacy e2e 用同类名）。`workbench-ux-visible-composer` 断言的是 **workbench** 的 `v4-workspace/v4-col/v4-col-scroll`（与 dashboard 共用文件，删类即连带红）。其余 dashboard 专属类（`v4-cockpit/v4-strip/v4-band/v4-timeline/v4-quick/dash-v2-*/dash-ux-*`）在 `src/__tests__` 与 `e2e/` 中**均 0 引用** → 可自由改名/重写。

---

## 8. 结论

### 8.1 重构时可以删掉的结构
1. `DashboardPage.tsx:158-168` 的 `interface DashboardSummary` + `as unknown as` 双重 cast → 直接消费 `MetricsSummary` / `KpiSummary`。
2. `styles/acf-page-overrides.css` 中 0 引用的旧 dashboard 类：`.acf-dashboard-*`（11-26）、`.dash-ux-attention*`/`.dash-ux-overview`/`.dash-ux-monitor-hint`/`.dash-ux-workbench-cta`/`.dash-ux-quick*`（60-94）、`.dashboard-header/-title*/-subtitle/-actions/-kpi-grid/-content-grid`（115-136）、`.dash-v2-page` 专属段（51、96-136 中 half）。
3. `components/dashboard/AvgDurationCard.tsx`（63 行，**无任何 importer**）——纯死代码。
4. `layouts/ExecutiveCockpitSection.tsx`（旧折叠驾驶舱，**无任何 importer**，内含第二份 `data-testid="boss-cockpit"` 与 `dashboard-monitor-toggle/-collapse`）——死代码；删除前须同步改 e2e `north-star-real-backend.spec.ts`（见风险 2）。
5. `components/dashboard/RecentFailuresCard.tsx`（118 行）已不在页面组合中（仅 `notification-bell-error-state.test.tsx` 直接渲染）——删组件需同步迁移该测试到页面级三态断言。
6. 无引用 testid 中确属「实现细节」者：`dashboard-situation-strip`、`heat-track-${label}`、`executor-heat-list`、`dashboard-attention-recent`、`dashboard-attention-failure`、`boss-approval-item`、`boss-approval-loading`、`metrics-stream-degraded`（`dashboard-recent-executions-*` 七连建议保留，它们是最近执行表的唯一结构钩子）。
7. `dashboard-v2.css` 的 `.v4-band .ant-card*` / `.v4-northstar .ant-card*` 复位块：若重构不再用 antd Card 包审批/北极星，可随实现删除。
8. `.dash-v2-sr-only` 的两个兼容文案锚点（`dashboard.title`、`dashboard.cockpit.title`）：仅剩 `dashboard-positioning#9` 的字典键存在性校验，页面内元素可去（键保留即可）。

### 8.2 必须保留的钩子 / 文案 / 行为
- **行为（25 项）**：§2 全表——尤其是 ① 8 路 `refetchAll`；② `?project` 只影响 4 路请求；③ 全局 summary 单独取「在线执行器」；④ `failed,timeout`+30 天窗口深链，④b「全部记录」**不带 status**；⑤ 三种入口跳转（`/workbench`、`/tasks/:id`、`/tasks/:taskId/executions/:id`、`/executors/:id`、`/inbox`、`/inbox?sections=…`）；⑥ 引导三态 CTA 与 dismiss；⑦ 角色分支（非 admin 零发 north-star/activation 请求）。
- **testid（59 个）**：§3 中标 ✓ 的全部（58 个单测 + `north-star-loading` 若保留北极星）。其中 15 个是「三态/读失败」语义钩子，删任一个都会让诚实性断言失效：`failure-top-read-failed` `failure-top-empty` `recent-failures-read-failed` `recent-failures-empty` `executor-heat-read-failed` `executor-heat-empty` `dashboard-trend-unavailable` `dashboard-attention-unknown` `dashboard-attention-clear` `boss-approval-unknown` `boss-approval-empty` `boss-approval-count` `dashboard-aggregate-error`（+内部 `state-error`）`north-star-read-failed` `north-star-warnings`。
- **i18n 键（125 个）**：§4 全量；其中 §4.1 表里 **28 个 key**（20 行断言）被测试按 key 或按中文串直接断言，属「改名即红」。
- **源码钩子**：`export function streamStatusBadge`（名字 + 位于 `DashboardPage.tsx` + 使用 `SEMANTIC_COLORS.*`）；`buildTrendSeries`/`recentDateKeys`/`buildSparklineData`/`dailySuccessRate` 的导出与签名；`ui09-kpi-stat` 类名（3 个 `Statistic`，且必须仍出现在 `src/index.css` 的 `@media (max-width:768px)` 段内——`ui09-mobile-pages.test.tsx:428` 直接读源文件断言）；`acf-page-header-row`（PageHeader 内部）；`.recharts-surface` 至少在趋势区出现（换了图表库必须改 ui09）。
- **结构契约**：`<Alert title={…} data-testid="dashboard-aggregate-error">` 内含 `StateError`（`state-error` + 重试）；`boss-cockpit` 全页**唯一**；北极星只挂一次且仅 admin。

### 8.3 高风险点（会连锁失败）
1. **`north-star-health` 与 V4 挂载点漂移**：脚本要求 `DashboardPage.tsx` import+渲染 `<NorthStarCard />`，实际已移入 `DashboardCockpitSection.tsx:72` → 该检查项目前 **FAIL**。重构要么改脚本，要么在页面保留直挂（不推荐）。
2. **e2e `north-star-real-backend.spec.ts` 依赖已消失的折叠钩子**：`dashboard-monitor-toggle` / `dashboard-monitor-collapse` 只剩在无 importer 的 `layouts/ExecutiveCockpitSection.tsx` 里；CI job `north-star-real-e2e` 会超时。`dashboard-positioning#6` 恰恰断言这三个锚点**缺席**——两者直接冲突。
3. **`heat-fill-CPU` / `heat-fill-内存` 把 i18n 值嵌进 testid**：`heatBars.cpuLabel/memLabel` 改文案 → `dashboard-ui04:331-338` 的 `colorOf('CPU'|'内存')` 变红；英文环境 testid 变为 `heat-fill-Memory`。重构若改 testid 生成方式，必须同时改 ui04 与（若保留）e2e。
4. **`streamStatusBadge` 是源码切片钉子**：`design-audit-shard-a.ux.test.ts:92-94` 用 `indexOf('export function streamStatusBadge')` + 首个 `\n}` 取函数体；把函数搬到 `utils/`、改成箭头函数、或与其他函数合并 → 切片为空，两条守卫同时红（且 `eslint` allowExportNames 同时失效）。
5. **i18n 三重联动 + 全量键集相等**：`dashboard-positioning#9` 要求 `Object.keys(zh) === Object.keys(en)`；`apps/admin-web/scripts/i18n-key-check.mjs` 要求源码键 ⊂ 双语键；ui16/ui04 还按中文串断言。任何「只加 zh」「顺手删旧 key」都会红；`dashboard.monitor.title` 这类已不渲染的键**不能删**（#9 引用它）。
6. **诚实性语义（读失败 ≠ 0）遍布 8 个 hook**：`summaryError`→`—` 且不画环；`trendError`→占位不画零平线；`failError`→读失败不显示「近期无失败」；`execError`→读失败不显示「暂无执行器」；`schedMetricsError`/`schedStatsError` 分开表述；`inboxCounts` 的字段 `null`→该字段未知；`degraded` 仅为聚合标志、不否决已知数字（R268 修正）；`pendingApprovals` 计数不得被 `items.length` 顶替。任一处「优化成 0/空态」都会同时打红 `dashboard-scheduler-read-failure`、`ui16`、`dashboard-consistency`、`boss-cockpit`。
7. **`console-v4.css` 跨页共享**：`v4-workspace/v4-col/v4-col-scroll/v4-msg*` 被 workbench 断言。重写该文件会连带 `workbench-ux-visible-composer.test.tsx` 红；安全做法是新增 dashboard 专属 layer，不动 workbench 段。
8. **`ui09` 的 `.ui09-kpi-stat` 恰好 3 个**：KPI 从 4 卡改 3/5 卡、或把「在线执行器」从 `Statistic` 换写法 → 计数断言红；`9,876,543` 千分位格式也被钉；**并且 `:425-431` 直接读 `src/index.css` 断言其中含 `.ui09-kpi-stat`**——把该规则从 index.css 挪到 dashboard 专属 css 也会红。
9. **`boss-cockpit` 唯一实例**：`dashboard-role-cards`/`boss-cockpit` 都断言「全页仅一处」。若重构同时保留新壳与 `ExecutiveCockpitSection`（或渲染两份 cockpit）→ 立即红。
10. **`design-audit-shard-a-stream` 依赖源码导出**：`streamStatusBadge` 一旦不导出，该文件 import 失败整文件红（连带 `dashboard-positioning` 若引用同模块）。

### 8.4 统计
| 项 | 数量 |
|---|---|
| 页面树 testid 总数 | 77（单测引用 58 / 仅 e2e 1 / 无引用 18） |
| 必须保留 testid | **59**（58 单测 + `north-star-loading`） |
| 页面 i18n key | **125**，zh/en 全存在（缺失 0） |
| 测试按 key/中文串直接断言 | 28 个 key（20 行断言） |
| 行为契约项（§2 表） | **25** 项用户可见行为 |
| 数据源 hook→端点 | 13 条（含 SSE） |
| 相关测试文件 | 27（本会话实测 233 用例全绿） |
| 全局守卫中直接约束本页 | 9 条（eslint hex、react-refresh 白名单、north-star-health、i18n-key-check、positioning#9 parity、antd 弃用 prop、first-paint 预算、color-tokens、streamStatusBadge 切片） |
| 现存红项 | 2（north-star-health checkDashboard、e2e north-star-real-e2e 折叠钩子） |
