/**
 * Composer 提示历史底座自检（prompt-history.ts + usePromptHistory.ts）。
 *
 * 覆盖：workspace 隔离、上限 30、trim/空串/连续重复去重、损坏数据过滤、
 * localStorage 不可用（抛错 / 对象缺失）降级到内存、navigate 全部边界，
 * 以及 hook 的最小 React 替身接线（workspaceKey 变化重读）。
 *
 * 运行：node src/renderer/local-agent/prompt-history.selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = resolve(fileURLToPath(new URL('.', import.meta.url)));
const ts = (await import('typescript')).default;

/** 把 TS 转 CJS 在内存里求值；注入 window 替身；依赖缺失即红。 */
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
    throw new Error(`prompt-history selftest: 未注入依赖 ${spec}（${spec}）`);
  });
  return mod.exports;
}

/** 一个够真的 localStorage 替身：Map + 可选抛错开关。 */
function makeStorage() {
  const data = new Map();
  const storage = {
    data,
    getItem(key) { return data.has(key) ? data.get(key) : null; },
    setItem(key, value) { data.set(key, String(value)); },
    removeItem(key) { data.delete(key); },
    clear() { data.clear(); },
  };
  return storage;
}

/** 设置 globalThis.window（用完 restore），返回 restore 函数。 */
function withWindow(value) {
  const previous = globalThis.window;
  globalThis.window = value;
  return () => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  };
}

const storageFile = resolve(here, 'prompt-history.ts');
const hookFile = resolve(here, 'usePromptHistory.ts');

// ── ① 隔离 + 上限 + trim + 空串 + 连续重复去重 ──────────────────────────────
{
  const storage = makeStorage();
  const restore = withWindow({ localStorage: storage });
  try {
    const ph = loadTsModule(storageFile);
    assert.equal(ph.PROMPT_HISTORY_LIMIT, 30, '上限常量必须是 30');

    // 隔离：两个 workspace 各自独立，互不串数据。
    assert.deepEqual(ph.appendPromptHistory('/ws/a', 'a1'), ['a1']);
    assert.deepEqual(ph.appendPromptHistory('/ws/b', 'b1'), ['b1']);
    assert.deepEqual(ph.appendPromptHistory('/ws/a', 'a2'), ['a1', 'a2']);
    assert.deepEqual(ph.readPromptHistory('/ws/a'), ['a1', 'a2'], 'A 工作区读到自己的两条');
    assert.deepEqual(ph.readPromptHistory('/ws/b'), ['b1'], 'B 工作区仍只有一条');
    assert.deepEqual(ph.readPromptHistory('/ws/c'), [], '未写过的工作区为空');

    // key 命名稳定、带版本、含 workspaceKey。
    const key = ph.promptHistoryStorageKey('/ws/a');
    assert.match(key, /^localwb\.v1\.prompt-history\./, 'key 必须是版本化稳定命名');
    assert.ok(key.includes('/ws/a'), 'key 必须包含 workspaceKey');

    // trim：写入前后都 trim。
    assert.deepEqual(ph.appendPromptHistory('/ws/a', '  a3  '), ['a1', 'a2', 'a3'], '首尾空白应被 trim');
    // 空串 / 纯空白不记（也不改变列表）。
    assert.deepEqual(ph.appendPromptHistory('/ws/a', '   '), ['a1', 'a2', 'a3'], '纯空白不记');
    assert.deepEqual(ph.appendPromptHistory('/ws/a', ''), ['a1', 'a2', 'a3'], '空串不记');
    // 连续重复去重：只与最新一条比较；非连续重复允许。
    assert.deepEqual(ph.appendPromptHistory('/ws/a', 'a3'), ['a1', 'a2', 'a3'], '连续重复不记');
    assert.deepEqual(ph.appendPromptHistory('/ws/a', 'a1'), ['a1', 'a2', 'a3', 'a1'], '非连续重复可再记');

    // 上限 30：溢出丢最旧。
    ph.clearPromptHistory('/ws/limit');
    for (let i = 0; i < 40; i += 1) ph.appendPromptHistory('/ws/limit', `p${i}`);
    const limited = ph.readPromptHistory('/ws/limit');
    assert.equal(limited.length, 30, '最多保留 30 条');
    assert.equal(limited[0], 'p10', '最旧 10 条被丢弃');
    assert.equal(limited[29], 'p39', '最新一条保留');

    // clear 只清目标工作区。
    ph.clearPromptHistory('/ws/a');
    assert.deepEqual(ph.readPromptHistory('/ws/a'), [], 'clear 后为空');
    assert.deepEqual(ph.readPromptHistory('/ws/b'), ['b1'], 'clear 不影响其它工作区');
    console.log('ok - 隔离 / 上限 30 / trim / 空串 / 连续重复去重 / clear 隔离');
  } finally {
    restore();
  }
}

// ── ② 损坏数据过滤 ─────────────────────────────────────────────────────────
{
  const storage = makeStorage();
  const restore = withWindow({ localStorage: storage });
  try {
    const ph = loadTsModule(storageFile);
    const key = ph.promptHistoryStorageKey('/ws/corrupt');

    // 非 JSON：读为空，不抛。
    storage.setItem(key, '{not json');
    assert.deepEqual(ph.readPromptHistory('/ws/corrupt'), [], '损坏 JSON 读为空');
    // 非数组根：读为空。
    storage.setItem(key, JSON.stringify({ nope: true }));
    assert.deepEqual(ph.readPromptHistory('/ws/corrupt'), [], '非数组根读为空');
    // 逐条过滤：非字符串 / 空白 / 超长 / 连续重复被剔除，合法项保留并 trim。
    storage.setItem(key, JSON.stringify([123, null, {}, '  ok  ', '', '   ', 'ok', ' next ', 'x'.repeat(8001)]));
    assert.deepEqual(
      ph.readPromptHistory('/ws/corrupt'),
      ['ok', 'next'],
      '逐条过滤非字符串/空白/超长/连续重复，合法项 trim 后保留',
    );
    // 读时过滤不写回：原始损坏数据仍在存储里。
    assert.match(storage.getItem(key), /123/, 'read 不写回存储');
    // 追加时基于消毒后的合法数据继续。
    assert.deepEqual(ph.appendPromptHistory('/ws/corrupt', 'fresh'), ['ok', 'next', 'fresh'], '追加基于消毒后数据');
    console.log('ok - 损坏数据过滤（JSON/根类型/逐条/不写回）');
  } finally {
    restore();
  }
}

// ── ③ localStorage 不可用降级 ──────────────────────────────────────────────
{
  const throwingStorage = {
    getItem() { throw new Error('SecurityError'); },
    setItem() { throw new Error('QuotaExceeded'); },
    removeItem() { throw new Error('SecurityError'); },
  };
  const restore = withWindow({ localStorage: throwingStorage });
  try {
    const ph = loadTsModule(storageFile);
    assert.deepEqual(ph.readPromptHistory('/ws/fallback'), [], '抛错存储：读为空不崩');
    assert.deepEqual(ph.appendPromptHistory('/ws/fallback', 'm1'), ['m1'], '抛错存储：追加进内存不崩');
    assert.deepEqual(ph.appendPromptHistory('/ws/fallback', 'm2'), ['m1', 'm2'], '内存兜底可读');
    assert.deepEqual(ph.readPromptHistory('/ws/fallback'), ['m1', 'm2'], '内存兜底持久于本进程');
    ph.clearPromptHistory('/ws/fallback');
    assert.deepEqual(ph.readPromptHistory('/ws/fallback'), [], 'clear 清掉内存兜底');
  } finally {
    restore();
  }
  // window 完全没有 localStorage（SSR / 老 WebView）。
  const restore2 = withWindow({});
  try {
    const ph = loadTsModule(storageFile);
    assert.deepEqual(ph.appendPromptHistory('/ws/nols', 'x'), ['x'], '无 localStorage：追加进内存不崩');
    assert.deepEqual(ph.readPromptHistory('/ws/nols'), ['x'], '无 localStorage：内存可读');
  } finally {
    restore2();
  }
  // 完全没有 window（node / SSR）：typeof window === 'undefined' 分支。
  const restore3 = withWindow(undefined);
  try {
    delete globalThis.window;
    const ph = loadTsModule(storageFile);
    assert.deepEqual(ph.appendPromptHistory('/ws/ssr', 'y'), ['y'], '无 window：追加进内存不崩');
    assert.deepEqual(ph.readPromptHistory('/ws/ssr'), ['y'], '无 window：内存可读');
  } finally {
    restore3();
  }
  console.log('ok - localStorage 抛错 / 缺失 / 无 window 降级到内存');
}

// ── ④ navigate 边界（纯函数） ──────────────────────────────────────────────
{
  const storage = makeStorage();
  const restore = withWindow({ localStorage: storage });
  try {
    const ph = loadTsModule(storageFile);
    const nav = ph.navigatePromptHistory;
    const items = ['old', 'mid', 'new'];

    // null 起点 + previous → 最新一条。
    assert.deepEqual(nav(items, null, -1), { index: 2, text: 'new' }, 'null + previous → 最新');
    // null 起点 + next → 保持 null（不回绕）。
    assert.deepEqual(nav(items, null, 1), { index: null, text: null }, 'null + next → null');
    // 从最新往前逐条，到头保持 index 0。
    assert.deepEqual(nav(items, 2, -1), { index: 1, text: 'mid' });
    assert.deepEqual(nav(items, 1, -1), { index: 0, text: 'old' });
    assert.deepEqual(nav(items, 0, -1), { index: 0, text: 'old' }, '到头保持');
    // 从旧往后，到底返回 null。
    assert.deepEqual(nav(items, 0, 1), { index: 1, text: 'mid' });
    assert.deepEqual(nav(items, 1, 1), { index: 2, text: 'new' });
    assert.deepEqual(nav(items, 2, 1), { index: null, text: null }, '到底返回 null');
    // 空列表恒 null。
    assert.deepEqual(nav([], null, -1), { index: null, text: null }, '空列表 previous → null');
    assert.deepEqual(nav([], null, 1), { index: null, text: null }, '空列表 next → null');
    assert.deepEqual(nav([], 0, -1), { index: null, text: null }, '空列表带 index → null');
    // 纯函数：不改数组、不返回数组引用。
    const before = JSON.stringify(items);
    nav(items, null, -1);
    nav(items, 0, 1);
    assert.equal(JSON.stringify(items), before, 'navigate 不修改输入数组');
    assert.deepEqual(items, ['old', 'mid', 'new'], '数组内容不变');
    console.log('ok - navigate null 起点/到头/到底/空列表/纯函数');
  } finally {
    restore();
  }
}

// ── ⑤ hook 接线（最小 React 替身） ────────────────────────────────────────
{
  const storage = makeStorage();
  const restore = withWindow({ localStorage: storage });
  try {
    const ph = loadTsModule(storageFile);
    // 极简 hooks 替身：state 按槽位存；useEffect 按 deps 变化才 flush（与 React 一致）。
    let slots = [];
    let cursor = 0;
    let effects = [];
    let hookModule = null;
    const react = {
      useState(init) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
        return [slots[i], (value) => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
      },
      useCallback(fn) { return fn; },
      useEffect(fn, deps) {
        const i = cursor++;
        const prev = slots[i];
        slots[i] = deps;
        if (!prev || deps.length !== prev.length || deps.some((v, k) => !Object.is(v, prev[k]))) effects.push(fn);
      },
    };
    hookModule = loadTsModule(hookFile, { react, './prompt-history': ph });
    const render = (key) => {
      cursor = 0;
      effects = [];
      const result = hookModule.usePromptHistory(key);
      for (const fn of effects) fn();
      // effect 里 setState 后按 React 语义重渲染一次，拿到最终 items。
      cursor = 0;
      effects = [];
      return hookModule.usePromptHistory(key);
    };

    // 初次挂载：空历史。
    let view = render('/ws/hook');
    assert.deepEqual(view.items, [], 'hook 初次读为空');
    // append：state 与 localStorage 同步。
    view.append('h1');
    view = render('/ws/hook');
    assert.deepEqual(view.items, ['h1'], 'append 后 items 更新');
    assert.deepEqual(ph.readPromptHistory('/ws/hook'), ['h1'], 'append 落盘');
    // previous/next 经 hook 使用同一列表。
    assert.deepEqual(view.previous(null), { index: 0, text: 'h1' }, 'hook.previous(null) → 最新');
    assert.deepEqual(view.next(0), { index: null, text: null }, 'hook.next 到底 → null');
    // 切工作区：重读新 key，不串旧数据。
    view = render('/ws/hook2');
    assert.deepEqual(view.items, [], '切工作区重读：新 key 为空');
    // clear：清空当前 key，不影响其它 key。
    view.append('x');
    render('/ws/hook2').clear();
    view = render('/ws/hook2');
    assert.deepEqual(view.items, [], 'clear 后为空');
    assert.deepEqual(ph.readPromptHistory('/ws/hook'), ['h1'], 'clear 只清当前 key');
    console.log('ok - hook：初始读/append 落盘/previous/next/切 key 重读/clear');
  } finally {
    restore();
  }
}

console.log('prompt-history selftest 通过：隔离/上限/去重/损坏数据/降级/navigate/hook 全部通过');
