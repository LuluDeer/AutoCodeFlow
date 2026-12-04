/**
 * `execute-dependency-install.ts`（R10 · task-41）的**搬迁前补齐**用例。
 *
 * ## 为什么需要这个文件（不是重复覆盖）
 *
 * 本模块的大部分判据在搬迁**前**就有覆盖，且由整链路 spec 守着：
 *   · `.npmrc` 内容与凭据行 —— `execute.spec.ts` 的 `buildNpmRcContent (改动3)` 组；
 *   · 临时 npm 配置的创建/清理（成功/非零退出/超时/spawn 抛错/清理失败）——
 *     同文件 8 条整链路用例；
 *   · `NODE_PATH` 指向共享 `.node_modules` —— 同文件「injects NODE_PATH…」；
 *   · venv 建/复用/解释器归因 —— `execute.python-multiversion.spec.ts` 的 D6/D8/
 *     AC-10a/AC-16b 组与 `interpreter_unavailable` 组；
 *   · taskId 路径穿越 —— `execute.task-id-traversal.spec.ts`。
 *
 * 但**反证实测**发现三处搬迁后零守卫（注入行为改变后，全仓 2199 条用例无一转红）：
 *   ① **安装单飞的 key**：把 `queueTaskInstall` 的 key 从 `taskId` 改成
 *      `executionId` 全绿。整链路 spec 从不并发跑同一 task 的两次安装，因此
 *      「单飞还在不在」根本没有度量——而它一旦失效，两个并发执行会同时往
 *      `.node_modules/<taskId>` 里 `npm install`，后果是互相覆盖的半装状态。
 *   ② **npm argv 的形态**：把 `['install', '--prefix', <dir>]` 改成
 *      `['--prefix', <dir>, 'install']` 全绿。既有用例只断言 `--prefix` 后面
 *      跟的**值**（E-26 那条），从不看子命令 `install` 的位置——而 npm 把第一个
 *      非选项参数当子命令，顺序错了 `npm install` 就不再是安装。
 *   ③ **npm 安装预算**：把 `timeout: 300_000` 改成 `3_000` 全绿。既有用例里的
 *      「npm timeout」用的是**挂起不退出**的假 spawn，根本不读 opts.timeout。
 *
 * 这三条都不是「实现细节」：① 决定并发安装会不会互相踩；② 决定装的还是不是依赖；
 * ③ 决定大依赖树会不会被误杀（3s 连 `npm install lodash` 都可能跑不完）。
 *
 * ## 为什么直接测模块而不走 /api/execute
 *
 * 这三条判据全部在**一个函数的参数与调用次数**上，没有 HTTP/回调参与。走整链路
 * 需要替身化 task-worker、scheduler、file-logger 等 8 个模块，测出来的是「链路还
 * 能跑」，而这里要钉的恰恰是「这一行传了什么、传了几次」。按搬迁纪律「先补最小
 * 用例，再搬」，这里补的就是最小那条。
 *
 * 反证（本轮实测，见任务返回）：把 ①②③ 任一改坏，本文件立刻转红。
 */
import * as fs from 'fs';
import * as path from 'path';

// fs 是模块级 automock：本文件的判据在 argv/调用次数上，真实落盘只会污染 /tmp。
jest.mock('fs');

jest.mock('../config', () => ({
  config: {
    workDir: '/tmp/test-workdir',
    npmRegistryUrl: '',
    npmRegistryToken: '',
    npmRegistryUser: '',
    npmRegistryPass: '',
  },
}));
jest.mock('../logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../run-command', () => ({
  runCommand: jest.fn(async () => ({ status: 0, stdout: '', stderr: '' })),
}));
jest.mock('../env-whitelist', () => ({
  buildChildEnv: jest.fn(() => ({ PATH: '/usr/bin' })),
}));
jest.mock('../path-safety', () => ({
  safeNodeModulesDir: jest.fn((workDir: string, taskId: string) =>
    path.join(workDir, '.node_modules', taskId)),
  safeVenvDir: jest.fn((workDir: string, name: string) => path.join(workDir, '.venvs', name)),
}));
jest.mock('../task-worker', () => ({
  ExecutionCancelledError: class ExecutionCancelledError extends Error {
    constructor(executionId: string) {
      super(`Execution ${executionId} was cancelled`);
      this.name = 'ExecutionCancelledError';
    }
  },
}));
jest.mock('./execute-interpreter', () => ({
  ensurePythonVenv: jest.fn(async () => '/tmp/venv/bin/python'),
  ensureInterpreter: jest.fn(async () => '/tmp/pool/3.12/bin/python'),
  interpreterFailureMessage: jest.fn(() => 'msg'),
  interpreterFailureSnapshot: jest.fn(() => ({})),
  InterpreterUnavailablePrepareError: class InterpreterUnavailablePrepareError extends Error {},
  venvDirName: jest.fn((taskId: string, v: string | null) => (v ? `${taskId}-${v}` : taskId)),
  venvPythonBin: jest.fn((dir: string) => path.join(dir, 'bin', 'python')),
}));
jest.mock('../interpreters', () => ({
  InterpreterUnavailableError: class InterpreterUnavailableError extends Error {
    version = '3.7';
  },
}));

import {
  installNodeDependencies,
  quoteShellArgForPlatform,
  type DependencyInstallContext,
} from './execute-dependency-install';
import { runCommand } from '../run-command';
import { ensurePythonVenv } from './execute-interpreter';
import { config } from '../config';

const WORK_DIR = '/tmp/test-workdir';
const mockRunCommand = runCommand as jest.MockedFunction<typeof runCommand>;
const mockEnsureVenv = ensurePythonVenv as jest.MockedFunction<typeof ensurePythonVenv>;

function makeCtx(over: Partial<DependencyInstallContext> = {}): DependencyInstallContext {
  return {
    executionId: 'exec-di-1',
    taskId: 'task-di',
    workDir: path.join(WORK_DIR, 'exec-di-1'),
    runtime: 'node',
    requirements: ['left-pad'],
    isGlueScript: false,
    declaredVersion: null,
    logPrepare: jest.fn(),
    signal: new AbortController().signal,
    isAborted: () => false,
    setVenvDirName: jest.fn(),
    ...over,
  };
}

const mockFs = fs as jest.Mocked<typeof fs>;

beforeEach(() => {
  jest.clearAllMocks();
  // fs automock：真实现会把 /tmp/test-workdir/.node_modules 真建出来。
  (mockFs.mkdirSync as jest.Mock).mockReturnValue(undefined);
  (mockFs.existsSync as jest.Mock).mockReturnValue(true);
  (mockFs.writeFileSync as jest.Mock).mockReturnValue(undefined);
  (mockFs.chmodSync as jest.Mock).mockReturnValue(undefined);
  (mockFs.mkdtempSync as jest.Mock).mockReturnValue('/tmp/autocodeflow-npm-test');
  (mockFs.unlinkSync as jest.Mock).mockReturnValue(undefined);
  (mockFs.rmSync as jest.Mock).mockReturnValue(undefined);
  mockRunCommand.mockResolvedValue({ status: 0, stdout: '', stderr: '' });
});

// ===========================================================================
// ① 安装单飞的 key 是 taskId（反证：改成 executionId 全绿）
// ===========================================================================

describe('安装单飞：同 taskId 串行、异 taskId 不互相阻塞', () => {
  it('同 taskId 的两次并发安装只跑一次 npm（key 必须是 taskId）', async () => {
    // 每次 npm 调用都卡住，直到测试手动放行——这样才能观察到"是否并行"。
    const releases: Array<() => void> = [];
    let inFlight = 0;
    let maxInFlight = 0;
    mockRunCommand.mockImplementation(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise<void>((resolve) => releases.push(resolve));
      inFlight -= 1;
      return { status: 0, stdout: '', stderr: '' };
    });

    const a = installNodeDependencies(makeCtx({ executionId: 'exec-a', taskId: 'task-same' }));
    const b = installNodeDependencies(makeCtx({ executionId: 'exec-b', taskId: 'task-same' }));

    // 让两个调用都走到队列（各自 await 到 queueTaskInstall 内部）。
    await new Promise((r) => setImmediate(r));
    expect(mockRunCommand).toHaveBeenCalledTimes(1);

    // 放行第一次；第二次随后才被允许启动。
    releases.shift()!();
    await a;
    await new Promise((r) => setImmediate(r));
    expect(mockRunCommand).toHaveBeenCalledTimes(2);
    releases.shift()!();
    await b;

    // 关键断言：两个同 taskId 的安装从未同时在飞。
    expect(maxInFlight).toBe(1);
  });

  it('不同 taskId 的安装互不阻塞（不是把全局串行当成单飞）', async () => {
    const releases: Array<() => void> = [];
    mockRunCommand.mockImplementation(async () => {
      await new Promise<void>((resolve) => releases.push(resolve));
      return { status: 0, stdout: '', stderr: '' };
    });

    const a = installNodeDependencies(makeCtx({ executionId: 'exec-a', taskId: 'task-a' }));
    const b = installNodeDependencies(makeCtx({ executionId: 'exec-b', taskId: 'task-b' }));

    await new Promise((r) => setImmediate(r));
    // 两个不同 taskId ⇒ 两条独立的队列 ⇒ 两次 npm 同时在飞。
    expect(mockRunCommand).toHaveBeenCalledTimes(2);

    releases.forEach((r) => r());
    await Promise.all([a, b]);
  });
});

// ===========================================================================
// ② npm argv 形态（反证：把子命令 install 挪到末尾全绿）
// ===========================================================================

describe('npm argv 形态', () => {
  it('子命令 install 在第一位，--prefix 紧跟其后（顺序即语义）', async () => {
    await installNodeDependencies(makeCtx({ requirements: ['left-pad', 'lodash'] }));

    expect(mockRunCommand).toHaveBeenCalledTimes(1);
    const [cmd, args] = mockRunCommand.mock.calls[0];
    expect(String(cmd)).toMatch(/^npm(\.cmd)?$/);
    expect(args.slice(0, 2)).toEqual(['install', '--prefix']);
    // --prefix 的值是任务隔离目录（不是 workDir 本身）。
    expect(args[2]).toBe(path.join(WORK_DIR, '.node_modules', 'task-di'));
    // 包名在末尾，且逐个透传（不合并成一个字符串）。
    expect(args.slice(3)).toEqual(['left-pad', 'lodash']);
  });

  it('配置了任一凭据时追加 --ignore-scripts（且仍在包名之前）', async () => {
    (config as any).npmRegistryToken = 'tok';
    try {
      await installNodeDependencies(makeCtx({ requirements: ['left-pad'] }));
      const [, args] = mockRunCommand.mock.calls[0];
      expect(args).toContain('--ignore-scripts');
      expect(args.indexOf('--ignore-scripts')).toBeLessThan(args.indexOf('left-pad'));
    } finally {
      (config as any).npmRegistryToken = '';
    }
  });
});

// ===========================================================================
// ③ npm 安装预算（反证：300_000 改成 3_000 全绿）
// ===========================================================================

describe('npm 安装预算', () => {
  it('透传 300s 预算与 abort signal 给 runCommand', async () => {
    const controller = new AbortController();
    await installNodeDependencies(makeCtx({ signal: controller.signal }));

    const [, , opts] = mockRunCommand.mock.calls[0];
    expect(opts!.timeout).toBe(300_000);
    expect(opts!.signal).toBe(controller.signal);
    // cwd 是本执行的私有工作目录（不是共享的 WORK_DIR）。
    expect(opts!.cwd).toBe(path.join(WORK_DIR, 'exec-di-1'));
  });
});

// ===========================================================================
// 回归护栏：单飞队列不会把取消错误转嫁给未被取消的等待者
// ===========================================================================

describe('单飞队列与取消语义', () => {
  it('leader 失败不会让 follower 误判为"自己也被取消"（isAborted 逐执行读）', async () => {
    let first = true;
    mockRunCommand.mockImplementation(async () => {
      if (first) {
        first = false;
        return { status: 1, stdout: '', stderr: 'boom' };
      }
      return { status: 0, stdout: '', stderr: '' };
    });

    const a = installNodeDependencies(makeCtx({ executionId: 'exec-a', taskId: 'task-q' }));
    const b = installNodeDependencies(makeCtx({ executionId: 'exec-b', taskId: 'task-q' }));

    // leader 失败 → 自己的错误信息带 boom（不是 ExecutionCancelledError）。
    await expect(a).rejects.toThrow(/依赖安装失败：boom/);
    // follower 既没被取消、也不继承 leader 的失败——它自己那次安装成功。
    await expect(b).resolves.toBe(path.join(WORK_DIR, '.node_modules', 'task-q'));
  });

  it('未被取消时，job 抛出的普通错误保持原样（不得被误标成 ExecutionCancelledError）', async () => {
    // 反向：队列的 isAborted() 若恒为 true，一次真正的 npm 崩溃会被伪装成
    // 「被取消」，worker 于是走 skip 分支——任务既没有失败回调也没有终态。
    mockRunCommand.mockImplementation(async () => {
      throw new Error('npm exploded');
    });

    await expect(
      installNodeDependencies(makeCtx({ isAborted: () => false })),
    ).rejects.toThrow(/npm exploded/);
  });

  it('安装进行中被 kill：普通错误被转成 ExecutionCancelledError（改动2 的队列语义）', async () => {
    // 关键窗口：job 入口的 isAborted() 检查**之后**才发生中止。此刻 npm 进程树
    // 已被 killProcessTree 杀掉，runCommand 以一个**普通**错误收尾；若队列不把
    // 它转成 ExecutionCancelledError，worker 会把「被取消」当成「安装失败」，
    // 走失败回调而不是 skip 分支（容量/回调双写）。
    let aborted = false;
    mockRunCommand.mockImplementation(async () => {
      aborted = true; // kill 端点在这一刻置位
      throw new Error('npm killed');
    });

    await expect(
      installNodeDependencies(
        makeCtx({ executionId: 'exec-k', taskId: 'task-k', isAborted: () => aborted }),
      ),
    ).rejects.toMatchObject({ name: 'ExecutionCancelledError' });
  });

  it('已中止的执行在安装前就抛 ExecutionCancelledError，且不 spawn npm', async () => {
    await expect(
      installNodeDependencies(makeCtx({ isAborted: () => true })),
    ).rejects.toMatchObject({ name: 'ExecutionCancelledError' });
    expect(mockRunCommand).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// 回归护栏：python 侧的两条红线（glue 不建 venv / 声明版本才用池）
// ===========================================================================

describe('python 安装分派', () => {
  it('glue 任务即使有 requirements 也不建 venv', async () => {
    const { resolvePythonRuntime } = require('./execute-dependency-install');
    const ctx = makeCtx({ runtime: 'python', isGlueScript: true, requirements: ['requests'] });
    const out = await resolvePythonRuntime(ctx);
    expect(mockEnsureVenv).not.toHaveBeenCalled();
    expect(out).toEqual({ pythonBinFromVenv: null, resolvedInterpreter: null });
  });

  it('venv 目录名经 setVenvDirName 回写（TTL 保护集的唯一派生点）', async () => {
    const { resolvePythonRuntime } = require('./execute-dependency-install');
    const setVenvDirName = jest.fn();
    const ctx = makeCtx({
      runtime: 'python',
      requirements: ['requests'],
      declaredVersion: '3.12',
      setVenvDirName,
    });
    await resolvePythonRuntime(ctx);
    expect(setVenvDirName).toHaveBeenCalledWith('task-di-3.12');
    // venv 名同时进入 uv 的 --python 解析与目录派生，两处必须同源。
    expect(mockEnsureVenv).toHaveBeenCalledWith(
      expect.objectContaining({ venvDir: path.join(WORK_DIR, '.venvs', 'task-di-3.12') }),
    );
  });
});

// ===========================================================================
// 回归护栏：E-26 引号（搬迁后仍是同一实现）
// ===========================================================================

describe('quoteShellArgForPlatform', () => {
  it('只在 win32 且含元字符时加引号', () => {
    expect(quoteShellArgForPlatform('/tmp/My Tasks/nm', 'win32')).toBe('"/tmp/My Tasks/nm"');
    expect(quoteShellArgForPlatform('/tmp/My Tasks/nm', 'linux')).toBe('/tmp/My Tasks/nm');
  });
});
