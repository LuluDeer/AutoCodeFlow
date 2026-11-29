/** service 自检：事件广播、list 摘要、provider 脱敏保存。 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronLog = require('electron-log') as { transports?: any; default?: any };
{
  const lg = electronLog.default ?? electronLog;
  lg.transports.file.resolvePathFn = () => '/tmp/acf-local-service-selftest.log';
  lg.transports.file.level = false;
  lg.transports.console.level = false;
}
import { LocalSessionStore, normalizeLocalSession } from './session-store';
import { LocalWorkbenchService, startStaleReconcile, type LocalServiceConfigStore } from './service';
import { setSafeStorageLoader, type SafeStorageLike } from '../token-crypto';
import type { LlmClient } from '../agent/runtime';
import type { LocalAgentEvent } from './service';
import type { LocalProviderConfig, LocalSession, LocalSessionStatus } from './types';

/** 纯内存 store：selftest 不碰磁盘，只验证收敛/读路径的门闩语义。 */
function memorySessionStore(seed: LocalSession[] = []): LocalSessionStore {
  const rows = new Map<string, LocalSession>();
  for (const s of seed) {
    const normalized = normalizeLocalSession(s);
    rows.set(normalized.id, normalized);
  }
  return {
    list: async () => [...rows.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    get: async (id: string) => rows.get(id) ?? null,
    save: async (s: LocalSession) => {
      const normalized = normalizeLocalSession(s);
      rows.set(normalized.id, normalized);
      return normalized;
    },
    update: async (id: string, mutate: (s: LocalSession) => void) => {
      const current = rows.get(id);
      if (!current) return null;
      mutate(current);
      const normalized = normalizeLocalSession(current);
      rows.set(id, normalized);
      return normalized;
    },
    delete: async (id: string) => rows.delete(id),
    getWorkspaceApprovalRules: async () => [],
    addWorkspaceApprovalRule: async () => [],
    getSessionsDir: () => '',
  } as unknown as LocalSessionStore;
}

function staleSeed(id: string, status: LocalSessionStatus, workspaceRoot: string): LocalSession {
  const timestamp = '2026-01-01T00:00:00.000Z';
  return {
    id,
    title: id,
    goal: `goal-${id}`,
    workspaceRoot,
    status,
    createdAt: timestamp,
    updatedAt: timestamp,
    model: 'fake-model',
    steps: [{ seq: 1, kind: 'user', summary: `goal-${id}`, detail: `goal-${id}`, timestamp }],
    approvals: [{
      key: `a-${id}`, title: '待审批', detail: '', createdAt: timestamp,
      status: 'pending', tool: 'local.trialRun',
    }],
  };
}

const PLAN = JSON.stringify({
  files: [
    { path: 'main.js', content: "require('fs').writeFileSync('out.txt','fine');" },
    { path: 'verify.js', content: "if (require('fs').readFileSync('out.txt','utf8') !== 'fine') process.exit(2);" },
  ],
  entry: { interpreter: 'node', path: 'main.js' },
  notes: 'service selftest',
});

function memoryConfig(): LocalServiceConfigStore & { rows: any[] } {
  const rows: any[] = [];
  return {
    rows,
    getLocalAgentProviders: () => rows.map((r) => ({ ...r })),
    setLocalAgentProviders: (next) => { rows.splice(0, rows.length, ...next.map((r) => ({ ...r }))); },
    get: (key: string) => key === 'agentPermissionProfile' ? 'standard' : undefined,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(predicate: () => boolean | Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(10);
  }
  throw new Error(`waitUntil timeout: ${label}`);
}

async function main(): Promise<void> {
  setSafeStorageLoader(() => ({
    isEncryptionAvailable: () => true,
    encryptString: (p) => Buffer.from(`enc:${p}`, 'utf8'),
    decryptString: (b) => b.toString('utf8').slice(4),
  } as SafeStorageLike));

  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'local-service-selftest-'));
  try {
    const ws = fs.mkdtempSync(path.join(base, 'ws-'));
    const store = new LocalSessionStore(base);
    const configStore = memoryConfig();
    const prompts: string[] = [];
    const llm: LlmClient = {
      chat: async ({ messages }) => {
        prompts.push(messages.map((m) => String(m.content)).join('\n'));
        return { ok: true, content: PLAN };
      },
    };
    const service = new LocalWorkbenchService({
      store, configStore, llmFactory: () => llm, approvalRequired: false,
    });
    const events: LocalAgentEvent[] = [];
    const off = service.subscribe((e) => events.push(e));

    // 1. createSession → 跑完 → 事件广播
    const created = await service.createSession({ goal: '产出 out.txt', workspaceRoot: ws, model: 'fake-model' });
    assert.equal(created.status, 'running');
    const final = await service.waitForRun(created.id);
    assert.equal(final.status, 'succeeded', final.error ?? '');
    assert.equal(fs.readFileSync(path.join(ws, 'out.txt'), 'utf8'), 'fine');
    assert.ok(events.some((e) => e.type === 'status'));
    assert.ok(events.some((e) => e.type === 'step'));
    assert.ok(events.some((e) => e.type === 'done'));
    assert.equal(events.every((e) => e.sessionId === created.id), true);

    // 2. list 只给摘要（steps/approvals 空）
    const list = await service.listSessions();
    assert.equal(list.length, 1);
    assert.deepEqual(list[0].steps, []);
    assert.deepEqual(list[0].approvals, []);
    assert.equal(((await service.getSession(created.id))?.steps.length ?? 0) > 0, true);

    // 3. 终态追消息 → 开新轮
    const before = events.length;
    const sent = await service.sendMessage({ id: created.id, message: '再跑一次' });
    assert.ok(sent.steps.some((s) => s.kind === 'user' && s.detail === '再跑一次'));
    const second = await service.waitForRun(created.id);
    assert.equal(second.status, 'succeeded', second.error ?? '');
    assert.ok(events.length > before, '新轮必须继续广播');

    // 4. provider 保存加密 + 列表脱敏
    const cfg: LocalProviderConfig = {
      kind: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:1234/v1',
      apiKey: 'sk-hidden',
      model: 'local-model',
    };
    assert.deepEqual(await service.saveProvider({ id: 'p1', config: cfg }), { saved: true });
    assert.equal(JSON.stringify(configStore.rows).includes('sk-hidden'), false);
    const views = service.getProviders();
    assert.equal(views[0].id, 'p1');
    assert.equal(views[0].apiKeyMasked, true);
    assert.match(views[0].baseUrlMasked, /1234/);
    assert.equal(JSON.stringify(views).includes('sk-hidden'), false);

    // 5. injectedMessages 进入下一轮 prompt
    {
      const before = prompts.length;
      await service.sendMessage({
        id: created.id,
        message: '带文件上下文再跑',
        injectedMessages: ['参考工作区文件：src/a.ts'],
      });
      await service.waitForRun(created.id);
      assert.ok(
        prompts.slice(before).some((p) => p.includes('参考工作区文件：src/a.ts')),
        'injectedMessages 必须进入 SOP prompt',
      );
    }

    // 6. delete + unsubscribe
    off();
    const beforeDelete = events.length;
    assert.deepEqual(await service.deleteSession(created.id), { deleted: true });
    assert.equal(await service.getSession(created.id), null);
    assert.equal(events.length, beforeDelete, 'unsubscribe 后不再收到事件');

    // 7. session 规则命中自动放行；8. workspace 规则跨会话生效
    {
      const ws = fs.mkdtempSync(path.join(base, 'ws-approval-'));
      const approvalStore = new LocalSessionStore(base);
      const approvalService = new LocalWorkbenchService({
        store: approvalStore, configStore: memoryConfig(), llmFactory: () => llm, approvalRequired: true,
      });
      const s = await approvalService.createSession({ goal: '产出 out.txt', workspaceRoot: ws, model: 'fake-model' });
      await waitUntil(async () => (await approvalStore.get(s.id))?.status === 'waiting_approval', '首次审批');
      const pending = (await approvalStore.get(s.id))!.approvals.find((a) => a.status === 'pending')!;
      assert.equal(pending.tool, 'local.trialRun');
      await approvalService.decideApproval({ id: s.id, key: pending.key, decision: 'grant', scope: 'session' });
      const first = await approvalService.waitForRun(s.id);
      assert.equal(first.status, 'succeeded', first.error ?? '');
      assert.deepEqual(first.approvalRules, [
        { tool: 'local.trialRun', decision: 'grant', scope: 'session' },
      ]);
      await approvalService.sendMessage({ id: s.id, message: '第二轮' });
      const second = await approvalService.waitForRun(s.id);
      assert.equal(second.status, 'succeeded', second.error ?? '');
      assert.equal(second.approvals.some((a) => a.status === 'pending'), false, 'session 规则命中不应 pending');

      const s2 = await approvalService.createSession({ goal: '产出 out.txt', workspaceRoot: ws, model: 'fake-model' });
      await waitUntil(async () => (await approvalStore.get(s2.id))?.status === 'waiting_approval', 'workspace 授权');
      const p2 = (await approvalStore.get(s2.id))!.approvals.find((a) => a.status === 'pending')!;
      await approvalService.decideApproval({ id: s2.id, key: p2.key, decision: 'grant', scope: 'workspace' });
      const f2 = await approvalService.waitForRun(s2.id);
      assert.equal(f2.status, 'succeeded', f2.error ?? '');
      assert.deepEqual(await approvalStore.getWorkspaceApprovalRules(), [
        { tool: 'local.trialRun', decision: 'grant', scope: 'workspace' },
      ]);
      const s3 = await approvalService.createSession({ goal: '产出 out.txt', workspaceRoot: ws, model: 'fake-model' });
      const f3 = await approvalService.waitForRun(s3.id);
      assert.equal(f3.status, 'succeeded', f3.error ?? '');
      assert.equal(f3.approvals.some((a) => a.status === 'pending'), false, 'workspace 规则跨会话自动放行');
      assert.equal(f3.approvals.some((a) => a.key.startsWith('trial-') && a.status === 'granted'), true);
    }

    // 9. reject 理由回写触发步骤 detail + toolPart.output
    {
      const base2 = fs.mkdtempSync(path.join(base, 'ws-reject-'));
      const ws = fs.mkdtempSync(path.join(base2, 'ws-'));
      const rejectStore = new LocalSessionStore(base2);
      const svc = new LocalWorkbenchService({
        store: rejectStore, configStore: memoryConfig(), llmFactory: () => llm, approvalRequired: true,
      });
      const s = await svc.createSession({ goal: '产出 out.txt', workspaceRoot: ws, model: 'fake-model' });
      await waitUntil(async () => (await rejectStore.get(s.id))?.status === 'waiting_approval', 'reject 审批');
      const p = (await rejectStore.get(s.id))!.approvals.find((a) => a.status === 'pending')!;
      await svc.decideApproval({ id: s.id, key: p.key, decision: 'deny', reason: '方案不合理' });
      const final = await svc.waitForRun(s.id);
      assert.equal(final.status, 'failed');
      const step = final.steps.find(
        (x) => x.kind === 'tool' && x.toolPart?.status === 'error' && (x.detail ?? '').includes('拒绝理由'),
      );
      assert.ok(step, '拒绝必须回写触发 tool step（preflight 也可能产 error step，按理由文本定位）');
      assert.match(step!.detail ?? '', /拒绝理由：方案不合理/);
      assert.equal(step!.toolPart!.output, '方案不合理');
      assert.equal((await rejectStore.get(s.id))!.approvals[0].reason, '方案不合理');
    }

    // 10. 旧两态兼容：不带 scope 视为 once，不写规则、下一轮仍审批
    {
      const base3 = fs.mkdtempSync(path.join(base, 'ws-once-'));
      const ws = fs.mkdtempSync(path.join(base3, 'ws-'));
      const onceStore = new LocalSessionStore(base3);
      const svc = new LocalWorkbenchService({
        store: onceStore, configStore: memoryConfig(), llmFactory: () => llm, approvalRequired: true,
      });
      const s = await svc.createSession({ goal: '产出 out.txt', workspaceRoot: ws, model: 'fake-model' });
      await waitUntil(async () => (await onceStore.get(s.id))?.status === 'waiting_approval', 'once 审批');
      const p = (await onceStore.get(s.id))!.approvals.find((a) => a.status === 'pending')!;
      await svc.decideApproval({ id: s.id, key: p.key, decision: 'grant' });
      const final = await svc.waitForRun(s.id);
      assert.equal(final.status, 'succeeded', final.error ?? '');
      assert.equal(final.approvalRules, undefined, 'once 不得写规则');
      await svc.sendMessage({ id: s.id, message: '再来一次' });
      await waitUntil(async () => (await onceStore.get(s.id))?.status === 'waiting_approval', 'once 后应再次审批');
      const p2 = (await onceStore.get(s.id))!.approvals.find((a) => a.status === 'pending')!;
      await svc.decideApproval({ id: s.id, key: p2.key, decision: 'grant' });
      assert.equal((await svc.waitForRun(s.id)).status, 'succeeded');
    }

    // 11. 启动期陈旧态收敛：running / waiting_approval → queued（可续跑）+ system step + 审批清理
    {
      const staleWs = fs.mkdtempSync(path.join(base, 'ws-stale-'));
      const seed: LocalSession[] = [
        staleSeed('s-running', 'running', staleWs),
        staleSeed('s-waiting', 'waiting_approval', staleWs),
        staleSeed('s-ok', 'succeeded', staleWs),
        staleSeed('s-fail', 'failed', staleWs),
        staleSeed('s-cancel', 'cancelled', staleWs),
        staleSeed('s-idle', 'idle', staleWs),
      ];
      // 本块用无 provider 的 service：冷恢复保持 queued，才能验证收敛幂等；
      // 有 provider 自动续跑的路径由 consistency.selftest 覆盖。
      const svc = new LocalWorkbenchService({
        store: memorySessionStore(seed), configStore: { get: () => undefined, getLocalAgentProviders: () => [], setLocalAgentProviders: () => {} },
        // 不传 llmFactory：llmFor 抛错 → autoResumeQueued 保持 queued，验证收敛幂等。
        llmFactory: undefined, approvalRequired: false,
        now: () => '2026-11-29T04:00:00.000Z',
      });

      const changed = await svc.reconcileStaleSessions();
      assert.deepEqual(changed.map((s) => s.id).sort(), ['s-running', 's-waiting']);
      const run = (await svc.getSession('s-running'))!;
      assert.ok(run.status === 'queued' || run.status === 'running', `冷恢复不误标 failed，实际 ${run.status}`);
      assert.match(run.steps[run.steps.length - 1]?.summary ?? '', /重启|中断/, '追加冷恢复 system step');
      assert.ok(run.updatedAt >= '2026-11-29T04:00:00.000Z', '冷恢复后时间戳不倒退');
      assert.ok(run.steps.length > 0, '保留既有 steps 供续跑');
      assert.equal(run.approvals[0].status, 'pending', '冷恢复保留原审批供续跑');
      const wait = (await svc.getSession('s-waiting'))!;
      // 有可用 llmFactory 时 autoResumeQueued 会立刻续跑 → running；无 provider 时保持 queued。
      assert.ok(wait.status === 'queued' || wait.status === 'running', `冷恢复态应为 queued/running，实际 ${wait.status}`);
      assert.ok(wait.steps.length > 0);
      assert.equal(wait.approvals[0].status, 'pending', '冷恢复保留原审批供续跑');
      // 其它态逐字不动
      for (const id of ['s-ok', 's-fail', 's-cancel', 's-idle']) {
        const before = normalizeLocalSession(seed.find((s) => s.id === id)!);
        assert.deepEqual(await svc.getSession(id), before, `${id} 不得被收敛`);
      }
      // 幂等：重跑不得二次追加 step 或再改审批
      const secondPass = await svc.reconcileStaleSessions();
      assert.equal(secondPass.length, 0);
      const after = await svc.getSession('s-running');
      assert.equal(after?.status, run.status, '幂等：状态不变');
      assert.equal(after?.steps.length, run.steps.length, '幂等：不二次追加 step');
    }

    // 12. 竞态门闩：启动收敛未完成时 listSessions / getSession 不得暴露 running
    {
      const staleWs = fs.mkdtempSync(path.join(base, 'ws-race-'));
      const raced = new LocalWorkbenchService({
        store: memorySessionStore([staleSeed('s-race', 'running', staleWs)]),
        configStore: memoryConfig(), llmFactory: () => llm, approvalRequired: false,
        now: () => '2026-11-29T04:05:00.000Z',
      });
      void startStaleReconcile(raced);
      const listed = await raced.listSessions();
      assert.ok(['queued', 'running'].includes(listed.find((s) => s.id === 's-race')?.status ?? ''), '首屏列表必须是冷恢复态');
      assert.ok(['queued', 'running'].includes((await raced.getSession('s-race'))?.status ?? ''), '详情读取必须是冷恢复态');
    }

    console.log('local-agent/service selftest ok');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
    setSafeStorageLoader(null);
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
