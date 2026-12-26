/** 设置导航交互（内存替身）：node src/renderer/pages/settings/settings-hierarchy.selftest.mjs */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Children, isValidElement } from 'react';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const t = (key) => key;
const stubs = {
  react: { useRef: (current) => ({ current }), useState: (value) => [value], useEffect() {} },
  '../../ui': { cn: (...classes) => classes.filter(Boolean).join(' '), StatusDot: 'i', Switch: 'button', NativeSelect: 'select' },
  '../../assets/acf-fox.png': { default: 'fox' },
  '../../i18n': { createCfgTexts: () => t, resolveRendererLocale: () => 'zh' },
  '../../components/shell/nav': { SIDEBAR_WIDTH: 256 },
  '../../components/shell/ShellChromeContext': { useShellChrome: () => null },
  '../config/ConfigSearchBox': { default: 'search-box' },
  '../config/about-view': { uiLanguageValue: () => 'zh' },
  '../../local-agent/texts': {},
  './SettingsPrimitives': { SettingsGroup: 'section', SettingsRow: 'div', SegmentedControl: 'div' },
  '../../tab-switch': { requestTabSwitch: (tab) => events.push(tab) },
};
function load(file) {
  const src = readFileSync(new URL(file, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(src, {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('require', 'exports', outputText)((id) => stubs[id] ?? require(id), exports);
  return exports;
}
function elements(node) {
  if (!isValidElement(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}

const events = [];
const state = {
  t, active: 'appearance', dirtySections: new Set(['connection']),
  form: {}, savedForm: {}, enabledProviderCount: 2,
  setActive: (id) => events.push(id), setSearchQuery: (value) => events.push(value),
  pickSearchResult: (result) => events.push(result),
};
stubs['./model'] = load('model.ts');
const nav = elements(load('SettingsNav.tsx').default({ state }));
const views = nav.filter((node) => node.props['data-view']);
assert.deepEqual(views.map((node) => node.props['data-view']), stubs['./model'].VIEWS.map((view) => view.id));
assert.deepEqual(views.filter((node) => node.props['aria-current'] === 'page').map((node) => node.props['data-view']), ['appearance']);
const dirtyId = views.find((node) => node.props['data-view'] === 'connection').props['aria-describedby'];
assert.ok(dirtyId && nav.some((node) => node.props.id === dirtyId));
nav.find((node) => node.props['data-testid'] === 'settings-back-to-workbench').props.onClick();
views.at(-1).props.onClick();
assert.deepEqual(events.splice(0), ['workbench', 'system']);

const search = nav.find((node) => node.type === 'search-box').props;
const wrapper = nav.find((node) => node.props.onKeyDownCapture).props;
const items = nav.find((node) => node.props.ref).props.ref;
items.current = { querySelector: (selector) => ({ focus: () => events.push(selector) }) };
const field = { kind: 'field', id: 'uiFontSize', section: 'appearance' };
const section = { kind: 'section', id: 'system', section: 'system' };
search.onPick(field);
search.onPick(section);
assert.deepEqual(events.splice(0), [field, section, '[data-view="system"]'], '字段命中不抢焦点，分区命中回到对应导航项');
for (const inside of [true, false]) wrapper.onBlur({ currentTarget: { contains: () => inside } });
assert.deepEqual(events.splice(0), [''], '焦点移向列表内的选项时不提前清空');
for (const isComposing of [true, false]) {
  wrapper.onKeyDownCapture({ nativeEvent: { isComposing }, stopPropagation: () => events.push(isComposing) });
}
assert.deepEqual(events.splice(0), [true], '输入法确认不触发搜索跳转');

globalThis.window = { electronAPI: {} };
const general = load('GeneralSection.tsx').default({ state });
const shortcuts = elements(general).filter((node) => node.type === 'button' && node.props.onClick);
for (const shortcut of shortcuts) shortcut.props.onClick();
assert.deepEqual(events, ['connection', 'models', 'agent']);
console.log('settings-hierarchy: 分区、当前项、脏点、返回、搜索焦点、输入法和三个状态跳转通过（内存替身）');
