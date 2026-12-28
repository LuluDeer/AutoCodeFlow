/**
 * S5/R5 终端底座自检：registry ensure/get/release/LRU、输入历史、缺桥降级、
 * 组件 Enter/↑↓/Ctrl+C/清屏/关闭、active=false 退订、卸载 detach 后保活；
 * R5 追加 tab id helper、新建/切换/关闭 tab 与数据/输入隔离。
 * R30 追加底部终端首次拉日志 loading / error / 重试 / 0 行成功 / getTodayLogs 回退。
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
// R22：TerminalSessionPane 新增的本地搜索依赖（loadTs 对未注入 spec 一律抛错）。
const searchMod = loadTs(resolve(here, 'terminal-search.ts'));
const searchTextMod = loadTs(resolve(here, 'terminal-search-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
// R23：TerminalSessionPane 新增的终端字号偏好依赖（loadTs 对未注入 spec 一律抛错）。
const preferencesMod = loadTs(resolve(here, 'terminal-preferences.ts'));
// R29：终端剪贴板纯函数（选区/快捷键判定、复制全部上限、桥结果口径）。
const clipboardMod = loadTs(resolve(here, 'terminal-clipboard.ts'));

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

// ③.6 R29 剪贴板纯函数：选区/快捷键优先级、复制全部上限、桥结果口径
{
  const c = clipboardMod;
  const ev = (over = {}) => ({ key: 'c', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...over });
  assert.equal(c.terminalCopyKeyAction(ev({ ctrlKey: true }), ''), 'interrupt', '无选区 Ctrl+C → interrupt');
  assert.equal(c.terminalCopyKeyAction(ev({ ctrlKey: true }), 'picked'), 'copy', '有选区 Ctrl+C → copy 优先于中断');
  assert.equal(c.terminalCopyKeyAction(ev({ metaKey: true }), 'picked'), 'copy', 'Cmd+C 有选区 → copy');
  assert.equal(c.terminalCopyKeyAction(ev({ metaKey: true }), ''), 'none', '无选区 Cmd+C 不中断');
  assert.equal(c.terminalCopyKeyAction(ev({ ctrlKey: true, shiftKey: true }), 'picked'), 'none', 'Ctrl+Shift+C 不劫持');
  assert.equal(c.terminalCopyKeyAction(ev({ ctrlKey: true, altKey: true }), ''), 'none', 'Alt 组合不中断');
  assert.equal(c.terminalCopyKeyAction(ev({ key: 'v', ctrlKey: true }), ''), 'none', 'Ctrl+V 不判中断');
  assert.equal(c.terminalCopyKeyAction(ev({ key: 'C', ctrlKey: true }), ''), 'interrupt', '大写 C 同样识别');
  assert.equal(c.terminalCopyKeyAction(ev(), ''), 'none', '无修饰 C 不判中断');

  const sel = (text, anchorNode, focusNode) => ({ toString: () => text, anchorNode, focusNode });
  const output = { contains: (node) => node === 'in' };
  assert.equal(c.selectionText(sel('abc')), 'abc', '选区文本');
  assert.equal(c.selectionText(null), '', '空选区');
  assert.equal(c.outputSelectionText(sel('picked', 'in', 'in'), output), 'picked', '输出区内选区取文本');
  assert.equal(c.outputSelectionText(sel('picked', 'out', 'out'), output), '', '输出区外选区不劫持');
  assert.equal(c.outputSelectionText(sel('picked', 'out', 'in'), output), 'picked', '跨端选区包含输出区');
  assert.equal(c.outputSelectionText(sel('', 'in', 'in'), output), '', '空文本不劫持');
  assert.equal(c.outputSelectionText(sel('picked'), null), 'picked', 'root 未挂载时保留文本');
  assert.equal(c.textareaSelectionText('hello world', { selectionStart: 0, selectionEnd: 5 }), 'hello', 'textarea 选区');
  assert.equal(c.textareaSelectionText('hello', { selectionStart: 2, selectionEnd: 2 }), '', 'textarea 无选区');
  assert.equal(c.textareaSelectionText('hello', null), '', 'textarea 缺失');
  assert.equal(c.textareaSelectionText('hello', { selectionStart: 0, selectionEnd: 99 }), 'hello', 'textarea 选区越界夹紧');
  assert.equal(c.clipboardWriteSucceeded({ ok: true }), true, '桥 ok:true 才算成功');
  for (const bad of [undefined, null, { ok: false }, { ok: 1 }, true, 'ok']) {
    assert.equal(c.clipboardWriteSucceeded(bad), false, `桥非 ok:true 一律失败: ${JSON.stringify(bad)}`);
  }

  const many = Array.from({ length: 1200 }, (_, i) => ({ text: `line-${i}` }));
  const cappedLines = c.buildTerminalCopyAllText(many);
  assert.equal(cappedLines.truncated, true, '超行数上限标记 truncated');
  assert.equal(cappedLines.text.split('\n').length, c.TERMINAL_COPY_ALL_MAX_LINES, '只保留最近 1000 行');
  assert.equal(cappedLines.text.split('\n').at(-1), 'line-1199', '保留最新输出');
  const huge = [{ text: 'x'.repeat(200000) }];
  const cappedChars = c.buildTerminalCopyAllText(huge);
  assert.equal(cappedChars.truncated, true, '超字符上限标记 truncated');
  assert.equal(cappedChars.charCount, c.TERMINAL_COPY_ALL_MAX_CHARS, '字符上限生效');
  assert.equal(cappedChars.text.length, c.TERMINAL_COPY_ALL_MAX_CHARS);
  assert.deepEqual(c.buildTerminalCopyAllText([{ text: 'a' }, { text: 'b' }]),
    { text: 'a\nb', truncated: false, charCount: 3 }, '未超限原样拼接');  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
  console.log('ok - R29 剪贴板纯函数：选区/快捷键优先级 / 输出区判定 / 复制全部上限 / 桥结果口径');
}

// ③.7 R29 终端底部 / 复制提示文案 zh/en 成对
{
  const zh = textMod.TERMINAL_TEXTS_ZH;
  const en = textMod.TERMINAL_TEXTS_EN;
  const keys = [
    'terminal.bottom.title', 'terminal.bottom.modeLabel', 'terminal.bottom.logs', 'terminal.bottom.commands',
    'terminal.bottom.clear', 'terminal.bottom.closeTitle', 'terminal.bottom.emptyCommands',
    'terminal.bottom.emptyLogs', 'terminal.bottom.emptyNoBridge', 'terminal.copy.all',
    'terminal.copy.done', 'terminal.copy.doneTruncated', 'terminal.copy.failed',
  ];
  for (const key of keys) {
    assert.ok(key in zh, `zh 含 ${key}`);
    assert.ok(key in en, `en 含 ${key}`);
    assert.notEqual(zh[key], en[key], `${key} 两侧文案不同`);
  }
  assert.equal(textMod.createTerminalTexts('en')('terminal.copy.done', 12), 'Copied 12 characters');
  assert.equal(textMod.createTerminalTexts('zh')('terminal.copy.done', 12), '已复制 12 个字符');
  assert.ok(textMod.createTerminalTexts('en')('terminal.copy.doneTruncated', 9).includes('9'), '截断提示带计数');
  console.log('ok - R29 终端底部文案 / 复制提示 zh/en 成对');
}

// ④ 组件：hook runner + 最小 UI 替身
function makeRunner() {
  const state = new Map(); const effects = new Map(); const callbacks = new Map(); const memo = new Map(); const pending = [];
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
    useMemo(factory, deps) {
      const i = cursor++; const prev = memo.get(i);
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      if (changed) memo.set(i, { deps, value: factory() });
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
  if (Array.isArray(node)) { for (const c of node) walk(c, out); return out; }
  if (typeof node === 'string' || typeof node === 'number') { out.push(node); return out; }
  if (typeof node !== 'object') return out;
  // 本 runner 不提交 React 树：就地展开无 hook 的函数组件（含新增的输出行/搜索条）。
  // 组件元素本身不计入，否则 ui 替身展开后同一 data-testid 会被数两次。
  if (typeof node.type === 'function' && node.props) {
    walk(node.type(node.props), out);
    return out;
  }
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

async function testR29ClipboardBehavior(Pane, propsOf, tick) {
  // R29 剪贴板行为：输出选区优先复制 / 无选区仍中断 / 复制全部 / 原生粘贴
  {
    const copied = [];
    const { bridge, calls, emit } = makeBridge({
      writeClipboardText: async (text) => { copied.push(text); return { ok: true }; },
    });
    let docSelection = '';
    globalThis.window = {
      electronAPI: bridge,
      getSelection: () => (docSelection ? { toString: () => docSelection } : null),
    };
    const runner = makeRunner(); globalThis.__terminalRunner = runner;
    const registry = registryMod.createTerminalSessionRegistry();
    const props = { ...propsOf(), registry };
    let tree = runner.render(Pane, props);
    const cleanups = [runner.flush()];
    await tick();
    tree = runner.render(Pane, props);
    cleanups.push(runner.flush());
    emit({ sessionId: 'live-1', data: 'select me\n' });
    tree = runner.render(Pane, props);
    cleanups.push(runner.flush());
    assert.ok(hasText(byTestId(tree, 'wb-terminal-output'), 'select me'), '输出就绪');
    const pressCtrlC = (extra = {}) => {
      let prevented = false;
      byTestId(tree, 'wb-terminal-input').props.onKeyDown({
        key: 'c', ctrlKey: true, preventDefault() { prevented = true; }, stopPropagation() {}, ...extra,
      });
      return prevented;
    };

    docSelection = 'select me';
    assert.equal(pressCtrlC(), true, '有选区 Ctrl+C preventDefault');
    await tick(); await tick();
    assert.deepEqual(copied, ['select me'], '有选区 Ctrl+C 调 writeClipboardText 复制选区文本');
    assert.ok(!calls.write.some(([, data]) => data === '\u0003'), '有选区 Ctrl+C 不发送中断');
    tree = runner.render(Pane, props); cleanups.push(runner.flush());
    const okNotice = byTestId(tree, 'wb-terminal-copy-notice');
    assert.ok(okNotice, '复制成功有可见提示');
    assert.equal(okNotice.props.role, 'status');
    assert.equal(okNotice.props['aria-live'], 'polite');
    assert.ok(hasText(okNotice, textMod.createTerminalTexts('zh')('terminal.copy.done', 9)), '成功文案带字符数');

    docSelection = 'cmd pick';
    copied.length = 0;
    assert.equal(pressCtrlC({ ctrlKey: false, metaKey: true }), true, 'Cmd+C 有选区接管');
    await tick(); await tick();
    assert.deepEqual(copied, ['cmd pick'], 'Cmd+C 有选区也走桥复制');
    assert.ok(!calls.write.some(([, data]) => data === '\u0003'), 'Cmd+C 有选区不中断');

    docSelection = '';
    const writesBeforeInterrupt = calls.write.length;
    pressCtrlC();
    await tick();
    assert.deepEqual(calls.write.slice(writesBeforeInterrupt), [['live-1', '\u0003']], '无选区 Ctrl+C 仍发送中断');
    tree = runner.render(Pane, props); cleanups.push(runner.flush());

    byTestId(tree, 'wb-terminal-input').props.onChange({ target: { value: 'echo hello' } });
    tree = runner.render(Pane, props); cleanups.push(runner.flush());
    copied.length = 0;
    const writesBeforeNative = calls.write.length;
    let nativePrevented = false;
    byTestId(tree, 'wb-terminal-input').props.onKeyDown({
      key: 'c', ctrlKey: true, currentTarget: { selectionStart: 0, selectionEnd: 4 },
      preventDefault() { nativePrevented = true; }, stopPropagation() {},
    });
    await tick();
    assert.equal(nativePrevented, false, 'textarea 选区让原生复制');
    assert.equal(copied.length, 0, 'textarea 选区不重复走桥');
    assert.equal(calls.write.length, writesBeforeNative, 'textarea 选区 Ctrl+C 不发送中断');

    byTestId(tree, 'wb-terminal-input').props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {}, stopPropagation() {} });
    await tick();
    tree = runner.render(Pane, props); cleanups.push(runner.flush());
    copied.length = 0;
    const copyAll = byTestId(tree, 'wb-terminal-copy-all');
    assert.ok(copyAll, '复制全部按钮存在');
    assert.equal(copyAll.props.disabled, false, '有输出时可复制全部');
    copyAll.props.onClick();
    await tick(); await tick();
    const expectedAll = [
      textMod.createTerminalTexts('zh')('terminal.session.started', 'live-1'),
      'select me', '^C', '$ echo hello',
    ].join('\n');
    assert.deepEqual(copied, [expectedAll], '复制全部拼接当前 tab 全部行');
    tree = runner.render(Pane, props); cleanups.push(runner.flush());
    assert.ok(hasText(byTestId(tree, 'wb-terminal-copy-notice'),
      textMod.createTerminalTexts('zh')('terminal.copy.done', expectedAll.length)), '复制全部成功提示');

    const inputProps = byTestId(tree, 'wb-terminal-input').props;
    assert.equal(typeof inputProps.onPaste, 'function', 'textarea 有原生 onPaste 接线');
    let pastePrevented = false;
    inputProps.onPaste({ preventDefault() { pastePrevented = true; } });
    assert.equal(pastePrevented, false, 'onPaste 不 preventDefault');
    tree = runner.render(Pane, props); cleanups.push(runner.flush());
    assert.equal(byTestId(tree, 'wb-terminal-copy-notice'), undefined, '粘贴后清掉旧复制提示');

    cleanups.forEach((fn) => fn());
    console.log('ok - R29 剪贴板行为：选区优先复制 / 无选区中断 / Cmd+C / textarea 原生复制 / 复制全部 / 原生粘贴');
  }

}

async function testR29ClipboardFailures(Pane, propsOf, tick) {
  // R29 桥缺失 / 拒绝 / 异常：失败可见、不乐观，也不因选区触发中断
  {
    const { bridge, calls } = makeBridge();
    globalThis.window = {
      electronAPI: bridge,
      getSelection: () => ({ toString: () => 'pick' }),
    };
    const runner = makeRunner(); globalThis.__terminalRunner = runner;
    const registry = registryMod.createTerminalSessionRegistry();
    const props = { ...propsOf(), registry };
    let tree = runner.render(Pane, props);
    const cleanups = [runner.flush()];
    await tick();
    tree = runner.render(Pane, props); cleanups.push(runner.flush());
    let prevented = false;
    byTestId(tree, 'wb-terminal-input').props.onKeyDown({
      key: 'c', ctrlKey: true, preventDefault() { prevented = true; }, stopPropagation() {},
    });
    await tick(); await tick();
    assert.equal(prevented, true, '缺桥有选区仍接管 Ctrl+C（不让选区触发中断）');
    assert.ok(!calls.write.some(([, data]) => data === '\u0003'), '缺桥有选区不发送中断');
    tree = runner.render(Pane, props); cleanups.push(runner.flush());
    const notice = byTestId(tree, 'wb-terminal-copy-notice');
    assert.ok(notice, '缺桥复制失败有可见提示');
    assert.ok(hasText(notice, textMod.terminalT('terminal.copy.failed')), '缺桥显示失败文案');
    assert.ok(!hasText(notice, '已复制'), '缺桥不显示成功文案');
    cleanups.forEach((fn) => fn());
  }

  for (const [label, write] of [
    ['ok:false', async () => ({ ok: false, error: 'denied' })],
    ['throw', async () => { throw new Error('boom'); }],
  ]) {
    const { bridge } = makeBridge({ writeClipboardText: write });
    globalThis.window = { electronAPI: bridge, getSelection: () => ({ toString: () => 'pick' }) };
    const runner = makeRunner(); globalThis.__terminalRunner = runner;
    const registry = registryMod.createTerminalSessionRegistry();
    const props = { ...propsOf(), registry };
    let tree = runner.render(Pane, props);
    const cleanups = [runner.flush()];
    await tick();
    tree = runner.render(Pane, props); cleanups.push(runner.flush());
    byTestId(tree, 'wb-terminal-input').props.onKeyDown({ key: 'c', ctrlKey: true, preventDefault() {}, stopPropagation() {} });
    await tick(); await tick();
    tree = runner.render(Pane, props); cleanups.push(runner.flush());
    const notice = byTestId(tree, 'wb-terminal-copy-notice');
    assert.ok(notice && hasText(notice, textMod.terminalT('terminal.copy.failed')), `桥 ${label} → 可见失败提示`);
    assert.ok(!hasText(notice, '已复制'), `桥 ${label} 不乐观`);
    cleanups.forEach((fn) => fn());
  }
}

function testR29SourceWiring() {
  // R29 源码接线：底部终端去硬编码中文 / 日志色 token；会话终端剪贴板 / 原生粘贴
  {
    const bottom = readFileSync(resolve(here, 'components', 'BottomTerminalPane.tsx'), 'utf8');
    const session = readFileSync(resolve(here, 'components', 'TerminalSessionPane.tsx'), 'utf8');
    const strippedBottom = bottom.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.ok(bottom.includes("from '../terminal-texts'"), 'BottomTerminalPane 导入 terminal-texts');
    for (const key of [
      'terminal.bottom.title', 'terminal.bottom.modeLabel', 'terminal.bottom.logs', 'terminal.bottom.commands',
      'terminal.bottom.clear', 'terminal.bottom.closeTitle', 'terminal.bottom.emptyCommands',
      'terminal.bottom.emptyLogs', 'terminal.bottom.emptyNoBridge',
    ]) {
      assert.ok(bottom.includes(`'${key}'`), `BottomTerminalPane 引用 ${key}`);
    }
    for (const old of [
      '终端 / 运行输出', '终端输出模式', '运行日志', '会话命令', '清空输出',
      '关闭终端 (Ctrl+`)', '当前会话暂无命令或工具执行输出', '暂无运行输出，等待执行器日志流',
      '未检测到 Electron 日志桥接',
    ]) {
      assert.ok(!strippedBottom.includes(old), `BottomTerminalPane 不再硬编码中文 UI：${old}`);
    }
    for (const cls of ['text-sky-300', 'text-rose-400', 'text-amber-300']) {
      assert.ok(!bottom.includes(cls), `BottomTerminalPane 不再用固定色 ${cls}`);
    }
    for (const token of ['text-[var(--log-info)]', 'text-[var(--log-warn)]', 'text-[var(--log-error)]']) {
      assert.ok(bottom.includes(token), `BottomTerminalPane 日志色走 token ${token}`);
    }
    assert.ok(session.includes("from '../terminal-clipboard'"), 'TerminalSessionPane 导入 terminal-clipboard');
    assert.ok(session.includes('terminalCopyKeyAction('), '快捷键判定走纯函数');
    assert.ok(session.includes('buildTerminalCopyAllText('), '复制全部走有上限纯函数');
    assert.ok(session.includes('clipboardWriteSucceeded('), '桥结果按 ok:true 判定');
    assert.ok(session.includes('writeClipboardText'), '复制走既有 writeClipboardText 桥');
    assert.ok(session.includes('wb-terminal-copy-notice'), '复制失败/成功可见提示');
    assert.ok(session.includes('wb-terminal-copy-all'), '复制全部入口');
    assert.ok(session.includes('onPaste={'), '粘贴走 textarea 原生 onPaste');
    assert.ok(!/navigator\.clipboard|readClipboard|readText\(/.test(session), '不新增读剪贴板 IPC');
    assert.ok(session.includes('tabIndex={-1}'), '输出区可聚焦以承接选区 Ctrl+C');
    console.log('ok - R29 源码接线：底部终端 i18n/日志色 token；会话终端剪贴板/原生粘贴');
  }
}

function deferredPromise() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function testR30BottomTerminalLogLoad(BottomPane, tick) {
  // R30：底部终端首拉日志的 loading / error / retry / ready 状态机与 UI。
  let checks = 0;
  const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
  const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };
  const props = { open: true, height: 240, onClose: () => {} };
  const zh = textMod.createTerminalTexts('zh');
  const emptyLogs = zh('terminal.bottom.emptyLogs'), loadingLabel = zh('terminal.bottom.loadingLogs'), retryLabel = zh('terminal.retry');

  // ① pending：显示加载态而非空态；resolve 后显示日志并清加载态
  {
    const first = deferredPromise();
    let calls = 0;
    const bridge = { getRecentLogs: () => { calls += 1; return first.promise; } };
    globalThis.window = { electronAPI: bridge };
    const runner = makeRunner(); globalThis.__terminalRunner = runner;
    let tree = runner.render(BottomPane, props);
    const off = runner.flush();
    tree = runner.render(BottomPane, props);

    const loading = byTestId(tree, 'wb-terminal-loading');
    ok(loading, 'pending: 显示加载态'); eq(loading.props.role, 'status', 'pending: 加载态 role=status');
    ok(hasText(loading, loadingLabel), 'pending: 加载文案走 i18n');
    ok(!hasText(byTestId(tree, 'wb-terminal-output'), emptyLogs), 'pending: 不再伪装成空态');
    ok(!byTestId(tree, 'wb-terminal-load-error'), 'pending: 不显示错误区'); eq(calls, 1, 'pending: 挂载拉取一次 getRecentLogs');
    eq(byTestId(tree, 'wb-terminal-output').props['aria-busy'], true, 'pending: 输出区 aria-busy');

    first.resolve({ lines: ['loaded-1', 'loaded-2'] });
    await tick(); await tick();
    tree = runner.render(BottomPane, props);
    const output = byTestId(tree, 'wb-terminal-output');
    ok(!byTestId(tree, 'wb-terminal-loading'), 'resolve: 加载态消失'); ok(!byTestId(tree, 'wb-terminal-load-error'), 'resolve: 无错误区');
    ok(hasText(output, 'loaded-1') && hasText(output, 'loaded-2'), 'resolve: 显示 getRecentLogs 返回的日志');
    ok(!hasText(output, emptyLogs), 'resolve: 不再显示空态'); eq(calls, 1, 'resolve: 未重复拉取');
    off();
  }

  // ② reject：role=alert 可读错误 + 重试按钮；重试真的再次调用 getRecentLogs
  {
    const first = deferredPromise();
    const second = deferredPromise();
    let calls = 0;
    const bridge = { getRecentLogs: () => { calls += 1; return calls === 1 ? first.promise : second.promise; } };
    globalThis.window = { electronAPI: bridge };
    const runner = makeRunner(); globalThis.__terminalRunner = runner;
    let tree = runner.render(BottomPane, props);
    const off = runner.flush();
    tree = runner.render(BottomPane, props);
    first.reject(new Error('ipc offline'));
    await tick(); await tick();
    tree = runner.render(BottomPane, props);

    const alert = byTestId(tree, 'wb-terminal-load-error');
    ok(alert, 'reject: 显示错误区'); eq(alert.props.role, 'alert', 'reject: 错误区 role=alert');
    ok(hasText(alert, '运行日志加载失败'), 'reject: 可读错误标题'); ok(hasText(alert, 'ipc offline'), 'reject: 错误区带失败原因');
    ok(!hasText(byTestId(tree, 'wb-terminal-output'), emptyLogs), 'reject: 不伪装成空态'); ok(!byTestId(tree, 'wb-terminal-loading'), 'reject: 加载态消失');
    const retry = byTestId(tree, 'wb-terminal-load-retry');
    ok(retry, 'reject: 显示重试按钮'); ok(hasText(retry, retryLabel), 'reject: 重试按钮文案走 i18n');
    eq(calls, 1, 'reject: 首次只调用一次');

    retry.props.onClick();
    tree = runner.render(BottomPane, props);
    ok(byTestId(tree, 'wb-terminal-loading'), 'retry: 点击后立即回到加载态'); ok(!byTestId(tree, 'wb-terminal-load-error'), 'retry: 重试时清掉旧错误');
    eq(calls, 2, 'retry: 真的再次调用 getRecentLogs');

    second.resolve(['retry-line']);
    await tick(); await tick();
    tree = runner.render(BottomPane, props);
    ok(!byTestId(tree, 'wb-terminal-load-error'), 'retry 成功: 清掉错误区'); ok(!byTestId(tree, 'wb-terminal-loading'), 'retry 成功: 清掉加载态');
    ok(hasText(byTestId(tree, 'wb-terminal-output'), 'retry-line'), 'retry 成功: 显示重试拿到的日志');
    off();
  }

  // ③ 0 行成功：仍走原空态，不显示加载 / 错误
  {
    let calls = 0;
    const bridge = { getRecentLogs: async () => { calls += 1; return []; } };
    globalThis.window = { electronAPI: bridge };
    const runner = makeRunner(); globalThis.__terminalRunner = runner;
    let tree = runner.render(BottomPane, props);
    const off = runner.flush();
    tree = runner.render(BottomPane, props);
    await tick(); await tick();
    tree = runner.render(BottomPane, props);
    ok(hasText(byTestId(tree, 'wb-terminal-output'), emptyLogs), '0 行成功: 仍显示原空态文案');
    ok(!byTestId(tree, 'wb-terminal-loading'), '0 行成功: 不显示加载态'); ok(!byTestId(tree, 'wb-terminal-load-error'), '0 行成功: 不显示错误区');
    eq(calls, 1, '0 行成功: 只拉一次');
    off();
  }

  // ④ getTodayLogs 回退路径同样 reject→重试（真实 preload 只有 getTodayLogs）
  {
    let calls = 0;
    const bridge = {
      getTodayLogs: async () => {
        calls += 1; if (calls === 1) throw new Error('today failed');
        return { lines: ['today-line'], date: '2026-12-21' };
      },
    };
    globalThis.window = { electronAPI: bridge };
    const runner = makeRunner(); globalThis.__terminalRunner = runner;
    let tree = runner.render(BottomPane, props);
    const off = runner.flush();
    tree = runner.render(BottomPane, props);
    await tick(); await tick();
    tree = runner.render(BottomPane, props);
    ok(byTestId(tree, 'wb-terminal-load-error'), 'getTodayLogs reject: 显示错误区');
    byTestId(tree, 'wb-terminal-load-retry').props.onClick();
    tree = runner.render(BottomPane, props);
    await tick(); await tick();
    tree = runner.render(BottomPane, props);
    eq(calls, 2, 'getTodayLogs retry: 再次调用 getTodayLogs');
    ok(hasText(byTestId(tree, 'wb-terminal-output'), 'today-line'), 'getTodayLogs retry 成功: 显示日志'); ok(!byTestId(tree, 'wb-terminal-load-error'), 'getTodayLogs retry 成功: 清错误');
    off();
  }

  // ⑤ 失败后日志流 / 命令模式不回归：流式行仍显示、切命令模式不显示日志错误
  {
    let calls = 0;
    let emit = null;
    const bridge = {
      getRecentLogs: async () => { calls += 1; if (calls === 1) throw new Error('boom'); return ['late-retry']; },
      onLog: (cb) => { emit = cb; return () => { emit = null; }; },
    };
    globalThis.window = { electronAPI: bridge };
    const runner = makeRunner(); globalThis.__terminalRunner = runner;
    let tree = runner.render(BottomPane, props);
    const off = runner.flush();
    tree = runner.render(BottomPane, props);
    await tick(); await tick();
    tree = runner.render(BottomPane, props);
    ok(byTestId(tree, 'wb-terminal-load-error'), '流式场景: 先进入错误态');

    emit('streamed-while-error');
    tree = runner.render(BottomPane, props);
    ok(hasText(byTestId(tree, 'wb-terminal-output'), 'streamed-while-error'), '失败后 onLog 流式日志仍显示'); ok(byTestId(tree, 'wb-terminal-load-error'), '有流式日志时错误区与重试仍可见');

    byTestId(tree, 'wb-terminal-mode-commands').props.onClick();
    tree = runner.render(BottomPane, props);
    ok(!byTestId(tree, 'wb-terminal-load-error'), '命令模式不显示日志加载错误'); ok(hasText(byTestId(tree, 'wb-terminal-output'), zh('terminal.bottom.emptyCommands')), '命令模式空态不回归');

    byTestId(tree, 'wb-terminal-mode-logs').props.onClick();
    tree = runner.render(BottomPane, props);
    ok(byTestId(tree, 'wb-terminal-load-error'), '切回日志模式错误区仍在');

    byTestId(tree, 'wb-terminal-load-retry').props.onClick();
    tree = runner.render(BottomPane, props);
    await tick(); await tick();
    tree = runner.render(BottomPane, props);
    ok(!byTestId(tree, 'wb-terminal-load-error'), '失败后重试成功清错误'); ok(hasText(byTestId(tree, 'wb-terminal-output'), 'streamed-while-error'), '重试不丢已到的流式日志');
    ok(!hasText(byTestId(tree, 'wb-terminal-output'), 'late-retry'), '已有流式日志时保留现有行（既有口径）');
    off();
  }

  console.log(`ok - R30 底部终端首拉日志：loading / reject→alert+retry / 重试清错 / 0 行空态 / getTodayLogs 回退 / 流式与命令模式不回归（${checks} 断言）`);
}

function testR30SourceWiring() {
  // R30 文案与源码接线：新增键 zh/en 成对、错误/加载/重试可定位。
  let checks = 0;
  const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
  const zh = textMod.TERMINAL_TEXTS_ZH, en = textMod.TERMINAL_TEXTS_EN;
  for (const key of ['terminal.bottom.loadingLogs', 'terminal.bottom.loadLogsFailed']) {
    ok(key in zh, `zh 含 ${key}`);
    ok(key in en, `en 含 ${key}`);
    ok(zh[key] !== en[key], `${key} 两侧文案不同`);
  }
  ok(textMod.createTerminalTexts('en')('terminal.bottom.loadLogsFailed', 'boom').includes('boom'), 'en 错误文案带原因'); ok(textMod.createTerminalTexts('zh')('terminal.bottom.loadLogsFailed', 'boom').includes('boom'), 'zh 错误文案带原因');
  ok(textMod.createTerminalTexts('zh')('terminal.bottom.loadLogsFailed', '').includes('重试'), '无原因时给可操作提示');
  const bottom = readFileSync(resolve(here, 'components', 'BottomTerminalPane.tsx'), 'utf8');
  for (const id of ['wb-terminal-loading', 'wb-terminal-load-error', 'wb-terminal-load-retry']) {
    ok(bottom.includes(id), `BottomTerminalPane 接线 ${id}`);
  }
  ok(bottom.includes('role="alert"'), '错误区 role=alert');
  const session = readFileSync(resolve(here, 'components', 'TerminalSessionPane.tsx'), 'utf8');
  ok(/<p role="alert" data-testid="wb-terminal-error"/.test(session), '会话终端命令写入失败节点 role=alert');
  ok(session.includes('writeAttempt === writeAttemptRef.current'), '只让最新一次写入失败播报');
  ok(session.includes('setError(null)'), '新命令开始清掉上一条失败提示');
  ok(bottom.includes('getRecentLogs'), '仍调用 getRecentLogs');
  ok(bottom.includes('getTodayLogs'), '保留 getTodayLogs 回退');
  ok(bottom.includes('loadInitial'), '重试重发 loadInitial');
  ok(bottom.includes('loadStatus'), '有 loadStatus 状态');
  ok(bottom.includes("from '../terminal-texts'"), '文案走 terminal-texts');
  console.log(`ok - R30 底部终端日志加载文案与源码接线（${checks} 断言）`);
}

async function testR30TerminalWriteFailureAlert(Pane, propsOf, tick) {
  // R30：命令写入失败进入 role=alert；下一条命令成功/开始后不残留旧错误。
  let checks = 0;
  const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
  const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };

  const calls = { write: [] };
  let failWrites = 1;
  const bridge = {
    createTerminalSession: async () => ({ ok: true, sessionId: 'live-1' }),
    writeTerminal: async (id, data) => {
      calls.write.push([id, data]);
      if (failWrites > 0) {
        failWrites -= 1;
        throw new Error('pty write exploded');
      }
      return { ok: true };
    },
    resizeTerminal: async () => ({ ok: true }),
    killTerminal: async () => ({ ok: true }),
    onTerminalData: () => () => {},
  };
  globalThis.window = { electronAPI: bridge };
  const runner = makeRunner(); globalThis.__terminalRunner = runner;
  const registry = registryMod.createTerminalSessionRegistry();
  const props = { ...propsOf(), registry };
  let tree = runner.render(Pane, props);
  const cleanups = [runner.flush()];
  await tick();
  tree = runner.render(Pane, props);
  cleanups.push(runner.flush());

  const typeAndEnter = (value) => {
    byTestId(tree, 'wb-terminal-input').props.onChange({ target: { value } });
    tree = runner.render(Pane, props);
    cleanups.push(runner.flush());
    byTestId(tree, 'wb-terminal-input').props.onKeyDown({
      key: 'Enter', shiftKey: false, preventDefault() {}, stopPropagation() {},
    });
  };

  typeAndEnter('bad-cmd');
  await tick(); await tick();
  tree = runner.render(Pane, props); cleanups.push(runner.flush());
  const alert = byTestId(tree, 'wb-terminal-error');
  ok(!!alert, '命令写入 reject 渲染 wb-terminal-error');
  eq(alert?.props?.role, 'alert', '命令写入失败节点 role=alert');
  ok(hasText(alert, 'pty write exploded'), 'alert 文案来自真实失败原因');
  ok(hasText(byTestId(tree, 'wb-terminal-output'), '$ bad-cmd'), '失败命令仍有输入回显（既有行为）');

  typeAndEnter('good-cmd');
  tree = runner.render(Pane, props); cleanups.push(runner.flush());
  ok(!byTestId(tree, 'wb-terminal-error'), '新命令开始即清掉上一条命令的失败提示');
  await tick(); await tick();
  tree = runner.render(Pane, props); cleanups.push(runner.flush());
  ok(!byTestId(tree, 'wb-terminal-error'), '写入成功后无 alert 残留');
  ok(!walk(tree).some((node) => node.props?.role === 'alert'), '成功态整棵树没有 role=alert');
  eq(calls.write.length, 2, '两次命令都真实走 writeTerminal');
  eq(calls.write[1], ['live-1', 'good-cmd\n'], '成功写入参数不变');

  cleanups.forEach((fn) => fn());
  console.log(`ok - R30 会话终端写入失败 role=alert / 后续成功不残留（${checks} 断言）`);
}

async function main() {
  const reactStub = {
    __esModule: true, default: React, createElement: React.createElement,
    useState: (...a) => globalThis.__terminalRunner.hooks.useState(...a),
    useEffect: (...a) => globalThis.__terminalRunner.hooks.useEffect(...a),
    useRef: (...a) => globalThis.__terminalRunner.hooks.useRef(...a),
    useCallback: (...a) => globalThis.__terminalRunner.hooks.useCallback(...a),
    useMemo: (...a) => globalThis.__terminalRunner.hooks.useMemo(...a),
  };
  const uiStub = {
    cn: (...p) => p.flat(Infinity).filter(Boolean).join(' '),
    IconButton: (p) => React.createElement('button', p, p.children),
    Button: (p) => React.createElement('button', p, p.children),
    Badge: (p) => React.createElement('span', p, p.children),
    Input: (p) => React.createElement('input', p),
  };
  const searchBarMod = loadTs(resolve(here, 'components', 'TerminalSessionSearchBar.tsx'), {
    react: reactStub,
    '../../ui': uiStub,
    '../terminal-search': searchMod,
    '../terminal-search-texts': searchTextMod,
  });
  const Pane = loadTs(resolve(here, 'components', 'TerminalSessionPane.tsx'), {
    react: reactStub,
    '../../ui': uiStub,
    '../terminalSessionRegistry': registryMod,
    '../terminal-texts': textMod,
    '../terminal-session-id': idMod,
    '../terminal-search': searchMod,
    '../terminal-preferences': preferencesMod,
    '../terminal-clipboard': clipboardMod,
    './TerminalSessionSearchBar': {
      ...searchBarMod,
      // 本 runner 不提交 React 树：输出行改用最小替身保留行文本，原有断言口径不变。
      TerminalSessionOutputLines: (p) => React.createElement('span', null,
        p.lines.map((line) => React.createElement('span', { key: line.id }, line.text))),
    },
    './TerminalSendToAgentBar': { TerminalSendToAgentBar: () => null },
    './TerminalBlockTimelineRail': { TerminalBlockTimelineRail: () => null },
  }).default;
  const BottomPane = loadTs(resolve(here, 'components', 'BottomTerminalPane.tsx'), {
    react: reactStub,
    '../../ui': uiStub,
    '../terminal-search': searchMod,
    '../terminal-search-texts': searchTextMod,
    '../terminal-preferences': preferencesMod,
    '../terminal-texts': textMod,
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

  await testR29ClipboardBehavior(Pane, propsOf, tick);
  await testR29ClipboardFailures(Pane, propsOf, tick);
  testR29SourceWiring();
  await testR30BottomTerminalLogLoad(BottomPane, tick);
  await testR30TerminalWriteFailureAlert(Pane, propsOf, tick);
  testR30SourceWiring();
}

await main();
console.log('terminal selftest: all checks passed');
