/**
 * 中断收口（Round 5 · task-25）：`/api/deploy` provisioning 的 abort/停机路径。
 *
 * 为什么这份用例**不用 mock 的 fs / child_process**：deploy.spec.ts 把两者整体
 * 替身化，那正是"孤儿进程 + tmp 残留"能一直藏在绿线后面的原因——mock 的子进程
 * 永远"能被 kill"，mock 的 fs 永远"删掉了"。本文件用**真实进程 + 真实文件系统**
 * 断言三件事：
 *   ① 永不退出的 provisioning 子进程（含其孙进程）在 abort 后被**整组回收**；
 *   ② `apps/<appId>/tmp` 不留残留（压缩包 / 解压目录都不留）；
 *   ③ 原始失败原因不被吞（failureReason 仍可归因，且明确标注"执行器停机"）。
 *
 * 注入方式：把假的 `git` / `python3` 可执行文件放到临时目录并前置到 PATH——
 * 这是"可控 stub"，不依赖真实网络、不下载任何包，但走的是**真实 spawn 路径**
 * （runCommand → detached 进程组 → killProcessTree）。
 */
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import type { AddressInfo } from 'net';
import express from 'express';
import request from 'supertest';

// 真实 fs：`require` 拿到的是**模块本体**（namespace import 会被 __importStar
// 包一层 getter，spyOn 改不动），spyOn 才能作用到 deploy.ts 里的调用点。
 
const realFs: typeof import('fs') = require('fs');

jest.mock('../config', () => {
  // 工厂在模块加载期执行，不能用外部变量（jest 提升），故这里就地建临时目录。
   
  const fs = require('fs');
   
  const osMod = require('os');
   
  const pathMod = require('path');
  const workDir = fs.mkdtempSync(pathMod.join(osMod.tmpdir(), 'acf-deploy-abort-'));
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

jest.mock('../admin-client', () => ({
  post: jest.fn().mockResolvedValue({ data: {} }),
}));

jest.mock('../logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock('../shutdown-state', () => ({
  isExecutorShuttingDown: jest.fn(() => false),
  setExecutorShuttingDown: jest.fn(),
  resetShutdownStateForTest: jest.fn(),
}));

/**
 * jest 的 sandbox `process.env` **不是**子进程实际继承的那份（实测：
 * `spawn` 不带 env 时用的是真实进程环境，看不到用例里改的 PATH）。本文件要靠
 * PATH 注入假 `git`/`python3`，所以给 runCommand 包一层显式 env 透传——
 * 其余行为（spawn/detached/组杀/abort）全部走**真实实现**，不是替身。
 */
jest.mock('../run-command', () => {
  const actual = jest.requireActual('../run-command');
  return {
    ...actual,
    runCommand: (cmd: string, args: string[], opts: Record<string, unknown> = {}) =>
      actual.runCommand(cmd, args, {
        ...opts,
        env: { ...process.env, ...((opts.env as NodeJS.ProcessEnv) ?? {}) },
      }),
  };
});

/**
 * 同一条理由的另一半：`probeExecutableReal` 用 `buildChildEnv()` 建 env，而它
 * 读的是**真实** `process.env`（jest sandbox 之外）——于是探测子进程同样看不到
 * 用例注入的 PATH。这里只把 PATH 覆写成 sandbox 里那份，白名单语义（哪些键
 * 允许转发）仍由真实 `buildChildEnv` 决定，不改变生产行为。
 */
jest.mock('../env-whitelist', () => {
  const actual = jest.requireActual('../env-whitelist');
  return {
    ...actual,
    buildChildEnv: (extra: Record<string, string | undefined> = {}) => {
      const env = actual.buildChildEnv(extra);
      if (process.env.PATH) env.PATH = process.env.PATH;
      return env;
    },
  };
});

import {
  abortDeployInFlight,
  buildDeploymentPaths,
  cleanupDeployTmpArtifacts,
  deployRouter,
  describeDeployFailure,
  resetDeployAbortForTest,
} from './deploy';
import { invalidateToolchain } from '../toolchain';
import { config } from '../config';
import { logger } from '../logger';

const app = express();
app.use(express.json());
app.use('/api', deployRouter);

const workDir = (config as unknown as { workDir: string }).workDir;
const postMock = (require('../admin-client') as { post: jest.Mock }).post;

/** 进程是否还活着（ESRCH ⇒ 已回收）。 */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 8_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  expect(predicate()).toBe(true);
}

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)),
  );
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

/** 失败心跳（status='failed'）——deploy 的终态上报口。 */
function failedHeartbeats(): Array<{ message?: string }> {
  return postMock.mock.calls
    .filter(
      (c) =>
        c[0] === '/api/app-deployments/heartbeat' &&
        (c[1] as { status?: string })?.status === 'failed',
    )
    .map((c) => c[1] as { message?: string });
}

describe('deploy 中断收口（真实进程 + 真实 fs）', () => {
  const savedPath = process.env.PATH;
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    postMock.mockClear();
    resetDeployAbortForTest();
    invalidateToolchain();
  });

  afterEach(() => {
    spawnShimRestore?.();
    spawnShimRestore = null;
    process.env.PATH = savedPath;
    for (const fn of cleanups.splice(0)) {
      try {
        fn();
      } catch {
        /* best effort */
      }
    }
    invalidateToolchain();
    resetDeployAbortForTest();
  });

  /** 建一个只含指定可执行 stub 的 bin 目录并前置到 PATH。 */
  function fakeBin(scripts: Record<string, string>): string {
    const dir = realFs.mkdtempSync(path.join(os.tmpdir(), 'acf-fakebin-'));
    for (const [name, body] of Object.entries(scripts)) {
      const file = path.join(dir, name);
      realFs.writeFileSync(file, body, { mode: 0o755 });
    }
    // win32 的 PATH 分隔符是 `;`；path.delimiter 在 POSIX 上仍是 `:`，原行为不变。
    process.env.PATH = `${dir}${path.delimiter}${savedPath}`;
    cleanups.push(() => realFs.rmSync(dir, { recursive: true, force: true }));
    return dir;
  }

  /** 永不退出、且忽略 SIGTERM 的 shell 循环（只有 SIGKILL/整组回收能收掉它）。 */
  function hangScript(pidFile: string, extra = ''): string {
    return `#!/bin/sh
echo "$$" > '${pidFile}'
${extra}
trap "" TERM
while :; do sleep 1; done
`;
  }

  /**
   * win32 等价夹具（真机）：cmd.exe 启动器 + node 脚本。
   *
   * 注意 `.cmd` 文件**必须**经 `shell:true` 调用：CreateProcess 只会给无扩展名
   * 命令补 `.exe`，PATH 里的 `.cmd` 对 `spawn('git')` 完全不可见（真机反而命中
   * runner 自带的 git.exe），这就是上一轮夹具在真 Windows 上造不出 pid 文件的
   * 根因。installWinSpawnShim 只把这两个命令的执行解析改成 `shell:true`，
   * 子进程本身仍是真进程、真父子进程树、真 taskkill /T /F。
   * POSIX 仍走上面的 /bin/sh 脚本，一个字节都不改。
   */
  function winCmdStubs(
    name: string,
    opts: { pidFile?: string; childPidFile?: string; version?: string; hang?: boolean } = {},
  ): Record<string, string> {
    const js =
      `const fs=require('fs');\n` +
      `const cp=require('child_process');\n` +
      (opts.pidFile ? `fs.writeFileSync(${JSON.stringify(opts.pidFile)},String(process.pid));\n` : '') +
      (opts.childPidFile
        ? `const g=cp.spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});\n` +
          `fs.writeFileSync(${JSON.stringify(opts.childPidFile)},String(g.pid));\n`
        : '') +
      (opts.version ? `console.log(${JSON.stringify(opts.version)});\n` : '') +
      (opts.hang ? `setInterval(()=>{},1000);\n` : `process.exit(0);\n`);
    return {
      [`${name}.cmd`]: `@echo off\r\n"${process.execPath}" "%~dp0${name}-tree.js" %*\r\n`,
      [`${name}-tree.js`]: js,
    };
  }

  const realCp: typeof import('child_process') = require('child_process');
  let spawnShimRestore: (() => void) | null = null;

  /** 只在真 Windows 安装：把 `git`/`python3` 的 spawn 解析改到 `.cmd` + shell。 */
  function installWinSpawnShim(dir: string): void {
    if (path.sep !== '\\') return; // POSIX / 强制 platform 模拟：无 CreateProcess，无需 shim
    const actual = realCp.spawn;
    const spy = jest.spyOn(realCp, 'spawn').mockImplementation(((cmd: any, args: any, opts: any) => {
      if ((cmd === 'git' || cmd === 'python3') && realFs.existsSync(path.join(dir, `${cmd}.cmd`))) {
        return (actual as any)(path.join(dir, `${cmd}.cmd`), args, { ...(opts ?? {}), shell: true });
      }
      return (actual as any)(cmd, args, opts);
    }) as any);
    spawnShimRestore = () => spy.mockRestore();
  }

  it('① ② ③ abort：整组回收子进程、tmp 无残留、失败原因可归因', async () => {
    const pidFile = path.join(os.tmpdir(), `acf-git-${process.pid}-${Date.now()}.pid`);
    const childPidFile = `${pidFile}.child`;
    cleanups.push(() => {
      try {
        realFs.unlinkSync(pidFile);
      } catch {
        /* ignore */
      }
      try {
        realFs.unlinkSync(childPidFile);
      } catch {
        /* ignore */
      }
    });

    if (process.platform === 'win32' && path.sep === '\\') {
      installWinSpawnShim(fakeBin(winCmdStubs('git', { pidFile, childPidFile, hang: true })));
    } else {
      // `git clone` 永不退出，并再拉一个孙进程：父进程死了孙进程还在 = 没整组回收。
      fakeBin({
        git: hangScript(
          pidFile,
          `sh -c 'trap "" TERM; while :; do sleep 1; done' &\necho "$!" > '${childPidFile}'`,
        ),
      });
    }

    const payload = {
      deploymentId: 'dep-abort-1',
      applicationId: 'app-abort',
      appName: 'Abort App',
      gitRepo: 'https://example.com/repo.git',
      gitBranch: 'main',
      runtime: 'shell',
      entrypoint: 'app.sh',
      runMode: 'scheduled',
      version: '1.0.0',
    };
    const paths = buildDeploymentPaths(workDir, payload.applicationId, payload.deploymentId, payload.version);

    const res = await request(app).post('/api/deploy').send(payload);
    expect(res.status).toBe(200);

    // 前置条件：provisioning 子进程与其孙进程都真的跑起来了。
    await waitFor(() => realFs.existsSync(pidFile) && realFs.existsSync(childPidFile));
    const gitPid = Number(realFs.readFileSync(pidFile, 'utf8').trim());
    const grandchildPid = Number(realFs.readFileSync(childPidFile, 'utf8').trim());
    expect(isAlive(gitPid)).toBe(true);
    expect(isAlive(grandchildPid)).toBe(true);

    // 触发停机 abort（与 main.ts gracefulShutdown 同一条入口）。
    abortDeployInFlight();

    // ① 整组回收：父与孙都必须消失。
    await waitFor(() => !isAlive(gitPid) && !isAlive(grandchildPid));

    // ③ 失败原因仍可归因：终态上报必须带"执行器停机"且保留原始失败。
    await waitFor(() => failedHeartbeats().length > 0);
    const reason = failedHeartbeats()[0]?.message ?? '';
    expect(reason).toMatch(/执行器正在停机|部署已中止/);

    // ② tmp 无残留：解压目录与压缩包都不留，tmp 目录本身也不留空壳。
    await waitFor(() => !realFs.existsSync(paths.extractDir));
    expect(realFs.existsSync(paths.extractDir)).toBe(false);
    if (realFs.existsSync(paths.tmpDir)) {
      expect(realFs.readdirSync(paths.tmpDir)).toEqual([]);
    }
    // abort 之后不得发布 release（current 软链不能被切过去）。
    expect(realFs.existsSync(paths.currentLink)).toBe(false);
  }, 30_000);

  it('② 下载成功但解压失败：tmp/ 不得留下 zip 压缩包（abortDeployInFlight 之外的失败路径）', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end('this is definitely not a zip archive');
    });
    const port = await listen(server);
    cleanups.push(() => {
      void closeServer(server);
    });
    // 本地夹具只能绑 127.0.0.1，而契约里 loopback 恒拒（开关也放行不了）——
    // 闸本身由 lib/ssrf-guard.spec.ts 覆盖，这里只测 deploy 的清理语义。
    const guard = require('../lib/ssrf-guard') as typeof import('../lib/ssrf-guard');
    const guardSpies = [
      jest.spyOn(guard, 'assertSafeHttpUrl').mockImplementation(() => {}),
      jest.spyOn(guard, 'assertSafeDnsResolution').mockResolvedValue([]),
    ];
    cleanups.push(() => {
      for (const s of guardSpies) s.mockRestore();
    });

    const payload = {
      deploymentId: 'dep-badzip-1',
      applicationId: 'app-badzip',
      appName: 'Bad Zip App',
      packageUrl: `http://127.0.0.1:${port}/pkg.zip`,
      runtime: 'shell',
      entrypoint: 'app.sh',
      runMode: 'scheduled',
      version: '1.0.0',
    };
    const paths = buildDeploymentPaths(workDir, payload.applicationId, payload.deploymentId, payload.version);
    const zipPath = path.join(paths.tmpDir, `${paths.releaseKey.split('/').join('-')}.zip`);

    const res = await request(app).post('/api/deploy').send(payload);
    expect(res.status).toBe(200);

    await waitFor(() => failedHeartbeats().length > 0);
    // 原始失败原因必须保留（不是一句 "部署失败"）。
    expect(failedHeartbeats()[0]?.message ?? '').toMatch(/压缩包|zip|归档/i);

    await waitFor(() => !realFs.existsSync(zipPath));
    expect(realFs.existsSync(zipPath)).toBe(false);
    expect(realFs.existsSync(paths.extractDir)).toBe(false);
    if (realFs.existsSync(paths.tmpDir)) {
      expect(realFs.readdirSync(paths.tmpDir)).toEqual([]);
    }
  }, 30_000);

  it('③ 清理本身失败时不得吞掉原始失败原因（仍上报 failed，不炸成 unhandled rejection）', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end('not a zip either');
    });
    const port = await listen(server);
    cleanups.push(() => {
      void closeServer(server);
    });
    const guard = require('../lib/ssrf-guard') as typeof import('../lib/ssrf-guard');
    const guardSpies = [
      jest.spyOn(guard, 'assertSafeHttpUrl').mockImplementation(() => {}),
      jest.spyOn(guard, 'assertSafeDnsResolution').mockResolvedValue([]),
    ];
    cleanups.push(() => {
      for (const s of guardSpies) s.mockRestore();
    });

    // Windows 生产形态：刚被 kill 的子进程仍持有句柄 → rmSync 抛 EBUSY/EPERM。
    const realRmSync = realFs.rmSync.bind(realFs);
    const rmSpy = jest.spyOn(realFs, 'rmSync').mockImplementation((target: any, opts: any) => {
      if (String(target).includes('-extracting')) {
        const err = new Error('EBUSY: resource busy or locked') as NodeJS.ErrnoException;
        err.code = 'EBUSY';
        throw err;
      }
      return realRmSync(target, opts);
    });
    cleanups.push(() => rmSpy.mockRestore());

    const payload = {
      deploymentId: 'dep-busy-1',
      applicationId: 'app-busy',
      appName: 'Busy App',
      packageUrl: `http://127.0.0.1:${port}/pkg.zip`,
      runtime: 'shell',
      entrypoint: 'app.sh',
      runMode: 'scheduled',
      version: '1.0.0',
    };

    const res = await request(app).post('/api/deploy').send(payload);
    expect(res.status).toBe(200);

    await waitFor(() => failedHeartbeats().length > 0);
    const reason = failedHeartbeats()[0]?.message ?? '';
    expect(reason).toMatch(/压缩包|zip|归档/i);
    // 清理失败本身要留痕，但不能覆盖原始原因。
    expect(
      (logger.warn as unknown as jest.Mock).mock.calls.some((c) =>
        /Failed to clean temporary artifact/.test(String(c[0])),
      ),
    ).toBe(true);
  }, 30_000);

  it('① abort 必须覆盖 prewarm 的探测子进程（toolchain probe），不留孤儿', async () => {
    const probePidFile = path.join(os.tmpdir(), `acf-probe-${process.pid}-${Date.now()}.pid`);
    cleanups.push(() => {
      try {
        realFs.unlinkSync(probePidFile);
      } catch {
        /* ignore */
      }
    });

    if (process.platform === 'win32' && path.sep === '\\') {
      // git clone 立刻成功（且能应答 --version 探测），把流程推进到 prewarm；
      // python3 探测子进程永不退出：abort 若覆盖不到它，drain 要等自身 5s 超时。
      installWinSpawnShim(
        fakeBin({
          ...winCmdStubs('git', { version: 'git version 2.43.0' }),
          ...winCmdStubs('python3', { pidFile: probePidFile, hang: true }),
        }),
      );
    } else {
      fakeBin({
        // clone 立刻成功，把流程推进到 prewarm（probeToolchain）。
        git: '#!/bin/sh\nexit 0\n',
        // 探测用的 python3 永不退出（且忽略 TERM）：abort 若覆盖不到这里，它要一直
        // 挂到自身 5s 超时才被自己的 timeout 杀掉——停机 drain 就被它拖住。
        python3: hangScript(probePidFile),
      });
    }

    const payload = {
      deploymentId: 'dep-probe-1',
      applicationId: 'app-probe',
      appName: 'Probe App',
      gitRepo: 'https://example.com/repo.git',
      gitBranch: 'main',
      runtime: 'node',
      entrypoint: 'index.js',
      runMode: 'scheduled',
      version: '1.0.0',
    };

    const res = await request(app).post('/api/deploy').send(payload);
    expect(res.status).toBe(200);

    await waitFor(() => realFs.existsSync(probePidFile));
    const probePid = Number(realFs.readFileSync(probePidFile, 'utf8').trim());

    expect(isAlive(probePid)).toBe(true);

    abortDeployInFlight();

    // 修复前：探测子进程要等自身 5s 超时才死（即 abort 覆盖不到），且流程继续
    // 发布 release 并上报 running。这里用 2s 窗口把两者区分开——2s 内死掉只能
    // 是 abort 掐断的（自身超时是 5s）。
    await waitFor(() => !isAlive(probePid), 2_000);

    await waitFor(() => failedHeartbeats().length > 0);
    expect(
      postMock.mock.calls.some(
        (c) =>
          c[0] === '/api/app-deployments/heartbeat' &&
          (c[1] as { status?: string })?.status === 'running',
      ),
    ).toBe(false);
  }, 30_000);

  it('describeDeployFailure：abort 归因必须叠加在原始原因上，不得替换它', () => {
    expect(describeDeployFailure(new Error('git clone 执行失败'), false)).toBe('git clone 执行失败');
    const aborted = describeDeployFailure(new Error('git clone 执行失败'), true);
    expect(aborted).toContain('git clone 执行失败');
    expect(aborted).toMatch(/执行器正在停机|部署已中止/);
    // 已经是中止消息时不得重复叠加。
    const once = describeDeployFailure(new Error('部署已中止：执行器正在停机（阶段：provisioning）'), true);
    expect(once.match(/执行器正在停机/g)).toHaveLength(1);
  });

  it('cleanupDeployTmpArtifacts：清理失败只 warn，绝不抛（否则会吞掉原始失败）', () => {
    const dir = realFs.mkdtempSync(path.join(os.tmpdir(), 'acf-cleanup-'));
    cleanups.push(() => realFs.rmSync(dir, { recursive: true, force: true }));
    const extractDir = path.join(dir, 'x-extracting');
    realFs.mkdirSync(extractDir, { recursive: true });
    realFs.writeFileSync(path.join(dir, 'x.zip'), 'z');

    const realRmSync = realFs.rmSync.bind(realFs);
    const spy = jest.spyOn(realFs, 'rmSync').mockImplementation((target: any, opts: any) => {
      if (String(target).includes('x-extracting')) {
        const err = new Error('EPERM: operation not permitted') as NodeJS.ErrnoException;
        err.code = 'EPERM';
        throw err;
      }
      return realRmSync(target, opts);
    });
    cleanups.push(() => spy.mockRestore());

    expect(() =>
      cleanupDeployTmpArtifacts(
        { tmpDir: dir, extractDir },
        path.join(dir, 'x.zip'),
      ),
    ).not.toThrow();
    // zip 仍要被清掉（清理是按产物逐个 best-effort，不是全有全无）。
    expect(realFs.existsSync(path.join(dir, 'x.zip'))).toBe(false);
  });
});
