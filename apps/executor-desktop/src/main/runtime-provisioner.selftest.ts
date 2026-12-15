/**
 * runtime-provisioner.ts 的**真链路**自检（node:assert，无测试框架）。
 *
 * 纪律同 runtime-downloader.selftest.ts：listen(0) 随机端口、真 socket、真 fetch、
 * 真 fs、mkdtemp + finally 清理、server 必 close。**唯一替身在网络边界**之外的
 * 「谁把字节送上来」——但那也是真 HTTP server，不是 mock fetch。
 *
 * 覆盖的验收判据（docs/plan/desktop-package-slimming.md §5 第 2 条「按需下载三态」）：
 *   ① 成功：多文件清单 → 全部落盘 → status=ready + dir；进度单调、状态 downloading→ready
 *   ② **并发去重**：同一运行时 5 个并发 ensure → 每个文件只发 1 次 HTTP
 *   ③ 幂等复用：再 ensure 一次 → 不发新请求，reused=true
 *   ④ 既有文件损坏（与清单 sha256 不符）→ 重下并原子替换后 ready
 *   ⑤ 取消：中途 cancel → status=cancelled、retryable、无 .part 残留、既有可用文件不被破坏
 *   ⑥ 失败可见 + **冷却**：HTTP 500 → failed/network/retryable；auto 再 ensure 不发请求；
 *      manual retry 立即放行
 *   ⑦ 清单缺失 / 缺 sha256 / runtime 不符 → config 且**零网络请求**、不可重试
 *   ⑧ 校验不符（源内容与 sha256 不匹配）→ integrity、不可重试
 *   ⑨ readyDir() 只在 ready 时给目录（spawn env 的同步依据）
 *
 * Run via: npm run test:main
 */
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import {
  RUNTIME_PROVISION_PROGRESS_INTERVAL_MS,
  RUNTIME_PROVISION_RETRY_COOLDOWN_MS,
  RuntimeProvisioner,
  type RuntimeProvisionSnapshot,
} from './runtime-provisioner';

const WATCHDOG_MS = 60_000;
const watchdog = setTimeout(() => {
  console.error('runtime-provisioner.selftest: WATCHDOG TIMEOUT — a provision never settled');
  process.exit(1);
}, WATCHDOG_MS);
watchdog.unref?.();

const RUNTIME = 'playwright';
const REVISION = 'chromium_headless_shell-1255';
const FILE_A = 'chrome-headless-shell';
const FILE_B = 'headless_shell_resources.pak';
const BODY_A = Buffer.from('a'.repeat(4096));
const BODY_B = Buffer.from('b'.repeat(1024));
const SHA_A = createHash('sha256').update(BODY_A).digest('hex');
const SHA_B = createHash('sha256').update(BODY_B).digest('hex');

interface Stub {
  url: string;
  /** 每个路径被请求的次数（并发去重与冷却的直接证据）。 */
  hits: Map<string, number>;
  close: () => Promise<void>;
}

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

async function startStub(handler: Handler): Promise<Stub> {
  const hits = new Map<string, number>();
  const server = http.createServer((req, res) => {
    const key = (req.url ?? '/').split('?')[0];
    hits.set(key, (hits.get(key) ?? 0) + 1);
    handler(req, res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('no port');
  return {
    url: `http://127.0.0.1:${String(addr.port)}`,
    hits,
    close: () =>
      new Promise<void>((resolve) => {
        // stall 用例会挂着一个未完成的响应，必须强拆在飞连接。
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

function sendJson(res: http.ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(body);
}

/** 按路径给字节；stall=true 的路径只写一半并挂住（取消用例）。 */
function serveFiles(options: { stallPath?: string; failPath?: string } = {}): Handler {
  return (req, res) => {
    const key = (req.url ?? '/').split('?')[0];
    if (options.failPath && key === options.failPath) {
      sendJson(res, 500, '{"error":"boom"}');
      return;
    }
    if (options.stallPath && key === options.stallPath) {
      res.writeHead(200, { 'content-length': String(BODY_A.byteLength) });
      res.write(BODY_A.subarray(0, 128));
      return; // 不 end：模拟慢速/挂死连接
    }
    if (key === '/' + FILE_A) {
      res.writeHead(200, { 'content-length': String(BODY_A.byteLength) });
      res.end(BODY_A);
      return;
    }
    if (key === '/' + FILE_B) {
      res.writeHead(200, { 'content-length': String(BODY_B.byteLength) });
      res.end(BODY_B);
      return;
    }
    sendJson(res, 404, '{"error":"not found"}');
  };
}

interface Workspace {
  root: string;
  userData: string;
  manifestPath: string;
  cleanup: () => void;
}

function makeWorkspace(): Workspace {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-runtime-provision-'));
  const userData = path.join(root, 'userData');
  fs.mkdirSync(userData, { recursive: true });
  return {
    root,
    userData,
    manifestPath: path.join(root, 'runtime-manifest.json'),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function manifestBody(baseUrl: string, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    runtime: RUNTIME,
    revision: REVISION,
    files: [
      { name: FILE_A, url: baseUrl + '/' + FILE_A, sha256: SHA_A, sizeBytes: BODY_A.byteLength },
      { name: FILE_B, url: baseUrl + '/' + FILE_B, sha256: SHA_B, sizeBytes: BODY_B.byteLength },
    ],
    ...overrides,
  });
}

function makeProvisioner(
  ws: Workspace,
  extra: {
    snapshots?: RuntimeProvisionSnapshot[];
    now?: () => number;
    progressIntervalMs?: number;
    retryCooldownMs?: number;
  } = {},
): RuntimeProvisioner {
  const options: ConstructorParameters<typeof RuntimeProvisioner>[0] = {
    userDataDir: ws.userData,
    manifestPath: ws.manifestPath,
    // 免费跑：进度不节流（判据是「单调递增」，不是「多久一次」）。
    progressIntervalMs: extra.progressIntervalMs ?? 0,
    ...(extra.now ? { now: extra.now } : {}),
    ...(extra.retryCooldownMs !== undefined ? { retryCooldownMs: extra.retryCooldownMs } : {}),
    ...(extra.snapshots
      ? { onSnapshot: (snapshot: RuntimeProvisionSnapshot) => extra.snapshots!.push(snapshot) }
      : {}),
  };
  return new RuntimeProvisioner(options);
}

function targetDir(ws: Workspace): string {
  return path.join(ws.userData, 'runtime', RUNTIME, REVISION);
}

/** 临时文件残留扫描：任何 .part 都算失败面（downloader 的清理契约）。 */
function partFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => name.includes('.part'));
}

async function testHappyPath(): Promise<void> {
  const ws = makeWorkspace();
  const stub = await startStub(serveFiles());
  const snapshots: RuntimeProvisionSnapshot[] = [];
  try {
    fs.writeFileSync(ws.manifestPath, manifestBody(stub.url));
    const provisioner = makeProvisioner(ws, { snapshots });

    // ① 下载前 readyDir 必须是 null（spawn env 不得提前指向空目录）
    assert.strictEqual(provisioner.readyDir(RUNTIME), null);
    assert.strictEqual(provisioner.snapshot(RUNTIME).status, 'idle');

    const outcome = await provisioner.ensure(RUNTIME);
    assert.deepStrictEqual(
      outcome.ok ? { ok: true, files: outcome.files, reused: outcome.reused } : outcome,
      { ok: true, files: 2, reused: false },
      '首次 ensure 必须下载两个文件且非复用',
    );
    if (!outcome.ok) return;

    assert.strictEqual(outcome.dir, targetDir(ws));
    assert.ok(fs.existsSync(path.join(targetDir(ws), FILE_A)), 'file A 必须落盘');
    assert.ok(fs.existsSync(path.join(targetDir(ws), FILE_B)), 'file B 必须落盘');
    assert.strictEqual(
      fs.readFileSync(path.join(targetDir(ws), FILE_A)).byteLength,
      BODY_A.byteLength,
      '落盘字节必须与源一致',
    );

    // 状态机：downloading → ready；ready 后 readyDir 同步可用。
    const statuses = snapshots.map((s) => s.status);
    assert.ok(statuses.includes('downloading'), '必须观察到 downloading 快照');
    assert.strictEqual(statuses[statuses.length - 1], 'ready', '最后一条快照必须是 ready');
    assert.strictEqual(provisioner.readyDir(RUNTIME), targetDir(ws));

    const ready = provisioner.snapshot(RUNTIME);
    assert.strictEqual(ready.reason, null);
    assert.strictEqual(ready.dir, targetDir(ws));
    assert.strictEqual(ready.total, BODY_A.byteLength + BODY_B.byteLength, '总字节 = 清单合计');
    assert.strictEqual(ready.received, BODY_A.byteLength + BODY_B.byteLength);
    assert.strictEqual(ready.attempts, 1);

    // 进度单调不减，且不越过总量。
    const progresses = snapshots.filter((s) => s.status === 'downloading').map((s) => s.received);
    for (let i = 1; i < progresses.length; i += 1) {
      assert.ok(progresses[i] >= progresses[i - 1], `进度必须单调：${progresses[i - 1]} → ${progresses[i]}`);
    }
    for (const received of progresses) {
      assert.ok(received <= ready.total!, `进度不得超过总量：${received} > ${String(ready.total)}`);
    }

    // ② 幂等复用：不再发请求。
    const before = stub.hits.get('/' + FILE_A) ?? 0;
    const again = await provisioner.ensure(RUNTIME);
    assert.ok(again.ok, '二次 ensure 必须成功');
    if (again.ok) assert.strictEqual(again.reused, true, '已校验通过的文件必须按复用返回');
    assert.strictEqual(stub.hits.get('/' + FILE_A) ?? 0, before, '复用不得再发 HTTP 请求');

    console.log('  ok ① 成功 / 状态机 / 进度聚合 / ③ 幂等复用');
  } finally {
    await stub.close();
    ws.cleanup();
  }
}

async function testConcurrentDedup(): Promise<void> {
  const ws = makeWorkspace();
  const stub = await startStub(serveFiles());
  try {
    fs.writeFileSync(ws.manifestPath, manifestBody(stub.url));
    const provisioner = makeProvisioner(ws);

    // 并发 5 发：同一运行时同时只下一次。
    const outcomes = await Promise.all([
      provisioner.ensure(RUNTIME),
      provisioner.ensure(RUNTIME),
      provisioner.retry(RUNTIME),
      provisioner.ensure(RUNTIME),
      provisioner.ensure(RUNTIME),
    ]);
    for (const outcome of outcomes) assert.ok(outcome.ok, '并发触发必须全部拿到同一个成功结果');
    assert.strictEqual(stub.hits.get('/' + FILE_A), 1, '并发去重：file A 只能被下载一次');
    assert.strictEqual(stub.hits.get('/' + FILE_B), 1, '并发去重：file B 只能被下载一次');

    // 去重后 inflight 必须清空，否则「一次失败永久卡死」。
    assert.strictEqual(provisioner.isDownloading(RUNTIME), false, '落定后不得残留 in-flight 标记');
    console.log('  ok ② 并发去重（5 发 → 每文件 1 次请求）');
  } finally {
    await stub.close();
    ws.cleanup();
  }
}

async function testCorruptedExisting(): Promise<void> {
  const ws = makeWorkspace();
  const stub = await startStub(serveFiles());
  try {
    fs.writeFileSync(ws.manifestPath, manifestBody(stub.url));
    // 预置一个「看起来在、内容不对」的既有文件：必须重下并原子替换。
    fs.mkdirSync(targetDir(ws), { recursive: true });
    fs.writeFileSync(path.join(targetDir(ws), FILE_A), Buffer.from('corrupted'));
    const provisioner = makeProvisioner(ws);

    const outcome = await provisioner.ensure(RUNTIME);
    assert.ok(outcome.ok, '既有文件损坏时必须重下成功');
    assert.strictEqual(fs.readFileSync(path.join(targetDir(ws), FILE_A)).byteLength, BODY_A.byteLength);
    assert.ok((stub.hits.get('/' + FILE_A) ?? 0) >= 1, '损坏的既有文件必须触发重新下载');
    assert.deepStrictEqual(partFiles(targetDir(ws)), [], '不得残留 .part');
    console.log('  ok ④ 既有文件损坏 → 重下并原子替换');
  } finally {
    await stub.close();
    ws.cleanup();
  }
}

async function testCancel(): Promise<void> {
  const ws = makeWorkspace();
  const stub = await startStub(serveFiles({ stallPath: '/' + FILE_A }));
  try {
    fs.writeFileSync(ws.manifestPath, manifestBody(stub.url));
    const provisioner = makeProvisioner(ws);
    const pending = provisioner.ensure(RUNTIME);

    // 等它真的进了下载态再取消（避免取消落在「读清单」之前，测不到中断语义）。
    const deadline = Date.now() + 5_000;
    while (!provisioner.isDownloading(RUNTIME) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(provisioner.isDownloading(RUNTIME), '取消前必须处于下载态');
    assert.strictEqual(provisioner.cancel(RUNTIME), true, 'cancel 必须如实报告中断了一次下载');

    const outcome = await pending;
    assert.ok(!outcome.ok, '取消后不得报成功');
    if (!outcome.ok) {
      assert.strictEqual(outcome.reason, 'cancelled');
      assert.strictEqual(outcome.retryable, true, '用户取消是可重试的（不是故障）');
    }
    const snap = provisioner.snapshot(RUNTIME);
    assert.strictEqual(snap.status, 'cancelled');
    assert.strictEqual(provisioner.readyDir(RUNTIME), null);
    assert.deepStrictEqual(partFiles(targetDir(ws)), [], '取消后不得残留 .part');
    assert.strictEqual(provisioner.cancel(RUNTIME), false, '没有在飞任务时 cancel 返回 false');
    console.log('  ok ⑤ 取消（cancelled / 无残留 / 可重试）');
  } finally {
    await stub.close();
    ws.cleanup();
  }
}

async function testFailureCooldownAndManualRetry(): Promise<void> {
  const ws = makeWorkspace();
  let fail = true;
  const stub = await startStub((req, res) => {
    if (fail) {
      sendJson(res, 500, '{"error":"boom"}');
      return;
    }
    serveFiles()(req, res);
  });
  let clock = 1_000;
  try {
    fs.writeFileSync(ws.manifestPath, manifestBody(stub.url));
    const provisioner = makeProvisioner(ws, {
      now: () => clock,
      retryCooldownMs: RUNTIME_PROVISION_RETRY_COOLDOWN_MS,
    });

    // ⑥ 失败必须可见（原因 + 可重试标记）
    const first = await provisioner.ensure(RUNTIME);
    assert.ok(!first.ok);
    if (!first.ok) {
      assert.strictEqual(first.reason, 'network', 'HTTP 500 归类为 network');
      assert.strictEqual(first.retryable, true);
    }
    const snap = provisioner.snapshot(RUNTIME);
    assert.strictEqual(snap.status, 'failed');
    assert.ok((snap.message ?? '').length > 0, '失败必须带可诊断文案');
    const hitsAfterFirst = stub.hits.get('/' + FILE_A) ?? 0;
    assert.strictEqual(hitsAfterFirst, 1);

    // 冷却期内 auto 再试：不发请求（离线不重试风暴）。
    clock += 60_000;
    const cooled = await provisioner.ensure(RUNTIME);
    assert.ok(!cooled.ok);
    assert.strictEqual(stub.hits.get('/' + FILE_A) ?? 0, 1, '冷却期内 auto 重试不得发请求');

    // manual 重试绕过冷却（用户点了「重试」就该真去试）。
    fail = false;
    const manual = await provisioner.retry(RUNTIME);
    assert.ok(manual.ok, 'manual retry 必须绕过冷却并成功');
    assert.strictEqual(stub.hits.get('/' + FILE_A) ?? 0, 2, 'manual retry 必须真的发请求');

    // ready 之后 auto 不再受冷却影响（成功即离开失败态）。
    clock += 1_000_000;
    const after = await provisioner.ensure(RUNTIME);
    assert.ok(after.ok);
    console.log('  ok ⑥ 失败可见 / 冷却不重试 / manual 重试放行');
  } finally {
    await stub.close();
    ws.cleanup();
  }
}

async function testConfigFailuresAreOffline(): Promise<void> {
  const stub = await startStub(serveFiles());
  const wsA = makeWorkspace();
  const wsB = makeWorkspace();
  const wsC = makeWorkspace();
  try {
    // ⑦-1 清单不存在：config、不可重试、零请求
    const missing = makeProvisioner(wsA);
    const missingOutcome = await missing.ensure(RUNTIME);
    assert.ok(!missingOutcome.ok);
    if (!missingOutcome.ok) {
      assert.strictEqual(missingOutcome.reason, 'config');
      assert.strictEqual(missingOutcome.retryable, false, 'config 不可重试');
    }
    assert.strictEqual(missing.snapshot(RUNTIME).status, 'failed');

    // ⑦-2 清单缺 sha256：fail-closed，且**一个网络请求都不发**
    fs.writeFileSync(
      wsB.manifestPath,
      JSON.stringify({
        runtime: RUNTIME,
        revision: REVISION,
        files: [{ name: FILE_A, url: stub.url + '/' + FILE_A, sizeBytes: BODY_A.byteLength }],
      }),
    );
    const noSha = makeProvisioner(wsB);
    const noShaOutcome = await noSha.ensure(RUNTIME);
    assert.ok(!noShaOutcome.ok);
    if (!noShaOutcome.ok) {
      assert.strictEqual(noShaOutcome.reason, 'config');
      assert.strictEqual(noShaOutcome.retryable, false);
      assert.ok(/sha256/.test(noShaOutcome.message), '文案必须点名 sha256');
    }

    // ⑦-3 runtime 与请求不符：config（防止清单张冠李戴）
    fs.writeFileSync(
      wsC.manifestPath,
      manifestBody(stub.url, { runtime: 'uv' }),
    );
    const mismatch = makeProvisioner(wsC);
    const mismatchOutcome = await mismatch.ensure(RUNTIME);
    assert.ok(!mismatchOutcome.ok);
    if (!mismatchOutcome.ok) assert.strictEqual(mismatchOutcome.reason, 'config');

    assert.strictEqual(stub.hits.size, 0, 'config 类失败必须零网络请求');
    console.log('  ok ⑦ 清单缺失 / 缺 sha256 / runtime 不符 → config 且零请求');
  } finally {
    await stub.close();
    wsA.cleanup();
    wsB.cleanup();
    wsC.cleanup();
  }
}

async function testIntegrityMismatch(): Promise<void> {
  const ws = makeWorkspace();
  // 源内容与清单 sha256 不符：必须 integrity 且不可重试。
  const stub = await startStub((req, res) => {
    res.writeHead(200, { 'content-length': String(BODY_A.byteLength) });
    res.end(Buffer.from('x'.repeat(BODY_A.byteLength)));
  });
  try {
    fs.writeFileSync(ws.manifestPath, manifestBody(stub.url));
    const provisioner = makeProvisioner(ws);
    const outcome = await provisioner.ensure(RUNTIME);
    assert.ok(!outcome.ok);
    if (!outcome.ok) {
      assert.strictEqual(outcome.reason, 'integrity');
      assert.strictEqual(outcome.retryable, false, 'integrity 说明源不可信，重试无用');
    }
    assert.strictEqual(fs.existsSync(targetDir(ws)) ? fs.readdirSync(targetDir(ws)).length : 0, 0,
      '校验失败不得留下任何可见文件');
    console.log('  ok ⑧ 校验不符 → integrity、不可重试、目录干净');
  } finally {
    await stub.close();
    ws.cleanup();
  }
}

async function main(): Promise<void> {
  console.log('runtime-provisioner.selftest');
  await testHappyPath();
  await testConcurrentDedup();
  await testCorruptedExisting();
  await testCancel();
  await testFailureCooldownAndManualRetry();
  await testConfigFailuresAreOffline();
  await testIntegrityMismatch();
  // 常量护栏：冷却必须显著大于进度节流（否则「节流」与「冷却」语义混淆时不报警）。
  assert.ok(RUNTIME_PROVISION_RETRY_COOLDOWN_MS > RUNTIME_PROVISION_PROGRESS_INTERVAL_MS);
  console.log('runtime-provisioner.selftest: all assertions passed');
}

main().catch((err) => {
  console.error('runtime-provisioner.selftest FAILED:', err instanceof Error ? err.stack : String(err));
  process.exit(1);
});
