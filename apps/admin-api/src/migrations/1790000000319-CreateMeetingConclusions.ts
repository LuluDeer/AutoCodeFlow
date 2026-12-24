import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 11 (R48) W11-3：会议结构化结论表（`meeting_conclusions`，迁移时间戳 319）。
 *
 * 一行 = 一场会议的结构化结论（与 `meeting_notes` 一对一按 `noteId` 唯一）：
 *  - `summary`：决议摘要（不编造，纯规则从既有纪要提取或人工补充）；
 *  - `decisions` / `risks` / `owners` / `nextSteps`：结构化条目 jsonb 数组；
 *  - `degraded` / `degradedReason`：原文无可解析结论时的降级标记与原因；
 *  - `finalized` / `finalizedAt`：定稿状态与定稿时间（条件写 CAS，定稿后只读）。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 * 级联：纪要删除时结论随 `meeting_notes.id` 外键 ON DELETE CASCADE 清理。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆唯一索引再拆表。
 */
export class CreateMeetingConclusions1790000000319 implements MigrationInterface {
  name = "CreateMeetingConclusions1790000000319";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "meeting_conclusions" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "noteId" uuid NOT NULL,
        "summary" text NOT NULL,
        "decisions" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "risks" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "owners" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "nextSteps" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "degraded" boolean NOT NULL DEFAULT false,
        "degradedReason" varchar(500) NULL,
        "finalized" boolean NOT NULL DEFAULT false,
        "finalizedAt" timestamptz NULL,
        "createdByUserId" varchar(64) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_meeting_conclusions_note"
          FOREIGN KEY ("noteId") REFERENCES "meeting_notes"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_meeting_conclusions_note"
        ON "meeting_conclusions" ("noteId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_meeting_conclusions_note"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "meeting_conclusions"`);
  }
}
