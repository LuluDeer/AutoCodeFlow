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
import { LocalWorkbenchService, startStaleReconcile } from './service';
import type { LocalProviderConfig, LocalSession, LocalStep } from './types';
import type { LlmClient } from '../agent/runtime';
import {
  createBasicServiceHarness,
  createPermissionServiceHarness,
  createRaceServiceHarness,
  createStaleServiceHarness,
  installServiceSelftestStorageStub,
  memoryConfig,
  PLAN,
  resetServiceSelftestStorageStub,
  sleep,
  waitUntil,
} from './service-selftest-parts';

/** 正文检索自检独立成顶层函数，避免 main() 越过 300 行函数体上限。 */
async function verifySessionSearch(base: string, llm: LlmClient): Promise<void> {
  const searchBase = fs.mkdtempSync(path.join(base, 'ws-search-'));
  const searchStore = new LocalSessionStore(searchBase);
  const searchSvc = new LocalWorkbenchService({
    store: searchStore, configStore: memoryConfig(), llmFactory: () => llm, approvalRequired: false,
  });
  const stamp = '2026-12-20T00:00:00.000Z';
  const makeSession = (id: string, goal: string, steps: LocalStep[], deletedAt?: string): LocalSession => ({
    id, title: id, goal, workspaceRoot: searchBase, status: 'idle',
    createdAt: stamp, updatedAt: stamp, model: 'fake-model', steps, approvals: [],
    ...(deletedAt ? { deletedAt } : {}),
  });
  const detailStep: LocalStep = {
    seq: 1, kind: 'tool', summary: '无关摘要',
    detail: '命中词出现在正文里 sk-abcdefghijklmnop /Users/me/secret.txt',
    timestamp: stamp,
  };
  await searchStore.save(makeSession('search-detail', '无关目标', [detailStep]));
  await searchStore.save(makeSession('search-deleted', '无关目标', [{ ...detailStep }], stamp));
  await searchStore.save(makeSession('search-goal', '命中词在目标里', []));
  for (let i = 0; i < 22; i += 1) {
    await searchStore.save(makeSession(`search-cap-${i}`, '无关目标', [
      { seq: 1, kind: 'assistant', summary: `命中词 ${i}`, timestamp: stamp },
    ]));
  }
  assert.deepEqual(await searchSvc.searchSessions('   '), [], '空白 query 不检索');
  assert.deepEqual(await searchSvc.searchSessions('x'.repeat(201)), [], '超 200 字 query 拒绝');
  assert.deepEqual(await searchSvc.searchSessions(42 as unknown as string), [], '非字符串 query 拒绝');
  const hits = await searchSvc.searchSessions('  命中词  ');
  assert.equal(hits.length, 20, '命中上限 20');
  assert.equal(hits.some((h) => h.sessionId === 'search-deleted'), false, '软删会话跳过');
  const detail = hits.find((h) => h.sessionId === 'search-detail');
  assert.ok(detail, 'steps.detail 必须参与检索（listSessions 摘要读不到）');
  assert.ok(detail!.snippet.includes('命中词'));
  assert.ok(Array.from(detail!.snippet).length <= 160, 'snippet ≤160 码点');
  assert.equal(detail!.snippet.includes('sk-abcdefghijklmnop'), false, '密钥不得过桥');
  assert.equal(detail!.snippet.includes('/Users/me/secret.txt'), false, '绝对路径不得过桥');
  assert.ok(hits.some((h) => h.sessionId === 'search-goal'), 'goal 允许命中');
  fs.writeFileSync(path.join(searchStore.getSessionsDir(), 'corrupt-1.json'), '{not json');
  const afterCorrupt = await searchSvc.searchSessions('命中词');
  assert.equal(afterCorrupt.length, 20, '坏会话文件静默跳过，其余命中不受影响');
}

/** R27：会话思考档位落盘 + service 把 override 传给本地 provider；relay 不注入。 */
async function verifySessionThoughtLevel(base: string): Promise<void> {
  const thoughtWs = fs.mkdtempSync(path.join(base, 'ws-thought-'));
  const store = new LocalSessionStore(base);
  const calls: Array<{ model: string; override?: string }> = [];
  const thoughtLlm: LlmClient = { chat: async () => ({ ok: true, content: PLAN }) };
  const svc = new LocalWorkbenchService({
    store,
    configStore: memoryConfig(),
    llmFactory: (model, opts) => {
      calls.push({ model, override: opts?.reasoningEffortOverride });
      return thoughtLlm;
    },
    approvalRequired: false,
  });
  const events: string[] = [];
  svc.subscribe((event) => {
    if (event.type === 'status') events.push(String(event.session.thoughtLevel ?? ''));
  });
  const created = await svc.createSession({ goal: '产出 out.txt', workspaceRoot: thoughtWs, model: 'fake-model' });
  assert.equal(created.thoughtLevel, undefined, '新会话默认无思考覆盖');
  await svc.waitForRun(created.id);
  assert.equal(calls[0]?.override, undefined, '无覆盖时不得传 override');

  const high = await svc.setSessionThoughtLevel(created.id, 'high');
  assert.equal(high.thoughtLevel, 'high');
  assert.equal((await store.get(created.id))?.thoughtLevel, 'high', '思考档位必须落盘');
  assert.ok(events.includes('high'), '切换思考档位必须广播 status 事件');
  await svc.sendMessage({ id: created.id, message: '再跑一次' });
  await svc.waitForRun(created.id);
  assert.equal(calls[calls.length - 1]?.override, 'high', '本地 provider 必须收到会话 override');

  await svc.setSessionThoughtLevel(created.id, 'off');
  await svc.sendMessage({ id: created.id, message: '显式关闭思考' });
  await svc.waitForRun(created.id);
  assert.equal(calls[calls.length - 1]?.override, 'off', "'off' 必须原样传给本地 provider");

  await svc.setSessionThoughtLevel(created.id, '');
  assert.equal((await store.get(created.id))?.thoughtLevel, undefined, '空串清除覆盖');
  await svc.sendMessage({ id: created.id, message: '恢复默认' });
  await svc.waitForRun(created.id);
  assert.equal(calls[calls.length - 1]?.override, undefined, '清除后不得继续传 override');

  await assert.rejects(svc.setSessionThoughtLevel(created.id, 'bad value!'), /非法思考档位/);
  await assert.rejects(svc.setSessionThoughtLevel('   ', 'high'), /会话 id 不能为空/);
  await assert.rejects(svc.setSessionThoughtLevel('missing-session', 'high'), /会话不存在/);

  // relay 路径：即使会话有 thoughtLevel，也不得把思考字段塞进 relay 请求体。
  const relayBodies: Array<Record<string, unknown>> = [];
  const relayWs = fs.mkdtempSync(path.join(base, 'ws-relay-thought-'));
  const relayStore = new LocalSessionStore(fs.mkdtempSync(path.join(base, 'relay-store-')));
  const relaySvc = new LocalWorkbenchService({
    store: relayStore,
    configStore: memoryConfig(),
    approvalRequired: false,
    relayDeps: {
      adminApiUrl: 'http://relay.example',
      executorToken: 'token',
      address: 'address:1',
      workDir: base,
      fetchImpl: async (_url, init) => {
        relayBodies.push(JSON.parse(init.body) as Record<string, unknown>);
        return { ok: true, status: 200, text: async () => JSON.stringify({ content: PLAN }) };
      },
    },
  });
  const relaySession = await relaySvc.createSession({
    goal: '产出 out.txt', workspaceRoot: relayWs, model: '__relay__',
  });
  await relaySvc.waitForRun(relaySession.id);
  await relaySvc.setSessionThoughtLevel(relaySession.id, 'high');
  await relaySvc.sendMessage({ id: relaySession.id, message: 'relay 第二轮' });
  await relaySvc.waitForRun(relaySession.id);
  assert.ok(relayBodies.length >= 2, 'relay 请求体必须真实捕获');
  assert.equal(
    relayBodies.every((body) => !('reasoning_effort' in body) && !('thinking' in body)),
    true,
    'relay 路径不得注入 reasoning_effort / thinking',
  );
}

async function main(): Promise<void> {
  installServiceSelftestStorageStub();

  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'local-service-selftest-'));
  try {
    const {
      ws, configStore, prompts, llm, service, events, off,
    } = createBasicServiceHarness(base);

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
      assert.deepEqual(await approvalStore.getWorkspaceApprovalRules(ws), [
        { tool: 'local.trialRun', decision: 'grant', scope: 'workspace' },
      ], 'service 必须按会话 workspaceRoot 写工作区规则');
      const legacyRulesPath = path.join(base, 'local-agent', 'workspace-approval-rules.json');
      assert.equal(fs.existsSync(legacyRulesPath), false,
        'service 不得再把 workspace 规则写回旧全局文件');

      // 8b. 无参调用仍只读旧全局文件：显式写入旧文件验证兼容契约，不掩盖新行为。
      fs.writeFileSync(legacyRulesPath, JSON.stringify({
        version: 1,
        rules: [{ tool: 'legacy.only', decision: 'grant', scope: 'workspace' }],
      }));
      assert.deepEqual(await approvalStore.getWorkspaceApprovalRules(), [
        { tool: 'legacy.only', decision: 'grant', scope: 'workspace' },
      ], '无参调用只读旧全局文件');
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
      // 本块用无 provider 的 service：冷恢复保持 queued，才能验证收敛幂等；
      // 有 provider 自动续跑的路径由 consistency.selftest 覆盖。
      // 不传 llmFactory：llmFor 抛错 → autoResumeQueued 保持 queued，验证收敛幂等。
      const { seed, svc } = createStaleServiceHarness(base);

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
      const { raced } = createRaceServiceHarness(base, llm);
      void startStaleReconcile(raced);
      const listed = await raced.listSessions();
      assert.ok(['queued', 'running'].includes(listed.find((s) => s.id === 's-race')?.status ?? ''), '首屏列表必须是冷恢复态');
      assert.ok(['queued', 'running'].includes((await raced.getSession('s-race'))?.status ?? ''), '详情读取必须是冷恢复态');
    }

    // 13. 单会话权限模式：setPermissionMode 落盘 + 非法模式被拒 + full_access 跳过审批 + plan 只读收紧
    {
      const {
        permStore, permPrompts, permEvents, permSvc, idleSession,
      } = await createPermissionServiceHarness(base);

      // 13a. 先落盘一个 idle 会话，校验持久化与非法值拒绝

      // 非法模式必须被 service 与 store 拒绝
      await assert.rejects(
        () => permSvc.setPermissionMode({ id: idleSession.id, permissionMode: 'yolo' as any }),
        /非法权限模式/,
        'service 必须拒绝非法权限模式',
      );
      await assert.rejects(
        () => permStore.setPermissionMode(idleSession.id, 'root' as any),
        /非法权限模式/,
        'store 必须拒绝非法权限模式',
      );
      // 不存在的会话应抛错
      await assert.rejects(
        () => permSvc.setPermissionMode({ id: 'non-existent-id', permissionMode: 'full_access' }),
        /会话不存在/,
      );

      // 合法切换为 full_access：落盘、listSessions 透传、并广播 status 事件
      const updated = await permSvc.setPermissionMode({ id: idleSession.id, permissionMode: 'full_access' });
      assert.equal(updated.permissionMode, 'full_access');
      const reloaded = await permStore.get(idleSession.id);
      assert.equal(reloaded?.permissionMode, 'full_access', 'setPermissionMode 必须落盘持久化');
      const listed = await permSvc.listSessions();
      assert.equal(listed.find((s) => s.id === idleSession.id)?.permissionMode, 'full_access', 'listSessions 必须透传 permissionMode');
      assert.ok(
        permEvents.some((e) => e.sessionId === idleSession.id && e.type === 'status' && e.session.permissionMode === 'full_access'),
        'setPermissionMode 必须广播 status 事件',
      );

      // 13b. full_access 模式下，即使 service.approvalRequired === true，runner 也必须跳过审批直接成功
      await permSvc.sendMessage({ id: idleSession.id, message: '直接执行产出 out.txt' });
      const finalFull = await permSvc.waitForRun(idleSession.id);
      assert.equal(finalFull.status, 'succeeded', `full_access 应直接成功，实际: ${finalFull.status} ${finalFull.error ?? ''}`);
      assert.equal(finalFull.approvals.length, 0, 'full_access 模式下不应产生任何审批单');
      assert.ok(
        !permEvents.some((e) => e.sessionId === idleSession.id && e.session.status === 'waiting_approval'),
        'full_access 模式下不得进入 waiting_approval',
      );

      // 13c. plan 模式下，执行期收紧为 minimal（禁止沙箱试跑）且向 LLM 注入只读规划约束
      permPrompts.length = 0;
      await permSvc.setPermissionMode({ id: idleSession.id, permissionMode: 'plan' });
      assert.equal((await permStore.get(idleSession.id))?.permissionMode, 'plan');
      await permSvc.sendMessage({ id: idleSession.id, message: '只做规划不要执行' });
      // plan 模式下如果进入试跑仍需审批或被 minimal 拒绝；若进入 waiting_approval 则放行以验证 minimal 阻断执行
      const planWatcher = (async () => {
        const deadline = Date.now() + 3_000;
        while (Date.now() < deadline) {
          const cur = await permStore.get(idleSession.id);
          if (!cur || cur.status === 'succeeded' || cur.status === 'failed' || cur.status === 'cancelled') return;
          if (cur.status === 'waiting_approval') {
            const p = cur.approvals.find((a) => a.status === 'pending');
            if (p) await permSvc.decideApproval({ id: idleSession.id, key: p.key, decision: 'grant' });
          }
          await sleep(10);
        }
      })();
      const [finalPlan] = await Promise.all([permSvc.waitForRun(idleSession.id), planWatcher]);
      assert.ok(
        permPrompts.some((p) => p.includes('只读规划约束（plan 模式）')),
        'plan 模式必须在进入 LLM 前注入只读规划约束',
      );
      assert.notEqual(finalPlan.status, 'succeeded', 'plan 模式收紧为 minimal 后不得执行沙箱试跑成功');
    }

    // 14. 正文检索边界（helper 定义在文件顶层，避免 main() 函数体超限）。
    await verifySessionSearch(base, llm);

    // 15. R27：思考档位持久化 + 本地 provider override + relay 不注入。
    await verifySessionThoughtLevel(base);

    console.log('local-agent/service selftest ok');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
    resetServiceSelftestStorageStub();
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
