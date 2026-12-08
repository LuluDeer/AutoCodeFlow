// AUTO-GENERATED（i18n 按路由分包，F1 web-perf 2026-12-01）。请勿手改。
//
// 每个单元 = 一个「按需装载」的双语词条包（zh+en 同块）。`shell` 是首屏同步
// 注册的那一份，不在本表里（它由 i18n/index.ts 静态 import，保证首帧就有键）。
// 其余单元由 router.tsx 的 RouteI18nGate 在对应路由渲染前 await 装载。

export type I18nUnit =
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
  | 'projects'
  | 'projectDetail'
  | 'applicationDetail'
  | 'executorPackages'
  | 'sops'
  | 'workbench'
  | 'sopFromVideo'
  | 'agentSessions'
  | 'inbox';

export type I18nUnitBundle = { zh: Record<string, string>; en: Record<string, string> };

/** 懒加载单元 → 双语 bundle 加载器（Vite 据此为每个单元产出一个独立 chunk）。 */
export const UNIT_LOADERS: Record<Exclude<I18nUnit, 'shell'>, () => Promise<I18nUnitBundle>> = {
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
  projects: () => import('../locales/groups/bundle/projects'),
  projectDetail: () => import('../locales/groups/bundle/projectDetail'),
  applicationDetail: () => import('../locales/groups/bundle/applicationDetail'),
  executorPackages: () => import('../locales/groups/bundle/executorPackages'),
  sops: () => import('../locales/groups/bundle/sops'),
  workbench: () => import('../locales/groups/bundle/workbench'),
  sopFromVideo: () => import('../locales/groups/bundle/sopFromVideo'),
  agentSessions: () => import('../locales/groups/bundle/agentSessions'),
  inbox: () => import('../locales/groups/bundle/inbox'),
};

/** 已登录壳层（MainLayout）挂载前必须就绪的单元：跨路由共享 + 静态不可达的存量键。 */
export const AUTH_SHELL_UNITS: readonly I18nUnit[] = ['shared', 'rest'];
