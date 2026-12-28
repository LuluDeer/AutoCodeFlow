/**
 * R32 性能/信任边界自检：命令中心工作区文件只传 sessionId、缺 sessionId 不发请求，
 * 本地正文索引预建一次 + 与 200ms 防抖的远端搜索合并。
 * 运行：node src/renderer/components/command-center/command-center-r32-perf.selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const ts = require(resolve(here, '../../../../node_modules/typescript'));

let checks = 0;
const eq = (got, want, msg) => { checks += 1; assert.deepStrictEqual(got, want, msg); };
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const flushMicrotasks = async () => {
  for (let i = 0; i < 16; i += 1) await Promise.resolve();
};

function loadTs(rel, deps = {}) {
  const file = resolve(here, rel);
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
    },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`command-center r32 selftest: 未注入依赖 ${spec}（${rel}）`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

globalThis.window = {
  electronAPI: {},
  dispatchEvent: () => true,
  sessionStorage: { getItem: () => null },
};
globalThis.localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};
globalThis.requestAnimationFrame = (fn) => { fn(); return 1; };
globalThis.CustomEvent = class CustomEvent {
  constructor(type, init) { this.type = type; this.detail = init?.detail; }
};
Object.defineProperty(globalThis, 'navigator', {
  value: { platform: 'MacIntel', userAgent: '' },
  configurable: true,
  writable: true,
});

/**
 * 带 deps 缓存的 hooks 运行器：useMemo 只有依赖变化才重算（R30 的 stub 每次渲染都重算，
 * 无法证明 memo 生效）；useEffect 同样按 deps 判断是否重跑。
 */
function makeHookRunner() {
  const slots = [];
  let index = 0;
  let effects = [];
  const ReactStub = {
    createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children } }),
    useState(initial) {
      const at = index++;
      if (!(at in slots)) slots[at] = { value: typeof initial === 'function' ? initial() : initial };
      return [slots[at].value, (next) => {
        slots[at].value = typeof next === 'function' ? next(slots[at].value) : next;
      }];
    },
    useRef(initial) {
      const at = index++;
      if (!(at in slots)) slots[at] = { current: initial };
      return slots[at];
    },
    useEffect(fn, deps) {
      const at = index++;
      const prev = slots[at];
      const same = Boolean(prev) && Array.isArray(prev.deps) && Array.isArray(deps)
        && prev.deps.length === deps.length && deps.every((value, i) => Object.is(value, prev.deps[i]));
      if (!same) effects.push({ at, fn, deps });
    },
    useMemo(fn, deps) {
      const at = index++;
      const prev = slots[at];
      const same = Boolean(prev) && Array.isArray(prev.deps) && Array.isArray(deps)
        && prev.deps.length === deps.length && deps.every((value, i) => Object.is(value, prev.deps[i]));
      if (same) return prev.value;
      const value = fn();
      slots[at] = { value, deps };
      return value;
    },
    useCallback(fn, deps) {
      return ReactStub.useMemo(() => fn, deps);
    },
  };
  ReactStub.default = ReactStub;
  return {
    React: ReactStub,
    render(fn) { index = 0; effects = []; return fn(); },
    flush() {
      const pending = effects;
      effects = [];
      for (const { at, fn, deps } of pending) {
        if (slots[at]?.cleanup) slots[at].cleanup();
        const cleanup = fn();
        slots[at] = { ...(slots[at] ?? {}), deps, cleanup };
      }
    },
  };
}

function findAll(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) findAll(item, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  const children = node.props?.children;
  for (const child of Array.isArray(children) ? children : [children]) findAll(child, predicate, out);
  return out;
}
const findFirst = (node, predicate) => findAll(node, predicate)[0] ?? null;
const groupsOf = (tree) => findAll(
  tree,
  (node) => typeof node.props?.title === 'string' && Array.isArray(node.props?.items),
);
const groupByTitle = (tree, title) => groupsOf(tree).find((group) => group.props.title === title);

const data = loadTs('data.ts');

// ① 预建小写索引：命中口径、顺序、上限与旧 searchTranscript 逐字等价；查询期不再碰原始会话。
{
  const sessions = [
    { id: 's1', title: 'Alpha', transcript: ['session notes here', 'the needle lives here'] },
    { id: 's2', title: 'Beta', messages: [{ role: 'user', content: 'nothing' }, { role: 'assistant', content: 'NEEDLE uppercase' }] },
    { id: 's3', title: 'Gamma' },
    { id: 's4', title: 'Delta', goal: '目标 needle', summary: '摘要 need' },
    { id: 's5', title: 'Epsilon', lastMessage: 'last needle' },
  ];
  const index = data.buildTranscriptIndex(sessions);
  eq(index.map((entry) => entry.sessionId), ['s1', 's2', 's4', 's5'], '索引按会话顺序跳过无正文会话');
  eq(index[0].lowered, index[0].lines.map((line) => line.toLowerCase()), '索引预建小写行');
  eq(index[0].lines[1], 'the needle lives here', '索引保留原始大小写行');
  eq(data.searchTranscriptIndex(index, 'needle').map((hit) => hit.sessionId), ['s1', 's2', 's4', 's5'],
    '索引命中 transcript/messages/goal/summary/lastMessage');
  ok(data.searchTranscriptIndex(index, 'NEEDLE')[1].snippet.includes('NEEDLE'), 'snippet 保留原始大小写');
  eq(data.searchTranscriptIndex(index, 'needle')[1].snippet,
    data.searchTranscript(sessions, 'needle')[1].snippet, '索引与旧实现片段一致');
  eq(data.searchTranscriptIndex(index, ''), [], '空查询无命中');
  eq(data.searchTranscriptIndex(index, '不存在的词'), [], '无关词无命中');
  eq(data.searchTranscriptIndex(index, '摘要').map((hit) => hit.sessionId), ['s4'], '中文查询命中 summary');
  for (const q of ['needle', 'NEEDLE', 'session', '摘要', 'last', 'zzz', '  needle  ']) {
    eq(data.searchTranscriptIndex(index, q), data.searchTranscript(sessions, q), `索引与 searchTranscript 等价：${q}`);
  }
  const many = Array.from({ length: 25 }, (_, i) => ({ id: `m${i}`, title: `M${i}`, transcript: ['needle'] }));
  eq(data.searchTranscriptIndex(data.buildTranscriptIndex(many), 'needle').length, 20, '索引命中封顶 RESULT_LIMIT');

  let reads = 0;
  const guarded = [{
    id: 'g1',
    title: 'G',
    get transcript() { reads += 1; return ['needle text']; },
  }];
  const guardedIndex = data.buildTranscriptIndex(guarded);
  eq(reads, 1, '建索引时读取原始文本一次');
  for (let i = 0; i < 100; i += 1) data.searchTranscriptIndex(guardedIndex, 'needle');
  eq(reads, 1, '查询期不再读取原始会话文本');
}

// ② CommandCenter：同 sessions 引用下按键不重建索引；本地命中立即可见；远端仍 200ms 防抖后发一次。
{
  const i18nStub = { resolveRendererLocale: () => 'zh' };
  const texts = loadTs('texts.ts', { '../../i18n': i18nStub });
  const platform = loadTs('../../shortcuts/platform.ts');
  const lucideStub = new Proxy({}, {
    get: (_target, name) => (props) => ({ type: 'icon', props: { name, ...props } }),
  });
  const uiStub = {
    Dialog: (props) => ({ type: 'dialog', props }),
    DialogContent: (props) => ({ type: 'dialog-content', props }),
    DialogTitle: (props) => ({ type: 'dialog-title', props }),
    Kbd: (props) => ({ type: 'kbd', props }),
    cn: (...parts) => parts.filter(Boolean).join(' '),
  };
  const actions = loadTs('actions.ts', {
    'lucide-react': lucideStub,
    '../../shortcuts/platform': platform,
    './texts': texts,
  });
  const conversationFindRequest = loadTs('../../local-agent/conversation/conversation-find-request.ts');
  const tabSwitch = loadTs('../../tab-switch.ts');
  const deepLink = loadTs('history-deep-link.ts', { '../../tab-switch': tabSwitch });
  const historySearch = loadTs('history-search.ts');
  const rowStub = {
    PaletteGroup: (props) => ({ type: 'group', props }),
    EmptyState: (props) => ({ type: 'empty', props }),
    TranscriptSearchNotice: (props) => ({ type: 'notice', props }),
  };

  let indexBuilds = 0;
  const searchQueries = [];
  let legacyCalls = 0;
  const countingData = {
    ...data,
    buildTranscriptIndex: (sessions) => { indexBuilds += 1; return data.buildTranscriptIndex(sessions); },
    searchTranscriptIndex: (index, q) => { searchQueries.push(q); return data.searchTranscriptIndex(index, q); },
    searchTranscript: (sessions, q) => { legacyCalls += 1; return data.searchTranscript(sessions, q); },
  };

  const runner = makeHookRunner();
  const filesHook = { useWorkspaceFiles: () => ({ files: [], error: false }) };
  const ccDeps = {
    react: runner.React,
    'lucide-react': lucideStub,
    '../../ui': uiStub,
    './actions': actions,
    './data': countingData,
    '../../local-agent/api': { searchSessions: async () => [] },
    '../../local-agent/conversation/conversation-find-request': conversationFindRequest,
    './PaletteRow': rowStub,
    './texts': texts,
    './useWorkspaceFiles': filesHook,
    './history-deep-link': deepLink,
    './history-search': historySearch,
  };
  const cc = loadTs('CommandCenter.tsx', ccDeps);

  const sessions = [
    { id: 's1', title: 'Alpha', workspaceRoot: '/w', status: 'idle', transcript: ['the needle lives here'] },
    { id: 's2', title: 'Beta', workspaceRoot: '/w', status: 'idle', transcript: ['NEEDLE uppercase'] },
    { id: 's3', title: 'Gamma', workspaceRoot: '/w', status: 'idle', goal: '目标 needle' },
  ];
  const props = {
    open: true,
    onOpenChange: () => {},
    activeTab: 'workbench',
    themeMode: 'system',
    onSelectTab: () => {},
    onNewWorkbenchSession: () => {},
    onCycleTheme: () => {},
    onToggleSidebar: () => {},
    sessions,
    onOpenSession: () => {},
    onOpenFile: () => {},
  };
  const remoteCalls = [];
  globalThis.window.electronAPI = {
    searchSessions: async (query) => {
      remoteCalls.push(query);
      return [{ sessionId: 'remote-1', title: '远端', snippet: `远端 ${query}` }];
    },
  };

  let tree = runner.render(() => cc.default(props));
  runner.flush();
  eq(indexBuilds, 1, '首渲染建索引一次');
  eq(searchQueries.length, 0, '空查询不查索引');

  const inputOf = (t) => findFirst(t, (node) => node.type === 'input');
  const localMs = cc.LOCAL_TRANSCRIPT_DEBOUNCE_MS;
  eq(localMs, 120, 'R33：本地正文检索防抖 120ms');
  inputOf(tree).props.onChange({ target: { value: 'needle' } });
  tree = runner.render(() => cc.default(props));
  runner.flush();
  eq(indexBuilds, 1, '同 sessions 引用下按键不重建索引');
  eq(searchQueries.length, 0, 'R33：防抖窗口内不扫索引（旧实现每键全扫）');
  ok(!groupByTitle(tree, '正文匹配'), 'R33：防抖窗口内不展示旧 query 的本地命中');
  eq(remoteCalls, [], '远端请求仍在 200ms 防抖窗口内未发');

  await sleep(localMs + 30);
  tree = runner.render(() => cc.default(props));
  runner.flush();
  eq(searchQueries.at(-1), 'needle', '按小写 query 查预建索引');
  eq(searchQueries.length, 1, 'R33：一次停顿只扫一次索引');
  eq(legacyCalls, 0, 'CommandCenter 不再调用每键重扫的 searchTranscript');
  let group = groupByTitle(tree, '正文匹配');
  ok(Boolean(group), '本地索引命中在防抖后可见');
  eq(group.props.items.map((item) => item.id), ['transcript:s1', 'transcript:s2', 'transcript:s3'],
    '索引命中按会话顺序');
  eq(remoteCalls, [], '远端请求仍在 200ms 防抖窗口内未发');

  const queriesAfterFirst = searchQueries.length;
  tree = runner.render(() => cc.default(props));
  eq(searchQueries.length, queriesAfterFirst, '同 query 重渲染复用 memo/缓存结果');
  eq(indexBuilds, 1, '重渲染不重建索引');

  await sleep(120);
  tree = runner.render(() => cc.default(props));
  eq(remoteCalls, ['needle'], '200ms 防抖后只发一次远端请求');
  group = groupByTitle(tree, '正文匹配');
  eq(group.props.items.map((item) => item.id),
    ['transcript:remote-1', 'transcript:s1', 'transcript:s2', 'transcript:s3'], '远端优先合并本地索引命中');

  // R33：连续键入（needle2 → uppercase）窗口内只扫最后停下的 query，中间 query 不扫描。
  inputOf(tree).props.onChange({ target: { value: 'needle2' } });
  tree = runner.render(() => cc.default(props));
  runner.flush();
  inputOf(tree).props.onChange({ target: { value: 'uppercase' } });
  tree = runner.render(() => cc.default(props));
  runner.flush();
  eq(searchQueries.length, queriesAfterFirst, 'R33：连续键入窗口内不扫描任何中间 query');
  ok(!groupByTitle(tree, '正文匹配'), 'R33：旧 query 的命中不冒充新 query（过期结果丢弃）');
  eq(remoteCalls, ['needle'], '换 query 后远端仍在防抖窗口内');

  await sleep(localMs + 30);
  tree = runner.render(() => cc.default(props));
  runner.flush();
  eq(searchQueries.at(-1), 'uppercase', 'R33：防抖后只扫最后停下的 query');
  eq(searchQueries.length, queriesAfterFirst + 1, 'R33：连续键入只产生一次索引扫描');
  group = groupByTitle(tree, '正文匹配');
  eq(group.props.items.map((item) => item.id), ['transcript:s2'], '新 query 只命中对应会话');
  eq(indexBuilds, 1, '换 query 仍不重建索引');
  eq(remoteCalls, ['needle'], '换 query 后远端仍在防抖窗口内');
  await sleep(120);
  tree = runner.render(() => cc.default(props));
  eq(remoteCalls, ['needle', 'uppercase'], '新 query 防抖后发一次');

  // R33：回到检索过的 query → 命中命中缓存（不重扫），结果立即出现。
  const queriesBeforeCacheHit = searchQueries.length;
  inputOf(tree).props.onChange({ target: { value: 'needle' } });
  tree = runner.render(() => cc.default(props));
  runner.flush();
  tree = runner.render(() => cc.default(props));
  eq(searchQueries.length, queriesBeforeCacheHit, 'R33：已检索过的 query 命中缓存不重扫');
  group = groupByTitle(tree, '正文匹配');
  ok(Boolean(group) && group.props.items.some((item) => item.id === 'transcript:s1'),
    'R33：缓存命中结果立即可见');

  const nextSessions = [
    ...sessions,
    { id: 's4', title: 'Delta', workspaceRoot: '/w', status: 'idle', transcript: ['uppercase extra'] },
  ];
  inputOf(tree).props.onChange({ target: { value: 'uppercase' } });
  tree = runner.render(() => cc.default({ ...props, sessions: nextSessions }));
  runner.flush();
  eq(indexBuilds, 2, 'sessions 引用变化时重建索引一次');
  eq(searchQueries.length, queriesBeforeCacheHit, 'R33：新 index 防抖窗口内不扫');
  await sleep(localMs + 30);
  tree = runner.render(() => cc.default({ ...props, sessions: nextSessions }));
  runner.flush();
  eq(searchQueries.length, queriesBeforeCacheHit + 1, 'R33：sessions 变化后缓存失效，按新索引重扫一次');
  group = groupByTitle(tree, '正文匹配');
  ok(group.props.items.some((item) => item.id === 'transcript:s4'), '新 sessions 的索引命中新会话');

  // 未激活/无查询时 hits 返回同一空数组引用，避免下游 memo 每次失效。
  {
    const hookRunner = makeHookRunner();
    const { useSessionSearch } = loadTs('CommandCenter.tsx', { ...ccDeps, react: hookRunner.React });
    let state = hookRunner.render(() => useSessionSearch(false, ''));
    hookRunner.flush();
    const first = state;
    state = hookRunner.render(() => useSessionSearch(false, ''));
    eq(state.status, 'idle', '关闭时为 idle');
    eq(state.hits, first.hits, '关闭时 hits 引用稳定');
    state = hookRunner.render(() => useSessionSearch(false, 'needle'));
    eq(state.hits, first.hits, '未激活时 hits 与空数组同引用');
  }
  // R33：本地检索未激活/空 query 时同样复用空数组引用。
  {
    const hookRunner = makeHookRunner();
    const { useLocalTranscriptSearch } = loadTs('CommandCenter.tsx', { ...ccDeps, react: hookRunner.React });
    const emptyIndex = data.buildTranscriptIndex([]);
    let hits = hookRunner.render(() => useLocalTranscriptSearch(false, '', emptyIndex));
    hookRunner.flush();
    const firstHits = hits;
    hits = hookRunner.render(() => useLocalTranscriptSearch(false, 'needle', emptyIndex));
    eq(hits, firstHits, 'R33：未激活时 hits 与空数组同引用');
    hits = hookRunner.render(() => useLocalTranscriptSearch(true, '   ', emptyIndex));
    eq(hits, firstHits, 'R33：空 query 时 hits 与空数组同引用');
  }
}

// ③ useWorkspaceFiles：只传 {sessionId}，缺 sessionId 不发请求并报错；root 仅用于展示归一。
{
  const harness = makeHookRunner();
  const wf = loadTs('useWorkspaceFiles.ts', { react: harness.React, './data': data });
  const calls = [];
  let response = () => ({ ok: true, data: ['src/a.ts', '/etc/passwd', 'src/b.ts'] });
  globalThis.window.electronAPI = {
    listWorkspaceFiles: async (input) => {
      calls.push(input);
      return response(input);
    },
  };
  const render = (sessions, enabled) => harness.render(() => wf.useWorkspaceFiles(sessions, enabled));
  const s1 = [{ id: 'sess-1', title: 'A', workspaceRoot: '/w' }];
  let state = render(s1, true);
  harness.flush();
  await flushMicrotasks();
  state = render(s1, true);
  eq(calls.length, 1, '有 sessionId 时发一次请求');
  eq(calls[0], { sessionId: 'sess-1' }, 'payload 只传 sessionId');
  eq(Object.keys(calls[0]), ['sessionId'], '不自报 workspaceRoot/root');
  eq(state.files.map((file) => file.path), ['src/a.ts', 'src/b.ts'], '绝对路径仍被 normalizeWorkspaceFiles 拒收');
  eq(state.files[0].root, '/w', '展示 root 仍来自本地 workspaceRoot');
  eq(state.error, false, '成功无错误态');

  const s2 = [{ id: 'sess-2', title: 'B', workspaceRoot: '/w2' }];
  state = render(s2, true);
  harness.flush();
  await flushMicrotasks();
  state = render(s2, true);
  eq(calls[1], { sessionId: 'sess-2' }, '切换会话后按新 sessionId 请求');
  eq(state.files[0].root, '/w2', '新会话展示 root 更新');

  const callsBeforeNoId = calls.length;
  for (const sessions of [
    [{ id: '', title: 'NoId', workspaceRoot: '/w3' }],
    [{ title: 'MissingId', workspaceRoot: '/w3' }],
    [{ id: '   ', title: 'BlankId', workspaceRoot: '/w3' }],
  ]) {
    state = render(sessions, true);
    harness.flush();
    await flushMicrotasks();
    state = render(sessions, true);
    eq(calls.length, callsBeforeNoId, '缺 sessionId 不发请求（不回退自报 root）');
    eq(state.files, [], '缺 sessionId 不显示旧列表');
    eq(state.error, true, '缺 sessionId 上报错误态');
  }

  state = render([{ id: 'sess-3', title: 'C' }], true);
  harness.flush();
  await flushMicrotasks();
  state = render([{ id: 'sess-3', title: 'C' }], true);
  eq(calls.length, callsBeforeNoId, '无 workspaceRoot 不请求');
  eq(state.error, false, '无 workspaceRoot 不报错误态');

  response = () => ({ ok: false, error: 'denied' });
  state = render(s1, true);
  harness.flush();
  await flushMicrotasks();
  state = render(s1, true);
  eq(calls.at(-1), { sessionId: 'sess-1' }, '失败重试仍是同一 sessionId payload');
  eq(state.files, [], 'ok:false 后列表为空');
  eq(state.error, true, 'ok:false 报告错误态');

  response = () => { throw new Error('ipc down'); };
  state = render(s1, false);
  harness.flush();
  state = render(s1, true);
  harness.flush();
  await flushMicrotasks();
  state = render(s1, true);
  eq(calls.at(-1), { sessionId: 'sess-1' }, 'reject 分支同样只传 sessionId');
  eq(state.files, [], 'reject 时清空旧列表');
  eq(state.error, true, 'reject 报告错误态');

  globalThis.window.electronAPI = {};
  state = render(s1, false);
  harness.flush();
  state = render(s1, true);
  harness.flush();
  await flushMicrotasks();
  state = render(s1, true);
  eq(state.files, [], '缺桥降级为空列表');
  eq(state.error, false, '缺桥不报错误态');

  globalThis.window.electronAPI = {
    listWorkspaceFiles: async (input) => { calls.push(input); return { ok: true, data: ['src/a.ts'] }; },
  };
  const callsBeforeDisabled = calls.length;
  state = render(s1, false);
  harness.flush();
  await flushMicrotasks();
  state = render(s1, false);
  eq(calls.length, callsBeforeDisabled, '未启用不发请求');
  eq(state.files, [], '未启用清空列表');
  eq(state.error, false, '未启用清除错误态');
  for (const payload of calls) {
    eq(Object.keys(payload), ['sessionId'], '所有请求 payload 仅有 sessionId');
    ok(!('workspaceRoot' in payload) && !('root' in payload), '请求从不携带 renderer 自报 root');
  }

  const hookSource = readFileSync(resolve(here, 'useWorkspaceFiles.ts'), 'utf8');
  ok(hookSource.includes('list({ sessionId })'), 'hook 只以 { sessionId } 调桥');
  ok(!hookSource.includes('list({ workspaceRoot'), '不再以自报 workspaceRoot 调桥');
  const ipcSource = readFileSync(resolve(here, '../../../main/local-agent/ipc.ts'), 'utf8');
  ok(ipcSource.includes("localAgentString(value.sessionId, 'sessionId')"), '主进程 listWorkspaceFiles 仍强制 sessionId');
  const preloadSource = readFileSync(resolve(here, '../../../preload/index.ts'), 'utf8');
  ok(preloadSource.includes('sessionId: asString(value.sessionId, 256)'), 'preload 透传有界 sessionId');
}

console.log(`COMMAND CENTER R32 PERF SELFTEST: ${checks} checks passed`);
