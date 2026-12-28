/**
 * C4 离线发送队列（outbox）selftest（裸 Node，ts.transpileModule 逐文件求值，无 DOM）。
 *
 * 运行：node src/renderer/employee/employee-outbox.selftest.mjs
 * 覆盖：
 *  ① 纯函数：入队 / 去重 / 每会话 20 条上限（满则拒绝并回执）/ TTL 24h /
 *     FIFO / 过期清理 / 非法文本 / 非 followup（steer）拒绝 / 只存四字段；
 *  ② 存储：按会话隔离 key、读写往返、坏 JSON 静默降级、抛错退内存 Map、clear；
 *  ③ hook harness：失败入队→重试成功出队、FIFO（部分失败保留剩余）、并发锁、
 *     切会话不串（含在途结果回写旧会话存储）、15s 定时器仅在有 items 时挂且可清理、
 *     online 事件补发、unmount 后不再 setState；
 *  ④ OutboxPanel：空则 null、徽标/摘要/时间/重试/删除/全部重试/notice 的 data-testid；
 *  ⑤ 静态护栏：纯模型零 React / hook 只注入 sendText（不 import api/electronAPI）、
 *     OutboxItem 只有四个字段、steer 不入队；
 *  ⑥ C6 发送幂等键：条目 id 原样复用为 `clientMessageId`（重试不换键）、非法 id 返回
 *     null（退化为不带键发送）、直发幂等键形状/纯函数/同毫秒不撞；`employee-send-direct`
 *     透传调用方的键、缺省现场生成、失败走 onError。
 * ALLOW: C4 outbox 纯模型与 hook 共用同一份内存 runner / 假存储 / 假定时器夹具，拆文件会复制夹具；拆分属独立测试重构任务。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';
import { createUiStub } from '../local-agent/selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`employee-outbox selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireShim, mod, mod.exports);
  return mod.exports;
}

const model = loadTsModule(resolve(here, 'employee-outbox.ts'));
const hookModule = loadTsModule(resolve(here, 'useEmployeeOutbox.ts'), {
  react: React,
  './employee-outbox': model,
});
const NOTICES = hookModule.OUTBOX_NOTICES;

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}
async function testAsync(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

const T0 = 1_700_000_000_000;
const S1 = 'sess-1';
const S2 = 'sess-2';

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    raw(key) {
      return map.get(key);
    },
    json(key) {
      const raw = map.get(key);
      return raw ? JSON.parse(raw) : null;
    },
  };
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

// ────────────────────────────────────────────────────────────────────────────
// ① 纯函数模型
// ────────────────────────────────────────────────────────────────────────────

test('常量：每会话 20 条 / TTL 24h / 单条 4000 字 / 按会话的 key 前缀', () => {
  assert.equal(model.OUTBOX_LIMIT, 20);
  assert.equal(model.OUTBOX_TTL_MS, 24 * 60 * 60 * 1000);
  assert.equal(model.OUTBOX_TEXT_MAX, 4000);
  assert.equal(model.OUTBOX_KEY_PREFIX, 'acf.employee.outbox.');
  assert.equal(model.outboxStorageKey('sess-1'), 'acf.employee.outbox.sess-1');
  assert.equal(model.outboxStorageKey('   '), '');
  assert.equal(model.outboxStorageKey('  sess-2  '), 'acf.employee.outbox.sess-2');
});

test('isOutboxTextValid：trim 后 1..4000；非字符串 / 空白 / 超长拒绝', () => {
  assert.equal(model.isOutboxTextValid('a'), true);
  assert.equal(model.isOutboxTextValid('  a  '), true);
  assert.equal(model.isOutboxTextValid('x'.repeat(4000)), true);
  assert.equal(model.isOutboxTextValid(` ${'x'.repeat(4000)} `), true);
  assert.equal(model.isOutboxTextValid('x'.repeat(4001)), false);
  assert.equal(model.isOutboxTextValid(''), false);
  assert.equal(model.isOutboxTextValid('   \n\t '), false);
  assert.equal(model.isOutboxTextValid(null), false);
  assert.equal(model.isOutboxTextValid(123), false);
  assert.equal(model.isOutboxTextValid({ text: 'a' }), false);
});

test('enqueueOutbox：基本入队（trim / createdAt / 稳定 id / 追加尾部）', () => {
  const first = model.enqueueOutbox([], { sessionId: S1, text: '  你好  ' }, T0);
  assert.equal(first.added, true);
  assert.equal(first.reason, undefined);
  assert.deepEqual(first.item, {
    id: `o${T0.toString(36)}`,
    sessionId: S1,
    text: '你好',
    createdAt: T0,
  });
  assert.equal(first.items.length, 1);
  const second = model.enqueueOutbox(first.items, { sessionId: S1, text: '第二条' }, T0);
  assert.equal(second.added, true);
  assert.equal(second.item.id, `o${T0.toString(36)}-2`, '同 now 冲突追加 -2');
  assert.deepEqual(second.items.map((item) => item.text), ['你好', '第二条'], '新条目追加到尾部');
  assert.equal(first.items.length, 1, '不改输入数组');
  assert.equal(second.items.length, 2);
});

test('enqueueOutbox：kind 缺省 followup；steer / 其它 kind 一律拒绝且队列不变', () => {
  const base = model.enqueueOutbox([], { sessionId: S1, text: '普通' }, T0);
  assert.equal(base.added, true);
  const steer = model.enqueueOutbox(base.items, { sessionId: S1, text: '抢话', kind: 'steer' }, T0 + 1);
  assert.equal(steer.added, false);
  assert.equal(steer.reason, 'not-followup');
  assert.equal(steer.item, null);
  assert.equal(steer.items.length, 1);
  assert.equal(steer.items[0].text, '普通', 'steer 绝不入队');
  const other = model.enqueueOutbox(base.items, { sessionId: S1, text: '怪', kind: 'whatever' }, T0 + 1);
  assert.equal(other.added, false);
  assert.equal(other.reason, 'not-followup');
  const explicit = model.enqueueOutbox(base.items, { sessionId: S1, text: '显式', kind: 'followup' }, T0 + 1);
  assert.equal(explicit.added, true, '显式 followup 可以入队');
});

test('enqueueOutbox：非法文本 / 缺 sessionId 拒绝并回执 reason', () => {
  const empty = model.enqueueOutbox([], { sessionId: S1, text: '   ' }, T0);
  assert.equal(empty.added, false);
  assert.equal(empty.reason, 'invalid-text');
  const tooLong = model.enqueueOutbox([], { sessionId: S1, text: 'x'.repeat(4001) }, T0);
  assert.equal(tooLong.added, false);
  assert.equal(tooLong.reason, 'invalid-text');
  const noSession = model.enqueueOutbox([], { sessionId: '  ', text: '有正文' }, T0);
  assert.equal(noSession.added, false);
  assert.equal(noSession.reason, 'no-session');
  assert.deepEqual(empty.items, []);
  assert.equal(noSession.items.length, 0);
});

test('enqueueOutbox：同会话同正文去重（trim 归一）；跨会话 / 不同正文可入队', () => {
  const first = model.enqueueOutbox([], { sessionId: S1, text: '重复' }, T0);
  const dup = model.enqueueOutbox(first.items, { sessionId: S1, text: '  重复  ' }, T0 + 1);
  assert.equal(dup.added, false);
  assert.equal(dup.reason, 'duplicate');
  assert.equal(dup.duplicateOf.id, first.item.id);
  assert.equal(dup.items.length, 1);
  const otherSession = model.enqueueOutbox(first.items, { sessionId: S2, text: '重复' }, T0 + 1);
  assert.equal(otherSession.added, true, '不同会话同正文不算重复');
  const otherText = model.enqueueOutbox(first.items, { sessionId: S1, text: '别的' }, T0 + 1);
  assert.equal(otherText.added, true);
});

test('enqueueOutbox：每会话 20 条上限——满了拒绝新入队（不淘汰旧条目）并回执 full', () => {
  let list = [];
  for (let i = 0; i < model.OUTBOX_LIMIT; i += 1) {
    const step = model.enqueueOutbox(list, { sessionId: S1, text: `msg-${i}` }, T0 + i);
    assert.equal(step.added, true, `第 ${i + 1} 条应入队`);
    list = step.items;
  }
  assert.equal(list.length, model.OUTBOX_LIMIT);
  const over = model.enqueueOutbox(list, { sessionId: S1, text: 'msg-over' }, T0 + 100);
  assert.equal(over.added, false);
  assert.equal(over.reason, 'full');
  assert.equal(over.item, null);
  assert.equal(over.items.length, model.OUTBOX_LIMIT);
  assert.ok(over.items.some((item) => item.text === 'msg-0'), '满时不得淘汰最旧条目');
  assert.ok(!over.items.some((item) => item.text === 'msg-over'));
  // 其它会话不受该会话上限影响
  const other = model.enqueueOutbox(over.items, { sessionId: S2, text: '别的会话' }, T0 + 100);
  assert.equal(other.added, true);
  // 删掉一条后可以再入队
  const removed = model.removeOutboxItem(list, list[0].id);
  const again = model.enqueueOutbox(removed, { sessionId: S1, text: 'msg-over' }, T0 + 101);
  assert.equal(again.added, true);
  assert.equal(model.outboxItemCount(again.items, S1), model.OUTBOX_LIMIT);
});

test('takeNextOutbox / removeOutboxItem：FIFO 取队首、只取不出队、跳过并清理过期', () => {
  let list = [];
  for (const [i, text] of ['a', 'b', 'c'].entries()) {
    list = model.enqueueOutbox(list, { sessionId: S1, text }, T0 + i).items;
  }
  assert.deepEqual(list.map((item) => item.text), ['a', 'b', 'c']);
  const next = model.takeNextOutbox(list, S1, T0 + 10);
  assert.equal(next.item.text, 'a');
  assert.equal(next.items.length, 3, 'takeNext 只取不出队');
  assert.equal(list.length, 3, '不改输入');
  const after = model.removeOutboxItem(list, next.item.id);
  assert.deepEqual(after.map((item) => item.text), ['b', 'c']);
  assert.equal(model.takeNextOutbox(after, S1, T0 + 10).item.text, 'b');
  assert.equal(model.takeNextOutbox(after, S2, T0 + 10).item, null, '别的会话不参与');
  assert.equal(model.removeOutboxItem(after, 'no-such-id').length, 2, '未知 id 原样');
  assert.equal(model.removeOutboxItem(after, '').length, 2, '空 id 原样');
  // 过期队首被跳过/清理，取到下一条有效
  const oldFirst = model.enqueueOutbox([], { sessionId: S1, text: 'old' }, T0).items;
  const withFresh = model.enqueueOutbox(oldFirst, { sessionId: S1, text: 'fresh' }, T0 + model.OUTBOX_TTL_MS - 1).items;
  const skipped = model.takeNextOutbox(withFresh, S1, T0 + model.OUTBOX_TTL_MS);
  assert.equal(skipped.item.text, 'fresh');
  assert.equal(skipped.items.length, 1, '过期条目在 takeNext 时被清掉');
});

test('TTL 24h：到期（>= TTL）即失效；读取/入队/取队首都会清理，且不占上限', () => {
  const t = model.enqueueOutbox([], { sessionId: S1, text: 'ttl' }, T0);
  assert.equal(model.sanitizeOutbox(t.items, T0 + model.OUTBOX_TTL_MS - 1).length, 1, '差 1ms 仍有效');
  assert.equal(model.sanitizeOutbox(t.items, T0 + model.OUTBOX_TTL_MS).length, 0, '正好 24h 即过期');
  const taken = model.takeNextOutbox(t.items, S1, T0 + model.OUTBOX_TTL_MS);
  assert.equal(taken.item, null);
  assert.deepEqual(taken.items, []);
  const re = model.enqueueOutbox(t.items, { sessionId: S1, text: 'ttl' }, T0 + model.OUTBOX_TTL_MS);
  assert.equal(re.added, true, '过期后同正文可重新入队（不再算重复）');
  assert.equal(re.items.length, 1);
  // 20 条全部过期后，新条目不被上限挡住
  let many = [];
  for (let i = 0; i < model.OUTBOX_LIMIT; i += 1) {
    many = model.enqueueOutbox(many, { sessionId: S1, text: `m${i}` }, T0 + i).items;
  }
  const late = model.enqueueOutbox(many, { sessionId: S1, text: 'late' }, T0 + model.OUTBOX_TTL_MS + 100);
  assert.equal(late.added, true);
  assert.equal(late.items.length, 1);
});

test('sanitizeOutbox：坏行 / 重复 id / 超长 / 过期丢弃；保持数组顺序；每会话截前 20', () => {
  const good = { id: 'i1', sessionId: S1, text: 'ok', createdAt: T0 };
  const raw = [
    good,
    { ...good },
    null,
    42,
    {},
    { ...good, id: 'i2', text: '   ' },
    { ...good, id: 'i3', text: 'x'.repeat(4001) },
    { ...good, id: 'i4', createdAt: 'not-a-number' },
    { ...good, id: 'i5', createdAt: T0 - model.OUTBOX_TTL_MS },
    { ...good, id: 'i6', text: 'second', createdAt: T0 + 1 },
  ];
  const cleaned = model.sanitizeOutbox(raw, T0);
  assert.deepEqual(cleaned.map((item) => item.id), ['i1', 'i6']);
  const unordered = model.sanitizeOutbox(
    [
      { id: 'late', sessionId: S1, text: 'late', createdAt: T0 + 50 },
      { id: 'early', sessionId: S1, text: 'early', createdAt: T0 + 1 },
    ],
    T0 + 100,
  );
  assert.deepEqual(unordered.map((item) => item.id), ['late', 'early'], '保持数组顺序（不按时间重排）');
  const over20 = Array.from({ length: 25 }, (_, i) => ({
    id: `m${i}`,
    sessionId: S1,
    text: `t${i}`,
    createdAt: T0,
  }));
  const cut = model.sanitizeOutbox(over20, T0);
  assert.equal(cut.length, 20);
  assert.equal(cut[0].id, 'm0');
  assert.equal(cut[19].id, 'm19');
  assert.deepEqual(model.sanitizeOutbox('nope', T0), []);
  assert.deepEqual(model.sanitizeOutbox(null, T0), []);
});

test('outboxItemCount / outboxSummary：按会话计数；摘要折叠空白并截断', () => {
  let list = [];
  for (const text of ['a', 'b', 'c']) {
    list = model.enqueueOutbox(list, { sessionId: S1, text }, T0).items;
  }
  list = model.enqueueOutbox(list, { sessionId: S2, text: 'x' }, T0).items;
  assert.equal(model.outboxItemCount(list, S1), 3);
  assert.equal(model.outboxItemCount(list, S2), 1);
  assert.equal(model.outboxItemCount(list), 4);
  assert.equal(model.outboxItemCount(list, 'nope'), 0);
  assert.equal(model.outboxItemCount(null), 0);
  assert.equal(model.outboxSummary('a  b\n c'), 'a b c');
  assert.equal(model.outboxSummary('abcdef', 4), 'abc…');
  assert.equal(model.outboxSummary('abcdef', 6), 'abcdef');
  const long = model.outboxSummary('x'.repeat(200));
  assert.equal(long.length <= model.OUTBOX_SUMMARY_MAX, true);
  assert.equal(long.endsWith('…'), true);
});

test('存储：每会话 key 隔离、JSON 只含四个字段、读写往返、读取时清过期', () => {
  const store = makeStorage();
  let list = [];
  for (const [i, text] of ['a', 'b', 'c'].entries()) {
    list = model.enqueueOutbox(list, { sessionId: S1, text }, T0 + i).items;
  }
  const written = model.writeOutbox(S1, list, store, T0 + 5);
  assert.equal(written.length, 3);
  const parsed = store.json(model.outboxStorageKey(S1));
  assert.equal(parsed.length, 3);
  assert.deepEqual(Object.keys(parsed[0]).sort(), ['createdAt', 'id', 'sessionId', 'text']);
  assert.equal('kind' in parsed[0], false, 'kind 不落盘');
  assert.equal(JSON.stringify(parsed).includes('steer'), false);
  assert.deepEqual(model.readOutbox(S1, store, T0 + 6).map((item) => item.text), ['a', 'b', 'c']);
  assert.deepEqual(model.readOutbox(S1, store, T0 + model.OUTBOX_TTL_MS + 10), [], '读取时按 now 清过期');
  assert.deepEqual(model.readOutbox(S2, store, T0 + 6), [], '别的会话 key 不串');
  // 坏 JSON / 非数组 → []
  store.setItem(model.outboxStorageKey(S2), '{not json');
  assert.deepEqual(model.readOutbox(S2, store, T0 + 6), []);
  store.setItem(model.outboxStorageKey(S2), '{"a":1}');
  assert.deepEqual(model.readOutbox(S2, store, T0 + 6), []);
  // clear 后清空
  model.clearOutbox(S1, store);
  assert.equal(store.raw(model.outboxStorageKey(S1)), undefined);
  assert.deepEqual(model.readOutbox(S1, store, T0 + 6), []);
});

test('存储降级：抛错静默退内存 Map；无 window 也走内存；读异常不抛', () => {
  const throwing = {
    getItem() {
      throw new Error('denied');
    },
    setItem() {
      throw new Error('denied');
    },
    removeItem() {
      throw new Error('denied');
    },
  };
  const sid = `mem-fallback-${Date.now()}`;
  const written = model.writeOutbox(
    sid,
    [{ id: 'mem1', sessionId: sid, text: '内存正文', createdAt: T0 }],
    throwing,
    T0,
  );
  assert.equal(written.length, 1);
  assert.deepEqual(model.readOutbox(sid, throwing, T0 + 1).map((item) => item.text), ['内存正文']);
  model.clearOutbox(sid, throwing);
  assert.deepEqual(model.readOutbox(sid, throwing, T0 + 1), []);

  // 无 window（裸 Node）且未注入 storage → 内存兜底可用
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const previousWindow = globalThis.window;
  try {
    delete globalThis.window;
    const sid2 = `mem-nowindow-${Date.now()}`;
    model.writeOutbox(sid2, [{ id: 'm2', sessionId: sid2, text: '无窗口', createdAt: T0 }], undefined, T0);
    assert.deepEqual(model.readOutbox(sid2, undefined, T0 + 1).map((item) => item.text), ['无窗口']);
    model.clearOutbox(sid2);
    assert.deepEqual(model.readOutbox(sid2, undefined, T0 + 1), []);
  } finally {
    if (hadWindow) globalThis.window = previousWindow;
  }
});

// ── C6 发送幂等键（纯模型）──────────────────────────────────────────────────

test('C6 幂等键：条目 id 原样复用；非法/超长 id 返回 null（绝不发注定 400 的值）', () => {
  const item = { id: 'o1m9z3-ab12cd', sessionId: S1, text: '正文', createdAt: T0 };
  assert.equal(model.outboxClientMessageIdOf(item), 'o1m9z3-ab12cd');
  // enqueue 生成的 id 天然满足服务端字符集（`o<base36>[-n]`）：这里把两个口径钉在一起。
  const { item: fresh } = model.enqueueOutbox([], { sessionId: S1, text: 'x' }, T0);
  assert.match(fresh.id, /^[A-Za-z0-9_-]{1,64}$/);
  assert.equal(model.outboxClientMessageIdOf(fresh), fresh.id);

  for (const bad of [
    { id: 'a b' },
    { id: 'a/b' },
    { id: '消息' },
    { id: '' },
    { id: 'a'.repeat(65) },
    { id: 42 },
    {},
    null,
  ]) {
    assert.equal(
      model.outboxClientMessageIdOf(bad),
      null,
      `${JSON.stringify(bad)} 不得当幂等键`,
    );
  }
  // 存储往返可能带前后空白：trim 后合法即可用（但不能把空白本身发出去）。
  assert.equal(model.outboxClientMessageIdOf({ id: '  o1-2  ' }), 'o1-2');
});

test('C6 直发幂等键：od<36进制时间>-<6位随机>，纯函数且同毫秒两次不撞', () => {
  const a = model.newOutboxClientMessageId(T0, () => 0.5);
  const b = model.newOutboxClientMessageId(T0, () => 0.5);
  assert.equal(a, b, '同样的 (now, rand) 恒得同样的键（纯函数可断言）');
  assert.match(a, /^od[0-9a-z]+-[0-9a-z]{6}$/);
  assert.match(a, /^[A-Za-z0-9_-]{1,64}$/, '必须满足服务端字符集/长度');
  // 同一毫秒连点两次：随机后缀不同 ⇒ 键不同（否则第二条会被服务端当重放吞掉）。
  const c = model.newOutboxClientMessageId(T0, () => 0.500001);
  assert.notEqual(a, c);
  // rand=1 会溢出成 7 位：仍取末 6 位，形状不变（不产生超长键）。
  const edge = model.newOutboxClientMessageId(T0, () => 1);
  assert.match(edge, /^od[0-9a-z]+-[0-9a-z]{6}$/);
  // 非法 now 归零而不是 NaN，键始终可用。
  assert.match(model.newOutboxClientMessageId(Number.NaN, () => 0), /^od0-/);
});

test('C6 入队可指定 id（直发失败后复用同一把键）；非法/已被占用则退回自动生成', () => {
  const r1 = model.enqueueOutbox([], { sessionId: S1, text: '带键入队', id: 'od1m9z3-abc' }, T0);
  assert.equal(r1.added, true);
  assert.equal(r1.item.id, 'od1m9z3-abc', '调用方给的键必须被沿用（否则补发就是新消息）');

  // 已被队列占用 → 退回自动生成（调用方的 id 不是破坏队列唯一性的特权）。
  const r2 = model.enqueueOutbox(r1.items, { sessionId: S1, text: '第二条', id: 'od1m9z3-abc' }, T0 + 1);
  assert.equal(r2.added, true);
  assert.notEqual(r2.item.id, 'od1m9z3-abc');
  assert.match(r2.item.id, /^o[0-9a-z]+/);

  // 非法 id（含空格）→ 退回自动生成，不让注定的 400 进队列。
  const r3 = model.enqueueOutbox([], { sessionId: S1, text: '非法id', id: 'a b' }, T0);
  assert.match(r3.item.id, /^o[0-9a-z]+/);
});

// ────────────────────────────────────────────────────────────────────────────
// ② hook harness
// ────────────────────────────────────────────────────────────────────────────

function makeHookRunner() {
  const state = new Map();
  const memo = new Map();
  const effects = new Map();
  const cleanups = new Map();
  const pending = [];
  let cursor = 0;
  let unmounted = false;
  let setStateAfterUnmount = 0;
  const changed = (prev, next) =>
    !prev ||
    !Array.isArray(next) ||
    next.length !== prev.length ||
    next.some((value, i) => !Object.is(value, prev[i]));
  const hooks = {
    useState(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, typeof init === 'function' ? init() : init);
      return [
        state.get(i),
        (value) => {
          if (unmounted) setStateAfterUnmount += 1;
          state.set(i, typeof value === 'function' ? value(state.get(i)) : value);
        },
      ];
    },
    useRef(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, { current: init });
      return state.get(i);
    },
    useMemo(fn, deps) {
      const i = cursor++;
      const prev = memo.get(i);
      if (!prev || changed(prev.deps, deps)) memo.set(i, { deps, value: fn() });
      return memo.get(i).value;
    },
    useCallback(fn, deps) {
      const i = cursor++;
      const prev = memo.get(i);
      if (!prev || changed(prev.deps, deps)) memo.set(i, { deps, value: fn });
      return memo.get(i).value;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const prev = effects.get(i);
      if (!changed(prev?.deps, deps)) return;
      effects.set(i, { deps });
      pending.push({ i, fn });
    },
  };
  return {
    hooks,
    render(fn) {
      cursor = 0;
      return fn();
    },
    flush() {
      const list = pending.splice(0);
      for (const { i, fn } of list) {
        const off = cleanups.get(i);
        if (typeof off === 'function') off();
        const next = fn();
        cleanups.set(i, typeof next === 'function' ? next : null);
      }
    },
    unmount() {
      unmounted = true;
      for (const off of cleanups.values()) {
        if (typeof off === 'function') off();
      }
      cleanups.clear();
      pending.length = 0;
    },
    get setStateAfterUnmount() {
      return setStateAfterUnmount;
    },
  };
}

function makeReactStub(runner) {
  return {
    ...React,
    __esModule: true,
    default: React,
    useState: (...args) => runner.hooks.useState(...args),
    useRef: (...args) => runner.hooks.useRef(...args),
    useMemo: (...args) => runner.hooks.useMemo(...args),
    useCallback: (...args) => runner.hooks.useCallback(...args),
    useEffect: (...args) => runner.hooks.useEffect(...args),
  };
}

function createHookHarness(initialProps) {
  const runner = makeHookRunner();
  const hook = loadTsModule(resolve(here, 'useEmployeeOutbox.ts'), {
    react: makeReactStub(runner),
    './employee-outbox': model,
  }).useEmployeeOutbox;
  const props = { ...initialProps };
  let view = null;
  return {
    runner,
    props,
    get view() {
      return view;
    },
    render() {
      view = runner.render(() => hook(props));
      return view;
    },
  };
}

async function flushMicrotasks() {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

async function refresh(harness) {
  await flushMicrotasks();
  harness.render();
  harness.runner.flush();
  await flushMicrotasks();
  harness.render();
  harness.runner.flush();
  await flushMicrotasks();
  return harness.view;
}

async function mountHook(harness) {
  harness.render();
  harness.runner.flush();
  await flushMicrotasks();
  harness.render();
  harness.runner.flush();
  await flushMicrotasks();
  return harness.view;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeTimerSpy() {
  const originalSet = globalThis.setInterval;
  const originalClear = globalThis.clearInterval;
  const intervals = new Map();
  let nextId = 1;
  globalThis.setInterval = (handler, ms) => {
    const id = nextId++;
    intervals.set(id, { handler, ms });
    return id;
  };
  globalThis.clearInterval = (id) => {
    intervals.delete(id);
  };
  return {
    intervals,
    tick() {
      for (const entry of [...intervals.values()]) entry.handler();
    },
    restore() {
      globalThis.setInterval = originalSet;
      globalThis.clearInterval = originalClear;
    },
  };
}

function makeWindowSpy() {
  const originalWindow = globalThis.window;
  const listeners = new Map();
  const stub = {
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(handler);
    },
    removeEventListener(type, handler) {
      listeners.get(type)?.delete(handler);
    },
  };
  globalThis.window = stub;
  return {
    listeners,
    emit(type) {
      for (const handler of [...(listeners.get(type) ?? [])]) handler({ type });
    },
    count(type) {
      return listeners.get(type)?.size ?? 0;
    },
    restore() {
      globalThis.window = originalWindow;
    },
  };
}

async function hookTests() {
  const timers = makeTimerSpy();
  try {
    await testAsync('hook：发送失败 → enqueue → 重试成功出队（存储同步）', async () => {
      const store = makeStorage();
      const calls = [];
      let succeed = false;
      const h = createHookHarness({
        sessionId: S1,
        sendText: async (text) => {
          calls.push(text);
          return succeed;
        },
        online: () => true,
        storage: store,
        now: () => T0,
      });
      let view = await mountHook(h);
      assert.deepEqual(view.items, []);
      assert.equal(view.sending, false);

      assert.equal(view.enqueue('第一条'), true);
      view = await refresh(h);
      assert.equal(calls.length, 1, 'enqueue 会尝试 flush 一次');
      assert.equal(view.items.length, 1);
      assert.equal(view.items[0].text, '第一条');
      assert.equal(view.notice, NOTICES.failed);
      assert.equal(JSON.parse(store.raw(model.outboxStorageKey(S1))).length, 1);

      succeed = true;
      const ok = await view.retryItem(view.items[0].id);
      assert.equal(ok, true);
      view = await refresh(h);
      assert.deepEqual(view.items, []);
      assert.deepEqual(JSON.parse(store.raw(model.outboxStorageKey(S1))), []);
      assert.equal(calls.length, 2);
      assert.equal(view.notice, null);
      assert.equal(view.sending, false);
      h.runner.unmount();
    });

    await testAsync('hook：trySendNow 成功不落队列；失败交还 enqueue；队列非空不插队', async () => {
      const store = makeStorage();
      const calls = [];
      let succeed = true;
      const h = createHookHarness({
        sessionId: S1,
        sendText: async (text) => {
          calls.push(text);
          return succeed;
        },
        online: () => true,
        storage: store,
        now: () => T0,
      });
      await mountHook(h);
      assert.equal(await h.view.trySendNow('直接发送'), true);
      let view = await refresh(h);
      assert.deepEqual(calls, ['直接发送']);
      assert.deepEqual(view.items, []);
      assert.equal(store.raw(model.outboxStorageKey(S1)), undefined, '成功的直发不落队列');

      succeed = false;
      assert.equal(await view.trySendNow('会失败'), false);
      view = await refresh(h);
      assert.deepEqual(view.items, [], 'trySendNow 失败本身不入队（调用方负责 enqueue）');
      assert.equal(view.enqueue('会失败'), true);
      view = await refresh(h);
      assert.equal(view.items.length, 1);
      assert.deepEqual(calls, ['直接发送', '会失败', '会失败']);

      const before = calls.length;
      assert.equal(await view.trySendNow('插队'), false);
      assert.equal(calls.length, before, '队列非空时 trySendNow 不得直接发送');
      assert.equal(view.items.length, 1, 'trySendNow 不改变队列');

      assert.equal(await view.trySendNow('   '), false);
      assert.equal(await view.trySendNow('x'.repeat(4001)), false);
      h.runner.unmount();
    });

    await testAsync('hook：FIFO 补发；中途失败即停并保留剩余；全部重试跳过在线判断', async () => {
      const store = makeStorage();
      const calls = [];
      let onlineFlag = false;
      let outcomes = [];
      const h = createHookHarness({
        sessionId: S1,
        sendText: async (text) => {
          calls.push(text);
          return outcomes.length > 0 ? outcomes.shift() === true : false;
        },
        online: () => onlineFlag,
        storage: store,
        now: () => T0,
      });
      let view = await mountHook(h);
      assert.equal(view.enqueue('一'), true);
      assert.equal(view.enqueue('二'), true);
      assert.equal(view.enqueue('三'), true);
      view = await refresh(h);
      assert.deepEqual(view.items.map((item) => item.text), ['一', '二', '三']);
      assert.equal(calls.length, 0, '离线时 enqueue 不发送');
      assert.deepEqual(
        JSON.parse(store.raw(model.outboxStorageKey(S1))).map((item) => item.text),
        ['一', '二', '三'],
      );

      onlineFlag = true;
      outcomes = [true, false];
      await view.retryAll();
      view = await refresh(h);
      assert.deepEqual(calls, ['一', '二'], '按 FIFO 逐条；第二条失败即停');
      assert.deepEqual(view.items.map((item) => item.text), ['二', '三'], '失败条目与剩余保留');
      assert.equal(view.notice, NOTICES.failed);

      outcomes = [true, true];
      await view.retryAll();
      view = await refresh(h);
      assert.deepEqual(calls, ['一', '二', '二', '三']);
      assert.deepEqual(view.items, []);
      assert.equal(view.notice, null);
      h.runner.unmount();
    });

    await testAsync('hook：并发锁——重复 retryAll 只发一次；busy 期间 enqueue 结束后补发', async () => {
      const store = makeStorage();
      const calls = [];
      const gates = [];
      const h = createHookHarness({
        sessionId: S1,
        sendText: (text) => {
          calls.push(text);
          const gate = deferred();
          gates.push(gate);
          return gate.promise;
        },
        online: () => false,
        storage: store,
        now: () => T0,
      });
      let view = await mountHook(h);
      view.enqueue('甲');
      view.enqueue('乙');
      view = await refresh(h);
      assert.equal(calls.length, 0);

      h.props.online = () => true;
      view = await refresh(h);
      const p1 = view.retryAll();
      const p2 = view.retryAll();
      assert.equal(calls.length, 1, '并发调用只应触发一次 sendText');
      view = h.render();
      assert.equal(view.sending, true, '发送中 sending=true');
      assert.equal(view.enqueue('丙'), true, 'busy 期间可入队');
      assert.equal(calls.length, 1, 'busy 期间不得并发发送');

      gates[0].resolve(true);
      await flushMicrotasks();
      assert.equal(calls.length, 2, '第一条成功后循环继续发第二条');
      assert.equal(gates.length, 2);
      gates[1].resolve(true);
      await flushMicrotasks();
      assert.equal(calls.length, 3, 'reflush 补发 busy 期间入队的第三条');
      assert.equal(gates.length, 3);
      gates[2].resolve(true);
      await p1;
      await p2;
      view = await refresh(h);
      assert.deepEqual(calls, ['甲', '乙', '丙']);
      assert.deepEqual(view.items, []);
      assert.equal(view.sending, false);
      h.runner.unmount();
    });

    await testAsync('hook：切会话重新加载各自队列；旧会话在途结果只回写旧存储、不串号', async () => {
      const store = makeStorage();
      model.writeOutbox(
        S1,
        model.enqueueOutbox([], { sessionId: S1, text: '旧会话' }, T0).items,
        store,
        T0,
      );
      model.writeOutbox(
        S2,
        model.enqueueOutbox([], { sessionId: S2, text: '新会话' }, T0).items,
        store,
        T0,
      );
      const calls = [];
      const gates = [];
      let useGate = true;
      const h = createHookHarness({
        sessionId: S1,
        sendText: (text) => {
          calls.push(text);
          if (useGate) {
            const gate = deferred();
            gates.push(gate);
            return gate.promise;
          }
          return Promise.resolve(true);
        },
        online: () => true,
        storage: store,
        now: () => T0,
      });
      h.render();
      h.runner.flush();
      await flushMicrotasks();
      let view = h.render();
      assert.deepEqual(calls, ['旧会话'], '挂载即尝试补发 s1 的队列');
      assert.equal(view.items.length, 1);
      assert.equal(view.items[0].text, '旧会话');

      h.props.sessionId = S2;
      h.render();
      h.runner.flush();
      await flushMicrotasks();
      view = h.render();
      h.runner.flush();
      await flushMicrotasks();
      view = h.render();
      assert.deepEqual(view.items.map((item) => item.text), ['新会话'], '切会话后只显示新会话队列');
      assert.equal(calls.length, 1, '旧发送未完成前不并发');

      useGate = false;
      gates[0].resolve(true);
      await flushMicrotasks();
      await flushMicrotasks();
      view = await refresh(h);
      assert.deepEqual(calls, ['旧会话', '新会话'], '旧成功后 reflush 继续新会话');
      assert.deepEqual(view.items, []);
      assert.deepEqual(JSON.parse(store.raw(model.outboxStorageKey(S1))), [], '旧会话已发送条目出队');
      assert.deepEqual(JSON.parse(store.raw(model.outboxStorageKey(S2))), [], '新会话也已发送');
      h.runner.unmount();
    });

    await testAsync('hook：仅在有 items 时挂 15s 定时器；清空 / unmount 即清理', async () => {
      const store = makeStorage();
      const calls = [];
      let onlineFlag = false;
      const h = createHookHarness({
        sessionId: S1,
        sendText: async (text) => {
          calls.push(text);
          return true;
        },
        online: () => onlineFlag,
        storage: store,
        now: () => T0,
      });
      await mountHook(h);
      assert.equal(timers.intervals.size, 0, '空队列不挂定时器');
      h.view.enqueue('定时');
      let view = await refresh(h);
      assert.equal(timers.intervals.size, 1, '有 items 才挂定时器');
      const entry = [...timers.intervals.values()][0];
      assert.equal(entry.ms, 15000, '默认 15s');
      entry.handler();
      await flushMicrotasks();
      assert.equal(calls.length, 0, '离线时 tick 不发');

      onlineFlag = true;
      view = await refresh(h);
      entry.handler();
      await flushMicrotasks();
      view = await refresh(h);
      assert.deepEqual(view.items, []);
      assert.equal(calls.length, 1);
      assert.equal(timers.intervals.size, 0, '队列清空后清理定时器');

      onlineFlag = false;
      view.enqueue('卸载前');
      view = await refresh(h);
      assert.equal(timers.intervals.size, 1);
      h.runner.unmount();
      assert.equal(timers.intervals.size, 0, 'unmount 清理定时器');
    });

    await testAsync('hook：window online 事件触发补发；卸载移除监听', async () => {
      const win = makeWindowSpy();
      try {
        const store = makeStorage();
        const calls = [];
        let onlineFlag = false;
        const h = createHookHarness({
          sessionId: S1,
          sendText: async (text) => {
            calls.push(text);
            return true;
          },
          online: () => onlineFlag,
          storage: store,
          now: () => T0,
        });
        await mountHook(h);
        assert.equal(win.count('online'), 1, '应注册 online 监听');
        h.view.enqueue('等联网');
        await refresh(h);
        assert.equal(calls.length, 0);
        onlineFlag = true;
        win.emit('online');
        await flushMicrotasks();
        const view = await refresh(h);
        assert.deepEqual(calls, ['等联网']);
        assert.deepEqual(view.items, []);
        h.runner.unmount();
        assert.equal(win.count('online'), 0, 'unmount 移除监听');
      } finally {
        win.restore();
      }
    });

    await testAsync('hook：unmount 后在途发送完成不再 setState；成功仍会出队存储', async () => {
      const store = makeStorage();
      const gate = deferred();
      let first = true;
      const calls = [];
      const h = createHookHarness({
        sessionId: S1,
        sendText: (text) => {
          calls.push(text);
          if (first) {
            first = false;
            return gate.promise;
          }
          return Promise.resolve(true);
        },
        online: () => true,
        storage: store,
        now: () => T0,
      });
      await mountHook(h);
      h.view.enqueue('在途');
      await flushMicrotasks();
      let view = h.render();
      assert.equal(view.sending, true);
      assert.equal(calls.length, 1);
      h.runner.unmount();
      const before = h.runner.setStateAfterUnmount;
      gate.resolve(true);
      await flushMicrotasks();
      assert.equal(h.runner.setStateAfterUnmount, before, 'unmount 后不得 setState');
      assert.deepEqual(JSON.parse(store.raw(model.outboxStorageKey(S1))), [], '成功后仍应出队存储');
    });

    await testAsync('hook：removeItem 删除并落盘；重复 / 非法 / 满上限有 notice', async () => {
      const store = makeStorage();
      const h = createHookHarness({
        sessionId: S1,
        sendText: async () => false,
        online: () => false,
        storage: store,
        now: () => T0,
      });
      await mountHook(h);
      assert.equal(h.view.enqueue('   '), false);
      assert.equal(h.render().notice, NOTICES.invalid);
      assert.equal(h.view.enqueue('重复'), true);
      assert.equal(h.view.enqueue('重复'), false);
      assert.equal(h.render().notice, NOTICES.duplicate);
      let view = await refresh(h);
      assert.equal(view.items.length, 1);
      assert.equal(view.enqueue('另一条'), true);
      view = await refresh(h);
      assert.deepEqual(view.items.map((item) => item.text), ['重复', '另一条']);
      view.removeItem(view.items[0].id);
      view = await refresh(h);
      assert.deepEqual(view.items.map((item) => item.text), ['另一条']);
      assert.deepEqual(
        JSON.parse(store.raw(model.outboxStorageKey(S1))).map((item) => item.text),
        ['另一条'],
      );
      view.removeItem(view.items[0].id);
      view = await refresh(h);
      assert.deepEqual(view.items, []);
      assert.equal(view.notice, null);

      for (let i = 0; i < model.OUTBOX_LIMIT; i += 1) {
        assert.equal(view.enqueue(`m${i}`), true, `第 ${i + 1} 条应入队`);
      }
      assert.equal(view.enqueue('overflow'), false);
      assert.equal(h.render().notice, NOTICES.full);
      view = await refresh(h);
      assert.equal(view.items.length, model.OUTBOX_LIMIT);
      assert.equal(view.items.some((item) => item.text === 'overflow'), false);
      h.runner.unmount();
    });

    await testAsync('hook：读取时清理过期条目（TTL），新入队会重写干净的存储', async () => {
      const store = makeStorage();
      model.writeOutbox(
        S1,
        model.enqueueOutbox([], { sessionId: S1, text: '过期' }, T0).items,
        store,
        T0,
      );
      const calls = [];
      const h = createHookHarness({
        sessionId: S1,
        sendText: async (text) => {
          calls.push(text);
          return true;
        },
        online: () => true,
        storage: store,
        now: () => T0 + model.OUTBOX_TTL_MS,
      });
      await mountHook(h);
      assert.deepEqual(h.view.items, [], '过期条目读取时被过滤');
      assert.equal(calls.length, 0, '过期条目不会被补发');
      assert.equal(h.view.enqueue('新的'), true);
      const view = await refresh(h);
      assert.deepEqual(calls, ['新的']);
      assert.deepEqual(view.items, []);
      assert.deepEqual(
        JSON.parse(store.raw(model.outboxStorageKey(S1))).map((item) => item.text),
        [],
        '入队重写存储时清掉了过期条目',
      );
      h.runner.unmount();
    });

    await testAsync('hook：retryItem 只重发指定条目（即使不是队首）', async () => {
      const store = makeStorage();
      const calls = [];
      let onlineFlag = false;
      const h = createHookHarness({
        sessionId: S1,
        sendText: async (text) => {
          calls.push(text);
          return true;
        },
        online: () => onlineFlag,
        storage: store,
        now: () => T0,
      });
      await mountHook(h);
      h.view.enqueue('a');
      h.view.enqueue('b');
      h.view.enqueue('c');
      let view = await refresh(h);
      onlineFlag = true;
      view = await refresh(h);
      const target = view.items[1];
      assert.equal(target.text, 'b');
      const ok = await view.retryItem(target.id);
      assert.equal(ok, true);
      view = await refresh(h);
      assert.deepEqual(calls, ['b']);
      assert.deepEqual(view.items.map((item) => item.text), ['a', 'c']);
      h.runner.unmount();
    });

    await testAsync(
      'C6 hook：补发/重试复用同一条目 id 作幂等键；直发走注入的生成器',
      async () => {
        const store = makeStorage();
        const keys = [];
        let succeed = false;
        const h = createHookHarness({
          sessionId: S1,
          sendText: async (text, clientMessageId) => {
            keys.push({ text, clientMessageId });
            return succeed;
          },
          online: () => true,
          storage: store,
          now: () => T0,
          makeClientMessageId: () => "od-direct-1",
        });
        let view = await mountHook(h);
        assert.equal(view.enqueue('重试要复用 id'), true);
        view = await refresh(h);
        const item = view.items[0];
        assert.equal(keys.length, 1);
        assert.equal(keys[0].clientMessageId, item.id, 'flush 用条目 id 作幂等键');

        // 手动重试两次：每次都必须带**同一个**键（服务端据此去重，不再多写一轮）。
        assert.equal(await view.retryItem(item.id), false);
        assert.equal(await view.retryItem(item.id), false);
        assert.equal(keys.length, 3);
        assert.equal(keys[1].clientMessageId, item.id);
        assert.equal(keys[2].clientMessageId, item.id);
        assert.equal(
          new Set(keys.map((entry) => entry.clientMessageId)).size,
          1,
          '重试不得换键（换键 = 声明这是一条新消息）',
        );

        // 成功后出队，键仍然不变。
        succeed = true;
        assert.equal(await view.retryItem(item.id), true);
        view = await refresh(h);
        assert.deepEqual(view.items, []);
        assert.equal(keys[3].clientMessageId, item.id);

        // 直发：不经队列，用注入的生成器现场生成一个键（只生成一次）。
        assert.equal(await view.trySendNow('直发一句'), true);
        assert.deepEqual(keys[4], {
          text: '直发一句',
          clientMessageId: 'od-direct-1',
        });
        h.runner.unmount();
      },
    );

    await testAsync(
      'C6 hook：直发失败 → enqueue 同一段文本沿用那次直发的键（补发不是新消息）',
      async () => {
        const store = makeStorage();
        const keys = [];
        let succeed = false;
        const h = createHookHarness({
          sessionId: S1,
          sendText: async (text, clientMessageId) => {
            keys.push({ text, clientMessageId });
            return succeed;
          },
          online: () => true,
          storage: store,
          now: () => T0,
          makeClientMessageId: () => 'od-direct-keep',
        });
        let view = await mountHook(h);

        assert.equal(await view.trySendNow('同一条'), false, '直发失败');
        assert.deepEqual(keys, [{ text: '同一条', clientMessageId: 'od-direct-keep' }]);

        assert.equal(view.enqueue('同一条'), true);
        view = await refresh(h);
        assert.equal(view.items.length, 1);
        assert.equal(view.items[0].id, 'od-direct-keep', '入队条目沿用直发那把键');
        // 入队触发的 flush 已经用同一把键重试过一次（失败保留）。
        assert.equal(keys.length, 2);
        assert.equal(keys[1].clientMessageId, 'od-direct-keep');
        assert.equal(
          JSON.parse(store.raw(model.outboxStorageKey(S1)))[0].id,
          'od-direct-keep',
          '存储里的 id 也是那把键（刷新后仍是同一条消息）',
        );

        succeed = true;
        await view.flush(true);
        view = await refresh(h);
        assert.deepEqual(view.items, []);
        assert.equal(keys[2].clientMessageId, 'od-direct-keep');
        assert.equal(
          new Set(keys.map((entry) => entry.clientMessageId)).size,
          1,
          '从直发到补发全程同一个幂等键',
        );
        h.runner.unmount();
      },
    );
  } finally {
    timers.restore();
  }
}

// ────────────────────────────────────────────────────────────────────────────
// ③ OutboxPanel 组件
// ────────────────────────────────────────────────────────────────────────────

function walk(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, out);
    return out;
  }
  if (typeof node !== 'object') return out;
  out.push(node);
  if (node.props?.children !== undefined) walk(node.props.children, out);
  return out;
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (typeof node === 'object' && node.props) return textOf(node.props.children);
  return '';
}

function byTestId(tree, id) {
  return walk(tree).filter((node) => node.props?.['data-testid'] === id);
}

function panelTests() {
  const reactStub = { ...React, __esModule: true, default: React };
  const panelModule = loadTsModule(resolve(here, 'OutboxPanel.tsx'), {
    react: reactStub,
    '../ui': createUiStub(React.createElement),
    '../i18n': { formatLocaleDateTime: (value) => new Date(value).toISOString() },
    './employee-outbox': model,
  });
  const OutboxPanel = panelModule.OutboxPanel;
  const noop = () => {};

  test('OutboxPanel：空队列返回 null', () => {
    assert.equal(
      OutboxPanel({
        items: [],
        sending: false,
        notice: '不该显示',
        onRetryItem: noop,
        onRemoveItem: noop,
        onRetryAll: noop,
      }),
      null,
    );
  });

  test('OutboxPanel：列表 / 徽标 / 摘要 / 时间 / 重试 / 删除 / 全部重试 / notice 的 testid', () => {
    const items = [
      { id: 'i1', sessionId: S1, text: '第一条消息', createdAt: T0 },
      { id: 'i2', sessionId: S1, text: `第二条 ${'x'.repeat(200)}`, createdAt: T0 + 1000 },
    ];
    const calls = { retry: [], remove: [], retryAll: 0 };
    const tree = OutboxPanel({
      items,
      sending: false,
      notice: '提示文案',
      onRetryItem: (id) => calls.retry.push(id),
      onRemoveItem: (id) => calls.remove.push(id),
      onRetryAll: () => {
        calls.retryAll += 1;
      },
    });
    assert.ok(tree, '有 items 必须渲染');
    assert.equal(byTestId(tree, 'employee-outbox-panel').length, 1);
    assert.equal(byTestId(tree, 'employee-outbox-count').length, 1);
    assert.equal(textOf(byTestId(tree, 'employee-outbox-count')[0]), '待发送 2');
    const rows = byTestId(tree, 'employee-outbox-item');
    assert.equal(rows.length, 2);
    assert.equal(rows[0].props['data-outbox-id'], 'i1');
    assert.equal(rows[1].props['data-outbox-id'], 'i2');
    assert.equal(byTestId(tree, 'employee-outbox-badge').length, 2);
    assert.equal(textOf(byTestId(tree, 'employee-outbox-badge')[0]), '待发送');
    const texts = byTestId(tree, 'employee-outbox-text');
    assert.equal(textOf(texts[0]), '第一条消息');
    assert.equal(textOf(texts[0]), model.outboxSummary(items[0].text));
    assert.equal(textOf(texts[1]).endsWith('…'), true, '超长摘要截断');
    assert.equal(textOf(texts[1]).length <= model.OUTBOX_SUMMARY_MAX, true);
    assert.equal(texts[1].props.title, items[1].text, '完整正文在 title');
    const times = byTestId(tree, 'employee-outbox-time');
    assert.equal(times.length, 2);
    assert.equal(times[0].props.dateTime, new Date(T0).toISOString());
    assert.ok(textOf(times[0]).length > 0, '时间应显示');
    assert.equal(textOf(byTestId(tree, 'employee-outbox-notice')[0]), '提示文案');
    assert.ok(textOf(tree).includes('恢复在线后按入队顺序自动补发'));

    const retryButtons = byTestId(tree, 'employee-outbox-retry');
    assert.equal(retryButtons.length, 2);
    retryButtons[0].props.onClick();
    assert.deepEqual(calls.retry, ['i1']);
    const removeButtons = byTestId(tree, 'employee-outbox-remove');
    assert.equal(removeButtons.length, 2);
    removeButtons[1].props.onClick();
    assert.deepEqual(calls.remove, ['i2']);
    byTestId(tree, 'employee-outbox-retry-all')[0].props.onClick();
    assert.equal(calls.retryAll, 1);
  });

  test('OutboxPanel：sending 时禁用重试类按钮；无 notice 时不渲染 notice 节点', () => {
    const items = [{ id: 'i1', sessionId: S1, text: '一条', createdAt: T0 }];
    const tree = OutboxPanel({
      items,
      sending: true,
      notice: null,
      onRetryItem: noop,
      onRemoveItem: noop,
      onRetryAll: noop,
    });
    assert.equal(byTestId(tree, 'employee-outbox-retry-all')[0].props.disabled, true);
    assert.equal(byTestId(tree, 'employee-outbox-retry')[0].props.disabled, true);
    assert.equal(byTestId(tree, 'employee-outbox-remove')[0].props.disabled, true);
    assert.equal(byTestId(tree, 'employee-outbox-notice').length, 0);
  });
}

// ────────────────────────────────────────────────────────────────────────────
// ④ 静态护栏
// ────────────────────────────────────────────────────────────────────────────

// ────────────────────────────────────────────────────────────────────────────
// ③′ employee-send-direct（C6）：直发带幂等键
// ────────────────────────────────────────────────────────────────────────────

function createSendDirectHarness() {
  const runner = makeHookRunner();
  const calls = [];
  const errors = [];
  const alive = { current: true };
  let fail = false;
  let refreshed = 0;
  const apiStub = {
    async sendMessage(sessionId, content, clientMessageId) {
      calls.push({ sessionId, content, clientMessageId });
      if (fail) throw new Error('network down');
    },
    employeeErrorMessage: (err) => `E:${err?.message ?? err}`,
  };
  const hook = loadTsModule(resolve(here, 'employee-send-direct.ts'), {
    react: makeReactStub(runner),
    './api': apiStub,
    './employee-outbox': model,
  }).useEmployeeSendDirect;
  let view = null;
  return {
    calls,
    errors,
    alive,
    get refreshed() {
      return refreshed;
    },
    setFail(value) {
      fail = value;
    },
    get view() {
      return view;
    },
    render() {
      view = runner.render(() =>
        hook({
          sessionId: S1,
          refresh: async () => {
            refreshed += 1;
          },
          onError: (message) => errors.push(message),
          alive,
        }),
      );
      return view;
    },
  };
}

async function sendDirectTests() {
  await testAsync(
    'C6 直发：调用方的键原样透传（同一条消息的重发才对得上）',
    async () => {
      const h = createSendDirectHarness();
      const send = h.render();
      assert.equal(await send('补一句', 'o1m9z3-ab12cd'), true);
      assert.deepEqual(h.calls, [
        { sessionId: S1, content: '补一句', clientMessageId: 'o1m9z3-ab12cd' },
      ]);
      assert.equal(h.refreshed, 1, '成功后刷新一次');
      // 带空白也要 trim 后再透传（不能把空白发成另一个键）。
      await send('再补', '  o1m9z3-2  ');
      assert.equal(h.calls[1].clientMessageId, 'o1m9z3-2');
    },
  );

  await testAsync(
    'C6 直发：未传/空键时现场生成合法键（不把空串当键）',
    async () => {
      const h = createSendDirectHarness();
      const send = h.render();
      await send('没有键');
      await send('空键', '');
      await send('空串键', null);
      for (const call of h.calls) {
        assert.match(
          call.clientMessageId,
          /^od[0-9a-z]+-[0-9a-z]{6}$/,
          '缺省必须生成合法幂等键',
        );
      }
      assert.equal(
        new Set(h.calls.map((call) => call.clientMessageId)).size,
        3,
        '每次直发生成独立的键（三次是不同的消息）',
      );
    },
  );

  await testAsync(
    'C6 直发：失败返回 false 并走 onError；alive=false 时不回调',
    async () => {
      const h = createSendDirectHarness();
      const send = h.render();
      h.setFail(true);
      assert.equal(await send('会失败', 'k-1'), false);
      assert.deepEqual(h.errors, ['E:network down']);
      assert.equal(h.refreshed, 0, '失败不刷新');
      h.alive.current = false;
      assert.equal(await send('仍然失败'), false);
      assert.equal(h.errors.length, 1, 'unmount 后不再回调 onError');
    },
  );
}

function sourceGuardTests() {
  test('静态护栏：纯模型零 React；hook 只注入 sendText（不 import api/electronAPI）；四字段；steer 拒绝', () => {
    const modelSrc = stripComments(readFileSync(resolve(here, 'employee-outbox.ts'), 'utf8'));
    const hookSrc = stripComments(readFileSync(resolve(here, 'useEmployeeOutbox.ts'), 'utf8'));
    const panelSrc = stripComments(readFileSync(resolve(here, 'OutboxPanel.tsx'), 'utf8'));

    assert.equal(/from\s+['"]react/.test(modelSrc), false, '纯模型不得 import react');
    assert.equal(/from\s+['"]\.\.\//.test(modelSrc), false, '纯模型不得 import 上层 ui/i18n');
    assert.equal(modelSrc.includes('electronAPI') || modelSrc.includes('acfConsole'), false, '纯模型不得碰 IPC');
    assert.ok(modelSrc.includes('try {') && modelSrc.includes('catch'), 'localStorage 读写需 try/catch');
    assert.ok(modelSrc.includes('memoryFallback'), '存储不可用需退内存兜底');
    assert.ok(modelSrc.includes("acf.employee.outbox."), '存储 key 前缀稳定');

    for (const [name, src] of [['hook', hookSrc], ['panel', panelSrc]]) {
      assert.equal(/from\s+['"][^'"]*\/api['"]/.test(src), false, `${name} 不得 import api`);
      assert.equal(src.includes('electronAPI') || src.includes('acfConsole'), false, `${name} 不得直连 IPC`);
      assert.equal(/require\(/.test(src), false, `${name} 不得 require`);
    }

    const hookImports = [...hookSrc.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(hookImports)].sort(), ['./employee-outbox', 'react'], 'hook 只依赖 react + 纯模型');
    const panelImports = [...panelSrc.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    assert.deepEqual(
      [...new Set(panelImports)].sort(),
      ['../i18n', '../ui', './employee-outbox', 'react'],
      'panel 依赖面受控',
    );
    assert.ok(panelSrc.includes("from '../ui'"), '样式走 ../ui 原语');

    const itemBlock = modelSrc.match(/export interface OutboxItem \{([\s\S]*?)\n\}/);
    assert.ok(itemBlock, '应能定位 OutboxItem 接口');
    const fields = [...itemBlock[1].matchAll(/^\s*([A-Za-z][A-Za-z0-9_]*)\??\s*:/gm)]
      .map((m) => m[1])
      .sort();
    assert.deepEqual(fields, ['createdAt', 'id', 'sessionId', 'text'], 'OutboxItem 只存四个字段');
    assert.equal(/server|approval|artifact|response|payload/i.test(itemBlock[1]), false, 'OutboxItem 不得含服务端字段');

    assert.ok(modelSrc.includes("kind !== 'followup'"), '模型必须拒绝非 followup');
    assert.ok(modelSrc.includes("'not-followup'"), '拒绝回执 reason 稳定');
    assert.ok(
      hookSrc.includes('enqueueOutbox(itemsRef.current, { sessionId: sid, text }, at)'),
      'hook 入队只传正文（缺省 followup），无 steer 入参',
    );
    assert.equal(hookSrc.includes('steerSession'), false, 'hook 不得碰 steer 通道');

    assert.ok(hookSrc.includes('busyRef'), 'hook 应有并发锁');
    assert.ok(hookSrc.includes("addEventListener('online'"), 'hook 应监听 online 事件');
    assert.ok(hookSrc.includes('clearInterval(timer)'), '定时器需清理');
    assert.ok(hookSrc.includes('mountedRef'), 'unmount 后不再 setState');
    assert.ok(hookSrc.includes('sessionId, flush'), '切会话会重读该会话队列');
  });
}

await hookTests();
await sendDirectTests();
panelTests();
sourceGuardTests();

console.log(`employee-outbox selftest ok (${passed} tests)`);
