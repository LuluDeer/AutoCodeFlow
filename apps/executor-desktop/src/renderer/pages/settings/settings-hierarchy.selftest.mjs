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

// 父组件的定位 effect 在首帧查找字段；不能等折叠组自己的 effect 才渲染。
const primitives = load('SettingsPrimitives.tsx');
for (const open of [undefined, false]) {
  const group = elements(primitives.CollapsibleGroup({ open, reveal: true, title: 'network' }));
  assert.equal(group.find((node) => node.type === 'button').props['aria-expanded'], true);
}

// 用真实控件和配置编辑器检查默认数值约束及单选键盘导航。
stubs['./SettingsPrimitives'] = primitives;
stubs['./provider-presets'] = load('provider-presets.ts');
stubs['./models-section-draft'] = { formatReasoningLabel: () => 'medium' };
Object.assign(stubs['../../ui'], { Badge: 'span', Input: 'input', Button: 'button' });
const { ProviderModelsSection } = load('models-section-model-list.tsx');
const patches = [];
const list = ProviderModelsSection({
  t, expandedModel: 'test', newModelInput: '',
  draft: { model: 'test', models: ['test'], modelConfigs: {
    test: { contextWindow: '200000', thinkingBudget: '8192', reasoningEffort: 'medium' },
  } },
  onPatchModelConfig: (...args) => patches.push(args),
});
const row = elements(list).find((node) => node.props.modelId === 'test');
const editor = elements(row.type(row.props)).find((node) => node.props.modelId === 'test');
const controls = elements(editor.type(editor.props));
const numeric = controls.filter(({ props }) => props.type === 'number' && props.value);
assert.equal(numeric.length, 2);
for (const { props } of numeric) {
  assert.equal((Number(props.value) - props.min) % props.step, 0);
}
const radios = controls.filter((node) => node.props.role === 'radio');
assert.deepEqual(radios.filter((node) => node.props.tabIndex === 0).map((node) => node.props['aria-checked']), [true]);
radios.find((node) => node.props.tabIndex === 0).props.onKeyDown({
  key: 'End', preventDefault() {}, stopPropagation() {}, currentTarget: {},
});
assert.deepEqual(patches, [['test', 'reasoningEffort', 'max']]);
console.log('settings-hierarchy: 分区、搜索定位、输入法、状态跳转、折叠组、模型数值和键盘操作通过（内存替身）');
