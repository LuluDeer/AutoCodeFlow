/**
 * R295/R296 · 真栈 HTTP e2e：审批 scope 选择 + 会话免审读面（不新增产品行为）
 * （AGENTS §4.4 第 3 级：真 AppModule + 真 PG/Redis + supertest，不退化成 mock）。
 *
 * 覆盖四条 HTTP 路径，断言全部落到**实际 DB 副作用**，不是「200 即通过」：
 *  ① `scope=once` 批准：源单 granted，且**不派生** `scope='session'` 的 granted 行；
 *  ② 缺省（无 body）批准：派生 `aprs-` 前缀会话级授权行，`expiresAt` 未来、
 *     `decidedBy`=admin、`reason` 含源单 key、`argsDigest` 与源单一致（同参绑定）；
 *  ③ `GET /agent/sessions/:id/grants`：只回 active（session + granted + 未过期），
 *     过期行 / denied 行不出现在响应里；元素键集恰好 10 个（8 既有平铺字段 +
 *     R299 `policyState` / `usable`）；序列化串不含
 *     `preview` / `policyFingerprint` / 哨兵值；
 *  ④ `GET /agent/sessions/:id/approvals`：`stop_deployment` → `sessionGrantEligible=true`，
 *     `notify.send` → `false`；
 *  ⑤ 鉴权（低成本附带）：无 token → 401；普通 USER → 403；
 *  ⑥ R298/R300 撤销：ADMIN `POST /grants/:key/revoke` → 派生行翻 `revoked`、落
 *     `revokedAt`/`revokedBy` 且**不覆盖原 `decidedBy`**；GET grants 不再返回；
 *     重复撤销 → 409 `AGENT_APPROVAL_ALREADY_DECIDED`；撤销成功 best-effort 落
 *     一条 `audit_logs`（`action=agent.session_grant.revoke`），响应 `auditRecorded=true`，
 *     经 `GET /audit?action=…&resourceId=<aprs- key>&pageSize=5` 回读核对字段与脱敏口径。
 *     R302-C：撤销后立即 `GET /agent/sessions/:id/grant-revocations` 真栈回读——
 *     7 字段白名单投影、与撤销响应同值、`recordedAt` 与 `revokedAt` 时差 ≤1000ms；
 *     跨会话不串；`limit=1/abc/999` 钳制口径；倒序（新→旧）；401/403/404 错误面。
 *  ⑦ R299 策略一致性三态（真栈）：先取 ADMIN 快照 `fingerprint`，独立临时会话
 *     seed 三条 active 会话级授权——指纹命中当前策略 → `current`/`usable=true`；
 *     指纹为哨兵（必然不等）→ `stale`/`usable=false`；指纹 NULL（历史旧单口径）
 *     → `stale`/`usable=false`；三行均不下透出域 `policyFingerprint` 键。
 *
 * 装配：复用 test/helpers/app.helper.ts 的 createTestApp() / loginAsAdmin()。
 * createTestApp 不调 setGlobalPrefix（前缀只在 main.ts），故 e2e 用裸路径
 * `/agent/...`，不带 `/api`。
 *
 * 隔离：本用例只在既有 test/e2e 库上跑（DB_DATABASE 必须含 test/e2e 字样，
 * 与 agent-policy-snapshot-http 同款保护）。八个临时会话按 sessionId 硬清理：
 * 先删 approvals → 再删 events → 再删 sessions，复查两表 0 残留；403 用的临时
 * USER 在 afterAll 按 userId 回收（先 refresh_tokens 再 users）。不写 system_configs。
 *
 * 运行（本机实测通过）：
 *   DB_HOST=127.0.0.1 REDIS_HOST=127.0.0.1 DB_DATABASE=autoflow_test \
 *   ADMIN_TEST_PASS=<本机 admin 密码，取自 .env INITIAL_ADMIN_PASSWORD> \
 *   npm run test:e2e -- --runInBand --testPathPatterns agent-approval-scope-http
 * `ADMIN_TEST_PASS` 只在 e2e 进程环境传入，不写入仓库；CI 沿用
 * `loginAsAdmin` 的既有 admin/admin123 约定。
 */
import { createHash, randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { DataSource } from "typeorm";

import { createTestApp, loginAsAdmin } from "./helpers/app.helper";
import { AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION } from "../src/modules/agent/runtime/agent-approvals.service";

jest.setTimeout(120_000);

/** 直插审批单的种子形状（列口径对齐 agent-approval.entity.ts）。 */
interface ApprovalSeed {
  approvalKey: string;
  sessionId: string;
  toolName: string;
  reason: string;
  argsDigest: string;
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

describe("R295/R296 审批 scope 选择与会话免审读面（真栈 e2e）", () => {
  let app: INestApplication;
  let db: DataSource;
  let adminToken: string;
  let userToken: string | null = null;
  let userId: number | null = null;

  const runId = randomUUID().replace(/-/g, "").slice(0, 12);
  const adminUsername = process.env.ADMIN_TEST_USER ?? "admin";
  /** 四眼校验只认 `user:<username>` / `user:<id>`；写成不冲突的发起人避免 SELF_DENIED。 */
  const seedActor = `e2e-employee-${runId}`;

  // 八个隔离临时会话：A=once 不派生；B=缺省派生；C=grants 读面；D=eligibility 投影；
  // E=revoke 撤销闭环；F=R299 策略一致性三态；G=R302 防串会话对端；H=R302 limit/倒序。
  const sessionIds: Record<
    "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H",
    string | null
  > = {
    A: null,
    B: null,
    C: null,
    D: null,
    E: null,
    F: null,
    G: null,
    H: null,
  };

  /** 64 位 sha256 hex，argsDigest / policyFingerprint 占位用。 */
  const sha = (salt: string): string =>
    createHash("sha256").update(`${runId}|${salt}`).digest("hex");

  const grantUrl = (sid: string, key: string): string =>
    `/agent/sessions/${sid}/approvals/${key}/grant`;

  const revokeUrl = (sid: string, key: string): string =>
    `/agent/sessions/${sid}/grants/${key}/revoke`;

  const revocationsUrl = (sid: string, query?: string): string =>
    `/agent/sessions/${sid}/grant-revocations${query ?? ""}`;

  /** R302 撤销历史读面的行形状（与 AgentSessionGrantRevocationDto 对齐）。 */
  interface RevocationRow {
    auditId: number;
    approvalKey: string;
    toolName: string | null;
    originalDecidedBy: string | null;
    revokedBy: string | null;
    revokedAt: string | null;
    recordedAt: string;
    /** R307-A：写入侧脱敏后的撤销原因；未填 → null（键始终在）。 */
    reason: string | null;
  }

  /**
   * 白名单 8 键（排序后比较）与不得出域的键。
   * R307-A 起投影固定透出 `reason`（未填回落 null，键仍存在）——
   * 「未填时不写 detail.reason 键」是**写入侧**口径，读面照 DTO 形状补齐。
   */
  const REVOCATION_KEYS = [
    "auditId",
    "approvalKey",
    "toolName",
    "originalDecidedBy",
    "revokedBy",
    "revokedAt",
    "recordedAt",
    "reason",
  ].sort();
  const BANNED_KEYS = [
    "sessionId",
    "detail",
    "ip",
    "username",
    "preview",
    "argsDigest",
    "policyFingerprint",
  ];

  /** 直插最小会话行：kind / triggerSource 必填；status 挂 waiting_input。 */
  async function seedSession(createdBy: string = seedActor): Promise<string> {
    const id = randomUUID();
    await db.query(
      `INSERT INTO agent_sessions (id, kind, "triggerSource", "createdBy", status, title)
       VALUES ($1, 'incident', 'e2e', $2, 'waiting_input', $3)`,
      [id, createdBy, `e2e approval scope ${runId}`],
    );
    return id;
  }

  /** 直插审批单行（pending / granted / denied / revoked 均可；派生行由服务端在 grant 时落）。 */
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

  beforeAll(async () => {
    const dbName = process.env.DB_DATABASE ?? "";
    if (!/(^|_)(test|e2e)(_|$)/i.test(dbName)) {
      throw new Error(
        `approval scope http e2e 需要显式 test/e2e 库（收到 DB_DATABASE=${dbName || "<empty>"}）`,
      );
    }

    app = await createTestApp();
    db = app.get(DataSource);
    adminToken = await loginAsAdmin(app);
    expect(adminToken).toBeTruthy();
  });

  afterAll(async () => {
    try {
      const ids = Object.values(sessionIds).filter(
        (v): v is string => typeof v === "string" && v.length > 0,
      );
      if (db && ids.length > 0) {
        // 先删 approvals → 再删 events → 再删 sessions（events FK 虽 CASCADE，仍显式复查）。
        await db.query(
          `DELETE FROM agent_approvals WHERE "sessionId" = ANY($1::uuid[])`,
          [ids],
        );
        await db.query(
          `DELETE FROM agent_events WHERE "sessionId" = ANY($1::uuid[])`,
          [ids],
        );
        await db.query(
          `DELETE FROM agent_sessions WHERE id = ANY($1::uuid[])`,
          [ids],
        );
        const approvalsLeft = await db.query(
          `SELECT count(*)::int AS n FROM agent_approvals WHERE "sessionId" = ANY($1::uuid[])`,
          [ids],
        );
        const sessionsLeft = await db.query(
          `SELECT count(*)::int AS n FROM agent_sessions WHERE id = ANY($1::uuid[])`,
          [ids],
        );
        const approvalN = Number(approvalsLeft[0]?.n ?? -1);
        const sessionN = Number(sessionsLeft[0]?.n ?? -1);
        console.log(
          `[approval-scope-http] cleanup sessions=${ids.length} approvalsRemaining=${approvalN} sessionsRemaining=${sessionN}`,
        );
        expect(approvalN).toBe(0);
        expect(sessionN).toBe(0);
      }

      if (db && userId !== null) {
        // 先回收 refresh_tokens（与 users.service.remove() 同口径），再硬删 users。
        await db.query('DELETE FROM refresh_tokens WHERE "userId" = $1', [
          userId,
        ]);
        await db.query("DELETE FROM users WHERE id = $1", [userId]);
        const userLeft = await db.query(
          "SELECT count(*)::int AS n FROM users WHERE id = $1",
          [userId],
        );
        const refreshLeft = await db.query(
          'SELECT count(*)::int AS n FROM refresh_tokens WHERE "userId" = $1',
          [userId],
        );
        const userN = Number(userLeft[0]?.n ?? -1);
        const refreshN = Number(refreshLeft[0]?.n ?? -1);
        console.log(
          `[approval-scope-http] cleanup user=${userId} usersRemaining=${userN} refreshTokensRemaining=${refreshN}`,
        );
        expect(userN).toBe(0);
        expect(refreshN).toBe(0);
      }
    } finally {
      await app?.close();
    }
  });

  it("① scope=once：批准后源单 granted，不派生 session 级 granted 行", async () => {
    const sid = await seedSession();
    sessionIds.A = sid;

    const key = `apr-e2e-once-${runId}`;
    const digestOnce = sha("once-args");
    const fpOnce = sha("once-fp");
    await seedApproval({
      approvalKey: key,
      sessionId: sid,
      toolName: "stop_deployment",
      reason: `e2e once fixture ${key}`,
      argsDigest: digestOnce,
      preview: null,
      status: "pending",
      scope: "once",
      policyFingerprint: fpOnce,
      expiresAt: null,
      decidedBy: null,
      decidedAt: null,
      revokedAt: null,
      revokedBy: null,
    });

    const res = await request(app.getHttpServer())
      .post(grantUrl(sid, key))
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ scope: "once" });
    expect([200, 201]).toContain(res.status);

    const body = res.body?.data ?? res.body;
    expect(body.ok).toBe(true);
    expect(body.approval.approvalKey).toBe(key);
    expect(body.approval.status).toBe("granted");

    // DB 直查：源单 granted、scope 仍 once、摘要未被改写。
    const source = await db.query(
      `SELECT status, scope, "decidedBy", "argsDigest" FROM agent_approvals WHERE "approvalKey" = $1`,
      [key],
    );
    expect(source).toHaveLength(1);
    console.log(
      `[approval-scope-http] ① sourceRow=${JSON.stringify(source[0])}`,
    );
    expect(source[0].status).toBe("granted");
    expect(source[0].scope).toBe("once");
    expect(source[0].argsDigest).toBe(digestOnce);

    // DB 直查：本会话不存在派生的 session 级 granted 行（once 不派生）。
    const derived = await db.query(
      `SELECT count(*)::int AS n FROM agent_approvals
         WHERE "sessionId" = $1 AND scope = 'session' AND status = 'granted'
           AND "toolName" = 'stop_deployment'`,
      [sid],
    );
    console.log(
      `[approval-scope-http] ① derivedSessionGrantRows=${derived[0].n}`,
    );
    expect(Number(derived[0].n)).toBe(0);
  });

  it("② 缺省（无 body）批准：派生 aprs- 会话级授权行，同参绑定且未过期", async () => {
    const sid = await seedSession();
    sessionIds.B = sid;

    const key = `apr-e2e-session-${runId}`;
    const digestSession = sha("session-args");
    const fpSession = sha("session-fp");
    await seedApproval({
      approvalKey: key,
      sessionId: sid,
      toolName: "stop_deployment",
      reason: `e2e session fixture ${key}`,
      argsDigest: digestSession,
      preview: null,
      status: "pending",
      scope: "once",
      policyFingerprint: fpSession,
      expiresAt: null,
      decidedBy: null,
      decidedAt: null,
      revokedAt: null,
      revokedBy: null,
    });

    // 无 body / 不带 Content-Type：缺省按 session 处理（与改造前「granted 即派生」等价）。
    const res = await request(app.getHttpServer())
      .post(grantUrl(sid, key))
      .set("Authorization", `Bearer ${adminToken}`);
    expect([200, 201]).toContain(res.status);

    const body = res.body?.data ?? res.body;
    expect(body.ok).toBe(true);
    expect(body.approval.approvalKey).toBe(key);
    expect(body.approval.status).toBe("granted");

    // DB 直查：恰好一条 aprs- 派生行。
    const derived = await db.query(
      `SELECT "approvalKey", scope, status, "expiresAt", "decidedBy", reason,
              "argsDigest", "policyFingerprint"
         FROM agent_approvals
         WHERE "sessionId" = $1 AND scope = 'session' AND status = 'granted'
           AND "approvalKey" LIKE 'aprs-%'`,
      [sid],
    );
    console.log(
      `[approval-scope-http] ② derivedRows=${JSON.stringify(derived)}`,
    );
    expect(derived).toHaveLength(1);
    const grant = derived[0];

    expect(grant.expiresAt).not.toBeNull();
    expect(new Date(grant.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(grant.decidedBy).toBe(adminUsername);
    expect(grant.reason).toContain(key);
    // 同参绑定：派生行摘要必须等于源单摘要，不是随便一条 session 行。
    expect(grant.argsDigest).toBe(digestSession);
    expect(grant.policyFingerprint).toBe(fpSession);

    // 源单摘要未被派生流程改写。
    const source = await db.query(
      `SELECT "argsDigest", status FROM agent_approvals WHERE "approvalKey" = $1`,
      [key],
    );
    expect(source).toHaveLength(1);
    expect(source[0].status).toBe("granted");
    expect(source[0].argsDigest).toBe(digestSession);
  });

  it("③ GET /grants：只回 active 一条，键集恰好 10 个，不出域敏感字段", async () => {
    const sid = await seedSession();
    sessionIds.C = sid;

    const now = Date.now();
    const digestGrants = sha("grants-args");
    const fpSentinel = `sentinel-fp-${runId}`;
    const activeKey = `aprs-${sid}-active-${runId}`;
    const expiredKey = `aprs-${sid}-expired-${runId}`;
    const deniedKey = `aprs-${sid}-denied-${runId}`;

    // active：preview / policyFingerprint 填哨兵串，验证读面不下透出域字段。
    await seedApproval({
      approvalKey: activeKey,
      sessionId: sid,
      toolName: "stop_deployment",
      reason: "e2e active grant fixture",
      argsDigest: digestGrants,
      preview: JSON.stringify({ secret: "should-not-leak" }),
      status: "granted",
      scope: "session",
      policyFingerprint: fpSentinel,
      expiresAt: new Date(now + 3_600_000),
      decidedBy: adminUsername,
      decidedAt: new Date(now),
      revokedAt: null,
      revokedBy: null,
    });
    // expired：未过期谓词排除。
    await seedApproval({
      approvalKey: expiredKey,
      sessionId: sid,
      toolName: "stop_deployment",
      reason: "e2e expired grant fixture",
      argsDigest: digestGrants,
      preview: null,
      status: "granted",
      scope: "session",
      policyFingerprint: fpSentinel,
      expiresAt: new Date(now - 3_600_000),
      decidedBy: adminUsername,
      decidedAt: new Date(now),
      revokedAt: null,
      revokedBy: null,
    });
    // denied：状态谓词排除。
    await seedApproval({
      approvalKey: deniedKey,
      sessionId: sid,
      toolName: "stop_deployment",
      reason: "e2e denied grant fixture",
      argsDigest: digestGrants,
      preview: null,
      status: "denied",
      scope: "session",
      policyFingerprint: fpSentinel,
      expiresAt: new Date(now + 3_600_000),
      decidedBy: adminUsername,
      decidedAt: new Date(now),
      revokedAt: null,
      revokedBy: null,
    });

    const res = await request(app.getHttpServer())
      .get(`/agent/sessions/${sid}/grants`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);

    const body = res.body?.data ?? res.body;
    expect(Array.isArray(body)).toBe(true);
    expect(body).toHaveLength(1);
    const row = body[0];
    expect(row.approvalKey).toBe(activeKey);

    // R299：`policyState` / `usable` 与既有 8 键**平级平铺**，不嵌套进子对象。
    const expectedKeys = [
      "approvalKey",
      "toolName",
      "argsDigest",
      "decidedBy",
      "decidedAt",
      "expiresAt",
      "createdAt",
      "reason",
      "policyState",
      "usable",
    ];
    expect(Object.keys(row).sort()).toEqual([...expectedKeys].sort());

    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("preview");
    expect(serialized).not.toContain("policyFingerprint");
    expect(serialized).not.toContain("should-not-leak");
    expect(serialized).not.toContain(fpSentinel);

    console.log(`[approval-scope-http] ③ grantsBody=${serialized}`);
  });

  it("④ GET /approvals：sessionGrantEligible 投影（stop_deployment=true，notify.send=false）", async () => {
    const sid = await seedSession();
    sessionIds.D = sid;

    await seedApproval({
      approvalKey: `apr-e2e-eligible-${runId}`,
      sessionId: sid,
      toolName: "stop_deployment",
      reason: "e2e eligible fixture",
      argsDigest: sha("eligible-args"),
      preview: null,
      status: "pending",
      scope: "once",
      policyFingerprint: sha("eligible-fp"),
      expiresAt: null,
      decidedBy: null,
      decidedAt: null,
      revokedAt: null,
      revokedBy: null,
    });
    await seedApproval({
      approvalKey: `apr-e2e-ineligible-${runId}`,
      sessionId: sid,
      toolName: "notify.send",
      reason: "e2e ineligible fixture",
      argsDigest: sha("ineligible-args"),
      preview: null,
      status: "pending",
      scope: "once",
      policyFingerprint: sha("ineligible-fp"),
      expiresAt: null,
      decidedBy: null,
      decidedAt: null,
      revokedAt: null,
      revokedBy: null,
    });

    const res = await request(app.getHttpServer())
      .get(`/agent/sessions/${sid}/approvals`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);

    const rows = (res.body?.data ?? res.body) as {
      toolName: string;
      sessionGrantEligible: boolean;
    }[];
    expect(Array.isArray(rows)).toBe(true);

    const stop = rows.find((r) => r.toolName === "stop_deployment");
    const notify = rows.find((r) => r.toolName === "notify.send");
    expect(stop).toBeTruthy();
    expect(stop?.sessionGrantEligible).toBe(true);
    expect(notify).toBeTruthy();
    expect(notify?.sessionGrantEligible).toBe(false);

    console.log(
      `[approval-scope-http] ④ approvals=${JSON.stringify(rows.map((r) => ({ toolName: r.toolName, sessionGrantEligible: r.sessionGrantEligible })))}`,
    );
  });

  it("⑤ 鉴权：无 token → 401；普通 USER → 403", async () => {
    const sid = sessionIds.C ?? (await seedSession());
    if (!sessionIds.C) sessionIds.C = sid;

    // 无 token：JwtAuthGuard 拦截。
    const unauth = await request(app.getHttpServer()).get(
      `/agent/sessions/${sid}/grants`,
    );
    console.log(
      `[approval-scope-http] ⑤ 401 body=${JSON.stringify(unauth.body)}`,
    );
    expect(unauth.status).toBe(401);

    // 真注册面建一个 role=user 账号 → 真登录拿 USER token，验证 ADMIN-only 闸。
    const username = `e2e-scope-http-${runId}`;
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
    userToken =
      login.body?.accessToken ?? login.body?.data?.accessToken ?? null;
    expect(userToken).toBeTruthy();

    const forbidden = await request(app.getHttpServer())
      .get(`/agent/sessions/${sid}/grants`)
      .set("Authorization", `Bearer ${userToken}`);
    console.log(
      `[approval-scope-http] ⑤ 403 body=${JSON.stringify(forbidden.body)}`,
    );
    expect(forbidden.status).toBe(403);
  });

  it("⑥ R298 撤销：granted 派生行翻 revoked 并留撤销人/时刻，不覆盖原批准人；重复撤销 409", async () => {
    const sid = await seedSession();
    sessionIds.E = sid;

    const key = `aprs-${sid}-revoke-${runId}`;
    const digestRevoke = sha("revoke-args");
    const fpRevoke = sha("revoke-fp");
    // 原批准人取一个与 admin 不同的值：撤销只写 revokedBy，不得覆盖 decidedBy。
    const originalApprover = `e2e-approver-${runId}`;
    const now = Date.now();
    await seedApproval({
      approvalKey: key,
      sessionId: sid,
      toolName: "stop_deployment",
      reason: "e2e revoke fixture",
      argsDigest: digestRevoke,
      preview: null,
      status: "granted",
      scope: "session",
      policyFingerprint: fpRevoke,
      expiresAt: new Date(now + 3_600_000),
      decidedBy: originalApprover,
      decidedAt: new Date(now),
      revokedAt: null,
      revokedBy: null,
    });

    // ADMIN 撤销（无 body）。Nest POST 默认 201；按 2xx 口径断言，实际状态码落日志。
    const res = await request(app.getHttpServer())
      .post(revokeUrl(sid, key))
      .set("Authorization", `Bearer ${adminToken}`);
    expect([200, 201]).toContain(res.status);
    console.log(
      `[approval-scope-http] ⑥ revokeStatus=${res.status} body=${JSON.stringify(res.body)}`,
    );

    const body = res.body?.data ?? res.body;
    expect(body.ok).toBe(true);
    expect(body.grant.approvalKey).toBe(key);
    expect(body.grant.status).toBe("revoked");
    expect(body.grant.revokedBy).toBe(adminUsername);
    expect(Number.isFinite(Date.parse(body.grant.revokedAt))).toBe(true);
    // R300-A：真栈装配了 AuditService，撤销成功后审计必须已落库（best-effort 标记）。
    expect(body.auditRecorded).toBe(true);

    // DB 直查：status=revoked、revokedAt 非空、revokedBy=admin；decidedBy 仍是原批准人。
    const row = await db.query(
      `SELECT status, "decidedBy", "revokedAt", "revokedBy"
         FROM agent_approvals WHERE "approvalKey" = $1`,
      [key],
    );
    expect(row).toHaveLength(1);
    console.log(`[approval-scope-http] ⑥ revokedRow=${JSON.stringify(row[0])}`);
    expect(row[0].status).toBe("revoked");
    expect(row[0].revokedAt).not.toBeNull();
    expect(row[0].revokedBy).toBe(adminUsername);
    expect(row[0].decidedBy).toBe(originalApprover);

    // GET grants：已撤销行不在 active 数组里（status=granted + revokedAt IS NULL 谓词排除）。
    const grants = await request(app.getHttpServer())
      .get(`/agent/sessions/${sid}/grants`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(grants.status).toBe(200);
    const grantBody = grants.body?.data ?? grants.body;
    expect(Array.isArray(grantBody)).toBe(true);
    expect(
      grantBody.map((g: { approvalKey: string }) => g.approvalKey),
    ).not.toContain(key);
    console.log(
      `[approval-scope-http] ⑥ grantsAfterRevoke=${JSON.stringify(grantBody)}`,
    );

    // 重复撤销 → 409，errorCode 口径 AGENT_APPROVAL_ALREADY_DECIDED。
    const again = await request(app.getHttpServer())
      .post(revokeUrl(sid, key))
      .set("Authorization", `Bearer ${adminToken}`);
    expect(again.status).toBe(409);
    console.log(
      `[approval-scope-http] ⑥ repeatRevoke body=${JSON.stringify(again.body)}`,
    );
    expect(again.body?.errorCode).toBe("AGENT_APPROVAL_ALREADY_DECIDED");

    // R300-A：回读审计行核对落库口径。audit_logs 是 append-only，本用例不清表；
    // 过滤器只绑本次 runId 唯一的 aprs- key，不做「全库总数恰好 1 条」口径断言。
    const auditRes = await request(app.getHttpServer())
      .get(
        `/audit?action=${encodeURIComponent(AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION)}&resourceId=${encodeURIComponent(key)}&pageSize=5`,
      )
      .set("Authorization", `Bearer ${adminToken}`);
    expect(auditRes.status).toBe(200);
    const auditPayload = auditRes.body?.data ?? auditRes.body;
    const auditRows: Record<string, unknown>[] = Array.isArray(auditPayload)
      ? auditPayload
      : (auditPayload?.data ?? []);
    console.log(
      `[approval-scope-http] ⑥ audit filters=${JSON.stringify({ action: AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION, resourceId: key, pageSize: 5 })} filteredRows=${auditRows.length}`,
    );

    const auditRow = auditRows.find((r) => r.resourceId === key) as
      Record<string, unknown> | undefined;
    // 拿不到该行：先把脱敏响应打到日志再判断，不靠放宽过滤器掩盖。
    if (!auditRow) {
      console.log(
        `[approval-scope-http] ⑥ audit rows(脱敏)=${JSON.stringify(auditRows)}`,
      );
    }
    expect(auditRow).toBeTruthy();

    expect(auditRow.action).toBe(AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION);
    expect(auditRow.username).toBe(adminUsername);
    expect(auditRow.result).toBe("success");
    expect(auditRow.resource).toBe("agent_session_grant");

    const detail = (auditRow.detail ?? {}) as Record<string, unknown>;
    expect(detail.sessionId).toBe(sid);
    expect(detail.toolName).toBe("stop_deployment");
    expect(detail.originalDecidedBy).toBe(originalApprover);
    expect(detail.revokedBy).toBe(adminUsername);
    expect(typeof detail.revokedAt === "string").toBe(true);
    expect(Number.isFinite(Date.parse(String(detail.revokedAt)))).toBe(true);
    const detailRevokedAt = Date.parse(String(detail.revokedAt));
    const grantRevokedAt = Date.parse(String(body.grant.revokedAt));
    expect(Math.abs(detailRevokedAt - grantRevokedAt)).toBeLessThanOrEqual(
      1_000,
    );

    // detail 不得带出域敏感字段 / 原始参数摘要。
    const detailSerialized = JSON.stringify(detail);
    expect(detailSerialized).not.toContain("preview");
    expect(detailSerialized).not.toContain("argsDigest");
    expect(detailSerialized).not.toContain("policyFingerprint");
    expect(detailSerialized).not.toContain(digestRevoke);
    expect(detailSerialized).not.toContain(fpRevoke);

    console.log(`[approval-scope-http] ⑥ auditRow=${JSON.stringify(auditRow)}`);

    // ============ R302-C · 会话撤销历史真栈 HTTP 读面 ============

    /** 以 ADMIN 撤销一笔会话级授权，回读撤销响应信封（复用既有 ⑥ 的 2xx/409 口径）。 */
    const revokeGrant = async (
      sid: string,
      grantKey: string,
    ): Promise<Record<string, unknown>> => {
      const r = await request(app.getHttpServer())
        .post(revokeUrl(sid, grantKey))
        .set("Authorization", `Bearer ${adminToken}`);
      expect([200, 201]).toContain(r.status);
      const envelope = r.body?.data ?? r.body;
      expect(envelope.ok).toBe(true);
      expect((envelope.grant as { approvalKey: string }).approvalKey).toBe(
        grantKey,
      );
      expect((envelope.grant as { status: string }).status).toBe("revoked");
      expect(envelope.auditRecorded).toBe(true);
      return envelope;
    };

    /** ADMIN 读撤销历史；默认断言 200 + 数组（limit 异常口径在 C 段单独断言）。 */
    const fetchRevocations = async (
      sid: string,
      query?: string,
    ): Promise<RevocationRow[]> => {
      const r = await request(app.getHttpServer())
        .get(revocationsUrl(sid, query))
        .set("Authorization", `Bearer ${adminToken}`);
      expect(r.status).toBe(200);
      const payload = r.body?.data ?? r.body;
      expect(Array.isArray(payload)).toBe(true);
      return payload as RevocationRow[];
    };

    // ---- C1：本会话撤销历史回读，7 字段与撤销响应一致、键集白名单 ----
    const revRows = await fetchRevocations(sid);
    // 先按 approvalKey 精确匹配再断言条数：audit_logs 是 append-only 共享表，
    // 不能用「全库恰好 1 行」口径，历史行只可能挂在其它 sessionId 下。
    const ownRows = revRows.filter((r) => r.approvalKey === key);
    expect(ownRows).toHaveLength(1);
    const revRow = ownRows[0];

    expect(revRow.approvalKey).toBe(key);
    expect(revRow.toolName).toBe("stop_deployment");
    expect(revRow.originalDecidedBy).toBe(originalApprover);
    expect(revRow.revokedBy).toBe(adminUsername);
    expect(revRow.revokedAt).not.toBeNull();
    // R307-A：本次撤销未带 reason ⇒ 读面回落 null（键在、值为 null）。
    expect(revRow.reason).toBeNull();
    // revokedAt 与撤销响应里的 grant.revokedAt 同一时刻（epoch 毫秒相等）。
    expect(Date.parse(revRow.revokedAt as string)).toBe(
      Date.parse(String(body.grant.revokedAt)),
    );
    // auditId 为正整数（audit_logs 主键）。
    expect(Number.isInteger(revRow.auditId)).toBe(true);
    expect(revRow.auditId).toBeGreaterThan(0);

    const revokedAtMs = Date.parse(revRow.revokedAt as string);
    const recordedAtMs = Date.parse(revRow.recordedAt);
    expect(Number.isFinite(revokedAtMs)).toBe(true);
    expect(Number.isFinite(recordedAtMs)).toBe(true);
    const recordedDiff = recordedAtMs - revokedAtMs;
    expect(recordedDiff).toBeGreaterThanOrEqual(0);
    expect(recordedDiff).toBeLessThanOrEqual(1_000);

    // 键集白名单：每行恰好 8 键；显式断言不出域键不存在自有属性。
    expect(Object.keys(revRow).sort()).toEqual(REVOCATION_KEYS);
    for (const banned of BANNED_KEYS) {
      expect(Object.prototype.hasOwnProperty.call(revRow, banned)).toBe(false);
    }
    const revSerialized = JSON.stringify(revRows);
    for (const banned of BANNED_KEYS) {
      expect(revSerialized).not.toContain(`"${banned}"`);
    }
    console.log(
      `[approval-scope-http] ⑥ revocationRow=${JSON.stringify(revRow)} recordedDiffMs=${recordedDiff}`,
    );

    // ---- C2：防串会话——另一会话（不同 sessionId / createdBy）撤销一笔，两面互不可见 ----
    const sidX = await seedSession(`e2e-employee2-${runId}`);
    sessionIds.G = sidX;
    const keyX = `aprs-${sidX}-revoke-x-${runId}`;
    const approverX = `e2e-approver-x-${runId}`;
    await seedApproval({
      approvalKey: keyX,
      sessionId: sidX,
      toolName: "notify.send",
      reason: "e2e revocation cross-session fixture",
      argsDigest: sha("revoke-x-args"),
      preview: null,
      status: "granted",
      scope: "session",
      policyFingerprint: sha("revoke-x-fp"),
      expiresAt: new Date(Date.now() + 3_600_000),
      decidedBy: approverX,
      decidedAt: new Date(),
      revokedAt: null,
      revokedBy: null,
    });
    await revokeGrant(sidX, keyX);

    const rowsE = await fetchRevocations(sid);
    const rowsX = await fetchRevocations(sidX);
    const keysE = rowsE.map((r) => r.approvalKey);
    const keysX = rowsX.map((r) => r.approvalKey);
    expect(keysE).not.toContain(keyX);
    expect(keysX).not.toContain(key);
    expect(rowsE.filter((r) => r.approvalKey === key)).toHaveLength(1);
    expect(rowsX.filter((r) => r.approvalKey === keyX)).toHaveLength(1);
    const rowX = rowsX.find((r) => r.approvalKey === keyX);
    expect(rowX).toBeTruthy();
    expect(rowX?.originalDecidedBy).toBe(approverX);
    expect(rowX?.toolName).toBe("notify.send");
    console.log(
      `[approval-scope-http] ⑥ crossSession keysE=${JSON.stringify(keysE)} keysX=${JSON.stringify(keysX)}`,
    );

    // ---- C3：limit 钳制 + 同会话倒序（新→旧），第三会话连续撤销两笔 ----
    const sidY = await seedSession();
    sessionIds.H = sidY;
    const keyY1 = `aprs-${sidY}-revoke-y1-${runId}`;
    const keyY2 = `aprs-${sidY}-revoke-y2-${runId}`;
    const approverY1 = `e2e-approver-y1-${runId}`;
    const approverY2 = `e2e-approver-y2-${runId}`;
    for (const [grantKey, approver] of [
      [keyY1, approverY1],
      [keyY2, approverY2],
    ] as const) {
      await seedApproval({
        approvalKey: grantKey,
        sessionId: sidY,
        toolName: "stop_deployment",
        reason: "e2e revocation limit/order fixture",
        argsDigest: sha(`revoke-y-${grantKey}`),
        preview: null,
        status: "granted",
        scope: "session",
        policyFingerprint: sha(`revoke-y-fp-${grantKey}`),
        expiresAt: new Date(Date.now() + 3_600_000),
        decidedBy: approver,
        decidedAt: new Date(),
        revokedAt: null,
        revokedBy: null,
      });
    }
    // 顺序撤销：y1 先、y2 后；倒序读面应 y2 在前（recordedAt 更新）。
    await revokeGrant(sidY, keyY1);
    await revokeGrant(sidY, keyY2);

    const rowsY = await fetchRevocations(sidY);
    expect(rowsY.length).toBeGreaterThanOrEqual(2);
    expect(rowsY[0].approvalKey).toBe(keyY2);
    expect(rowsY[1].approvalKey).toBe(keyY1);
    expect(Date.parse(rowsY[0].recordedAt)).toBeGreaterThanOrEqual(
      Date.parse(rowsY[1].recordedAt),
    );

    // limit=1：只回 1 行，且是最新一条（y2）。
    const rowsLimit1 = await fetchRevocations(sidY, "?limit=1");
    expect(rowsLimit1).toHaveLength(1);
    expect(rowsLimit1[0].approvalKey).toBe(keyY2);

    // limit=abc：非法值安全回落（NaN → 20），不 400。
    const rowsAbc = await fetchRevocations(sidY, "?limit=abc");
    expect(Array.isArray(rowsAbc)).toBe(true);
    expect(rowsAbc.length).toBeGreaterThanOrEqual(2);

    // limit=999：越界钳到上限 50，不 400；本会话两行都应在。
    const rows999 = await fetchRevocations(sidY, "?limit=999");
    expect(Array.isArray(rows999)).toBe(true);
    expect(rows999.length).toBeGreaterThanOrEqual(2);
    console.log(
      `[approval-scope-http] ⑥ limit/order rowsY=${JSON.stringify(rowsY.map((r) => ({ approvalKey: r.approvalKey, recordedAt: r.recordedAt })))}`,
    );

    // ---- C4：鉴权与错误面：无 token 401；USER 403；随机 uuid 会话 404 ----
    expect(userToken).toBeTruthy();
    const noToken = await request(app.getHttpServer()).get(
      revocationsUrl(sidY),
    );
    expect(noToken.status).toBe(401);

    const forbidden = await request(app.getHttpServer())
      .get(revocationsUrl(sidY))
      .set("Authorization", `Bearer ${userToken as string}`);
    expect(forbidden.status).toBe(403);

    const missing = await request(app.getHttpServer())
      .get(revocationsUrl(randomUUID()))
      .set("Authorization", `Bearer ${adminToken}`);
    expect(missing.status).toBe(404);
    console.log(
      `[approval-scope-http] ⑥ auth surface 401=${noToken.status} 403=${forbidden.status} 404 body=${JSON.stringify(missing.body)}`,
    );
  });

  it("⑦ R299 策略一致性三态（真栈）：current/true、哨兵 stale/false、NULL 指纹 stale/false", async () => {
    // 先取当前策略指纹（ADMIN 裸路径，无 /api）；命中行用它对齐，保证 current 断言有同源基准。
    const snapRes = await request(app.getHttpServer())
      .get("/agent/policy/snapshot")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(snapRes.status).toBe(200);
    const snapshot = snapRes.body?.data ?? snapRes.body;
    const currentFp: string = snapshot.fingerprint;
    expect(currentFp).toMatch(/^[0-9a-f]{64}$/);
    console.log(
      `[approval-scope-http] ⑦ snapshot source=${snapshot.source} fingerprint=${currentFp}`,
    );

    // 独立临时会话，与 ③ 的读面 fixture 互不干扰；清理走既有 sessionIds 链。
    const sid = await seedSession();
    sessionIds.F = sid;

    const now = Date.now();
    const approver = `e2e-approver-${runId}`;
    // 哨兵指纹：64 位小写 hex（ff 重复 32 次），必然不等于当前指纹。
    const sentinelFp = "ff".repeat(32);
    const base = {
      sessionId: sid,
      toolName: "stop_deployment",
      status: "granted" as const,
      scope: "session" as const,
      expiresAt: new Date(now + 3_600_000),
      decidedBy: approver,
      decidedAt: new Date(now),
      revokedAt: null,
      revokedBy: null,
    };

    // A 行：指纹命中当前策略 → current / usable=true。
    const keyCurrent = `aprs-${sid}-current-${runId}`;
    await seedApproval({
      ...base,
      approvalKey: keyCurrent,
      reason: "e2e policy-state current fixture",
      argsDigest: sha("state-current"),
      preview: null,
      policyFingerprint: currentFp,
    });
    // B 行：哨兵指纹，必然不等 → stale / usable=false。
    const keyStale = `aprs-${sid}-stale-${runId}`;
    await seedApproval({
      ...base,
      approvalKey: keyStale,
      reason: "e2e policy-state stale fixture",
      argsDigest: sha("state-stale"),
      preview: null,
      policyFingerprint: sentinelFp,
    });
    // C 行：指纹 NULL（历史旧单口径）→ 同样 stale / usable=false（不含在 current 内）。
    const keyNull = `aprs-${sid}-nullfp-${runId}`;
    await seedApproval({
      ...base,
      approvalKey: keyNull,
      reason: "e2e policy-state null-fp fixture",
      argsDigest: sha("state-nullfp"),
      preview: null,
      policyFingerprint: null,
    });

    const res = await request(app.getHttpServer())
      .get(`/agent/sessions/${sid}/grants`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);

    const body = res.body?.data ?? res.body;
    expect(Array.isArray(body)).toBe(true);
    // 三条 active 行全部命中读面（current / stale / null-fp 都不因状态字段被滤掉）。
    expect(body).toHaveLength(3);

    const byKey = new Map<
      string,
      {
        approvalKey: string;
        policyState: "current" | "stale" | "unknown";
        usable: boolean | null;
      }
    >(body.map((r: { approvalKey: string }) => [r.approvalKey, r]));

    const rowCurrent = byKey.get(keyCurrent);
    const rowStale = byKey.get(keyStale);
    const rowNull = byKey.get(keyNull);
    expect(rowCurrent).toBeTruthy();
    expect(rowStale).toBeTruthy();
    expect(rowNull).toBeTruthy();

    expect(rowCurrent?.policyState).toBe("current");
    expect(rowCurrent?.usable).toBe(true);
    expect(rowStale?.policyState).toBe("stale");
    expect(rowStale?.usable).toBe(false);
    expect(rowNull?.policyState).toBe("stale");
    expect(rowNull?.usable).toBe(false);

    // 原始 `policyFingerprint` 不出域：三行都不得持有该自有键。
    for (const row of body as Record<string, unknown>[]) {
      expect(
        Object.prototype.hasOwnProperty.call(row, "policyFingerprint"),
      ).toBe(false);
    }

    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("policyFingerprint");
    expect(serialized).not.toContain(sentinelFp);

    console.log(`[approval-scope-http] ⑦ grantsBody=${serialized}`);
    console.log(
      `[approval-scope-http] ⑦ statePairs=${JSON.stringify(
        body.map(
          (r: {
            approvalKey: string;
            policyState: string;
            usable: boolean | null;
          }) => ({
            approvalKey: r.approvalKey,
            policyState: r.policyState,
            usable: r.usable,
          }),
        ),
      )}`,
    );
  });
});
