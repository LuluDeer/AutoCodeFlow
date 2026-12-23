/**
 * R35 D1：R33 IA 后把待审批/失败提醒（attention badge）重新挂到当前 IA 的
 * 工作台入口 ModeSwitch 的自检（裸 Node，无 DOM/JSDOM；组件源码真转译执行）。
 *
 * 覆盖：
 *  - 无待处理不显示；计数显示；>99 → 99+；failed → danger 色，否则 warning 色；
 *  - 展开态与折叠态（compact）都可见；aria-label/title 带计数；
 *  - 点击带角标的「工作台」按钮仍走 onSelect('workbench')；
 *  - 不新增第二个铃铛：ModeSwitch 不渲染 wb-pending-approvals，全仓该 testid 只在
 *    WorkbenchHeader 出现一次；工作台内 SessionRail 的 ModeSwitch 不传 badge；
 *  - useTabSelector（真模块）：count>0 + firstNeedSessionId 时切到工作台在下一帧
 *    dispatch WORKBENCH_FOCUS_SESSION_EVENT 直达首个待处理会话；count=0 / 无 id /
 *    非工作台 tab 不发；
 *  - useWorkbenchAttention.markSeen：调 electronAPI.markSessionRead(id) 并只清该项；
 *  - 源码锚点：Sidebar 把 workbenchBadge 交给 ModeSwitch、旧 NavButton 死分支已删、
 *    ShellChromeValue 不再有 workbenchBadge、App 仍把 markSeen 接到 ShellContent。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const rendererRoot = resolve(here, '..');
const ts = (await import('typescript')).default;
const React = (await import('react')).default ?? (await import('react'));
const { renderToStaticMarkup } = await import('react-dom/server');
const { createUiStub, createLucideStub } = await import('./selftest-ui-stub.mjs');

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
    throw new Error(`attention-badge selftest: unexpected dependency ${id}`);
  };
  new Function('require', 'module', 'exports', js)(requireStub, mod, mod.exports);
  return mod.exports;
}

const lt = (key, ...args) => key + (args.length ? `(${args.join('|')})` : '');
const reactDep = { ...React, __esModule: true, default: React };

function uiForRender() {
  const ui = createUiStub(React.createElement);
  ui.Tooltip = ({ children }) => React.createElement(React.Fragment, null, children);
  ui.TooltipTrigger = ({ children }) => children;
  ui.TooltipContent = ({ children }) => React.createElement('span', null, children);
  return ui;
}

const ModeSwitch = loadTsModule(resolve(rendererRoot, 'components', 'shell', 'ModeSwitch.tsx'), {
  react: reactDep,
  'lucide-react': createLucideStub(React.createElement),
  '../../ui': uiForRender(),
  '../../local-agent/texts': { lt },
}).default;

// 仅用于点击断言：useRef 用替身，直接调用组件函数得到元素树（同 executor-metrics 自检）。
const ModeSwitchWithStubHooks = loadTsModule(resolve(rendererRoot, 'components', 'shell', 'ModeSwitch.tsx'), {
  react: { ...React, __esModule: true, default: React, useRef: (value) => ({ current: value }) },
  'lucide-react': createLucideStub(React.createElement),
  '../../ui': uiForRender(),
  '../../local-agent/texts': { lt },
}).default;

function walk(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) { for (const child of node) walk(child, out); return out; }
  if (typeof node !== 'object') return out;
  out.push(node);
  if (node.props && node.props.children !== undefined) walk(node.props.children, out);
  return out;
}
const byTestId = (tree, id) => walk(tree).filter((el) => el.props?.['data-testid'] === id);

let cases = 0;
const failures = [];
function check(name, fn) {
  cases += 1;
  try {
    fn();
    console.log('  ✓ ' + name);
  } catch (err) {
    failures.push(name + ': ' + (err?.message ?? String(err)));
    console.error('  ✘ ' + name);
    console.error('    ' + (err?.message ?? String(err)));
  }
}

const renderSwitch = (props) => renderToStaticMarkup(React.createElement(ModeSwitch, props));

check('ModeSwitch：无待处理（undefined / count=0）不渲染角标，aria 不带计数', () => {
  for (const badge of [undefined, { count: 0, failed: true }]) {
    const html = renderSwitch({ mode: 'executor', onSelect() {}, compact: false, workbenchBadge: badge });
    assert.ok(!html.includes('mode-switch-workbench-badge'), '无待处理不得渲染角标');
    assert.ok(html.includes(`aria-label="${lt('modeSwitch.workbench')}"`), 'aria-label 回到普通标签');
    assert.ok(!html.includes('wb-pending-approvals'), 'ModeSwitch 不得渲染审批铃铛');
  }
});

check('ModeSwitch：展开态计数角标 + warning 色 + aria/title 带计数', () => {
  const html = renderSwitch({ mode: 'executor', onSelect() {}, compact: false, workbenchBadge: { count: 3, failed: false } });
  assert.equal((html.match(/data-testid="mode-switch-workbench-badge"/g) ?? []).length, 1, '恰好一个角标');
  assert.ok(html.includes('>3</span>'), '角标显示计数 3');
  assert.ok(html.includes('bg-warning') && !html.includes('bg-danger'), '无失败用 warning 色');
  const pendingAria = lt('modeSwitch.workbenchPendingAria', lt('modeSwitch.workbench'), 3);
  assert.ok(html.includes(`aria-label="${pendingAria}"`), 'aria-label 带待处理计数');
  assert.ok(html.includes(`title="${pendingAria}"`), 'title 带待处理计数');
  assert.ok(!html.includes('wb-pending-approvals'), '不重复 R34 铃铛');
});

check('ModeSwitch：failed → danger 色；count>99 → 99+', () => {
  const html = renderSwitch({ mode: 'executor', onSelect() {}, compact: false, workbenchBadge: { count: 120, failed: true } });
  assert.ok(html.includes('>99+</span>'), '超过 99 显示 99+');
  assert.ok(html.includes('bg-danger') && html.includes('text-on-danger'), 'failed 用 danger 色');
  assert.ok(!html.includes('bg-warning'), 'failed 时不再用 warning 色');
});

check('ModeSwitch：折叠态（compact）同样可见角标，aria 带计数', () => {
  const html = renderSwitch({ mode: 'executor', onSelect() {}, compact: true, workbenchBadge: { count: 2, failed: false } });
  assert.equal((html.match(/data-testid="mode-switch-workbench-badge"/g) ?? []).length, 1, '折叠态也渲染角标');
  assert.ok(html.includes('>2</span>'), '折叠态显示计数 2');
  const pendingAria = lt('modeSwitch.workbenchPendingAria', lt('modeSwitch.switchToWorkbench'), 2);
  assert.ok(html.includes(`aria-label="${pendingAria}"`), '折叠态 aria-label 带计数');
  assert.ok(html.includes('data-testid="mode-switch-workbench"'), '折叠态仍是「切换到工作台」单图标按钮');

  const plain = renderSwitch({ mode: 'executor', onSelect() {}, compact: true });
  assert.ok(!plain.includes('mode-switch-workbench-badge'), '无待处理时折叠态不显示角标');
  assert.ok(plain.includes(`aria-label="${lt('modeSwitch.switchToWorkbench')}"`), '无待处理时 aria-label 原样');
});

check('ModeSwitch：带角标时点击「工作台」仍调用 onSelect(workbench)', () => {
  const picked = [];
  const tree = ModeSwitchWithStubHooks({
    mode: 'executor', onSelect: (next) => picked.push(next), compact: false,
    workbenchBadge: { count: 4, failed: true },
  });
  const button = byTestId(tree, 'mode-switch-workbench')[0];
  assert.ok(button, '找到工作台入口按钮');
  button.props.onClick();
  assert.deepEqual(picked, ['workbench']);

  const compactTree = ModeSwitchWithStubHooks({
    mode: 'executor', onSelect: (next) => picked.push(next), compact: true,
    workbenchBadge: { count: 1, failed: false },
  });
  byTestId(compactTree, 'mode-switch-workbench')[0].props.onClick();
  assert.deepEqual(picked, ['workbench', 'workbench']);
});

// ── useTabSelector：切到工作台时直达首个待处理会话（真模块） ────────────────
{
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const events = [];
  const frames = [];
  let focused = null;
  globalThis.window = {
    requestAnimationFrame: (cb) => { frames.push(cb); return frames.length; },
    dispatchEvent: (event) => { events.push(event); return true; },
  };
  globalThis.document = { getElementById: (id) => ({ focus: () => { focused = id; } }) };
  try {
    const selectorMod = loadTsModule(resolve(here, 'attention-tab-selector.ts'), {
      react: { useRef: (value) => ({ current: value }) },
      '../components/shell/nav': {
        NAV_ITEMS: [
          { key: 'workbench', id: 'workbench-tab' },
          { key: 'status', id: 'status-tab' },
        ],
      },
      './useWorkbenchAttention': { WORKBENCH_FOCUS_SESSION_EVENT: 'acf:workbench-focus-session' },
    });

    check('useTabSelector：count>0 + firstNeedSessionId → 下一帧 dispatch 直达事件', () => {
      let chosen = null;
      const select = selectorMod.useTabSelector((tab) => { chosen = tab; }, { count: 2, failed: false }, 'need-1');
      select('workbench');
      assert.equal(chosen, 'workbench', '先切 tab');
      assert.equal(events.length, 0, 'dispatch 在 requestAnimationFrame 里，不抢在同一帧');
      assert.equal(frames.length, 1);
      frames.shift()();
      assert.equal(events.length, 1);
      assert.equal(events[0].type, 'acf:workbench-focus-session');
      assert.deepEqual(events[0].detail, { sessionId: 'need-1' }, 'detail 为 firstNeedSessionId');
    });

    check('useTabSelector：count=0 / 无 firstNeedSessionId / 非工作台 tab 都不发直达事件', () => {
      frames.length = 0;
      const before = events.length;
      let chosen = null;
      const zero = selectorMod.useTabSelector((tab) => { chosen = tab; }, { count: 0, failed: false }, 'need-1');
      zero('workbench');
      const noId = selectorMod.useTabSelector(() => {}, { count: 2, failed: true }, null);
      noId('workbench');
      const other = selectorMod.useTabSelector(() => {}, { count: 2, failed: false }, 'need-1');
      other('status');
      assert.equal(chosen, 'workbench');
      for (const frame of frames.splice(0)) frame();
      assert.equal(events.length, before, '三个分支都不得 dispatch');
    });

    check('useTabSelector：focus=true 仍把焦点交给对应 nav 元素', () => {
      const select = selectorMod.useTabSelector(() => {}, { count: 0, failed: false }, null);
      select('status', true);
      assert.equal(focused, 'status-tab');
    });
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
}

// ── useWorkbenchAttention.markSeen：清该项 + 调 markSessionRead(id) ─────────
{
  const previousWindow = globalThis.window;
  const reads = [];
  globalThis.window = {
    electronAPI: {
      listSessions: async () => ({
        ok: true,
        data: [
          { id: 'need-1', status: 'waiting_approval' },
          { id: 'fail-1', status: 'failed' },
          { id: 'done', status: 'succeeded' },
        ],
      }),
      onLocalAgentEvent: () => () => {},
      markSessionRead: async (id) => { reads.push(id); return { ok: true }; },
    },
  };
  try {
    const slots = [];
    let cursor = 0;
    let pendingEffects = [];
    const react = {
      useState: (initial) => {
        const index = cursor++;
        if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
        return [slots[index], (next) => {
          slots[index] = typeof next === 'function' ? next(slots[index]) : next;
        }];
      },
      useRef: (initial) => {
        const index = cursor++;
        if (!(index in slots)) slots[index] = { current: initial };
        return slots[index];
      },
      useCallback: (fn) => {
        const index = cursor++;
        if (!(index in slots)) slots[index] = fn;
        return slots[index];
      },
      useEffect: (fn) => { pendingEffects.push(fn); },
    };
    const hookModule = loadTsModule(resolve(here, 'useWorkbenchAttention.ts'), { react });
    let mounted = false;
    const render = () => {
      cursor = 0;
      pendingEffects = [];
      const result = hookModule.useWorkbenchAttention('workbench');
      if (!mounted) {
        mounted = true;
        for (const effect of pendingEffects) effect();
      }
      return result;
    };

    let state = render();
    await new Promise((done) => setTimeout(done, 20));
    state = render();
    assert.deepEqual(state.badge, { count: 2, failed: true }, '基线：1 待审批 + 1 失败 = 2');
    assert.equal(state.firstNeedSessionId, 'need-1');

    check('markSeen：只清被选中的那项并调用 electronAPI.markSessionRead(id)', () => {
      state.markSeen('need-1');
      state = render();
      assert.deepEqual(reads, ['need-1'], '选中后走既有 markSessionRead 清未读');
      assert.deepEqual(state.badge, { count: 1, failed: true }, '只清 need-1，fail-1 仍在');
      assert.equal(state.firstNeedSessionId, 'fail-1', '直达目标顺延到下一个待处理会话');
      state.markSeen('fail-1');
      state = render();
      assert.deepEqual(reads, ['need-1', 'fail-1']);
      assert.deepEqual(state.badge, { count: 0, failed: false });
      assert.equal(state.firstNeedSessionId, null);
    });
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
}

// ── 源码锚点：当前 IA 的真实接线（不复制逻辑，只钉住接线点） ─────────────────
check('接线：Sidebar 把 workbenchBadge 交给 ModeSwitch；旧 NavButton 角标死分支已删', () => {
  const sidebar = readFileSync(resolve(rendererRoot, 'components', 'shell', 'Sidebar.tsx'), 'utf8');
  const start = sidebar.indexOf('<ModeSwitch');
  const block = sidebar.slice(start, sidebar.indexOf('/>', start));
  assert.ok(start >= 0 && block.includes('workbenchBadge={workbenchBadge}'), 'ModeSwitch 必须收到 workbenchBadge');
  assert.ok(block.includes("mode={tab === 'employee' ? 'employee' : 'executor'}"), '侧栏 ModeSwitch 随 tab 在 employee/executor 间切换（ADR-054 三模式）');
  assert.ok(!sidebar.includes('workbench-tab-badge'), '旧 NavButton 的 workbench-tab-badge 死分支已删');
  assert.ok(!sidebar.includes('hasBadge'), '旧 hasBadge 死分支已删');
  assert.ok(!sidebar.includes('shell.tabPendingAria'), '旧 NavButton 的 pending aria 分支已删');
});

check('接线：ShellChromeValue 不再有 workbenchBadge；App 仍把它交给 AppWindowShell / selectTab', () => {
  const chrome = readFileSync(resolve(rendererRoot, 'components', 'shell', 'ShellChromeContext.tsx'), 'utf8');
  assert.ok(!chrome.includes('workbenchBadge'), 'ShellChromeValue 无消费者字段已删');
  const app = readFileSync(resolve(rendererRoot, 'App.tsx'), 'utf8');
  const chromeValueBlock = app.slice(app.indexOf('const chromeValue'), app.indexOf('return (', app.indexOf('const chromeValue')));
  assert.ok(!chromeValueBlock.includes('workbenchBadge'), 'chromeValue 不再塞 workbenchBadge');
  assert.ok(app.includes('workbenchBadge={workbenchBadge}'), 'AppWindowShell 仍收到 workbenchBadge');
  assert.ok(app.includes("from './local-agent/attention-tab-selector'"), 'useTabSelector 来自可自检的独立模块');
  assert.ok(app.includes('useTabSelector(setTab, workbenchBadge, firstNeedSessionId)'), 'selectTab 仍带 badge + firstNeedSessionId');
});

check('接线：markSeen 仍经 ShellContent 接到工作台；唯一铃铛仍在 WorkbenchHeader', () => {
  const parts = readFileSync(resolve(rendererRoot, 'app-window-parts.tsx'), 'utf8');
  assert.ok(parts.includes('workbenchBadge={workbenchBadge}'), 'ShellSidebar 仍收到 workbenchBadge');
  assert.ok(parts.includes('onFocusSessionSeen={markSeen}'), 'markSeen 仍交给 ShellContent');
  const shellContent = readFileSync(resolve(rendererRoot, 'components', 'shell', 'ShellContent.tsx'), 'utf8');
  assert.ok(shellContent.includes('onFocusSessionSeen={onFocusSessionSeen}'), 'ShellContent 透传 onFocusSessionSeen');
  const header = readFileSync(resolve(rendererRoot, 'local-agent', 'components', 'WorkbenchHeader.tsx'), 'utf8');
  assert.equal((header.match(/data-testid="wb-pending-approvals"/g) ?? []).length, 1, 'R34 铃铛仍是唯一待审批铃铛');
  const rail = readFileSync(resolve(rendererRoot, 'local-agent', 'components', 'SessionRail.tsx'), 'utf8');
  const railSwitchStart = rail.indexOf('<ModeSwitch');
  const railSwitchBlock = rail.slice(railSwitchStart, rail.indexOf('/>', railSwitchStart));
  assert.ok(railSwitchStart >= 0 && !railSwitchBlock.includes('workbenchBadge'), '工作台内 SessionRail 的 ModeSwitch 不重复挂角标（由 R34 铃铛负责）');
});

if (failures.length > 0) {
  console.error('');
  console.error('✖ attention-badge selftest 失败：' + String(failures.length) + '/' + String(cases) + ' 条');
  for (const failure of failures) console.error('  · ' + failure);
  process.exit(1);
}
console.log('');
console.log('✔ attention-badge selftest 通过：' + String(cases) + ' 条');
