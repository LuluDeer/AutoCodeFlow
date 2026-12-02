# admin-api 热路径与数据层性能审计（只读）

- 仓库：`/data/project/AutoCodeFlow`，分支 `develop`，HEAD `28f8f41d`，审计日期 **2026-12-01**
- 范围：`apps/admin-api/src` 的 task/execution、executor dispatch、scheduler tick、callback 批处理、SSE/日志写入、notification、application/deployment、agent runtime 的 DB 访问，以及 `src/migrations` 的索引与约束
- 方法：CodeGraph 1.6.4（`codegraph explore/node --symbols-only/query`）优先探查，grep/read 仅用于确认常量、索引 SQL 与非代码文件；本机微基准 + bcrypt 实测
- **环境约束**：本机无可直连 PG/Redis，本轮**未起真库**。因此最高验证级别是「静态探查 + 模型微基准」，**没有一条 EXPLAIN 是真实执行的**（第 6 节逐条声明）
- 行号均为当前磁盘内容实际读过的行；代码块为逐字摘录

## 0. 结论摘要

| 编号 | 优先级 | 一句话 | 位置 |
|---|---|---|---|
| C1 | **P0** | 回调/日志流鉴权每请求**两次** `bcrypt.compare(cost 12)`，且 `AnyRow` 两个入口**零缓存** → libuv 线程池被打满，全进程 fs/dns/zlib 一起排队 | `task/execution-callback.controller.ts:243,272` + `executor/executor-credentials.collaborator.ts:230,284` |
| C2 | P1 | `GET /tasks/executions/all` **每页**发一次全量 `COUNT`（且与页查询串行），带 `taskName` 时退化成 `COUNT(DISTINCT)` over join；ILIKE 全库无 trigram 索引 | `task/execution-read.collaborator.ts:487,657,790` |
| C3 | P1 | 全量日志背填按页对**同一 S3 对象**做读-改-重压-重传，O(P²)；进程内日志缓存按条数（64）封顶不按字节 | `task/task.service.ts:4762-4783` + `task/execution-log.collaborator.ts:184-204` |
| C4 | P1 | `handleCallback` 批内**全串行**，失败项还在循环内同步等 LLM（含 1 次重试）→ 单请求可拖到数分钟，执行器超时后整批重发放大 | `task/execution-callback.collaborator.ts:305,498-505` |
| C5 | P1 | 每个终态事件（含 SUCCESS）触发一次不 await 的派发：**整表读订阅（含 secret，无 LIMIT、无缓存）** + 无界并行 POST | `event-subscriptions/outbound-event-dispatcher.service.ts:174-178,253-258,277-279` |
| C6 | P1 | 调度侧三处周期扫描把**整行 Task（含 `glueSource` 脚本正文、`runbook`）** 读进内存：misfire 两支每 5 分钟各扫一遍、互斥唤醒每 10s 扫、定时触发每拍读两次 | `scheduler/scheduler.service.ts:1292,1354,2462-2464,2877,3250` |
| C7 | P1 | 漏跑补偿 `hasExecutionInWindow` 按 `(taskId, startTime>)` 计数，但 `task_executions` **没有 `(taskId, startTime)` 索引**，只能走 `(taskId)` 前缀扫该任务全历史 | `scheduler/scheduler.service.ts:1568-1589` + `migrations/`（无该索引） |
| C8 | P2 | Agent SSE 两张进程内 Map（`accumulator` / `terminalKinds`）**全仓无淘汰点**，实测 5.8 KB/会话线性滞留 | `agent/runtime/agent-event-stream.service.ts:139-196,212` |

排序说明：C1 是唯一「单点即可拖垮整个进程」的项（线程池饱和），其余按「每单位请求/每秒的浪费 × 频率」排。

---

## C1 [P0] 回调/日志流鉴权每请求两次 `bcrypt.compare(cost 12)`，且无正缓存 → 线程池饱和

**文件:行号（逐字）**

`apps/admin-api/src/modules/task/execution-callback.controller.ts:243-246`（legacy 回调批量路径，逐唯一地址）

```ts
      const isValid = await this.executorService.validateTokenByAddressAnyRow(
        addr,
        token,
      );
```

`apps/admin-api/src/modules/task/execution-callback.controller.ts:272-275`（**同一批次、同一 (address, token)**，再算一遍）

```ts
      credentialExecutorIdByAddress.set(
        addr,
        await this.executorService.resolveCredentialExecutorId(addr, token),
      );
```

`apps/admin-api/src/modules/executor/executor-credentials.collaborator.ts:236-247`（`validateTokenByAddressAnyRow` 本体：无缓存，逐候选 bcrypt）

```ts
    const rows = await this.repo
      .createQueryBuilder("e")
      .addSelect("e.tokenHash")
      .where("e.address = :address", { address })
      .limit(this.maxCallbackSecretCandidates)
      .getMany();
    for (const row of rows) {
      if (!row.tokenHash) continue;
      // 每个候选都走完整比对；任一命中即持有该地址上某台的凭据。
      if (await bcrypt.compare(presented, row.tokenHash)) {
        return true;
      }
    }
```

`apps/admin-api/src/modules/executor/executor-credentials.collaborator.ts:289-298`（`resolveCredentialExecutorId`：同样的循环再跑一遍）

```ts
    const rows = await this.repo
      .createQueryBuilder("e")
      .addSelect("e.tokenHash")
      .where("e.address = :address", { address })
      .limit(this.maxCallbackSecretCandidates)
      .getMany();
    for (const row of rows) {
      if (!row.tokenHash) continue;
      if (await bcrypt.compare(presented, row.tokenHash)) return row.id;
    }
```

哈希成本在 `modules/executor/executor.service.ts:6844`：`const tokenHash = await bcrypt.hash(token, 12);`（cost=12）。

**触发路径**

1. **执行器终态回调** `POST /executions/callback` → `callback()` → 批次内每个**唯一地址**：`validateTokenByAddressAnyRow`（1 次 bcrypt）+ `resolveCredentialExecutorId`（再一次 bcrypt）。执行器侧批量上限 100 条（`executor-node` 的 `CALLBACK_BATCH_SIZE`），单机机队通常 1 个地址 → 每请求 2 次。
2. **实时日志流** `POST /executions/:id/logs`（`execution-callback.controller.ts:503-507`）→ `authorizeExecutionWrite()` → **每个日志分片** 1 次 bcrypt。执行器边跑边推，长时间运行的任务会持续命中。
3. 限流是按 IP 的（`THROTTLE_CALLBACK_LIMIT`/`THROTTLE_LOG_STREAM_LIMIT`，controller:72-77），多执行器同 NAT/同宿主时按 IP 分组后总量可叠加。

**影响（本机实测）**

```text
$ cd apps/admin-api && node -e "<bcrypt cost 12 三测>"
{ "hash_ms": 206, "compare_avg_ms": 187.2,
  "sixteen_concurrent_ms": 766, "per_bcrypt_in_16": 47.9 }
```

- 单次 `bcrypt.compare` ≈ **187 ms**（cost 12，本机）。
- 16 并发总耗时 766 ms ⇒ 吞吐 ≈ **21 次/s**（`UV_THREADPOOL_SIZE` 默认 4 ÷ 0.187 s）。
- 单次回调请求 = 2 × 187 ≈ **374 ms 线程池占用**；即 **≈10 req/s** 的（回调 + 日志分片）合计就把默认线程池占满。
- 线程池是全进程共享的：占满时 pino 落盘、S3 读（C3）、`zlib` gzip、`dns`、其它 crypto 全部排队 —— 现象是「admin-api 整体变慢」，而不是「回调慢」，排障方向会被误导。
- 其中 50% 是**纯重复**：同一 `(addr, token)` 在同一请求里被算了两遍。

**最小修法**

1. `ExecutorCredentials.validateTokenByAddressAnyRow` 接上**已存在**的正缓存机制（`tokenValidationCache` + `rememberTokenValidation` + `evictTokenValidationsFor`，见同文件 364-408 行；`validateTokenByAddress`/`getCallbackSecretByAddress` 早已这么做）：

```ts
const cacheKey = this.identityKey(address, presented);   // 与既有口径同源
const hit = this.tokenValidationCache.get(cacheKey);
if (hit && Date.now() - hit.cachedAt < this.tokenCacheTtlMs) return true;
// …原逻辑…
// 命中分支：this.rememberTokenValidation(cacheKey, address, Date.now());
```

2. 删掉 `controller:272-275` 的第二次 bcrypt：让 `validateTokenByAddressAnyRow` 返回 `{ valid, rowId }`（命中行即 `resolveCredentialExecutorId` 的返回值），controller 一次调用拿两件事。语义等价（两者都是「同址任一行 tokenHash 命中」）。
3. `resolveExecutorIdByFingerprint`（controller:232-237）在**每条 item** 上都查一次库；同批执行器指纹相同 → 请求内按 `fingerprint` 做 Map 去重即可（100 条批从 100 次 SELECT 降到 1 次）。

**验证命令**

```bash
# 成本复测（已跑，见上）
cd apps/admin-api && node -e "const b=require('bcrypt');(async()=>{const h=await b.hash('t',12);const t=Date.now();for(let i=0;i<5;i++)await b.compare('t',h);console.log((Date.now()-t)/5)})()"
# 回归（单文件、--runInBand）
npx jest apps/admin-api/src/modules/task/__tests__/execution-callback.controller.spec.ts --runInBand
npx jest apps/admin-api/src/modules/task/__tests__/execution-log-stream.controller.spec.ts --runInBand
# 断言「只 bcrypt 一次」：对 validateTokenByAddressAnyRow / resolveCredentialExecutorId 加 spy，
# 3-item 单地址批 → 由 2 次降到 1 次；100-item 批 → resolveExecutorIdByFingerprint 由 100 次降到 1 次
```

**风险与回归面**

- 正缓存 TTL 内「已轮换/已删除凭据仍可通过」的窗口——与既有 `tokenValidationCache` 同等代价；必须确认 rotate/remove 路径调用 `evictTokenValidationsFor(address)` 覆盖本方法写入的键（现覆盖 `validateTokenByAddress` 的键，键形态相同则天然覆盖）。
- 合并两次校验会改变 ADR-017「行身份」的取值来源：语义必须仍是「任一 tokenHash 命中行的 id」，同址多行时取首个命中（现状即如此）。
- 相关装配断言在 `execution-callback.throttle.spec.ts`、`executor-terminal-states.spec.ts`。

---

## C2 [P1] `GET /tasks/executions/all`：每页一次全量 COUNT（与页查询串行）+ ILIKE 无 trigram

**文件:行号（逐字）**

`apps/admin-api/src/modules/task/execution-read.collaborator.ts:784-790`（keyset 分支：先 count，后取页）

```ts
    // total 必须在**加游标谓词之前**取：typeorm 的 executeCountQuery 只清
    // orderBy/groupBy/offset/limit/skip/take，**WHERE 原样保留**
    // （node_modules/typeorm/query-builder/SelectQueryBuilder.js:1856 实测），
    // 所以带着游标谓词去 count 得到的是「剩余条数」——第 1 页「共 11 条」、
    // 第 2 页「共 9 条」，用户在同一个筛选条件下看着总数凭空变少。
    // 原注释写的是「不含游标下界」，与实现相反（注释是对的意图，代码是错的）。
    const total = await qb.getCount();
```

`apps/admin-api/src/modules/task/execution-read.collaborator.ts:806-811`（页查询在 count **之后**，同一条连接上串行）

```ts
    // 多取一行：用"有没有第 N+1 行"判断 hasMore，避免额外的 exists 查询。
    qb.take(p.pageSize + 1);

    // 两次查询**顺序**执行（不 Promise.all 同一个 qb）：getMany 会改写
    // expressionMap.queryEntity，与并发的 getCount 抢同一个可变对象不安全。
    const rows = await qb.getMany();
```

`apps/admin-api/src/modules/task/execution-read.collaborator.ts:657-668`（带 `taskName` 时挂 join，且 ILIKE 两侧都有）

```ts
    if (p.taskName || p.projectId || p.runtime) {
      qb.leftJoin("tasks", "t", "t.id = e.taskId");
    }
    if (p.taskName) {
      // taskName 过滤：命中执行行自身的 taskName，或命中 tasks 表名称
      //（保留 join 仅用于此过滤场景）
      // NETOPT-3⑤: API-09 同款转义——`_`/`%` 必须按字面量匹配（搜
      // `zhang_san` 不应命中 `zhangXsan`），否则搜索结果静默变宽、运维
      // 会据错误结果集得出错误结论。
      qb.andWhere("(e.taskName ILIKE :taskName OR t.name ILIKE :taskName)", {
        taskName: `%${escapeLikePattern(p.taskName)}%`,
      });
    }
```

OFFSET 分支同病：`execution-read.collaborator.ts:487` `const [list, total] = await qb.getManyAndCount();` —— TypeORM 的 `getManyAndCount()` 内部也是「先取实体、再 `executeCountQuery`」**串行**（`apps/admin-api/node_modules/typeorm/query-builder/SelectQueryBuilder.js:938-942`），并保留 join。

**触发路径**

- `ExecutionsPage` 每次翻页 / 改筛选 → `useExecutionsList` → `tasksApi.allExecutions`（默认不带 `cursor` ⇒ OFFSET + `getManyAndCount`；打开稳定翻页开关 ⇒ keyset + 串行 `getCount`）。
- `CommandPalette` 每个防抖窗口发一次 `allExecutions({page:1,pageSize:20,taskName:kw})`（`apps/admin-web/src/components/CommandPalette.tsx:405`），是**全局搜索**路径，`taskName` 每次都在。
- 页面 SSE 断线兜底轮询 30s 一次（`sseFallbackRefetchInterval`）。

**影响（估算，附推导）**

- 无过滤：`COUNT(1)`（无 join 时 TypeORM 用 `COUNT(1)`）→ 可走 `idx_task_executions_created_at` 的 index-only scan，但仍是**全索引**：500 万行 ⇒ 约 0.3-0.8 s/次（估算，取决于索引驻留）。
- 带 `taskName`：join 存在 ⇒ TypeORM 生成 `COUNT(DISTINCT("e"."id"))`（`SelectQueryBuilder.js:1784-1802`），PG 只能 Hash Join + Seq Scan `task_executions`（**全库无 `pg_trgm`/`gin_trgm_ops`**，`ILIKE '%kw%'` 无法用任何 btree）⇒ 500 万行宽表 2-8 s/次（估算）。
- 且**每页付两遍扫描**（count + page 各自扫一遍），两次串行 ⇒ 首字节延迟 = COUNT + 页查询。
- 索引现状：`migrations/1717473142683-AddPerformanceIndexes.ts:19-21` 只有单列 `idx_task_executions_created_at ("createdAt")`，**没有 `("createdAt" DESC, "id" DESC)` 复合**（`id` 决胜键只在 `("taskId","createdAt" DESC,"id" DESC)` 里出现，见 `1790000000049:52-53`）⇒ 深 keyset 的 `(createdAt, id) < (...)` 只推得出弱边界。

**最小修法**

1. **并行化**：`getCount` 与 `getMany` 用 `qb.clone()` 分体（注释担心的正是「同一个可变 qb 对象并发」），两分支都改：
   ```ts
   const countQb = qb.clone();          // clone 后再 take/andWhere 游标
   const [total, rows] = await Promise.all([countQb.getCount(), qb.getMany()]);
   ```
2. **模糊过滤下的 total 降级**：`taskName`/`executorAddress` 存在时不再算精确总数（响应已有 `nextCursor` 表达「还有下一页」；`total` 改用 `hasMore ? -1 : 累计行数` 或 60s 缓存值），把 seq scan 从每页 1 次降到 0 次。
3. **若要保留精确模糊检索**：
   ```sql
   CREATE EXTENSION IF NOT EXISTS pg_trgm;
   CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_task_executions_task_name_trgm
     ON task_executions USING gin ("taskName" gin_trgm_ops);
   -- tasks.name 同理（OR 的另一侧）；否则 OR 两侧只要一侧无索引就整条退化
   ```
4. **深翻页排序键**：`CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_task_executions_created_at_id ON task_executions ("createdAt" DESC, "id" DESC)`（形态照 `migrations/1790000000075-AddTasksCreatedAtIdIndex.ts:34-35`）。

**验证命令**

```sql
-- 现状 vs 改后（本机无库，未执行；需在预发/影子库跑）
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM task_executions;                       -- 期望: Index Only Scan → 变快
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(DISTINCT e.id) FROM task_executions e
  LEFT JOIN tasks t ON t.id = e."taskId"
 WHERE e."taskName" ILIKE '%pay%' OR t.name ILIKE '%pay%';  -- 期望: Seq Scan → Bitmap Index Scan (trigram)
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM task_executions e
 WHERE (e."createdAt", e.id) < (now() - interval '1 day', '00000000-0000-0000-0000-000000000000')
 ORDER BY e."createdAt" DESC, e.id DESC LIMIT 21;            -- 期望: Sort/Incremental Sort 消失
```

```bash
npx jest apps/admin-api/src/modules/task/__tests__/all-executions-keyset-pagination.spec.ts --runInBand
npx jest apps/admin-api/src/modules/task/__tests__/execution-read.collaborator.spec.ts --runInBand
# 追加断言：单页请求对 execRepo 的 count/getMany 调用合计仍为 2，且并发（mock 返回 deferred promise 验证时序）
```

**风险与回归面**

- `total` 语义变化（改为「近似/未知」）会影响前端分页器与 `CommandPalette` 的 total 显示（`page.total ?? items.length`），需同步前端分支。
- `pg_trgm` 需要超级用户装 extension；GIN 索引对 `task_executions`（最高频写入大表）有写入放大，必须 `CONCURRENTLY` 且 `SET statement_timeout = 0`（仓库既有纪律，见 `1790000000049:29-35`）。
- OFFSET 分支并行化后 `page` 深翻仍需扫过前 N 页（既有 `@Max(10000)` 上限兜底）。

---

## C3 [P1] 全量日志背填：分页 append 对同一 S3 对象读-改-重压-重传，O(P²)

**文件:行号（逐字）**

`apps/admin-api/src/modules/task/task.service.ts:4755-4762`（作者自己写下的成本结论）

```ts
      // 这里在累计超帽时停止背填并 warn：宁可少背一段可诊断的日志，不写入
      // 一个读不出来的对象。O(P²) 的读回/重压仍在（异步 gzip 已止血同步阻塞），
      // 结构性解法（每页独立对象 + manifest）留待后续。
      let totalBytes = 0;
      for (let page = 0; page < MAX_PAGES; page++) {
```

`apps/admin-api/src/modules/task/task.service.ts:4777-4783`（每页一次 `append:true` 的落盘）

```ts
        // Persist each page as it arrives — never accumulate the entire log
        // in memory. R4-P1: page 0 replaces any stale rows; later pages must
        // APPEND (storeLogLines' replace semantics would delete the previous
        // pages, leaving only the final page for any log > PAGE_LIMIT lines).
        // storeLogLines re-numbers lineNumber to start at the global offset
        // so the DB row numbers reflect absolute positions.
        await this.storeLogLines(execution.id, chunk, fromLine, {
          append: page > 0,
        });
```

**触发路径**：执行到达终态 → `handleCallback` → `backfillFullLogsFromExecutor`（拉执行器全量日志）→ 页循环（`MAX_PAGES=200`、`PAGE_LIMIT=2000`）。每页 `storeLogLines(..., {append:true})` 在 S3 存储模式下必须「GET 现有对象 → 在内存拼接新页 → gzip → PUT 回同一 key」（`modules/task/execution-log.collaborator.ts:184-204`）。

**影响（估算 + 一项实测）**

- 20 万行日志（100 页）：第 P 页要重传前 P 页全部内容 ⇒ 总写入量 ∝ P²/2 ⇒ 约 **100×** 放大（估算）。
- gzip 走异步线程池 —— 与 C1 的 bcrypt 抢**同一组** 4 个线程，两者叠加时互相拖慢（这条让 C1 的 P0 更严重）。
- 进程内 `S3_LOG_CONTENT_CACHE` 按 **64 条**封顶而非按字节（`execution-log.collaborator.ts:68-79`）：病态上限 64 × ~100 MB。

**最小修法**

1. 结构性：背填改为**每页独立对象** + manifest（作者已注明为「留待后续」的结构性解法）——写入量 O(P)。
2. 过渡解：`storeLogLines` 增加 `append` 的头部缓冲——把「本执行本次背填已累计的字节」留在进程内，最后一次 PUT 全量（内存峰值 = 单次背填总字节，受 `MAX_LOG_BYTES` 帽约束），或按 8 MB 分片对象 + 顺序 manifest。
3. `S3_LOG_CONTENT_CACHE` 改为按字节 LRU（例如 256 MB 上限）。

**验证命令**

```bash
npx jest apps/admin-api/src/modules/task/__tests__/log-storage.spec.ts --runInBand
# 断言：同一 execution 的 10 页背填，S3 putObject 调用次数由 10 次 → 1 次（或对象数 = ceil(bytes/8MB)）
# 微基准（可离线）：把 storeLogLines 的 S3 adapter 换成本地内存 map，跑 100 页 2000 行，统计累计写入字节
```

**风险与回归面**：S3 对象布局是读面契约（`getStream` 按对象逐行读、`logObjectKey` 单值列）——改布局需要读侧（`execution-log-read.collaborator.ts:584-609` 的 S3 分支）与保留期清理（`s3-log-object-retention.service.ts`）同步；旧对象需兼容读。

---

## C4 [P1] `handleCallback` 批内全串行，失败项在循环内同步等 LLM

**文件:行号（逐字）**

`apps/admin-api/src/modules/task/execution-callback.collaborator.ts:305`（批内逐条串行，循环体内含 await）

```ts
    for (const cb of callbacks) {
      try {
        const execution = executionById
          ? executionById.get(cb.executionId)
          : await this.deps.execRepo.findOne({ where: { id: cb.executionId } });
```

`apps/admin-api/src/modules/task/execution-callback.collaborator.ts:498-505`（失败项在循环里**同步等** AI 分析）

```ts
          const analysis = await this.autoAnalyzeCallbackFailure(
            failureTask,
            cb,
            failureReason,
          );
          if (analysis) {
            execution.aiAnalysis = analysis;
            patch.aiAnalysis = analysis;
          }
```

`apps/admin-api/src/modules/ai/ai-analysis.service.ts:69-75`（LLM 调用 + 重试，全部在请求线程内）

```ts
    for (let attempt = 0; attempt <= AI_ANALYSIS_RETRIES; attempt++) {
      try {
        const analysis = await this.aiService.analyzeFailure(
          task,
          logs,
          context,
        );
```

**触发路径**：执行器一次 `POST /executions/callback` 携带最多 100 条终态（`CALLBACK_BATCH_SIZE=100`）→ 逐条处理；每条要做「条件 UPDATE 终态 + 收尾记录 + 日志落盘」若干往返，**失败条目额外做一次 LLM 调用（含 1 次重试）**。执行器侧有回调超时，超时后整批重发。

**影响（估算）**：100 条批 × 每条约 6 次 DB 往返 ≈ **600 次串行往返**；若其中 10 条失败且 LLM 每次 2-10 s ⇒ 单请求 20-100 s+。超过执行器超时 ⇒ 整批重发 ⇒ 同一批终态被重复处理（幂等靠条件 UPDATE 兜住，但 DB/网络负载翻倍，且 C1 的 bcrypt 也跟着翻倍）。

**最小修法**

1. 把批内改成**有界并发**（`p-limit`/手写信号量，`CALLBACK_BATCH_CONCURRENCY=8`）：批内各条只共享「executionById/taskById 预取」，彼此无写依赖（终态写都是条件 UPDATE，幂等）。
2. LLM 分析移出请求路径：落一条 outbox/队列 job（仓库已有 `event-subscriptions` outbox 与 `task-queue`），回调请求里只写 `failureReason`。
3. 若必须同步，至少给 `autoAnalyzeCallbackFailure` 一个整体预算（如 3 s）并在超预算时跳过。

**验证命令**

```bash
npx jest apps/admin-api/src/modules/task/__tests__/execution-callback.collaborator.spec.ts --runInBand
# 断言：10 条批（含 2 条失败）时，aiService.analyzeFailure 调用不再发生在 handleCallback 的 await 链上
# （改为断言 enqueue 被调用 2 次 / 或总耗时 < 固定预算）
```

**风险与回归面**：并发化后同一批内可能出现「同一 task 的两条终态并发」——终态条件 UPDATE 与 `recordFinalizations` 已按 id 幂等，但 retry 预算兑现（`scheduleRetryAfterRecovery`）需要确认不会因并发而对同一任务派发两次（预算检查是内存 + 条件写，建议保持「同一 taskId 串行、跨 taskId 并发」的分组并发）。

---

## C5 [P1] 出站事件派发：每个终态事件整表读订阅（含 secret）+ 无界并行 POST + 不 await

**文件:行号（逐字）**

`apps/admin-api/src/modules/event-subscriptions/outbound-event-dispatcher.service.ts:253-258`（无 LIMIT、无缓存、带 secret）

```ts
      subs = await this.subRepo
        .createQueryBuilder("sub")
        .addSelect("sub.secret")
        .where("sub.enabled = true")
        .getMany();
```

`apps/admin-api/src/modules/event-subscriptions/outbound-event-dispatcher.service.ts:277-279`（**所有**订阅一次性并行投递，无并发上限）

```ts
    const outcomes = await Promise.all(
      targets.map((sub) => this.deliverOnceAndRecord(sub, eventName, payload)),
    );
```

`apps/admin-api/src/modules/event-subscriptions/outbound-event-dispatcher.service.ts:174-178`（总线监听器里**不 await** 地起派发，事件风暴即无背压）

```ts
  private subscribe(eventName: DomainEventName): void {
    const listener = (payload: unknown): void => {
      // dispatchAsync 内部全程兜底（逐订阅 try/catch），此处再包一层保险丝。
      try {
        this.dispatch(eventName, payload);
```

**触发路径**：`DOMAIN_EVENTS.EXECUTION_COMPLETED/FAILED/KILLED` 任一发布（每次执行终态）→ 监听器 `this.dispatch(eventName, payload)`（不 await）→ ①落 outbox ②**整表读 `event_subscriptions`（含 secret）** ③按 `eventTypes` 过滤 ④`Promise.all` 全量并行 POST。

**影响（估算）**：终态事件频率 = 执行完成率（批量场景可到每秒数十）。每次事件一次全表读（订阅表通常几十行，含 secret 文本），并可能对每个订阅发起一次 HTTP（含重试在 outbox 扫描侧）。无背压 ⇒ 事件风暴时进程内并发 HTTP 数 = 事件数 × 订阅数，出站连接与内存同时膨胀；与 C1/C3 争同一个线程池。

**最小修法**

1. 订阅快照加进程内缓存（TTL 30 s，`NotificationChannelConfigStore` 的同款 store 模式已在仓库里，可直接复用），变更时 `invalidate`。
2. `Promise.all` → 有界并发（信号量，例如 8），并对出站加超时与总预算。
3. 高频事件（SUCCESS 完成）默认不走实时派发，交 outbox 扫描批处理（保留 outbox 作为唯一事实源）。

**验证命令**

```bash
npx jest apps/admin-api/src/modules/event-subscriptions/__tests__/outbound-event-dispatcher.spec.ts --runInBand
# 断言：连续 50 个事件后 subRepo 查询次数 = 1（缓存生效）；同时在飞 POST 数 ≤ 8
```

**风险与回归面**：缓存会延迟「禁用订阅立即生效」（可接受区间由 TTL 决定，或在 `setEnabled` 处显式 invalidate）；出站顺序从「全部并行」变为「有界并行」后，单订阅内的事件顺序需保持（同一订阅串行）。

---

## C6 [P1] 调度侧周期扫描反复把整行 Task（含脚本正文）读进内存

**文件:行号（逐字）**

`apps/admin-api/src/modules/scheduler/scheduler.service.ts:1354-1358`（`checkMisfiresBody`，每 5 分钟、每页 1000 行、**无 select 投影**）

```ts
      const tasks = await this.taskRepo.find({
        where,
        order: { id: "ASC" },
        take: ACTIVE_TASK_PAGE_SIZE,
      });
```

`apps/admin-api/src/modules/scheduler/scheduler.service.ts:1292-1296`（`auditMissedFirePointsBody`，同样每 5 分钟、同样无投影）

```ts
      const tasks = await this.taskRepo.find({
        where,
        order: { id: "ASC" },
        take: ACTIVE_TASK_PAGE_SIZE,
      });
```

`apps/admin-api/src/modules/scheduler/scheduler.service.ts:2462-2464`（互斥唤醒，每 10 s：`findBy` 同样整行）

```ts
      const taskIds = [...new Set(waiting.map((e) => e.taskId))];
      const tasks = await this.taskRepo.findBy({ id: In(taskIds) });
```

`apps/admin-api/src/modules/scheduler/scheduler.service.ts:2877-2879` + `:3250-3252`（**同一次 cron 触发读两次整行 Task**）

```ts
      const taskRecord = await this.taskRepo.findOne({
        where: { id: task.id, status: TaskStatus.ACTIVE },
      });
```
```ts
              const latest = await this.taskRepo.findOne({
                where: { id: taskId, status: TaskStatus.ACTIVE },
              });
```

列宽依据：`modules/task/entities/task.entity.ts:420` `@Column({ type: "text", nullable: true }) glueSource: string | null;`、`:441` `runbook`（text）、以及 `dependencies`/`requirements`/`params`/`maintenanceWindows` 四个 jsonb。

**触发路径与频率**

- `checkMisfires` + `auditMissedFirePoints`：都挂 `@Cron("0 */5 * * * *")` ⇒ **每 5 分钟各扫一遍全部 ACTIVE 任务**，每页 1000 行整行实体。
- `wakeMutexQueuedExecutions`：10 s 一次，最多 10 轮 × 200 行 WAITING 执行 → 其 taskId 去重后 `findBy` 整行。
- 每次 cron/fixed_rate 触发：`scheduleOne` 的 `findOne` 与 `enqueue` 内的 `findOne` 读**同一行两次**。
- 且 `checkMisfiresBody` 在内存里 `continue` 掉非 cron/fixed_rate 任务（`scheduler.service.ts:1367-1372`）——**manual/webhook/api 任务被整行读出来又丢掉**。

**影响（估算）**：N=2000 active、平均行宽 8 KB（脚本 + runbook + jsonb）⇒ 每 5 分钟 2 × 2000 × 8 KB ≈ **32 MB** 的库→进程搬运与实体水合（日 ≈ 9 GB，估算）；若 80% 是手动任务，其中 80% 纯浪费。互斥唤醒在积压时再加 10 s × 200 行。全部是 CPU/GC 与 pino 无关的无效工作。

**最小修法**

1. 两支扫描都加 `select` 投影，只取判定所需列：`id, name, status, triggerType, cronExpression, fixedRate, timezone, lastTriggerTime, misfireStrategy, consumedFirePointAt, maintenanceWindows, dependencies, runOnUpstreamFailure` —— **排除 `glueSource`/`runbook`/`params`/`requirements`/`codeSource`**。
2. `checkMisfiresBody` 的 `where` 下推 `triggerType: In([TaskTriggerType.CRON, TaskTriggerType.FIXED_RATE])`（`idx_tasks_status_id` 仍命中，keyset 游标按 id 递增不受影响）——把「读出来再丢弃」变成「不读」。
3. 两支 5 分钟扫描合并成一次分页遍历、两个判定共用同一批行（两种判据互不写库，只在末尾各自收集候选）。
4. `enqueue(task, ...)` 增加可选参数 `freshTask?: Task`，让 `scheduleOne` 把刚读到的 `latest` 传下去（同一毫秒级快照，`status===ACTIVE` 已在前一步校验）；或至少给两处 `findOne` 加投影。
5. `wakeMutexQueuedExecutions` 的 `findBy` 只取 `id, status`。

**验证命令**

```bash
npx jest apps/admin-api/src/modules/scheduler/__tests__/scheduler.service.fire-point-consumption.spec.ts --runInBand
npx jest apps/admin-api/src/modules/scheduler/__tests__/scheduler.service.finalization-guard.spec.ts --runInBand
# 追加断言：对 taskRepo.find 的入参快照断言含 select 且 where.triggerType 存在；
# 对 taskRepo.findOne 的调用次数断言：单次 cron 触发 = 1 次（现状 2 次）
```

**风险与回归面**：投影漏列会静默改变判定（`maintenanceWindows`/`dependencies`/`consumedFirePointAt` 都在判定链上，漏任何一个都会让补偿逻辑走偏）——建议用 `Pick<Task, …>` 类型约束 + 一条「投影列表 vs 判定链读取字段」的静态检查用例。`enqueue` 传参化会削弱 N8 的「触发时重读」保证，必须保留 `status === ACTIVE` 的复查（现状 `findOne` 的 where 已含）。

---

## C7 [P1] 漏跑补偿 `hasExecutionInWindow` 缺 `(taskId, startTime)` 索引

**文件:行号（逐字）**

`apps/admin-api/src/modules/scheduler/scheduler.service.ts:1572-1588`

```ts
    const count = await this.execRepo.count({
      where: {
        taskId,
        startTime: MoreThan(windowStart),
      },
    });
    if (count > 0) return true;
    // `startTime` 可能为 null（尚未开始的执行行）——回退查建行时刻。
    // 建行即代表「已占坑并入队」，同样算「这个落点已被认领」。
    const created = await this.execRepo.count({
      where: {
        taskId,
        startTime: IsNull(),
        createdAt: MoreThan(windowStart),
      },
    });
```

**索引现状（逐条核对 `src/migrations`，均为逐字）**

- `1717473142679-TaskExecutionForeignKey.ts:18`：`("taskId")`
- `1717473142683-AddPerformanceIndexes.ts:20,23`：`("createdAt")`、`("taskId","createdAt" DESC)`
- `1717473142691-AddMissingUniqueAndCompositeIndexes.ts:34-40`：`("executorAddress","status")`、`("executorAddress","startTime")`
- `1790000000026-AddRolloutAndRunningStartPartialIndexes.ts:27-29`：`("startTime") WHERE status='running'`（partial）
- `1790000000029-AddTaskExecutionDeclaredIndexes.ts:34-40`：`("taskId","status")`、`("status","createdAt")`
- `1790000000049-AddExecutionTaskCreatedAtIndex.ts:52-53`：`("taskId","createdAt" DESC,"id" DESC)`
- `1790000000055-AddTaskExecutionsExecutorId.ts:72`：`("executorId","startTime") WHERE status='running'`
- ⇒ **没有任何索引以 `(taskId, startTime)` 开头**

**触发路径**：`checkMisfires`（每 5 分钟）→ 对**已通过前两道判据的候选**（gap 超过 2×真实周期）调用 `hasExecutionInWindow`。候选的画像恰恰是「很久没跑的周期任务」，历史执行最多。

**影响（估算）**：第一条 count 只能用 `("taskId")` 前缀扫该任务**全部历史执行**的索引项（5 分钟 cron 跑两年 ≈ 20 万行/候选）。每 tick 每候选 1 次 ⇒ 10 个候选 × 20 万 = 200 万索引项/tick（估算；按 `startTime` 过滤发生在 heap 回表之后，甚至可能退回顺序扫）。第二条 count `(taskId, createdAt)` 已被 `("taskId","createdAt" DESC,"id" DESC)` 覆盖，无问题。

**最小修法**

```sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_task_executions_task_start
  ON task_executions ("taskId", "startTime");
-- 若确认该查询永远不需要 startTime 为 NULL 的行，可加 WHERE "startTime" IS NOT NULL 收窄体积
```

（并发建、`SET statement_timeout = 0`，与 `1790000000049` 同纪律。）

**验证命令**

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM task_executions
 WHERE "taskId" = '<UUID>' AND "startTime" > now() - interval '2 hours';
-- 期望：Index Only Scan using idx_task_executions_task_start（现状：Index Scan on ...task_id + Filter）
```

```bash
npx jest apps/admin-api/src/modules/scheduler/__tests__/scheduler.service.fire-point-consumption.spec.ts --runInBand
```

**风险与回归面**：`task_executions` 是最高频写入大表，多一条复合索引带来写放大；`CONCURRENTLY` 失败会留下 invalid 索引（需 `DROP INDEX CONCURRENTLY` 重试，仓库已有同款运维注记）。

---

## C8 [P2] Agent SSE 两张进程内 Map 无淘汰点（内存随会话数线性滞留）

**文件:行号（逐字）**

`apps/admin-api/src/modules/agent/runtime/agent-event-stream.service.ts:160-171`（每会话最多 256 + 256 片，`entries` 只在 `clear()` 里删）

```ts
    if (frame.type === "token_delta") {
      entry.tokens.push(frame.text);
      if (entry.tokens.length > 256) entry.tokens.shift();
    } else if (frame.type === "reasoning_delta") {
      entry.reasoning.push(frame.text);
      if (entry.reasoning.length > 256) entry.reasoning.shift();
    } else if (frame.type === "phase_changed") {
      entry.phase = frame.phase;
    }
    if (seq !== undefined) entry.lastSeq = Math.max(entry.lastSeq, seq);
    entry.updatedAt = Date.now();
    this.entries.set(sessionId, entry);
```

`apps/admin-api/src/modules/agent/runtime/agent-event-stream.service.ts:212`（终态屏障，只在显式 resume 时 delete）

```ts
  private readonly terminalKinds = new Map<string, number>();
```

**触发路径**：每个 agent 会话的每个 token/reasoning 帧 → `accumulator.append`。`accumulator.clear()` 在**全仓没有任何调用点**（`grep -rn "accumulator.clear" apps/ packages/` 仅命中定义与测试），`terminalKinds` 只在 `clearTerminalForResume`（`:236-238`）里删除。会话正常终态后两张表都不收缩。

**影响（本机实测模型）**

```text
$ node --expose-gc /tmp/perfapi/accumulator-retention.mjs 2000
{ "sessions": 2000, "sessionsRetained": 2000, "heapDeltaMB": 11.4,
  "perSessionKB": 5.8, "projected1kSessionsMB": 5.7, "projected10kSessionsMB": 56.9 }
```

即 **≈5.8 KB/会话** 永久滞留（模型复刻 `append` 的容量语义，非真实类实例；实际片段长度不同会等比缩放）。1 万会话 ≈ **57 MB**，且 `snapshot()` 每次刷新都会把 512 个片段 `join` 一遍（`:184-190`）。

**最小修法**

1. 终态帧路径（`:604-610` 与 `:359` 附近）写 `terminalKinds` 的同时调用 `this.accumulator.clear(sessionId)`（终态之后不再需要续传快照，前端靠 DB replay 与 `snapshot.active` 判定）。
2. `terminalKinds` 加容量上限 + 时间淘汰（复用 `CRON_PERIOD_ESTIMATE_CACHE` 同款「Map + 上限 + 定期清扫」模式，`scheduler.service.ts:522-526` 已有先例）；或合并进 `accumulator` 的条目（同生命周期）。
3. `snapshot()` 缓存拼接结果（`dirty` 标记），避免每次刷新 O(512) 拼接。

**验证命令**

```bash
npx jest apps/admin-api/src/modules/agent/__tests__/agent-event-stream-contract.spec.ts --runInBand
# 追加断言：推入终态帧后 accumulator.snapshot(sessionId) === null；连续 100 个会话终态后内部 Map.size === 0
node --expose-gc /tmp/perfapi/accumulator-retention.mjs 2000   # 现状基线（已跑）
```

**风险与回归面**：`clear` 时机过早会让「终态后 60 s 内刷新页面」丢掉最后一段流式内容——只应在**终态帧落库之后**清理，且前端已有 `fromSeq` 重放兜底（`replay()`，`:634-673`）。

---

## 次级观察（未达入选门槛，但都是真实现象）

| # | 位置 | 观察 |
|---|---|---|
| S1 | `task/execution-read.collaborator.ts:841-857` | `getExecutionStats` 三条查询里 `count({taskId, synthetic:false})` 与 `GROUP BY status` 完全同源，可内存求和删掉一条（每次任务详情页省 1 次全范围 count） |
| S2 | `metrics/executions-stream.controller.ts:243-275` | 每个 SSE 连接建连时 `find({select:{id}})` 拉该用户**全部**可见任务（无 take/无分页），多 Tab 时N 倍重复 |
| S3 | `scheduler/scheduler.service.ts:2455-2464` | 互斥唤醒的 `(createdAt > :c OR (createdAt = :c AND id > :i))` 在 `("status","createdAt")` 上只能走部分前缀 ⇒ BitmapOr + Sort，每 10 s 最多 10 轮 |
| S4 | `scheduler/scheduler.service.ts:1668-1687` | stale sweep 的 `find` 无 `select`，最多物化 20 000 行整行实体（`logs` text/`result` jsonb 通常为 NULL，但列元数据与 jsonb 解码仍付费） |
| S5 | `application/app-deployment-rollout.collaborator.ts:430-455` | upgrade-all 无 `take` 全表读某应用部署历史只为算 4 个计数；`("applicationId")` 被 `("applicationId","status")` 覆盖 |
| S6 | `task/execution-log-read.collaborator.ts:552-555` | 每条日志 SSE 流首轮 `taskRepo.findOne` 整行 Task（含 `glueSource`），只为读 `timeout` 配置 |
| S7 | `task/task.processor.ts:137,141` | 每次派发读整行 execution + 整行 Task（后者含脚本正文）；`job.data` 已只带 `executionId`（R-29），但两处 `findOne` 未加投影 |
| S8 | `micro-benchmark` 基线 | `node scripts/micro-benchmark.mjs` 通过：`store-log-lines` 10 000 行 avg 4.59 ms / p95 6.35 ms、`handle-callback` avg 0.14 ms、`dispatch-decision` avg 0.97 ms —— 纯 JS 侧热点健康，瓶颈都在 I/O 与线程池（C1-C7） |

---

## 5. 已验证 vs 未验证

**已验证（本机可复跑）**

1. bcrypt cost 12 成本：`compare_avg_ms=187.2`、16 并发 766 ms（吞吐 ≈21 次/s）——`apps/admin-api` 内 `require('bcrypt')` 实测；成本常数出自 `executor.service.ts:6844`。
2. Agent SSE 滞留模型：`/tmp/perfapi/accumulator-retention.mjs` → 5.8 KB/会话、10 000 会话 ≈ 56.9 MB（**模型复刻**，非真实类实例）。
3. 纯 JS 热点基线：`node scripts/micro-benchmark.mjs` → PASS（数字见 S8）。
4. 索引现状：逐条读过 `src/migrations` 的 `CREATE INDEX` 语句，确认 `task_executions` 无 `("createdAt","id")` 复合、无 `(taskId,"startTime")`、全库无 `pg_trgm`。
5. TypeORM 行为：`getManyAndCount()` 为「先实体、后 count」串行（`node_modules/typeorm/query-builder/SelectQueryBuilder.js:938-942`）；有 join 时 `computeCountExpression()` 退化为 `COUNT(DISTINCT(...))`（同文件 `:1796-1802`）；`executeCountQuery` 保留 WHERE 只清 order/limit（`:1863-1871`）。
6. 代码自陈的成本：C3 的 `O(P²)` 由作者注释直接写出（`task.service.ts:4758-4760`）。

**未验证（本轮明确没做）**

- **一条 EXPLAIN 都没跑**：本机无 PG，C2/C7 的所有计划与耗时数字均为**估算**，附了推导与待跑 SQL。
- 未跑任何 jest（只读审计，未改动代码；第 4 节各条的 `npx jest …` 是**改后应跑项**）。
- 未压测：C1 的「10 req/s 打满线程池」是容量推算（21 次/s ÷ 2），未做真实并发回调压测。
- 未验证生产行数假设（文中 500 万行 / 2000 active / 20 万行每任务为**假设值**，用于推导量级）。
- C4/C5 的容量数字（600 次往返、无界并行 HTTP 数）为结构性估算，未采样。

## 6. 本轮未覆盖

- `apps/admin-web`（前端首屏/渲染）、`apps/executor-python`、`apps/desktop`、`packages/*`。
- 通知深水区：`notification-digest.service.ts` 的 Redis 命令未 pipeline、`notification.service.ts:223,239` 两个定时器的触达语义。
- `event_outbox` 消费侧 claim SQL、`agent_tool_calls` 组合索引、`audit_logs` 列表（与 C2 同型的 `ILIKE '%…%'` + 每页 count，未单独量化）。
- Redis 侧容量与数据结构（pull 队列深度、`task:trigger:*` 锁 key 基数、stream 槽位）。
- 真实并发/故障注入压测（多副本 leader 切换、回调风暴、S3 慢速）——这需要真 PG + Redis，超出本机能力。
