import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import * as fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import express, { type Response } from 'express';
import { initAdminClients } from '../admin-client';
import { pushCallback, setCallbackReplayBackoffBaseMs, startCallbackThread, stopCallbackThread } from '../callback';
import { noteDispatchAttemptSeq } from '../callback-attemptseq';

const attemptSeq = 7;
const token = 'callback-replay-test-token';
const address = '127.0.0.1:8002'; // 仅作执行器身份，HTTP 接收端另以端口 0 监听。

// 子进程只调用产品入口。落盘、读回、元数据更新及清理都由 callback.ts 完成。
async function worker(mode: string, executionId: string): Promise<void> {
  if (!process.env.WORK_DIR || !process.env.ADMIN_API_URL) throw new Error('Missing fixture environment');
  initAdminClients([process.env.ADMIN_API_URL]);
  if (mode === 'persist' || mode === 'probe') {
    if (!executionId) throw new Error('Missing executionId');
    if (mode === 'persist') startCallbackThread();
    await stopCallbackThread();
    noteDispatchAttemptSeq(executionId, attemptSeq);
    pushCallback({ executionId, status: 'success', exitCode: 0, result: { receipt: 'restart-replay' } });
    if (mode === 'persist') return;
  } else if (mode === 'live') {
    // 判实用：线程运行时推入终态回调，走实时发送路径
    // （processCallbacksWithBackoff），不经过停机落盘分支。
    if (!executionId) throw new Error('Missing executionId');
    startCallbackThread();
    noteDispatchAttemptSeq(executionId, attemptSeq);
    pushCallback({ executionId, status: 'success', exitCode: 0, result: { receipt: 'callback-201-failure' } });
    const end = once(process.stdin, 'end');
    process.stdin.resume();
    await end;
    await stopCallbackThread();
    return;
  } else if (mode !== 'replay') {
    throw new Error(`Unknown worker mode: ${mode}`);
  }
  // 只缩短两轮间的等待，保留真实 HTTP、计数器和文件操作。
  setCallbackReplayBackoffBaseMs(0);
  startCallbackThread();
  const end = once(process.stdin, 'end');
  process.stdin.resume();
  await end;
  await stopCallbackThread();
}

function startWorker(workDir: string, adminUrl: string, mode: string, executionId = '') {
  const child = spawn(process.execPath, [
    '-r', require.resolve('ts-node/register/transpile-only'), __filename, mode, executionId,
  ], {
    cwd: path.resolve(__dirname, '../..'),
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_ENV: 'test',
      WORK_DIR: workDir, ADMIN_API_URL: adminUrl, EXECUTOR_ADDRESS: address, EXECUTOR_SHARED_TOKEN: token,
    },
    stdio: 'pipe',
  });
  let output = '';
  const collect = (data: Buffer) => { output = (output + data.toString()).slice(-3000); };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  const done = once(child, 'close').then(([code, signal]) => {
    if (code !== 0) throw new Error(`${mode} exited (${code}, ${signal}): ${output}`);
  });
  // 一旦提前退出，让下一次观察或 finally 收集错误，避免未处理的异步 rejection。
  void done.catch(() => undefined);
  return { child, done, output: () => output };
}

type Worker = ReturnType<typeof startWorker>;

async function waitFor(label: string, probe: () => boolean, run: Worker, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!probe()) {
    if (Date.now() >= deadline || run.child.exitCode !== null || run.child.signalCode !== null) {
      throw new Error(`Did not observe ${label}: ${run.output()}`);
    }
    await delay(20);
  }
}

const direct = require.main === module && path.resolve(process.argv[1] ?? '') === __filename;
if (direct) {
  void worker(process.argv[2], process.argv[3]).catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
} else if (typeof it === 'function') {
  it('replays the stopped process’s terminal callback, keeps both files until ACK, and scans a clean spool on the next boot', async () => {
    const work = fs.mkdtempSync(path.join(tmpdir(), 'acf-callback-restart-'));
    const spool = path.join(work, 'callbacks');
    const runs: Worker[] = [];
    const requests: Array<{ body: unknown; res: Response }> = [];
    const app = express();
    app.use(express.json());
    app.post('/api/executors/token', (_req, res) => { res.json({ token }); });
    app.post('/api/executions/callback', (req, res) => { requests.push({ body: req.body, res }); });
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      function launch(mode: string, id?: string): Worker {
        const run = startWorker(work, url, mode, id);
        runs.push(run);
        return run;
      }
      const id = randomUUID();
      const writer = launch('persist', id);
      await writer.done;
      expect(requests).toHaveLength(0);
      const files = fs.readdirSync(spool).sort();
      const [name] = files;
      expect(name).toMatch(/^callback-.+\.json$/);
      expect(files).toEqual([name, `${name}.meta`]);
      const file = path.join(spool, name);
      const readMeta = () => JSON.parse(fs.readFileSync(`${file}.meta`, 'utf8'));
      const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
      expect(stored).toEqual([expect.objectContaining({
        executionId: id, status: 'success', attemptSeq, exitCode: 0, executorAddress: address,
        result: { receipt: 'restart-replay' },
      })]);
      expect(readMeta()).toMatchObject({ retries: 0, persistedAt: expect.any(Number) });

      const reader = launch('replay');
      await waitFor('first replay', () => requests.length > 0, reader);
      expect(requests[0].body).toEqual(stored);
      requests[0].res.sendStatus(429);
      await waitFor('retry after rejection', () => requests.length > 1, reader);
      expect(requests[1].body).toEqual(stored);
      // 第二个请求已到达，但响应仍在接收端手上。
      expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(stored);
      expect(readMeta()).toMatchObject({ retries: 1, updatedAt: expect.any(Number) });
      requests[1].res.status(201).json({ results: [{ executionId: id, success: true }] });
      await waitFor('payload and sidecar removal', () => fs.readdirSync(spool).length === 0, reader);
      reader.child.stdin.end();
      await reader.done;

      // 对照件经同一落盘入口写入，收到它才算第三个进程真的扫描过同一目录。
      const otherId = randomUUID();
      const next = launch('probe', otherId);
      await waitFor('next boot’s control callback', () => requests.length > 2, next);
      expect(requests[2].body).toEqual([expect.objectContaining({ executionId: otherId, attemptSeq })]);
      requests[2].res.status(201).json({ results: [{ executionId: otherId, success: true }] });
      await waitFor('control file removal', () => fs.readdirSync(spool).length === 0, next);
      next.child.stdin.end();
      await next.done;
      expect(requests).toHaveLength(3); // 原文件收到 429、201，对照件收到 201。
      expect(new Set(runs.map(run => run.child.pid)).size).toBe(3);
    } finally {
      for (const { child } of runs) {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
      await Promise.allSettled(runs.map(run => run.done));
      server.closeAllConnections();
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
      fs.rmSync(work, { recursive: true, force: true }); // 仅删除上方 mkdtempSync 返回的本次目录。
    }
  }, 60_000);

  // ---------------------------------------------------------------------------
  // 高风险点修复后的回归判实（只改本 spec + callback.ts）：
  // 中台在逐项业务失败时仍回 HTTP 201（Nest POST 默认）+ 信封
  // `{code,message,data:{results:[{executionId,success:false,error}]}}`；
  // 既有回环夹具是顶层 `{results}`，两种都要认。doCallback 2xx 后必须读回包：
  // 任一 success===false ⇒ 整批返回 false（保留 spool/meta 并按既有退避重投）；
  // 全部成功 / 空 / 不可解析 ⇒ 沿用 2xx 成功。单文件是重投原子单位，不按项拆分，
  // stale-attempt 显式 success:true 仍代表停止重试（语义不变）。
  function startCallbackRecorder(requests: Array<{ body: unknown; res: Response }>) {
    const app = express();
    app.use(express.json());
    app.post('/api/executors/token', (_req, res) => { res.json({ token }); });
    app.post('/api/executions/callback', (req, res) => { requests.push({ body: req.body, res }); });
    return app.listen(0, '127.0.0.1');
  }

  async function cleanup(work: string, runs: Worker[], server: ReturnType<express.Express['listen']>) {
    for (const { child } of runs) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    await Promise.allSettled(runs.map(run => run.done));
    server.closeAllConnections();
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(work, { recursive: true, force: true }); // 仅删除本次 mkdtempSync 目录。
  }

  const successResults = (body: unknown, success: boolean) => ({
    results: (body as Array<{ executionId: string }>).map(item => ({
      executionId: item.executionId, success,
    })),
  });
  const wrappedSuccess = (body: unknown) => ({ code: 0, message: 'ok', data: successResults(body, true) });

  it('JUDGMENT A (replay): 201 + results[].success=false keeps the payload and re-sends; eventual success clears it', async () => {
    const work = fs.mkdtempSync(path.join(tmpdir(), 'acf-cb-201fail-replay-'));
    const spool = path.join(work, 'callbacks');
    const runs: Worker[] = [];
    const requests: Array<{ body: unknown; res: Response }> = [];
    const server = startCallbackRecorder(requests);
    try {
      await once(server, 'listening');
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const id = randomUUID();
      const writer = startWorker(work, url, 'persist', id);
      runs.push(writer);
      await writer.done;

      const reader = startWorker(work, url, 'replay');
      runs.push(reader);
      await waitFor('first replay', () => requests.length > 0, reader);
      expect(requests[0].body).toEqual([expect.objectContaining({ executionId: id })]);
      // HTTP 201 + 顶层 results（兼容夹具）+ 逐项 success=false。
      requests[0].res.status(201).json({
        results: [{ executionId: id, success: false, error: 'Execution not found' }],
      });

      await waitFor('retry after 201 success=false', () => requests.length > 1, reader);
      expect(requests[1].body).toEqual(requests[0].body);
      const name = fs.readdirSync(spool).find(f => /^callback-.+\.json$/.test(f));
      expect(name).toBeDefined(); // 文件保留，未被当成成功删除。
      expect(JSON.parse(fs.readFileSync(path.join(spool, name!), 'utf8'))).toEqual(requests[0].body);
      expect(JSON.parse(fs.readFileSync(path.join(spool, `${name!}.meta`), 'utf8')))
        .toMatchObject({ retries: 1, updatedAt: expect.any(Number) });

      requests[1].res.status(201).json({ results: [{ executionId: id, success: true }] });
      await waitFor('payload removed after eventual success', () => fs.readdirSync(spool).length === 0, reader);
      reader.child.stdin.end();
      await reader.done;
      expect(requests).toHaveLength(2);
    } finally {
      await cleanup(work, runs, server);
    }
  }, 60_000);

  it('JUDGMENT B (live): 201 + wrapped results[].success=false keeps retrying and falls back to disk', async () => {
    const work = fs.mkdtempSync(path.join(tmpdir(), 'acf-cb-201fail-live-'));
    const spool = path.join(work, 'callbacks');
    const runs: Worker[] = [];
    const requests: Array<{ body: unknown; res: Response }> = [];
    const server = startCallbackRecorder(requests);
    try {
      await once(server, 'listening');
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const id = randomUUID();
      const run = startWorker(work, url, 'live', id);
      runs.push(run);
      for (let attempt = 0; attempt < 5; attempt++) {
        await waitFor(`live attempt ${attempt + 1}`, () => requests.length > attempt, run, 30_000);
        expect(requests[attempt].body).toEqual([expect.objectContaining({ executionId: id })]);
        // 生产信封：{code,message,data:{results:[success:false]}}，HTTP 201。
        requests[attempt].res.status(201).json({
          code: 0, message: 'ok',
          data: { results: [{ executionId: id, success: false, error: 'Execution not found' }] },
        });
      }
      await waitFor('disk fallback after 5 failed attempts',
        () => fs.readdirSync(spool).some(f => /^callback-.+\.json$/.test(f)), run, 30_000);
      const files = fs.readdirSync(spool);
      const name = files.find(f => /^callback-.+\.json$/.test(f))!;
      expect(JSON.parse(fs.readFileSync(path.join(spool, name), 'utf8')))
        .toEqual([expect.objectContaining({ executionId: id })]);
      expect(requests.length).toBeGreaterThanOrEqual(5); // 5 次实时重试都未被 201 骗停。
      run.child.stdin.end();
      await run.done;
    } finally {
      await cleanup(work, runs, server);
    }
  }, 90_000);

  it('JUDGMENT C (mixed results): one false in the batch re-sends the whole atomic file', async () => {
    const work = fs.mkdtempSync(path.join(tmpdir(), 'acf-cb-201mixed-'));
    const spool = path.join(work, 'callbacks');
    const runs: Worker[] = [];
    const requests: Array<{ body: unknown; res: Response }> = [];
    const server = startCallbackRecorder(requests);
    try {
      await once(server, 'listening');
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const [first, second] = [randomUUID(), randomUUID()];
      // 单个 callback-*.json 携带两条终态：重投原子单位，不按项拆分。
      // 正常路径由 callback.ts 建目录；此处直接放夹具，需自建目录。
      fs.mkdirSync(spool, { recursive: true });
      const name = `callback-${Date.now()}-mixed.json`;
      const payload = [first, second].map(executionId => ({
        executionId, status: 'success', exitCode: 0, attemptSeq, executorAddress: address,
        result: { receipt: 'mixed' },
      }));
      fs.writeFileSync(path.join(spool, name), JSON.stringify(payload));
      fs.writeFileSync(path.join(spool, `${name}.meta`), JSON.stringify({ retries: 0, persistedAt: Date.now() }));

      const reader = startWorker(work, url, 'replay');
      runs.push(reader);
      await waitFor('mixed replay', () => requests.length > 0, reader);
      expect(requests[0].body).toEqual(payload);
      // 一项成功、一项业务失败 → 整批判失败。
      requests[0].res.status(201).json({
        results: [
          { executionId: first, success: true },
          { executionId: second, success: false, error: 'Execution not found' },
        ],
      });
      await waitFor('whole batch retried', () => requests.length > 1, reader);
      expect(requests[1].body).toEqual(payload); // 两条都重投（幂等由中台保证）。
      expect(fs.readdirSync(spool)).toContain(name); // 文件未删。
      requests[1].res.status(201).json({
        results: payload.map(p => ({ executionId: p.executionId, success: true })),
      });
      await waitFor('batch cleared after all-success', () => fs.readdirSync(spool).length === 0, reader);
      reader.child.stdin.end();
      await reader.done;
      expect(requests).toHaveLength(2);
    } finally {
      await cleanup(work, runs, server);
    }
  }, 60_000);

  it('JUDGMENT D (wrapped envelope): 201 + {code,message,data:{results:[success:true]}} clears the payload', async () => {
    const work = fs.mkdtempSync(path.join(tmpdir(), 'acf-cb-201wrap-'));
    const spool = path.join(work, 'callbacks');
    const runs: Worker[] = [];
    const requests: Array<{ body: unknown; res: Response }> = [];
    const server = startCallbackRecorder(requests);
    try {
      await once(server, 'listening');
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const id = randomUUID();
      const writer = startWorker(work, url, 'persist', id);
      runs.push(writer);
      await writer.done;
      const reader = startWorker(work, url, 'replay');
      runs.push(reader);
      await waitFor('wrapped replay', () => requests.length > 0, reader);
      requests[0].res.status(201).json(wrappedSuccess(requests[0].body));
      await waitFor('payload removed on wrapped success', () => fs.readdirSync(spool).length === 0, reader);
      await delay(400); // 成功路径不应再重投。
      expect(requests).toHaveLength(1);
      reader.child.stdin.end();
      await reader.done;
    } finally {
      await cleanup(work, runs, server);
    }
  }, 60_000);
}
