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

// 6. globals.css 令牌契约：@import、:root / [data-theme="dark"] 双块、@theme inline 映射、边框层级。
//    （旧 tokens.css / components.css 已随基座重构删除；此处只对现行 globals.css 与 ui 原语生效。）
{
  const cssPath = resolve(import.meta.dirname, '../styles/globals.css');
  const css = readFileSync(cssPath, 'utf8');

  assert.match(css, /@import\s+["']tailwindcss["']\s*;/, 'globals.css 必须 @import "tailwindcss";');

  // 抽取单层花括号块（剥掉块注释，避免注释里的选择器干扰匹配）。
  const extractBlock = (headerRegex) => {
    const blanked = css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
    const m = blanked.match(headerRegex);
    if (!m || m.index === undefined) return null;
    const open = blanked.indexOf('{', m.index + m[0].length - 1);
    if (open < 0) return null;
    let depth = 0;
    for (let i = open; i < blanked.length; i += 1) {
      const ch = blanked[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) return blanked.slice(open + 1, i);
      }
    }
    return null;
  };

  const rootBlock = extractBlock(/(?:^|\n)\s*:root\s*\{/);
  const darkBlock = extractBlock(/(?:^|\n)\s*\[data-theme\s*=\s*["']dark["']\]\s*\{/);
  const themeBlock = extractBlock(/(?:^|\n)\s*@theme\s+inline\s*\{/);
  assert.ok(rootBlock, 'globals.css 缺 :root 令牌块');
  assert.ok(darkBlock, 'globals.css 缺 [data-theme="dark"] 暗色令牌块');
  assert.ok(themeBlock, 'globals.css 缺 @theme inline 映射块');

  // 双块必须声明同一组语义令牌（亮暗同名，不在组件里写 dark 分支）。
  const SEMANTIC_TOKENS = [
    'bg-app', 'bg-surface', 'bg-elevated', 'bg-subtle', 'bg-muted',
    'border-subtle', 'border-default', 'border-strong',
    'fg-primary', 'fg-secondary', 'fg-muted', 'fg-subtle',
    'accent', 'accent-hover', 'accent-soft', 'accent-fg',
    'success', 'warning', 'danger', 'info',
  ];
  for (const token of SEMANTIC_TOKENS) {
    assert.match(rootBlock, new RegExp(`--${token}:\\s*`), `:root 缺令牌 --${token}`);
    assert.match(darkBlock, new RegExp(`--${token}:\\s*`), `[data-theme="dark"] 缺令牌 --${token}`);
  }

  // @theme inline 必须把语义令牌映射到 Tailwind 颜色变量。
  const THEME_MAPPINGS = [
    'color-app', 'color-surface', 'color-elevated', 'color-subtle', 'color-muted',
    'color-border-subtle', 'color-border-default', 'color-border-strong',
    'color-fg-primary', 'color-fg-secondary', 'color-fg-muted', 'color-fg-subtle',
    'color-accent', 'color-accent-hover', 'color-accent-soft', 'color-accent-fg',
    'color-success', 'color-warning', 'color-danger', 'color-info',
  ];
  for (const mapping of THEME_MAPPINGS) {
    assert.match(themeBlock, new RegExp(`--${mapping}:\\s*var\\(--`), `@theme inline 缺映射 --${mapping}`);
  }

  // 边框层级：strong ≥ default ≥ subtle（按 rgba alpha 通道，发丝线不要求 ≥3:1 文本对比）。
  const alphaOf = (block, name) => {
    const match = block.match(new RegExp(`--${name}:\\s*rgba?\\([^)]*\\)`));
    assert.ok(match, `缺边框令牌 --${name}`);
    const nums = match[0].match(/[\d.]+/g).map(Number);
    return nums[nums.length - 1];
  };
  for (const [label, block] of [['light', rootBlock], ['dark', darkBlock]]) {
    const subtle = alphaOf(block, 'border-subtle');
    const def = alphaOf(block, 'border-default');
    const strong = alphaOf(block, 'border-strong');
    assert.ok(strong >= def && def >= subtle, `${label} 边框层级应为 strong ≥ default ≥ subtle`);
  }

  // 控件消费边框语义令牌：输入框用 default 边，卡片用 subtle 发丝边。
  const primitives = readFileSync(resolve(import.meta.dirname, '../ui/primitives.tsx'), 'utf8');
  assert.match(primitives, /border-border-default/, '输入控件必须消费 --border-default');
  assert.match(primitives, /border-border-subtle/, '卡片必须消费 --border-subtle');

  console.log('theme-mode selftest: globals.css 令牌契约、双主题块与边框层级断言通过');
}

console.log('theme-mode selftest: all assertions passed');
