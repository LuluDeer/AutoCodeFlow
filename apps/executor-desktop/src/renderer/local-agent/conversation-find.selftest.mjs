/**
 * D12 对话内查找自检（无 DOM 依赖）。
 * 覆盖：空 query 无命中 / 多片段顺序与 key 稳定 / 大小写与中文 / prev-next 回环 /
 *       文案 zh-en / ConversationPane 与 MarkdownProse 组件源码接线 /
 *       R29 assistant 结论（receipt）分支 FindScope 包裹与 mark 渲染。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;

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
    throw new Error(`conversation-find selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const messageRenderTexts = loadTs(resolve(here, 'message-render-texts.ts'), {
  '../i18n': { getRendererLocale: () => 'zh' },
});

const find = loadTs(resolve(here, 'conversation-find.ts'));
const turnUnits = loadTs(resolve(here, 'conversation', 'turn-units.ts'));

const { findConversationMatches, conversationFindSegments, cycleConversationFindIndex } = find;

const steps = [
  { seq: 1, kind: 'user', summary: '请检查 Alpha 文件', timestamp: '2026-12-19T10:00:00.000Z' },
  { seq: 2, kind: 'assistant', summary: '我会先读 **Alpha** 文件', timestamp: '2026-12-19T10:00:01.000Z' },
  { seq: 3, kind: 'tool', summary: '读取 Alpha 文件', timestamp: '2026-12-19T10:00:01.500Z' },
  { seq: 4, kind: 'user', summary: '再次确认 alpha', timestamp: '2026-12-19T10:00:02.000Z' },
  { seq: 5, kind: 'assistant', summary: '已完成 ALPHA 检查', timestamp: '2026-12-19T10:00:03.000Z' },
];
const approvals = [
  {
    key: 'a1',
    title: 'Alpha 审批',
    detail: '允许读取 Alpha 文件',
    reason: '需要 Alpha',
    createdAt: '2026-12-19T10:00:00.500Z',
    status: 'pending',
  },
];
const groups = turnUnits.conversationTurnGroups(steps, approvals);
const before = JSON.stringify(groups);

// ① 空 query / trim 后空 query：无命中。
for (const query of ['', '   ', '\t\n', null, undefined]) {
  assert.deepEqual(findConversationMatches(groups, query), [], `空 query ${JSON.stringify(query)} 必须无命中`);
}
assert.equal(findConversationMatches(groups, 'no-such-term-xyz').length, 0, '无子串无命中');

// ② 投影：多片段有序，且来自用户问题、助手正文、步骤摘要、审批标题/详情。
const segments = conversationFindSegments(groups);
assert.deepEqual(
  segments.map((s) => s.kind),
  ['question', 'assistant', 'step', 'approval-title', 'approval-detail', 'approval-reason', 'question', 'assistant'],
  '片段投影覆盖四类来源并按阅读顺序',
);
assert.deepEqual(segments.map((s) => s.turnIndex), [0, 0, 0, 0, 0, 0, 1, 1], 'turnIndex 与 group.index 一致');
assert.equal(segments[0].text, '请检查 Alpha 文件');
assert.equal(segments[1].text, '我会先读 **Alpha** 文件');
assert.equal(segments[2].text, '读取 Alpha 文件');
assert.equal(segments[3].text, 'Alpha 审批');
assert.equal(segments[4].text, '允许读取 Alpha 文件');
assert.equal(segments[5].text, '需要 Alpha');
assert.equal(new Set(segments.map((s) => s.key)).size, segments.length, '片段 key 唯一');

const lower = findConversationMatches(groups, 'alpha');
assert.equal(lower.length, 8, 'alpha 的 8 次命中都投影出来');
assert.ok(lower.every((m) => m.text.slice(m.start, m.end).toLowerCase() === 'alpha'), 'start/end 指向原文片段');
assert.deepEqual(lower.map((m) => m.turnIndex), [0, 0, 0, 0, 0, 0, 1, 1], '命中也按 turn 顺序');
assert.deepEqual(
  lower.map((m) => m.text),
  [segments[0].text, segments[1].text, segments[2].text, segments[3].text, segments[4].text, segments[5].text, segments[6].text, segments[7].text],
  '命中顺序 = 片段投影顺序',
);
assert.equal(new Set(lower.map((m) => m.key)).size, lower.length, 'match key 唯一');

// key 稳定：同输入两次结果逐字段一致（不依赖调用序号/随机数/对象地址）。
const again = findConversationMatches(groups, 'alpha');
assert.deepEqual(again, lower, '同输入重复调用，key 与顺序稳定');
assert.equal(JSON.stringify(groups), before, 'helper 不修改输入');
assert.deepEqual(findConversationMatches(turnUnits.conversationTurnGroups(steps, approvals), 'alpha'), lower, '重建同形输入 key 仍一致');

// ③ 大小写与中文子串；query 先 trim；同片段内不重叠。
assert.deepEqual(findConversationMatches(groups, 'ALPHA'), lower, '大小写不敏感，命中位置一致');
assert.deepEqual(findConversationMatches(groups, '  alpha  '), lower, '首尾空白被 trim');
const zh = findConversationMatches(groups, '检查');
assert.equal(zh.length, 2, '中文子串命中');
assert.deepEqual(zh.map((m) => m.turnIndex), [0, 1]);
assert.equal(findConversationMatches(groups, '审批').length, 1, '中文审批标题命中');
const one = { key: 'tiny', index: 0, units: [{ kind: 'message', step: { seq: 1, kind: 'user', summary: 'aaaa', timestamp: '' } }], approvals: [] };
assert.deepEqual(findConversationMatches([one], 'aa').map((m) => [m.start, m.end]), [[0, 2], [2, 4]], '同片段不重叠、从左到右');

// ④ prev/next 回环。
assert.equal(cycleConversationFindIndex(0, -1, 3), 2, '第一项上一条回到最后一项');
assert.equal(cycleConversationFindIndex(2, 1, 3), 0, '最后一项下一条回到第一项');
assert.equal(cycleConversationFindIndex(0, 1, 1), 0, '单项回环仍为 0');
assert.equal(cycleConversationFindIndex(4, 1, 3), 2, '越界索引也可归一');
assert.equal(cycleConversationFindIndex(0, 1, 0), -1, '无命中返回 -1');

// ⑤ 文案 zh/en 成对（同 getRendererLocale 机制）。
{
  let locale = 'zh';
  const texts = loadTs(resolve(here, 'conversation-find-texts.ts'), {
    '../i18n': { getRendererLocale: () => locale },
  });
  const zhKeys = Object.keys(texts.CONVERSATION_FIND_TEXTS_ZH).sort();
  const enKeys = Object.keys(texts.CONVERSATION_FIND_TEXTS_EN).sort();
  assert.deepEqual(enKeys, zhKeys, 'zh/en 文案键成对');
  assert.equal(texts.conversationFindT('conversationFind.count', 1, 3), '1/3');
  assert.equal(texts.conversationFindT('conversationFind.noResults'), '无匹配');
  locale = 'en';
  assert.equal(texts.conversationFindT('conversationFind.noResults'), 'No matches');
  assert.equal(texts.conversationFindT('conversationFind.next'), 'Next match');
}

// ⑥ 组件源码接线断言（不依赖 DOM）：find bar / 快捷键 / mark / scrollIntoView。
{
  const pane = readFileSync(resolve(here, 'components', 'ConversationPane.tsx'), 'utf8');
  const prose = readFileSync(resolve(here, 'components', 'MarkdownProse.tsx'), 'utf8');
  for (const id of [
    'wb-conversation-find', 'wb-conversation-find-input', 'wb-conversation-find-count',
    'wb-conversation-find-prev', 'wb-conversation-find-next', 'wb-conversation-find-close',
  ]) {
    assert.ok(pane.includes(`data-testid="${id}"`), `ConversationPane 必须渲染 ${id}`);
  }
  assert.ok(prose.includes('data-testid="wb-conversation-find-hit"'), 'MarkdownProse 命中节点用 mark data-testid');
  assert.match(prose, /<mark[^>]*data-testid="wb-conversation-find-hit"/, '命中节点是 mark 元素');
  assert.ok(prose.includes('data-current='), '当前命中带 data-current');

  assert.match(pane, /event\.ctrlKey \|\| event\.metaKey/, 'pane 级 Ctrl/Cmd+F 修饰键判断');
  assert.match(pane, /key\.toLowerCase\(\) === 'f'|key === 'f'/, 'F 键判断');
  assert.ok(pane.includes('onKeyDown={handleConversationFindKeyDown}'), '快捷键绑在 pane 上，不是全局');
  assert.ok(!pane.includes('document.addEventListener'), '不得用 document 全局快捷键');
  assert.ok(!pane.includes("window.addEventListener('keydown'"), '不得用 window 全局快捷键');
  assert.ok(pane.includes('event.shiftKey'), 'Shift+Enter 走上一条');
  assert.ok(pane.includes('const input = findInputRef.current') && pane.includes('input.focus()'), '打开后聚焦搜索框');
  assert.ok(pane.includes('findReturnFocusRef'), '关闭后归焦');
  assert.ok(pane.includes('scrollIntoView'), '当前项滚动');
  assert.ok(pane.includes("block: 'center'"), 'scrollIntoView block center');
  assert.ok(pane.includes("behavior: 'instant'"), 'reduced-motion 下 instant');
  assert.ok(pane.includes('prefers-reduced-motion: reduce'), '读取 reduced-motion');
  assert.ok(pane.includes('findConversationMatches'), 'pane 消费纯 helper findConversationMatches');
  assert.ok(pane.includes('cycleConversationFindIndex'), 'prev/next 回环走纯 helper');

  const contract = pane.slice(pane.indexOf('export interface ConversationPaneProps'), pane.indexOf('export default function ConversationPane'));
  assert.ok(!/find/i.test(contract), 'ConversationPaneProps 对外契约不新增 find prop');
  assert.ok(pane.includes('data-testid="wb-turn"'), '既有 wb-turn 不得改名');
  assert.ok(pane.includes('handlePaneKeyDown'), '既有审批键盘 handler 仍在');
}

// ⑦ R29：assistant 结论（receipt）分支也套 FindScope —— 源码接线 + 真组件 mark 渲染 + 无查找旧渲染。
{
  const pane = readFileSync(resolve(here, 'components', 'ConversationPane.tsx'), 'utf8');
  const receiptStart = pane.indexOf("if (meta.displayKind === 'receipt')");
  const receiptEnd = pane.indexOf('const isUserStep', receiptStart);
  assert.ok(receiptStart >= 0 && receiptEnd > receiptStart, 'ConversationPane 仍有 receipt 分支');
  const receiptBranch = pane.slice(receiptStart, receiptEnd);
  assert.ok(receiptBranch.includes('return withFindScope(receiptNode)'), 'receipt 分支经 withFindScope 包裹，不再裸返回');
  assert.ok(
    !/return\s*\(\s*<ConversationReceiptCard/.test(receiptBranch),
    'receipt 分支不再直接 return ConversationReceiptCard',
  );
  const helperStart = pane.indexOf('const withFindScope = ');
  const helperEnd = pane.indexOf("if (meta.displayKind === 'ask')", helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart, 'ConversationPane 有统一 withFindScope helper');
  const helperSrc = pane.slice(helperStart, helperEnd);
  assert.ok(helperSrc.includes('FindScope && messageFind'), 'withFindScope 只在 FindScope 可用且有命中时包裹');
  assert.match(
    helperSrc,
    /<FindScope key=\{key\} find=\{messageFind\}>\{node\}<\/FindScope>/,
    'withFindScope 复用既有 FindScope / data-current 语义',
  );
  assert.ok(
    pane.includes('const FindScope = markdownProseFindRuntime?.MarkdownProseFindScope;'),
    'FindScope 仍来自 MarkdownProse runtime',
  );
  assert.ok(
    pane.includes('const messageFind = FindScope ? conversationFindForMessage(group.key, unitIndex) : null;'),
    'messageFind 按同一 message segment key 计算',
  );
  assert.ok(pane.indexOf('const messageFind = FindScope') < receiptStart, 'messageFind 在 receipt 分支提前 return 之前计算');
  const partsSrc = readFileSync(resolve(here, 'components', 'conversation-message-parts.tsx'), 'utf8');
  assert.match(
    partsSrc,
    /<MarkdownProse text=\{summary\} testId="wb-receipt-summary" \/>/,
    'receipt 摘要仍走 MarkdownProse（消费 FindScope context）',
  );

  // 真实组件渲染：ConversationReceiptCard → MarkdownProse → useContext(FindScope)。
  function makeReceiptHarness() {
    let slots = [];
    let cursor = 0;
    const createElement = (type, props, ...children) => ({
      type,
      props: props || {},
      children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
    });
    function createContext(defaultValue) {
      const ctx = { defaultValue, current: defaultValue };
      ctx.Provider = { $$context: ctx };
      return ctx;
    }
    const react = {
      __esModule: true,
      createElement,
      createContext,
      Fragment: Symbol.for('conversation-find-receipt.Fragment'),
      useState(init) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
        return [slots[i], (value) => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
      },
      useRef(value) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = { current: value };
        return slots[i];
      },
      useEffect() {},
      useMemo(factory) { return factory(); },
      useCallback(fn) { return fn; },
      useContext(ctx) { return ctx ? ctx.current : null; },
    };
    react.default = react;
    function renderNode(node) {
      if (Array.isArray(node)) return node.map(renderNode).flat(Infinity);
      if (node === null || node === undefined || typeof node === 'boolean') return null;
      if (typeof node === 'string' || typeof node === 'number') return node;
      if (typeof node.type === 'symbol') return (node.children || []).map(renderNode).flat(Infinity);
      if (node.type && typeof node.type === 'object' && node.type.$$context) {
        const ctx = node.type.$$context;
        const prev = ctx.current;
        ctx.current = node.props.value;
        try {
          return {
            type: 'ContextProvider',
            props: {},
            children: (node.children || []).map(renderNode).flat(Infinity),
          };
        } finally {
          ctx.current = prev;
        }
      }
      if (typeof node.type === 'function') return renderNode(node.type({ ...node.props, children: node.children }));
      return {
        type: String(node.type),
        props: node.props,
        children: (node.children || []).map(renderNode).flat(Infinity),
      };
    }
    return {
      react,
      render(node) {
        slots = [];
        cursor = 0;
        return renderNode(node);
      },
    };
  }
  const walk = (node, out = []) => {
    if (Array.isArray(node)) {
      for (const child of node) walk(child, out);
      return out;
    }
    if (node === null || node === undefined || typeof node !== 'object') return out;
    out.push(node);
    for (const child of node.children || []) walk(child, out);
    return out;
  };
  const byTestId = (tree, id) => walk(tree).filter((node) => node.props?.['data-testid'] === id);
  const textOf = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (typeof node === 'object') return textOf(node.children);
    return '';
  };

  const env = makeReceiptHarness();
  const markdownProse = loadTs(resolve(here, 'components', 'MarkdownProse.tsx'), {
    react: env.react,
    '../../ui': createUiStub(env.react.createElement),
    '../message-render-texts': messageRenderTexts,
  });
  const messageParts = loadTs(resolve(here, 'components', 'conversation-message-parts.tsx'), {
    react: env.react,
    '../../ui': createUiStub(env.react.createElement),
    '../view-model': { formatClock: (value) => String(value), decisionDeepLink: (id) => id },
    './shared': { t: (key) => key },
    '../texts': { lt: (key) => key },
    './MarkdownProse': markdownProse,
    '../message-render-texts': messageRenderTexts,
  });
  const FindScope = markdownProse.MarkdownProseFindScope;
  const receiptProps = {
    summary: '结论：needle 已确认，另有 needle 复核',
    artifacts: ['report.md'],
    detail: '详情：needle 细节',
    onDetails() {},
  };
  const renderReceipt = (findOptions, withScope = true) => {
    const card = env.react.createElement(messageParts.ConversationReceiptCard, receiptProps);
    return env.render(withScope && findOptions
      ? env.react.createElement(FindScope, { find: findOptions }, card)
      : card);
  };

  let tree = renderReceipt({ query: 'needle', activeIndex: 0 });
  let marks = byTestId(tree, 'wb-conversation-find-hit');
  assert.equal(marks.length, 2, 'receipt 摘要 2 处命中 → 2 个 mark');
  assert.deepEqual(marks.map((m) => textOf(m)), ['needle', 'needle'], 'mark 文本为命中子串');
  assert.equal(marks.filter((m) => m.props['data-current'] === 'true').length, 1, '仅当前命中带 data-current');
  assert.equal(marks[0].props['data-current'], 'true', 'activeIndex=0 时第一个 mark 为当前');
  assert.equal(byTestId(tree, 'wb-msg-receipt').length, 1, 'receipt 卡只渲染一次（不重复）');
  assert.equal(byTestId(tree, 'wb-receipt-summary').length, 1, 'receipt 摘要只渲染一次');
  assert.ok(textOf(byTestId(tree, 'wb-receipt-summary')[0]).includes('结论：needle 已确认'), '结论正文保留');
  assert.equal(byTestId(tree, 'wb-receipt-details').length, 1, '详情入口保留');
  assert.ok(walk(tree).some((node) => textOf(node).includes('report.md')), '产物清单保留');
  assert.ok(walk(tree).some((node) => node.props?.title === '复制消息'), '复制入口保留');

  tree = renderReceipt({ query: 'needle', activeIndex: 1 });
  marks = byTestId(tree, 'wb-conversation-find-hit');
  assert.equal(marks.length, 2, 'activeIndex=1 仍渲染 2 个 mark');
  assert.equal(marks[1].props['data-current'], 'true', 'activeIndex=1 时第二个 mark 为当前');
  assert.equal(marks[0].props['data-current'], undefined, '非当前 mark 不带 data-current');

  tree = renderReceipt(null, false);
  assert.equal(byTestId(tree, 'wb-conversation-find-hit').length, 0, '未查找时无 mark（旧渲染）');
  assert.equal(byTestId(tree, 'wb-msg-receipt').length, 1, '未查找时旧 receipt 渲染仍在');
  assert.ok(textOf(tree).includes('结论：needle 已确认'), '未查找时摘要仍完整显示');
  tree = renderReceipt(null, true);
  assert.equal(byTestId(tree, 'wb-conversation-find-hit').length, 0, 'FindScope 无 find 时退回旧渲染');
  tree = renderReceipt({ query: '不存在的词', activeIndex: 0 });
  assert.equal(byTestId(tree, 'wb-conversation-find-hit').length, 0, '无匹配时无 mark');

  // 计数一一对应：user 文本 1 处 + assistant receipt 摘要 2 处 = 3 处；按全局 current 映射到 receipt 片段 activeIndex。
  const receiptGroups = turnUnits.conversationTurnGroups([
    { seq: 1, kind: 'user', summary: '请查 needle', timestamp: '2026-12-19T10:00:00.000Z' },
    { seq: 2, kind: 'assistant', summary: '结论：needle 已确认，另有 needle 复核', timestamp: '2026-12-19T10:00:01.000Z' },
  ], []);
  const receiptMatches = findConversationMatches(receiptGroups, 'needle');
  assert.equal(receiptMatches.length, 3, 'user 1 处 + receipt 摘要 2 处都计入计数');
  const receiptKey = find.conversationFindMessageSegmentKey(receiptGroups[0].key, 1);
  const receiptSegmentMatches = receiptMatches.filter(
    (match) => find.conversationFindSegmentKeyOfMatch(match) === receiptKey,
  );
  assert.equal(receiptSegmentMatches.length, 2, 'receipt 摘要对应 2 个匹配');
  for (const current of receiptMatches) {
    const active = receiptSegmentMatches.findIndex((match) => match.key === current.key);
    const scoped = renderReceipt({ query: 'needle', activeIndex: active });
    const scopedMarks = byTestId(scoped, 'wb-conversation-find-hit');
    assert.equal(scopedMarks.length, receiptSegmentMatches.length, 'receipt 可见 mark 数 = 该片段计数');
    assert.equal(
      scopedMarks.filter((m) => m.props['data-current'] === 'true').length,
      active >= 0 ? 1 : 0,
      '当前项跨片段切换与 data-current 一致',
    );
  }
}

console.log('conversation-find selftest: 全部通过');
