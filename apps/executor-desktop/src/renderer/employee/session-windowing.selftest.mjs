/**
 * C7 长会话窗口化自检（node 直接运行，无 React / 无 Electron / 无 DOM）。
 *
 * 覆盖：
 *  ① 纯函数逐值：窗口边界 / 锚点索引 / 偏移累计 / spacer 守恒 / 底部锚定 /
 *    空列表 / 单步 / 超多步 / pinIndex / extraAbove / 坏值回退；
 *  ② 文案：zh/en 键位一致；
 *  ③ 静态护栏：SessionMessageList 不再无条件全量 `detail?.steps.map`，而是走
 *    窗口函数（可见行 + 上下 spacer + `data-step-seq` 不变）；纯函数层不 import
 *    react / 不碰 window/document；hook 层不改数据层（不 import stream-merge）。
 *
 * 运行：node src/renderer/employee/session-windowing.selftest.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));

function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`session-windowing selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

const w = loadTsModule(resolve(here, 'session-windowing.ts'));
const texts = loadTsModule(resolve(here, 'session-windowing-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});

let passed = 0;
function check(cond, msg) {
  if (!cond) throw new Error(msg);
}
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

function makeSteps(count, overrides = {}) {
  const rows = [];
  for (let i = 0; i < count; i += 1) rows.push({ seq: i + 1, ...(overrides[i] ?? {}) });
  return rows;
}

const metrics100 = w.defaultStepMetrics(100);

test('normalizePitch：坏值回退估算并钳在 [MIN,MAX]', () => {
  check(w.normalizePitch(undefined) === w.DEFAULT_STEP_PITCH, 'undefined 应回退默认');
  check(w.normalizePitch(NaN) === w.DEFAULT_STEP_PITCH, 'NaN 应回退默认');
  check(w.normalizePitch(-5) === w.MIN_STEP_PITCH, '负数应钳到下界');
  check(w.normalizePitch(0) === w.MIN_STEP_PITCH, '0 应钳到下界');
  check(w.normalizePitch(1e9) === w.MAX_STEP_PITCH, '超大应钳到上界');
  check(w.normalizePitch(120) === 120, '正常值原样');
  check(w.normalizePitch(Infinity) === w.DEFAULT_STEP_PITCH, 'Infinity 应回退默认');
});

test('空列表：窗口/偏移/索引全为零或 -1，不越界', () => {
  const empty = [];
  check(w.totalHeight(empty, metrics100) === 0, '空列表总高应为 0');
  check(w.offsetBefore(empty, 3, metrics100) === 0, '空列表累计偏移应为 0');
  check(w.indexAtOffset(empty, 500, metrics100) === -1, '空列表索引应为 -1');
  check(w.indexOfStepSeq(empty, 1) === -1, '空列表按 seq 找不到');
  const range = w.computeStepWindow({
    steps: empty,
    scrolledPast: 0,
    viewportHeight: 600,
    metrics: metrics100,
  });
  check(range.start === 0 && range.end === 0, '空列表窗口应为 [0,0)');
  check(range.topSpacer === 0 && range.bottomSpacer === 0, '空列表不应有 spacer');
  check(range.fullRender === false, '空列表不是全量渲染语义');
});

test('单步：总高 = 行距，短会话走全量渲染（无 spacer）', () => {
  const steps = makeSteps(1);
  check(w.totalHeight(steps, metrics100) === 100, '单步总高应为 100');
  const full = w.computeStepWindow({
    steps,
    scrolledPast: 0,
    viewportHeight: 600,
    metrics: metrics100,
  });
  check(full.fullRender === true, '1 步 <= 60 应全量渲染');
  check(full.start === 0 && full.end === 1, '全量窗口应覆盖唯一一行');
  check(full.topSpacer === 0 && full.bottomSpacer === 0, '全量渲染不挂 spacer');
  // 关掉全量阈值后真正走窗口算法
  const win = w.computeStepWindow({
    steps,
    scrolledPast: 0,
    viewportHeight: 600,
    metrics: metrics100,
    fullRenderBelow: 0,
  });
  check(win.fullRender === false, '阈值 0 时不应全量');
  check(win.start === 0 && win.end === 1, '单步窗口应覆盖 [0,1)');
});

test('偏移/索引：累计行距与 indexAtOffset 互逆，坏值回退', () => {
  const steps = makeSteps(10);
  check(w.offsetBefore(steps, 0, metrics100) === 0, '第 0 行偏移为 0');
  check(w.offsetBefore(steps, 3, metrics100) === 300, '第 3 行偏移应为 300');
  check(w.offsetBefore(steps, 10, metrics100) === 1000, '末行之后 = 总高');
  check(w.offsetBefore(steps, 99, metrics100) === 1000, '越界索引钳到总高');
  check(w.indexAtOffset(steps, 0, metrics100) === 0, '偏移 0 落第 0 行');
  check(w.indexAtOffset(steps, 250, metrics100) === 2, '偏移 250 落第 2 行');
  check(w.indexAtOffset(steps, 300, metrics100) === 3, '行边界落下一行');
  check(w.indexAtOffset(steps, -20, metrics100) === 0, '负偏移钳到首行');
  check(w.indexAtOffset(steps, 1e9, metrics100) === 9, '超界偏移钳到末行');
  check(w.indexAtOffset(steps, NaN, metrics100) === 0, 'NaN 偏移回退到首行');
  check(w.indexOfStepSeq(steps, 4) === 3, 'seq=4 应是索引 3');
  check(w.indexOfStepSeq(steps, 99) === -1, '不存在的 seq → -1');
  check(w.indexOfStepSeq(steps, null) === -1, '非法 seq → -1');
});

test('测量修正：pitchBySeq 覆盖估算，未测量行继续走估算', () => {
  const steps = makeSteps(10);
  const measured = new Map([[5, 200]]);
  const metrics = { pitchBySeq: measured, estimatePitch: 100 };
  check(w.pitchAt(steps, 4, metrics) === 200, 'seq=5 应取测得行距');
  check(w.pitchAt(steps, 3, metrics) === 100, '未测量行走估算');
  check(w.totalHeight(steps, metrics) === 1100, '总高应含被修正的那一行');
  check(w.pitchAt([], 0, metrics) === 0, '空列表 pitchAt 应为 0');
});

test('窗口边界：中间滚动位置的 start/end 与上下 spacer 守恒', () => {
  const steps = makeSteps(1000);
  const range = w.computeStepWindow({
    steps,
    scrolledPast: 50_000,
    viewportHeight: 600,
    metrics: metrics100,
    overscanPx: 480,
  });
  check(range.fullRender === false, '1000 步不应全量渲染');
  // 视口窗口 = [49120, 51680]（上下各 480 overscan）→ 行 495..511
  check(range.start >= 490 && range.start <= 496, `start 应落在 overscan 起点附近，实际 ${range.start}`);
  check(range.end > range.start && range.end <= 1000, 'end 应在 (start,1000]');
  check(range.start <= 495 && range.end >= 511, '视口内 495..510 必须都被覆盖');
  const rendered = (range.end - range.start) * 100;
  check(
    range.topSpacer + rendered + range.bottomSpacer === range.totalHeight,
    `spacer 守恒失败：${range.topSpacer}+${rendered}+${range.bottomSpacer} != ${range.totalHeight}`,
  );
  check(range.totalHeight === 100_000, '10 万总高');
  check(range.topSpacer === range.start * 100, 'topSpacer = start × pitch');
});

test('窗口边界：列表起点在视口下方（负 scrolledPast）仍从首行开始', () => {
  const steps = makeSteps(1000);
  const range = w.computeStepWindow({
    steps,
    scrolledPast: -300,
    viewportHeight: 600,
    metrics: metrics100,
    overscanPx: 480,
  });
  check(range.start === 0, '负位移应从首行开始');
  check(range.end >= 8, '应覆盖到视口底（-300+600+480=780 → 第 7 行）');
  check(range.topSpacer === 0, '首行前无 spacer');
  check(range.topSpacer + (range.end - range.start) * 100 + range.bottomSpacer === range.totalHeight, '守恒');
});

test('窗口边界：默认阈值下 <=60 步全量渲染，61 步开始窗口化', () => {
  const sixty = makeSteps(60);
  const full = w.computeStepWindow({
    steps: sixty,
    scrolledPast: 1000,
    viewportHeight: 600,
    metrics: metrics100,
  });
  check(full.fullRender === true && full.start === 0 && full.end === 60, '60 步应全量');
  check(full.topSpacer === 0 && full.bottomSpacer === 0, '全量不应有 spacer');
  const sixtyOne = makeSteps(61);
  const win = w.computeStepWindow({
    steps: sixtyOne,
    scrolledPast: 5000,
    viewportHeight: 600,
    metrics: metrics100,
  });
  check(win.fullRender === false, '61 步应窗口化');
  check(win.totalHeight === 6100, '61 步总高 6100');
  check(win.topSpacer + (win.end - win.start) * 100 + win.bottomSpacer === win.totalHeight, '守恒');
});

test('锚点：pinIndex 不在自然窗口内时改渲染以它为中心的一屏', () => {
  const steps = makeSteps(1000);
  const natural = w.computeStepWindow({
    steps,
    scrolledPast: 0,
    viewportHeight: 600,
    metrics: metrics100,
    overscanPx: 480,
  });
  check(natural.start === 0, '顶部自然窗口从 0 开始');
  const pinned = w.computeStepWindow({
    steps,
    scrolledPast: 0,
    viewportHeight: 600,
    metrics: metrics100,
    overscanPx: 480,
    pinIndex: 900,
  });
  check(pinned.start <= 900 && pinned.end > 900, '目标行必须落进窗口（否则 DOM 里没有它）');
  check(pinned.topSpacer === pinned.start * 100, 'pin 窗口的 topSpacer 仍按 start 算');
  check(
    pinned.topSpacer + (pinned.end - pinned.start) * 100 + pinned.bottomSpacer === pinned.totalHeight,
    'pin 窗口也守恒',
  );
  // 目标已在自然窗口内 → 窗口不变
  const inWindow = w.computeStepWindow({
    steps,
    scrolledPast: 0,
    viewportHeight: 600,
    metrics: metrics100,
    overscanPx: 480,
    pinIndex: 5,
  });
  check(inWindow.start === natural.start && inWindow.end === natural.end, '目标在窗口内不应改窗口');
  // 最后一行也能被 pin 到
  const last = w.computeStepWindow({
    steps,
    scrolledPast: 0,
    viewportHeight: 600,
    metrics: metrics100,
    overscanPx: 480,
    pinIndex: 999,
  });
  check(last.start <= 999 && last.end === 1000, '末行应落进窗口且 end=count');
});

test('windowAroundIndex：首/末/越界索引都钳得住', () => {
  const steps = makeSteps(1000);
  const atZero = w.windowAroundIndex({ steps, index: 0, viewportHeight: 600, metrics: metrics100 });
  check(atZero.start === 0 && atZero.end > 0, '索引 0 从首行开始');
  const atLast = w.windowAroundIndex({ steps, index: 999, viewportHeight: 600, metrics: metrics100 });
  check(atLast.start <= 999 && atLast.end === 1000, '末行索引 end=count');
  const over = w.windowAroundIndex({ steps, index: 5000, viewportHeight: 600, metrics: metrics100 });
  check(over.start <= 999 && over.end === 1000, '越界索引钳到末行');
  const under = w.windowAroundIndex({ steps, index: -5, viewportHeight: 600, metrics: metrics100 });
  check(under.start === 0, '负索引钳到首行');
  const empty = w.windowAroundIndex({ steps: [], index: 3, viewportHeight: 600, metrics: metrics100 });
  check(empty.start === 0 && empty.end === 0, '空列表窗口为空');
});

test('extraAbove：点「显示更早」往上多渲染，end 不变、守恒不变', () => {
  const steps = makeSteps(1000);
  const base = w.computeStepWindow({
    steps,
    scrolledPast: 50_000,
    viewportHeight: 600,
    metrics: metrics100,
    overscanPx: 480,
  });
  const older = w.computeStepWindow({
    steps,
    scrolledPast: 50_000,
    viewportHeight: 600,
    metrics: metrics100,
    overscanPx: 480,
    extraAbove: w.SHOW_OLDER_BATCH,
  });
  check(older.start === Math.max(0, base.start - w.SHOW_OLDER_BATCH), 'start 应上移一批');
  check(older.end === base.end, 'end 不变（只往上看）');
  check(
    older.topSpacer + (older.end - older.start) * 100 + older.bottomSpacer === older.totalHeight,
    '展开后仍守恒',
  );
  check(w.SHOW_OLDER_BATCH > 0, '批量应为正');
});

test('底部锚定：isNearBottom / bottomScrollTop / maxScrolledPast', () => {
  check(w.isNearBottom(400, 1000, 600) === true, '刚好贴底应为 true');
  check(w.isNearBottom(300, 1000, 600, 32) === false, '离底 100px 超过阈值 32 → false');
  check(w.isNearBottom(380, 1000, 600, 32) === true, '离底 20px 在阈值内 → true');
  check(w.isNearBottom(450, 1000, 600) === true, '过滚也算贴底');
  check(w.isNearBottom(0, 500, 600) === true, '内容比视口矮 → 天然贴底');
  check(w.isNearBottom(NaN, NaN, NaN) === true, '坏值回退成 0/0/0 → 贴底（安全侧）');
  check(w.bottomScrollTop(1000, 600) === 400, '贴底 scrollTop = 高度 - 视口');
  check(w.bottomScrollTop(500, 600) === 0, '内容比视口矮 → 0');
  check(w.bottomScrollTop(NaN, 600) === 0, '坏值回退 0');
  check(w.maxScrolledPast(1000, 600) === 400, '最大位移 = 总高 - 视口');
  check(w.maxScrolledPast(100, 600) === 0, '内容更矮 → 0');
});

test('测量修正：nextEstimatePitch 中位数 + 抖动闸 + 坏值', () => {
  check(w.nextEstimatePitch(100, []) === 100, '无样本保持原值');
  check(w.nextEstimatePitch(100, [120, 118, 122, 119, 121]) === 120, '取中位数');
  check(w.nextEstimatePitch(100, [101, 102]) === 100, '差值 < 3px 不更新（防测量自激）');
  check(w.nextEstimatePitch(100, [150]) === 150, '单样本且差值足够 → 更新');
  check(w.nextEstimatePitch(NaN, [90]) === 90, '坏基准 → 默认后仍按样本更新');
  check(w.nextEstimatePitch(100, [NaN, -1, undefined]) === 100, '全坏样本保持原值');
  check(w.nextEstimatePitch(100, [0]) === 100, '0 视为无效样本（不把行距压到 0）');
});

test('estimateRowGap：从「行距 - 行高」的中位数反推 space-y 间距', () => {
  check(w.estimateRowGap([]) === 0, '无样本 → 0');
  check(w.estimateRowGap([{ height: 80, pitch: 100 }, { height: 90, pitch: 110 }]) === 20, '间距应为 20');
  check(w.estimateRowGap([{ height: 120, pitch: 100 }]) === 0, '负间距不参与（钳 0）');
  check(w.estimateRowGap([{ height: 80, pitch: NaN }]) === 0, '坏样本忽略');
});

test('超多步（5000）：窗口有界，守恒成立，全量阈值之外', () => {
  const steps = makeSteps(5000);
  const range = w.computeStepWindow({
    steps,
    scrolledPast: 250_000,
    viewportHeight: 800,
    metrics: metrics100,
    overscanPx: 480,
  });
  check(range.totalHeight === 500_000, '总高 50 万');
  check(range.end - range.start <= 25, `窗口应收敛到一屏量级，实际 ${range.end - range.start} 行`);
  check(range.start <= 2500 && range.end >= 2501, '中间位置应覆盖 2500 行附近');
  check(
    range.topSpacer + (range.end - range.start) * 100 + range.bottomSpacer === range.totalHeight,
    '超多步守恒',
  );
  // 贴底：末行必须在窗口内
  const bottom = w.computeStepWindow({
    steps,
    scrolledPast: w.maxScrolledPast(500_000, 800),
    viewportHeight: 800,
    metrics: metrics100,
    overscanPx: 480,
  });
  check(bottom.end === 5000, '贴底时窗口必须包含最后一行');
});

test('坏入参：steps 非数组 / scrolledPast 为 NaN 也不抛', () => {
  const bad = w.computeStepWindow({
    steps: null,
    scrolledPast: NaN,
    viewportHeight: NaN,
    metrics: { pitchBySeq: null, estimatePitch: NaN },
  });
  check(bad.start === 0 && bad.end === 0, '坏 steps 应退化成空窗口');
  const odd = w.computeStepWindow({
    steps: makeSteps(100),
    scrolledPast: 'x',
    viewportHeight: -1,
    metrics: undefined,
  });
  check(odd.start === 0 && odd.end > 0, '坏 displacement 应回退到首屏');
  check(odd.totalHeight > 0, '默认 metrics 仍能算总高');
});

test('文案：zh/en 键位一致且可取值', () => {
  const zh = Object.keys(texts.SESSION_WINDOWING_TEXTS.zh).sort();
  const en = Object.keys(texts.SESSION_WINDOWING_TEXTS.en).sort();
  check(zh.length === en.length, `键数量不一致 zh=${zh.length} en=${en.length}`);
  for (const key of zh) check(en.includes(key), `en 缺少键 ${key}`);
  check(texts.tSessionWindow('employee.window.loadOlder', 120).includes('120'), '应有剩余条数');
  check(texts.tSessionWindow('employee.window.loadOlder', 0).length > 0, '0 条也应有人话');
  check(texts.tSessionWindow('employee.window.loadOlderHint').length > 0, '提示文案不应为空');
});

test('静态护栏：SessionMessageList 走窗口函数，不再无条件全量 map', () => {
  const parts = readFileSync(resolve(here, 'SessionPaneParts.tsx'), 'utf8');
  check(!parts.includes('detail?.steps.map'), '不得再全量 detail?.steps.map');
  check(parts.includes('useSessionWindowing('), '必须挂窗口化 hook');
  check(parts.includes('windowing.visibleSteps.map'), '必须渲染窗口内的行');
  check(parts.includes('windowing.topSpacer'), '必须有顶部 spacer（窗口化证据）');
  check(parts.includes('windowing.bottomSpacer'), '必须有底部 spacer');
  check(parts.includes('windowing.showOlder'), '必须有「显示更早的消息」回退入口');
  check(parts.includes('data-step-seq={step.seq}'), '每行外层必须保留 data-step-seq');
  check(parts.includes('renderableSteps(detail)'), '必须按同一口径过滤可渲染行');
  check(!parts.includes('dangerouslySetInnerHTML'), '不得用 dangerouslySetInnerHTML');
  check(
    parts.includes("tSessionWindow('employee.window.loadOlder'"),
    '「显示更早」文案应走窗口化局部文案',
  );

  const view = readFileSync(resolve(here, 'session-windowing-view.ts'), 'utf8');
  check(view.includes('computeStepWindow('), 'hook 必须用纯函数算窗口');
  check(view.includes("'[data-step-seq]'"), 'hook 必须测量已渲染行的真实行距');
  check(view.includes('isNearBottom('), '必须用贴底判定');
  check(view.includes('bottomScrollTop('), '跟随底部必须用纯函数的贴底偏移');
  check(view.includes('pitchBySeq'), '测量结果必须回填到行距表');
  check(!view.includes('employee-stream-merge'), '窗口化不得改数据层/合并逻辑');
  check(!view.includes('dangerouslySetInnerHTML'), '不得用 dangerouslySetInnerHTML');

  const pure = readFileSync(resolve(here, 'session-windowing.ts'), 'utf8');
  check(!/from ['"]react['"]/.test(pure), '纯函数层不得 import react');
  check(!/from ['"]node:/.test(pure), '纯函数层不得 import node 模块');
  check(!/\bwindow\b|\bdocument\b/.test(pure), '纯函数层不得碰 window/document');
});


// ── 渲染层（内存替身，无 Electron）─────────────────────────────────────────
// 只把 React 的 useLayoutEffect 换成 no-op（server render 没有布局阶段），
// 其余 hooks 用真 React；SessionPaneParts 的所有依赖都按「最小替身」注入。
const React = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');

function loadTsxModule(file, deps) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
    },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`session-windowing selftest(render): ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

const reactStub = {
  __esModule: true,
  default: React.default ?? React,
  useState: React.useState,
  useEffect: React.useEffect,
  useMemo: React.useMemo,
  useCallback: React.useCallback,
  useRef: React.useRef,
  useLayoutEffect: () => {},
  createElement: React.createElement,
  Fragment: React.Fragment,
};
const lucideStub = new Proxy({}, { get: (_t, name) => () => React.createElement('svg', { 'data-icon': String(name) }) });
const uiStub = {
  cn: (...parts) => parts.filter(Boolean).join(' '),
  Button: (props) =>
    React.createElement(
      'button',
      { type: props.type, disabled: props.disabled, title: props.title, className: props.className },
      props.children,
    ),
  Input: () => null,
  Textarea: () => null,
  Popover: () => null,
  PopoverContent: () => null,
  PopoverTrigger: () => null,
};
const sessionTexts = { tEmployee: (key, ...args) => (args.length ? `${key}:${args[0]}` : key) };
const windowingView = loadTsModule(resolve(here, 'session-windowing-view.ts'), {
  react: reactStub,
  './model': {},
  './session-windowing': w,
});

// C8：`@` 引用纯函数层（SessionComposer 新接线）——真函数，只做静态渲染替身。
const mentionPure = loadTsModule(resolve(here, 'employee-mention.ts'));

const parts = loadTsxModule(resolve(here, 'SessionPaneParts.tsx'), {
  react: reactStub,
  'lucide-react': lucideStub,
  '../i18n': { formatLocaleDateTime: () => '01-01 00:00' },
  '../ui': uiStub,
  './api': {},
  './Avatar': { __esModule: true, default: () => null },
  './model': { formatArtifactSize: () => '' },
  './promptHistory': { readPromptHistory: () => [], pushPromptHistoryEntry: () => [], clearPromptHistoryEntry: () => {} },
  './PromptLibraryMenu': { PromptLibraryMenu: () => null },
  './OutboxPanel': { OutboxPanel: () => null },
  './useEmployeeOutbox': { useEmployeeOutbox: () => ({ items: [], sending: false, notice: null }) },
  './texts': sessionTexts,
  './artifact-preview': { ArtifactPreviewDialog: () => null },
  './LocalExecutionLink': { LocalExecutionLink: () => null },
  './session-windowing-view': windowingView,
  './session-windowing-texts': texts,
  // C8/C6（Wave 32）：审批卡时效与工具调用关联展示 —— 加载真模块（纯函数，零 React）。
  './approval-expiry': loadTsModule(resolve(here, 'approval-expiry.ts'), {
    '../i18n': { resolveRendererLocale: () => 'zh' },
  }),
  './approval-link': loadTsModule(resolve(here, 'approval-link.ts'), {
    '../i18n': { resolveRendererLocale: () => 'zh' },
  }),
  // Wave 32 另一切片（步骤提示）新接进来的模块：只依赖 ./texts，这里给它真模块，
  // 否则本 selftest 会在 SessionPaneParts 的 import 处就抛「未注入依赖」。
  './session-step-notice': loadTsModule(resolve(here, 'session-step-notice.ts'), {
    './texts': sessionTexts,
  }),
  // 同一切片的折叠账本纯模块（零依赖）。
  './session-context-fold': loadTsModule(resolve(here, 'session-context-fold.ts')),
  './artifact-actions': loadTsModule(resolve(here, 'artifact-actions.ts'), {
    './artifact-texts': loadTsModule(resolve(here, 'artifact-texts.ts'), {
      '../i18n': { resolveRendererLocale: () => 'zh' },
    }),
  }),
  './artifact-texts': loadTsModule(resolve(here, 'artifact-texts.ts'), {
    '../i18n': { resolveRendererLocale: () => 'zh' },
  }),
  './artifact-reveal-texts': loadTsModule(resolve(here, 'artifact-reveal-texts.ts'), {
    '../i18n': { resolveRendererLocale: () => 'zh' },
  }),
  // C5 切片 A：SessionComposer 新挂的「附上本地文本」（只做静态渲染，给最小替身）。
  './employee-local-attachment-hook': {
    useEmployeeLocalAttachment: () => ({
      attaching: false,
      notice: null,
      attach: async () => {},
      dismiss: () => {},
    }),
  },
  './employee-local-attachment-texts': {
    tLocalAttachment: (key) => key,
  },
  // C8：SessionComposer 新挂的 `@` 引用（候选浮层在内存替身里只做静态渲染）。
  './employee-mention': mentionPure,
  './employee-mention-texts': loadTsModule(resolve(here, 'employee-mention-texts.ts'), {
    '../i18n': { resolveRendererLocale: () => 'zh' },
    './employee-mention': mentionPure,
  }),
  './EmployeeMentionPopover': { EmployeeMentionPopover: () => null },
  // C16：SessionMessageList 挂「本轮交付物」摘要条与 step 徽标（只做静态渲染替身）。
  './session-deliverables-badge': {
    bridgeAvailable: () => false,
    fetchSessionDeliverables: async () => ({ state: 'unwired', snapshot: null }),
    describeSessionDeliverablesStrip: () => ({
      visible: false,
      state: 'idle',
      headline: '',
      rows: [],
      truncatedNote: null,
      detailHint: '',
    }),
    deliverableBadgesBySeq: () => new Map(),
  },
  './session-deliverables-texts': { tSessionDeliverables: (key) => key },
});

function makeDetail(count) {
  const steps = [];
  for (let i = 1; i <= count; i += 1) {
    steps.push({
      id: `s${i}`,
      seq: i,
      role: i % 2 === 0 ? 'assistant' : 'user',
      content: `第 ${i} 条消息正文`,
      summary: null,
      createdAt: null,
    });
  }
  return {
    session: {
      id: 'sess-1',
      status: 'succeeded',
      title: '窗口化渲染',
      summary: null,
      errorMessage: null,
      waitingFor: null,
    },
    steps,
    toolCalls: [],
    childrenCount: 0,
  };
}

function renderList(detail) {
  return renderToStaticMarkup(
    React.createElement(parts.SessionMessageList, {
      detail,
      status: null,
      employeeName: '小安',
      highlightSeq: null,
      scrollRef: { current: null },
      focusSeq: null,
      sessionKey: 'sess-1',
    }),
  );
}

test('渲染（内存替身）：200 步只渲染一屏 + 顶部 spacer + 「显示更早」', () => {
  const markup = renderList(makeDetail(200));
  const rows = (markup.match(/data-step-seq=/g) || []).length;
  check(rows > 0, '至少要渲染一行');
  check(rows < 200, `200 步不应全量渲染，实际渲染 ${rows} 行`);
  check(rows <= 20, `窗口应收敛到一屏量级，实际 ${rows} 行`);
  check(markup.includes('style="height:'), '应挂顶部 spacer 占位');
  check(markup.includes('显示更早的消息'), '应有「显示更早的消息」回退入口');
  check(markup.includes('还有 19'), '按钮应带未渲染条数');
  // 最后一条必须在窗口里（贴底锚定）
  check(markup.includes('data-step-seq="200"'), '贴底锚定：最后一步必须渲染');
  // 气泡与 data-highlighted 结构不变
  check(markup.includes('rounded-br-md'), '用户气泡样式应保留');
  check(markup.includes('data-step-seq="1"') === false, '第 1 步在窗口外（被 spacer 折叠）');
});

test('渲染（内存替身）：短会话全量渲染，无 spacer / 无「显示更早」', () => {
  const markup = renderList(makeDetail(3));
  const rows = (markup.match(/data-step-seq=/g) || []).length;
  check(rows === 3, `3 步应全部渲染，实际 ${rows}`);
  check(!markup.includes('显示更早的消息'), '短会话不应出现「显示更早」');
  check(!markup.includes('style="height:'), '短会话不应挂 spacer');
});

test('渲染（内存替身）：system/空正文仍被跳过，过滤后行序不乱', () => {
  const detail = makeDetail(2);
  detail.steps.push({ id: 'sys', seq: 3, role: 'system', content: '系统提示', summary: null, createdAt: null });
  detail.steps.push({ id: 'empty', seq: 4, role: 'assistant', content: null, summary: null, createdAt: null });
  const markup = renderList(detail);
  check(!markup.includes('data-step-seq="3"'), 'system 步骤不应渲染');
  check(!markup.includes('data-step-seq="4"'), '空正文步骤不应渲染');
  check((markup.match(/data-step-seq=/g) || []).length === 2, '只应渲染两条有效步骤');
});

console.log(`\nsession-windowing.selftest: ${passed} passed`);
