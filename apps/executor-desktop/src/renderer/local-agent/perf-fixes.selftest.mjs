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

function loadTsModule(file, deps = {}, windowStub) {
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
  new Function('exports', 'module', 'require', 'window', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`perf-fixes selftest: 未注入依赖 ${spec}`);
  }, windowStub);
  return mod.exports;
}

const vm = loadTsModule(resolve(root, 'view-model.ts'), {
  './types': { RELAY_MODEL_ID: '__relay__' },
  './context-budget': loadTsModule(resolve(root, 'context-budget.ts')),
  './followup-texts': { tFollow: (key) => key },
});
const controllerPath = resolve(root, 'components', 'useLocalWorkbenchController.ts');
const noop = () => undefined;
const controllerDeps = {
  react: {},
  '../../ipc-error': { ipcErrorMessage: (err) => err.message },
  '../../tab-switch': { requestTabSwitch: noop },
  '../../components/feedback/ToastProvider': { useToast: () => ({ show: () => 'toast', dismiss: noop, clear: noop }) },
  '../../pages/config/local-model-form': { localModelConfigEvent: () => '', markLocalModelConfigRequested: noop },
  '../../pages/config/use-local-model-deeplink': { markLocalModelWorkbenchRequested: noop },
  '../api': {},
  '../view-model': vm,
  '../types': { RELAY_MODEL_ID: '__relay__' },
  './shared': { t: (key) => key },
  '../texts': { lt: (key) => key },
  '../texts-session': { tSession: (key) => key },
  './useWorkspaceFileContext': { useWorkspaceFileContext: () => ({ relayReady: false }) },
  './workbench-focus': { focusWorkbenchConversation: noop },
  '../conversation/message-queue': {
    loadMessageQueue: () => ({}), loadMessageQueuePaused: () => ({}),
    createMessageQueueRuntime: () => ({ resetForSession: noop, observeStatus: noop, drainPending: noop, invalidate: noop }),
    isSessionPaused: () => false, queueForSession: () => [],
  },
  '../message-queue-texts': { messageQueueT: (key) => key },
  '../composer/attachments': {
    readStagedAttachments: () => [], subscribeStagedAttachments: () => noop,
    clearStagedAttachments: noop, resolveComposerText: (value) => String(value ?? '').trim(),
  },
  '../conversation/plan-approval': {},
};
const controllerModule = loadTsModule(controllerPath, controllerDeps);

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
  const controller = controllerModule;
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

// ── 启动恢复：真 controller + 内存 sessionStorage + 可控 IPC ────────────────
const selectedKey = 'localwb.v1.selected';
const settle = () => new Promise(setImmediate);
const session = (id, updatedAt) => ({
  id, title: id, updatedAt, workspaceRoot: '/fixture', model: 'fixture', status: 'idle', steps: [], approvals: [],
});
const recent = session('recent', '2026-12-23T00:00:02Z');
const saved = session('saved', '2026-12-23T00:00:01Z');
const auto = session('created-by-event', '2026-12-23T00:00:00Z');
const listedSessions = [recent, saved];
const provider = (id) => ({ id, enabled: true, model: 'fixture' });

function makeBootstrapHarness(initialId = 'saved', readDetail, restoreSession) {
  const storage = new Map([[selectedKey, initialId]]);
  const selectedWrites = [];
  const lists = [];
  const providers = [];
  const details = [];
  const fixtures = new Map([...listedSessions, auto].map((item) => [item.id, item]));
  const slots = [];
  const effects = [];
  let cursor = 0;
  let listener;
  let denyWrite = false;
  const enqueue = (requests) => {
    const reply = Promise.withResolvers();
    requests.push(reply);
    return reply.promise;
  };
  const mod = loadTsModule(controllerPath, {
    ...controllerDeps,
    react: {
      useState(initial) {
        const idx = cursor++;
        const slot = slots[idx] ??= { value: typeof initial === 'function' ? initial() : initial };
        slot.set ??= (next) => { slot.value = typeof next === 'function' ? next(slot.value) : next; };
        return [slot.value, slot.set];
      },
      useRef: (initial) => slots[cursor++] ??= { current: initial },
      useMemo: (fn) => fn(), useCallback: (fn) => fn, useSyncExternalStore: (_subscribe, get) => get(),
      useEffect(run, deps) {
        const idx = cursor++;
        const previous = slots[idx];
        if (previous && deps.length === previous.deps.length && deps.every((dep, i) => Object.is(dep, previous.deps[i]))) return;
        const slot = slots[idx] = { deps };
        effects.push(() => { previous?.cleanup?.(); slot.cleanup = run(); });
      },
    },
    '../api': {
      listSessions(options) {
        const promise = enqueue(lists);
        lists.at(-1).options = options;
        return promise;
      },
      getProviders: () => enqueue(providers),
      async getSession(id) {
        details.push(id);
        return readDetail ? readDetail(id) : fixtures.get(id) ?? null;
      },
      ...(restoreSession ? { restoreSession } : {}),
      readRecentWorkspaces: async () => [], isLocalAgentBridgeAvailable: () => true,
      filterSessionsByQuery: (items) => items,
      subscribeLocalAgentEvent(fn) { listener = fn; return () => { listener = undefined; }; },
    },
  }, { sessionStorage: {
    getItem: (key) => storage.get(key) ?? null,
    setItem(key, value) {
      if (key === selectedKey) {
        selectedWrites.push(value);
        if (denyWrite) throw new Error('sessionStorage selection write unavailable');
      }
      storage.set(key, value);
    },
  } });
  const read = () => {
    cursor = 0;
    const controller = mod.useLocalWorkbenchController(true);
    for (const run of effects.splice(0)) run();
    return controller;
  };
  return {
    read, lists, providers, details, selectedWrites,
    getActionErrorSnapshot: mod.getActionErrorSnapshot,
    stored: () => storage.get(selectedKey), disableSelectionWrites: () => { denyWrite = true; },
    emit(item) { assert.equal(typeof listener, 'function', '应由真实 active effect 订阅新会话事件'); listener({ type: 'status', sessionId: item.id, session: item }); },
    resolve(index, rows, model = provider('available')) { lists[index].resolve(rows); providers[index].resolve([model]); },
  };
}

function bootstrapSnapshot(h) {
  const c = h.read();
  return {
    selected: c.selectedId, active: c.activeSession?.id ?? null, list: c.sessions.map(({ id }) => id), listError: c.listError,
    providers: c.providers.map(({ id }) => id), providerError: c.providerError, model: c.model,
    details: [...h.details], stored: h.stored(), writes: [...h.selectedWrites],
  };
}

{
  const h = makeBootstrapHarness();
  assert.equal(h.read().bootstrapLoading, true, 'bootstrap：首屏启动确实挂起真实 IPC');
  h.lists[0].reject(new Error('list temporarily unavailable'));
  h.providers[0].resolve([provider('available')]);
  await settle();
  const failed = h.read();
  assert.deepEqual([failed.selectedId, h.stored(), h.selectedWrites], ['saved', 'saved', []], 'bootstrap：首次列表失败不能写空旧选择');
  assert.deepEqual([failed.bootstrapLoading, failed.firstRun, failed.listError, failed.activeSession, h.details],
    [false, false, 'list temporarily unavailable', null, []], 'bootstrap：失败不是首启空列表，也不猜测详情');
  assert.deepEqual([failed.providers.map(({ id }) => id), failed.providerError], [['available'], null], 'bootstrap：列表失败不妨碍 provider 成功');

  const retry = failed.bootstrap();
  h.resolve(1, listedSessions);
  await retry;
  const recovered = h.read();
  assert.deepEqual([recovered.listError, recovered.selectedId, recovered.activeSession?.id, h.stored(), h.details],
    [null, 'saved', 'saved', 'saved', ['saved']], 'bootstrap：重试只恢复非首项 saved 并加载其详情');
}

{
  const h = makeBootstrapHarness();
  h.read();
  h.lists[0].resolve(listedSessions);
  h.providers[0].reject(new Error('provider unavailable'));
  await settle();
  const c = h.read();
  assert.deepEqual([c.listError, c.providerError, c.activeSession?.id, h.details],
    [null, 'provider unavailable', 'saved', ['saved']], 'bootstrap：provider 失败不妨碍列表及所选详情');
}

{
  const h = makeBootstrapHarness('recent');
  h.read();
  h.resolve(0, listedSessions);
  await settle();
  assert.equal(h.read().activeSession?.id, 'recent', 'bootstrap：刷新前 recent 已加载');
  const refresh = h.read().bootstrap();
  h.lists[1].resolve(listedSessions);
  await settle(); // 让列表先完成，此时配套 provider 仍在等待。
  h.disableSelectionWrites();
  h.read().selectSession('saved');
  await settle();
  assert.deepEqual([h.read().activeSession?.id, h.stored(), h.details], ['saved', 'recent', ['recent', 'saved']],
    'bootstrap：手选 saved 已显示，仅持久化失败，旧 key 仍为 recent');
  h.providers[1].resolve([provider('refreshed')]);
  await refresh;
  const c = h.read();
  assert.deepEqual([c.selectedId, c.activeSession?.id, c.providers[0]?.id, h.stored(), h.details],
    ['saved', 'saved', 'refreshed', 'recent', ['recent', 'saved']], 'bootstrap：刷新不能用旧存储覆盖实时手选，也不重复读 saved 详情');

  // 这次没有新的选择事件：仍应以 ref 为准，而不是仅靠序列号跳过上一轮。
  const stableRefresh = c.bootstrap();
  h.resolve(2, listedSessions);
  await stableRefresh;
  assert.deepEqual([h.read().activeSession?.id, h.stored(), h.details], ['saved', 'recent', ['recent', 'saved', 'saved']],
    'bootstrap：选择稳定时可正常刷新实时 saved，不回退到落盘旧值');
}

{
  const h = makeBootstrapHarness();
  h.read();
  h.resolve(0, listedSessions);
  await settle();
  const refresh = h.read().bootstrap();
  h.lists[1].resolve(listedSessions);
  h.read().selectSession('saved'); // 同一行也会经过真实 choose → loadDetail，不改变选择 epoch。
  await settle();
  assert.deepEqual(h.details, ['saved', 'saved'], 'bootstrap：同项点击已自行刷新一次详情');
  h.providers[1].resolve([provider('refreshed')]);
  await refresh;
  assert.deepEqual([h.read().activeSession?.id, h.details], ['saved', ['saved', 'saved']],
    'bootstrap：同项点击推进详情版本，刷新完成不能再次读详情');
}

{
  const h = makeBootstrapHarness();
  h.read();
  h.resolve(0, listedSessions);
  await settle();
  const c = h.read();
  const refresh = c.bootstrap();
  c.choose(null); // 工作台「新会话」入口也使用真实 choose(null)。
  h.resolve(1, listedSessions);
  await refresh;
  assert.deepEqual([h.read().selectedId, h.read().activeSession, h.stored(), h.details], [null, null, '', ['saved']],
    'bootstrap：刷新中主动回到新会话页，不自动跳到列表首项');
}

for (const newestSucceeds of [true, false]) {
  const h = makeBootstrapHarness();
  h.read(); // 旧请求由 active effect 启动，直到新的 bootstrap 完成才放行。
  const latest = h.read().bootstrap();
  if (newestSucceeds) h.resolve(1, listedSessions, provider('newest'));
  else {
    h.lists[1].reject(new Error('newest list rejected'));
    h.providers[1].resolve([provider('newest')]);
  }
  await latest;
  const expected = bootstrapSnapshot(h);
  if (newestSucceeds) {
    h.lists[0].reject(new Error('stale list rejected'));
    h.providers[0].reject(new Error('stale provider rejected'));
  } else h.resolve(0, [recent], provider('stale'));
  await settle();
  assert.deepEqual(bootstrapSnapshot(h), expected, newestSucceeds
    ? 'bootstrap：旧失败不得覆盖新成功的选择、详情、列表、provider 或存储'
    : 'bootstrap：旧成功不得覆盖新失败的选择、详情、列表、provider 或存储');
  assert.deepEqual([expected.active, expected.listError, expected.providers, expected.stored, expected.details], newestSucceeds
    ? ['saved', null, ['newest'], 'saved', ['saved']]
    : [null, 'newest list rejected', ['newest'], 'saved', []], 'bootstrap：最新结果确实已生效');
}

for (const rows of [[], [recent]]) {
  const h = makeBootstrapHarness();
  h.read();
  h.resolve(0, rows);
  await settle();
  const c = h.read();
  assert.deepEqual([c.listError, c.firstRun, c.selectedId, c.activeSession?.id ?? null, h.stored(), h.details], rows.length
    ? [null, false, 'recent', 'recent', 'recent', ['recent']]
    : [null, true, null, null, '', []], 'bootstrap：仅成功确权的空列表或选中缺失才能清空/回落首项');
}

for (const listSucceeds of [true, false]) {
  const h = makeBootstrapHarness();
  h.read();
  h.emit(auto);
  assert.equal(h.read().activeSession?.id, auto.id, 'bootstrap：IPC 新会话事件立即获选并写入详情');
  if (listSucceeds) h.resolve(0, listedSessions);
  else {
    h.lists[0].reject(new Error('list unavailable after event'));
    h.providers[0].resolve([provider('available')]);
  }
  await settle();
  const c = h.read();
  assert.deepEqual([c.selectedId, c.activeSession?.id, h.stored(), h.details], [auto.id, auto.id, auto.id, []],
    'bootstrap：旧列表或列表失败都不能覆盖事件选择，也不重读事件已给出的详情');
  if (listSucceeds) assert.ok(c.sessions.some(({ id }) => id === auto.id), 'bootstrap：正常列表通过事件缓存回填新会话');
}

console.log('工作台启动恢复自检：失败/重试、provider 独立、实时手选、双向过期回包、空列表与事件选择通过');

// ── 已删筛选：过期失败和仍可重试的最新失败 ─────────────────────────────────
const deleted = { ...session('deleted', '2026-12-23T00:00:00Z'), deletedAt: '2026-12-23T00:00:03Z' };
const includingDeleted = [...listedSessions, deleted];
const visibleIds = (h) => h.read().visibleSessions.map(({ id }) => id);

async function makeLoadedFilterHarness() {
  const h = makeBootstrapHarness();
  h.read();
  h.resolve(0, listedSessions);
  await settle();
  return h;
}

function assertFilterSelection(h) {
  const c = h.read();
  assert.deepEqual([c.selectedId, h.stored(), h.selectedWrites], [saved.id, saved.id, []],
    '已删筛选：不改变当前选择或额外写入持久化选择');
  assert.equal(c.activeSession, saved, '已删筛选：保留当前会话详情');
}

for (const includeDeleted of [true, false]) {
  const h = await makeLoadedFilterHarness();
  if (!includeDeleted) {
    const show = h.read().toggleShowDeleted();
    h.lists[1].resolve(includingDeleted);
    await show;
  }
  const failure = h.read().toggleShowDeleted();
  const message = 'deleted filter IPC timeout';
  assert.deepEqual(h.lists.at(-1).options, { includeDeleted });
  h.lists.at(-1).reject(new Error(message));
  await failure;
  const error = h.getActionErrorSnapshot();
  assert.equal(h.read().actionError, message, '已删筛选：最新失败显示原始错误');
  assert.deepEqual(error?.info, { message, action: 'list', kind: 'network' });
  assert.deepEqual(error?.plan.actions, ['retry']);
  assert.equal(h.read().showDeleted, includeDeleted);
  assertFilterSelection(h);

  const next = h.lists.length;
  error.retry();
  assert.equal(h.lists.length, next + 1, '已删筛选：重试只发起一次列表读取');
  assert.deepEqual(h.lists[next].options, { includeDeleted }, '已删筛选：重试使用当前开关');
  assert.equal(h.read().showDeleted, includeDeleted, '已删筛选：重试不再次翻转开关');
  h.lists[next].resolve(includeDeleted ? includingDeleted : listedSessions);
  h.providers[1].resolve([provider('available')]);
  await settle();
  assert.deepEqual([h.read().showDeleted, h.read().actionError, h.getActionErrorSnapshot()], [includeDeleted, null, null]);
  assert.deepEqual(visibleIds(h), includeDeleted ? ['recent', 'saved', 'deleted'] : ['recent', 'saved']);
  assertFilterSelection(h);
}

for (const newerIsBootstrap of [false, true]) {
  const h = await makeLoadedFilterHarness();
  const stale = h.read().toggleShowDeleted();
  const latest = newerIsBootstrap ? h.read().bootstrap() : h.read().toggleShowDeleted();
  assert.deepEqual(h.lists.slice(1).map(({ options }) => options), [
    { includeDeleted: true }, { includeDeleted: newerIsBootstrap },
  ]);
  h.lists[2].resolve(newerIsBootstrap ? includingDeleted : [saved]);
  if (newerIsBootstrap) h.providers[1].resolve([provider('refreshed')]);
  await latest;
  const expectedIds = newerIsBootstrap ? ['recent', 'saved', 'deleted'] : ['saved'];
  assert.deepEqual(visibleIds(h), expectedIds, '已删筛选：较新的请求确实回填了列表');
  const currentError = newerIsBootstrap ? null : 'newer user action failed';
  if (currentError) h.read().setActionError(currentError, noop);
  const currentSnapshot = h.getActionErrorSnapshot();
  const currentState = bootstrapSnapshot(h);

  h.lists[1].reject(new Error('stale deleted filter failure'));
  await stale;
  const successor = newerIsBootstrap ? '手动刷新' : '再次切换';
  assert.equal(h.read().actionError, currentError, `已删筛选：${successor}成功后，旧失败不能覆盖当前错误`);
  assert.equal(h.getActionErrorSnapshot(), currentSnapshot, `已删筛选：${successor}成功后，旧失败不能替换错误或重试快照`);
  assert.deepEqual(bootstrapSnapshot(h), currentState, '已删筛选：旧失败不得改动列表、详情请求、模型或持久化选择');
  assert.deepEqual([h.read().showDeleted, visibleIds(h)], [newerIsBootstrap, expectedIds]);
  assertFilterSelection(h);
}

console.log('已删筛选自检：过期失败不覆盖当前错误，最新失败按当前筛选重试，选择与详情保持');

// ── 会话详情：列表仍有选中项，但详情 IPC 合法返回 null ────────────────────────
const missingDetailTextKey = 'localWb4.notice.detailMissing';
const savedWithApproval = {
  ...saved, status: 'waiting_approval',
  approvals: [{ key: 'plan', title: 'Review plan', detail: '', createdAt: saved.updatedAt, status: 'pending' }],
};

async function makeDeferredDetailHarness() {
  const pending = [];
  const h = makeBootstrapHarness(recent.id, (id) => {
    const reply = Promise.withResolvers();
    pending.push({ id, ...reply });
    return reply.promise;
  });
  h.read();
  h.resolve(0, listedSessions);
  await settle();
  assert.equal(pending[0]?.id, recent.id, '详情：首屏先加载既有选择');
  pending[0].resolve(recent);
  await settle();
  assert.equal(h.read().activeSession, recent);
  return { ...h, pending };
}

async function openMissingDetail(h) {
  h.read().selectSession(saved.id);
  assert.equal(h.pending.at(-1).id, saved.id);
  h.pending.at(-1).resolve(null);
  await settle();
  const c = h.read();
  assert.deepEqual([c.selectedId, c.activeSession, c.listError, c.actionError, h.stored(), h.selectedWrites, visibleIds(h)],
    [saved.id, null, null, null, saved.id, [saved.id], [recent.id, saved.id]],
    '空详情：保留已选行和已保存 ID，不当成列表错误、删除或其它操作失败');
  assert.equal(c.detailError, missingDetailTextKey, '空详情：给当前会话可重试的详情缺失提示');
  return c;
}

{
  const h = await makeDeferredDetailHarness();
  const c = await openMissingDetail(h);
  const retry = c.loadDetail(saved.id); // 与 Landing 的详情重试回调相同。
  assert.deepEqual(h.details, [recent.id, saved.id, saved.id], '空详情：重试仅读取同一会话');
  assert.equal(h.lists.length, 1, '空详情：重试不重新枚举或回落到其它会话');
  h.pending.at(-1).resolve(savedWithApproval);
  await retry;
  const recovered = h.read();
  assert.deepEqual([recovered.selectedId, recovered.activeSession, recovered.detailError, h.stored(), h.selectedWrites],
    [saved.id, savedWithApproval, null, saved.id, [saved.id]], '空详情：重试恢复同一会话，不额外写选中项');
  assert.deepEqual(recovered.approvals, savedWithApproval.approvals, '空详情：恢复后仍显示原待审批方案');
}

for (const next of [recent, savedWithApproval]) {
  const h = await makeDeferredDetailHarness();
  h.read().selectSession(saved.id);
  const stale = h.pending.at(-1);
  h.read().selectSession(next.id);
  h.pending.at(-1).resolve(next);
  await settle();
  stale.resolve(null);
  await settle();
  assert.deepEqual([h.read().activeSession, h.read().detailError, h.stored()], [next, null, next.id],
    '空详情：旧 null 不能覆盖换会话或同 ID 重新读取的有效结果');
}

{
  const h = await makeDeferredDetailHarness();
  const missing = await openMissingDetail(h);
  h.read().selectSession(recent.id);
  assert.equal(h.read().detailError, null, '空详情：换会话立即清除旧提示');
  const current = h.pending.at(-1);
  const staleRetry = missing.loadDetail(saved.id);
  assert.deepEqual(h.details, [recent.id, saved.id, recent.id], '空详情：旧重试不发起其它 ID 详情请求');
  await staleRetry;
  current.resolve(recent);
  await settle();
  assert.deepEqual([h.read().activeSession, h.read().detailError, h.stored(), h.selectedWrites],
    [recent, null, recent.id, [saved.id, recent.id]], '空详情：旧重试不得作废当前会话在途请求或改变存储');
}

{
  const h = await makeDeferredDetailHarness();
  await openMissingDetail(h);
  h.emit(recent);
  assert.equal(h.read().detailError, missingDetailTextKey, '空详情：其它会话事件不清除当前提示');
  h.emit(savedWithApproval);
  assert.deepEqual([h.read().activeSession, h.read().detailError, h.stored(), h.selectedWrites],
    [savedWithApproval, null, saved.id, [saved.id]], '空详情：匹配的可信详情事件恢复当前会话并清提示');
}

{
  const h = await makeDeferredDetailHarness();
  await openMissingDetail(h);
  h.read().choose(null); // 工作台「新会话」入口。
  assert.deepEqual([h.read().selectedId, h.read().activeSession, h.read().detailError, h.stored(), h.selectedWrites],
    [null, null, null, '', [saved.id, '']], '空详情：用户明确新建时不携带旧提示');
}

{
  const h = await makeDeferredDetailHarness();
  h.read().selectSession(saved.id);
  const message = 'getSession IPC temporarily unavailable';
  h.pending.at(-1).reject(new Error(message));
  await settle();
  assert.deepEqual([h.read().activeSession, h.read().detailError, h.stored(), h.selectedWrites],
    [null, message, saved.id, [saved.id]], '真实 IPC 失败仍显示原始错误，不被缺失文案替换');
}

console.log('会话详情自检：空回包、同会话重试、过期回包和重试、可信事件、新会话及 IPC 原错通过');

// ── 恢复软删除会话：业务未恢复与技术失败分开提示 ────────────────────────────
async function makeRestoreHarness(restoreSession) {
  const h = makeBootstrapHarness(saved.id, undefined, restoreSession);
  h.read();
  h.resolve(0, listedSessions);
  await settle();
  const showDeleted = h.read().toggleShowDeleted();
  h.lists[1].resolve(includingDeleted);
  await showDeleted;
  assertFilterSelection(h);
  assert.equal(h.read().sessions.find(({ id }) => id === deleted.id)?.deletedAt, deleted.deletedAt);
  return h;
}

function assertRestoreFailure(h, message, before) {
  const error = h.getActionErrorSnapshot();
  assert.equal(h.read().actionError, message, '恢复：按本次恢复结果显示错误，而不是删除会话');
  assert.deepEqual([error?.info.action, error?.info.message, error?.plan.actions], ['restore', message, ['retry']]);
  assert.equal(h.lists.length, 2, '恢复：失败不刷新列表');
  assert.deepEqual(bootstrapSnapshot(h), before, '恢复：失败不改变列表、当前详情或已保存选择');
  assert.equal(h.read().sessions.find(({ id }) => id === deleted.id)?.deletedAt, deleted.deletedAt,
    '恢复：失败不移除已删除标记');
  assertFilterSelection(h);
  return error;
}

{
  // 只有 restore 调用走真实 renderer API；其它读取复用原先的可控夹具。
  const ipc = loadTsModule(resolve(root, '..', 'ipc-error.ts'));
  const api = loadTsModule(resolve(root, 'api.ts'), {
    '../ipc-error': ipc, './view-model': vm, './workspace-dir-api': {},
  });
  const previousBridge = Object.getOwnPropertyDescriptor(globalThis, 'electronAPI');
  const requests = [];
  Object.defineProperty(globalThis, 'electronAPI', {
    configurable: true,
    value: {
      restoreSession(id) {
        const reply = Promise.withResolvers();
        requests.push({ id, ...reply });
        return reply.promise;
      },
    },
  });
  try {
    const h = await makeRestoreHarness(api.restoreSession);
    const before = bootstrapSnapshot(h);
    const pending = h.read().restore(deleted.id);
    assert.deepEqual(requests.map(({ id }) => id), [deleted.id]);
    requests[0].resolve({ ok: true, data: { restored: false } });
    await pending;
    const failure = assertRestoreFailure(h, 'localWb4.error.restoreNotApplied', before);

    failure.retry();
    assert.deepEqual(requests.map(({ id }) => id), [deleted.id, deleted.id],
      '恢复：重试重新提交原目标，不使用当前选中的会话');
    requests[1].resolve({ ok: true, data: { restored: true } });
    await settle();
    assert.deepEqual([h.lists.length, h.providers.length, h.lists[2]?.options], [3, 2, { includeDeleted: true }],
      '恢复：成功只走一次现有刷新，并保留当前筛选');
    const restored = session(deleted.id, deleted.updatedAt);
    h.lists[2].resolve([...listedSessions, restored]);
    h.providers[1].resolve([provider('available')]);
    await settle();
    assert.deepEqual([h.read().actionError, h.getActionErrorSnapshot(), h.lists.length], [null, null, 3]);
    assert.deepEqual(h.read().sessions.find(({ id }) => id === deleted.id), restored,
      '恢复：刷新后仍是原目标，且已删除标记确实消失');
    assert.deepEqual(h.details, [saved.id, saved.id]);
    assertFilterSelection(h);

    for (const message of ['Restore blocked by quota', 'local_agent_failed']) {
      const failed = await makeRestoreHarness(api.restoreSession);
      const failedBefore = bootstrapSnapshot(failed);
      const inFlight = failed.read().restore(deleted.id);
      const request = requests.at(-1);
      assert.equal(request.id, deleted.id);
      request.resolve({ ok: false, error: message });
      await inFlight;
      assertRestoreFailure(failed, message, failedBefore);
    }
  } finally {
    if (previousBridge) Object.defineProperty(globalThis, 'electronAPI', previousBridge);
    else delete globalThis.electronAPI;
  }
}

{
  // 真 bridge 会先归一空消息；这里直接模拟 controller 边界的空异常，不伪造 IPC 信封。
  const h = await makeRestoreHarness(async () => { throw new Error(''); });
  const before = bootstrapSnapshot(h);
  await h.read().restore(deleted.id);
  assertRestoreFailure(h, 'localWb4.error.restoreFailed', before);
}

console.log('会话恢复自检：未恢复与空错误采用恢复文案，保留非空原文，重试同一目标且成功刷新一次');
