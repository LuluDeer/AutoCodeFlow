/**
 * C9 员工会话历史分页与「已加载项」过滤 selftest（裸 Node，ts.transpileModule 逐文件求值）。
 *
 * 运行：node src/renderer/employee/session-paging.selftest.mjs
 * 覆盖：
 *  ① 入参收敛：默认 page 1 / pageSize 50（旧调用兼容），夹到后端 DTO 边界；
 *  ② 信封归一：items/total/page/pageSize 保留，坏形状 null（不伪造空列表）；
 *  ③ mergeSessionPages：按 sessionId 去重、保序追加、不改原数组；
 *  ④ hasMoreSessions / sessionPageSummary：total 缺失或落后于已加载数时不虚报；
 *  ⑤ filterLoadedSessions：仅已加载项、标题大小写不敏感、状态可选、未命名会话口径；
 *  ⑥ loadedSessionStatuses 只列已加载项里真的出现过的状态；
 *  ⑦ 三页模拟：不重不漏、末页 hasMore 归 falsе；
 *  ⑧ 文案 zh/en 键位一致，且摘要文案正确；
 *  ⑨ hook harness（useEmployeeDesk）：首屏只拉第一页、加载更多透传 page+1 并合并、
 *     并发去重、失败保留旧列表只置 loadMoreError、切员工重置、刷新回第一页、
 *     状态回写不被下一页旧值覆盖、重复分页时停止「加载更多」；
 *  ⑩ 组件护栏：UI 明示「仅筛选已加载的会话」、加载更多接线到位、不假装全量搜索。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createLucideStub, createUiStub } from '../local-agent/selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireStub = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`session-paging selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireStub, mod, mod.exports);
  return mod.exports;
}

const model = loadTsModule(resolve(here, 'model.ts'));
const paging = loadTsModule(resolve(here, 'session-paging.ts'), {
  './model': model,
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const pagingEn = loadTsModule(resolve(here, 'session-paging.ts'), {
  './model': model,
  '../i18n': { resolveRendererLocale: () => 'en' },
});
// C3（Wave 28）：EmployeeCenter / useEmployeeDesk 新增会话标题接线，注入真模块。
const titleTexts = loadTsModule(resolve(here, 'session-title-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const titlePure = loadTsModule(resolve(here, 'session-title.ts'), {
  './model': model,
  './session-title-texts': titleTexts,
});

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

function row(overrides = {}) {
  return {
    sessionId: 's1',
    title: '查订单',
    status: 'succeeded',
    createdAt: '2026-12-25T08:00:00.000Z',
    lastActiveAt: null,
    ...overrides,
  };
}

/* ----------------------------- ① 入参收敛 ----------------------------- */

test('入参收敛：默认 page 1 / pageSize 50，夹到后端边界', () => {
  assert.deepEqual(paging.clampSessionPageInput(), { page: 1, pageSize: 50 });
  assert.deepEqual(paging.clampSessionPageInput({}), { page: 1, pageSize: 50 });
  assert.deepEqual(paging.clampSessionPageInput({ page: 0, pageSize: 0 }), { page: 1, pageSize: 1 });
  assert.deepEqual(paging.clampSessionPageInput({ page: 3, pageSize: 500 }), { page: 3, pageSize: 100 });
  assert.deepEqual(paging.clampSessionPageInput({ page: 99999, pageSize: 50 }), { page: 10000, pageSize: 50 });
  assert.deepEqual(paging.clampSessionPageInput({ page: 2.9, pageSize: 20 }), { page: 2, pageSize: 20 });
  assert.equal(paging.SESSION_PAGE_SIZE, 50, '每页条数默认应沿用旧口径 50');
});

/* ----------------------------- ② 信封归一 ----------------------------- */

test('信封归一：items/total/page/pageSize 保留，坏行丢弃', () => {
  const page = paging.normalizeSessionPage(
    {
      data: [
        { sessionId: 's1', title: '查订单', status: 'running', createdAt: null, lastActiveAt: null },
        { title: '缺 sessionId 应丢弃' },
        row({ sessionId: 's2', title: null, status: null }),
      ],
      total: 3,
      page: 2,
      pageSize: 50,
    },
    { page: 2, pageSize: 50 },
  );
  assert.ok(page, '合法信封不应返回 null');
  assert.equal(page.items.length, 2, '坏行应丢弃');
  assert.equal(page.items[0].sessionId, 's1');
  assert.equal(page.items[1].status, 'unknown', '缺状态应回落 unknown（既有归一口径）');
  assert.equal(page.total, 3, 'total 应原样保留');
  assert.equal(page.page, 2, 'page 应原样保留');
  assert.equal(page.pageSize, 50, 'pageSize 应原样保留');
});

test('信封归一：total 缺失回落已加载数（不虚报），非正 total 夹 0', () => {
  const noTotal = paging.normalizeSessionPage({ data: [row()] }, { page: 1, pageSize: 50 });
  assert.equal(noTotal.total, 1, 'total 缺失时应回落已加载数而不是编造');
  const negative = paging.normalizeSessionPage({ data: [row()], total: -3 });
  assert.equal(negative.total, 0, '负 total 应夹 0');
  const echo = paging.normalizeSessionPage({ data: [row()] }, { page: 4, pageSize: 20 });
  assert.equal(echo.page, 4, '信封缺 page 时回落请求页');
  assert.equal(echo.pageSize, 20, '信封缺 pageSize 时回落请求页大小');
});

test('信封归一：坏形状返回 null，不伪造空列表', () => {
  assert.equal(paging.normalizeSessionPage(null), null);
  assert.equal(paging.normalizeSessionPage({ items: [] }), null, 'data 非数组应拒绝');
  assert.equal(paging.normalizeSessionPage({ data: 'oops' }), null);
});

/* --------------------------- ③ 分页合并去重 --------------------------- */

test('mergeSessionPages：按 sessionId 去重、保序追加、不改原数组', () => {
  const prev = [row({ sessionId: 'a' }), row({ sessionId: 'b', status: 'running' })];
  const next = [row({ sessionId: 'b', status: 'failed' }), row({ sessionId: 'c' })];
  const snapshotPrev = JSON.parse(JSON.stringify(prev));
  const snapshotNext = JSON.parse(JSON.stringify(next));
  const merged = paging.mergeSessionPages(prev, next);
  assert.deepEqual(merged.map((item) => item.sessionId), ['a', 'b', 'c'], '应保序且只在尾部追加');
  assert.equal(merged[1].status, 'running', '重复行应保留已加载版本（不把就地状态回退）');
  assert.equal(merged.length, 3, '重复 sessionId 不应重复入列');
  assert.deepEqual(prev, snapshotPrev, '不得改动上游数组');
  assert.deepEqual(next, snapshotNext, '不得改动下游数组');
  assert.deepEqual(paging.mergeSessionPages([], []), [], '空合并应为空');
  assert.deepEqual(
    paging.mergeSessionPages([row({ sessionId: 'a' })], []).map((i) => i.sessionId),
    ['a'],
    '空下一页应原样保留',
  );
});

test('mergeSessionPages：同页重复（后端游标被顶掉）不报错也不重排', () => {
  const page1 = [row({ sessionId: 'a' }), row({ sessionId: 'b' })];
  const merged = paging.mergeSessionPages(page1, page1);
  assert.equal(merged.length, 2, '整页重复不应增长');
  assert.deepEqual(merged.map((i) => i.sessionId), ['a', 'b']);
});

/* --------------------- ④ hasMore / 摘要不虚报 --------------------- */

test('hasMoreSessions：只按已加载与 total 比较，不臆测', () => {
  assert.equal(paging.hasMoreSessions([], 0), false, '空且 total 0 不应有下一页');
  assert.equal(paging.hasMoreSessions([], 10), true, '未加载任何项但有 total 应有下一页');
  assert.equal(paging.hasMoreSessions(Array.from({ length: 50 }, () => row()), 120), true);
  assert.equal(paging.hasMoreSessions(Array.from({ length: 120 }, () => row()), 120), false, '加载完应停');
  assert.equal(paging.hasMoreSessions(Array.from({ length: 80 }, () => row()), 50), false, 'total 落后时不应臆测更多');
  assert.equal(paging.hasMoreSessions([row()], Number.NaN), false, 'total 不可用时应停');
});

test('sessionPageSummary：total 落后于已加载数时取已加载数', () => {
  const items = Array.from({ length: 50 }, (_, i) => row({ sessionId: `s${i}` }));
  assert.deepEqual(paging.sessionPageSummary(items, 120), { loaded: 50, total: 120, hasMore: true });
  assert.deepEqual(paging.sessionPageSummary(items, 30), { loaded: 50, total: 50, hasMore: false });
  assert.deepEqual(paging.sessionPageSummary([], 0), { loaded: 0, total: 0, hasMore: false });
  assert.deepEqual(paging.sessionPageSummary([], 7), { loaded: 0, total: 7, hasMore: true });
});

/* ---------------------- ⑤ 已加载项内过滤口径 ---------------------- */

test('filterLoadedSessions：仅在已加载项内、标题大小写不敏感、状态可选', () => {
  const items = [
    row({ sessionId: 'a', title: 'Weekly Report 汇总', status: 'succeeded' }),
    row({ sessionId: 'b', title: '查订单', status: 'running' }),
    row({ sessionId: 'c', title: null, status: 'running' }),
  ];
  assert.deepEqual(
    paging.filterLoadedSessions(items, { query: 'weekly' }).map((i) => i.sessionId),
    ['a'],
    '标题应大小写不敏感',
  );
  assert.deepEqual(
    paging.filterLoadedSessions(items, { query: '  weekly  ' }).map((i) => i.sessionId),
    ['a'],
    '关键词应 trim',
  );
  assert.deepEqual(
    paging.filterLoadedSessions(items, { status: 'running' }).map((i) => i.sessionId),
    ['b', 'c'],
    '状态应精确匹配',
  );
  assert.deepEqual(
    paging.filterLoadedSessions(items, { query: '查', status: 'running' }).map((i) => i.sessionId),
    ['b'],
    '关键词与状态应同时生效',
  );
  assert.deepEqual(
    paging.filterLoadedSessions(items, { query: '不存在的标题' }),
    [],
    '无命中应为空（UI 另有文案）',
  );
  assert.deepEqual(
    paging.filterLoadedSessions(items, {}).map((i) => i.sessionId),
    ['a', 'b', 'c'],
    '空条件应原序返回全部已加载项',
  );
  assert.deepEqual(
    paging.filterLoadedSessions(items, { query: '查', status: 'succeeded' }),
    [],
    '状态不匹配应排除',
  );
  // 未命名会话：无关键词时保留，有关键词时不命中（不编造标题）。
  assert.deepEqual(
    paging.filterLoadedSessions(items, { query: '订单' }).map((i) => i.sessionId),
    ['b'],
  );
});

test('filterLoadedSessions：过滤结果不修改已加载数组', () => {
  const items = [row({ sessionId: 'a', title: '含 z', status: 'running' })];
  const copy = JSON.parse(JSON.stringify(items));
  const filtered = paging.filterLoadedSessions(items, { query: 'z' });
  assert.deepEqual(items, copy, '过滤不得原地修改');
  assert.notEqual(filtered, items, '应返回新数组（避免下游误当全量）');
});

/* ------------------- ⑥ 状态选项只取已加载项 ------------------- */

test('loadedSessionStatuses：去重、排序、空值剔除', () => {
  const items = [
    row({ sessionId: 'a', status: 'running' }),
    row({ sessionId: 'b', status: 'succeeded' }),
    row({ sessionId: 'c', status: 'running' }),
    row({ sessionId: 'd', status: 'weird_future' }),
    row({ sessionId: 'e', status: '  ' }),
  ];
  const statuses = paging.loadedSessionStatuses(items);
  assert.deepEqual(statuses, ['running', 'succeeded', 'weird_future'], '应去重排序且不臆造未出现的状态');
  assert.deepEqual(paging.loadedSessionStatuses([]), []);
});

/* ------------------------- ⑦ 三页模拟不重不漏 ------------------------- */

test('三页模拟：130 条按 50/页翻完，不重不漏、末页停', () => {
  const total = 130;
  const size = paging.SESSION_PAGE_SIZE;
  const buildPage = (page) => {
    const out = [];
    for (let i = (page - 1) * size; i < Math.min(total, page * size); i += 1) {
      out.push(row({ sessionId: `s${i + 1}`, title: `会话 ${i + 1}`, status: 'succeeded' }));
    }
    return { items: out, total, page, pageSize: size };
  };
  let loaded = [];
  let hasMore = true;
  let pages = 0;
  while (hasMore && pages < 10) {
    pages += 1;
    const page = buildPage(pages);
    loaded = paging.mergeSessionPages(loaded, page.items);
    hasMore = paging.hasMoreSessions(loaded, page.total);
  }
  assert.equal(pages, 3, '130 条应在第 3 页停');
  assert.equal(loaded.length, 130, '不应重也不应漏');
  assert.deepEqual(
    loaded.map((i) => i.sessionId),
    Array.from({ length: 130 }, (_, i) => `s${i + 1}`),
    '跨页顺序应与后端页码一致',
  );
  assert.equal(new Set(loaded.map((i) => i.sessionId)).size, 130, '不应有重复 sessionId');
});

/* --------------------------- ⑧ 文案键位与摘要 --------------------------- */

test('文案 zh/en 键位严格一致，摘要文案正确', () => {
  const zh = Object.keys(paging.SESSION_PAGING_TEXTS.zh).sort();
  const en = Object.keys(paging.SESSION_PAGING_TEXTS.en).sort();
  assert.equal(zh.length, en.length, `键数量不一致 zh=${zh.length} en=${en.length}`);
  for (const key of zh) assert.ok(en.includes(key), `en 缺少键 ${key}`);
  // UI 必须明示「仅筛选已加载的会话」（不假装全量搜索）。
  assert.match(paging.tSessionPaging('employee.paging.filterOnlyLoaded'), /仅筛选已加载的会话/);
  assert.match(pagingEn.tSessionPaging('employee.paging.filterOnlyLoaded'), /Filters loaded sessions only/);
  assert.equal(paging.sessionPageSummaryText({ loaded: 50, total: 120, hasMore: true }), '已加载 50 / 共 120');
  assert.equal(
    pagingEn.sessionPageSummaryText({ loaded: 50, total: 120, hasMore: true }),
    '50 loaded / 120 total',
  );
  assert.equal(paging.tSessionPaging('employee.paging.loadMore'), '加载更多');
  assert.equal(pagingEn.tSessionPaging('employee.paging.loadMore'), 'Load more');
});

/* ---------------------- ⑨ hook harness：分页行为 ---------------------- */

function makeHookRunner() {
  const state = new Map();
  const memo = new Map();
  const effects = new Map();
  const cleanups = new Map();
  let cursor = 0;
  const pending = [];
  const changed = (prev, next) =>
    !prev ||
    !Array.isArray(next) ||
    next.length !== prev.length ||
    next.some((value, i) => !Object.is(value, prev[i]));
  const hooks = {
    useState(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, typeof init === 'function' ? init() : init);
      return [
        state.get(i),
        (value) => {
          state.set(i, typeof value === 'function' ? value(state.get(i)) : value);
        },
      ];
    },
    useRef(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, { current: init });
      return state.get(i);
    },
    useMemo(fn, deps) {
      const i = cursor++;
      const prev = memo.get(i);
      if (!prev || changed(prev.deps, deps)) memo.set(i, { deps, value: fn() });
      return memo.get(i).value;
    },
    useCallback(fn, deps) {
      const i = cursor++;
      const prev = memo.get(i);
      if (!prev || changed(prev.deps, deps)) memo.set(i, { deps, value: fn });
      return memo.get(i).value;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const prev = effects.get(i);
      if (!changed(prev?.deps, deps)) return;
      effects.set(i, { deps });
      pending.push({ i, fn });
    },
  };
  return {
    hooks,
    render(fn) {
      cursor = 0;
      return fn();
    },
    flush() {
      const list = pending.splice(0);
      for (const { i, fn } of list) {
        const off = cleanups.get(i);
        if (typeof off === 'function') off();
        const next = fn();
        cleanups.set(i, typeof next === 'function' ? next : null);
      }
    },
  };
}

const settle = async () => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((done) => setImmediate(done));
  }
};

async function hookTest() {
  const runner = makeHookRunner();
  const reactStub = {
    ...React,
    __esModule: true,
    default: React,
    useState: (...args) => runner.hooks.useState(...args),
    useEffect: (...args) => runner.hooks.useEffect(...args),
    useMemo: (...args) => runner.hooks.useMemo(...args),
    useCallback: (...args) => runner.hooks.useCallback(...args),
    useRef: (...args) => runner.hooks.useRef(...args),
  };
  const uiStub = {
    __esModule: true,
    cn: (...parts) => parts.filter(Boolean).join(' '),
    Button: function Button() {
      return null;
    },
  };
  const texts = loadTsModule(resolve(here, 'texts.ts'), {
    '../i18n': { resolveRendererLocale: () => 'zh' },
  });
  const shared = loadTsModule(resolve(here, 'shared.tsx'), {
    react: { ...React, __esModule: true, default: React },
    '../ui': uiStub,
    './texts': texts,
  });
  // W25 C1/C2：useEmployeeDesk 新增检索/归档状态所依赖的纯函数与局部文案。
  const searchView = loadTsModule(resolve(here, 'employee-session-search-view.ts'));
  const archiveView = loadTsModule(resolve(here, 'employee-session-archive-view.ts'), {
    './employee-session-search-view': searchView,
  });
  const searchTexts = loadTsModule(resolve(here, 'employee-session-search-texts.ts'), {
    '../i18n': { resolveRendererLocale: () => 'zh' },
  });
  const archiveTexts = loadTsModule(resolve(here, 'employee-session-archive-texts.ts'), {
    '../i18n': { resolveRendererLocale: () => 'zh' },
  });

  // 假 api：与真实 api.listSessions 的返回契约一致（items/total/page/pageSize）。
  const employees = { 'emp-1': 130, 'emp-2': 5 };
  const calls = [];
  const failPages = new Set();
  globalThis.window = { setTimeout: () => 0, clearTimeout: () => {} };
  const buildPage = (employeeId, page, pageSize) => {
    const total = employees[employeeId];
    const items = [];
    for (let i = (page - 1) * pageSize; i < Math.min(total, page * pageSize); i += 1) {
      items.push({
        sessionId: `${employeeId}-s${i + 1}`,
        title: `会话 ${i + 1}`,
        status: i % 4 === 0 ? 'succeeded' : 'running',
        createdAt: null,
        lastActiveAt: null,
      });
    }
    return { items, total, page, pageSize };
  };
  const api = {
    __esModule: true,
    getEmployeeSession: async () => ({ authenticated: true }),
    listMyEmployees: async () => ({ items: [], total: 0 }),
    listDirectory: async () => ({ items: [], total: 0 }),
    listAccessRequests: async () => ({ items: [], total: 0 }),
    listSessions: async (employeeId, input = {}) => {
      const page = input.page ?? 1;
      const pageSize = input.pageSize ?? 50;
      calls.push({ employeeId, page, pageSize });
      if (failPages.has(`${employeeId}#${page}`)) throw new Error('中台暂时不可用');
      return buildPage(employeeId, page, pageSize);
    },
    getTaskBoard: async () => ({ items: [], total: 0 }),
    setFavorite: async () => {},
    employeeErrorMessage: (err) => (err instanceof Error ? err.message : '请求失败'),
  };
  const desk = loadTsModule(resolve(here, 'useEmployeeDesk.ts'), {
    './employee-read-cursor': loadTsModule(resolve(here, 'employee-read-cursor.ts')),
    react: reactStub,
    './api': api,
    './model': model,
    './shared': shared,
    './promptHistory': { pushPromptHistoryEntry: () => {} },
    './session-paging': paging,
    './texts': texts,
    './employee-session-search-view': searchView,
    './employee-session-archive-view': archiveView,
    './employee-session-search-texts': searchTexts,
    './employee-session-archive-texts': archiveTexts,
    './session-title': titlePure,
    './session-title-texts': titleTexts,
    '../components/shell/employee-attention': { rememberEmployeeAttentionSessions: () => {} },
  });
  const Hook = desk.useEmployeeDesk;

  let frame = runner.render(() => Hook(true));
  runner.flush();
  await settle();
  frame = runner.render(() => Hook(true));
  runner.flush();
  await settle();

  assert.equal(frame.auth, 'authed', '登录态应就绪');
  assert.equal(frame.selectedId, null, '首屏未选员工');
  assert.equal(calls.length, 0, '未选员工时不应拉会话历史（active 门禁）');

  // 切员工：首屏只拉第一页。
  frame.selectEmployee('emp-1');
  frame = runner.render(() => Hook(true));
  runner.flush();
  await settle();
  frame = runner.render(() => Hook(true));
  assert.equal(calls.length, 1, '切员工应只拉一页会话');
  assert.deepEqual(calls[0], { employeeId: 'emp-1', page: 1, pageSize: 50 }, '首屏应为 page 1 / pageSize 50（旧口径兼容）');
  assert.equal(frame.sessions.data.length, 50, '首屏应只加载 50 条（不是假装全量）');
  assert.equal(frame.sessionsTotal, 130, '总数应来自后端 total');
  assert.equal(frame.sessionsHasMore, true, '还有下一页');
  assert.equal(frame.sessionsLoadingMore, false);

  // 加载更多：透传 page 2，合并去重。
  frame.loadMoreSessions();
  await settle();
  frame = runner.render(() => Hook(true));
  assert.equal(calls.length, 2, '加载更多应发一页');
  assert.deepEqual(calls[1], { employeeId: 'emp-1', page: 2, pageSize: 50 }, '下一页应为 page 2');
  assert.equal(frame.sessions.data.length, 100, '第 2 页应追加到 100 条');
  assert.equal(new Set(frame.sessions.data.map((s) => s.sessionId)).size, 100, '合并后不应重复');
  assert.equal(frame.sessionsHasMore, true, '100 < 130 仍有下一页');
  assert.equal(frame.sessionsLoadingMore, false, '完成后应复位加载中');

  // 并发：同一时刻只允许一页在飞。
  const callsBefore = calls.length;
  frame.loadMoreSessions();
  frame.loadMoreSessions();
  frame.loadMoreSessions();
  await settle();
  frame = runner.render(() => Hook(true));
  assert.equal(calls.length, callsBefore + 1, '连点「加载更多」只应发一次请求（防并发）');
  assert.equal(frame.sessions.data.length, 130, '第 3 页后应满 130 条');
  assert.equal(frame.sessionsHasMore, false, 'last page 后应停止');
  assert.equal(frame.sessionsTotal, 130);

  // 加载更多失败：保留旧列表，只置 loadMoreError。
  calls.length = 0;
  frame.selectEmployee('emp-2');
  frame = runner.render(() => Hook(true));
  runner.flush();
  await settle();
  frame = runner.render(() => Hook(true));
  assert.equal(calls.length, 1, '切员工只拉一页');
  assert.equal(frame.sessions.data.length, 5, 'emp-2 只有 5 条');
  assert.equal(frame.sessionsHasMore, false, '5/5 已加载完');
  assert.equal(frame.selectedId, 'emp-2');
  // 回到 emp-1 造一个可失败的第 2 页（emp-1 已满页会在切回时重置为 1 页）。
  frame.selectEmployee('emp-1');
  frame = runner.render(() => Hook(true));
  runner.flush();
  await settle();
  frame = runner.render(() => Hook(true));
  assert.equal(frame.sessions.data.length, 50, '切回员工应重置回第一页');
  assert.equal(frame.sessionsTotal, 130, '切回后 total 重新读取');
  failPages.add('emp-1#2');
  const callsBeforeFail = calls.length;
  frame.loadMoreSessions();
  frame = runner.render(() => Hook(true));
  runner.flush();
  await settle();
  frame = runner.render(() => Hook(true));
  assert.equal(calls.length, callsBeforeFail + 1, '失败的那一页只请求一次');
  assert.equal(frame.sessions.data.length, 50, '失败应保留旧列表（不丢已加载项）');
  assert.equal(frame.sessions.error, null, '主列表不应因加载更多失败而报错');
  assert.equal(frame.sessionsLoadMoreError, '中台暂时不可用', '应给独立的加载更多错误');
  assert.equal(frame.sessionsHasMore, true, '失败后仍可重试下一页');
  failPages.clear();
  frame.loadMoreSessions();
  await settle();
  frame = runner.render(() => Hook(true));
  assert.equal(frame.sessionsLoadMoreError, null, '重试成功后应清掉加载更多错误');
  assert.equal(frame.sessions.data.length, 100, '重试应正常追加');

  // 刷新（同员工 loadEmployeeSide）应回到第一页并清空分页错误。
  frame.loadEmployeeSide('emp-1');
  await settle();
  frame = runner.render(() => Hook(true));
  assert.equal(frame.sessions.data.length, 50, '刷新应重置为第一页');
  assert.equal(frame.sessionsHasMore, true);
  assert.equal(frame.sessionsLoadMoreError, null);

  // 状态回写不被下一页旧值覆盖（merge 保留已加载版本）。
  const openTarget = frame.sessions.data[0].sessionId;
  frame.onSessionStatus(openTarget, 'handoff');
  frame = runner.render(() => Hook(true));
  assert.equal(frame.sessions.data[0].status, 'handoff', '状态回写应就地生效');
  frame.loadMoreSessions();
  await settle();
  frame = runner.render(() => Hook(true));
  assert.equal(frame.sessions.data[0].status, 'handoff', '加载下一页不应把已就地更新的状态回退');
  assert.equal(frame.sessions.data.length, 100);

  // 重复分页（后端游标被顶掉）：没有新行时应停止「加载更多」，不无限循环。
  calls.length = 0;
  frame.selectEmployee('emp-2');
  frame = runner.render(() => Hook(true));
  runner.flush();
  await settle();
  frame = runner.render(() => Hook(true));
  assert.equal(frame.sessionsHasMore, false, 'emp-2 无下一页');
  frame.loadMoreSessions();
  await settle();
  assert.equal(calls.length, 1, '没有下一页时不发请求');

  // 切员工不得残留上一位员工的行（旧列表不跨员工复用）。
  frame.selectEmployee('emp-1');
  frame = runner.render(() => Hook(true));
  runner.flush();
  await settle();
  frame = runner.render(() => Hook(true));
  assert.equal(frame.sessions.data.length, 50, '切回 emp-1 应回到第一页');
  assert.ok(
    frame.sessions.data.every((s) => s.sessionId.startsWith('emp-1-')),
    'emp-1 列表不应混入其他员工的行',
  );
  frame.selectEmployee('emp-2');
  frame = runner.render(() => Hook(true));
  runner.flush();
  await settle();
  frame = runner.render(() => Hook(true));
  assert.ok(
    frame.sessions.data.every((s) => s.sessionId.startsWith('emp-2-')),
    '切员工后不得残留上一位员工的会话',
  );
  assert.equal(frame.sessionsTotal, 5, '摘要应换成新员工的 total');
}

/* --------------------- ⑩ 中栏渲染与过滤行为 --------------------- */

function walk(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, out);
    return out;
  }
  if (typeof node !== 'object') return out;
  out.push(node);
  if (node.props?.children !== undefined) walk(node.props.children, out);
  return out;
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (typeof node === 'object' && node.props) return textOf(node.props.children);
  return '';
}

function findByTypeName(tree, name) {
  return walk(tree).filter((node) => typeof node?.type === 'function' && node.type.name === name);
}

function sessionRows(count, overrides = {}) {
  const rows = [];
  for (let i = 1; i <= count; i += 1) {
    rows.push({
      sessionId: `emp-1-s${i}`,
      title: i === 7 ? 'Weekly Report 汇总' : `会话 ${i}`,
      status: i % 4 === 0 ? 'succeeded' : 'running',
      createdAt: null,
      lastActiveAt: null,
      ...(overrides[i] ?? {}),
    });
  }
  return rows;
}

function mountCenter(overrides = {}) {
  const runner = makeHookRunner();
  const reactStub = {
    ...React,
    __esModule: true,
    default: React,
    useState: (...args) => runner.hooks.useState(...args),
    useEffect: (...args) => runner.hooks.useEffect(...args),
    useMemo: (...args) => runner.hooks.useMemo(...args),
    useCallback: (...args) => runner.hooks.useCallback(...args),
    useRef: (...args) => runner.hooks.useRef(...args),
  };
  const ui = createUiStub(React.createElement);
  const texts = loadTsModule(resolve(here, 'texts.ts'), {
    '../i18n': { resolveRendererLocale: () => 'zh' },
  });
  const shared = loadTsModule(resolve(here, 'shared.tsx'), {
    react: { ...React, __esModule: true, default: React },
    '../ui': ui,
    './texts': texts,
  });
  // W25 C1/C2：中栏新增「搜索 / 归档」入口与归档确认文案（模块局部 texts）。
  const searchTexts = loadTsModule(resolve(here, 'employee-session-search-texts.ts'), {
    '../i18n': { resolveRendererLocale: () => 'zh' },
  });
  const archiveTexts = loadTsModule(resolve(here, 'employee-session-archive-texts.ts'), {
    '../i18n': { resolveRendererLocale: () => 'zh' },
  });
  // C15（Wave 29）：中栏新增「本机置顶」星标 + 排序接线（注入真模块）。
  const pinsFn = loadTsModule(resolve(here, 'employee-session-pins.ts'));
  const pinsTexts = loadTsModule(resolve(here, 'employee-session-pins-texts.ts'), {
    '../i18n': { resolveRendererLocale: () => 'zh' },
  });
  const Center = loadTsModule(resolve(here, 'EmployeeCenter.tsx'), {
    './employee-read-cursor': loadTsModule(resolve(here, 'employee-read-cursor.ts')),
    react: reactStub,
    'lucide-react': createLucideStub(React.createElement),
    '@autocodeflow/workbench-ui': { WorkbenchEmptyState: () => null },
    '../ui': ui,
    './model': model,
    './Avatar': { __esModule: true, default: () => null },
    './EmployeeMemoriesDialog': { __esModule: true, default: () => null },
    './SessionPane': {
      __esModule: true,
      default: () => React.createElement('div', { 'data-testid': 'session-pane' }),
      sessionStatusText: (status) => `状态:${status}`,
    },
    './EmployeeTaskBoardProgress': {
      __esModule: true,
      default: () => React.createElement('div', { 'data-testid': 'task-board-progress' }),
    },
    './api': {},
    './shared': shared,
    './texts': texts,
    './session-paging': paging,
    './employee-session-search-texts': searchTexts,
    './employee-session-archive-texts': archiveTexts,
    './session-title': titlePure,
    './session-title-texts': titleTexts,
    './employee-session-pins': pinsFn,
    './employee-session-pins-texts': pinsTexts,
  }).default;
  const props = {
    active: true,
    selected: {
      employeeId: 'emp-1',
      name: '小安',
      title: '客服专员',
      avatar: null,
      version: 1,
      capabilities: [],
      threadCount: 3,
      lastActiveAt: null,
      remainingDailyRuns: null,
      favorite: false,
    },
    sessions: { data: sessionRows(50), loading: false, error: null },
    sessionsTotal: 130,
    sessionsHasMore: true,
    sessionsLoadingMore: false,
    sessionsLoadMoreError: null,
    openSessionId: 'emp-1-s1',
    draft: '',
    busy: null,
    onDraftChange: () => {},
    onOpenSession: () => {},
    onNewSession: () => {},
    onRefresh: () => {},
    onLoadMoreSessions: () => {},
    onStartDraft: () => {},
    onSessionStatus: () => {},
    ...overrides,
  };
  const render = () => runner.render(() => Center(props));
  render();
  runner.flush();
  return { render, ui: () => renderToStaticMarkup(render()) };
}

test('中栏渲染：加载更多/摘要/仅已加载声明/状态筛选/既有挂载都在', () => {
  const center = mountCenter();
  const markup = center.ui();
  assert.ok(markup.includes('加载更多'), '有 hasMore 时应出现「加载更多」');
  assert.ok(markup.includes('已加载 50 / 共 130'), '应显示「已加载 N / 共 M」');
  assert.ok(markup.includes('仅筛选已加载的会话'), '必须明示仅筛选已加载项');
  assert.ok(markup.includes('筛选已加载会话的标题'), '应有过滤输入');
  assert.ok(markup.includes('全部状态'), '状态筛应含「全部状态」');
  assert.ok(markup.includes('状态:running'), '状态选项应取自已加载项的状态');
  assert.ok(markup.includes('状态:succeeded'), '已加载项里出现的状态都应在选项里');
  assert.ok(markup.includes('aria-current="true"'), '既有 openSession 高亮应保留');
  // 任务板只在未开会话时挂载（既有口径不变）：换一个未开会话的实例断言它还在。
  const idle = mountCenter({ openSessionId: null });
  assert.ok(idle.ui().includes('task-board-progress'), '既有任务板挂载不得删除');
});

test('会话详情默认收起历史，展开筛选后收起和重开仍保留查询', () => {
  const center = mountCenter();
  const toggle = () => walk(center.render()).find((n) => n.props?.['data-testid'] === 'employee-history-toggle');
  const panelId = toggle().props['aria-controls'];
  assert.ok(panelId);
  const panel = () => walk(center.render()).find((n) => n.props?.id === panelId);
  assert.equal(toggle().props['aria-expanded'], false);
  assert.equal(panel().props.hidden, true);
  toggle().props.onClick();
  assert.equal(toggle().props['aria-expanded'], true);
  assert.equal(panel().props.hidden, false);
  findByTypeName(center.render(), 'Input')[0].props.onChange({ target: { value: 'weekly' } });
  toggle().props.onClick();
  toggle().props.onClick();
  assert.equal(findByTypeName(center.render(), 'Input')[0].props.value, 'weekly');
});

test('首条消息：选词/换行/空草稿/忙碌时不误发，普通回车只发送一次', () => {
  let sent = 0;
  const press = (overrides, event) => {
    const center = mountCenter({ openSessionId: null, draft: '派活', onStartDraft: () => { sent++; }, ...overrides });
    const input = walk(center.render()).find((n) => n.props?.['data-testid'] === 'employee-new-draft');
    input.props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {}, ...event });
  };
  press({}, { nativeEvent: { isComposing: true } });
  press({}, { keyCode: 229 });
  press({}, { shiftKey: true });
  press({ busy: 'start' });
  press({ draft: '  ' });
  assert.equal(sent, 0);
  press({});
  assert.equal(sent, 1);
});

test('中栏过滤：无匹配与「真没有会话」区分，可一键清除', () => {
  const center = mountCenter();
  let markup = center.ui();
  // Wave 28 C3：打开会话的标题栏也会显示当前会话标题，故按「会话行」标记判定，
  // 而不是按标题文本出现次数（避免标题栏把断言撑成永真/永假）。
  assert.ok(markup.includes('data-testid="employee-session-row"'), '未过滤时应列出已加载会话');

  const [input] = findByTypeName(center.render(), 'Input');
  assert.ok(input, '应有过滤输入框');
  input.props.onChange({ target: { value: '不存在的标题' } });
  markup = renderToStaticMarkup(center.render());
  assert.ok(markup.includes('已加载的会话里没有匹配项'), '过滤无结果应有专属文案');
  assert.ok(markup.includes('清除筛选'), '应给一键清除');
  assert.ok(
    !markup.includes('data-testid="employee-session-row"'),
    '过滤无结果时不应渲染任何已加载行',
  );
  assert.ok(
    !markup.includes('与该员工还没有会话记录'),
    '过滤无结果不得冒充「真没有会话」的空态',
  );

  const clear = findByTypeName(center.render(), 'Button').find((node) =>
    textOf(node.props.children).includes('清除筛选'),
  );
  assert.ok(clear, '应有「清除筛选」按钮');
  clear.props.onClick();
  markup = renderToStaticMarkup(center.render());
  assert.ok(markup.includes('会话 1'), '清除筛选后应恢复已加载列表');
});

test('中栏过滤：标题关键词大小写不敏感，仍只在已加载项内', () => {
  const center = mountCenter();
  const [input] = findByTypeName(center.render(), 'Input');
  input.props.onChange({ target: { value: 'weekly' } });
  const markup = renderToStaticMarkup(center.render());
  assert.ok(markup.includes('Weekly Report'), '关键词应大小写不敏感命中');
  assert.ok(markup.includes('已加载 50 / 共 130'), '过滤不改摘要（摘要说的是已加载/总数）');
});

test('中栏状态：加载中禁用按钮、无下一页不出按钮、加载更多错误独立展示', () => {
  const loading = mountCenter({ sessionsLoadingMore: true });
  const loadingMarkup = loading.ui();
  assert.ok(loadingMarkup.includes('加载中…'), '加载更多进行中应有文案');
  assert.ok(loadingMarkup.includes('disabled'), '加载更多进行中应禁用按钮');

  const done = mountCenter({
    sessions: { data: sessionRows(5), loading: false, error: null },
    sessionsTotal: 5,
    sessionsHasMore: false,
  });
  const doneMarkup = done.ui();
  assert.ok(!doneMarkup.includes('加载更多'), '无下一页时不应出「加载更多」');
  assert.ok(doneMarkup.includes('已加载 5 / 共 5'), '全部加载完摘要应显示 N/N');

  const failed = mountCenter({
    sessionsTotal: 130,
    sessionsHasMore: true,
    sessionsLoadMoreError: '中台暂时不可用',
  });
  const failedMarkup = failed.ui();
  assert.ok(failedMarkup.includes('中台暂时不可用'), '加载更多失败应就地展示');
  assert.ok(failedMarkup.includes('重试'), '加载更多失败应给重试');
  assert.ok(failedMarkup.includes('会话 1'), '失败时旧列表仍应可见');
});

test('中栏空态：没有会话时不出过滤与加载更多', () => {
  const empty = mountCenter({
    sessions: { data: [], loading: false, error: null },
    sessionsTotal: 0,
    sessionsHasMore: false,
  });
  const markup = empty.ui();
  assert.ok(markup.includes('与该员工还没有会话记录'), '真没有会话应走既有空态');
  assert.ok(!markup.includes('仅筛选已加载的会话'), '空态不应出过滤器');
  assert.ok(!markup.includes('加载更多'), '空态不应出加载更多');
});

/* ------------------------- ⑪ 组件与接线护栏 ------------------------- */

test('组件护栏：UI 明示「仅筛选已加载」、加载更多接线、不假装全量搜索', () => {
  const centerSrc = readFileSync(resolve(here, 'EmployeeCenter.tsx'), 'utf8');
  const moduleSrc = readFileSync(resolve(here, 'EmployeeModule.tsx'), 'utf8');
  const hookSrc = readFileSync(resolve(here, 'useEmployeeDesk.ts'), 'utf8');
  const apiSrc = readFileSync(resolve(here, 'api.ts'), 'utf8');

  // 中栏：过滤输入 + 状态筛选 + 仅已加载声明 + 加载更多 + 摘要。
  assert.ok(centerSrc.includes('filterLoadedSessions'), '中栏过滤应走纯函数（仅已加载项）');
  assert.ok(centerSrc.includes('loadedSessionStatuses'), '状态选项应取自已加载项');
  assert.ok(centerSrc.includes('employee.paging.filterOnlyLoaded'), '必须明示「仅筛选已加载的会话」');
  assert.ok(centerSrc.includes('employee.paging.loadMore'), '应有「加载更多」按钮');
  assert.ok(centerSrc.includes('sessionPageSummaryText'), '应显示「已加载 N / 共 M」摘要');
  assert.ok(centerSrc.includes('employee.paging.filterEmpty'), '过滤无结果应与空态区分');
  assert.ok(centerSrc.includes('onLoadMoreSessions'), '加载更多应接线到 hook');
  assert.ok(centerSrc.includes('EmployeeTaskBoardProgress'), '既有任务板挂载不得删除');
  assert.ok(centerSrc.includes('openSessionId === session.sessionId'), '既有 openSession 高亮不得改动');
  assert.ok(!/全部会话搜索|搜索全部|全文搜索/.test(centerSrc), '不得声称全量搜索');

  // 模块：新 props 传递。
  for (const prop of [
    'sessionsTotal',
    'sessionsHasMore',
    'sessionsLoadingMore',
    'sessionsLoadMoreError',
    'onLoadMoreSessions',
  ]) {
    assert.ok(moduleSrc.includes(prop), `EmployeeModule 应传递 ${prop}`);
  }

 // hook：分页透传 + 合并 + 重置 + 独立 loadMore 错误。
  assert.ok(hookSrc.includes('mergeSessionPages'), '加载更多应合并去重');
  assert.ok(hookSrc.includes('sessionPageSummary'), '摘要应与纯函数同源');
  assert.ok(hookSrc.includes('page: 1, pageSize: SESSION_PAGE_SIZE'), '首屏应显式 page 1');
  assert.ok(hookSrc.includes('sessionsLoadingMoreRef.current'), '应有并发保护');
  assert.ok(hookSrc.includes('setSessionsLoadMoreError'), '加载更多失败应有独立错误');
  assert.ok(hookSrc.includes('resetSessionPaging'), '切员工/刷新应重置分页');
  assert.ok(hookSrc.includes('getTaskBoard'), '任务板加载不得被破坏');

  // api：透传 page/pageSize，默认仍 page 1 / pageSize 50。
  assert.ok(apiSrc.includes('SessionPageInput'), 'listSessions 应接受分页入参');
  assert.ok(apiSrc.includes('normalizeSessionPage'), '响应应保留 page/pageSize');
  assert.ok(apiSrc.includes('input?.page ?? 1'), '省略入参时应回落 page 1');
  assert.ok(apiSrc.includes('input?.pageSize ?? SESSION_PAGE_SIZE'), '省略入参时应回落 pageSize 50');

  // 纯函数文件不得碰 IPC / window / React。
  const pureSrc = readFileSync(resolve(here, 'session-paging.ts'), 'utf8');
  assert.ok(!pureSrc.includes('electron'), '纯函数不得碰 IPC');
  assert.ok(!pureSrc.includes('window.'), '纯函数不得碰 window');
  assert.ok(!/from 'react'/.test(pureSrc), '纯函数不得依赖 React');
});

/* --------------------------------- run --------------------------------- */

// hook harness 是异步用例：同步用例全部跑完后统一 await，失败直接让脚本非 0 退出。
await hookTest();
passed += 1;
console.log('ok - hook harness: useEmployeeDesk 分页行为');

assert.ok(passed >= 12, `用例数偏少：${passed}`);
console.log(`session-paging selftest: ${passed} passed`);
