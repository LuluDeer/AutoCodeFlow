/**
 * 客户端用户旅程三项修复的红/绿自检：
 *   1. 「默认工作区」绝不把 __default_workspace__ 发给 createSession IPC；
 *   2. conclusion 仅人工验收时不得虚报「验收通过」，有 command 验收项才保持原措辞；
 *   3. 应用/历史空态提供直达中台 /applications 的入口，未配置中台给出清晰引导。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;
const only = process.env.CJ_CASE ?? '';
const want = (n) => !only || only === String(n);
let checks = 0;
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };

function loadTs(rel, deps = {}) {
  const file = resolve(here, rel);
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`client-journey selftest: ${rel} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

function makeHookRunner() {
  let state = [];
  let cursor = 0;
  const hooks = {
    useState(init) {
      const i = cursor++;
      if (state.length <= i) state[i] = typeof init === 'function' ? init() : init;
      return [state[i], (v) => { state[i] = typeof v === 'function' ? v(state[i]) : v; }];
    },
    useRef(init) {
      const i = cursor++;
      if (state.length <= i) state[i] = { current: init };
      return state[i];
    },
    useCallback(fn) { return fn; },
    useMemo(fn) { return fn(); },
    useEffect() { return undefined; },
    useSyncExternalStore(_sub, get) { return get(); },
  };
  return {
    hooks,
    render(fn, args) {
      cursor = 0;
      return fn(...args);
    },
  };
}

// ── ① 默认工作区哨兵必须在 controller 拦截，绝不进 IPC ──────────────────────
if (want(1)) {
{
  const textStub = (key, ...args) => key.replace(/\{(\d+)\}/g, (_m, i) => String(args[Number(i)] ?? ''))
    + (key.includes('{') ? '' : args.length ? `(${args.join('|')})` : '');
  const runner = makeHookRunner();
  const reactStub = {
    __esModule: true, default: {
      useState: runner.hooks.useState,
      useRef: runner.hooks.useRef,
      useCallback: runner.hooks.useCallback,
      useMemo: runner.hooks.useMemo,
      useEffect: runner.hooks.useEffect,
      useSyncExternalStore: runner.hooks.useSyncExternalStore,
    },
    ...runner.hooks,
  };
  const createCalls = [];
  const apiStub = new Proxy({
    isLocalAgentBridgeAvailable: () => true,
    createSession: async (payload) => { createCalls.push(payload); return { id: 's1' }; },
    listSessions: async () => [],
    getProviders: async () => [],
    getExecutorConfig: async () => null,
    subscribeEvents: () => () => undefined,
    setSessionPermissionMode: async () => null,
  }, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return typeof prop === 'string' ? () => Promise.resolve(null) : undefined;
    },
  });
  const ctrl = loadTs('./components/useLocalWorkbenchController.ts', {
    react: reactStub,
    '../../ipc-error': { ipcErrorMessage: (e) => String(e) },
    '../../tab-switch': { requestTabSwitch: () => undefined },
    '../../components/feedback/ToastProvider': { useToast: () => ({ show: () => 'toast', dismiss() {}, clear() {} }) },
    '../../pages/config/local-model-form': { localModelConfigEvent: () => '', markLocalModelConfigRequested: () => undefined },
    '../../pages/config/use-local-model-deeplink': { markLocalModelWorkbenchRequested: () => undefined },
    '../api': apiStub,
    '../view-model': {
      isRelayModel: (m) => m === 'relay',
      codeExecutionOff: () => false,
      enabledProviders: () => [],
      isActiveStatus: () => false,
      isUnseenSessionId: () => false,
      mergeSessionIntoList: (a) => a,
      sortSessionsByUpdatedAt: (a) => a,
      sortSteps: (a) => a,
      allApprovals: () => [],
      decisionOptions: () => [],
      buildInjectedMessages: () => [],
    },
    '../types': { RELAY_MODEL_ID: 'relay' },
    './shared': { t: textStub },
    '../texts': { lt: textStub },
    '../texts-session': { tSession: textStub },
    './useWorkspaceFileContext': { useWorkspaceFileContext: () => ({
      workspaceFiles: [], relayReady: false, models: [], clearSelection() {}, enableStandardExecution: async () => true,
    }) },
    './workbench-focus': { focusWorkbenchConversation: () => undefined },
    '../conversation/message-queue': {
      loadMessageQueue: () => ({}), loadMessageQueuePaused: () => ({}),
      createMessageQueueRuntime: () => ({}), queueForSession: () => [],
      saveMessageQueue: () => {}, saveMessageQueuePaused: () => {}, isSessionPaused: () => false,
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
      commitPlanApproval: () => false,
      planApprovalInjectedMessage: () => '',
      mergeInjectedMessages: () => [],
    },
  });
  const input = (over = {}) => ({
    goal: '写个报告', workspace: '__default_workspace__', model: 'local/llama',
    relayReady: false, selectedProvider: true, ...over,
  });
  eq(ctrl.missingCreateFields(input()), ['workspace'], '哨兵工作区被判为缺项，不再放行');
  eq(ctrl.missingCreateItems(input()), [{ field: 'workspace', action: 'pick-workspace' }],
    '哨兵工作区给出可点击的「选择工作区」出口');

  const c = runner.render(ctrl.useLocalWorkbenchController, [false]);
  c.setGoal('写一个应用');
  await c.create();
  await c.createFromPrompt('一句话开工');
  eq(createCalls.length, 0, 'create / createFromPrompt 都不把哨兵路径发给 IPC');
  ok(!/must be absolute|__default_workspace__/.test(String(c.actionError ?? '')),
    '错误提示不是英文内部错误，也不含哨兵路径');
  ok(c.actionMissing.some((item) => item.field === 'workspace'), '首屏缺项仍指向选择工作区');
}
}

// ── ② conclusion 验收措辞：仅人工验收 vs 真实 command 验收 ───────────────────
if (want(2)) {
{
  const conclusion = loadTs('../../main/local-agent/conclusion.ts', {
    '../agent/runtime': { extractJsonObject: () => null },
  });
  const steps = [
    { seq: 1, kind: 'trial', summary: '第 1 轮试跑通过' },
    { seq: 2, kind: 'verify', summary: '第 1 轮验收通过' },
  ];
  const manual = conclusion.buildConclusion({ goal: '创建演示应用', status: 'succeeded', steps });
  ok(manual.detail.includes('待人工验收'), `仅人工验收必须诚实写明待人工验收：${manual.detail}`);
  ok(!manual.detail.includes('验收通过'), '仅人工验收不得虚报验收通过');
  ok(manual.detail.includes('试跑 1 轮通过'), '试跑事实保留');
  const withCommand = conclusion.buildConclusion({
    goal: '创建演示应用', status: 'succeeded', steps,
    commandAcceptance: [{ kind: 'command', run: 'node verify.js' }],
  });
  ok(withCommand.detail.includes('验收通过'), `有真实 command 验收项保持原措辞：${withCommand.detail}`);
  const manualOnly = conclusion.buildConclusion({
    goal: '创建演示应用', status: 'succeeded', steps,
    commandAcceptance: [{ kind: 'manual', description: '满足用户目标' }],
  });
  ok(manualOnly.detail.includes('待人工验收'), '显式 manual 验收项也按待人工验收');
}
}

// ── ③ 应用/历史空态直达中台 /applications ────────────────────────────────────
if (want(3)) {
{
  let linkStateCursor = 0;
  const linkModule = loadTs('../pages/executor/admin-apps-link.tsx', {
    react: {
      __esModule: true,
      default: { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }) },
      createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
      useState: (init) => {
        const i = linkStateCursor++;
        return [i === 0 ? 'https://acf.example.com/api/applications' : init, () => undefined];
      },
      useEffect: () => undefined,
    },
    'lucide-react': { ExternalLink: () => null },
    '../../i18n': { createCfgTexts: () => (key, ...args) => `${key}(${args.join('|')})`, resolveRendererLocale: () => 'zh' },
    '../../tab-switch': { requestTabSwitch: () => undefined },
    '../../local-agent/components/ConnectionPanel': { openConnectionConfig: () => undefined },
  });
  eq(linkModule.adminApplicationsUrlOf('https://acf.example.com/api/'), 'https://acf.example.com/api/applications',
    '中台地址拼接 /applications');
  eq(linkModule.adminApplicationsUrlOf(''), null, '未配置中台地址返回 null');
  const entry = linkModule.AdminAppsEntry({ testId: 'apps2-admin-applications' });
  const findAnchor = (node) => {
    if (!node || typeof node !== 'object') return null;
    if (node.type === 'a') return node;
    const raw = node.children ?? node.props?.children;
    const kids = Array.isArray(raw) ? raw : [raw];
    for (const kid of kids) {
      const hit = findAnchor(kid);
      if (hit) return hit;
    }
    return null;
  };
  const anchor = findAnchor(entry);
  ok(Boolean(anchor), '直达入口存在');
  eq(anchor.type, 'a', '直达入口是真实可点链接');
  ok(String(anchor.props['data-admin-url']).endsWith('/applications'), '入口携带 /applications 地址');
  eq(anchor.props['data-testid'], 'apps2-admin-applications', '入口 testid 稳定');

  const appsSrc = readFileSync(resolve(here, '../pages/executor/AppsPageV2.tsx'), 'utf8');
  const appsPartsSrc = readFileSync(resolve(here, '../pages/executor/apps-parts.tsx'), 'utf8');
  const historyPartsSrc = readFileSync(resolve(here, '../pages/executor/history-parts.tsx'), 'utf8');
  ok(appsSrc.includes('AdminAppsEntry') || appsPartsSrc.includes('AdminAppsEntry'),
    '应用页空态/部署提示挂载 AdminAppsEntry');
  ok(historyPartsSrc.includes('AdminAppsEntry'), '历史空态挂载 AdminAppsEntry');

  const i18nSrc = readFileSync(resolve(here, '../i18n.ts'), 'utf8');
  for (const key of ['adminApps.open', 'adminApps.unconfigured', 'adminApps.manualHint']) {
    ok(i18nSrc.includes(`'${key}':`) && (i18nSrc.match(new RegExp(`'${key}':`, 'g')) ?? []).length === 2,
      `${key} 中英文对称存在`);
  }
}
}

console.log(`client-journey-desktop-fixes: ${checks} checks passed`);
