import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 16 W16-11：事故复盘模板与行动项（迁移时间戳 333）。
 *
 * `incident_postmortems` 以结构化 jsonb 落 R13 复盘口径：执行摘要、机制/
 * 安全网为何失效（rootCauses）、新增护栏（guardrails）、时间线（timeline）、
 * 行动项（actionItems）。行动项只挂在复盘内，**不新建任务系统**；`linkedTaskIds`
 * 与 `actionItems[].linkedTaskId` 仅记录既有任务 id，不做外键约束。
 *
 * 实体 `@Index` 与下方两条索引的名称 / 表 / 列序逐字一致，由
 * `scripts/check-index-drift.mjs` 静态比对。up/down 全部 `IF [NOT] EXISTS`，
 * 迁移幂等。
 */
export class CreateIncidentPostmortems1790000000333 implements MigrationInterface {
  name = "CreateIncidentPostmortems1790000000333";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "incident_postmortems" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "title" varchar(200) NOT NULL,
        "severity" varchar(16) NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'draft',
        "summary" text NULL,
        "timeline" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "rootCauses" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "guardrails" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "linkedTaskIds" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "actionItems" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "createdByUserId" varchar(64) NULL,
        "publishedAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_incident_postmortems_severity"
          CHECK ("severity" IN ('sev1', 'sev2', 'sev3')),
        CONSTRAINT "chk_incident_postmortems_status"
          CHECK ("status" IN ('draft', 'review', 'published'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_incident_postmortems_status_createdAt"
        ON "incident_postmortems" ("status", "createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_incident_postmortems_severity_createdAt"
        ON "incident_postmortems" ("severity", "createdAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_incident_postmortems_severity_createdAt"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_incident_postmortems_status_createdAt"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "incident_postmortems"`);
  }
}
