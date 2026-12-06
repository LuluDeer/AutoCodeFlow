/**
 * checkpoint 原子回退自检：真临时目录 + 真 LocalSessionStore/service + 假 LLM。
 * 断言：同文件 3 步一次退、unsafe 零写入、both 同时产生新会话且文件回退、旧步无 stepId → invalid_input。
 * 运行：tsc（临时 tsconfig）后 node dist 产物，见交接报告。
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { LocalSessionStore } from './session-store';
import { LocalWorkbenchService } from './service';
import { previewRewind } from './revert';
import { setSafeStorageLoader, type SafeStorageLike } from '../token-crypto';
import type { LlmClient } from '../agent/runtime';

const PLAN = JSON.stringify({
  files: [
    { path: 'main.js', content: "require('fs').writeFileSync('out.txt','fine');" },
    { path: 'verify.js', content: "if (require('fs').readFileSync('out.txt','utf8') !== 'fine') process.exit(2);" },
  ],
  entry: { interpreter: 'node', path: 'main.js' },
  notes: 'rewind selftest',
});

type Store = InstanceType<typeof LocalSessionStore>;

function makeService(base: string) {
  const ws = fs.mkdtempSync(path.join(base, 'ws-'));
  const store = new LocalSessionStore(base);
  const configStore = {
    get: (key: string) => (key === 'agentPermissionProfile' ? 'standard' : undefined),
    getLocalAgentProviders: () => [],
    setLocalAgentProviders: () => undefined,
  } as unknown as NonNullable<ConstructorParameters<typeof LocalWorkbenchService>[0]>['configStore'];
  const llm: LlmClient = { chat: async () => ({ ok: true, content: PLAN }) };
  const service = new LocalWorkbenchService({
    store, configStore, llmFactory: () => llm, approvalRequired: false,
  });
  return { ws, store, service };
}

async function makeSession(service: LocalWorkbenchService, ws: string) {
  const created = await service.createSession({
    goal: 'rewind selftest', workspaceRoot: ws, model: 'fake-model',
  });
  const final = await service.waitForRun(created.id);
  assert.equal(final.status, 'succeeded', final.error ?? '原会话未跑成功');
  return final;
}

async function injectChanges(
  store: Store,
  id: string,
  changes: Array<{ stepId: string; path: string; before: string; after: string }>,
): Promise<void> {
  await store.update(id, (s) => {
    changes.forEach((c, i) => {
      s.steps.push({
        seq: s.steps.length + 1,
        stepId: c.stepId,
        kind: 'tool',
        summary: `edit ${i + 1}`,
        timestamp: new Date(Date.now() + i + 1).toISOString(),
        toolPart: {
          tool: 'edit',
          status: 'ok',
          change: { path: c.path, before: c.before, after: c.after },
        },
      });
    });
  });
}

function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string): void => {
    for (const name of fs.readdirSync(d).sort()) {
      const full = path.join(d, name);
      const stat = fs.statSync(full);
      if (stat.isDirectory()) walk(full);
      else if (stat.isFile()) out.set(path.relative(dir, full).split(path.sep).join('/'), fs.readFileSync(full, 'utf8'));
    }
  };
  walk(dir);
  return out;
}

function assertUnchanged(dir: string, before: Map<string, string>, where: string): void {
  const after = snapshot(dir);
  assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort(), `${where}: 文件集合不变`);
  for (const [rel, bytes] of before) {
    assert.equal(after.get(rel), bytes, `${where}: ${rel} 字节不变`);
  }
}

async function main(): Promise<void> {
  setSafeStorageLoader(() => ({
    isEncryptionAvailable: () => true,
    encryptString: (p: string) => Buffer.from(`enc:${p}`, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8').slice(4),
  } as SafeStorageLike));

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-rewind-selftest-'));
  try {
    // ── ① 同文件 3 步改动一次退回，内容逐字等于目标态；预览零写入 ─────────────
    {
      const base = fs.mkdtempSync(path.join(root, 'case1-'));
      const { ws, store, service } = makeService(base);
      const session = await makeSession(service, ws);
      const targetId = session.steps[0].stepId!;
      assert.ok(targetId, '目标步必须有 stepId');
      fs.writeFileSync(path.join(ws, 'target.txt'), 'HEADER\nA\nB\nC\n', 'utf8');
      await injectChanges(store, session.id, [
        { stepId: 'e1', path: 'target.txt', before: 'HEADER\n', after: 'HEADER\nA\n' },
        { stepId: 'e2', path: 'target.txt', before: 'HEADER\nA\n', after: 'HEADER\nA\nB\n' },
        { stepId: 'e3', path: 'target.txt', before: 'HEADER\nA\nB\n', after: 'HEADER\nA\nB\nC\n' },
      ]);
      const before = snapshot(ws);
      const preview = previewRewind((await store.get(session.id))!, targetId, 'workspace');
      assert.equal(preview.items.length, 3, '① 预览应列出 3 条 change');
      assert.ok(preview.items.every((i) => i.safe), '① 预览三条全 safe');
      assertUnchanged(ws, before, '① 预览零写入');

      const result = await service.rewindToCheckpoint({
        id: session.id, targetStepId: targetId, scope: 'workspace',
      });
      assert.equal(result.ok, true, `① workspace 回退失败: ${JSON.stringify(result)}`);
      if (result.ok) {
        assert.equal(result.strategy, 'revert');
        assert.equal(result.scope, 'workspace');
        assert.equal(result.restoredCount, 3);
        assert.equal(result.restored.length, 3);
        assert.equal(result.sessionId, session.id, '① workspace 不新建会话');
      }
      assert.equal(fs.readFileSync(path.join(ws, 'target.txt'), 'utf8'), 'HEADER\n', '① 一次退回目标态');
      assert.equal(
        (await store.get(session.id))!.steps.length,
        session.steps.length + 3,
        '① workspace 范围不动对话步骤',
      );
    }

    // ── ② 中途 unsafe ⇒ 零写入，所有文件字节不变 ───────────────────────────
    {
      const base = fs.mkdtempSync(path.join(root, 'case2-'));
      const { ws, store, service } = makeService(base);
      const session = await makeSession(service, ws);
      const targetId = session.steps[0].stepId!;
      fs.writeFileSync(path.join(ws, 'a.txt'), 'BASE\nA\n', 'utf8');
      fs.writeFileSync(path.join(ws, 'b.txt'), 'BASE\nB\n', 'utf8');
      fs.writeFileSync(path.join(ws, 'c.txt'), 'user tail\n', 'utf8');
      await injectChanges(store, session.id, [
        { stepId: 'u1', path: 'a.txt', before: 'BASE\n', after: 'BASE\nA\n' },
        { stepId: 'u2', path: 'b.txt', before: 'BASE\n', after: 'BASE\nB\n' },
        { stepId: 'u3', path: 'c.txt', before: 'BASE\n', after: 'BASE\nC\n' }, // c.txt 无该片段 ⇒ unsafe
      ]);
      const before = snapshot(ws);
      const result = await service.rewindToCheckpoint({
        id: session.id, targetStepId: targetId, scope: 'workspace',
      });
      assert.equal(result.ok, false, '② unsafe 必须整批失败');
      if (!result.ok) {
        assert.deepEqual(result.failed.map((f) => f.reason), ['changed_since_diff'], '② 失败码');
        assert.equal(result.failed[0].stepId, 'u3', '② 定位到 unsafe 步骤');
      }
      assertUnchanged(ws, before, '② unsafe 零写入');
    }

    // ── ③ both：同时产生新会话（对话截断）且文件回退 ────────────────────────
    {
      const base = fs.mkdtempSync(path.join(root, 'case3-'));
      const { ws, store, service } = makeService(base);
      const session = await makeSession(service, ws);
      const targetId = session.steps[0].stepId!;
      fs.writeFileSync(path.join(ws, 'target.txt'), 'HEADER\nA\nB\nC\n', 'utf8');
      await injectChanges(store, session.id, [
        { stepId: 'b1', path: 'target.txt', before: 'HEADER\n', after: 'HEADER\nA\n' },
        { stepId: 'b2', path: 'target.txt', before: 'HEADER\nA\n', after: 'HEADER\nA\nB\n' },
        { stepId: 'b3', path: 'target.txt', before: 'HEADER\nA\nB\n', after: 'HEADER\nA\nB\nC\n' },
      ]);
      const result = await service.rewindToCheckpoint({
        id: session.id, targetStepId: targetId, scope: 'both',
      });
      assert.equal(result.ok, true, `③ both 失败: ${JSON.stringify(result)}`);
      if (!result.ok) throw new Error('③ both 应成功');
      assert.equal(result.strategy, 'fork+revert');
      assert.equal(result.scope, 'both');
      assert.equal(result.restoredCount, 3);
      assert.notEqual(result.sessionId, session.id, '③ both 必须新建会话');
      assert.equal(result.restored.length, 3);
      assert.equal(fs.readFileSync(path.join(ws, 'target.txt'), 'utf8'), 'HEADER\n', '③ 文件回退');
      const forked = (await store.get(result.sessionId))!;
      assert.ok(forked, '③ 新会话已落盘');
      assert.equal(forked.steps[0]?.stepId, targetId, '③ 新会话保留目标步前缀');
      assert.ok(
        !forked.steps.some((s) => s.stepId === 'b1' || s.stepId === 'b2' || s.stepId === 'b3'),
        '③ 目标步之后的编辑步骤不得带入新会话',
      );
      assert.ok(
        (await store.get(session.id))!.steps.some((s) => s.stepId === 'b3'),
        '③ 原会话对话保持不变',
      );
      // forkSession 会异步启动分支会话的 runner；等它落定再清理临时目录，避免
      // 后台 persist 在 store 已删除后抛「会话不存在」（既有 flake，偶发）。
      await service.waitForRun(result.sessionId).catch(() => undefined);
    }

    // ── ④ 旧步无 stepId ⇒ invalid_input ────────────────────────────────────
    {
      const base = fs.mkdtempSync(path.join(root, 'case4-'));
      const { ws, store, service } = makeService(base);
      const session = await makeSession(service, ws);
      const legacyTarget = session.steps[0].stepId ?? 'legacy';
      await store.update(session.id, (s) => {
        for (const step of s.steps) delete step.stepId;
      });
      const result = await service.rewindToCheckpoint({
        id: session.id, targetStepId: legacyTarget, scope: 'workspace',
      });
      assert.equal(result.ok, false, '④ 旧步必须失败');
      if (!result.ok) assert.equal(result.failed[0].reason, 'invalid_input', '④ 错误码');
    }

    console.log('rewind-selftest ok', JSON.stringify({ cases: 4 }));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

void main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
