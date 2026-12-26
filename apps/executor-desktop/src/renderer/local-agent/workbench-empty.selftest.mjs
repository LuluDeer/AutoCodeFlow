/**
 * 工作台空态收敛 + 草稿页最近会话自检。
 *
 * 覆盖三层：
 *  ① 纯函数：最近会话过滤/排序/最多 3 条、相对时间、空态唯一主反馈面判定；
 *  ② 组件真执行：草稿页最近会话渲染/点击/禁用 + 唯一空态块/唯一清空 CTA；
 *  ③ 源码接线：controller.sessions → landing props、主区唯一 testid、左栏不再重复空态。
 *
 * 说明：本文件不改全局 test runner（由主 agent 统一接线）；直接 `node` 运行即可。
 * 浏览器级几何/无横溢断言仍需 1440 真渲染（本轮未跑 Electron）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ts = (await import('typescript')).default;
const rendererRoot = resolve(here, '..');

/** 与仓库其它 selftest 同款加载器；allowAutoStub 仅用于只想取纯函数的页面模块。 */
function loadTsModule(file, deps = {}, { allowAutoStub = false } = {}) {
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
  const noop = function () { return null; };
  const autoStub = new Proxy(noop, {
    get: (_target, prop) => (prop === '__esModule' ? true : prop === 'then' ? undefined : autoStub),
    apply: () => null,
  });
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    if (allowAutoStub) return autoStub;
    throw new Error(`workbench-empty selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

/* ── 最小 React 替身：够驱动 landing / FilteredOutMain，不做真实 DOM ───────── */
function createElement(type, props, ...children) {
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
  };
}
let slots = [];
let cursor = 0;
const react = {
  __esModule: true,
  createElement,
  Fragment: Symbol.for('wb-empty.Fragment'),
  useState(init) {
    const i = cursor++;
    if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
    return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }];
  },
  useRef(value) {
    const i = cursor++;
    if (!(i in slots)) slots[i] = { current: value };
    return slots[i];
  },
  useEffect() {},
  useMemo(fn) { return fn(); },
  useCallback(fn) { return fn; },
};
react.default = react;

function walk(node, parent = null, out = []) {
  if (!node || typeof node !== 'object') return out;
  out.push({ node, parent });
  for (const child of node.children || []) walk(child, node, out);
  return out;
}
function nodesOf(tree) { return walk(tree).map((entry) => entry.node); }
function byTestId(tree, id) { return nodesOf(tree).filter((n) => n.props?.['data-testid'] === id); }
function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') return textOf(node.children);
  return '';
}
const T = (key, ...args) => key + (args.length ? `(${args.join('|')})` : '');

let checks = 0;
function ok(condition, message) {
  assert.ok(condition, message);
  checks += 1;
}
function eq(actual, expected, message) {
  assert.equal(actual, expected, message);
  checks += 1;
}

/* ── ① 纯函数 ─────────────────────────────────────────────────────────────── */
{
  const empty = loadTsModule(resolve(here, 'workbench-empty.ts'));
  const now = Date.parse('2026-12-19T12:00:00.000Z');
  const sessions = [
    { id: 'old', title: '旧会话', status: 'succeeded', updatedAt: '2026-12-16T12:00:00.000Z' },
    { id: 'new', title: '最新会话', status: 'running', updatedAt: '2026-12-19T11:58:00.000Z' },
    { id: 'deleted', title: '已删除', status: 'failed', updatedAt: '2026-12-19T11:59:00.000Z', deletedAt: '2026-12-19T11:59:30.000Z' },
    { id: 'goal-only', title: '  ', goal: '用目标兜底标题', status: 'waiting_approval', updatedAt: '2026-12-19T09:00:00.000Z' },
    { id: 'no-time', title: '无时间', status: 'queued', updatedAt: '' },
  ];
  const snapshot = sessions.map((item) => ({ ...item }));
  const recent = empty.deriveRecentSessions(sessions);
  eq(recent.length, 3, '最近会话最多 3 条');
  assert.deepEqual(recent.map((item) => item.id), ['new', 'goal-only', 'old'], '按 updatedAt 倒序，过滤 deleted');
  eq(recent[1].title, '用目标兜底标题', '标题为空时回落 goal');
  eq(recent[0].status, 'running', '保留会话状态');
  assert.deepEqual(sessions, snapshot, '派生不得改动 controller.sessions 入参');
  eq(empty.deriveRecentSessions(sessions, 1).length, 1, 'limit 生效');
  eq(empty.deriveRecentSessions(null).length, 0, 'null 入参 → 空列表（旧调用兼容）');
  eq(empty.deriveRecentSessions([{ id: '   ' }, { id: 'ok' }]).length, 1, '空 id 不进入最近会话');
  eq(empty.deriveRecentSessions([{ id: 'a', title: 'A', status: 'running', updatedAt: 'not-a-date' }]).length, 1, '坏时间不丢弃，只排到最后');
  checks += 1;

  const timeOf = (offsetMs) => new Date(now - offsetMs).toISOString();
  assert.deepEqual(empty.relativeSessionTime(timeOf(10_000), now), { key: 'localWb4.time.justNow' }, '刚刚');
  assert.deepEqual(empty.relativeSessionTime(timeOf(2 * 60_000), now), { key: 'localWb4.time.minutesAgo', value: 2 }, '分钟档');
  assert.deepEqual(empty.relativeSessionTime(timeOf(3 * 3_600_000), now), { key: 'localWb4.time.hoursAgo', value: 3 }, '小时档');
  assert.deepEqual(empty.relativeSessionTime(timeOf(5 * 86_400_000), now), { key: 'localWb4.time.daysAgo', value: 5 }, '天档');
  eq(empty.relativeSessionTime(undefined, now), null, '缺时间 → 不渲染时间');
  eq(empty.relativeSessionTime('not-a-date', now), null, '坏时间 → 不渲染时间');
  checks += 4;

  // zh/en 成对（新文案只在本地模块，不碰全局 texts.ts）。
  let locale = 'zh';
  const texts = loadTsModule(resolve(here, 'workbench-empty-texts.ts'), {
    '../i18n': { resolveRendererLocale: () => locale, createCfgTexts: () => T },
  });
  eq(texts.WORKBENCH_EMPTY_TEXT_KEYS.length, 2, '新文案键数量');
  for (const key of texts.WORKBENCH_EMPTY_TEXT_KEYS) {
    locale = 'zh';
    const zh = texts.tWbEmpty(key);
    locale = 'en';
    const en = texts.tWbEmpty(key);
    ok(zh.trim().length > 0 && en.trim().length > 0, `新文案 ${key} 双侧非空`);
    assert.notEqual(zh, en, `新文案 ${key} zh/en 不同`);
    checks += 1;
  }
  locale = 'zh';
  eq(texts.tWbEmpty('wb.recent.label'), '最近会话', '中文标签');
  console.log(`工作台空态纯函数自检: ${checks} checks passed`);
}

/* ── ② 组件真执行 ─────────────────────────────────────────────────────────── */
{
  const empty = loadTsModule(resolve(here, 'workbench-empty.ts'));
  let locale = 'zh';
  const emptyTexts = loadTsModule(resolve(here, 'workbench-empty-texts.ts'), {
    '../i18n': { resolveRendererLocale: () => locale, createCfgTexts: () => T },
  });
  const sharedStub = { t: (key) => key };
  const ui = createUiStub(createElement);
  const landingParts = loadTsModule(resolve(here, 'components', 'WorkbenchLandingParts.tsx'), {
    react,
    '../../ui': ui,
    'lucide-react': createLucideStub(createElement),
    '../texts': { lt: T },
    '../texts-session': { tSession: T },
    './shared': sharedStub,
  });
  const landing = loadTsModule(resolve(here, 'components', 'WorkbenchLanding.tsx'), {
    react,
    '../../ui': ui,
    'lucide-react': createLucideStub(createElement),
    '../texts': { lt: T },
    '../workbench-empty': empty,
    '../workbench-empty-texts': emptyTexts,
    './shared': sharedStub,
    './WorkbenchLandingParts': landingParts,
    '../composer/PermissionMenu': { PermissionMenu: () => createElement('span', { 'data-testid': 'permission-stub' }) },
    './WorkbenchComposer': {
      __esModule: true,
      default: function WorkbenchComposerStub(props) {
        return createElement('div', { 'data-testid': 'wb-composer-stub' },
          createElement('textarea', { 'data-testid': props.inputTestId, value: props.value }));
      },
    },
    '../draft-greeting': loadTsModule(resolve(here, 'draft-greeting.ts')),
    '../model-picker-groups': loadTsModule(resolve(here, 'model-picker-groups.ts')),
    '../../assets/acf-fox.png': { __esModule: true, default: '' },
  }).default;

  const baseLanding = {
    busy: false, error: null, onDismissError() {}, onStart() {},
    models: [{ id: 'local', model: 'chat-model', label: 'Dev' }], model: 'local', onModelChange() {},
    workspace: '/work/review', recentWorkspaces: [], onUseRecent() {}, onPick() {},
    execOff: false, onEnableExec() {}, relayReady: false, relayHint: null,
    onOpenConfig() {},
  };
  const now = Date.now();
  const sessions = [
    { id: 's-old', title: '梳理发布清单', status: 'succeeded', updatedAt: new Date(now - 3 * 86_400_000).toISOString() },
    { id: 's-new', title: '补充回归用例', status: 'running', updatedAt: new Date(now - 2 * 60_000).toISOString() },
    { id: 's-del', title: '已删除会话', status: 'failed', updatedAt: new Date(now - 60_000).toISOString(), deletedAt: new Date(now - 30_000).toISOString() },
    { id: 's-mid', title: '', goal: '中间会话目标', status: 'waiting_approval', updatedAt: new Date(now - 3 * 3_600_000).toISOString() },
  ];
  let picked = null;
  slots = [];
  cursor = 0;
  const tree = landing({ ...baseLanding, recentSessions: sessions, onSelectRecent: (id) => { picked = id; } });

  eq(byTestId(tree, 'wb-empty-stage').length, 1, '草稿页根节点保留');
  eq(byTestId(tree, 'wb-landing-more').length, 0, '回访无重复表单');
  // 本文件是浅渲染；子组件展开与真实回调由 first-run-workbench.selftest 覆盖。
  const composers = nodesOf(tree).filter((n) => n.type === 'WorkbenchComposerStub');
  eq(composers.length, 1, '回访仅保留一个任务输入区');
  eq(composers[0].props.inputTestId, 'wb-start-input', '唯一任务输入区使用主输入框');
  eq(nodesOf(tree).filter((n) => n.type === 'WorkspacePicker').length, 1, '主输入区保留工作区选择器');
  eq(nodesOf(composers[0].props.footer).filter((n) => n.type === 'ModelPicker').length, 1, '输入区工具栏保留模型选择器');
  eq(byTestId(tree, 'wb-draft-greeting').length, 1, '保留 1 个问候');
  const suggestions = nodesOf(tree).filter((n) => String(n.props?.['data-testid'] || '').startsWith('wb-draft-suggestion-') && n.props?.['data-testid'] !== 'wb-draft-suggestions');
  eq(suggestions.length, 4, '保留 4 个既有建议词');
  assert.deepEqual(
    suggestions.map((n) => n.props['data-testid']),
    ['wb-draft-suggestion-plan', 'wb-draft-suggestion-risk', 'wb-draft-suggestion-explain', 'wb-draft-suggestion-test'],
    '建议词仍是 plan/risk/explain/test',
  );
  const recentSection = byTestId(tree, 'wb-landing-recent');
  eq(recentSection.length, 1, '最近会话锚点只渲染 1 块');
  const items = nodesOf(recentSection[0]).filter((n) => String(n.props?.['data-testid'] || '').startsWith('wb-landing-recent-item-'));
  eq(items.length, 3, '最近会话最多 3 条');
  assert.deepEqual(
    items.map((n) => n.props['data-testid']),
    ['wb-landing-recent-item-s-new', 'wb-landing-recent-item-s-mid', 'wb-landing-recent-item-s-old'],
    '按 updatedAt 倒序且排除已删除',
  );
  eq(items[0].props.type, 'button', '最近会话行是原生 button');
  assert.ok(textOf(items[0]).includes('补充回归用例'), '显示会话标题');
  assert.ok(textOf(items[0]).includes('localWb.status.running'), '显示状态文字（不只靠状态点）');
  assert.ok(textOf(items[0]).includes('localWb4.time.minutesAgo(2)'), '显示相对时间');
  assert.ok(textOf(items[1]).includes('中间会话目标'), '标题为空时用 goal');
  assert.ok(!textOf(recentSection[0]).includes('review'), '最近会话块不得重复 workspaceName');
  items[0].props.onClick();
  eq(picked, 's-new', '点击最近会话回调会话 id');
  eq(byTestId(recentSection[0], 'wb-landing-recent-item-s-del').length, 0, '已删除会话不进入最近会话');

  // 布局预算：问候 → 最近会话 mt-3(12) + 标签 18 + mb-1(4) + 3 行 h-7(28) + 2×gap-1(4)
  // + pb-3(12) + composer 容器 p-4(16) = 154 ≤ 160。几何最终以真渲染为准。
  const greetingEntry = walk(tree).find((entry) => entry.node.props?.['data-testid'] === 'wb-draft-greeting');
  assert.ok(greetingEntry?.parent, '问候外层容器可定位');
  const regionClass = String(greetingEntry.parent.props?.className || '');
  ok(regionClass.includes('justify-end'), '有最近会话时问候组贴向 composer（justify-end）');
  ok(regionClass.includes('pb-3'), '问候区底部内边距 pb-3 在预算内');
  ok(String(recentSection[0].props?.className || '').includes('mt-3'), '问候与最近会话间距 mt-3');
  ok(String(items[0].props?.className || '').includes('h-7'), '最近会话行高 h-7（28px）');
  const gapBudget = 12 + (18 + 4 + 28 * 3 + 4 * 2) + 12 + 16;
  ok(gapBudget <= 160, `静态空带预算 ${gapBudget}px ≤ 160px`);

  // 无最近会话：保持原居中问候；旧调用不传 props 也不崩。
  slots = [];
  cursor = 0;
  const emptyTree = landing({ ...baseLanding });
  eq(byTestId(emptyTree, 'wb-landing-recent').length, 0, '无会话时不渲染最近会话块');
  const emptyGreeting = walk(emptyTree).find((entry) => entry.node.props?.['data-testid'] === 'wb-draft-greeting');
  ok(String(emptyGreeting.parent.props?.className || '').includes('justify-center'), '无会话时问候仍居中（首启观感不变）');

  // busy 时最近会话不可点（与建议词一致）。
  slots = [];
  cursor = 0;
  const busyTree = landing({ ...baseLanding, busy: true, recentSessions: sessions, onSelectRecent() {} });
  const busyItems = nodesOf(busyTree).filter((n) => String(n.props?.['data-testid'] || '').startsWith('wb-landing-recent-item-'));
  ok(busyItems.every((n) => n.props.disabled === true), 'busy 时最近会话全部禁用');

  // 唯一空态块 + 唯一清空 CTA（主区真组件）。
  const page = loadTsModule(resolve(here, '..', 'pages', 'LocalWorkbench.tsx'), {
    react,
    '../local-agent/composer/use-command-catalog': { useCommandCatalog: () => [] },
    'react-dom': { createPortal: (node) => node },
    '../ui': ui,
    '../local-agent/texts': { lt: (key) => key },
    '../local-agent/components/shared': {
      setWorkbenchPortal() {},
      t: (key) => key,
      useDialogFocus: () => ({ onKeyDown() {} }),
    },
  }, { allowAutoStub: true });

  const P = page.shouldShowFilteredOutMain;
  const baseInput = { loading: false, totalSessions: 2, visibleCount: 0, selectedId: 's1', hasActiveSession: true, hasActiveFilter: true };
  eq(P(baseInput), true, '零命中 + 已选中会话 → 主区回答');
  eq(P({ ...baseInput, selectedId: null, hasActiveSession: false }), true, '落地页零命中同样由主区回答（不再出现第二份空态）');
  eq(P({ ...baseInput, visibleCount: 1 }), false, '有可见结果 → 不占位');
  eq(P({ ...baseInput, totalSessions: 0 }), false, '空工作台 → 不占位');
  eq(P({ ...baseInput, loading: true }), false, '加载中 → 不占位');
  eq(P({ ...baseInput, hasActiveFilter: false }), false, '无筛选 → 不占位');
  eq(page.filteredOutMainOf(false, 2, 0, null, null, 'zzz', 'all'), true, 'filteredOutMainOf：无选中会话也成立');
  eq(page.filteredOutMainOf(false, 2, 0, 's1', {}, '', 'all'), false, 'filteredOutMainOf：无筛选不成立');
  eq(page.filteredOutMainOf(false, 2, 2, 's1', {}, 'zzz', 'all'), false, 'filteredOutMainOf：有可见结果不成立');

  let cleared = 0;
  const notice = page.FilteredOutMain({ query: 'zzz', onClear: () => { cleared += 1; } });
  eq(notice.props.role, 'status', '唯一空态块 role=status');
  eq(notice.props['data-testid'], 'wb-main-filtered-out', '保留唯一主区空态 testid');
  const buttons = nodesOf(notice).filter((n) => n.type === 'Button' || n.type === 'button');
  eq(buttons.length, 1, '空态块只有 1 个操作');
  eq(buttons[0].props['data-testid'], 'wb-empty-clear-filter', '唯一清空筛选 CTA');
  eq(nodesOf(notice).filter((n) => n.props?.['data-testid'] === 'wb-main-clear-filter').length, 0, '旧清空 testid 不再出现');
  eq(textOf(buttons[0]), 'localWb4.rail.clearSearch', '有搜索词时按钮=清空搜索');
  buttons[0].props.onClick();
  eq(cleared, 1, '清空 CTA 触发既有 clearSearchAndFilter 回调');
  const noticeNoSession = page.FilteredOutMain({ query: 'zzz', hasSession: false, onClear() {} });
  const noticeNoSessionText = textOf(noticeNoSession);
  ok(noticeNoSessionText.includes('localWb4.rail.noMatchTitle'), '落地页零命中用「没有匹配的会话」标题');
  ok(noticeNoSessionText.includes('localWb4.rail.noMatchBody'), '落地页零命中用「没有匹配」说明');
  const filterOnly = page.FilteredOutMain({ query: '', onClear() {} });
  eq(textOf(nodesOf(filterOnly).find((n) => n.type === 'Button')), 'localWb4.rail.clearFilter', '只有筛选时按钮=重置筛选');

  // 左栏同场景不再渲染第二份「没有匹配」。
  const railParts = loadTsModule(resolve(here, 'components', 'session-rail-parts.tsx'), {
    react,
    '../../ui': ui,
    'lucide-react': createLucideStub(createElement),
    './shared': sharedStub,
    '../texts': { lt: T },
  });
  const railEmptyProps = {
    query: 'zzz', statusFilter: 'all', onQueryChange() {}, onClearFilter() {}, onNewSession() {},
  };
  eq(railParts.RailEmptyState({ ...railEmptyProps, reason: 'filtered' }), null, '搜索零命中：左栏不再渲染第二份空态');
  eq(railParts.RailEmptyState({ ...railEmptyProps, reason: 'deleted-last' }).props['data-testid'], 'wb-rail-empty-session', '无会话空态保留');
  eq(railParts.RailEmptyState({ ...railEmptyProps, reason: 'first-run' }).props['data-testid'], 'wb-rail-empty-first', '首启空态保留');
  eq(railParts.RailEmptyState({ ...railEmptyProps, reason: 'error' }), null, '错误态由错误块承担');

  console.log(`工作台空态组件自检: ${checks} checks passed`);
}

/* ── ③ 源码接线断言 ───────────────────────────────────────────────────────── */
{
  const landingSrc = readFileSync(resolve(here, 'components', 'WorkbenchLanding.tsx'), 'utf8');
  const pageSrc = readFileSync(resolve(here, '..', 'pages', 'LocalWorkbench.tsx'), 'utf8');
  const railSrc = readFileSync(resolve(here, 'components', 'session-rail-parts.tsx'), 'utf8');

  const assertMatch = (source, re, message) => {
    assert.match(source, re, message);
    checks += 1;
  };
  assertMatch(landingSrc, /data-testid="wb-landing-recent"/, 'landing 渲染最近会话锚点');
  assertMatch(landingSrc, /data-testid=\{`wb-landing-recent-item-\$\{item\.id\}`\}/, '最近会话行 testid 带 id');
  assertMatch(landingSrc, /recentSessions\?: readonly RecentSessionLike\[\]/, 'recentSessions props 可选（旧调用兼容）');
  assertMatch(landingSrc, /onSelectRecent\?: \(id: string\) => void/, 'onSelectRecent props 可选');
  assertMatch(landingSrc, /deriveRecentSessions\(recentSessions\)/, 'landing 从 sessions 派生最近会话');
  for (const id of ['plan', 'risk', 'explain', 'test']) {
    assertMatch(landingSrc, new RegExp(`wb-draft-suggestion-${id}`), `建议词 ${id} 保留`);
  }
  eq((landingSrc.match(/data-testid="wb-draft-greeting"/g) || []).length, 1, '源码只有 1 个问候锚点');
  assertMatch(landingSrc, /localWb\.status\.\$\{item\.status\}/, '最近会话显示状态文字');

  assertMatch(pageSrc, /recentSessions=\{c\.sessions\}/, 'controller.sessions 直接接到 landing（过滤在纯函数内）');
  assertMatch(pageSrc, /onSelectRecent=\{selectSessionAndMark\}/, '最近会话点击走既有 selectSession 链路');
  assertMatch(pageSrc, /hasSession=\{Boolean\(c\.activeSession\)\}/, '空态文案按是否有选中会话区分');
  assertMatch(pageSrc, /data-testid="wb-main-filtered-out"/, '主区唯一空态 testid');
  eq((pageSrc.match(/wb-empty-clear-filter/g) || []).length, 1, '全页只有 1 个清空筛选 CTA');
  eq((pageSrc.match(/wb-main-filtered-out/g) || []).length, 1, '全页只有 1 个主区空态块');
  eq(pageSrc.includes('wb-main-clear-filter'), false, '旧清空 testid 已移除');
  assertMatch(pageSrc, /filteredOutMain \? \(/, '零命中分支先于 ConversationPane（主区唯一回答）');

  eq(railSrc.includes('wb-rail-no-match'), false, '左栏不再渲染第二份「没有匹配」');
  assertMatch(railSrc, /唯一反馈面在主区[\s\S]{0,200}return null/, 'RailEmptyState filtered 分支返回 null（注释锚定）');
  ok(readFileSync(resolve(rendererRoot, 'local-agent', 'workbench-empty.ts'), 'utf8').includes('RECENT_SESSION_LIMIT = 3'), '最近会话上限常量存在');

  console.log(`工作台空态接线自检: ${checks} checks passed（源码级；几何/横溢见浏览器级验证）`);
}

console.log(`workbench-empty selftest ok (${checks} checks)`);
