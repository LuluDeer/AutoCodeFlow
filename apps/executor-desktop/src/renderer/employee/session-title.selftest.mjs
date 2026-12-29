/**
 * C3（Wave 28）员工会话标题渲染层自检（裸 Node + ts.transpileModule + react-dom/server）。
 *
 * 运行：node src/renderer/employee/session-title.selftest.mjs
 * 覆盖：
 *  ① 草稿校验纯函数：trim / 空 / 双向 255 / 计数 / 提示文案；
 *  ② 响应归一：title/titleSource/titleGeneratedAt、坏形状 null、user 判定；
 *  ③ 列表行更新：只命中 sessionId、不动其它行、来源未知不硬塞；
 *  ④ API 桥：两条桥走对应 channel + 入参，成功归一 / 错误信封原样 / 坏形状拒绝；
 *  ⑤ hook harness：重命名成功更新本地行、失败保留原值、非法零请求、并发互斥、
 *     regenerate 成功后更新标题、user 标题不覆盖；
 *  ⑥ 组件 harness：user 标题显示「已手动命名」且**不渲染**「重新生成」、
 *     非 user 显示「重新生成」；点「重命名」进内联编辑；空/超长禁用保存并提示；
 *     Enter 保存成功收起；Esc 取消不调用；失败保留编辑态与错误；regenerate 调用；
 *  ⑦ 源码护栏：组件/hook/api 接线点存在（EmployeeModule 传参由 lead 接线，见注）。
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
    throw new Error(`session-title selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireStub, mod, mod.exports);
  return mod.exports;
}

const zhI18n = { resolveRendererLocale: () => 'zh' };
const enI18n = { resolveRendererLocale: () => 'en' };

const titleTexts = loadTsModule(resolve(here, 'session-title-texts.ts'), { '../i18n': zhI18n });
const titleTextsEn = loadTsModule(resolve(here, 'session-title-texts.ts'), { '../i18n': enI18n });
const model = loadTsModule(resolve(here, 'model.ts'));
const titlePure = loadTsModule(resolve(here, 'session-title.ts'), {
  './model': model,
  './session-title-texts': titleTexts,
});
const paging = loadTsModule(resolve(here, 'session-paging.ts'), {
  './model': model,
  '../i18n': zhI18n,
});

// 并发切片（w28-approval-history）在 api.ts 里另引了审批历史视图；本 harness 不测它，
// 只需要该依赖可解析。模块尚未定型时退回空替身（fail-soft，不隐藏本切片的断言）。
let approvalHistoryModule = {};
try {
  approvalHistoryModule = loadTsModule(resolve(here, 'session-approval-history-view.ts'), {
    '../i18n': zhI18n,
  });
} catch {
  approvalHistoryModule = {};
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

const MAX = titlePure.EMPLOYEE_SESSION_TITLE_MAX;

function sessionRow(i, overrides = {}) {
  return {
    sessionId: `sess-${i}`,
    threadId: `thread-${i}`,
    title: `标题 ${i}`,
    status: 'succeeded',
    createdAt: '2026-12-25T08:00:00.000Z',
    lastActiveAt: '2026-12-25T08:00:00.000Z',
    ...overrides,
  };
}

/* ---------------------- ① 草稿校验纯函数 ---------------------- */

test('草稿校验：trim 后计数，两侧空白不算长度', () => {
  const draft = titlePure.validateSessionTitleDraft('  订单对账  ');
  assert.equal(draft.title, '订单对账');
  assert.equal(draft.length, 4);
  assert.equal(draft.empty, false);
  assert.equal(draft.tooLong, false);
  assert.equal(draft.valid, true);
  assert.equal(draft.hint, null);
});

test('草稿校验：空/纯空白不可保存，提示可读', () => {
  for (const raw of ['', '   ', '\n\t', undefined, null, 42]) {
    const draft = titlePure.validateSessionTitleDraft(raw);
    assert.equal(draft.valid, false, `应不可保存：${String(raw)}`);
    assert.equal(draft.empty, true);
    assert.equal(draft.hint, '标题不能为空');
  }
});

test('草稿校验：恰好 255 可保存，256 不可保存并提示上限', () => {
  const ok = titlePure.validateSessionTitleDraft('x'.repeat(MAX));
  assert.equal(ok.valid, true);
  assert.equal(ok.length, MAX);
  const tooLong = titlePure.validateSessionTitleDraft('x'.repeat(MAX + 1));
  assert.equal(tooLong.valid, false);
  assert.equal(tooLong.tooLong, true);
  assert.equal(tooLong.hint, `标题最多 ${MAX} 字`);
  assert.ok(!titlePure.validateSessionTitleDraft('x'.repeat(MAX + 1)).hint.includes('255 字上限'));
});

test('草稿校验：UTF-16 单元与码点双向口径（emoji 不被放行成必然 400）', () => {
  // 127 个 emoji = 127 码点 / 254 单元 → 两侧都通过
  assert.equal(titlePure.validateSessionTitleDraft('😀'.repeat(127)).valid, true);
  // 130 个 emoji = 130 码点 / 260 单元 → DTO 侧拒绝，客户端也必须拒
  const many = titlePure.validateSessionTitleDraft('😀'.repeat(130));
  assert.equal(many.valid, false);
  assert.equal(many.tooLong, true);
  // 255 个 emoji：码点 255 但单元 510 → 仍拒（DTO @MaxLength 口径）
  assert.equal(titlePure.validateSessionTitleDraft('😀'.repeat(255)).valid, false);
});

test('计数文案：按码点（N/255），中英一致', () => {
  assert.equal(titlePure.sessionTitleCountText(0), `0/${MAX}`);
  assert.equal(titlePure.sessionTitleCountText(4), `4/${MAX}`);
  assert.equal(titleTextsEn.tSessionTitle('title.count', 4, MAX), `4/${MAX}`);
});

test('文案 zh/en 键位一致（漏翻即红）', () => {
  assert.deepEqual(
    Object.keys(titleTexts.SESSION_TITLE_TEXTS.zh).sort(),
    Object.keys(titleTexts.SESSION_TITLE_TEXTS.en).sort(),
  );
  for (const key of Object.keys(titleTexts.SESSION_TITLE_TEXTS.zh)) {
    const zh = titleTexts.tSessionTitle(key, 'x', 'y');
    const en = titleTextsEn.tSessionTitle(key, 'x', 'y');
    assert.equal(typeof zh, 'string');
    assert.equal(typeof en, 'string');
    assert.ok(zh.length > 0 && en.length > 0, `键 ${key} 两侧文案不得为空`);
  }
  assert.equal(titleTexts.tSessionTitle('title.manualBadge'), '已手动命名');
  assert.equal(titleTextsEn.tSessionTitle('title.manualBadge'), 'Manually named');
  assert.equal(titleTexts.tSessionTitle('title.regenerate'), '重新生成');
  assert.equal(titleTexts.tSessionTitle('title.rename'), '重命名');
});

/* ---------------------- ② 响应归一 ---------------------- */

test('响应归一：三字段逐字，title 两侧空白裁掉', () => {
  const view = titlePure.normalizeEmployeeSessionTitleView({
    title: '  订单对账 ',
    titleSource: 'user',
    titleGeneratedAt: '2026-12-25T08:00:00.000Z',
  });
  assert.deepEqual(view, {
    title: '订单对账',
    titleSource: 'user',
    titleGeneratedAt: '2026-12-25T08:00:00.000Z',
  });
});

test('响应归一：无标题/无来源是合法视图（regenerate 可能仍无标题）', () => {
  assert.deepEqual(
    titlePure.normalizeEmployeeSessionTitleView({ title: null, titleSource: null }),
    { title: null, titleSource: null, titleGeneratedAt: null },
  );
  assert.equal(titlePure.normalizeEmployeeSessionTitleView({ title: '  ' })?.title, null);
});

test('响应归一：坏形状 → null（不伪造标题）', () => {
  for (const raw of [null, undefined, 'ok', 42, [], {}, { message: 'ok' }, { titleGeneratedAt: 1 }]) {
    assert.equal(titlePure.normalizeEmployeeSessionTitleView(raw), null, JSON.stringify(raw));
  }
});

test('user 判定：只有字面 user 才算「已手动命名」', () => {
  assert.equal(titlePure.isManuallyNamedTitle('user'), true);
    for (const value of ['auto', 'fallback', '', null, undefined, 'USER', 1]) {
    assert.equal(titlePure.isManuallyNamedTitle(value), false, String(value));
  }
});

/* ---------------------- ③ 列表行更新 ---------------------- */

test('applySessionTitleToItems：只命中 sessionId，不动其它行/顺序', () => {
  const rows = [model.normalizeSessionItem(sessionRow(1)), model.normalizeSessionItem(sessionRow(2))];
  const next = titlePure.applySessionTitleToItems(rows, 'sess-2', {
    title: '新标题',
    titleSource: 'user',
  });
  assert.equal(next.length, 2);
  assert.equal(next[0].title, '标题 1', '未命中的行不得改动');
  assert.equal(next[0].sessionId, 'sess-1');
  assert.equal(next[1].title, '新标题');
  assert.equal(next[1].titleSource, 'user');
  assert.deepEqual(next.map((r) => r.sessionId), ['sess-1', 'sess-2'], '顺序不得变');
});

test('applySessionTitleToItems：来源未知（null）时保留原来源，不硬塞 auto', () => {
  const rows = [model.normalizeSessionItem(sessionRow(1, { titleSource: 'fallback' }))];
  const next = titlePure.applySessionTitleToItems(rows, 'sess-1', {
    title: '新标题',
    titleSource: null,
  });
  assert.equal(next[0].title, '新标题');
  assert.equal(next[0].titleSource, 'fallback', '来源未知不得改成 auto 或清空');
});

test('sessionTitleSourceOf：找不到行 → null（UI 据此不显示标记/按钮）', () => {
  const rows = [model.normalizeSessionItem(sessionRow(1, { titleSource: 'user' }))];
  assert.equal(titlePure.sessionTitleSourceOf(rows, 'sess-1'), 'user');
  assert.equal(titlePure.sessionTitleSourceOf(rows, 'sess-9'), null);
  assert.equal(titlePure.sessionTitleSourceOf(rows, null), null);
});

/* ---------------------- ④ API 桥 ---------------------- */

function loadApi(overrides = {}) {
  const bridge = {
    employeeSessionTitleSet: overrides.set,
    employeeSessionTitleRegenerate: overrides.regenerate,
  };
  globalThis.window = { electronAPI: { acfConsole: bridge } };
  return loadTsModule(resolve(here, 'api.ts'), {
    './employee-read-cursor': loadTsModule(resolve(here, 'employee-read-cursor.ts')),
    '../ipc-error': { ipcErrorMessage: (err) => (err instanceof Error ? err.message : String(err)) },
    '../acf-console/api': { getSession: async () => null },
    '../acf-console/types': {},
    './model': model,
    './texts': { tEmployee: (key) => key },
    './taskboard-edit': {},
    './employee-session-search-texts': { tSessionSearch: (key) => key },
    './employee-session-search-view': {
      employeeIdFromSessionDetail: () => null,
      normalizeSessionSearchResult: () => null,
      prepareSessionSearchInput: () => null,
    },
    './employee-session-archive-view': {
      normalizeEmployeeSessionArchivePage: () => null,
      normalizeEmployeeSessionArchiveView: () => null,
    },
    './session-paging': paging,
    './session-title': titlePure,
    './session-approval-history-view': approvalHistoryModule,
  });
}

async function bridgeTest() {
  await testAsync('桥：setEmployeeSessionTitle 走 employeeSessionTitleSet，成功归一回包', async () => {
    const calls = [];
    const api = loadApi({
      set: async (input) => {
        calls.push(input);
        return {
          ok: true,
          data: { title: '订单对账', titleSource: 'user', titleGeneratedAt: null },
        };
      },
    });
    const view = await api.setEmployeeSessionTitle('sess-1', '订单对账');
    assert.deepEqual(calls, [{ sessionId: 'sess-1', title: '订单对账' }]);
    assert.deepEqual(view, { title: '订单对账', titleSource: 'user', titleGeneratedAt: null });
  });

  await testAsync('桥：regenerateEmployeeSessionTitle 只传 sessionId', async () => {
    const calls = [];
    const api = loadApi({
      regenerate: async (input) => {
        calls.push(input);
        return { ok: true, data: { title: '自动标题', titleSource: 'auto', titleGeneratedAt: null } };
      },
    });
    const view = await api.regenerateEmployeeSessionTitle('sess-1');
    assert.deepEqual(calls, [{ sessionId: 'sess-1' }]);
    assert.equal(view.titleSource, 'auto');
  });

  await testAsync('桥：失败信封原样抛（可读文案），坏形状报格式异常', async () => {
    const failing = loadApi({
      set: async () => ({ ok: false, error: '会话不存在或无权访问' }),
    });
    await assert.rejects(
      () => failing.setEmployeeSessionTitle('sess-1', 'x'),
      (err) => {
        assert.equal(err.message, '会话不存在或无权访问');
        return true;
      },
    );
    const badShape = loadApi({ set: async () => ({ ok: true, data: {} }) });
    await assert.rejects(
      () => badShape.setEmployeeSessionTitle('sess-1', 'x'),
      (err) => {
        assert.equal(err.message, 'employee.error.badShape');
        return true;
      },
    );
  });

  await testAsync('桥：preload 缺方法 → 可读桥接缺失错误，不炸树', async () => {
    globalThis.window = { electronAPI: { acfConsole: {} } };
    const broken = loadTsModule(resolve(here, 'api.ts'), {
    './employee-read-cursor': loadTsModule(resolve(here, 'employee-read-cursor.ts')),
      '../ipc-error': { ipcErrorMessage: (err) => (err instanceof Error ? err.message : String(err)) },
      '../acf-console/api': { getSession: async () => null },
      '../acf-console/types': {},
      './model': model,
      './texts': { tEmployee: (key) => key },
      './taskboard-edit': {},
      './employee-session-search-texts': { tSessionSearch: (key) => key },
      './employee-session-search-view': {
        employeeIdFromSessionDetail: () => null,
        normalizeSessionSearchResult: () => null,
        prepareSessionSearchInput: () => null,
      },
      './employee-session-archive-view': {
        normalizeEmployeeSessionArchivePage: () => null,
        normalizeEmployeeSessionArchiveView: () => null,
      },
      './session-paging': paging,
      './session-title': titlePure,
      './session-approval-history-view': approvalHistoryModule,
    });
    await assert.rejects(
      () => broken.setEmployeeSessionTitle('sess-1', 'x'),
      (err) => {
        assert.equal(err.message, 'employee.error.bridgeMissing');
        return true;
      },
    );
    assert.equal(typeof broken.setEmployeeSessionTitle, 'function');
  });
}

/* ---------------------- ⑤ hook harness ---------------------- */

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
  for (let i = 0; i < 6; i += 1) await new Promise((done) => setImmediate(done));
};

async function hookHarness() {
  const calls = [];
  const responders = {};
  const stubApi = {
    getEmployeeSession: async () => null,
    listMyEmployees: async () => ({ items: [], total: 0, page: 1, pageSize: 100 }),
    listDirectory: async () => ({ items: [], total: 0, page: 1, pageSize: 100 }),
    listAccessRequests: async () => ({ items: [], total: 0, page: 1, pageSize: 100 }),
    listSessions: async () => ({
      items: [model.normalizeSessionItem(sessionRow(1)), model.normalizeSessionItem(sessionRow(2, { titleSource: 'fallback' }))],
      total: 2,
      page: 1,
      pageSize: 50,
    }),
    getTaskBoard: async () => ({ items: [], total: 0, page: 1, pageSize: 50 }),
    listSessionArtifacts: async () => ({ items: [], total: 0, page: 1, pageSize: 50 }),
    listEmployeeMemories: async () => ({ items: [], total: 0, page: 1, pageSize: 50 }),
    listEmployeeSessionArchives: async () => ({ items: [], total: 0, page: 1, pageSize: 100 }),
    employeeErrorMessage: (err) => (err instanceof Error ? err.message : String(err)),
    setEmployeeSessionTitle: async (sessionId, title) => {
      calls.push({ channel: 'set', sessionId, title });
      return responders.set(sessionId, title);
    },
    regenerateEmployeeSessionTitle: async (sessionId) => {
      calls.push({ channel: 'regenerate', sessionId });
      return responders.regenerate(sessionId);
    },
  };
  globalThis.window = { setTimeout: () => 0, clearTimeout: () => {} };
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
  const runner = makeHookRunner();
  const useEmployeeDesk = loadTsModule(resolve(here, 'useEmployeeDesk.ts'), {
    './employee-read-cursor': loadTsModule(resolve(here, 'employee-read-cursor.ts')),
    react: reactStub,
    './api': stubApi,
    './shared': { initialLoad: () => ({ data: null, loading: false, error: null }) },
    './promptHistory': { pushPromptHistoryEntry: () => {} },
    './session-paging': paging,
    './employee-session-search-view': {
      prepareSessionSearchInput: () => null,
    },
    './employee-session-archive-view': {
      archivedSessionIdsOf: () => [],
      archivedThreadIdsOf: () => [],
      SESSION_ARCHIVE_PAGE_SIZE: 100,
    },
    './employee-session-search-texts': { tSessionSearch: (key) => key },
    './employee-session-archive-texts': { tSessionArchive: (key) => key },
    '../components/shell/employee-attention': { rememberEmployeeAttentionSessions: () => {} },
    './texts': { tEmployee: (key) => key },
    './session-title': titlePure,
    './session-title-texts': titleTexts,
  }).useEmployeeDesk;

  let desk = runner.render(() => useEmployeeDesk(false));
  runner.flush();
  assert.equal(typeof desk.renameSession, 'function', 'hook 必须暴露 renameSession');
  assert.equal(typeof desk.regenerateSessionTitle, 'function', 'hook 必须暴露 regenerateSessionTitle');

  // 先加载一页会话（active=false 时 hook 不自动拉，这里显式调用）
  await desk.loadEmployeeSide('emp-1');
  desk = runner.render(() => useEmployeeDesk(false));
  assert.equal(desk.sessions.data?.length, 2, '会话页已就绪');

  await testAsync('hook：重命名成功 → 本地对应行 title/titleSource 更新，其它行不动', async () => {
    responders.set = () => ({ title: '订单对账', titleSource: 'user', titleGeneratedAt: null });
    const result = await desk.renameSession('sess-1', '  订单对账  ');
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(calls.at(-1), { channel: 'set', sessionId: 'sess-1', title: '订单对账' }, '提交前 trim');
    desk = runner.render(() => useEmployeeDesk(false));
    const rows = desk.sessions.data;
    assert.equal(rows[0].title, '订单对账');
    assert.equal(rows[0].titleSource, 'user', '标题来源应更新为 user（钉住）');
    assert.equal(rows[1].title, '标题 2', '其它行不得被改');
    assert.equal(rows[1].titleSource, 'fallback');
    assert.equal(desk.renamingSessionId, null, '提交结束后必须清空 renamingSessionId');
  });

  await testAsync('hook：重命名失败 → 原值保留 + 可读错误，零副作用', async () => {
    const before = desk.sessions.data.map((row) => ({ ...row }));
    responders.set = () => {
      throw new Error('会话不存在或无权访问');
    };
    const result = await desk.renameSession('sess-2', '不该生效的标题');
    assert.equal(result.ok, false);
    assert.equal(result.error, '会话不存在或无权访问');
    desk = runner.render(() => useEmployeeDesk(false));
    assert.deepEqual(
      desk.sessions.data.map((row) => ({ title: row.title, titleSource: row.titleSource })),
      before.map((row) => ({ title: row.title, titleSource: row.titleSource })),
      '失败不得改动任何行的标题',
    );
  });

  await testAsync('hook：非法标题零请求（空/超长都在本地先拒）', async () => {
    const before = calls.length;
    const empty = await desk.renameSession('sess-1', '   ');
    assert.equal(empty.ok, false);
    assert.equal(empty.error, '标题不能为空');
    const tooLong = await desk.renameSession('sess-1', 'x'.repeat(MAX + 1));
    assert.equal(tooLong.ok, false);
    assert.equal(tooLong.error, `标题最多 ${MAX} 字`);
    assert.equal(calls.length, before, '非法标题不得发出任何请求');
  });

  await testAsync('hook：regenerate 成功 → 行标题更新，来源变 auto', async () => {
    responders.regenerate = () => ({
      title: '自动标题',
      titleSource: 'auto',
      titleGeneratedAt: '2026-12-25T08:00:00.000Z',
    });
    const result = await desk.regenerateSessionTitle('sess-2');
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(calls.at(-1), { channel: 'regenerate', sessionId: 'sess-2' });
    desk = runner.render(() => useEmployeeDesk(false));
    const row = desk.sessions.data.find((item) => item.sessionId === 'sess-2');
    assert.equal(row.title, '自动标题');
    assert.equal(row.titleSource, 'auto');
    assert.equal(desk.regeneratingSessionId, null);
  });

  await testAsync('hook：regenerate 在 user 标题上原样返回（后端不覆盖 pin），行保持 user', async () => {
    responders.regenerate = () => ({ title: '订单对账', titleSource: 'user', titleGeneratedAt: null });
    const result = await desk.regenerateSessionTitle('sess-1');
    assert.deepEqual(result, { ok: true });
    desk = runner.render(() => useEmployeeDesk(false));
    const row = desk.sessions.data.find((item) => item.sessionId === 'sess-1');
    assert.equal(row.title, '订单对账');
    assert.equal(row.titleSource, 'user', '手工标题不得被自动标题覆盖');
  });

  await testAsync('hook：regenerate 失败 → 保留原值 + 错误', async () => {
    const before = desk.sessions.data.find((item) => item.sessionId === 'sess-2').title;
    responders.regenerate = () => {
      throw new Error('HTTP 500');
    };
    const result = await desk.regenerateSessionTitle('sess-2');
    assert.equal(result.ok, false);
    assert.equal(result.error, 'HTTP 500');
    desk = runner.render(() => useEmployeeDesk(false));
    assert.equal(desk.sessions.data.find((item) => item.sessionId === 'sess-2').title, before);
  });

  await testAsync('hook：改名并发互斥（同一时刻只发一条）', async () => {
    let release;
    responders.set = () =>
      new Promise((done) => {
        release = done;
      });
    const first = desk.renameSession('sess-1', '并发一');
    await settle();
    const second = await desk.renameSession('sess-1', '并发二');
    assert.equal(second.ok, false, '第二条必须被互斥拦下');
    release({ title: '并发一', titleSource: 'user', titleGeneratedAt: null });
    assert.deepEqual(await first, { ok: true });
    assert.equal(calls.filter((c) => c.title === '并发二').length, 0, '被拦下的请求不得出网');
  });
}

/* ---------------------- ⑥ 组件 harness ---------------------- */

function nodeById(tree, id) {
  const out = [];
  const walk = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (typeof node !== 'object') return;
    if (node.props?.['data-testid'] === id) out.push(node);
    if (node.props?.children !== undefined) walk(node.props.children);
  };
  walk(tree);
  return out;
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (typeof node === 'object' && node.props) return textOf(node.props.children);
  return '';
}

async function componentHarness() {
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
  const stubComponent = (name) => function Stub() {
    return null;
  };
  // C15（Wave 29）：中栏新增「本机置顶」星标（注入真模块；本用例不关心置顶行为）。
  const pinsFn = loadTsModule(resolve(here, 'employee-session-pins.ts'));
  const pinsTexts = loadTsModule(resolve(here, 'employee-session-pins-texts.ts'), {
    '../i18n': { resolveRendererLocale: () => 'zh' },
  });
  const Center = loadTsModule(resolve(here, 'EmployeeCenter.tsx'), {
    './employee-read-cursor': loadTsModule(resolve(here, 'employee-read-cursor.ts')),
    react: reactStub,
    'lucide-react': createLucideStub(React.createElement),
    '@autocodeflow/workbench-ui': { WorkbenchEmptyState: stubComponent('WorkbenchEmptyState') },
    '../ui': ui,
    './Avatar': stubComponent('Avatar'),
    './EmployeeMemoriesDialog': stubComponent('EmployeeMemoriesDialog'),
    './EmployeeTaskBoardProgress': stubComponent('EmployeeTaskBoardProgress'),
    './SessionPane': Object.assign(stubComponent('SessionPane'), {
      sessionStatusText: (status) => String(status),
    }),
    './api': { getTaskBoard: async () => ({ items: [], total: 0, page: 1, pageSize: 50 }), upsertTaskBoardItem: async () => null },
    './shared': {
      InlineError: ({ message }) => (message ? React.createElement('div', {}, message) : null),
      activityLine: () => '',
    },
    './session-paging': paging,
    './texts': { tEmployee: (key) => key },
    './employee-session-search-texts': { tSessionSearch: (key) => key },
    './employee-session-archive-texts': { tSessionArchive: (key) => key },
    './session-title': titlePure,
    './session-title-texts': titleTexts,
    './employee-session-pins': pinsFn,
    './employee-session-pins-texts': pinsTexts,
  }).default;

  globalThis.window = { setTimeout: () => 0, clearTimeout: () => {} };
  const employee = {
    employeeId: 'emp-1',
    name: '小安',
    title: null,
    avatar: null,
    version: 1,
    capabilities: [],
    threadCount: 2,
    lastActiveAt: null,
    remainingDailyRuns: null,
    favorite: false,
  };
  const handlers = { rename: [], regenerate: [] };
  let renameResult = { ok: true };
  let regenerateResult = { ok: true };
  const baseProps = {
    active: true,
    selected: employee,
    sessions: {
      data: [
        model.normalizeSessionItem(sessionRow(1, { title: '订单对账', titleSource: 'user' })),
        model.normalizeSessionItem(sessionRow(2, { titleSource: 'fallback' })),
      ],
      loading: false,
      error: null,
    },
    sessionsTotal: 2,
    sessionsHasMore: false,
    sessionsLoadingMore: false,
    sessionsLoadMoreError: null,
    openSessionId: 'sess-1',
    draft: '',
    busy: null,
    onDraftChange: () => {},
    onOpenSession: () => {},
    onNewSession: () => {},
    onRefresh: () => {},
    onLoadMoreSessions: () => {},
    onStartDraft: () => {},
    onSessionStatus: () => {},
    onRenameSession: async (sessionId, title) => {
      handlers.rename.push({ sessionId, title });
      return renameResult;
    },
    onRegenerateSessionTitle: async (sessionId) => {
      handlers.regenerate.push({ sessionId });
      return regenerateResult;
    },
    renamingSessionId: null,
    regeneratingSessionId: null,
  };
  let props = { ...baseProps };
  const render = () => runner.render(() => Center({ ...props }));
  const rerender = async () => {
    let tree = render();
    runner.flush();
    await settle();
    tree = render();
    runner.flush();
    return tree;
  };
  const setDraft = async (tree, value) => {
    nodeById(tree, 'employee-session-title-input')[0].props.onChange({ target: { value } });
    return rerender();
  };
  const keyDown = async (tree, key, composing = false) => {
    nodeById(tree, 'employee-session-title-input')[0].props.onKeyDown({
      key,
      nativeEvent: { isComposing: composing },
      preventDefault: () => {},
    });
    return rerender();
  };

  let tree = await rerender();

  await testAsync('组件：user 标题显示「已手动命名」，且不渲染「重新生成」', async () => {
    assert.equal(nodeById(tree, 'employee-session-title-bar').length, 1, '打开会话应有标题栏');
    const badge = nodeById(tree, 'employee-session-title-manual');
    assert.equal(badge.length, 1);
    assert.equal(textOf(badge[0]), '已手动命名');
    assert.equal(nodeById(tree, 'employee-session-title-regenerate').length, 0, 'user 标题不显示重新生成');
    assert.equal(nodeById(tree, 'employee-session-title-rename').length, 1, '仍可重命名');
    assert.ok(textOf(nodeById(tree, 'employee-session-title-current')[0]).includes('订单对账'));
    // 历史行的小标记：只有 user 那一行有
    assert.equal(nodeById(tree, 'employee-session-title-row-manual').length, 1);
  });

  await testAsync('组件：非 user 标题显示「重新生成」，不显示「已手动命名」', async () => {
    props = { ...baseProps, openSessionId: 'sess-2' };
    tree = await rerender();
    assert.equal(nodeById(tree, 'employee-session-title-manual').length, 0);
    assert.equal(nodeById(tree, 'employee-session-title-regenerate').length, 1, 'auto/fallback 可重新生成');
  });

  await testAsync('组件：点「重命名」进内联编辑，草稿预填当前标题', async () => {
    nodeById(tree, 'employee-session-title-rename')[0].props.onClick();
    tree = await rerender();
    const input = nodeById(tree, 'employee-session-title-input');
    assert.equal(input.length, 1, '应出现标题输入框');
    assert.equal(input[0].props.value, '标题 2', '草稿预填当前标题');
    assert.equal(nodeById(tree, 'employee-session-title-save').length, 1);
    assert.equal(nodeById(tree, 'employee-session-title-cancel').length, 1);
  });

  await testAsync('组件：trim 空禁用保存并提示；超 255 同样禁用并提示', async () => {
    tree = await setDraft(tree, '   ');
    assert.equal(nodeById(tree, 'employee-session-title-save')[0].props.disabled, true);
    assert.equal(textOf(nodeById(tree, 'employee-session-title-hint')[0]), '标题不能为空');
    tree = await setDraft(tree, 'x'.repeat(MAX + 1));
    assert.equal(nodeById(tree, 'employee-session-title-save')[0].props.disabled, true);
    assert.equal(textOf(nodeById(tree, 'employee-session-title-hint')[0]), `标题最多 ${MAX} 字`);
    tree = await setDraft(tree, '订单对账二');
    assert.equal(nodeById(tree, 'employee-session-title-save')[0].props.disabled, false);
    assert.equal(nodeById(tree, 'employee-session-title-hint').length, 0, '合法时不得留提示');
  });

  await testAsync('组件：Esc 取消不调用任何动作，编辑态收起', async () => {
    tree = await keyDown(tree, 'Escape');
    assert.equal(handlers.rename.length, 0, 'Esc 不得提交');
    assert.equal(nodeById(tree, 'employee-session-title-input').length, 0);
    assert.equal(nodeById(tree, 'employee-session-title-rename').length, 1);
  });

  await testAsync('组件：Enter 保存 → 调用 onRenameSession（trim 后），成功收起编辑态', async () => {
    nodeById(tree, 'employee-session-title-rename')[0].props.onClick();
    tree = await rerender();
    tree = await setDraft(tree, '  新标题  ');
    renameResult = { ok: true };
    await keyDown(tree, 'Enter');
    tree = await rerender();
    assert.deepEqual(handlers.rename.at(-1), { sessionId: 'sess-2', title: '新标题' }, 'Enter 提交 trim 后标题');
    assert.equal(nodeById(tree, 'employee-session-title-input').length, 0, '成功后收起编辑态');
  });

  await testAsync('组件：输入法组合期间的 Enter 不触发保存', async () => {
    nodeById(tree, 'employee-session-title-rename')[0].props.onClick();
    tree = await rerender();
    tree = await setDraft(tree, '组合中');
    const before = handlers.rename.length;
    await keyDown(tree, 'Enter', true);
    tree = await rerender();
    assert.equal(handlers.rename.length, before, '组合期间不得提交');
    assert.equal(nodeById(tree, 'employee-session-title-input').length, 1, '仍处编辑态');
  });

  await testAsync('组件：提交失败 → 保留编辑态 + 显示可读错误，列表原值不变', async () => {
    renameResult = { ok: false, error: '会话不存在或无权访问' };
    tree = await keyDown(tree, 'Enter');
    tree = await rerender();
    assert.equal(nodeById(tree, 'employee-session-title-input').length, 1, '失败必须保留编辑态');
    assert.equal(textOf(nodeById(tree, 'employee-session-title-error')[0]), '会话不存在或无权访问');
    assert.equal(
      nodeById(tree, 'employee-session-title-input')[0].props.value,
      '组合中',
      '失败不得清空用户输入',
    );
  });

  await testAsync('组件：保存按钮点击路径与 Enter 等价', async () => {
    nodeById(tree, 'employee-session-title-cancel')[0].props.onClick();
    tree = await rerender();
    nodeById(tree, 'employee-session-title-rename')[0].props.onClick();
    tree = await rerender();
    tree = await setDraft(tree, '按钮保存');
    renameResult = { ok: true };
    nodeById(tree, 'employee-session-title-save')[0].props.onClick();
    tree = await rerender();
    assert.deepEqual(handlers.rename.at(-1), { sessionId: 'sess-2', title: '按钮保存' });
    assert.equal(nodeById(tree, 'employee-session-title-input').length, 0);
  });

  await testAsync('组件：点「重新生成」调用 handler；失败显示错误', async () => {
    regenerateResult = { ok: true };
    nodeById(tree, 'employee-session-title-regenerate')[0].props.onClick();
    tree = await rerender();
    assert.deepEqual(handlers.regenerate.at(-1), { sessionId: 'sess-2' });
    assert.equal(nodeById(tree, 'employee-session-title-error').length, 0);
    regenerateResult = { ok: false, error: '重新生成失败，请重试' };
    await rerender();
    nodeById(tree, 'employee-session-title-regenerate')[0].props.onClick();
    tree = await rerender();
    assert.equal(textOf(nodeById(tree, 'employee-session-title-error')[0]), '重新生成失败，请重试');
  });

  await testAsync('组件：提交中禁用输入与按钮（renamingSessionId 命中当前会话）', async () => {
    props = { ...baseProps, openSessionId: 'sess-2', renamingSessionId: 'sess-2' };
    tree = await rerender();
    nodeById(tree, 'employee-session-title-rename')[0].props.onClick();
    tree = await rerender();
    const input = nodeById(tree, 'employee-session-title-input')[0];
    assert.equal(input.props.disabled, true, '提交中输入框禁用');
    assert.equal(nodeById(tree, 'employee-session-title-save')[0].props.disabled, true, '提交中保存禁用');
    assert.equal(nodeById(tree, 'employee-session-title-cancel')[0].props.disabled, true, '提交中取消禁用');
    // 退出编辑态（编辑时标题栏只渲染输入行，不渲染「重新生成」）
    nodeById(tree, 'employee-session-title-cancel')[0].props.onClick();
    tree = await rerender();
    props = { ...baseProps, openSessionId: 'sess-2', regeneratingSessionId: 'sess-2' };
    tree = await rerender();
    assert.equal(nodeById(tree, 'employee-session-title-regenerate')[0].props.disabled, true, '生成中按钮禁用');
  });

  await testAsync('组件：未接线（缺 handler）时隐藏入口并给出说明', async () => {
    props = { ...baseProps, openSessionId: 'sess-2', onRenameSession: undefined, onRegenerateSessionTitle: undefined };
    tree = await rerender();
    assert.equal(nodeById(tree, 'employee-session-title-rename').length, 0);
    assert.equal(nodeById(tree, 'employee-session-title-regenerate').length, 0);
    assert.equal(nodeById(tree, 'employee-session-title-unavailable').length, 1, '必须说明未接线');
  });
}

/* ---------------------- ⑦ 源码护栏 ---------------------- */

test('接线护栏：组件/hook/api/model 的标题接线点存在，且不做假刷新', () => {
  const center = readFileSync(resolve(here, 'EmployeeCenter.tsx'), 'utf8');
  assert.ok(center.includes('validateSessionTitleDraft'), '组件必须本地校验草稿');
  assert.ok(center.includes('isManuallyNamedTitle(openSessionRow?.titleSource)'));
  assert.ok(center.includes('manuallyNamed || !onRegenerateSessionTitle ? null :'), 'user 标题不渲染重新生成');
  assert.ok(center.includes('onRenameSession(openSessionId, titleDraftState.title)'));
  assert.ok(center.includes('onRegenerateSessionTitle(openSessionId)'));
  assert.ok(!/dangerouslySetInnerHTML/.test(center), '不得用 innerHTML 渲染标题');
  assert.ok(!/onRenameSession\?.*fetch|axios/i.test(center), '组件不直连网络：动作由 hook 传入');

  const hook = readFileSync(resolve(here, 'useEmployeeDesk.ts'), 'utf8');
  assert.ok(hook.includes('api.setEmployeeSessionTitle'), 'hook 走桥而不是 fetch');
  assert.ok(hook.includes('api.regenerateEmployeeSessionTitle'));
  assert.ok(hook.includes('commitSessionTitle'), '成功路径必须写回本地行');
  assert.ok(hook.includes('renamingRef'), '改名必须并发互斥');
  assert.ok(hook.includes('validateSessionTitleDraft'), '非法标题在 hook 里先拒（零请求）');

  const api = readFileSync(resolve(here, 'api.ts'), 'utf8');
  assert.ok(api.includes("callData('employeeSessionTitleSet'"));
  assert.ok(api.includes("callData('employeeSessionTitleRegenerate'"));

  const modelSrc = readFileSync(resolve(here, 'model.ts'), 'utf8');
  assert.ok(modelSrc.includes('titleSource?: string'), 'EmployeeSessionItemView 需保留 titleSource');
  assert.ok(modelSrc.includes('str(row.titleSource)'), '归一必须读后端 titleSource');

  // 主进程通道名与渲染层桥名一一对应
  const main = readFileSync(resolve(here, '../../main/acf-console/employee-session-title.ts'), 'utf8');
  assert.ok(main.includes("'acfConsole:employeeSessionTitleSet'"));
  assert.ok(main.includes("'acfConsole:employeeSessionTitleRegenerate'"));
  assert.ok(main.includes("method: 'PATCH'"), '重命名必须走 PATCH');
});

await bridgeTest();
await hookHarness();
await componentHarness();

console.log(`\n${passed} tests passed`);
