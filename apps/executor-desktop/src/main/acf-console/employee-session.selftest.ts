/**
 * employee-session.selftest.ts — 桌面员工会话 nodeId 接线的轻量自检。
 *
 * 无 electron / 无 tsc / 无真网：状态源与 POST 全部注入假实现。
 * 运行：随 tsconfig.selftest.json 编译后
 *   node dist-selftest/acf-console/employee-session.selftest.js
 */
import assert from 'node:assert/strict';
import {
  resolveNodeIdForSession,
  startEmployeeSession,
  type EmployeeSessionDeps,
} from './employee-session';
import type { PersonalNodeStatus } from '../personal-node/lifecycle';
import type { PersonalNodeBinding } from '../personal-node/node-store';
import type { AcfResult } from './types';

const UUID_NODE = '9f8e7d6c-5b4a-4321-8fed-1234567890ab';
const LONG_NODE = 'a'.repeat(64);
const EMPLOYEE_ID = '11111111-2222-4333-8444-555555555555';
const STALE_ERROR = '本机节点已不可用（可能被管理员停用），请联系管理员或重连';
const CONFLICT_ERROR = '该设备已绑定其他账号，请用原账号登录或联系管理员解绑';

let cases = 0;
function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      cases += 1;
      console.log(`  ok  ${name}`);
    });
}

function statusView(overrides: Partial<PersonalNodeStatus> = {}): PersonalNodeStatus {
  return {
    state: 'online',
    nodeId: UUID_NODE,
    fingerprintTail: 'abcdef12',
    lastHeartbeatAt: '2026-12-14T00:00:00.000Z',
    lastError: null,
    clientVersion: '1.12.3',
    ...overrides,
  };
}

function bindingView(overrides: Partial<PersonalNodeBinding> = {}): PersonalNodeBinding {
  return {
    installId: 'a'.repeat(32),
    fingerprint: `desk-${'b'.repeat(32)}`,
    nodeId: UUID_NODE,
    userId: '42',
    machineTokenEnc: 'enc:ss:ciphertext',
    ...overrides,
  };
}

interface RecordedCall {
  path: string;
  body: Record<string, unknown>;
}

interface HarnessOptions {
  status?: PersonalNodeStatus | null;
  binding?: PersonalNodeBinding;
  /** true = 主进程读不到 personalNode 绑定（未绑定 / 已退出登录）。 */
  unbound?: boolean;
  reply?: AcfResult<unknown>;
}

function harness(options: HarnessOptions = {}): { deps: EmployeeSessionDeps; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const deps: EmployeeSessionDeps = {
    status: () => (options.status === undefined ? statusView() : options.status),
    binding: () => (options.unbound ? undefined : (options.binding ?? bindingView())),
    post: async (path, body) => {
      calls.push({ path, body });
      if (options.reply) return options.reply as AcfResult<never>;
      return {
        ok: true,
        data: {
          sessionId: 's-1',
          threadId: 't-1',
          status: 'pending',
          kind: 'employee_chat',
          employee: { id: EMPLOYEE_ID, name: '员工', version: 1 },
        },
      };
    },
  };
  return { deps, calls };
}

async function run(): Promise<void> {
  console.log('employee-session selftest');

  // ── 纯判据：全量 nodeId 原样透出，不被跨桥的 8 位截断污染 ──────────
  await check('online + 绑定 → nodeId 为绑定里的全量值（不截 8 位）', () => {
    const verdict = resolveNodeIdForSession({
      status: statusView({ nodeId: LONG_NODE }),
      binding: bindingView({ nodeId: LONG_NODE }),
    });
    assert.deepEqual(verdict, { nodeId: LONG_NODE });
    assert.equal(verdict.nodeId?.length, 64);
  });

  await check('未绑定 / 状态未安装 → 省略 nodeId', () => {
    assert.deepEqual(
      resolveNodeIdForSession({ status: statusView(), binding: undefined }),
      {},
    );
    assert.deepEqual(resolveNodeIdForSession({ status: null, binding: bindingView() }), {});
  });

  await check('状态非 active（idle/registering/offline/unauthenticated）→ 省略 nodeId', () => {
    for (const state of ['idle', 'registering', 'offline', 'unauthenticated'] as const) {
      const verdict = resolveNodeIdForSession({
        status: statusView({ state, nodeId: UUID_NODE }),
        binding: bindingView(),
      });
      assert.deepEqual(verdict, {}, `state=${state}`);
    }
  });

  await check('conflict / error(已绑定) → fail-closed，返回既有口径错误', () => {
    assert.deepEqual(
      resolveNodeIdForSession({ status: statusView({ state: 'conflict' }), binding: bindingView() }),
      { error: CONFLICT_ERROR },
    );
    assert.deepEqual(
      resolveNodeIdForSession({ status: statusView({ state: 'error', lastError: STALE_ERROR }), binding: bindingView() }),
      { error: STALE_ERROR },
    );
  });

  await check('error 但未绑定 → 省略 nodeId（不伪造失效绑定）', () => {
    assert.deepEqual(
      resolveNodeIdForSession({ status: statusView({ state: 'error', lastError: STALE_ERROR }), binding: undefined }),
      {},
    );
  });

  // ── 请求体：有 nodeId 时注入；无绑定时省略；错误路径零二次请求 ───────
  await check('有 nodeId → POST body 含全量 nodeId，路径与 prompt/title 正确', async () => {
    const { deps, calls } = harness();
    const result = await startEmployeeSession(
      { employeeId: EMPLOYEE_ID, prompt: '  复盘季度报表  ', title: '  Q4  ' },
      deps,
    );
    assert.equal(result.ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].path, `/api/employee-desk/${EMPLOYEE_ID}/sessions`);
    assert.equal(calls[0].body.nodeId, UUID_NODE);
    assert.equal(calls[0].body.prompt, '复盘季度报表');
    assert.equal(calls[0].body.title, 'Q4');
  });

  await check('无绑定 → POST body 不含 nodeId 键（旧行为）', async () => {
    const { deps, calls } = harness({ unbound: true });
    const result = await startEmployeeSession({ employeeId: EMPLOYEE_ID, prompt: '继续' }, deps);
    assert.equal(result.ok, true);
    assert.equal(calls.length, 1);
    assert.equal('nodeId' in calls[0].body, false);
    assert.deepEqual(calls[0].body, { prompt: '继续' });
  });

  await check('状态非 active → 带绑定也省略 nodeId', async () => {
    const { deps, calls } = harness({ status: statusView({ state: 'offline' }) });
    const result = await startEmployeeSession({ employeeId: EMPLOYEE_ID, prompt: '继续' }, deps);
    assert.equal(result.ok, true);
    assert.equal('nodeId' in calls[0].body, false);
  });

  await check('绑定失效 → 零 POST、错误原样返回，会话不创建也不静默降级', async () => {
    const conflict = harness({ status: statusView({ state: 'conflict' }), binding: bindingView() });
    const r1 = await startEmployeeSession({ employeeId: EMPLOYEE_ID, prompt: '继续' }, conflict.deps);
    assert.deepEqual(r1, { ok: false, error: CONFLICT_ERROR });
    assert.equal(conflict.calls.length, 0);

    const stale = harness({
      status: statusView({ state: 'error', lastError: STALE_ERROR }),
      binding: bindingView(),
    });
    const r2 = await startEmployeeSession({ employeeId: EMPLOYEE_ID, prompt: '继续' }, stale.deps);
    assert.deepEqual(r2, { ok: false, error: STALE_ERROR });
    assert.equal(stale.calls.length, 0);
  });

  await check('服务端拒绝 403 → 错误原样返回，不去掉 nodeId 重试', async () => {
    const { deps, calls } = harness({
      reply: { ok: false, error: '节点不可用于当前用户' },
    });
    const result = await startEmployeeSession({ employeeId: EMPLOYEE_ID, prompt: '继续' }, deps);
    assert.deepEqual(result, { ok: false, error: '节点不可用于当前用户' });
    assert.equal(calls.length, 1, '失败后不得有第二次「无 nodeId」请求');
    assert.equal(calls[0].body.nodeId, UUID_NODE);
  });

  await check('渲染层传入的伪造 nodeId 不进 body（只信主进程绑定）', async () => {
    const { deps, calls } = harness();
    const result = await startEmployeeSession(
      { employeeId: EMPLOYEE_ID, prompt: '继续', ...({ nodeId: 'attacker-node' } as Record<string, unknown>) } as never,
      deps,
    );
    assert.equal(result.ok, true);
    assert.equal(calls[0].body.nodeId, UUID_NODE);
  });

  await check('prompt 非法 → 零 POST', async () => {
    for (const prompt of ['', '   ', 'x'.repeat(4_001)]) {
      const { deps, calls } = harness();
      const result = await startEmployeeSession({ employeeId: EMPLOYEE_ID, prompt }, deps);
      assert.equal(result.ok, false);
      assert.equal(calls.length, 0);
    }
  });

  console.log(`employee-session selftest ok (${cases} cases)`);
}

void run().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
