#!/usr/bin/env node
/**
 * R31 设置页「本地数据占用」卡片自检（纯逻辑 + 组件接线，不跑 vite / e2e）。
 *
 * 覆盖：
 *  ① zh/en 文案键集逐项一致、占位符一致，组件（去注释）无硬编码中文；
 *  ② 字节格式化、7 类归一化、清理结果收窄、清理策略映射；
 *  ③ loading 首帧 → 成功展示 7 类/合计/截断提示 → 失败 role=alert → 重试成功；
 *  ④ caches=0 时清理按钮禁用且点击不进入确认；
 *  ⑤ 点击清理只进入二次确认（不调用 clearStorageCache）；取消不调用；
 *     确认后才调用 clearStorageCache，清理中 busy，成功后自动重扫并展示结果；
 *  ⑥ 清理失败错误可见并可重试；结果展示 removedBytes / failedItems / 策略说明；
 *  ⑦ SystemSection 仅挂载新 section 并传入 locale。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

const here = resolve(import.meta.dirname);
const read = (rel) => readFileSync(resolve(here, rel), 'utf8');

let checks = 0;
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };

function loadTs(rel, deps = {}) {
  const file = resolve(here, rel);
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
    throw new Error(`storage-usage selftest: ${rel} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

// ── 最小 React 替身：useState 槽位 + useRef + 捕获 useEffect ────────────────
let slots = [];
let refs = [];
let stateCursor = 0;
let refCursor = 0;
let pendingEffects = [];

function resetReact() {
  slots = [];
  refs = [];
  stateCursor = 0;
  refCursor = 0;
  pendingEffects = [];
}

function createElement(type, props, ...children) {
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
  };
}

const react = {
  __esModule: true,
  Fragment: Symbol('Fragment'),
  createElement,
  useState(init) {
    const i = stateCursor++;
    if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
    const set = (value) => {
      slots[i] = typeof value === 'function' ? value(slots[i]) : value;
    };
    return [slots[i], set];
  },
  useRef(init) {
    const i = refCursor++;
    if (!(i in refs)) refs[i] = { current: init };
    return refs[i];
  },
  useCallback(fn) { return fn; },
  useMemo(factory) { return factory(); },
  useEffect(fn) { pendingEffects.push(fn); },
};
react.default = react;
// TSX 经 transpileModule（jsx: React）后走全局 React.createElement。
const prevReact = globalThis.React;
globalThis.React = react;

const iconStub = new Proxy({}, { get: () => function Icon() { return null; } });
const uiStub = {
  Button: function Button() { return null; },
  Spinner: function Spinner() { return null; },
  cn: (...parts) => parts.filter(Boolean).join(' '),
};

const bridge = loadTs('bridge.ts');
const texts = loadTs('storage-usage-texts.ts');
const settingsPrimitives = loadTs('SettingsPrimitives.tsx', {
  react,
  'lucide-react': iconStub,
  '../../ui': uiStub,
});
const section = loadTs('StorageUsageSection.tsx', {
  react,
  'lucide-react': iconStub,
  '../../ui': uiStub,
  './bridge': bridge,
  './SettingsPrimitives': settingsPrimitives,
  './storage-usage-texts': texts,
});

// ── 假 window / 桥 ───────────────────────────────────────────────────────────
const realWindow = globalThis.window;
const fakeWindow = { electronAPI: {} };
globalThis.window = fakeWindow;

const tick = () => new Promise((resolveTick) => setTimeout(resolveTick, 0));

function walk(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  out.push(node);
  for (const child of node.children || []) walk(child, out);
  return out;
}

function textOf(node) {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (typeof node !== 'object') return '';
  return (node.children || []).map(textOf).join(' ');
}

function byTestId(tree, id) {
  return walk(tree).find((node) => node.props?.['data-testid'] === id);
}

function renderHook(locale = 'zh') {
  stateCursor = 0;
  refCursor = 0;
  return section.useStorageUsageController(locale);
}

function renderTree(locale = 'zh') {
  stateCursor = 0;
  refCursor = 0;
  return section.default({ locale });
}

function runPendingEffects() {
  const effects = pendingEffects.splice(0);
  for (const effect of effects) effect();
}

const CATEGORY_ORDER = ['config', 'sessions', 'logs', 'caches', 'interpreters', 'runtime', 'tasks'];
const BASE_BYTES = {
  config: 1024,
  sessions: 2048,
  logs: 512,
  caches: 4096,
  interpreters: 8192,
  runtime: 16384,
  tasks: 32768,
};

function usageFixture({ caches = BASE_BYTES.caches, truncated = false, categoryTruncated = false } = {}) {
  const bytes = { ...BASE_BYTES, caches };
  const categories = CATEGORY_ORDER.map((category, index) => ({
    category,
    bytes: bytes[category],
    files: index + 1,
    truncated: categoryTruncated && category === 'caches',
  }));
  return {
    categories,
    totalBytes: categories.reduce((sum, item) => sum + item.bytes, 0),
    truncated,
    scannedEntries: 42,
    limits: { maxDepth: 16, maxEntries: 50_000 },
  };
}

function cleanFixture(overrides = {}) {
  return {
    removedBytes: 4096,
    items: [{ id: 'Cache', bytes: 4096, files: 3 }],
    skippedItems: 1,
    failedItems: 2,
    failedEntries: 3,
    skippedEntries: 4,
    truncated: false,  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
    policy: 'explicit-cache-dirs-only',
    ...overrides,
  };
}

try {
  const zh = texts.createStorageUsageTexts('zh');
  const en = texts.createStorageUsageTexts('en');

  // ① 文案 zh/en 成对 + 组件无硬编码中文
  {
    const zhKeys = texts.storageUsageTextKeys('zh');
    const enKeys = texts.storageUsageTextKeys('en');
    eq(zhKeys, enKeys, 'R31 zh/en 键集逐项一致');
    ok(zhKeys.length >= 38, `R31 新文案表已入表（当前 ${zhKeys.length} 键）`);
    for (const key of zhKeys) {
      ok(texts.hasStorageUsageKey('zh', key) && texts.hasStorageUsageKey('en', key), `R31 双语键存在：${key}`);
      const z = zh(key, '{x}');
      const e = en(key, '{x}');
      ok(z !== key && e !== key && z.length > 0 && e.length > 0, `R31 双语均非空且非键名：${key}`);
      eq(
        [...z.matchAll(/\{(\d+)\}/g)].map((m) => m[1]).sort(),
        [...e.matchAll(/\{(\d+)\}/g)].map((m) => m[1]).sort(),
        `R31 占位符成对：${key}`,
      );
    }
    eq(zh('settings.storage.title'), '本地数据占用', 'R31 zh 标题');
    eq(en('settings.storage.title'), 'Local data usage', 'R31 en 标题');
    eq(zh('settings.storage.policy.explicitCacheDirsOnly'), '只清明确缓存，会话/配置/日志不动', 'R31 zh 策略说明');
    eq(en('settings.storage.policy.explicitCacheDirsOnly'),
      'Clears explicit caches only; sessions, config, and logs stay untouched', 'R31 en 策略说明');
    eq(zh('settings.storage.loadFailed', 'boom'), '扫描失败：boom', 'R31 zh 插值');
    eq(en('settings.storage.resultFailed', 2), '2 failed items', 'R31 en 插值');
    eq(zh('settings.storage.missing.key'), 'settings.storage.missing.key', 'R31 未登记键原样返回');

    const textsSrc = read('storage-usage-texts.ts');
    ok(/^const ZH = \{/m.test(textsSrc) && /^const EN\b/m.test(textsSrc),
      'R31 文案表采用 i18n 守卫可识别的顶层 ZH/EN 对象结构');
    const used = new Set([...read('StorageUsageSection.tsx').matchAll(/'(settings\.storage\.[^']+)'/g)].map((m) => m[1]));
    ok(used.size >= 38, `R31 组件引用的 storage 文案键齐全（${used.size} 个）`);
    for (const key of used) {
      ok(zhKeys.includes(key), `R31 组件引用的键已登记在文案表：${key}`);
    }
    const codeOnly = read('StorageUsageSection.tsx')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    ok(!/[\u4e00-\u9fff]/.test(codeOnly), 'R31 组件源码（去注释）无硬编码中文');
  }

  // ② 纯函数：字节格式、7 类归一化、清理结果、策略映射
  {
    eq(section.formatStorageBytes(0), '0 B', 'R31 字节格式 0');
    eq(section.formatStorageBytes(512), '512 B', 'R31 字节格式 B');
    eq(section.formatStorageBytes(1024), '1.0 KB', 'R31 字节格式 KB');
    eq(section.formatStorageBytes(1536), '1.5 KB', 'R31 字节格式一位小数');
    eq(section.formatStorageBytes(1024 * 1024), '1.0 MB', 'R31 字节格式 MB');
    eq(section.formatStorageBytes(1024 ** 3), '1.0 GB', 'R31 字节格式 GB');
    eq(section.formatStorageBytes(-5), '—', 'R31 负数占位');
    eq(section.formatStorageBytes(Number.NaN), '—', 'R31 非数值占位');

    eq(section.storageCategoryLabelKey('caches'), 'settings.storage.category.caches', 'R31 类别文案键');
    eq(section.storagePolicyTextKey('explicit-cache-dirs-only'), 'settings.storage.policy.explicitCacheDirsOnly',
      'R31 策略映射明确缓存说明');
    eq(section.storagePolicyTextKey('something-new'), 'settings.storage.policy.unknown', 'R31 未知策略兜底说明');

    const partial = section.normalizeStorageUsage({
      categories: [
        { category: 'caches', bytes: 4096, files: 2, truncated: true },  // mutation-residue-ok: 夹具显式标注截断状态，字面量是断言形状而非派生值
        { category: 'unknown', bytes: 999 },
      ],
      totalBytes: 1,
      truncated: false,  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
      scannedEntries: 5,
      limits: { maxDepth: 3, maxEntries: 100 },
    });
    ok(partial, 'R31 合法扫描结果归一化成功');
    eq(partial.categories.map((item) => item.category), CATEGORY_ORDER, 'R31 7 类固定顺序');
    eq(partial.categories.length, 7, 'R31 缺失类别补 0 后仍为 7 类');
    eq(partial.categories.find((item) => item.category === 'caches').bytes, 4096, 'R31 caches 字节保留');
    eq(partial.categories.find((item) => item.category === 'config').bytes, 0, 'R31 缺失类别按 0');
    eq(partial.totalBytes, 4096, 'R31 totalBytes 按 7 类重算');
    eq(partial.truncated, true, 'R31 类别 truncated 汇总到全局');
    eq(partial.scannedEntries, 5, 'R31 scannedEntries 保留');
    eq(partial.limits, { maxDepth: 3, maxEntries: 100 }, 'R31 limits 保留');
    eq(section.normalizeStorageUsage(null), null, 'R31 null 扫描结果返回 null');
    eq(section.normalizeStorageUsage({}), null, 'R31 缺 categories 返回 null');
    eq(section.storageCacheBytes(partial), 4096, 'R31 只把 caches 当可清理量');
    eq(section.storageCacheBytes(null), 0, 'R31 null usage 可清理量 0');

    eq(section.normalizeCleanResult(null), null, 'R31 null 清理结果无效');
    eq(section.normalizeCleanResult({ removedBytes: 'x' }), null, 'R31 非法 removedBytes 无效');
    const clean = section.normalizeCleanResult({
      removedBytes: 4096,
      items: [{ id: 'Cache', bytes: 4096, files: 3 }, { bad: true }],
      skippedItems: 1,
      failedItems: 2,
      failedEntries: 3,
      skippedEntries: 4,
      truncated: true,  // mutation-residue-ok: 夹具显式标注截断状态，字面量是断言形状而非派生值
      policy: 'explicit-cache-dirs-only',
    });
    ok(clean, 'R31 合法清理结果归一化成功');
    eq(clean.removedBytes, 4096, 'R31 removedBytes 保留');
    eq(clean.failedItems, 2, 'R31 failedItems 保留');
    eq(clean.items.length, 1, 'R31 非法 item 丢弃');
    eq(clean.items[0].id, 'Cache', 'R31 item id 保留');
    eq(clean.truncated, true, 'R31 truncated 保留');
    eq(clean.policy, 'explicit-cache-dirs-only', 'R31 policy 保留');
    const noPolicy = section.normalizeCleanResult({ removedBytes: 0 });
    ok(noPolicy, 'R31 缺 policy 的清理结果仍可展示');
    eq(section.storagePolicyTextKey(noPolicy.policy), 'settings.storage.policy.unknown',
      'R31 缺 policy 走保守兜底说明');
  }

  // ③ loading 首帧
  {
    resetReact();
    fakeWindow.electronAPI = {};
    const tree = renderTree('zh');
    ok(byTestId(tree, 'storage-loading'), 'R31 首帧显示 loading 占位');
    const spinner = walk(tree).find((node) => node.type === 'Spinner');
    ok(spinner && spinner.props.label === zh('settings.storage.loading'), 'R31 loading 文案来自文案表');
    ok(!walk(tree).some((node) => node.props?.role === 'alert'), 'R31 loading 无错误提示');
  }

  // ③ 成功：7 类 / 合计 / 截断提示
  {
    resetReact();
    let scans = 0;
    fakeWindow.electronAPI = {
      getStorageUsage: async () => { scans += 1; return { ok: true, data: usageFixture() }; },
    };
    let c = renderHook('zh');
    eq(c.loading, true, 'R31 初始 loading=true');
    eq(c.usage, null, 'R31 初始 usage=null');
    runPendingEffects();
    await tick();
    c = renderHook('zh');
    eq(scans, 1, 'R31 挂载后调用 getStorageUsage 一次');
    eq(c.loading, false, 'R31 成功后 loading=false');
    eq(c.error, null, 'R31 成功后无错误');
    ok(c.usage && c.usage.categories.length === 7, 'R31 成功展示 7 类占用');
    eq(c.canClear, true, 'R31 caches>0 时可清理');

    const tree = renderTree('zh');
    const items = walk(tree).filter((node) => typeof node.props?.['data-category'] === 'string');
    eq(items.map((node) => node.props['data-category']), CATEGORY_ORDER, 'R31 7 类按固定顺序渲染');
    for (const node of items) {
      const category = node.props['data-category'];
      const label = zh(section.storageCategoryLabelKey(category));
      ok(textOf(node).includes(label), `R31 类别标签已渲染：${label}`);
      const entry = usageFixture().categories.find((item) => item.category === category);
      ok(textOf(node).includes(section.formatStorageBytes(entry.bytes)), `R31 类别字节已格式化：${label}`);
    }
    ok(textOf(byTestId(tree, 'storage-total')).includes('63.5 KB'), 'R31 合计占用格式化显示');
    ok(textOf(tree).includes(zh('settings.storage.totalHint', 28, 42)), 'R31 合计文件数与扫描条目数可见');
    ok(textOf(tree).includes('只清明确缓存，会话/配置/日志不动'), 'R31 清理策略说明常驻可见');
    ok(byTestId(tree, 'storage-clear-cache').props.disabled === false, 'R31 caches>0 清理按钮可用');

    resetReact();
    fakeWindow.electronAPI = {
      getStorageUsage: async () => ({
        ok: true,
        data: usageFixture({ truncated: true, categoryTruncated: true }),  // mutation-residue-ok: 夹具显式标注截断状态，字面量是断言形状而非派生值
      }),
    };
    renderHook('zh');
    runPendingEffects();
    await tick();
    renderHook('zh');
    const truncatedTree = renderTree('zh');
    const truncated = byTestId(truncatedTree, 'storage-truncated');
    ok(truncated, 'R31 truncated 时展示截断提示');
    ok(textOf(truncated).includes('16') && textOf(truncated).includes('50000'), 'R31 截断提示带 limits 数值');
    ok(textOf(truncatedTree).includes(zh('settings.storage.categoryTruncated')), 'R31 类别截断标记可见');
  }

  // ③ 失败 role=alert + 重试成功；缺桥/格式异常各自可见
  {
    resetReact();
    let scans = 0;
    let fail = true;
    fakeWindow.electronAPI = {
      getStorageUsage: async () => {
        scans += 1;
        return fail ? { ok: false, error: 'scan boom' } : { ok: true, data: usageFixture() };
      },
    };
    let c = renderHook('zh');
    runPendingEffects();
    await tick();
    c = renderHook('zh');
    eq(c.loading, false, 'R31 失败后 loading=false');
    eq(c.usage, null, 'R31 失败时无旧数据');
    ok(typeof c.error === 'string' && c.error.includes('scan boom'), 'R31 失败原因可见');
    ok(c.error.startsWith('扫描失败'), 'R31 失败文案走 zh 表');
    let tree = renderTree('zh');
    const alert = walk(tree).find((node) => node.props?.role === 'alert');
    ok(alert, 'R31 失败展示 role=alert');
    ok(textOf(alert).includes('scan boom'), 'R31 alert 内是失败原因');
    const retry = byTestId(tree, 'storage-retry');
    ok(retry, 'R31 失败展示重试按钮');
    ok(textOf(retry).includes('重试'), 'R31 重试按钮文案');
    fail = false;
    retry.props.onClick();
    await tick();
    c = renderHook('zh');
    eq(scans, 2, 'R31 点击重试真的再次扫描');
    eq(c.error, null, 'R31 重试成功清错误');
    eq(c.loading, false, 'R31 重试成功 loading=false');
    ok(c.usage && c.usage.categories.length === 7, 'R31 重试成功展示 7 类');
    tree = renderTree('zh');
    ok(!walk(tree).some((node) => node.props?.role === 'alert'), 'R31 重试成功后错误消失');

    resetReact();
    fakeWindow.electronAPI = {};
    renderHook('zh');
    runPendingEffects();
    await tick();
    c = renderHook('zh');
    eq(c.error, zh('settings.storage.newerClient'), 'R31 缺桥映射为客户端不支持文案');
    eq(c.loading, false, 'R31 缺桥后 loading=false');

    resetReact();
    fakeWindow.electronAPI = { getStorageUsage: async () => ({ ok: true, data: { nope: true } }) };
    renderHook('zh');
    runPendingEffects();
    await tick();
    c = renderHook('zh');
    eq(c.error, zh('settings.storage.invalidData'), 'R31 非法扫描结果给出格式错误');
  }

  // ④ caches=0：按钮禁用且不进入确认/不调用清理
  {
    resetReact();
    let clearCalls = 0;
    fakeWindow.electronAPI = {
      getStorageUsage: async () => ({ ok: true, data: usageFixture({ caches: 0 }) }),
      clearStorageCache: async () => { clearCalls += 1; return { ok: true, data: cleanFixture() }; },
    };
    renderHook('zh');
    runPendingEffects();
    await tick();
    let c = renderHook('zh');
    eq(c.canClear, false, 'R31 caches=0 时 canClear=false');
    let tree = renderTree('zh');
    const btn = byTestId(tree, 'storage-clear-cache');
    ok(btn, 'R31 清理按钮仍渲染');
    eq(btn.props.disabled, true, 'R31 caches=0 时清理按钮禁用');
    ok(textOf(tree).includes(zh('settings.storage.cleanDisabledHint')), 'R31 禁用原因可见');
    btn.props.onClick();
    await tick();
    c = renderHook('zh');
    eq(c.confirming, false, 'R31 禁用态点击不进入确认');
    eq(clearCalls, 0, 'R31 禁用态未调用 clearStorageCache');
    tree = renderTree('zh');
    ok(!walk(tree).some((node) => node.props?.role === 'alertdialog'), 'R31 禁用态无确认对话框');
  }

  // ⑤ 二次确认 → 清理中 busy → 调用 clearStorageCache → 自动重扫 → 结果
  {
    resetReact();
    let scans = 0;
    let clearCalls = 0;
    let resolveClear = null;
    fakeWindow.electronAPI = {
      getStorageUsage: async () => {
        scans += 1;
        return { ok: true, data: scans === 1 ? usageFixture() : usageFixture({ caches: 0 }) };
      },
      clearStorageCache: () => {
        clearCalls += 1;
        return new Promise((resolveClearFn) => { resolveClear = resolveClearFn; });
      },
    };
    renderHook('zh');
    runPendingEffects();
    await tick();
    let c = renderHook('zh');
    eq(scans, 1, 'R31 首次扫描 1 次');
    eq(c.canClear, true, 'R31 caches>0 可清理');

    let tree = renderTree('zh');
    let clearBtn = byTestId(tree, 'storage-clear-cache');
    eq(clearBtn.props.disabled, false, 'R31 caches>0 时清理按钮可用');
    clearBtn.props.onClick();
    c = renderHook('zh');
    eq(c.confirming, true, 'R31 点击清理只进入二次确认');
    eq(clearCalls, 0, 'R31 二次确认前不调用 clearStorageCache');
    eq(scans, 1, 'R31 二次确认前不重扫');

    tree = renderTree('zh');
    let dialog = walk(tree).find((node) => node.props?.role === 'alertdialog');
    ok(dialog, 'R31 二次确认对话框出现');
    eq(dialog.props['aria-label'], zh('settings.storage.confirmTitle'), 'R31 确认框 aria-label 来自文案表');
    ok(textOf(dialog).includes(zh('settings.storage.confirmDesc')), 'R31 确认框说明可见');
    byTestId(tree, 'storage-clear-cancel').props.onClick();
    c = renderHook('zh');
    eq(c.confirming, false, 'R31 取消关闭确认框');
    eq(clearCalls, 0, 'R31 取消不调用 clearStorageCache');

    tree = renderTree('zh');
    byTestId(tree, 'storage-clear-cache').props.onClick();
    tree = renderTree('zh');
    const confirmBtn = byTestId(tree, 'storage-clear-confirm-button');
    ok(confirmBtn, 'R31 确认按钮存在');
    ok(textOf(confirmBtn).includes('确认清理'), 'R31 确认按钮文案');

    const pending = confirmBtn.props.onClick();
    c = renderHook('zh');
    eq(c.clearing, true, 'R31 确认后清理中 busy');
    eq(clearCalls, 1, 'R31 确认后调用 clearStorageCache 一次');
    tree = renderTree('zh');
    const busyDialog = walk(tree).find((node) => node.props?.role === 'alertdialog');
    eq(busyDialog.props['aria-busy'], true, 'R31 清理中 alertdialog aria-busy');
    const busyConfirm = byTestId(tree, 'storage-clear-confirm-button');
    eq(busyConfirm.props.loading, true, 'R31 清理中确认按钮 loading');
    eq(busyConfirm.props.disabled, true, 'R31 清理中确认按钮禁用');
    ok(textOf(tree).includes(zh('settings.storage.cleaning')), 'R31 清理中文案可见');

    resolveClear({ ok: true, data: cleanFixture({ truncated: true }) });  // mutation-residue-ok: 夹具显式标注截断状态，字面量是断言形状而非派生值
    await pending;
    await tick();
    c = renderHook('zh');
    eq(c.clearing, false, 'R31 清理完成 clearing=false');
    eq(c.confirming, false, 'R31 清理成功关闭确认框');
    eq(scans, 2, 'R31 清理成功后自动重新扫描');
    eq(c.usage.categories.find((item) => item.category === 'caches').bytes, 0, 'R31 重扫后 caches 归零');
    eq(c.canClear, false, 'R31 重扫后无可清理项，按钮禁用');
    ok(c.cleanResult, 'R31 清理结果保留');
    eq(c.cleanResult.removedBytes, 4096, 'R31 removedBytes 保留');
    eq(c.cleanResult.failedItems, 2, 'R31 failedItems 保留');

    tree = renderTree('zh');
    const result = byTestId(tree, 'storage-clean-result');
    ok(result, 'R31 清理结果区可见');
    const resultText = textOf(result);
    ok(resultText.includes('已清理 4.0 KB'), 'R31 结果展示 removedBytes 格式化值');
    ok(resultText.includes('失败 2 项'), 'R31 结果展示 failedItems 数');
    ok(resultText.includes('跳过 1 项'), 'R31 结果展示 skippedItems 数');
    ok(resultText.includes('只清明确缓存，会话/配置/日志不动'), 'R31 结果映射 policy 说明');
    ok(resultText.includes(zh('settings.storage.resultTruncated')), 'R31 结果展示清理截断提示');
    ok(!walk(tree).some((node) => node.props?.role === 'alertdialog'), 'R31 成功后确认框关闭');
    eq(byTestId(tree, 'storage-clear-cache').props.disabled, true, 'R31 重扫 caches=0 后按钮禁用');
  }

  // ⑥ 清理失败可见错误 + 重试成功（失败不重扫，成功才重扫）
  {
    resetReact();
    let scans = 0;
    let clearCalls = 0;
    let failClear = true;
    fakeWindow.electronAPI = {
      getStorageUsage: async () => { scans += 1; return { ok: true, data: usageFixture() }; },
      clearStorageCache: async () => {
        clearCalls += 1;
        return failClear
          ? { ok: false, error: 'permission denied' }
          : { ok: true, data: cleanFixture({ failedItems: 0 }) };
      },
    };
    renderHook('zh');
    runPendingEffects();
    await tick();
    renderHook('zh');
    let tree = renderTree('zh');
    byTestId(tree, 'storage-clear-cache').props.onClick();
    tree = renderTree('zh');
    await byTestId(tree, 'storage-clear-confirm-button').props.onClick();
    await tick();
    let c = renderHook('zh');
    eq(clearCalls, 1, 'R31 清理调用一次');
    eq(c.clearing, false, 'R31 失败后 clearing=false');
    eq(c.confirming, true, 'R31 失败后确认框仍在（可重试）');
    ok(c.cleanError && c.cleanError.includes('permission denied'), 'R31 清理失败原因可见');
    ok(c.cleanError.startsWith('清理失败'), 'R31 清理失败文案走 zh 表');
    eq(c.cleanResult, null, 'R31 失败不产生成功结果');
    eq(scans, 1, 'R31 清理失败不重扫');

    tree = renderTree('zh');
    const alert = walk(tree).find((node) => node.props?.role === 'alert');
    ok(alert && textOf(alert).includes('permission denied'), 'R31 清理失败展示 role=alert');
    const retryBtn = byTestId(tree, 'storage-clear-confirm-button');
    ok(textOf(retryBtn).includes(zh('settings.storage.retryClean')), 'R31 失败后按钮变为重试清理');

    failClear = false;
    await retryBtn.props.onClick();
    await tick();
    c = renderHook('zh');
    eq(clearCalls, 2, 'R31 重试真的再次调用 clearStorageCache');
    eq(c.cleanError, null, 'R31 重试成功清错误');
    eq(c.confirming, false, 'R31 重试成功关闭确认框');
    eq(c.clearing, false, 'R31 重试成功 clearing=false');
    eq(scans, 2, 'R31 重试成功后自动重扫');
    ok(c.cleanResult && c.cleanResult.removedBytes === 4096, 'R31 重试成功展示结果');
  }

  // ⑦ SystemSection 接线
  {
    const systemSrc = read('SystemSection.tsx');
    ok(systemSrc.includes("import StorageUsageSection from './StorageUsageSection';"), 'R31 SystemSection 导入新卡片');
    ok(systemSrc.includes('<StorageUsageSection locale={state.locale} />'),
      'R31 SystemSection 挂载新卡片并传入 locale');
    const sectionSrc = read('StorageUsageSection.tsx');
    ok(sectionSrc.includes("callBridge<LocalStorageUsage>('getStorageUsage')"), 'R31 扫描走 getStorageUsage 桥');
    ok(sectionSrc.includes("callBridge<LocalStorageCleanResult>('clearStorageCache')"),
      'R31 清理走 clearStorageCache 桥');
    ok(sectionSrc.includes('role="alertdialog"'), 'R31 二次确认使用 alertdialog');
    ok(sectionSrc.includes('aria-busy={c.clearing}'), 'R31 清理中 aria-busy');
    ok(sectionSrc.includes("data-testid=\"settings-storage-usage\"") || sectionSrc.includes('testId="settings-storage-usage"'),
      'R31 卡片带稳定 testid');
  }
} finally {
  if (realWindow === undefined) delete globalThis.window;
  else globalThis.window = realWindow;
  if (prevReact === undefined) delete globalThis.React;
  else globalThis.React = prevReact;
}

console.log(`✔ storage-usage selftest：${checks} 条断言通过`);
