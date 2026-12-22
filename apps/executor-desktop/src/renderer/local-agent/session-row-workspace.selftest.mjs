/**
 * R25 会话行工作区菜单自检：纯归一/文案、组件菜单渲染与回调、桥分支、源码接线。
 * 独立文件由验收命令直接 node 执行；不改 runner、不改既有 R19 断言。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = resolve(import.meta.dirname);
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
  const createElement = deps.react?.createElement ?? ((type, props, ...children) => ({ type, props, children }));
  const lucideStub = createLucideStub(createElement);
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    if (spec === 'lucide-react') return lucideStub;
    throw new Error(`session-row-workspace selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

function createElement(type, props, ...children) {
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((value) => value !== null && value !== undefined && value !== false && value !== true),
  };
}
function walk(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  out.push(node);
  for (const child of node.children || []) walk(child, out);
  return out;
}
function byTestId(tree, id) {
  return walk(tree).filter((node) => node.props?.['data-testid'] === id);
}
function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') return textOf(node.children);
  return '';
}

let checks = 0;
function ok(value, message) {
  assert.ok(value, message);
  checks += 1;
}
function equal(actual, expected, message) {
  assert.equal(actual, expected, message);
  checks += 1;
}

// ── ① 纯归一：basename 不含完整路径、空值不造成功 ────────────────────────────
const rowModule = (() => {
  const react = {
    __esModule: true,
    createElement,
    memo: (fn) => fn,
    useState() { return [null, () => {}]; },
    useRef(value) { return { current: value }; },
    useEffect() { return undefined; },
    useCallback(fn) { return fn; },
    useMemo(fn) { return fn(); },
  };
  react.default = react;
  return loadTsModule(resolve(here, 'components', 'session-row.tsx'), {
    react,
    '../../ui': createUiStub(createElement),
    '../api': {},
    './rail-organization': {},
    './shared': { t: (key) => key },
    '../texts': { lt: (key) => key },
    '../texts-session': { tSession: (key) => key },
    './session-rail-parts': {
      useRailRuntime: () => ({ rt: (key, ...args) => (args.length ? `${key}:${args.join('|')}` : key) }),
      RailReorderHandle: () => null,
      StatusSymbol: () => null,
      relativeTime: () => '',
    },
  });
})();

equal(rowModule.workspaceDisplayName('/Users/zou/project/AutoCodeFlow/'), 'AutoCodeFlow', 'POSIX 路径取末段且去尾斜杠');
equal(rowModule.workspaceDisplayName('C:\\work\\demo\\'), 'demo', 'Windows 路径取末段');
equal(rowModule.workspaceDisplayName('   '), '', '空白路径不归一');
equal(rowModule.workspaceDisplayName(undefined), '', '缺字段不归一');

// ── ② i18n：zh/en 成对、真值解析、成功文案只带 basename ──────────────────────
const texts = loadTsModule(resolve(here, 'rail-status-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const keys = [
  'rail.copyWorkspace', 'rail.copyWorkspace.done', 'rail.openWorkspace',
  'rail.openWorkspace.done', 'rail.workspace.fail',
];
for (const key of keys) {
  const zh = texts.rtForLocale('zh', key, 'demo');
  const en = texts.rtForLocale('en', key, 'demo');
  ok(zh !== key && en !== key, `${key}：zh/en 真值解析`);
  ok(zh !== en, `${key}：中英文案不同`);
}
equal(texts.rtForLocale('zh', 'rail.copyWorkspace'), '复制工作区路径', '中文菜单文案');
equal(texts.rtForLocale('en', 'rail.openWorkspace'), 'Show in workspace folder', '英文菜单文案');
ok(!texts.rtForLocale('zh', 'rail.copyWorkspace.done', 'unique-basename-9f3a').includes('/private/secret'), '通知不泄露完整路径');
ok(!texts.rtForLocale('en', 'rail.openWorkspace.done', 'unique-basename-9f3a').includes('/private/secret'), '英文通知不泄露完整路径');

// ── ③ 源码接线：testid / 桥 / 反馈 / 软删可用 ────────────────────────────────
const src = readFileSync(resolve(here, 'components', 'session-row.tsx'), 'utf8');
for (const needle of [
  'data-testid="wb-row-copy-workspace"',
  'data-testid="wb-row-open-workspace"',
  'data-testid="wb-row-workspace-notice"',
  'writeClipboardText',
  'openWorkspaceFolder',
  'workspaceRoot',
]) {
  ok(src.includes(needle), `源码接线：${needle}`);
}
ok(/role="status"[\s\S]{0,120}aria-live="polite"/.test(src), '工作区反馈 role=status + aria-live');

// ── ④ React 替身：菜单渲染 / 回调 / 桥缺失-拒绝-异常-成功 ────────────────────
const slots = [];
let cursor = 0;
const react = {
  __esModule: true,
  createElement,
  memo: (fn) => fn,
  useState(init) {
    const index = cursor++;
    if (!(index in slots)) slots[index] = typeof init === 'function' ? init() : init;
    return [slots[index], (value) => {
      slots[index] = typeof value === 'function' ? value(slots[index]) : value;
    }];
  },
  useRef(value) {
    const index = cursor++;
    if (!(index in slots)) slots[index] = { current: value };
    return slots[index];
  },
  useEffect() { return undefined; },
  useCallback(fn) { return fn; },
  useMemo(fn) { return fn(); },
};
react.default = react;

const renderModule = loadTsModule(resolve(here, 'components', 'session-row.tsx'), {
  react,
  '../../ui': createUiStub(createElement),
  '../api': {},
  './rail-organization': {},
  './shared': { t: (key) => key },
  '../texts': { lt: (key) => key },
  '../texts-session': { tSession: (key) => key },
  './session-rail-parts': {
    useRailRuntime: () => ({ rt: (key, ...args) => (args.length ? `${key}:${args.join('|')}` : key) }),
    RailReorderHandle: () => null,
    StatusSymbol: () => null,
    relativeTime: () => '',
  },
});

const baseItem = {
  id: 'session-r25-id', title: '会话', goal: '', status: 'idle',
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  workspaceRoot: '/Users/zou/project/demo', model: 'm',
};
const makeProps = (over = {}) => ({
  item: { ...baseItem, ...over },
  selected: false, tabIndex: 0, renaming: false, renameDraft: '', confirming: false, busy: false,
  onSelect() {}, onBeginRename() {}, onRenameDraftChange() {}, onCommitRename() {}, onCancelRename() {},
  onExport: async () => null, onAskDelete() {}, onRemove() {}, onRestore() {}, onCancelDelete() {}, onNavigate() {},
});
const reset = () => { slots.length = 0; cursor = 0; };
const render = (props) => { reset(); return renderModule.SessionRow(props); };
const renderCurrent = (props) => { cursor = 0; return renderModule.SessionRow(props); };
const click = (tree, id) => {
  const btn = byTestId(tree, id)[0];
  ok(btn, `菜单含 ${id}`);
  let closed = false;
  btn.props.onClick({ currentTarget: { closest: () => ({ set open(v) { closed = v === false; } }) } });
  ok(closed, `${id} 点击后关闭菜单`);
};
const notice = () => byTestId(renderCurrent(makeProps()), 'wb-row-workspace-notice')[0];
const settle = async () => {
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
};

const tree = render(makeProps());
const copyBtn = byTestId(tree, 'wb-row-copy-workspace')[0];
const openBtn = byTestId(tree, 'wb-row-open-workspace')[0];
equal(textOf(copyBtn), 'rail.copyWorkspace', '复制项文案走 rt');
equal(textOf(openBtn), 'rail.openWorkspace', '打开项文案走 rt');
equal(copyBtn.props['aria-label'], 'rail.copyWorkspace', '复制项 aria-label');
equal(openBtn.props.title, 'rail.openWorkspace', '打开项 title');
equal(byTestId(render(makeProps({ deletedAt: '2026-01-02T00:00:00Z' })), 'wb-row-copy-workspace').length, 1, '软删会话保留工作区菜单');
equal(byTestId(render(makeProps({ workspaceRoot: '' })), 'wb-row-copy-workspace').length, 0, '空工作区不渲染菜单');

const savedApi = globalThis.electronAPI;
try {
  const copied = [];
  reset();
  globalThis.electronAPI = {
    writeClipboardText: async (text) => { copied.push(text); return { ok: true }; },
  };
  click(renderModule.SessionRow(makeProps()), 'wb-row-copy-workspace');
  await settle();
  equal(copied.length, 1, '复制桥调用一次');
  equal(copied[0], baseItem.workspaceRoot, '剪贴板收到真实 workspaceRoot 原文');
  const copiedNotice = notice();
  ok(copiedNotice, '复制成功有可见反馈');
  equal(copiedNotice.props.role, 'status', '反馈 role=status');
  equal(copiedNotice.props['aria-live'], 'polite', '反馈 aria-live=polite');
  equal(textOf(copiedNotice), 'rail.copyWorkspace.done:demo', '成功通知只显示 basename');
  ok(!textOf(copiedNotice).includes(baseItem.workspaceRoot), '成功通知不含完整路径');

  reset();
  globalThis.electronAPI = { writeClipboardText: async () => ({ ok: false, error: 'denied' }) };
  click(renderModule.SessionRow(makeProps()), 'wb-row-copy-workspace');
  await settle();
  equal(textOf(notice()), 'rail.workspace.fail', '复制被拒 → 失败反馈');

  reset();
  globalThis.electronAPI = { writeClipboardText: async () => { throw new Error('boom'); } };
  click(renderModule.SessionRow(makeProps()), 'wb-row-copy-workspace');
  await settle();
  equal(textOf(notice()), 'rail.workspace.fail', '复制异常 → 失败反馈');

  reset();
  globalThis.electronAPI = undefined;
  click(renderModule.SessionRow(makeProps()), 'wb-row-copy-workspace');
  await settle();
  equal(textOf(notice()), 'rail.workspace.fail', '复制缺桥 → 失败反馈');

  const opened = [];
  reset();
  globalThis.electronAPI = {
    openWorkspaceFolder: async (input) => { opened.push(input); return { ok: true, data: { ok: true } }; },
  };
  click(renderModule.SessionRow(makeProps()), 'wb-row-open-workspace');
  await settle();
  equal(opened.length, 1, '打开桥调用一次');
  equal(JSON.stringify(opened[0]), JSON.stringify({ workspaceRoot: baseItem.workspaceRoot }), '打开桥收到真实 workspaceRoot');
  equal(textOf(notice()), 'rail.openWorkspace.done:demo', '主进程 ok → 成功反馈且只显示 basename');

  for (const [label, bridge] of [
    ['桥拒绝', { openWorkspaceFolder: async () => ({ ok: false, error: 'denied' }) }],
    ['内层失败', { openWorkspaceFolder: async () => ({ ok: true, data: { ok: false, error: 'failed' } }) }],
    ['桥异常', { openWorkspaceFolder: async () => { throw new Error('boom'); } }],
    ['缺桥', undefined],
  ]) {
    reset();
    globalThis.electronAPI = bridge;
    click(renderModule.SessionRow(makeProps()), 'wb-row-open-workspace');
    await settle();
    equal(textOf(notice()), 'rail.workspace.fail', `打开${label} → 失败反馈`);
  }
} finally {
  globalThis.electronAPI = savedApi;
}

process.stdout.write(`session-row-workspace selftest: ok (${checks} assertions)\n`);
