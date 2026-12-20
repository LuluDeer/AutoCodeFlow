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
const vm = loadTs(resolve(here, 'view-model.ts'), {
  './types': { RELAY_MODEL_ID: '__relay__' },
  './context-budget': loadTs(resolve(here, 'context-budget.ts')),
});
let locale = 'zh';
const texts = loadTs(resolve(here, 'message-queue-texts.ts'), {
  '../i18n': { getRendererLocale: () => locale },
});
const q = loadTs(resolve(here, 'conversation', 'message-queue.ts'), {
  '../view-model': vm,
});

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
function makeRuntime({ initialState = {}, sendMessage, responseStatus = 'running' } = {}) {
  const calls = [];
  const sessions = [];
  const errors = [];
  let selected = 's1';
  let busy = false;
  let runtime = null;
  let idSeq = 0;
  const view = { notice: null, error: null, sendingId: null, cleared: 0, stateChange: 0 };
  const deps = {
    initialState,
    getSelectedSessionId: () => selected,
    isBusy: () => busy,
    sendMessage: sendMessage ?? (async (input) => {
      calls.push(input);
      return { id: input.id, status: responseStatus, steps: [], approvals: [] };
    }),
    onSession: (session) => { sessions.push(session); runtime.observeStatus(session); },
    onSendError: (message, retry) => { errors.push({ message, retry }); },
    onClearActionError: () => { view.cleared += 1; },
    onStateChange: () => { view.stateChange += 1; },
    onSendingChange: (itemId) => { view.sendingId = itemId; },
    onErrorChange: (message) => { view.error = message; },
    onNoticeChange: (notice) => { view.notice = notice; },
    formatFull: (limit) => `full:${limit}`,
    formatSendFailed: () => 'send failed',
    errorMessage: (error) => (error instanceof Error ? error.message : String(error)),
    now: () => 1000,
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
      return { id: input.id, status: 'running', steps: [], approvals: [] };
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
  resolveSend({ id: 's1', status: 'succeeded', steps: [], approvals: [] });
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
      return Promise.resolve({ id: input.id, status: 'running', steps: [], approvals: [] });
    },
  });
  h.runtime.enqueue('s1', 'A 的消息');
  h.runtime.resetForSession('s1');
  h.runtime.observeStatus({ id: 's1', status: 'running' });
  h.runtime.observeStatus({ id: 's1', status: 'succeeded' });
  assert.equal(h.calls.length, 1);
  h.setSelected('s2');
  h.runtime.resetForSession('s2');
  resolveA({ id: 's1', status: 'running', steps: [], approvals: [] });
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

  calls.length = 0;
  tree = render(props);
  byId(tree, 'wb-queue-edit')[0].props.onClick();
  tree = rerender();
  byId(tree, 'wb-queue-edit-input')[0].props.onKeyDown({
    key: 'Enter', ctrlKey: false, metaKey: false, preventDefault() {}, stopPropagation() {},
  });
  assert.equal(calls.length, 0, '普通 Enter 不保存');
  byId(tree, 'wb-queue-edit-input')[0].props.onKeyDown({
    key: 'Escape', preventDefault() {}, stopPropagation() {},
  });
  assert.equal(byId(rerender(), 'wb-queue-edit-input').length, 0, 'Esc 取消且不提交');
  assert.equal(calls.length, 0);
  tree = render(props);
  byId(tree, 'wb-queue-edit')[0].props.onClick();
  tree = rerender();
  byId(tree, 'wb-queue-edit-input')[0].props.onKeyDown({
    key: 'Enter', ctrlKey: true, metaKey: false, preventDefault() {}, stopPropagation() {},
  });
  assert.deepEqual(calls, [['edit', 'a', '第一条']], 'Ctrl+Enter 保存');
  calls.length = 0;
  tree = render(props);
  byId(tree, 'wb-queue-edit')[0].props.onClick();
  tree = rerender();
  byId(tree, 'wb-queue-edit-input')[0].props.onKeyDown({
    key: 'Enter', ctrlKey: false, metaKey: true, preventDefault() {}, stopPropagation() {},
  });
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
}

console.log('D13 message-queue selftest: 持久化/上限/隔离/转移/单飞/失败重试/竞态/面板 全部通过');

function walk(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) { for (const child of node) walk(child, out); return out; }
  if (typeof node === 'string' || typeof node === 'number') return out;
  if (typeof node !== 'object') return out;
  out.push(node);
  if (node.props && node.props.children !== undefined) walk(node.props.children, out);
  return out;
}
