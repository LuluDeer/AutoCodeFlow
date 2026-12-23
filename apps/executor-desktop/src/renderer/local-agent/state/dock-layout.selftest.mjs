/**
 * R31 D3 停靠算术自检：纯函数（360 门限 / 200 地板 / 4px 迟滞 / 80px 拖动关闭 /
 * 按 tab 宽度预设与独立持久化 key）+ 既有 1280 等价点迁移断言 + 接线源码锚点。
 * 运行：node apps/executor-desktop/src/renderer/local-agent/state/dock-layout.selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
let checks = 0;
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };
const near = (got, want, msg) => {
  checks += 1;
  assert.ok(Math.abs(got - want) < 1e-6, `${msg}（got ${got}, want ${want}）`);
};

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
    throw new Error('dock-layout selftest: 停靠算术模块必须零依赖（无 React / DOM / Electron）');
  });
  return mod.exports;
}

const m = loadTs('dock-layout.ts');
const {
  DOCK_CENTER_MIN_USABLE_WIDTH,
  DOCK_CENTER_FLOOR_WIDTH,
  DOCK_HYSTERESIS_PX,
  DOCK_CLOSE_DRAG_OVERSHOOT_PX,
  DOCK_HANDLE_WIDTH_PX,
  DOCK_LEGACY_WIDTH_STORAGE_KEY,
  DOCK_PANE_KINDS,
  DOCK_WIDTH_PRESETS,
  dockWidthPresetOf,
  dockWidthStorageKeyOf,
  clampDockWidth,
  readStoredDockWidth,
  writeStoredDockWidth,
  availableDockWidthOf,
  resolveDockedPaneWidth,
  resolveDockGeometry,
  evaluateDockVisibility,
  stepDockDrag,
} = m;

// ① 常量口径：360 门限 / 200 地板 / 4px 迟滞 / >80 拖动关闭 / 4px 把手列。
eq(DOCK_CENTER_MIN_USABLE_WIDTH, 360, 'center 停靠门限 360');
eq(DOCK_CENTER_FLOOR_WIDTH, 200, 'center 地板 200');
eq(DOCK_HYSTERESIS_PX, 4, '迟滞带 4px');
eq(DOCK_CLOSE_DRAG_OVERSHOOT_PX, 80, '拖动关闭阈值 80px');
eq(DOCK_HANDLE_WIDTH_PX, 4, '把手列宽 4px（与 grid 的 4px 列一致）');
eq(DOCK_LEGACY_WIDTH_STORAGE_KEY, 'acf-wb-inspector-width', '旧 key 保持可读作 overview 迁移回落');

// ② 按 inspector tab / 内容类型的宽度预设 + 独立持久化 key。
for (const kind of ['overview', 'execution', 'files', 'artifacts', 'approvals', 'subagents', 'git', 'terminal']) {
  ok(DOCK_PANE_KINDS.includes(kind), `预设包含 ${kind}`);
  const preset = dockWidthPresetOf(kind);
  ok(Number.isFinite(preset.minWidth) && preset.minWidth > 0, `${kind} min 有效`);
  ok(Number.isFinite(preset.maxWidth) && preset.maxWidth >= preset.minWidth, `${kind} max 有效`);
  ok(
    preset.defaultWidth >= preset.minWidth && preset.defaultWidth <= preset.maxWidth,
    `${kind} default 落在 [min,max]`,
  );
  eq(preset.storageKey, `acf-wb-dock-width:${kind}`, `${kind} 独立持久化 key`);
  eq(dockWidthStorageKeyOf(kind), preset.storageKey, `${kind} key helper 一致`);
  eq(clampDockWidth(kind, Number.NaN), preset.defaultWidth, `${kind} 坏值回落 default`);
}
const keys = DOCK_PANE_KINDS.map((kind) => DOCK_WIDTH_PRESETS[kind].storageKey);
eq(new Set(keys).size, keys.length, '所有 tab 的持久化 key 互不相同');
ok(dockWidthPresetOf('files').defaultWidth > dockWidthPresetOf('overview').defaultWidth, 'files 预设比 overview 更宽');
eq(dockWidthPresetOf('subagents').storageKey, 'acf-wb-dock-width:subagents', 'subagents 独立 key');
eq(dockWidthPresetOf('git').storageKey, 'acf-wb-dock-width:git', 'git 独立 key');
eq(dockWidthPresetOf('terminal').storageKey, 'acf-wb-dock-width:terminal', 'terminal 独立 key');
eq(dockWidthPresetOf('unknown-kind').storageKey, 'acf-wb-dock-width:overview', '未知 kind 回落 overview');

function fakeStorage(seed = []) {
  const map = new Map(seed);
  return {
    map,
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
  };
}

const store = fakeStorage();
eq(readStoredDockWidth('files', store), dockWidthPresetOf('files').defaultWidth, 'files 无存储读 default');
eq(writeStoredDockWidth('files', 500, store), 500, 'files 写 500');
eq(readStoredDockWidth('files', store), 500, 'files 读回 500');
eq(readStoredDockWidth('overview', store), 360, '写 files 不影响 overview 宽度');
eq(readStoredDockWidth('subagents', store), 360, '写 files 不影响 subagents 宽度');
ok(store.map.has('acf-wb-dock-width:files'), 'files 写自己的 key');
ok(!store.map.has('acf-wb-dock-width:overview'), 'files 写不碰 overview key');
eq(writeStoredDockWidth('subagents', 420, store), 420, 'subagents 写 420');
eq(readStoredDockWidth('files', store), 500, '写 subagents 不影响 files');
eq(readStoredDockWidth('subagents', store), 420, 'subagents 读回 420');
eq(writeStoredDockWidth('subagents', 9999, store), dockWidthPresetOf('subagents').maxWidth, '写入夹到 max');
eq(writeStoredDockWidth('files', 1, store), dockWidthPresetOf('files').minWidth, '写入夹到 min');

const legacyStore = fakeStorage([['acf-wb-inspector-width', '440']]);
eq(readStoredDockWidth('overview', legacyStore), 440, '旧单一 key 迁移为 overview 宽度');
eq(readStoredDockWidth('files', legacyStore), 420, '旧 key 不污染 files 预设');
legacyStore.setItem('acf-wb-dock-width:overview', '480');
eq(readStoredDockWidth('overview', legacyStore), 480, 'per-tab key 优先于旧 key');
eq(readStoredDockWidth('files', fakeStorage([['acf-wb-dock-width:files', 'abc']])), 420, '坏值回落 default');
eq(readStoredDockWidth('files', { getItem() { throw new Error('denied'); }, setItem() {} }), 420, '读异常回落 default');
writeStoredDockWidth('files', 500, { getItem() { return null; }, setItem() { throw new Error('denied'); } });

// ③ 几何算术：容器宽 − rail − 把手 = center + 右栏；右栏让位后 center 剩余 ≥360。
eq(
  availableDockWidthOf({ containerWidth: 1280, railInline: true, railWidth: 256 }),
  1020,
  '1280 容器 − 256 rail − 4 把手 = 1020 可用',
);
eq(
  availableDockWidthOf({ containerWidth: 1280, railInline: false, railWidth: 256 }),
  1280,
  'rail 折叠时不扣 rail',
);
eq(availableDockWidthOf({ containerWidth: Number.NaN, railInline: true, railWidth: 256 }), 0, '坏容器宽 → 0');

const at1280 = resolveDockGeometry({
  containerWidth: 1280, railInline: true, railWidth: 256,
  desiredWidth: 360, minWidth: 300, maxWidth: 680,
});
eq(at1280.availableWidth, 1020, '1280 availableWidth');
eq(at1280.contentWidth, 1016, '1280 再扣右栏 4px 把手 = 1016');
eq(at1280.paneWidth, 360, '1280 右栏保持默认 360');
eq(at1280.centerWidth, 656, '1280 center 剩余 656');
eq(evaluateDockVisibility(at1280.centerWidth, false), true, '1280 默认宽度下停靠（既有期望不回归）');
const at1440 = resolveDockGeometry({
  containerWidth: 1440, railInline: true, railWidth: 256,
  desiredWidth: 360, minWidth: 300, maxWidth: 680,
});
eq(at1440.centerWidth, 816, '1440 center 剩余 816 → 停靠');
eq(evaluateDockVisibility(at1440.centerWidth, false), true, '1440 停靠（既有期望不回归）');

const geometryAt = (containerWidth, desiredWidth = 360) => resolveDockGeometry({
  containerWidth, railInline: true, railWidth: 256,
  desiredWidth, minWidth: 300, maxWidth: 680,
});
eq(geometryAt(1024).centerWidth, 400, '1024 center 剩余 400');
eq(geometryAt(984).centerWidth, 360, '984 恰为 center 360 边界');
eq(geometryAt(988).centerWidth, 364, '988 恰为 360+4 边界');
eq(geometryAt(970).centerWidth, 360, '右栏先让到 346 仍保 center 360');
eq(geometryAt(924).centerWidth, 360, '924 右栏已到 min 300、center 仍 360');
eq(geometryAt(923).centerWidth, 359, '923 右栏钉 min、center 359（<360）');

// ④ 360 门限 + 4px 迟滞双向（带回 [360,364) 保持 wasDocked）。
eq(evaluateDockVisibility(364, false), true, '抽屉态 center=364 → 停靠（360+4）');
eq(evaluateDockVisibility(360, true), true, '停靠态 center=360 → 保持停靠（≥360）');
eq(evaluateDockVisibility(360, false), false, '抽屉态 center=360 → 不提前弹回（迟滞）');
eq(evaluateDockVisibility(359.999, true), false, '停靠态 center<360 → 立即退抽屉');
eq(evaluateDockVisibility(359, false), false, '抽屉态 center<360 → 不停靠');
for (const center of [360, 361, 362, 363, 363.999]) {
  eq(evaluateDockVisibility(center, true), true, `带回 ${center}：停靠态保持`);
  eq(evaluateDockVisibility(center, false), false, `带回 ${center}：抽屉态保持`);
}
eq(evaluateDockVisibility(Number.NaN, true), false, '坏 center 宽 → 不停靠');

let wasDocked = false;
const walk = [];
for (const center of [363, 364, 361, 360, 359, 360, 363, 364]) {
  wasDocked = evaluateDockVisibility(center, wasDocked);
  walk.push(wasDocked);
}
eq(walk, [false, true, true, true, false, false, false, true], '迟滞状态机双向抖动不翻转（363→364→…→364）');

// ⑤ 200 地板 + 让位顺序：右栏先让 → center 让到 200 → 再按比例缩，不塌 0。
eq(resolveDockedPaneWidth(700, 420, 300), 340, '右栏先让：content 700 时右栏 340、center 360');
eq(resolveDockedPaneWidth(660, 420, 300), 300, '右栏让到 min 300 时 center=360');
eq(resolveDockedPaneWidth(600, 420, 300), 300, '右栏钉 min、center 让到 300');
eq(resolveDockedPaneWidth(500, 420, 300), 300, 'content=min+200：center 地板 200');
near(500 - resolveDockedPaneWidth(500, 420, 300), 200, '200 地板处 center 恰好 200');
const belowFloor = resolveDockedPaneWidth(499, 420, 300);
ok(belowFloor > 0 && belowFloor < 300, '低于 min+200：右栏按比例缩、不塌 0');
near(499 - belowFloor, (499 * 200) / 500, '低于地板后 center 按比例缩');
ok(resolveDockedPaneWidth(100, 420, 300) > 0, '极窄仍有正宽（谁都不塌到 0）');
eq(resolveDockedPaneWidth(0, 420, 300), 0, '0 宽 → 0');
const floorGeom = resolveDockGeometry({
  containerWidth: 764, railInline: true, railWidth: 256,
  desiredWidth: 420, minWidth: 300, maxWidth: 680,
});
eq(floorGeom.contentWidth, 500, '764 容器 → content 500 = min 300 + 地板 200');
eq(floorGeom.paneWidth, 300, '地板点右栏=min 300');
eq(floorGeom.centerWidth, 200, '地板点 center=200');
eq(evaluateDockVisibility(floorGeom.centerWidth, true), false, 'center 200 <360 → 退抽屉（地板不是停靠门限）');

// ⑥ 拖动关闭：越过 min 的累计越界量严格 >80px 才关闭（=80 不关闭）。
const dragBase = { minWidth: 300, maxWidth: 680 };
eq(stepDockDrag({ ...dragBase, width: 300, deltaPx: 80 }).close, false, '越界 80px 不关闭');
eq(stepDockDrag({ ...dragBase, width: 300, deltaPx: 81 }).close, true, '越界 81px（>80）关闭');
let drag = { width: 300, overshootPx: 0 };
let closedAt = 0;
for (let i = 1; i <= 9; i += 1) {
  const step = stepDockDrag({ ...dragBase, width: drag.width, deltaPx: 10, overshootPx: drag.overshootPx });
  drag = { width: step.width, overshootPx: step.overshootPx };
  if (step.close) { closedAt = i; break; }
}
eq(closedAt, 9, '连续小幅拖动累计 9×10=90px 才关闭（8×10=80 不关）');
const drag8 = stepDockDrag({ ...dragBase, width: 300, deltaPx: 80, overshootPx: 0 });
eq(drag8.overshootPx, 80, '累计越界量 80 保留但不关闭');
eq(drag8.width, 300, '未关闭时宽度钉在 min');
const fromWider = stepDockDrag({ ...dragBase, width: 360, deltaPx: 140, overshootPx: 0 });
eq(fromWider.close, false, '从 360 拖到 220：越界恰 80 不关闭');
eq(fromWider.width, 300, '未关闭时宽度夹到 min');
eq(stepDockDrag({ ...dragBase, width: fromWider.width, deltaPx: 1, overshootPx: fromWider.overshootPx }).close, true, '再越界 1px 即关闭');
const back = stepDockDrag({ ...dragBase, width: 300, deltaPx: -20, overshootPx: 70 });
eq(back.width, 320, '反向拖回：宽度增大');
eq(back.overshootPx, 0, '反向拖回：越界量清零');
eq(back.close, false, '反向拖回不关闭');
eq(stepDockDrag({ ...dragBase, width: 300, deltaPx: -1000 }).width, 680, '反向拖回夹到 max');
eq(stepDockDrag({ ...dragBase, width: 300, deltaPx: 0 }).close, false, '0 增量不关闭');
const frozenDrag = Object.freeze({ ...dragBase, width: 300, deltaPx: 81 });
eq(stepDockDrag(frozenDrag).close, true, '冻结入参可计算（无 mutation）');

// ⑦ 接线锚点：Shell 用实测容器宽 + 迟滞 + 拖动关闭 + 每 tab 持久化；页面函数不再用 1280。
const shellSrc = readFileSync(resolve(here, '..', '..', 'pages', 'LocalWorkbenchShell.tsx'), 'utf8');
const pageSrc = readFileSync(resolve(here, '..', '..', 'pages', 'LocalWorkbench.tsx'), 'utf8');
ok(shellSrc.includes("from '../local-agent/state/dock-layout'"), 'Shell 引入 dock-layout');
ok(shellSrc.includes('resolveDockGeometry('), 'Shell 调 resolveDockGeometry');
ok(shellSrc.includes('useWorkbenchContainerWidth('), 'Shell 实测 wb-grid 容器宽（ResizeObserver）');
ok(shellSrc.includes("document.querySelector<HTMLElement>('[data-testid=\"wb-grid\"]')"), '测量目标是 wb-grid');
ok(shellSrc.includes('new ResizeObserver('), '用 ResizeObserver 跟随窗口/面板变化');
ok(shellSrc.includes('observer.disconnect()'), 'ResizeObserver 清理断连');
ok(shellSrc.includes('stepDockDrag('), 'Shell 拖动接线 stepDockDrag');
ok(shellSrc.includes('writeStoredDockWidth('), 'Shell 写每 tab 持久化 key');
ok(shellSrc.includes('readStoredDockWidth('), 'Shell 读每 tab 持久化 key');
ok(shellSrc.includes('centerWidth: dockGeometry?.centerWidth'), 'Shell 把 center 剩余宽度喂给停靠布局');
ok(shellSrc.includes('wasDocked: dockWasDockedRef.current'), 'Shell 把上一帧停靠态喂给迟滞');
ok(shellSrc.includes('dockWasDockedRef.current = dock.docked'), 'Shell 记录本帧停靠态供下一帧迟滞');
ok(shellSrc.includes('closeInspectorByDrag'), 'Shell 拖动 >80 关闭 inspector');
ok(shellSrc.includes('dockGeometry.paneWidth'), 'Shell 停靠列用让位后的右栏宽度');

const fnStart = pageSrc.indexOf('export function workbenchDockLayoutOf');
const fnEnd = pageSrc.indexOf('export interface FilteredOutMainInput', fnStart);
ok(fnStart > 0 && fnEnd > fnStart, '找到 workbenchDockLayoutOf 源码区块');
const dockFn = pageSrc.slice(fnStart, fnEnd);
ok(dockFn.includes('evaluateDockVisibility('), 'workbenchDockLayoutOf 走纯算术迟滞判定');
ok(dockFn.includes('centerWidth'), 'workbenchDockLayoutOf 接受 centerWidth');
ok(dockFn.includes('wasDocked'), 'workbenchDockLayoutOf 接受 wasDocked');
ok(dockFn.includes('wideEnough'), 'workbenchDockLayoutOf 保留旧 wideEnough 兼容入参');
ok(!dockFn.includes('1280'), 'workbenchDockLayoutOf 不再内嵌 1280 视口数字');
ok(dockFn.includes('DOCK_CENTER_MIN_USABLE_WIDTH + DOCK_HYSTERESIS_PX'), '旧 wideEnough=true 映射到 360+4 等价算术点');

console.log(`dock-layout selftest: ${checks} checks passed`);
