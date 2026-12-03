/**
 * `execute-code-source.ts`（R9 · task-37 切片 2）的**搬迁前补齐**用例。
 *
 * ## 为什么需要这个文件（不是重复覆盖）
 *
 * 本模块的绝大部分判据在搬迁**前**就有覆盖，且都由整链路 spec 守着：
 *   · 渠道优先级 git > glue > application_zip —— `execute.python-multiversion.spec.ts`
 *     的 `COMPAT RED LINE §4.4 — code-source precedence` 组（5 条）；
 *   · manifest 必须在解压**之前**读 —— 同文件「a package-supplied manifest.yaml
 *     cannot hijack the entrypoint」；
 *   · zip 缺 packageUrl → `package_fetch_failed` —— 同文件「codeSource=application_zip
 *     without packageUrl → explicit clear failure」；
 *   · 缓存命中/未命中/显式关闭三条日志与 purge 键同源 —— `execute.pkg-cache.spec.ts`
 *     的 R5b 组（11 条）；
 *   · git 检出失败的失败回调归因 —— `execute.spec.ts`「B-01」。
 *
 * 但**反证实测**发现三处搬迁后零守卫（改坏后全仓 588 条 routes 用例无一转红）：
 *   ① `gitBranch` 缺省回落 `'main'` —— 改成 `'master'` 全绿；
 *   ② `gitCheckoutTo(repoUrl, ref, dest, signal)` 的**参数顺序** —— 把 ref 与 dest
 *      对调全绿（整链路用例只断言「发生了 checkout」，不看 argv 里的 ref/dest）；
 *   ③ `safeExtractZip(..., { removeArchive: true })` —— 改成 `false` 全绿（
 *      `zip-safety.spec.ts` 守的是**库自身**的 removeArchive 语义，不是**本调用点**
 *      是否真的传了它）。
 *
 * 这三条都不是「实现细节」：① 决定无 `gitBranch` 的任务从哪个分支取代码（取错分支
 * = 跑错版本且无声）；② 对调后 checkout 会把 **ref 当成工作目录**、把 **工作目录当成
 * ref**，git 会报「unknown revision」或写错目录；③ 不删 `package.zip` 会让每个 zip
 * 任务的 workDir 永久多留一份整包副本（磁盘占用 + 包内容残留在任务目录里）。
 *
 * ## 为什么直接测 `acquireCodeSource` 而不走 /api/execute
 *
 * 这三条判据全部在**一个函数的参数与返回值**上，没有 HTTP/并发/回调参与。
 * 走整链路需要替身化 task-worker、scheduler、file-logger 等 8 个模块，测出来的是
 * 「链路还能跑」，而这里要钉的恰恰是「这一行传了什么」。按搬迁纪律「先补最小用例，
 * 再搬」，这里补的就是最小那条。
 *
 * 反证（本轮实测，见任务返回）：把 ①②③ 任一改坏，本文件立刻转红。
 */
import * as path from 'path';

jest.mock('../logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../config', () => ({
  config: {
    workDir: '/tmp/test-workdir',
    adminApiUrl: 'http://admin-api:3105',
    adminApiUrlInternal: 'http://admin-api:3105',
    packageDownloadMaxBytes: 200 * 1024 * 1024,
  },
}));
jest.mock('../manifest', () => ({
  loadManifest: jest.fn(() => ({})),
  mergeTaskWithManifest: jest.fn((task: any) => task),
}));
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
  };
});
jest.mock('../pkg-cache', () => ({
  downloadZipWithCache: jest.fn(async () => ({ source: 'network', bytes: 1 })),
  purgePkgCacheEntry: jest.fn(),
}));
// git 缓存装配点被替身化：本文件要断言的是「调用点传了什么」，不是缓存实现
// （single-flight / 新鲜度窗口由 git-cache.spec.ts 覆盖）。
jest.mock('../git-cache', () => ({
  createGitCache: jest.fn(() => ({
    gitCheckoutTo: jest.fn(async () => undefined),
    resetState: jest.fn(),
  })),
}));
jest.mock('./execute-interpreter', () => ({
  readPackageRequirements: jest.fn(() => []),
}));

import { acquireCodeSource, gitCheckoutTo, type PrepareContext } from './execute-code-source';
import { loadManifest, mergeTaskWithManifest } from '../manifest';
import { safeExtractZip } from '../zip-safety';
import { downloadZipWithCache } from '../pkg-cache';
import { readPackageRequirements } from './execute-interpreter';
import { config } from '../config';

const WORK_DIR = '/tmp/test-workdir';
const EXEC_ID = 'exec-cs-1';

const mockSafeExtractZip = safeExtractZip as jest.MockedFunction<typeof safeExtractZip>;
const mockDownload = downloadZipWithCache as jest.MockedFunction<typeof downloadZipWithCache>;
const mockLoadManifest = loadManifest as jest.MockedFunction<typeof loadManifest>;
const mockMerge = mergeTaskWithManifest as jest.MockedFunction<typeof mergeTaskWithManifest>;
const mockReadReqs = readPackageRequirements as jest.MockedFunction<typeof readPackageRequirements>;
const mockGitCheckoutTo = gitCheckoutTo as jest.MockedFunction<typeof gitCheckoutTo>;

/** 构造一个最小的 PrepareContext；各用例按需覆盖 task。 */
function makeCtx(task: Record<string, unknown>): PrepareContext {
  return {
    task,
    workDir: path.join(WORK_DIR, EXEC_ID),
    taskName: 'task-cs',
    logPrepare: jest.fn(),
    signal: new AbortController().signal,
    isAborted: () => false,
    checkAbort: () => undefined,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockLoadManifest.mockReturnValue({});
  mockMerge.mockImplementation((task: any) => task);
  mockReadReqs.mockReturnValue([]);
  mockSafeExtractZip.mockImplementation(() => ({ entries: 1, bytes: 1 }) as any);
  mockDownload.mockResolvedValue({ source: 'network', bytes: 1 } as any);
  (mockGitCheckoutTo as jest.Mock).mockImplementation(async () => undefined);
});

// ===========================================================================
// ① gitBranch 缺省回落（反证：改成 'master' 全仓无红）
// ===========================================================================

describe('git 检出：分支缺省与参数次序', () => {
  it('未声明 gitBranch 时回落到 main（不是 master，也不是空串）', async () => {
    const ctx = makeCtx({ gitRepo: 'https://example.com/repo.git' });
    await acquireCodeSource(ctx);

    expect(mockGitCheckoutTo).toHaveBeenCalledTimes(1);
    // 参数位置 (repoUrl, ref, dest, signal)：ref 在第 2 位。
    const [, ref] = (mockGitCheckoutTo as jest.Mock).mock.calls[0];
    expect(ref).toBe('main');
  });

  it('gitCommit 优先于 gitBranch（同一条 ref 通道）', async () => {
    const ctx = makeCtx({
      gitRepo: 'https://example.com/repo.git',
      gitCommit: 'deadbeef',
      gitBranch: 'release-1',
    });
    await acquireCodeSource(ctx);
    expect((mockGitCheckoutTo as jest.Mock).mock.calls[0][1]).toBe('deadbeef');
  });

  it('检出参数次序：(repoUrl, ref, dest, signal)——ref 与 dest 不得对调', async () => {
    // 反证实测：把 ref 与 dest 对调后，全仓 588 条 routes 用例无一转红
    //（整链路只断言「发生了 checkout」）。对调的真实后果是 git 把 ref 当工作目录、
    // 把工作目录当 ref ⇒ unknown revision 或写错目录。
    const ctx = makeCtx({
      gitRepo: 'https://example.com/repo.git',
      gitBranch: 'release-9',
    });
    await acquireCodeSource(ctx);

    const [repoUrl, ref, dest, signal] = (mockGitCheckoutTo as jest.Mock).mock.calls[0];
    expect(repoUrl).toBe('https://example.com/repo.git');
    expect(ref).toBe('release-9');
    expect(dest).toBe(ctx.workDir);
    expect(signal).toBe(ctx.signal);
  });

  it('gitRepo 的 snake_case 别名同样触发检出（与 accept 段同一份别名规则）', async () => {
    const ctx = makeCtx({ git_repo: 'https://example.com/alias.git', git_branch: 'dev' });
    await acquireCodeSource(ctx);
    expect(mockGitCheckoutTo).toHaveBeenCalledTimes(1);
    const [repoUrl, ref] = (mockGitCheckoutTo as jest.Mock).mock.calls[0];
    expect(repoUrl).toBe('https://example.com/alias.git');
    expect(ref).toBe('dev');
  });

  it('无 gitRepo ⇒ 一次检出都不发生（非 git 渠道不受影响）', async () => {
    await acquireCodeSource(makeCtx({ runtime: 'node', entrypoint: 'index.js' }));
    expect(mockGitCheckoutTo).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// ② safeExtractZip 的 removeArchive（反证：改成 false 全仓无红）
// ===========================================================================

describe('zip 渠道：解压调用形态', () => {
  const ZIP_TASK = {
    runtime: 'python',
    entrypoint: 'main.py',
    codeSource: 'application_zip',
    applicationId: 'app-cs',
    packageUrl: 'http://admin-api:3105/uploads/packages/app-cs/pkg.zip',
  };

  it('解压后删除 package.zip（removeArchive: true）——否则整包副本永久留在任务目录', async () => {
    // 反证实测：改成 false 后全仓无红。zip-safety.spec.ts 守的是**库自身**的
    // removeArchive 语义，不是**本调用点**有没有传它——这正是搬迁最容易被改坏的
    // 一类：库的契约有测试，调用点的选择没有。
    await acquireCodeSource(makeCtx({ ...ZIP_TASK }));

    expect(mockSafeExtractZip).toHaveBeenCalledTimes(1);
    const [zipPath, destDir, options] = (mockSafeExtractZip as jest.Mock).mock.calls[0];
    expect(zipPath).toBe(path.join(path.join(WORK_DIR, EXEC_ID), 'package.zip'));
    expect(destDir).toBe(path.join(WORK_DIR, EXEC_ID));
    expect(options).toEqual({ removeArchive: true });
  });

  it('下载走改写后的 URL，并透传 timeout / maxBytes / abort signal', async () => {
    const ctx = makeCtx({ ...ZIP_TASK });
    await acquireCodeSource(ctx);

    expect(mockDownload).toHaveBeenCalledTimes(1);
    const [url, dest, opts] = (mockDownload as jest.Mock).mock.calls[0];
    // 同源改写后仍指向 admin 基址（该 URL 已在基址下，改写为恒等）。
    expect(url).toBe(ZIP_TASK.packageUrl);
    expect(dest).toBe(path.join(ctx.workDir, 'package.zip'));
    expect((opts as any).timeoutMs).toBe(120_000);
    expect((opts as any).maxBytes).toBe(config.packageDownloadMaxBytes);
    expect((opts as any).signal).toBe(ctx.signal);
  });

  it('解压发生在 manifest 读取之后（包内 manifest 不得劫持 entrypoint）', async () => {
    // 整链路版本在 execute.python-multiversion.spec.ts；这里保留同一条顺序判据的
    // **单元级**表达，使搬迁后即使整链路替身漂移也仍有一条直接守卫。
    const order: string[] = [];
    mockLoadManifest.mockImplementationOnce(() => {
      order.push('manifest');
      return {};
    });
    mockSafeExtractZip.mockImplementationOnce(() => {
      order.push('extract');
      return { entries: 1, bytes: 1 } as any;
    });

    await acquireCodeSource(makeCtx({ ...ZIP_TASK }));
    expect(order).toEqual(['manifest', 'extract']);
  });

  it('包内 requirements 只读取、不与任务级合并（合并由调用方负责）', async () => {
    mockReadReqs.mockReturnValueOnce(['requests==2.31.0']);
    const result = await acquireCodeSource(makeCtx({ ...ZIP_TASK }));
    expect(mockReadReqs).toHaveBeenCalledWith(path.join(WORK_DIR, EXEC_ID));
    expect(result.packageRequirements).toEqual(['requests==2.31.0']);
  });

  it('非 zip 渠道 ⇒ 不下载、不解压、不读包内 requirements', async () => {
    const result = await acquireCodeSource(
      makeCtx({ runtime: 'node', entrypoint: 'index.js' }),
    );
    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockSafeExtractZip).not.toHaveBeenCalled();
    expect(mockReadReqs).not.toHaveBeenCalled();
    expect(result.packageRequirements).toEqual([]);
  });
});

// ===========================================================================
// ③ 取消语义：ctx 的两个窄面（signal / isAborted）都必须被真正消费
// ===========================================================================

describe('取消语义', () => {
  it('git 检出失败但已取消 ⇒ 原样上抛取消错误，不包装成普通失败', async () => {
    const cancelErr = Object.assign(new Error('cancelled'), { name: 'ExecutionCancelledError' });
    (mockGitCheckoutTo as jest.Mock).mockImplementationOnce(async () => {
      throw cancelErr;
    });
    const ctx = makeCtx({ gitRepo: 'https://example.com/repo.git' });
    ctx.isAborted = () => true;
    await expect(acquireCodeSource(ctx)).rejects.toBe(cancelErr);
  });

  it('zip 下载失败且已取消 ⇒ 原样上抛，不包装成「压缩包下载失败」', async () => {
    const cancelErr = new Error('cancelled');
    mockDownload.mockRejectedValueOnce(cancelErr);
    const ctx = makeCtx({
      runtime: 'python',
      codeSource: 'application_zip',
      applicationId: 'app-cancel',
      packageUrl: 'http://admin-api:3105/uploads/packages/app-cancel/pkg.zip',
    });
    ctx.isAborted = () => true;
    await expect(acquireCodeSource(ctx)).rejects.toBe(cancelErr);
  });

  it('zip 下载失败且未取消 ⇒ 包装成「压缩包下载失败：<原文>」', async () => {
    mockDownload.mockRejectedValueOnce(new Error('socket hang up'));
    const ctx = makeCtx({
      runtime: 'python',
      codeSource: 'application_zip',
      applicationId: 'app-fail',
      packageUrl: 'http://admin-api:3105/uploads/packages/app-fail/pkg.zip',
    });
    await expect(acquireCodeSource(ctx)).rejects.toThrow(/压缩包下载失败：socket hang up/);
  });
});
