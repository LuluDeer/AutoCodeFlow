import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W7-8：服务台申请单三表（时间戳 311 见 `docs/PLAN-CLAIMS.md` 迁移时间戳分配表）。
 *
 * 表结构：
 *  - `service_request_templates`：动态表单模板（fields jsonb 定义字段数组），
 *    `name` 唯一索引 `uq_service_request_templates_name`；`slaHours` 可空，
 *    非空时必须 > 0（CHECK）；`(enabled, createdAt)` 支撑启用模板列表。
 *  - `service_requests`：员工提交的申请单；`templateName` 为提交时快照
 *    （模板删除后申请仍可读）；`status` 仅 6 个枚举值（CHECK）；索引覆盖
 *    「我的申请」「按状态处理队列」「按模板统计」三条主路径。
 *  - `service_request_events`：append-only 时间线，每次状态迁移一行；
 *    `(requestId, createdAt)` 支撑详情时间线按序读取。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 *
 * 无跨表外键：模板删除后申请保留快照，事件随申请 id 逻辑归属。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateServiceRequests1790000000311 implements MigrationInterface {
  name = "CreateServiceRequests1790000000311";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "service_request_templates" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(160) NOT NULL,
        "description" text NULL,
        "category" varchar(64) NULL,
        "icon" varchar(64) NULL,
        "fields" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "enabled" boolean NOT NULL DEFAULT true,
        "slaHours" int NULL,
        "createdByUserId" varchar(64) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_service_request_templates_sla_hours"
          CHECK ("slaHours" IS NULL OR "slaHours" > 0)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_service_request_templates_name"
        ON "service_request_templates" ("name")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_service_request_templates_enabled_created"
        ON "service_request_templates" ("enabled", "createdAt")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "service_requests" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "templateId" uuid NOT NULL,
        "templateName" varchar(160) NOT NULL,
        "requesterUserId" varchar(64) NOT NULL,
        "title" varchar(200) NOT NULL,
        "formData" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "status" varchar(16) NOT NULL DEFAULT 'submitted',
        "approverUserId" varchar(64) NULL,
        "approvedAt" timestamptz NULL,
        "decisionNote" varchar(500) NULL,
        "assigneeUserId" varchar(64) NULL,
        "fulfilledAt" timestamptz NULL,
        "fulfillNote" varchar(500) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_service_requests_status"
          CHECK ("status" IN (
            'submitted', 'approved', 'rejected',
            'in_progress', 'fulfilled', 'cancelled'
          ))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_service_requests_requester_created"
        ON "service_requests" ("requesterUserId", "createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_service_requests_status_created"
        ON "service_requests" ("status", "createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_service_requests_template"
        ON "service_requests" ("templateId")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "service_request_events" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "requestId" uuid NOT NULL,
        "actorUserId" varchar(64) NOT NULL,
        "action" varchar(32) NOT NULL,
        "note" varchar(500) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_service_request_events_request_created"
        ON "service_request_events" ("requestId", "createdAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_service_request_events_request_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "service_request_events"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_service_requests_template"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_service_requests_status_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_service_requests_requester_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "service_requests"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_service_request_templates_enabled_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_service_request_templates_name"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "service_request_templates"`);
  }
}
