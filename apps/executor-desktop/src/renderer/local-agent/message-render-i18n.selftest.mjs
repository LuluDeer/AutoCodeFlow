/**
 * R30 对话/消息渲染组件 i18n 自检（无浏览器依赖）。
 *
 * 覆盖：message-render-texts zh/en 成对与逐字文案；getRendererLocale 切换；
 *       六个组件源码接线（无残留硬编码中文可见文案）；
 *       MarkdownProse 复制代码 aria/已复制、ConversationMessage 复制/编辑、
 *       ApprovalCommandStrip 复制命令、ApprovalTechnicalDetails 时间、
 *       WorkbenchDock 上一条/下一条/展开/收起/复制、
 *       WorkbenchComposer 发送/停止、StepRow 详情复制 的真执行（最小 React 替身）。
 * 组件渲染是内存替身级验证，不替代真实 Electron DOM 断言。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createAntdXStub, createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;
let checks = 0;
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };

function loadTs(file, deps = {}) {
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
  const lucideStub = createLucideStub(
    deps.react?.createElement ?? ((type, props, ...children) => ({ type: String(type), props: props || {}, children })),
  );
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    if (spec === 'lucide-react') return lucideStub;
    throw new Error(`message-render-i18n selftest: 未注入依赖 ${spec} (${file})`);
  });
  return mod.exports;
}

// ── ① 文案表：zh/en 成对、逐字保持原中文、locale 切换 ────────────────────
let locale = 'zh';
const texts = loadTs(resolve(here, 'message-render-texts.ts'), {
  '../i18n': { getRendererLocale: () => locale },
});
const ZH = texts.MESSAGE_RENDER_TEXTS_ZH;
const EN = texts.MESSAGE_RENDER_TEXTS_EN;

const ZH_EXPECTED = {
  'messageRender.copy': '复制',
  'messageRender.copied': '已复制',
  'messageRender.copyMessage': '复制消息',
  'messageRender.copyCommand': '复制命令',
  'messageRender.copyCode': '复制代码',
  'messageRender.editMessage': '编辑消息',
  'messageRender.time': '时间',
  'messageRender.prevApproval': '上一条',
  'messageRender.nextApproval': '下一条',
  'messageRender.expandAll': '展开全部',
  'messageRender.collapse': '收起',
  'messageRender.selectHint': '↑↓ 选择 · Enter 确认',
  'messageRender.shortcutDeny': '快捷键 N',
  'messageRender.shortcutGrant': '快捷键 Y / Enter',
  'messageRender.stop': '停止',
  'messageRender.send': '发送',
};
const EN_EXPECTED = {
  'messageRender.copy': 'Copy',
  'messageRender.copied': 'Copied',
  'messageRender.copyMessage': 'Copy message',
  'messageRender.copyCommand': 'Copy command',
  'messageRender.copyCode': 'Copy code',
  'messageRender.editMessage': 'Edit message',
  'messageRender.time': 'Time',
  'messageRender.prevApproval': 'Previous',
  'messageRender.nextApproval': 'Next',
  'messageRender.expandAll': 'Expand all',
  'messageRender.collapse': 'Collapse',
  'messageRender.selectHint': '↑↓ to select · Enter to confirm',
  'messageRender.shortcutDeny': 'Shortcut: N',
  'messageRender.shortcutGrant': 'Shortcut: Y / Enter',
  'messageRender.stop': 'Stop',
  'messageRender.send': 'Send',
};

eq(Object.keys(EN).sort(), Object.keys(ZH).sort(), 'zh/en 键集合一致');
eq(Object.keys(ZH).sort(), Object.keys(ZH_EXPECTED).sort(), '文案表键集合完整（16 条）');
eq(ZH, ZH_EXPECTED, 'zh 文案与改前硬编码逐字一致');
eq(EN, EN_EXPECTED, 'en 文案为成对英文');
for (const key of Object.keys(ZH)) {
  ok(typeof ZH[key] === 'string' && ZH[key].length > 0, `zh ${key} 非空`);
  ok(typeof EN[key] === 'string' && EN[key].length > 0, `en ${key} 非空`);
  ok(ZH[key] !== EN[key], `${key} 中英不同`);
  eq(texts.messageRenderT(key), ZH[key], `zh locale 取 ${key}`);
}
locale = 'en';
for (const key of Object.keys(EN)) eq(texts.messageRenderT(key), EN[key], `en locale 取 ${key}`);
eq(texts.messageRenderT('messageRender.unknown'), 'messageRender.unknown', '缺键回退键名');
locale = 'zh';
eq(texts.messageRenderT('messageRender.copy'), '复制', '切回 zh 即时生效');

// ── ② 源码接线：六组件均走 messageRenderT，旧硬编码可见文案已清除 ───────
const read = (name) => readFileSync(resolve(here, 'components', name), 'utf8');
const componentSrc = {
  'step-row-parts.tsx': read('step-row-parts.tsx'),
  'conversation-message-parts.tsx': read('conversation-message-parts.tsx'),
  'ConversationStep.tsx': read('ConversationStep.tsx'),
  'WorkbenchDock.tsx': read('WorkbenchDock.tsx'),
  'MarkdownProse.tsx': read('MarkdownProse.tsx'),
  'WorkbenchComposer.tsx': read('WorkbenchComposer.tsx'),
};
for (const [name, src] of Object.entries(componentSrc)) {
  ok(src.includes("import { messageRenderT } from '../message-render-texts';"), `${name} 静态引入 messageRenderT`);
  ok(!/['"`]已复制['"`]/.test(src), `${name} 无硬编码「已复制」`);
}
ok(!/['"`]复制['"`]/.test(componentSrc['step-row-parts.tsx']), 'step-row-parts 无硬编码「复制」');
eq((componentSrc['step-row-parts.tsx'].match(/messageRenderT\('messageRender\.copied'\)/g) || []).length, 5, 'step-row-parts 5 处已复制走文案表');
eq((componentSrc['step-row-parts.tsx'].match(/messageRenderT\('messageRender\.copy'\)/g) || []).length, 5, 'step-row-parts 5 处复制走文案表');
for (const [key, count] of [['copyCommand', 2], ['copyMessage', 1], ['time', 1]]) {
  ok((componentSrc['conversation-message-parts.tsx'].match(new RegExp(`messageRenderT\\('messageRender\\.${key}'\\)`, 'g')) || []).length >= count, `conversation-message-parts ${key} 接线 ${count} 处`);
}
ok(!/['"`]复制命令['"`]/.test(componentSrc['conversation-message-parts.tsx']), 'conversation-message-parts 无硬编码「复制命令」');
ok(!/['"`]复制消息['"`]/.test(componentSrc['conversation-message-parts.tsx']), 'conversation-message-parts 无硬编码「复制消息」');
ok(!/>时间</.test(componentSrc['conversation-message-parts.tsx']), 'conversation-message-parts 无硬编码「时间」');
for (const key of ['editMessage', 'copyMessage', 'selectHint', 'shortcutDeny', 'shortcutGrant']) {
  ok(componentSrc['ConversationStep.tsx'].includes(`messageRenderT('messageRender.${key}')`), `ConversationStep ${key} 接线`);
}
ok(!/['"`]编辑消息['"`]/.test(componentSrc['ConversationStep.tsx']), 'ConversationStep 无硬编码「编辑消息」');
ok(!/['"`]↑↓ 选择 · Enter 确认['"`]/.test(componentSrc['ConversationStep.tsx']), 'ConversationStep 无硬编码选择提示');
ok(!/title="快捷键 [NY]/.test(componentSrc['ConversationStep.tsx']), 'ConversationStep 无硬编码快捷键 title');
ok(!/const DOCK_TEXT/.test(componentSrc['WorkbenchDock.tsx']), 'WorkbenchDock 移除 DOCK_TEXT 常量');
for (const key of ['prevApproval', 'nextApproval', 'expandAll', 'collapse', 'copy', 'copied']) {
  ok(componentSrc['WorkbenchDock.tsx'].includes(`messageRenderT('messageRender.${key}')`), `WorkbenchDock ${key} 接线`);
}
ok(!/['"`](上一条|下一条|展开全部|收起)['"`]/.test(componentSrc['WorkbenchDock.tsx']), 'WorkbenchDock 无硬编码导航/展开文案');
ok(!/['"`]复制代码['"`]/.test(componentSrc['MarkdownProse.tsx']), 'MarkdownProse 无硬编码「复制代码」');
ok(componentSrc['MarkdownProse.tsx'].includes("messageRenderT('messageRender.copyCode')"), 'MarkdownProse copyCode 接线');
ok(!/['"`]停止['"`]/.test(componentSrc['WorkbenchComposer.tsx']), 'WorkbenchComposer 无硬编码「停止」');
ok(!/['"`]发送['"`]/.test(componentSrc['WorkbenchComposer.tsx']), 'WorkbenchComposer 无硬编码「发送」');
ok(componentSrc['WorkbenchComposer.tsx'].includes("messageRenderT('messageRender.stop')"), 'WorkbenchComposer stop 接线');
eq((componentSrc['WorkbenchComposer.tsx'].match(/messageRenderT\('messageRender\.send'\)/g) || []).length, 3, 'WorkbenchComposer send 三处接线（aria/title/sr-only）');

// ── ③ 最小 React hooks 替身 + 树工具 ─────────────────────────────────────
function makeHarness() {
  let slots = [];
  let cursor = 0;
  function createElement(type, props, ...children) {
    return {
      type: typeof type === 'function' ? (type.name || 'component') : String(type),
      props: props || {},
      children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
    };
  }
  const react = {
    __esModule: true,
    createElement,
    Fragment: Symbol('message-render-i18n.Fragment'),
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], (value) => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
    },
    useRef(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i];
    },
    useEffect() {},
    useLayoutEffect() {},
    useMemo(fn) { return fn(); },
    useCallback(fn) { return fn; },
  };
  react.default = react;
  return {
    react,
    createElement,
    reset() { slots = []; cursor = 0; },
    render(Component, props) { cursor = 0; return Component(props); },
  };
}
function walk(node, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const child of node) walk(child, out); return out; }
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
// UI 原语（Button/IconButton）在最小替身里保留函数节点，不展开成 <button>；按 onClick + 文本定位。
const buttonWithText = (tree, label) => walk(tree).find(
  (n) => n.props && typeof n.props.onClick === 'function' && textOf(n) === label,
);

// ── ④ MarkdownProse：复制代码 aria / 已复制状态（zh + en） ────────────────
{
  locale = 'zh';
  const h = makeHarness();
  const md = loadTs(resolve(here, 'components', 'MarkdownProse.tsx'), {
    react: h.react,
    '../../ui': createUiStub(h.createElement),
    '../message-render-texts': texts,
  });
  const mdProps = { text: '```ts\nconst a = 1;\n```', testId: 'md' };
  let tree = h.render(md.MarkdownProse, mdProps);
  let btn = walk(tree).find((n) => n.props && n.props['aria-label']);
  ok(btn, 'MarkdownProse 代码块复制按钮存在');
  eq(btn.props['aria-label'], '复制代码', 'zh 复制代码 aria-label');
  eq(textOf(btn), '复制', 'zh 复制代码可见文案');
  const previousWindow = globalThis.window;
  globalThis.window = { electronAPI: { writeClipboardText: async () => ({ ok: true }) } };
  try {
    btn.props.onClick();
    await new Promise((done) => { setTimeout(done, 0); });
    tree = h.render(md.MarkdownProse, mdProps);
    btn = walk(tree).find((n) => n.props && n.props['aria-label']);
    eq(btn.props['aria-label'], '已复制', 'zh 复制后 aria-label 为已复制');
    eq(textOf(btn), '已复制', 'zh 复制后可见文案为已复制');
  } finally {
    globalThis.window = previousWindow;
  }
  locale = 'en';
  h.reset();
  tree = h.render(md.MarkdownProse, mdProps);
  btn = walk(tree).find((n) => n.props && n.props['aria-label']);
  eq(btn.props['aria-label'], 'Copy code', 'en 复制代码 aria-label');
  eq(textOf(btn), 'Copy', 'en 复制代码可见文案');
  locale = 'zh';
}

// ── ⑤ ConversationMessage / 审批卡命令条 / 技术详情 ───────────────────────
{
  locale = 'zh';
  const h = makeHarness();
  const markdownStub = {
    MarkdownProse: (props) => h.createElement('div', { 'data-testid': 'markdown' }, props.text),
    copyTextToClipboard: async () => true,
  };
  const viewModelStub = {
    formatClock: (value) => String(value ?? ''),
    decisionDeepLink: (id) => `/decisions/${id}`,
    messageViewOf: () => ({ displayKind: 'message' }),
  };
  const sharedStub = { t: (key) => key };
  const parts = loadTs(resolve(here, 'components', 'conversation-message-parts.tsx'), {
    react: h.react,
    '../../ui': createUiStub(h.createElement),
    '../view-model': viewModelStub,
    './shared': sharedStub,
    '../texts': { lt: (key) => key },
    '../message-render-texts': texts,
    './MarkdownProse': markdownStub,
  });
  const step = loadTs(resolve(here, 'components', 'ConversationStep.tsx'), {
    react: h.react,
    '@ant-design/x': createAntdXStub(),
    '../../components/Icon': { __esModule: true, default: () => null },
    '../../ui': createUiStub(h.createElement),
    '../view-model': viewModelStub,
    './shared': sharedStub,
    './MarkdownProse': markdownStub,
    '../texts': { lt: (key) => key },
    '../message-render-texts': texts,
    './conversation-message-parts': parts,
  });

  let tree = h.render(step.ConversationMessage, { role: 'assistant', text: '回复' });
  let copyBtn = walk(tree).find((n) => n.props && n.props.title === '复制消息');
  ok(copyBtn, 'zh 助手消息复制按钮 title 复制消息');
  eq(textOf(copyBtn), '复制', 'zh 助手消息复制可见文案');
  tree = h.render(step.ConversationMessage, { role: 'user', text: '你好', onEdit: () => {} });
  let editBtn = walk(tree).find((n) => n.props?.['data-testid'] === 'wb-edit-user-message');
  eq(editBtn.props['aria-label'], '编辑消息', 'zh 缺省编辑消息 aria-label');
  eq(editBtn.props.title, '编辑消息', 'zh 缺省编辑消息 title');

  locale = 'en';
  tree = h.render(step.ConversationMessage, { role: 'assistant', text: 'Reply' });
  copyBtn = walk(tree).find((n) => n.props && n.props.title === 'Copy message');
  ok(copyBtn, 'en 助手消息复制按钮 title Copy message');
  eq(textOf(copyBtn), 'Copy', 'en 助手消息复制可见文案');
  tree = h.render(step.ConversationMessage, { role: 'user', text: 'Hi', onEdit: () => {} });
  editBtn = walk(tree).find((n) => n.props?.['data-testid'] === 'wb-edit-user-message');
  eq(editBtn.props['aria-label'], 'Edit message', 'en 缺省编辑消息 aria-label');
  eq(editBtn.props.title, 'Edit message', 'en 缺省编辑消息 title');
  locale = 'zh';

  let strip = parts.ApprovalCommandStrip({ command: 'ls', cwd: '/tmp', cmdCopied: false, onCopy() {} });
  let stripBtn = walk(strip).find((n) => n.props?.title);
  eq(stripBtn.props.title, '复制命令', 'zh 复制命令 title');
  eq(stripBtn.props['aria-label'], '复制命令', 'zh 复制命令 aria-label');
  strip = parts.ApprovalCommandStrip({ command: 'ls', cwd: '/tmp', cmdCopied: true, onCopy() {} });
  stripBtn = walk(strip).find((n) => n.props?.title);
  eq(stripBtn.props.title, '已复制', 'zh 复制命令后 title 已复制');
  locale = 'en';
  strip = parts.ApprovalCommandStrip({ command: 'ls', cwd: '/tmp', cmdCopied: false, onCopy() {} });
  stripBtn = walk(strip).find((n) => n.props?.title);
  eq(stripBtn.props.title, 'Copy command', 'en 复制命令 title');
  eq(stripBtn.props['aria-label'], 'Copy command', 'en 复制命令 aria-label');
  locale = 'zh';

  const item = {
    key: 'k1', status: 'pending', title: 't', detail: '', tool: 'bash', scope: 'once', reason: 'why',
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  let details = parts.ApprovalTechnicalDetails({ item, techOpen: true, hasTechnical: true });
  ok(textOf(details).includes('时间'), 'zh 技术详情含「时间」');
  locale = 'en';
  details = parts.ApprovalTechnicalDetails({ item, techOpen: true, hasTechnical: true });
  ok(textOf(details).includes('Time'), 'en 技术详情含 Time');
  locale = 'zh';
}

// ── ⑥ WorkbenchDock：上一条/下一条/展开全部/收起/复制（zh + en） ──────────
{
  locale = 'zh';
  const h = makeHarness();
  const dockMod = loadTs(resolve(here, 'components', 'WorkbenchDock.tsx'), {
    react: h.react,
    '../../ui': createUiStub(h.createElement),
    '../texts': { lt: (key) => key },
    '../message-render-texts': texts,
    './shared': { t: (key) => key },
    './WorkbenchComposer': { __esModule: true, default: () => null },
  });
  const approvalOf = (key, detail) => ({
    key, status: 'pending', title: `Approve ${key}`, detail,
    tool: 'bash', scope: 'once', reason: '', createdAt: '2026-01-01T00:00:00.000Z',
  });
  const dockProps = {
    approvals: [approvalOf('a1', `echo ${'x'.repeat(250)}`), approvalOf('a2', 'echo two')],
    actingKey: null,
    onDecide() {},
    composer: {
      variant: 'inline', value: '', onChange() {}, onSubmit() {}, running: false, canSubmit: true,
      placeholder: 'p', ariaLabel: 'a', models: [], model: '', relayReady: true, onModelChange() {},
    },
  };
  let dock = h.render(dockMod.default, dockProps);
  ok(walk(dock).some((n) => n.props?.label === '上一条'), 'zh 上一条 label');
  ok(walk(dock).some((n) => n.props?.label === '下一条'), 'zh 下一条 label');
  // ApprovalDockCard 在最小替身里是函数节点（不递归展开），直接以真实 props 调用。
  let card = h.render(dockMod.ApprovalDockCard, { item: dockProps.approvals[0], actingKey: null, onDecide() {}, current: true });
  ok(buttonWithText(card, '展开全部'), 'zh 展开全部按钮');
  ok(buttonWithText(card, '复制'), 'zh 审批卡复制按钮');
  buttonWithText(card, '展开全部').props.onClick();
  card = h.render(dockMod.ApprovalDockCard, { item: dockProps.approvals[0], actingKey: null, onDecide() {}, current: true });
  ok(buttonWithText(card, '收起'), 'zh 展开后显示收起');

  locale = 'en';
  h.reset();
  dock = h.render(dockMod.default, dockProps);
  ok(walk(dock).some((n) => n.props?.label === 'Previous'), 'en Previous label');
  ok(walk(dock).some((n) => n.props?.label === 'Next'), 'en Next label');
  card = h.render(dockMod.ApprovalDockCard, { item: dockProps.approvals[0], actingKey: null, onDecide() {}, current: true });
  ok(buttonWithText(card, 'Expand all'), 'en Expand all 按钮');
  ok(buttonWithText(card, 'Copy'), 'en Copy 按钮');
  locale = 'zh';
}

// ── ⑦ WorkbenchComposer：发送 / 停止（zh + en），submitLabel 覆盖保留 ──────
{
  locale = 'zh';
  const h = makeHarness();
  const composer = loadTs(resolve(here, 'components', 'WorkbenchComposer.tsx'), {
    react: h.react,
    '../../ui': createUiStub(h.createElement),
    '../message-render-texts': texts,
    '../file-tree-dnd': loadTs(resolve(here, 'file-tree-dnd.ts')),
    '../file-tree-dnd-texts': { ftDnd: (key) => key },
  }).default;
  const base = {
    variant: 'inline', value: '', onChange() {}, onSubmit() {}, running: true, canSubmit: false,
    canStop: true, placeholder: 'p', ariaLabel: 'a', models: [], model: '', relayReady: true, onModelChange() {},
  };
  let tree = h.render(composer, base);
  let send = walk(tree).find((n) => n.props?.['data-testid'] === 'wb-send');
  eq(textOf(send), '停止', 'zh 运行中显示停止');
  tree = h.render(composer, { ...base, running: false, canSubmit: true });
  send = walk(tree).find((n) => n.props?.['data-testid'] === 'wb-send');
  eq(send.props['aria-label'], '发送', 'zh 发送 aria-label');
  eq(send.props.title, '发送', 'zh 发送 title');
  eq(textOf(send), '发送', 'zh 发送 sr-only 文案');
  tree = h.render(composer, { ...base, running: false, canSubmit: true, submitLabel: 'Run' });
  send = walk(tree).find((n) => n.props?.['data-testid'] === 'wb-send');
  eq(send.props['aria-label'], 'Run', '显式 submitLabel 覆盖保留（aria）');
  eq(send.props.title, 'Run', '显式 submitLabel 覆盖保留（title）');

  locale = 'en';
  h.reset();
  tree = h.render(composer, base);
  send = walk(tree).find((n) => n.props?.['data-testid'] === 'wb-send');
  eq(textOf(send), 'Stop', 'en 运行中显示 Stop');
  tree = h.render(composer, { ...base, running: false, canSubmit: true });
  send = walk(tree).find((n) => n.props?.['data-testid'] === 'wb-send');
  eq(send.props['aria-label'], 'Send', 'en 发送 aria-label');
  eq(send.props.title, 'Send', 'en 发送 title');
  eq(textOf(send), 'Send', 'en 发送 sr-only 文案');
  locale = 'zh';
}

// ── ⑧ StepRow 详情：复制 / 已复制（zh + en） ─────────────────────────────
{
  locale = 'zh';
  const h = makeHarness();
  const rowParts = loadTs(resolve(here, 'components', 'step-row-parts.tsx'), {
    react: h.react,
    '../../ui': createUiStub(h.createElement),
    '../texts': { lt: (key) => key },
    '../message-render-texts': texts,
    '../texts-step-row': loadTs(resolve(here, 'texts-step-row.ts'), {
      '../i18n': { getRendererLocale: () => locale },
    }),
  });
  const rowProps = {
    step: { seq: 1, kind: 'assistant', summary: '', detail: '结论正文', timestamp: '' },
    part: null, isConclusion: true, hasDetail: true, copiedId: null, onCopy() {},
    inputText: '', outputText: '', args: '', diff: null, unifiedDiff: null, diffBinary: false,
    texts: (key) => key,
  };
  let row = rowParts.renderStepRowDetails(rowProps);
  let copyBtn = walk(row).find((n) => n.type === 'button');
  eq(textOf(copyBtn), '复制', 'zh StepRow 详情复制');
  row = rowParts.renderStepRowDetails({ ...rowProps, copiedId: 'detail' });
  copyBtn = walk(row).find((n) => n.type === 'button');
  eq(textOf(copyBtn), '已复制', 'zh StepRow 详情已复制');
  locale = 'en';
  row = rowParts.renderStepRowDetails(rowProps);
  copyBtn = walk(row).find((n) => n.type === 'button');
  eq(textOf(copyBtn), 'Copy', 'en StepRow 详情 Copy');
  row = rowParts.renderStepRowDetails({ ...rowProps, copiedId: 'detail' });
  copyBtn = walk(row).find((n) => n.type === 'button');
  eq(textOf(copyBtn), 'Copied', 'en StepRow 详情 Copied');
  locale = 'zh';
}

console.log(`[message-render-i18n selftest] ${checks} checks passed`);
