/**
 * C1（R361）selftest：绑定持久化 + 生命周期状态机。
 *
 * 覆盖的故障形态（每条都对着一个真实会发生的坏结果）：
 *  - 未登录时发请求 → 无谓 401 / 日志噪声；
 *  - 设备已属他人却继续注册 → 服务端 409 反复重试，或更糟：覆盖绑定；
 *  - 心跳失败不退避 → 中台不可达时每秒打一次；
 *  - 节点被管理员停用（422）仍自动重试 → 永远打不通的循环；
 *  - 锁屏 / 退出登录不下线 → 服务端长时间把无人值守的设备当在线；
 *  - 退出登录把 installId/指纹一起删掉 → 下次登录变新设备（幂等失效）；
 *  - 无 safeStorage 时把令牌明文落盘 → 凭据泄漏。
 *
 * Run via: npm run test:main
 */
import * as assert from 'node:assert';
import { setSafeStorageLoader } from '../token-crypto';
import {
  bindNode,
  ensureBinding,
  generateMachineToken,
  normalizeBinding,
  readMachineToken,
  unbindNode,
  type PersonalNodeBinding,
  type PersonalNodeStoreLike,
} from './node-store';
import { PersonalNodeLifecycle, type NodeClientLike, type PersonalNodeStatus } from './lifecycle';
import type { NodeApiResult } from './node-client';

class MemoryStore implements PersonalNodeStoreLike {
  private current?: PersonalNodeBinding;

  getPersonalNode(): PersonalNodeBinding | undefined {
    return this.current ? { ...this.current } : undefined;
  }

  setPersonalNode(binding: PersonalNodeBinding): void {
    this.current = { ...binding };
  }

  clearPersonalNodeBinding(): void {
    if (!this.current) return;
    this.current = {
      installId: this.current.installId,
      fingerprint: this.current.fingerprint,
      machineTokenEnc: this.current.machineTokenEnc,
    };
  }
}

function useMockSafeStorage(): void {
  setSafeStorageLoader(() => ({
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(plain, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8'),
  }));
}

function okNode(overrides: Partial<NodeApiResult> = {}): NodeApiResult {
  return {
    ok: true,
    status: 200,
    data: {
      id: 'node-1',
      deviceFingerprint: 'desk-0123456789abcdef0123456789abcdef',
      status: 'online',
      lastHeartbeatAt: '2026-12-11T00:00:00.000Z',
      clientVersion: '1.12.3',
    },
    ...overrides,
  };
}

interface FakeTimers {
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  /** 当前挂着的定时器（按创建顺序）。 */
  pending: () => Array<{ id: number; ms: number; fn: () => void }>;
  fire: (id: number) => void;
}

function createTimers(): FakeTimers {
  let nextId = 1;
  const map = new Map<number, { id: number; ms: number; fn: () => void }>();
  return {
    setTimer: (fn, ms) => {
      const id = nextId++;
      map.set(id, { id, ms, fn });
      return id;
    },
    clearTimer: (handle) => {
      if (typeof handle === 'number') map.delete(handle);
    },
    pending: () => [...map.values()],
    fire: (id) => {
      const item = map.get(id);
      assert.ok(item, `timer ${id} 不存在`);
      map.delete(id);
      item.fn();
    },
  };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  await Promise.resolve();
}

interface Harness {
  manager: PersonalNodeLifecycle;
  store: MemoryStore;
  timers: FakeTimers;
  broadcasts: PersonalNodeStatus[];
  calls: string[];
  setSession: (userId: string | null) => void;
  setHandler: (name: keyof NodeClientLike, handler: () => Promise<NodeApiResult>) => void;
}

function createHarness(options: {
  binding?: PersonalNodeBinding;
  userId?: string | null;
  offlineNeverResolves?: boolean;
  shutdownTimeoutMs?: number;
} = {}): Harness {
  const store = new MemoryStore();
  if (options.binding) store.setPersonalNode(options.binding);
  let userId = options.userId === undefined ? '1' : options.userId;
  const timers = createTimers();
  const broadcasts: PersonalNodeStatus[] = [];
  const calls: string[] = [];

  const handlers: Record<keyof NodeClientLike, () => Promise<NodeApiResult>> = {
    register: async () => okNode({ status: 201 }),
    heartbeat: async () => okNode(),
    offline: async () => okNode(),
  };
  if (options.offlineNeverResolves) {
    handlers.offline = () => new Promise<NodeApiResult>(() => undefined);
  }

  const client: NodeClientLike = {
    register: (input) => {
      calls.push(`register:${input.deviceFingerprint}`);
      return handlers.register();
    },
    heartbeat: (input) => {
      calls.push(`heartbeat:${input.nodeId}`);
      return handlers.heartbeat();
    },
    offline: (input) => {
      calls.push(`offline:${input.nodeId}`);
      return handlers.offline();
    },
  };

  const manager = new PersonalNodeLifecycle({
    store,
    client,
    session: () => (userId ? { userId, username: `u${userId}` } : null),
    clientVersion: () => '1.12.3',
    broadcast: (status) => broadcasts.push(status),
    log: { info: () => undefined, warn: () => undefined },
    now: () => Date.parse('2026-12-11T00:00:00.000Z'),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    shutdownTimeoutMs: options.shutdownTimeoutMs ?? 3_000,
    ensureBinding: () => {
      const current = store.getPersonalNode();
      if (current) return { ok: true, binding: current };
      const created = makeBinding();
      store.setPersonalNode(created);
      return { ok: true, binding: created };
    },
    readMachineToken: () => 'a'.repeat(64),
    bindNode: (input) => bindNode(store, input),
    unbindNode: () => unbindNode(store),
  });

  return {
    manager,
    store,
    timers,
    broadcasts,
    calls,
    setSession: (next) => {
      userId = next;
    },
    setHandler: (name, handler) => {
      handlers[name] = handler;
    },
  };
}

function makeBinding(overrides: Partial<PersonalNodeBinding> = {}): PersonalNodeBinding {
  return {
    installId: '0123456789abcdef0123456789abcdef',
    fingerprint: 'desk-0123456789abcdef0123456789abcdef',
    machineTokenEnc: 'enc:ss:AAAA',
    ...overrides,
  };
}

async function main(): Promise<void> {
  // ── 0. node-store：加密往返 / 幂等 / 退出登录保留设备身份 ────────────────
  useMockSafeStorage();
  const store = new MemoryStore();
  const first = ensureBinding(store, {
    platform: 'linux',
    readFile: (path) => (path === '/etc/machine-id' ? 'machine-id-abcdef123456' : null),
  });
  assert.ok(first.ok, '有 safeStorage 时绑定必须成功');
  assert.ok(first.ok && first.binding.machineTokenEnc.startsWith('enc:ss:'));
  assert.strictEqual(readMachineToken(first.binding).length, 64);
  const token = readMachineToken(first.binding);

  const second = ensureBinding(store, {
    platform: 'linux',
    readFile: (path) => (path === '/etc/machine-id' ? 'machine-id-abcdef123456' : null),
  });
  assert.ok(second.ok);
  assert.strictEqual(second.binding.fingerprint, first.binding.fingerprint, '指纹必须稳定');
  assert.strictEqual(readMachineToken(second.binding), token, '令牌必须复用，不因重启轮换');

  bindNode(store, { nodeId: 'node-1', userId: '1', registeredAt: '2026-12-11T00:00:00.000Z' });
  assert.strictEqual(store.getPersonalNode()?.nodeId, 'node-1');
  unbindNode(store);
  const afterLogout = store.getPersonalNode();
  assert.ok(afterLogout, '退出登录不得删除设备身份');
  assert.strictEqual(afterLogout.nodeId, undefined);
  assert.strictEqual(afterLogout.userId, undefined);
  assert.strictEqual(afterLogout.fingerprint, first.binding.fingerprint);
  assert.strictEqual(readMachineToken(afterLogout), token);

  // 坏形状不采信
  assert.strictEqual(normalizeBinding({ installId: 'x', fingerprint: 'y' }), undefined);

  // 机器令牌形状
  assert.ok(/^[0-9a-f]{64}$/.test(generateMachineToken()));

  // 无 safeStorage：fail-closed，不写明文
  setSafeStorageLoader(null);
  const noKeyringStore = new MemoryStore();
  const rejected = ensureBinding(noKeyringStore, {
    platform: 'linux',
    readFile: () => 'machine-id-abcdef123456',
  });
  assert.strictEqual(rejected.ok, false, '无系统加密能力时必须拒绝注册，而不是明文落盘');
  assert.strictEqual(noKeyringStore.getPersonalNode(), undefined);
  useMockSafeStorage();

  // ── 1. 未登录：不发请求 ─────────────────────────────────────────────────
  {
    const h = createHarness({ userId: null });
    await h.manager.start();
    assert.strictEqual(h.manager.getStatus().state, 'unauthenticated');
    assert.deepStrictEqual(h.calls, []);
    assert.strictEqual(h.timers.pending().length, 0);
  }

  // ── 2. 注册 + 心跳：online + 60s 定时 ───────────────────────────────────
  {
    const h = createHarness({ binding: makeBinding() });
    await h.manager.start();
    const status = h.manager.getStatus();
    assert.strictEqual(status.state, 'online');
    assert.strictEqual(status.nodeId, 'node-1');
    assert.strictEqual(status.fingerprintTail, '89abcdef');
    assert.strictEqual(h.store.getPersonalNode()?.userId, '1');
    const timers = h.timers.pending();
    assert.strictEqual(timers.length, 1);
    assert.strictEqual(timers[0].ms, 60_000);
    assert.ok(h.broadcasts.some((s) => s.state === 'registering'));
    assert.ok(h.broadcasts.some((s) => s.state === 'online'));
  }

  // ── 3. 注册 409：conflict，不心跳、不自动重试 ──────────────────────────
  {
    const h = createHarness({ binding: makeBinding() });
    h.setHandler('register', async () => ({ ok: false, status: 409, error: 'exists' }));
    await h.manager.start();
    assert.strictEqual(h.manager.getStatus().state, 'conflict');
    assert.strictEqual(h.timers.pending().length, 0);
    assert.ok(!h.calls.some((c) => c.startsWith('heartbeat:')));
  }

  // ── 4. 跨账号：不发注册 ─────────────────────────────────────────────────
  {
    const h = createHarness({ binding: makeBinding({ userId: '2', nodeId: 'node-2' }) });
    await h.manager.start();
    assert.strictEqual(h.manager.getStatus().state, 'conflict');
    assert.deepStrictEqual(h.calls, []);
  }

  // ── 5. 心跳 422：停止重试 ───────────────────────────────────────────────
  {
    const h = createHarness({ binding: makeBinding({ userId: '1', nodeId: 'node-1' }) });
    h.setHandler('heartbeat', async () => ({ ok: false, status: 422, error: 'not found' }));
    await h.manager.start();
    assert.strictEqual(h.manager.getStatus().state, 'error');
    assert.strictEqual(h.timers.pending().length, 0);
  }

  // ── 6. 心跳失败：15s → 30s 退避 ────────────────────────────────────────
  {
    const h = createHarness({ binding: makeBinding({ userId: '1', nodeId: 'node-1' }) });
    h.setHandler('heartbeat', async () => ({ ok: false, status: 503, error: 'down' }));
    await h.manager.start();
    let timers = h.timers.pending();
    assert.strictEqual(timers.length, 1);
    assert.strictEqual(timers[0].ms, 15_000, '首次失败必须 15s 退避');

    h.timers.fire(timers[0].id);
    await flush();
    timers = h.timers.pending();
    assert.strictEqual(timers.length, 1);
    assert.strictEqual(timers[0].ms, 30_000, '第二次失败必须 30s 退避');
  }

  // ── 7. 锁屏下线 / 解锁恢复 ─────────────────────────────────────────────
  {
    const h = createHarness({ binding: makeBinding({ userId: '1', nodeId: 'node-1' }) });
    await h.manager.start();
    assert.strictEqual(h.manager.getStatus().state, 'online');

    await h.manager.suspend('lock-screen');
    assert.ok(h.calls.includes('offline:node-1'));
    assert.strictEqual(h.manager.getStatus().state, 'offline');
    assert.strictEqual(h.timers.pending().length, 0, '锁屏必须暂停心跳');

    h.manager.resume('unlock-screen');
    await flush();
    assert.strictEqual(h.manager.getStatus().state, 'online');
    assert.strictEqual(h.timers.pending().length, 1);
  }

  // ── 8. 退出登录：下线 + 清归属 + 保留设备身份 ──────────────────────────
  {
    const h = createHarness({ binding: makeBinding({ userId: '1', nodeId: 'node-1' }) });
    await h.manager.start();
    await h.manager.onLogout();
    assert.ok(h.calls.includes('offline:node-1'));
    assert.strictEqual(h.manager.getStatus().state, 'unauthenticated');
    assert.strictEqual(h.store.getPersonalNode()?.nodeId, undefined);
    assert.strictEqual(h.store.getPersonalNode()?.fingerprint, makeBinding().fingerprint);
    assert.strictEqual(h.timers.pending().length, 0);
  }

  // ── 9. 注册 401：转未登录 ───────────────────────────────────────────────
  {
    const h = createHarness({ binding: makeBinding() });
    h.setHandler('register', async () => ({ ok: false, status: 401, unauthorized: true }));
    await h.manager.start();
    assert.strictEqual(h.manager.getStatus().state, 'unauthenticated');
  }

  // ── 10. 退出应用：下线挂起时也必须在上限内返回 ─────────────────────────
  {
    const h = createHarness({
      binding: makeBinding({ userId: '1', nodeId: 'node-1' }),
      offlineNeverResolves: true,
      shutdownTimeoutMs: 20,
    });
    const startedAt = Date.now();
    await h.manager.shutdown();
    const elapsed = Date.now() - startedAt;
    assert.ok(h.calls.includes('offline:node-1'));
    assert.ok(elapsed < 1_000, `shutdown 必须被硬超时截断（实际 ${elapsed}ms）`);
  }

  // ── 11. 广播只含白名单字段 ─────────────────────────────────────────────
  {
    const h = createHarness({ binding: makeBinding() });
    await h.manager.start();
    for (const status of h.broadcasts) {
      assert.deepStrictEqual(
        Object.keys(status).sort(),
        ['clientVersion', 'fingerprintTail', 'lastError', 'lastHeartbeatAt', 'nodeId', 'state'],
      );
      assert.ok(!JSON.stringify(status).includes('enc:ss:'), '广播不得携带令牌信封');
      assert.ok(!JSON.stringify(status).includes('machineToken'), '广播不得携带令牌字段');
    }
  }

  console.log('personal-node selftest: all assertions passed (store, lifecycle, backoff, offline)');
}

void main();
