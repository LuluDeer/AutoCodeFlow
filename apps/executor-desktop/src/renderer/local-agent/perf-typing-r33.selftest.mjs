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
    throw new Error(`perf-typing-r33 selftest: 未注入依赖 ${spec}（${file}）`);
  });
  return mod.exports;
}

// ── 载入真 controller 模块（纯函数/常量，不执行 hook）───────────────────────
const textStub = (key, ...args) => (args.length ? `${key}(${args.join('|')})` : key);
const controllerPath = resolve(here, 'components', 'useLocalWorkbenchController.ts');
const controller = loadTsModule(controllerPath, {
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
});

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
  const fakeTimers = (() => {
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
  })();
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
  const source = readFileSync(controllerPath, 'utf8');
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

console.log(`PERF TYPING R33 SELFTEST: ${checks} checks passed`);
