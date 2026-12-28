/**
 * R33 任务历史 V2 加载韧性自检（裸 Node，无 DOM）。
 *
 * 覆盖审计 audit-ux-i18n #7：加载在途时到来的 onHistoryChanged / 重试不能丢，
 * 必须在 finally 里排队再刷一次；失败显示错误条 + 重试，成功列表不丢。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;
const React = (await import('react')).default ?? (await import('react'));
const { createUiStub, createLucideStub } = await import('../../local-agent/selftest-ui-stub.mjs');

let checks = 0;
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const settle = async () => {
  await new Promise((done) => setImmediate(done));
  await new Promise((done) => setImmediate(done));
};

function loadTs(rel, deps = {}) {
  const file = resolve(here, rel);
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
    throw new Error(`history-v2 load selftest: ${rel} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

function makeRunner() {
  const state = new Map();
  const memo = new Map();
  const effects = new Map();
  const cleanups = new Map();
  let cursor = 0;
  let pending = [];
  const changed = (prev, next) => !prev || !Array.isArray(next)
    || next.length !== prev.length
    || next.some((value, i) => !Object.is(value, prev[i]));
  const hooks = {
    useState(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, typeof init === 'function' ? init() : init);
      return [state.get(i), (v) => { state.set(i, typeof v === 'function' ? v(state.get(i)) : v); }];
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
    render(fn) { cursor = 0; return fn(); },
    flush() {
      const list = pending.splice(0);
      for (const { i, fn } of list) {
        const off = cleanups.get(i);
        if (typeof off === 'function') off();
        const next = fn();
        cleanups.set(i, typeof next === 'function' ? next : null);
      }
    },
    unmount() {
      for (const off of cleanups.values()) if (typeof off === 'function') off();
      cleanups.clear();
    },
  };
}

let runner = null;
const reactStub = {
  __esModule: true,
  default: React,
  createElement: React.createElement,
  Fragment: React.Fragment,
  useState: (...args) => runner.hooks.useState(...args),
  useRef: (...args) => runner.hooks.useRef(...args),
  useMemo: (...args) => runner.hooks.useMemo(...args),
  useCallback: (...args) => runner.hooks.useCallback(...args),
  useEffect: (...args) => runner.hooks.useEffect(...args),
};

const marker = (name) => {
  const Component = function () { return null; };
  Object.defineProperty(Component, 'name', { value: name });
  return Component;
};
const HistoryRail = marker('HistoryRail');
const HistoryDetail = marker('HistoryDetail');
const PageHeader = marker('PageHeader');
const texts = loadTs('history-texts.ts', {
  '../../i18n': { resolveRendererLocale: () => 'zh' },
});
const data = loadTs('history-v2-data.ts', { './history-texts': texts });
const pageModule = loadTs('HistoryPageV2.tsx', {
  react: reactStub,
  'lucide-react': createLucideStub(React.createElement),
  '../../components/PageHeader': { __esModule: true, default: PageHeader },
  '../../ui': createUiStub(React.createElement),
  './history-texts': texts,
  './history-v2-bridge': loadTs('history-v2-bridge.ts', {}),
  './history-v2-data': data,
  './history-parts': { HistoryDetail, HistoryRail },
  './use-history-v2-deep-link': { useHistoryV2DeepLink() {} },
});

function walk(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) { node.forEach((child) => walk(child, out)); return out; }
  if (typeof node !== 'object') return out;
  out.push(node);
  if (node.props?.children !== undefined) walk(node.props.children, out);
  return out;
}
const byType = (tree, type) => walk(tree).find((el) => el.type === type) ?? null;
const byTestId = (tree, id) => walk(tree).find((el) => el.props?.['data-testid'] === id) ?? null;

function makeApi() {
  const state = { calls: 0, pending: [], change: null, offs: 0 };
  const api = {
    getHistory: () => {
      state.calls += 1;
      return new Promise((resolvePromise, rejectPromise) => {
        state.pending.push({ resolve: resolvePromise, reject: rejectPromise });
      });
    },
    onHistoryChanged: (cb) => { state.change = cb; return () => { state.offs += 1; }; },
    clearHistory: async () => ({ ok: true }),
  };
  return { api, state };
}

function mount() {
  const current = makeRunner();
  runner = current;
  const render = () => current.render(() => pageModule.default({ active: true }));
  render();
  current.flush();
  return { runner: current, render, flush: () => current.flush() };
}

const record = (id, status = 'success') => ({ executionId: id, status, taskName: `task-${id}`, startTime: 1 });

// ① 加载在途时收到 onHistoryChanged：不能丢，本次结束后必须再刷一次。
{
  const { api, state } = makeApi();
  globalThis.window = { electronAPI: api };
  const mounted = mount();
  eq(state.calls, 1, '进入页面立即读一次历史');
  state.change();
  eq(state.calls, 1, '在途期间事件不并发发请求，只排队');
  state.pending[0].resolve([record('e1')]);
  await settle();
  eq(state.calls, 2, 'finally 消费 pendingReload，补刷一次');
  state.pending[1].resolve([record('e1'), record('e2')]);
  await settle();
  const tree = mounted.render();
  const rail = byType(tree, HistoryRail);
  eq(rail.props.records.map((item) => item.executionId), ['e1', 'e2'], '补刷结果进入列表');
  eq(state.calls, 2, '一次排队只补刷一次，不形成轮询');
  eq(state.change !== null, true, '已订阅 history 变化');
  eq(byType(tree, HistoryDetail).props.record.executionId, 'e1', '选中项保持第一条');
}

// ② 加载失败：错误条 role=alert + 重试；重试成功清错并渲染记录。
{
  const { api, state } = makeApi();
  globalThis.window = { electronAPI: api };
  const mounted = mount();
  state.pending[0].reject(new Error('history boom'));
  await settle();
  let tree = mounted.render();
  const errorBar = byTestId(tree, 'history-v2-retry');
  ok(errorBar !== null, '失败渲染重试按钮');
  ok(walk(tree).some((el) => el.props?.role === 'alert' && String(el.props?.className).includes('danger-soft')), '失败用 role=alert 错误条');
  ok(walk(tree).some((el) => typeof el.props?.children === 'string' && el.props.children.includes('history boom')), '错误原因可见');
  eq(byType(tree, HistoryRail).props.records.length, 0, '失败不伪造记录');

  byTestId(tree, 'history-v2-retry').props.onClick();
  mounted.render();
  mounted.flush();
  eq(state.calls, 2, '重试真的再读一次');
  state.pending[1].resolve([record('e9')]);
  await settle();
  tree = mounted.render();
  ok(byTestId(tree, 'history-v2-retry') === null, '重试成功清除错误条');
  eq(byType(tree, HistoryRail).props.records.map((item) => item.executionId), ['e9'], '重试成功渲染记录');
}

// ③ 失败在途时收到事件：finally 仍要补刷，补刷成功即恢复。
{
  const { api, state } = makeApi();
  globalThis.window = { electronAPI: api };
  const mounted = mount();
  state.change();
  state.pending[0].reject(new Error('first failed'));
  await settle();
  eq(state.calls, 2, '失败 finally 也消费 pendingReload');
  state.pending[1].resolve([record('e3')]);
  await settle();
  const tree = mounted.render();
  eq(byType(tree, HistoryRail).props.records.map((item) => item.executionId), ['e3'], '补刷成功恢复列表');
  eq(byTestId(tree, 'history-v2-retry'), null, '补刷成功后错误条消失');
}

// 搜索、状态筛选和详情始终指向同一次执行；切换结果不能复用旧日志。
{
  const { api, state } = makeApi();
  globalThis.window = { electronAPI: api };
  const mounted = mount();
  state.pending[0].resolve([record('ok'), { ...record('err', 'failed'), errorMessage: 'connection reset' }]);
  await settle();
  const rail = () => byType(mounted.render(), HistoryRail).props;
  const detail = () => byType(mounted.render(), HistoryDetail).props;
  detail().onToggleLog();
  eq(detail().logOpen, true, '选中记录可以展开日志');
  rail().onStatus('failed');
  eq(rail().selectedId, 'err', '筛选首条为选中项');
  eq(detail().record.errorMessage, 'connection reset', '失败详情提供诊断信息');
  eq(detail().logOpen, false, '不能在另一条记录下显示旧日志');
  rail().onQuery('no-match');
  eq(detail().record, null, '无匹配不展示其他记录');
  rail().onClearFilters();
  eq(detail().record.executionId, 'ok', '清除筛选回到原选中记录');
}

delete globalThis.window;
console.log(`HISTORY V2 LOAD SELFTEST: ${checks} checks passed`);
