import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W5-1：网关模型能力元数据 / 会话粘性路由 / Key 并发上限扩展。
 *
 * ## 本次 DDL
 *
 * - `llm_gateway_key_policies` 增列 `maxConcurrentRequests`：单 Key 在途并发
 *   调用上限；NULL / ≤0 = 不限并发。并发计数复用既有
 *   `llm_gateway_rate_buckets` 计数桶（`windowKey='concurrency'`，条件 UPDATE
 *   原子认领 / 释放），不另建并发表。
 *
 * ## 不落 DDL 的部分
 *
 * - 模型能力元数据（上下文窗口 / 视觉支持）与会话粘性绑定关系落
 *   `system_configs` JSONB（与别名映射同口径），不建新表；
 * - Key 有效期复用 `api_keys.expiresAt`，凭据闸由 `ApiKeysService.authenticate`
 *   判定，本切片不新增第二份有效期列。
 *
 * up / down 全部 `IF [NOT] EXISTS`；down 逆序独立字面量 DROP COLUMN。
 */
export class ExtendLlmGatewayRoutingAndKeys1790000000290 implements MigrationInterface {
  name = "ExtendLlmGatewayRoutingAndKeys1790000000290";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "llm_gateway_key_policies"
         ADD COLUMN IF NOT EXISTS "maxConcurrentRequests" int NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "llm_gateway_key_policies"
         DROP COLUMN IF EXISTS "maxConcurrentRequests"`,
    );
  }
}
