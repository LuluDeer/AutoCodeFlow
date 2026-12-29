/**
 * R33 PERF-I9 selftest：键入路径的可证明优化（断言调用/写入次数，不依赖计时）。
 *
 * ① 草稿外部 store：set 只通知订阅者、同值不通知、退订生效 —— controller 顶层不再是每键 setState。
 * ② 草稿落盘去抖批写：连续键入只写最后一次；flush（切会话/卸载/pagehide）立即落盘；
 *    key 切换先落旧 key 绝不串写；无待写值时 flush 不写。
 * ③ controller 源码锚点：草稿不再是顶层 useState；approvals/steps/visibleSessions 按引用 memo；
 *    草稿写盘从 workspace/model effect 拆出；choose 切会话前 flush。
 * ④ MarkdownProse 解析缓存：同一正文重复渲染只解析一次、行内分词复用、渲染文本等价；
 *    不同正文各解析一次；清缓存计数复位。
 * ⑤ 真 controller：发送回包/重试不能串会话、串草稿；计划续发不消费正文草稿。
 *
 * 运行：node src/renderer/local-agent/perf-typing-r33.selftest.mjs
 * 验收级别：单测/内存替身（AGENTS.md §4.4 级别 2）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;

let checks = 0;
const eq = (got, want, msg) => { checks += 1; assert.deepStrictEqual(got, want, msg); };
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };

function loadTsModule(file, deps = {}, { source = readFileSync(file, 'utf8'), globals = {} } = {}) {
  const js = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  const requireStub = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`perf-typing-r33 selftest: 未注入依赖 ${spec}（${file}）`);
  };
  new Function('exports', 'module', 'require', ...Object.keys(globals), js)(
    mod.exports, mod, requireStub, ...Object.values(globals),
  );
  return mod.exports;
}

// ── 载入真 controller 模块（纯函数/常量，不执行 hook）───────────────────────
const textStub = (key, ...args) => (args.length ? `${key}(${args.join('|')})` : key);
const controllerPath = resolve(here, 'components', 'useLocalWorkbenchController.ts');
const controllerSource = readFileSync(controllerPath, 'utf8');
const controllerDeps = {
  react: { __esModule: true, createElement: () => null, useState: () => [null, () => undefined] },
  '../../ipc-error': { ipcErrorMessage: (e) => String(e) },
  '../../tab-switch': { requestTabSwitch: () => undefined },
  '../../components/feedback/ToastProvider': { useToast: () => ({ show: () => 'toast', dismiss() {}, clear() {} }) },
  '../../pages/config/local-model-form': { localModelConfigEvent: () => '', markLocalModelConfigRequested: () => undefined },
  '../../pages/config/use-local-model-deeplink': { markLocalModelWorkbenchRequested: () => undefined },
  '../api': {},
  '../view-model': {
    isRelayModel: (m) => m === 'relay',
    codeExecutionOff: () => false,
    enabledProviders: () => [],
    allApprovals: () => [],
    sortSteps: (steps) => steps,
    sortSessionsByUpdatedAt: (items) => items,
    mergeSessionIntoList: (items) => items,
    isUnseenSessionId: () => true,
    isActiveStatus: () => false,
    decisionOptions: () => ({}),
  },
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
    planApprovalInjectedMessage: '',
    mergeInjectedMessages: () => [],
  },
};
const controller = loadTsModule(controllerPath, controllerDeps, { source: controllerSource });

function makeFakeTimers() {
  let nextId = 1;
  const pending = new Map();
  return {
    set(fn, ms) { const id = nextId++; pending.set(id, { fn, ms }); return id; },
    clear(id) { pending.delete(id); },
    runAll() {
      for (const [id, timer] of [...pending.entries()]) {
        pending.delete(id);
        timer.fn();
      }
    },
    size: () => pending.size,
  };
}

// ── ① 草稿外部 store：订阅语义与 React state 解耦 ─────────────────────────
{
  const store = controller.createComposerDraftStore('初始');
  eq(store.get(), '初始', '① store 初始值');
  let notifications = 0;
  const unsubscribe = store.subscribe(() => { notifications += 1; });
  store.set('a');
  eq(store.get(), 'a', '① set 后 get 读最新值');
  eq(notifications, 1, '① set 通知订阅者一次');
  store.set('a');
  eq(notifications, 1, '① 同值 set 不通知（避免无意义重渲染）');
  store.set('');
  eq(notifications, 2, '① 清空也算一次变更');
  unsubscribe();
  store.set('b');
  eq(store.get(), 'b', '① 退订后 store 仍可写');
  eq(notifications, 2, '① 退订后不再通知');
  const unsub2 = store.subscribe(() => {});
  unsub2();
  store.set('c');
  eq(notifications, 2, '① 新订阅者退订后同样不影响');
  eq(controller.getComposerDraftStore(), controller.getComposerDraftStore(), '① 共享 store 是同一实例');
}

// ── ② 草稿落盘去抖批写：最后值不丢、key 不串写 ────────────────────────────
{
  const writes = [];
  const fakeTimers = makeFakeTimers();
  const writer = controller.createComposerDraftWriter(
    (key, value) => writes.push([key, value]),
    controller.DRAFT_WRITE_DEBOUNCE_MS,
    (fn, ms) => fakeTimers.set(fn, ms),
    (handle) => fakeTimers.clear(handle),
  );
  eq(controller.DRAFT_WRITE_DEBOUNCE_MS, 300, '② 去抖窗口常量为 300ms');

  writer.schedule('localwb.v1.draft.s1', 'h');
  writer.schedule('localwb.v1.draft.s1', 'he');
  writer.schedule('localwb.v1.draft.s1', 'hel');
  eq(writes.length, 0, '② 防抖窗口内零同步写入（旧实现每键 1 写入）');
  eq(fakeTimers.size(), 1, '② 连续键入只保留一个定时器');
  fakeTimers.runAll();
  eq(writes, [['localwb.v1.draft.s1', 'hel']], '② 防抖后只写最后值一次');

  writer.schedule('localwb.v1.draft.s1', 'hello');
  writer.flush();
  eq(writes.at(-1), ['localwb.v1.draft.s1', 'hello'], '② flush 立即落盘最后值');
  eq(fakeTimers.size(), 0, '② flush 清掉待触发定时器');
  fakeTimers.runAll();
  eq(writes.length, 2, '② flush 后已取消的定时器不会重复写');

  writer.schedule('localwb.v1.draft.s1', 'A 的草稿');
  writer.schedule('localwb.v1.draft.s2', 'B 的草稿');
  eq(writes.at(-1), ['localwb.v1.draft.s1', 'A 的草稿'], '② key 切换先落旧 key（不丢已输入内容）');
  fakeTimers.runAll();
  eq(writes.at(-1), ['localwb.v1.draft.s2', 'B 的草稿'], '② 新值只写到新 key');

  const writesBeforeIdleFlush = writes.length;
  writer.flush();
  eq(writes.length, writesBeforeIdleFlush, '② 无待写值时 flush 不产生写');

  // 模拟「卸载后 flush」：schedule 后立刻 flush，定时器不再触发。
  writer.schedule('localwb.v1.draft.s9', '离开前的最后一句');
  writer.flush();
  const afterUnmount = writes.length;
  fakeTimers.runAll();
  eq(writes.length, afterUnmount, '② 卸载 flush 之后定时器不会二次写');
  eq(writes.at(-1), ['localwb.v1.draft.s9', '离开前的最后一句'], '② 卸载 flush 不丢最后值');
}

// ── ③ controller 源码锚点：草稿不再顶层 setState、派生数组 memo ─────────────
{
  const source = controllerSource;
  ok(!/const \[message, setMessage\] = useState/.test(source),
    '③ 草稿不再是 controller 顶层 useState（旧热点）');
  ok(source.includes('message: draftStore.get()'), '③ 返回的 message 读外部 store');
  ok(source.includes('const setMessage = useCallback('), '③ setMessage 是稳定回调（不触发顶层 setState）');
  ok(source.includes('useSyncExternalStore('), '③ canSend 用外部 store 的布尔快照（空↔非空才重渲染）');
  ok(source.includes('createComposerDraftWriter('), '③ 草稿写盘走去抖批写器');
  ok(source.includes("window.addEventListener('pagehide', flush)"), '③ 页面隐藏时 flush');
  ok(source.includes('draftWriterRef.current?.flush();'), '③ 切会话/卸载 flush 接线');
  ok(source.includes('useMemo(() => allApprovals(activeSession), [activeSession])'),
    '③ approvals 按 activeSession 引用 memo');
  ok(source.includes('useMemo(() => sortSteps(activeSession?.steps ?? []), [activeSession])'),
    '③ steps 按 activeSession 引用 memo');
  ok(/useMemo\(\s*\(\) => api\.filterSessionsByQuery\(/.test(source),
    '③ visibleSessions 走 useMemo');
  const writeEffect = source.slice(source.indexOf('wbStoreWrite(WB_STORE.workspace'), source.indexOf('wbStoreWrite(WB_STORE.workspace') + 400);
  ok(!writeEffect.includes('WB_STORE.draft'),
    '③ workspace/model 写盘 effect 不再顺带每次同步写草稿');
  ok(source.includes('useComposerDraft'), '③ 导出 ConversationPane 用的草稿订阅 hook');
  ok(/message: draftStore\.get\(\)/.test(source) && /canSend = Boolean\(activeSession && hasDraftPayload/.test(source),
    '③ canSend 口径改为布尔快照');
}

// ── ④ MarkdownProse 解析缓存：重复渲染不再解析、输出等价 ────────────────────
{
  const createElement = (type, props, ...children) => ({
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
  });
  const ReactStub = {
    __esModule: true,
    createElement,
    Fragment: Symbol.for('perf-typing-r33.Fragment'),
    useState(init) { return [typeof init === 'function' ? init() : init, () => undefined]; },
  };
  ReactStub.default = ReactStub;
  const prose = loadTsModule(resolve(here, 'components', 'MarkdownProse.tsx'), {
    react: ReactStub,
    '../../ui': createUiStub(createElement),
    'lucide-react': createLucideStub(createElement),
    '../message-render-texts': { messageRenderT: (key) => key },
  });

  const textOf = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (typeof node === 'object') return textOf(node.children);
    return '';
  };

  prose.clearMarkdownProseCaches();
  const markdown = [
    '# 标题',
    '',
    '正文 **加粗** 与 `code` 和 https://example.com',
    '',
    '- 项目一',
    '- 项目二',
    '',
    '```ts',
    'const a = 1;',
    '```',
  ].join('\n');

  const first = prose.MarkdownProse({ text: markdown, testId: 'perf-markdown' });
  const firstStats = prose.markdownProseCacheStats();
  eq(firstStats.parseCount, 1, '④ 首次渲染解析一次');
  ok(firstStats.tokenizeCount > 0, '④ 首次渲染有行内分词');

  const second = prose.MarkdownProse({ text: markdown, testId: 'perf-markdown' });
  const secondStats = prose.markdownProseCacheStats();
  eq(secondStats.parseCount, 1, '④ 同一正文再渲染不再重新解析（旧热点）');
  eq(secondStats.parseHits, 1, '④ 第二次渲染命中块缓存');
  eq(secondStats.tokenizeCount, firstStats.tokenizeCount, '④ 行内分词同样复用缓存，不重复分词');
  eq(textOf(second), textOf(first), '④ 缓存命中后渲染文本与首次完全一致（行为等价）');
  ok(textOf(second).includes('标题') && textOf(second).includes('加粗'), '④ 标题/加粗仍渲染');
  ok(textOf(second).includes('const a = 1;'), '④ 代码块正文保留');

  prose.MarkdownProse({ text: '另一段不同的正文' });
  eq(prose.markdownProseCacheStats().parseCount, 2, '④ 不同正文各解析一次');

  // 超长正文不入缓存：再渲染会重新解析（内存上界保护，计数可观察）。
  const huge = `# ${'x'.repeat(200_010)}`;
  prose.MarkdownProse({ text: huge });
  prose.MarkdownProse({ text: huge });
  eq(prose.markdownProseCacheStats().parseCount, 4, '④ 超长正文不入缓存（避免长期钉住大字符串）');

  prose.clearMarkdownProseCaches();
  eq(prose.markdownProseCacheStats().parseCount, 0, '④ 清缓存后计数复位');

  const args = { text: 'a' };
  eq(prose.MarkdownProse(args).props['data-testid'], undefined, '④ 不传 testId 不渲染 testid');
}

// ── ⑤ 真 controller：手动时钟和 deferred IPC 控制跨会话时序 ───────────────
const planSteps = loadTsModule(resolve(here, 'conversation/planSteps.ts'));
const planApproval = loadTsModule(resolve(here, 'conversation/plan-approval.ts'), { './planSteps': planSteps });
const noop = () => undefined;
const draftKey = (id) => `localwb.v1.draft.${id}`;
const oldDraft = (id) => `会话 ${id} 已存草稿`;
const planDetail = '1. 收集输入\n2. 校验结果';
const fixtureSession = (id, hasPlan) => ({
  id, title: `会话 ${id}`, goal: 'selftest', status: 'succeeded', workspaceRoot: '/fixture',
  permissionMode: hasPlan ? 'plan' : 'guarded', steps: hasPlan ? [{ kind: 'plan', detail: planDetail }] : [],
  approvals: [],
});
const settle = () => new Promise(setImmediate);

function memoryStorage(entries) {
  const values = new Map(entries);
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)); },
    removeItem: (key) => { values.delete(key); },
  };
}

function makeSendHarness({ plan = false, permissionReplies = [], rollbackReply = null } = {}) {
  const sessionStorage = memoryStorage([['localwb.v1.selected', 'A'], ...['A', 'B', 'C'].map((id) => [draftKey(id), oldDraft(id)])]);
  const localStorage = memoryStorage();
  const timers = makeFakeTimers();
  const fixtures = { A: fixtureSession('A', plan), B: fixtureSession('B', false), C: fixtureSession('C', false) };
  const sent = [];
  const modeCalls = [];
  const scopedCalls = [];
  let permissionIndex = 0;
  const files = new Map();
  let attachClears = 0;
  let fileClears = 0;
  const attachments = loadTsModule(resolve(here, 'composer/attachments.ts'), {}, { globals: { globalThis: { localStorage } } });
  const slots = [];
  let cursor = 0;
  const mod = loadTsModule(controllerPath, {
    ...controllerDeps,
    react: {
      useState(initial) {
        const index = cursor++;
        if (!(index in slots)) {
          const slot = { value: typeof initial === 'function' ? initial() : initial };
          slot.set = (next) => { slot.value = typeof next === 'function' ? next(slot.value) : next; };
          slots[index] = slot;
        }
        return [slots[index].value, slots[index].set];
      },
      useRef(initial) { return slots[cursor++] ??= { current: initial }; },
      useEffect: noop, // 显式 select/loadDetail，不运行挂载、bootstrap 与全局事件订阅。
      useMemo: (fn) => fn(), useCallback: (fn) => fn, useSyncExternalStore: (_sub, get) => get(),
    },
    '../../ipc-error': { ipcErrorMessage: (err) => err.message },
    '../api': {
      isLocalAgentBridgeAvailable: () => true, filterSessionsByQuery: (items) => items,
      getSession: async (id) => fixtures[id],
      sendMessage(input) {
        const reply = Promise.withResolvers();
        sent.push({ input: structuredClone(input), ...reply });
        return reply.promise;
      },
      setSessionPermissionMode(id, mode) {
        modeCalls.push({ id, mode });
        const reply = mode === 'plan' ? rollbackReply : permissionReplies[permissionIndex++];
        if (reply) return reply.promise;
        return Promise.resolve({ ...fixtures[id], permissionMode: mode });
      },
      hasApproveScopedPlanBridge: () => true,
      approveScopedPlan(input) {
        scopedCalls.push(structuredClone(input));
        return permissionReplies[permissionIndex++]?.promise ?? Promise.resolve({
          grant: {}, session: { ...fixtures[input.sessionId], permissionMode: input.targetMode },
        });
      },
    },
    '../view-model': {
      ...controllerDeps['../view-model'],
      mergeSessionIntoList: (items, session) => [...items.filter((item) => item.id !== session.id), session],
      buildInjectedMessages: (paths) => paths.map((path) => `文件：${path}`),
    },
    './useWorkspaceFileContext': {
      useWorkspaceFileContext: (_active, id) => ({
        relayReady: false, selectedPaths: files.get(id) ?? [],
        clearSelection() { fileClears++; files.delete(id); },
      }),
    },
    '../composer/attachments': {
      ...attachments,
      clearStagedAttachments() { attachClears++; attachments.clearStagedAttachments(); },
    },
    '../conversation/message-queue': {
      ...controllerDeps['../conversation/message-queue'], loadMessageQueuePaused: () => ({}),
      isSessionPaused: () => false,
      createMessageQueueRuntime: () => ({ resetForSession: noop, observeStatus: noop, isSending: () => false }),
    },
    '../conversation/plan-approval': planApproval,
  }, { source: controllerSource, globals: { window: { sessionStorage, localStorage }, setTimeout: timers.set, clearTimeout: timers.clear } });
  const render = () => { cursor = 0; return mod.useLocalWorkbenchController(false); };
  return {
    render,
    async select(id) { render().selectSession(id); await settle(); return render(); },
    stage(id, label) {
      attachments.writeStagedAttachments([{
        id: label, name: `${label}.txt`, kind: 'text', size: label.length, mime: 'text/plain', content: label,
      }]);
      files.set(id, [`${label}.md`]);
    },
    draft: (id) => sessionStorage.getItem(draftKey(id)) ?? '',
    context(id) {
      return { attachments: attachments.readStagedAttachments().map((item) => item.id),
        paths: files.get(id) ?? [], attachClears, fileClears };
    },
    snapshot: mod.getActionErrorSnapshot, flush: timers.runAll,
    approved: (stepId) => planApproval.hasPlanApproval('A', stepId, localStorage),
    sent, fixtures, modeCalls, scopedCalls,
  };
}

const injected = (label) => [`附件：${label}.txt\n${label}`, `文件：${label}.md`];
async function beginSend() {
  const h = makeSendHarness();
  await h.select('A');
  h.stage('A', 'a-original');
  const pending = h.render().send();
  eq(h.sent.map(({ input }) => input), [{ id: 'A', message: oldDraft('A'), injectedMessages: injected('a-original') }],
    '⑤ 冻结发送时 A 的正文、附件及已选文件');
  return { h, pending };
}

{
  const { h, pending } = await beginSend();
  eq((await h.select('B')).activeSession?.id, 'B', '⑤ B detail 先于 A 的 send 回包落定');
  h.stage('B', 'b-private');
  const before = h.context('B');
  h.sent[0].resolve({ ...h.fixtures.A, title: 'A 已更新' });
  eq(await pending, true, '⑤ 离屏成功仍算已发送');
  h.flush();
  const c = h.render();
  eq(c.activeSession?.id, 'B', '⑤ A 晚到成功不得覆盖 B 的 active detail');
  eq([c.message, h.draft('B')], [oldDraft('B'), oldDraft('B')], '⑤ A 晚到成功不清 B 的显示/落盘草稿');
  eq(h.context('B'), before, '⑤ A 晚到成功不清 B 的附件/文件');
  eq(c.sessions.find((item) => item.id === 'A')?.title, 'A 已更新', '⑤ 离屏 A 仍回写列表');
  eq(h.draft('A'), '', '⑤ 已发送的 A 旧草稿被清除');
}

{
  const { h, pending } = await beginSend();
  const b = await h.select('B');
  // 例如诊断面板的 prefill：busy 期间仍可通过 setMessage 改稿，尚未经过 debounce。
  b.setMessage('B 尚未落盘的新稿');
  eq(h.draft('B'), oldDraft('B'), '⑤ B 编辑仍在去抖窗口');
  h.sent[0].resolve(h.fixtures.A);
  await pending;
  eq([h.render().message, h.draft('B')], ['B 尚未落盘的新稿', oldDraft('B')], '⑤ A 的成功不改 B 新稿或提前触发 B 落盘');
  const c = await h.select('C'); // 不提前运行 timer；这里才通过 choose flush 剩余写盘。
  eq([h.draft('A'), h.draft('B'), h.draft('C'), c.message], ['', 'B 尚未落盘的新稿', oldDraft('C'), oldDraft('C')],
    '⑤ A 只清 A，B pending 新稿落 B key，C 草稿无污染');
  h.flush();
  eq(h.draft('B'), 'B 尚未落盘的新稿', '⑤ 过期计时器不会在切 C 后抹掉 B');
}

{
  const { h, pending } = await beginSend();
  await h.select('B');
  h.stage('B', 'b-private');
  const before = h.context('B');
  h.sent[0].reject(new Error('A 发送失败'));
  eq(await pending, false, '⑤ A 晚到失败仍报告失败');
  eq([h.render().actionError, h.snapshot()?.retry], [null, undefined], '⑤ A 晚到失败不在 B 发布重试');
  eq(h.context('B'), before, '⑤ A 晚到失败不清 B 的上下文');
  const c = await h.select('A');
  eq([c.message, c.actionError, h.sent.length], [oldDraft('A'), null, 1], '⑤ 回 A 保留草稿、不自动发 IPC');
}

{
  const { h, pending } = await beginSend();
  h.sent[0].reject(new Error('A 发送失败'));
  eq(await pending, false, '⑤ 在 A 发送失败');
  eq([h.render().message, h.draft('A'), h.render().actionError], [oldDraft('A'), oldDraft('A'), 'A 发送失败'],
    '⑤ 同会话失败保留原草稿并显示失败原因');
  const retry = h.snapshot()?.retry;
  ok(typeof retry === 'function', '⑤ 同会话失败支持显式重试');
  h.render().setMessage('A 后来编辑的草稿');
  h.stage('A', 'a-new');
  h.render();
  const newerContext = h.context('A');
  retry();
  retry();
  eq(h.sent.map(({ input }) => input), [h.sent[0].input, h.sent[0].input], '⑤ 同 tick 双击重试仅发一次且精确复用 A 最初 payload');
  h.sent[1].resolve(h.fixtures.A);
  await settle();
  h.flush();
  eq([h.render().message, h.draft('A'), h.render().actionError], ['A 后来编辑的草稿', 'A 后来编辑的草稿', null],
    '⑤ 重试成功不抹 A 后编辑的草稿');
  eq(h.context('A'), newerContext, '⑤ 重试成功不清 A 后加入的附件/文件');
}

{
  const { h, pending } = await beginSend();
  h.sent[0].reject(new Error('A 发送失败'));
  await pending;
  const staleRetry = h.snapshot()?.retry;
  ok(typeof staleRetry === 'function', '⑤ 切换前确有可捕获的 A 失败回调');
  await h.select('B');
  h.stage('B', 'b-private');
  staleRetry();
  await settle();
  eq([h.render().actionError, h.sent.length], [null, 1], '⑤ B 不显示 A 失败，旧按钮在 B 不发任何 IPC');
  await h.select('A');
  staleRetry();
  await settle();
  eq([h.render().message, h.render().actionError, h.sent.length], [oldDraft('A'), null, 1], '⑤ 回 A 也不能复活旧重试回调');
}

{
  const { h, pending } = await beginSend();
  await h.select('B');
  const oldReply = { ...h.fixtures.A, updatedAt: '2026-01-01T00:00:00Z', title: '旧 A 回包' };
  h.fixtures.A = { ...h.fixtures.A, updatedAt: '2026-01-01T00:00:01Z', title: '新 A 详情' };
  eq((await h.select('A')).activeSession?.title, '新 A 详情', '⑤ A→B→A 已拉取更晚的 A 详情');
  h.render().setMessage('后来编辑的正文');
  h.render().setMessage(oldDraft('A'));
  h.sent[0].resolve(oldReply);
  await pending;
  h.flush();
  eq(h.render().activeSession?.title, '新 A 详情', '⑤ 迟到的旧 A send 回包不能在返回 A 后覆盖新详情');
  eq([h.render().message, h.draft('A')], [oldDraft('A'), oldDraft('A')], '⑤ 编辑后改回同样字面也是新的草稿，不能按字符串误清');
}

const steps = planSteps.parsePlanSteps(planDetail).map(({ id, text }) => ({ id, text }));
const planPayload = { planDigest: 'a'.repeat(64), steps, approvedStepIds: steps.map(({ id }) => id),
  targetMode: 'guarded', allowedScope: { tools: ['read'], pathPrefixes: ['docs'], maxSideEffects: 0 } };
const markStepId = steps.at(-1).id;
const guardedSession = (h) => ({ ...h.fixtures.A, permissionMode: 'guarded' });

for (const consumer of ['approvePlan', 'approveScopedPlan']) {
  const scoped = consumer === 'approveScopedPlan';
  const approvalCalls = (h) => scoped ? h.scopedCalls : h.modeCalls.filter(({ mode }) => mode === 'guarded');
  const approvalReply = (h) => scoped ? { grant: {}, session: guardedSession(h) } : guardedSession(h);
  const h = makeSendHarness({ plan: true });
  await h.select('A');
  h.stage('A', 'a-original');
  const pending = h.render()[consumer](planPayload);
  await settle();
  eq(h.sent.map(({ input }) => input), [{ id: 'A', message: '已批准，请按计划执行', injectedMessages: [
    ...injected('a-original'), '已批准的计划正文：\n1. 收集输入\n2. 校验结果',
  ] }], `⑤ ${consumer} 保留同一计划续发正文与注入，不发送用户未提交草稿`);
  if (scoped) eq(h.scopedCalls, [{ sessionId: 'A', ...planPayload }], '⑤ scoped 审批桥入参不变');
  else eq(h.modeCalls, [{ id: 'A', mode: 'guarded' }], '⑤ 普通审批仍切换 A 到 guarded');
  h.sent[0].resolve(guardedSession(h));
  await pending;
  h.flush();
  eq([h.render().message, h.draft('A')], [oldDraft('A'), oldDraft('A')], `⑤ ${consumer} 不清用户未提交草稿`);
  eq(h.approved(markStepId), true, `⑤ ${consumer} 成功续发后仍标记审批完成`);

  const permissionReply = Promise.withResolvers();
  const switched = makeSendHarness({ plan: true, permissionReplies: [permissionReply] });
  const approval = (await switched.select('A'))[consumer](planPayload);
  eq(approvalCalls(switched).length, 1, `⑤ ${consumer} 等待原会话权限桥`);
  await switched.select('B');
  switched.stage('B', 'b-private');
  const before = switched.context('B');
  permissionReply.resolve(approvalReply(switched));
  await settle();
  eq(switched.sent.length, 0, `⑤ ${consumer} 等待审批时切 B：不向 A 或 B 发送跨会话续发`);
  await approval;
  switched.flush();
  eq(switched.modeCalls.at(-1), { id: 'A', mode: 'plan' }, `⑤ ${consumer} 中止续发仍回滚原 A 模式`);
  eq([switched.render().activeSession?.id, switched.render().message, switched.draft('B')],
    ['B', oldDraft('B'), oldDraft('B')], `⑤ ${consumer} 不覆盖 B 的详情和草稿`);
  eq(switched.context('B'), before, `⑤ ${consumer} 不清 B 的附件和文件`);
  eq(switched.approved(markStepId), false, `⑤ ${consumer} 未续发不标记审批完成`);

  const deniedReply = Promise.withResolvers();
  const denied = makeSendHarness({ plan: true, permissionReplies: [deniedReply] });
  const deniedApproval = (await denied.select('A'))[consumer](planPayload);
  (await denied.select('B')).setActionError('B 自己的错误');
  deniedReply.reject(new Error('A 计划权限失败'));
  await deniedApproval;
  eq([denied.render().actionError, denied.snapshot()?.retry, denied.sent.length], ['B 自己的错误', null, 0],
    `⑤ ${consumer} 迟到权限拒绝不覆盖 B 自己的错误、不安装重试或发送`);

  const reapproveReply = Promise.withResolvers();
  const rollbackReply = Promise.withResolvers();
  const failed = makeSendHarness({ plan: true, permissionReplies: [null, reapproveReply], rollbackReply });
  const firstApproval = (await failed.select('A'))[consumer](planPayload);
  await settle();
  eq(failed.sent.length, 1, `⑤ ${consumer} 首次权限已完成后才续发`);
  failed.sent[0].reject(new Error('计划续发失败'));
  await settle();
  eq(failed.modeCalls.at(-1), { id: 'A', mode: 'plan' }, `⑤ ${consumer} 续发拒绝后回滚 A`);
  eq([failed.render().actionError, failed.snapshot()?.retry], [null, undefined], `⑤ ${consumer} 回滚在途不发布提前重试`);
  rollbackReply.resolve(failed.fixtures.A);
  await firstApproval;
  const rolledBack = failed.render();
  eq([rolledBack.activeSession?.permissionMode, rolledBack.actionError, rolledBack.message, failed.approved(markStepId)],
    ['plan', '计划续发失败', oldDraft('A'), false], `⑤ ${consumer} 回滚后可见失败、留稿、不落成功标记`);
  const retryPlan = failed.snapshot()?.retry;
  ok(typeof retryPlan === 'function', `⑤ ${consumer} 回滚后允许重试整套审批`);
  retryPlan();
  await settle();
  eq([approvalCalls(failed).length, failed.sent.length], [2, 1], `⑤ ${consumer} 重试必须等再次批准，不能直跑发送`);
  reapproveReply.resolve(approvalReply(failed));
  await settle();
  eq(failed.sent.map(({ input }) => input), [failed.sent[0].input, failed.sent[0].input],
    `⑤ ${consumer} 再次批准完成后才重发原续发正文与注入`);
  failed.sent[1].resolve(guardedSession(failed));
  await settle();
  failed.flush();
  eq([failed.approved(markStepId), failed.render().message, failed.draft('A')], [true, oldDraft('A'), oldDraft('A')],
    `⑤ ${consumer} 重试成功只落批准标记，不消费用户草稿`);
}

console.log(`PERF TYPING R33 SELFTEST: ${checks} checks passed`);
