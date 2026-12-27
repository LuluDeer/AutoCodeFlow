/**
 * R22 有会话终端（TerminalSessionPane）本地输出搜索自检。
 *
 * 覆盖：纯函数（命中/回环/无命中）、安全切片、源码接线、hook-runner 行为
 * （打开/关闭、计数、next/prev 回环、切 tab 隔离、无命中、Esc 焦点回 textarea、
 * Ctrl/Cmd+F 拦截、命中滚动与无 API 兜底、不新开 IPC）。
 * 运行：node src/renderer/local-agent/terminal-session-search.selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = resolve(fileURLToPath(new URL('.', import.meta.url)));
const ts = (await import('typescript')).default;
const React = (await import('react')).default ?? (await import('react'));
let checks = 0;
const ok = (value, msg) => { checks += 1; assert.ok(value, msg); };
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };
const tick = () => new Promise((done) => setImmediate(done));

function loadTs(file, deps = {}) {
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
    throw new Error(`terminal-session-search selftest: 未注入依赖 ${spec}（${file}）`);
  });
  return mod.exports;
}

// 与 terminal.selftest.mjs 同款 hook runner，额外支持 useMemo（命中结果派生）。
function makeRunner() {
  const state = new Map(); const effects = new Map(); const callbacks = new Map(); const memo = new Map(); const pending = [];
  let cursor = 0;
  const changed = (prev, deps) => !prev || !deps || !prev.deps || deps.length !== prev.deps.length
    || deps.some((d, j) => !Object.is(d, prev.deps[j]));
  const hooks = {
    useState(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, typeof init === 'function' ? init() : init);
      return [state.get(i), (v) => { state.set(i, typeof v === 'function' ? v(state.get(i)) : v); }];
    },
    useEffect(fn, deps) {
      const i = cursor++; const prev = effects.get(i);
      if (changed(prev, deps)) { effects.set(i, { deps }); pending.push(fn); }
    },
    useRef(init) { const i = cursor++; if (!state.has(i)) state.set(i, { current: init }); return state.get(i); },
    useCallback(fn, deps) {
      const i = cursor++; const prev = callbacks.get(i);
      if (changed(prev, deps)) callbacks.set(i, { deps, fn });
      return callbacks.get(i).fn;
    },
    useMemo(factory, deps) {
      const i = cursor++; const prev = memo.get(i);
      if (changed(prev, deps)) memo.set(i, { deps, value: factory() });
      return memo.get(i).value;
    },
  };
  return {
    hooks,
    render(fn, props) { cursor = 0; return fn(props); },
    flush() {
      const offs = [];
      for (const fn of pending.splice(0)) { const off = fn(); if (typeof off === 'function') offs.push(off); }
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
  if (node.props?.children !== undefined) walk(node.props.children, out);
  return out;
}
// hook runner 不提交 React 树：把无 hook 的函数组件（搜索条 / ui 替身）就地展开，
// 才能对 data-testid / ref / onClick 做断言；refs 与回调的对象身份保持不变。
function resolveTree(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return node;
  if (Array.isArray(node)) return node.map(resolveTree);
  if (typeof node !== 'object') return node;
  if (typeof node.type === 'function' && node.props) return resolveTree(node.type(node.props));
  if (node.props && Object.prototype.hasOwnProperty.call(node.props, 'children')) {
    return { ...node, props: { ...node.props, children: resolveTree(node.props.children) } };
  }
  return node;
}
const byTestId = (node, id) => walk(node).find((el) => el.props?.['data-testid'] === id);
const allByTestId = (node, id) => walk(node).filter((el) => el.props?.['data-testid'] === id);
const textOf = (node) => walk(node).filter((n) => typeof n === 'string' || typeof n === 'number').map(String).join('');
const countText = (tree) => textOf(byTestId(tree, 'wb-terminal-search-count'));

function keyEvent(key, flags = {}) {
  return {
    key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    nativeEvent: { isComposing: false },
    prevented: false, stopped: false,
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; },
    ...flags,
  };
}
function fakeFocus() {
  return { focusCalls: 0, selectCalls: 0, focus() { this.focusCalls += 1; }, select() { this.selectCalls += 1; } };
}
function makeBridge() {
  const calls = { create: [], write: [], kill: [], subs: 0, unsubs: 0 };
  const emitters = [];
  const bridge = {
    createTerminalSession: async (input) => { calls.create.push(input); return { ok: true, sessionId: input.sessionId }; },
    writeTerminal: async (id, data) => { calls.write.push([id, data]); return { ok: true }; },
    resizeTerminal: async () => ({ ok: true }),
    killTerminal: async (id) => { calls.kill.push(id); return { ok: true }; },
    onTerminalData: (cb) => {
      calls.subs += 1; emitters.push(cb);
      return () => {
        calls.unsubs += 1;
        const at = emitters.indexOf(cb);
        if (at >= 0) emitters.splice(at, 1);
      };
    },
  };
  const emitTo = (sessionId, data) => { for (const cb of [...emitters]) cb({ sessionId, data }); };
  return { bridge, calls, emitTo };
}

const iconStub = new Proxy({}, { get: (_, key) => (typeof key === 'string' ? () => null : undefined) });
const uiStub = {
  cn: (...p) => p.flat(Infinity).filter(Boolean).join(' '),
  IconButton: (p) => React.createElement('button', p, p.children),
  Button: (p) => React.createElement('button', p, p.children),
  Badge: (p) => React.createElement('span', p, p.children),
  Input: (p) => React.createElement('input', p),
};
const registryMod = loadTs(resolve(here, 'terminalSessionRegistry.ts'), { './terminal-texts': {} });
const textMod = loadTs(resolve(here, 'terminal-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh', getRendererLocale: () => 'zh' },
});
const idMod = loadTs(resolve(here, 'terminal-session-id.ts'));
const searchMod = loadTs(resolve(here, 'terminal-search.ts'));
// R23：TerminalSessionPane 新增终端字号偏好依赖（loadTs 对未注入 spec 一律抛错）。
const preferencesMod = loadTs(resolve(here, 'terminal-preferences.ts'));
// R29：TerminalSessionPane 新增终端剪贴板纯函数依赖（loadTs 对未注入 spec 一律抛错）。
const clipboardMod = loadTs(resolve(here, 'terminal-clipboard.ts'));
const searchTextMod = loadTs(resolve(here, 'terminal-search-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh', getRendererLocale: () => 'zh' },
});
async function main() {
  const runner = makeRunner();
  globalThis.__sessionSearchRunner = runner;
  const reactStub = {
    __esModule: true, default: React, createElement: React.createElement,
    useState: (...a) => globalThis.__sessionSearchRunner.hooks.useState(...a),
    useEffect: (...a) => globalThis.__sessionSearchRunner.hooks.useEffect(...a),
    useRef: (...a) => globalThis.__sessionSearchRunner.hooks.useRef(...a),
    useCallback: (...a) => globalThis.__sessionSearchRunner.hooks.useCallback(...a),
    useMemo: (...a) => globalThis.__sessionSearchRunner.hooks.useMemo(...a),
  };
  const searchBarMod = loadTs(resolve(here, 'components', 'TerminalSessionSearchBar.tsx'), {
    react: reactStub,
    'lucide-react': iconStub,
    '../../ui': uiStub,
    '../terminal-search': searchMod,
    '../terminal-search-texts': searchTextMod,
  });
  // ① 纯逻辑：命中计数与首尾回环（复用 terminal-search.ts 共享口径）。
  {
    const lines = ['alpha ERROR one', 'ok', 'error two', 'warning', 'Error three'];
    const result = searchMod.findTerminalMatches(lines.map((text) => ({ text })), 'error');
    eq(result.indices, [0, 2, 4], 'TerminalScrollLine 对象行按行号升序命中');
    eq(result.count, 3, '命中计数为 3');
    eq(searchMod.nextTerminalMatch(result.current, result.count), 1, 'next 到下一条');
    eq(searchMod.prevTerminalMatch(0, result.count), 2, 'prev 首位回环末位');
    eq(searchMod.nextTerminalMatch(2, result.count), 0, 'next 末位回环首位');
    eq(searchMod.findTerminalMatches(lines, 'zzz').count, 0, '无命中 count=0');
    eq(searchMod.nextTerminalMatch(0, 0), -1, '无命中 next=-1');
  }

  // ② 安全切片：连续空白折叠、字面量 query、无损还原、无 query 不高亮。
  {
    const { sliceTerminalSearchSegments: slice } = searchBarMod;
    const text = 'prefix Foo    BAR suffix';
    const segments = slice(text, ' foo   bar ');
    eq(segments.map((s) => s.match), [false, true, false], '按命中切成普通/命中/普通三段');
    eq(segments[1].text, 'Foo    BAR', '命中片段保留原文中的连续空白');
    eq(segments.map((s) => s.text).join(''), text, '切片拼回原文无损');
    eq(slice('[error] x', '[error]').filter((s) => s.match).map((s) => s.text), ['[error]'], 'query 正则元字符按字面量');
    eq(slice('abc', '   '), [{ text: 'abc', match: false }], '纯空白 query 不切片');
    eq(slice('abc', 'zzz'), [{ text: 'abc', match: false }], '无命中不切片');
  }

  // ③ 源码接线：testid / 快捷键 / 当前命中 / 滚动兜底 / 不 innerHTML / 不新开 IPC。
  {
    const pane = readFileSync(resolve(here, 'components', 'TerminalSessionPane.tsx'), 'utf8');
    const bar = readFileSync(resolve(here, 'components', 'TerminalSessionSearchBar.tsx'), 'utf8');
    for (const id of [
      'wb-terminal-search-toggle', 'wb-terminal-search-input', 'wb-terminal-search-count',
      'wb-terminal-search-prev', 'wb-terminal-search-next', 'wb-terminal-search-empty',
      'wb-terminal-search-bar', 'wb-terminal-match',
    ]) {
      ok(pane.includes(id) || bar.includes(id), `搜索接线 data-testid: ${id}`);
    }
    ok(bar.includes('useMemo('), '命中结果 useMemo 派生');
    ok(bar.includes('findTerminalMatches(lines, activeSearch.query, activeSearch.cursor)'), '只搜当前 tab 的 lines');
    ok(bar.includes('searchByTab[tabId]'), '搜索状态按 tab 索引');
    ok(/data-current=\{isCurrent \? 'true' : undefined\}/.test(bar), '当前命中行有 data-current');
    ok(bar.includes("node.scrollIntoView({ block: 'center' })"), 'next/prev 滚到可视区');
    ok(bar.includes('container.scrollTop = Math.max('), '无 scrollIntoView 时 scrollTop 兜底');
    ok(pane.includes('useTerminalSessionSearch({'), 'Pane 接线搜索 hook');
    ok(pane.includes('<TerminalSessionOutputLines'), 'Pane 接线安全切片行渲染');
    ok(!pane.includes('innerHTML') && !pane.includes('dangerouslySetInnerHTML'), '高亮不得走 innerHTML');
    ok(bar.includes('sliceTerminalSearchSegments(line.text, query)'), '安全切片渲染');
    ok(bar.includes("event.key.toLowerCase() === 'f'"), 'Ctrl/Cmd+F 判键');
    ok(bar.includes("event.key === 'Escape'"), 'Escape 关闭搜索');
    ok(bar.includes('event.shiftKey ? -1 : 1'), 'Enter 下一条 / Shift+Enter 上一条');
    ok(bar.includes('event.nativeEvent?.isComposing'), 'IME 组合态不劫持 Enter');
    ok(pane.includes('onKeyDown={handlePaneKeyDown}'), '快捷键挂在 pane 自身（非全局 listener）');
    ok(!pane.includes("document.addEventListener('keydown'") && !pane.includes("window.addEventListener('keydown'"), '不注册全局 keydown');
    const searchHandlers = bar.slice(bar.indexOf('const openSearch'), bar.indexOf('function terminalSessionLineText'));
    ok(!/readBridge\(|writeTerminal\(|createTerminalSession\(/.test(searchHandlers), '搜索处理路径不发 IPC');
    ok(bar.includes('terminalSearchT(') && bar.includes('title={'), '文案走 zh/en 词表且带 title');
    const zh = searchTextMod.TERMINAL_SEARCH_ZH;
    eq(Object.keys(zh).sort(), Object.keys(searchTextMod.TERMINAL_SEARCH_EN).sort(), 'zh/en 键集合一致（含无命中文案）');
    eq(searchTextMod.terminalSearchTForLocale('zh', 'terminalSearch.noMatches'), '无匹配', 'zh 无命中文案');
    eq(searchTextMod.terminalSearchTForLocale('en', 'terminalSearch.noMatches'), 'No matches', 'en 无命中文案');
  }

  // ④ 组件行为：打开/关闭、计数、回环、tab 隔离、无命中、焦点、滚动、IPC。
  const Pane = loadTs(resolve(here, 'components', 'TerminalSessionPane.tsx'), {
    react: reactStub,
    'lucide-react': iconStub,
    '../../ui': uiStub,
    '../terminalSessionRegistry': registryMod,
    '../terminal-texts': textMod,
    '../terminal-session-id': idMod,
    '../terminal-search': searchMod,
    '../terminal-preferences': preferencesMod,
    '../terminal-clipboard': clipboardMod,
    './TerminalSessionSearchBar': searchBarMod,
    './TerminalSendToAgentBar': { TerminalSendToAgentBar: () => null },
    './TerminalBlockTimelineRail': { TerminalBlockTimelineRail: () => null },
  }).default;

  const { bridge, calls, emitTo } = makeBridge();
  globalThis.window = { electronAPI: bridge };
  const registry = registryMod.createTerminalSessionRegistry();
  const props = { sessionId: 'base-1', workspaceRoot: '/ws', active: true, onClose() {}, registry };
  let tree = resolveTree(runner.render(Pane, props));
  const cleanups = [runner.flush()];
  await tick();
  tree = resolveTree(runner.render(Pane, props));
  cleanups.push(runner.flush());
  const renderNoFlush = () => { tree = resolveTree(runner.render(Pane, props)); return tree; };
  const render = () => { const result = renderNoFlush(); cleanups.push(runner.flush()); return result; };
  const press = (target, key, flags = {}) => {
    const event = keyEvent(key, flags);
    byTestId(tree, target).props.onKeyDown(event);
    return event;
  };
  const pressSearch = (key, flags = {}) => press('wb-terminal-search-input', key, flags);

  emitTo('base-1', 'alpha ERROR one\nerror two\nbeta\nError three\n');
  render();
  ok(!byTestId(tree, 'wb-terminal-search-input'), '默认不显示搜索框');
  const toggle = byTestId(tree, 'wb-terminal-search-toggle');
  ok(toggle?.props.label && toggle.props.title, '开关按钮有 aria-label 来源与 title');
  const writeBefore = calls.write.length;
  const createBefore = calls.create.length;

  // Ctrl+F（textarea 内）：拦截浏览器默认查找并打开搜索。
  const ctrlF = press('wb-terminal-input', 'f', { ctrlKey: true });
  ok(ctrlF.prevented && ctrlF.stopped, 'Ctrl+F preventDefault 且 stopPropagation');
  renderNoFlush();
  const input = byTestId(tree, 'wb-terminal-search-input');
  ok(input, 'Ctrl+F 打开搜索框');
  const focusInput = fakeFocus();
  input.props.ref.current = focusInput; // React 提交阶段先挂 ref，再跑 effect
  cleanups.push(runner.flush());
  ok(focusInput.focusCalls > 0, '打开后聚焦搜索输入框');
  eq(countText(tree), '0 / 0', '空 query 计数 0 / 0');

  // 计数 / 高亮 / 当前命中。
  byTestId(tree, 'wb-terminal-search-input').props.onChange({ target: { value: 'error' } });
  render();
  eq(countText(tree), '1 / 3', '输入 query 后计数 1 / 3');
  const matches = allByTestId(tree, 'wb-terminal-match');
  eq(matches.length, 3, '三行命中均带 wb-terminal-match');
  eq(matches.filter((el) => el.props['data-current'] === 'true').length, 1, '只有一条当前命中');
  ok(textOf(matches.find((el) => el.props['data-current'] === 'true')).includes('alpha ERROR one'), '当前命中指向第一条');
  ok(walk(tree).some((node) => node.type === 'mark'), '命中片段用 <mark> 文本节点高亮');
  eq(byTestId(tree, 'wb-terminal-search-count').props['aria-live'], 'polite', '计数播报 aria-live');

  // Enter / Shift+Enter / 按钮：首尾回环。
  ok(pressSearch('Enter').prevented, 'Enter preventDefault');
  render();
  eq(countText(tree), '2 / 3', 'Enter 下一条');
  pressSearch('Enter', { shiftKey: true });
  render();
  eq(countText(tree), '1 / 3', 'Shift+Enter 上一条');
  pressSearch('Enter', { shiftKey: true });
  render();
  eq(countText(tree), '3 / 3', '首位 prev 回环末位');
  byTestId(tree, 'wb-terminal-search-next').props.onClick();
  render();
  eq(countText(tree), '1 / 3', '末位 next 回环首位');
  byTestId(tree, 'wb-terminal-search-prev').props.onClick();
  render();
  eq(countText(tree), '3 / 3', '按钮 prev 同样回环');
  byTestId(tree, 'wb-terminal-search-next').props.onClick();
  render();
  const ime = pressSearch('Enter', { nativeEvent: { isComposing: true } });
  render();
  eq(countText(tree), '1 / 3', 'IME 组合态 Enter 不推进');
  ok(!ime.prevented, 'IME 组合态不劫持 Enter');

  // 无命中：稳定文案 + 计数 + 禁用按钮 + 不崩。
  byTestId(tree, 'wb-terminal-search-input').props.onChange({ target: { value: 'zzz' } });
  render();
  eq(countText(tree), '0 / 0', '无命中计数 0 / 0');
  eq(textOf(byTestId(tree, 'wb-terminal-search-empty')), '无匹配', '无命中稳定文案');
  eq(byTestId(tree, 'wb-terminal-search-next').props.disabled, true, '无命中 next 禁用');
  eq(byTestId(tree, 'wb-terminal-search-prev').props.disabled, true, '无命中 prev 禁用');
  pressSearch('Enter');
  render();
  eq(countText(tree), '0 / 0', '无命中 Enter 不推进也不崩');

  // 恢复命中 + 命中滚动 + 无 API 兜底。
  byTestId(tree, 'wb-terminal-search-input').props.onChange({ target: { value: 'error' } });
  render();
  const scrollCalls = [];
  allByTestId(tree, 'wb-terminal-match').forEach((el, index) => {
    el.props.ref({ offsetTop: 100 + index * 40, scrollIntoView(opts) { scrollCalls.push([index, opts]); } });
  });
  pressSearch('Enter');
  render();
  eq(scrollCalls.length, 1, 'next 后滚动一次');
  eq(scrollCalls[0][1], { block: 'center' }, 'scrollIntoView 居中当前命中');
  const output = byTestId(tree, 'wb-terminal-output');
  const container = { scrollTop: 0, scrollHeight: 1000, clientHeight: 200 };
  output.props.ref.current = container;
  const matchEls = allByTestId(tree, 'wb-terminal-match');
  matchEls[2].props.ref(null);
  matchEls[2].props.ref({ offsetTop: 500 }); // 无 scrollIntoView 的宿主
  pressSearch('Enter');
  render();
  eq(container.scrollTop, 400, '无 scrollIntoView 时按 offsetTop 手工滚动');

  // 新建 tab：搜索状态独立；Cmd+F 从 pane 自身打开。
  allByTestId(tree, 'wb-terminal-tab-new')[0].props.onClick();
  render();
  await tick();
  render();
  ok(!byTestId(tree, 'wb-terminal-search-input'), '新 tab 搜索状态默认关闭，不串台');
  emitTo('base-1::tab::2', 'error in tab2\nsomething\nerror again tab2\n');
  render();
  const cmdF = press('wb-terminal-session', 'f', { metaKey: true });
  ok(cmdF.prevented && cmdF.stopped, 'Cmd+F 从 pane 内打开并拦截');
  render();
  byTestId(tree, 'wb-terminal-search-input').props.onChange({ target: { value: 'error' } });
  render();
  eq(countText(tree), '1 / 2', 'tab2 自己的命中计数');
  pressSearch('Enter');
  render();
  eq(countText(tree), '2 / 2', 'tab2 游标独立推进');
  const selectTab = (id) => allByTestId(tree, 'wb-terminal-tab').find((el) => el.props['data-tab-id'] === id).props.onClick();
  selectTab('base-1');
  render();
  eq(countText(tree), '3 / 3', '切回 base tab 恢复自己的 query/current');
  eq(byTestId(tree, 'wb-terminal-search-input').props.value, 'error', '切 tab 保留 query');
  selectTab('base-1::tab::2');
  render();
  eq(countText(tree), '2 / 2', '再切回 tab2 恢复自己的游标');
  emitTo('base-1::tab::2', 'error third tab2\n');
  render();
  eq(countText(tree), '2 / 3', '新输出到达后 useMemo 派生计数更新');

  // Esc 关闭并归还焦点；按钮重开保留本 tab 状态；组合键不误开。
  const textarea = fakeFocus();
  byTestId(tree, 'wb-terminal-input').props.ref.current = textarea;
  const esc = pressSearch('Escape');
  ok(esc.prevented && esc.stopped, 'Escape 拦截并关闭搜索');
  render();
  ok(!byTestId(tree, 'wb-terminal-search-input'), 'Escape 后搜索框关闭');
  ok(textarea.focusCalls >= 1, 'Escape 后焦点回到 textarea');
  byTestId(tree, 'wb-terminal-search-toggle').props.onClick();
  render();
  ok(byTestId(tree, 'wb-terminal-search-input'), '开关按钮可重新打开搜索');
  eq(countText(tree), '2 / 3', '重开保留本 tab 的 query/current');
  pressSearch('Escape');
  render();
  const badShortcut = press('wb-terminal-input', 'f', { ctrlKey: true, shiftKey: true });
  render();
  ok(!badShortcut.prevented, 'Ctrl+Shift+F 不被误判为搜索快捷键');
  ok(!byTestId(tree, 'wb-terminal-search-input'), 'Ctrl+Shift+F 不打开搜索');

  // 搜索全过程不新开 IPC；清屏后搜索仍可用且不崩。
  eq(calls.create.length, createBefore + 1, '搜索过程只创建过首个 tab 的会话');
  eq(calls.write.length, writeBefore, '搜索不写 PTY');
  eq(calls.kill.length, 0, '搜索不杀会话');
  byTestId(tree, 'wb-terminal-search-toggle').props.onClick();
  render();
  byTestId(tree, 'wb-terminal-clear').props.onClick();
  render();
  eq(countText(tree), '0 / 0', '清屏后本 tab 命中归零');
  eq(textOf(byTestId(tree, 'wb-terminal-search-empty')), '无匹配', '清屏后仍显示稳定文案');
  cleanups.forEach((fn) => fn());
}

await main();
console.log(`ok - ${checks} checks · terminal-session-search selftest passed`);
