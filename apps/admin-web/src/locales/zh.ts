// i18n 中文词条**总汇（barrel）**——只给「需要全量字典」的场景用：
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
import employeeGoals from './groups/employeeGoals.zh';
import triggerRuns from './groups/triggerRuns.zh';
import memoryHub from './groups/memoryHub.zh';
import delegations from './groups/delegations.zh';
import knowledgeBase from './groups/knowledgeBase.zh';
import myCredentials from './groups/myCredentials.zh';
import skillHub from './groups/skillHub.zh';
import workbenchPrefs from './groups/workbenchPrefs.zh';
import offboarding from './groups/offboarding.zh';
import aiFallback from './groups/aiFallback.zh';
import mcpServers from './groups/mcpServers.zh';
import a2aCallbacks from './groups/a2aCallbacks.zh';
import employeeDigests from './groups/employeeDigests.zh';
import approvalCenter from './groups/approvalCenter.zh';
import agentAutonomy from './groups/agentAutonomy.zh';
import oncall from './groups/oncall.zh';
import approvalIm from './groups/approvalIm.zh';
import aiOps from './groups/aiOps.zh';
import notificationPrefs from './groups/notificationPrefs.zh';
import agentPlan from './groups/agentPlan.zh';
import assetTransfers from './groups/assetTransfers.zh';
import runPresets from './groups/runPresets.zh';
import myTodo from './groups/myTodo.zh';
import workbenchPins from './groups/workbenchPins.zh';
import llmGateway from './groups/llmGateway.zh';
import memoryGov from './groups/memoryGov.zh';
import changeLedger from './groups/changeLedger.zh';
import bulkOps from './groups/bulkOps.zh';
import employeeDuty from './groups/employeeDuty.zh';
import automationRules from './groups/automationRules.zh';
import shiftRoster from './groups/shiftRoster.zh';
import skillRecommend from './groups/skillRecommend.zh';
import approvalDelegations from './groups/approvalDelegations.zh';
import agentQuality from './groups/agentQuality.zh';
import accessReviews from './groups/accessReviews.zh';
import approvalCosign from './groups/approvalCosign.zh';
import executorNetworkPolicies from './groups/executorNetworkPolicies.zh';
import kbRetrieval from './groups/kbRetrieval.zh';
import scim from './groups/scim.zh';
import loopGuard from './groups/loopGuard.zh';
import modelRouting from './groups/modelRouting.zh';
import llmGatewaySpend from './groups/llmGatewaySpend.zh';
import kbShares from './groups/kbShares.zh';
import incidentPostmortems from './groups/incidentPostmortems.zh';
import eventFilter from './groups/eventFilter.zh';
import evalCandidatePool from './groups/evalCandidatePool.zh';
import dataRetention from './groups/dataRetention.zh';
import costAttribution from './groups/costAttribution.zh';
import globalSearch from './groups/globalSearch.zh';
import docReview from './groups/docReview.zh';
import privacy from './groups/privacy.zh';
import kbIngest from './groups/kbIngest.zh';
import kbIngestSchedules from './groups/kbIngestSchedules.zh';
import guardrails from './groups/guardrails.zh';
import agentEvals from './groups/agentEvals.zh';
import complianceChecks from './groups/complianceChecks.zh';
import personalAutomations from './groups/personalAutomations.zh';
import personalAutomationSchedules from './groups/personalAutomationSchedules.zh';
import operationQuality from './groups/operationQuality.zh';
import chatGroups from './groups/chatGroups.zh';
import employeeDay from './groups/employeeDay.zh';
import employeeOnboarding from './groups/employeeOnboarding.zh';
import shell from './groups/shell.zh';
import shared from './groups/shared.zh';
import rest from './groups/rest.zh';
import sso from './groups/sso.zh';
import notFound from './groups/notFound.zh';
import dashboard from './groups/dashboard.zh';
import taskList from './groups/taskList.zh';
import taskTemplates from './groups/taskTemplates.zh';
import taskForm from './groups/taskForm.zh';
import taskDetail from './groups/taskDetail.zh';
import execDetail from './groups/execDetail.zh';
import executions from './groups/executions.zh';
import artifacts from './groups/artifacts.zh';
import executorList from './groups/executorList.zh';
import executorInstall from './groups/executorInstall.zh';
import executorDetail from './groups/executorDetail.zh';
import executor from './groups/executor.zh';
import users from './groups/users.zh';
import registry from './groups/registry.zh';
import settings from './groups/settings.zh';
import notificationSettings from './groups/notificationSettings.zh';
import audit from './groups/audit.zh';
import capabilities from './groups/capabilities.zh';
import activationStats from './groups/activationStats.zh';
import applicationList from './groups/applicationList.zh';
import employeeList from './groups/employeeList.zh';
import employeeDetail from './groups/employeeDetail.zh';
import nodes from './groups/nodes.zh';
import projects from './groups/projects.zh';
import projectDetail from './groups/projectDetail.zh';
import applicationDetail from './groups/applicationDetail.zh';
import executorPackages from './groups/executorPackages.zh';
import sops from './groups/sops.zh';
import workbench from './groups/workbench.zh';
import sopFromVideo from './groups/sopFromVideo.zh';
import agentSessions from './groups/agentSessions.zh';
import inbox from './groups/inbox.zh';
import orchestration from './groups/orchestration.zh';
import costReport from './groups/costReport.zh';
import appAuthz from './groups/appAuthz.zh';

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
