/**
 * R32 refs #8：模型选择器按供应商分组 + 可用性标注 自检（node 直接运行）。
 *
 * 覆盖：
 *  A. 纯函数 modelPickerGroups：分组口径（label 或 id）、model/models/modelConfigs
 *     并集去重保序、禁用/缺字段 reason、当前模型不在列表仍保留并标不可用；
 *  B. 组件真执行：ModelPicker 分组 role=group + aria-label，扁平 roving tabindex /
 *     aria-activedescendant / Home End 上下键仍覆盖全部 option（含不可用项），
 *     Enter 对不可用项不触发 onModelChange，对可用项走既有 onModelChange；
 *  C. 源码接线锚点：复用 modelPickerGroups、零新 IPC、既有 data-testid 不变。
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
  eq(groups[0].items.map((i) => i.available), [true, false, false], '仅主模型可经既有 onModelChange 切换');
  eq(groups[0].items.map((i) => i.reason), [undefined, 'model-unavailable', 'model-unavailable'], '非主模型给出不可用 reason');
  eq(groups[0].items[0].value, 'p1', '可用项 value 为 provider.id（既有 onModelChange 入参）');
  eq(groups[0].items[1].value, '', '不可用项不携带可切换 value');
  eq(groups[0].items.map((i) => i.selected), [true, false, false], '当前模型落在主模型项');
  ok(Boolean(groups[0].items[1].reasonText), '不可用项带可读 reason 文案');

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
  eq(noPrimary[0].items.map((i) => i.selected), [true, false], '主模型缺失时当前项落到首个候选');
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
    // relay + 3(甲) + 1(乙) + 1(禁用) = 6
    eq(opts.length, 6, '模型 option 数：relay + 各供应商模型并集');
    eq(groupsOf(tree).length, 3, '三个供应商各一个 role=group');
    eq(groupsOf(tree).map((g) => g.props['aria-label']), ['供应商甲', '供应商乙', '已禁用供应商'], 'role=group 的 aria-label 用供应商展示名');
    ok(groupsOf(tree).every((g) => typeof g.props.key === 'string' && g.props.key.length > 0), '每个分组有稳定 key');
    eq(opts.map((o) => o.props['data-available']), ['true', 'true', 'false', 'false', 'true', 'false'], 'data-available 标出不可用项');
    eq(selectedOf(tree), [false, true, false, false, false, false], 'aria-selected 只落当前可用模型');
    eq(tabStops(tree), [-1, 0, -1, -1, -1, -1], '初始 roving tabindex 落当前模型');
    eq(listboxOf(tree).props['aria-activedescendant'], opts[1].props.id, 'aria-activedescendant 指向当前项');
    ok(opts.every((o) => typeof o.props.id === 'string' && o.props.id.length > 0), '每个 option 仍有唯一 id');
    ok(opts.every((o) => o.props['data-testid'] === 'wb-model-option'), '既有 wb-model-option testid 兼容');
    ok(groupsOf(tree).some((g) => nodesOf(g).some((n) => n.props?.['data-testid'] === 'wb-model-option-reason')), '不可用 option 渲染 reason 文案');
    eq(groupsOf(tree)[2].props['aria-disabled'], true, '禁用供应商分组 aria-disabled');

    let triggerFocused = 0;
    nodesOf(tree).find((n) => n.props?.['data-testid'] === 'wb-model-picker-trigger').props.ref.current = {
      focus() { triggerFocused += 1; },
    };

    // ArrowDown 跨分组：当前 index=1 → 2（同组 alt，不可用）
    attachOptionFocus(tree, modelFocused);
    listboxOf(tree).props.onKeyDown(keydown('ArrowDown'));
    eq(modelFocused, [2], 'ArrowDown 跨到同组下一项（不可用项仍可达）');
    cursor = 0; tree = ModelPicker(modelProps);
    eq(tabStops(tree), [-1, -1, 0, -1, -1, -1], 'roving tabindex 跟随激活项（含不可用项）');
    eq(selectedOf(tree), [false, true, false, false, false, false], '移动激活项不改 aria-selected');

    // ArrowUp 回到上一项
    attachOptionFocus(tree, modelFocused);
    listboxOf(tree).props.onKeyDown(keydown('ArrowUp'));
    eq(modelFocused, [2, 1], 'ArrowUp 回到上一项');
    cursor = 0; tree = ModelPicker(modelProps);

    // End 到末项（禁用供应商的模型），Home 回首项（relay）
    attachOptionFocus(tree, modelFocused);
    listboxOf(tree).props.onKeyDown(keydown('End'));
    eq(modelFocused, [2, 1, 5], 'End 到末项（含不可用项）');
    cursor = 0; tree = ModelPicker(modelProps);
    eq(tabStops(tree), [-1, -1, -1, -1, -1, 0], 'End 后 roving 到末项');
    attachOptionFocus(tree, modelFocused);
    listboxOf(tree).props.onKeyDown(keydown('Home'));
    eq(modelFocused, [2, 1, 5, 0], 'Home 到首项 relay');
    cursor = 0; tree = ModelPicker(modelProps);
    eq(tabStops(tree), [0, -1, -1, -1, -1, -1], 'Home 后 roving 到首项');

    // 不可用项上 Enter：不触发 onModelChange、不关闭
    cursor = 0; tree = ModelPicker(modelProps);
    attachOptionFocus(tree, modelFocused);
    listboxOf(tree).props.onKeyDown(keydown('ArrowDown'));
    cursor = 0; tree = ModelPicker(modelProps);
    listboxOf(tree).props.onKeyDown(keydown('ArrowDown'));
    cursor = 0; tree = ModelPicker(modelProps);
    modelLog.length = 0;
    let ev = keydown('Enter');
    listboxOf(tree).props.onKeyDown(ev);
    eq(ev.defaultPrevented, true, '不可用项 Enter 仍 preventDefault');
    eq(modelLog, [], '不可用项 Enter 不触发 onModelChange / 不关闭');
    cursor = 0; tree = ModelPicker(modelProps);
    // 点击不可用项同样不选中
    opts = optionsOf(tree);
    eq(opts[2].props['data-available'], 'false', '点击用例定位到同组非主模型（不可用）');
    opts[2].props.onClick();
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

    // 点击可用项：直接调用既有 select 链
    cursor = 0; tree = ModelPicker(modelProps);
    modelLog.length = 0;
    opts = optionsOf(tree);
    opts[1].props.onClick();
    eq(modelLog, [['model', 'p1'], ['open', false]], '可用项点击走既有 onModelChange');

    // 当前模型不在 models：保留可见、选中、不可用，且键盘仍可到达
    cursor = 0; slots.length = 0; cursor = 0;
    tree = ModelPicker({ ...modelProps, model: 'ghost', currentModel: null, currentModelLabel: 'ghost' });
    opts = optionsOf(tree);
    eq(opts.length, 7, '未知当前模型仍以 option 呈现（追加当前分组）');
    eq(opts[6].props['aria-selected'], true, '未知当前模型为选中项');
    eq(opts[6].props['aria-disabled'], true, '未知当前模型标不可用');
    eq(opts[6].props['data-available'], 'false', '未知当前模型 data-available=false');
    eq(listboxOf(tree).props['aria-activedescendant'], opts[6].props.id, '未知当前模型 aria-activedescendant 正确');
    eq(tabStops(tree)[6], 0, '未知当前模型是唯一 tab stop');
    ok(groupsOf(tree).some((g) => g.props['data-group-reason'] === 'current-unavailable'), '当前模型分组标 current-unavailable');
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
    eq(opts.length, 6, 'relay 未就绪且未选中时不出现（3+1+1 个模型）');
    slots.length = 0; cursor = 0;
    tree = ModelPicker({ ...modelProps, model: 'p1', currentModel: modelList[0], relayReady: false });
    eq(optionsOf(tree).length, 5, 'relay 未就绪且未选中 → 不出现 relay option');
    eq(groupsOf(tree).length, 3, 'relay 未就绪不影响供应商分组');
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
  match(landingSrc, /import \{ modelPickerGroups \} from '\.\.\/model-picker-groups';/, 'WorkbenchLanding 引入 modelPickerGroups');
  match(landingSrc, /modelPickerGroups\(models, currentModel \?\? model\)/, 'picker 用真实模型列表 + 当前模型调用纯函数');
  match(landingSrc, /role="group"/, '分组节点带 role=group');
  match(landingSrc, /aria-label=\{group\.label\}/, '分组 aria-label 用供应商 label');
  match(landingSrc, /onModelChange\(item\.value\)/, '可用项仍走既有 onModelChange');
  match(landingSrc, /data-testid="wb-model-option"/, '既有 wb-model-option testid 保留');
  match(landingSrc, /data-testid="wb-model-picker-trigger"/, '既有 trigger testid 保留');
  match(landingSrc, /role="listbox"/, '仍是单一扁平 listbox');
  match(landingSrc, /pickerNextIndex\(event\.key, safeIndex, entries\.length\)/, '键盘导航仍按扁平 entries 长度计算');
  match(landingSrc, /role="option"/, 'option 角色保留');
  match(landingSrc, /aria-activedescendant=/, 'aria-activedescendant 保留');
  ok(!/invoke\(|ipcRenderer|electronAPI|window\./.test(helperSrc), '纯 helper 零 IPC / 零 window 访问');
  ok(!/\.ipc\b|invoke\(/.test(landingSrc.slice(landingSrc.indexOf('export function ModelPicker'), landingSrc.indexOf('export interface WorkbenchLandingProps'))), 'ModelPicker 内零新 IPC');
  match(helperSrc, /export function modelPickerGroups/, 'helper 导出 modelPickerGroups');
  ok(helperSrc.includes("from './types'"), 'helper 只从 types 取类型（无运行时新依赖）');
  ok(!helperSrc.includes('react'), 'helper 不依赖 React');
}

console.log(`model-picker-groups selftest: ${checks} checks passed`);
