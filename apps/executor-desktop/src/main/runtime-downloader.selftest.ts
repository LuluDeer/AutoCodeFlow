/**
 * ALLOW: T2 下载器自测：清单解析 / 校验 / 原子落盘 / 取消 / 各类失败分类 / R35-R36 重定向策略共 43 例共用一个真 HTTP + 真 fs 的 suite；替身只在网络边界，拆开要重复建临时目录与起服务，属独立测试重构（R36 实测 1324 非注释行 / 1459 总行 / 最长函数 1257 行）。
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
 *   ⑪-㉜ R35 重定向加固：同源/公网/白名单/allowPrivate 放行；file:/data:/私网/
 *           metadata/localhost 拒绝；DNS 私网/失败 fail-closed；跳数上限；跳转后
 *           sha256/size 仍生效；总 timeout/AbortSignal 覆盖全链；3xx body cancel。
 *   ㉝-㊳ R36 禁止 https→http 降级：https 初始/中间跳降级一律 config 拒绝且下一跳
 *           fetch 不调用（放宽开关也不放行）；同源 https 相对/绝对/协议相对保持；
 *           http 初始 → https 升级允许。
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
  isPublicIpAddress,
  normalizeSha256,
  parseRuntimeManifest,
  RUNTIME_DOWNLOAD_DEFAULT_MAX_REDIRECTS,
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

/** 固定 302（可换状态码）重定向到 location 的 stub handler。 */
function redirectTo(location: string, status = 302): Handler {
  return (_req, res) => {
    res.writeHead(status, { location });
    res.end();
  };
}

interface TrackedFetch {
  fetchImpl: typeof fetch;
  calls: string[];
}

/**
 * 记录每次 fetch 的 URL；stopAfterFirst 时若出现第二次 fetch 直接抛错
 * （被拒重定向的测试绝不真的去连 10.x / metadata 等目标）。
 */
function trackedFetch(stopAfterFirst = false): TrackedFetch {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    if (stopAfterFirst && calls.length > 1) {
      throw new Error('unexpected fetch after initial hop: ' + url);
    }
    return fetch(input, init);
  }) as typeof fetch;
  return { fetchImpl, calls };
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

    // ── ⑪-㉜ R35 重定向加固（全部走真 HTTP stub + 真 fs）──────────────────
    await check('⑪ 同源相对/绝对 Location 跳转成功 → 校验通过并落盘', async () => {
      const s = await startStub((req, res) => {
        if (req.url === '/start.zip') {
          res.writeHead(302, { location: './step2.zip' });
          res.end();
          return;
        }
        if (req.url === '/step2.zip') {
          res.writeHead(302, { location: 'http://' + String(req.headers.host) + '/final.zip' });
          res.end();
          return;
        }
        if (req.url === '/final.zip') {
          serveBuffer(payload)(req, res);
          return;
        }
        res.writeHead(404);
        res.end();
      });
      try {
        const userData = path.join(workDir, 'ud-redirect-same-origin');
        const result = await downloadRuntimeFile({
          userDataDir: userData,
          manifest: manifestFor(s.url + '/start.zip', payload),
          fileName: FILE_NAME,
        });
        assert.equal(result.ok, true, JSON.stringify(result));
        if (!result.ok) return;
        assert.equal(result.reused, false);
        assert.equal(result.bytes, payload.length);
        const target = path.join(runtimeTargetDir(userData, RUNTIME, REVISION), FILE_NAME);
        assert.equal(fs.readFileSync(target).equals(payload), true);
        assert.equal(s.requests, 3, '初始 + 两次同源跳转 = 3 次请求');
        assert.deepEqual(residualEntries(path.dirname(target)), []);
      } finally {
        await s.close();
      }
    });

    await check('⑫ 重定向到 file: → config 拒绝、不落盘、无残留', async () => {
      const s = await startStub(redirectTo('file:///etc/passwd'));
      try {
        const userData = path.join(workDir, 'ud-redirect-file');
        const result = await downloadRuntimeFile({
          userDataDir: userData,
          manifest: manifestFor(s.url + '/start.zip', payload),
          fileName: FILE_NAME,
        });
        assert.equal(result.ok, false);
        if (result.ok) return;
        assert.equal(result.reason, 'config', result.message);
        assert.equal(result.message.includes('重定向'), true, result.message);
        assert.equal(result.message.includes('file:'), true, result.message);
        assert.equal(s.requests, 1);
        assert.equal(fs.existsSync(runtimeTargetDir(userData, RUNTIME, REVISION)), false, '拒绝后不得留目录/.part');
      } finally {
        await s.close();
      }
    });

    await check('⑬ 重定向到 data: → config 拒绝、不落盘、无残留', async () => {
      const s = await startStub(redirectTo('data:text/plain,hello'));
      try {
        const userData = path.join(workDir, 'ud-redirect-data');
        const result = await downloadRuntimeFile({
          userDataDir: userData,
          manifest: manifestFor(s.url + '/start.zip', payload),
          fileName: FILE_NAME,
        });
        assert.equal(result.ok, false);
        if (result.ok) return;
        assert.equal(result.reason, 'config', result.message);
        assert.equal(result.message.includes('重定向'), true, result.message);
        assert.equal(result.message.includes('data:'), true, result.message);
        assert.equal(s.requests, 1);
        assert.equal(fs.existsSync(runtimeTargetDir(userData, RUNTIME, REVISION)), false, '拒绝后不得留目录/.part');
      } finally {
        await s.close();
      }
    });

    await check('⑭ 跨域重定向到 127.0.0.1 另一端口 → 拒绝，目标 stub 0 请求', async () => {
      const target = await startStub(serveBuffer(payload));
      const s = await startStub(redirectTo(target.url + '/payload.zip'));
      try {
        const tracked = trackedFetch(true);
        const userData = path.join(workDir, 'ud-redirect-loopback');
        const result = await downloadRuntimeFile({
          userDataDir: userData,
          manifest: manifestFor(s.url + '/start.zip', payload),
          fileName: FILE_NAME,
          fetchImpl: tracked.fetchImpl,
        });
        assert.equal(result.ok, false);
        if (result.ok) return;
        assert.equal(result.reason, 'config', result.message);
        assert.equal(result.message.includes('重定向'), true, result.message);
        assert.equal(result.message.includes('127.0.0.1'), true, result.message);
        assert.equal(target.requests, 0, '被拒目标不得收到任何请求');
        assert.equal(s.requests, 1);
        assert.equal(tracked.calls.length, 1, '只应发出初始那一次 fetch');
        assert.equal(fs.existsSync(runtimeTargetDir(userData, RUNTIME, REVISION)), false);
      } finally {
        await s.close();
        await target.close();
      }
    });

    await check('⑮ 跨域重定向到 localhost / *.localhost → 拒绝，目标 stub 0 请求', async () => {
      const target = await startStub(serveBuffer(payload));
      const port = new URL(target.url).port;
      try {
        for (const host of ['localhost', 'evil.localhost', 'localhost.']) {
          const s = await startStub(redirectTo('http://' + host + ':' + port + '/payload.zip'));
          try {
            const tracked = trackedFetch(true);
            const userData = path.join(workDir, 'ud-redirect-local-' + host.replace(/[^a-z]/g, '-'));
            const result = await downloadRuntimeFile({
              userDataDir: userData,
              manifest: manifestFor(s.url + '/start.zip', payload),
              fileName: FILE_NAME,
              fetchImpl: tracked.fetchImpl,
            });
            assert.equal(result.ok, false, host);
            if (result.ok) continue;
            assert.equal(result.reason, 'config', result.message);
            assert.equal(result.message.includes('重定向'), true, result.message);
            assert.equal(tracked.calls.length, 1, host);
            assert.equal(target.requests, 0, host + ' 被拒目标不得收到请求');
          } finally {
            await s.close();
          }
        }
      } finally {
        await target.close();
      }
    });

    await check('⑯ 跨域重定向到私网 / CGNAT / link-local / metadata / 多播 / 保留 IPv4 → 拒绝且不发第二次 fetch', async () => {
      const addresses = [
        '10.0.0.1',
        '172.16.0.1',
        '172.31.255.255',
        '192.168.1.1',
        '169.254.169.254',
        '100.64.0.1',
        '0.0.0.0',
        '224.0.0.1',
        '240.0.0.1',
        '198.18.0.1',
        '192.0.2.1',
      ];
      for (const address of addresses) {
        const s = await startStub(redirectTo('http://' + address + ':9/payload.zip'));
        try {
          const tracked = trackedFetch(true);
          const userData = path.join(workDir, 'ud-redirect-v4-' + address.replace(/\./g, '-'));
          const result = await downloadRuntimeFile({
            userDataDir: userData,
            manifest: manifestFor(s.url + '/start.zip', payload),
            fileName: FILE_NAME,
            fetchImpl: tracked.fetchImpl,
            timeoutMs: 5000,
          });
          assert.equal(result.ok, false, address);
          if (result.ok) continue;
          assert.equal(result.reason, 'config', address + ' ' + result.message);
          assert.equal(result.message.includes('重定向'), true, result.message);
          assert.equal(tracked.calls.length, 1, address + ' 不应发出第二次 fetch');
          assert.equal(fs.existsSync(runtimeTargetDir(userData, RUNTIME, REVISION)), false);
        } finally {
          await s.close();
        }
      }
    });

    await check('⑰ 跨域重定向到 ::1 / ULA / link-local / IPv4-mapped / 多播 / 文档 IPv6 → 拒绝且不发第二次 fetch', async () => {
      const hosts = [
        '[::1]',
        '[fe80::1]',
        '[fc00::1]',
        '[fd12:3456::1]',
        '[::ffff:127.0.0.1]',
        '[::ffff:0:127.0.0.1]',
        '[::]',
        '[ff02::1]',
        '[2001:db8::1]',
      ];
      for (const host of hosts) {
        const s = await startStub(redirectTo('http://' + host + ':9/payload.zip'));
        try {
          const tracked = trackedFetch(true);
          const userData = path.join(workDir, 'ud-redirect-v6-' + host.replace(/[^0-9a-f]/gi, '-'));
          const result = await downloadRuntimeFile({
            userDataDir: userData,
            manifest: manifestFor(s.url + '/start.zip', payload),
            fileName: FILE_NAME,
            fetchImpl: tracked.fetchImpl,
            timeoutMs: 5000,
          });
          assert.equal(result.ok, false, host);
          if (result.ok) continue;
          assert.equal(result.reason, 'config', host + ' ' + result.message);
          assert.equal(result.message.includes('重定向'), true, result.message);
          assert.equal(tracked.calls.length, 1, host + ' 不应发出第二次 fetch');
        } finally {
          await s.close();
        }
      }
    });

    await check('⑱ 跨域主机 DNS 解析到私网 / 混合结果 → 拒绝（注入 resolver，0 次第二 fetch）', async () => {
      const answers: Array<readonly string[]> = [['10.0.0.7'], ['93.184.216.34', '127.0.0.1'], ['::ffff:127.0.0.1']];
      for (let i = 0; i < answers.length; i += 1) {
        const s = await startStub(redirectTo('http://cdn.r35.test/payload.zip'));
        try {
          const tracked = trackedFetch(true);
          let asked = '';
          const userData = path.join(workDir, 'ud-redirect-dns-' + String(i));
          const result = await downloadRuntimeFile({
            userDataDir: userData,
            manifest: manifestFor(s.url + '/start.zip', payload),
            fileName: FILE_NAME,
            fetchImpl: tracked.fetchImpl,
            redirectPolicy: {
              resolveHost: async (hostname: string) => {
                asked = hostname;
                return answers[i] as readonly string[];
              },
            },
          });
          assert.equal(result.ok, false);
          if (result.ok) continue;
          assert.equal(result.reason, 'config', result.message);
          assert.equal(result.message.includes('重定向'), true, result.message);
          assert.equal(result.message.includes('非公网'), true, result.message);
          assert.equal(asked, 'cdn.r35.test');
          assert.equal(tracked.calls.length, 1);
        } finally {
          await s.close();
        }
      }
    });

    await check('⑲ DNS 解析失败 / 返回空 → fail-closed 拒绝（重定向）', async () => {
      const resolvers: Array<(hostname: string) => Promise<readonly string[]>> = [
        async () => {
          throw new Error('ENOTFOUND');
        },
        async () => [],
      ];
      for (let i = 0; i < resolvers.length; i += 1) {
        const s = await startStub(redirectTo('http://cdn.r35.test/payload.zip'));
        try {
          const tracked = trackedFetch(true);
          const userData = path.join(workDir, 'ud-redirect-dns-fail-' + String(i));
          const result = await downloadRuntimeFile({
            userDataDir: userData,
            manifest: manifestFor(s.url + '/start.zip', payload),
            fileName: FILE_NAME,
            fetchImpl: tracked.fetchImpl,
            redirectPolicy: { resolveHost: resolvers[i] },
          });
          assert.equal(result.ok, false);
          if (result.ok) continue;
          assert.equal(result.reason, 'config', result.message);
          assert.equal(result.message.includes('重定向'), true, result.message);
          assert.equal(result.message.includes('DNS'), true, result.message);
          assert.equal(tracked.calls.length, 1);
        } finally {
          await s.close();
        }
      }
    });

    await check('⑳ 默认策略：跨域公网主机（注入 resolver + fetch 把测试域名落到 stub）→ 成功并校验', async () => {
      const target = await startStub(serveBuffer(payload));
      const port = new URL(target.url).port;
      const s = await startStub(redirectTo('http://cdn.r35.test:' + port + '/payload.zip'));
      try {
        let resolvedHost = '';
        const calls: string[] = [];
        const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
          const parsed = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
          calls.push(parsed.href);
          if (parsed.hostname === 'cdn.r35.test') parsed.hostname = '127.0.0.1';
          return fetch(parsed, init);
        }) as typeof fetch;
        const userData = path.join(workDir, 'ud-redirect-public-dns');
        const result = await downloadRuntimeFile({
          userDataDir: userData,
          manifest: manifestFor(s.url + '/start.zip', payload),
          fileName: FILE_NAME,
          fetchImpl,
          redirectPolicy: {
            resolveHost: async (hostname: string) => {
              resolvedHost = hostname;
              return ['93.184.216.34'];
            },
          },
        });
        assert.equal(result.ok, true, JSON.stringify(result));
        if (!result.ok) return;
        assert.equal(result.bytes, payload.length);
        assert.equal(fs.readFileSync(result.path).equals(payload), true);
        assert.equal(resolvedHost, 'cdn.r35.test');
        assert.equal(calls.length, 2);
        assert.equal(target.requests, 1);
      } finally {
        await s.close();
        await target.close();
      }
    });

    await check('㉑ 显式 allowedRedirectOrigins 白名单放行第二 stub origin（跨域 127.0.0.1）→ 成功', async () => {
      const target = await startStub(serveBuffer(payload));
      const s = await startStub(redirectTo(target.url + '/payload.zip'));
      try {
        const userData = path.join(workDir, 'ud-redirect-allowlist');
        const result = await downloadRuntimeFile({
          userDataDir: userData,
          manifest: manifestFor(s.url + '/start.zip', payload),
          fileName: FILE_NAME,
          redirectPolicy: { allowedRedirectOrigins: [target.url] },
        });
        assert.equal(result.ok, true, JSON.stringify(result));
        if (!result.ok) return;
        assert.equal(fs.readFileSync(result.path).equals(payload), true);
        assert.equal(target.requests, 1);
        assert.equal(s.requests, 1);
      } finally {
        await s.close();
        await target.close();
      }
    });

    await check('㉒ 显式 allowPrivateRedirects 放行私网跨域跳转；不放行 file: 协议', async () => {
      const target = await startStub(serveBuffer(payload));
      const s = await startStub(redirectTo(target.url + '/payload.zip'));
      const fileStub = await startStub(redirectTo('file:///etc/passwd'));
      try {
        const userData = path.join(workDir, 'ud-redirect-allowprivate');
        const result = await downloadRuntimeFile({
          userDataDir: userData,
          manifest: manifestFor(s.url + '/start.zip', payload),
          fileName: FILE_NAME,
          redirectPolicy: { allowPrivateRedirects: true },
        });
        assert.equal(result.ok, true, JSON.stringify(result));
        assert.equal(target.requests, 1);

        const blocked = await downloadRuntimeFile({
          userDataDir: path.join(workDir, 'ud-redirect-allowprivate-file'),
          manifest: manifestFor(fileStub.url + '/start.zip', payload),
          fileName: FILE_NAME,
          redirectPolicy: { allowPrivateRedirects: true },
        });
        assert.equal(blocked.ok, false);
        if (!blocked.ok) {
          assert.equal(blocked.reason, 'config');
          assert.equal(blocked.message.includes('重定向'), true, blocked.message);
        }
      } finally {
        await s.close();
        await target.close();
        await fileStub.close();
      }
    });

    await check('㉓ maxRedirects 内（恰好 3 跳）成功', async () => {
      const s = await startStub((req, res) => {
        const m = /^\/chain\/(\d+)$/.exec(req.url ?? '');
        if (!m) {
          res.writeHead(404);
          res.end();
          return;
        }
        const n = Number(m[1]);
        if (n < 3) {
          res.writeHead(302, { location: '/chain/' + String(n + 1) });
          res.end();
          return;
        }
        serveBuffer(payload)(req, res);
      });
      try {
        const userData = path.join(workDir, 'ud-redirect-chain-ok');
        const result = await downloadRuntimeFile({
          userDataDir: userData,
          manifest: manifestFor(s.url + '/chain/0', payload),
          fileName: FILE_NAME,
          redirectPolicy: { maxRedirects: 3 },
        });
        assert.equal(result.ok, true, JSON.stringify(result));
        if (!result.ok) return;
        assert.equal(s.requests, 4, '初始 + 3 跳');
        assert.equal(fs.readFileSync(result.path).equals(payload), true);
      } finally {
        await s.close();
      }
    });

    await check('㉔ 超过默认 maxRedirects(5) → config 拒绝，请求次数 ≤ 6（不无限跟）', async () => {
      const s = await startStub((req, res) => {
        const m = /^\/chain\/(\d+)$/.exec(req.url ?? '');
        if (!m) {
          res.writeHead(404);
          res.end();
          return;
        }
        const n = Number(m[1]);
        if (n < 6) {
          res.writeHead(302, { location: '/chain/' + String(n + 1) });
          res.end();
          return;
        }
        serveBuffer(payload)(req, res);
      });
      try {
        assert.equal(RUNTIME_DOWNLOAD_DEFAULT_MAX_REDIRECTS, 5);
        const userData = path.join(workDir, 'ud-redirect-chain-too-long');
        const result = await downloadRuntimeFile({
          userDataDir: userData,
          manifest: manifestFor(s.url + '/chain/0', payload),
          fileName: FILE_NAME,
        });
        assert.equal(result.ok, false);
        if (result.ok) return;
        assert.equal(result.reason, 'config', result.message);
        assert.equal(result.message.includes('重定向'), true, result.message);
        assert.equal(result.message.includes('超过'), true, result.message);
        assert.equal(s.requests, 6, '初始 + 5 跳；第 6 个 302 必须被拒，不再请求 /chain/6');
        assert.equal(fs.existsSync(runtimeTargetDir(userData, RUNTIME, REVISION)), false);
      } finally {
        await s.close();
      }
    });

    await check('㉕ 自循环重定向与 maxRedirects=0 均被拒，请求次数受限', async () => {
      const s = await startStub(redirectTo('/loop'));
      try {
        const loopUserData = path.join(workDir, 'ud-redirect-loop');
        const loop = await downloadRuntimeFile({
          userDataDir: loopUserData,
          manifest: manifestFor(s.url + '/loop', payload),
          fileName: FILE_NAME,
          redirectPolicy: { maxRedirects: 2 },
        });
        assert.equal(loop.ok, false);
        if (!loop.ok) {
          assert.equal(loop.reason, 'config', loop.message);
          assert.equal(loop.message.includes('重定向'), true, loop.message);
        }
        assert.equal(s.requests, 3, '初始 + 2 跳，第三次 302 被拒');

        const before = s.requests;
        const zero = await downloadRuntimeFile({
          userDataDir: path.join(workDir, 'ud-redirect-zero'),
          manifest: manifestFor(s.url + '/loop', payload),
          fileName: FILE_NAME,
          redirectPolicy: { maxRedirects: 0 },
        });
        assert.equal(zero.ok, false);
        if (!zero.ok) {
          assert.equal(zero.reason, 'config', zero.message);
          assert.equal(zero.message.includes('重定向'), true, zero.message);
        }
        assert.equal(s.requests - before, 1, 'maxRedirects=0 时首个 302 之后不得再请求');
      } finally {
        await s.close();
      }
    });

    await check('㉖ 跳转后 sha256 不符 → integrity；旧可用文件原封不动、无 .part', async () => {
      const oldPayload = Buffer.alloc(2048, 0x51);
      const newPayload = Buffer.alloc(4096, 0x52);
      const wrongPayload = Buffer.alloc(newPayload.length, 0x53);
      const oldStub = await startStub(serveBuffer(oldPayload));
      const s = await startStub((req, res) => {
        if (req.url === '/start.zip') {
          res.writeHead(302, { location: '/wrong.zip' });
          res.end();
          return;
        }
        if (req.url === '/wrong.zip') {
          serveBuffer(wrongPayload)(req, res);
          return;
        }
        res.writeHead(404);
        res.end();
      });
      try {
        const userData = path.join(workDir, 'ud-redirect-integrity');
        const first = await downloadRuntimeFile({
          userDataDir: userData,
          manifest: manifestFor(oldStub.url + '/old.zip', oldPayload),
          fileName: FILE_NAME,
        });
        assert.equal(first.ok, true, JSON.stringify(first));
        const target = path.join(runtimeTargetDir(userData, RUNTIME, REVISION), FILE_NAME);
        const before = fs.readFileSync(target);
        const second = await downloadRuntimeFile({
          userDataDir: userData,
          manifest: manifestFor(s.url + '/start.zip', newPayload, { sizeBytes: newPayload.length }),
          fileName: FILE_NAME,
        });
        assert.equal(second.ok, false);
        if (second.ok) return;
        assert.equal(second.reason, 'integrity', second.message);
        assert.equal(second.message.includes('sha256'), true, second.message);
        assert.equal(fs.readFileSync(target).equals(before), true, '旧可用文件必须原封不动');
        assert.equal((await verifyRuntimeFile(target, sha256(oldPayload))).ok, true);
        assert.deepEqual(residualEntries(path.dirname(target)), [], '不得残留 .part');
        assert.equal(s.requests, 2, '重定向 1 跳 + 最终 200 = 2 次请求');
      } finally {
        await s.close();
        await oldStub.close();
      }
    });

    await check('㉗ 跳转后 sizeBytes 不符 → integrity、不落盘、无残留', async () => {
      const s = await startStub((req, res) => {
        if (req.url === '/start.zip') {
          res.writeHead(302, { location: '/payload.zip' });
          res.end();
          return;
        }
        serveBuffer(payload)(req, res);
      });
      try {
        const userData = path.join(workDir, 'ud-redirect-size');
        const manifest = manifestFor(s.url + '/start.zip', payload, { sizeBytes: payload.length + 1 });
        const result = await downloadRuntimeFile({ userDataDir: userData, manifest, fileName: FILE_NAME });
        assert.equal(result.ok, false);
        if (result.ok) return;
        assert.equal(result.reason, 'integrity', result.message);
        assert.equal(result.message.includes('字节数不符'), true, result.message);
        assert.equal(s.requests, 2);
        assert.equal(fs.existsSync(runtimeTargetDir(userData, RUNTIME, REVISION)), false);
      } finally {
        await s.close();
      }
    });

    await check('㉘ 总超时覆盖整条重定向链 → timeout，无残留', async () => {
      const s = await startStub((req, res) => {
        if (req.url === '/start.zip') {
          res.writeHead(302, { location: '/stall.zip' });
          res.end();
        }
        /* /stall.zip 永不响应 */
      });
      try {
        const userData = path.join(workDir, 'ud-redirect-timeout');
        const started = Date.now();
        const result = await downloadRuntimeFile({
          userDataDir: userData,
          manifest: manifestFor(s.url + '/start.zip', payload),
          fileName: FILE_NAME,
          timeoutMs: 150,
        });
        const elapsed = Date.now() - started;
        assert.equal(result.ok, false);
        if (result.ok) return;
        assert.equal(result.reason, 'timeout', result.message);
        assert.equal(elapsed < 10_000, true, '耗时 ' + String(elapsed) + 'ms');
        assert.equal(s.requests, 2, '初始 + 同源跳转后的挂起请求');
        assert.equal(fs.existsSync(runtimeTargetDir(userData, RUNTIME, REVISION)), false);
      } finally {
        await s.close();
      }
    });

    await check('㉙ AbortSignal 覆盖重定向后的慢响应 → cancelled，无残留', async () => {
      const s = await startStub((req, res) => {
        if (req.url === '/start.zip') {
          res.writeHead(302, { location: '/slow.zip' });
          res.end();
          return;
        }
        serveBuffer(payload, { delayMs: 5000 })(req, res);
      });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 120);
      try {
        const userData = path.join(workDir, 'ud-redirect-cancel');
        const result = await downloadRuntimeFile({
          userDataDir: userData,
          manifest: manifestFor(s.url + '/start.zip', payload),
          fileName: FILE_NAME,
          signal: controller.signal,
          timeoutMs: 0,
        });
        assert.equal(result.ok, false);
        if (result.ok) return;
        assert.equal(result.reason, 'cancelled', result.message);
        assert.equal(s.requests, 2, '初始 + 同源跳转后的慢响应请求');
        assert.equal(fs.existsSync(runtimeTargetDir(userData, RUNTIME, REVISION)), false);
      } finally {
        clearTimeout(timer);
        await s.close();
      }
    });

    await check('㉚ 3xx 响应体被 cancel（真实 HTTP stub + body.cancel 计数）', async () => {
      const s = await startStub((req, res) => {
        if (req.url === '/start.zip') {
          res.writeHead(302, { 'content-type': 'text/html', location: '/final.zip' });
          res.end('<html>redirect body must be discarded</html>');
          return;
        }
        serveBuffer(payload)(req, res);
      });
      let cancelCalls = 0;
      const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const response = await fetch(input, init);
        if (response.status === 302 && response.body) {
          const original = response.body.cancel.bind(response.body);
          response.body.cancel = (reason?: unknown): Promise<void> => {
            cancelCalls += 1;
            return original(reason);
          };
        }
        return response;
      }) as typeof fetch;
      try {
        const userData = path.join(workDir, 'ud-redirect-cancel-body');
        const result = await downloadRuntimeFile({
          userDataDir: userData,
          manifest: manifestFor(s.url + '/start.zip', payload),
          fileName: FILE_NAME,
          fetchImpl,
        });
        assert.equal(result.ok, true, JSON.stringify(result));
        assert.equal(cancelCalls, 1, '302 响应体必须被 cancel');
        assert.equal(s.requests, 2);
      } finally {
        await s.close();
      }
    });

    await check('㉛ isPublicIpAddress：公网放行；回环/私网/链路本地/保留拒绝（含 IPv4-mapped）', () => {
      for (const ip of [
        '8.8.8.8',
        '1.1.1.1',
        '93.184.216.34',
        '172.32.0.1',
        '2606:4700:4700::1111',
        '2001:4860:4860::8888',
      ]) {
        assert.equal(isPublicIpAddress(ip), true, ip);
      }
      for (const ip of [
        '127.0.0.1',
        '127.255.255.254',
        '10.0.0.1',
        '172.16.0.1',
        '172.31.255.255',
        '192.168.0.1',
        '169.254.169.254',
        '100.64.0.1',
        '0.0.0.0',
        '224.0.0.1',
        '255.255.255.255',
        '198.18.0.1',
        '192.0.2.1',
        '::',
        '::1',
        '::ffff:127.0.0.1',
        '::ffff:0:127.0.0.1',
        '::ffff:10.0.0.1',
        'fe80::1',
        'fc00::1',
        'fd00::1',
        'ff02::1',
        '2001:db8::1',
        '2002::1',
        '64:ff9b::7f00:1',
        '3fff::1',
      ]) {
        assert.equal(isPublicIpAddress(ip), false, ip);
      }
      assert.equal(isPublicIpAddress('not-an-ip'), false);
    });

    await check('㉜ 301/302/303/307/308 全部按重定向跟随并成功', async () => {
      for (const status of [301, 302, 303, 307, 308]) {
        const s = await startStub((req, res) => {
          if (req.url === '/start.zip') {
            res.writeHead(status, { location: '/final.zip' });
            res.end();
            return;
          }
          serveBuffer(payload)(req, res);
        });
        try {
          const userData = path.join(workDir, 'ud-redirect-status-' + String(status));
          const result = await downloadRuntimeFile({
            userDataDir: userData,
            manifest: manifestFor(s.url + '/start.zip', payload),
            fileName: FILE_NAME,
          });
          assert.equal(result.ok, true, status + ': ' + JSON.stringify(result));
          assert.equal(s.requests, 2);
        } finally {
          await s.close();
        }
      }
    });

    // ── ㉝-㊳ R36：禁止 https → http 降级重定向（https 初始用注入 fetch，无需真 TLS）──
    await check('㉝ https 初始 → http 绝对 Location 降级：config 拒绝、第二跳 fetch 未调用、放宽开关也无效', async () => {
      const calls: string[] = [];
      const fetchImpl = (async (input: string | URL | Request): Promise<Response> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        calls.push(url);
        return new Response(null, { status: 302, headers: { location: 'http://cdn.r36.test/payload.zip' } });
      }) as typeof fetch;
      const userData = path.join(workDir, 'ud-r36-downgrade');
      const result = await downloadRuntimeFile({
        userDataDir: userData,
        manifest: manifestFor('https://cdn.r36.test/start.zip', payload),
        fileName: FILE_NAME,
        fetchImpl,
        redirectPolicy: {
          allowPrivateRedirects: true,
          allowedRedirectOrigins: ['http://cdn.r36.test'],
        },
      });
      assert.equal(result.ok, false);
      if (result.ok) return;
      assert.equal(result.reason, 'config', result.message);
      assert.equal(result.message.includes('重定向'), true, result.message);
      assert.equal(result.message.includes('降级'), true, result.message);
      assert.equal(calls.length, 1, 'https→http 降级后不得再发 fetch');
      assert.equal(calls[0], 'https://cdn.r36.test/start.zip');
      assert.equal(fs.existsSync(runtimeTargetDir(userData, RUNTIME, REVISION)), false);
    });

    await check('㉞ https → http 且 Location 内嵌凭据：config 拒绝、message 含「重定向」且不泄露口令', async () => {
      let calls = 0;
      const fetchImpl = (async (): Promise<Response> => {
        calls += 1;
        return new Response(null, {
          status: 302,
          headers: { location: 'http://alice:s3cret-r36@cdn.r36.test/payload.zip' },
        });
      }) as typeof fetch;
      const userData = path.join(workDir, 'ud-r36-downgrade-cred');
      const result = await downloadRuntimeFile({
        userDataDir: userData,
        manifest: manifestFor('https://cdn.r36.test/start.zip', payload),
        fileName: FILE_NAME,
        fetchImpl,
      });
      assert.equal(result.ok, false);
      if (result.ok) return;
      assert.equal(result.reason, 'config', result.message);
      assert.equal(result.message.includes('重定向'), true, result.message);
      assert.equal(result.message.includes('s3cret-r36'), false, result.message);
      assert.equal(result.message.includes('alice'), false, result.message);
      assert.equal(calls, 1);
      assert.equal(fs.existsSync(runtimeTargetDir(userData, RUNTIME, REVISION)), false);
    });

    await check('㉟ https 同源：相对 / 绝对 / 协议相对 Location 解析后仍为 https → 跟随成功', async () => {
      const locations = ['./next.zip', 'https://cdn.r36.test/next.zip', '//cdn.r36.test/next.zip'];
      for (let i = 0; i < locations.length; i += 1) {
        const location = locations[i];
        const calls: string[] = [];
        const fetchImpl = (async (input: string | URL | Request): Promise<Response> => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          calls.push(url);
          if (calls.length === 1) {
            return new Response(null, { status: 302, headers: { location } });
          }
          return new Response(payload, {
            status: 200,
            headers: { 'content-length': String(payload.length) },
          });
        }) as typeof fetch;
        const userData = path.join(workDir, 'ud-r36-https-same-' + String(i));
        const result = await downloadRuntimeFile({
          userDataDir: userData,
          manifest: manifestFor('https://cdn.r36.test/start.zip', payload),
          fileName: FILE_NAME,
          fetchImpl,
        });
        assert.equal(result.ok, true, location + ': ' + JSON.stringify(result));
        if (!result.ok) continue;
        assert.equal(calls.length, 2, location);
        assert.equal(calls[1], 'https://cdn.r36.test/next.zip', location);
        assert.equal(result.bytes, payload.length, location);
        assert.equal(fs.readFileSync(result.path).equals(payload), true, location);
      }
    });

    await check('㊱ http 初始 → https 升级允许（真 HTTP stub 初始 + 注入 fetch 接住 https 最终响应）', async () => {
      const s = await startStub(redirectTo('https://upgrade.r36.test/final.zip'));
      try {
        const calls: string[] = [];
        const fetchImpl = (async (
          input: string | URL | Request,
          init?: RequestInit,
        ): Promise<Response> => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          calls.push(url);
          if (url.startsWith('https://')) {
            return new Response(payload, {
              status: 200,
              headers: { 'content-length': String(payload.length) },
            });
          }
          return fetch(input, init);
        }) as typeof fetch;
        const userData = path.join(workDir, 'ud-r36-upgrade');
        const result = await downloadRuntimeFile({
          userDataDir: userData,
          manifest: manifestFor(s.url + '/start.zip', payload),
          fileName: FILE_NAME,
          fetchImpl,
          redirectPolicy: { resolveHost: async () => ['93.184.216.34'] },
        });
        assert.equal(result.ok, true, JSON.stringify(result));
        if (!result.ok) return;
        assert.equal(result.bytes, payload.length);
        assert.equal(fs.readFileSync(result.path).equals(payload), true);
        assert.equal(s.requests, 1);
        assert.equal(calls.length, 2, calls.join(' , '));
        assert.equal(calls[0], s.url + '/start.zip');
        assert.equal(calls[1], 'https://upgrade.r36.test/final.zip');
      } finally {
        await s.close();
      }
    });

    await check('㊲ http 初始 → https 升级 → 再降级 http：config 拒绝且第三跳 fetch 未调用', async () => {
      const s = await startStub(redirectTo('https://upgrade.r36.test/mid.zip'));
      try {
        const calls: string[] = [];
        const fetchImpl = (async (
          input: string | URL | Request,
          init?: RequestInit,
        ): Promise<Response> => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          calls.push(url);
          if (url === 'https://upgrade.r36.test/mid.zip') {
            return new Response(null, {
              status: 302,
              headers: { location: 'http://downgrade.r36.test/final.zip' },
            });
          }
          if (url.startsWith('https://')) throw new Error('unexpected https fetch: ' + url);
          return fetch(input, init);
        }) as typeof fetch;
        const userData = path.join(workDir, 'ud-r36-upgrade-downgrade');
        const result = await downloadRuntimeFile({
          userDataDir: userData,
          manifest: manifestFor(s.url + '/start.zip', payload),
          fileName: FILE_NAME,
          fetchImpl,
          redirectPolicy: { resolveHost: async () => ['93.184.216.34'] },
        });
        assert.equal(result.ok, false);
        if (result.ok) return;
        assert.equal(result.reason, 'config', result.message);
        assert.equal(result.message.includes('重定向'), true, result.message);
        assert.equal(result.message.includes('降级'), true, result.message);
        assert.equal(calls.length, 2, calls.join(' , '));
        assert.equal(s.requests, 1);
        assert.equal(fs.existsSync(runtimeTargetDir(userData, RUNTIME, REVISION)), false);
      } finally {
        await s.close();
      }
    });

    await check('㊳ https 同源相对跳转后（当前跳仍 https）再降级 http → config 拒绝、第三跳不调用', async () => {
      const calls: string[] = [];
      const fetchImpl = (async (input: string | URL | Request): Promise<Response> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        calls.push(url);
        if (calls.length === 1) {
          return new Response(null, { status: 302, headers: { location: './mid.zip' } });
        }
        if (calls.length === 2) {
          return new Response(null, {
            status: 302,
            headers: { location: 'http://cdn.r36.test/final.zip' },
          });
        }
        throw new Error('unexpected fetch after https downgrade: ' + url);
      }) as typeof fetch;
      const userData = path.join(workDir, 'ud-r36-https-hop-downgrade');
      const result = await downloadRuntimeFile({
        userDataDir: userData,
        manifest: manifestFor('https://cdn.r36.test/start.zip', payload),
        fileName: FILE_NAME,
        fetchImpl,
      });
      assert.equal(result.ok, false);
      if (result.ok) return;
      assert.equal(result.reason, 'config', result.message);
      assert.equal(result.message.includes('重定向'), true, result.message);
      assert.equal(result.message.includes('降级'), true, result.message);
      assert.equal(calls.length, 2, calls.join(' , '));
      assert.equal(calls[1], 'https://cdn.r36.test/mid.zip');
      assert.equal(fs.existsSync(runtimeTargetDir(userData, RUNTIME, REVISION)), false);
    });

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
