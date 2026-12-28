import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 41（r77 B-1）：为 `agent_sessions` 新增 `assignedToUserId` 可空列及索引。
 *
 * ## 为什么加列
 *
 * 会话此前仅通过 `createdBy` 绑定原发起人，同事接班/协查时非管理员无法只读
 * 浏览他人的会话轨迹与产出物。新增 `"assignedToUserId" integer NULL` 记录当前
 * 交接接收人（对应 `users.id`）：
 *   · 读面（详情 / 历史 / 产出物 / 会话检索）放行 `assignedToUserId = viewer.id`；
 *   · 写面（steer / 审批 / 再交接）仍仅限原发起人与管理员，防止多人并发操控
 *     同一运行中会话；
 *   · 存量行保持 NULL（无需回填），语义等价于「未交接」。
 *
 * ## 幂等与可回滚
 *
 * up 使用 `ADD COLUMN IF NOT EXISTS` 与 `CREATE INDEX IF NOT EXISTS`（不使用
 * `CONCURRENTLY`：TypeORM 迁移在事务内执行）；down 对称删除索引与列。
 */
export class AddAgentSessionAssignedToUser1790000000376 implements MigrationInterface {
  name = "AddAgentSessionAssignedToUser1790000000376";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "agent_sessions" ADD COLUMN IF NOT EXISTS "assignedToUserId" integer NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_agent_sessions_assigned_to_user_id" ON "agent_sessions" ("assignedToUserId")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_agent_sessions_assigned_to_user_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_sessions" DROP COLUMN IF EXISTS "assignedToUserId"`,
    );
  }
}
