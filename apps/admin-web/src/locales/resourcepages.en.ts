/**
 * 资源域本轮新增文案 · 英文。与 `resourcepages.zh.ts` 严格成对（key 集合一致），
 * 由 lead 在 `locales/zh.ts` / `locales/en.ts` 静态 spread。
 *
 * 纪律：只翻译文案，不改 key；缺失的 key 由守卫测试 `i18n-key-parity` 抓出。
 */

// 运行时注册（与 pages/retry-chain.ts 同一先例）：字典文件本身零改动，
// key 仍中英成对并经 t() 查表。import 顺序保证 i18n 实例先完成 init。

const RESOURCE_PAGES_EN = {
  // ── Executor list ──
  'resPg.execList.panelTitle': 'Executors',
  'resPg.execList.panelSub': 'Online state, resource headroom and running tasks',
  'resPg.execList.onlineOf': '{{online}} / {{total}} online',
  'resPg.execList.cardHint': 'Card view shares one data source with the table; switching only changes presentation',

  // ── Executor detail ──
  'resPg.execDetail.summary.heartbeat': 'Last heartbeat',
  'resPg.execDetail.summary.load': 'Load',
  'resPg.execDetail.summary.running': 'Running tasks',
  'resPg.execDetail.summary.noHeartbeat': 'No heartbeat',
  'resPg.execDetail.summary.notReported': 'Not reported',
  'resPg.execDetail.summary.loadHint': 'CPU {{cpu}} · memory {{mem}}',
  'resPg.execDetail.summary.runningHint': 'Limit {{max}}',
  'resPg.execDetail.summary.misses': '{{count}} consecutive heartbeat misses',
  'resPg.execDetail.panelTitle': 'Executor attributes',
  'resPg.execDetail.panelSub': 'Fields marked as snapshot come from the last liveness report; refresh to update',

  // ── Executor packages ──
  'resPg.execPkg.panelTitle': 'Runtime packages',
  'resPg.execPkg.panelSub': 'Upload, manage versions and push to scheduler nodes',
  'resPg.execPkg.countOf': '{{count}} packages',
  'resPg.execPkg.fleet': 'Fleet executor versions',
  'resPg.execPkg.fleetDrift': 'Version drift',

  // ── Registry ──
  'resPg.registry.copy': 'Copy command',

  // ── Application list ──
  'resPg.appList.panelTitle': 'Applications',
  'resPg.appList.panelSub': 'Source, runtime and deployment state',
  'resPg.appList.running': '{{count}} running',
  'resPg.appList.totalLabel': 'Total apps',
  'resPg.appList.scope': 'All applications in this project',
  'resPg.appList.runningLabel': 'Running apps',
  'resPg.appList.failed': '{{count}} failed',
  'resPg.appList.failedLabel': 'Failed apps',

  // ── Application detail ──
  'resPg.appDetail.summary.version': 'Version',
  'resPg.appDetail.summary.runtime': 'Runtime',
  'resPg.appDetail.summary.status': 'Status',
};


export default RESOURCE_PAGES_EN;
