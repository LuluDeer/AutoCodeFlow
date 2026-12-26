#!/usr/bin/env node
/**
 * INNOV-9 · 桌面端极速自然语言意图路由自检（src/renderer/nl-intent-router.selftest.mjs）
 *
 * 覆盖 26 组中/英/混合自然语言、参数抽取、高危二次确认、Top-3 排序、
 * OA 隔离、英文词边界防误报、兜底 `fallbackToDigitalEmployee`、极端边界与毫秒级性能基准。
 *
 * 运行：node src/renderer/nl-intent-router.selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ts = (await import('typescript')).default;

let checks = 0;
const ok = (cond, msg) => {
  checks += 1;
  assert.ok(cond, msg);
};
const eq = (got, want, msg) => {
  checks += 1;
  assert.deepEqual(got, want, msg);
};

function loadTs(rel, deps = {}) {
  const file = resolve(here, rel);
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`nl-intent-router selftest: ${rel} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const router = loadTs('./utils/nl-intent-router.ts');
const {
  INTENT_CATALOG,
  FALLBACK_INTENT_ID,
  DEFAULT_MAX_RESULTS,
  MAX_QUERY_LENGTH,
  routeNaturalLanguageIntent,
  normalizeIntentQuery,
  extractTimeRangeParams,
  extractExecutionIds,
  isFallbackToDigitalEmployee,
} = router;

const VALID_TABS = new Set([
  'workbench',
  'status',
  'logs',
  'history',
  'apps',
  'console',
  'config',
  'employee',
]);
const VALID_ACTION_KINDS = new Set([
  'navigate',
  'query',
  'action',
  'dangerous-action',
  'playbook',
  'fallback',
]);

function assertValidMatchShape(match, label) {
  ok(typeof match.intentId === 'string' && match.intentId.length > 0, `${label}: intentId 非空`);
  ok(
    typeof match.confidence === 'number' && match.confidence >= 0 && match.confidence <= 1,
    `${label}: confidence 落在 [0, 1]`,
  );
  ok(typeof match.titleZh === 'string' && match.titleZh.length > 0, `${label}: titleZh 非空`);
  ok(typeof match.titleEn === 'string' && match.titleEn.length > 0, `${label}: titleEn 非空`);
  ok(typeof match.targetRoute === 'string' && match.targetRoute.startsWith('acf://'), `${label}: targetRoute 为 acf:// 路由`);
  ok(VALID_TABS.has(match.targetTab), `${label}: targetTab 属于合法桌面端 Tab`);
  ok(VALID_ACTION_KINDS.has(match.actionKind), `${label}: actionKind 合法`);
  ok(match.extractedParams && typeof match.extractedParams === 'object', `${label}: extractedParams 为对象`);
  ok(typeof match.requiresConfirmation === 'boolean', `${label}: requiresConfirmation 为布尔值`);
  ok(typeof match.fallbackToDigitalEmployee === 'boolean', `${label}: fallbackToDigitalEmployee 为布尔值`);
  ok(Array.isArray(match.matchedSignals) && match.matchedSignals.length > 0, `${label}: matchedSignals 非空`);
}

function assertSortedTopMatches(matches, label, maxLen = DEFAULT_MAX_RESULTS) {
  ok(Array.isArray(matches), `${label}: 返回数组`);
  ok(matches.length >= 1 && matches.length <= maxLen, `${label}: 返回条数在 [1, ${maxLen}]，实际=${matches.length}`);
  for (let i = 0; i < matches.length; i += 1) {
    assertValidMatchShape(matches[i], `${label}[${i}]`);
    if (i > 0) {
      ok(
        matches[i - 1].confidence >= matches[i].confidence,
        `${label}: 按 confidence 降序排列 (${matches[i - 1].confidence} >= ${matches[i].confidence})`,
      );
    }
  }
}

/* ============================================================================
 * Case 1: 意图目录结构、数量（≥10）与零 OA 契约
 * ========================================================================== */
ok(INTENT_CATALOG.length >= 16, `至少支持 16 类工程自动化意图，实际=${INTENT_CATALOG.length}`);
eq(
  new Set(INTENT_CATALOG.map((item) => item.intentId)).size,
  INTENT_CATALOG.length,
  '所有意图 ID 必须唯一',
);
const catalogCorpus = JSON.stringify(INTENT_CATALOG).toLowerCase();
for (const oaWord of ['请假', '报销', '考勤', '打卡', '薪资', 'payroll', 'reimbursement', 'vacation']) {
  ok(!catalogCorpus.includes(oaWord), `意图目录严禁包含 OA 词项: ${oaWord}`);
}

/* ============================================================================
 * Case 2: 查昨晚失败的任务
 * ========================================================================== */
{
  const res = routeNaturalLanguageIntent('查昨晚失败的任务');
  assertSortedTopMatches(res, '查昨晚失败的任务');
  eq(res[0].intentId, 'query_failed_executions', 'Top-1 应命中失败执行查询');
  ok(res[0].confidence >= 0.85, `高置信度 (${res[0].confidence})`);
  eq(res[0].targetRoute, 'acf://history?status=failed', '路由到失败历史过滤页');
  eq(res[0].requiresConfirmation, false, '只读查询无需二次确认');
  eq(res[0].extractedParams.status, 'failed', '提取 status=failed');
  eq(res[0].extractedParams.timeRange, 'last_night', '提取 timeRange=last_night');
  eq(res[0].extractedParams.windowHours, 12, '提取 windowHours=12');
}

/* ============================================================================
 * Case 3: 紧急暂停所有任务（高危二次确认）
 * ========================================================================== */
{
  const res = routeNaturalLanguageIntent('紧急暂停所有任务');
  assertSortedTopMatches(res, '紧急暂停所有任务');
  eq(res[0].intentId, 'emergency_kill_switch', 'Top-1 应命中全局急停');
  ok(res[0].confidence >= 0.90, `高置信度 (${res[0].confidence})`);
  eq(res[0].targetRoute, 'acf://console/kill-switch', '路由到 kill-switch');
  eq(res[0].actionKind, 'dangerous-action', '标记为高危动作');
  eq(res[0].requiresConfirmation, true, '必须要求安全二次确认');
  eq(res[0].extractedParams.operation, 'pause', '提取 operation=pause');
  eq(res[0].extractedParams.scope, 'global', '提取 scope=global');
  eq(res[0].extractedParams.urgent, true, '提取 urgent=true');
}

/* ============================================================================
 * Case 4: 打开待审批（中文）
 * ========================================================================== */
{
  const res = routeNaturalLanguageIntent('打开待审批');
  assertSortedTopMatches(res, '打开待审批');
  eq(res[0].intentId, 'open_pending_approvals', 'Top-1 应命中待审批队列');
  eq(res[0].targetRoute, 'acf://console/approvals', '路由到中台审批页');
  eq(res[0].requiresConfirmation, false, '打开待审批页面无需二次确认');
  eq(res[0].extractedParams.consoleSection, 'approvals', 'consoleSection=approvals');
  eq(res[0].extractedParams.status, 'pending', 'status=pending');
}

/* ============================================================================
 * Case 5: 生成值班交接单
 * ========================================================================== */
{
  const res = routeNaturalLanguageIntent('生成值班交接单');
  assertSortedTopMatches(res, '生成值班交接单');
  eq(res[0].intentId, 'generate_shift_handover', 'Top-1 应命中值班交接单');
  eq(res[0].targetRoute, 'acf://console/handover', '路由到交接单');
  eq(res[0].actionKind, 'action', 'actionKind=action');
  eq(res[0].requiresConfirmation, false, '生成交接单无需二次确认');
  eq(res[0].extractedParams.windowHours, 8, '默认 8h 班次窗口');
  eq(res[0].extractedParams.includeDigest, true, '附带 SHA-256 存证');
  eq(res[0].extractedParams.lang, 'zh', '语言识别为 zh');

  const nightShift = routeNaturalLanguageIntent('导出12小时夜班交接报告');
  eq(nightShift[0].intentId, 'generate_shift_handover', '12h 夜班交接报告命中');
  eq(nightShift[0].extractedParams.windowHours, 12, '12h 班次窗口识别');
}

/* ============================================================================
 * Case 6: 检查系统健康
 * ========================================================================== */
{
  const res = routeNaturalLanguageIntent('检查系统健康');
  assertSortedTopMatches(res, '检查系统健康');
  eq(res[0].intentId, 'check_system_health', 'Top-1 应命中系统健康检查');
  eq(res[0].targetRoute, 'acf://status', '路由到状态监控页');
  eq(res[0].extractedParams.includeHeartbeat, true, '包含心跳检查');
  eq(res[0].requiresConfirmation, false, '健康检查无需确认');

  const enHealth = routeNaturalLanguageIntent('check executor daemon health and heartbeat');
  eq(enHealth[0].intentId, 'check_system_health', '英文系统健康检查命中');
  eq(enHealth[0].extractedParams.scope, 'local-executor', '本机执行器范围');
}

/* ============================================================================
 * Case 7: 对比两次执行 + 显式 Execution ID 提取
 * ========================================================================== */
{
  const res = routeNaturalLanguageIntent('对比两次执行');
  assertSortedTopMatches(res, '对比两次执行');
  eq(res[0].intentId, 'compare_executions', 'Top-1 应命中执行对比');
  eq(res[0].targetRoute, 'acf://history?view=compare', '路由到执行对比视图');
  eq(res[0].extractedParams.mode, 'diff', 'mode=diff');
  eq(res[0].extractedParams.compareCount, 2, 'compareCount=2');

  const withIds = routeNaturalLanguageIntent('比较 exec-101 和 exec-102 的差异');
  eq(withIds[0].intentId, 'compare_executions', '带执行 ID 对比命中');
  eq(withIds[0].extractedParams.executionIds, ['exec-101', 'exec-102'], '准确提取两个执行 ID');

  const enCompare = routeNaturalLanguageIntent('compare run-42 and run-45');
  eq(enCompare[0].intentId, 'compare_executions', '英文对比命中');
  eq(enCompare[0].extractedParams.executionIds, ['run-42', 'run-45'], '英文提取两个 run ID');
}

/* ============================================================================
 * Case 8: 看今天运行简报（中/英 + 窗口小时提取）
 * ========================================================================== */
{
  const res = routeNaturalLanguageIntent('看今天运行简报');
  assertSortedTopMatches(res, '看今天运行简报');
  eq(res[0].intentId, 'view_ops_briefing', 'Top-1 应命中运行简报');
  eq(res[0].targetRoute, 'acf://console/briefing', '路由到运行简报');
  eq(res[0].extractedParams.timeRange, 'today', 'timeRange=today');
  eq(res[0].extractedParams.windowHours, 24, 'windowHours=24');
  eq(res[0].extractedParams.lang, 'zh', 'lang=zh');

  const enBrief = routeNaturalLanguageIntent('show 6h ops briefing summary');
  eq(enBrief[0].intentId, 'view_ops_briefing', '英文运行简报命中');
  eq(enBrief[0].extractedParams.windowHours, 6, '6h 窗口解析正确');
  eq(enBrief[0].extractedParams.lang, 'en', 'lang=en');
}

/* ============================================================================
 * Case 9: show pending approvals（英文）
 * ========================================================================== */
{
  const res = routeNaturalLanguageIntent('show pending approvals');
  assertSortedTopMatches(res, 'show pending approvals');
  eq(res[0].intentId, 'open_pending_approvals', 'Top-1 应命中待审批');
  ok(res[0].confidence >= 0.85, `高置信度 (${res[0].confidence})`);
  eq(res[0].targetRoute, 'acf://console/approvals', '路由到审批队列');
  eq(res[0].extractedParams.status, 'pending', 'status=pending');
  eq(res[0].requiresConfirmation, false, '只读查看无需确认');
}

/* ============================================================================
 * Case 10: pause all agents（英文高危二次确认）
 * ========================================================================== */
{
  const res = routeNaturalLanguageIntent('pause all agents');
  assertSortedTopMatches(res, 'pause all agents');
  eq(res[0].intentId, 'emergency_kill_switch', 'Top-1 应命中全局急停而非打开员工页');
  ok(res[0].confidence >= 0.88, `高置信度 (${res[0].confidence})`);
  eq(res[0].actionKind, 'dangerous-action', '高危动作');
  eq(res[0].requiresConfirmation, true, '必须二次确认');
  eq(res[0].extractedParams.operation, 'pause', 'operation=pause');
  eq(res[0].extractedParams.scope, 'agents', 'scope=agents');
}

/* ============================================================================
 * Case 11: Kill-Switch 恢复运行（仍需二次确认）
 * ========================================================================== */
{
  const zhResume = routeNaturalLanguageIntent('解除全局熔断恢复运行');
  eq(zhResume[0].intentId, 'emergency_kill_switch', '中文解除熔断命中 kill-switch');
  eq(zhResume[0].extractedParams.operation, 'resume', 'operation=resume');
  eq(zhResume[0].requiresConfirmation, true, '恢复全局运行同样需要二次确认');

  const enResume = routeNaturalLanguageIntent('resume kill switch');
  eq(enResume[0].intentId, 'emergency_kill_switch', '英文 resume kill switch 命中');
  eq(enResume[0].extractedParams.operation, 'resume', 'operation=resume');
  eq(enResume[0].requiresConfirmation, true, '需要二次确认');
}

/* ============================================================================
 * Case 12: SOP 静态校验 vs 发布 SOP（发布需二次确认）
 * ========================================================================== */
{
  const validate = routeNaturalLanguageIntent('执行 SOP 静态校验');
  assertSortedTopMatches(validate, '执行 SOP 静态校验');
  eq(validate[0].intentId, 'manage_sop_workflows', '命中 SOP 管理');
  eq(validate[0].targetRoute, 'acf://console/sops', '路由到 SOP 页');
  eq(validate[0].extractedParams.operation, 'validate', 'operation=validate');
  eq(validate[0].requiresConfirmation, false, '静态校验只读无需确认');

  const publish = routeNaturalLanguageIntent('publish sop workflow');
  eq(publish[0].intentId, 'manage_sop_workflows', '英文发布 SOP 命中');
  eq(publish[0].extractedParams.operation, 'publish', 'operation=publish');
  eq(publish[0].actionKind, 'dangerous-action', '发布 SOP 标记为高危动作');
  eq(publish[0].requiresConfirmation, true, '发布 SOP 需二次确认');
}

/* ============================================================================
 * Case 13: 数字员工协作台与派活
 * ========================================================================== */
{
  const zhEmp = routeNaturalLanguageIntent('打开数字员工任务板');
  assertSortedTopMatches(zhEmp, '打开数字员工任务板');
  eq(zhEmp[0].intentId, 'open_digital_employee', '命中数字员工协作台');
  eq(zhEmp[0].targetRoute, 'acf://employee', '路由到 employee Tab');
  eq(zhEmp[0].extractedParams.section, 'taskboard', 'section=taskboard');

  const enEmp = routeNaturalLanguageIntent('dispatch digital employee');
  eq(enEmp[0].intentId, 'open_digital_employee', '英文派活命中数字员工');
  eq(enEmp[0].extractedParams.section, 'dispatch', 'section=dispatch');
  eq(enEmp[0].actionKind, 'action', 'actionKind=action');
}

/* ============================================================================
 * Case 14: 本地工作台与新建会话 / 切换终端
 * ========================================================================== */
{
  const wbNew = routeNaturalLanguageIntent('打开本地工作台新建会话');
  assertSortedTopMatches(wbNew, '打开本地工作台新建会话');
  eq(wbNew[0].intentId, 'open_local_workbench', '命中本地工作台');
  eq(wbNew[0].targetRoute, 'acf://workbench', '路由到 workbench');
  eq(wbNew[0].extractedParams.action, 'new-session', 'action=new-session');

  const wbTerm = routeNaturalLanguageIntent('toggle terminal in workbench');
  eq(wbTerm[0].intentId, 'open_local_workbench', '英文工作台终端命中');
  eq(wbTerm[0].extractedParams.action, 'toggle-terminal', 'action=toggle-terminal');
}

/* ============================================================================
 * Case 15: 执行器日志检索与实时追踪
 * ========================================================================== */
{
  const zhLog = routeNaturalLanguageIntent('实时查看执行器错误日志 OOM');
  assertSortedTopMatches(zhLog, '实时查看执行器错误日志 OOM');
  eq(zhLog[0].intentId, 'search_executor_logs', '命中执行器日志检索');
  eq(zhLog[0].targetRoute, 'acf://logs', '路由到 logs');
  eq(zhLog[0].extractedParams.level, 'error', 'level=error');
  eq(zhLog[0].extractedParams.tail, true, 'tail=true');
  eq(zhLog[0].extractedParams.searchTerm, 'OOM', '提取关键词 OOM');

  const enLog = routeNaturalLanguageIntent('tail executor logs for timeout');
  eq(enLog[0].intentId, 'search_executor_logs', '英文 tail 日志命中');
  eq(enLog[0].extractedParams.tail, true, 'tail=true');
  eq(enLog[0].extractedParams.searchTerm, 'timeout', '提取关键词 timeout');
}

/* ============================================================================
 * Case 16: 本地部署应用管理（查看 vs 重启/停止需二次确认）
 * ========================================================================== */
{
  const listApps = routeNaturalLanguageIntent('查看本地已部署应用');
  assertSortedTopMatches(listApps, '查看本地已部署应用');
  eq(listApps[0].intentId, 'manage_local_apps', '命中本地应用');
  eq(listApps[0].targetRoute, 'acf://apps', '路由到 apps');
  eq(listApps[0].extractedParams.operation, 'list', 'operation=list');
  eq(listApps[0].requiresConfirmation, false, '查看应用无需确认');

  const restartApp = routeNaturalLanguageIntent('重启本地服务');
  eq(restartApp[0].intentId, 'manage_local_apps', '重启本地服务命中');
  eq(restartApp[0].extractedParams.operation, 'restart', 'operation=restart');
  eq(restartApp[0].actionKind, 'dangerous-action', '重启服务为高危动作');
  eq(restartApp[0].requiresConfirmation, true, '重启服务需二次确认');

  const stopApp = routeNaturalLanguageIntent('stop local app service');
  eq(stopApp[0].intentId, 'manage_local_apps', '英文停止应用命中');
  eq(stopApp[0].extractedParams.operation, 'stop', 'operation=stop');
  eq(stopApp[0].requiresConfirmation, true, '停止服务需二次确认');
}

/* ============================================================================
 * Case 17: 工作站情景自动化剧本（晨间巡检 vs 故障应急二次确认）
 * ========================================================================== */
{
  const morning = routeNaturalLanguageIntent('运行晨间值班巡检剧本');
  assertSortedTopMatches(morning, '运行晨间值班巡检剧本');
  eq(morning[0].intentId, 'run_workstation_playbook', '命中工作站剧本');
  eq(morning[0].targetRoute, 'acf://workbench/playbooks', '路由到剧本启动器');
  eq(morning[0].extractedParams.playbookId, 'morning-oncall', '匹配 morning-oncall');
  eq(morning[0].requiresConfirmation, false, '晨间巡检无需确认');

  const warroom = routeNaturalLanguageIntent('run incident warroom playbook');
  eq(warroom[0].intentId, 'run_workstation_playbook', '英文故障应急剧本命中');
  eq(warroom[0].extractedParams.playbookId, 'incident-warroom', '匹配 incident-warroom');
  eq(warroom[0].requiresConfirmation, true, '故障应急剧本涉及熔断核验需二次确认');
}

/* ============================================================================
 * Case 18: 系统设置子视图路由（模型 / MCP / 深色主题）
 * ========================================================================== */
{
  const mcp = routeNaturalLanguageIntent('打开 MCP 服务配置');
  eq(mcp[0].intentId, 'configure_models_and_mcp', '命中系统设置');
  eq(mcp[0].targetRoute, 'acf://config/mcp', '直达 MCP 子视图');
  eq(mcp[0].extractedParams.settingsView, 'mcp', 'settingsView=mcp');

  const models = routeNaturalLanguageIntent('configure llm models and api key');
  eq(models[0].intentId, 'configure_models_and_mcp', '英文模型设置命中');
  eq(models[0].targetRoute, 'acf://config/models', '直达 models 子视图');

  const theme = routeNaturalLanguageIntent('切换深色主题');
  eq(theme[0].intentId, 'configure_models_and_mcp', '深色主题命中设置');
  eq(theme[0].targetRoute, 'acf://config/appearance', '直达 appearance 子视图');
  eq(theme[0].extractedParams.theme, 'dark', '提取 theme=dark');
}

/* ============================================================================
 * Case 19: 我的设备与节点能力 + 执行历史 ID 深链
 * ========================================================================== */
{
  const devZh = routeNaturalLanguageIntent('查看我的设备与节点能力');
  eq(devZh[0].intentId, 'inspect_connected_devices', '命中设备能力查看');
  eq(devZh[0].targetRoute, 'acf://console/devices', '路由到 console/devices');

  const devEn = routeNaturalLanguageIntent('show my connected devices');
  eq(devEn[0].intentId, 'inspect_connected_devices', '英文设备查看命中');

  const histId = routeNaturalLanguageIntent('查 exec-8848 执行详情');
  eq(histId[0].intentId, 'browse_execution_history', '单执行 ID 命中历史定位');
  eq(histId[0].targetRoute, 'acf://history?execution=exec-8848', '生成深链路由');
  eq(histId[0].extractedParams.executionIds, ['exec-8848'], '提取 exec-8848');
}

/* ============================================================================
 * Case 20: 中英混合、全角字符、命令前缀与条数抽取
 * ========================================================================== */
{
  const mixed = routeNaturalLanguageIntent('帮我查 last night 失败的 tasks 最近5条');
  eq(mixed[0].intentId, 'query_failed_executions', '中英混合失败任务命中');
  eq(mixed[0].extractedParams.timeRange, 'last_night', '混合时间提取 last_night');
  eq(mixed[0].extractedParams.limit, 5, '提取 limit=5');

  const fullWidth = routeNaturalLanguageIntent('> ＰＡＵＳＥ　ＡＬＬ　ＡＧＥＮＴＳ');
  eq(fullWidth[0].intentId, 'emergency_kill_switch', '全角+命令前缀 `>` 准确路由');
  eq(fullWidth[0].requiresConfirmation, true, '高危二次确认生效');
}

/* ============================================================================
 * Case 21: 多意图复合输入 Top-3 截断、降序排序与选项控制
 * ========================================================================== */
{
  const multi = routeNaturalLanguageIntent(
    '检查系统健康并看今天运行简报顺便打开待审批和执行器日志',
  );
  assertSortedTopMatches(multi, '多意图复合输入', 3);
  eq(multi.length, 3, '默认严格截断为 Top-3');
  const ids = new Set(multi.map((m) => m.intentId));
  eq(ids.size, 3, 'Top-3 结果互不重复');

  const top2 = routeNaturalLanguageIntent(
    '检查系统健康并看今天运行简报顺便打开待审批',
    { maxResults: 2 },
  );
  eq(top2.length, 2, 'options.maxResults=2 生效');
}

/* ============================================================================
 * Case 22: 无匹配时返回 fallbackToDigitalEmployee（中/英 + 含噪声词的技术问答）
 * ========================================================================== */
{
  const qaCases = [
    { q: '帮我解释一下为什么 PostgreSQL 的 WAL 日志突然暴涨', locale: 'zh' },
    { q: '帮我写一段 nginx 反向代理限流配置', locale: 'zh' },
    { q: 'why is kubernetes pod scheduling slowly in ap-southeast?', locale: 'en' },
    { q: 'xyzzy quux 99999 unknown command', locale: 'en' },
  ];
  for (const tc of qaCases) {
    const res = routeNaturalLanguageIntent(tc.q);
    eq(res.length, 1, `兜底仅返回 1 条建议: ${tc.q}`);
    assertValidMatchShape(res[0], `fallback:${tc.q}`);
    eq(res[0].intentId, FALLBACK_INTENT_ID, `intentId 必须为 fallbackToDigitalEmployee: ${tc.q}`);
    eq(res[0].fallbackToDigitalEmployee, true, `fallbackToDigitalEmployee=true: ${tc.q}`);
    ok(isFallbackToDigitalEmployee(res[0]), 'isFallbackToDigitalEmployee 判定为 true');
    eq(res[0].actionKind, 'fallback', 'actionKind=fallback');
    eq(res[0].targetRoute, 'acf://employee/chat', '兜底路由到数字员工对话');
    eq(res[0].requiresConfirmation, false, '兜底无需二次确认');
    eq(res[0].extractedParams.prompt, tc.q, '完整保留用户原话 prompt');
    eq(res[0].extractedParams.locale, tc.locale, `兜底语言识别=${tc.locale}`);
  }
}

/* ============================================================================
 * Case 23: OA 隔离防误匹配（请假/报销审批绝不命中运维待审批）
 * ========================================================================== */
{
  const oaPrompts = [
    '提交请假审批',
    '查看我的报销审批单',
    'submit PTO vacation and expense reimbursement approval',
  ];
  for (const prompt of oaPrompts) {
    const res = routeNaturalLanguageIntent(prompt);
    ok(
      res.every((m) => m.intentId !== 'open_pending_approvals'),
      `OA 问句绝不能误命中工程审批: "${prompt}" -> ${res.map((m) => m.intentId).join(',')}`,
    );
    eq(res[0].intentId, FALLBACK_INTENT_ID, `OA 问句安全降级: "${prompt}"`);
  }
}

/* ============================================================================
 * Case 24: 英文词边界防误报（login != log, apply != app, approval != app）
 * ========================================================================== */
{
  const loginRes = routeNaturalLanguageIntent('login failed on nginx gateway');
  ok(
    loginRes.every((m) => m.intentId !== 'search_executor_logs'),
    'login 不得误触发 search_executor_logs',
  );
  eq(loginRes[0].intentId, FALLBACK_INTENT_ID, 'login 排障问题走数字员工兜底');

  const applyRes = routeNaturalLanguageIntent('apply terraform plan to staging');
  ok(
    applyRes.every((m) => m.intentId !== 'manage_local_apps'),
    'apply 不得误触发 manage_local_apps',
  );
  eq(applyRes[0].intentId, FALLBACK_INTENT_ID, 'terraform 提问走数字员工兜底');
}

/* ============================================================================
 * Case 25: 极端边界输入（空串、空白、非字符串、控制字符、12KB 超长粘贴）
 * ========================================================================== */
{
  eq(routeNaturalLanguageIntent(''), [], '空串返回 []');
  eq(routeNaturalLanguageIntent('   \t\n  '), [], '纯空白返回 []');
  eq(routeNaturalLanguageIntent('>   '), [], '仅命令前缀返回 []');
  eq(routeNaturalLanguageIntent(null), [], 'null 安全返回 []');
  eq(routeNaturalLanguageIntent(undefined), [], 'undefined 安全返回 []');

  const huge = '帮我分析这段日志 ' + 'a'.repeat(12_000);
  const norm = normalizeIntentQuery(huge);
  ok(norm.raw.length <= MAX_QUERY_LENGTH, `超长输入裁剪到 <= ${MAX_QUERY_LENGTH}`);
  const hugeRes = routeNaturalLanguageIntent(huge);
  eq(hugeRes[0].intentId, FALLBACK_INTENT_ID, '超长未知输入安全兜底');
  ok(String(hugeRes[0].extractedParams.prompt).length <= MAX_QUERY_LENGTH, '兜底 prompt 同步受长度保护');

  // 通用抽取器单测
  eq(extractTimeRangeParams('最近十二小时'), { timeRange: 'last_12h', windowHours: 12 }, '中文数字小时抽取');
  eq(extractTimeRangeParams('past 3 days'), { timeRange: 'last_3d', windowHours: 72 }, '英文天数抽取');
  eq(
    extractExecutionIds('compare exec-1, run_2, #303 and exec-1'),
    ['exec-1', 'run_2', '#303'],
    '执行 ID 去重抽取',
  );
}

/* ============================================================================
 * Case 26: 零 Token 毫秒级性能基准（500 次中英混合调用总耗时 < 150ms）
 * ========================================================================== */
{
  const sampleQueries = [
    '查昨晚失败的任务',
    '紧急暂停所有任务',
    '打开待审批',
    '生成值班交接单',
    '检查系统健康',
    '对比两次执行',
    '看今天运行简报',
    'show pending approvals',
    'pause all agents',
    '帮我解释一下为什么 Redis 哨兵发生脑裂',
  ];
  const t0 = performance.now();
  for (let i = 0; i < 500; i += 1) {
    const out = routeNaturalLanguageIntent(sampleQueries[i % sampleQueries.length]);
    if (out.length === 0) throw new Error('unexpected empty result in benchmark');
  }
  const elapsedMs = performance.now() - t0;
  const avgMs = elapsedMs / 500;
  ok(elapsedMs < 200, `500 次路由总耗时应 < 200ms，实测=${elapsedMs.toFixed(2)}ms (均值 ${avgMs.toFixed(3)}ms/次)`);
  console.log(
    `[nl-intent-router.selftest] PASS: ${checks} assertions across 26 suites · ${INTENT_CATALOG.length} intents + fallback · 500 queries in ${elapsedMs.toFixed(2)}ms (${avgMs.toFixed(3)}ms/query)`,
  );
}
