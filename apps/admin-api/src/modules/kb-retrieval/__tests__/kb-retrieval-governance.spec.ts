import type { DataSource } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import { KbRetrievalService } from "../kb-retrieval.service";
import { KB_RETRIEVAL_UNREVIEWED_SCORE_FACTOR } from "../kb-retrieval.util";

/**
 * W40-11（X-18 敏感级 / X-20 审核生效）：检索侧的治理口径。
 *
 * 钉四件事：
 *  ① 密级旁路：只有 `withSensitivity` 开启时引用卡片才带 `sensitivity`
 *     （默认调用 / HTTP 面响应体不变），NULL 归一为 internal；
 *  ② 未复审且 `updatedAt` 早于 now-30d ⇒ 分数乘 0.5（**只降权不排除**，
 *     命中条数不变、只是排序后退）；
 *  ③ 新写入（未复审但刚改过）不降权；已复审的旧文档也不降权；
 *  ④ 降权条数进审计 detail（`unreviewedDecayed`），不记正文。
 *
 * 验收级别：单测 / 内存替身（假 DataSource 只回固定行），证明分支逻辑与算术，
 * 不证明真 PG 上的排序计划或列是否存在。
 */

const DOC_FRESH = "11111111-1111-4111-8111-111111111111";
const DOC_STALE = "33333333-3333-4333-8333-333333333333";
const CHUNK_FRESH = "22222222-2222-4222-8222-222222222222";
const CHUNK_STALE = "44444444-4444-4444-8444-444444444444";

const DAY_MS = 24 * 60 * 60 * 1000;

/** 一行候选（`retrieve` 的 SELECT 形状）。原文含 1 次「报销」+ 标题含一次 ⇒ raw 1.5。 */
function row(over: Record<string, unknown>): Record<string, unknown> {
  return {
    chunkId: CHUNK_FRESH,
    docId: DOC_FRESH,
    ordinal: 1,
    text: "报销流程：先填单再交主管审批。",
    startOffset: 0,
    endOffset: 16,
    title: "报销制度",
    sensitivity: null,
    reviewedAt: null,
    updatedAt: new Date(),
    ...over,
  };
}

function makeUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 7,
    username: "alice",
    email: "alice@example.com",
    role: UserRole.USER,
    isActive: true,
    ...overrides,
  };
}

function makeAudit() {
  const log = jest.fn(async (_payload: unknown) => undefined);
  return { log } as unknown as AuditService & { log: jest.Mock };
}

function makeService(
  rows: Array<Record<string, unknown>>,
  audit = makeAudit(),
) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const query = jest.fn(async (sql: string, params?: unknown[]) => {
    queries.push({ sql, params: params ?? [] });
    if (sql.includes('FROM "project_members"')) return [];
    return rows;
  });
  const service = new KbRetrievalService(
    {} as never,
    { query } as unknown as DataSource,
    audit,
  );
  return { service, queries, audit };
}

function ago(days: number): Date {
  return new Date(Date.now() - days * DAY_MS);
}

describe("W40-11 检索治理 · 敏感级旁路", () => {
  it("① 默认调用不带 sensitivity（HTTP 契约不变），开启后 NULL 归一 internal", async () => {
    const plain = makeService([
      row({ sensitivity: null, updatedAt: new Date() }),
    ]);
    const plainResult = await plain.service.query(makeUser(), {
      query: "报销",
    });
    expect(plainResult.citations[0]).not.toHaveProperty("sensitivity");
    // 决策所需的事实必须来自 SQL，而不是事后另查一次。
    const sql = plain.queries[plain.queries.length - 1].sql;
    expect(sql).toContain('d."sensitivity"');
    expect(sql).toContain('d."reviewedAt"');
    expect(sql).toContain('d."updatedAt"');

    const off = makeService([
      row({ sensitivity: null, updatedAt: new Date() }),
    ]);
    const internalResult = await off.service.query(
      makeUser(),
      { query: "报销" },
      { withSensitivity: true },
    );
    expect(internalResult.citations[0].sensitivity).toBe("internal");

    const conf = makeService([
      row({ sensitivity: "confidential", updatedAt: new Date() }),
    ]);
    const confResult = await conf.service.query(
      makeUser(),
      { query: "报销" },
      { withSensitivity: true },
    );
    expect(confResult.citations[0].sensitivity).toBe("confidential");
  });
});

describe("W40-11 检索治理 · 未复审降权", () => {
  it("② 未复审 + 超 30 天未改 ⇒ 分数 ×0.5 且排到新写入之后（不是排除）", async () => {
    const { service } = makeService([
      row({
        chunkId: CHUNK_STALE,
        docId: DOC_STALE,
        ordinal: 1,
        reviewedAt: null,
        updatedAt: ago(60),
      }),
      row({
        chunkId: CHUNK_FRESH,
        docId: DOC_FRESH,
        ordinal: 2,
        reviewedAt: null,
        updatedAt: new Date(),
      }),
    ]);

    const result = await service.query(makeUser(), { query: "报销" });

    // 降权 ≠ 排除：两条都还在结果里。
    expect(result.citations).toHaveLength(2);
    expect(result.citations.map((c) => c.docId)).toEqual([
      DOC_FRESH,
      DOC_STALE,
    ]);
    const [fresh, stale] = result.citations;
    expect(fresh.score).toBeCloseTo(1.5, 10);
    expect(stale.score).toBeCloseTo(
      1.5 * KB_RETRIEVAL_UNREVIEWED_SCORE_FACTOR,
      10,
    );
    expect(stale.score).toBeGreaterThan(0);
  });

  it("③ 新写入（未复审但刚改过）不降权；已复审的旧文档也不降权", async () => {
    const fresh = makeService([row({ reviewedAt: null, updatedAt: ago(3) })]);
    const freshResult = await fresh.service.query(makeUser(), {
      query: "报销",
    });
    expect(freshResult.citations[0].score).toBeCloseTo(1.5, 10);

    const reviewed = makeService([
      row({ reviewedAt: ago(2), updatedAt: ago(400) }),
    ]);
    const reviewedResult = await reviewed.service.query(makeUser(), {
      query: "报销",
    });
    expect(reviewedResult.citations[0].score).toBeCloseTo(1.5, 10);
  });

  it("④ 降权条数进审计 detail（证据字段，不记正文）", async () => {
    const { service, audit } = makeService([
      row({
        chunkId: CHUNK_STALE,
        docId: DOC_STALE,
        reviewedAt: null,
        updatedAt: ago(90),
      }),
      row({
        chunkId: CHUNK_FRESH,
        docId: DOC_FRESH,
        ordinal: 2,
        updatedAt: new Date(),
      }),
    ]);

    await service.query(makeUser(), { query: "报销" });

    const payload = (audit.log as jest.Mock).mock.calls[0][0] as {
      action: string;
      detail: Record<string, unknown>;
    };
    expect(payload.action).toBe("kb_retrieval.query");
    expect(payload.detail).toMatchObject({
      citationCount: 2,
      unreviewedDecayed: 1,
    });
    // 审计里不许出现正文片段。
    expect(JSON.stringify(payload.detail)).not.toContain("报销流程");
  });
});
