/**
 * C2 员工会话归档渲染层自检（裸 Node + ts.transpileModule + react-dom/server）。
 *
 * 运行：node src/renderer/employee/session-archive.selftest.mjs
 * 覆盖：
 *  ① 归档视图归一：行/信封/坏形状；archivedThreadIdsOf / archivedSessionIdsOf；
 *     archiveDisplayTitle（session title → summary 首行 → null）；
 *  ② 文案 zh/en 键位一致，且没有「撤销/取消归档」入口；
 *  ③ hook harness：openArchives 拉第 1 页、加载更多 page+1、错误可重试、
 *     归档成功本地标记 + notice、缺 threadId 不请求、归档失败原样文案；
 *  ④ 归档抽屉渲染：标题/摘要/归档时间、空态、错误重试、无撤销按钮；
 *  ⑤ 组件护栏：二次确认「确认归档/取消」、归档后不删历史行（徽标）、无 undo。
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
    throw new Error(`session-archive selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireStub, mod, mod.exports);
  return mod.exports;
}

const zhI18n = { resolveRendererLocale: () => 'zh' };
const searchView = loadTsModule(resolve(here, 'employee-session-search-view.ts'));
const archiveView = loadTsModule(resolve(here, 'employee-session-archive-view.ts'), {
  './employee-session-search-view': searchView,
});
const archiveTexts = loadTsModule(resolve(here, 'employee-session-archive-texts.ts'), {
  '../i18n': zhI18n,
});
const archiveTextsEn = loadTsModule(resolve(here, 'employee-session-archive-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'en' },
});
const searchTexts = loadTsModule(resolve(here, 'employee-session-search-texts.ts'), {
  '../i18n': zhI18n,
});
const model = loadTsModule(resolve(here, 'model.ts'));
const paging = loadTsModule(resolve(here, 'session-paging.ts'), {
  './model': model,
  '../i18n': zhI18n,
});

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

function archiveRow(i, overrides = {}) {
  return {
    id: `archive-${i}`,
    employeeId: 'emp-1',
    cloneId: null,
    userId: 1,
    sessionId: `sess-${i}`,
    threadId: `thread-${i}`,
    summary: `摘要 ${i}`,
    archivedAt: '2026-12-25T08:00:00.000Z',
    createdAt: '2026-12-25T08:00:00.000Z',
    ...overrides,
  };
}

/* ---------------------- ① 归档视图归一 ---------------------- */

test('归档行/信封归一：坏行丢弃、total/page/pageSize 保留、坏形状 null', () => {
  const row = archiveView.normalizeEmployeeSessionArchiveView(archiveRow(1));
  assert.equal(row.id, 'archive-1');
  assert.equal(row.threadId, 'thread-1');
  assert.equal(row.userId, 1);
  assert.equal(archiveView.normalizeEmployeeSessionArchiveView({ id: 'x' }), null);
  assert.equal(archiveView.normalizeEmployeeSessionArchiveView(null), null);
  const page = archiveView.normalizeEmployeeSessionArchivePage({
    data: [archiveRow(1), { id: 'bad' }],
    total: 9,
    page: 2,
    pageSize: 20,
  });
  assert.equal(page.items.length, 1);
  assert.equal(page.total, 9);
  assert.equal(page.page, 2);
  assert.equal(page.pageSize, 20);
  assert.equal(archiveView.normalizeEmployeeSessionArchivePage({ data: 'x' }), null);
  assert.equal(archiveView.normalizeEmployeeSessionArchivePage(null), null);
});

test('归档集合/标题：按 threadId 与 sessionId 去重，标题优先会话标题再 summary 首行', () => {
  const rows = [
    archiveView.normalizeEmployeeSessionArchiveView(archiveRow(1)),
    archiveView.normalizeEmployeeSessionArchiveView(archiveRow(2, { threadId: 'thread-1' })),
  ];
  assert.deepEqual(archiveView.archivedThreadIdsOf(rows), ['thread-1']);
  assert.deepEqual(archiveView.archivedSessionIdsOf(rows), ['sess-1', 'sess-2']);
  assert.equal(
    archiveView.archiveDisplayTitle(rows[0], { 'sess-1': ' 订单对账 ' }),
    '订单对账',
  );
  assert.equal(archiveView.archiveDisplayTitle(rows[1], {}), '摘要 2');
  assert.equal(
    archiveView.archiveDisplayTitle({ ...rows[1], summary: '  \n' }, {}),
    null,
  );
  assert.equal(archiveView.archiveShortId(rows[0]), 'sess-1');
});

test('归档文案：zh/en 键位一致；无撤销/取消归档/恢复文案', () => {
  assert.deepEqual(
    Object.keys(archiveTexts.SESSION_ARCHIVE_TEXTS.zh).sort(),
    Object.keys(archiveTexts.SESSION_ARCHIVE_TEXTS.en).sort(),
  );
  for (const dict of [archiveTexts.SESSION_ARCHIVE_TEXTS.zh, archiveTexts.SESSION_ARCHIVE_TEXTS.en]) {
    for (const [key, value] of Object.entries(dict)) {
      const text = typeof value === 'function' ? '' : value;
      assert.ok(!/撤销|取消归档|恢复归档|unarchive|restore|undo/i.test(`${key} ${text}`), `不应有撤销语义：${key}`);
    }
  }
  assert.notEqual(
    archiveTexts.SESSION_ARCHIVE_TEXTS.zh['archive.title'],
    archiveTexts.SESSION_ARCHIVE_TEXTS.en['archive.title'],
  );
});

/* ---------------------- ② 归档抽屉渲染 ---------------------- */

function renderArchiveDrawer(overrides = {}) {
  const ui = createUiStub(React.createElement);
  const Drawer = loadTsModule(resolve(here, 'EmployeeArchiveDrawer.tsx'), {
    react: { ...React, __esModule: true, default: React },
    'lucide-react': createLucideStub(React.createElement),
    '../i18n': { formatLocaleDateTime: () => '2026/12/25 08:00' },
    '../ui': ui,
    './api': { employeeErrorMessage: (err) => String(err) },
    './employee-session-archive-view': archiveView,
    './employee-session-archive-texts': archiveTexts,
  }).default;
  const rows = [archiveView.normalizeEmployeeSessionArchiveView(archiveRow(1))];
  const props = {
    open: true,
    onOpenChange: () => {},
    employeeId: 'emp-1',
    employeeName: '小安',
    archives: { data: rows, loading: false, error: null },
    total: 1,
    hasMore: false,
    loadingMore: false,
    loadMoreError: null,
    sessionTitles: { 'sess-1': '订单对账' },
    onRefresh: () => {},
    onLoadMore: () => {},
    onOpenSession: () => {},
    ...overrides,
  };
  return renderToStaticMarkup(React.createElement(Drawer, props));
}

test('归档抽屉：显示会话标题/摘要/归档时间/总数，空态与错误重试，无撤销按钮', () => {
  const markup = renderArchiveDrawer();
  assert.ok(markup.includes('订单对账'), '应显示会话标题');
  assert.ok(markup.includes('摘要 1'), '应显示归档摘要');
  assert.ok(markup.includes('2026/12/25 08:00'), '应显示归档时间');
  assert.ok(markup.includes('共 1 条'));
  assert.ok(markup.includes('打开会话'));
  assert.ok(!/撤销|取消归档|恢复归档/.test(markup), '归档视图不得出现撤销入口');

  const empty = renderArchiveDrawer({ archives: { data: [], loading: false, error: null }, total: 0 });
  assert.ok(empty.includes('还没有归档的会话'));

  const failed = renderArchiveDrawer({
    archives: { data: null, loading: false, error: '归档服务不可用' },
    total: 0,
  });
  assert.ok(failed.includes('归档服务不可用'));
  assert.ok(failed.includes('重试'));

  const more = renderArchiveDrawer({ hasMore: true });
  assert.ok(more.includes('加载更多'));
});

test('归档抽屉护栏：ESC、详情走 GET /:id、无 dangerouslySetInnerHTML、无撤销 API', () => {
  const src = readFileSync(resolve(here, 'EmployeeArchiveDrawer.tsx'), 'utf8');
  assert.ok(src.includes("event.key !== 'Escape'"));
  assert.ok(src.includes('onOpenChange(false)'));
  assert.ok(src.includes('getEmployeeSessionArchive'), '详情应走 GET /:id');
  assert.ok(src.includes('onLoadMore'));
  assert.ok(!src.includes('dangerouslySetInnerHTML'));
  assert.ok(!/archiveDelete|deleteEmployeeSessionArchive|unarchive|restoreArchive/i.test(src));
  const moduleSrc = readFileSync(resolve(here, 'EmployeeModule.tsx'), 'utf8');
  assert.ok(moduleSrc.includes('EmployeeArchiveDrawer'));
  assert.ok(moduleSrc.includes('EmployeeSearchDrawer'));
  assert.ok(moduleSrc.includes('onOpenArchives={desk.openArchives}'));
});

test('中栏护栏：归档需二次确认、已归档徽标、历史行不删除、无撤销', () => {
  const center = readFileSync(resolve(here, 'EmployeeCenter.tsx'), 'utf8');
  assert.ok(center.includes('confirmArchiveId'), '应有二次确认状态');
  assert.ok(center.includes('archive.confirm'), '应渲染「确认归档」');
  assert.ok(center.includes('archive.cancel'), '应渲染「取消」');
  assert.ok(center.includes('onArchiveSession?.(session)'), '确认后才调用归档');
  assert.ok(center.includes('archive.badge'), '应显示「已归档」徽标');
  assert.ok(center.includes('archivedThreadIds?.includes(session.threadId)'), '徽标按 threadId 匹配');
  assert.ok(center.includes('archivedSessionIds?.includes(session.sessionId)'), '旧数据按 sessionId 匹配');
  assert.ok(center.includes('visibleSessions.map'), '归档后会话仍在历史列表（不删行）');
  assert.ok(!/撤销归档|取消归档|unarchive|restoreArchive/i.test(center));
  const hook = readFileSync(resolve(here, 'useEmployeeDesk.ts'), 'utf8');
  assert.ok(hook.includes('archiveEmployeeSession'));
  assert.ok(hook.includes('archivedThreadIdsOf'));
  assert.ok(!/unarchive|deleteEmployeeSessionArchive|restoreArchive/i.test(hook));
});

/* ---------------------- ③ hook harness ---------------------- */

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

  const flags = { failList: null, failCreate: null, archiveItems: [archiveRow(0)] };
  const calls = { list: [], create: [] };
  const allRows = Array.from({ length: 45 }, (_, i) => archiveRow(i + 1));
  const api = {
    __esModule: true,
    getEmployeeSession: async () => ({ authenticated: true }),
    listMyEmployees: async () => ({
      items: [
        {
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
        },
      ],
      total: 1,
    }),
    listDirectory: async () => ({ items: [], total: 0 }),
    listAccessRequests: async () => ({ items: [], total: 0 }),
    listSessions: async () => ({
      items: [
        { sessionId: 'sess-1', threadId: 'thread-1', title: '订单对账', status: 'succeeded', createdAt: null, lastActiveAt: null },
        { sessionId: 'sess-legacy', title: '旧会话', status: 'succeeded', createdAt: null, lastActiveAt: null },
      ],
      total: 2,
      page: 1,
      pageSize: 50,
    }),
    getTaskBoard: async () => ({ items: [], total: 0 }),
    setFavorite: async () => {},
    employeeErrorMessage: (err) => (err instanceof Error ? err.message : '请求失败'),
    searchEmployeeSessionMessages: async () => ({ items: [], nextCursor: null }),
    resolveEmployeeSessionEmployeeId: async () => null,
    listEmployeeSessionArchives: async (employeeId, page, pageSize) => {
      calls.list.push({ employeeId, page, pageSize });
      if (flags.failList) throw new Error(flags.failList);
      const size = pageSize ?? 20;
      const p = page ?? 1;
      const items = allRows.slice((p - 1) * size, p * size).map((row) => ({
        ...row,
        employeeId,
      }));
      return { items, total: allRows.length, page: p, pageSize: size };
    },
    archiveEmployeeSession: async (threadId) => {
      calls.create.push(threadId);
      if (flags.failCreate) throw new Error(flags.failCreate);
      return archiveRow(99, { threadId, sessionId: 'sess-1' });
    },
    getEmployeeSessionArchive: async () => archiveRow(1),
  };
  globalThis.window = { setTimeout: () => 0, clearTimeout: () => {} };
  const desk = loadTsModule(resolve(here, 'useEmployeeDesk.ts'), {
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
  // 自动徽标集合（pageSize 100）
  assert.ok(calls.list.some((c) => c.pageSize === 100), '切员工应拉归档徽标集合');
  assert.ok(frame.archivedThreadIds.includes('thread-1'));

  // 打开归档视图 → 第 1 页
  const listBefore = calls.list.length;
  frame.openArchives();
  frame = runner.render(() => Hook(true));
  runner.flush();
  await settle();
  frame = runner.render(() => Hook(true));
  assert.equal(frame.archivesOpen, true);
  assert.ok(calls.list.length > listBefore);
  const firstArchiveCall = calls.list[calls.list.length - 1];
  assert.equal(firstArchiveCall.employeeId, 'emp-1');
  assert.equal(firstArchiveCall.page, 1);
  assert.equal(firstArchiveCall.pageSize, 20);
  assert.equal(frame.archives.data.length, 20);
  assert.equal(frame.archivesTotal, 45);
  assert.equal(frame.archivesHasMore, true);

  // 加载更多 page 2 / page 3
  await frame.loadMoreArchives();
  frame = runner.render(() => Hook(true));
  assert.equal(calls.list.at(-1).page, 2);
  assert.equal(frame.archives.data.length, 40);
  assert.equal(frame.archivesHasMore, true);
  await frame.loadMoreArchives();
  frame = runner.render(() => Hook(true));
  assert.equal(calls.list.at(-1).page, 3);
  assert.equal(frame.archives.data.length, 45);
  assert.equal(frame.archivesHasMore, false);

  // 错误态：保留可重试（错误 → 重试成功）
  flags.failList = '归档服务不可用';
  await frame.loadArchives('emp-1');
  frame = runner.render(() => Hook(true));
  assert.equal(frame.archives.error, '归档服务不可用');
  flags.failList = null;
  await frame.loadArchives('emp-1');
  frame = runner.render(() => Hook(true));
  assert.equal(frame.archives.error, null);
  assert.equal(frame.archives.data.length, 20);

  // 归档成功：调用 create(threadId)、本地标记、notice
  const target = frame.sessions.data.find((s) => s.sessionId === 'sess-1');
  const ok = await frame.archiveSession(target);
  frame = runner.render(() => Hook(true));
  assert.equal(ok, true);
  assert.deepEqual(calls.create, ['thread-1']);
  assert.ok(frame.archivedThreadIds.includes('thread-1'));
  assert.ok(frame.archivedSessionIds.includes('sess-1'));
  assert.ok(frame.notice.includes('已归档'));
  assert.equal(frame.archivingThreadId, null);

  // 缺 threadId：不发请求、明确提示
  const legacy = frame.sessions.data.find((s) => s.sessionId === 'sess-legacy');
  const before = calls.create.length;
  const legacyOk = await frame.archiveSession(legacy);
  frame = runner.render(() => Hook(true));
  assert.equal(legacyOk, false);
  assert.equal(calls.create.length, before, '缺 threadId 不得调用归档桥');
  assert.ok(frame.notice.includes('缺少线程信息'));

  // 归档失败：原样错误文案（如重复归档冲突）、返回 false
  flags.failCreate = '该线程已归档';
  const failedOk = await frame.archiveSession(target);
  frame = runner.render(() => Hook(true));
  assert.equal(failedOk, false);
  assert.ok(frame.notice.includes('该线程已归档'));
  assert.equal(frame.archivingThreadId, null);
  flags.failCreate = null;

  frame.closeArchives();
  frame = runner.render(() => Hook(true));
  assert.equal(frame.archivesOpen, false);
}

/* ---------------------- run ---------------------- */

await hookTest();
passed += 1;
console.log('ok - hook harness：归档列表/加载更多/错误重试/归档成功与失败/缺 threadId');

assert.ok(passed >= 7, `用例数偏少：${passed}`);
console.log(`session-archive selftest: ${passed} passed`);
