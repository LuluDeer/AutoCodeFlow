/**
 * R19 会话行徽标 + 行级复制会话 ID 自检。
 *
 * 为什么单独成文件：本切片只改 renderer 会话行/i18n，既要钉住纯函数判定，也要钉住
 * 源码接线与 React 替身下的 testid/反馈，避免「看起来加了按钮但没进菜单」的假绿。
 * 本文件不由 runner 自动扫描；接线由 lead 在 local-agent.selftest.mjs 增加
 *   await import('./session-row-r19.selftest.mjs');
 * 一行（本切片不改 runner）。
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
    throw new Error(`session-row-r19 selftest: 未注入依赖 ${spec}`);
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

// ── ① i18n：zh/en 成对、真值解析而非键名回退 ────────────────────────────────
{
  const texts = loadTsModule(resolve(here, 'rail-status-texts.ts'), {
    '../i18n': { resolveRendererLocale: () => 'zh' },
  });
  const keys = ['rail.subsession', 'rail.copyId', 'rail.copyId.done', 'rail.copyId.fail'];
  for (const key of keys) {
    const zh = texts.rtForLocale('zh', key);
    const en = texts.rtForLocale('en', key);
    assert.notEqual(zh, key, `${key}：中文可解析`);
    assert.notEqual(en, key, `${key}：英文可解析`);
    assert.notEqual(zh, en, `${key}：中英文案不同`);
  }
  assert.equal(texts.rtForLocale('zh', 'rail.subsession'), '子会话');
  assert.equal(texts.rtForLocale('en', 'rail.subsession'), 'Subsession');
  assert.equal(texts.rtForLocale('zh', 'rail.copyId'), '复制会话 ID');
  assert.equal(texts.rtForLocale('en', 'rail.copyId'), 'Copy session ID');
  assert.equal(texts.rtForLocale('zh', 'rail.copyId.done'), '已复制会话 ID');
  assert.equal(texts.rtForLocale('en', 'rail.copyId.done'), 'Session ID copied');
  assert.equal(texts.rtForLocale('zh', 'rail.copyId.fail'), '无法复制');
  assert.equal(texts.rtForLocale('en', 'rail.copyId.fail'), 'Could not copy');
}

// ── ② 源码接线：testid / 真 parentId / 可见反馈 / 无新 IPC ─────────────────────
{
  const src = readFileSync(resolve(here, 'components', 'session-row.tsx'), 'utf8');
  for (const needle of [
    'data-testid="wb-rail-subagent-badge"',
    'data-testid="wb-row-copy-id"',
    'data-testid="wb-row-copy-notice"',
    'hasSubsessionParent',
    'writeClipboardText',
  ]) {
    assert.ok(src.includes(needle), `源码接线：${needle}`);
  }
  assert.ok(/role="status"[\s\S]{0,120}aria-live="polite"/.test(src), '反馈含 role=status + aria-live');
  assert.ok(/parent\.Id|parentId/.test(src), '徽标读真实 parentId');
}

// ── ③ 纯函数 + React 替身：徽标 / 菜单 / 成功失败反馈 ──────────────────────────
{
  let slots = [];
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

  const rowModule = loadTsModule(resolve(here, 'components', 'session-row.tsx'), {
    react,
    '../../ui': createUiStub(createElement),
    '../api': {},
    './rail-organization': {},
    './shared': { t: (key) => key },
    '../texts': { lt: (key) => key },
    '../texts-session': { tSession: (key) => key },
    './session-rail-parts': {
      useRailRuntime: () => ({ rt: (key) => key, bridge: null, org: null, extra: null }),
      RailReorderHandle: () => null,
      StatusSymbol: () => null,
      relativeTime: () => '',
    },
  });

  // 纯函数：只有真实非空 parentId 才显示子会话徽标。
  assert.equal(rowModule.hasSubsessionParent({ parentId: 'parent-1' }), true, '真实 parentId → 子会话');
  assert.equal(rowModule.hasSubsessionParent({ parentId: '   ' }), false, '空白 parentId 不算');
  assert.equal(rowModule.hasSubsessionParent({}), false, '旧数据缺字段不显示');
  assert.equal(rowModule.hasSubsessionParent(null), false, '空值不显示');

  const baseItem = {
    id: 'session-r19-id', title: '会话', goal: '', status: 'idle',
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    workspaceRoot: '/tmp', model: 'm',
  };
  const makeProps = (over = {}) => ({
    item: { ...baseItem, ...over },
    selected: false, tabIndex: 0, renaming: false, renameDraft: '', confirming: false, busy: false,
    onSelect() {}, onBeginRename() {}, onRenameDraftChange() {}, onCommitRename() {}, onCancelRename() {},
    onExport: async () => null, onAskDelete() {}, onRemove() {}, onRestore() {}, onCancelDelete() {}, onNavigate() {},
  });
  const render = (props) => { cursor = 0; return rowModule.SessionRow(props); };
  const clickCopy = (tree) => {
    const btn = byTestId(tree, 'wb-row-copy-id')[0];
    assert.ok(btn, '行「更多」菜单含复制会话 ID 项');
    btn.props.onClick({ currentTarget: { closest: () => null } });
  };
  const reset = () => { slots = []; cursor = 0; };

  // 徽标：有 parentId 显示、旧数据不显示。
  const parented = render(makeProps({ parentId: 'parent-1' }));
  const badge = byTestId(parented, 'wb-rail-subagent-badge');
  assert.equal(badge.length, 1, '真实 parentId → 渲染子会话徽标');
  assert.equal(textOf(badge[0]), 'rail.subsession', '徽标文案走 rt');
  assert.equal(byTestId(render(makeProps()), 'wb-rail-subagent-badge').length, 0, '旧数据无 parentId → 不显示徽标');

  const savedApi = globalThis.electronAPI;
  const copied = [];
  try {
    // 成功：复制真实 item.id，反馈 role=status/aria-live=polite。
    reset();
    globalThis.electronAPI = {
      writeClipboardText: async (text) => { copied.push(text); return { ok: true }; },
    };
    const tree = render(makeProps());
    const btn = byTestId(tree, 'wb-row-copy-id')[0];
    assert.equal(textOf(btn), 'rail.copyId', '菜单项文案走 rt');
    clickCopy(tree);
    await Promise.resolve(); await Promise.resolve();
    assert.deepEqual(copied, ['session-r19-id'], '复制的是真实 item.id');
    const notice = byTestId(render(makeProps()), 'wb-row-copy-notice')[0];
    assert.ok(notice, '成功反馈在位');
    assert.equal(notice.props.role, 'status', '可见反馈 role=status');
    assert.equal(notice.props['aria-live'], 'polite', '可见反馈 aria-live=polite');
    assert.equal(textOf(notice), 'rail.copyId.done', '成功文案不等于失败文案');

    // 失败：桥返回 ok:false，明确失败反馈，不伪造成功。
    reset();
    globalThis.electronAPI = { writeClipboardText: async () => ({ ok: false, error: 'denied' }) };
    const failTree = render(makeProps());
    clickCopy(failTree);
    await Promise.resolve(); await Promise.resolve();
    assert.equal(textOf(byTestId(render(makeProps()), 'wb-row-copy-notice')[0]), 'rail.copyId.fail', '桥拒绝 → 失败反馈');

    // 失败：桥抛错，不崩。
    reset();
    globalThis.electronAPI = { writeClipboardText: async () => { throw new Error('boom'); } };
    const throwTree = render(makeProps());
    clickCopy(throwTree);
    await Promise.resolve(); await Promise.resolve();
    assert.equal(textOf(byTestId(render(makeProps()), 'wb-row-copy-notice')[0]), 'rail.copyId.fail', '桥异常 → 失败反馈');

    // 失败：剪贴板不可用（无桥），不崩且明确失败。
    reset();
    globalThis.electronAPI = undefined;
    const noBridgeTree = render(makeProps());
    clickCopy(noBridgeTree);
    await Promise.resolve(); await Promise.resolve();
    const noBridgeNotice = byTestId(render(makeProps()), 'wb-row-copy-notice')[0];
    assert.ok(noBridgeNotice, '剪贴板不可用时仍有可见反馈');
    assert.equal(textOf(noBridgeNotice), 'rail.copyId.fail', '缺桥 → 失败反馈');
  } finally {
    globalThis.electronAPI = savedApi;
  }
}

process.stdout.write('session-row-r19 selftest: ok\n');
