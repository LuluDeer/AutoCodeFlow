import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 20（w20-session-title）：会话自动标题元数据（迁移 347）。
 *
 * 给 `agent_sessions` 追加三列：
 *  - `titleSource`：auto（模型生成）/ fallback（首条用户文本截断）/ user（用户手工设置，钉住不覆盖）；
 *  - `titleGeneratedAt`：最近一次自动生成标题的时刻（用户手工设置时清空）；
 *  - `titleMessageSeqs`：生成标题时采纳的首轮消息序号列表。
 *
 * 幂等：全部 IF NOT EXISTS，可重复执行；down 对称 DROP COLUMN IF EXISTS。
 * `titleSource` 不设 CHECK：存量行 NULL 合法，服务层把 NULL 视为「尚未生成」。
 */
export class AddAgentSessionTitleMeta1790000000347 implements MigrationInterface {
  name = "AddAgentSessionTitleMeta1790000000347";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "agent_sessions"
        ADD COLUMN IF NOT EXISTS "titleSource" varchar(16) NULL,
        ADD COLUMN IF NOT EXISTS "titleGeneratedAt" timestamptz NULL,
        ADD COLUMN IF NOT EXISTS "titleMessageSeqs" jsonb NOT NULL DEFAULT '[]'::jsonb
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "agent_sessions" DROP COLUMN IF EXISTS "titleSource"`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_sessions" DROP COLUMN IF EXISTS "titleGeneratedAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_sessions" DROP COLUMN IF EXISTS "titleMessageSeqs"`,
    );
  }
}
