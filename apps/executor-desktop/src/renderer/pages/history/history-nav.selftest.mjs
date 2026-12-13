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
  pageHistoryUntilFound,
  DEEPLINK_PAGING_MAX_PAGES,
  nextDrawerFocusIndex,
  recentSameTaskView,
  elapsedSinceText,
  taskKeyOf,
  buildTaskOptions,
  terminalReasonOf,
  historyErrorView,
  isLongErrorMessage,
  statusChipTotals,
} = await import('./history-nav.ts');
const { historyWindowView, HISTORY_WINDOW_SIZE } = await import('./history-window.ts');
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

// ── PERF-05：300 行窗口边界（299/300/301/1000）与深链锚点 ─────────────
const windowLedger = Array.from({ length: 1000 }, (_, i) => ({
  executionId: `w${i}`,
  taskId: 't-window',
  taskName: i === 777 ? '唯一失败任务 777' : `任务 ${i}`,
  startTime: 1_000_000 - i,
}));
eq(HISTORY_WINDOW_SIZE, 300, 'PERF-05：窗口常量 300');
const w299 = historyWindowView(windowLedger, 299);
eq(w299.rows.length, 299, 'PERF-05：299 条全量渲染');
eq(w299.start, 0, 'PERF-05：299 条从第 1 条开始');
eq(w299.from, 1, 'PERF-05：299 条 from=1');
eq(w299.to, 299, 'PERF-05：299 条 to=299');
eq(w299.windowed, false, 'PERF-05：299 条未触发窗口');
const w300 = historyWindowView(windowLedger, 300);
eq(w300.rows.length, 300, 'PERF-05：300 条全量渲染');
eq(w300.start, 0, 'PERF-05：300 条从第 1 条开始');
eq(w300.windowed, false, 'PERF-05：300 条未触发窗口');
const w301 = historyWindowView(windowLedger, 301);
eq(w301.rows.length, 300, 'PERF-05：301 条只渲染 300 行');
eq(w301.start, 1, 'PERF-05：301 条窗口 = slice(1,301)');
eq(w301.from, 2, 'PERF-05：301 条说明从第 2 条起');
eq(w301.to, 301, 'PERF-05：301 条说明到第 301 条');
eq(w301.windowed, true, 'PERF-05：301 条触发窗口');
const w1000 = historyWindowView(windowLedger, 1000);
eq(w1000.rows.length, 300, 'PERF-05：1000 条只渲染 300 行');
eq(w1000.start, 700, 'PERF-05：1000 条窗口 = slice(700,1000)');
eq(w1000.rows[0].executionId, 'w700', 'PERF-05：窗口首行是第 701 条');
eq(w1000.rows[299].executionId, 'w999', 'PERF-05：窗口末行是第 1000 条');
eq(w1000.from, 701, 'PERF-05：1000 条说明从第 701 条起');
eq(w1000.to, 1000, 'PERF-05：1000 条说明到第 1000 条');
// 深链：默认窗口裁掉了目标行（w5），anchor 必须把它带回来（HD-07 不回归）。
const anchored = historyWindowView(windowLedger, 1000, 5);
eq(anchored.start, 0, 'PERF-05：深链锚点把窗口移到目标附近');
eq(anchored.rows[0].executionId, 'w0', 'PERF-05：深链锚点窗口从第 1 条开始');
eq(anchored.rows.some((row) => row.executionId === 'w5'), true, 'PERF-05：深链目标必须在渲染窗口内');
eq(anchored.windowed, true, 'PERF-05：深链锚点后仍只渲染 300 行');
// 搜索/筛选基于全量 ledger：唯一命中在第 778 条也必须能进入窗口。
const searchHits = windowLedger.filter((row) => row.taskName.includes('777'));
const searchView = historyWindowView(searchHits, 40);
eq(searchHits.length, 1, 'PERF-05：搜索命中全量记录（含首屏 40 条之外）');
eq(searchView.rows.length, 1, 'PERF-05：搜索后窗口按命中结果渲染');
eq(searchView.rows[0].executionId, 'w777', 'PERF-05：搜索命中第 778 条记录');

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
// PERF-05：窗口化接线与顶部/底部说明。
eq(historyPageSrc.includes('historyWindowView(ledger, visibleCount, windowAnchor)'), true, 'PERF-05：页面接入 300 行窗口纯函数');
eq((historyPageSrc.match(/<HistoryWindowNotice/g) ?? []).length, 2, 'PERF-05：顶部与底部各一条窗口说明');
eq(historyPageSrc.includes('setWindowAnchor(null)'), true, 'PERF-05：筛选/加载更早时释放窗口锚点');
const historyWindowSrc = readFileSync(new URL('./history-window.ts', import.meta.url), 'utf8');
eq(historyWindowSrc.includes('HISTORY_WINDOW_SIZE = 300'), true, 'PERF-05：窗口大小常量必须为 300');
const windowNoticeSrc = readFileSync(new URL('./HistoryWindowNotice.tsx', import.meta.url), 'utf8');
eq(windowNoticeSrc.includes("t('historyx.window.notice'"), true, 'PERF-05：说明文案走双语键');
eq(windowNoticeSrc.includes('historyx-window-note'), true, 'PERF-05：说明有独立样式钩子');
// PERF-06：SessionRail 300 行规模护栏——行组件必须 memo，筛选/派生必须 useMemo。
const sessionRailSrc = readFileSync(new URL('../../local-agent/components/SessionRail.tsx', import.meta.url), 'utf8');
eq(/const SessionRow = React\.memo\(function SessionRow/.test(sessionRailSrc), true, 'PERF-06：SessionRow 必须用 React.memo 包裹');
eq(/const statusCounts = useMemo\(\(\) => sessionStatusCounts\(sessions\), \[sessions\]\)/.test(sessionRailSrc), true, 'PERF-06：statusCounts 必须 useMemo');
eq(/const visibleSessions = useMemo\(\(\) => filterSessionsByStatus\(sessions, statusFilter\), \[sessions, statusFilter\]\)/.test(sessionRailSrc), true, 'PERF-06：visibleSessions 过滤必须 useMemo');
eq(/const queuedPositions = useMemo\(/.test(sessionRailSrc), true, 'PERF-06：queuedPositions 必须 useMemo');
eq(sessionRailSrc.includes('useStableRowHandlers({'), true, 'PERF-06：行回调必须经 stable 代理，memo 才能命中');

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

// ── R399 DL-10：窗口外深链自动翻页（纯状态机 + 假分页器）──────────────────
const dlRec = (i, taskName = '任务') => ({
  executionId: `p${i}`, taskId: 't-dl', taskName, startTime: 1_000_000 - i,
});
const dlCursorOf = (rows) => {
  if (!rows.length) return null;
  const oldest = rows.reduce((a, r) => (r.startTime < a.startTime ? r : a));
  return JSON.stringify([oldest.startTime, oldest.executionId]);
};
const dlPageOf = (from, count, taskName) =>
  Array.from({ length: count }, (_, i) => dlRec(from + i, taskName));
const dlLoaded = dlPageOf(0, 40);
const dlFake = (pages) => {
  const calls = [];
  let consumed = [];
  return {
    calls,
    fetch: async (before) => {
      calls.push(before);
      const index = calls.length - 1;
      const records = pages[index] ?? [];
      consumed = [...consumed, ...records];
      return { records, hasMore: index < pages.length - 1, nextBefore: dlCursorOf([...dlLoaded, ...consumed]) };
    },
  };
};

// ① 目标在第 3 页（窗口外）：自动翻页找到，累计并入且无重复。
{
  const fake = dlFake([dlPageOf(40, 40), dlPageOf(80, 40), dlPageOf(120, 40)]);
  const merged = [];
  const result = await pageHistoryUntilFound({
    executionId: 'p138', records: dlLoaded, cursorOf: dlCursorOf,
    fetchPage: fake.fetch, onPage: (fresh) => merged.push(...fresh),
  });
  eq(result.status, 'found', '窗口外深链：自动翻页后找到');
  eq(result.pages, 3, '窗口外深链：翻到第 3 页才命中');
  eq(merged.length, 120, '窗口外深链：三页新记录全部入账');
  eq(new Set([...dlLoaded, ...merged].map((r) => r.executionId)).size, 160, '窗口外深链：并入 ledger 不重复');
  eq(fake.calls.length, 3, '窗口外深链：每页只请求一次');
  eq(fake.calls[0] !== fake.calls[1] && fake.calls[1] !== fake.calls[2], true, '窗口外深链：游标逐页前进');
  eq(result.total, 160, '窗口外深链：窗口说明的共 N 条随入账增长');
}

// ② 过期 ID：hasMore=false 仍未命中 → missing，调用方据此清 pending 并出提示。
{
  const fake = dlFake([dlPageOf(40, 40), dlPageOf(80, 40)]);
  const result = await pageHistoryUntilFound({
    executionId: 'already-cleaned', records: dlLoaded, cursorOf: dlCursorOf, fetchPage: fake.fetch,
  });
  eq(result.status, 'missing', '过期 ID：穷尽分页后未找到');
  eq(result.pages, 2, '过期 ID：hasMore=false 立即停');
  eq(result.hasMore, false, '过期 ID：回传无更多页');
  eq(fake.calls.length, 2, '过期 ID：不额外重复请求');
}

// ③ 硬上限 + 游标停滞去重：不因服务端一直 hasMore 而无限翻。
{
  const stalled = { calls: 0, fetch: async () => { stalled.calls += 1; return { records: dlPageOf(40 + stalled.calls, 2), hasMore: true, nextBefore: dlCursorOf(dlLoaded) }; } };
  const r1 = await pageHistoryUntilFound({
    executionId: 'never', records: dlLoaded, cursorOf: dlCursorOf, fetchPage: stalled.fetch,
  });
  eq(stalled.calls, 1, '游标不前进时立即停（去重防死循环）');
  eq(r1.status, 'missing', '游标停滞：返回 missing 供上层提示');
  const endless = { calls: 0, fetch: async () => { endless.calls += 1; return { records: dlPageOf(200 + endless.calls, 2), hasMore: true, nextBefore: `cursor-${endless.calls}` }; } };
  const r2 = await pageHistoryUntilFound({
    executionId: 'never', records: dlLoaded, cursorOf: dlCursorOf, fetchPage: endless.fetch, maxPages: 3,
  });
  eq(endless.calls, 3, 'maxPages 硬上限生效');
  eq(r2.status, 'missing', '达到上限仍未命中返回 missing');
}

// ④ 深链 + 筛选：翻页状态机不碰筛选/搜索/选中，目标入账后可按当前任务检索到。
{
  const fake = dlFake([dlPageOf(40, 40, '其它任务'), dlPageOf(80, 40, '唯一深链任务')]);
  const filters = { task: '唯一深链任务', query: '关键线索', selected: 'p0' };
  const snapshot = JSON.stringify(filters);
  const merged = [];
  const result = await pageHistoryUntilFound({
    executionId: 'p100', records: dlLoaded, cursorOf: dlCursorOf,
    fetchPage: fake.fetch, onPage: (fresh) => merged.push(...fresh),
  });
  eq(JSON.stringify(filters), snapshot, '深链+筛选：翻页期间筛选/搜索/选中不被改写');
  eq(result.status, 'found', '深链+筛选：被任务筛选藏起来的目标仍可从服务端翻到');
  const scoped = [...dlLoaded, ...merged].filter((r) => r.taskName === filters.task);
  eq(scoped.length, 40, '深链+筛选：入账后目标任务可在当前筛选下出现');
  eq(scoped.some((r) => r.executionId === 'p100'), true, '深链+筛选：目标记录并入台账');
}

// ⑤ 接线守卫（源码级）：自动翻页走服务端游标；未命中清 pending 且出双语提示。
{
  eq(DEEPLINK_PAGING_MAX_PAGES >= 50, true, 'DL-10：翻页硬上限覆盖 1500 条量级');
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  const paging = read('./use-history-paging.ts');
  const hook = read('./use-history-deep-link-scroll.ts');
  const texts = read('../../local-agent/texts.ts');
  const anchors = [
    [paging, 'pageUntilFound', '分页器缺自动翻页入口'],
    [paging, 'getHistoryBefore(before)', '自动翻页未走服务端游标'],
    [hook, 'historyDeepLinkFromDetail(', '深链未在 hook 消费'],
    [hook, 'pendingRef.current = null', '未命中未清 pending'],
    [texts, 'history.notice.deepLinkMissing', '缺未命中双语提示'],
    [texts, 'history.notice.deepLinkLoaded', '缺入账双语提示'],
  ];
  for (const [src, anchor, msg] of anchors) {
    if (!src.includes(anchor)) throw new Error(`DL-10 接线守卫: ${msg}（缺 ${anchor}）`);
  }
  const branch = hook.slice(hook.indexOf('void pageUntilFound(id).then'), hook.indexOf('return signal'));
  const hitCalls = branch.match(/applyHit\(/g) ?? [];
  if (hitCalls.length !== 1 || !branch.includes('pendingRef.current = null')) {
    throw new Error('DL-10: 命中只选一次、未命中才清 pending');
  }
}

// ── LG-02：「同任务最近」必须让人看出连续失败从哪里开始 ──────────────────
const MIN = 60_000;
const rec = (executionId, offsetMin, status, taskName = '日报', taskId = 't-1') => ({
  executionId, taskId, taskName, startTime: 1_000_000_000_000 - offsetMin * MIN,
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
eq(recentSameTaskView([...streak, rec('other', 1, 'failed', '别的任务', 't-other')], streak[0]).rows.length, 5,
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

// ── HD-03：taskId 优先，同名不同任务不得合并 ─────────────────────────
const collisionA = { executionId: 'e-a', taskId: 'task-collision-a', taskName: '部署生产', startTime: 1 };
const collisionB = { executionId: 'e-b', taskId: 'task-collision-b', taskName: '部署生产', startTime: 2 };
eq(taskKeyOf(collisionA) === taskKeyOf(collisionB), false, 'HD-03 同名不同 taskId 必须得到不同 key');
eq(taskKeyOf({ executionId: 'old', taskId: '', taskName: '旧任务', startTime: 1 }), '旧任务', 'HD-03 无 taskId 旧数据回退 taskName');
eq(taskKeyOf({ executionId: 'only-id', taskId: '', taskName: '', startTime: 1 }), 'only-id', 'HD-03 全空回退 executionId');
const collisionOptions = buildTaskOptions([collisionA, collisionB], '未命名任务');
eq(collisionOptions.length, 2, 'HD-03 同名不同任务在筛选下拉出现 2 项');
eq(collisionOptions[0].label === collisionOptions[1].label, false, 'HD-03 同名选项用短 taskId 区分');

// ── HD-01/HD-02：错误区语义与终态原因 ───────────────────────────────
eq(statusTone('canceled'), 'is-canceled', 'HD-02 取消状态有独立色调');
eq(terminalReasonOf({ executionId: 'c', taskId: 't', taskName: 'T', startTime: 1, status: 'canceled' }), 'canceled', 'HD-02 取消状态归一为 canceled');
eq(terminalReasonOf({ executionId: 't', taskId: 't', taskName: 'T', startTime: 1, status: 'failed', errorMessage: '任务执行超时（300s）' }), 'timeout', 'HD-02 超时文案归一为 timeout');
eq(terminalReasonOf({ executionId: 'k', taskId: 't', taskName: 'T', startTime: 1, status: 'failed', signal: 'SIGKILL' }), 'killed', 'HD-02 信号终止归一为 killed');
eq(terminalReasonOf({ executionId: 'k2', taskId: 't', taskName: 'T', startTime: 1, status: 'failed', exitCode: 137 }), 'killed', 'HD-02 退出码 137 归一为 killed');
eq(terminalReasonOf({ executionId: 'f', taskId: 't', taskName: 'T', startTime: 1, status: 'failed', errorMessage: 'ECONNREFUSED' }), 'failed', 'HD-02 普通失败保持 failed');
const noErrorView = historyErrorView({ executionId: 'n', taskId: 't', taskName: 'T', startTime: 1, status: 'failed' });
eq(noErrorView.kind, 'neutral', 'HD-01 失败且无 errorMessage/exitCode 用中性样式');
const exitOnlyView = historyErrorView({ executionId: 'x', taskId: 't', taskName: 'T', startTime: 1, status: 'failed', exitCode: 137 });
eq(exitOnlyView.kind === 'error', false, 'HD-01 仅 exitCode 不进红框');
eq(exitOnlyView.reason, 'killed', 'HD-01 137 仅作为结构化原因（不重复到红框）');
eq(historyErrorView({ executionId: 'y', taskId: 't', taskName: 'T', startTime: 1, status: 'failed', exitCode: 1 }).kind,
  'neutral', 'HD-01 普通非零退出码无错误消息时用中性样式');
const realErrorView = historyErrorView({ executionId: 'r', taskId: 't', taskName: 'T', startTime: 1, status: 'failed', errorMessage: 'boom' });
eq(realErrorView.kind, 'error', 'HD-01 真错误才进红框');
eq(realErrorView.errorText, 'boom', 'HD-01 红框内容等于真实错误');
const canceledView = historyErrorView({ executionId: 'c', taskId: 't', taskName: 'T', startTime: 1, status: 'canceled' });
eq(canceledView.kind, 'reason', 'HD-02 取消显示结构化原因');
eq(canceledView.reason, 'canceled', 'HD-02 结构化原因为 canceled');
eq(historyErrorView({ executionId: 'c2', taskId: 't', taskName: 'T', startTime: 1, status: 'failed', errorMessage: '任务已按中台请求终止' }).kind,
  'reason', 'HD-02 旧数据按请求终止文案回退为结构化取消');
eq(isLongErrorMessage('line\n'.repeat(7)), true, 'HD-05 超过 6 行判定为长错误');
eq(isLongErrorMessage('short error'), false, 'HD-05 短错误不折叠');
eq(isLongErrorMessage('x'.repeat(260)), true, 'HD-05 超长单行判定为长错误');

// ── HD-02：筛选 chip 计数与行徽章一致（all = 四态之和）────────────────
const chipRecords = [
  { executionId: '1', taskId: 'a', taskName: 'A', startTime: 1, status: 'success' },
  { executionId: '2', taskId: 'a', taskName: 'A', startTime: 2, status: 'failed' },
  { executionId: '3', taskId: 'a', taskName: 'A', startTime: 3, status: 'canceled' },
  { executionId: '4', taskId: 'a', taskName: 'A', startTime: 4, status: 'running' },
];
const chipCounts = statusChipTotals(chipRecords);
eq(chipCounts.all, 4, 'HD-02 all chip 覆盖全部记录');
eq(chipCounts.canceled, 1, 'HD-02 canceled chip 计数与行徽章一致');
eq(chipCounts.success + chipCounts.failed + chipCounts.running + chipCounts.canceled, chipCounts.all,
  'HD-02 四态 chip 之和等于 all');

// ── HD-05/06/07：组件/页面接线静态锚点（行为面由 hd-01-07-probe 覆盖）──
const detailPanelSrc = readFileSync(new URL('./HistoryDetailPanel.tsx', import.meta.url), 'utf8');
const detailErrorSrc = readFileSync(new URL('./HistoryDetailError.tsx', import.meta.url), 'utf8');
const detailMetaSrc = readFileSync(new URL('./HistoryDetailMeta.tsx', import.meta.url), 'utf8');
eq(detailPanelSrc.includes('<HistoryDetailError'), true, 'HD-01/02/05 详情接入错误/原因子组件');
eq(detailPanelSrc.includes('<HistoryDetailMeta'), true, 'HD-06 详情接入命令/目录/产物/环境变量子组件');
eq(detailErrorSrc.includes('historyx-error-clip') && detailErrorSrc.includes('historyx.detail.errorExpand'),
  true, 'HD-05 长错误折叠入口接线');
eq(detailMetaSrc.includes("t('historyx.detail.command')") && detailMetaSrc.includes("t('historyx.detail.workDir')")
  && detailMetaSrc.includes("t('historyx.detail.artifacts')") && detailMetaSrc.includes("t('historyx.detail.envKeys')"),
true, 'HD-06 四类字段区块接线');
eq(historyPageSrc.includes('useHistoryDeepLinkScroll'), true, 'HD-07 深链分页滚动 hook 接线');
eq(historyPageSrc.includes('ledger.find((r) => r.executionId === selectedId)'), true, 'HD-04 选中项从 ledger 取');
const historyCssSrc = readFileSync(new URL('../../styles/pages/history-v5.css', import.meta.url), 'utf8');
eq(historyCssSrc.includes('.historyx-error-clip.is-collapsed .historyx-detail-error'), true, 'HD-05 折叠高度样式接线');
eq(historyCssSrc.includes('.historyx-field'), true, 'HD-06 字段区块样式接线');
eq(historyCssSrc.includes('.historyx-status-text.is-canceled'), true, 'HD-02 取消状态样式接线');
const historyTextsSrc = readFileSync(new URL('../../local-agent/texts.ts', import.meta.url), 'utf8');
eq((historyTextsSrc.match(/'history\.status\.canceled'/g) ?? []).length, 2, 'HD-02 取消徽章 zh/en 文案成对');
eq((historyTextsSrc.match(/'historyx\.window\.notice'/g) ?? []).length, 2, 'PERF-05 窗口说明 zh/en 文案成对');
eq(historyTextsSrc.includes('当前显示最近 ${size} 条（第 ${from}–${to} / 共 ${total} 条），使用筛选查看更早记录'), true,
  'PERF-05 中文说明包含窗口起止/总数占位符');
eq(historyTextsSrc.includes('Showing the latest ${size} rows (rows ${from}–${to} of ${total})'), true,
  'PERF-05 英文说明包含窗口起止/总数占位符');

// R388 DK-02：「清空全部」确认条的触发钮 ref 必须从 HistoryHeaderActions 接到 ConfirmBar，
// Esc/取消/确认三条卸载路径才会把焦点还给「⋯」而不是 BODY。
const historyHeaderSrc = readFileSync(new URL('./HistoryHeaderActions.tsx', import.meta.url), 'utf8');
eq(historyHeaderSrc.includes('export const historyClearTriggerRef'), true, 'DK-02：HistoryHeaderActions 必须暴露「⋯」触发钮 ref');
eq(historyHeaderSrc.includes('ref={historyClearTriggerRef}'), true, 'DK-02：ref 必须挂到「⋯」summary 上');
eq(historyPageSrc.includes('returnFocusRef={historyClearTriggerRef}'), true, 'DK-02：ConfirmBar 必须接收该 ref 并在卸载时归还焦点');

console.log('history-nav selftest passed');
