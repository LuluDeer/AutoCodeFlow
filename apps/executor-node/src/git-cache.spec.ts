/**
 * 同仓 git 缓存 single-flight + 短窗口新鲜度（executor-runtime 发现 2 / P1）。
 *
 * 这套用例直接对 `createGitCache` 注入 git 子进程替身（`runGit`），
 * **不用** mock child_process —— 所以断言的是「真的调了几次 git」，
 * 而不是「有没有 spawn 过」。文件系统走真 fs（临时目录 + 真实的
 * `<cache>/HEAD`、`<cache>/shallow` 哨兵形态），因为「缓存是否在盘」正是
 * 新鲜度与 quarantine 分支的判据，替身掉就没意义了。
 *
 * 用例编号与任务书一致：
 *   a) 4 个并发同仓 ⇒ fetch 只 1 次、4 条都成功；
 *   b) 失败传播给所有等待者，且不缓存（第二次重新尝试）；
 *   c) 不同 repoUrl 并发互不等待；
 *   d) TTL 内同 revision 跳过 fetch、TTL 外重新 fetch；
 *   e) **反证**：关掉 single-flight ⇒ a 的断言必然为红（单独跑一次即见 4 次 fetch）。
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  createGitCache,
  repoDirName,
  resetGitCacheState,
  markFetchFresh,
  resolveGitFetchTtlMs,
  __setGitFetchTtlMsForTest,
  __setGitSingleFlightDisabledForTest,
  __fetchFreshnessSizeForTest,
  DEFAULT_GIT_FETCH_TTL_MS,
  type GitCommandResult,
} from './git-cache';
import { logger } from './logger';

jest.mock('./logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const mockLogger = logger as unknown as {
  info: jest.Mock;
  warn: jest.Mock;
  debug: jest.Mock;
};

/** executor.ts 装配时注入的是 task-worker 的 ExecutionCancelledError（测试里是 stub），
 *  这里同样用一个独立类，保证「取消识别」不依赖 instanceof 同一性。 */
class CancelledStub extends Error {
  constructor(executionId: string) {
    super(`Execution ${executionId} was cancelled`);
    this.name = 'ExecutionCancelledError';
  }
}

function flushAsync(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

interface RunnerFixture {
  calls: string[][];
  runGit: (args: string[], options: { timeout: number; signal?: AbortSignal }) => Promise<GitCommandResult>;
  /** 只让命中的调用挂起（模拟真实网络往返），其余立刻 resolve。 */
  holdIf: (match: ((args: string[]) => boolean) | null) => void;
  statusFor: (fn: (args: string[]) => number) => void;
  onCall: (fn: ((args: string[]) => void) | null) => void;
  /** 放行所有挂起的调用，并等待它们派生出的下一批（队列化会一批批冒出来）。 */
  drain: () => Promise<void>;
  count: (match: (flat: string) => boolean) => number;
}

function makeRunner(): RunnerFixture {
  const calls: string[][] = [];
  const pending: Array<() => void> = [];
  let shouldHold: ((args: string[]) => boolean) | null = null;
  let statusFn: (args: string[]) => number = () => 0;
  let onCallFn: ((args: string[]) => void) | null = null;

  const runGit = (args: string[]): Promise<GitCommandResult> => {
    calls.push(args);
    onCallFn?.(args);
    const result: GitCommandResult = {
      status: statusFn(args),
      stdout: args.includes('--is-bare-repository') ? 'true' : '',
      stderr: args.includes('fetch') ? 'fatal: simulated fetch failure' : '',
    };
    if (!shouldHold || !shouldHold(args)) return Promise.resolve(result);
    return new Promise<GitCommandResult>((resolve) => {
      pending.push(() => resolve(result));
    });
  };

  return {
    calls,
    runGit,
    holdIf: (match) => {
      shouldHold = match;
    },
    statusFor: (fn) => {
      statusFn = fn;
    },
    onCall: (fn) => {
      onCallFn = fn;
    },
    drain: async () => {
      for (let round = 0; round < 40 && pending.length > 0; round += 1) {
        const batch = pending.splice(0, pending.length);
        for (const release of batch) release();
        await flushAsync();
      }
    },
    count: (match) => calls.filter((args) => match(args.join(' '))).length,
  };
}

describe('git-cache: 同仓 single-flight + fetch 新鲜度窗口（发现 2）', () => {
  let workRoot = '';
  let fixture: RunnerFixture;
  let gitCache: ReturnType<typeof createGitCache>;

  /** 造一个「完整 bare 缓存」：cacheDir + HEAD，没有 shallow 哨兵。 */
  function seedWarmCache(repoUrl: string): string {
    const cacheDir = path.join(workRoot, '.git_cache', repoDirName(repoUrl));
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'HEAD'), 'ref: refs/heads/main\n');
    return cacheDir;
  }

  beforeEach(() => {
    // 模块级表（单飞表 / 新鲜度表 / TTL 覆盖 / 反证开关）必须逐用例重置：
    // 否则「这一次 fetch 没 fetch」会取决于前一个用例留下的记录（串扰型假绿）。
    resetGitCacheState();
    workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'git-cache-spec-'));
    fixture = makeRunner();
    gitCache = createGitCache({
      workDir: () => workRoot,
      cancelledError: (dest) => new CancelledStub(dest),
      runGit: fixture.runGit,
    });
    jest.clearAllMocks();
  });

  afterEach(() => {
    fs.rmSync(workRoot, { recursive: true, force: true });
  });

  // (a) 任务书用例 a：4 个并发同仓 ⇒ probe + fetch 各 1 次，4 条都成功。
  it('(a) merges 4 concurrent checkouts of the same repo into one probe + one fetch', async () => {
    const repoUrl = 'https://example.com/team/single-flight.git';
    seedWarmCache(repoUrl);
    fixture.holdIf(() => true); // 全部挂起：保证 4 条都在飞行/在飞期间到达

    const dests = [0, 1, 2, 3].map((i) => path.join(workRoot, `exec-a${i}`));
    const all = Promise.all(dests.map((dest) => gitCache.gitCheckoutTo(repoUrl, 'main', dest, undefined, { fetchTtlMs: 60_000 })));
    await flushAsync();

    await fixture.drain();
    await all;

    expect(fixture.count((flat) => flat.includes('--is-bare-repository'))).toBe(1);
    expect(fixture.count((flat) => flat.includes('fetch --all'))).toBe(1);
    // 4 个等待者各自 checkout 到自己的目录（不共享工作区）
    expect(fixture.count((flat) => flat.includes('checkout main'))).toBe(4);
    for (const dest of dests) expect(fs.existsSync(dest)).toBe(true);
    // 一条「同仓合并 N 个等待者」的证据（leader 之外的 3 个）
    expect(mockLogger.info).toHaveBeenCalledWith(expect.stringContaining('同仓合并 3 个等待者'));
  });

  // (b) 任务书用例 b：失败传播给所有等待者；且失败**不缓存**（第二次重新尝试）。
  it('(b) propagates a fetch failure to every waiter and never caches it', async () => {
    const repoUrl = 'https://example.com/team/failing.git';
    seedWarmCache(repoUrl);
    fixture.holdIf(() => true);
    fixture.statusFor((args) => (args.includes('fetch') ? 1 : 0));

    const all = Promise.allSettled(
      [0, 1, 2, 3].map((i) =>
        gitCache.gitCheckoutTo(repoUrl, 'main', path.join(workRoot, `exec-b${i}`), undefined, { fetchTtlMs: 60_000 }),
      ),
    );
    await flushAsync();
    await fixture.drain();
    const outcomes = await all;

    // 4 条都拿到同一个失败（不是只有 leader 失败、其余静默成功）
    expect(outcomes.every((o) => o.status === 'rejected')).toBe(true);
    for (const outcome of outcomes) {
      expect(String((outcome as PromiseRejectedResult).reason?.message)).toContain('git fetch 执行失败');
    }
    // 失败只跑了 1 次 fetch（合并有效）——但绝不能被缓存：
    expect(fixture.count((flat) => flat.includes('fetch --all'))).toBe(1);

    // 第二次调用必须重新尝试（这一次网络恢复）⇒ fetch 计数 +1 且成功。
    // 先撤掉「挂起」：重试路径要真跑完，否则这条用例只是在等一个永不 resolve 的替身。
    fixture.holdIf(null);
    fixture.statusFor(() => 0);
    await expect(
      gitCache.gitCheckoutTo(repoUrl, 'main', path.join(workRoot, 'exec-b-retry'), undefined, { fetchTtlMs: 60_000 }),
    ).resolves.toBeUndefined();
    expect(fixture.count((flat) => flat.includes('fetch --all'))).toBe(2);
  });

  // (c) 任务书用例 c：不同 repoUrl 的飞行互不阻塞。
  it('(c) does not let a stalled repo block a different repo', async () => {
    const slowRepo = 'https://example.com/team/slow.git';
    const fastRepo = 'https://example.com/team/fast.git';
    seedWarmCache(slowRepo);
    seedWarmCache(fastRepo);
    // 只挂住 slow 仓的 git 调用（按 cacheDir 名匹配）
    const slowDir = repoDirName(slowRepo);
    fixture.holdIf((args) => args.some((arg) => arg.includes(slowDir)));

    const slow = gitCache.gitCheckoutTo(slowRepo, 'main', path.join(workRoot, 'exec-c-slow'), undefined, { fetchTtlMs: 60_000 });
    const fast = gitCache.gitCheckoutTo(fastRepo, 'main', path.join(workRoot, 'exec-c-fast'), undefined, { fetchTtlMs: 60_000 });
    await flushAsync();

    // slow 还挂着，fast 必须已经跑完
    await expect(fast).resolves.toBeUndefined();
    expect(fs.existsSync(path.join(workRoot, 'exec-c-fast'))).toBe(true);
    expect(fs.existsSync(path.join(workRoot, 'exec-c-slow'))).toBe(false);

    await fixture.drain();
    await expect(slow).resolves.toBeUndefined();
  });

  // (d) 任务书用例 d：TTL 内同 revision 跳过 fetch，TTL 外重新 fetch。
  it('(d) skips fetch inside the TTL window for the same revision and refetches after it', async () => {
    const repoUrl = 'https://example.com/team/ttl.git';
    seedWarmCache(repoUrl);
    let clock = 1_000_000;
    const options = { fetchTtlMs: 60_000, now: () => clock };

    await gitCache.gitCheckoutTo(repoUrl, 'main', path.join(workRoot, 'exec-d0'), undefined, options);
    expect(fixture.count((flat) => flat.includes('fetch --all'))).toBe(1);

    // TTL 内（+30s）：探针与 fetch 都跳过 —— 只剩一次 checkout
    clock += 30_000;
    await gitCache.gitCheckoutTo(repoUrl, 'main', path.join(workRoot, 'exec-d1'), undefined, options);
    expect(fixture.count((flat) => flat.includes('fetch --all'))).toBe(1);
    expect(fixture.count((flat) => flat.includes('--is-bare-repository'))).toBe(1);
    expect(fixture.count((flat) => flat.includes('checkout main'))).toBe(2);

    // TTL 外（+61s，从那次 fetch 算）：重新探针 + 重新 fetch
    clock += 31_000;
    await gitCache.gitCheckoutTo(repoUrl, 'main', path.join(workRoot, 'exec-d2'), undefined, options);
    expect(fixture.count((flat) => flat.includes('fetch --all'))).toBe(2);
    expect(fixture.count((flat) => flat.includes('--is-bare-repository'))).toBe(2);

    // 不同 revision 不走窗口（哪怕仍在 TTL 内）
    clock += 1_000;
    await gitCache.gitCheckoutTo(repoUrl, 'release-1', path.join(workRoot, 'exec-d3'), undefined, options);
    expect(fixture.count((flat) => flat.includes('fetch --all'))).toBe(3);
  });

  // (d2) 同一仓库的多个 ref 各记各的窗口（同 task 不同 gitCommit / 同仓不同分支
  //      的任务不会互相把对方的窗口顶掉，只在各自首次出现时各 fetch 一次）。
  it('(d2) keeps an independent window per revision of the same repo', async () => {
    const repoUrl = 'https://example.com/team/multi-ref.git';
    seedWarmCache(repoUrl);
    let clock = 2_000_000;
    const options = { fetchTtlMs: 60_000, now: () => clock };

    await gitCache.gitCheckoutTo(repoUrl, 'main', path.join(workRoot, 'exec-d2a'), undefined, options);
    expect(fixture.count((flat) => flat.includes('fetch --all'))).toBe(1);

    // 换 ref：不在窗口内（该 revision 没记过）⇒ 真 fetch 一次
    clock += 10_000;
    await gitCache.gitCheckoutTo(repoUrl, 'release-1', path.join(workRoot, 'exec-d2b'), undefined, options);
    expect(fixture.count((flat) => flat.includes('fetch --all'))).toBe(2);

    // 回到 main：它自己的窗口还在 ⇒ 跳过 fetch
    clock += 10_000;
    await gitCache.gitCheckoutTo(repoUrl, 'main', path.join(workRoot, 'exec-d2c'), undefined, options);
    expect(fixture.count((flat) => flat.includes('fetch --all'))).toBe(2);

    // release-1 的窗口也还在
    clock += 10_000;
    await gitCache.gitCheckoutTo(repoUrl, 'release-1', path.join(workRoot, 'exec-d2d'), undefined, options);
    expect(fixture.count((flat) => flat.includes('fetch --all'))).toBe(2);
    expect(fixture.count((flat) => flat.includes('checkout'))).toBe(4);
  });

  // (e) 任务书用例 e：反证 —— 去掉 single-flight，(a) 的 fetch 计数必然不是 1。
  it('(e) without single-flight the same 4 concurrent checkouts issue 4 fetches (case (a) goes red)', async () => {
    const repoUrl = 'https://example.com/team/no-single-flight.git';
    seedWarmCache(repoUrl);
    fixture.holdIf(() => true);
    __setGitSingleFlightDisabledForTest(true);

    const all = Promise.all(
      [0, 1, 2, 3].map((i) =>
        gitCache.gitCheckoutTo(repoUrl, 'main', path.join(workRoot, `exec-e${i}`), undefined, { fetchTtlMs: 0 }),
      ),
    );
    await flushAsync();
    await fixture.drain();
    await all;

    // 这条断言就是 (a) 的反面：4 条各自跑一轮 probe + fetch
    expect(fixture.count((flat) => flat.includes('fetch --all'))).toBe(4);
    expect(fixture.count((flat) => flat.includes('--is-bare-repository'))).toBe(4);
  });

  // (f) 既有 kill 语义不被 single-flight 放大：leader 被取消不转嫁给未被取消的等待者。
  it('(f) does not cancel a waiter when another execution aborts the shared flight', async () => {
    const repoUrl = 'https://example.com/team/cancel.git';
    seedWarmCache(repoUrl);
    fixture.holdIf(() => true);
    const leader = new AbortController();
    // leader 的 fetch 一开始就 abort（模拟 kill 端点硬杀 prepare 阶段）
    fixture.onCall((args) => {
      if (args.includes('fetch')) leader.abort();
    });

    const leaderRun = gitCache.gitCheckoutTo(repoUrl, 'main', path.join(workRoot, 'exec-f-leader'), leader.signal, {
      fetchTtlMs: 60_000,
    }).then(() => null, (err: Error) => err);
    const waiterRun = gitCache.gitCheckoutTo(repoUrl, 'main', path.join(workRoot, 'exec-f-waiter'), undefined, {
      fetchTtlMs: 60_000,
    });

    await flushAsync();
    await fixture.drain();
    await flushAsync();
    await fixture.drain();

    const leaderErr = await leaderRun;
    expect(leaderErr?.name).toBe('ExecutionCancelledError');
    // 等待者没有被别人的取消带走：重来一轮后成功
    await expect(waiterRun).resolves.toBeUndefined();
    expect(fs.existsSync(path.join(workRoot, 'exec-f-waiter'))).toBe(true);
    expect(fixture.count((flat) => flat.includes('fetch --all'))).toBe(2);
  });

  // (h) TTL 与「强制最新」的冲突收敛：对着「窗口说有、本地其实没有」的状态
  //     （外部清扫把 ref 删了 / 远端把 ref 改写了），必须作废新鲜度、真刷一轮再试
  //     一次 —— 且**只重试一次**。这条是审计明确要求保留的后备路径；常态下窗口
  //     命中即 checkout 成功（见 d/d2），所以这里是防御性状态（用 markFetchFresh
  //     直接构造），不是常态路径。注意「远端刚推新 ref」不会走到这里：那是换
  //     revision，窗口本来就不命中（d2 已钉住）。
  it('(h) forces one refresh when a TTL-window hit still misses the ref (external prune)', async () => {
    const repoUrl = 'https://example.com/team/fresh-then-miss.git';
    const cacheDir = seedWarmCache(repoUrl);
    const clock = 3_000_000;
    const options = { fetchTtlMs: 60_000, now: () => clock };
    // 构造「hotfix 在窗口内」但本地并没有该 ref 的状态
    markFetchFresh(cacheDir, repoUrl, 'hotfix', clock);

    let hotfixCheckouts = 0;
    fixture.statusFor((args) => {
      if (args.includes('checkout') && args.includes('hotfix')) {
        hotfixCheckouts += 1;
        return hotfixCheckouts === 1 ? 1 : 0;
      }
      return 0;
    });

    await expect(
      gitCache.gitCheckoutTo(repoUrl, 'hotfix', path.join(workRoot, 'exec-h1'), undefined, options),
    ).resolves.toBeUndefined();
    expect(fixture.count((flat) => flat.includes('fetch --all'))).toBe(1); // 窗口命中 ⇒ 跳过；后备强制刷 1 次
    expect(hotfixCheckouts).toBe(2); // 失败一次 + 刷新后重试一次
    // 顺序证据：第二次 checkout 之前确实有一次 fetch
    const fetchIdx = fixture.calls.findIndex((args) => args.join(' ').includes('fetch --all'));
    const hotfixRunCalls = fixture.calls
      .map((args, i) => ({ args, i }))
      .filter(({ args }) => args.includes('checkout') && args.includes('hotfix'));
    expect(fetchIdx).toBeGreaterThan(hotfixRunCalls[0].i);
    expect(hotfixRunCalls[1].i).toBeGreaterThan(fetchIdx);
  });

  // (h2) 反面对照：如果这一轮本来就真跑过 fetch，「ref 不在本地」不再重试
  //      （否则「ref 真不存在」会变成双倍等待，错误还会被同一句话掩盖）。
  it('(h2) does not double-fetch when the checkout miss follows a real fetch', async () => {
    const repoUrl = 'https://example.com/team/truly-missing.git';
    seedWarmCache(repoUrl);
    fixture.statusFor((args) => (args.includes('checkout') && args.includes('ghost') ? 1 : 0));

    await expect(
      gitCache.gitCheckoutTo(repoUrl, 'ghost', path.join(workRoot, 'exec-h2'), undefined, { fetchTtlMs: 0 }),
    ).rejects.toThrow(/git checkout 执行失败（ref: ghost）/);
    // 探针 + 1 次 fetch + 1 次 checkout：没有「失败后再强制刷新」的第二轮
    expect(fixture.count((flat) => flat.includes('fetch --all'))).toBe(1);
    expect(fixture.count((flat) => flat.includes('checkout ghost'))).toBe(1);
  });

  // (i) 新鲜度表必须有界：ref 轮换/仓库很多都不能无限长（内存表也守棘轮纪律）。
  it('(i) keeps the freshness table bounded when many repos/refs are fetched', () => {
    for (let i = 0; i < 600; i += 1) {
      markFetchFresh(path.join(workRoot, '.git_cache', `repo-${i}`), `https://example.com/r${i}.git`, 'main', i);
    }
    expect(__fetchFreshnessSizeForTest()).toBeLessThanOrEqual(512);
    // 淘汰的是最旧的：最近登记的仍然在（否则窗口刚填上就被自己挤掉）
    expect(__fetchFreshnessSizeForTest()).toBeGreaterThan(0);
  });

  // TTL 配置面：覆盖值 > env > 默认；0 = 关闭窗口（每次强制 fetch）。
  it('(g) resolves the fetch TTL from override > env > default (0 disables the window)', () => {
    delete process.env.EXECUTOR_GIT_FETCH_TTL_MS;
    delete process.env.GIT_FETCH_TTL_MS;
    expect(resolveGitFetchTtlMs()).toBe(DEFAULT_GIT_FETCH_TTL_MS);

    process.env.GIT_FETCH_TTL_MS = '15000';
    expect(resolveGitFetchTtlMs()).toBe(15_000);

    // 专属键优先于别名；显式覆盖又优先于两者
    process.env.EXECUTOR_GIT_FETCH_TTL_MS = '0';
    expect(resolveGitFetchTtlMs()).toBe(0);
    __setGitFetchTtlMsForTest(1_234);
    expect(resolveGitFetchTtlMs()).toBe(1_234);

    // 非法值静默回落默认（不因为一个拼错的 env 让执行器在 prepare 路径上抛错）
    __setGitFetchTtlMsForTest(null);
    process.env.EXECUTOR_GIT_FETCH_TTL_MS = 'abc';
    delete process.env.GIT_FETCH_TTL_MS;
    expect(resolveGitFetchTtlMs()).toBe(DEFAULT_GIT_FETCH_TTL_MS);

    delete process.env.EXECUTOR_GIT_FETCH_TTL_MS;
    delete process.env.GIT_FETCH_TTL_MS;
  });
});
