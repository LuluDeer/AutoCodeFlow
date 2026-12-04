# 执行器运行时二轮审计：资源上限、信号/子进程、日志放大、心跳重连、任务隔离、node↔python 契约

- 仓库：`/data/project/AutoCodeFlow`，分支 `develop`，HEAD `28f8f41d`
- 审计日期：2026-12-02
- 范围：`apps/executor-node`、`apps/executor-python` 的**运行时**（不含首轮已覆盖的回调/产物/并发派发；首轮 `executor-runtime.md` 的发现不重复）
- 性质：**只读审计**，未修改任何 `src/`。唯一写入本文件。
- 方法：CodeGraph 1.6.4 优先；CLI/MCP 不可用时 read/grep 兜底。所有行号以当前工作区为准。
- 级别：【实测】= 本机真实执行代码/微基准；【静态】= 逐字读源码推断；【估算】= 由代码路径外推，注明依据。

> 本报告按“限时先落盘”执行：下面 Top 5 是先写入的版本，随后继续补充 6-… 节；末尾给出覆盖边界与「已验证不是问题」。

## Top 5（按 ROI）

| # | 级别 | 优先级 | 位置 | 一句话 |
|---|---|---|---|---|
| R6 | 【静态】 | **P0/P1** | `executor-node/src/routes/execute.ts:1735`、`:2129`、`:2275-2277`、`:1649-1652`；`executor-python/routers/execute.py:2780-2810`、`:5495`、`:4852/4897-4903` | `task.id` 未做字符集校验却直接进入 `.node_modules/<taskId>`、`.venvs/<taskId>` 路径；`task.id="../../tmp/x"` 可让 `fs.rmSync`/`shutil.rmtree` 删除 workDir 外的任意同权限目录 |
| R1 | 【静态】 | P1 | `executor-node/src/pull.ts:629-641`、`:590-599`；对照 `executor-python/scheduler.py:700-714`、`:982-1003` | node pull 失败后固定 1s 重试、无指数退避/无抖动；python 已 0.5s→30s + 20% 抖动 ⇒ admin 故障时 node 机群持续 1 req/s/台 |
| R2 | 【静态】 | P1 | `executor-node/src/process-rlimits.ts:191-255`、`memory-watchdog.ts:111-127`；对照 `executor-python/sandbox.py:279-282` | node 没有 python 的 `RLIMIT_AS=2048MB` 等价物，只有 2s 采样 RSS 看门狗 ⇒ 单任务可在采样间隔内吃爆宿主内存 |
| R3 | 【静态】 | P2 | `executor-node/src/scheduler.ts:425-444`；`admin-client.ts:227-234`；对照 `executor-python/scheduler.py:559-577` | node 心跳固定 30s、失败重试固定 `RETRY_BACKOFF_MS`，无抖动/无指数退避；python 心跳重试 `wait_exponential + wait_random(0,2)` |
| R4 | 【静态】 | P2 | `executor-node/src/file-logger.ts:106-133` | `flushLogs` 全局串行 + `while (pendingWrites.size > 0)` 无轮次上限；慢盘/持续写入时 flush 链不收敛，停机 `await flushLogs()` 无超时 |

（R5 列在下方「其他发现」；Top 5 按 ROI 优先放 P0/P1。）

---

## R6（P0/P1，静态）：`task.id` 未校验即进入共享缓存路径，可穿越 workDir 并递归删除外部目录

**证据（node）**

`apps/executor-node/src/routes/execute.ts:1735`：

```ts
const taskId = String((body.task as Record<string, unknown>).id || executionId);
entry.taskId = taskId;
```

`taskId` 随后直接拼路径：

```ts
// :2129
const nodeModulesDir = path.join(config.workDir, '.node_modules', taskId);
// :2275-2277
const venvName = venvDirName(taskId, declaredVersion);
entry.venvDirName = venvName;
const venvDir = path.join(config.workDir, '.venvs', venvName);
```

`venvDir` 在 venv 创建失败/超时路径被递归删除（`:1649-1652`）：

```ts
function removeVenvQuietly(venvDir: string): void {
  try { fs.rmSync(venvDir, { recursive: true, force: true }); } catch { /* ... */ }
}
```

**证据（python）**：`apps/executor-python/routers/execute.py:2780-2810` 的 `_derive_task_key` 直接 `str(task.get('id') or req.executionId)`，注释只校验 `runtimeVersion`、没有校验 `task.id`；`:5495` `venv_dir = Path(settings.work_dir) / '.venvs' / task_id`；`ensure_venv` 在超时/失败/复用损坏时 `shutil.rmtree(venv_dir, ignore_errors=True)`（`:4852`、`:4897-4903`）。

**触发条件**：任何能向执行器提交 `/api/execute`（或经 pull 载荷下发）的调用方，设置 `task.id = "../../tmp/victim"`（`executionId` 本身受 `isSafeExecutionIdSegment` 约束，但 `task.id` 没有）。

**量级（静态，已验证路径拼接语义）**：

```text
path.join('/data/work', '.venvs', '../../tmp/acf-pwn') = /data/tmp/acf-pwn
path.join('/data/work', '.node_modules', '../../tmp/acf-pwn2') = /data/tmp/acf-pwn2
```

- **任意目录创建**：`mkdirSync(nodeModulesDir, {recursive:true})` 可在 workDir 外建目录并写 `package.json`/npm 缓存；
- **任意目录递归删除**：venv 路径若被 `_venv_reuse_problem` 判坏或 `uv venv` 超时，`rmSync(recursive)`/`rmtree` 会删掉解析后的外部目录（同权限下）。这是比“路径穿越读文件”更严重的破坏面。
- 两个执行器同款；node 的 `taskId` 还会作为 `TaskWorkerManager` 的 Map 键（`:3011`）与 `.node_modules` 保护集键，但主要危害在文件路径。

**最小修法**：在 accept 阶段（登记前）对 `task.id` 应用与 `executionId` 同款的 `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`（空/缺省仍回落 executionId）；`venvDirName`/`nodeModulesDir` 拼完后统一 `path.resolve` + `startsWith(workDir + sep)` 断言（fail-closed）。python `_derive_task_key` 同样加 `re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', key)`，非法直接 `ExecutionRejected(400, ...)`。

**验证命令**

```bash
# 单测（node）：POST /execute，task.id="../../tmp/acf-pwn"，断言 400 且 /tmp/acf-pwn 不存在
cd apps/executor-node && npx jest src/routes/execute.spec.ts -t 'task id traversal'
# 单测（python）：同载荷断言 ExecutionRejected 400；修复前会创建/删除 /tmp/acf-pwn
cd apps/executor-python && python -m pytest tests/test_execute.py -q -k 'task_id'
# 现场（只读复算）：
node -e "const p=require('path');console.log(p.join('/data/work','.venvs','../../tmp/x'))"
```

**回归风险**：低。合法 task.id（UUID/短横线）不受影响；需要确认 admin 侧是否有超过 128 字符或含 `/` 的既有 task id（若有，应改为 `encodeURIComponent` 或哈希，而不是放行）。

---

## R1（P1，静态）：node pull 循环失败后固定 1s 重试，无指数退避/抖动；python 已有完整退避

**证据**

`apps/executor-node/src/pull.ts:629-641`：

```ts
export function startPullLoop(): NodeJS.Timeout {
  pullLoopInterval = setInterval(() => {
    void pullOnce();
  }, 1000);
  return pullLoopInterval;
}
```

`apps/executor-node/src/pull.ts:590-599`：`pullOnce` 的 `catch` 只 `logger.warn`（或停机时 info），`finally` 把 `pullInFlight=false`；下一拍 1s 后无条件再发。

对照 python：`apps/executor-python/scheduler.py:700-714`

```python
def _pull_error_backoff_seconds(consecutive_failures: int) -> float:
    exponent = min(max(0, int(consecutive_failures) - 1), 16)
    base = min(30.0, 0.5 * (2 ** exponent))
    jittered = base * (1.0 + 0.2 * _pull_rand())
    return min(30.0, jittered)
```

`apps/executor-python/scheduler.py:982-1003` 用 `consecutive_failures` 驱动、成功即复位；空轮只在往返 <200ms 时补 200ms–1s 小退避。

**量级**（估算，依据代码路径）：admin 不可达/5xx 时，node 每台执行器固定 1 请求/秒，60s = 60 次；python 同场景为 0.5/1/2/4/8/16/30→30s，60s 内约 7 次，且 20% 抖动打散机群。N 台 node 执行器（NAT/桌面端常见 10–100 台）时，admin 故障期间承受 N×1 req/s 的稳定重试风暴，恢复瞬间还可能同步重连（无抖动）。另外 node 的 `postLong` 超时 40s、服务端 wait 25s；正常空轮耗时约 25s，失败轮是“快失败”，固定 1s 正是最坏形态。

**最小修法**：把 python 的 `_pull_error_backoff_seconds`/`_pull_empty_backoff_seconds` 原样移植到 `pull.ts`；`startPullLoop` 改为递归 `setTimeout`（或保留 1s tick 但记录 `nextAttemptAt`，到点才 `pullOnce`），`pullOnce` 返回 outcome（claimed/idle/error）供外层复位/退避。只改拉取节拍，不动 E-01 预留与领取语义。

**验证命令**

```bash
# 单测（先红后绿）：mock postLong 连续 reject，跑 10 轮，断言 sleep 序列为 0.5±20%,1,2,4,8,16,30,30
cd apps/executor-node && npx jest src/pull.spec.ts -t 'backoff'
# 现场：停 admin 后 60s 内统计 pull 请求数（应为 ~7 而非 ~60）
grep -c "POST /api/executors/pull" /var/log/autocf-executor/executor.log
```

**回归风险**：低-中。退避只作用于失败轮；必须保留“成功/空轮立即下一轮”的现有语义，否则会重现首轮的 `sleep(1)` 吞吐瓶颈（首轮发现 4）。

---

## R2（P1，静态）：node 缺少 `RLIMIT_AS` 等价物，只有 2s 采样看门狗

**证据**

- `apps/executor-node/src/process-rlimits.ts:191-255`：`applyTaskRlimits` 只生成 `ulimit -n`（NOFILE）、`ulimit -t`（CPU）、`ulimit -f`（FSIZE）三条；**没有 `ulimit -v` / RLIMIT_AS**。
- `apps/executor-node/src/memory-watchdog.ts:111-127`：`startMemoryWatchdog` 默认 `intervalMs=2000`，每 2s 采样一次进程树 RSS，超限才回调杀树。
- 对照 `apps/executor-python/sandbox.py:279-282`：`limits['RLIMIT_AS'] = (value, value)`，`value = task_memory_limit_mb * 1024 * 1024`（默认 2048MB，`config.py:487`），在 `preexec_fn` 里对每个任务子进程生效，**分配即失败**，不等采样。

**量级**（静态 + 估算）：node 侧任务在两次采样之间（≤2s）可分配任意大内存；10 并发任务各自 2GB = 20GB，默认宿主很快 OOM，且 OOM killer 可能杀到执行器自身/其它并发任务。python 侧单进程分配超过 2GB 直接 `MemoryError`/被杀，树聚合再由 `task_memory_watchdog.py`（2s）兜底，两层防护。这不是“内存看门狗不存在”，而是**第一道闸缺失**导致的窗口量级差异。

**最小修法**（按改动面从小到大）：
1. 首选：给 node 任务同样加 `ulimit -v $((TASK_MEMORY_LIMIT_MB*1024))`。注意 V8 会预留大地址空间，对 `runtime=node` 的任务改用 `NODE_OPTIONS=--max-old-space-size=<MB>` 或跳过 `ulimit -v`；对 python/shell 任务直接 `ulimit -v` 与 python 侧对齐。
2. 次选：容器/systemd 部署用 cgroup v2 `memory.max`（真正的树级硬限），代码侧保留看门狗作二道保险；同时在 `config.ts` 文档化“裸机默认无硬内存闸”的残差。
3. 至少把 `taskMemoryWatchdogIntervalMs` 默认从 2000ms 降到 250–500ms（CPU 开销：每任务 2–4 次 `/proc` 读/秒，10 任务可忽略）。

**验证命令**

```bash
# 真实 spawn：node 执行器上跑分配 3GB 的 python 任务（TASK_MEMORY_LIMIT_MB=2048）
python3 - <<'PY'
b = bytearray(3 * 1024**3)
print('allocated', len(b))
PY
# 修复前：约 2s 后由看门狗杀（期间 RSS 已冲到 3GB）；修复后：分配阶段即 MemoryError/被 SIGKILL
# python 对照：同一脚本在 executor-python 上应立即 MemoryError（RLIMIT_AS=2048MB）
```

**回归风险**：中。`ulimit -v` 对 JVM/V8 这类预留地址空间的运行时误伤大；必须按 runtime 分支或改 cgroup。不要把 `ulimit -v` 加到执行器自身进程。

---

## R3（P2，静态）：node 心跳固定 30s，无抖动/无指数退避；python 心跳重试有指数+抖动

**证据**

- `apps/executor-node/src/scheduler.ts:425-444`：`startHeartbeat` 用 `setInterval(..., 1000)` 每秒检查 `Date.now() - lastHeartbeatAt < intervalMs`，到期即 `sendHeartbeat()`；`heartbeatIntervalSeconds` 默认 30（`config.ts:211`），无任何 jitter。
- `apps/executor-node/src/admin-client.ts:227-234`：失败重试间隔固定 `RETRY_BACKOFF_MS`（常量见文件头），无 jitter、无按连续失败次数增长。
- 对照 `apps/executor-python/scheduler.py:559-577`：`@retry(stop=stop_after_attempt(3), wait=wait_combine(wait_exponential(multiplier=1,min=1,max=8), wait_random(min=0,max=2)))` —— 每次重试有 0–2s 随机抖动；`heartbeat_task` 本身固定间隔（`scheduler.py:1054-1059`）。

**量级**（估算）：机群同批部署/重启时，N 台执行器在同一个 30s 边界发心跳，admin 心跳端点瞬时 QPS = N（例如 100 台 → 100 QPS 峰值），而平均只有 3.3 QPS；admin 重启后所有执行器同时重连，可能形成二次尖峰。node 的固定重试间隔会让多台机器的重试保持相位对齐。python 的心跳重试有 jitter，但心跳节拍本身同样固定——这是**两端共享**的次级问题，node 侧更严重（连重试也无抖动）。

**最小修法**：`startHeartbeat` 首次延迟改为 `intervalMs * (0.5 + Math.random()*0.5)`（或 ±20% 抖动），之后每次 `lastHeartbeatAt` 加随机偏移；`admin-client` 的重试退避改为 `RETRY_BACKOFF_MS * (1 + 0.2*random())`，并按连续失败次数指数增长（上限如 30s）。python 侧给 `heartbeat_task` 的 `_heartbeat_interval_sleep` 同样加 ±20% 抖动，保持两端同口径。

**验证命令**

```bash
# 单测：mock sendHeartbeat 记录调用时间，断言相邻间隔 ∈ [24s,36s] 且不是固定 30s
cd apps/executor-node && npx jest src/scheduler.spec.ts -t 'jitter'
# 机群：100 个 executor 同时启动，抓 admin 侧 /executors/heartbeat 的 1s 桶计数，峰值应 < N/3
```

**回归风险**：低。抖动只改调度时间，不改心跳载荷/超时判据（admin 90s 判死，30s×3 的余量需保留：抖动下限不要低于 20s）。

---

## R4（P2，静态）：`flushLogs` 全局串行 + `while` 无轮次上限，慢盘时停机可能不收敛

**证据**

`apps/executor-node/src/file-logger.ts:106-133`：

```ts
function scheduleFlush(): void {
  if (flushTimer) return;
  flushTimer = setInterval(() => {
    void flushLogs();
  }, FLUSH_INTERVAL_MS);   // 200ms
}

export async function flushLogs(): Promise<void> {
  const run = flushing.then(async () => {
    while (pendingWrites.size > 0) {
      const batch = [...pendingWrites.entries()];
      pendingWrites.clear();
      for (const [filePath, content] of batch) {
        await fs.promises.mkdir(...);
        await fs.promises.appendFile(filePath, content);
      }
    }
  });
  flushing = run;
  await run;
}
```

- 所有执行共用一个 `flushing` Promise 链：一个文件的慢写会阻塞其它文件（队头阻塞）。
- `while (pendingWrites.size > 0)` 在“边写边有新日志入队”时没有轮次上限；任务在跑且输出持续时，`flushLogs()` 可能长时间不返回。
- `main.ts:370-373` 的 `await flushLogs()` 在停机路径没有 `Promise.race` 超时（对比 `stopCallbackThread` 有 10s 上限，`callback.ts:135`）。

**量级**（估算）：默认 10 并发、每任务 8MB 缓冲（`file-logger.ts:100`），单轮 flush 最多 80MB 顺序写；机械盘/网络盘 100MB/s 时约 0.8s，正常。但若某个 workDir 在 FUSE/NFS 上卡住 30s，`flushing` 链后面的所有 flush 都排队，`pendingWrites` 继续增长（每文件封顶 8MB），内存最多 80MB，尚可；停机时则可能卡在 `await flushLogs()` 无限期（SIGTERM 处理器无法退出，编排器只能 SIGKILL，丢失未落盘日志）。

**最小修法**：`flushLogs` 增加 `maxRounds`/`deadline` 参数（如 `Date.now()+5000`），超时返回并记录剩余字节；停机路径 `await Promise.race([flushLogs(), sleep(5000)])`。文件写入保持串行没问题（同一磁盘并发写不会更快），但要给每个 `appendFile` 一个超时（`fs.promises` 无内建超时，可用 `Promise.race` + `AbortController` 不行；至少整体 deadline）。另把 `flushLogs` 的 `while` 改为 `for (let round=0; round<maxRounds && pendingWrites.size>0; round++)`。

**验证命令**

```bash
# 单测：注入一个永不 resolve 的 appendFile（jest.spyOn(fs.promises,'appendFile')），
# 断言 flushLogs(deadline=1000) 在 ~1s 返回而非挂起；停机路径断言 gracefulShutdown 30s 内退出
cd apps/executor-node && npx jest src/file-logger.spec.ts -t 'flush deadline'
```

**回归风险**：低。正常路径不受影响；超时丢弃需保留 `pendingWrites` 内容，进程退出前可再尝试一次（或写 marker 到 stderr）。

---

## R5（P2，静态）：node 日志目录/文件权限未收紧，任务日志对同机其它用户可读

**证据**

- `apps/executor-node/src/routes/execute.ts:963-974`：workDir `fs.mkdirSync(workDir, { recursive: true })` 后 `fs.chmodSync(workDir, 0o700)`。
- `apps/executor-node/src/file-logger.ts:64-69`：`getLogFilePath` 只 `fs.mkdirSync(dateDir, { recursive: true })`，**没有 mode/chmod**；`appendLog` 的 `fs.promises.appendFile(filePath, content)` 未传 `mode`，文件按 `0o666 & ~umask`（通常 0644）创建。
- 对照 `apps/executor-python/routers/execute.py:4966-4990`：workDir `os.chmod(work_dir, stat.S_IRWXU)`（0700）；日志文件 `open(log_file, 'a')` 同样受 umask（0644），python 侧也没有显式 chmod 日志文件——所以这是**两端共有**的日志权限问题，node 侧日志目录也没有 0700。

**量级**（静态）：多用户主机/共享 CI runner 上，`<workDir>/logs/<date>/<executionId>.log` 默认 0644、目录 0755，任意本地用户可读任务输出（可能含 `secrets` 注入前的命令、业务数据、错误堆栈中的 token）。同一 UID 的其它任务本来就能读（注释已承认），跨 UID 是新增面。对容器单用户部署无影响。

**最小修法**：`getLogsDir()` 对 `logs` 与 `dateDir` 创建后 `chmodSync(0o700)`；`appendFile` 传 `{ mode: 0o600 }`（已存在文件用 `fs.chmodSync(filePath, 0o600)` 幂等修正）。python 侧 `open(log_file, 'a')` 前 `os.chmod` 或用 `os.open(..., 0o600)`，保持两端同口径。

**验证命令**

```bash
# 真实执行一条任务后检查
stat -c '%a %n' "$WORK_DIR/logs" "$WORK_DIR/logs/$(date -u +%F)" "$WORK_DIR/logs/$(date -u +%F)/<executionId>.log"
# 修复前：755 755 644；修复后：700 700 600
```

**回归风险**：低。只收紧权限；需确认日志读取方（admin 通过执行器 API 读，不走本地文件）不受影响。

---

## 后续可补（本轮限时未展开，已定位入口）

- `executor-node/src/routes/deploy.ts`：provisioning 子进程的 SIGTERM/abort 覆盖、deploy 临时目录清理（`abortDeployInFlight` 之外的路径）。
- `executor-node/src/routes/logs.ts:24-42` 与 `executor-python/routers/logs.py:42-57`：分页读日志每次全文件扫描以算 `totalLines`，大日志（64MB）×高频轮询的读放大——两端同款，需字节游标/行索引。
- `executor-node/src/log-stream-pusher.ts` / `executor-python/log_stream_pusher.py`：断线时 10MB 背压后的丢行 marker 与重连补传语义（首轮已核缓冲上界，未核断线补传顺序）。
- `executor-python/main.py:175-183` 的 `wait_for_tasks(30)`：仅日志提示超时，真正树杀在 `kill_running_task_processes`；需实测 uvicorn `timeout_graceful_shutdown` 与 lifespan 的交互。
- `executor-node/src/memory-watchdog.ts` 的 Windows `tasklist` 采样只覆盖直系子进程（注释已自认），与 Linux 树采样不等价；如需 Windows 生产承诺需补 Job Object。
- R6 修复需补两端 `task.id` 非法字符的协议向量（`packages/executor-protocol/protocol.json`）与 admin DTO 校验，避免只修执行器。



- 已逐字读：`executor-node/src/main.ts`、`shutdown-state.ts`、`heartbeat-state.ts`、`scheduler.ts`、`pull.ts`、`task-worker.ts`（140-320）、`file-logger.ts`（1-240、640-869）、`memory-watchdog.ts`、`run-command.ts`、`process-rlimits.ts`（头部/关键段）、`admin-client.ts`（40-270）、`deployed-apps.ts`/`installed-packages.ts` 心跳入口。
- 已逐字读：`executor-python/main.py`、`scheduler.py`（220-1059）、`routers/execute.py`（accept 3018-3130、path guard 4940-4990、日志 5660-5740）、`task_memory_watchdog.py`（1-120）、`sandbox.py` 关键常量。
- **未读**（下一轮或本报告后续补）：`executor-node/src/routes/deploy.ts`、`routes/logs.ts`、`routes/health.ts`、`routes/config.ts`、`callback.ts` 全文、`log-stream-pusher.ts` 全文、`executor-python/maintenance.py` 全文、`executor-python/routers/logs.py`、`executor-python/sandbox.py` 全文、`task_launcher.py` 全文、`executor-desktop` 全部。

## 已验证不是问题（初版）

1. **node workDir 路径穿越**：`isSafeExecutionIdSegment`（`execute.ts:202-204`）限定 `[A-Za-z0-9][A-Za-z0-9._-]{0,127}`，`validateExecutionWorkDir`（`:210-245`）再做 resolve + symlink realpath containment；accept 在登记前拒绝（`:584-615`）。python 侧 `run_task` 同样 resolve containment（`routers/execute.py:4966-4971`）。未发现穿越。
2. **node `.tmp` 私有临时目录**：`execute.ts:2330-2345` 建 `<workDir>/.tmp` 并 `chmod 0700`，TMPDIR/TEMP/TMP 三键重定向；python `with_task_tmpdir` 同语义。已对等。
3. **node 任务子进程组杀**：`run-command.ts:22-47` POSIX `process.kill(-pid)`、win32 `taskkill /T /F`；`execute.ts` 的 `runProcess` 同样；`detached:true` 保组。已对等（首轮已核，本轮复核未发现新缺口）。
4. **`appendLog` 缓冲区字符串拼接**：本机实测 128×64KiB=8MiB 填满缓冲仅 **8.9ms**（`WORK_DIR=/tmp/acf-bench2 npx ts-node -T /tmp/acf-appendlog-bench.ts`），不构成 CPU 放大；8MiB/文件上限有效。**不作为缺陷上报**。
5. **node 心跳 `collectDeployedAppsForHeartbeat` / `collectInstalledPackages`**：均有 TTL 缓存（`deployedAppsScanTtlSeconds` 默认 60s，`config.ts:216`），扫描间隔 ≥60s；apps/manifests 数量按部署规模为个位数~几十，同步扫描量级可接受（观察项，非缺陷）。
6. **`task-worker.stopAll()`**：`stop()` 只 fail 队列项并置 `stopped`，不杀正在执行的 worker 循环；运行中任务由 `gracefulShutdown` 的 30s 等待 + `killRunningTaskProcesses` 收尾（`task-worker.ts:178-207`、`main.ts:333-365`）。未发现“停机先杀 worker 导致任务丢回调”。
