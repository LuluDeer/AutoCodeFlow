import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 20（w20-mind-map）：会话探索图（思维导图）`agent_mind_map_nodes` +
 * `agent_mind_map_edges`（迁移 351）。
 *
 *  - `agent_mind_map_nodes`：一行 = 会话探索图的一个节点。`nodeKey` 会话内
 *    唯一（唯一索引 uq_agent_mind_map_nodes_session_nodeKey），`status` ∈
 *    open | verified | solved | refuted（CHECK 同值域）；`parentKey` 仅层级
 *    提示、不建外键。保留节点键 `__goal__` 存目标文本（见 mind-map.util.ts）。
 *  - `agent_mind_map_edges`：一行 = 两个节点键之间的一条有向关系，唯一
 *    (sessionId, fromKey, toKey, rel) 让重复连线在库层也立不住。
 *  - 两表各一条 (sessionId) 普通索引，供按会话整图读取。
 *
 * 列名与实体 `@Index` 名逐字一致（check-index-drift 静态比对）。
 * 幂等：up/down 全部 IF [NOT] EXISTS，可重复执行；down 先拆索引再拆表。
 */
export class CreateAgentMindMap1790000000351 implements MigrationInterface {
  name = "CreateAgentMindMap1790000000351";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_mind_map_nodes" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "sessionId" uuid NOT NULL,
        "nodeKey" varchar(64) NOT NULL,
        "title" varchar(200) NOT NULL,
        "body" text NULL,
        "kind" varchar(32) NULL,
        "status" varchar(16) NOT NULL DEFAULT 'open',
        "parentKey" varchar(64) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_agent_mind_map_nodes_status"
          CHECK ("status" IN ('open', 'verified', 'solved', 'refuted'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_mind_map_nodes_session_nodeKey"
        ON "agent_mind_map_nodes" ("sessionId", "nodeKey")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_mind_map_nodes_sessionId"
        ON "agent_mind_map_nodes" ("sessionId")
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_mind_map_edges" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "sessionId" uuid NOT NULL,
        "fromKey" varchar(64) NOT NULL,
        "toKey" varchar(64) NOT NULL,
        "rel" varchar(32) NOT NULL DEFAULT 'relates',
        "createdAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_mind_map_edges_session_rel"
        ON "agent_mind_map_edges" ("sessionId", "fromKey", "toKey", "rel")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_mind_map_edges_sessionId"
        ON "agent_mind_map_edges" ("sessionId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_mind_map_edges_sessionId"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_agent_mind_map_edges_session_rel"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_mind_map_edges"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_mind_map_nodes_sessionId"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_agent_mind_map_nodes_session_nodeKey"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_mind_map_nodes"`);
  }
}
