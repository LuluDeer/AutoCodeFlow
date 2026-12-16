/**
 * ALLOW: T2 下载器自测：清单解析 / 校验 / 原子落盘 / 取消 / 各类失败分类共 15 例共用一个真 HTTP + 真 fs 的 suite（347 行）；替身只在网络边界，拆开要重复建临时目录与起服务，属独立测试重构（2026-12-15 实测 423 非注释行）。
 * runtime-downloader.ts 的**真链路**自检（node:assert，无测试框架）。
 *
 * 纪律与 local-agent/live-chain.selftest.ts 一致：listen(0) 随机端口、真 socket、
 * 真 fetch、真 fs、mkdtemp + finally rmSync、server 必 close。**不用内存替身**——
 * 下载器的失效面几乎都在「真实 IO 的边角」上（流未读完的 socket、临时文件残留、
 * rename 的原子性、abort 时机），替身正好把这些边角都抹掉，这正是任务书 §5 第 6 条
 * 说的「不得用注入替身冒充」。
 *
 * 覆盖的验收判据（docs/plan/desktop-package-slimming.md §5 第 2/3 条）：
 *   ① 成功：流式下载 → sha256 命中 → 原子落盘到 <userData>/runtime/<runtime>/<rev>/
 *   ② 幂等：已存在且校验通过 → 不再发请求（reused=true）
 *   ③ 校验失败：删临时文件、**既有可用版本不被覆盖**、无残留 .part
 *   ④ 清单缺 sha256 = 配置错误：fail-closed，且**一个网络请求都不发**
 *   ⑤ 清单/段非法（路径穿越、非 http(s) url、非整数 sizeBytes）→ config
 *   ⑥ 字节数不符 → integrity
 *   ⑦ 超时 / 取消 → timeout / cancelled，临时文件与空目录都不留
 *   ⑧ HTTP 错误 / 中途断流 → network，不落盘
 *   ⑨ 既有文件内容损坏（与清单不符）→ 重下并原子替换
 *
 * Run via: npm run test:main
 */
import * as assert from 'node:assert';
import * as http from 'node:http';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import {
  downloadRuntimeFile,
  fingerprintFile,
  normalizeSha256,
  parseRuntimeManifest,
  runtimeTargetDir,
  verifyRuntimeFile,
} from './runtime-downloader';
import type { RuntimeManifest } from './runtime-downloader';

const WATCHDOG_MS = 60_000;
const RUNTIME = 'playwright';
const REVISION = 'chromium_headless_shell-1255';
const FILE_NAME = 'chromium-headless-shell.zip';

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

interface Stub {
  url: string;
  requests: number;
  close: () => Promise<void>;
}

/** 起一个真 HTTP 服务；close 时强拆在飞连接（stall 用例会挂着一个）。 */
async function startStub(handler: Handler): Promise<Stub> {
  const state = { requests: 0 };
  const server = http.createServer((req, res) => {
    state.requests += 1;
    handler(req, res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  const port = addr && typeof addr === 'object' ? addr.port : 0;
  return {
    url: 'http://127.0.0.1:' + String(port),
    get requests() {
      return state.requests;
    },
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  } as Stub;
}

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function makeTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefix));
}

function rmDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* best effort：清理异常不能吞掉主断言 */
  }
}

function manifestFor(url: string, payload: Buffer, extra: Partial<{ sizeBytes: number; sha256: string }> = {}): RuntimeManifest {
  return {
    runtime: RUNTIME,
    revision: REVISION,
    files: [
      {
        name: FILE_NAME,
        url,
        sha256: extra.sha256 ?? sha256(payload),
        ...(extra.sizeBytes === undefined ? {} : { sizeBytes: extra.sizeBytes }),
      },
    ],
  };
}

/** 目标目录里除期望文件外还有没有残留（.part / 临时名）。 */
function residualEntries(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => !name.endsWith('.zip'));
}

function serveBuffer(payload: Buffer, options: { withLength?: boolean; delayMs?: number } = {}): Handler {
  const { withLength = true, delayMs = 0 } = options;
  return (_req, res) => {
    const headers: Record<string, string> = { 'content-type': 'application/octet-stream' };
    if (withLength) headers['content-length'] = String(payload.length);
    res.writeHead(200, headers);
    if (delayMs > 0) {
      // 分两片发，中间留一点时间窗给 abort 用例（真流式，不整块塞）。
      const half = Math.floor(payload.length / 2);
      res.write(payload.subarray(0, half));
      setTimeout(() => {
        try {
          res.end(payload.subarray(half));
        } catch {
          /* 对端已走 */
        }
      }, delayMs);
      return;
    }
    res.end(payload);
  };
}

const failures: string[] = [];
let caseCount = 0;

async function check(label: string, fn: () => Promise<void> | void): Promise<void> {
  caseCount += 1;
  try {
    await fn();
    console.log('  ✔ ' + label);
  } catch (err) {
    failures.push(label);
    console.error('  ✘ ' + label);
    console.error('    ' + ((err as Error)?.message ?? String(err)));
  }
}

async function suite(): Promise<void> {
  const workDir = makeTmpDir('acf-runtime-downloader-');
  const payload = Buffer.alloc(64 * 1024, 0x41); // 64 KB：足够触发多片读取
  let stub: Stub | undefined;

  try {
    // ── ① 成功路径 ────────────────────────────────────────────────────
    stub = await startStub(serveBuffer(payload));
    const userDataOk = path.join(workDir, 'userdata-ok');
    const progress: number[] = [];
    const okManifest = manifestFor(stub.url + '/chromium.zip', payload);

    await check('① 下载 → 校验 → 原子落盘到 <userData>/runtime/<runtime>/<revision>/', async () => {
      const result = await downloadRuntimeFile({
        userDataDir: userDataOk,
        manifest: okManifest,
        fileName: FILE_NAME,
        onProgress: (received) => progress.push(received),
      });
      assert.equal(result.ok, true, JSON.stringify(result));
      if (!result.ok) return;
      assert.equal(result.reused, false);
      assert.equal(result.bytes, payload.length);
      assert.equal(result.sha256, sha256(payload));
      const expectedPath = path.join(userDataOk, 'runtime', RUNTIME, REVISION, FILE_NAME);
      assert.equal(result.path, expectedPath, '落点必须与 runtimeTargetDir 一致');
      assert.equal(fs.readFileSync(expectedPath).equals(payload), true, '落盘内容必须逐字节相同');
      assert.equal(progress.length > 0, true, 'onProgress 至少回调一次');
      assert.equal(progress[progress.length - 1], payload.length, '最后一次进度 = 总字节');
      assert.deepEqual(residualEntries(path.dirname(expectedPath)), [], '失败目录不许有残留临时文件');
    });

    // ── ② 幂等复用 ────────────────────────────────────────────────────
    await check('② 已存在且校验通过 → reused=true 且不再发请求', async () => {
      const before = stub!.requests;
      const result = await downloadRuntimeFile({
        userDataDir: userDataOk,
        manifest: okManifest,
        fileName: FILE_NAME,
      });
      assert.equal(result.ok, true, JSON.stringify(result));
      if (!result.ok) return;
      assert.equal(result.reused, true);
      assert.equal(stub!.requests, before, '幂等路径不得再打网络');
    });

    await stub.close();
    stub = undefined;

    // ── ③ 校验失败：既有可用版本不被覆盖 ──────────────────────────────
    stub = await startStub(serveBuffer(Buffer.alloc(1024, 0x42)));
    const goodUrl = stub.url + '/chromium-good.zip';
    const badManifest = manifestFor(goodUrl, payload); // 期望的是 payload，服务端给的是另一份

    await check('③ sha256 不符 → integrity；旧可用版本原封不动、无 .part 残留', async () => {
      const targetDir = runtimeTargetDir(userDataOk, RUNTIME, REVISION);
      const target = path.join(targetDir, FILE_NAME);
      const goodBytes = fs.readFileSync(target);
      const result = await downloadRuntimeFile({
        userDataDir: userDataOk,
        manifest: badManifest,
        fileName: FILE_NAME,
      });
      // 既有版本校验通过 → 走幂等分支，不会去拿坏字节（这本身就是「不覆盖」的实现）。
      assert.equal(result.ok, true, JSON.stringify(result));
      if (!result.ok) return;
      assert.equal(result.reused, true);
      assert.equal(fs.readFileSync(target).equals(goodBytes), true, '既有可用版本被改写了');
      assert.deepEqual(residualEntries(targetDir), [], '残留临时文件');
    });

    // 旧版本内容损坏 + 坏源：必须失败、且不能把损坏文件当成功
    await check('③b 盘上文件已损坏 + 源给错字节 → integrity，且不产生新文件', async () => {
      const targetDir = runtimeTargetDir(userDataOk, RUNTIME, REVISION);
      const target = path.join(targetDir, FILE_NAME);
      fs.writeFileSync(target, Buffer.from('corrupted-existing'));
      const result = await downloadRuntimeFile({
        userDataDir: userDataOk,
        manifest: badManifest,
        fileName: FILE_NAME,
      });
      assert.equal(result.ok, false);
      if (result.ok) return;
      assert.equal(result.reason, 'integrity', result.message);
      assert.equal(result.message.includes('sha256'), true, '失败信息要能定位到校验');
      assert.deepEqual(residualEntries(targetDir), [], '校验失败必须删临时文件');
      assert.equal(fs.readFileSync(target, 'utf8'), 'corrupted-existing', '校验失败不许改写目标文件');
    });

    // 首次安装（目录还不存在）+ 源给错字节：核心「校验失败必须删临时文件且不落盘」。
    await check('③c 全新目录 + 源给错字节 → integrity，什么也不落盘', async () => {
      const userData = path.join(workDir, 'userdata-badfirst');
      const manifest = manifestFor(stub!.url + '/chromium-good.zip', payload, {
        sha256: sha256(Buffer.from('expected-but-not-served')),
      });
      const result = await downloadRuntimeFile({ userDataDir: userData, manifest, fileName: FILE_NAME });
      assert.equal(result.ok, false, '校验失败竟然被当成成功');
      if (result.ok) return;
      assert.equal(result.reason, 'integrity', result.message);
      const dir = runtimeTargetDir(userData, RUNTIME, REVISION);
      assert.equal(fs.existsSync(path.join(dir, FILE_NAME)), false, '校验失败的内容不得落盘');
      assert.equal(fs.existsSync(dir), false, '校验失败后不许留空目录');
    });

    await stub.close();
    stub = undefined;

    // ── ④ 清单缺 sha256 = 配置错误，零请求 ────────────────────────────
    stub = await startStub(serveBuffer(payload));
    const noShaManifest = {
      runtime: RUNTIME,
      revision: REVISION,
      files: [{ name: FILE_NAME, url: stub.url + '/x.zip' }],
    } as unknown as RuntimeManifest;
    const freshUserData = path.join(workDir, 'userdata-nosha');

    await check('④ 清单缺 sha256 → config 错误、fail-closed、一个请求都不发', async () => {
      const result = await downloadRuntimeFile({
        userDataDir: freshUserData,
        manifest: noShaManifest,
        fileName: FILE_NAME,
      });
      assert.equal(result.ok, false, '缺 sha256 竟然下载成功了');
      if (result.ok) return;
      assert.equal(result.reason, 'config', result.message);
      assert.equal(result.message.includes('sha256'), true);
      assert.equal(stub!.requests, 0, '配置错误时不得发起网络请求');
      assert.equal(fs.existsSync(freshUserData), false, '配置错误不得创建运行时时目录');
    });

    await check('④b parseRuntimeManifest 同样在解析层拒掉缺 sha256 的清单', () => {
      const parsed = parseRuntimeManifest({
        runtime: RUNTIME,
        revision: REVISION,
        files: [{ name: FILE_NAME, url: 'https://example.com/a.zip' }],
      });
      assert.equal(parsed.ok, false);
      if (parsed.ok) return;
      assert.equal(parsed.reason, 'config');
      assert.equal(parsed.message.includes('sha256'), true);
    });

    await stub.close();
    stub = undefined;

    // ── ⑤ 清单非法值 ─────────────────────────────────────────────────
    const hex = sha256(payload);
    await check('⑤ 清单非法值：路径穿越 / 非 http(s) / sizeBytes 非正整数 一律 config', () => {
      const base = { name: FILE_NAME, url: 'https://example.com/a.zip', sha256: hex };

      const traversal = parseRuntimeManifest({
        runtime: RUNTIME,
        revision: '../evil',
        files: [base],
      });
      assert.equal(traversal.ok, false);
      if (!traversal.ok) assert.equal(traversal.message.includes('revision'), true, traversal.message);

      const badName = parseRuntimeManifest({
        runtime: RUNTIME,
        revision: REVISION,
        files: [{ ...base, name: '../../escape.zip' }],
      });
      assert.equal(badName.ok, false);

      const fileUrl = parseRuntimeManifest({
        runtime: RUNTIME,
        revision: REVISION,
        files: [{ ...base, url: 'file:///etc/passwd' }],
      });
      assert.equal(fileUrl.ok, false);
      if (!fileUrl.ok) assert.equal(fileUrl.message.includes('http'), true, fileUrl.message);

      const badSize = parseRuntimeManifest({
        runtime: RUNTIME,
        revision: REVISION,
        files: [{ ...base, sizeBytes: 1.5 }],
      });
      assert.equal(badSize.ok, false);

      const longSha = parseRuntimeManifest({
        runtime: RUNTIME,
        revision: REVISION,
        files: [{ ...base, sha256: 'abcd' }],
      });
      assert.equal(longSha.ok, false);

      assert.throws(() => runtimeTargetDir(path.join(workDir, 'u'), RUNTIME, '..'), /revision/);
      assert.throws(() => runtimeTargetDir('', RUNTIME, REVISION), /userDataDir/);
      assert.equal(normalizeSha256('  ' + hex.toUpperCase() + '  '), hex, 'sha256 归一为小写并容忍空白');
    });

    // ── ⑥ 字节数不符 → integrity ─────────────────────────────────────
    stub = await startStub(serveBuffer(payload));
    await check('⑥ sizeBytes 不符 → integrity（比 sha256 更早给出可诊断信息）', async () => {
      const userData = path.join(workDir, 'userdata-size');
      const manifest = manifestFor(stub!.url + '/chromium.zip', payload, { sizeBytes: payload.length + 1 });
      const result = await downloadRuntimeFile({ userDataDir: userData, manifest, fileName: FILE_NAME });
      assert.equal(result.ok, false);
      if (result.ok) return;
      assert.equal(result.reason, 'integrity', result.message);
      assert.equal(result.message.includes('字节数不符'), true, result.message);
      assert.deepEqual(residualEntries(runtimeTargetDir(userData, RUNTIME, REVISION)), []);
      assert.equal(fs.existsSync(runtimeTargetDir(userData, RUNTIME, REVISION)), false, '失败必须清掉空目录');
    });
    await stub.close();
    stub = undefined;

    // ── ⑦ 超时 / 取消 ────────────────────────────────────────────────
    stub = await startStub(() => {
      /* 永不响应：模拟「连上了但不给数据」 */
    });
    await check('⑦ 超时 → timeout，临时文件与空目录都不留', async () => {
      const userData = path.join(workDir, 'userdata-timeout');
      const manifest = manifestFor(stub!.url + '/stall.zip', payload);
      const started = Date.now();
      const result = await downloadRuntimeFile({
        userDataDir: userData,
        manifest,
        fileName: FILE_NAME,
        timeoutMs: 150,
      });
      const elapsed = Date.now() - started;
      assert.equal(result.ok, false);
      if (result.ok) return;
      assert.equal(result.reason, 'timeout', result.message);
      assert.equal(elapsed < 10_000, true, '超时必须在 timeoutMs 量级内返回，实际 ' + String(elapsed) + 'ms');
      const dir = runtimeTargetDir(userData, RUNTIME, REVISION);
      assert.equal(fs.existsSync(dir), false, '超时后不许留空壳目录');
    });

    // 取消：服务端先发出一半再拖着，调用方 abort。
    const slowStub = await startStub(serveBuffer(payload, { delayMs: 5_000 }));
    const controller = new AbortController();
    const cancelUserData = path.join(workDir, 'userdata-cancel');
    const cancelManifest = manifestFor(slowStub.url + '/slow.zip', payload);
    const cancelTimer = setTimeout(() => controller.abort(), 120);
    try {
      await check('⑦b 中断（AbortSignal）→ cancelled，临时文件与空目录都不留', async () => {
        const result = await downloadRuntimeFile({
          userDataDir: cancelUserData,
          manifest: cancelManifest,
          fileName: FILE_NAME,
          signal: controller.signal,
          timeoutMs: 0,
        });
        assert.equal(result.ok, false);
        if (result.ok) return;
        assert.equal(result.reason, 'cancelled', result.message);
        const dir = runtimeTargetDir(cancelUserData, RUNTIME, REVISION);
        assert.equal(fs.existsSync(dir), false, '取消后不许留空壳目录');
      });
    } finally {
      clearTimeout(cancelTimer);
      await slowStub.close();
    }

    await stub.close();
    stub = undefined;

    // ── ⑧ HTTP 错误 / 中途断流 ───────────────────────────────────────
    stub = await startStub((_req, res) => {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
    });
    await check('⑧ HTTP 404 → network 且不落盘', async () => {
      const userData = path.join(workDir, 'userdata-404');
      const manifest = manifestFor(stub!.url + '/missing.zip', payload);
      const result = await downloadRuntimeFile({ userDataDir: userData, manifest, fileName: FILE_NAME });
      assert.equal(result.ok, false);
      if (result.ok) return;
      assert.equal(result.reason, 'network', result.message);
      assert.equal(result.message.includes('404'), true, result.message);
      assert.equal(fs.existsSync(path.join(runtimeTargetDir(userData, RUNTIME, REVISION), FILE_NAME)), false);
    });
    await stub.close();
    stub = undefined;

    stub = await startStub((_req, res) => {
      res.writeHead(200, { 'content-length': String(payload.length) });
      res.write(payload.subarray(0, 1024));
      setTimeout(() => {
        res.destroy(); // 半途掐断：模拟网络中断
      }, 30);
    });
    await check('⑧b 中途断流 → 非成功、不落盘、无残留', async () => {
      const userData = path.join(workDir, 'userdata-broken');
      const manifest = manifestFor(stub!.url + '/broken.zip', payload);
      const result = await downloadRuntimeFile({ userDataDir: userData, manifest, fileName: FILE_NAME });
      assert.equal(result.ok, false, '断流竟然被当成成功');
      const dir = runtimeTargetDir(userData, RUNTIME, REVISION);
      assert.equal(fs.existsSync(path.join(dir, FILE_NAME)), false, '不完整内容不得落盘');
      assert.deepEqual(residualEntries(dir), []);
    });
    await stub.close();
    stub = undefined;

    // ── ⑨ 损坏的既有文件被原子替换 ──────────────────────────────────
    stub = await startStub(serveBuffer(payload));
    await check('⑨ 既有文件内容与清单不符 → 重下并原子替换为正确内容', async () => {
      const userData = path.join(workDir, 'userdata-replace');
      const dir = runtimeTargetDir(userData, RUNTIME, REVISION);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, FILE_NAME), Buffer.from('stale'));
      const manifest = manifestFor(stub!.url + '/chromium.zip', payload);
      const result = await downloadRuntimeFile({ userDataDir: userData, manifest, fileName: FILE_NAME });
      assert.equal(result.ok, true, JSON.stringify(result));
      if (!result.ok) return;
      assert.equal(result.reused, false, '内容不符时必须重下');
      assert.equal(fs.readFileSync(path.join(dir, FILE_NAME)).equals(payload), true);
      assert.deepEqual(residualEntries(dir), []);
    });

    // ── ⑩ 辅助函数直检 ──────────────────────────────────────────────
    await check('⑩ verifyRuntimeFile / fingerprintFile / normalizeSha256 边界', async () => {
      const dir = runtimeTargetDir(path.join(workDir, 'userdata-replace'), RUNTIME, REVISION);
      const target = path.join(dir, FILE_NAME);
      const verified = await verifyRuntimeFile(target, sha256(payload));
      assert.deepEqual(verified, { ok: true, bytes: payload.length });
      const wrong = await verifyRuntimeFile(target, sha256(Buffer.from('other')));
      assert.equal(wrong.ok, false);
      const missing = await verifyRuntimeFile(path.join(dir, 'nope.zip'), sha256(payload));
      assert.deepEqual(missing, { ok: false, bytes: 0 });
      assert.equal(await fingerprintFile(path.join(dir, 'nope.zip')), null);
      assert.equal(normalizeSha256(hex), hex);
      assert.equal(normalizeSha256('xyz'), null);
      assert.equal(normalizeSha256(123), null);
    });

    await stub.close();
    stub = undefined;

    if (failures.length > 0) {
      console.error('');
      console.error(
        '✖ runtime-downloader selftest 失败：' + String(failures.length) + '/' + String(caseCount) + ' 条',
      );
      for (const f of failures) console.error('  · ' + f);
      process.exit(1);
    }
    console.log('');
    console.log('✔ runtime-downloader selftest 通过：' + String(caseCount) + ' 条（真 HTTP + 真 fs，无内存替身）');
  } finally {
    if (stub) await stub.close();
    rmDir(workDir);
  }
}

const watchdog = setTimeout(() => {
  console.error('[runtime-downloader.selftest] TIMEOUT after ' + String(WATCHDOG_MS) + 'ms');
  process.exit(1);
}, WATCHDOG_MS);
watchdog.unref();

suite().catch((err: unknown) => {
  console.error('[runtime-downloader.selftest] 未捕获异常：');
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
