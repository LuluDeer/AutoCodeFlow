/** runner 自检：fake LlmClient 跑通 happy/审批等待恢复/取消/模型失败。 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronLog = require('electron-log') as { transports?: any; default?: any };
{
  const lg = electronLog.default ?? electronLog;
  lg.transports.file.resolvePathFn = () => '/tmp/acf-local-runner-selftest.log';
  lg.transports.file.level = false;
  lg.transports.console.level = false;
}
import { LocalSessionStore } from './session-store';
import { LocalApprovalGate, buildLocalSop, runLocalSession } from './runner';
import { buildConclusion } from './conclusion';
import { LOCAL_TOOL_PREFLIGHT, PREFLIGHT_TAG, runPreflight } from './tool-preflight';
import { preflightChangeCases, preflightToolCases } from './tool-preflight.selftest';
import type { LlmClient } from '../agent/runtime';
import type { LocalSession } from './types';

const MAIN_OK = "require('fs').writeFileSync('out.txt', 'fine');\n";
const VERIFY_OK = "require('fs').assert = require('assert');\nif (require('fs').readFileSync('out.txt','utf8') !== 'fine') process.exit(2);\n";
const PLAN = JSON.stringify({
  files: [
    { path: 'main.js', content: MAIN_OK },
    { path: 'verify.js', content: VERIFY_OK },
  ],
  entry: { interpreter: 'node', path: 'main.js' },
  notes: 'selftest plan',
});

function fakeLlm(content = PLAN): LlmClient {
  return { chat: async () => ({ ok: true, content }) };
}

type ChatMessage = Parameters<LlmClient['chat']>[0]['messages'][number];

/** 预检回合用独立系统提示词前缀，fake 据此把它与主 plan 回合区分开。 */
function isPreflightChat(messages: ChatMessage[]): boolean {
  const sys = messages.find((m) => m.role === 'system');
  return typeof sys?.content === 'string' && sys.content.includes(PREFLIGHT_TAG);
}

/** 按脚本逐轮返回 JSON 的 fake；onCall 记录每轮 messages 以便断言回喂自纠。 */
function scriptedLlm(
  script: string[],
  onCall?: (messages: ChatMessage[], index: number) => void,
): LlmClient {
  let index = 0;
  return {
    chat: async ({ messages }) => {
      const at = index++;
      onCall?.(messages, at);
      return { ok: true, content: script[Math.min(at, script.length - 1)] ?? '' };
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(predicate: () => boolean | Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(10);
  }
  throw new Error(`waitUntil timeout: ${label}`);
}

async function preflightCases(
  base: string,
  store: LocalSessionStore,
  make: (workspaceRoot: string) => Promise<LocalSession>,
): Promise<void> {
  // ── Round8：首轮只读预检 ────────────────────────────────────────────

  // P1. list 结果进 context，且工具结果回喂 LLM
  {
    const ws = fs.mkdtempSync(path.join(base, 'pf-list-'));
    const calls: ChatMessage[][] = [];
    const llm = scriptedLlm(
      [JSON.stringify({ tool: 'list' }), JSON.stringify({ tool: 'done' })],
      (m) => calls.push(m),
    );
    const r = await runPreflight({ llm, root: ws, files: ['alpha.txt', 'dir/beta.js'] });
    assert.equal(r.error, undefined);
    assert.equal(r.toolCalls, 1);
    assert.match(r.context, /alpha\.txt/);
    assert.match(r.context, /dir\/beta\.js/);
    assert.match(r.context, /文件列表/);
    assert.equal(calls[1]?.[2]?.role, 'user');
    assert.match(String(calls[1]?.[2]?.content), /<tool result>/);
  }

  // P2. read 文件内容（带路径头）进 context
  {
    const ws = fs.mkdtempSync(path.join(base, 'pf-read-'));
    fs.writeFileSync(path.join(ws, 'note.md'), 'hello-from-preflight-42');
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'read_file', args: { path: 'note.md' } }),
      JSON.stringify({ tool: 'done' }),
    ]);
    const r = await runPreflight({ llm, root: ws, files: ['note.md'] });
    assert.equal(r.error, undefined);
    assert.equal(r.readFiles, 1);
    assert.match(r.context, /--- note\.md ---/);
    assert.match(r.context, /hello-from-preflight-42/);
  }

  // P3. 路径逃逸被 workspace 拒绝，错误回喂后 LLM 自纠读到合法文件
  {
    const ws = fs.mkdtempSync(path.join(base, 'pf-escape-'));
    fs.writeFileSync(path.join(base, 'outside.txt'), 'OUTSIDE_SHOULD_NOT_APPEAR');
    fs.writeFileSync(path.join(ws, 'good.txt'), 'GOOD_INSIDE_42');
    const calls: ChatMessage[][] = [];
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'read_file', args: { path: '../outside.txt' } }),
      JSON.stringify({ tool: 'read_file', args: { path: 'good.txt' } }),
      JSON.stringify({ tool: 'done' }),
    ], (m) => calls.push(m));
    const r = await runPreflight({ llm, root: ws, files: ['good.txt'] });
    assert.equal(r.error, undefined);
    assert.equal(r.readFiles, 1);
    assert.match(r.context, /GOOD_INSIDE_42/);
    assert.equal(r.context.includes('OUTSIDE_SHOULD_NOT_APPEAR'), false);
    assert.ok(
      calls[1]!.some((m) => m.role === 'user' && String(m.content).includes('路径越界')),
      '逃逸错误必须回喂给 LLM 自纠',
    );
  }

  // P4. maxTurns 到顶停止（LLM 始终不下 done）
  {
    const ws = fs.mkdtempSync(path.join(base, 'pf-maxturns-'));
    const llm = scriptedLlm([JSON.stringify({ tool: 'list' })]);
    const r = await runPreflight({ llm, root: ws, files: [], maxTurns: 2 });
    assert.equal(r.toolCalls, 2);
    assert.match(r.error ?? '', /maxTurns=2/);
  }

  // P5. context 超过 20KB 截断并打标记
  {
    const ws = fs.mkdtempSync(path.join(base, 'pf-cap-'));
    fs.writeFileSync(path.join(ws, 'big.txt'), 'X'.repeat(30 * 1024));
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'read_file', args: { path: 'big.txt' } }),
      JSON.stringify({ tool: 'done' }),
    ]);
    const r = await runPreflight({ llm, root: ws, files: ['big.txt'] });
    assert.equal(r.error, undefined);
    assert.equal(r.truncated, true);
    assert.ok(r.context.length <= 20 * 1024, `context=${r.context.length}`);
    assert.match(r.context, /已截断/);
  }

  // P6. AbortSignal 取消预检
  {
    const ws = fs.mkdtempSync(path.join(base, 'pf-abort-'));
    const controller = new AbortController();
    const llm: LlmClient = {
      chat: async () => {
        controller.abort();
        return { ok: true, content: JSON.stringify({ tool: 'list' }) };
      },
    };
    const r = await runPreflight({ llm, root: ws, files: [], signal: controller.signal });
    assert.match(r.error ?? '', /取消/);
    assert.equal(r.toolCalls, 0);
  }

  // P7. 预检失败不阻断 plan：LLM relay 失败只影响预检，主链照常交付
  {
    const ws = fs.mkdtempSync(path.join(base, 'pf-fail-'));
    const s = await make(ws);
    let preflightSeen = 0;
    const llm: LlmClient = {
      chat: async ({ messages }) => {
        if (isPreflightChat(messages)) {
          preflightSeen += 1;
          return { ok: false, error: 'llm relay failed (status=401)', content: '' };
        }
        return { ok: true, content: PLAN };
      },
    };
    const final = await runLocalSession(s.id, { store, llm, approvalRequired: false });
    assert.equal(final.status, 'succeeded', final.error ?? '');
    assert.equal(fs.readFileSync(path.join(ws, 'out.txt'), 'utf8'), 'fine');
    assert.equal(preflightSeen, 1);
    const pfStep = final.steps.find((x) => x.toolName === LOCAL_TOOL_PREFLIGHT);
    assert.ok(pfStep?.toolPart, '预检失败也应落一条 tool step');
    assert.equal(pfStep!.toolPart!.status, 'error');
    assert.match(pfStep!.detail ?? '', /401/);
  }

  // P8. iteration>1 不跑预检：首轮试跑失败 → retry → 第二轮只规划不再预检
  {
    const ws = fs.mkdtempSync(path.join(base, 'pf-iter2-'));
    const s = await make(ws);
    let preflightSeen = 0;
    let planCalls = 0;
    const BAD_PLAN = JSON.stringify({
      files: [{ path: 'main.js', content: 'process.exit(1);\n' }],
      entry: { interpreter: 'node', path: 'main.js' },
      notes: 'bad first round',
    });
    const llm: LlmClient = {
      chat: async ({ messages }) => {
        if (isPreflightChat(messages)) {
          preflightSeen += 1;
          return { ok: true, content: JSON.stringify({ tool: 'done' }) };
        }
        const userText = messages.filter((m) => m.role === 'user').map((m) => String(m.content)).join('\n');
        if (userText.includes('试跑未通过')) return { ok: true, content: JSON.stringify({ action: 'retry' }) };
        planCalls += 1;
        return { ok: true, content: planCalls === 1 ? BAD_PLAN : PLAN };
      },
    };
    const final = await runLocalSession(s.id, { store, llm, approvalRequired: false });
    assert.equal(final.status, 'succeeded', final.error ?? '');
    assert.equal(preflightSeen, 1, '预检只在 iteration===1 跑一次');
    assert.ok(planCalls >= 2, '应进入第二轮规划');
    assert.equal(final.steps.filter((x) => x.toolName === LOCAL_TOOL_PREFLIGHT).length, 1);
    assert.equal(final.steps.filter((x) => x.summary.includes('轮完成规划')).length, 2);
  }

  // P9. 预检成功接线：context 追加进 sop.bodyMarkdown，tool step status=ok
  {
    const ws = fs.mkdtempSync(path.join(base, 'pf-ok-'));
    fs.writeFileSync(path.join(ws, 'known.txt'), 'KNOWN_PREFLIGHT_FACT_7');
    const s = await make(ws);
    const sop = buildLocalSop(s);
    const llm: LlmClient = {
      chat: async ({ messages }) => {
        if (isPreflightChat(messages)) {
          const userTurns = messages.filter((m) => m.role === 'user').length;
          if (userTurns === 0) return { ok: true, content: JSON.stringify({ tool: 'list' }) };
          if (userTurns === 1) {
            return { ok: true, content: JSON.stringify({ tool: 'read_file', args: { path: 'known.txt' } }) };
          }
          return { ok: true, content: JSON.stringify({ tool: 'done' }) };
        }
        return { ok: true, content: PLAN };
      },
    };
    const final = await runLocalSession(s.id, { store, llm, approvalRequired: false, sop });
    assert.equal(final.status, 'succeeded', final.error ?? '');
    assert.match(sop.bodyMarkdown, /工作区预检（只读）/);
    assert.match(sop.bodyMarkdown, /KNOWN_PREFLIGHT_FACT_7/);
    const pfStep = final.steps.find((x) => x.toolName === LOCAL_TOOL_PREFLIGHT);
    assert.equal(pfStep?.toolPart?.status, 'ok');
    assert.match(pfStep?.summary ?? '', /读取了 1 个文件/);
  }

  // P10. 非法工具名回喂自纠（不抛断主链）
  {
    const ws = fs.mkdtempSync(path.join(base, 'pf-badtool-'));
    const calls: ChatMessage[][] = [];
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'delete_file', args: { path: 'x.txt' } }),
      JSON.stringify({ tool: 'done' }),
    ], (m) => calls.push(m));
    const r = await runPreflight({ llm, root: ws, files: [] });
    assert.equal(r.error, undefined);
    assert.equal(r.toolCalls, 0);
    assert.ok(
      calls[1]!.some((m) => m.role === 'user' && String(m.content).includes('严格 JSON')),
      '非法工具必须回喂纠正指令',
    );
  }

}

/** 终态结论：succeeded / failed / cancelled / 截断 / 去重 / 事实提取。 */
async function conclusionCases(
  base: string,
  store: LocalSessionStore,
  make: (workspaceRoot: string) => Promise<LocalSession>,
): Promise<void> {
  // C1. succeeded 落一条 assistant step，detail 含 plan 的文件路径与试跑/验收事实
  {
    const ws = fs.mkdtempSync(path.join(base, 'cc-ok-'));
    const s = await make(ws);
    const final = await runLocalSession(s.id, { store, llm: fakeLlm(), approvalRequired: false });
    assert.equal(final.status, 'succeeded', final.error ?? '');
    const rows = final.steps.filter((x) => x.kind === 'assistant');
    assert.equal(rows.length, 1);
    assert.match(rows[0].summary, /^已完成：/);
    assert.match(rows[0].detail ?? '', /main\.js/);
    assert.match(rows[0].detail ?? '', /verify\.js/);
    assert.match(rows[0].detail ?? '', /试跑 1 轮通过/);
    assert.match(rows[0].detail ?? '', /验收通过/);
  }

  // C2. goal 摘要取首条 prompt，折叠空白、不写过程术语
  {
    const ws = fs.mkdtempSync(path.join(base, 'cc-goal-'));
    const s = await make(ws);
    const final = await runLocalSession(s.id, { store, llm: fakeLlm(), approvalRequired: false });
    const row = final.steps.find((x) => x.kind === 'assistant');
    assert.equal(row?.summary, '已完成：产出 out.txt');
  }

  // C3. failed 落 assistant step，detail 带错误文本
  {
    const ws = fs.mkdtempSync(path.join(base, 'cc-fail-'));
    const s = await make(ws);
    const bad: LlmClient = {
      chat: async () => ({ ok: false, error: 'llm relay failed (status=401)', content: '' }),
    };
    const final = await runLocalSession(s.id, { store, llm: bad, approvalRequired: false });
    assert.equal(final.status, 'failed');
    const row = final.steps.find((x) => x.kind === 'assistant');
    assert.ok(row, 'failed 也必须写结论');
    assert.match(row!.summary, /^未能完成：/);
    assert.match(row!.detail ?? '', /401/);
    assert.match(row!.detail ?? '', /错误：/);
  }

  // C4. cancelled 也落结论，错误文案可见
  {
    const ws = fs.mkdtempSync(path.join(base, 'cc-cancel-'));
    const s = await make(ws);
    const gate = new LocalApprovalGate();
    const controller = new AbortController();
    const running = runLocalSession(s.id, { store, llm: fakeLlm(), gate, signal: controller.signal });
    await waitUntil(async () => (await store.get(s.id))?.status === 'waiting_approval', '结论取消');
    controller.abort();
    gate.cancelAll(s.id);
    const final = await running;
    assert.equal(final.status, 'cancelled');
    const row = final.steps.find((x) => x.kind === 'assistant');
    assert.ok(row, 'cancelled 也必须写结论');
    assert.match(row!.summary, /^未能完成：/);
    assert.ok((row!.detail ?? '').length > 0);
    assert.match(row!.detail ?? '', /错误：/);
  }

  // C5. 无 plan 文件时 detail 仍有试跑/验收事实，不空
  {
    const c = buildConclusion({
      goal: '演示',
      status: 'succeeded',
      steps: [{ seq: 1, kind: 'trial', summary: '第 1 轮试跑通过', timestamp: '' }],
    });
    assert.match(c.detail, /未产生文件变更/);
    assert.match(c.detail, /验收完成/);
    assert.ok(c.detail.trim() !== '');
  }

  // C6. summary ≤300 / detail ≤2000，长文本带截断标记
  {
    const longGoal = '目标'.repeat(500);
    const longError = '错误'.repeat(1_000);
    const manyPlans = Array.from({ length: 20 }, (_, i) => ({
      seq: i + 1,
      kind: 'plan' as const,
      summary: '规划',
      detail: JSON.stringify({ files: [{ path: `dir/${i}-${'x'.repeat(200)}.js` }] }),
      timestamp: '',
    }));
    const c = buildConclusion({ goal: longGoal, status: 'failed', error: longError, steps: manyPlans });
    assert.ok(c.summary.length <= 300, `summary=${c.summary.length}`);
    assert.ok(c.summary.endsWith('…'));
    assert.ok(c.detail.length <= 2_000, `detail=${c.detail.length}`);
    assert.ok(c.detail.endsWith('…'));
  }

  // C7. 结论恒在 steps 末尾
  {
    const ws = fs.mkdtempSync(path.join(base, 'cc-tail-'));
    const s = await make(ws);
    const final = await runLocalSession(s.id, { store, llm: fakeLlm(), approvalRequired: false });
    const last = final.steps[final.steps.length - 1];
    assert.equal(last.kind, 'assistant');
    assert.equal(last.seq, final.steps.length);
  }

  // C8. 同一会话重跑不重复追加结论
  {
    const ws = fs.mkdtempSync(path.join(base, 'cc-repeat-'));
    const s = await make(ws);
    await runLocalSession(s.id, { store, llm: fakeLlm(), approvalRequired: false });
    const second = await runLocalSession(s.id, { store, llm: fakeLlm(), approvalRequired: false });
    assert.equal(second.status, 'succeeded', second.error ?? '');
    assert.equal(second.steps.filter((x) => x.kind === 'assistant').length, 1);
    assert.equal(second.steps[second.steps.length - 1].kind, 'assistant');
  }

  // C9. failed 时列出已完成文件（部分进展），错误不丢
  {
    const c = buildConclusion({
      goal: '写入两个文件',
      status: 'failed',
      error: '试跑进程退出',
      steps: [{ seq: 1, kind: 'plan', summary: '第 1 轮完成规划', detail: PLAN, timestamp: '' }],
    });
    assert.match(c.detail, /已完成 2 个文件：main\.js、verify\.js/);
    assert.match(c.detail, /试跑进程退出/);
  }

  // C10. cancelled 的 goal 摘要与错误回落
  {
    const c = buildConclusion({ goal: '  创建\n 演示  文件  ', status: 'cancelled', steps: [] });
    assert.equal(c.summary, '未能完成：创建 演示 文件');
    assert.match(c.detail, /用户取消/);
  }

  // C11. 带代码围栏 / 前后闲话的 candidate 也能提取文件路径
  {
    const detail = `方案如下：\n\`\`\`json\n${PLAN}\n\`\`\`\n以上。`;
    const c = buildConclusion({
      goal: 'x',
      status: 'succeeded',
      steps: [{ seq: 1, kind: 'plan', summary: '第 1 轮完成规划', detail, timestamp: '' }],
    });
    assert.match(c.detail, /main\.js、verify\.js/);
  }
}

/** Round12 diff 接线：change 写入 edit 对应的 tool step 并随会话落盘；失败不落 change。 */
async function diffStepCases(
  base: string,
  store: LocalSessionStore,
  make: (workspaceRoot: string) => Promise<LocalSession>,
): Promise<void> {
  // E1. 成功 edit 的 change 落到独立 tool step，落盘后仍可读
  {
    const ws = fs.mkdtempSync(path.join(base, 'diff-ok-'));
    fs.writeFileSync(path.join(ws, 'x.txt'), 'ORIGINAL');
    const s = await make(ws);
    const llm: LlmClient = {
      chat: async ({ messages }) => {
        if (isPreflightChat(messages)) {
          const userTurns = messages.filter((m) => m.role === 'user').length;
          return {
            ok: true,
            content: JSON.stringify(userTurns === 0
              ? { tool: 'edit', args: { path: 'x.txt', oldString: 'ORIGINAL', newString: 'UPDATED' } }
              : { tool: 'done' }),
          };
        }
        return { ok: true, content: PLAN };
      },
    };
    const final = await runLocalSession(s.id, { store, llm, approvalRequired: false });
    assert.equal(final.status, 'succeeded', final.error ?? '');
    const expected = { path: 'x.txt', before: 'ORIGINAL', after: 'UPDATED' };
    const rows = final.steps.filter((x) => x.toolPart?.change);
    assert.equal(rows.length, 1, '每个成功 edit 对应一条带 change 的 tool step');
    assert.equal(rows[0].toolName, LOCAL_TOOL_PREFLIGHT);
    assert.deepEqual(rows[0].toolPart!.change, expected);
    assert.equal(fs.readFileSync(path.join(ws, 'x.txt'), 'utf8'), 'UPDATED');
    const reloaded = await store.get(s.id);
    assert.deepEqual(reloaded?.steps.find((x) => x.seq === rows[0].seq)?.toolPart?.change, expected);
  }

  // E2. edit 失败 → 主进程数据无 change step
  {
    const ws = fs.mkdtempSync(path.join(base, 'diff-fail-'));
    fs.writeFileSync(path.join(ws, 'x.txt'), 'KEEP');
    const s = await make(ws);
    const llm: LlmClient = {
      chat: async ({ messages }) => {
        if (isPreflightChat(messages)) {
          const userTurns = messages.filter((m) => m.role === 'user').length;
          return {
            ok: true,
            content: JSON.stringify(userTurns === 0
              ? { tool: 'edit', args: { path: 'x.txt', oldString: 'ABSENT', newString: 'NOPE' } }
              : { tool: 'done' }),
          };
        }
        return { ok: true, content: PLAN };
      },
    };
    const final = await runLocalSession(s.id, { store, llm, approvalRequired: false });
    assert.equal(final.status, 'succeeded', final.error ?? '');
    assert.equal(final.steps.filter((x) => x.toolPart?.change).length, 0);
    assert.equal(fs.readFileSync(path.join(ws, 'x.txt'), 'utf8'), 'KEEP');
  }
}

async function main(): Promise<void> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'local-runner-selftest-'));
  try {
    const store = new LocalSessionStore(base);
    const make = async (workspaceRoot: string): Promise<LocalSession> => {
      const now = new Date().toISOString();
      const s: LocalSession = {
        id: randomUUID(), title: 'runner', goal: '产出 out.txt', workspaceRoot,
        status: 'idle', createdAt: now, updatedAt: now, model: 'fake-model',
        steps: [], approvals: [],
      };
      return store.save(s);
    };

    // 1. happy path（无审批闸）：plan → tool → trial → verify → succeeded
    {
      const ws = fs.mkdtempSync(path.join(base, 'ws-'));
      const s = await make(ws);
      const final = await runLocalSession(s.id, { store, llm: fakeLlm(), approvalRequired: false });
      assert.equal(final.status, 'succeeded', final.error ?? '');
      assert.equal(fs.readFileSync(path.join(ws, 'out.txt'), 'utf8'), 'fine');
      for (const kind of ['plan', 'tool', 'trial', 'verify']) {
        assert.ok(final.steps.some((x) => x.kind === kind), `缺少步骤 ${kind}`);
      }
    }

    // 2. 审批等待 → grant → 恢复完成
    {
      const ws = fs.mkdtempSync(path.join(base, 'ws-'));
      const s = await make(ws);
      const gate = new LocalApprovalGate();
      const running = runLocalSession(s.id, { store, llm: fakeLlm(), gate });
      await waitUntil(async () => (await store.get(s.id))?.status === 'waiting_approval', '等待审批');
      const pending = await store.get(s.id);
      assert.equal(pending?.approvals[0]?.status, 'pending');
      assert.equal(gate.hasPending(s.id), true);
      assert.equal(gate.decide(s.id, pending!.approvals[0].key, 'granted'), true);
      const final = await running;
      assert.equal(final.status, 'succeeded', final.error ?? '');
      assert.equal(final.approvals[0].status, 'granted');
    }

    // 3. 取消：审批等待中 abort → cancelled
    {
      const ws = fs.mkdtempSync(path.join(base, 'ws-'));
      const s = await make(ws);
      const gate = new LocalApprovalGate();
      const controller = new AbortController();
      const running = runLocalSession(s.id, { store, llm: fakeLlm(), gate, signal: controller.signal });
      await waitUntil(async () => (await store.get(s.id))?.status === 'waiting_approval', '等待审批后取消');
      controller.abort();
      gate.cancelAll(s.id);
      const final = await running;
      assert.equal(final.status, 'cancelled');
      assert.match(final.error ?? '', /取消/);
    }

    // 4. fake LLM 确定性失败 → failed 且错误可见
    {
      const ws = fs.mkdtempSync(path.join(base, 'ws-'));
      const s = await make(ws);
      const bad: LlmClient = {
        chat: async () => ({ ok: false, error: 'llm relay failed (status=401)', content: '' }),
      };
      const final = await runLocalSession(s.id, { store, llm: bad, approvalRequired: false });
      assert.equal(final.status, 'failed');
      assert.match(final.error ?? '', /401/);
      assert.equal(fs.existsSync(path.join(ws, 'out.txt')), false);
    }

    // 5. 单飞行：同会话第二轮直接拒绝
    {
      const ws = fs.mkdtempSync(path.join(base, 'ws-'));
      const s = await make(ws);
      const gate = new LocalApprovalGate();
      const controller = new AbortController();
      const first = runLocalSession(s.id, { store, llm: fakeLlm(), gate, signal: controller.signal });
      await waitUntil(async () => (await store.get(s.id))?.status === 'waiting_approval', '单飞行等待');
      await assert.rejects(() => runLocalSession(s.id, { store, llm: fakeLlm() }), /正在运行/);
      controller.abort();
      gate.cancelAll(s.id);
      const final = await first;
      assert.equal(final.status, 'cancelled');
    }

    // 6. toolPart 落盘：tool step 带结构化状态，重新读盘仍保留且路径已脱敏
    {
      const ws = fs.mkdtempSync(path.join(base, 'ws-'));
      const s = await make(ws);
      const final = await runLocalSession(s.id, { store, llm: fakeLlm(), approvalRequired: false });
      assert.equal(final.status, 'succeeded', final.error ?? '');
      const toolStep = final.steps.find((x) => x.kind === 'tool' && x.toolName === 'local.trialRun');
      assert.ok(toolStep?.toolPart, 'tool step 必须写 toolPart');
      assert.equal(toolStep!.toolPart!.tool, 'local.trialRun');
      assert.equal(toolStep!.toolPart!.status, 'ok');
      assert.match(toolStep!.toolPart!.input ?? '', /iteration/);
      assert.equal(JSON.stringify(toolStep!.toolPart).includes(ws), false, 'toolPart 不得含绝对路径');
      const reloaded = await store.get(s.id);
      assert.deepEqual(
        reloaded?.steps.find((x) => x.seq === toolStep!.seq)?.toolPart,
        toolStep!.toolPart,
        'toolPart 必须随会话落盘',
      );
    }

    await conclusionCases(base, store, make);
    await preflightCases(base, store, make);
    await preflightToolCases(base);
    await preflightChangeCases(base);
    await diffStepCases(base, store, make);

    console.log('local-agent/runner selftest ok');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
