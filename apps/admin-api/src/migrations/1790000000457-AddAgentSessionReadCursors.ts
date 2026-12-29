import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 60 / R16 净室借鉴：Agent 会话级 read-cursor（读位点）。
 *
 * 新表 `agent_session_read_cursors`：
 *  - `session_id` uuid NOT NULL：所属 agent 会话（原始归属校验仍走
 *    assertAgentSessionAccess，不在此表做外键，避免与会话删除/归档的清理顺序耦合）；
 *  - `subject_key` varchar(200) NOT NULL：登录主体的确定性标识（`user:<id>` /
 *    `user:<username>` / 内部调用 `internal`，由 readCursorSubjectKey 唯一派生）；
 *  - `last_read_seq` bigint NOT NULL DEFAULT 0：已读到的最大事件 seq，写入侧用
 *    GREATEST 单调前进（只进不退），CHECK 禁止负数；
 *  - `updated_at` timestamptz NOT NULL DEFAULT now()；
 *  - 主键 (`session_id`, `subject_key`)：同一主体在同一会话只有一行，既支撑
 *    `ON CONFLICT ... DO UPDATE` 的并发 upsert，也覆盖按会话前缀查询。
 *
 * up 全部 IF NOT EXISTS；down 对称 DROP TABLE IF EXISTS，可重复执行。
 */
export class AddAgentSessionReadCursors1790000000457 implements MigrationInterface {
  name = "AddAgentSessionReadCursors1790000000457";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "agent_session_read_cursors" (` +
        `"session_id" uuid NOT NULL, ` +
        `"subject_key" varchar(200) NOT NULL, ` +
        `"last_read_seq" bigint NOT NULL DEFAULT 0, ` +
        `"updated_at" timestamptz NOT NULL DEFAULT now(), ` +
        `CONSTRAINT "pk_agent_session_read_cursors" PRIMARY KEY ("session_id", "subject_key"), ` +
        `CONSTRAINT "chk_agent_session_read_cursors_nonnegative" CHECK ("last_read_seq" >= 0)` +
        `)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TABLE IF EXISTS "agent_session_read_cursors"`,
    );
  }
}
