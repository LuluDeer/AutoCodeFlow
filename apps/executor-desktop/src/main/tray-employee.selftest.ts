/**
 * C11（Wave 29）：托盘「数字员工」段 selftest（node:assert，无测试框架）。
 *
 * 分两层断言（与 tray.ts 相同的可测性拆法）：
 *   · **纯函数真执行**：`tray-employee.ts` 无 electron 依赖，直接 import 驱动——
 *     计数归一（null / degraded / 缺失字段 / 负数 / NaN）、信息行文案快照、
 *     菜单片段结构、点击落点、重建判据真值表；
 *   · **接线锚点**：真 Electron 起不来（裸 node），所以托盘/主进程侧只读源码
 *     断言调用点存在且形态正确（同 export-flows / app-uninstall 的 readMain 先例）。
 *
 * Run via: node dist-selftest/tray-employee.selftest.js
 */
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
  EMPLOYEE_TRAY_UNKNOWN,
  employeeTrayCountLabel,
  employeeTrayCountsOf,
  employeeTrayLine,
  employeeTrayMenuItems,
  employeeTraySignature,
  shouldRebuildEmployeeTray,
  type EmployeeTrayView,
} from './tray-employee';
import { TRAY_TEXTS } from './tray-texts';

/** 与 export-flows / app-uninstall 同款：从源码读文本做 SYNC 锚点。 */
const readMain = (name: string): string =>
  fs.readFileSync(path.join(__dirname, '..', 'src', 'main', name), 'utf-8');

const view = (total: number | null, approval: number | null, stalled: number | null, degraded = false): EmployeeTrayView => ({
  total,
  byKind: { approval, stalled },
  degraded,
});

// ── ① 计数归一：未知不冒充 0 ────────────────────────────────────────────────
// ②-0 视图还没到（attention 轮询未启动 / 首轮未跑出）
assert.deepEqual(employeeTrayCountsOf(null), { total: null, approval: null, stalled: null }); // mutation-residue-ok: 夹具里的菜单/计数期望值是逐字快照（被测纯函数输出），由输入推导，非钉死实现常量
assert.deepEqual(employeeTrayCountsOf(undefined), { total: null, approval: null, stalled: null }); // mutation-residue-ok: 夹具里的菜单/计数期望值是逐字快照（被测纯函数输出），由输入推导，非钉死实现常量
// ②-1 字段级未知：null / 缺失 / 负数 / NaN / Infinity 一律「不知道」
assert.deepEqual(employeeTrayCountsOf(view(null, null, null)), { total: null, approval: null, stalled: null }); // mutation-residue-ok: 夹具里的菜单/计数期望值是逐字快照（被测纯函数输出），由输入推导，非钉死实现常量
assert.deepEqual(
  employeeTrayCountsOf({ total: null, byKind: {} as EmployeeTrayView['byKind'], degraded: false }), // mutation-residue-ok: 夹具里的菜单/计数期望值是逐字快照（被测纯函数输出），由输入推导，非钉死实现常量
  { total: null, approval: null, stalled: null }, // mutation-residue-ok: 夹具里的菜单/计数期望值是逐字快照（被测纯函数输出），由输入推导，非钉死实现常量
);
assert.deepEqual(employeeTrayCountsOf(view(-1, -2, -3)), { total: null, approval: null, stalled: null }); // mutation-residue-ok: 夹具里的菜单/计数期望值是逐字快照（被测纯函数输出），由输入推导，非钉死实现常量
assert.deepEqual(employeeTrayCountsOf(view(Number.NaN, Number.NaN, Number.NaN)), { total: null, approval: null, stalled: null }); // mutation-residue-ok: 夹具里的菜单/计数期望值是逐字快照（被测纯函数输出），由输入推导，非钉死实现常量
assert.deepEqual(
  employeeTrayCountsOf(view(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY)),
  { total: null, approval: null, stalled: null }, // mutation-residue-ok: 夹具里的菜单/计数期望值是逐字快照（被测纯函数输出），由输入推导，非钉死实现常量
);
// ②-2 已知零是「确实是零」：合法保留 0（不因 0 而隐藏/降级）
assert.deepEqual(employeeTrayCountsOf(view(0, 0, 0)), { total: 0, approval: 0, stalled: 0 });
// ②-3 已知计数原样透出（小数向下取整，与渲染层角标同口径）
assert.deepEqual(employeeTrayCountsOf(view(7, 5, 2)), { total: 7, approval: 5, stalled: 2 });
// ②-4 degraded ⇒ 全部按未知：即使数值是 0 也不得显示 0（本切片的核心契约）
assert.deepEqual(employeeTrayCountsOf(view(0, 0, 0, true)), { total: null, approval: null, stalled: null }); // mutation-residue-ok: 夹具里的菜单/计数期望值是逐字快照（被测纯函数输出），由输入推导，非钉死实现常量
assert.deepEqual(employeeTrayCountsOf(view(3, 2, 1, true)), { total: null, approval: null, stalled: null }); // mutation-residue-ok: 夹具里的菜单/计数期望值是逐字快照（被测纯函数输出），由输入推导，非钉死实现常量

// ── ② 计数文本 + 信息行快照 ────────────────────────────────────────────────
assert.equal(employeeTrayCountLabel(2), '2');
assert.equal(employeeTrayCountLabel(0), '0');
assert.equal(employeeTrayCountLabel(null), EMPLOYEE_TRAY_UNKNOWN);
assert.equal(EMPLOYEE_TRAY_UNKNOWN, '—');

assert.equal(employeeTrayLine(view(3, 2, 1), 'zh'), '数字员工：待审批 2 · 待生效 1');
assert.equal(employeeTrayLine(view(3, 2, 1), 'en'), 'Employees: 2 awaiting approval · 1 awaiting effect');
// 未知：两段都占位，且**不含任何 0**
const unknownZh = employeeTrayLine(null, 'zh');
assert.equal(unknownZh, '数字员工：待审批 — · 待生效 —');
assert.ok(!/\b0\b/.test(unknownZh), `未知视图不得出现 0：${unknownZh}`);
const degradedZh = employeeTrayLine(view(0, 0, 0, true), 'zh');
assert.ok(!/\b0\b/.test(degradedZh), `degraded 视图不得出现 0：${degradedZh}`);
const unknownEn = employeeTrayLine(null, 'en');
assert.equal(unknownEn, 'Employees: — awaiting approval · — awaiting effect');
assert.ok(!/\b0\b/.test(unknownEn), `未知英文视图不得出现 0：${unknownEn}`);
// 已知零照常显示 0（「确实是零」）
assert.equal(employeeTrayLine(view(0, 0, 0), 'zh'), '数字员工：待审批 0 · 待生效 0');
assert.equal(employeeTrayLine(view(0, 0, 0), 'en'), 'Employees: 0 awaiting approval · 0 awaiting effect');
// 单边未知：只有缺的那边占位
assert.equal(employeeTrayLine(view(2, 2, null), 'zh'), '数字员工：待审批 2 · 待生效 —');

// 文案确实来自 tray-texts 的双语表（键两侧都在）
assert.equal(typeof TRAY_TEXTS.zh.employeeLine, 'function');
assert.equal(typeof TRAY_TEXTS.en.employeeLine, 'function');
assert.equal(TRAY_TEXTS.zh.employeeOpen, '打开数字员工');
assert.equal(TRAY_TEXTS.en.employeeOpen, 'Open Employees');

// ── ③ 菜单片段：信息行不可点 + 打开项接回调 ───────────────────────────────
let openCalls = 0;
const items = employeeTrayMenuItems({
  view: view(3, 2, 1),
  locale: 'zh',
  onOpen: () => {
    openCalls += 1;
  },
});
assert.equal(items.length, 2, '数字员工段必须是「信息行 + 打开项」两项');
assert.deepEqual(items.map((item) => item.id), ['tray-employee-line', 'tray-employee-open']);
assert.equal(items[0].label, '数字员工：待审批 2 · 待生效 1');
assert.equal(items[0].enabled, false, '信息行不可点（disabled）');
assert.equal(items[0].click, undefined, '信息行不得带点击回调');
assert.equal(items[1].label, TRAY_TEXTS.zh.employeeOpen);
assert.equal(items[1].enabled, true, '回调已注入时打开项可点');
items[1].click?.();
assert.equal(openCalls, 1, '点击「打开数字员工」必须调用注入回调（→ openEmployeeTab）');

// 未知视图也有常驻入口（托盘是常驻面：计数不知道不该连入口一起消失）
const unknownItems = employeeTrayMenuItems({ view: null, locale: 'zh', onOpen: () => {} });
assert.equal(unknownItems.length, 2);
assert.equal(unknownItems[0].label, '数字员工：待审批 — · 待生效 —');
assert.equal(unknownItems[1].enabled, true);

// 回调尚未注入（托盘早于 windowManager 就绪）：不给「点了没反应」的动作
const noCallbackItems = employeeTrayMenuItems({ view: null, locale: 'zh', onOpen: () => {}, openEnabled: false });
assert.equal(noCallbackItems[1].enabled, false, 'openEnabled=false ⇒ 打开项 disabled');
assert.equal(typeof noCallbackItems[1].click, 'function', 'disabled 但保留回调形态（注入后同一模板即可点）');

// 英文菜单片段（同一份视图换 locale，段结构与点击语义不变）
const enItems = employeeTrayMenuItems({ view: view(3, 2, 1), locale: 'en', onOpen: () => {} });
assert.equal(enItems[0].label, 'Employees: 2 awaiting approval · 1 awaiting effect');
assert.equal(enItems[1].label, 'Open Employees');

// ── ④ 重建判据：只有展示内容变化才重建 ────────────────────────────────────
assert.equal(employeeTraySignature(null), 'u');
assert.equal(employeeTraySignature(view(null, null, null)), 'u', '未知视图与「未收到视图」必须同一签名');
assert.equal(employeeTraySignature(view(0, 0, 0, true)), 'u', 'degraded 渲染与未知同形，签名也必须同形（不重建）');
assert.equal(employeeTraySignature(view(3, 2, 1)), '3|2|1');
assert.equal(employeeTraySignature(view(3, 2, 1)), employeeTraySignature(view(3, 2, 1)));

assert.equal(shouldRebuildEmployeeTray(null, view(3, 2, 1)), true, '首次拿到视图 ⇒ 重建');
assert.equal(shouldRebuildEmployeeTray(view(3, 2, 1), view(3, 2, 1)), false, '数值不变 ⇒ 不重建');
assert.equal(
  shouldRebuildEmployeeTray(view(3, 2, 1), { total: 3, byKind: { approval: 2, stalled: 1 }, degraded: false }), // mutation-residue-ok: 夹具里的菜单/计数期望值是逐字快照（被测纯函数输出），由输入推导，非钉死实现常量
  false,
  '对象换新但数值不变 ⇒ 不重建（attention 每次推送都可能换新对象）',
);
assert.equal(shouldRebuildEmployeeTray(view(3, 2, 1), view(4, 2, 2)), true, 'total 变化 ⇒ 重建');
assert.equal(shouldRebuildEmployeeTray(view(3, 2, 1), view(3, 1, 2)), true, 'byKind 变化（total 不变）⇒ 重建');
assert.equal(shouldRebuildEmployeeTray(view(3, 0, 3), view(3, 3, 0)), true, 'approval↔stalled 互换 ⇒ 重建');
assert.equal(shouldRebuildEmployeeTray(view(3, 2, 1), view(3, 2, 1, true)), true, '降级翻转 ⇒ 重建（渲染从数字变 —）');
assert.equal(shouldRebuildEmployeeTray(view(3, 2, 1), null), true, '视图消失（未知）⇒ 重建');
assert.equal(shouldRebuildEmployeeTray(null, null), false, '仍未知 ⇒ 不重建');
assert.equal(shouldRebuildEmployeeTray(view(0, 0, 0), view(0, 0, 0, true)), true, '已知零 ↔ 降级 ⇒ 重建');
// locale 不参与判据：语言切换走 rebuildMenu 的既有路径（保存设置后整体重建）
assert.equal(
  employeeTrayMenuItems({ view: view(3, 2, 1), locale: 'zh', onOpen: () => {} })[0].label ===
    employeeTrayMenuItems({ view: view(3, 2, 1), locale: 'en', onOpen: () => {} })[0].label,
  false,
  '两语言信息行文案必须不同（同一份视图）',
);

// ── ⑤ 接线锚点（真 Electron 起不来，读源码断言调用点）────────────────────
const traySrc = readMain('tray.ts');
const employeeSrc = readMain('tray-employee.ts');
const indexSrc = readMain('index.ts');

// 托盘消费本模块的三个出口
assert.ok(traySrc.includes("from './tray-employee'"), 'tray.ts 必须 import tray-employee');
assert.ok(traySrc.includes('employeeTrayMenuItems({'), 'rebuildMenu 必须展开数字员工段');
assert.ok(traySrc.includes('shouldRebuildEmployeeTray(previous, view)'), 'setEmployeeAttention 必须走重建判据');
assert.ok(traySrc.includes('setEmployeeAttention(view: EmployeeTrayView | null)'), '托盘必须暴露 setEmployeeAttention 注入面');
// 未就绪 / 已销毁空转
const emptySpin = /if \(!this\.tray \|\| this\.tray\.isDestroyed\(\)\) return;/.test(traySrc);
assert.ok(emptySpin, '托盘未就绪/销毁时必须空转（不调 rebuildMenu）');
// 菜单段只出现一次（避免重复渲染成两段数字员工）
assert.equal(traySrc.split('employeeTrayMenuItems(').length - 1, 1, '数字员工段在菜单模板里只展开一次');
// 数值不变 ⇒ 早退（rebuild 只发生在判据为真之后）
const earlyReturnIndex = traySrc.indexOf('shouldRebuildEmployeeTray(previous, view)');
const rebuildIndex = traySrc.indexOf('this.rebuildMenu();', earlyReturnIndex);
assert.ok(earlyReturnIndex > 0 && rebuildIndex > earlyReturnIndex, '判据必须在 rebuildMenu 之前');

// 边界：托盘不自己开窗/不碰 window-manager、不改 attention 语义
assert.ok(!traySrc.includes("from './window-manager'"), 'C11 边界：tray.ts 不得 import window-manager（只通过注入回调）');
assert.ok(!employeeSrc.includes("from './window-manager"), 'C11 边界：tray-employee.ts 不得 import window-manager');
// 只查 import 语句（文件头注释会提到 acf-console 的分工，不算依赖）
assert.ok(!/from '\.\/acf-console/.test(employeeSrc), 'C11 边界：托盘段不 import attention 实现（只消费视图结构）');
assert.ok(!/from 'electron'/.test(employeeSrc), 'tray-employee.ts 必须无 electron 依赖（selftest 才能在裸 node 里跑）');

// 主进程装配：打开项接既有 openEmployeeTab；attention 视图挂到托盘
assert.ok(
  /trayManager\.onOpenEmployeeTab = \(\) => windowManager\.openEmployeeTab\(\)/.test(indexSrc),
  'index.ts 必须把「打开数字员工」接到既有 windowManager.openEmployeeTab()',
);
assert.ok(
  /employeeAttention\.subscribe\(\(view\) => trayManager\.setEmployeeAttention\(view\)\)/.test(indexSrc),
  'index.ts 必须把 attention 的订阅推到托盘（同一份视图，不另起轮询）',
);
// window-manager 侧：托盘仍只调用、不带参；C2（Wave 30）为通知点击加了可选 sessionId
const wmSrc = readMain('window-manager.ts');
assert.ok(
  wmSrc.includes('openEmployeeTab(sessionId?: string): void'),
  'C2：openEmployeeTab 必须保留可选 sessionId（无参调用 = 只切 Tab，托盘路径仍成立）',
);

console.log('tray-employee.selftest: OK（计数归一/信息行/菜单片段/重建判据/接线锚点）');
