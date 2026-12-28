/**
 * 工作台 UX 自检：旧最小 React stub 树断言已删除（无法证明 DOM/焦点/可见性）。
 * 抽屉焦点、审批跳转、窄屏断点、深浅色与键盘路径统一由 e2e/workbench-ux.spec.js
 * 在真实 Electron DOM 上断言；这里保留新 IA 文案可解析的真执行检查。
 *
 * CR-03 追加：搜索/状态筛选把可见会话清空时，主区必须换成占位而不是继续渲染旧
 * 会话。这里用**真执行**覆盖两层——`shouldShowFilteredOutMain` 纯函数判定，以及
 * LocalWorkbench 组合层在真 props 下的分支选择（占位 vs ConversationPane vs 落地
 * 页）；占位自身的 DOM 可见性、Tab/Enter 与三档视口由
 * artifacts/verification/client-ui-r10/cr03-probe.cjs 在真机 Electron 上断言。
 */
import assert from 'node:assert/strict'; import { readFileSync } from 'node:fs'; import { resolve } from 'node:path';
import { checkSessionRailDrawer } from './session-rail-drawer.check.mjs'; import { createAntdXStub, createLucideStub, createUiStub } from './selftest-ui-stub.mjs';
import { loadInspectorModules } from './inspector-selftest-modules.mjs';

const here = resolve(import.meta.dirname); const ts = (await import('typescript')).default;

/** 把 TS/TSX 转成 CJS 后在内存里求值；依赖必须显式注入，缺一个就红（不静默）。 */
function loadTsModule(file, deps = {}) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  const lucideStub = createLucideStub(
    deps.react?.createElement ?? ((type, props, ...children) => ({ type: String(type), props: props || {}, children })),
  );
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    if (spec === 'lucide-react') return lucideStub;
    throw new Error(`workbench-ux selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}
// R30：消息渲染组件文案模块（组件按 zh 渲染既有断言；en 由 message-render-i18n 自检覆盖）。
const messageRenderTexts = loadTsModule(resolve(here, 'message-render-texts.ts'), {
  '../i18n': { getRendererLocale: () => 'zh' },
});
// W3：步骤行人话文案 + 派生纯函数（真执行，不替身）。
const textsStepRow = loadTsModule(resolve(here, 'texts-step-row.ts'), {
  '../i18n': { getRendererLocale: () => 'zh' },
});
const stepRowHuman = loadTsModule(resolve(here, 'components', 'step-row-human.ts'), {
  '../texts-step-row': textsStepRow,
});
// ── ④ R13 对话区滚动锚点：CV-01/03/04/05/08 纯函数真执行 ───────────────────
{
  const S = loadTsModule(resolve(here, 'conversation', 'scroll-anchors.ts'));

  assert.equal(S.jumpLatestText(0, '回到最新', (n) => `${n} 条新消息`), '回到最新', 'CV-03：无新消息只显示「回到最新」');
  assert.equal(S.jumpLatestText(3, '回到最新', (n) => `${n} 条新消息`), '回到最新 · 3 条新消息', 'CV-03：有 newCount 追加条数');

  const approvals = [
    { key: 'a1', status: 'pending', title: 'p', detail: '', createdAt: '2026-01-01T00:00:00.000Z' },
    { key: 'a2', status: 'granted', title: 'g', detail: '', createdAt: '2026-01-01T00:01:00.000Z' },
    { key: 'a3', status: 'denied', title: 'd', detail: '', createdAt: '2026-01-01T00:02:00.000Z' },
  ];
  assert.deepEqual(S.decidedApprovalsOf(approvals).map((item) => item.key), ['a2', 'a3'], 'CV-05：只取 granted/denied 且保持顺序');
  assert.deepEqual(S.decidedApprovalsOf(null), [], 'CV-05：缺省审批数组安全为空');

  assert.equal(S.decidedSummaryText('已处理', '审批', 2), '已处理审批（2）', 'CV-05：中文折叠标题');
  assert.equal(S.decidedSummaryText('Decided', 'Approvals', 3), 'Decided Approvals(3)', 'CV-05：英文折叠标题');

  const viewport = { top: 100, bottom: 471, height: 371 };
  assert.equal(S.keepCardVisibleDelta({ top: 120, bottom: 375, height: 255 }, viewport), 0, 'CV-08：卡片完整可见不位移');
  assert.equal(S.keepCardVisibleDelta({ top: 444, bottom: 699, height: 255 }, viewport), 240, 'CV-08：卡片底部被裁时向下补 240px');
  assert.equal(S.keepCardVisibleDelta({ top: 90, bottom: 345, height: 255 }, viewport), -18, 'CV-08：卡片顶部越界时向上补 18px');
  assert.equal(S.keepCardVisibleDelta({ top: 120, bottom: 620, height: 500 }, viewport), 12, 'CV-08：卡片高于视口时顶部对齐');
  assert.equal(S.keepCardVisibleDelta({ top: 100, bottom: 100, height: 0 }, viewport), 0, 'CV-08：无卡片不产生位移');

  assert.equal(S.executionRevealDelta({ top: 200, bottom: 250, height: 50 }, viewport), 0, 'CV-04：首条工具行完整可见不滚动');
  assert.equal(S.executionRevealDelta({ top: 430, bottom: 480, height: 50 }, viewport), 17, 'CV-04：行底被裁时最小上移 17px');
  assert.equal(S.executionRevealDelta({ top: 600, bottom: 650, height: 50 }, viewport), 187, 'CV-04：行在视口下方时滚到行底露出');
  assert.equal(S.executionRevealDelta(null, viewport), 0, 'CV-04：没有工具行不滚动');

  assert.equal(S.shouldAnchorFailureFirstScreen('failed', '', 's1'), true, 'CV-01：failed 首次进入锚定顶部');
  assert.equal(S.shouldAnchorFailureFirstScreen('failed', 's1', 's1'), false, 'CV-01：同会话回填不重复锚定');
  assert.equal(S.shouldAnchorFailureFirstScreen('succeeded', '', 's1'), false, 'CV-01：成功态保持滚到底');
  assert.equal(S.shouldAnchorFailureFirstScreen('running', '', 's1'), false, 'CV-01：运行态保持滚到底');

  console.log('R13 对话区滚动锚点自检: CV-01/03/04/05/08 纯函数 19 断言通过');
}

// ── ⑤ R14 对话区消息分段：CV-11 纯函数真执行 ───────────────────────────────
{
  // 组件模块需要的最小 React 替身：本段只直调纯函数 / 无 hooks 的 MessageText。
  const react = {
    __esModule: true,
    createElement(type, props, ...children) {
      return {
        type: typeof type === 'function' ? (type.name || 'component') : String(type),
        props: props || {},
        children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
      };
    },
    Fragment: Symbol.for('wb-ux.Fragment'),
    useState(init) { return [typeof init === 'function' ? init() : init, () => {}]; },
    useRef(value) { return { current: value }; },
  };
  react.default = react;
  const markdownProse = loadTsModule(resolve(here, 'components', 'MarkdownProse.tsx'), {
    react,
    '../../ui': createUiStub(react.createElement),
    '../message-render-texts': messageRenderTexts,
  });
  const conversationMessageParts = loadTsModule(resolve(here, 'components', 'conversation-message-parts.tsx'), {
    react,
    '../../ui': createUiStub(react.createElement),
    '../view-model': { formatClock: () => '' },
    './shared': { t: (key) => key },
    './MarkdownProse': markdownProse,
    '../texts': { lt: (key) => key },
    '../message-render-texts': messageRenderTexts,
  });
  const step = loadTsModule(resolve(here, 'components', 'ConversationStep.tsx'), {
    react,
    '@ant-design/x': createAntdXStub(),
    '../../components/Icon': { __esModule: true, default: () => null }, '../../ui': createUiStub(react.createElement),
    '../view-model': { formatClock: () => '' },
    './shared': { t: (key) => key },
    './MarkdownProse': markdownProse,
    '../texts': { lt: (key) => key },
    '../message-render-texts': messageRenderTexts,
    './ApprovalScopeControl': loadTsModule(resolve(here, 'components', 'ApprovalScopeControl.tsx'), {
      react, '../../ui': createUiStub(react.createElement), '../texts': { lt: (key) => key },
    }),
    './conversation-message-parts': conversationMessageParts,
  });
  const segment = step.segmentMessageText;
  const types = (segments) => segments.map((s) => s.type);
  const textOf = (segments) => segments.filter((s) => s.type === 'text').map((s) => s.text).join('');

  // ① fenced code：语言放 data-lang，代码保留换行，围栏标记不泄漏到文本。
  const fenced = segment('执行：\n```bash\nset -euo pipefail\necho ok\n```\n完成');
  assert.deepEqual(types(fenced), ['text', 'code', 'text'], 'CV-11：fenced code 切出独立块');
  assert.equal(fenced[1].lang, 'bash', 'CV-11：lang 记录为 bash');
  assert.equal(fenced[1].text, 'set -euo pipefail\necho ok', 'CV-11：代码块保留换行且不含围栏');
  assert.ok(!textOf(fenced).includes('```'), 'CV-11：正文文本不再出现字面反引号围栏');

  // ② 未闭合围栏按代码块处理（不整段吞成 HTML，纯文本仍是 React 转义）。
  const unclosed = segment('```js\nconst a = 1;');
  assert.deepEqual(types(unclosed), ['code'], 'CV-11：未闭合围栏也走代码块');
  assert.equal(unclosed[0].lang, 'js', 'CV-11：未闭合围栏保留 lang');

  // ③ 行内 code：仅配对反引号才成为 inlineCode，未配对按普通文本保留。
  const inline = segment('运行 `npm run typecheck:renderer` 后检查');
  assert.deepEqual(types(inline), ['text', 'inlineCode', 'text'], 'CV-11：行内 code 单独成段');
  assert.equal(inline[1].text, 'npm run typecheck:renderer', 'CV-11：行内 code 内容完整');
  const unmatched = segment('半个 ` 反引号');
  assert.equal(textOf(unmatched), '半个 ` 反引号', 'CV-11：未配对反引号原样保留');

  // ④ URL：http/https 自动成 url 段，尾随中英文标点留在文本。
  const linked = segment('文档 https://example.com/a?b=1&c=2。以及 http://127.0.0.1:9/x');
  const links = linked.filter((s) => s.type === 'url');
  assert.equal(links.length, 2, 'CV-11：两条 URL 都识别');
  assert.equal(links[0].href, 'https://example.com/a?b=1&c=2', 'CV-11：URL 尾随中文句号不并入 URL');
  assert.equal(links[1].href, 'http://127.0.0.1:9/x', 'CV-11：http URL 也识别');
  assert.ok(linked.some((s) => s.type === 'text' && s.text.includes('。')), 'CV-11：标点保留在文本段');

  // ⑤ 普通文本：换行/制表符原样保留，HTML 片段不解析、不丢字符。
  const plain = segment('第一行\n第二行\t缩进\n<b>不是粗体</b> & <script>alert(1)</script>');
  assert.equal(textOf(plain), '第一行\n第二行\t缩进\n<b>不是粗体</b> & <script>alert(1)</script>',
    'CV-11：普通文本逐字保留（无 innerHTML 解析）');

  // ⑥ 渲染层：pre > code[data-lang]、inline code、URL title 文本（渲染层禁导航）。
  const tree = step.MessageText({ text: '前 `x` https://example.com/p\n```bash\nls -la\n```' });
  assert.equal(tree.type, 'div', 'CV-11：消息文本容器不再是单个 p');
  assert.ok(String(tree.props.className).includes('acf-prose'), 'CV-11：消息文本容器使用 acf-prose 排版类');
  const nodes = [];
  (function walk(node) {
    if (!node || typeof node !== 'object') return;
    nodes.push(node);
    for (const child of node.children || []) walk(child);
  })(tree);
  const pre = nodes.find((n) => n.type === 'pre');
  assert.ok(pre, 'CV-11：代码块渲染为 pre');
  const code = nodes.find((n) => n.type === 'code' && n.props['data-lang'] === 'bash');
  assert.equal(code.children[0], 'ls -la', 'CV-11：pre 内 code 带 data-lang 并保留代码');
  assert.equal(nodes.filter((n) => n.type === 'code' && !n.props?.['data-lang']).length, 1, 'CV-11：行内 code 渲染为 code');
  const urlNode = nodes.find((n) => n.type === 'span' && n.props?.['data-url']);
  assert.equal(urlNode.props.title, 'https://example.com/p', 'CV-11：URL 文本带 title 提示');
  assert.equal(urlNode.props['data-url'], 'https://example.com/p', 'CV-11：URL 原文可读取/复制');
  assert.equal(nodes.filter((n) => n.type === 'a').length, 0, 'CV-11：渲染层不走 <a>（R102-A1/D 禁导航）');

  // CV-12：idle + 0 步不出标题气泡；非 idle / 有历史步骤时 fallback 不变。
  const sessionOf = (status, steps = [], goal = '新会话（空）') => ({ status, steps, goal });
  assert.deepEqual(step.conversationTurns(sessionOf('idle')), [], 'CV-12：idle 0 步不再用标题造用户消息');
  const failedTurns = step.conversationTurns(sessionOf('failed'));
  assert.equal(failedTurns.length, 1, 'CV-12：failed 0 步仍保留标题 fallback');
  assert.equal(failedTurns[0].role, 'user', 'CV-12：failed fallback 仍是用户轮次');
  assert.equal(step.conversationTurns(sessionOf('running'))[0].step.summary, '新会话（空）', 'CV-12：running 0 步 fallback 不变');
  assert.equal(step.conversationTurns(sessionOf('idle', [
    { seq: 2, kind: 'assistant', summary: '已有回复', timestamp: '' },
  ]))[0].step.summary, '已有回复', 'CV-12：idle 有历史步骤时照常出消息');
  assert.equal(step.conversationTurns(sessionOf('idle', [
    { seq: 2, kind: 'tool', summary: '工具', timestamp: '' },
  ])).length, 1, 'CV-12：idle 有历史工具步骤时仍保留标题 fallback');

  console.log('R14 消息分段/空轮次自检: CV-11 fenced/inline/URL/转义/渲染 + CV-12 idle 边界通过');
}

// ── R15 LV-03 / ST-04：日志查看器判据真执行 ───────────────────────────────
// 真执行两个组件模块导出的纯函数（TSX 内存转 CJS、依赖显式注入）；DOM 焦点链与
// scrollWidth 由 artifacts/verification/client-ui-r15/lv-03-st-04-probe.cjs 真机断言。
{
  const reactStub = {
    memo: (fn) => fn,
    useCallback: (fn) => fn,
    useEffect: () => {},
    useMemo: (fn) => fn(),
    useRef: (v) => ({ current: v }),
    useState: (v) => [v, () => {}],
    useId: () => 'stub-id',
    createElement: () => null,
    Fragment: Symbol('Fragment'),
  };
  const i18nStub = {
    createCfgTexts: () => (key) => key,
    resolveRendererLocale: () => 'zh',
  };
  const iconStub = { __esModule: true, default: () => null };
  const viewer = loadTsModule(resolve(here, '../components/LogViewer.tsx'), {
    react: reactStub,
    'react-dom': { createPortal: () => null },
    './Icon': iconStub, './LogLineList': { __esModule: true, default: () => null },
    './LogViewerToolbar': {
      __esModule: true,
      default: () => null,
      LogViewerSecondaryToolbar: () => null,
      LogViewerErrorBanner: () => null,
      LogViewerLoadOlder: () => null,
      LogViewerNewPill: () => null,
    },
    '../i18n': i18nStub, '../ui': createUiStub(reactStub.createElement),
  });
  const list = loadTsModule(resolve(here, '../components/LogLineList.tsx'), {
    react: reactStub,
    './Icon': iconStub,
    './HighlightText': { __esModule: true, default: () => null },
    './FormattedLogText': { __esModule: true, default: () => null, extractLineTrace: () => null },
    '../i18n': i18nStub,
  });

  // LV-03 判据：2 屏宽、5000 字行、窄窗缩放与无 DOM 兜底边界。
  const longLine = 'x'.repeat(5000);
  assert.equal(viewer.AUTO_WRAP_VIEWPORTS, 2, 'LV-03：超长行判据必须是 2 屏宽');
  assert.equal(viewer.isOverlongLogLine(longLine, 1440), true, 'LV-03：5000 字行 @1440 默认折行');
  assert.equal(viewer.isOverlongLogLine('x'.repeat(80), 1440), false, 'LV-03：短行不触发自动折行');
  assert.equal(viewer.isOverlongLogLine('x'.repeat(200), 760), true, 'LV-03：760 窄窗 200 字超 2 屏');
  assert.equal(viewer.isOverlongLogLine('x'.repeat(100), 760), false, 'LV-03：100 字 @760 未超 2 屏');
  assert.equal(viewer.isOverlongLogLine('x'.repeat(380), 0), true, 'LV-03：无 DOM 时 380 字兜底为真');
  assert.equal(viewer.isOverlongLogLine('x'.repeat(379), 0), false, 'LV-03：379 字兜底边界为假');

  // ST-04 roving 纯函数：方向键/Home/End 与越界钳制，非导航键交还容器。
  const move = list.rovingToolIndex;
  assert.equal(move('ArrowDown', 0, 4), 1, 'ST-04：ArrowDown 下一个工具');
  assert.equal(move('ArrowDown', 3, 4), 0, 'ST-04：末尾 ArrowDown 回环到首工具');
  assert.equal(move('ArrowUp', 0, 4), 3, 'ST-04：首工具 ArrowUp 回环到末尾');
  assert.equal(move('ArrowUp', 2, 4), 1, 'ST-04：ArrowUp 上一个工具');
  assert.equal(move('Home', 2, 4), 0, 'ST-04：Home 到首工具');
  assert.equal(move('End', 1, 4), 3, 'ST-04：End 到末工具');
  assert.equal(move('Tab', 1, 4), null, 'ST-04：非导航键不吞（交还容器）');
  assert.equal(move('ArrowDown', 0, 0), null, 'ST-04：0 工具时无移动');
  assert.equal(move('ArrowDown', 99, 4), 0, 'ST-04：越界 current 钳制后回环');

  // 接线锚点：纯函数存在还不够，必须真接到 tabIndex/onKeyDown 与折行容器上。
  const listSrc = readFileSync(resolve(here, '../components/LogLineList.tsx'), 'utf8');
  const viewerSrc = readFileSync(resolve(here, '../components/LogViewer.tsx'), 'utf8');
  assert.equal(
    (listSrc.match(/tabIndex=\{[^}]*rovingIdx[^}]*\? 0 : -1\}/g) || []).length,
    2,
    'ST-04：打开/复制两个行工具都必须接 roving tabIndex',
  );
  assert.equal(
    (listSrc.match(/onKeyDown=\{\(e\) => onToolKeyDown\(e,/g) || []).length,
    2,
    'ST-04：两个行工具都必须接方向键处理',
  );
  assert.ok(viewerSrc.includes('useAutoWrap(displayed, containerRef)'), 'LV-03：查看器必须调用自动折行 hook');
  assert.ok(viewerSrc.includes('new ResizeObserver(measure)'), 'LV-03：必须随内容区宽度重算判据');
  assert.ok(viewerSrc.includes('AUTO_WRAP_HINT'), 'LV-03：工具行必须渲染可见提示');
  assert.ok(
    viewerSrc.includes('whitespace-pre-wrap break-all'),
    'LV-03：wrap 模式必须启用 whitespace-pre-wrap break-all 断长词',
  );

  console.log('R15 LV-03/ST-04 日志查看器自检: 判据 7 + roving 9 + 接线 7 断言通过');
}

// ── ③ R385 WB-01：Inspector 5 Tab IA / 执行 StepRow / 产物聚合 ─────────────
{
  // 独立 React stub：记录 hook 槽位，支持 setState 后重新调用组件函数。
  let slots = [];
  let cursor = 0;
  function createElement(type, props, ...children) {
    if (typeof type === 'function' && type.name === 'CodePreviewPane') {
      return type({ ...(props || {}), children });
    }
    return {
      type: typeof type === 'function' ? (type.name || 'component') : String(type),
      component: typeof type === 'function' ? type : undefined,
      props: props || {},
      children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
    };
  }
  const react = {
    __esModule: true,
    createElement,
    Fragment: Symbol.for('wb-ux.inspector.Fragment'),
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
    useCallback(fn) { return fn; },
  };
  react.default = react;

  /** 拆分后的 InspectorHeader/InspectorContent 在旧 stub 里不会自动展开，这里只展开这两层壳。 */
  function expandInspectorWrappers(node) {
    if (Array.isArray(node)) return node.map(expandInspectorWrappers);
    if (!node || typeof node !== 'object') return node;
    const children = (node.children || []).map(expandInspectorWrappers);
    if (['InspectorHeader', 'InspectorContent', 'FilesTreePanel', 'FilesGitPanel'].includes(node.type)
      && typeof node.component === 'function') {
      const expanded = node.component(node.props);
      return { ...node, children: [expandInspectorWrappers(expanded)].flat(Infinity) };
    }
    return { ...node, children };
  }
  function render(Comp, props) { cursor = 0; return expandInspectorWrappers(Comp(props)); }
  function walk(node, out = []) {
    if (!node || typeof node !== 'object') return out;
    out.push(node);
    (node.children || []).forEach((child) => walk(child, out));
    return out;
  }
  function byTestId(tree, id) { return walk(tree).filter((n) => n.props?.['data-testid'] === id); }
  function byType(tree, name) { return walk(tree).filter((n) => n.type === name); }
  function textOf(node) {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (typeof node === 'object') return textOf(node.children);
    return '';
  }

  const T = (key, ...args) => key + (args.length ? `(${args.join('|')})` : '');
  /** 与 texts-context.ctxNumber 同口径：千分位，缺值「—」。 */
  const ctxNumberStub = (value) => (typeof value === 'number' && Number.isFinite(value)
    ? value.toLocaleString('en-US')
    : '—');
  const IconStub = { __esModule: true, default: () => createElement('span', null) };
  const vm = loadTsModule(resolve(here, 'view-model.ts'), { './types': { RELAY_MODEL_ID: '__relay__' }, './context-budget': loadTsModule(resolve(here, 'context-budget.ts')), './followup-texts': { tFollow: (key) => key } });

  const steps = [
    { seq: 1, kind: 'user', summary: '请执行任务', timestamp: '2026-12-13T00:00:00.000Z' },
    { seq: 2, kind: 'assistant', summary: '开始执行', timestamp: '2026-12-13T00:00:01.000Z', detail: '先读取文件。' },
    { seq: 3, kind: 'tool', summary: '读取 build.log', timestamp: '2026-12-13T00:00:02.000Z', toolName: 'local.read', toolPart: { tool: 'local.read', status: 'error', input: '{"path":"build.log"}', output: 'line1\nline2\n'.repeat(400), outputTruncated: true } },
    { seq: 4, kind: 'file', summary: '写入 docs/a.md', timestamp: '2026-12-13T00:00:03.000Z' },
    { seq: 5, kind: 'verify', summary: '校验通过', timestamp: '2026-12-13T00:00:04.000Z' },
    { seq: 6, kind: 'system', summary: '运行结束', timestamp: '2026-12-13T00:00:05.000Z' },
  ];
  const session = {
    id: 's-exec', title: '执行会话', goal: '执行', workspaceRoot: '/tmp/w', status: 'running',
    createdAt: '2026-12-13T00:00:00.000Z', updatedAt: '2026-12-13T00:01:00.000Z', model: 'm',
    steps, approvals: [],
  };

  // ③-1 执行 Tab：渐进 StepRow（首屏 60）、汇总、空态、200 步首屏 60。
  {
    const execution = loadTsModule(resolve(here, 'components/SessionInspectorExecution.tsx'), {
      react, '../../ui': createUiStub(createElement),
      './shared': {
        t: T,
        StepRow: function StepRow() { return null; },
      },
      '../texts': { lt: T },
      './CodePreviewPane': {
        CodePreviewPane: function CodePreviewPane(p) {
          const cp = loadTsModule(resolve(here, 'components/CodePreviewPane.tsx'), {
            react: { ...react, useMemo: (fn) => fn(), useRef: (v) => ({ current: v }) },
            'lucide-react': createLucideStub(createElement),
            '../../ui': createUiStub(createElement),
            '../texts': { lt: T },
            './MarkdownProse': { copyTextToClipboard: async () => true },
            './shared': { formatFileSize: (size) => `${size} B` },
            './CodePreviewFullscreen': { CodePreviewFullscreen: () => null },
            '../code-preview-texts': { tCodePreview: T },
            '../api': {
              hasOpenWorkspaceFileExternalBridge: () => false,
              openWorkspaceFileExternal: async () => ({ ok: false, error: 'open_external_bridge_unavailable' }),
            },
            '../open-external-texts': { tOpenExternal: (key) => key, openExternalErrorText: (code) => String(code ?? '') },
          });
          return cp.CodePreviewPane(p);
        },
      },
      './DiffPreviewPane': { DiffPreviewPane: () => null },
      './GitStatusPane': { GitStatusPane: () => null },
      './WorkspaceFileTreeView': { WorkspaceFileTreeView: () => null },
      '../types': {},
    });
    const Execution = execution.default;

    const tree = render(Execution, { activeSession: session });
    assert.equal(byTestId(tree, 'inspector-execution-list').length, 1, '执行 Tab 必须渲染步骤列表');
    const rows = byType(tree, 'StepRow');
    assert.equal(rows.length, 6, '执行 Tab 必须渲染 steps 全量（6 步）');
    assert.deepEqual(rows.map((row) => row.props.step.kind),
      ['user', 'assistant', 'tool', 'file', 'verify', 'system'], 'assistant/tool/file/verify/system 步骤都必须交给 StepRow');
    assert.ok(rows.every((row) => row.props.sessionId === 's-exec'), 'StepRow 必须带 activeSession.id');
    assert.ok(rows.every((row) => row.props.actions === undefined), '执行 Tab 的 StepRow 必须只读（无 StepActionMenu）');
    assert.equal(textOf(byTestId(tree, 'inspector-execution-total')[0]), T('localWb4.inspector.execution.total', 6), '汇总：共 6 步');
    assert.equal(textOf(byTestId(tree, 'inspector-execution-tools')[0]), T('localWb4.inspector.execution.tools', 1), '汇总：工具 1 次');
    assert.equal(textOf(byTestId(tree, 'inspector-execution-failed')[0]), T('localWb4.inspector.execution.failed', 1), '汇总：失败 1 步');
    assert.equal(textOf(byTestId(tree, 'inspector-execution-running')[0]), T('localWb4.inspector.execution.running'), 'running 会话必须显示「执行中」');

    const emptyTree = render(Execution, { activeSession: { ...session, steps: [] } });
    assert.equal(byTestId(emptyTree, 'inspector-execution-empty').length, 1, '空 steps 必须显示执行空态');
    assert.equal(byTestId(emptyTree, 'inspector-execution-list').length, 0, '空 steps 不得渲染步骤列表');

    const stressSteps = Array.from({ length: 200 }, (_, i) => ({
      seq: i + 1, kind: 'tool', summary: `工具 ${i + 1}`, timestamp: '2026-12-13T00:00:00.000Z',
      toolPart: { tool: 'local.read', status: 'ok', output: `out ${i + 1}` },
    }));
    const stressTree = render(Execution, { activeSession: { ...session, steps: stressSteps } });
    assert.equal(byType(stressTree, 'StepRow').length, 60, '200 步会话首屏只渲染 60 个 StepRow（PERF-03 渐进渲染）');
  }

  // ③-2 产物 Tab：聚合去重、最多 50、定位按钮与禁用原因、空态。
  {
    const artifacts = loadTsModule(resolve(here, 'components/SessionInspectorArtifacts.tsx'), {
      react, '../../ui': createUiStub(createElement),
      '../../components/Icon': IconStub,
      '../texts': { lt: T },
      './CodePreviewPane': {
        CodePreviewPane: function CodePreviewPane(p) {
          const cp = loadTsModule(resolve(here, 'components/CodePreviewPane.tsx'), {
            react: { ...react, useMemo: (fn) => fn(), useRef: (v) => ({ current: v }) },
            'lucide-react': createLucideStub(createElement),
            '../../ui': createUiStub(createElement),
            '../texts': { lt: T },
            './MarkdownProse': { copyTextToClipboard: async () => true },
            './shared': { formatFileSize: (size) => `${size} B` },
            './CodePreviewFullscreen': { CodePreviewFullscreen: () => null },
            '../code-preview-texts': { tCodePreview: T },
            '../api': {
              hasOpenWorkspaceFileExternalBridge: () => false,
              openWorkspaceFileExternal: async () => ({ ok: false, error: 'open_external_bridge_unavailable' }),
            },
            '../open-external-texts': { tOpenExternal: (key) => key, openExternalErrorText: (code) => String(code ?? '') },
          });
          return cp.CodePreviewPane(p);
        },
      },
      './DiffPreviewPane': { DiffPreviewPane: () => null },
      './GitStatusPane': { GitStatusPane: () => null },
      './WorkspaceFileTreeView': { WorkspaceFileTreeView: () => null },
      '../texts-result': { tResult: T },
      '../types': {},
    });
    const artifactSteps = [
      { seq: 1, kind: 'assistant', summary: '完成', timestamp: '2026-12-13T00:00:00.000Z', writtenFiles: ['out/a.md', 'out/b.md'] },
      { seq: 2, kind: 'tool', summary: '写入', timestamp: '2026-12-13T00:00:01.000Z', toolPart: { tool: 'local.write', status: 'ok', writtenFiles: ['out/b.md', 'out/c.md'] } },
      { seq: 3, kind: 'assistant', summary: '补记', timestamp: '2026-12-13T00:00:02.000Z', writtenFiles: ['out/a.md', 'out/d.md'] },
    ];
    assert.deepEqual(artifacts.aggregateArtifacts(artifactSteps), ['out/a.md', 'out/b.md', 'out/c.md', 'out/d.md'],
      '产物必须聚合 step/toolPart 两层 writtenFiles 并按首次出现去重');
    const many = [{ seq: 1, kind: 'assistant', summary: '多产物', timestamp: 'x', writtenFiles: Array.from({ length: 60 }, (_, i) => `f/${i}.txt`) }];
    assert.equal(artifacts.aggregateArtifacts(many).length, 50, '产物最多 50 条');
    const unsafe = [{ seq: 1, kind: 'assistant', summary: '异常产物', timestamp: 'x', writtenFiles: ['/etc/passwd', '..\\secret', 'https://x/y', 'C:\\x', 'out/ok.md'] }];
    assert.deepEqual(artifacts.aggregateArtifacts(unsafe), ['out/ok.md'], '产物白名单拒绝绝对路径/盘符/协议/.. 段');

    const Artifacts = artifacts.default;
    const locateCalls = [];
    const tree = render(Artifacts, {
      activeSession: { ...session, steps: artifactSteps },
      revealReady: true,
      revealFeedback: null,
      onReveal: (path) => locateCalls.push(path),
    });
    const rows = byTestId(tree, 'inspector-artifact-row');
    assert.equal(rows.length, 4, '产物列表按路径列出 4 项');
    assert.equal(textOf(byTestId(tree, 'inspector-artifacts-count')[0]), T('localWb4.inspector.artifacts.count', 4), '产物计数徽标显示 4');
    assert.deepEqual(rows.map((row) => row.props['data-path']), ['out/a.md', 'out/b.md', 'out/c.md', 'out/d.md'], '产物路径顺序稳定');
    const buttons = byTestId(tree, 'inspector-artifact-locate');
    assert.equal(buttons.length, 4, '每条产物都要有定位按钮');
    assert.equal(buttons[0].props.disabled, false, '定位桥可用时按钮可点');
    buttons[0].props.onClick();
    assert.deepEqual(locateCalls, ['out/a.md'], '定位按钮复用 onReveal(路径)');

    const disabledTree = render(Artifacts, {
      activeSession: { ...session, steps: artifactSteps }, revealReady: false, revealFeedback: null, onReveal: () => {},
    });
    const disabled = byTestId(disabledTree, 'inspector-artifact-locate')[0];
    assert.equal(disabled.props.disabled, true, '定位桥不可用时按钮必须禁用');
    assert.equal(disabled.props.title, T('result.files.noBridge'), '禁用按钮必须用 title 说明原因');

    const emptyTree = render(Artifacts, {
      activeSession: { ...session, steps: [] }, revealReady: true, revealFeedback: null, onReveal: () => {},
    });
    assert.equal(byTestId(emptyTree, 'inspector-artifacts-empty').length, 1, '无产物必须显示「本会话暂无产物」');
    assert.equal(textOf(byTestId(emptyTree, 'inspector-artifacts-empty')[0]), T('localWb4.inspector.artifacts.empty'), '产物空态文案');
  }

  // ③-3 SessionInspector：5 Tab 顺序、aria 关联、方向键循环、执行/产物懒挂载。
  {
    const inspectorModules = loadInspectorModules({
      loadTsModule,
      react,
      createElement,
      vm,
      T,
      baseDir: here,
      ctxNumber: ctxNumberStub,
      codePreviewModule: {
        CodePreviewPane: function CodePreviewPane(p) {
          const cp = loadTsModule(resolve(here, 'components/CodePreviewPane.tsx'), {
            react: { ...react, useMemo: (fn) => fn(), useRef: (v) => ({ current: v }) },
            'lucide-react': createLucideStub(createElement),
            '../../ui': createUiStub(createElement),
            '../texts': { lt: T },
            './MarkdownProse': { copyTextToClipboard: async () => true },
            './shared': { formatFileSize: (size) => `${size} B` },
            './CodePreviewFullscreen': { CodePreviewFullscreen: () => null },
            '../code-preview-texts': { tCodePreview: T },
            '../api': {
              hasOpenWorkspaceFileExternalBridge: () => false,
              openWorkspaceFileExternal: async () => ({ ok: false, error: 'open_external_bridge_unavailable' }),
            },
            '../open-external-texts': { tOpenExternal: (key) => key, openExternalErrorText: (code) => String(code ?? '') },
          });
          return cp.CodePreviewPane(p);
        },
      },
    });
    const InspectorModule = loadTsModule(resolve(here, 'components/SessionInspector.tsx'), {
      ...inspectorModules.sessionInspectorDeps,
      react, '../../ui': createUiStub(createElement),
      '../../components/shell/ShellChromeContext': { useShellChrome: () => null, ShellWindowButtons: () => null },
      '../../components/Icon': IconStub,
      '../view-model': vm,
      '../types': {},
      '../api': {
        exportMarkdown: () => ({ ok: true }),
        hasRevealBridge: () => true,
        revealWorkspacePath: async () => ({ ok: true }),
      },
      './shared': {
        t: T,
        StatusChip: () => createElement('span', null),
        useDialogFocus: () => ({ onKeyDown() {} }),
        formatFileSize: (size) => `${size} B`,
      },
      '../texts': { lt: T },
      './CodePreviewPane': {
        CodePreviewPane: function CodePreviewPane(p) {
          const cp = loadTsModule(resolve(here, 'components/CodePreviewPane.tsx'), {
            react: { ...react, useMemo: (fn) => fn(), useRef: (v) => ({ current: v }) },
            'lucide-react': createLucideStub(createElement),
            '../../ui': createUiStub(createElement),
            '../texts': { lt: T },
            './MarkdownProse': { copyTextToClipboard: async () => true },
            './shared': { formatFileSize: (size) => `${size} B` },
            './CodePreviewFullscreen': { CodePreviewFullscreen: () => null },
            '../code-preview-texts': { tCodePreview: T },
            '../api': {
              hasOpenWorkspaceFileExternalBridge: () => false,
              openWorkspaceFileExternal: async () => ({ ok: false, error: 'open_external_bridge_unavailable' }),
            },
            '../open-external-texts': { tOpenExternal: (key) => key, openExternalErrorText: (code) => String(code ?? '') },
          });
          return cp.CodePreviewPane(p);
        },
      },
      './DiffPreviewPane': { DiffPreviewPane: () => null },
      './GitStatusPane': { GitStatusPane: () => null },
      './WorkspaceFileTreeView': { WorkspaceFileTreeView: () => null },
      '../refresh-on-focus': loadTsModule(resolve(here, 'refresh-on-focus.ts')),
      '../texts-result': { tResult: T },
      '../texts-context': { tCtx: T, ctxNumber: ctxNumberStub, ctxCost: String },
      '../texts-revert': { tRevert: T },
      './useWorkspaceFileContext': { useInjectedContextSnapshot: () => ({ sessionId: null, files: [], totalChars: 0, lastSent: null }) },
      './SessionInspectorExecution': { __esModule: true, default: function SessionInspectorExecution() { return null; } },
      './SessionInspectorArtifacts': { __esModule: true, default: function SessionInspectorArtifacts() { return null; } },
      './GitChangeReviewPane': { __esModule: true, default: function GitChangeReviewPane() { return null; } },
      '../state/workbenchSidePane': loadTsModule(resolve(here, 'state', 'workbenchSidePane.ts')),
      '../side-pane-full-view/texts': { tSidePane: (key) => key },
      '../side-pane-full-view/FullViewToggle': { __esModule: true, default: function FullViewToggle() { return null; } },
      '../side-pane-full-view/TabActionsMenu': { __esModule: true, default: function TabActionsMenu() { return null; } },
    });
    const Inspector = InspectorModule.default;
    const inspectorProps = {
      activeSession: session,
      approvals: [],
      selectedProvider: null,
      relayReady: false,
      loading: false,
      onOpenConfig: () => {},
      workspaceFiles: [],
      selectedPaths: [],
      filesError: null,
      filesLoading: false,
      filePreview: null,
      previewError: null,
      onToggleFile: () => {},
      onPreviewFile: () => {},
      onRefreshFiles: () => {},
    };

    slots = [];
    let tree = render(Inspector, { ...inspectorProps, initialTab: 'overview' });
    let tabs = walk(tree).filter((node) => node.props?.role === 'tab');
    assert.equal(tabs.length, 6, 'Inspector 必须有 6 个 Tab');
    assert.deepEqual(tabs.map(textOf), [
      'localWb4.inspector.tab.overview',
      'localWb4.inspector.tab.execution',
      'localWb4.inspector.tab.files',
      'localWb4.inspector.tab.artifacts',
      'localWb4.inspector.tab.approvals',
      'localWb4.inspector.tab.subagents',
    ], 'Tab 顺序：概览 / 执行 / 文件与改动 / 产物 / 审批与回退 / 子会话');
    assert.equal(walk(tree).filter((node) => node.props?.role === 'tablist').length, 1, '必须有 role=tablist');
    assert.equal(tabs.filter((tab) => tab.props['aria-selected'] === true).length, 1, '同一时刻只能有一个 aria-selected=true');
    const panel = walk(tree).find((node) => node.props?.role === 'tabpanel');
    assert.equal(panel?.props['aria-labelledby'], 'wb-inspector-tab-overview', '面板 aria-labelledby 必须指向当前 Tab');
    assert.equal(tabs[0].props.tabIndex, 0, '当前 Tab 必须可聚焦');
    assert.equal(tabs[1].props.tabIndex, -1, '非当前 Tab 用 roving tabIndex=-1');

    // 方向键循环 + Home/End（复用真实 onKeyDown 逻辑）。
    let focused = null;
    for (const tab of tabs) tab.focus = () => { focused = tab; };
    const press = (key) => {
      const current = walk(tree).filter((node) => node.props?.role === 'tab');
      current.forEach((tab) => { tab.focus = () => { focused = tab; }; });
      const event = {
        key,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        currentTarget: { parentElement: { querySelectorAll: () => current } },
      };
      current.find((tab) => tab.props['aria-selected'] === true).props.onKeyDown(event);
      assert.equal(event.defaultPrevented, true, `${key} 必须 preventDefault`);
      tree = render(Inspector, { ...inspectorProps, initialTab: 'overview' });
    };
    press('ArrowRight');
    tabs = walk(tree).filter((node) => node.props?.role === 'tab');
    assert.equal(tabs[1].props['aria-selected'], true, 'ArrowRight → 执行');
    assert.equal(focused?.props['data-testid'], tabs[1].props['data-testid'], '方向键后焦点落到新 Tab');
    press('ArrowRight');
    tabs = walk(tree).filter((node) => node.props?.role === 'tab');
    assert.equal(tabs[2].props['aria-selected'], true, 'ArrowRight → 文件与改动');
    press('End');
    tabs = walk(tree).filter((node) => node.props?.role === 'tab');
    assert.equal(tabs[5].props['aria-selected'], true, 'End → 子会话');
    press('ArrowRight');
    tabs = walk(tree).filter((node) => node.props?.role === 'tab');
    assert.equal(tabs[0].props['aria-selected'], true, '末尾 ArrowRight 回环到概览');
    press('ArrowLeft');
    tabs = walk(tree).filter((node) => node.props?.role === 'tab');
    assert.equal(tabs[5].props['aria-selected'], true, '首端 ArrowLeft 回环到子会话');
    press('Home');
    tabs = walk(tree).filter((node) => node.props?.role === 'tab');
    assert.equal(tabs[0].props['aria-selected'], true, 'Home → 概览');

    // 懒挂载：仅当前 Tab 的子组件出现在树里，切走即消失。
    slots = [];
    tree = render(Inspector, { ...inspectorProps, initialTab: 'execution' });
    const executionNode = byType(tree, 'SessionInspectorExecution')[0];
    assert.equal(executionNode === undefined ? 0 : 1, 1, '执行 Tab 打开时挂载执行组件');
    assert.equal(executionNode?.props.activeSession, session, '执行组件必须收到 activeSession');
    assert.equal(byType(tree, 'SessionInspectorArtifacts').length, 0, '其他 Tab 不预渲染产物组件');
    tabs = walk(tree).filter((node) => node.props?.role === 'tab');
    tabs[2].props.onClick();
    tree = render(Inspector, { ...inspectorProps, initialTab: 'execution' });
    assert.equal(byType(tree, 'SessionInspectorExecution').length, 0, '切到文件与改动后执行组件必须卸载');
    assert.equal(byType(tree, 'FilesContent').length, 1, '文件与改动内容正常渲染');
    tabs = walk(tree).filter((node) => node.props?.role === 'tab');
    tabs[3].props.onClick();
    tree = render(Inspector, { ...inspectorProps, initialTab: 'execution' });
    const artifactsNode = byType(tree, 'SessionInspectorArtifacts')[0];
    assert.equal(artifactsNode === undefined ? 0 : 1, 1, '产物 Tab 打开时挂载产物组件');
    assert.equal(artifactsNode?.props.revealReady, true, '产物组件必须收到 revealReady');
    assert.equal(typeof artifactsNode?.props.onReveal, 'function', '产物组件必须收到 onReveal');
    tabs = walk(tree).filter((node) => node.props?.role === 'tab');
    tabs[1].props.onClick();
    tree = render(Inspector, { ...inspectorProps, initialTab: 'execution' });
    assert.equal(byType(tree, 'SessionInspectorExecution').length, 1, '返回执行 Tab 重新挂载且仅一份');
    assert.equal(byType(tree, 'SessionInspectorArtifacts').length, 0, '返回执行 Tab 后产物组件卸载');

    // R386 WB-07/WB-09：二进制预览不渲染正文；预览截断给出「仅显示前 4,000 字符（共 N 字符）」。
    const filesProps = { activeSession: session, workspaceFiles: [], selectedPaths: [], filesError: null, filesLoading: false, previewError: null, onToggleFile: () => {}, onPreviewFile: () => {}, onRefreshFiles: () => {}, onReveal: () => {}, revealReady: false, fileFilter: 'all', onFileFilterChange: () => {}, exportFeedback: null, revealFeedback: null, onExportMarkdown: () => {}, injectedFiles: 0, injectedChars: 0 };
    tree = render(InspectorModule.FilesContent, { ...filesProps,
      filePreview: { path: 'assets/logo.bin', content: '', size: 209, binary: true, truncated: false, totalChars: 209 } });
    assert.equal(byTestId(tree, 'wb-file-preview-binary').length, 1, 'WB-07：二进制文件必须显示「二进制文件，无法预览」');
    assert.equal(textOf(byTestId(tree, 'wb-file-preview-binary')[0]), T('localWb2.files.binary'), 'WB-07：二进制提示文案');
    assert.equal(textOf(byTestId(tree, 'wb-file-preview-size')[0]), T('localWb2.files.binarySize', '209 B'), 'WB-07：二进制预览必须显示文件大小'); assert.equal(walk(tree).filter((node) => node.type === 'pre').length, 0, 'WB-07：二进制预览不得渲染 <pre> 乱码');

    tree = render(InspectorModule.FilesContent, { ...filesProps,
      filePreview: { path: 'src/long.ts', content: 'a'.repeat(4000), size: 4101, binary: false, truncated: true, totalChars: 4101 } });
    assert.equal(textOf(byTestId(tree, 'wb-file-preview-truncated')[0]), T('localWb2.files.previewTruncated', '4,101'), 'WB-09：预览截断必须显示总数（千分位）'); assert.equal(walk(tree).filter((node) => node.type === 'pre').length, 1, '文本文件仍渲染 <pre> 正文');

    // R386 WB-10/EN-11：用量千分位 + 汇总；有步骤无 usage 与无步骤文案区分。
    const usageSession = { ...session, steps: [
      { seq: 1, kind: 'user', summary: '开始', timestamp: '2026-12-13T00:00:00.000Z' },
      { seq: 2, kind: 'assistant', summary: '调用模型', timestamp: '2026-12-13T00:00:01.000Z', usage: { promptTokens: 32000, completionTokens: 48000, totalTokens: 80000, costUsd: 0.0123 } },
      { seq: 3, kind: 'tool', summary: '写文件', timestamp: '2026-12-13T00:00:02.000Z' } ] };
    tree = InspectorModule.OverviewContent({ activeSession: usageSession, selectedProvider: null, relayReady: false, onOpenConfig: () => {} });
    assert.equal(textOf(byTestId(tree, 'wb-usage-summary')[0]), T('ctx.usage.summary', '32,000', '48,000', '80,000'), 'WB-10：汇总 token 必须千分位'); assert.match(textOf(byTestId(tree, 'wb-usage-row')[0]), /32,000/, 'WB-10：单步 token 必须千分位');

    const noUsageSession = { ...session, steps: session.steps.slice(0, 3) };
    tree = InspectorModule.OverviewContent({ activeSession: noUsageSession, selectedProvider: null, relayReady: false, onOpenConfig: () => {} });
    assert.equal(textOf(byTestId(tree, 'wb-usage-empty')[0]), T('ctx.usage.noUsage'), 'EN-11：有步骤无 usage → 此步骤未记录用量');
    tree = InspectorModule.OverviewContent({ activeSession: { ...session, steps: [] }, selectedProvider: null, relayReady: false, onOpenConfig: () => {} });
    assert.equal(textOf(byTestId(tree, 'wb-usage-empty')[0]), T('ctx.usage.empty'), 'EN-11：无步骤文案保持「暂无步骤」');

    // R386 WB-07：二进制 diff 走提示分支，不渲染控制字符。
    const stepRowParts = loadTsModule(resolve(here, 'components', 'step-row-parts.tsx'), {
      react, '../../ui': createUiStub(createElement), 'lucide-react': createLucideStub(createElement), '../texts': { lt: T },
      '../message-render-texts': messageRenderTexts, '../texts-step-row': textsStepRow,
    });
    const sharedStepRow = loadTsModule(resolve(here, 'components', 'shared-step-row.tsx'), { react, '../../ui': createUiStub(createElement), '../view-model': vm,
      '../api': { copyConclusionText: async () => ({ ok: true }), hasClipboardBridge: () => false },
      '../texts': { lt: T },
      './CodePreviewPane': {
        CodePreviewPane: function CodePreviewPane(p) {
          const cp = loadTsModule(resolve(here, 'components/CodePreviewPane.tsx'), {
            react: { ...react, useMemo: (fn) => fn(), useRef: (v) => ({ current: v }) },
            'lucide-react': createLucideStub(createElement),
            '../../ui': createUiStub(createElement),
            '../texts': { lt: T },
            './MarkdownProse': { copyTextToClipboard: async () => true },
            './shared': { formatFileSize: (size) => `${size} B` },
            './CodePreviewFullscreen': { CodePreviewFullscreen: () => null },
            '../code-preview-texts': { tCodePreview: T },
            '../api': {
              hasOpenWorkspaceFileExternalBridge: () => false,
              openWorkspaceFileExternal: async () => ({ ok: false, error: 'open_external_bridge_unavailable' }),
            },
            '../open-external-texts': { tOpenExternal: (key) => key, openExternalErrorText: (code) => String(code ?? '') },
          });
          return cp.CodePreviewPane(p);
        },
      },
      './DiffPreviewPane': { DiffPreviewPane: () => null },
      './GitStatusPane': { GitStatusPane: () => null },
      './WorkspaceFileTreeView': { WorkspaceFileTreeView: () => null }, '../texts-result': { tResult: T },
      '../texts-context': { tCtx: T, ctxNumber: ctxNumberStub, ctxCost: String }, './step-row-parts': stepRowParts,
      '../texts-step-row': textsStepRow, './step-row-human': stepRowHuman });
    const sharedRewind = loadTsModule(resolve(here, 'components', 'shared-rewind.tsx'), { react, '../../ui': createUiStub(createElement), '../view-model': vm,
      '../texts-revert': { callRevertFile: async () => ({ ok: true }), hasRevertBridge: () => false, revertErrorText: String, rewindFailureText: String, tRevert: T } });
    const sharedMod = loadTsModule(resolve(here, 'components/shared.tsx'), { react, '../../ui': createUiStub(createElement),
      '../../i18n': { createCfgTexts: () => T, resolveRendererLocale: () => 'zh' }, '../view-model': vm,
      '../api': { copyConclusionText: async () => ({ ok: true }), hasClipboardBridge: () => false },
      '../texts': { lt: T },
      './CodePreviewPane': {
        CodePreviewPane: function CodePreviewPane(p) {
          const cp = loadTsModule(resolve(here, 'components/CodePreviewPane.tsx'), {
            react: { ...react, useMemo: (fn) => fn(), useRef: (v) => ({ current: v }) },
            'lucide-react': createLucideStub(createElement),
            '../../ui': createUiStub(createElement),
            '../texts': { lt: T },
            './MarkdownProse': { copyTextToClipboard: async () => true },
            './shared': { formatFileSize: (size) => `${size} B` },
            './CodePreviewFullscreen': { CodePreviewFullscreen: () => null },
            '../code-preview-texts': { tCodePreview: T },
            '../api': {
              hasOpenWorkspaceFileExternalBridge: () => false,
              openWorkspaceFileExternal: async () => ({ ok: false, error: 'open_external_bridge_unavailable' }),
            },
            '../open-external-texts': { tOpenExternal: (key) => key, openExternalErrorText: (code) => String(code ?? '') },
          });
          return cp.CodePreviewPane(p);
        },
      },
      './DiffPreviewPane': { DiffPreviewPane: () => null },
      './GitStatusPane': { GitStatusPane: () => null },
      './WorkspaceFileTreeView': { WorkspaceFileTreeView: () => null }, '../texts-result': { tResult: T },
      '../texts-context': { tCtx: T, ctxNumber: ctxNumberStub, ctxCost: String },
      '../texts-revert': { callRevertFile: async () => ({ ok: true }), hasRevertBridge: () => false, revertErrorText: String, rewindFailureText: String, tRevert: T },
      './ApprovalScopeControl': loadTsModule(resolve(here, 'components', 'ApprovalScopeControl.tsx'), {
        react, '../../ui': createUiStub(react.createElement), '../texts': { lt: T },
      }),
      './shared-step-row': sharedStepRow,
      './shared-rewind': sharedRewind });
    assert.equal(sharedMod.looksBinaryText('\u0000abc'), true, 'WB-07：含 NUL 判二进制'); assert.equal(sharedMod.looksBinaryText('x'.repeat(90) + '\uFFFD'.repeat(10)), true, 'WB-07：≥10% U+FFFD 判二进制');
    assert.equal(sharedMod.looksBinaryText('x'.repeat(91) + '\uFFFD'.repeat(9)), false, 'WB-07：<10% U+FFFD 仍是文本'); assert.equal(sharedMod.looksBinaryText('ok\n\ttext'), false, 'WB-07：换行/Tab 不算控制字符');
    assert.deepEqual(sharedMod.clipPreviewText('a'.repeat(4101), 4000),
      { content: 'a'.repeat(4000), truncated: true, totalChars: 4101 }, 'WB-09：预览按 4,000 码点截断并记录总数');
    assert.equal(sharedMod.formatFileSize(209), '209 B', 'WB-07：文件大小格式');
    const binaryDiffTree = sharedMod.StepRow({ step: { seq: 9, kind: 'tool', summary: '写入 assets/logo.bin', timestamp: '2026-12-13T00:00:00.000Z', toolPart: { tool: 'edit', status: 'ok', change: { path: 'assets/logo.bin', before: '\u0000' + '\uFFFD'.repeat(200), after: '' } } }, texts: T, sessionId: 's-exec' });
    assert.equal(byTestId(binaryDiffTree, 'diff-binary').length, 1, 'WB-07：二进制 diff 必须显示提示'); assert.equal(walk(binaryDiffTree).some((node) => node.type === 'pre' && /[\u0000\uFFFD]/.test(textOf(node))), false, 'WB-07：二进制 diff 不得渲染控制字符');

    // R29：plan/思考折叠行标题走 zh/en 成对 i18n，不硬编码中文；保留既有可折叠结构。
    slots = []; cursor = 0;
    const planRowNode = sharedStepRow.StepRow({ step: { seq: 10, kind: 'plan', summary: '长'.repeat(80), detail: '计划正文', timestamp: '2026-12-13T00:00:00.000Z' }, texts: T, sessionId: 's-exec' });
    const planRowTree = typeof planRowNode.component === 'function' ? planRowNode.component(planRowNode.props) : planRowNode;
    assert.ok(textOf(planRowTree).includes('localWb2.tool.thinking'), 'R29：plan 行超长摘要标题走 i18n key');
    assert.equal(walk(planRowTree).some((node) => node.type === 'summary'), true, 'R29：plan 行保留可折叠 summary');
    const stepRowSrc = readFileSync(resolve(here, 'components', 'shared-step-row.tsx'), 'utf8');
    assert.ok(!stepRowSrc.includes('思考过程'), 'R29：shared-step-row 不再硬编码中文「思考过程」');
    assert.ok(stepRowSrc.includes("lt('localWb2.tool.thinking')"), 'R29：shared-step-row plan 标题走 localWb2.tool.thinking');

    // W3 步骤行人话化：折叠行只说做了什么/成没成，路径/命令/token/耗时进展开详情。
    slots = []; cursor = 0;
    const humanRow = sharedStepRow.StepRow({ step: { seq: 11, kind: 'tool', summary: 'edit_file src/deep/report.ts', timestamp: '2026-12-13T00:00:00.000Z', toolName: 'edit_file', durationMs: 8200, usage: { totalTokens: 12345 }, toolPart: { tool: 'edit_file', status: 'ok', input: 'src/deep/report.ts', output: 'ok', change: { path: 'src/deep/report.ts', before: 'a', after: 'a\nb' } } }, texts: T, sessionId: 's-exec' });
    const humanTree = typeof humanRow.component === 'function' ? humanRow.component(humanRow.props) : humanRow;
    const summaryNode = walk(humanTree).find((node) => node.type === 'summary');
    assert.equal(textOf(byTestId(humanTree, 'step-row-title')[0]), '修改 report.ts', 'W3：工具名+路径收成人话标题（只留文件名）');
    assert.equal(textOf(byTestId(humanTree, 'step-row-status')[0]), '已完成', 'W3：成功状态用人话');
    assert.ok(!textOf(summaryNode).includes('src/deep') && !textOf(summaryNode).includes('edit_file')
      && !textOf(summaryNode).includes('tok') && !textOf(summaryNode).includes('8.2s'),
    'W3：折叠行不暴露完整路径/工具名/token/耗时');
    const metaText = textOf(byTestId(humanTree, 'step-row-meta')[0]);
    assert.ok(metaText.includes('技术详情') && metaText.includes('edit_file') && metaText.includes('src/deep/report.ts')
      && metaText.includes('8.2s') && metaText.includes('12,345 tok') && metaText.includes('+1'),
    'W3：开发者字段降到展开详情的技术详情层');
    assert.equal(stepRowHuman.humanStepTitle({ seq: 1, kind: 'tool', summary: 'run_command npm test -- --watch', timestamp: '', toolName: 'run_command', toolPart: { tool: 'run_command', status: 'running' } }), '运行命令', 'W3：命令不进折叠行标题');
    assert.equal(stepRowHuman.stepHumanStatus({ seq: 2, kind: 'tool', summary: '已取消', timestamp: '', toolPart: { tool: 'x', status: 'error', output: 'cancelled by user' } }), 'cancelled', 'W3：取消与失败区分');
    assert.equal(stepRowHuman.stepGroupSummary([
      { seq: 1, kind: 'tool', summary: 'a', timestamp: '2026-12-13T00:00:00.000Z', durationMs: 3000, toolPart: { tool: 'a', status: 'ok' } },
      { seq: 2, kind: 'tool', summary: 'b', timestamp: '2026-12-13T00:00:03.000Z', durationMs: 5000, toolPart: { tool: 'b', status: 'ok' } },
      { seq: 3, kind: 'tool', summary: 'c', timestamp: '2026-12-13T00:00:08.000Z', toolPart: { tool: 'c', status: 'ok' } },
    ]).text, '已完成 3 步 · 用时约 8 秒', 'W3：一组收成一条人话摘要');
    assert.equal(stepRowHuman.stepGroupSummary([
      { seq: 1, kind: 'tool', summary: 'a', timestamp: '', toolPart: { tool: 'a', status: 'error', output: 'boom' } },
      { seq: 2, kind: 'tool', summary: 'b', timestamp: '', toolPart: { tool: 'b', status: 'ok' } },
    ]).text, '有 1 步没成功 · 共 2 步', 'W3：失败组摘要用人话');
    const groupRow = sharedStepRow.StepGroupRow({ steps: [
      { seq: 1, kind: 'tool', summary: '读取 src/a.ts', timestamp: '', toolPart: { tool: 'read', status: 'ok' } },
      { seq: 2, kind: 'tool', summary: '读取 src/b.ts', timestamp: '', toolPart: { tool: 'read', status: 'running' } },
    ], texts: T, sessionId: 's-exec' });
    const groupTree = typeof groupRow.component === 'function' ? groupRow.component(groupRow.props) : groupRow;
    assert.equal(textOf(byTestId(groupTree, 'step-group-summary')[0]), '正在进行 · 已完成 1/2 步', 'W3：运行中组摘要克制一行');

    // W4：shared 门面转出同一 StepGroupRow；受控 open 折叠不挂载列表、展开保留定位，
    // 点击只回调 onToggle（开合由调用方缓存翻转）；非受控点击内部翻转。
    assert.equal(sharedMod.StepGroupRow, sharedStepRow.StepGroupRow, 'W4：shared 转出 StepGroupRow 同源');
    const groupSteps = [
      { seq: 1, kind: 'tool', summary: '读取 src/a.ts', stepId: 'ga', timestamp: '', toolPart: { tool: 'read', status: 'ok' } },
      { seq: 2, kind: 'tool', summary: '读取 src/b.ts', stepId: 'gb', timestamp: '', toolPart: { tool: 'read', status: 'ok' } },
    ];
    let groupToggles = 0;
    slots = []; cursor = 0;
    const closedGroup = sharedStepRow.StepGroupRow({ steps: groupSteps, texts: T, sessionId: 's-exec',
      open: false, onToggle: () => { groupToggles += 1; },
      headerTestId: 'wb-turn-activity-toggle', listId: 'act-1-list', listTestId: 'wb-turn-activity-list',
      stepWrapperClassName: 'wb-turn-activity-step', elapsedMs: 8000, failedCount: 0, cancelledCount: 0 });
    assert.equal(textOf(byTestId(closedGroup, 'step-group-summary')[0]), '已完成 2 步 · 用时约 8 秒', 'W4：组耗时用调用方口径（unit.latencyMs）');
    assert.equal(byTestId(closedGroup, 'wb-turn-activity-list').length, 0, 'W4：受控折叠不挂载列表');
    byTestId(closedGroup, 'wb-turn-activity-toggle')[0].props.onClick({ preventDefault() {}, stopPropagation() {} });
    assert.equal(groupToggles, 1, 'W4：受控点击只回调 onToggle');
    slots = []; cursor = 0;
    const openGroup = sharedStepRow.StepGroupRow({ steps: groupSteps, texts: T, sessionId: 's-exec',
      open: true, headerTestId: 'wb-turn-activity-toggle', listId: 'act-1-list', listTestId: 'wb-turn-activity-list',
      stepWrapperClassName: 'wb-turn-activity-step',
      actionsForStep: (step) => createElement('span', { 'data-testid': `act-${step.stepId}` }) });
    assert.equal(byTestId(openGroup, 'wb-turn-activity-list')[0].props.id, 'act-1-list', 'W4：展开列表 id 保留');
    assert.deepEqual(walk(openGroup).filter((node) => String(node.props?.className || '').includes('wb-turn-activity-step'))
      .map((node) => node.props['data-step-id']), ['ga', 'gb'], 'W4：展开步骤 data-step-id 定位保留');
    assert.deepEqual(walk(openGroup).filter((node) => node.type === 'StepRow')
      .map((node) => node.props.actions?.props?.['data-testid']), ['act-ga', 'act-gb'], 'W4：actionsForStep 逐歩挂载（回滚菜单入口）');

    // R386 WB-11：去确认交棒标记存在；无审批时 LocalWorkbench 退回「会话详情」。
    const inspectorSrc = readFileSync(resolve(here, 'components/SessionInspector.tsx'), 'utf8');
    assert.ok(inspectorSrc.includes('skipReturnFocusRef.current = true'), 'WB-11：去确认必须先置跳过焦点归还标记');
    const workbenchSrc = readFileSync(resolve(here, '..', 'pages', 'LocalWorkbench.tsx'), 'utf8');
    assert.ok(workbenchSrc.includes("focusApprovalsInDock") && workbenchSrc.includes('wb-inspector-toggle'), 'WB-11：无审批时必须退回「会话详情」入口');

    // R386 文案：texts-context 真执行（ctxNumber 千分位 + 中英成对）。
    const ctxTexts = loadTsModule(resolve(here, 'texts-context.ts'), { '../i18n': { getRendererLocale: () => 'zh' } });
    assert.equal(ctxTexts.ctxNumber(32000), '32,000', 'WB-10：ctxNumber 32000 → 32,000'); assert.equal(ctxTexts.ctxNumber(48000), '48,000', 'WB-10：ctxNumber 48000 → 48,000');
    assert.equal(ctxTexts.ctxNumber(undefined), '—', 'WB-10：缺字段保持 —'); assert.equal(ctxTexts.tCtx('ctx.usage.noUsage'), '此步骤未记录用量', 'EN-11：中文无用量文案');
  }

  console.log('R385/R17 Inspector IA 自检: 6 Tab / 执行 StepRow / 产物聚合与定位 / 键盘循环 断言通过');
}
