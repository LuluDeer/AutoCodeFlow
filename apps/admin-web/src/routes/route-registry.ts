// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1002 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * UX-AUDIT / NAV-UNIFY: 路由与角色的**单一事实源**。
 *
 * 侧栏、命令面板、路由守卫都从本模块的 ROUTES 派生：
 *   1. 页面是否存在（`ROUTES`）；
 *   2. 角色是否可见（`adminOnly`）；
 *   3. 是否出现在侧栏（`shellVisible`）；
 *   4. 是否出现在命令面板（`palette`）。
 *
 * 旧实现把 USER_SHELL_PATHS / ADMIN_SHELL_PATHS 另写一份 Set，命令面板只看
 * adminOnly，于是 USER 能从 ⌘K 跳到侧栏没有、进入后 403 的页面。现在
 * `paletteRoutes()` 与 `shellMenuRoutes()` 共用 `roleVisibleRoutes()` 这一个
 * 角色可见集合；确需「面板可达但侧栏不显」的页面，显式写 `shellVisible: []`，
 * 不再靠另一份隐藏 Set 表达。
 */
import type { ReactNode } from 'react';

export type Role = 'admin' | 'user';

/** 页面在侧栏/命令面板共享的一条描述（i18n key，渲染处用 t() 求值）。 */
export interface RouteDescriptor {
  /** 真实路由路径（与 router.tsx 的 path 一致）。 */
  path: string;
  /** 侧栏标签 i18n key。 */
  labelKey: string;
  /** 命令面板描述 i18n key（无侧栏文案时复用 labelKey）。 */
  descriptionKey: string;
  /** 图标节点（命令面板/侧栏共用，调用方传入以避免本模块依赖 antd 图标）。 */
  icon?: ReactNode;
  /** 是否登记为侧栏候选（最终仍由 shellVisible 决定）。 */
  sidebar: boolean;
  /** 是否出现在命令面板「管理页面」分组。 */
  palette: boolean;
  /** 是否仅管理员可见（侧栏过滤 + 命令面板过滤 + 路由守卫口径）。 */
  adminOnly: boolean;
  /**
   * 侧栏可见角色。省略 = 沿用 `sidebar`；`[]` = 面板可达但侧栏不显（显式声明，
   * 仅供产品确需深链入口的 ADMIN 页使用）；数组 = 仅列出的角色可见。
   * USER 的命令面板也消费它，确保「⌘K 可达」不超出「侧栏可见」。
   */
  shellVisible?: boolean | readonly Role[];
  /**
   * 追加的可见角色门槛（默认所有登录用户）。当前仅 adminOnly 在使用，
   * 保留字段便于未来「仅某项目角色可见」页面接入而不改消费方。
   */
  roles?: readonly Role[];
}

/** 全站页面注册表。顺序即命令面板/侧栏的默认展示顺序（分组由消费方决定）。 */
export const ROUTES: readonly RouteDescriptor[] = [
  {
    path: '/workbench',
    labelKey: 'nav.workbench',
    descriptionKey: 'palette.pageNav.workbenchDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/client-employees',
    labelKey: 'nav.clientEmployees',
    descriptionKey: 'palette.pageNav.clientEmployeesDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/dashboard',
    labelKey: 'nav.dashboard',
    descriptionKey: 'palette.pageNav.dashboardDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
    shellVisible: ['admin'],
  },
  {
    path: '/tasks',
    labelKey: 'nav.tasks',
    descriptionKey: 'palette.pageNav.tasksDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
    shellVisible: ['admin'],
  },
  {
    path: '/task-templates',
    labelKey: 'nav.taskTemplates',
    descriptionKey: 'palette.pageNav.taskTemplatesDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
    shellVisible: ['admin'],
  },
  {
    path: '/artifacts',
    labelKey: 'nav.artifacts',
    descriptionKey: 'palette.pageNav.artifactsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
    shellVisible: ['admin'],
  },
  {
    path: '/executions',
    labelKey: 'nav.executions',
    descriptionKey: 'palette.pageNav.executionsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  // UX-AUDIT：/inbox 对业务人员开放（只读），此前仅命令面板可见且误标 adminOnly，
  // 侧栏无入口 ⇒ ApprovalQueueCard 把用户引到「找不到」的页面。现在统一为全角色可见。
  {
    path: '/inbox',
    labelKey: 'inbox.title',
    descriptionKey: 'inbox.description',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  // R40 企业高频页面（侧栏/命令面板与 router.tsx 同步登记；label/description 都在预载 shell 单元）
  {
    path: '/employee-goals',
    labelKey: 'nav.employeeGoals',
    descriptionKey: 'palette.pageNav.employeeGoalsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/employee-delegations',
    labelKey: 'nav.employeeDelegations',
    descriptionKey: 'palette.pageNav.employeeDelegationsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/knowledge-base',
    labelKey: 'nav.knowledgeBase',
    descriptionKey: 'palette.pageNav.knowledgeBaseDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/skill-hub',
    labelKey: 'nav.skillHub',
    descriptionKey: 'palette.pageNav.skillHubDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/me/credentials',
    labelKey: 'nav.myCredentials',
    descriptionKey: 'palette.pageNav.myCredentialsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    // R39：我的第三方授权（员工自助查看/撤销本人授权，USER 与 ADMIN 均可访问）。
    path: '/me/authorizations',
    labelKey: 'nav.myAuthorizations',
    descriptionKey: 'palette.pageNav.myAuthorizationsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/employee-digests',
    labelKey: 'nav.employeeDigests',
    descriptionKey: 'palette.pageNav.employeeDigestsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/approval-center',
    labelKey: 'nav.approvalCenter',
    descriptionKey: 'palette.pageNav.approvalCenterDesc',
    sidebar: true,
    palette: true,
    // W41-A：审批中心对 USER 开放（后端按「本人拥有或生效委托覆盖」收窄可见集，
    // 无委托的普通用户只看到自己发起的待办），不再是 ADMIN-only 页面。
    adminOnly: false,
  },
  {
    path: '/oncall',
    labelKey: 'nav.oncall',
    descriptionKey: 'palette.pageNav.oncallDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/me/notification-prefs',
    labelKey: 'nav.notificationPrefs',
    descriptionKey: 'palette.pageNav.notificationPrefsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/me/agent-autonomy',
    labelKey: 'nav.agentAutonomy',
    descriptionKey: 'palette.pageNav.agentAutonomyDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/me/todo',
    labelKey: 'nav.myTodo',
    descriptionKey: 'palette.pageNav.myTodoDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/asset-transfers',
    labelKey: 'nav.assetTransfers',
    descriptionKey: 'palette.pageNav.assetTransfersDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/run-presets',
    labelKey: 'nav.runPresets',
    descriptionKey: 'palette.pageNav.runPresetsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/change-ledger',
    labelKey: 'nav.changeLedger',
    descriptionKey: 'palette.pageNav.changeLedgerDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/employee-duty',
    labelKey: 'nav.employeeDuty',
    descriptionKey: 'palette.pageNav.employeeDutyDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/bulk-ops',
    labelKey: 'nav.bulkOps',
    descriptionKey: 'palette.pageNav.bulkOpsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/workbench-pins',
    labelKey: 'nav.workbenchPins',
    descriptionKey: 'palette.pageNav.workbenchPinsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  // R43 Wave 6：企业场景十切片入口。
  {
    path: '/approval-delegations',
    labelKey: 'nav.approvalDelegations',
    descriptionKey: 'palette.pageNav.approvalDelegationsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/search',
    labelKey: 'nav.globalSearch',
    descriptionKey: 'palette.pageNav.globalSearchDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/kb-ingest',
    labelKey: 'nav.kbIngest',
    descriptionKey: 'palette.pageNav.kbIngestDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/doc-review',
    labelKey: 'nav.docReview',
    descriptionKey: 'palette.pageNav.docReviewDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/kb-ingest-schedules',
    labelKey: 'nav.kbIngestSchedules',
    descriptionKey: 'palette.pageNav.kbIngestSchedulesDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/guardrails',
    labelKey: 'nav.guardrails',
    descriptionKey: 'palette.pageNav.guardrailsDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/agent-evals',
    labelKey: 'nav.agentEvals',
    descriptionKey: 'palette.pageNav.agentEvalsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/compliance-checks',
    labelKey: 'nav.complianceChecks',
    descriptionKey: 'palette.pageNav.complianceChecksDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/operation-quality',
    labelKey: 'nav.operationQuality',
    descriptionKey: 'palette.pageNav.operationQualityDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/personal-automations',
    labelKey: 'nav.personalAutomations',
    descriptionKey: 'palette.pageNav.personalAutomationsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/personal-automation-schedules',
    labelKey: 'nav.personalAutomationSchedules',
    descriptionKey: 'palette.pageNav.personalAutomationSchedulesDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/agent-quality',
    labelKey: 'nav.agentQuality',
    descriptionKey: 'palette.pageNav.agentQualityDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/access-reviews',
    labelKey: 'nav.accessReviews',
    descriptionKey: 'palette.pageNav.accessReviewsDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/cost-attribution',
    labelKey: 'nav.costAttribution',
    descriptionKey: 'palette.pageNav.costAttributionDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/data-retention',
    labelKey: 'nav.dataRetention',
    descriptionKey: 'palette.pageNav.dataRetentionDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/incident-postmortems',
    labelKey: 'nav.incidentPostmortems',
    descriptionKey: 'palette.pageNav.incidentPostmortemsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/kb-shares',
    labelKey: 'nav.kbShares',
    descriptionKey: 'palette.pageNav.kbSharesDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/llm-gateway/spend',
    labelKey: 'nav.llmGatewaySpend',
    descriptionKey: 'palette.pageNav.llmGatewaySpendDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/llm-gateway/routing-variants',
    labelKey: 'nav.modelRouting',
    descriptionKey: 'palette.pageNav.modelRoutingDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/settings/loop-guard',
    labelKey: 'nav.loopGuard',
    descriptionKey: 'palette.pageNav.loopGuardDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/agent-evals/candidates',
    labelKey: 'nav.evalCandidatePool',
    descriptionKey: 'palette.pageNav.evalCandidatePoolDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/scim',
    labelKey: 'nav.scim',
    descriptionKey: 'palette.pageNav.scimDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/kb-retrieval',
    labelKey: 'nav.kbRetrieval',
    descriptionKey: 'palette.pageNav.kbRetrievalDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/executor-network-policies',
    labelKey: 'nav.executorNetworkPolicies',
    descriptionKey: 'palette.pageNav.executorNetworkPoliciesDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/privacy',
    labelKey: 'nav.privacy',
    descriptionKey: 'palette.pageNav.privacyDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/memory-governance',
    labelKey: 'nav.memoryGov',
    descriptionKey: 'palette.pageNav.memoryGovDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/settings/llm-gateway',
    labelKey: 'nav.llmGateway',
    descriptionKey: 'palette.pageNav.llmGatewayDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/mcp-servers',
    labelKey: 'nav.mcpServers',
    descriptionKey: 'palette.pageNav.mcpServersDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/a2a-callbacks',
    labelKey: 'nav.a2aCallbacks',
    descriptionKey: 'palette.pageNav.a2aCallbacksDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/executors',
    labelKey: 'nav.executors',
    descriptionKey: 'palette.pageNav.executorsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
    shellVisible: ['admin'],
  },
  {
    path: '/nodes',
    labelKey: 'nav.nodes',
    descriptionKey: 'palette.pageNav.nodesDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/executor-packages',
    labelKey: 'nav.executorPackages',
    descriptionKey: 'palette.pageNav.executorPackagesDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/applications',
    labelKey: 'nav.applications',
    descriptionKey: 'palette.pageNav.applicationsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
    shellVisible: ['admin'],
  },
  {
    path: '/employees',
    labelKey: 'nav.employees',
    descriptionKey: 'palette.pageNav.employeesDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/employee-desk/:employeeId/day',
    labelKey: 'nav.employeesDetail',
    descriptionKey: 'palette.pageNav.employeesDesc',
    sidebar: false,
    palette: false,
    adminOnly: true,
  },
  {
    path: '/employees/:id',
    labelKey: 'nav.employeesDetail',
    descriptionKey: 'palette.pageNav.employeesDesc',
    sidebar: false,
    palette: false,
    adminOnly: true,
  },
  // P4-C 编排图可视化：列表为 ADMIN 侧栏入口；详情与 run 页为深链（命令面板不给出非法 :id）。
  {
    path: '/orchestration-graphs',
    labelKey: 'nav.orchestrationGraphs',
    descriptionKey: 'palette.pageNav.orchestrationGraphsDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/orchestration-graphs/:id',
    labelKey: 'nav.orchestrationGraphs',
    descriptionKey: 'palette.pageNav.orchestrationGraphsDesc',
    sidebar: false,
    palette: false,
    adminOnly: true,
  },
  {
    path: '/orchestration-runs/:id',
    labelKey: 'nav.orchestrationGraphs',
    descriptionKey: 'palette.pageNav.orchestrationGraphsDesc',
    sidebar: false,
    palette: false,
    adminOnly: true,
  },
  // P1 S4 待裁决视图：ADMIN-only，与员工详情同域；通过员工详情角标/深链进入。
  {
    path: '/employee-decisions',
    labelKey: 'nav.employeeDecisions',
    descriptionKey: 'palette.pageNav.employeeDecisionsDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  // Phase 2 配额层管理：ADMIN-only，与员工管理同域（侧栏资源组 + 命令面板可达）。
  {
    path: '/employee-quota-layers',
    labelKey: 'nav.employeeQuotaLayers',
    descriptionKey: 'palette.pageNav.employeeQuotaLayersDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  // P3-C / D-39 成本可见：ADMIN-only 只读报表，与员工域同组（侧栏资源组 + 命令面板可达）。
  {
    path: '/employee-cost-report',
    labelKey: 'nav.employeeCostReport',
    descriptionKey: 'palette.pageNav.employeeCostReportDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  // Wave 40 · W40-12「我的用量」：员工本人 / 主管可达，**不进** ADMIN-only 集合
  // （底座读面是 `GET /employees/:id/usage/self`，USER 起）。
  {
    path: '/employee-my-usage',
    labelKey: 'nav.employeeMyUsage',
    descriptionKey: 'palette.pageNav.employeeMyUsageDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/registry',
    labelKey: 'nav.registry',
    descriptionKey: 'palette.pageNav.registryDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
    shellVisible: ['admin'],
  },
  {
    path: '/users',
    labelKey: 'nav.users',
    descriptionKey: 'palette.pageNav.usersDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/projects',
    labelKey: 'nav.projects',
    descriptionKey: 'palette.pageNav.projectsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
    shellVisible: ['admin'],
  },
  {
    path: '/audit',
    labelKey: 'nav.audit',
    descriptionKey: 'palette.pageNav.auditDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/capabilities',
    labelKey: 'nav.capabilities',
    descriptionKey: 'palette.pageNav.capabilitiesDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/activation-stats',
    labelKey: 'nav.activationStats',
    descriptionKey: 'palette.pageNav.activationStatsDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/notifications',
    labelKey: 'nav.notifications',
    descriptionKey: 'palette.pageNav.notificationsDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/notification-templates',
    labelKey: 'nav.notificationTemplates',
    descriptionKey: 'palette.pageNav.notificationTemplatesDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
    roles: ['admin'],
  },
  {
    path: '/evidence-packs',
    labelKey: 'nav.evidencePacks',
    descriptionKey: 'palette.pageNav.evidencePacksDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
    roles: ['admin'],
  },
  {
    path: '/inbound-triggers',
    labelKey: 'nav.inboundTriggers',
    descriptionKey: 'palette.pageNav.inboundTriggersDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
    roles: ['admin'],
  },
  {
    path: '/sandbox-policies',
    labelKey: 'nav.sandboxPolicies',
    descriptionKey: 'palette.pageNav.sandboxPoliciesDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
    roles: ['admin'],
  },
  {
    path: '/settings',
    labelKey: 'nav.settings',
    descriptionKey: 'palette.pageNav.settingsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/sops',
    labelKey: 'nav.sops',
    descriptionKey: 'palette.pageNav.sopsDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/agent-sessions',
    labelKey: 'nav.agents',
    descriptionKey: 'palette.pageNav.agentsDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/agent-grants',
    labelKey: 'nav.agentGrants',
    descriptionKey: 'palette.pageNav.agentGrantsDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  // 以下页面已上线但属于深链/向导页：面板显式标记 shellVisible: [] —— ADMIN 可达，
  // 侧栏不渲染重复入口；USER 由 adminOnly 直接挡在门外。
  {
    path: '/sops/from-video',
    labelKey: 'nav.fromVideo',
    descriptionKey: 'palette.pageNav.fromVideoDesc',
    sidebar: false,
    palette: true,
    adminOnly: true,
    shellVisible: [],
  },
  {
    path: '/executors/install',
    labelKey: 'nav.executorInstall',
    descriptionKey: 'palette.pageNav.executorInstallDesc',
    sidebar: false,
    palette: true,
    adminOnly: true,
    shellVisible: [],
  },
  // 动态段用 router.tsx 的 path 模式登记；palette=false（命令面板无法给出合法的 :id）。
  {
    path: '/ops-briefing',
    labelKey: 'nav.opsBriefing',
    descriptionKey: 'palette.pageNav.opsBriefingDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
  },
  {
    path: '/maintenance-windows',
    labelKey: 'nav.maintenanceWindows',
    descriptionKey: 'palette.pageNav.maintenanceWindowsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
    shellVisible: ['admin'],
  },
  {
    path: '/env-promotion',
    labelKey: 'nav.envPromotion',
    descriptionKey: 'palette.pageNav.envPromotionDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
    roles: ['admin'],
  },
  {
    path: '/delivery-diagnostics',
    labelKey: 'nav.deliveryDiagnostics',
    descriptionKey: 'palette.pageNav.deliveryDiagnosticsDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
    roles: ['admin'],
  },
  {
    path: '/model-presets',
    labelKey: 'nav.modelPresets',
    descriptionKey: 'palette.pageNav.modelPresetsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
  },
  {
    path: '/governance/change-impact',
    labelKey: 'nav.changeImpact',
    descriptionKey: 'palette.pageNav.changeImpactDesc',
    sidebar: true,
    palette: true,
    adminOnly: true,
    roles: ['admin'],
  },
  {
    path: '/shared-sessions/:token',
    labelKey: 'nav.sharedSession',
    descriptionKey: 'palette.pageNav.sharedSessionDesc',
    sidebar: false,
    palette: false,
    adminOnly: false,
  },
  {
    path: '/tasks/:id/edit',
    labelKey: 'nav.taskEdit',
    descriptionKey: 'palette.pageNav.taskEditDesc',
    sidebar: false,
    palette: false,
    adminOnly: false,
  },
  {
    path: '/permission-rules',
    labelKey: 'nav.permissionRules',
    descriptionKey: 'palette.pageNav.permissionRulesDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
    shellVisible: ['admin'],
  },
  {
    path: '/briefing-schedules',
    labelKey: 'nav.briefingSchedules',
    descriptionKey: 'palette.pageNav.briefingSchedulesDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
    shellVisible: ['admin'],
  },
  {
    path: '/agent-topic-bus',
    labelKey: 'nav.agentTopicBus',
    descriptionKey: 'palette.pageNav.agentTopicBusDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
    shellVisible: ['admin'],
  },
  {
    path: '/incident-war-room',
    labelKey: 'nav.incidentWarRoom',
    descriptionKey: 'palette.pageNav.incidentWarRoomDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
    shellVisible: ['admin', 'user'],
  },
  {
    path: '/runbook-packs',
    labelKey: 'nav.runbookPacks',
    descriptionKey: 'palette.pageNav.runbookPacksDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
    shellVisible: ['admin', 'user'],
  },
  {
    path: '/roundtables',
    labelKey: 'nav.roundtables',
    descriptionKey: 'palette.pageNav.roundtablesDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
    shellVisible: ['admin', 'user'],
  },
  {
    path: '/chat-groups',
    labelKey: 'nav.chatGroups',
    descriptionKey: 'palette.pageNav.chatGroupsDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
    shellVisible: ['admin', 'user'],
  },
  {
    path: '/shift-roster',
    labelKey: 'nav.shiftRoster',
    descriptionKey: 'palette.pageNav.shiftRosterDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
    shellVisible: ['admin', 'user'],
  },
  {
    path: '/automation-rules',
    labelKey: 'nav.automationRules',
    descriptionKey: 'palette.pageNav.automationRulesDesc',
    sidebar: true,
    palette: true,
    adminOnly: false,
    shellVisible: ['admin', 'user'],
  },
];

/** 路径 → 描述符，便于按路径查角色门槛。 */
export const ROUTE_BY_PATH: ReadonlyMap<string, RouteDescriptor> = new Map(
  ROUTES.map((route) => [route.path, route]),
);

/** 判断一条路由是否仅管理员可见（未登记的路由按「可公开导航」处理）。 */
export function isAdminOnlyRoute(path: string): boolean {
  return ROUTE_BY_PATH.get(path)?.adminOnly === true;
}

/** 判断一条路由是否存在于注册表。 */
export function isKnownRoute(path: string): boolean {
  return ROUTE_BY_PATH.has(path);
}

/** 角色可见集合：侧栏与命令面板共用的唯一入口。 */
function roleVisibleRoutes(isAdmin: boolean): readonly RouteDescriptor[] {
  return ROUTES.filter((route) =>
    route.roles
      ? route.roles.includes(isAdmin ? 'admin' : 'user')
      : isAdmin || !route.adminOnly,
  );
}

/** 侧栏可见性：省略 shellVisible 时沿用 sidebar；显式数组按角色判定。 */
function shellVisibleFor(route: RouteDescriptor, isAdmin: boolean): boolean {
  if (route.shellVisible === undefined) return route.sidebar;
  if (Array.isArray(route.shellVisible)) {
    return route.shellVisible.includes(isAdmin ? 'admin' : 'user');
  }
  return route.shellVisible && route.sidebar;
}

/** 侧栏可展示的路由（按角色过滤；调用方再按自定义分组决定渲染层级）。 */
export function menuRoutes(isAdmin: boolean): readonly RouteDescriptor[] {
  return roleVisibleRoutes(isAdmin).filter((route) => route.sidebar);
}

/** 命令面板可导航的路由：与侧栏共享角色可见集合，杜绝 USER 跳进 ADMIN 死路。 */
export function paletteRoutes(isAdmin: boolean): readonly RouteDescriptor[] {
  return roleVisibleRoutes(isAdmin).filter(
    (route) => route.palette && (isAdmin || shellVisibleFor(route, false)),
  );
}

/** admin-only 路径集合（供仍在按 key 过滤的旧代码/测试对齐，避免再写死一份）。 */
export const ADMIN_ONLY_PATHS: ReadonlySet<string> = new Set(
  ROUTES.filter((route) => route.adminOnly).map((route) => route.path),
);

/**
 * ADMIN 侧栏的业务动线分组（顺序即侧栏顺序；空组由消费方跳过）。
 *
 * 2026-11-30 IA-v2：按 docs/POSITIONING.md 的 SOP 主线重排，取代旧的
 * 「自动化 / 辅助 / 节点 / 治理 / 系统」技术分组。工作台是独立首项叶子，
 * 不进分组；其余页面按「执行 → SOP → 资源 → 系统」四域归类。
 * 所有 URL 不变；deep-link 向导页（从视频建 SOP / 安装执行器）保持
 * `shellVisible: []`，只在命令面板可达，避免侧栏重复入口。
 */
export const ADMIN_SHELL_GROUPS: ReadonlyArray<{
  key: string;
  labelKey: string;
  paths: readonly string[];
}> = [
  // 执行中心：总览（待审批/失败/运行中/最近执行）→ 待办 → 执行记录 → 任务 → 产物 → 会话。
  {
    key: 'g-adm-exec',
    labelKey: 'nav.group.execution',
    paths: [
      '/dashboard',
      '/ops-briefing',
      '/briefing-schedules',
      '/incident-war-room',
      '/roundtables',
      '/chat-groups',
      '/inbox',
      '/executions',
      '/tasks',
      '/artifacts',
      '/orchestration-graphs',
      '/agent-sessions',
      '/agent-grants',
      '/approval-center',
      '/oncall',
      '/shift-roster',
      '/maintenance-windows',
      '/me/agent-autonomy',
      '/me/todo',
      '/bulk-ops',
      '/workbench-pins',
      '/memory-governance',
      '/employee-digests',
      // R43 Wave 6：日常协作面归入执行中心。
      '/approval-delegations',
      '/kb-ingest-schedules',
      '/guardrails',
      '/agent-evals',
      '/compliance-checks',
      '/personal-automations',
      '/personal-automation-schedules',
      '/operation-quality',
      '/search',
    ],
  },
  // SOP 主线：SOP 定义与任务模板同域，模板不再是「自动化」下的孤立项。
  {
    key: 'g-adm-sop',
    labelKey: 'nav.group.sop',
    paths: [
      '/sops',
      '/runbook-packs',
      '/automation-rules',
      '/task-templates',
      '/knowledge-base',
      '/run-presets',
      // R43 Wave 6：知识沉淀与复用（网页导入 / 文档复审 / 团队提示词库）。
      '/kb-ingest',
      '/doc-review',
    ],
  },
  // 资源：能跑 SOP 的机器/注册能力与已部署应用。
  {
    key: 'g-adm-res',
    labelKey: 'nav.group.resources',
    paths: [
      '/executors',
      '/nodes',
      '/client-employees',
      '/registry',
      '/applications',
      '/employees',
      '/employee-decisions',
      '/employee-quota-layers',
      '/employee-cost-report',
      '/employee-my-usage',
      '/executor-packages',
      '/employee-goals',
      '/employee-delegations',
      '/asset-transfers',
      '/employee-duty',
    ],
  },
  // 系统：管理与治理面（原「治理」并入此处，不再单独占一级）。
  {
    key: 'g-adm-sys',
    labelKey: 'nav.group.system',
    paths: [
      '/settings',
      '/settings/loop-guard',
      '/users',
      '/notifications',
      '/notification-templates',
      '/audit',
      '/projects',
      '/capabilities',
      '/skill-hub',
      '/activation-stats',
      '/me/credentials',
      '/me/notification-prefs',
      '/mcp-servers',
      '/a2a-callbacks',
      '/agent-topic-bus',
      '/inbound-triggers',
      '/settings/llm-gateway',
      '/change-ledger',
      // R43 Wave 6：质量与合规治理面。
      '/agent-quality',
      '/access-reviews',
      '/privacy',
      '/cost-attribution',
      '/data-retention',
      '/evidence-packs',
      '/permission-rules',
      '/sandbox-policies',
      '/incident-postmortems',
      '/kb-shares',
      '/llm-gateway/spend',
      '/llm-gateway/routing-variants',
      '/agent-evals/candidates',
      '/env-promotion',
      '/delivery-diagnostics',
      '/model-presets',
      '/governance/change-impact',    ],
  },
];

/** 按角色返回真正渲染在侧栏的路由集合。 */
export function shellMenuRoutes(isAdmin: boolean): readonly RouteDescriptor[] {
  return roleVisibleRoutes(isAdmin).filter((route) =>
    shellVisibleFor(route, isAdmin),
  );
}

/**
 * 首页与菜单首项对齐：ADMIN / USER 都落 /workbench。
 *
 * 选择理由（IA-v2）：新侧栏第一项是「工作台」，且 docs/POSITIONING.md 定义工作台
 * 是业务人员把目标送进 SOP 管线的入口表单（不是平行产品线）。让 ADMIN 首帧也落
 * 工作台，菜单首项与实际落地页一致；ADMIN 的运维视角是紧随其后的「执行中心」，
 * 一次点击即可到达，不必把登录落地页拆成按角色两套语义。
 * role 由 GET /auth/profile 异步补齐，两角色同落一处，杜绝双跳。
 */
export function homePathForRole(_role: string | undefined): string {
  // 参数保留以兼容调用方签名（role 异步补齐前也要能决策），当前两角色同落工作台。
  void _role;
  return '/workbench';
}
