/**
 * GAP-04 错误分类 / 恢复计划纯函数自检（内存替身，不跑 tsc/vite/electron）。
 *
 * 纯函数从 useLocalWorkbenchController.ts 的模块级导出直接执行（与生产同一份实现）：
 * 用 typescript.transpileModule 转 CJS 后注入 controller 的依赖白名单，再逐例断言
 * zh/en 关键字、误判反例、动作计划与「不造假按钮」。
 *
 * 运行：node apps/executor-desktop/src/renderer/local-agent/__tests__/action-error.selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ts = (await import('typescript')).default;
const controllerPath = resolve(import.meta.dirname, '..', 'components', 'useLocalWorkbenchController.ts');
const js = ts.transpileModule(readFileSync(controllerPath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  fileName: 'useLocalWorkbenchController.ts',
}).outputText;

// 只加载模块、不执行 hook：依赖替身只需要模块求值期用到的形状。
const reactStub = {
  __esModule: true,
  createElement: () => null,
  useState: (init) => [typeof init === 'function' ? init() : init, () => undefined],
  useRef: (value) => ({ current: value }),
  useMemo: (fn) => fn(),
  useEffect: () => undefined,
  useCallback: (fn) => fn,
};
const requireShim = (spec) => {
  switch (spec) {
    case 'react': return reactStub;
    case '../../ipc-error': return { ipcErrorMessage: (err) => String(err) };
    case '../../tab-switch': return { requestTabSwitch: () => undefined };
    case '../../components/feedback/ToastProvider': return { useToast: () => ({ show: () => 'toast', dismiss() {}, clear() {} }) };
    case '../../pages/config/local-model-form': return {
      localModelConfigEvent: () => '',
      markLocalModelConfigRequested: () => undefined,
    };
    case '../../pages/config/use-local-model-deeplink': return {
      markLocalModelWorkbenchRequested: () => undefined,
    };
    case '../api': return {};
    case '../view-model': return {
      isRelayModel: (model) => model === 'relay',
      codeExecutionOff: () => false,
      enabledProviders: () => [],
    };
    case '../types': return { RELAY_MODEL_ID: 'relay' };
    case './shared': return { t: (key) => key };
    case '../texts': return { lt: (key) => key };
    case '../texts-session': return { tSession: (key) => key };
    case './useWorkspaceFileContext': return { useWorkspaceFileContext: () => ({}) };
    case './workbench-focus': return { focusWorkbenchConversation: () => undefined };
    case '../conversation/message-queue': return {
      loadMessageQueue: () => ({}), createMessageQueueRuntime: () => ({}),
      queueForSession: () => [], saveMessageQueue: () => {},
    };
    case '../message-queue-texts': return { messageQueueT: (key) => key };
    case '../composer/attachments': return {
      readStagedAttachments: () => [],
      subscribeStagedAttachments: () => () => undefined,
      clearStagedAttachments: () => undefined,
      writeStagedAttachments: () => undefined,
      attachmentInjectedMessages: () => [],
      resolveComposerText: (value) => String(value ?? '').trim(),
    };
    case '../conversation/plan-approval': return {
      markPlanApproved: () => false,
      planApprovalInjectedMessage: () => '',
      mergeInjectedMessages: () => [],
    };
    default: throw new Error(`action-error selftest 出现未注入依赖 ${spec}`);
  }
};
const mod = { exports: {} };
new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
const ctrl = mod.exports;
const { classifyActionError, planActionErrorRecovery } = ctrl;

function expectKind(message, action, kind) {
  const info = classifyActionError(message, action);
  assert.deepEqual(
    info,
    { message, action, kind },
    `分类不符：${JSON.stringify(message)} → ${info.kind}（期望 ${kind}）`,
  );
}

// ① permission：英文 denied / permission，中文 权限 / 授权 / 沙箱
expectKind('permission denied by policy', 'send', 'permission');
expectKind('Permission is required', 'exec', 'permission');
expectKind('权限不足，无法执行', 'decide', 'permission');
expectKind('未授权访问工作区', 'pick', 'permission');
expectKind('启用沙箱执行失败', 'exec', 'permission');

// ② provider：provider / model / 模型 / 提供方 / 未配置 / 不可用
expectKind('provider not configured', 'send', 'provider');
expectKind('model is unavailable', 'create', 'provider');
expectKind('模型服务未配置', 'create', 'provider');
expectKind('提供方不可用，请稍后再试', 'send', 'provider');

// ③ validation：required / missing / 必填 / 缺少 / 还缺 / 还没有；「缺少模型」优先判校验缺项
expectKind('workspace is required', 'create', 'validation');
expectKind('missing workspace root', 'create', 'validation');
expectKind('必填项缺失', 'create', 'validation');
expectKind('缺少工作区路径', 'create', 'validation');
expectKind('创建还缺：模型', 'create', 'validation');
expectKind('还没有选择工作文件夹', 'create', 'validation');

// ④ network：timeout / 超时 / 连接失败 / 离线 / ECONNREFUSED
expectKind('request timeout after 30s', 'send', 'network');
expectKind('请求超时', 'send', 'network');
expectKind('连接失败，请检查网络', 'send', 'network');
expectKind('当前处于离线状态', 'send', 'network');
expectKind('connect ECONNREFUSED 127.0.0.1:11434', 'send', 'network');

// ⑤ 不命中：只含「重试/取消/完成」等普通词，不硬猜成故障类别；
//    英文 model 边界也要严谨（modeling / providerless 不是 model / provider）。
expectKind('发送失败，请重试', 'send', 'unknown');
expectKind('任务已取消', 'cancel', 'unknown');
expectKind('执行完成', 'send', 'unknown');
expectKind('modeling data for the report', 'send', 'unknown');
expectKind('providerless build finished', 'send', 'unknown');

// ⑥ action 原样保留、message 逐字返回（分类不改文案）
const preserved = classifyActionError('连接失败', 'fork');
assert.equal(preserved.action, 'fork');
assert.equal(preserved.message, '连接失败');

// ⑦ 恢复计划：动作顺序、按 kind 开配置、hint 档位与「不造假按钮」
const info = (message, action) => classifyActionError(message, action);
assert.deepEqual(
  planActionErrorRecovery(info('permission denied', 'decide'), true),
  { actions: ['retry', 'openConfig'], hint: 'permission' },
);
assert.deepEqual(
  planActionErrorRecovery(info('provider not configured', 'send'), false),
  { actions: ['openConfig'], hint: 'provider' },
);
assert.deepEqual(
  planActionErrorRecovery(info('模型不可用', 'send'), true),
  { actions: ['retry', 'openConfig'], hint: 'provider' },
);
assert.deepEqual(
  planActionErrorRecovery(info('缺少模型', 'create'), false),
  { actions: ['openConfig'], hint: 'validation' },
);
assert.deepEqual(
  planActionErrorRecovery(info('还没有选择工作文件夹', 'create'), false),
  { actions: [], hint: 'validation' },
);
assert.deepEqual(
  planActionErrorRecovery(info('request timeout', 'send'), true),
  { actions: ['retry'], hint: null },
);
assert.deepEqual(
  planActionErrorRecovery(info('发送失败，请重试', 'send'), false),
  { actions: [], hint: 'generic' },
);
assert.deepEqual(
  planActionErrorRecovery(info('发送失败，请重试', 'send'), true),
  { actions: ['retry'], hint: null },
);

// ⑧ 任何组合最多两个可点动作（pane 侧再加上 Dismiss 恒为最多三个按钮）
for (const message of ['permission denied', '模型未配置', '缺少模型', 'timeout', '未知错误']) {
  for (const hasRetry of [false, true]) {
    const plan = planActionErrorRecovery(info(message, 'unknown'), hasRetry);
    assert.ok(plan.actions.length <= 2, `${message} 计划动作超过两个：${plan.actions}`);
  }
}

// ⑨ 生产接线锚点：pane 消费快照计划，SessionRail 的 providerError 有真实重试按钮。
const paneSource = readFileSync(resolve(import.meta.dirname, '..', 'components', 'ConversationPane.tsx'), 'utf8');
const railSource = readFileSync(resolve(import.meta.dirname, '..', 'components', 'SessionRail.tsx'), 'utf8');
assert.ok(paneSource.includes('getActionErrorSnapshot'), 'pane 未消费结构化错误快照');
assert.ok(paneSource.includes('wb-action-error-retry'), 'pane 缺 actionError 重试锚点');
assert.ok(paneSource.includes('wb-fork-error-retry'), 'pane 缺 fork 错误重试锚点');
assert.ok(railSource.includes('wb-provider-retry'), 'SessionRail 缺 provider 重试按钮');

console.log('action-error.selftest OK');
