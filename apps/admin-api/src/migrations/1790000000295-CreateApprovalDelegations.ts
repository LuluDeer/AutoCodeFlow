import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W6-1：审批外出委托表（`approval_delegations`，时间戳 295 见
 * `docs/plan/rounds/2026-12-24-r43-wave6.md` 迁移分配表）。
 *
 * 一行 = 审批人（delegator）在 [startsAt, endsAt) 时间窗内把待办委托给同事
 * （delegate）。`sourceScope` 限定委托来源（`all` 覆盖全部已接入来源）。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 *
 * 约束：
 *  - CHECK `sourceScope` 值域与代码白名单同口径；
 *  - CHECK `endsAt > startsAt`：空 / 反向时间窗在库级不可写；
 *  - CHECK `delegatorUserId <> delegateUserId`：不允许委托给自己。
 *
 * 并发兜底：时间窗重叠是**跨行**判定（需要窗口谓词而非唯一键），故由服务层
 * 在写前用 `startsAt < newEndsAt AND endsAt > newStartsAt` 查冲突并返回 409；
 * 两个索引分别服务「按受托人取生效委托」与「按委托人取全部委托」。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateApprovalDelegations1790000000295 implements MigrationInterface {
  name = "CreateApprovalDelegations1790000000295";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "approval_delegations" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "delegatorUserId" varchar(64) NOT NULL,
        "delegateUserId" varchar(64) NOT NULL,
        "sourceScope" varchar(32) NOT NULL DEFAULT 'all',
        "startsAt" timestamptz NOT NULL,
        "endsAt" timestamptz NOT NULL,
        "reason" varchar(500) NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "lastNotifiedAt" timestamptz NULL,
        "createdByUserId" varchar(64) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_approval_delegations_source"
          CHECK ("sourceScope" IN ('all', 'agent_approval', 'employee_grant_request')),
        CONSTRAINT "chk_approval_delegations_window"
          CHECK ("endsAt" > "startsAt"),
        CONSTRAINT "chk_approval_delegations_distinct_users"
          CHECK ("delegatorUserId" <> "delegateUserId")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_approval_delegations_delegate_window"
        ON "approval_delegations" ("delegateUserId", "startsAt", "endsAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_approval_delegations_delegator"
        ON "approval_delegations" ("delegatorUserId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_approval_delegations_delegator"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_approval_delegations_delegate_window"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "approval_delegations"`);
  }
}
