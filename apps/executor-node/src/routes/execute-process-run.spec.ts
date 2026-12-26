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

jest.mock('child_process');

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

import { runProcess } from './execute-process-run';
import { runningTaskProcessCount } from './execution-abort';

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
