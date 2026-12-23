import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 团队知识库 / 业务手册（R40-S4 KB Docs）：两张表的唯一 DDL 事实源。
 *
 * ## 为什么是两张表
 *
 *   · `kb_docs` —— 当前生效的文档行（标题 / 正文 / 目录 / 标签 / 可见范围 /
 *     ACL / 乐观锁版本 / 软归档）；
 *   · `kb_doc_versions` —— 历史版本快照：每次实质修改 + 初始创建各一条，
 *     恢复历史版本只追加新快照，不回写既有行。
 *
 * ## 列名约定
 *
 * 列名逐字 camelCase（`"ownerUserId"` / `"projectId"` / `"aclUserIds"` …），
 * 与实体属性名一致；`tags` / `aclUserIds` 用 jsonb 数组默认 `'[]'::jsonb`，
 * 避开 PG 数组在 query builder 下的绑定坑。
 *
 * up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序拆索引再拆表。
 * 存量零回填——本表只记录迁移上线后人工维护的文档。
 */
export class CreateKbDocs1790000000262 implements MigrationInterface {
  name = "CreateKbDocs1790000000262";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "kb_docs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "title" varchar(200) NOT NULL,
        "content" text NOT NULL,
        "folder" varchar(500) NOT NULL DEFAULT '',
        "tags" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "visibility" varchar(16) NOT NULL,
        "projectId" uuid NULL,
        "aclUserIds" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "ownerUserId" int NOT NULL,
        "version" int NOT NULL DEFAULT 1,
        "updatedByUserId" int NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        "archivedAt" timestamptz NULL,
        CONSTRAINT "chk_kb_docs_visibility"
          CHECK ("visibility" IN ('private', 'project', 'authenticated')),
        CONSTRAINT "fk_kb_docs_project"
          FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE SET NULL,
        CONSTRAINT "fk_kb_docs_owner"
          FOREIGN KEY ("ownerUserId") REFERENCES "users"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_kb_docs_owner"
        ON "kb_docs" ("ownerUserId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_kb_docs_visibility"
        ON "kb_docs" ("visibility")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_kb_docs_project"
        ON "kb_docs" ("projectId")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "kb_doc_versions" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "docId" uuid NOT NULL,
        "version" int NOT NULL,
        "title" varchar(200) NOT NULL,
        "content" text NOT NULL,
        "folder" varchar(500) NOT NULL DEFAULT '',
        "tags" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "savedByUserId" int NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_kb_doc_versions_doc"
          FOREIGN KEY ("docId") REFERENCES "kb_docs"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_kb_doc_versions_saved_by"
          FOREIGN KEY ("savedByUserId") REFERENCES "users"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_kb_doc_versions_doc"
        ON "kb_doc_versions" ("docId", "version")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_kb_doc_versions_doc"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "kb_doc_versions"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_kb_docs_project"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_kb_docs_visibility"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_kb_docs_owner"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "kb_docs"`);
  }
}
