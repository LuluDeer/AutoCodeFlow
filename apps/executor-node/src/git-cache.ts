/**
 * 同仓 git 缓存的 **single-flight** + **短窗口新鲜度**（executor-runtime 发现 2 / P1）。
 *
 * 审计结论（`docs/archive/audits/2026-12-01-optimization/executor-runtime.md` 第 3 节）：
 * 旧实现里的 `queueGitCheckout` 只做**互斥**、不做**结果复用**——同仓 N 并发时
 * 每个执行都要各自付 1 次 `git rev-parse --is-bare-repository` 探针 + 1 次
 * `git fetch --all`（真实远端 = DNS + TLS + ref 协商 + pack），prepare 阶段
 * wall ≈ N × (probe + fetch + checkout)，与并发度无关；而这些时间全部发生在
 * accept 已占全局并发槽之后（槽位被准备阶段吞掉、心跳里 runningTaskCount 虚高）。
 * 审计实测量化：4 并发同仓 → 3 次探针 + 3 次 fetch，每次 fetch 与上一次完全相同。
 *
 * 本模块把缓存的**准备工作**（探针 + clone/加深/刷新）收成一个按 cacheDir 的
 * 单飞（single-flight）飞行：
 *
 *   · 同仓并发 N 个执行 → 只跑 1 次 probe + fetch，其余 N-1 个 await 同一个
 *     Promise 并复用同一份结果/错误（日志一条「同仓合并 N 个等待者」）。
 *   · 飞行结束（成功**或失败**）立即从表里摘除：**失败绝不缓存** —— 否则一次
 *     网络抖动会把该 repoUrl 钉死成永久失败（与发现 1 的 7 天故障窗口同型）。
 *   · 不同 repoUrl 的飞行互不相关（键是 cacheDir，已带 repoUrl 哈希盐），绝不
 *     互相阻塞。
 *
 * 第二层是**短窗口新鲜度**：fetch 成功后记 `(repoUrl, revision, fetchedAt)`，同一
 * revision 在 TTL 内再次请求直接跳过整个探针 + fetch，只做 checkout。TTL 默认
 * 60s，可经 `EXECUTOR_GIT_FETCH_TTL_MS`（别名 `GIT_FETCH_TTL_MS`）或
 * `gitCheckoutTo(..., { fetchTtlMs })` 配置，`0` = 关闭窗口（每次强制 fetch）。
 * 窗口省掉的是纯网络往返，代价是窗口内远端新 commit 不可见 —— 因此保留
 * 「checkout 失败 → 作废新鲜度并强制刷新一次」的后备路径（审计明确要求保留的
 * 「ref 不在本地 → 强制 fetch」兜底，见 gitCheckoutTo 的 catch 分支）。
 *
 * **纪律：checkout 不进单飞，仍然按 cacheDir 串行。**
 * `git --git-dir=<cache> --work-tree=<dest> checkout` 会把索引写到 `<cache>/index`：
 * 同仓两个 checkout 并发会争同一个 index 文件；与 fetch 的 auto-gc/repack 并发也
 * 不安全（旧实现靠同一条队列一起串行，这里保持一致）。因此单飞只覆盖
 * 「探针 + 刷新」这类**可共享的只读准备**，每个等待者仍在自己的 workDir 里各自
 * checkout（不共享工作区，dest 互不影响）。
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { logger } from './logger';
import { redactUrl } from './redact-url';
import { runCommand } from './run-command';

/** fetch 结果复用窗口缺省值（60s）：够吃掉「同一批任务的连带执行」，又短到
 *  不会让「刚推上去的提交」长期不可见。 */
export const DEFAULT_GIT_FETCH_TTL_MS = 60_000;

/** 环境变量（先查执行器专属键，再查通用别名）；非法值静默回落默认值。 */
const TTL_ENV_KEYS = ['EXECUTOR_GIT_FETCH_TTL_MS', 'GIT_FETCH_TTL_MS'] as const;

/** Convert git URL to a safe cache directory name */
export function repoDirName(repoUrl: string): string {
  const base = repoUrl.replace(/\/$/, '').split('/').pop() ?? 'repo';
  const cleaned = base.replace(/\.git$/, '').replace(/[^a-zA-Z0-9_.-]/g, '_');
  // Salt with a URL hash — sanitization alone maps distinct repos like
  // a/b and a_b onto the same cache directory (cross-repo contamination).
  const hash = crypto.createHash('sha256').update(repoUrl).digest('hex').slice(0, 12);
  return `${cleaned}-${hash}`;
}

// ---------------------------------------------------------------------------
// 单飞表（single-flight）
// ---------------------------------------------------------------------------

interface Flight {
  /** 所有等待者（含 leader）await 的同一个 Promise。 */
  promise: Promise<unknown>;
  /** 合并进本次飞行的**等待者**数量（不含 leader）。 */
  waiters: number;
}

const flights = new Map<string, Flight>();

/** 反证开关（测试专用）：true 时退化成「每次调用各自起一轮」，用于证明
 *  `git cache single-flight` 的用例确实对「有没有合并」敏感（去掉合并即红）。 */
let singleFlightDisabled = false;

export interface SingleFlightHooks {
  /** 飞行 settle（成功或失败）时回调一次；`waiters` 是最终合并数。 */
  onSettled?: (info: { waiters: number }) => void;
}

/**
 * 按 key 合并并发同类工作：第一个调用者是 leader（真跑 job），其后的调用者
 * 直接 await 同一个 Promise（`shared: true`），不重复执行 job。
 *
 * 清理纪律：settle 的那一刻就把表项摘掉（成功失败都摘），因此
 *   · 失败不会被缓存 —— 下一次调用重新尝试；
 *   · 已完成的结果也不会被后来者当缓存命中（结果复用只发生在**在飞期间**）。
 */
export function runSingleFlight<T>(
  key: string,
  job: () => Promise<T>,
  hooks: SingleFlightHooks = {},
): { promise: Promise<T>; shared: boolean } {
  if (!singleFlightDisabled) {
    const existing = flights.get(key) as Flight | undefined;
    if (existing) {
      existing.waiters += 1;
      return { promise: existing.promise as Promise<T>, shared: true };
    }
  }
  const flight: Flight = { promise: Promise.resolve(), waiters: 0 };
  const started = (async () => job())();
  flight.promise = started.then(
    (value) => {
      settleFlight(key, flight, hooks);
      return value;
    },
    (err: unknown) => {
      settleFlight(key, flight, hooks);
      throw err;
    },
  );
  flights.set(key, flight);
  return { promise: flight.promise as Promise<T>, shared: false };
}

function settleFlight(key: string, flight: Flight, hooks: SingleFlightHooks): void {
  // 只摘自己（反证模式下同一 key 可能已被新一轮覆盖）。
  if (flights.get(key) === flight) flights.delete(key);
  hooks.onSettled?.({ waiters: flight.waiters });
}

// ---------------------------------------------------------------------------
// 短窗口新鲜度
// ---------------------------------------------------------------------------

interface FetchFreshness {
  repoUrl: string;
  revision: string;
  fetchedAt: number;
}

const fetchFreshness = new Map<string, FetchFreshness>();

/** 表键 = cacheDir + revision：同一仓库的多个 ref（同 task 的不同 gitCommit、
 *  同仓不同分支的任务）各自记窗口，不会互相把对方的窗口顶掉。 */
function freshnessKey(cacheKey: string, revision: string): string {
  return `${cacheKey}\u0000${revision}`;
}

/** 测试/运维覆盖值（null = 回到 env/默认值）。 */
let ttlOverrideMs: number | null = null;

/** 生效中的 TTL：显式覆盖 > env > 默认 60s。每次调用读 env（改配置无需重启进程
 *  之外的动作，代价是一次 Map/字符串读）。 */
export function resolveGitFetchTtlMs(): number {
  if (ttlOverrideMs !== null) return ttlOverrideMs;
  for (const envKey of TTL_ENV_KEYS) {
    const raw = (process.env[envKey] ?? '').trim();
    if (raw === '') continue;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
    logger.warn(`[git] 忽略非法的 ${envKey}=${raw}（应为 >= 0 的毫秒数），回落默认 ${DEFAULT_GIT_FETCH_TTL_MS}ms`);
  }
  return DEFAULT_GIT_FETCH_TTL_MS;
}

/** 该 cacheKey 上的 revision 是否还在新鲜窗口内（`ttlMs <= 0` = 永远不新鲜）。 */
export function isFetchFresh(
  cacheKey: string,
  revision: string,
  ttlMs: number,
  now: number,
): boolean {
  if (ttlMs <= 0) return false;
  const record = fetchFreshness.get(freshnessKey(cacheKey, revision));
  if (!record || record.revision !== revision) return false;
  // 边界取「严格小于」：正好到 TTL 就重新 fetch（测试用例的 60s/61s 语义）。
  return now - record.fetchedAt < ttlMs;
}

/** 新鲜度表上限：表项是 (cacheDir, revision) 一条，正常执行器上只有几十条；上限存在的
 *  唯一目的是不给「ref 频繁轮换/仓库很多」留一条无界增长路径（见 check-size-caps 的同类
 *  纪律：内存表也必须有界）。超出时先按 fetchedAt 淘汰最旧的。 */
const MAX_FRESHNESS_ENTRIES = 512;

/** fetch（或 clone）成功后登记新鲜度。 */
export function markFetchFresh(
  cacheKey: string,
  repoUrl: string,
  revision: string,
  fetchedAt: number = Date.now(),
): void {
  fetchFreshness.set(freshnessKey(cacheKey, revision), { repoUrl, revision, fetchedAt });
  if (fetchFreshness.size > MAX_FRESHNESS_ENTRIES) pruneFetchFreshness();
}

/** 淘汰最旧的一半（保留最近的，避免刚登记的窗口被自己挤掉）。 */
function pruneFetchFreshness(): void {
  const entries = [...fetchFreshness.entries()].sort((a, b) => a[1].fetchedAt - b[1].fetchedAt);
  const drop = entries.length - Math.floor(MAX_FRESHNESS_ENTRIES / 2);
  for (let i = 0; i < drop; i += 1) fetchFreshness.delete(entries[i][0]);
}

/** 测试专用：新鲜度表当前条目数（证明上限生效，不靠读私有变量）。 */
export function __fetchFreshnessSizeForTest(): number {
  return fetchFreshness.size;
}

/** 作废新鲜度（checkout 失败、缓存被 quarantine 等场景）。
 *  不给 revision 时清掉该缓存上**所有** ref 的窗口（缓存本身被换掉了）。 */
export function forgetFetchFresh(cacheKey: string, revision?: string): void {
  if (revision !== undefined) {
    fetchFreshness.delete(freshnessKey(cacheKey, revision));
    return;
  }
  for (const key of [...fetchFreshness.keys()]) {
    if (key.startsWith(`${cacheKey}\u0000`)) fetchFreshness.delete(key);
  }
}

/** 清空单飞表 / 新鲜度表 / TTL 覆盖 / 反证开关（测试与 /config/reload 的兜底口）。 */
export function resetGitCacheState(): void {
  flights.clear();
  fetchFreshness.clear();
  ttlOverrideMs = null;
  singleFlightDisabled = false;
}

/** 测试专用：注入 TTL（null = 恢复 env/默认值）。 */
export function __setGitFetchTtlMsForTest(ms: number | null): void {
  ttlOverrideMs = ms;
}

/** 测试专用：关掉单飞合并（反证用）。 */
export function __setGitSingleFlightDisabledForTest(disabled: boolean): void {
  singleFlightDisabled = disabled;
}

// ---------------------------------------------------------------------------
// 取消错误的「归属标记」
// ---------------------------------------------------------------------------

/** 标记共享飞行里的取消是由哪条执行触发的。等待者据此判断「别人的取消要不要
 *  转嫁给我」——不标记就只能靠 `instanceof` 猜（而 ExecutionCancelledError 在
 *  测试里是 stub、跨模块实例并不唯一）。 */
const CANCELLED_BY = Symbol('autocf.gitCache.cancelledBy');

function tagCancelled(err: Error, dest: string): Error {
  (err as unknown as { [CANCELLED_BY]?: string })[CANCELLED_BY] = dest;
  return err;
}

function cancelledBy(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const dest = (err as unknown as { [CANCELLED_BY]?: string })[CANCELLED_BY];
  return typeof dest === 'string' ? dest : null;
}

// ---------------------------------------------------------------------------
// 可注入依赖（避免 git-cache → routes/execute 的反向依赖成环）
// ---------------------------------------------------------------------------

export interface GitCommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** git 子进程执行器（缺省即真实 runCommand；测试可整体替换，脱离 child_process）。 */
export type GitCommandRunner = (
  args: string[],
  options: { timeout: number; signal?: AbortSignal },
) => Promise<GitCommandResult>;

export interface GitCacheDeps {
  /** 缓存根目录（每次调用取值，`/config/reload` 改 workDir 后立刻生效）。 */
  workDir: () => string;
  /** 取消错误工厂：`ExecutionCancelledError` 定义在 task-worker，由装配方注入。 */
  cancelledError: (dest: string) => Error;
  /** 缺省走真实 runCommand。 */
  runGit?: GitCommandRunner;
}

export interface GitCheckoutOptions {
  /** fetch 结果复用窗口（ms）；缺省 `resolveGitFetchTtlMs()`。0 = 关闭窗口。 */
  fetchTtlMs?: number;
  /** 注入时钟（测试用，默认 Date.now）。 */
  now?: () => number;
}

export interface GitCacheHandle {
  gitCheckoutTo: (
    repoUrl: string,
    ref: string,
    dest: string,
    signal?: AbortSignal,
    options?: GitCheckoutOptions,
  ) => Promise<void>;
  /** 清空单飞表/新鲜度表（模块级表的同一份，保留给装配方用）。 */
  resetState: () => void;
}

/** checkout 失败（ref 不在本地 / 远端已更新）——单独成型，好让「TTL 复用后强制
 *  刷新一次」的后备路径只在**真的 checkout 失败**时触发，而不会把 clone/fetch
 *  的错误也重试一遍。消息与改造前逐字一致（既有断言按 `git checkout 执行失败（ref: ...）` 匹配）。 */
class GitCheckoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitCheckoutError';
  }
}

// ---------------------------------------------------------------------------
// 工厂
// ---------------------------------------------------------------------------

export function createGitCache(deps: GitCacheDeps): GitCacheHandle {
  const runGit: GitCommandRunner = deps.runGit ?? ((args, options) => runCommand('git', args, options));
  const cancelled = (dest: string): Error => tagCancelled(deps.cancelledError(dest), dest);

  // 本地 git 操作（探针/刷新/checkout）按 cacheDir 串行——见模块头注「checkout 不进单飞」。
  const gitOpsQueues = new Map<string, Promise<unknown>>();

  function queueGitOps<T>(cacheKey: string, job: () => Promise<T>): Promise<T> {
    const prev = gitOpsQueues.get(cacheKey) ?? Promise.resolve();
    const run = prev.then(job, job);
    const tail = run.then(() => undefined, () => undefined);
    gitOpsQueues.set(cacheKey, tail);
    tail.finally(() => {
      if (gitOpsQueues.get(cacheKey) === tail) gitOpsQueues.delete(cacheKey);
    });
    return run;
  }

  /** Clone (with bare cache) and checkout the specified ref to dest directory */
  /** W-23 (windows-findings, parity with executor-python): the clone cache was
   *  probed by `exists(HEAD)` only — a directory left half-written by a killed
   *  clone (taskkill /F mid-clone) then either failed `git clone` forever
   *  ("destination exists") or, worse on the python side, was treated as warm
   *  cache and failed `fetch` forever. Validate with git itself and quarantine
   *  (rename, not delete — forensics + Windows may still see file locks) so the
   *  next checkout self-heals by re-cloning. */
  async function isBareGitRepo(cacheDir: string, signal?: AbortSignal): Promise<boolean> {
    if (!fs.existsSync(path.join(cacheDir, 'HEAD'))) return false;
    // NETOPT-D P3-1: 停机时 abort 15s 探针（gitCheckoutTo 已在入口传 signal），
    // 否则槽位释放延后、waitForRunningCountZero(5s) 等不到归零。
    const probe = await runGit(['-C', cacheDir, 'rev-parse', '--is-bare-repository'], { timeout: 15_000, signal });
    return probe.status === 0 && probe.stdout.trim() === 'true';
  }

  function quarantineBrokenCache(cacheDir: string): void {
    const broken = `${cacheDir}-broken-${Date.now()}`;
    try {
      fs.renameSync(cacheDir, broken);
    } catch (err) {
      logger.warn(`[git] could not quarantine cache dir ${cacheDir} (${err instanceof Error ? err.message : String(err)}); removing`);
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
    // 缓存被换掉了：旧的新鲜度记录已经不对应任何在盘的 git-dir。
    forgetFetchFresh(cacheDir);
  }

  /** O-13 parity（executor-python）: `git clone --bare --depth 1` 会在 bare
   *  git-dir 里留下 `shallow` 哨兵文件——这是「该缓存可能不含任意 ref」的廉价
   *  探针（冷缓存首跑 checkout 非 tip ref 时据此触发 unshallow 重试）。 */
  function isShallowBareRepo(cacheDir: string): boolean {
    return fs.existsSync(path.join(cacheDir, 'shallow'));
  }

  /**
   * 缓存准备（探针 + clone/加深/刷新）。**只能在持有该 cacheDir 的 gitOps 队列时调用。**
   * 语义与发现 1 的修复逐字一致（加深与刷新拆开、加深 best-effort、刷新才是硬错误）。
   */
  async function refreshCacheLocked(
    repoUrl: string,
    revision: string,
    cacheDir: string,
    dest: string,
    signal: AbortSignal | undefined,
    ttlMs: number,
    now: () => number,
  ): Promise<void> {
    if (signal?.aborted) throw cancelled(dest);
    if (fs.existsSync(cacheDir) && !(await isBareGitRepo(cacheDir, signal))) {
      logger.warn(`[git] cache ${cacheDir} is not a valid bare repo (killed clone?) — quarantining and re-cloning`);
      quarantineBrokenCache(cacheDir);
    }
    if (!fs.existsSync(path.join(cacheDir, 'HEAD'))) {
      fs.mkdirSync(cacheDir, { recursive: true });
      const r = await runGit(['clone', '--bare', '--depth', '1', repoUrl, cacheDir], { timeout: 120_000, signal });
      if (signal?.aborted) throw cancelled(dest);
      if (r.status !== 0) {
        fs.rmSync(cacheDir, { recursive: true, force: true });
        // P2-2（防御纵深）：stderr 里的 URL 可能带内嵌凭据（git 失败时回显
        // 完整 URL）——对齐 logPrepare 的 redactUrl 脱敏后才进错误消息
        //（accept 已前置拒绝 userinfo，这里覆盖 ssh/畸形形态与历史缓存的直连载荷）。
        throw new Error(`git clone 执行失败：${redactUrl(r.stderr.trim())}`);
      }
    } else {
      // 发现 1（P0，executor-runtime.md 2026-12-01 第 2 节）：此前把「加深」和
      // 「刷新」合成一条 `fetch --all --unshallow`，在**完整** bare 缓存上是
      // git 的硬错误而不是网络抖动——exit 128
      // 「fatal: 对于一个完整的仓库，参数 --unshallow 没有意义」。
      // 因果链：冷缓存 `clone --bare --depth 1` 会在 bare git-dir 里留下
      // `shallow` 哨兵 → 第 2 个执行的 `--unshallow` 把缓存加深成完整仓库（哨兵
      // 被移除）→ 第 3 个执行起刷新分支 100% exit 128 → 该 repoUrl 上**所有**
      // 后续执行 prepare 必失败，直到 .git_cache 分片按 7 天 TTL 清扫才自愈。
      // 语义对齐 executor-python `_unshallow_bare_repo`（execute.py:329-358）：
      // 加深与刷新拆开，加深只看 `shallow` 哨兵且 best-effort，刷新才是硬失败源。
      if (isShallowBareRepo(cacheDir)) {
        // ① 加深（仅在浅缓存上需要）：best-effort。并发下别的执行可能已经加深
        //    完成（本进程拿到哨兵快照后、命令执行前），或远端根本不支持加深——
        //    这些都不能让本次执行失败；checkout-miss 分支（下文）仍会兜住
        //    「ref 落在浅边界之外」的剩余情况。超时沿用加深命令的 120s 量级
        //    （与 python `_git_clone_timeout()` 首克隆预算、下方 checkout-miss
        //    的 unshallow 重试一致）。
        const deepen = await runGit(['-C', cacheDir, 'fetch', '--unshallow'], { timeout: 120_000, signal });
        // 取消语义优先于 best-effort：abort 必须照常抛，不能被 warn 分支吞掉。
        if (signal?.aborted) throw cancelled(dest);
        if (deepen.status !== 0) {
          logger.warn(
            `[git] fetch --unshallow on ${cacheDir} failed (best-effort, cache may already be complete): ${redactUrl(deepen.stderr.trim())}`,
          );
        }
      }
      // ② 刷新：无条件执行，且只有它失败才是真实错误（网络/权限问题仍要暴露——
      //    沿用旧行为：继续用陈旧缓存会让任务静默跑旧代码）。
      const r = await runGit(['-C', cacheDir, 'fetch', '--all'], { timeout: 60_000, signal });
      if (signal?.aborted) throw cancelled(dest);
      if (r.status !== 0) {
        // Continuing with a stale cache made tasks silently run old code.
        // P2-2（防御纵深）：同上，stderr 经 redactUrl 再拼接。
        throw new Error(`git fetch 执行失败：${redactUrl(r.stderr.trim())}`);
      }
    }
    // 只有真的跑过 clone/fetch 才登记新鲜度（发现 2 的第 2 层）。
    markFetchFresh(cacheDir, repoUrl, revision, now());
    logger.debug(
      `[git] cache ready ${cacheDir} (${redactUrl(repoUrl)}@${revision}, ttl=${ttlMs}ms)`,
    );
  }

  /**
   * 确保缓存可用且已刷新。返回本次是怎么来的：
   *   · `'fresh'` —— 命中 TTL 窗口，**零子进程**（探针+fetch 全跳过）；
   *   · `'fetched'` —— 真跑了一轮（自己是 leader 或复用了别人的飞行结果）。
   */
  async function ensureCacheFresh(
    repoUrl: string,
    revision: string,
    cacheDir: string,
    dest: string,
    signal: AbortSignal | undefined,
    ttlMs: number,
    now: () => number,
    force = false,
  ): Promise<'fresh' | 'fetched'> {
    // ① 短窗口新鲜度：HEAD 在盘 + 同 revision 且未过期 ⇒ 直接跳过整个探针+fetch。
    //    HEAD 存在性检查是纯 fs（0 子进程），缓存被删/被 quarantine 时立刻失效。
    if (!force && fs.existsSync(path.join(cacheDir, 'HEAD')) && isFetchFresh(cacheDir, revision, ttlMs, now())) {
      logger.debug(`[git] fetch window hit for ${cacheDir} (${redactUrl(repoUrl)}@${revision}) — skipping probe+fetch`);
      return 'fresh';
    }
    // ② single-flight：同仓并发只跑一轮「探针 + clone/加深/刷新」。job 内部再走
    //    gitOps 队列，保证刷新不与同仓 checkout / 另一轮刷新并发。
    for (let attempt = 0; ; attempt += 1) {
      const flight = runSingleFlight<void>(
        cacheDir,
        () => queueGitOps(cacheDir, () => refreshCacheLocked(repoUrl, revision, cacheDir, dest, signal, ttlMs, now)),
        {
          onSettled: ({ waiters }) => {
            if (waiters > 0) {
              logger.info(
                `[git] 同仓合并 ${waiters} 个等待者（${redactUrl(repoUrl)}@${revision} → ${cacheDir}）`,
              );
            }
          },
        },
      );
      try {
        await flight.promise;
        return 'fetched';
      } catch (err) {
        // leader 被 kill 打断共享飞行：错误会传播给所有等待者，但**别人的取消
        // 不该取消我**（kill 的语义只作用于目标执行）。本执行未被取消时重来一轮
        // ——此时表项已随 settle 清空，本执行通常就成了新的 leader。
        const cancelledOwner = cancelledBy(err);
        if (flight.shared && attempt === 0 && !signal?.aborted && cancelledOwner !== null) {
          logger.warn(
            `[git] 共享刷新被另一条执行（${cancelledOwner}）的取消打断；本执行未被取消，重新起一轮`,
          );
          continue;
        }
        throw err;
      }
    }
  }

  /** 把缓存里的 ref 导出到 dest（每个执行各自的工作目录）。**在 gitOps 队列内调用。** */
  async function exportWorkTree(
    cacheDir: string,
    ref: string,
    dest: string,
    signal?: AbortSignal,
  ): Promise<void> {
    fs.mkdirSync(dest, { recursive: true });
    // --work-tree + checkout exports files at the given ref to dest.
    const checkoutArgs = [`--git-dir=${cacheDir}`, `--work-tree=${dest}`, 'checkout', ref, '--', '.'];
    let r = await runGit(checkoutArgs, { timeout: 30_000, signal });
    if (signal?.aborted) throw deps.cancelledError(dest);
    if (r.status !== 0) {
      // O-13 parity（executor-python execute.py 的 checkout miss 处理）：冷缓存
      // 是 `--depth 1` 浅克隆，只含默认分支 tip——checkout 一个 tag/非默认分支/
      // 深提交会 miss。此前 node 侧直接抛错 → 非 tip ref 冷缓存首跑必失败，
      // 要等下一次部署把缓存暖热才恢复。
      // 与 python 侧同语义：缓存仍是 shallow 时 fetch --unshallow 加深一次
      // （best-effort，失败也继续重试 checkout），重试仍失败才抛（错误信息含
      // ref，便于区分「ref 真不存在」与「网络/缓存问题」）；缓存已是全量时
      // 不重试——ref 缺失是真实错误，重试只会白等。
      if (isShallowBareRepo(cacheDir)) {
        logger.warn(
          `[git] checkout ${ref} missed the shallow cache — fetching full history into ${cacheDir} and retrying once`,
        );
        await runGit(['-C', cacheDir, 'fetch', '--unshallow'], { timeout: 120_000, signal });
        if (signal?.aborted) throw deps.cancelledError(dest);
        r = await runGit(checkoutArgs, { timeout: 60_000, signal });
        if (signal?.aborted) throw deps.cancelledError(dest);
      }
    }
    if (r.status !== 0) throw new GitCheckoutError(`git checkout 执行失败（ref: ${ref}）：${redactUrl(r.stderr.trim())}`);
  }

  async function gitCheckoutTo(
    repoUrl: string,
    ref: string,
    dest: string,
    signal?: AbortSignal,
    options: GitCheckoutOptions = {},
  ): Promise<void> {
    const cacheDir = path.join(deps.workDir(), '.git_cache', repoDirName(repoUrl));
    const ttlMs = options.fetchTtlMs ?? resolveGitFetchTtlMs();
    const now = options.now ?? (() => Date.now());
    if (signal?.aborted) throw deps.cancelledError(dest);

    const mode = await ensureCacheFresh(repoUrl, ref, cacheDir, dest, signal, ttlMs, now);
    try {
      await queueGitOps(cacheDir, () => exportWorkTree(cacheDir, ref, dest, signal));
    } catch (err) {
      // 审计要求保留的「ref 不在本地 → 强制 fetch」后备（TTL 与「强制最新」的冲突
      // 就在这里收敛）：只有**本次确实复用了 TTL 窗口**才允许作废新鲜度、真跑一轮
      // 刷新再重试一次。已经真跑过 fetch 的情形不重试——否则「ref 真不存在」会变成
      // 双倍等待，且错误被掩盖成同一句话。
      if (mode !== 'fresh' || !(err instanceof GitCheckoutError) || signal?.aborted) throw err;
      forgetFetchFresh(cacheDir, ref);
      logger.info(
        `[git] TTL 窗口内 checkout 仍失败（ref ${ref}）——作废新鲜度并强制刷新后重试一次：${redactUrl(repoUrl)}`,
      );
      await ensureCacheFresh(repoUrl, ref, cacheDir, dest, signal, ttlMs, now, true);
      await queueGitOps(cacheDir, () => exportWorkTree(cacheDir, ref, dest, signal));
    }
  }

  return { gitCheckoutTo, resetState: resetGitCacheState };
}
