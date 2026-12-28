/**
 * R32 refs #8 + Wave 42 DESK-4：模型选择器（混合模型分组 + 可用性标注）自检（node 直接运行）。
 *
 * 覆盖：
 *  A. 纯函数 modelPickerGroups：分组口径（label 或 id）、model/models/modelConfigs
 *     并集去重保序、禁用/缺字段 reason、次模型解锁（值为 providerId/modelName）、
 *     当前模型不在列表仍保留并标不可用；
 *  B. 组件真执行：ModelPicker 按 企业企业中继 / 本机直连 / 已探测本机 三段分组渲染
 *     role=group，搜索框过滤、Refresh Probe、能力/延迟徽标，扁平 roving tabindex /
 *     aria-activedescendant / Home End 上下键覆盖全部 option（含不可用项），
 *     Enter/点击对不可用项不触发 onModelChange，对主模型 / 次模型 / 中继模型 /
 *     已探测模型分别产出 provider.id、providerId/modelName、__relay_model__|…、
 *     __discovered__|… 选择值；
 *  C. 源码接线锚点：复用 buildHybridPickerSections/filterHybridPickerSections、
 *     零新 IPC、既有 data-testid 与键盘锚点不变。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;

let checks = 0;
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };

function compile(file) {
  return ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
}

function loadTs(file, deps = {}) {
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', compile(file))(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`model-picker selftest: ${file} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const helper = loadTs(resolve(here, 'model-picker-groups.ts'));
const { modelPickerGroups, modelPickerReasonText } = helper;

const provider = (over = {}) => ({
  id: 'p1',
  label: '供应商甲',
  model: 'chat-main',
  models: ['chat-main', 'chat-alt'],
  modelConfigs: { 'chat-main': {}, 'chat-alt': {}, 'chat-cfg': {} },
  baseUrlMasked: 'https://x/v1',
  apiKeyMasked: true,
  apiKeyPlaintext: false,
  enabled: true,
  ...over,
});

// ── A. 纯函数 ────────────────────────────────────────────────────────────────
{
  const groups = modelPickerGroups([provider()], 'p1');
  eq(groups.length, 1, '一个供应商 → 一个分组');
  eq(groups[0].label, '供应商甲', '分组名优先 label');
  eq(groups[0].providerId, 'p1', '分组携带 providerId');
  eq(groups[0].items.map((i) => i.label), ['chat-main', 'chat-alt', 'chat-cfg'], '主模型 + models + modelConfigs keys 并集保序');
  eq(groups[0].items.map((i) => i.primary), [true, false, false], '仅 provider.model 为主模型');
  // W42 DESK-4：放开次模型选择 —— 主模型与次模型都可经 onModelChange 切换。
  eq(groups[0].items.map((i) => i.available), [true, true, true], '主模型与次模型均可经 onModelChange 切换');
  eq(groups[0].items.map((i) => i.reason), [undefined, undefined, undefined], '可选模型不带不可用 reason');
  eq(groups[0].items[0].value, 'p1', '主模型 value 仍为 provider.id（兼容既有 onModelChange 入参）');
  eq(groups[0].items[1].value, 'p1/chat-alt', '次模型 value 为 providerId/modelName');
  eq(groups[0].items.map((i) => i.selected), [true, false, false], '当前模型落在主模型项');
  ok(groups[0].items[1].reasonText === undefined, '可选模型不带不可用文案');

  // 去重保序：models 重复、modelConfigs 重复主模型/已有项
  const dedup = modelPickerGroups([provider({
    models: ['chat-main', 'chat-alt', 'chat-alt', ''],
    modelConfigs: { 'chat-main': {}, 'chat-cfg': {}, 'chat-alt': {} },
  })], 'p1');
  eq(dedup[0].items.map((i) => i.label), ['chat-main', 'chat-alt', 'chat-cfg'], '跨字段并集去重且保序');

  // label 缺失回退 id；id 缺失回退 label
  eq(modelPickerGroups([provider({ label: '', id: 'p-id' })], 'p-id')[0].label, 'p-id', 'label 为空回退 id');
  const noId = modelPickerGroups([provider({ id: '', label: '仅标签' })], null);
  eq(noId[0].label, '仅标签', 'id 缺失仍按 label 分组');
  ok(noId[0].items.every((i) => !i.available && i.reason === 'missing-id'), 'id 缺失 → 不可选且标 missing-id');

  // 禁用供应商
  const disabled = modelPickerGroups([provider({ enabled: false })], 'p1');
  eq(disabled[0].reason, 'provider-disabled', 'enabled=false → provider-disabled');
  eq(disabled[0].items.map((i) => i.available), [false, false, false], '禁用供应商下所有模型不可选');
  ok(disabled[0].items.every((i) => i.reason === 'provider-disabled'), '每个条目带 provider-disabled reason');
  eq(disabled[0].items.map((i) => i.selected), [true, false, false], '当前选中项仍可见且选中（标不可用）');
  ok(disabled[0].items.every((i) => i.reasonText === modelPickerReasonText('provider-disabled', 'zh')), 'reason 文案与 reason 一致');

  // 缺字段：缺 enabled / 缺主模型 / 缺全部模型名
  const missingEnabled = modelPickerGroups([provider({ enabled: undefined })], null);
  eq(missingEnabled[0].items.map((i) => i.available), [false, false, false], 'enabled 缺失 → 不可选');
  eq(missingEnabled[0].items[0].reason, 'missing-enabled', 'enabled 缺失 → missing-enabled');
  const noPrimary = modelPickerGroups([provider({ model: '', models: ['a', 'b'], modelConfigs: undefined })], 'p1');
  eq(noPrimary[0].items.map((i) => i.label), ['a', 'b'], '主模型缺失仍列出 models');
  ok(noPrimary[0].items.every((i) => i.reason === 'missing-primary-model' && !i.available), '主模型缺失 → 全部标 missing-primary-model');
  eq(noPrimary[0].items.map((i) => i.selected), [false, false], '主模型缺失 → 候选均不可选且不误标选中');
  const noModels = modelPickerGroups([provider({ model: '', models: [], modelConfigs: {} })], null);
  eq(noModels[0].items.length, 1, '无任何模型名 → 一条缺模型占位');
  eq(noModels[0].items[0].reason, 'missing-model', '缺模型 → missing-model');
  ok(!noModels[0].items[0].available, '缺模型占位不可选');

  // 当前模型不在列表：保留可见并标不可用（字符串与 view 两种入参）
  const ghostStr = modelPickerGroups([provider()], 'ghost');
  eq(ghostStr.length, 2, '未知当前模型追加当前分组');
  eq(ghostStr[1].label, 'ghost', '当前分组展示当前模型 id');
  eq(ghostStr[1].reason, 'current-unavailable', '当前分组标 current-unavailable');
  eq(ghostStr[1].items[0].selected, true, '当前项 selected=true');
  eq(ghostStr[1].items[0].available, false, '当前项不可选');
  eq(ghostStr[1].items[0].value, '', '当前项无可切换 value');
  const ghostView = modelPickerGroups([provider()], { ...provider(), id: 'ghost', label: '已删除的供应商', model: 'old-model' });
  eq(ghostView[1].label, '已删除的供应商', 'view 入参用 label 展示');
  eq(ghostView[1].items[0].label, 'old-model', 'view 入参用 model 展示');
  eq(ghostView[1].items[0].selected, true, 'view 入参当前项选中');
  const relayOnly = modelPickerGroups([provider()], '__relay__');
  eq(relayOnly.length, 1, '__relay__ 由组件自管，不追加当前分组');

  // 当前模型命中的是已禁用/不在 enabled 列表中的 provider：不重复追加
  const disabledCurrent = modelPickerGroups([provider({ enabled: false })], 'p1');
  eq(disabledCurrent.length, 1, '当前模型已在分组中则不追加重复分组');

  // 多供应商顺序与空值容错
  const multi = modelPickerGroups([
    provider({ id: 'a', label: 'A', model: 'a1', models: undefined, modelConfigs: undefined }),
    provider({ id: 'b', label: 'B', model: 'b1', models: ['b1'], modelConfigs: undefined }),
  ], 'b');
  eq(multi.map((g) => g.label), ['A', 'B'], '分组顺序沿用输入顺序');
  eq(multi[1].items.map((i) => i.selected), [true], '第二组当前主模型选中');
  eq(modelPickerGroups(null, 'x'), [], '非数组输入返回空');
  eq(modelPickerGroups([], 'x').length, 1, '空列表 + 当前模型 → 保留当前分组');
  eq(modelPickerGroups([], ''), [], '空列表 + 无当前模型 → 空');

  // 英文 reason 文案
  ok(modelPickerReasonText('provider-disabled', 'en') === 'Provider disabled', '英文 reason 可解析');
}

// ── B. 组件真执行：分组 + 键盘 roving ─────────────────────────────────────────
{
  const slots = [];
  let cursor = 0;
  const createElement = (type, props, ...children) => {
    const kids = children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true);
    if (typeof type === 'function') return type({ ...(props || {}), children: kids });
    return { type: String(type), props: props || {}, children: kids };
  };
  const react = {
    __esModule: true,
    createElement,
    Fragment: Symbol.for('model-picker.Fragment'),
    useState(init) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
      return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }];
    },
    useRef(value) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = { current: value };
      return slots[i];
    },
    useMemo(fn) { return fn(); },
  };
  react.default = react;
  const T = (key, ...args) => key + (args.length ? `(${args.join('|')})` : '');
  const ui = createUiStub(createElement);
  const lucide = createLucideStub(createElement);
  const landingModule = loadTs(resolve(here, 'components', 'WorkbenchLanding.tsx'), {
    react,
    '../../i18n': { getRendererLocale: () => 'zh' },
    '../../ui': ui,
    'lucide-react': lucide,
    '../texts': { lt: T },
    '../workbench-empty': loadTs(resolve(here, 'workbench-empty.ts')),
    '../workbench-empty-texts': { tWbEmpty: (key) => key },
    './shared': { t: T },
    './WorkbenchLandingParts': {
      AdvancedOptions: () => null,
      ExecOffNotice: () => null,
      LandingAlerts: () => null,
      ReadinessStrip: () => null,
    },
    '../composer/PermissionMenu': { PermissionMenu: () => null },
    './WorkbenchComposer': { __esModule: true, default: () => null },
    '../draft-greeting': loadTs(resolve(here, 'draft-greeting.ts')),
    '../model-picker-groups': helper,
    '../../assets/acf-fox.png': { __esModule: true, default: '' },
  });
  const { ModelPicker } = landingModule;
  ok(typeof ModelPicker === 'function', 'ModelPicker 已导出');
  eq(typeof landingModule.pickerNextIndex, 'function', 'pickerNextIndex 仍导出');

  const nodesOf = (tree) => {
    const out = [];
    const walk = (node) => {
      if (!node || typeof node !== 'object') return;
      out.push(node);
      for (const child of node.children || []) walk(child);
    };
    walk(tree);
    return out;
  };
  const optionsOf = (tree) => nodesOf(tree).filter((n) => n.props?.role === 'option');
  const groupsOf = (tree) => nodesOf(tree).filter((n) => n.props?.role === 'group' && n.props?.['data-testid'] === 'wb-model-group');
  const listboxOf = (tree) => nodesOf(tree).find((n) => n.props?.role === 'listbox');
  const tabStops = (tree) => optionsOf(tree).map((n) => n.props.tabIndex);
  const selectedOf = (tree) => optionsOf(tree).map((n) => n.props['aria-selected']);
  const keydown = (key) => {
    const event = {
      key,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() { event.defaultPrevented = true; },
      stopPropagation() { event.propagationStopped = true; },
    };
    return event;
  };
  const attachOptionFocus = (tree, focused) => {
    optionsOf(tree).forEach((node, index) => {
      if (typeof node.props.ref === 'function') node.props.ref({ focus() { focused.push(index); } });
    });
  };
  const rafFrames = [];
  const prevRaf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (cb) => { rafFrames.push(cb); return rafFrames.length; };
  const flushRaf = () => { for (const frame of rafFrames.splice(0)) frame(); };

  const modelLog = [];
  const modelFocused = [];
  const modelList = [
    {
      id: 'p1', label: '供应商甲', model: 'main-1', models: ['main-1', 'alt-1'],
      modelConfigs: { 'main-1': {}, 'cfg-1': {} }, enabled: true,
    },
    { id: 'p2', label: '供应商乙', model: 'main-2', enabled: true },
    { id: 'p3', label: '已禁用供应商', model: 'main-3', enabled: false },
  ];
  const modelProps = {
    open: true,
    onOpenChange(next) { modelLog.push(['open', next]); },
    models: modelList,
    model: 'p1',
    currentModel: modelList[0],
    currentModelLabel: '供应商甲',
    relayReady: true,
    busy: false,
    onModelChange(value) { modelLog.push(['model', value]); },
  };
  const reset = () => { slots.length = 0; cursor = 0; };
try {
    reset();
    let tree = ModelPicker(modelProps);
    let opts = optionsOf(tree);
    // 混合分组：Enterprise(relay 默认) 1 + Local(p1 主/2 次模型 + p2 + p3) 5 = 6
    eq(opts.length, 6, '模型 option 数：relay 默认 + 本机全部模型（含放开后的次模型）');
    eq(groupsOf(tree).map((g) => g.props['data-section']), ['enterprise', 'local'], 'role=group 按企业中继 / 本机直连分组');
    eq(groupsOf(tree).map((g) => g.props['aria-label']), ['企业云端中继', '本机直连 · 零出域'], 'role=group 的 aria-label 用分组标题');
    ok(groupsOf(tree).every((g) => typeof g.props.key === 'string' && g.props.key.length > 0), '每个分组有稳定 key');
    eq(opts.map((o) => o.props['data-available']), ['true', 'true', 'true', 'true', 'true', 'false'], 'data-available：仅禁用供应商不可用，次模型已解锁可用');
    eq(opts.map((o) => o.props['data-model-kind']), ['relay-default', 'local', 'local', 'local', 'local', 'local'], 'data-model-kind 标出中继 / 本机来源');
    eq(selectedOf(tree), [false, true, false, false, false, false], 'aria-selected 只落当前可用模型（主模型 p1）');
    eq(tabStops(tree), [-1, 0, -1, -1, -1, -1], '初始 roving tabindex 落当前模型');
    eq(listboxOf(tree).props['aria-activedescendant'], opts[1].props.id, 'aria-activedescendant 指向当前项');
    ok(opts.every((o) => typeof o.props.id === 'string' && o.props.id.length > 0), '每个 option 仍有唯一 id');
    ok(opts.every((o) => o.props['data-testid'] === 'wb-model-option'), '既有 wb-model-option testid 兼容');
    ok(nodesOf(opts[5]).some((n) => n.props?.['data-testid'] === 'wb-model-option-reason'), '不可用 option（禁用供应商）渲染 reason 文案');
    ok(!nodesOf(opts[2]).some((n) => n.props?.['data-testid'] === 'wb-model-option-reason'), '可用次模型不渲染 reason 文案');
    const input = nodesOf(tree).find((n) => n.props?.['data-testid'] === 'wb-model-search');
    eq(input.props.autoFocus, true, '模型选择器打开后立即输入，无需额外 Tab');
    eq(input.props.role, 'combobox', '搜索框标注为组合框');
    eq(input.props['aria-controls'], listboxOf(tree).props.id, '搜索框关联模型列表');
    eq(input.props['aria-activedescendant'], opts[1].props.id, '搜索框读出当前模型');
    const ime = keydown('Enter');
    input.props.onKeyDown({ ...ime, nativeEvent: { isComposing: true } });
    eq(modelLog, [], '输入法确认时不提前选择或关闭模型');
    ok(nodesOf(tree).some((n) => n.props?.['data-testid'] === 'wb-model-refresh-probe'), '模型选择器提供 Refresh Probe 按钮');

    let triggerFocused = 0;
    nodesOf(tree).find((n) => n.props?.['data-testid'] === 'wb-model-picker-trigger').props.ref.current = {
      focus() { triggerFocused += 1; },
    };

    // ArrowDown：当前 index=1 → 2（p1 次模型 alt-1，DESK-4 后已可用）
    attachOptionFocus(tree, modelFocused);
    listboxOf(tree).props.onKeyDown(keydown('ArrowDown'));
    eq(modelFocused, [2], 'ArrowDown 到同组下一项（次模型 alt-1）');
    cursor = 0; tree = ModelPicker(modelProps);
    eq(tabStops(tree), [-1, -1, 0, -1, -1, -1], 'roving tabindex 跟随激活项');
    eq(selectedOf(tree), [false, true, false, false, false, false], '移动激活项不改 aria-selected');

    // ArrowUp 回到上一项
    attachOptionFocus(tree, modelFocused);
    listboxOf(tree).props.onKeyDown(keydown('ArrowUp'));
    eq(modelFocused, [2, 1], 'ArrowUp 回到上一项');
    cursor = 0; tree = ModelPicker(modelProps);

    // End 到末项（禁用供应商的模型），Home 回首项（relay）
    attachOptionFocus(tree, modelFocused);
    listboxOf(tree).props.onKeyDown(keydown('End'));
    eq(modelFocused, [2, 1, 5], 'End 到末项（禁用供应商的模型）');
    cursor = 0; tree = ModelPicker(modelProps);
    eq(tabStops(tree), [-1, -1, -1, -1, -1, 0], 'End 后 roving 到末项');
    attachOptionFocus(tree, modelFocused);
    listboxOf(tree).props.onKeyDown(keydown('Home'));
    eq(modelFocused, [2, 1, 5, 0], 'Home 到首项 relay');
    cursor = 0; tree = ModelPicker(modelProps);
    eq(tabStops(tree), [0, -1, -1, -1, -1, -1], 'Home 后 roving 到首项');

    // 不可用项（index 5 禁用供应商模型）上 Enter：不触发 onModelChange、不关闭
    cursor = 0; tree = ModelPicker(modelProps);
    attachOptionFocus(tree, modelFocused);
    listboxOf(tree).props.onKeyDown(keydown('End'));
    cursor = 0; tree = ModelPicker(modelProps);
    modelLog.length = 0;
    let ev = keydown('Enter');
    listboxOf(tree).props.onKeyDown(ev);
    eq(ev.defaultPrevented, true, '不可用项 Enter 仍 preventDefault');
    eq(modelLog, [], '不可用项 Enter 不触发 onModelChange / 不关闭');
    cursor = 0; tree = ModelPicker(modelProps);
    // 点击不可用项同样不选中
    opts = optionsOf(tree);
    eq(opts[5].props['data-available'], 'false', '点击用例定位到禁用供应商（不可用）');
    opts[5].props.onClick();
    eq(modelLog, [], '不可用项 onClick 不触发 onModelChange');

    // 可用项上 Enter：走既有 onModelChange(value) + 关闭 + 回焦
    cursor = 0; tree = ModelPicker(modelProps);
    attachOptionFocus(tree, modelFocused);
    listboxOf(tree).props.onKeyDown(keydown('End')); // 5 禁用
    cursor = 0; tree = ModelPicker(modelProps);
    attachOptionFocus(tree, modelFocused);
    listboxOf(tree).props.onKeyDown(keydown('ArrowDown')); // 0 relay
    cursor = 0; tree = ModelPicker(modelProps);
    attachOptionFocus(tree, modelFocused);
    listboxOf(tree).props.onKeyDown(keydown('ArrowDown')); // 1 主模型 p1
    cursor = 0; tree = ModelPicker(modelProps);
    modelLog.length = 0;
    listboxOf(tree).props.onKeyDown(keydown('Enter'));
    eq(modelLog, [['model', 'p1'], ['open', false]], '可用项 Enter 走既有 onModelChange(provider.id) 并关闭');
    eq(rafFrames.length, 1, '可用项选中后调度回焦');
    flushRaf();
    eq(triggerFocused, 1, 'Enter 选中后焦点回 trigger');

    // 点击次模型：DESK-4 放开次模型选择，值 providerId/modelName
    cursor = 0; tree = ModelPicker(modelProps);
    modelLog.length = 0;
    opts = optionsOf(tree);
    opts[2].props.onClick();
    eq(modelLog, [['model', 'p1/alt-1'], ['open', false]], '次模型点击走 onModelChange(providerId/modelName)');

    // 点击主模型：沿用 provider.id
    cursor = 0; tree = ModelPicker(modelProps);
    modelLog.length = 0;
    opts = optionsOf(tree);
    opts[1].props.onClick();
    eq(modelLog, [['model', 'p1'], ['open', false]], '可用项点击走既有 onModelChange');

    // 搜索过滤：输入 '已禁用' → 只剩禁用供应商模型，且不可用项仍渲染
    cursor = 0; tree = ModelPicker(modelProps);
    const search = nodesOf(tree).find((n) => n.props?.['data-testid'] === 'wb-model-search');
    ok(!!search, '存在搜索框节点');
    search.props.onChange({ target: { value: '已禁用' } });
    cursor = 0; tree = ModelPicker(modelProps);
    eq(optionsOf(tree).length, 1, '搜索按供应商名命中禁用供应商的模型');
    eq(optionsOf(tree)[0].props['data-available'], 'false', '搜索命中的禁用模型仍标不可用');

    // 当前模型不在 models：保留可见、选中、不可用，且键盘仍可到达
    cursor = 0; slots.length = 0; cursor = 0;
    tree = ModelPicker({ ...modelProps, model: 'ghost', currentModel: null, currentModelLabel: 'ghost' });
    opts = optionsOf(tree);
    eq(opts.length, 7, '未知当前模型仍以 option 呈现（追加当前条目）');
    eq(opts[6].props['aria-selected'], true, '未知当前模型为选中项');
    eq(opts[6].props['aria-disabled'], true, '未知当前模型标不可用');
    eq(opts[6].props['data-available'], 'false', '未知当前模型 data-available=false');
    eq(listboxOf(tree).props['aria-activedescendant'], opts[6].props.id, '未知当前模型 aria-activedescendant 正确');
    eq(tabStops(tree)[6], 0, '未知当前模型是唯一 tab stop');
    ok(nodesOf(opts[6]).some((n) => n.props?.['data-testid'] === 'wb-model-option-reason'), '未知当前模型带 reason 文案');
    // 从当前项 ArrowDown 循环到 relay
    attachOptionFocus(tree, modelFocused);
    listboxOf(tree).props.onKeyDown(keydown('ArrowDown'));
    eq(modelFocused[modelFocused.length - 1], 0, '当前不可用项仍可参与循环导航');

    // relay 未就绪时：选中 relay 仍保留且标不可用；未选中时不出现
    slots.length = 0; cursor = 0;
    tree = ModelPicker({ ...modelProps, model: '__relay__', currentModel: null, relayReady: false });
    opts = optionsOf(tree);
    eq(opts[0].props['aria-selected'], true, 'relay 当前选中即使未就绪也保留');
    eq(opts[0].props['aria-disabled'], true, 'relay 未就绪标不可用');
    eq(opts.length, 6, 'relay 未就绪且选中时：relay + 本机 5 个模型');
    slots.length = 0; cursor = 0;
    tree = ModelPicker({ ...modelProps, model: 'p1', currentModel: modelList[0], relayReady: false });
    eq(optionsOf(tree).length, 5, 'relay 未就绪且未选中 → 不出现 relay option');
    eq(groupsOf(tree).map((g) => g.props['data-section']), ['local'], 'relay 未就绪 → 仅本机直连分组');

    // 混合快照：企业中继模型 + 已探测本机模型（含 embedding 仅展示不可选）+ 延迟/能力徽标
    const hybridSnapshot = {
      localConfigured: [],
      localDiscovered: [
        {
          id: 'ollama:qwen2.5:7b', providerId: 'ollama', providerLabel: 'Ollama', model: 'qwen2.5:7b', label: 'qwen2.5:7b',
          baseUrl: 'http://127.0.0.1:11434/v1', source: 'ollama', capability: 'chat', latencyMs: 42,
          supportsVision: false, supportsTools: true, contextWindow: 32768,
        },
        {
          id: 'lm-studio:bge-m3', providerId: 'lm-studio', providerLabel: 'LM Studio', model: 'bge-m3', label: 'bge-m3',
          baseUrl: 'http://127.0.0.1:1234/v1', source: 'lm-studio', capability: 'embedding',
          supportsVision: false, supportsTools: false,
        },
      ],
      enterpriseRelayModels: [
        { id: 'deepseek/deepseek-chat', label: 'DeepSeek Chat', provider: 'deepseek', supportsVision: false, supportsTools: true, contextWindow: 64000 },
      ],
      probedAt: '2026-12-26T00:00:00.000Z',
    };
    slots.length = 0; cursor = 0;
    tree = ModelPicker({ ...modelProps, hybrid: hybridSnapshot, hybridLoading: false });
    opts = optionsOf(tree);
    eq(groupsOf(tree).map((g) => g.props['data-section']), ['enterprise', 'local', 'discovered'], '混合快照 → 三段分组：企业 / 本机 / 已探测');
    // 企业(relay 默认 + 1 中继模型)=2 + 本机 5 + 已探测 2 = 9
    eq(opts.length, 9, '混合快照 option 总数 = 企业 2 + 本机 5 + 已探测 2');
    eq(opts[1].props['data-model-kind'], 'relay-model', '企业中继模型位于企业分组内');
    eq(opts[1].props['data-available'], 'true', '已登录时中继模型可选');
    ok(nodesOf(opts[1]).some((n) => n.props?.['data-testid'] === 'wb-model-badge' && n.children.includes('工具')), '中继模型渲染工具能力徽标');
    ok(nodesOf(opts[1]).some((n) => n.props?.['data-testid'] === 'wb-model-badge' && n.children.includes('64k ctx')), '中继模型渲染上下文窗口徽标');
    eq(opts.slice(2, 7).map((o) => o.props['data-model-kind']), ['local', 'local', 'local', 'local', 'local'], '本机直连 5 个模型保持在后');
    eq(opts[7].props['data-model-kind'], 'discovered', '已探测 chat 模型排在已探测分组');
    eq(opts[7].props['data-available'], 'true', '已探测 chat 模型可用');
    ok(nodesOf(opts[7]).some((n) => n.props?.['data-testid'] === 'wb-model-latency' && n.children.join('') === '42ms'), '已探测模型渲染探测延迟');
    eq(opts[8].props['data-available'], 'false', '已探测 embedding 模型仅展示不可选');
    ok(nodesOf(opts[8]).some((n) => n.props?.['data-testid'] === 'wb-model-option-reason'), 'embedding 模型带不可用 reason');

    // 选择企业具名中继模型 → onModelChange(__relay_model__|provider/model)
    cursor = 0; tree = ModelPicker({ ...modelProps, hybrid: hybridSnapshot });
    modelLog.length = 0;
    optionsOf(tree)[1].props.onClick();
    eq(modelLog, [['model', '__relay_model__|deepseek/deepseek-chat'], ['open', false]], '中继模型选择值带 __relay_model__| 前缀');

    // 选择已探测本机模型 → onModelChange(__discovered__|...)
    cursor = 0; tree = ModelPicker({ ...modelProps, hybrid: hybridSnapshot });
    modelLog.length = 0;
    optionsOf(tree)[7].props.onClick();
    eq(modelLog[0]?.[0], 'model', '已探测模型点击触发 onModelChange');
    ok(String(modelLog[0]?.[1]).startsWith('__discovered__|'), '已探测模型选择值带 __discovered__| 前缀');

    // Refresh Probe 按钮触发 onRefreshHybrid
    cursor = 0; tree = ModelPicker({ ...modelProps, hybrid: hybridSnapshot, onRefreshHybrid() { modelLog.push(['refresh']); } });
    modelLog.length = 0;
    nodesOf(tree).find((n) => n.props?.['data-testid'] === 'wb-model-refresh-probe').props.onClick();
    eq(modelLog, [['refresh']], 'Refresh Probe 按钮触发 onRefreshHybrid');

    // relay 离线时：默认中继不展示，具名中继模型保留但不可选
    cursor = 0; tree = ModelPicker({ ...modelProps, hybrid: hybridSnapshot, relayReady: false });
    const offlineOpts = optionsOf(tree);
    eq(offlineOpts[0].props['data-model-kind'], 'relay-model', 'relay 离线时默认中继隐藏，仅保留具名中继模型占位');
    eq(offlineOpts[0].props['data-available'], 'false', 'relay 离线 → 具名中继模型不可选');
  } finally {
    if (prevRaf === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = prevRaf;
  }
}

// ── C. 源码接线锚点 + 零新 IPC ────────────────────────────────────────────────
{
  const landingSrc = readFileSync(resolve(here, 'components', 'WorkbenchLanding.tsx'), 'utf8');
  const helperSrc = readFileSync(resolve(here, 'model-picker-groups.ts'), 'utf8');
  const match = (src, re, msg) => { ok(re.test(src), msg); };
  // Wave 43（R78）：WorkbenchLanding 的 picker 改走混合分组入口 buildHybridPickerSections
  // （其内部对「本机直连」段仍调用 modelPickerGroups），直接 import 的锚点随之改为混合入口。
  match(
    landingSrc,
    /import \{[^}]*buildHybridPickerSections,[^}]*\} from '\.\.\/model-picker-groups';/s,
    'WorkbenchLanding 从 model-picker-groups 引入 buildHybridPickerSections',
  );
  match(landingSrc, /buildHybridPickerSections\(\{/, 'picker 复用 buildHybridPickerSections 构建混合分组');
  match(landingSrc, /models,\s+currentModel: currentModel \?\? model,/, 'picker 用真实模型列表 + 当前模型调用纯函数');
  match(landingSrc, /filterHybridPickerSections\(/, 'picker 支持搜索过滤');
  match(landingSrc, /relayDefaultLabel: lt\('localWb2\.model\.relay'\)/, '中继默认项沿用既有文案 key');
  match(landingSrc, /role="group"/, '分组节点带 role=group');
  match(landingSrc, /aria-label=\{section\.title\}/, '分组 aria-label 用分组标题');
  match(landingSrc, /onModelChange\(option\.value\)/, '可用项仍走既有 onModelChange');
  match(landingSrc, /data-testid="wb-model-option"/, '既有 wb-model-option testid 保留');
  match(landingSrc, /triggerTestId = 'wb-model-picker-trigger'/, '既有 trigger testid 作为默认值保留');
  match(landingSrc, /data-testid="wb-model-refresh-probe"/, '提供 Refresh Probe 按钮');
  match(landingSrc, /data-testid="wb-model-search"/, '提供搜索框');
  match(landingSrc, /role="listbox"/, '仍是单一扁平 listbox');
  match(landingSrc, /pickerNextIndex\(event\.key, safeIndex, entries\.length\)/, '键盘导航仍按扁平 entries 长度计算');
  match(landingSrc, /role="option"/, 'option 角色保留');
  match(landingSrc, /aria-activedescendant=/, 'aria-activedescendant 保留');
  ok(!/invoke\(|ipcRenderer|electronAPI|window\./.test(helperSrc), '纯 helper 零 IPC / 零 window 访问');
  ok(!/\.ipc\b|invoke\(/.test(landingSrc.slice(landingSrc.indexOf('export function ModelPicker'), landingSrc.indexOf('export interface WorkbenchLandingProps'))), 'ModelPicker 内零新 IPC');
  match(helperSrc, /export function modelPickerGroups/, 'helper 导出 modelPickerGroups');
  match(helperSrc, /export function buildHybridPickerSections/, 'helper 导出 buildHybridPickerSections');
  match(helperSrc, /export function filterHybridPickerSections/, 'helper 导出 filterHybridPickerSections');
  ok(helperSrc.includes("from './types'") && helperSrc.includes("from './hybrid-models-api'"), 'helper 只从类型模块取类型（无运行时新依赖）');
  ok(!helperSrc.includes('react'), 'helper 不依赖 React');
}

console.log(`model-picker-groups selftest: ${checks} checks passed`);
