import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W44-15（r78 G3）：会话级模型 / Provider 偏好关联表 `agent_session_model_preferences`。
 *
 * 使用独立关联表（主键即 `session_id`）而不修改 `agent_sessions`，避免宽表耦合与并行迁移冲突：
 *  - `session_id` uuid PK：对应 `agent_sessions.id`，一会话至多一条偏好；
 *  - `alias` varchar(32) NULL：标准档位别名（`fast` | `balanced` | `reasoning`），与 CHECK 约束同值域；
 *  - `provider` varchar(64) NULL / `model` varchar(128) NULL：显式指定接入商与模型；
 *  - `updated_by` varchar(64) NOT NULL：最近更新人主体标识（本仓 `users.id` 为自增 integer、
 *    `agent_sessions.createdBy` 为 `user:<username>` 字符串，使用 varchar(64) 兼容真实用户标识并避免 uuid 转换异常）；
 *  - `updated_at` timestamptz NOT NULL DEFAULT now()；
 *  - `last_fallback_reason` varchar(200) NULL：运行时偏好因能力不足或 provider 冷却触发自动回落时的留痕原因。
 *
 * 幂等：up / down 均使用 IF [NOT] EXISTS，可重复执行且对称回滚。
 */
export class AddSessionModelPreferences1790000000391 implements MigrationInterface {
  name = "AddSessionModelPreferences1790000000391";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_session_model_preferences" (
        "session_id" uuid PRIMARY KEY,
        "alias" varchar(32) NULL,
        "provider" varchar(64) NULL,
        "model" varchar(128) NULL,
        "updated_by" varchar(64) NOT NULL,
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "last_fallback_reason" varchar(200) NULL,
        CONSTRAINT "chk_agent_session_model_preferences_alias"
          CHECK ("alias" IS NULL OR "alias" IN ('fast', 'balanced', 'reasoning'))
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TABLE IF EXISTS "agent_session_model_preferences"`,
    );
  }
}
