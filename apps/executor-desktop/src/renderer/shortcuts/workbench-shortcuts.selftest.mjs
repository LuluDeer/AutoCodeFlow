/**
 * 全局快捷键真值表自检：直接 import 纯函数，不依赖 React / DOM。
 * 覆盖 cmd/ctrl 两种主修饰、alt/shift、输入框保护、IME 与既有 K/1..7。
 */
import assert from 'node:assert/strict';
import {
  resolveGlobalShortcut,
  DEFAULT_SHORTCUT_BINDINGS,
} from './workbench-shortcuts.ts';

let checked = 0;
const eq = (got, want, msg) => {
  checked += 1;
  assert.equal(got, want, `${msg}（得到 ${String(got)}，期望 ${String(want)}）`);
};

const event = (key, extra = {}) => ({
  key,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  isComposing: false,
  ...extra,
});

// ① 主修饰：ctrl / meta 各自都能触发，两种一起按也算主修饰（沿用 App 既有口径）。
for (const modifier of ['ctrlKey', 'metaKey']) {
  const mod = { [modifier]: true };
  eq(resolveGlobalShortcut(event('k', mod)), 'command-palette', `${modifier}+K 命令中心`);
  for (let i = 1; i <= 7; i += 1) {
    eq(resolveGlobalShortcut(event(String(i), mod)), `tab-${i}`, `${modifier}+${i} 切页签`);
  }
  eq(resolveGlobalShortcut(event('b', mod)), 'toggle-sidebar', `${modifier}+B 切侧栏`);
  eq(resolveGlobalShortcut(event('j', mod)), 'toggle-terminal', `${modifier}+J 切终端`);
  eq(resolveGlobalShortcut(event(',', mod)), 'open-settings', `${modifier}+, 打开设置`);
  eq(resolveGlobalShortcut(event('n', mod)), 'new-session', `${modifier}+N 新建会话`);
}
eq(resolveGlobalShortcut(event('b', { ctrlKey: true, metaKey: true })), 'toggle-sidebar', '双主修饰仍视为快捷键');

// ② 无主修饰 / alt / shift 一律不处理。
for (const key of ['k', '1', 'b', 'j', ',', 'n']) {
  eq(resolveGlobalShortcut(event(key)), null, `裸 ${key} 不触发`);
  eq(resolveGlobalShortcut(event(key, { ctrlKey: true, altKey: true })), null, `Ctrl+Alt+${key} 不触发`);
  eq(resolveGlobalShortcut(event(key, { metaKey: true, shiftKey: true })), null, `Cmd+Shift+${key} 不触发`);
}
eq(resolveGlobalShortcut(event('K', { ctrlKey: true })), 'command-palette', '大写 K 归一后仍命中');
eq(resolveGlobalShortcut(event('8', { ctrlKey: true })), 'tab-8', '数字 8 切数字员工 Tab（ADR-054）');
eq(resolveGlobalShortcut(event('9', { ctrlKey: true })), null, '超出 1..8 的数字不触发');
eq(resolveGlobalShortcut(event('z', { ctrlKey: true })), null, '未知键不触发');

// ③ 输入框保护：新增键跳过，K/1..8 原有行为不变。
for (const editable of [{ editable: true }, { targetTag: 'INPUT' }, { targetTag: 'textarea' }, { targetTag: 'Select' }]) {
  for (const key of ['b', 'j', ',', 'n']) {
    eq(resolveGlobalShortcut(event(key, { ctrlKey: true, ...editable })), null, `可编辑目标下 Ctrl+${key} 不触发`);
  }
  eq(resolveGlobalShortcut(event('k', { ctrlKey: true, ...editable })), 'command-palette', '可编辑目标下 K 行为保留');
  eq(resolveGlobalShortcut(event('3', { ctrlKey: true, ...editable })), 'tab-3', '可编辑目标下 1..8 行为保留');
}
eq(resolveGlobalShortcut(event(',', { metaKey: true, targetTag: 'DIV' })), 'open-settings', '普通元素不触发输入框保护');

// ⑤ 新增：传绑定时按 action 反查，不传仍与默认表一致。
const rebound = { ...DEFAULT_SHORTCUT_BINDINGS, 'command-palette': 'p', 'toggle-sidebar': 'y' };
eq(resolveGlobalShortcut(event('p', { ctrlKey: true }), rebound), 'command-palette', '改键后新键命中命令中心');
eq(resolveGlobalShortcut(event('k', { ctrlKey: true }), rebound), null, '改键后旧键不再命中');
eq(resolveGlobalShortcut(event('y', { ctrlKey: true, targetTag: 'DIV' }), rebound), 'toggle-sidebar', '改键侧栏生效');
eq(resolveGlobalShortcut(event('y', { ctrlKey: true, editable: true }), rebound), null, '改键侧栏仍受输入框保护');
eq(resolveGlobalShortcut(event('k', { ctrlKey: true, editable: true }), DEFAULT_SHORTCUT_BINDINGS),
  'command-palette', '默认表下 K 输入框保护例外不变');

// ④ IME：isComposing 与 keyCode 229 都不处理。
for (const key of ['k', 'b', 'j', ',', 'n']) {
  eq(resolveGlobalShortcut(event(key, { ctrlKey: true, isComposing: true })), null, `合成输入中 Ctrl+${key} 不触发`);
  eq(resolveGlobalShortcut(event(key, { ctrlKey: true, keyCode: 229 })), null, `keyCode 229 的 Ctrl+${key} 不触发`);
}

console.log(`workbench-shortcuts.selftest: ${checked} assertions passed`);
