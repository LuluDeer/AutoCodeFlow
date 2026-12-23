import { MigrationInterface, QueryRunner } from "typeorm";
// 回填必须与运行时同一个 canonical 口径，故**直接复用**服务的纯函数，而不是在 SQL 里
// 重写一份 jsonb 规范化（PG 的 jsonb 文本序与 stableStringify 的字节序不同，另写一份
// 一定对不上，等于给同一份清单造出第二个指纹）。迁移内引 app 纯模块有先例：
// 1790000000054 引 executor-fingerprint.util、1789900000002 引 log-partition.util。
import { capabilityContentHash } from "../modules/capability/capability-content-hash";

/**
 * R38 / P0-3：`capabilities` 增内容指纹列 `contentHash` 并回填存量。
 *
 * ## 指纹是什么
 *
 * `sha256(stableStringify({ manifest, scope, source }))`，64 位小写 hex，恰落
 * varchar(64)。canonical 序列化复用 SOP 的 stableStringify（键递归排序），与任务模板
 * 清单的 `templateManifestContentHash` 及 `scripts/check-template-manifest.mjs` 同源
 * ——**全仓只有这一种规范化**，否则"可对账"没有意义。
 *
 * ## 为什么先 ADD COLUMN 再逐行回填（而不是 SQL 里一条 UPDATE 算完）
 *
 * 指纹 = sha256(规范化 JSON)，规范化是**代码口径**：PG 侧没有 stableStringify，而
 * `jsonb::text` 的键序规则（按键长度后字节序）与它不同。在 SQL 里"近似"算一遍会
 * 得到一堆看起来像指纹、实则与运行时对不上的值——那是比没有指纹更坏的失败模式
 * （它会让人以为已经校验过了）。所以回填走 TypeScript 的同一个纯函数。
 *
 * ## 为什么列保持 NULLABLE（与盘点文档的 NOT NULL 不同）
 *
 * 文档建议"回填后改 NOT NULL"。本仓现状不允许：`INSERT INTO "capabilities"` 的
 * 裸 SQL 种子广泛存在于 e2e / real-pg 用例（十余处，均不在本切片的写域内），
 * 加 NOT NULL 会让它们整片转红，而"给一个默认指纹"等于伪造数据。
 * 因此：写入路径（service 的 create/update）**强制派生**，读路径用 `contentHashOf`
 * 对 NULL 行按同一纯函数现算兜底——契约上"每条能力都有指纹"仍然成立，DB 只是
 * 不拿 NOT NULL 去惩罚不属于本切片的裸 SQL 写入。等那些种子统一走 service 后再收紧。
 *
 * ## 幂等与回滚
 *
 * up：`ADD COLUMN IF NOT EXISTS` + 只回填 `IS NULL` 的行（重放不会二次改已算值）。
 * down：`DROP COLUMN IF EXISTS`，与 up 的 DDL 对象一一对称（此时数据随列一起消失，
 * 不需要也不应该"反推"回 NULL）。
 */
export class AddCapabilityContentHash1790000000248 implements MigrationInterface {
  name = "AddCapabilityContentHash1790000000248";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "capabilities" ADD COLUMN IF NOT EXISTS "contentHash" varchar(64)`,
    );
    const rows: Array<{
      id: string;
      manifest: unknown;
      scope: unknown;
      source: unknown;
    }> = await queryRunner.query(
      `SELECT "id", "manifest", "scope", "source" FROM "capabilities" WHERE "contentHash" IS NULL`,
    );
    for (const row of rows) {
      await queryRunner.query(
        `UPDATE "capabilities" SET "contentHash" = $1 WHERE "id" = $2`,
        [capabilityContentHash(row), row.id],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "capabilities" DROP COLUMN IF EXISTS "contentHash"`,
    );
  }
}
