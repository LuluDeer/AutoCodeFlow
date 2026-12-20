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
    const originalBefore = await service.getSession(created.id);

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

    // ③b 旧调用不变：未传 messageOverride 时目标步文本 / goal 原样复制，不进入编辑校验
    assert.equal(forked.steps[targetIndex].summary, target.summary, '旧 fork 的 summary 必须原样保留');
    assert.equal(forked.steps[targetIndex].detail, target.detail, '旧 fork 的 detail 必须原样保留');
    assert.equal(forked.goal, final.goal, '旧 fork 的 goal 必须原样保留');

    // ④ 新会话自动起跑并产出新 steps
    const forkFinal = await service.waitForRun(forked.id);
    assert.equal(forkFinal.status, 'succeeded', forkFinal.error ?? '分支未跑成功');
    assert.ok(forkFinal.steps.length > forked.steps.length, '分支应追加新步骤');
    assert.equal(forkFinal.steps[forkFinal.steps.length - 1].kind, 'assistant', '末步为结论');
    assert.deepEqual(fs.readFileSync(originalFile), originalBytes, '分支跑完后原文件仍不变');

    // ⑤ 编辑首个 user step：summary/detail 替换、后续截断、stepId/seq/timestamp 保留、goal 更新
    const firstUserIndex = final.steps.findIndex((s) => s.kind === 'user');
    assert.ok(firstUserIndex >= 0, '原会话必须存在 user step');
    const firstUser = final.steps[firstUserIndex];
    const editedRaw = `  编辑后的首条用户消息 ${'长'.repeat(360)}  `;
    const edited = editedRaw.trim();
    const editedFork = await service.forkSession(created.id, firstUser.stepId!, editedRaw);

    assert.notEqual(editedFork.id, created.id, '编辑分支必须新 id');
    assert.notEqual(editedFork.id, forked.id, '编辑分支不得复用已有分支 id');
    assert.equal(editedFork.steps.length, firstUserIndex + 1, '编辑分支只保留到目标 user 步（含）');
    const editedStep = editedFork.steps[firstUserIndex];
    assert.equal(editedStep.kind, 'user', '目标步仍为 user');
    assert.equal(editedStep.summary, edited.slice(0, 300), 'summary = trim 后消息的前 300 字');
    assert.equal(editedStep.detail, edited, 'detail = 完整 trim 后消息');
    assert.equal(editedStep.stepId, firstUser.stepId, '编辑分支保留原 stepId');
    assert.equal(editedStep.seq, firstUser.seq, '编辑分支保留原 seq');
    assert.equal(editedStep.timestamp, firstUser.timestamp, '编辑分支保留原 timestamp');
    assert.equal(editedFork.goal, edited, '首个 user step 被编辑时 goal 更新为编辑消息');
    assert.deepEqual(fs.readFileSync(originalFile), originalBytes, '编辑 fork 后原会话文件字节不变');
    assert.equal(
      JSON.stringify(await service.getSession(created.id)),
      JSON.stringify(originalBefore),
      '编辑 fork 不得修改原会话 steps/goal/approvals 等',
    );

    const editedFinal = await service.waitForRun(editedFork.id);
    assert.equal(editedFinal.status, 'succeeded', editedFinal.error ?? '编辑分支未跑成功');
    assert.ok(editedFinal.steps.length > editedFork.steps.length, '编辑分支应自动起跑并追加新步骤');
    assert.deepEqual(fs.readFileSync(originalFile), originalBytes, '编辑分支跑完后原文件仍不变');

    // ⑥ 非首个 user step：先走真实 sendMessage 追加第二条 user 消息，编辑它时 goal 必须不变
    const secondText = '第二轮：保持原 goal 不变';
    await service.sendMessage({ id: created.id, message: secondText });
    const afterSecond = await service.waitForRun(created.id);
    assert.equal(afterSecond.status, 'succeeded', afterSecond.error ?? '第二轮原会话未跑成功');
    const userEntries = afterSecond.steps
      .map((step, index) => ({ step, index }))
      .filter(({ step }) => step.kind === 'user');
    assert.ok(userEntries.length >= 2, `应有至少两条 user step，实际 ${userEntries.length}`);
    const secondUser = userEntries[userEntries.length - 1];
    const secondEditRaw = '  编辑第二条用户消息并分支重跑  ';
    const secondEdit = secondEditRaw.trim();
    const bytesBeforeSecondEdit = fs.readFileSync(originalFile);
    const beforeSecondEdit = await service.getSession(created.id);
    const secondFork = await service.forkSession(created.id, secondUser.step.stepId!, secondEditRaw);

    assert.notEqual(secondFork.id, created.id, '第二条消息编辑分支必须新 id');
    assert.equal(secondFork.steps.length, secondUser.index + 1, '编辑分支截断到第二条 user 步（含）');
    const secondEditedStep = secondFork.steps[secondUser.index];
    assert.equal(secondEditedStep.summary, secondEdit, '非首个 user step summary 替换');
    assert.equal(secondEditedStep.detail, secondEdit, '非首个 user step detail 替换');
    assert.equal(secondEditedStep.stepId, secondUser.step.stepId, '第二条 user stepId 保留');
    assert.equal(secondEditedStep.seq, secondUser.step.seq, '第二条 user seq 保留');
    assert.equal(secondEditedStep.timestamp, secondUser.step.timestamp, '第二条 user timestamp 保留');
    assert.equal(secondFork.goal, afterSecond.goal, '非首个 user step 编辑时 goal 不变');
    assert.equal(secondFork.goal, '写文件并校验', '非首个 user step 编辑后 goal 仍为原 goal');
    assert.deepEqual(fs.readFileSync(originalFile), bytesBeforeSecondEdit, '编辑 fork 后原会话文件字节不变');
    assert.equal(
      JSON.stringify(await service.getSession(created.id)),
      JSON.stringify(beforeSecondEdit),
      '非首个 user step 编辑 fork 不得修改原会话',
    );
    const secondForkFinal = await service.waitForRun(secondFork.id);
    assert.equal(secondForkFinal.status, 'succeeded', secondForkFinal.error ?? '第二条消息编辑分支未跑成功');

    // ⑦ 20000 字符边界：trim 后恰为上限可接受（summary 截 300，detail 完整）
    const boundary = '边'.repeat(20_000);
    const boundaryFork = await service.forkSession(created.id, secondUser.step.stepId!, boundary);
    assert.equal(boundaryFork.steps[secondUser.index].summary, boundary.slice(0, 300), '边界消息 summary 截 300');
    assert.equal(boundaryFork.steps[secondUser.index].detail, boundary, '边界消息 detail 完整保留 20000 字');
    assert.equal(boundaryFork.steps[secondUser.index].detail!.length, 20_000);
    const boundaryFinal = await service.waitForRun(boundaryFork.id);
    assert.equal(boundaryFinal.status, 'succeeded', boundaryFinal.error ?? '边界消息分支未跑成功');

    // ⑧ 拒绝语义：空 override / 超长 / 非 user step / 目标不存在；失败不落新会话
    const beforeRejected = (await service.listSessions({ includeDeleted: true })).length;
    await assert.rejects(
      () => service.forkSession(created.id, secondUser.step.stepId!, '   '),
      /消息不能为空/,
      '全空白 messageOverride 必须被拒',
    );
    await assert.rejects(
      () => service.forkSession(created.id, secondUser.step.stepId!, ''),
      /消息不能为空/,
      '空 messageOverride 必须被拒',
    );
    await assert.rejects(
      () => service.forkSession(created.id, secondUser.step.stepId!, 'x'.repeat(20_001)),
      /消息过长/,
      '超过 20000 字符必须被拒',
    );
    const nonUser = afterSecond.steps.find((s) => s.kind !== 'user' && s.stepId);
    assert.ok(nonUser, '原会话应有非 user step');
    await assert.rejects(
      () => service.forkSession(created.id, nonUser!.stepId!, '编辑非用户步骤'),
      /只能编辑用户消息/,
      '非 user step 不得被编辑',
    );
    await assert.rejects(
      () => service.forkSession(created.id, 'missing-step-id', '编辑消息'),
      /目标步骤不存在/,
      'override 时目标不存在仍被拒',
    );
    await assert.rejects(
      () => service.forkSession(created.id, 'missing-step-id'),
      /目标步骤不存在/,
      '旧调用目标不存在仍被拒',
    );
    const afterRejected = (await service.listSessions({ includeDeleted: true })).length;
    assert.equal(afterRejected, beforeRejected, '被拒的编辑不得新建会话');
    assert.deepEqual(fs.readFileSync(originalFile), bytesBeforeSecondEdit, '被拒后原会话文件字节不变');

    console.log('fork-selftest ok', JSON.stringify({
      originalSteps: final.steps.length,
      prefixSteps: forked.steps.length,
      forkSteps: forkFinal.steps.length,
      newId: forked.id !== created.id,
      editedForkSteps: editedFork.steps.length,
      secondForkSteps: secondFork.steps.length,
      boundaryDetail: boundaryFork.steps[secondUser.index].detail!.length,
    }));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

void main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
