/**
 * owner-session-dedup-db · 真 PG 进程内集成（验收级别：第 3 级「真实进程内集成」）。
 *
 * 反证对象不是「代码看起来会幂等」，而是**PG 的唯一索引真的把两个并发 INSERT
 * 收敛成一行**，且服务侧 23505 分支真的回读到赢家行：
 *
 *  1. 迁移 1790000000206 的 `up()` 跑在真 PG 上：加列 → 回填（JS computeReviewKey
 *     与 SQL octet_length/sha256 的口径逐字相等）→ 建 partial 唯一索引；存量同键
 *     重复行只回填最早一条，迁移不会在历史重复上挂掉。
 *  2. 两路并发 `AgentSessionService.create` 同一个 reviewKey ⇒ 两个调用都成功、
 *     返回**同一个 id**，库里该 reviewKey 只有一行（无预置行时各自建，赢家一行）。
 *  3. 有预置回填行时，并发 create 都撞 23505 并回读该既有行 ⇒ 不新增会话。
 *  4. 其它 kind 与字段不全的 sop_review 不进唯一索引（reviewKey 恒 NULL）。
 *  5. `down()` 真把索引与列回收。
 *
 * 夹具复用 `batch-write-real-pg.helpers` 的独立 schema（r8pg_<run>）：把
 * `agent_sessions` / `agent_events` 以 LIKE 复制进夹具 schema，迁移与被测 SQL 的
 * 无限定名全部落在夹具里；public 一行不写，afterAll 一把 DROP SCHEMA。
 *
 * Run via:
 *   cd apps/admin-api && NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=4096" \
 *     npx jest --runInBand --config ./test/jest-e2e.json test/session-review-dedup.e2e-spec.ts
 */
import { randomUUID } from "node:crypto";
import type { QueryRunner } from "typeorm";

import { AgentSession } from "../src/modules/agent/entities/agent-session.entity";
import {
  AgentSessionService,
  computeReviewKey,
} from "../src/modules/agent/runtime/agent-session.service";
import { AddAgentSessionReviewDedup1790000000206 } from "../src/migrations/1790000000206-AddAgentSessionReviewDedup";
import {
  SCHEMA,
  admin,
  db,
  setupFixtureDb,
  teardownFixtureDb,
} from "./batch-write-real-pg.helpers";

jest.setTimeout(180_000);

const CREATED_BY = "user:alice";
const CTX_A = {
  sopId: "11111111-1111-4111-8111-111111111111",
  cardHash: "card-a",
  contentHash: "hash-a",
};
const CTX_B = {
  sopId: "22222222-2222-4222-8222-222222222222",
  cardHash: "card-b",
  contentHash: "hash-b",
};
const KEY_A = computeReviewKey({ createdBy: CREATED_BY, context: CTX_A })!;
const KEY_B = computeReviewKey({ createdBy: CREATED_BY, context: CTX_B })!;

const migration = new AddAgentSessionReviewDedup1790000000206();
let service: AgentSessionService;
let legacyOlderId: string;
let legacyNewerId: string;

async function rowsByKey(key: string): Promise<Array<{ id: string }>> {
  return db.query(
    `SELECT "id" FROM "${SCHEMA}"."agent_sessions" WHERE "reviewKey" = $1`,
    [key],
  );
}

async function legacyRow(
  id: string,
  context: Record<string, unknown>,
  createdAt: string,
): Promise<string> {
  const rows = await db.query(
    `INSERT INTO "${SCHEMA}"."agent_sessions"
       ("id", "kind", "status", "triggerSource", "createdBy", "contextJson", "createdAt", "updatedAt")
     VALUES ($1, 'sop_review', 'pending', 'workbench.release-approval', $2, $3::jsonb, $4, $4)
     RETURNING "id"`,
    [id, CREATED_BY, JSON.stringify(context), createdAt],
  );
  return rows[0].id as string;
}

describe("sop_review dedup · real PG (reviewKey)", () => {
  beforeAll(async () => {
    await setupFixtureDb();
    // 夹具表按 public 的当前 DDL 复制（public.agent_sessions 尚无 reviewKey）：
    // 迁移会在这份副本上把列/索引建出来，等于对真 DDL 做一次可重复演练。
    for (const table of ["agent_sessions", "agent_events"]) {
      await admin.query(
        `CREATE TABLE "${SCHEMA}"."${table}" (
           LIKE public."${table}" INCLUDING DEFAULTS INCLUDING CONSTRAINTS
             INCLUDING GENERATED INCLUDING IDENTITY INCLUDING STORAGE INCLUDING COMMENTS
         )`,
      );
    }

    // 历史重复行（正是本迁移要防的形态）：同键两条，最早一条应被回填。
    legacyOlderId = await legacyRow(
      randomUUID(),
      CTX_A,
      "2026-01-01T00:00:00Z",
    );
    legacyNewerId = await legacyRow(
      randomUUID(),
      CTX_A,
      "2026-01-02T00:00:00Z",
    );
    // 另一键 + 字段不全的 sop_review + 其它 kind：后两者不应参与唯一性。
    await legacyRow(randomUUID(), CTX_B, "2026-01-03T00:00:00Z");
    await legacyRow(
      randomUUID(),
      { sopId: CTX_A.sopId },
      "2026-01-04T00:00:00Z",
    );
    await db.query(
      `INSERT INTO "${SCHEMA}"."agent_sessions"
         ("id", "kind", "status", "triggerSource", "createdBy", "contextJson", "createdAt", "updatedAt")
       VALUES ($1, 'incident', 'pending', 'manual', $2, $3::jsonb, now(), now())`,
      [randomUUID(), CREATED_BY, JSON.stringify(CTX_A)],
    );

    // 迁移的 up() 直接跑在夹具 schema 上（IF NOT EXISTS 风格，可重跑）。
    const qr = {
      query: (sql: string, params?: unknown[]) => db.query(sql, params),
    } as unknown as QueryRunner;
    await migration.up(qr);

    service = new AgentSessionService(
      db.getRepository(AgentSession),
      null as never,
      null as never,
      {
        resolveBudget: () => ({
          maxSteps: 40,
          maxTokens: 1000,
          wallClockMs: 60_000,
          maxToolCalls: 20,
        }),
      } as never,
      {
        sessionFinished: async () => undefined,
        staleSweepConverged: async () => undefined,
      } as never,
    );
  });

  afterAll(async () => {
    await teardownFixtureDb();
  });

  it("up()：回填口径与 computeReviewKey 逐字相等；同键历史重复只回填最早一条", async () => {
    const rows = await db.query(
      `SELECT "id", "reviewKey" FROM "${SCHEMA}"."agent_sessions" WHERE "reviewKey" IS NOT NULL ORDER BY "createdAt"`,
    );
    expect(rows).toHaveLength(2); // CTX_A 最早一条 + CTX_B 一条
    const byId = new Map<string, string | null>(
      rows.map((r: { id: string; reviewKey: string }) => [r.id, r.reviewKey]),
    );
    expect(byId.get(legacyOlderId)).toBe(KEY_A);
    expect(byId.get(legacyNewerId)).toBeUndefined(); // 重复行保持 NULL
    const other = rows.find(
      (r: { reviewKey: string }) => r.reviewKey === KEY_B,
    );
    expect(other).toBeDefined();
    expect(KEY_A).not.toBe(KEY_B);

    const partial = await db.query(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND indexname = 'uq_agent_sessions_reviewKey'`,
      [SCHEMA],
    );
    expect(partial).toHaveLength(1);
    expect(partial[0].indexdef).toContain("CREATE UNIQUE INDEX");
    expect(partial[0].indexdef).toContain('"reviewKey"');
    expect(partial[0].indexdef).toContain("IS NOT NULL");
  });

  it("两路并发 create 同 reviewKey（无预置行）⇒ 同一 id、库里只有一行", async () => {
    const before = await rowsByKey(KEY_B);
    expect(before).toHaveLength(1); // 回填的那条先作对照

    // 用第三个键造真正的「两 pod 冷启动同刻都读空」窗口。
    const ctx = {
      sopId: "33333333-3333-4333-8333-333333333333",
      cardHash: "card-c",
      contentHash: "hash-c",
    };
    const key = computeReviewKey({ createdBy: CREATED_BY, context: ctx })!;
    const settled = await Promise.all([
      service
        .create({
          kind: "sop_review",
          triggerSource: "workbench.release-approval",
          createdBy: CREATED_BY,
          context: ctx,
        })
        .then((v) => ({ ok: true as const, v })),
      service
        .create({
          kind: "sop_review",
          triggerSource: "workbench.release-approval",
          createdBy: CREATED_BY,
          context: ctx,
        })
        .then(
          (v) => ({ ok: true as const, v }),
          (e: unknown) => ({ ok: false as const, e }),
        ),
    ]);
    // 两条都必须走完（赢家直接返回，输家 23505 → 回读赢家）。
    expect(settled.every((s) => s.ok)).toBe(true);
    const ids = settled.map((s) => (s.ok ? s.v.id : null));
    expect(ids[0]).not.toBeNull();
    expect(ids[1]).toBe(ids[0]);
    const rows = await rowsByKey(key);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(ids[0]);
  });

  it("预置行存在时，并发 create 都撞 23505 并回读该既有行（不新增会话）", async () => {
    const before = await rowsByKey(KEY_A);
    expect(before.map((r) => r.id)).toEqual([legacyOlderId]);

    const [a, b] = await Promise.all([
      service.create({
        kind: "sop_review",
        triggerSource: "workbench.release-approval",
        createdBy: CREATED_BY,
        context: CTX_A,
      }),
      service.create({
        kind: "sop_review",
        triggerSource: "workbench.release-approval",
        createdBy: CREATED_BY,
        context: CTX_A,
      }),
    ]);
    expect(a.id).toBe(legacyOlderId);
    expect(b.id).toBe(legacyOlderId);
    expect((await rowsByKey(KEY_A)).map((r) => r.id)).toEqual([legacyOlderId]);
  });

  it("其它 kind / 字段不全的 sop_review 不参与唯一索引（reviewKey 恒 NULL）", async () => {
    for (let i = 0; i < 2; i++) {
      await service.create({
        kind: "incident",
        triggerSource: "manual",
        createdBy: CREATED_BY,
        context: CTX_A,
      });
      await service.create({
        kind: "sop_review",
        triggerSource: "manual",
        createdBy: CREATED_BY,
        context: { sopId: CTX_A.sopId, cardHash: CTX_A.cardHash },
      });
    }
    const nullRows = await db.query(
      `SELECT "kind", "reviewKey" FROM "${SCHEMA}"."agent_sessions"
        WHERE "kind" IN ('incident','sop_review') AND "reviewKey" IS NULL`,
    );
    // 2 incident + 2 字段不全 sop_review + 1 回填落选重复行
    expect(nullRows.length).toBeGreaterThanOrEqual(5);
    expect(
      nullRows.every((r: { reviewKey: unknown }) => r.reviewKey === null),
    ).toBe(true);
  });

  it("down()：索引与列逐字回收", async () => {
    const qr = {
      query: (sql: string, params?: unknown[]) => db.query(sql, params),
    } as unknown as QueryRunner;
    await migration.down(qr);
    const cols = await db.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'agent_sessions' AND column_name = 'reviewKey'`,
      [SCHEMA],
    );
    expect(cols).toHaveLength(0);
    const idx = await db.query(
      `SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND indexname = 'uq_agent_sessions_reviewKey'`,
      [SCHEMA],
    );
    expect(idx).toHaveLength(0);
  });
});
