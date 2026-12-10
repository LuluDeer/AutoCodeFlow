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
  const actorC = `e2e-grant-c-${runId}`;
  let sidA: string;
  let sidB: string;
  let sidC: string;

  // sidA 夹具行键。
  const keyCurrent = `aprs-sidA-current-${runId}`;
  const keyStale = `aprs-sidA-stale-${runId}`;
  const keyNullFp = `aprs-sidA-nullfp-${runId}`;
  const keyExpired = `aprs-sidA-expired-${runId}`;
  const keyOnce = `aprs-sidA-once-${runId}`;
  const keyRevoked = `aprs-sidA-revoked-${runId}`;
  // sidB 夹具行键。
  const keyBCurrent = `aprs-sidB-current-${runId}`;
  // sidC 夹具行键（脏值转义：标题放公式前缀 / 逗号 / 双引号 / 换行）。
  const keyDirty = `aprs-sidC-dirty-${runId}`;
  const dirtyTitle = `=cmd, "x"\nline-${runId}`;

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

  /** R314 · 直取 CSV 导出（返回原始 supertest 响应，`res.text` 为 CSV 文本）。 */
  async function fetchExport(
    query: Record<string, string | number> = {},
    token: string = adminToken,
  ) {
    const qs = new URLSearchParams(
      Object.entries(query).map(([k, v]) => [k, String(v)]),
    ).toString();
    return request(app.getHttpServer())
      .get(`/agent/grants/export${qs ? `?${qs}` : ""}`)
      .set("Authorization", `Bearer ${token}`);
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
    sidC = await seedSession(`user:${actorC}`, dirtyTitle);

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
    // ⑧ sidC · current，标题带公式前缀 / 逗号 / 双引号 / 换行（R314 CSV 转义夹具）。
    // toolName 用独立值，避免扰动既有列表测试对 rollback_pipeline 的单键断言。
    await seedApproval({
      ...base,
      approvalKey: keyDirty,
      sessionId: sidC,
      toolName: "inspect_sandbox",
      status: "granted",
      scope: "session",
      policyFingerprint: currentFp,
      expiresAt: new Date(now + 3 * 86_400_000),
      revokedAt: null,
      revokedBy: null,
    });
  });

  afterAll(async () => {
    try {
      if (db) {
        for (const sid of [sidA, sidB, sidC]) {
          if (!sid) continue;
          await db.query(`DELETE FROM agent_approvals WHERE "sessionId" = $1`, [
            sid,
          ]);
          await db.query(`DELETE FROM agent_events WHERE "sessionId" = $1`, [
            sid,
          ]);
          await db.query(`DELETE FROM agent_sessions WHERE id = $1`, [sid]);
        }
        for (const sid of [sidA, sidB, sidC]) {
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

  // ── R314 · CSV 导出（真栈 e2e，第 3 级）─────────────────────────────────────

  const CSV_HEADER =
    "sessionId,sessionTitle,sessionCreatedBy,approvalKey,toolName,decidedBy,decidedAt,expiresAt,createdAt,policyState,usable";

  /**
   * 最小 RFC 4180 行/单元格解析状态机（仅本 spec 内使用，不外提进 src）。
   *
   * 为什么不能 `split("\n")`：服务端 CSV 允许单元格内含换行（被双引号包裹），
   * 例如 `sessionTitle` 里的 `\n` 会把 1 条记录物理切成 2 行；按 `\n` 直接切会把
   * 1 行数成 N 行。这里用 `inQuotes` 翻转 + `""` 双引号转义识别真正的记录边界。
   */
  function parseCsvRecords(text: string): string[][] {
    const src = text.startsWith("\uFEFF") ? text.slice(1) : text;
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
    return records;
  }

  /** 解析后丢弃末尾空记录（文件末尾换行产生的空段）。 */
  const csvRecords = (text: string): string[][] =>
    parseCsvRecords(text).filter((r) => r.some((c) => c.length > 0));

  it("R314 ⑩ 鉴权：导出端点无 token 401；低权 USER 403", async () => {
    const noToken = await request(app.getHttpServer()).get(
      "/agent/grants/export",
    );
    expect(noToken.status).toBe(401);

    const forbidden = await fetchExport({}, userToken as string);
    expect(forbidden.status).toBe(403);
  });

  it("R314 ⑪ 200 响应头：text/csv 附件 + no-store 缓存", async () => {
    const res = await fetchExport({ username: actorA });
    expect(res.status).toBe(200);
    const headers = res.headers as Record<string, string>;
    expect(String(headers["content-type"])).toContain("text/csv");
    expect(String(headers["content-disposition"])).toContain("attachment;");
    expect(String(headers["content-disposition"])).toContain(
      'filename="agent-session-grants.csv"',
    );
    expect(String(headers["cache-control"])).toContain("no-store");
    // R315：截断/上限/审计结果按既有 X-Result-* 约定下发（CORS 已 expose）。
    expect(String(headers["x-result-truncated"])).toBe("0");
    expect(String(headers["x-result-limit"])).toBe("10000");
    expect(String(headers["x-audit-recorded"])).toBe("1");
  });

  it("R314 ⑫ 形态：BOM 开头、表头逐字；数据行=当前筛选命中数（非分页数）", async () => {
    const res = await fetchExport({ username: actorA });
    expect(res.status).toBe(200);
    const text = res.text ?? "";
    expect(text.startsWith("\uFEFF")).toBe(true);

    const records = csvRecords(text);
    expect(records[0].join(",")).toBe(CSV_HEADER);

    // 对照列表：pageSize=1 分页只回 1 行，但 total 仍是 3；导出必须是全量 3 行。
    const list = await fetchGrants({
      username: actorA,
      pageSize: 1,
      page: 1,
    });
    expect(list.body.total).toBe(3);
    expect(list.body.items).toHaveLength(1);
    expect(records.slice(1)).toHaveLength(3);

    const keys = records
      .slice(1)
      .map((r) => r[3])
      .sort();
    expect(keys).toEqual([keyCurrent, keyNullFp, keyStale].sort());
  });

  it("R314 ⑬ username/toolName/policyState 三过滤各自生效，且与列表结果对齐", async () => {
    // username：另一发起人不串台。
    const byOwner = await fetchExport({ username: actorB });
    expect(byOwner.status).toBe(200);
    expect(csvRecords(byOwner.text ?? "").slice(1)).toHaveLength(1);
    expect(byOwner.text).toContain(keyBCurrent);

    // toolName 精确匹配：rollback_pipeline 只命中 nullFp 行（与列表同口径）。
    const byTool = await fetchExport({ toolName: "rollback_pipeline" });
    expect(byTool.status).toBe(200);
    expect(csvRecords(byTool.text ?? "").slice(1)).toHaveLength(1);
    expect(byTool.text).toContain(keyNullFp);
    expect(byTool.text).not.toContain(keyDirty);

    // 脏值行独立 toolName 过滤可单独命中（嵌入式换行不影响键匹配）。
    const byDirtyTool = await fetchExport({ toolName: "inspect_sandbox" });
    expect(byDirtyTool.status).toBe(200);
    expect(byDirtyTool.text).toContain(keyDirty);
    expect(byDirtyTool.text).not.toContain(keyNullFp);

    // policyState=current 与 owner A 组合，只回 current 行；与列表 total 对齐。
    const byState = await fetchExport({
      username: actorA,
      policyState: "current",
    });
    expect(byState.status).toBe(200);
    expect(
      csvRecords(byState.text ?? "")
        .slice(1)
        .map((r) => r[3]),
    ).toEqual([expect.stringContaining(keyCurrent)]);
    const listState = await fetchGrants({
      username: actorA,
      policyState: "current",
    });
    expect(listState.body.total).toBe(1);
  });

  it("R314 ⑭ 传 page=2 → 400（导出 DTO 不收分页参数）；响应不回显入参原文", async () => {
    const res = await fetchExport({ username: actorA, page: 2 });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain("page=2");
  });

  it("R314 ⑮ 脏值转义：公式前缀加单引号、双引号翻倍、逗号/换行留在引号内", async () => {
    const res = await fetchExport({ username: actorC });
    expect(res.status).toBe(200);
    const text = res.text ?? "";
    // `=cmd` 这类公式注入首字符被单引号前缀保护。
    expect(text).toContain("'=cmd");
    // 内部双引号翻倍成 `""`。
    expect(text).toContain('""x""');
    // 引号内换行后的行内容仍在同一记录里。
    expect(text).toContain(`line-${runId}`);
  });

  it("R314 ⑯ 白名单投影：响应全文不含指纹/preview/argsDigest/reason 键名与夹具理由", async () => {
    const res = await fetchExport({});
    expect(res.status).toBe(200);
    const text = res.text ?? "";
    for (const secret of [
      "policyFingerprint",
      "preview",
      "argsDigest",
      "reason",
    ]) {
      expect(text).not.toContain(secret);
    }
    // 夹具写入的 reason 原文不得随导出外泄。
    expect(text).not.toContain("e2e inventory fixture");
  });

  it("R315 ⑰ 导出写 append-only 审计：筛选/行数/上限/截断标记齐全，且不混入撤销动作", async () => {
    const action = "agent.session_grant.export";
    const before = await db.query(
      `SELECT COALESCE(MAX(id), 0)::int AS id FROM audit_logs WHERE action = $1`,
      [action],
    );
    const res = await fetchExport({
      username: actorA,
      toolName: "rollback_pipeline",
    });
    expect(res.status).toBe(200);

    const rows = await db.query(
      `SELECT detail FROM audit_logs
        WHERE action = $1 AND id > $2
        ORDER BY id ASC`,
      [action, before[0].id],
    );
    expect(rows).toHaveLength(1);
    const detail = rows[0].detail as Record<string, any>;
    expect(detail.filters).toEqual({
      username: actorA,
      toolName: "rollback_pipeline",
      policyState: null,
    });
    expect(detail.rowCount).toBe(1);
    expect(detail.limit).toBe(10_000);
    expect(detail.truncated).toBe(false);
    expect(detail.exportedBy).toBeTruthy();
    expect(detail.filters).not.toHaveProperty("page");

    // R317：导出动作必须被审计页的 action 可发现清单收录，否则合规人员
    // 在 UI 过滤器里看不到它，等于“写了但查不到”。
    const actions = await request(app.getHttpServer())
      .get("/audit/actions")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(actions.status).toBe(200);
    expect(actions.body.actions).toContain(action);

    // 导出动作不能混进 R302 的撤销时间线（读面按 action+resource 收口）。
    const revocations = await db.query(
      `SELECT COUNT(*)::int AS count FROM audit_logs
        WHERE action = $1 AND detail->>'sessionId' = $2`,
      ["agent.session_grant.revoke", sidA],
    );
    expect(revocations[0].count).toBe(0);
  });
});
