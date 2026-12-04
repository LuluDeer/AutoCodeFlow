/**
 * `execute-interpreter.ts`（R8 · task-35 切片 1）的**搬迁前补齐**用例。
 *
 * 背景：这 12 个符号原本住在 `routes/execute.ts` 里。其中 11 个已有测试覆盖
 * （`execute.python-multiversion.spec.ts` 的 mergeRequirements / parsePackageRequirements
 * / venvDirName / venvPythonBin / pypiIndexHint 纯函数组，`execute.spec.ts` 的
 * clampCallbackResult 组，以及 python-multiversion 里经完整 /api/execute 链路驱动
 * 的 ensurePythonVenv / ensureInterpreter 行为组）。唯独 `readPackageRequirements`
 * —— 包内 requirements.txt 的**读取侧** —— 此前**零覆盖**：它的纯函数解析器
 * （parsePackageRequirements）被固化过，但「去哪个文件读、读多大、读不出来怎么办」
 * 这三条判据没有任何用例。
 *
 * 搬迁纪律要求「先补最小用例，再搬」。本文件就是那条用例：它只钉 `readPackageRequirements`
 * 自身的判据，不重复 python-multiversion 已覆盖的整链路行为（那部分继续由该文件守）。
 *
 * 反证（本轮实测）：把 1MB 上限判据从 `>` 改成 `>=`、或把大小写不敏感改成
 * `=== 'requirements.txt'`，本文件的用例立刻转红。
 */
import * as fs from 'fs';
import * as path from 'path';

jest.mock('fs');
jest.mock('child_process');
jest.mock('../logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
// uv/venv 子进程替身化：本文件只钉「闸在拼 argv 之前」与「正常依赖照装」，
// 不关心 runCommand 自己怎么 spawn（那由 run-command.spec.ts 覆盖）。
jest.mock('../run-command', () => ({
  ...jest.requireActual('../run-command'),
  runCommand: jest.fn(),
}));
jest.mock('../config', () => ({
  config: {
    workDir: '/tmp/test-workdir',
    appName: 'test-executor',
    pypiRegistryUrl: '',
    pypiExtraIndexUrl: '',
    uvPythonInstallDir: '/tmp/interpreters',
    uvBin: '/usr/local/bin/uv',
  },
}));

import { readPackageRequirements, ensurePythonVenv } from './execute-interpreter';

const mockFs = fs as jest.Mocked<typeof fs>;

const WORK_DIR = '/tmp/test-workdir';

// 状态化假 fs：本文件只关心「顶层有没有 requirements.txt、它是文件还是目录、
// 多大、内容是什么」，以及「扫描本身会不会抛」。用整表 mockReturnValue 表达
// 不了「同名目录不是文件」这种区分，故做最小状态机。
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

/** 在假 fs 里登记一个顶层文件（内容进 fsContents，目录项进 fsListings）。 */
function addTopLevelFile(dir: string, name: string, content: string): string {
  const full = path.join(dir, name);
  fsFiles.add(full);
  fsContents.set(full, content);
  fsListings.set(dir, [...(fsListings.get(dir) ?? []), name]);
  return full;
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
      size: fsContents.get(s)?.length ?? 0,
    };
  });
  (mockFs.readFileSync as jest.Mock).mockImplementation(
    (p: any) => fsContents.get(String(p)) ?? '',
  );
  (mockFs.readdirSync as jest.Mock).mockImplementation(
    (p: any) => fsListings.get(String(p)) ?? [],
  );
  // SEC-04 路径闸门用 lstat/realpath 判符号链接逃逸；不桩掉的话
  // assertSafeVenvDirForRemoval 会以"无法解析真实路径"fail-closed。
  (mockFs.lstatSync as jest.Mock).mockReturnValue({
    isSymbolicLink: () => false,
    isDirectory: () => true,
    isFile: () => false,
  });
  (mockFs.realpathSync as unknown as jest.Mock).mockImplementation((p: string) => p);
  (mockFs.rmSync as jest.Mock).mockImplementation(() => undefined);
  (mockFs.utimesSync as jest.Mock).mockImplementation(() => undefined);
}

beforeEach(() => {
  jest.clearAllMocks();
  resetFakeFs();
  installFakeFs();
});

describe('readPackageRequirements (D4/AC-04a/b/c)', () => {
  it('reads a top-level requirements.txt and parses it', () => {
    const dir = path.join(WORK_DIR, 'pkg-req-basic');
    fsDirs.add(dir);
    addTopLevelFile(dir, 'requirements.txt', '# deps\nrequests==2.31.0\nflask>=2\n');
    expect(readPackageRequirements(dir)).toEqual(['requests==2.31.0', 'flask>=2']);
  });

  it('scans case-insensitively (Requirements.txt is legal on Windows, not on Linux)', () => {
    const dir = path.join(WORK_DIR, 'pkg-req-case');
    fsDirs.add(dir);
    addTopLevelFile(dir, 'Requirements.TXT', 'requests\n');
    expect(readPackageRequirements(dir)).toEqual(['requests']);
  });

  it('returns [] when the package declares no requirements.txt', () => {
    const dir = path.join(WORK_DIR, 'pkg-req-none');
    fsDirs.add(dir);
    fsListings.set(dir, ['index.py', 'README.md']);
    expect(readPackageRequirements(dir)).toEqual([]);
    const { logger } = require('../logger');
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('ignores (never truncates) a requirements.txt above the 1MB cap', () => {
    const dir = path.join(WORK_DIR, 'pkg-req-huge');
    fsDirs.add(dir);
    // 超限判据按 statSync().size；假 fs 的 size 就是内容长度。
    addTopLevelFile(dir, 'requirements.txt', 'a'.repeat(1024 * 1024 + 1));
    expect(readPackageRequirements(dir)).toEqual([]);
    const { logger } = require('../logger');
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('exceeds'));
  });

  it('accepts a requirements.txt exactly at the cap (boundary is strictly greater)', () => {
    const dir = path.join(WORK_DIR, 'pkg-req-at-cap');
    fsDirs.add(dir);
    addTopLevelFile(dir, 'requirements.txt', `requests${' '.repeat(1024 * 1024 - 'requests'.length)}`);
    expect(readPackageRequirements(dir)).toEqual(['requests']);
  });

  it('degrades to [] (with a warning) when the work dir cannot be scanned', () => {
    (mockFs.readdirSync as jest.Mock).mockImplementation(() => {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    });
    expect(readPackageRequirements(path.join(WORK_DIR, 'pkg-req-denied'))).toEqual([]);
    const { logger } = require('../logger');
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Cannot scan'));
  });

  it('skips a same-named directory instead of treating it as the file', () => {
    const dir = path.join(WORK_DIR, 'pkg-req-dir');
    const decoy = path.join(dir, 'requirements.txt');
    fsDirs.add(dir);
    fsDirs.add(decoy); // 目录，不是文件
    fsListings.set(dir, ['requirements.txt']);
    expect(readPackageRequirements(dir)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// ensurePythonVenv：依赖安装前的「不可信来源」注入闸
// ---------------------------------------------------------------------------

/**
 * 反证驱动（本轮拆分时发现）：`ensurePythonVenv` 里对 requirements 的
 * leading-'-' 判据此前**零覆盖**——把该判据整行删掉，全套测试仍然全绿。
 *
 * 为什么它不能省：`/execute` 入口只校验**任务声明**的 requirements，而真正
 * 送进 `uv pip install` argv 的是「任务 ∪ 包内 requirements.txt ∪
 * manifest.yaml」的合并结果，后两者来自上传的 zip 包 —— 即不可信数据。
 * uv 收到的是 argv 不是 shell，leading-'-' 是唯一注入向量：少了这道闸，
 * 包内一行 `--index-url pypi.evil.com` 就能劫持索引。
 *
 * 这里直接调 `ensurePythonVenv`（拆分后已导出），替身化 runCommand，断言
 * **uv pip install 一次都没被调用** ——"拦在 argv 拼装之前"才是这道闸的意义。
 */
describe('ensurePythonVenv — 依赖安装前的注入闸', () => {
  const VENVS_ROOT = '/tmp/test-workdir/.venvs';
  const HOME_DIR = '/tmp/interpreters/cpython-3.12.13-x-none';
  const VENV_DIR = path.join(VENVS_ROOT, 'taskInj-3.12');
  const VENV_PY = path.join(VENV_DIR, 'bin', 'python3');

  function seedHealthyVenv(): void {
    fsFiles.add(VENV_PY);
    fsDirs.add(VENV_DIR);
    fsDirs.add(HOME_DIR);
    fsContents.set(
      path.join(VENV_DIR, 'pyvenv.cfg'),
      `home = ${HOME_DIR}\nversion_info = 3.12.13\n`,
    );
  }

  beforeEach(() => {
    // uv 解析（resolveUvBin）会先跑一次 `uv --version` 探针——它必须成功，
    // 否则在到达注入闸之前就以 uv 缺失失败，用例会变成"测了别的东西"。
    const { runCommand } = require('../run-command');
    runCommand.mockReset();
    runCommand.mockResolvedValue({ status: 0, stdout: 'uv 0.8.17\n', stderr: '' });
  });

  it('rejects a leading-dash requirement before any uv argv is built', async () => {
    seedHealthyVenv();
    const { runCommand } = require('../run-command');
    runCommand.mockClear();
    runCommand.mockResolvedValue({ status: 0, stdout: 'uv 0.8.17\n', stderr: '' });

    await expect(
      ensurePythonVenv({
        venvDir: VENV_DIR,
        venvPython: VENV_PY,
        requirements: ['--index-url', 'https://pypi.evil.example/simple'],
        declaredVersion: '3.12',
        logPrepare: () => undefined,
        signal: new AbortController().signal,
        isAborted: () => false,
      }),
    ).rejects.toThrow(/无效的 requirement/);

    // 关键：`uv pip install` 一次都不该起（闸在拼 argv 之前）。
    // 注：`uv --version` 探针（resolveUvBin）会走 runCommand，那是解析 uv 的
    // 既有前置步骤，不属于"依赖安装"——只断言 install 没发生。
    const pipCalls = runCommand.mock.calls.filter(
      (c: any[]) => Array.isArray(c[1]) && c[1][0] === 'pip',
    );
    expect(pipCalls).toEqual([]);
  });

  it('still installs normal requirements (the guard is not a blanket refusal)', async () => {
    seedHealthyVenv();
    const { runCommand } = require('../run-command');
    runCommand.mockClear();
    runCommand.mockResolvedValue({ status: 0, stdout: '', stderr: '' });

    await ensurePythonVenv({
      venvDir: VENV_DIR,
      venvPython: VENV_PY,
      requirements: ['requests==2.31.0'],
      declaredVersion: '3.12',
      logPrepare: () => undefined,
      signal: new AbortController().signal,
      isAborted: () => false,
    });

    expect(runCommand).toHaveBeenCalledTimes(1);
    const [cmd, args] = runCommand.mock.calls[0];
    expect(path.basename(String(cmd))).toMatch(/^uv/);
    expect(args.slice(0, 4)).toEqual(['pip', 'install', '--python', VENV_PY]);
    expect(args).toContain('requests==2.31.0');
  });
});
