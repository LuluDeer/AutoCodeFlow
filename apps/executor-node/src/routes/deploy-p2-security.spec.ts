/**
 * executor-node 审计（2026-12）两个 P2 的回归：
 *
 * P2-A：`startApp` 的 node/python 分支此前把 `entrypoint` 原样放进 `args`，
 * `../../../etc/foo.js` 可以指向 deployDir 外可读的 JS/Python 文件。本文件用
 * **真实临时目录 + 真实符号链接**（不 mock fs）验证：合法的 `dist/main.js` /
 * Windows 分隔符照常启动；`..`、绝对路径越界与符号链接逃逸在 spawn 前拒绝。
 *
 * P2-B：`/api/deploy` 的 gitRepo 此前只有 scheme/`-` 前缀校验，没有 execute.ts
 * 同款 SSRF 闸；clone 失败 stderr 原样进错误文案（可能回显 `user:token@`）。
 * 本文件验证：凭据闸先于网络闸（拒绝文案不含 secret）、IP/DNS 级受限地址 400、
 * clone stderr 的 userinfo 打码且 host/path 保留。
 *
 * 与 deploy.spec.ts 的分工：那个文件把 fs/child_process 整体替身化（编排用例的
 * 成本低），本文件专门补“真实路径判定”这一层，避免 mock 掩盖 realpath 语义。
 */
import express from 'express';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import request from 'supertest';

jest.mock('child_process');

jest.mock('../config', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-deploy-p2-'));
  return {
    config: {
      workDir,
      npmRegistryUrl: '',
      pythonRegistryUrl: '',
      uvPythonInstallDir: path.join(workDir, 'interpreters'),
      uvBin: '',
      pypiRegistryUrl: '',
      pypiExtraIndexUrl: '',
      token: 'test-shared-token',
      // P2-B 的私网用例：默认关闭开关，私网 IPv4 也必须拒（契约默认姿态）。
      allowPrivateNetwork: false,
      adminApiUrl: '',
      adminApiUrlInternal: '',
      adminApiUrlExternal: '',
      executorAddress: '',
      executorAddressPublic: '',
    },
  };
});

jest.mock('../logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const mockPost = jest.fn().mockResolvedValue({ data: {} });
jest.mock('../admin-client', () => ({
  post: (...args: unknown[]) => mockPost(...args),
}));

jest.mock('../shutdown-state', () => ({
  isExecutorShuttingDown: jest.fn(() => false),
  setExecutorShuttingDown: jest.fn(),
  resetShutdownStateForTest: jest.fn(),
}));

import * as childProcess from 'node:child_process';
import {
  buildDeploymentPaths,
  deployRouter,
  resetDaemonRestartState,
  runningApps,
  startApp,
  startDeployedApp,
} from './deploy';
import * as runCommandLib from '../run-command';
import { buildToolchainForTest, seedToolchainForTest } from '../toolchain';
import { __setGitRepoDnsResolverForTest } from '../git-repo-dns-resolver';
import { config } from '../config';

const mockCp = childProcess as jest.Mocked<typeof childProcess>;
const workDir = (config as unknown as { workDir: string }).workDir;

const app = express();
app.use(express.json());
app.use('/api', deployRouter);

function fakeChild(pid = 4321): ChildProcess {
  const child = new EventEmitter() as unknown as ChildProcess;
  Object.assign(child, {
    pid,
    killed: false,
    stdout: Object.assign(new EventEmitter(), { pipe: jest.fn() }),
    stderr: Object.assign(new EventEmitter(), { pipe: jest.fn() }),
    kill: jest.fn(),
  });
  return child;
}

async function waitFor(predicate: () => boolean, tries = 200): Promise<void> {
  for (let i = 0; i < tries && !predicate(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(predicate()).toBe(true);
}

function failedHeartbeats(): Array<{ message?: string }> {
  return mockPost.mock.calls
    .filter(
      (call) =>
        call[0] === '/api/app-deployments/heartbeat' &&
        (call[1] as { status?: string })?.status === 'failed',
    )
    .map((call) => call[1] as { message?: string });
}

beforeEach(() => {
  jest.clearAllMocks();
  resetDaemonRestartState();
  runningApps.clear();
  // node 启动分支走工具链缓存（同步读）。种一个“宿主 node 验真通过”的结论，
  // 避免真实探测；与 deploy.spec.ts 的 seedVerifiedHostNode 同形。
  seedToolchainForTest(
    buildToolchainForTest({
      node: { path: '/usr/local/bin/node', source: 'host', verified: true, version: 'v24.0.0' },
    }),
  );
  mockCp.spawn.mockImplementation(() => fakeChild() as never);
  // P2-B：路由的 DNS 闸可注入；默认给 TEST-NET-1（公网非受限类），
  // 个别用例改成 loopback/私网地址验证 DNS 级拒绝。
  __setGitRepoDnsResolverForTest(async () => ['192.0.2.1']);
});

afterEach(() => {
  resetDaemonRestartState();
  runningApps.clear();
  jest.restoreAllMocks();
  __setGitRepoDnsResolverForTest(null);
});

afterAll(() => {
  try {
    fs.rmSync(workDir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

describe('P2-A: startApp node/python entrypoint 的 deployDir containment（真实 fs）', () => {
  let root: string;
  let releaseDir: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-p2a-'));
    releaseDir = path.join(root, 'release');
    fs.mkdirSync(path.join(releaseDir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(releaseDir, 'dist', 'main.js'), 'console.log("ok");\n');
    fs.writeFileSync(path.join(root, 'outside.js'), 'console.log("outside");\n');
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function spawnCalls(): Array<[string, string[], { cwd?: string }]> {
    return mockCp.spawn.mock.calls as Array<[string, string[], { cwd?: string }]>;
  }

  it('允许正常的相对子目录入口 dist/main.js（不误伤）', () => {
    startApp('dep-p2a-ok', root, releaseDir, 'node', 'dist/main.js', 'once', {});
    expect(spawnCalls()).toHaveLength(1);
    expect(spawnCalls()[0][0]).toBe('/usr/local/bin/node');
    expect(spawnCalls()[0][1]).toEqual(['dist/main.js']);
    expect(spawnCalls()[0][2].cwd).toBe(releaseDir);
  });

  it('允许 Windows 分隔符形态 dist\\\\main.js（按平台解析，不把反斜杠误判为穿越）', () => {
    startApp('dep-p2a-win', root, releaseDir, 'node', 'dist\\main.js', 'once', {});
    expect(spawnCalls()).toHaveLength(1);
    expect(spawnCalls()[0][1]).toEqual(['dist\\main.js']);
  });

  it.each(['../outside.js', '../../etc/passwd.py', '..\\..\\outside.js'])(
    '拒绝含 ".." 段的入口（%s），且不 spawn',
    (entrypoint) => {
      expect(() =>
        startApp('dep-p2a-dotdot', root, releaseDir, 'node', entrypoint, 'once', {}),
      ).toThrow(/entrypoint|\.\.|部署目录/);
      expect(mockCp.spawn).not.toHaveBeenCalled();
    },
  );

  it('拒绝绝对路径越界（deployDir 之外的绝对路径），且不 spawn', () => {
    const outside = path.join(root, 'outside.js');
    expect(() =>
      startApp('dep-p2a-abs', root, releaseDir, 'python', outside, 'once', {}),
    ).toThrow(/部署目录|entrypoint/);
    expect(mockCp.spawn).not.toHaveBeenCalled();
  });

  it('拒绝符号链接逃逸：release 内链接指向 deployDir 外文件，realpath 后拒绝且不 spawn', () => {
    const linkPath = path.join(releaseDir, 'escape.js');
    try {
      fs.symlinkSync(path.join(root, 'outside.js'), linkPath);
    } catch {
      // Windows 无权限建 symlink 时跳过本条（真实 realpath 语义已由 POSIX CI 覆盖）。
      return;
    }
    expect(() =>
      startApp('dep-p2a-link', root, releaseDir, 'node', 'escape.js', 'once', {}),
    ).toThrow(/真实路径|部署目录之外/);
    expect(mockCp.spawn).not.toHaveBeenCalled();
  });

  it('允许 release 内符号链接指向 release 内文件（containment 判的是真实目标，不是“见链即杀”）', () => {
    fs.symlinkSync(path.join(releaseDir, 'dist', 'main.js'), path.join(releaseDir, 'alias.js'));
    startApp('dep-p2a-link-ok', root, releaseDir, 'node', 'alias.js', 'once', {});
    expect(spawnCalls()).toHaveLength(1);
    expect(spawnCalls()[0][1]).toEqual(['alias.js']);
  });

  it('POST /api/deploy 的 node entrypoint 穿越在 startApp 前被拒，绝不 spawn 越界入口', async () => {
    jest.spyOn(runCommandLib, 'runCommand').mockResolvedValue({
      status: 0,
      stdout: '',
      stderr: '',
    });
    const res = await request(app)
      .post('/api/deploy')
      .send({
        deploymentId: 'dep-p2a-route',
        applicationId: 'app-p2a-route',
        appName: 'P2A Route',
        gitRepo: 'https://example.com/repo.git',
        gitBranch: 'main',
        runtime: 'node',
        runMode: 'daemon',
        entrypoint: '../../../outside.js',
        version: '1.0.0',
      });
    expect(res.status).toBe(200);

    await waitFor(() => failedHeartbeats().length > 0);
    const message = String(failedHeartbeats()[0]?.message ?? '');
    expect(message).toMatch(/拒绝启动应用|entrypoint/);
    expect(message).toContain('..');
    const spawnedTraversal = mockCp.spawn.mock.calls.some(
      (call) => Array.isArray(call[1]) && (call[1] as string[]).includes('../../../outside.js'),
    );
    expect(spawnedTraversal).toBe(false);
  });
});

describe('P2-A 边界：/app-start 的磁盘入口仍由 normalizeStartEntrypoint 收成单段', () => {
  it('app.json 里带路径穿越的 entrypoint 不会进入 startApp（回落安全默认值）', () => {
    const startWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-p2a-appstart-'));
    try {
      const deploymentId = 'dep-p2a-appstart';
      const paths = buildDeploymentPaths(startWorkDir, 'app-p2a', deploymentId, '1.0.0');
      fs.mkdirSync(paths.finalReleaseDir, { recursive: true });
      fs.writeFileSync(
        path.join(paths.appRoot, 'app.json'),
        JSON.stringify({
          appId: 'app-p2a',
          lastVersion: '1.0.0',
          lastDeploymentId: deploymentId,
          runtime: 'node',
        }),
      );
      fs.writeFileSync(
        path.join(paths.finalReleaseDir, 'app.json'),
        JSON.stringify({ runtime: 'node', entrypoint: '../../../etc/evil.js' }),
      );

      const launched: Array<{ entrypoint: string }> = [];
      const result = startDeployedApp(deploymentId, {
        workDir: startWorkDir,
        startApp: (_id, _appRoot, _deployDir, _runtime, entrypoint) => {
          launched.push({ entrypoint });
        },
      });

      expect(result.ok).toBe(true);
      expect(launched).toHaveLength(1);
      expect(['main.js', 'index.js']).toContain(launched[0].entrypoint);
      expect(launched[0].entrypoint).not.toContain('..');
      expect(path.isAbsolute(launched[0].entrypoint)).toBe(false);
    } finally {
      fs.rmSync(startWorkDir, { recursive: true, force: true });
    }
  });
});

describe('P2-B: /api/deploy 的 gitRepo SSRF/凭据闸（真实路由）', () => {
  const basePayload = {
    deploymentId: 'deploy-p2b',
    applicationId: 'app-p2b',
    appName: 'P2B',
    gitBranch: 'main',
    runtime: 'node',
    runMode: 'scheduled',
    version: '1.0.0',
  };

  it.each([
    ['云元数据', 'http://169.254.169.254/repo.git'],
    ['loopback', 'http://127.0.0.1:9/repo.git'],
    ['私网 IPv4（开关关闭）', 'http://10.0.0.5/repo.git'],
  ])('%s ⇒ 400，且不创建应用目录', async (_label, gitRepo) => {
    const res = await request(app)
      .post('/api/deploy')
      .send({ ...basePayload, gitRepo });
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toMatch(/受限网络地址|无效的 gitRepo/);
    expect(fs.existsSync(path.join(workDir, 'apps', basePayload.applicationId))).toBe(false);
  });

  it('DNS 解析到 loopback/私网 ⇒ 400（主机名形态不能绕过 IP 闸）', async () => {
    __setGitRepoDnsResolverForTest(async () => ['127.0.0.1']);
    const res = await request(app)
      .post('/api/deploy')
      .send({ ...basePayload, gitRepo: 'https://rebind.example/repo.git' });
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toMatch(/受限网络地址/);
    expect(fs.existsSync(path.join(workDir, 'apps', basePayload.applicationId))).toBe(false);
  });

  it('http(s) URL 内嵌 userinfo ⇒ 400，且响应文案不回显 secret（凭据闸先于网络闸）', async () => {
    const res = await request(app)
      .post('/api/deploy')
      .send({
        ...basePayload,
        gitRepo: 'https://deploy-user:s3cr3t-token@example.com/repo.git',
      });
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toMatch(/凭据|userinfo/);
    expect(JSON.stringify(res.body)).not.toContain('s3cr3t-token');
  });

  it('clone 失败时 stderr 的 URL userinfo 打码，host/path 保留', async () => {
    jest.spyOn(runCommandLib, 'runCommand').mockResolvedValue({
      status: 1,
      stdout: '',
      stderr:
        "fatal: Authentication failed for 'https://deploy-user:s3cr3t-token@git.example.com/team/repo.git/'",
    });

    const res = await request(app)
      .post('/api/deploy')
      .send({ ...basePayload, gitRepo: 'https://example.com/repo.git' });
    expect(res.status).toBe(200);

    await waitFor(() => failedHeartbeats().length > 0);
    const message = String(failedHeartbeats()[0]?.message ?? '');
    expect(message).toContain('https://***@git.example.com/team/repo.git');
    expect(message).not.toContain('s3cr3t-token');
    expect(message).toContain('git.example.com/team/repo.git');
  });

  it('浅克隆后检出历史 gitCommit：首次 checkout 失败时先按 SHA fetch，再退回 --unshallow 并重试 checkout', async () => {
    const sha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
    const seenGitArgs: string[][] = [];
    let checkoutAttempt = 0;
    jest.spyOn(runCommandLib, 'runCommand').mockImplementation(async (cmd, args) => {
      if (cmd === 'git') {
        seenGitArgs.push([...args]);
        if (args[0] === 'clone') {
          return { status: 0, stdout: '', stderr: '' };
        }
        if (args[0] === 'checkout') {
          checkoutAttempt += 1;
          if (checkoutAttempt === 1) {
            return { status: 1, stdout: '', stderr: `fatal: reference is not a tree: ${sha}` };
          }
          return { status: 0, stdout: '', stderr: '' };
        }
        if (args[0] === 'fetch' && args.includes('--depth')) {
          return { status: 1, stdout: '', stderr: 'fatal: remote error: upload-pack: not our ref' };
        }
        if (args[0] === 'fetch' && args.includes('--unshallow')) {
          return { status: 0, stdout: '', stderr: '' };
        }
      }
      return { status: 0, stdout: '', stderr: '' };
    });

    const res = await request(app)
      .post('/api/deploy')
      .send({
        ...basePayload,
        deploymentId: 'deploy-pinned-commit',
        applicationId: 'app-pinned-commit',
        gitRepo: 'https://example.com/repo.git',
        gitCommit: sha,
      });
    expect(res.status).toBe(200);

    await waitFor(() => checkoutAttempt === 2);
    expect(seenGitArgs).toEqual([
      ['clone', '--depth', '1', '--branch', 'main', 'https://example.com/repo.git', '.'],
      ['checkout', sha],
      ['fetch', '--depth', '1', 'origin', sha],
      ['fetch', '--unshallow'],
      ['checkout', sha],
    ]);
  });

  it('git checkout 最终失败时对 stderr 的 URL userinfo 打码', async () => {
    const sha = 'b1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
    jest.spyOn(runCommandLib, 'runCommand').mockImplementation(async (_cmd, args) => {
      if (args[0] === 'clone') return { status: 0, stdout: '', stderr: '' };
      return {
        status: 1,
        stdout: '',
        stderr: "error: unable to checkout from 'https://ci:top-secret-pw@git.example.com/org/app.git'",
      };
    });

    const res = await request(app)
      .post('/api/deploy')
      .send({
        ...basePayload,
        deploymentId: 'deploy-co-redact',
        applicationId: 'app-co-redact',
        gitRepo: 'https://example.com/repo.git',
        gitCommit: sha,
      });
    expect(res.status).toBe(200);

    await waitFor(() => failedHeartbeats().length > 0);
    const message = String(failedHeartbeats()[0]?.message ?? '');
    expect(message).toContain('https://***@git.example.com/org/app.git');
    expect(message).not.toContain('top-secret-pw');
  });
});
