// i18n 英文词条**总汇（barrel）**——只给「需要全量字典」的场景用：
//   · 测试/开发环境（i18n/index.ts 在 DEV 或 MODE=test 时同步注册全量，避免上千个
//     组件级用例因为缺少某个分组词条而渲染裸 key）；
//   · 构建期静态校验脚本（scripts/i18n-key-check.mjs 递归穿透本文件的相对导入取键集）。
//
// **生产首屏不走这里**：F1（web-perf 2026-12-01）把词条按路由拆成 33 个单元
// （拆分前 195.3 KB gz 全量进首屏，占首屏 31.6%）。首屏只同步注册
// `groups/shell.{zh,en}.ts`，其余单元由 src/i18n/units.generated.ts 的加载器在
// 路由挂载前动态 import（RouteI18nGate 先 await 再渲染，不闪 raw key）。
//
// 单一事实源 = src/locales/groups/<unit>.<lang>.ts。新增/修改词条请写进对应单元文件，
// 不要再写回本文件（本文件只做合并）。历史片段文件（diagfail.* / diagoffline.* /
// diaginbox.* / diagwb.* / resourcepages.*）的词条已并入各单元；若在片段文件里新增键，
// __tests__/first-paint-no-unused-vendor.test.ts 的「片段键 ⊆ 单元键」守卫会点名。
import employeeGoals from './groups/employeeGoals.en';
import triggerRuns from './groups/triggerRuns.en';
import memoryHub from './groups/memoryHub.en';
import delegations from './groups/delegations.en';
import knowledgeBase from './groups/knowledgeBase.en';
import myCredentials from './groups/myCredentials.en';
import skillHub from './groups/skillHub.en';
import workbenchPrefs from './groups/workbenchPrefs.en';
import offboarding from './groups/offboarding.en';
import aiFallback from './groups/aiFallback.en';
import mcpServers from './groups/mcpServers.en';
import a2aCallbacks from './groups/a2aCallbacks.en';
import employeeDigests from './groups/employeeDigests.en';
import approvalCenter from './groups/approvalCenter.en';
import agentAutonomy from './groups/agentAutonomy.en';
import oncall from './groups/oncall.en';
import approvalIm from './groups/approvalIm.en';
import aiOps from './groups/aiOps.en';
import notificationPrefs from './groups/notificationPrefs.en';
import agentPlan from './groups/agentPlan.en';
import assetTransfers from './groups/assetTransfers.en';
import runPresets from './groups/runPresets.en';
import myTodo from './groups/myTodo.en';
import workbenchPins from './groups/workbenchPins.en';
import llmGateway from './groups/llmGateway.en';
import memoryGov from './groups/memoryGov.en';
import changeLedger from './groups/changeLedger.en';
import bulkOps from './groups/bulkOps.en';
import employeeDuty from './groups/employeeDuty.en';
import automationRules from './groups/automationRules.en';
import shiftRoster from './groups/shiftRoster.en';
import skillRecommend from './groups/skillRecommend.en';
import approvalDelegations from './groups/approvalDelegations.en';
import agentQuality from './groups/agentQuality.en';
import accessReviews from './groups/accessReviews.en';
import approvalCosign from './groups/approvalCosign.en';
import executorNetworkPolicies from './groups/executorNetworkPolicies.en';
import kbRetrieval from './groups/kbRetrieval.en';
import scim from './groups/scim.en';
import loopGuard from './groups/loopGuard.en';
import modelRouting from './groups/modelRouting.en';
import llmGatewaySpend from './groups/llmGatewaySpend.en';
import kbShares from './groups/kbShares.en';
import incidentPostmortems from './groups/incidentPostmortems.en';
import eventFilter from './groups/eventFilter.en';
import evalCandidatePool from './groups/evalCandidatePool.en';
import dataRetention from './groups/dataRetention.en';
import costAttribution from './groups/costAttribution.en';
import globalSearch from './groups/globalSearch.en';
import docReview from './groups/docReview.en';
import privacy from './groups/privacy.en';
import kbIngest from './groups/kbIngest.en';
import kbIngestSchedules from './groups/kbIngestSchedules.en';
import guardrails from './groups/guardrails.en';
import agentEvals from './groups/agentEvals.en';
import complianceChecks from './groups/complianceChecks.en';
import personalAutomations from './groups/personalAutomations.en';
import personalAutomationSchedules from './groups/personalAutomationSchedules.en';
import operationQuality from './groups/operationQuality.en';
import chatGroups from './groups/chatGroups.en';
import employeeDay from './groups/employeeDay.en';
import employeeOnboarding from './groups/employeeOnboarding.en';
import shell from './groups/shell.en';
import shared from './groups/shared.en';
import rest from './groups/rest.en';
import sso from './groups/sso.en';
import notFound from './groups/notFound.en';
import dashboard from './groups/dashboard.en';
import taskList from './groups/taskList.en';
import taskTemplates from './groups/taskTemplates.en';
import taskForm from './groups/taskForm.en';
import taskDetail from './groups/taskDetail.en';
import execDetail from './groups/execDetail.en';
import executions from './groups/executions.en';
import artifacts from './groups/artifacts.en';
import executorList from './groups/executorList.en';
import executorInstall from './groups/executorInstall.en';
import executorDetail from './groups/executorDetail.en';
import executor from './groups/executor.en';
import users from './groups/users.en';
import registry from './groups/registry.en';
import settings from './groups/settings.en';
import notificationSettings from './groups/notificationSettings.en';
import audit from './groups/audit.en';
import capabilities from './groups/capabilities.en';
import activationStats from './groups/activationStats.en';
import applicationList from './groups/applicationList.en';
import employeeList from './groups/employeeList.en';
import employeeDetail from './groups/employeeDetail.en';
import nodes from './groups/nodes.en';
import projects from './groups/projects.en';
import projectDetail from './groups/projectDetail.en';
import applicationDetail from './groups/applicationDetail.en';
import executorPackages from './groups/executorPackages.en';
import sops from './groups/sops.en';
import workbench from './groups/workbench.en';
import sopFromVideo from './groups/sopFromVideo.en';
import agentSessions from './groups/agentSessions.en';
import inbox from './groups/inbox.en';
import orchestration from './groups/orchestration.en';
import costReport from './groups/costReport.en';
import appAuthz from './groups/appAuthz.en';

export default {
  ...shell,
  ...shared,
  ...rest,
  ...sso,
  ...notFound,
  ...dashboard,
  ...taskList,
  ...taskTemplates,
  ...taskForm,
  ...taskDetail,
  ...execDetail,
  ...executions,
  ...artifacts,
  ...executorList,
  ...executorInstall,
  ...executorDetail,
  ...executor,
  ...users,
  ...registry,
  ...settings,
  ...notificationSettings,
  ...audit,
  ...capabilities,
  ...activationStats,
  ...applicationList,
  ...employeeList,
  ...employeeDetail,
  ...nodes,
  ...projects,
  ...projectDetail,
  ...applicationDetail,
  ...executorPackages,
  ...sops,
  ...workbench,
  ...sopFromVideo,
  ...agentSessions,
  ...inbox,
  ...orchestration,
  ...costReport,
  ...appAuthz,
  ...employeeGoals,
  ...triggerRuns,
  ...memoryHub,
  ...delegations,
  ...knowledgeBase,
  ...myCredentials,
  ...skillHub,
  ...workbenchPrefs,
  ...offboarding,
  ...aiFallback,
  ...mcpServers,
  ...a2aCallbacks,
  ...employeeDigests,
  ...approvalCenter,
  ...agentAutonomy,
  ...oncall,
  ...approvalIm,
  ...aiOps,
  ...notificationPrefs,
  ...agentPlan,
  ...assetTransfers,
  ...runPresets,
  ...myTodo,
  ...workbenchPins,
  ...llmGateway,
  ...memoryGov,
  ...changeLedger,
  ...bulkOps,
  ...employeeDuty,
  ...automationRules,
  ...shiftRoster,
  ...skillRecommend,
  ...approvalDelegations,
  ...agentQuality,
  ...accessReviews,
  ...llmGatewaySpend,
  ...modelRouting,
  ...loopGuard,
  ...scim,
  ...kbRetrieval,
  ...executorNetworkPolicies,
  ...approvalCosign,
  ...kbShares,
  ...incidentPostmortems,
  ...eventFilter,
  ...evalCandidatePool,
  ...dataRetention,
  ...costAttribution,
  ...globalSearch,
  ...docReview,
  ...privacy,
  ...kbIngest,
  ...kbIngestSchedules,
  ...guardrails,
  ...agentEvals,
  ...complianceChecks,
  ...personalAutomations,
  ...personalAutomationSchedules,
  ...operationQuality,
  ...chatGroups,
  ...employeeDay,
  ...employeeOnboarding,
} as const;
