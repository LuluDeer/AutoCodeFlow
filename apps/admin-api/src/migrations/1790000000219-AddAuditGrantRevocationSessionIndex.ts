import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R302：会话内「撤销会话级免审授权」历史读面的部分表达式索引。
 *
 * ## 背景：为什么需要这条索引
 *
 * R300 把每次撤销会话级免审授权落进 append-only 的 `audit_logs`（action =
 * `agent.session_grant.revoke`，resource = `agent_session_grant`，sessionId
 * 记在 `detail` jsonb 里）。R302 提供会话内直接查撤销历史的读面
 * （`AuditService.listAgentSessionGrantRevocations`），不再靠「按键回读
 * `/audit`」再在结果里筛 sessionId。
 *
 * `audit_logs` 是 append-only 高频写入表（append-only 触发器迁移 1790000000006），
 * 随部署时长线性增长；撤销行只是其中极小一个子集。读面谓词：
 *
 * ```sql
 * action = 'agent.session_grant.revoke'
 *   AND resource = 'agent_session_grant'
 *   AND detail->>'sessionId' = :sessionId
 * ```
 *
 * 没有本索引时，`detail->>'sessionId'` 只能逐行解码 jsonb（Seq Scan + 每行
 * 回表解析 detail），随表体积线性劣化。
 *
 * ## 方案：部分索引 + 表达式列，与查询谓词逐字对齐
 *
 * ```sql
 * CREATE INDEX CONCURRENTLY IF NOT EXISTS
 *   "idx_audit_logs_agent_grant_revoke_session"
 * ON "audit_logs" ((detail->>'sessionId'))
 * WHERE action = 'agent.session_grant.revoke'
 * ```
 *
 *   · **部分索引**（`WHERE action = ...`）：只把「撤销审计行」这一子集收进索引，
 *     非撤销行不占索引体量——子集小、写入放大低；
 *   · **表达式列** `(detail->>'sessionId')`：与读面谓词里的 jsonb 提取路径
 *     **逐字一致**（同一个 `->>'sessionId'`、等值操作符）。PG 只有在索引表达式
 *     与 WHERE 表达式同形时才能走该索引；谓词表达式 / 操作符一旦漂移，索引会
 *     静默退化成 Seq Scan。改动两侧必须一起改（service 方法注释已登记这条配对）。
 *
 * ## 为什么不用 GIN
 *
 * 本例是**等值前缀**（sessionId 精确匹配）+ 时间排序（`createdAt DESC, id DESC`），
 * 不是包含查询（`@>`）也不是模糊检索。btree 表达式索引一次定位、配合时间序扫描，
 * 索引体量与写入维护成本都比 GIN 低；GIN 更适合 `detail` 任意键 containment 或
 * trigram 模糊检索（先例：迁移 1790000000203 的 username trigram），本场景用不上。
 *
 * ## 并发建索引与回滚对称（照抄 1790000000022 写法）
 *
 * `audit_logs` 是高频写入大表，非并发 `CREATE INDEX` 会长时间阻塞写入。故走
 * `CREATE INDEX CONCURRENTLY`——PG 硬约束「CONCURRENTLY 不能在事务块内执行」，
 * 本迁移声明 `transaction = false`（TypeORM 读取实例属性，false 时不包外层事务）；
 * 两条必须同时成立，缺一即报 "CREATE INDEX CONCURRENTLY cannot run inside a
 * transaction block"。连接池对每条语句设 `statement_timeout=30s`，CONCURRENTLY
 * 是单条语句、大表构建可能超时；`transaction=false` 下 `SET LOCAL` 会退化成警告，
 * 故用会话级 `SET statement_timeout = 0` 并在 `finally` 复位（连接归还池，避免污染
 * 后续查询）。down 用 `DROP INDEX CONCURRENTLY IF EXISTS`：up 用 CONCURRENTLY 建，
 * down 就必须同样 CONCURRENTLY 拆（守卫判据：两侧 CONCURRENTLY 一致，理由「回滚
 * 普通 DROP 取 ACCESS EXCLUSIVE 锁、回滚期间整表写入排队」）。
 *
 * 幂等：`IF [NOT] EXISTS` 保证重复执行 / revert 重放均无副作用；不触碰数据行。
 */
export class AddAuditGrantRevocationSessionIndex1790000000219 implements MigrationInterface {
  name = "AddAuditGrantRevocationSessionIndex1790000000219";

  /** CONCURRENTLY 不能在事务内执行——本迁移不走外层事务（见类注释） */
  transaction = false;

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 连接池 30s statement_timeout 会取消大表 CONCURRENTLY 构建（留下
    // indisvalid=false 的同名索引，IF NOT EXISTS 命中后永不修复）；会话级豁免
    // + finally 复位，口径同 1790000000022。
    await queryRunner.query(`SET statement_timeout = 0`);
    try {
      await queryRunner.query(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_audit_logs_agent_grant_revoke_session"
      ON "audit_logs" ((detail->>'sessionId'))
      WHERE action = 'agent.session_grant.revoke'
    `);
    } finally {
      await queryRunner.query(`RESET statement_timeout`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 与 up 对称：普通 DROP INDEX 取 ACCESS EXCLUSIVE 锁、回滚期间整表写入排队，
    // 必须 CONCURRENTLY 拆；超时豁免同 up。
    await queryRunner.query(`SET statement_timeout = 0`);
    try {
      await queryRunner.query(`
      DROP INDEX CONCURRENTLY IF EXISTS "idx_audit_logs_agent_grant_revoke_session"
    `);
    } finally {
      await queryRunner.query(`RESET statement_timeout`);
    }
  }
}
