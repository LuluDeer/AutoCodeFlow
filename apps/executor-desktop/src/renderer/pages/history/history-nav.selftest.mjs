import { readFileSync } from 'node:fs';

const {
  nextHistoryIndex,
  isHistoryMenuKey,
  rovingHistoryIndex,
  formatDuration,
  statusTone,
  rowErrorSummary,
  isStaleRunning,
  historyDeepLinkFromDetail,
  resolveHistoryDeepLink,
  nextDrawerFocusIndex,
  recentSameTaskView,
  elapsedSinceText,
} = await import('./history-nav.ts');
const { normalizeTabSwitchDetail } = await import('../../tab-switch.ts');

const eq = (got, want, msg) => {
  if (got !== want) {
    throw new Error(`history-nav.selftest: ${msg} (got ${String(got)}, want ${String(want)})`);
  }
};

eq(nextHistoryIndex('ArrowDown', 0, 5), 1, 'ArrowDown 向下移动一行');
eq(nextHistoryIndex('ArrowDown', 4, 5), 4, 'ArrowDown 末行封顶不越界');
eq(nextHistoryIndex('ArrowUp', 3, 5), 2, 'ArrowUp 向上移动一行');
eq(nextHistoryIndex('ArrowUp', 0, 5), 0, 'ArrowUp 首行保底不越界');
eq(nextHistoryIndex('Home', 3, 5), 0, 'Home 跳转首行');
eq(nextHistoryIndex('End', 1, 5), 4, 'End 跳转末行');
eq(nextHistoryIndex('Enter', 1, 5), null, '非方向键不拦截');
eq(nextHistoryIndex('ArrowDown', 0, 0), null, '空列表返回 null');

// CR10-07：roving tabindex —— 选中行优先，其次最近焦点行，最后首行。
eq(rovingHistoryIndex('run-3', null, ['run-1', 'run-2', 'run-3']), 2, '选中行决定唯一 Tab 站');
eq(rovingHistoryIndex(null, 'run-2', ['run-1', 'run-2', 'run-3']), 1, '未选中时回退最近焦点行');
eq(rovingHistoryIndex(null, null, ['run-1', 'run-2']), 0, '无选中/焦点时首行可 Tab');
eq(rovingHistoryIndex('gone', 'run-2', ['run-1', 'run-2']), 1, '选中行被筛掉时回退焦点行');
eq(rovingHistoryIndex('gone', 'gone', ['run-1', 'run-2']), 0, '选中/焦点都不在列表时回退首行');
eq(rovingHistoryIndex(null, null, []), -1, '空列表返回 -1');
// CR10-07：行菜单快捷键识别（Shift+F10 / ContextMenu）。
eq(isHistoryMenuKey('F10', true), true, 'Shift+F10 打开行菜单');
eq(isHistoryMenuKey('ContextMenu', false), true, 'ContextMenu 键打开行菜单');
eq(isHistoryMenuKey('F10', false), false, '裸 F10 不拦截');
eq(isHistoryMenuKey('Enter', true), false, 'Enter 不误判为菜单键');

// CR10-07：页面接线（roving / 行菜单 / 错误重试 / 空态三态）静态锚点。
const historyPageSrc = readFileSync(new URL('../HistoryPage.tsx', import.meta.url), 'utf8');
const emptyStateSrc = readFileSync(new URL('./HistoryEmptyState.tsx', import.meta.url), 'utf8');
eq(historyPageSrc.includes('tabIndex={idx === activeRowIndex ? 0 : -1}'), true, '行按钮走 roving tabindex');
eq(historyPageSrc.includes('historyx-row-menu'), true, '每行动作区接入行菜单');
eq(historyPageSrc.includes('isHistoryMenuKey(e.key, e.shiftKey)'), true, '行按钮接 Shift+F10/ContextMenu');
eq(historyPageSrc.includes("tabIndex={-1}"), true, '行菜单 summary 不占 Tab 站');
eq(historyPageSrc.includes('historyx-error-retry') && historyPageSrc.includes("t('ui.retry')"), true, '加载失败有原位重试');
eq(emptyStateSrc.includes("t('history.empty.errorTitle')") && emptyStateSrc.includes("t('history.empty.noneTitle')"), true, '空态区分加载失败与无记录');
eq(emptyStateSrc.includes("t('history.empty.clearFilters')"), true, '筛选零命中提供清除筛选');

// 窄窗详情抽屉焦点环：末项 Tab→首项、首项 Shift+Tab→末项、焦点丢失到 body 回收。
eq(nextDrawerFocusIndex(4, 5, false), 0, '抽屉末项 Tab 回到首项');
eq(nextDrawerFocusIndex(0, 5, true), 4, '抽屉首项 Shift+Tab 回到末项');
eq(nextDrawerFocusIndex(-1, 5, false), 0, '焦点丢失到 body 时 Tab 回收到首项');
eq(nextDrawerFocusIndex(-1, 5, true), 4, '焦点丢失到 body 时 Shift+Tab 回收到末项');
eq(nextDrawerFocusIndex(2, 5, false), null, '抽屉中间项不拦截默认顺序');
eq(nextDrawerFocusIndex(2, 5, true), null, '抽屉中间项 Shift+Tab 不拦截');
eq(nextDrawerFocusIndex(0, 0, false), null, '空抽屉不拦截');

eq(formatDuration(undefined), '—', '缺失时长显示 —');
eq(formatDuration(500), '500ms', '毫秒档位');
eq(formatDuration(90_000), '1m 30s', '分钟档位');
eq(formatDuration(3_720_000), '1h 2m', '小时档位');
eq(statusTone('failed'), 'is-failed', '失败状态类');
eq(statusTone('running'), 'is-running', '运行中状态类');
eq(
  rowErrorSummary({ executionId: '1', taskId: 't', taskName: 'T', startTime: 1, status: 'failed', errorMessage: 'boom\n  detail' }, (c) => `exit ${c}`),
  'boom detail',
  '错误摘要压缩空白',
);
eq(
  rowErrorSummary({ executionId: '1', taskId: 't', taskName: 'T', startTime: 1, status: 'failed', exitCode: 2 }, (c) => `exit ${c}`),
  'exit 2',
  '无错误消息时回退退出码',
);
eq(
  isStaleRunning({ executionId: '1', taskId: 't', taskName: 'T', startTime: 1000, status: 'running' }, 1000 + 7 * 3600_000, 6 * 3600_000),
  true,
  '超阈值 running 标为僵死',
);

// T1/T3 白名单载荷：未知字段必须被剥掉（token / 错误报文 / 路径 / 原型污染）。
const hostile = JSON.parse('{"tab":"history","historyExecutionId":"exec-1","historyTaskQuery":"日报同步","historyStatusFilter":"failed","token":"SECRET","errorMessage":"/private/path leaked","filePath":"/etc/passwd","nested":{"admin":true},"__proto__":{"polluted":true}}');
const detail = normalizeTabSwitchDetail(hostile);
eq(JSON.stringify(Object.keys(detail).sort()),
  JSON.stringify(['historyExecutionId', 'historyStatusFilter', 'historyTaskQuery', 'tab']),
  '白名单只保留 tab + 三枚 history* 字段');
eq(detail.historyExecutionId, 'exec-1', '执行 ID 保留');
eq(detail.historyTaskQuery, '日报同步', '任务检索串保留');
eq(detail.historyStatusFilter, 'failed', '合法状态过滤保留');
eq({}.polluted, undefined, '原型污染字段不得进入全局对象');
eq(normalizeTabSwitchDetail({ tab: 'admin' }), null, '非法 tab 不切换');
eq(normalizeTabSwitchDetail({ tab: 'history', historyStatusFilter: 'bogus' }).historyStatusFilter,
  undefined, '非法状态过滤被剥');
eq(normalizeTabSwitchDetail({ tab: 'bogus' }), null, '未知 tab 被拒');
eq(normalizeTabSwitchDetail('history').tab, 'history', '纯字符串形态向后兼容');
eq(normalizeTabSwitchDetail({ tab: 'history', historyExecutionId: 'x'.repeat(257) }).historyExecutionId,
  undefined, '超长 ID 被拒绝');
// 两份白名单归一（tab-switch / history-nav）必须对同一 hostile 载荷给出同一结论。
const local = historyDeepLinkFromDetail(hostile);
eq(local.executionId, detail.historyExecutionId, '两份归一的 ID 口径一致');
eq(local.query, detail.historyTaskQuery, '两份归一的检索串口径一致');
eq(local.statusFilter, detail.historyStatusFilter, '两份归一的状态过滤口径一致');

// T3 深链命中：先按执行 ID，再按任务名，未知字段不影响命中。
const link = historyDeepLinkFromDetail({ ...hostile, extra: 'ignored' });
eq(link.executionId, 'exec-1', '深链取执行 ID');
eq(link.query, '日报同步', '深链取任务检索串');
const hit = resolveHistoryDeepLink([
  { executionId: 'exec-2', taskId: 't-1', taskName: '日报同步', startTime: 2 },
  { executionId: 'exec-1', taskId: 't-2', taskName: '别的任务', startTime: 1 },
], link);
eq(hit.executionId, 'exec-1', '执行 ID 优先命中具体那次执行');
const byName = resolveHistoryDeepLink([
  { executionId: 'exec-2', taskId: 't-1', taskName: '日报同步', startTime: 2 },
], { query: '日报同步' });
eq(byName.executionId, 'exec-2', '仅任务名时回落到最近一次同任务执行');
eq(historyDeepLinkFromDetail({ tab: 'status', historyExecutionId: 'e' }).executionId,
  undefined, '非 history 深链不命中');
eq(resolveHistoryDeepLink([], { executionId: 'pending' }).executionId,
  'pending', '数据未到达时保留待定位 ID');

// ── LG-02：「同任务最近」必须让人看出连续失败从哪里开始 ──────────────────
const MIN = 60_000;
const rec = (executionId, offsetMin, status, taskName = '日报') => ({
  executionId, taskId: 't-1', taskName, startTime: 1_000_000_000_000 - offsetMin * MIN,
  status,
});
// 夹具 A：同一任务最近 8 次全失败，更早有 1 次成功（间隔 3 天），成功之前又有失败。
const streak = [];
for (let i = 0; i < 8; i++) streak.push(rec(`f${i}`, i * 20, 'failed'));
streak.push(rec('s0', 8 * 20 + 3 * 24 * 60, 'success'));
streak.push(rec('x0', 8 * 20 + 3 * 24 * 60 + 30, 'failed'));
// 故意打乱输入顺序：派生必须自己排序，不依赖调用方。
const shuffled = [...streak].reverse();
const viewA = recentSameTaskView(shuffled, streak[0]);
eq(viewA.consecutiveFailures, 8, '连败计数：从最近一次往回数到非失败为止');
eq(viewA.rows.length, 5, '连败时列表 = 4 条近邻 + 1 条更早的成功');
eq(viewA.rows.filter((r) => r.status === 'failed').length, 4, '连败时只保留 4 条失败近邻');
eq(viewA.lastSuccess?.executionId, 's0', '追加的那条是更早的成功记录');
eq(viewA.rows.some((r) => r.executionId === streak[0].executionId), false, '列表不含当前选中项');
eq(viewA.rows.map((r) => r.executionId).join(','),
  'f1,f2,f3,f4,s0', '列表按时间倒序，成功锚点排在最后');
// 间隔方向：fromMs（早，上次成功）→ toMs（晚，当前选中项）。夹具里成功锚点
// 比选中项早 3 天 + 4 个失败间隔（80 分钟）→ 向下取整仍为 3 天。
eq(elapsedSinceText(viewA.lastSuccess.startTime, streak[0].startTime, { d: ' 天', h: ' 小时', m: ' 分钟' }),
  '3 天', '上次成功距当前选中项的间隔');

// 夹具 B：最近一次是成功 → 连败计数为 0；但选中项之前的 4 条近邻全是失败，
// 仍应追加更早的成功锚点（「这一次之前的上一次成功」同样有定位价值）。
const viewB = recentSameTaskView([...streak, rec('s1', -5, 'success')], rec('s1', -5, 'success'));
eq(viewB.consecutiveFailures, 0, '最近一次成功时连败计数为 0');
eq(viewB.rows.length, 5, '近邻全是失败时即使当前项成功也追加锚点');
eq(viewB.lastSuccess?.executionId, 's0', '追加的锚点是更早的那次成功');
eq(viewB.rows[0].executionId, 'f0', '近邻从当前项的下一条（更新→更早）开始');

// 夹具 C：失败与成功交错 → 连败只数到最近的成功为止，不追加锚点。
const mixed = [rec('a', 0, 'failed'), rec('b', 10, 'failed'), rec('c', 20, 'success'), rec('d', 30, 'failed')];
const viewC = recentSameTaskView(mixed, mixed[0]);
eq(viewC.consecutiveFailures, 2, '交错时连败计数在成功处停下');
eq(viewC.lastSuccess, null, '近邻含成功时不追加');

// 夹具 D：该任务从未成功过 → 不伪造锚点。
const never = [rec('n0', 0, 'failed'), rec('n1', 10, 'failed')];
const viewD = recentSameTaskView(never, never[0]);
eq(viewD.lastSuccess, null, '从未成功时不追加锚点');
eq(viewD.rows.length, 1, '只剩一条更早的失败');

// 夹具 E：当前项之后（更新）的执行不进「最近历史」；别的任务不混入。
const newer = [rec('new', -30, 'success'), ...streak];
const viewE = recentSameTaskView(newer, streak[0]);
eq(viewE.rows.some((r) => r.executionId === 'new'), false, '比当前项更新的执行不进列表');
eq(recentSameTaskView([...streak, rec('other', 1, 'failed', '别的任务')], streak[0]).rows.length, 5,
  '其它任务的记录不混入');

// 夹具 F：连败计数基于任务全量，而不是只看当前项之前（当前项不是最新一条时也成立）。
const viewF = recentSameTaskView(streak, streak[3]);
eq(viewF.consecutiveFailures, 8, '连败计数取任务的最新一次，不随选中项变化');
eq(viewF.rows[0].executionId, 'f4', '选中中间一条时近邻从它的下一条开始');

// 夹具 G：选中的是那条更早的成功 → 近邻为它之前的记录，不追加锚点。
const viewG = recentSameTaskView(streak, streak[8]);
eq(viewG.consecutiveFailures, 8, '选中旧的成功记录时连败计数仍反映当前状况');
eq(viewG.rows.map((r) => r.executionId).join(','), 'x0', '成功记录之前只有一条失败');

eq(elapsedSinceText(0, 59_000, { d: 'd', h: 'h', m: 'm' }), '', '不足 1 分钟不显示间隔');
eq(elapsedSinceText(0, 90_000, { d: 'd', h: 'h', m: 'm' }), '1m', '分钟档向下取整');
eq(elapsedSinceText(0, 3 * 60 * MIN, { d: 'd', h: 'h', m: 'm' }), '3h', '小时档');
eq(elapsedSinceText(0, 26 * 60 * MIN, { d: 'd', h: 'h', m: 'm' }), '1d', '超过一天按天向下取整');
eq(elapsedSinceText(0, 0, { d: 'd', h: 'h', m: 'm' }), '', '同一时刻不显示间隔');
eq(elapsedSinceText(10, 0, { d: 'd', h: 'h', m: 'm' }), '', '负间隔（数据异常）不显示');

console.log('history-nav selftest passed');
