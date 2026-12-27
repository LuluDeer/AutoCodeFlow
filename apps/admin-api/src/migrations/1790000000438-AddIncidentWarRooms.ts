import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Incident War-Room & Auto-Postmortem tables (migration 438).
 *
 * Tables:
 *  - `incident_war_rooms`: enterprise SRE / operational incident war rooms
 *    linking executions, agent sessions, orchestration runs, SOPs, digital
 *    employees, and structured remediation action items.
 *  - `incident_war_room_events`: chronological incident timeline events
 *    (`alert`, `triage`, `mitigation`, `approval`, `decision`, `status_change`,
 *    `note`) cascaded on war-room deletion.
 *
 * Schema conventions:
 *  - `lead_user_id`, `created_by`, and `actor_user_id` are `integer NULL`,
 *    strictly aligned with `users.id` (SERIAL / `AuthUser.id`, never `uuid`);
 *  - All indexes are declared exclusively in this migration DDL; entities
 *    declare NO `@Index` or `@Unique` (preserving `check-index-drift`);
 *  - `up()` and `down()` are strictly symmetric and idempotent
 *    (`IF [NOT] EXISTS`, no `CONCURRENTLY`).
 */
export class AddIncidentWarRooms1790000000438 implements MigrationInterface {
  name = "AddIncidentWarRooms1790000000438";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "incident_war_rooms" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "project_id" uuid NULL,
        "title" varchar(200) NOT NULL,
        "severity" varchar(16) NOT NULL DEFAULT 'SEV2',
        "status" varchar(24) NOT NULL DEFAULT 'open',
        "summary" text NOT NULL DEFAULT '',
        "lead_user_id" integer NULL,
        "linked_execution_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "linked_session_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "linked_orchestration_run_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "linked_sop_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "participating_employee_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "action_items" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "created_by" integer NULL,
        "resolved_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_incident_war_rooms_title_nonempty"
          CHECK (char_length(btrim("title")) >= 1),
        CONSTRAINT "chk_incident_war_rooms_severity"
          CHECK ("severity" IN ('SEV1', 'SEV2', 'SEV3', 'SEV4')),
        CONSTRAINT "chk_incident_war_rooms_status"
          CHECK ("status" IN ('open', 'mitigating', 'monitoring', 'resolved')),
        CONSTRAINT "chk_incident_war_rooms_lead_user_pos"
          CHECK ("lead_user_id" IS NULL OR "lead_user_id" > 0),
        CONSTRAINT "chk_incident_war_rooms_created_by_pos"
          CHECK ("created_by" IS NULL OR "created_by" > 0),
        CONSTRAINT "chk_incident_war_rooms_linked_executions_arr"
          CHECK (jsonb_typeof("linked_execution_ids") = 'array'),
        CONSTRAINT "chk_incident_war_rooms_linked_sessions_arr"
          CHECK (jsonb_typeof("linked_session_ids") = 'array'),
        CONSTRAINT "chk_incident_war_rooms_linked_orch_runs_arr"
          CHECK (jsonb_typeof("linked_orchestration_run_ids") = 'array'),
        CONSTRAINT "chk_incident_war_rooms_linked_sops_arr"
          CHECK (jsonb_typeof("linked_sop_ids") = 'array'),
        CONSTRAINT "chk_incident_war_rooms_employees_arr"
          CHECK (jsonb_typeof("participating_employee_ids") = 'array'),
        CONSTRAINT "chk_incident_war_rooms_action_items_arr"
          CHECK (jsonb_typeof("action_items") = 'array')
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_incident_war_rooms_status_severity_updated"
        ON "incident_war_rooms" ("status", "severity", "updated_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_incident_war_rooms_project_updated"
        ON "incident_war_rooms" ("project_id", "updated_at" DESC)
        WHERE "project_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_incident_war_rooms_created_by_updated"
        ON "incident_war_rooms" ("created_by", "updated_at" DESC)
        WHERE "created_by" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_incident_war_rooms_lead_user_updated"
        ON "incident_war_rooms" ("lead_user_id", "updated_at" DESC)
        WHERE "lead_user_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "incident_war_room_events" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "war_room_id" uuid NOT NULL REFERENCES "incident_war_rooms" ("id") ON DELETE CASCADE,
        "event_kind" varchar(32) NOT NULL,
        "title" varchar(240) NOT NULL,
        "detail" text NOT NULL DEFAULT '',
        "source_ref" varchar(160) NULL,
        "actor_user_id" integer NULL,
        "actor_employee_id" uuid NULL,
        "occurred_at" timestamptz NOT NULL DEFAULT now(),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_incident_war_room_events_kind"
          CHECK (
            "event_kind" IN (
              'alert',
              'triage',
              'mitigation',
              'approval',
              'decision',
              'status_change',
              'note'
            )
          ),
        CONSTRAINT "chk_incident_war_room_events_title_nonempty"
          CHECK (char_length(btrim("title")) >= 1),
        CONSTRAINT "chk_incident_war_room_events_actor_user_pos"
          CHECK ("actor_user_id" IS NULL OR "actor_user_id" > 0)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_incident_war_room_events_room_occurred"
        ON "incident_war_room_events" (
          "war_room_id",
          "occurred_at" ASC,
          "created_at" ASC
        )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_incident_war_room_events_kind_occurred"
        ON "incident_war_room_events" (
          "war_room_id",
          "event_kind",
          "occurred_at" DESC
        )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_incident_war_room_events_kind_occurred"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_incident_war_room_events_room_occurred"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "incident_war_room_events"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_incident_war_rooms_lead_user_updated"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_incident_war_rooms_created_by_updated"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_incident_war_rooms_project_updated"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_incident_war_rooms_status_severity_updated"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "incident_war_rooms"`);
  }
}
