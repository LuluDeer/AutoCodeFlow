import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 个人节点两阶段配对审批与命令面治理（零漂移能力收口）。
 *
 * 变更范围：
 *  1. 新建 `node_pairing_requests` 表：
 *     - 员工个人节点首次接入或重连时发起配对申请，带 5 分钟滑动 TTL；
 *     - 同 `(owner_user_id, device_fingerprint)` 仅允许一条 `pending` 记录（部分唯一索引
 *       `uq_node_pairing_requests_pending_owner_fp`）：同公钥重连滑动刷新 TTL，
 *       公钥摘要变化则将前序 `pending` 标记为 `superseded` 并签发新申请；
 *     - `owner_user_id` / `reviewed_by_user_id` 均为 `integer`，对齐全仓 `users.id`。
 *  2. 扩展既有 `"node"` 表（单数表名，见 `1790000000211-AddDigitalEmployeePhase1Tables`）：
 *     - `declared_commands_json`：节点最近一次上报声明的命令集合；
 *     - `approved_commands_json`：已审批放行的命令集合（升级申报新命令时保持不变、不中断已批能力）；
 *     - `pending_commands_json`：本次升级新增、待审批的命令差集；
 *     - `surface_reviewed_at`：最近一次命令面审批时间。
 *
 * 幂等与回滚：
 *  - `up()` 全部使用 `IF NOT EXISTS`（不使用 `CONCURRENTLY` 以兼容事务内迁移执行）；
 *  - `down()` 严格按逆序 `DROP COLUMN IF EXISTS` / `DROP INDEX IF EXISTS` / `DROP TABLE IF EXISTS`。
 */
export class AddNodePairingAndCommandSurface1790000000426 implements MigrationInterface {
  name = "AddNodePairingAndCommandSurface1790000000426";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "node_pairing_requests" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "owner_user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "device_fingerprint" varchar(128) NOT NULL,
        "device_name" varchar(160) NOT NULL,
        "platform" varchar(32) NOT NULL,
        "public_key_sha256" varchar(64) NULL,
        "requested_commands_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "status" varchar(16) NOT NULL DEFAULT 'pending',
        "expires_at" timestamptz NOT NULL,
        "reviewed_by_user_id" integer NULL REFERENCES "users"("id") ON DELETE SET NULL,
        "reviewed_at" timestamptz NULL,
        "review_note" text NULL,
        "node_id" uuid NULL REFERENCES "node"("id") ON DELETE SET NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_node_pairing_requests" PRIMARY KEY ("id"),
        CONSTRAINT "chk_node_pairing_requests_status"
          CHECK ("status" IN ('pending', 'approved', 'rejected', 'superseded', 'expired')),
        CONSTRAINT "chk_node_pairing_requests_commands_array"
          CHECK (jsonb_typeof("requested_commands_json") = 'array')
      )
    `);

    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_node_pairing_requests_pending_owner_fp" ON "node_pairing_requests" ("owner_user_id", "device_fingerprint") WHERE "status" = 'pending'`,
    );

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_node_pairing_requests_owner_status" ON "node_pairing_requests" ("owner_user_id", "status", "created_at" DESC)`,
    );

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_node_pairing_requests_fingerprint_status" ON "node_pairing_requests" ("device_fingerprint", "status")`,
    );

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_node_pairing_requests_status_expires" ON "node_pairing_requests" ("status", "expires_at")`,
    );

    await queryRunner.query(
      `ALTER TABLE "node" ADD COLUMN IF NOT EXISTS "declared_commands_json" jsonb NOT NULL DEFAULT '[]'::jsonb`,
    );

    await queryRunner.query(
      `ALTER TABLE "node" ADD COLUMN IF NOT EXISTS "approved_commands_json" jsonb NOT NULL DEFAULT '[]'::jsonb`,
    );

    await queryRunner.query(
      `ALTER TABLE "node" ADD COLUMN IF NOT EXISTS "pending_commands_json" jsonb NOT NULL DEFAULT '[]'::jsonb`,
    );

    await queryRunner.query(
      `ALTER TABLE "node" ADD COLUMN IF NOT EXISTS "surface_reviewed_at" timestamptz NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "node" DROP COLUMN IF EXISTS "surface_reviewed_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "node" DROP COLUMN IF EXISTS "pending_commands_json"`,
    );
    await queryRunner.query(
      `ALTER TABLE "node" DROP COLUMN IF EXISTS "approved_commands_json"`,
    );
    await queryRunner.query(
      `ALTER TABLE "node" DROP COLUMN IF EXISTS "declared_commands_json"`,
    );

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_node_pairing_requests_status_expires"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_node_pairing_requests_fingerprint_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_node_pairing_requests_owner_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_node_pairing_requests_pending_owner_fp"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "node_pairing_requests"`);
  }
}
