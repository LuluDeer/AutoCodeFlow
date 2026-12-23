/**
 * 侧栏「时间线视图」自检（纯 node，无 DOM）：
 * - timelineBucketOf：本地日历 8 档边界、周一/周日周起点差异、非法时间；
 * - groupTimelineSessions：sort=created 用 createdAt、其余用 updatedAt、组序与空组；
 * - rail-status-texts 新增中英成对词条 + 三选项/时间线节点源码接线。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ts = (await import('typescript')).default;
const here = resolve(import.meta.dirname);

/** TS -> CJS 后在内存求值；依赖必须显式注入。 */
function loadTsModule(file, deps = {}) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`rail-timeline selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const org = loadTsModule(resolve(here, 'components', 'rail-organization.ts'), {
  '../view-model': { projectKeyOf: (item) => item.workspaceRoot || '' },
});

const at = (year, month, day, hour = 12) => new Date(year, month - 1, day, hour, 0, 0);
const iso = (year, month, day, hour = 12) => at(year, month, day, hour).toISOString();

// ── ① timelineBucketOf：8 档逐桶命中（now=2026-03-20 周五，中文周一起）───────
{
  const now = at(2026, 3, 20);
  const cases = [
    [iso(2026, 3, 20), 'today'],
    [iso(2026, 3, 19), 'yesterday'],
    [iso(2026, 3, 18), 'daysAgo:2'],
    [iso(2026, 3, 17), 'daysAgo:3'],
    [iso(2026, 3, 16), 'thisWeek'],
    [iso(2026, 3, 12), 'lastWeek'],
    [iso(2026, 3, 2), 'thisMonth'],
    [iso(2026, 2, 15), 'lastMonth'],
    [iso(2026, 1, 15), 'earlier'],
  ];
  for (const [value, expected] of cases) {
    assert.equal(org.timelineBucketOf(value, now, 'zh'), expected, `timelineBucketOf ${value} -> ${expected}`);
  }
  assert.equal(org.timelineBucketOf('not-a-date', now, 'zh'), 'earlier', '非法时间 → earlier');
  assert.equal(org.timelineBucketOf(undefined, now, 'zh'), 'earlier', 'undefined 时间 → earlier');
  assert.equal(org.timelineBucketOf('', now, 'zh'), 'earlier', '空串时间 → earlier');
  assert.equal(org.timelineBucketOf(iso(2026, 3, 20), new Date(NaN), 'zh'), 'earlier', '非法 now → earlier');

  // 先判 today/yesterday/daysAgo 再判周/月：跨月的昨天、跨周/跨月的 3 天前 仍归早档。
  const monday = at(2026, 3, 2);
  assert.equal(org.timelineBucketOf(iso(2026, 2, 27), monday, 'zh'), 'daysAgo:3', '3 天前优先于上周/上月');
  assert.equal(org.timelineBucketOf(iso(2026, 3, 1), monday, 'zh'), 'yesterday', '昨天优先于上周');
  assert.equal(org.timelineBucketOf(iso(2026, 2, 28), at(2026, 3, 1), 'zh'), 'yesterday', '跨月昨天');
}

// ── ② 周起点按 UI 语言：英文周日起，中文周一起 ───────────────────────────────
{
  const now = at(2026, 3, 8); // 周日
  const monday = iso(2026, 3, 2); // 6 天前，不落入 daysAgo
  assert.equal(org.timelineBucketOf(monday, now, 'zh'), 'thisWeek', '中文周一为起点 → 周一的 3/2 属本周');
  assert.equal(org.timelineBucketOf(monday, now, 'en'), 'lastWeek', '英文周日为起点 → 同一天属上周');
  const thursday = at(2026, 3, 12); // 周四；3/8 周日距 4 天，不落入 daysAgo
  const sunday = iso(2026, 3, 8);
  assert.equal(org.timelineBucketOf(sunday, thursday, 'en'), 'thisWeek', '英文周日为起点 → 3/8 属本周');
  assert.equal(org.timelineBucketOf(sunday, thursday, 'zh'), 'lastWeek', '中文周一为起点 → 3/8 属上周');
}

// ── ③ groupTimelineSessions：组序、空组省略、sort 字段选择、组内顺序 ─────────
{
  const now = at(2026, 3, 20);
  const sessions = [
    { id: 'earlier', createdAt: iso(2026, 1, 15), updatedAt: iso(2026, 1, 15) },
    { id: 'today', createdAt: iso(2026, 3, 20), updatedAt: iso(2026, 3, 20) },
    { id: 'lastMonth', createdAt: iso(2026, 2, 15), updatedAt: iso(2026, 2, 15) },
    { id: 'yesterday', createdAt: iso(2026, 3, 19), updatedAt: iso(2026, 3, 19) },
    { id: 'thisWeek', createdAt: iso(2026, 3, 16), updatedAt: iso(2026, 3, 16) },
    { id: 'daysAgo2', createdAt: iso(2026, 3, 18), updatedAt: iso(2026, 3, 18) },
    { id: 'lastWeek', createdAt: iso(2026, 3, 12), updatedAt: iso(2026, 3, 12) },
    { id: 'daysAgo3', createdAt: iso(2026, 3, 17), updatedAt: iso(2026, 3, 17) },
    { id: 'thisMonth', createdAt: iso(2026, 3, 2), updatedAt: iso(2026, 3, 2) },
  ];
  const expected = ['today', 'yesterday', 'daysAgo:2', 'daysAgo:3', 'thisWeek', 'lastWeek', 'thisMonth', 'lastMonth', 'earlier'];
  const groups = org.groupTimelineSessions(sessions, 'updated', now, 'zh');
  assert.deepEqual(groups.map((group) => group.id), expected, '非空组按 8 档顺序返回（无空组）');
  assert.ok(groups.every((group) => group.sessions.length === 1), '每个组只装自己的会话');
  assert.equal(groups[0].sessions[0].id, 'today', '组内会话正确');
  assert.equal(groups[2].labelKey, 'rail.timeline.daysAgo', 'daysAgo 组共用同一 labelKey');
  assert.equal(groups[2].labelArg, 2);
  assert.equal(groups[3].labelArg, 3);
  assert.equal(groups[0].labelKey, 'rail.timeline.today');
  assert.equal(groups[8].labelKey, 'rail.timeline.earlier');

  const sparse = org.groupTimelineSessions(sessions.filter((item) => item.id === 'today' || item.id === 'earlier'), 'updated', now, 'zh');
  assert.deepEqual(sparse.map((group) => group.id), ['today', 'earlier'], '无内容的组不出现');

  // sort=created 看 createdAt；updated/manual 看 updatedAt。
  const createdToday = { id: 'c', createdAt: iso(2026, 3, 20), updatedAt: iso(2025, 1, 1) };
  assert.equal(org.groupTimelineSessions([createdToday], 'created', now, 'zh')[0].id, 'today', 'sort=created → createdAt');
  assert.equal(org.groupTimelineSessions([createdToday], 'updated', now, 'zh')[0].id, 'earlier', 'sort=updated → updatedAt');
  assert.equal(org.groupTimelineSessions([createdToday], 'manual', now, 'zh')[0].id, 'earlier', 'sort=manual → updatedAt');

  // 输入顺序在组内保留（调用方已排序）。
  const twoToday = [
    { id: 'b', createdAt: iso(2026, 3, 20, 10), updatedAt: iso(2026, 3, 20, 10) },
    { id: 'a', createdAt: iso(2026, 3, 20, 11), updatedAt: iso(2026, 3, 20, 11) },
  ];
  assert.deepEqual(org.groupTimelineSessions(twoToday, 'updated', now, 'zh')[0].sessions.map((item) => item.id), ['b', 'a']);
}

// ── ④ 文案：新增 zh/en 成对，daysAgo 插值 ───────────────────────────────────
{
  const texts = loadTsModule(resolve(here, 'rail-status-texts.ts'), {
    '../i18n': { resolveRendererLocale: () => 'zh' },
  });
  const zh = texts.RAIL_ZH;
  const en = texts.RAIL_EN;
  const expectedPairs = {
    'rail.view.timeline': ['时间线', 'Timeline'],
    'rail.timeline.today': ['今天', 'Today'],
    'rail.timeline.yesterday': ['昨天', 'Yesterday'],
    'rail.timeline.thisWeek': ['本周', 'This week'],
    'rail.timeline.lastWeek': ['上周', 'Last week'],
    'rail.timeline.thisMonth': ['本月', 'This month'],
    'rail.timeline.lastMonth': ['上月', 'Last month'],
    'rail.timeline.earlier': ['更早', 'Earlier'],
  };
  for (const [key, [zhText, enText]] of Object.entries(expectedPairs)) {
    assert.equal(zh[key], zhText, `${key} zh`);
    assert.equal(en[key], enText, `${key} en`);
  }
  assert.equal(zh['rail.timeline.daysAgo'](2), '2 天前');
  assert.equal(en['rail.timeline.daysAgo'](2), '2 days ago');
  assert.equal(texts.rtForLocale('zh', 'rail.timeline.daysAgo', 3), '3 天前');
  assert.equal(texts.rtForLocale('en', 'rail.timeline.daysAgo', 3), '3 days ago');
  assert.deepEqual(Object.keys(zh), Object.keys(en), 'ZH/EN 键位成对');
}

// ── ⑤ 源码接线：第三 listMode、三个选项、timeline 分组节点 ───────────────────
{
  const orgSrc = readFileSync(resolve(here, 'components', 'rail-organization.ts'), 'utf8');
  assert.match(orgSrc, /export type RailListMode\s*=\s*'project'\s*\|\s*'recent'\s*\|\s*'timeline'/, 'RailListMode 含 timeline');
  assert.match(orgSrc, /export function timelineBucketOf/, '导出 timelineBucketOf');
  assert.match(orgSrc, /export function groupTimelineSessions/, '导出 groupTimelineSessions');

  const partsSrc = readFileSync(resolve(here, 'components', 'session-rail-parts.tsx'), 'utf8');
  assert.match(partsSrc, /\['project', 'recent', 'timeline'\]\s*as const/, '筛选区三项列表含 timeline');
  assert.match(partsSrc, /rail\.view\.timeline/, '第三项用 rail.view.timeline 文案');
  assert.match(partsSrc, /data-testid="wb-rail-timeline-group"/, 'timeline 分组 testid');
  assert.match(partsSrc, /data-timeline-bucket=\{group\.id\}/, 'timeline bucket 属性');
  assert.match(partsSrc, /onListModeChange\(mode\)/, '三选项点击走 onListModeChange(mode)');

  const railSrc = readFileSync(resolve(here, 'components', 'SessionRail.tsx'), 'utf8');
  assert.match(railSrc, /readStored<string>\('acf-wb-rail-grouping', 'project'\)/, '读取持久化 listMode');
  assert.match(railSrc, /value === 'recent' \|\| value === 'timeline'/, '持久化值允许 timeline');
  assert.match(railSrc, /onListModeChange=\{c\.core\.changeListMode\}/, 'SessionRail 传 onListModeChange');
  assert.match(railSrc, /sort=\{c\.state\.sort\}/, 'RailListBody 收 sort 以选 createdAt/updatedAt');
}

console.log('rail-timeline selftest: 8 档时间线分组、locale 周起点、组序/文案/接线 全部通过');
