import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W59-A2：`agent_approvals` 补「审批人批准时行内改参」的生效参数列
 * `modifiedArgs`（jsonb，nullable）。
 *
 * ## 为什么需要
 *
 * 「审批人可在批准时改参」必须让改参**真正作用到后续执行**：执行侧重放时按
 * **原始**参数派生 `approvalKey` 找到这张已批准单（一张单只放行一次的账不破），
 * 然后以这里保存的生效参数跑完 `AgentBoundaryService` / `ToolPolicyGate` 等全部
 * 闸门并实际调用。没有这一列时，审批中心只能做校验与审计、无法把改参交给执行体
 * ——那就是「UI 上改了、实际没改」的假承诺。
 *
 * ## 语义
 *
 * NULL = 未改参（存量行与未改参新行唯一取值，读取方按原始入参处理）；
 * 非 NULL = 批准时显式改写的生效参数。`approvalKey` / `argsDigest` 仍按申请时
 * 原始参数派生——它们回答的是「批的是哪一次调用」，不是「最终用了什么参数」；
 * 后者由本列 + 审计详情里的 before/after 脱敏摘要回答。
 *
 * ## 为什么 metadata-only
 *
 * 加可空 jsonb 列在 PG 只改系统目录（不重写表、不长时间持 ACCESS EXCLUSIVE），
 * 不需要 CONCURRENTLY / 分批 / 回填脚本。down 对称删列，up/down 均幂等。
 */
export class AddAgentApprovalModifiedArgs1790000000454 implements MigrationInterface {
  name = "AddAgentApprovalModifiedArgs1790000000454";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "agent_approvals" ADD COLUMN IF NOT EXISTS "modifiedArgs" jsonb NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "agent_approvals" DROP COLUMN IF EXISTS "modifiedArgs"`,
    );
  }
}
