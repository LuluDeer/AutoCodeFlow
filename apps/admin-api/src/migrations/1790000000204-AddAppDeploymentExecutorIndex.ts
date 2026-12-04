import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R1（`GET /applications` 非管理员可见性下推）的**索引缺口**补齐：给
 * `app_deployments` 补 `("executorId", "applicationId")` 复合索引。
 *
 * ## 缺陷
 * 非管理员列表的可见性谓词由 `ApplicationService.scopeToBoundDevice` 生成：
 *
 *     (NOT EXISTS (SELECT 1 FROM app_deployments d
 *                   WHERE d."applicationId" = app.id)
 *      OR EXISTS (SELECT 1 FROM app_deployments d
 *                  WHERE d."applicationId" = app.id
 *                    AND d."executorId" IN (:...executorIds)))
 *
 * 第一臂有 `idx_app_deployments_applicationId*` 可用；第二臂按 `executorId`
 * 过滤，而 `app_deployments` 上**没有任何以 `executorId` 开头的索引**（表上
 * 只有 applicationId / status / executorAddress / rolloutState 等索引）。真 PG
 * `EXPLAIN (ANALYZE, FORMAT JSON)` 实测：planner 把两臂都 decorrelate 成
 * hashed subplan，每个 subplan 各扫一次 `app_deployments` 全表——16000 行夹具
 * 上该关系累计读 **21600 行**（1 次 16000 行 Seq Scan + 回表/重复扫描），
 * 计划虽然「1 条语句、有界」，但每次列表请求都付一遍全表读，表增长后线性
 * 变差。加本条复合索引后第二臂可走索引：`executorId IN (…)` 是等值集合，
 * `applicationId` 是相关子查询的等值条件，两列同索引即可把「按执行器找应用」
 * 的探针收敛到索引页。
 *
 * ## 列序为什么是 ("executorId", "applicationId")
 * `executorId` 是**等值/集合**条件（`IN (…)`），`applicationId` 是第二个等值
 * 条件；等值列在前、第二等值列在后，B-tree 可以先用 `executorId` 定位到目标
 * 执行器的全部行，再在索引内按 `applicationId` 过滤，避免回表逐行判断。
 * 反过来 `("applicationId", "executorId")` 也能服务相关子查询的 `applicationId`
 * 等值前缀，但第二臂的驱动列是 `executorId IN (…)`（用户绑定设备集合），
 * 该形状下前导 `applicationId` 无法用来跳过无关执行器；故以 `executorId` 在前。
 *
 * ## 列名与可空性
 * 实体 `apps/admin-api/src/modules/application/entities/app-deployment.entity.ts`：
 * `applicationId: string`（NOT NULL，`@Column()`）与
 * `executorId: string | null`（可空，`@Column({ nullable: true })`）。本仓全库
 * 属性名 = 数据库列名（camelCase 直落 PG，无 `@Column({ name })` 重命名先例），
 * 故 DDL 必须写 `"executorId"` / `"applicationId"`（带引号保留大小写）。索引名
 * 沿用既有风格 `idx_app_deployments_applicationId_status`（表名_列名），本索引
 * 命名为 `idx_app_deployments_executor_application`。
 *
 * ## expand-only、零回填
 * 纯 `CREATE INDEX`，不新增/修改列、不写数据、不建约束；旧代码完全不认识该
 * 索引也不受影响（索引对读路径是透明的加速，写路径由 PG 自动维护）。可随时
 * 回滚（down 只删索引）。`executorId` 可空 ⇒ 存量/异常行为 NULL 的值同样进
 * 索引（B-tree 对 NULL 建条目），索引体积包含这部分行；本索引不窄化为
 * `WHERE "executorId" IS NOT NULL`，因为可见性谓词的 `IN (…)` 本身不排除
 * NULL 行，保持索引与查询形状一一对应（见下方风险）。
 *
 * ## 并发、幂等与超时（与 1790000000201 / 1790000000203 同纪律）
 * - `app_deployments` 是热表（部署/心跳/状态推进持续写入），普通 `CREATE INDEX`
 *   会持 SHARE 锁阻塞写入 ⇒ 一律 `CREATE INDEX CONCURRENTLY`。PG 硬约束
 *   「CONCURRENTLY 不能在事务块内执行」⇒ 类级 `transaction = false`（TypeORM
 *   的 MigrationExecutor 读实例属性，false 时不包外层事务）。
 * - 连接池 `statement_timeout=30s` 对 CONCURRENTLY 这条**单语句**同样生效：
 *   超时取消会留下 `indisvalid=false` 的同名索引，重跑时 `IF NOT EXISTS` 命中
 *   它直接跳过 ⇒ 索引永远建不起来。故会话级 `SET statement_timeout = 0`
 *   + `finally RESET`（连接归还池，必须复位）。
 *
 * ## 风险（显式取舍）
 * - **写放大**：`app_deployments` 的 INSERT / UPDATE（部署、状态推进、心跳
 *   落库）都要维护这条 btree；行不大（两列 varchar），但写入频率不低，属于
 *   用写成本换列表读成本的显式取舍。索引只服务读面，不回填、不参与约束。
 * - **CONCURRENTLY 取消留 invalid 索引**：构建期间被取消/连接断开会留下
 *   `indisvalid=false` 的同名索引；`IF NOT EXISTS` 会跳过它，需人工
 *   `REINDEX INDEX CONCURRENTLY` 或 DROP 后重跑（迁移注释与 check-migrations
 *   判据④ 已登记该风险）。
 * - **NULL 列体积**：`executorId` 可空，存量行/未绑定执行器的部署行也占索引
 *   条目；若 NULL 占比极高，可评估部分索引 `WHERE "executorId" IS NOT NULL`，
 *   但本切片按查询形状保留全量索引，避免「查询不窄、索引窄」的语义错配。
 *
 * ## down
 * `DROP INDEX CONCURRENTLY IF EXISTS`：up 用 CONCURRENTLY 建，down 必须同样
 * CONCURRENTLY 拆（普通 DROP 取 ACCESS EXCLUSIVE 锁，会把整表写流量挡在回滚
 * 窗口后；`check-migration-symmetry.mjs` 判据②）。不触碰任何数据。
 */
export class AddAppDeploymentExecutorIndex1790000000204 implements MigrationInterface {
  name = "AddAppDeploymentExecutorIndex1790000000204";

  /** CONCURRENTLY 不能在事务内执行——本迁移不走外层事务（见类注释） */
  transaction = false;

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET statement_timeout = 0`);
    try {
      await queryRunner.query(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_app_deployments_executor_application"
      ON "app_deployments" ("executorId", "applicationId")
    `);
    } finally {
      await queryRunner.query(`RESET statement_timeout`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET statement_timeout = 0`);
    try {
      await queryRunner.query(`
      DROP INDEX CONCURRENTLY IF EXISTS "idx_app_deployments_executor_application"
    `);
    } finally {
      await queryRunner.query(`RESET statement_timeout`);
    }
  }
}
