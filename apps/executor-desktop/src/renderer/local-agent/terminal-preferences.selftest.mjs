/**
 * R23 终端字号偏好自检：纯函数边界、localStorage 坏值/持久、事件通知、
 * 两个终端组件与设置页的源码接线。运行：node src/renderer/local-agent/terminal-preferences.selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = resolve(fileURLToPath(new URL('.', import.meta.url)));
const ts = (await import('typescript')).default;
let checks = 0;
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };

function loadTsModule(file, deps = {}) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`terminal-preferences selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const prefs = loadTsModule(resolve(here, 'terminal-preferences.ts'));

// ① 纯函数：12–18 整数合法，其它（含脏值 / 边界外 / 非整数）回落 13。
const normalize = prefs.normalizeTerminalFontSize;
for (const value of [12, 13, 14, 15, 16, 17, 18]) {
  eq(normalize(value), value, `合法字号 ${value}`);
}
for (const bad of [
  undefined, null, '', '13', '  ', 'abc', NaN, Infinity, -Infinity,
  0, 11, 19, 12.1, 17.5, true, false, {}, [],
]) {
  eq(normalize(bad), 13, `脏值 ${String(bad)} 回落 13`);
}
eq(prefs.DEFAULT_TERMINAL_FONT_SIZE, 13, '默认 13');
eq(prefs.MIN_TERMINAL_FONT_SIZE, 12, '下界 12');
eq(prefs.MAX_TERMINAL_FONT_SIZE, 18, '上界 18');
eq(prefs.TERMINAL_FONT_STORAGE_KEY, 'localwb.terminal.fontSize.v1', '存储键稳定');

// ② localStorage 坏值回落到默认，已保存合法值被读取，写入异常静默。
function fakeStorage(seed) {
  const data = new Map(seed === undefined ? [] : [[prefs.TERMINAL_FONT_STORAGE_KEY, seed]]);
  return {
    get count() { return data.size; },
    getItem(key) { return data.has(key) ? data.get(key) : null; },
    setItem(key, value) { data.set(key, String(value)); },
    raw(key) { return data.get(key); },
  };
}
{
  const previousWindow = globalThis.window;
  try {
    globalThis.window = {};
    eq(prefs.loadTerminalFontSize(), 13, '无 localStorage 回落到 13');
    globalThis.window = { localStorage: fakeStorage('18') };
    eq(prefs.loadTerminalFontSize(), 18, '读取已保存的合法值');
    globalThis.window = { localStorage: fakeStorage('999') };
    eq(prefs.loadTerminalFontSize(), 13, '坏值 999 回落到 13');
    globalThis.window = { localStorage: fakeStorage('abc') };
    eq(prefs.loadTerminalFontSize(), 13, '坏值 abc 回落到 13');
    globalThis.window = { localStorage: fakeStorage('12.5') };
    eq(prefs.loadTerminalFontSize(), 13, '非整数 12.5 回落到 13');
    const storage = fakeStorage(undefined);
    globalThis.window = { localStorage: storage };
    eq(prefs.saveTerminalFontSize(16), 16, '写入返回归一化值');
    eq(storage.raw(prefs.TERMINAL_FONT_STORAGE_KEY), '16', '写入落盘到稳定键');
    eq(prefs.loadTerminalFontSize(), 16, '保存后可重新读取');
    eq(prefs.saveTerminalFontSize(99), 13, '越界写入回落 13');
    eq(storage.raw(prefs.TERMINAL_FONT_STORAGE_KEY), '13', '越界写入也落盘默认值');
    globalThis.window = {
      localStorage: {
        getItem() { throw new Error('denied'); },
        setItem() { throw new Error('denied'); },
      },
    };
    eq(prefs.loadTerminalFontSize(), 13, '读取异常静默回落');
    eq(prefs.saveTerminalFontSize(15), 15, '写入异常静默仍返回当前值');
  } finally {
    globalThis.window = previousWindow;
  }
}

// ③ 变更事件：通知 detail 已归一化，订阅可退订，缺省事件无副作用。
{
  const previousWindow = globalThis.window;
  const previousCustomEvent = globalThis.CustomEvent;
  const previousEvent = globalThis.Event;
  const listeners = new Map();
  const dispatched = [];
  globalThis.Event = class {
    constructor(type) { this.type = type; }
  };
  globalThis.CustomEvent = class extends globalThis.Event {
    constructor(type, options = {}) { super(type); this.detail = options.detail; }
  };
  const fakeWindow = {
    localStorage: fakeStorage(undefined),
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
    dispatchEvent(event) {
      dispatched.push(event);
      const listener = listeners.get(event.type);
      if (listener) listener(event);
      return Boolean(listener);
    },
  };
  try {
    globalThis.window = fakeWindow;
    const seen = [];
    const unsubscribe = prefs.subscribeTerminalFontSize((size) => seen.push(size));
    ok(listeners.has(prefs.TERMINAL_FONT_CHANGED_EVENT), '订阅注册自定义事件');
    eq(prefs.saveTerminalFontSize(17), 17, 'save 写入 17');
    eq(seen, [17], '已订阅组件收到 17');
    eq(dispatched.length, 1, '触发一次事件');
    eq(dispatched[0].detail, 17, '事件 detail 为归一化字号');
    eq(dispatched[0].type, 'acf:terminal-font-changed', '事件名稳定');
    eq(prefs.saveTerminalFontSize(30), 13, 'save 越界回落 13');
    eq(seen, [17, 13], '事件通知同样归一化');
    unsubscribe();
    eq(listeners.has(prefs.TERMINAL_FONT_CHANGED_EVENT), false, '退订移除监听');
    eq(prefs.saveTerminalFontSize(12), 12, '退订后仍可写入');
    eq(seen, [17, 13], '退订后不再收到通知');
    eq(prefs.subscribeTerminalFontSize(() => {}) instanceof Function, true, '订阅返回退订函数');
  } finally {
    globalThis.window = previousWindow;
    globalThis.CustomEvent = previousCustomEvent;
    globalThis.Event = previousEvent;
  }
}

// ④ 组件 / 设置页源码接线：共享同一偏好、只改 font-size、控件有无障碍属性。
{
  const sessionPane = readFileSync(resolve(here, 'components', 'TerminalSessionPane.tsx'), 'utf8');
  const bottomPane = readFileSync(resolve(here, 'components', 'BottomTerminalPane.tsx'), 'utf8');
  const settings = readFileSync(resolve(here, '..', 'pages', 'settings', 'AppearanceSection.tsx'), 'utf8');
  const texts = readFileSync(resolve(here, '..', 'pages', 'settings', 'settings-density-texts.ts'), 'utf8');

  for (const [name, src] of [['TerminalSessionPane', sessionPane], ['BottomTerminalPane', bottomPane]]) {
    ok(src.includes("from '../terminal-preferences'"), `${name} 导入共享偏好`);
    ok(src.includes('loadTerminalFontSize'), `${name} 挂载读取已保存偏好`);
    ok(src.includes('subscribeTerminalFontSize'), `${name} 订阅即时生效`);
    ok(src.includes('style={{ fontSize: `${terminalFontSize}px` }}'), `${name} 通过 inline fontSize 消费偏好`);
  }
  ok((sessionPane.match(/style=\{\{ fontSize: `\$\{terminalFontSize\}px` \}\}/g) || []).length === 2,
    '会话终端 pre 与 textarea 都应用字号');
  ok((bottomPane.match(/style=\{\{ fontSize: `\$\{terminalFontSize\}px` \}\}/g) || []).length === 1,
    '底部终端输出区应用字号');

  ok(settings.includes("from '../../local-agent/terminal-preferences'"), '设置页导入同一偏好模块');
  ok(settings.includes('saveTerminalFontSize'), '设置页写入共享偏好');
  ok(settings.includes('type="range"'), '设置页提供滑块控件');
  ok(settings.includes('data-testid="cfg-terminal-font-size"'), '设置页控件 testid 稳定');
  ok(settings.includes('aria-label={d('), '设置页控件有 aria-label');
  ok(settings.includes('title={d('), '设置页控件有 title');
  ok(settings.includes('min={12}') && settings.includes('max={18}'), '设置页 12–18px 输入范围');

  ok(texts.includes("'settings.density.appearance.terminalFontLabel': '终端字号'"), 'zh 终端字号文案');
  ok(texts.includes("'settings.density.appearance.terminalFontLabel': 'Terminal font size'"), 'en 终端字号文案');
  ok(texts.includes("'settings.density.appearance.terminalFontHint': '仅调整两端终端输出与输入的字号，当前已打开终端即时生效'"), 'zh 提示文案');
  ok(texts.includes("'settings.density.appearance.terminalFontHint': 'Changes only terminal output and input text in both panes; open terminals update immediately'"), 'en 提示文案');

  ok(!/font-mono text-ui-xs/.test(sessionPane), '会话终端不再混用界面字号类');
  ok(!bottomPane.includes('text-[11.5px]'), '底部终端不再固定 11.5px');
  ok(!/fontFamily|lineHeight|color|font-family|line-height|resizeTerminal|createTerminalSession|cols:/.test(
    readFileSync(resolve(here, 'terminal-preferences.ts'), 'utf8'),
  ), '偏好模块不碰字体族/行高/颜色/PTY 参数');
}

console.log(`ok - ${checks} checks · terminal-preferences selftest passed`);
