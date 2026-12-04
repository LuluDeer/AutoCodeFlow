/**
 * R7 · task-30：`execution-abort.ts`（终止语义唯一出口）的单元用例。
 *
 * 这里钉住三张表本身：标记（什么 reason 置什么）、树杀（谁在什么时候杀）、
 * 归因（什么 reason/阶段/信号上报什么 failureReason）。真实的进程组回收
 * （负 pid / taskkill）由 `execute-abort-tree.spec.ts` 用真实子进程覆盖；
 * 本文件把 `killProcessTree` 替身化，只验证「唯一出口选的杀法与对象」。
 */
import type { ChildProcess } from 'child_process';

jest.mock('../run-command', () => ({
  killProcessTree: jest.fn(),
  runCommand: jest.fn(),
}));

import { killProcessTree } from '../run-command';
import {
  abortExecution,
  abortFailureReason,
  abortRefusalError,
  abortTerminalMessage,
  killRunningTaskProcesses,
  readAbortReason,
  registerRunningTaskProcess,
  runningTaskProcessCount,
  unregisterRunningTaskProcess,
} from './execution-abort';

const killProcessTreeMock = killProcessTree as jest.Mock;

function makeEntry(executionId = 'exec-1') {
  return {
    executionId,
    aborted: false,
    killedByRequest: false,
    abortController: new AbortController(),
  };
}

function fakeProc(pid?: number): ChildProcess {
  return { pid, kill: jest.fn() } as unknown as ChildProcess;
}

afterEach(() => {
  // 清空登记表（对外只有注册/摘除两个口，逐个摘）。
  for (let i = 0; i < 10; i++) {
    // 不知道键名：直接调用 sweep 会走 killProcessTree 替身，安全。
    if (runningTaskProcessCount() === 0) break;
    killRunningTaskProcesses();
  }
  jest.clearAllMocks();
});

describe('abortExecution：唯一出口的标记与树杀', () => {
  it('killed_by_request ⇒ 置 killedByRequest/aborted/abort signal，并树杀本执行登记的进程组', () => {
    const entry = makeEntry('exec-kill');
    const proc = fakeProc(4242);
    registerRunningTaskProcess('exec-kill', proc);

    const outcome = abortExecution(entry, 'killed_by_request');

    expect(outcome).toEqual({
      reason: 'killed_by_request',
      firstAbort: true,
      killedProcess: true,
    });
    expect(entry.aborted).toBe(true);
    expect(entry.killedByRequest).toBe(true);
    expect(entry.abortController.signal.aborted).toBe(true);
    expect(killProcessTreeMock).toHaveBeenCalledTimes(1);
    expect(killProcessTreeMock).toHaveBeenCalledWith(proc, 'SIGKILL');
    // 与旧 kill 端点一致：树杀不摘表，摘表仍由 close 的 unregister 做。
    expect(runningTaskProcessCount()).toBe(1);
    unregisterRunningTaskProcess('exec-kill');
  });

  it('executor_shutdown ⇒ 只标记 + abort signal，**不**树杀（树杀属于 grace-expiry 的登记表 sweep）', () => {
    const entry = makeEntry('exec-shutdown');
    const proc = fakeProc(4243);
    registerRunningTaskProcess('exec-shutdown', proc);

    const outcome = abortExecution(entry, 'executor_shutdown');

    expect(outcome).toEqual({
      reason: 'executor_shutdown',
      firstAbort: true,
      killedProcess: false,
    });
    expect(entry.aborted).toBe(true);
    expect(entry.killedByRequest).toBe(false);
    expect(entry.abortController.signal.aborted).toBe(true);
    expect(killProcessTreeMock).not.toHaveBeenCalled();

    // 同一 grace 步骤的 sweep 才真正树杀，且返回/摘表的计数契约不变。
    expect(killRunningTaskProcesses('SIGKILL')).toBe(1);
    expect(killProcessTreeMock).toHaveBeenCalledWith(proc, 'SIGKILL');
    expect(runningTaskProcessCount()).toBe(0);
    // 幂等：表已空。
    expect(killRunningTaskProcesses()).toBe(0);
  });

  it('幂等 + reason 升级：重复 shutdown 不重复 abort；随后 kill 把 reason 升级为 killed 并树杀', () => {
    const entry = makeEntry('exec-upgrade');
    const proc = fakeProc(4244);
    registerRunningTaskProcess('exec-upgrade', proc);

    expect(abortExecution(entry, 'executor_shutdown').firstAbort).toBe(true);
    expect(abortExecution(entry, 'executor_shutdown').firstAbort).toBe(false);
    expect(entry.killedByRequest).toBe(false);

    const upgraded = abortExecution(entry, 'killed_by_request');
    expect(upgraded.firstAbort).toBe(false);
    expect(upgraded.killedProcess).toBe(true);
    expect(entry.killedByRequest).toBe(true);
    expect(readAbortReason(entry)).toBe('killed_by_request');
    expect(killProcessTreeMock).toHaveBeenCalledWith(proc, 'SIGKILL');
    unregisterRunningTaskProcess('exec-upgrade');
  });

  it('pid 缺失的句柄不登记（保持旧语义：spawn 失败句柄不入 runningTaskProcesses）', () => {
    expect(registerRunningTaskProcess('exec-no-pid', fakeProc(undefined))).toBe(false);
    expect(runningTaskProcessCount()).toBe(0);
  });
});

describe('abortRefusalError：spawn 前拒绝启动的唯一文案来源', () => {
  it('未 abort ⇒ null（允许 spawn）', () => {
    expect(abortRefusalError(undefined)).toBeNull();
    expect(abortRefusalError(makeEntry())).toBeNull();
  });

  it('kill 请求 ⇒ 「任务已按中台请求终止（任务进程尚未启动）」', () => {
    const entry = { ...makeEntry(), aborted: true, killedByRequest: true };
    expect(abortRefusalError(entry)?.message).toBe('任务已按中台请求终止（任务进程尚未启动）');
  });

  it('停机 ⇒ 「执行器正在停机，该执行尚未启动」', () => {
    const entry = { ...makeEntry(), aborted: true, killedByRequest: false };
    expect(abortRefusalError(entry)?.message).toBe('执行器正在停机，该执行尚未启动');
  });

  it('只置 killedByRequest 但尚未 abort 的中间态不拦（与 R6 闸的 aborted 判据逐字一致）', () => {
    const entry = { ...makeEntry(), aborted: false, killedByRequest: true };
    expect(abortRefusalError(entry)).toBeNull();
  });
});

describe('abortFailureReason / abortTerminalMessage：归因表', () => {
  it('failureReason 全表', () => {
    // kill 优先于信号
    expect(abortFailureReason('killed_by_request', { phase: 'running', signaled: true })).toBe('killed');
    expect(abortFailureReason('killed_by_request', { phase: 'prepare', signaled: false })).toBe('killed');
    // 信号退出 ⇒ 既有中性值 unknown（外部 SIGKILL / 停机树杀）
    expect(abortFailureReason('executor_shutdown', { phase: 'running', signaled: true })).toBe('unknown');
    expect(abortFailureReason(null, { phase: 'running', signaled: true })).toBe('unknown');
    // 停机 prepare ⇒ 可归因、可重试
    expect(abortFailureReason('executor_shutdown', { phase: 'prepare', signaled: false })).toBe('executor_restart');
    // 停机运行阶段无信号退出 ⇒ 不表态（交文本分类器）
    expect(abortFailureReason('executor_shutdown', { phase: 'running', signaled: false })).toBeNull();
    expect(abortFailureReason(null, { phase: 'running', signaled: false })).toBeNull();
  });

  it('terminalMessage 全表', () => {
    expect(abortTerminalMessage('killed_by_request', 'prepare')).toBe('已按中台请求终止该执行');
    expect(abortTerminalMessage('killed_by_request', 'running')).toBe('任务进程树已按中台请求终止');
    expect(abortTerminalMessage('executor_shutdown', 'prepare')).toBe('执行器正在停机，该执行尚未开始');
    // 停机运行阶段保留 describeProcessExit 的文案，不由 abort 覆盖。
    expect(abortTerminalMessage('executor_shutdown', 'running')).toBeUndefined();
  });

  it('readAbortReason：kill 优先于停机', () => {
    expect(readAbortReason(undefined)).toBeNull();
    expect(readAbortReason({ aborted: false, killedByRequest: false })).toBeNull();
    expect(readAbortReason({ aborted: true, killedByRequest: false })).toBe('executor_shutdown');
    expect(readAbortReason({ aborted: true, killedByRequest: true })).toBe('killed_by_request');
    // 历史顺序：kill 端点先置 killedByRequest 再置 aborted，两者之间读也必须是 kill。
    expect(readAbortReason({ aborted: false, killedByRequest: true })).toBe('killed_by_request');
  });
});
