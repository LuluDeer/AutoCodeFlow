# admin-api 运行时数据层审计（二轮·只读）

- 仓库：`/data/project/AutoCodeFlow`，分支 `develop`，审计日期 **2026-12-02**
- 范围（本轮）：`apps/admin-api/src` 的**运行时数据层**——列表端点 N+1 / 循环内 await / 无界 `find|getMany`、分页扫描与 keyset 一致性、事务边界（长事务、事务内网络/Redis）、批量写放大（逐行 save/整行回写）、缓存（Redis/内存）失效面与穿透、热点端点（agent / approvals / notifications / applications / audit）的查询形状
- **与首轮去重**：`api-perf.md` 的 C1（回调 bcrypt）、C2（执行列表 COUNT/trigram）、C3（日志背填）、C4（callback 批内串行）、C5（出站订阅）、C6（调度整行扫描）、C7（漏跑补偿缺索引）、C8（SSE Map）**不重复**。其中 C2 的 `tasks.name` trigram 与 C7 的 `(taskId, "startTime")` 已由迁移 `1790000000201-AddExecutionListIndexes.ts` 落地（见 §5 N9），本轮视其**已修复**并仅记录残差
- 方法：CodeGraph 1.6.4（`codegraph explore`）优先定位符号与调用链；`grep`/`read` 仅用于确认常量、迁移 SQL 与非代码面。**机械计数**用本机 node/grep 脚本实测（脚本见 §1），能数的一律数出来
- **级别口径**（§4.4 分级）：本机 `pg_isready` → `PG_UNAVAILABLE`、`redis-cli ping` → `REDIS_UNAVAILABLE`，本轮**没有真库**。因此全部条目最高级别 = **静态探查 + 本机机械计数**；文中所有 EXPLAIN/耗时数字都是**估算**并附推导，没有任何一条是真实执行结果
- 全程未改 `src`、未跑全量测试、未写修复代码

## 0. 结论摘要（按 ROI 排序）

| 编号 | 优先级 | 一句话 | 位置 | 级别 |
|---|---|---|---|---|
| R1 | **P1** | `GET /applications` 无 `take`/无投影读全表；非管理员再**全表读** `app_deployments` 后内存过滤——任务表单/产物页/应用页每次打开都付 | `application/application.service.ts:298,259-261,271-273` | 静态 |
| R2 | **P1** | `GET /executor-packages` keyset 分支 `total` 在**加了游标之后**才 `getCount()` ⇒ 每翻一页总数递减，且单测 mock 把这个缺陷遮住（mock 比生产"更正确"） | `executor-package/executor-package.service.ts:562,575,576` | 静态（TypeORM 源码实读 + 单测逐字比对） |
| R3 | **P1** | 审批收件箱 `pending()`：卡点行**已在内存**，却对每行再发一次 `findOne`（`explainConsumeFailure`）⇒ ≤ limit（默认 100/上限 200）次多余往返 | `agent/runtime/agent-inbox.service.ts:371-383` + `agent-approvals.service.ts:978-993` | 静态 |
| R4 | P2 | 上游失败取消下游：`for` 循环内 `execRepo.save()` **逐行 INSERT**（扇出宽度 = 往返次数） | `task/task.service.ts:4470-4510` | 静态 |
| R5 | P2 | 应用清理扇出：逐 `deploymentId` 串行 HTTP，且**每次都**重算 URL pin（DNS+TLS）与执行器 token | `application/application.service.ts:1294-1345,1327,1333` | 静态 |
| R6 | P2 | 审计列表：`action`/`username` 走 `ILIKE '%…%'`（前导通配）⇒ 既有 btree 全不可用；且每页 `COUNT` 与页查询**串行** | `audit/audit.service.ts:530-533,555-557,446,473,298-301` | 静态 |
| R7 | P2 | 失败告警聚合窗 `recordFailure`：**9 次串行 Redis 往返**（含 2 次 TOCTOU `hget`），恰在"告警风暴"场景上是热点 | `notification/notification-digest.service.ts:199-266` | 静态 + 机械计数（9） |
| R8 | P2 | `findPushTargets`：`skip/take` **OFFSET 全量分页**取整行 Executor（无投影），机队 E 行时 O(E²/500) 次索引扫描 | `executor/executor.service.ts:4854,4868-4878` | 静态 |

ROI 判据 = 「每单位用户动作浪费的往返/字节 × 该动作的真实频率」。R1/R2/R3 都是**打开页面就到手**的浪费，且修法都是局部改动（投影 + 一次批量/纯函数），故排在前面。

---

## 1. 本机机械计数（可复跑）

```bash
# ① 非测试 src 里「循环体含 await」的点位
cd apps/admin-api/src && node /tmp/rt2/scan-loops.mjs .      # 脚本见附录 A
#   结果：145 处 / 63 文件；头部：scheduler.service.ts 15、executor.service.ts 13、sop.service.ts 8

# ② 无界读（find/findBy/getMany 未带 take/limit/skip/first）
node /tmp/rt2/scan-unbounded.mjs .
#   结果：UNBOUNDED=73，BOUNDED=45（模块面，排除 __tests__/.spec.ts）

# ③ 事务体扫描（.transaction( 块内的语句数 / 网络与队列调用）
node /tmp/rt2/scan-tx.mjs .
#   结果：24 个事务点；最长 85 行块在 scheduler.service.ts:2087（其 .add( 落在事务外，见 §5 N4）
```

其他计数（grep 实测）：

- `getMany()` 调用点 **37** 处、`getManyAndCount()` **6** 处（`modules`，非测试）——`getMany()` 天然无界，是否安全取决于上游 `take`。
- `agent-inbox.service.ts` 的 `pending()` 查询数：**5 并行 + 1 批量标题 + 每卡点行 1 次**（N 部分即 R3）。
- `notification-digest.service.ts` 的 `recordFailure` 内 `await client.*` 次数：**9**（`hsetnx,hget,expire,hincrby,hincrby,hset,hset,hset,hget`），脚本见 R7。

---

## R1 [P1] `GET /applications`：无界全表读 + 非管理员再全表读 `app_deployments`

**证据（file:line，逐字）**

`apps/admin-api/src/modules/application/application.service.ts:284-304`

```ts
  async findAll(
    projectId?: string,
    user?: ReadFilterUser,
  ): Promise<Application[]> {
    const findOptions: {
      order: { createdAt: "DESC" };
      where?: Record<string, unknown>;
    } = { order: { createdAt: "DESC" } };
    if (projectId) {
      findOptions.where =
        projectId === "default"
          ? { projectId: Or(IsNull(), In([DEFAULT_PROJECT_ID])) }
          : { projectId };
    }
    const rows = await this.repo.find(findOptions);
    const executorIds = await this.readFilterExecutorIds(user);
    const visible =
      executorIds === null
        ? rows
        : await this.filterByBoundDevice(rows, executorIds);
    return visible.map((r) => this.maskReadSurface(r));
  }
```

`apps/admin-api/src/modules/application/application.service.ts:251-274`（非管理员第二次全表读，且**读的是另一张表**）

```ts
  private async filterByBoundDevice<T extends { id: string }>(
    rows: T[],
    executorIds: string[],
  ): Promise<T[]> {
    if (rows.length === 0) return rows;
    const repo = this.deploymentRepo;
    if (!repo) return [];

    const deployments = await repo.find({
      select: { applicationId: true, executorId: true },
    });
    const onOwnDevice = new Set<string>();
    const hasAnyDeployment = new Set<string>();
    for (const d of deployments) {
      if (!d.applicationId) continue;
      hasAnyDeployment.add(d.applicationId);
      if (d.executorId && executorIds.includes(d.executorId)) {
        onOwnDevice.add(d.applicationId);
      }
    }
    return rows.filter(
      (row) => onOwnDevice.has(row.id) || !hasAnyDeployment.has(row.id),
    );
  }
```

列宽依据：`application/entities/application.entity.ts:48` `manifest`（jsonb）、`:50` `env`（jsonb）——两者都随行返回，且 `maskReadSurface` 还要**逐 key 正则**扫一遍 `env`（`application.service.ts:344-363`）。

**调用频率（真实热点，非偶发）**

| 消费点 | 证据 |
|---|---|
| 应用列表页 | `apps/admin-web/src/api/queries.ts:629-632`（`useApplicationsList` → `applicationsApi.list`） |
| 产物页（下拉/名称映射） | `apps/admin-web/src/pages/ArtifactsPage.tsx:405` |
| **任务新建/编辑表单** | `apps/admin-web/src/hooks/useTaskFormReferenceData.ts:139` |

即：**每打开一次任务表单**就付一次「全表 applications + （非管理员）全表 app_deployments」。

**量级（估算，附推导）**

- 管理员（`executorIds === null`）：1 次 `SELECT * FROM applications ORDER BY "createdAt" DESC`，行数 = A，每行含 `manifest`+`env` 两个 jsonb。A=200、行均 4 KB（manifest 的 package/files 列表占大头）⇒ **≈0.8 MB** 库→进程 + 200 次 `maskReadSurface` 正则。
- 非管理员：**再加**一次 `SELECT "applicationId","executorId" FROM app_deployments`（无 WHERE、无 LIMIT、无 `truncated` 概念）。D=2 万部署行 ⇒ **2 万行**搬运，只为了得到两个 `Set<string>`；随后 `executorIds.includes()` 在每行上做**线性**查找（`Array.includes`，O(D×E)）。
- 关键点：这是**全表 + 内存过滤**的形状，所以**没有任何分页参数能救它**——`?page/&pageSize` 加在前端也仍然搬全表。

**最小修法（不改语义）**

1. 投影 + 上界：`findAll` 加 `select`（排除 `manifest`/`env`/`codeSource` 等重列），或给参考数据口径单独开 `?fields=` 轻量投影（任务表单只要 `id/name/runtime/projectId/status`）。
2. 可见性下推 SQL，删掉全表 `app_deployments` 读：

```ts
// 非管理员：一条 EXISTS 子查询取代「全表读 + 内存过滤」
qb.andWhere(
  `(NOT EXISTS (SELECT 1 FROM app_deployments d WHERE d."applicationId" = app.id)
    OR EXISTS (SELECT 1 FROM app_deployments d2
               WHERE d2."applicationId" = app.id
                 AND d2."executorId" = ANY(:executorIds)))`,
  { executorIds },
);
```

3. 若要保留「无分页」的行为（前端已有调用方依赖数组形状），至少加 `take(APPLICATION_LIST_MAX)` + 响应 `truncated` 布尔（与 `executor.service` 的 `findAll` 同款做法，见 `executor.service.ts` 的 `EXECUTOR_LIST_LIMIT`/`truncated` 先例）。

**验证命令**

```sql
-- 现状 vs 改后（本机无库，未执行）
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM applications ORDER BY "createdAt" DESC;
EXPLAIN (ANALYZE, BUFFERS) SELECT "applicationId","executorId" FROM app_deployments;
-- 改后期望：第二条消失；第一条出现 Limit + Index Scan（不再 Seq Scan 全表）
```

```bash
npx jest apps/admin-api/src/modules/application/__tests__/application-read-filter.spec.ts --runInBand
# 追加断言：非管理员调用 findAll 时 deploymentRepo.find 调用次数 = 0（改后），
# 且 select 投影不含 manifest/env
```

**风险与回归面**：`useTaskFormReferenceData` 依赖「所有应用都能选到」——投影漏列会让任务表单的应用下拉缺字段（`runtime` 是必填项来源）；EXISTS 改写必须保持「**完全没有** deployment 的应用对所有登录用户可见」这条既有承诺（`application.service.ts:239-250` 的注释就是这条契约）。

---

## R2 [P1] `GET /executor-packages` keyset：`total` 被游标污染（每页递减），且单测 mock 掩盖

**证据（file:line，逐字）**

`apps/admin-api/src/modules/executor-package/executor-package.service.ts:562-576`

```ts
      qb.andWhere(
        `(p."createdAt", p.id) < (
           SELECT c."createdAt", c.id FROM executor_packages c WHERE c.id = :cursorId
         )`,
        { cursorId: cursor.id },
      );
    }

    // 多取一行：用"有没有第 N+1 行"判断 hasMore，避免额外的 exists 查询。
    qb.take(pageSize + 1);

    // total 用独立的 COUNT（同过滤条件、**不含**游标下界）——与 OFFSET 分支
    // findAndCount 的 total 语义一致：真实总数，不是"剩余条数"、也不是 -1。
    // 顺序执行（不 Promise.all 同一个 qb）：getCount 会改 expressionMap.queryEntity。
    const rows = await qb.getMany();
    const total = await qb.getCount();
```

**注释与实现相反。** TypeORM 1.1.x 的 `executeCountQuery` 只剥排序/分组/分页，**WHERE 原样保留**：

`apps/admin-api/node_modules/typeorm/query-builder/SelectQueryBuilder.js:1862-1873`（逐字）

```js
    async executeCountQuery(queryRunner) {
        const countSql = this.computeCountExpression();
        const results = await this.clone()
            .orderBy()
            .groupBy()
            .offset(undefined)
            .limit(undefined)
            .skip(undefined)
            .take(undefined)
            .select(countSql, "cnt")
            .setOption("disable-global-order")
            .loadRawResults(queryRunner);
```

⇒ 因为 `qb.andWhere(游标)` 发生在 `getCount()` **之前**，`total` 实际是「**剩余条数**」。第 1 页 `total=9`、第 2 页 `total=7`、第 3 页 `total=5`——与首轮 C2 记录、以及 `audit.service.ts:432-446` 的注释里写明的同一个坑（那边已修，这边没修）。

**单测把这个缺陷遮住了**（"mock 比生产更正确"，ADR-008 记过的坑）

`apps/admin-api/src/modules/executor-package/__tests__/executor-package-keyset-pagination.spec.ts:258-263`

```ts
      // total 语义：同过滤条件下的**全量**行数（不含游标下界、不含 take）
      getCount: jest.fn(async () => {
        state.countCalls += 1;
        return runQuery(filters, null, null).length;
      }),
```

桩把游标参数**置为 null** 再跑一遍，于是 `:514-526` 的用例「keyset 分支的 total 仍是真实总数」在生产行为下必然失败、在 mock 下必然通过。

**量级**：`nextCursor` 存在时每页 `total` 少一截；前端若用 `total` 算 `totalPages` 会**边翻边缩**（第 5 页时可能显示"共 1 页"）。成本面：每页仍付一次全量 `COUNT`（见 R6 同型），且与页查询**串行**。

**最小修法**

```ts
// 与 audit.service.ts:446 / execution-read.collaborator.ts:806 同款：count 用 clone 分母
const countQb = qb.clone();
const [rows, total] = await Promise.all([qb.getMany(), countQb.getCount()]);
```

（`clone()` 在 `andWhere(游标)` **之前**取；注意 `take(pageSize+1)` 只应作用在取数那支。）

**验证命令**

```bash
npx jest apps/admin-api/src/modules/executor-package/__tests__/executor-package-keyset-pagination.spec.ts --runInBand
# 必须*先*把桩改成按真实 SQL 语义（保留游标谓词）——改法：runQuery(filters, cursorParams, take)
# 然后断言：同一查询第 1/2/3 页的 total 恒等（而不是递减）
```

**风险与回归面**：`{items,total,nextCursor}` 是 admin-web 的消费形状（`res.items`/`res.total`），键集合不能变；`total` 从"剩余"回到"全量"会让前端 `totalPages` 变大（正确行为，但需确认没有用例把当前错误值冻住——`:514-526` 正是这样一条）。

---

## R3 [P1] 审批收件箱 `pending()`：行已在内存仍逐行 `findOne`（N+1）

**证据（file:line，逐字）**

`apps/admin-api/src/modules/agent/runtime/agent-inbox.service.ts:369-383`

```ts
    const currentPolicyFingerprint = this.currentPolicyFingerprint();
    const stalledReasons = await Promise.all(
      stalledRows.map((row) =>
        this.read("pending.stalledConsumeFailure", () => {
          if (!this.approvalsService) {
            throw new Error("approvals-service-unavailable");
          }
          return this.approvalsService.explainConsumeFailure(
            row.approvalKey,
            currentPolicyFingerprint,
          );
        }),
      ),
    );
```

`apps/admin-api/src/modules/agent/runtime/agent-approvals.service.ts:978-993`（每行一次 `findOne`）

```ts
  async explainConsumeFailure(
    approvalKey: string,
    currentPolicyFingerprint: string | null,
  ): Promise<"policy_changed" | "not_granted" | "missing"> {
    const row = await this.findByKey(approvalKey);
    if (!row) return "missing";
    if (row.status !== "granted") return "not_granted";
    if (
      !currentPolicyFingerprint ||
      !row.policyFingerprint ||
      row.policyFingerprint !== currentPolicyFingerprint
    ) {
      return "policy_changed";
    }
    return "not_granted";
  }
```

**为什么这是纯浪费**：`stalledRows` 来自 `agent-inbox.service.ts:329-335` 的 `this.approvals.find({ where: stalledWhere(scope), take: limit })`——**没有 `select` 投影**，所以 `row` 已是完整实体；而判定所需的两个字段都是列：

`apps/admin-api/src/modules/agent/entities/agent-approval.entity.ts:133-134,165`

```ts
  @Column({ type: "varchar", length: 16, default: "pending" })
  status: AgentApprovalStatus;
  ...
  policyFingerprint: string | null;
```

**量级（估算，附推导）**

- 上限：`clampPendingApprovalLimit`（`agent-inbox.service.ts:90-95`）→ 默认 **100**、上限 200。
- 最坏：100 行卡点单 ⇒ **100 次额外 `findOne`**（每个都走 `UQ_agent_approvals_approvalKey` 唯一索引，`migrations/1790000000067-CreateAgentApprovals.ts:35`，所以每次很便宜，但仍是 100 次池取用 + 100 次往返）。
- 它是 `Promise.all` 并发发的 ⇒ 延迟 ≈ 1 RTT（不是 100 RTT），但**连接池占用峰值 = 100**，与同请求里另外 5 条查询抢池；小池（默认 10）下会把这一步拆成 10 轮。
- 正确做法零查询：把 `explainConsumeFailure` 的判据提成纯函数，直接喂内存里的 `row`。

**最小修法**

```ts
// agent-approvals.service.ts：判据抽纯函数（现有方法委托给它，外部调用零改动）
export function explainConsumeFailureFromRow(
  row: Pick<AgentApproval, "status" | "policyFingerprint">,
  currentPolicyFingerprint: string | null,
): "policy_changed" | "not_granted" | "missing" { /* 现 :983-992 的判据逐字搬入 */ }

// agent-inbox.service.ts:371：不再发查询
const stalledReasons = stalledRows.map((row) => this.read(
  "pending.stalledConsumeFailure",
  () => explainConsumeFailureFromRow(row, currentPolicyFingerprint),
));
```

**验证命令**

```bash
npx jest apps/admin-api/src/modules/agent/__tests__/agent-inbox.service.spec.ts --runInBand
npx jest apps/admin-api/src/modules/agent/__tests__/agent-approvals.spec.ts --runInBand
# 追加断言：stalled 行数 = 5 时，approvalsRepo.findOne 调用次数 = 0（改后）/ 5（现状）
```

**风险与回归面**：`explainConsumeFailure` 的公开语义（`missing` 分支）靠 DB 读；从内存行计算时**行一定存在**，`missing` 分支在该路径不可达——必须保留服务方法给外部调用方，不能改签名（`agent-inbox.service.ts:246-250` 的注释明确「复用同一份口径」，纯函数仍是同一份判据）。

---

## R4 [P2] 上游失败取消下游：循环内 `save()` 逐行 INSERT

**证据（file:line，逐字）**

`apps/admin-api/src/modules/task/task.service.ts:4466-4478`（前置批量判定已做对，写面却是逐行）

```ts
    const ctx =
      input.upstreamContext ??
      (await this.loadUpstreamContext(upstreamExecutionId));

    for (const task of tasks) {
      if (inFlightTaskIds.has(task.id)) continue;

      // 多上游时定位「是哪条边坏了我」：dependencies 里 value === 上游 id 的键。
      const dependencyKeys = Object.entries(task.dependencies ?? {})
        .filter(([, depId]) => depId === upstreamTaskId)
        .map(([alias]) => alias);

      await this.execRepo.save(
        this.execRepo.create({
          taskId: task.id,
```

**量级（估算）**：扇出宽度 W（同一上游的直接下游数，DAG 里可到几十~上百）⇒ **W 次串行 INSERT**（`save` 走 `create`+insert，未合并）。W=100 ⇒ 100 次往返；这段在 `handleCallback` 的终态路径上（首轮 C4 已指出该路径本来就很长），叠加后单个回调请求的往返数再涨 W。

**最小修法**：先建数组，再一次 `insert()`（PG 单语句多值），超过 500 行按 chunk（库内既有 chunk 500 先例：`task/execution-log.collaborator.ts:440,758` 的 `const CHUNK = 500`）。

```ts
const rows = tasks.filter((t) => !inFlightTaskIds.has(t.id)).map((t) => this.execRepo.create({ /* 同现有字段 */ }));
for (let i = 0; i < rows.length; i += CHUNK) await this.execRepo.insert(rows.slice(i, i + CHUNK));
```

**验证命令**

```bash
npx jest apps/admin-api/src/modules/task/__tests__/task.service.upstream-context.spec.ts --runInBand
# 追加断言：5 个下游任务时 execRepo.insert 调用 = 1、save 调用 = 0（现状 save = 5）
```

**风险与回归面**：`save()` 会跑 subscriber/监听器与 `@CreateDateColumn` 默认值；`insert()` 绕过这两者——需确认 `task_executions` 无 `@BeforeInsert` 依赖（若 `id` 是 DB 端 `uuid_generate_v4()` 默认值，`insert` 后 `RETURNING id` 才能拿到 id；现有代码不使用返回值，风险低）。

---

## R5 [P2] 应用清理扇出：逐 deployment 串行 HTTP + 每次重算 pin 与 token

**证据（file:line，逐字）**

`apps/admin-api/src/modules/application/application.service.ts:1324-1345`（push 通道：循环内串行 `axios.post`）

```ts
    const errors: string[] = [];
    for (const deploymentId of deploymentIds) {
      try {
        const url = executorService.getExecutorUrl(address, "api/app-stop");
        const pinned = await assertAndPinExecutorUrl(url);
        await axios.post(
          url,
          { deploymentId },
          {
            timeout: ApplicationService.EXECUTOR_REMOVAL_NOTIFY_TIMEOUT_MS,
            headers: await this.getExecutorAuthHeaders(executorService),
            maxRedirects: 0,
            ...pinnedAxiosConfig(pinned),
          },
        );
```

同类：`application.service.ts:1294-1298`（pull 通道逐条 `enqueueExecutorCommand`）、`:1346-1358`（uninstall 单发）。

**量级（估算，附推导）**

- 每次迭代付：`getExecutorUrl`（纯计算）→ `assertAndPinExecutorUrl(url)`（**DNS 解析 + TLS 证书校验/固定**，即至少 1 次 DNS + 1 次 TCP/TLS 握手）→ `getExecutorAuthHeaders`（`executorService.getSharedToken()`，DB-first 解析，`:1373-1379`）→ HTTP 请求。
- 这些在**循环内**，所以 D 个 deployment = D 次串行 (DNS+TLS+HTTP)。D=20、每次 60-150 ms ⇒ **1.2-3 s 纯串行等待**，全部占着一个 HTTP 请求的执行槽；`EXECUTOR_REMOVAL_NOTIFY_TIMEOUT_MS` 每次都可吃满超时最坏情况 ⇒ D × timeout。
- 同一次请求里 pin 与 token 都是**不变**的（同一 address、同一执行器），D 次里 D-1 次是纯重复。

**最小修法**：把不变项提到循环外，并把扇出改成有界并发。

```ts
const pinned = await assertAndPinExecutorUrl(url);          // 一次
const headers = await this.getExecutorAuthHeaders(svc);     // 一次
await pLimit(4).map(deploymentIds, (deploymentId) =>
  axios.post(url, { deploymentId }, { timeout: T, headers, ...pinnedAxiosConfig(pinned), maxRedirects: 0 }));
```

更进一步：给执行器加批量端点 `api/app-stop` 接受 `deploymentIds: string[]`（旧执行器 404/400 时按单条回落，与该文件 `:1246-1254` 的兼容策略同款）。

**验证命令**

```bash
npx jest apps/admin-api/src/modules/application/__tests__/app-deployment.controller.spec.ts --runInBand
# 追加断言：5 个 deployment 时 assertAndPinExecutorUrl 调用 = 1、getSharedToken = 1（现状各 5）；
# 并发峰值 ≤ 4（用 deferred promise 桩验证）
```

**风险与回归面**：`app-stop` 的**时序**是语义的一部分（先停全部 daemon 再 uninstall，见 `:1252-1254`）；并发化必须保持「所有 stop 完成后再发 uninstall」这一栅栏，不能把 uninstall 混进同一个并发池。SSRF pin 提到循环外时，`address` 在循环内不变的前提必须显式断言（同请求内不会换执行器）。

---

## R6 [P2] 审计列表：`ILIKE '%…%'` 走不了既有 btree + 每页串行 `COUNT`

**证据（file:line，逐字）**

`apps/admin-api/src/modules/audit/audit.service.ts:530-533`（action：前导通配）

```ts
      const sanitizedAction = action.trim().slice(0, 100);
      qb.andWhere("log.action ILIKE :action", {
        action: `%${escapeLikePattern(sanitizedAction)}%`,
      });
```

`apps/admin-api/src/modules/audit/audit.service.ts:555-557`（username 同型）

```ts
      qb.andWhere("log.username ILIKE :username", {
        username: `%${escapeLikePattern(options.username.slice(0, 100))}%`,
      });
```

`apps/admin-api/src/modules/audit/audit.service.ts:446` + `:473`（keyset 分支：先 count 后取页，串行）

```ts
    const total = await qb.getCount();
    ...
    const rows = await qb.getMany();
```

`:298-301`（OFFSET 分支：`getManyAndCount` 内部同样先取实体后 count，串行）

**索引现状（逐条核对迁移与实体）**

- `idx_audit_logs_action`（`migrations/1717473142683-AddPerformanceIndexes.ts:42`）、`idx_audit_logs_action_created_at`（`1790000000022:57-58`）、`idx_audit_logs_created_at_id`（`1790000000082`，实体 `audit-log.entity.ts:23`）。
- **`pg_trgm` 只在 `1790000000201-AddExecutionListIndexes.ts:91` 给 `tasks.name` 建过**（`grep -rn "gin_trgm_ops" migrations/*.ts` 仅一处）⇒ `audit_logs.action` / `audit_logs.username` 上**没有任何 trigram 索引**，`ILIKE '%x%'` 只能 Seq Scan。
- 讽刺点：`action` 已有 **btree**，而唯一能吃到它的是**等值**匹配；端点 `GET /audit/actions`（`audit.service.ts:341-358`）存在的意义正是把 action 收敛成**有限枚举**（去重后几十个），UI 拿到的是精确值，却仍按子串下发。

**量级（估算，附推导）**：`audit_logs` 是 append-only + 180 天保留（`audit.service.ts:170`）⇒ 行数随部署时长线性增长（5 万~200 万量级）。带 `action` 过滤时：keyset 分支 = 1 次 Seq Scan（count）+ 1 次 Seq Scan（页），**串行**；OFFSET 分支同理。行均宽含 `detail` jsonb（本表最宽列）⇒ 每次 seq scan 都要回表解码。无过滤时现状良好（走 `(createdAt,id)` 索引），所以这是**筛选路径专属**成本——恰恰是审计页的主要用法。

**最小修法**

1. **等值快路径（零迁移，最高性价比）**：`action` 命中已知集合时用 `log.action = :action`（可从 `listDistinctActions()` 的进程内缓存集合判定，或前端把下拉值标记为 exact）；保留 ILIKE 仅作「自由文本搜索」的降级路径。
2. count 与页**并行**：`const countQb = qb.clone()`（在加游标之前）→ `Promise.all([qb.take(n+1).getMany(), countQb.getCount()])`（与 R2 同一修法；注意 `audit.service.ts:471-472` 的注释担心的是**同一个** qb 对象并发，clone 后不成立）。
3. 若要保留模糊检索：`CREATE INDEX CONCURRENTLY ... USING gin ("username" gin_trgm_ops)`（形态照 `1790000000201:91`，含 `SET statement_timeout = 0` 与 `transaction = false` 纪律）。

**验证命令**

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM audit_logs WHERE action ILIKE '%task%' ORDER BY "createdAt" DESC, id DESC LIMIT 21;
-- 期望（现状）：Seq Scan；改后（等值）：Index Scan using idx_audit_logs_action_created_at
```

```bash
npx jest apps/admin-api/src/modules/audit/__tests__/audit-keyset-pagination.spec.ts --runInBand
npx jest apps/admin-api/src/modules/audit/__tests__/audit-like-escaping.api09.spec.ts --runInBand
# 追加断言：单页请求对 auditRepo 的 count/getMany 并发（deferred 桩验证时序），且等值入参下发 = 时不出现 ILIKE
```

**风险与回归面**：ILIKE→等值会改变「输入 `task` 命中 `task.update`」的既有宽松语义（体验回退）；建议按「UI 下拉选中的值走等值、手输自由文本走 ILIKE」分流，而不是全局切等值。转义规则 `escapeLikePattern`（`:60-62`）与 API-09 的断言必须保持。

---

## R7 [P2] 失败告警聚合窗 `recordFailure`：9 次串行 Redis 往返 + 2 次 TOCTOU `hget`

**证据（file:line，逐字）**

`apps/admin-api/src/modules/notification/notification-digest.service.ts:199-266`（摘关键段）

```ts
      const opened = await client.hsetnx(key, "start", String(Date.now()));
      if (opened === 1) {
        this.scheduleFlush(rec.taskId, windowMs);
      } else {
        ...
        const start = await client.hget(key, "start");
        ...
      }
      await client.expire(key, Math.ceil((windowMs * 2) / 1000));

      await client.hincrby(key, "count", 1);
      await client.hincrby(key, `r:${rec.failureReason}`, 1);
      await client.hset(key, "ctx", JSON.stringify({ /* … */ }));
      await client.hset(key, "lastError", rec.errorSummary.slice(0, 500));
      await client.hset(key, "lastExecutionId", rec.executionId);

      // 写入后复核 start（TOCTOU 收口）
      const startAfterWrite = await client.hget(key, "start");
```

机械计数（本机脚本，逐字统计 `await client.*`）：`hsetnx,hget,expire,hincrby,hincrby,hset,hset,hset,hget` = **9 次**，全部 `await` 串行。

**量级（估算，附推导）**

- 每条失败记录 9 次往返。该服务的设计目标就是「每分钟都在失败」的坏任务（`:1-15` 的注释：告警风暴）⇒ 40 条失败/分钟 ≈ 360 cmd/min；一次小规模风暴（600 失败/min）⇒ **5400 cmd/min ≈ 90 cmd/s**，同时每条记录的 record 延迟 ≈ 9 × RTT。
- 更实在的代价：`recordFailure` 的返回值决定调用方**是否跳过即时发送**，所以它在执行失败回调链上**同步等待**；9 次串行往返直接加在终态处理路径上（与首轮 C4 同一条链）。
- 两次 `hget(start)` 是为闭合一个竞态（`:212-227` 与 `:246-266` 的注释写得很清楚），但**单脚本执行天然原子**，两次读正是"用多条命令去修一致性问题"的形状。

**最小修法**：一次 `EVAL` 把「开窗判定 + 计数 + 上下文 + TTL」合成单脚本并返回裁决，删掉两次 `hget`：

```lua
-- KEYS[1]=key ARGV[1]=nowMs ARGV[2]=ttlSec ARGV[3]=reasonField ARGV[4]=ctxJson ARGV[5]=lastError ARGV[6]=lastExecId
local opened = redis.call('HSETNX', KEYS[1], 'start', ARGV[1])
local hasStart = redis.call('HEXISTS', KEYS[1], 'start')
redis.call('EXPIRE', KEYS[1], ARGV[2])
redis.call('HINCRBY', KEYS[1], 'count', 1)
redis.call('HINCRBY', KEYS[1], ARGV[3], 1)
redis.call('HSET', KEYS[1], 'ctx', ARGV[4], 'lastError', ARGV[5], 'lastExecutionId', ARGV[6])
return {opened, hasStart and 1 or 0}
```

⇒ 9 次往返 → **1 次**；并发/孤儿窗判据由脚本原子性保证（第二次复核读不再需要）。

**验证命令**

```bash
npx jest apps/admin-api/src/modules/notification/__tests__/notification-digest.service.spec.ts --runInBand
# 断言替换：改用「脚本调用次数 = 1」而不是逐个命令次数；孤儿窗接管用例（:212-227 覆盖的路径）必须仍绿
```

**风险与回归面**：`DigestRedisClient` 是结构化类型（`:88-100`），换脚本需要在接口上加 `eval(script, numKeys, ...)`；内存替身（单测）要同步实现脚本语义，否则会把「原子性」重新变成 mock 假设——按本仓纪律，替身必须**更严格**而非更宽松。

---

## R8 [P2] `findPushTargets`：OFFSET 全量分页 + 整行 Executor

**证据（file:line，逐字）**

`apps/admin-api/src/modules/executor/executor.service.ts:4868-4878`

```ts
    const pageSize = EXECUTOR_LIST_LIMIT;
    const all: Executor[] = [];
    for (let skip = 0; ; skip += pageSize) {
      const page = await this.repo.find({
        where: { status: ExecutorStatus.ONLINE },
        order: { createdAt: "DESC" },
        skip,
        take: pageSize,
      });
      all.push(...page);
      if (page.length < pageSize) return all;
    }
```

**量级（估算，附推导）**：在线机队 E 行、页大小 500 ⇒ ⌈E/500⌉ 次往返，且 OFFSET 语义要求 PG 每页都**跳过并丢弃**前 skip 行 ⇒ 总扫描行数 ≈ 500 × (1+2+…+⌈E/500⌉) ≈ E²/(2·500)。E=5000 ⇒ 约 2.5 万行索引项；无 `select` 投影 ⇒ 整行 Executor（含 `capabilities`/`metadata` 等 jsonb）水合后被 `executor-package` 的推送循环逐台用。

**最小修法**：keyset（`(createdAt,id)` 递减，库内已有 `nextKeysetCursor` 先例）+ 投影（推送只需要 `id/address/status`）。

```ts
for (;;) {
  const page = await this.repo.find({ where: { status: ONLINE, ...cursorWhere }, select: { id: true, address: true, status: true }, order: { createdAt: "DESC", id: "DESC" }, take: pageSize });
  ...
}
```

**验证命令**

```bash
npx jest apps/admin-api/src/modules/executor-package/__tests__/executor-package.push-no-target-status.spec.ts --runInBand
npx jest apps/admin-api/src/modules/executor/__tests__/executor.service.spec.ts --runInBand
# 追加断言：3 页数据时 repo.find 的 skip 恒为 0（改后），且每页 select 只含 id/address/status
```

**风险与回归面**：这里刻意不用 `findAll()` 的 take=500 投影（`:4855-4867` 注释解释了"老机器静默漏推"的既有故障）。改 keyset 必须保持「取尽在线机队」这一承诺，并保证**同一 createdAt 的多行不会翻页丢行**（`id` 决胜键是必须的）。

---

## 次级观察（未进 Top 8，但都是真实现象）

| # | 位置 | 观察 | 为何不入选 |
|---|---|---|---|
| S1 | `agent/runtime/agent-session.service.ts:825-827` + `agent-runtime.service.ts:1681-1683` | `listSteps` 无投影无分页，整行读 `content`/`reasoning`（text）+ `toolCallsJson`（jsonb）；会话详情页（`agent.controller.ts:549-554`）与每轮 `rebuildMessages` 都吃这份 | 步数被 `maxSteps` 默认 20 封顶（`agent-budget.service.ts:31`），单次成本 ≈ 几十 KB~1 MB，量级不敌 R1 |
| S2 | `config/config.service.ts:415-441` | `batchUpsert` 在**单事务内逐项**跑 `upsertInStores`（每项配置写 + 历史写 ≈ 4 条语句）⇒ I 项 = 4I 条串行语句、长事务 | 管理面低频、I 通常 < 20 |
| S3 | `task/task-version.collaborator.ts:637-660` | `renameDependencyAliasImpl` 逐行 `update`（**列级**回写，正确规避了整行 `save` 清空 `webhookSecret` 的既有故障） | 只在改名且有冲突行时触发；列级写法本身是范本 |
| S4 | `audit/audit.service.ts:205-265` | `exportCsv` 一次拉 10 000 行 raw 再**同步**拼 CSV（`.map/.join` 阻塞事件循环），`AUDIT_EXPORT_ROW_CAP=10_000` | 已是 raw 投影（不含 `detail`），ADMIN 手动触发 |
| S5 | `notification/notification-config.service.ts:477-538` | `sendTest` 逐渠道 `await`（最多 6 次串行网络） | 管理面手点按钮，最坏 6 × 超时 |
| S6 | `notification/notification.service.ts:180-190,297-330` | 静默规则每副本每 15 s `listActive()` 全表读穿（跨实例收敛的最坏延迟也是 15 s） | 表极小（个位数~几十行） |
| S7 | `executor/executor.service.ts:4561-4632` | 心跳上报的应用版本整替：事务内逐 app `update`/`save` | 有逐字段幂等短路（`:4583-4594`），内容不变时**零写**；这是好的写法 |
| S8 | `users/users.service.ts:436-477` | 降级管理员时 `setLock("pessimistic_write")` **锁全部 admin 行**（`getMany()` 无 LIMIT） | 管理面低频；但注意它把「数一下有几个 admin」变成了写锁全表行 |

---

## 5. 已验证不是问题（避免下一轮重复投入）

| # | 位置 | 结论与证据 |
|---|---|---|
| N1 | `task/task.service.ts:2234-2274` | 任务列表的「最近一次执行」是**一次** `DISTINCT ON (taskId)` 批量查询（命中 `idx_task_executions_task_id_created_at_id`），**不是** N+1；`:2293-2295` 的内存替身分支还留了 `take: ids.length` 上界 |
| N2 | `audit/audit.service.ts:432-446` | 审计 keyset 的 `total` 在**游标之前**取（正确），且注释记录了「mock 比生产更正确」这个坑——与本轮 R2 同型，可作修法模板 |
| N3 | `task/task.service.ts:2151-2156` | 任务列表 keyset 同 N2；且 `assertCursorCompatibleWithQuery` 拒绝 `cursor + sortBy` 组合（`:1996-2070`），避免"按 A 序取、按 B 序续"的静默错乱 |
| N4 | `executor/executor-dispatch-slot.collaborator.ts:151-224` | 派发槽位事务体**纯 DB**（4 条语句：组行锁 → 执行器行锁 → 占用计数 → 两条条件 UPDATE），锁序固定（组→执行器）且注释成文；无网络/Redis 调用。事务外的 `queue.add` 属另一条路径（`scheduler.service.ts:2087` 的 `.add(` 亦在事务块**之后**，已逐行核对） |
| N5 | `agent/runtime/agent-session.service.ts:1701-1734` | `agent_events` 批量追加是**单语句** `INSERT ... jsonb_array_elements WITH ORDINALITY`，无逐行写；连续性断言在同事务内 |
| N6 | `notification/notification.service.ts:414-467` | 六渠道扇出是 `Promise.allSettled`（并行 + 逐渠道兜底），未注册渠道名会留 warn（R150-A1）——不是串行、也不会静默消失 |
| N7 | `agent/runtime/agent-inbox.service.ts:314-339,456-489` | `pending()` 的 items/total/sessionTotal/stalled/标题全部批量或并行（查询数与会话数**无关**）；`counts()` 7 条并行。R3 是其中**唯一**残留的 N+1 |
| N8 | `executor/token-cache-sync.service.ts:1-140` + `config/config-cache-sync.service.ts:1-210` | 跨实例缓存失效是 pub/sub 逐出 + `ready` 全量 flush + TTL 兜底的三层设计，热路径零网络依赖；`systemConfig.cacheTtlMs` 默认 1 s（`config.service.ts:55`）。缓存**穿透**面：config 只缓存正结果，但 TTL 1 s 使穿透代价可忽略 |
| N9 | `migrations/1790000000201-AddExecutionListIndexes.ts:76-95` | 首轮 C7 的 `(taskId,"startTime")` 与 C2 的 `tasks.name` trigram **已落地**。残差：`task_executions."taskName"` 的 trigram **仍缺**（该迁移 `:38-40` 明确"有意不建、单独评估写放大"）——下次要动执行列表模糊搜索时从这里接 |
| N10 | `agent/entities/agent-approval.entity.ts:67` + `migrations/1790000000067:35` | `approvalKey` 有唯一索引、`(status, createdAt)` 有复合索引 ⇒ R3 的冗余查询虽是纯浪费，但都是索引点查（不是 seq scan），这也是它排在 R1/R2 之后的理由 |
| N11 | `task/execution-log.collaborator.ts:440,758` | 日志行写库按 `CHUNK = 500` 分片，非逐行 |
| N12 | `notification/notification.service.ts:155-190` | 静默规则「内存 + DB 写穿 + 15 s 读穿」的多副本收敛设计完整（含 `observedInDb` 防自己抖掉刚创建的规则）；无失效面缺口 |
| N13 | `application/application.service.ts:378-394` | 掩码回写（`***` 哨兵）在写入侧被 `mergeEnvPreservingMaskedEcho` 保留原值——缓存/回写面**没有**"把掩码写进库"的破坏路径 |

---

## 6. 级别声明与未覆盖

**最高级别 = 静态探查 + 本机机械计数**（本机 `pg_isready`/`redis-cli ping` 均不可用）。具体：

- 已实测（本机、可复跑）：循环内 `await` 145 处/63 文件；无界 `find|getMany` 73 处 vs 有界 45 处；`recordFailure` 的 9 次 `await client.*`；TypeORM `executeCountQuery` 的逐字行为（`node_modules/typeorm/query-builder/SelectQueryBuilder.js:1862-1873`）；迁移中的索引清单与 `gin_trgm_ops` 出现次数（1 处，仅 `tasks.name`）。
- **一条 EXPLAIN 都没跑**：R1/R2/R6/R8 的扫描量与耗时均为估算，附推导；R2 的正确性结论来自 TypeORM 源码 + 单测桩的逐字比对，不依赖数据库。
- 未跑 jest（只读审计、未改代码）；文中 `npx jest …` 均为**改后应跑项**。
- 未覆盖：`apps/admin-web` 的渲染侧（另有 `web-perf.md`/`web-runtime-round2.md`）、`executor.service.ts` 的心跳写面（本轮只核对了幂等短路）、`sop/*` 与 `workbench/*` 的列表查询形状（扫描脚本已列出候选点位）、Redis 侧的键基数与内存（无 Redis 可测）。

## 附录 A：机械计数脚本（本轮实跑，未提交）

```bash
# /tmp/rt2/scan-loops.mjs      —— 统计「循环体含 await」的点位与 await 数
# /tmp/rt2/scan-writes.mjs     —— 统计「循环体内的写/网络调用」
# /tmp/rt2/scan-tx.mjs         —— 统计事务块的行数、em.* 语句数、块内网络调用
# /tmp/rt2/scan-unbounded.mjs  —— 统计未带 take/limit/skip/first 的 find/getMany
```

四者都是纯 `node:fs` 行扫描（无 AST、无依赖），判据写死在脚本里；重复运行结果稳定。
