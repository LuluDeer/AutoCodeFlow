/** A4：conversation 实宽 → 自动收起状态机自测（纯函数 + LocalWorkbench 接线锚点）。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
let checks = 0;
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };

function loadTs(rel) {
  const file = resolve(here, rel);
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, () => {
    throw new Error('width-auto-collapse selftest: helper 必须保持零依赖（无 DOM / React / Electron）');
  });
  return mod.exports;
}

const m = loadTs('width-auto-collapse.ts');
const {
  CONVERSATION_AUTO_COLLAPSE_INSPECTOR_PX,
  CONVERSATION_AUTO_COLLAPSE_SIDEBAR_PX,
  HYSTERESIS,
  initialAutoCollapseState,
  applyConversationWidth,
  noteManualRestore,
  isAutoCollapsed,
  isAutoCollapseLatched,
} = m;

ok(typeof applyConversationWidth === 'function', '导出 applyConversationWidth');
ok(typeof noteManualRestore === 'function', '导出 noteManualRestore');
ok(typeof isAutoCollapsed === 'function', '导出 isAutoCollapsed');
ok(typeof initialAutoCollapseState === 'function', '导出 initialAutoCollapseState');
eq(CONVERSATION_AUTO_COLLAPSE_INSPECTOR_PX, 480, '阈值常量 inspector=480');
eq(CONVERSATION_AUTO_COLLAPSE_SIDEBAR_PX, 360, '阈值常量 sidebar=360');
ok(Number.isFinite(HYSTERESIS) && HYSTERESIS > 0, 'HYSTERESIS 为明确的正回差常量');

// ① 初始状态 + 阈值边界（严格小于才收；等于阈值不收）。
const initial = initialAutoCollapseState();
eq(isAutoCollapsed(initial, 'inspector'), false, '初始不收起 inspector');
eq(isAutoCollapsed(initial, 'sidebar'), false, '初始不收起 sidebar');
eq(initial.width, null, '初始未测量');

const at480 = applyConversationWidth(initialAutoCollapseState(), 480);
eq(isAutoCollapsed(at480, 'inspector'), false, '480 恰好等于阈值 → 不收 inspector');
eq(isAutoCollapsed(at480, 'sidebar'), false, '480 → 不收 sidebar');
const at479 = applyConversationWidth(initialAutoCollapseState(), 479);
eq(isAutoCollapsed(at479, 'inspector'), true, '479 → 收 inspector');
eq(isAutoCollapsed(at479, 'sidebar'), false, '479 → 尚不收 sidebar');
const at360 = applyConversationWidth(initialAutoCollapseState(), 360);
eq(isAutoCollapsed(at360, 'sidebar'), false, '360 恰好等于阈值 → 不收 sidebar');
eq(isAutoCollapsed(at360, 'inspector'), true, '360 → 收 inspector');
const at359 = applyConversationWidth(initialAutoCollapseState(), 359);
eq(isAutoCollapsed(at359, 'sidebar'), true, '359 → 收 sidebar');
eq(isAutoCollapsed(at359, 'inspector'), true, '359 → 收 inspector');
eq(isAutoCollapsed(applyConversationWidth(initialAutoCollapseState(), 1000), 'inspector'), false, '宽屏不触发');

// ② 只缩不自动恢复：拉宽/抖动都不能把自动收起的面板弹回来（latch 保持）。
let latched = applyConversationWidth(initialAutoCollapseState(), 479);
eq(isAutoCollapsed(latched, 'inspector'), true, '479 触发自动收起');
eq(isAutoCollapseLatched(latched, 'inspector'), true, '触发后 latch 置位');
latched = applyConversationWidth(latched, 1200);
eq(isAutoCollapsed(latched, 'inspector'), true, '拉宽到 1200 不自动恢复 inspector');
eq(isAutoCollapseLatched(latched, 'inspector'), true, 'latch 不因拉宽解除');
latched = applyConversationWidth(latched, 480);
eq(isAutoCollapsed(latched, 'inspector'), true, '回到阈值 480 也不自动恢复');
latched = applyConversationWidth(latched, 479);
eq(isAutoCollapsed(latched, 'inspector'), true, '再次跌破仍保持收起（不抖动）');

// ③ 回差：手动恢复后仍在回差带内 → 不再触发；要回到 threshold+HYSTERESIS 才重新武装。
let h = applyConversationWidth(initialAutoCollapseState(), 479);
h = noteManualRestore(h, 'inspector');
eq(isAutoCollapsed(h, 'inspector'), false, 'noteManualRestore 解除 collapsed');
eq(isAutoCollapseLatched(h, 'inspector'), false, 'noteManualRestore 解除 latch');
h = applyConversationWidth(h, 479);
eq(isAutoCollapsed(h, 'inspector'), false, '手动恢复后在阈值内不复触发（回差）');
h = applyConversationWidth(h, 480 + HYSTERESIS - 1);
eq(isAutoCollapsed(h, 'inspector'), false, '回差带内（未到 +HYSTERESIS）不重新武装');
h = applyConversationWidth(h, 480 + HYSTERESIS);
eq(h.inspector.armed, true, '回到 480+HYSTERESIS 重新武装');
h = applyConversationWidth(h, 479);
eq(isAutoCollapsed(h, 'inspector'), true, '重新武装后再跌破 → 可再次触发');

// ③-2 手动恢复后即使上一读数已被拉宽过（armed 曾被置 true），也要重新从回差带开始，
// 否则「点开 Inspector → 居中宽度变窄 → 立刻又被收回去」。
let wideBeforeRestore = applyConversationWidth(initialAutoCollapseState(), 479);
wideBeforeRestore = applyConversationWidth(wideBeforeRestore, 1200);
eq(wideBeforeRestore.inspector.armed, true, '拉宽到回差带以上已重新武装');
wideBeforeRestore = noteManualRestore(wideBeforeRestore, 'inspector');
eq(wideBeforeRestore.inspector.armed, false, '手动恢复后先置未武装（不能立即回弹）');
eq(isAutoCollapsed(applyConversationWidth(wideBeforeRestore, 479), 'inspector'), false,
  '手动恢复后同宽重测不会立刻再收起');

// ④ 手动恢复只解对应目标；两个目标互不串扰；可再次触发。
const both = applyConversationWidth(initialAutoCollapseState(), 300);
eq(isAutoCollapsed(both, 'inspector'), true, '300 → inspector 收起');
eq(isAutoCollapsed(both, 'sidebar'), true, '300 → sidebar 收起');
const afterInspector = noteManualRestore(both, 'inspector');
eq(isAutoCollapsed(afterInspector, 'inspector'), false, '仅恢复 inspector');
eq(isAutoCollapsed(afterInspector, 'sidebar'), true, 'sidebar 的 latch 不被 inspector 恢复误清');
eq(isAutoCollapseLatched(afterInspector, 'sidebar'), true, 'sidebar latch 仍在');
const afterSidebar = noteManualRestore(afterInspector, 'sidebar');
eq(isAutoCollapsed(afterSidebar, 'sidebar'), false, '再恢复 sidebar');
eq(isAutoCollapsed(afterSidebar, 'inspector'), false, 'inspector 仍为恢复态');

let again = noteManualRestore(applyConversationWidth(initialAutoCollapseState(), 479), 'inspector');
again = applyConversationWidth(again, 480 + HYSTERESIS); // 重新跨过回差带上沿
again = applyConversationWidth(again, 479);
eq(isAutoCollapsed(again, 'inspector'), true, '手动恢复 → 跨过回差带 → 再次触发');

// ⑤ 坏宽：NaN / Infinity / 负数 / 非 number 一律原样返回（同引用），不触发也不改宽度。
const fresh = initialAutoCollapseState();
for (const bad of [NaN, Infinity, -Infinity, -1, undefined, null, '479', {}, []]) {
  ok(applyConversationWidth(fresh, bad) === fresh, `坏宽 ${String(bad)} 不触发（同引用）`);
}
const collapsedForBad = applyConversationWidth(initialAutoCollapseState(), 479);
ok(applyConversationWidth(collapsedForBad, NaN) === collapsedForBad, '坏宽不改变已存在状态');
ok(applyConversationWidth(collapsedForBad, undefined) === collapsedForBad, 'undefined 不改变已存在状态');

// ⑥ 纯函数：不修改入参（冻结对象也能跑）。
const frozen = initialAutoCollapseState();
Object.freeze(frozen.inspector);
Object.freeze(frozen.sidebar);
Object.freeze(frozen);
ok(applyConversationWidth(frozen, 479).inspector.collapsed === true, '冻结入参可计算（无 mutation）');

// ⑦ LocalWorkbench 接线锚点：ResizeObserver（非 window.matchMedia 断点）+ 手动恢复调用。
const wb = readFileSync(resolve(here, '..', '..', 'pages', 'LocalWorkbench.tsx'), 'utf8');
ok(wb.includes("from '../local-agent/conversation/width-auto-collapse'"), 'LocalWorkbench 引入 width-auto-collapse');
ok(wb.includes('new ResizeObserver('), 'LocalWorkbench 用 ResizeObserver 读实宽');
ok(wb.includes('observer.disconnect()'), 'ResizeObserver cleanup 断连（StrictMode 安全）');
ok(wb.includes('applyConversationWidth('), 'LocalWorkbench 调 applyConversationWidth');
ok(wb.includes('noteManualRestore('), 'LocalWorkbench 有 noteManualRestore 手动恢复调用');
ok(wb.includes('restoreAutoCollapseLatch(\'sidebar\')'), 'wb-sidebar-toggle 路径解除 sidebar latch');
ok(wb.includes('restoreAutoCollapseLatch(\'inspector\')'), 'wb-inspector-toggle 路径解除 inspector latch');
ok(wb.includes('if (!active || fullView.active)'), '只在 workbench active 且非 fullView 时启用观察');
ok(wb.includes('data-testid="wb-conversation-auto-collapse"'), '可观测 auto-collapse testid');
ok(wb.includes('data-auto-collapsed='), '可观测 data-auto-collapsed 属性');
ok(!wb.includes('matchMedia(\'(max-width: 480'), '480 阈值不是 matchMedia 断点');
ok(!wb.includes('matchMedia(\'(max-width: 360'), '360 阈值不是 matchMedia 断点');

console.log(`width-auto-collapse.selftest: ${checks} checks OK`);
