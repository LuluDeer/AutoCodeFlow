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
    const { svc, approvals } = harness(rows, [5, 2, 2], true);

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

    // total 来自聚合 count（第一笔 count 查询），不逐行拉全表。
    expect(out.total).toBe(5);
    expect(out.page).toBe(2);
    expect(out.pageSize).toBe(20);
    expect(approvals.countQueries.length).toBe(3);
  });

  it("③ 快照可用：current/stale/unknown 与分类纯函数逐分支等价；expiringSoon 独立计数", async () => {
    const rows = [
      makeRow({ approvalKey: "aprs-current", policyFingerprint: CURRENT_FP }),
      makeRow({ approvalKey: "aprs-stale", policyFingerprint: SENTINEL_FP }),
      makeRow({ approvalKey: "aprs-nullfp", policyFingerprint: null }),
    ];
    // counts 顺序：total=3, expiringSoon=1, current=1。
    const { svc } = harness(rows, [3, 1, 1], true);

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
    // counts 顺序：total=2, expiringSoon=0（无第三笔 current 查询）。
    const { svc } = harness(rows, [2, 0], false);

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
    const { svc, approvals } = harness([], [1, 0, 1], true);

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
    const { svc } = harness(rows, [1, 0, 1], true);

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
});
