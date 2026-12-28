/**
 * ARCH-26: TanStack Query 渐进引入 —— 统一缓存/重试/失效策略（第一阶段）。
 *
 * 渐进路线（本文件即路线图事实源）：
 * - 全局默认在 main.tsx 的 QueryClient（staleTime 30s / retry 2 / 关闭窗口
 *   聚焦重取）——所有新页面/改造页 hooks 自动继承，无需逐 hook 重复声明；
 * - 新页面与被改造页统一从本文件取 hooks（薄层：包 queryKey 工厂 + api 层
 *   调用，不复制业务逻辑）；
 * - FEAT-17（第二阶段全站推广）：TaskList/TaskDetail/ExecutorList/
 *   ExecutorDetail/ExecutionDetail 等高频页已迁入；低频设置类页面也已迁入
 *   useQuery（NETOPT-E P2-2：设置页 queryFn 全部接 AbortSignal，TanStack v5
 *   默认 cancelOnUnmount 生效——低频页面同样不能有"切页后 in-flight GET
 *   跑到完、失败仍弹 toast"的残留请求）。
 * - 写操作失效：写后调用 invalidateDashboardQueries / invalidateExecutionsQueries
 *   等本文件导出的失效辅助。
 *
 * queryKey 工厂（queryKeyFactory 模式）：层级常量前缀，避免散落字符串
 * 导致 invalidate 时前后缀对不上。
 */
import { useCallback, useContext } from 'react';
import { QueryClientContext, useMutation, useQuery, useQueryClient, type UseMutationResult, type UseQueryResult, type QueryClient } from '@tanstack/react-query';
import { getSSEStatus, SSE_STATUS_KEYS } from './sse-client';
import { metricsApi, type MetricsSummary, type DailyTrend, type NorthStarReport } from './metrics';
import { tasksApi, type Task, type TaskExecution, type TaskStats, type PageResult } from './tasks';
import { executorsApi, type Executor, type ExecutorExecution, type ExecutorMetrics, type ExecutorRuntimeConfig } from './executors';
import { artifactsApi, type ExecutionArtifact, type ArtifactRow, type ArtifactIndexQuery } from './artifacts';
import { type ExecutionReportPayload, executionReportsApi } from './execution-reports';
import { taskTemplatesApi, type TaskTemplate } from './task-templates';
import { applicationsApi, type Application } from './applications';
import { projectsApi, type ProjectViewRow } from './projects';
import { agentApi, type AgentInboxCountsResponse, type AgentPendingApprovalsResponse } from './agent';
import { getActivationStats, type ActivationStats } from './capability-activation';
// R8：轮询 queryFn 登记「本次 fetch 免传输层重试」；R8：轮询 query 统一 retry/meta。
import { markNoTransportRetry, pollingQueryOptions, queryClient } from './queryClient';

// ── queryKey 工厂 ────────────────────────────────────────────────────────

export const queryKeys = {
  metrics: {
    all: ['metrics'] as const,
    // P1-2：项目维度缓存键。projectId 省略（全部项目）时保持历史裸键，
    // 与 metrics/stream SSE 快照写入的全局键对齐；选中具体项目后另起子键，
    // SSE 全局快照不会覆盖项目视图缓存。
    summary: (projectId?: string) =>
      projectId ? ['metrics', 'summary', projectId] : ['metrics', 'summary'],
    trend: (days: number, projectId?: string) =>
      projectId
        ? ['metrics', 'trend', days, projectId]
        : ['metrics', 'trend', days],
    executorStats: ['metrics', 'executors'] as const,
    recentFailures: (projectId?: string) =>
      projectId ? ['metrics', 'failures', projectId] : ['metrics', 'failures'],
    scheduler: ['metrics', 'scheduler'] as const,
  },
  /**
   * R328：北极星双口径周报 —— 全局口径（不带 projectId），周级指标。
   * 刻意用独立裸键，切项目不失效、不与 projectId 维度缓存共享。
   */
  northStar: {
    report: ['north-star-report'] as const,
  },
  /** 老板驾驶舱：审批收件箱计数/摘要与成本折算态，均不带项目维度。 */
  inbox: {
    counts: ['inbox-counts'] as const,
    pendingApprovals: (limit = 5) => ['inbox-pending-approvals', limit] as const,
    /**
     * Round14-A：`pendingApprovals` 的**函数式前缀**（不含 limit）。
     *
     * 为什么必须单独存在：`pendingApprovals(limit)` 是带参键，写方（收件箱处置、
     * 部署审批页）并不知道 Dashboard 当前挂的是哪个 limit（`ApprovalQueueCard`
     * 用 5，别处可能不同），更不可能枚举。TanStack 的失效是纯前缀匹配 ⇒
     * `['inbox-pending-approvals']` 命中所有 `['inbox-pending-approvals', *]`。
     * 与 R13 修 `projects.detailAll` 是同一个坑、同一种修法。
     */
    pendingApprovalsAll: ['inbox-pending-approvals'] as const,
  },
  activation: {
    statsBrief: (from: string, to: string) =>
      ['capability-activation-stats-brief', from, to] as const,
  },
  executions: {
    all: ['executions'] as const,
    list: (params: {
      page: number;
      pageSize: number;
      status?: string;
      taskName?: string;
      executorAddress?: string;
      startTime?: string;
      endTime?: string;
      /** P1-2：所属项目过滤（"default" = 未分配 + 默认项目；省略 = 全部项目）。 */
      projectId?: string;
      /**
       * keyset 分页游标（可选）。**必须进 queryKey**：游标不同 = 不同的结果页，
       * 若把它排除在外，第 1/2/3 页会共用同一个缓存条目（翻回上一页拿到的是
       * 别的页的数据，且不会有任何报错）。
       *
       * `undefined`（OFFSET 路径）与 `''`（keyset 起点）在 queryKey 序列化里也
       * 是不同的——前者键值为 undefined，后者为空串，不会互相命中。
       */
      cursor?: string;
    }) => ['executions', 'list', params] as const,
    /** GET /tasks/:taskId/executions/:execId 单执行详情 */
    detail: (taskId: string, execId: string) =>
      ['executions', 'detail', taskId, execId] as const,
    /** GET /tasks/:taskId/executions 任务维度执行列表（分页） */
    byTask: (taskId: string, params: { page: number; pageSize: number }) =>
      ['executions', 'byTask', taskId, params] as const,
    /** GET /executors/:id/executions 执行器维度执行列表（分页） */
    byExecutor: (executorId: string, params: { page: number; pageSize: number }) =>
      ['executions', 'byExecutor', executorId, params] as const,
    /** GET /tasks/executions/:execId/artifacts 执行产物清单 */
    artifacts: (execId: string) => ['executions', 'artifacts', execId] as const,
    /** GET /tasks/:taskId/executions/:execId/report 执行报告 */
    report: (taskId: string, execId: string) =>
      ['executions', 'report', taskId, execId] as const,
    /** GET /tasks/:taskId/executions 重试链兄弟执行列表 */
    retryChain: (taskId: string) => ['executions', 'retry-chain', taskId] as const,
  },
  /** P1-3：GET /artifacts 跨执行产物索引（应用/任务维度）。 */
  artifacts: {
    index: (query: ArtifactIndexQuery) => ['artifacts', 'index', query] as const,
  },
  scheduler: {
    stats: ['scheduler', 'stats'] as const,
  },
  tasks: {
    all: ['tasks'] as const,
    list: (params: {
      page: number;
      pageSize: number;
      name?: string;
      status?: string;
      triggerType?: string;
      /** P1-2：所属项目过滤（"default" = 未分配 + 默认项目；省略 = 全部项目）。 */
      projectId?: string;
      /**
       * keyset（游标）分页令牌——**必须进 queryKey**。游标不同 = 不同的结果页，
       * 若把它排除在外，第 1/2/3 页会共用同一个缓存条目（翻回上一页拿到的是
       * 别的页的数据，且不会有任何报错）。这是 ExecutionsPage / AuditLogPage
       * 两轮已经踩过一次的同型缺陷，口径逐字对齐它们。
       *
       * `undefined`（OFFSET 路径）与 `''`（keyset 起点）在 queryKey 序列化里
       * 也是不同的值（前者键值为 undefined，后者为空串），不会互相命中，故
       * 这里不需要（也**不许**）做任何归一。
       */
      cursor?: string;
    }) => ['tasks', 'list', params] as const,
    detail: (id: string) => ['tasks', 'detail', id] as const,
    stats: (id: string) => ['tasks', 'stats', id] as const,
    /** 分页聚合后的全量任务表（DAG 布局解析用） */
    allForDag: ['tasks', 'list', 'dag-all'] as const,
    /** 分页聚合后的全量任务表（产物库名称解析用；仅 id,name 投影，独立缓存键） */
    allForNames: ['tasks', 'list', 'names-all'] as const,
  },
  applications: {
    all: ['applications'] as const,
  },
  executors: {
    all: ['executors'] as const,
    list: ['executors', 'list'] as const,
    mine: ['executors', 'mine'] as const,
    detail: (id: string) => ['executors', 'detail', id] as const,
    metrics: (id: string) => ['executors', 'metrics', id] as const,
    groups: ['executors', 'groups'] as const,
    /** GET /executors/tags 标签候选（分组/标签模式下「执行器标签」下拉）。 */
    tags: ['executors', 'tags'] as const,
    runtimeConfig: ['executors', 'runtime-config'] as const,
  },
  taskTemplates: {
    all: ['task-templates'] as const,
    list: ['task-templates', 'list'] as const,
  },
  // NETOPT-E P3-4: projects 面 queryKey 工厂收口——此前五处内联裸字符串
  // ['projects', ...]（前缀精确无 bug，属漂移风险：写方/读方各自手拼前缀）。
  // NETOPT-F P3: projects.all 已移除——它是死工厂键且是潜伏脚枪：调它会按 v5
  // 前缀语义静默级联刷新 members/candidate-users（读方/写方只用 list/members/
  // candidateUsers 三键，all 无人消费）。日后需级联刷新时显式列出三键。
  projects: {
    list: ['projects', 'list'] as const,
    members: (id: string) => ['projects', 'members', id] as const,
    /** 单个项目实体（GET /projects/:id）：详情页标题/描述。 */
    detail: (id: string) => ['projects', 'detail', id] as const,
    /**
     * Round13-A：`projects.detail` 的**函数式前缀**（不含 id）。
     *
     * 为什么必须存在：`detail(id)` 是带参键，写方（ProjectsPage 的改名/删除）
     * 并不知道详情页当前打开的是哪个 id，甚至可能没打开。TanStack 的失效是纯
     * 前缀匹配，`['projects','detail']` 恰好命中所有 `['projects','detail',*]`，
     * 而 `['projects','list']` **不是**它的前缀（第二段就不同）。
     *
     * 缺陷实证：修此键之前，「列表里改名 → 点详情」读到写前快照（标题/描述/成员数
     * 全旧），30s staleTime 内重新挂载不重取，无任何报错。见
     * `__tests__/projects-detail-cache-invalidation.test.tsx`。
     */
    detailAll: ['projects', 'detail'] as const,
    /** P1-2：项目详情统计（GET /projects/:id/summary）。 */
    summary: (id: string) => ['projects', 'summary', id] as const,
    /**
     * Round13-A：`projects.summary` 的函数式前缀（不含 id）。
     *
     * 成员增删/项目改名都会改变 summary 里的 `memberCount`/`projectName`；
     * 只失效 `detail` 不够——详情页的六个计数格读的是 summary。
     */
    summaryAll: ['projects', 'summary'] as const,
    candidateUsers: ['projects', 'candidate-users'] as const,
    /**
     * 当前用户在各项目里的角色（`GET /projects/me/roles`）。
     *
     * ## 为什么必须进工厂（D-24 hotfix，2026-11-03）
     *
     * 此前 `ExecutorDetailPage.tsx` **内联裸写** `['projects', 'me', 'roles']`，
     * 而 `ProjectsPage` 的成员变更只失效 `projects.members(id)` + `projects.list`。
     * TanStack Query 的失效是**纯前缀字符串匹配**：
     * `['projects','list']` **不**前缀匹配 `['projects','me','roles']`（第二段就不同）
     * ⇒ 成员变更后，**非 admin 用户在执行器详情页的入口可见性停在旧快照**，
     * 必须整页刷新才更新。**没有任何报错**——这类缺陷全靠人发现
     * （本仓同型已踩过两次，见 `__tests__/settings-query-key-contract.test.tsx` 头注）。
     *
     * 注意：**不要**恢复 `projects.all`（`['projects']`）来级联刷新——本仓已
     * 明确移除它（见上方 NETOPT-F P3 注释：它会静默级联刷新 members /
     * candidate-users）。正确做法是**显式列出**该失效的键，本键就是为此新增。
     */
    myRoles: ['projects', 'me', 'roles'] as const,
  },
} as const;

// ── R7：轮询抖动工厂（web-runtime-round2，P2） ────────────────────────────

/**
 * R7：30s 轮询**锁步**（lockstep）的确定性抖动工厂。
 *
 * 缺陷（审计 R7）：Dashboard 一次挂载 6 路 30s 轮询，全部在 mount 那一刻起跳，
 * 之后相位永久对齐 —— SSE 断流态每 30s 在同一个 50ms 窗口里打出 6 发，多标签页
 * ×N。后端看到的不是「6N 发/30s 平滑摊开」，而是「6N 发/50ms 的尖峰」，
 * 于是 p99 出现 30s 周期毛刺（单实例 admin-api 的同步队列压力来源之一）。
 *
 * 方案：固定值换成 `jittered(baseMs, key)` —— 用 queryKey 的确定性哈希把周期
 * 摊到 `baseMs ± 20%`（30s ⇒ 24–36s）。
 *
 * 三条硬约束（也就是为什么是纯函数而不是 `Math.random()`）：
 *  1) **确定性**：同一 key 永远同一个值。TanStack 每次渲染都重估
 *     `refetchInterval`；若返回值在两次渲染间随机，轮询周期会被反复重排，
 *     反而制造不可预测的节奏（并且会让 `vi.advanceTimersByTime` 类测试全随机）。
 *  2) **异相**：key 不同 ⇒ 相位不同，6 路自然错开（见下方 `phaseHash` 的双哈希，
 *     避免 `['executors','detail','a']` 与 `...'b'` 这种相邻 key 撞同一相位）。
 *  3) **有界**：抖动不叠乘（`sseFallbackRefetchInterval` 只在断流分支取一次本
 *     函数的返回值），单周期上限恒为 1.2×base。
 *
 * 代价（如实记录，不是副作用遗漏）：单个 key 的真实周期不再精确等于 30s，
 * 最长 36s。既有「推进 30s 断言第 2 发」的测试必须改成推进 36s（或断言区间），
 * 已在 `__tests__/queries-sse-refetch-interval.test.tsx`、
 * `dashboard-polling-dedup.test.tsx`、`dashboard-scoped-summary-live.test.tsx`、
 * `executor-detail-polling.test.tsx` 同步。
 */
export const POLLING_JITTER_RATIO = 0.2;

/** FNV-1a 32 位：短 key 的低位也够散，且与运行环境无关地稳定。 */
function fnv1a(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** murmur3 的 fmix32 终混：把上面那次乘法的结果再彻底雪崩一遍。 */
function fmix32(h: number): number {
  let x = h;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b) >>> 0;
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

/**
 * 相位散列：FNV(材料) ⊕ 乘(FNV(材料 + 盐)) 再过一遍 fmix32。
 *
 * 为什么不是单个 FNV 取模：单哈希下「只差最后一个字符」的 key（`executors/detail/e1`
 * 与 `.../e2`、`trend 7` 与 `trend 14`）差值集中在低位之外，取模后容易落到相邻
 * 相位——实测 Dashboard 那 6 路里最近两路只差 15ms，等于换个数字继续锁步。
 * 加一条独立散列再终混后，本仓 6 路实测摊到 9.3s 窗口（见
 * `__tests__/queries-polling-jitter.test.tsx` 的相位表），最小间距 298ms。
 * 盐 `acf-jitter` 固定不变——改了它就等于改了所有阶段相位，是行为变更，不是重构。
 */
function phaseHash(material: string): number {
  const a = fnv1a(material);
  const b = fnv1a(`${material}acf-jitter`);
  return fmix32((a ^ Math.imul(b, 0x9e3779b1)) >>> 0);
}

/**
 * R7：`baseMs` 的 ±20% 确定性抖动值。
 *
 * @param baseMs 基准周期（本项目用 30_000）
 * @param key    queryKey 或任意稳定字符串；同一 key 恒定，不同 key 错开相位
 */
export function jittered(baseMs: number, key: readonly unknown[] | string): number {
  const material = typeof key === 'string' ? key : JSON.stringify(key);
  // 30_000 ⇒ span 6000，取值恰为 24_000…36_000（含端点）共 12_001 个毫秒位。
  const span = Math.max(1, Math.floor(baseMs * POLLING_JITTER_RATIO));
  const buckets = span * 2 + 1;
  return baseMs - span + (phaseHash(material) % buckets);
}

// ── R8：轮询请求跳过传输层重试（web-runtime-round2，P3） ──────────────────

/**
 * R8：轮询 queryFn —— 发起前把本次 fetch 的 AbortSignal 登记进
 * `queryClient.ts` 的免重试登记表，`client.ts` 的响应拦截器据此跳过
 * 「安全方法 1s 后重试 1 次」。
 *
 * 为什么按 signal 而不是 URL / config：api 层（api/metrics.ts 等）只透传
 * signal、不透传 config；同一 URL 上并存的轮询与用户动作（Dashboard 刷新按钮
 * 触发的 refetch 与下一拍轮询同 key）也只能按「这一次 fetch」区分。详见
 * queryClient.ts 的登记表注释（含为什么登记表不住在 client.ts：34 个测试
 * `vi.mock('../api/client')` 会因 mock 工厂缺新导出而在访问时抛错）。
 *
 * 配套：轮询 query 同时 `...pollingQueryOptions()`（Query 层 retry:false +
 * meta.polling），保证将来全局 retry 被改回数值时轮询也不会被 Query 层复活。
 */
function pollingQueryFn<T>(
  run: (signal: AbortSignal) => Promise<T>,
): (context: { signal: AbortSignal }) => Promise<T> {
  return (context) => {
    markNoTransportRetry(context.signal);
    return run(context.signal);
  };
}

// ── Dashboard 汇总 hooks（ARCH-26 示范页一：DashboardPage） ───────────────

/**
 * NETOPT-E P3-3 落地（SSE 条件轮询）：「SSE live → 不轮询；断流 → 30s 兜底」
 * 的函数式 refetchInterval 工厂。
 *
 * 判定依据是 api/sse-client.ts 的连接状态注册表（流挂载时由
 * useMetricsStream / useExecutionsStream 按 statusKey 登记，'live' ≙ 连接正常）：
 *  - 流 live：推送本身就是新鲜度来源，30s 轮询是纯空转 → false 停掉；
 *  - 流断线（connecting/reconnecting）：退避重连最长 30s 一跳，期间轮询
 *    自动成为唯一新鲜度来源 → 30_000；
 *  - key 未登记（流未挂载/旧调用方/EventSource 不可用降级）：视为无流可用，
 *    返回 30_000 保持轮询——向后兼容，行为与改动前一致。
 * TanStack 在每次 hook 渲染时重估 refetchInterval，而 SSE 状态变化会经
 * useMetricsStream 等返回值触发页面重渲染，因此断线/恢复能在下一个渲染
 * 周期内生效（无需额外接线）。
 */
export function sseFallbackRefetchInterval(
  sseKey: string,
  intervalKey: readonly unknown[] = [sseKey],
): () => number | false {
  // R7：兜底周期也走抖动工厂，且**在工厂外算一次**（不放在返回的函数里）——
  // 断流态下多路共用同一 sseKey 的 hook（metrics summary/executors/scheduler）
  // 若按 sseKey 抖动，三路会拿到同一个值，等于「换了数值的锁步」。所以第二参
  // 传各自的 queryKey，让相位按缓存键散开；省略时退回 [sseKey]（旧调用方语义）。
  // live 仍返回 false：抖动只作用于兜底值，不改变「live 停轮询」语义。
  const fallback = jittered(30_000, intervalKey);
  return () => (getSSEStatus(sseKey) === 'live' ? false : fallback);
}

/**
 * 查询开关（F7-d）：Dashboard 有两组「同端点、不同 queryKey」的观测者，
 * 每组里第二路是补充视图（全局机队计数 / 与主图窗口不同的 sparkline）。
 *
 * 为什么是 `enabled` 而不是把 refetchInterval 设成 false：后者只是停轮询，
 * **首取依然会发**，同一端点照旧双发；只有 `enabled` 能真正省掉这一路请求。
 *
 * 为什么**不**单独声明一个具名接口：`scripts/check-web-type-drift.mjs` 与
 * `check-web-type-field-drift.mjs` 把「新增手写类型」当棘轮（只减不增），
 * 而这个形状不是后端契约、只是 TanStack `enabled` 的透传壳 —— 具名会平白
 * 消耗棘轮额度。内联在参数上同样可读，且不引入需要登记的类型面。
 */

/** GET /metrics/summary —— Dashboard KPI 四卡数据源。projectId 省略 = 全部项目。 */
export function useMetricsSummary(
  projectId?: string,
  options?: { enabled?: boolean },
): UseQueryResult<MetricsSummary> {
  return useQuery({
    queryKey: queryKeys.metrics.summary(projectId),
    // NETOPT-E P3-3: SSE 断流且无写操作时 KPI 停在最后一帧——metrics/stream
    // 的 summary 快照与 useMetricsStream 共享缓存，live 时推送即新鲜度来源，
    // 断流时 30s 轮询兜底（与"断线退化为自身请求节奏"的注释对齐）。
    //
    // R1（web-runtime-round2，P1）：**scoped summary 不交给 SSE 门控**。
    // 选 A（改门控）而不是 B（流同写 scoped key）的理由：
    //  - metrics/stream 的快照只写全局裸键 `queryKeys.metrics.summary()`
    //    （useMetricsStream.onMessage 没有 projectId 维度），scoped 键
    //    `['metrics','summary',pid]` 收不到任何推送；若再套
    //    sseFallbackRefetchInterval，流一 live 就 `refetchInterval: false`
    //    ⇒ 成功率/今日运行/任务总数三张项目口径卡永久冻结（第 4 张执行器卡
    //    与 sparkline 走别的键，照常在跳，缺陷因此长期无声）。
    //  - B 需要后端 `/metrics/stream` 支持 `?projectId=`（当前只传固定 path），
    //    属改 SSE 协议；且同一条流若同时写全局+scoped 两个键，会在 projectId
    //    切换/快照滞后时出现双写抖动与「两个键谁更新」的歧义。
    // 所以 scoped 恒走 30s 轮询（≥ 审计要求的 30s 下限）；未筛选路径保持
    // 原 SSE 门控，行为逐字不变（live 停轮询、断流 30s 兜底）。
    //
    // R7（web-runtime-round2）：两条分支的周期都换成 jittered —— scoped 与
    // 断流兜底不再与其它 5 路锁步（scoped 用 scoped key，兜底用裸键，相位各自独立）。
    refetchInterval: projectId
      ? jittered(30_000, queryKeys.metrics.summary(projectId))
      : sseFallbackRefetchInterval(SSE_STATUS_KEYS.metricsStream, queryKeys.metrics.summary()),
    ...pollingQueryOptions(), // R8：轮询失败不重放（下一拍再来）
    queryFn: pollingQueryFn((signal) => metricsApi.getSummary({ projectId }, signal)),
    enabled: options?.enabled ?? true,
  });
}

/** GET /metrics/trend?days=N —— 趋势图/sparkline 共用（同 key 合并请求）。projectId 省略 = 全部项目。 */
export function useMetricsTrend(
  days: number,
  projectId?: string,
  options?: { enabled?: boolean },
): UseQueryResult<DailyTrend[]> {
  return useQuery({
    queryKey: queryKeys.metrics.trend(days, projectId),
    // 趋势窗为历史统计，30s 全局 staleTime 之上再加 60s GC 防切换页签丢失
    gcTime: 60_000,
    // 恒定轮询：metrics/stream 快照只含 summary/executors/scheduler，
    // **不含** trend——流 live 与否都与本查询无关，轮询是唯一新鲜度来源，
    // 不能按 SSE 状态停（此前"SSE 断流兜底"的注释是错的，此处如实更正）。
    // R7：周期走 jittered（按 trend+days+projectId 散相），与 summary 等 5 路错开。
    refetchInterval: jittered(30_000, queryKeys.metrics.trend(days, projectId)),
    ...pollingQueryOptions(), // R8
    queryFn: pollingQueryFn((signal) => metricsApi.getDailyTrend(days, { projectId }, signal)),
    enabled: options?.enabled ?? true,
  });
}

/** GET /metrics/executors —— 执行器资源热力条数据源。 */
export function useExecutorStats() {
  return useQuery({
    queryKey: queryKeys.metrics.executorStats,
    // NETOPT-DEBT: metrics/stream 的 executors 快照实时覆盖（useMetricsStream
    // setQueryData 同 key）——live 停轮询，断流 30s 兜底。
    // R7：兜底值走 jittered，且按本查询的 key（而非共享的 sseKey）散相。
    refetchInterval: sseFallbackRefetchInterval(
      SSE_STATUS_KEYS.metricsStream,
      queryKeys.metrics.executorStats,
    ),
    ...pollingQueryOptions(), // R8
    queryFn: pollingQueryFn((signal) => metricsApi.getExecutorStats(signal)),
  });
}

/** GET /metrics/failures —— 失败 Top 榜 + 最近失败两卡共用。projectId 省略 = 全部项目。 */
export function useRecentFailures(projectId?: string) {
  return useQuery({
    queryKey: queryKeys.metrics.recentFailures(projectId),
    // 恒定轮询：metrics/stream 快照不含 failures（同 useMetricsTrend），
    // 轮询是唯一新鲜度来源，不能按 SSE 状态停（原"SSE 断流兜底"注释更正）。
    // R7：按 failures+projectId 散相。
    refetchInterval: jittered(30_000, queryKeys.metrics.recentFailures(projectId)),
    ...pollingQueryOptions(), // R8
    queryFn: pollingQueryFn((signal) => metricsApi.getRecentFailures({ projectId }, signal)),
  });
}

/** GET /metrics/scheduler —— 调度延迟卡数据源。 */
export function useSchedulerMetrics() {
  return useQuery({
    queryKey: queryKeys.metrics.scheduler,
    // NETOPT-DEBT: metrics/stream 的 scheduler 快照实时覆盖——live 停轮询，
    // 断流 30s 兜底。
    // R7：兜底值按 scheduler 键散相（与 summary/executors 不同相位）。
    refetchInterval: sseFallbackRefetchInterval(
      SSE_STATUS_KEYS.metricsStream,
      queryKeys.metrics.scheduler,
    ),
    ...pollingQueryOptions(), // R8
    queryFn: pollingQueryFn((signal) => metricsApi.getSchedulerMetrics(signal)),
  });
}

/** GET /tasks/scheduler/stats —— 页头调度器健康 Tag（TaskDetailPage 状态行
 * 同源；30s 轮询语义由 refetchInterval 承担）。 */
export function useSchedulerStats() {
  return useQuery({
    queryKey: queryKeys.scheduler.stats,
    queryFn: pollingQueryFn(
      (signal) =>
        tasksApi.schedulerStats(signal) as Promise<{
          healthy: boolean;
          activeTimers: number;
          activeCronTasks: number;
          runningTaskCount: number;
          totalScheduledTasks: number;
          uptime: number;
        }>,
    ),
    // R7：页头调度器健康 Tag 也是 30s 轮询，按 scheduler.stats 散相（Dashboard 同屏）。
    refetchInterval: jittered(30_000, queryKeys.scheduler.stats),
    ...pollingQueryOptions(), // R8
  });
}

/**
 * R328：GET /agent/north-star/metrics —— 北极星双口径周报。
 *
 * 全局口径：queryKey 不带 projectId，切项目不重取、数值不变；周级指标无需
 * 跟随 Dashboard 其它 30s 轮询，5 分钟兜底刷新（默认 staleTime 30s 继承
 * 全局 QueryClient）。signal 透传给 apiClient，卸载时取消 in-flight 请求。
 */
export function useNorthStarReport(): UseQueryResult<NorthStarReport> {
  return useQuery({
    queryKey: queryKeys.northStar.report,
    // R8（C2 补漏）：本 hook 是 5min 轮询，必须走免传输层重试通道——否则 502
    // 期间每拍 2 发（1 次尝试 + 1 次注定再失败的 1s 重放）。与其余 11 个轮询
    // hook 同款形态（pollingQueryOptions + pollingQueryFn），不自创第三套。
    ...pollingQueryOptions(),
    queryFn: pollingQueryFn((signal) => metricsApi.getNorthStar(undefined, signal)),
    refetchInterval: 5 * 60_000,
    gcTime: 10 * 60_000,
  });
}

/** 成本卡的近 30 天窗口：与 ActivationStatsPage 的 DEFAULT_DAYS=30 同口径。 */
function activationStatsBriefWindow(): { from: string; to: string } {
  const to = new Date();
  to.setHours(23, 59, 59, 999);
  const from = new Date(to);
  from.setDate(from.getDate() - 29);
  from.setHours(0, 0, 0, 0);
  return { from: from.toISOString(), to: to.toISOString() };
}

/**
 * 老板驾驶舱：待审批计数。单字段 null / degraded 都是「未知」，不是 0——
 * hook 只负责如实透传契约，三态判定留给卡片（避免薄层误吞语义）。
 */
export function useInboxCounts(): UseQueryResult<AgentInboxCountsResponse> {
  return useQuery({
    queryKey: queryKeys.inbox.counts,
    queryFn: ({ signal }) => agentApi.inboxCounts(signal),
    retry: false,
  });
}

/** 最久等待的几张待审批单摘要（只取 items，不拿它替代独立计数）。 */
export function usePendingApprovals(limit = 5): UseQueryResult<AgentPendingApprovalsResponse> {
  return useQuery({
    queryKey: queryKeys.inbox.pendingApprovals(limit),
    queryFn: ({ signal }) => agentApi.listPendingApprovals(limit, signal),
    retry: false,
  });
}

/** 成本诚实标缺数据源：近 30 天 stats，金额不可得时由卡片显式标缺。 */
export function useActivationStatsBrief(): UseQueryResult<ActivationStats> {
  const { from, to } = activationStatsBriefWindow();
  return useQuery({
    queryKey: queryKeys.activation.statsBrief(from, to),
    queryFn: () => getActivationStats(from, to),
    retry: false,
    gcTime: 10 * 60_000,
  });
}

// ── 执行记录列表 hook（ARCH-26 示范页二：ExecutionsPage） ────────────────

/**
 * GET /tasks/executions/all 全局执行列表（分页 + 筛选参数进 queryKey）。
 *
 * `cursor` 三态（见 `tasksApi.allExecutions` 的注释）：`undefined` = 不带该参数
 * （后端走原 OFFSET 路径，响应不含 nextCursor）；`''` = keyset 起点；非空串 =
 * 上一页返回的不透明游标原样回传。这里**原样透传，不做任何归一化**——
 * `cursor ?? ''` 之类会把「不带游标」变成「带空游标」，正好破坏零风险的默认路径。
 *
 * `options.refetchInterval`（F-17，UIAUDIT P3-10）：ExecutionsPage 传
 * `sseFallbackRefetchInterval(SSE_STATUS_KEYS.executionsStream)`——SSE live 时
 * 停轮询（终态事件 invalidate 即新鲜度来源），断线恢复 30s 兜底轮询。此前
 * 页面自管 setInterval + 手动 refetch：手动刷新**不受 staleTime 节流**，SSE
 * live 期间也每 15s 空打一发全量列表请求。
 *
 * 「是否轮询」的判定见函数体（R4/task-22）：按**生效值**判，而不是按调用方
 * 有没有显式传参——全局/按 key 默认的轮询同样登记免传输层重试。
 */
export function useExecutionsList(
  params: {
    page: number;
    pageSize: number;
    status?: string;
    taskName?: string;
    executorAddress?: string;
    startTime?: string;
    endTime?: string;
    /** P1-2：所属项目过滤（"default" = 未分配 + 默认项目；省略 = 全部项目）。 */
    projectId?: string;
    /** P2-2：任务运行时等值过滤（tasks.runtime；python/node/shell）。 */
    runtime?: string;
    /** P2-2：执行行触发方式精确匹配（task_executions.triggerType，自由 varchar）。 */
    triggerType?: string;
    /** keyset 分页游标（不透明）。缺省 = 走 OFFSET 路径（现有行为，响应无 nextCursor）。 */
    cursor?: string;
  },
  options?: {
    /** 透传 TanStack refetchInterval（函数式判定随 SSE 状态重估）。 */
    refetchInterval?: number | false | (() => number | false);
  },
): UseQueryResult<{ items: TaskExecution[]; total: number; nextCursor?: string | null }> {
  // R8（C2 补漏）：ExecutionsPage 传的是断流 30s 兜底周期 ⇒ 这是**轮询**查询，
  // 必须走免传输层重试通道，否则 502 期间每拍 2 发。
  //
  // R4（task-22）：判据不再只看「调用方有没有显式传 `refetchInterval`」。旧写法
  // `options?.refetchInterval !== undefined` 把「本 hook 是否轮询」这个事实**寄生
  // 在调用方的书写习惯上**：任何人给 QueryClient 配上 `defaultOptions.queries
  // .refetchInterval`（或 `setQueryDefaults(['executions'], …)`）让本 hook 走全局
  // 默认轮询时，它照样每拍 2 发，而代码里没有任何地方会报错——隐式契约。
  //
  // 顺带修掉的**同一处**第二个缺陷：旧代码无条件写 `refetchInterval: options?
  // .refetchInterval`。`defaultQueryOptions()` 的合并是
  // `{...defaultOptions.queries, ...getQueryDefaults(key), ...options}`（query-core
  // 5.107 queryClient.js），**显式的 undefined 键也会覆盖默认值** ⇒ 这一行把全局
  // /按 key 默认的轮询周期静默清成 undefined。所以「全局默认轮询」这个场景在本
  // hook 上此前根本不成立，判据再准也没用——两处必须一起改，否则判据（轮询）与
  // TanStack 实际行为（不轮询）会打架。
  //
  // 现在的判据 = **TanStack 实际会用的那个值**，按优先级逐层回退：
  //   调用方显式 options → setQueryDefaults 命中项 → QueryClient 全局默认。
  // 与 `defaultQueryOptions()` 的合并顺序同源，所以「这里判成轮询」≙「TanStack
  // 真的会排程轮询」。三态语义不变：`false` = 调用方明确要一次性读面 ⇒ 不登记、
  // 保留 1 次重试；`undefined`（且无默认）= 同样是一次性读面 ⇒ 不登记。
  const queryClient = useQueryClient();
  const refetchInterval = options?.refetchInterval;
  const effectiveRefetchInterval =
    refetchInterval ??
    queryClient.getQueryDefaults(queryKeys.executions.list(params)).refetchInterval ??
    queryClient.getDefaultOptions().queries?.refetchInterval;
  const polling =
    effectiveRefetchInterval !== undefined && effectiveRefetchInterval !== false;
  return useQuery({
    queryKey: queryKeys.executions.list(params),
    ...(polling ? pollingQueryOptions() : null),
    queryFn: polling
      ? pollingQueryFn((signal) => tasksApi.allExecutions(params, signal))
      : ({ signal }) => tasksApi.allExecutions(params, signal),
    // 只在调用方**显式**给值时写这个键：写 `undefined` 会覆盖掉全局/按 key 默认。
    ...(refetchInterval === undefined ? null : { refetchInterval }),
    // 列表页用户主动翻页/筛选，参数变化即视为新数据——全局 staleTime 足够
  });
}

// ── 写操作失效辅助（写后调用，示范页内消费） ─────────────────────────────

/** 写操作（kill/trigger 等）后失效执行列表 + Dashboard 汇总面。 */
export async function invalidateExecutionData(client: QueryClient): Promise<void> {
  await client.invalidateQueries({ queryKey: queryKeys.executions.all });
  await client.invalidateQueries({ queryKey: queryKeys.metrics.all });
}

// ── FEAT-17：全站推广 hooks（第二阶段：高频页逐页迁入） ─────────────────

// 任务列表/详情面 ─────────────────────────────────────────────────────────

/** GET /tasks 任务列表（分页 + 筛选参数进 queryKey）。 */
export function useTasksList(params: {
  page: number;
  pageSize: number;
  /**
   * 通用关键字检索（name OR description）——任务列表页搜索框用这个。
   *
   * 与 `name` 的分工：`name` 是**只搜任务名**的向后兼容通道（CLI/MCP 在用），
   * `q` 才是搜索框占位符「搜索任务名、描述」承诺的语义。此前搜索框错发了
   * `name`，于是按描述搜索恒为空且不报错。
   */
  q?: string;
  /** 只按任务名模糊匹配（向后兼容通道，勿用于搜索框）。 */
  name?: string;
  status?: string;
  triggerType?: string;
  /** P2-18：最近一次执行结果筛选（lastStatus），透传 GET /tasks 查询参数。 */
  lastStatus?: string;
  /** P1-2：所属项目过滤（"default" = 未分配 + 默认项目；省略 = 全部项目）。 */
  projectId?: string;
  /**
   * keyset（游标）分页令牌——**三态原样透传，不在这里归一**。
   *
   *   · `undefined` → 参数对象里没有这个键，`tasksApi.list` 的
   *     `taskListRequestConfig` 再把键构造掉 → 请求里没有 cursor（OFFSET
   *     路径，现有行为不变）；
   *   · `''` → keyset 起点；
   *   · 非空串 → keyset 中途页。
   *
   * 调用方（TaskListPage）用"三元里展开 `{}` 或 `{ cursor }`"的写法把它传进
   * 来，语义与箭头函数里 `if (cursor)` 归一完全不同——见 ExecutionsPage 的
   * `...(activeCursor === undefined ? {} : { cursor: activeCursor })`。
   */
  cursor?: string;
}): UseQueryResult<PageResult<Task>> {
  return useQuery({
    // cursor 已在 queryKeys.tasks.list 的 params 形状里 → 自动进缓存键。
    queryKey: queryKeys.tasks.list(params),
    queryFn: ({ signal }) => tasksApi.list(params, signal),
  });
}

/** GET /applications 全量应用（下拉选项 / 名称解析用；后端返回裸数组）。 */
export function useApplicationsList(): UseQueryResult<Application[]> {
  return useQuery({
    queryKey: queryKeys.applications.all,
    queryFn: ({ signal }) => applicationsApi.list(signal),
  });
}

/**
 * GET /projects 全量项目候选（任务表单「归属项目」下拉等读面）。
 *
 * 与 ProjectsPage 的分页查询共用 `queryKeys.projects.list` **前缀**：
 * 该页的成员/改名/删除写后 `invalidateQueries({ queryKey: queryKeys.projects.list })`
 * 会按前缀同时刷新本键（本键是 `['projects','list']` 本身，分页键是其子键），
 * 无需为下拉另造一套失效路径。staleTime 5 分钟：项目是低频变更的配置数据，
 * 与 `useExecutorGroups` 同档；写后失效优先于时间窗口，改名仍即时可见。
 */
export function useProjectsList(): UseQueryResult<ProjectViewRow[]> {
  return useQuery({
    queryKey: queryKeys.projects.list,
    queryFn: ({ signal }) => projectsApi.list(signal),
    staleTime: 5 * 60_000,
  });
}

/** GET /tasks/:id 任务详情（详情页主数据源）。 */
export function useTaskDetail(id: string | undefined): UseQueryResult<Task> {
  return useQuery({
    queryKey: queryKeys.tasks.detail(id ?? ''),
    queryFn: ({ signal }) => tasksApi.get(id!, signal),
    enabled: !!id,
  });
}

/** GET /tasks/:id/stats 任务统计卡（TaskDetailPage 60s 轮询语义由
 * refetchInterval 承担，SSE/写后 invalidate 优先）。形状 = TaskStats
 * （FIX-5.1 统计口径收口：successRate/succeeded/failed 全量口径）。 */
export function useTaskStats(id: string | undefined): UseQueryResult<TaskStats> {
  return useQuery({
    queryKey: queryKeys.tasks.stats(id ?? ''),
    // R8（C2 补漏）：60s 轮询 ⇒ 免传输层重试（与其余 11 个轮询 hook 同款）。
    ...pollingQueryOptions(),
    queryFn: pollingQueryFn((signal) => tasksApi.stats(id!, signal)),
    enabled: !!id,
    refetchInterval: 60_000,
  });
}

/** GET /tasks/:id/executions 任务维度执行列表（分页进 queryKey）。 */
export function useTaskExecutions(
  taskId: string | undefined,
  params: { page: number; pageSize: number },
): UseQueryResult<PageResult<TaskExecution>> {
  return useQuery({
    queryKey: queryKeys.executions.byTask(taskId ?? '', params),
    queryFn: ({ signal }) => tasksApi.executions(taskId!, params, signal),
    enabled: !!taskId,
  });
}

/** 分页拉取全量任务表（TaskDependencyGraph 布局解析）。
 * 与分页列表共用 ['tasks','list'] 前缀——任务写操作 invalidate tasks.all
 * 时 DAG 缓存一并失效；每页不超过后端 PaginationDto 的 100 上限。
 *
 * PERF-02（本轮体验审查）：必须显式带上 `dependencies`。listAll 的默认投影
 * 是 `?fields=id,name`，而 DAG 的边集**只**来自 `t.dependencies`
 * （dag-layout.ts:58，undefined 即 continue）——用默认投影会让边集恒空，
 * 页面永远显示「该任务没有依赖其他任务」，「触发整条链」退化为单任务。
 * 这是 F-10 性能修复引入的静默功能损坏，故在此显式声明所需列。
 */
export function useAllTasksForDag(): UseQueryResult<PageResult<Task>> {
  return useQuery({
    queryKey: queryKeys.tasks.allForDag,
    queryFn: ({ signal }) =>
      tasksApi.listAll({ fields: 'id,name,dependencies' }, signal),
    staleTime: 60_000,
  });
}

/**
 * 分页拉取全量任务表（产物库任务名 / 筛选下拉解析）。
 * 与 DAG 同走共享 `tasksApi.listAll`，但只取 `id,name` 投影并用独立缓存键，
 * 避免与 DAG 的 `dependencies` 投影互相串味。
 *
 * listAll 每页不超过后端 PaginationDto 的 100 上限；超过 TASK_LIST_MAX_PAGES
 * （20 页 = 2000 任务）时抛错而非静默截断。消费方在 data 缺席时回退显示
 * taskId，不制造新的崩溃面。
 */
export function useAllTasksForNames(): UseQueryResult<PageResult<Task>> {
  return useQuery({
    queryKey: queryKeys.tasks.allForNames,
    queryFn: ({ signal }) => tasksApi.listAll({ fields: 'id,name' }, signal),
    staleTime: 60_000,
  });
}

/** 写操作（create/update/delete/pause/resume/batch/trigger）后失效任务面 +
 * 执行面（trigger 产生新执行，列表/统计联动）。 */
export async function invalidateTaskData(client: QueryClient): Promise<void> {
  await client.invalidateQueries({ queryKey: queryKeys.tasks.all });
  await client.invalidateQueries({ queryKey: queryKeys.executions.all });
  // NETOPT-10-8: trigger 产生新执行会改变 metrics summary/recentFailures/
  // executors 统计；不失效的话 30s staleTime 窗口内回 Dashboard 直接跳过重取
  // （metrics SSE 只在 Dashboard 挂载时活跃），KPI 最长滞后一个轮询周期。
  await client.invalidateQueries({ queryKey: queryKeys.metrics.all });
}

// ── OPTIMISTIC-01：任务暂停/恢复的乐观更新（**唯一**转换点）──────────────
//
// ## 为什么只有这两个 mutation
//
// 全仓 ~35 个 useMutation，此前 0 个带 onMutate。整批转换是高风险低收益：
// 每个写面的回滚语义不同（创建要撤销临时行、删除要恢复整行、批量要逐项
// 回滚），一次性铺开等于在 35 处同时引入"失败后 UI 与库不一致"的新故障面。
// 本项只挑**语义最干净**的一对：pause/resume 是幂等的状态翻转、只改一个
// 布尔语义字段（status: active ↔ paused）、服务端返回完整 Task 实体可用来
// 校正，且用户对它的延迟最敏感（行内 Switch，点下去必须立刻动）。
//
// ## 与既有 SSE / invalidate 的互操作（关键）
//
// 任务面有两套新鲜度机制，必须确认乐观更新不会和它们打架：
//  ① `useExecutionsStream`（SSE 终态事件）→ 200ms 合并窗后调
//     `invalidateExecutionData`，**只失效 executions + metrics，不碰 tasks**
//     （见该 hook 头注释：终态载荷是 id 级信息，无法精准改写任意筛选下的行集）。
//     因此 SSE 不会覆盖我们乐观写入的 tasks 缓存；
//  ② `invalidateTaskData`（写后失效）→ 失效 tasks.all 前缀（含所有筛选组合
//     的 list 与 detail）。这是 onSettled 的收尾动作：乐观值只是**过渡态**，
//     服务端真相到达后由它统一校正。
//
// 所以顺序必须是：onMutate 先 `cancelQueries(tasks.all)` 掐掉在途 GET
// （否则一个更早发出、更晚返回的 GET 会把乐观值盖回旧 status，用户看到开关
// 弹回去）→ 写乐观值 → onError **按快照精确回滚**（R138-A1：只还原本次写入的
// 那一个任务的 status，不整条缓存倒带——否则会踩掉同页其它任务的在飞乐观值，
// 见 optimisticallySetTaskStatus 的注释）→ onSettled 无条件 invalidate 让服务端
// 校正（**成功也失效**：服务端可能顺带改了 updatedAt/调度器状态）。
//
// ## 只改 status，不动其它字段
//
// 乐观补丁是 `{ ...task, status }`——不用服务端返回值猜测其余字段。列表行
// 里还有 lastTriggerTime / 下次执行时刻等派生展示，它们由 invalidate 后的
// 真实数据刷新；乐观阶段只保证"用户点的那一下立刻有反馈"。

/** 暂停/恢复的乐观目标状态（与后端 TaskStatus 枚举的两个可翻转值对齐） */
export type TaskToggleStatus = 'active' | 'paused';

/** 单条任务行/详情的乐观补丁：只覆盖 status（见上方「只改 status」） */
export function applyTaskStatusPatch<T extends { status: string }>(
  task: T,
  status: TaskToggleStatus,
): T {
  return task.status === status ? task : { ...task, status };
}

/**
 * 对 `PageResult<Task>` 分页缓存应用状态补丁（纯函数，导出可测）。
 *
 * 匹配规则：id 相同才改；未命中返回**原对象**（引用不变，React Query 不会
 * 误判为变更而触发额外渲染）。
 */
export function patchTaskInPage<T extends { id: string; status: string }>(
  page: PageResult<T> | undefined,
  taskId: string,
  status: TaskToggleStatus,
): PageResult<T> | undefined {
  if (!page || !Array.isArray(page.items)) return page;
  let changed = false;
  const items = page.items.map((task) => {
    if (task.id !== taskId) return task;
    const next = applyTaskStatusPatch(task, status);
    if (next !== task) changed = true;
    return next;
  });
  // 未命中 → 原引用（避免无谓的缓存写与重渲染）
  return changed ? { ...page, items } : page;
}

/**
 * 从任意任务缓存形态里读出某个任务的 status（分页信封 `{items}` / 单实体 Task）。
 * 读不到（该行不在这个条目里、形状不认识）→ `undefined`。
 */
function readTaskStatusInEntry(entry: unknown, taskId: string): string | undefined {
  if (!entry || typeof entry !== 'object') return undefined;
  const items = (entry as { items?: unknown }).items;
  if (Array.isArray(items)) {
    for (const row of items as { id?: string; status?: string }[]) {
      if (row && row.id === taskId) return row.status;
    }
    return undefined;
  }
  const single = entry as { id?: string; status?: string };
  return single.id === taskId ? single.status : undefined;
}

/**
 * 把某个任务的 status 改成 `status`（分页信封 / 单实体两种形态都认）。
 * 未命中或已是目标值 → 返回**原引用**（不制造无谓的缓存写）。
 */
function patchTaskStatusInEntry<T>(entry: T, taskId: string, status: string): T {
  if (!entry || typeof entry !== 'object') return entry;
  if (Array.isArray((entry as { items?: unknown }).items)) {
    return patchTaskInPage(
      entry as unknown as PageResult<{ id: string; status: string }>,
      taskId,
      status as TaskToggleStatus,
    ) as unknown as T;
  }
  if ((entry as { id?: string }).id !== taskId) return entry;
  return applyTaskStatusPatch(
    entry as unknown as { status: string },
    status as TaskToggleStatus,
  ) as unknown as T;
}

/**
 * 乐观写入：把 taskId 的 status 改成 `status`，覆盖 tasks 面的**全部**缓存形态。
 *
 * 覆盖面（缺一个就会出现"列表变了但详情没变"这类割裂）：
 *  · `tasks.list(params)` 的各种筛选组合 —— 遍历 `['tasks','list']` 前缀下
 *    所有已缓存条目逐个打补丁（不做 key 结构假设，page/pageSize/q 任意组合都能命中）；
 *  · `tasks.detail(id)` —— 任务详情页/编辑页读的是它；
 *  · `tasks.allForDag` —— DAG 图节点状态。
 *
 * 返回撤销函数（onError 回滚用）：**只还原本次写入的那一个任务的 status**，
 * 且仅当它当前仍等于我写入的目标值时才还原（见函数内 R138-A1 注释）。
 * 快照只存**被改过的 key 及其原 status**，未命中的缓存不占内存。
 */
export function optimisticallySetTaskStatus(
  client: QueryClient,
  taskId: string,
  status: TaskToggleStatus,
): () => void {
  /**
   * 快照 = `key → 本次写入前该任务的 status`（**不是**整条缓存的原值）。
   *
   * R138-A1（数据层审计）：此前快照存的是整条缓存条目，回滚即
   * `setQueryData(key, prev)` 整条倒回去——在任务列表页这是可复现的互相踩：
   *   · 用户在 1 秒内先后暂停 A、B（同一条分页缓存）：
   *     A 的快照 = {A:active, B:active}，B 的快照 = {A:paused, B:paused}；
   *     A 的请求先失败 → A 回滚整条写回 → **B 还在飞的乐观值被抹掉**，
   *     B 的开关在用户眼前弹回 active（而 B 的请求大概率会成功）；
   *   · 同一窗口内由 refetch/SSE 写进同一条缓存的**无关数据**（别的任务、
   *     同一任务的 updatedAt 等）也会被一起倒回旧值——回滚语义越界。
   *
   * 现在回滚只做两件事：还原**这一个任务**的 status；且只在该任务当前仍等于
   * 我写入的目标值时才还原（有人已经改过 → 新写入优先，交给 onSettled 的
   * 失效去取服务端真相，不做陈旧覆盖）。
   */
  const snapshots = new Map<string, { key: readonly unknown[]; prevStatus: string }>();

  /**
   * 快照去重的键。
   *
   * **不能**用 `key.join()`：list 的 queryKey 第三段是 params **对象**，
   * `join` 会把它变成 `[object Object]`——于是 `{page:1}` 与
   * `{page:2,status:'active'}` 判成同一个键，第二个组合的快照被漏记，
   * 回滚时它停在乐观值上（列表页出现"一半恢复、一半没恢复"）。
   * `JSON.stringify` 对同一 params 对象稳定、对不同 params 可区分。
   */
  const snapshotId = (key: readonly unknown[]) => JSON.stringify(key);

  /** 给某个 key 打乐观补丁；只有**真正改到东西**的条目才记快照 */
  const patchKey = (key: readonly unknown[]): void => {
    const prev = client.getQueryData(key);
    // 没有缓存 / 该任务不在此条目里 / 已经是目标态 → 不写、也不记快照
    const prevStatus = readTaskStatusInEntry(prev, taskId);
    if (prevStatus === undefined || prevStatus === status) return;
    const id = snapshotId(key);
    if (!snapshots.has(id)) snapshots.set(id, { key, prevStatus });
    client.setQueryData(key, patchTaskStatusInEntry(prev, taskId, status));
  };

  // 1) 任务列表：遍历已缓存的 list 条目（不做 key 结构假设）
  const listEntries = client.getQueryCache().findAll({
    queryKey: ['tasks', 'list'],
    exact: false,
  });
  for (const query of listEntries) patchKey(query.queryKey);

  // 2) 任务详情（单实体）
  patchKey(queryKeys.tasks.detail(taskId));

  // 3) DAG 全量表（分页聚合形态，与列表同构；与 1) 的扫描重叠时天然幂等）
  patchKey(queryKeys.tasks.allForDag);

  // 撤销：只还原本次写入的任务 status；期间被别人改过的不覆盖
  return () => {
    for (const { key, prevStatus } of [...snapshots.values()].reverse()) {
      const current = client.getQueryData(key);
      if (current === undefined) continue;
      // 当前值已不是我的乐观值 → 期间有更新的写入（并发 mutation / 重取），
      // 以新写入为准，不由陈旧快照覆盖（服务端真相由 onSettled 失效兜底）。
      if (readTaskStatusInEntry(current, taskId) !== status) continue;
      client.setQueryData(key, patchTaskStatusInEntry(current, taskId, prevStatus));
    }
    snapshots.clear();
  };
}

/** pause/resume 共用的乐观 mutation 配置（两者只有 mutationFn 与目标状态不同） */
function taskToggleMutation(
  client: QueryClient,
  targetStatus: TaskToggleStatus,
  mutationFn: (id: string) => Promise<Task>,
): {
  mutationFn: (id: string) => Promise<Task>;
  onMutate: (id: string) => Promise<() => void>;
  onError: (err: unknown, _id: string, rollback: (() => void) | undefined) => void;
  onSettled: () => Promise<void>;
} {
  return {
    mutationFn,
    /**
     * ① 掐掉在途 GET（关键）：乐观值写入后，一个更早发出、更晚返回的列表
     *    请求会把 status 盖回旧值——用户看到开关自己弹回去，比不做乐观更新
     *    更糟。`cancelQueries` 会中止这些请求，它们不会再写缓存。
     */
    onMutate: async (id: string) => {
      await client.cancelQueries({ queryKey: queryKeys.tasks.all });
      // ② 快照 + 写乐观值（返回的撤销函数即快照）
      const rollback = optimisticallySetTaskStatus(client, id, targetStatus);
      return rollback;
    },
    /** ③ 失败回滚：恢复快照（不 invalidate——回滚本身就是精确还原） */
    onError: (_err: unknown, _id: string, rollback: (() => void) | undefined) => {
      rollback?.();
    },
    /**
     * ④ 无论成败都失效任务面：成功时用服务端真相校正乐观值（服务端可能顺带
     *    改了 updatedAt / 调度器状态），失败时回滚后再拉一次确保一致
     *    （回滚是本地快照，若期间别处也改过，服务端仍是权威）。
     */
    onSettled: () => invalidateTaskData(client),
  };
}

/**
 * OPTIMISTIC-01：暂停任务（行内 Switch / 详情页按钮共用）。
 *
 * 行为：`onMutate` 取消在途 GET → 快照 → 乐观把 status 改成 `paused`；
 * `onError` 回滚；`onSettled` 失效任务面由服务端校正。完整论证见上方
 * OPTIMISTIC-01 段注释（含与 SSE `invalidateExecutionData` 的互操作分析）。
 *
 * 注意 `onSettled` 走 `invalidateTaskData`（tasks + executions + metrics）而
 * 不是只失效 tasks：pause 会停掉调度器计时器，Dashboard 的
 * `scheduler.activeCronTasks` / 任务统计随之变化。
 */
export function usePauseTask(): UseMutationResult<Task, unknown, string, (() => void) | undefined> {
  const client = useQueryClient();
  return useMutation({
    ...taskToggleMutation(client, 'paused', (id: string) => tasksApi.pause(id)),
  });
}

/** OPTIMISTIC-01：恢复任务（与 usePauseTask 完全对称，目标状态 `active`）。 */
export function useResumeTask(): UseMutationResult<Task, unknown, string, (() => void) | undefined> {
  const client = useQueryClient();
  return useMutation({
    ...taskToggleMutation(client, 'active', (id: string) => tasksApi.resume(id)),
  });
}

// 执行器面 ────────────────────────────────────────────────────────────────

/** GET /executors 执行器列表（ExecutorListPage 轮询数据源；SSE 覆盖层在
 * useExecutorLive，写后 invalidate 由批量操作条消费）。
 *
 * `options.refetchInterval`：按**观察者**覆盖轮询节奏（TanStack 的
 * refetchInterval 是 observer 级配置，同一 key 的其它观察者不受影响）。
 * 默认 30s 保持执行器列表页的既有语义；任务表单（R2）把同一份缓存当
 * 「一次性参照数据」用，传 `false` 避免表单停留期间凭空多出一路轮询。 */
export function useExecutorsList(
  options?: { refetchInterval?: number | false },
): UseQueryResult<Executor[]> {
  // R8：只有「确实在轮询」的观察者才跳过传输层重试。任务表单传
  // `refetchInterval: false`（R2 的「一次性参照数据」语义）——那条路径的请求
  // 属于用户动作，必须保留 1 次重试，否则表单首屏遇 502 就白屏。
  const polling = options?.refetchInterval !== false;
  return useQuery({
    queryKey: queryKeys.executors.list,
    queryFn: polling
      ? pollingQueryFn((signal) => executorsApi.list(signal))
      : ({ signal }) => executorsApi.list(signal),
    // R7：默认周期走 jittered（按 executors.list 散相）；调用方显式覆盖时尊重覆盖值。
    refetchInterval: options?.refetchInterval ?? jittered(30_000, queryKeys.executors.list),
    ...(polling ? pollingQueryOptions() : null), // R8
  });
}

/**
 * W43-F：GET /executors?mine=1 —— 当前用户绑定/关联的执行器（后端按
 * lastHeartbeat DESC、id DESC 稳定排序）。独立 queryKey，不与全量列表缓存合并。
 */
export function useExecutorsMineList(
  options?: { refetchInterval?: number | false; enabled?: boolean },
): UseQueryResult<Executor[]> {
  const polling = options?.refetchInterval !== false;
  return useQuery({
    queryKey: queryKeys.executors.mine,
    queryFn: polling
      ? pollingQueryFn((signal) => executorsApi.list(signal, { mine: true }))
      : ({ signal }) => executorsApi.list(signal, { mine: true }),
    // 默认全量视图下不发起 mine 请求；仅勾选「只看我的设备」时才拉取。
    enabled: options?.enabled ?? true,
    refetchInterval: options?.refetchInterval ?? jittered(30_000, queryKeys.executors.mine),
    ...(polling ? pollingQueryOptions() : null),
  });
}

/** GET /executors/groups 分组下拉（跨页共享缓存，cacheKey 语义由同 key 合并承担）。 */
export function useExecutorGroups(): UseQueryResult<string[]> {
  return useQuery({
    queryKey: queryKeys.executors.groups,
    queryFn: ({ signal }) => executorsApi.getGroups(signal),
    staleTime: 5 * 60_000, // 分组变化低频，5 分钟内切页零重复拉取
  });
}

/**
 * GET /executors/tags 标签下拉（任务表单「按分组/标签」模式的执行器标签筛选）。
 *
 * R2（web-runtime-round2）：任务表单此前用裸 `executorsApi.getTags()` 自拉，
 * 每次进表单（及每次语言切换）都重发一份；改走本 hook 后与其它读面共享同
 * 一 cache。staleTime 与 groups 对齐：标签是运维低频维护的配置数据。
 */
export function useExecutorTags(): UseQueryResult<string[]> {
  return useQuery({
    queryKey: queryKeys.executors.tags,
    queryFn: ({ signal }) => executorsApi.getTags(signal),
    staleTime: 5 * 60_000,
  });
}

/**
 * GET /executors/runtime-config —— 后端**有效**判活阈值（P2-5）。
 *
 * 为什么需要：后端 markStaleOffline() 用 heartbeatInterval × multiplier
 * （默认 30s × 3 = 90s）把 ONLINE 判成 OFFLINE，而前端此前各自硬编码 2/5 分钟，
 * 于是后端判死后最长约 3.5 分钟里 UI 仍把心跳画成绿色「刚刚」。取后端值后两侧
 * 同源；配置被调大时也自动跟随，不再需要改前端。
 *
 * 失败**不抛**、不阻塞页面：回退 `HEARTBEAT_TIMEOUT_FALLBACK_MS`（= 后端默认
 * 90s）。该回退是**保守**方向——若实际阈值被调大，UI 只是提前标黄，绝不会把
 * 真正离线的节点涂成绿色。`staleTime` 取 5 分钟：这是运维配置项，不是实时指标。
 */
export function useExecutorRuntimeConfig(): UseQueryResult<ExecutorRuntimeConfig> {
  return useQuery({
    queryKey: queryKeys.executors.runtimeConfig,
    queryFn: ({ signal }) => executorsApi.getRuntimeConfig(signal),
    staleTime: 5 * 60_000,
  });
}

/**
 * GET /executors/:id 执行器详情。
 *
 * P1-23（UX-AUDIT-2026-09-21）：**必须轮询**，否则页面状态是冻结快照。
 *
 * 此前本查询没有 refetchInterval（紧挨着的 useExecutorMetrics 有），于是
 * `status`/`lastHeartbeat` 只来自进入页面那一次拉取：
 *   · 节点刚死 → 页面可以永远显示"在线"；
 *   · 节点已恢复 → 页面永远显示"离线"，心跳 tooltip 也冻在旧时刻。
 * 而用户打开详情页**恰恰是为了诊断这台执行器**，读到的可能是几小时前的状态；
 * 页面右下角还同时渲染着「每 30s 轮询」的文案，与实际行为相反。
 *
 * 30s 与 metrics 同频（也是后端心跳间隔），保证同一屏内两个数据源不互相矛盾。
 */
export function useExecutorDetail(id: string | undefined): UseQueryResult<Executor> {
  return useQuery({
    queryKey: queryKeys.executors.detail(id ?? ''),
    enabled: !!id,
    // P1-23：必须轮询（理由见上方注释）——30s 与 metrics 同频。
    // R7：按 detail+id 散相，详情页两路轮询（本查询 + metrics）不再同刻起跳。
    refetchInterval: jittered(30_000, queryKeys.executors.detail(id ?? '')),
    ...pollingQueryOptions(), // R8
    queryFn: pollingQueryFn((signal) => executorsApi.get(id!, signal)),
  });
}

/** GET /executors/:id/metrics 30s 资源/统计轮询（refetchInterval 承担原
 * pollingInterval 语义）。 */
export function useExecutorMetrics(
  id: string | undefined,
): UseQueryResult<ExecutorMetrics> {
  return useQuery({
    queryKey: queryKeys.executors.metrics(id ?? ''),
    enabled: !!id,
    // R7：按 metrics+id 散相（与 useExecutorDetail 不同相位，避免同刻双发）。
    refetchInterval: jittered(30_000, queryKeys.executors.metrics(id ?? '')),
    ...pollingQueryOptions(), // R8
    // 轮询不受 staleTime 节流——refetchInterval 独立于 staleTime 生效
    queryFn: pollingQueryFn((signal) => executorsApi.getMetrics(id!, signal)),
  });
}

/** GET /executors/:id/executions 执行器维度执行列表（分页）。 */
export function useExecutorExecutions(
  executorId: string | undefined,
  params: { page: number; pageSize: number },
): UseQueryResult<{ total: number; items: ExecutorExecution[] }> {
  return useQuery({
    queryKey: queryKeys.executions.byExecutor(executorId ?? '', params),
    queryFn: ({ signal }) => executorsApi.getExecutions(executorId!, params, signal),
    enabled: !!executorId,
  });
}

/** 写操作（update/setOffline/rotate/remove/reloadConfig）后失效执行器面 +
 * 汇总面（NETOPT-C P3：executor 状态/容量变化同时影响 metrics 汇总与
 * Dashboard KPI）。
 * NETOPT-D P3-4: 移除 tasks.all——删除/下线执行器不改任务定义，失效任务列表
 * 只会白白触发任务页重取；任务写操作由 invalidateTaskData 单独覆盖。 */
export async function invalidateExecutorData(client: QueryClient): Promise<void> {
  await client.invalidateQueries({ queryKey: queryKeys.executors.all });
  await client.invalidateQueries({ queryKey: queryKeys.metrics.all });
}

/**
 * Round14-A/B：**审批处置后**失效驾驶舱的收件箱面 —— 唯一实现，两处消费。
 *
 * ## 缺陷形态（R13 审计列出、本轮收口）
 *
 * 处置动作发生在 `/inbox`（`useInboxWriteActions`）与 `/app-deployments`
 * （`AppDeploymentPage` 的 approve/reject）。两处此前只做**各自的**局部刷新：
 * 前者派发 `INBOX_REFRESH_EVENT` 刷顶栏徽标（`InboxBadge` 是手写 useEffect +
 * 事件监听，**不走 react-query**），后者只 `fetchAll()` 刷本页表格。而
 * Dashboard 的 `useInboxCounts` / `usePendingApprovals` 是 **react-query 缓存**，
 * 既不听那个窗口事件、也不在别人的写路径上被失效 ⇒ 用户在收件箱处置完 10 条，
 * 切到 Dashboard 仍看到 10（30s staleTime 内不重取，且 Dashboard 这两个 hook
 * 本身没有 refetchInterval）。
 *
 * ## 为什么两个键要分别失效（不能只失效一个）
 *
 * `counts` 是 `['inbox-counts']`、`pendingApprovals` 是
 * `['inbox-pending-approvals', limit]` —— **兄弟键**，第二段就不同，失效是纯前缀
 * 匹配 ⇒ 失效一个**不会**命中另一个。这正是 R13 修 `projects.detail` 时踩过的坑，
 * 这里显式写两次而不是靠一个宽前缀。
 *
 * 刻意**不**用 `['inbox']` 这类更宽的前缀：那会把未来任何 `inbox.*` 键（比如
 * 成本折算态）一起刷掉，代价大于收益。
 *
 * ## 与徽标事件的关系
 *
 * 本函数**不**替代 `INBOX_REFRESH_EVENT`（徽标不是 query）。调用点两者都要做：
 * 事件刷顶栏，本函数刷 Dashboard 缓存。
 */
export async function invalidateInboxData(client: QueryClient): Promise<void> {
  await client.invalidateQueries({ queryKey: queryKeys.inbox.counts });
  await client.invalidateQueries({ queryKey: queryKeys.inbox.pendingApprovalsAll });
}

/**
 * Round14-A/B：页面侧取「失效收件箱面」的回调 —— 写动作后的**唯一**接线点。
 *
 * ## 为什么不用 `useQueryClient()`
 *
 * 本仓大量页面用例**裸渲染**页面（不包 `QueryClientProvider`，见
 * `__tests__/app-deployment-approval.test.tsx`）。`useQueryClient()` 在无 Provider
 * 时**抛错**，加一行就会让那些用例从「渲染失败」变成「必须包 Provider」——
 * 把一次缓存修复扩散成一片测试改造。既有纪律（F-09，`hooks/useExecutionsStream.ts`）
 * 就是为此改用 `useContext(QueryClientContext)` 并容忍 undefined。
 *
 * ## 为什么回落单例而不是「没有就跳过」
 *
 * 生产里 Provider 的 client **就是** `api/queryClient.ts` 的单例（main.tsx），
 * 两者恒等；回落只在「无 Provider 的裸渲染 / 非 React 调用点」发生，此时
 * 单例上没人订阅 ⇒ 失效只是打 stale 标记，零副作用。反之若在无 Provider 时
 * 静默跳过，就等于「测试环境永远测不到这条失效」——正是本轮要消灭的形态。
 *
 * 回调用 `useCallback` 稳定引用：调用点是 effect/回调依赖数组的常客。
 */
export function useInboxInvalidation(): () => void {
  const client = useContext(QueryClientContext) ?? queryClient;
  return useCallback(() => {
    // 不等重取完成：写动作的成功提示不该被 Dashboard 的取数阻塞。
    void invalidateInboxData(client);
  }, [client]);
}

// 单执行详情面 ────────────────────────────────────────────────────────────

/** 执行详情页的「打开态」——与后端 `OPEN_EXECUTION_STATUSES`
 * （`admin-api/src/modules/task/execution-terminal.ts`）同口径：
 * pending / running / **waiting**（互斥排队）。 */
const OPEN_EXECUTION_STATUSES: readonly string[] = ['pending', 'running', 'waiting'];

/** GET /tasks/:taskId/executions/:execId 单执行详情（ExecutionDetailPage 主
 * 数据源；SSE 断流轮询兜底经 refetch 消费）。
 *
 * R4（task-22）：**打开态必须有轮询**。此前本 hook 没有 `refetchInterval`，
 * 于是「谁负责刷新这条执行」全靠别处：SSE 日志流（`ExecutionLogSection` 只在
 * running/pending 建流）+ 它的断流兜底（要先建过流）。`waiting`（互斥排队）
 * 两条都不覆盖 ⇒ 一条排队中的执行被调度器推进成 running、或被人 kill 成终态后，
 * 打开着的详情页**永远停在「排队中」**，唯一自愈路径是用户自己想到点「刷新」。
 * 后端把 WAITING 明确算作打开态（它会被推进、也能被人工终结），前端判据必须同源
 * ——`TaskDetailPage.tsx` 的执行列表轮询早就是 `running|waiting|pending`。
 *
 * 为什么 15s：与 ExecutionsPage 兜底轮询、ExecutionLogSection 的 SSE 降级拍
 * 同一节奏；为什么 jittered：按本查询的 key 散相，避免多标签页/多详情锁步。
 * 为什么由 `data.status` 决定而非无条件轮询：终态后继续打接口就是纯浪费
 * （每条看完的执行都会永久自旋）。函数式 `refetchInterval` 在每次数据更新后
 * 被 TanStack 重估，因此 waiting→running→终态 会自动停。
 */
export function useExecutionDetail(
  taskId: string | undefined,
  execId: string | undefined,
): UseQueryResult<TaskExecution> {
  return useQuery({
    queryKey: queryKeys.executions.detail(taskId ?? '', execId ?? ''),
    queryFn: ({ signal }) => tasksApi.execution(taskId!, execId!, signal),
    enabled: !!taskId && !!execId,
    refetchInterval: (query) =>
      OPEN_EXECUTION_STATUSES.includes(query.state.data?.status ?? '')
        ? jittered(15_000, queryKeys.executions.detail(taskId ?? '', execId ?? ''))
        : false,
  });
}

/** GET /tasks/executions/:execId/artifacts 执行产物清单（ArtifactsList 自取数
 * 分支；上层传 artifacts prop 时不挂此 hook——enabled 门控在调用侧）。 */
export function useExecutionArtifacts(
  execId: string | undefined,
  enabled: boolean,
): UseQueryResult<ExecutionArtifact[]> {
  return useQuery({
    queryKey: queryKeys.executions.artifacts(execId ?? ''),
    queryFn: ({ signal }) => artifactsApi.listArtifacts(execId!, signal),
    enabled: enabled && !!execId,
  });
}

/**
 * P1-3：GET /artifacts 跨执行产物索引。响应是 paginate 信封（items/total/...），
 * `total` 为过滤后总数；query 支持 applicationId / taskId / q / from / to / ext 组合过滤。
 */
export function useArtifactsIndex(
  query: ArtifactIndexQuery,
): UseQueryResult<PageResult<ArtifactRow>> {
  return useQuery({
    queryKey: queryKeys.artifacts.index(query),
    queryFn: ({ signal }) => artifactsApi.listIndex(query, signal),
  });
}

/** GET /tasks/:taskId/executions 重试链兄弟执行列表。 */
export function useExecutionRetryChain(
  taskId: string | undefined,
): UseQueryResult<PageResult<TaskExecution>> {
  return useQuery({
    queryKey: queryKeys.executions.retryChain(taskId ?? ''),
    // F-29（DEEP_REVIEW 0ef3bbe）：原调用 tasksApi.executionsWithStatus（与 executions
    // 逐字节重复），统一改用 executions 传 status/page/pageSize。
    queryFn: ({ signal }) =>
      tasksApi.executions(taskId!, { page: 1, pageSize: 100 }, signal),
    enabled: !!taskId,
  });
}

/** GET /tasks/:taskId/executions/:execId/report 执行报告与时间线。 */
export function useExecutionReport(
  taskId: string | undefined,
  execId: string | undefined,
): UseQueryResult<ExecutionReportPayload> {
  return useQuery({
    queryKey: queryKeys.executions.report(taskId ?? '', execId ?? ''),
    queryFn: ({ signal }) => executionReportsApi.report(taskId!, execId!, signal),
    enabled: !!taskId && !!execId,
  });
}

// 任务模板面 ──────────────────────────────────────────────────────────────

/** GET /task-templates 模板列表（TaskTemplatesPage；写后 invalidate）。
 *  NETOPT-C P3: 补 AbortSignal——翻页/卸载时 in-flight 请求可被取消。 */
export function useTaskTemplates(): UseQueryResult<TaskTemplate[]> {
  return useQuery({
    queryKey: queryKeys.taskTemplates.list,
    queryFn: ({ signal }) => taskTemplatesApi.list(signal),
  });
}
