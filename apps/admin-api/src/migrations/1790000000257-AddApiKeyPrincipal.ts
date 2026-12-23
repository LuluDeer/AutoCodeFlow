import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R38 · A2A P0-4：把 `api_keys` 升为「调用方主体」——外部 agent 的每次调用都能
 * 归因到「哪个系统 / 哪个 agent」，配额与撤销按调用方走，而不是借某个人的 key。
 * （事实源：`docs/plan/r38/gap-a2a-collab.md` §P0-4 的数据模型一行；时间戳 257 见
 * `docs/PLAN-CLAIMS.md` 分配表。）
 *
 * ## 为什么两列 + **一条** CHECK，而不是两列 + 两条
 *
 * - `principalKind varchar(16) NOT NULL DEFAULT 'user'`：主体类别 user / system / agent。
 *   `DEFAULT 'user'` 是**存量零回填**的唯一办法——既有行语义一字不改，既有读面与
 *   既有 spec 全部原样通过（回填脚本反而会引入一次不可逆的数据改写）。
 * - `agentRef varchar(128) NULL`：外部集成方标识（如 `org:acme/agent:planner`），
 *   只在 agent 主体上存在。
 *
 * 「值域封闭」与「两列配对」用同一条 CHECK `chk_api_keys_principal` 表达：
 * agent 必须带 ref，user/system 必须不带。它顺带封闭了值域——任何第三种取值都
 * 不满足任一分支，写不进去。拆成「IN 值域」+「配对」两条 CHECK 会让同一件事有
 * 两个定义，日后只改一条就产生约束漂移（迁移 217 的
 * `chk_thread_user_by_principal` 是同一口径的先例）。
 *
 * ## 为什么索引是**部分**索引
 *
 * `idx_api_keys_agent_ref (agentRef) WHERE agentRef IS NOT NULL`：按集成方列出/撤销
 * 凭据是运维面的查询，而非 agent 行（存量与人类自用的绝大多数）在这条索引里
 * 一格都不占。索引名与实体 `@Index("idx_api_keys_agent_ref", ["agentRef"])` 逐字
 * 同名，否则 check-index-drift 会把实体声明判成「DDL 里不存在的死声明」。
 *
 * ## 幂等与回滚
 *
 * up：两列都 `ADD COLUMN IF NOT EXISTS`；约束先 `DROP CONSTRAINT IF EXISTS` 再
 * `ADD CONSTRAINT`（PG 没有 ADD CONSTRAINT IF NOT EXISTS），重复执行收敛到同一终态。
 * down：逆序拆——DROP INDEX → DROP CONSTRAINT → DROP COLUMN ×2，全部字面量语句。
 * 回滚丢的只是「调用方身份」这一列事实；key 本体（hash/明文一次性纪律）、吊销状态
 * 与历史审计行都不受影响。
 */
export class AddApiKeyPrincipal1790000000257 implements MigrationInterface {
  name = "AddApiKeyPrincipal1790000000257";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "principalKind" varchar(16) NOT NULL DEFAULT 'user'`,
    );
    await queryRunner.query(
      `ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "agentRef" varchar(128) NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "api_keys" DROP CONSTRAINT IF EXISTS "chk_api_keys_principal"`,
    );
    await queryRunner.query(`
      ALTER TABLE "api_keys"
        ADD CONSTRAINT "chk_api_keys_principal" CHECK (
          ("principalKind" = 'agent' AND "agentRef" IS NOT NULL)
          OR ("principalKind" IN ('user', 'system') AND "agentRef" IS NULL)
        )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_api_keys_agent_ref"
        ON "api_keys" ("agentRef")
        WHERE "agentRef" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_api_keys_agent_ref"`);
    await queryRunner.query(
      `ALTER TABLE "api_keys" DROP CONSTRAINT IF EXISTS "chk_api_keys_principal"`,
    );
    await queryRunner.query(
      `ALTER TABLE "api_keys" DROP COLUMN IF EXISTS "agentRef"`,
    );
    await queryRunner.query(
      `ALTER TABLE "api_keys" DROP COLUMN IF EXISTS "principalKind"`,
    );
  }
}
