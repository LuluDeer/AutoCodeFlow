/**
 * D13 对话消息队列自检：持久化容错 / 上限 / 会话隔离 / 转移判定 / 单飞出队 /
 * 失败保留重试 / 过期回包 + 面板可访问性与键盘（内存替身，真执行，不跑 tsc/vite/electron）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;

function loadTs(file, deps = {}) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React, esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`message-queue selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const tick = () => new Promise((done) => setImmediate(done));
let locale = 'zh';
const vm = loadTs(resolve(here, 'view-model.ts'), {
  './types': { RELAY_MODEL_ID: '__relay__' },
  './context-budget': loadTs(resolve(here, 'context-budget.ts')),
  './followup-texts': loadTs(resolve(here, 'followup-texts.ts'), {
    '../i18n': { getRendererLocale: () => locale },
  }),
});
const texts = loadTs(resolve(here, 'message-queue-texts.ts'), {
  '../i18n': { getRendererLocale: () => locale },
});
const q = loadTs(resolve(here, 'conversation', 'message-queue.ts'), {
  '../view-model': vm,
});

/** R79：真主进程 ack 带回 user 回显；测试替身按同一契约回显。 */
const userEcho = (message) => ({ seq: 1, stepId: 'user-echo', kind: 'user', summary: String(message).slice(0, 300), detail: message, timestamp: '2026-01-01T00:00:00.000Z' });

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, value); },
  };
}

// ① 持久化坏值回落 / 逐条消毒 / 上限 20 / 写盘失败不抛
{
  assert.deepEqual(q.parseMessageQueue('{bad json'), {}, '坏 JSON 回落空队列');
  assert.deepEqual(q.parseMessageQueue(null), {});
  assert.deepEqual(q.parseMessageQueue('[]'), {});
  const dirty = JSON.stringify({
    s1: [
      null,
      'x',
      { id: '1', text: '   ' },
      { id: '2', text: '  ok  ', createdAt: 'bad', injectedMessages: [' a ', '', 3] },
      { id: '2', text: 'duplicate' },
      { text: 'no-id' },
    ],
    s2: 'not-array',
    __proto__: [{ id: 'evil', text: 'evil' }],
  });
  const parsed = q.parseMessageQueue(dirty);
  assert.deepEqual(Object.keys(parsed), ['s1'], '只保留健康会话队列');
  assert.deepEqual(parsed.s1, [{ id: '2', text: 'ok', createdAt: 0, injectedMessages: ['a'] }]);
  const many = Array.from({ length: 30 }, (_, i) => ({ id: `i${i}`, text: `m${i}`, createdAt: i }));
  assert.equal(q.parseMessageQueue(JSON.stringify({ s1: many })).s1.length, q.MESSAGE_QUEUE_LIMIT);
  const storage = memoryStorage({ [q.MESSAGE_QUEUE_STORAGE_KEY]: 'not-json' });
  assert.deepEqual(q.loadMessageQueue(storage), {}, 'localStorage 坏值回落');
  const saved = q.enqueueMessage({}, 's1', ' round ', [' ctx '], { id: 'fixed', createdAt: 7 });
  assert.equal(saved.outcome, 'added');
  assert.equal(q.saveMessageQueue(saved.state, storage), true);
  assert.deepEqual(q.loadMessageQueue(storage), saved.state, 'save/load 往返一致');
  const throwing = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('quota'); },
  };
  assert.deepEqual(q.loadMessageQueue(throwing), {});
  assert.equal(q.saveMessageQueue(saved.state, throwing), false, '写盘失败只返回 false');
  assert.deepEqual(q.loadMessageQueue(null), {}, '无 storage 回落空队列');
}

// ② enqueue / dequeue / edit / remove / clear + 会话隔离 + 上限
{
  let state = {};
  assert.equal(q.enqueueMessage(state, 's1', '   ').outcome, 'empty', '空草稿不入队');
  const first = q.enqueueMessage(state, 's1', ' 第一句 ', ['ref'], { id: 'a', createdAt: 1 });
  assert.equal(first.outcome, 'added');
  assert.deepEqual(first.item, { id: 'a', text: '第一句', createdAt: 1, injectedMessages: ['ref'] });
  state = first.state;
  state = q.enqueueMessage(state, 's1', '第二句', undefined, { id: 'b', createdAt: 2 }).state;
  state = q.enqueueMessage(state, 's2', '别的会话', undefined, { id: 'c', createdAt: 3 }).state;
  assert.deepEqual(q.queueForSession(state, 's1').map((i) => i.text), ['第一句', '第二句']);
  assert.deepEqual(q.queueForSession(state, 's2').map((i) => i.id), ['c']);
  assert.deepEqual(q.queueForSession(state, null), []);
  assert.equal(q.editMessage(state, 's1', 'a', '  ').changed, false, '空文本不可编辑保存');
  assert.equal(q.editMessage(state, 's1', 'missing', 'x').changed, false);
  state = q.editMessage(state, 's1', 'a', '  改过  ').state;
  assert.equal(q.queueForSession(state, 's1')[0].text, '改过');
  assert.equal(q.queueForSession(state, 's1')[0].injectedMessages[0], 'ref', '编辑保留文件快照');
  const removed = q.dequeueMessage(state, 's1', 'a');
  assert.equal(removed.item.text, '改过');
  assert.deepEqual(q.queueForSession(removed.state, 's1').map((i) => i.id), ['b']);
  assert.equal(q.dequeueMessage(removed.state, 's1', 'a').item, null, '重复移除是 no-op');
  assert.equal(q.removeMessage(state, 's2', 'c').removed, true);
  assert.deepEqual(q.queueForSession(state, 's1').map((i) => i.id), ['a', 'b'], '删 s2 不动 s1');
  assert.equal(q.clearQueue(state, 's1').cleared, true);
  assert.deepEqual(q.queueForSession(q.clearQueue(state, 's1').state, 's2').map((i) => i.id), ['c']);
  let full = {};
  for (let i = 0; i < q.MESSAGE_QUEUE_LIMIT; i += 1) {
    full = q.enqueueMessage(full, 's1', `q${i}`, undefined, { id: `q${i}`, createdAt: i }).state;
  }
  const before = JSON.stringify(full);
  assert.equal(q.enqueueMessage(full, 's1', 'extra').outcome, 'full', '超限拒绝且不丢旧项');
  assert.equal(JSON.stringify(full), before, '入队函数不改输入');
}

// ②-2 重排纯函数：上/下移一格、边界不动、不改入参、找不到原样返回
{
  let state = {};
  for (const [id, text] of [['a', 'A'], ['b', 'B'], ['c', 'C']]) {
    state = q.enqueueMessage(state, 's1', text, undefined, { id, createdAt: 1 }).state;
  }
  state = q.enqueueMessage(state, 's2', 'other', undefined, { id: 'z', createdAt: 1 }).state;
  const snapshot = JSON.stringify(state);
  const idsOf = (s, sessionId = 's1') => q.queueForSession(s, sessionId).map((i) => i.id);
  const up = q.moveQueuedMessage(state, 's1', 'b', -1);
  assert.equal(up.moved, true);
  assert.deepEqual(idsOf(up.state), ['b', 'a', 'c'], '上移一格');
  assert.deepEqual(idsOf(up.state, 's2'), ['z'], '重排不影响其它会话');
  assert.equal(JSON.stringify(state), snapshot, '重排不改入参');
  assert.equal(q.moveQueuedMessage(state, 's1', 'a', -1).state, state, '首条上移原样返回');
  assert.equal(q.moveQueuedMessage(state, 's1', 'a', -1).moved, false);
  assert.equal(q.moveQueuedMessage(state, 's1', 'c', 1).state, state, '末条下移原样返回');
  assert.equal(q.moveQueuedMessage(state, 's1', 'missing', -1).state, state, '找不到原样返回');
  assert.equal(q.moveQueuedMessage(state, 's1', 'b', 0).state, state, 'delta=0 原样返回');
  assert.equal(q.moveQueuedMessage(state, 'missing-session', 'a', 1).state, state, '未知会话原样返回');
  const down = q.moveQueuedMessage(state, 's1', 'b', 1);
  assert.deepEqual(idsOf(down.state), ['a', 'c', 'b'], '下移一格');
  assert.deepEqual(idsOf(up.state), ['b', 'a', 'c'], '先前的返回 state 不被后续调用影响');
  let withCtx = q.enqueueMessage({}, 's1', 'ctx', ['ref'], { id: 'x', createdAt: 1 }).state;
  withCtx = q.enqueueMessage(withCtx, 's1', 'y', undefined, { id: 'y', createdAt: 2 }).state;
  const movedCtx = q.moveQueuedMessage(withCtx, 's1', 'y', -1).state;
  assert.equal(q.queueForSession(movedCtx, 's1')[0].id, 'y');
  assert.deepEqual(q.queueForSession(movedCtx, 's1')[1].injectedMessages, ['ref'], '重排保留文件快照');
}

// ③ 自动出队转移判据：只有「活跃 → succeeded」触发
{
  const fresh = q.resetQueueStatusWatch('s1');
  assert.equal(q.watchQueueStatus(fresh, { id: 's1', status: 'succeeded' }).shouldFlush, false, '加载/刷新后首次 succeeded 不 flush');
  assert.equal(q.watchQueueStatus(fresh, { id: 's1', status: 'running' }).shouldFlush, false);
  let w = q.watchQueueStatus(fresh, { id: 's1', status: 'running' }).watch;
  assert.equal(q.watchQueueStatus(w, { id: 's1', status: 'succeeded' }).shouldFlush, true);
  w = q.watchQueueStatus(w, { id: 's1', status: 'succeeded' }).watch;
  assert.equal(q.watchQueueStatus(w, { id: 's1', status: 'succeeded' }).shouldFlush, false, '连续 succeeded 不重复 flush');
  for (const active of ['running', 'waiting_approval', 'queued']) {
    const base = q.watchQueueStatus(q.resetQueueStatusWatch('s1'), { id: 's1', status: active }).watch;
    assert.equal(q.watchQueueStatus(base, { id: 's1', status: 'succeeded' }).shouldFlush, true, `${active} 算活跃`);
  }
  for (const terminal of ['failed', 'cancelled', 'idle']) {
    const base = q.watchQueueStatus(q.resetQueueStatusWatch('s1'), { id: 's1', status: 'running' }).watch;
    assert.equal(q.watchQueueStatus(base, { id: 's1', status: terminal }).shouldFlush, false);
    const next = q.watchQueueStatus(base, { id: 's1', status: terminal }).watch;
    assert.equal(q.watchQueueStatus(next, { id: 's1', status: 'succeeded' }).shouldFlush, false, `${terminal} 不自动续跑`);
  }
  const switched = q.resetQueueStatusWatch('s2');
  assert.equal(q.watchQueueStatus(switched, { id: 's2', status: 'succeeded' }).shouldFlush, false, '切会话不 flush');
  assert.equal(q.watchQueueStatus(q.resetQueueStatusWatch('s1'), { id: 's1', status: 'succeeded' }).shouldFlush, false, '切回来也不 flush');
}

// ④ 运行时：内存替身真跑（成功出队 / 失败保留重试 / 单飞 / 过期回包 / busy）
function makeRuntime({
  initialState = {},
  initialPausedState = {},
  sendMessage,
  responseStatus = 'running',
  now = () => 1000,
} = {}) {
  const calls = [];
  const sessions = [];
  const errors = [];
  let selected = 's1';
  let busy = false;
  let runtime = null;
  let idSeq = 0;
  const view = {
    notice: null, error: null, sendingId: null, cleared: 0, stateChange: 0,
    state: initialState, pausedState: null, pausedChanges: 0,
  };
  const deps = {
    initialState,
    initialPausedState,
    getSelectedSessionId: () => selected,
    isBusy: () => busy,
    sendMessage: sendMessage ?? (async (input) => {
      calls.push(input);
      // R79：真主进程 ack 会带回 appendUserStep 的 user 回显；默认替身按同一契约回显。
      return { id: input.id, status: responseStatus, steps: [{ seq: 1, stepId: 'user-echo', kind: 'user', summary: input.message.slice(0, 300), detail: input.message, timestamp: '2026-01-01T00:00:00.000Z' }], approvals: [] };
    }),
    onSession: (session) => { sessions.push(session); runtime.observeStatus(session); },
    onSendError: (message, retry) => { errors.push({ message, retry }); },
    onClearActionError: () => { view.cleared += 1; },
    onStateChange: (next) => { view.stateChange += 1; view.state = next; },
    onSendingChange: (itemId) => { view.sendingId = itemId; },
    onErrorChange: (message) => { view.error = message; },
    onNoticeChange: (notice) => { view.notice = notice; },
    onPausedChange: (next) => { view.pausedState = next; view.pausedChanges += 1; },
    formatFull: (limit) => `full:${limit}`,
    formatSendFailed: () => 'send failed',
    errorMessage: (error) => (error instanceof Error ? error.message : String(error)),
    now,
    makeId: () => `id-${++idSeq}`,
  };
  runtime = q.createMessageQueueRuntime(deps);
  return {
    runtime, calls, sessions, errors, view,
    setSelected(id) { selected = id; },
    setBusy(value) { busy = value; },
  };
}

// ④-1 真实转移才发、成功才出队、一条一轮
{
  const h = makeRuntime();
  h.runtime.enqueue('s1', ' q1 ');
  h.runtime.enqueue('s1', 'q2');
  h.runtime.observeStatus({ id: 's1', status: 'running' });
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  assert.equal(h.calls.length, 1, '一次转移只发一条');
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  assert.equal(h.calls.length, 1, '同一 succeeded 重复观测不重复发');
  assert.deepEqual(h.calls[0], { id: 's1', message: 'q1' }, '无快照时不带 injectedMessages');
  assert.equal(h.view.sendingId, 'id-1');
  await tick();
  assert.deepEqual(q.queueForSession(h.runtime.getState(), 's1').map((i) => i.text), ['q2']);
  assert.equal(h.sessions.length, 1, '成功走 merge/writeDetail 同一链路');
  assert.equal(h.view.sendingId, null);
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  assert.equal(h.calls.length, 2);
  await tick();
  assert.equal(q.queueForSession(h.runtime.getState(), 's1').length, 0);
}

// ④-2 加载 / 切会话不 flush；failed/cancelled 保留且可手动
{
  const persisted = { s1: [{ id: 'old', text: 'persisted', createdAt: 1 }] };
  const h = makeRuntime({ initialState: persisted });
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  assert.equal(h.calls.length, 0, 'reload 不自动 flush');
  h.runtime.resetForSession('s1');
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  assert.equal(h.calls.length, 0, '刷新/重选不自动 flush');
  h.runtime.observeStatus({ id: 's1', status: 'running' });
  h.runtime.observeStatus({ id: 's1', status: 'failed' });
  assert.equal(h.calls.length, 0);
  assert.equal(q.queueForSession(h.runtime.getState(), 's1').length, 1, 'failed 保留队列');
  h.runtime.sendNow('s1', 'old');
  assert.equal(h.calls.length, 1, '终态可手动发队首');
  await tick();
  assert.equal(q.queueForSession(h.runtime.getState(), 's1').length, 0);
  const h2 = makeRuntime({ initialState: persisted });
  h2.runtime.observeStatus({ id: 's1', status: 'running' });
  h2.runtime.observeStatus({ id: 's1', status: 'cancelled' });
  assert.equal(h2.calls.length, 0);
  assert.equal(q.queueForSession(h2.runtime.getState(), 's1').length, 1, 'cancelled 保留队列');
  h2.runtime.sendNow('s1', 'missing-id');
  assert.equal(h2.calls.length, 0, '非队首不可手动发送');
}

// ④-3 失败保留 + 错误 + 重试闭包真调用
{
  let first = true;
  const h = makeRuntime({
    sendMessage: async (input) => {
      h.calls.push(input);
      if (first) { first = false; throw new Error('boom'); }
      return { id: input.id, status: 'running', steps: [userEcho(input.message)], approvals: [] };
    },
  });
  h.runtime.enqueue('s1', 'retry-me', ['ctx']);
  h.runtime.observeStatus({ id: 's1', status: 'running' });
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  await tick();
  assert.equal(q.queueForSession(h.runtime.getState(), 's1').length, 1, '发送失败项保留');
  assert.equal(h.view.error, 'boom');
  assert.equal(h.errors.length, 1);
  assert.deepEqual(h.calls[0].injectedMessages, ['ctx'], '文件快照透传 sendMessage');
  assert.equal(typeof h.errors[0].retry, 'function');
  h.errors[0].retry();
  await tick();
  assert.equal(h.calls.length, 2, '重试真的再次调用 sendMessage');
  assert.equal(q.queueForSession(h.runtime.getState(), 's1').length, 0, '重试成功才出队');
  assert.equal(h.view.error, null, '重发前清错误');
}

// ④-4 单飞 + 结果返回 succeeded 时不连发
{
  let resolveSend = null;
  const h = makeRuntime({
    responseStatus: 'succeeded',
    sendMessage: (input) => {
      h.calls.push(input);
      return new Promise((done) => { resolveSend = done; });
    },
  });
  h.runtime.enqueue('s1', 'a');
  h.runtime.enqueue('s1', 'b');
  h.runtime.observeStatus({ id: 's1', status: 'running' });
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  assert.equal(h.calls.length, 1);
  assert.equal(h.runtime.isSending(), true);
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  h.runtime.sendNow('s1', q.queueForSession(h.runtime.getState(), 's1')[0].id);
  assert.equal(h.calls.length, 1, '在途时不得并发第二次');
  resolveSend({ id: 's1', status: 'succeeded', steps: [userEcho('a')], approvals: [] });
  await tick();
  assert.equal(h.calls.length, 1, '回包 succeeded 不连发下一条');
  assert.deepEqual(q.queueForSession(h.runtime.getState(), 's1').map((i) => i.text), ['b']);
}

// ④-5 会话切换 / 取消丢弃过期回包，不能把 A 队列发到 B
{
  let resolveA = null;
  const h = makeRuntime({
    sendMessage: (input) => {
      h.calls.push(input);
      if (input.id === 's1') return new Promise((done) => { resolveA = done; });
      return Promise.resolve({ id: input.id, status: 'running', steps: [userEcho(input.message)], approvals: [] });
    },
  });
  h.runtime.enqueue('s1', 'A 的消息');
  h.runtime.resetForSession('s1');
  h.runtime.observeStatus({ id: 's1', status: 'running' });
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  assert.equal(h.calls.length, 1);
  h.setSelected('s2');
  h.runtime.resetForSession('s2');
  resolveA({ id: 's1', status: 'running', steps: [userEcho("A 的消息")], approvals: [] });
  await tick();
  assert.equal(h.sessions.length, 0, 'A 的过期回包不得写 detail');
  assert.equal(q.queueForSession(h.runtime.getState(), 's1').length, 1, 'A 的过期回包不得出队');
  h.runtime.enqueue('s2', 'B 的消息');
  h.runtime.observeStatus({ id: 's2', status: 'running' });
  h.runtime.observeStatus({ id: 's2', status: 'succeeded' });
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].id, 's2', '只能发当前会话队列');
  await tick();
  assert.equal(q.queueForSession(h.runtime.getState(), 's1').length, 1, 'B 的出队不动 A');
}

// ④-6 busy 期间挂起，释放后再发；上限提示
{
  const h = makeRuntime();
  h.runtime.enqueue('s1', 'deferred');
  h.setBusy(true);
  h.runtime.observeStatus({ id: 's1', status: 'running' });
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  assert.equal(h.calls.length, 0, 'busy 中不并发');
  h.setBusy(false);
  h.runtime.drainPending();
  assert.equal(h.calls.length, 1, 'busy 释放后 drain');
  const full = makeRuntime();
  for (let i = 0; i < q.MESSAGE_QUEUE_LIMIT; i += 1) full.runtime.enqueue('s1', `m${i}`);
  assert.equal(full.runtime.enqueue('s1', 'extra'), 'full');
  assert.equal(full.view.notice, 'full:20', '超限有可见提示');
  assert.equal(q.queueForSession(full.runtime.getState(), 's1').length, 20);
  full.runtime.clear('s1');
  assert.equal(full.view.notice, null, '清空后提示消失');
}

// ④-7 运行时重排：move 触发持久化回调；发送中 / busy 禁止重排
{
  const h = makeRuntime();
  h.runtime.enqueue('s1', 'a');
  h.runtime.enqueue('s1', 'b');
  h.runtime.enqueue('s1', 'c');
  const ids = () => q.queueForSession(h.runtime.getState(), 's1').map((i) => i.id);
  const [a, b, c] = ids();
  const changesBefore = h.view.stateChange;
  assert.equal(h.runtime.move('s1', c, -1), true);
  assert.deepEqual(ids(), [a, c, b], 'runtime.move 上移一格');
  assert.ok(h.view.stateChange > changesBefore, '重排经 onStateChange 触发持久化写盘');
  const storage = memoryStorage();
  assert.equal(q.saveMessageQueue(h.view.state, storage), true);
  assert.deepEqual(q.queueForSession(q.loadMessageQueue(storage), 's1').map((i) => i.id), [a, c, b], '重排可持久化往返');
  assert.equal(h.runtime.move('s1', a, -1), false, '队首上移 no-op');
  assert.equal(h.runtime.move('s1', b, 1), false, '队尾下移 no-op');
  assert.equal(h.runtime.move('s1', 'missing', 1), false);
  assert.deepEqual(ids(), [a, c, b]);

  let resolveSend = null;
  const h2 = makeRuntime({
    sendMessage: (input) => {
      h2.calls.push(input);
      return new Promise((done) => { resolveSend = done; });
    },
  });
  h2.runtime.enqueue('s1', 'first');
  h2.runtime.enqueue('s1', 'second');
  h2.runtime.enqueue('s1', 'third');
  const [firstId, secondId] = q.queueForSession(h2.runtime.getState(), 's1').map((i) => i.id);
  h2.runtime.sendNow('s1', firstId);
  assert.equal(h2.runtime.isSending(), true);
  assert.equal(h2.runtime.move('s1', secondId, -1), false, '发送中不可重排');
  resolveSend({ id: 's1', status: 'running', steps: [userEcho("first")], approvals: [] });
  await tick();
  h2.setBusy(true);
  assert.equal(h2.runtime.move('s1', q.queueForSession(h2.runtime.getState(), 's1')[0].id, 1), false, 'busy 时不可重排');
  h2.setBusy(false);
  assert.equal(h2.runtime.move('s1', q.queueForSession(h2.runtime.getState(), 's1')[0].id, 1), true, 'busy 释放后可重排');
}

// ④-8 暂停标志持久化：坏值回落 / 逐项消毒 / 往返
{
  assert.deepEqual(q.parseMessageQueuePaused('{bad'), {});
  assert.deepEqual(q.parseMessageQueuePaused(null), {});
  assert.deepEqual(q.parseMessageQueuePaused('[]'), {});
  assert.deepEqual(q.parseMessageQueuePaused('true'), {});
  assert.deepEqual(
    q.parseMessageQueuePaused('{"s1":true,"s2":false,"s3":"yes","__proto__":true,"constructor":true}'),
    { s1: true },
    '只保留 true 项并跳过危险键',
  );
  const storage = memoryStorage();
  const paused = { s1: true };
  assert.equal(q.saveMessageQueuePaused(paused, storage), true);
  assert.deepEqual(q.loadMessageQueuePaused(storage), paused, '暂停标志 save/load 往返一致');
  assert.ok(storage.map.has(q.MESSAGE_QUEUE_PAUSED_STORAGE_KEY), '暂停标志走独立 localStorage 键');
  const badStorage = memoryStorage({ [q.MESSAGE_QUEUE_PAUSED_STORAGE_KEY]: '{oops' });
  assert.deepEqual(q.loadMessageQueuePaused(badStorage), {}, 'localStorage 坏值回落未暂停');
  assert.deepEqual(q.loadMessageQueuePaused(null), {});
  const throwing = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('quota'); },
  };
  assert.deepEqual(q.loadMessageQueuePaused(throwing), {});
  assert.equal(q.saveMessageQueuePaused(paused, throwing), false, '暂停写盘失败只返回 false');
  assert.equal(q.isSessionPaused(paused, 's1'), true);
  assert.equal(q.isSessionPaused(paused, 's2'), false);
  assert.equal(q.isSessionPaused(paused, null), false);
}

// ④-9 暂停：活跃→succeeded 不自动发；恢复发队首；重复恢复不双发
{
  const h = makeRuntime();
  h.runtime.enqueue('s1', 'p1');
  h.runtime.enqueue('s1', 'p2');
  assert.equal(h.runtime.setPaused('s1', true), true);
  assert.equal(h.runtime.isPaused('s1'), true);
  assert.equal(h.runtime.isPaused('s2'), false, '暂停按会话隔离');
  assert.deepEqual(h.view.pausedState, { s1: true }, '暂停变化通过 onPausedChange 触发持久化');
  const storage = memoryStorage();
  q.saveMessageQueuePaused(h.view.pausedState, storage);
  assert.equal(q.isSessionPaused(q.loadMessageQueuePaused(storage), 's1'), true, '暂停标志可持久化往返');
  h.runtime.observeStatus({ id: 's1', status: 'running' });
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  assert.equal(h.calls.length, 0, '暂停时 succeeded 不自动发');
  h.runtime.drainPending();
  assert.equal(h.calls.length, 0, '暂停时 drainPending 也不发');
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  assert.equal(h.calls.length, 0, '暂停时重复观测仍不发');

  assert.equal(h.runtime.setPaused('s1', false), true);
  assert.equal(h.calls.length, 1, '恢复后立即发队首');
  assert.equal(h.calls[0].message, 'p1');
  assert.equal(h.runtime.isPaused('s1'), false);
  h.runtime.setPaused('s1', false);
  h.runtime.drainPending();
  assert.equal(h.calls.length, 1, '重复恢复 / drain 不双发');
  await tick();
  assert.deepEqual(q.queueForSession(h.runtime.getState(), 's1').map((i) => i.text), ['p2']);
  assert.equal(h.calls.length, 1, '恢复后只发一条，不连发');
  h.runtime.setPaused('s1', false);
  assert.equal(h.calls.length, 1, '发送成功后重复恢复仍不双发');
  h.runtime.observeStatus({ id: 's1', status: 'running' });
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  assert.equal(h.calls.length, 2, '恢复后新的活跃→succeeded 继续自动发');
  await tick();
  assert.equal(q.queueForSession(h.runtime.getState(), 's1').length, 0);
}

// ④-10 恢复时按「已 succeeded 且队列非空」重新评估（首次观测也适用）
{
  const persisted = { s1: [{ id: 'loaded', text: 'loaded msg', createdAt: 1 }] };
  const h = makeRuntime({ initialState: persisted, initialPausedState: { s1: true } });
  assert.equal(h.runtime.isPaused('s1'), true, '初始暂停标志生效');
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  assert.equal(h.calls.length, 0, '首次观测 succeeded 不 flush');
  h.runtime.setPaused('s1', false);
  assert.equal(h.calls.length, 1, '恢复时按已 succeeded + 队列非空重新评估发队首');
  assert.equal(h.calls[0].message, 'loaded msg');
  await tick();
  assert.equal(q.queueForSession(h.runtime.getState(), 's1').length, 0);

  const h2 = makeRuntime({ initialState: persisted, initialPausedState: { s1: true } });
  h2.runtime.observeStatus({ id: 's1', status: 'failed' });
  h2.runtime.setPaused('s1', false);
  assert.equal(h2.calls.length, 0, 'failed 会话恢复不自动发');
  h2.runtime.observeStatus({ id: 's1', status: 'running' });
  h2.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  assert.equal(h2.calls.length, 1, '恢复后新的活跃→succeeded 正常自动发');
  await tick();
}

// ④-11 暂停时手动「立即发送」仍可用；发送中不允许暂停切换
{
  const h = makeRuntime();
  h.runtime.enqueue('s1', 'm1');
  h.runtime.enqueue('s1', 'm2');
  h.runtime.setPaused('s1', true);
  h.runtime.observeStatus({ id: 's1', status: 'running' });
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  assert.equal(h.calls.length, 0);
  const head = q.queueForSession(h.runtime.getState(), 's1')[0];
  h.runtime.sendNow('s1', head.id);
  assert.equal(h.calls.length, 1, '暂停不阻止手动立即发送');
  await tick();
  assert.deepEqual(q.queueForSession(h.runtime.getState(), 's1').map((i) => i.text), ['m2'], '手动发送成功出队');
  assert.equal(h.calls.length, 1, '暂停时手动发送后不自动续发');
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  assert.equal(h.calls.length, 1, '仍暂停：活跃→succeeded 也不自动发');
  h.runtime.setPaused('s1', false);
  assert.equal(h.calls.length, 2, '恢复后把待续跑发出去');
  assert.equal(h.calls[1].message, 'm2');
  await tick();
  assert.equal(q.queueForSession(h.runtime.getState(), 's1').length, 0);
}

{
  let resolveSend = null;
  const h = makeRuntime({
    sendMessage: (input) => {
      h.calls.push(input);
      return new Promise((done) => { resolveSend = done; });
    },
  });
  h.runtime.enqueue('s1', 'f1');
  h.runtime.enqueue('s1', 'f2');
  h.runtime.observeStatus({ id: 's1', status: 'running' });
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  assert.equal(h.calls.length, 1);
  assert.equal(h.runtime.setPaused('s1', true), false, '发送中不允许暂停切换');
  assert.equal(h.runtime.isPaused('s1'), false, '在途期间暂停标志不变');
  resolveSend({ id: 's1', status: 'running', steps: [userEcho("f1")], approvals: [] });
  await tick();
  assert.equal(h.runtime.setPaused('s1', true), true, '在途结束后可暂停');
  h.runtime.observeStatus({ id: 's1', status: 'running' });
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  assert.equal(h.calls.length, 1, '暂停后 succeeded 不自动发下一条');
  assert.equal(h.runtime.setPaused('s1', false), true);
  assert.equal(h.calls.length, 2, '恢复后发下一条');
  assert.equal(h.calls[1].message, 'f2');
  await tick();
}

// ④-12 切会话重置：暂停按会话隔离；切换清掉待续跑，不跨会话泄漏
{
  const h = makeRuntime();
  h.runtime.enqueue('s1', 'a1');
  h.runtime.enqueue('s2', 'b1');
  h.runtime.setPaused('s1', true);
  h.runtime.observeStatus({ id: 's1', status: 'running' });
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  assert.equal(h.calls.length, 0, 's1 暂停不自动发');
  h.setSelected('s2');
  h.runtime.resetForSession('s2');
  h.runtime.observeStatus({ id: 's2', status: 'running' });
  h.runtime.observeStatus({ id: 's2', status: 'succeeded' });
  assert.equal(h.calls.length, 1, 's2 未暂停，切换后正常自动发');
  assert.equal(h.calls[0].id, 's2');
  await tick();
  h.setSelected('s1');
  h.runtime.resetForSession('s1');
  assert.equal(h.runtime.isPaused('s1'), true, '暂停标志按会话保留，不因切换丢失');
  assert.equal(h.runtime.isPaused('s2'), false);
  assert.equal(h.runtime.setPaused('s1', false), true);
  assert.equal(h.calls.length, 1, '切会话已清掉待续跑：恢复也不补发旧待续跑');
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  assert.equal(h.calls.length, 1, '切回后首次观测 succeeded 不自动发');
  h.runtime.observeStatus({ id: 's1', status: 'running' });
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  assert.equal(h.calls.length, 2, '切回并恢复后新的转移正常自动续跑');
  await tick();
  assert.equal(q.queueForSession(h.runtime.getState(), 's1').length, 0);
}

// ④-13 R79：ack 无回显 → 待确认留队禁重发；回显后确认出队；超时放回普通队列
{
  const calls = [];
  const h = makeRuntime({ sendMessage: async (input) => { calls.push(input); return { id: input.id, status: 'running', steps: [], approvals: [] }; } });
  h.runtime.enqueue('s1', 'q1'); h.runtime.enqueue('s1', 'q2');
  h.runtime.observeStatus({ id: 's1', status: 'running' }); h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  await tick();
  assert.equal(calls.length, 1, '发出一次');
  assert.deepEqual(q.queueForSession(h.runtime.getState(), 's1').map((i) => i.text), ['q1', 'q2'], '无回显不确认出队');
  assert.deepEqual(h.runtime.getAwaitingConfirmIds('s1'), ['id-1'], '待确认集合 = 已送达未确认项');
  h.runtime.sendNow('s1', 'id-1'); h.runtime.observeStatus({ id: 's1', status: 'succeeded' }); await tick();
  assert.equal(calls.length, 1, '待确认项不被重复发送（自动/手动都拦）');
  h.runtime.observeStatus({ id: 's1', status: 'succeeded', steps: [{ kind: 'user', detail: 'q1', summary: 'q1' }] });
  assert.deepEqual(q.queueForSession(h.runtime.getState(), 's1').map((i) => i.text), ['q2'], '回显后确认出队');
  assert.deepEqual(h.runtime.getAwaitingConfirmIds('s1'), [], '确认后待确认清空');
}
{
  let nowMs = 1000;
  const calls = [];
  const h = makeRuntime({ now: () => nowMs, sendMessage: async (input) => { calls.push(input); return { id: input.id, status: 'running', steps: [], approvals: [] }; } });
  h.runtime.enqueue('s1', 'q1');
  h.runtime.observeStatus({ id: 's1', status: 'running' }); h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  await tick();
  assert.deepEqual(h.runtime.getAwaitingConfirmIds('s1'), ['id-1'], '先进入待确认');
  nowMs += 121_000; h.runtime.sendNow('s1', 'id-1'); await tick();
  assert.equal(calls.length, 2, '超时后允许再发（不永久钉死）');
}

// ⑤ 文案 zh/en 成对
{
  const zhKeys = Object.keys(texts.MESSAGE_QUEUE_TEXTS_ZH).sort();
  assert.deepEqual(Object.keys(texts.MESSAGE_QUEUE_TEXTS_EN).sort(), zhKeys, 'zh/en 键成对');
  assert.equal(texts.messageQueueT('messageQueue.count', 3), '排队 3 条');
  assert.equal(texts.messageQueueT('messageQueue.full', 20).includes('20'), true);
  locale = 'en';
  assert.equal(texts.messageQueueT('messageQueue.count', 3), '3 queued');
  assert.equal(texts.messageQueueT('messageQueue.sendNow'), 'Send now');
  locale = 'zh';
}

// ⑥ 面板真渲染：testid / aria / 键盘 / 纯本地操作
{
  const React = (await import('react')).default;
  let states = [];
  const refs = {};
  let hookIndex = 0;
  const reactStub = {
    ...React,
    __esModule: true,
    default: React,
    useState: (init) => {
      const i = hookIndex++;
      if (!(i in states)) states[i] = typeof init === 'function' ? init() : init;
      return [states[i], (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; }];
    },
    useRef: (init) => {
      const i = hookIndex++;
      if (!(i in refs)) refs[i] = { current: init };
      return refs[i];
    },
  };
  const { MessageQueuePanel } = loadTs(resolve(here, 'components', 'MessageQueuePanel.tsx'), {
    react: reactStub,
    '../message-queue-texts': texts,
  });
  const byId = (tree, id) => walk(tree).filter((node) => node.props?.['data-testid'] === id);
  const render = (props) => { states = []; hookIndex = 0; return MessageQueuePanel(props); };
  const rerender = (nextProps = props) => { hookIndex = 0; return MessageQueuePanel(nextProps); };
  const items = [
    { id: 'a', text: '第一条', createdAt: 1 },
    { id: 'b', text: '第二条', createdAt: 2, injectedMessages: ['ctx'] },
  ];
  const calls = [];
  const props = {
    items,
    active: true,
    onEdit: (...args) => calls.push(['edit', ...args]),
    onRemove: (...args) => calls.push(['remove', ...args]),
    onClear: () => calls.push(['clear']),
    onSend: (...args) => calls.push(['send', ...args]),
  };
  assert.equal(render({ ...props, items: [] }), null, '空队列不渲染任何 DOM');
  let tree = render(props);
  assert.equal(byId(tree, 'wb-message-queue').length, 1);
  assert.equal(byId(tree, 'wb-message-queue')[0].props.role, 'region');
  assert.ok(byId(tree, 'wb-message-queue')[0].props['aria-label']);
  assert.equal(byId(tree, 'wb-queue-count').length, 1);
  assert.deepEqual(byId(tree, 'wb-queue-item').map((n) => n.props['data-item-id']), ['a', 'b']);
  assert.equal(byId(tree, 'wb-queue-send')[0].props.type, 'button');
  assert.equal(byId(tree, 'wb-queue-send')[1].props.disabled, true, '非队首不可立即发送');
  assert.ok(byId(tree, 'wb-queue-remove').every((n) => n.props['aria-label']));
  assert.equal(byId(tree, 'wb-queue-injected').length, 1, '文件快照可见');
  byId(tree, 'wb-queue-send')[0].props.onClick();
  byId(tree, 'wb-queue-remove')[1].props.onClick();
  byId(tree, 'wb-queue-clear')[0].props.onClick();
  assert.deepEqual(calls, [['send', 'a'], ['remove', 'b']], '清空需要确认');
  tree = rerender();
  byId(tree, 'wb-queue-clear-confirm')[0].props.onClick();
  assert.deepEqual(calls, [['send', 'a'], ['remove', 'b'], ['clear']], '编辑/删除/清空为纯本地回调');

  calls.length = 0;
  tree = render(props);
  byId(tree, 'wb-queue-edit')[0].props.onClick();
  tree = rerender();
  const input = byId(tree, 'wb-queue-edit-input')[0];
  assert.ok(input, '编辑内联 textarea');
  assert.ok(input.props['aria-label']);
  input.props.onChange({ target: { value: '  新文本  ' } });
  tree = rerender();
  assert.equal(byId(tree, 'wb-queue-edit-save')[0].props.disabled, false);
  byId(tree, 'wb-queue-edit-save')[0].props.onClick();
  assert.deepEqual(calls, [['edit', 'a', '新文本']], '保存 trim 后文本');
  assert.equal(byId(rerender(), 'wb-queue-edit-input').length, 0, '保存后退出编辑');

  const keyEvt = (key, extra = {}) => ({ key, preventDefault() {}, stopPropagation() {}, ...extra });
  calls.length = 0;
  tree = render(props);
  byId(tree, 'wb-queue-edit')[0].props.onClick();
  tree = rerender();
  byId(tree, 'wb-queue-edit-input')[0].props.onKeyDown(keyEvt('Enter', { ctrlKey: false, metaKey: false }));
  assert.equal(calls.length, 0, '普通 Enter 不保存');
  byId(tree, 'wb-queue-edit-input')[0].props.onKeyDown(keyEvt('Escape'));
  assert.equal(byId(rerender(), 'wb-queue-edit-input').length, 0, 'Esc 取消且不提交');
  assert.equal(calls.length, 0);
  tree = render(props);
  byId(tree, 'wb-queue-edit')[0].props.onClick();
  tree = rerender();
  byId(tree, 'wb-queue-edit-input')[0].props.onKeyDown(keyEvt('Enter', { ctrlKey: true, metaKey: false }));
  assert.deepEqual(calls, [['edit', 'a', '第一条']], 'Ctrl+Enter 保存');
  calls.length = 0;
  tree = render(props);
  byId(tree, 'wb-queue-edit')[0].props.onClick();
  tree = rerender();
  byId(tree, 'wb-queue-edit-input')[0].props.onKeyDown(keyEvt('Enter', { ctrlKey: false, metaKey: true }));
  assert.deepEqual(calls, [['edit', 'a', '第一条']], 'Cmd+Enter 保存');
  tree = render(props);
  byId(tree, 'wb-queue-edit')[0].props.onClick();
  tree = rerender();
  byId(tree, 'wb-queue-edit-input')[0].props.onChange({ target: { value: '   ' } });
  tree = rerender();
  assert.equal(byId(tree, 'wb-queue-edit-save')[0].props.disabled, true, '空文本不可保存');
  byId(tree, 'wb-queue-edit-save')[0].props.onClick();
  assert.equal(calls.length, 1, '空文本点击保存无效');
  tree = render({ ...props, error: 'boom', notice: 'full:20' });
  assert.equal(byId(tree, 'wb-queue-error')[0].props.role, 'alert');
  assert.equal(byId(tree, 'wb-queue-notice')[0].props.role, 'status');
  assert.equal(byId(tree, 'wb-queue-retry').length, 1);

  // 重排 / 暂停控件
  const panelCalls = [];
  const props2 = {
    ...props,
    paused: false,
    onMove: (...args) => panelCalls.push(['move', ...args]),
    onTogglePause: () => panelCalls.push(['toggle']),
  };
  tree = render(props2);
  const ups = byId(tree, 'wb-queue-up');
  const downs = byId(tree, 'wb-queue-down');
  assert.equal(ups.length, 2);
  assert.equal(downs.length, 2);
  assert.equal(ups[0].props.disabled, true, '首条上移禁用');
  assert.equal(downs[1].props.disabled, true, '末条下移禁用');
  assert.equal(ups[1].props.disabled, false);
  assert.equal(downs[0].props.disabled, false);
  assert.ok(String(ups[1].props['aria-label']).includes('2') && String(ups[1].props['aria-label']).includes('第二条'), '上移 aria 带序号和文本');
  assert.ok(String(downs[0].props['aria-label']).includes('1') && String(downs[0].props['aria-label']).includes('第一条'), '下移 aria 带序号和文本');
  ups[1].props.onClick();
  downs[0].props.onClick();
  assert.deepEqual(panelCalls, [['move', 'b', -1], ['move', 'a', 1]], '上/下移回调 delta 正确');
  const pauseBtn = byId(tree, 'wb-queue-pause-toggle');
  assert.equal(pauseBtn.length, 1);
  assert.equal(pauseBtn[0].props['aria-pressed'], false);
  assert.equal(pauseBtn[0].props.disabled, false);
  pauseBtn[0].props.onClick();
  assert.deepEqual(panelCalls[2], ['toggle'], '暂停切换回调');
  const activeHint = byId(tree, 'wb-queue-mode-hint')[0].props.children;
  assert.equal(byId(tree, 'wb-queue-paused-hint').length, 0, '未暂停无暂停提示');

  tree = render({ ...props2, paused: true });
  assert.equal(byId(tree, 'wb-queue-pause-toggle')[0].props['aria-pressed'], true, '暂停态 aria-pressed=true');
  assert.notEqual(byId(tree, 'wb-queue-pause-toggle')[0].props.children, pauseBtn[0].props.children, '暂停/恢复文案切换');
  assert.equal(byId(tree, 'wb-queue-mode-hint')[0].props.children, texts.messageQueueT('messageQueue.pausedModeHint'), 'mode hint 反映暂停态');
  assert.notEqual(byId(tree, 'wb-queue-mode-hint')[0].props.children, activeHint);
  assert.equal(byId(tree, 'wb-queue-paused-hint').length, 1, '暂停态有可见提示');
  assert.equal(byId(tree, 'wb-queue-paused-hint')[0].props.role, 'status');

  panelCalls.length = 0;
  tree = render(props2);
  byId(tree, 'wb-queue-edit')[0].props.onClick();
  assert.deepEqual(panelCalls, [['toggle']], '开始编辑先同步暂停自动发送，防止误发旧文本');
  tree = rerender({ ...props2, paused: true });
  assert.equal(byId(tree, 'wb-queue-pause-toggle')[0].props.disabled, true);
  assert.equal(byId(tree, 'wb-queue-clear')[0].props.disabled, true);
  assert.equal(byId(tree, 'wb-queue-edit')[0].props.disabled, true, '不丢弃当前编辑草稿切换其他项');
  const editor = byId(tree, 'wb-queue-edit-input')[0];
  editor.props.onKeyDown({ key: 'Enter', ctrlKey: true, nativeEvent: { isComposing: true } });
  editor.props.onKeyDown({ key: 'Escape', nativeEvent: { keyCode: 229 } });
  assert.equal(byId(rerender(props2), 'wb-queue-edit-input').length, 1, '输入法选词不保存或退出');
  editor.props.onKeyDown(keyEvt('Escape'));
  tree = render({ ...props2, paused: true });
  byId(tree, 'wb-queue-edit')[1].props.onClick();
  byId(rerender(props2), 'wb-queue-edit-cancel')[0].props.onClick();
  assert.deepEqual(panelCalls, [['toggle']], '已暂停不再切换，离开编辑不自动恢复');

  tree = render({ ...props2, sendingId: 'a' });
  assert.ok(['wb-queue-clear', 'wb-queue-remove', 'wb-queue-edit'].every((id) =>
    byId(tree, id).every(n => n.props.disabled)), '发送时不允许覆写、移除或清空');
  assert.ok(byId(tree, 'wb-queue-up').every((n) => n.props.disabled), '发送中禁用上移');
  assert.ok(byId(tree, 'wb-queue-down').every((n) => n.props.disabled), '发送中禁用下移');
  assert.equal(byId(tree, 'wb-queue-pause-toggle')[0].props.disabled, true, '发送中禁用暂停切换');
  tree = render({ ...props2, busy: true });
  assert.ok(byId(tree, 'wb-queue-up').every((n) => n.props.disabled), 'busy 禁用上移');
  assert.ok(byId(tree, 'wb-queue-down').every((n) => n.props.disabled), 'busy 禁用下移');

  // ⑥-2 R30：退出编辑后延迟聚焦回对应「编辑」按钮；保存失败保留编辑态
  {
    const prevRaf = globalThis.requestAnimationFrame;
    const frames = [];
    globalThis.requestAnimationFrame = (cb) => { frames.push(cb); return frames.length; };
    const flushFrames = () => { for (const frame of frames.splice(0)) frame(); };
    const attachEditRefs = (tree, focused) => {
      byId(tree, 'wb-queue-edit').forEach((node, index) => {
        if (typeof node.props.ref === 'function') node.props.ref({ focus() { focused.push(items[index].id); } });
      });
    };
    try {
      const focused = [];
      let tree = render(props);
      byId(tree, 'wb-queue-edit')[1].props.onClick();
      tree = rerender();
      assert.equal(byId(tree, 'wb-queue-edit-input').length, 1, '第二项进入编辑态');
      byId(tree, 'wb-queue-edit-input')[0].props.onKeyDown(keyEvt('Escape'));
      tree = rerender();
      assert.equal(byId(tree, 'wb-queue-edit-input').length, 0, 'Esc 退出编辑');
      attachEditRefs(tree, focused);
      assert.equal(frames.length, 1, 'Esc 退出后调度一次延迟聚焦');
      flushFrames();
      assert.deepEqual(focused, ['b'], 'Esc 取消后焦点回到对应项「编辑」按钮（不是第一项）');

      // Ctrl+Enter 保存成功 → 同项「编辑」按钮
      focused.length = 0;
      tree = render(props);
      byId(tree, 'wb-queue-edit')[0].props.onClick();
      tree = rerender();
      byId(tree, 'wb-queue-edit-input')[0].props.onKeyDown(keyEvt('Enter', { ctrlKey: true, metaKey: false }));
      tree = rerender();
      assert.equal(byId(tree, 'wb-queue-edit-input').length, 0, 'Ctrl+Enter 保存后退出编辑');
      attachEditRefs(tree, focused);
      assert.equal(frames.length, 1, '保存成功调度一次延迟聚焦');
      flushFrames();
      assert.deepEqual(focused, ['a'], 'Ctrl+Enter 保存后焦点回到对应「编辑」按钮');

      // 保存失败（onEdit 返回 false）：保留编辑态、不调度回焦
      const failFalse = { ...props, onEdit: () => false };
      tree = render(failFalse);
      byId(tree, 'wb-queue-edit')[0].props.onClick();
      tree = rerender(failFalse);
      byId(tree, 'wb-queue-edit-input')[0].props.onChange({ target: { value: '改后文本' } });
      tree = rerender(failFalse);
      byId(tree, 'wb-queue-edit-input')[0].props.onKeyDown(keyEvt('Enter', { ctrlKey: true, metaKey: false }));
      tree = rerender(failFalse);
      assert.equal(byId(tree, 'wb-queue-edit-input').length, 1, 'onEdit 返回 false 保留编辑态');
      assert.equal(frames.length, 0, '保存失败不调度回焦');

      // 保存失败（onEdit 抛错）：保留编辑态
      const failThrow = { ...props, onEdit: () => { throw new Error('disk full'); } };
      tree = render(failThrow);
      byId(tree, 'wb-queue-edit')[0].props.onClick();
      tree = rerender(failThrow);
      byId(tree, 'wb-queue-edit-input')[0].props.onKeyDown(keyEvt('Enter', { ctrlKey: false, metaKey: true }));
      tree = rerender(failThrow);
      assert.equal(byId(tree, 'wb-queue-edit-input').length, 1, 'onEdit 抛错保留编辑态');
      assert.equal(frames.length, 0, '抛错失败不调度回焦');

      // 空文本（校验失败）：保留编辑态
      tree = render(props);
      byId(tree, 'wb-queue-edit')[0].props.onClick();
      tree = rerender();
      byId(tree, 'wb-queue-edit-input')[0].props.onChange({ target: { value: '   ' } });
      tree = rerender();
      byId(tree, 'wb-queue-edit-input')[0].props.onKeyDown(keyEvt('Enter', { ctrlKey: true, metaKey: false }));
      tree = rerender();
      assert.equal(byId(tree, 'wb-queue-edit-input').length, 1, '空文本保存失败保留编辑态');
      assert.equal(frames.length, 0, '空文本保存失败不调度回焦');
    } finally {
      if (prevRaf === undefined) delete globalThis.requestAnimationFrame;
      else globalThis.requestAnimationFrame = prevRaf;
    }
  }
}

// ⑦ 组件 / 控制器接线（源码级；真交互由上面运行时与面板自检覆盖）
{
  const paneSrc = readFileSync(resolve(here, 'components', 'ConversationPane.tsx'), 'utf8');
  assert.ok(paneSrc.includes('<MessageQueuePanel'), 'ConversationPane 挂载队列面板');
  assert.ok(paneSrc.includes('messageQueue && messageQueue.items.length > 0'), '空队列不渲染');
  assert.ok(paneSrc.includes('data-testid="wb-queue-composer-hint"'), '活跃态 composer 提示');
  const controllerSrc = readFileSync(resolve(here, 'components', 'useLocalWorkbenchController.ts'), 'utf8');
  assert.ok(controllerSrc.includes('queueRuntimeRef.current?.observeStatus(session)'), 'writeDetail 必须观察状态转移');
  assert.ok(controllerSrc.includes('queueRuntimeRef.current?.resetForSession(id)'), '切会话/取消重置基线');
  const sendBlock = controllerSrc.slice(
    controllerSrc.indexOf('async function send('),
    controllerSrc.indexOf('async function cancel('),
  );
  assert.ok(sendBlock.includes('isActiveStatus(activeSession.status)'), '活跃态 send 走入队判据');
  assert.ok(sendBlock.includes('.enqueue('), '活跃态 send 入队而非直接 sendMessage');
  assert.ok(sendBlock.includes("fileCtx.clearSelection()"), '入队后清空文件选择');
  const pageSrc = readFileSync(resolve(here, '..', 'pages', 'LocalWorkbench.tsx'), 'utf8');
  assert.ok(pageSrc.includes('messageQueue: c.messageQueue'), '组合层把队列传给两种对话 surface');
  assert.ok(controllerSrc.includes('loadMessageQueuePaused'), 'controller 读取持久化暂停标志');
  assert.ok(controllerSrc.includes('saveMessageQueuePaused'), 'controller 写回暂停标志');
  assert.ok(controllerSrc.includes('initialPausedState: queuePausedState'), 'runtime 注入暂停初始状态');
  assert.ok(controllerSrc.includes('onPausedChange:'), 'runtime 暂停变化回调');
  assert.ok(
    controllerSrc.includes('paused: isSessionPaused(queuePausedState, activeSession.id)'),
    'messageQueue.paused 接线',
  );
  assert.ok(controllerSrc.includes('onTogglePause: queueTogglePause'), 'messageQueue.onTogglePause 接线');
  assert.ok(controllerSrc.includes('canSendViaLocalBridge()') && controllerSrc.includes('connected: queueConnected')
    && controllerSrc.includes('awaitingConfirmIds: queueAwaitingIds') && controllerSrc.includes('getAwaitingConfirmIds(activeSession.id)')
    && controllerSrc.includes('onAwaitingChange:'), 'R79 队列 connected / awaiting 接线');
  assert.ok(readFileSync(resolve(here, 'api.ts'), 'utf8').includes('export function canSendViaLocalBridge'), 'R79 canSendViaLocalBridge 导出');
  assert.ok(controllerSrc.includes('onMove: queueMove'), 'messageQueue.onMove 接线');
  assert.ok(
    controllerSrc.includes('runtime.setPaused(id, !runtime.isPaused(id))'),
    'toggle 调 runtime.setPaused',
  );
}

// ⑧ R30：彻底删除会话清队列 + paused；软删保留（行为由 controller 分支选路）
{
  const state = {
    s1: [{ id: 'a', text: 'q1', createdAt: 1 }],
    s2: [{ id: 'b', text: 'q2', createdAt: 2 }],
  };
  const paused = { s1: true, s2: true };
  assert.deepEqual(q.forgetSessionQueue(state, 's1'), { s2: state.s2 }, '只丢被 purge 的会话队列');
  assert.equal(q.forgetSessionQueue(state, 's1').s1, undefined);
  assert.equal(q.forgetSessionQueue(state, 'missing'), state, '找不到时原样返回');
  assert.deepEqual(q.forgetSessionPaused(paused, 's1'), { s2: true }, 'paused 同步清');
  assert.equal(q.forgetSessionPaused(paused, 'missing'), paused);

  const h = makeRuntime({ initialState: JSON.parse(JSON.stringify(state)), initialPausedState: { ...paused } });
  assert.equal(h.runtime.forgetSession('s1'), true, 'purge 触发一次清理');
  assert.deepEqual(q.queueForSession(h.runtime.getState(), 's1'), [], '被 purge 会话队列已空');
  assert.deepEqual(q.queueForSession(h.runtime.getState(), 's2').map((i) => i.id), ['b'], '其它会话队列不动');
  assert.equal(h.runtime.isPaused('s1'), false, '被 purge 会话 paused 已清');
  assert.equal(h.runtime.isPaused('s2'), true, '其它会话 paused 不动');
  assert.equal(h.view.pausedChanges, 1, 'paused 变化写回一次');
  assert.equal(h.view.stateChange, 1, 'state 变化写回一次');
  assert.equal(h.runtime.forgetSession('s1'), false, '重复 purge 是 no-op');
  assert.equal(h.runtime.forgetSession(''), false, '空 id 不清理');

  const controllerSrc = readFileSync(resolve(here, 'components', 'useLocalWorkbenchController.ts'), 'utf8');
  const removeBlock = controllerSrc.slice(
    controllerSrc.indexOf('async function remove('),
    controllerSrc.indexOf('async function restore('),
  );
  assert.ok(removeBlock.includes('api.purgeSession(id)'), 'purge 分支仍在');
  assert.ok(removeBlock.includes('api.softDeleteSession(id)'), '软删分支仍在');
  assert.ok(removeBlock.includes('queueRuntimeRef.current?.forgetSession(id)'), 'purge 成功后清队列/paused');
  assert.ok(
    removeBlock.indexOf('queueRuntimeRef.current?.forgetSession(id)') > removeBlock.indexOf('api.purgeSession(id)'),
    '只有 purge 分支调用 forgetSession',
  );
}

console.log('D13 message-queue selftest: 持久化/上限/隔离/转移/单飞/失败重试/竞态/重排/暂停恢复/面板/彻底删除清队列 全部通过');

function walk(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) { for (const child of node) walk(child, out); return out; }
  if (typeof node === 'string' || typeof node === 'number') return out;
  if (typeof node !== 'object') return out;
  out.push(node);
  if (node.props && node.props.children !== undefined) walk(node.props.children, out);
  return out;
}
