/**
 * C1 员工会话全文检索渲染层自检（裸 Node + ts.transpileModule + react-dom/server）。
 *
 * 运行：node src/renderer/employee/session-search.selftest.mjs
 * 覆盖：
 *  ① prepareSessionSearchInput：空 q → null、trim/钳 100、limit 钳 1..50、cursor 原样；
 *  ② normalizeSessionSearchResult：坏行丢弃、nextCursor/total、整体坏形状 null；
 *  ③ splitSnippetSegments：`[[...]]` 高亮数组、未闭合括号/HTML 只当纯文本；
 *  ④ employeeIdFromSessionDetail：session.contextJson.employeeId 解析与缺字段 null；
 *  ⑤ API：空 q 不发桥、入参归一、错误信封透传、threadId 归一保留；
 *  ⑥ 抽屉渲染：snippet 含 <img onerror> 只转义为文本、无 <img>、<mark> 高亮、加载更多；
 *  ⑦ hook harness：检索/加载更多/空 q/错误态/命中解析 employeeId 后 openSessionAt；
 *     解析失败明确提示且不跳转；focusSeq 设置与普通打开清除；
 *  ⑧ 组件护栏：ESC 关闭、无 dangerouslySetInnerHTML、文案 zh/en 键位一致。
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
    throw new Error(`session-search selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireStub, mod, mod.exports);
  return mod.exports;
}

const zhI18n = { resolveRendererLocale: () => 'zh' };
const searchView = loadTsModule(resolve(here, 'employee-session-search-view.ts'));
const searchTexts = loadTsModule(resolve(here, 'employee-session-search-texts.ts'), {
  '../i18n': zhI18n,
});
const searchTextsEn = loadTsModule(resolve(here, 'employee-session-search-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'en' },
});
const model = loadTsModule(resolve(here, 'model.ts'));
const paging = loadTsModule(resolve(here, 'session-paging.ts'), {
  './model': model,
  '../i18n': zhI18n,
});
// C3（Wave 28）：useEmployeeDesk 新增会话标题接线，注入真模块（不伪造行为）。
const titleTexts = loadTsModule(resolve(here, 'session-title-texts.ts'), { '../i18n': zhI18n });
const titlePure = loadTsModule(resolve(here, 'session-title.ts'), {
  './model': model,
  './session-title-texts': titleTexts,
});
// Wave 28 C9（w28-approval-history，并发切片）：api.ts 另引审批历史视图，同表注入。
let approvalHistoryView = {};
try {
  approvalHistoryView = loadTsModule(resolve(here, 'session-approval-history-view.ts'), {
    '../i18n': zhI18n,
  });
} catch {
  approvalHistoryView = {}; // 并发切片模块尚未定型：只需依赖可解析，本文件不测它
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

/* ---------------------- ① 入参收敛 ---------------------- */

test('prepareSessionSearchInput：空 q → null；trim/钳 100；limit 钳 1..50；cursor 原样', () => {
  assert.equal(searchView.prepareSessionSearchInput(null), null);
  assert.equal(searchView.prepareSessionSearchInput({ q: '   ' }), null);
  assert.equal(searchView.prepareSessionSearchInput({ q: 'x'.repeat(300) }).q.length, 100);
  assert.equal(searchView.prepareSessionSearchInput({ q: '  预算  ' }).q, '预算');
  const limited = searchView.prepareSessionSearchInput({ q: 'a', limit: 999 });
  assert.equal(limited.limit, 50);
  assert.equal(searchView.prepareSessionSearchInput({ q: 'a', limit: 0 }).limit, 1);
  assert.equal(searchView.prepareSessionSearchInput({ q: 'a' }).limit, 20);
  const cursor = 'opaque==+/ x';
  assert.equal(searchView.prepareSessionSearchInput({ q: 'a', cursor }).cursor, cursor);
  assert.equal(searchView.prepareSessionSearchInput({ q: 'a', role: 'root' }).role, undefined);
  assert.equal(searchView.prepareSessionSearchInput({ q: 'a', role: 'user' }).role, 'user');
});

/* ---------------------- ② 响应归一 ---------------------- */

test('normalizeSessionSearchResult：坏行丢弃、nextCursor/total 只认合法形状', () => {
  const page = searchView.normalizeSessionSearchResult({
    items: [
      { sessionId: 's1', seq: 2, role: 'assistant', toolName: null, snippet: 'a [[b]] c', createdAt: null },
      { sessionId: 's2', seq: 1, role: 'user', snippet: '缺 toolName' },
      { sessionId: '', seq: 1, role: 'user', snippet: '缺 id' },
      { sessionId: 's2', seq: -3, role: 'user', snippet: 'seq 非法' },
      { sessionId: 's2', seq: 1, role: 'user' },
      'junk',
    ],
    nextCursor: 'c1',
    total: 9,
  });
  assert.equal(page.items.length, 2);
  assert.equal(page.items[0].toolName, null);
  assert.equal(page.items[1].toolName, null);
  assert.equal(page.nextCursor, 'c1');
  assert.equal(page.total, 9);
  assert.equal(searchView.normalizeSessionSearchResult({ items: 'x' }), null);
  assert.equal(searchView.normalizeSessionSearchResult(null), null);
  const bare = searchView.normalizeSessionSearchResult({ items: [] });
  assert.equal(bare.nextCursor, null);
  assert.equal('total' in bare, false);
});

/* ---------------------- ③ snippet 高亮 ---------------------- */

test('splitSnippetSegments：双方括号高亮；未闭合括号与 HTML 标签只是普通文本', () => {
  const segments = searchView.splitSnippetSegments('预算 [[超支]] 了 [[另]]');
  assert.deepEqual(
    segments.map((s) => `${s.hit ? 'H' : 'T'}:${s.text}`),
    ['T:预算 ', 'H:超支', 'T: 了 ', 'H:另'],
  );
  const html = '<img src=x onerror=alert(1)> [[命中]]';
  const htmlSegments = searchView.splitSnippetSegments(html);
  assert.equal(htmlSegments[0].text, '<img src=x onerror=alert(1)> ');
  assert.equal(htmlSegments[0].hit, false);
  assert.equal(htmlSegments[1].hit, true);
  const unclosed = searchView.splitSnippetSegments('a [[ 未闭合');
  assert.deepEqual(unclosed, [{ text: 'a [[ 未闭合', hit: false }]);
  assert.deepEqual(searchView.splitSnippetSegments(''), []);
});

/* ---------------------- ④ employeeId 解析 ---------------------- */

test('employeeIdFromSessionDetail：session.contextJson.employeeId；缺字段/坏形状 → null', () => {
  assert.equal(
    searchView.employeeIdFromSessionDetail({
      session: { id: 's', contextJson: { employeeId: ' emp-1 ' } },
    }),
    'emp-1',
  );
  assert.equal(searchView.employeeIdFromSessionDetail({ session: { contextJson: {} } }), null);
  assert.equal(searchView.employeeIdFromSessionDetail({ session: { contextJson: 'x' } }), null);
  assert.equal(searchView.employeeIdFromSessionDetail({ session: {} }), null);
  assert.equal(searchView.employeeIdFromSessionDetail(null), null);
  assert.equal(searchView.sessionShortId('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'), 'aaaaaaaa');
});

/* ---------------------- ⑤ API 桥 ---------------------- */

const employee = {
  employeeId: 'emp-1',
  name: '小安',
  title: '客服专员',
  avatar: null,
  version: 1,
  capabilities: [],
  threadCount: 1,
  lastActiveAt: null,
  remainingDailyRuns: null,
  favorite: false,
};

async function apiTests() {
  const calls = [];
  const responses = {
    employeeSessionSearch: { ok: true, data: { items: [], nextCursor: null } },
  };
  const bridge = {
    employeeSessionSearch: async (input) => {
      calls.push(['employeeSessionSearch', input]);
      return responses.employeeSessionSearch;
    },
    employeeSessionDetail: async (input) => {
      calls.push(['employeeSessionDetail', input]);
      return { ok: true, data: { session: { contextJson: { employeeId: 'emp-9' } } } };
    },
    employeeSessionArchiveCreate: async (input) => {
      calls.push(['employeeSessionArchiveCreate', input]);
      return { ok: true, data: archiveRow };
    },
    employeeSessionArchiveList: async (input) => {
      calls.push(['employeeSessionArchiveList', input]);
      return { ok: true, data: { data: [archiveRow], total: 1, page: 2, pageSize: 20 } };
    },
    employeeSessionArchiveGet: async (input) => {
      calls.push(['employeeSessionArchiveGet', input]);
      return { ok: true, data: archiveRow };
    },
  };
  globalThis.window = { electronAPI: { acfConsole: bridge } };
  const api = loadTsModule(resolve(here, 'api.ts'), {
    './employee-read-cursor': loadTsModule(resolve(here, 'employee-read-cursor.ts')),
    '../ipc-error': { ipcErrorMessage: (err) => (err instanceof Error ? err.message : String(err ?? '')) },
    '../acf-console/api': { getSession: async () => null },
    './model': model,
    './texts': loadTsModule(resolve(here, 'texts.ts'), { '../i18n': zhI18n }),
    './employee-session-search-texts': searchTexts,
    './employee-session-search-view': searchView,
    './employee-session-archive-view': loadTsModule(resolve(here, 'employee-session-archive-view.ts'), {
      './employee-session-search-view': searchView,
    }),
    './session-paging': paging,
    './session-title': titlePure,
    './session-approval-history-view': approvalHistoryView,
  });

  await api.searchEmployeeSessionMessages({ q: '  预算  ', role: 'user', limit: 99 });
  assert.deepEqual(calls[0], [
    'employeeSessionSearch',
    { q: '预算', role: 'user', limit: 50 },
  ]);
  const before = calls.length;
  await assert.rejects(() => api.searchEmployeeSessionMessages({ q: '   ' }), /请输入检索关键词/);
  assert.equal(calls.length, before, '空 q 不得发桥');

  responses.employeeSessionSearch = { ok: false, error: '无权查看该会话' };
  await assert.rejects(() => api.searchEmployeeSessionMessages({ q: 'x' }), /无权查看该会话/);
  responses.employeeSessionSearch = { ok: true, data: { nope: true } };
  await assert.rejects(() => api.searchEmployeeSessionMessages({ q: 'x' }), /数据形状异常/);

  // C2 API（同一桥对象；归档视图归一也在这里验一次）
  const created = await api.archiveEmployeeSession('thread-1', '  摘要  ');
  assert.equal(created.id, 'archive-1');
  assert.deepEqual(calls.at(-1), ['employeeSessionArchiveCreate', { threadId: 'thread-1', summary: '摘要' }]);
  const page = await api.listEmployeeSessionArchives('emp-1', 2, 20);
  assert.equal(page.items.length, 1);
  assert.equal(page.page, 2);
  assert.deepEqual(calls.at(-1), [
    'employeeSessionArchiveList',
    { employeeId: 'emp-1', page: 2, pageSize: 20 },
  ]);
  const got = await api.getEmployeeSessionArchive('archive-1');
  assert.equal(got.threadId, 'thread-1');
  assert.deepEqual(calls.at(-1), ['employeeSessionArchiveGet', { id: 'archive-1' }]);

  // 命中 → employeeId 解析（走 employeeSessionDetail 原始响应）
  assert.equal(await api.resolveEmployeeSessionEmployeeId('sess-1'), 'emp-9');
  assert.deepEqual(calls.at(-1), ['employeeSessionDetail', { sessionId: 'sess-1' }]);

  // threadId 保留进视图模型（旧数据缺省）
  const normalized = paging.normalizeSessionPage(
    {
      data: [
        { sessionId: 's1', threadId: 't1', title: '有线程', status: 'succeeded' },
        { sessionId: 's2', title: '旧数据', status: 'succeeded' },
      ],
      total: 2,
      page: 1,
      pageSize: 50,
    },
    { page: 1, pageSize: 50 },
  );
  assert.equal(normalized.items[0].threadId, 't1');
  assert.equal('threadId' in normalized.items[1], false);
}

const archiveRow = {
  id: 'archive-1',
  employeeId: 'emp-1',
  cloneId: null,
  userId: 1,
  sessionId: 'sess-1',
  threadId: 'thread-1',
  summary: '摘要',
  archivedAt: '2026-12-25T08:00:00.000Z',
  createdAt: '2026-12-25T08:00:00.000Z',
};

/* ---------------------- ⑥ 抽屉渲染 ---------------------- */

function renderSearchDrawer(overrides = {}) {
  const ui = createUiStub(React.createElement);
  const Drawer = loadTsModule(resolve(here, 'EmployeeSearchDrawer.tsx'), {
    react: { ...React, __esModule: true, default: React },
    'lucide-react': createLucideStub(React.createElement),
    '../i18n': { formatLocaleDateTime: () => '12-25 08:00' },
    '../ui': ui,
    './employee-session-search-view': searchView,
    './employee-session-search-texts': searchTexts,
  }).default;
  const props = {
    open: true,
    onOpenChange: () => {},
    query: '预算',
    onQueryChange: () => {},
    role: '',
    onRoleChange: () => {},
    items: [
      {
        sessionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        seq: 4,
        role: 'assistant',
        toolName: null,
        snippet: '<img src=x onerror=alert(1)> 预算 [[超支]]',
        createdAt: '2026-12-25T08:00:00.000Z',
      },
    ],
    total: 3,
    nextCursor: 'cursor-1',
    loading: false,
    loadingMore: false,
    error: null,
    searched: true,
    resolving: false,
    resolveError: null,
    onSubmit: () => {},
    onLoadMore: () => {},
    onOpenHit: () => {},
    ...overrides,
  };
  return renderToStaticMarkup(React.createElement(Drawer, props));
}

test('搜索抽屉：<img onerror> 只当文本（转义、无 <img>）、命中 <mark>、加载更多/元信息', () => {
  const markup = renderSearchDrawer();
  assert.ok(markup.includes('&lt;img src=x onerror=alert(1)&gt;'), 'snippet 的 HTML 必须被转义为文本');
  assert.ok(!markup.includes('<img'), '绝不能渲染 snippet 里的 <img>');
  assert.ok(markup.includes('<mark'), '[[命中]] 应渲染为 mark 高亮');
  assert.ok(markup.includes('超支'));
  assert.ok(markup.includes('第 4 步'), '应显示 seq');
  assert.ok(markup.includes('aaaaaaaa'), '应显示 session 短 id');
  assert.ok(markup.includes('加载更多'), 'nextCursor 存在时应出加载更多');
  assert.ok(markup.includes('共 3 条命中'));
  assert.ok(!markup.includes('还没有'), '有结果不应出空态');
});

test('搜索抽屉：空态、错误态（可重试）、解析失败提示、无 nextCursor 不出加载更多', () => {
  const initial = renderSearchDrawer({ searched: false, items: [], total: null, nextCursor: null }); // mutation-residue-ok: 测试夹具：total 未知用 null 表示尚未返回，非钉死常量
  assert.ok(initial.includes('输入关键词开始检索'));
  assert.ok(!initial.includes('加载更多'));

  const empty = renderSearchDrawer({ items: [], total: 0, nextCursor: null });
  assert.ok(empty.includes('没有找到匹配的消息'));

  const failed = renderSearchDrawer({ error: '中台暂时不可用', items: [], total: null }); // mutation-residue-ok: 测试夹具：total 未知用 null 表示尚未返回，非钉死常量
  assert.ok(failed.includes('中台暂时不可用'));
  assert.ok(failed.includes('重试'));

  const resolveFailed = renderSearchDrawer({ resolveError: '无法确定该命中会话所属的员工' });
  assert.ok(resolveFailed.includes('无法确定该命中会话所属的员工'));

  const noMore = renderSearchDrawer({ nextCursor: null });
  assert.ok(!noMore.includes('加载更多'));
});

test('搜索抽屉护栏：ESC 关闭、不使用 dangerouslySetInnerHTML、文案 zh/en 键位一致', () => {
  const src = readFileSync(resolve(here, 'EmployeeSearchDrawer.tsx'), 'utf8');
  // C6：Esc 与 dialog 语义由 ui/overlays 基元统一提供；抽屉内不得再挂一份 keydown。
  assert.ok(src.includes('<Dialog'), '抽屉仍走 ui 覆盖层基元');
  assert.ok(!src.includes("addEventListener('keydown'"), 'Esc 不得在抽屉内重复实现');
  assert.ok(src.includes('onOpenChange(false)'), '关闭按钮应走 onOpenChange');
  assert.ok(!/dangerouslySetInnerHTML\s*=/.test(src), '绝不能使用 innerHTML 渲染 snippet');
  assert.ok(src.includes('splitSnippetSegments'), 'snippet 应走纯函数拆段');
  assert.ok(src.includes('onLoadMore'), '应接线加载更多');
  assert.deepEqual(
    Object.keys(searchTexts.SESSION_SEARCH_TEXTS.zh).sort(),
    Object.keys(searchTexts.SESSION_SEARCH_TEXTS.en).sort(),
    '搜索文案 zh/en 键位必须一致',
  );
  assert.notEqual(
    searchTexts.SESSION_SEARCH_TEXTS.zh['search.title'],
    searchTexts.SESSION_SEARCH_TEXTS.en['search.title'],
  );
});

/* ---------------------- ⑦ hook harness ---------------------- */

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
  for (let i = 0; i < 5; i += 1) await new Promise((done) => setImmediate(done));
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
  const texts = loadTsModule(resolve(here, 'texts.ts'), { '../i18n': zhI18n });
  const shared = loadTsModule(resolve(here, 'shared.tsx'), {
    react: { ...React, __esModule: true, default: React },
    '../ui': uiStub,
    './texts': texts,
  });
  const archiveView = loadTsModule(resolve(here, 'employee-session-archive-view.ts'), {
    './employee-session-search-view': searchView,
  });
  const archiveTexts = loadTsModule(resolve(here, 'employee-session-archive-texts.ts'), {
    '../i18n': zhI18n,
  });

  const calls = { search: [], resolve: [], archive: [], archives: [] };
  const flags = { failSearch: null, resolveEmployeeId: 'emp-1', archiveItems: [] };
  const api = {
    __esModule: true,
    getEmployeeSession: async () => ({ authenticated: true }),
    listMyEmployees: async () => ({ items: [employee], total: 1 }),
    listDirectory: async () => ({ items: [], total: 0 }),
    listAccessRequests: async () => ({ items: [], total: 0 }),
    listSessions: async () => ({
      items: [
        { sessionId: 'sess-1', threadId: 'thread-1', title: '会话一', status: 'succeeded', createdAt: null, lastActiveAt: null },
      ],
      total: 1,
      page: 1,
      pageSize: 50,
    }),
    getTaskBoard: async () => ({ items: [], total: 0 }),
    setFavorite: async () => {},
    employeeErrorMessage: (err) => (err instanceof Error ? err.message : '请求失败'),
    searchEmployeeSessionMessages: async (input) => {
      calls.search.push(input);
      if (flags.failSearch) throw new Error(flags.failSearch);
      if (input.cursor === 'cursor-1') {
        return {
          items: [
            { sessionId: 'sess-1', seq: 8, role: 'assistant', toolName: null, snippet: '第二页 [[命中]]', createdAt: null },
          ],
          nextCursor: null,
          total: 3,
        };
      }
      return {
        items: [
          { sessionId: 'sess-1', seq: 4, role: 'user', toolName: null, snippet: '预算 [[超支]]', createdAt: null },
        ],
        nextCursor: 'cursor-1',
        total: 3,
      };
    },
    resolveEmployeeSessionEmployeeId: async (sessionId) => {
      calls.resolve.push(sessionId);
      return flags.resolveEmployeeId;
    },
    listEmployeeSessionArchives: async (employeeId, page, pageSize) => {
      calls.archives.push({ employeeId, page, pageSize });
      return { items: flags.archiveItems, total: flags.archiveItems.length, page: page ?? 1, pageSize: pageSize ?? 20 };
    },
    archiveEmployeeSession: async (threadId) => {
      calls.archive.push(threadId);
      return archiveRow;
    },
    getEmployeeSessionArchive: async () => archiveRow,
  };
  globalThis.window = { setTimeout: () => 0, clearTimeout: () => {} };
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
  frame = runner.render(() => Hook(true));
  assert.equal(frame.auth, 'authed');

  frame.selectEmployee('emp-1');
  frame = runner.render(() => Hook(true));
  runner.flush();
  await settle();
  frame = runner.render(() => Hook(true));
  assert.equal(frame.selectedId, 'emp-1');

  // 打开检索 + 新检索
  frame.openSearch();
  frame = runner.render(() => Hook(true));
  assert.equal(frame.searchOpen, true);
  frame.setSearchQuery('  预算  ');
  frame = runner.render(() => Hook(true));
  await frame.runSearch();
  frame = runner.render(() => Hook(true));
  assert.equal(calls.search.length, 1);
  assert.deepEqual(calls.search[0], { q: '预算', limit: 20 }, '搜索入参应 trim + 默认 limit 20');
  assert.equal(frame.searchItems.length, 1);
  assert.equal(frame.searchNextCursor, 'cursor-1');
  assert.equal(frame.searchTotal, 3);
  assert.equal(frame.searchSearched, true);
  assert.equal(frame.searchError, null);

  // 加载更多：cursor 原样透传、追加
  await frame.loadMoreSearch();
  frame = runner.render(() => Hook(true));
  assert.equal(calls.search.length, 2);
  assert.equal(calls.search[1].cursor, 'cursor-1', 'cursor 必须原样透传');
  assert.equal(frame.searchItems.length, 2);
  assert.equal(frame.searchNextCursor, null);

  // 空 q：不发请求 + 明确错误
  frame.setSearchQuery('   ');
  frame = runner.render(() => Hook(true));
  const beforeEmpty = calls.search.length;
  await frame.runSearch();
  frame = runner.render(() => Hook(true));
  assert.equal(calls.search.length, beforeEmpty, '空 q 不得发请求');
  assert.ok(frame.searchError.includes('请输入检索关键词'));
  assert.equal(frame.searchSearched, false);

  // 错误态
  flags.failSearch = '中台暂时不可用';
  frame.setSearchQuery('预算');
  frame = runner.render(() => Hook(true));
  await frame.runSearch();
  frame = runner.render(() => Hook(true));
  assert.equal(frame.searchError, '中台暂时不可用');
  flags.failSearch = null;
  await frame.runSearch();
  frame = runner.render(() => Hook(true));
  assert.equal(frame.searchError, null);
  assert.equal(frame.searchItems.length, 1);

  // 点击命中：解析 employeeId → openSessionAt（selectedId/leftTab/openSessionId/focusSeq）
  frame.openSearch();
  frame = runner.render(() => Hook(true));
  const hit = frame.searchItems[0];
  await frame.openSearchHit(hit);
  frame = runner.render(() => Hook(true));
  assert.deepEqual(calls.resolve, ['sess-1']);
  assert.equal(frame.selectedId, 'emp-1');
  assert.equal(frame.leftTab, 'mine');
  assert.equal(frame.openSessionId, 'sess-1');
  assert.equal(frame.focusSeq, 4);
  assert.equal(frame.searchOpen, false);

  // 普通打开会话 → 清掉 focusSeq（避免误滚）
  frame.openSession('sess-1');
  frame = runner.render(() => Hook(true));
  assert.equal(frame.focusSeq, null);
  // 直接 openSessionAt 带 seq
  frame.openSessionAt('emp-1', 'sess-1', 9);
  frame = runner.render(() => Hook(true));
  assert.equal(frame.focusSeq, 9);
  assert.equal(frame.openSessionId, 'sess-1');

  // 解析不到 employeeId：明确提示且不跳转
  flags.resolveEmployeeId = null;
  frame.openSearch();
  frame = runner.render(() => Hook(true));
  await frame.openSearchHit({
    sessionId: 'sess-unknown',
    seq: 2,
    role: 'user',
    toolName: null,
    snippet: 'x',
    createdAt: null,
  });
  frame = runner.render(() => Hook(true));
  assert.ok(frame.searchResolveError.includes('无法确定该命中会话所属的员工'), '应给明确提示');
  assert.equal(frame.openSessionId, 'sess-1', '解析失败不得跳转');
  assert.equal(frame.focusSeq, 9, '解析失败不得改 focusSeq');
  assert.equal(frame.searchOpen, true, '解析失败应留在搜索抽屉');

  // 解析成功但不在我的员工列表：刷新一次仍没有 → 不跳
  flags.resolveEmployeeId = 'emp-other';
  await frame.openSearchHit({
    sessionId: 'sess-other',
    seq: 1,
    role: 'user',
    toolName: null,
    snippet: 'x',
    createdAt: null,
  });
  frame = runner.render(() => Hook(true));
  assert.ok(frame.searchResolveError.includes('无法确定'));
  assert.equal(frame.openSessionId, 'sess-1');
}

/* ---------------------- run ---------------------- */

await apiTests();
passed += 1;
console.log('ok - API 桥：检索入参/错误信封/threadId 归一/employeeId 解析/归档桥');

test('hook harness 源码含搜索状态与 openSessionAt（接线护栏）', () => {
  const src = readFileSync(resolve(here, 'useEmployeeDesk.ts'), 'utf8');
  assert.ok(src.includes('searchEmployeeSessionMessages'));
  assert.ok(src.includes('resolveEmployeeSessionEmployeeId'));
  assert.ok(src.includes('openSessionAt'));
  assert.ok(src.includes('focusSeq'));
  assert.ok(src.includes('loadMoreSearch'));
  const center = readFileSync(resolve(here, 'EmployeeCenter.tsx'), 'utf8');
  assert.ok(center.includes('focusSeq={focusSeq ?? null}'), 'EmployeeCenter 应把 focusSeq 传给 SessionPane');
  assert.ok(center.includes('onOpenSearch'), '应接搜索入口');
  assert.ok(center.includes('data-step-seq') === false, 'data-step-seq 在 SessionPaneParts 而不是 Center');
  const parts = readFileSync(resolve(here, 'SessionPaneParts.tsx'), 'utf8');
  assert.ok(parts.includes('data-step-seq={step.seq}'), '每个 step 外层应有 data-step-seq');
  const pane = readFileSync(resolve(here, 'SessionPane.tsx'), 'utf8');
  assert.ok(pane.includes('useEmployeeSessionFocus(focusSeq, detail)'), 'SessionPane 应挂定位 hook');
  const focusHook = readFileSync(resolve(here, 'employee-session-focus.ts'), 'utf8');
  assert.ok(focusHook.includes("querySelectorAll('[data-step-seq]')"), '应通过 data-step-seq 定位');
  assert.ok(focusHook.includes('scrollIntoView'), '应滚到命中步骤');
  assert.ok(focusHook.includes('focusAppliedRef'), 'detail 更新不应重复强制滚动');
  assert.ok(!pane.includes('dangerouslySetInnerHTML'));
  assert.ok(!center.includes('dangerouslySetInnerHTML'));
});

await hookTest();
passed += 1;
console.log('ok - hook harness：搜索/加载更多/空 q/错误/命中解析/openSessionAt');

assert.ok(passed >= 10, `用例数偏少：${passed}`);
console.log(`session-search selftest: ${passed} passed`);
