# admin-web 运行时数据获取与渲染审计（第二轮）

- 仓库：`/data/project/AutoCodeFlow`，分支 `develop`，HEAD `28f8f41dbc6d0cbbd1553ca246a3f920ca2b5af4`（工作区有他人未提交改动，本报告**未触碰**）
- 审计日期：2026-12-02
- 审计范围：`apps/admin-web/src` 的**运行时**数据获取与渲染——重复轮询、同资源多组件各拉一份、隐藏页仍轮询、请求瀑布、大列表重渲染、缓存失效面、React Query/SWR 使用方式与错误重试策略
- **不在范围**：首屏体积与分包（已由首轮 [web-perf.md](web-perf.md) 的 F1/F2/F3/F4/F8 覆盖，本轮不重复测量）
- 审计方式：**全程只读**。唯一写入是本文件；未修改 `src`、未跑全量测试、未写修复代码
- 验证级别：每条结论标注 **静态分析** 或 **实测**。本轮「实测」仅指两种：① 读源码时直接可判定的机械事实（如 `grep` 命中数）；② 复跑既有定向 vitest（2 个文件、14 例）得到的断言结果。**未做真实浏览器网络瀑布实测**（本机无运行中的 admin-api/登录态），凡涉及浏览器行为的结论一律标为静态+既有断言，见文末「覆盖边界声明」

**级别口径**（与仓库 AGENTS.md 4.4 一致）：本报告最高证据级别为「单测/内存替身 + 静态探查」，**不含**「真实进程内集成」「浏览器/真机」两级。

---

## 0. Top 8（按 ROI 排序）

| # | 级别 | 问题 | 量级 | 最小修法 | 证据 |
|---|---|---|---|---|---|
| R1 | **P1** | 项目筛选态 Dashboard 三张项目口径 KPI 卡在 SSE live 时**彻底停更** | scoped 用户 `/metrics/summary` 由 120 发/h 降为 **0 发/h**；成功率/今日运行/任务总数冻结（在线执行器卡与趋势图仍刷新） | scoped 时 summary 不交给 SSE 门控（1 行），或流快照同时写 scoped key | `queries.ts:41,208-212,236`；`useMetricsStream.ts:110`；`DashboardPage.tsx:192,195` |
| R2 | **P1** | 任务表单参照数据 6 路**裸 fetch**，绕开 Query 缓存，且含全量任务表分页 | 每次进表单 **7–13 发**（1000 任务 9 发、2000 任务 13 发）；切语言整套重发 | 5 路换既有 query hooks，`listAll` 换 `useAllTasksForNames()` | `useTaskFormReferenceData.ts:110-199`；`tasks.ts:510,518,535` |
| R3 | P2 | 两处裸 `setInterval` **缺隐藏页守卫**（模板页 60s、任务详情 15s） | 后台标签页各 ~60 发/h（未节流 480/240），`refetch()` 绕过 `enabled`/`staleTime` | tick 内加 `visibilityState` 守卫，5 处先例可逐字照抄 | `TaskTemplatesPage.tsx:144-149`；`TaskDetailPage.tsx:385-392` |
| R4 | P2 | backlog 视图 15s 轮询**每次重拉 ≤200 行全字段会话**，只渲染 20 行 | 每拍 1–2 发 ×100 行 ≈ 30–300 KB/15s（2–20 KB/s）；含 `contextJson/resultJson` | 行对象按 id 缓存，轮询只补新出现的 id | `AgentSessionsPage.tsx:326,361`；`backlog.ts:71-87`；`agent.ts:33-57` |
| R5 | P2 | 全站 **0 个 `React.memo`** + 列数组每渲染重建 + 轮询整表替换 | 120–160 单元格/拍/表；15s 拍 ≈ 480–640 重渲染/分钟/表 | 两处热点列数组加 `useMemo`；轮询结果浅比较后再 `setItems` | `SopsPage.tsx:682`；`ExecutionsPage.tsx:716-726`；`AgentSessionsPage.tsx:524` |
| R6 | P2 | 应用详情页 **2 级串行瀑布**（等主实体再挂子域读） | 首屏多 1 个串行往返：公网 +100–200 ms，同机房 +10–20 ms | 子域 effect 依赖从 `app` 改为 URL 的 `id` | `ApplicationDetailPage.tsx:1407,1421,330,558,873,1102` |
| R7 | P2 | 30s 轮询**锁步无抖动**（首轮 F7-d 修法 3 未落地） | 断流态 Dashboard 每 30s 同刻 6 发；多标签页 ×N | 一处 `jittered(ms,key)` 工厂替换 8 个固定值 | `queries.ts:255,278,307,820,873,886`；`DashboardPage.tsx:197-206` |
| R8 | P3 | 传输层重试与轮询**离线叠加放大** | 502/离线期间每拍 2×发：Dashboard 12 发/30s（正常 6） | 轮询请求跳过传输层重试，失败交给下一拍 | `client.ts:471-479`；`queryClient.ts:28` |

整体判断：这两轮下来**结构性问题已经很少**——没有跨组件重复轮询（首轮 F7-d 已修）、没有串行瀑布成灾、没有千行未虚拟化表格、没有 ahooks/SWR 双栈残留。本轮剩下的 8 条里只有 R1 是**功能级缺陷**（数字停更却无声），其余是「请求数与字节数的可控浪费」。

---

## R1（P1）项目筛选态 Dashboard 的 KPI 在 SSE live 时彻底停更

### 证据

三处机制单独看都正确，叠在一起产生一个空档：

1. projectId 让 summary 分成两个缓存键 —— `api/queries.ts:41`
   ```ts
   summary: (projectId?: string) =>
     projectId ? ['metrics', 'summary', projectId] : ['metrics', 'summary'],
   ```
2. summary 的轮询被 SSE 状态门控 —— `api/queries.ts:236` + `:208-212`
   ```ts
   refetchInterval: sseFallbackRefetchInterval(SSE_STATUS_KEYS.metricsStream),
   // sseFallbackRefetchInterval: 流 live ⇒ false（不轮询），断流 ⇒ 30_000
   ```
3. 但流快照**只写全局键** —— `hooks/useMetricsStream.ts:110`
   ```ts
   queryClient.setQueryData(queryKeys.metrics.summary(), snap.summary); // 无 projectId
   ```
4. scoped 时全局键被显式关掉（首轮 F7-d 修法 ①）—— `pages/DashboardPage.tsx:192,195`
   ```ts
   const { data: summary } = useMetricsSummary(backendProjectId);            // ['metrics','summary',pid]
   const { data: globalSummary } = useMetricsSummary(undefined, { enabled: !backendProjectId });
   ```

结论：**选中任意项目后**，scoped summary 既收不到推送（流写的是另一个键）、也不轮询（live ⇒ `refetchInterval: false`）、也不聚焦重取（`refetchOnWindowFocus: false`，`queryClient.ts:29`）。只有当流断线、任务写操作失效 `metrics.all`（`queries.ts:555`）、或用户手动刷新时才会重取。

**冻结面精确到卡**（`components/dashboard/KpiRow.tsx` 的数据源分工）：

- 冻结：`summary` 驱动的三张项目口径卡——成功率、今日运行、任务总数（含其派生脚注）
- 正常：第 4 张「在线执行器」走 `useExecutorStats`（全局键，SSE 直写）；sparkline 与主趋势图走 `useMetricsTrend`（恒定 30s 轮询，不经 SSE 门控）；`useRecentFailures`/`useSchedulerStats` 同为恒定 30s

于是缺陷表现成「四张卡里三张的数字不动、第四张还在跳」——比整页失效更难被当成 bug 报，这也是它至今没被发现的原因。

### 量级

- scoped 用户稳态期望刷新：`/metrics/summary?projectId=…` **120 发/h**（30s）
- 实际：**0 发/h**（流 live 期间），三张项目口径 KPI 卡冻结在进页那一帧（第 4 张与 sparkline 不受影响，见上）
- 影响面：所有使用项目切换器的用户（`useProjectFilter` 是页头常驻控件），且只在「流连上之后」开始

### 为什么现有测试全绿

`__tests__/dashboard-polling-dedup.test.tsx` 断言 scoped summary「30s 一发」，**实测通过**：

```bash
cd apps/admin-web && npx vitest run src/__tests__/dashboard-polling-dedup.test.tsx src/__tests__/queries-sse-refetch-interval.test.tsx
# → 2 files / 14 tests passed
```

原因是 jsdom 没有 `EventSource`，`createSseClient` 静默降级为 no-op，`getSSEStatus` 永远不是 `'live'`，于是测试里 `sseFallbackRefetchInterval` 恒返回 `30_000`。**测试覆盖不到「live 且 scoped」这个组合**，这正是缺陷逃逸的路径。

### 最小修法

二选一（都是一处改动）：

- **改门控**（最小、无后端依赖）：`useMetricsSummary` 里 scoped 时不走 SSE 门控
  ```ts
  refetchInterval: projectId
    ? 30_000
    : sseFallbackRefetchInterval(SSE_STATUS_KEYS.metricsStream),
  ```
- **改写入面**（更彻底）：`useMetricsStream({ projectId })` 连接同 projectId 的流，`onMessage` 同时写 `summary(projectId)`；需要后端 `/metrics/stream` 支持 `?projectId=`（当前 `hooks/useMetricsStream.ts:98` 只传固定 path）。

### 验证命令

```bash
# 单测：把「live + scoped」补成断言（现有用例只覆盖非 live）
cd apps/admin-web && npx vitest run src/__tests__/dashboard-polling-dedup.test.tsx
# 断言目标：SSE 状态注册为 live 后，useMetricsSummary(PROJECT_UUID) 的 refetchInterval !== false

# 浏览器：?project=<uuid> 打开 Dashboard，播 3 分钟
# Network 过滤 metrics/summary：应 ≥4 发且都带 projectId；当前实现为 0 发
```

---

## R2（P1）任务表单参照数据 6 路裸 fetch，绕开 Query 缓存

### 证据

`hooks/useTaskFormReferenceData.ts` 是 TanStack 推广前的老写法——`useEffect` + 5 个 `run(...)` + 1 个裸 `listAll`，**全部不经过 Query 缓存**：

```text
:115  run(executorsApi.getGroups(controller.signal), …)      → GET /executors/groups
:116  run(executorsApi.getTags(controller.signal), …)        → GET /executors/tags
:118  run(executorsApi.list(controller.signal), …)           → GET /executors（全列）
:135  run(applicationsApi.list(controller.signal)…)          → GET /applications
:154  run(projectsApi.list(), …)                             → GET /projects
:160  tasksApi.listAll({}, controller.signal)                → GET /tasks（分页拉全）
:199  }, [form, t]);                                         → 语言切换整套重发
```

`listAll` 的分页成本在 `api/tasks.ts`：页大小 `TASK_LIST_PAGE_SIZE = 100`（`:510`）、并发 `TASK_LIST_PAGE_CONCURRENCY = 3`（`:518`）、上限 `TASK_LIST_MAX_PAGES = 20`（`:535`，即 2000 条），首屏 1 发后按 3 路批量补齐。

关键点：这 5 路里有 3 路**已经存在带缓存的 Query 版本**——`useExecutorsList`（`queries.ts:816`）、`useApplicationsList`（`:471`）、`projects` 面键（`:163`），但表单页走的是裸 API 层，缓存命中率为 0。

### 量级

| 场景 | 请求数/次进入表单 |
|---|---|
| 空库 / <100 任务 | 5 + 1 = **6** |
| 300 任务 | 5 + 2 = **7** |
| 1000 任务 | 5 + 4 = **9** |
| 2000 任务 | 5 + 8 = **13** |
| >2000 任务 | `listAll` 抛错（`tasks.ts:687-690` 的 `tooManyPages`）→ 依赖下拉降级为「加载失败」toast，**不是性能问题而是可用性问题** |

叠加两条放大器：① 每次进入 `/tasks/new`（含从模板/克隆/编辑态返回）都重来一遍；② `[form, t]` 依赖让**语言切换**也整套重发。而 `groups`/`tags`/`apps`/`projects` 这类数据在一个会话内基本不变。

### 最小修法

- 5 路裸 fetch 换成既有 hooks：`useExecutorsList()`、`useApplicationsList()`、`projects.list` 键 + 新建两个 groups/tags 键（`queryKeys.executors.groups` 已存在，`queries.ts:150`；tags 需补一个）。
- `listAll({})` 换成**已有**的 `useAllTasksForNames()`（`queries.ts:539`，独立键 + `staleTime: 60_000`）。
- 若不想动结构，最小一步：只给 `listAll` 包一层 Query（键 `queryKeys.tasks.allForNames` + `staleTime: 60_000`），可立刻把「每次进表单 4–8 发」降到「每 60s 最多一次」。

### 验证命令

```bash
# 静态：确认裸调用面（应逐条被 query hooks 替换）
cd apps/admin-web/src && grep -n "executorsApi\.\|applicationsApi\.\|projectsApi\.\|tasksApi\.listAll" hooks/useTaskFormReferenceData.ts

# 浏览器：Network 清空 → 进 /tasks/new → 计数（目标 ≤2，二次进入 0–1）
# 再切一次语言，观察是否 0 新增请求（当前为整套重发）
```

---

## R3（P2）两处裸 setInterval 缺隐藏页守卫

### 证据

本仓已经从 5 个地方把「后台标签页空转打接口」修掉了（F-34 及同款），守卫形态统一为 tick 内判可见性：

| 已守卫（先例） | 形态 |
|---|---|
| `pages/AppDeploymentPage.tsx:281-283` | `if (document.visibilityState === 'visible') void fetchDeployments();` |
| `pages/AgentSessionsPage.tsx:361-364` | 同款（15s） |
| `pages/SopsPage.tsx:279-283` | 同款（15s） |
| `pages/ExecutorPackagesPage.tsx:384-388` | 同款（30s）+ ref 镜像 gate |
| `hooks/useAgentSessionDetail.ts:136-141` | 同款（15s，同时受 SSE live 门控） |

**未守卫的两处**：

```text
pages/TaskTemplatesPage.tsx:144-149    window.setInterval(refresh, 60_000)        // refresh = () => void refetch()
pages/TaskDetailPage.tsx:385-392       window.setInterval(() => void refetchExecs(), 15_000)
```

两处都是**手动 `refetch()`**，不是 TanStack 托管的 `refetchInterval`。首轮与 F-07 系列已经实测确认：`refetch()` 绕过 `enabled` 与 `staleTime`，一定会打网络（本仓自己的注释即实测记录，见 `pages/DashboardPage.tsx:234`「refetch() 绕过 enabled（实测仍打网络）」）。而 `refetchIntervalInBackground` 的暂停机制**只作用于 TanStack 自己的调度器**，管不到页面自管的 `setInterval`。

### 量级

- Chrome 对隐藏标签页的 timer 有节流（≥1 分钟一跳）：模板页 ≈ **60 发/h**、任务详情 ≈ **60 发/h**
- 未节流环境（前台窗口被遮挡但仍 visible，或部分浏览器/Electron 壳）：模板页 60 发/h、任务详情 **240 发/h**
- 值班场景常挂 3–5 个标签页（Dashboard / 执行记录 / 任务详情 / SOP），其中停下不管的那几个就是纯浪费

### 最小修法

两处各加一行，逐字照抄 `AppDeploymentPage.tsx:283` 的判据：

```ts
const timer = window.setInterval(() => {
  if (document.visibilityState !== 'visible') return; // 定时器保留，回前台下一拍恢复
  void refetch();
}, 60_000);
```

任务详情页同款（`refetchExecs()` 换成守卫后的调用）。不要改成 `refetchInterval`：该页的 15s 语义与 SSE 终态 invalidate 并存，改调度器会牵动 `useTaskExecutions` 的缓存语义，代价大于收益。

### 验证命令

```bash
# 静态：确认两处 tick 内无 visibilityState 判据
cd apps/admin-web/src && grep -n -A4 "setInterval" pages/TaskTemplatesPage.tsx pages/TaskDetailPage.tsx

# 浏览器：打开该页 → 切到别的标签页 → 3 分钟后回看 Network（0 新增）
#          再切回前台，一拍内应出现 1 发（定时器未被销毁）
```

---

## R4（P2）backlog 视图 15s 轮询重拉 ≤200 行全字段会话，只渲染 20 行

### 证据

`pages/agent-sessions/backlog.ts` 的模型是「后端只给 id 集合，行对象要自己补齐」：

```text
backlog.ts:17            LIST_PAGE_SIZE = 100            // 会话列表单页上限
backlog.ts:71-79         pages = ceil(min(probed, 200) / 100)   // ≤2 页
backlog.ts:73-84         Promise.all(Array.from({length: pages}, …agentApi.list({page, pageSize: 100})))
```

`pages/AgentSessionsPage.tsx:326` 在**每次 `load()`** 里都调用它：

```ts
const rows = await fetchBacklogRows(backlog.snapshot, kindFilter);
const projected = projectBacklogPage(rows, backlog.snapshot, page, pageSize); // 只取 20 行
```

而 `load` 同时是 15s 轮询的目标（`:361-364`），且依赖里含 `backlog.snapshot`（`:352`）——积压快照一变，`load` 身份变化，轮询重建并立即再发一轮。

行对象并不小：`api/agent.ts:33-57` 的 `AgentSession` 含 `contextJson`、`scopeJson`、`budgetJson`、`resultJson` 四个任意 JSON 列。

### 量级

- 每拍请求数：**1–2 发**（`probed > 100` 时 2 发；每发 100 行，`probed ≤ 100` 时 1 发），每 15s → **4–8 发/分钟**、240–480 发/h
- 字节数（**估算**，按行 JSON 列的实际占用；类型已有 4 个 `Record<string, unknown>` 字段，按 0.3–1.5 KB/行取区间）：每拍 **60–300 KB** ≈ **4–20 KB/s**、**14–72 MB/h**
- 真正用于渲染的只有 20 行（`projectBacklogPage` 切片），即 **≤10% 的传输被使用**
- 对照：普通 pending 视图每拍只有 1 发（`pageSize=20`）

### 最小修法

在 `fetchBacklogRows` 的调用侧加一层**行缓存**（页面内 `useRef<Map<id, AgentSession>>`）：

1. 首次仍按现逻辑拉满（≤2 发）；
2. 后续每拍先只取 `agentApi.backloggedCount()`（单发、无行体），对比 ids 集合；
3. 只有「出现了新 id」时才补拉，且补拉后写入 Map，命中即复用。

如果不想引入缓存语义，最低成本替代：轮询 tick 时若 `backlog.snapshot.ids` 与上一拍完全一致，直接 `return`（不发 `fetchBacklogRows`），把 15s 拍压成「ids 变化才拉」。

### 验证命令

```bash
# 静态：确认 load 每次都无条件重拉行对象
cd apps/admin-web/src && grep -n -B2 -A6 "fetchBacklogRows" pages/AgentSessionsPage.tsx pages/agent-sessions/backlog.ts

# 浏览器：打开 /agent/sessions?attention=backlog → 挂 5 分钟
# Network 过滤 /agent/sessions：当前每 15s 出现 1–2 发 pageSize=100（积压 >100 条即为 2 发）；目标为「仅 ids 变化时出现」
```

---

## R5（P2）全站 0 个 React.memo + 列数组每渲染重建 + 轮询整表替换

### 证据

```bash
cd apps/admin-web/src && grep -rn "React.memo\|memo(" --include=*.tsx --include=*.ts . | grep -v __tests__ | wc -l
# → 0
```

整个 admin-web 的 `src`（非测试）**没有任何 `React.memo`**。这本身不是缺陷，但和下面两条叠在**轮询页**上就是每拍一次全表重建：

1. 列数组每次渲染新建：`pages/SopsPage.tsx:682` `const sopColumns: ColumnsType<Sop> = [...]`、`pages/AgentSessionsPage.tsx:524` `const sessionColumns … = [...]`（都不是 `useMemo`；对照 `pages/ProjectsPage.tsx:484` 用了 `useMemo`）
2. 轮询整表替换：`SopsPage.tsx:247-266` 的 `load()` 每 15s `setItems(res.items)`（服务端返回全新对象数组）；`ExecutionsPage.tsx:716-726` 每渲染 `buildExecColumns(...)` 重建列，再用 `cols.orderedVisible.map(col => columns.find(...))` 做一次 O(n²) 重排

### 量级

- 单表一拍：`pageSize=20` × 6–8 列 = **120–160 单元格**；15s 拍 → **480–640 单元格重渲染/分钟/表**
- SOP + 会话 + 执行 + 执行器四张表同开时，稳态 ≤ **2.5k 单元格/分钟**
- 绝对量有界——全站 `pageSize` 上限 20（`ExecutionsPage.tsx:458`、`TaskListPage.tsx:289`），首轮 F7-c 已确认无千行未虚拟化表。**因此本条定为 P2**：真实痛点是「交互稳定」（轮询换数组会让正在阅读的行重排、把 `Expanded`/`Popconfirm` 状态挂载周期打断），不是 CPU 打满

### 最小修法

按 ROI 只做两件，不要做全站 memo 改造：

1. 两处热点列数组加 `useMemo`（`SopsPage.tsx:682`、`AgentSessionsPage.tsx:524`），依赖 `[t, …]`——避免 antd Table 每拍做列归一化与整表 column 引用比较；
2. `setItems` 前做一次**行浅比较**（id + 状态/更新时间字段），无变化则不 set：这是把「整表替换」变成「零渲染」的唯一低风险手段，插在既有 `raceGuard.isLatest(seq)` 判断之后即可。

虚拟化、`React.memo` 全站推广都**不建议**（首轮 F7-c 已论证收益不足）。

### 验证命令

```bash
# 静态：确认两处列数组无 useMemo
cd apps/admin-web/src && grep -n "const sopColumns\|const sessionColumns\|useMemo" pages/SopsPage.tsx pages/AgentSessionsPage.tsx | head

# 浏览器：React DevTools Profiler 录制 60s（SOP 页）
# 当前：每 15s 4 拍 × 整表 commit；改后：数据未变时应为 0 次 Table commit
```

---

## R6（P2）应用详情页 2 级串行瀑布

### 证据

页面主实体是手写的 `fetchApp`（不是 Query），并且在拿到它之前**整个子树不挂载**：

```text
ApplicationDetailPage.tsx:1407   if (loading) return <PageSkeleton variant="table" rows={6} … />;
ApplicationDetailPage.tsx:1421   if (notFound || !app) return <Empty … />;
```

而四个子域的读都放在这棵树之内：

```text
:330        tasksApi.list(...)                       // 任务 Tab
:558-562    applicationsApi.getVersionHistory(app.id) // 版本历史（effect deps: [app.id]）
:873-890    applicationsApi.getDeploymentEvents(app.id, p, 20, filters)
:1102-1119  applicationsApi.getReleases(app.id, p, 20)
```

也就是说：`GET /applications/:id` 返回 → `setApp` → 子树挂载 → 四路并发才开始。**而 `id` 从一开始就在 URL 里**（`useParams`），没有任何数据依赖必须等主实体。

### 量级

- 串行往返：**2 个 RTT**（1 发 + 4 并发）而非 1 个 RTT（5 并发）
- 换算：同机房/局域网 **+10–20 ms**，公网 **+100–200 ms** 首屏可交互延迟
- 逐步放大：`PageSkeleton` 在 4 路返回前还要再显示一次 skeleton 抖动（loading 态由 `loading || 子域 loading` 合成）——用户感知上像「页头出来后又空了一次」

### 最小修法

把 `:558`/`:873`/`:1102` 三处 effect 与 `:330` 的依赖从 `app.id` / `app` 改成路由 `id`（`id` 已存在且有 `enabled` 语义），并让对应子组件的 `enabled` 判据从 `!!app` 改为 `!!id`。骨架屏期间即可发起，4 路与主实体同刻并行。

### 验证命令

```bash
# 浏览器：打开 /applications/<id>，Network 按 start time 排序
# 当前：4 路子请求的 start 均晚于 /applications/<id> 的 finish
# 目标：5 条请求 start 时间落在同一批次（差值 <50ms）
```

---

## R7（P2）30s 轮询锁步无抖动（首轮 F7-d 修法 ③ 未落地）

### 证据

固定周期散落在 `api/queries.ts`，没有抖动工厂：

```text
:255 refetchInterval: 30_000   // trend
:278 refetchInterval: 30_000   // recentFailures
:307 refetchInterval: 30_000   // schedulerStats
:495 refetchInterval: 60_000   // taskStats
:820 / :873 / :886  30_000     // 执行器面
```

Dashboard 一次挂载 6 路轮询（`DashboardPage.tsx:192-206`），全部在 mount 那一刻起跳，随后永远保持相位对齐。首轮 F7-d 的方案 ③（按 queryKey 哈希抖动 30_000 + hash%5_000）当时被列为「可后续消化」，本轮复核**未落地**。

### 量级

- SSE 断流态：Dashboard 每 30s **同刻 6 发**（mount 时 10 发同刻，含非轮询的一次性读）
- 多标签页：×N（每位值班同学常开 2–3 个页面）
- 后端口径：从「6N 发/30s 平滑摊开」变成「6N 发/50ms 内的尖峰」；对单实例 admin-api 是同步队列压力的来源之一，会让 p99 出现 30s 周期性毛刺

### 最小修法

在 `api/queries.ts` 加一个纯函数工厂并替换 8 处固定值：

```ts
export function jittered(baseMs: number, key: readonly unknown[]): number {
  const s = JSON.stringify(key);
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return baseMs + (h % 5_000);
}
// 用法：refetchInterval: jittered(30_000, queryKeys.metrics.scheduler)
```

注意：SSE 门控那 3 处（`:236`/`:267`/`:289`）返回的是函数式 `refetchInterval`，抖动要在工厂内部乘上（live 仍返回 `false`），不要破坏「live 停轮询」语义。

### 验证命令

```bash
# 浏览器：断网 60s 后恢复（触发 6 路同时恢复），Network 时间轴
# 当前：6 发 start 时间差 <100ms；目标：分散到 ≥4s 窗口
```

---

## R8（P3）传输层重试与轮询的离线放大

### 证据

重试职责已被正确收敛到单层（`api/queryClient.ts:28` `retry: false` + `client.ts:461` 注释），且重试面在 F-41 已收窄为「仅暂时性故障」：

```text
api/client.ts:473   const isSafeMethod = ['get','head','options'].includes(...method);
api/client.ts:474   const isTransient = !err.response || status === 502 || status === 503 || status === 504;
api/client.ts:475-479  if (isSafeMethod && _retryCount < 1 && isTransient) { _retryCount++; await 1000ms; return _client(originalRequest); }
```

问题不在策略本身，而在**它同样作用于轮询请求**：轮询失败一次 → 1s 后必重放一次 → 这一拍的语义是「失败」，下一拍 30s 后还会再来。

### 量级

- 网关 502/504 或离线期间：每个轮询 key 每拍 **2 发**（1 次尝试 + 1 次重放）
- Dashboard 6 路轮询 → **12 发/30s**（正常 6 发）；离线 10 分钟 = **240 次失败尝试**（其中一半是注定失败的重放）
- 附带：每次失败都走一次拦截器 toast 路径，只靠 1500ms 去重窗口收敛，同一拍的 6 路会合并成 1–2 条，但每拍重复弹出

### 最小修法

给轮询类 `queryFn` 传一个「不重试」标记（复用 `skipGlobalToast` 的同款 `declare module` 机制）：

```ts
// client.ts 侧：const skipRetry = originalRequest.skipRetry === true;
//                if (isSafeMethod && !skipRetry && _retryCount < 1 && isTransient) …
// queries.ts 侧：refetchInterval 的查询统一带 skipRetry: true
```

单次用户动作（点刷新、进详情）仍保留 1 次重试——那里的重试有价值。

### 验证命令

```bash
# 浏览器：DevTools 切 Offline，播 60s
# 当前：/metrics/* 失败尝试 ≈ 每 key 4 发/60s（2 拍 × 2 发）
# 目标：每 key 2 发/60s（1 发/拍，无重放）
```

---

## 附 A：已验证不是问题（下轮不要重做）

| # | 曾被怀疑的点 | 本轮结论 | 依据 |
|---|---|---|---|
| A-1 | React Query 默认值导致重复请求 | **否决** | `api/queryClient.ts:23-33` 显式 `staleTime: 30_000` / `retry: false` / `refetchOnWindowFocus: false` |
| A-2 | TanStack 轮询在隐藏 tab 仍跑 | **否决** | `refetchIntervalInBackground` 全仓 **0 处开启**（grep 0 命中）；隐藏页暂停由默认值承担（自管 `setInterval` 的两处例外见 R3） |
| A-3 | 大列表未虚拟化 | **否决** | 首轮 F7-c 结论不变；本轮复核 `pageSize` 全站 ≤20（`ExecutionsPage.tsx:458`、`TaskListPage.tsx:289`），`ApplicationDetailPage` 已 `virtual` |
| A-4 | Dashboard 同端点双份轮询 | **已修，复核通过** | `DashboardPage.tsx:195` `enabled: !backendProjectId`、`:198-201` spark 复用主图 key；`dashboard-polling-dedup.test.tsx` 9 例实跑全绿 |
| A-5 | 同一资源被多组件各拉一份（执行器清单） | **已修** | `hooks/useExecutorNames.ts` 头注+实现：自拉路径收敛到 `useExecutorsList` 同 `queryKey`，同一时刻合并为 1 发（原 executionInfoCard/RetryChain/应用详情三页签 4 处重复） |
| A-6 | queryKey 漏参数导致翻页串数据 | **否决** | `queries.ts:69-160`：`cursor` 三态（`undefined`/`''`/串）原样进 key；`tasks.list`/`executions.list` 均带全量 params |
| A-7 | `projects.all` 前缀键静默级联刷新 | **已移除** | `queries.ts:159-161` 注释 + 键表：`projects.all` 已删，写方只失效 `list`/`members`/`candidateUsers` |
| A-8 | 写后失效面过宽（一条写失效全站） | **否决** | `invalidateExecutionData`（`queries.ts:419`）、`invalidateTaskData`（`:549`）均为精确前缀；全仓无无参 `invalidateQueries()` |
| A-9 | 重试双层叠加（Query×axios） | **否定（已单层化）** | `queryClient.ts:28` + `client.ts:471-479`；单次失败最多 2 发，不是 6 发 |
| A-10 | ahooks `useRequest` / SWR 双栈残留 | **不存在** | `package.json` 无 `ahooks`/`swr`；全仓无 `from ahooks` 导入、无 `useRequest(` 调用——12 处提及**全部落在注释**里（历史改造留痕，实测 3 处 `useRequest(` 全为注释行） |
| A-11 | `MainLayout` 的项目下拉每次路由都重拉 | **否决** | `layouts/MainLayout.tsx:277-284` 是 `useEffect(..., [])`，一次会话 1 发；但它是 `/projects` 的第三份独立来源（另两份：`useTaskFormReferenceData.ts:154`、projects 面 Query 键），归并收益已计入 R2 |
| A-12 | SSE 重连风暴 / 多 EventSource 并存 | **否决（延续首轮 F7-f）** | 统一工厂 `api/sse-client.ts`，消费方卸载 `close()`（`useMetricsStream.ts:146-152`）；本轮未见新增裸 `new EventSource` |

---

## 附 B：本轮用到的复核命令（全部只读）

```bash
# 1) 轮询面清单：TanStack 托管 vs 页面自管
cd apps/admin-web/src && grep -rn "refetchInterval" --include=*.ts --include=*.tsx . | grep -v __tests__ | wc -l   # 41 处（含注释；含测试 52）
cd apps/admin-web/src && grep -rn "setInterval" --include=*.ts --include=*.tsx . | grep -v __tests__              # 8 处生产代码

# 2) 隐藏页守卫覆盖面（应先例 5 处、缺口 2 处）
cd apps/admin-web/src && grep -rn -A3 "setInterval" pages/*.tsx hooks/*.ts | grep -c "visibilityState"

# 3) 端点 × 消费方映射（本轮自建脚本，输出「同一端点被几个文件各自请求」）
node /tmp/wra/epmap2.mjs

# 4) 页面级请求面盘点（query hooks vs 裸 api 调用）
node /tmp/wra/pagecost.mjs

# 5) 渲染面：memo 与列数组稳定性
cd apps/admin-web/src && grep -rn "React.memo\|memo(" --include=*.tsx --include=*.ts . | grep -v __tests__ | wc -l   # → 0
cd apps/admin-web/src && grep -rn "const columns =\[\|const columns = useMemo\|const sopColumns\|const sessionColumns" pages

# 6) 定向测试（2 文件 / 14 例，R1 的「测试为何绿」证据）
cd apps/admin-web && npx vitest run src/__tests__/queries-sse-refetch-interval.test.tsx src/__tests__/dashboard-polling-dedup.test.tsx
```

---

## 覆盖边界声明

- **最高验收级别：静态探查 + 既有单测复跑（14 例）**。未做真实浏览器网络瀑布、未做 React Profiler 实测、未跑全量 vitest（按任务书禁止）。
- **字节/毫秒类数字全部标了口径**：R4 的 30–300 KB/拍按 `AgentSession` 类型里的 4 个 JSON 列估算（无运行中的 admin-api 可取样，属**估算**）；R6 的 +100–200 ms 按公网 RTT 常规区间推算（**估算**）；其余请求数、单元格数均为**静态可判定**的机械计数。
- **R1 的浏览器侧未被证实**：结论由「三处机制叠加」静态推出，并用两条既有测试区分了「测试为何覆盖不到」。要在真机上闭环，需要 scoped 账号 + live 流，命令已给在 R1「验证命令」。
- **文档守卫副作用（本机口径）**：整个 `docs/audit/` 目录当前处于未跟踪状态（`git status` 显示 `?? docs/audit/`，含首轮六篇），因此 CI 的 docs 守卫看不到这批文件；但**本地**跑 `npm run test:docs` 时 `--only=orphans` 会把本文件报成孤儿（`docs/archive/audits/2026-12-01-optimization/README.md` 未入链，且该 README 不在本任务写域）。其余判据实测全绿：`check-doc-style`（结构/新鲜度/围栏语言）、`check-docs --only=links|bare-paths`。提交本批报告时需在审计 README 的「六篇报告」表补一行链接。
- 本轮**未提出任何代码修复**，也未创建分支/提交。
