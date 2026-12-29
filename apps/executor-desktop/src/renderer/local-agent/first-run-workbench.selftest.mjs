/**
 * 首启工作台纯逻辑自检：只真执行 startupWindowMode / 创建缺字段判据 / 文案解析。
 * 旧版对 App.tsx、Wizard.tsx、LocalWorkbench.tsx、SessionTimeline.tsx 的源码文本
 * 存在性断言已删除；新 IA 的可见性、填词与跳转由真机 e2e 断言。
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

function compile(rel) {
  const file = resolve(here, rel);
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

function loadTs(rel, deps) {
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', compile(rel))(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`first-run selftest: ${rel} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

function extractJsFn(js, name) {
  const at = js.indexOf(`function ${name}(`);
  ok(at >= 0, `${name} 已编译到主进程 JS`);
  let i = js.indexOf('{', at);
  let depth = 0;
  for (; i < js.length; i += 1) {
    if (js[i] === '{') depth += 1;
    else if (js[i] === '}') { depth -= 1; if (depth === 0) { i += 1; break; } }
  }
  return new Function(`${js.slice(at, i)}; return ${name};`)();
}

// ① 首启窗口决策：真执行纯函数
{
  const mode = extractJsFn(compile('../../main/index.ts'), 'startupWindowMode');
  eq(mode(false, false), 'workbench', '全新 userData 默认直入工作台');
  eq(mode(false, true), 'wizard', 'ACF_FORCE_WIZARD=1 仍强制向导（E2E 兼容）');
  eq(mode(true, false), 'status', '已配置用户保持旧状态页语义');
}

// ② create 缺字段判定与提示文案：真执行纯函数
{
  const textStub = (key, ...args) => key.replace(/\{(\d+)\}/g, (_m, i) => String(args[Number(i)] ?? ''))
    + (key.includes('{') ? '' : args.length ? `(${args.join('|')})` : '');
  const reactStub = { __esModule: true, createElement: () => null, useState: () => [null, () => undefined] };
  const ctrl = loadTs('./components/useLocalWorkbenchController.ts', {
    react: reactStub,
    '../../ipc-error': { ipcErrorMessage: (e) => String(e) },
    '../../tab-switch': { requestTabSwitch: () => undefined },
    '../../components/feedback/ToastProvider': { useToast: () => ({ show: () => 'toast', dismiss() {}, clear() {} }) },
    '../../pages/config/local-model-form': { localModelConfigEvent: () => '', markLocalModelConfigRequested: () => undefined },
    '../../pages/config/use-local-model-deeplink': { markLocalModelWorkbenchRequested: () => undefined },
    '../api': {},
    '../view-model': { isRelayModel: (m) => m === 'relay', codeExecutionOff: () => false, enabledProviders: () => [] },
    '../types': { RELAY_MODEL_ID: 'relay' },
    './shared': { t: textStub },
    '../texts': { lt: textStub },
    '../texts-session': { tSession: textStub },
    './useWorkspaceFileContext': { useWorkspaceFileContext: () => ({}) },
    './workbench-focus': { focusWorkbenchConversation: () => undefined },
    '../conversation/message-queue': {
      loadMessageQueue: () => ({}), createMessageQueueRuntime: () => ({}),
      queueForSession: () => [], saveMessageQueue: () => {},
    },
    '../message-queue-texts': { messageQueueT: (key) => key },
    '../composer/attachments': {
      readStagedAttachments: () => [],
      subscribeStagedAttachments: () => () => undefined,
      clearStagedAttachments: () => undefined,
      writeStagedAttachments: () => undefined,
      attachmentInjectedMessages: () => [],
      resolveComposerText: (value) => String(value ?? '').trim(),
    },
    '../conversation/plan-approval': {
      markPlanApproved: () => false,
      planApprovalInjectedMessage: () => '',
      mergeInjectedMessages: () => [],
    },
  });
  const input = (over = {}) => ({
    goal: '写个报告', workspace: '/tmp/demo', model: 'local/llama',
    relayReady: false, selectedProvider: true, ...over,
  });
  eq(ctrl.missingCreateFields(input()), [], '字段齐全不报缺');
  eq(ctrl.missingCreateFields(input({ goal: '  ', workspace: '', model: '' })),
    ['goal', 'workspace', 'model'], '缺三项逐项列出');
  eq(ctrl.missingCreateFields(input({ model: 'relay', relayReady: false })), ['model'], 'relay 未就绪也算缺模型');
  ok(ctrl.createMissingHint(input({ workspace: '' }), textStub).includes('localWb3.guide.step2'),
    '缺工作区提示直达配置动作对应的步骤文案');
  // 结构化缺项（可操作错误条的数据源）：与 missingCreateFields 同口径，但不给 goal 配出口。
  eq(ctrl.missingCreateItems(input()), [], '字段齐全没有缺项动作');
  eq(ctrl.missingCreateItems(input({ workspace: '', model: '' })),
    [{ field: 'workspace', action: 'pick-workspace' }, { field: 'model', action: 'open-config' }],
    '缺工作区/模型各给一个可点击的下一步');
  eq(ctrl.missingCreateItems(input({ goal: '  ' })), [], '只缺 goal 时不产生动作（首屏输入非空才提交）');
  eq(ctrl.missingCreateItems(input({ model: 'relay', relayReady: false })),
    [{ field: 'model', action: 'open-config' }], 'relay 未就绪按缺模型给出口');
}

// ③ zh/en 文案可解析：真执行 tSession，不读源码表
{
  const keys = [
    'localWb4.landing.title', 'localWb4.landing.subtitle', 'localWb4.quick.plan', 'localWb4.quick.riskPrompt',
    'localWb4.action.details', 'localWb4.connection.online',
    'localWb4.setup.missing.workspace', 'localWb4.setup.missing.model',
    'localWb4.setup.pickWorkspace', 'localWb4.setup.connectModel', 'localWb4.setup.noModelHint',
    'localWb4.setup.checklistAria', 'localWb4.setup.checklistLead', 'localWb4.setup.checklistDone',
    'localWb4.setup.checklistTodo', 'localWb4.setup.itemDone', 'localWb4.setup.itemTodo',
    'localWb4.setup.workspace', 'localWb4.setup.model', 'localWb2.exec.offHint',
    'localWb2.exec.enableStandard', 'localWb4.action.settings',
    'localWb4.landing.inputLabel', 'localWb4.landing.start',
  ];
  const text = (key, ...args) => key.replace(/\{(\d+)\}/g, (_m, i) => String(args[Number(i)] ?? ''));
  Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true });
  let locale = 'zh';
  const zh = loadTs('./texts.ts', { '../i18n': { resolveRendererLocale: () => locale, createCfgTexts: () => text } });
  for (const k of keys) ok(zh.lt(k, 'X') !== k, `${k} 中文可解析`);
  // 首屏承诺必须诚实：副标题不得再声称「无需」配置；缺项文案不得出现「provider」这类术语。
  ok(!zh.lt('localWb4.landing.subtitle').includes('无需'), '副标题不再声称「无需」配置');
  ok(!/provider/i.test(zh.lt('localWb4.setup.missing.workspace') + zh.lt('localWb4.setup.missing.model')),
    '缺项文案不含 provider 术语');
  locale = 'en';
  const en = loadTs('./texts.ts', { '../i18n': { resolveRendererLocale: () => locale, createCfgTexts: () => text } });
  for (const k of keys) ok(en.lt(k, 'X') !== k, `${k} 英文可解析`);
  ok(!/no (platform|model|setup)|without/i.test(en.lt('localWb4.landing.subtitle')), '英文副标题不再声称无需配置');
  let sessionLocale = 'zh';
  const sessionZh = loadTs('./texts-session.ts', { '../i18n': { resolveRendererLocale: () => sessionLocale } });
  ok(sessionZh.tSession('localWb3.guide.step4').includes('目标'), '目标项中文文案可解析');
  sessionLocale = 'en';
  const sessionEn = loadTs('./texts-session.ts', { '../i18n': { resolveRendererLocale: () => sessionLocale } });
  ok(sessionEn.tSession('localWb3.guide.step4') !== 'localWb3.guide.step4', '目标项英文文案可解析');
}

// ④ 首启就绪清单：组件真执行（缺项/完成/动作回调/execOff/无会话与有会话区分）
{
  const slots = [];
  let cursor = 0;
  // 子组件即时展开：断言直接落在可点击的 button / status 上，而不是组件名。
  const createElement = (type, props, ...children) => {
    const kids = children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true);
    if (typeof type === 'function') return type({ ...(props || {}), children: kids });
    return { type: String(type), props: props || {}, children: kids };
  };
  const react = {
    __esModule: true,
    createElement,
    Fragment: Symbol.for('first-run.Fragment'),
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
  const reset = () => { slots.length = 0; cursor = 0; };
  const T = (key, ...args) => key + (args.length ? `(${args.join('|')})` : '');
  const ui = createUiStub(createElement);
  const lucide = createLucideStub(createElement);
  const calls = { config: 0, pick: 0, goal: 0, exec: 0 };
  const parts = loadTs('./components/WorkbenchLandingParts.tsx', {
    react,
    '../../ui': ui,
    'lucide-react': lucide,
    '../texts': { lt: T },
    '../texts-session': { tSession: T },
    './shared': { t: T },
  });
  let composerProps = null;
  const landingModule = loadTs('./components/WorkbenchLanding.tsx', {
    react,
    '../../i18n': { getRendererLocale: () => 'zh' },
    '../../ui': ui,
    'lucide-react': lucide,
    '../texts': { lt: T },
    '../workbench-empty': loadTs('./workbench-empty.ts', {}),
    '../workbench-empty-texts': { tWbEmpty: (key) => key },
    './shared': { t: T },
    './WorkbenchLandingParts': parts,
    '../composer/PermissionMenu': { PermissionMenu: () => createElement('span', { 'data-testid': 'permission-stub' }) },
    './WorkbenchComposer': {
      __esModule: true,
      default: function WorkbenchComposerStub(props) {
        composerProps = props;
        if (props.inputRef && typeof props.inputRef === 'object') {
          props.inputRef.current = { focus() { calls.goal += 1; } };
        }
        return createElement('div', { 'data-testid': 'wb-composer-stub' },
          createElement('textarea', {
            'data-testid': props.inputTestId,
            value: props.value,
            onChange: props.onChange,
          }), props.footer);
      },
    },
    '../draft-greeting': { draftGreetingKey: () => 'localWb4.draft.greeting.morning' },
    '../model-picker-groups': loadTs('./model-picker-groups.ts', {}),
    '../../assets/acf-fox.png': { __esModule: true, default: '' },
  });
  const landing = landingModule.default;
  // 每次渲染重置 hook 游标（保留 slots 以便模拟 setState 后重渲染）。
  const render = (props) => { cursor = 0; return landing(props); };

  function nodesOf(tree) {
    const out = [];
    const walk = (node) => {
      if (!node || typeof node !== 'object') return;
      out.push(node);
      for (const child of node.children || []) walk(child);
    };
    walk(tree);
    return out;
  }
  const byTestId = (tree, id) => nodesOf(tree).filter((n) => n.props?.['data-testid'] === id);
  const textOf = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (typeof node === 'object') return textOf(node.children);
    return '';
  };
  const guide = (over = {}) => ({ providerDone: false, workspaceDone: false, execDone: false, goalDone: false, ...over });
  const base = {
    busy: false, error: null, onDismissError() {}, onStart() {},
    missingItems: [],
    models: [{ id: 'local', model: 'chat-model', label: 'Dev' }], model: 'local', onModelChange() {},
    workspace: '', recentWorkspaces: [], onUseRecent() {}, onPick() { calls.pick += 1; },
    execOff: false, onEnableExec() { calls.exec += 1; },
    relayReady: false, relayHint: null,
    onOpenConfig() { calls.config += 1; },
  };

  // ① 空 dev-mock 首启：三项缺项 + 可见动作（不复用旧 first-run-guide 锚点）。
  reset();
  const first = render({
    ...base, guide: guide(), firstRun: true,
    createHint: '创建还缺：模型、工作区、目标', execOff: true,
  });
  eq(byTestId(first, 'wb-readiness').length, 1, '首启渲染 wb-readiness 清单');
  eq(byTestId(first, 'wb-readiness')[0].props['data-ready'], 'false', '三项缺项时清单未完成');
  for (const key of ['model', 'workspace', 'goal']) {
    eq(byTestId(first, `wb-check-${key}`).length, 1, `缺项 ${key} 可点击`);
    eq(byTestId(first, `wb-check-${key}`)[0].props['data-done'], 'false', `缺项 ${key} 标为待完成`);
  }
  eq(byTestId(first, 'first-run-guide').length, 0, '不复用旧 first-run-guide 锚点');
  ok(textOf(first).includes('localWb4.setup.connectModel'), '模型项给出「接入模型」动作');
  ok(textOf(first).includes('localWb4.setup.pickWorkspace'), '工作区项给出「选择工作文件夹」动作');
  ok(textOf(byTestId(first, 'wb-readiness-status')[0]).includes('创建还缺'), 'createHint 进入状态行');
  calls.config = 0; calls.pick = 0; calls.goal = 0; calls.exec = 0;
  byTestId(first, 'wb-check-model')[0].props.onClick();
  byTestId(first, 'wb-check-workspace')[0].props.onClick();
  byTestId(first, 'wb-check-goal')[0].props.onClick();
  eq(byTestId(first, 'wb-enable-exec').length, 1, 'execOff 时可见启用标准执行动作');
  ok(textOf(byTestId(first, 'wb-enable-exec')[0]).includes('localWb2.exec.enableStandard'), '动作复用既有 zh/en 文案');
  byTestId(first, 'wb-enable-exec')[0].props.onClick();
  eq(calls.config, 1, '模型项 → onOpenConfig');
  eq(calls.pick, 1, '工作区项 → onPick');
  eq(calls.goal, 1, '目标项 → 聚焦首屏输入框');
  eq(calls.exec, 1, '启用动作 → onEnableExec（LocalWorkbench 接 c.enableStandardExecution）');
  eq(byTestId(first, 'wb-landing-more').length, 0, '首启没有重复的更多选项');
  eq(nodesOf(first).filter((n) => n.type === 'textarea').map((n) => n.props['data-testid']), ['wb-start-input'], '只有主输入框用于描述目标');
  for (const id of ['wb-workspace-picker-trigger', 'wb-model-picker-trigger', 'permission-stub']) {
    eq(byTestId(first, id).length, 1, `主输入区保留唯一 ${id}`);
  }

  // ② 补齐后转完成 / 部分完成 / 输入目标即完成。
  reset();
  const done = render({ ...base, guide: guide({ providerDone: true, workspaceDone: true, goalDone: true, execDone: true }), firstRun: true });
  eq(byTestId(done, 'wb-readiness')[0].props['data-ready'], 'true', '三项补齐后清单转完成');
  eq(byTestId(done, 'wb-check-goal').length, 0, '完成后不再逐项显示缺项');
  ok(textOf(byTestId(done, 'wb-readiness')[0]).includes('localWb4.setup.checklistDone'), '完成文案就绪');
  eq(byTestId(done, 'wb-exec-off').length, 0, 'execOff=false 不显示只读提醒');
  reset();
  const partial = render({ ...base, guide: guide({ providerDone: true }), firstRun: true });
  eq(byTestId(partial, 'wb-check-model').length, 0, '模型已就绪不重复提示');
  eq(byTestId(partial, 'wb-check-workspace').length, 1, '工作区仍缺');
  eq(byTestId(partial, 'wb-check-goal').length, 1, '目标仍缺');
  reset();
  const typed = render({ ...base, guide: guide({ providerDone: true, workspaceDone: true }), firstRun: true });
  eq(byTestId(typed, 'wb-check-goal').length, 1, '未输入目标时目标项待完成');
  ok(composerProps && typeof composerProps.onChange === 'function', 'composer 接首屏目标状态');
  composerProps.onChange('写个报告');
  const typedAgain = render({ ...base, guide: guide({ providerDone: true, workspaceDone: true }), firstRun: true });
  eq(byTestId(typedAgain, 'wb-check-goal').length, 0, '输入目标后目标项转完成');
  eq(byTestId(typedAgain, 'wb-readiness')[0].props['data-ready'], 'true', '输入目标后清单转完成');

  // ③ 无会话首启 vs 有会话：首启清单不污染已有会话的落地页。
  reset();
  const sessions = [{ id: 's1', title: '已有会话', status: 'succeeded', updatedAt: new Date().toISOString() }];
  const withSessions = render({ ...base, guide: guide({ goalDone: true }), firstRun: false, recentSessions: sessions });
  eq(byTestId(withSessions, 'wb-readiness').length, 0, '有会话（非首启）不显示首启清单');
  eq(byTestId(withSessions, 'wb-landing-recent').length, 1, '有会话仍显示最近会话锚点');
  eq(nodesOf(withSessions).filter((n) => n.type === 'textarea').length, 1, '回访时也只有一个目标输入框');
  for (const id of ['wb-start-input', 'wb-workspace-picker-trigger', 'wb-model-picker-trigger', 'permission-stub']) {
    eq(byTestId(withSessions, id).length, 1, `回访保留 ${id}`);
  }
  const fallback = render({ ...base, guide: guide(), recentSessions: sessions });
  eq(byTestId(fallback, 'wb-readiness').length, 0, '未显式传 firstRun 时按是否有会话回退');

  // ④ 回访时没有首启清单，也能在模型选择器直接接入模型。
  reset();
  const offline = render({ ...base, firstRun: false, models: [], model: '', relayHint: '中继离线' });
  eq(byTestId(offline, 'wb-readiness').length, 0, '历史清空时仍尊重 firstRun=false');
  ok(textOf(offline).includes('中继离线'), '保留中继状态');
  eq(byTestId(offline, 'wb-model-connect').length, 1, '无可用模型仍有接入入口');
  calls.config = 0;
  byTestId(offline, 'wb-model-connect')[0].props.onClick();
  eq(calls.config, 1, '接入入口调用配置页');

  // 仅可替换还未编辑的纯示例；手写、手改和拖入的内容均走 composer.onChange。
  reset();
  const submitted = [];
  const props = { ...base, firstRun: true, guide: guide(), createHint: '创建还缺：模型、工作区、目标', onStart: (value) => submitted.push(value) };
  function suggest(id) {
    const before = render(props);
    const focusCount = calls.goal;
    byTestId(before, `wb-draft-suggestion-${id}`)[0].props.onClick();
    const after = render(props);
    eq(calls.goal, focusCount + 1, `${id} 回到唯一主输入框`);
    eq(submitted, [], `${id} 不自动发送`);
    eq(byTestId(after, 'wb-check-goal').length, 0, '有目标时不再要求写目标');
    ok(!textOf(byTestId(after, 'wb-readiness-status')[0]).includes('目标'), '不再播报过时的缺目标汇总');
    return composerProps.value;
  }
  const plan = 'localWb4.quick.planPrompt';
  const risk = 'localWb4.quick.riskPrompt';
  eq(suggest('plan'), plan, '空白直接填入');
  eq(suggest('risk'), risk, '未编辑的示例可切换');
  composerProps.onChange(`${risk}，只看今天\n`);
  const draft = `${risk}，只看今天\n${plan}`;
  eq(suggest('plan'), draft, '保留手改内容，已有换行不重复');
  eq(suggest('plan'), draft, '重复点击同一示例不重复追加');
  eq(suggest('risk'), `${draft}\n${risk}`, '后续切换也不得覆盖手写草稿');
  const blocked = render({ ...props, busy: true });
  const disabled = byTestId(blocked, 'wb-draft-suggestion-test')[0];
  eq(disabled.props.disabled, true, '忙碌时不允许插入示例');
  disabled.props.onClick();
  render(props);
  composerProps.onSubmit();
  eq(submitted, [`${draft}\n${risk}`], '只有主动提交才发送完整目标');

  // ⑤ R30：首启工作区/模型选择器 listbox 键盘契约
  //   roving tabindex（唯一 tab stop）+ aria-activedescendant + Arrow/Home/End + Enter + Esc 回 trigger。
  {
    const { WorkspacePicker, ModelPicker, pickerNextIndex } = landingModule;
    const resetPicker = () => { slots.length = 0; cursor = 0; };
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
    const optionsOf = (tree) => nodesOf(tree).filter((n) => n.props?.role === 'option');
    const listboxOf = (tree) => nodesOf(tree).find((n) => n.props?.role === 'listbox');
    const tabStops = (tree) => optionsOf(tree).map((n) => n.props.tabIndex);
    const selectedOf = (tree) => optionsOf(tree).map((n) => n.props['aria-selected']);
    const activeIdOf = (tree) => listboxOf(tree).props['aria-activedescendant'];
    const attachOptionFocus = (tree, focused) => {
      optionsOf(tree).forEach((node, index) => {
        if (typeof node.props.ref === 'function') node.props.ref({ focus() { focused.push(index); } });
      });
    };
    const rafFrames = [];
    const prevRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (cb) => { rafFrames.push(cb); return rafFrames.length; };
    const flushRaf = () => { for (const frame of rafFrames.splice(0)) frame(); };
    try {
      // 纯函数边界：循环 / Home / End / 空列表
      eq(pickerNextIndex('ArrowDown', 2, 3), 0, 'ArrowDown 末项循环到首项');
      eq(pickerNextIndex('ArrowUp', 0, 3), 2, 'ArrowUp 首项循环到末项');
      eq(pickerNextIndex('Home', 2, 3), 0, 'Home 到首项');
      eq(pickerNextIndex('End', 0, 3), 2, 'End 到末项');
      eq(pickerNextIndex('ArrowDown', -1, 0), -1, '空列表返回 -1');

      // ── 工作区选择器 ──────────────────────────────────────────────────────
      const wsLog = [];
      const wsFocused = [];
      const wsProps = {
        open: true,
        onOpenChange(next) { wsLog.push(['open', next]); },
        query: '',
        onQueryChange(value) { wsLog.push(['query', value]); },
        workspace: '',
        workspaceName: '默认工作区',
        options: ['/work/alpha', '/work/beta'],
        showDefault: true,
        busy: false,
        onUseRecent(path) { wsLog.push(['use', path]); },
        onPick() { wsLog.push(['pick']); },
      };
      resetPicker();
      let wsTree = WorkspacePicker(wsProps);
      let wsOptions = optionsOf(wsTree);
      let wsListbox = listboxOf(wsTree);
      eq(wsOptions.length, 3, '工作区 listbox：默认 + 2 个最近工作区均为 option');
      eq(tabStops(wsTree), [0, -1, -1], '工作区初始 roving tabindex 只有选中项可 Tab');
      eq(selectedOf(wsTree), [true, false, false], '工作区 aria-selected 标出当前项');
      ok(Boolean(wsListbox.props['aria-label']), '工作区 listbox 有可读名称');
      ok(Boolean(wsListbox.props.id), '工作区 listbox 有 id');
      eq(activeIdOf(wsTree), wsOptions[0].props.id, '工作区 aria-activedescendant 指向激活 option 的 id');
      ok(wsOptions.every((n) => typeof n.props.id === 'string' && n.props.id.length > 0), '每个 option 都有 id');
      let wsSearch = byTestId(wsTree, 'wb-workspace-search')[0];
      eq(wsSearch.props.role, 'combobox', '工作区搜索框为 combobox');
      eq(wsSearch.props['aria-controls'], wsListbox.props.id, 'combobox aria-controls 指向 listbox');
      eq(wsSearch.props['aria-activedescendant'], wsOptions[0].props.id, 'combobox aria-activedescendant 同步');
      eq(wsSearch.props['aria-expanded'], true, '打开态 aria-expanded=true');
      wsSearch.props.onKeyDown({ ...keydown('Enter'), nativeEvent: { isComposing: true } });
      eq(wsLog, [], '工作区搜索时，输入法确认不应触发目录选择');
      const wsTrigger = byTestId(wsTree, 'wb-workspace-picker-trigger')[0];
      let wsTriggerFocused = 0;
      wsTrigger.props.ref.current = { focus() { wsTriggerFocused += 1; } };

      // ArrowDown：焦点与 roving tabindex 一起移到下一项，选中态不变
      attachOptionFocus(wsTree, wsFocused);
      let wsEv = keydown('ArrowDown');
      wsListbox.props.onKeyDown(wsEv);
      eq(wsEv.defaultPrevented, true, 'ArrowDown preventDefault 阻止滚动');
      eq(wsFocused, [1], 'ArrowDown 把 DOM 焦点移到下一项');
      cursor = 0; wsTree = WorkspacePicker(wsProps);
      eq(tabStops(wsTree), [-1, 0, -1], 'ArrowDown 后 roving tabindex 跟随激活项');
      eq(activeIdOf(wsTree), optionsOf(wsTree)[1].props.id, 'ArrowDown 后 aria-activedescendant 指向新激活项');
      eq(selectedOf(wsTree), [true, false, false], '移动激活项不改变 aria-selected');

      // End / Home / ArrowUp 循环
      attachOptionFocus(wsTree, wsFocused);
      wsListbox = listboxOf(wsTree);
      wsListbox.props.onKeyDown(keydown('End'));
      eq(wsFocused, [1, 2], 'End 聚焦末项');
      cursor = 0; wsTree = WorkspacePicker(wsProps);
      eq(tabStops(wsTree), [-1, -1, 0], 'End 后 roving 到末项');
      attachOptionFocus(wsTree, wsFocused);
      listboxOf(wsTree).props.onKeyDown(keydown('Home'));
      eq(wsFocused, [1, 2, 0], 'Home 聚焦首项');
      cursor = 0; wsTree = WorkspacePicker(wsProps);
      attachOptionFocus(wsTree, wsFocused);
      listboxOf(wsTree).props.onKeyDown(keydown('ArrowUp'));
      eq(wsFocused, [1, 2, 0, 2], 'ArrowUp 从首项循环到末项');
      cursor = 0; wsTree = WorkspacePicker(wsProps);

      // Enter 选中激活项（beta）并关闭；延迟后焦点回 trigger
      wsLog.length = 0;
      attachOptionFocus(wsTree, wsFocused);
      wsEv = keydown('Enter');
      listboxOf(wsTree).props.onKeyDown(wsEv);
      eq(wsEv.defaultPrevented, true, 'Enter 走显式选中并阻止原生 click 双触发');
      eq(wsLog, [['use', '/work/beta'], ['open', false]], 'Enter 选中当前激活的 option');
      eq(rafFrames.length, 1, '选中关闭后调度一次回焦');
      flushRaf();
      eq(wsTriggerFocused, 1, 'Enter 选中后焦点回到 trigger');
      cursor = 0; wsTree = WorkspacePicker(wsProps);

      // Esc 关闭 + 清搜索 + 焦点回 trigger
      wsLog.length = 0;
      wsEv = keydown('Escape');
      listboxOf(wsTree).props.onKeyDown(wsEv);
      eq(wsEv.defaultPrevented, true, 'Esc preventDefault');
      eq(wsEv.propagationStopped, true, 'Esc 阻止冒泡（不让外层误处理）');
      eq(wsLog, [['open', false], ['query', '']], 'Esc 关闭选择器并清空搜索');
      eq(rafFrames.length, 1, 'Esc 调度一次回焦');
      flushRaf();
      eq(wsTriggerFocused, 2, 'Esc 后焦点回到 trigger');
      cursor = 0; wsTree = WorkspacePicker(wsProps);

      // 搜索框内 ArrowDown 进入列表 / Enter 选中 / Esc 回 trigger
      resetPicker();
      wsTree = WorkspacePicker(wsProps);
      wsSearch = byTestId(wsTree, 'wb-workspace-search')[0];
      byTestId(wsTree, 'wb-workspace-picker-trigger')[0].props.ref.current = {
        focus() { wsTriggerFocused += 1; },
      };
      attachOptionFocus(wsTree, wsFocused);
      wsSearch.props.onKeyDown(keydown('ArrowDown'));
      eq(wsFocused[wsFocused.length - 1], 1, '搜索框 ArrowDown 进入下一项并聚焦');
      cursor = 0; wsTree = WorkspacePicker(wsProps);
      wsSearch = byTestId(wsTree, 'wb-workspace-search')[0];
      wsLog.length = 0;
      wsSearch.props.onKeyDown(keydown('Enter'));
      eq(wsLog, [['use', '/work/alpha'], ['open', false]], '搜索框 Enter 选中当前激活项');
      flushRaf();
      cursor = 0; wsTree = WorkspacePicker(wsProps);
      wsSearch = byTestId(wsTree, 'wb-workspace-search')[0];
      wsLog.length = 0;
      wsSearch.props.onKeyDown(keydown('Escape'));
      eq(wsLog, [['open', false], ['query', '']], '搜索框 Esc 关闭并清搜索');
      flushRaf();
      eq(wsTriggerFocused, 4, '搜索框 Esc 后焦点回 trigger');

      // ── 模型选择器 ────────────────────────────────────────────────────────
      const modelLog = [];
      const modelFocused = [];
      const modelList = [
        { id: 'm1', label: 'Model One', model: 'chat-1' },
        { id: 'm2', label: 'Model Two', model: 'chat-2' },
      ];
      const modelProps = {
        open: true,
        onOpenChange(next) { modelLog.push(['open', next]); },
        models: modelList,
        model: 'm2',
        currentModel: modelList[1],
        currentModelLabel: 'Model Two',
        relayReady: true,
        busy: false,
        onModelChange(value) { modelLog.push(['model', value]); },
      };
      resetPicker();
      let modelTree = ModelPicker(modelProps);
      let modelOptions = optionsOf(modelTree);
      eq(modelOptions.length, 3, '模型 listbox：relay + 2 个模型');
      eq(tabStops(modelTree), [-1, -1, 0], '模型初始 roving tabindex 落在已选模型');
      eq(selectedOf(modelTree), [false, false, true], '模型 aria-selected 与当前模型一致');
      eq(activeIdOf(modelTree), modelOptions[2].props.id, '模型 aria-activedescendant 指向已选项');
      ok(Boolean(listboxOf(modelTree).props['aria-label']), '模型 listbox 有可读名称');
      let modelTriggerFocused = 0;
      byTestId(modelTree, 'wb-model-picker-trigger')[0].props.ref.current = {
        focus() { modelTriggerFocused += 1; },
      };
      attachOptionFocus(modelTree, modelFocused);
      listboxOf(modelTree).props.onKeyDown(keydown('ArrowDown'));
      eq(modelFocused, [0], '模型列表 ArrowDown 循环到首项并聚焦');
      cursor = 0; modelTree = ModelPicker(modelProps);
      eq(tabStops(modelTree), [0, -1, -1], '模型 roving tabindex 跟随激活项');
      eq(activeIdOf(modelTree), optionsOf(modelTree)[0].props.id, '模型 aria-activedescendant 跟随激活项');
      modelLog.length = 0;
      listboxOf(modelTree).props.onKeyDown(keydown('Enter'));
      eq(modelLog, [['model', '__relay__'], ['open', false]], '模型 Enter 选中激活项');
      flushRaf();
      eq(modelTriggerFocused, 1, '模型 Enter 后焦点回 trigger');
      cursor = 0; modelTree = ModelPicker(modelProps);
      listboxOf(modelTree).props.onKeyDown(keydown('Escape'));
      flushRaf();
      eq(modelTriggerFocused, 2, '模型 Esc 后焦点回 trigger');

      // 既有行为：当前模型不在 models 里时仍补一条 selected option
      resetPicker();
      modelTree = ModelPicker({ ...modelProps, model: 'ghost', currentModel: null });
      modelOptions = optionsOf(modelTree);
      eq(modelOptions.length, 4, '未知当前模型仍以 option 呈现');
      eq(modelOptions[3].props['aria-selected'], true, '未知当前模型为选中项');
      eq(activeIdOf(modelTree), modelOptions[3].props.id, '未知当前模型的 aria-activedescendant 正确');
    } finally {
      if (prevRaf === undefined) delete globalThis.requestAnimationFrame;
      else globalThis.requestAnimationFrame = prevRaf;
    }
  }

  console.log(`首启就绪组件自检: ${checks} checks passed`);
}

// ⑤ 源码接线：组件复用 + controller 输出透传 + 旧锚点不回归。
{
  const landingSrc = readFileSync(resolve(here, 'components', 'WorkbenchLanding.tsx'), 'utf8');
  const partsSrc = readFileSync(resolve(here, 'components', 'WorkbenchLandingParts.tsx'), 'utf8');
  const pageSrc = readFileSync(resolve(here, '..', 'pages', 'LocalWorkbench.tsx'), 'utf8');
  const assertMatch = (src, re, message) => { assert.match(src, re, message); checks += 1; };
  assertMatch(landingSrc, /<ReadinessStrip\b/, 'landing 复用 ReadinessStrip');
  assertMatch(landingSrc, /onFocusGoal=\{\(\) => inputRef\.current\?\.focus\(\)\}/, '目标项接首屏输入框');
  assertMatch(landingSrc, /onEnableExec=\{onEnableExec\}/, 'execOff 按钮接 onEnableExec');
  assertMatch(pageSrc, /onStart=\{\(prompt\) => void c\.createFromPrompt\(prompt\)\}/, '唯一主输入框走一行创建链路');
  assertMatch(pageSrc, /guide=\{c\.guide\}/, 'LocalWorkbench 透传 controller.guide');
  assertMatch(pageSrc, /firstRun=\{c\.firstRun\}/, 'LocalWorkbench 透传 controller.firstRun');
  assertMatch(pageSrc, /createHint=\{c\.createHint\}/, 'LocalWorkbench 透传 controller.createHint');
  assertMatch(pageSrc, /onEnableExec=\{\(\) => void c\.enableStandardExecution\(\)\}/, '启用动作走既有 enableStandardExecution');
  assertMatch(partsSrc, /data-testid=\{`wb-check-\$\{item\.key\}`\}/, '就绪清单按项生成 wb-check-* 锚点');
  assertMatch(partsSrc, /localWb2\.exec\.enableStandard/, '启用动作复用既有文案键');
  ok(!landingSrc.includes('first-run-guide'), '旧 first-run-guide 锚点不回归');
  ok(!landingSrc.includes('localwb-guide-goal'), '旧 guide-goal 锚点不回归');
}

console.log(`ONE-LINE-START selftest: ${checks} checks passed`);

// 客户端旅程三项修复（默认工作区哨兵 / 结论验收措辞 / 中台应用页直达入口）
await import('./client-journey-desktop-fixes.selftest.mjs');
