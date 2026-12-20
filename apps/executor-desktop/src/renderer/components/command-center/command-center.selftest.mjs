/**
 * S7 命令中心自检：纯函数 + 组件浅渲染（TS → CJS，依赖显式注入）。
 * 运行：node apps/executor-desktop/src/renderer/components/command-center/command-center.selftest.mjs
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
    throw new Error(`command-center selftest: 未注入依赖 ${spec}（${rel}）`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

const emitted = [];
const store = new Map();
let selectedSessionId = '';
globalThis.window = {
  electronAPI: {},
  dispatchEvent: (event) => { emitted.push(event); return true; },
  sessionStorage: {
    getItem: (key) => (key === 'localwb.v1.selected' && selectedSessionId ? selectedSessionId : null),
  },
};
globalThis.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => { store.set(key, String(value)); },
  removeItem: (key) => { store.delete(key); },
};
globalThis.requestAnimationFrame = (fn) => { fn(); return 1; };
globalThis.CustomEvent = class CustomEvent {
  constructor(type, init) { this.type = type; this.detail = init?.detail; }
};
let locale = 'zh';
const setNavigator = (platform) => {
  Object.defineProperty(globalThis, 'navigator', {
    value: { platform, userAgent: '' },
    configurable: true,
    writable: true,
  });
};
setNavigator('MacIntel');
const i18nStub = { resolveRendererLocale: () => locale };

const platform = loadTs('../../shortcuts/platform.ts');
const texts = loadTs('texts.ts', { '../../i18n': i18nStub });
const data = loadTs('data.ts');

// ① 平台展示：macOS ⌘ / 其它 Ctrl；运行期读取，不缓存首次 platform。
{
  eq(platform.primaryModifier(), '⌘', 'Mac 修饰键');
  eq(platform.shortcutLabel('1'), '⌘1', 'Mac 页面快捷键');
  setNavigator('Win32');
  eq(platform.primaryModifier(), 'Ctrl', 'Windows 修饰键');
  eq(platform.shortcutLabel('K'), 'CtrlK', 'Windows 搜索快捷键');
  setNavigator('MacIntel');
}

// ② 局部双语表：键集一致、插值可解析、缺键回退（键名由类型收口）。
{
  eq(Object.keys(texts.CC_TEXTS_ZH).sort(), Object.keys(texts.CC_TEXTS_EN).sort(), 'zh/en 键集一致');
  ok(texts.tCC('palette.title').includes('命令'), '中文标题');
  locale = 'en';
  eq(texts.tCC('cc.tab.tasks'), 'Tasks', '英文范围 tab');
  eq(texts.tCC('palette.emptyHint', 'x'), 'Nothing matches “x”', '英文插值');
  locale = 'zh';
  eq(texts.tCC('cc.task.status', 'running'), '状态：running', '中文插值');
}

// ③ 前缀 / 正文检索 / 文件归一 / 历史隔离。
{
  eq(data.scopeFromQuery('>new'), { scope: 'actions', query: 'new' }, '> 仅操作');
  eq(data.scopeFromQuery('# 任务'), { scope: 'tasks', query: '任务' }, '# 仅任务');
  eq(data.scopeFromQuery('@src/a'), { scope: 'files', query: 'src/a' }, '@ 仅文件');
  eq(data.scopeFromQuery('  plain  '), { scope: 'all', query: 'plain' }, '无前缀归 All');
  const sessions = [
    { id: 's1', title: 'Alpha', transcript: ['session notes here', 'the needle lives here'] },
    { id: 's2', title: 'Beta', messages: [{ role: 'user', content: 'nothing' }, { role: 'assistant', content: 'NEEDLE uppercase' }] },
    { id: 's3', title: 'Gamma' },
  ];
  const hits = data.searchTranscript(sessions, 'needle');
  eq(hits.map((hit) => hit.sessionId), ['s1', 's2'], '正文命中按会话顺序');
  ok(hits[0].snippet.includes('needle'), '片段含关键词');
  ok(/needle/i.test(hits[1].snippet), 'messages.content 也参与检索');
  eq(data.searchTranscript(sessions, ''), [], '空查询无正文命中');
  eq(data.normalizeWorkspaceFiles(['src/a.ts', '/etc/passwd', 'C:\\x\\y.ts', 'a/../b.ts', 42], '/w').map((f) => f.path), ['src/a.ts'], '非法路径拒收');

  const recentSessions = [
    { id: 's1', title: 'Alpha', changedFiles: ['src/a.ts', 'src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'] },
    { id: 's2', title: 'Beta', changedFiles: ['src/other.ts'] },
  ];
  eq(data.recentChangedFiles(recentSessions, 's1').map((f) => f.path), ['src/a.ts', 'src/b.ts', 'src/c.ts'], 'recentChangedFiles 去重后取前 3');
  eq(data.recentChangedFiles(recentSessions, 's1').map((f) => f.label), ['a.ts', 'b.ts', 'c.ts'], 'recentChangedFiles label 用 basename');
  eq(data.recentChangedFiles(recentSessions, 's2').map((f) => f.path), ['src/other.ts'], 'recentChangedFiles 按 activeSessionId 选当前会话');
  eq(data.recentChangedFiles(recentSessions).map((f) => f.path), ['src/a.ts', 'src/b.ts', 'src/c.ts'], 'recentChangedFiles 缺省取首个有 changedFiles 的会话');
  eq(data.recentChangedFiles(recentSessions, 'missing').map((f) => f.path), ['src/a.ts', 'src/b.ts', 'src/c.ts'], 'recentChangedFiles active 未命中回落');
  eq(data.recentChangedFiles([{ id: 'x', title: 'X' }, { id: 'y', title: 'Y', changedFiles: ['lib/y.ts'] }]).map((f) => f.path), ['lib/y.ts'], 'recentChangedFiles 跳过无 changedFiles 的会话');
  eq(data.recentChangedFiles([]), [], 'recentChangedFiles 空会话返回 []');

  const wKey = data.historyKey('/workspace/one');
  const otherKey = data.historyKey('/workspace/two');
  eq(data.readHistory(wKey), [], '初始无历史');
  data.pushHistory(wKey, { id: 'action-new-session', label: 'New', query: '>new', scope: 'actions' });
  eq(data.readHistory(wKey).length, 1, '成功执行写入历史');
  eq(store.has(otherKey), false, 'workspace 隔离');
  for (let i = 0; i < 25; i += 1) {
    data.pushHistory(wKey, { id: `x${i}`, label: `X${i}`, query: '', scope: 'all' });
  }
  eq(data.readHistory(wKey).length, 20, '历史封顶 20');
  eq(data.removeHistory(wKey, 'x0').some((item) => item.id === 'x0'), false, '单条移除');
  eq(data.clearHistory(wKey), [], '清空历史');

  emitted.length = 0;
  data.dispatchAcfEvent('acf:focus-session', { sessionId: 's1', snippet: 'hit' });
  eq(emitted.at(-1).type, 'acf:focus-session', '事件名');
  eq(emitted.at(-1).detail, { sessionId: 's1', snippet: 'hit' }, '事件 detail');
}

// ④ 组件浅渲染：范围 tab / 前缀 / 键盘 / IME / 回调优先 / 事件兜底 / 历史 chip。
{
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
  const actionTabs = [];
  const staticList = actions.staticEntries({
    activeTab: 'workbench', themeMode: 'system',
    onSelectTab: (tab) => actionTabs.push(tab),
    onNewWorkbenchSession: () => {}, onCycleTheme: () => {}, onToggleSidebar: () => {},
  });
  eq(staticList.length, 13, '静态命令 13 条（含 terminal/inspector/openSettings）');
  eq(staticList.filter((entry) => entry.group === 'suggested').map((entry) => entry.id), ['action-new-session'], 'suggested 组');
  eq(staticList.filter((entry) => entry.group === 'panels').map((entry) => entry.id), ['action-sidebar', 'action-terminal', 'action-inspector'], 'panels 组');
  eq(staticList.filter((entry) => entry.group === 'configure').map((entry) => entry.id), ['action-theme', 'action-open-settings'], 'configure 组');
  eq(staticList.filter((entry) => entry.group === 'nav').length, 7, 'nav 组仍 7 条');
  const terminalEntry = staticList.find((entry) => entry.id === 'action-terminal');
  const inspectorEntry = staticList.find((entry) => entry.id === 'action-inspector');
  const settingsEntry = staticList.find((entry) => entry.id === 'action-open-settings');
  ok(terminalEntry.keywords.includes('terminal') && terminalEntry.keywords.includes('终端'), 'terminal 关键词中英');
  ok(inspectorEntry.keywords.includes('inspector') && inspectorEntry.keywords.includes('详情'), 'inspector 关键词中英');
  ok(settingsEntry.keywords.includes('settings') && settingsEntry.keywords.includes('设置'), 'settings 关键词中英');
  settingsEntry.onSelect();
  eq(actionTabs.at(-1), 'config', '打开系统设置 → onSelectTab(config)');
  const clickedSelectors = [];
  globalThis.document = { querySelector: (selector) => ({ click: () => clickedSelectors.push(selector) }) };
  terminalEntry.onSelect();
  inspectorEntry.onSelect();
  eq(clickedSelectors, ['[data-testid="wb-terminal-toggle"]', '[data-testid="wb-inspector-toggle"]'], '终端/详情命令点既有按钮');

  const rowStub = {
    PaletteGroup: (props) => ({ type: 'group', props }),
    EmptyState: (props) => ({ type: 'empty', props }),
  };
  const filesHook = { useWorkspaceFiles: () => [{ path: 'src/a.ts', label: 'a.ts', root: '/w' }] };

  function makeRunner() {
    const slots = [];
    const effects = [];
    let hookIndex = 0;
    const ReactStub = {
      createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children } }),
      useState(initial) {
        const idx = hookIndex++;
        const slot = slots[idx] ?? (slots[idx] = { value: typeof initial === 'function' ? initial() : initial });
        return [slot.value, (next) => { slot.value = typeof next === 'function' ? next(slot.value) : next; }];
      },
      useRef(initial) {
        const idx = hookIndex++;
        return slots[idx] ?? (slots[idx] = { current: initial });
      },
      useEffect(fn) { hookIndex += 1; effects.push(fn); },
      useMemo(fn) { hookIndex += 1; return fn(); },
      useCallback(fn) { hookIndex += 1; return fn(); },
    };
    ReactStub.default = ReactStub;
    return {
      React: ReactStub,
      render(Comp, props) {
        hookIndex = 0;
        effects.length = 0;
        return Comp(props);
      },
      flush() {
        const pending = effects.slice();
        effects.length = 0;
        pending.forEach((fn) => fn());
      },
    };
  }

  const runner = makeRunner();
  const ccTabSwitch = loadTs('../../tab-switch.ts');
  const ccDeepLink = loadTs('history-deep-link.ts', { '../../tab-switch': ccTabSwitch });
  const ccHistorySearch = loadTs('history-search.ts');
  const cc = loadTs('CommandCenter.tsx', {
    react: runner.React,
    'lucide-react': lucideStub,
    '../../ui': uiStub,
    './actions': actions,
    './data': data,
    './PaletteRow': rowStub,
    './texts': texts,
    './useWorkspaceFiles': filesHook,
    './history-deep-link': ccDeepLink,
    './history-search': ccHistorySearch,
  });

  function findAll(node, predicate, out = []) {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
      for (const item of node) findAll(item, predicate, out);
      return out;
    }
    if (predicate(node)) out.push(node);
    const children = node.props?.children;
    const list = Array.isArray(children) ? children : [children];
    for (const child of list) findAll(child, predicate, out);
    return out;
  }
  const findFirst = (node, predicate) => findAll(node, predicate)[0] ?? null;
  const inputOf = (tree) => findFirst(tree, (node) => node.type === 'input');
  const groupsOf = (tree) => findAll(
    tree,
    (node) => typeof node.props?.title === 'string' && Array.isArray(node.props?.items),
  );
  const keyEvent = (key, composing = false) => ({
    key,
    preventDefault() {},
    nativeEvent: { isComposing: composing, keyCode: composing ? 229 : 13 },
  });

  const sessions = Array.from({ length: 5 }, (_, i) => ({
    id: `s${i + 1}`,
    title: `Alpha ${i + 1}`,
    workspaceRoot: '/w',
    status: 'idle',
    transcript: i === 0 ? ['the needle lives here'] : [],
    changedFiles: i === 0 ? ['src/recent.ts', 'src/a.ts', 'src/third.ts'] : [],
  }));
  const onOpenSessionCalls = [];
  const onOpenFileCalls = [];
  const closed = [];
  const props = {
    open: true,
    onOpenChange: (value) => closed.push(value),
    activeTab: 'workbench',
    themeMode: 'system',
    onSelectTab: () => {},
    onNewWorkbenchSession: () => {},
    onCycleTheme: () => {},
    onToggleSidebar: () => {},
    sessions,
    onOpenSession: (id) => onOpenSessionCalls.push(id),
    onOpenFile: (path) => onOpenFileCalls.push(path),
  };

  let tree = runner.render(cc.default, props);
  runner.flush();
  eq(findAll(tree, (node) => node.props?.['data-testid']?.startsWith('cc-tab-')).length, 4, '四个范围 tab');
  const homeGroups = groupsOf(tree).map((group) => group.props.title);
  ok(homeGroups.includes('最近任务'), '首页最近任务分组');
  ok(homeGroups.includes('最近变更文件'), '首页最近变更文件分组');
  eq(groupsOf(tree).find((group) => group.props.title === '最近任务').props.items.length, 3, '首页最多 3 条任务');
  eq(groupsOf(tree).find((group) => group.props.title === '最近变更文件').props.items.length, 3, '首页最多 3 个文件');
  eq(homeGroups, ['当前任务最近变更', '最近任务', '最近变更文件', '建议', '页面导航', '面板', '配置'], '首页分组顺序');
  const recentChangesGroup = groupsOf(tree).find((group) => group.props.title === '当前任务最近变更');
  eq(recentChangesGroup.props.items.length, 3, '首页当前任务最近变更最多 3 条');
  eq(recentChangesGroup.props.items.map((entry) => entry.id), ['change:src/recent.ts', 'change:src/a.ts', 'change:src/third.ts'], '最近变更 entry id');
  eq(recentChangesGroup.props.items[0].detail, 'src/recent.ts', '最近变更 detail 为路径');
  recentChangesGroup.props.items[0].onSelect();
  eq(onOpenFileCalls.at(-1), 'src/recent.ts', '最近变更项触发 onOpenFile');

  selectedSessionId = 's2';
  tree = runner.render(cc.default, {
    ...props,
    sessions: [
      { id: 's1', title: 'Alpha 1', changedFiles: ['src/first.ts'] },
      { id: 's2', title: 'Beta', changedFiles: ['src/selected.ts', 'src/selected.ts'] },
    ],
  });
  eq(
    groupsOf(tree).find((group) => group.props.title === '当前任务最近变更').props.items.map((entry) => entry.id),
    ['change:src/selected.ts'],
    'sessionStorage 选中会话 → recent changes 取该会话',
  );
  selectedSessionId = '';
  tree = runner.render(cc.default, props);

  inputOf(tree).props.onChange({ target: { value: '#Alpha 1' } });
  tree = runner.render(cc.default, props);
  eq(findAll(tree, (node) => node.props?.['data-testid']?.startsWith('cc-tab-')).length, 4, 'tab 与前缀共存');
  eq(groupsOf(tree).map((group) => group.props.title), ['任务'], '# 仅出 Tasks');
  inputOf(tree).props.onKeyDown(keyEvent('Enter'));
  eq(onOpenSessionCalls.at(-1), 's1', '任务回车触发 onOpenSession');
  ok(closed.includes(false), '选中后面板关闭');

  const beforeIme = onOpenSessionCalls.length;
  inputOf(tree).props.onCompositionStart();
  tree = runner.render(cc.default, props);
  inputOf(tree).props.onKeyDown(keyEvent('Enter', true));
  eq(onOpenSessionCalls.length, beforeIme, 'IME 组合态不误触 Enter');
  inputOf(tree).props.onCompositionEnd();

  inputOf(tree).props.onChange({ target: { value: 'needle' } });
  tree = runner.render(cc.default, props);
  const transcriptGroup = groupsOf(tree).find((group) => group.props.title === '正文匹配');
  ok(Boolean(transcriptGroup), '正文检索分组出现');
  emitted.length = 0;
  inputOf(tree).props.onKeyDown(keyEvent('Enter'));
  eq(emitted.at(-1).type, 'acf:focus-session', '正文命中 dispatch focus-session');
  ok(emitted.at(-1).detail.snippet.includes('needle'), '正文 detail 带 snippet');

  inputOf(tree).props.onChange({ target: { value: '@a.ts' } });
  tree = runner.render(cc.default, props);
  eq(groupsOf(tree).map((group) => group.props.title), ['文件'], '@ 仅出 Files');
  inputOf(tree).props.onKeyDown(keyEvent('Enter'));
  eq(onOpenFileCalls.at(-1), 'src/a.ts', '文件回车触发 onOpenFile');

  const noCallbacks = { ...props, onOpenSession: undefined, onOpenFile: undefined };
  emitted.length = 0;
  tree = runner.render(cc.default, noCallbacks);
  inputOf(tree).props.onKeyDown(keyEvent('Enter'));
  eq(emitted.at(-1).type, 'acf:open-workspace-file', '无回调时文件走事件兜底');
  eq(emitted.at(-1).detail, { path: 'src/a.ts' }, '文件事件 detail={path}');

  const chip = findFirst(tree, (node) => node.props?.['data-testid']?.startsWith('cc-history-'));
  ok(Boolean(chip), '成功执行后有历史 chip');
  chip.props.onClick();
  tree = runner.render(cc.default, props);
  ok(Boolean(inputOf(tree)), '历史 chip 可恢复查询');

  // ⑤ 历史执行：打开时按需 getHistory（一次）→ 归一/检索/分组/深链选中。
  const historyCalls = [];
  const historyFixtures = [
    {
      executionId: 'exec-20261218-01', taskId: 'task-build-desktop',
      taskName: '桌面端构建与设计系统守卫', status: 'success',
    },
    {
      executionId: 'exec-20261218-02', taskId: 'task-sem-sync',
      taskName: '增量刷新语义代码索引', status: 'failed',
      errorMessage: 'Embedding service unreachable at http://127.0.0.1:1234 (ECONNREFUSED)',
    },
    { executionId: '', taskName: '坏记录（缺 executionId）' },
    null,
    'bad',
  ];
  globalThis.window.electronAPI = {
    getHistory: async () => { historyCalls.push(1); return { records: historyFixtures }; },
  };
  tree = runner.render(cc.default, props);
  runner.flush();
  await new Promise((resolveTick) => setTimeout(resolveTick, 0));
  tree = runner.render(cc.default, props);
  eq(historyCalls.length, 1, '打开面板 → getHistory 只拉一次');
  eq(groupsOf(tree).some((group) => group.props.title === '历史执行'), false, '空查询不展示历史执行');

  inputOf(tree).props.onChange({ target: { value: 'exec-20261218-02' } });
  tree = runner.render(cc.default, props);
  const execGroup = groupsOf(tree).find((group) => group.props.title === '历史执行');
  ok(Boolean(execGroup), '历史执行分组出现');
  eq(execGroup.props.items.length, 1, '按 executionId 命中');
  eq(execGroup.props.items[0].label, '增量刷新语义代码索引', '任务名做主标题');
  ok(execGroup.props.items[0].detail.includes('failed'), '详情含状态');
  ok(execGroup.props.items[0].detail.includes('exec-20261218-02'), '详情含执行 ID');
  ok(execGroup.props.items[0].detail.includes('ECONNREFUSED'), '详情含错误摘要');
  ok(execGroup.props.items[0].keywords.includes('task-sem-sync'), 'taskId 参与检索');
  emitted.length = 0;
  execGroup.props.items[0].onSelect();
  eq(emitted.at(-1).type, 'acf:switch-tab', '选中执行走白名单切页事件');
  eq(emitted.at(-1).detail, { tab: 'history', historyExecutionId: 'exec-20261218-02' }, '深链字段 historyExecutionId');

  for (const [needle, expected] of [
    ['增量', 'exec-20261218-02'],
    ['task-build-desktop', 'exec-20261218-01'],
    ['ECONNREFUSED', 'exec-20261218-02'],
  ]) {
    inputOf(tree).props.onChange({ target: { value: needle } });
    tree = runner.render(cc.default, props);
    const group = groupsOf(tree).find((item) => item.props.title === '历史执行');
    ok(Boolean(group && group.props.items.length === 1), `任务名/taskId/errorMessage 可检索：${needle}`);
    eq(group.props.items[0].id, `execution:${expected}`, `${needle} 命中正确执行`);
  }

  // 失败静默降级：getHistory reject 不影响既有会话检索。
  globalThis.window.electronAPI = { getHistory: async () => { throw new Error('ipc down'); } };
  runner.render(cc.default, { ...props, open: false });
  runner.flush();
  tree = runner.render(cc.default, props);
  runner.flush();
  await new Promise((resolveTick) => setTimeout(resolveTick, 0));
  tree = runner.render(cc.default, props);
  inputOf(tree).props.onChange({ target: { value: 'Alpha 1' } });
  tree = runner.render(cc.default, props);
  eq(groupsOf(tree).map((group) => group.props.title), ['任务'], '历史桥失败不影响会话搜索');
  globalThis.window.electronAPI = {};
}

// ⑥ 历史执行纯函数 + 深链出/入口 + App 转发接线。
{
  const historySearch = loadTs('history-search.ts');
  const tabSwitch = loadTs('../../tab-switch.ts');
  const deepLink = loadTs('history-deep-link.ts', { '../../tab-switch': tabSwitch });

  eq(historySearch.normalizeExecutionHistory(null), [], 'null 归一为空');
  eq(historySearch.normalizeExecutionHistory({ records: 'oops' }), [], '坏信封归一为空');
  const normalized = historySearch.normalizeExecutionHistory([
    { executionId: ' exec-1 ', taskId: 't1', taskName: '构建', status: 'SUCCESS' },
    { executionId: '   ', taskName: '空白 ID' },
    { executionId: 42, taskName: '数字 ID' },
    null,
    'bad',
    { executionId: 'exec-1', taskName: '重复' },
    {
      executionId: 'exec-2', projectName: 'proj', status: 'weird',
      errorMessage: '  boom  ', startTime: 123,
    },
  ]);
  eq(normalized.map((item) => item.executionId), ['exec-1', 'exec-2'], '缺/坏 executionId 丢弃、重复去重');
  eq(normalized[0].status, 'success', '状态小写归一');
  eq(normalized[1].taskName, 'proj', 'taskName 缺省回退 projectName');
  eq(normalized[1].status, 'unknown', '未知状态归 unknown');
  eq(normalized[1].errorMessage, 'boom', '错误字段 trim');
  eq(normalized[1].startTime, 123, 'startTime 保留');
  const envelopeItems = historySearch.normalizeExecutionHistory({ items: [{ executionId: 'e-items' }] });
  eq(envelopeItems.map((item) => item.executionId), ['e-items'], '兼容 { items } 信封');
  const many = Array.from({ length: 25 }, (_, i) => ({ executionId: `exec-${i}`, taskName: `任务 ${i}` }));
  eq(historySearch.normalizeExecutionHistory(many).length, 20, '最多保留 20 条');

  const pool = Array.from({ length: 12 }, (_, i) => ({
    executionId: `exec-${i}`, taskId: `task-${i}`, taskName: `任务 ${i}`, status: 'success',
  }));
  eq(historySearch.searchExecutions(pool, 'task-3').map((item) => item.executionId), ['exec-3'], 'taskId 匹配');
  eq(historySearch.searchExecutions(pool, '任务 11').map((item) => item.executionId), ['exec-11'], 'taskName 匹配');
  eq(historySearch.searchExecutions(pool, '   '), [], '空查询不返回历史');
  eq(historySearch.searchExecutions(pool, 'exec-').length, 8, '展示上限 8 条');
  eq(historySearch.searchExecutions(pool, 'exec-', 3).length, 3, 'limit 可覆写');
  eq(historySearch.executionErrorSummary('  a\n b   c  ', 4), 'a b …', '错误摘要单行化 + 截断');

  eq(deepLink.historyExecutionIdOf('  exec-9  '), 'exec-9', '裸字符串归一');
  eq(deepLink.historyExecutionIdOf({ executionId: 'exec-8' }), 'exec-8', '旧字段 executionId');
  eq(deepLink.historyExecutionIdOf({ historyExecutionId: 'exec-7' }), 'exec-7', '新字段 historyExecutionId');
  eq(deepLink.historyExecutionIdOf({ executionId: '   ' }), null, '空白 ID 丢弃');
  eq(deepLink.historyExecutionIdOf({ executionId: 42 }), null, '非字符串 ID 丢弃');
  eq(deepLink.historyExecutionIdOf({ executionId: 'x'.repeat(257) }), null, '超长 ID 丢弃');
  eq(deepLink.historyExecutionIdOf(undefined), null, 'undefined 丢弃');

  emitted.length = 0;
  eq(deepLink.openHistoryDeepLink('exec-6'), true, '带 ID 走深链');
  eq(emitted.at(-1).type, 'acf:switch-tab', '深链事件名');
  eq(emitted.at(-1).detail, { tab: 'history', historyExecutionId: 'exec-6' }, '深链 detail 经白名单归一');
  emitted.length = 0;
  eq(deepLink.openHistoryDeepLink(), false, '无 ID 只切页');
  eq(emitted.at(-1).detail, { tab: 'history' }, '只切页不带深链字段');

  const tabCalls = [];
  emitted.length = 0;
  eq(deepLink.forwardLegacyHistoryOpen({ executionId: 'exec-5' }, (tab) => tabCalls.push(tab)), 'deep-link',
    '旧事件带 executionId → 深链');
  eq(tabCalls, [], '有深链时不走只切页兜底');
  eq(emitted.at(-1).detail, { tab: 'history', historyExecutionId: 'exec-5' }, 'App 转发保留 executionId');
  emitted.length = 0;
  eq(deepLink.forwardLegacyHistoryOpen({}, (tab) => tabCalls.push(tab)), 'tab-only', '旧事件无 detail → 只切页');
  eq(tabCalls, ['history'], '旧调用兼容：setTab(history)');
  eq(emitted, [], '只切页分支不重复派发切页事件');

  const appSource = readFileSync(resolve(here, '../../App.tsx'), 'utf8');
  ok(appSource.includes('forwardLegacyHistoryOpen'), 'App 使用旧事件转发 helper');
  ok(appSource.includes("addEventListener('acf:open-executor-history', toHistory)"), 'App 保留旧事件监听');
  const overviewSource = readFileSync(resolve(here, '../../pages/executor/OverviewPage.tsx'), 'utf8');
  ok(overviewSource.includes('openHistoryDeepLink'), '总览失败行走白名单深链');
  ok(!overviewSource.includes("dispatchEvent(new CustomEvent('acf:open-executor-history'"), '总览不再只发旧事件丢 executionId');
}

console.log(`COMMAND CENTER SELFTEST: ${checks} checks passed`);
