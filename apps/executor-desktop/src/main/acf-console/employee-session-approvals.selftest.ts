/**
 * employee-session-approvals.selftest.ts — C9 审批历史主进程读面的轻量自检。
 *
 * 无 electron / 无真网：request 全部注入假实现，只证明「路径消毒 / 数组归一 /
 * 白名单投影 / 坏形状不伪造」这几条分支成立（单测级）。不证明真实 PG 与
 * 桌面端到端路径。
 *
 * 运行：随 tsconfig.selftest.json 编译后
 *   node dist-selftest/acf-console/employee-session-approvals.selftest.js
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  listEmployeeSessionApprovals,
  normalizeApprovalHistory,
  normalizeApprovalHistoryRow,
  type EmployeeSessionApprovalRow,
} from './employee-session-approvals';
import type { AcfResult } from './types';

const SID = '11111111-2222-4333-8444-555555555555';

let cases = 0;
function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      cases += 1;
      console.log(`  ok  ${name}`);
    });
}

interface Recorded {
  path: string;
  options?: { method?: string; body?: unknown };
}

function fakeRequest(result: AcfResult<unknown>, recorded: Recorded[] = []) {
  return async (path: string, options?: { method?: string; body?: unknown }) => {
    recorded.push({ path, options });
    return result;
  };
}

/** 后端真实投影的一行（含本层要再窄掉、以及不该出现的字段）。 */
function serverRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'a-1',
    approvalKey: 'apr-11111111-2222-4333-8444-555555555555-0123456789abcdef',
    sessionId: SID,
    toolName: 'update_task',
    reason: 'write 类操作需要人工点头',
    status: 'granted',
    scope: 'once',
    argsDigest: 'b'.repeat(64),
    preview: '{"truncated":false,"args":"{}"}',
    decidedBy: 'u1',
    decidedAt: '2026-01-02T03:04:05.000Z',
    consumedAt: '2026-01-02T03:05:00.000Z',
    createdAt: '2026-01-02T03:00:00.000Z',
    // C8：中台已经下发服务端算好的绝对值（= createdAt + TTL）；本层只做归一。
    expiresAt: '2026-01-09T03:00:00.000Z',
    expiredAt: null,
    sessionGrantEligible: true,
    // 理论上后端已剔除；万一回归也不能在本层复活。
    policyFingerprint: 'c'.repeat(64),
    requiredApprovers: 2,
    ...overrides,
  };
}

async function main(): Promise<void> {
  // ── ① 入参消毒：非法 sessionId 直接 badParam，零请求 ─────────────────────
  await check('非法 sessionId（空/非字符串/路径穿越）→ badParam 且零请求', async () => {
    for (const bad of ['', '   ', '../etc/passwd', 'abc/def', 42, null, undefined]) {
      const recorded: Recorded[] = [];
      const out = await listEmployeeSessionApprovals(bad as unknown as string, {
        request: fakeRequest({ ok: true, data: [] }, recorded),
      });
      assert.equal(out.ok, false, `${String(bad)} 应被拒`);
      assert.equal(recorded.length, 0, '参数非法必须零请求');
    }
  });

  // ── ② 路径与方法 ─────────────────────────────────────────────────────────
  await check('GET /api/agent/sessions/:id/approvals（path 逐字、不发 body）', async () => {
    const recorded: Recorded[] = [];
    const out = await listEmployeeSessionApprovals(SID, {
      request: fakeRequest({ ok: true, data: [serverRow()] }, recorded),
    });
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].path, `/api/agent/sessions/${SID}/approvals`);
    assert.equal(recorded[0].options, undefined, 'GET 不带 options（不伪造 body）');
    assert.equal(out.ok, true);
  });

  // ── ③ 白名单投影 ─────────────────────────────────────────────────────────
  await check('行投影只保留渲染/导出需要的列，管理面字段与会签列不外溢', async () => {
    const recorded: Recorded[] = [];
    const out = await listEmployeeSessionApprovals(SID, {
      request: fakeRequest({ ok: true, data: [serverRow()] }, recorded),
    });
    assert.equal(out.ok, true);
    if (!out.ok) return;
    const [row] = out.data;
    assert.deepEqual(Object.keys(row).sort(), [
      'approvalKey',
      'consumedAt',
      'createdAt',
      'decidedAt',
      'decidedBy',
      // C8：时效（服务端绝对值）与系统收口时刻从这一层起就要带出来。
      'expiredAt',
      'expiresAt',
      'preview',
      'reason',
      'scope',
      'status',
      'toolName',
    ]);
    for (const gone of ['policyFingerprint', 'requiredApprovers', 'argsDigest', 'sessionId', 'id', 'sessionGrantEligible']) {
      assert.equal(gone in row, false, `${gone} 不应出现在读面行里`);
    }
  });

  await check('决定事实逐值保留（status/scope/decidedBy/decidedAt/consumedAt/reason）', async () => {
    const out = await listEmployeeSessionApprovals(SID, {
      request: fakeRequest({ ok: true, data: [serverRow()] }),
    });
    assert.equal(out.ok, true);
    if (!out.ok) return;
    const [row] = out.data;
    assert.equal(row.status, 'granted');
    assert.equal(row.scope, 'once');
    assert.equal(row.decidedBy, 'u1');
    assert.equal(row.decidedAt, '2026-01-02T03:04:05.000Z');
    assert.equal(row.consumedAt, '2026-01-02T03:05:00.000Z');
    assert.equal(row.reason, 'write 类操作需要人工点头');
  });

  // ── ④ 坏形状不伪造 ───────────────────────────────────────────────────────
  await check('响应不是数组 → ok:false（不用空列表冒充「没有审批历史」）', async () => {
    for (const bad of [null, undefined, {}, 'nope', 42, { items: [] }]) {
      const out = await listEmployeeSessionApprovals(SID, {
        request: fakeRequest({ ok: true, data: bad }),
      });
      assert.equal(out.ok, false, `data=${JSON.stringify(bad)} 应判坏形状`);
      assert.ok(!out.ok && out.error.includes('形状'), '错误应说形状非法');
    }
    assert.equal(normalizeApprovalHistory({ items: [] }), null, '非数组一律 null');
    assert.deepEqual(normalizeApprovalHistory([]), [], '空数组是合法结果');
  });

  await check('缺 approvalKey / toolName 的行整行丢弃（不渲染无键行）', async () => {
    const rows = normalizeApprovalHistory([
      serverRow({ approvalKey: undefined }),
      serverRow({ toolName: '   ' }),
      serverRow(),
      'not-an-object',
      null,
    ]);
    assert.equal(rows?.length, 1);
    assert.equal(rows?.[0].toolName, 'update_task');
  });

  await check('坏列逐项降级为 null / unknown，不臆造', () => {
    const row = normalizeApprovalHistoryRow(
      serverRow({
        status: undefined,
        scope: 'forever',
        decidedBy: 12,
        decidedAt: 'not-a-date',
        reason: '',
        preview: null,
        consumedAt: undefined,
        expiresAt: 'not-a-date',
        expiredAt: 'not-a-date',
      }),
    ) as EmployeeSessionApprovalRow;
    assert.equal(row.status, 'unknown', '缺状态 → unknown，不假设 pending');
    assert.equal(row.scope, null, '非法 scope → null');
    assert.equal(row.decidedBy, null);
    assert.equal(row.decidedAt, null, '坏时间不得用当前时间兜底');
    assert.equal(row.reason, null);
    assert.equal(row.preview, null);
    assert.equal(row.consumedAt, null);
    assert.equal(row.createdAt, '2026-01-02T03:00:00.000Z', '合法时间保留');
    // C8：时效两列同样逐列降级——坏时间 → null（不是「没有时效」，是「读不出来」）。
    assert.equal(row.expiresAt, null, '坏 expiresAt 不得拿当前时间兜底');
    assert.equal(row.expiredAt, null);
  });

  await check('Date 实例时间归一为 ISO 字符串（容器直连与序列化两条路同形）', () => {
    const row = normalizeApprovalHistoryRow(
      serverRow({ decidedAt: new Date('2026-01-02T03:04:05.000Z'), createdAt: new Date('2026-01-02T03:00:00.000Z') }),
    );
    assert.equal(row?.decidedAt, '2026-01-02T03:04:05.000Z');
  });

  await check('超长文本按列截断（不把整段 reason/preview 塞进 IPC）', () => {
    const row = normalizeApprovalHistoryRow(
      serverRow({ reason: 'x'.repeat(900), preview: 'y'.repeat(5_000) }),
    );
    assert.equal(row?.reason?.length, 500);
    assert.equal(row?.preview?.length, 2_048);
  });

  // ── ⑤ 错误透传 ───────────────────────────────────────────────────────────
  await check('服务端错误原样透传（不重试、不降级成空列表）', async () => {
    const out = await listEmployeeSessionApprovals(SID, {
      request: fakeRequest({ ok: false, error: 'AGENT_SESSION_NOT_FOUND' }),
    });
    assert.deepEqual(out, { ok: false, error: 'AGENT_SESSION_NOT_FOUND' });
  });

  await check('request 抛错 → ok:false 且截断到 300 字', async () => {
    const out = await listEmployeeSessionApprovals(SID, {
      request: async () => {
        throw new Error('z'.repeat(900));
      },
    });
    assert.equal(out.ok, false);
    assert.ok(!out.ok && out.error.length <= 300);
  });

  await check('request 同步抛非 Error → 有兜底文案', async () => {
    const out = await listEmployeeSessionApprovals(SID, {
      request: async () => {
        throw 'boom';
      },
    });
    assert.equal(out.ok, false);
    assert.ok(!out.ok && out.error.length > 0);
  });

  // ── ⑥ 空历史 ─────────────────────────────────────────────────────────────
  await check('空数组 → ok:true + 空列表（如实为「没有审批」）', async () => {
    const out = await listEmployeeSessionApprovals(SID, {
      request: fakeRequest({ ok: true, data: [] }),
    });
    assert.deepEqual(out, { ok: true, data: [] });
  });

  // ── ⑦ 静态护栏 ───────────────────────────────────────────────────────────
  await check('模块不碰 pending 端点、不 import electron、不写 policyFingerprint', () => {
    // CJS 输出在 dist-selftest/acf-console/ ⇒ 源码在 ../../src/main/acf-console/。
    const source = readFileSync(
      resolve(__dirname, '..', '..', 'src', 'main', 'acf-console', 'employee-session-approvals.ts'),
      'utf8',
    );
    assert.ok(!source.includes('approvals/pending'), '审批历史不得借待办端点数');
    assert.ok(!source.includes("from 'electron'") && !source.includes('from "electron"'), '主进程读面不直接依赖 electron');
    assert.ok(!source.includes('policyFingerprint'), '管理面字段不得在本层出现');
    assert.ok(!source.includes('fetch('), '走 acfRequest 通道，不自己发请求');
  });

  console.log(`\nemployee-session-approvals selftest: ${cases} cases passed`);
}

main().catch((err: unknown) => {
  console.error('\nemployee-session-approvals selftest FAILED:', err);
  process.exit(1);
});
