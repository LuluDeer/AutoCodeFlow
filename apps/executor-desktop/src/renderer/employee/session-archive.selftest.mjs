/**
 * C2 员工会话归档渲染层自检（裸 Node + ts.transpileModule + react-dom/server）。
 *
 * 运行：node src/renderer/employee/session-archive.selftest.mjs
 * 覆盖：
 *  ① 归档视图归一：行/信封/坏形状；archivedThreadIdsOf / archivedSessionIdsOf；
 *     archiveDisplayTitle（session title → summary 首行 → null）；
 *  ② 文案 zh/en 键位一致；取消归档文案双语齐备且无「批量」语义；
 *  ③ API 桥：deleteEmployeeSessionArchive 走 employeeSessionArchiveDelete({id})，
 *     成功归一 / 错误信封原样 / 坏形状拒绝；
 *  ④ hook harness：openArchives 拉第 1 页、加载更多 page+1、错误可重试、
 *     归档成功本地标记 + notice、缺 threadId 不请求、归档失败原样文案；
 *     取消归档成功 → 调 delete、行消失、归档列表与已归档集合刷新、notice；
 *     取消归档失败 → 保留归档行/集合、返回可读错误；重试成功；并发互斥；
 *     取消归档后可重新归档；
 *  ⑤ 归档抽屉渲染：标题/摘要/归档时间、空态、错误重试、取消归档按钮；
 *  ⑥ 抽屉交互：点「取消归档」→ 二次确认（确认取消归档 / 取消）→ 确认才调用；
 *     取消不调用；失败保留行 + 可读错误 + 重试；成功后行消失；
 *  ⑦ 组件护栏：无 dangerouslySetInnerHTML、无批量取消、接线到 hook。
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
async function testAsync(name, fn) {
  await fn();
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

test('归档文案：zh/en 键位一致；取消归档文案双语齐备且无批量语义', () => {
  assert.deepEqual(
    Object.keys(archiveTexts.SESSION_ARCHIVE_TEXTS.zh).sort(),
    Object.keys(archiveTexts.SESSION_ARCHIVE_TEXTS.en).sort(),
  );
  for (const key of [
    'archive.unarchive',
    'archive.unarchiveConfirm',
    'archive.unarchiveHint',
    'archive.unarchiveSuccess',
    'archive.unarchiveFailed',
    'archive.unarchiving',
    'archive.unarchiveUnavailable',
  ]) {
    const zh = archiveTexts.SESSION_ARCHIVE_TEXTS.zh[key];
    const en = archiveTexts.SESSION_ARCHIVE_TEXTS.en[key];
    assert.equal(typeof zh, 'string', `${key} 应有中文文案`);
    assert.equal(typeof en, 'string', `${key} 应有英文文案`);
    assert.ok(zh.length > 0 && en.length > 0, `${key} 文案不得为空`);
  }
  assert.equal(archiveTexts.tSessionArchive('archive.unarchive'), '取消归档');
  assert.equal(archiveTexts.tSessionArchive('archive.unarchiveConfirm'), '确认取消归档');
  assert.ok(archiveTexts.tSessionArchive('archive.unarchiveHint').includes('不会被删除'));
  assert.ok(archiveTexts.tSessionArchive('archive.unarchiveHint').includes('重新归档'));
  for (const dict of [archiveTexts.SESSION_ARCHIVE_TEXTS.zh, archiveTexts.SESSION_ARCHIVE_TEXTS.en]) {
    for (const [key, value] of Object.entries(dict)) {
      const text = typeof value === 'function' ? '' : value;
      assert.ok(!/批量|全部取消|bulk|unarchiveAll|unarchive-all/i.test(`${key} ${text}`), `不应有批量取消语义：${key}`);
      assert.ok(!/撤销归档|恢复归档|restore|undo/i.test(`${key} ${text}`), `取消归档不是撤销/恢复：${key}`);
    }
  }
  assert.notEqual(
    archiveTexts.SESSION_ARCHIVE_TEXTS.zh['archive.title'],
    archiveTexts.SESSION_ARCHIVE_TEXTS.en['archive.title'],
  );
});

/* ---------------------- ② API 桥：deleteEmployeeSessionArchive ---------------------- */

async function apiBridgeTest() {
  const calls = [];
  let response = { ok: true, data: archiveRow(1) };
  const bridge = {
    employeeSessionArchiveDelete: async (input) => {
      calls.push(['employeeSessionArchiveDelete', input]);
      return response;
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
    './employee-session-archive-view': archiveView,
    './session-paging': paging,
    './session-title': titlePure,
    './session-approval-history-view': approvalHistoryView,
  });

  const removed = await api.deleteEmployeeSessionArchive('archive-1');
  assert.equal(removed.id, 'archive-1');
  assert.equal(removed.threadId, 'thread-1');
  assert.deepEqual(calls[0], ['employeeSessionArchiveDelete', { id: 'archive-1' }]);

  // 服务端 404/403 文案原样透出（不区分无权与不存在）。
  response = { ok: false, error: '会话归档 archive-1 不存在或无权访问' };
  await assert.rejects(
    () => api.deleteEmployeeSessionArchive('archive-1'),
    /不存在或无权访问/,
  );

  // 响应形状不对 → 明确报数据形状异常，不伪造成功。
  response = { ok: true, data: { deleted: true } };
  await assert.rejects(
    () => api.deleteEmployeeSessionArchive('archive-1'),
    /数据形状异常/,
  );

  // 桥缺失 → 可读错误（不炸整棵树）。
  globalThis.window = { electronAPI: { acfConsole: {} } };
  await assert.rejects(
    () => api.deleteEmployeeSessionArchive('archive-1'),
    /客户端桥接不可用/,
  );
}

/* ---------------------- ③ 归档抽屉渲染（静态） ---------------------- */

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
    onUnarchive: async () => ({ ok: true }),
    ...overrides,
  };
  return renderToStaticMarkup(React.createElement(Drawer, props));
}

test('归档抽屉：显示标题/摘要/归档时间/总数/取消归档，空态与错误重试', () => {
  const markup = renderArchiveDrawer();
  assert.ok(markup.includes('订单对账'), '应显示会话标题');
  assert.ok(markup.includes('摘要 1'), '应显示归档摘要');
  assert.ok(markup.includes('2026/12/25 08:00'), '应显示归档时间');
  assert.ok(markup.includes('共 1 条'));
  assert.ok(markup.includes('打开会话'));
  assert.ok(markup.includes('取消归档'), '归档行应有取消归档按钮');
  assert.ok(!markup.includes('确认取消归档'), '初始不得直接处于二次确认态');
  assert.ok(!markup.includes('正在取消归档'));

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

  // 旧主进程/旧桥没有 onUnarchive：按钮禁用并提示更新，不静默失效。
  const unsupported = renderArchiveDrawer({ onUnarchive: undefined });
  assert.ok(unsupported.includes('取消归档'));
  assert.ok(unsupported.includes('当前版本不支持取消归档'));
  assert.ok(/<button[^>]*disabled=""[^>]*data-testid="employee-archive-unarchive"/.test(unsupported) ||
    /<button[^>]*data-testid="employee-archive-unarchive"[^>]*disabled=""/.test(unsupported));
});

test('归档抽屉护栏：ESC、详情走 GET /:id、无 dangerouslySetInnerHTML、无批量取消 API', () => {
  const src = readFileSync(resolve(here, 'EmployeeArchiveDrawer.tsx'), 'utf8');
  // C6：Esc、dialog 语义、焦点圈定与归还统一由 ui/overlays 基元提供；
  // 抽屉里不得再挂一份 window keydown（同一行为只许一处实现）。
  assert.ok(src.includes('<Dialog'), '抽屉仍走 ui 覆盖层基元');
  assert.ok(!src.includes("addEventListener('keydown'"), 'Esc 不得在抽屉内重复实现');
  assert.ok(src.includes('onOpenChange(false)'));
  assert.ok(src.includes('getEmployeeSessionArchive'), '详情应走 GET /:id');
  assert.ok(src.includes('onLoadMore'));
  assert.ok(!src.includes('dangerouslySetInnerHTML'));
  assert.ok(src.includes('confirmUnarchiveId'), '应有二次确认状态');
  assert.ok(src.includes('archive.unarchiveConfirm'), '应渲染「确认取消归档」');
  assert.ok(src.includes('archive.cancel'), '应渲染「取消」');
  assert.ok(src.includes('onUnarchive(archive)'), '确认后才调用取消归档');
  assert.ok(src.includes('archive.unarchiveFailed'), '失败应有可读提示');
  assert.ok(src.includes('employee-archive-unarchive-retry'), '失败应可重试');
  assert.ok(!/unarchiveAll|bulkUnarchive|batchUnarchive|批量取消/i.test(src), '不做批量取消');
  assert.ok(!/deleteEmployeeSessionArchive/.test(src), '抽屉不直连桥：动作由 hook 传入');

  const moduleSrc = readFileSync(resolve(here, 'EmployeeModule.tsx'), 'utf8');
  assert.ok(moduleSrc.includes('EmployeeArchiveDrawer'));
  assert.ok(moduleSrc.includes('EmployeeSearchDrawer'));
  assert.ok(moduleSrc.includes('onOpenArchives={desk.openArchives}'));
  assert.ok(moduleSrc.includes('onUnarchive={(archive) => desk.unarchiveSession(archive.id)}'), '应把取消归档动作传给抽屉');
  assert.ok(moduleSrc.includes('unarchivingArchiveId={desk.unarchivingArchiveId}'));
});

test('中栏护栏：归档需二次确认、已归档徽标、历史行不删除；中栏仍无取消归档入口', () => {
  const center = readFileSync(resolve(here, 'EmployeeCenter.tsx'), 'utf8');
  assert.ok(center.includes('confirmArchiveId'), '应有二次确认状态');
  assert.ok(center.includes('archive.confirm'), '应渲染「确认归档」');
  assert.ok(center.includes('archive.cancel'), '应渲染「取消」');
  assert.ok(center.includes('onArchiveSession?.(session)'), '确认后才调用归档');
  assert.ok(center.includes('archive.badge'), '应显示「已归档」徽标');
  assert.ok(center.includes('archivedThreadIds?.includes(session.threadId)'), '徽标按 threadId 匹配');
  assert.ok(center.includes('archivedSessionIds?.includes(session.sessionId)'), '旧数据按 sessionId 匹配');
  assert.ok(center.includes('visibleSessions.map'), '归档后会话仍在历史列表（不删行）');
  assert.ok(!/撤销归档|取消归档|unarchive|restoreArchive/i.test(center), '中栏（历史列表）不提供取消归档：只在归档视图操作');
  const hook = readFileSync(resolve(here, 'useEmployeeDesk.ts'), 'utf8');
  assert.ok(hook.includes('archiveEmployeeSession'));
  assert.ok(hook.includes('archivedThreadIdsOf'));
  assert.ok(hook.includes('deleteEmployeeSessionArchive'));
  assert.ok(hook.includes('unarchiveSession'));
  assert.ok(hook.includes('refreshArchivedIds(employeeId, { keepCurrentUntilLoaded: true })'));
});

/* ---------------------- ④ 抽屉交互（二次确认 / 失败重试 / 成功） ---------------------- */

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

function byTestId(tree, id) {
  return walk(tree).filter((node) => node.props?.['data-testid'] === id);
}

const settle = async () => {
  for (let i = 0; i < 6; i += 1) await new Promise((done) => setImmediate(done));
};

async function drawerInteractiveTest() {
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
  const Drawer = loadTsModule(resolve(here, 'EmployeeArchiveDrawer.tsx'), {
    react: reactStub,
    'lucide-react': createLucideStub(React.createElement),
    '../i18n': { formatLocaleDateTime: () => '2026/12/25 08:00' },
    '../ui': ui,
    './api': { employeeErrorMessage: (err) => (err instanceof Error ? err.message : String(err)) },
    './employee-session-archive-view': archiveView,
    './employee-session-archive-texts': archiveTexts,
  }).default;
  globalThis.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
  };
  const row1 = archiveView.normalizeEmployeeSessionArchiveView(archiveRow(1));
  const row2 = archiveView.normalizeEmployeeSessionArchiveView(archiveRow(2));
  const calls = [];
  let result = { ok: true };
  let failOnce = null;
  const props = {
    open: true,
    onOpenChange: () => {},
    employeeId: 'emp-1',
    employeeName: '小安',
    archives: { data: [row1, row2], loading: false, error: null },
    total: 2,
    hasMore: false,
    loadingMore: false,
    loadMoreError: null,
    sessionTitles: { 'sess-1': '订单对账' },
    onRefresh: () => {},
    onLoadMore: () => {},
    onOpenSession: () => {},
    onUnarchive: async (archive) => {
      calls.push(archive.id);
      if (failOnce) {
        const err = failOnce;
        failOnce = null;
        return { ok: false, error: err };
      }
      return result;
    },
  };
  const render = () => runner.render(() => Drawer({ ...props }));
  const rerender = async () => {
    let tree = render();
    runner.flush();
    await settle();
    tree = render();
    runner.flush();
    return tree;
  };

  await testAsync('抽屉交互：点「取消归档」只进入二次确认，不直接调用；「取消」退出确认', async () => {
    let tree = await rerender();
    assert.equal(byTestId(tree, 'employee-archive-unarchive').length, 2, '每行一个取消归档按钮');
    assert.equal(byTestId(tree, 'employee-archive-unarchive-confirm').length, 0);

    // 点第一行「取消归档」→ 只进入确认态
    byTestId(tree, 'employee-archive-unarchive')[0].props.onClick();
    tree = await rerender();
    assert.equal(calls.length, 0, '第一次点击不得调用取消归档');
    assert.equal(byTestId(tree, 'employee-archive-unarchive-confirm-box').length, 1);
    assert.equal(byTestId(tree, 'employee-archive-unarchive-confirm').length, 1);
    assert.equal(byTestId(tree, 'employee-archive-unarchive-cancel').length, 1);
    const confirmText = textOf(byTestId(tree, 'employee-archive-unarchive-confirm-box')[0]);
    assert.ok(confirmText.includes('确认取消归档'));
    assert.ok(confirmText.includes('不会被删除'), '确认框应说明只取消归档、不删会话');
    assert.ok(confirmText.includes('重新归档'), '确认框应说明之后可重新归档');
    // 确认态下该行不再显示「取消归档」入口，另一行仍可发起
    assert.equal(byTestId(tree, 'employee-archive-unarchive').length, 1);

    // 点「取消」→ 退出确认态，不调用
    byTestId(tree, 'employee-archive-unarchive-cancel')[0].props.onClick();
    tree = await rerender();
    assert.equal(calls.length, 0);
    assert.equal(byTestId(tree, 'employee-archive-unarchive-confirm-box').length, 0);
    assert.equal(byTestId(tree, 'employee-archive-unarchive').length, 2);
  });

  await testAsync('抽屉交互：确认后调用 onUnarchive(archive)；失败保留行 + 可读错误 + 重试；成功后行消失', async () => {
    let tree = await rerender();
    // 进入确认态并确认
    byTestId(tree, 'employee-archive-unarchive')[0].props.onClick();
    tree = await rerender();
    failOnce = '会话归档 archive-1 不存在或无权访问';
    byTestId(tree, 'employee-archive-unarchive-confirm')[0].props.onClick();
    tree = await rerender();
    assert.deepEqual(calls, ['archive-1']);
    // 失败：行仍在、错误可读、提供重试
    assert.equal(byTestId(tree, 'employee-archive-row').length, 2, '失败不得移除归档行');
    const alert = byTestId(tree, 'employee-archive-unarchive-error');
    assert.equal(alert.length, 1);
    assert.ok(textOf(alert[0]).includes('不存在或无权访问'), '404 文案应可读');
    assert.equal(byTestId(tree, 'employee-archive-unarchive-retry').length, 1);
    assert.equal(byTestId(tree, 'employee-archive-unarchive-confirm-box').length, 0, '失败后退出确认态，可重试');

    // 点重试 → 成功（父级移除该行）→ 行消失、错误清除
    props.archives = { data: [row2], loading: false, error: null };
    props.total = 1;
    result = { ok: true };
    byTestId(tree, 'employee-archive-unarchive-retry')[0].props.onClick();
    tree = await rerender();
    assert.deepEqual(calls, ['archive-1', 'archive-1']);
    assert.equal(byTestId(tree, 'employee-archive-row').length, 1);
    assert.equal(byTestId(tree, 'employee-archive-unarchive-error').length, 0);
    assert.equal(byTestId(tree, 'employee-archive-unarchive-confirm-box').length, 0);
  });

  await testAsync('抽屉交互：不传 onUnarchive（旧桥）→ 按钮禁用且不调用；钩子异常归一为行内错误', async () => {
    const saved = props.onUnarchive;
    props.onUnarchive = undefined;
    let tree = await rerender();
    const btn = byTestId(tree, 'employee-archive-unarchive')[0];
    assert.equal(btn.props.disabled, true, '无桥时取消归档按钮应禁用');
    assert.ok(String(btn.props.title).includes('当前版本不支持取消归档'));
    props.onUnarchive = async () => {
      throw new Error('网络请求失败');
    };
    tree = await rerender();
    byTestId(tree, 'employee-archive-unarchive')[0].props.onClick();
    tree = await rerender();
    byTestId(tree, 'employee-archive-unarchive-confirm')[0].props.onClick();
    tree = await rerender();
    const alert = byTestId(tree, 'employee-archive-unarchive-error');
    assert.equal(alert.length, 1);
    assert.ok(textOf(alert[0]).includes('网络请求失败'));
    assert.equal(byTestId(tree, 'employee-archive-row').length, 1, '异常也不得移除归档行');
    props.onUnarchive = saved;
  });
}

/* ---------------------- ⑤ hook harness ---------------------- */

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

  const flags = {
    failList: null,
    failCreate: null,
    failDelete: null,
    deferDelete: false,
    releaseDelete: null,
  };
  const calls = { list: [], create: [], delete: [] };
  let allRows = Array.from({ length: 45 }, (_, i) => archiveRow(i + 1));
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
    deleteEmployeeSessionArchive: async (id) => {
      calls.delete.push(id);
      if (flags.deferDelete) {
        await new Promise((done) => {
          flags.releaseDelete = done;
        });
      }
      if (flags.failDelete) throw new Error(flags.failDelete);
      const idx = allRows.findIndex((row) => row.id === id);
      if (idx < 0) throw new Error('会话归档不存在或无权访问');
      const [removed] = allRows.splice(idx, 1);
      return { ...removed, employeeId: 'emp-1' };
    },
    getEmployeeSessionArchive: async () => archiveRow(1),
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

  // ── 取消归档：成功 → delete 调用、行消失、归档列表与已归档集合刷新 ──
  frame = runner.render(() => Hook(true));
  const listBeforeDelete = calls.list.length;
  const unarchiveOk = await frame.unarchiveSession('archive-1');
  frame = runner.render(() => Hook(true));
  assert.deepEqual(unarchiveOk, { ok: true });
  assert.deepEqual(calls.delete, ['archive-1'], '应按归档 id 调 delete 桥');
  assert.equal(frame.archives.data.some((r) => r.id === 'archive-1'), false, '成功后归档行应消失');
  assert.equal(frame.archivesTotal, 44, '总数应随刷新更新');
  assert.equal(frame.archivesHasMore, true);
  assert.equal(frame.archivedThreadIds.includes('thread-1'), false, '已归档集合应移除该线程');
  assert.equal(frame.archivedSessionIds.includes('sess-1'), false, '已归档集合应移除该会话');
  assert.ok(frame.notice.includes('已取消归档'));
  assert.equal(frame.unarchivingArchiveId, null);
  const afterDeleteLists = calls.list.slice(listBeforeDelete);
  assert.ok(afterDeleteLists.some((c) => c.pageSize === 100), '应刷新已归档徽标集合');
  const lastList = afterDeleteLists.at(-1);
  assert.equal(lastList.employeeId, 'emp-1');
  assert.equal(lastList.page, 1, '刷新归档列表回第 1 页');
  assert.equal(lastList.pageSize, 20);
  assert.equal(frame.archives.data.length, 20);

  // ── 取消归档失败：保留状态 + 返回可读错误；重试成功 ──
  const row2 = frame.archives.data.find((r) => r.id === 'archive-2');
  assert.ok(row2, 'archive-2 应仍在');
  flags.failDelete = '会话归档 archive-2 不存在或无权访问';
  const failedUnarchive = await frame.unarchiveSession(row2.id);
  frame = runner.render(() => Hook(true));
  assert.equal(failedUnarchive.ok, false);
  assert.ok(failedUnarchive.error.includes('不存在或无权访问'), '失败应返回可读错误（404 与无权同形）');
  assert.ok(frame.archives.data.some((r) => r.id === 'archive-2'), '失败保留归档行');
  assert.equal(frame.archivesTotal, 44, '失败不改总数');
  assert.ok(frame.archivedThreadIds.includes('thread-2'), '失败保留已归档集合');
  assert.ok(frame.archivedSessionIds.includes('sess-2'));
  assert.ok(frame.notice.includes('不存在或无权访问'));
  assert.equal(frame.unarchivingArchiveId, null, '失败后应释放忙碌态');
  flags.failDelete = null;

  // 重试（传归档行对象也可）→ 成功
  const retryOk = await frame.unarchiveSession(row2);
  frame = runner.render(() => Hook(true));
  assert.deepEqual(retryOk, { ok: true });
  assert.equal(calls.delete.at(-1), 'archive-2');
  assert.equal(frame.archives.data.some((r) => r.id === 'archive-2'), false);
  assert.equal(frame.archivesTotal, 43);
  assert.equal(frame.archivedThreadIds.includes('thread-2'), false);

  // ── 并发互斥：第一条在飞时第二条直接失败且不发第二个请求 ──
  flags.deferDelete = true;
  const firstPending = frame.unarchiveSession('archive-3');
  frame = runner.render(() => Hook(true));
  assert.equal(frame.unarchivingArchiveId, 'archive-3', '在飞时应暴露忙碌行 id');
  const deleteCountBefore = calls.delete.length;
  const second = await frame.unarchiveSession('archive-4');
  assert.equal(second.ok, false);
  assert.equal(calls.delete.length, deleteCountBefore, '并发第二条不得发请求');
  flags.releaseDelete();
  const firstResult = await firstPending;
  flags.deferDelete = false;
  frame = runner.render(() => Hook(true));
  assert.deepEqual(firstResult, { ok: true });
  assert.equal(frame.archives.data.some((r) => r.id === 'archive-3'), false);
  assert.equal(frame.unarchivingArchiveId, null);

  // ── 取消归档后可重新归档同一线程（归档创建未被破坏） ──
  const createBefore = calls.create.length;
  const rearchived = await frame.archiveSession(target);
  frame = runner.render(() => Hook(true));
  assert.equal(rearchived, true);
  assert.equal(calls.create.length, createBefore + 1);
  assert.equal(calls.create.at(-1), 'thread-1');
  assert.ok(frame.archivedThreadIds.includes('thread-1'));
  assert.ok(frame.notice.includes('已归档'));

  frame.closeArchives();
  frame = runner.render(() => Hook(true));
  assert.equal(frame.archivesOpen, false);
}

/* ---------------------- run ---------------------- */

await apiBridgeTest();
passed += 1;
console.log('ok - API 桥：deleteEmployeeSessionArchive 走 employeeSessionArchiveDelete({id})，错误/坏形状归一');

await drawerInteractiveTest();

await hookTest();
passed += 1;
console.log('ok - hook harness：归档列表/加载更多/错误重试/归档成功与失败/缺 threadId/取消归档成功与失败/重试/并发/再归档');

assert.ok(passed >= 11, `用例数偏少：${passed}`);
console.log(`session-archive selftest: ${passed} passed`);
