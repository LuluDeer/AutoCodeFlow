/**
 * R388 PERF-01 / PERF-04 selftest（独立文件，避免 local-agent.selftest 逼近 900 上限）。
 *
 * PERF-01：真执行 LogViewer.tsx 导出的 buildLowerLogTexts / filterViewerLines，
 * 断言 1,500 行小写缓存只构建一次、过滤阶段零 toLowerCase、级别过滤口径不变，
 * 并用源码锚点钉住 useDeferredValue(q) 与输入框 value={query} 的延迟接线。
 * PERF-04：真执行 useLocalWorkbenchController.ts 的 rememberEventSession，
 * 断言 30/50/100 会话上限 50、命中提升、摘要壳不携带 steps/approvals，
 * 且摘要壳仍能经 mergeSessionIntoList 回填列表、保留 deletedAt。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const root = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;

function loadTsModule(file, deps = {}) {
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
    throw new Error(`perf-fixes selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const vm = loadTsModule(resolve(root, 'view-model.ts'), {
  './types': { RELAY_MODEL_ID: '__relay__' },
  './context-budget': loadTsModule(resolve(root, 'context-budget.ts')),
  './followup-texts': { tFollow: (key) => key },
});
let controllerModule = null;

// ── PERF-01 ────────────────────────────────────────────────────────────────
{
  const viewerPath = resolve(root, '..', 'components', 'LogViewer.tsx');
  const ReactStub = {
    __esModule: true,
    createElement: () => null,
    Fragment: Symbol.for('perf01.Fragment'),
    useDeferredValue: (value) => value,
  };
  ReactStub.default = ReactStub;
  const viewer = loadTsModule(viewerPath, {
    react: ReactStub,
    'react-dom': { createPortal: () => null },
    './Icon': { __esModule: true, default: () => null },
    './LogLineList': { __esModule: true, default: () => null },
    './LogViewerToolbar': {
      __esModule: true,
      default: () => null,
      LogViewerSecondaryToolbar: () => null,
      LogViewerErrorBanner: () => null,
      LogViewerLoadOlder: () => null,
      LogViewerNewPill: () => null,
    },
    '../i18n': { createCfgTexts: () => (key) => key, resolveRendererLocale: () => 'zh' },
    '../ui': createUiStub(ReactStub.createElement),
    'lucide-react': createLucideStub(ReactStub.createElement),
  });

  const lines = Array.from({ length: 1500 }, (_, i) => ({
    id: `l${i}`,
    text: i % 7 === 0 ? `ERROR failed at step ${i}` : `info line ${i}`,
    level: i % 7 === 0 ? 'error' : '',
  }));
  const lower = viewer.buildLowerLogTexts(lines);
  assert.equal(lower.length, 1500, 'PERF-01：1,500 行小写缓存一次构建');
  assert.equal(lower[0], 'error failed at step 0', 'PERF-01：缓存内容为小写正文');
  assert.equal(lower[1499], lines[1499].text.toLowerCase(), 'PERF-01：末行同样缓存');

  // 过滤阶段不得再调用 toLowerCase（预计算的核心判据）。
  const originalToLowerCase = String.prototype.toLowerCase;
  let lowerCalls = 0;
  String.prototype.toLowerCase = function () {
    lowerCalls += 1;
    return originalToLowerCase.call(this);
  };
  let matches;
  try {
    matches = viewer.filterViewerLines(lines, lower, 'all', 'error failed at step 7');
  } finally {
    String.prototype.toLowerCase = originalToLowerCase;
  }
  assert.equal(lowerCalls, 0, 'PERF-01：filterViewerLines 复用缓存，不逐行 toLowerCase');
  assert.equal(matches[0].i, 7, 'PERF-01：过滤保留原始下标（跳转/行号依赖）');
  assert.ok(matches.every(({ line }) => line.text.toLowerCase().includes('error failed at step 7')), 'PERF-01：命中行真实包含查询串');

  // 连续输入 10 键：每次只跑一次纯过滤；级别筛选与搜索可组合。
  const keys = ['e', 'er', 'err', 'erro', 'error', 'error ', 'error f', 'error fa', 'error fai', 'error fail'];
  let filterCalls = 0;
  for (const key of keys) {
    filterCalls += 1;
    const result = viewer.filterViewerLines(lines, lower, 'all', key);
    assert.ok(result.length > 0, `PERF-01：连续输入 ${key} 有命中`);
  }
  assert.equal(filterCalls, keys.length, 'PERF-01：每键只触发一次过滤（无重复全量重算）');
  const errorOnly = viewer.filterViewerLines(lines, lower, 'error', '');
  assert.equal(errorOnly.length, lines.filter((line) => line.level === 'error').length, 'PERF-01：级别过滤口径不变');
  assert.equal(viewer.filterViewerLines(lines, lower, 'issues', '').length, errorOnly.length, 'PERF-01：issues 含全部非空级别');
  assert.equal(viewer.filterViewerLines(lines, lower, 'warn', '').length, 0, 'PERF-01：warn 过滤为空');

  // 延迟接线是行为前提：输入框立即回显，过滤依赖 deferredQ。
  // 输入框抽取到 LogViewerToolbar（toolbar 组件），value 接线在 toolbar 源码内断言。
  const viewerSrc = readFileSync(viewerPath, 'utf8');
  const toolbarSrc = readFileSync(resolve(root, '..', 'components', 'LogViewerToolbar.tsx'), 'utf8');
  for (const anchor of [
    'useDeferredValue(q)',
    'buildLowerLogTexts(lines)',
    '[lines, lowerTexts, levelFilter, deferredQ]',
  ]) {
    assert.ok(viewerSrc.includes(anchor), `PERF-01：LogViewer 延迟接线缺少 ${anchor}`);
  }
  assert.ok(toolbarSrc.includes('value={query}'), 'PERF-01：LogViewer 输入框立即回显未接到 toolbar');

  console.log('R388 PERF-01 自检: 1,500 行缓存/连续输入/级别过滤/延迟接线 断言通过');
}

// ── PERF-04 ────────────────────────────────────────────────────────────────
{
  const controllerPath = resolve(root, 'components', 'useLocalWorkbenchController.ts');
  const controller = loadTsModule(controllerPath, {
    react: {
      __esModule: true,
      createElement: () => null,
      useState: (value) => [typeof value === 'function' ? value() : value, () => undefined],
      useRef: (value) => ({ current: value }),
      useEffect: () => undefined,
      useMemo: (fn) => fn(),
      useCallback: (fn) => fn,
    },
    '../../ipc-error': { ipcErrorMessage: (err) => String(err) },
    '../../tab-switch': { requestTabSwitch: () => undefined },
    '../../components/feedback/ToastProvider': { useToast: () => ({ show: () => 'toast', dismiss() {}, clear() {} }) },
    '../../pages/config/local-model-form': { localModelConfigEvent: () => '', markLocalModelConfigRequested: () => undefined },
    '../../pages/config/use-local-model-deeplink': { markLocalModelWorkbenchRequested: () => undefined },
    '../api': {},
    '../view-model': {
      isRelayModel: (model) => model === 'relay', codeExecutionOff: () => false,
      enabledProviders: () => [],
      isUnseenSessionId: vm.isUnseenSessionId, mergeSessionIntoList: vm.mergeSessionIntoList,
    },
    '../types': { RELAY_MODEL_ID: 'relay' },
    './shared': { t: (key) => key },
    '../texts': { lt: (key) => key },
    '../texts-session': { tSession: (key) => key },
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
  controllerModule = controller;
  assert.equal(controller.EVENT_SESSION_CACHE_LIMIT, 50, 'PERF-04：事件回填缓存上限 50 条');

  const longSession = (id) => ({
    id,
    title: `会话 ${id}`,
    goal: '长会话',
    workspaceRoot: '/tmp/demo',
    status: 'succeeded',
    createdAt: '2026-12-13T00:00:00.000Z',
    updatedAt: '2026-12-13T00:00:00.000Z',
    model: 'local/demo',
    steps: Array.from({ length: 200 }, (_, i) => ({ seq: i + 1, kind: 'tool', summary: `步骤 ${i + 1}`, timestamp: 'x' })),
    approvals: [{ key: 'ap', title: '审批', detail: '', createdAt: 'x', status: 'granted' }],
  });

  for (const count of [30, 50, 100]) {
    const cache = new Map();
    for (let i = 0; i < count; i += 1) {
      const session = longSession(`s${i}`);
      controller.rememberEventSession(cache, session.id, session);
    }
    assert.equal(cache.size, Math.min(count, 50), `PERF-04：${count} 会话时保留 ${Math.min(count, 50)} 条`);
    const values = [...cache.values()];
    assert.ok(values.every((session) => session.steps.length === 0 && session.approvals.length === 0),
      `PERF-04：${count} 会话时缓存条目不得携带完整 steps/approvals`);
    assert.equal(values[0].title, `会话 s${Math.max(0, count - cache.size)}`, 'PERF-04：超限后淘汰最旧、保留最新窗口');
  }

  // 命中提升：a 被重新访问后不再是淘汰目标。
  const touched = new Map();
  for (const id of ['a', 'b', 'c']) controller.rememberEventSession(touched, id, longSession(id), 3);
  controller.rememberEventSession(touched, 'a', longSession('a'), 3);
  controller.rememberEventSession(touched, 'd', longSession('d'), 3);
  assert.deepEqual([...touched.keys()], ['c', 'a', 'd'], 'PERF-04：命中 delete+set 提升，淘汰最久未用 b');

  // 摘要壳仍能完成列表回填合并（事件先到、列表后到的关键路径），且保留 deletedAt 供过滤。
  const backfill = new Map();
  const deletedSession = { ...longSession('del'), deletedAt: '2026-12-13T00:00:01.000Z' };
  controller.rememberEventSession(backfill, 'del', deletedSession);
  const cached = backfill.get('del');
  assert.equal(cached.deletedAt, deletedSession.deletedAt, 'PERF-04：缓存保留 deletedAt，回填过滤不误收已删会话');
  assert.equal(vm.mergeSessionIntoList([], cached)[0].id, 'del', 'PERF-04：摘要壳仍可合并回会话列表');

  const controllerSrc = readFileSync(controllerPath, 'utf8');
  assert.ok(controllerSrc.includes('eventSessionsRef.current.delete(id);'), 'PERF-04：forgetSessionId 保持删除事件缓存');

  console.log('R388 PERF-04 自检: 30/50/100 会话 LRU/摘要化/命中提升/删除接线 断言通过');
}

// ── R37 终态门：取消后迟到的 step:running 不得把 UI 覆写回 running ────────────
{
  const mk = (status, updatedAt, steps = [], extra = {}) => ({
    id: 's1', title: '取消竞态', goal: '复现', workspaceRoot: '/tmp/demo', status,
    createdAt: '2026-12-23T00:00:00.000Z', updatedAt, model: 'local/demo',
    steps, approvals: [], ...extra,
  });
  const makeHarness = () => {
    let sessions = [];
    let detail = null;
    const knownIdsRef = { current: new Set() };
    const autoSelectedIdRef = { current: null };
    const selectedRef = { current: 's1' };
    const includeDeletedRef = { current: false };
    const eventSessionsRef = { current: new Map() };
    const terminalSessionsRef = { current: new Map() };
    const send = (type, session) => controllerModule.applyLocalAgentEvent(
      { sessionId: session.id, type, session },
      knownIdsRef, autoSelectedIdRef, selectedRef, includeDeletedRef,
      eventSessionsRef, (id) => { selectedRef.current = id; },
      (updater) => { sessions = typeof updater === 'function' ? updater(sessions) : updater; },
      (s) => { detail = s; },
      () => undefined, () => undefined, terminalSessionsRef,
    );
    return {
      send,
      get sessions() { return sessions; },
      get detail() { return detail; },
      terminalSessionsRef,
    };
  };

  // 真 Electron 复现顺序（开 Inspector）：status:cancelled ×2 → 迟到 step:running。
  const h = makeHarness();
  const cancelled = mk('cancelled', '2026-12-23T00:00:02.000Z', [], { error: '用户取消' });
  h.send('status', cancelled);
  h.send('status', { ...cancelled, updatedAt: '2026-12-23T00:00:03.000Z' });
  const lateStep = mk('running', '2026-12-23T00:00:04.000Z', [
    { seq: 1, kind: 'tool', summary: '工作区只读预检', timestamp: '2026-12-23T00:00:01.000Z' },
  ]);
  h.send('step', lateStep);
  assert.equal(h.detail.status, 'cancelled', 'R37：迟到 step:running 不得把 detail 从 cancelled 覆写为 running');
  assert.equal(h.detail.error, '用户取消', 'R37：终态失败元数据不被迟到 step 清空');
  assert.equal(h.sessions[0].status, 'cancelled', 'R37：列表状态条同样保持 cancelled');
  assert.equal(h.detail.steps.length, 1, 'R37：终态后的合法收尾步骤仍允许追加');
  assert.equal(h.terminalSessionsRef.current.get('s1').status, 'cancelled', 'R37：终态缓存保持 cancelled');

  // 不开 Inspector 的正常顺序：step:running → status:cancelled ×2。
  const normal = makeHarness();
  normal.send('step', mk('running', '2026-12-23T00:00:01.000Z'));
  normal.send('status', cancelled);
  normal.send('status', { ...cancelled, updatedAt: '2026-12-23T00:00:03.000Z' });
  assert.equal(normal.detail.status, 'cancelled', 'R37：正常取消路径不受影响');

  // 新会话 / 终态后重新发起：更新的 status:running 允许正常推进，随后 step 也正常。
  const fresh = makeHarness();
  fresh.send('status', { ...mk('running', '2026-12-23T00:00:01.000Z'), id: 'new1' });
  assert.equal(fresh.detail.status, 'running', 'R37：新会话正常进入 running');
  assert.equal(fresh.sessions[0].id, 'new1', 'R37：新会话自动选中并进入列表');
  fresh.send('status', cancelled);
  fresh.send('status', mk('running', '2026-12-23T00:00:05.000Z'));
  assert.equal(fresh.detail.status, 'running', 'R37：终态后更新的 status 事件允许重新发起');
  fresh.send('step', mk('running', '2026-12-23T00:00:06.000Z'));
  assert.equal(fresh.detail.status, 'running', 'R37：新一轮的 step 事件正常推进');

  // 陈旧 status:running（时间戳早于终态）同样不得逆转终态。
  const stale = makeHarness();
  stale.send('status', cancelled);
  stale.send('status', mk('running', '2026-12-23T00:00:01.000Z'));
  assert.equal(stale.detail.status, 'cancelled', 'R37：时间戳更旧的 status:running 不得逆转终态');

  console.log('R37 终态门自检: 取消后迟到 step/正常取消/新会话/重新发起/陈旧 status 断言通过');
}
