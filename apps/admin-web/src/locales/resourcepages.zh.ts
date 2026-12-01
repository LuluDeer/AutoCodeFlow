/**
 * 资源域（执行器 / 执行器详情 / 执行器包 / 注册表 / 应用 / 应用详情）本轮新增文案 · 中文。
 *
 * 为什么不直接写进 `locales/zh.ts` / `en.ts`：那两个文件是 lead 独占的本轮共享
 * 字典，多个切片并行会互相踩。这里沿用 `pages/retry-chain.ts` 已确立的
 * 「运行时资源注册」先例（`i18n.addResourceBundle(lng, 'translation', …)`）：
 * 字典文件零改动，key 仍然中英成对、仍然经过 `t()` 查表（不是硬编码中文）。
 *
 * 命名空间：`resPg.*`（resource pages）。消费方在本切片六个页面内。
 * 由 lead 在 `locales/zh.ts` / `locales/en.ts` 静态 spread（与 diagwb / diagfail 同法）。
 */

// 运行时注册（与 pages/retry-chain.ts 同一先例）：字典文件本身零改动，
// key 仍中英成对并经 t() 查表。import 顺序保证 i18n 实例先完成 init。

const RESOURCE_PAGES_ZH = {
  // ── 执行器列表 ──
  'resPg.execList.panelTitle': '执行器清单',
  'resPg.execList.panelSub': '在线状态、资源水位与在跑任务',
  'resPg.execList.onlineOf': '在线 {{online}} / {{total}}',
  'resPg.execList.cardHint': '卡片视图与表格同一数据源，切换只改呈现',

  // ── 执行器详情 ──
  'resPg.execDetail.summary.heartbeat': '最后心跳',
  'resPg.execDetail.summary.load': '负载水位',
  'resPg.execDetail.summary.running': '在跑任务',
  'resPg.execDetail.summary.noHeartbeat': '无心跳',
  'resPg.execDetail.summary.notReported': '未上报',
  'resPg.execDetail.summary.loadHint': 'CPU {{cpu}} · 内存 {{mem}}',
  'resPg.execDetail.summary.runningHint': '上限 {{max}}',
  'resPg.execDetail.summary.misses': '连续心跳失败 {{count}}',
  'resPg.execDetail.panelTitle': '执行器属性',
  'resPg.execDetail.panelSub': '标有快照的字段为进页时活性上报快照，刷新更新',

  // ── 执行器包 ──
  'resPg.execPkg.panelTitle': '运行时包',
  'resPg.execPkg.panelSub': '支持上传、版本管理与一键推送到调度机节点',
  'resPg.execPkg.countOf': '共 {{count}} 个包',
  'resPg.execPkg.fleet': '机队执行器版本',
  'resPg.execPkg.fleetDrift': '版本漂移',

  // ── 注册表 ──
  'resPg.registry.copy': '复制命令',

  // ── 应用列表 ──
  'resPg.appList.panelTitle': '应用清单',
  'resPg.appList.panelSub': '源码、运行时与部署状态',
  'resPg.appList.running': '运行中 {{count}}',
  'resPg.appList.totalLabel': '应用总数',
  'resPg.appList.scope': '当前项目内全部应用',
  'resPg.appList.runningLabel': '运行中应用',
  'resPg.appList.failed': '失败 {{count}}',
  'resPg.appList.failedLabel': '失败应用',

  // ── 应用详情 ──
  'resPg.appDetail.summary.version': '当前版本',
  'resPg.appDetail.summary.runtime': '运行时',
  'resPg.appDetail.summary.status': '状态',
};


export default RESOURCE_PAGES_ZH;
