import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 成本事件归因下沉到编排节点（W39-6）。
 *
 * `employee_cost_event."scope"` 的 CHECK（迁移 1790000000242 的
 * `chk_employee_cost_event_scope`）此前只允许 `work_item | run`——那是「按**预算分配
 * 层级**记账」的口径。节点结算（`orchestration_node_run` 的 settle）虽然走的是 run 层
 * 分配，但钱真正归属的是**那个节点**；scope 停在分配层级后，成本永远到不了编排节点，
 * 只能按工作项归集。本迁移把值域扩到四值：
 *
 *   work_item | run | node_run | assigned_employee
 *
 * `node_run` 的 `scope_id` 是 `orchestration_node_run.id`；`assigned_employee` 的
 * `scope_id` 是该节点承接的员工 id（`node_run."assigned_employee_id"`）。
 * `work_item_id` 仍是冗余归集列，语义不变（不建外键，删分配/节点不拖垮审计事实）。
 *
 * ## 为什么同时要动列宽
 *
 * `"scope"` 是 `varchar(16)`，而 `assigned_employee` 是 **17** 个字符——只改 CHECK
 * 会在写入时以 22001 失败，约束与列宽必须一起改。这里放宽到 `varchar(32)`：真正的
 * 值域闸门是 CHECK，列宽只负责装得下，不给任何额外取值空间。
 *
 * ## down 是刻意的 fail-closed（与迁移 1790000000366 同口径）
 *
 * down 把值域收窄回 `work_item | run`。库里若已有 `node_run` / `assigned_employee`
 * 行，重建旧 CHECK 会以 23514 失败——这是**有意**的：把归因行改写成 `run` 等于悄悄
 * 抹掉「这笔钱属于哪个节点」的事实，比回滚失败危险得多。要回滚请先人工处置这些行。
 * 同一理由，列宽收窄排在 CHECK 之后：新值域的行必须先清掉，收窄才可能成功。
 *
 * 幂等：CHECK 一律 `DROP CONSTRAINT IF EXISTS` 再 `ADD`（PG 没有
 * `ALTER CONSTRAINT ... ADD VALUE`）；列宽改写在 PG 里重复执行是 no-op。
 */

/** 迁移 1790000000242 的旧值域（逐字一致）。 */
const LEGACY_SCOPE_CHECK = `CHECK ("scope" IN ('work_item','run'))`;

/** 新值域：+ 编排节点 / 承接员工两层。 */
const SCOPE_CHECK = `CHECK ("scope" IN ('work_item','run','node_run','assigned_employee'))`;

export class ExtendEmployeeCostEventScope1790000000371 implements MigrationInterface {
  name = "ExtendEmployeeCostEventScope1790000000371";

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 列宽先放宽：'assigned_employee' = 17 字符，varchar(16) 装不下。
    await queryRunner.query(
      `ALTER TABLE "employee_cost_event" ALTER COLUMN "scope" TYPE varchar(32)`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_cost_event" DROP CONSTRAINT IF EXISTS "chk_employee_cost_event_scope"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_cost_event" ADD CONSTRAINT "chk_employee_cost_event_scope" ` +
        SCOPE_CHECK,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "employee_cost_event" DROP CONSTRAINT IF EXISTS "chk_employee_cost_event_scope"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_cost_event" ADD CONSTRAINT "chk_employee_cost_event_scope" ` +
        LEGACY_SCOPE_CHECK,
    );
    // 走到这里说明新值域的行已被人工处置，收窄才可能成功。
    await queryRunner.query(
      `ALTER TABLE "employee_cost_event" ALTER COLUMN "scope" TYPE varchar(16)`,
    );
  }
}
