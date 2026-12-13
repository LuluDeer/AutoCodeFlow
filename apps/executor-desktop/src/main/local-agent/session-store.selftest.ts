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
