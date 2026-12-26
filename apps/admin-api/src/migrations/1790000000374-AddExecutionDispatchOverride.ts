import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W40-8（r76 X-8）：执行行加 **「本次改派」覆写** `dispatch_override`（jsonb NULL）。
 *
 * ## 缺口是什么
 *
 * `tasks.executorId` 是**持久 pin**：dispatch 命中它就把候选池收窄为 1 台，那台
 * 离线时抛 `PINNED_EXECUTOR_OFFLINE` ⇒ 执行失败。而执行侧只有 analyze / kill，
 * 没有任何「只把**这一次**执行换台」的入口。运维唯一的办法是改任务 pin——而 pin
 * 是持久的：为了救一次执行而改绑，等于把后面**所有**调度永久改派。
 *
 * 本列把「这一次派给谁」与「任务平时派给谁」分开记录：`task_executions` 一行的
 * 覆写只对这一行生效，任务表**一个字都不动**。
 *
 * ## 形状（jsonb 而非多列）
 *
 *   { "kind": "retry", "targetExecutorId": "<uuid>", "originalExecutorId": "<uuid>|null",
 *     "operator": { "userId": 7, "username": "alice" }, "requestedAt": "2026-12-26T…Z" }
 *
 * 为什么不是 `targetExecutorId` + `operator` + `requestedAt` 三列：这是一条**审计
 * 事实**（谁、何时、从哪改到哪），不是需要 JOIN / 过滤 / 建约束的业务维度；三列会
 * 把「一次改派」的原子性拆开（半截写入 = 记不清谁改的），jsonb 一次写入即完整。
 * 与既有 `trigger_context`（ADR-048）同款取舍。
 *
 * ## 为什么不声明成实体列（**刻意的**，别当漏写补上）
 *
 * 本仓有一条机械不变量：`task_executions` 的**每一个**实体列都必须在执行读 DTO
 * （`TaskExecutionResponseDto` / `ExecutionListItemDto`）上有声明——见
 * `__tests__/execution-executor-id.dto.spec.ts` 的「实体列 ⊆ 执行读 DTO」。
 * 把本列声明进实体 ⇒ 它立刻进入**公开执行响应契约** ⇒ 必须重导 `openapi.json`、
 * 重生成 `api-types.ts`，并为 description 补 `openapi-en-map.json` 的英文映射。
 * 而 `dispatch_override` 是**内部调度事实**：读面（执行详情 / 列表 / CSV / 报告）
 * 都不消费它，控制台也不需要渲染它——把 `operator.username` 之类塞进公开契约，
 * 只是把一个内部实现细节永久冻结成对外 API。
 *
 * 同一取舍的既有先例见 `version` 列的注记（S3-C5 的收尾协调记录因此独立成表
 * `execution_finalizations`）。本列更轻：只有读写各一处，故**留列在表、不进实体**，
 * 读写统一走 `modules/task/execution-dispatch-override.ts`（那里是形状的唯一事实
 * 源）。⇒ 本列是「库里有、实体里没有」的一列，改动前先读那段。
 *
 * ## 可空、无默认值、不回填
 *
 * `NULL` = 该行**没有**改派覆写（首次触发、广播扇出、迁移前的全部存量行）。
 * 存量行不回填：迁移前不存在「本次改派」这个动作，任何回填都只能编。
 * 读侧对 NULL 的行为 = 「按任务当前 pin 派发」，与引入本列前**逐字节一致**。
 *
 * 不建索引：消费面是「按主键取一行」（派发前 claim 之后已持有该行），主键即索引。
 *
 * ## down 是刻意的 fail-closed（与迁移 1790000000366 / 1790000000371 同口径）
 *
 * 覆写是一条**审计事实**：谁把哪次执行改到了哪台机器。`DROP COLUMN` 会把它整列
 * 静默抹掉，且无法从别处还原（派发决策日志里没有 operator）。故 down 先加一条
 * `CHECK ("dispatch_override" IS NULL)`——PG 在 `ADD CONSTRAINT` 时**校验存量行**，
 * 库里仍有覆写就以 23514 失败：要回滚请先把这些行导出 / 清空（人工处置），而不是
 * 让迁移替你把证据删掉。无覆写行时 down 与 up 一样可重复执行。
 *
 * 幂等：`ADD COLUMN IF NOT EXISTS` / `DROP ... IF EXISTS`；CHECK 先 `DROP` 再 `ADD`
 * （PG 没有 `ALTER CONSTRAINT ... ADD`，与 371 同款）。
 */
export class AddExecutionDispatchOverride1790000000374 implements MigrationInterface {
  name = "AddExecutionDispatchOverride1790000000374";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "task_executions" ADD COLUMN IF NOT EXISTS "dispatch_override" jsonb NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 声明式 fail-closed：ADD CONSTRAINT 会校验存量行，仍有覆写 ⇒ 23514 失败。
    await queryRunner.query(
      `ALTER TABLE "task_executions" DROP CONSTRAINT IF EXISTS "chk_task_executions_dispatch_override_empty"`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_executions" ADD CONSTRAINT "chk_task_executions_dispatch_override_empty" CHECK ("dispatch_override" IS NULL)`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_executions" DROP COLUMN IF EXISTS "dispatch_override"`,
    );
  }
}
