/**
 * 工作区顶栏上下文自检：渲染 WorkbenchHeader 真组件并校验源码锚点。
 *
 * 覆盖：wb-header-workspace / wb-header-branch 的 testid / aria-label / title /
 * 文本 / token class，以及 LocalWorkbench 的取数接线（state + useEffect + headerSession 字段）。
 * 验收边界：单测/内存替身（AGENTS.md §4.4 级别 2）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));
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
    throw new Error(`header-context selftest: ${file} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

// ── ① WorkbenchHeader 源码锚点 ────────────────────────────────────────────
const headerSrc = readFileSync(resolve(here, 'components', 'WorkbenchHeader.tsx'), 'utf8');
check('WorkbenchHeader 源码含上下文锚点与分支图标', () => {
  assert.ok(headerSrc.includes('wb-header-workspace'), '缺 wb-header-workspace');
  assert.ok(headerSrc.includes('wb-header-branch'), '缺 wb-header-branch');
  assert.ok(headerSrc.includes('GitBranch'), '缺 GitBranch 图标 import');
  assert.ok(headerSrc.includes("localWb4.header.workspaceContext.aria"), '缺 workspace aria key');
  assert.ok(headerSrc.includes("localWb4.header.branch.aria"), '缺 branch aria key');
  assert.match(headerSrc, /wb-session-title[^"\n]*min-w-0[^"\n]*truncate/);
});

// ── ③ WorkbenchHeader 真组件渲染（最小 React 替身）────────────────────────
function createElement(type, props, ...children) {
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false && child !== true),
  };
}
const react = { __esModule: true, createElement, Fragment: Symbol.for('header-context.Fragment') };
react.default = react;

const lt = (key, ...args) => (args.length ? `${key}(${args.join('|')})` : key);
const Header = loadTsModule(resolve(here, 'components', 'WorkbenchHeader.tsx'), {
  react,
  '../../ui': createUiStub(createElement),
  '../../components/shell/ShellChromeContext': { useShellChrome: () => null, ShellWindowButtons: () => null },
  'lucide-react': createLucideStub(createElement),
  '../texts': { lt },
  './header-help-menu': { __esModule: true, WorkbenchHeaderHelpMenuButton: () => null },
}).default;

function walk(node, out = []) {
  if (Array.isArray(node)) { for (const child of node) walk(child, out); return out; }
  if (!node || typeof node !== 'object') return out;
  out.push(node);
  for (const child of node.children || []) walk(child, out);
  return out;
}
function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') return textOf(node.children);
  return '';
}
const byTestId = (tree, id) => walk(tree).filter((node) => node.props?.['data-testid'] === id);
const classOf = (node) => String(node?.props?.className || '');

const baseProps = {
  connectionText: '在线', connectionTone: 'ok', connectionOpen: false, hasSession: true, busy: false,
  drawer: 'none', railId: 'rail', connectionId: 'conn', pendingApprovals: 0,
  onOpenPendingApprovals() {}, onToggleConnection() {}, onNewSession() {}, onOpenConfig() {}, onToggleRail() {},
};
const session = {
  title: '一个非常非常长的任务标题用来确认标题可以收缩而不把右侧上下文挤掉',
  status: 'running', statusText: '运行中', stateText: null, relaunchable: false,
  workspaceName: 'AutoCodeFlow', branch: 'feature/workspace-header-context',
};

check('有 workspaceName/branch：渲染上下文条（testid/aria/title/文本/token）', () => {
  const tree = Header({ ...baseProps, session });
  const ws = byTestId(tree, 'wb-header-workspace');
  const br = byTestId(tree, 'wb-header-branch');
  assert.equal(ws.length, 1, '缺 wb-header-workspace');
  assert.equal(br.length, 1, '缺 wb-header-branch');
  assert.equal(ws[0].props['aria-label'], 'localWb4.header.workspaceContext.aria');
  assert.equal(ws[0].props.title, 'AutoCodeFlow');
  assert.ok(textOf(ws[0]).includes('AutoCodeFlow'), 'workspace 名要可见');
  assert.ok(classOf(ws[0]).includes('text-ui-xs') && classOf(ws[0]).includes('text-fg-subtle'));
  assert.ok(walk(ws[0]).some((n) => classOf(n).includes('truncate')), 'workspace 名要 truncate');
  assert.equal(br[0].props['aria-label'], 'localWb4.header.branch.aria');
  assert.equal(br[0].props.title, 'feature/workspace-header-context');
  assert.ok(textOf(br[0]).includes('feature/workspace-header-context'), 'branch 名要可见');
  assert.ok(classOf(br[0]).includes('text-ui-xs'));
  assert.ok(classOf(br[0]).includes('border-border-subtle'));
  assert.ok(classOf(br[0]).includes('bg-subtle/60'));
  assert.ok(walk(br[0]).some((n) => n.type === 'GitBranch'), '缺 GitBranch 图标');
  // 同一 wb-session-head 内：标题 → workspace → branch 顺序。
  const head = byTestId(tree, 'wb-session-head')[0];
  const kids = walk(head).map((n) => n.props?.['data-testid']).filter(Boolean);
  assert.ok(kids.includes('wb-header-workspace') && kids.includes('wb-header-branch'));
  assert.ok(classOf(head).includes('min-w-0'));
  assert.ok(walk(head).some((n) => classOf(n).includes('wb-session-title') && classOf(n).includes('min-w-0') && classOf(n).includes('truncate')), 'title 需 min-w-0 truncate 可缩');
});

check('无 workspaceName / branch：不渲染（旧调用方零影响）', () => {
  const oldSession = { title: '旧会话', status: 'running', statusText: '运行中', stateText: null, relaunchable: false };
  const tree = Header({ ...baseProps, session: oldSession });
  assert.equal(byTestId(tree, 'wb-header-workspace').length, 0, 'workspaceName 缺省不渲染');
  assert.equal(byTestId(tree, 'wb-header-branch').length, 0, 'branch 缺省不渲染');
  for (const empty of ['', '   ', null, undefined]) {
    const t = Header({ ...baseProps, session: { ...oldSession, workspaceName: empty, branch: empty } });
    assert.equal(byTestId(t, 'wb-header-workspace').length, 0, `workspaceName=${JSON.stringify(empty)} 不渲染`);
    assert.equal(byTestId(t, 'wb-header-branch').length, 0, `branch=${JSON.stringify(empty)} 不渲染`);
  }
});

// ── ④ LocalWorkbench 取数接线（源码断言）────────────────────────────────
const pageSrc = readFileSync(resolve(here, '..', 'pages', 'LocalWorkbench.tsx'), 'utf8');
check('LocalWorkbench：state + useEffect(仅 id/workspaceRoot) + headerSession 字段', () => {
  assert.ok(pageSrc.includes('const [headerBranch, setHeaderBranch] = useState<string | null>(null);'));
  assert.ok(pageSrc.includes('api.getWorkspaceGitStatus(activeSession.workspaceRoot, activeSession.id)'));
  assert.ok(pageSrc.includes('[c.activeSession?.id, c.activeSession?.workspaceRoot]'));
  assert.ok(pageSrc.includes('workspaceName: workspaceNameOf(c.activeSession.workspaceRoot)'));
  assert.ok(pageSrc.includes('branch: headerBranch'));
  assert.ok(pageSrc.includes('function workspaceNameOf('));
  assert.ok(pageSrc.includes('status?.isGitRepo ? (status.branch || null) : null'));
});

console.log(`header-context selftest: ${passed} checks passed`);
