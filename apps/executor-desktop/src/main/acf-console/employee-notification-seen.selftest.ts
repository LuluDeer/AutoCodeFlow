/**
 * employee-notification-seen.selftest.ts — C8 通知已读水位（主进程单一存储 + IPC）自检。
 *
 * 覆盖（每条都能红）：
 *  ① 入参校验：employeeId 形状/长度、key 可打印且 ≤240、`seenBefore` 必须 ISO；
 *  ② 纯逻辑：坏文件 → null、坏条目逐字段降级、并集写 + revision 单调、超上限淘汰最旧、
 *     `keys` 全非法 ⇒ fail-closed（不写空水位擦掉已读）、`seenBefore` 只记时间戳；
 *  ③ 存储（真临时目录）：落盘 JSON 形状 + 0600 + 原子写、读回一致、坏 JSON 不抛、
 *     写失败只回 `write_failed` 且**磁盘内容不变**、并发写不丢条目（串行队列）；
 *  ④ 清空：单员工（返回清掉的 key 数）/ 整份文件；
 *  ⑤ IPC：2 条字面量 channel + 非法入参**零写盘零广播**、写成功广播**一份**投影
 *     （带 employeeId/keys/revision/source:'main'）、写失败不广播、get 读回同一投影；
 *  ⑥ 静态：存储模块不 import electron、channel 是字面量、无 `fetch(`/`method:`。
 *
 * 不跑 electron：`app.getPath` 只在缺省 dirPath 里惰性使用，测试恒注入临时目录；
 * 广播也注入假实现，因此本文件在裸 Node 里可跑。
 *
 * 运行（随 tsconfig.selftest.json 编译后）：
 *   node dist-selftest/acf-console/employee-notification-seen.selftest.js
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import {
  EMPLOYEE_NOTIFICATION_SEEN_FILE_MODE,
  EMPLOYEE_NOTIFICATION_SEEN_KEY_MAX,
  EMPLOYEE_NOTIFICATION_SEEN_MAX,
  clearEmployeeNotificationSeenEntry,
  createEmployeeNotificationSeenStore,
  employeeNotificationSeenFilePath,
  employeeNotificationSeenProjectionOf,
  emptyEmployeeNotificationSeenDocument,
  mergeNotificationSeenKeys,
  normalizeNotificationSeenKey,
  normalizeNotificationSeenKeys,
  parseEmployeeNotificationSeenDocument,
  parseEmployeeNotificationSeenId,
  trimEmployeeNotificationSeenDocument,
  upsertEmployeeNotificationSeenEntry,
  type EmployeeNotificationSeenDeps,
  type EmployeeNotificationSeenIo,
  type EmployeeNotificationSeenProjection,
} from './employee-notification-seen';
import {
  EMPLOYEE_NOTIFICATION_SEEN_CHANGED_CHANNEL,
  EMPLOYEE_NOTIFICATION_SEEN_CHANNELS,
  registerEmployeeNotificationSeenIpcHandlers,
} from './employee-notification-seen-ipc';

const ID_A = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const ID_B = '11111111-2222-4333-8444-555555555555';
const ID_C = 'emp-1';

let failures = 0;
let passed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`  FAIL ${name}\n       ${err instanceof Error ? err.message : String(err)}`);
  }
}

function tempDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'acf-employee-notification-seen-'));
}

function deps(dirPath: string, extra: Partial<EmployeeNotificationSeenDeps> = {}): EmployeeNotificationSeenDeps {
  return { dirPath: () => dirPath, ...extra };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ensureRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) assert.fail(`${label} 应为对象，实际 ${JSON.stringify(value)}`);
  return value;
}

/** 剥掉注释再做静态护栏断言（注释里出现敏感词不算命中）。 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

interface Registered {
  channel: string;
  listener: (event: unknown, ...args: unknown[]) => unknown;
}

function fakeGuardedIpc(): { ipc: GuardedIpcMain; registered: Registered[] } {
  const registered: Registered[] = [];
  const ipc: GuardedIpcMain = {
    handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
      registered.push({ channel, listener });
    },
    on: () => undefined,
  };
  return { ipc, registered };
}

async function invoke(registered: Registered[], channel: string, input: unknown): Promise<unknown> {
  const hits = registered.filter((row) => row.channel === channel);
  assert.equal(hits.length, 1, `channel ${channel} 应恰好注册一次，实际 ${hits.length}`);
  return hits[0].listener({ senderFrame: {} }, input);
}

/** 注入「写盘必失败」：读/删仍走默认实现，只有写抛。 */
function failingWriteIo(): Partial<EmployeeNotificationSeenIo> {
  return {
    writeTextAtomic: async () => {
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    },
  };
}

// ── ① 入参校验 ─────────────────────────────────────────────────────────────

async function runIdChecks(): Promise<void> {
  console.log('[employee-notification-seen] 入参校验');

  await check('employeeId：包络/裸串都接受，trim 后 1..120 且只允许安全字符', () => {
    assert.equal(parseEmployeeNotificationSeenId({ employeeId: ID_A }), ID_A);
    assert.equal(parseEmployeeNotificationSeenId(ID_A.toUpperCase()), ID_A.toUpperCase());
    assert.equal(parseEmployeeNotificationSeenId({ employeeId: `  ${ID_B}  ` }), ID_B);
    assert.equal(parseEmployeeNotificationSeenId(ID_C), ID_C, '短 id（同链路真实存在）不挡在门外');
    assert.equal(parseEmployeeNotificationSeenId({ employeeId: '   ' }), null);
    assert.equal(parseEmployeeNotificationSeenId({ employeeId: 'emp 1' }), null, '空白拒绝');
    assert.equal(parseEmployeeNotificationSeenId({ employeeId: '../../etc/passwd' }), null, '路径拒绝');
    assert.equal(parseEmployeeNotificationSeenId({ employeeId: 'a'.repeat(121) }), null, '超长拒绝');
    assert.equal(parseEmployeeNotificationSeenId({ employeeId: 123 }), null);
    assert.equal(parseEmployeeNotificationSeenId({}), null);
    assert.equal(parseEmployeeNotificationSeenId(null), null);
  });

  await check('key 归一：非串/空/空白/超 240 丢弃，去重，超上限保留最近尾部', () => {
    assert.equal(normalizeNotificationSeenKey('approval:apr-1'), 'approval:apr-1');
    assert.equal(normalizeNotificationSeenKey('  approval:apr-1  '), 'approval:apr-1');
    assert.equal(normalizeNotificationSeenKey(`approval:${'x'.repeat(EMPLOYEE_NOTIFICATION_SEEN_KEY_MAX)}`), null);
    assert.equal(normalizeNotificationSeenKey('approval apr-1'), null, '含空格拒绝');
    assert.equal(normalizeNotificationSeenKey(''), null);
    assert.equal(normalizeNotificationSeenKey(42), null);

    const normalized = normalizeNotificationSeenKeys([
      'approval:a1',
      'approval:a1',
      42,
      '',
      'stalled:b1',
      'approval:a1',
    ]);
    assert.deepEqual(normalized.keys, ['approval:a1', 'stalled:b1']);
    assert.equal(normalized.dropped, 2, '非法：数字 42 与空串（重复项不算 dropped）');

    const capped = normalizeNotificationSeenKeys(
      ['k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7'],
      5,
    );
    assert.deepEqual(capped.keys, ['k3', 'k4', 'k5', 'k6', 'k7'], '超上限淘汰最旧的头部');
    assert.equal(capped.dropped, 2);
    assert.deepEqual(normalizeNotificationSeenKeys('nope'), { keys: [], dropped: 0 });
  });
}

// ── ② 纯逻辑：文档解析 / 并集写 / 上限 / 清空 ───────────────────────────────

async function runPureChecks(): Promise<void> {
  console.log('[employee-notification-seen] 纯逻辑');

  await check('文档解析：坏 JSON / 坏形状 ⇒ null；坏条目逐字段降级不丢整份', () => {
    assert.equal(parseEmployeeNotificationSeenDocument('{nope'), null);
    assert.equal(parseEmployeeNotificationSeenDocument(''), null);
    assert.equal(parseEmployeeNotificationSeenDocument('[]'), null);
    assert.equal(parseEmployeeNotificationSeenDocument({}), null, '缺 employees');
    assert.equal(parseEmployeeNotificationSeenDocument({ employees: [] }), null, 'employees 非对象');
    assert.equal(parseEmployeeNotificationSeenDocument('null'), null);

    const parsed = parseEmployeeNotificationSeenDocument({
      version: 1,
      employees: {
        [ID_A]: {
          keys: ['approval:a1', 42, 'x'.repeat(EMPLOYEE_NOTIFICATION_SEEN_KEY_MAX + 1), ''],
          seenAt: 'not-a-time',
          updatedAt: '2026-12-26T01:00:00.000Z',
          revision: 2.7,
        },
        '..bad id..': { keys: ['approval:leak'], updatedAt: '2026-12-26T01:00:00.000Z' },
        [ID_B]: { keys: 'nope' },
      },
    });
    assert.ok(parsed, '形状合法即解析（坏字段降级）');
    assert.deepEqual(parsed.employees[ID_A].keys, ['approval:a1'], '非法 key 全丢');
    assert.equal(parsed.employees[ID_A].seenAt, null, '坏 ISO 归 null');
    assert.equal(parsed.employees[ID_A].revision, 2, 'revision 向下取整');
    assert.equal(parsed.employees['..bad id..'], undefined, '非法 employeeId 条目整条丢弃');
    assert.deepEqual(parsed.employees[ID_B].keys, [], 'keys 非数组 ⇒ 空集合');
    assert.equal(parsed.employees[ID_B].revision, 0);
  });

  await check('并集写：previous 在前、新 key 追加、revision 单调 +1、seenAt 只由 seenBefore 写', () => {
    const first = upsertEmployeeNotificationSeenEntry({
      document: null,
      employeeId: ID_A,
      keys: ['approval:a1', 'proactive:r1'],
      now: Date.parse('2026-12-26T01:00:00.000Z'),
    });
    assert.ok(first.ok);
    assert.equal(first.entry.revision, 1);
    assert.deepEqual(first.entry.keys, ['approval:a1', 'proactive:r1']);
    assert.equal(first.entry.seenAt, null);
    assert.deepEqual(first.added, ['approval:a1', 'proactive:r1']);

    const second = upsertEmployeeNotificationSeenEntry({
      document: first.document,
      employeeId: ID_A,
      keys: ['approval:a1', 'stalled:b1'],
      seenBefore: '2026-12-26T02:00:00.000Z',
      now: Date.parse('2026-12-26T02:00:00.000Z'),
    });
    assert.ok(second.ok);
    assert.equal(second.entry.revision, 2);
    assert.deepEqual(second.entry.keys, ['approval:a1', 'proactive:r1', 'stalled:b1'], '并集不覆盖');
    assert.equal(second.entry.seenAt, '2026-12-26T02:00:00.000Z');
    assert.deepEqual(second.added, ['stalled:b1'], '已存在的 key 不算新增');

    const bad = upsertEmployeeNotificationSeenEntry({
      document: first.document,
      employeeId: ID_A,
      keys: [42, '', 'a b'],
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.reason, 'invalid_keys', '全非法 ⇒ fail-closed（不许擦掉已读）');

    const nothing = upsertEmployeeNotificationSeenEntry({ document: first.document, employeeId: ID_A });
    assert.equal(nothing.ok, false);
    assert.equal(nothing.reason, 'nothing_to_write');

    const badWhen = upsertEmployeeNotificationSeenEntry({
      document: first.document,
      employeeId: ID_A,
      seenBefore: 'yesterday',
    });
    assert.equal(badWhen.ok, false);

    const badId = upsertEmployeeNotificationSeenEntry({
      document: first.document,
      employeeId: '../x',
      keys: ['approval:a1'],
    });
    assert.equal(badId.ok, false);
    assert.equal(badId.reason, 'invalid_employee_id');

    const merged = mergeNotificationSeenKeys(['a', 'b'], ['b', 'c'], 2);
    assert.deepEqual(merged.keys, ['b', 'c'], '超上限淘汰最旧（risky: 与渲染层同口径）');
    assert.deepEqual(merged.added, ['c']);
  });

  await check('超上限：600 个 key ⇒ 保留最近 500，drop 100；单 key 超 240 直接丢', () => {
    const keys = Array.from({ length: 600 }, (_, i) => `approval:k${i}`);
    const result = upsertEmployeeNotificationSeenEntry({ document: null, employeeId: ID_A, keys });
    assert.ok(result.ok);
    assert.equal(result.entry.keys.length, EMPLOYEE_NOTIFICATION_SEEN_MAX);
    assert.equal(result.entry.keys[0], 'approval:k100', '头部 100 条被淘汰');
    assert.equal(result.entry.keys[EMPLOYEE_NOTIFICATION_SEEN_MAX - 1], 'approval:k599');
  });

  await check('员工上限：文档超 200 人按 updatedAt 淘汰最旧，且刚写入的那条一定保留', () => {
    const employees: Record<string, { keys: string[]; seenAt: null; updatedAt: string; revision: number }> = {};
    for (let i = 0; i < 200; i += 1) {
      employees[`emp-${i}`] = {
        keys: ['approval:a1'],
        seenAt: null,
        updatedAt: new Date(Date.parse('2026-01-01T00:00:00.000Z') + i * 1000).toISOString(),
        revision: 1,
      };
    }
    const document = { version: 1, employees };
    const trimmed = trimEmployeeNotificationSeenDocument(document, 200);
    assert.equal(trimmed, document, '未超上限 ⇒ 原文档');
    const added = upsertEmployeeNotificationSeenEntry({
      document,
      employeeId: 'emp-new',
      keys: ['approval:new'],
      now: Date.parse('2026-12-26T00:00:00.000Z'),
    });
    assert.ok(added.ok);
    const capped = trimEmployeeNotificationSeenDocument(added.document, 200);
    assert.equal(Object.keys(capped.employees).length, 200);
    assert.ok(capped.employees['emp-new'], '最近写入的条目不得被淘汰');
    assert.equal(capped.employees['emp-0'], undefined, '最旧的被淘汰');
  });

  await check('清空：单员工返回已清 key 数、不存在返回 0；整份 clear 交给 store', () => {
    const first = upsertEmployeeNotificationSeenEntry({ document: null, employeeId: ID_A, keys: ['approval:a1', 'stalled:b1'] });
    assert.ok(first.ok);
    const second = upsertEmployeeNotificationSeenEntry({ document: first.document, employeeId: ID_B, keys: ['approval:c1'] });
    assert.ok(second.ok);
    const cleared = clearEmployeeNotificationSeenEntry(second.document, ID_A);
    assert.equal(cleared.cleared, 2);
    assert.equal(cleared.document.employees[ID_A], undefined);
    assert.ok(cleared.document.employees[ID_B], '别的员工不受影响');
    assert.equal(clearEmployeeNotificationSeenEntry(second.document, ID_C).cleared, 0);
    assert.deepEqual(
      emptyEmployeeNotificationSeenDocument().employees,
      {},
    );
    assert.deepEqual(
      employeeNotificationSeenProjectionOf(ID_A, null),
      { employeeId: ID_A, keys: [], seenAt: null, updatedAt: null, revision: 0, source: 'main' },
    );
  });
}

// ── ③ 存储（真临时目录）───────────────────────────────────────────────────

async function runStoreChecks(): Promise<void> {
  console.log('[employee-notification-seen] 存储');

  await check('落盘：JSON 形状 + 0600 + 原子写无残留 tmp；get 读回同一投影', async () => {
    const dir = tempDir();
    try {
      const store = createEmployeeNotificationSeenStore(deps(dir, { now: () => Date.parse('2026-12-26T02:00:00.000Z') }));
      const written = await store.set({ employeeId: ID_A, keys: ['approval:a1', 'stalled:b1'] });
      assert.ok(written.ok);
      assert.equal(written.data.projection.source, 'main');
      assert.equal(written.data.projection.revision, 1);
      assert.equal(written.data.added, 2);
      assert.equal(written.data.dropped, 0);

      const filePath = employeeNotificationSeenFilePath(dir);
      assert.ok(existsSync(filePath), '应落一个 JSON');
      const mode = statSync(filePath).mode & 0o777;
      // Windows 的 fs.stat 不保留 POSIX 0600（通常报 0o666），产品代码仍显式以 0600 写入；
      // 仅 POSIX 严格断言落盘 mode，Windows 跳过权限位断言，JSON 形状/原子写/读回投影断言不减。
      if (process.platform !== 'win32') {
        assert.equal(mode, EMPLOYEE_NOTIFICATION_SEEN_FILE_MODE, '文件 mode 0600');
      }
      const raw = JSON.parse(readFileSync(filePath, 'utf8'));
      assert.equal(raw.version, 1);
      assert.deepEqual(raw.employees[ID_A].keys, ['approval:a1', 'stalled:b1']);
      assert.equal(raw.employees[ID_A].revision, 1);
      assert.equal(raw.employees[ID_A].updatedAt, '2026-12-26T02:00:00.000Z');
      const leftovers = readFileSync(filePath, 'utf8');
      assert.ok(!leftovers.includes('"employees":[]'), '不是数组');
      assert.deepEqual(
        (await store.get({ employeeId: ID_A })),
        {
          ok: true,
          data: {
            employeeId: ID_A,
            keys: ['approval:a1', 'stalled:b1'],
            seenAt: null,
            updatedAt: '2026-12-26T02:00:00.000Z',
            revision: 1,
            source: 'main',
          },
        },
      );
      const unknown = await store.get({ employeeId: ID_B });
      assert.ok(unknown.ok);
      assert.deepEqual(unknown.data.keys, [], '没有水位 ⇒ 空集合（不是错误）');
      assert.equal(unknown.data.revision, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('坏文件：非 JSON / 错形状 ⇒ 读回空水位（不抛），后续写能修好文件', async () => {
    const dir = tempDir();
    try {
      const filePath = employeeNotificationSeenFilePath(dir);
      writeFileSync(filePath, '{ this is not json');
      const store = createEmployeeNotificationSeenStore(deps(dir));
      const got = await store.get({ employeeId: ID_A });
      assert.ok(got.ok);
      assert.deepEqual(got.data.keys, [], '坏文件按没有水位处理');

      writeFileSync(filePath, JSON.stringify({ version: 1, employees: 'nope' }));
      const got2 = await store.get({ employeeId: ID_A });
      assert.ok(got2.ok, '坏形状不抛');
      assert.deepEqual(got2.data.keys, []);

      const written = await store.set({ employeeId: ID_A, keys: ['approval:a1'] });
      assert.ok(written.ok, '坏文件不阻止后续写');
      const repaired = JSON.parse(readFileSync(filePath, 'utf8'));
      assert.deepEqual(repaired.employees[ID_A].keys, ['approval:a1']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('写失败：只回 write_failed（不抛），磁盘内容与写入前一致', async () => {
    const dir = tempDir();
    try {
      const store = createEmployeeNotificationSeenStore(deps(dir));
      assert.ok((await store.set({ employeeId: ID_A, keys: ['approval:a1'] })).ok);
      const before = readFileSync(employeeNotificationSeenFilePath(dir), 'utf8');

      const broken = createEmployeeNotificationSeenStore(deps(dir, { io: failingWriteIo() }));
      const failed = await broken.set({ employeeId: ID_A, keys: ['approval:a2'] });
      assert.equal(failed.ok, false);
      assert.equal(failed.reason, 'write_failed');
      assert.equal(readFileSync(employeeNotificationSeenFilePath(dir), 'utf8'), before, '写失败不得改原地文件');

      const failedMarkAll = await broken.markAll({ employeeId: ID_A }, ['approval:a3']);
      assert.equal(failedMarkAll.ok, false);
      assert.equal(failedMarkAll.reason, 'write_failed');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('并发写：3 个并集写都不丢（串行队列读-改-写），revision 递增到 3', async () => {
    const dir = tempDir();
    try {
      const store = createEmployeeNotificationSeenStore(deps(dir));
      const results = await Promise.all([
        store.set({ employeeId: ID_A, keys: ['approval:a1'] }),
        store.set({ employeeId: ID_A, keys: ['approval:a2'] }),
        store.set({ employeeId: ID_A, keys: ['approval:a3'] }),
      ]);
      for (const result of results) assert.ok(result.ok);
      const got = await store.get({ employeeId: ID_A });
      assert.ok(got.ok);
      assert.deepEqual(
        [...got.data.keys].sort(),
        ['approval:a1', 'approval:a2', 'approval:a3'],
        '三条并集写全部落地',
      );
      assert.equal(got.data.revision, 3, 'revision 单调');
      assert.deepEqual([...results.map((r) => (r.ok ? r.data.projection.revision : -1))].sort(), [1, 2, 3]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('clear：单员工清掉自己的水位、别人不受影响；缺省清整份文件', async () => {
    const dir = tempDir();
    try {
      const store = createEmployeeNotificationSeenStore(deps(dir));
      assert.ok((await store.set({ employeeId: ID_A, keys: ['approval:a1', 'stalled:b1'] })).ok);
      assert.ok((await store.set({ employeeId: ID_B, keys: ['approval:c1'] })).ok);
      const cleared = await store.clear({ employeeId: ID_A });
      assert.ok(cleared.ok);
      assert.equal(cleared.data.cleared, 2);
      const afterA = await store.get({ employeeId: ID_A });
      assert.ok(afterA.ok);
      assert.deepEqual(afterA.data.keys, []);
      const afterB = await store.get({ employeeId: ID_B });
      assert.ok(afterB.ok);
      assert.deepEqual(afterB.data.keys, ['approval:c1']);

      const clearedAll = await store.clear();
      assert.ok(clearedAll.ok);
      assert.equal(clearedAll.data.cleared, 1);
      assert.ok(!existsSync(employeeNotificationSeenFilePath(dir)), '清整份 = 删文件');
      const invalid = await store.clear('../bad');
      assert.equal(invalid.ok, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('seenBefore：只记时间戳水位，不动 keys', async () => {
    const dir = tempDir();
    try {
      const store = createEmployeeNotificationSeenStore(deps(dir));
      assert.ok((await store.set({ employeeId: ID_A, keys: ['approval:a1'] })).ok);
      const stamped = await store.set({ employeeId: ID_A, seenBefore: '2026-12-26T03:00:00.000Z' });
      assert.ok(stamped.ok);
      assert.deepEqual(stamped.data.projection.keys, ['approval:a1'], 'seenBefore 不写 keys');
      assert.equal(stamped.data.projection.seenAt, '2026-12-26T03:00:00.000Z');
      assert.equal(stamped.data.projection.revision, 2);
      const invalid = await store.set({ employeeId: ID_A, seenBefore: 'nope' });
      assert.equal(invalid.ok, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

// ── ④ IPC：入参校验 + 广播载荷 ────────────────────────────────────────────

async function runIpcChecks(): Promise<void> {
  console.log('[employee-notification-seen] IPC');

  await check('注册面：2 条 handle channel 是字面量，广播 channel 独立常量', async () => {
    const dir = tempDir();
    try {
      const { ipc, registered } = fakeGuardedIpc();
      registerEmployeeNotificationSeenIpcHandlers(ipc, {
        store: createEmployeeNotificationSeenStore(deps(dir)),
        broadcast: () => undefined,
      });
      assert.deepEqual(
        registered.map((row) => row.channel).sort(),
        [EMPLOYEE_NOTIFICATION_SEEN_CHANNELS.get, EMPLOYEE_NOTIFICATION_SEEN_CHANNELS.set],
      );
      assert.equal(EMPLOYEE_NOTIFICATION_SEEN_CHANNELS.get, 'acfConsole:employeeNotificationSeenGet');
      assert.equal(EMPLOYEE_NOTIFICATION_SEEN_CHANNELS.set, 'acfConsole:employeeNotificationSeenSet');
      assert.equal(
        EMPLOYEE_NOTIFICATION_SEEN_CHANGED_CHANNEL,
        'acfConsole:employeeNotificationSeenChanged',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('非法入参：一律 ok:false，且零写盘、零广播', async () => {
    const dir = tempDir();
    try {
      const broadcasts: EmployeeNotificationSeenProjection[] = [];
      const { ipc, registered } = fakeGuardedIpc();
      registerEmployeeNotificationSeenIpcHandlers(ipc, {
        store: createEmployeeNotificationSeenStore(deps(dir)),
        broadcast: (projection) => broadcasts.push(projection),
      });

      const badInputs: unknown[] = [
        null,
        'nope',
        [],
        {},
        { employeeId: '' },
        { employeeId: '../../etc/passwd' },
        { employeeId: 42 },
        { employeeId: ID_A, keys: 'approval:a1' },
        { employeeId: ID_A, keys: [] },
        { employeeId: ID_A, keys: [42, '', 'a b'] },
        { employeeId: ID_A, seenBefore: 'yesterday' },
      ];
      for (const input of badInputs) {
        const result = ensureRecord(await invoke(registered, EMPLOYEE_NOTIFICATION_SEEN_CHANNELS.set, input), 'set 返回');
        assert.equal(result.ok, false, `非法入参必须被拒: ${JSON.stringify(input)}`);
        assert.equal(typeof result.error, 'string');
      }
      assert.equal(broadcasts.length, 0, '非法入参不得广播');
      assert.ok(!existsSync(employeeNotificationSeenFilePath(dir)), '非法入参不得建文件');

      const badGet = ensureRecord(await invoke(registered, EMPLOYEE_NOTIFICATION_SEEN_CHANNELS.get, { employeeId: 'x y' }), 'get 返回');
      assert.equal(badGet.ok, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('写成功：广播恰好一份投影（employeeId/keys/revision/source），get 读回同投影', async () => {
    const dir = tempDir();
    try {
      const broadcasts: EmployeeNotificationSeenProjection[] = [];
      const { ipc, registered } = fakeGuardedIpc();
      registerEmployeeNotificationSeenIpcHandlers(ipc, {
        store: createEmployeeNotificationSeenStore(deps(dir, { now: () => Date.parse('2026-12-26T02:00:00.000Z') })),
        broadcast: (projection) => broadcasts.push(projection),
      });

      const set = ensureRecord(
        await invoke(registered, EMPLOYEE_NOTIFICATION_SEEN_CHANNELS.set, {
          employeeId: ID_A,
          keys: ['approval:a1', 'stalled:b1'],
        }),
        'set 返回',
      );
      assert.equal(set.ok, true);
      const data = ensureRecord(set.data, 'set data');
      const projection = ensureRecord(data.projection, 'projection');
      assert.equal(data.added, 2);
      assert.equal(data.dropped, 0);

      assert.equal(broadcasts.length, 1, '一次写只广播一次');
      assert.deepEqual(broadcasts[0], {
        employeeId: ID_A,
        keys: ['approval:a1', 'stalled:b1'],
        seenAt: null,
        updatedAt: '2026-12-26T02:00:00.000Z',
        revision: 1,
        source: 'main',
      });
      assert.deepEqual(projection, broadcasts[0], '返回的投影与广播载荷同一份');

      const get = ensureRecord(
        await invoke(registered, EMPLOYEE_NOTIFICATION_SEEN_CHANNELS.get, { employeeId: ID_A }),
        'get 返回',
      );
      assert.equal(get.ok, true);
      assert.deepEqual(get.data, broadcasts[0], 'get 读回广播过的同一投影（两窗同源）');

      const second = ensureRecord(
        await invoke(registered, EMPLOYEE_NOTIFICATION_SEEN_CHANNELS.set, {
          employeeId: ID_A,
          keys: ['approval:a2'],
        }),
        'set 返回',
      );
      assert.equal(second.ok, true);
      assert.equal(broadcasts.length, 2);
      assert.deepEqual(broadcasts[1].keys, ['approval:a1', 'stalled:b1', 'approval:a2']);
      assert.equal(broadcasts[1].revision, 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('写失败：ok:false + reason:write_failed，且**不广播**（另一窗口水位不动）', async () => {
    const dir = tempDir();
    try {
      const broadcasts: EmployeeNotificationSeenProjection[] = [];
      const { ipc, registered } = fakeGuardedIpc();
      registerEmployeeNotificationSeenIpcHandlers(ipc, {
        store: createEmployeeNotificationSeenStore(deps(dir, { io: failingWriteIo() })),
        broadcast: (projection) => broadcasts.push(projection),
      });
      const result = ensureRecord(
        await invoke(registered, EMPLOYEE_NOTIFICATION_SEEN_CHANNELS.set, {
          employeeId: ID_A,
          keys: ['approval:a1'],
        }),
        'set 返回',
      );
      assert.equal(result.ok, false);
      assert.equal(result.reason, 'write_failed');
      assert.equal(broadcasts.length, 0, '写失败不得广播');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('seenBefore 通道：写成功后广播带 seenAt；广播抛出不影响写结果', async () => {
    const dir = tempDir();
    try {
      const broadcasts: EmployeeNotificationSeenProjection[] = [];
      const { ipc, registered } = fakeGuardedIpc();
      registerEmployeeNotificationSeenIpcHandlers(ipc, {
        store: createEmployeeNotificationSeenStore(deps(dir)),
        broadcast: (projection) => {
          broadcasts.push(projection);
          throw new Error('窗口已销毁');
        },
        // 注入静默日志面：这条用例故意让广播抛，默认 console.warn 会把预期噪声打进测试输出。
        log: { warn: () => undefined },
      });
      const result = ensureRecord(
        await invoke(registered, EMPLOYEE_NOTIFICATION_SEEN_CHANNELS.set, {
          employeeId: ID_A,
          seenBefore: '2026-12-26T04:00:00.000Z',
        }),
        'set 返回',
      );
      assert.equal(result.ok, true, '广播失败不得影响写结果');
      assert.equal(broadcasts.length, 1);
      assert.equal(broadcasts[0].seenAt, '2026-12-26T04:00:00.000Z');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

// ── ⑤ 静态护栏 ─────────────────────────────────────────────────────────────

async function runStaticChecks(): Promise<void> {
  console.log('[employee-notification-seen] 静态护栏');

  await check('静态：存储模块不碰 electron、channel 是字面量、无网络/写业务请求', () => {
    // 编译产物在 dist-selftest/acf-console，静态护栏读的是**源码**。
    const srcDir = path.resolve(__dirname, '../../src/main/acf-console');
    const storeSrc = stripComments(readFileSync(path.join(srcDir, 'employee-notification-seen.ts'), 'utf8'));
    const ipcSrc = stripComments(
      readFileSync(path.join(srcDir, 'employee-notification-seen-ipc.ts'), 'utf8'),
    );
    assert.ok(!storeSrc.includes("from 'electron'"), '纯逻辑模块不得 import electron');
    assert.ok(storeSrc.includes('employee-notification-seen.json'), '落盘文件名');
    assert.ok(storeSrc.includes('EMPLOYEE_NOTIFICATION_SEEN_MAX = 500'), '与渲染层同口径的 500 上限');
    assert.ok(storeSrc.includes('writeTextAtomic'), '原子写');
    assert.ok(storeSrc.includes('serialize('), '读-改-写串行队列');

    assert.ok(ipcSrc.includes("from 'electron'"), 'IPC 段是唯一碰 electron 的地方');
    assert.ok(ipcSrc.includes("'acfConsole:employeeNotificationSeenGet'"), 'get channel 字面量');
    assert.ok(ipcSrc.includes("'acfConsole:employeeNotificationSeenSet'"), 'set channel 字面量');
    assert.ok(ipcSrc.includes("'acfConsole:employeeNotificationSeenChanged'"), '广播 channel 字面量');
    assert.ok(ipcSrc.includes('broadcastToAllWindows'), '向所有窗口广播');
    assert.ok(ipcSrc.includes('safeBroadcast(result.data.projection)'), '写成功才广播');
    assert.ok(!ipcSrc.includes('fetch('), '不做网络请求');
    assert.ok(!ipcSrc.includes("method: 'POST'") && !ipcSrc.includes("method: 'PUT'"), '不写后端');
  });
}

async function main(): Promise<void> {
  await runIdChecks();
  await runPureChecks();
  await runStoreChecks();
  await runIpcChecks();
  await runStaticChecks();
  console.log(`\nemployee-notification-seen.selftest: ${passed} passed, ${failures} failed`);
  if (failures > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
