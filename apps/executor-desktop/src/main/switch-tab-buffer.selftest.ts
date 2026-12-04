/**
 * R23：preload switch-tab 早到消息缓冲的行为面。
 *
 * 真机背景：新建主窗时主进程 did-finish-load 后立即 send，仍可能早于 React 的
 * onSwitchTab 订阅；preload 顶层的 createSwitchTabBuffer 必须把这条消息留到
 * 订阅时补投，且只投一次、只留最后一条、有订阅者时直接分发。
 *
 * Run via: npm run test:main
 */
import * as assert from 'node:assert';
import { createSwitchTabBuffer } from './switch-tab-buffer';

function collect(buffer: ReturnType<typeof createSwitchTabBuffer<unknown>>) {
  const seen: unknown[] = [];
  const unsubscribe = buffer.subscribe((raw) => seen.push(raw));
  return { seen, unsubscribe };
}

function main(): void {
  // ① 订阅前到达 → 订阅时补投一次。
  {
    const buffer = createSwitchTabBuffer<unknown>();
    const early = { tab: 'history', historyExecutionId: 'exec-early' };
    buffer.push(early);
    const first = collect(buffer);
    assert.deepStrictEqual(first.seen, [early], 'R23: 订阅前的 switch-tab 必须在订阅时补投');
    // 同一条消息不得被第二个订阅者再次消费（缓冲已在补投前清空）。
    const second = collect(buffer);
    assert.deepStrictEqual(second.seen, [], 'R23: 早到消息只能消费一次');
    first.unsubscribe();
    second.unsubscribe();
  }

  // ② 订阅前的多条只留最后一条（深链是「当前目标」，不是消息队列）。
  {
    const buffer = createSwitchTabBuffer<unknown>();
    buffer.push({ tab: 'history', historyExecutionId: 'old' });
    buffer.push({ tab: 'history', historyExecutionId: 'latest' });
    const { seen, unsubscribe } = collect(buffer);
    assert.deepStrictEqual(seen, [{ tab: 'history', historyExecutionId: 'latest' }],
      'R23: 早到缓冲只保留最后一条，避免旧深链覆盖新目标');
    unsubscribe();
  }

  // ③ 已有订阅者时实时分发，且不给后来订阅者补投。
  {
    const buffer = createSwitchTabBuffer<unknown>();
    const first = collect(buffer);
    buffer.push('history');
    assert.deepStrictEqual(first.seen, ['history'], 'R23: 有订阅者时必须实时分发');
    const second = collect(buffer);
    assert.deepStrictEqual(second.seen, [], 'R23: 已实时分发过的消息不得补投给新订阅者');
    first.unsubscribe();
    second.unsubscribe();
  }

  // ④ 退订后新消息重新进入缓冲（窗口重载/重新订阅是真实存在的路径）。
  {
    const buffer = createSwitchTabBuffer<unknown>();
    const first = collect(buffer);
    first.unsubscribe();
    buffer.push('config');
    const second = collect(buffer);
    assert.deepStrictEqual(second.seen, ['config'], 'R23: 退订后到达的消息应为下一次订阅保留');
    second.unsubscribe();
  }

  // ⑤ 值本身是 null 也不能被当成「无待投」（IPC 载荷可以为 null）。
  {
    const buffer = createSwitchTabBuffer<unknown>();
    buffer.push(null);
    const { seen, unsubscribe } = collect(buffer);
    assert.deepStrictEqual(seen, [null], 'R23: null 载荷同样要补投，不能与空缓冲混淆');
    unsubscribe();
  }

  // ⑥ push 时快照分发：某订阅者在本轮回调里退订另一订阅者，本轮仍应送达
  //    （同一消息对所有当前订阅者一致），下一轮才不再送达。
  {
    const buffer = createSwitchTabBuffer<unknown>();
    const seenA: unknown[] = [];
    const seenB: unknown[] = [];
    let unsubB = () => {};
    buffer.subscribe((raw) => { seenA.push(raw); unsubB(); });
    unsubB = buffer.subscribe((raw) => seenB.push(raw));
    buffer.push('apps');
    assert.deepStrictEqual(seenA, ['apps'], 'R23: 首个订阅者收到本轮消息');
    assert.deepStrictEqual(seenB, ['apps'], 'R23: 本轮快照分发不得因中途退订丢消息');
    buffer.push('console');
    assert.deepStrictEqual(seenA, ['apps', 'console'], 'R23: 退订后首订阅者仍可继续收');
    assert.deepStrictEqual(seenB, ['apps'], 'R23: 已退订的订阅者下一轮不再收到');
  }

  console.log('switch-tab-buffer selftest: early buffer / single-consume / live fan-out passed');
}

main();
