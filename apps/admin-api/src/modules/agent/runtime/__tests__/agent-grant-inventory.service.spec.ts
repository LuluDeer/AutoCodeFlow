/**
 * R309 · `AgentGrantInventoryService` 单测（替身层级：mock repository + 链式 QueryBuilder
 * 替身）。本层只证明谓词装配 / 分页 / 汇总算术 / 分类回落 / 白名单投影成立；
 * **不证明 SQL 真行为**（innerJoin 命中、索引、count 计划留真栈 e2e / R310 EXPLAIN）。
 *
 * 钉住 brief：
 *  ① 过滤：scope=session / status=granted / expiresAt>now / revokedAt IS NULL +
 *     innerJoin agent_sessions（不 leftJoin）；
 *  ② 排序：expiresAt ASC, approvalKey ASC；分页 offset/limit；total 走 count；
 *  ③ summary 五数与 `classifyGrantPolicyState` 逐分支等价；快照缺席 ⇒ unknown=total、
 *     current/stale=0、每行 unknown/usable=null；
 *  ④ username 双前缀归一化；toolName 精确匹配；
 *  ⑤ 白名单投影：响应不含 preview / argsDigest / policyFingerprint / reason。
 */
import type { Repository } from "typeorm";

import { AgentGrantInventoryService } from "../agent-grant-inventory.service";
import { computeApprovalPolicyFingerprint } from "../agent-approvals.service";

const CURRENT_POLICY = {
  writeRequiresApproval: false,
  dangerousRequiresApproval: true,
  allowDangerous: false,
};
const CURRENT_GATE = true;
const CURRENT_FP = computeApprovalPolicyFingerprint({
  ...CURRENT_POLICY,
  executableSourceGate: CURRENT_GATE,
});
const SENTINEL_FP = "ff".repeat(32);

const SESSION_A = "11111111-1111-1111-1111-111111111111";

/** 白名单投影字段（与响应 DTO 逐字对齐）。 */
const PROJECTED_KEYS = [
  "sessionId",
  "sessionTitle",
  "sessionCreatedBy",
  "approvalKey",
  "toolName",
  "decidedBy",
  "decidedAt",
  "expiresAt",
  "createdAt",
  "policyState",
  "usable",
];

/** CSV 固定表头（顺序与纯函数模块逐字对齐）。 */
const CSV_HEADER =
  "sessionId,sessionTitle,sessionCreatedBy,approvalKey,toolName,decidedBy,decidedAt,expiresAt,createdAt,policyState,usable";

/**
 * 最小 RFC 4180 记录解析状态机（仅本 spec 内使用）：`inQuotes` 翻转 + `""` 转义，
 * 兼容引号内换行——不能 `split("\n")` 数行（含换行单元格会把 1 条记录切成多行）。
 */
function parseCsvRecords(csv: string): string[][] {
  const src = csv.startsWith("\uFEFF") ? csv.slice(1) : csv;
  const records: string[][] = [];
  let record: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      record.push(cell);
      cell = "";
    } else if (ch === "\n") {
      record.push(cell);
      records.push(record);
      record = [];
      cell = "";
    } else if (ch !== "\r") {
      cell += ch;
    }
  }
  if (cell.length > 0 || record.length > 0) {
    record.push(cell);
    records.push(record);
  }
  return records.filter((r) => r.some((c) => c.length > 0));
}

interface RecordedQb {
  joins: string[];
  wheres: string[];
  params: Record<string, unknown>;
  selects: string[];
  orders: Array<[string, string]>;
  offset?: number;
  limit?: number;
}

interface FakeRepo {
  createQueryBuilder: jest.Mock;
  itemQuery: RecordedQb | null;
  countQueries: RecordedQb[];
}

function makeRepo(
  rows: Array<Record<string, unknown>>,
  counts: number[],
): FakeRepo {
  const itemQuery: RecordedQb | null = null;
  const countQueries: RecordedQb[] = [];
  let countIdx = 0;

  const makeQb = (): RecordedQb & Record<string, unknown> => {
    const rec: RecordedQb = {
      joins: [],
      wheres: [],
      params: {},
      selects: [],
      orders: [],
    };
    const qb: any = {
      innerJoin: (_entity: unknown, alias: string, cond: string) => {
        rec.joins.push(`${alias} ${cond}`);
        return qb;
      },
      where: (cond: string, p: Record<string, unknown>) => {
        rec.wheres.push(cond);
        Object.assign(rec.params, p);
        return qb;
      },
      andWhere: (cond: string, p?: Record<string, unknown>) => {
        rec.wheres.push(cond);
        if (p) Object.assign(rec.params, p);
        return qb;
      },
      select: (sel: string, alias?: string) => {
        rec.selects.push(alias ? `${sel} AS ${alias}` : sel);
        return qb;
      },
      addSelect: (sel: string, alias?: string) => {
        rec.selects.push(alias ? `${sel} AS ${alias}` : sel);
        return qb;
      },
      orderBy: (col: string, dir: string) => {
        rec.orders.push([col, dir]);
        return qb;
      },
      addOrderBy: (col: string, dir: string) => {
        rec.orders.push([col, dir]);
        return qb;
      },
      offset: (n: number) => {
        rec.offset = n;
        return qb;
      },
      limit: (n: number) => {
        rec.limit = n;
        return qb;
      },
      // count 走 clone()：替身里 clone 共享同一录制记录（条件/参数一致）。
      clone: () => qb,
      getRawMany: async () => {
        repo.itemQuery = rec;
        return rows;
      },
      getCount: async () => {
        repo.countQueries.push(rec);
        return counts[countIdx++] ?? 0;
      },
    };
    return qb;
  };

  const repo: FakeRepo = {
    itemQuery,
    countQueries,
    createQueryBuilder: jest.fn(() => makeQb()),
  };
  return repo;
}

function makeSnapshot(available: boolean) {
  if (!available) return null;
  return {
    getSnapshot: () => ({
      policy: { ...CURRENT_POLICY },
      executableSourceGate: CURRENT_GATE,
      source: "env" as const,
      refreshedAt: new Date(),
    }),
  };
}

function makeRow(over: Record<string, unknown>) {
  return {
    sessionId: SESSION_A,
    sessionTitle: "e2e session",
    sessionCreatedBy: "user:alice",
    approvalKey: "aprs-k",
    toolName: "stop_deployment",
    decidedBy: "admin",
    decidedAt: new Date("2026-12-10T00:00:00.000Z"),
    expiresAt: new Date("2026-12-17T00:00:00.000Z"),
    createdAt: new Date("2026-12-10T00:00:00.000Z"),
    policyFingerprint: CURRENT_FP,
    ...over,
  };
}

function harness(
  rows: Array<Record<string, unknown>>,
  counts: number[],
  snapshotAvailable: boolean,
) {
  const approvals = makeRepo(rows, counts);
  // R309 收口：`sessionRepo` 注入已删（会话表只用 innerJoin 引用实体，不需要仓储）。
  const svc = new AgentGrantInventoryService(
    approvals as unknown as Repository<never>,
    makeSnapshot(snapshotAvailable) as never,
  );
  return { svc, approvals };
}

describe("R309 · AgentGrantInventoryService", () => {
  it("①② 谓词装配：active session 四条件 + innerJoin 会话；排序 + 分页；total 走 count", async () => {
    const rows = [makeRow({ approvalKey: "aprs-a" })];
    // counts 顺序：summary total=5, expiringSoon=2, summary current=2, filtered total=5。
    const { svc, approvals } = harness(rows, [5, 2, 2, 5], true);

    const out = await svc.list({ page: 2, pageSize: 20 } as never);

    const q = approvals.itemQuery!;
    // innerJoin（不是 leftJoin）孤儿授权随会话清理一并排除。
    expect(q.joins.join(" ")).toContain('s."id" = a."sessionId"');
    expect(q.wheres).toEqual(
      expect.arrayContaining([
        "a.scope = :scope",
        "a.status = :status",
        'a."expiresAt" > :now',
        'a."revokedAt" IS NULL',
      ]),
    );
    expect(q.params.scope).toBe("session");
    expect(q.params.status).toBe("granted");
    // 排序：expiresAt ASC, approvalKey ASC；分页 offset/limit。
    expect(q.orders).toEqual([
      ['a."expiresAt"', "ASC"],
      ['a."approvalKey"', "ASC"],
    ]);
    expect(q.offset).toBe(20);
    expect(q.limit).toBe(20);

    // total 来自过滤后 count（末笔 count 查询），不逐行拉全表。
    expect(out.total).toBe(5);
    expect(out.page).toBe(2);
    expect(out.pageSize).toBe(20);
    // summary total / expiringSoon / summary current + filtered total。
    expect(approvals.countQueries.length).toBe(4);
  });

  it("③ 快照可用：current/stale/unknown 与分类纯函数逐分支等价；expiringSoon 独立计数", async () => {
    const rows = [
      makeRow({ approvalKey: "aprs-current", policyFingerprint: CURRENT_FP }),
      makeRow({ approvalKey: "aprs-stale", policyFingerprint: SENTINEL_FP }),
      makeRow({ approvalKey: "aprs-nullfp", policyFingerprint: null }),
    ];
    // counts 顺序：summary total=3, expiringSoon=1, summary current=1, filtered total=3。
    const { svc } = harness(rows, [3, 1, 1, 3], true);

    const out = await svc.list({} as never);

    expect(out.summary).toEqual({
      total: 3,
      current: 1,
      stale: 2,
      unknown: 0,
      expiringSoon: 1,
    });
    const byKey = new Map(out.items.map((r) => [r.approvalKey, r]));
    expect(byKey.get("aprs-current")).toMatchObject({
      policyState: "current",
      usable: true,
    });
    expect(byKey.get("aprs-stale")).toMatchObject({
      policyState: "stale",
      usable: false,
    });
    expect(byKey.get("aprs-nullfp")).toMatchObject({
      policyState: "stale",
      usable: false,
    });
  });

  it("③b 快照缺席：current=stale=0、unknown=total；每行 unknown/usable=null，仍 200 不 503", async () => {
    const rows = [
      makeRow({ approvalKey: "aprs-x", policyFingerprint: CURRENT_FP }),
      makeRow({ approvalKey: "aprs-y", policyFingerprint: null }),
    ];
    // counts 顺序：summary total=2, expiringSoon=0（无第三笔 current 查询）, filtered total=2。
    const { svc } = harness(rows, [2, 0, 2], false);

    const out = await svc.list({} as never);

    expect(out.summary).toEqual({
      total: 2,
      current: 0,
      stale: 0,
      unknown: 2,
      expiringSoon: 0,
    });
    for (const item of out.items) {
      expect(item.policyState).toBe("unknown");
      expect(item.usable).toBeNull();
    }
  });

  it("④ username 双前缀归一化；toolName 精确匹配进参数", async () => {
    const { svc, approvals } = harness([], [1, 0, 1, 1], true);

    await svc.list({
      username: "user:alice",
      toolName: "stop_deployment",
    } as never);
    const q1 = approvals.itemQuery!;
    expect(q1.params.owner).toBe("user:alice");
    expect(q1.params.toolName).toBe("stop_deployment");

    await svc.list({ username: "bob" } as never);
    const q2 = approvals.itemQuery!;
    expect(q2.params.owner).toBe("user:bob");
  });

  it("⑤ 白名单投影：键集恰为 11 个核对字段；不出域 preview/argsDigest/policyFingerprint/reason", async () => {
    const rows = [
      makeRow({
        approvalKey: "aprs-projected",
        preview: '{"args":{"secret":"hunter2"}}',
        argsDigest: "digest-abc",
        reason: "原始撤销原因",
      }),
    ];
    const { svc } = harness(rows, [1, 0, 1, 1], true);

    const out = await svc.list({} as never);
    expect(out.items).toHaveLength(1);
    const item = out.items[0];

    expect(Object.keys(item).sort()).toEqual([...PROJECTED_KEYS].sort());
    const serialized = JSON.stringify(item);
    expect(serialized).not.toContain("preview");
    expect(serialized).not.toContain("argsDigest");
    expect(serialized).not.toContain("policyFingerprint");
    expect(serialized).not.toContain("reason");
    expect(serialized).not.toContain("hunter2");
    // sessionCreatedBy 原样返回，不截断。
    expect(item.sessionCreatedBy).toBe("user:alice");
  });

  it("⑥ 快照可用：current/stale/unknown 谓词逐条落在 SQL 片段与参数上；total 与 summary 分离", async () => {
    const rows = [
      makeRow({ approvalKey: "aprs-current", policyFingerprint: CURRENT_FP }),
      makeRow({ approvalKey: "aprs-stale", policyFingerprint: SENTINEL_FP }),
      makeRow({ approvalKey: "aprs-nullfp", policyFingerprint: null }),
    ];

    // current：指纹相等；filtered total=1，summary.total 仍为全集 3。
    const avail = (counts: number[]) => harness(rows, counts, true);
    let t = avail([3, 1, 1, 1]);
    let out = await t.svc.list({ policyState: "current" } as never);
    let q = t.approvals.itemQuery!;
    expect(q.wheres).toContain('a."policyFingerprint" = :fp');
    expect(q.params.fp).toBe(CURRENT_FP);
    expect(out.total).toBe(1);
    expect(out.summary.total).toBe(3);
    expect(out.summary.current).toBe(1);

    // stale：IS DISTINCT FROM（含 NULL 指纹行）；filtered total=2，summary.total 仍 3。
    t = avail([3, 1, 1, 2]);
    out = await t.svc.list({ policyState: "stale" } as never);
    q = t.approvals.itemQuery!;
    expect(q.wheres).toContain('a."policyFingerprint" IS DISTINCT FROM :fp');
    expect(q.params.fp).toBe(CURRENT_FP);
    expect(out.total).toBe(2);
    expect(out.summary.total).toBe(3);
    expect(out.summary.stale).toBe(2);

    // unknown：快照可用时不可达，恒 0 行。
    t = avail([3, 1, 1, 0]);
    out = await t.svc.list({ policyState: "unknown" } as never);
    q = t.approvals.itemQuery!;
    expect(q.wheres).toContain("1 = 0");
    expect(out.total).toBe(0);
    expect(out.summary.total).toBe(3);
  });

  it("⑦ 快照缺席：unknown 不加额外谓词；current/stale 恒 0 行", async () => {
    const rows = [
      makeRow({ approvalKey: "aprs-x", policyFingerprint: CURRENT_FP }),
      makeRow({ approvalKey: "aprs-y", policyFingerprint: null }),
    ];
    const absent = (counts: number[]) => harness(rows, counts, false);

    // unknown：全部 active 行，无状态谓词。
    let t = absent([2, 0, 2]);
    let out = await t.svc.list({ policyState: "unknown" } as never);
    let q = t.approvals.itemQuery!;
    expect(q.wheres.some((w) => /policyFingerprint|1 = 0/.test(w))).toBe(false);
    expect(out.total).toBe(2);
    expect(out.summary.unknown).toBe(2);

    // current / stale：快照缺席不可达，恒 0 行。
    for (const state of ["current", "stale"] as const) {
      t = absent([2, 0, 0]);
      out = await t.svc.list({ policyState: state } as never);
      q = t.approvals.itemQuery!;
      expect(q.wheres).toContain("1 = 0");
      expect(out.total).toBe(0);
    }
  });

  it("⑨ exportCsv 复用同一装配：谓词/排序/白名单投影与列表一致；无 offset，仅 limit(10001)；不跑 summary count", async () => {
    const rows = [makeRow({ approvalKey: "aprs-csv" })];
    // 导出不查 summary，counts 留空。
    const { svc, approvals } = harness(rows, [], true);

    const result = await svc.exportCsv({ policyState: "current" } as never);
    const q = approvals.itemQuery!;

    // 同一套 base 谓词 + innerJoin（不复制第二份过滤）。
    expect(q.joins.join(" ")).toContain('s."id" = a."sessionId"');
    expect(q.wheres).toEqual(
      expect.arrayContaining([
        "a.scope = :scope",
        "a.status = :status",
        'a."expiresAt" > :now',
        'a."revokedAt" IS NULL',
        'a."policyFingerprint" = :fp',
      ]),
    );
    // 同一排序；白名单投影列齐备。
    expect(q.orders).toEqual([
      ['a."expiresAt"', "ASC"],
      ['a."approvalKey"', "ASC"],
    ]);
    for (const alias of [
      "sessionId",
      "sessionTitle",
      "sessionCreatedBy",
      "approvalKey",
      "toolName",
      "decidedBy",
      "decidedAt",
      "expiresAt",
      "createdAt",
    ]) {
      expect(q.selects.join("\n")).toContain(`AS ${alias}`);
    }
    // 导出无分页 offset；只多取 1 行判断超限；不跑 summary count。
    expect(q.offset).toBeUndefined();
    expect(q.limit).toBe(10_001);
    expect(approvals.countQueries).toHaveLength(0);

    // CSV 形态：BOM + 行键落盘；指纹不出域。
    expect(result.csv.startsWith("\uFEFF")).toBe(true);
    expect(result.csv).toContain("aprs-csv");
    expect(result.csv).not.toContain("policyFingerprint");
    expect(result).toMatchObject({
      rowCount: 1,
      limit: 10_000,
      truncated: false,
    });
  });

  it("⑩ exportCsv 超限分支：QB limit=10001；CSV 截断到 10000 行并追加标记；表头 11 列；BOM 仅开头一次", async () => {
    // Array.from 工厂逐行造新对象，避免共享同一引用导致投影断言失真。
    const rows = Array.from({ length: 10_001 }, (_, i) =>
      makeRow({ approvalKey: `aprs-cap-${i}` }),
    );
    const { svc, approvals } = harness(rows, [], true);

    const result = await svc.exportCsv({} as never);
    const q = approvals.itemQuery!;

    // 多取 1 行判断超限；不是分页的 offset/limit。
    expect(q.limit).toBe(10_001);
    expect(q.offset).toBeUndefined();
    expect(result).toMatchObject({
      rowCount: 10_000,
      limit: 10_000,
      truncated: true,
    });

    const records = parseCsvRecords(result.csv);
    // 表头仍是那 11 列、逐字一致。
    expect(records[0]).toHaveLength(11);
    expect(records[0].join(",")).toBe(CSV_HEADER);

    // 数据行恰好 10 000；最后一条记录是有痕截断标记。
    const marker = records[records.length - 1];
    const dataRows = records.slice(1, -1);
    expect(dataRows).toHaveLength(10_000);
    expect(marker[0]).toBe("# truncated at 10000 rows");

    // BOM 只出现在文件开头，不随数据行重复。
    expect(result.csv.indexOf("\uFEFF")).toBe(0);
    expect(result.csv.lastIndexOf("\uFEFF")).toBe(0);
  });

  it("⑪ 反向对照：恰好 10 000 行不出现截断标记，数据行正好 10 000（区分「恰好 10k」与「超过 10k」）", async () => {
    const rows = Array.from({ length: 10_000 }, (_, i) =>
      makeRow({ approvalKey: `aprs-exact-${i}` }),
    );
    const { svc } = harness(rows, [], true);

    const result = await svc.exportCsv({} as never);
    expect(result.csv).not.toContain("# truncated");
    expect(parseCsvRecords(result.csv).slice(1)).toHaveLength(10_000);
    expect(result).toMatchObject({ rowCount: 10_000, truncated: false });
  });

  it("⑧ 未传 policyState：items QB 不出现任何状态谓词（与 R309 行为一致）", async () => {
    const rows = [makeRow({ approvalKey: "aprs-a" })];
    const { svc, approvals } = harness(rows, [3, 1, 1, 3], true);

    await svc.list({} as never);
    const q = approvals.itemQuery!;
    expect(q.wheres.every((w) => !/policyFingerprint|1 = 0/.test(w))).toBe(
      true,
    );
  });
});
