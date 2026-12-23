#!/usr/bin/env node
/**
 * 界面字号启动恢复自检（纯 Node，无 Electron）。
 *
 * 覆盖：值域归一/越界夹取/坏值回落、localStorage 读写、DOM 应用，
 * 以及 main.tsx 在 bootstrap 前同步接线 + use-config-state 复用同一模块。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  UI_FONT_SIZE_CSS_VAR,
  UI_FONT_SIZE_DEFAULT,
  UI_FONT_SIZE_MAX,
  UI_FONT_SIZE_MIN,
  UI_FONT_SIZE_STORAGE_KEY,
  applyStoredUiFontSize,
  applyUiFontSizeDom,
  clampUiFontSize,
  normalizeUiFontSize,
  readStoredUiFontSize,
  writeStoredUiFontSize,
} from './ui-font-size.ts';

let checks = 0;
const ok = (cond, msg) => {
  checks += 1;
  assert.ok(cond, msg);
};
const eq = (got, want, msg) => {
  checks += 1;
  assert.deepEqual(got, want, msg);
};

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
  };
}

function fakeRoot() {
  const props = {};
  return {
    props,
    style: {
      setProperty(name, value) {
        props[name] = value;
      },
    },
  };
}

// 1. 契约常量：存储键 / CSS 变量 / 值域与默认值。
eq(UI_FONT_SIZE_STORAGE_KEY, 'acf-ui-font-size', '存储键契约');
eq(UI_FONT_SIZE_CSS_VAR, '--ui-font-size', 'CSS 变量契约');
eq([UI_FONT_SIZE_MIN, UI_FONT_SIZE_MAX, UI_FONT_SIZE_DEFAULT], [12, 18, 14], '值域 12–18，默认 14');

// 2. clampUiFontSize：整数边界、越界夹取、四舍五入、非有限值回落。
eq(clampUiFontSize(12), 12);
eq(clampUiFontSize(18), 18);
eq(clampUiFontSize(14), 14);
eq(clampUiFontSize(11), 12, '低于下界夹到 12');
eq(clampUiFontSize(99), 18, '高于上界夹到 18');
eq(clampUiFontSize(-5), 12);
eq(clampUiFontSize(12.4), 12, '四舍五入');
eq(clampUiFontSize(12.5), 13);
eq(clampUiFontSize(17.6), 18);
eq(clampUiFontSize(Number.NaN), 14, 'NaN 回落默认');
eq(clampUiFontSize(Number.POSITIVE_INFINITY), 14);
eq(clampUiFontSize(Number.NEGATIVE_INFINITY), 14);

// 3. normalizeUiFontSize：localStorage 原始字符串（含空白/小数/越界/坏值）。
eq(normalizeUiFontSize('12'), 12);
eq(normalizeUiFontSize('18'), 18);
eq(normalizeUiFontSize(' 16 '), 16);
eq(normalizeUiFontSize('12.6'), 13);
eq(normalizeUiFontSize('99'), 18, '越界字符串夹到上界');
eq(normalizeUiFontSize('1'), 12, '越界字符串夹到下界');
eq(normalizeUiFontSize('0'), 12);
eq(normalizeUiFontSize(99), 18);
eq(normalizeUiFontSize(16.4), 16);
for (const bad of [null, undefined, '', '   ', 'abc', '12px', 'NaN', 'Infinity', true, {}, []]) {
  eq(normalizeUiFontSize(bad), 14, `坏值 ${String(bad)} 回落 14`);
}

// 4. localStorage 读写：缺省/坏值回落，越界夹取，异常不冒泡。
eq(readStoredUiFontSize(fakeStorage()), 14, '缺省回落 14');
eq(readStoredUiFontSize(fakeStorage({ [UI_FONT_SIZE_STORAGE_KEY]: '16' })), 16);
eq(readStoredUiFontSize(fakeStorage({ [UI_FONT_SIZE_STORAGE_KEY]: ' 17 ' })), 17);
eq(readStoredUiFontSize(fakeStorage({ [UI_FONT_SIZE_STORAGE_KEY]: '99' })), 18, '存储越界读取夹取');
eq(readStoredUiFontSize(fakeStorage({ [UI_FONT_SIZE_STORAGE_KEY]: '1' })), 12);
eq(readStoredUiFontSize(fakeStorage({ [UI_FONT_SIZE_STORAGE_KEY]: 'bad' })), 14);
eq(readStoredUiFontSize(fakeStorage({ [UI_FONT_SIZE_STORAGE_KEY]: '' })), 14);
eq(readStoredUiFontSize(null), 14, '显式不可用存储回落 14');
eq(
  readStoredUiFontSize({ getItem() { throw new Error('denied'); }, setItem() {} }),
  14,
  'getItem 抛错回落 14',
);
eq(readStoredUiFontSize(), 14, '无 window 环境不抛错，回落 14');

const store = fakeStorage();
eq(writeStoredUiFontSize(15, store), 15);
eq(store.map.get(UI_FONT_SIZE_STORAGE_KEY), '15', '写回键与十进制值');
eq(writeStoredUiFontSize(99, store), 18);
eq(store.map.get(UI_FONT_SIZE_STORAGE_KEY), '18', '写入前夹取');
eq(writeStoredUiFontSize(11.6, store), 12);
eq(store.map.get(UI_FONT_SIZE_STORAGE_KEY), '12');
let writeThrew = false;
try {
  writeStoredUiFontSize(16, { getItem() { return null; }, setItem() { throw new Error('quota'); } });
} catch {
  writeThrew = true;
}
ok(!writeThrew, 'setItem 抛错不冒泡');
eq(writeStoredUiFontSize(16, null), 16, '存储不可用时仍返回生效值');
eq(writeStoredUiFontSize(Number.NaN, null), 14, '写坏值回落默认 14');

// 5. DOM apply：写入 --ui-font-size 的 Npx 形式并同步 localStorage。
const root = fakeRoot();
const rootStore = fakeStorage({ [UI_FONT_SIZE_STORAGE_KEY]: '16' });
eq(applyUiFontSizeDom(16, root, rootStore), 16);
eq(root.props[UI_FONT_SIZE_CSS_VAR], '16px', '设置 html 的 --ui-font-size 为 Npx');
eq(rootStore.map.get(UI_FONT_SIZE_STORAGE_KEY), '16');
eq(applyUiFontSizeDom(100, root, rootStore), 18);
eq(root.props[UI_FONT_SIZE_CSS_VAR], '18px');
eq(applyUiFontSizeDom('bad', root, rootStore), 14);
eq(root.props[UI_FONT_SIZE_CSS_VAR], '14px', '坏值也落到安全默认值');
eq(applyUiFontSizeDom(13, null, rootStore), 13, '根元素不可用仍返回生效值');
eq(rootStore.map.get(UI_FONT_SIZE_STORAGE_KEY), '13');

const bootRoot = fakeRoot();
const bootStore = fakeStorage({ [UI_FONT_SIZE_STORAGE_KEY]: '17' });
eq(applyStoredUiFontSize(bootRoot, bootStore), 17);
eq(bootRoot.props[UI_FONT_SIZE_CSS_VAR], '17px', '启动恢复已存字号');
eq(bootStore.map.get(UI_FONT_SIZE_STORAGE_KEY), '17');
const clampedRoot = fakeRoot();
const clampedStore = fakeStorage({ [UI_FONT_SIZE_STORAGE_KEY]: '99' });
eq(applyStoredUiFontSize(clampedRoot, clampedStore), 18);
eq(clampedRoot.props[UI_FONT_SIZE_CSS_VAR], '18px', '启动时越界值也夹取');
eq(clampedStore.map.get(UI_FONT_SIZE_STORAGE_KEY), '18', '启动时把归一后的值写回');
eq(applyStoredUiFontSize(), 14, '无 window/document 环境启动不抛错');

// 6. 启动路径源码接线：main.tsx 模块顶层、bootstrap 之前同步调用。
const here = import.meta.dirname;
const mainSrc = readFileSync(resolve(here, '../main.tsx'), 'utf8');
const mainImport = mainSrc.match(/import\s*\{([^}]+)\}\s*from\s*['"]\.\/theme\/ui-font-size['"]/);
ok(Boolean(mainImport), 'main.tsx 从 ./theme/ui-font-size 导入');
const mainNames = new Set(
  (mainImport?.[1] ?? '').split(',').map((part) => part.trim().split(/\s+as\s+/)[0]).filter(Boolean),
);
ok(mainNames.has('applyStoredUiFontSize'), 'main.tsx 导入 applyStoredUiFontSize');
const callMatch = /^applyStoredUiFontSize\(\);\s*$/m.exec(mainSrc);
ok(Boolean(callMatch), 'main.tsx 在模块顶层调用 applyStoredUiFontSize()');
const callAt = callMatch ? callMatch.index : -1;
const bootstrapAt = mainSrc.indexOf('async function bootstrap');
ok(callAt >= 0 && bootstrapAt > callAt, '启动字号在 bootstrap（异步 IPC）之前同步生效');
const beforeCall = callAt >= 0
  ? mainSrc.slice(0, callAt).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  : '';
ok(!/\bawait\b/.test(beforeCall), '字号应用前无 await 阻塞');

const htmlSrc = readFileSync(resolve(here, '../index.html'), 'utf8');
const initAt = htmlSrc.indexOf('./theme/theme-init.ts');
const mainAt = htmlSrc.indexOf('./main.tsx');
ok(initAt >= 0 && mainAt > initAt, 'index.html 先加载 theme-init 再加载 main.tsx');
ok(
  /<script\s+type=["']module["']\s+src=["']\.\/main\.tsx["']\s*><\/script>/.test(htmlSrc),
  'main.tsx 以 module 脚本加载（解析完成后、React 挂载前执行）',
);

// 7. 设置页复用同一模块：不留第二份存储键/实现，读写与 apply 都走共享函数。
const stateSrc = readFileSync(resolve(here, '../pages/settings/use-config-state.ts'), 'utf8');
const stateImport = stateSrc.match(/import\s*\{([^}]+)\}\s*from\s*['"]\.\.\/\.\.\/theme\/ui-font-size['"]/);
ok(Boolean(stateImport), 'use-config-state 从同一模块导入');
const stateNames = new Set(
  (stateImport?.[1] ?? '').split(',').map((part) => part.trim().split(/\s+as\s+/)[0]).filter(Boolean),
);
ok(
  stateNames.has('readStoredUiFontSize') && stateNames.has('applyUiFontSizeDom'),
  '设置页复用同一读取/apply 函数',
);
ok(!stateSrc.includes('acf-ui-font-size'), '设置页不再重复硬编码存储键');
ok(
  !/function\s+readStoredFontSize\b/.test(stateSrc) && !/function\s+applyUiFontSizeDom\b/.test(stateSrc),
  '设置页不再保留第二份实现',
);
ok(
  /useState<number>\(\(\)\s*=>\s*readStoredUiFontSize\(\)\)/.test(stateSrc),
  '初始字号经共享读取函数恢复',
);
ok(/applyUiFontSizeDom\(uiFontSize\)/.test(stateSrc), 'effect 经共享 apply 应用字号');
ok(
  /setUiFontSizeState\(applyUiFontSizeDom\(px\)\)/.test(stateSrc),
  '设置页调整字号经共享 apply 并写回归一值',
);

const cssSrc = readFileSync(resolve(here, '../styles/globals.css'), 'utf8');
ok(/--ui-font-size:\s*14px\s*;/.test(cssSrc), 'globals.css 默认字号仍为 14px');

console.log(`ui-font-size selftest: ${checks} 条断言通过`);
