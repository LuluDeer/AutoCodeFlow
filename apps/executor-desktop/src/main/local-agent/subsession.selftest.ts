import * as assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { LocalSessionStore, normalizeLocalSession } from './session-store';
import { LocalWorkbenchService } from './service';
import { memoryConfig } from './service-selftest-parts';
import type { LocalApprovalRule, LocalSession } from './types';

const PARENT_REJECTED = /父会话不存在或已删除/;
const ORIGIN_REJECTED = /来源步骤不存在/;
const INVALID_INPUT = /invalid_input/;
const SEED_TIMESTAMP = '2026-01-01T00:00:00.000Z';

function makeSeed(
  id: string,
  workspaceRoot: string,
  model: string,
  extras: Partial<LocalSession> = {},
): LocalSession {
  return {
    id,
    title: '种子会话',
    goal: '种子目标',
    workspaceRoot,
    status: 'idle',
    createdAt: SEED_TIMESTAMP,
    updatedAt: SEED_TIMESTAMP,
    model,
    steps: [],
    approvals: [],
    ...extras,
  };
}

function sessionFileCount(store: LocalSessionStore): number {
  return fs.readdirSync(store.getSessionsDir())
    .filter((name) => name.endsWith('.json') && name !== 'index.json').length;
}

function readStored(store: LocalSessionStore, id: string): Record<string, unknown> {
  return JSON.parse(
    fs.readFileSync(path.join(store.getSessionsDir(), `${id}.json`), 'utf8'),
  ) as Record<string, unknown>;
}

async function main(): Promise<void> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-subsession-selftest-'));
  try {
    const parentWs = fs.mkdtempSync(path.join(base, 'parent-ws-'));
    const childWs = fs.mkdtempSync(path.join(base, 'child-ws-'));
    const normalWs = fs.mkdtempSync(path.join(base, 'normal-ws-'));
    const store = new LocalSessionStore(base);
    const service = new LocalWorkbenchService({
      store,
      configStore: memoryConfig(),
      llmFactory: () => { throw new Error('subsession selftest does not need an LLM'); },
      approvalRequired: false,
    });

    const parentId = randomUUID();
    const sourceStepId = randomUUID();
    const otherStepId = randomUUID();
    const parentRules: LocalApprovalRule[] = [
      { tool: 'local.read', fingerprint: '1234567890abcdef', decision: 'grant', scope: 'session' },
    ];
    await store.save(makeSeed(parentId, parentWs, 'parent-model', {
      title: '父会话',
      goal: '父目标',
      permissionMode: 'plan',
      approvalRules: parentRules,
      steps: [
        {
          seq: 1,
          stepId: sourceStepId,
          kind: 'user',
          summary: '父步骤 1',
          timestamp: SEED_TIMESTAMP,
        },
        {
          seq: 2,
          stepId: otherStepId,
          kind: 'assistant',
          summary: '父步骤 2',
          timestamp: SEED_TIMESTAMP,
        },
      ],
    }));

    const child = await service.createSession({
      goal: '子目标',
      workspaceRoot: childWs,
      model: 'ignored-model',
      parentId,
      originStepId: `  ${sourceStepId}  `,
    });
    assert.equal(child.parentId, parentId, '返回值带 parentId');
    assert.equal(child.originStepId, sourceStepId, '返回值带 originStepId');
    assert.equal(child.title, '子目标', 'title 由输入 goal 决定');
    const storedChild = readStored(store, child.id);
    assert.equal(storedChild.parentId, parentId, 'parentId 真实落盘');
    assert.equal(storedChild.originStepId, sourceStepId, 'originStepId 真实落盘');
    assert.equal(storedChild.workspaceRoot, parentWs, '子会话继承父 workspaceRoot');
    assert.equal(storedChild.model, 'parent-model', '子会话继承父 model');
    assert.equal(storedChild.permissionMode, 'plan', '子会话继承父 permissionMode');
    assert.deepEqual(storedChild.approvalRules, parentRules, '子会话继承父 approvalRules');
    assert.equal(storedChild.goal, '子目标', 'goal 由输入决定，不继承父目标');

    const parentOnlyChild = await service.createSession({
      goal: '仅父锚点', workspaceRoot: childWs, model: 'ignored-model', parentId,
    });
    assert.equal('originStepId' in parentOnlyChild, false, '仅 parentId 不写 originStepId');
    assert.equal('originStepId' in readStored(store, parentOnlyChild.id), false, '仅 parentId 不落盘 originStepId');

    const beforeInvalid = sessionFileCount(store);
    await assert.rejects(
      service.createSession({
        goal: '坏父', workspaceRoot: childWs, model: 'ignored-model', parentId: randomUUID(),
      }),
      PARENT_REJECTED,
      '不存在的父 id 必须拒绝',
    );
    assert.equal(sessionFileCount(store), beforeInvalid, '坏父拒绝后文件数不变');
    await assert.rejects(
      service.createSession({
        goal: '越界父', workspaceRoot: childWs, model: 'ignored-model', parentId: '../escape',
      }),
      PARENT_REJECTED,
      '非法父 id 必须拒绝',
    );
    assert.equal(sessionFileCount(store), beforeInvalid, '被拒的父 id 不得落盘');

    await assert.rejects(
      service.createSession({
        goal: '坏步骤', workspaceRoot: childWs, model: 'ignored-model', parentId,
        originStepId: randomUUID(),
      }),
      ORIGIN_REJECTED,
      '父会话不存在的步骤必须拒绝',
    );
    assert.equal(sessionFileCount(store), beforeInvalid, '坏步骤拒绝后文件数不变');

    await assert.rejects(
      service.createSession({
        goal: 'seq 冒充步骤', workspaceRoot: childWs, model: 'ignored-model', parentId,
        originStepId: '1',
      }),
      ORIGIN_REJECTED,
      'seq 不能冒充 stepId',
    );
    assert.equal(sessionFileCount(store), beforeInvalid, 'seq 冒充被拒后文件数不变');

    await assert.rejects(
      service.createSession({
        goal: '超长步骤', workspaceRoot: childWs, model: 'ignored-model', parentId,
        originStepId: `${sourceStepId}${'x'.repeat(200)}`,
      }),
      ORIGIN_REJECTED,
      '超长 originStepId 不得截断后误命中',
    );
    assert.equal(sessionFileCount(store), beforeInvalid, '超长步骤拒绝后文件数不变');

    await assert.rejects(
      service.createSession({
        goal: '非字符串步骤', workspaceRoot: childWs, model: 'ignored-model', parentId,
        originStepId: 42 as unknown as string,
      }),
      ORIGIN_REJECTED,
      '非字符串 originStepId 必须拒绝',
    );
    assert.equal(sessionFileCount(store), beforeInvalid, '非字符串步骤拒绝后文件数不变');

    await assert.rejects(
      service.createSession({
        goal: '孤儿锚点', workspaceRoot: childWs, model: 'normal-model',
        originStepId: sourceStepId,
      }),
      INVALID_INPUT,
      '无 parentId 却带 originStepId 必须拒绝',
    );
    assert.equal(sessionFileCount(store), beforeInvalid, '孤儿锚点拒绝后文件数不变');

    assert.equal(await store.softDelete(parentId), true);
    await assert.rejects(
      service.createSession({
        goal: '软删父', workspaceRoot: childWs, model: 'ignored-model', parentId,
      }),
      PARENT_REJECTED,
      '已软删父会话必须拒绝',
    );
    assert.equal(sessionFileCount(store), beforeInvalid, '软删父会话不得产生新会话文件');

    const normal = await service.createSession({
      goal: '普通任务',
      workspaceRoot: normalWs,
      model: 'normal-model',
    });
    const storedNormal = readStored(store, normal.id);
    assert.equal('parentId' in storedNormal, false, '旧路径不写 parentId');
    assert.equal('originStepId' in storedNormal, false, '旧路径不写 originStepId');
    assert.equal(storedNormal.workspaceRoot, normalWs, '旧路径 workspaceRoot 不被覆盖');
    assert.equal(storedNormal.model, 'normal-model', '旧路径 model 不被覆盖');

    const oldId = randomUUID();
    await store.save(makeSeed(oldId, normalWs, 'old-model'));
    assert.equal('parentId' in readStored(store, oldId), false, '旧会话读取后仍无 parentId');
    assert.equal('originStepId' in readStored(store, oldId), false, '旧会话读取后仍无 originStepId');

    const normalized = normalizeLocalSession({
      ...makeSeed(randomUUID(), normalWs, 'old-model'),
      parentId: `  ${'p'.repeat(200)}  `,
    });
    assert.equal(normalized.parentId, 'p'.repeat(128), 'parentId 消毒并限长 128');

    const normalizedOrigin = normalizeLocalSession({
      ...makeSeed(randomUUID(), normalWs, 'old-model'),
      originStepId: `  ${'o'.repeat(200)}  `,
    });
    assert.equal(normalizedOrigin.originStepId, 'o'.repeat(128), 'originStepId 消毒并限长 128');

    console.log('subsession selftest ok');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

void main().catch((err: unknown) => {
  console.error('subsession selftest FAIL:', err);
  process.exitCode = 1;
});
