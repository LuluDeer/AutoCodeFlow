/**
 * D21 后台工作面板自检：纯投影 / 面板状态与回调 / 控制器与接线源码断言。
 * 不跑真实 DOM，用 TS 转 CJS + 最小 React 替身真执行组件函数。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createLucideStub, createUiStub } from '../selftest-ui-stub.mjs';

const here = resolve(import.meta.dirname);
const root = resolve(here, '..');
const ts = (await import('typescript')).default;

function loadTsModule(file, deps = {}) {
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
    throw new Error(`background-works selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

function createElement(type, props, ...children) {
  const flat = children.flat(Infinity).filter(
    (value) => value !== null && value !== undefined && value !== false && value !== true,
  );
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props ?? {},
    children: flat,
  };
}

let hookValues = [];
let hookIndex = 0;
const react = {
  __esModule: true,
  Fragment: Symbol('Fragment'),
  createElement,
  useState(initial) {
    const index = hookIndex;
    hookIndex += 1;
    if (!(index in hookValues)) {
      hookValues[index] = typeof initial === 'function' ? initial() : initial;
    }
    return [hookValues[index], (next) => {
      hookValues[index] = typeof next === 'function' ? next(hookValues[index]) : next;
    }];
  },
};
react.default = react;

function renderPanel(props) {
  hookIndex = 0;
  return Panel(props);
}

function resetHooks() {
  hookValues = [];
  hookIndex = 0;
}

function byTestId(node, id, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (node.props?.['data-testid'] === id) out.push(node);
  for (const child of node.children ?? []) byTestId(child, id, out);
  return out;
}

function textOf(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node));
    return out;
  }
  if (!Array.isArray(node) && typeof node === 'object') {
    for (const child of node.children ?? []) textOf(child, out);
  }
  return out;
}

const vm = loadTsModule(resolve(root, 'view-model.ts'), {
  './types': { RELAY_MODEL_ID: '__relay__' },
  './context-budget': loadTsModule(resolve(root, 'context-budget.ts')),
  './followup-texts': { tFollow: (key) => key },
});
const subagents = loadTsModule(resolve(here, 'subagents.ts'));
const works = loadTsModule(resolve(here, 'background-works.ts'), {
  '../view-model': vm,
  './subagents': subagents,
});

let locale = 'zh';
const texts = loadTsModule(resolve(here, 'background-works-texts.ts'), {
  '../../i18n': { getRendererLocale: () => locale },
});
const Panel = loadTsModule(resolve(root, 'components', 'BackgroundWorksPanel.tsx'), {
  react,
  'lucide-react': createLucideStub(createElement),
  '../../ui': createUiStub(createElement),
  '../conversation/background-works-texts': texts,
}).default;

// ① zh/en 键位成对 + locale 切换。
assert.deepEqual(
  Object.keys(texts.BACKGROUND_WORKS_TEXTS_ZH).sort(),
  Object.keys(texts.BACKGROUND_WORKS_TEXTS_EN).sort(),
  'D21：后台工作中英文案必须逐键成对',
);
assert.equal(texts.backgroundWorksT('backgroundWorks.title'), '后台工作');
locale = 'en';
assert.equal(texts.backgroundWorksT('backgroundWorks.title'), 'Background work');
locale = 'zh';

// ② 纯投影：排除当前会话、仅活跃态、真实字段、标题/goal 截断、脏数据容错。
{
  const longTitle = '标'.repeat(60);
  const sessions = [
    { id: 'current', title: '当前会话', goal: '当前', status: 'running', workspaceRoot: '/work/current' },
    { id: 'queued', title: '  排队   任务  ', goal: '不应展示', status: 'queued', workspaceRoot: '/work/proj/' },
    { id: 'approval', title: '', goal: '等待审批', status: 'waiting_approval', workspaceRoot: 'C:\\repo\\demo' },
    { id: 'running', title: `  ${longTitle}  `, goal: '', status: 'running', workspaceRoot: '/work/long' },
    { id: 'done', title: '已完成', status: 'succeeded', workspaceRoot: '/work/done' },
    { id: 'deleted', title: '软删', status: 'running', deletedAt: '2026-01-01T00:00:00Z', workspaceRoot: '/work/del' },
    { id: 'idle', title: '空闲', status: 'idle', workspaceRoot: '/work/idle' },
    null,
    undefined,
    'bad',
    {},
    { id: 42, title: '数字 id', status: 'running' },
    { id: 'no-title', title: '', goal: '', status: 'running', workspaceRoot: '/work/empty' },
  ];
  const view = works.projectBackgroundWorks(sessions, 'current');
  assert.deepEqual(view.items.map((item) => item.id), ['queued', 'approval', 'running'], '只保留非当前的三条活跃会话');
  assert.equal(view.count, 3, '计数等于真实投影条数');
  assert.equal(view.items[0].title, '排队 任务', 'title 折叠空白后展示');
  assert.equal(view.items[0].workspaceName, 'proj', 'workspace 只展示 basename');
  assert.equal(view.items[1].title, '等待审批', 'title 为空时回落到真实 goal');
  assert.equal(view.items[1].workspaceName, 'demo', 'Windows 路径也只取 basename');
  assert.equal(view.items[2].title, `${'标'.repeat(works.BACKGROUND_WORK_TITLE_MAX)}…`, '超长标题按码点截断');
  assert.deepEqual(view.items.map((item) => item.status), ['queued', 'waiting_approval', 'running'], '状态来自真实会话字段');
  assert.deepEqual(works.projectBackgroundWorks(null, 'current'), { items: [], count: 0 });
  assert.deepEqual(works.projectBackgroundWorks('bad', null), { items: [], count: 0 });
  assert.equal(works.clipBackgroundWorkText(null), '', '脏标题不得上屏');
}

// ③ 面板空态：面板自身给出空态 testid，ConversationPane 负责无工作时不挂载整块。
resetHooks();
{
  const tree = renderPanel({ works: { items: [], count: 0 }, onOpen() {}, onCancel() {} });
  assert.equal(byTestId(tree, 'wb-background-works-empty').length, 1, '空工作有可见空态');
  assert.equal(byTestId(tree, 'wb-background-works').length, 0, '空态不渲染整块面板');
}

// ④ 面板有工作：testid/aria/真实字段/打开与取消回调。
resetHooks();
{
  const opened = [];
  const cancelled = [];
  const view = works.projectBackgroundWorks([
    { id: 'a', title: '任务 A', goal: '', status: 'running', workspaceRoot: '/work/alpha' },
    { id: 'b', title: '任务 B', goal: '', status: 'queued', workspaceRoot: '/work/beta' },
  ], 'current');
  let tree = renderPanel({ works: view, onOpen: (id) => opened.push(id), onCancel: (id) => cancelled.push(id) });
  assert.equal(byTestId(tree, 'wb-background-works').length, 1, '有工作渲染整块面板');
  assert.equal(byTestId(tree, 'wb-background-works')[0].props['aria-label'], '后台工作');
  assert.equal(byTestId(tree, 'wb-background-work-count').length, 1);
  assert.equal(textOf(byTestId(tree, 'wb-background-work-count')[0]).join(''), '2 项进行中', '真实计数');
  assert.equal(byTestId(tree, 'wb-background-work-item').length, 2, '每条真实工作一项');
  assert.equal(byTestId(tree, 'wb-background-work-open').length, 2);
  assert.equal(byTestId(tree, 'wb-background-work-cancel').length, 2);
  const itemText = textOf(byTestId(tree, 'wb-background-work-item')[0]).join('');
  assert.match(itemText, /任务 A/, '展示真实 title');
  assert.match(itemText, /运行中/, '展示真实状态标签');
  assert.match(itemText, /工作区：alpha/, '展示真实 workspace basename');
  assert.equal(byTestId(tree, 'wb-background-work-open')[0].props['aria-label'], '打开会话：任务 A');
  assert.equal(byTestId(tree, 'wb-background-work-cancel')[0].props['aria-label'], '取消会话：任务 A');
  byTestId(tree, 'wb-background-work-open')[0].props.onClick();
  byTestId(tree, 'wb-background-work-cancel')[1].props.onClick();
  assert.deepEqual(opened, ['a'], '打开回调只传被点项 id');
  assert.deepEqual(cancelled, ['b'], '取消回调只传被点项 id');

  // ⑤ 展开/折叠：本地状态，列表保留但 hidden 切换，toggle 带完整 aria。
  const toggle = byTestId(tree, 'wb-background-works-toggle')[0];
  assert.equal(toggle.props['aria-expanded'], true);
  assert.equal(toggle.props['aria-controls'], 'wb-background-works-list');
  assert.equal(toggle.props['aria-label'], '折叠后台工作');
  toggle.props.onClick();
  tree = renderPanel({ works: view, onOpen() {}, onCancel() {} });
  const collapsedToggle = byTestId(tree, 'wb-background-works-toggle')[0];
  assert.equal(collapsedToggle.props['aria-expanded'], false, '点击后折叠');
  assert.equal(collapsedToggle.props['aria-label'], '展开后台工作');
  assert.equal(byTestId(tree, 'wb-background-works-list').length, 1, '折叠时列表仍保留供 aria-controls 引用');
  assert.equal(byTestId(tree, 'wb-background-works-list')[0].props.hidden, true, '折叠时列表隐藏');
  collapsedToggle.props.onClick();
  tree = renderPanel({ works: view, onOpen() {}, onCancel() {} });
  assert.equal(byTestId(tree, 'wb-background-works-list')[0].props.hidden, false, '再次点击展开');
}

// ⑥ 在途/无桥禁用取消并说明原因。
for (const [props, reason] of [
  [{ busy: true, bridgeReady: true }, '操作进行中，暂不可取消'],
  [{ busy: false, bridgeReady: false }, '本地执行器桥不可用，无法取消'],
]) {
  resetHooks();
  const view = works.projectBackgroundWorks([
    { id: 'a', title: '任务 A', goal: '', status: 'running', workspaceRoot: '/work/alpha' },
  ], 'current');
  const tree = renderPanel({ works: view, onOpen() {}, onCancel() {}, ...props });
  const cancel = byTestId(tree, 'wb-background-work-cancel')[0];
  assert.equal(cancel.props.disabled, true, '在途/无桥时取消按钮禁用');
  assert.equal(cancel.props.title, reason, '禁用原因通过 title 说明');
  assert.match(textOf(tree).join(''), new RegExp(reason), '禁用原因在面板内可见');
}

// ⑥b R16：真实 parentId 只投影徽标，不改计数 / 打开 / 取消语义。
resetHooks();
{
  const view = works.projectBackgroundWorks([
    { id: 'parent', title: '父会话', goal: '', status: 'running', workspaceRoot: '/work/p' },
    { id: 'child', title: '子任务 A', goal: '', status: 'running', workspaceRoot: '/work/p', parentId: 'parent' },
  ], 'parent');
  assert.equal(view.items.length, 1, '只投影一条真实后台工作');
  assert.equal(view.items[0].isSubsession, true, '真实 parentId 投影为子会话');
  const opened = [];
  const cancelled = [];
  const tree = renderPanel({
    works: view,
    onOpen: (id) => opened.push(id),
    onCancel: (id) => cancelled.push(id),
  });
  assert.equal(byTestId(tree, 'wb-subagent-badge').length, 1, '子会话项显示固定徽标 testid');
  assert.match(textOf(byTestId(tree, 'wb-subagent-badge')[0]).join(''), /子会话/, '徽标文案来自现有文案表');
  byTestId(tree, 'wb-background-work-open')[0].props.onClick();
  byTestId(tree, 'wb-background-work-cancel')[0].props.onClick();
  assert.deepEqual(opened, ['child'], '徽标不影响打开回调');
  assert.deepEqual(cancelled, ['child'], '徽标不影响取消回调');

  const plain = works.projectBackgroundWorks([
    { id: 'other', title: '普通任务', goal: '', status: 'running', workspaceRoot: '/work/o' },
  ], 'parent');
  assert.equal(plain.items[0].isSubsession, false, '无 parentId 不是子会话');
  resetHooks();
  const plainTree = renderPanel({ works: plain, onOpen() {}, onCancel() {} });
  assert.equal(byTestId(plainTree, 'wb-subagent-badge').length, 0, '普通会话不渲染徽标');
}

// ⑦ 控制器源码接线：cancelSession 走 api.cancel(id)，失败走 fail('cancel', retry)，
//    成功只由 runAction 合并列表，且仅当前选中会话才写 detail；不得复用 cancel() 的 detail 路径。
{
  const controllerSrc = readFileSync(resolve(root, 'components', 'useLocalWorkbenchController.ts'), 'utf8');
  const start = controllerSrc.indexOf('async function cancelSession(');
  const end = controllerSrc.indexOf('async function decide(', start);
  assert.ok(start >= 0 && end > start, '控制器必须导出 cancelSession 实现');
  const block = controllerSrc.slice(start, end);
  assert.ok(block.includes('runAction('), 'cancelSession 走既有 runAction 合并会话列表');
  assert.ok(block.includes("t('localWb.error.cancelFailed')"), '失败文案沿用既有取消失败文案');
  assert.ok(block.includes("'cancel'"), '失败动作分类为 cancel');
  assert.ok(block.includes('() => api.cancel(id)'), '取消任意后台会话必须传 id');
  assert.ok(block.includes('void cancelSession(id)'), '重试闭包指向自身并携带 id');
  assert.ok(!block.includes('focusWorkbenchConversation'), '后台取消不得抢焦点');
  const writes = block.split('\n').filter((line) => line.includes('writeDetail('));
  assert.equal(writes.length, 1, '只允许一处写 detail');
  assert.match(writes[0], /if \(id === selectedRef\.current\) writeDetail\(session\);/, '仅当前选中会话才写 detail');
  assert.ok(controllerSrc.includes('selectSession, cancelSession,'), '控制器返回 cancelSession');

  const paneSrc = readFileSync(resolve(root, 'components', 'ConversationPane.tsx'), 'utf8');
  assert.match(paneSrc, /backgroundWorks\.items\.length > 0 \? \(\s*<BackgroundWorksPanel/, '空工作不挂载整块面板');
  assert.match(
    paneSrc,
    /className="wb-conversation-scroll[\s\S]*?<ConversationFlowLine[\s\S]*?<BackgroundWorksPanel/,
    'W2：面板收进对话流内展开区（滚动区之后、流内行之下）',
  );
  assert.ok(!paneSrc.includes('wb-conversation-status-strip'), 'W2：顶部状态条横幅已移除');
  const pageSrc = readFileSync(resolve(root, '..', 'pages', 'LocalWorkbenchRender.tsx'), 'utf8');
  assert.match(pageSrc, /projectBackgroundWorks\(c\.sessions, c\.selectedId\)/, '组合层投影真实会话列表');
  assert.match(pageSrc, /onOpenBackgroundWork: c\.selectSession/, '打开入口调用现有 selectSession');
  assert.match(pageSrc, /onCancelBackgroundWork: \(id\) => \{ void c\.cancelSession\(id\); \}/, '取消入口调用 cancelSession');
}

console.log('D21 background-works selftest: 投影/面板/回调/禁用/接线 全部通过');
