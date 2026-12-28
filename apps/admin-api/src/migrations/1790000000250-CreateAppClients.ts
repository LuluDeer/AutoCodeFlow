import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 接入客户端注册表（P0-1 / `docs/plan/r38/gap-app-authorization.md` §4.1 P0-1；
 * 迁移时间戳 250 见 `docs/PLAN-CLAIMS.md` 迁移时间戳分配表）。
 *
 * ## 事实源
 *
 * 一张新表 `app_clients`：第三方**接入方**的注册实体（client_id + secret 哈希 +
 * 精确回调白名单 + 状态机）。**刻意不叫** `applications`——那已是被部署的业务
 * 应用（§4.3 P2-3 术语收口：新增实体一律 `app_client`）。
 *
 * ## 列与约束的取舍
 *
 * - `secretHash varchar(64)`：sha256 hex，复用 `api-keys/api-key.util.hashApiKey`；
 *   **没有**明文列——明文只在创建响应里出现一次。
 * - `redirectUris text[]`：精确白名单。用数组而不是逗号串，是因为 URL 里可以
 *   合法地出现逗号（查询串），`simple-array` 会把它切碎。
 * - `uq_app_clients_name` / `uq_app_clients_clientId`：两个"名字"都必须全局限唯一
 *   （name 给人看、client_id 给机器查），唯一性交给 DB，不靠 service 的先查后写。
 * - `chk_app_clients_status`：值域封闭在 `active|revoked`（varchar + CHECK，
 *   不用 PG enum——同 `employee` 系列，避免 enum 漂移需要 DDL 才能改值域）。
 * - `chk_app_clients_revoked_pair`：`status='revoked'` 与 `revokedAt IS NOT NULL`
 *   **必须同时成立**。这一条是"撤销是终态且可被机器验证"的库级闸：既挡住
 *   「撤销了但没写时刻」，也挡住「写了时刻但状态还是 active」的半吊子写。
 * - `ownerUserId` → `users(id) ON DELETE CASCADE`：接入方没有归属人就是无人认领的
 *   对外身份，属主被删除时应随之消失（`createdBy` 只做留痕，故可空且无外键）。
 *
 * ## 明确不在本表里的列
 *
 * - `scopes`：scope 词表属 P0-2，本切片不做（加了就是死列）。
 * - `rotatedAt`：本切片没有轮换端点（§4.1 的 rotate 属后续切片），不留空转列。
 * - `lastUsedAt`：没有令牌端点，无从更新。
 *
 * ## 零回填
 *
 * 新表，无存量行。up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序
 * 先拆索引再拆表。
 */
export class CreateAppClients1790000000250 implements MigrationInterface {
  name = "CreateAppClients1790000000250";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "app_clients" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(100) NOT NULL,
        "clientId" varchar(64) NOT NULL,
        "secretHash" varchar(64) NOT NULL,
        "secretPrefix" varchar(16) NOT NULL,
        "redirectUris" text[] NOT NULL DEFAULT '{}',
        "ownerUserId" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "status" varchar(16) NOT NULL DEFAULT 'active',
        "createdBy" integer NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "revokedAt" timestamptz NULL,
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_app_clients_name" UNIQUE ("name"),
        CONSTRAINT "uq_app_clients_clientId" UNIQUE ("clientId"),
        CONSTRAINT "chk_app_clients_status" CHECK ("status" IN ('active','revoked')),
        CONSTRAINT "chk_app_clients_revoked_pair" CHECK (
          ("status" = 'revoked') = ("revokedAt" IS NOT NULL)
        )
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_app_clients_status"
        ON "app_clients" ("status")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_app_clients_owner"
        ON "app_clients" ("ownerUserId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_app_clients_owner"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_app_clients_status"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "app_clients"`);
  }
}
