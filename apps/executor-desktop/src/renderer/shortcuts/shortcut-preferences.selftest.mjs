/**
 * 可配置快捷键纯模块自检：默认表、归一坏值、localStorage 容错、冲突、
 * resolver 新旧兼容、App/设置源码接线。直接 Node ESM import，无需 React/DOM。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_SHORTCUT_BINDINGS,
  SHORTCUT_ACTIONS,
  SHORTCUT_CHANGED_EVENT,
  SHORTCUT_STORAGE_KEY,
  findShortcutConflicts,
  loadShortcutBindings,
  normalizeShortcutBinding,
  resetShortcutBindings,
  resolveGlobalShortcut,
  sanitizeShortcutBindings,
  saveShortcutBindings,
} from './workbench-shortcuts.ts';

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

// ① 默认表完全保持当前行为。
eq(DEFAULT_SHORTCUT_BINDINGS['command-palette'], 'k', '命令中心默认 K');
eq(DEFAULT_SHORTCUT_BINDINGS['tab-7'], '7', '页签 7 默认');
eq(DEFAULT_SHORTCUT_BINDINGS['toggle-sidebar'], 'b', '侧栏默认 B');
eq(DEFAULT_SHORTCUT_BINDINGS['toggle-terminal'], 'j', '终端默认 J');
eq(DEFAULT_SHORTCUT_BINDINGS['open-settings'], ',', '设置默认逗号');
eq(DEFAULT_SHORTCUT_BINDINGS['new-session'], 'n', '新建会话默认 N');
eq(SHORTCUT_ACTIONS.length, 12, '共 12 个真实动作');

// ② 归一：只收单键，拒绝修饰/组合/IME/超长/空。
eq(normalizeShortcutBinding('K'), 'k', '大写归一');
eq(normalizeShortcutBinding(' ctrl+k '), 'k', '剥离主修饰前缀');
eq(normalizeShortcutBinding('Meta+,'), ',', '逗号键可用');
eq(normalizeShortcutBinding('Ctrl+K'), 'k', '主修饰前缀允许');
for (const bad of ['', '  ', null, undefined, 42, 'alt+x', 'Shift+A', 'ctrl', '⌘K', 'a+b', 'x'.repeat(100), '过程']) {
  eq(normalizeShortcutBinding(bad), null, `拒绝非法键位 ${JSON.stringify(bad)}`);
}

// ③ load/save 容错：坏 JSON / 超长 / 非法值 / 缺字段一律回落默认。
function fakeStorage(initial = null) {
  const data = new Map();
  if (initial !== null) data.set(SHORTCUT_STORAGE_KEY, initial);
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    raw: (key) => data.get(key),
  };
}
eq(loadShortcutBindings(fakeStorage('{bad json')), DEFAULT_SHORTCUT_BINDINGS, '坏 JSON 回落默认');
eq(loadShortcutBindings(fakeStorage('x'.repeat(5000))), DEFAULT_SHORTCUT_BINDINGS, '超长字符串回落默认');
eq(loadShortcutBindings(fakeStorage(JSON.stringify({ 'command-palette': 'alt+x' }))), DEFAULT_SHORTCUT_BINDINGS,
  '非法键位回落默认');
const partial = loadShortcutBindings(fakeStorage(JSON.stringify({ 'command-palette': 'p' })));
eq(partial['command-palette'], 'p', '合法部分覆盖生效');
eq(partial['tab-1'], '1', '未覆盖动作保持默认');
eq(sanitizeShortcutBindings({ ...DEFAULT_SHORTCUT_BINDINGS, 'new-session': 'Ctrl+N' })['new-session'], 'n',
  'sanitize 归一主修饰前缀');
const store = fakeStorage();
let dispatched = 0;
globalThis.window = {
  dispatchEvent() { dispatched += 1; },
};
const saved = saveShortcutBindings({ ...DEFAULT_SHORTCUT_BINDINGS, 'command-palette': 'P' }, store);
eq(saved['command-palette'], 'p', 'save 归一大小写');
eq(JSON.parse(store.raw(SHORTCUT_STORAGE_KEY))['command-palette'], 'p', 'save 真写 localStorage');
eq(dispatched > 0, true, 'save 派发变更事件');
eq(saveShortcutBindings({ ...DEFAULT_SHORTCUT_BINDINGS, 'tab-1': 'alt+1' }, store), DEFAULT_SHORTCUT_BINDINGS,
  '非法 save 回落默认');
eq(resetShortcutBindings(store), DEFAULT_SHORTCUT_BINDINGS, 'reset 回默认');
eq(JSON.parse(store.raw(SHORTCUT_STORAGE_KEY))['command-palette'], 'k', 'reset 落盘');
delete globalThis.window;

// ④ 冲突检测。
const conflicted = findShortcutConflicts({ ...DEFAULT_SHORTCUT_BINDINGS, 'toggle-sidebar': 'j' });
eq(conflicted.length, 1, '重复键位报一条冲突');
eq(conflicted[0].first, 'toggle-sidebar', '冲突指向先占动作');
eq(conflicted[0].second, 'toggle-terminal', '冲突指向后占动作');
eq(findShortcutConflicts(DEFAULT_SHORTCUT_BINDINGS).length, 0, '默认无冲突');

// ⑤ resolver 新旧兼容：不传绑定与旧真值表完全一致；传绑定按 action 反查。
const event = (key, extra = {}) => ({
  key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
  isComposing: false, ...extra,
});
for (const mod of ['ctrlKey', 'metaKey']) {
  const m = { [mod]: true };
  eq(resolveGlobalShortcut(event('k', m)), 'command-palette', `${mod}+K 默认命令中心`);
  for (let i = 1; i <= 7; i += 1) {
    eq(resolveGlobalShortcut(event(String(i), m)), `tab-${i}`, `${mod}+${i} 默认页签`);
  }
  eq(resolveGlobalShortcut(event('b', m)), 'toggle-sidebar', `${mod}+B 默认侧栏`);
  eq(resolveGlobalShortcut(event('j', m)), 'toggle-terminal', `${mod}+J 默认终端`);
  eq(resolveGlobalShortcut(event(',', m)), 'open-settings', `${mod}+, 默认设置`);
  eq(resolveGlobalShortcut(event('n', m)), 'new-session', `${mod}+N 默认新建`);
}
for (const editable of [{ editable: true }, { targetTag: 'INPUT' }, { targetTag: 'textarea' }]) {
  eq(resolveGlobalShortcut(event('p', { ctrlKey: true, ...editable })), null, '可编辑目标下改键动作不触发');
  eq(resolveGlobalShortcut(event('k', { ctrlKey: true, ...editable })), 'command-palette', '可编辑目标下 K 保留');
  eq(resolveGlobalShortcut(event('3', { ctrlKey: true, ...editable })), 'tab-3', '可编辑目标下 3 保留');
}
const rebound = { ...DEFAULT_SHORTCUT_BINDINGS, 'command-palette': 'p', 'toggle-sidebar': 'y' };
eq(resolveGlobalShortcut(event('p', { ctrlKey: true }), rebound), 'command-palette', '改键后新键生效');
eq(resolveGlobalShortcut(event('k', { ctrlKey: true }), rebound), null, '改键后旧键失效');
eq(resolveGlobalShortcut(event('y', { ctrlKey: true, targetTag: 'DIV' }), rebound), 'toggle-sidebar', '改键侧栏生效');
eq(resolveGlobalShortcut(event('y', { ctrlKey: true, editable: true }), rebound), null, '改键侧栏仍受输入框保护');
eq(resolveGlobalShortcut(event('p', { ctrlKey: true, isComposing: true }), rebound), null, 'IME 仍拒绝');
eq(resolveGlobalShortcut(event('p', { ctrlKey: true, keyCode: 229 }), rebound), null, 'keyCode 229 仍拒绝');
eq(resolveGlobalShortcut(event('p', { ctrlKey: true, altKey: true }), rebound), null, 'Alt 仍拒绝');
eq(resolveGlobalShortcut(event('p', { ctrlKey: true, shiftKey: true }), rebound), null, 'Shift 仍拒绝');

// ⑥ 源码接线：App 使用绑定与事件；设置页渲染分区与表格。
const appSrc = readFileSync(resolve(here, '../App.tsx'), 'utf8');
ok(/resolveGlobalShortcut\([\s\S]*?shortcutBindingsRef\.current\)/.test(appSrc), 'App 传入当前绑定');
ok(/SHORTCUT_CHANGED_EVENT/.test(appSrc) && /'storage'/.test(appSrc), 'App 监听变更与 storage 事件');
const pageSrc = readFileSync(resolve(here, '../pages/settings/SettingsPage.tsx'), 'utf8');
ok(/active === 'shortcuts'/.test(pageSrc), '设置页渲染 shortcuts 视图');
const sectionSrc = readFileSync(resolve(here, '../pages/settings/ShortcutSettingsSection.tsx'), 'utf8');
ok(/shortcut-row-/.test(sectionSrc) && /shortcut-reset-defaults/.test(sectionSrc), '设置分区含测试锚点与恢复默认');
const navSrc = readFileSync(resolve(here, '../pages/settings/model.ts'), 'utf8');
ok(/viewIds: \['general', 'appearance', 'shortcuts'\]/.test(navSrc), '快捷键归入基础设置组');

console.log(`shortcut-preferences.selftest: ${checked} assertions passed`);
