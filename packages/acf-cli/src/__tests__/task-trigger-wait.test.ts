import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get, post } from '../client.js';
import { tasksCommand } from '../commands/tasks.js';

vi.mock('../client.js', () => ({
  get: vi.fn(),
  post: vi.fn(),
  classifyApiError: () => 'unknown',
  formatApiError: String,
}));

const mockOra = vi.hoisted(() => vi.fn());
vi.mock('ora', () => ({ default: mockOra }));

// UI writes synchronous JSON directly to fd 2; avoid real stderr writes during the tests.
vi.mock('node:fs', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs')>(),
  writeSync: vi.fn((_fd: number, _buffer: Buffer, _offset: number, length: number) => length),
}));

const mockedGet = vi.mocked(get);
const mockedPost = vi.mocked(post);
const execution = { id: 'wait-exec', status: 'running', createdAt: '2026-01-01T00:00:00Z' };
const success = { ...execution, status: 'success' };

function startWait(seconds: number, json = true) {
  const program = new Command().exitOverride();
  program.addCommand(tasksCommand());
  const argv = ['node', 'acf', 'task', 'trigger', 't1', '--wait', '--wait-timeout', String(seconds)];
  if (json) argv.push('--json');
  const state: { result: 'pending' | 'resolved' | 'rejected' } = { result: 'pending' };
  void program.parseAsync(argv, { from: 'node' }).then(
    () => { state.result = 'resolved'; },
    () => { state.result = 'rejected'; },
  );
  return state;
}

function holdGet() {
  // Deliberately ignore the request's AbortSignal; the command must still settle.
  let resolve!: (value: unknown) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<unknown>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  mockedGet.mockReturnValueOnce(promise);
  return { promise, resolve, reject };
}

function releaseGet(held: ReturnType<typeof holdGet>, late: string) {
  if (late === 'success') held.resolve(success);
  else held.reject(Object.assign(new Error('late not found'), {
    isAxiosError: true, response: { status: 404 },
  }));
}

describe('acf task trigger --wait deadline', () => {
  let previousExitCode: typeof process.exitCode;

  beforeEach(() => {
    // Static Commander import: only the command's clock is virtual; Vitest's watchdog is real.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    mockedGet.mockReset();
    mockedPost.mockReset().mockResolvedValue(execution);
    previousExitCode = process.exitCode;
    process.exitCode = undefined;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation(code => { throw new Error(`unexpected exit ${code}`); });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    process.exitCode = previousExitCode;
  });

  it.each([1, 2])('does not start the first GET at or after a %ss deadline', async seconds => {
    mockedGet.mockResolvedValue(success);
    const state = startWait(seconds);
    await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
    expect(state.result).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    const atDeadline = { result: state.result, exitCode: process.exitCode };
    await vi.advanceTimersByTimeAsync(1000);
    expect(atDeadline).toEqual({ result: 'resolved', exitCode: 1 });
    expect(mockedGet).not.toHaveBeenCalled();
    expect(console.log).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  }, 5_000);

  it.each(['success', '404'])('settles and aborts a held GET before a late %s arrives', async late => {
    const held = holdGet();
    const state = startWait(3);
    let atDeadline;
    try {
      await vi.advanceTimersByTimeAsync(2000);
      expect(mockedGet).toHaveBeenCalledTimes(1);
      const [path, params, options] = mockedGet.mock.calls[0]!;
      expect([path, params, state.result]).toEqual(['/tasks/executions/wait-exec', undefined, 'pending']);
      await vi.advanceTimersByTimeAsync(1000);
      atDeadline = { result: state.result, exitCode: process.exitCode, aborted: options?.signal?.aborted };
    } finally {
      // Release even on an assertion failure, without an unhandled test-setup rejection.
      void held.promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(1);
      releaseGet(held, late);
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(atDeadline).toEqual({ result: 'resolved', exitCode: 1, aborted: true });
    expect(state.result).toBe('resolved');
    expect(process.exitCode).toBe(1);
    expect(process.exit).not.toHaveBeenCalled();
    expect(console.log).not.toHaveBeenCalled();
    expect(mockedGet).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  }, 5_000);

  it('stops a running execution poll before the next GET would exceed the deadline', async () => {
    mockedGet.mockResolvedValue(execution);
    const state = startWait(3);
    await vi.advanceTimersByTimeAsync(2999);
    expect(state.result).toBe('pending');
    expect(mockedGet).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.result).toBe('resolved');
    expect(process.exitCode).toBe(1);
    expect(mockedGet).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  }, 5_000);

  it('does not overflow the timer for a large valid window while a slow GET is pending', async () => {
    // A bad oversized Node timer fires after 1ms, before this GET resolves at t=2005ms.
    mockedGet.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve(success), 5)));
    const state = startWait(Number.MAX_SAFE_INTEGER);
    await vi.advanceTimersByTimeAsync(2002);
    expect(state.result).toBe('pending');
    expect(mockedGet).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3);
    expect(state.result).toBe('resolved');
    expect(process.exitCode ?? 0).toBe(0);
    expect(console.log).toHaveBeenCalledExactlyOnceWith(JSON.stringify(success, null, 2));
    expect(vi.getTimerCount()).toBe(0);
  }, 5_000);

  it.each([
    { mode: 'enabled Ora', isEnabled: true, json: false },
    { mode: 'disabled Ora', isEnabled: false, json: false },
    { mode: 'JSON', isEnabled: false, json: true },
  ])('keeps transient poll progress scoped to $mode', async ({ isEnabled, json }) => {
    const retryText = 'Execution status temporarily unavailable; retrying…';
    const runningText = 'Status: running…';
    const completed = { ...success, duration: 123 };
    const spinners: Array<ReturnType<typeof makeSpinner>> = [];
    // This mock observes the command's interaction with Ora, not terminal rendering.
    function makeSpinner(text: string) {
      return { text, isEnabled, start: vi.fn().mockReturnThis(), succeed: vi.fn(), fail: vi.fn() };
    }
    mockOra.mockReset().mockImplementation((text: string) => {
      const spinner = makeSpinner(text);
      spinners.push(spinner);
      return spinner;
    });
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    vi.mocked(writeSync).mockClear();
    mockedGet.mockResolvedValueOnce(execution)
      .mockRejectedValueOnce(Object.assign(new Error('raw backend details'), {
        isAxiosError: true, response: { status: 503 },
      }))
      .mockResolvedValueOnce(execution)
      .mockResolvedValueOnce(completed);

    try {
      const state = startWait(20, json);
      const progress: Array<string | undefined> = [];
      for (const poll of [1, 2, 3]) {
        await vi.advanceTimersByTimeAsync(2000);
        expect(state.result).toBe('pending');
        expect(mockedGet).toHaveBeenCalledTimes(poll);
        expect(console.log).not.toHaveBeenCalled();
        expect(stdout).not.toHaveBeenCalled();
        expect(stderr).not.toHaveBeenCalled();
        expect(vi.mocked(writeSync)).not.toHaveBeenCalled();
        progress.push(spinners[1]?.text);
      }

      await vi.advanceTimersByTimeAsync(2000);
      expect(state.result).toBe('resolved');
      expect(process.exitCode ?? 0).toBe(0);
      expect(process.exit).not.toHaveBeenCalled();
      expect(mockedPost).toHaveBeenCalledExactlyOnceWith('/tasks/t1/trigger');
      expect(mockedGet).toHaveBeenCalledTimes(4);
      for (const [path, params, options] of mockedGet.mock.calls) {
        expect([path, params, options]).toEqual([
          '/tasks/executions/wait-exec', undefined, { signal: expect.any(AbortSignal) },
        ]);
      }
      expect(vi.getTimerCount()).toBe(0);
      expect(console.error).not.toHaveBeenCalled();
      expect(stdout).not.toHaveBeenCalled();
      expect(stderr).not.toHaveBeenCalled();
      expect(vi.mocked(writeSync)).not.toHaveBeenCalled();

      if (json) {
        expect(mockOra).not.toHaveBeenCalled();
        expect(console.log).toHaveBeenCalledExactlyOnceWith(JSON.stringify(completed, null, 2));
      } else {
        expect(mockOra.mock.calls).toEqual([['Triggering task…'], ['Waiting for execution…']]);
        expect(spinners[1]?.succeed).toHaveBeenCalledExactlyOnceWith('Execution success in 123ms');
        expect(console.log).not.toHaveBeenCalled();
        expect(progress).toEqual([runningText, isEnabled ? retryText : runningText, runningText]);
      }
    } finally {
      mockOra.mockReset();
    }
  }, 5_000);
});

const packageDir = fileURLToPath(new URL('../../', import.meta.url));

function runTimeoutProcess(url: string, home: string) {
  const args = ['--import', 'tsx', 'src/index.ts', '--api-url', url,
    'task', 'trigger', 't1', '--wait', '--wait-timeout', '1', '--json'];
  const env = {
    CI: '1', NO_COLOR: '1', TSX_DISABLE_CACHE: '1',
    HOME: home, USERPROFILE: home, ACF_CONFIG_DIR: home,
    XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, APPDATA: home, LOCALAPPDATA: home,
    TMPDIR: home, TMP: home, TEMP: home,
    ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot ?? process.env.SYSTEMROOT } : {}),
  }; // No inherited ACF credentials, proxies, or NODE_OPTIONS.
  return new Promise<{ code: number | string; signal: NodeJS.Signals | null; killed: boolean; stdout: string; stderr: string }>(resolve => {
    execFile(process.execPath, args, { cwd: packageDir, env, timeout: 20_000, killSignal: 'SIGKILL' },
      (error, stdout, stderr) => resolve({
        code: error?.code ?? 0, signal: error?.signal ?? null, killed: error?.killed ?? false, stdout, stderr,
      }));
  });
}

describe('acf task trigger --wait real process', () => {
  it('keeps CI timeout stderr to one JSON line over a real pipe', async () => {
    const home = mkdtempSync(join(tmpdir(), 'acf-trigger-wait-'));
    const triggerRoute = 'POST /api/tasks/t1/trigger';
    const requests: string[] = [];
    const server = createServer((req, res) => {
      const route = `${req.method} ${req.url}`;
      requests.push(route);
      req.resume();
      if (route === triggerRoute) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ code: 0, data: execution }));
      } else {
        res.writeHead(404).end();
      }
    });

    try {
      const listening = once(server, 'listening');
      server.listen(0, '127.0.0.1');
      await listening;
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected an ephemeral loopback port');
      const result = await runTimeoutProcess(`http://127.0.0.1:${addr.port}`, home);
      expect(requests).toEqual([triggerRoute]);
      expect(result).toMatchObject({ code: 1, signal: null, killed: false, stdout: '' });
      // Check the complete pipe without trimming, filtering, or selecting just the JSON-looking line.
      expect(result.stderr.split('\n')).toEqual([expect.stringMatching(/^\{[^\r\n]*\}$/), '']);
      expect(JSON.parse(result.stderr)).toMatchObject({
        ok: false, scope: 'Waiting for execution timed out', errorCode: 'CLI_EXECUTION_WAIT_TIMEOUT',
        exitCode: 1, message: expect.stringContaining('acf exec tail wait-exec'),
      });
    } finally {
      try {
        if (server.listening) {
          await new Promise<void>(resolve => {
            server.close(() => resolve());
            server.closeAllConnections();
          });
        }
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }
  }, 25_000);
});
