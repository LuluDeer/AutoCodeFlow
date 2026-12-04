/**
 * WS5（python_task_upload_and_multiversion）—— executor-node python 分支
 * 与 executor-python 的**全对等**行为验证（CONTRACT.md §3.3）。
 *
 * 本文件只测"改造新增/变更的行为"，不改动 `execute.spec.ts` 里既有的 63KB
 * 断言集。两条兼容红线在这里被显式钉死：
 *   §4.6 —— 无版本无依赖的 python 任务必须仍是 `python3 <entrypoint>`；
 *   §4.4 —— 存量 `gitRepo` + `applicationId` 行必须仍走 git 渠道。
 */

import request from 'supertest';
import express from 'express';
import * as fs from 'fs';
import * as path from 'path';
import * as childProcess from 'child_process';

// ---------------------------------------------------------------------------
// Mocks（与 execute.spec.ts 同构，保持两套 harness 行为一致）
// ---------------------------------------------------------------------------

jest.mock('fs');
jest.mock('child_process');
jest.mock('axios');
// 下载链（SSRF 闸 + 流式落盘）在 lib/download.spec.ts 里已有独立覆盖；本文件
// 关心的是**渠道选择**（zip 渠道是否被触发、被谁抢占），所以把下载替身化，
// 从而能确定性地断言"用了哪个 URL / 有没有被调用"，而不依赖网络与真实归档。
jest.mock('../lib/download');
// 解压安全语义（zip-slip/符号链接/炸弹）由 zip-safety.spec.ts 逐条覆盖；本文件
// 只关心**渠道选择与调用顺序**，故替身化。
jest.mock('../zip-safety', () => {
  class ZipSafetyErrorStub extends Error {
    violation: string;
    constructor(violation: string, message: string) {
      super(message);
      this.name = 'ZipSafetyError';
      this.violation = violation;
    }
  }
  return {
    ZipSafetyError: ZipSafetyErrorStub,
    safeExtractZip: jest.fn(() => ({ entries: 1, bytes: 1 })),
    vetZip: jest.fn(),
  };
});

jest.mock('../config', () => {
  // 工厂内不能引用外部作用域变量（jest 提升限制），故就地 require 并用
  // **同一套 path 语义**算出池根——测试侧用同样的表达式得到同一个值。
  // 用 path.resolve 而不是字面量 '/tmp/interpreters'：在 win32 上
  // `path.resolve('/tmp/x')` 会带上当前盘符（E:\tmp\x），而 interpreters.ts 的
  // `poolRoot()` 与 `isInsidePool()` 正是按 resolved 路径比较的；两侧不一致会
  // 让每个池内条目都被判成"池外"而静默丢弃。
  const nodePath = require('path');
  return {
    config: {
      workDir: '/tmp/test-workdir',
      maxConcurrentTasks: 10,
      appName: 'test-executor',
      executorAddress: 'localhost:8002',
      taskTimeoutSeconds: 300,
      token: 'test-shared-secret',
      executionCallbackSecret: '',
      adminApiUrl: 'http://admin-api:3105',
      adminApiUrlInternal: 'http://admin-api:3105',
      npmRegistryUrl: '',
      npmRegistryToken: '',
      // WS5
      uvPythonInstallDir: nodePath.resolve('/tmp/interpreters'),
      uvBin: nodePath.resolve('/usr/local/bin/uv'),
      uvPythonInstallMirror: '',
      pypiRegistryUrl: '',
      interpreterDownloadTimeoutMs: 300_000,
      packageDownloadMaxBytes: 200 * 1024 * 1024,
    },
  };
});

jest.mock('../logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const _sharedBuf = new SharedArrayBuffer(4);
const _runningCountArr = new Int32Array(_sharedBuf);
jest.mock('../scheduler', () => ({
  incrementRunning: jest.fn(),
  decrementRunning: jest.fn(),
  runningCount: 0,
  getRunningCountArray: jest.fn(() => _runningCountArr),
  getRunningCount: jest.fn(() => 0),
  registerRunningExecutionIdsProvider: jest.fn(),
  registerDeadLetterCountProvider: jest.fn(),
}));

jest.mock('../manifest', () => ({
  loadManifest: jest.fn(() => ({})),
  mergeTaskWithManifest: jest.fn((_task: any, _manifest: any) => _task),
}));

jest.mock('../callback', () => ({
  pushCallback: jest.fn(),
  truncateCallbackErrorMessage: jest.fn((m?: string) => m),
}));

const mockActiveWorkdirSets: any[] = [];
jest.mock('../file-logger', () => ({
  appendLog: jest.fn(),
  getDeadLetterCount: jest.fn(() => 0),
  registerActiveWorkdirProvider: jest.fn((fn: any) => mockActiveWorkdirSets.push(fn)),
  // P2 磁盘水位：mock 默认"无压力"，各用例行为与引入前一致。
  diskUsagePercent: jest.fn(() => 0),
  DISK_CRITICAL_PERCENT: 95,
  // NETOPT-9-4: 日志分片钉住（createExecutionEntry/release 调用，mock 无副作用）。
  pinLogFilePath: jest.fn(),
  unpinLogFilePath: jest.fn(),
}));

jest.mock('../task-worker', () => {
  class ExecutionCancelledErrorStub extends Error {
    constructor(executionId: string) {
      super(`Execution ${executionId} was cancelled`);
      this.name = 'ExecutionCancelledError';
    }
  }
  return {
    ExecutionCancelledError: ExecutionCancelledErrorStub,
    taskWorkerManager: {
      execute: jest.fn(
        async (
          _taskId: string,
          _execId: string,
          _task: any,
          _params: any,
          onComplete?: () => void,
          runPrepared?: (a: () => void) => Promise<{ task: any; params: Record<string, any> }>,
        ) => {
          try {
            if (runPrepared) await runPrepared(() => undefined);
          } catch {
            if (onComplete) onComplete();
            return;
          }
          if (onComplete) onComplete();
        },
      ),
      cancelExecution: jest.fn(() => false),
    },
  };
});

// ---------------------------------------------------------------------------
// Imports
// ---------------------------------------------------------------------------

import {
  executeRouter,
  listActiveVenvDirNames,
  mergeRequirements,
  parsePackageRequirements,
  prepareFailureReason,
  pypiIndexHint,
  venvDirName,
  venvPythonBin,
  DEFAULT_PYTHON_VERSION,
} from './execute';
import { pushCallback } from '../callback';
import { taskWorkerManager } from '../task-worker';
import { config as testConfig } from '../config';
import { downloadFile } from '../lib/download';
import { safeExtractZip } from '../zip-safety';
import { __resetForTests as resetInterpreters, ensureVersion } from '../interpreters';
// 默认版本兜底最终调用的是 `interpreters.ensureVersion`（复用既有下载/池逻辑，
// 绝不新写）。这里用命名空间导入以便 `jest.spyOn(interpretersModule, 'ensureVersion')`
// 拦截它——想钉的是"用哪个版本、拿到的路径是否被当 cmd"，而不是 uv 的下载实现。
import * as interpretersModule from '../interpreters';
// 桌面自包含改造：cmd 现在来自工具链的**实跑结论**（toolchain.ts，单一真值源）。
// 本 spec 整体 mock 了 child_process，真实探测拿不到结果——故必须显式 seed 一份
// 确定的工具链（见 beforeEach），否则"这台机器上有什么"会变成不可控的隐式依赖，
// 让原本针对渠道/venv 的断言随机化（toolchain.seedToolchainForTest 的注释同义）。
import {
  buildToolchainForTest,
  seedToolchainForTest,
  invalidateToolchain,
} from '../toolchain';

const mockFs = fs as jest.Mocked<typeof fs>;
const mockCp = childProcess as jest.Mocked<typeof childProcess>;
const mockDownloadFile = downloadFile as jest.MockedFunction<typeof downloadFile>;
const mockSafeExtractZip = safeExtractZip as jest.MockedFunction<typeof safeExtractZip>;

/** 与 config mock 同一套 path 语义（见上方 jest.mock 工厂注释）。 */
const POOL_DIR = path.resolve('/tmp/interpreters');
const UV_BIN = path.resolve('/usr/local/bin/uv');
/**
 * 与 config mock 里的字面量**逐字节相同**：workDir 夹具根保持 POSIX 原串
 * `/tmp/test-workdir`，但期望的 venv 绝对路径必须用 path.resolve() 派生——
 * 生产侧 safeVenvDir() → assertDirectChildPath() 对候选路径做 path.resolve()
 * 后返回，win32 上会带上当前盘符（D:\tmp\...）。若这里用 path.join()，
 * 期望值会停在 `\tmp\...`（无盘符），uv argv / rmSync / venvPy 的精确断言
 * 全数假红。POOL_DIR / UV_BIN 同理已在上方 resolve。
 */
const WORK_DIR = '/tmp/test-workdir';

/** 池内某个完整版本的"解释器文件"绝对路径。 */
function poolPython(fullVersion: string, platformTag = 'x-none'): string {
  const dir = path.join(POOL_DIR, `cpython-${fullVersion}-${platformTag}`);
  return process.platform === 'win32'
    ? path.join(dir, 'python.exe')
    : path.join(dir, 'bin', 'python3');
}

/** 池内某版本的目录（pyvenv.cfg 的 home 指向它）。 */
function poolHome(fullVersion: string, platformTag = 'x-none'): string {
  return path.join(POOL_DIR, `cpython-${fullVersion}-${platformTag}`);
}

/**
 * 本机常规形态的宿主工具链（兼容红线的**基线**）：POSIX 是 `python3`/`node`，
 * Windows 是 `python.exe`/`node.exe`。与改动前硬编码的名字逐字相同——这正是
 * "存量机器行为零变化"这一红线在测试里的表达方式。
 *
 * 之所以每个用例都要 seed：真实探测走 `child_process.spawn`，而本 spec 整体
 * mock 了它（默认应答器给出空 stdout → 解析不出版本串 → 判定为不可用）。不 seed
 * 的话，"无版本 python 任务用哪个解释器"会取决于 mock 的默认返回，属于不可控的
 * 隐式依赖；seed 后每条断言都在测**被测代码的决策**。
 */
function seedConventionalHostToolchain(): void {
  const win = process.platform === 'win32';
  seedToolchainForTest(
    buildToolchainForTest({
      python: { source: 'host', path: win ? 'python.exe' : 'python3', version: 'Python 3.12.4' },
      node: { source: 'host', path: win ? 'node.exe' : 'node', version: 'v24.19.0' },
      npm: { source: 'host', path: win ? 'npm.cmd' : 'npm', version: '11.17.0' },
      git: { source: 'host', path: 'git', version: 'git version 2.43.0' },
    }),
  );
}

// ---------------------------------------------------------------------------
// 状态化假文件系统
// ---------------------------------------------------------------------------
// 本文件关心的路径很少（池解释器、venv 目录、pyvenv.cfg），但它们的**存在性
// 与内容**决定了代码走哪条分支。用"整表 mockReturnValue"没法表达"删掉之后就
// 不存在了"，而 venv 重建用例恰恰依赖这一点，所以这里做一个最小的、会随
// rmSync 变化的状态机。
const fsFiles = new Set<string>();
const fsDirs = new Set<string>();
const fsContents = new Map<string, string>();
const fsListings = new Map<string, string[]>();

function resetFakeFs(): void {
  fsFiles.clear();
  fsDirs.clear();
  fsContents.clear();
  fsListings.clear();
}

/** 登记一个"存在且可执行"的池内解释器文件。 */
function addPoolInterpreter(fullVersion: string, platformTag = 'x-none'): string {
  const p = poolPython(fullVersion, platformTag);
  fsFiles.add(p);
  fsDirs.add(poolHome(fullVersion, platformTag));
  return p;
}

/** 登记一个健康的 venv（python 可执行 + pyvenv.cfg 指向仍存在的池解释器）。 */
function addHealthyVenv(venvDir: string, home: string, versionInfo: string): string {
  const py = venvPythonBin(venvDir);
  fsDirs.add(venvDir);
  fsFiles.add(py);
  fsContents.set(path.join(venvDir, 'pyvenv.cfg'), `home = ${home}\nversion_info = ${versionInfo}\n`);
  return py;
}

function installFakeFs(): void {
  (mockFs.existsSync as jest.Mock).mockImplementation(
    (p: any) => fsFiles.has(String(p)) || fsDirs.has(String(p)),
  );
  (mockFs.statSync as jest.Mock).mockImplementation((p: any) => {
    const s = String(p);
    const isFile = fsFiles.has(s);
    return {
      isFile: () => isFile,
      isDirectory: () => fsDirs.has(s),
      isSymbolicLink: () => false,
      size: fsContents.get(s)?.length ?? 0,
      mtimeMs: 0,
    };
  });
  (mockFs.readFileSync as jest.Mock).mockImplementation((p: any) => fsContents.get(String(p)) ?? '');
  (mockFs.readdirSync as jest.Mock).mockImplementation((p: any) => fsListings.get(String(p)) ?? []);
  // rmSync 必须真的把路径从状态里摘掉——"删掉重建"用例的全部意义就在这里。
  (mockFs.rmSync as jest.Mock).mockImplementation((p: any) => {
    const s = String(p);
    fsFiles.delete(s);
    fsDirs.delete(s);
    fsContents.delete(s);
    fsListings.delete(s);
    for (const set of [fsFiles, fsDirs]) {
      for (const k of [...set]) if (k.startsWith(s + path.sep)) set.delete(k);
    }
  });
  (mockFs.mkdirSync as jest.Mock).mockImplementation((p: any) => {
    fsDirs.add(String(p));
  });
  (mockFs.writeFileSync as jest.Mock).mockImplementation((p: any, data: any) => {
    fsFiles.add(String(p));
    fsContents.set(String(p), String(data));
  });
  (mockFs.chmodSync as jest.Mock).mockReturnValue(undefined);
  // 2026-10-31：venv 命中续期（LRU）走 utimesSync。假 fs 只需记录调用即可——
  // 断言看的是"有没有对 venv 目录续期"，不关心真实时间戳。
  (mockFs.utimesSync as jest.Mock).mockImplementation(() => undefined);
  // SEC-04 路径闸门用 lstat/realpath 判定符号链接逃逸；不桩掉的话
  // `validateExecutionWorkDir` 会抛 → 每个请求都被 400 拒掉（harness 陷阱，
  // 与 execute.spec.ts 的默认桩一致）。
  (mockFs.lstatSync as jest.Mock).mockReturnValue({
    isSymbolicLink: () => false,
    isDirectory: () => true,
    isFile: () => false,
  });
  (mockFs.realpathSync as unknown as jest.Mock).mockImplementation((p: string) => p);
}

/**
 * 覆盖 config 字段。
 *
 * 真实 config.ts 里 uv/python 相关字段是 **getter**（惰性读 env），TS 因此把
 * 它们视为只读；但本文件的 `jest.mock('../config')` 把 config 换成了一个普通
 * 对象字面量，运行期是可写的。这里用一次显式转型把"测试替身可写"这件事表达
 * 出来，而不是在每个用例里散落 `as any`。
 */
function setConfig(patch: Record<string, unknown>): void {
  Object.assign(testConfig as unknown as Record<string, unknown>, patch);
}

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api', executeRouter);
  return app;
}
const app = buildApp();

/**
 * 让出足够多的事件循环轮次，等异步 prepare 链路跑完。
 *
 * 为什么不能只 `setImmediate` 一次（实测踩坑）：声明 `runtimeVersion` 的 python
 * 任务在 prepare 阶段要串行经过「探测池（spawn uv）→ 建 venv（spawn uv）→
 * pip install（spawn uv）」多次**假的** spawn，每次假 spawn 都通过
 * `setImmediate(cb)` 在 close 事件上回调，且中间还夹着若干 `await`。
 * 单轮 `setImmediate` 只够推进一步，于是 `runPrepared` 永远没被调用、
 * `prepared` 保持 `null`，表现为"5 个用例莫名失败"——**是被测代码没问题、
 * 而是测试没等够**。多轮 drain 后全部通过。
 */
const flushAsync = async () => {
  for (let i = 0; i < 40; i += 1) {
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setTimeout(r, 1));
  }
};

/** spawn 桩：记录每次调用，按命令名返回可控结果。 */
interface SpawnCall {
  cmd: string;
  args: string[];
  opts: any;
}

/** 该 spawn 调用是不是 uv（cmd 是**绝对路径**，不是字面量 'uv'）。 */
function isUvCall(c: SpawnCall): boolean {
  return c.cmd === UV_BIN || path.basename(c.cmd).startsWith('uv');
}

/** 该 spawn 调用是不是 `uv venv`（子命令在 args[0]）。 */
function isUvVenvCall(c: SpawnCall): boolean {
  return isUvCall(c) && c.args[0] === 'venv';
}

/** 该 spawn 调用是不是 `uv pip install`。 */
function isUvPipCall(c: SpawnCall): boolean {
  return isUvCall(c) && c.args[0] === 'pip';
}

/**
 * 默认 uv 应答器：`--version` 成功、`python list` 报告给定的池内解释器、
 * 其余（venv/pip/install）成功。真实 uv 的 argv 形态见 interpreters.ts：
 *   uv --version
 *   uv python list --only-installed --output-format json --no-config --no-progress
 *   uv python install --no-config --no-progress [--mirror <m>] <X.Y>
 *   uv venv [--python <abs>] --no-project <dir>
 *   uv pip install --python <venvPy> [--index-url <u>] <reqs...>
 */
function uvResponder(pool: { version: string; path: string }[]) {
  return (cmd: string, args: string[]): { code?: number | null; stderr?: string; stdout?: string } => {
    if (!path.basename(cmd).startsWith('uv')) return { code: 0 };
    if (args[0] === '--version') return { code: 0, stdout: 'uv 0.8.17\n' };
    if (args[0] === 'python' && args[1] === 'list') {
      return { code: 0, stdout: JSON.stringify(pool) };
    }
    return { code: 0 };
  };
}

function installSpawnRecorder(
  respond?: (cmd: string, args: string[]) => { code?: number | null; stderr?: string; stdout?: string },
): SpawnCall[] {
  const calls: SpawnCall[] = [];
  (mockCp.spawn as jest.Mock).mockImplementation((cmd: string, args: string[], opts: any) => {
    calls.push({ cmd, args, opts });
    const r = respond ? respond(cmd, args) : { code: 0 };
    const stdout = r.stdout ?? '';
    const stderr = r.stderr ?? '';
    return {
      stdout: { on: jest.fn((ev: string, cb: Function) => { if (ev === 'data' && stdout) cb(Buffer.from(stdout)); }) },
      stderr: { on: jest.fn((ev: string, cb: Function) => { if (ev === 'data' && stderr) cb(Buffer.from(stderr)); }) },
      on: jest.fn((event: string, cb: Function) => {
        if (event === 'close') setImmediate(() => cb(r.code ?? 0));
      }),
      kill: jest.fn(),
      pid: 4321,
    };
  });
  return calls;
}

/** 捕获 prepared task（含 cmd/args/env），供断言实际执行形态。 */
async function capturePrepared(task: Record<string, unknown>, executionId = 'exec-p') {
  let prepared: any = null;
  (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
    async (_tid: string, _eid: string, _t: any, _p: any, onComplete?: () => void, runPrepared?: any) => {
      try {
        if (runPrepared) prepared = await runPrepared(() => undefined);
      } catch (err) {
        prepared = { error: err };
      }
      if (onComplete) onComplete();
    },
  );
  const res = await request(app).post('/api/execute').send({ executionId, task });
  await flushAsync();
  return { res, prepared };
}

function failedCallback() {
  return (pushCallback as jest.Mock).mock.calls
    .map((c) => c[0])
    .find((p: any) => p.status === 'failed');
}

// R72（2026-11-06）：`/api/execute` 现在在 **accept 期**做 DNS 预闸（方案 A）。
// 本文件的 zip 夹具用 `http://admin-api:3105/...` 这类**测试环境不解析**的主机名，
// 真实 DNS 会 fail-closed 把任务 400 掉——单测不得依赖真实外网/内网 DNS ⇒ 一律注入
// 公网解析替身（本仓既有模式：见 lib/ssrf-guard.spec.ts 的 AAAA 用例）。
beforeAll(() => {
  jest
    .spyOn(require('node:dns').promises, 'lookup')
    .mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
});

beforeEach(() => {
  jest.clearAllMocks();
  mockActiveWorkdirSets.length = 0;
  Atomics.store(_runningCountArr, 0, 0);
  setConfig({
    workDir: WORK_DIR,
    pypiRegistryUrl: '',
    uvPythonInstallMirror: '',
    uvBin: UV_BIN,
    uvPythonInstallDir: POOL_DIR,
  });

  // 解释器模块持有探测缓存与 uv 解析缓存，跨用例必须重置（否则第二个用例会
  // 复用第一个用例的池快照，让"池为空"这类断言失真）。
  resetInterpreters();
  // 工具链缓存同理：它是模块级 TTL 缓存，跨用例残留会让"这台机器有没有 node /
  // python"取决于前一个用例——**测试之间经全局缓存串扰**是最难查的一类假绿。
  // 先 invalidate 再由 seedConventionalHostToolchain 放进本用例的确定值。
  invalidateToolchain();
  seedConventionalHostToolchain();
  resetFakeFs();
  installFakeFs();
  // 默认 uv 应答：探测到空池（各用例按需覆盖为"池内有 X"）。
  installSpawnRecorder(uvResponder([]));
  mockDownloadFile.mockResolvedValue(0);
});

// ===========================================================================
// 纯函数：D4 合并 / requirements 解析 / venv 路径
// ===========================================================================

describe('mergeRequirements (D4/AC-04a/b)', () => {
  it('unions package + task requirements', () => {
    expect(mergeRequirements(['requests'], ['flask'])).toEqual(['requests', 'flask']);
  });

  it('task-level entries WIN over same-named package entries', () => {
    expect(mergeRequirements(['requests==2.31.0'], ['requests==2.32.0'])).toEqual([
      'requests==2.32.0',
    ]);
  });

  it('keeps the package entry\'s POSITION when the task overrides it', () => {
    // 顺序稳定是契约的一部分：同名覆盖不该把条目挪到末尾。
    expect(
      mergeRequirements(['a==1', 'b==1', 'c==1'], ['b==2', 'd==1']),
    ).toEqual(['a==1', 'b==2', 'c==1', 'd==1']);
  });

  it('matches names case-insensitively and ignores extras/markers/constraints', () => {
    expect(mergeRequirements(['Requests>=2'], ['requests[socks]==2.31'])).toEqual([
      'requests[socks]==2.31',
    ]);
    expect(mergeRequirements(['requests ; python_version<"3.8"'], ['requests'])).toEqual([
      'requests',
    ]);
  });

  it('applies PEP 503 normalization (-/_/. are equivalent)', () => {
    expect(mergeRequirements(['zope.interface==5'], ['zope-interface==6'])).toEqual([
      'zope-interface==6',
    ]);
  });

  it('is stable and repeatable', () => {
    const pkg = ['a', 'b'];
    const task = ['b', 'c'];
    expect(mergeRequirements(pkg, task)).toEqual(mergeRequirements(pkg, task));
  });

  it('handles empty / undefined inputs', () => {
    expect(mergeRequirements(undefined, undefined)).toEqual([]);
    expect(mergeRequirements([], ['x'])).toEqual(['x']);
    expect(mergeRequirements(['x'], [])).toEqual(['x']);
  });

  it('ignores blank and non-string entries', () => {
    expect(mergeRequirements(['  ', 'a'], ['', 'b'])).toEqual(['a', 'b']);
    expect(mergeRequirements([null as any, 'a'], [undefined as any])).toEqual(['a']);
  });

  it('deduplicates within a single list', () => {
    expect(mergeRequirements(['a==1', 'a==2'], [])).toEqual(['a==2']);
  });
});

describe('parsePackageRequirements', () => {
  it('parses plain specs and strips comments/blank lines', () => {
    expect(
      parsePackageRequirements('# comment\nrequests==2.31.0\n\n  flask>=2  # inline\n'),
    ).toEqual(['requests==2.31.0', 'flask>=2']);
  });

  it('drops pip option lines (index-hijack vectors) instead of passing them to uv', () => {
    // `-` 开头的行会被 uv 当**选项**解析（--index-url 等），是索引劫持向量。
    expect(
      parsePackageRequirements('--index-url https://evil.example/simple\n-r other.txt\nrequests\n'),
    ).toEqual(['requests']);
  });

  it('drops URLs, paths and pip section headers', () => {
    expect(
      parsePackageRequirements(
        '[global]\nhttps://example.com/x.whl\nfile:///tmp/x.whl\n./local\n~/x\nrequests\n',
      ),
    ).toEqual(['requests']);
  });

  it('handles CRLF and returns [] for empty input', () => {
    expect(parsePackageRequirements('a\r\nb\r\n')).toEqual(['a', 'b']);
    expect(parsePackageRequirements('')).toEqual([]);
  });

  // NETOPT-6⑤：与 executor-python _parse_requirements_file 逐字同形的对齐
  // 用例——同一个包在两个执行器上必须解析出同一依赖集。
  it('strips a UTF-8 BOM on the first line (NETOPT-6⑤)', () => {
    expect(parsePackageRequirements('\ufeffrequests>=2\nflask\n')).toEqual([
      'requests>=2',
      'flask',
    ]);
  });

  it.each(['\u2028', '\u2029', '\x0b', '\x0c'])(
    'does not split lines on %s (parity with the python executor)',
    (separator) => {
      // python 侧旧实现（str.splitlines）会在这里切出两条 spec；统一后
      // U+2028/U+2029/VT/FF 原样留在行内，两侧一致。
      expect(parsePackageRequirements(`requests>=2${separator}flask\n`)).toEqual([
        `requests>=2${separator}flask`,
      ]);
    },
  );

  it('does not treat a bare CR as a line separator', () => {
    expect(parsePackageRequirements('a\rb\n')).toEqual(['a\rb']);
  });
});

describe('venvDirName (D6/FR-16)', () => {
  it('is byte-for-byte the bare taskId when no version is declared (AC-10a)', () => {
    expect(venvDirName('task-1', null)).toBe('task-1');
    expect(venvDirName('task-1', undefined)).toBe('task-1');
    expect(venvDirName('task-1', '')).toBe('task-1');
  });

  it('appends the version signature when declared (AC-16a)', () => {
    expect(venvDirName('task-1', '3.7')).toBe('task-1-3.7');
    expect(venvDirName('task-1', '3.13')).toBe('task-1-3.13');
  });

  it('never lets a declared-version change reuse the old venv', () => {
    expect(venvDirName('t', '3.7')).not.toBe(venvDirName('t', '3.13'));
    expect(venvDirName('t', '3.7')).not.toBe(venvDirName('t', null));
  });
});

describe('venvPythonBin', () => {
  it('is platform-aware (win32 Scripts\\python.exe vs POSIX bin/python3)', () => {
    const bin = venvPythonBin('/tmp/v');
    if (process.platform === 'win32') {
      expect(bin).toBe(path.join('/tmp/v', 'Scripts', 'python.exe'));
    } else {
      expect(bin).toBe(path.join('/tmp/v', 'bin', 'python3'));
    }
  });
});

// ===========================================================================
// 兼容红线 §4.6：无版本无依赖 → 逐字节不变的 python3
// ===========================================================================

describe('COMPAT RED LINE §4.6 — no version, no requirements', () => {
  it('spawns `python3 <entrypoint>` with no uv/venv involvement at all', async () => {
    const calls = installSpawnRecorder(uvResponder([]));
    // CONTRACT.md §4 红线 1/6：有常规宿主解释器的机器上，无版本无依赖任务必须
    // **逐字节**保持 `python3 <entrypoint>`。本次新增的默认版本兜底只能落在
    // "宿主解释器不可用"那一支——这里同时钉住"一次都没问过解释器池"，防止
    // 兜底被错误地提前（那会把存量机器从"零 uv 开销"变成"每次任务都可能下载"）。
    const spy = jest.spyOn(interpretersModule, 'ensureVersion');
    try {
      const { res, prepared } = await capturePrepared(
        { runtime: 'python', entrypoint: 'main.py' },
        'exec-compat-1',
      );

      expect(res.status).toBe(200);
      expect(prepared.error).toBeUndefined();
      expect(prepared.task.cmd).toBe(process.platform === 'win32' ? 'python.exe' : 'python3');
      expect(prepared.task.args).toEqual(['main.py']);
      // 关键：整条 prepare 链路里**没有**任何 uv 调用。
      expect(calls.filter(isUvCall)).toEqual([]);
      // 关键（本次新增兜底的回归闸）：默认版本兜底一次都没被触发。
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('does not create a venv directory', async () => {
    installSpawnRecorder(uvResponder([]));
    await capturePrepared({ runtime: 'python', entrypoint: 'main.py' }, 'exec-compat-2');
    const mkdirCalls = (mockFs.mkdirSync as jest.Mock).mock.calls.map((c) => String(c[0]));
    expect(mkdirCalls.some((p) => p.includes('.venvs'))).toBe(false);
  });

  it('still works when uv is entirely unavailable (backward compatibility)', async () => {
    // uv 不可用只影响"声明了版本"的任务；存量任务必须照常运行。
    setConfig({ uvBin: '' });
    installSpawnRecorder(() => ({ code: null, stderr: 'spawn uv ENOENT' }));
    const { prepared } = await capturePrepared(
      { runtime: 'python', entrypoint: 'main.py' },
      'exec-compat-3',
    );
    expect(prepared.error).toBeUndefined();
    expect(prepared.task.cmd).toBe(process.platform === 'win32' ? 'python.exe' : 'python3');
  });

  it('an empty requirements array is still the no-deps path', async () => {
    installSpawnRecorder(uvResponder([]));
    const { prepared } = await capturePrepared(
      { runtime: 'python', entrypoint: 'main.py', requirements: [] },
      'exec-compat-4',
    );
    expect(prepared.task.cmd).toBe(process.platform === 'win32' ? 'python.exe' : 'python3');
  });
});

// ===========================================================================
// 兼容红线 §4.4：codeSource 优先级 git > glue > application_zip
// ===========================================================================

describe('COMPAT RED LINE §4.4 — code-source precedence', () => {
  it('legacy row with BOTH gitRepo and applicationId → git channel, NO zip download', async () => {
    // 这是本特性最重要的回归用例：历史行里 applicationId 只是个弱引用，
    // 不表示"代码来自上传的包"。若按 applicationId 触发 zip 渠道，就会先
    // clone 再解压覆盖，静默改变存量任务的结果。
    const calls = installSpawnRecorder((cmd, args) => {
      if (path.basename(cmd).startsWith('uv')) return uvResponder([])(cmd, args);
      return { code: 0 };
    });
    const { prepared } = await capturePrepared(
      {
        runtime: 'python',
        entrypoint: 'main.py',
        gitRepo: 'https://example.com/repo.git',
        applicationId: 'app-legacy-1',
        packageUrl: 'http://admin-api:3105/api/uploads/app-legacy-1/package.zip',
      },
      'exec-prec-1',
    );

    // 走了 git（clone 子进程），且**下载链一次都没被调用**（zip 渠道没被抢占）。
    expect(calls.some((c) => c.cmd === 'git')).toBe(true);
    expect(mockDownloadFile).not.toHaveBeenCalled();
    // 依然用系统解释器（无版本声明）
    expect(prepared.task.cmd).toBe(process.platform === 'win32' ? 'python.exe' : 'python3');
  });

  it('glueSource + applicationId → glue wins, no zip channel', async () => {
    const calls = installSpawnRecorder(uvResponder([]));
    const { prepared } = await capturePrepared(
      {
        runtime: 'python',
        glueSource: 'print("glue")',
        glueLanguage: 'python',
        applicationId: 'app-legacy-2',
        packageUrl: 'http://admin-api:3105/api/uploads/app-legacy-2/package.zip',
      },
      'exec-prec-2',
    );

    expect(prepared.task.args).toEqual(['glue_script.py']);
    expect(mockDownloadFile).not.toHaveBeenCalled();
    expect(calls.filter(isUvCall)).toEqual([]);
  });

  it('codeSource=application_zip + applicationId + packageUrl → zip channel fires', async () => {
    const { prepared } = await capturePrepared(
      {
        runtime: 'python',
        entrypoint: 'main.py',
        codeSource: 'application_zip',
        applicationId: 'app-zip-1',
        packageUrl: 'http://admin-api:3105/api/uploads/app-zip-1/package.zip',
      },
      'exec-prec-3',
    );

    // zip 渠道确实被触发：下载链被调用一次，URL 是派发载荷里的 packageUrl，
    // 落点是 workDir/package.zip。
    expect(mockDownloadFile).toHaveBeenCalledTimes(1);
    const [url, dest] = mockDownloadFile.mock.calls[0];
    expect(url).toBe('http://admin-api:3105/api/uploads/app-zip-1/package.zip');
    expect(dest).toBe(path.join(WORK_DIR, 'exec-prec-3', 'package.zip'));
    // 解压到 workDir（safeExtractZip 自身的安全语义由 zip-safety.spec.ts 覆盖）。
    expect(mockSafeExtractZip).toHaveBeenCalledTimes(1);
    expect(mockSafeExtractZip.mock.calls[0][1]).toBe(path.join(WORK_DIR, 'exec-prec-3'));
    expect(prepared.error).toBeUndefined();
  });

  it('codeSource=application_zip without packageUrl → explicit clear failure', async () => {
    installSpawnRecorder(uvResponder([]));
    await capturePrepared(
      {
        runtime: 'python',
        entrypoint: 'main.py',
        codeSource: 'application_zip',
        applicationId: 'app-zip-2',
      },
      'exec-prec-4',
    );

    const fail = failedCallback();
    expect(fail).toBeTruthy();
    expect(fail.errorMessage).toMatch(/packageUrl/);
    // 绝不静默跑一个空工作目录。
    expect(fail.failureReason).toBe('package_fetch_failed');
    // 更不该"没包也去下载"。
    expect(mockDownloadFile).not.toHaveBeenCalled();
  });

  it('applicationId WITHOUT packageUrl (ambiguous legacy) → NOT the zip channel', async () => {
    const calls = installSpawnRecorder(uvResponder([]));
    const { prepared } = await capturePrepared(
      { runtime: 'python', entrypoint: 'main.py', applicationId: 'app-legacy-3' },
      'exec-prec-5',
    );
    expect(prepared.error).toBeUndefined();
    expect(prepared.task.cmd).toBe(process.platform === 'win32' ? 'python.exe' : 'python3');
    expect(calls.filter(isUvCall)).toEqual([]);
    expect(mockDownloadFile).not.toHaveBeenCalled();
  });

  it('a package-supplied manifest.yaml cannot hijack the entrypoint', async () => {
    // 位置纪律：loadManifest 必须在 zip 解压**之前**跑完，否则包里的
    // manifest.yaml 能改 entrypoint/runtime/requirements —— 上传者就能借此
    // 越过任务配置（admin 派发载荷里的 entrypoint 才是权威值）。
    //
    // 注意断言方向：这里钉的是「解压发生时 manifest **已经**读完」。
    // 原先的断言方向恰好相反（钉住"manifest 在解压后才读"），名字写着
    // "cannot hijack" 却把有漏洞的次序锁成了期望值——属于"名字与断言背离"
    // 的假绿。修 product 的同时必须把断言翻正，否则修复会被这条测试判红。
    const { loadManifest } = require('../manifest');
    let manifestLoadedBeforeExtract = false;
    (loadManifest as jest.Mock).mockImplementationOnce(() => {
      manifestLoadedBeforeExtract = true;
      return {};
    });
    mockSafeExtractZip.mockImplementationOnce(() => {
      // 解压时 manifest 必须已经读完（workDir 此刻应当是空的）。
      expect(manifestLoadedBeforeExtract).toBe(true);
      return { entries: 1, bytes: 1 };
    });

    await capturePrepared(
      {
        runtime: 'python',
        entrypoint: 'main.py',
        codeSource: 'application_zip',
        applicationId: 'app-zip-order',
        packageUrl: 'http://admin-api:3105/api/uploads/app-zip-order/package.zip',
      },
      'exec-prec-order',
    );
    expect(mockSafeExtractZip).toHaveBeenCalled();
    expect(manifestLoadedBeforeExtract).toBe(true);
  });
});

// ===========================================================================
// 声明版本 → 解释器解析 + venv
// ===========================================================================

describe('declared runtimeVersion', () => {
  it('rejects a malformed version explicitly (never silently ignored)', async () => {
    installSpawnRecorder(uvResponder([]));
    await capturePrepared(
      { runtime: 'python', entrypoint: 'main.py', runtimeVersion: '3.7.9' },
      'exec-ver-bad',
    );
    const fail = failedCallback();
    expect(fail).toBeTruthy();
    expect(fail.errorMessage).toMatch(/无效的 runtimeVersion/);
  });

  it('rejects a command-injection-shaped version before any argv use', async () => {
    const calls = installSpawnRecorder(uvResponder([]));
    await capturePrepared(
      { runtime: 'python', entrypoint: 'main.py', runtimeVersion: '--index-url' },
      'exec-ver-inject',
    );
    const fail = failedCallback();
    expect(fail).toBeTruthy();
    expect(fail.errorMessage).toMatch(/无效的 runtimeVersion/);
    // 恶意值绝不能出现在任何 uv argv 里。
    for (const c of calls) {
      expect(c.args.join(' ')).not.toContain('--index-url');
    }
  });

  it('reports interpreter_unavailable for 3.7 (uv cannot download it)', async () => {
    // CONTRACT.md §0 实测：uv 只提供 3.8~3.14 的下载；3.7 只能离线预填。
    // 我们必须在**发起安装之前**就判定并给出可操作的指引。
    const calls = installSpawnRecorder(uvResponder([]));

    await capturePrepared(
      { runtime: 'python', entrypoint: 'main.py', runtimeVersion: '3.7' },
      'exec-ver-unavail',
    );

    const fail = failedCallback();
    expect(fail).toBeTruthy();
    expect(fail.failureReason).toBe('interpreter_unavailable');
    // AC-12a 模板：带请求版本、原因与池快照。
    expect(fail.errorMessage).toMatch(/解释器 3\.7 无法获取/);
    expect(fail.errorMessage).toMatch(/not_downloadable/);
    expect(fail.errorMessage).toMatch(/已缓存/);
    // P2-2 回归：必须含 CONTRACT.md:315 的「候选执行器: <appName>[已缓存: …]」
    // 段，与 python `_interpreter_failure_result` 逐段对齐——缺这一段时调度侧
    // 无法从消息里读出"该改派到哪台执行器"。反证：把模板尾部改回
    // `；已缓存: …`（无候选执行器段），本断言立即转红。
    expect(fail.errorMessage).toMatch(/；候选执行器: [^[\]]+\[已缓存: [^]]*\]/);
    // 关键：明知不可下载就不该白跑一次 install（省一次网络往返与 300s 预算）。
    expect(calls.some((c) => isUvCall(c) && c.args[1] === 'install')).toBe(false);
  });

  it('3.7 预填指引不得给出多补了 -none 的目录名 (CONTRACT.md §0.2)', async () => {
    // 实测坑：`cpython-3.7.9-linux-x86_64-gnu-none` 被 uv 判为非法请求 / 静默忽略。
    // 目录名全形是 `cpython-<完整版本>-<uv三元组>`，三元组之后没有东西。
    installSpawnRecorder(uvResponder([]));
    const err: any = await ensureVersion('3.7').then(() => null).catch((e: any) => e);
    expect(err).toBeTruthy();
    const detail: string = err.detail ?? err.message;
    // 不得出现 `-<triple>-none` 这种"三元组之后再补 -none"的形态。
    expect(detail).not.toMatch(/linux-[a-z0-9_]+-(gnu|musl)-none/);
    expect(detail).not.toMatch(/<platform>-none/);
    // 不得写死补丁号 `.9`（3.6/3.5 走同一分支）。
    expect(detail).not.toMatch(/cpython-3\.7\.9-/);
    // 必须显式警告不要补 -none，并给出 uv 的真实词汇。
    expect(detail).toMatch(/请勿在三元组之后再追加 "-none"/);
    expect(detail).toMatch(/linux-x86_64-gnu/);
  });

  it('reports interpreter_unavailable when the uv download itself fails', async () => {
    const calls = installSpawnRecorder((cmd, args) => {
      if (!path.basename(cmd).startsWith('uv')) return { code: 0 };
      if (args[0] === '--version') return { code: 0, stdout: 'uv 0.8.17\n' };
      if (args[0] === 'python' && args[1] === 'list') return { code: 0, stdout: '[]' };
      if (args[0] === 'python' && args[1] === 'install') {
        return {
          code: 2,
          stderr: 'error: Failed to download cpython-3.11.15-windows-x86_64-none (network unreachable)',
        };
      }
      return { code: 0 };
    });

    await capturePrepared(
      { runtime: 'python', entrypoint: 'main.py', runtimeVersion: '3.11' },
      'exec-ver-dlfail',
    );

    // 3.11 是可下载版本 → 确实尝试了 install，然后因下载失败而失败。
    expect(calls.some((c) => isUvCall(c) && c.args[1] === 'install')).toBe(true);
    const fail = failedCallback();
    expect(fail.failureReason).toBe('interpreter_unavailable');
    expect(fail.errorMessage).toMatch(/解释器 3\.11 无法获取/);

    // FR-12/AC-12a 对等：解释器类失败必须**同时**上报结构化快照，形状与
    // python 侧 `_interpreter_failure_result` 的 `result.interpreter` 一致。
    // 只发文本时 admin 侧无法机器判定"该派到哪台执行器"。
    // 反证：删掉 execute.ts 里 pushCallback 的 `result: err.snapshot` 分支，
    // 本例立即转红（fail.result 为 undefined）。
    expect(fail.result).toBeTruthy();
    const snap = (fail.result as any).interpreter;
    expect(snap).toBeTruthy();
    expect(snap.requested).toBe('3.11');
    expect(snap.resolved).toBeNull();
    expect(typeof snap.reason).toBe('string');
    expect(snap.reason.length).toBeGreaterThan(0);
    expect(typeof snap.detail).toBe('string');
    // pool 快照是"该下载还是该离线预填"的第一手信息，必须带上。
    expect(snap.pool).toBeTruthy();
    expect(Array.isArray(snap.pool.versions)).toBe(true);
    // 线上契约是 **snake_case `install_dir`**（python `_pool_summary` 同形，
    // admin-web `normalizePool` 只读这个键）。若这里发成本地的 camelCase
    // `installDir`，池目录一栏会永远渲染成 `-` —— 属于"看着有数据其实读不到"
    // 的静默失配，故用键集合钉死。
    expect(Object.keys(snap.pool).sort()).toEqual(['install_dir', 'versions']);
    expect(typeof snap.pool.install_dir).toBe('string');
  });

  it('passes an ABSOLUTE pool path to `uv venv --python` (D8: never a bare version)', async () => {
    const poolBin = addPoolInterpreter('3.12.13');
    const calls = installSpawnRecorder(uvResponder([{ version: '3.12.13', path: poolBin }]));

    await capturePrepared(
      { runtime: 'python', entrypoint: 'main.py', runtimeVersion: '3.12' },
      'exec-ver-abs',
    );

    const venvCall = calls.find(isUvVenvCall);
    expect(venvCall).toBeTruthy();
    const pyIdx = venvCall!.args.indexOf('--python');
    expect(pyIdx).toBeGreaterThanOrEqual(0);
    expect(path.isAbsolute(venvCall!.args[pyIdx + 1])).toBe(true);
    expect(venvCall!.args[pyIdx + 1]).toBe(poolBin);
    // 绝不能是裸版本号（那会触发 uv 的隐式下载语义，绕过 D13 的全局单下载队列）。
    expect(venvCall!.args[pyIdx + 1]).not.toBe('3.12');
    // AC-10a：`--no-project <dir>` 形态不变。
    expect(venvCall!.args).toContain('--no-project');
    // 池内已有 → 绝不该再去 install。
    expect(calls.some((c) => isUvCall(c) && c.args[1] === 'install')).toBe(false);
  });

  it('sets UV_PYTHON_DOWNLOADS=manual on uv children (D8 hardening)', async () => {
    const poolBin = addPoolInterpreter('3.12.13');
    const calls = installSpawnRecorder(uvResponder([{ version: '3.12.13', path: poolBin }]));

    await capturePrepared(
      { runtime: 'python', entrypoint: 'main.py', runtimeVersion: '3.12' },
      'exec-venv-env',
    );

    // `uv --version` 是**纯能力探测**（下载任何东西都不涉及），它走
    // `buildChildEnv()` 的最小环境是刻意的：探测阶段不该被解释器池的配置污染。
    // 因此 D8 的不变量只约束**会碰解释器/依赖的** uv 调用。
    const uvCalls = calls.filter(isUvCall).filter((c) => c.args[0] !== '--version');
    expect(uvCalls.length).toBeGreaterThan(0);
    for (const c of uvCalls) {
      // 关键：manual 让"venv 阶段绝不隐式下载"成为 uv 自身强制的不变量。
      expect(c.opts.env.UV_PYTHON_DOWNLOADS).toBe('manual');
      expect(c.opts.env.UV_PYTHON_INSTALL_DIR).toBe(POOL_DIR);
      // 执行器密钥绝不能流到 uv。
      expect(c.opts.env.EXECUTOR_SHARED_TOKEN).toBeUndefined();
      expect(c.opts.env.EXECUTION_SECRET).toBeUndefined();
      expect(c.opts.env.EXECUTION_CALLBACK_SECRET).toBeUndefined();
    }
    // 反向保证：确实覆盖到了建 venv（本用例无 requirements，故不会有 pip 阶段）。
    expect(uvCalls.some((c) => c.args[0] === 'venv')).toBe(true);
    expect(uvCalls.some((c) => c.args[0] === 'python' && c.args[1] === 'install')).toBe(false);
  });

  it('uses the venv interpreter as cmd when a venv is built', async () => {
    const poolBin = addPoolInterpreter('3.12.13');
    const venvDir = path.resolve(WORK_DIR, '.venvs', 'taskV-3.12');
    const venvPy = venvPythonBin(venvDir);

    const calls = installSpawnRecorder(uvResponder([{ version: '3.12.13', path: poolBin }]));

    const { prepared } = await capturePrepared(
      {
        id: 'taskV',
        runtime: 'python',
        entrypoint: 'main.py',
        runtimeVersion: '3.12',
        requirements: ['requests'],
      },
      'exec-venv-cmd',
    );

    expect(prepared.error).toBeUndefined();
    // 建在带版本签名的目录里（D6/AC-16a），并以池内**绝对路径**为 --python。
    const venvCall = calls.find(isUvVenvCall)!;
    expect(venvCall.args[venvCall.args.indexOf('--python') + 1]).toBe(poolBin);
    expect(venvCall.args[venvCall.args.length - 1]).toBe(venvDir);
    // 依赖装进该 venv。
    const pipCall = calls.find(isUvPipCall)!;
    expect(pipCall.args[pipCall.args.indexOf('--python') + 1]).toBe(venvPy);
    expect(pipCall.args[pipCall.args.length - 1]).toBe('requests');
    // cmd 用的是 venv 内解释器。
    expect(prepared.task.cmd).toBe(venvPy);
    expect(prepared.task.args).toEqual(['main.py']);
  });

  it('passes --index-url when a private PyPI registry is configured', async () => {
    setConfig({ pypiRegistryUrl: 'https://pypi.internal/simple' });
    const home = poolHome('3.12.13');
    addPoolInterpreter('3.12.13');
    const venvDir = path.resolve(WORK_DIR, '.venvs', 'taskR');
    const venvPy = addHealthyVenv(venvDir, home, '3.12.13');

    const calls = installSpawnRecorder(uvResponder([]));

    const { prepared } = await capturePrepared(
      { id: 'taskR', runtime: 'python', entrypoint: 'main.py', requirements: ['requests'] },
      'exec-registry',
    );

    expect(prepared.error).toBeUndefined();
    const pipCall = calls.find(isUvPipCall);
    expect(pipCall).toBeTruthy();
    const idx = pipCall!.args.indexOf('--index-url');
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(pipCall!.args[idx + 1]).toBe('https://pypi.internal/simple');
    // 依赖装进既有 venv，用绝对解释器路径。
    expect(pipCall!.args[pipCall!.args.indexOf('--python') + 1]).toBe(venvPy);
    // 健康的 venv 不该被重建。
    expect(calls.some(isUvVenvCall)).toBe(false);
  });

  // DEEP-AUDIT B·2.2：可选附加索引——设置时以 --extra-index-url 追加（与
  // --index-url 并存），不设则 argv 与之前逐字节一致。
  it('appends --extra-index-url when PYPI_EXTRA_INDEX_URL is configured', async () => {
    setConfig({ pypiRegistryUrl: 'https://pypi.internal/simple', pypiExtraIndexUrl: 'https://pypi.org/simple' });
    const home = poolHome('3.12.13');
    addPoolInterpreter('3.12.13');
    const venvDir = path.resolve(WORK_DIR, '.venvs', 'taskR2');
    addHealthyVenv(venvDir, home, '3.12.13');

    const calls = installSpawnRecorder(uvResponder([]));
    const { prepared } = await capturePrepared(
      { id: 'taskR2', runtime: 'python', entrypoint: 'main.py', requirements: ['requests'] },
      'exec-extra-registry',
    );

    expect(prepared.error).toBeUndefined();
    const pipCall = calls.find(isUvPipCall);
    expect(pipCall).toBeTruthy();
    const idx = pipCall!.args.indexOf('--index-url');
    const extraIdx = pipCall!.args.indexOf('--extra-index-url');
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(pipCall!.args[idx + 1]).toBe('https://pypi.internal/simple');
    expect(extraIdx).toBeGreaterThan(idx);
    expect(pipCall!.args[extraIdx + 1]).toBe('https://pypi.org/simple');
    setConfig({ pypiRegistryUrl: '', pypiExtraIndexUrl: '' });
  });

  it('no-version + requirements → `uv venv --no-project` (argv unchanged, AC-10a)', async () => {    const venvDir = path.resolve(WORK_DIR, '.venvs', 'taskNV');
    const calls = installSpawnRecorder(uvResponder([]));

    await capturePrepared(
      { id: 'taskNV', runtime: 'python', entrypoint: 'main.py', requirements: ['requests'] },
      'exec-nv',
    );

    const venvCall = calls.find(isUvVenvCall);
    expect(venvCall).toBeTruthy();
    // 无版本分支：argv 里**不得**出现 --python（AC-10a 逐字节不变）。
    expect(venvCall!.args).toEqual(['venv', '--no-project', venvDir]);
  });

  it('rebuilds a venv whose backing pool interpreter disappeared', async () => {
    // python 侧实测确认的坑：venv 里的 python 只是 shim，真解释器在池里。
    // 池被回收后 venvDir.exists() 仍为真，旧逻辑会"复用"一个死 venv。
    const venvDir = path.resolve(WORK_DIR, '.venvs', 'taskDead');
    const goneHome = poolHome('3.9.25'); // 故意不登记 → 池内解释器已消失
    addHealthyVenv(venvDir, goneHome, '3.9.25');

    const calls = installSpawnRecorder(uvResponder([]));

    await capturePrepared(
      { id: 'taskDead', runtime: 'python', entrypoint: 'main.py', requirements: ['requests'] },
      'exec-dead-venv',
    );

    // 必须删除并重建，而不是带着死 venv 往下跑。
    const rmCalls = (mockFs.rmSync as jest.Mock).mock.calls.map((c) => String(c[0]));
    expect(rmCalls).toContain(venvDir);
    expect(calls.some(isUvVenvCall)).toBe(true);
  });

  it('reuses a healthy cached venv without rebuilding it (AC-16b)', async () => {
    const home = poolHome('3.12.13');
    addPoolInterpreter('3.12.13');
    const venvDir = path.resolve(WORK_DIR, '.venvs', 'taskHealthy-3.12');
    const venvPy = addHealthyVenv(venvDir, home, '3.12.13');

    const calls = installSpawnRecorder(uvResponder([]));

    const { prepared } = await capturePrepared(
      {
        id: 'taskHealthy',
        runtime: 'python',
        entrypoint: 'main.py',
        runtimeVersion: '3.12',
        requirements: [],
      },
      'exec-healthy-venv',
    );

    // 复用命中：既没有 venv 重建，也没有 pip 安装，且不碰解释器池。
    expect(calls.filter(isUvCall)).toEqual([]);
    expect(prepared.task.cmd).toBe(venvPy);
  });

  it('命中缓存时续期 venv 目录 mtime（否则 7 天 TTL 会把它当过期删掉）', async () => {
    // 背景（2026-10-31）：`.venvs/<name>` 的回收只看目录 mtime（file-logger
    // 的分片 TTL 清扫，默认 LOG_RETENTION_DAYS=7 天）。而两个写面在"纯复用"
    // 时都不刷新它——实测 `uv venv` 命中已存在环境只打 hint 后退出、不改
    // mtime；`uv pip install` 会刷新但只有 requirements 非空才跑。于是
    // "只声明版本、无依赖"的任务每 7 天必被删一次并重建（若解释器池同期被
    // LRU 回收还要重下 250MB）。修复＝命中即 utimesSync 续期，与 pkg-cache
    // 的 LRU 续期同款。
    const home = poolHome('3.12.13');
    addPoolInterpreter('3.12.13');
    const venvDir = path.resolve(WORK_DIR, '.venvs', 'taskTouch-3.12');
    addHealthyVenv(venvDir, home, '3.12.13');

    (mockFs.utimesSync as jest.Mock).mockClear();
    installSpawnRecorder(uvResponder([]));

    await capturePrepared(
      {
        id: 'taskTouch',
        runtime: 'python',
        entrypoint: 'main.py',
        runtimeVersion: '3.12',
        requirements: [],
      },
      'exec-touch-venv',
    );

    const touched = (mockFs.utimesSync as jest.Mock).mock.calls.map(([p]) => String(p));
    expect(touched).toContain(venvDir);
  });

  it('重建（不复用）时不额外续期——新目录的 mtime 天然是现在', async () => {
    // 负向对照：续期只属于命中路径。重建分支若也调 utimes，会掩盖"重建了"
    // 这个事实（排障时无法从 mtime 区分）。
    const home = poolHome('3.9.25');
    addPoolInterpreter('3.9.25');
    const venvDir = path.resolve(WORK_DIR, '.venvs', 'taskNoTouch-3.12');
    addHealthyVenv(venvDir, home, '3.9.25'); // 版本不符 → 必然重建
    const poolBin312 = addPoolInterpreter('3.12.13');

    (mockFs.utimesSync as jest.Mock).mockClear();
    installSpawnRecorder(
      uvResponder([
        { version: '3.9.25', path: poolHome('3.9.25') },
        { version: '3.12.13', path: poolBin312 },
      ]),
    );

    await capturePrepared(
      {
        id: 'taskNoTouch',
        runtime: 'python',
        entrypoint: 'main.py',
        runtimeVersion: '3.12',
        requirements: [],
      },
      'exec-notouch-venv',
    );

    const touched = (mockFs.utimesSync as jest.Mock).mock.calls.map(([p]) => String(p));
    expect(touched).not.toContain(venvDir);
  });

  it('rebuilds when the cached venv was built for a different version (AC-15b)', async () => {
    // 目录键撞车（或人为改了声明版本）时，复用会让任务悄悄跑在错误版本上。
    const home = poolHome('3.9.25');
    addPoolInterpreter('3.9.25');
    const venvDir = path.resolve(WORK_DIR, '.venvs', 'taskMismatch-3.12');
    addHealthyVenv(venvDir, home, '3.9.25'); // 里面其实是 3.9

    const poolBin312 = addPoolInterpreter('3.12.13');
    const calls = installSpawnRecorder(
      uvResponder([
        { version: '3.9.25', path: poolHome('3.9.25') },
        { version: '3.12.13', path: poolBin312 },
      ]),
    );

    await capturePrepared(
      {
        id: 'taskMismatch',
        runtime: 'python',
        entrypoint: 'main.py',
        runtimeVersion: '3.12',
      },
      'exec-mismatch-venv',
    );

    const rmCalls = (mockFs.rmSync as jest.Mock).mock.calls.map((c) => String(c[0]));
    expect(rmCalls).toContain(venvDir);
    const venvCall = calls.find(isUvVenvCall)!;
    // 必须用 3.12 的池内路径重建，而不是沿用 3.9 的环境。
    expect(venvCall.args[venvCall.args.indexOf('--python') + 1]).toBe(poolBin312);
  });

  it('glue + declared version runs with the declared interpreter (AC-11a)', async () => {
    const poolBin = addPoolInterpreter('3.11.15');
    const calls = installSpawnRecorder(uvResponder([{ version: '3.11.15', path: poolBin }]));

    const { prepared } = await capturePrepared(
      {
        runtime: 'python',
        glueSource: 'print(1)',
        glueLanguage: 'python',
        runtimeVersion: '3.11',
      },
      'exec-glue-ver',
    );

    // glue 渠道不建 venv、不装依赖，但要用声明的解释器。
    expect(prepared.task.cmd).toBe(poolBin);
    expect(prepared.task.args).toEqual(['glue_script.py']);
    expect(calls.some(isUvVenvCall)).toBe(false);
    expect(calls.some(isUvPipCall)).toBe(false);
  });

  it('does not build a venv for glue even with requirements', async () => {
    const calls = installSpawnRecorder(uvResponder([]));
    await capturePrepared(
      { runtime: 'python', glueSource: 'print(1)', glueLanguage: 'python', requirements: ['requests'] },
      'exec-glue-nodeps',
    );
    expect(calls.some(isUvVenvCall)).toBe(false);
    expect(calls.some(isUvPipCall)).toBe(false);
  });

  it('runtimeVersion on a node task is ignored (NG-02 scope boundary)', async () => {
    const calls = installSpawnRecorder(uvResponder([]));
    const { prepared } = await capturePrepared(
      { runtime: 'node', entrypoint: 'index.js', runtimeVersion: '3.11' },
      'exec-node-ver',
    );
    expect(prepared.task.cmd).toBe(process.platform === 'win32' ? 'node.exe' : 'node');
    expect(calls.filter(isUvCall)).toEqual([]);
  });
});

// ===========================================================================
// 活跃 venv 的 TTL 保护（三处同源纪律）
// ===========================================================================

describe('active venv protection for the TTL sweep', () => {
  it('exposes the versioned venv dir name while an execution is live', async () => {
    const poolBin = addPoolInterpreter('3.12.13');

    // 让 worker 持有执行不完成，使 entry 留在 liveExecutions 里。
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_t: string, _e: string, _task: any, _p: any, _oc?: () => void, runPrepared?: any) => {
        if (runPrepared) await runPrepared(() => undefined);
        await held;
      },
    );
    installSpawnRecorder(uvResponder([{ version: '3.12.13', path: poolBin }]));

    await request(app).post('/api/execute').send({
      executionId: 'exec-live-venv',
      task: { id: 'taskLive', runtime: 'python', entrypoint: 'main.py', runtimeVersion: '3.12' },
    });
    await flushAsync();

    // 版本签名必须体现在保护集里：裸 taskId `taskLive` 保护不到
    // `taskLive-3.12` 这个目录（这正是"三处同源"要防的漏保护）。
    expect(listActiveVenvDirNames()).toContain('taskLive-3.12');

    release();
    await flushAsync();
  });

  it('does not report a venv dir for executions that never built one', async () => {
    installSpawnRecorder(uvResponder([]));
    const { prepared } = await capturePrepared(
      { id: 'taskPlain', runtime: 'python', entrypoint: 'main.py' },
      'exec-no-venv',
    );
    expect(prepared.task.cmd).toBe(process.platform === 'win32' ? 'python.exe' : 'python3');
    // 无 venv 的执行不产生保护项（否则保护集会无意义地膨胀）。
    expect(listActiveVenvDirNames()).not.toContain('taskPlain');
  });
});

// ---------------------------------------------------------------------------
// DEEP-AUDIT B·2.2：索引提示（与 python 执行器 _pypi_index_hint 同口径）
// ---------------------------------------------------------------------------

describe('pypiIndexHint (B·2.2 failure diagnostics)', () => {
  it('returns an empty hint when no index is configured (default PyPI)', () => {
    expect(pypiIndexHint('')).toBe('');
    expect(pypiIndexHint('', '')).toBe('');
  });

  it('explains the replace-index/no-upstream semantics for a private-only registry', () => {
    const hint = pypiIndexHint('https://pypi.internal/simple');
    expect(hint).toContain('index-url=https://pypi.internal/simple');
    expect(hint).toContain('PYPI_EXTRA_INDEX_URL');
  });

  it('lists both indexes when an extra index is configured', () => {
    const hint = pypiIndexHint('https://pypi.internal/simple', 'https://pypi.org/simple');
    expect(hint).toContain('index-url=https://pypi.internal/simple');
    expect(hint).toContain('extra-index-url=https://pypi.org/simple');
    expect(hint).not.toContain('无上游');
  });
});

// ===========================================================================
// 桌面自包含改造（生产故障）：cmd 来自工具链的实跑结论
//
// 这一组钉住的是**架构级**缺陷本身：能力上报（runtime-detection.ts）与任务执行
// （本文件被测的 execute.ts）原先是两套代码、两个真值源——上报说"这台机器有
// node"（因为本进程跑在 Node 里，属"自证"），执行却硬编码裸 `node.exe`。桌面
// 客户端用 Electron 二进制 + `ELECTRON_RUN_AS_NODE=1` 启动 executor-node，
// `process.execPath` 是 Electron 而非系统 node，打包里也没有 node.exe，于是
// **没装 Node.js 的机器**上报有 node、任务却在 spawn 时 ENOENT，且中台只信
// capabilities 会持续派单。每一条断言都对应一个已被生产/源码实证的失败形态。
// ===========================================================================

describe('桌面自包含改造 — cmd 来自 toolchain（单一真值源）', () => {
  /** 覆盖 beforeEach 的"常规宿主机"种子，精确控制本机有什么。 */
  function seedTools(partial: Parameters<typeof buildToolchainForTest>[0]): void {
    seedToolchainForTest(buildToolchainForTest(partial));
  }

  it('Electron 复用时用 execPath 作 cmd，并注入 ELECTRON_RUN_AS_NODE=1（核心回归）', async () => {
    // 桌面 + 宿主无 node 的形态：path 是 Electron 可执行文件。
    seedTools({
      node: {
        source: 'self',
        path: '/opt/electron',
        verified: true,
        requiresElectronRunAsNode: true,
        version: 'v24.19.0',
      },
    });
    installSpawnRecorder(uvResponder([]));

    const { prepared } = await capturePrepared(
      { runtime: 'node', entrypoint: 'index.js' },
      'exec-tc-self',
    );

    expect(prepared.error).toBeUndefined();
    expect(prepared.task.cmd).toBe('/opt/electron');
    // 去掉这个 env，Electron 会以 GUI 模式启动并尝试开窗口——任务无声挂死、
    // 没有任何错误输出，比 ENOENT 更难归因。
    expect(prepared.task.env['ELECTRON_RUN_AS_NODE']).toBe('1');
  });

  it('宿主 node 绝不携带 ELECTRON_RUN_AS_NODE（无泄漏）', async () => {
    seedTools({ node: { source: 'host', path: 'node', verified: true, version: 'v24.19.0' } });
    installSpawnRecorder(uvResponder([]));

    const { prepared } = await capturePrepared(
      { runtime: 'node', entrypoint: 'index.js' },
      'exec-tc-host-flag',
    );

    // 把该开关泄漏给宿主 node 是"看起来能跑、实则语义被污染"的一类隐患：
    // 任何子进程（含任务再派生）都可能继承它。
    expect(prepared.task.env['ELECTRON_RUN_AS_NODE']).toBeUndefined();
  });

  it('宿主 node 可用时 cmd 逐字节不变（存量部署零行为变化）', async () => {
    seedTools({ node: { source: 'host', path: 'node', verified: true, version: 'v24.19.0' } });
    installSpawnRecorder(uvResponder([]));

    const { prepared } = await capturePrepared(
      { runtime: 'node', entrypoint: 'index.js' },
      'exec-tc-host-node',
    );

    expect(prepared.task.cmd).toBe('node');
    expect(prepared.task.args).toEqual(['index.js']);
  });

  it('无可用 node → 明确失败且归类为 runtime_missing（绝不静默回落裸命令名）', async () => {
    seedTools({
      node: {
        source: 'none',
        path: null,
        verified: false,
        detail: 'no usable node on PATH and this process is not an Electron host',
      },
    });
    installSpawnRecorder(uvResponder([]));

    const { prepared } = await capturePrepared(
      { runtime: 'node', entrypoint: 'index.js' },
      'exec-tc-no-node',
    );

    // 静默回落正是本缺陷的形态：失败被推迟到 spawn，归因信息只剩 ENOENT。
    expect(prepared.error).toBeDefined();
    const message = prepared.error.message as string;
    expect(message).toContain('node');
    // 断言**显式结构化归因**：错误对象必须携带已知产品错误码，callback 据此
    // 上报 runtime_missing，运维按此筛"该装运行时的机器"时才不会漏掉这台。
    expect(
      prepareFailureReason(message, (prepared.error as any).executorFailureReason),
    ).toBe('runtime_missing');
    const fail = failedCallback();
    expect(fail?.errorMessage).toBe(message);
    expect(fail?.failureReason).toBe('runtime_missing');
  });

  it('宿主 python 不可用（Store 占位 stub 形态）→ 先尝试默认版本兜底，失败后归类 interpreter_unavailable 且保留 Store 诊断', async () => {
    // Windows 上裸 `python.exe` 常是 Microsoft Store App Execution Alias stub：
    // 文件真实存在、spawn 能命中，实跑必失败（exit 9009）并打印一句与平台无关
    // 的英文。原实现把它当兜底解释器，用户只能看到"任务失败 + 一句莫名其妙的
    // 英文"。toolchain 的实跑验真会把它判为 none。
    //
    // 本次修复后此处**不再立刻抛错**，而是先经 uv 取默认版本 3.12（owner 口径：
    // 带了 uv 且未声明版本就按 3.12 装）。本用例模拟的是"uv 装不出来"（uv 应答
    // 成功但池内始终没有 3.12 → 后置校验判定 corrupt），于是最终失败必须归类为
    // interpreter_unavailable（调度侧据此改派/预填），且**上一轮事故修复留下的
    // Store stub 指引不能丢**——两类归因都在同一条消息里。
    seedTools({
      python: {
        source: 'none',
        path: null,
        verified: false,
        detail: 'no usable python on PATH — Microsoft Store stub may shadow the real interpreter',
      },
    });
    installSpawnRecorder(uvResponder([]));

    const { prepared } = await capturePrepared(
      { runtime: 'python', entrypoint: 'main.py' },
      'exec-tc-no-python',
    );

    expect(prepared.error).toBeDefined();
    const message = prepared.error.message as string;
    // 必须把根因直接写在用户可见的失败信息里，而不是留一句 ENOENT/9009。
    expect(message).toMatch(/Microsoft Store/i);
    expect(message).toMatch(/stub/i);
    expect(message).toMatch(/请从 python\.org 安装 Python 3\.8\+/i);
    // 兜底确实针对的是默认版本 3.12，而非某个瞎猜的版本。
    expect(message).toMatch(/解释器 3\.12 无法获取/);
    expect(
      prepareFailureReason(message, (prepared.error as any).executorFailureReason),
    ).toBe('interpreter_unavailable');
    expect(failedCallback()?.failureReason).toBe('interpreter_unavailable');
    // 结构化池快照（FR-12/AC-12a）：admin 据此判断"该下载还是该离线预填"。
    expect((failedCallback()?.result as any)?.interpreter?.requested).toBe('3.12');
  });

  // =========================================================================
  // 桌面端 no-version 默认版本兜底（本次修复的**核心回归**）
  //
  // 事故：全新 Windows 机器 + 自带 uv 的桌面客户端（包内**没有** Python），
  // 管理员部署一个默认（无 runtimeVersion）python 应用 → 上报面说"我有 python
  // 能力"，执行面却要求宿主解释器 → 每一个默认 python 任务必然失败，用户看到
  // Microsoft Store 的 "Python was not found"。
  //
  // 修复口径（owner）：带了 uv、任务/应用未声明版本 → 默认按 3.12 经解释器池
  // 获取并直接执行。下面第一例就是"干净机器现在能跑默认 python 任务"的证明。
  // =========================================================================

  it('无宿主 python + 有 uv → 经 uv 取默认版本 3.12，cmd 为池内绝对路径（核心回归）', async () => {
    seedTools({
      python: {
        source: 'none',
        path: null,
        verified: false,
        detail: 'no usable python on PATH',
      },
    });
    // 让 uv 侧"看起来可用"，但真正的解释器获取由 mock 的 ensureVersion 决定：
    // 本用例要钉的是**决策**（用哪个版本、用哪个路径当 cmd），而不是 uv 的
    // 下载实现（那已由 interpreters.spec.ts 全量覆盖）。
    installSpawnRecorder(uvResponder([]));
    const poolBin = path.join(POOL_DIR, 'cpython-3.12.13-x-none', 'bin', 'python3');
    const spy = jest
      .spyOn(interpretersModule, 'ensureVersion')
      .mockResolvedValue(poolBin);

    try {
      const { res, prepared } = await capturePrepared(
        { runtime: 'python', entrypoint: 'main.py' },
        'exec-default-version',
      );

      expect(res.status).toBe(200);
      expect(prepared.error).toBeUndefined();
      // 1) 默认版本必须是 **3.12**（与 admin 的 LEGACY_DEFAULT_INTERPRETERS 耦合）。
      //    去掉 execute.ts 的默认版本兜底，本用例立即转红（prepared.error 会是
      //    "runtime python not available"）。
      expect(spy).toHaveBeenCalledWith('3.12', expect.objectContaining({ signal: expect.anything() }));
      // 2) console 必须拿到池内**绝对路径**（绝不回落到裸 python3/python.exe）。
      expect(prepared.task.cmd).toBe(poolBin);
      expect(prepared.task.cmd).not.toBe('python3');
      expect(prepared.task.args).toEqual(['main.py']);
      // 3) PYTHONUTF8/PYTHONIOENCODING 处理不受本次改动影响（I18N-01 不可回归）。
      expect(prepared.task.env['PYTHONUTF8']).toBe('1');
      expect(prepared.task.env['PYTHONIOENCODING']).toBe('utf-8');
    } finally {
      spy.mockRestore();
    }
  });

  it('宿主 python 可用时默认版本兜底**绝不介入**（红线：宿主优先、零行为变化）', async () => {
    // 这是"是否破坏存量部署"的判定用例：宿主解释器存在时，不但 cmd 必须是
    // 逐字节不变的 `python3`/`python.exe`，而且**一次都不该**去问解释器池。
    const spy = jest.spyOn(interpretersModule, 'ensureVersion');
    try {
      const calls = installSpawnRecorder(uvResponder([]));
      const { prepared } = await capturePrepared(
        { runtime: 'python', entrypoint: 'main.py' },
        'exec-host-priority',
      );

      expect(prepared.error).toBeUndefined();
      expect(prepared.task.cmd).toBe(process.platform === 'win32' ? 'python.exe' : 'python3');
      // 红线意图：无版本无依赖不建 venv、不碰 uv、不查池。
      expect(spy).not.toHaveBeenCalled();
      expect(calls.filter(isUvCall)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it('声明版本 3.11 的任务走声明版本，绝不落到默认 3.12', async () => {
    // 兜底只服务"未声明版本"的任务；一旦声明了就按声明的版本解析——否则
    // "声明了版本"会变成一句空话（AC-15b），而且会静默改变任务运行的解释器。
    const poolBin = addPoolInterpreter('3.11.15');
    installSpawnRecorder(uvResponder([{ version: '3.11.15', path: poolBin }]));
    const spy = jest.spyOn(interpretersModule, 'ensureVersion');

    try {
      await capturePrepared(
        { id: 'taskDeclared', runtime: 'python', entrypoint: 'main.py', runtimeVersion: '3.11' },
        'exec-declared-not-default',
      );

      expect(spy).toHaveBeenCalledWith('3.11', expect.objectContaining({ signal: expect.anything() }));
      // 默认版本绝不能被顺手解析一次（那会既浪费一次可能的下载，也让"用了哪个
      // 版本"变得不可判定）。
      for (const call of spy.mock.calls) {
        expect(call[0]).not.toBe(DEFAULT_PYTHON_VERSION);
      }
    } finally {
      spy.mockRestore();
    }
  });

  it('无宿主 python + uv 不可用 → 明确失败并归类 interpreter_unavailable（分类而非只断言抛错）', async () => {
    seedTools({
      python: { source: 'none', path: null, verified: false, detail: 'no usable python on PATH' },
    });
    // uv 彻底不可用（UV_BIN 空 + PATH 探测失败）→ 兜底也无法兑现。
    setConfig({ uvBin: '' });
    installSpawnRecorder(() => ({ code: null, stderr: 'spawn uv ENOENT' }));

    const { prepared } = await capturePrepared(
      { runtime: 'python', entrypoint: 'main.py' },
      'exec-default-uv-missing',
    );

    expect(prepared.error).toBeDefined();
    const message = prepared.error.message as string;
    // 必须指向**默认版本**取不到，而不是含糊的 unknown/ENOENT。
    expect(message).toMatch(/解释器 3\.12 无法获取/);
    expect(
      prepareFailureReason(message, (prepared.error as any).executorFailureReason),
    ).toBe('interpreter_unavailable');
    const fail = failedCallback();
    expect(fail?.failureReason).toBe('interpreter_unavailable');
    expect((fail?.result as any)?.interpreter?.requested).toBe('3.12');
    expect((fail?.result as any)?.interpreter?.resolved).toBeNull();
  });

  it('实跑验真过的宿主 python 被用作无版本任务的 cmd', async () => {
    seedTools({ python: { source: 'host', path: 'python3', verified: true, version: 'Python 3.12.4' } });
    installSpawnRecorder(uvResponder([]));

    const { prepared } = await capturePrepared(
      { runtime: 'python', entrypoint: 'main.py' },
      'exec-tc-host-python',
    );

    expect(prepared.error).toBeUndefined();
    expect(prepared.task.cmd).toBe('python3');
    // 红线意图不变：无版本无依赖不建 venv、不碰 uv。
    expect(prepared.task.args).toEqual(['main.py']);
  });
});
