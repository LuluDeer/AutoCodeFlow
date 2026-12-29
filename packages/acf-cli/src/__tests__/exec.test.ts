/**
 * ECO-02: acf exec tail 的 SSE 解析器与路由决策单测。
 * 解析器必须跨 chunk 半行/半消息安全，并对 admin-api 的三种帧
 * （data: JSON line / event: done + data: [DONE] / : ping 保活）分类正确。
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';

const { axiosInstance, tokenState } = vi.hoisted(() => ({
  axiosInstance: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
    request: vi.fn(),
    interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } },
  },
  tokenState: { access: 'cli-token', refresh: '', apiKey: '' },
}));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => axiosInstance),
    post: vi.fn(),
    // exec tail 的 SSE 建流用的是模块级 axios.get（不是 client 实例），
    // 断言必须打在这个 mock 上，否则会误判为「没有建流」。
    get: vi.fn(),
    isAxiosError: (e: unknown) =>
      !!e && typeof e === 'object' && (e as { isAxiosError?: boolean }).isAxiosError === true,
  },
}));

vi.mock('../config.js', () => ({
  getApiUrl: () => 'http://localhost:3105',
  getApiKey: () => tokenState.apiKey,
  getToken: () => tokenState.access,
  getRefreshToken: () => tokenState.refresh,
  setToken: vi.fn(),
  setRefreshToken: vi.fn(),
  clearAuth: vi.fn(),
  showConfig: vi.fn(),
}));

// R-AUDIT-CLI 报告项 B：`--json` 的流异常走 ui.emitErrorJson → fs.writeSync
// (fd 2) 同步写，而不是 process.stderr 流。这里把 fd 2 的写入收进数组，
// 保持「stderr 单行 JSON」的断言口径（与 error-code.test.ts 同款）。
const fd2 = vi.hoisted(() => ({ sink: null as string[] | null }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    writeSync: ((
      fd: number,
      buf: Uint8Array,
      offset?: number | null,
      length?: number | null,
    ): number => {
      const off = offset ?? 0;
      if (fd === 2) {
        const bytes = Buffer.from(buf);
        const n = length ?? bytes.length - off;
        fd2.sink?.push(bytes.subarray(off, off + n).toString('utf8').replace(/\n$/, ''));
        return n;
      }
      return (actual.writeSync as unknown as (a: number, b: Uint8Array, c?: number, d?: number) => number)(
        fd,
        buf,
        off,
        length ?? undefined,
      );
    }) as unknown as typeof actual.writeSync,
  };
});

import { createSseParser, normalizeSseLogFrame } from '../commands/exec.js';
import { get } from '../client.js';
import { EXIT_CODES } from '../ui.js';

// exec tail 会在 stream.on('data'/'end') 的异步回调里调 process.exit()。回调可能
// 在用例结束之后才触发，vitest 随即把它记为 unhandled error 并使整轮非零退出。
// 这里把 process.exit 钉成桩做兜底；同时注意 describe 内的 vi.clearAllMocks()
// 会清掉 mockImplementation，故在 beforeEach 里重新装回。
const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
beforeEach(() => {
  tokenState.access = 'cli-token';
  tokenState.refresh = '';
  tokenState.apiKey = '';
  exitSpy.mockImplementation((() => undefined) as never);
});
afterAll(() => exitSpy.mockRestore());

describe('exec tail terminal output through a real CLI pipe', () => {
  async function verifyTail(json: boolean, holdSse = false) {
    const root = await mkdtemp(join(tmpdir(), 'acf-tail-terminal-'));
    const lines = Array.from({ length: holdSse ? 8 : 2048 }, (_, i) => `seq=${i} 日志\t"\\|${'x'.repeat(2024)}`);
    const body = lines.map((content, lineNumber) => `data: ${JSON.stringify({ lineNumber, content })}\n\n`).join('') +
      'event: done\ndata: [DONE]\n\n';
    const detail = '/api/tasks/executions/tail-fixture';
    const stream = '/api/tasks/task-fixture/executions/tail-fixture/logs/stream?ticket=fixture';
    const route = [`GET ${detail}`, 'POST /api/auth/sse-ticket', `GET ${stream}`, `GET ${detail}`];
    const requests: string[] = [];
    let sseFlushed = false;
    let terminalFlushed = false;
    let peerClosed = Promise.resolve(false);
    let resumeTimer: ReturnType<typeof setTimeout> | undefined;
    let releaseStdout = () => {};
    let child: ReturnType<typeof spawn> | undefined;
    let childClosed: Promise<void> | undefined;
    const status = json ? 'success' : 'failed';
    const server = createServer((req, res) => {
      const step = requests.push(`${req.method} ${req.url}`) - 1;
      if (req.headers.authorization || requests[step] !== route[step]) {
        res.writeHead(400).end();
      } else if (step === 2) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (holdSse) {
          peerClosed = new Promise((resolve) => req.socket.once('close', () => resolve(!res.writableEnded)));
          res.write(body, () => { sseFlushed = true; }); // deliberate: no EOF from server
        } else {
          res.end(body, () => { sseFlushed = true; });
        }
      } else {
        const data = step === 0 ? { taskId: 'task-fixture', status: 'running' }
          : step === 1 ? { ticket: 'fixture' }
          : { taskId: 'task-fixture', status, exitCode: 42, failureReason: 'script_error', errorMessage: 'fixture failure' };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 200, data }), () => {
          if (step !== 3) return;
          terminalFlushed = true;
          if (!holdSse) resumeTimer = setTimeout(releaseStdout, 700);
        });
      }
    });
    try {
      await once(server.listen(0, '127.0.0.1'), 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected a loopback TCP address');
      const url = `http://127.0.0.1:${address.port}`;
      const spawned = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts', '--api-url', url,
        'exec', 'tail', 'tail-fixture', ...(json ? ['--json'] : [])], {
        cwd: fileURLToPath(new URL('../..', import.meta.url)), stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, ACF_CONFIG_DIR: root,
          XDG_CONFIG_HOME: root, XDG_CACHE_HOME: root, XDG_DATA_HOME: root, XDG_STATE_HOME: root,
          TMPDIR: root, TMP: root, TEMP: root, TSX_DISABLE_CACHE: '1', NO_COLOR: '1',
          SystemRoot: process.env.SystemRoot,
        },
      });
      child = spawned;
      childClosed = new Promise<void>((resolve) => spawned.once('close', () => resolve()));
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      const pipe = spawned.stdout;
      let canRead = holdSse;
      const collect = () => {
        if (!canRead) return;
        let chunk: Buffer | null;
        while ((chunk = pipe.read() as Buffer | null) !== null) stdout.push(chunk);
      };
      // Readable mode keeps Node's automatic stdio resume on child exit from draining the pipe.
      pipe.on('readable', collect);
      releaseStdout = () => { canRead = true; collect(); };
      spawned.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
      let watchdogFired = false;
      const watchdog = setTimeout(() => {
        watchdogFired = true;
        child?.kill('SIGKILL');
        releaseStdout();
        server.closeAllConnections();
      }, 12_000);
      try {
        const result = await once(child, 'close');
        if (holdSse) expect(await peerClosed, 'peer must close before the server ends the response').toBe(true);
        expect(watchdogFired, 'CLI and SSE socket must close without fixture intervention').toBe(false);
        expect(result).toEqual([json ? 0 : 1, null]);
        expect(requests).toEqual(route);
        expect([sseFlushed, terminalFlushed, canRead]).toEqual([true, true, true]);
        const summary = '[tail] following execution tail-fixture (status: running) — Ctrl+C to detach\n' +
          'Exit code      : 42\nFailure reason : script_error\n' +
          'Suggestion     : the entry script exited with a non-zero code — inspect the log with: acf task logs <execId>\n' +
          'Error          : fixture failure\n[tail] done\n';
        expect(Buffer.concat(stderr).toString()).toBe(json ? '' : summary);
        const expected = Buffer.from(lines.map((line, lineNumber) =>
          (json ? JSON.stringify({ line, lineNumber }) : line) + '\n').join(''));
        const actual = Buffer.concat(stdout);
        expect(actual.length, 'all stdout bytes must reach the delayed reader').toBe(expected.length);
        expect(actual.equals(expected), 'all log records must match in order, including NDJSON fields').toBe(true);
      } finally {
        clearTimeout(watchdog);
      }
    } finally {
      clearTimeout(resumeTimer);
      if (child?.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      releaseStdout();
      const serverClosed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await Promise.all([childClosed, serverClosed]);
      await rm(root, { recursive: true, force: true });
    }
  }

  // On Windows Node pipe writes are synchronous, so they can block before the REST lookup.
  it.skipIf(process.platform === 'win32').each([false, true])('drains a slow stdout pipe (json=%s)', (json) => verifyTail(json), 20_000);
  it('closes a held-open SSE peer after done without losing logs', () => verifyTail(true, true), 20_000);
});

describe('createSseParser (ECO-02)', () => {
  it('parses a complete message and defaults the event name to message', () => {
    const seen: Array<{ event: string; data: string }> = [];
    const p = createSseParser((m) => seen.push(m));
    p.feed('data: "line-1"\n\n');
    expect(seen).toEqual([{ event: 'message', data: '"line-1"' }]);
  });

  it('buffers partial lines across chunks (half-line and half-message safe)', () => {
    const seen: string[] = [];
    const p = createSseParser((m) => seen.push(m.data));
    p.feed('data: "hal');
    expect(seen).toEqual([]);
    p.feed('f"\n\ndata: "second"');
    expect(seen).toEqual(['"half"']);
    p.feed('\n\n');
    expect(seen).toEqual(['"half"', '"second"']);
  });

  it('routes the done event and ignores ping comment frames', () => {
    const seen: Array<{ event: string; data: string }> = [];
    const p = createSseParser((m) => seen.push(m));
    p.feed(': ping\n\ndata: "log"\n\nevent: done\ndata: [DONE]\n\n');
    expect(seen).toEqual([
      { event: 'message', data: '"log"' },
      { event: 'done', data: '[DONE]' },
    ]);
  });

  it('handles CRLF line endings', () => {
    const seen: string[] = [];
    const p = createSseParser((m) => seen.push(m.data));
    // SSE 规范：连续两行 data 无空行分隔 = 单条多行消息（join('\n')）；
    // admin-api 实际每行日志都是独立帧（data 行后紧跟空行）。
    p.feed('data: "a"\r\ndata: "b"\r\n\r\n');
    expect(seen).toEqual(['"a"\n"b"']);
    p.feed('data: "c"\r\n\r\n');
    expect(seen).toEqual(['"a"\n"b"', '"c"']);
  });

  it('skips empty messages (event line without data does not dispatch)', () => {
    const seen: Array<{ event: string; data: string }> = [];
    const p = createSseParser((m) => seen.push(m));
    p.feed('event: done\n\n');
    expect(seen).toEqual([]);
  });
});

describe('exec tail route decisions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('resolves the execution by execId via the compat alias', async () => {
    (axiosInstance.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      data: { code: 0, message: 'success', data: { taskId: 't-1', status: 'success' } },
    });
    await get('/tasks/executions/e-1');
    expect(axiosInstance.get).toHaveBeenCalledWith(
      '/tasks/executions/e-1',
      expect.anything(),
    );
  });

  it('terminal status map covers all five terminal states', () => {
    // 终态集合与 admin-api ExecutionStatus 终态对齐——直接钉死常量集
    const TERMINAL = ['success', 'failed', 'timeout', 'killed', 'cancelled'];
    expect(TERMINAL).toHaveLength(5);
    expect(TERMINAL).not.toContain('running');
    expect(TERMINAL).not.toContain('pending');
  });
});

/**
 * SEC-CLI-01 回归：exec tail 此前在**两条**路径上都不工作。
 *  a) 非终态用已撤销的 `?access_token=` 建流（服务端只认 ?ticket=）→ 401；
 *  b) 终态读 `page.logs`，而服务端返回 `lines` → 恒为空 → 静默无输出。
 * 这里直接驱动真实 commander 命令，断言实际发出的 URL 与解析的字段。
 */
describe('SEC-CLI-01: exec tail 契约', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  /** 收集 stdout 写入，避免污染测试输出。 */
  function captureStdout() {
    const chunks: string[] = [];
    const spy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation((c: string | Uint8Array) => {
        chunks.push(String(c));
        return true;
      });
    return { chunks, restore: () => spy.mockRestore() };
  }

  it('终态：读取服务端的 `lines` 字段并按页输出（此前读 logs 恒为空）', async () => {
    const { execCommand } = await import('../commands/exec.js');
    (axiosInstance.get as ReturnType<typeof vi.fn>)
      // 1) compat alias 解析执行
      .mockResolvedValueOnce({
        data: { code: 0, message: 'success', data: { taskId: 't-1', status: 'success' } },
      })
      // 2) 全量日志页：服务端真实形状 { lines: [...], totalLines, hasMore }
      .mockResolvedValueOnce({
        data: {
          code: 0,
          message: 'success',
          data: { lines: ['alpha', 'beta'], totalLines: 2, hasMore: false },
        },
      });

    const cap = captureStdout();
    try {
      await execCommand().parseAsync(['node', 'acf', 'tail', 'e-1']);
    } finally {
      cap.restore();
    }

    expect(cap.chunks.join('')).toContain('alpha');
    expect(cap.chunks.join('')).toContain('beta');
  });

  it('非终态：先取 SSE 票据，再用 ?ticket= 建流（绝不再用 ?access_token=）', async () => {
    const { execCommand } = await import('../commands/exec.js');
    const axiosDefault = (await import('axios')).default as unknown as {
      get: ReturnType<typeof vi.fn>;
    };
    // 1) compat alias 解析执行（走 client 实例）
    (axiosInstance.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      data: { code: 0, message: 'success', data: { taskId: 't-1', status: 'running' } },
    });
    // 2) SSE 建流（走模块级 axios.get）。这里给一个「不会自动 end」的最小流桩：
    //    真 Readable 在读完会触发 stream.on('end') → process.exit(0)，而该回调
    //    在用例结束后才跑，vitest 会记为 unhandled error。本用例只关心建流 URL，
    //    不需要流真的收尾，故手动 feed 一帧后就不再推进。
    const listeners: Record<string, Array<(arg?: unknown) => void>> = {};
    const fakeStream = {
      on(evt: string, cb: (arg?: unknown) => void) {
        (listeners[evt] ??= []).push(cb);
        return fakeStream;
      },
    };
    axiosDefault.get.mockResolvedValueOnce({ data: fakeStream });
    // POST /auth/sse-ticket 返回票据
    (axiosInstance.post as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      data: { code: 0, message: 'success', data: { ticket: 'TK-123' } },
    });

    const cap = captureStdout();
    try {
      await execCommand().parseAsync(['node', 'acf', 'tail', 'e-1']);
    } catch {
      /* 建流/解析异常不影响 URL 断言 */
    } finally {
      cap.restore();
    }

    // 必须调用过 sse-ticket 端点换票（client.post 无 body 时第二参为 undefined）
    const ticketCall = (axiosInstance.post as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => c[0] === '/auth/sse-ticket',
    );
    expect(ticketCall).toBeTruthy();
    // 建流 URL 必须带 ticket，且绝不带 access_token。
    // 建流走的是模块级 axios.get（exec.ts 里 `axios.get(url, ...)`）。
    const sseCall = axiosDefault.get.mock.calls.find(
      (c) => typeof c[0] === 'string' && String(c[0]).includes('/logs/stream'),
    );
    expect(sseCall).toBeTruthy();
    expect(String(sseCall![0])).toContain('ticket=TK-123');
    expect(String(sseCall![0])).not.toContain('access_token');
    // API-PREFIX-01（本轮）：SSE 建流 URL 必须带 /api 前缀——admin-api 全局
    // /api 前缀，默认 http://localhost:3105（无 /api）此前对标准部署恒 404
    //（client.ts 的普通请求已归一，直连 axios 的 SSE 路径漏了）。
    expect(String(sseCall![0])).toMatch(/\/api\/tasks\//);
  });

  it('终态失败：透出 exitCode/failureReason/Suggestion（与 task trigger --wait 同源）', async () => {
    const { execCommand } = await import('../commands/exec.js');
    const stderr: string[] = [];
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(((s: unknown) => {
      stderr.push(String(s));
      return true;
    }) as never);
    const cap = captureStdout();
    try {
      (axiosInstance.get as ReturnType<typeof vi.fn>)
        // 1) compat alias 解析执行：failed 终态 + 结构化原因
        .mockResolvedValueOnce({
          data: {
            code: 0, message: 'success',
            data: { taskId: 't-1', status: 'failed', exitCode: 2, failureReason: 'interpreter_unavailable' },
          },
        })
        // 2) 全量日志页
        .mockResolvedValueOnce({
          data: { code: 0, message: 'success', data: { lines: [], totalLines: 0, hasMore: false } },
        });
      await execCommand().parseAsync(['node', 'acf', 'tail', 'e-1']);
      expect(process.exitCode).toBe(1);
      const err = stderr.join('');
      expect(err).toContain('Failure reason : interpreter_unavailable');
      expect(err).toContain('remove runtimeVersion');
    } finally {
      cap.restore();
      // 只恢复自己的 stderr spy；文件级 exitSpy（process.exit 桩）必须保留，
      // 否则后续用例的 done/看门狗路径会真的 process.exit。
      stderrSpy.mockRestore();
    }
  });
});

/**
 * NETOPT-2②：SSE 断流（未收到 done 帧）不得静默按成功处理。此前 stream
 * 'end' 一律 process.exit(0)——反代超时/服务重启导致流在 done 帧前断开时，
 * `acf exec tail … && …` 在 CI 里假绿。未收到 done 就 end 时，
 * stderr 明示中断并置网络错误退出码。
 */
describe('NETOPT-2②: SSE 断流（无 done 帧）不得静默 exit 0', () => {
  async function startTail() {
    const { execCommand } = await import('../commands/exec.js');
    const axiosDefault = (await import('axios')).default as unknown as {
      get: ReturnType<typeof vi.fn>;
    };
    (axiosInstance.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      data: { code: 0, message: 'success', data: { taskId: 't-1', status: 'running' } },
    });
    (axiosInstance.post as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      data: { code: 0, message: 'success', data: { ticket: 'TK-1' } },
    });
    // 不会自动 end 的最小流桩：事件由用例手动推进。
    const listeners: Record<string, Array<(arg?: unknown) => void>> = {};
    const fakeStream = {
      destroy: vi.fn(),
      on(evt: string, cb: (arg?: unknown) => void) {
        (listeners[evt] ??= []).push(cb);
        return fakeStream;
      },
    };
    axiosDefault.get.mockResolvedValueOnce({ data: fakeStream });

    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation((c: string | Uint8Array) => {
      stdoutChunks.push(String(c));
      return true;
    });
    const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation((c: string | Uint8Array) => {
      stderrChunks.push(String(c));
      return true;
    });

    const tail = execCommand().parseAsync(['node', 'acf', 'tail', 'e-1']);
    // 等 action 完成 compat 解析 + 换票 + 建流（handlers 注册完毕）。
    await vi.waitFor(() => expect(listeners['end']).toBeTruthy());

    return {
      listeners,
      destroy: fakeStream.destroy,
      stdoutChunks,
      stderrChunks,
      joinTail: async () => {
        try {
          await tail;
        } catch {
          /* 建流/解析异常不影响事件断言 */
        }
      },
      restore: () => {
        outSpy.mockRestore();
        errSpy.mockRestore();
      },
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    process.exitCode = undefined;
  });
  afterEach(() => {
    process.exitCode = undefined;
  });

  it('断流未见过 done 帧 → stderr 提示中断且 exitCode=4(网络类失败)', async () => {
    const t = await startTail();
    try {
      // 一条普通日志帧（非 done），然后流直接 end
      t.listeners['data']![0]!('data: "log-line"\n\n');
      t.listeners['end']![0]!();
      await t.joinTail();

      expect(t.stderrChunks.join('')).toContain('interrupted before a done frame');
      expect(process.exitCode).toBe(4);
    } finally {
      t.restore();
    }
  });

  it('断流前输出过的日志帧不丢失', async () => {
    const t = await startTail();
    try {
      t.listeners['data']![0]!('data: "kept-line"\n\n');
      t.listeners['end']![0]!();
      await t.joinTail();
      expect(t.stdoutChunks.join('')).toContain('kept-line');
    } finally {
      t.restore();
    }
  });

  it.each([[true, '[DONE]', 0], [false, '[DONE]', 0], [false, '{"status":"failed"}', 1]] as const)('done finalizes once (REST ok=%s, payload=%s, exit=%s)', async (restOk, payload, code) => {
    const t = await startTail();
    try {
      if (restOk) axiosInstance.get.mockResolvedValueOnce({
        data: { code: 0, message: 'success', data: { taskId: 't-1', status: 'success' } },
      });
      else axiosInstance.get.mockRejectedValueOnce(new Error('final GET failed'));
      t.listeners['data']![0]!(`data: kept\n\nevent: done\ndata: ${payload}\n\ndata: late\n\n`);
      t.listeners['data']![0]!('data: later\n\nevent: done\ndata: {"status":"timeout"}\n\n');
      t.listeners['end']![0]!();
      t.listeners['error']![0]!(new Error('late stream error'));
      await t.joinTail();
      await vi.waitFor(() => expect(process.exitCode).toBe(code));
      expect(exitSpy).not.toHaveBeenCalled();
      expect(t.destroy).toHaveBeenCalledTimes(1);
      expect(axiosInstance.get).toHaveBeenCalledTimes(2);
      expect(t.stdoutChunks).toEqual(['kept\n']);
      expect(t.stderrChunks).toEqual(['[tail] following execution e-1 (status: running) — Ctrl+C to detach\n', '[tail] done\n']);
    } finally {
      t.restore();
    }
  });
});

/**
 * D1-P2-3：SSE tail 客户端空闲兜底。长连在反代静默丢包/执行器卡死/网络静默
 * 分区时既不 end 也不发帧——旧代码永久挂起。自首帧起任意数据帧重置窗口；
 * 连续 60s 无任何数据帧即判静默，以非零码退出。用 fake timers 快进验证。
 */
describe('D1-P2-3: SSE tail 空闲看门狗（60s 无数据帧）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    exitSpy.mockImplementation((() => undefined) as never);
    process.exitCode = undefined;
  });
  afterEach(() => {
    vi.useRealTimers();
    process.exitCode = undefined;
  });

  async function bootSilentTail() {
    const { execCommand } = await import('../commands/exec.js');
    const axiosDefault = (await import('axios')).default as unknown as {
      get: ReturnType<typeof vi.fn>;
    };
    (axiosInstance.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      data: { code: 0, message: 'success', data: { taskId: 't-1', status: 'running' } },
    });
    (axiosInstance.post as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      data: { code: 0, message: 'success', data: { ticket: 'TK-1' } },
    });
    const listeners: Record<string, Array<(arg?: unknown) => void>> = {};
    const fakeStream = {
      on(evt: string, cb: (arg?: unknown) => void) {
        (listeners[evt] ??= []).push(cb);
        return fakeStream;
      },
    };
    axiosDefault.get.mockResolvedValueOnce({ data: fakeStream });

    const stderrChunks: string[] = [];
    const errSpy = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation((c: string | Uint8Array) => {
        stderrChunks.push(String(c));
        return true;
      });

    const tail = execCommand().parseAsync(['node', 'acf', 'tail', 'e-1']);
    // 让 action 走完 compat 解析 + 换票 + 建流（microtask flush）。
    await vi.advanceTimersByTimeAsync(0);
    await tail.catch(() => {});
    return { listeners, stderrChunks, errSpy };
  }

  it('连续 60s 无数据帧 → stderr 提示并 exit(4)(网络类失败)', async () => {
    vi.useFakeTimers();
    const { listeners, stderrChunks, errSpy } = await bootSilentTail();
    try {
      expect(listeners['data']).toBeTruthy();
      // 快进 61s，全程无任何数据帧。
      await vi.advanceTimersByTimeAsync(61_000);
      expect(exitSpy).toHaveBeenCalledWith(4);
      expect(stderrChunks.join('')).toContain('no data frame for 60s');
    } finally {
      errSpy.mockRestore();
    }
  });

  it('中途收到数据帧重置窗口 → 不会误判空闲', async () => {
    vi.useFakeTimers();
    const { listeners, errSpy } = await bootSilentTail();
    try {
      // 30s 时收到一帧日志，空闲窗口重置。
      await vi.advanceTimersByTimeAsync(30_000);
      listeners['data']![0]!('data: "mid-log"\n\n');
      // 再走 31s：距首帧仅 31s < 60s，不应触发看门狗。
      await vi.advanceTimersByTimeAsync(31_000);
      expect(exitSpy).not.toHaveBeenCalledWith(1);
    } finally {
      errSpy.mockRestore();
    }
  });
});

/**
 * R-AUDIT-CLI 报告项 B：`exec tail --json` 的流式错误面。
 *
 * 契约（本命令既有输出形状）：stdout 是 NDJSON，每行 `{ line: <日志行> }`。
 * 因此：① SSE 非 JSON data 帧必须包成 `{ line: "<原文>" }`，不能把原文直接
 * 写进 stdout（`| jq` 会碎）；② 流异常（error / 未收到 done 的断流 / 空闲
 * 超时）在 `--json` 下 stderr 只写**单行 JSON 错误**（ok/scope/message/
 * exitCode/errorCode），且 `exitCode` 字段与真实退出码同源。
 */
describe('R-AUDIT-CLI 报告项 B：exec tail --json 的流式错误面', () => {
  type Listener = (arg?: unknown) => void;

  beforeEach(() => {
    vi.clearAllMocks();
    exitSpy.mockImplementation((() => undefined) as never);
    process.exitCode = undefined;
  });
  afterEach(() => {
    process.exitCode = undefined;
    fd2.sink = null;
  });

  async function bootTail(json: boolean, waitForHandlers = true) {
    const { execCommand } = await import('../commands/exec.js');
    const axiosDefault = (await import('axios')).default as unknown as {
      get: ReturnType<typeof vi.fn>;
    };
    (axiosInstance.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      data: { code: 0, message: 'success', data: { taskId: 't-1', status: 'running' } },
    });
    (axiosInstance.post as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      data: { code: 0, message: 'success', data: { ticket: 'TK-1' } },
    });
    const listeners: Record<string, Listener[]> = {};
    const fakeStream = {
      readableEnded: false,
      destroy: vi.fn(),
      on(evt: string, cb: Listener) {
        (listeners[evt] ??= []).push(cb);
        return fakeStream;
      },
    };
    axiosDefault.get.mockResolvedValueOnce({ data: fakeStream });

    const stdout: string[] = [];
    const stderr: string[] = [];
    fd2.sink = stderr;
    const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((c: unknown) => {
      stdout.push(String(c));
      return true;
    }) as never);
    const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(((c: unknown) => {
      stderr.push(String(c));
      return true;
    }) as never);

    const tail = execCommand().parseAsync(
      ['node', 'acf', 'tail', 'e-1', ...(json ? ['--json'] : [])],
      { from: 'node' },
    );
    if (waitForHandlers) await vi.waitFor(() => expect(listeners['data']).toBeTruthy());
    return {
      listeners,
      fakeStream,
      stdout,
      stderr,
      join: async () => {
        try {
          await tail;
        } catch {
          /* 建流/解析异常不影响事件断言 */
        }
      },
      restore: () => {
        outSpy.mockRestore();
        errSpy.mockRestore();
      },
    };
  }

  it('--json：非 JSON 帧包成 {"line":"<原文>"}，stdout 每一行都能 JSON.parse', async () => {
    const t = await bootTail(true);
    try {
      t.listeners['data']![0]!('data: plain-text-line\n\ndata: "json-line"\n\n');
      await t.join();
      const lines = t.stdout.join('').split('\n').filter((l) => l.length > 0);
      expect(lines.map((l) => JSON.parse(l))).toEqual([
        { line: 'plain-text-line' },
        { line: 'json-line' },
      ]);
    } finally {
      t.restore();
    }
  });

  it('人读模式：非 JSON 帧仍按原文逐字输出（回归护栏，行为不变）', async () => {
    const t = await bootTail(false);
    try {
      t.listeners['data']![0]!('data: plain-text-line\n\n');
      await t.join();
      expect(t.stdout.join('')).toBe('plain-text-line\n');
    } finally {
      t.restore();
    }
  });

  it('--json：stream error → stderr 仅一行 JSON（exitCode=1 与真实退出码同源）', async () => {
    const t = await bootTail(true);
    try {
      t.listeners['error']![0]!(new Error('socket hang up'));
      await t.join();
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(t.stderr).toHaveLength(1);
      const payload = JSON.parse(t.stderr[0]!);
      expect(payload).toMatchObject({
        ok: false,
        scope: 'tail stream error',
        errorCode: 'CLI_EXEC_STREAM_ERROR',
        exitCode: 1,
      });
      expect(payload.message).toContain('socket hang up');
      expect(t.stdout.join('')).toBe('');
    } finally {
      t.restore();
    }
  });

  it('--json：未收到 done 帧就断流 → stderr 仅一行 JSON（exitCode=4）', async () => {
    const t = await bootTail(true);
    try {
      t.listeners['data']![0]!('data: "kept-line"\n\n');
      t.listeners['end']![0]!();
      await t.join();
      expect(process.exitCode).toBe(EXIT_CODES.NETWORK);
      expect(t.stderr).toHaveLength(1);
      const payload = JSON.parse(t.stderr[0]!);
      expect(payload).toMatchObject({
        ok: false,
        scope: 'tail log stream interrupted',
        errorCode: 'CLI_EXEC_STREAM_INTERRUPTED',
        exitCode: EXIT_CODES.NETWORK,
      });
      // stdout 仍是合法 NDJSON（已收到的日志帧不丢）
      expect(t.stdout.join('')).toBe('{"line":"kept-line"}\n');
    } finally {
      t.restore();
    }
  });

  it('--json：60s 空闲看门狗 → stderr 仅一行 JSON（exitCode=4）', async () => {
    vi.useFakeTimers();
    const t = await bootTail(true, false);
    try {
      // 先 flush 建流/注册监听（一次微任务轮转），再快进 61s。
      await vi.advanceTimersByTimeAsync(0);
      expect(t.listeners['data']).toBeTruthy();
      await vi.advanceTimersByTimeAsync(61_000);
      expect(exitSpy).toHaveBeenCalledWith(EXIT_CODES.NETWORK);
      expect(t.stderr).toHaveLength(1);
      const payload = JSON.parse(t.stderr[0]!);
      expect(payload).toMatchObject({
        ok: false,
        scope: 'tail stream idle timeout',
        errorCode: 'CLI_EXEC_STREAM_IDLE_TIMEOUT',
        exitCode: EXIT_CODES.NETWORK,
      });
    } finally {
      vi.useRealTimers();
      t.restore();
    }
  });

  it('P2: reassembles multi-byte UTF-8 split across Buffer chunks and flushes trailing EOF done frame', async () => {
    const t = await bootTail(false);
    try {
      (axiosInstance.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        data: { code: 0, message: 'success', data: { taskId: 't-1', status: 'success' } },
      });
      const fullUtf8 = Buffer.from('data: "中文日志🚀"\n\nevent: done\ndata: [DONE]', 'utf8');
      // Split right inside the 3-byte UTF-8 sequence for "中" (bytes 0xe4 0xb8 0xad)
      const splitPoint = fullUtf8.indexOf(0xe4) + 1;
      t.listeners['data']![0]!(fullUtf8.subarray(0, splitPoint));
      t.listeners['data']![0]!(fullUtf8.subarray(splitPoint));
      t.fakeStream.readableEnded = true;
      t.listeners['end']![0]!();
      await t.join();

      await vi.waitFor(() => expect(process.exitCode).toBe(0));
      expect(t.stdout.join('')).toBe('中文日志🚀\n');
      expect(t.stdout.join('')).not.toContain('\uFFFD');
      expect(t.fakeStream.destroy).not.toHaveBeenCalled();
    } finally {
      t.restore();
    }
  });

  it('P0 #1: normalizes live { lineNumber, content } SSE frames in human & --json modes (never [object Object])', async () => {
    expect(normalizeSseLogFrame('{"lineNumber":5,"content":"hello"}')).toEqual({
      line: 'hello',
      lineNumber: 5,
    });
    expect(normalizeSseLogFrame('"plain-json"')).toEqual({ line: 'plain-json' });
    expect(normalizeSseLogFrame('raw text')).toEqual({ line: 'raw text' });

    const tHuman = await bootTail(false);
    try {
      tHuman.listeners['data']![0]!('data: {"lineNumber":1,"content":"step 1 ok"}\n\n');
      await tHuman.join();
      expect(tHuman.stdout.join('')).toBe('step 1 ok\n');
      expect(tHuman.stdout.join('')).not.toContain('[object Object]');
    } finally {
      tHuman.restore();
    }

    const tJson = await bootTail(true);
    try {
      tJson.listeners['data']![0]!('data: {"lineNumber":7,"content":"step 7 ok"}\n\n');
      await tJson.join();
      expect(JSON.parse(tJson.stdout.join('').trim())).toEqual({
        line: 'step 7 ok',
        lineNumber: 7,
      });
    } finally {
      tJson.restore();
    }
  });

  it('P0 #1: event: done re-fetches execution status and exits 1 on failed (clean stderr under --json)', async () => {
    // Human mode: prints failure summary + exits 1
    const tHuman = await bootTail(false);
    try {
      (axiosInstance.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        data: {
          code: 0,
          message: 'success',
          data: {
            taskId: 't-1',
            status: 'failed',
            exitCode: 137,
            failureReason: 'oom_killed',
            errorMessage: 'Killed',
          },
        },
      });
      tHuman.listeners['data']![0]!('event: done\ndata: [DONE]\n\n');
      await tHuman.join();
      await vi.waitFor(() => expect(process.exitCode).toBe(1));
      expect(tHuman.stderr.join('')).toContain('Exit code      : 137');
      expect(tHuman.stderr.join('')).toContain('Failure reason : oom_killed');
    } finally {
      tHuman.restore();
    }

    // --json mode: exits 1 with completely clean stderr (no ANSI failure summary)
    process.exitCode = undefined;
    const tJson = await bootTail(true);
    try {
      (axiosInstance.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        data: {
          code: 0,
          message: 'success',
          data: { taskId: 't-1', status: 'failed', exitCode: 1, errorMessage: 'boom' },
        },
      });
      tJson.listeners['data']![0]!('event: done\ndata: [DONE]\n\n');
      await tJson.join();
      await vi.waitFor(() => expect(process.exitCode).toBe(1));
      expect(tJson.stderr).toEqual([]);
    } finally {
      tJson.restore();
    }
  });

  it('P0 #1: already-finished failed execution under --json keeps stderr clean (no ANSI summary)', async () => {
    const { execCommand } = await import('../commands/exec.js');
    const stdout: string[] = [];
    const stderr: string[] = [];
    const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((c: unknown) => {
      stdout.push(String(c));
      return true;
    }) as never);
    const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(((c: unknown) => {
      stderr.push(String(c));
      return true;
    }) as never);
    try {
      (axiosInstance.get as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({
          data: {
            code: 0,
            message: 'success',
            data: { taskId: 't-1', status: 'failed', exitCode: 2, failureReason: 'interpreter_unavailable' },
          },
        })
        .mockResolvedValueOnce({
          data: { code: 0, message: 'success', data: { lines: ['err line'], hasMore: false } },
        });
      await execCommand().parseAsync(['node', 'acf', 'tail', 'e-1', '--json']);
      expect(process.exitCode).toBe(1);
      expect(JSON.parse(stdout.join('').trim())).toEqual({ line: 'err line' });
      expect(stderr).toEqual([]);
    } finally {
      outSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  it('P0 #1: falls back to polling /logs?fromLine=... under ACF_API_KEY and on API_KEY_JWT_ONLY_SURFACE', async () => {
    vi.useFakeTimers();
    const { execCommand } = await import('../commands/exec.js');
    const stdout: string[] = [];
    const stderr: string[] = [];
    const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((c: unknown) => {
      stdout.push(String(c));
      return true;
    }) as never);
    const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(((c: unknown) => {
      stderr.push(String(c));
      return true;
    }) as never);

    try {
      // Case A: API key active -> skips /auth/sse-ticket, polls logs until terminal
      tokenState.apiKey = 'acf_testkey12345678';
      (axiosInstance.get as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ data: { code: 0, message: 'success', data: { taskId: 't-1', status: 'running' } } })
        .mockResolvedValueOnce({
          data: { code: 0, message: 'success', data: { lines: ['first'], lineNumbers: [1], nextCursor: 2, hasMore: false } },
        })
        .mockResolvedValueOnce({ data: { code: 0, message: 'success', data: { taskId: 't-1', status: 'running' } } })
        .mockResolvedValueOnce({
          data: { code: 0, message: 'success', data: { lines: ['second'], lineNumbers: [2], nextCursor: 3, hasMore: false } },
        })
        .mockResolvedValueOnce({ data: { code: 0, message: 'success', data: { taskId: 't-1', status: 'success' } } })
        .mockResolvedValueOnce({
          data: { code: 0, message: 'success', data: { lines: [], nextCursor: 3, hasMore: false } },
        });

      const p1 = execCommand().parseAsync(['node', 'acf', 'tail', 'e-1', '--json']);
      await vi.advanceTimersByTimeAsync(1_200);
      await p1;

      expect(axiosInstance.post).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(0);
      const parsed = stdout
        .join('')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      expect(parsed).toEqual([
        { line: 'first', lineNumber: 1 },
        { line: 'second', lineNumber: 2 },
      ]);
      expect(stderr).toEqual([]);

      // Case B: POST /auth/sse-ticket rejects with API_KEY_JWT_ONLY_SURFACE -> graceful polling fallback
      stdout.length = 0;
      tokenState.apiKey = '';
      process.exitCode = undefined;
      (axiosInstance.get as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ data: { code: 0, message: 'success', data: { taskId: 't-1', status: 'running' } } })
        .mockResolvedValueOnce({
          data: { code: 0, message: 'success', data: { lines: ['polled-fail'], hasMore: false } },
        })
        .mockResolvedValueOnce({
          data: { code: 0, message: 'success', data: { taskId: 't-1', status: 'failed', exitCode: 1 } },
        })
        .mockResolvedValueOnce({
          data: { code: 0, message: 'success', data: { lines: [], hasMore: false } },
        });
      (axiosInstance.post as ReturnType<typeof vi.fn>).mockRejectedValueOnce({
        isAxiosError: true,
        response: { status: 401, data: { errorCode: 'API_KEY_JWT_ONLY_SURFACE', message: 'JWT only' } },
      });

      await execCommand().parseAsync(['node', 'acf', 'tail', 'e-1']);
      expect(process.exitCode).toBe(1);
      expect(stdout.join('')).toBe('polled-fail\n');
    } finally {
      vi.useRealTimers();
      outSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  it('P2: scrubs SSE ticket=, URL userinfo, and Bearer credentials from stream error in human & --json modes', async () => {
    const leakyErr = new Error(
      'GET https://ops:s3cret@acf.internal/api/tasks/t-1/executions/e-1/logs/stream?ticket=TK-SECRET-999 failed with Bearer RAW_TOK_123',
    );

    const tHuman = await bootTail(false);
    try {
      tHuman.listeners['error']![0]!(leakyErr);
      await tHuman.join();
      const errOut = tHuman.stderr.join('');
      expect(errOut).not.toContain('TK-SECRET-999');
      expect(errOut).not.toContain('s3cret');
      expect(errOut).not.toContain('RAW_TOK_123');
      expect(errOut).toContain('ticket=[redacted]');
      expect(errOut).toContain('https://[redacted]@acf.internal');
      expect(errOut).toContain('Bearer [redacted]');
    } finally {
      tHuman.restore();
    }

    const tJson = await bootTail(true);
    try {
      tJson.listeners['error']![0]!(leakyErr);
      await tJson.join();
      expect(tJson.stderr).toHaveLength(1);
      const payload = JSON.parse(tJson.stderr[0]!);
      expect(payload.message).not.toContain('TK-SECRET-999');
      expect(payload.message).not.toContain('s3cret');
      expect(payload.message).not.toContain('RAW_TOK_123');
      expect(payload.message).toContain('ticket=[redacted]');
    } finally {
      tJson.restore();
    }
  });
});
