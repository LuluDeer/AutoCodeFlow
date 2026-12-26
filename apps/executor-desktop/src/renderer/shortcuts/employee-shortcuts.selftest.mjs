/**
 * C10（Wave 26）：员工快捷键动作 + 系统热键桥纯逻辑自检。
 * Node ESM 导入纯逻辑；设置页用 React 服务端渲染核对双槽位，不启动 Electron。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import {
  DEFAULT_SHORTCUT_BINDINGS,
  SHORTCUT_ACTIONS,
  findShortcutConflicts,
  isAlwaysGlobalShortcutAction,
  normalizeShortcutBinding,
  normalizedBindingsFrom,
  resolveGlobalShortcut,
  sanitizeShortcutBindings,
} from './workbench-shortcuts.ts';
import {
  EMPLOYEE_LAST_TARGET_STORAGE_KEY,
  EMPLOYEE_SHORTCUT_EVENT,
  dispatchEmployeeShortcut,
  isEmployeeShortcutAction,
  parseEmployeeLastTarget,
  readEmployeeLastTarget,
  rememberEmployeeLastTarget,
  clearEmployeeLastTarget,
  resolveEmployeeShortcutEffect,
  toEmployeeShortcutAction,
} from './employee-shortcuts.ts';
import {
  describeGlobalShortcutStatus,
  normalizeGlobalShortcutStatus,
  parseGlobalShortcutSetResponse,
  parseGlobalShortcutStatusResponse,
  resolveGlobalShortcutBridge,
} from './global-shortcut-bridge.ts';

const here = dirname(fileURLToPath(import.meta.url));
let checked = 0;
const eq = (got, want, msg) => {
  checked += 1;
  assert.deepEqual(got, want, `${msg}（得到 ${JSON.stringify(got)}，期望 ${JSON.stringify(want)}）`);
};
const ok = (cond, msg) => {
  checked += 1;
  assert.ok(cond, msg);
};

const EMPLOYEE_ACTIONS = ['employee-inbox', 'employee-last', 'employee-new-session'];
const LEGACY_DEFAULTS = Object.fromEntries(
  Object.entries(DEFAULT_SHORTCUT_BINDINGS).filter(([key]) => !EMPLOYEE_ACTIONS.includes(key)),
);

// ① 新增 3 个 action + 默认键位；默认 16 个动作无冲突（旧 13 个键位不变）。
eq(SHORTCUT_ACTIONS.length, 16, 'C10：13 个旧动作 + 3 个员工动作');
for (const action of EMPLOYEE_ACTIONS) {
  ok(SHORTCUT_ACTIONS.includes(action), `SHORTCUT_ACTIONS 含 ${action}`);
  ok(typeof DEFAULT_SHORTCUT_BINDINGS[action] === 'string' && DEFAULT_SHORTCUT_BINDINGS[action].length === 1,
    `${action} 有单键默认键位`);
  eq(normalizeShortcutBinding(DEFAULT_SHORTCUT_BINDINGS[action]), DEFAULT_SHORTCUT_BINDINGS[action],
    `${action} 默认键位可被既有 normalize 归一`);
}
eq(DEFAULT_SHORTCUT_BINDINGS['employee-inbox'], 'i', 'employee-inbox 默认 Ctrl/⌘+I');
eq(DEFAULT_SHORTCUT_BINDINGS['employee-last'], 'l', 'employee-last 默认 Ctrl/⌘+L');
eq(DEFAULT_SHORTCUT_BINDINGS['employee-new-session'], 'o', 'employee-new-session 默认 Ctrl/⌘+O（刻意避开 ⌘M 最小化）');
eq(findShortcutConflicts(DEFAULT_SHORTCUT_BINDINGS), [], '默认 16 个动作无冲突');
for (const action of EMPLOYEE_ACTIONS) {
  ok(!Object.values(LEGACY_DEFAULTS).includes(DEFAULT_SHORTCUT_BINDINGS[action]),
    `${action} 默认键位不与旧 13 个冲突`);
}
eq(LEGACY_DEFAULTS['new-session'], 'n', '既有 workbench new-session 默认仍为 n');

// ② 复用 normalizeShortcutBinding / sanitize / conflict（不新造键位解析）。
const prefixed = sanitizeShortcutBindings({
  ...DEFAULT_SHORTCUT_BINDINGS,
  'employee-last': 'Ctrl+L',
});
eq(prefixed['employee-last'], 'l', '新 action 复用主修饰前缀剥离');
eq(normalizedBindingsFrom({ 'employee-inbox': 'I' })['employee-inbox'], 'i', '新 action 大小写归一');
eq(normalizedBindingsFrom({ 'employee-new-session': 'alt+m' }), null, '新 action 拒绝 Alt 组合');
const conflict = findShortcutConflicts({ ...DEFAULT_SHORTCUT_BINDINGS, 'employee-last': 'i' });
eq(conflict.length, 1, '新 action 参与既有冲突检测');
eq(conflict[0], { first: 'employee-inbox', second: 'employee-last', key: 'i' }, '冲突指向前后两个员工动作');
const legacyConflict = findShortcutConflicts({ ...DEFAULT_SHORTCUT_BINDINGS, 'employee-inbox': 'n' });
eq(legacyConflict.length, 1, '新 action 与旧 new-session 冲突可检测');
eq(legacyConflict[0].first, 'new-session', '旧动作先占');

// ③ 输入框保护：员工动作不在「always-global」例外内（文本框里不触发）。
for (const action of EMPLOYEE_ACTIONS) {
  eq(isAlwaysGlobalShortcutAction(action), false, `${action} 不在输入框保护例外内`);
}
for (const modifier of ['ctrlKey', 'metaKey']) {
  for (const action of EMPLOYEE_ACTIONS) {
    const key = DEFAULT_SHORTCUT_BINDINGS[action];
    const base = { key, [modifier]: true };
    eq(resolveGlobalShortcut(base), action, `${modifier}+${key} 非输入框触发 ${action}`);
    eq(resolveGlobalShortcut({ ...base, editable: true }), null, `contenteditable 内 ${action} 不触发`);
    eq(resolveGlobalShortcut({ ...base, targetTag: 'INPUT' }), null, `INPUT 内 ${action} 不触发`);
    eq(resolveGlobalShortcut({ ...base, targetTag: 'textarea' }), null, `TEXTAREA 内 ${action} 不触发`);
    eq(resolveGlobalShortcut({ ...base, targetTag: 'SELECT' }), null, `SELECT 内 ${action} 不触发`);
  }
}
eq(resolveGlobalShortcut({ key: 'k', ctrlKey: true, targetTag: 'INPUT' }), 'command-palette',
  '既有 K 输入框例外保持');
eq(resolveGlobalShortcut({ key: '3', ctrlKey: true, editable: true }), 'tab-3',
  '既有 1–8 输入框例外保持');
eq(resolveGlobalShortcut({ key: 'i', ctrlKey: true, isComposing: true }), null, 'IME 仍拒绝');
eq(resolveGlobalShortcut({ key: 'l', metaKey: true, keyCode: 229 }), null, 'keyCode 229 仍拒绝');

// ④ 派发：DOM 事件 detail.action；无效 action/缺 window 返回 false 不抛。
const events = [];
const target = { dispatchEvent: (event) => { events.push(event); return true; } };
for (const action of EMPLOYEE_ACTIONS) {
  eq(dispatchEmployeeShortcut(action, target), true, `派发 ${action}`);
}
eq(events.length, 3, '三次派发产生三个事件');
eq(events.map((event) => event.type), [EMPLOYEE_SHORTCUT_EVENT, EMPLOYEE_SHORTCUT_EVENT, EMPLOYEE_SHORTCUT_EVENT],
  '事件名是唯一常量 acf:employee-shortcut');
eq(events.map((event) => event.detail.action), EMPLOYEE_ACTIONS, 'detail.action 与动作一致');
eq(dispatchEmployeeShortcut('bogus', target), false, '非法 action 不派发');
eq(events.length, 3, '非法 action 不产生事件');
eq(dispatchEmployeeShortcut('employee-last', null), false, '没有派发目标返回 false');
eq(isEmployeeShortcutAction('employee-last'), true, 'isEmployeeShortcutAction 正向');
eq(isEmployeeShortcutAction('new-session'), false, 'isEmployeeShortcutAction 不误收旧动作');
eq(toEmployeeShortcutAction('employee-inbox'), 'employee-inbox', 'toEmployeeShortcutAction 正向');
eq(toEmployeeShortcutAction('open-settings'), null, 'toEmployeeShortcutAction 过滤旧动作');

// ⑤ effect 解析（EmployeeModule 只执行纯函数结果）。
eq(resolveEmployeeShortcutEffect('employee-inbox', { selectedEmployeeId: null, lastTarget: null }), null,
  'inbox 不改员工内部状态（App 只切页签）');
eq(resolveEmployeeShortcutEffect('employee-last', { selectedEmployeeId: 'e1', lastTarget: null }), null,
  '没有上次目标时不动作');
const lastEffect = resolveEmployeeShortcutEffect('employee-last', {
  selectedEmployeeId: 'e1',
  lastTarget: { employeeId: 'e2', sessionId: 's2' },
});
eq(lastEffect, { selectEmployeeId: 'e2', openSessionId: 's2', newSession: false },
  'employee-last 回到上次员工并重开上次会话');
eq(resolveEmployeeShortcutEffect('employee-last', {
  selectedEmployeeId: null,
  lastTarget: { employeeId: 'e2', sessionId: null },
}), { selectEmployeeId: 'e2', openSessionId: null, newSession: false },
  '上次只有员工没有会话时只切员工');
eq(resolveEmployeeShortcutEffect('employee-new-session', {
  selectedEmployeeId: 'e1', lastTarget: { employeeId: 'e2', sessionId: 's2' },
}), { selectEmployeeId: 'e1', openSessionId: null, newSession: true },
  '新建会话优先当前员工');
eq(resolveEmployeeShortcutEffect('employee-new-session', {
  selectedEmployeeId: null, lastTarget: { employeeId: 'e2', sessionId: 's2' },
}), { selectEmployeeId: 'e2', openSessionId: null, newSession: true },
  '没有当前员工时回落到上次员工');
eq(resolveEmployeeShortcutEffect('employee-new-session', {
  selectedEmployeeId: null, lastTarget: null,
}), null, '完全无目标时不新建');

// ⑥ 上次目标持久化：只接受安全形状，坏 JSON/坏存储静默降级。
function memStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    raw: () => map.get(EMPLOYEE_LAST_TARGET_STORAGE_KEY) ?? null,
  };
}
const storage = memStorage();
eq(readEmployeeLastTarget(storage), null, '空存储读回 null');
eq(rememberEmployeeLastTarget({ employeeId: 'emp-1', sessionId: 'sess-9' }, storage), true, '写入目标');
eq(readEmployeeLastTarget(storage), { employeeId: 'emp-1', sessionId: 'sess-9' }, '读回完全一致');
eq(JSON.parse(storage.raw()), { employeeId: 'emp-1', sessionId: 'sess-9' }, '存储为 JSON 对象');
rememberEmployeeLastTarget({ employeeId: 'emp-2', sessionId: null }, storage);
eq(readEmployeeLastTarget(storage), { employeeId: 'emp-2', sessionId: null }, '无会话时 sessionId 为 null');
eq(parseEmployeeLastTarget({ employeeId: '  e  ', sessionId: '   ' }), { employeeId: 'e', sessionId: null },
  'trim 后空 sessionId 归 null');
eq(parseEmployeeLastTarget({ employeeId: 42 }), null, '非字符串 employeeId 拒绝');
eq(parseEmployeeLastTarget({ employeeId: 'x'.repeat(257) }), null, '超长 id 拒绝');
eq(parseEmployeeLastTarget([]), null, '数组拒绝');
eq(rememberEmployeeLastTarget({ employeeId: '' , sessionId: 's' }, storage), false, '坏目标不写');
storage.setItem(EMPLOYEE_LAST_TARGET_STORAGE_KEY, '{bad json');
eq(readEmployeeLastTarget(storage), null, '坏 JSON 回落 null');
storage.setItem(EMPLOYEE_LAST_TARGET_STORAGE_KEY, JSON.stringify({ sessionId: 'only-session' }));
eq(readEmployeeLastTarget(storage), null, '缺 employeeId 拒绝');
const throwingStorage = {
  getItem: () => { throw new Error('denied'); },
  setItem: () => { throw new Error('quota'); },
};
eq(readEmployeeLastTarget(throwingStorage), null, '读取抛错不蹦');
eq(rememberEmployeeLastTarget({ employeeId: 'e', sessionId: null }, throwingStorage), false, '写入抛错返回 false');
clearEmployeeLastTarget(storage);
eq(readEmployeeLastTarget(storage), null, 'clear 后读回 null');

// ⑦ 系统热键桥（纯逻辑）：包络归一 / 状态文案 / 缺桥探测。
const status = {
  enabled: true,
  registered: true,
  accelerator: 'CommandOrControl+Shift+E',
  reason: null,
  detail: null,
};
eq(normalizeGlobalShortcutStatus(status), status, '合法状态原样归一');
eq(normalizeGlobalShortcutStatus({ ...status, enabled: 'yes' }), null, '非布尔 enabled 拒绝');
eq(normalizeGlobalShortcutStatus({ ...status, reason: 'weird' }).reason, null, '未知 reason 归 null');
eq(parseGlobalShortcutStatusResponse({ ok: true, data: status }), { ok: true, status, error: null },
  'status 成功包络');
eq(parseGlobalShortcutStatusResponse({ ok: false, error: 'boom' }).ok, false, 'status 失败包络');
eq(parseGlobalShortcutStatusResponse({ ok: true, data: {} }).ok, false, '坏 data 视为失败');
const setFailure = parseGlobalShortcutSetResponse({
  ok: false,
  reason: 'conflict',
  error: 'taken',
  data: { ...status, enabled: false, registered: false, reason: 'conflict' },
});
eq(setFailure.ok, false, 'set 失败');
eq(setFailure.reason, 'conflict', 'set 失败保留 reason');
eq(setFailure.status?.enabled, false, 'set 失败回滚状态 enabled=false');
eq(parseGlobalShortcutSetResponse({ ok: true, data: status }).ok, true, 'set 成功');
eq(describeGlobalShortcutStatus(status, 'zh'), {
  tone: 'success', text: '已启用：CommandOrControl+Shift+E',
}, '已启用文案');
ok(describeGlobalShortcutStatus({ ...status, registered: false, reason: 'conflict' }, 'zh').text
  .includes('快捷键被其他应用占用'),
  'enabled-but-failed 显示冲突原因');
ok(describeGlobalShortcutStatus({ ...status, enabled: false, registered: false, reason: 'conflict' }, 'en').text
  .includes('last enable failed'), '回滚后的失败原因仍可读');
eq(describeGlobalShortcutStatus({ ...status, enabled: false, registered: false, reason: null }, 'zh').text,
  '未启用', '未启用文案');
eq(resolveGlobalShortcutBridge({}), null, '缺 host 时桥不可用');
const fakeAcf = {
  globalShortcutStatus: async () => ({ ok: true, data: status }),
  globalShortcutSet: async () => ({ ok: true, data: status }),
};
const host = { electronAPI: { acfConsole: fakeAcf } };
ok(resolveGlobalShortcutBridge(host) !== null, '两个方法齐全时桥可用');
eq(resolveGlobalShortcutBridge({ electronAPI: { acfConsole: { globalShortcutStatus: fakeAcf.globalShortcutStatus } } }),
  null, '只缺 set 方法时整体视为不可用');
eq(resolveGlobalShortcutBridge({ electronAPI: { acfConsole: {} } }), null, '空 acfConsole 视为不可用');

// ⑧ 源码接线：App action switch → 事件；EmployeeModule 监听并执行；设置页挂载组件。
const appSrc = readFileSync(resolve(here, '../App.tsx'), 'utf8');
ok(appSrc.includes("case 'employee-inbox':"), 'App switch 含 employee-inbox');
ok(/case 'employee-inbox':\s*case 'employee-last':\s*case 'employee-new-session':[\s\S]*?current\.selectTab\('employee'\)[\s\S]*?dispatchEmployeeShortcut\(action\)/.test(appSrc),
  'App 三个员工 action 切页签并派发 DOM 事件');
const moduleSrc = readFileSync(resolve(here, '../employee/EmployeeModule.tsx'), 'utf8');
ok(moduleSrc.includes('EMPLOYEE_SHORTCUT_EVENT') && moduleSrc.includes('resolveEmployeeShortcutEffect'),
  'EmployeeModule 监听员工快捷键事件并执行解析结果');
ok(moduleSrc.includes('rememberEmployeeLastTarget'), 'EmployeeModule 记录上次员工/会话');
const sectionSrc = readFileSync(resolve(here, '../pages/settings/ShortcutSettingsSection.tsx'), 'utf8');
ok(sectionSrc.includes('GlobalShortcutToggle') && sectionSrc.includes('<GlobalShortcutToggle'),
  '设置页快捷键分区挂载系统热键开关');
const toggleSrc = readFileSync(resolve(here, '../pages/settings/GlobalShortcutToggle.tsx'), 'utf8');
ok(toggleSrc.includes('resolveGlobalShortcutBridge') && toggleSrc.includes('unavailable'),
  '设置页缺桥时显示不可用');

// ⑨ 双槽位按行生成 data-testid，检查实际渲染结果而非源码里的字符串拼接方式。
const modules = {
  react: await import('react'),
  'react/jsx-runtime': await import('react/jsx-runtime'),
  '../../shortcuts/global-shortcut-bridge': await import('./global-shortcut-bridge.ts'),
  '../../ui': { Switch: ({ id, disabled }) => createElement('button', { id, disabled }) },
};
const toggleModule = {};
const { outputText } = ts.transpileModule(toggleSrc, {
  fileName: 'GlobalShortcutToggle.tsx',
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
});
new Function('exports', 'require', outputText)(toggleModule, (id) => modules[id]);
const html = renderToStaticMarkup(createElement(toggleModule.default, { locale: 'zh' }));
for (const prefix of ['global-shortcut', 'quick-ask-shortcut']) {
  eq(html.split(`data-testid="${prefix}-status"`).length - 1, 1, `${prefix} 具有独立且唯一的状态锚点`);
  ok(html.includes(`data-testid="${prefix}-toggle"`), `${prefix} 具有独立的开关`);
}
ok(/data-testid="global-shortcut-warning"[^>]*>[^<]*冲突[^<]*自动恢复为关闭/.test(html),
  '设置页冲突提示保留原锚点，且说明启用失败会回滚');

console.log(`employee-shortcuts.selftest: ${checked} assertions passed`);
