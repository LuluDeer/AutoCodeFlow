import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W40-6 / X-23：`agent_steps` 补两列 —— **步骤成本** 与 **提示版本**。
 *
 * ## 为什么要有这两列
 *
 * 此前步骤上只有 `tokensIn` / `tokensOut` / `latencyMs` / `provider` / `model`：
 * 想知道「这一步花了多少钱」只能事后拿 token 数乘**今天的**单价反算。而
 * `model_prices` 的单价可改（调价、换模型），于是反算出来的是一条**看起来精确的
 * 错曲线**：改 prompt 之后质量掉了，成本却一起跳变，两个变化无法区分。
 * 同理，「这次用的是哪一版 system prompt」此前**根本没有落库**——
 * `agent-prompt-registry.ts` 只按会话 kind 分派文本、不带版本，读面无法把
 * 「改 prompt」这一动作切到时间轴上。
 *
 * ## 列形状（单位/类型跟随仓内既有微美元口径）
 *
 * `"costMicroUsd" bigint NULL` —— 与 `llm_gateway_call_logs."costMicroUsd"`
 * （迁移 1790000000324）**逐字同类型同单位**：微美元整数、1 USD = 1_000_000，
 * entity 侧复用同一个 `microUsdTransformer`。
 * 复核记录：`employee_cost_event` **没有**微美元列——它记的是 `amount_ru`
 * `numeric(18,4)`（RU 记账单位），跟本列不是同一量纲，不能照抄；仓内微美元
 * 的既有事实源是 `model_prices.*MicroUsdPer1k` 与上面那张调用台账，二者都是
 * `bigint`。用 `int` 会在长会话累计上量后溢出（2^31 µ$ ≈ 2147 USD），
 * 单步虽小，但这一列迟早要被 `SUM()` 汇总。
 *
 * `"promptVersion" varchar(64) NULL` —— 与 `llm_gateway_call_logs."pricingVersion"`
 * 同宽度（64）。值域见 `agent-step-meta.ts`：NULL = 未记录（存量行），
 * `unversioned` = 记了但当次拿不到版本标识，其余为未来接入的版本串。
 *
 * ## 存量行保持 NULL，**不回填**
 *
 * 回填只能用今天的单价重算历史 ⇒ 正是上面说的「精确的错数」。而且历史步骤的
 * system prompt 版本**已经不可知**（当时的注册表内容没有快照），任何回填值都是
 * 编造。读面对 NULL 显示「未记录」，这就是最诚实的答案。
 *
 * 两列都**没有 DEFAULT**：`DEFAULT 0` 会让「没算过」与「算了等于 0」同形，
 * 而那正是本轮要消灭的歧义。
 *
 * ## down 是刻意的 fail-closed
 *
 * 与迁移 1790000000371 同口径：库里若已有非 NULL 行，down **拒绝**执行——把
 * 成本/版本列丢掉等于永久抹掉「这一步当时花了多少、用的哪版提示」，比回滚失败
 * 危险得多。要回滚请先人工导出这些行（或明确放弃），再重跑。
 * 幂等：两列都用 `ADD COLUMN IF NOT EXISTS`；down 先查列是否存在，已回滚过就
 * 直接 no-op。
 */

const COST_COLUMN = '"costMicroUsd"';
const PROMPT_VERSION_COLUMN = '"promptVersion"';

/** 两列的「是否有数据」判据（down 的 fail-closed 闸门）。 */
const HAS_DATA_SQL =
  'SELECT COUNT(*)::int AS "n" FROM "agent_steps" ' +
  `WHERE ${COST_COLUMN} IS NOT NULL OR ${PROMPT_VERSION_COLUMN} IS NOT NULL`;

export class AddAgentStepCostAndPromptVersion1790000000373 implements MigrationInterface {
  name = "AddAgentStepCostAndPromptVersion1790000000373";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "agent_steps" ADD COLUMN IF NOT EXISTS ${COST_COLUMN} bigint NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_steps" ADD COLUMN IF NOT EXISTS ${PROMPT_VERSION_COLUMN} varchar(64) NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const columns = (await queryRunner.query(
      'SELECT "column_name" FROM "information_schema"."columns" ' +
        'WHERE "table_schema" = current_schema() AND "table_name" = \'agent_steps\' ' +
        `AND "column_name" IN ('costMicroUsd','promptVersion')`,
    )) as Array<{ column_name?: string }> | undefined;
    // 已经回滚过（或从未 up）：两列都不在 ⇒ no-op，不重复报错。
    if (!Array.isArray(columns) || columns.length === 0) return;

    const rows = (await queryRunner.query(HAS_DATA_SQL)) as
      Array<{ n?: number | string }> | undefined;
    const withData = Number(rows?.[0]?.n ?? 0);
    if (Number.isFinite(withData) && withData > 0) {
      // 不静默丢数据：这两列是「当时花了多少 / 用的哪版提示」的唯一记录。
      throw new Error(
        "不可逆：agent_steps 的 costMicroUsd / promptVersion 两列仍有行携带成本与提示版本事实，" +
          `实测 ${withData} 行。先人工导出这些行（或明确放弃回滚）再重跑 down —— ` +
          "否则「这一步到底花了多少」将永久不可回答。",
      );
    }

    await queryRunner.query(
      `ALTER TABLE "agent_steps" DROP COLUMN IF EXISTS ${PROMPT_VERSION_COLUMN}`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_steps" DROP COLUMN IF EXISTS ${COST_COLUMN}`,
    );
  }
}
