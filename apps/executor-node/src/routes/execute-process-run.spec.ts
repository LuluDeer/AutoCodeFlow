/**
 * BUG-PLAT-12：`runProcess` 超时与内存看门狗强杀分支的进程注销与 stdio 清理回归锁。
 *
 * 为什么独立文件（同 `execute-timeout-unbounded.spec.ts` / `execute-task-report.spec.ts`）：
 * `execute.spec.ts` 已达 `scripts/source-size-baseline.json` 的 2693 非注释行上限，
 * 新用例独立放置于相邻 `execute-process-run.spec.ts` 既不触碰基线棘轮，也能直接
 * 观测 `runProcess` 的注销表与 stdout/stderr 监听/销毁行为。
 */
import { EventEmitter } from 'events';
import * as childProcess from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

jest.mock('child_process');

// 仅替换 existsSync 为可编排桩，其余 fs 能力保持真实（供其他用例建临时文件）。
jest.mock('fs', () => {
  const actual = jest.requireActual('fs') as typeof import('fs');
  return { ...actual, existsSync: jest.fn(actual.existsSync) };
});

const mockConfig = {
  workDir: '/tmp/test-workdir',
  taskSandbox: 'off',
  taskMemoryLimitMb: 0,
  taskMemoryWatchdogIntervalMs: 1000,
  taskMaxOpenFiles: 0,
  taskCpuLimitMultiplier: 0,
};
jest.mock('../config', () => ({ config: mockConfig }));

jest.mock('../logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const appendLog = jest.fn();
jest.mock('../file-logger', () => ({ appendLog }));

const killProcessTree = jest.fn();
jest.mock('../run-command', () => ({ killProcessTree }));

const addOutputMock = jest.fn();
const finalFlushMock = jest.fn().mockResolvedValue(undefined);
jest.mock('../log-stream-pusher', () => ({
  LogStreamPusher: jest.fn().mockImplementation(() => ({
    addOutput: addOutputMock,
    finalFlush: finalFlushMock,
  })),
}));

const stopWatchdogMock = jest.fn();
let capturedOnExceed: (() => void) | null = null;
const startMemoryWatchdogMock = jest.fn((opts: { onExceed: () => void }) => {
  capturedOnExceed = opts.onExceed;
  return stopWatchdogMock;
});
jest.mock('../memory-watchdog', () => ({
  startMemoryWatchdog: startMemoryWatchdogMock,
  winTasklistSampler: jest.fn(),
  linuxProcTreeSampler: jest.fn(),
}));

import {
  __resetBwrapPathCacheForTest,
  buildTaskSandboxArgv,
  runProcess,
  truncateCallbackErrorMessage,
} from './execute-process-run';
import { runningTaskProcessCount } from './execution-abort';
import {
  REDACTED_PLACEHOLDER,
  clearExecutionSecrets,
  registerExecutionSecrets,
} from '../secret-stream-redactor';

interface FakeStdio extends EventEmitter {
  destroy?: jest.Mock;
}

function makeFakeProc(pid: number, withDestroy = true) {
  const proc = new EventEmitter() as EventEmitter & {
    pid: number;
    stdout: FakeStdio;
    stderr: FakeStdio;
    kill: jest.Mock;
  };
  proc.pid = pid;
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  if (withDestroy) {
    proc.stdout.destroy = jest.fn();
    proc.stderr.destroy = jest.fn();
  }
  proc.kill = jest.fn();
  return proc;
}

describe('BUG-PLAT-12: runProcess 超时与内存看门狗强杀清理', () => {
  const spawnMock = childProcess.spawn as jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    capturedOnExceed = null;
    mockConfig.taskMemoryLimitMb = 0;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('超时分支：立即 unregister()、摘除 stdout/stderr data 监听并 destroy()，阻断孙进程晚到日志', async () => {
    const proc = makeFakeProc(9101);
    spawnMock.mockReturnValueOnce(proc);

    const promise = runProcess('node', ['hang.js'], '/tmp', {}, 5, 'exec-timeout-cleanup');
    // 捕获 rejection 防止 fake timer 推进时触发 unhandledRejection
    const settledErr = promise.then(
      () => null,
      (err: Error & { logs?: string }) => err,
    );

    expect(runningTaskProcessCount()).toBe(1);
    proc.stdout.emit('data', Buffer.from('before-timeout\n'));
    proc.stderr.emit('data', Buffer.from('err-before-timeout\n'));
    expect(appendLog).toHaveBeenCalledTimes(2);
    expect(addOutputMock).toHaveBeenCalledTimes(2);

    jest.advanceTimersByTime(5_000);
    const err = await settledErr;

    expect(err).toBeInstanceOf(Error);
    expect(err?.message).toContain('任务执行超时（5s）');
    expect(err?.logs).toContain('before-timeout');
    expect(err?.logs).toContain('err-before-timeout');
    expect(killProcessTree).toHaveBeenCalledWith(proc, 'SIGKILL');
    // 关键断言 1：无需等待 close 事件，超时当下即已注销运行进程登记
    expect(runningTaskProcessCount()).toBe(0);
    // 关键断言 2：stdout/stderr data 监听已摘除且流已销毁（error 守卫仍保留）
    expect(proc.stdout.listenerCount('data')).toBe(0);
    expect(proc.stderr.listenerCount('data')).toBe(0);
    expect(proc.stdout.destroy).toHaveBeenCalledTimes(1);
    expect(proc.stderr.destroy).toHaveBeenCalledTimes(1);
    expect(proc.stdout.listenerCount('error')).toBeGreaterThan(0);
    expect(proc.stderr.listenerCount('error')).toBeGreaterThan(0);
    expect(finalFlushMock).toHaveBeenCalledTimes(1);

    // 模拟孙进程在超时后继续往管道写数据 + 延迟触发 close：均不得产生晚到日志或二次 flush
    proc.stdout.emit('data', Buffer.from('late-grandchild-stdout\n'));
    proc.stderr.emit('data', Buffer.from('late-grandchild-stderr\n'));
    proc.emit('close', null, 'SIGKILL');
    expect(appendLog).toHaveBeenCalledTimes(2);
    expect(addOutputMock).toHaveBeenCalledTimes(2);
    expect(finalFlushMock).toHaveBeenCalledTimes(1);
  });

  it('内存看门狗超限分支：摘除 stdout/stderr data 监听并 destroy()，阻断晚到日志与句柄泄漏', async () => {
    mockConfig.taskMemoryLimitMb = 512;
    const proc = makeFakeProc(9102);
    spawnMock.mockReturnValueOnce(proc);

    const promise = runProcess('node', ['oom.js'], '/tmp', {}, 60, 'exec-oom-cleanup');
    const settledErr = promise.then(
      () => null,
      (err: Error & { logs?: string }) => err,
    );

    expect(runningTaskProcessCount()).toBe(1);
    expect(startMemoryWatchdogMock).toHaveBeenCalledTimes(1);
    expect(capturedOnExceed).not.toBeNull();

    proc.stdout.emit('data', Buffer.from('before-oom\n'));
    expect(appendLog).toHaveBeenCalledTimes(1);
    expect(addOutputMock).toHaveBeenCalledTimes(1);

    capturedOnExceed!();
    const err = await settledErr;

    expect(err).toBeInstanceOf(Error);
    expect(err?.message).toContain('512MB');
    expect(err?.logs).toContain('before-oom');
    expect(stopWatchdogMock).toHaveBeenCalledTimes(1);
    expect(killProcessTree).toHaveBeenCalledWith(proc, 'SIGKILL');
    expect(runningTaskProcessCount()).toBe(0);
    expect(proc.stdout.listenerCount('data')).toBe(0);
    expect(proc.stderr.listenerCount('data')).toBe(0);
    expect(proc.stdout.destroy).toHaveBeenCalledTimes(1);
    expect(proc.stderr.destroy).toHaveBeenCalledTimes(1);
    expect(finalFlushMock).toHaveBeenCalledTimes(1);

    // 晚到数据与延迟 close 均被拦截
    proc.stdout.emit('data', Buffer.from('late-oom-stdout\n'));
    proc.stderr.emit('data', Buffer.from('late-oom-stderr\n'));
    proc.emit('close', null, 'SIGKILL');
    expect(appendLog).toHaveBeenCalledTimes(1);
    expect(addOutputMock).toHaveBeenCalledTimes(1);
    expect(finalFlushMock).toHaveBeenCalledTimes(1);
  });

  it('兼容无 destroy() 方法的 stdio 替身：超时仍正常注销并摘除 data 监听', async () => {
    const proc = makeFakeProc(9103, false);
    spawnMock.mockReturnValueOnce(proc);

    const promise = runProcess('node', ['hang.js'], '/tmp', {}, 2, 'exec-nodestroy');
    const settledErr = promise.then(
      () => null,
      (err: Error) => err,
    );

    expect(runningTaskProcessCount()).toBe(1);
    jest.advanceTimersByTime(2_000);
    const err = await settledErr;

    expect(err?.message).toContain('任务执行超时（2s）');
    expect(runningTaskProcessCount()).toBe(0);
    expect(proc.stdout.listenerCount('data')).toBe(0);
    expect(proc.stderr.listenerCount('data')).toBe(0);
  });

  it('spawn error 分支：rejected Error 携带已收集的 .logs 与 .exitCode = -1', async () => {
    const proc = makeFakeProc(9104);
    spawnMock.mockReturnValueOnce(proc);

    const promise = runProcess('missing-bin', ['a.js'], '/tmp', {}, 30, 'exec-spawn-err');
    const settledErr = promise.then(
      () => null,
      (err: Error & { logs?: string; exitCode?: number }) => err,
    );

    proc.stdout.emit('data', Buffer.from('partial-before-err\n'));
    const spawnErr = Object.assign(new Error('spawn missing-bin ENOENT'), { code: 'ENOENT' });
    proc.emit('error', spawnErr);

    const err = await settledErr;
    expect(err).toBeInstanceOf(Error);
    expect(err?.message).toContain('spawn missing-bin ENOENT');
    expect(err?.logs).toContain('partial-before-err');
    expect(err?.exitCode).toBe(-1);
    expect(runningTaskProcessCount()).toBe(0);
  });
});

describe('P0: buildTaskSandboxArgv bwrap sandbox masking', () => {
  const spawnSyncMock = childProcess.spawnSync as jest.Mock;
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  const originalWorkDir = mockConfig.workDir;
  const originalSandbox = mockConfig.taskSandbox;

  beforeEach(() => {
    jest.clearAllMocks();
    __resetBwrapPathCacheForTest();
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    mockConfig.taskSandbox = 'bwrap';
    mockConfig.workDir = '/data/autocodeflow/tasks';
    spawnSyncMock.mockReturnValue({ status: 0, stdout: '/usr/bin/bwrap\n' });
  });

  afterEach(() => {
    if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
    mockConfig.workDir = originalWorkDir;
    mockConfig.taskSandbox = originalSandbox;
    __resetBwrapPathCacheForTest();
  });

  it('mounts --tmpfs <workDirRoot> immediately after --ro-bind / / and before --bind <wd> <wd> to mask sibling dirs and executor state', () => {
    const wd = '/data/autocodeflow/tasks/exec-current';
    const out = buildTaskSandboxArgv('node', ['index.js'], wd, {
      executorRoot: '/nonexistent-executor-root',
    });

    expect(out.cmd).toBe('/usr/bin/bwrap');
    const a = out.args;

    // Immediately after `--ro-bind / /`, mount `--tmpfs <workDirRoot>` so sibling
    // execution dirs, callbacks/, dead-letter/, logs/, .claim-ledger/,
    // .device-identity, and .git_cache/ are masked.
    const roRootIdx = a.indexOf('--ro-bind');
    expect(roRootIdx).toBeGreaterThan(-1);
    expect(a.slice(roRootIdx, roRootIdx + 3)).toEqual(['--ro-bind', '/', '/']);
    expect(a.slice(roRootIdx + 3, roRootIdx + 5)).toEqual([
      '--tmpfs',
      '/data/autocodeflow/tasks',
    ]);

    // `--tmpfs /tmp` and `--tmpfs <workDirRoot>` both precede `--bind <wd> <wd>`.
    const tmpIdx = a.indexOf('/tmp');
    const bindIdx = a.indexOf('--bind');
    expect(tmpIdx).toBeGreaterThan(roRootIdx);
    expect(bindIdx).toBeGreaterThan(tmpIdx);
    expect(a.slice(bindIdx, bindIdx + 3)).toEqual(['--bind', wd, wd]);

    // None of the sensitive sibling subtrees under workDirRoot are re-bound.
    for (const sensitive of [
      'callbacks',
      'dead-letter',
      'logs',
      '.claim-ledger',
      '.device-identity',
      '.git_cache',
      'exec-sibling',
    ]) {
      expect(a).not.toContain(`/data/autocodeflow/tasks/${sensitive}`);
    }
  });

  it('mounts --tmpfs /tmp before --tmpfs <workDirRoot> and preserves --bind <wd> <wd> when workDirRoot lives under /tmp', () => {
    mockConfig.workDir = '/tmp/autocodeflow/tasks';
    const wd = '/tmp/autocodeflow/tasks/exec-under-tmp';
    const venvBin = '/tmp/autocodeflow/tasks/.venvs/task-99-3.12/bin/python';
    const out = buildTaskSandboxArgv(venvBin, ['index.js'], wd, {
      executorRoot: '/nonexistent-executor-root',
    });

    const a = out.args;
    const roRootIdx = a.indexOf('--ro-bind');
    expect(a.slice(roRootIdx, roRootIdx + 3)).toEqual(['--ro-bind', '/', '/']);
    // Regression lock (Auditor 3 Bug #11b): `--tmpfs /tmp` MUST precede
    // `--tmpfs /tmp/autocodeflow/tasks` so `/tmp` never overmounts/shadows the
    // workDirRoot tmpfs mount, and both must precede `--bind <wd> <wd>` and any
    // subsequent `--ro-bind` mounts.
    expect(a.slice(roRootIdx + 3, roRootIdx + 7)).toEqual([
      '--tmpfs',
      '/tmp',
      '--tmpfs',
      '/tmp/autocodeflow/tasks',
    ]);
    const tmpfsTmpIdx = a.indexOf('/tmp');
    const workDirTmpfsIdx = a.indexOf('/tmp/autocodeflow/tasks');
    const bindIdx = a.indexOf('--bind');
    const roVenvIdx = a.indexOf('/tmp/autocodeflow/tasks/.venvs/task-99-3.12');
    expect(tmpfsTmpIdx).toBeGreaterThan(roRootIdx);
    expect(workDirTmpfsIdx).toBeGreaterThan(tmpfsTmpIdx);
    expect(bindIdx).toBeGreaterThan(workDirTmpfsIdx);
    expect(roVenvIdx).toBeGreaterThan(bindIdx);
    expect(a.slice(bindIdx, bindIdx + 3)).toEqual(['--bind', wd, wd]);
    // `--tmpfs /tmp` must only be emitted once (never re-mounted after workDirRoot/binds).
    expect(a.filter((arg) => arg === '/tmp')).toHaveLength(1);
  });

  it('explicitly --ro-bind mounts task venv and per-task NODE_PATH under workDirRoot without exposing sibling venvs', () => {
    const wd = '/data/autocodeflow/tasks/exec-py';
    const venvBin = '/data/autocodeflow/tasks/.venvs/task-42-3.12/bin/python';
    const taskNodeMods = '/data/autocodeflow/tasks/.node_modules/task-42/node_modules';

    const out = buildTaskSandboxArgv(venvBin, ['main.py'], wd, {
      // bwrap 只在 POSIX 平台运行，NODE_PATH 语义固定为冒号分隔（不随宿主平台变化）。
      env: { NODE_PATH: `${taskNodeMods}:/usr/lib/node_modules` },
      executorRoot: '/nonexistent-executor-root',
    });

    const a = out.args;
    const bindIdx = a.indexOf('--bind');
    const roVenvIdx = a.indexOf('/data/autocodeflow/tasks/.venvs/task-42-3.12');
    const roNodeIdx = a.indexOf(taskNodeMods);

    expect(roVenvIdx).toBeGreaterThan(bindIdx);
    expect(a.slice(roVenvIdx - 1, roVenvIdx + 2)).toEqual([
      '--ro-bind',
      '/data/autocodeflow/tasks/.venvs/task-42-3.12',
      '/data/autocodeflow/tasks/.venvs/task-42-3.12',
    ]);
    expect(roNodeIdx).toBeGreaterThan(bindIdx);
    expect(a.slice(roNodeIdx - 1, roNodeIdx + 2)).toEqual([
      '--ro-bind',
      taskNodeMods,
      taskNodeMods,
    ]);
    // Must never ro-bind the entire .venvs or workDirRoot directory.
    expect(a).not.toContain('/data/autocodeflow/tasks/.venvs');
    // Host path outside masked roots is already covered by `--ro-bind / /`.
    expect(a).not.toContain('/usr/lib/node_modules');
  });

  it('masks <executorRoot>/.env with --ro-bind /dev/null <envPath> when it exists', () => {
    // 探测走宿主 fs.existsSync；用 POSIX 路径模拟 bwrap 的真实运行环境，跨宿主一致。
    const executorRoot = '/fake-executor-root';
    const envPath = `${executorRoot}/.env`;
    const wd = '/data/autocodeflow/tasks/exec-env-mask';
    let envExists = false;
    const existsMock = fs.existsSync as jest.Mock;
    const actualExists = (jest.requireActual('fs') as typeof import('fs')).existsSync;
    existsMock.mockImplementation((candidate: fs.PathLike) => envExists && String(candidate) === envPath);
    try {
      // Before `.env` exists: no /dev/null mask emitted for it.
      const withoutEnv = buildTaskSandboxArgv('node', ['a.js'], wd, {
        executorRoot,
      });
      expect(withoutEnv.args).not.toContain(envPath);

      // Once `.env` exists: masked via `--ro-bind /dev/null <envPath>`.
      envExists = true;
      const withEnv = buildTaskSandboxArgv('node', ['a.js'], wd, {
        executorRoot,
      });
      const devNullIdx = withEnv.args.indexOf('/dev/null');
      expect(devNullIdx).toBeGreaterThan(-1);
      expect(withEnv.args.slice(devNullIdx - 1, devNullIdx + 2)).toEqual([
        '--ro-bind',
        '/dev/null',
        envPath,
      ]);
    } finally {
      existsMock.mockImplementation(actualExists);
    }
  });
});

describe('P2: bounded logStreamPusher.finalFlush() in runProcess', () => {
  const spawnMock = childProcess.spawn as jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockConfig.taskSandbox = 'off';
    mockConfig.taskMemoryLimitMb = 0;
    finalFlushMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('awaits an in-flight finalFlush() before resolving runProcess', async () => {
    let resolveFlush!: () => void;
    finalFlushMock.mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveFlush = resolve; }),
    );
    const proc = makeFakeProc(9201);
    spawnMock.mockReturnValueOnce(proc);

    let resolved = false;
    const promise = runProcess('node', ['ok.js'], '/tmp', {}, 30, 'exec-flush-wait').then((r) => {
      resolved = true;
      return r;
    });

    proc.stdout.emit('data', Buffer.from('final line\n'));
    proc.emit('close', 0, null);
    await Promise.resolve();
    await Promise.resolve();

    expect(finalFlushMock).toHaveBeenCalledTimes(1);
    expect(resolved).toBe(false);

    resolveFlush();
    const res = await promise;
    expect(resolved).toBe(true);
    expect(res.success).toBe(true);
    expect(res.logs).toContain('final line');
  });

  it('fails open after 3000ms if finalFlush() hangs', async () => {
    finalFlushMock.mockImplementationOnce(() => new Promise<void>(() => undefined));
    const proc = makeFakeProc(9202);
    spawnMock.mockReturnValueOnce(proc);

    let resolved = false;
    const promise = runProcess('node', ['ok.js'], '/tmp', {}, 30, 'exec-flush-timeout').then((r) => {
      resolved = true;
      return r;
    });

    proc.emit('close', 0, null);
    await jest.advanceTimersByTimeAsync(2_999);
    expect(resolved).toBe(false);

    await jest.advanceTimersByTimeAsync(1);
    const res = await promise;
    expect(resolved).toBe(true);
    expect(res.success).toBe(true);
  });

  it('fails open if finalFlush() rejects', async () => {
    finalFlushMock.mockRejectedValueOnce(new Error('network down'));
    const proc = makeFakeProc(9203);
    spawnMock.mockReturnValueOnce(proc);

    const promise = runProcess('node', ['ok.js'], '/tmp', {}, 30, 'exec-flush-reject');
    proc.emit('close', 0, null);

    const res = await promise;
    expect(res.success).toBe(true);
    expect(finalFlushMock).toHaveBeenCalledTimes(1);
  });
});

describe('Upgrade: streaming secret-value redaction in runProcess & callback errorMessage', () => {
  const spawnMock = childProcess.spawn as jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    mockConfig.taskSandbox = 'off';
    mockConfig.taskMemoryLimitMb = 0;
    finalFlushMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    clearExecutionSecrets('exec-redact-1');
    clearExecutionSecrets('exec-redact-err');
  });

  it('scrubs req.secrets, AUTOFLOW_CALLBACK_TOKEN, and URL-encoded forms across chunk boundaries before feeding BoundedLogBuffer, appendLog, and LogStreamPusher', async () => {
    const apiSecret = 's3cr3t/tok+en=XYZ987';
    const cbToken = 'cb_live_token_1122334455';
    const shortVal = '12345'; // < 6 chars: untouched
    registerExecutionSecrets('exec-redact-1', { API_SECRET: apiSecret, SHORT: shortVal });

    const proc = makeFakeProc(9301);
    spawnMock.mockReturnValueOnce(proc);

    const promise = runProcess(
      'node',
      ['task.js'],
      '/tmp',
      { AUTOFLOW_CALLBACK_TOKEN: cbToken },
      30,
      'exec-redact-1',
    );

    // Split raw secret, URL-encoded secret, and callback token across chunk boundaries
    const encodedSecret = encodeURIComponent(apiSecret);
    const fullStdout = `start raw=${apiSecret} enc=${encodedSecret} short=${shortVal}\n`;
    const split1 = fullStdout.indexOf('tok+');
    const split2 = fullStdout.indexOf('%2B');
    proc.stdout.emit('data', Buffer.from(fullStdout.slice(0, split1)));
    proc.stdout.emit('data', Buffer.from(fullStdout.slice(split1, split2)));
    proc.stdout.emit('data', Buffer.from(fullStdout.slice(split2)));

    const fullStderr = `stderr cb=${cbToken} end\n`;
    proc.stderr.emit('data', Buffer.from(fullStderr.slice(0, 15)));
    proc.stderr.emit('data', Buffer.from(fullStderr.slice(15)));

    proc.emit('close', 0, null);
    const res = await promise;

    // 1. BoundedLogBuffer output
    expect(res.logs).not.toContain(apiSecret);
    expect(res.logs).not.toContain(encodedSecret);
    expect(res.logs).not.toContain(cbToken);
    expect(res.logs).toContain(`raw=${REDACTED_PLACEHOLDER}`);
    expect(res.logs).toContain(`enc=${REDACTED_PLACEHOLDER}`);
    expect(res.logs).toContain(`cb=${REDACTED_PLACEHOLDER}`);
    expect(res.logs).toContain(`short=${shortVal}`);

    // 2. File logger (appendLog) never received any unredacted chunk
    const fileLogged = appendLog.mock.calls.map((c) => String(c[1])).join('');
    expect(fileLogged).not.toContain(apiSecret);
    expect(fileLogged).not.toContain(encodedSecret);
    expect(fileLogged).not.toContain(cbToken);
    expect(fileLogged).toContain(REDACTED_PLACEHOLDER);

    // 3. LogStreamPusher never received any unredacted chunk
    const pushed = addOutputMock.mock.calls.map((c) => String(c[0])).join('');
    expect(pushed).not.toContain(apiSecret);
    expect(pushed).not.toContain(encodedSecret);
    expect(pushed).not.toContain(cbToken);
    expect(pushed).toContain(REDACTED_PLACEHOLDER);
  });

  it('scrubs secrets out of runProcess errorMessage and truncateCallbackErrorMessage', async () => {
    const dbPass = 'db_pass_super_secret_42';
    registerExecutionSecrets('exec-redact-err', { DB_PASS: dbPass });

    const proc = makeFakeProc(9302);
    spawnMock.mockReturnValueOnce(proc);

    const promise = runProcess('node', ['fail.js'], '/tmp', {}, 30, 'exec-redact-err');
    const settledErr = promise.then(
      () => null,
      (err: Error) => err,
    );

    proc.emit('error', new Error(`spawn failed for postgres://u:${dbPass}@host`));
    const err = await settledErr;
    expect(err?.message).not.toContain(dbPass);
    expect(err?.message).toContain(REDACTED_PLACEHOLDER);

    const cbErr = truncateCallbackErrorMessage(
      `callback error with ${encodeURIComponent(dbPass)} and ${dbPass}`,
      'exec-redact-err',
    );
    expect(cbErr).toBe(`callback error with ${REDACTED_PLACEHOLDER} and ${REDACTED_PLACEHOLDER}`);
  });
});
