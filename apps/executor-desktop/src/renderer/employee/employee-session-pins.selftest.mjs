/**
 * C15（Wave 29）员工会话**本机置顶** selftest（裸 Node，ts.transpileModule 逐文件求值）。
 *
 * 运行：node src/renderer/employee/employee-session-pins.selftest.mjs
 * 覆盖：
 *  ① 存储键命名与上限常量（按员工分键，`acf.employee.pinned.<employeeId>`）；
 *  ② 集合归一：非数组/非法项/去重/超上限（不改入参、不抛）；
 *  ③ 解析容错：坏 JSON / 非数组 / 含非法项 / 数组超上限 ⇒ 损坏（回退空集）；
 *  ④ 读写：写读一致、按员工分键不串、**FIFO 淘汰最旧**、空员工 id 不落盘；
 *  ⑤ 损坏清理：读到损坏时尽力删键/写空，返回 'corrupt'；
 *  ⑥ 存储不可用：无 storage / getItem 抛错 / setItem 抛错 ⇒ 内存降级 + 'unavailable'，不抛；
 *  ⑦ togglePin：加/删、切换后 pinned 标志、persisted 只在真落盘时 true；
 *  ⑧ clearPins：清空内存与持久化键，失败返回 false 不抛；
 *  ⑨ reorderWithPins：置顶排最前、**组内保持原相对顺序**、非置顶保持原序、不改入参；
 *  ⑩ 文案 zh/en 键集相等、函数文案含会话标题/数量；
 *  ⑪ 组件：星标 aria-pressed + 可读 label、点击即时重排、清空入口（仅当有置顶）+ 二次确认、
 *     切员工换 key 互不串、损坏/降级提示行、置顶不影响 query 过滤（置顶项仍参与搜索且优先）；
 *  ⑫ 源护栏：EmployeeCenter 接 pins 模块与 aria-pressed；pins.ts 不依赖 React/window/IPC。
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
    throw new Error(`employee-session-pins selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireStub, mod, mod.exports);
  return mod.exports;
}

const pins = loadTsModule(resolve(here, 'employee-session-pins.ts'));
const pinsTextsZh = loadTsModule(resolve(here, 'employee-session-pins-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const pinsTextsEn = loadTsModule(resolve(here, 'employee-session-pins-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'en' },
});
const model = loadTsModule(resolve(here, 'model.ts'));
const paging = loadTsModule(resolve(here, 'session-paging.ts'), {
  './model': model,
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const titleTexts = loadTsModule(resolve(here, 'session-title-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const titlePure = loadTsModule(resolve(here, 'session-title.ts'), {
  './model': model,
  './session-title-texts': titleTexts,
});
const texts = loadTsModule(resolve(here, 'texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const uiStub = createUiStub(React.createElement);
const shared = loadTsModule(resolve(here, 'shared.tsx'), {
  react: { ...React, __esModule: true, default: React },
  '../ui': uiStub,
  './texts': texts,
});
const searchTexts = loadTsModule(resolve(here, 'employee-session-search-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const archiveTexts = loadTsModule(resolve(here, 'employee-session-archive-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

/** 内存替身 storage（可选 removeItem，验证「能删就删」）。 */
function makeStorage(initial = {}, { removeItem = true } = {}) {
  const map = new Map(Object.entries(initial));
  const storage = {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      map.set(key, String(value));
    },
  };
  if (removeItem) storage.removeItem = (key) => map.delete(key);
  return storage;
}

function throwingStorage() {
  return {
    getItem() {
      throw new Error('denied');
    },
    setItem() {
      throw new Error('quota exceeded');
    },
    removeItem() {
      throw new Error('denied');
    },
  };
}

function quotaOnlyStorage(initial = {}) {
  const inner = makeStorage(initial);
  return {
    getItem: (key) => inner.getItem(key),
    setItem() {
      throw new Error('quota exceeded');
    },
    removeItem: (key) => inner.removeItem(key),
  };
}

/* ------------------------------ ① 键名/常量 ------------------------------ */

test('① 存储键命名与上限：acf.employee.pinned.<employeeId>，上限 50', () => {
  assert.equal(pins.SESSION_PIN_KEY_PREFIX, 'acf.employee.pinned.');
  assert.equal(pins.sessionPinStorageKey('emp-1'), 'acf.employee.pinned.emp-1');
  assert.equal(pins.sessionPinStorageKey('  emp-2  '), 'acf.employee.pinned.emp-2', '员工 id 应 trim');
  assert.equal(pins.SESSION_PIN_MAX, 50, '上限固定 50（超出 FIFO 淘汰最旧）');
  assert.equal(pins.SESSION_PIN_ID_MAX, 120);
});

/* ------------------------------ ② 集合归一 ------------------------------ */

test('② 集合归一：非数组/非法项/去重/超上限，且不改入参', () => {
  assert.deepEqual(pins.normalizePinnedIds(null), []);
  assert.deepEqual(pins.normalizePinnedIds(undefined), []);
  assert.deepEqual(pins.normalizePinnedIds('nope'), []);
  assert.deepEqual(pins.normalizePinnedIds([42, '', '  ', null, 'a']), ['a'], '非法项丢弃');
  assert.deepEqual(pins.normalizePinnedIds(['a', ' a ', 'b', 'a']), ['a', 'b'], '去重且保留首次出现');
  assert.deepEqual(pins.normalizePinnedIds(['x'.repeat(200)]), [], '超长 id 丢弃');
  const many = Array.from({ length: 55 }, (_, i) => `s-${i}`);
  assert.equal(pins.normalizePinnedIds(many).length, 50);
  assert.equal(pins.normalizePinnedIds(many).at(-1), 's-54', '超上限保留最新的（尾部）');
  assert.equal(pins.normalizePinnedIds(many)[0], 's-5', '淘汰最旧（丢头部）');
  const input = ['a', 'b'];
  pins.normalizePinnedIds(input);
  assert.deepEqual(input, ['a', 'b'], '不得改入参');
});

/* ------------------------------ ③ 解析容错 ------------------------------ */

test('③ 解析容错：坏 JSON/非数组/非法项/数组超上限 ⇒ corrupt（回退空集）', () => {
  assert.deepEqual(pins.parsePinnedIds(null), { ids: [], storage: 'ok' }, '从未写过不是损坏');
  assert.deepEqual(pins.parsePinnedIds(''), { ids: [], storage: 'ok' });
  assert.deepEqual(pins.parsePinnedIds('   '), { ids: [], storage: 'ok' });
  assert.deepEqual(pins.parsePinnedIds('["a","b"]'), { ids: ['a', 'b'], storage: 'ok' });
  assert.deepEqual(pins.parsePinnedIds('["a","a","b"]').ids, ['a', 'b'], '重复项归一去重');
  assert.equal(pins.parsePinnedIds('not-json').storage, 'corrupt', '坏 JSON');
  assert.deepEqual(pins.parsePinnedIds('not-json').ids, []);
  assert.equal(pins.parsePinnedIds('{"a":1}').storage, 'corrupt', '非数组');
  assert.equal(pins.parsePinnedIds('["a",42]').storage, 'corrupt', '含非法项');
  assert.equal(pins.parsePinnedIds('null').storage, 'corrupt');
  const overLimit = JSON.stringify(Array.from({ length: 51 }, (_, i) => `s-${i}`));
  assert.equal(pins.parsePinnedIds(overLimit).storage, 'corrupt', '数组超上限按损坏');
  assert.deepEqual(pins.parsePinnedIds(overLimit).ids, []);
});

/* ------------------------------ ④ 读写 ------------------------------ */

test('④ 读写：写读一致、按员工分键、FIFO 淘汰、空 id 不落盘', () => {
  const storage = makeStorage();
  assert.deepEqual(pins.readPins('emp-a', storage), [], '没写过 ⇒ 空');
  assert.equal(pins.writePins('emp-a', ['s1', 's2'], storage), true);
  assert.equal(storage.map.get('acf.employee.pinned.emp-a'), '["s1","s2"]');
  assert.deepEqual(pins.readPins('emp-a', storage), ['s1', 's2']);
  assert.deepEqual(pins.readPinsState('emp-a', storage).storage, 'ok');
  assert.deepEqual(pins.readPins('emp-b', storage), [], '按员工分键，不串号');
  assert.equal(pins.writePins('', ['s1'], storage), false, '空员工 id 不落盘');
  assert.equal(storage.map.has('acf.employee.pinned.'), false);

  const storage2 = makeStorage();
  const fifty = Array.from({ length: 50 }, (_, i) => `s-${i}`);
  assert.equal(pins.writePins('emp-c', fifty, storage2), true);
  const overflowed = pins.writePins('emp-c', [...fifty, 's-new'], storage2);
  assert.equal(overflowed, true);
  const after = pins.readPins('emp-c', storage2);
  assert.equal(after.length, 50, '超上限仍夹到 50');
  assert.equal(after.at(-1), 's-new', '新置顶在尾部');
  assert.equal(after[0], 's-1', '最旧的 s-0 被淘汰');
  assert.equal(pins.isPinned(after, 's-0'), false);
});

test('④b 写回归一 + 内存降级：无 storage / 只读 storage', () => {
  const storage = makeStorage();
  // 写入手工脏数据：去重 / 带空白，读取时应写回归一结果。
  storage.setItem('acf.employee.pinned.emp-x', '[ "s1" , "s1", " s2 "]');
  assert.deepEqual(pins.readPins('emp-x', storage), ['s1', 's2']);
  assert.equal(storage.map.get('acf.employee.pinned.emp-x'), '["s1","s2"]', '读到脏数据应顺手写回归一');

  // 只读 storage（setItem 抛错）：读得到、写失败返回 false。
  const readOnly = quotaOnlyStorage({ 'acf.employee.pinned.emp-r': '["s1"]' });
  assert.deepEqual(pins.readPins('emp-r', readOnly), ['s1']);
  assert.equal(pins.writePins('emp-r', ['s1', 's2'], readOnly), false, '写抛错 ⇒ false');

  // 无 storage：走内存兜底，状态 unavailable，不抛。
  assert.deepEqual(pins.readPinsState('emp-m', null), { employeeId: 'emp-m', ids: [], storage: 'unavailable' });
  assert.equal(pins.writePins('emp-m', ['s9'], null), false);
  assert.deepEqual(pins.readPins('emp-m', null), ['s9'], '内存兜底本次会话内仍生效');
  assert.deepEqual(pins.readPinsState('emp-m').storage, 'unavailable', '省略 storage 同样不可用');
  assert.deepEqual(pins.readPins('emp-m'), ['s9']);
});

/* ------------------------------ ⑤ 损坏清理 ------------------------------ */

test('⑤ 损坏清理：删键（无 removeItem 则写空）+ 返回 corrupt，不抛', () => {
  const storage = makeStorage({ 'acf.employee.pinned.emp-bad': '{"oops":true}' });
  const snapshot = pins.readPinsState('emp-bad', storage);
  assert.deepEqual(snapshot.ids, []);
  assert.equal(snapshot.storage, 'corrupt');
  assert.equal(storage.map.has('acf.employee.pinned.emp-bad'), false, '有 removeItem 时应删键');

  const noRemove = makeStorage({ 'acf.employee.pinned.emp-bad2': 'not-json' }, { removeItem: false });
  const snapshot2 = pins.readPinsState('emp-bad2', noRemove);
  assert.equal(snapshot2.storage, 'corrupt');
  assert.equal(noRemove.map.get('acf.employee.pinned.emp-bad2'), '[]', '无 removeItem 时写空数组');

  const bad = throwingStorage();
  const snapshot3 = pins.readPinsState('emp-throw', bad);
  assert.deepEqual(snapshot3.ids, [], '读抛错回退空集');
  assert.equal(snapshot3.storage, 'unavailable', '抛错算不可用而不是损坏');
  assert.equal(pins.writePins('emp-throw', ['s1'], bad), false, '写抛错不抛异常');
});

/* ------------------------------ ⑥⑦ 切换 ------------------------------ */

test('⑦ togglePin：加尾部 / 删除 / persisted 只在真落盘为 true', () => {
  const storage = makeStorage();
  let result = pins.togglePin('emp-t', 's1', storage);
  assert.deepEqual(result.ids, ['s1']);
  assert.equal(result.pinned, true);
  assert.equal(result.persisted, true);
  result = pins.togglePin('emp-t', 's2', storage);
  assert.deepEqual(result.ids, ['s1', 's2'], '新置顶追加到尾部');
  result = pins.togglePin('emp-t', 's1', storage);
  assert.deepEqual(result.ids, ['s2'], '再次点击移除，其余顺序不变');
  assert.equal(result.pinned, false);
  assert.equal(pins.isPinned(result.ids, 's1'), false);
  assert.equal(pins.isPinned(result.ids, 's2'), true);

  assert.equal(pins.togglePin('', 's1', storage).persisted, false, '空员工 id 不落盘');
  assert.deepEqual(pins.togglePin('', 's1', storage).ids, []);
  assert.equal(pins.togglePin('emp-t', '', storage).pinned, false, '空 sessionId 不变更');
  assert.deepEqual(pins.togglePin('emp-t', '   ', storage).ids, ['s2']);

  const readOnly = quotaOnlyStorage({ 'acf.employee.pinned.emp-q': '["s1"]' });
  const failed = pins.togglePin('emp-q', 's2', readOnly);
  assert.deepEqual(failed.ids, ['s1', 's2'], '写失败也要即时更新（内存态）');
  assert.equal(failed.persisted, false, '写失败 persisted=false');
  assert.deepEqual(readOnly.getItem('acf.employee.pinned.emp-q'), '["s1"]', '持久化侧未被改动');

  const throwing = throwingStorage();
  const degraded = pins.togglePin('emp-z', 's1', throwing);
  assert.deepEqual(degraded.ids, ['s1']);
  assert.equal(degraded.persisted, false);
  assert.equal(degraded.storage, 'unavailable');
});

test('⑧ clearPins：清内存与持久化键；失败返回 false 不抛', () => {
  const storage = makeStorage({ 'acf.employee.pinned.emp-cl': '["s1","s2"]' });
  assert.equal(pins.clearPins('emp-cl', storage), true);
  assert.deepEqual(pins.readPins('emp-cl', storage), []);
  assert.equal(storage.map.has('acf.employee.pinned.emp-cl'), false);
  assert.equal(pins.clearPins('', storage), false, '空员工 id 返回 false');
  assert.equal(pins.clearPins('emp-cl', null), false, '无 storage 返回 false（内存已清）');
  assert.equal(pins.clearPins('emp-cl', throwingStorage()), false, '抛错返回 false');
});

/* ------------------------------ ⑨ 排序 ------------------------------ */

test('⑨ reorderWithPins：置顶排前、组内保原序、非置顶保原序、不改入参', () => {
  const rows = [
    { sessionId: 's1', title: '一' },
    { sessionId: 's2', title: '二' },
    { sessionId: 's3', title: '三' },
    { sessionId: 's4', title: '四' },
  ];
  assert.deepEqual(
    pins.reorderWithPins(rows, ['s3', 's1']).map((r) => r.sessionId),
    ['s1', 's3', 's2', 's4'],
    '置顶排前，组内按原列表顺序（不是按置顶先后）',
  );
  assert.deepEqual(
    pins.reorderWithPins(rows, []).map((r) => r.sessionId),
    ['s1', 's2', 's3', 's4'],
    '无置顶时保持原序',
  );
  assert.deepEqual(
    pins.reorderWithPins(rows, ['nope']).map((r) => r.sessionId),
    ['s1', 's2', 's3', 's4'],
    '未知置顶 id 不制造新行',
  );
  assert.deepEqual(
    pins.reorderWithPins(rows, new Set(['s4'])).map((r) => r.sessionId),
    ['s4', 's1', 's2', 's3'],
    '支持 Set 入参',
  );
  assert.deepEqual(rows.map((r) => r.sessionId), ['s1', 's2', 's3', 's4'], '不得改入参');
  assert.deepEqual(pins.reorderWithPins(null, ['s1']), []);
  assert.deepEqual(pins.reorderWithPins([], ['s1']), []);
  const out = pins.reorderWithPins(rows, ['s2']);
  assert.equal(out.length, rows.length, '不丢行');
});

/* ------------------------------ ⑩ 文案 ------------------------------ */

test('⑩ 文案：zh/en 键集相等，函数文案含标题/数量', () => {
  assert.deepEqual(
    Object.keys(pinsTextsZh.SESSION_PINS_TEXTS.zh).sort(),
    Object.keys(pinsTextsZh.SESSION_PINS_TEXTS.en).sort(),
    'zh/en 键集必须相等',
  );
  assert.equal(pinsTextsZh.tSessionPins('pin.add'), '置顶');
  assert.equal(pinsTextsZh.tSessionPins('pin.remove'), '取消置顶');
  assert.equal(pinsTextsZh.tSessionPins('pin.aria.add', '订单对账'), '置顶会话：订单对账');
  assert.equal(pinsTextsZh.tSessionPins('pin.aria.remove', '订单对账'), '取消置顶会话：订单对账');
  assert.equal(pinsTextsZh.tSessionPins('pins.count', 3), '已置顶 3 个会话');
  assert.equal(pinsTextsZh.tSessionPins('pins.clear'), '清空置顶');
  assert.ok(pinsTextsZh.tSessionPins('pins.degraded').includes('本机存储不可用'));
  assert.ok(pinsTextsZh.tSessionPins('pins.corrupt').includes('已损坏'));
  assert.equal(pinsTextsEn.tSessionPins('pin.add'), 'Pin');
  assert.equal(pinsTextsEn.tSessionPins('pins.count', 2), '2 pinned');
  assert.equal(pinsTextsZh.tSessionPins('nope'), 'nope', '缺键回退键名');
});

/* ------------------------------ ⑪ 组件 ------------------------------ */

function makeHookRunner() {
  const state = new Map();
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

function nodesByTestId(tree, id) {
  return walk(tree).filter((node) => node?.props?.['data-testid'] === id);
}

function rowTexts(tree) {
  return nodesByTestId(tree, 'employee-session-row').map((node) => textOf(node.props.children));
}

/** 行顺序断言只看标题片段（行尾还有状态文案，如「会话 1状态:running」）。 */
function rowTitles(tree) {
  return rowTexts(tree).map((text) => text.trim().slice(0, 4));
}

const baseEmployee = {
  employeeId: 'emp-1',
  name: '小安',
  title: null,
  avatar: null,
  version: 1,
  capabilities: [],
  lastActiveAt: null,
  remainingDailyRuns: null,
  favorite: false,
};

function sessionRows() {
  return [1, 2, 3].map((n) => ({
    sessionId: `emp-1-s${n}`,
    title: `会话 ${n}`,
    status: 'running',
    createdAt: null,
    lastActiveAt: null,
  }));
}

/** 挂载 EmployeeCenter（注入真 pins 模块 / 真 texts；storage 由 window.localStorage 替身决定）。 */
function mountCenter(overrides = {}, storage = makeStorage()) {
  const previousWindow = globalThis.window;
  globalThis.window = { localStorage: storage };
  const runner = makeHookRunner();
  const reactStub = {
    ...React,
    __esModule: true,
    default: React,
    useState: (...args) => runner.hooks.useState(...args),
    useEffect: (...args) => runner.hooks.useEffect(...args),
  };
  const Center = loadTsModule(resolve(here, 'EmployeeCenter.tsx'), {
    './employee-read-cursor': loadTsModule(resolve(here, 'employee-read-cursor.ts')),
    react: reactStub,
    'lucide-react': createLucideStub(React.createElement),
    '@autocodeflow/workbench-ui': { WorkbenchEmptyState: () => null },
    '../ui': uiStub,
    './model': model,
    './Avatar': { __esModule: true, default: () => null },
    './EmployeeMemoriesDialog': { __esModule: true, default: () => null },
    './EmployeeTaskBoardProgress': { __esModule: true, default: () => null },
    './SessionPane': {
      __esModule: true,
      default: () => React.createElement('div', { 'data-testid': 'session-pane' }),
      sessionStatusText: (status) => `状态:${status}`,
    },
    './api': {},
    './shared': shared,
    './texts': texts,
    './session-paging': paging,
    './employee-session-search-texts': searchTexts,
    './employee-session-archive-texts': archiveTexts,
    './session-title': titlePure,
    './session-title-texts': titleTexts,
    './employee-session-pins': pins,
    './employee-session-pins-texts': pinsTextsZh,
  }).default;
  const props = {
    active: true,
    selected: baseEmployee,
    sessions: { data: sessionRows(), loading: false, error: null },
    sessionsTotal: 3,
    sessionsHasMore: false,
    sessionsLoadingMore: false,
    sessionsLoadMoreError: null,
    openSessionId: null,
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
  const ui = () => renderToStaticMarkup(render());
  const restore = () => {
    globalThis.window = previousWindow;
  };
  render();
  runner.flush();
  return {
    render,
    ui,
    restore,
    storage,
    rerender: () => {
      runner.flush();
      return renderToStaticMarkup(render());
    },
    pinsOf: () => nodesByTestId(render(), 'employee-session-pin'),
    button: (testId) => nodesByTestId(render(), testId)[0],
    pinButtonOf: (rowTitle) =>
      nodesByTestId(render(), 'employee-session-pin').find((node) =>
        String(node.props['aria-label'] ?? '').includes(`：${rowTitle}`) ||
        String(node.props['aria-label'] ?? '').includes(`: ${rowTitle}`),
      ),
  };
}

test('⑪a 组件：置顶行排最前（组内原序），星标 aria-pressed + 可读 label', () => {
  const storage = makeStorage({
    'acf.employee.pinned.emp-1': JSON.stringify(['emp-1-s3']),
  });
  const center = mountCenter({}, storage);
  // s3 置顶 → 排最前；s1/s2 保持原序。
  assert.deepEqual(rowTitles(center.render()), ['会话 3', '会话 1', '会话 2']);
  assert.equal(center.pinsOf().length, 3, '每行一个星标按钮');
  const pinnedButton = center.pinButtonOf('会话 3');
  assert.ok(pinnedButton, '置顶行应有取消置顶按钮');
  assert.equal(pinnedButton.props['aria-pressed'], true, '置顶行 aria-pressed=true');
  assert.equal(pinnedButton.props['aria-label'], '取消置顶会话：会话 3', 'label 应可读且含会话标题');
  assert.ok(center.ui().includes('data-pinned="true"'));
  assert.ok(center.ui().includes('已置顶 1 个会话'), '有置顶时应显示数量');
  assert.ok(center.ui().includes('清空置顶'), '有置顶时应给清空入口');
  center.restore();
});

test('⑪b 组件：点击星标即时切换并写回本机存储', () => {
  const storage = makeStorage();
  const center = mountCenter({}, storage);
  assert.deepEqual(rowTitles(center.render()), ['会话 1', '会话 2', '会话 3'], '无置顶时原序');
  assert.equal(center.ui().includes('清空置顶'), false, '无置顶时不显示清空入口');
  assert.equal(nodesByTestId(center.render(), 'employee-session-pins-bar').length, 0);

  const pinS3 = center.pinButtonOf('会话 3');
  assert.equal(pinS3.props['aria-pressed'], false);
  pinS3.props.onClick();
  const after = center.rerender();
  assert.ok(after.includes('data-pinned="true"'), '点击后该行变为置顶');
  assert.equal(storage.getItem('acf.employee.pinned.emp-1'), '["emp-1-s3"]', '置顶应落到本机存储');
  assert.deepEqual(rowTitles(center.render()), ['会话 3', '会话 1', '会话 2']);
  assert.ok(center.ui().includes('已置顶 1 个会话'));

  // 再点一次 → 取消置顶（存储写回空集合）。
  center.pinButtonOf('会话 3').props.onClick();
  center.rerender();
  assert.equal(storage.getItem('acf.employee.pinned.emp-1'), '[]');
  assert.deepEqual(rowTitles(center.render()), ['会话 1', '会话 2', '会话 3'], '取消置顶恢复原序');
  center.restore();
});

test('⑪c 组件：多行置顶保原序；搜索时置顶项仍参与且仍优先', () => {
  const storage = makeStorage();
  const center = mountCenter({}, storage);
  center.pinButtonOf('会话 3').props.onClick();
  center.pinButtonOf('会话 1').props.onClick();
  center.rerender();
  // s1、s3 都置顶 → 置顶组内仍按原列表顺序（s1 在 s3 前）。
  assert.deepEqual(rowTitles(center.render()), ['会话 1', '会话 3', '会话 2']);

  const [query] = walk(center.render()).filter(
    (node) => node?.type === uiStub.Input && node.props?.value === '',
  );
  assert.ok(query, '应有过滤输入框');
  query.props.onChange({ target: { value: '会话' } });
  center.rerender();
  assert.deepEqual(
    rowTitles(center.render()),
    ['会话 1', '会话 3', '会话 2'],
    '三个都命中时仍置顶优先、组内原序',
  );

  // 只命中非置顶项：置顶不得把无关行拉回来。
  query.props.onChange({ target: { value: '会话 2' } });
  center.rerender();
  assert.deepEqual(rowTitles(center.render()), ['会话 2'], '置顶不影响过滤结果集');

  // 只命中置顶项：置顶项仍参与搜索。
  query.props.onChange({ target: { value: '会话 3' } });
  center.rerender();
  assert.deepEqual(rowTitles(center.render()), ['会话 3'], '置顶项仍参与搜索');
  center.restore();
});

test('⑪d 组件：清空置顶需二次确认，取消不清空', () => {
  const storage = makeStorage({ 'acf.employee.pinned.emp-1': '["emp-1-s1","emp-1-s3"]' });
  const center = mountCenter({}, storage);
  center.button('employee-session-pins-clear').props.onClick();
  center.rerender();
  assert.ok(center.ui().includes('确认清空'), '二次确认应出现');
  assert.ok(center.ui().includes('将移除该员工全部置顶'), '确认时应说明影响范围');

  center.button('employee-session-pins-clear-cancel').props.onClick();
  center.rerender();
  assert.equal(storage.getItem('acf.employee.pinned.emp-1'), '["emp-1-s1","emp-1-s3"]', '取消不清空');
  assert.ok(center.ui().includes('清空置顶'));

  center.button('employee-session-pins-clear').props.onClick();
  center.rerender();
  center.button('employee-session-pins-clear-confirm').props.onClick();
  center.rerender();
  assert.equal(storage.getItem('acf.employee.pinned.emp-1'), null, '确认后清空本机键');
  assert.deepEqual(rowTitles(center.render()), ['会话 1', '会话 2', '会话 3'], '清空后恢复原序');
  assert.equal(nodesByTestId(center.render(), 'employee-session-pins-bar').length, 0, '清空后入口消失');
  center.restore();
});

test('⑪e 组件：切员工换 key 不串；损坏/不可用各给一行提示', () => {
  const storage = makeStorage({
    'acf.employee.pinned.emp-1': '["emp-1-s2"]',
  });
  const emp1 = mountCenter({}, storage);
  assert.ok(emp1.ui().includes('已置顶 1 个会话'), 'emp-1 读到自己的置顶');
  emp1.restore();

  const emp2 = mountCenter({ selected: { ...baseEmployee, employeeId: 'emp-2' } }, storage);
  assert.equal(emp2.ui().includes('已置顶'), false, 'emp-2 不继承 emp-1 的置顶');
  assert.equal(emp2.pinsOf().every((node) => node.props['aria-pressed'] === false), true);
  emp2.pinButtonOf('会话 1').props.onClick();
  emp2.rerender();
  assert.equal(storage.getItem('acf.employee.pinned.emp-2'), '["emp-1-s1"]', '写的是 emp-2 的键');
  assert.equal(storage.getItem('acf.employee.pinned.emp-1'), '["emp-1-s2"]', 'emp-1 的键不被改动');
  emp2.restore();

  // 损坏记录 → 提示「已重置为空集合」，并清掉坏键。
  const corrupt = makeStorage({ 'acf.employee.pinned.emp-1': '{oops' });
  const bad = mountCenter({}, corrupt);
  assert.equal(nodesByTestId(bad.render(), 'employee-session-pins-notice').length, 1, '损坏时应有一行提示');
  assert.ok(bad.ui().includes('本机置顶记录已损坏'), '提示应可读');
  assert.equal(corrupt.getItem('acf.employee.pinned.emp-1'), null, '坏键应被清理');
  bad.restore();

  // 存储抛错（隐私模式 / 配额满）→ 降级提示 + 功能仍可用（本次生效）。
  const broken = throwingStorage();
  const degraded = mountCenter({}, broken);
  assert.ok(degraded.ui().includes('本机存储不可用'), '不可用时应有一行提示');
  degraded.pinButtonOf('会话 2').props.onClick();
  const markup = degraded.rerender();
  assert.ok(markup.includes('data-pinned="true"'), '降级后仍能就地置顶（本次会话内）');
  assert.ok(markup.includes('会话 2'), '降级不得崩');
  degraded.restore();
});

/* ------------------------------ ⑫ 源护栏 ------------------------------ */

test('⑫ 源护栏：Center 接 pins 模块/aria-pressed/二次确认；pins.ts 保持纯函数', () => {
  const centerSrc = readFileSync(resolve(here, 'EmployeeCenter.tsx'), 'utf8');
  assert.ok(centerSrc.includes("from './employee-session-pins'"), 'Center 应接纯函数模块');
  assert.ok(centerSrc.includes('reorderWithPins'), '排序应走纯函数');
  assert.ok(centerSrc.includes('aria-pressed={pinned}'), '星标应暴露 aria-pressed');
  assert.ok(centerSrc.includes("pins.clear"), '应有清空入口');
  assert.ok(centerSrc.includes('confirmClearPins'), '清空应走二次确认');
  assert.ok(centerSrc.includes('resolvePinsStorage'), '存储应经统一解析（不可用降级）');
  assert.ok(centerSrc.includes('filterLoadedSessions'), '既有过滤语义不得被删除');
  assert.ok(centerSrc.includes('visibleSessions.map('), '既有渲染路径保持不变');

  const pureSrc = readFileSync(resolve(here, 'employee-session-pins.ts'), 'utf8');
  // 只看「去注释后的代码」：本文件的纪律说明里会写 window / localStorage 这些词。
  const pureCode = pureSrc
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!pureCode.includes('electron'), '纯函数不得碰 IPC');
  assert.ok(!pureCode.includes('window.'), '纯函数不得碰 window');
  assert.ok(!pureCode.includes('localStorage'), '存储应由调用方注入');
  assert.ok(!/from 'react'/.test(pureCode), '纯函数不得依赖 React');
  assert.ok(/export function reorderWithPins/.test(pureCode), '排序必须是本模块导出的纯函数');
});

/* --------------------------------- run --------------------------------- */

assert.ok(passed >= 11, `用例数偏少：${passed}`);
console.log(`employee-session-pins selftest: ${passed} passed`);
