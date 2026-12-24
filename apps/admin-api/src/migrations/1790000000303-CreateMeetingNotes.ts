import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W6-10：会议纪要与行动项表（`meeting_notes`，时间戳 303 见
 * `docs/PLAN-CLAIMS.md` 迁移时间戳分配表）。
 *
 * 一行 = 一场会议的纪要：议程 / 内容 / 决议 / 行动项全部随纪要落库，
 * 行动项生成任务后把 `taskId` 回填进 jsonb 数组对应下标。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 *
 * 归属口径：`organizerUserId` / `createdByUserId` 为 varchar(64)（与
 * 任务域历史 id 形态一致，服务层按 `String(user.id)` 比较）；参与人
 * `attendeeUserIds` 为 jsonb 字符串数组，读面用 `@>` 包含判定过滤。
 *
 * 索引：
 *  - `idx_meeting_notes_organizer_meeting`：按组织者 + 会议时间（列表主路径）；
 *  - `idx_meeting_notes_meeting_at`：全局时间轴（ADMIN / 跨组织者查询）。
 *
 * 值域：`status` 仅 `draft | final`（CHECK 约束，代码白名单同口径）。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateMeetingNotes1790000000303 implements MigrationInterface {
  name = "CreateMeetingNotes1790000000303";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "meeting_notes" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "title" varchar(200) NOT NULL,
        "meetingAt" timestamptz NOT NULL,
        "organizerUserId" varchar(64) NOT NULL,
        "attendeeUserIds" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "agenda" text NULL,
        "content" text NULL,
        "decisions" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "actionItems" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "status" varchar(16) NOT NULL DEFAULT 'draft',
        "createdByUserId" varchar(64) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_meeting_notes_status"
          CHECK ("status" IN ('draft', 'final'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_meeting_notes_organizer_meeting"
        ON "meeting_notes" ("organizerUserId", "meetingAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_meeting_notes_meeting_at"
        ON "meeting_notes" ("meetingAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_meeting_notes_meeting_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_meeting_notes_organizer_meeting"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "meeting_notes"`);
  }
}
