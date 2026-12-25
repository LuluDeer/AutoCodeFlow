// 本文件由 `scripts/gen-i18n-units.mjs` 生成（`npm run i18n:units`），请勿手改。
// 真值源：`src/locales/groups/bundle/*.ts` 的文件名；`shell` 由 i18n/index.ts 静态注册，不在加载器表里。
// 改词条请改 `src/locales/groups/<unit>.{zh,en}.ts` 后重跑 `npm run i18n:units`；不要直接改本文件。

export type I18nUnit =
  | 'employeeGoals'
  | 'triggerRuns'
  | 'memoryHub'
  | 'delegations'
  | 'knowledgeBase'
  | 'myCredentials'
  | 'skillHub'
  | 'workbenchPrefs'
  | 'offboarding'
  | 'aiFallback'
  | 'mcpServers'
  | 'a2aCallbacks'
  | 'employeeDigests'
  | 'approvalCenter'
  | 'agentAutonomy'
  | 'oncall'
  | 'approvalIm'
  | 'aiOps'
  | 'notificationPrefs'
  | 'agentPlan'
  | 'assetTransfers'
  | 'runPresets'
  | 'myTodo'
  | 'workbenchPins'
  | 'llmGateway'
  | 'memoryGov'
  | 'changeLedger'
  | 'bulkOps'
  | 'employeeDuty'
  | 'skillRecommend'
  | 'approvalDelegations'
  | 'shiftHandoff'
  | 'agentQuality'
  | 'accessReviews'
  | 'serviceRequestSla'
  | 'llmGatewaySpend'
  | 'kbShares'
  | 'incidentPostmortems'
  | 'eventFilter'
  | 'evalCandidatePool'
  | 'dataRetention'
  | 'costAttribution'
  | 'globalSearch'
  | 'promptLibrary'
  | 'docReview'
  | 'privacy'
  | 'meetingNotes'
  | 'kbIngest'
  | 'onboarding'
  | 'announcements'
  | 'kbIngestSchedules'
  | 'guardrails'
  | 'agentEvals'
  | 'shiftSwap'
  | 'userFeedback'
  | 'kbComments'
  | 'serviceRequests'
  | 'complianceChecks'
  | 'personalAutomations'
  | 'personalAutomationSchedules'
  | 'operationQuality'
  | 'shell'
  | 'shared'
  | 'rest'
  | 'sso'
  | 'notFound'
  | 'dashboard'
  | 'taskList'
  | 'taskTemplates'
  | 'taskForm'
  | 'taskDetail'
  | 'execDetail'
  | 'executions'
  | 'artifacts'
  | 'executorList'
  | 'executorInstall'
  | 'executorDetail'
  | 'users'
  | 'registry'
  | 'settings'
  | 'notificationSettings'
  | 'audit'
  | 'capabilities'
  | 'activationStats'
  | 'applicationList'
  | 'employeeList'
  | 'employeeDetail'
  | 'nodes'
  | 'projects'
  | 'projectDetail'
  | 'applicationDetail'
  | 'executorPackages'
  | 'sops'
  | 'workbench'
  | 'sopFromVideo'
  | 'agentSessions'
  | 'inbox'
  | 'orchestration'
  | 'costReport'
  | 'appAuthz'
  | 'approvalCosign'
  | 'executorNetworkPolicies'
  | 'kbRetrieval'
  | 'scim';

export type I18nUnitBundle = { zh: Record<string, string>; en: Record<string, string> };

/** 懒加载单元 → 双语 bundle 加载器（Vite 据此为每个单元产出一个独立 chunk）。 */
export const UNIT_LOADERS: Record<Exclude<I18nUnit, 'shell'>, () => Promise<I18nUnitBundle>> = {
  employeeGoals: () => import('../locales/groups/bundle/employeeGoals'),
  triggerRuns: () => import('../locales/groups/bundle/triggerRuns'),
  memoryHub: () => import('../locales/groups/bundle/memoryHub'),
  delegations: () => import('../locales/groups/bundle/delegations'),
  knowledgeBase: () => import('../locales/groups/bundle/knowledgeBase'),
  myCredentials: () => import('../locales/groups/bundle/myCredentials'),
  skillHub: () => import('../locales/groups/bundle/skillHub'),
  workbenchPrefs: () => import('../locales/groups/bundle/workbenchPrefs'),
  offboarding: () => import('../locales/groups/bundle/offboarding'),
  aiFallback: () => import('../locales/groups/bundle/aiFallback'),
  mcpServers: () => import('../locales/groups/bundle/mcpServers'),
  a2aCallbacks: () => import('../locales/groups/bundle/a2aCallbacks'),
  employeeDigests: () => import('../locales/groups/bundle/employeeDigests'),
  approvalCenter: () => import('../locales/groups/bundle/approvalCenter'),
  agentAutonomy: () => import('../locales/groups/bundle/agentAutonomy'),
  oncall: () => import('../locales/groups/bundle/oncall'),
  approvalIm: () => import('../locales/groups/bundle/approvalIm'),
  aiOps: () => import('../locales/groups/bundle/aiOps'),
  notificationPrefs: () => import('../locales/groups/bundle/notificationPrefs'),
  agentPlan: () => import('../locales/groups/bundle/agentPlan'),
  assetTransfers: () => import('../locales/groups/bundle/assetTransfers'),
  runPresets: () => import('../locales/groups/bundle/runPresets'),
  myTodo: () => import('../locales/groups/bundle/myTodo'),
  workbenchPins: () => import('../locales/groups/bundle/workbenchPins'),
  llmGateway: () => import('../locales/groups/bundle/llmGateway'),
  memoryGov: () => import('../locales/groups/bundle/memoryGov'),
  changeLedger: () => import('../locales/groups/bundle/changeLedger'),
  bulkOps: () => import('../locales/groups/bundle/bulkOps'),
  employeeDuty: () => import('../locales/groups/bundle/employeeDuty'),
  skillRecommend: () => import('../locales/groups/bundle/skillRecommend'),
  approvalDelegations: () => import('../locales/groups/bundle/approvalDelegations'),
  shiftHandoff: () => import('../locales/groups/bundle/shiftHandoff'),
  agentQuality: () => import('../locales/groups/bundle/agentQuality'),
  accessReviews: () => import('../locales/groups/bundle/accessReviews'),
  serviceRequestSla: () => import('../locales/groups/bundle/serviceRequestSla'),
  llmGatewaySpend: () => import('../locales/groups/bundle/llmGatewaySpend'),
  kbShares: () => import('../locales/groups/bundle/kbShares'),
  incidentPostmortems: () => import('../locales/groups/bundle/incidentPostmortems'),
  eventFilter: () => import('../locales/groups/bundle/eventFilter'),
  evalCandidatePool: () => import('../locales/groups/bundle/evalCandidatePool'),
  dataRetention: () => import('../locales/groups/bundle/dataRetention'),
  costAttribution: () => import('../locales/groups/bundle/costAttribution'),
  globalSearch: () => import('../locales/groups/bundle/globalSearch'),
  promptLibrary: () => import('../locales/groups/bundle/promptLibrary'),
  docReview: () => import('../locales/groups/bundle/docReview'),
  privacy: () => import('../locales/groups/bundle/privacy'),
  meetingNotes: () => import('../locales/groups/bundle/meetingNotes'),
  kbIngest: () => import('../locales/groups/bundle/kbIngest'),
  onboarding: () => import('../locales/groups/bundle/onboarding'),
  announcements: () => import('../locales/groups/bundle/announcements'),
  kbIngestSchedules: () => import('../locales/groups/bundle/kbIngestSchedules'),
  guardrails: () => import('../locales/groups/bundle/guardrails'),
  agentEvals: () => import('../locales/groups/bundle/agentEvals'),
  shiftSwap: () => import('../locales/groups/bundle/shiftSwap'),
  userFeedback: () => import('../locales/groups/bundle/userFeedback'),
  kbComments: () => import('../locales/groups/bundle/kbComments'),
  serviceRequests: () => import('../locales/groups/bundle/serviceRequests'),
  complianceChecks: () => import('../locales/groups/bundle/complianceChecks'),
  personalAutomations: () => import('../locales/groups/bundle/personalAutomations'),
  personalAutomationSchedules: () => import('../locales/groups/bundle/personalAutomationSchedules'),
  operationQuality: () => import('../locales/groups/bundle/operationQuality'),
  shared: () => import('../locales/groups/bundle/shared'),
  rest: () => import('../locales/groups/bundle/rest'),
  sso: () => import('../locales/groups/bundle/sso'),
  notFound: () => import('../locales/groups/bundle/notFound'),
  dashboard: () => import('../locales/groups/bundle/dashboard'),
  taskList: () => import('../locales/groups/bundle/taskList'),
  taskTemplates: () => import('../locales/groups/bundle/taskTemplates'),
  taskForm: () => import('../locales/groups/bundle/taskForm'),
  taskDetail: () => import('../locales/groups/bundle/taskDetail'),
  execDetail: () => import('../locales/groups/bundle/execDetail'),
  executions: () => import('../locales/groups/bundle/executions'),
  artifacts: () => import('../locales/groups/bundle/artifacts'),
  executorList: () => import('../locales/groups/bundle/executorList'),
  executorInstall: () => import('../locales/groups/bundle/executorInstall'),
  executorDetail: () => import('../locales/groups/bundle/executorDetail'),
  users: () => import('../locales/groups/bundle/users'),
  registry: () => import('../locales/groups/bundle/registry'),
  settings: () => import('../locales/groups/bundle/settings'),
  notificationSettings: () => import('../locales/groups/bundle/notificationSettings'),
  audit: () => import('../locales/groups/bundle/audit'),
  capabilities: () => import('../locales/groups/bundle/capabilities'),
  activationStats: () => import('../locales/groups/bundle/activationStats'),
  applicationList: () => import('../locales/groups/bundle/applicationList'),
  employeeList: () => import('../locales/groups/bundle/employeeList'),
  employeeDetail: () => import('../locales/groups/bundle/employeeDetail'),
  nodes: () => import('../locales/groups/bundle/nodes'),
  projects: () => import('../locales/groups/bundle/projects'),
  projectDetail: () => import('../locales/groups/bundle/projectDetail'),
  applicationDetail: () => import('../locales/groups/bundle/applicationDetail'),
  executorPackages: () => import('../locales/groups/bundle/executorPackages'),
  sops: () => import('../locales/groups/bundle/sops'),
  workbench: () => import('../locales/groups/bundle/workbench'),
  sopFromVideo: () => import('../locales/groups/bundle/sopFromVideo'),
  agentSessions: () => import('../locales/groups/bundle/agentSessions'),
  inbox: () => import('../locales/groups/bundle/inbox'),
  orchestration: () => import('../locales/groups/bundle/orchestration'),
  costReport: () => import('../locales/groups/bundle/costReport'),
  appAuthz: () => import('../locales/groups/bundle/appAuthz'),
  approvalCosign: () => import('../locales/groups/bundle/approvalCosign'),
  executorNetworkPolicies: () => import('../locales/groups/bundle/executorNetworkPolicies'),
  kbRetrieval: () => import('../locales/groups/bundle/kbRetrieval'),
  scim: () => import('../locales/groups/bundle/scim'),
};

/** 已登录壳层（MainLayout）挂载前必须就绪的单元：跨路由共享 + 静态不可达的存量键。 */
export const AUTH_SHELL_UNITS: readonly I18nUnit[] = ['shared', 'rest'];
