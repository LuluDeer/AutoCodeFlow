# Round 9 · task-36 —— 依赖扇出整函数真库验证 + `allDepIds` 规模治理报告

**验收级别：AGENTS §4.4 第 3 级「真实进程内集成」**
（真 PG 16.15 + 真 TypeORM DataSource + **真 `TaskService` 实例** + **真 `trigger`**；
唯一替身是 BullMQ 队列与 Redis 锁——扇出路径的断言不依赖它们的行为，只用到「入队成功/失败」两个结果）。

- 仓库 / 分支 / HEAD：`/Users/zou/project/AutoCodeFlow` · `develop` · `ed23d2b4`
- 新增测试：`apps/admin-api/test/dependency-fanout-real-pg.e2e-spec.ts`（**13 用例**）+ `.helpers.ts`
- 改动生产代码：`dependency-gate.util.ts`（分批 + 可见 warn）、`dependency-claim.util.ts`（logger 透传）、
  `task.service.ts`（接线 1 处）
- 夹具：`CREATE SCHEMA r9dep_<runId>` + `CREATE TABLE (LIKE public.x INCLUDING …)` + 索引逐字回放；
  `search_path=r9dep_<runId>,public`；结束 `DROP SCHEMA … CASCADE`（try/finally）

## 1. 补的是 Round 8 报告 §6 的哪三条

| Round 8 §6 未覆盖项 | 本轮状态 |
|---|---|
| ③ `triggerDependentTasks` 整函数未进程内跑通；`trigger` 失败回滚 CAS 未在真库验证 | **已覆盖**（①，5 用例 + 1 反证） |
| ④ 批内兄弟依赖（菱形）路径未单独覆盖 | **已覆盖并实测出限制**（②，3 用例 + 1 反证） |
| ⑤ `dagRunId` 分支未覆盖 | **已覆盖**（③，2 用例 + 1 反证） |
| 平台：`allDepIds` 无上限 | **已测量 + 已分批 + 可见日志**（④，3 用例 + 1 反证） |

## 2. ① `triggerDependentTasks` 整函数（最高优先）

构造方式：**真 `TaskService`**（真 `taskRepo` / `execRepo` / `dataSource`），
`trigger` 用**生产实现**（真事务、真 `INSERT`、真条件 UPDATE、真入队），
只在外面包一层「记账 + 按任务 id 定点抛错」。因此被验证的是
`triggerClaimedDependent` 的失败分支 + `rollbackDependencyClaim` 的 CAS，而不是替身。

| # | 断言 | 实测结果 |
|---|---|---|
| ①-1 | `trigger` 抛错后 `lastTriggerTime` 被 CAS 回滚到**原值**（原值 = 10 分钟前，非 NULL） | 精确相等 ✅ |
| ①-1 | 下游零执行行（`trigger` 在落行前就抛） | `[]` ✅ |
| ①-1 | 失败被记录：`error` 日志含 `NETOPT-3②` + 任务 id | ✅ |
| ①-1 | **不上抛**：`fanout()` 正常 resolve | ✅ |
| ①-1 | 失败 ⇒ 不落 `depsFiredAt`（留 NULL 供重放） | NULL ✅ |
| ①-2 | **回滚没有把行锁死**：同一 10s 窗口内下一拍能重新 claim 并真正触发 | 落 1 条 `pending` 行，`triggerType='dependency'`，`depsFiredAt` 已落 ✅ |
| ①-4 | CAS 保护：claim 后被并发写推进 ⇒ 回滚 no-op，他人新值保留 | ✅ |
| ①-5 | `trigger` 内部入队失败 ⇒ PENDING 行补偿为 `FAILED`，claim 仍回滚，下一拍可重试 | ✅ |

**关键实测**：回滚恢复的是**原值**而不是 NULL——`lastTriggerTime` 同时是 misfire 缺口计算的输入，
抹成 NULL 会让「上次触发时刻」这条事实消失。

## 3. ② 菱形 A → (B, C) → D 与 Round 7 已知限制的**实际行为**

### 3.1 正确路径（已确认）

A 完成 ⇒ B、C 在**同一批**里都被触发（二者互不依赖，都不进 sibling 分支）；
只有 B 完成 ⇒ **D 不触发**（C 的最新执行仍是 PENDING）；B、C 都完成 ⇒ D 触发，落 1 条 PENDING 行。

### 3.2 已知限制的实测结论（**如实登记，未假装不存在**）

Round 7 的登记是「批读闸看不到同批兄弟刚落的 PENDING 行 ⇒ 菱形依赖的下游改回逐任务旧路径」。
本轮把它测成了两半：

1. **sibling 排除本身是正确的**：`resolveDependencyFanoutBatch` 把 C 放进 `siblingIds`，
   批量闸/批量 claim 完全不含 C（零语句）。反证：把 C 直接丢给批量闸，它会被 B 的
   **上一轮** SUCCESS 判成「可触发」——这正是必须排除的理由。
2. **但排除并没有消除该限制**，只是把它从「批量快照」挪到了「逐任务分支的读取时刻」。
   用真实代码路径（`resolveDependencyClaimForTask`，扇出循环里 sibling 的唯一出口）实测：

   | 处理顺序 | C 的判定 | 是否正确 |
   |---|---|---|
   | **B 先**（B 这一轮的 PENDING 行已落地） | `null`（不派） | ✅ 正确 |
   | **C 先**（B 还没轮到） | **非 null（派发）** | ❌ 用的是 B 上一轮的 SUCCESS |

   两种顺序结论**相反**，而 `candidateTasks` 的扫描查询**没有 ORDER BY**
   ⇒ 结果取决于 PG 返回的行序。首版用「重复 6 次数频次」测到 **1/6 次同一拍内 C 被触发**
   （`[R9 diamond]` 输出），但因依赖行序而不稳定，最终改为上面这张**确定性**的两顺序对照表。

**结论（残余风险，建议 Round 10 处理）**：同一拍内，兄弟依赖的下游可能提前一拍被触发。
方向是「多跑一次」而不是「漏跑」，且它的上游 B 这一轮迟早会跑完；但严格 DAG 语义下这是错的。
根治需要「本轮批次号」进入依赖判定（`_dagRunId` 已具备该能力，但要求扇出时**所有**下游都带上标记，
而当前只在已标记的执行上透传）。

## 4. ③ `dagRunId` 同批次优先（优先级真的生效）

同一份数据、只改「完成的上游执行带不带 `_dagRunId`」，结论必须**相反**：

| 依赖 B 的执行 | 上游带标记（`run-A`） | 上游不带标记 |
|---|---|---|
| 同批 `run-A` = SUCCESS（旧），其它批 `run-B` = FAILED（新） | **触发**（用同批 SUCCESS） | 不触发（最新是 FAILED） |
| 同批 `run-A` = FAILED（旧），其它批 `run-other` = SUCCESS（新） | **不触发**（用同批 FAILED） | 触发（最新是 SUCCESS） |

第二行是关键：实现是「**同批次优先**」而不是「挑最好的那条」——若退化成后者，同批失败会被
别批成功掩盖。另断言下游执行行的 `params._dagRunId` 被透传为同一批次（扇出标记接线生效）。

## 5. ④ `allDepIds` 无上限：测量数据与决策

### 5.1 先测量（真 PG 16.15，单条 `DISTINCT ON` 语句）

| 去重依赖数 | 单语句耗时 | 数组参数体积 | JS 堆增量 |
|---|---|---|---|
| 10,000 | 34 ms | 0.37 MB | 12.8 MB |
| 50,000 | 83 ms | 1.86 MB | 18.7 MB |
| **90,000** | **128 ms** | **3.35 MB** | **31.7 MB** |
| 200,000 | 267 ms | 7.44 MB | 69.5 MB |
| 400,000 | 517 ms | 14.9 MB | 176 MB |

（`Set` 构建成本单独测：9 万 4.8 ms / 40 万 32.1 ms——相对查询可忽略。）

**规模来源**：`allDepIds` ≈ 扇出宽度 W × 单任务依赖数。后者被 `checkCircularDependency` 的
`TASK_DEPENDENCY_TOO_DEEP`（`MAX_DEPENDENCY_DEPTH = 64`）卡住 ⇒ 9 万去重 id 需要 ≥1,400 个
下游同时依赖同一个上游。**结论：现状在正确性与资源上可接受**（128 ms / 32 MB 不是故障量级），
但「无上限」这件事本身不该靠推算——所以仍然改成分批。

### 5.2 再决定：**分批 + 显式日志**（不是 cap，不是静默截断）

- **不加硬 cap**：cap 只能丢依赖 ⇒ 把「不满足」静默判成「满足」，方向错误（会误触发下游）。
- **改分批**：`MAX_DEP_IDS_PER_STATEMENT = 20_000`，单条语句的去重 id 数 ≤ 2 万；
  分片**互不相交**（`DISTINCT ON` 按 `taskId` 分区）⇒ 合并各批结果与整批一次查询**逐行相同**。
- **超阈值必须可见**：`chunks.length > 1` 时打一条 warn，带**总数 / 下游数 / 每批上限 / 批数**：
  `R9 dependency gate: 90000 distinct dependency ids across 300 downstream task(s) exceed 20000 per statement — issuing 5 batched DISTINCT ON queries (semantics unchanged, per-chunk results merged)`
- 接线：`TaskService` 把 `this.logger` 传给 `resolveDependencyFanoutBatch` ⇒
  `areDependenciesSatisfiedBatch({ logger })`。**生产路径必传**，只有单测/内存替身不传。

### 5.3 超限行为可见性用例（不能静默）

| 用例 | 断言 |
|---|---|
| 9 万 ⇒ 分批 | 恰好 **5 条**语句；每条 `= ANY($n::uuid[])` 且数组 ≤ 2 万；分片并集 = 9 万（无截断/无重复）；恰好 **1 条 warn** 且含 `90000` / `5 batched` |
| 未超阈值 | 1 条语句 + **0 条 warn**（分批不改变小 DAG 行为） |
| 分批 vs 单条对拍 | 同数据下 `chunkSize=20000` 与 `chunkSize=90000` 的结论**逐任务相同**（含混入一个 pending 依赖的 false 分支） |
| 反证 | 阈值抬到 9 万 ⇒ 1 条语句、0 warn；默认阈值同数据 ⇒ 2 条语句（断言有牙） |

## 6. 验证命令与退出码（全部真跑）

```bash
cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
  jest --config ./test/jest-e2e.json --runInBand batch-write-real-pg dependency-fanout
→ Test Suites: 2 passed, 2 total   Tests: 29 passed, 29 total
  （Round 8 的 16 + Round 9 的 13）

cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
  jest --maxWorkers=2 src/modules/task
→ Test Suites: 94 passed, 94 total   Tests: 1929 passed, 1929 total

npx tsc -p tsconfig.spec.json --noEmit          → exit 0
npx eslint <6 个改动文件>                        → exit 0
npm run lint:api                                → exit 0
node scripts/check-size-caps.mjs                → exit 0（task.service 3040→3041 非注释行，基线 3065 内）
npm run check:conditional-writes                → exit 0（0/0/0/34/2，与基线逐项相同）
```

> ⚠️ 纪律提示：裸 `npx jest src/modules/task` **不带** `--experimental-vm-modules` 会 68/94 套件
> 报 `Must use import to load ES Module`（`@nestjs/common` 是 ESM）。这是**先于本轮的既有环境事实**
> （未改动的 `task-version.collaborator.spec.ts` 同样红），仓库 `package.json` 的 `test` 脚本
> 恒带该 flag。本节所有数字都来自带 flag 的运行。

## 7. 反证（还原 ⇒ 红，逐条实测）

| 还原的动作 | 结果 |
|---|---|
| 去掉分批（`chunks = [ids]`） | e2e「9 万 ⇒ 5 条语句」✕；单测「9 万个 id」✕ |
| 静默分批（去掉 warn 调用） | 单测「9 万个 id ⇒ 恰好 1 条 warn」✕ |
| `rollbackDependencyClaim` 改成 no-op | e2e ①-1 / ①-2 / ①-5 **3 条** ✕ |
| 去掉 sibling 排除（`siblingIds` 恒空） | e2e「Round 7 已知限制」✕ |
| 去掉 dagRunId 同批次查询（`taggedByDep` 恒空） | e2e ③ 的 **2 条** ✕ |

## 8. 残余风险（如实登记）

1. **同一拍内兄弟依赖可能提前一拍被触发**（§3.2）。方向是「多跑一次」，不是漏跑；
   根治需要批次号进入全部下游的依赖判定。
2. **`chunkSize` 是生产可见的可选参数**（为让分批在少量数据上可测）。生产恒取默认 2 万；
   若被误传极大值，等价于关掉分批——但**日志仍会显示语句数**，不会变成静默。
3. **分批后的语句数随规模线性增长**（9 万 = 5 条）。这是有意的取舍：把「一次大数组扫描」
   换成「多次中等扫描」，总耗时实测略升（128 ms → 约 550 ms，见 §5.1 与 `[R9 scale]` 输出），
   换来的是单语句内存与参数体积有界。
4. **超大 W 的锁持有时间仍未测**（Round 8 §6 遗留项 6）：本轮只测了闸的读侧，
   65k 行批量 claim 的锁持有时间未覆盖。
5. **`resolveDependencyFanoutBatch` 的 logger 是可选参数**——新增调用方若忘记传，
   分批会静默。当前唯一生产调用点（`task.service.ts`）已接线，但类型上不强制。

## 9. 复跑命令

```bash
cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
  jest --config ./test/jest-e2e.json --runInBand -t "Round 9" dependency-fanout
```
