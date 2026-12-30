/**
 * ModeSwitch + ExecutorMetrics 配套自检（裸 Node，无 DOM/JSDOM）。
 *
 * 边界模块（react 钩子、lucide 图标、ui 原语、文案、汇总纯函数）用替身，
 * 组件源码真转译执行；验证键盘切换、紧凑态、缺桥降级、10s 轮询、
 * 状态色映射、订阅/定时器清理与整行点击。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ts = (await import('typescript')).default;
const React = (await import('react')).default ?? (await import('react'));

function loadTsModule(file, deps) {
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
  const requireStub = (id) => {
    if (Object.prototype.hasOwnProperty.call(deps, id)) return deps[id];
    throw new Error(`unexpected dependency: ${id}`);
  };
  new Function('require', 'module', 'exports', js)(requireStub, mod, mod.exports);
  return mod.exports;
}

/** 每个实例独立 hook 槽位；useEffect 只在依赖变化时排入 pending。 */
function makeRunner() {
  const state = new Map();
  const effects = new Map();
  const pending = [];
  let cursor = 0;
  const hooks = {
    useState(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, typeof init === 'function' ? init() : init);
      return [state.get(i), (v) => { state.set(i, typeof v === 'function' ? v(state.get(i)) : v); }];
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const prev = effects.get(i);
      const changed = !prev || !deps || !prev.deps
        || deps.length !== prev.deps.length
        || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      if (changed) { effects.set(i, { deps }); pending.push(fn); }
    },
    useRef(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, { current: init });
      return state.get(i);
    },
  };
  return {
    hooks,
    render(fn, props) { cursor = 0; return fn(props); },
    flush() {
      const fns = pending.splice(0);
      const offs = [];
      for (const fn of fns) { const off = fn(); if (typeof off === 'function') offs.push(off); }
      return () => offs.forEach((off) => off());
    },
  };
}

function walk(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) { for (const child of node) walk(child, out); return out; }
  if (typeof node === 'string' || typeof node === 'number') { out.push(node); return out; }
  if (typeof node !== 'object') return out;
  out.push(node);
  if (typeof node.type === 'function' && node.props) {
    try {
      const rendered = node.type(node.props);
      if (rendered && rendered !== node) walk(rendered, out);
    } catch { /* 带 hook 的组件由 runner.render 调用 */ }
  }
  if (node.props && node.props.children !== undefined) walk(node.props.children, out);
  return out;
}
function textOf(node) {
  return walk(node).filter((el) => typeof el === 'string' || typeof el === 'number').join(' ');
}
function byTestId(node, id) {
  return walk(node).filter((el) => el.props?.['data-testid'] === id);
}

const T = (key, ...args) => key + (args.length ? `(${args.join('|')})` : '');
const reactStub = {
  ...React,
  __esModule: true,
  default: React,
  useState: (...args) => globalThis.__metricsRunner.hooks.useState(...args),
  useEffect: (...args) => globalThis.__metricsRunner.hooks.useEffect(...args),
  useRef: (...args) => globalThis.__metricsRunner.hooks.useRef(...args),
};
const iconStub = new Proxy({}, { get: (_, key) => (typeof key === 'string' ? () => null : undefined) });
const cn = (...parts) => parts.filter(Boolean).join(' ');
const uiStub = {
  cn,
  Tooltip: ({ children }) => React.createElement(React.Fragment, null, children),
  TooltipTrigger: ({ children }) => children,
  TooltipContent: ({ children }) => React.createElement('span', null, children),
};
const StatusDot = (props) => React.createElement('span', {
  'data-testid': 'status-dot',
  'data-tone': props.tone,
  'data-pulse': String(Boolean(props.pulse)),
});
const summarizeToday = (records) => ({
  total: records.length,
  success: records.filter((r) => r?.status === 'success').length,
  failed: records.filter((r) => r?.status === 'failed').length,
  running: records.filter((r) => r?.status === 'running').length,
});

const modeSwitch = loadTsModule(resolve(here, '..', 'components', 'shell', 'ModeSwitch.tsx'), {
  react: reactStub,
  'lucide-react': iconStub,
  '../../ui': uiStub,
  '../../local-agent/texts': { lt: T },
}).default;

const metrics = loadTsModule(resolve(here, 'components', 'ExecutorMetrics.tsx'), {
  react: reactStub,
  '../../ui': { cn, StatusDot },
  '../texts': { lt: T },
  '../../pages/status/status-helpers': { summarizeToday },
}).default;

const shellSidebar = loadTsModule(resolve(here, '..', 'components', 'shell', 'Sidebar.tsx'), {
  react: reactStub,
  'lucide-react': iconStub,
  '../../ui': { ...uiStub, StatusDot },
  '../../assets/acf-fox.png': { __esModule: true, default: 'fox.png' },
  './ModeSwitch': { __esModule: true, default: () => null },
  './employee-attention': { useEmployeeAttentionBadge: () => null },
  '../../local-agent/components/ExecutorMetrics': { __esModule: true, default: 'executor-metrics-stub' },
  '../../i18n': { createCfgTexts: () => T, resolveRendererLocale: () => 'zh' },
  '../../shortcuts/platform': { shortcutLabel: (key) => key },
  './nav': { SIDEBAR_WIDTH: 260, SIDEBAR_COLLAPSED_WIDTH: 60 },
}).ShellSidebar;

function metricsPropsOn(tab, collapsed, onSelect) {
  const sidebar = shellSidebar({ tab, collapsed, onSelect, groups: [], systemNavItems: [], themeMode: 'light' });
  const slot = walk(sidebar).find((node) => node.type === 'executor-metrics-stub');
  assert.ok(slot, '侧栏保留执行器摘要');
  return slot.props;
}

function fakeBridge(status = { status: 'online', running: true }) {
  const calls = { status: 0, history: 0, onStatus: 0, onHistory: 0, offStatus: 0, offHistory: 0 };
  const timers = { intervals: 0, ms: 0, tick: null, cleared: 0 };
  const api = {
    getStatus: async () => { calls.status += 1; return status; },
    getHistory: async () => {
      calls.history += 1;
      return [
        { status: 'success', startTime: Date.now() }, { status: 'success', startTime: Date.now() },
        { status: 'failed', startTime: Date.now() }, { status: 'running', startTime: Date.now() },
      ];
    },
    onStatusChange: () => { calls.onStatus += 1; return () => { calls.offStatus += 1; }; },
    onHistoryChanged: () => { calls.onHistory += 1; return () => { calls.offHistory += 1; }; },
  };
  globalThis.setInterval = (fn, ms) => {
    timers.intervals += 1; timers.ms = ms; timers.tick = fn; return 7;
  };
  globalThis.clearInterval = () => { timers.cleared += 1; };
  globalThis.window = { electronAPI: api };
  return { api, calls, timers };
}

async function renderWithEffects(component, props) {
  const runner = makeRunner();
  globalThis.__metricsRunner = runner;
  runner.render(component, props);
  const cleanup = runner.flush();
  await new Promise((done) => setImmediate(done));
  return { element: runner.render(component, props), cleanup, runner };
}

let cases = 0;
async function check(name, fn) {
  cases += 1;
  await fn();
  console.log(`  ✓ ${name}`);
}

async function main() {
  assert.equal(typeof modeSwitch, 'function', 'ModeSwitch 默认导出必须是函数');
  assert.equal(typeof metrics, 'function', 'ExecutorMetrics 默认导出必须是函数');

  await check('ModeSwitch：展开式胶囊选中态 / aria / title / 文案齐备', async () => {
    const { element } = await renderWithEffects(modeSwitch, {
      mode: 'workbench', onSelect() {}, compact: false,
    });
    const group = byTestId(element, 'mode-switch')[0];
    assert.equal(group.props.role, 'group');
    assert.equal(group.props['aria-label'], T('modeSwitch.label'));
    const wb = byTestId(element, 'mode-switch-workbench')[0];
    const ex = byTestId(element, 'mode-switch-executor')[0];
    assert.equal(wb.props['aria-pressed'], true);
    assert.equal(ex.props['aria-pressed'], false);
    assert.equal(wb.props['data-expanded'], 'true', '选中胶囊展开文字、无需 title');
    assert.equal(ex.props.title, T('modeSwitch.executor'), '未选中图标钮 title 给全名');
    assert.equal(ex.props['aria-label'], T('modeSwitch.executor'));
    assert.ok(textOf(element).includes(T('modeSwitch.workbench')));
  });

  await check('ModeSwitch：ArrowLeft/ArrowRight 切换', async () => {
    const selected = [];
    const { element, runner } = await renderWithEffects(modeSwitch, {
      mode: 'workbench', onSelect: (next) => selected.push(next),
    });
    const group = byTestId(element, 'mode-switch')[0];
    let prevented = false;
    group.props.onKeyDown({ key: 'ArrowRight', preventDefault() { prevented = true; } });
    assert.deepEqual(selected, ['employee']);
    assert.equal(prevented, true);
    // 受控组件：父级更新 mode 后再验反向键，不假设组件内部自更新。
    const nextElement = runner.render(modeSwitch, {
      mode: 'employee', onSelect: (next) => selected.push(next),
    });
    const nextGroup = byTestId(nextElement, 'mode-switch')[0];
    nextGroup.props.onKeyDown({ key: 'ArrowLeft', preventDefault() {} });
    assert.deepEqual(selected, ['employee', 'workbench']);
    const finalElement = runner.render(modeSwitch, {
      mode: 'workbench', onSelect: (next) => selected.push(next),
    });
    assert.equal(byTestId(finalElement, 'mode-switch-workbench')[0].props['aria-pressed'], true);
    assert.equal(byTestId(finalElement, 'mode-switch-workbench')[0].props['data-expanded'], 'true', '选中胶囊展开文字');
    assert.equal(byTestId(finalElement, 'mode-switch-executor')[0].props.title, T('modeSwitch.executor'), '未选中图标钮以 title/tooltip 给全名');
    byTestId(finalElement, 'mode-switch-executor')[0].props.onClick();
    assert.deepEqual(selected, ['employee', 'workbench', 'executor']);
  });

  await check('ModeSwitch：Tab 到未选中按钮后，方向键从焦点而非当前模式出发', async () => {
    const selected = [];
    const { element } = await renderWithEffects(modeSwitch, {
      mode: 'executor', onSelect: (next) => selected.push(next),
    });
    const focusedButton = { focus() {} };
    byTestId(element, 'mode-switch-workbench')[0].props.ref(focusedButton);
    const group = byTestId(element, 'mode-switch')[0];
    group.props.onKeyDown({ key: 'ArrowRight', target: focusedButton, preventDefault() {} });
    assert.deepEqual(selected, ['employee']);
  });

  await check('ModeSwitch：折叠 compact 为单图标按钮，点击直接切到目标模式', async () => {
    const selected = [];
    const { element, runner } = await renderWithEffects(modeSwitch, {
      mode: 'executor', onSelect: (next) => selected.push(next), compact: true,
    });
    assert.equal(byTestId(element, 'mode-switch-indicator').length, 0, '折叠态不再渲染双段滑动指示器');
    assert.equal(byTestId(element, 'mode-switch-executor').length, 0, '折叠态不保留当前模式的按钮');
    const target = byTestId(element, 'mode-switch-workbench')[0];
    assert.equal(target.props['aria-label'], T('modeSwitch.switchToWorkbench'));
    assert.equal(target.props.title, T('modeSwitch.switchToWorkbench'));
    assert.ok(!textOf(element).includes(T('modeSwitch.workbench')), '折叠态不应出现文字标签');
    target.props.onClick();
    assert.deepEqual(selected, ['workbench']);

    const reverse = runner.render(modeSwitch, {
      mode: 'workbench', onSelect: (next) => selected.push(next), compact: true,
    });
    byTestId(reverse, 'mode-switch-employee')[0].props.onClick();
    assert.deepEqual(selected, ['workbench', 'employee']);
  });

  await check('ExecutorMetrics：缺桥显示 — / 不发 IPC / 不起定时器 / 降级 title', async () => {
    globalThis.window = { electronAPI: { getStatus: 'bad', getHistory: 42, onStatusChange: null } };
    globalThis.setInterval = () => { throw new Error('缺桥不应注册定时器'); };
    const opened = [];
    const { element } = await renderWithEffects(metrics, {
      onOpenExecutor: () => opened.push(1),
    });
    const btn = byTestId(element, 'executor-metrics')[0];
    assert.ok(btn.props.title.includes(T('executorMetrics.bridgeMissing')));
    assert.ok(btn.props['aria-label'].includes(T('executorMetrics.bridgeMissing')));
    assert.ok(textOf(element).includes('—'));
    btn.props.onClick();
    assert.deepEqual(opened, [1]);
  });

  await check('ExecutorMetrics：有桥读数 / 10s 轮询 / 订阅清理 / 整行点击', async () => {
    const { calls, timers } = fakeBridge();
    const opened = [];
    const { element, cleanup } = await renderWithEffects(metrics, {
      onOpenExecutor: () => opened.push(1),
    });
    assert.equal(calls.status, 1);
    assert.equal(calls.history, 1);
    assert.equal(calls.onStatus, 1);
    assert.equal(calls.onHistory, 1);
    assert.equal(timers.intervals, 1);
    assert.equal(timers.ms, 10_000);
    const btn = byTestId(element, 'executor-metrics')[0];
    assert.ok(btn.props.title.includes('executorMetrics.detail'));
    assert.ok(btn.props.title.includes('4|2|1|1'), btn.props.title);
    for (const [id, value] of [
      ['executor-metrics-success', '2'],
      ['executor-metrics-failed', '1'],
      ['executor-metrics-running', '1'],
    ]) assert.ok(textOf(byTestId(element, id)[0]).endsWith(value), `${id} 应为 ${value}`);
    const dot = byTestId(element, 'status-dot')[0];
    assert.equal(dot.props['data-tone'], 'success');
    timers.tick();
    assert.equal(calls.status, 2);
    assert.equal(calls.history, 2);
    btn.props.onClick();
    assert.deepEqual(opened, [1]);
    cleanup();
    assert.equal(calls.offStatus, 1);
    assert.equal(calls.offHistory, 1);
    assert.equal(timers.cleared, 1);
  });
  await check('ShellSidebar：状态监控页只展示执行器摘要，展开和折叠均不抢焦点', async () => {
    for (const collapsed of [false, true]) {
      fakeBridge();
      const props = metricsPropsOn('status', collapsed, () => assert.fail('不应导航'));
      const { element, cleanup } = await renderWithEffects(metrics, props);
      const summary = byTestId(element, 'executor-metrics')[0];
      assert.equal(summary.type, 'div');
      assert.equal(summary.props.role, 'group');
      for (const prop of ['tabIndex', 'onClick', 'aria-live']) assert.equal(summary.props[prop], undefined);
      assert.doesNotMatch(summary.props.className, /cursor-pointer|hover:/);
      assert.equal(summary.props['aria-label'], `${T('executorMetrics.state.online')} · ${T('executorMetrics.detail', 4, 2, 1, 1)}`);
      assert.equal(summary.props.title, summary.props['aria-label']);
      assert.equal(byTestId(element, 'status-dot')[0].props['data-tone'], 'success');
      assert.equal(byTestId(element, 'executor-metrics-success').length, collapsed ? 0 : 1);
      cleanup();
    }
  });

  await check('ShellSidebar：其他执行器分区仍可通过展开或折叠按钮返回状态监控', async () => {
    for (const collapsed of [false, true]) {
      fakeBridge();
      const selected = [];
      const props = metricsPropsOn('logs', collapsed, (tab) => selected.push(tab));
      const { element, cleanup } = await renderWithEffects(metrics, props);
      const button = byTestId(element, 'executor-metrics')[0];
      assert.equal(button.type, 'button');
      assert.equal(button.props.type, 'button');
      button.props.onClick();
      assert.deepEqual(selected, ['status']);
      cleanup();
    }
  });


  await check('ExecutorMetrics：启动中=琥珀且脉冲，停止=灰', async () => {
    const first = fakeBridge({ status: 'pending', running: true });
    const starting = await renderWithEffects(metrics, { onOpenExecutor() {} });
    const dot = byTestId(starting.element, 'status-dot')[0];
    assert.equal(dot.props['data-tone'], 'warning');
    assert.equal(dot.props['data-pulse'], 'true');
    assert.ok(textOf(starting.element).includes(T('executorMetrics.state.starting')));
    starting.cleanup();

    fakeBridge({ status: 'stopped', running: false });
    const stopped = await renderWithEffects(metrics, { onOpenExecutor() {} });
    assert.equal(byTestId(stopped.element, 'status-dot')[0].props['data-tone'], 'neutral');
    assert.ok(textOf(stopped.element).includes(T('executorMetrics.state.stopped')));
    stopped.cleanup();
    assert.ok(first.calls.status > 0);
  });

  await check('ExecutorMetrics：只读接口部分缺失时逐项守卫，不发缺失的 IPC', async () => {
    const calls = { status: 0 };
    globalThis.window = {
      electronAPI: {
        getStatus: async () => { calls.status += 1; return { status: 'offline' }; },
        getHistory: 42,
        onStatusChange: null,
        onHistoryChanged: null,
      },
    };
    globalThis.setInterval = () => 9;
    globalThis.clearInterval = () => {};
    const { element, cleanup } = await renderWithEffects(metrics, { onOpenExecutor() {} });
    assert.equal(calls.status, 1);
    assert.ok(textOf(element).includes('—'), '缺 getHistory 时读数为 —');
    assert.ok(byTestId(element, 'executor-metrics')[0].props.title.includes('executorMetrics.unavailable'));
    cleanup();
  });

  await check('ExecutorMetrics：折叠态只显示状态颜色图标，读数字与文字全隐', async () => {
    const { calls } = fakeBridge({ status: 'online', running: true });
    const opened = [];
    const { element, cleanup } = await renderWithEffects(metrics, {
      onOpenExecutor: () => opened.push(1),
      collapsed: true,
    });
    const btn = byTestId(element, 'executor-metrics')[0];
    assert.equal(btn.props['data-collapsed'], 'true');
    assert.equal(byTestId(element, 'status-dot').length, 1);
    assert.equal(byTestId(element, 'status-dot')[0].props['data-tone'], 'success');
    assert.equal(textOf(element), '', '折叠态不显示「执行器状态 / 在线 / 3 / 1 / 0」任何文字');
    assert.equal(byTestId(element, 'executor-metrics-success').length, 0);
    assert.equal(byTestId(element, 'executor-metrics-failed').length, 0);
    assert.equal(byTestId(element, 'executor-metrics-running').length, 0);
    assert.ok(btn.props['aria-label'].includes('online'));
    btn.props.onClick();
    assert.deepEqual(opened, [1]);
    assert.ok(calls.status >= 1);
    cleanup();
  });

  console.log(`mode widgets selftest：${cases}/${cases} 通过`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
