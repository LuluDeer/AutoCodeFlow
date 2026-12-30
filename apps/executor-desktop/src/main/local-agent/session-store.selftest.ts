/** session-store 自检：真临时目录落盘，覆盖 CRUD/损坏跳过/步数上限/并发串行写。 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { LocalSessionStore, normalizeLocalSession } from './session-store';
import type { LocalSession } from './types';

function makeSession(id: string, overrides: Partial<LocalSession> = {}): LocalSession {
  const now = new Date().toISOString();
  return {
    id,
    title: 'demo',
    goal: 'goal',
    workspaceRoot: os.tmpdir(),
    status: 'idle',
    createdAt: now,
    updatedAt: now,
    model: 'm',
    steps: [],
    approvals: [],
    ...overrides,
  };
}

interface IoCounters {
  reads: number;
  writes: number;
  renames: number;
  readBytes: number;
  writeBytes: number;
  sessionReads: number;
  sessionWrites: number;
  indexReads: number;
  indexWrites: number;
}

/**
 * 给 node:fs 模块对象打点（store 的 __importStar getter 读同一对象），只统计会话/index。
 * 用于确定性回归断言：读次数、写次数、字节数，而不是计时抖动。
 */
function measureStoreIo(): { io: IoCounters; restore: () => void } {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const nativeFs = require('node:fs') as typeof fs;
  const mutable = nativeFs as unknown as Record<string, unknown>;
  const originalRead = nativeFs.readFileSync;
  const originalWrite = nativeFs.writeFileSync;
  const originalRename = nativeFs.renameSync;
  const io: IoCounters = {
    reads: 0, writes: 0, renames: 0, readBytes: 0, writeBytes: 0,
    sessionReads: 0, sessionWrites: 0, indexReads: 0, indexWrites: 0,
  };
  const classify = (file: unknown): 'session' | 'index' | null => {
    const name = String(file);
    if (name.includes('index.json')) return 'index';
    // 读写目标两类：正式文件 <id>.json 与 tmp 文件 <id>.json.<pid>.<uuid>.tmp。
    if (name.endsWith('.json') || name.includes('.json.')) return 'session';
    return null;
  };
  mutable.readFileSync = function (file: unknown, ...rest: unknown[]): unknown {
    const out = (originalRead as unknown as (...a: unknown[]) => unknown).apply(nativeFs, [file, ...rest]);
    const bytes = Buffer.isBuffer(out) ? out.length : Buffer.byteLength(String(out));
    io.reads += 1;
    io.readBytes += bytes;
    const kind = classify(file);
    if (kind === 'session') io.sessionReads += 1;
    else if (kind === 'index') io.indexReads += 1;
    return out;
  };
  mutable.writeFileSync = function (file: unknown, data: unknown, ...rest: unknown[]): unknown {
    const out = (originalWrite as unknown as (...a: unknown[]) => unknown).apply(nativeFs, [file, data, ...rest]);
    const bytes = Buffer.isBuffer(data) ? data.length : Buffer.byteLength(String(data));
    io.writes += 1;
    io.writeBytes += bytes;
    const kind = classify(file);
    if (kind === 'session') io.sessionWrites += 1;
    else if (kind === 'index') io.indexWrites += 1;
    return out;
  };
  mutable.renameSync = function (...args: unknown[]): unknown {
    io.renames += 1;
    return (originalRename as unknown as (...a: unknown[]) => unknown).apply(nativeFs, args);
  };
  return {
    io,
    restore: () => {
      mutable.readFileSync = originalRead;
      mutable.writeFileSync = originalWrite;
      mutable.renameSync = originalRename;
    },
  };
}

/** R24：按 workspaceRoot 隔离规则；旧全局文件只迁移一次，危险输入不落盘。 */
async function checkWorkspaceApprovalRuleScoping(store: LocalSessionStore, base: string): Promise<void> {
  const wsA = fs.mkdtempSync(path.join(base, 'rules-a-'));
  const wsB = fs.mkdtempSync(path.join(base, 'rules-b-'));
  const legacyPath = path.join(base, 'local-agent', 'workspace-approval-rules.json');
  const fpA = 'aaaaaaaaaaaaaaaa';
  const fpB = 'bbbbbbbbbbbbbbbb';
  const fpA2 = 'cccccccccccccccc';
  const fpL1 = '1111111111111111';
  const fpL2 = '2222222222222222';
  const fpChanged = '3333333333333333';
  const fpGlobal = '4444444444444444';

  await store.addWorkspaceApprovalRule(
    { tool: 'tool.a', fingerprint: fpA, decision: 'grant', scope: 'workspace' }, wsA);
  await store.addWorkspaceApprovalRule(
    { tool: 'tool.b', fingerprint: fpB, decision: 'deny', scope: 'workspace' }, wsB);
  assert.deepEqual(await store.getWorkspaceApprovalRules(wsA), [
    { tool: 'tool.a', fingerprint: fpA, decision: 'grant', scope: 'workspace' },
  ], 'workspace A 只看到自己的规则');
  assert.deepEqual(await store.getWorkspaceApprovalRules(wsB), [
    { tool: 'tool.b', fingerprint: fpB, decision: 'deny', scope: 'workspace' },
  ], 'workspace B 只看到自己的规则');
  assert.equal(fs.existsSync(legacyPath), false, 'scoped 写入不得创建旧全局文件');

  // R93：规则按精确指纹去重——同 tool 不同指纹各自成条，不互相覆盖；同指纹覆盖写。
  await store.addWorkspaceApprovalRule(
    { tool: 'tool.a', fingerprint: fpA2, decision: 'deny', scope: 'workspace' }, wsA);
  assert.equal((await store.getWorkspaceApprovalRules(wsA)).length, 2, '同 tool 不同指纹各自成规则');
  await store.addWorkspaceApprovalRule(
    { tool: 'tool.a', fingerprint: fpA, decision: 'deny', scope: 'workspace' }, wsA);
  assert.deepEqual(await store.getWorkspaceApprovalRules(wsA), [
    { tool: 'tool.a', fingerprint: fpA2, decision: 'deny', scope: 'workspace' },
    { tool: 'tool.a', fingerprint: fpA, decision: 'deny', scope: 'workspace' },
  ], '同指纹覆盖写（不新增重复项）');

  fs.writeFileSync(legacyPath, JSON.stringify({
    version: 1,
    rules: [
      { tool: 'legacy.1', fingerprint: fpL1, decision: 'grant', scope: 'workspace' },
      { tool: 'legacy.2', fingerprint: fpL2, decision: 'deny', scope: 'workspace' },
    ],
  }));
  const wsM1 = fs.mkdtempSync(path.join(base, 'rules-migrate-1-'));
  assert.deepEqual(await store.getWorkspaceApprovalRules(wsM1), [
    { tool: 'legacy.1', fingerprint: fpL1, decision: 'grant', scope: 'workspace' },
    { tool: 'legacy.2', fingerprint: fpL2, decision: 'deny', scope: 'workspace' },
  ], '旧全局规则首次迁移到该工作区');
  assert.equal(fs.existsSync(legacyPath), true, '旧全局文件保留给其它工作区');

  const scopedDir = path.join(base, 'local-agent', 'workspace-rules');
  const scopedFiles = fs.readdirSync(scopedDir).filter((f) => f.endsWith('.json'));
  assert.equal(scopedFiles.length, 3, '两个隔离工作区 + 一个迁移工作区各一份独立文件');
  const migratedFile = scopedFiles.find((f) =>
    fs.readFileSync(path.join(scopedDir, f), 'utf8').includes('legacy.1'));
  assert.ok(migratedFile, '迁移结果必须落盘');
  const migratedBytes = fs.readFileSync(path.join(scopedDir, migratedFile!), 'utf8');

  fs.writeFileSync(legacyPath, JSON.stringify({
    version: 1,
    rules: [{ tool: 'legacy.changed', fingerprint: fpChanged, decision: 'grant', scope: 'workspace' }],
  }));
  assert.deepEqual(await store.getWorkspaceApprovalRules(wsM1), [
    { tool: 'legacy.1', fingerprint: fpL1, decision: 'grant', scope: 'workspace' },
    { tool: 'legacy.2', fingerprint: fpL2, decision: 'deny', scope: 'workspace' },
  ], '独立文件已存在时不得重复迁移');
  assert.equal(fs.readFileSync(path.join(scopedDir, migratedFile!), 'utf8'), migratedBytes,
    '重复读取不得改写独立文件');

  const wsM2 = fs.mkdtempSync(path.join(base, 'rules-migrate-2-'));
  assert.deepEqual(await store.getWorkspaceApprovalRules(wsM2), [
    { tool: 'legacy.changed', fingerprint: fpChanged, decision: 'grant', scope: 'workspace' },
  ], '其它工作区仍从保留的旧文件迁移');

  assert.deepEqual(await store.getWorkspaceApprovalRules('   '), [
    { tool: 'legacy.changed', fingerprint: fpChanged, decision: 'grant', scope: 'workspace' },
  ], '空白 workspaceRoot 回落旧全局文件');
  assert.deepEqual(await store.getWorkspaceApprovalRules(undefined), [
    { tool: 'legacy.changed', fingerprint: fpChanged, decision: 'grant', scope: 'workspace' },
  ], '不传 workspaceRoot 保持旧行为');
  assert.deepEqual(await store.getWorkspaceApprovalRules(123 as never), [
    { tool: 'legacy.changed', fingerprint: fpChanged, decision: 'grant', scope: 'workspace' },
  ], '非字符串 workspaceRoot 回落旧行为');
  await store.addWorkspaceApprovalRule(
    { tool: 'legacy.global', fingerprint: fpGlobal, decision: 'deny', scope: 'workspace' }, '  ');
  assert.deepEqual(await store.getWorkspaceApprovalRules(), [
    { tool: 'legacy.changed', fingerprint: fpChanged, decision: 'grant', scope: 'workspace' },
    { tool: 'legacy.global', fingerprint: fpGlobal, decision: 'deny', scope: 'workspace' },
  ], '脏值写入仍走旧全局文件');

  // R93：按 tool 名存的旧规则（无 fingerprint）读取即丢弃，不得宽匹配放行。
  fs.writeFileSync(legacyPath, JSON.stringify({
    version: 1,
    rules: [{ tool: 'legacy.tool-only', decision: 'grant', scope: 'workspace' }],
  }));
  assert.deepEqual(await store.getWorkspaceApprovalRules(), [], '按 tool 名存的旧规则读取即丢弃');
  assert.deepEqual(await store.getWorkspaceApprovalRules(wsM2), [
    { tool: 'legacy.changed', fingerprint: fpChanged, decision: 'grant', scope: 'workspace' },
  ], '丢弃旧规则不影响已有 scoped 规则');

  await assert.rejects(store.getWorkspaceApprovalRules('../escape'), /workspaceRoot/,
    '路径穿越必须拒绝');
  await assert.rejects(store.getWorkspaceApprovalRules(`/tmp/${'x'.repeat(4_100)}`), /workspaceRoot/,
    '超长 workspaceRoot 必须拒绝');
  await assert.rejects(store.addWorkspaceApprovalRule(
    { tool: 'evil', fingerprint: 'dddddddddddddddd', decision: 'grant', scope: 'workspace' }, '/tmp/../etc'), /workspaceRoot/,
  'add 路径穿越必须拒绝');
}

/**
 * R33 性能回归：runner 热路径单次 CAS 读改写 + 未变 index 合并写（确定性计数，不看计时）。
 */
async function checkCompareAndMutateHotPath(store: LocalSessionStore, indexPath: string): Promise<void> {
  const perfId = randomUUID();
  const seedSteps = Array.from({ length: 200 }, (_, i) => ({
    seq: i + 1,
    stepId: `seed-${i}`,
    kind: 'tool' as const,
    summary: `seed step ${i}`,
    detail: 'd'.repeat(512),
    timestamp: new Date().toISOString(),
  }));
  await store.save(makeSession(perfId, { status: 'running', steps: seedSteps }));
  const metered = measureStoreIo();
  try {
    for (let i = 0; i < 50; i += 1) {
      const result = await store.compareAndMutate(perfId, 0, (s) => {
        const seq = s.steps.reduce((max, step) => Math.max(max, step.seq), 0) + 1;
        s.steps.push({
          seq, stepId: `new-${i}`, kind: 'system', summary: `step ${i}`,
          timestamp: new Date().toISOString(),
        });
        s.updatedAt = new Date().toISOString();
        s.runEpoch = 0;
      });
      assert.ok(result && !result.stale);
    }
    // 旧 get()+compareAndSave() 每步：2 次会话读、2 次 index 读、1 次会话写、1 次 index 写；
    // 现在：单次入队 CAS 读 1 次会话 + 1 次 index，仅 updatedAt 变化时跳过整份 index 写。
    assert.equal(metered.io.sessionReads, 50, '每次 compareAndMutate 只读一遍完整会话');
    assert.equal(metered.io.sessionWrites, 50, '每步仍各原子落盘一次（崩溃安全不降级）');
    assert.equal(metered.io.indexReads, 50, 'index 每次只读一遍（回滚快照复用同一份）');
    assert.equal(metered.io.indexWrites, 0, '仅 updatedAt 变化不重写整份 index');
    assert.ok(metered.io.renames >= 50, '会话仍走 tmp+rename 原子写');
  } finally {
    metered.restore();
  }
  const afterLoop = await store.get(perfId);
  assert.equal(afterLoop?.steps.length, 250);
  assert.deepEqual(afterLoop!.steps.map((s) => s.seq), Array.from({ length: 250 }, (_, i) => i + 1));
  assert.equal(new Set(afterLoop!.steps.map((s) => s.stepId)).size, 250, '追加不丢不重');
  assert.equal(afterLoop!.steps[0]!.stepId, 'seed-0');
  assert.equal(afterLoop!.steps[249]!.stepId, 'new-49');
  const listed = (await store.list()).find((s) => s.id === perfId);
  assert.equal(listed?.steps.length, 250, 'list() 读面与会话文件一致（index 元数据滞后不影响）');
  assert.equal(listed?.updatedAt, afterLoop!.updatedAt);

  // epoch 失配：不 mutate、不落盘，返回最新落盘会话。
  const stale = await store.compareAndMutate(perfId, 7, (s) => { s.steps.pop(); });
  assert.equal(stale?.stale, true);
  assert.equal(stale?.saved.steps.length, 250);
  assert.equal((await store.get(perfId))?.steps.length, 250, 'stale CAS 不落盘');
  assert.equal(await store.compareAndMutate(randomUUID(), 0, () => undefined), null,
    '不存在的会话返回 null，不新建文件');

  // 语义字段变化（状态迁移）仍刷新 index 条目。
  const transition = measureStoreIo();
  try {
    const moved = await store.compareAndMutate(perfId, 0, (s) => { s.status = 'succeeded'; });
    assert.equal(moved?.stale, false);
    assert.equal(moved?.saved.status, 'succeeded');
    assert.equal(transition.io.indexWrites, 1, '状态迁移必须刷新 index');
  } finally {
    transition.restore();
  }
  const entries = JSON.parse(fs.readFileSync(indexPath, 'utf8')).entries as Array<{
    id: string; status: string; title: string; updatedAt: string;
  }>;
  assert.equal(entries.find((e) => e.id === perfId)?.status, 'succeeded');
  assert.equal(entries.find((e) => e.id === perfId)?.title, 'demo');

  // 软删/恢复仍按 index 的 deletedAt 生效；list 排除、恢复后回来。
  assert.equal(await store.softDelete(perfId), true);
  assert.equal((await store.list()).some((s) => s.id === perfId), false);
  assert.ok((await store.listIncludingDeleted()).find((s) => s.id === perfId)?.deletedAt);
  assert.ok(await store.restore(perfId));
  assert.equal((await store.list()).some((s) => s.id === perfId), true);
}

/** R33：index 缺失时按磁盘重建不抹其它会话；并发 CAS 整段入队不丢步。 */
async function checkCompareAndMutateRecovery(store: LocalSessionStore, indexPath: string): Promise<void> {
  // 10b. index 缺失/损坏时 compareAndMutate 仍按磁盘重建 index，不把其它会话抹掉。
  {
    const keepId = randomUUID();
    const targetId = randomUUID();
    await store.save(makeSession(keepId));
    await store.save(makeSession(targetId));
    fs.rmSync(indexPath, { force: true });
    const result = await store.compareAndMutate(targetId, 0, (s) => { s.status = 'succeeded'; });
    assert.equal(result?.stale, false);
    assert.ok(fs.existsSync(indexPath), 'index 缺失时下一次写入必须重建');
    const rebuilt = JSON.parse(fs.readFileSync(indexPath, 'utf8')).entries as Array<{ id: string; status: string }>;
    assert.ok(rebuilt.some((e) => e.id === keepId), 'index 缺失时按磁盘重建，不抹掉其它会话');
    assert.equal(rebuilt.find((e) => e.id === targetId)?.status, 'succeeded');
  }

  // 10c. 并发 CAS 追加不丢步：读改写整段在一个队列任务内完成（旧 get+compareAndSave 可交错丢写）。
  {
    const raceId = randomUUID();
    await store.save(makeSession(raceId, { status: 'running' }));
    await Promise.all(Array.from({ length: 20 }, (_, i) =>
      store.compareAndMutate(raceId, 0, (s) => {
        const seq = s.steps.reduce((max, step) => Math.max(max, step.seq), 0) + 1;
        s.steps.push({
          seq, stepId: `race-${i}`, kind: 'system', summary: `race ${i}`,
          timestamp: new Date().toISOString(),
        });
      }),
    ));
    const raced = await store.get(raceId);
    assert.equal(raced?.steps.length, 20, '并发 compareAndMutate 不丢步');
    assert.deepEqual(raced!.steps.map((s) => s.seq), Array.from({ length: 20 }, (_, i) => i + 1));
    assert.equal(new Set(raced!.steps.map((s) => s.stepId)).size, 20);
  }
}

async function main(): Promise<void> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'local-store-selftest-'));
  try {
    const store = new LocalSessionStore(base);
    assert.equal(store.getSessionsDir(), path.join(base, 'local-agent', 'sessions'));

    // 1. CRUD + index 原子写
    const a = makeSession(randomUUID());
    const saved = await store.save(a);
    assert.equal((await store.get(saved.id))?.title, 'demo');
    assert.equal((await store.list()).length, 1);
    const indexPath = path.join(store.getSessionsDir(), 'index.json');
    assert.ok(fs.existsSync(indexPath), 'index.json 必须落盘');
    assert.equal(JSON.parse(fs.readFileSync(indexPath, 'utf8')).entries[0].id, saved.id);
    assert.equal(fs.readdirSync(store.getSessionsDir()).some((f) => f.endsWith('.tmp')), false);

    // 2. R397 DL-06：损坏/缺字段会话生成合成错误行，不再静默消失；磁盘文件保留
    fs.writeFileSync(path.join(store.getSessionsDir(), 'broken.json'), '{ this is not json');
    fs.writeFileSync(path.join(store.getSessionsDir(), 'shape.json'), JSON.stringify({ id: 'x' }));
    const afterCorrupt = await store.listIncludingDeleted();
    const brokenRow = afterCorrupt.find((s) => s.id === 'broken');
    const shapeRow = afterCorrupt.find((s) => s.id === 'shape');
    assert.ok(brokenRow, '损坏 JSON 必须生成错误行');
    assert.equal(brokenRow!.readError, true);
    assert.equal(brokenRow!.status, 'failed');
    assert.equal(brokenRow!.title, '读取失败');
    assert.match(brokenRow!.errorMessage ?? '', /该会话数据损坏/);
    assert.match(brokenRow!.errorMessage ?? '', /文件/);
    assert.equal(brokenRow!.errorMessage?.includes('{ this is not json'), false, '错误行不得回显原始 JSON');
    assert.ok(shapeRow?.readError, '缺字段会话生成错误行');
    assert.ok(fs.existsSync(path.join(store.getSessionsDir(), 'broken.json')), '坏文件保留供修复');
    assert.equal((await store.get('broken'))?.readError, true, 'get 也返回错误行');

    // 2b. 部分字段会话补齐必填字段，不产生空白/错误行
    fs.writeFileSync(path.join(store.getSessionsDir(), 'partial.json'), JSON.stringify({
      id: 'partial', title: '部分字段', goal: 'goal', status: 'running', steps: [], approvals: [],
    }));
    const partial = await store.get('partial');
    assert.ok(partial, '部分字段会话可读');
    assert.notEqual(partial!.readError, true);
    assert.ok(partial!.createdAt.length > 0, 'createdAt 补齐');
    assert.equal(partial!.model, 'default', 'model 补齐');
    assert.equal(partial!.steps.length, 0);

    // 2c. 错误行软删/恢复可用，且不覆盖坏文件
    const brokenBytes = fs.readFileSync(path.join(store.getSessionsDir(), 'broken.json'), 'utf8');
    assert.equal(await store.softDelete('broken'), true);
    assert.ok((await store.listIncludingDeleted()).find((s) => s.id === 'broken')?.deletedAt, '错误行可软删');
    assert.ok((await store.restore('broken')), '错误行可恢复');
    assert.equal(fs.readFileSync(path.join(store.getSessionsDir(), 'broken.json'), 'utf8'), brokenBytes, '坏文件字节不变');

    // 3. steps 上限 500（保留最新 500 且 seq 连续）
    const big = makeSession(randomUUID(), {
      steps: Array.from({ length: 700 }, (_, i) => ({
        seq: i + 1, kind: 'system' as const, summary: `s${i}`, timestamp: new Date().toISOString(),
      })),
    });
    const bigSaved = await store.save(big);
    assert.equal(bigSaved.steps.length, 500);
    assert.equal(bigSaved.steps[0].summary, 's200');
    assert.equal(bigSaved.steps[499].seq, 500);

    // 4. 并发串行写：20 个 update 不丢步
    const c = makeSession(randomUUID());
    await store.save(c);
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.update(c.id, (s) => {
      s.steps.push({ seq: s.steps.length + 1, kind: 'system', summary: `c${i}`, timestamp: new Date().toISOString() });
    })));
    const final = await store.get(c.id);
    assert.equal(final?.steps.length, 20);
    assert.deepEqual([...new Set(final!.steps.map((s) => s.seq))].sort((x, y) => x - y),
      Array.from({ length: 20 }, (_, i) => i + 1));

    // 5. normalize 对外部脏输入收敛
    const dirty = normalizeLocalSession(makeSession(randomUUID(), {
      status: 'weird' as never,
      steps: [{ seq: NaN, kind: 'evil' as never, summary: 'x', timestamp: '' }],
    }));
    assert.equal(dirty.status, 'idle');
    assert.equal(dirty.steps[0].kind, 'system');
    assert.equal(dirty.steps[0].seq, 1);

    // 5b. R27：会话思考档位 —— 合法值落盘、'off' 合法、脏值/超长回落 undefined、空值清除。
    {
      const off = normalizeLocalSession(makeSession(randomUUID(), { thoughtLevel: ' off ' }));
      assert.equal(off.thoughtLevel, 'off', "'off' 是合法显式关闭值");
      assert.equal(normalizeLocalSession(makeSession(randomUUID(), { thoughtLevel: 'bad value!' })).thoughtLevel,
        undefined, '脏值必须回落 undefined');
      assert.equal(normalizeLocalSession(makeSession(randomUUID(), { thoughtLevel: 'x'.repeat(33) })).thoughtLevel,
        undefined, '超长档位必须回落 undefined');
      assert.equal(normalizeLocalSession(makeSession(randomUUID(), { thoughtLevel: 42 as never })).thoughtLevel,
        undefined, '非字符串档位必须回落 undefined');

      const thought = makeSession(randomUUID(), { thoughtLevel: 'high' });
      const savedThought = await store.save(thought);
      assert.equal(savedThought.thoughtLevel, 'high');
      assert.equal((await store.get(thought.id))?.thoughtLevel, 'high', '思考档位必须持久化');
      await store.setThoughtLevel(thought.id, 'off');
      assert.equal((await store.get(thought.id))?.thoughtLevel, 'off');
      await store.setThoughtLevel(thought.id, '');
      assert.equal((await store.get(thought.id))?.thoughtLevel, undefined, '空串清除覆盖');
      await assert.rejects(store.setThoughtLevel(thought.id, 'bad value!'), /非法思考档位/);
    }

    // 7. 新字段落盘：toolPart / approvalRules / approval.scope+reason+tool
    {
      const now = new Date().toISOString();
      const s = makeSession(randomUUID(), {
        steps: [{
          seq: 1, kind: 'tool', summary: 't', timestamp: now, toolName: 'x',
          toolPart: { tool: 'x', status: 'ok', input: 'in', output: 'out' },
        }],
        approvals: [{
          key: 'k', title: 't', detail: 'd', createdAt: now, status: 'denied',
          scope: 'session', reason: 'r', tool: 'x',
        }],
        approvalRules: [{ tool: 'x', fingerprint: 'abcdef0123456789', decision: 'grant', scope: 'session' }],
      });
      const saved = await store.save(s);
      assert.deepEqual(saved.steps[0].toolPart, { tool: 'x', status: 'ok', input: 'in', output: 'out' });
      assert.equal(saved.approvals[0].reason, 'r');
      assert.equal(saved.approvals[0].tool, 'x');
      assert.deepEqual(saved.approvalRules, [{ tool: 'x', fingerprint: 'abcdef0123456789', decision: 'grant', scope: 'session' }]);
      assert.deepEqual((await store.get(s.id))?.approvalRules, [{ tool: 'x', fingerprint: 'abcdef0123456789', decision: 'grant', scope: 'session' }]);
      // R93：按 tool 名存的旧规则（无 fingerprint）读取即丢弃，不得宽匹配放行。
      const legacyRuleSession = makeSession(randomUUID(), {
        approvalRules: [{ tool: 'x', decision: 'grant', scope: 'session' } as never],
      });
      const savedLegacy = await store.save(legacyRuleSession);
      assert.equal(savedLegacy.approvalRules, undefined, '按 tool 名存的旧规则读取即丢弃');
    }

    // 7b. R24：按 workspaceRoot 隔离规则；旧全局文件只迁移一次，危险输入不落盘
    await checkWorkspaceApprovalRuleScoping(store, base);

    // 8. delete 同步更新 index
    assert.equal(await store.delete(saved.id), true);
    assert.equal(await store.get(saved.id), null);
    assert.equal(JSON.parse(fs.readFileSync(indexPath, 'utf8')).entries.some((e: { id: string }) => e.id === saved.id), false);

    // 9. R397 DL-07：index 写失败时会话文件不落盘，抛结构化错误
    const blockedId = randomUUID();
    fs.rmSync(indexPath, { recursive: true, force: true });
    fs.mkdirSync(indexPath);
    let writeFailure: Error | null = null;
    try {
      await store.save(makeSession(blockedId));
    } catch (error) {
      writeFailure = error as Error;
    }
    assert.ok(writeFailure, 'index 写失败必须抛错，不静默吞掉');
    assert.equal(writeFailure!.name, 'SessionWriteError');
    assert.match(writeFailure!.message, /请重试/);
    assert.equal(fs.existsSync(path.join(store.getSessionsDir(), `${blockedId}.json`)), false, 'index 失败不得落盘会话文件');
    fs.rmSync(indexPath, { recursive: true, force: true });
    assert.equal(fs.readdirSync(store.getSessionsDir()).some((f) => f.endsWith('.tmp')), false, '不留半写临时文件');

    // 10. R33 性能回归：runner 热路径单次 CAS 读改写 + 未变 index 合并写（确定性计数，不看计时）。
    await checkCompareAndMutateHotPath(store, indexPath);

    // 10b/10c. index 缺失时按磁盘重建不抹其它会话；并发 CAS 整段入队不丢步。
    await checkCompareAndMutateRecovery(store, indexPath);

    // 11. Wave 58 P1-2：activePlanGrant.sideEffectsUsed 持久化白名单与非法值清洗
    {
      const grantId = randomUUID();
      const digest = 'a'.repeat(64);
      const withGrant = makeSession(grantId, {
        permissionMode: 'full_access',
        activePlanGrant: {
          version: 1,
          planDigest: digest,
          approvedStepIds: ['plan-1-abc'],
          skippedStepIds: [],
          targetMode: 'full_access',
          allowedScope: {
            tools: ['local.edit', 'local.trialRun'],
            pathPrefixes: ['.'],
            maxSideEffects: 3,
          },
          sideEffectsUsed: 2,
          sessionId: grantId,
          approvedAt: new Date().toISOString(),
        },
      });
      await store.save(withGrant);
      const loaded = await store.get(grantId);
      assert.equal(loaded?.activePlanGrant?.sideEffectsUsed, 2);
      assert.deepEqual(loaded?.activePlanGrant?.allowedScope.pathPrefixes, ['.']);

      await store.update(grantId, (s) => {
        if (s.activePlanGrant) s.activePlanGrant.sideEffectsUsed = -5;
      });
      const sanitized = await store.get(grantId);
      assert.equal(sanitized?.activePlanGrant?.sideEffectsUsed, undefined, '负数 sideEffectsUsed 不得落盘');
    }

    console.log('local-agent/session-store selftest ok');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
