import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W40-1（r76 X-22）：工具调用**状态迁移**台账（append-only）。
 *
 * ## 缺陷
 * `agent_tool_calls.status` 是就地更新（`in_flight` → `ok`/`error`/`timeout`），
 * 一行只留最后一个快照 ⇒ 「这次调用是先超时后报错，还是一上手就报错」在数据面
 * 无法区分，排障只能按当前值推，得出的**根因是错的**。会话级 `agent_events`
 * 有 `tool_call_status_changed` 序列，但那是旁路取证流（写失败只 warn、可被保留
 * 期清掉），且不记 `from`。本表按「一次调用一条序列」记录每次迁移。
 *
 * ## 列与约束（为什么这样定）
 * · `tool_call_id`：指向 `agent_tool_calls.id`（**不是**模型给的 `toolCallId`——
 *   后者只在会话内唯一且可空）；FK **ON DELETE CASCADE**。
 * · `seq`：本次调用内从 1 起的单调序号，唯一索引 `(tool_call_id, seq)` 是
 *   「同一次调用内不许有两个同号迁移」的硬闸。写入侧用单条
 *   `INSERT ... SELECT COALESCE(MAX(seq),0)+1` 分配，撞 23505 后重算重试
 *   （与 `agent_events` 同款），**不允许**先读 MAX 再 INSERT。
 * · `from_status` 可空：首次插入没有前驱；无条件更新/按审批键收敛时写入侧拿不到
 *   上一状态。回读补齐会引入读-写窗口，把推断固化成事实 ⇒ 宁 NULL 不猜。
 * · `occurred_at` 与 `created_at` 分开：前者是**状态迁移发生**的时刻（与
 *   `agent_tool_calls.stateChangedAt` 同源），后者是本行插入时刻；两者之差就是
 *   写入延迟，合并成一列会让这个差值永久不可见。
 * · `detail` 可空 jsonb：写入来源、工具名/分级、有无结果或错误文案等**小**上下文。
 *   不存结果正文，正文在 `agent_tool_calls.resultJson` 与会话级事件体上各有一份。
 *
 * ## 为什么 CASCADE 就是保留期
 * 本表是**派生**台账：台账行被保留期删除后，「这次调用的历史」没有归属对象。
 * `agent-session-retention.service.ts` 按 tier + `createdAt` 删 `agent_tool_calls`
 * （read 30 天 / write+dangerous 180 天）⇒ 事件行随之消失，不需要第二条 cron，
 * 也不会出现「一张永不清理的新表」（`agent_events` 必须自带 cleanup 的原因正是
 * 会话行永不删除）。
 *
 * ## 为什么不做 CONCURRENTLY / 分批
 * 全新表 + 与表同时诞生的索引，锁只落在这张空表上；没有 `ALTER TABLE` 既有行、
 * 没有回填。全部 `IF NOT EXISTS`，重复执行与 revert 重放无副作用。
 *
 * ## 回滚的代价
 * down 删表 = 丢掉全部**已发生**的迁移历史（不可恢复）；`agent_tool_calls` 本体、
 * 会话、steps、`agent_events` 全不受影响 ⇒ 主流程零变化，只是「这条迁移从哪来」
 * 重新变成不可回答。
 */
export class AddAgentToolCallEvents1790000000372 implements MigrationInterface {
  name = "AddAgentToolCallEvents1790000000372";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_tool_call_events" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "tool_call_id" uuid NOT NULL,
        "seq" integer NOT NULL,
        "from_status" varchar(24) NULL,
        "to_status" varchar(24) NOT NULL,
        "occurred_at" timestamptz NOT NULL,
        "detail" jsonb NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_agent_tool_call_events" PRIMARY KEY ("id"),
        -- CASCADE 既是安全网也是唯一清理路径（台账行按 tier 保留期删除）。
        CONSTRAINT "fk_agent_tool_call_events_tool_call_id" FOREIGN KEY ("tool_call_id")
          REFERENCES "agent_tool_calls"("id") ON DELETE CASCADE
      )
    `);
    // 「同一次调用内不许有两个同号迁移」的硬闸；并发撞车由写入侧按 23505 重算重试。
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_tool_call_events_tool_call_id_seq"
      ON "agent_tool_call_events" ("tool_call_id", "seq")
    `);
    // 时间线读面永远是「按一次调用查」⇒ 上面那条唯一索引的最左前缀已经覆盖，
    // 不再另建单列索引；这里只给「按时间窗翻已发生的迁移」留一条（排障/对账用）。
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_tool_call_events_occurred_at"
      ON "agent_tool_call_events" ("occurred_at")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 显式拆索引（PG 会随表级联删除，但写出来让意图与 up 一一对应）。
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_tool_call_events_occurred_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_agent_tool_call_events_tool_call_id_seq"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_tool_call_events"`);
  }
}
