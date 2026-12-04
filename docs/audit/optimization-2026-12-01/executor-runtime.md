# 执行器运行时审计：性能、并发、可靠性（executor-node / executor-python / executor-desktop）

- 仓库：`/data/project/AutoCodeFlow`，分支 `develop`，HEAD `28f8f41d`，工作区干净
- 审计日期：2026-12-01
- 审计范围：`apps/executor-node`（execute/deploy/callback/logs/kill/bundle）、`apps/executor-python`（execute/scheduler/artifacts/dead-letter/git cache/venv/日志与磁盘 TTL）、`apps/executor-desktop`（main IPC、agent worker、journal、并发闸）、`packages/*-sdk` 的回调与 HTTP 客户端
- 性质：**只读审计**。未修改任何业务代码，未执行 git 写操作。唯一写入文件即本报告。
- 环境：Linux，git `2.53.0`，node `v26.13.1`，CodeGraph `1.6.4`（索引 3,379 文件 / 69,855 节点，`Index is up to date`）

## 验证级别声明（先读这一节再看结论）

| 标记 | 含义 | 本报告分布 |
|---|---|---|
| 【实测】 | 在本机真实执行了代码路径或微基准，附可复现命令 | 4 条（发现 1、2、3、8） |
| 【静态分析】 | 只读源码 / CodeGraph 逐字读取，未运行 | 4 条（发现 4、5、6、7） |
| 【估算】 | 由实测基线或代码路径外推，已注明外推依据 | 各条内分别标注 |

**覆盖边界（必须随结论一起上报）**

1. **`apps/executor-python` 的任何仓库测试都跑不了**：本机缺依赖（`python3 -c "import pydantic_settings"` → `ModuleNotFoundError`），按只读纪律未安装依赖。python 侧全部结论为【静态分析】，行号均经 CodeGraph / 逐段读取核对。
2. **`apps/executor-node` 的 jest 未跑**（按硬规则不跑全量）。node 侧的实测均为**直接 import 真实模块**（`ts-node`）后调用真实函数，不是内存替身，也不是单测。
3. **桌面端未做真机 UI 验证**：结论来自 main 进程源码 + 本机微基准，`ipc-handlers.ts` 的 handler 均为同步返回，阻塞推理由代码结构直接决定。

**已核查、判定为「当前不是缺陷」的清单**见文末第 9 节——下一轮审计请勿重复排查。

---

## 1. 结论汇总（8 条，按优先级）

| # | 优先级 | 位置 | 一句话 |
|---|---|---|---|
| 1 | **P0** | `executor-node/src/routes/execute.ts:216-235` | 同仓第 3 个执行起 `git fetch --all --unshallow` 在完整缓存上硬失败 → 该仓所有后续执行 prepare 必失败，最长 7 天 |
| 2 | **P1** | `execute.ts:147-161 / 172-178 / 210-235`；对照 `executor-python/routers/execute.py:428-430` | 同仓执行被单队列串行，且每个排队者都重跑一次 `rev-parse` + 全量 fetch（无结果合并）；python 侧锁还圈住了 checkout |
| 3 | **P1** | `executor-node/src/artifacts.ts:54-67 / 252-260`，调用点 `execute.ts:3342/3394`；`executor-python/artifacts.py:68-73` | 产物阶段同步 sha256 阻塞事件循环 1.5s+/2GB，且 20 个文件串行上传**都发生在终态回调之前** |
| 4 | **P1** | `executor-python/scheduler.py:614-615` | pull 循环顶部 `sleep(1)` 把派发吞吐钉死在 ~1 exec/s，与 `max_concurrent_tasks=10` 完全脱钩 |
| 5 | **P1** | `executor-python/routers/execute.py:3251 / 4414 / 4480` | 同 task 的排队者在 accept 时即占全局槽位 → 心跳谎报满载 → 该执行器对其它任务全局停派 |
| 6 | **P2** | `executor-node/src/process-rlimits.ts:98-106,131`；`executor-python/sandbox.py:151-157` | `RLIMIT_CPU = 墙钟超时 + 60`，并行/多子进程任务在墙钟超时前被 SIGKILL（默认 300s → 4 路并行≈90s 被杀） |
| 7 | **P2** | `execute.ts:115-122 / 450-453`，`file-logger.ts:659` | `.git_cache` 活跃分片保护用 `taskId` 比对 `repoDirName` 命名的目录，**永不命中** → TTL 清扫可删在用缓存 |
| 8 | **P2** | `executor-desktop/src/main/ipc-handlers.ts:360-364,393-404`，`log-tail-scan.ts:82-88`，`deploy.ts:1104` | `apps:log:read` 首读全量同步扫描**无上限**的 `app.log`（只在 daemon 启动时轮转）→ 主进程冻结；增量分支另有 `allocUnsafe(length)` 无上界 + 无进展重读 |

---

## 2. 发现 1（P0）：`git fetch --all --unshallow` 在完整 bare 缓存上是硬失败，同仓第 3 个执行起 100% 失败

**位置**：`apps/executor-node/src/routes/execute.ts:216-235`，关键行 `:228` 与 `:233`

```ts
    if (!fs.existsSync(path.join(cacheDir, 'HEAD'))) {
      fs.mkdirSync(cacheDir, { recursive: true });
      const r = await runCommand('git', ['clone', '--bare', '--depth', '1', repoUrl, cacheDir], { timeout: 120_000, signal });
      // ...
    } else {
      const r = await runCommand('git', ['-C', cacheDir, 'fetch', '--all', '--unshallow'], { timeout: 60_000, signal });
      if (signal?.aborted) throw new ExecutionCancelledError(dest);
      if (r.status !== 0) {
        throw new Error(`git fetch 执行失败：${redactUrl(r.stderr.trim())}`);
      }
    }
```

**触发条件**：任务带 `gitRepo`，且同一 `repoUrl` 在本执行器上发生第 **≥3** 次执行（顺序或并发均可）。链路是必然的：

1. 冷缓存：`clone --bare --depth 1`（`:218`）→ 缓存是 **shallow**（bare git-dir 内有 `shallow` 哨兵）；
2. 第 2 个执行：`fetch --all --unshallow` 成功 → 缓存被加深成**完整**仓库；
3. 第 3 个执行起：`git fetch --all --unshallow` 在完整仓库上返回 **128**，`fatal: 对于一个完整的仓库，参数 --unshallow 没有意义` → `r.status !== 0` → 抛错 → prepare 阶段失败 → 整条执行 failed。

**后果 / 量级（【实测】）**：该 `repoUrl` 上**所有**后续执行 prepare 阶段必失败（`failureReason=git_fetch_failed`），不是偶发抖动而是确定性故障。唯一自愈路径是 `.git_cache` 分片的 TTL 清扫（`file-logger.ts:321` `CLEANUP_TTL_DAYS = LOG_RETENTION_DAYS || 7`，`:593` 默认 7 天）→ **最长 7 天的持续故障窗口**。缓存按 `repoUrl` 跨 task 共享（`:209-210`），因此影响面是该仓库的**全部任务**，不是单个任务。

**实测记录（本机，真实函数 `gitCheckoutTo`，不是单测/替身）**

```text
run 1: OK  (40ms) files=a.txt
run 2: OK  (31ms) files=a.txt
run 3: FAIL (10ms) -> git fetch 执行失败：fatal: 对于一个完整的仓库，参数 --unshallow 没有意义
run 4: FAIL (11ms) -> git fetch 执行失败：fatal: 对于一个完整的仓库，参数 --unshallow 没有意义
```

并发形态更糟——冷缓存下**同批 4 条并发即失败 2 条**（第 1 条 clone，第 2 条的 fetch 把缓存加深，第 3、4 条当场失败）：

```text
ok  0 @66ms
ok  1 @156ms
fail 2 @168ms: git fetch 执行失败：fatal: 对于一个完整的仓库，参数 --unshallow 没有意义
fail 3 @176ms: git fetch 执行失败：fatal: 对于一个完整的仓库，参数 --unshallow 没有意义
```

**为什么 python 侧不受影响（单边回归，不是共享设计）**：`executor-python/routers/execute.py:329-358` 的 `_unshallow_bare_repo` 先做 `if not _is_shallow_bare_repo(cache_dir): return` 早退，且整体 `try/except CalledProcessError` **best-effort 吞掉**；刷新分支 `:620-627` 本身只跑 `fetch --all`（**不带** `--unshallow`）。node 侧把「加深」和「刷新」合并成一条命令且把非零退出当硬错误——这正是 python 注释里写明要避免的两种失效形态。

**最小修法**：`isShallowBareRepo`（`:193`，注释明确写着「据此触发 unshallow」）已经在文件里存在，只是没用在 refresh 分支：

```ts
    } else {
      // 只有浅缓存才需要加深；完整缓存上 --unshallow 是 git 的硬错误（exit 128）
      const deepen = isShallowBareRepo(cacheDir);
      const fetchArgs = deepen
        ? ['-C', cacheDir, 'fetch', '--all', '--unshallow']
        : ['-C', cacheDir, 'fetch', '--all'];
      const r = await runCommand('git', fetchArgs, { timeout: 60_000, signal });
      if (signal?.aborted) throw new ExecutionCancelledError(dest);
      if (r.status !== 0) throw new Error(`git fetch 执行失败：${redactUrl(r.stderr.trim())}`);
    }
```

（纵深可选：仍把「--unshallow 无意义」这一条 stderr 视为成功，与 python 的 best-effort 语义对齐。）

**验证命令**

```bash
# ① git 语义（不依赖仓库代码）
T=$(mktemp -d); cd "$T"; git init -q s; cd s; echo a>a.txt; git add -A
git -c user.email=a@b -c user.name=a commit -qm one
cd "$T"; git clone -q --bare --depth 1 "file://$T/s" cache.git
git -C cache.git fetch --all --unshallow; echo "run1=$?"   # 期望 0
git -C cache.git fetch --all --unshallow; echo "run2=$?"   # 期望 128

# ② 真实函数复现（4 条并发同仓；脚本见 /tmp/acf-bench.ts 同形，WORK_DIR 指到临时目录）
cd apps/executor-node
WORK_DIR=/tmp/acf-bench/work TS_NODE_PROJECT=tsconfig.json npx ts-node -T /tmp/acf-bench.ts same
# 期望修复前：ok/ok/fail/fail；修复后：ok/ok/ok/ok

# ③ 回归钉（单文件，非全量）
cd apps/executor-node && npx jest src/routes/execute.spec.ts -t 'git checkout'
```

**回归风险**：低。`isShallowBareRepo` 是纯文件存在性判定（`:193-195`），不引入新 I/O；`fetch --all` 在浅缓存上等价于旧行为的父集（旧代码 `--all --unshallow` 也含 `--all`）。唯一需要守住的是「checkout miss → 加深一次重试」这条既有分支（`:250-258`）不受影响——它已经自带 `isShallowBareRepo` 守卫。

**为什么现有测试没抓到**：`execute.spec.ts:1614-1702` 覆盖了并发串行化与 unshallow 重试，但全部 **mock 掉 `runCommand`**（断言 argv，不跑真 git），因此「真实 git 对完整仓库返回 128」这一事实从未进入断言。

---

## 3. 发现 2（P1）：同仓执行被单队列串行，且每个排队者都重跑一次探针 + 全量 fetch（无结果合并）

**位置**：`apps/executor-node/src/routes/execute.ts:147-161`（`queueGitCheckout`）、`:172-178`（`isBareGitRepo` 探针）、`:209-235`（每次执行都走一遍）

```ts
const gitCacheQueues = new Map<string, Promise<unknown>>();

function queueGitCheckout<T>(cacheKey: string, job: () => Promise<T>): Promise<T> {
  const prev = gitCacheQueues.get(cacheKey) ?? Promise.resolve();
  const run = prev.then(job, job);
  const tail = run.then(() => undefined, () => undefined);
  gitCacheQueues.set(cacheKey, tail);
  // ...
}
```

```ts
async function isBareGitRepo(cacheDir: string, signal?: AbortSignal): Promise<boolean> {
  if (!fs.existsSync(path.join(cacheDir, 'HEAD'))) return false;
  const probe = await runCommand('git', ['-C', cacheDir, 'rev-parse', '--is-bare-repository'], { timeout: 15_000, signal });
  return probe.status === 0 && probe.stdout.trim() === 'true';
}
```

**触发条件**：同一 `repoUrl` 有 ≥2 条并发执行（同 task 或不同 task 均会撞——队列键是 `cacheDir`，跨 task 共享）。

**后果 / 量级**：队列只做**互斥**，不做**结果复用**。每个执行都要付：1 次 `rev-parse` 子进程 + 1 次 `fetch --all`（网络往返）。因此同仓 N 并发时 prepare 阶段 wall ≈ N × (probe + fetch + checkout)，**与并发度无关**。

**【实测】① git 子进程计数**（用 PATH shim 记录每次 git 调用，4 条并发同仓冷缓存）：

```text
=== git invocations (9) ===
  3  -C <cache>/src1-121fa4020eb1 rev-parse --is-bare-repository
  3  -C <cache>/src1-121fa4020eb1 fetch --all --unshallow
  1  clone --bare --depth 1 <repo> <cache>/src1-121fa4020eb1
  1  --git-dir=<cache> --work-tree=<dest0> checkout main -- .
  1  --git-dir=<cache> --work-tree=<dest1> checkout main -- .
```

4 个执行 → 3 次探针 + 3 次 fetch（其中 2 次按发现 1 失败）。每次 fetch 都与上一次**完全相同**，没有任何合并。

**【实测】② 串行化代价**：同仓 4 并发 wall **176ms / 230ms**；4 个**不同**仓并发 wall **63ms**。本地 `file://` 远端下 fetch 几乎免费，仍有 2.8–3.7× 放大。

**【估算】生产量级**：真实远端单次 fetch（DNS + TLS + ref 协商 + pack）按 100–1000ms 计，N=10 同仓并发 ⇒ 仅 git 阶段 1–10s 串行；且这些时间全部发生在 **accept 已占全局并发槽之后**（`:602` `Atomics.add`），槽位被准备阶段吞掉，心跳里的 `runningTaskCount` 同步虚高。

**同族问题（`executor-python` 侧，【静态分析】）**：`routers/execute.py:428-430`

```python
    with _get_git_cache_lock(str(cache_dir)):
        with file_lock.file_lock(_git_cache_lock_path(cache_dir)):
            _git_checkout_to_locked(repo_url, cache_dir, ref, dest)
```

`_git_checkout_to_locked`（`:593-660`）把 `dest.mkdir` + `git checkout ref -- .` 也包在锁内，而 `git_checkout_to` 自己的 docstring（`:418-421`）明写「the final checkout (`--work-tree` export) only reads the cache and is left outside the critical section」——**注释与实现直接矛盾**。大仓导出数万文件可达数秒，全部计入临界区。另外 `:620-627` 每次执行都跑一次全量 `fetch --all`，与 node 侧同一问题。

**最小修法**

1. node：在 `queueGitCheckout` 之上加**代内去重**——为每个 `cacheDir` 记录 `lastFetchAt`，同一 cacheKey 在窗口（建议 30s，可配）内已完成过成功 fetch 则跳过 fetch，只做探针 + checkout。git 对象库是追加安全的，同代内跳过 fetch 不会读到半写对象。
2. node：把探针成本降到 0——`git -C cache cat-file -e <ref>^{commit}` 命中即说明 ref 已在本地，直接跳过整个 fetch（也能顺手修掉发现 1 的失败面）。
3. python：把 `dest.mkdir` + `checkout` 移到两把锁**之外**（回到 docstring 声明的位置）；此改动的前提是 `_quarantine_broken_cache` 与 clone 失败清理不能与 checkout 并发删目录，建议 quarantine 走 rename 后延迟回收（现有 flock 已覆盖 fetch 侧）。

**验证命令**

```bash
# node：git 子进程计数（PATH shim 记录，见 /tmp/acf-bench/bin/git）
mkdir -p /tmp/shim && printf '#!/bin/bash\necho "$*" >> /tmp/git-calls.log\nexec /usr/bin/git "$@"\n' > /tmp/shim/git
chmod +x /tmp/shim/git
: > /tmp/git-calls.log
PATH=/tmp/shim:$PATH WORK_DIR=/tmp/acf-bench/work TS_NODE_PROJECT=tsconfig.json \
  npx ts-node -T /tmp/acf-bench.ts same
grep -c 'fetch --all' /tmp/git-calls.log    # 修复前 = 执行数-1；修复后 = 1

# python：证明 checkout 在锁内（两条同仓执行的 "Checking out" 与 checkout 完成时间不交错即为串行）
grep -E 'Checking out .* to ' /var/log/autocf-executor/executor.log | tail -20
```

**回归风险**：中。「跳过 fetch」会让远端新增的 commit 延迟到窗口结束才可见——必须保留「ref 不在本地 → 强制 fetch」的后备路径，否则 checkout miss 分支（`:250-258`）会把「远端刚推的新 commit」误判为「ref 不存在」。python 侧把 checkout 移出锁的风险：`_quarantine_broken_cache` 只在持锁时执行（`:613-615`），移出后需保证 checkout 期间不会发生 quarantine（读锁 + 写锁，或 rename-then-defer-reclaim）。

---

## 4. 发现 3（P1）：产物阶段同步 sha256 阻塞事件循环，20 个文件串行上传全部发生在终态回调之前

**位置（node）**：`apps/executor-node/src/artifacts.ts:54-67`、`:99`、`:252-260`；调用点 `routes/execute.ts:3342` 与 `:3394`

```ts
function sha256OfFile(file: string): string {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let n: number;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      h.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}
```

```ts
  for (const item of items) {                       // :252 串行，单文件超时 60s（:179）
    const ok = await uploadOne(primary, executionId, item, effectiveToken);
    if (ok) manifest.push({ name: item.name, size: item.size, sha256: item.sha256 });
  }
```

```ts
    pushCallback({                                   // execute.ts:3332
      // ...
      artifacts: isExecutorShuttingDown() ? undefined : await collectTerminalArtifacts(executionId, workDir),  // :3342
    });
```

**位置（python，同族）**：`apps/executor-python/artifacts.py:68-73`（`_sha256_of` 同步读）；`routers/execute.py:4508` 的 `await gather_artifacts_for_callback(...)`——函数是 `async def`，但内部 `collect_artifacts(...)` 是**同步调用**，只有随后的 PUT 真 await。两侧都在**终态回调发送之前**完成产物阶段。

**触发条件**：任务把产物写进 `<workDir>/artifacts/`（FEAT-05 的推荐路径）。上限 `MAX_ARTIFACT_COUNT=20`、`MAX_ARTIFACT_SIZE=100MB`（`artifacts.ts:24-25`）⇒ 单次最多 2GB 需要哈希。

**后果 / 量级**

- **【实测】事件循环被剥夺**：20×100MB=2GB，`collectArtifacts` 全程 **1513ms**，同期 10ms 定时器只跑了 **19 拍**（应有约 151 拍）→ 约 87% 的墙钟时间里事件循环无法调度任何回调。node 执行器是**单线程**：这 1.5s 内**所有**并发任务（默认 `MAX_CONCURRENT_TASKS=10`）的 stdout/stderr 处理、kill 端点响应、心跳上报、回调队列 flush 全部停摆。
- **【实测基线】哈希吞吐**：python 侧 `hashlib.sha256` 微基准 1859 MB/s（纯 CPU）→ 2GB 对应约 1.1s CPU，叠加冷盘读取则 4–10s 量级。
- **【估算】终态回调延迟**：20 个文件**串行**上传（`:252`），单文件 `AbortSignal.timeout(60_000)`（`:179`）且失败还会跨 admin URL failover 重试。内网正常情况 ≈ 20 × 0.2–2s = **4–40s**；admin 慢/不可达时上界为 20 × 60s × 尝试次数。这整段时间里 admin 侧的 execution 行仍是 `running`，stale sweep 有把「其实已经跑完、正在传产物」的执行判成超时/失联的风险，并弱化 killed/timeout 的分类证据。

**最小修法**

1. 把哈希异步化（最低成本、收益最大的一处）：`sha256OfFile` 改为 `fs.promises.read` 分块 + `crypto.createHash`，或在 node 侧用 `worker_threads`/`execFile` 做一次；python 侧一行：`items = await asyncio.to_thread(collect_artifacts, Path(work_dir))`（与 `disk_cleanup_task` 里 `await asyncio.to_thread(cleanup_work_dir)` 完全同款写法）。
2. 上传并发化 + 整体 deadline：并发 4，外层 `Promise.race` 给 15s 预算（量级对齐 `CALLBACK_DRAIN_TIMEOUT_MS=10_000`，`callback.ts:135`），超预算只发已成功的清单。
3. 更彻底（改动面大、需 admin 配合）：先推终态回调，产物清单随后单独补一次 manifest 上报。

**验证命令**

```bash
# ① 事件循环剥夺的量化（脚本 /tmp/acf-sha2.ts：造 20×100MB，统计 collectArtifacts 期间的定时器拍数）
cd apps/executor-node
WORK_DIR=/tmp/acf-sha/work TS_NODE_PROJECT=tsconfig.json npx ts-node -T /tmp/acf-sha2.ts
# 修复前：collectArtifacts: 20 files in ~1400-1600ms; ticks = 19 (expected ~150)
# 修复后（异步化）：ticks 应接近 expected

# ② 终态回调被推后的取证（真实执行器上比对两个时间戳）
grep -E 'artifacts: 已上传|callback.*(success|failed)' /var/log/autocf-executor/executor.log | tail -20

# ③ 单文件回归
cd apps/executor-node && npx jest src/artifacts.spec.ts src/__tests__/artifacts-streaming.spec.ts
cd apps/executor-python && python -m pytest tests/test_artifacts.py -q   # 需先装依赖
```

**回归风险**：低（哈希线程化是纯函数搬移；上传并发化需保序写入 manifest 数组以便与既有断言对齐）。注意 `MAX_ARTIFACT_COUNT` 的截断依赖 `readdirSync().sort()` 顺序，线程化不影响排序。

---

## 5. 发现 4（P1）：pull 循环顶部 `sleep(1)` 把派发吞吐钉死在 ~1 exec/s

**位置**：`apps/executor-python/scheduler.py:614-615`（循环体首行），单协程启动点 `main.py:231` `asyncio.create_task(pull_task())`

```python
    while True:
        await asyncio.sleep(1)
        # E-01: 预留标记——True 期间本协程持有且仅持有一个账本槽位；
        reserved = False
        try:
            if try_reserve_running_slot():
                # ...
```

**触发条件**：`EXECUTOR_PULL_MODE=true`（面向无入向可达性的执行器，也是 desktop 的默认形态），且 admin 侧有派发积压。

**后果 / 量级（【静态分析】+【估算】）**：整个仓库只起**一个** `pull_task()` 协程；每轮只 `try_reserve_running_slot()` 一个槽位、发一次长轮询。`sleep(1)` 在 `try` **之前**，因此**刚领到任务的那一轮也要睡满 1s**。派发速率上限 = 1/(1s + RTT) ≈ **0.9 exec/s**，而 `max_concurrent_tasks` 默认 10（`config.py:163`）——短任务场景约 10× 欠载；任务越短浪费越大，执行器永远跑不满槽位。全部测试中没有任何 pull 循环节拍用例（`tests/test_scheduler.py` 只覆盖心跳/预留上报）。

**最小修法**

1. 把 `await asyncio.sleep(1)` 从循环顶部移到「本轮没领到任务」的出口（`data.get('task')` 为空、或 `continue` 之前），领到任务的轮次立刻进入下一轮。
2. 空轮退避改为 0.05s 起步的短退避，避免与修法 1 组合出热循环。

**验证命令**

```bash
# 领取节奏取证：60s 窗口内相邻两次领取的间隔长期 >=1s 即为缺陷
grep -o '^[0-9-]*T[0-9:]*.*Pulled execution' /var/log/autocf-executor/executor.log \
  | awk '{print $1}' | tail -60 | python3 -c "import sys,datetime as d;\
ts=[d.datetime.fromisoformat(l.strip()) for l in sys.stdin];\
print(sorted(round((b-a).total_seconds(),2) for a,b in zip(ts,ts[1:]))[:10])"
# 修复后：满载时应出现 < 1.0 的间隔（RTT 量级）

# 单文件回归（需先装依赖）
cd apps/executor-python && python -m pytest tests/test_scheduler.py -q
```

**回归风险**：中。`sleep(1)` 同时承担「admin 不可达时避免空转」的限速职责，移到空轮路径后必须同时落地修法 2（空轮退避），否则 `request_with_self_heal` 异常 → `finally` 释放预留 → 立即下一轮会形成无退避热循环（1 请求/秒 → 数百请求/秒）。

---

## 6. 发现 5（P1）：同 task 排队者在 accept 时即占全局槽位 → 心跳谎报满载 → 该执行器全局停派

**位置**：`apps/executor-python/routers/execute.py:3251`（accept 即计数）、`:4414`（等 per-task 锁）、`:4480`（锁内 finally 才归还）

```python
    if not slot_pre_reserved:
        # E-01: 预留模式下跳过——调用方已占位（预留即正式占用），再计数即
        # 双计；完成路径的 decrement_running 归还的就是那一个预留槽位。
        sched.increment_running()
    bg_task = asyncio.create_task(_run_and_callback(req, entry))
```

```python
        async with _get_task_lock(task_id):
            try:
                result = await run_task(req, entry)
            # ...
            finally:
                if entry is not None and entry.slot_released:
                    pass
                else:
                    if entry is not None:
                        entry.slot_released = True
                    sched.decrement_running()
```

**触发条件**：同一 `task_id` 有 ≥2 条执行并发抵达。`accept_execution` 只校验 `get_running_count() >= max_concurrent_tasks`（`:3042` 附近），**不区分「等待中」与「运行中」**。cron 任务一次慢跑造成积压、或 admin 的 429→重试链重复派发，都能触发。

**后果 / 量级（【静态分析】+【估算】）**：第 2..N 条全部 accept 成功、`increment_running()` 成功，然后阻塞在 `_get_task_lock`。心跳上报的 `runningTaskCount` 取 `get_running_count()` → **10 条同 task 排队即可让执行器对 admin 谎报满载**，`pull_free_slots()` 归零，admin 停止向该执行器派发**任何**其它任务（含秒级短任务），直到队首跑完。空占时长 = 前驱的完整 `run_task`（git ≤120s + fetch ≤60s + checkout ≤60s + venv ≤120s + pip ≤300s + 任务本体 ≤ `timeoutSeconds`，最高 86400s）。

**为什么现有测试没抓到**：`tests/test_concurrency.py:59` 的串行化用例直接调 `_run_and_callback`，**绕过了 accept**，槽位账本的这个缺陷从未进入断言。

**最小修法**

1. 首选（不动释放路径）：增加独立 `waiting_count` 账本——在 `_get_task_lock` 前后 +1/−1，心跳的 `runningTaskCount` 与 `pull_free_slots` 改用 `running_count - waiting_count`。释放路径（kill 端点 `entry.slot_released`、pull 预留 `slot_pre_reserved`、停机 `fail_prepare_stage_executions_on_shutdown`）零改动。
2. 次选：把 `increment_running()` 移到 `_run_and_callback` **拿到锁之后**；但这会破坏「预留即正式占用」的 E-01 语义，回归风险高。
3. 附加：等待超过阈值（如 60s）的排队者直接回 `failed(queue_timeout)`，避免整段 `timeoutSeconds` 空占。

**验证命令**

```bash
# ① 心跳自报数 vs 真实进程数（缺陷下可差出 N-1）
curl -s http://127.0.0.1:8080/health | python3 -m json.tool | grep -i runningTaskCount
ps -eo pid,cmd | grep -c '[t]ask_launcher'

# ② 复现：同 taskId 打 12 条 60s 任务，观察是否出现「已达上限」且只有 1 个任务进程
for i in $(seq 1 12); do curl -s -XPOST http://127.0.0.1:8080/execute \
  -H 'content-type: application/json' \
  -d "{\"executionId\":\"probe-$i\",\"task\":{\"id\":\"probe-same-task\",\"entrypoint\":\"main.py\",\"timeoutSeconds\":60}}" & done
grep -c 'Executor is at capacity' /var/log/autocf-executor/executor.log

# ③ 单文件回归
cd apps/executor-python && python -m pytest tests/test_concurrency.py -q
```

**回归风险**：高（若采用修法 2）。建议采用修法 1，只影响上报与派发决策，不触碰既有释放语义。

---

## 7. 发现 6（P2）：`RLIMIT_CPU = 墙钟超时 + 60`，并行/多子进程任务在墙钟超时前被 SIGKILL

**位置（node）**：`apps/executor-node/src/process-rlimits.ts:98-106`、`:131`
**位置（python）**：`apps/executor-python/sandbox.py:151-157`（`limits['RLIMIT_CPU'] = (cpu, cpu + 10)`）

```ts
  const configuredCpu = config.taskCpuLimitSeconds;
  const cpu =
    configuredCpu > 0
      ? configuredCpu
      : timeoutSec && Number.isFinite(timeoutSec)
        ? Math.ceil(timeoutSec) + 60
        : 0;
  if (cpu > 0) {
    // ulimit -t 同时设软/硬；任务超时 kill 先到场，这里是防它失效的第二道保险。
    statements.push(`ulimit -t ${cpu} >/dev/null 2>&1`);
  }
```

**触发条件**：任务内部有并行工作器（`make -jN`、多线程池、`node --max-old-space` 之外的 worker、pytest-xdist、`npm run build` 的并行压缩等）。默认 `TASK_TIMEOUT_SECONDS=300`（`config.ts:192-194`）→ `cpu = 360`；`TASK_CPU_LIMIT_SECONDS` 默认 0（`config.ts:492-496`）即走这条回落。

**后果 / 量级（【静态分析】+【估算】）**：Linux 的 `RLIMIT_CPU` 是按**进程累计 CPU 秒**计量，并且包含已 `wait` 的子进程 CPU——`fork/exec` 型并行工作器（make/npm/多进程 build）同样计入。于是：

- 4 路并行、CPU-bound 的任务在 **~90s 墙钟**就耗尽 360 CPU 秒被内核 SIGKILL，而墙钟预算还有 210s；
- 实际可用墙钟 ≈ `(timeout + 60) / 有效并行度`。并行度越高，误杀越早、越"莫名其妙"。
- 归因也被带偏：SIGKILL 经 `describeProcessExit`（`execute.ts:3510-3535`）产出「进程被信号 SIGKILL 终止（…常见原因是内核 OOM killer、执行器超时/停机树杀…）」，把「CPU 配额用尽」指向了内存/超时——而真正原因（ulimit -t）在执行器日志里一行都没有。

**最小修法**

1. CPU 预算改为 `(timeout + 60) × min(并行度上限, 4)`（或直接 `timeout × 4`），把「第二道保险」留在真正失控（死循环）的任务上，而不误伤并行工作负载；
2. 或在超出 CPU 上限被 SIGKILL 时补一条可识别信号：包装脚本里 `trap`/`ulimit -t` 后接 `echo` 标记（POSIX 下 SIGXCPU 先到，可捕获），让日志能区分「CPU 配额」与「OOM/树杀」；
3. 最保守：默认**不设** `RLIMIT_CPU`，只保留墙钟定时器 + 内存看门狗（`memory-watchdog.ts` 已覆盖 OOM 面），仅在显式配置 `TASK_CPU_LIMIT_SECONDS` 时启用。

**验证命令**

```bash
# 造一个 4 线程忙循环任务，timeout=300，观察是否在 ~90s 被杀
cat > /tmp/burn.py <<'PY'
import threading, time
def spin():
    while True: pass
for _ in range(4):
    t = threading.Thread(target=spin); t.daemon = True; t.start()
time.sleep(300)
PY
curl -s -XPOST http://127.0.0.1:8080/execute -H 'content-type: application/json' \
  -d '{"executionId":"cpu-limit-probe","task":{"id":"cpu-limit-probe","runtime":"python","entrypoint":"burn.py","timeoutSeconds":300}}'
# 期望（缺陷存在）：~90s 收到 failed，errorMessage 含 "进程被信号 SIGKILL 终止"
# 期望（修复后）：跑到 300s 收到 timeout

# 对照 python 侧同一实验（sandbox.py 走 launcher 的 setrlimit，行为一致）
```

**回归风险**：低。放宽上限只减少误杀；唯一代价是真正死循环的任务会多烧 CPU 直到墙钟定时器介入（而墙钟定时器本来就存在，`runProcess` 的 `setTimeout` + `killProcessTree`）。

### 2026-12-01 实测更正（本节修正上文的两条机制描述，结论不变）

修复落地时（CPU 上限改为「墙钟 × 4 + 60s」，两侧统一）做了真实 spawn 复核，结果与上文的两处机制描述不符，以实测为准：

**(a) 上文给出的复现脚本不触发该缺陷。** 该脚本用纯 python `threading` 起 4 个忙等线程；CPython 的 GIL 让纯 python 线程只能吃满约 1 个核，进程累计 CPU ≈ 墙钟 × 1，`ulimit -t 360` 在 300s 墙钟内撞不到，任务照旧活到墙钟。它可以作为「CPU 上限没生效」的对照，但**不能**当作误杀的反证。

**(b) 真正受影响的形态是「单进程多线程真并行」。** `RLIMIT_CPU` 按**本进程自身（含其全部线程）**累计消耗的 CPU 秒计量：一个进程在 P 个核上真并行跑 1 秒墙钟 = P 秒 CPU。典型来源是 node `worker_threads`、OpenMP（`-fopenmp` 编译产物）、JVM（GC/JIT 线程）、native 线程池（多线程 zstd/lz4、numpy 大矩阵）。上文「并行度越高误杀越早」的定性成立，只是载体是线程而不是子进程。

**(c) `RLIMIT_CPU` 不包含已 wait 的子进程 CPU。** `/proc/<pid>/stat` 的 `cutime`/`cstime` 确实会增长，但内核的 CPU 定时器只在本进程 `utime + stime` 上触发。因此 `make -j4` / `pytest-xdist -n4` 这类 **fork/exec 并行不会被并行度放大**——每个子进程各自继承同一上限、按单进程计费。上文「包含已 wait 的子进程 CPU（……同样计入）」一句不成立。

实测记录（真实 spawn，经两侧真实包装路径：node 走 `/bin/sh -c 'ulimit -t N; …'`，python 走 `task_launcher.py`）：

| 实验 | 旧口径 | 新口径 |
|---|---|---|
| node `worker_threads` ×4 忙等，墙钟 30s | `ulimit -t 30` → **7.5s** 被 SIGKILL（恰为 30/4） | `ulimit -t 180` → 活到 30s 墙钟，由墙钟 kill 收尾 |
| 4 路 fork/exec 子进程累计烧到 78 CPU 秒，父进程上限 40s | 父进程活到墙钟（子进程 CPU 不计入父） | 同（不变量不受影响） |
| 纯 python `threading` ×4（上文原复现脚本） | 活到墙钟（GIL，约 1×） | 同 |

**(d) 落地公式与实现位置。** 两侧同公式、同默认值、同 env 名：

```text
cpuLimit = ceil(wallTimeoutSec) × CPU_CONCURRENCY_ALLOWANCE + CPU_LIMIT_MARGIN_SECONDS
默认 4 / 60  →  TASK_TIMEOUT_SECONDS=300 → 1260 CPU 秒（旧口径 360）
env 旋钮: TASK_CPU_CONCURRENCY_ALLOWANCE / TASK_CPU_LIMIT_MARGIN_SECONDS
显式 TASK_CPU_LIMIT_SECONDS / task_cpu_limit_seconds 仍最高优先（收紧上限的逃生舱）
timeout <= 0（不限时）→ 不施加 CPU 上限（既有语义不变）
```

实现：`apps/executor-node/src/process-rlimits.ts` 的 `deriveCpuLimitSeconds`、`apps/executor-python/sandbox.py` 的 `derive_cpu_limit_seconds`；墙钟 kill 路径与进程组语义未改动，win32 分支保持既有行为。定向用例与反证（旧公式在同一条不变量下必须为红）见 `apps/executor-node/src/process-rlimits.spec.ts` 与 `apps/executor-python/tests/test_sandbox.py`。

### prepare 阶段 CPU 兜底随之放宽：风险评估（不阻塞发布，无需改代码）

`_prepare_rlimit_limits(_git_clone_timeout())` 只按**最长**阶段取值，clone / fetch / checkout 三个阶段共用同一份 limits，因此 git 侧的 CPU 兜底变为：clone `120 × 4 + 60 = 540s`（旧 180s）、fetch `60 × 4 + 60 = 300s`、checkout `30 × 4 + 60 = 180s`；uv/pip 安装走 `_prepare_rlimit_limits(timeout_seconds)`，按自身墙钟同样放大（默认约 300s → 1260s）。

- **仍受墙钟约束**：是，且是第一顺位。每个 prepare 子进程都有自己的 `timeout=`（clone 120s / fetch 60s / checkout 30–60s / uv 阶段超时），超时走 `_kill_process_tree_sync` 树杀；rlimit 只是第二道保险。
- **不会被并行度放大**：git 是单进程 I/O 型，按单进程计费（见更正 c），540s 在 120s 墙钟内不可达——除非墙钟超时机制完全失效，而那正是这条保险要覆盖的场景。
- **结论**：不需要单独收紧。放宽只影响「墙钟失效 + 子进程死循环」这一条路径上的天花板（180s → 540s），不改变任何正常/超时路径的判定。
- **若要更紧的天花板**：显式配 `TASK_CPU_LIMIT_SECONDS` / `task_cpu_limit_seconds`（两侧同名，一次生效于任务与 prepare）。注意该值低于「任务墙钟 × 并行度」时会重新引入本次修复的误杀，属反向取舍，不建议在默认部署里配；真正要压 CPU 应压容器 `cpus` 配额。

---

## 8. 发现 7（P2）：`.git_cache` 活跃分片保护永不命中，TTL 清扫可删除正在使用的缓存

**位置**：`apps/executor-node/src/routes/execute.ts:115-122`（分片命名）、`:450-453`（保护集内容）、`apps/executor-node/src/file-logger.ts:658-659`（保护判定）

```ts
function repoDirName(repoUrl: string): string {
  const base = repoUrl.replace(/\/$/, '').split('/').pop() ?? 'repo';
  const cleaned = base.replace(/\.git$/, '').replace(/[^a-zA-Z0-9_.-]/g, '_');
  const hash = crypto.createHash('sha256').update(repoUrl).digest('hex').slice(0, 12);
  return `${cleaned}-${hash}`;          // 例：src1-121fa4020eb1
}
```

```ts
export function listActiveTaskIds(): string[] {
  return [...new Set([...liveExecutions.values()].map((e) => e.taskId))];   // 例：["t1"]
}
```

```ts
      for (const sub of subEntries) {
        // E-08: 活跃分片保护——taskId 命中的 .git_cache/.node_modules 子目录保留。
        if (sub.isDirectory() && activeTaskIds.has(sub.name)) continue;
```

**触发条件**：`cleanupWorkDir` 的 TTL 清扫（`startWorkDirCleanup`，`:820`，`CLEANUP_TTL_DAYS` 默认 7 天）遍历 `.git_cache/` 时，某个分片 `mtime` 超过 cutoff。

**后果 / 量级（【静态分析】）**：`.node_modules/<taskId>` 的保护**有效**（目录名就是 taskId），但 `.git_cache/<repoDirName>` 的目录名是 `<repoBaseName>-<sha12>`，与 `taskId` 集合在结构上**不可能相等** ⇒ 注释声明的 E-08 保护对 `.git_cache` **完全失效**。叠加发现 1：失败路径不刷新缓存 `mtime`（fetch 抛错就没有写），于是「超期但此刻正在被 checkout 使用」的形态是常态而非边界。此时 `removePath` 删掉 bare git-dir 会导致在飞的 `git --work-tree=... checkout` 失败或产出残缺文件树（任务以一个毫无线索的退出码失败）。

**最小修法**：给 `ActiveWorkdirSet`（`file-logger.ts:401`）增加 `gitCacheDirNames: Set<string>`，由 execute.ts 从 `liveExecutions` 的 `gitRepo` 派生 `repoDirName()` 填入——与 `venvDirNames`（已有，`:376-378`、`:452-462`）完全同款的「单一派生点」纪律；清扫侧按目录分别取集合（`.git_cache` → `gitCacheDirNames`，`.node_modules` → `taskIds`）。

**验证命令**

```bash
# ① 命名口径不可能相等（一行证明）
node -e 'const c=require("crypto");const u="https://g/h/a.git";
const n=u.replace(/\/$/,"").split("/").pop().replace(/\.git$/,"").replace(/[^a-zA-Z0-9_.-]/g,"_")+"-"+c.createHash("sha256").update(u).digest("hex").slice(0,12);
console.log("cache shard:",n," taskId:",["t1","a"].join("|"), "equal?", n==="t1")'

# ② 真实目录对照
ls "$WORK_DIR/.git_cache"; curl -s http://127.0.0.1:8080/health | python3 -m json.tool | grep -A5 runningExecutionIds

# ③ 单文件回归
cd apps/executor-node && npx jest src/file-logger.spec.ts -t 'cleanup'
```

**回归风险**：低。新增集合在 provider 未提供时按「fail-safe 不删」处理（与 `venvDirNames` 一致），不会误删。

---

## 9. 发现 8（P2）：`apps:log:read` 首读全量同步扫描无上限 `app.log`，主进程冻结

**位置**：`apps/executor-desktop/src/main/ipc-handlers.ts:360-364`、`:393-404`；`apps/executor-desktop/src/main/log-tail-scan.ts:82-88`；轮转只在启动时发生：`apps/executor-node/src/routes/deploy.ts:1104`

```ts
    if (fromLine === 0 && (freshCursor || cursor.totalLines === 0)) {
      const scan = scanLogTail(filePath);
      if (scan) {
        cursor.offset = scan.consumedBytes;
        cursor.totalLines = scan.totalLines;
        return { lines: scan.lines, totalLines: scan.totalLines, truncated: scan.truncated };
      }
    }
```

```ts
    while (pos < size) {
      const read = fs.readSync(fd, buf, 0, Math.min(buf.length, size - pos), pos);
      if (read <= 0) break;
      pos += read;
      const text = carry + decoder.write(buf.subarray(0, read));
      const parts = text.split('\n');
```

```ts
  // E-12: append-only app.log 此前无上限无限增长。启动新进程前，若旧 app.log
  // 已超阈值则轮转（app.log → .1 → .2 → .3，最旧丢弃），本轮从干净的 app.log 起写。
  rotateAppLogIfNeeded(logFile);
```

**触发条件**：常驻 daemon（长期运行的应用/scheduled）的 `app.log` 从不重启 ⇒ **永不轮转**；用户打开「应用 → 日志」（`AppsPage` 初次挂载 `fetchLogs(0)`）、游标被 LRU（上限 64 条）驱逐后下一次轮询、或任何刷新，都会走 `scanLogTail` 全量扫描。任务日志侧有 `MAX_LOG_FILE_BYTES = 64MB`（`file-logger.ts:114`）兜底，**`app.log` 是唯一没有这层上限的日志面**。

**后果 / 量级（【实测】基线 +【估算】外推）**

- **【实测】** 顺序 `readSync`：347MB / 290ms ≈ **1198 MB/s**（page cache 命中）；
- **【实测】** 64MB（约 554,618 行，行长 ~120B）按 `:82-97` 同形循环解析：**117ms**（同时测了摊销 `slice` 版 = 28ms ⇒ 瓶颈是解析本身，不是 `shift`）；
- **【估算】** 1GB ≈ 0.85s I/O + 1.9s 解析 ≈ **2.7s 同步阻塞**；5GB ≈ 13s。handler 是同步返回值（`ipcMain.handle` 无法让出事件循环），阻塞期间 UI 渲染、托盘、本地 agent 心跳、**全部** IPC 一起停。`workDir` 若在网络盘/机械盘，I/O 项按吞吐放大数倍。

**同处第二个缺口（`:393-404`）**：增量分支 `const length = size - cursor.offset;` 后直接 `Buffer.allocUnsafe(length)`，**无任何上界**；且 `lastNl === -1`（尾部是尚未落盘的超长单行，如大 JSON/base64 dump）时**直接返回且不推进 `cursor.offset`** ⇒ 下一次轮询把同一整段重新 `alloc` + 读 + 解码 + `lastIndexOf` 后丢弃，每 1.5–2s 重复一次直到该行落盘。单次 churn ≈ 3–4×N（buffer + 字符串 + slice 副本 + split 行串）；N=50MB 时单次 150–200MB 瞬时堆增长。

**最小修法**

1. 扫描异步化（语义零变化）：`scanLogTailAsync` —— `await fs.promises.read` 分块 1MB + 每块 `await new Promise(r => setImmediate(r))`，`log:read` / `apps:log:read` 改成 `async` handler（`log:read` 的调用方本来就在 `await`）。
2. 或加硬闸：`size > 32MB` 时只扫尾部 N 字节，`totalLines` 按平均行长估算并置 `truncated`（注意：这会改变渲染层「全局行号 = totalLines - lines.length」的换算，`log-read-classify.ts` / `AppsPage.tsx:167` 需同步）。
3. 增量分支：`const length = Math.min(size - cursor.offset, LOG_INCREMENTAL_MAX_BYTES /* 4MB */);`，并在 `lastNl === -1 && length < size - cursor.offset` 时把 `cursor.offset` 推进到「size − 尾部窗口」并返回 `truncated`——消除无进展重读。
4. 部署侧：`rotateAppLogIfNeeded` 不应只在 spawn 时跑，应挂在 `logStream` 的字节累计上（写满 N MB 就轮转），从源头给 `app.log` 一个上界。

**验证命令**

```bash
# ① 现场计时（只读，任何大 app.log 均可）
node -e 'const fs=require("fs"),f=process.argv[1],t=Date.now();const fd=fs.openSync(f,"r");
const s=fs.fstatSync(fd).size,b=Buffer.allocUnsafe(1<<20);let p=0;
while(p<s){const r=fs.readSync(fd,b,0,Math.min(b.length,s-p),p);if(r<=0)break;p+=r;}
fs.closeSync(fd);console.log((s/1048576).toFixed(0)+"MB",(Date.now()-t)+"ms")' "$WORK_DIR/apps/<app>/app.log"

# ② 无进展重读复现（8MB 无换行文件，读 3 次看 offset 是否推进 / RSS 是否增长）
node -e 'const fs=require("fs"),f="/tmp/nonl.log";fs.writeFileSync(f,Buffer.alloc(8*1024*1024,0x41));
for(let i=0;i<3;i++){const fd=fs.openSync(f,"r");const b=Buffer.allocUnsafe(8*1024*1024);
fs.readSync(fd,b,0,b.length,0);fs.closeSync(fd);console.log(i,(process.memoryUsage().rss/1048576|0)+"MB");}'

# ③ selftest
cd apps/executor-desktop && npx tsc -p tsconfig.selftest.json && node dist-selftest/log-tail.selftest.js
```

**回归风险**：中。修法 1 需同步更新 `log-tail.selftest.ts` / `log-incremental.selftest.ts` 里的「同步契约」守卫（这些 selftest 复制实现并在文末扫源码断言同步形态）；修法 3 会把「不推进」改为「推进」，两侧必须同时改，否则行号会漂移。

---

## 10. 已核查、判定为「当前不是缺陷」的清单（下一轮勿重复排查）

**node 执行器**

- **accept 路径的同步 fs**：`diskUsagePercent`（`statfsSync`）+ `validateExecutionWorkDir`（`lstatSync`/`existsSync`/`realpathSync`×2）+ `mkdirSync`。【实测】`validateExecutionWorkDir` **0.0249ms/次**（目录存在）/ 0.0079ms（不存在）；`diskUsagePercent` **0.0029ms**；`mkdirSync(recursive)` **0.0037ms**。**不构成瓶颈**，不需要异步化。
- **日志内存缓冲**：`BoundedLogBuffer` 头尾各 500KB（`execute.ts:3189-3233`）；`log-stream-pusher` 10MB 背压 + 丢行 marker（`:43`）；`file-logger` pending `MAX_BUFFERED_BYTES=8MB`（`:68`），单文件 64MB 上限（`:114`）。默认并发 10 时每执行 ≤19MB，**有界**。仅当把 `MAX_CONCURRENT_TASKS` 配到近 10000（`:184` 的钳制上界）才失去全局预算——记为观察项，不单独报。
- **进程树 kill / 僵尸**：`killProcessTree` POSIX 走 `-pid` 组杀、win32 走 `taskkill /T /F`（`run-command.ts:22-45`）；`detached:true` + `exec "$0" "$@"` 保 pid（`process-rlimits.ts:127-131`）；timeout/内存看门狗/close/error 四路都有 `settled` 守卫（`:3640-3788`）；`stdio:['ignore','pipe','pipe']` 防 stdin 挂死（`:3575`）。未发现残留。
- **回调可靠性**：批量 100、指数退避 + `Retry-After` 双封顶、`CALLBACK_FILE_MAX_RETRIES=150`、dead-letter `MAX_REQUEUES=3` + 10min 对账 + 64MB 单文件上限（`callback.ts:175-608`）。未发现无界重试或死循环。
- **队列 Map 泄漏**：`gitCacheQueues`/`taskInstallQueues`/`execMetaWriteQueues` 三处都有 tail 清理（`execute.ts:158-160`、`:280-282`、`:3144-3150`）；`liveExecutions` 由幂等 `release()` 摘除（`:422-429`）；`workers`/`idleTimers` 有 5min 空闲回收 + `unref`（`task-worker.ts:262-276`）。
- **zip / 包下载 / env 白名单**：`zip-safety.ts`（`ZipSafetyError`/`safeExtractZip`）与 python `zip_safety.py` 三重炸弹闸（ratio/entries/depth）对等；`env-whitelist.ts` 白名单 + `buildChildEnv()`；`/execute` 缓存 `SHELL_ENTRYPOINT_SAFE_RE`（`:2874`）、SSRF 七类按位判定（`lib/ssrf-guard.ts`）、git URL userinfo 拒绝。未发现新增缺口。
- **venv 复用**：`venvReuseProblem`（`:1380-1412`）纯文件系统判定、**不 spawn 进程**，命中时 `utimesSync` 续期 mtime（`:1614`）。设计合理。

**python 执行器**

- **进程树 kill**：`_kill_process_tree` 有「先比对执行器自身 pgid」的自杀防护（`execute.py:444-454`），超时/取消/异常/finally 四路都收尸（`:5812/5856/5880`）。
- **日志 / dead-letter 上界**：`_BoundedLogBuffer` 头尾各 500KB（`:1315-1316`）；`LogStreamPusher` 10MB 背压（`log_stream_pusher.py:24`）；dead-letter 150 轮/23.6h 预算 + TTL 清扫（`:3621`、`maintenance.py:819`）。
- **env / shell**：`_ENV_WHITELIST` + `_INSTALL_ENV_DENYLIST`（`:1023`、`:859`），`_validate_shell_entrypoint`（`:1062`），无 `shell=True` 路径。
- **`_task_locks` 无限增长**：已改成可回收锁（`:1577-1591`）。

**桌面端**

- **路径穿越**：`path-domain.ts:36-64` 走「最近存在祖先 realpath + 逐层拼接」再 containment；`EXECUTION_ID_PATTERN=/^[A-Za-z0-9_-]+$/`；`log:open-file` 有 `.log/.txt` 白名单、`apps:log:read` 有 `isAllowedAppLogBasename`（`ipc-handlers.ts:1354-1374 / 1532-1553`）。渲染层传来的 `logPath`/`executionId` 未被裸用。
- **`ipcMain.on` 重复注册**：`registerIpcHandlers()` 只有 `index.ts:378` 一个调用点，`app.whenReady()` 内一次性执行；`activate`/`second-instance` 不重注册。
- **BrowserWindow 无界**：`window-manager.ts:503/519/532`、`workbench-window.ts:228` 全部「已有且未 destroyed 则复用」，单例。
- **并发闸 / 信号量泄漏**：`lifecycle-mutex.ts:76-79` 在 `finally` 按身份释放；`local-agent/service.ts:605-610` 的 `finally` 同时释放 `controllers/handles/runs/activeRunSlots` 并 `pumpResumeQueue()`；排队项 deferred 在 `cancel`（`:830`）与 `pump` 两条路径都落定。
- **journal / 账本增长**：`requeue-ledger.ts:58/164-169` 200 条上限；`assignment-journal.ts:150-173` 有 prune。
- **`history:get` 的 500 并发 `readFile`**：不是 EMFILE 风险——`fs.promises` 走 libuv 线程池（默认 4 线程），同时打开的 fd 只有个位数。**已排除，勿按「500 并发 fd」上报**。

**SDK（`packages/autocodeflow-node-sdk` / `autoflow-sdk`）**

- node 侧：`maxRetries:3` + `2**attempt` 指数退避 + `maxWaitMs`/`Retry-After` 双封顶（`http-client.ts:843-856`）、10s axios 超时（`:621`）、熔断 half-open 探测槽在所有出路释放（`:826-846`）；
- python 侧：`CALLBACK_MAX_ATTEMPTS=3`、`CALLBACK_RETRY_MAX_WAIT_S=5`（`callback.py:73-88`）、实例级 `httpx.Client` 复用连接池（`:265-275`）。
- 结论：**没有**无限重试、固定间隔死循环、每任务新建连接池的问题。回调幂等由 admin 侧 `attemptSeq` + 执行器侧 `deadLetterCallbackFile`/`readRetryMeta` 共同保证。

**低优先观察（登记，不单独报告）**

- `ipc-handlers.ts:1786` 的镜像 URL 字面量带尾斜杠，`Wizard.tsx:49` 不带——已由代码注释自认的已知漂移点。
- `postToLocalExecutor` 的 64KB 软截断（`ipc-handlers.ts:1686`）理论上能破坏 `apps:delete-release` 的 running 判据（`:1489-1495`），但 `/api/app-status` 只返回运行中 daemon（约 75B/条，`deploy.ts:2172-2179`），需约 870 个同时运行的 daemon 才越界，当前不可达。

---

## 附录 A：本次实测用的最小复现脚本

三个脚本均放在 `/tmp`，**不落仓库**，可直接重跑：

| 脚本 | 用途 | 关键断言 |
|---|---|---|
| `/tmp/acf-repro.ts` | 顺序 4 次 `gitCheckoutTo` 同一 repo | 第 3 次起抛 `git fetch 执行失败` |
| `/tmp/acf-bench.ts` | `same`（同仓 4 并发）/ `distinct`（4 个不同仓并发） | wall 176–230ms vs 63ms |
| `/tmp/acf-sha2.ts` | 20×100MB 产物 + 定时器拍数统计 | `ticks=19` / expected `~150` |

调用方式统一为：

```bash
cd apps/executor-node
WORK_DIR=<临时目录> TS_NODE_PROJECT=tsconfig.json npx ts-node -T /tmp/<script>.ts [same|distinct]
```

## 附录 B：本报告的自我限制

- 只覆盖「执行器运行时」这一层。admin-api 侧的派发/回调消费、admin-web 的渲染性能、测试体系健康度不在本报告范围（由同批其它切片负责）。
- 发现 2/3/4/5/6/7 的量级一律按「默认配置」（`MAX_CONCURRENT_TASKS=10`、`TASK_TIMEOUT_SECONDS=300`、`LOG_RETENTION_DAYS=7`、`MAX_ARTIFACT_COUNT=20`、`MAX_ARTIFACT_SIZE=100MB`）给出；改这些 env 会改变量级但不会改变缺陷是否存在。
- 任何「这是设计意图」的辩护都请以代码注释为证据：发现 1、2 恰恰是**注释声明的纪律与实现不符**（python 注释写明的两种失效形态在 node 侧都存在；python 自己的 docstring 说 checkout 在锁外而实现在锁内）。
