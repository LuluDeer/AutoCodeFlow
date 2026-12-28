/**
 * D22 上下文配额提示条自检：真执行 helper / 文案表 / 组件，并断言 ConversationPane 接线位置。
 * 不跑真浏览器；DOM 由最小 React 替身驱动，覆盖阈值边界、非法输入、zh/en、aria 与本地 dismiss。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;

function loadTsModule(file, deps = {}) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`quota-banner selftest: ${file} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

// 最小 React 替身：useState 跨同实例 re-render 保留、fresh=true 才重置（模拟新挂载）。
let state = [];
let cursor = 0;
function createElement(type, props, ...children) {
  return {
    type: typeof type === 'string' ? type : (type.name || String(type)),
    props: props || {},
    children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
  };
}
const react = {
  __esModule: true,
  createElement,
  Fragment: Symbol('quota-banner.Fragment'),
  useState(init) {
    const i = cursor++;
    if (!(i in state)) state[i] = typeof init === 'function' ? init() : init;
    return [state[i], (value) => { state[i] = typeof value === 'function' ? value(state[i]) : value; }];
  },
};
react.default = react;
function render(Comp, props, fresh = true) {
  if (fresh) state = [];
  cursor = 0;
  return Comp(props);
}

const flatten = (node) => {
  if (node === null || node === undefined || typeof node === 'boolean') return [];
  if (Array.isArray(node)) return node.flatMap(flatten);
  if (typeof node === 'object' && 'children' in node) return [node, ...node.children.flatMap(flatten)];
  return typeof node === 'string' || typeof node === 'number' ? [node] : [];
};
const byTestId = (tree, id) => flatten(tree).filter((node) => node?.props?.['data-testid'] === id);
const textOf = (node) => flatten(node).filter((child) => typeof child === 'string').join('');

// ── ① helper：阈值边界、超限、danger 优先 ────────────────────────────────
const helper = loadTsModule(resolve(here, 'quota-banner.ts'));
const { quotaBannerOf, compactQuotaTokens } = helper;
const viewAt = (used, limit) => quotaBannerOf({ usageTotal: used, contextWindow: limit });

let view = viewAt(79, 100);
assert.equal(view.visible, false, 'D22：0.79 不显示');
assert.equal(view.tone, 'warning', 'D22：不可见时 tone 为合法哨兵');
assert.ok(Math.abs(view.ratio - 0.79) < 1e-9, 'D22：ratio 为真实 used/limit');

view = viewAt(80, 100);
assert.equal(view.visible, true, 'D22：0.8 边界显示');
assert.equal(view.tone, 'warning', 'D22：0.8 为 warning');
assert.deepEqual([view.used, view.limit], [80, 100], 'D22：回传真实 used/limit');

view = viewAt(94.9, 100);
assert.equal(view.visible, true, 'D22：0.949 仍为 warning 区间');
assert.equal(view.tone, 'warning', 'D22：0.949 tone=warning');

view = viewAt(95, 100);
assert.equal(view.tone, 'danger', 'D22：0.95 边界 danger');
assert.equal(viewAt(96, 100).tone, 'danger', 'D22：0.96 danger 优先于 warning');
assert.equal(viewAt(120, 100).tone, 'danger', 'D22：超限（>1）danger 且不伪造截断');
assert.equal(viewAt(120, 100).visible, true, 'D22：超限仍显示');
assert.equal(viewAt(0, 100).visible, false, 'D22：0 用量不显示');

// ── ② 未知 / 负数 / 非法 contextWindow 一律不显示 ───────────────────────
const invalid = [
  { usageTotal: null, contextWindow: 100 },
  { usageTotal: undefined, contextWindow: 100 },
  { usageTotal: Number.NaN, contextWindow: 100 },
  { usageTotal: Number.POSITIVE_INFINITY, contextWindow: 100 },
  { usageTotal: -1, contextWindow: 100 },
  { usageTotal: '80', contextWindow: 100 },
  { usageTotal: 80, contextWindow: null },
  { usageTotal: 80, contextWindow: undefined },
  { usageTotal: 80, contextWindow: 0 },
  { usageTotal: 80, contextWindow: -100 },
  { usageTotal: 80, contextWindow: Number.NaN },
  { usageTotal: 80, contextWindow: Number.POSITIVE_INFINITY },
  { usageTotal: 80, contextWindow: '100' },
];
for (const input of invalid) {
  assert.deepEqual(quotaBannerOf(input), { visible: false, tone: 'warning', ratio: 0, used: 0, limit: 0 }, `D22：非法输入不显示 ${JSON.stringify(input)}`);
}
assert.equal(compactQuotaTokens(16400), '16.4k', 'D22：紧凑 token 16.4k');
assert.equal(compactQuotaTokens(20000), '20k', 'D22：紧凑 token 20k');
assert.equal(compactQuotaTokens(999), '999', 'D22：千以内原样');
assert.equal(compactQuotaTokens(Number.NaN), '—', 'D22：非有限数不伪造数字');

// ── ③ 文案 zh/en 成对、只含百分比与真实 token ───────────────────────────
let locale = 'zh';
const texts = loadTsModule(resolve(here, 'quota-banner-texts.ts'), {
  '../i18n': { getRendererLocale: () => locale },
});
assert.deepEqual(
  Object.keys(texts.QUOTA_BANNER_TEXTS_ZH).sort(),
  Object.keys(texts.QUOTA_BANNER_TEXTS_EN).sort(),
  'D22：zh/en 键集合一致',
);
assert.equal(texts.quotaBannerT('quotaBanner.label'), '上下文用量', 'D22：zh 提示标签');
assert.equal(texts.quotaBannerT('quotaBanner.aria'), '上下文配额提示', 'D22：zh aria');
assert.equal(texts.quotaBannerT('quotaBanner.usage', 82, '16.4k', '20k'), '82% · 16.4k / 20k', 'D22：zh 百分比与紧凑 token');
locale = 'en';
assert.equal(texts.quotaBannerT('quotaBanner.label'), 'Context usage', 'D22：en 提示标签');
assert.equal(texts.quotaBannerT('quotaBanner.aria'), 'Context quota notice', 'D22：en aria');
assert.equal(texts.quotaBannerT('quotaBanner.usage', 82, '16.4k', '20k'), '82% · 16.4k / 20k', 'D22：en 百分比与紧凑 token');
const allText = JSON.stringify(texts.QUOTA_BANNER_TEXTS_ZH) + JSON.stringify(texts.QUOTA_BANNER_TEXTS_EN);
assert.doesNotMatch(allText, /预算|轮次|成本|budget|iteration|cost/i, 'D22：文案不得伪造 budget/iteration/成本');

// ── ④ 组件渲染 / 不渲染 / aria / 本地 dismiss ───────────────────────────
const Banner = loadTsModule(resolve(here, 'components/QuotaBanner.tsx'), {
  react,
  '../quota-banner': helper,
  '../quota-banner-texts': texts,
}).default;

locale = 'zh';
let tree = render(Banner, { usageTotal: 16400, contextWindow: 20000 });
assert.equal(byTestId(tree, 'wb-quota-banner').length, 1, 'D22：可见时渲染提示条');
const banner = byTestId(tree, 'wb-quota-banner')[0];
assert.equal(banner.props.role, 'status', 'D22：role=status');
assert.equal(banner.props['aria-label'], '上下文配额提示', 'D22：aria-label 走 zh 文案');
assert.equal(textOf(byTestId(tree, 'wb-quota-banner-label')[0]), '上下文用量', 'D22：hint testid');
assert.equal(textOf(byTestId(tree, 'wb-quota-banner-text')[0]), '82% · 16.4k / 20k', 'D22：真实数值文案');
assert.equal(byTestId(tree, 'wb-quota-banner-dismiss').length, 0, 'D22：默认不带关闭按钮');
assert.match(banner.props.className, /warning/, 'D22：warning tone 着色');

tree = render(Banner, { usageTotal: 19000, contextWindow: 20000 });
assert.match(byTestId(tree, 'wb-quota-banner')[0].props.className, /danger/, 'D22：danger tone 着色');

assert.equal(render(Banner, { usageTotal: 79, contextWindow: 100 }), null, 'D22：低于阈值整块不渲染');
assert.equal(render(Banner, { usageTotal: 80 }), null, 'D22：未知窗口整块不渲染');
assert.equal(render(Banner, { usageTotal: -1, contextWindow: 100 }), null, 'D22：负数整块不渲染');

const dismissProps = { usageTotal: 16400, contextWindow: 20000, dismissible: true };
tree = render(Banner, dismissProps);
const dismiss = byTestId(tree, 'wb-quota-banner-dismiss')[0];
assert.ok(dismiss, 'D22：可选关闭按钮 testid');
assert.equal(dismiss.props['aria-label'], '本次会话内关闭提示', 'D22：关闭按钮 aria');
dismiss.props.onClick();
assert.equal(render(Banner, dismissProps, false), null, 'D22：本地 dismiss 后本次挂载不再渲染');
assert.equal(byTestId(render(Banner, dismissProps), 'wb-quota-banner').length, 1, 'D22：新挂载重新出现（不持久化）');

// ── ⑤ ConversationPane 接线（W2）：配额为流内行内轻提示，阈值触发不变 ─────
const paneSrc = readFileSync(resolve(here, 'components', 'ConversationPane.tsx'), 'utf8');
assert.match(paneSrc, /import QuotaBanner from '\.\/QuotaBanner';/, 'D22：ConversationPane 静态注入组件');
const scrollMark = paneSrc.indexOf('className="wb-conversation-scroll');
const flowMark = paneSrc.indexOf('<ConversationFlowLine');
const bannerMark = paneSrc.indexOf('<QuotaBanner usageTotal={usageTotal} contextWindow={contextWindow} />');
const worksMark = paneSrc.indexOf('<BackgroundWorksPanel');
assert.ok(scrollMark > 0 && flowMark > scrollMark, 'W2：流内行位于滚动区内，不再叠顶部横幅');
assert.ok(bannerMark > flowMark, 'W2：配额轻提示在流内行内（inlineEntries）');
assert.ok(worksMark > bannerMark, 'W2：后台面板在展开区，与配额共存于流内');
assert.ok(!paneSrc.includes('wb-conversation-status-strip'), 'W2：顶部状态条已移除');

console.log('R13 D22 quota-banner 自检: 阈值边界/非法输入/danger 优先/zh-en/组件 aria/本地 dismiss/接线 断言通过');
