# Round 8 · task-34 —— 真实进程内集成（真 PG）验证报告

**验收级别：AGENTS §4.4 第 3 级「真实进程内集成」**（真 PG 16.15 + 真 TypeORM DataSource + 真 service 实例；
唯一替身是网络传输层——本轮的三个被测点都不经过网络）。

- 仓库 / 分支 / HEAD：`/Users/zou/project/AutoCodeFlow` · `develop` · `14e5b42c`
- 新增测试：`apps/admin-api/test/batch-write-real-pg.e2e-spec.ts`（13 用例）
- 生产代码：**零改动**（本轮只读 + 只写测试/报告）
- 夹具：`CREATE SCHEMA r8pg_<runId>` + `CREATE TABLE (LIKE public.x INCLUDING …)` + 索引逐字回放；
  `search_path=r8pg_<runId>,public`；结束 `DROP SCHEMA … CASCADE`（try/finally）

## 1. 环境事实

| 项 | 实测值 |
|---|---|
| `infra-postgres-1` | `Up 10 hours (healthy)` |
| `infra-redis-1` | `Up 10 hours (healthy)` |
| PG 版本 | `PostgreSQL 16.15 on aarch64-unknown-linux-musl` |
| 库 | `autoflow_test`（端口 127.0.0.1:5432） |
| `pg_stat_statements` | **未安装**（`pg_available_extensions` 有、未 CREATE EXTENSION） |
| 语句计数手段 | **DataSource `logging:["query"]` + 自建 `logQuery` logger**（不依赖扩展） |
| `POSTGRES_PASSWORD` | 仓库根 `.env` 存在（值未打印） |

> ⚠️ 一个环境坑（已在 spec 里注释）：根 `.env` 的 `DB_HOST=postgres` 是 **compose 服务名**，
> 宿主进程解析不了（`getaddrinfo ENOTFOUND postgres`）。spec 优先取 `apps/admin-api/.env`
> 的 `localhost` 并回落 `127.0.0.1`。

## 2. 跑了什么（13 用例，全绿）

```bash
cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
  jest --config ./test/jest-e2e.json --runInBand -t "Round 8" batch-write-real-pg
→ Tests: 13 passed, 13 total   (Time: 6.268 s)
```

| # | 覆盖点 | 关键断言 | 反证 |
|---|---|---|---|
| ① | 批量 claim 并发正确性 | 两条**独立 DataSource**（不同 PG 会话）`Promise.all` 抢同一批 300 行：`RETURNING` 不相交、并集=300、**行触发器**记录每行恰好写 1 次（`max_per_row=1`）、窗口内二次 claim 零命中且零写入 | 逐行旧形态 = 300 条 UPDATE；批量 = **1 条** |
| ② | 批读闸语义等价 | 20 依赖 × 15 次执行（+每依赖 1 条 synthetic）：批量 `DISTINCT ON` 与逐任务 `areDependenciesSatisfied` **逐下游布尔值一致**，且**选出的行 id 相同** | 去掉 `synthetic=false` ⇒ 结论翻转为全 cancelled |
| ③ | deadLetterToSubscribers | W=300：**写语句恰 2 条**（1 INSERT + 1 聚合 UPDATE）；300 行死信逐列核对（eventType/error/attempts/payload jsonb 往返）；`consecutiveFailures` 全 +1；同批 `createdAt` 全部相同 | 逐订阅 save+update = **600 条** |
| ④ | expireStalePending | W=300 pending + 5 granted + 5 denied + 10 fresh：只 300 张变 expired，**UPDATE 仅 1 条且带 RETURNING**，`sessionIds` = 命中行去重集 | 逐行旧实现 = **300 条** UPDATE；同构对拍批 30 vs 30 |
| ⑤ | 扇出整体 | `resolveDependencyFanoutBatch`（300 下游）= **2 条语句**（DISTINCT ON + 批量 claim），300 行 `lastTriggerTime` 写为**同一时间戳** | 逐任务旧路径 = **600 条** |
| ⑥ | **缺陷登记**（见 §5） | 绑定参数越 65534 ⇒ 整批抛错 | — |

## 3. 语句数实测（与单测结论对拍）

| 路径 | 单测（假 repo） | **真 PG 实测** | 一致？ |
|---|---|---|---|
| `deadLetterToSubscribers` W=300 | 2 | **2**（1 INSERT + 1 UPDATE） | ✅ |
| `expireStalePending` W=300 | 1 UPDATE（+1 find） | **1 UPDATE**（带 RETURNING）+ 1 find | ✅ |
| 闸 + claim 扇出 W=300 | 2 | **2**（DISTINCT ON + UPDATE） | ✅ |
| 整体扇出（含找下游/读原值） | 4 | **4**（2 条为批量闸+claim，另 2 条在 `triggerDependentTasks` 内） | ✅ |
| 旧实现基线 W=300 | 602 | **600**（2W，逐任务实测） | ✅ |

**结论：三处批量化的语句数与单测结论完全一致**，没有「单测里省了、真库没省」的落差。

## 4. 与单测结论的一致 / 不一致

**一致**（单测结论被真库确认）：
- 三条路径语句数恒定、与 W 无关；
- `RETURNING` 只回真正命中的行（并发下不误收、不误杀）；
- 批量 `insert` 落库行内容与逐行 `save` 逐字相同（uuid 客户端生成、`DEFAULT now()`、jsonb 往返）。

**单测无法覆盖、真库才暴露的**（均为**已登记的等价性取舍**，非缺陷）：
1. **并发下 `lastTriggerTime` 同批共享一个 `claimedAt`** —— 真库证实 300 行时间戳**完全相同**。
   单测的假时钟看不出来。已由 `dependency-claim.util.ts` 头注 ④ 登记，对 10s 窗口无影响。
2. **同批死信 `createdAt` 相同** —— 真库证实 `COUNT(DISTINCT createdAt)=1`。头注已登记。
3. 一个**测试方法学**教训（不是产品缺陷）：最初用「两批 `claimedAt` 毫秒值不同」证明
   「只写一次」，实测偶发同毫秒 ⇒ 断言退化。改用 **PG 行触发器**计数才可靠（见 ①）。

## 5. 发现的真实问题（**未修，交 lead 派发**）

### P1 · 三条批量写路径均无 chunk，绑定参数超 65534 即**整批静默失败**

PG 扩展协议绑定参数上限 **65535**（wire protocol Int16 计数）。三条路径都把 W 个 id
展开成 W 个 `IN (:...ids)` 绑定参数，**没有任何分片**，超限时整条语句被 PG 拒绝
（`bind message has N parameter formats but 0 parameters`）——**不是慢，是该批一行都不写**。

实测阈值（PG 16.15，`⑥` 用例钉住）：`n=65530` OK；`n=65534` **FAIL**（+1 参数即越界）。

| 文件:行 | 触发条件 | 建议修法 | 优先级 |
|---|---|---|---|
| `apps/admin-api/src/modules/task/dependency-claim.util.ts:115`（`IN (:...ids)` + `:windowStart`，`:118` RETURNING） | 单次扇出下游数 ≥ 65534 | 按 500~1000 分片循环，各片独立 `claimedAt` 或共享同一 `claimedAt`（后者保持回滚 CAS 语义）；合并各片 `claimedIds` | **P2**（>6.5 万下游的 DAG 罕见，但一旦发生是**静默全丢**扇出） |
| `apps/admin-api/src/modules/task/dependency-gate.util.ts:188` 与 `:205`（`dep.taskId IN (:...ids)`） | `allDepIds` 去重后 ≥ 65534 —— **比上一条现实得多**：参数总量 = 所有下游的所有依赖去重数，300 下游 × 300 依赖 = 9 万 | 同上分片；或改走 `= ANY(:ids::uuid[])` **单数组参数**（1 个参数，彻底消除该上限） | **P1**（大 DAG 汇合点可达） |
| `apps/admin-api/src/modules/agent/runtime/agent-approvals.service.ts:885`（`"id" IN (:...ids)`）+ `:871` 的 `find` **无 take** | 陈旧 pending 单积压 ≥ 65534 | 分片 UPDATE；`find` 加 `take` 上限（如 5000）+ 多轮扫描（照 `cappedBatchedDelete` 的轮数/墙钟双闸先例） | **P2** |

**共同建议（最优解）**：`IN (:...ids)` → `= ANY(:ids::uuid[])`。TypeORM 支持数组绑定，
PG 侧是**单个** `uuid[]` 参数 ⇒ 彻底摆脱 65535 上限，且计划仍走索引。三处可统一改。

**当前后果链**：`claim` 抛错 → `triggerDependentTasks` 外层 catch 标 `fanoutFailed=true`、
不落 `depsFiredAt` ⇒ 依赖重复回调重放，但**重放仍会同样越界** ⇒ 该 DAG 分支永久卡死。
`expireStalePending` 抛错 → `sweepStaleApprovals` 的 try/catch 记 error 日志 ⇒ 陈旧单**永不过期**，
会话永久 `waiting_input`（正是 PK-19 要消灭的死状态）。

## 6. 未覆盖项（如实登记）

1. **`pg_stat_statements` 未安装** —— 语句数用 DataSource logger 计数（等效，且能拿到绑定参数）。
2. **网络传输层未覆盖**：`deadLetterToSubscribers` 的 HTTP 派发用真库但**不真发请求**（本轮的
   被测点是批量写与计数，不是投递）。
3. **`triggerDependentTasks` 整函数未进程内跑通** —— 它依赖 `TaskService` 的十几个协作者
   （executor/redis/事件总线），本轮只覆盖它调用的两个 util（闸 + claim）+ 整体语句数（⑤ 用
   `resolveDependencyFanoutBatch` 直接驱动）。**`trigger` 本身的失败回滚 CAS 未在真库验证**。
4. **批内兄弟依赖（菱形）路径未单独覆盖** —— 该路径刻意不进批量闸，走逐任务旧语义
   （`resolveDependencyClaimForTask` 的 sibling 分支），本轮未造菱形夹具。
5. **`dagRunId` 分支未覆盖** —— 批读闸的第二条 `DISTINCT ON`（同批次优先）未造数据验证；
   头注登记的「同批次行被 >500 条挤出窗口」差异未实测。
6. **超大 W 的性能**（不只是正确性）：65k 行单语句 UPDATE 的锁持有时间/膨胀未测。
7. **未跑全量**：按纪律只跑本 spec（`--runInBand -t "Round 8"`）。

## 7. 复跑命令

```bash
cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
  jest --config ./test/jest-e2e.json --runInBand -t "Round 8" batch-write-real-pg
```
