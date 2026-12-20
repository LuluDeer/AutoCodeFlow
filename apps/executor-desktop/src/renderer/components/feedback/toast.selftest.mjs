#!/usr/bin/env node
/**
 * Toast 底座自检：show/dismiss/clear、堆叠上限、自动消失、tone 与 aria、unmount 清计时器。
 *
 * 没有 DOM，也没有真实 React：TS/TSX 内存转 CJS 后注入最小 hooks runner，
 * 覆盖的是 Provider 的队列/计时器判据与 ui/toast.tsx 渲染出的无障碍属性。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ts = (await import('typescript')).default;
let checks = 0;
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };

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
    throw new Error(`toast selftest: ${rel} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

function depsChanged(prev, deps) {
  return !prev || !deps || !prev.deps || deps.length !== prev.deps.length ||
    deps.some((d, i) => d !== prev.deps[i]);
}

/** 够驱动 useState/useRef/useCallback/useMemo/useEffect/context 的最小 runner。 */
function makeRunner() {
  const hooks = [];
  let cursor = 0;
  let pending = [];

  const react = {
    __esModule: true,
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      const flat = children.flat(Infinity).filter(
        (v) => v !== null && v !== undefined && v !== false && v !== true,
      );
      if (type && type._ctx) {
        type._ctx._current = props?.value ?? null;
        return { type: 'ContextProvider', props: { value: props?.value ?? null }, children: flat };
      }
      const { children: _ignored, ...rest } = props || {};
      return {
        type: typeof type === 'function' ? (type.name || 'component') : String(type),
        props: rest,
        children: flat,
      };
    },
    createContext(defaultValue) {
      const ctx = { _current: defaultValue, _isContext: true, Provider: null };
      ctx.Provider = function ContextProvider() { return null; };
      ctx.Provider._ctx = ctx;
      return ctx;
    },
    useContext(ctx) { return ctx._current; },
    useState(initial) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = typeof initial === 'function' ? initial() : initial;
      return [hooks[i], (v) => { hooks[i] = typeof v === 'function' ? v(hooks[i]) : v; }];
    },
    useRef(init) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = { current: init };
      return hooks[i];
    },
    useCallback(fn, deps) {
      const i = cursor++;
      if (depsChanged(hooks[i], deps)) hooks[i] = { value: fn, deps };
      return hooks[i].value;
    },
    useMemo(fn, deps) {
      const i = cursor++;
      if (depsChanged(hooks[i], deps)) hooks[i] = { value: fn(), deps };
      return hooks[i].value;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const prev = hooks[i];
      if (depsChanged(prev, deps)) pending.push({ i, fn });
      hooks[i] = { deps, cleanup: prev?.cleanup ?? null };
    },
  };
  react.default = react;

  function render(Comp, props) {
    cursor = 0;
    pending = [];
    const tree = Comp(props);
    for (const { i, fn } of pending.splice(0)) {
      if (typeof hooks[i]?.cleanup === 'function') hooks[i].cleanup();
      const clean = fn();
      hooks[i].cleanup = typeof clean === 'function' ? clean : null;
    }
    return tree;
  }
  function unmount() {
    for (const hook of hooks) {
      if (hook && typeof hook.cleanup === 'function') hook.cleanup();
    }
  }
  return { react, render, unmount };
}

function walk(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (pred(node)) out.push(node);
  for (const child of node.children || []) walk(child, pred, out);
  return out;
}

function installTimers() {
  const timers = new Map();
  let seq = 0;
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  globalThis.setTimeout = (fn, ms) => { seq += 1; timers.set(seq, { fn, ms }); return seq; };
  globalThis.clearTimeout = (id) => { timers.delete(id); };
  return {
    timers,
    fireDue(ms) {
      for (const [id, timer] of [...timers]) {
        if (timer.ms <= ms) { timers.delete(id); timer.fn(); }
      }
    },
    restore() {
      globalThis.setTimeout = realSet;
      globalThis.clearTimeout = realClear;
    },
  };
}

let locale = 'zh';
const cn = { cn: (...parts) => parts.filter(Boolean).join(' ') };
const IconStub = new Proxy({ __esModule: true }, {
  get(target, name) {
    if (name in target) return target[name];
    if (typeof name !== 'string') return undefined;
    return function Icon(props) { return { type: 'svg', props: { ...props, 'data-icon': name }, children: [] }; };
  },
});

const texts = loadTs('toast-texts.ts', { '../../i18n': { getRendererLocale: () => locale } });
const uiToast = loadTs('../../ui/toast.tsx', {
  react: makeRunner().react,
  'lucide-react': IconStub,
  './cn': cn,
});
/** 每个 runner 有自己的 hooks 槽，必须加载绑定到该 react 替身的 Provider 实例。 */
const loadProvider = (reactStub) => loadTs('ToastProvider.tsx', {
  react: reactStub,
  '../../ui/toast': uiToast,
  './toast-texts': texts,
});
const runner = makeRunner();
const provider = loadProvider(runner.react);

const apiOf = (tree) => walk(tree, (n) => n.type === 'ContextProvider')[0].props.value;
// runner 不递归渲染子组件：ToastViewport 是 Provider 的子元素，需按 props 真调用一次。
function renderedViewport(tree) {
  const el = walk(tree, (n) => n.type === 'ToastViewport')[0];
  return el ? uiToast.ToastViewport(el.props) : null;
}
const toastNodes = (tree) => walk(renderedViewport(tree), (n) => n.props?.['data-slot'] === 'toast');
const viewportNodes = (tree) => walk(renderedViewport(tree), (n) => n.props?.['data-slot'] === 'toast-viewport');

try {
  // ① 局部双语表键集一致、按 locale 解析
  eq(Object.keys(texts.TOAST_TEXTS_ZH).sort(), Object.keys(texts.TOAST_TEXTS_EN).sort(), 'zh/en 键集一致');
  locale = 'zh';
  eq(texts.tToast('toast.close'), '关闭通知', '中文文案解析');
  locale = 'en';
  eq(texts.tToast('toast.close'), 'Dismiss notification', '英文文案解析');
  eq(texts.tToast('toast.unknown.key'), 'toast.unknown.key', '缺键回退键名');
  texts.setToastLocale('zh');
  eq(texts.tToast('toast.close'), '关闭通知', 'forcedLocale 优先于 navigator');
  texts.setToastLocale(null);
  locale = 'zh'; // 后续渲染断言按中文文案

  // ② 默认时长与显式时长口径
  eq(uiToast.resolveToastDuration('info'), 4000, '普通默认 4s');
  eq(uiToast.resolveToastDuration('danger'), 8000, 'danger 默认 8s');
  eq(uiToast.resolveToastDuration('danger', 12000), 12000, '显式时长覆盖');
  eq(uiToast.resolveToastDuration('info', 0), 0, '0 = 常驻不自动消失');

  const timers = installTimers();
  try {
    // ③ show / dismiss / clear
    let tree = runner.render(provider.ToastProvider, { children: null });
    const api = apiOf(tree);
    ok(typeof api.show === 'function' && typeof api.dismiss === 'function' && typeof api.clear === 'function',
      'useToast 契约三方法齐备');
    const id1 = api.show({ tone: 'info', title: 'A' });
    const id2 = api.show({ tone: 'success', title: 'B', detail: 'detail' });
    ok(id1 !== id2 && id1.startsWith('toast-'), 'show 返回唯一 id');
    tree = runner.render(provider.ToastProvider, { children: null });
    eq(toastNodes(tree).length, 2, '两条 toast 入栈');
    api.dismiss(id1);
    tree = runner.render(provider.ToastProvider, { children: null });
    eq(toastNodes(tree).map((n) => n.props['data-toast-id']), [id2], 'dismiss 只移除指定条目');
    eq(timers.timers.size, 1, 'dismiss 连带清掉该条计时器');
    api.clear();
    tree = runner.render(provider.ToastProvider, { children: null });
    eq(toastNodes(tree).length, 0, 'clear 清空队列');
    eq(timers.timers.size, 0, 'clear 清空全部计时器');

    // ④ 堆叠上限：默认 4、显式 max=2，溢出者计时器一并清掉
    const bounded = makeRunner();
    const boundedProvider = loadProvider(bounded.react);
    const boundedTree = bounded.render(boundedProvider.ToastProvider, { children: null, max: 2 });
    const boundedApi = apiOf(boundedTree);
    const ids = [
      boundedApi.show({ tone: 'info', title: '1' }),
      boundedApi.show({ tone: 'info', title: '2' }),
      boundedApi.show({ tone: 'info', title: '3' }),
    ];
    const overflowed = bounded.render(boundedProvider.ToastProvider, { children: null, max: 2 });
    eq(toastNodes(overflowed).map((n) => n.props['data-toast-id']), ids.slice(-2), 'max=2 只留最新两条');
    const defaultRunner = makeRunner();
    const defaultProvider = loadProvider(defaultRunner.react);
    const defaultApi = apiOf(defaultRunner.render(defaultProvider.ToastProvider, { children: null }));
    const five = Array.from({ length: 5 }, (_, i) => defaultApi.show({ tone: 'info', title: `t${i}` }));
    const defaultTree = defaultRunner.render(defaultProvider.ToastProvider, { children: null });
    eq(toastNodes(defaultTree).length, 4, '默认 max=4');
    eq(toastNodes(defaultTree).map((n) => n.props['data-toast-id']), five.slice(-4), '超出后丢最旧');
    boundedApi.clear();
    defaultApi.clear();

    // ⑤ 自动消失（含 danger 长时长与 0=常驻）
    const auto = makeRunner();
    const autoProvider = loadProvider(auto.react);
    const autoApi = apiOf(auto.render(autoProvider.ToastProvider, { children: null }));
    autoApi.show({ tone: 'info', title: 'auto' });
    eq([...timers.timers.values()].map((t) => t.ms), [4000], 'info 挂 4s 计时器');
    timers.fireDue(4000);
    eq(toastNodes(auto.render(autoProvider.ToastProvider, { children: null })).length, 0, '到点自动消失');
    autoApi.show({ tone: 'danger', title: 'danger' });
    eq([...timers.timers.values()].map((t) => t.ms), [8000], 'danger 挂 8s 计时器');
    autoApi.clear();
    autoApi.show({ tone: 'info', title: 'sticky', durationMs: 0 });
    eq(timers.timers.size, 0, 'durationMs=0 不挂计时器');

    // ⑥ tone 与 aria：role=status，polite / danger assertive；关闭按钮可聚焦
    const aria = makeRunner();
    const ariaProvider = loadProvider(aria.react);
    const ariaApi = apiOf(aria.render(ariaProvider.ToastProvider, { children: null }));
    ariaApi.show({ tone: 'info', title: 'info' });
    ariaApi.show({ tone: 'danger', title: 'danger' });
    const ariaTree = aria.render(ariaProvider.ToastProvider, { children: null });
    const nodes = toastNodes(ariaTree);
    eq(nodes.map((n) => n.props['data-tone']), ['info', 'danger'], 'tone 落到 data-tone');
    eq(nodes.map((n) => n.props.role), ['status', 'status'], 'role=status');
    eq(nodes.map((n) => n.props['aria-live']), ['polite', 'assertive'], 'danger 用 assertive');
    eq(nodes.map((n) => n.props['aria-atomic']), ['true', 'true'], 'aria-atomic=true');
    const closeButtons = nodes.flatMap((n) => walk(n, (child) => child.type === 'button'));
    eq(closeButtons.length, 2, '每条 toast 都有关闭按钮');
    ok(closeButtons.every((b) => b.props['aria-label'] === '关闭通知'), '关闭按钮有 aria-label');
    eq(viewportNodes(ariaTree).length, 1, '右下角堆叠容器常驻');
    ariaApi.clear();

    // ⑦ unmount 清计时器（含常驻条目的计时器表）
    const unmountRunner = makeRunner();
    const unmountProvider = loadProvider(unmountRunner.react);
    const unmountApi = apiOf(unmountRunner.render(unmountProvider.ToastProvider, { children: null }));
    unmountApi.show({ tone: 'info', title: 'pending' });
    ok(timers.timers.size > 0, 'unmount 前存在待触发计时器');
    unmountRunner.unmount();
    eq(timers.timers.size, 0, 'unmount 清空所有计时器');
    timers.fireDue(Number.MAX_SAFE_INTEGER);
    ok(true, 'unmount 后到点不会触发回调');
  } finally {
    timers.restore();
  }

  console.log(`[toast.selftest] ${checks} checks passed`);
} catch (error) {
  console.error('[toast.selftest] FAILED:', error?.message || error);
  process.exitCode = 1;
}
