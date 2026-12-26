import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 升级链（批准委派来源）：`approval_delegations.sourceScope` 追加
 * `employee_decision`——员工裁决请示超时后，主管代办的委托来源要与
 * `agent_approval` / `employee_grant_request` 并列成为可委派的一类。
 *
 * 原约束（迁移 1790000000295 的 `chk_approval_delegations_source`）值域为
 * `all | agent_approval | employee_grant_request`。PG 没有
 * `ALTER CONSTRAINT ... ADD VALUE`，CHECK 只能整条替换，所以：先
 * `DROP CONSTRAINT IF EXISTS`，再以**同名**重建（应用层
 * `APPROVAL_DELEGATION_SOURCES` 与这里的名字必须保持一致，否则报错信息里
 * 的约束名与代码里的常量对不上，排查会绕远）。
 *
 * ## 为什么 down 不重写数据行
 *
 * down 把值域收窄回三值。如果库里还有 `sourceScope='employee_decision'` 的行，
 * 重建旧 CHECK 会以 23514 失败——这是**刻意的 fail-closed**：把这类行改写为
 * `all` 等于悄悄把「只代办员工裁决」扩权成「代办全部审批来源」，比回滚失败
 * 危险得多。要回滚请先人工处置这些行（改成 `agent_approval` 或删除）。
 * 无这类行时 down 与 up 一样可重复执行。
 *
 * 幂等：up `DROP ... IF EXISTS` + `ADD`（重建前必然先删，故可重复）。
 */

/** 旧值域（与迁移 1790000000295 逐字一致）。 */
const LEGACY_SOURCE_CHECK = `CHECK ("sourceScope" IN ('all', 'agent_approval', 'employee_grant_request'))`;

/** 新值域（与 `APPROVAL_DELEGATION_SOURCES` 逐字一致）。 */
const SOURCE_CHECK = `CHECK ("sourceScope" IN ('all', 'agent_approval', 'employee_grant_request', 'employee_decision'))`;

export class AddEmployeeDecisionApprovalDelegationSource1790000000366 implements MigrationInterface {
  name = "AddEmployeeDecisionApprovalDelegationSource1790000000366";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "approval_delegations" DROP CONSTRAINT IF EXISTS "chk_approval_delegations_source"`,
    );
    await queryRunner.query(
      `ALTER TABLE "approval_delegations" ADD CONSTRAINT "chk_approval_delegations_source" ` +
        SOURCE_CHECK,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "approval_delegations" DROP CONSTRAINT IF EXISTS "chk_approval_delegations_source"`,
    );
    await queryRunner.query(
      `ALTER TABLE "approval_delegations" ADD CONSTRAINT "chk_approval_delegations_source" ` +
        LEGACY_SOURCE_CHECK,
    );
  }
}
