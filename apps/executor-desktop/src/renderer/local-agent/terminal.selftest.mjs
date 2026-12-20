/**
 * S5/R5 终端底座自检：registry ensure/get/release/LRU、输入历史、缺桥降级、
 * 组件 Enter/↑↓/Ctrl+C/清屏/关闭、active=false 退订、卸载 detach 后保活；
 * R5 追加 tab id helper、新建/切换/关闭 tab 与数据/输入隔离。
 * 运行：node src/renderer/local-agent/terminal.selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = resolve(fileURLToPath(new URL('.', import.meta.url)));
const ts = (await import('typescript')).default;
const React = (await import('react')).default ?? (await import('react'));

function loadTs(file, deps = {}) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    if (spec === 'lucide-react') return new Proxy({}, { get: (_, k) => (typeof k === 'string' ? () => null : undefined) });
    throw new Error(`terminal selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}
const registryMod = loadTs(resolve(here, 'terminalSessionRegistry.ts'), { './terminal-texts': {} });
const textMod = loadTs(resolve(here, 'terminal-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh', getRendererLocale: () => 'zh' },
});
const idMod = loadTs(resolve(here, 'terminal-session-id.ts'));

// ① registry：ensure / get / release / LRU / attach 保活
{
  const r = registryMod.createTerminalSessionRegistry();
  const k = (id) => registryMod.terminalSessionKey(id, '/ws');
  const a = r.ensure(k('a'));
  assert.equal(a.sessionId, 'a');
  assert.equal(a.workspaceRoot, '/ws');
  assert.equal(r.get(k('a')), a, 'ensure 后 get 同实例（保活）');
  assert.equal(r.get(k('none')), undefined, '未 ensure 不凭空创建');
  a.lines = [{ id: 'l-1', text: 'hello', kind: 'output' }];
  a.cwd = '/ws/sub'; a.history = ['ls'];
  assert.deepEqual(r.get(k('a')).lines, a.lines, 'scrollback 保活');
  assert.equal(r.get(k('a')).cwd, '/ws/sub', 'cwd 保活');
  const b = r.ensure(k('b'));
  r.ensure(k('c')); r.ensure(k('d'));
  r.get(k('b')); r.get(k('c')); r.get(k('d'));
  r.ensure(k('e'));
  assert.equal(r.get(k('a')), undefined, 'LRU 淘汰最久未用 a');
  assert.equal(r.get(k('b')), b, '近期用过的 b 保留');
  const r2 = registryMod.createTerminalSessionRegistry();
  const s = [1, 2, 3, 4].map((i) => r2.ensure(k(String(i))));
  s.forEach((x) => { x.attached = 1; });
  r2.ensure(k('5'));
  for (const x of s) assert.ok(r2.get(x.key), 'attach 中的会话不被淘汰');
  s.forEach((x) => { x.attached = 0; });
  r2.ensure(k('6'));
  assert.equal(r2.get(k('1')), undefined, 'detach 后淘汰最久未用');
  assert.ok(r2.get(k('6')), '新会话保活');
  const c = r2.ensure(k('c'));
  c.lines = [{ id: 'x', text: 'bye', kind: 'output' }];
  r2.release(k('c'));
  assert.equal(r2.get(k('c')), undefined, 'release 删除会话');
  console.log('ok - registry ensure/get/release + LRU 淘汰 + attach 保活');
}

// ② 历史纯函数：追加 / 导航
{
  let h = [];
  for (const cmd of ['  ls  ', '', 'pwd', 'pwd', 'echo hi']) h = registryMod.appendTerminalHistory(h, cmd);
  assert.deepEqual(h, ['ls', 'pwd', 'echo hi'], 'trim / 空串 / 连续重复去重');
  for (let i = 0; i < 60; i += 1) h = registryMod.appendTerminalHistory(h, `c${i}`);
  assert.equal(h.length, 50, '本地历史最多 50 条');
  assert.equal(h[0], 'c10', '溢出丢最旧');
  const nav = registryMod.navigateTerminalHistory;
  assert.deepEqual(nav(h, null, -1), { index: 49, text: 'c59' }, '↑ 起点取最新');
  assert.deepEqual(nav(h, null, 1), { index: null, text: null }, '↓ 起点不回绕');
  assert.deepEqual(nav(h, 0, -1), { index: 0, text: h[0] }, '↑ 到头保持');
  assert.deepEqual(nav(h, 49, 1), { index: null, text: null }, '↓ 到底回 null');
  assert.deepEqual(nav([], null, -1), { index: null, text: null });
  console.log('ok - 输入历史 50 条上限 / trim / 去重 / ↑↓ 边界');
}

// ③ 文案 zh/en 成对
{
  assert.deepEqual(Object.keys(textMod.TERMINAL_TEXTS_ZH).sort(), Object.keys(textMod.TERMINAL_TEXTS_EN).sort(), 'zh/en 键集一致');
  assert.ok(textMod.terminalT('terminal.bridge.missing').includes('需新版客户端'), '缺桥文案提示升级');
  assert.equal(textMod.createTerminalTexts('en')('terminal.title'), 'Terminal');
  assert.equal(textMod.createTerminalTexts('en')('terminal.tab.new'), 'New terminal tab');
  assert.equal(textMod.createTerminalTexts('en')('terminal.tab.close'), 'Close terminal tab');
  assert.ok(textMod.createTerminalTexts('zh')('terminal.tab.limit').includes('4'), '上限提示含数字');
  console.log('ok - terminal-texts zh/en 键集与缺桥文案');
}

// ③.5 R5 tab id helper：make/parse 与主进程格式一致，坏值 null
{
  const make = idMod.makeTabTerminalSessionId;
  const parse = idMod.parseTabTerminalSessionId;
  assert.equal(make('s1', 1), 's1', '第一 tab 保留原 sessionId');
  assert.equal(make('s1', 2), 's1::tab::2');
  assert.equal(make('s1', 4), 's1::tab::4');
  assert.equal(make('s1', 0), null, 'index 0 非法');
  assert.equal(make('s1', 5), null, 'index 5 非法');
  assert.equal(make('s1', 1.5), null, '非整数非法');
  assert.equal(make('', 2), null, '空 base 非法');
  assert.equal(make(null, 2), null, '非字符串 base 非法');
  assert.deepEqual(parse('s1'), { baseSessionId: 's1', index: 1 }, '无后缀归一为 index 1');
  assert.deepEqual(parse('s1::tab::3'), { baseSessionId: 's1', index: 3 });
  assert.deepEqual(parse('s1::tab::1'), { baseSessionId: 's1', index: 1 }, '显式 1 也可解析');
  for (const bad of ['', null, undefined, 's1::tab::0', 's1::tab::5', 's1::tab::x', '::tab::2', 's1::tab::', 's1::tab::2::tab::3', 'a/b', 'a'.repeat(129)]) {
    assert.equal(parse(bad), null, `坏值 ${String(bad)} 返回 null`);
  }
  console.log('ok - terminal tab id helper make/parse 边界');
}

// ④ 组件：hook runner + 最小 UI 替身
function makeRunner() {
  const state = new Map(); const effects = new Map(); const callbacks = new Map(); const pending = [];
  let cursor = 0;
  const hooks = {
    useState(init) { const i = cursor++; if (!state.has(i)) state.set(i, typeof init === 'function' ? init() : init); return [state.get(i), (v) => { state.set(i, typeof v === 'function' ? v(state.get(i)) : v); }]; },
    useEffect(fn, deps) {
      const i = cursor++; const prev = effects.get(i);
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      if (changed) { effects.set(i, { deps }); pending.push(fn); }
    },
    useRef(init) { const i = cursor++; if (!state.has(i)) state.set(i, { current: init }); return state.get(i); },
    useCallback(fn, deps) {
      const i = cursor++; const prev = callbacks.get(i);
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      if (changed) callbacks.set(i, { deps, fn });
      return callbacks.get(i).fn; // deps 不变则保持同一函数引用，贴近真实 React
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
  if (Array.isArray(node)) { for (const c of node) walk(c, out); return out; }
  if (typeof node === 'string' || typeof node === 'number') { out.push(node); return out; }
  if (typeof node !== 'object') return out;
  out.push(node);
  if (node.props?.children !== undefined) walk(node.props.children, out);
  return out;
}
const byTestId = (node, id) => walk(node).find((el) => el.props?.['data-testid'] === id);
const allByTestId = (node, id) => walk(node).filter((el) => el.props?.['data-testid'] === id);
const hasText = (node, text) => walk(node).some((n) => typeof n === 'string' && n.includes(text));
function makeBridge(overrides = {}) {
  const calls = { create: [], write: [], kill: [], subs: 0, unsubs: 0 };
  let emit = null;
  const bridge = {
    createTerminalSession: async (input) => { calls.create.push(input); return { ok: true, sessionId: 'live-1' }; },
    writeTerminal: async (id, data) => { calls.write.push([id, data]); return { ok: true }; },
    resizeTerminal: async () => ({ ok: true }),
    killTerminal: async (id) => { calls.kill.push(id); return { ok: true }; },
    onTerminalData: (cb) => { calls.subs += 1; emit = cb; return () => { calls.unsubs += 1; }; },
    ...overrides,
  };
  return { bridge, calls, emit: (p) => emit?.(p) };
}

async function main() {
  const reactStub = {
    __esModule: true, default: React, createElement: React.createElement,
    useState: (...a) => globalThis.__terminalRunner.hooks.useState(...a),
    useEffect: (...a) => globalThis.__terminalRunner.hooks.useEffect(...a),
    useRef: (...a) => globalThis.__terminalRunner.hooks.useRef(...a),
    useCallback: (...a) => globalThis.__terminalRunner.hooks.useCallback(...a),
  };
  const Pane = loadTs(resolve(here, 'components', 'TerminalSessionPane.tsx'), {
    react: reactStub,
    '../../ui': {
      cn: (...p) => p.flat(Infinity).filter(Boolean).join(' '),
      IconButton: (p) => React.createElement('button', p, p.children),
      Button: (p) => React.createElement('button', p, p.children),
    },
    '../terminalSessionRegistry': registryMod,
    '../terminal-texts': textMod,
    '../terminal-session-id': idMod,
  }).default;
  const tick = () => new Promise((done) => setImmediate(done));
  let closed = 0;
  const propsOf = (over = {}) => ({ sessionId: 's1', workspaceRoot: '/ws', active: true, onClose: () => { closed += 1; }, ...over });

  // 缺桥降级：不创建/不写/不崩
  {
    globalThis.window = { electronAPI: {} };
    const runner = makeRunner(); globalThis.__terminalRunner = runner;
    let tree = runner.render(Pane, { ...propsOf(), registry: registryMod.createTerminalSessionRegistry() });
    const off = runner.flush();
    tree = runner.render(Pane, { ...propsOf(), registry: registryMod.createTerminalSessionRegistry() });
    assert.ok(byTestId(tree, 'wb-terminal-bridge-missing'), '缺桥显示需新版客户端');
    assert.equal(byTestId(tree, 'wb-terminal-input').props.disabled, true, '缺桥禁用输入');
    off();
    console.log('ok - 缺桥降级：明确提示、不发 IPC、不崩');
  }

  // 正常桥：create / 数据事件 / Enter / ↑↓ / Ctrl+C / 清屏 / 退订 / close
  {
    const { bridge, calls, emit } = makeBridge();
    globalThis.window = { electronAPI: bridge };
    const runner = makeRunner(); globalThis.__terminalRunner = runner;
    const registry = registryMod.createTerminalSessionRegistry();
    const props = { ...propsOf(), registry };
    let tree = runner.render(Pane, props);
    let off = runner.flush();
    await tick();
    tree = runner.render(Pane, props);
    assert.deepEqual(calls.create, [{ sessionId: 's1', workspaceRoot: '/ws' }], 'create 参数正确');
    assert.equal(calls.subs, 1, 'active=true 挂数据订阅');
    assert.ok(!byTestId(tree, 'wb-terminal-bridge-missing'));
    emit({ sessionId: 'live-1', data: 'foo\nbar\n' });
    tree = runner.render(Pane, props);
    assert.ok(hasText(byTestId(tree, 'wb-terminal-output'), 'foo'), '数据行进入输出区');
    assert.ok(hasText(byTestId(tree, 'wb-terminal-output'), 'bar'));
    emit({ sessionId: 'other', data: 'SHOULD-NOT-APPEAR' });
    tree = runner.render(Pane, props);
    assert.ok(!hasText(byTestId(tree, 'wb-terminal-output'), 'SHOULD-NOT-APPEAR'), '别的 session 数据忽略');

    byTestId(tree, 'wb-terminal-input').props.onChange({ target: { value: '  echo hello  ' } });
    tree = runner.render(Pane, props);
    let stopped = false;
    byTestId(tree, 'wb-terminal-input').props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {}, stopPropagation() { stopped = true; } });
    await tick();
    assert.deepEqual(calls.write[0], ['live-1', 'echo hello\n'], 'Enter 发送 trim 后命令 + 换行');
    assert.equal(stopped, true, '按键 stopPropagation 不漏给 Composer');
    tree = runner.render(Pane, props);
    assert.ok(hasText(byTestId(tree, 'wb-terminal-output'), '$ echo hello'), '输入回显');
    byTestId(tree, 'wb-terminal-input').props.onKeyDown({ key: 'ArrowUp', preventDefault() {}, stopPropagation() {} });
    tree = runner.render(Pane, props);
    assert.equal(byTestId(tree, 'wb-terminal-input').props.value, 'echo hello', '↑ 恢复上一条');
    byTestId(tree, 'wb-terminal-input').props.onKeyDown({ key: 'ArrowDown', preventDefault() {}, stopPropagation() {} });
    tree = runner.render(Pane, props);
    assert.equal(byTestId(tree, 'wb-terminal-input').props.value, '', '↓ 回空草稿');
    byTestId(tree, 'wb-terminal-input').props.onKeyDown({ key: 'c', ctrlKey: true, preventDefault() {}, stopPropagation() {} });
    await tick();
    assert.deepEqual(calls.write[1], ['live-1', '\u0003'], 'Ctrl+C 发送中断字节');
    byTestId(tree, 'wb-terminal-clear').props.onClick();
    tree = runner.render(Pane, props);
    assert.ok(hasText(byTestId(tree, 'wb-terminal-output'), '暂无输出'), '清屏清空输出');

    off();
    const inactive = { ...props, active: false };
    tree = runner.render(Pane, inactive);
    const offInactive = runner.flush();
    await tick();
    assert.equal(calls.unsubs, 1, 'active 切换时退订');
    assert.equal(calls.subs, 1, 'active=false 不再订阅');
    emit({ sessionId: 'live-1', data: 'AFTER-INACTIVE' });
    tree = runner.render(Pane, inactive);
    assert.ok(!hasText(byTestId(tree, 'wb-terminal-output'), 'AFTER-INACTIVE'), '退订后不收数据');
    offInactive();

    const kept = registry.get(registryMod.terminalSessionKey('s1', '/ws'));
    assert.ok(kept, '卸载后 registry 仍保有会话');
    assert.equal(kept.attached, 0, '卸载只 detach');
    assert.deepEqual(kept.history, ['echo hello'], '历史保活');
    closed = 0;
    tree = runner.render(Pane, inactive);
    runner.flush();
    byTestId(tree, 'wb-terminal-close').props.onClick();
    assert.equal(closed, 1, 'close 调 onClose');
    assert.deepEqual(calls.kill, ['live-1'], 'close 杀掉 live session');
    assert.equal(registry.get(registryMod.terminalSessionKey('s1', '/ws')), undefined, 'close 后 release');
    console.log('ok - 桥接线 / 数据过滤 / Enter/↑↓/Ctrl+C / 清屏 / active=false 退订 / detach vs release');
  }

  // R5 tabs：新建 / 切换 / 关闭 + 数据 / 草稿 / 历史隔离
  {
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
    globalThis.window = { electronAPI: bridge };
    const runner = makeRunner(); globalThis.__terminalRunner = runner;
    const registry = registryMod.createTerminalSessionRegistry();
    const props = { ...propsOf(), sessionId: 'base-1', registry };
    closed = 0;

    let tree = runner.render(Pane, props);
    const cleanups = [runner.flush()];
    await tick();
    tree = runner.render(Pane, props);
    const tabEls = () => allByTestId(tree, 'wb-terminal-tab');
    const tabById = (id) => tabEls().find((el) => el.props['data-tab-id'] === id);
    assert.equal(tabEls().length, 1, '默认只有一个 tab');
    assert.equal(tabById('base-1').props['aria-selected'], true, '默认 tab 被选中');
    assert.deepEqual(calls.create, [{ sessionId: 'base-1', workspaceRoot: '/ws' }], '默认 tab 仍用原 sessionId 创建');

    allByTestId(tree, 'wb-terminal-tab-new')[0].props.onClick();
    tree = runner.render(Pane, props); // 先让状态更新进入 render，才会注册新 effect
    cleanups.push(runner.flush()); // tab 变化只重跑 tab 相关 effect；订阅保持不断开
    await tick();
    tree = runner.render(Pane, props);
    assert.equal(tabEls().length, 2, '新建后有两个 tab');
    assert.ok(tabById('base-1::tab::2'), '新 tab 使用 fullId');
    assert.equal(tabById('base-1::tab::2').props['aria-selected'], true, '新建后切到新 tab');
    assert.deepEqual(calls.create[1], { sessionId: 'base-1::tab::2', workspaceRoot: '/ws' }, '新 tab create 收到 fullId');

    emitTo('base-1', 'BASE-ONLY\n');
    emitTo('base-1::tab::2', 'TAB2-ONLY\n');
    tree = runner.render(Pane, props);
    cleanups.push(runner.flush());
    let output = byTestId(tree, 'wb-terminal-output');
    assert.ok(hasText(output, 'TAB2-ONLY') && !hasText(output, 'BASE-ONLY'), '活动 tab 只收自己的数据');

    tabById('base-1').props.onClick();
    tree = runner.render(Pane, props);
    cleanups.push(runner.flush());
    output = byTestId(tree, 'wb-terminal-output');
    assert.ok(hasText(output, 'BASE-ONLY') && !hasText(output, 'TAB2-ONLY'), '切回后恢复 scrollback 且不串台');

    byTestId(tree, 'wb-terminal-input').props.onChange({ target: { value: 'from-base' } });
    tree = runner.render(Pane, props);
    cleanups.push(runner.flush());
    byTestId(tree, 'wb-terminal-input').props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {}, stopPropagation() {} });
    await tick();
    tree = runner.render(Pane, props);
    cleanups.push(runner.flush());
    assert.deepEqual(calls.write[0], ['base-1', 'from-base\n'], '当前 tab 输入写自己的 PTY');

    tabById('base-1::tab::2').props.onClick();
    tree = runner.render(Pane, props);
    cleanups.push(runner.flush());
    assert.equal(byTestId(tree, 'wb-terminal-input').props.value, '', '新 tab 草稿独立');
    assert.ok(!hasText(byTestId(tree, 'wb-terminal-output'), 'from-base'), '新 tab 输出独立');
    byTestId(tree, 'wb-terminal-input').props.onChange({ target: { value: 'from-two' } });
    tree = runner.render(Pane, props);
    cleanups.push(runner.flush());
    byTestId(tree, 'wb-terminal-input').props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {}, stopPropagation() {} });
    await tick();
    tree = runner.render(Pane, props);
    cleanups.push(runner.flush());
    assert.deepEqual(calls.write[1], ['base-1::tab::2', 'from-two\n'], '切 tab 后输入写新 PTY');

    tabById('base-1').props.onClick();
    tree = runner.render(Pane, props);
    cleanups.push(runner.flush());
    assert.ok(!hasText(byTestId(tree, 'wb-terminal-output'), 'from-two'), '切回后看不到别的 tab 输出');
    byTestId(tree, 'wb-terminal-input').props.onKeyDown({ key: 'ArrowUp', preventDefault() {}, stopPropagation() {} });
    tree = runner.render(Pane, props);
    cleanups.push(runner.flush());
    assert.equal(byTestId(tree, 'wb-terminal-input').props.value, 'from-base', '各 tab 命令历史独立');

    const closeTwo = allByTestId(tree, 'wb-terminal-tab-close')
      .find((el) => el.props['data-tab-id'] === 'base-1::tab::2');
    assert.ok(closeTwo, '新 tab 有关闭按钮');
    closeTwo.props.onClick({ stopPropagation() {} });
    tree = runner.render(Pane, props);
    cleanups.push(runner.flush());
    tree = runner.render(Pane, props);
    assert.ok(calls.kill.includes('base-1::tab::2'), '关闭 tab 杀 fullId');
    assert.equal(closed, 0, '关闭非最后 tab 不收起面板');
    assert.equal(tabEls().length, 1, '关闭后只剩一个 tab');
    assert.equal(tabById('base-1').props['aria-selected'], true, '关闭后切到相邻 tab');
    assert.equal(registry.get(registryMod.terminalSessionKey('base-1::tab::2', '/ws')), undefined, '关闭 tab release registry');
    assert.ok(registry.get(registryMod.terminalSessionKey('base-1', '/ws')), '其它 tab 仍保活');

    byTestId(tree, 'wb-terminal-close').props.onClick();
    assert.equal(closed, 1, '关闭最后一个 tab 才 onClose');
    assert.ok(calls.kill.includes('base-1'), '最后一个 tab 也按 liveSessionId 杀掉');
    assert.equal(registry.get(registryMod.terminalSessionKey('base-1', '/ws')), undefined, '最后一个 tab release');
    cleanups.forEach((fn) => fn());
    console.log('ok - tab 新建/切换/关闭 + fullId 创建与 kill + 数据/草稿/历史隔离');
  }
}

await main();
console.log('terminal selftest: all checks passed');
