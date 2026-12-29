import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W59 圆桌决议 actionItem → 待受理委派闭环（迁移时间戳 455）。
 *
 * ## 为什么需要
 *
 * 圆桌 `conclude` 产出的 Decision Minutes 里每个 `actionItem` 已有
 * `ownerEmployeeId`。要让「转为委派」成为可追溯、可幂等的闭环，委派单必须记住
 * 自己源自哪间圆桌、哪条行动项、哪条来源发言，并落在同一项目范围内：
 *
 *  - `roundtable_project_id`：圆桌所属项目（房间未绑定项目时为 NULL）；
 *  - `roundtable_room_id`：来源圆桌房间（可空；外键 `ON DELETE SET NULL`）；
 *  - `roundtable_turn_id`：行动项来源发言（可空；外键 `ON DELETE SET NULL`）；
 *  - `roundtable_action_item_id`：Decision Minutes 内的行动项 id（如 `act-1`）。
 *
 * ## 幂等唯一约束
 *
 * `uq_employee_delegations_roundtable_action_item` 在
 * `(roundtable_project_id, roundtable_room_id, roundtable_action_item_id)`
 * 上唯一，限定 `roundtable_room_id IS NOT NULL AND roundtable_action_item_id IS NOT NULL`
 * 的委派行。项目可为 NULL（未绑定项目的圆桌）：PG 15+ 的 `NULLS NOT DISTINCT`
 * 让 NULL 项目也参与唯一判重，否则空值互不相等会击穿幂等。部分谓词保证普通
 * 非圆桌委派（三列皆空）不受影响。
 *
 * ## 兼容性 / 对称性
 *
 * 全部列可空、无回填、不改既有状态机；`up()` 幂等（`IF NOT EXISTS` / 约束存在性
 * 检查），`down()` 逆序先拆索引与约束再删列，up/down 严格对称、无 CONCURRENTLY。
 */
export class AddRoundtableDelegationLinks1790000000455 implements MigrationInterface {
  name = "AddRoundtableDelegationLinks1790000000455";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" ADD COLUMN IF NOT EXISTS "roundtable_project_id" uuid NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" ADD COLUMN IF NOT EXISTS "roundtable_room_id" uuid NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" ADD COLUMN IF NOT EXISTS "roundtable_turn_id" uuid NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" ADD COLUMN IF NOT EXISTS "roundtable_action_item_id" varchar(64) NULL`,
    );

    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'fk_employee_delegations_roundtable_project'
            AND conrelid = 'employee_delegations'::regclass
        ) THEN
          ALTER TABLE "employee_delegations"
            ADD CONSTRAINT "fk_employee_delegations_roundtable_project"
            FOREIGN KEY ("roundtable_project_id")
            REFERENCES "projects"("id") ON DELETE SET NULL;
        END IF;
      END
      $$;
    `);

    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'fk_employee_delegations_roundtable_room'
            AND conrelid = 'employee_delegations'::regclass
        ) THEN
          ALTER TABLE "employee_delegations"
            ADD CONSTRAINT "fk_employee_delegations_roundtable_room"
            FOREIGN KEY ("roundtable_room_id")
            REFERENCES "roundtable_rooms"("id") ON DELETE SET NULL;
        END IF;
      END
      $$;
    `);

    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'fk_employee_delegations_roundtable_turn'
            AND conrelid = 'employee_delegations'::regclass
        ) THEN
          ALTER TABLE "employee_delegations"
            ADD CONSTRAINT "fk_employee_delegations_roundtable_turn"
            FOREIGN KEY ("roundtable_turn_id")
            REFERENCES "roundtable_turns"("id") ON DELETE SET NULL;
        END IF;
      END
      $$;
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_delegations_roundtable_project_room"
        ON "employee_delegations" ("roundtable_project_id", "roundtable_room_id")
        WHERE "roundtable_room_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_delegations_roundtable_turn"
        ON "employee_delegations" ("roundtable_turn_id")
        WHERE "roundtable_turn_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_delegations_roundtable_action_item"
        ON "employee_delegations" (
          "roundtable_project_id",
          "roundtable_room_id",
          "roundtable_action_item_id"
        )
        NULLS NOT DISTINCT
        WHERE "roundtable_room_id" IS NOT NULL
          AND "roundtable_action_item_id" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_employee_delegations_roundtable_action_item"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_delegations_roundtable_turn"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_delegations_roundtable_project_room"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP CONSTRAINT IF EXISTS "fk_employee_delegations_roundtable_turn"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP CONSTRAINT IF EXISTS "fk_employee_delegations_roundtable_room"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP CONSTRAINT IF EXISTS "fk_employee_delegations_roundtable_project"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP COLUMN IF EXISTS "roundtable_action_item_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP COLUMN IF EXISTS "roundtable_turn_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP COLUMN IF EXISTS "roundtable_room_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP COLUMN IF EXISTS "roundtable_project_id"`,
    );
  }
}
