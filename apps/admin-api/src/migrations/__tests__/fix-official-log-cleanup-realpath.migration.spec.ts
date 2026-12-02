import * as fs from "fs";
import * as path from "path";
import { FixOfficialLogCleanupRealpath1790000000205 } from "../1790000000205-FixOfficialLogCleanupRealpath";

/**
 * 官方模板 log_cleanup「realpath 前缀」修复迁移的**结构断言**（无真机 PG 的单测
 * 约定：调 up/down 捕获 SQL，先例 make-official-task-templates-runnable.migration.spec）。
 *
 * 这条迁移最危险的失败模式不是「跑不动」，而是：
 *  - 误伤其它模板/用户自建模板（漏了 isOfficial / key 守卫，或 VALUES 里多出别的 key）；
 *  - 顺手改了 description / key / name / category / updatedAt（文案与定位漂移、审计时间污染）；
 *  - 把 glueSource 的换行/引号写坏（SQL 转义错 ⇒ jsonb 解析失败，迁移整体回滚）；
 *  - down 恢复到「被修好的」版本而不是 0060 的旧快照（回滚失去可逆语义）。
 *
 * 逐字 parity（常量 ↔ 本迁移 up 的 config、down ↔ 0060 的旧 config）由
 * modules/task-template/__tests__/task-template.migration.spec.ts 覆盖；这里只钉结构。
 */

const FILE = path.join(
  __dirname,
  "..",
  "1790000000205-FixOfficialLogCleanupRealpath.ts",
);

async function capture(): Promise<{ up: string; down: string }> {
  const migration = new FixOfficialLogCleanupRealpath1790000000205();
  const queries: string[] = [];
  const runner = {
    query: async (sql: string) => {
      queries.push(sql);
    },
  };
  await migration.up(runner as any);
  await migration.down(runner as any);
  expect(queries).toHaveLength(2);
  return { up: queries[0], down: queries[1] };
}

/** 按 key 取该行 jsonb 字面量（去 SQL 转义），返回 JSON 文本。 */
function jsonOf(sql: string): Record<string, unknown> {
  const re = /\('log_cleanup',\n\s*'([\s\S]*?)'::jsonb/;
  const m = re.exec(sql);
  if (!m) throw new Error("log_cleanup row not found");
  return JSON.parse(m[1].replace(/''/g, "'"));
}

describe("FixOfficialLogCleanupRealpath1790000000205", () => {
  it("可被 TypeORM 解析（name/up/down 契约 + 文件名 timestamp 一致）", () => {
    const migration = new FixOfficialLogCleanupRealpath1790000000205();
    expect(migration.name).toBe("FixOfficialLogCleanupRealpath1790000000205");
    expect(typeof migration.up).toBe("function");
    expect(typeof migration.down).toBe("function");
    expect(path.basename(FILE)).toBe(
      "1790000000205-FixOfficialLogCleanupRealpath.ts",
    );
  });

  it("up：只 UPDATE config，不改 schema、不动 description/name/category/updatedAt", async () => {
    const { up } = await capture();
    expect(up).toContain('UPDATE "task_templates"');
    expect(up).toContain('SET "config" = v."config"');
    expect(up).not.toMatch(
      /ALTER TABLE|CREATE (INDEX|TABLE)|DROP (INDEX|TABLE)/,
    );
    const setClause = up.split("FROM (VALUES")[0];
    for (const col of [
      '"description"',
      '"name"',
      '"category"',
      '"updatedAt"',
    ]) {
      expect(setClause).not.toContain(col);
    }
  });

  it("up：写入 realpath 归一版脚本（glueSource/glueLanguage，无 entrypoint）", async () => {
    const { up } = await capture();
    const config = jsonOf(up);
    expect(config.glueLanguage).toBe("javascript");
    expect(typeof config.glueSource).toBe("string");
    const glue = config.glueSource as string;
    // 修复标记：realpath(abs) 参与删除前缀判定 + 受保护目录 realpath 归一。
    expect(glue).toContain("function realpathOr(target)");
    expect(glue).toContain("!isInside(deleteRoot, realAbs)");
    expect(glue).toContain("hitsProtected");
    expect(glue).not.toContain("!isInside(deleteRoot, abs)");
    expect(config).not.toHaveProperty("entrypoint");
  });

  it("down：恢复 0060 的旧快照（缺陷版词法 abs 原样），可逆", async () => {
    const { down } = await capture();
    const config = jsonOf(down);
    const glue = config.glueSource as string;
    expect(glue).toContain("if (!isInside(deleteRoot, abs)");
    expect(glue).not.toContain("realAbs");
    expect(glue).not.toContain("hitsProtected");
    expect(config).not.toHaveProperty("entrypoint");
  });

  it("up/down：只命中 isOfficial=true 且 key=log_cleanup 的行（幂等、不误伤）", async () => {
    const { up, down } = await capture();
    for (const sql of [up, down]) {
      expect(sql).toContain('t."isOfficial" = true');
      expect(sql).toContain('WHERE t."key" = v."key"');
      expect(sql.match(/\('[a-z_]+',/g)).toHaveLength(1);
      expect(sql).toContain("('log_cleanup'");
      for (const legacy of [
        "scheduled_backup",
        "health_check",
        "webhook_ping",
      ]) {
        expect(sql).not.toContain(`('${legacy}'`);
      }
    }
  });

  it("up 可重放：连续两次 up 产生逐字节相同的 SQL（SET 固定值 + 键匹配）", async () => {
    const migration = new FixOfficialLogCleanupRealpath1790000000205();
    const run = async () => {
      const queries: string[] = [];
      await migration.up({
        query: async (sql: string) => {
          queries.push(sql);
        },
      } as any);
      return queries[0];
    };
    expect(await run()).toBe(await run());
  });

  it("SQL 用 String.raw 内联（否则 jsonb 里的 \\n 会被 TS 模板解释成真换行）", () => {
    const source = fs.readFileSync(FILE, "utf8");
    expect(source.match(/queryRunner\.query\(String\.raw`/g)).toHaveLength(2);
    expect(source).not.toContain("queryRunner.query(`");
  });
});
