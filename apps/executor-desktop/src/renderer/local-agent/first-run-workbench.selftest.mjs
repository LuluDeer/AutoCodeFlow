/**
 * ONE-LINE-START 自检：首启直入工作台 / 向导可跳过 / 缺字段显式提示 / create 不静默。
 * 不跑 vite、tsc:all、e2e；只做真执行纯函数 + React 替身渲染 + 源码锚点断言。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const here = resolve(import.meta.dirname);
const read = (rel) => readFileSync(resolve(here, rel), 'utf8');

const textsDiagStub = { tDiag: (key) => key };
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

/** 从 transpile 后的 CJS 文本里抽出无依赖函数并真执行，避免加载 electron 主进程。 */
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

// ── ① 首启窗口决策：默认工作台，ACF_FORCE_WIZARD=1 仍弹向导 ──────────────
{
  const mode = extractJsFn(compile('../../main/index.ts'), 'startupWindowMode');
  eq(mode(false, false), 'workbench', '全新 userData 默认直入工作台');
  eq(mode(false, true), 'wizard', 'ACF_FORCE_WIZARD=1 仍强制向导（E2E 兼容）');
  eq(mode(true, false), 'status', '已配置用户保持旧状态页语义');
  const src = read('../../main/index.ts');
  ok(src.includes('ACF_FORCE_WIZARD'), '首启开关接在主进程');
  ok((src.match(/startupWindowMode\(/g) ?? []).length >= 3, '两处首启判定都走同一纯函数');
  ok(!src.includes('// 首次运行，打开配置向导'), '旧 whenReady 强制向导分支已移除');
}

// ── ② 渲染壳：hash=wizard 保留；无历史 tab 默认 workbench ────────────────
{
  const app = read('../App.tsx');
  ok(app.includes("hash === 'wizard'"), 'hash=wizard 入口保留');
  const tab = app.slice(app.indexOf('function readInitialTab'), app.indexOf('// F-21'));
  ok(tab.includes("return 'workbench';"), '首次启动默认 tab=workbench');
}

// ── ③ 向导欢迎页：一键跳过（不填任何平台字段） ──────────────────────────
{
  const wizard = read('../pages/Wizard.tsx');
  ok(wizard.includes('data-testid="wizard-skip-local"'), '欢迎页有跳过按钮');
  const skip = wizard.slice(wizard.indexOf('async function skipLocalOnly'), wizard.indexOf('return (\n    <div className="wizard-wrap">'));
  ok(skip.includes('saveAndCloseWizard'), '跳过仍走既有保存链路（configured:true + 关窗）');
  ok(skip.includes('autoStartExecutor: false'), '跳过不触发平台注册/健康判定');
  ok(!skip.includes('testConnection'), '跳过不要求连接平台');
}

// ── ④ create 缺字段判定与提示文案（真执行纯函数） ─────────────────────────
{
  const textStub = (key, ...args) => key.replace(/\{(\d+)\}/g, (_m, i) => String(args[Number(i)] ?? ''))
    + (key.includes('{') ? '' : args.length ? `(${args.join('|')})` : '');
  const reactStub = { __esModule: true, createElement: () => null, useState: () => [null, () => undefined] };
  const ctrl = loadTs('./components/useLocalWorkbenchController.ts', {
    react: reactStub,
    '../../ipc-error': { ipcErrorMessage: (e) => String(e) },
    '../../tab-switch': { requestTabSwitch: () => undefined },
    '../../pages/config/local-model-form': { localModelConfigEvent: () => '', markLocalModelConfigRequested: () => undefined },
    '../api': {},
    '../view-model': { isRelayModel: (m) => m === 'relay', codeExecutionOff: () => false, enabledProviders: () => [] },
    '../types': { RELAY_MODEL_ID: 'relay' },
    './shared': { t: textStub },
    '../texts': { lt: textStub },
    '../texts-session': { tSession: textStub },
    './useWorkspaceFileContext': { useWorkspaceFileContext: () => ({}) },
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
  const source = read('./components/useLocalWorkbenchController.ts');
  ok(source.includes('setActionError(createMissingHint(input, tSession))'), 'create 缺字段时上屏，不再静默 return');
  ok(source.includes('if (execOff && !explicitOff && !(await enableStandardExecution()))'),
    '首次创建自动授权沙箱；显式降级不被覆盖');
}

// ── ⑤ 一行引导与缺字段提示可见（真渲染 SessionRail 替身） ─────────────────
{
  let slots = [];
  let cursor = 0;
  const createElement = (type, props, ...children) => ({
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props ?? {},
    children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
  });
  const react = {
    __esModule: true, createElement, Fragment: Symbol.for('first.Fragment'),
    useState(init) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = init;
      return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }];
    },
  };
  react.default = react;
  const text = (key, ...args) => key + (args.length ? `(${args.join('|')})` : '');
  const rail = loadTs('./components/SessionRail.tsx', {
    react,
    '../../components/Icon': { __esModule: true, default: () => null },
    '../api': { filterSessionsByQuery: (list) => list },
    '../view-model': { formatClock: () => '', providerLabel: (p) => p.label, workspaceBasename: (p) => p,
      groupSessionsByProject: (sessions) => [{ key: 'all', label: 'all', sessions }], projectKeyOf: () => 'all' },
    '../types': { RELAY_MODEL_ID: 'relay' },
    './shared': { t: text, StatusChip: () => null },
    '../texts': { lt: text },
    '../texts-workspace': { tWs: (key) => key },
    '../texts-session': { tSession: text },
    '../texts-revert': { tRevert: text },
  });
  slots = []; cursor = 0;
  const tree = rail.default({
    bridgeOk: true, sessions: [], firstRun: true, query: '', showDeleted: false,
    onQueryChange: () => {}, onToggleShowDeleted: () => {}, onRename: () => {}, onRestore: () => {},
    onExport: () => {}, onExportAll: () => {}, selectedId: null, models: [], goal: '', workspace: '', model: '',
    busy: false, listError: null, providerError: null, confirmDeleteId: null, relayReady: false, relayHint: null,
    execOff: false, onEnableExec: () => {},
    guide: { providerDone: false, workspaceDone: true, execDone: false, goalDone: false },
    createHint: '创建还缺：写第一个目标并创建', onGuideAction: () => {},
    onGoalChange: () => {}, onModelChange: () => {}, onCreate: () => {}, onPick: () => {},
    onOpenConfig: () => {}, onBootstrap: () => {}, onSelect: () => {}, onAskDelete: () => {},
    onCancelDelete: () => {}, onRemove: () => {},
  });
  const found = (id, out = []) => {
    if (!tree || typeof tree !== 'object') return out;
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (n.props?.['data-testid'] === id) out.push(n);
      for (const c of n.children ?? []) walk(c);
    };
    walk(tree);
    return out;
  };
  eq(found('first-run-inline-guide').length, 1, '首屏仅一行内联引导');
  const steps = found('first-run-inline-guide')[0].children.filter((c) => c?.props?.['data-step']);
  eq(steps.map((s) => s.props['data-step']), [1, 2, 3, 4], '四步仍可点，收敛到一行');
  eq(steps.filter((s) => s.props.disabled).length, 1, '已完成步骤禁用，其余可直达动作');
  eq(found('create-missing-hint').length, 1, '缺字段提示上屏');
  ok(String(found('create-missing-hint')[0].children[0]).includes('创建还缺'), '提示说清缺什么');
  eq(found('create-exec-auto').length, 1, '沙箱首建自动授权在 UI 明确');
  const timeline = read('./components/SessionTimeline.tsx');
  ok(!timeline.includes('localwb-guide-steps'), '第二套 4 步大卡已删除');
  ok(timeline.includes('data-testid="first-run-guide"'), '首屏锚点保留');
}

// ── ⑥ 平台连接入口 + zh/en 文案成对 ──────────────────────────────────────
{
  const page = read('../pages/LocalWorkbench.tsx');
  ok(page.includes('data-testid="open-platform-wizard"'), '工作台有连接中台高级入口');
  ok(page.includes('openWizard'), '高级入口保留向导全链路');
  const keys = [
    'localWb3.wizard.skip', 'localWb3.wizard.offlineHint', 'localWb3.connect.advanced',
    'localWb3.guide.missing', 'localWb3.guide.execAuto', 'localWb3.guide.execAutoShort',
  ];
  const text = (key, ...args) => key.replace(/\{(\d+)\}/g, (_m, i) => String(args[Number(i)] ?? ''));
  Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true });
  let locale = 'zh';
  const zh = loadTs('./texts-session.ts', { '../i18n': { resolveRendererLocale: () => locale, createCfgTexts: () => text } });
  for (const k of keys) ok(zh.tSession(k, 'X') !== k, `${k} 中文可解析`);
  locale = 'en';
  const en = loadTs('./texts-session.ts', { '../i18n': { resolveRendererLocale: () => locale, createCfgTexts: () => text } });
  for (const k of keys) ok(en.tSession(k, 'X') !== k, `${k} 英文可解析`);
}

console.log(`ONE-LINE-START selftest: ${checks} checks passed`);
