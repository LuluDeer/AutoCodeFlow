/**
 * C1（Wave 22）员工 attention 主进程自检（裸 Node，无 Electron / 无真网）。
 *
 * 覆盖：
 *  - counts / pending 响应解析（防御形状；只留 approvalKey/sessionId，不留 title/preview）；
 *  - 求交快照：目录未水合 → total=null+degraded；截断/读失败 → total=null（绝不伪装 0）；
 *    counts 明确全平台 0 时可断言员工侧 0（仍 degraded）；stalled 计入 byKind；
 *  - 通知去重：首轮基线不弹；新 key 只弹一次；已处理 key 被清；静默/开关关闭不消费 key；
 *  - 文案：只带员工名 + 通用动作；敏感员工名回落通用文案；不带会话标题；
 *  - EmployeeAttentionService：请求路径（limit=20）、单飞、订阅广播、start/stop；
 *  - IPC：字面量 channel、sender-guarded acfIpc 的 handle 注册、remember 触发重算。
 *
 * 运行：node src/main/acf-console/employee-attention.selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const mainRoot = resolve(here, '..');
const ts = (await import('typescript')).default;
const nodeRequire = createRequire(import.meta.url);

function loadTs(file, deps = {}) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    if (spec === 'fs' || spec === 'path' || spec === 'node:fs' || spec === 'node:path') {
      return nodeRequire(spec);
    }
    throw new Error(`employee-attention selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const pathDomain = loadTs(resolve(mainRoot, 'path-domain.ts'));
const notifierRules = loadTs(resolve(mainRoot, 'notifier-rules.ts'), { './path-domain': pathDomain });
const attention = loadTs(resolve(here, 'employee-attention.ts'), { '../notifier-rules': notifierRules });

let cases = 0;
const failures = [];
function check(name, fn) {
  cases += 1;
  try {
    fn();
    console.log('  ✓ ' + name);
  } catch (err) {
    failures.push(name + ': ' + (err?.message ?? String(err)));
    console.error('  ✘ ' + name);
    console.error('    ' + (err?.message ?? String(err)));
  }
}
async function checkAsync(name, fn) {
  cases += 1;
  try {
    await fn();
    console.log('  ✓ ' + name);
  } catch (err) {
    failures.push(name + ': ' + (err?.message ?? String(err)));
    console.error('  ✘ ' + name);
    console.error('    ' + (err?.message ?? String(err)));
  }
}

const COUNTS_PATH = '/api/agent/inbox/counts';
const PENDING_PATH = '/api/agent/approvals/pending?limit=20';

function directoryOf(entries) {
  const map = new Map(Object.entries(entries));
  return { ids: new Set(map.keys()), nameOf: (id) => map.get(id) ?? null };
}

function pendingOf(overrides = {}) {
  return {
    items: [],
    stalled: [],
    total: 0,
    returned: 0,
    truncated: false, // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
    degraded: false, // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
    ...overrides,
  };
}

// ── ① 响应解析 ──────────────────────────────────────────────────────────────
check('parse counts：正常 / null 字段 / 非对象', () => {
  assert.deepEqual(attention.parseEmployeeAttentionCounts({ pendingApprovals: 2, degraded: false }), { // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
    pendingApprovals: 2,
    degraded: false, // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
  });
  assert.deepEqual(attention.parseEmployeeAttentionCounts({ pendingApprovals: null, degraded: true }), { // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
    pendingApprovals: null,
    degraded: true, // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
  });
  assert.equal(attention.parseEmployeeAttentionCounts({ pendingApprovals: -1 }).pendingApprovals, null);
  assert.equal(attention.parseEmployeeAttentionCounts('nope'), null);
  assert.equal(attention.parseEmployeeAttentionCounts(null), null);
});

check('parse pending：只保留 approvalKey/sessionId（title/preview/toolName 不入结构）', () => {
  const parsed = attention.parseEmployeeAttentionPending({
    items: [
      {
        approvalKey: 'apr-1',
        sessionId: 's1',
        sessionTitle: 'SECRET TITLE',
        preview: 'SECRET PREVIEW',
        toolName: 'shell',
        reason: 'SECRET REASON',
      },
    ],
    stalled: [{ approvalKey: 'apr-2', sessionId: 's2' }],
    total: 1,
    returned: 1,
    truncated: false, // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
    degraded: false, // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
  });
  assert.ok(parsed);
  assert.deepEqual(parsed.items, [{ approvalKey: 'apr-1', sessionId: 's1' }]);
  assert.deepEqual(parsed.stalled, [{ approvalKey: 'apr-2', sessionId: 's2' }]);
  const json = JSON.stringify(parsed);
  assert.ok(!json.includes('SECRET'), '不得把 title/preview/reason 带进结构');
  assert.equal(parsed.total, 1);
  assert.equal(parsed.truncated, false);
});

check('parse pending：缺 returned 时按 items.length 推 truncated；items 非数组 ⇒ null', () => {
  const truncated = attention.parseEmployeeAttentionPending({
    items: [{ approvalKey: 'a', sessionId: 's' }],
    total: 5,
    degraded: false, // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
  });
  assert.equal(truncated.truncated, true);
  assert.equal(attention.parseEmployeeAttentionPending({ total: 1 }), null);
  assert.equal(attention.parseEmployeeAttentionPending(null), null);
});

// ── ② 求交快照（诚实 null 语义）──────────────────────────────────────────────
check('目录未水合 ⇒ total=null, degraded=true（不是 0）', () => {
  const snap = attention.buildEmployeeAttentionSnapshot({
    counts: { pendingApprovals: 1, degraded: false }, // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
    pending: pendingOf({
      items: [{ approvalKey: 'apr-1', sessionId: 's1' }],
      total: 1,
      returned: 1,
    }),
    directory: null,
  });
  assert.equal(snap.total, null);
  assert.equal(snap.degraded, true);
  assert.deepEqual(snap.byKind, { approval: null, stalled: null });
});

check('按 sessionId 求交：只计员工会话，非员工审批被排除', () => {
  const snap = attention.buildEmployeeAttentionSnapshot({
    counts: { pendingApprovals: 3, degraded: false }, // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
    pending: pendingOf({
      items: [
        { approvalKey: 'apr-1', sessionId: 's1' },
        { approvalKey: 'apr-2', sessionId: 'other' },
        { approvalKey: 'apr-3', sessionId: 's2' },
      ],
      total: 3,
      returned: 3,
    }),
    directory: directoryOf({ s1: '小王', s2: '小李' }),
  });
  assert.equal(snap.total, 2);
  assert.deepEqual(snap.byKind, { approval: 2, stalled: 0 });
  assert.equal(snap.degraded, false);
  assert.equal(snap.items.length, 2);
  assert.equal(snap.items[0].employeeName, '小王');
  assert.equal(snap.items[0].key, 'approval:apr-1');
});

check('已水合但 0 个员工会话 ⇒ total=0 且 degraded=false（0 是事实）', () => {
  const snap = attention.buildEmployeeAttentionSnapshot({
    counts: { pendingApprovals: 0, degraded: false }, // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
    pending: pendingOf(),
    directory: directoryOf({}),
  });
  assert.equal(snap.total, 0);
  assert.equal(snap.degraded, false);
});

check('pending.total=null / truncated / 读失败 ⇒ total=null + degraded=true', () => {
  const directory = directoryOf({ s1: '小王' });
  for (const pending of [
    pendingOf({ items: [{ approvalKey: 'a', sessionId: 's1' }], total: null, returned: 1 }), // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
    pendingOf({ items: [{ approvalKey: 'a', sessionId: 's1' }], total: 99, returned: 1, truncated: true }), // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
    null,
  ]) {
    const snap = attention.buildEmployeeAttentionSnapshot({
      counts: { pendingApprovals: 99, degraded: false }, // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
      pending,
      directory,
    });
    assert.equal(snap.total, null, '读不到/截断不得给数字');
    assert.equal(snap.degraded, true);
  }
});

check('counts 明确全平台 0 条待审批 ⇒ 员工侧 0（但仍 degraded=true）', () => {
  const snap = attention.buildEmployeeAttentionSnapshot({
    counts: { pendingApprovals: 0, degraded: false }, // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
    pending: null,
    directory: directoryOf({ s1: '小王' }),
  });
  assert.equal(snap.total, 0);
  assert.deepEqual(snap.byKind, { approval: 0, stalled: 0 });
  assert.equal(snap.degraded, true, '另一路源读不到要如实标 degraded');
});

check('counts 读失败但 pending 完整 ⇒ 数字可用，degraded=true', () => {
  const snap = attention.buildEmployeeAttentionSnapshot({
    counts: null,
    pending: pendingOf({ items: [{ approvalKey: 'a', sessionId: 's1' }], total: 1, returned: 1 }),
    directory: directoryOf({ s1: '小王' }),
  });
  assert.equal(snap.total, 1);
  assert.equal(snap.degraded, true);
});

check('stalled 行计入 byKind.stalled 与 total', () => {
  const snap = attention.buildEmployeeAttentionSnapshot({
    counts: { pendingApprovals: 1, degraded: false }, // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
    pending: pendingOf({
      items: [{ approvalKey: 'a', sessionId: 's1' }],
      stalled: [{ approvalKey: 'b', sessionId: 's1' }, { approvalKey: 'c', sessionId: 'nope' }],
      total: 1,
      returned: 1,
    }),
    directory: directoryOf({ s1: '小王' }),
  });
  assert.equal(snap.byKind.approval, 1);
  assert.equal(snap.byKind.stalled, 1);
  assert.equal(snap.total, 2);
  assert.ok(snap.items.some((i) => i.kind === 'stalled' && i.key === 'stalled:b'));
});

// ── ③ 通知去重 / 静默 ────────────────────────────────────────────────────────
const snapOf = (items) => ({
  total: items.length,
  byKind: { approval: items.length, stalled: 0 },
  degraded: false, // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
  items: items.map(([approvalKey, sessionId, employeeName = '小王']) => ({
    kind: 'approval',
    key: `approval:${approvalKey}`,
    approvalKey,
    sessionId,
    employeeName,
  })),
});

check('首轮成功快照只建基线（不弹旧待办）', () => {
  const decision = attention.decideEmployeeAttentionNotifications({
    snapshot: snapOf([['a', 's1']]),
    lastNotifiedKeys: new Set(),
    baselineDone: false,
    allowed: true,
  });
  assert.equal(decision.toNotify.length, 0);
  assert.equal(decision.baselineDone, true);
  assert.deepEqual([...decision.nextNotifiedKeys], ['approval:a']);
});

check('新 key 只通知一次；重复轮询不再弹', () => {
  const first = attention.decideEmployeeAttentionNotifications({
    snapshot: snapOf([['a', 's1'], ['b', 's1']]),
    lastNotifiedKeys: new Set(['approval:a']),
    baselineDone: true,
    allowed: true,
  });
  assert.equal(first.toNotify.length, 1);
  assert.equal(first.toNotify[0].approvalKey, 'b');
  const again = attention.decideEmployeeAttentionNotifications({
    snapshot: snapOf([['a', 's1'], ['b', 's1']]),
    lastNotifiedKeys: first.nextNotifiedKeys,
    baselineDone: true,
    allowed: true,
  });
  assert.equal(again.toNotify.length, 0);
});

check('已处理 key 被清（再次出现可再提醒）', () => {
  const resolved = attention.decideEmployeeAttentionNotifications({
    snapshot: snapOf([['a', 's1']]),
    lastNotifiedKeys: new Set(['approval:a', 'approval:b']),
    baselineDone: true,
    allowed: true,
  });
  assert.deepEqual([...resolved.nextNotifiedKeys], ['approval:a']);
  const reappear = attention.decideEmployeeAttentionNotifications({
    snapshot: snapOf([['a', 's1'], ['b', 's1']]),
    lastNotifiedKeys: resolved.nextNotifiedKeys,
    baselineDone: true,
    allowed: true,
  });
  assert.equal(reappear.toNotify.length, 1);
});

check('静默 / 开关关闭时不消费新 key，恢复后补发', () => {
  const blocked = attention.decideEmployeeAttentionNotifications({
    snapshot: snapOf([['a', 's1'], ['b', 's1']]),
    lastNotifiedKeys: new Set(['approval:a']),
    baselineDone: true,
    allowed: false,
  });
  assert.equal(blocked.toNotify.length, 0);
  assert.deepEqual([...blocked.nextNotifiedKeys], ['approval:a'], 'b 不得被标记已通知');
  const resumed = attention.decideEmployeeAttentionNotifications({
    snapshot: snapOf([['a', 's1'], ['b', 's1']]),
    lastNotifiedKeys: blocked.nextNotifiedKeys,
    baselineDone: true,
    allowed: true,
  });
  assert.equal(resumed.toNotify.length, 1);
  assert.equal(resumed.toNotify[0].approvalKey, 'b');
});

check('total=null（未知）时不增发也不清水位', () => {
  const decision = attention.decideEmployeeAttentionNotifications({
    snapshot: { total: null, byKind: { approval: null, stalled: null }, degraded: true, items: [] }, // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
    lastNotifiedKeys: new Set(['approval:a']),
    baselineDone: true,
    allowed: true,
  });
  assert.equal(decision.toNotify.length, 0);
  assert.deepEqual([...decision.nextNotifiedKeys], ['approval:a']);
});

check('employeeAttentionNotificationsAllowed 复用 inQuietHours（跨夜）', () => {
  const base = { enabled: true, quietHoursEnabled: true, quietStart: '22:00', quietEnd: '08:00' };
  assert.equal(attention.employeeAttentionNotificationsAllowed({ ...base, now: new Date(2026, 0, 1, 23, 30) }), false);
  assert.equal(attention.employeeAttentionNotificationsAllowed({ ...base, now: new Date(2026, 0, 1, 7, 59) }), false);
  assert.equal(attention.employeeAttentionNotificationsAllowed({ ...base, now: new Date(2026, 0, 1, 12, 0) }), true);
  assert.equal(attention.employeeAttentionNotificationsAllowed({ ...base, enabled: false, now: new Date(2026, 0, 1, 12, 0) }), false);
  assert.equal(attention.employeeAttentionNotificationsAllowed({ ...base, quietHoursEnabled: false, now: new Date(2026, 0, 1, 23, 30) }), true);
  assert.equal(attention.employeeAttentionNotificationsAllowed({ ...base, quietStart: 'bad', now: new Date(2026, 0, 1, 23, 30) }), true, '坏时刻 fail-open');
});

// ── ④ 文案 / 名称清洗 / 合并键 ───────────────────────────────────────────────
check('文案只带员工名 + 通用动作（zh/en，approval/stalled）', () => {
  for (const locale of ['zh', 'en']) {
    for (const kind of ['approval', 'stalled']) {
      const copy = attention.employeeAttentionCopy(locale, kind, '小王');
      assert.ok(copy.title && copy.body, '有 title/body');
      assert.ok(copy.body.includes('小王'), '带员工名');
      const generic = attention.employeeAttentionCopy(locale, kind, null);
      assert.ok(generic.title && generic.body, '无员工名也有通用文案');
      assert.ok(!generic.body.includes('小王'));
    }
  }
});

check('敏感员工名（路径/URL/凭据）被拦下 → 通用文案', () => {
  for (const bad of ['/Users/a/b', 'https://x/y', 'sk-abcdef1234567890abcdef', 'a\nb']) {
    assert.equal(attention.employeeAttentionName(bad), null, `应拦下 ${bad}`);
    const copy = attention.employeeAttentionCopy('zh', 'approval', bad);
    assert.ok(!copy.body.includes(bad));
  }
  assert.equal(attention.employeeAttentionName('小王'), '小王');
});

check('合并键按 kind + sessionId（同会话同 kind 才合并）', () => {
  const k1 = attention.employeeAttentionCoalesceKey({ kind: 'approval', sessionId: 's1' });
  const k2 = attention.employeeAttentionCoalesceKey({ kind: 'approval', sessionId: 's1' });
  const k3 = attention.employeeAttentionCoalesceKey({ kind: 'stalled', sessionId: 's1' });
  const k4 = attention.employeeAttentionCoalesceKey({ kind: 'approval', sessionId: 's2' });
  assert.equal(k1, k2);
  assert.notEqual(k1, k3);
  assert.notEqual(k1, k4);
  assert.ok(k1.startsWith('employee:'));
});

// ── ⑤ 本地目录 ──────────────────────────────────────────────────────────────
check('EmployeeSessionDirectory：未 remember ⇒ view()===null；remember 后水合', () => {
  const dir = new attention.EmployeeSessionDirectory();
  assert.equal(dir.view(), null);
  assert.equal(dir.isHydrated(), false);
  const n = dir.remember({ employeeName: '小王', sessionIds: ['s1', 's2', ''] });
  assert.equal(n, 2);
  assert.equal(dir.isHydrated(), true);
  const view = dir.view();
  assert.ok(view);
  assert.equal(view.ids.has('s1'), true);
  assert.equal(view.ids.has('nope'), false);
  assert.equal(view.nameOf('s1'), '小王');
  assert.equal(view.nameOf('nope'), null);
});

check('EmployeeSessionDirectory：空列表 remember 也算水合（0 是事实）；clear 复位', () => {
  const dir = new attention.EmployeeSessionDirectory();
  assert.equal(dir.remember({ employeeName: '小王', sessionIds: [] }), 0);
  assert.equal(dir.isHydrated(), true);
  assert.ok(dir.view());
  dir.clear();
  assert.equal(dir.view(), null);
});

// ── ⑥ service 端到端（假 request）──────────────────────────────────────────
await checkAsync('service：首轮基线不通知；新审批只通知一次；请求路径带 limit=20', async () => {
  const calls = [];
  const events = [];
  let directory = directoryOf({ s1: '小王' });
  let counts = { pendingApprovals: 1, degraded: false }; // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
  let pending = pendingOf({
    items: [{ approvalKey: 'apr-1', sessionId: 's1' }],
    total: 1,
    returned: 1,
  });
  const service = new attention.EmployeeAttentionService({
    request: async (path) => {
      calls.push(path);
      if (path === COUNTS_PATH) return { ok: true, data: counts };
      if (path === PENDING_PATH) return { ok: true, data: pending };
      return { ok: false, error: 'unexpected path' };
    },
    directory: () => directory,
    notify: (notice) => events.push(notice),
    isNotificationAllowed: () => true,
  });

  const v1 = await service.poll();
  assert.equal(v1.total, 1);
  assert.equal(events.length, 0, '首轮只建基线');
  assert.deepEqual(calls.sort(), [COUNTS_PATH, PENDING_PATH].sort());

  counts = { pendingApprovals: 2, degraded: false }; // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
  pending = pendingOf({
    items: [
      { approvalKey: 'apr-1', sessionId: 's1' },
      { approvalKey: 'apr-2', sessionId: 's1' },
    ],
    total: 2,
    returned: 2,
  });
  const v2 = await service.poll();
  assert.equal(v2.total, 2);
  assert.equal(events.length, 1);
  assert.equal(events[0].approvalKey, 'apr-2');
  assert.equal(events[0].employeeName, '小王');
  assert.equal('sessionTitle' in events[0], false, '通知载荷不带标题');

  await service.poll();
  assert.equal(events.length, 1, '同一 key 不重复通知');

  // 读失败 ⇒ total=null，不弹假通知
  const service2 = new attention.EmployeeAttentionService({
    request: async () => ({ ok: false, error: 'offline' }),
    directory: () => directory,
    notify: () => {
      throw new Error('不得在失败时通知');
    },
  });
  const offline = await service2.poll();
  assert.equal(offline.total, null);
  assert.equal(offline.degraded, true);
});

await checkAsync('service：单飞（并发 poll 只打一轮请求）+ 订阅广播只在视图变化时触发', async () => {
  let countCalls = 0;
  let resolvePending;
  const gate = new Promise((r) => {
    resolvePending = r;
  });
  const service = new attention.EmployeeAttentionService({
    request: async (path) => {
      if (path === COUNTS_PATH) {
        countCalls += 1;
        await gate;
        return { ok: true, data: { pendingApprovals: 0, degraded: false } }; // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
      }
      return { ok: true, data: pendingOf() };
    },
    directory: () => directoryOf({}),
    notify: () => {},
  });
  const seen = [];
  const off = service.subscribe((view) => seen.push(view));
  const p1 = service.poll();
  const p2 = service.poll();
  resolvePending();
  const [a, b] = await Promise.all([p1, p2]);
  assert.equal(countCalls, 1, '并发 poll 只发一轮请求');
  assert.deepEqual(a, b);
  assert.equal(seen.length, 1, '视图变化才广播');
  await service.poll();
  assert.equal(seen.length, 1, '视图相同不重复广播');
  off();
});

await checkAsync('service：start 立即 poll 并设置 interval；stop 清定时器', async () => {
  const intervals = [];
  const origSet = globalThis.setInterval;
  const origClear = globalThis.clearInterval;
  globalThis.setInterval = (fn, ms) => {
    intervals.push({ fn, ms });
    return { unref() {} };
  };
  globalThis.clearInterval = () => {};
  try {
    let polls = 0;
    const service = new attention.EmployeeAttentionService({
      request: async (path) => {
        polls += 1;
        return path === COUNTS_PATH
          ? { ok: true, data: { pendingApprovals: 0, degraded: false } } // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
          : { ok: true, data: pendingOf() };
      },
      directory: () => directoryOf({}),
      notify: () => {},
      intervalMs: 1234,
    });
    service.start();
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(polls >= 2, 'start 立即拉一轮（counts + pending）');
    assert.equal(intervals.length, 1);
    assert.equal(intervals[0].ms, 1234);
    service.start();
    assert.equal(intervals.length, 1, 'start 幂等');
    service.stop();
  } finally {
    globalThis.setInterval = origSet;
    globalThis.clearInterval = origClear;
  }
});

// ── ⑦ IPC 字面量 + sender-guarded 注册 ──────────────────────────────────────
await checkAsync('IPC：三个字面量 channel；get 返回视图；remember 入目录并触发重算', async () => {
  const handlers = new Map();
  const acfIpc = {
    handle: (channel, listener) => handlers.set(channel, listener),
    on: () => {},
  };
  const dir = new attention.EmployeeSessionDirectory();
  const service = new attention.EmployeeAttentionService({
    request: async (path) =>
      path === COUNTS_PATH
        ? { ok: true, data: { pendingApprovals: 1, degraded: false } } // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
        : { ok: true, data: pendingOf({ items: [{ approvalKey: 'apr-1', sessionId: 's1' }], total: 1, returned: 1 }) },
    directory: () => dir.view(),
    notify: () => {},
  });
  attention.registerEmployeeAttentionIpcHandlers(acfIpc, { service, directory: dir });
  assert.deepEqual(
    [...handlers.keys()].sort(),
    [
      'acfConsole:employeeAttentionGet',
      'acfConsole:employeeAttentionRefresh',
      'acfConsole:employeeAttentionRemember',
    ].sort(),
  );
  const got0 = await handlers.get('acfConsole:employeeAttentionGet')({}, undefined);
  assert.equal(got0.ok, true);
  assert.equal(got0.data.total, null, '未水合前是未知');

  const remembered = await handlers.get('acfConsole:employeeAttentionRemember')(
    {},
    { employeeName: '小王', sessionIds: ['s1'] },
  );
  assert.equal(remembered.ok, true);
  assert.equal(remembered.data.remembered, 1);
  await new Promise((r) => setTimeout(r, 0));
  const got1 = await handlers.get('acfConsole:employeeAttentionGet')({}, undefined);
  assert.equal(got1.data.total, 1, 'remember 后立刻重算');
  const refreshed = await handlers.get('acfConsole:employeeAttentionRefresh')({}, undefined);
  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.data.total, 1);
});

// ── ⑧ notifier.ts 接线锚点（不加载 electron，只做静态断言）─────────────────
check('notifier.ts 接线锚点：员工分支 / employee target / 点击回调 / isSuppressed', () => {
  const src = readFileSync(resolve(mainRoot, 'notifier.ts'), 'utf8');
  assert.ok(src.includes('notifyEmployeeAttention(notice: EmployeeAttentionNotice): void'));
  assert.ok(src.includes('employeeAttentionCopy(locale, notice.kind, notice.employeeName)'));
  assert.ok(src.includes("type NotifyTarget = 'status' | 'history' | 'workbench' | 'employee'"));
  assert.ok(src.includes('onOpenEmployeeCallback'));
  assert.ok(src.includes('isSuppressed(now: Date = new Date()): boolean'));
  assert.ok(src.includes('notifyLocalSessionAttention(payload: LocalSessionAttentionPayload): void'), '本地会话分支仍在');
  const employeeBranch = src.slice(src.indexOf('notifyEmployeeAttention(notice'), src.indexOf('notifyEmployeeAttention(notice') + 500);
  assert.ok(!employeeBranch.includes('sessionTitle'), '员工通知文案不得使用会话标题');
});

if (failures.length) {
  console.error(`\n${failures.length}/${cases} 失败：`);
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}
console.log(`\nemployee-attention selftest: ${cases} 项全部通过`);
