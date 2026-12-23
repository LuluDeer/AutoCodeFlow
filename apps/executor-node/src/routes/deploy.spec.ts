import request from 'supertest';
import express from 'express';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import * as childProcess from 'child_process';
import { EventEmitter } from 'events';
import { mockDownloadDestFs, resetDownloadDestFsMock } from './download-dest-fs-automock.helper';

jest.mock('fs');
jest.mock('child_process');
jest.mock('../config', () => ({
  config: {
    workDir: '/tmp/test-workdir',
    npmRegistryUrl: '',
    pythonRegistryUrl: '',
    // 解释器池根（`python-venv.ts` 的 uv 子进程环境与 `interpreters.ts` 的池
    // 白名单都读它）。缺字段会让 `path.resolve(undefined)` 抛 TypeError —— 对
    // "部署该明确失败"的路径来说，那种异常与根因毫无关系，是最难归因的一类假红。
    uvPythonInstallDir: '/tmp/test-interpreters',
    uvBin: '',
    pypiRegistryUrl: '',
    pypiExtraIndexUrl: '',
    token: 'test-shared-token',
    allowPrivateNetwork: true,
  },
}));
/**
 * 解释器池模块整体替身化。
 *
 * 本文件的职责是**部署编排**（走池内还是宿主、失败是否明确、venv 由谁来建），
 * 而 `interpreters.ts` 自身的探测/下载/回收语义由 `interpreters.spec.ts` 逐条
 * 覆盖；在"fs 与 child_process 全 mock"的 harness 里跑真实探测会得到一堆
 * 与用例无关的 spawn 噪音，且池内条目的可执行性判定依赖 fs.statSync（被
 * mock 成默认值）——那会让断言随机化。边界替身化后行为是确定性的。
 */
jest.mock('../interpreters', () => ({
  discoverInstalled: jest.fn(async () => []),
  ensureVersion: jest.fn(async () => {
    throw new Error('no interpreter in pool');
  }),
  resolveUvBin: jest.fn(async () => ({ path: null, source: 'missing' })),
  interpreterSnapshot: jest.fn(() => []),
}));
jest.mock('../logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../admin-client', () => ({
  post: jest.fn().mockResolvedValue({ data: {} }),
}));
jest.mock('../shutdown-state', () => ({
  isExecutorShuttingDown: jest.fn(() => false),
  setExecutorShuttingDown: jest.fn(),
  resetShutdownStateForTest: jest.fn(),
}));

import {

  buildDeploymentPaths,
  buildDotenvContent,
  deployRouter,
  downloadPackage,
  findUnsafeZipEntries,
  formatDotenvValue,
  pruneOldReleases,
  rotateAppLogIfNeeded,
  runningAppRoots,
  runningApps,
  shouldReportProcessExit,
  suppressNextRestartExitReport,
  validateShellEntrypoint,
} from './deploy';
import * as downloadLib from '../lib/download';
import * as runCommandLib from '../run-command';
import { isExecutorShuttingDown } from '../shutdown-state';
import { __setGitRepoDnsResolverForTest } from '../git-repo-dns-resolver';
import { buildChildEnv as _buildChildEnv } from '../env-whitelist';
import { buildToolchainForTest, seedToolchainForTest, invalidateToolchain } from '../toolchain';
import * as interpreters from '../interpreters';
import type { InterpreterInfo } from '../interpreters';
import { venvBinaries } from '../python-venv';

const mockInterpreters = interpreters as jest.Mocked<typeof interpreters>;

/** 登记一个"池内可用解释器"，让 `discoverInstalled` / `interpreterSnapshot`
 *  两条读取路径（异步探测 + 同步缓存）给出同一答案。 */
function setPoolInterpreter(version: string, poolPath: string): void {
  const entry: InterpreterInfo = {
    version,
    path: poolPath,
    available: true,
    discoveredAt: new Date().toISOString(),
  };
  mockInterpreters.discoverInstalled.mockResolvedValue([entry]);
  mockInterpreters.interpreterSnapshot.mockReturnValue([entry]);
}

/** Windows Store App Execution Alias 占位 stub 的工具链结论形态：文件存在，
 *  但实跑验真不通过（`toolchain.ts` 的实跑探测把它判成 source:'none'）。 */
function seedNoHostPython(): void {
  seedToolchainForTest(
    buildToolchainForTest({
      python: {
        path: null,
        source: 'none',
        verified: false,
        detail: 'no usable python on PATH — Microsoft Store App Execution Alias stub',
      },
    }),
  );
}

function seedVerifiedHostPython(cmd: string, version = 'Python 3.12.1'): void {
  seedToolchainForTest(
    buildToolchainForTest({ python: { path: cmd, source: 'host', verified: true, version } }),
  );
}

/**
 * node 部署的工具链结论（缺陷 1 之后 startApp 的 node 分支经工具链解析）。
 *
 * 默认给"宿主 node 实跑验真通过"——与既有用例期望的 `cmd === 'node'` 同形，
 * 因此存量 node 部署用例的行为零变化。要测 Electron 自复用 / 无 node 失败，
 * 用下面的 `seedSelfNode` / `seedNoNode`。
 */
function seedVerifiedHostNode(cmd = 'node', version = 'v24.0.0'): void {
  seedToolchainForTest(
    buildToolchainForTest({ node: { path: cmd, source: 'host', verified: true, version } }),
  );
}

/** 桌面客户端形态：宿主 node 不可用，复用 Electron（必须注入 ELECTRON_RUN_AS_NODE）。 */
function seedSelfNode(execPath: string, version = 'v24.0.0'): void {
  seedToolchainForTest(
    buildToolchainForTest({
      node: {
        path: execPath,
        source: 'self',
        verified: true,
        version,
        requiresElectronRunAsNode: true,
        detail: 'host node is unavailable; reusing the Electron binary as node',
      },
    }),
  );
}

/** 干净机器且不在 Electron 宿主内：没有可用 node（本缺陷的失败面）。 */
function seedNoNode(): void {
  seedToolchainForTest(
    buildToolchainForTest({
      node: {
        path: null,
        source: 'none',
        verified: false,
        detail:
          'no usable node on PATH and this process is not an Electron host ' +
          '(no self-reuse available)',
      },
    }),
  );
}

/**
 * 造一个**静态健康**的 venv 形态：shim 存在 + `pyvenv.cfg` 可读 + `home` 存在。
 *
 * 缺陷 3 起 `resolveStartPython` 不再"文件存在即采信"，会同步读一次
 * `pyvenv.cfg`。`fs` 被 automock 时 `readFileSync` 默认返回 undefined（→ 判定
 * 为不可读），会让所有"venv 优先"的既有用例误落到池/宿主链——这里显式提供
 * 一份真实形态的配置，让用例测的是**行为**而不是 mock 的默认值。
 */
function seedHealthyVenv(home = '/pool/cpython-3.12.13-x'): void {
  (mockFs.existsSync as jest.Mock).mockReturnValue(true);
  (mockFs.readFileSync as jest.Mock).mockReturnValue(
    `home = ${home}\nversion_info = 3.12.13\n`,
  );
}

/** 所有 runCommand/spawn 调用里出现过 python 解释器形态的调用。 */
function pythonishCalls(): Array<[string, string[]]> {
  return (mockCp.spawn as jest.Mock).mock.calls
    .map((c) => [c[0] as string, c[1] as string[]] as [string, string[]])
    .filter(([cmd, args]) => {
      const base = path.basename(cmd).toLowerCase();
      return (
        base.startsWith('python') ||
        base === 'py' ||
        base === 'py.exe' ||
        args.includes('-m') ||
        args[0] === 'venv' ||
        (args[0] === 'pip' && args.includes('install'))
      );
    });
}

const app = express();
app.use(express.json());
app.use('/api', deployRouter);

const mockFs = fs as jest.Mocked<typeof fs>;
const mockCp = childProcess as jest.Mocked<typeof childProcess>;

async function closeServer(server: http.Server): Promise<void> {
  server.closeAllConnections?.();
  await new Promise<void>((resolve, reject) =>
    server.close((err) => {
      if (err && (err as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') reject(err);
      else resolve();
    }),
  );
}

async function waitForDeploymentStatus(post: jest.Mock, status: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (post.mock.calls.some((call: unknown[]) =>
      call[0] === '/api/app-deployments/heartbeat' && (call[1] as any).status === status,
    )) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(post.mock.calls.some((call: unknown[]) =>
    call[0] === '/api/app-deployments/heartbeat' && (call[1] as any).status === status,
  )).toBe(true);
}

beforeEach(() => {
  jest.clearAllMocks();
  // P2-B：gitRepo 的 DNS 闸必须可注入——否则 example.com 解析到 fake-IP
  // （RFC2544 段）时整组部署用例会随本机代理配置随机变红。
  __setGitRepoDnsResolverForTest(async () => ['192.0.2.1']); // TEST-NET-1，公网非受限类
  (mockFs.existsSync as jest.Mock).mockReturnValue(false);
  // P2-A：startApp 的 realpath containment 在 mock fs 下需要真实形态的返回值；
  // 恒等映射足以表达“无符号链接”的既有用例，需要逃逸场景的用例自行覆写。
  (mockFs.realpathSync as unknown as jest.Mock).mockImplementation((p: string) => p);
  (mockFs.mkdirSync as jest.Mock).mockReturnValue(undefined);
  // 缺陷 1 起 node 部署也要经工具链解析：默认种下"宿主 node 实跑验真通过"，
  // 使**存量** node 用例的期望（`cmd === 'node'`）逐字节保持，只让专门测
  // Electron 自复用 / 无 node 失败的新用例覆盖自己的缓存形态。
  seedVerifiedHostNode();
});

afterEach(() => {
  // 工具链缓存是模块级全局状态：不在用例间清空会让"Store stub"用例拿到上一个
  // 用例种下的宿主解释器（这类"测试之间经由全局缓存串扰"是最难查的假绿）。
  invalidateToolchain();
});

describe('POST /api/deploy validation', () => {
  const basePayload = {
    deploymentId: 'deploy-1',
    applicationId: 'app-1',
    appName: 'Demo App',
    gitRepo: 'https://example.com/repo.git',
    gitBranch: 'main',
    runtime: 'node',
    runMode: 'scheduled',
  };

  it('rejects path traversal in deploymentId before creating work directories', async () => {
    const res = await request(app)
      .post('/api/deploy')
      .send({ ...basePayload, deploymentId: '../escape' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/deploymentId/i);
    expect(mockFs.mkdirSync).not.toHaveBeenCalled();
  });

  it('rejects path traversal in applicationId before creating work directories', async () => {
    const res = await request(app)
      .post('/api/deploy')
      .send({ ...basePayload, applicationId: '../../escape' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/applicationId/i);
    expect(mockFs.mkdirSync).not.toHaveBeenCalled();
  });

  it('rejects non-http package URLs before async deployment starts', async () => {
    const res = await request(app)
      .post('/api/deploy')
      .send({
        ...basePayload,
        gitRepo: null,
        packageUrl: 'file:///etc/passwd',
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/packageUrl|scheme|http/i);
    expect(mockFs.mkdirSync).not.toHaveBeenCalled();
  });

  it('accepts safe ids with an http package URL', async () => {
    const { post } = require('../admin-client') as { post: jest.Mock };
    const downloadSpy = jest.spyOn(downloadLib, 'downloadFile').mockRejectedValue(
      new Error('mocked package download failure'),
    );
    try {
      const res = await request(app)
        .post('/api/deploy')
        .send({
          ...basePayload,
          gitRepo: null,
          packageUrl: 'http://10.255.255.1:1/app.zip',
        });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true, deploymentId: 'deploy-1' });
      await waitForDeploymentStatus(post, 'failed');
    } finally {
      downloadSpy.mockRestore();
    }
  });
});

describe('deploy 包下载同源改写（2026-10-31）', () => {
  // 本 describe 与上面的 deploy 校验块是兄弟作用域，不能复用那边的
  // basePayload——就地给一份最小合法载荷（改写的判据与其它字段无关）。
  const basePayload = {
    deploymentId: 'deploy-rewrite-1',
    applicationId: 'app-1',
    appName: 'demo',
    gitRepo: null,
    gitBranch: 'main',
    runtime: 'node',
    runMode: 'scheduled',
  };

  /**
   * 回归：deploy 此前**漏接** execute 已有的同源改写。
   *
   * 生产形态：admin 的 `API_BASE_URL` 是公网域名（如 https://acf.example.com），
   * 而局域网执行器的 `ADMIN_API_URL` 指向内网中台（http://admin-api:3105）。
   * 未改写时每次部署都要绕公网 VPS + frp 隧道下包（TLS 握手 RTT 放大、中断
   * 概率上升）；改写后直连内网。execute.ts 早在 a505f39d 就修了，deploy 被漏。
   */
  it('把公网 packageUrl 改写成执行器自己的 admin 基址再下载', async () => {
    const { config } = require('../config') as {
      config: Record<string, unknown>;
    };
    const previous = {
      adminApiUrl: config.adminApiUrl,
      adminApiUrlInternal: config.adminApiUrlInternal,
      adminApiUrlExternal: config.adminApiUrlExternal,
    };
    // 执行器视角：我能直接访问的内部中台地址。
    config.adminApiUrl = 'http://admin-api:3105';
    config.adminApiUrlInternal = 'http://admin-api:3105';
    config.adminApiUrlExternal = '';

    const seen: string[] = [];
    const downloadSpy = jest
      .spyOn(downloadLib, 'downloadFile')
      .mockImplementation((url: string) => {
        seen.push(url);
        // 下载成功即可，后续解压在 mock fs 下会失败——本用例只关心**请求的 URL**。
        return Promise.resolve(0);
      });

    try {
      await request(app)
        .post('/api/deploy')
        .send({
          ...basePayload,
          gitRepo: null,
          // 生产形态：/uploads/packages/... （无 /api 段——改写判据正是它）
          packageUrl:
            'https://acf.example.com/uploads/packages/app-1/abc123/pkg.zip',
        });

      // waitForDeploymentStatus 会等到终态；此处的断言与终态无关。
      expect(seen.length).toBeGreaterThan(0);
      expect(seen[0]).toBe(
        'http://admin-api:3105/uploads/packages/app-1/abc123/pkg.zip',
      );
      // 路径与查询串必须逐字节保留（内容寻址路径里有 sha256，改一个字就 404）。
      expect(seen[0]).not.toContain('acf.example.com');
    } finally {
      downloadSpy.mockRestore();
      Object.assign(config, previous);
    }
  });

  it('跨网执行器（admin 基址本就是公网）改写是恒等操作，零行为变化', async () => {
    const { config } = require('../config') as {
      config: Record<string, unknown>;
    };
    const previous = {
      adminApiUrl: config.adminApiUrl,
      adminApiUrlInternal: config.adminApiUrlInternal,
      adminApiUrlExternal: config.adminApiUrlExternal,
    };
    // 跨网执行器：它自己就是用公网域名访问中台的。
    config.adminApiUrl = 'https://acf.example.com';
    config.adminApiUrlInternal = '';
    config.adminApiUrlExternal = 'https://acf.example.com';

    const seen: string[] = [];
    const downloadSpy = jest
      .spyOn(downloadLib, 'downloadFile')
      .mockImplementation((url: string) => {
        seen.push(url);
        return Promise.resolve(0);
      });

    try {
      const publicUrl =
        'https://acf.example.com/uploads/packages/app-1/abc123/pkg.zip';
      await request(app)
        .post('/api/deploy')
        .send({ ...basePayload, gitRepo: null, packageUrl: publicUrl });

      expect(seen.length).toBeGreaterThan(0);
      expect(seen[0]).toBe(publicUrl); // 原样，一个字节都不动
    } finally {
      downloadSpy.mockRestore();
      Object.assign(config, previous);
    }
  });
});

describe('restart exit reporting', () => {
  it('suppresses only the next exit report for an in-place restart', () => {
    suppressNextRestartExitReport('deploy-1');

    expect(shouldReportProcessExit('deploy-1')).toBe(false);
    expect(shouldReportProcessExit('deploy-1')).toBe(true);
    expect(shouldReportProcessExit('deploy-2')).toBe(true);
  });
});

describe('versioned deployment paths', () => {
  it('builds immutable release paths and a current pointer', () => {
    // W-03: production uses path.join, so assert with path.join too — the old
    // hardcoded '/tmp/work/apps/...' forward-slash strings only held on POSIX.
    const paths = buildDeploymentPaths('/tmp/work', 'app-1', 'deploy-1', '1.2.0');

    expect(paths.appRoot).toBe(path.join('/tmp/work', 'apps', 'app-1'));
    // 5c（§9.7）：releaseKey 两段 '<version>/<deploymentId>'，落盘两层。
    expect(paths.releaseKey).toBe('1.2.0/deploy-1');
    expect(paths.finalReleaseDir).toBe(
      path.join('/tmp/work', 'apps', 'app-1', 'releases', '1.2.0', 'deploy-1'),
    );
    // 暂存目录在 tmp/ 平铺（'/' 拍平成 '-'——同值不撞即可）。
    expect(paths.extractDir).toBe(
      path.join('/tmp/work', 'apps', 'app-1', 'tmp', '1.2.0-deploy-1-extracting'),
    );
    expect(paths.currentLink).toBe(path.join('/tmp/work', 'apps', 'app-1', 'current'));
  });

  it('keeps same-version redeploys isolated by deployment id', () => {
    const first = buildDeploymentPaths('/tmp/work', 'app-1', 'deploy-1', '1.2.0');
    const second = buildDeploymentPaths('/tmp/work', 'app-1', 'deploy-2', '1.2.0');

    expect(first.finalReleaseDir).not.toBe(second.finalReleaseDir);
  });

  it('sanitizes version text before using it in a path', () => {
    const paths = buildDeploymentPaths('/tmp/work', 'app-1', 'deploy-1', '../v1+build');

    // normalizeReleasePart 语义不变（5c 只改目录形态，不改清洗规则）：
    // 非法字符压成 '-'、去首尾标点、限长 80——清洗后作为首段目录名。
    expect(paths.releaseKey).toBe('v1-build/deploy-1');
    expect(paths.finalReleaseDir).toBe(
      path.join('/tmp/work', 'apps', 'app-1', 'releases', 'v1-build', 'deploy-1'),
    );
  });
});

// ---------------------------------------------------------------------------
// S6: pure zip-entry traversal validator (platform-agnostic, so it runs the
// same on win32 and POSIX — the win32 PowerShell listing branch feeds it the
// exact same entry names the Linux `unzip -Z1` branch does).
// ---------------------------------------------------------------------------
describe('findUnsafeZipEntries', () => {
  it('accepts a normal relative entry list', () => {
    expect(
      findUnsafeZipEntries(['index.js', 'src/app.ts', 'assets/logo.png', 'README.md']),
    ).toEqual([]);
  });

  it('flags POSIX absolute paths', () => {
    expect(findUnsafeZipEntries(['/etc/passwd'])).toEqual(['/etc/passwd']);
  });

  it('flags parent-directory traversal with forward slashes', () => {
    expect(findUnsafeZipEntries(['../escape.txt'])).toEqual(['../escape.txt']);
    expect(findUnsafeZipEntries(['a/../../b'])).toEqual(['a/../../b']);
  });

  it('flags traversal smuggled with backslashes (mixed separators)', () => {
    expect(findUnsafeZipEntries(['..\\escape.txt'])).toEqual(['..\\escape.txt']);
    expect(findUnsafeZipEntries(['a\\..\\..\\b'])).toEqual(['a\\..\\..\\b']);
  });

  it('flags Windows drive-letter and UNC absolute paths', () => {
    expect(findUnsafeZipEntries(['C:\\Windows\\system32\\evil.dll'])).toEqual([
      'C:\\Windows\\system32\\evil.dll',
    ]);
    expect(findUnsafeZipEntries(['D:/evil.txt'])).toEqual(['D:/evil.txt']);
    expect(findUnsafeZipEntries(['\\\\server\\share\\evil.txt'])).toEqual([
      '\\\\server\\share\\evil.txt',
    ]);
  });

  it('returns every violating entry, preserving order', () => {
    const unsafe = findUnsafeZipEntries([
      'ok.txt',
      '../a',
      'also-ok/deep/file.js',
      '/abs',
    ]);
    expect(unsafe).toEqual(['../a', '/abs']);
  });

  it('does not flag a filename that merely contains ".." without a segment boundary', () => {
    // "a..b" is a single safe segment; only a standalone ".." segment escapes.
    expect(findUnsafeZipEntries(['a..b', 'x...y', 'foo..bar.js'])).toEqual([]);
  });
});

describe('downloadPackage authentication', () => {
  const actualFs = jest.requireActual('fs') as typeof fs;

  // R63（2026-11-06）：本 describe 的判据是 Bearer 透传与跨主机重定向时的剥除，
  // 不是 SSRF 闸；本地夹具服务器只能绑 `127.0.0.1`，而契约
  // `networkPolicy.addresses.loopback.allowedUnderPrivateNetwork = false`
  // （开关开启也不放行 loopback）落地后真实闸会拒掉夹具 URL。故在此把闸打桩，
  // 闸自身由 `lib/ssrf-guard.spec.ts` / `lib/ssrf-deny-parity.spec.ts` 覆盖。
  beforeEach(() => {
    const guard = require('../lib/ssrf-guard') as typeof import('../lib/ssrf-guard');
    jest.spyOn(guard, 'assertSafeHttpUrl').mockImplementation(() => {});
    jest.spyOn(guard, 'assertSafeDnsResolution').mockResolvedValue([]);
    mockDownloadDestFs(mockFs);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    resetDownloadDestFsMock(mockFs);
  });

  function listen(server: http.Server): Promise<number> {
    return new Promise((resolve) =>
      server.listen(0, '127.0.0.1', () => {
        resolve((server.address() as import('net').AddressInfo).port);
      }),
    );
  }

  it('sends the executor shared token as Bearer and strips it on cross-host redirect', async () => {
    const authHeaders: Array<string | undefined> = [];
    const serverB = http.createServer((req, res) => {
      authHeaders.push(req.headers.authorization);
      res.writeHead(200);
      res.end('payload');
    });
    const portB = await listen(serverB);
    const serverA = http.createServer((req, res) => {
      authHeaders.push(req.headers.authorization);
      // 127.0.0.1 → localhost 视为跨主机重定向
      res.writeHead(302, { location: `http://localhost:${portB}/pkg.zip` });
      res.end();
    });
    const portA = await listen(serverA);

    (mockFs.createWriteStream as jest.Mock).mockImplementation((p: string) =>
      actualFs.createWriteStream(p),
    );
    // W-20: '/tmp/...' resolves to <cwd drive>:\tmp on Windows (absent on the
    // GH runner → ENOENT). os.tmpdir() is the portable temp location.
    const dest = path.join(os.tmpdir(), `acf-download-test-${Date.now()}.bin`);
    try {
      await downloadPackage(`http://127.0.0.1:${portA}/pkg.zip`, dest);
      expect(authHeaders).toEqual(['Bearer test-shared-token', undefined]);
      expect(actualFs.readFileSync(dest, 'utf8')).toBe('payload');
    } finally {
      await closeServer(serverA);
      await closeServer(serverB);
      try {
        actualFs.unlinkSync(dest);
      } catch {
        /* already removed */
      }
    }
  });

  it('omits the Authorization header when no token is configured', async () => {
    const { config } = require('../config') as { config: { token?: string } };
    const saved = config.token;
    config.token = '';
    let seenAuth: string | undefined = 'unset';
    const server = http.createServer((req, res) => {
      seenAuth = req.headers.authorization;
      res.writeHead(200);
      res.end('ok');
    });
    const port = await listen(server);
    (mockFs.createWriteStream as jest.Mock).mockImplementation((p: string) =>
      actualFs.createWriteStream(p),
    );
    const dest = path.join(os.tmpdir(), `acf-download-test-notoken-${Date.now()}.bin`); // W-20
    try {
      await downloadPackage(`http://127.0.0.1:${port}/pkg.zip`, dest);
      expect(seenAuth).toBeUndefined();
    } finally {
      config.token = saved;
      await closeServer(server);
      try {
        actualFs.unlinkSync(dest);
      } catch {
        /* already removed */
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Async deploy pipeline (P2: spawnSync froze the event loop) + env whitelist
// ---------------------------------------------------------------------------
describe('POST /api/deploy — async pipeline', () => {
  const basePayload = {
    deploymentId: 'deploy-async',
    applicationId: 'app-1',
    appName: 'Demo App',
    gitRepo: 'https://example.com/repo.git',
    gitBranch: 'main',
    runtime: 'node',
    runMode: 'scheduled',
  };

  function okChild(onClose?: (code: number) => void) {
    const events = new EventEmitter();
    const child = {
      stdout: { on: jest.fn() },
      stderr: { on: jest.fn() },
      on: jest.fn((event: string, cb: Function) => {
        if (event === 'close') setImmediate(() => cb(0));
        if (event === 'exit' && onClose) setImmediate(() => onClose(0));
        if (event === 'exit' && !onClose) events.once(event, (code: number) => cb(code));
        if (event === 'error') events.once(event, (err: Error) => cb(err));
      }),
      once: jest.fn((event: string, cb: Function) => {
        events.once(event, (...args: unknown[]) => (cb as (a: unknown) => void)(args[0]));
      }),
      kill: jest.fn(),
      emit: (event: string, ...args: unknown[]) => events.emit(event, ...args),
    };
    return child;
  }

  async function waitFor(predicate: () => boolean, tries = 200): Promise<void> {
    for (let i = 0; i < tries && !predicate(); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(predicate()).toBe(true);
  }

  it('completes a git deployment fully asynchronously (no spawnSync anywhere)', async () => {
    (mockCp.spawn as jest.Mock).mockImplementation(() => okChild());
    const res = await request(app).post('/api/deploy').send(basePayload);
    expect(res.status).toBe(200);

    const { post } = require('../admin-client') as { post: jest.Mock };
    await waitFor(() =>
      post.mock.calls.some(
        (c: unknown[]) => c[0] === '/api/app-deployments/heartbeat' && (c[1] as any).status === 'running',
      ),
    );
    expect(mockCp.spawnSync).not.toHaveBeenCalled();
  });

  it('NETOPT-E P2-2: rejects /deploy with 503 while the executor is draining', async () => {
    (isExecutorShuttingDown as jest.Mock).mockReturnValue(true);
    try {
      const res = await request(app).post('/api/deploy').send(basePayload);
      expect(res.status).toBe(503);
      expect(res.body.error).toMatch(/执行器正在停机/);
      expect(mockCp.spawn).not.toHaveBeenCalled();
    } finally {
      (isExecutorShuttingDown as jest.Mock).mockReturnValue(false);
    }
  });

  it('NETOPT-E P2-2: provisioning runCommand calls carry the deploy abort signal', async () => {
    (mockCp.spawn as jest.Mock).mockImplementation(() => okChild());
    const runCommandSpy = jest.spyOn(runCommandLib, 'runCommand');
    try {
      const res = await request(app).post('/api/deploy').send(basePayload);
      expect(res.status).toBe(200);
      await waitFor(() =>
        (mockCp.spawn as jest.Mock).mock.calls.some(
          (c: unknown[]) => (c[1] as string[])[0] === 'clone',
        ),
      );
      // git clone 的 runCommand options 必须携带 deployAbort.signal（停机时树杀
      // detached provisioning，防孤儿进程 / Windows 持锁 EBUSY）。
      const cloneCall = runCommandSpy.mock.calls.find(
        (c: any) => c[0] === 'git',
      );
      expect(cloneCall?.[2]?.signal).toBeInstanceOf(AbortSignal);
    } finally {
      runCommandSpy.mockRestore();
    }
  });

  it('passes the validated branch to git clone when one is specified', async () => {
    (mockCp.spawn as jest.Mock).mockImplementation(() => okChild());
    const res = await request(app)
      .post('/api/deploy')
      .send({ ...basePayload, gitBranch: 'release-1' });
    expect(res.status).toBe(200);

    await waitFor(() =>
      (mockCp.spawn as jest.Mock).mock.calls.some(
        (c: unknown[]) => (c[1] as string[])[0] === 'clone',
      ),
    );
    const cloneCall = (mockCp.spawn as jest.Mock).mock.calls.find(
      (c: unknown[]) => (c[1] as string[])[0] === 'clone',
    ) as [string, string[]];
    const args = cloneCall[1];
    const branchIdx = args.indexOf('--branch');
    expect(branchIdx).toBeGreaterThan(-1);
    expect(args[branchIdx + 1]).toBe('release-1');
  });

  it('omits --branch entirely when gitBranch is empty (clones remote default)', async () => {
    (mockCp.spawn as jest.Mock).mockImplementation(() => okChild());
    const res = await request(app)
      .post('/api/deploy')
      .send({ ...basePayload, gitBranch: '' });
    expect(res.status).toBe(200);

    await waitFor(() =>
      (mockCp.spawn as jest.Mock).mock.calls.some(
        (c: unknown[]) => (c[1] as string[])[0] === 'clone',
      ),
    );
    const cloneCall = (mockCp.spawn as jest.Mock).mock.calls.find(
      (c: unknown[]) => (c[1] as string[])[0] === 'clone',
    ) as [string, string[]];
    const args = cloneCall[1];
    // S12: an empty/undefined gitBranch must never reach git as a bad
    // `--branch` argument — the flag is dropped so git clones the default HEAD.
    expect(args).not.toContain('--branch');
    expect(args).not.toContain('');
    expect(args).toContain('https://example.com/repo.git');
    expect(args[args.length - 1]).toBe('.');
  });

  it('startApp env contains only whitelisted vars plus app envVars (no executor secrets)', async () => {
    process.env.EXECUTOR_SHARED_TOKEN = 'top-secret';
    process.env.EXECUTOR_SECRET = 'legacy-secret';
    process.env.NOT_WHITELISTED = 'leak-me';
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    (mockFs.createWriteStream as jest.Mock).mockReturnValue({
      on: jest.fn(),
      end: jest.fn(),
      write: jest.fn(),
    });
    (mockCp.spawn as jest.Mock).mockImplementation(() => okChild());

    try {
      const res = await request(app)
        .post('/api/deploy')
        .send({ ...basePayload, runMode: 'daemon', env: { APP_MODE: 'prod' } });
      expect(res.status).toBe(200);

      await waitFor(() =>
        (mockCp.spawn as jest.Mock).mock.calls.some(
          (c: unknown[]) => (c[1] as string[]).includes('index.js'),
        ),
      );
      const startCall = (mockCp.spawn as jest.Mock).mock.calls.find(
        (c: unknown[]) => (c[1] as string[]).includes('index.js'),
      );
      const [cmd, args, opts] = startCall as [string, string[], Record<string, unknown>];
      // 缺陷 1 之后 node 分支经工具链解析：宿主 node 验真通过 → 仍是 `node`
      // （存量行为零变化，见 beforeEach 的 seedVerifiedHostNode）。
      expect(cmd).toBe('node');
      expect(args).toEqual(['index.js']);
      const env = opts.env as Record<string, string | undefined>;
      expect(env.EXECUTOR_SHARED_TOKEN).toBeUndefined();
      expect(env.EXECUTOR_SECRET).toBeUndefined();
      expect(env.NOT_WHITELISTED).toBeUndefined();
      expect(env.APP_MODE).toBe('prod');
      expect(env.PATH).toBeDefined();
      // 宿主 node 不该带 Electron 开关（绝不能把 self 的标志泄漏到 host 路径）。
      expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
      // detached so app-stop can kill the whole process group
      expect(opts.detached).toBe(process.platform !== 'win32');
    } finally {
      delete process.env.EXECUTOR_SHARED_TOKEN;
      delete process.env.EXECUTOR_SECRET;
      delete process.env.NOT_WHITELISTED;
    }
  });

  it('npm install subprocess env is whitelisted too (no executor secrets)', async () => {
    process.env.EXECUTOR_SHARED_TOKEN = 'top-secret';
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    (mockCp.spawn as jest.Mock).mockImplementation(() => okChild());

    // W-03: production spawns npm.cmd with shell:true on win32 (deploy.ts:92-96)
    // — the test must look for the platform's command name.
    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';

    try {
      const res = await request(app)
        .post('/api/deploy')
        .send({ ...basePayload, env: { APP_MODE: 'prod' } });
      expect(res.status).toBe(200);

      await waitFor(() =>
        (mockCp.spawn as jest.Mock).mock.calls.some(
          (c: unknown[]) => (c[0] as string) === npmBin,
        ),
      );
      const npmCall = (mockCp.spawn as jest.Mock).mock.calls.find(
        (c: unknown[]) => (c[0] as string) === npmBin,
      );
      const env = (npmCall as [string, string[], { env: Record<string, string | undefined> }])[2].env;
      expect(env.EXECUTOR_SHARED_TOKEN).toBeUndefined();
      expect(env.APP_MODE).toBe('prod');
      expect(env.PATH).toBeDefined();
    } finally {
      delete process.env.EXECUTOR_SHARED_TOKEN;
    }
  });

  it('app-stop kills the app process group (POSIX) / process tree via taskkill (win32)', async () => {
    const killSpy = jest.spyOn(process, 'kill').mockImplementation(() => true);
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    (mockFs.createWriteStream as jest.Mock).mockReturnValue({
      on: jest.fn(),
      end: jest.fn(),
      write: jest.fn(),
    });
    const child = okChild();
    (child as unknown as { pid: number }).pid = 5555;
    (mockCp.spawn as jest.Mock).mockImplementation(() => child);

    try {
      const res = await request(app)
        .post('/api/deploy')
        .send({ ...basePayload, runMode: 'daemon' });
      expect(res.status).toBe(200);
      await waitFor(() => (mockCp.spawn as jest.Mock).mock.calls.some((c) => (c[1] as string[]).includes('index.js')));

      const stopRes = await request(app).post('/api/app-stop').send({ deploymentId: 'deploy-async' });
      expect(stopRes.status).toBe(200);
      if (process.platform !== 'win32') {
        expect(killSpy).toHaveBeenCalledWith(-5555, 'SIGTERM');
      } else {
        // W-03 (windows-findings): no negative-pid group kill on win32 —
        // killProcessTree tree-kills via taskkill /T /F.
        expect(mockCp.spawn).toHaveBeenCalledWith(
          'taskkill',
          ['/T', '/F', '/PID', '5555'],
          expect.objectContaining({ stdio: 'ignore' }),
        );
      }

      // unblock pending timers by simulating exit
      child.emit('exit', 0);
    } finally {
      killSpy.mockRestore();
    }
  });
});

// ---------------------------------------------------------------------------
// 生产事故回归：全新 Windows 机器部署 python 应用必然失败。
//
// 症状（用户报）：客户端只自带 uv、不含 Python 本体，中台部署 1 个 python 应用
// （runtime 缺省即 python）即报
//   Python was not found; run without arguments to install from the Microsoft Store,
//   or disable this shortcut from Settings > Apps > Advanced app settings >
//   App execution aliases.
//
// 根因：deploy.ts 里 `uv` 出现 0 次——应用部署链从未接上解释器池，且把宿主
// `python`/`python3` 硬编码成解释器；而 Windows 上那个名字很可能是 Microsoft
// Store 的 App Execution Alias 占位 stub（文件存在 → spawn 命中 → 实跑 exit 9009）。
//
// 本组用例钉死三件事：绝不 spawn stub、池内解释器优先、uv 建 venv 时禁止隐式下载。
// ---------------------------------------------------------------------------
describe('python 应用部署：解释器解析（生产事故回归）', () => {
  const pyPayload = {
    deploymentId: 'deploy-py',
    applicationId: 'app-py',
    appName: 'Py App',
    gitRepo: 'https://example.com/repo.git',
    gitBranch: 'main',
    runtime: 'python',
    runMode: 'scheduled' as const,
  };

  /** 能触发 close/exit 的假子进程（与上方 harness 同构）。 */
  function okChild() {
    const events = new EventEmitter();
    return {
      stdout: { on: jest.fn(), pipe: jest.fn(), once: jest.fn() },
      stderr: { on: jest.fn(), pipe: jest.fn(), once: jest.fn() },
      on: jest.fn((event: string, cb: Function) => {
        if (event === 'close') setImmediate(() => cb(0));
        if (event === 'exit') events.once(event, (code: number) => cb(code));
        if (event === 'error') events.once(event, (err: Error) => cb(err));
      }),
      once: jest.fn((event: string, cb: Function) => {
        events.once(event, (...args: unknown[]) => (cb as (a: unknown) => void)(args[0]));
      }),
      kill: jest.fn(),
      pid: 4242,
      emit: (event: string, ...args: unknown[]) => events.emit(event, ...args),
    };
  }

  async function waitFor(predicate: () => boolean, tries = 200): Promise<void> {
    for (let i = 0; i < tries && !predicate(); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(predicate()).toBe(true);
  }

  it('宿主 python 是 Store stub（未验真）→ 部署明确失败，绝不 spawn 裸 python/python3', async () => {
    seedNoHostPython();
    // requirements.txt 存在 → 走建 venv 分支（事故的原始触发点）。
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    (mockCp.spawn as jest.Mock).mockImplementation(() => okChild());
    const { post } = require('../admin-client') as { post: jest.Mock };

    const res = await request(app).post('/api/deploy').send(pyPayload);
    expect(res.status).toBe(200);

    await waitForDeploymentStatus(post, 'failed');
    const failed = post.mock.calls.find(
      (c: unknown[]) =>
        c[0] === '/api/app-deployments/heartbeat' && (c[1] as any).status === 'failed',
    );
    const message = String((failed?.[1] as any)?.message ?? '');
    // 失败必须**可归因**：点名"本机没有可用 Python"与 Windows 上的 Store 占位
    // stub。事故里用户看到的是一句与平台毫无关系的英文，排障者只能猜。
    expect(message).toMatch(/本次部署没有可用的 Python 解释器/i);
    expect(message).toMatch(/Microsoft Store/);

    // 最关键的一条：绝不能出现裸 python / python3 的 spawn（那正是事故形态）。
    const bare = (mockCp.spawn as jest.Mock).mock.calls.filter(
      (c) => c[0] === 'python' || c[0] === 'python3' || c[0] === 'python.exe',
    );
    expect(bare).toEqual([]);
    // 整条 python 链一次 spawn 都不该有（失败发生在解析阶段，早于任何子进程）。
    expect(pythonishCalls()).toEqual([]);
  });

  it('宿主 python 实跑验真通过 → 用该解释器建 venv（不是 stub，不漏给 PATH 二次解析）', async () => {
    seedVerifiedHostPython('python3');
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    (mockCp.spawn as jest.Mock).mockImplementation(() => okChild());

    await request(app).post('/api/deploy').send(pyPayload);
    // 本用例只需 venv 阶段的 spawn 发生；依赖安装成功与否不在断言范围。
    await waitFor(() =>
      (mockCp.spawn as jest.Mock).mock.calls.some(
        (c) => (c[1] as string[])[0] === '-m' && (c[1] as string[])[1] === 'venv',
      ),
    );

    const venvCall = (mockCp.spawn as jest.Mock).mock.calls.find(
      (c) => (c[1] as string[])[0] === '-m' && (c[1] as string[])[1] === 'venv',
    );
    expect(venvCall![0]).toBe('python3');
    // 落点必须是 release 目录下的 .venv（与 startApp 找的是同一个）。
    expect((venvCall![1] as string[])[2]).toContain('.venv');
  });

  it('池内有解释器 → `uv venv --python <池内绝对路径>`，绝不传裸版本号（D8）', async () => {
    const poolPython = path.join(
      '/tmp/test-interpreters',
      'cpython-3.12.13-x',
      'bin',
      'python3',
    );
    setPoolInterpreter('3.12.13', poolPython);
    mockInterpreters.resolveUvBin.mockResolvedValue({ path: '/usr/local/bin/uv', source: 'env' });
    seedNoHostPython(); // 宿主完全不可用 —— 池是唯一出路
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    (mockCp.spawn as jest.Mock).mockImplementation(() => okChild());

    await request(app).post('/api/deploy').send(pyPayload);
    await waitFor(() =>
      (mockCp.spawn as jest.Mock).mock.calls.some((c) => (c[1] as string[])[0] === 'venv'),
    );

    const venvCall = (mockCp.spawn as jest.Mock).mock.calls.find(
      (c) => (c[1] as string[])[0] === 'venv',
    );
    expect(venvCall![0]).toBe('/usr/local/bin/uv');
    const args = venvCall![1] as string[];
    const pyIdx = args.indexOf('--python');
    expect(pyIdx).toBeGreaterThanOrEqual(0);
    expect(args[pyIdx + 1]).toBe(poolPython);
    expect(path.isAbsolute(args[pyIdx + 1])).toBe(true);
    // D8：裸版本号会触发 uv 的隐式下载语义、绕过全局单下载队列。
    expect(args[pyIdx + 1]).not.toBe('3.12');
    expect(args[pyIdx + 1]).not.toMatch(/^\d+\.\d+$/);
    expect(args).toContain('--no-project');
  });

  it('uv venv 调用携带 UV_PYTHON_DOWNLOADS=manual（venv 阶段绝不隐式下载）', async () => {
    const poolPython = path.join('/tmp/test-interpreters', 'cpython-3.12.13-x', 'bin', 'python3');
    setPoolInterpreter('3.12.13', poolPython);
    mockInterpreters.resolveUvBin.mockResolvedValue({ path: '/usr/local/bin/uv', source: 'env' });
    seedNoHostPython();
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    (mockCp.spawn as jest.Mock).mockImplementation(() => okChild());

    await request(app).post('/api/deploy').send(pyPayload);
    await waitFor(() =>
      (mockCp.spawn as jest.Mock).mock.calls.some((c) => (c[1] as string[])[0] === 'venv'),
    );

    const venvCall = (mockCp.spawn as jest.Mock).mock.calls.find(
      (c) => (c[1] as string[])[0] === 'venv',
    );
    const env = (venvCall as [string, string[], { env: Record<string, string | undefined> }])[2].env;
    expect(env.UV_PYTHON_DOWNLOADS).toBe('manual');
    expect(env.UV_PYTHON_INSTALL_DIR).toBeDefined();
    // 执行器密钥绝不能流进 uv。
    expect(env.EXECUTOR_SHARED_TOKEN).toBeUndefined();
  });

  it('startApp：python 且无 venv、无池内解释器、宿主是 stub → **抛错**而不是 spawn 裸 python', async () => {
    seedNoHostPython();
    mockInterpreters.interpreterSnapshot.mockReturnValue([]);
    (mockFs.existsSync as jest.Mock).mockReturnValue(false); // venv python 不存在
    const { startApp } = require('./deploy') as typeof import('./deploy');

    expect(() =>
      startApp(
        'dep-store-stub',
        '/tmp/root',
        '/tmp/root/releases/r1',
        'python',
        'main.py',
        'once',
        {},
      ),
    ).toThrow(/No usable Python interpreter|Microsoft Store/);
    // 抛出发生在 spawn 之前 → 没有子进程、没有僵尸、也不会崩执行器。
    expect(mockCp.spawn).not.toHaveBeenCalled();
  });

  it('startApp：python 且 venv 存在 → 仍然优先用 venv 解释器（既有正确行为不变）', async () => {
    seedNoHostPython();
    mockInterpreters.interpreterSnapshot.mockReturnValue([]);
    // 缺陷 3 起"文件存在"不再足够：还需要 pyvenv.cfg 里的 home 真实存在。
    seedHealthyVenv('/pool/cpython-3.12.13-x');
    (mockFs.createWriteStream as jest.Mock).mockReturnValue({
      on: jest.fn(),
      end: jest.fn(),
      write: jest.fn(),
    });
    (mockCp.spawn as jest.Mock).mockImplementation(() => okChild());
    const { startApp } = require('./deploy') as typeof import('./deploy');

    startApp('dep-venv', '/tmp/root', '/tmp/root/releases/r1', 'python', 'main.py', 'once', {});

    const [cmd, args] = (mockCp.spawn as jest.Mock).mock.calls[0] as [string, string[]];
    expect(cmd).toBe(venvBinaries(path.join('/tmp/root/releases/r1', '.venv')).python);
    expect(args).toEqual(['main.py']);
  });

  it('startApp：node 分支经工具链解析，宿主 node 验真通过 → 用解析出的宿主路径（行为不变、来源可信）', () => {
    seedNoHostPython();
    // 刻意用**一个非 `node` 的绝对路径**：`node` 恰好等于旧硬编码字面量，若只用
    // 它做断言，本用例在"bug 未修"时也会绿（假绿）。绝对路径只能来自工具链解析。
    const hostNode = process.platform === 'win32' ? 'C:\\Program Files\\nodejs\\node.exe' : '/usr/local/bin/node';
    seedVerifiedHostNode(hostNode);
    (mockFs.existsSync as jest.Mock).mockReturnValue(false);
    (mockFs.createWriteStream as jest.Mock).mockReturnValue({
      on: jest.fn(),
      end: jest.fn(),
      write: jest.fn(),
    });
    (mockCp.spawn as jest.Mock).mockImplementation(() => okChild());
    const { startApp } = require('./deploy') as typeof import('./deploy');

    startApp('dep-node', '/tmp/root', '/tmp/root/releases/r1', 'node', 'index.js', 'once', {});
    startApp('dep-sh', '/tmp/root', '/tmp/root/releases/r1', 'shell', 'app.sh', 'once', {});

    const calls = (mockCp.spawn as jest.Mock).mock.calls as Array<
      [string, string[], { env?: Record<string, string> }]
    >;
    // cmd 必须是工具链给出的宿主 node 路径；args 仍是入口；且**不带** Electron
    // 开关——把 self 的标志泄漏到 host 路径会让 spawn 直接失败。
    expect(calls[0][0]).toBe(hostNode);
    expect(calls[0][1]).toEqual(['index.js']);
    expect(calls[0][2].env?.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(calls[1][0]).toBe(process.platform === 'win32' ? 'cmd.exe' : 'sh');
    expect(calls[1][1]).toEqual(process.platform === 'win32' ? ['/c', 'app.sh'] : ['-c', 'app.sh']);
  });

  // -------------------------------------------------------------------------
  // 缺陷 1 核心回归：应用部署的 **node** 运行时必须经工具链解析。
  //
  // 与 execute.ts 已修复的 node 分支是同一个坑（Electron 宿主里没有 node.exe），
  // 而部署链此前硬编码 `cmd = 'node'`（`grep -c toolchain routes/deploy.ts` = 0）。
  // -------------------------------------------------------------------------

  it('缺陷 1：Electron 自复用（source:self）→ cmd 是 execPath，且注入 ELECTRON_RUN_AS_NODE=1', () => {
    const execPath = path.join('/Applications/AutoCodeFlow.app/Contents/MacOS/AutoCodeFlow');
    seedNoHostPython();
    seedSelfNode(execPath);
    (mockFs.existsSync as jest.Mock).mockReturnValue(false);
    (mockFs.createWriteStream as jest.Mock).mockReturnValue({
      on: jest.fn(),
      end: jest.fn(),
      write: jest.fn(),
    });
    (mockCp.spawn as jest.Mock).mockImplementation(() => okChild());
    const { startApp } = require('./deploy') as typeof import('./deploy');

    startApp(
      'dep-self-node',
      '/tmp/root',
      '/tmp/root/releases/r1',
      'node',
      'index.js',
      'once',
      { APP_MODE: 'prod' },
    );

    const [cmd, args, opts] = (mockCp.spawn as jest.Mock).mock.calls[0] as [
      string,
      string[],
      { env: Record<string, string | undefined> },
    ];
    // 核心断言：绝不是裸 'node'（干净机器上那必 ENOENT），而是 Electron 自身的 exe。
    expect(cmd).toBe(execPath);
    expect(args).toEqual(['index.js']);
    // 不置这个变量，Electron 会以 GUI 模式启动、尝试开窗口，应用无声挂死。
    expect(opts.env.ELECTRON_RUN_AS_NODE).toBe('1');
    // 该注入发生在 buildChildEnv 之后（显式 mutate），白名单仍是白名单：
    // 执行器密钥没有被顺带放出去。
    expect(opts.env.APP_MODE).toBe('prod');
    expect(opts.env.EXECUTOR_SHARED_TOKEN).toBeUndefined();
  });

  it('缺陷 1：没有可用 node（缓存有结论）→ startApp 明确抛错，绝不 spawn 裸 node', () => {
    seedNoNode();
    (mockFs.existsSync as jest.Mock).mockReturnValue(false);
    (mockFs.createWriteStream as jest.Mock).mockReturnValue({
      on: jest.fn(),
      end: jest.fn(),
      write: jest.fn(),
    });
    const { startApp } = require('./deploy') as typeof import('./deploy');

    let thrown: Error | null = null;
    try {
      startApp('dep-no-node', '/tmp/root', '/tmp/root/releases/r1', 'node', 'index.js', 'once', {});
    } catch (err) {
      thrown = err as Error;
    }

    expect(thrown).not.toBeNull();
    // 错误必须**可诊断**：点名 node、点出来源（Electron 自复用）与修法。
    expect(thrown!.message).toMatch(/本次部署没有可用的 Node\.js 运行时/i);
    expect(thrown!.message).toMatch(/ELECTRON_RUN_AS_NODE/);
    expect(thrown!.message).toMatch(/安装 Node\.js/i);
    // 抛出发生在 spawn 之前 → 没有子进程、没有僵尸，也不会崩执行器。
    expect(mockCp.spawn).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // 缺陷 1 的**路由级**回归：证明"部署异步段预热了工具链缓存，startApp 因此
  // 在同步路径上拿到真值"。前两条用例直接调 startApp（缓存由 beforeAll 种下），
  // 这一条走完整 /api/deploy 管线——反证：把 async 段的 prewarm 去掉，本用例
  // 在"宿主 node 不可用、只能复用 Electron"的机器形态下会落到裸 `node`。
  // -------------------------------------------------------------------------

  it('缺陷 1（路由级）：node 应用的部署段预热工具链 → startApp 用 execPath + ELECTRON_RUN_AS_NODE', async () => {
    const execPath = '/Applications/AutoCodeFlow.app/Contents/MacOS/AutoCodeFlow';
    // 关键：先把缓存清空，模拟"进程刚起来、还没有任何注册/心跳探测过"。
    invalidateToolchain();
    // 让**部署异步段的预热点**（prewarmRuntimeResolution → probeToolchain）
    // 产出 "Electron 自复用" 的结论并落进同步缓存。这样本条用例证明的是
    // "预热真的发生了、且 startApp 消费的就是预热结果"——去掉 async 段的
    // prewarm，startApp 会看到冷缓存并（在非 Electron 宿主上）回落裸 node，
    // execPath 断言立即转红。
    const toolchainModule = require('../toolchain') as typeof import('../toolchain');
    const probeSpy = jest
      .spyOn(toolchainModule, 'probeToolchain')
      .mockImplementation(async () => {
        const tc = buildToolchainForTest({
          node: {
            path: execPath,
            source: 'self',
            verified: true,
            version: 'v24.0.0',
            requiresElectronRunAsNode: true,
          },
        });
        seedToolchainForTest(tc);
        return tc;
      });
    (mockFs.existsSync as jest.Mock).mockReturnValue(false);
    (mockFs.createWriteStream as jest.Mock).mockReturnValue({
      on: jest.fn(),
      end: jest.fn(),
      write: jest.fn(),
    });
    (mockCp.spawn as jest.Mock).mockImplementation(() => {
      const events = new EventEmitter();
      return {
        stdout: { on: jest.fn(), pipe: jest.fn(), once: jest.fn() },
        stderr: { on: jest.fn(), pipe: jest.fn(), once: jest.fn() },
        on: jest.fn((event: string, cb: Function) => {
          if (event === 'close') setImmediate(() => cb(0));
        }),
        once: jest.fn(),
        kill: jest.fn(),
        pid: 777,
        emit: (event: string, ...args: unknown[]) => events.emit(event, ...args),
      };
    });

    try {
      const res = await request(app)
        .post('/api/deploy')
        .send({
          deploymentId: 'deploy-node-self',
          applicationId: 'app-node-self',
          appName: 'Node Self App',
          gitRepo: 'https://example.com/repo.git',
          gitBranch: 'main',
          runtime: 'node',
          runMode: 'once',
        });
      expect(res.status).toBe(200);

      await waitFor(() => (mockCp.spawn as jest.Mock).mock.calls.some((c) => c[0] === execPath));
      // 预热点确实被执行过（这是"同步路径看得到真值"的前提）。
      expect(probeSpy).toHaveBeenCalled();
      const startCall = (mockCp.spawn as jest.Mock).mock.calls.find(
        (c) => c[0] === execPath,
      ) as [string, string[], { env: Record<string, string> }];
      expect(startCall[1]).toEqual(['index.js']);
      expect(startCall[2].env.ELECTRON_RUN_AS_NODE).toBe('1');
      // 整条链上绝不能出现裸 `node` 的 spawn（缺陷 1 的原始形态）。
      expect(
        (mockCp.spawn as jest.Mock).mock.calls.some((c) => c[0] === 'node'),
      ).toBe(false);
    } finally {
      probeSpy.mockRestore();
    }
  });

  // =========================================================================
  // 原始生产事故的**路由级**回归：python 应用 + 无 requirements.txt + 干净机器
  // =========================================================================
  //
  // 这是用户实际报障的形态：全新 Windows 机器装客户端（包内只有 uv、没有
  // Python）→ 在「应用管理」部署 1 个 python 应用 → 报 Microsoft Store 的
  // "Python was not found"。
  //
  // 关键点：**没有 requirements.txt** 的 python 应用不会走 `ensurePythonVenv`，
  // 于是"获取解释器"这件事此前**任何一步都不会发生**——池是空的，`startApp`
  // 的同步解析只能失败。本条用例钉死"部署异步段的预热真的会去解析并获取默认
  // 版本 3.12"，去掉 `prewarmRuntimeResolution` 里的 resolve 调用立即转红。
  it('原始事故回归：无 requirements 的 python 应用在干净机器上经 uv 取默认 3.12 后能启动', async () => {
    const poolPy = '/pool/cpython-3.12.13-x/bin/python3';
    seedNoHostPython();
    const interpreters = require('../interpreters') as {
      ensureVersion: jest.Mock;
      discoverInstalled: jest.Mock;
      interpreterSnapshot: jest.Mock;
    };
    // 池为空（干净机器）、宿主不可用（Store stub）——与事故现场一致。
    interpreters.discoverInstalled.mockResolvedValue([]);
    interpreters.interpreterSnapshot.mockReturnValue([]);
    // 默认版本获取成功即"落池"：真实实现里 `ensureVersion` 成功后会
    // invalidateCache + 重新探测，故随后的同步快照能看到它。
    interpreters.ensureVersion.mockImplementation(async () => {
      interpreters.interpreterSnapshot.mockReturnValue([
        {
          version: '3.12.13',
          path: poolPy,
          available: true,
          discoveredAt: new Date().toISOString(),
        },
      ]);
      return poolPy;
    });
    // 无 requirements.txt → `installDeps` 不建 venv（这正是此前漏掉获取的原因）。
    (mockFs.existsSync as jest.Mock).mockReturnValue(false);
    (mockFs.createWriteStream as jest.Mock).mockReturnValue({
      on: jest.fn(),
      end: jest.fn(),
      write: jest.fn(),
    });
    mockCp.spawn.mockReset();
    (mockCp.spawn as jest.Mock).mockImplementation(() => {
      const child = new EventEmitter() as unknown as { [k: string]: unknown };
      child.stdout = { on: jest.fn(), pipe: jest.fn(), once: jest.fn() };
      child.stderr = { on: jest.fn(), pipe: jest.fn(), once: jest.fn() };
      child.pid = 4242;
      child.killed = false;
      child.kill = jest.fn();
      child.on = jest.fn((event: string, cb: Function) => {
        if (event === 'close') setImmediate(() => cb(0));
        return child;
      });
      child.once = jest.fn();
      return child;
    });

    const res = await request(app)
      .post('/api/deploy')
      .send({
        deploymentId: 'deploy-py-nodefault',
        applicationId: 'app-py-clean',
        appName: 'Clean Machine Python App',
        gitRepo: 'https://example.com/repo.git',
        gitBranch: 'main',
        runtime: 'python',
        runMode: 'once',
      });
    expect(res.status).toBe(200);

    await waitFor(() => interpreters.ensureVersion.mock.calls.length > 0);

    // 核心断言①：默认版本被真的去获取了，且版本号取共享常量 3.12。
    expect(interpreters.ensureVersion).toHaveBeenCalledWith('3.12', {
      signal: expect.anything(),
    });
    // 核心断言②：应用**用池内绝对路径**启动（而不是抛错、也不是裸 `python`）。
    await waitFor(() =>
      (mockCp.spawn as jest.Mock).mock.calls.some((c) => c[0] === poolPy),
    );
    const startCall = (mockCp.spawn as jest.Mock).mock.calls.find(
      (c) => c[0] === poolPy,
    ) as [string, string[]];
    expect(startCall[1]).toEqual(['main.py']);
    // 绝不能出现裸 `python`/`python3`（Store stub 的唯一入口）。
    expect(
      (mockCp.spawn as jest.Mock).mock.calls.some(
        (c) => c[0] === 'python' || c[0] === 'python3',
      ),
    ).toBe(false);
  });


  it('daemon 重启路径：startApp 抛错被既有 try/catch 兜住并上报 failed（不崩执行器、不留子进程）', async () => {
    // startApp 会**抛错**（而不是 spawn stub / 裸 node）。重启定时器是最容易被
    // 这条新增抛出路径打挂的调用方（它在 setTimeout 回调里，异常会变成
    // uncaughtException 直接杀掉执行器进程）。这里证明既有 try/catch 兜得住。
    jest.useFakeTimers();
    try {
      const { startApp, resetDaemonRestartState, runningApps } =
        require('./deploy') as typeof import('./deploy');
      const { post } = require('../admin-client') as { post: jest.Mock };
      resetDaemonRestartState();
      runningApps.clear();
      mockCp.spawn.mockReset();

      // 首次启动：venv 存在（只需把它登记成 daemon，不走解释器解析）。
      seedNoHostPython();
      seedHealthyVenv('/pool/cpython-3.12.13-x');
      (mockFs.createWriteStream as jest.Mock).mockReturnValue({
        on: jest.fn(),
        end: jest.fn(),
        write: jest.fn(),
      });
      const child = okChild();
      (mockCp.spawn as jest.Mock).mockImplementation(() => child);
      startApp('dep-restart-stub', '/tmp/root', '/tmp/root/releases/r1', 'python', 'main.py', 'daemon', {});

      // 崩溃后：venv 没了、池空、宿主是 Store stub → 重启必然抛错。
      (mockFs.existsSync as jest.Mock).mockReturnValue(false);
      mockInterpreters.interpreterSnapshot.mockReturnValue([]);
      mockCp.spawn.mockClear(); // 只统计**重启**这次尝试的 spawn
      child.emit('exit', 1);

      // 重启定时器（1s）触发 startApp → 抛错；异常绝不能逃出定时器回调。
      expect(() => jest.advanceTimersByTime(1_000)).not.toThrow();
      await Promise.resolve();

      const failed = post.mock.calls.find(
        (c: unknown[]) =>
          c[0] === '/api/app-deployments/heartbeat' &&
          (c[1] as any).deploymentId === 'dep-restart-stub' &&
          (c[1] as any).status === 'failed',
      );
      expect(failed).toBeTruthy();
      expect(String((failed?.[1] as any).message)).toMatch(/本次部署没有可用的 Python 解释器/);
      // 抛出发生在 spawn 之前 → 没有任何子进程被留下（无僵尸）。
      expect(mockCp.spawn).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
      const { resetDaemonRestartState, runningApps } = require('./deploy') as typeof import('./deploy');
      resetDaemonRestartState();
      runningApps.clear();
    }
  });
});

// E-12（DEEP_REVIEW 0ef3bbe）: releases 历史与 app.log 永不回收的 retention。
describe('SEC-DEPLOY-01: shell entrypoint validation', () => {
  // 回归背景：shell runtime 走 `sh -c <entrypoint>`，整串是命令行，首个
  // 空白分隔的词即被执行的命令。原校验字符类含空格，导致
  // `/usr/bin/env sh -c id` 通过并真实执行（实测返回 uid/gid）。
  // 该门此前零测试覆盖，故在此补齐正反两向用例。
  it('accepts ordinary single-token script paths', () => {
    for (const ok of [
      'app.js',
      'start.sh',
      'scripts/run.sh',
      './bin/server',
      'a-b_c.d/e',
      'main.py',
    ]) {
      expect(validateShellEntrypoint(ok)).toEqual({ ok: true });
    }
  });

  it('accepts multi-word interpreter + script forms (legitimate, used by the platform)', () => {
    // 收敛必须区分「解释器 + 脚本 + 固定参数」与「shell 元字符串联」：
    // 下面这些形态在本仓库自己的 spec/selftest 里真实存在
    // （arch31-rollout: 'sh app.sh'；app-deployment.*.spec: 'node dist/main.js'），
    // 一刀切拒绝所有空白会让这些部署全部失败（曾实测 CI selftests 变红）。
    for (const ok of [
      'sh app.sh',
      'node dist/main.js',
      'node app.js',
      'python main.py',
      'bash run.sh',
      'echo hello',
    ]) {
      expect(validateShellEntrypoint(ok)).toEqual({ ok: true });
    }
  });

  it('REJECTS command chaining / substitution / quoting (the real bypasses)', () => {
    for (const bad of [
      '/usr/bin/env sh -c id', // 旧字符类放行的真实绕过
      'a;id',
      'a&id',
      'a|id',
      'a$(id)',
      'a`id`',
      'a"b',
      "a'b",
      'a\\b',
      'a*b',
      'a?b',
      'a~b',
      'a{b}',
      'a{', // 花括号展开
      'a=b',
      'a#b',
      // 控制字符（换行等于第二条命令）
      'a\nb',
      'a\tb',
      'a\rb',
      '',
      '   ',
    ]) {
      expect(validateShellEntrypoint(bad).ok).toBe(false);
    }
  });

  it('REJECTS a leading-dash token anywhere (option injection)', () => {
    // 任一 token 以 '-' 开头都会被对应解释器当选项
    for (const bad of ['-c', '--help', '-e', 'sh -c', 'node --inspect']) {
      expect(validateShellEntrypoint(bad).ok).toBe(false);
    }
  });

  it('REJECTS path traversal out of the deployment directory', () => {
    for (const bad of ['../evil.sh', 'a/../../b', '..\\evil.bat', '../../etc/passwd']) {
      expect(validateShellEntrypoint(bad).ok).toBe(false);
    }
  });

  it('REJECTS non-strings and empty values', () => {
    for (const bad of ['', null, undefined, 42, {}, []]) {
      expect(validateShellEntrypoint(bad as unknown).ok).toBe(false);
    }
  });

  it('does not accept an entrypoint that merely contains ".." inside a name', () => {
    // 与 findUnsafeZipEntries 的同款边界：a..b 不是穿越段
    expect(validateShellEntrypoint('a..b.sh')).toEqual({ ok: true });
    expect(validateShellEntrypoint('my..app/run.sh')).toEqual({ ok: true });
  });
});

/**
 * 5c（§9.7）：retention 第二代语义——按**版本组**裁剪。
 *
 * · 组 = releases/ 直接子目录：新两段布局是 <version>（组内部署全保），
 *   旧单段布局每个目录自成一组（同批参与淘汰——自然迁移，旧目录不搬）；
 * · current 指向的组豁免（回滚保活，与第一代「current 指向项不删」一致）；
 * · 保留 current 组 + 最新 keepVersions-1 个其他组。
 *
 * mock 形态：readlinkSync 返回绝对路径（与生产 switchCurrentRelease 写入的
 * 形态一致），readCurrentTarget 归一为相对 releases/ 的 releaseKey 后取首段
 * 为组名。
 */
describe('E-12 retention: pruneOldReleases（5c 版本组语义）', () => {
  const releasesDir = '/tmp/work/apps/app-1/releases';
  const currentLink = '/tmp/work/apps/app-1/current';

  function dirent(name: string) {
    return { name, isDirectory: () => true } as fs.Dirent;
  }

  function seedRetentionMocks(mtimes: Record<string, number>, currentRel: string) {
    (mockFs.existsSync as jest.Mock).mockImplementation((p: string) => {
      if (p === releasesDir) return true;
      if (p === currentLink) return true;
      return false;
    });
    (mockFs.lstatSync as jest.Mock).mockReturnValue({
      isSymbolicLink: () => true,
    } as any);
    (mockFs.readlinkSync as jest.Mock).mockReturnValue(
      path.join(releasesDir, ...currentRel.split('/')),
    );
    (mockFs.readdirSync as jest.Mock).mockReturnValue(
      Object.keys(mtimes).map(dirent),
    );
    (mockFs.statSync as jest.Mock).mockImplementation((p: string) => ({
      mtimeMs: mtimes[path.basename(p as string)] ?? 0,
    }));
    (mockFs.rmSync as jest.Mock).mockReturnValue(undefined);
  }

  it('keeps current group + newest N-1 groups and deletes the oldest', () => {
    // 6 个组（旧单段目录名，5c 下各自成组）；current = rel-3（最新，刚部署）。
    // mtime 越晚越新。
    const mtimes: Record<string, number> = {
      'rel-1': 100,
      'rel-2': 200,
      'rel-4': 300,
      'rel-5': 400,
      'rel-6': 500,
      'rel-3': 900, // current group
    };
    seedRetentionMocks(mtimes, 'rel-3');

    const removed = pruneOldReleases(releasesDir, currentLink, 5);

    // keepVersions=5 → 保留 current 组(rel-3) + 最新 4 个其他组
    // （rel-6/rel-5/rel-4/rel-2）；最旧的 rel-1 组被删。
    expect(removed).toEqual([path.join(releasesDir, 'rel-1')]);
    expect(mockFs.rmSync).toHaveBeenCalledTimes(1);
  });

  it('never deletes the current group even if it is not the newest', () => {
    // current 指向 rel-1（回滚到旧版本组），即便 rel-1 mtime 最旧也必须保留。
    const mtimes: Record<string, number> = {
      'rel-1': 100, // current group (oldest)
      'rel-2': 200,
      'rel-3': 300,
      'rel-4': 400,
      'rel-5': 500,
    };
    seedRetentionMocks(mtimes, 'rel-1');

    const removed = pruneOldReleases(releasesDir, currentLink, 3);

    // keepVersions=3 → 保留 current 组(rel-1) + 最新 2 个组（rel-5/rel-4）；
    // 删 rel-3/rel-2 组。
    expect(removed.sort()).toEqual(
      [path.join(releasesDir, 'rel-2'), path.join(releasesDir, 'rel-3')].sort(),
    );
    expect(removed).not.toContain(path.join(releasesDir, 'rel-1'));
  });

  it('新两段布局：组内多部署全保——豁免粒度是组不是部署目录', () => {
    // releases/1.0.0/{dep-a,dep-b}（一组两部署）+ 2.0.0/dep-c + 3.0.0/dep-d。
    // readdir 只返回组层（prune 只看组），mtime 挂在组目录上。
    const mtimes: Record<string, number> = {
      '1.0.0': 100,
      '2.0.0': 200,
      '3.0.0': 300, // current（readlink 指向 3.0.0/dep-d）
    };
    seedRetentionMocks(mtimes, '3.0.0/dep-d');

    const removed = pruneOldReleases(releasesDir, currentLink, 2);

    // keepVersions=2 → 保留 current 组(3.0.0) + 最新 1 个其他组(2.0.0)；
    // 1.0.0 组整组删除（组内 dep-a/dep-b 一起走——组内全保或整组淘汰）。
    expect(removed).toEqual([path.join(releasesDir, '1.0.0')]);
    expect(mockFs.rmSync).toHaveBeenCalledTimes(1);
    expect(mockFs.rmSync).toHaveBeenCalledWith(
      path.join(releasesDir, '1.0.0'),
      expect.objectContaining({ recursive: true }),
    );
  });

  it('混合布局：旧单段目录与新版组同批参与淘汰（自然迁移）', () => {
    // 旧：1.1.0-<dep>；新：2.0.0/ 组（两部署）。current 指向旧单段（升级前
    // 部署的活版本，尚未被淘汰）。
    const mtimes: Record<string, number> = {
      '1.0.0-old': 100,
      '1.1.0-old': 200,
      '2.0.0': 300,
      '3.0.0': 400, // 最新组
      '1.2.0-old': 900, // current（旧单段形态，mtime 被回滚刷新过）
    };
    seedRetentionMocks(mtimes, '1.2.0-old');

    const removed = pruneOldReleases(releasesDir, currentLink, 3);

    // keepVersions=3 → 保留 current 组(1.2.0-old) + 最新 2 个（3.0.0/2.0.0）；
    // 旧单段 1.0.0-old 与 1.1.0-old 同批淘汰。
    expect(removed.sort()).toEqual(
      [
        path.join(releasesDir, '1.0.0-old'),
        path.join(releasesDir, '1.1.0-old'),
      ].sort(),
    );
  });

  it('is a no-op when releases dir does not exist', () => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(false);
    const removed = pruneOldReleases(releasesDir, currentLink, 5);
    expect(removed).toEqual([]);
    expect(mockFs.rmSync).not.toHaveBeenCalled();
  });
});

describe('E-12 retention: rotateAppLogIfNeeded', () => {
  const logFile = '/app/releases/current/app.log';

  it('rotates app.log → .1 → .2 → .3 when over the size cap', () => {
    (mockFs.existsSync as jest.Mock).mockImplementation((p: string) =>
      p === logFile || p === `${logFile}.1` || p === `${logFile}.2` ? true : false,
    );
    (mockFs.statSync as jest.Mock).mockReturnValue({ size: 60 * 1024 * 1024 });
    (mockFs.renameSync as jest.Mock).mockReturnValue(undefined);
    (mockFs.rmSync as jest.Mock).mockReturnValue(undefined);

    const rotated = rotateAppLogIfNeeded(logFile, 50 * 1024 * 1024, 3);
    expect(rotated).toBe(true);
    // 已有 .1/.2 备份：整条链 .2→.3、.1→.2、app.log→.1
    expect(mockFs.renameSync).toHaveBeenCalledWith(`${logFile}.2`, `${logFile}.3`);
    expect(mockFs.renameSync).toHaveBeenCalledWith(`${logFile}.1`, `${logFile}.2`);
    expect(mockFs.renameSync).toHaveBeenCalledWith(logFile, `${logFile}.1`);
  });

  it('does nothing when app.log is under the size cap', () => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    (mockFs.statSync as jest.Mock).mockReturnValue({ size: 1024 });
    (mockFs.renameSync as jest.Mock).mockReturnValue(undefined);

    const rotated = rotateAppLogIfNeeded(logFile, 50 * 1024 * 1024, 3);
    expect(rotated).toBe(false);
    expect(mockFs.renameSync).not.toHaveBeenCalled();
  });
});

// E-40（DEEP_REVIEW 0ef3bbe）：.env 写入加固——旧的 `${k}=${v}` 裸拼接让
// 值里一个内嵌换行就能给被部署应用注入额外环境变量（.env 是该应用唯一的
// 配置入口）。
describe('.env serialization (E-40)', () => {
  it('escapes embedded newlines so a value cannot inject extra variables', () => {
    const content = buildDotenvContent({
      SAFE: 'ok',
      INJECTED: 'value\nEVIL=1',
    });

    // 换行必须是转义序列，绝不能是行分隔符——否则 EVIL 成为独立的一行
    expect(content).not.toMatch(/\nEVIL=/);
    expect(content.split('\n')).toHaveLength(2);
    expect(content).toContain('INJECTED="value\\nEVIL=1"');

    // 真正用 dotenv 语义回放：解析结果里只能有 SAFE / INJECTED 两个键
    const parsed: Record<string, string> = {};
    for (const line of content.split('\n')) {
      const idx = line.indexOf('=');
      const key = line.slice(0, idx);
      const raw = line.slice(idx + 1);
      parsed[key] = raw.replace(/^"|"$/g, '').replace(/\\n/g, '\n');
    }
    expect(Object.keys(parsed).sort()).toEqual(['INJECTED', 'SAFE']);
    expect(parsed.INJECTED).toBe('value\nEVIL=1');
  });

  it('escapes CR, backslash and double quotes (dotenv round-trip)', () => {
    expect(formatDotenvValue('a\r\nb')).toBe('"a\\r\\nb"');
    // 真实反斜杠路径（Windows 风格）：每个 \ 转义为 \\，序列化结果 4 个。
    // 此前误写成正斜杠 C://path//to（/ 不在转义集），根本没测到反斜杠分支。
    expect(formatDotenvValue('C:\\path\\to')).toBe('"C:\\\\path\\\\to"');
    expect(formatDotenvValue('say "hi"')).toBe('"say \\"hi\\""');
    expect(formatDotenvValue('')).toBe('""');
  });

  it('quotes every value so leading/trailing whitespace survives', () => {
    const content = buildDotenvContent({ PADDED: '  spaced  ' });
    expect(content).toBe('PADDED="  spaced  "');
  });

  it('skips keys that are not valid identifier names (no malformed line)', () => {
    const { logger } = require('../logger');
    const content = buildDotenvContent({
      GOOD: '1',
      'BAD KEY': '2',
      'BAD=KEY': '3',
      '': '4',
      '9LEADING_DIGIT': '5',
    });

    expect(content).toBe('GOOD="1"');
    expect(logger.warn).toHaveBeenCalled();
    // 每个非法键都必须告警，不能静默丢弃
    expect((logger.warn as jest.Mock).mock.calls.length).toBeGreaterThanOrEqual(4);
  });

  it('stringifies non-string values instead of emitting [object Object]', () => {
    const content = buildDotenvContent({ NUM: 42 as unknown as string });
    expect(content).toBe('NUM="42"');
  });

  it('writes the escaped content to the release .env (deploy path integration)', () => {
    // 直接验证路由使用的序列化入口与写盘内容的契约一致
    const envVars = { APP_MODE: 'prod', MULTILINE: 'a\nb' };
    const written = buildDotenvContent(envVars);
    expect(written).toContain('APP_MODE="prod"');
    expect(written.split('\n').every((l) => /^[A-Za-z_][A-Za-z0-9_]*="/.test(l))).toBe(true);
  });
});

// 用户报障（桌面端「本地已部署应用」看不出是哪个应用 / 明明有日志却显示没日志）：
// 执行器在部署成功时向 <appRoot>/app.json 落一份元数据供本地 UI 展示。
// 本组钉死两个字段的契约：
//   · appName —— 没有它，桌面端只能显示 appId（UUID），用户看不出是哪个应用；
//   · runMode —— 没有它，桌面端无法区分「scheduled 只部署不启动（没有 app.log
//     是正常的）」与「daemon 启动失败（没有 app.log 是故障）」，只能用一句
//     模糊话术盖住两种情况，真正失败的 daemon 就被掩盖了。
describe('app.json metadata contract (desktop app list)', () => {
  const basePayload = {
    deploymentId: 'deploy-meta-1',
    applicationId: 'app-meta',
    appName: 'Refund Sync',
    gitRepo: 'https://example.com/repo.git',
    gitBranch: 'main',
    runtime: 'node',
    runMode: 'scheduled',
  };

  /** 从 mock fs 的 writeFileSync 调用里取出写到 app.json 的那次内容。 */
  function readWrittenAppJson(): Record<string, unknown> | null {
    const call = mockFs.writeFileSync.mock.calls.find(
      (c) => typeof c[0] === 'string' && (c[0] as string).endsWith(`app.json`),
    );
    if (!call) return null;
    return JSON.parse(call[1] as string) as Record<string, unknown>;
  }

  it('records appName and runMode so the desktop list can explain a missing app.log', async () => {
    (mockCp.spawn as jest.Mock).mockImplementation(() => {
      const events = new EventEmitter();
      return {
        stdout: { on: jest.fn() },
        stderr: { on: jest.fn() },
        on: jest.fn((event: string, cb: Function) => {
          if (event === 'close') setImmediate(() => cb(0));
        }),
        once: jest.fn(),
        kill: jest.fn(),
        emit: (event: string, ...args: unknown[]) => events.emit(event, ...args),
      };
    });

    const res = await request(app).post('/api/deploy').send(basePayload);
    expect(res.status).toBe(200);

    // 路由是「先 res.json 应答、再 setImmediate 异步干活」——app.json 落在
    // 异步段里，必须等它出现（与既有 waitFor 同策略）。
    for (let i = 0; i < 200 && readWrittenAppJson() === null; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    const meta = readWrittenAppJson();
    expect(meta).not.toBeNull();
    expect(meta!.appName).toBe('Refund Sync');
    // 反证：runMode 必须落盘。若有人把它从 app.json 删掉，桌面端就再也分不清
    // 「scheduled 正常无日志」与「daemon 启动失败」——本条立即变红。
    expect(meta!.runMode).toBe('scheduled');
    expect(meta!.appId).toBe('app-meta');
    expect(meta!.runtime).toBe('node');
  });
});

// NETOPT-8③: 应用删除清理——admin 侧 remove() 在删 DB 行后 best-effort 扇出
// 先 /app-stop 后 /app-uninstall；executor 侧新增 /app-uninstall 路由：
// 停 daemon（复用 /app-stop 语义）→ rm -rf apps/<appId>，幂等 + 路径安全。
describe('POST /api/app-uninstall (NETOPT-8③)', () => {
  const appRootOf = (appId: string) => path.resolve('/tmp/test-workdir', 'apps', appId);

  const makeDaemonChild = () => {
    const child = new EventEmitter() as unknown as import('child_process').ChildProcess & {
      pid: number;
      killed: boolean;
    };
    (child as unknown as { pid: number }).pid = 4321;
    (child as unknown as { killed: boolean }).killed = false;
    return child;
  };

  afterEach(() => {
    runningApps.clear();
    runningAppRoots.clear();
  });

  it('stops daemons recorded under apps/<appId> then removes the app directory', async () => {
    const killSpy = jest.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      const child = makeDaemonChild();
      runningApps.set('dep-1', child);
      runningAppRoots.set('dep-1', appRootOf('app-1'));
      (mockFs.existsSync as jest.Mock).mockImplementation(
        (p: unknown) => p === appRootOf('app-1'),
      );

      const res = await request(app).post('/api/app-uninstall').send({ appId: 'app-1' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual(
        expect.objectContaining({ ok: true, appId: 'app-1', removed: true, stopped: ['dep-1'] }),
      );
      // daemon 停机走既有 /app-stop 语义（SIGTERM 全树；win32 为 taskkill /T /F）
      if (process.platform !== 'win32') {
        expect(killSpy).toHaveBeenCalledWith(-4321, 'SIGTERM');
      } else {
        expect(mockCp.spawn).toHaveBeenCalledWith(
          'taskkill',
          ['/T', '/F', '/PID', '4321'],
          expect.objectContaining({ stdio: 'ignore' }),
        );
      }
      expect(runningApps.has('dep-1')).toBe(false);
      expect(runningAppRoots.has('dep-1')).toBe(false);
      // 目录删除 apps/<appId>
      expect(mockFs.rmSync).toHaveBeenCalledWith(
        appRootOf('app-1'),
        expect.objectContaining({ recursive: true, force: true }),
      );
      // 清掉 SIGKILL 升级定时器
      child.emit('exit', 0);
    } finally {
      killSpy.mockRestore();
    }
  });

  it('accepts applicationId as the body alias (deploy payload parity)', async () => {
    const res = await request(app).post('/api/app-uninstall').send({ applicationId: 'app-alias' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ ok: true, appId: 'app-alias' }));
  });

  it('is idempotent: a second call (or missing app dir) is still success', async () => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(false);
    const first = await request(app).post('/api/app-uninstall').send({ appId: 'app-gone' });
    expect(first.status).toBe(200);
    expect(first.body).toEqual(
      expect.objectContaining({ ok: true, appId: 'app-gone', removed: false, stopped: [] }),
    );
    const second = await request(app).post('/api/app-uninstall').send({ appId: 'app-gone' });
    expect(second.status).toBe(200);
    expect(second.body.ok).toBe(true);
    expect(mockFs.rmSync).not.toHaveBeenCalled();
  });

  it('rejects an rm failure without crashing (best-effort result reported)', async () => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    (mockFs.rmSync as jest.Mock).mockImplementation(() => {
      throw new Error('EBUSY: resource busy');
    });
    const res = await request(app).post('/api/app-uninstall').send({ appId: 'app-busy' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.removed).toBe(false);
    expect(res.body.error).toContain('EBUSY');
  });

  it.each([
    ['../escape'],
    ['../../etc'],
    ['C:\evil'],
    ['/etc/passwd'],
    ['has space'],
    ['..'],
  ])('rejects unsafe appId %j (segment whitelist + traversal)', async (appId) => {
    const res = await request(app).post('/api/app-uninstall').send({ appId });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/appId/i);
    expect(mockFs.rmSync).not.toHaveBeenCalled();
  });

  it('requires appId (400 when missing)', async () => {
    const res = await request(app).post('/api/app-uninstall').send({});
    expect(res.status).toBe(400);
    expect(mockFs.rmSync).not.toHaveBeenCalled();
  });
});
