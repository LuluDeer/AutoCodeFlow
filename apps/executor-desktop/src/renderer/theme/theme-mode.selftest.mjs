import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  THEME_STORAGE_KEY,
  applyThemeAttribute,
  parseThemeMode,
  readStoredMode,
  resolveTheme,
  writeStoredMode,
} from './theme-mode.ts';

// 伪 Storage（Map 承载），裸 Node 下驱动读写与持久化键断言。
function fakeStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    _map: m,
  };
}

// 1. parseThemeMode：合法三态原样归一；非法/缺省回落 system。
assert.equal(parseThemeMode('light'), 'light');
assert.equal(parseThemeMode('dark'), 'dark');
assert.equal(parseThemeMode('system'), 'system');
for (const bad of [undefined, null, 'foo', 42, '', true, {}]) {
  assert.equal(parseThemeMode(bad), 'system', `非法值 ${String(bad)} 回落 system`);
}

// 2. resolveTheme：显式 light/dark 不随系统偏好翻转；system 跟随 prefersDark。
assert.equal(resolveTheme('light', true), 'light');
assert.equal(resolveTheme('light', false), 'light');
assert.equal(resolveTheme('dark', true), 'dark');
assert.equal(resolveTheme('dark', false), 'dark');
assert.equal(resolveTheme('system', true), 'dark');
assert.equal(resolveTheme('system', false), 'light');

// 3. readStoredMode：读出合法值；损坏值回落 system；存储不可用回落 system。
assert.equal(readStoredMode(fakeStorage({ [THEME_STORAGE_KEY]: 'dark' })), 'dark');
assert.equal(readStoredMode(fakeStorage({ [THEME_STORAGE_KEY]: 'neon' })), 'system');
assert.equal(readStoredMode(fakeStorage()), 'system');
assert.equal(readStoredMode(null), 'system');

// 4. writeStoredMode：写入约定键；存储不可用不抛错。
const storage = fakeStorage();
writeStoredMode('dark', storage);
assert.equal(storage._map.get(THEME_STORAGE_KEY), 'dark');
assert.doesNotThrow(() => writeStoredMode('system', null));

// 5. applyThemeAttribute：data-theme + color-scheme 双写根元素。
const root = { dataset: {}, style: {} };
applyThemeAttribute(root, 'dark');
assert.equal(root.dataset.theme, 'dark');
assert.equal(root.style.colorScheme, 'dark');
applyThemeAttribute(root, 'light');
assert.equal(root.dataset.theme, 'light');
assert.equal(root.style.colorScheme, 'light');

// 6. EN-07：暗色非文本边框 ≥3:1（纯函数计算，相对 #1e293b 面板）；亮色令牌保持不变。
{
  const hexLuminance = (hex) => {
    const value = String(hex).replace('#', '');
    const channels = [0, 2, 4].map((index) => parseInt(value.slice(index, index + 2), 16) / 255);
    const linear = channels.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  const contrastRatio = (foreground, background) => {
    const a = hexLuminance(foreground);
    const b = hexLuminance(background);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };
  const tokens = readFileSync(resolve(import.meta.dirname, '../styles/tokens.css'), 'utf8');
  const darkStart = tokens.indexOf("[data-theme='dark']");
  assert.ok(darkStart >= 0, 'EN-07：tokens.css 缺暗色分面');
  const darkBlock = tokens.slice(darkStart);
  const tokenOf = (block, name) => {
    const match = block.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`));
    assert.ok(match, `EN-07：缺令牌 --${name}`);
    return match[1];
  };
  const panel = '#1e293b';
  const darkBorder = contrastRatio(tokenOf(darkBlock, 'border'), panel);
  const darkBorderStrong = contrastRatio(tokenOf(darkBlock, 'border-strong'), panel);
  assert.ok(darkBorder >= 3, `EN-07：暗色 --border 对面板仅 ${darkBorder.toFixed(2)}:1（需 ≥3:1）`);
  assert.ok(darkBorderStrong >= 3, `EN-07：暗色 --border-strong 对面板仅 ${darkBorderStrong.toFixed(2)}:1（需 ≥3:1）`);
  assert.ok(darkBorderStrong > darkBorder, 'EN-07：--border-strong 应强于 --border');
  const lightBlock = tokens.slice(0, darkStart);
  assert.equal(tokenOf(lightBlock, 'border'), '#e6e9ef', 'EN-07：亮色 --border 保持不变');
  assert.equal(tokenOf(lightBlock, 'border-strong'), '#d4d9e2', 'EN-07：亮色 --border-strong 保持不变');
  const components = readFileSync(resolve(import.meta.dirname, '../styles/components.css'), 'utf8');
  assert.match(components, /\.input\s*\{[^}]*border:\s*1px solid var\(--border-strong\)/, 'EN-07：输入框必须消费 --border-strong');
  console.log(`EN-07 暗色边框对比度: border=${darkBorder.toFixed(2)}:1, border-strong=${darkBorderStrong.toFixed(2)}:1（面板 ${panel}）`);
}

console.log('theme-mode selftest: all assertions passed');
