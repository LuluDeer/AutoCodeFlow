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
import { searchSessionList } from './session-search';
import { LocalWorkbenchService, startStaleReconcile, type LocalAgentEvent } from './service';
import { applyUnreadTransition, snapshotUnreadState } from './session-unread';
import { PREFLIGHT_TAG } from './tool-preflight';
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

/** R34 P2-7：搜索快路径（文件签名缓存）读盘计数 + 与全量 searchSessionList(store.list()) 逐项等价。 */
async function verifySessionSearchIndex(base: string, llm: LlmClient): Promise<void> {
  const iso = (ms: number): string => new Date(Date.parse('2026-12-20T00:00:00.000Z') + ms).toISOString();
  const make = (id: string, updatedAt: string, goal: string, steps: LocalStep[] = []): LocalSession => ({
    id, title: id, goal, workspaceRoot: base, status: 'idle',
    createdAt: iso(0), updatedAt, model: 'fake-model', steps, approvals: [],
  });
  // ① 200 会话仅 1 条命中：预热后查询不再读会话文件；旧全量路径基线 = 200。
  const countStore = new LocalSessionStore(fs.mkdtempSync(path.join(base, 'ws-search-count-')));
  const countSvc = new LocalWorkbenchService({
    store: countStore, configStore: memoryConfig(), llmFactory: () => llm, approvalRequired: false,
  });
  for (let i = 0; i < 200; i += 1) {
    await countStore.save(make(`count-${i}`, iso(i * 1000), `目标 ${i}`, [{
      seq: 1, kind: 'assistant', summary: `摘要 ${i}`,
      detail: i === 137 ? '仅此命中 唯一词' : `普通正文 ${i}`, timestamp: iso(0),
    }]));
  }
  const internals = countStore as unknown as { readSessionFile(id: string): unknown };
  const originalRead = internals.readSessionFile;
  let reads = 0;
  internals.readSessionFile = function patched(this: unknown, id: string): unknown {
    reads += 1;
    return originalRead.call(countStore, id);
  };
  try {
    let ticks = 0;
    let settled = false;
    const pump = (): void => { if (!settled) { ticks += 1; setImmediate(pump); } };
    setImmediate(pump);
    // 冷路径：首次构建缓存；finally 保证断言失败时泵也会停，不吊住进程。
    const warm = await countSvc.searchSessions('仅此命中').finally(() => { settled = true; });
    assert.equal(warm.length, 1, '200 会话中恰好 1 条命中');
    assert.equal(warm[0]!.sessionId, 'count-137');
    assert.ok(ticks > 0, '冷路径必须 await 让出事件循环（查询期间 setImmediate 有触发）');
    reads = 0;
    const again = await countSvc.searchSessions('仅此命中');
    assert.deepEqual(again, warm, '预热后结果不变');
    assert.ok(reads <= 1, `预热后一次查询读的会话文件数 ≤1（实际 ${reads}；旧路径基线 200）`);
    reads = 0;
    const legacy = searchSessionList(await countStore.list(), '仅此命中', Date.now() + 2_000);
    assert.equal(reads, 200, '旧全量路径基线：200 个会话文件全部重读');
    assert.deepEqual(warm, legacy, '快路径与旧 searchSessionList(store.list()) 逐项等价');
  } finally {
    internals.readSessionFile = originalRead;
  }

  // ② 逐项等价：排序/并列/上限/软删/goal/title/detail/坏文件/增量/外部改盘。
  const eqStore = new LocalSessionStore(fs.mkdtempSync(path.join(base, 'ws-search-eq-')));
  const eqSvc = new LocalWorkbenchService({
    store: eqStore, configStore: memoryConfig(), llmFactory: () => llm, approvalRequired: false,
  });
  const mk = (id: string, updatedAt: string, over: Partial<LocalSession> = {}): LocalSession => ({
    ...make(id, updatedAt, '普通目标'), ...over,
  });
  const step = (summary: string, detail?: string): LocalStep =>
    ({ seq: 1, kind: 'assistant', summary, detail, timestamp: iso(0) });
  await eqStore.save(mk('eq-new', iso(3000), { goal: '多命中 最新' }));
  await eqStore.save(mk('eq-old', iso(1000), { goal: '多命中 最旧' }));
  await eqStore.save(mk('eq-mid', iso(2000), { goal: '多命中 中间' }));
  await eqStore.save(mk('eq-tie-a', iso(4000), { goal: '同刻词 a' }));
  await eqStore.save(mk('eq-tie-b', iso(4000), { goal: '同刻词 b' }));
  for (let i = 0; i < 24; i += 1) await eqStore.save(mk(`eq-cap-${i}`, iso(5000 + i), { goal: `上限词 ${i}` }));
  await eqStore.save(mk('eq-goal', iso(6000), { goal: '目标命中 在 goal' }));
  await eqStore.save(mk('eq-title', iso(6100), { title: '标题命中 title' }));
  await eqStore.save(mk('eq-detail', iso(6200), { steps: [step('无关摘要', '细节命中 在 detail')] }));
  await eqStore.save(mk('eq-soft', iso(6300), { goal: '软删词 软删前' }));
  await eqStore.save(mk('eq-soft-live', iso(6400), { goal: '软删词 仍保留' }));
  await eqStore.softDelete('eq-soft');
  const eqDir = eqStore.getSessionsDir();
  fs.writeFileSync(path.join(eqDir, 'eq-corrupt.json'), '{not json');
  const check = async (query: string, label: string): Promise<void> => {
    const actual = await eqSvc.searchSessions(query);
    const expected = searchSessionList(await eqStore.list(), query, Date.now() + 2_000);
    assert.deepEqual(actual, expected, `searchSessions 必须与全量路径逐项等价：${label}`);
  };
  const multi = await eqSvc.searchSessions('多命中');
  assert.deepEqual(multi.map((h) => h.sessionId), ['eq-new', 'eq-mid', 'eq-old'], '多命中按 updatedAt 降序');
  await check('同刻词', 'updatedAt 并列保持 index 顺序');
  assert.equal((await eqSvc.searchSessions('上限词')).length, 20, '命中上限 20');
  await check('上限词', '20 上限逐项一致');
  assert.deepEqual((await eqSvc.searchSessions('软删词')).map((h) => h.sessionId), ['eq-soft-live'], '软删会话跳过');
  await check('软删词', '软删');
  await check('目标命中', 'goal 命中');
  await check('标题命中', 'title 命中');
  await check('细节命中', 'steps.detail 命中');
  assert.ok((await eqSvc.searchSessions('读取失败')).some((h) => h.sessionId === 'eq-corrupt'), '坏文件合成行 title 可命中');
  await check('读取失败', '坏文件合成行');
  // 增量：rename/update → 软删 → 恢复 → 删除
  await eqStore.update('eq-detail', (s) => { s.title = '新标题命中'; });
  await check('新标题命中', 'rename 后');
  await check('细节命中', 'rename 后按新文件状态命中');
  await eqStore.update('eq-new', (s) => { s.goal = '改后词 新'; });
  await check('改后词', 'update 后');
  await eqStore.softDelete('eq-soft-live');
  await check('软删词', '再软删后');
  await eqStore.restore('eq-soft');
  assert.ok((await eqSvc.searchSessions('软删词')).some((h) => h.sessionId === 'eq-soft'), 'restore 后重新可命中');
  await check('软删词', 'restore 后');
  await eqStore.delete('eq-old');
  await check('多命中', 'delete 后');
  // 坏文件的软删标记只在 index：文件签名不变也必须跟随 index 失效
  await eqStore.softDelete('eq-corrupt');
  await check('读取失败', '坏文件软删后');
  await eqStore.restore('eq-corrupt');
  await check('读取失败', '坏文件恢复后');
  // 外部直接改盘：已有文件改写、新增未入 index 的文件、删除文件都要立刻生效
  const midFile = path.join(eqDir, 'eq-mid.json');
  const midRaw = JSON.parse(fs.readFileSync(midFile, 'utf8')) as LocalSession;
  midRaw.goal = '外部改写词 直接改盘';
  fs.writeFileSync(midFile, JSON.stringify(midRaw));
  await check('外部改写词', '外部改盘已有文件');
  assert.equal((await eqSvc.searchSessions('多命中')).some((h) => h.sessionId === 'eq-mid'), false);
  fs.writeFileSync(path.join(eqDir, 'eq-external.json'), JSON.stringify(mk('eq-external', iso(9000), { goal: '外部新增词' })));
  assert.equal((await eqSvc.searchSessions('外部新增词'))[0]?.sessionId, 'eq-external', '未入 index 的新会话文件也必须命中');
  await check('外部新增词', '外部新增未入 index 文件');
  fs.unlinkSync(path.join(eqDir, 'eq-external.json'));
  await check('外部新增词', '外部删除文件后');
  // index 损坏时旧 list() 会按目录重建；快路径以目录顺序为基，结果仍等价
  fs.writeFileSync(path.join(eqDir, 'index.json'), 'not json');
  await check('多命中', 'index 损坏后');
  assert.deepEqual(await eqStore.searchSessions('多命中', Date.now() - 1), [], '已过期 deadline 直接返回空');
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

/** R34 P2-11：unreadAt 写入链——真 store/service 落盘、精确清除、触发/不触发矩阵。 */
async function verifyUnreadWriteChain(base: string, llm: LlmClient): Promise<void> {
  const root = fs.mkdtempSync(path.join(base, 'ws-unread-'));
  const ws = fs.mkdtempSync(path.join(root, 'ws-'));
  const store = new LocalSessionStore(root);
  const svc = new LocalWorkbenchService({
    store, configStore: memoryConfig(), llmFactory: () => llm, approvalRequired: false,
  });
  const events: LocalAgentEvent[] = [];
  svc.subscribe((e) => events.push(e));
  const created = await svc.createSession({ goal: '产出 out.txt', workspaceRoot: ws, model: 'fake-model' });
  assert.equal(created.unreadAt ?? null, null, '新建会话不写 unreadAt');
  const first = await svc.waitForRun(created.id);
  assert.equal(first.status, 'succeeded', first.error ?? '');
  const marker = first.unreadAt;
  assert.ok(typeof marker === 'string' && marker.length > 0, '成功终态必须写 unreadAt');
  assert.equal(marker, first.updatedAt, 'marker 取 after.updatedAt');
  assert.equal((await store.get(created.id))?.unreadAt, marker, 'unreadAt 随同一次落盘持久化');
  assert.ok(events.some((e) => e.session.unreadAt === marker), '既有事件广播带出新 marker');

  // 精确清除：onlyAt 不匹配不清，匹配才清 null。
  const mismatch = await svc.markSessionRead(created.id, '2000-01-01T00:00:00.000Z');
  assert.equal(mismatch.unreadAt, marker, 'onlyAt 不匹配不得清 unreadAt');
  assert.equal((await store.get(created.id))?.unreadAt, marker, '落盘 marker 不变');
  const cleared = await svc.markSessionRead(created.id, marker);
  assert.equal(cleared.unreadAt, null, 'onlyAt 精确匹配清为 null');
  assert.equal((await store.get(created.id))?.unreadAt, null, '清空已落盘');

  // 非触发：pin/rename/group/archive、仅 updatedAt、user step、running。
  await svc.setSessionPinned(created.id, true);
  await svc.renameSession(created.id, '改名不写未读');
  await svc.setSessionGroup(created.id, 'g-unread');
  await svc.setSessionArchived(created.id, true);
  assert.equal((await store.get(created.id))?.unreadAt, null, 'pin/rename/group/archive 不得写 unreadAt');

  const epoch = (await store.get(created.id))?.runEpoch ?? 0;
  const mutateAt = async (at: string, mutate: (s: LocalSession) => void): Promise<LocalSession> => {
    const result = await store.compareAndMutate(created.id, epoch, (s) => { mutate(s); s.updatedAt = at; });
    assert.ok(result && !result.stale, `compareAndMutate 失败 @ ${at}`);
    return result.saved;
  };
  assert.equal((await mutateAt('2026-12-22T00:00:01.000Z', () => undefined)).unreadAt, null, '仅 updatedAt 变化不写');
  assert.equal((await mutateAt('2026-12-22T00:00:01.250Z', (s) => { s.status = 'queued'; })).unreadAt, null, 'queued 不写');
  assert.equal((await mutateAt('2026-12-22T00:00:01.500Z', (s) => { s.status = 'idle'; })).unreadAt, null, 'idle 不写');
  assert.equal((await mutateAt('2026-12-22T00:00:02.000Z', (s) => {
    const seq = s.steps.length;
    s.steps.push(
      { seq: seq + 1, stepId: 'unread-user-step', kind: 'user', summary: 'hi', detail: 'hi', timestamp: '2026-12-22T00:00:02.000Z' },
      { seq: seq + 2, stepId: 'unread-tool-step', kind: 'tool', summary: 'tool', timestamp: '2026-12-22T00:00:02.000Z' },
      { seq: seq + 3, stepId: 'unread-plan-step', kind: 'plan', summary: 'plan', timestamp: '2026-12-22T00:00:02.000Z' },
    );
  })).unreadAt, null, '普通 user/tool/plan step 不写');
  assert.equal((await mutateAt('2026-12-22T00:00:03.000Z', (s) => { s.status = 'running'; })).unreadAt, null, 'running 不写');

  // 进入待审批（带新 pending approval）→ 写 marker；已有 marker 不重写。
  const waitAt = '2026-12-22T00:00:04.000Z';
  const waiting = await mutateAt(waitAt, (s) => {
    s.status = 'waiting_approval';
    s.approvals.push({ key: 'unread-approval-1', title: '待审批', detail: '', createdAt: waitAt, status: 'pending', tool: 'local.trialRun' });
  });
  assert.equal(waiting.unreadAt, waitAt, 'running→waiting_approval 且带新 pending approval 写 unreadAt');
  const preserved = await mutateAt('2026-12-22T00:00:04.500Z', (s) => {
    s.approvals.push({ key: 'unread-approval-extra', title: '待审批 extra', detail: '', createdAt: waitAt, status: 'pending' });
  });
  assert.equal(preserved.unreadAt, waitAt, '已有 unreadAt 时再次触发保留原 marker');

  // approval granted 后回 running 不触发（先清掉 marker 才能观察）。
  await svc.markSessionRead(created.id, waitAt);
  const granted = await mutateAt('2026-12-22T00:00:05.000Z', (s) => {
    const approval = s.approvals.find((a) => a.key === 'unread-approval-1');
    if (approval) approval.status = 'granted';
    s.status = 'running';
  });
  assert.equal(granted.unreadAt, null, 'approval granted 后回 running 不写 unreadAt');

  // 进入 waiting_approval 本身触发；状态不变仅新 pending approval 也触发。
  const waitNoPendingAt = '2026-12-22T00:00:06.000Z';
  assert.equal((await mutateAt(waitNoPendingAt, (s) => { s.status = 'waiting_approval'; })).unreadAt, waitNoPendingAt, '进入 waiting_approval 本身触发');
  await svc.markSessionRead(created.id, waitNoPendingAt);
  const pendingOnlyAt = '2026-12-22T00:00:07.000Z';
  const pendingOnly = await mutateAt(pendingOnlyAt, (s) => {
    s.approvals.push({ key: 'unread-approval-2', title: '待审批 2', detail: '', createdAt: pendingOnlyAt, status: 'pending' });
  });
  assert.equal(pendingOnly.unreadAt, pendingOnlyAt, '状态仍 waiting_approval，仅新 pending approval 也触发');

  // 终态 failed / cancelled 写新 marker；同数量 assistant 替换（新 stepId）仍触发。
  await svc.markSessionRead(created.id, pendingOnlyAt);
  const failedAt = '2026-12-22T00:00:08.000Z';
  assert.equal((await mutateAt(failedAt, (s) => { s.status = 'failed'; })).unreadAt, failedAt, '进入 failed 终态写新 marker');
  await svc.markSessionRead(created.id, failedAt);
  const assistantCount = (await store.get(created.id))!.steps.filter((s) => s.kind === 'assistant').length;
  const replaceAt = '2026-12-22T00:00:09.000Z';
  const replaced = await mutateAt(replaceAt, (s) => {
    for (let i = s.steps.length - 1; i >= 0; i -= 1) if (s.steps[i].kind === 'assistant') s.steps.splice(i, 1);
    s.steps.push({ seq: s.steps.length + 1, stepId: 'unread-new-assistant', kind: 'assistant', summary: '新结论', detail: '新结论', timestamp: replaceAt });
  });
  assert.equal(replaced.steps.filter((s) => s.kind === 'assistant').length, assistantCount, '同数量 assistant 替换');
  assert.equal(replaced.unreadAt, replaceAt, '同数量 assistant 替换（新 stepId）仍触发');

  await svc.markSessionRead(created.id, replaceAt);
  assert.equal((await mutateAt('2026-12-22T00:00:10.000Z', (s) => { s.status = 'running'; })).unreadAt, null, '再次 running 不写');
  const cancelledAt = '2026-12-22T00:00:11.000Z';
  assert.equal((await mutateAt(cancelledAt, (s) => { s.status = 'cancelled'; })).unreadAt, cancelledAt, '进入 cancelled 终态写新 marker');

  // 清空后由真实 service 再跑一轮：终态重新写 marker（新 marker = 最新 updatedAt）。
  await svc.markSessionRead(created.id, cancelledAt);
  assert.equal((await store.get(created.id))?.unreadAt, null, '第二轮前已清空');
  await svc.sendMessage({ id: created.id, message: '再跑一轮' });
  const second = await svc.waitForRun(created.id);
  assert.equal(second.status, 'succeeded', second.error ?? '');
  assert.ok(typeof second.unreadAt === 'string' && second.unreadAt.length > 0, '清空后再次终态写新 marker');
  assert.equal(second.unreadAt, second.updatedAt, '新 marker 取最新 updatedAt');

  // 真实审批流：runner 进 waiting_approval 写 marker；清空后 deny 经 compareAndSave 终态再写。
  const approvalRoot = fs.mkdtempSync(path.join(base, 'ws-unread-approval-'));
  const approvalWs = fs.mkdtempSync(path.join(approvalRoot, 'ws-'));
  const approvalStore = new LocalSessionStore(approvalRoot);
  const approvalSvc = new LocalWorkbenchService({
    store: approvalStore, configStore: memoryConfig(), llmFactory: () => llm, approvalRequired: true,
  });
  const approvalSession = await approvalSvc.createSession({ goal: '产出 out.txt', workspaceRoot: approvalWs, model: 'fake-model' });
  await waitUntil(async () => (await approvalStore.get(approvalSession.id))?.status === 'waiting_approval', 'unread 审批');
  const waitingSession = (await approvalStore.get(approvalSession.id))!;
  assert.ok(typeof waitingSession.unreadAt === 'string' && waitingSession.unreadAt.length > 0, '真实审批流进入 waiting_approval 写 unreadAt');
  const pendingApproval = waitingSession.approvals.find((a) => a.status === 'pending')!;
  assert.ok(
    Array.isArray(pendingApproval.optionIds) && pendingApproval.optionIds.length > 0,
    'R16：本地审批单带宿主选项白名单',
  );
  await approvalSvc.markSessionRead(approvalSession.id, waitingSession.unreadAt);
  const denied = await approvalSvc.decideApproval({ id: approvalSession.id, key: pendingApproval.key, decision: 'deny' });
  assert.equal(denied.status, 'failed');
  const deniedRecord = denied.approvals.find((a) => a.key === pendingApproval.key)!;
  assert.equal(deniedRecord.decidedBy, 'local', 'R16：决定人来自本地裁决');
  assert.ok(
    typeof deniedRecord.decidedAt === 'string' && deniedRecord.decidedAt.length > 0,
    'R16：裁决时刻写入',
  );
  assert.ok(typeof denied.unreadAt === 'string' && denied.unreadAt.length > 0, 'compareAndSave 终态 failed 写 unreadAt');
  assert.equal(denied.unreadAt, denied.updatedAt, 'compareAndSave marker 取 after.updatedAt');
  await approvalSvc.waitForRun(approvalSession.id);

  // 纯 helper 边界：marker 截断 ≤64；空 updatedAt 回退当前时间。
  const pure: LocalSession = {
    id: 'pure-unread', title: 't', goal: 'g', workspaceRoot: root, status: 'running',
    createdAt: '2026-12-22T00:00:00.000Z', updatedAt: 'x'.repeat(80), model: 'fake-model', steps: [], approvals: [],
  };
  const pureBefore = snapshotUnreadState(pure);
  pure.status = 'succeeded';
  assert.equal(applyUnreadTransition(pureBefore, pure), true);
  assert.equal(pure.unreadAt, 'x'.repeat(64), 'marker 截断 ≤64');
  const emptyStamp: LocalSession = { ...pure, unreadAt: null, updatedAt: '', status: 'succeeded' };
  const emptyBefore = snapshotUnreadState({ ...emptyStamp, status: 'running' });
  assert.equal(applyUnreadTransition(emptyBefore, emptyStamp), true);
  assert.ok(typeof emptyStamp.unreadAt === 'string' && emptyStamp.unreadAt.length > 0, '空 updatedAt 回退当前时间');
  const legacyAfter = { ...pure, unreadAt: null, status: 'succeeded' as const, steps: [{ seq: 1, kind: 'assistant' as const, summary: 'new', timestamp: 't' }] };
  const legacyBefore = snapshotUnreadState({ ...legacyAfter, steps: [{ seq: 1, kind: 'assistant' as const, summary: 'old', timestamp: 't' }] });
  assert.equal(applyUnreadTransition(legacyBefore, legacyAfter), true, '无 stepId 的旧 assistant 按内容指纹判新');
}

/** R37：追发注入文案（marker 断言 prompt 是否真的消费，正文形状对齐 view-model 的勾选注入）。 */
function injectedContext(marker: string): string {
  return [
    '参考工作区文件：ctx.txt（已注入 20 字符）',
    '<workspace-file path="ctx.txt">',
    marker,
    '</workspace-file>',
  ].join('\n');
}

/** R37 首轮故意失败的方案：同一 run 必须先失败、诊断 retry，才会出现第 2 轮 plan。 */
const FAIL_PLAN = JSON.stringify({
  files: [{ path: 'main.js', content: 'process.exit(3);\n' }],
  entry: { interpreter: 'node', path: 'main.js' },
  notes: 'R37 first round fails',
});

/**
 * R37 ①④：waiting_approval 追发不得注入当前 run。批准后当前 run 直接 trial+verify 收尾，
 * 没有下一轮 plan 消费注入；必须由续跑入口开新一轮，用 pending 注入 + 已落盘 user step
 * 生成 plan。两次追发只能续跑一次，注入正文只出现一次。
 */
async function verifyWaitingApprovalFollowUp(base: string): Promise<void> {
  const root = fs.mkdtempSync(path.join(base, 'ws-pending-followup-'));
  const ws = fs.mkdtempSync(path.join(root, 'ws-'));
  const store = new LocalSessionStore(root);
  const prompts: string[] = [];
  const llm: LlmClient = {
    chat: async ({ messages }) => {
      prompts.push(messages.map((m) => String(m.content)).join('\n'));
      return { ok: true, content: PLAN };
    },
  };
  const svc = new LocalWorkbenchService({
    store, configStore: memoryConfig(), llmFactory: () => llm, approvalRequired: true,
  });
  const created = await svc.createSession({ goal: '等待审批时追发', workspaceRoot: ws, model: 'fake-model' });
  await waitUntil(async () => (await store.get(created.id))?.status === 'waiting_approval', 'R37 等待审批');
  const marker = 'R37-PENDING-MARKER-A';
  const before = prompts.length;
  const first = await svc.sendMessage({ id: created.id, message: '等待审批时追发的第一条' });
  const second = await svc.sendMessage({
    id: created.id,
    message: '等待审批时追发的第二条',
    injectedMessages: [injectedContext(marker)],
  });
  assert.equal(first.status, 'waiting_approval', '追发普通消息不得改变待审批态');
  assert.equal(second.status, 'waiting_approval', '追发注入消息不得改变待审批态');
  assert.ok(second.steps.some((s) => s.kind === 'user' && s.detail === '等待审批时追发的第一条'));
  assert.ok(second.steps.some((s) => s.kind === 'user' && s.detail === '等待审批时追发的第二条'));
  assert.equal(prompts.slice(before).some((p) => p.includes(marker)), false,
    '等待审批时不得把注入内容提前塞给当前 run');
  const pending = second.approvals.find((a) => a.status === 'pending');
  assert.ok(pending, '等待审批必须仍有 pending 审批单');
  await svc.decideApproval({ id: created.id, key: pending!.key, decision: 'grant', scope: 'session' });
  await waitUntil(async () => {
    const row = await store.get(created.id);
    return row?.status === 'succeeded' && row.steps.filter((s) => s.kind === 'plan').length === 2;
  }, 'R37 批准后自动续跑新一轮');
  const final = (await store.get(created.id))!;
  const consumed = prompts.filter((p) => p.includes(marker) && p.includes('请产出（或修正）实现方案'));
  assert.equal(consumed.length, 1, '注入正文必须且只能被一次续跑 plan 消费');
  assert.ok(consumed[0].includes('【第 1 轮】'), '续跑是新 run 的第 1 轮 plan');
  assert.equal(consumed[0].split('等待审批时追发的第一条').length - 1, 1, '第一条追发只出现一次');
  assert.equal(consumed[0].split('等待审批时追发的第二条').length - 1, 1, '第二条追发只出现一次');
  assert.equal(consumed[0].split(marker).length - 1, 1, '注入正文只出现一次');
  assert.equal(final.steps.filter((s) => s.kind === 'plan').length, 2,
    '两次追发只能续跑一轮（幂等）');
  await sleep(200);
  const settled = (await store.get(created.id))!;
  assert.equal(settled.status, 'succeeded');
  assert.equal(settled.steps.filter((s) => s.kind === 'plan').length, 2,
    '续跑收尾后不得再起新一轮');
}

/**
 * R37 ②：运行中追发仍走既有注入，由同一 run 的下一轮 plan 消费（不得改走 pending）。
 * 首轮方案故意试跑失败，诊断 retry 后第 2 轮 plan 才会 flushInjected。
 */
async function verifyRunningFollowUpInjection(base: string): Promise<void> {
  const root = fs.mkdtempSync(path.join(base, 'ws-running-followup-'));
  const ws = fs.mkdtempSync(path.join(root, 'ws-'));
  const store = new LocalSessionStore(root);
  const prompts: string[] = [];
  let planCalls = 0;
  let releasePlan!: () => void;
  const release = new Promise<void>((resolve) => { releasePlan = resolve; });
  let planStarted!: () => void;
  const started = new Promise<void>((resolve) => { planStarted = resolve; });
  const llm: LlmClient = {
    chat: async ({ messages }) => {
      const system = messages.find((m) => m.role === 'system');
      if (typeof system?.content === 'string' && system.content.includes(PREFLIGHT_TAG)) {
        return { ok: true, content: JSON.stringify({ tool: 'done' }) };
      }
      const prompt = messages
        .filter((m) => m.role !== 'system')
        .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')))
        .join('\n');
      prompts.push(prompt);
      if (prompt.includes('试跑未通过')) return { ok: true, content: JSON.stringify({ action: 'retry' }) };
      if (!prompt.includes('请产出（或修正）实现方案')) return { ok: true, content: PLAN };
      planCalls += 1;
      if (planCalls === 1) {
        planStarted();
        await release;
        return { ok: true, content: FAIL_PLAN };
      }
      return { ok: true, content: PLAN };
    },
  };
  const svc = new LocalWorkbenchService({
    store, configStore: memoryConfig(), llmFactory: () => llm, approvalRequired: false,
  });
  const created = await svc.createSession({ goal: '运行中追发', workspaceRoot: ws, model: 'fake-model' });
  await started;
  const marker = 'R37-RUNNING-MARKER-B';
  const sent = await svc.sendMessage({
    id: created.id,
    message: '运行中追发的消息',
    injectedMessages: [injectedContext(marker)],
  });
  assert.equal(sent.status, 'running', '运行中追发仍走当前 run 注入');
  releasePlan();
  await waitUntil(async () => (await store.get(created.id))?.status === 'succeeded',
    'R37 运行中追发后跑完');
  const final = (await store.get(created.id))!;
  assert.equal(final.steps.filter((s) => s.kind === 'plan').length, 2, '同一 run 两轮 plan');
  const consumed = prompts.filter((p) => p.includes(marker));
  assert.equal(consumed.length, 1, '注入正文必须由下一轮 plan 消费且只一次');
  assert.ok(consumed[0].includes('【第 2 轮】'), 'running 追发由当前 run 的第 2 轮 plan 消费');
  assert.equal(consumed[0].split('运行中追发的消息').length - 1, 1, '追发消息正文只出现一次');
}

/** R37 ③：取消/软删是用户显式终止——pending 续跑必须作废，run 收尾后不得起死回生。 */
async function verifyCancelAndSoftDeleteNoResurrect(base: string): Promise<void> {
  {
    const root = fs.mkdtempSync(path.join(base, 'ws-cancel-followup-'));
    const ws = fs.mkdtempSync(path.join(root, 'ws-'));
    const store = new LocalSessionStore(root);
    const prompts: string[] = [];
    const llm: LlmClient = {
      chat: async ({ messages }) => {
        prompts.push(messages.map((m) => String(m.content)).join('\n'));
        return { ok: true, content: PLAN };
      },
    };
    const svc = new LocalWorkbenchService({
      store, configStore: memoryConfig(), llmFactory: () => llm, approvalRequired: true,
    });
    const created = await svc.createSession({ goal: '等待审批后取消', workspaceRoot: ws, model: 'fake-model' });
    await waitUntil(async () => (await store.get(created.id))?.status === 'waiting_approval',
      'R37 取消前等待审批');
    const marker = 'R37-CANCEL-MARKER-C';
    await svc.sendMessage({
      id: created.id, message: '取消前的追发', injectedMessages: [injectedContext(marker)],
    });
    await svc.cancel(created.id);
    await svc.waitForRun(created.id).catch(() => undefined);
    await waitUntil(async () => (await store.get(created.id))?.status === 'cancelled', 'R37 取消收敛');
    await sleep(150);
    const after = (await store.get(created.id))!;
    assert.equal(after.status, 'cancelled');
    assert.equal(after.steps.filter((s) => s.kind === 'plan').length, 1, '取消后不得续跑');
    assert.equal(prompts.some((p) => p.includes(marker)), false, '取消后注入正文不得进 prompt');
  }
  {
    const root = fs.mkdtempSync(path.join(base, 'ws-softdelete-followup-'));
    const ws = fs.mkdtempSync(path.join(root, 'ws-'));
    const store = new LocalSessionStore(root);
    const prompts: string[] = [];
    const llm: LlmClient = {
      chat: async ({ messages }) => {
        prompts.push(messages.map((m) => String(m.content)).join('\n'));
        return { ok: true, content: PLAN };
      },
    };
    const svc = new LocalWorkbenchService({
      store, configStore: memoryConfig(), llmFactory: () => llm, approvalRequired: true,
    });
    const created = await svc.createSession({ goal: '等待审批后软删', workspaceRoot: ws, model: 'fake-model' });
    await waitUntil(async () => (await store.get(created.id))?.status === 'waiting_approval',
      'R37 软删前等待审批');
    const marker = 'R37-SOFT-DELETE-MARKER-D';
    await svc.sendMessage({
      id: created.id, message: '软删前的追发', injectedMessages: [injectedContext(marker)],
    });
    await svc.softDeleteSession(created.id);
    await svc.waitForRun(created.id).catch(() => undefined);
    await waitUntil(async () => {
      const row = await store.get(created.id);
      return row?.status === 'cancelled' && Boolean(row.deletedAt);
    }, 'R37 软删收敛');
    await sleep(150);
    const after = (await store.get(created.id))!;
    assert.ok(after.deletedAt, '软删标记必须保留');
    assert.equal(after.status, 'cancelled');
    assert.equal(after.steps.filter((s) => s.kind === 'plan').length, 1, '软删后不得续跑');
    assert.equal(prompts.some((p) => p.includes(marker)), false, '软删后注入正文不得进 prompt');
  }
}

/** R37 追发可靠性总入口：waiting_approval 续跑 / running 注入 / 取消软删不复活。 */
async function verifyFollowUpReliability(base: string): Promise<void> {
  await verifyWaitingApprovalFollowUp(base);
  await verifyRunningFollowUpInjection(base);
  await verifyCancelAndSoftDeleteNoResurrect(base);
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
      assert.match(pending.ruleFingerprint ?? '', /^[0-9a-f]{16}$/, 'R93：审批单带规则指纹');
      await approvalService.decideApproval({ id: s.id, key: pending.key, decision: 'grant', scope: 'session' });
      const first = await approvalService.waitForRun(s.id);
      assert.equal(first.status, 'succeeded', first.error ?? '');
      assert.deepEqual(first.approvalRules, [
        { tool: 'local.trialRun', fingerprint: pending.ruleFingerprint, decision: 'grant', scope: 'session' },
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
        { tool: 'local.trialRun', fingerprint: p2.ruleFingerprint, decision: 'grant', scope: 'workspace' },
      ], 'service 必须按会话 workspaceRoot 写工作区规则');
      const legacyRulesPath = path.join(base, 'local-agent', 'workspace-approval-rules.json');
      assert.equal(fs.existsSync(legacyRulesPath), false,
        'service 不得再把 workspace 规则写回旧全局文件');

      // 8b. 无参调用仍只读旧全局文件：显式写入旧文件验证兼容契约，不掩盖新行为。
      fs.writeFileSync(legacyRulesPath, JSON.stringify({
        version: 1,
        rules: [{ tool: 'legacy.only', decision: 'grant', scope: 'workspace' }],
      }));
      // R93：旧全局文件里按 tool 名存的规则（无 fingerprint）读取即丢弃，不再宽匹配放行。
      assert.deepEqual(await approvalStore.getWorkspaceApprovalRules(), [],
        '按 tool 名存的旧规则读取即丢弃（首次需重新确认）');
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
    await verifySessionSearchIndex(base, llm);

    // 15. R27：思考档位持久化 + 本地 provider override + relay 不注入。
    await verifySessionThoughtLevel(base);
    // 16. R34 P2-11：unreadAt 写入链（真 store + 真 service）。
    await verifyUnreadWriteChain(base, llm);
    await verifyFollowUpReliability(base);

    console.log('local-agent/service selftest ok');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
    resetServiceSelftestStorageStub();
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
