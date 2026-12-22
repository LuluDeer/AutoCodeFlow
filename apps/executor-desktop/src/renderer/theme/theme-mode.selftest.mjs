import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  THEME_MODE_CHANGED_EVENT,
  THEME_STORAGE_KEY,
  applyThemeAttribute,
  commitThemeMode,
  emitThemeModeChanged,
  nextThemeMode,
  parseThemeMode,
  readBootTheme,
  readStoredMode,
  readStoredModeOrFallback,
  resolveTheme,
  subscribeThemeModeChanged,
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

// 7. bootTheme 回退：localStorage 缺键时才回落快照；快照缺失 / 非法 / 读取抛错 → system。
{
  assert.equal(readBootTheme({ bootTheme: 'dark' }), 'dark');
  assert.equal(readBootTheme({ bootTheme: 'light' }), 'light');
  assert.equal(readBootTheme({ bootTheme: 'system' }), 'system');
  assert.equal(readBootTheme(null), 'system');
  assert.equal(readBootTheme(undefined), 'system');
  assert.equal(readBootTheme({}), 'system');
  assert.equal(readBootTheme({ bootTheme: 'neon' }), 'system');
  assert.equal(
    readBootTheme({
      get bootTheme() {
        throw new Error('bridge failed');
      },
    }),
    'system',
    'bootTheme 读取抛错必须回落 system，不能崩 App 初值',
  );
  assert.equal(
    readStoredModeOrFallback(fakeStorage(), readBootTheme({ bootTheme: 'dark' })),
    'dark',
    'localStorage 缺键时回落 bootTheme',
  );
  assert.equal(
    readStoredModeOrFallback(
      fakeStorage({ [THEME_STORAGE_KEY]: 'light' }),
      readBootTheme({ bootTheme: 'dark' }),
    ),
    'light',
    'localStorage 有键时优先于 bootTheme',
  );
  assert.equal(readStoredModeOrFallback(fakeStorage(), readBootTheme(null)), 'system');
}

// 8. 同窗主题事件：固定事件名、携带三态模式、可取消订阅、非法 detail 忽略。
{
  assert.equal(THEME_MODE_CHANGED_EVENT, 'acf-theme-mode-changed');
  const target = new EventTarget();
  const seen = [];
  const unsubscribe = subscribeThemeModeChanged((mode) => seen.push(mode), target);
  emitThemeModeChanged('dark', target);
  assert.deepEqual(seen, ['dark']);
  emitThemeModeChanged('system', target);
  assert.deepEqual(seen, ['dark', 'system']);
  unsubscribe();
  emitThemeModeChanged('light', target);
  assert.deepEqual(seen, ['dark', 'system'], '取消订阅后不再收到事件');

  let invalidSeen = 0;
  const stopInvalid = subscribeThemeModeChanged(() => {
    invalidSeen += 1;
  }, target);
  target.dispatchEvent(new CustomEvent(THEME_MODE_CHANGED_EVENT, { detail: { mode: 'neon' } }));
  target.dispatchEvent(new CustomEvent(THEME_MODE_CHANGED_EVENT, { detail: null }));
  target.dispatchEvent(new CustomEvent(THEME_MODE_CHANGED_EVENT));
  stopInvalid();
  assert.equal(invalidSeen, 0, '非法 detail 不应把非法模式塞进 App state');

  // 默认目标解析到当前 window（同窗）；裸 Node 无 window 时静默不抛错。
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const savedWindow = globalThis.window;
  globalThis.window = new EventTarget();
  try {
    let got = null;
    const off = subscribeThemeModeChanged((mode) => {
      got = mode;
    });
    emitThemeModeChanged('system');
    off();
    assert.equal(got, 'system', '默认事件目标应为当前 window（同窗同步）');
  } finally {
    if (hadWindow) globalThis.window = savedWindow;
    else delete globalThis.window;
  }
  assert.doesNotThrow(() => emitThemeModeChanged('dark'));
  assert.doesNotThrow(() => subscribeThemeModeChanged(() => {})());
}

// 9. 循环顺序：light → dark → system → light；非法入参先归一到 system。
{
  assert.equal(nextThemeMode('light'), 'dark');
  assert.equal(nextThemeMode('dark'), 'system');
  assert.equal(nextThemeMode('system'), 'light');
  assert.equal(nextThemeMode('light'), 'dark');
  assert.equal(nextThemeMode('neon'), 'light', '非法模式按 system 的下一档（light）处理');
}

// 10. 统一提交路径：写存储、解析并写根属性、镜像主进程、落盘后端、广播事件一次到位。
{
  const storage2 = fakeStorage();
  const rootEl = { dataset: {}, style: {} };
  const target = new EventTarget();
  const seen = [];
  const stop = subscribeThemeModeChanged((mode) => seen.push(mode), target);
  const mirrored = [];
  const saved = [];
  const resolved = commitThemeMode('system', {
    storage: storage2,
    prefersDark: true,
    root: rootEl,
    applyResolvedTheme: (value) => {
      mirrored.push(value);
    },
    saveThemeMode: (mode) => {
      saved.push(mode);
    },
    eventTarget: target,
  });
  stop();
  assert.equal(resolved, 'dark');
  assert.equal(storage2._map.get(THEME_STORAGE_KEY), 'system');
  assert.equal(rootEl.dataset.theme, 'dark');
  assert.equal(rootEl.style.colorScheme, 'dark');
  assert.deepEqual(mirrored, ['dark']);
  assert.deepEqual(saved, ['system']);
  assert.deepEqual(seen, ['system'], 'commitThemeMode 必须派发同窗模式事件');
}

// 11. 回归：light→system（系统为 light）解析值不变，标签仍要靠同窗事件刷新，cycle 顺序才对。
{
  const storage2 = fakeStorage({ [THEME_STORAGE_KEY]: 'light' });
  let label = readStoredModeOrFallback(storage2, 'system');
  assert.equal(label, 'light');
  const target = new EventTarget();
  const stop = subscribeThemeModeChanged((mode) => {
    label = mode;
  }, target);
  const rootEl = { dataset: {}, style: {} };
  const before = resolveTheme(label, false);
  commitThemeMode('system', {
    storage: storage2,
    prefersDark: false,
    root: rootEl,
    eventTarget: target,
  });
  const after = resolveTheme('system', false);
  assert.equal(before, after, 'light→system（系统 light）解析值应保持不变');
  assert.equal(rootEl.dataset.theme, 'light');
  assert.equal(label, 'system', '解析值不变时也必须把 App 的 themeMode 标签从 light 更新为 system');
  assert.equal(nextThemeMode(label), 'light', '标签刷新后 cycle 顺序为 system → light');
  stop();
}

// 12. 源码接线：App / 设置页 / main / theme-init / dev-mock 共用同一真相源与事件。
{
  const appSrc = readFileSync(resolve(import.meta.dirname, '../App.tsx'), 'utf8');
  const settingsSrc = readFileSync(resolve(import.meta.dirname, '../pages/settings/utils.ts'), 'utf8');
  const themeInitSrc = readFileSync(resolve(import.meta.dirname, './theme-init.ts'), 'utf8');
  const mainSrc = readFileSync(resolve(import.meta.dirname, '../main.tsx'), 'utf8');
  const mockSrc = readFileSync(resolve(import.meta.dirname, '../dev-mock-api.ts'), 'utf8');

  assert.ok(appSrc.includes('readStoredModeOrFallback'), 'App 初值必须走 readStoredModeOrFallback（同源）');
  assert.ok(appSrc.includes('readBootTheme'), 'App 必须读取 bootTheme 作为 localStorage 缺键回退');
  assert.ok(!/\breadStoredMode\s*\(/.test(appSrc), 'App 不得再用无 fallback 的 readStoredMode');
  assert.ok(appSrc.includes('subscribeThemeModeChanged'), 'App 必须订阅同窗主题模式变更事件');
  assert.ok(appSrc.includes('nextThemeMode'), 'cycleTheme 必须复用共享循环顺序');
  assert.ok(appSrc.includes('commitThemeMode'), 'cycleTheme 必须走统一提交路径（含同窗事件）');
  assert.ok(settingsSrc.includes('readBootTheme'), '设置初值必须读取 bootTheme 回退');
  assert.ok(settingsSrc.includes('readStoredModeOrFallback'), '设置初值必须与 App 同源');
  assert.ok(settingsSrc.includes('commitThemeMode'), '设置写主题必须走统一提交路径并派发事件');
  assert.ok(themeInitSrc.includes('readStoredModeOrFallback'), 'theme-init 首帧与 App 同源');
  assert.ok(mainSrc.includes('readStoredModeOrFallback'), 'main applyTheme 与 App 同源');
  assert.ok(mockSrc.includes('bootTheme'), 'dev-mock 必须提供 bootTheme 快照');
}

console.log('theme-mode selftest: all assertions passed');
