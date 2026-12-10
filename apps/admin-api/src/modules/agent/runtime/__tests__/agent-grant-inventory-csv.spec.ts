/**
 * R314 · `agent-grant-inventory-csv.ts` 纯函数单测（替身层级：无 IO、无 DB）。
 * 钉住：BOM、表头逐字、日期 ISO / null 空串、usable 三态、公式注入六前缀、
 * 逗号/双引号/换行 RFC 4180 转义、截断标记阈值、末尾换行。
 */
import {
  buildGrantInventoryCsv,
  buildGrantInventoryCsvWithMeta,
  grantInventoryCsvHeaderRow,
  GRANT_INVENTORY_CSV_HEADER,
  type GrantInventoryCsvRow,
} from "../agent-grant-inventory-csv";

function row(over: Partial<GrantInventoryCsvRow> = {}): GrantInventoryCsvRow {
  return {
    sessionId: "s-1",
    sessionTitle: "session title",
    sessionCreatedBy: "user:alice",
    approvalKey: "aprs-1",
    toolName: "stop_deployment",
    decidedBy: "admin",
    decidedAt: new Date("2026-12-10T00:00:00.000Z"),
    expiresAt: null,
    createdAt: new Date("2026-12-10T00:00:00.000Z"),
    policyState: "current",
    usable: true,
    ...over,
  };
}

describe("R314 · grant inventory CSV pure helpers", () => {
  it("① 以 UTF-8 BOM 开头；表头逐字等于固定列序；末尾保留一个换行", () => {
    const csv = buildGrantInventoryCsv([row()]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.endsWith("\n")).toBe(true);

    const lines = csv.slice(1).split("\n");
    expect(lines[0]).toBe(GRANT_INVENTORY_CSV_HEADER.join(","));
    expect(grantInventoryCsvHeaderRow()).toBe(
      GRANT_INVENTORY_CSV_HEADER.join(","),
    );
    // 末尾换行产生一个空尾段。
    expect(lines[lines.length - 1]).toBe("");
  });

  it("② 日期落 ISO-8601 UTC；null 时间 → 空串；usable 三态 true/false/空", () => {
    const csv = buildGrantInventoryCsv([
      row({
        approvalKey: "aprs-null",
        decidedAt: null,
        expiresAt: null,
        usable: null,
      }),
      row({ approvalKey: "aprs-false", usable: false }),
    ]);
    const [, lineNull, lineFalse] = csv.slice(1).split("\n");

    // 非空 createdAt 保持 ISO；decidedAt/expiresAt null 出现在对应空字段。
    expect(lineNull).toContain("2026-12-10T00:00:00.000Z");
    const nullCells = lineNull.split(",");
    // decidedAt(6)、expiresAt(7) 为空；usable(10) 为空。
    expect(nullCells[6]).toBe("");
    expect(nullCells[7]).toBe("");
    expect(nullCells[10]).toBe("");

    const falseCells = lineFalse.split(",");
    expect(falseCells[10]).toBe("false");
  });

  it("③ 公式注入六前缀都被单引号前缀防护（= + - @ tab CR）", () => {
    const dirty: Array<[string, string]> = [
      ["eq", '=HYPERLINK("http://evil","x")'],
      ["plus", "+1"],
      ["minus", "-1"],
      ["at", "@x"],
      ["tab", "\tx"],
      ["cr", "\rx"],
    ];
    for (const [label, value] of dirty) {
      const csv = buildGrantInventoryCsv([
        row({ approvalKey: `aprs-${label}`, sessionTitle: value }),
      ]);
      const line = csv.slice(1).split("\n")[1];
      // 前缀防护单引号在 RFC 4180 包裹之前；单元格片段必须含 `'<前缀>`。
      expect(line).toMatch(/'[=+\-@\t\r]/);
    }
  });

  it("④ 含逗号/双引号/换行的值被引号包裹，内部双引号翻倍", () => {
    const csv = buildGrantInventoryCsv([row({ sessionTitle: 'a,b"c\nd' })]);
    // 整个标题单元格被包裹：内部 `"` 翻倍成 `""`；换行留在引号内（仍是同一行记录）。
    expect(csv).toContain('"a,b""c\nd"');
  });

  it("⑤ 恰好 10 000 行不出现截断标记；10 001 行截断到 10 000 并追加标记行", () => {
    const atCap = buildGrantInventoryCsv(
      Array.from({ length: 10_000 }, (_, i) =>
        row({ approvalKey: `aprs-${i}` }),
      ),
    );
    expect(atCap).not.toContain("# truncated at 10000 rows");
    // 表头 + 10 000 数据行 + 末尾换行产生的空段。
    expect(atCap.slice(1).split("\n")).toHaveLength(10_000 + 2);

    const over = buildGrantInventoryCsv(
      Array.from({ length: 10_001 }, (_, i) =>
        row({ approvalKey: `aprs-${i}` }),
      ),
    );
    expect(over).toContain("# truncated at 10000 rows");
    // 表头 + 10 000 数据行 + 标记行 + 末尾空段。
    expect(over.slice(1).split("\n")).toHaveLength(10_000 + 3);
  });

  it("⑥ 不导出指纹/预览/参数/原因字段（表头与行集合仅 11 列）", () => {
    expect([...GRANT_INVENTORY_CSV_HEADER]).toHaveLength(11);
    const csv = buildGrantInventoryCsv([row()]);
    expect(csv).not.toContain("policyFingerprint");
    expect(csv).not.toContain("preview");
    expect(csv).not.toContain("argsDigest");
    expect(csv).not.toContain("reason");
  });

  it("⑦ 元数据与文本同源：恰好 cap 时 truncated=false；超一行时 true 且 rowCount=cap", () => {
    const atCap = buildGrantInventoryCsvWithMeta(
      Array.from({ length: 10_000 }, (_, i) =>
        row({ approvalKey: `aprs-${i}` }),
      ),
    );
    expect(atCap.truncated).toBe(false);
    expect(atCap.rowCount).toBe(10_000);
    expect(atCap.limit).toBe(10_000);
    expect(atCap.csv).toBe(
      buildGrantInventoryCsv(
        Array.from({ length: 10_000 }, (_, i) =>
          row({ approvalKey: `aprs-${i}` }),
        ),
      ),
    );

    const over = buildGrantInventoryCsvWithMeta(
      Array.from({ length: 10_001 }, (_, i) =>
        row({ approvalKey: `aprs-${i}` }),
      ),
    );
    expect(over.truncated).toBe(true);
    expect(over.rowCount).toBe(10_000);
    expect(over.csv).toContain("# truncated at 10000 rows");
  });
});
