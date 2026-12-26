import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W49-5-ORCH-BE：编排图不可变版本快照表 `orchestration_graph_revisions`。
 *
 * 设计要点：
 *  - 一行对应某张 `orchestration_graph` 的一个不可变修订快照（`version` 严格递增）；
 *  - `snapshot_json` 落盘声明式节点/边/图元信息快照（以 `nodeKey` 互指，零环境 UUID 耦合），
 *    供语义 Diff 与事务内安全回滚消费；
 *  - `actor_user_id` 为 `integer NULL`，对齐 `users.id` 主键类型；
 *  - 全部索引由本迁移 DDL 声明（实体不加 `@Index`），唯一索引 `(graph_id, version)` 同时
 *    保障版本号唯一性与按 `graph_id` 倒序读取修订历史；
 *  - `up` / `down` 严格对称且幂等（均使用 `IF [NOT] EXISTS`，避免在事务迁移中使用并发建索引）。
 */
export class AddOrchestrationGraphRevisions1790000000412 implements MigrationInterface {
  name = "AddOrchestrationGraphRevisions1790000000412";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "orchestration_graph_revisions" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "graph_id" uuid NOT NULL,
        "version" integer NOT NULL,
        "snapshot_json" jsonb NOT NULL,
        "change_note" varchar(500) NULL,
        "actor_user_id" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_orch_graph_revisions_version"
          CHECK ("version" >= 1),
        CONSTRAINT "chk_orch_graph_revisions_snapshot_object"
          CHECK (jsonb_typeof("snapshot_json") = 'object')
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_orch_graph_revisions_graph_version"
        ON "orchestration_graph_revisions" ("graph_id", "version")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_orch_graph_revisions_graph_version"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "orchestration_graph_revisions"`,
    );
  }
}
