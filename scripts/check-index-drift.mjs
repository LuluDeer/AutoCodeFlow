#!/usr/bin/env node
// NETOPT-3⑥：实体命名 @Index ⊆ 迁移 DDL 静态守卫
//
// 背景（NETOPT-3① 的结构性复演防再犯）：生产 synchronize=false（data-source.ts），
// 迁移是 schema 唯一来源。实体 @Index 声明若在迁移 DDL 里没有对应物，就是
// 纯"死声明"——task_executions 的 ["status"] / ["taskId","status"] 声明了
// 数十个迁移周期从未落库，PENDING 兜底清扫被迫 O(全表) 游走。本守卫把
// 「声明 ↔ DDL」钉死：
//
//   扫描 apps/admin-api/src/**/*.entity.ts 中所有【显式命名】的
//   @Index("name", ["col", ...]) 声明，要求迁移 DDL 里存在同名的
//   CREATE [UNIQUE] INDEX ... ON "table" ("col", ...) 或
//   CREATE TABLE 内的 CONSTRAINT "name" UNIQUE ("col", ...)，
//   且表名、列序、唯一性完全一致。
//
// 已知边界（刻意不比，防脆）：
// - 未命名的 @Index(...)（TypeORM 生成哈希名）无法与 DDL 对应——跳过并
//   在汇总里报数（NETOPT-3① 的教训是"未命名声明永不落库"，新代码应一律
//   显式命名；存量未命名声明的收敛不在本守卫强推范围内）；
// - 部分索引的 WHERE 谓词、USING 方法（gin 等）、表达式索引不参与比对，
//   只比对 名称/表/列序/唯一性；
// - 属性名 = 数据库列名（本仓库全库 camelCase 直落 PG，无 @Column rename
//   先例，已核实）；若未来引入 rename，同步扩展本脚本。
//
// 退出码：0 = 无漂移；1 = 命名声明在迁移 DDL 中缺失/不匹配（漂移）。
//
// 用法：node scripts/check-index-drift.mjs [--selftest] [--root <dir>]
//   --selftest：T4 重写——在临时 fixture 树里**跑真脚本的子进程**，逐条断言退出码与
//               关键报错文本（旧版用一份手抄的 assertSubset 当"判据"，与被测代码各自
//               演化：CLI 的 process.exit(1) 删掉它照样全绿）。
//   --root    ：只给 selftest 用：把 fixture 树当仓库根（默认 process.cwd()）。
import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  isInsideString,
  stringLiteralRanges,
  stripComments,
  stripSqlLineComments,
} from "./lib/strip-comments.mjs";

import { expectExit, makeFixtureRepo, reportCases, runGuard } from "./lib/guard-selftest.mjs";
import { printCoverageBanner } from "./lib/agent-coverage.mjs";
// R163：覆盖计数出口。**必须在任何 require/依赖之前**打印 —— 本文件若因缺依赖崩掉，
// 「崩了」与「零用例」必须能被哨兵分开看（`scripts/lib/agent-coverage.mjs` 头注同款纪律）。
printCoverageBanner(import.meta.url, "subprocess");

const SRC_DIR = "apps/admin-api/src";
const MIGRATIONS_DIR = "apps/admin-api/src/migrations";

const utf8 = (f) => readFileSync(f, "utf8");

// ── 实体扫描：收集显式命名的 @Index 声明 ────────────────────────────────────
// 返回 [{ indexName, table, columns, unique, file }]
export function scanEntityIndexes(srcDir, read = utf8) {
  return scanEntityIndexesFromFiles(listEntityFiles(srcDir), srcDir, read);
}

export function scanEntityIndexesFromFiles(files, srcDir, read = utf8) {
  const out = [];
  for (const file of files) {
    let text;
    try {
      text = read(file);
    } catch {
      continue;
    }
    // 必须剥注释：实体头注里会引用旧写法/死声明作缺陷说明（R-19 的
    // idx_audit_log_detail_gin 死声明注释即先例），不剥会把"解释缺陷的
    // 注释"当成声明本身，红得毫无线索。
    const src = stripComments(text);
    // 命中起点落在字符串/模板字面量里 ⇒ 那是**数据**（文档常量、错误文案），
    // 不是装饰器声明。本文件的两个正则都以 `@Entity(` / `@Index(` 开头，而这两串
    // 完全可能出现在一个说明性常量里（`static NOTE = '@Index("old", ["a"])'`）——
    // 不挡就会凭空造出一条 DDL 里不存在的「死声明」，红得毫无线索。
    // 注意只挡**起点**：装饰器自己的名字/列名参数就是字符串，必须照读。
    const strRanges = stringLiteralRanges(src);
    const entityRe = /@Entity\(\s*(?:'([^']+)'|"([^"]+)")?\s*\)/g;
    const entities = [];
    let em;
    while ((em = entityRe.exec(src)) !== null) {
      if (isInsideString(strRanges, em.index)) continue;
      entities.push({
        table: em[1] ?? em[2] ?? null,
        at: em.index,
      });
    }
    const indexRe = /@Index\(\s*(?:'([^']+)'|"([^"]+)")\s*,\s*\[([^\]]*)\]/g;
    let im;
    while ((im = indexRe.exec(src)) !== null) {
      if (isInsideString(strRanges, im.index)) continue;
      const name = im[1] ?? im[2];
      const cols = [...im[3].matchAll(/'([^']+)'|"([^"]+)"/g)].map(
        (m) => m[1] ?? m[2],
      );
      // 同一 options 对象（同一语句内）是否声明 unique: true
      const stmtTail = src.slice(im.index, im.index + 300);
      const unique = /unique\s*:\s*true/.test(
        stmtTail.slice(0, stmtTail.indexOf(")") + 1 || undefined),
      );
      // 归属：@Index 与 @Entity 同属一个**类装饰器栈**，两者书写顺序在 TS 里
      // 等价——@Index 可以写在 @Entity 之前（本仓 audit-log.entity.ts ×2、
      // refresh-token.entity.ts ×2 共 4 条先例）。旧实现只找"此前最近的
      // @Entity"，这些声明被赋 table=null，继而被 check() 的
      // `if (!decl.table) continue` 静默跳过 ⇒ DDL 里不存在的死声明假绿。
      // 改为取**距离最近的 @Entity**（前后皆可）；实体文件均为单类，
      // 不存在跨类误配。无显式表名的 @Entity() 仍以 null 占位（无法比对）。
      const owner = [...entities].sort(
        (a, b) => Math.abs(a.at - im.index) - Math.abs(b.at - im.index),
      )[0];
      out.push({
        indexName: name,
        table: owner ? owner.table : null,
        columns: cols,
        unique,
        file: relative(srcDir, file).replace(/\\/g, "/"),
      });
    }
  }
  return out;
}

/** 未命名 @Index 声明计数（不判漂移，只给可见性） */
export function countUnnamedIndexes(srcDir, read = utf8) {
  return countUnnamedIndexesFromFiles(listEntityFiles(srcDir), read);
}

export function countUnnamedIndexesFromFiles(files, read = utf8) {
  let count = 0;
  for (const file of files) {
    const src = stripComments(read(file));
    // 未命名形态：@Index() / @Index({ ... }) / @Index(["col", ...])——
    // 开头不是名字符串（名字符串开头的是命名声明，由命名扫描负责）
    const re = /@Index\(\s*(?!\s*['"`])(?:\{[^)]*\}|\[[^\]]*\])?\s*\)/g;
    // 与命名扫描同口径：字符串里的 `@Index(...)` 是数据，不计数。
    const strRanges = stringLiteralRanges(src);
    count += [...src.matchAll(re)].filter(
      (m) => !isInsideString(strRanges, m.index),
    ).length;
  }
  return count;
}

// ── 迁移扫描：收集 DDL 索引（含 CREATE TABLE 内 UNIQUE 约束）────────────────
// 返回 Map<indexName, { table, columns, unique }>
export function scanMigrationIndexes(migrationsDir, read = utf8) {
  const ddl = new Map();
  if (!existsSync(migrationsDir)) return ddl;
  const files = readdirSync(migrationsDir)
    .filter(
      (f) => f.endsWith(".ts") && !f.endsWith(".spec.ts") && !f.endsWith(".d.ts"),
    )
    .map((f) => join(migrationsDir, f));
  return scanMigrationIndexesFromFiles(files, read);
}

export function scanMigrationIndexesFromFiles(files, read = utf8) {
  const ddl = new Map();
  for (const file of files) {
    // 两级清洗，顺序不可换：
    //   ① stripComments —— 剥 TS 注释（迁移头注里大段引用 DDL 作说明）；
    //   ② stripSqlLineComments —— 剥**模板串内部**的 SQL 行注释。迁移把 DDL 写在
    //      模板串里，而 SQL 注释是合法内容：`-- 这里曾经有 CREATE INDEX "idx_x"`。
    //      只做 ① 时那行注释会被当成真实 DDL 登记进索引集合，于是一条**缺失**的
    //      索引能靠注释里的历史说明「证明自己存在」⇒ 死声明假绿。
    //      这是 Round 2 `check-migration-symmetry` 那个 bug 的镜像形态：那边是
    //      「字符串里的 throw 被当成代码」，这边是「字符串里的 SQL 注释被当成 DDL」。
    const src = stripSqlLineComments(stripComments(read(file)));

    // CREATE [UNIQUE] INDEX [IF NOT EXISTS] "name" ON "table" [USING x] ("col", ...)
    const createRe =
      /CREATE\s+(UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?"([^"]+)"\s+ON\s+"([^"]+)"(?:\s+USING\s+\w+)?\s*\(([^)]*)\)/gis;
    let m;
    while ((m = createRe.exec(src)) !== null) {
      const columns = [...m[4].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
      ddl.set(m[2], {
        table: m[3],
        columns,
        unique: Boolean(m[1]),
      });
    }

    // CREATE TABLE "table" ( ... CONSTRAINT "name" UNIQUE ("col", ...) ... )
    // 按 CREATE TABLE 切片，约束解析限定在各自表体内（避免跨表误配）。
    const tableRe = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"([^"]+)"/gi;
    const tables = [];
    let tm;
    while ((tm = tableRe.exec(src)) !== null) {
      tables.push({ table: tm[1], at: tm.index });
    }
    for (let i = 0; i < tables.length; i++) {
      const start = tables[i].at;
      const end = i + 1 < tables.length ? tables[i + 1].at : src.length;
      const body = src.slice(start, end);
      const constraintRe = /CONSTRAINT\s+"([^"]+)"\s+UNIQUE\s*\(([^)]*)\)/gis;
      let cm;
      while ((cm = constraintRe.exec(body)) !== null) {
        const columns = [...cm[2].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
        ddl.set(cm[1], {
          table: tables[i].table,
          columns,
          unique: true,
        });
      }
    }
  }
  return ddl;
}

/** 断言每个命名实体 @Index ⊆ 迁移 DDL（名称精确匹配 + 表 + 列序 + 唯一性） */
export function check({ srcDir = SRC_DIR, migrationsDir = MIGRATIONS_DIR, read = utf8 } = {}) {
  const errors = [];
  const ddl = scanMigrationIndexes(migrationsDir, read);
  if (ddl.size === 0) {
    errors.push(`迁移目录未解析到任何索引 DDL：${migrationsDir} — guard is blind`);
  }
  const declared = scanEntityIndexes(srcDir, read);
  let checked = 0;
  for (const decl of declared) {
    if (!decl.table) continue; // @Entity() 无显式表名——无法比对，跳过
    checked += 1;
    const found = ddl.get(decl.indexName);
    if (!found) {
      errors.push(
        `${decl.file}: @Index("${decl.indexName}") [${decl.columns.join(", ")}] 在迁移 DDL 中不存在（synchronize=false 下这是死声明）——补迁移或删声明`,
      );
      continue;
    }
    if (found.table !== decl.table) {
      errors.push(
        `${decl.file}: @Index("${decl.indexName}") 表不匹配——实体在 "${decl.table}"，DDL 在 "${found.table}"`,
      );
      continue;
    }
    const sameCols =
      found.columns.length === decl.columns.length &&
      found.columns.every((c, i) => c === decl.columns[i]);
    if (!sameCols) {
      errors.push(
        `${decl.file}: @Index("${decl.indexName}") 列序不匹配——实体 [${decl.columns.join(", ")}] vs DDL [${found.columns.join(", ")}]`,
      );
      continue;
    }
    if (found.unique !== decl.unique) {
      errors.push(
        `${decl.file}: @Index("${decl.indexName}") 唯一性不匹配——实体 ${decl.unique ? "UNIQUE" : "非 UNIQUE"} vs DDL ${found.unique ? "UNIQUE" : "非 UNIQUE"}`,
      );
    }
  }
  const unnamed = countUnnamedIndexes(srcDir, read);
  return { errors, checked, unnamed, declared: declared.length };
}

// ── 工具 ───────────────────────────────────────────────────────────────────
// R263：改用共用件 —— 原实现 `.replace(/^\\s*\\/\\/.*$/gm, "")` **只剥行首注释**，
// 行尾注释完全漏剥（`const a = 1; // 提到 .command(` 里的内容会被当成真实代码）。
// 共用件 `scripts/lib/strip-comments.mjs` 是逐字符状态机：正确处理行尾/块注释、字符串字面量与
// **正则字面量**（R15 · task-57：正则里的裸引号曾让状态机误入字符串态，其后的注释漏剥、
// 其后的代码被当字符串），且**等长替换**（换行保留）⇒ 行号列号不变，调用方按位置断言不会错位。

function listEntityFiles(srcDir) {
  const out = [];
  if (!existsSync(srcDir)) return out;
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (name.endsWith(".entity.ts")) out.push(p);
    }
  };
  walk(srcDir);
  return out;
}

// ── 自检（T4：驱动真扫描器 + 真子进程，禁止手抄判据）────────────────────────
const SELF = fileURLToPath(import.meta.url);

function argValue(argv, flag) {
  const eq = argv.find((a) => a.startsWith(`${flag}=`));
  if (eq) return eq.slice(flag.length + 1);
  const at = argv.indexOf(flag);
  if (at >= 0 && at + 1 < argv.length) return argv[at + 1];
  return null;
}

const ENTITY_REL = "apps/admin-api/src/modules/fx/fx.entity.ts";
const MIGRATION_REL = "apps/admin-api/src/migrations/1790000000000-fx.ts";

const entitySource = (extra = "") =>
  `import { Entity, Index } from "typeorm";\n\n@Entity("fx_table")\n` +
  `@Index("idx_fx_plain", ["a", "b"])\n` +
  `@Index("uq_fx_unique", ["a"], { unique: true })\n` +
  (extra ? extra + "\n" : "") +
  `export class Fx {}\n`;

const migrationSource = (statements) =>
  `export class Fx {\n  async up(q) {\n` +
  statements.map((sql) => `    await q.query(\`${sql}\`);`).join("\n") +
  `\n  }\n}\n`;

const BASE_DDL = [
  'CREATE INDEX IF NOT EXISTS "idx_fx_plain" ON "fx_table" ("a", "b")',
  'CREATE UNIQUE INDEX IF NOT EXISTS "uq_fx_unique" ON "fx_table" ("a")',
];

/** 造 fixture 树；只传需要变的部分。 */
const driftTree = ({ entity = entitySource(), migration = migrationSource(BASE_DDL) } = {}) => ({
  [ENTITY_REL]: entity,
  [MIGRATION_REL]: migration,
});

/**
 * 自检：8 条用例，全部跑真脚本（`--root` 指向 fixture 树）。
 *
 * 旧版的三处问题（审计 3 分的来源）：
 *   ① 用 `assertSubset`——一份**手抄**的判据副本——当 oracle，真 `check()` 只被
 *      间接摸到；副本与被测代码可以各自演化（先例：列序比对在副本里用
 *      `join(",")` 比较、真码逐列比对，两者对空列/含逗号列名的行为不同）。
 *   ② 断言写死 `process.exit(1)`，第一条不符即中止，后面的用例根本不跑。
 *   ③ 完全不碰 CLI：把 `process.exit(1)` 从 CLI 删掉，selftest 依旧全绿。
 * 现在三条都不成立：判据只有一份（子进程里的真脚本），退出码与报错文本逐条断言。
 */
export function selftest() {
  const cases = [];
  const subprocess = (name, files, expect) => {
    cases.push({
      name,
      fn: () => {
        const repo = makeFixtureRepo(files, { prefix: "index-drift-selftest-" });
        try {
          expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), { ...expect, withinMs: 1000, label: name });
        } finally {
          repo.cleanup();
        }
      },
    });
  };

  // ① 命名一致 → 绿
  subprocess("① 实体命名 @Index 与迁移 DDL 逐项一致 → 绿", driftTree(), {
    code: 0,
    contains: ["2 个命名 @Index 声明已比对迁移 DDL", "0 个未命名声明不比对", "✔ 无漂移"],
    absent: ["漂移（", "guard is blind"],
  });

  // ② 实体声明了、DDL 里没有（死声明）→ 红
  subprocess(
    "② 多一个 DDL 里不存在的命名索引 → 红（死声明）",
    driftTree({ entity: entitySource(`@Index("idx_fx_missing", ["c"])`) }),
    {
      code: 1,
      contains: ["idx_fx_missing", "在迁移 DDL 中不存在", "synchronize=false 下这是死声明"],
      absent: ["✔ 无漂移"],
    },
  );

  // ③ 列序不匹配 → 红
  subprocess(
    "③ 列序不匹配（实体 [a,b] vs DDL [b,a]）→ 红",
    driftTree({
      migration: migrationSource([
        'CREATE INDEX IF NOT EXISTS "idx_fx_plain" ON "fx_table" ("b", "a")',
        BASE_DDL[1],
      ]),
    }),
    { code: 1, contains: ["idx_fx_plain", "列序不匹配", "DDL [b, a]"], absent: ["✔ 无漂移"] },
  );

  // ④ 唯一性不匹配 → 红
  subprocess(
    "④ 唯一性不匹配（实体 UNIQUE vs DDL 非 UNIQUE）→ 红",
    driftTree({
      migration: migrationSource([
        BASE_DDL[0],
        'CREATE INDEX IF NOT EXISTS "uq_fx_unique" ON "fx_table" ("a")',
      ]),
    }),
    { code: 1, contains: ["uq_fx_unique", "唯一性不匹配"], absent: ["✔ 无漂移"] },
  );

  // ⑤ 未命名 @Index：只计数、不判漂移（既有边界，T4 不改判据，只钉住它别悄悄变了）
  subprocess(
    "⑤ 未命名 @Index 只计数不比对（已知边界）→ 绿且报数",
    driftTree({ entity: entitySource(`@Index(["unnamed_col"])\n@Index({ unique: true })`) }),
    {
      code: 0,
      contains: ["2 个命名 @Index", "2 个未命名声明不比对", "✔ 无漂移"],
      absent: ["漂移（"],
    },
  );

  // ⑥ 注释里的 @Index 不算声明（剥注释）；这是旧 selftest 里唯一值得保留的断言，
  //    现在通过真扫描器验证：注释里那两条不许被算进 "2 个命名"。
  subprocess(
    "⑥ 注释里的 @Index 不算声明（行注释 + 块注释）→ 绿且仍只算 2 条",
    driftTree({
      entity: entitySource(
        `// @Index("idx_dead_line_comment", ["x"])\n/* @Index("idx_dead_block_comment", ["y"]) */`,
      ),
    }),
    { code: 0, contains: ["2 个命名 @Index"], absent: ["idx_dead_line_comment", "idx_dead_block_comment"] },
  );

  // ⑦ partial WHERE 差异 —— **已知盲区**：本守卫只比 名称/表/列序/唯一性，不比 WHERE
  //    谓词。这条用例断言的是「当前不报」，用来把盲区钉成显式契约：哪天有人补上
  //    WHERE 比对，这条用例会转红，届时把它改成「必须报」并把盲区从报告里划掉。
  subprocess(
    "⑦ 【已知盲区】partial WHERE 差异当前不报（守卫不比谓词）",
    driftTree({
      entity: entitySource(
        `@Index("idx_fx_partial", ["deleted_at"], { where: "deleted_at IS NULL" })`,
      ),
      migration: migrationSource([
        ...BASE_DDL,
        // 少了 WHERE 子句：语义上是「全量索引 vs 部分索引」，当前判据看不见
        'CREATE INDEX IF NOT EXISTS "idx_fx_partial" ON "fx_table" ("deleted_at")',
      ]),
    }),
    { code: 0, contains: ["3 个命名 @Index", "✔ 无漂移"], absent: ["漂移（", "列序不匹配"] },
  );

  // ⑧ 扫描面失效：迁移里一条 DDL 都解析不到 → 结构性红（否则「0 条 = 无漂移」永真）
  subprocess(
    "⑧ 迁移 DDL 一条都解析不到 → 结构性红（guard is blind）",
    driftTree({ migration: "export class Fx { async up() {} }\n" }),
    { code: 1, contains: ["未解析到任何索引 DDL", "guard is blind"], absent: ["✔ 无漂移"] },
  );

  // ⑨ 字符串字面量里的 `@Index("…", […])` 是**数据**，不是声明 ——
  //    Round 6 实测形态：实体里留一条说明性常量（`static NOTE = '@Index("old"…)'`）
  //    会凭空造出一条 DDL 里不存在的「死声明」。修复前本用例红（点名 idx_fx_string_doc）。
  subprocess(
    "⑨ 字符串字面量里的 @Index 不算声明（数据 ≠ 装饰器）→ 绿",
    driftTree({
      entity:
        `import { Entity, Index } from "typeorm";\n\n@Entity("fx_table")\n` +
        `@Index("idx_fx_plain", ["a", "b"])\n` +
        `@Index("uq_fx_unique", ["a"], { unique: true })\n` +
        `export class Fx {\n` +
        `  static readonly NOTE = '@Index("idx_fx_string_doc", ["z"]) 是旧写法';\n` +
        `}\n`,
    }),
    {
      code: 0,
      contains: ["2 个命名 @Index", "✔ 无漂移"],
      absent: ["idx_fx_string_doc", "漂移（"],
    },
  );

  // ⑩ 模板串**内部**的 SQL 行注释里提到的 DDL 不算「索引已存在」——
  //    这是 Round 2 `check-migration-symmetry` 那个 bug 的镜像：那边是「字符串里的
  //    throw 被当成代码」，这边是「字符串里的 SQL 注释被当成 DDL」。修复前本用例
  //    **假绿**（注释里的 idx_fx_ghost 顶替了真实缺失的索引）。
  subprocess(
    "⑩ SQL 注释里的 CREATE INDEX 不算已落地 DDL → 仍红（死声明）",
    driftTree({
      entity: entitySource(`@Index("idx_fx_ghost", ["g"])`),
      migration: migrationSource([
        ...BASE_DDL,
        `-- 历史上这里有过 CREATE INDEX "idx_fx_ghost" ON "fx_table" ("g")`,
        "SELECT 1",
      ]),
    }),
    {
      code: 1,
      contains: ["idx_fx_ghost", "在迁移 DDL 中不存在", "synchronize=false 下这是死声明"],
      absent: ["✔ 无漂移"],
    },
  );

  // ⑪ @Index 写在 @Entity **之前**（合法的装饰器堆叠顺序）也必须归属该实体并
  //    参与比对。旧实现只认"此前最近的 @Entity" ⇒ table=null 被静默跳过，
  //    一条 DDL 里根本不存在的死声明会**假绿**（本仓 audit-log / refresh-token
  //    共 4 条正是这种写法）。反证：修复前本用例绿（漏检），修复后必须红。
  subprocess(
    "⑪ @Index 在 @Entity 之前也必须比对（否则死声明静默漏检）→ 红",
    driftTree({
      entity:
        `import { Entity, Index } from "typeorm";\n\n` +
        `@Index("idx_fx_before_entity", ["c"])\n` +
        `@Entity("fx_table")\n` +
        `@Index("idx_fx_plain", ["a", "b"])\n` +
        `@Index("uq_fx_unique", ["a"], { unique: true })\n` +
        `export class Fx {}\n`,
    }),
    {
      code: 1,
      contains: ["idx_fx_before_entity", "在迁移 DDL 中不存在"],
      absent: ["✔ 无漂移"],
    },
  );

  const failed = reportCases(cases, { title: "check-index-drift selftest" });
  if (failed > 0) process.exit(1);
}

// ── CLI ────────────────────────────────────────────────────────────────────
const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop());
if (isMain) {
  if (process.argv.includes("--selftest")) {
    selftest();
  } else {
    const root = resolve(argValue(process.argv, "--root") ?? process.cwd());
    const { errors, checked, unnamed } = check({
      srcDir: join(root, SRC_DIR),
      migrationsDir: join(root, MIGRATIONS_DIR),
    });
    console.log(`check-index-drift: ${checked} 个命名 @Index 声明已比对迁移 DDL；${unnamed} 个未命名声明不比对（新代码应显式命名）`);
    if (errors.length > 0) {
      console.error(`实体 @Index 声明与迁移 DDL 漂移（${errors.length} 项）：`);
      for (const e of errors) console.error(`  - ${e}`);
      process.exit(1);
    }
    console.log("✔ 无漂移");
  }
}
