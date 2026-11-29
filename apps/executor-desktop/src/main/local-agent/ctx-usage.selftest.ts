/**
 * runner usage 落 step 自测（内存 store + 假 LLM）：只覆盖本切片逻辑，不跑全量测试。
 */
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { LocalSessionStore } from './session-store';
import { extractLlmUsage, mergeLlmUsage, runLocalSession } from './runner';
import { PREFLIGHT_TAG } from './tool-preflight';
import type { LlmClient } from '../agent/runtime';
import type { LocalSession } from './types';

const PLAN = JSON.stringify({
  files: [
    { path: 'main.js', content: "console.log('ok');\n" },
    { path: 'verify.js', content: "console.log('verify');\n" },
  ],
  entry: { interpreter: 'node', path: 'main.js' },
  notes: 'ctx usage selftest',
});

/** 不经 normalizeStep 的内存 store：这里要验证 runner 自己写进 step 的 usage。 */
function rawStore(seed: LocalSession): LocalSessionStore {
  const rows = new Map<string, LocalSession>([[seed.id, seed]]);
  return {
    list: async () => [...rows.values()],
    get: async (id: string) => rows.get(id) ?? null,
    save: async (session: LocalSession) => { rows.set(session.id, session); return session; },
    delete: async (id: string) => rows.delete(id),
    getWorkspaceApprovalRules: async () => [],
  } as unknown as LocalSessionStore;
}

function seedSession(workspaceRoot: string): LocalSession {
  return {
    id: 'ctx-usage-session',
    title: 'ctx usage selftest',
    goal: '输出一个最小可运行项目',
    workspaceRoot,
    status: 'idle',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    model: 'test-model',
    steps: [],
    approvals: [],
  };
}

function fakeLlm(withUsage: boolean): LlmClient {
  return {
    chat: async ({ messages }) => {
      const sys = messages.find((m) => m.role === 'system');
      const isPreflight = typeof sys?.content === 'string' && sys.content.includes(PREFLIGHT_TAG);
      if (isPreflight) return { ok: true, content: JSON.stringify({ tool: 'done' }) };
      return {
        ok: true,
        content: PLAN,
        ...(withUsage
          ? { usage: { prompt_tokens: 120, completion_tokens: 33, total_tokens: 153, cost: 0.0012 } }
          : {}),
      } as never;
    },
  };
}

async function caseExtractAndMerge(): Promise<void> {
  assert.deepEqual(
    extractLlmUsage({ prompt_tokens: 10, completion_tokens: 4, costUsd: 0.02 }),
    { promptTokens: 10, completionTokens: 4, costUsd: 0.02 },
  );
  assert.equal(extractLlmUsage({}), undefined, '空 usage 不能造出 0');
  assert.deepEqual(
    mergeLlmUsage({ promptTokens: 1, totalTokens: 2 }, { promptTokens: 2, totalTokens: 5 }),
    { promptTokens: 3, totalTokens: 7 },
  );
}

async function caseRunnerStepUsage(): Promise<void> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-usage-selftest-'));
  try {
    const ws = fs.mkdtempSync(path.join(base, 'ws-'));
    const final = await runLocalSession('ctx-usage-session', {
      store: rawStore(seedSession(ws)),
      llm: fakeLlm(true),
      approvalRequired: false,
      environment: {} as never,
    });
    const plan = final.steps.find((s) => s.kind === 'plan');
    assert.ok(plan, 'plan 步骤必须存在');
    assert.equal(plan.usage?.promptTokens, 120, 'usage 必须落进 step');
    assert.equal(plan.usage?.completionTokens, 33);
    assert.equal(plan.usage?.totalTokens, 153);
    assert.equal(plan.usage?.costUsd, 0.0012);

    const noUsage = await runLocalSession('ctx-usage-session', {
      store: rawStore(seedSession(ws)),
      llm: fakeLlm(false),
      approvalRequired: false,
      environment: {} as never,
    });
    assert.ok(noUsage.steps.every((s) => s.usage === undefined), '响应没 usage 时不得伪造数字');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

caseExtractAndMerge().then(caseRunnerStepUsage).then(() => {
  console.log('ctx-usage.selftest OK');
}).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
