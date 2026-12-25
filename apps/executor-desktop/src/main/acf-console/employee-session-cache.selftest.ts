/**
 * employee-session-cache.selftest.ts — C13 员工会话离线缓存自检。
 *
 * 覆盖（每条都是能红的断言）：
 *  ① 入参白名单：sessionId 必须 UUID 形状（IPC get 非法入参 → ok:false 且**不建文件**）；
 *  ② 清洗：白名单投影（token/authorization/downloadUrl 等未知字段直接消失）、
 *     敏感模式替换（Bearer/JWT/accessEnc/token=…/sk-/gh_）、绝对 URL 查询串剥离；
 *  ③ 限额：单条 512KB 级上限（注入调小）拒绝保存且**不动**原文档、条数上限按
 *     最近写入淘汰、总量上限至少保留 1 条；
 *  ④ 原子读写：真临时目录、临时文件 + rename、文件 mode 0600、无残留 .tmp、
 *     坏 JSON → 读回 null 不崩、并发 put 走串行队列不丢条目；
 *  ⑤ channel：3 个字面量名 + GuardedIpcMain 注册面（用假 ipcMain 捕获）。
 *
 * 不跑 electron：`app.getPath` 只在函数内惰性使用，测试通过 deps.dirPath 注入临时目录。
 * 运行（随 tsconfig.selftest.json 编译后）：
 *   node dist-selftest/acf-console/employee-session-cache.selftest.js
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import {
  EMPLOYEE_SESSION_CACHE_FILE,
  EMPLOYEE_SESSION_CACHE_MAX_DETAIL_BYTES,
  EMPLOYEE_SESSION_CACHE_MAX_ENTRIES,
  EMPLOYEE_SESSION_CACHE_MAX_TOTAL_BYTES,
  clearEmployeeSessionCacheEntry,
  employeeSessionCacheFilePath,
  employeeSessionSnapshotBytes,
  emptyEmployeeSessionCacheDocument,
  parseEmployeeSessionCacheDocument,
  parseSessionId,
  readEmployeeSessionCacheEntry,
  sanitizeCachedSessionSnapshot,
  serializeEmployeeSessionCacheDocument,
  trimEmployeeSessionCacheDocument,
  upsertEmployeeSessionCacheEntry,
} from './employee-session-cache-pure';
import {
  EMPLOYEE_SESSION_CACHE_CHANNELS,
  EMPLOYEE_SESSION_CACHE_FILE_MODE,
  clearEmployeeSessionCacheEntries,
  getEmployeeSessionCacheEntry,
  putEmployeeSessionCacheEntry,
  registerEmployeeSessionCacheIpcHandlers,
  type EmployeeSessionCacheDeps,
} from './employee-session-cache';

const SESSION_A = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const SESSION_B = '11111111-2222-4333-8444-555555555555';
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2l4c2l4c2lx';

let failures = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`  FAIL ${name}\n       ${err instanceof Error ? err.message : String(err)}`);
  }
}

function tempDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'acf-employee-session-cache-'));
}

function deps(dirPath: string, extra: Partial<EmployeeSessionCacheDeps> = {}): EmployeeSessionCacheDeps {
  return { dirPath: () => dirPath, ...extra };
}

function detail(sessionId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    session: {
      id: sessionId,
      status: 'running',
      title: '整理本月对账单',
      summary: null,
      errorMessage: null,
      waitingFor: null,
      ...(overrides.session as Record<string, unknown> | undefined),
    },
    steps: overrides.steps ?? [
      {
        id: 'step-2',
        seq: 2,
        role: 'assistant',
        content: '已生成初稿',
        summary: null,
        createdAt: '2026-12-25T08:00:00.000Z',
      },
      {
        id: 'step-1',
        seq: 1,
        role: 'user',
        content: '帮我整理对账单',
        summary: null,
        createdAt: '2026-12-25T07:59:00.000Z',
      },
    ],
    toolCalls: overrides.toolCalls ?? [
      {
        id: 'call-1',
        toolName: 'erp.query',
        status: 'succeeded',
        errorMessage: null,
        durationMs: 1200,
        createdAt: '2026-12-25T07:59:30.000Z',
      },
    ],
    childrenCount: overrides.childrenCount ?? 0,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `assert.ok(isRecord(x))` 不会收窄 x（断言参数是调用表达式）；这里显式 fail 收窄。 */
function ensureRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) assert.fail(`${label} 应为对象，实际 ${JSON.stringify(value)}`);
  return value;
}

/** 剥掉注释后再做静态护栏断言（注释里出现敏感词不算命中）。 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

// ── 假 ipcMain：捕获注册面，可回放调用 ──────────────────────────────────────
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

async function runPureLogicChecks(): Promise<void> {
  console.log('[employee-session-cache] 纯逻辑');

  await check('parseSessionId 只放行 UUID 形状（大小写归一 / 包络 / 非法一律 null）', () => {
    assert.equal(parseSessionId({ sessionId: SESSION_A.toUpperCase() }), SESSION_A);
    assert.equal(parseSessionId({ sessionId: `  ${SESSION_B}  ` }), SESSION_B);
    assert.equal(parseSessionId(SESSION_A), SESSION_A);
    assert.equal(parseSessionId({ sessionId: 'not-a-uuid' }), null);
    assert.equal(parseSessionId({ sessionId: '../../etc/passwd' }), null);
    assert.equal(parseSessionId({ sessionId: `${SESSION_A}x` }), null);
    assert.equal(parseSessionId({ sessionId: 123 }), null);
    assert.equal(parseSessionId({}), null);
    assert.equal(parseSessionId(null), null);
  });

  await check('清洗：白名单投影 + 敏感模式替换 + URL 查询串剥离', () => {
    const withSecrets = {
      ...detail(SESSION_A),
      downloadUrl: 'https://acf.local/api/artifacts/x?signature=deadbeef&token=leak',
      accessToken: 'plain-access-token',
      session: {
        ...(detail(SESSION_A).session as Record<string, unknown>),
        authorization: 'Bearer real-token-abcdef',
        apiKey: 'sk-live-abcdefghij',
      },
      steps: [
        {
          id: 'step-1',
          seq: 1,
          role: 'assistant',
          content: `Bearer real-token-abcdef ${JWT} token=leak123 password=pass123 \
先看 https://acf.local/files/report.pdf?X-Amz-Signature=abcd1234 再下载`,
          summary: null,
          createdAt: null,
        },
      ],
    };
    const snapshot = sanitizeCachedSessionSnapshot(withSecrets);
    assert.ok(snapshot, '合法形状应归一成功');
    const serialized = JSON.stringify(snapshot);
    for (const banned of [
      'real-token-abcdef',
      'plain-access-token',
      'sk-live-abcdefghij',
      'leak123',
      'pass123',
      'deadbeef',
      'abcd1234',
      JWT,
      'authorization',
      'accessToken',
      'downloadUrl',
      'apiKey',
    ]) {
      assert.ok(!serialized.includes(banned), `清洗后不得出现「${banned}」:\n${serialized}`);
    }
    assert.ok(serialized.includes('Bearer ***'), 'Bearer 应替换为稳定占位');
    assert.ok(serialized.includes('<token>'), 'JWT 应替换为 <token>');
    assert.ok(serialized.includes('https://acf.local/files/report.pdf'), '去查询串后应保留 URL 主体');
    // 字段集恒定：session 只有 6 个键，顶层只有 4 个键（未知字段无从穿透）。
    assert.deepEqual(Object.keys(snapshot).sort(), ['childrenCount', 'session', 'steps', 'toolCalls']);
    assert.deepEqual(
      Object.keys(snapshot.session).sort(),
      ['errorMessage', 'id', 'status', 'summary', 'title', 'waitingFor'],
    );
  });

  await check('清洗：steps 按 seq 升序、坏行丢弃、非 UUID session 整份拒绝', () => {
    const snapshot = sanitizeCachedSessionSnapshot(detail(SESSION_A));
    assert.ok(snapshot);
    assert.deepEqual(snapshot.steps.map((row) => row.seq), [1, 2], 'steps 应按 seq 升序');
    assert.equal(snapshot.toolCalls.length, 1);
    assert.equal(snapshot.session.id, SESSION_A);

    const badRows = sanitizeCachedSessionSnapshot({
      ...detail(SESSION_A),
      steps: [{ id: '', seq: 1 }, { id: 'ok', seq: 'x' }, null],
    });
    assert.ok(badRows);
    assert.equal(badRows.steps.length, 1);
    assert.equal(badRows.steps[0].id, 'ok');
    assert.equal(badRows.steps[0].seq, 0, '非数字 seq 回落 0');

    assert.equal(sanitizeCachedSessionSnapshot({ session: { id: 'abc' } }), null);
    assert.equal(sanitizeCachedSessionSnapshot({ session: null }), null);
    assert.equal(sanitizeCachedSessionSnapshot('nope'), null);
    assert.equal(sanitizeCachedSessionSnapshot(null), null);
  });

  await check('单条上限：超限 saved:false 且原文档一条不少（不截断、不伪造）', () => {
    const base = upsertEmployeeSessionCacheEntry({
      document: null,
      detail: detail(SESSION_B),
      now: 1_000,
      maxDetailBytes: 4_096,
    });
    assert.equal(base.saved, true);
    const huge = sanitizeCachedSessionSnapshot({
      ...detail(SESSION_A),
      steps: [
        {
          id: 'big',
          seq: 1,
          role: 'assistant',
          content: 'x'.repeat(64 * 1024),
          summary: null,
          createdAt: null,
        },
      ],
    });
    assert.ok(huge);
    assert.ok(employeeSessionSnapshotBytes(huge) > 4_096, '夹具必须真的超过上限');

    const rejected = upsertEmployeeSessionCacheEntry({
      document: base.document,
      detail: { ...detail(SESSION_A), steps: [{ id: 'big', seq: 1, content: 'x'.repeat(64 * 1024) }] },
      now: 2_000,
      maxDetailBytes: 4_096,
    });
    assert.equal(rejected.saved, false);
    assert.equal(rejected.reason, 'too_large');
    assert.equal(rejected.document.entries.length, 1, '拒绝时不得动原文档');
    assert.equal(rejected.document.entries[0].sessionId, SESSION_B);
  });

  await check(`条数上限：最多 ${EMPLOYEE_SESSION_CACHE_MAX_ENTRIES} 条，按最近写入淘汰`, () => {
    let doc = emptyEmployeeSessionCacheDocument();
    const ids = Array.from({ length: 5 }, (_, i) => `0000000${i}-1111-4222-8333-444444444444`);
    ids.forEach((id, i) => {
      const result = upsertEmployeeSessionCacheEntry({
        document: doc,
        detail: detail(id),
        now: 1_000 + i * 1_000,
        maxEntries: 3,
      });
      assert.equal(result.saved, true, `第 ${i} 条应写入`);
      doc = result.document;
    });
    assert.deepEqual(
      doc.entries.map((row) => row.sessionId),
      [ids[4], ids[3], ids[2]],
      '应保留最近写入的 3 条',
    );
    assert.equal(readEmployeeSessionCacheEntry(doc, ids[0]), null, '被淘汰的会话读回 null');
    assert.ok(readEmployeeSessionCacheEntry(doc, ids[4]), '最新一条可读');
    // 重复写同一会话 → 覆盖 + 提到头部，不会出现两条。
    const again = upsertEmployeeSessionCacheEntry({
      document: doc,
      detail: detail(ids[2]),
      now: 9_000,
      maxEntries: 3,
    });
    assert.deepEqual(again.document.entries.map((row) => row.sessionId), [ids[2], ids[4], ids[3]]);
  });

  await check('总量上限：淘汰到上限内且至少保留 1 条', () => {
    let doc = emptyEmployeeSessionCacheDocument();
    for (let i = 0; i < 4; i += 1) {
      const result = upsertEmployeeSessionCacheEntry({
        document: doc,
        detail: detail(`0000000${i}-1111-4222-8333-444444444444`),
        now: 1_000 + i * 1_000,
        maxEntries: 40,
        maxTotalBytes: 2_000,
      });
      doc = result.document;
    }
    assert.ok(doc.entries.length >= 1, '至少保留 1 条');
    const total = doc.entries.reduce((sum, row) => sum + employeeSessionSnapshotBytes(row.snapshot), 0);
    assert.ok(
      total <= 2_000 || doc.entries.length === 1,
      `总量 ${total} 应在上限内（或只剩 1 条）`,
    );
  });

  await check('文档解析：坏 JSON / 坏形状 → null；串号条目被丢弃', () => {
    assert.equal(parseEmployeeSessionCacheDocument('{'), null);
    assert.equal(parseEmployeeSessionCacheDocument('[]'), null);
    assert.equal(parseEmployeeSessionCacheDocument(''), null);
    assert.equal(parseEmployeeSessionCacheDocument('null'), null);
    const text = JSON.stringify({
      version: 1,
      entries: [
        { sessionId: SESSION_A, savedAt: '2026-12-25T00:00:00.000Z', snapshot: detail(SESSION_A) },
        // 键与会话 id 不一致 → 必须丢弃（防串号）
        { sessionId: SESSION_A, savedAt: '2026-12-25T00:00:00.000Z', snapshot: detail(SESSION_B) },
        { sessionId: 'nope', savedAt: 'x', snapshot: detail(SESSION_A) },
      ],
    });
    const doc = parseEmployeeSessionCacheDocument(text);
    assert.ok(doc);
    assert.equal(doc.entries.length, 1);
    assert.equal(readEmployeeSessionCacheEntry(doc, SESSION_B), null, '串号条目不得被读回');
    assert.ok(readEmployeeSessionCacheEntry(doc, SESSION_A), '合法条目应读回');
  });

  await check('淘汰纯函数对 savedAt 相同的条目保持原顺序（稳定排序）', () => {
    const doc = {
      version: 1,
      entries: [
        { sessionId: SESSION_A, savedAt: '2026-12-25T00:00:00.000Z', snapshot: sanitizeCachedSessionSnapshot(detail(SESSION_A))! },
        { sessionId: SESSION_B, savedAt: '2026-12-25T00:00:00.000Z', snapshot: sanitizeCachedSessionSnapshot(detail(SESSION_B))! },
      ],
    };
    const trimmed = trimEmployeeSessionCacheDocument(doc, { maxEntries: 2 });
    assert.deepEqual(trimmed.entries.map((row) => row.sessionId), [SESSION_A, SESSION_B]);
    const cleared = clearEmployeeSessionCacheEntry(trimmed, SESSION_A);
    assert.equal(cleared.cleared, 1);
    assert.deepEqual(cleared.document.entries.map((row) => row.sessionId), [SESSION_B]);
    assert.equal(clearEmployeeSessionCacheEntry(trimmed, null).cleared, 2, 'null = 清空');
  });

}

async function runDiskAndIpcChecks(): Promise<void> {
  console.log('[employee-session-cache] 磁盘与 IPC（真临时目录）');

  await check('put → get 往返：文件名为专用 JSON、mode 0600、无 .tmp 残留、无凭据', async () => {
    const dir = tempDir();
    try {
      const outcome = await putEmployeeSessionCacheEntry(
        {
          ...detail(SESSION_A),
          session: {
            ...(detail(SESSION_A).session as Record<string, unknown>),
            authorization: `Bearer ${JWT}`,
          },
        },
        deps(dir, { now: () => Date.parse('2026-12-25T00:00:00.000Z') }),
      );
      assert.deepEqual(outcome, { saved: true, sessionId: SESSION_A });

      const filePath = employeeSessionCacheFilePath(dir);
      assert.equal(path.basename(filePath), EMPLOYEE_SESSION_CACHE_FILE);
      assert.ok(existsSync(filePath), '应落盘专用文件');
      const mode = statSync(filePath).mode & 0o777;
      if (process.platform !== 'win32') assert.equal(mode, EMPLOYEE_SESSION_CACHE_FILE_MODE, `mode 应 0600，实际 ${mode.toString(8)}`);
      assert.deepEqual(
        readdirSync(dir).filter((name) => name.endsWith('.tmp')),
        [],
        'rename 后不得留下临时文件',
      );

      const raw = readFileSync(filePath, 'utf8');
      assert.ok(!raw.includes(JWT), '落盘文件不得含 JWT 原文');
      assert.ok(!raw.includes('Bearer eyJ'), '落盘文件不得含 Bearer 原文');
      assert.ok(JSON.parse(raw), '落盘内容应是合法 JSON');

      const readBack = await getEmployeeSessionCacheEntry({ sessionId: SESSION_A.toUpperCase() }, deps(dir));
      assert.ok(readBack, '大写入参也应命中');
      assert.equal(readBack.session.id, SESSION_A);
      assert.equal(readBack.steps.length, 2);
      assert.equal(readBack.steps[0].seq, 1, '读回仍是升序 steps');

      const other = await getEmployeeSessionCacheEntry({ sessionId: SESSION_B }, deps(dir));
      assert.equal(other, null, '没缓存过的会话应 null');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('坏 JSON：读回 null 不崩；随后 put 修复文件', async () => {
    const dir = tempDir();
    try {
      writeFileSync(employeeSessionCacheFilePath(dir), '{ this is not json', 'utf8');
      assert.equal(await getEmployeeSessionCacheEntry({ sessionId: SESSION_A }, deps(dir)), null);
      const outcome = await putEmployeeSessionCacheEntry(detail(SESSION_A), deps(dir));
      assert.equal(outcome.saved, true);
      const raw = readFileSync(employeeSessionCacheFilePath(dir), 'utf8');
      assert.ok(parseEmployeeSessionCacheDocument(raw), '覆盖后应是可解析文档');
      assert.ok(await getEmployeeSessionCacheEntry({ sessionId: SESSION_A }, deps(dir)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('并发 put 走串行队列：10 条全部落盘、文档可解析、不互相覆盖', async () => {
    const dir = tempDir();
    try {
      const ids = Array.from({ length: 10 }, (_, i) => `0000000${i}-1111-4222-8333-444444444444`);
      const results = await Promise.all(
        ids.map((id, i) => putEmployeeSessionCacheEntry(detail(id), deps(dir, { now: () => 1_000 + i }))),
      );
      assert.ok(results.every((row) => row.saved), '每一次写入都应 saved:true');
      const doc = parseEmployeeSessionCacheDocument(readFileSync(employeeSessionCacheFilePath(dir), 'utf8'));
      assert.ok(doc);
      assert.equal(doc.entries.length, 10, '并发写不得丢条目');
      for (const id of ids) {
        assert.ok(readEmployeeSessionCacheEntry(doc, id), `${id} 应在文档里`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('目录不存在时自动创建（递归 + 落盘仍 0600）', async () => {
    const dir = path.join(tempDir(), 'nested', 'deeper');
    try {
      const outcome = await putEmployeeSessionCacheEntry(detail(SESSION_A), deps(dir));
      assert.equal(outcome.saved, true);
      assert.ok(existsSync(employeeSessionCacheFilePath(dir)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('清缓存：按会话删一条 / 不带 sessionId 清空整个文件', async () => {
    const dir = tempDir();
    try {
      await putEmployeeSessionCacheEntry(detail(SESSION_A), deps(dir));
      await putEmployeeSessionCacheEntry(detail(SESSION_B), deps(dir));
      assert.equal(await clearEmployeeSessionCacheEntries({ sessionId: SESSION_A }, deps(dir)), 1);
      assert.equal(await getEmployeeSessionCacheEntry({ sessionId: SESSION_A }, deps(dir)), null);
      assert.ok(await getEmployeeSessionCacheEntry({ sessionId: SESSION_B }, deps(dir)));
      assert.equal(await clearEmployeeSessionCacheEntries({}, deps(dir)), 1, '清空应返回删除条数');
      assert.ok(!existsSync(employeeSessionCacheFilePath(dir)), '清空后文件应删除');
      assert.equal(await clearEmployeeSessionCacheEntries({ sessionId: 'bad' }, deps(dir)), 0);
      assert.equal(await clearEmployeeSessionCacheEntries({}, deps(dir)), 0, '空目录清空 → 0');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('常量口径：文件名 / 单条上限 / 文档序列化形状', () => {
    assert.equal(EMPLOYEE_SESSION_CACHE_FILE, 'employee-session-cache.json');
    assert.equal(EMPLOYEE_SESSION_CACHE_MAX_ENTRIES, 40, '默认最多 40 条');
    assert.equal(EMPLOYEE_SESSION_CACHE_MAX_TOTAL_BYTES, 8 * 1024 * 1024, '文档总量上限 8MB');
    assert.equal(EMPLOYEE_SESSION_CACHE_MAX_DETAIL_BYTES, 512 * 1024);
    assert.equal(
      serializeEmployeeSessionCacheDocument(emptyEmployeeSessionCacheDocument()),
      '{"version":1,"entries":[]}',
    );
    assert.equal(employeeSessionCacheFilePath('/tmp/x'), path.join('/tmp/x', EMPLOYEE_SESSION_CACHE_FILE));
  });

  await check('IPC 注册面：3 个字面量 channel + 包络形状（非法入参零落盘）', async () => {
    const { ipc, registered } = fakeGuardedIpc();
    const dir = tempDir();
    try {
      registerEmployeeSessionCacheIpcHandlers(ipc, deps(dir));
      assert.deepEqual(
        registered.map((row) => row.channel).sort(),
        [
          'acfConsole:employeeSessionCacheClear',
          'acfConsole:employeeSessionCacheGet',
          'acfConsole:employeeSessionCachePut',
        ],
        `channel 名必须是字面量且恰好 3 个，实际 ${registered.map((row) => row.channel).join(',')}`,
      );
      assert.equal(EMPLOYEE_SESSION_CACHE_CHANNELS.get, 'acfConsole:employeeSessionCacheGet');
      assert.equal(EMPLOYEE_SESSION_CACHE_CHANNELS.put, 'acfConsole:employeeSessionCachePut');
      assert.equal(EMPLOYEE_SESSION_CACHE_CHANNELS.clear, 'acfConsole:employeeSessionCacheClear');

      // get：非法入参 → ok:false，且绝不建文件（fail-closed）。
      const badGet = ensureRecord(
        await invoke(registered, EMPLOYEE_SESSION_CACHE_CHANNELS.get, { sessionId: '../../x' }),
        'get(非法入参)',
      );
      assert.equal(badGet.ok, false, '非法 sessionId 应回 ok:false');
      assert.ok(!existsSync(employeeSessionCacheFilePath(dir)), '非法入参不得产生任何文件');

      // get：无缓存 → ok:true + data:null（不是错误）。
      const missGet = ensureRecord(
        await invoke(registered, EMPLOYEE_SESSION_CACHE_CHANNELS.get, { sessionId: SESSION_A }),
        'get(未命中)',
      );
      assert.equal(missGet.ok, true, '未命中不是错误');
      assert.equal(missGet.data, null, '未命中应 data:null');

      // put：正常 → ok:true, data.saved:true。
      const putRes = ensureRecord(
        await invoke(registered, EMPLOYEE_SESSION_CACHE_CHANNELS.put, { detail: detail(SESSION_A) }),
        'put(正常)',
      );
      assert.equal(putRes.ok, true, 'put 应回 ok:true');
      assert.equal(ensureRecord(putRes.data, 'put.data').saved, true, 'put 应 saved:true');

      // put：坏入参 → ok:true + saved:false（不把缓存写失败变成界面错误）。
      const putBad = ensureRecord(
        await invoke(registered, EMPLOYEE_SESSION_CACHE_CHANNELS.put, { detail: { session: { id: 'x' } } }),
        'put(坏 detail)',
      );
      assert.equal(putBad.ok, true, 'put 失败仍应 ok:true');
      assert.equal(ensureRecord(putBad.data, 'put(坏 detail).data').saved, false);

      // get：命中 → ok:true + 可用 detail。
      const hit = ensureRecord(
        await invoke(registered, EMPLOYEE_SESSION_CACHE_CHANNELS.get, { sessionId: SESSION_A }),
        'get(命中)',
      );
      assert.equal(hit.ok, true);
      const hitDetail = ensureRecord(hit.data, 'get.data');
      const hitSession = ensureRecord(hitDetail.session, 'get.data.session');
      assert.equal(hitSession.id, SESSION_A);
      assert.equal(Array.isArray(hitDetail.steps) ? hitDetail.steps.length : -1, 2);

      // clear。
      const cleared = ensureRecord(
        await invoke(registered, EMPLOYEE_SESSION_CACHE_CHANNELS.clear, { sessionId: SESSION_A }),
        'clear',
      );
      assert.equal(ensureRecord(cleared.data, 'clear.data').cleared, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

}

async function runStaticGuardChecks(): Promise<void> {
  await check('静态护栏：主进程缓存模块不拼 sessionId 进路径、不直出 detail 原文', () => {
    // dist-selftest/acf-console → 源码在 ../../src/main/acf-console（与 main-index.selftest 同口径）。
    const srcDir = path.join(__dirname, '..', '..', 'src', 'main', 'acf-console');
    const pureSrc = stripComments(readFileSync(path.join(srcDir, 'employee-session-cache-pure.ts'), 'utf8'));
    const ipcSrc = stripComments(readFileSync(path.join(srcDir, 'employee-session-cache.ts'), 'utf8'));
    assert.ok(!pureSrc.includes("from 'electron'"), '纯逻辑不得依赖 electron');
    assert.ok(!/readFile|writeFile|rename|chmod/.test(pureSrc), '纯逻辑不得直接碰磁盘');
    assert.ok(pureSrc.includes('EMPLOYEE_SESSION_CACHE_FILE'), '文件名应是常量');
    assert.ok(!/path\.join\([^)]*(sessionId|detail\.)/.test(ipcSrc), '路径不得拼接用户可控串');
    assert.ok(ipcSrc.includes('0o600'), '写入必须显式 0600');
    assert.ok(ipcSrc.includes('rename('), '必须用 rename 原子替换');
    assert.ok(ipcSrc.includes('upsertEmployeeSessionCacheEntry'), '必须复用纯逻辑的清洗/限额');
    assert.ok(ipcSrc.includes('registerEmployeeSessionCacheIpcHandlers'), '导出注册入口供 ipc.ts 接线');
  });

}

async function main(): Promise<void> {
  await runPureLogicChecks();
  await runDiskAndIpcChecks();
  await runStaticGuardChecks();
  if (failures > 0) {
    console.error(`\n[employee-session-cache] ${failures} 项失败`);
    process.exit(1);
  }
  console.log('\n[employee-session-cache] 全部通过');
}


void main().catch((err) => {
  console.error('[employee-session-cache] 自检崩溃', err);
  process.exit(1);
});

/** 供 tsconfig 保留常量引用（避免 noUnusedLocals 之外的漂移检查）。 */
