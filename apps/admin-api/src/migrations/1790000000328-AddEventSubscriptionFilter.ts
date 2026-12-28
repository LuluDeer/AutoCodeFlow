import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W16-5：出站事件订阅过滤 DSL 列 `event_subscriptions.filter`（jsonb NULL）。
 *
 * 形状 `{ all: [{ field, op, values? }] }`：clause 间 AND、clause 内 values OR。
 * 白名单、上限与求值语义由 event-subscription.util.ts 的纯函数统一持有；
 * 存量行该列为 NULL，按旧逻辑仅匹配 eventTypes（向后兼容）。
 * 列口径：camelCase 直落 PG（实体属性名 = 库列名）；本列不建索引。
 * 幂等：up/down 均带 IF [NOT] EXISTS。
 */
export class AddEventSubscriptionFilter1790000000328 implements MigrationInterface {
  name = "AddEventSubscriptionFilter1790000000328";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "event_subscriptions" ADD COLUMN IF NOT EXISTS "filter" jsonb NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "event_subscriptions" DROP COLUMN IF EXISTS "filter"`,
    );
  }
}
