/**
 * R28 切片 C：终端多 tab 状态按会话持久化（内存 registry）自检。
 *
 * 覆盖：registry tab 快照存取/深拷贝/上限/清理不动会话 PTY；卸载重开恢复
 * tabs + activeTabId + 草稿 + scrollback；切会话隔离与切回恢复；关闭 tab
 * 只 kill 对应 liveSessionId；坏快照回落；源码接线断言。
 * 运行：node src/renderer/local-agent/terminal-tabs.selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = resolve(fileURLToPath(new URL('.', import.meta.url)));
const ts = (await import('typescript')).default;
const React = (await import('react')).default ?? (await import('react'));

let checks = 0;
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const eq = (actual, expected, msg) => { checks += 1; assert.deepEqual(actual, expected, msg); };

function loadTs(file, deps = {}) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    if (spec === 'lucide-react') return new Proxy({}, { get: (_, k) => (typeof k === 'string' ? () => null : undefined) });
    throw new Error(`terminal-tabs selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const registryMod = loadTs(resolve(here, 'terminalSessionRegistry.ts'), { './terminal-texts': {} });
const textMod = loadTs(resolve(here, 'terminal-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh', getRendererLocale: () => 'zh' },
});
const idMod = loadTs(resolve(here, 'terminal-session-id.ts'));
const searchMod = loadTs(resolve(here, 'terminal-search.ts'));
const searchTextMod = loadTs(resolve(here, 'terminal-search-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const preferencesMod = loadTs(resolve(here, 'terminal-preferences.ts'));
// R29：TerminalSessionPane 新增终端剪贴板纯函数依赖（loadTs 对未注入 spec 一律抛错）。
const clipboardMod = loadTs(resolve(here, 'terminal-clipboard.ts'));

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
      return callbacks.get(i).fn;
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
const tabsOf = (tree) => allByTestId(tree, 'wb-terminal-tab').map((el) => el.props['data-tab-id']);
const activeIdOf = (tree) => byTestId(tree, 'wb-terminal-session').props['data-active-tab-id'];
const clickTab = (tree, id) => {
  const el = allByTestId(tree, 'wb-terminal-tab').find((candidate) => candidate.props['data-tab-id'] === id);
  assert.ok(el, `tab ${id} 应存在`);
  el.props.onClick();
};

function makeBridge() {
  const calls = { create: [], write: [], kill: [] };
  const emitters = [];
  const bridge = {
    createTerminalSession: async (input) => { calls.create.push(input); return { ok: true, sessionId: input.sessionId }; },
    writeTerminal: async (id, data) => { calls.write.push([id, data]); return { ok: true }; },
    resizeTerminal: async () => ({ ok: true }),
    killTerminal: async (id) => { calls.kill.push(id); return { ok: true }; },
    onTerminalData: (cb) => {
      emitters.push(cb);
      return () => {
        const at = emitters.indexOf(cb);
        if (at >= 0) emitters.splice(at, 1);
      };
    },
  };
  const emitTo = (sessionId, data) => { for (const cb of [...emitters]) cb({ sessionId, data }); };
  return { bridge, calls, emitTo };
}

const tick = () => new Promise((done) => setImmediate(done));

function testRegistryTabSnapshots() {
  // ① registry：tab 快照存取 / 深拷贝 / 上限 4 / 清理不动会话 state 与 PTY
  {
    const r = registryMod.createTerminalSessionRegistry();
    const key = registryMod.terminalSessionKey('s1', '/ws');
    eq(r.getTabs(key), undefined, '首次进入无 tab 快照');
    r.saveTabs(key, {
      activeTabId: 's1',
      tabs: [
        { id: 's1', index: 1, draft: 'draft-base', historyIndex: null, draftBeforeHistory: '' },
        { id: 's1::tab::2', index: 2, draft: '', historyIndex: 0, draftBeforeHistory: 'before' },
      ],
    });
    const saved = r.getTabs(key);
    eq(saved.tabs.map((t) => t.id), ['s1', 's1::tab::2'], '快照保存并可读');
    eq(saved.activeTabId, 's1', 'activeTabId 保存');
    saved.tabs[0].draft = 'mutated';
    eq(r.getTabs(key).tabs[0].draft, 'draft-base', 'getTabs 返回副本，外部修改不污染');
    r.saveTabs(key, {
      activeTabId: 's1::tab::2',
      tabs: [1, 2, 3, 4, 5].map((i) => ({
        id: i === 1 ? 's1' : `s1::tab::${i}`, index: i, draft: '', historyIndex: null, draftBeforeHistory: '',
      })),
    });
    eq(r.getTabs(key).tabs.length, 4, 'registry 快照最多 4 个 tab');
    r.saveTabs(key, {
      activeTabId: 'nope',
      tabs: [{ id: 's1', index: 1, draft: '', historyIndex: null, draftBeforeHistory: '' }],
    });
    eq(r.getTabs(key).activeTabId, 's1', 'activeTabId 不在列表时回退首个');
    r.saveTabs(key, { activeTabId: '', tabs: [] });
    eq(r.getTabs(key), undefined, '空快照等价于清空');

    r.saveTabs(key, {
      activeTabId: 's1',
      tabs: [{ id: 's1', index: 1, draft: '', historyIndex: null, draftBeforeHistory: '' }],
    });
    const live = r.ensure(key);
    live.liveSessionId = 'live-s1';
    live.lines = [{ id: 'l-1', text: 'keep-me', kind: 'output' }];
    r.releaseTabs(key);
    eq(r.getTabs(key), undefined, 'releaseTabs 只删 tab 元数据');
    eq(r.get(key).liveSessionId, 'live-s1', 'releaseTabs 不动会话 state / liveSessionId');
    eq(r.get(key).lines.length, 1, 'releaseTabs 不动 scrollback');
    r.release(key);
    eq(r.get(key), undefined, 'release 才删会话 state');

    // 会话 state 被 LRU 淘汰时：只删 state，tab 快照仍保留；registry 没有 bridge，不会 kill PTY。
    const lru = registryMod.createTerminalSessionRegistry();
    const lruKey = (id) => registryMod.terminalSessionKey(id, '/ws');
    lru.saveTabs(lruKey('keep'), {
      activeTabId: 'keep',
      tabs: [{ id: 'keep', index: 1, draft: '', historyIndex: null, draftBeforeHistory: '' }],
    });
    const liveKeep = lru.ensure(lruKey('keep'));
    liveKeep.liveSessionId = 'live-keep';
    liveKeep.attached = 1; // 正在展示的会话 state 不可淘汰
    for (const id of ['b', 'c', 'd']) lru.ensure(lruKey(id));
    liveKeep.attached = 0;
    lru.ensure(lruKey('e'));
    eq(lru.get(lruKey('keep')), undefined, 'LRU 淘汰最久未用的会话 state');
    eq(lru.getTabs(lruKey('keep')).tabs.map((t) => t.id), ['keep'], 'state 淘汰后 tab 快照仍保留');
    eq(lru.getTabs(lruKey('keep')).activeTabId, 'keep', 'state 淘汰后 activeTabId 仍保留');
    eq(registryMod.TERMINAL_TAB_LIMIT, idMod.TERMINAL_TAB_MAX_INDEX, 'registry 上限与 tab id helper 同口径');
    console.log('ok - registry tab 快照存取 / 深拷贝 / 上限 4 / 清理不影响会话 state');
  }
}

async function testTabsPersistence(mount) {
  // ② 卸载重开恢复 / 会话隔离 / 关闭只 kill 对应 PTY
  {
    const { bridge, calls, emitTo } = makeBridge();
    globalThis.window = { electronAPI: bridge };
    const registry = registryMod.createTerminalSessionRegistry();
    const keyOf = (id) => registryMod.terminalSessionKey(id, '/ws');
    let closed = 0;
    const propsFor = (sessionId) => ({
      sessionId, workspaceRoot: '/ws', active: true, onClose: () => { closed += 1; }, registry,
    });

    // 会话 A：默认单 tab → 新建 tab2 → 写草稿 / 收输出 → 切回 base。
    let a = mount(propsFor('sess-a'));
    await a.settle();
    eq(tabsOf(a.tree), ['sess-a'], '新会话首次默认一个 tab');
    eq(activeIdOf(a.tree), 'sess-a', '默认 activeTabId = sessionId');
    eq(calls.create, [{ sessionId: 'sess-a', workspaceRoot: '/ws' }], '默认 tab 仍用原 sessionId 创建');
    emitTo('sess-a', 'A-BASE-LINE\n');
    a.render();
    ok(hasText(byTestId(a.tree, 'wb-terminal-output'), 'A-BASE-LINE'), 'A base 收到自己的输出');

    byTestId(a.tree, 'wb-terminal-tab-new').props.onClick();
    a.render();
    await tick();
    a.render();
    eq(tabsOf(a.tree), ['sess-a', 'sess-a::tab::2'], '新建后有两个 tab');
    eq(activeIdOf(a.tree), 'sess-a::tab::2', '新建后选中 tab2');
    let snapA = registry.getTabs(keyOf('sess-a'));
    eq(snapA.tabs.map((t) => t.id), ['sess-a', 'sess-a::tab::2'], '新建后 tab 快照立即回写');
    eq(snapA.activeTabId, 'sess-a::tab::2', '新建后 activeTabId 立即回写');

    byTestId(a.tree, 'wb-terminal-input').props.onChange({ target: { value: 'draft-tab2' } });
    a.render();
    eq(registry.getTabs(keyOf('sess-a')).tabs[1].draft, 'draft-tab2', '草稿回写快照');
    emitTo('sess-a::tab::2', 'A-TAB2-LINE\n');
    a.render();
    ok(hasText(byTestId(a.tree, 'wb-terminal-output'), 'A-TAB2-LINE'), 'tab2 收到自己的输出');

    clickTab(a.tree, 'sess-a');
    a.render();
    eq(activeIdOf(a.tree), 'sess-a', '切回 base tab');
    eq(registry.getTabs(keyOf('sess-a')).activeTabId, 'sess-a', '切 tab 回写 activeTabId');
    ok(hasText(byTestId(a.tree, 'wb-terminal-output'), 'A-BASE-LINE'), 'base tab 恢复自己的 scrollback');
    byTestId(a.tree, 'wb-terminal-input').props.onChange({ target: { value: 'draft-base' } });
    a.render();
    a.unmount(); // 模拟收起 / 全屏卸载：registry 保活，快照已同步落盘

    // 会话 B：只见 B 的 tab；有自己的 tab 快照。
    let b = mount(propsFor('sess-b'));
    await b.settle();
    eq(tabsOf(b.tree), ['sess-b'], '切到会话 B 不显示 A 的 tab，仍是默认单 tab');
    eq(activeIdOf(b.tree), 'sess-b', 'B 的 activeTabId 独立');
    ok(!hasText(byTestId(b.tree, 'wb-terminal-output'), 'A-BASE-LINE'), 'B 不显示 A 的输出');
    byTestId(b.tree, 'wb-terminal-tab-new').props.onClick();
    b.render();
    await tick();
    b.render();
    eq(tabsOf(b.tree), ['sess-b', 'sess-b::tab::2'], 'B 独立新建 tab2');
    eq(registry.getTabs(keyOf('sess-b')).tabs.map((t) => t.id), ['sess-b', 'sess-b::tab::2'], 'B 快照独立');
    eq(registry.getTabs(keyOf('sess-a')).tabs.map((t) => t.id), ['sess-a', 'sess-a::tab::2'], 'B 的操作不改 A 快照');
    b.unmount();

    // 切回 A：卸载重开恢复 tab 列表 / activeTabId / 草稿 / scrollback。
    a = mount(propsFor('sess-a'));
    await a.settle();
    eq(tabsOf(a.tree), ['sess-a', 'sess-a::tab::2'], '卸载重开恢复 tab 列表');
    eq(activeIdOf(a.tree), 'sess-a', '卸载重开恢复 activeTabId');
    eq(byTestId(a.tree, 'wb-terminal-input').props.value, 'draft-base', '恢复 base 草稿');
    ok(hasText(byTestId(a.tree, 'wb-terminal-output'), 'A-BASE-LINE'), '恢复 base scrollback');
    clickTab(a.tree, 'sess-a::tab::2');
    a.render();
    eq(activeIdOf(a.tree), 'sess-a::tab::2', '恢复后仍可切到 tab2');
    eq(byTestId(a.tree, 'wb-terminal-input').props.value, 'draft-tab2', '恢复 tab2 草稿');
    ok(hasText(byTestId(a.tree, 'wb-terminal-output'), 'A-TAB2-LINE'), '恢复 tab2 scrollback');
    clickTab(a.tree, 'sess-a');
    a.render();

    // 关闭 A 的 tab2：只 kill tab2 的 live PTY，不误杀 A base / B 会话。
    eq(calls.kill, [], '此前没有 kill');
    const closeTwo = allByTestId(a.tree, 'wb-terminal-tab-close')
      .find((el) => el.props['data-tab-id'] === 'sess-a::tab::2');
    ok(closeTwo, '非最后一个 tab 有关闭按钮');
    closeTwo.props.onClick({ stopPropagation() {} });
    a.render();
    eq(calls.kill, ['sess-a::tab::2'], '关闭 tab 只 kill 该 tab 的 liveSessionId');
    eq(closed, 0, '关闭非最后 tab 不收起面板');
    eq(tabsOf(a.tree), ['sess-a'], '关闭后只剩 base tab');
    eq(activeIdOf(a.tree), 'sess-a', '关闭后选中相邻 tab');
    eq(registry.get(keyOf('sess-a::tab::2')), undefined, '关闭 tab 的会话 state 已 release');
    ok(registry.get(keyOf('sess-a')), '同会话其它 tab state 仍保活');
    ok(registry.get(keyOf('sess-b')), '其它会话 base state 不受影响');
    ok(registry.get(keyOf('sess-b::tab::2')), '其它会话 tab2 state 不受影响');
    eq(registry.getTabs(keyOf('sess-a')).tabs.map((t) => t.id), ['sess-a'], 'A 快照移除已关闭 tab');
    eq(registry.getTabs(keyOf('sess-b')).tabs.map((t) => t.id), ['sess-b', 'sess-b::tab::2'], 'B 快照不受影响');

    // 关闭 A 最后一个 tab：清 A 快照，仍不碰 B。
    byTestId(a.tree, 'wb-terminal-close').props.onClick();
    eq(closed, 1, '关闭最后一个 tab 才 onClose');
    eq(calls.kill, ['sess-a::tab::2', 'sess-a'], '最后 tab 也只 kill 自己的 live PTY');
    eq(registry.getTabs(keyOf('sess-a')), undefined, '关闭最后 tab 清 A 的 tab 快照');
    ok(registry.get(keyOf('sess-b')), '关闭 A 后 B state 仍保活');
    eq(registry.getTabs(keyOf('sess-b')).tabs.length, 2, '关闭 A 后 B 快照仍保活');
    eq(registry.get(keyOf('sess-b')).liveSessionId, 'sess-b', 'B 的 live PTY 标识未被清理');
    a.unmount();
    console.log('ok - 卸载重开恢复 / 会话隔离 / 关闭只 kill 对应 PTY');
  }

}

async function testTabLimit(mount) {
  // ③ 上限 4：新建到 4 个后拒绝继续，提示沿用既有文案；重开仍恢复 4 个。
  {
    const { bridge, calls } = makeBridge();
    globalThis.window = { electronAPI: bridge };
    const registry = registryMod.createTerminalSessionRegistry();
    const key = registryMod.terminalSessionKey('sess-limit', '/ws');
    let closed = 0;
    const props = { sessionId: 'sess-limit', workspaceRoot: '/ws', active: true, onClose: () => { closed += 1; }, registry };
    const m = mount(props);
    await m.settle();
    for (let i = 0; i < 3; i += 1) {
      byTestId(m.tree, 'wb-terminal-tab-new').props.onClick();
      m.render();
      await tick();
      m.render();
    }
    eq(tabsOf(m.tree), ['sess-limit', 'sess-limit::tab::2', 'sess-limit::tab::3', 'sess-limit::tab::4'], '可新建到 4 个 tab');
    eq(registry.getTabs(key).tabs.length, 4, '快照记录 4 个 tab');
    byTestId(m.tree, 'wb-terminal-tab-new').props.onClick();
    m.render();
    eq(tabsOf(m.tree).length, 4, '第 5 个 tab 被拒绝');
    ok(hasText(byTestId(m.tree, 'wb-terminal-error'), textMod.terminalT('terminal.tab.limit')), '上限提示沿用既有文案');
    eq(registry.getTabs(key).tabs.length, 4, '快照仍最多 4 个');
    eq(registry.getTabs(key).activeTabId, 'sess-limit::tab::4', '超限不改 activeTabId');
    m.unmount();
    const m2 = mount(props);
    await m2.settle();
    eq(tabsOf(m2.tree).length, 4, '卸载重开仍为 4 个 tab');
    eq(activeIdOf(m2.tree), 'sess-limit::tab::4', '重开恢复第 4 个为 active');
    eq(closed, 0, '上限提示不关闭面板');
    eq(calls.kill, [], '上限提示不 kill 任何 PTY');
    m2.unmount();
    console.log('ok - tab 上限 4 / 既有提示文案 / 重开恢复');
  }

}

function testRestoreSnapshot(PaneMod) {
  // ④ 坏快照：异会话 id 丢弃、去重、截断 4、active 回退首个、label 按 index 重派生。
  {
    const restore = PaneMod.restoreTerminalTabs;
    const label = (i) => `T${i}`;
    const rec = (id, index, extra = {}) => ({
      id, index, draft: '', historyIndex: null, draftBeforeHistory: '', ...extra,
    });
    const d = restore(undefined, 's1', label);
    eq(d.tabs.map((t) => t.id), ['s1'], '无快照回落默认单 tab');
    eq(d.activeTabId, 's1', '默认 activeTabId = sessionId');
    eq(d.tabs[0].label, 'T1', '默认 label 由 index 派生');

    const mixed = restore({
      activeTabId: 'foreign::tab::2',
      tabs: [
        rec('s1', 1, { draft: 'keep' }),
        rec('foreign', 1),
        rec('foreign::tab::2', 2),
        rec('s1::tab::3', 3),
        rec('s1::tab::3', 3),
        rec('s1::tab::2', 2, { draft: 'two', historyIndex: 1, draftBeforeHistory: 'before' }),
        rec('s1::tab::4', 4),
        rec('s1::tab::5', 5),
      ],
    }, 's1', label);
    eq(mixed.tabs.map((t) => t.id), ['s1', 's1::tab::3', 's1::tab::2', 's1::tab::4'], '只留本会话合法 id、去重、截断到 4');
    eq(mixed.tabs.map((t) => t.index), [1, 3, 2, 4], 'index 以合法 id 解析为准');
    eq(mixed.activeTabId, 's1', 'activeTabId 不在列表回退首个');
    eq(mixed.tabs[0].draft, 'keep', '合法草稿保留');
    eq(mixed.tabs[2].draft, 'two', 'tab2 草稿保留');
    eq(mixed.tabs[2].historyIndex, 1, 'tab2 historyIndex 保留');
    eq(mixed.tabs[2].draftBeforeHistory, 'before', 'tab2 draftBeforeHistory 保留');
    eq(mixed.tabs[0].label, 'T1', 'label 按 index 重派生');

    const kept = restore({
      activeTabId: 's1::tab::3',
      tabs: [rec('s1', 1), rec('s1::tab::3', 3)],
    }, 's1', label);
    eq(kept.activeTabId, 's1::tab::3', '合法 activeTabId 保留');
    const foreign = restore({
      activeTabId: 'other',
      tabs: [rec('other', 1), rec('other::tab::2', 2)],
    }, 's1', label);
    eq(foreign.tabs.map((t) => t.id), ['s1'], '全部异会话时回落默认 tab');
    console.log('ok - 坏快照恢复：属主校验 / 去重 / 上限 / active 回退');
  }

}

function testSourceWiring() {
  // ⑤ 源码接线：Pane 读写 registry 快照、关闭清快照、Render 传 key、registry 不碰 bridge。
  {
    const pane = readFileSync(resolve(here, 'components', 'TerminalSessionPane.tsx'), 'utf8');
    const render = readFileSync(resolve(here, '..', 'pages', 'LocalWorkbenchRender.tsx'), 'utf8');
    const registry = readFileSync(resolve(here, 'terminalSessionRegistry.ts'), 'utf8');
    ok(pane.includes('registry.getTabs(tabStateKey)'), 'Pane 挂载从 registry 读取 tab 快照');
    ok(pane.includes('registry.saveTabs(tabStateKey'), 'Pane 状态变更回写 tab 快照');
    ok(pane.includes('registry.releaseTabs(tabStateKey)'), 'Pane 关闭最后 tab 清快照');
    ok(pane.includes('restoreTerminalTabs('), 'Pane 恢复前校验快照');
    ok(pane.includes('snapshotTerminalTabs('), 'Pane 保存前生成快照');
    ok(registry.includes('getTabs(key: string)'), 'registry 提供 getTabs');
    ok(registry.includes('saveTabs(key: string'), 'registry 提供 saveTabs');
    ok(registry.includes('releaseTabs(key: string'), 'registry 提供 releaseTabs');
    ok(!/killTerminal|electronAPI|window\./.test(registry), 'registry 不接触 bridge，不做任何 kill');
    ok(/<TerminalSessionPane\s[^>]*\bkey=\{/.test(render), 'LocalWorkbenchRender 为 Pane 传 key（按会话 remount）');
    ok(/<TerminalSessionPane\s[^>]*\bsessionId=\{c\.activeSession\.id\}/.test(render), 'Pane 仍以当前会话 id 渲染');
    ok(pane.includes("data-testid=\"wb-terminal-tabs\"") && pane.includes("data-testid=\"wb-terminal-tab\"")
      && pane.includes("data-testid=\"wb-terminal-tab-new\"") && pane.includes("data-testid=\"wb-terminal-tab-close\"")
      && pane.includes("data-testid=\"wb-terminal-input\""), '既有 tab / 输入 testid 未变');
    console.log('ok - 源码接线：registry 快照读写 / 关闭清快照 / Render key / 既有 testid');
  }
}

async function main() {
  const reactStub = {
    __esModule: true, default: React, createElement: React.createElement,
    useState: (...a) => globalThis.__terminalTabsRunner.hooks.useState(...a),
    useEffect: (...a) => globalThis.__terminalTabsRunner.hooks.useEffect(...a),
    useRef: (...a) => globalThis.__terminalTabsRunner.hooks.useRef(...a),
    useCallback: (...a) => globalThis.__terminalTabsRunner.hooks.useCallback(...a),
    useMemo: (...a) => globalThis.__terminalTabsRunner.hooks.useMemo(...a),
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
  const PaneMod = loadTs(resolve(here, 'components', 'TerminalSessionPane.tsx'), {
    react: reactStub,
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
  });
  const Pane = PaneMod.default;

  function mount(props) {
    const runner = makeRunner();
    globalThis.__terminalTabsRunner = runner;
    let tree = runner.render(Pane, props);
    const cleanups = [runner.flush()];
    return {
      runner,
      get tree() { return tree; },
      render() { tree = runner.render(Pane, props); cleanups.push(runner.flush()); return tree; },
      async settle() { await tick(); tree = runner.render(Pane, props); cleanups.push(runner.flush()); return tree; },
      unmount() { for (const fn of cleanups.splice(0)) fn(); },
    };
  }

  testRegistryTabSnapshots();
  await testTabsPersistence(mount);
  await testTabLimit(mount);
  testRestoreSnapshot(PaneMod);
  testSourceWiring();
}

await main();
console.log(`terminal-tabs selftest: all checks passed (${checks} checks)`);
