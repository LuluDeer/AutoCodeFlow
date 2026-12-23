/**
 * R11：Full View 浮动 composer 单实例自检。
 *
 * 真跑：inset 钳制/清理、floating/docked 分支、ResizeObserver 替身；
 * 源码接线：ConversationPane 只有一个 footer，Full View 传 floating，Inspector 不挂载对话。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;

/** 与仓库其它 selftest 同款加载器；依赖必须显式注入，缺一个就红。 */
function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const output = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const loaded = { exports: {} };
  new Function('exports', 'module', 'require', output)(loaded.exports, loaded, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`floating-composer selftest 出现未注入依赖 ${spec}`);
  });
  return loaded.exports;
}

function styleOf(seed = {}) {
  const store = { ...seed };
  return {
    store,
    get paddingBottom() { return store['padding-bottom']; },
    set paddingBottom(value) { store['padding-bottom'] = value; },
    removeProperty(key) { delete store[key]; },
  };
}

// ── ① 纯计算：height + 16，钳制 96~360；非法高度退回最小 inset ──────────
const effects = [];
const react = {
  __esModule: true,
  useEffect(fn) { effects.push(fn); },
};
react.default = react;
const inset = loadTsModule(resolve(here, 'conversation', 'use-elevated-composer-inset.ts'), { react });
assert.equal(inset.COMPOSER_INSET_GAP, 16, 'gap = 16px');
assert.equal(inset.COMPOSER_INSET_MIN, 96, 'min inset = 96px');
assert.equal(inset.COMPOSER_INSET_MAX, 360, 'max inset = 360px');
assert.equal(inset.elevatedComposerInsetOf(0), 96, '空高度钳制到最小 96');
assert.equal(inset.elevatedComposerInsetOf(80), 96, '80 + 16 不足 96 → 96');
assert.equal(inset.elevatedComposerInsetOf(100), 116, '100 + 16 = 116');
assert.equal(inset.elevatedComposerInsetOf(344), 360, '344 + 16 正好到上限 360');
assert.equal(inset.elevatedComposerInsetOf(900), 360, '超高 composer 钳制到 360');
assert.equal(inset.elevatedComposerInsetOf(Number.NaN), 96, '非法高度不写 NaN');

// ── ② floating：ResizeObserver 量真实高度，变化后重算，卸载清理 ──────────
{
  let height = 120;
  const style = styleOf();
  const footer = { getBoundingClientRect: () => ({ height }) };
  const scrollRef = { current: { style } };
  const footerRef = { current: footer };
  const observers = [];
  const observed = [];
  const previousObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class ResizeObserverStub {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe(target) { observed.push(target); }
    disconnect() { this.disconnected = true; }
  };
  try {
    effects.length = 0;
    inset.useElevatedComposerInset('floating', scrollRef, footerRef);
    assert.equal(effects.length, 1, 'floating 分支挂载一个 effect');
    const cleanup = effects[0]();
    assert.equal(style.paddingBottom, '136px', '初始 padding = 120 + 16');
    assert.deepEqual(observed, [footer], 'ResizeObserver 观察真实 footer');
    height = 900;
    observers[0].callback();
    assert.equal(style.paddingBottom, '360px', 'footer 变高后重算并钳制到 360');
    height = 10;
    observers[0].callback();
    assert.equal(style.paddingBottom, '96px', 'footer 变矮后重算并钳制到 96');
    cleanup();
    assert.equal(style.paddingBottom, undefined, 'cleanup 清掉 inline padding');
    assert.equal(observers[0].disconnected, true, 'cleanup 断开 observer');
  } finally {
    globalThis.ResizeObserver = previousObserver;
  }
}

// ── ③ docked / 缺省：不观测，且清掉残留 inline padding ───────────────────
{
  const style = styleOf({ 'padding-bottom': '200px' });
  const scrollRef = { current: { style } };
  const footerRef = { current: { getBoundingClientRect: () => ({ height: 120 }) } };
  const observers = [];
  const previousObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class ResizeObserverStub {
    constructor() { observers.push(this); }
    observe() {}
    disconnect() {}
  };
  try {
    for (const mode of ['docked', undefined]) {
      effects.length = 0;
      style.store['padding-bottom'] = '200px';
      inset.useElevatedComposerInset(mode, scrollRef, footerRef);
      effects[0]();
      assert.equal(style.paddingBottom, undefined, `${mode} 分支清理 inline padding`);
      assert.equal(observers.length, 0, `${mode} 不创建 ResizeObserver`);
    }
  } finally {
    globalThis.ResizeObserver = previousObserver;
  }
}

// ── ④ SSR / 测试替身：无 ResizeObserver 时不崩、不写死 padding ──────────
{
  const style = styleOf();
  const scrollRef = { current: { style } };
  const previousObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = undefined;
  try {
    effects.length = 0;
    inset.useElevatedComposerInset('floating', scrollRef, { current: null });
    effects[0]();
    assert.equal(style.paddingBottom, undefined, '缺 observer/footer 时保持无 inline padding');
  } finally {
    globalThis.ResizeObserver = previousObserver;
  }
}

// ── ⑤ 源码接线：单 composer、Full View floating、Inspector 不挂载对话 ────
{
  const paneSrc = readFileSync(resolve(here, 'components', 'ConversationPane.tsx'), 'utf8');
  assert.equal((paneSrc.match(/<footer\b/g) || []).length, 1, 'ConversationPane 只有一个 footer/composer');
  assert.match(paneSrc, /composerMode\?: ElevatedComposerMode/, 'ConversationPaneProps 暴露 composerMode');
  assert.match(paneSrc, /composerMode = 'docked'/, '缺省 docked');
  assert.match(paneSrc, /data-composer-mode=\{composerMode\}/, 'footer 带 data-composer-mode');
  assert.match(paneSrc, /data-testid=\{composerMode === 'floating' \? 'wb-composer-floating' : undefined\}/, 'floating 带专属 testid');
  assert.match(paneSrc, /absolute inset-x-0 bottom-0 z-20/, 'floating footer 绝对定位在底部');
  assert.match(paneSrc, /className="wb-composer-input/, '保留既有 wb-composer-input 焦点锚点');

  const wrapperSrc = readFileSync(resolve(here, 'components', 'WorkbenchConversation.tsx'), 'utf8');
  assert.match(wrapperSrc, /<ConversationPaneImpl \{\.\.\.props\} \/>/, '统一接线只转发一份 props');
  assert.ok(!wrapperSrc.includes('<footer'), '接线层不新增第二个 composer');

  const pageSrc = readFileSync(resolve(here, '..', 'pages', 'LocalWorkbench.tsx'), 'utf8');
  assert.match(pageSrc, /fullView\.active \? \{ composerMode: 'floating' as const \} : \{\}/, 'Full View 才传 floating');
  const fullStart = pageSrc.indexOf("fullViewSurface === 'conversation'");
  const fullEnd = pageSrc.indexOf(') : loading ? (');
  assert.ok(fullStart > 0 && fullEnd > fullStart, 'Full View 分支存在');
  const fullBranch = pageSrc.slice(fullStart, fullEnd);
  assert.equal((fullBranch.match(/<WorkbenchConversation/g) || []).length, 1, 'Full View 对话 surface 只有一个 ConversationPane');
  const inspectorAt = fullBranch.indexOf('<SessionInspector');
  assert.ok(inspectorAt > 0, 'Full View Inspector 分支仍挂载 SessionInspector');
  assert.ok(!fullBranch.slice(inspectorAt).includes('<WorkbenchConversation'), '切 Inspector 后不挂载对话/composer');
  assert.equal((pageSrc.match(/<WorkbenchConversation \{\.\.\.conversationProps\} \/>/g) || []).length, 2, '页面仍只有两个共用接线点');
}

console.log('R11 floating-composer selftest: inset 钳制/清理 + floating/docked + 单实例接线断言通过');
