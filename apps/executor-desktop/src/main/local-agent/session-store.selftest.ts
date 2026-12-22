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
        approvalRules: [{ tool: 'x', decision: 'grant', scope: 'session' }],
      });
      const saved = await store.save(s);
      assert.deepEqual(saved.steps[0].toolPart, { tool: 'x', status: 'ok', input: 'in', output: 'out' });
      assert.equal(saved.approvals[0].reason, 'r');
      assert.equal(saved.approvals[0].tool, 'x');
      assert.deepEqual(saved.approvalRules, [{ tool: 'x', decision: 'grant', scope: 'session' }]);
      assert.deepEqual((await store.get(s.id))?.approvalRules, [{ tool: 'x', decision: 'grant', scope: 'session' }]);
    }

    // 7b. R24：按 workspaceRoot 隔离规则；旧全局文件只迁移一次，危险输入不落盘
    {
      const wsA = fs.mkdtempSync(path.join(base, 'rules-a-'));
      const wsB = fs.mkdtempSync(path.join(base, 'rules-b-'));
      const legacyPath = path.join(base, 'local-agent', 'workspace-approval-rules.json');

      await store.addWorkspaceApprovalRule(
        { tool: 'tool.a', decision: 'grant', scope: 'workspace' }, wsA);
      await store.addWorkspaceApprovalRule(
        { tool: 'tool.b', decision: 'deny', scope: 'workspace' }, wsB);
      assert.deepEqual(await store.getWorkspaceApprovalRules(wsA), [
        { tool: 'tool.a', decision: 'grant', scope: 'workspace' },
      ], 'workspace A 只看到自己的规则');
      assert.deepEqual(await store.getWorkspaceApprovalRules(wsB), [
        { tool: 'tool.b', decision: 'deny', scope: 'workspace' },
      ], 'workspace B 只看到自己的规则');
      assert.equal(fs.existsSync(legacyPath), false, 'scoped 写入不得创建旧全局文件');

      fs.writeFileSync(legacyPath, JSON.stringify({
        version: 1,
        rules: [
          { tool: 'legacy.1', decision: 'grant', scope: 'workspace' },
          { tool: 'legacy.2', decision: 'deny', scope: 'workspace' },
        ],
      }));
      const wsM1 = fs.mkdtempSync(path.join(base, 'rules-migrate-1-'));
      assert.deepEqual(await store.getWorkspaceApprovalRules(wsM1), [
        { tool: 'legacy.1', decision: 'grant', scope: 'workspace' },
        { tool: 'legacy.2', decision: 'deny', scope: 'workspace' },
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
        rules: [{ tool: 'legacy.changed', decision: 'grant', scope: 'workspace' }],
      }));
      assert.deepEqual(await store.getWorkspaceApprovalRules(wsM1), [
        { tool: 'legacy.1', decision: 'grant', scope: 'workspace' },
        { tool: 'legacy.2', decision: 'deny', scope: 'workspace' },
      ], '独立文件已存在时不得重复迁移');
      assert.equal(fs.readFileSync(path.join(scopedDir, migratedFile!), 'utf8'), migratedBytes,
        '重复读取不得改写独立文件');

      const wsM2 = fs.mkdtempSync(path.join(base, 'rules-migrate-2-'));
      assert.deepEqual(await store.getWorkspaceApprovalRules(wsM2), [
        { tool: 'legacy.changed', decision: 'grant', scope: 'workspace' },
      ], '其它工作区仍从保留的旧文件迁移');

      assert.deepEqual(await store.getWorkspaceApprovalRules('   '), [
        { tool: 'legacy.changed', decision: 'grant', scope: 'workspace' },
      ], '空白 workspaceRoot 回落旧全局文件');
      assert.deepEqual(await store.getWorkspaceApprovalRules(undefined), [
        { tool: 'legacy.changed', decision: 'grant', scope: 'workspace' },
      ], '不传 workspaceRoot 保持旧行为');
      assert.deepEqual(await store.getWorkspaceApprovalRules(123 as never), [
        { tool: 'legacy.changed', decision: 'grant', scope: 'workspace' },
      ], '非字符串 workspaceRoot 回落旧行为');
      await store.addWorkspaceApprovalRule(
        { tool: 'legacy.global', decision: 'deny', scope: 'workspace' }, '  ');
      assert.deepEqual(await store.getWorkspaceApprovalRules(), [
        { tool: 'legacy.changed', decision: 'grant', scope: 'workspace' },
        { tool: 'legacy.global', decision: 'deny', scope: 'workspace' },
      ], '脏值写入仍走旧全局文件');

      await assert.rejects(store.getWorkspaceApprovalRules('../escape'), /workspaceRoot/,
        '路径穿越必须拒绝');
      await assert.rejects(store.getWorkspaceApprovalRules(`/tmp/${'x'.repeat(4_100)}`), /workspaceRoot/,
        '超长 workspaceRoot 必须拒绝');
      await assert.rejects(store.addWorkspaceApprovalRule(
        { tool: 'evil', decision: 'grant', scope: 'workspace' }, '/tmp/../etc'), /workspaceRoot/,
      'add 路径穿越必须拒绝');
    }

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

    console.log('local-agent/session-store selftest ok');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
