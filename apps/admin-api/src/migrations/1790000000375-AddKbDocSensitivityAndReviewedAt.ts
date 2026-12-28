import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 知识库文档的敏感级与「复审生效」时间（W40-11 / X-18 + X-20）。
 *
 * ## 为什么两列一起加
 *
 * 这两列是同一件事的两面：`sensitivity` 决定一条检索结果能不能被复述、能不能
 * 被外部分享；`reviewedAt` 决定它在检索排序里值多少分。此前这两件事都只存在于
 * 别处——`kb_doc_reviews` 是**周期表**（下次该谁复审），`visibility` 只回答
 * 「谁能看」——`kb_docs` 自己没有「这条知识有多敏感 / 上一次是谁确认过」的
 * 事实源。
 *
 * ## 值域与存量
 *
 * `"sensitivity" varchar(16) NULL`，值域 `public | internal | confidential` 由
 * CHECK `chk_kb_docs_sensitivity` 把关（与 `chk_kb_docs_visibility` 同一种约束
 * 风格，值域闸门在库里而不是只写在应用层）。
 *
 * **NULL 是刻意的**：NULL = 存量未标注，读写面一律按 `internal` 处理（见
 * `normalizeKbDocSensitivity`）。这里不回填存量：这张表上跑一次全表 UPDATE 换来
 * 的只是「把没标过的行标成没标过的默认值」，还丢掉「到底标过没有」的区分。
 *
 * CHECK 写成 `IS NULL OR IN (...)` 而不是裸 `IN (...)`：PG 里 NULL 比较结果是
 * unknown、不会被 CHECK 拒绝，但这层显式 `IS NULL` 把「NULL 合法」写进约束文本，
 * 读到约束的人不必先推一遍三值逻辑。
 *
 * `"reviewedAt" timestamptz NULL`：NULL = 从未人工复审通过。唯一写入点是
 * `KbDocReviewService.review()` 成功之后；检索侧据此**降权**（不是排除）。
 *
 * ## down 为什么可能失败（刻意 fail-closed，口径同迁移 1790000000371）
 *
 * 回滚删列 = 丢掉「哪些文档被标了机密」。静默删掉等于把这些文档悄悄降级成普通
 * 文档（外部分享闸与检索前缀同时失效），比回滚失败危险得多。所以 down 在仍有
 * `sensitivity = 'confidential'` 行时**直接报错**并给出处置提示：先人工决定这些
 * 文档的归属，若确实接受降级，显式 `UPDATE "kb_docs" SET "sensitivity" = NULL`
 * 之后再跑回滚。`public` / `internal` / NULL 的损失只是标签，不阻断回滚。
 *
 * `reviewedAt` 的丢失方向是安全的（文档退回「未复审」，只会被降权），不为它设闸。
 *
 * 幂等：加列一律 `ADD COLUMN IF NOT EXISTS`；约束一律先
 * `DROP CONSTRAINT IF EXISTS` 再 `ADD`（PG 没有 `ALTER CONSTRAINT ... ADD VALUE`）。
 * down 先确认列在不在：列已不存在时整段是 no-op，重复回滚不报错。
 */
export class AddKbDocSensitivityAndReviewedAt1790000000375 implements MigrationInterface {
  name = "AddKbDocSensitivityAndReviewedAt1790000000375";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "kb_docs" ADD COLUMN IF NOT EXISTS "sensitivity" varchar(16) NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "kb_docs" ADD COLUMN IF NOT EXISTS "reviewedAt" timestamptz NULL`,
    );
    // 存量行不回填：NULL 就是「未标注」，读面归一为 internal。
    await queryRunner.query(
      `ALTER TABLE "kb_docs" DROP CONSTRAINT IF EXISTS "chk_kb_docs_sensitivity"`,
    );
    await queryRunner.query(
      `ALTER TABLE "kb_docs" ADD CONSTRAINT "chk_kb_docs_sensitivity" ` +
        `CHECK ("sensitivity" IS NULL OR ` +
        `"sensitivity" IN ('public','internal','confidential'))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 列已不存在（up 从未跑过 / 已回滚）⇒ 整段 no-op，重复回滚不报错。
    const columns = (await queryRunner.query(
      `SELECT 1 FROM information_schema.columns ` +
        `WHERE "table_name" = 'kb_docs' AND "column_name" = 'sensitivity' LIMIT 1`,
    )) as unknown[];
    if (!Array.isArray(columns) || columns.length === 0) {
      return;
    }

    // fail-closed：机密级行还在就拒绝回滚（理由见文件头）。
    const confidential = (await queryRunner.query(
      `SELECT "id" FROM "kb_docs" WHERE "sensitivity" = 'confidential' LIMIT 1`,
    )) as unknown[];
    if (Array.isArray(confidential) && confidential.length > 0) {
      throw new Error(
        "拒绝回滚：kb_docs 里还有 sensitivity = confidential 的行——这一列删掉后「哪些文档是机密」就只剩人脑记得，检索侧的机密前缀与分享拦截会同时失效；先把这些行降级或迁走，再重跑回滚。",
      );
    }

    await queryRunner.query(
      `ALTER TABLE "kb_docs" DROP CONSTRAINT IF EXISTS "chk_kb_docs_sensitivity"`,
    );
    await queryRunner.query(
      `ALTER TABLE "kb_docs" DROP COLUMN IF EXISTS "reviewedAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "kb_docs" DROP COLUMN IF EXISTS "sensitivity"`,
    );
  }
}
