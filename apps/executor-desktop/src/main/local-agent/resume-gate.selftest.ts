/** 冷恢复并发闸自检：20 会话真实落盘 + 假 LLM，钉住峰值并发/逐轮收敛/排队序号/取消排队项。 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronLog = require('electron-log') as { transports?: any; default?: any };
{
  const lg = electronLog.default ?? electronLog;
  lg.transports.file.resolvePathFn = () => '/tmp/acf-local-resume-gate-selftest.log';
  lg.transports.file.level = false;
  lg.transports.console.level = false;
}
import type { LlmClient } from '../agent/runtime';
import { LocalSessionStore } from './session-store';
import {
  LocalWorkbenchService,
  MAX_LOCAL_CONCURRENT_RUNS,
  type LocalServiceConfigStore,
} from './service';
import { setSafeStorageLoader, type SafeStorageLike } from '../token-crypto';
import type { LocalSession } from './types';

const PLAN = JSON.stringify({
  files: [
    { path: 'out.txt', content: 'fine' },
    { path: 'verify.js', content: "if (require('fs').readFileSync('out.txt','utf8') !== 'fine') process.exit(2);" },
  ],
  entry: { interpreter: 'node', path: 'verify.js' },
  notes: 'resume gate selftest',
});

function memoryConfig(): LocalServiceConfigStore {
  return {
    get: (key: string) => key === 'agentPermissionProfile' ? 'standard' : undefined,
    getLocalAgentProviders: () => [],
    setLocalAgentProviders: () => undefined,
  } as unknown as LocalServiceConfigStore;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(10);
  }
  throw new Error(`waitUntil timeout: ${label}`);
}

async function queuedRows(store: LocalSessionStore): Promise<LocalSession[]> {
  const rows = await store.list();
  return rows
    .filter((row) => row.status === 'queued' && row.resumeState === 'queued')
    .sort((a, b) => (a.resumeQueuePosition ?? 0) - (b.resumeQueuePosition ?? 0));
}

/** R29：遗留 queued 重启收敛 + queued 追发消息进本轮 prompt + 重复收敛不双起（真实 LocalSessionStore）。 */
async function queuedRestartCase(base: string): Promise<void> {
  const root = path.join(base, 'queued-restart');
  const store = new LocalSessionStore(root);
  const ws = fs.mkdtempSync(path.join(base, 'ws-queued-restart-'));
  const timestamp = '2026-01-01T00:00:00.000Z';
  const goal = (id: string) => `产出 out.txt ${id}`;
  const queuedSeed = (id: string, position: number): LocalSession => ({
    id,
    title: id,
    goal: goal(id),
    workspaceRoot: ws,
    status: 'queued',
    createdAt: timestamp,
    updatedAt: timestamp,
    model: 'fake-model',
    resumeState: 'queued',
    resumeQueuePosition: position,
    resumeQueueTotal: 3,
    steps: [{ seq: 1, kind: 'user', summary: goal(id), detail: goal(id), timestamp }],
    approvals: [],
  });
  const q1 = queuedSeed('queued-01', 1);
  q1.steps.push({ seq: 2, kind: 'user', summary: '排队时追加的消息', detail: '排队时追加的消息', timestamp });
  await store.save(q1);
  await store.save(queuedSeed('queued-02', 2));
  await store.save(queuedSeed('queued-03', 3));

  const prompts: string[] = [];
  let releaseGate!: () => void;
  const gate = new Promise<void>((resolve) => { releaseGate = resolve; });
  let gatedCalls = 0;
  const llm: LlmClient = {
    chat: async ({ messages }) => {
      prompts.push(messages.map((m) => String(m.content)).join('\n'));
      if (gatedCalls < MAX_LOCAL_CONCURRENT_RUNS) {
        gatedCalls += 1;
        await gate;
      }
      return { ok: true, content: PLAN };
    },
  };
  const service = new LocalWorkbenchService({
    store, configStore: memoryConfig(), llmFactory: () => llm, approvalRequired: false,
  });

  const changed = await service.reconcileStaleSessions();
  assert.deepEqual(changed.map((s) => s.id).sort(), ['queued-01', 'queued-02', 'queued-03'],
    '重启遗留的 queued 必须被重新认领，不能 changed=0');
  assert.ok(changed.every((s) => s.status === 'queued' || s.status === 'running'));
  // 只放 2 个起跑；第 3 个按原 FIFO 顺序留队，位置/总数重排为 1/1。
  await waitUntil(async () => {
    const rows = await queuedRows(store);
    return rows.length === 1 && rows[0].id === 'queued-03'
      && rows[0].resumeQueuePosition === 1 && rows[0].resumeQueueTotal === 1;
  }, '重启后遗留 queued 重新排队');

  // 重复收敛：进程内已认领的 queued 不得再次入队/双起。
  assert.equal((await service.reconcileStaleSessions()).length, 0, '重复 reconcile 不得二次认领 queued');

  // queued 时追发消息：落盘为 user step，状态/位置/总数不变（仍排队，不插队）。
  const sent = await service.sendMessage({
    id: 'queued-03', message: '排队追发的消息', injectedMessages: ['排队追加上下文'],
  });
  assert.equal(sent.status, 'queued', 'queued 时追发消息仍保持排队语义');
  assert.equal(sent.resumeState, 'queued');
  assert.equal(sent.resumeQueuePosition, 1);
  assert.equal(sent.resumeQueueTotal, 1);
  assert.ok(sent.steps.some((step) => step.kind === 'user' && step.detail === '排队追发的消息'),
    'queued 追发消息必须落盘为 user step');
  assert.equal((await service.reconcileStaleSessions()).length, 0, '追发后 reconcile 仍不得二次入队');

  releaseGate();
  await waitUntil(async () => {
    const rows = await store.list();
    return rows.length === 3 && rows.every((row) => row.status === 'succeeded');
  }, '重启 queued 全部收敛起跑');
  const finalRows = await store.list();
  assert.ok(finalRows.every((row) => row.resumeState === undefined), '终态不得残留排队标记');

  // 每条会话的 SOP prompt 恰好一次（单次起跑）；排队追发的新 user step 进入该轮 prompt。
  const sopPrompts = (id: string) => prompts.filter((p) => p.includes(goal(id)));
  for (const id of ['queued-01', 'queued-02', 'queued-03']) {
    assert.equal(sopPrompts(id).length, 1, `${id} 只能起跑一轮（不得双起）`);
  }
  assert.equal(sopPrompts('queued-01')[0].split('排队时追加的消息').length - 1, 1,
    '重启前 queued 时追发的消息必须进入该轮 prompt 且只出现一次');
  const q3Prompt = sopPrompts('queued-03')[0];
  assert.equal(q3Prompt.split('排队追发的消息').length - 1, 1,
    'queued 时追发的 user step 必须进入该轮 prompt 且只出现一次');
  assert.equal(q3Prompt.split('排队追加上下文').length - 1, 1,
    'queued 时追发的文件上下文必须进入该轮 prompt 且只出现一次');

  // 无 provider：遗留 queued 仍被认领（changed=1）但保持 queued 等配置；重跑不重复认领。
  const root2 = path.join(base, 'queued-no-provider');
  const store2 = new LocalSessionStore(root2);
  const ws2 = fs.mkdtempSync(path.join(base, 'ws-queued-no-provider-'));
  const np = queuedSeed('queued-np', 1);
  np.workspaceRoot = ws2;
  np.resumeQueueTotal = 1;
  await store2.save(np);
  const svc2 = new LocalWorkbenchService({ store: store2, configStore: memoryConfig() });
  const npChanged = await svc2.reconcileStaleSessions();
  assert.deepEqual(npChanged.map((s) => s.id), ['queued-np'], '无 provider 也要认领遗留 queued');
  assert.equal((await store2.get('queued-np'))?.status, 'queued', '无 provider 时保持 queued');
  assert.equal((await svc2.reconcileStaleSessions()).length, 0, '无 provider 二次 reconcile 不得重复认领');
}

async function main(): Promise<void> {
  setSafeStorageLoader(() => ({
    isEncryptionAvailable: () => true,
    encryptString: (p) => Buffer.from(`enc:${p}`, 'utf8'),
    decryptString: (b) => b.toString('utf8').slice(4),
  } as SafeStorageLike));

  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'local-resume-gate-'));
  try {
    assert.equal(MAX_LOCAL_CONCURRENT_RUNS, 2);

    let activeLlmCalls = 0;
    let peakLlmCalls = 0;
    const llm: LlmClient = {
      chat: async () => {
        activeLlmCalls += 1;
        peakLlmCalls = Math.max(peakLlmCalls, activeLlmCalls);
        try {
          await sleep(35);
          return { ok: true, content: PLAN };
        } finally {
          activeLlmCalls -= 1;
        }
      },
    };

    const seed: LocalSession[] = [];
    for (let i = 0; i < 20; i += 1) {
      const workspaceRoot = fs.mkdtempSync(path.join(base, `ws-${String(i).padStart(2, '0')}-`));
      const timestamp = '2026-01-01T00:00:00.000Z';
      const goal = `产出 out.txt #${i}`;
      seed.push({
        id: `resume-${String(i).padStart(2, '0')}`,
        title: goal,
        goal,
        workspaceRoot,
        status: 'running',
        createdAt: timestamp,
        updatedAt: timestamp,
        model: 'fake-model',
        steps: [{ seq: 1, kind: 'user', summary: goal, detail: goal, timestamp }],
        approvals: [],
      });
    }

    const store = new LocalSessionStore(base);
    for (const session of seed) await store.save(session);
    const service = new LocalWorkbenchService({
      store, configStore: memoryConfig(), llmFactory: () => llm, approvalRequired: false,
    });

    const changed = await service.reconcileStaleSessions();
    assert.equal(changed.length, 20, '20 个活跃会话都应被收敛');
    assert.ok(changed.every((session) => session.status === 'queued' || session.status === 'running'));

    // 冷恢复只放 2 个起跑，其余必须是带连续序号的 queued。
    await waitUntil(async () => {
      const rows = await queuedRows(store);
      return rows.length === 20 - MAX_LOCAL_CONCURRENT_RUNS
        && rows.every((row, index) => row.resumeQueuePosition === index + 1 && row.resumeQueueTotal === rows.length);
    }, '冷恢复排队序号收敛');
    const beforeCancel = await queuedRows(store);
    assert.deepEqual(
      beforeCancel.map((row) => row.resumeQueuePosition),
      Array.from({ length: 18 }, (_, index) => index + 1),
      '排队序号必须单调且连续',
    );

    // 取消队首排队项：不得吞掉后续项，也不得让队列永久停摆。
    const cancelId = beforeCancel[0].id;
    const cancelled = await service.cancel(cancelId);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.resumeState, undefined);
    await waitUntil(async () => {
      const rows = await queuedRows(store);
      return rows.length === 17
        && rows.every((row, index) => row.resumeQueuePosition === index + 1 && row.resumeQueueTotal === 17);
    }, '取消后排队序号重排');

    await waitUntil(async () => {
      const rows = await store.list();
      return rows.length === 20 && rows.every((row) => ['succeeded', 'cancelled'].includes(row.status));
    }, '20 个会话全部收敛');

    const finalRows = await store.list();
    assert.equal(finalRows.filter((row) => row.status === 'succeeded').length, 19);
    assert.equal(finalRows.filter((row) => row.status === 'cancelled').length, 1);
    assert.equal(finalRows.some((row) => row.status === 'failed'), false,
      finalRows.filter((row) => row.status === 'failed').map((row) => `${row.id}: ${row.error}`).join('; '));
    assert.ok(finalRows.every((row) => row.resumeState === undefined), '终态不得残留排队标记');
    assert.ok(peakLlmCalls <= MAX_LOCAL_CONCURRENT_RUNS,
      `峰值 LLM 并发 ${peakLlmCalls} 超过上限 ${MAX_LOCAL_CONCURRENT_RUNS}`);
    assert.equal(await service.waitForRun(cancelId).then((s) => s.status), 'cancelled');
    assert.equal((await queuedRows(store)).length, 0, '队列必须排空');

    await queuedRestartCase(base);
    console.log('local-agent/resume-gate selftest ok');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
    setSafeStorageLoader(null);
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
