/**
 * 分支重试（会话树第一步）自检：真临时目录落盘，断言前缀复制 / 原文件字节不变 / 新会话自动起跑。
 * 运行：esbuild 打包后 node 执行（见交接报告命令）。
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { LocalSessionStore } from './session-store';
import { LocalWorkbenchService } from './service';
import { setSafeStorageLoader, type SafeStorageLike } from '../token-crypto';
import type { LlmClient } from '../agent/runtime';

const PLAN = JSON.stringify({
  files: [
    { path: 'main.js', content: "require('fs').writeFileSync('out.txt','fine');" },
    { path: 'verify.js', content: "if (require('fs').readFileSync('out.txt','utf8') !== 'fine') process.exit(2);" },
  ],
  entry: { interpreter: 'node', path: 'main.js' },
  notes: 'fork selftest',
});

async function main(): Promise<void> {
  setSafeStorageLoader(() => ({
    isEncryptionAvailable: () => true,
    encryptString: (p) => Buffer.from(`enc:${p}`, 'utf8'),
    decryptString: (b) => b.toString('utf8').slice(4),
  } as SafeStorageLike));

  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'local-fork-selftest-'));
  try {
    const ws = fs.mkdtempSync(path.join(base, 'ws-'));
    const store = new LocalSessionStore(base);
    const configStore = {
      get: (key: string) => key === 'agentPermissionProfile' ? 'standard' : undefined,
      getLocalAgentProviders: () => [],
      setLocalAgentProviders: () => undefined,
    } as unknown as NonNullable<ConstructorParameters<typeof LocalWorkbenchService>[0]>['configStore'];
    const llm: LlmClient = { chat: async () => ({ ok: true, content: PLAN }) };
    const service = new LocalWorkbenchService({
      store, configStore, llmFactory: () => llm, approvalRequired: false,
    });

    const created = await service.createSession({
      goal: '写文件并校验', workspaceRoot: ws, model: 'fake-model',
    });
    const final = await service.waitForRun(created.id);
    assert.equal(final.status, 'succeeded', final.error ?? '原会话未跑成功');
    assert.ok(final.steps.length >= 3, `原会话步骤不足：${final.steps.length}`);
    assert.ok(final.steps.every((s) => typeof s.stepId === 'string' && s.stepId.length > 0),
      '每一步都必须分配稳定 stepId');

    // 塞一条晚于目标 step 的审批，验证 fork 只保留前缀 approvals。
    await store.update(created.id, (s) => {
      s.approvals.push({
        key: 'late-approval', title: 'later', detail: '', createdAt: new Date(Date.now() + 60_000).toISOString(),
        status: 'granted',
      });
    });
    const originalFile = path.join(store.getSessionsDir(), `${created.id}.json`);
    const originalBytes = fs.readFileSync(originalFile);

    const targetIndex = 1;
    const target = final.steps[targetIndex];
    const forked = await service.forkSession(created.id, target.stepId!);

    // ① 新 id / 新文件 / 标题标注 / 状态重置
    assert.notEqual(forked.id, created.id, '分支必须新 id');
    assert.ok(fs.existsSync(path.join(store.getSessionsDir(), `${forked.id}.json`)), '分支文件已落盘');
    assert.ok(forked.title.startsWith('分支自'), `分支标题：${forked.title}`);
    assert.equal(forked.status, 'idle', 'fork 返回快照应为 idle（随后异步起跑）');

    // ② 前缀长度正确 + stepId 稳定保留 + approvals 前缀
    assert.equal(forked.steps.length, targetIndex + 1, 'steps 只保留到目标步（含）');
    assert.deepEqual(forked.steps.map((s) => s.stepId), final.steps.slice(0, targetIndex + 1).map((s) => s.stepId),
      '前缀 stepId 必须原样保留');
    assert.ok(!forked.approvals.some((a) => a.key === 'late-approval'), '晚于目标 step 的审批不得带入分支');

    // ③ 原文件字节完全不变
    assert.deepEqual(fs.readFileSync(originalFile), originalBytes, '原会话文件字节必须不变');

    // ④ 新会话自动起跑并产出新 steps
    const forkFinal = await service.waitForRun(forked.id);
    assert.equal(forkFinal.status, 'succeeded', forkFinal.error ?? '分支未跑成功');
    assert.ok(forkFinal.steps.length > forked.steps.length, '分支应追加新步骤');
    assert.equal(forkFinal.steps[forkFinal.steps.length - 1].kind, 'assistant', '末步为结论');
    assert.deepEqual(fs.readFileSync(originalFile), originalBytes, '分支跑完后原文件仍不变');

    console.log('fork-selftest ok', JSON.stringify({
      originalSteps: final.steps.length,
      prefixSteps: forked.steps.length,
      forkSteps: forkFinal.steps.length,
      newId: forked.id !== created.id,
    }));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

void main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
