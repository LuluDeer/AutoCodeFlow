/**
 * R13 · task-51 —— `getExecutorMetricsHistory` 的桶表达式**仍是 naive 形态**的源码级守卫。
 *
 * ## 为什么除了真 PG e2e 还要这一条
 *
 * `metrics-bucket-timezone-contract.e2e-spec.ts` 已经在真 PG 上把契约钉成事实
 * （三种会话同一分桶 + 反证）。但那条 spec 要连库、要 2s+、只在 e2e 套件里跑；
 * 而**破坏这条契约的改法**（把 `h.createdAt` 强转成 `timestamptz`、或换成
 * `to_timestamp(...)` 往返）是**一行源码改动**，在 code review 里应该**立刻**可见。
 *
 * 本文件就是那一层：不连库、毫秒级，直接读 `executor.service.ts` 的文本。
 *
 * ## 判据
 *
 * ① 桶表达式里出现 `EXTRACT(EPOCH FROM h.createdAt)`（**裸**列引用，无强转）；
 * ② 该表达式**不含** `::timestamptz` / `AT TIME ZONE` / `to_timestamp` ——
 *    这三者任一出现都会让桶边界随会话时区漂移（见 e2e 的反证用例实测：
 *    `::timestamptz` 让 Asia/Shanghai 会话整体偏 −8h、America/New_York 偏 +5h）。
 * ③ 物理前提：`ExecutorMetricsHistory.createdAt` 仍是 `timestamp`（不是
 *    `timestamptz`）——列类型变了，① 的「naive 语义」就不再成立。
 *
 * ## 脆弱度评估（如实登记，别假装它很结实）
 *
 * 这是**文本判据**，不是 AST。它刻意只锚**表达式片段**而不是整行，所以：
 *   · **能容忍**：prettier 折行、缩进变化、模板字符串换成拼接、`bucketSeconds`
 *     常量改名、注释增删 —— 判据里没有任何一处依赖行号或空白。
 *   · **会误报**：把表达式改写成等价但词形不同的形态（例如
 *     `EXTRACT(EPOCH FROM (h.createdAt))` 多一层括号仍匹配，但
 *     `date_part('epoch', h.createdAt)` 不匹配）⇒ 那时**必须**同步改本判据。
 *     这是有意的取舍：本判据要防的正是「换写法」，换个写法就该有人看一眼。
 *   · **抓不到**：跨函数的「在 A 拼串、在 B 执行」。本仓的写法是谓词与执行相邻，
 *     且 e2e 那条用例覆盖真实行为 —— 两层叠加足够。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getMetadataArgsStorage } from "typeorm";
import { ExecutorMetricsHistory } from "../entities/executor-metrics-history.entity";

const SERVICE_REL = "src/modules/executor/executor.service.ts";

const readService = (): string =>
  // __dirname = src/modules/executor/__tests__ ⇒ 上溯 4 级到 apps/admin-api
  readFileSync(join(__dirname, "..", "..", "..", "..", SERVICE_REL), "utf8");

/** 只留代码：去掉块注释与行注释，避免注释里引用的反例被当成真代码。 */
const codeOnly = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

/** 取桶表达式那一段（`FLOOR(EXTRACT(EPOCH ...` 起到行尾/反引号止）。 */
function bucketExpression(src: string): string {
  const m = /FLOOR\(\s*EXTRACT\(EPOCH[\s\S]{0,200}?`/.exec(src);
  if (!m) {
    throw new Error(
      "未能在 executor.service.ts 里定位桶表达式（`FLOOR(EXTRACT(EPOCH …`）。" +
        "若是有意改写，请同步更新本守卫的判据，而不是删掉它。",
    );
  }
  return m[0];
}

describe("R13 · 桶计算仍是 naive 形态（源码级守卫）", () => {
  it("① 桶表达式对 h.createdAt 做**裸** EXTRACT(EPOCH ...)", () => {
    const expr = bucketExpression(codeOnly(readService()));
    expect(expr).toContain("EXTRACT(EPOCH FROM h.createdAt)");
  });

  it("② 桶表达式不含任何会引入会话时区依赖的写法", () => {
    const expr = bucketExpression(codeOnly(readService()));
    // 三者任一出现，桶边界就开始随部署机时区漂移（真 PG 实测见 e2e 反证）。
    expect(expr).not.toContain("::timestamptz");
    expect(expr).not.toContain("AT TIME ZONE");
    expect(expr).not.toContain("to_timestamp");
  });

  it("③ 物理前提：ExecutorMetricsHistory.createdAt 仍是 timestamp（不是 timestamptz）", () => {
    // 走 TypeORM 的**真元数据**（不是文本匹配）：装饰器把列定义登记在
    // `getMetadataArgsStorage().columns` 里，这是实体最终建表口径的事实源。
    const column = getMetadataArgsStorage().columns.find(
      (c) =>
        c.target === ExecutorMetricsHistory && c.propertyName === "createdAt",
    );
    expect(column).toBeDefined();
    // `@CreateDateColumn()` 不带 `type` ⇒ TypeORM 默认 `timestamp`（naive）。
    // 显式写 `type: "timestamptz"` 会让这里变成 "timestamptz" ⇒ 红。
    const type = (column?.options as { type?: unknown } | undefined)?.type;
    expect(type === undefined || type === "timestamp").toBe(true);
  });

  it("反证：把表达式换成 `::timestamptz` 形态 ⇒ ① / ② 都红", () => {
    // 直接对**改写后的文本**跑同一批判据（不落盘、不改生产代码），证明判据不是恒真。
    const mutated = readService().replace(
      "EXTRACT(EPOCH FROM h.createdAt)",
      "EXTRACT(EPOCH FROM h.createdAt::timestamptz)",
    );
    expect(mutated).not.toBe(readService());
    const expr = bucketExpression(codeOnly(mutated));
    expect(expr).not.toContain("EXTRACT(EPOCH FROM h.createdAt)");
    expect(expr).toContain("::timestamptz");
  });
});
