import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalSessionStore } from './session-store';
import { runLocalSession, buildLocalSop } from './runner';
import { LocalWorkbenchService, type LocalServiceConfigStore } from './service';
import type { LocalAgentProviderRecord } from './provider';
import type { LocalSession } from './types';
import type { LlmClient } from '../agent/runtime';

const RECONCILED_HINT = '执行器已重启，可续跑';
const RECONCILED_DETAIL =
  `执行器已重启，已保留步骤与审批单，可续跑 / Executor restarted; steps and approvals are preserved. ${RECONCILED_HINT}`;

const RESUME_PLAN = JSON.stringify({
  files: [
    { path: 'main.js', content: "require('fs').writeFileSync('out.txt', 'resume-ok');\n" },
    {
      path: 'verify.js',
      content: "if (require('fs').readFileSync('out.txt', 'utf8') !== 'resume-ok') process.exit(2);\n",
    },
  ],
  entry: { interpreter: 'node', path: 'main.js' },
  notes: 'consistency selftest resume',
});

const fakeLlm: LlmClient = {
  chat: async () => ({ ok: true, content: RESUME_PLAN }),
};

class MemoryConfigStore implements LocalServiceConfigStore {
  private readonly values = new Map<string, unknown>();
  constructor(private readonly providers: LocalAgentProviderRecord[] = []) {}
  get(key: string): unknown { return this.values.get(key); }
  set(key: string, value: unknown): void { this.values.set(key, value); }
  getLocalAgentProviders(): LocalAgentProviderRecord[] {
    return this.providers;
  }
  setLocalAgentProviders(providers: LocalAgentProviderRecord[]): void {
    this.providers.splice(0, this.providers.length, ...providers);
  }
}

function makeSession(id: string, workspaceRoot: string, status: 'running' | 'waiting_approval'): LocalSession {
  const timestamp = new Date().toISOString();
  return {
    id,
    title: '一致性自检会话',
    goal: '验证重启后可续跑',
    workspaceRoot,
    status,
    createdAt: timestamp,
    updatedAt: timestamp,
    model: 'fake-model',
    runEpoch: 1,
    steps: [
      {
        seq: 1,
        stepId: 'step-1',
        kind: 'user',
        summary: '验证重启后可续跑',
        detail: '验证重启后可续跑',
        timestamp,
      },
      {
        seq: 2,
        stepId: 'step-2',
        kind: 'system',
        summary: '前置步骤',
        detail: '重启前已完成，必须保留',
        timestamp,
      },
    ],
    approvals: [{
      key: 'trial-1',
      title: '执行本地代码前确认',
      detail: '保留审批单',
      createdAt: timestamp,
      status: 'pending',
      tool: 'local.trialRun',
    }],
  };
}

function assertNoConclusion(session: LocalSession | null, label: string): void {
  assert.ok(session, label);
  assert.equal(session.steps.some((s) => s.kind === 'assistant'), false, `${label}: 不应写结论`);
  assert.equal(session.lastFailure, undefined, `${label}: 不应写失败结论`);
}

async function cancelRaceCase(base: string): Promise<void> {
  const store = new LocalSessionStore(path.join(base, 'cancel-race'));
  const ws = fs.mkdtempSync(path.join(base, 'cancel-race-ws-'));
  const id = 'cancel-race-session';
  const initial = makeSession(id, ws, 'running');
  initial.runEpoch = 7;
  await store.save(initial);

  let releaseLlm!: () => void;
  const gate = new Promise<void>((resolve) => { releaseLlm = resolve; });
  let llmStarted!: () => void;
  const llmEntered = new Promise<void>((resolve) => { llmStarted = resolve; });
  let llmCalls = 0;
  const slowLlm: LlmClient = {
    chat: async () => {
      llmCalls += 1;
      llmStarted();
      await gate;
      return { ok: true, content: 'cancel-race' };
    },
  };

  const runnerDone = runLocalSession(id, {
    store,
    llm: slowLlm,
    approvalRequired: false,
    sop: buildLocalSop(initial),
  });
  await llmEntered;

  const service = new LocalWorkbenchService({
    store,
    llmFactory: () => fakeLlm,
    approvalRequired: false,
    configStore: new MemoryConfigStore(),
  });
  const cancelled = await service.cancel(id);
  assert.equal(cancelled.status, 'cancelled', 'cancel 应写入终态');
  assert.equal(cancelled.runEpoch, 8, 'cancel 应递增 epoch');
  releaseLlm();

  const runnerResult = await runnerDone;
  const final = await store.get(id);
  assert.equal(final?.status, 'cancelled', 'runner 的终态写入不得覆盖 cancelled');
  assert.equal(runnerResult.status, 'cancelled', 'stale 写入应返回最新会话');
  assert.equal(final?.steps.some((s) => s.kind === 'assistant'), false, '取消后不得落结论');
  assert.equal(llmCalls > 0, true, 'race 必须真的进入 LLM 调用');
}

async function restartQueuedCase(base: string): Promise<void> {
  const root = path.join(base, 'restart-queued');
  const ws = fs.mkdtempSync(path.join(base, 'restart-ws-'));
  const store = new LocalSessionStore(root);
  const id = 'restart-queued-session';
  await store.save(makeSession(id, ws, 'running'));

  const service = new LocalWorkbenchService({
    store,
    configStore: new MemoryConfigStore(),
  });
  const changed = await service.reconcileStaleSessions();
  assert.equal(changed.length, 1, 'running 会话应被收敛');
  const session = await store.get(id);
  assert.equal(session?.status, 'queued', '重启后应为 queued');
  assert.equal(session?.steps.length >= 3, true, 'steps 应保留并追加 system step');
  assert.equal(
    session?.steps[session.steps.length - 1]?.detail ?? '',
    RECONCILED_DETAIL,
    'system step 应标注可续跑',
  );
  assert.equal(session?.approvals[0]?.status, 'pending', '审批单应保留');
  assert.equal(session?.lastFailure, undefined, 'queued 不得写失败结论');
  assert.equal(session?.error === RECONCILED_HINT || session?.error === undefined, true, '错误字段不应写 executor_restart');
}

async function autoResumeCase(base: string): Promise<void> {
  const root = path.join(base, 'auto-resume');
  const ws = fs.mkdtempSync(path.join(base, 'auto-resume-ws-'));
  const store = new LocalSessionStore(root);
  const id = 'auto-resume-session';
  await store.save(makeSession(id, ws, 'running'));

  let llmCalls = 0;
  const service = new LocalWorkbenchService({
    store,
    configStore: new MemoryConfigStore(),
    llmFactory: () => ({
      chat: async () => {
        llmCalls += 1;
        return { ok: true, content: RESUME_PLAN };
      },
    }),
    approvalRequired: false,
  });
  const changed = await service.reconcileStaleSessions();
  assert.equal(changed.length, 1, 'running 会话应被收敛');
  const resumed = await service.waitForRun(id);
  assert.equal(llmCalls > 0, true, '有 provider 时应自动续跑并真的调用 LLM');
  assert.equal(resumed.status, 'succeeded', '续跑应产出新结论');
  const steps = resumed.steps;
  assert.equal(steps[0]?.summary, '验证重启后可续跑', 'goal 应从 session 恢复');
  assert.equal(steps[steps.length - 1]?.kind, 'assistant', '应产出新的结论步骤');
  assert.equal((resumed.runEpoch ?? 0) >= 2, true, '续跑应递增 runEpoch');
}

async function noProviderCase(base: string): Promise<void> {
  const root = path.join(base, 'no-provider');
  const ws = fs.mkdtempSync(path.join(base, 'no-provider-ws-'));
  const store = new LocalSessionStore(root);
  const id = 'no-provider-session';
  await store.save(makeSession(id, ws, 'waiting_approval'));

  const service = new LocalWorkbenchService({
    store,
    configStore: new MemoryConfigStore(),
  });
  const changed = await service.reconcileStaleSessions();
  assert.equal(changed.length, 1);
  const session = await store.get(id);
  assert.equal(session?.status, 'queued', '无 provider 时保持 queued');
  assertNoConclusion(session, '无 provider 不应误标 failed');
  assert.equal(session?.approvals[0]?.status, 'pending', '审批单应保留');
  assert.equal(await service.waitForRun(id).then(() => true).catch(() => false), true);
}

async function main(): Promise<void> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'local-agent-consistency-'));
  try {
    await cancelRaceCase(base);
    console.log('① 取消竞态：runner 终态写入被丢弃，cancelled 与无结论断言通过');
    await restartQueuedCase(base);
    console.log('② 重启收敛：running→queued，steps/approvals 保留，无失败结论');
    await autoResumeCase(base);
    console.log('③ 有 provider：自动续跑产出新 steps');
    await noProviderCase(base);
    console.log('④ 无 provider：保持 queued 且未误标 failed');
    console.log('consistency selftest ok');
    process.exitCode = 0;
  } catch (err) {
    console.error('consistency selftest FAIL:', (err as Error)?.message ?? err);
    process.exitCode = 1;
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

void main();
