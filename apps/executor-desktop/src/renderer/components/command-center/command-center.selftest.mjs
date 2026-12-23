/**
 * S7 命令中心自检：纯函数 + 组件浅渲染（TS → CJS，依赖显式注入）。
 * 运行：node apps/executor-desktop/src/renderer/components/command-center/command-center.selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { runCommandCenterR30Cases } from './command-center-r30-cases.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const ts = require(resolve(here, '../../../../node_modules/typescript'));

let checks = 0;
const eq = (got, want, msg) => { checks += 1; assert.deepStrictEqual(got, want, msg); };
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const SEARCH_DEBOUNCE_WAIT_MS = 260;

function loadTs(rel, deps = {}, sourceOverride) {
  const file = resolve(here, rel);
  const js = ts.transpileModule(sourceOverride ?? readFileSync(file, 'utf8'), {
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
const conversationFindRequest = loadTs('../../local-agent/conversation/conversation-find-request.ts');
/** 模拟 api.ts 薄封装：桥缺失/失败回空，由组件与本地检索合并。 */
const sessionSearchCalls = [];
const ccLocalApi = {
  searchSessions: async (query) => {
    sessionSearchCalls.push(query);
    const fn = globalThis.window.electronAPI?.searchSessions;
    if (typeof fn !== 'function') return [];
    try { return await fn(query); } catch { return []; }
  },
};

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
  eq(texts.tCC('cc.search.failed'), 'Transcript search failed — showing local matches only', '英文失败态文案');
  eq(texts.tCC('cc.search.retry'), 'Retry', '英文重试文案');
  locale = 'zh';
  eq(texts.tCC('cc.task.status', 'running'), '状态：running', '中文插值');
  eq(texts.tCC('cc.search.loading'), '搜索正文中…', '中文加载态文案');
  eq(texts.tCC('cc.search.failed'), '正文检索失败，仅显示本地匹配', '中文失败态文案');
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
  const remoteHits = [
    { sessionId: 's1', title: '远端 A', snippet: '远端片段 needle' },
    { sessionId: 's2', title: '远端 B', snippet: '远端片段 needle' },
  ];
  const localHits = [
    { sessionId: 's1', title: '本地 A', snippet: '本地片段 needle' },
    { sessionId: 's3', title: '本地 C', snippet: '本地片段 needle' },
  ];
  const merged = data.mergeTranscriptHits(remoteHits, localHits);
  eq(merged.map((hit) => hit.sessionId), ['s1', 's2', 's3'], '真结果优先、按 sessionId 去重');
  eq(merged[0].title, '远端 A', '重复 id 保留真结果标题');
  eq(data.mergeTranscriptHits([], localHits).map((hit) => hit.sessionId), ['s1', 's3'], '真搜索失败即本地回退');
  eq(data.mergeTranscriptHits(null, null), [], '两侧皆空回空');
  const manyHits = Array.from({ length: 25 }, (_, i) => ({ sessionId: `m${i}`, title: `M${i}`, snippet: 'x' }));
  eq(data.mergeTranscriptHits(manyHits, manyHits).length, 20, '合并结果封顶 20');
  eq(data.normalizeWorkspaceFiles(['src/a.ts', '/etc/passwd', 'C:\\x\\y.ts', 'a/../b.ts', 42], '/w').map((f) => f.path), ['src/a.ts'], '非法路径拒收');

  // 纯高亮切片：大小写不敏感 / 多命中 / 正则元字符按字面 / 空值降级。
  eq(data.highlightSegments('a NEEDLE b needle', 'needle'), [
    { text: 'a ', hit: false }, { text: 'NEEDLE', hit: true },
    { text: ' b ', hit: false }, { text: 'needle', hit: true },
  ], '字面高亮：大小写不敏感 + 多命中');
  eq(data.highlightSegments('a.b axb A.B', 'a.b'), [
    { text: 'a.b', hit: true }, { text: ' axb ', hit: false }, { text: 'A.B', hit: true },
  ], '点号按字面处理，不展开为正则');
  eq(data.highlightSegments('x[1] plain', '[1]'), [
    { text: 'x', hit: false }, { text: '[1]', hit: true }, { text: ' plain', hit: false },
  ], '方括号按字面处理');
  eq(data.highlightSegments('abcdef', ''), [{ text: 'abcdef', hit: false }], '空 query 原样单段');
  eq(data.highlightSegments('', 'needle'), [], '空 snippet 返回空段');
  eq(data.highlightSegments('[redacted] token=[redacted]', 'zzz'), [
    { text: '[redacted] token=[redacted]', hit: false },
  ], '脱敏占位符原样显示');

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
  eq(staticList.length, 14, '静态命令 14 条（含 terminal/inspector/openSettings/数字员工）');
  eq(staticList.filter((entry) => entry.group === 'suggested').map((entry) => entry.id), ['action-new-session'], 'suggested 组');
  eq(staticList.filter((entry) => entry.group === 'panels').map((entry) => entry.id), ['action-sidebar', 'action-terminal', 'action-inspector'], 'panels 组');
  eq(staticList.filter((entry) => entry.group === 'configure').map((entry) => entry.id), ['action-theme', 'action-open-settings'], 'configure 组');
  eq(staticList.filter((entry) => entry.group === 'nav').length, 8, 'nav 组 8 条（含数字员工）');
  const employeeEntry = staticList.find((entry) => entry.id === 'nav-employee');
  ok(employeeEntry && employeeEntry.keywords.includes('数字员工'), '数字员工导航命令存在');
  employeeEntry.onSelect();
  eq(actionTabs.at(-1), 'employee', '数字员工导航 → onSelectTab(employee)');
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

  const EmptyStateStub = (props) => ({ type: 'empty', props });
  EmptyStateStub.stub = 'empty-state';
  const TranscriptNoticeStub = (props) => ({ type: 'notice', props });
  TranscriptNoticeStub.stub = 'transcript-notice';
  const rowStub = {
    PaletteGroup: (props) => ({ type: 'group', props }),
    EmptyState: EmptyStateStub,
    TranscriptSearchNotice: TranscriptNoticeStub,
  };
  const filesHook = {
    useWorkspaceFiles: () => ({
      files: [{ path: 'src/a.ts', label: 'a.ts', root: '/w' }],
      error: false,
    }),
  };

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
  const ccDeps = {
    react: runner.React,
    'lucide-react': lucideStub,
    '../../ui': uiStub,
    './actions': actions,
    './data': data,
    '../../local-agent/api': ccLocalApi,
    '../../local-agent/conversation/conversation-find-request': conversationFindRequest,
    './PaletteRow': rowStub,
    './texts': texts,
    './useWorkspaceFiles': filesHook,
    './history-deep-link': ccDeepLink,
    './history-search': ccHistorySearch,
  };
  const cc = loadTs('CommandCenter.tsx', ccDeps);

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

  // 真实 PaletteRow 渲染：验证 mark 数量 / data-testid，且只作用于 transcript 详情。
  const rowModule = loadTs('PaletteRow.tsx', {
    react: runner.React,
    '../../ui': uiStub,
    './texts': texts,
    './data': data,
  });
  const renderRow = (entry) => runner.render(rowModule.PaletteRow, {
    entry, selected: false, onHover: () => {},
  });
  const marksOf = (tree) => findAll(tree, (node) => (
    node.type === 'mark' && node.props?.['data-testid'] === 'cc-snippet-hit'
  ));
  {
    const entry = {
      id: 'transcript:s1', group: 'transcript', scope: 'tasks',
      label: 'NEEDLE label', detail: 'alpha NEEDLE beta needle',
      keywords: '', icon: () => null, onSelect: () => {},
      detailQuery: 'needle',
    };
    const rowTree = renderRow(entry);
    const marks = marksOf(rowTree);
    eq(marks.length, 2, 'transcript 详情渲染 2 个 mark');
    eq(marks.map((mark) => mark.props.children[0]), ['NEEDLE', 'needle'], 'mark 文本保留原样命中');
    const labelSpan = findFirst(rowTree, (node) => node.props?.className === 'min-w-0 flex-1 truncate');
    eq(labelSpan.props.children, ['NEEDLE label'], 'label 不被高亮');
    const detailSpan = findFirst(rowTree, (node) => node.type === 'span' && node.props?.title === entry.detail);
    eq(typeof detailSpan.props.children, 'object', 'detail 子节点是 React 节点数组');
    eq(marksOf(renderRow({ ...entry, detailQuery: undefined })).length, 0, '无 query 不出 mark');
    eq(marksOf(renderRow({ ...entry, detail: '' })).length, 0, '空 snippet 不出 mark');
    eq(marksOf(renderRow({ ...entry, detailQuery: '[redacted]', detail: 'x[redacted]y' })).length, 1, '脱敏占位符按字面高亮不崩');
    eq(marksOf(renderRow({ ...entry, group: 'task', detailQuery: undefined })).length, 0, '其它组无 detailQuery 不出 mark');
  }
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
  eq(groupsOf(tree).find((group) => group.props.title === '最近任务').props.items[0].detailQuery, undefined, '非 transcript 组不携带高亮词');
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
  // R33：本地正文检索 120ms 防抖——窗口内不扫索引、不出分组；flush 后等待防抖再恢复 query 渲染。
  ok(!groupsOf(tree).some((group) => group.props.title === '正文匹配'), 'R33：本地检索防抖窗口内不出分组');
  runner.flush();
  await sleep(150);
  inputOf(tree).props.onChange({ target: { value: 'needle' } });
  tree = runner.render(cc.default, props);
  const transcriptGroup = groupsOf(tree).find((group) => group.props.title === '正文匹配');
  ok(Boolean(transcriptGroup), '正文检索分组出现');
  emitted.length = 0;
  inputOf(tree).props.onKeyDown(keyEvent('Enter'));
  eq(emitted.at(-1).type, 'acf:focus-session', '正文命中 dispatch focus-session');
  ok(emitted.at(-1).detail.snippet.includes('needle'), '正文 detail 带 snippet');
  eq(emitted.at(-1).detail, {
    sessionId: 's1', snippet: 'the needle lives here', query: 'needle',
  }, '正文命中 detail 附带归一 query');

  inputOf(tree).props.onChange({ target: { value: '#  needle  ' } });
  tree = runner.render(cc.default, props);
  emitted.length = 0;
  inputOf(tree).props.onKeyDown(keyEvent('Enter'));
  eq(emitted.at(-1).detail.query, 'needle', 'query 为去前缀且 trim 后的真实查询词');
  eq(groupsOf(tree).find((group) => group.props.title === '正文匹配').props.items[0].detailQuery,
    'needle', 'R26 片段高亮词与真实查询词一致');

  const longNeedle = 'z'.repeat(120);
  const longTree = await (async () => {
    const longProps = {
      ...props,
      sessions: [{ id: 'long-1', title: 'Long', workspaceRoot: '/w', status: 'idle', transcript: [longNeedle] }],
    };
    let rendered = runner.render(cc.default, longProps);
    inputOf(rendered).props.onChange({ target: { value: longNeedle } });
    rendered = runner.render(cc.default, longProps);
    runner.flush();
    await sleep(150);
    inputOf(rendered).props.onChange({ target: { value: longNeedle } });
    rendered = runner.render(cc.default, longProps);
    emitted.length = 0;
    inputOf(rendered).props.onKeyDown(keyEvent('Enter'));
    return rendered;
  })();
  ok(Boolean(longTree), '超长 query 渲染成功');
  eq(emitted.at(-1).type, 'acf:focus-session', '超长 query 正文命中仍走定位事件');
  eq(emitted.at(-1).detail.query.length, 100, 'detail.query 截断到 ≤100');
  eq(emitted.at(-1).detail.query, 'z'.repeat(100), 'detail.query 保留前 100 个字符');
  tree = runner.render(cc.default, props);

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

  inputOf(tree).props.onChange({ target: { value: '#Alpha 1' } });
  tree = runner.render(cc.default, noCallbacks);
  emitted.length = 0;
  inputOf(tree).props.onKeyDown(keyEvent('Enter'));
  eq(emitted.at(-1).type, 'acf:focus-session', '无回调时任务命中走既有事件');
  eq(emitted.at(-1).detail, { sessionId: 's1' }, '非 transcript 命中 detail 不变（不带 query）');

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

  // ⑦ 真搜索：200ms 防抖后按 query 拉一次、真结果优先去重、失败/缺桥退回本地检索。
  {
    const remoteCalls = [];
    const remoteSessions = [
      { id: 'remote-1', title: '本地会话', transcript: ['remote-needle fail-needle missing-needle 正文'] },
      { id: 'local-1', title: '另一会话', transcript: ['remote-needle fail-needle missing-needle 正文'] },
    ];
    const remoteProps = { ...props, sessions: remoteSessions };
    globalThis.window.electronAPI = {
      searchSessions: async (query) => {
        remoteCalls.push(query);
        return [
          { sessionId: 'remote-1', title: '远端标题', snippet: '远端片段 remote-needle' },
          { sessionId: 'local-1', title: '远端覆盖', snippet: '远端片段 remote-needle' },
        ];
      },
    };
    inputOf(tree).props.onChange({ target: { value: 'remote-needle' } });
    tree = runner.render(cc.default, remoteProps);
    runner.flush();
    await sleep(SEARCH_DEBOUNCE_WAIT_MS);
    // 测试替身的 open effect 每次 flush 都重置 query：取数完成后恢复查询再断言。
    inputOf(tree).props.onChange({ target: { value: 'remote-needle' } });
    tree = runner.render(cc.default, remoteProps);
    const remoteGroup = groupsOf(tree).find((item) => item.props.title === '正文匹配');
    eq(remoteGroup.props.items.map((item) => item.id), ['transcript:remote-1', 'transcript:local-1'], '真搜索结果按 sessionId 去重');
    eq(remoteGroup.props.items[0].label, '远端标题', '真结果优先于本地同 id');
    eq(remoteCalls.length, 1, '防抖后同一 query 只拉一次');
    eq(remoteGroup.props.items[0].detailQuery, 'remote-needle', '真搜索结果携带高亮词');
    eq(marksOf(renderRow(remoteGroup.props.items[0])).length, 1, '真搜索结果详情渲染 mark');
    emitted.length = 0;
    remoteGroup.props.items[0].onSelect();
    eq(emitted.at(-1).type, 'acf:focus-session', '点击仍走现有定位事件');
    eq(emitted.at(-1).detail.sessionId, 'remote-1', '定位携带命中会话 id');
    eq(emitted.at(-1).detail.query, 'remote-needle', '真搜索命中 detail 携带真实查询词');
    eq(emitted.at(-1).detail.snippet, '远端片段 remote-needle', '真搜索命中 detail 仍携带 snippet');

    globalThis.window.electronAPI = { searchSessions: async () => { throw new Error('ipc down'); } };
    inputOf(tree).props.onChange({ target: { value: 'fail-needle' } });
    tree = runner.render(cc.default, remoteProps);
    runner.flush();
    await sleep(SEARCH_DEBOUNCE_WAIT_MS);
    inputOf(tree).props.onChange({ target: { value: 'fail-needle' } });
    tree = runner.render(cc.default, remoteProps);
    const failedGroup = groupsOf(tree).find((item) => item.props.title === '正文匹配');
    eq(failedGroup.props.items.map((item) => item.id), ['transcript:remote-1', 'transcript:local-1'], '真搜索失败回退本地检索');
    eq(failedGroup.props.items[0].label, '本地会话', '回退项用本地标题');
    eq(failedGroup.props.items[0].detailQuery, 'fail-needle', '本地回退结果携带高亮词');
    eq(marksOf(renderRow(failedGroup.props.items[0])).length, 1, '本地回退结果详情渲染 mark');
    const failedNotice = findFirst(tree, (node) => (
      node.type?.stub === 'transcript-notice' && node.props.status === 'error'
    ));
    ok(Boolean(failedNotice), '真搜索失败显示错误态');
    eq(typeof failedNotice.props.onRetry, 'function', '失败态提供重试回调');

    globalThis.window.electronAPI = {};
    inputOf(tree).props.onChange({ target: { value: 'missing-needle' } });
    tree = runner.render(cc.default, remoteProps);
    runner.flush();
    await sleep(SEARCH_DEBOUNCE_WAIT_MS);
    inputOf(tree).props.onChange({ target: { value: 'missing-needle' } });
    tree = runner.render(cc.default, remoteProps);
    const missingGroup = groupsOf(tree).find((item) => item.props.title === '正文匹配');
    eq(missingGroup.props.items.length, 2, '缺桥时仍由本地检索兜底');

    // 加载态 / 失败态 / 重试的组件树接线（无本地命中时也不能掉回「无匹配结果」）。
    const retryCalls = [];
    let retryFails = true;
    globalThis.window.electronAPI = {
      searchSessions: async (query) => {
        retryCalls.push(query);
        return retryFails
          ? { ok: false, error: 'ipc down' }
          : { ok: true, data: [{ sessionId: 'only-remote', title: '远端成功', snippet: 'remote zzz-remote' }] };
      },
    };
    const uiProps = { ...props, sessions: [{ id: 'ui-local', title: '无正文', workspaceRoot: '/w' }] };
    inputOf(tree).props.onChange({ target: { value: 'zzz-remote' } });
    tree = runner.render(cc.default, uiProps);
    const loadingNotice = findFirst(tree, (node) => (
      node.type?.stub === 'transcript-notice' && node.props.status === 'loading'
    ));
    ok(Boolean(loadingNotice), '查询首帧即显示搜索正文中');
    eq(findAll(tree, (node) => node.type?.stub === 'empty-state').length, 0, '加载态不显示无匹配结果');
    runner.flush();
    await sleep(SEARCH_DEBOUNCE_WAIT_MS);
    inputOf(tree).props.onChange({ target: { value: 'zzz-remote' } });
    tree = runner.render(cc.default, uiProps);
    const retryNotice = findFirst(tree, (node) => (
      node.type?.stub === 'transcript-notice' && node.props.status === 'error'
    ));
    ok(Boolean(retryNotice), '失败态显示错误提示');
    eq(findAll(tree, (node) => node.type?.stub === 'empty-state').length, 0, '失败态不显示无匹配结果');
    eq(retryCalls, ['zzz-remote'], '失败只请求一次');
    retryFails = false;
    retryNotice.props.onRetry();
    inputOf(tree).props.onChange({ target: { value: 'zzz-remote' } });
    tree = runner.render(cc.default, uiProps);
    runner.flush();
    await sleep(SEARCH_DEBOUNCE_WAIT_MS);
    inputOf(tree).props.onChange({ target: { value: 'zzz-remote' } });
    tree = runner.render(cc.default, uiProps);
    eq(retryCalls, ['zzz-remote', 'zzz-remote'], '重试真的重发同一 query');
    const successGroup = groupsOf(tree).find((item) => item.props.title === '正文匹配');
    ok(Boolean(successGroup), '成功后恢复正文结果');
    eq(successGroup.props.items.map((item) => item.id), ['transcript:only-remote'], '成功后展示真搜索结果');
    eq(findAll(tree, (node) => node.type?.stub === 'transcript-notice').length, 0, '成功后清除错误提示');
  }

  // 真 TranscriptSearchNotice：加载/失败文案与重试按钮，只在检索状态行里出现。
  {
    const loadingRoot = runner.render(rowModule.TranscriptSearchNotice, { status: 'loading' });
    eq(loadingRoot.props['data-testid'], 'cc-transcript-searching', '加载态 testid');
    eq(loadingRoot.props.role, 'status', '加载态 role=status');
    eq(loadingRoot.props.children, ['搜索正文中…'], '加载态文案不冒充无匹配');
    const retried = [];
    const errorRoot = runner.render(rowModule.TranscriptSearchNotice, {
      status: 'error', onRetry: () => retried.push(1),
    });
    eq(errorRoot.props['data-testid'], 'cc-transcript-error', '失败态 testid');
    eq(errorRoot.props.role, 'alert', '失败态 role=alert');
    const message = findFirst(errorRoot, (node) => node.type === 'span' && node.props.className?.includes('flex-1'));
    eq(message.props.children, ['正文检索失败，仅显示本地匹配'], '失败态文案说明仅本地匹配');
    const retryButton = findFirst(errorRoot, (node) => node.type === 'button');
    eq(retryButton.props['data-testid'], 'cc-transcript-retry', '失败态提供重试按钮');
    eq(retryButton.props.children, ['重试'], '重试按钮文案');
    retryButton.props.onClick();
    eq(retried, [1], '重试按钮回调');
    const noRetry = runner.render(rowModule.TranscriptSearchNotice, { status: 'error' });
    eq(findAll(noRetry, (node) => node.type === 'button').length, 0, '无回调时不渲染空重试按钮');
  }

  // 工作区文件读取失败的最小编排：无 sessionFiles 时由 workspaceFiles.error 上报。
  {
    const previousHook = filesHook.useWorkspaceFiles;
    filesHook.useWorkspaceFiles = () => ({ files: [], error: true });
    tree = runner.render(cc.default, {
      ...props,
      sessions: [{ id: 'no-files', title: '无文件会话', workspaceRoot: '/w' }],
    });
    ok(
      Boolean(findFirst(tree, (node) => node.props?.['data-testid'] === 'cc-workspace-files-error')),
      '工作区文件读取失败上报 UI',
    );
    filesHook.useWorkspaceFiles = previousHook;
    tree = runner.render(cc.default, props);
  }

  // R30 异步场景拆到独立模块（主 selftest 守住非注释行 ≤900）。
  await runCommandCenterR30Cases({ loadTs, ccDeps, data, eq, ok });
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

// ⑧ 桥投影 + dev-mock：只出白名单字段，且与真通道同口径（软删/脏 query/上限）。
{
  const preloadFile = resolve(here, '../../../preload/index.ts');
  const preloadSource = readFileSync(preloadFile, 'utf8');
  ok(preloadSource.includes("ipcRenderer.invoke('localAgent:searchSessions'"), 'preload 绑定 localAgent:searchSessions 通道');
  const preload = loadTs('../../../preload/index.ts', {
    electron: {
      contextBridge: { exposeInMainWorld: () => undefined },
      ipcRenderer: { sendSync: () => null, on: () => () => undefined, invoke: async () => ({}) },
    },
    './bridge-args': loadTs('../../../preload/bridge-args.ts'),
    './local-app-control-view': loadTs('../../../preload/local-app-control-view.ts'),
    '../main/switch-tab-buffer': loadTs('../../../main/switch-tab-buffer.ts'),
  }, `${preloadSource}\nexport { projectLocalSearchHits, projectLocalStep };\n`);
  const projected = preload.projectLocalSearchHits([
    { sessionId: 's-1', title: '标题', snippet: `命中词 ${'x'.repeat(200)} sk-abcdefghijkl /Users/me/secret` },
    { sessionId: '', title: '坏', snippet: 'x' },
    null,
  ]);
  eq(projected.length, 1, 'preload 缺 id 丢弃');
  eq(projected[0].sessionId, 's-1', 'preload 保留命中会话 id');
  ok(Array.from(projected[0].snippet).length <= 160, 'preload 片段 ≤160 码点');
  eq(projected[0].snippet.includes('sk-abcdefghijkl'), false, 'preload 密钥脱敏');
  eq(projected[0].snippet.includes('/Users/me/secret'), false, 'preload 路径脱敏');
  eq(preload.projectLocalSearchHits('bad').length, 0, 'preload 非数组回空');

  // R30：main 不产生 toolPart.diff/path，真机 diff 只能走 change.before/after，
  // 三段必须完整过桥；伪造字段一律不投影（不造假）。
  const stepPart = (part) => preload.projectLocalStep({
    seq: 1, kind: 'tool', summary: 'edit', timestamp: '2026-01-01T00:00:00.000Z',
    toolPart: { tool: 'local.preflight', status: 'ok', ...part },
  }).toolPart;
  eq(
    stepPart({ change: { path: 'src/app.ts', before: '', after: 'const a = 1;' } }).change,
    { path: 'src/app.ts', before: '', after: 'const a = 1;' },
    'change 三段投影：新建文件的空 before 不能被当缺字段丢掉',
  );
  const redactedChange = stepPart({
    change: { path: 'src/app.ts', before: 'key sk-abcdefghijklmnop', after: '/abs/path/x' },
  }).change;
  ok(redactedChange.before.includes('[redacted]') && !redactedChange.before.includes('sk-'), 'change.before 令牌脱敏');
  ok(redactedChange.after.includes('[path]') && !redactedChange.after.includes('/abs/path'), 'change.after 路径脱敏');
  eq('change' in stepPart({ change: { path: 'src/app.ts', before: 'x'.repeat(2049), after: 'ok' } }), false,
    '超长片段整条丢弃，不把旧文误报成新建');
  eq('change' in stepPart({ change: { path: 42, before: 'a', after: 'b' } }), false, '坏 path 丢弃整条 change');
  eq(
    stepPart({ change: { path: 'src/file/guide.ts', before: 'a', after: 'b' } }).change.path,
    'src/file/guide.ts',
    '合法相对路径不被 path/file 字段名脱敏误伤',
  );
  eq('change' in stepPart({ change: { path: '/abs/app.ts', before: 'a', after: 'b' } }), false, '绝对路径 change 丢弃');
  eq('change' in stepPart({ change: { path: 'src/../app.ts', before: 'a', after: 'b' } }), false, '.. 路径 change 丢弃');
  eq(
    stepPart({ change: { path: 'src/sk-abcdefghijklmnop/app.ts', before: 'a', after: 'b' } }).change.path.includes('sk-'),
    false,
    'change.path 令牌仍脱敏',
  );
  eq(
    stepPart({ change: { path: 'src/secret/guide.ts', before: 'a', after: 'b' } }).change.path,
    'src/secret/guide.ts',
    '合法目录名 secret 不被误当字段',
  );
  const assignPath = stepPart({ change: { path: 'src/token=abc123/app.ts', before: 'a', after: 'b' } }).change.path;
  ok(assignPath.includes('[redacted]') && !assignPath.includes('abc123'), 'change.path 的 key=value 仍脱敏');
  eq(
    preload.projectLocalStep({
      seq: 1, kind: 'assistant', summary: '完成', timestamp: '2026-01-01T00:00:00.000Z',
      writtenFiles: ['src/file/guide.ts'],
    }).writtenFiles,
    ['src/file/guide.ts'],
    'writtenFiles 同样不被字段名关键词误伤',
  );
  const noFake = stepPart({
    change: { path: 'src/app.ts', before: 'a', after: 'b' }, diff: 'fake diff', path: 'fake/path',
  });
  eq('diff' in noFake, false, 'main 未产生 diff：preload 不投影伪造字段');
  eq('path' in noFake, false, 'main 未产生 toolPart.path：preload 不投影伪造字段');

  const channelDeps = loadTs('../../dev-mock/channel-deps.ts');
  const mockChannels = loadTs('../../dev-mock/local-agent-channels.ts', {
    './channel-deps': channelDeps,
    './local-agent-channels-parts': { createMockProviders: () => [] },
  });
  const mkMockSession = (id, detail, deletedAt) => ({
    id, title: id, goal: '无关目标', workspaceRoot: 'demo', status: 'idle',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    model: 'local/demo',
    steps: [{ seq: 1, kind: 'assistant', summary: '摘要', detail, timestamp: '2026-01-01T00:00:00.000Z' }],
    approvals: [],
    ...(deletedAt ? { deletedAt } : {}),
  });
  const channels = mockChannels.createLocalAgentChannels({
    state: {
      sessions: {
        'mock-1': mkMockSession('mock-1', '正文命中 needle'),
        'mock-deleted': mkMockSession('mock-deleted', '正文命中 needle', '2026-01-02T00:00:00.000Z'),
      },
      configState: {},
    },
    listeners: {
      agent: new Set(), status: new Set(), log: new Set(), history: new Set(), config: new Set(),
    },
    emitAgent: () => {}, emitStatus: () => {}, now: 0, iso: () => '',
    clone: (value) => value, toSummary: (session) => ({ id: session.id, title: session.title }),
  });
  eq((await channels.searchSessions('needle')).data.map((hit) => hit.sessionId), ['mock-1'], 'dev-mock 命中且跳过软删');
  eq((await channels.searchSessions('   ')).data, [], 'dev-mock 脏 query 回空');
}

// ⑨ R30：useAppWindowPaletteEffects 把 listSessions 摘要映射成命令中心会话，
// 让 searchTranscript 本地兜底在真机（摘要无 steps/transcript）也可达。
{
  let paletteEffect;
  const effects = loadTs('../../use-app-window-state.ts', {
    react: { useEffect: (fn) => { paletteEffect = fn; } },
    './tab-switch': loadTs('../../tab-switch.ts'),
  });
  const prevApi = globalThis.window.electronAPI;
  const prevSelected = selectedSessionId;
  selectedSessionId = '';
  globalThis.window.electronAPI = {
    listSessions: async () => ({
      ok: true,
      data: [
        {
          id: 'goal-1', title: '检索标题', goal: '本地兜底 needle 目标',
          workspaceRoot: 'demo', status: 'succeeded', updatedAt: '2026-12-21T00:00:00.000Z',
        },
        { id: 'bad-1', title: '', goal: 42, summary: 'x'.repeat(5000), lastMessage: 7 },
        { id: 'real-1', title: '真正文', goal: '另一个目标', transcript: ['真实正文 real-hit'] },
        { id: '', title: '缺 id' },
      ],
    }),
    getSession: async () => ({ ok: false, error: '不应调用' }),
  };
  let mapped = [];
  try {
    effects.useAppWindowPaletteEffects({
      paletteOpen: true,
      setPaletteSessions: (updater) => { mapped = typeof updater === 'function' ? updater(mapped) : updater; },
    });
    ok(typeof paletteEffect === 'function', 'palette 映射注册了 useEffect');
    const cleanup = paletteEffect();
    await new Promise((resolveTick) => setTimeout(resolveTick, 0));
    if (typeof cleanup === 'function') cleanup();
    eq(mapped.length, 3, '缺 id 摘要丢弃');
    eq(mapped[0].goal, '本地兜底 needle 目标', 'summary.goal 映射到 CommandSession.goal');
    eq(mapped[0].title, '检索标题', 'summary.title 保留');
    eq(mapped[0].updatedAt, '2026-12-21T00:00:00.000Z', 'summary.updatedAt 映射');
    ok(mapped[0].transcript.includes('本地兜底 needle 目标'), 'goal 进入可检索文本');
    eq(mapped[1].goal, undefined, '非字符串 goal 丢弃');
    eq(mapped[1].summary.length, 4096, 'summary 文本有界');
    eq(mapped[1].lastMessage, undefined, '非字符串 lastMessage 丢弃');
    eq(mapped[2].transcript, ['真实正文 real-hit'], '摘要自带 transcript 优先，不被合成文本覆盖');
    eq(data.searchTranscript(mapped, 'real-hit').map((hit) => hit.sessionId), ['real-1'], '真实 transcript 仍可检索');
    eq(data.searchTranscript(mapped, 'needle').map((hit) => hit.sessionId), ['goal-1'], '本地兜底命中 goal');
    eq(data.searchTranscript(mapped, '检索标题').map((hit) => hit.sessionId), ['goal-1'], '本地兜底命中 title');
    eq(data.mergeTranscriptHits([], data.searchTranscript(mapped, 'needle')).map((hit) => hit.sessionId),
      ['goal-1'], '真搜索失败时本地回退可达');
    eq(data.searchTranscript(mapped, '无关词'), [], '无关词不命中');
  } finally {
    globalThis.window.electronAPI = prevApi;
    selectedSessionId = prevSelected;
  }
}

console.log(`COMMAND CENTER SELFTEST: ${checks} checks passed`);
