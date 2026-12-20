/**
 * 首启工作台纯逻辑自检：只真执行 startupWindowMode / 创建缺字段判据 / 文案解析。
 * 旧版对 App.tsx、Wizard.tsx、LocalWorkbench.tsx、SessionTimeline.tsx 的源码文本
 * 存在性断言已删除；新 IA 的可见性、填词与跳转由真机 e2e 断言。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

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
}

console.log(`ONE-LINE-START selftest: ${checks} checks passed`);
