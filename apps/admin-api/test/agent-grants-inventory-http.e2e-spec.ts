/**
 * R309 · 真栈 HTTP e2e：全局会话级免审授权盘点 `GET /agent/grants`
 * （AGENTS §4.4 第 3 级：真 AppModule + 真 PG `autoflow_test` + Redis + supertest，
 * 不退化成 mock）。
 *
 * 覆盖路径：
 *  · 只回 active session 授权：expired / scope=once / status=revoked 行不出现；
 *  · innerJoin 会话：孤儿授权不展示（夹具均挂在真实会话上）；
 *  · summary 五数与分页无关；过滤条件下 current/stale/unknown/expiringSoon 数值钉死；
 *  · username 过滤（含 `user:` 前缀入参双形态）与 toolName 精确匹配；
 *  · 分页 total 稳定、第二页与第一页键不重复；
 *  · 白名单投影：响应 JSON 全文不含 preview / argsDigest / policyFingerprint / reason；
 *  · 鉴权：无 token 401；真注册低权 USER 403。
 *
 * 装配：复用 test/helpers/app.helper.ts 的 createTestApp() / loginAsAdmin()。
 * createTestApp 不调 setGlobalPrefix（前缀只在 main.ts），故 e2e 用裸路径 `/agent/grants`。
 *
 * 隔离：只在显式 test/e2e 库上跑（同 agent-policy-snapshot-http 保护）。夹具会话 / 审批 /
 * 低权 USER 按 runId 唯一键在 afterAll 回收；`audit_logs` append-only，只读不删。
 *
 * 运行（本机实测通过）：
 *   DB_HOST=127.0.0.1 REDIS_HOST=127.0.0.1 DB_DATABASE=autoflow_test \
 *   DB_USERNAME=autoflow DB_PASSWORD=<取自 .env> ADMIN_TEST_PASS=<取自 .env INITIAL_ADMIN_PASSWORD> \
 *   npm run test:e2e -- --runInBand --testPathPatterns agent-grants-inventory-http
 */
import { createHash, randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { DataSource } from "typeorm";

import { createTestApp, loginAsAdmin } from "./helpers/app.helper";

jest.setTimeout(120_000);

/** 直插审批单的种子形状（列口径对齐 agent-approval.entity.ts）。 */
interface ApprovalSeed {
  approvalKey: string;
  sessionId: string;
  toolName: string;
  reason: string;
  argsDigest: string | null;
  preview: string | null;
  status: "pending" | "granted" | "denied" | "revoked";
  scope: "once" | "session";
  policyFingerprint: string | null;
  expiresAt: Date | null;
  decidedBy: string | null;
  decidedAt: Date | null;
  revokedAt?: Date | null;
  revokedBy?: string | null;
}

describe("R309 · 全局会话级免审授权盘点（真栈 e2e）", () => {
  let app: INestApplication;
  let db: DataSource;
  let adminToken: string;
  let userToken: string | null = null;
  let userId: number | null = null;

  const runId = randomUUID().replace(/-/g, "").slice(0, 12);
  const actorA = `e2e-grant-a-${runId}`;
  const actorB = `e2e-grant-b-${runId}`;
  let sidA: string;
  let sidB: string;

  // sidA 夹具行键。
  const keyCurrent = `aprs-sidA-current-${runId}`;
  const keyStale = `aprs-sidA-stale-${runId}`;
  const keyNullFp = `aprs-sidA-nullfp-${runId}`;
  const keyExpired = `aprs-sidA-expired-${runId}`;
  const keyOnce = `aprs-sidA-once-${runId}`;
  const keyRevoked = `aprs-sidA-revoked-${runId}`;
  // sidB 夹具行键。
  const keyBCurrent = `aprs-sidB-current-${runId}`;

  /** 64 位 sha256 hex 占位（argsDigest 用；指纹由快照 / 哨兵另给）。 */
  const digest = (salt: string) =>
    createHash("sha256").update(`${runId}|${salt}`).digest("hex");

  async function seedSession(
    createdBy: string,
    title: string,
  ): Promise<string> {
    const id = randomUUID();
    await db.query(
      `INSERT INTO agent_sessions (id, kind, "triggerSource", "createdBy", status, title)
       VALUES ($1, 'incident', 'e2e', $2, 'waiting_input', $3)`,
      [id, createdBy, title],
    );
    return id;
  }

  async function seedApproval(row: ApprovalSeed): Promise<void> {
    await db.query(
      `INSERT INTO agent_approvals
         ("approvalKey", "sessionId", "toolName", reason, "argsDigest", preview,
          status, scope, "policyFingerprint", "expiresAt", "decidedBy", "decidedAt",
          "revokedAt", "revokedBy")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        row.approvalKey,
        row.sessionId,
        row.toolName,
        row.reason,
        row.argsDigest,
        row.preview,
        row.status,
        row.scope,
        row.policyFingerprint,
        row.expiresAt,
        row.decidedBy,
        row.decidedAt,
        row.revokedAt ?? null,
        row.revokedBy ?? null,
      ],
    );
  }

  async function fetchGrants(query: Record<string, string | number> = {}) {
    const qs = new URLSearchParams(
      Object.entries(query).map(([k, v]) => [k, String(v)]),
    ).toString();
    const res = await request(app.getHttpServer())
      .get(`/agent/grants${qs ? `?${qs}` : ""}`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    const body = res.body?.data ?? res.body;
    return { res, body };
  }

  beforeAll(async () => {
    const dbName = process.env.DB_DATABASE ?? "";
    if (!/(^|_)(test|e2e)(_|$)/i.test(dbName)) {
      throw new Error(
        `grants-inventory http e2e 需要显式 test/e2e 库（收到 DB_DATABASE=${dbName || "<empty>"}）`,
      );
    }

    app = await createTestApp();
    db = app.get(DataSource);
    adminToken = await loginAsAdmin(app);
    expect(adminToken).toBeTruthy();

    // 当前策略指纹（与快照端点同口径）：current 行对齐它，保证 current 断言有同源基准。
    const snapRes = await request(app.getHttpServer())
      .get("/agent/policy/snapshot")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(snapRes.status).toBe(200);
    const snapshot = snapRes.body?.data ?? snapRes.body;
    const currentFp: string = snapshot.fingerprint;
    expect(currentFp).toMatch(/^[0-9a-f]{64}$/);
    const sentinelFp = "ff".repeat(32);

    sidA = await seedSession(`user:${actorA}`, `e2e inventory A ${runId}`);
    sidB = await seedSession(`user:${actorB}`, `e2e inventory B ${runId}`);

    const now = Date.now();
    const approver = `e2e-approver-${runId}`;
    const base = {
      decidedBy: approver,
      decidedAt: new Date(now),
      argsDigest: digest("base"),
      preview: null,
      reason: "e2e inventory fixture",
    };

    // ① sidA · current（24h 内到期 ⇒ expiringSoon）。
    await seedApproval({
      ...base,
      approvalKey: keyCurrent,
      sessionId: sidA,
      toolName: "stop_deployment",
      status: "granted",
      scope: "session",
      policyFingerprint: currentFp,
      expiresAt: new Date(now + 3_600_000),
      revokedAt: null,
      revokedBy: null,
    });
    // ② sidA · stale（哨兵指纹，24h 之后到期）。
    await seedApproval({
      ...base,
      approvalKey: keyStale,
      sessionId: sidA,
      toolName: "stop_deployment",
      status: "granted",
      scope: "session",
      policyFingerprint: sentinelFp,
      expiresAt: new Date(now + 2 * 86_400_000),
      revokedAt: null,
      revokedBy: null,
    });
    // ③ sidA · NULL 指纹（存量旧单口径）⇒ stale。
    await seedApproval({
      ...base,
      approvalKey: keyNullFp,
      sessionId: sidA,
      toolName: "rollback_pipeline",
      status: "granted",
      scope: "session",
      policyFingerprint: null,
      expiresAt: new Date(now + 3 * 86_400_000),
      revokedAt: null,
      revokedBy: null,
    });
    // ④ sidA · 已过期（必须不出现）。
    await seedApproval({
      ...base,
      approvalKey: keyExpired,
      sessionId: sidA,
      toolName: "stop_deployment",
      status: "granted",
      scope: "session",
      policyFingerprint: currentFp,
      expiresAt: new Date(now - 3_600_000),
      revokedAt: null,
      revokedBy: null,
    });
    // ⑤ sidA · scope=once（必须不出现）。
    await seedApproval({
      ...base,
      approvalKey: keyOnce,
      sessionId: sidA,
      toolName: "stop_deployment",
      status: "granted",
      scope: "once",
      policyFingerprint: currentFp,
      expiresAt: new Date(now + 3_600_000),
      revokedAt: null,
      revokedBy: null,
    });
    // ⑥ sidA · 已撤销（必须不出现）。
    await seedApproval({
      ...base,
      approvalKey: keyRevoked,
      sessionId: sidA,
      toolName: "stop_deployment",
      status: "revoked",
      scope: "session",
      policyFingerprint: sentinelFp,
      expiresAt: new Date(now + 3_600_000),
      revokedAt: new Date(now),
      revokedBy: approver,
    });
    // ⑦ sidB · current（另一发起人，username 过滤时不串台）。
    await seedApproval({
      ...base,
      approvalKey: keyBCurrent,
      sessionId: sidB,
      toolName: "stop_deployment",
      status: "granted",
      scope: "session",
      policyFingerprint: currentFp,
      expiresAt: new Date(now + 86_400_000),
      revokedAt: null,
      revokedBy: null,
    });
  });

  afterAll(async () => {
    try {
      if (db) {
        for (const sid of [sidA, sidB]) {
          if (!sid) continue;
          await db.query(`DELETE FROM agent_approvals WHERE "sessionId" = $1`, [
            sid,
          ]);
          await db.query(`DELETE FROM agent_events WHERE "sessionId" = $1`, [
            sid,
          ]);
          await db.query(`DELETE FROM agent_sessions WHERE id = $1`, [sid]);
        }
        for (const sid of [sidA, sidB]) {
          if (!sid) continue;
          const left = await db.query(
            `SELECT count(*)::int AS n FROM agent_approvals WHERE "sessionId" = $1`,
            [sid],
          );
          expect(Number(left[0]?.n ?? -1)).toBe(0);
        }
      }
      if (db && userId !== null) {
        await db.query('DELETE FROM refresh_tokens WHERE "userId" = $1', [
          userId,
        ]);
        await db.query("DELETE FROM users WHERE id = $1", [userId]);
      }
    } finally {
      await app?.close();
    }
  });

  it("① 只回 active session 授权：expired/once/revoked 不出现；owner A 过滤下 summary 五数钉死", async () => {
    const { body } = await fetchGrants({ username: actorA });
    const keys = body.items.map((r: { approvalKey: string }) => r.approvalKey);

    // active 三行：current / stale / nullFp；过期 / once / revoked 全部排除。
    expect([...keys].sort()).toEqual([keyCurrent, keyNullFp, keyStale].sort());
    expect(keys).not.toContain(keyExpired);
    expect(keys).not.toContain(keyOnce);
    expect(keys).not.toContain(keyRevoked);

    // summary 与分页无关：owner A 口径 total=3 / current=1 / stale=2 / unknown=0 / expiringSoon=1。
    expect(body.summary).toEqual({
      total: 3,
      current: 1,
      stale: 2,
      unknown: 0,
      expiringSoon: 1,
    });
    expect(body.total).toBe(3);
    expect(body.page).toBe(1);
    expect(body.pageSize).toBe(20);

    const byKey = new Map(
      body.items.map((r: Record<string, unknown>) => [r.approvalKey, r]),
    );
    expect(byKey.get(keyCurrent)).toMatchObject({
      policyState: "current",
      usable: true,
      sessionCreatedBy: `user:${actorA}`,
    });
    expect(byKey.get(keyStale)).toMatchObject({
      policyState: "stale",
      usable: false,
    });
    expect(byKey.get(keyNullFp)).toMatchObject({
      policyState: "stale",
      usable: false,
    });
  });

  it("② username 带 `user:` 前缀入参等价；另一发起人不串台", async () => {
    const prefixed = await fetchGrants({ username: `user:${actorA}` });
    expect(
      prefixed.body.items
        .map((r: { approvalKey: string }) => r.approvalKey)
        .sort(),
    ).toEqual([keyCurrent, keyNullFp, keyStale].sort());

    const other = await fetchGrants({ username: actorB });
    expect(
      other.body.items.map((r: { approvalKey: string }) => r.approvalKey),
    ).toEqual([keyBCurrent]);
    expect(other.body.summary.total).toBe(1);
    expect(other.body.summary.current).toBe(1);
  });

  it("③ toolName 精确匹配；组合过滤收窄到 current 行", async () => {
    const byTool = await fetchGrants({ toolName: "rollback_pipeline" });
    expect(
      byTool.body.items.map((r: { approvalKey: string }) => r.approvalKey),
    ).toEqual([keyNullFp]);

    const combo = await fetchGrants({
      username: actorA,
      toolName: "stop_deployment",
    });
    expect(
      combo.body.items
        .map((r: { approvalKey: string }) => r.approvalKey)
        .sort(),
    ).toEqual([keyCurrent, keyStale].sort());
  });

  it("④ 分页：total 稳定、第二页与第一页键不重复", async () => {
    const page1 = await fetchGrants({ username: actorA, pageSize: 1, page: 1 });
    const page2 = await fetchGrants({ username: actorA, pageSize: 1, page: 2 });
    expect(page1.body.total).toBe(3);
    expect(page2.body.total).toBe(3);
    expect(page1.body.items).toHaveLength(1);
    expect(page2.body.items).toHaveLength(1);
    expect(page1.body.items[0].approvalKey).not.toBe(
      page2.body.items[0].approvalKey,
    );
  });

  it("⑤ 白名单投影：响应全文不含 preview/argsDigest/policyFingerprint/reason 键名", async () => {
    const { res } = await fetchGrants({ username: actorA });
    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain("preview");
    expect(serialized).not.toContain("argsDigest");
    expect(serialized).not.toContain("policyFingerprint");
    expect(serialized).not.toContain("reason");

    const row = (res.body?.data ?? res.body).items[0] as Record<
      string,
      unknown
    >;
    expect(Object.keys(row).sort()).toEqual(
      [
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
      ].sort(),
    );
  });

  it("⑦ policyState 三态过滤：items/total 随状态收窄；三次 summary 完全相同且为全集口径", async () => {
    const byState: Record<
      string,
      { items: string[]; total: number; summary: Record<string, number> }
    > = {};
    for (const state of ["current", "stale", "unknown"] as const) {
      const { body } = await fetchGrants({
        username: actorA,
        policyState: state,
      });
      byState[state] = {
        items: body.items.map((r: { approvalKey: string }) => r.approvalKey),
        total: body.total,
        summary: body.summary,
      };
    }

    // current：仅指纹一致行。
    expect([...byState.current.items].sort()).toEqual([keyCurrent]);
    expect(byState.current.total).toBe(1);
    // stale：哨兵指纹行 + NULL 指纹行都在（NULL 归 stale）。
    expect([...byState.stale.items].sort()).toEqual(
      [keyNullFp, keyStale].sort(),
    );
    expect(byState.stale.total).toBe(2);
    // unknown：快照可用时此态不可达，恒 0 行。
    expect(byState.unknown.items).toEqual([]);
    expect(byState.unknown.total).toBe(0);

    // 三次 summary 钉死为全集口径（owner A：total=3 / current=1 / stale=2 / unknown=0），
    // 不随 policyState 跳动。
    const fullSummary = {
      total: 3,
      current: 1,
      stale: 2,
      unknown: 0,
      expiringSoon: 1,
    };
    expect(byState.current.summary).toEqual(fullSummary);
    expect(byState.stale.summary).toEqual(fullSummary);
    expect(byState.unknown.summary).toEqual(fullSummary);
  });

  it("⑧ policyState 与 username/toolName 是 AND 关系；summary 仍按 username/toolName 全集", async () => {
    const combo = await fetchGrants({
      username: actorA,
      toolName: "stop_deployment",
      policyState: "stale",
    });
    // stop_deployment 的 stale 行只有哨兵那行；NULL 指纹行是 rollback_pipeline，被 toolName 排除。
    expect(
      combo.body.items.map((r: { approvalKey: string }) => r.approvalKey),
    ).toEqual([keyStale]);
    expect(combo.body.total).toBe(1);
    // summary 只按 username+toolName 全集：current(keyCurrent) + stale(keyStale) = 2。
    expect(combo.body.summary).toMatchObject({
      total: 2,
      current: 1,
      stale: 1,
      unknown: 0,
    });
  });

  it("⑨ 非法 policyState=weird → 400；响应不回显入参原文", async () => {
    const res = await request(app.getHttpServer())
      .get("/agent/grants?policyState=weird")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(400);
    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain("weird");
  });

  it("⑥ 鉴权：无 token 401；低权 USER 403", async () => {
    const noToken = await request(app.getHttpServer()).get("/agent/grants");
    expect(noToken.status).toBe(401);

    const username = `e2e-inventory-${runId}`;
    const password = `Aa1!${runId}x`;
    const created = await request(app.getHttpServer())
      .post("/users")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        username,
        email: `${username}@example.invalid`,
        password,
        role: "user",
      });
    expect([200, 201]).toContain(created.status);
    userId = Number(created.body?.id ?? created.body?.data?.id) || null;
    expect(userId).toBeTruthy();

    const login = await request(app.getHttpServer())
      .post("/auth/login")
      .send({ username, password })
      .expect(201);
    userToken = login.body?.accessToken ?? login.body?.data?.accessToken;
    expect(userToken).toBeTruthy();

    const forbidden = await request(app.getHttpServer())
      .get("/agent/grants")
      .set("Authorization", `Bearer ${userToken as string}`);
    expect(forbidden.status).toBe(403);
  });
});
