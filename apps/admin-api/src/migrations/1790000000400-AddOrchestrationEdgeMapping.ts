import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 46 Slice 4 (MA-F2): 多数字员工编排图上下游交接映射与图输入 Schema 列。
 *
 * 与 `1790000000243-CreateOrchestrationGraph.ts` 保持 100% snake_case 物理列风格：
 * - `orchestration_edge.input_mapping`：可空 jsonb（默认 `'{}'::jsonb`），声明上游
 *   `result` 字段到下游 `input_snapshot` 的结构化路径映射。
 * - `orchestration_graph.input_schema`：可空 jsonb（默认 `'{}'::jsonb`），声明整张
 *   编排图的入参契约（用于干跑校验与 GitOps 导出）。
 *
 * up/down 全部使用 IF [NOT] EXISTS，可重复幂等执行；down 逆序对称删列。
 */
export class AddOrchestrationEdgeMapping1790000000400 implements MigrationInterface {
  name = "AddOrchestrationEdgeMapping1790000000400";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "orchestration_edge" ADD COLUMN IF NOT EXISTS "input_mapping" jsonb NULL DEFAULT '{}'::jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "orchestration_graph" ADD COLUMN IF NOT EXISTS "input_schema" jsonb NULL DEFAULT '{}'::jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "orchestration_graph" DROP COLUMN IF EXISTS "input_schema"`,
    );
    await queryRunner.query(
      `ALTER TABLE "orchestration_edge" DROP COLUMN IF EXISTS "input_mapping"`,
    );
  }
}
