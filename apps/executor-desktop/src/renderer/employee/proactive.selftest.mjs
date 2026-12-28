/**
 * C3 员工主动汇报读面 selftest（裸 Node，ts.transpileModule 逐文件求值，无 DOM）。
 *
 * 运行：node src/renderer/employee/proactive.selftest.mjs
 * 覆盖：
 *  ① 状态标签 / 色键（已发送 vs 限流抑制 / 静音抑制，未知不假装已知）；
 *  ② reports 归一（字段对齐 DTO、坏行丢弃、坏信封 null、total 回落）；
 *  ③ 未读计数 / 摘要 / 过滤 / 最近列表（锚点之前、仅已发送、空列表）；
 *  ④ mute 回执映射（布尔原样、updatedAt null、坏形状 null、开关文案）；
 *  ⑤ 已读锚点 localStorage 读写 try/catch + parse 纯函数（异常静默降级）；
 *  ⑥ 渲染层桥 3 方法入参 / 解包 / 错误分支（假 window.electronAPI）；
 *  ⑦ 组件护栏：active 门禁、经 proactive-api 取数、抽屉接入、纯函数无 window。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';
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
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`proactive selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireShim, mod, mod.exports);
  return mod.exports;
}

const textsZh = loadTsModule(resolve(here, 'proactive-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const textsEn = loadTsModule(resolve(here, 'proactive-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'en' },
});
const view = loadTsModule(resolve(here, 'proactive-view.ts'), {
  './proactive-texts': textsZh,
});
const viewEn = loadTsModule(resolve(here, 'proactive-view.ts'), {
  './proactive-texts': textsEn,
});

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

function report(id, status, extra = {}) {
  const out = view.normalizeProactiveReport({
    id,
    signal: 'work_item_failed',
    reportClass: 'exception',
    subjectId: null,
    title: `title-${id}`,
    body: '',
    status,
    suppressReason: null,
    createdAt: '2026-12-25T08:00:00.000Z',
    ...extra,
  });
  assert.ok(out, `report(${id}) 应可归一`);
  return out;
}

test('zh/en 文案键位严格一致', () => {
  const zh = Object.keys(textsZh.PROACTIVE_TEXTS.zh).sort();
  const en = Object.keys(textsZh.PROACTIVE_TEXTS.en).sort();
  assert.equal(zh.length, en.length, `键数量不一致 zh=${zh.length} en=${en.length}`);
  for (const key of zh) assert.ok(en.includes(key), `en 缺少键 ${key}`);
});

test('状态标签：已发送 / 限流抑制 / 静音抑制，未知不假装已知', () => {
  assert.equal(view.proactiveStatusLabel('sent'), '已发送');
  assert.equal(view.proactiveStatusLabel('suppressed_rate_limited'), '限流抑制');
  assert.equal(view.proactiveStatusLabel('suppressed_muted'), '静音抑制');
  assert.equal(view.proactiveStatusLabel('bogus'), '未知状态');
  assert.equal(view.proactiveStatusTone('sent'), 'success');
  assert.equal(view.proactiveStatusTone('suppressed_rate_limited'), 'neutral');
  assert.equal(view.proactiveStatusTone('suppressed_muted'), 'neutral');
  assert.equal(view.proactiveStatusTone('bogus'), 'neutral');
  assert.equal(report('a', 'sent').statusLabel, '已发送');
  assert.equal(report('b', 'suppressed_rate_limited').statusLabel, '限流抑制');
  assert.equal(report('c', 'suppressed_muted').statusLabel, '静音抑制');
  assert.equal(viewEn.proactiveStatusLabel('sent'), 'Sent');
  assert.equal(viewEn.proactiveStatusLabel('suppressed_rate_limited'), 'Rate-limited');
  assert.equal(viewEn.proactiveStatusLabel('suppressed_muted'), 'Muted');
  assert.equal(viewEn.proactiveStatusLabel('bogus'), 'Unknown status');
});

test('normalizeProactiveReport：字段对齐 DTO；缺 id 丢弃；未知 status 不假装已知', () => {
  const r = view.normalizeProactiveReport({
    id: '  r-1  ',
    signal: 'work_item_failed',
    reportClass: 'exception',
    subjectId: ' task-9 ',
    title: ' 任务失败 ',
    body: '正文',
    status: 'sent',
    suppressReason: '   ',
    createdAt: '2026-12-25T08:00:00.000Z',
  });
  assert.deepEqual(
    {
      id: r.id,
      signal: r.signal,
      reportClass: r.reportClass,
      subjectId: r.subjectId,
      title: r.title,
      body: r.body,
      status: r.status,
      statusLabel: r.statusLabel,
      suppressed: r.suppressed,
      suppressReason: r.suppressReason,
      createdAt: r.createdAt,
    },
    {
      id: 'r-1',
      signal: 'work_item_failed',
      reportClass: 'exception',
      subjectId: 'task-9',
      title: '任务失败',
      body: '正文',
      status: 'sent',
      statusLabel: '已发送',
      suppressed: false,
      suppressReason: null,
      createdAt: '2026-12-25T08:00:00.000Z',
    },
  );
  assert.equal(view.normalizeProactiveReport({ title: '缺 id' }), null, '缺 id 应丢弃');
  assert.equal(view.normalizeProactiveReport({ id: '   ' }), null, '空 id 应丢弃');

  const weird = view.normalizeProactiveReport({ id: 'r-2', status: 'weird', title: '   ' });
  assert.equal(weird.status, 'unknown', '未知状态不得冒充已知');
  assert.equal(weird.statusLabel, '未知状态');
  assert.equal(weird.suppressed, false);
  assert.equal(weird.title, '未命名汇报', '空标题回落占位文案');
  assert.equal(weird.body, '');
  assert.equal(weird.suppressReason, null);

  const muted = report('r-3', 'suppressed_muted', { suppressReason: '用户已静音' });
  assert.equal(muted.suppressed, true);
  assert.equal(muted.suppressReason, '用户已静音');
  assert.equal(report('r-4', 'suppressed_rate_limited').suppressed, true);
});

test('normalizeProactiveReportPage：信封合法 / 坏形状 null / 坏行丢弃 / total 回落', () => {
  const page = view.normalizeProactiveReportPage({
    data: [
      {
        id: 'p1',
        signal: 'work_item_failed',
        reportClass: 'exception',
        subjectId: null,
        title: '一条汇报',
        body: '',
        status: 'sent',
        suppressReason: null,
        createdAt: '2026-12-25T08:00:00.000Z',
      },
      null,
      { id: '' },
      'junk',
    ],
    total: 9,
    page: 1,
    pageSize: 20,
  });
  assert.ok(page);
  assert.equal(page.items.length, 1);
  assert.equal(page.total, 9);
  assert.equal(view.normalizeProactiveReportPage({ data: [], total: 0 }).total, 0);
  assert.equal(view.normalizeProactiveReportPage({ data: [] }).total, 0);
  assert.equal(view.normalizeProactiveReportPage(null), null);
  assert.equal(view.normalizeProactiveReportPage({}), null);
  assert.equal(view.normalizeProactiveReportPage({ data: 'nope' }), null);
  assert.equal(view.normalizeProactiveReportPage([]), null);
});

test('未读计数：锚点之前、仅已发送；无锚点/锚点缺失保守；空列表 0', () => {
  const items = [
    report('a', 'sent'),
    report('b', 'sent'),
    report('c', 'suppressed_muted'),
    report('d', 'sent'),
  ];
  assert.deepEqual(view.unreadProactiveIds(items, null), ['a', 'b', 'd']);
  assert.equal(view.unreadProactiveCount(items, null), 3);
  assert.deepEqual(view.unreadProactiveIds(items, 'b'), ['a']);
  assert.deepEqual(view.unreadProactiveIds(items, 'a'), []);
  assert.deepEqual(view.unreadProactiveIds(items, 'c'), ['a', 'b']);
  assert.deepEqual(view.unreadProactiveIds(items, 'd'), ['a', 'b']);
  assert.deepEqual(view.unreadProactiveIds(items, 'missing'), ['a', 'b', 'd']);
  assert.deepEqual(view.unreadProactiveIds(items, '  b  '), ['a'], '锚点应 trim');
  assert.deepEqual(view.unreadProactiveIds([], null), []);
  assert.equal(view.unreadProactiveCount([], null), 0);
  // 静音抑制的新汇报（列表最前）不计未读
  const afterMute = [report('new', 'suppressed_muted'), ...items];
  assert.deepEqual(view.unreadProactiveIds(afterMute, 'a'), [], '静音抑制不得计入未读');
});

test('摘要 / 过滤 / 最近列表：空列表全 0，不伪造条目', () => {
  const items = [
    report('a', 'sent'),
    report('b', 'sent'),
    report('c', 'suppressed_muted'),
    report('d', 'sent'),
  ];
  assert.deepEqual(view.summarizeProactiveReports(items, null), {
    total: 4,
    sent: 3,
    suppressed: 1,
    unread: 3,
  });
  assert.deepEqual(view.summarizeProactiveReports(items, 'b'), {
    total: 4,
    sent: 3,
    suppressed: 1,
    unread: 1,
  });
  assert.deepEqual(view.summarizeProactiveReports([], null), {
    total: 0,
    sent: 0,
    suppressed: 0,
    unread: 0,
  });
  assert.equal(view.filterProactiveReports(items, 'all', null).length, 4);
  assert.deepEqual(
    view.filterProactiveReports(items, 'unread', 'b').map((r) => r.id),
    ['a'],
  );
  assert.deepEqual(
    view.filterProactiveReports(items, 'suppressed', null).map((r) => r.id),
    ['c'],
  );
  assert.deepEqual(view.filterProactiveReports([], 'unread', null), []);
  assert.deepEqual(
    view.recentProactiveReports(items, 2).map((r) => r.id),
    ['a', 'b'],
  );
  const six = ['1', '2', '3', '4', '5', '6'].map((id) => report(id, 'sent'));
  assert.equal(view.recentProactiveReports(six).length, 5, '默认最多 5 条');
  assert.equal(view.recentProactiveReports(six, 0).length, 5, '非法 limit 回落默认');
});

test('mute 状态映射：布尔原样、updatedAt null、坏形状 null、开关文案', () => {
  assert.deepEqual(
    view.normalizeProactiveMute({
      employeeId: 'e1',
      muted: true,
      updatedAt: '2026-12-25T08:00:00.000Z',
    }),
    { employeeId: 'e1', muted: true, updatedAt: '2026-12-25T08:00:00.000Z' },
  );
  assert.deepEqual(
    view.normalizeProactiveMute({ employeeId: 'e1', muted: false, updatedAt: null }),
    { employeeId: 'e1', muted: false, updatedAt: null },
  );
  assert.equal(view.normalizeProactiveMute({ employeeId: 'e1', muted: 'true' }), null);
  assert.equal(view.normalizeProactiveMute({ employeeId: 'e1' }), null);
  assert.equal(view.normalizeProactiveMute({ muted: true }), null);
  assert.equal(view.normalizeProactiveMute(null), null);
  assert.equal(view.normalizeProactiveMute({ employeeId: 'e1', muted: true }).muted, true);
  assert.equal(view.proactiveMuteLabel(true), '已静音');
  assert.equal(view.proactiveMuteLabel(false), '接收提醒');
  assert.equal(viewEn.proactiveMuteLabel(true), 'Muted');
});

test('已读锚点：localStorage 读写 try/catch + parse 纯函数（异常静默降级）', () => {
  const map = new Map();
  const storage = {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, value),
  };
  assert.equal(view.parseLastReadId('  abc  '), 'abc');
  assert.equal(view.parseLastReadId(''), null);
  assert.equal(view.parseLastReadId(null), null);
  assert.equal(view.parseLastReadId(42), null);
  assert.equal(view.parseLastReadId('x'.repeat(121)), null);

  assert.equal(view.readProactiveLastReadId('emp-a', storage), null, '没写过 → null');
  assert.equal(view.writeProactiveLastReadId('emp-a', '  r-9  ', storage), true);
  assert.equal(map.get(view.proactiveLastReadKey('emp-a')), 'r-9');
  assert.equal(view.readProactiveLastReadId('emp-a', storage), 'r-9');
  assert.equal(view.readProactiveLastReadId('emp-b', storage), null, '按员工分键，不串号');
  assert.equal(view.writeProactiveLastReadId('emp-a', '', storage), false, '空 id 不得写');

  const throwing = {
    getItem: () => {
      throw new Error('denied');
    },
    setItem: () => {
      throw new Error('quota');
    },
  };
  assert.equal(view.readProactiveLastReadId('emp-a', throwing), null, '读异常静默降级 null');
  assert.equal(view.writeProactiveLastReadId('emp-a', 'r-1', throwing), false, '写异常返回 false');
  assert.equal(view.readProactiveLastReadId('emp-a', null), null);
  assert.equal(view.writeProactiveLastReadId('emp-a', 'r-1', null), false);

  map.set(view.proactiveLastReadKey('emp-a'), '   ');
  assert.equal(view.readProactiveLastReadId('emp-a', storage), null, '坏锚点当没读过');
});

async function bridgeTests() {
  const api = loadTsModule(resolve(here, 'proactive-api.ts'), {
    '../ipc-error': { ipcErrorMessage: (err) => (err instanceof Error ? err.message : String(err)) },
    './proactive-texts': textsZh,
    './proactive-view': view,
  });

  const calls = [];
  const row = {
    id: 'r-1',
    signal: 'work_item_failed',
    reportClass: 'exception',
    subjectId: null,
    title: '一条汇报',
    body: '',
    status: 'sent',
    suppressReason: null,
    createdAt: '2026-12-25T08:00:00.000Z',
  };
  const acfConsole = {
    employeeProactiveReports: async (input) => {
      calls.push(['reports', input]);
      return { ok: true, data: { data: [row], total: 1, page: 1, pageSize: 10 } };
    },
    employeeProactiveMuteGet: async (input) => {
      calls.push(['muteGet', input]);
      return { ok: true, data: { employeeId: 'emp-1', muted: false, updatedAt: null } };
    },
    employeeProactiveMuteSet: async (input) => {
      calls.push(['muteSet', input]);
      return {
        ok: true,
        data: { employeeId: 'emp-1', muted: input.muted, updatedAt: '2026-12-25T09:00:00.000Z' },
      };
    },
  };
  globalThis.window = { electronAPI: { acfConsole } };
  try {
    await testAsync('桥 reports：只传已定义 query 字段，解包信封并归一', async () => {
      const page = await api.fetchEmployeeProactiveReports('emp-1', {
        page: 1,
        pageSize: 10,
        status: 'sent',
      });
      assert.equal(page.items.length, 1);
      assert.equal(page.items[0].title, '一条汇报');
      assert.deepEqual(calls[0], [
        'reports',
        { employeeId: 'emp-1', page: 1, pageSize: 10, status: 'sent' },
      ]);
      await api.fetchEmployeeProactiveReports('emp-1');
      assert.deepEqual(calls[1], ['reports', { employeeId: 'emp-1' }], '未定义 query 不得带空字段');
    });

    await testAsync('桥 mute：GET 读开关、PUT 传 muted 布尔并返回回执', async () => {
      const got = await api.fetchEmployeeProactiveMute('emp-1');
      assert.deepEqual(got, { employeeId: 'emp-1', muted: false, updatedAt: null });
      assert.deepEqual(calls[2], ['muteGet', { employeeId: 'emp-1' }]);
      const saved = await api.saveEmployeeProactiveMute('emp-1', true);
      assert.equal(saved.muted, true);
      assert.equal(saved.updatedAt, '2026-12-25T09:00:00.000Z');
      assert.deepEqual(calls[3], ['muteSet', { employeeId: 'emp-1', muted: true }]);
    });

    await testAsync('桥错误分支：error 信封透传 / 坏形状拒绝 / 缺桥报 bridgeMissing', async () => {
      const before = acfConsole.employeeProactiveMuteSet;
      acfConsole.employeeProactiveMuteSet = async () => ({ ok: false, error: '静音设置被拒绝' });
      await assert.rejects(
        () => api.saveEmployeeProactiveMute('emp-1', true),
        /静音设置被拒绝/,
      );
      acfConsole.employeeProactiveMuteSet = before;

      const beforeReports = acfConsole.employeeProactiveReports;
      acfConsole.employeeProactiveReports = async () => ({ ok: true, data: { nope: true } });
      await assert.rejects(
        () => api.fetchEmployeeProactiveReports('emp-1'),
        /汇报数据形状异常/,
      );
      acfConsole.employeeProactiveReports = beforeReports;

      const beforeGet = acfConsole.employeeProactiveMuteGet;
      delete acfConsole.employeeProactiveMuteGet;
      await assert.rejects(() => api.fetchEmployeeProactiveMute('emp-1'), /缺少主动汇报桥接/);
      acfConsole.employeeProactiveMuteGet = beforeGet;
    });
  } finally {
    delete globalThis.window;
  }
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function sourceGuardTests() {
  test('组件护栏：active 门禁、经 proactive-api 取数、抽屉接入、纯函数无 window', () => {
    const raw = readFileSync(resolve(here, 'EmployeeProactiveSection.tsx'), 'utf8');
    const src = stripComments(raw);
    const viewSrc = stripComments(readFileSync(resolve(here, 'proactive-view.ts'), 'utf8'));
    const drawerSrc = stripComments(readFileSync(resolve(here, 'EmployeeDrawer.tsx'), 'utf8'));
    assert.ok(!src.includes("from './api'"), '组件不得 import ./api');
    assert.ok(!src.includes('electronAPI') && !src.includes('acfConsole:'), '组件不得直连 IPC');
    assert.ok(src.includes('proactive-api'), '应经 proactive-api 取数');
    assert.ok(src.includes('if (!active) return'), 'active=false 不得发请求');
    assert.ok(src.includes('employeeProactiveReports') === false, 'channel 只在主进程/桥层出现');
    assert.ok(src.includes('readProactiveLastReadId'), '未读锚点应读 localStorage');
    assert.ok(src.includes('writeProactiveLastReadId'), '已读应写 localStorage');
    assert.ok(src.includes('markAllRead'), '应有全部已读动作');
    assert.ok(src.includes('<Switch'), '应有静音开关');
    assert.ok(src.includes('saveMute'), '开关应走 PUT 桥');
    assert.ok(src.includes('await loadReports()'), 'PUT 成功后应刷新列表');
    assert.ok(src.includes('InlineError'), '错误态应明确展示');
    assert.ok(src.includes('proactive.empty'), '空态文案');
    assert.ok(src.includes('suppressed'), '抑制状态应展示');
    assert.ok(drawerSrc.includes('<EmployeeProactiveSection'), '抽屉应挂主动汇报小节');
    assert.ok(drawerSrc.includes('employeeId={selected.employeeId}'), '应传 employeeId');
    assert.ok(drawerSrc.includes('active={active}'), '应把 active 传下去');
    assert.ok(
      !viewSrc.includes('electronAPI') && !viewSrc.includes('acfConsole'),
      '纯函数不得碰 IPC',
    );
    assert.ok(viewSrc.includes('try {') && viewSrc.includes('catch'), 'localStorage 读写需 try/catch');
  });
}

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

async function componentTests() {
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
  const sectionModule = loadTsModule(resolve(here, 'EmployeeProactiveSection.tsx'), {
    react: reactStub,
    'lucide-react': createLucideStub(React.createElement),
    '../i18n': { formatLocaleDateTime: (value) => new Date(value).toISOString() },
    '../ui': createUiStub(React.createElement),
    './shared': {
      InlineError: ({ message }) =>
        message ? React.createElement('div', { 'data-testid': 'inline-error' }, message) : null,
    },
    './texts': { tEmployee: (key) => key },
    './proactive-texts': textsZh,
    './proactive-view': view,
    './proactive-api': {
      fetchEmployeeProactiveReports: async () => {
        throw new Error('component must use injected api');
      },
      fetchEmployeeProactiveMute: async () => {
        throw new Error('component must use injected api');
      },
      saveEmployeeProactiveMute: async () => {
        throw new Error('component must use injected api');
      },
    },
  });
  const Section = sectionModule.default;

  const page = view.normalizeProactiveReportPage({
    data: [
      {
        id: 'r1',
        signal: 'work_item_failed',
        reportClass: 'exception',
        subjectId: null,
        title: '任务失败',
        body: '执行失败，请查看',
        status: 'sent',
        suppressReason: null,
        createdAt: '2026-12-25T08:00:00.000Z',
      },
      {
        id: 'r2',
        signal: 'budget_exceeded',
        reportClass: 'exception',
        subjectId: null,
        title: '预算超限',
        body: '',
        status: 'sent',
        suppressReason: null,
        createdAt: '2026-12-25T07:00:00.000Z',
      },
      {
        id: 'r3',
        signal: 'sla_timeout',
        reportClass: 'exception',
        subjectId: null,
        title: '服务超时',
        body: '',
        status: 'suppressed_muted',
        suppressReason: '用户已静音',
        createdAt: '2026-12-25T06:00:00.000Z',
      },
    ],
    total: 3,
    page: 1,
    pageSize: 10,
  });
  assert.ok(page);

  const reportCalls = [];
  const muteCalls = [];
  const saveCalls = [];
  const fakeApi = {
    loadReports: async (employeeId, query) => {
      reportCalls.push([employeeId, query]);
      return page;
    },
    loadMute: async (employeeId) => {
      muteCalls.push(employeeId);
      return { employeeId, muted: false, updatedAt: null };
    },
    saveMute: async (employeeId, muted) => {
      saveCalls.push([employeeId, muted]);
      return { employeeId, muted, updatedAt: '2026-12-25T09:00:00.000Z' };
    },
  };
  const storageMap = new Map();
  const storage = {
    getItem: (key) => (storageMap.has(key) ? storageMap.get(key) : null),
    setItem: (key, value) => storageMap.set(key, value),
  };
  const props = { employeeId: 'emp-1', active: false, api: fakeApi, storage };
  const render = () => runner.render(() => Section({ ...props }));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  await testAsync('组件：active=false 不发请求；active=true 后拉 reports+mute', async () => {
    let tree = render();
    runner.flush();
    await settle();
    tree = render();
    assert.equal(reportCalls.length, 0, 'active=false 不得请求汇报');
    assert.equal(muteCalls.length, 0, 'active=false 不得请求静音');
    assert.equal(
      walk(tree).filter((node) => node.props?.['data-testid'] === 'employee-proactive-report')
        .length,
      0,
      '未加载时不应渲染汇报行',
    );

    props.active = true;
    tree = render();
    runner.flush();
    await settle();
    tree = render();
    assert.equal(reportCalls.length, 1);
    assert.equal(muteCalls.length, 1);
    assert.deepEqual(reportCalls[0][1], { page: 1, pageSize: 10 });
    const unread = walk(tree).find(
      (node) => node.props?.['data-testid'] === 'employee-proactive-unread',
    );
    assert.ok(unread, '有未读应显示未读点');
    assert.equal(unread.props['aria-label'], '2 条未读');
    assert.equal(
      walk(tree).filter((node) => node.props?.['data-testid'] === 'employee-proactive-report')
        .length,
      3,
      '三条汇报都应渲染（含被抑制行）',
    );
    const text = textOf(tree);
    assert.ok(text.includes('已发送') && text.includes('静音抑制'), '应显示状态标签');
    assert.ok(text.includes('抑制原因：用户已静音'), '被抑制原因应展示');
  });

  await testAsync('组件：全部已读写锚点 → 未读点消失；筛选未读显示空态', async () => {
    let tree = render();
    const markBtn = walk(tree).find(
      (node) => node.props?.children === '全部已读' && typeof node.props?.onClick === 'function',
    );
    assert.ok(markBtn, '应有「全部已读」按钮');
    markBtn.props.onClick();
    tree = render();
    assert.equal(
      storageMap.get(view.proactiveLastReadKey('emp-1')),
      'r1',
      '锚点应写最新 report id',
    );
    assert.ok(
      !walk(tree).some((node) => node.props?.['data-testid'] === 'employee-proactive-unread'),
      '已读后未读点消失',
    );
    const unreadChip = walk(tree).find(
      (node) => node.type === 'button' && node.props?.children === '未读',
    );
    assert.ok(unreadChip, '应有未读筛选');
    unreadChip.props.onClick();
    tree = render();
    assert.ok(textOf(tree).includes('没有未读的汇报。'), '未读筛选空态');
    const allChip = walk(tree).find(
      (node) => node.type === 'button' && node.props?.children === '全部',
    );
    allChip.props.onClick();
    tree = render();
  });

  await testAsync('组件：静音开关调 PUT（传布尔）成功后刷新列表并回显新状态', async () => {
    let tree = render();
    const sw = walk(tree).find(
      (node) =>
        node.props?.['aria-label'] === '静音主动汇报' &&
        typeof node.props?.onCheckedChange === 'function',
    );
    assert.ok(sw, '应有静音开关');
    assert.equal(sw.props.checked, false);
    assert.equal(sw.props.disabled, false);
    const beforeReports = reportCalls.length;
    sw.props.onCheckedChange(true);
    await settle();
    await settle();
    tree = render();
    assert.deepEqual(saveCalls, [['emp-1', true]], 'PUT 应传 muted=true');
    assert.equal(reportCalls.length, beforeReports + 1, 'PUT 成功后应刷新列表');
    const sw2 = walk(tree).find(
      (node) =>
        node.props?.['aria-label'] === '静音主动汇报' &&
        typeof node.props?.onCheckedChange === 'function',
    );
    assert.equal(sw2.props.checked, true, '开关应回显新状态');
    assert.ok(textOf(tree).includes('已静音'), '状态文案应更新');
  });

  await testAsync('组件：切员工重读（未读锚点按员工分键，不串号）', async () => {
    props.employeeId = 'emp-2';
    let tree = render();
    runner.flush();
    await settle();
    tree = render();
    assert.equal(reportCalls[reportCalls.length - 1][0], 'emp-2');
    assert.equal(muteCalls[muteCalls.length - 1], 'emp-2');
    assert.ok(
      walk(tree).some((node) => node.props?.['data-testid'] === 'employee-proactive-unread'),
      '新员工没读过 → 未读点应重新出现',
    );
  });
}

await bridgeTests();
await componentTests();
sourceGuardTests();

console.log(`proactive selftest ok (${passed} tests)`);
