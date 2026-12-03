# R6 · task-27：executor-node abort 路径的两处遗留（runProcess / startApp）

> 范围：`apps/executor-node/**`。分支 develop，HEAD 29059648。
> 本报告只记录本轮实测结论；未改 python 侧（仅跑回归确认无连带影响）。

## 1. `routes/execute.ts::runProcess` 的 abort 路径判定

**结论：不同款缺陷（没有 `clearWatchers` 类问题），但存在一个同族缺口——已在本次补上。**

### 1.1 为什么 `run-command.ts` 的缺陷在 `runProcess` 上结构上不可能复现

| 对照项 | `run-command.ts::runCommand` | `routes/execute.ts::runProcess` |
|---|---|---|
| 是否把 `signal` 交给 `spawn` | 是（`{ ...opts }` 透传，Node 内部自己注册 abort 监听） | **否**（spawn options 里没有 signal） |
| 是否自己 `addEventListener('abort', …)` | 是（`onAbort` → `killProcessTree`） | **否**（全文无 `addEventListener`/`removeEventListener`） |
| 是否有 `clearWatchers` 这类"摘监听"顺序问题 | 有（R5 已修：已 abort 时不摘） | **不存在**——没有监听可摘 |
| 组杀实现 | `killProcessTree`（run-command.ts） | 同一个 `killProcessTree`（`import { runCommand, killProcessTree } from '../run-command'`） |
| `detached` | `process.platform !== 'win32'` | 同 |
| 被 abort 时的实际入口 | Node 的 `abortChildProcess` 先杀组长，再由 `onAbort` 补组杀 | kill 端点 / grace-expiry **直接**调 `killProcessTree(proc, 'SIGKILL')` |

abort 到 `runProcess` 的两条路径（都不是 signal 监听）：

- `POST /api/executions/:id/kill`（execute.ts:2997）：置 `entry.aborted` →
  `entry.abortController.abort()` → `runningTaskProcesses.get(executionId)` →
  `killProcessTree(proc, 'SIGKILL')`（负 pid 整组）。
- 停机 grace 到期（main.ts:347-348）：`abortAllLiveExecutions()` +
  `killRunningTaskProcesses()` → 对表内每个 proc 调 `killProcessTree`。

`abortAllLiveExecutions` 只把 `abortController` 触发给 **prepare 阶段的 runCommand**，
`runProcess` 完全不消费它——所以「监听注册顺序 / removeEventListener 时机」这条
缺陷链在 `runProcess` 上没有落点。

### 1.2 真实缺陷（同族）：spawn 前窗口

`runProcess` 在 spawn **之后**才 `runningTaskProcesses.set(...)`（execute.ts:3547 附近）。
prepare 的最后一个检查点到 `runProcess` 之间仍有 `await`（`resolveToolchain` /
`probeToolchain` / `ensureInterpreter`）。若 abort 落在这一段：

1. kill 端点找不到 proc → 只 `logger.warn('… no live process registered …')` 并**返回 200**；
2. `runProcess` 随后照常 spawn → 任务在 abort 之后跑完，回调 success；
3. 用户看到"已终止"，`ps` 里进程活着。

**修复**：`runProcess` 入口（spawn 前、同一同步段）加 abort 闸，命中即
`reject`（文案区分 kill 请求 / 停机），不进入 spawn。

### 1.3 证据（真实子进程 + 孙进程，`process.kill(pid, 0)` 断言）

`src/routes/execute-abort-tree.spec.ts`（3 例，真实 `/bin/sh` + 孙进程忽略 SIGTERM）：

- `kill 端点：整组回收真实任务进程（含孙进程）`
- `停机 grace-expiry：abortAllLiveExecutions + killRunningTaskProcesses 整组回收`
- `spawn 前窗口：abort 已发生 ⇒ 不再拉起任务进程（进程从未存在）`

反证见 §3。

## 2. `routes/deploy.ts::startApp` 的 abort 竞态

### 2.1 现状（改前）

`throwIfDeployAborted('依赖安装')` 是发布前最后一道闸。越过它之后的
`.env 写 → mkdir → rename → switchCurrentRelease → 写 app.json → prune → spawn`
当前**全是同步代码**，JS 单线程下 abort 插不进来 ⇒ 窗口现在是**关闭**的。
风险是"将来有人在这段里插一个 `await`"，窗口会静默重开，失败形态是
「部署成功 + 孤儿进程」，线上极难归因。

另有一个**真实存在**的不一致（与 abort 无关但同族）：`spawn` 失败（ENOENT）时
Node 不抛同步异常，而是给出 `pid === undefined` 的 ChildProcess。旧代码无条件
`runningApps.set(...)` ⇒ `/app-status` 报 `{pid: undefined, running: true}`，
停机日志按 `runningApps.size` 把它算作"存活 daemon"，`/app-stop` 拿到它后
`killProcessTree` 因 pid 缺失直接返回、删条目后静默成功。

### 2.2 两种语义与代价

| | A. spawn 前拒绝并上报可归因失败 | B. 照常 spawn 并登记，纳入下一次停机回收 |
|---|---|---|
| 代价 | 已落盘的 release 白发布一次（current 回滚，目录仍在）；用户看到一次可重试的 failed | 执行器**马上退出**，进程刚起就没人管：`daemonSpecs`/`runningAppRoots` 是内存态，重启后为空 ⇒ `/app-stop`、`/app-uninstall`、升级都定位不到它；admin 已收到 running；下次升级会再拉一个实例撞端口；`/app-uninstall` 只能 rm -rf 而进程仍持有已删除文件 |
| 可归因性 | 高（文案含"正在停机"⇒ 分类器命中 `executor_restart`，运维可重试或 `/app-start`） | 低（假 running + 孤儿进程） |
| 可验证性 | 高（"进程从未存在"是可断言的事实） | 低（"下一次停机会回收"在本执行器进程里根本走不到） |

**选定 A**。理由：B 的代价落在用户生产环境且不可回收，A 的代价可重试且已被
catch 的 `restoreCurrentRelease` + `describeDeployFailure` 兜住。

### 2.3 实现

新增 `routes/deploy-app-launch.ts`（只为把新逻辑挪出顶格的 `deploy.ts`）：

- `launchAppProcess(deploymentId, isAborted, spawnFn)`：**两次** `isAborted()`
  ——前一次挡"发布前就已停机"（对绕过 `throwIfDeployAborted` 的调用方兜底），
  后一次挡"发布后、spawn 前"到达的信号。两次检查与 spawn 同一同步段。
- `registerAppProcess(...)`：`pid === undefined`（spawn 失败）⇒ **不登记**，
  消灭"登记表有、进程没起"。
- `setAppLaunchHooksForTest({ onBeforeSpawn })`：把"发布后、spawn 前"这一
  时刻暴露成注入点——生产恒为空对象，测试用它**真实构造**那个窗口。

`deploy.ts::startApp` 只改三处：`spawn(...)` → `launchAppProcess(...)`；
`runningApps.set` + `runningAppRoots.set` → `registerAppProcess(...)`；
日志接管段抽到 `deploy-app-log.ts::pipeChildOutputToAppLog`（腾出函数体棘轮）。

**明确结论（写进注释）**：spawn 之后**不做**任何 abort 处理。进程一旦存在只有
"杀掉"或"登记"两条路；既然 B 被否，就登记并保持运行——与非竞态路径完全一致
（daemon 生命周期独立于执行器，main.ts 停机日志打印存活数量）。所以登记表与
进程之间不存在可观察空窗。同一闸门也约束回滚重启与 daemon 自动重启（`startApp`
是唯一启动出口），代价与取舍见模块头注。

### 2.4 用例（`src/routes/deploy-app-start-race.spec.ts`，4 例，真实子进程）

1. 停机信号在 spawn 前到达 ⇒ 抛 `部署已中止：执行器正在停机（阶段：启动应用 …）`；
   `runningApps` / `runningAppRoots` / `daemonSpecs` **三张表都为空**；文案含
   "正在停机" ⇒ 可归因。
2. 未停机 ⇒ 进程真实存活（`process.kill(pid,0)`）且三张表同时有值、`app.log` 被创建。
3. `pid === undefined` ⇒ 不登记（反证：有 pid 时必须登记）。
4. 钩子位置精确：`onBeforeSpawn` 在 spawn 之前调用一次；已停机时 spawn **零次**调用
   （"拒绝启动"而不是"起了再杀"）。

## 3. 反证记录（每条都真跑）

| 反证 | 结果 |
|---|---|
| 删掉 `runProcess` 的 spawn 前 abort 闸 | `execute-abort-tree` 3 例中 1 红（spawn 前窗口，408ms） |
| `killProcessTree` 的负 pid 改成 `child.pid`（父杀） | `execute-abort-tree` 2 红（两个组杀用例各 6.0s 超时，孙进程仍存活） |
| 删掉 `launchAppProcess` 的两次 `isAborted()` | `deploy-app-start-race` 2 红（拒绝启动 / 钩子位置） |
| `registerAppProcess` 去掉 `pid === undefined` 判断 | `deploy-app-start-race` 1 红（"登记表有、进程没起"） |
| 全部还原 | 两文件全绿（3 + 4 例），`run-command.spec` 一并绿 |

## 4. 验证（真跑）

- `cd apps/executor-node && npx jest --runInBand` → **77 passed / 2 skipped，2161 passed / 14 skipped（79 suites / 2175 tests）**
- `cd apps/executor-python && .venv/bin/python -m pytest --no-cov -q` → **2253 passed, 4 skipped**（未改 python，确认无连带影响）
- `npx tsc --noEmit` → exit 0
- `npx eslint <7 个改动/新增文件>` → exit 0
- `node scripts/check-size-caps.mjs` → exit 0（deploy.ts 非注释行 1441→**1305**、
  export 33→**30**、最长函数 212→**206**、密度 26→**25.6**；execute.ts 2142/43/953/14.8
  未变，仍在既有基线内）

## 5. 后续切片建议

1. **`execute.ts` 拆分**：非注释行 2142、最长函数 `prepareExecution` 953 行（基线棘轮）。
   按"git/包渠道 → 依赖安装 → 解释器解析 → env 组装"切成 4 个模块，`prepareExecution`
   只留编排——本轮为腾 deploy 的位置做了一次搬迁，execute 侧同理可做。
2. **停机语义统一**：`runProcess` 的 kill 与 grace-expiry 现在各自树杀；建议收敛到
   `abortExecution(entry, reason)` 单出口，让"拒绝启动 / 树杀 / 回调归因"三件事在一处决定
   （本次已在两处加了同类闸，值得抽共用）。
3. **`/app-start` 的停机守卫**：`startDeployedApp` 走同一条 `startApp`，因此也会被新闸拒绝，
   但 HTTP 层返回的是 500 + 文案。建议显式 503（与 `/deploy` 的 drain 守卫同码），
   让控制台按"稍后重试"而不是"启动失败"呈现。
