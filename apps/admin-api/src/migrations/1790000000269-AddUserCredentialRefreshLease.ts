import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W3-1：用户凭据 OAuth 自动刷新闭环——刷新租约与失败留痕列（`user_credentials` 域内）。
 * 时间戳 269 见 `docs/PLAN-CLAIMS.md` 分配表（仅 W3-1 落盘此号文件）。
 *
 * ## 为什么租约落在凭据行上，而不是独立锁表
 *
 * 自动刷新的并发去重只需要「一行一把锁」：同一凭据的多并发调用只触发一次远端
 * refresh。租约列 + 既有 `version` 乐观锁即可在单实例（进程内 in-flight Promise
 * 去重）与多实例（DB 行租约）两条路径上收口，不必再建一张租约表。
 *
 * ## 列口径（camelCase 直落 PG，与实体属性名逐字一致）
 *
 * - `refreshLeaseUntil`：当前持有刷新租约的截止时刻。NULL = 无人持有；持有者崩溃
 *   后租约到期即自动释放，不被死锁永久卡住。
 * - `refreshAttemptedAt`：最近一次刷新尝试时刻（成功 / 失败都记，用于排障与退避）。
 * - `refreshLastError`：最近失败原因（写库前脱敏 + 截断 200 字；**绝不**落令牌片段）。
 *
 * 既有 `refreshState`（none/ok/failed）仍是终态语义位：`failed` 不降级用旧令牌；
 * 本批三列只是租约与留痕，不改变值域。
 *
 * ## 幂等与回滚
 *
 * up：`ADD COLUMN IF NOT EXISTS`；down 逆序 DROP COLUMN，全部字面量语句，可重复执行。
 */
export class AddUserCredentialRefreshLease1790000000269 implements MigrationInterface {
  name = "AddUserCredentialRefreshLease1790000000269";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user_credentials" ADD COLUMN IF NOT EXISTS "refreshLeaseUntil" timestamptz NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_credentials" ADD COLUMN IF NOT EXISTS "refreshAttemptedAt" timestamptz NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_credentials" ADD COLUMN IF NOT EXISTS "refreshLastError" varchar(200) NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user_credentials" DROP COLUMN IF EXISTS "refreshLastError"`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_credentials" DROP COLUMN IF EXISTS "refreshAttemptedAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_credentials" DROP COLUMN IF EXISTS "refreshLeaseUntil"`,
    );
  }
}
