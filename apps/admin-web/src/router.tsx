import { lazy, Suspense } from 'react';
// P4-C：编排图页面按需取词条实例。router 本身在 entry 静态图里，从这里挂一次
// 桥不会新增首屏 chunk；页面静态图里不 import i18n，避免多出 45KB 的共享件。
import i18n from './i18n';
(globalThis as unknown as Record<string, unknown>).__ACF_I18N__ = i18n;
import type { ComponentType } from 'react';
import { createBrowserRouter } from 'react-router-dom';
import { RoleHomeRedirect } from './layouts/RoleHomeRedirect';
import RequireAdmin from './components/RequireAdmin';
import PrivateRoute from './components/PrivateRoute';
import PageFallback from './components/PageFallback';
import RouteErrorBoundary from './components/RouteErrorBoundary';
// F1b（web-perf 2026-12-02）：i18n 按路由分包后的**并行**装载。
//
// F1（2026-12-01）留下的已知代价：RouteI18nGate 在页面渲染前先 await 词条单元，
// 单元 chunk 回来之后页面 lazy 才开始下载 ⇒ 冷导航多一次串行 RTT。
// F1b 把两者合成一个 lazy importer：`loadPageWithUnits(页面 importer, 单元列表)`
// 在同一次同步执行里同时发起「页面 chunk」与「单元 chunk」的请求，两者都就绪才
// resolve（见 src/i18n/units.ts）。首帧不闪 raw key 的约束因此由 lazy 的 promise
// 保证：页面组件开始渲染时，它的单元必然已在 i18next 实例里。
// RouteI18nGate 退居「读已装载状态 + 兜底」（直接渲染、或单元没被合并装载覆盖时
// 仍按 Suspense 契约抛 promise）。fallback 仍是既有 PageFallback 骨架屏。
//
// 单元划分见 src/i18n/units.generated.ts。
import { RouteI18nGate } from './i18n/RouteI18nGate';
import { loadPageWithUnits } from './i18n/units';
import { AUTH_SHELL_UNITS } from './i18n/units.generated';
import type { I18nUnit } from './i18n/units.generated';
//
// 页面 importer 直接写在路由表里（F1b 前它们收在 router-pages.tsx 的 lazy 句柄中）。
// 合并装载必须**拿到 importer 本身**——拿着 `lazy()` 后的组件无法在「单元还在等」
// 期间触发页面 chunk 下载，那正是串行 RTT 的来源。router-pages.tsx 因此不再被路由
// 引用（无静态引用 ⇒ 不进产物），清理它属后续切片。
// react-refresh/only-export-components：本文件唯一导出是非组件的路由配置；下面的
// gatedPage 里创建的 lazy 句柄不导出，只为把「单元 + 页面」绑进同一个 Suspense 边界。

/** 路由页面模块 = React.lazy 认的形状（default 导出组件；路由页不收 props）。 */
type RoutePageModule = { default: ComponentType };

/**
 * 带词条门的页面元素。
 *
 * `pageImporter` 与 `units` 交给 `loadPageWithUnits` 合成一个 lazy importer：
 * 单元 loader 与页面 importer **同一拍**启动，两头都到才提交首帧。所以这里
 * 的 RouteI18nGate 在热路径上只会命中 `units.every(isUnitLoaded) === true`。
 */
const gatedPage = (
  units: readonly I18nUnit[],
  pageImporter: () => Promise<RoutePageModule>,
) => {
  const Page = lazy(() => loadPageWithUnits(pageImporter, units));
  return (
    <Suspense fallback={<PageFallback />}>
      <RouteI18nGate units={units}>
        <Page />
      </RouteI18nGate>
    </Suspense>
  );
};

// 已登录壳层（MainLayout）同样走合并装载：AUTH_SHELL_UNITS（shared + rest）
// 与壳层 chunk 并行。F2（2026-12-01）：「/login 不应下载已登录壳层」——MainLayout
// 绝不静态 import，否则它整条静态依赖链（tabs/dropdown/modal/skeleton/sops/
// applications/metrics 等 19 条 chunk，实测约 53.5 KB gz / 14 个请求）会被 Vite
// 写进 index.html 的 modulepreload：未登录用户在 /login 上全量下载并解析这些永不
// 执行的代码，壳层里的 30s 轮询（/agent/sessions）也随模块副作用被激活。
// 防回归见 __tests__/first-paint-no-unused-vendor.test.ts 的「壳层 chunk 不进首屏」。

export const router = createBrowserRouter(
  [
    // NETOPT-4：三个顶层路由全部挂 errorElement——react-router 7 data router
    // 自带内部错误边界，未挂时页面级错误渲染默认英文调试页 "Unexpected
    // Application Error"（含 stack）；main.tsx 的 ErrorBoundary 包在
    // RouterProvider 外层，接不到路由内部错误。懒加载 chunk 失效（发版后
    // 旧 hash）同落此处。子路由错误向最近 errorElement 冒泡，/ 路由一处
    // 即覆盖全部子页面。F1b 后「单元 chunk 失效」也走这条链路：单元装载失败
    // ⇒ 合并 importer 的 promise reject ⇒ 页面 lazy reject ⇒ 这里接住，
    // 不会静默渲染裸 key。
    {
      path: '/login',
      // 登录页只用 shell 单元（首屏同步注册），无单元需要等 ⇒ 空单元列表。
      element: gatedPage([], () => import('./pages/LoginPage')),
      errorElement: <RouteErrorBoundary />,
    },
    // AUTH-04：OIDC 回调落地页（公开，token 经 #fragment 回传）
    {
      path: '/auth/sso/complete',
      element: gatedPage(['sso'], () => import('./pages/SsoCompletePage')),
      errorElement: <RouteErrorBoundary />,
    },
    {
      path: '/',
      element: (
        <PrivateRoute>
          {gatedPage(AUTH_SHELL_UNITS, () => import('./layouts/MainLayout'))}
        </PrivateRoute>
      ),
      errorElement: <RouteErrorBoundary />,
      children: [
        { index: true, element: <RoleHomeRedirect /> },
        {
          path: '*',
          element: gatedPage(['notFound'], () => import('./pages/NotFoundPage')),
        },
        {
          path: 'dashboard',
          element: gatedPage(['dashboard'], () => import('./pages/DashboardPage')),
        },
        {
          path: 'tasks',
          element: gatedPage(['taskList', 'taskDetail'], () => import('./pages/TaskListPage')),
        },
        // P4-C 编排图可视化（ADMIN）：列表 + 图详情 + run 深链（人工接管入口骨架）。
        {
          path: 'orchestration-graphs',
          element: (
            <RequireAdmin>
              {gatedPage(['orchestration'], () => import('./pages/orchestration/OrchestrationGraphsPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'orchestration-graphs/:id',
          element: (
            <RequireAdmin>
              {gatedPage(['orchestration'], () => import('./pages/orchestration/OrchestrationGraphDetailPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'orchestration-runs/:id',
          element: (
            <RequireAdmin>
              {gatedPage(['orchestration'], () => import('./pages/orchestration/OrchestrationRunPage'))}
            </RequireAdmin>
          ),
        },
        // CORE-03: 任务模板（从模板一键克隆 config 生成任务草稿）
        {
          path: 'task-templates',
          element: gatedPage(['taskTemplates'], () => import('./pages/TaskTemplatesPage')),
        },
        {
          path: 'tasks/new',
          element: gatedPage(['taskForm', 'taskDetail'], () => import('./pages/TaskFormPage')),
        },
        {
          path: 'tasks/:id',
          element: gatedPage(['taskDetail', 'executions'], () => import('./pages/TaskDetailPage')),
        },
        {
          path: 'tasks/:id/edit',
          element: gatedPage(['taskForm', 'taskDetail'], () => import('./pages/TaskFormPage')),
        },
        {
          path: 'tasks/:taskId/executions/:execId',
          element: gatedPage(['execDetail'], () => import('./pages/ExecutionDetailPage')),
        },
        {
          path: 'executions',
          element: gatedPage(['executions', 'dashboard', 'executorDetail', 'taskDetail', 'bulkOps'], () => import('./pages/executions/SharedExecutionViewRoute')),
        },
        // P1-3：产物库——业务人员可见"我的交付物"（ADR-044 白名单内自主）；
        // 数据面由后端按 ownerUserId/项目角色过滤，管理页门控不动。
        {
          path: 'artifacts',
          element: gatedPage(['artifacts'], () => import('./pages/ArtifactsPage')),
        },
        {
          path: 'executors',
          element: gatedPage(['executorList', 'dashboard', 'executorDetail', 'activationStats'], () => import('./pages/ExecutorListPage')),
        },
        // R5 RBAC: 安装向导依赖 ADMIN-only 的 install-cmd / executor-shared-token
        {
          path: 'executors/install',
          element: (
            <RequireAdmin>
              {gatedPage(['executorInstall'], () => import('./pages/ExecutorInstallWizardPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'executors/:id',
          element: gatedPage(['executorDetail'], () => import('./pages/ExecutorDetailPage')),
        },
        // 节点管理（ADMIN）：GET /nodes 与 orphan/revoke 均为 ADMIN-only，整页门控。
        {
          path: 'nodes',
          element: (
            <RequireAdmin>
              {gatedPage(['nodes'], () => import('./pages/NodeManagementPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'client-employees',
          element: gatedPage(['nodes'], () => import('./pages/ClientEmployeesPage')),
        },
        {
          path: 'users',
          element: (
            <RequireAdmin>
              {gatedPage(['users', 'offboarding'], () => import('./pages/UserManagementPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'registry',
          element: gatedPage(['registry'], () => import('./pages/RegistryPage')),
        },
        {
          path: 'settings',
          element: gatedPage(['settings', 'aiFallback', 'aiOps'], () => import('./pages/settings/index')),
        },
        // R6 RBAC: 通知渠道配置（GET/PATCH /notification/channels）收紧为 ADMIN-only，
        // 页面整体为渠道配置表单，路由级门控（同 /audit 模式）
        {
          path: 'notifications',
          element: (
            <RequireAdmin>
              {gatedPage(['notificationSettings'], () => import('./pages/NotificationSettingsPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'audit',
          element: (
            <RequireAdmin>
              {gatedPage(['audit'], () => import('./pages/audit/index'))}
            </RequireAdmin>
          ),
        },
        // P3 中台管控：能力注册表（CRUD / resolve / dump），与管理面一致整页 ADMIN-only
        {
          path: 'capabilities',
          element: (
            <RequireAdmin>
              {gatedPage(['capabilities'], () => import('./pages/CapabilitiesPage'))}
            </RequireAdmin>
          ),
        },
        // 能力用量看板：stats 端点为 ADMIN-only，路由门控同 /capabilities
        {
          path: 'activation-stats',
          element: (
            <RequireAdmin>
              {gatedPage(['activationStats'], () => import('./pages/ActivationStatsPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'applications',
          element: gatedPage(['applicationList'], () => import('./pages/ApplicationListPage')),
        },
        // 数字员工：管理面功能（创建/版本/发布均 ADMIN-only），路由级门控同 /users、/audit。
        {
          path: 'employees',
          element: (
            <RequireAdmin>
              {gatedPage(['employeeList', 'employeeOnboarding'], () => import('./pages/EmployeeListPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'employee-desk/:employeeId/day',
          element: gatedPage(['employeeDay'], () => import('./pages/employee-day/EmployeeDayPage')),
        },
        {
          path: 'employees/:id',
          // 编辑器经 api/capabilities 引用 capabilities.* 词条（invalidJsonObject 等），
          // gate 必须同拍装载 capabilities 单元，否则冷进详情页会闪 raw key。
          element: (
            <RequireAdmin>
              {gatedPage(['employeeDetail', 'capabilities', 'triggerRuns'], () => import('./pages/EmployeeDetailPage'))}
            </RequireAdmin>
          ),
        },
        // P1 S4 待裁决视图：ADMIN-only；复用 employeeDetail 词条单元，避免新建 i18n 路由单元。
        {
          path: 'employee-decisions',
          element: (
            <RequireAdmin>
              {gatedPage(['employeeDetail'], () => import('./pages/employee-decisions/EmployeeDecisionsPage'))}
            </RequireAdmin>
          ),
        },
        // Phase 2 配额层管理：页面文案全部落在静态 shell 单元，沿用员工页的 ADMIN 门控；
        // 不新建 i18n 路由单元，避免为一组管理页词条多拉一个 chunk。
        {
          path: 'employee-quota-layers',
          element: (
            <RequireAdmin>
              {gatedPage([], () => import('./pages/EmployeeQuotaLayersPage'))}
            </RequireAdmin>
          ),
        },
        // P3-C / D-39 成本可见：ADMIN-only 只读报表页。词条在独立单元 `costReport`，
        // 由 gatedPage 与页面 chunk 合并装载（不占首屏 shell 单元）。
        {
          path: 'employee-cost-report',
          element: (
            <RequireAdmin>
              {gatedPage(['costReport'], () => import('./pages/EmployeeCostReportPage'))}
            </RequireAdmin>
          ),
        },
        // Wave 40 · W40-12「我的用量」：员工本人 / 主管可达（**不是** RequireAdmin）。
        // 与成本页共用 `costReport` 词条单元——三个数字的文案随该单元一起装载，
        // 不为一个叶子页多拉一个单元 chunk。
        {
          path: 'employee-my-usage',
          element: gatedPage(['costReport'], () => import('./pages/EmployeeMyUsagePage')),
        },
        {
          path: 'projects',
          element: gatedPage(['projects'], () => import('./pages/ProjectsPage')),
        },
        // P1-2：项目详情统计。置于静态 `projects` 之后；`projects/:id` 单段动态，
        // 与 `projects/me/roles`（两段）不冲突。
        {
          path: 'projects/:id',
          element: gatedPage(['projectDetail'], () => import('./pages/ProjectDetailPage')),
        },
        {
          path: 'applications/:id',
          element: gatedPage(['applicationDetail', 'applicationList', 'executor'], () => import('./pages/ApplicationDetailPage')),
        },
        {
          path: 'executor-packages',
          element: (
            <RequireAdmin>
              {gatedPage(['executorPackages'], () => import('./pages/ExecutorPackagesPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'sops',
          element: (
            <RequireAdmin>
              {gatedPage(['sops'], () => import('./pages/SopsPage'))}
            </RequireAdmin>
          ),
        },
        // 工作台：业务人员的自然语言入口（ADR-044 白名单内自主）；commit 只落 draft、
        // 发布/rewind 仍 ADMIN，数据面由后端主体与五道闸收窄。
        {
          path: 'workbench',
          element: gatedPage(['workbench', 'memoryHub', 'workbenchPrefs', 'chatGroups'], () => import('./pages/WorkbenchPage')),
        },
        {
          path: 'sops/from-video',
          element: (
            <RequireAdmin>
              {gatedPage(['sopFromVideo'], () => import('./pages/SopFromVideoPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'agent-sessions',
          element: (
            <RequireAdmin>
              {gatedPage(['agentSessions', 'execDetail'], () => import('./pages/AgentSessionsPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'agent-sessions/:sessionId/plan',
          element: (
            <RequireAdmin>
              {gatedPage(['agentPlan'], () => import('./pages/workbench-plan/PlanCardPage'))}
            </RequireAdmin>
          ),
        },
        // R310：全局免审授权盘点（只读；ADMIN-only，词条门与会话页同属 agentSessions 单元）。
        {
          path: 'agent-grants',
          element: (
            <RequireAdmin>
              {gatedPage(['agentSessions'], () => import('./pages/AgentGrantsPage'))}
            </RequireAdmin>
          ),
        },
        // R39：第三方应用授权。同意页由第三方应用拉起（/oauth/authorize?client_id=…），
        // 「我的授权」是员工自助撤销入口。两页都在**已登录身份**下工作（授权、撤销都
        // 记在本人账上），所以挂进壳层子路由，未登录由 PrivateRoute 统一送去登录页。
        // 词条落在独立单元 appAuthz，与页面 chunk 合并装载，不占首屏 shell 单元。
        {
          path: 'oauth/authorize',
          element: gatedPage(['appAuthz'], () => import('./pages/app-authorizations/ConsentPage')),
        },
        {
          path: 'me/authorizations',
          element: gatedPage(['appAuthz'], () => import('./pages/app-authorizations/MyAuthorizationsPage')),
        },
        // P1-4：待办收件箱——业务人员只读"待我审批/待我处理"；后端按会话归属过滤，
        // 写动作（approve/deny/resume）仍 ADMIN，InboxPage.canWrite 隐藏按钮。
        {
          path: 'inbox',
          element: gatedPage(['inbox'], () => import('./pages/InboxPage')),
        },
        // R40 企业高频纵切：目标/委派/知识库/技能大厅/简报/我的凭据由后端按 grant 与归属收窄，
        // 不对 USER 加前端 RequireAdmin；MCP / A2A 回调 / 审批中心与后端 ADMIN 守卫一致。
        {
          path: 'employee-goals',
          element: gatedPage(['employeeGoals'], () => import('./pages/employee-goals/EmployeeGoalsPage').then((m) => ({
              default: m.EmployeeGoalsPage,
            })),
          ),
        },
        {
          path: 'employee-delegations',
          element: gatedPage(['delegations'], () => import('./pages/employee-delegations/EmployeeDelegationsPage').then(
              (m) => ({ default: m.EmployeeDelegationsPage }),
            ),
          ),
        },
        {
          path: 'knowledge-base',
          element: gatedPage(['knowledgeBase'], () => import('./pages/knowledge-base/KnowledgeBasePage').then((m) => ({
              default: m.KnowledgeBasePage,
            })),
          ),
        },
        {
          path: 'skill-hub',
          element: gatedPage(['skillHub', 'skillRecommend'], () => import('./pages/skill-hub/SkillHubPage').then((m) => ({
              default: m.SkillHubPage,
            })),
          ),
        },
        {
          path: 'me/credentials',
          element: gatedPage(['myCredentials'], () => import('./pages/my-credentials/MyCredentialsPage').then((m) => ({
              default: m.MyCredentialsPage,
            })),
          ),
        },
        {
          path: 'employee-digests',
          element: gatedPage(['employeeDigests'], () => import('./pages/employee-digests/EmployeeDigestsPage').then(
              (m) => ({ default: m.EmployeeDigestsPage }),
            ),
          ),
        },
        {
          path: 'mcp-servers',
          element: (
            <RequireAdmin>
              {gatedPage(['mcpServers'], () => import('./pages/mcp-servers/McpServersPage').then((m) => ({
                  default: m.McpServersPage,
                })),
              )}
            </RequireAdmin>
          ),
        },
        {
          path: 'a2a-callbacks',
          element: (
            <RequireAdmin>
              {gatedPage(['a2aCallbacks'], () => import('./pages/a2a-callbacks/A2aCallbacksPage').then((m) => ({
                  default: m.A2aCallbacksPage,
                })),
              )}
            </RequireAdmin>
          ),
        },
        {
          // W41-A：审批中心放行 USER（后端按本人/委托收窄可见集），不再套 RequireAdmin。
          path: 'approval-center',
          element: gatedPage(['approvalCenter', 'approvalIm', 'approvalCosign'], () => import('./pages/approval-center/ApprovalCenterPage').then(
              (m) => ({ default: m.ApprovalCenterPage }),
            ),
          ),
        },
        {
          path: 'oncall',
          element: (
            <RequireAdmin>
              {gatedPage(['oncall'], () => import('./pages/oncall/OncallPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'me/notification-prefs',
          element: gatedPage(['notificationPrefs'], () => import('./pages/notification-prefs/NotificationPrefsPanel')),
        },
        {
          path: 'me/agent-autonomy',
          element: gatedPage(['agentAutonomy'], () => import('./pages/agent-autonomy/AgentAutonomyPanel')),
        },
        {
          path: 'me/todo',
          element: gatedPage(['myTodo'], () => import('./pages/my-todo/MyTodoPage')),
        },
        {
          path: 'workbench-pins',
          element: gatedPage(['workbenchPins'], () => import('./pages/workbench-pins/WorkbenchPinsPage')),
        },
        // R43 Wave 6：企业场景十切片页面。审批委托 / 班次交接 / 入职清单 / 回答反馈 /
        // 全局搜索 / 团队提示词库 / 知识库网页导入与文档复审 / 隐私请求 / 会议纪要。
        {
          path: 'approval-delegations',
          element: gatedPage(['approvalDelegations'], () => import('./pages/approval-delegations/ApprovalDelegationsPage')),
        },
        {
          path: 'agent-quality',
          element: (
            <RequireAdmin>
              {gatedPage(['agentQuality'], () => import('./pages/agent-quality/AgentQualityPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'access-reviews',
          element: (
            <RequireAdmin>
              {gatedPage(['accessReviews'], () => import('./pages/access-reviews/AccessReviewsPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'cost-attribution',
          element: (
            <RequireAdmin>
              {gatedPage(['costAttribution'], () => import('./pages/cost-attribution/CostAttributionPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'data-retention',
          element: (
            <RequireAdmin>
              {gatedPage(['dataRetention'], () => import('./pages/data-retention/DataRetentionPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'incident-postmortems',
          element: gatedPage(['incidentPostmortems'], () => import('./pages/incident-postmortems/IncidentPostmortemsPage')),
        },
        {
          path: 'kb-shares',
          element: gatedPage(['kbShares'], () => import('./pages/kb-shares/KbSharesPage')),
        },
        {
          path: 'llm-gateway/spend',
          element: (
            <RequireAdmin>
              {gatedPage(['llmGatewaySpend'], () => import('./pages/llm-gateway/SpendCapPanel'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'agent-evals/candidates',
          element: (
            <RequireAdmin>
              {gatedPage(['evalCandidatePool'], () => import('./pages/agent-evals/EvalCandidatePoolPanel'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'scim',
          element: (
            <RequireAdmin>
              {gatedPage(['scim'], () => import('./pages/scim/ScimPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'kb-retrieval',
          element: gatedPage(['kbRetrieval'], () => import('./pages/kb-retrieval/KbRetrievalPage')),
        },
        {
          path: 'executor-network-policies',
          element: (
            <RequireAdmin>
              {gatedPage(['executorNetworkPolicies'], () => import('./pages/executor-network-policies/ExecutorNetworkPoliciesPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'llm-gateway/routing-variants',
          element: (
            <RequireAdmin>
              {gatedPage(['modelRouting'], () => import('./pages/llm-gateway/RoutingVariantsPanel'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'settings/loop-guard',
          element: (
            <RequireAdmin>
              {gatedPage(['loopGuard'], () => import('./pages/settings/LoopGuardPanel'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'search',
          element: gatedPage(['globalSearch'], () => import('./pages/search/SearchPage')),
        },
        {
          path: 'kb-ingest',
          element: gatedPage(['kbIngest'], () => import('./pages/kb-ingest/KbIngestPage')),
        },
        {
          path: 'doc-review',
          element: gatedPage(['docReview'], () => import('./pages/doc-review/DocReviewPage')),
        },
        {
          path: 'privacy',
          element: gatedPage(['privacy'], () => import('./pages/privacy/PrivacyPage')),
        },
        {
          path: 'kb-ingest-schedules',
          element: gatedPage(['kbIngestSchedules'], () => import('./pages/kb-ingest-schedules/KbIngestSchedulesPage')),
        },
        {
          path: 'guardrails',
          element: (
            <RequireAdmin>
              {gatedPage(['guardrails'], () => import('./pages/guardrails/GuardrailsPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'agent-evals',
          element: gatedPage(['agentEvals'], () => import('./pages/agent-evals/AgentEvalsPage')),
        },
        {
          path: 'compliance-checks',
          element: gatedPage(['complianceChecks'], () => import('./pages/compliance-checks/ComplianceChecksPage')),
        },
        {
          path: 'operation-quality',
          element: gatedPage(['operationQuality'], () => import('./pages/operation-quality/OperationQualityPage')),
        },
        {
          path: 'personal-automations',
          element: gatedPage(['personalAutomations'], () => import('./pages/personal-automations/PersonalAutomationsPage')),
        },
        {
          path: 'personal-automation-schedules',
          element: gatedPage(['personalAutomationSchedules'], () => import('./pages/personal-automation-schedules/PersonalAutomationSchedulesPage')),
        },
        {
          path: 'asset-transfers',
          element: (
            <RequireAdmin>
              {gatedPage(['assetTransfers'], () => import('./pages/asset-transfers/AssetTransfersPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'run-presets',
          element: gatedPage(['runPresets'], () => import('./pages/run-presets/RunPresetsPanel')),
        },
        {
          path: 'change-ledger',
          element: gatedPage(['changeLedger'], () => import('./pages/change-ledger/ChangeLedgerPanel')),
        },
        {
          path: 'employee-duty',
          element: (
            <RequireAdmin>
              {gatedPage(['employeeDuty'], () => import('./pages/employee-duty/EmployeeDutyPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'bulk-ops',
          element: gatedPage(['bulkOps'], () => import('./pages/bulk-ops/BulkOpsPanel')),
        },
        {
          path: 'memory-governance',
          element: (
            <RequireAdmin>
              {gatedPage(['memoryGov'], () => import('./pages/memory-hub/governance/MemoryGovernancePanel'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'settings/llm-gateway',
          element: (
            <RequireAdmin>
              {gatedPage(['llmGateway'], () => import('./pages/settings/llm-gateway/LlmGatewayPanel'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'notification-templates',
          element: (
            <RequireAdmin>
              {gatedPage([], () => import('./pages/notification-templates/NotificationTemplatesPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'evidence-packs',
          element: (
            <RequireAdmin>
              {gatedPage([], () => import('./pages/evidence-packs/EvidencePacksPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'inbound-triggers',
          element: (
            <RequireAdmin>
              {gatedPage([], () => import('./pages/inbound-triggers/InboundTriggersPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'sandbox-policies',
          element: (
            <RequireAdmin>
              {gatedPage([], () => import('./pages/sandbox-policies/SandboxPoliciesPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'ops-briefing',
          element: (
            <RequireAdmin>
              {gatedPage([], () => import('./pages/ops-briefing/OpsBriefingPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'maintenance-windows',
          element: gatedPage([], () => import('./pages/maintenance-windows/MaintenanceWindowsPage')),
        },
        {
          path: 'env-promotion',
          element: (
            <RequireAdmin>
              {gatedPage(['orchestration'], () => import('./pages/env-promotion/EnvPromotionPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'delivery-diagnostics',
          element: (
            <RequireAdmin>
              {gatedPage([], () => import('./pages/delivery-diagnostics/DeliveryDiagnosticsPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'model-presets',
          element: gatedPage([], () => import('./pages/model-presets/ModelPresetsPage')),
        },
        {
          path: 'governance/change-impact',
          element: (
            <RequireAdmin>
              {gatedPage([], () => import('./pages/change-impact/BlastRadiusPage'))}
            </RequireAdmin>
          ),
        },
        {
          path: 'shared-sessions/:token',
          element: gatedPage([], () => import('./pages/shared-session/SharedSessionViewPage')),
        },
        {
          path: 'permission-rules',
          element: gatedPage([], () => import('./pages/permission-rules/PermissionRulesPage')),
        },
        {
          path: 'briefing-schedules',
          element: gatedPage([], () => import('./pages/briefing-schedules/BriefingSchedulesPage')),
        },
        {
          path: 'agent-topic-bus',
          element: gatedPage([], () => import('./pages/agent-topic-bus/AgentTopicBusPage')),
        },
        {
          path: 'incident-war-room',
          element: gatedPage([], () => import('./pages/incident-war-room/IncidentWarRoomPage')),
        },
        {
          path: 'runbook-packs',
          element: gatedPage([], () => import('./pages/runbook-packs/RunbookPacksPage')),
        },
        {
          path: 'roundtables',
          element: gatedPage([], () => import('./pages/roundtables/RoundtableRoomPage')),
        },
        {
          path: 'chat-groups',
          element: gatedPage(['chatGroups'], () => import('./pages/chat-groups/ChatGroupsPage')),
        },
        {
          path: 'chat-groups/:groupId',
          element: gatedPage(['chatGroups'], () => import('./pages/chat-groups/ChatGroupsPage')),
        },
        {
          path: 'shift-roster',
          element: gatedPage(['shiftRoster'], () => import('./pages/shift-roster/ShiftRosterPage')),
        },
        {
          path: 'automation-rules',
          element: gatedPage(['automationRules'], () => import('./pages/automation-rules/AutomationRecipesAndRulesPage')),
        },
      ],
    },
  ],
  {
    future: {
      v7_relativeSplatPath: true,
    },
  },
);
