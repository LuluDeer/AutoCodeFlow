/**
 * R34 P2-11：unreadAt 选中清除自检（纯选择函数 + 真实 applyLocalAgentEvent 接线）。
 * 验收边界：renderer 纯函数/注入替身级（AGENTS.md §4.4 单测/内存替身）；不发 IPC、不起 React。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ts = (await import('typescript')).default;
const controllerPath = resolve(here, 'components', 'useLocalWorkbenchController.ts');

let markReadCalls = [];
let markReadImpl = (id, onlyAt) => {
  markReadCalls.push([id, onlyAt]);
  return Promise.resolve(null);
};
const apiStub = { markSessionRead: (id, onlyAt) => markReadImpl(id, onlyAt) };

const js = ts.transpileModule(readFileSync(controllerPath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  fileName: 'useLocalWorkbenchController.ts',
}).outputText;

// 只加载模块、不执行 hook：依赖替身只需要模块求值期与 applyLocalAgentEvent 用到的形状。
const reactStub = {
  __esModule: true,
  createElement: () => null,
  useState: (value) => [typeof value === 'function' ? value() : value, () => undefined],
  useRef: (value) => ({ current: value }),
  useMemo: (fn) => fn(),
  useEffect: () => undefined,
  useCallback: (fn) => fn,
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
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
    case '../api': return apiStub;
    case '../view-model': return {
      isRelayModel: (model) => model === 'relay',
      codeExecutionOff: () => false,
      enabledProviders: () => [],
      isUnseenSessionId: () => false,
      withKnownSessionIds: (known) => known,
      mergeSessionIntoList: (prev) => prev,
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
      planApprovalInjectedMessage: '',
      mergeInjectedMessages: () => [],
      commitPlanApproval: () => undefined,
    };
    default: throw new Error(`unread-write selftest 出现未注入依赖 ${spec}`);
  }
};
const mod = { exports: {} };
new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
const { unreadClearForSelectedEvent, applyLocalAgentEvent } = mod.exports;

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

const eventOf = (sessionId, unreadAt) => ({ sessionId, type: 'status', session: { id: sessionId, unreadAt } });

// ── ① 纯选择函数：只有「选中 + 非空字符串 unreadAt」才给精确清除目标 ────────────
check('选中会话 + 非空 unreadAt → { id, onlyAt }', () => {
  assert.deepEqual(
    unreadClearForSelectedEvent(eventOf('s1', '2026-12-22T00:00:00.000Z'), 's1'),
    { id: 's1', onlyAt: '2026-12-22T00:00:00.000Z' },
  );
});
check('非选中会话（其它 id / null / undefined）→ null', () => {
  assert.equal(unreadClearForSelectedEvent(eventOf('s1', 'marker'), 's2'), null);
  assert.equal(unreadClearForSelectedEvent(eventOf('s1', 'marker'), null), null);
  assert.equal(unreadClearForSelectedEvent(eventOf('s1', 'marker'), undefined), null);
});
check('选中但无 unreadAt / null / 空串 → null', () => {
  assert.equal(unreadClearForSelectedEvent(eventOf('s1', undefined), 's1'), null);
  assert.equal(unreadClearForSelectedEvent(eventOf('s1', null), 's1'), null);
  assert.equal(unreadClearForSelectedEvent(eventOf('s1', ''), 's1'), null);
});

// ── ② 真实 applyLocalAgentEvent 接线：注入 api 替身，断言调用形状 ─────────────
function fire(event, selectedId) {
  markReadCalls = [];
  const knownIdsRef = { current: new Set([event.sessionId]) };
  const autoSelectedIdRef = { current: null };
  const selectedRef = { current: selectedId };
  const includeDeletedRef = { current: false };
  const eventSessionsRef = { current: new Map() };
  let detailWrites = 0;
  applyLocalAgentEvent(
    event,
    knownIdsRef,
    autoSelectedIdRef,
    selectedRef,
    includeDeletedRef,
    eventSessionsRef,
    () => undefined,
    () => undefined,
    () => { detailWrites += 1; },
    () => undefined,
    () => undefined,
  );
  return { calls: markReadCalls.slice(), detailWrites };
}

const marker = '2026-12-22T01:02:03.000Z';
check('选中事件真实调用 api.markSessionRead(id, onlyAt) 一次', () => {
  const result = fire(eventOf('s1', marker), 's1');
  assert.deepEqual(result.calls, [['s1', marker]], '必须用事件 marker 作为 onlyAt 精确清');
  assert.equal(result.calls[0].length, 2, '调用形状为 (id, onlyAt)');
  assert.equal(result.detailWrites, 1, '选中会话仍照旧刷新 detail');
});
check('未选中事件不调用 markSessionRead（未读保留）', () => {
  assert.deepEqual(fire(eventOf('s1', marker), 'other').calls, []);
  assert.deepEqual(fire(eventOf('s1', marker), null).calls, []);
});
check('选中事件无 marker（null / 空串）不调用 markSessionRead', () => {
  assert.deepEqual(fire(eventOf('s1', null), 's1').calls, []);
  assert.deepEqual(fire(eventOf('s1', ''), 's1').calls, []);
});

// ── ③ fire-and-forget：markSessionRead reject 必须被 .catch 吞掉，不留未处理拒绝 ──
{
  let unhandled = 0;
  const onUnhandled = () => { unhandled += 1; };
  process.on('unhandledRejection', onUnhandled);
  markReadImpl = (id, onlyAt) => { markReadCalls.push([id, onlyAt]); return Promise.reject(new Error('expected selftest rejection')); };
  const result = fire(eventOf('s1', marker), 's1');
  await new Promise((resolveTick) => setImmediate(resolveTick));
  await new Promise((resolveTick) => setImmediate(resolveTick));
  process.off('unhandledRejection', onUnhandled);
  assert.deepEqual(result.calls, [['s1', marker]], '即使失败也先发起了清除调用');
  assert.equal(unhandled, 0, 'markSessionRead 拒绝必须被 .catch(() => undefined) 吞掉');
  markReadImpl = (id, onlyAt) => { markReadCalls.push([id, onlyAt]); return Promise.resolve(null); };
}

console.log(`unread-write selftest OK (${passed} groups)`);
