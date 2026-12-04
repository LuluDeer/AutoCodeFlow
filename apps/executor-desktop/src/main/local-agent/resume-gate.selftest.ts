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

    console.log('local-agent/resume-gate selftest ok');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
    setSafeStorageLoader(null);
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
