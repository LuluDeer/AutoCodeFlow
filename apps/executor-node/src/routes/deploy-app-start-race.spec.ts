/**
 * R6 · task-27：`startApp` 的 **abort 竞态**（发布之后、spawn 之前的窗口）。
 *
 * ## 被钉住的两条不变量
 *
 *   ① 「登记表有、进程没起」与「进程起了、登记表没有」都不得出现。判据用
 *      **真实子进程**：进程存在性用 `process.kill(pid, 0)`，登记表用
 *      `runningApps` / `runningAppRoots` / `daemonSpecs` 三个 Map 的实际内容。
 *   ② 停机信号恰在 spawn 前到达时的语义是**明确**的：拒绝启动并上报可归因
 *      失败（`executor_restart`），而不是「起一个没人管的孤儿进程」。
 *
 * ## 窗口怎么构造（生产上是关的，所以必须注入）
 *
 * 从 `throwIfDeployAborted('依赖安装')` 到 `startApp` 之间当前全是同步代码，
 * JS 单线程下 abort 结构上插不进来。`deploy-app-launch.ts` 的
 * `setAppLaunchHooksForTest({ onBeforeSpawn })` 把这个位置暴露成注入点：
 * 钩子在 spawn **之前**调用，正好等于「发布已发生、进程未起」的时刻。这不是
 * 给生产加锁——它是让这个**将来可能被一个 `await` 重新打开**的窗口保持可测。
 */
import * as path from 'path';
import type { ChildProcess } from 'child_process';

const realFs: typeof import('fs') = require('fs');

jest.mock('../config', () => {
  const fsMod = require('fs');
  const osMod = require('os');
  const pathMod = require('path');
  const workDir = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), 'acf-app-start-race-'));
  return {
    config: {
      workDir,
      npmRegistryUrl: '',
      pythonRegistryUrl: '',
      uvPythonInstallDir: pathMod.join(workDir, 'interpreters'),
      uvBin: '',
      pypiRegistryUrl: '',
      pypiExtraIndexUrl: '',
      token: 'test-shared-token',
      allowPrivateNetwork: true,
      adminApiUrl: '',
      adminApiUrlInternal: '',
      adminApiUrlExternal: '',
      executorAddress: '',
      executorAddressPublic: '',
    },
  };
});

const mockPost = jest.fn(async (_url: string, _body?: unknown) => ({ data: {} }));
jest.mock('../admin-client', () => ({
  post: (url: string, body?: unknown) => mockPost(url, body),
}));
jest.mock('../logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../shutdown-state', () => ({
  isExecutorShuttingDown: jest.fn(() => false),
  setExecutorShuttingDown: jest.fn(),
  resetShutdownStateForTest: jest.fn(),
}));

import {
  abortDeployInFlight,
  daemonSpecs,
  resetDaemonRestartState,
  resetDeployAbortForTest,
  runningAppRoots,
  runningApps,
  startApp,
} from './deploy';
import {
  launchAppProcess,
  registerAppProcess,
  resetAppLaunchHooksForTest,
  setAppLaunchHooksForTest,
} from './deploy-app-launch';
import { config } from '../config';

const workDir = (config as unknown as { workDir: string }).workDir;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killPid(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
  }
}

/** 真实进程：sleep 很久，pid 可观察，退出可被 SIGKILL 收掉。 */
function realDeployDir(tag: string): string {
  const dir = path.join(workDir, 'apps', 'race-app', 'releases', tag);
  realFs.mkdirSync(dir, { recursive: true });
  realFs.writeFileSync(path.join(dir, 'main.sh'), '#!/bin/sh\nsleep 120\n', { mode: 0o755 });
  return dir;
}

afterEach(() => {
  for (const child of runningApps.values()) killPid(child.pid);
  runningApps.clear();
  runningAppRoots.clear();
  resetDaemonRestartState();
  resetAppLaunchHooksForTest();
  resetDeployAbortForTest();
  mockPost.mockClear();
});

describe('startApp abort 竞态（spawn 前窗口）', () => {
  it('停机信号在 spawn 前到达 ⇒ 拒绝启动：无进程、三张登记表都为空、失败可归因', () => {
    const deployDir = realDeployDir('abort-before-spawn');
    // 钩子模拟「发布已发生、进程未起」时停机信号到达。
    setAppLaunchHooksForTest({ onBeforeSpawn: () => abortDeployInFlight() });

    expect(() =>
      startApp('dep-race-1', path.join(workDir, 'apps', 'race-app'), deployDir, 'shell', 'main.sh', 'daemon', {}),
    ).toThrow(/部署已中止：执行器正在停机（阶段：启动应用 dep-race-1）/);

    // ① 进程没起：登记表与进程表必须同时为空（不能只清一半）。
    expect(runningApps.has('dep-race-1')).toBe(false);
    expect(runningAppRoots.has('dep-race-1')).toBe(false);
    expect(daemonSpecs.has('dep-race-1')).toBe(false);
    // ② 失败文案含「正在停机」⇒ 分类器命中 executor_restart（可归因，不是 UNKNOWN）。
    let caught: Error | null = null;
    try {
      setAppLaunchHooksForTest({ onBeforeSpawn: () => abortDeployInFlight() });
      startApp('dep-race-1b', path.join(workDir, 'apps', 'race-app'), deployDir, 'shell', 'main.sh', 'daemon', {});
    } catch (err) {
      caught = err as Error;
    }
    expect(caught).not.toBeNull();
    expect(String(caught!.message)).toMatch(/正在停机/);
    expect(String(caught!.message)).toMatch(/阶段：启动应用 dep-race-1b/);
  });

  it('未停机 ⇒ 进程与三张登记表严格同步出现（不存在「起了但没登记」）', async () => {
    const deployDir = realDeployDir('normal-spawn');
    const appRoot = path.join(workDir, 'apps', 'race-app');
    startApp('dep-race-2', appRoot, deployDir, 'shell', 'main.sh', 'daemon', {});

    const child = runningApps.get('dep-race-2');
    expect(child).toBeTruthy();
    expect(child!.pid).toBeDefined();
    expect(isAlive(child!.pid!)).toBe(true);
    // 三张表在同一次调用里一起登记：daemon 重启能力、appRoot 反查（uninstall）、
    // 进程句柄（app-stop / 停机日志）都必须在。
    expect(runningAppRoots.get('dep-race-2')).toBe(appRoot);
    expect(daemonSpecs.has('dep-race-2')).toBe(true);
    // app.log 被真实创建（startApp 的日志接管走的是真实 fs）。createWriteStream
    // 的 open 是异步的——等一轮事件循环再断言，别把「还没 open」当成没接管。
    for (let i = 0; i < 50 && !realFs.existsSync(path.join(deployDir, 'app.log')); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(realFs.existsSync(path.join(deployDir, 'app.log'))).toBe(true);
  });

  it('spawn 失败（pid 缺失）⇒ 不登记，登记表不出现「有条目、无进程」', () => {
    const fakeChild = { pid: undefined } as unknown as ChildProcess;
    const apps = new Map<string, ChildProcess>();
    const roots = new Map<string, string>();

    expect(registerAppProcess(apps, roots, 'dep-race-3', '/root', fakeChild)).toBe(false);
    expect(apps.has('dep-race-3')).toBe(false);
    expect(roots.has('dep-race-3')).toBe(false);

    // 反证：有 pid 时必须登记（否则上面那条断言等于在测一个永远不登记的实现）。
    expect(registerAppProcess(apps, roots, 'dep-race-3', '/root', { pid: 4242 } as ChildProcess)).toBe(true);
    expect(apps.get('dep-race-3')?.pid).toBe(4242);
    expect(roots.get('dep-race-3')).toBe('/root');
  });

  it('钩子位置精确：onBeforeSpawn 在 spawn 之前调用一次，且不改变未停机路径', () => {
    const calls: string[] = [];
    let aborted = false;
    setAppLaunchHooksForTest({ onBeforeSpawn: (id) => calls.push(id) });

    const spawned = launchAppProcess('dep-race-4', () => aborted, () => {
      calls.push('spawn');
      return { pid: 1 } as ChildProcess;
    });
    expect(spawned.pid).toBe(1);
    expect(calls).toEqual(['dep-race-4', 'spawn']);

    // 已停机 ⇒ spawn 一次都不调用（这才是「拒绝启动」而不是「起了再杀」）。
    aborted = true;
    calls.length = 0;
    expect(() =>
      launchAppProcess('dep-race-5', () => aborted, () => {
        calls.push('spawn');
        return { pid: 2 } as ChildProcess;
      }),
    ).toThrow(/正在停机/);
    expect(calls).toEqual([]);
  });
});
