import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * correctness-security #3 **根治**：给广播执行行落「扇出目标集合」。
 *
 * ## 缺陷（本列要消灭的误判）
 *
 * `ExecutorService.dispatchBroadcast` 全程不写 `executorId` / `executorAddress`
 * （一个执行行的占用标记只能落一个地址，扇出目标没有落点），于是
 * `collectRunningLiveness` 在「两者皆空 → `continue`」处直接跳过该行——机队
 * 明明还在心跳里上报 `runningExecutionIds` 含该 executionId，sweep 也判不出
 * 「还活着」，超过 stale 阈值即置 `TIMEOUT` / `FAILED(stale_recovered)`；随后
 * `notifyExecutorKill` 因地址为空直接 return（**零 kill**），
 * `scheduleRetryAfterRecovery` 再广播一次 ⇒ **真双跑**。同根因的第二个后果：
 * 广播行 `executorAddress` 恒空 ⇒ 产物上传鉴权走 `executor_address_unbound`
 * 恒 403 ⇒ 广播任务永远无法上传产物。
 *
 * 上一轮只做了**止血**（`scheduler.service.ts` 的 `broadcastRowExclusion()`：
 * 广播行在没有执行器身份之前不参与 stale 自动恢复）。本列是把身份真正落到
 * 行上，让止血收窄为「只有**没有目标集合**的存量广播行才被排除」，新派发的
 * 广播行按目标集合参与活性探测 / 恢复 / 产物鉴权。
 *
 * ## 形状（为什么是 jsonb、为什么可空、为什么不回填）
 *
 * `JSONB NULL`，值是**执行器 id 的字符串数组**（`executors.id`，稳定主键）：
 *   - 为什么不是地址数组：ADR-017 阶段 3 之后 pull 模式**允许多行同址**
 *     （`uq_executors_address` 已收窄为 partial），地址不再是唯一键；用它做
 *     集合成员会张冠李戴。地址只作为「去重键说明」留在消费侧的注释里——
 *     去重键必须是 `executors.id`。
 *   - 为什么不是 `uuid[]`：本仓库既有 jsonb 用法（`result` / `params` /
 *     `artifacts`）一致；`uuid[]` 在 TypeORM 侧要额外处理驱动映射，收益为零。
 *   - 为什么可空 + **零回填**：存量广播行没有目标集合这一**事实**，编一个出来
 *     就是假装知道。`NULL` 语义 = 「未知 / 非广播目标」——消费侧一律按
 *     「没有目标集合」处理，行为与本迁移之前**逐字节一致**（广播行仍走
 *     收窄后的旧止血路径，即不参与 stale 自动恢复）。
 *
 * ## 不建索引（与 1790000000098 同一条论证）
 *
 * 访问形态只有「按主键读单行」：sweep 的候选集自带主键、产物鉴权按 execId
 * 读行。没有「按目标集合查执行」的需求，故不加 GIN/BTREE —— 那会给这条
 * 高频写面（每次派发一次写）凭空增加维护成本。
 *
 * ## 不加 CONCURRENTLY / 不改 `transaction`
 *
 * `ADD COLUMN`（可空、无 DEFAULT 表达式求值需求）在 PG 11+ 是 catalog-only 的
 * 元数据操作，不重写表；`transaction = false` 只对 `CREATE INDEX CONCURRENTLY`
 * 一类不能在事务里跑的语句才是必需的。故按仓内既有普通迁移写法（见
 * 1790000000108 AddExecutionModeSnapshot）走默认事务模式。
 *
 * 幂等：`IF NOT EXISTS`，重复执行与 revert 重放均无副作用。
 */
export class AddBroadcastTargetIds1790000000202 implements MigrationInterface {
  name = "AddBroadcastTargetIds1790000000202";

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 单条 ALTER TABLE 单列：迁移对称性守卫按「每条 ALTER TABLE 一个
    // ADD/DROP COLUMN」抽取（逗号续写的多列形态会漏判后一列，down 同理）。
    await queryRunner.query(`
      ALTER TABLE "task_executions"
      ADD COLUMN IF NOT EXISTS "broadcastTargetIds" JSONB NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "task_executions"
      DROP COLUMN IF EXISTS "broadcastTargetIds"
    `);
  }
}
