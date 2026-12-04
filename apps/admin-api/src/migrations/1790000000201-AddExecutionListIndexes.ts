import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 审计 `docs/archive/audits/2026-12-01-optimization/api-perf.md` 的 C7 + C2：执行域两条
 * 缺索引的读路径。
 *
 * ## C7：`hasExecutionInWindow` 的 `(taskId, startTime)` 计数
 *
 * `scheduler.service.ts` 的漏跑补偿（`checkMisfires` → `hasExecutionInWindow`）
 * 发的是
 *
 *     SELECT count(*) FROM task_executions
 *      WHERE "taskId" = $1 AND "startTime" > $2;
 *
 * 而此前 **没有任何索引以 `(taskId, startTime)` 开头**（现存的 `(taskId)`、
 * `(taskId, createdAt DESC, id DESC)`、`("executorAddress", "startTime") WHERE
 * status='running'` 都覆盖不到它）⇒ 计划器只能走 `(taskId)` 前缀，把该任务
 * **全部历史**执行行扫一遍再回表按 startTime 过滤。触发画像恰恰是最坏的一类：
 * 候选是「很久没跑的周期任务」，历史最多（5 分钟 cron 跑两年 ≈ 20 万行/候选）。
 *
 * 列序必须是 `("taskId", "startTime")` 而不是反过来：等值列在前、范围列在后，
 * 这样 `startTime > $2` 是索引内的范围扫描；反过来则只能用到第一列的范围边界，
 * 第二列的等值过滤要回表。`startTime` 可空（尚未开始的执行行），本索引**不**
 * 加 `WHERE "startTime" IS NOT NULL` —— 加窄会让「`startTime` 为 NULL 的行」
 * 完全不在索引里，而 `hasExecutionInWindow` 的第二条 count（`startTime IS NULL
 * AND createdAt > …`）已经由 `(taskId, createdAt DESC, id DESC)` 覆盖，无需本
 * 索引；换句话说窄化省不了第二条查询，只是让第一条的 `> $2` 语义与索引不再
 * 一一对应、给后续复用埋歧义。
 *
 * ## C2：`getAllExecutions` 的 `taskName` 模糊搜索（trigram）
 *
 * 执行列表带 `taskName` 时下发
 * `(e.taskName ILIKE '%kw%' OR t.name ILIKE '%kw%')`。`ILIKE '%kw%'` 的前导通配
 * 让 btree 完全不可用（**全库此前没有 `pg_trgm` / `gin_trgm_ops`**），于是
 * CountPalette/CommandPalette 每个防抖窗口一次全表（或 join 后 Hash Join +
 * Seq Scan）。`OR` 的形状必须**两侧都有索引**，任一侧缺就整条退化 ——
 * `task_executions.taskName` 侧另见审计 C2 第 3 条（同一目录内后续迁移），
 * 本迁移先补 `tasks.name` 侧（`t.name`）。
 *
 * ⚠️ 这里只建 `tasks` 的 trigram 索引，**不**顺手建
 * `task_executions.taskName` 的：`task_executions` 是最频繁写入的大表，
 * 一条 GIN 索引的写放大需要单独评估与观测（审计已把它列为「风险与回归面」），
 * 本切片不把两类风险耦合在一条迁移里。
 *
 * ## 并发与幂等（与 1790000000049 / 1790000000075 同纪律）
 *
 * - `task_executions` / `tasks` 都是有存量数据的热表，普通 `CREATE INDEX` 会持
 *   SHARE 锁阻塞写入 ⇒ 一律 `CREATE INDEX CONCURRENTLY`。PG 硬约束
 *   "CONCURRENTLY 不能在事务块内执行"，故 `transaction = false`（TypeORM 的
 *   MigrationExecutor 读实例属性，false 时不包外层事务）。
 * - 连接池对每条语句设 `statement_timeout=30s`，而 CONCURRENTLY 是**单条**
 *   语句：大表构建超 30s 会被取消，并留下 `indisvalid=false` 的同名索引——
 *   重跑时 `IF NOT EXISTS` 命中它直接跳过，**索引永远建不起来**（守卫
 *   `check-migrations.mjs` 判据④ 正是这条）。故会话级 `SET statement_timeout = 0`
 *   + `finally RESET`（连接会归还池，不复位会污染后续查询）。
 * - `CREATE EXTENSION IF NOT EXISTS pg_trgm` 本身幂等；**权限**要求执行迁移的
 *   角色有 `CREATE` 权限（PG ≥ 13 起 `pg_trgm` 属 trusted extension，库属主即可，
 *   不强制超级用户；老集群仍需超级用户，见运维注记）。
 *
 * ## down 的对称与**刻意不对称**
 *
 * - 两条索引 `DROP INDEX CONCURRENTLY IF EXISTS`（up 用 CONCURRENTLY 建，down
 *   就必须同样 CONCURRENTLY 拆，否则回滚会把整表写流量挡在 ACCESS EXCLUSIVE
 *   锁后 —— `check-migration-symmetry.mjs` 判据②）。
 * - **不** `DROP EXTENSION pg_trgm`：别的对象（其它 trigram 索引、乃至任何
 *   `similarity()` 调用）可能依赖它，回滚一条索引迁移把扩展拆掉属于跨对象
 *   伤害；扩展是幂等可重入的（`IF NOT EXISTS`），留着零副作用。
 */
export class AddExecutionListIndexes1790000000201 implements MigrationInterface {
  name = "AddExecutionListIndexes1790000000201";

  /** CONCURRENTLY 不能在事务内执行——本迁移不走外层事务（见类注释） */
  transaction = false;

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET statement_timeout = 0`);
    try {
      // C7：漏跑补偿的 (taskId, startTime) 计数——
      // `WHERE "taskId" = $1 AND "startTime" > $2` 走「等值 + 范围」索引扫描，
      // 不再扫该任务全历史。
      await queryRunner.query(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_task_executions_task_start"
      ON "task_executions" ("taskId", "startTime")
    `);

      // C2：`t.name ILIKE '%kw%'` 的 trigram 索引（GIN）。
      // 扩展创建同样是单条语句、同样吃 statement_timeout，故留在同一个 SET 块内。
      await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS pg_trgm`);
      await queryRunner.query(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_tasks_name_trgm"
      ON "tasks" USING gin ("name" gin_trgm_ops)
    `);
    } finally {
      await queryRunner.query(`RESET statement_timeout`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET statement_timeout = 0`);
    try {
      // 与 up 逆序、且同款 CONCURRENTLY（回滚不锁写）。
      await queryRunner.query(`
      DROP INDEX CONCURRENTLY IF EXISTS "idx_tasks_name_trgm"
    `);
      await queryRunner.query(`
      DROP INDEX CONCURRENTLY IF EXISTS "idx_task_executions_task_start"
    `);
      // 刻意**不** DROP EXTENSION pg_trgm：可能被其它索引/表达式依赖（见类注释）。
    } finally {
      await queryRunner.query(`RESET statement_timeout`);
    }
  }
}
