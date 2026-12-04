/**
 * CORE-03：迁移 1789800000000-CreateTaskTemplates 的幂等/结构/seed-parity 断言，
 * 以及后续 data-only 覆盖迁移（1790000000060「官方模板可运行化」、
 * 1790000000205「log_cleanup realpath 修复」）的覆盖校验。
 *
 * 初始迁移是**冻结快照**（不 import 应用常量）：它 seed 的是历史 config
 * （entrypoint 指向并不存在的 backup.sh/check.sh/...）。可运行化由后续 data-only
 * 迁移完成，因此本 spec 的口径是：
 *
 * 1. 初始迁移的 key/name/category 仍必须与运行时 OFFICIAL_TASK_TEMPLATES 一致
 *    （模板定位不许漂移）；
 * 2. 初始迁移的 config/description **允许**被后续迁移覆盖——断言它保持旧形态
 *    （entrypoint、无 glueSource），以此证明「没有偷改历史迁移」；
 * 3. 覆盖迁移 up 的 SQL 必须逐字包含运行时常量的当前 config JSON 与 description
 *    （冻结快照与单一事实源真正对齐，而不是各写各的）；
 * 4. 覆盖迁移 down 必须逐字恢复上一版 config（可逆）。
 *
 * 「覆盖链」按模板 key 分层：0060 负责 5 个模板的可运行化；log_cleanup 之后又被
 * 0205 修正（macOS realpath 前缀缺陷），所以它的**当前** config 只断言在 0205 的
 * up 里，而 0060 只断言「仍是 0060 的旧形态 + description 未变」。常量头注
 * （task-template.constants.ts:「parity spec 允许后续迁移覆盖 config」）即此口径。
 *
 * 第 3/4 条通过调用迁移的 up/down 并捕获 SQL 实现（比正则解析 17KB SQL 更可靠：
 * glueSource 里有大量单引号/花括号，文本解析极易误判）。
 */
import * as fs from "fs";
import * as path from "path";
import { OFFICIAL_TASK_TEMPLATES } from "../task-template.constants";

const MIGRATION_FILE = path.join(
  __dirname,
  "..",
  "..",
  "..",
  "migrations",
  "1789800000000-CreateTaskTemplates.ts",
);

const RUNNABLE_MIGRATION_FILE = path.join(
  __dirname,
  "..",
  "..",
  "..",
  "migrations",
  "1790000000060-MakeOfficialTaskTemplatesRunnable.ts",
);

const FIX_MIGRATION_FILE = path.join(
  __dirname,
  "..",
  "..",
  "..",
  "migrations",
  "1790000000205-FixOfficialLogCleanupRealpath.ts",
);

const SQL = fs.readFileSync(MIGRATION_FILE, "utf8");

// 逐行捕获 VALUES：('key', 'name', 'desc', 'cat', '{...}'::jsonb, true)
const ROW_RE =
  /\('([^']*)',\s*'([^']*)',\s*'([^']*)',\s*'([^']*)',\s*'(\{[^']*\})'::jsonb,\s*true\)/g;

function parseSeedRows() {
  const rows: {
    key: string;
    name: string;
    description: string;
    category: string;
    config: Record<string, unknown>;
  }[] = [];
  let m: RegExpExecArray | null;
  while ((m = ROW_RE.exec(SQL)) !== null) {
    rows.push({
      key: m[1],
      name: m[2],
      description: m[3],
      category: m[4],
      config: JSON.parse(m[5]),
    });
  }
  return rows;
}

/** 与迁移内 SQL 转义同口径：单引号 → 两个单引号。 */
const esc = (s: string) => s.replace(/'/g, "''");

/** 调 up/down 并收集 SQL（不连真库；data-only 迁移只发 UPDATE）。 */
async function captureMigrationSql(
  file: string,
  stampSuffix: string,
): Promise<{ up: string; down: string }> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require(file);
  const Ctor = Object.values(mod).find(
    (v) => typeof v === "function" && (v as any).name.endsWith(stampSuffix),
  ) as any;
  expect(Ctor).toBeDefined();
  const migration = new Ctor();
  const queries: string[] = [];
  const runner = {
    query: async (sql: string) => {
      queries.push(sql);
    },
  };
  await migration.up(runner);
  await migration.down(runner);
  expect(queries).toHaveLength(2);
  return { up: queries[0], down: queries[1] };
}

const captureSql = () =>
  captureMigrationSql(RUNNABLE_MIGRATION_FILE, "1790000000060");

const captureFixSql = () =>
  captureMigrationSql(FIX_MIGRATION_FILE, "1790000000205");

/**
 * 从 SQL 里按 key 取出那一行的 jsonb 字面量（去 SQL 转义），返回 JSON 文本。
 * 行形态：`('log_cleanup',\n         '{...}'::jsonb,`。
 */
function extractJsonLiteral(sql: string, key: string): string {
  const re = new RegExp(`\\('${key}',\\n\\s*'([\\s\\S]*?)'::jsonb`);
  const m = re.exec(sql);
  if (!m) throw new Error(`row not found in SQL: ${key}`);
  return m[1].replace(/''/g, "'");
}

describe("CreateTaskTemplates1789800000000 (CORE-03)", () => {
  it("迁移类可解析：name 与类名一致且 up/down 为函数", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(MIGRATION_FILE);

    const Ctor = Object.values(mod)[0] as any;
    expect(Ctor.name).toBe("CreateTaskTemplates1789800000000");
    expect(Ctor.name.endsWith("1789800000000")).toBe(true);
    const instance = new Ctor();
    expect(typeof instance.up).toBe("function");
    expect(typeof instance.down).toBe("function");
  });

  it("幂等标记：建表/索引 IF NOT EXISTS + seed ON CONFLICT DO NOTHING", () => {
    expect(SQL).toContain('CREATE TABLE IF NOT EXISTS "task_templates"');
    expect(SQL).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "uq_task_templates_key"',
    );
    expect(SQL).toContain('ON CONFLICT ("key") DO NOTHING');
    expect(SQL).toContain('DROP TABLE IF EXISTS "task_templates"');
  });

  it("seed 恰好预置 5 个官方模板，key 与定位对齐运行时常量", () => {
    const rows = parseSeedRows();
    expect(rows).toHaveLength(5);
    expect(rows.map((r) => r.key).sort()).toEqual(
      OFFICIAL_TASK_TEMPLATES.map((t) => t.key).sort(),
    );
    for (const t of OFFICIAL_TASK_TEMPLATES) {
      const row = rows.find((r) => r.key === t.key);
      expect(row).toBeDefined();
      expect(row!.name).toBe(t.name);
      expect(row!.category).toBe(t.category);
    }
  });

  it("初始 seed 保持冻结旧形态：带 entrypoint、无 glueSource（未被追改）", () => {
    const rows = parseSeedRows();
    for (const row of rows) {
      expect(typeof row.config.entrypoint).toBe("string");
      expect(row.config).not.toHaveProperty("glueSource");
      expect(row.config).not.toHaveProperty("glueLanguage");
    }
  });

  it("全部 seed 行 isOfficial=true（官方由迁移产生，端点只建自定义）", () => {
    // ROW_RE 强制末段 `, true)`，能解析出 5 行即证明 5 行均 true。
    expect(parseSeedRows()).toHaveLength(5);
  });
});

describe("官方模板覆盖迁移（1790000000060 可运行化 + 1790000000205 log_cleanup realpath 修复）", () => {
  const logCleanup = OFFICIAL_TASK_TEMPLATES.find(
    (t) => t.key === "log_cleanup",
  )!;
  /** 之后被 0205 覆盖的模板 key：0060 保留其旧形态，当前 config 只断言在 0205。 */
  const overriddenByFix = new Set(["log_cleanup"]);

  it("0060 up 逐字包含未被后续覆盖的 4 个模板的当前 config 与全部 description", async () => {
    const { up } = await captureSql();
    for (const t of OFFICIAL_TASK_TEMPLATES) {
      // description 之后再没改过，5 个都仍在 0060 里逐字一致。
      expect(up).toContain(`'${esc(t.description)}'`);
      if (overriddenByFix.has(t.key)) continue;
      // 未被覆盖者：冻结快照与运行时常量必须逐字一致（含 glueSource 全文与键序）。
      expect(up).toContain(`'${esc(JSON.stringify(t.config))}'::jsonb`);
    }
    expect(up).toContain('"glueSource"');
    expect(up).not.toContain('"entrypoint"');
  });

  it("0060 的 log_cleanup 仍是「词法 abs」缺陷快照（历史迁移没被追改）", async () => {
    const { up } = await captureSql();
    const frozen = extractJsonLiteral(up, "log_cleanup");
    // 冻结快照保留缺陷版：删除判定拿词法 abs 去比 realpath 根。
    expect(frozen).toContain("const abs = path.resolve(targetDir, item.name);");
    expect(frozen).toContain("if (!isInside(deleteRoot, abs)");
    expect(frozen).not.toContain("realAbs");
    expect(frozen).not.toContain("hitsProtected");
    // 与运行时当前 config 已不同（修复由 0205 承载，而不是追改 0060）。
    expect(frozen).not.toBe(JSON.stringify(logCleanup.config));
  });

  it("0060 down SQL 逐字恢复初始迁移的旧 config / description（可逆）", async () => {
    const { down } = await captureSql();
    for (const row of parseSeedRows()) {
      expect(down).toContain(`'${esc(JSON.stringify(row.config))}'::jsonb`);
      expect(down).toContain(`'${esc(row.description)}'`);
    }
    expect(down).toContain('"entrypoint"');
  });

  it("0205 up 逐字覆盖 log_cleanup 的当前 config，且只动这一行的 config", async () => {
    const { up } = await captureFixSql();
    // 常量是运行时单一事实源，0205 是它的**逐字**快照（含 glueSource 全文与键序）。
    expect(up).toContain(`'${esc(JSON.stringify(logCleanup.config))}'::jsonb`);
    expect(up).toContain('UPDATE "task_templates"');
    expect(up).toContain('t."isOfficial" = true');
    expect(up).toContain('WHERE t."key" = v."key"');
    // 只命中 log_cleanup 一行。
    expect(up.match(/\('[a-z_]+',/g)).toHaveLength(1);
    expect(up).toContain("('log_cleanup'");
    // 只 SET config：不动 description/key/name/category/updatedAt。
    const setClause = up.split("FROM (VALUES")[0];
    expect(setClause).toContain('SET "config" = v."config"');
    for (const col of [
      '"description"',
      '"name"',
      '"category"',
      '"updatedAt"',
    ]) {
      expect(setClause).not.toContain(col);
    }
  });

  it("0205 down 逐字恢复 0060 写下的旧 log_cleanup config（缺陷版原样）", async () => {
    const a = await captureSql();
    const b = await captureFixSql();
    const frozen = extractJsonLiteral(a.up, "log_cleanup");
    expect(b.down).toContain(`'${esc(frozen)}'::jsonb`);
    expect(b.down).toContain("if (!isInside(deleteRoot, abs)");
    expect(b.down).not.toContain("realAbs");
    // down 也只命中 log_cleanup 一行。
    expect(b.down.match(/\('[a-z_]+',/g)).toHaveLength(1);
  });

  it("0205 up/down 的 jsonb 合法 JSON，且 up 可重放（逐字节相同）", async () => {
    const { up, down } = await captureFixSql();
    for (const sql of [up, down]) {
      const jsonText = extractJsonLiteral(sql, "log_cleanup");
      expect(() => JSON.parse(jsonText)).not.toThrow();
      expect(JSON.parse(jsonText).triggerType).toBe("cron");
    }
    expect((await captureFixSql()).up).toBe(up);
  });

  it("0060 up/down 的 jsonb 字面量都是合法 JSON（SQL 转义/换行不会写坏脚本）", async () => {
    const { up, down } = await captureSql();
    // 行形如：('key',\n         '{"...":"..."}'::jsonb,\n         'desc')
    // JSON 内的单引号已被替换为 ''，且 String.raw 保证 \n 仍是两字符（不是真换行），
    // 因此非贪婪匹配到 '::jsonb 是安全的。
    const rowRe = /\('([a-z_]+)',\n\s*'([\s\S]*?)'::jsonb,/g;
    for (const sql of [up, down]) {
      const parsed: { key: string; config: Record<string, unknown> }[] = [];
      let m: RegExpExecArray | null;
      while ((m = rowRe.exec(sql)) !== null) {
        const jsonText = m[2].replace(/''/g, "'");
        expect(() => JSON.parse(jsonText)).not.toThrow();
        parsed.push({ key: m[1], config: JSON.parse(jsonText) });
      }
      expect(parsed.map((r) => r.key)).toEqual(
        OFFICIAL_TASK_TEMPLATES.map((t) => t.key),
      );
    }
  });

  it("0060 up/down 都只命中 isOfficial=true 且 key 匹配的行（不误伤自定义模板）", async () => {
    const { up, down } = await captureSql();
    for (const sql of [up, down]) {
      expect(sql).toContain('UPDATE "task_templates"');
      expect(sql).toContain('t."isOfficial" = true');
      expect(sql).toContain('WHERE t."key" = v."key"');
      for (const t of OFFICIAL_TASK_TEMPLATES) {
        expect(sql).toContain(`('${t.key}'`);
      }
    }
  });
});
