/**
 * R303-C · 真栈 HTTP e2e：批量撤销会话内「策略已失效（stale）」免审授权
 * （AGENTS §4.4 第 3 级：真 AppModule + 真 PG/Redis + supertest，不退化成 mock）。
 *
 * 本文件由 `agent-approval-scope-http.e2e-spec.ts` ⑦ 内的 R303-C 段拆出，独立成
 * 文件以收敛原 spec 的非注释行门禁；夹具与清理全部自包含，不依赖其它 e2e 的内存态
 * 或执行顺序。
 *
 * 覆盖路径：
 *  · 前置复核：三条夹具行均 `scope='session'` / `status='granted'` / `expiresAt>now` /
 *    `revokedAt IS NULL`；
 *  · `POST /agent/sessions/:id/grants/revoke-stale`（无 body，ADMIN-only）：只撤 stale +
 *    NULL 指纹两行（`revokedCount=2 / skippedCount=0`），current 不动；响应顶层 7 键
 *    （R303 keyset 分页新增 additive 字段 `truncated`，本小批量场景恒为 false）、
 *    每行 4 键白名单，不出域 `argsDigest/preview/policyFingerprint`；
 *  · DB 副作用直查：被撤行翻 `revoked`、`revokedBy=admin`、`revokedAt` 非空；current
 *    行原样保持 `granted`；
 *  · `GET /agent/sessions/:id/grants` 复查：只剩 current 一行，`policyState=current`、
 *    `usable=true`；
 *  · 审计逐行回读：两个被撤 key 各经 `GET /audit?action=…&resourceId=<key>` 命中 ≥1 行，
 *    `detail.sessionId === sessionId`；
 *  · 幂等：重复调用 → `revokedCount=0 / skippedCount=0`，已撤行不再出现；
 *  · 鉴权：无 token → 401；低权 USER → 403。
 *
 * 本轮复验按 AGENTS §4.4 第 3 级执行（真 AppModule + 真 PG/Redis + supertest）；
 * `truncated` 是 R303 keyset 分页的 additive 响应字段，顶层白名单必须随真栈契约同步，
 * 且这两个小批量场景必须显式断言 `truncated === false`（不能只把键塞进数组）。
 *
 * R307-C 追加段（撤销原因 reason 真栈 e2e，同一 spec 内，夹具仍按 runId 隔离）：
 *  · 批量带 reason：`revokedCount=2 / skippedCount=0`，响应顶层与每行都不回显 reason；
 *    逐行审计 `detail.reason` 同值，`grant-revocations` 读面回读同值，current 行不在列表；
 *  · 单行带 reason：首尾空格 trim 后落审计与读面；
 *  · 脱敏：reason 内凭据不落原文（token 值进 `[REDACTED]`），读面回读同一脱敏文本；
 *  · 省略 / 纯空格：审计 `detail` 不出现 `reason` 键，读面 `reason` 回落 null；
 *  · 400 边界：超长 201 字符 / 非字符串 / 未知字段均 400，错误响应不回显原文；
 *  · 幂等：重复批量调用不新增审计行（对比调用前后 `GET /audit` 条数）。
 *
 * 装配：复用 test/helpers/app.helper.ts 的 createTestApp() / loginAsAdmin()。
 * createTestApp 不调 setGlobalPrefix（前缀只在 main.ts），故 e2e 用裸路径 `/agent/...`。
 *
 * 隔离：只在显式 test/e2e 库上跑（与 agent-policy-snapshot-http 同款保护）。临时会话 /
 * 审批 / 低权 USER 均按 runId 唯一键在 afterAll 回收；`audit_logs` append-only，只读不删。
 *
 * 运行（本机实测通过）：
 *   DB_HOST=127.0.0.1 REDIS_HOST=127.0.0.1 DB_DATABASE=autoflow_test \
 *   ADMIN_TEST_PASS=<本机 admin 密码，取自 .env INITIAL_ADMIN_PASSWORD> \
 *   npm run test:e2e -- --runInBand --testPathPatterns agent-session-grant-revoke-stale-http
 */
import { createHash, randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { DataSource } from "typeorm";

import { createTestApp, loginAsAdmin } from "./helpers/app.helper";
import {
  AGENT_SESSION_GRANT_AUDIT_RESOURCE,
  AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION,
} from "../src/modules/agent/runtime/agent-approvals.service";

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

describe("R303-C 批量撤销 stale 授权（真栈 e2e）", () => {
  let app: INestApplication;
  let db: DataSource;
  let adminToken: string;
  let userToken: string | null = null;
  let userId: number | null = null;

  const runId = randomUUID().replace(/-/g, "").slice(0, 12);
  const adminUsername = process.env.ADMIN_TEST_USER ?? "admin";
  /** 四眼校验只认 `user:<username>` / `user:<id>`；写成不冲突的发起人避免 SELF_DENIED。 */
  const seedActor = `e2e-employee-${runId}`;
  let sessionId: string | null = null;
  /** R307-C 追加夹具会话（afterAll 统一回收；audit_logs append-only，只读不删）。 */
  const extraSessionIds: string[] = [];

  /** 64 位 sha256 hex，argsDigest / policyFingerprint 占位用。 */
  const sha = (salt: string): string =>
    createHash("sha256").update(`${runId}|${salt}`).digest("hex");

  /** 直插最小会话行：kind / triggerSource 必填；status 挂 waiting_input。 */
  async function seedSession(createdBy: string = seedActor): Promise<string> {
    const id = randomUUID();
    await db.query(
      `INSERT INTO agent_sessions (id, kind, "triggerSource", "createdBy", status, title)
       VALUES ($1, 'incident', 'e2e', $2, 'waiting_input', $3)`,
      [id, createdBy, `e2e revoke-stale ${runId}`],
    );
    return id;
  }

  /** 直插审批单行（granted/session 夹具；列口径与既有 approval seed 一致）。 */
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

  /** R307-C：种一行 granted/session 夹具授权（指纹可传 current / 哨兵 / null）。 */
  async function seedGrantRow(opts: {
    sid: string;
    key: string;
    fp: string | null;
    reason: string;
    argsSalt: string;
    toolName?: string;
  }): Promise<void> {
    const now = Date.now();
    await seedApproval({
      approvalKey: opts.key,
      sessionId: opts.sid,
      toolName: opts.toolName ?? "stop_deployment",
      reason: opts.reason,
      argsDigest: sha(opts.argsSalt),
      preview: null,
      status: "granted",
      scope: "session",
      policyFingerprint: opts.fp,
      expiresAt: new Date(now + 3_600_000),
      decidedBy: `e2e-approver-${runId}`,
      decidedAt: new Date(now),
      revokedAt: null,
      revokedBy: null,
    });
  }

  /** R307-C：按 action + resourceId 回读本夹具自己的审计行（audit_logs 只读）。 */
  async function fetchAuditRows(
    key: string,
  ): Promise<Record<string, unknown>[]> {
    const auditRes = await request(app.getHttpServer())
      .get(
        `/audit?action=${encodeURIComponent(AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION)}&resourceId=${encodeURIComponent(key)}&pageSize=20`,
      )
      .set("Authorization", `Bearer ${adminToken}`);
    expect(auditRes.status).toBe(200);
    const payload = auditRes.body?.data ?? auditRes.body;
    const rows: Record<string, unknown>[] = Array.isArray(payload)
      ? payload
      : (payload?.data ?? []);
    return rows.filter((r) => r.resourceId === key);
  }

  /** R307-C：读面 `GET .../grant-revocations`（历史投影，reason 为已脱敏文本）。 */
  async function fetchRevocations(
    sid: string,
  ): Promise<Record<string, unknown>[]> {
    const res = await request(app.getHttpServer())
      .get(`/agent/sessions/${sid}/grant-revocations`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    const body = res.body?.data ?? res.body;
    return Array.isArray(body) ? body : (body ?? []);
  }

  beforeAll(async () => {
    const dbName = process.env.DB_DATABASE ?? "";
    if (!/(^|_)(test|e2e)(_|$)/i.test(dbName)) {
      throw new Error(
        `revoke-stale http e2e 需要显式 test/e2e 库（收到 DB_DATABASE=${dbName || "<empty>"}）`,
      );
    }

    app = await createTestApp();
    db = app.get(DataSource);
    adminToken = await loginAsAdmin(app);
    expect(adminToken).toBeTruthy();
  });

  afterAll(async () => {
    try {
      if (db) {
        // 先删 approvals → 再删 events → 再删 sessions；不碰 audit_logs。
        const sids = [
          ...new Set(
            [sessionId, ...extraSessionIds].filter(
              (s): s is string => s !== null,
            ),
          ),
        ];
        for (const sid of sids) {
          await db.query(`DELETE FROM agent_approvals WHERE "sessionId" = $1`, [
            sid,
          ]);
          await db.query(`DELETE FROM agent_events WHERE "sessionId" = $1`, [
            sid,
          ]);
          await db.query(`DELETE FROM agent_sessions WHERE id = $1`, [sid]);
        }
        for (const sid of sids) {
          const approvalsLeft = await db.query(
            `SELECT count(*)::int AS n FROM agent_approvals WHERE "sessionId" = $1`,
            [sid],
          );
          const sessionsLeft = await db.query(
            `SELECT count(*)::int AS n FROM agent_sessions WHERE id = $1`,
            [sid],
          );
          expect(Number(approvalsLeft[0]?.n ?? -1)).toBe(0);
          expect(Number(sessionsLeft[0]?.n ?? -1)).toBe(0);
        }
      }

      if (db && userId !== null) {
        // 先回收 refresh_tokens，再硬删 users（与 users.service.remove() 同口径）。
        await db.query('DELETE FROM refresh_tokens WHERE "userId" = $1', [
          userId,
        ]);
        await db.query("DELETE FROM users WHERE id = $1", [userId]);
        const userLeft = await db.query(
          "SELECT count(*)::int AS n FROM users WHERE id = $1",
          [userId],
        );
        expect(Number(userLeft[0]?.n ?? -1)).toBe(0);
      }
    } finally {
      await app?.close();
    }
  });

  it("R303-C：只撤 stale + NULL 指纹，current 保留；审计可回读；幂等；401/403", async () => {
    // 先取当前策略指纹（ADMIN 裸路径，无 /api）；current 行用它对齐，保证 current 断言有同源基准。
    const snapRes = await request(app.getHttpServer())
      .get("/agent/policy/snapshot")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(snapRes.status).toBe(200);
    const snapshot = snapRes.body?.data ?? snapRes.body;
    const currentFp: string = snapshot.fingerprint;
    expect(currentFp).toMatch(/^[0-9a-f]{64}$/);

    // 独立临时会话，createdBy 与 admin 不同（否则四眼校验 SELF_DENIED）。
    const sid = await seedSession();
    sessionId = sid;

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

    // A 行：指纹命中当前策略 → current / usable=true（撤销时不得被动）。
    const keyCurrent = `aprs-${sid}-current-${runId}`;
    await seedApproval({
      ...base,
      approvalKey: keyCurrent,
      reason: "e2e revoke-stale current fixture",
      argsDigest: sha("state-current"),
      preview: null,
      policyFingerprint: currentFp,
    });
    // B 行：哨兵指纹，必然不等 → stale / usable=false。
    const keyStale = `aprs-${sid}-stale-${runId}`;
    await seedApproval({
      ...base,
      approvalKey: keyStale,
      reason: "e2e revoke-stale stale fixture",
      argsDigest: sha("state-stale"),
      preview: null,
      policyFingerprint: sentinelFp,
    });
    // C 行：指纹 NULL（历史旧单口径）→ 同样 stale / usable=false。
    const keyNull = `aprs-${sid}-nullfp-${runId}`;
    await seedApproval({
      ...base,
      approvalKey: keyNull,
      reason: "e2e revoke-stale null-fp fixture",
      argsDigest: sha("state-nullfp"),
      preview: null,
      policyFingerprint: null,
    });

    // 前置复核：三行都是 scope='session' / status='granted' / expiresAt 未来 /
    // revokedAt IS NULL（不靠读面派生状态反推）。
    interface PreCheckRow {
      approvalKey: string;
      scope: string;
      status: string;
      expiresAt: string | Date;
      revokedAt: unknown;
    }
    const preCheck = (await db.query(
      `SELECT "approvalKey", scope, status, "expiresAt", "revokedAt"
         FROM agent_approvals WHERE "sessionId" = $1 ORDER BY "approvalKey"`,
      [sid],
    )) as PreCheckRow[];
    expect(preCheck).toHaveLength(3);
    for (const row of preCheck) {
      expect(row.scope).toBe("session");
      expect(row.status).toBe("granted");
      expect(row.revokedAt).toBeNull();
      expect(new Date(row.expiresAt).getTime()).toBeGreaterThan(Date.now());
    }
    console.log(
      `[revoke-stale-http] preCheck=${JSON.stringify(
        preCheck.map((r) => ({
          approvalKey: r.approvalKey,
          scope: r.scope,
          status: r.status,
          revokedAt: r.revokedAt,
        })),
      )}`,
    );

    const revokeStaleUrl = `/agent/sessions/${sid}/grants/revoke-stale`;
    const staleKeys = [keyStale, keyNull];

    // 调批量撤销端点（无 body，ADMIN-only）。Nest POST 默认 201；按 2xx 口径断言，
    // 实际状态码落日志。
    const staleRes = await request(app.getHttpServer())
      .post(revokeStaleUrl)
      .set("Authorization", `Bearer ${adminToken}`);
    expect([200, 201]).toContain(staleRes.status);
    console.log(
      `[revoke-stale-http] revokeStale status=${staleRes.status} body=${JSON.stringify(staleRes.body)}`,
    );

    const staleBody = staleRes.body?.data ?? staleRes.body;

    // 键集白名单：响应顶层恰 7 键（R303 keyset 分页新增 additive `truncated`）。
    const TOP_LEVEL_KEYS = [
      "revokedCount",
      "skippedCount",
      "revoked",
      "skipped",
      "auditRecorded",
      "auditFailures",
      "truncated",
    ].sort();
    expect(Object.keys(staleBody).sort()).toEqual(TOP_LEVEL_KEYS);
    // 小批量未触到 10 页硬上限：显式断言 additive 字段为 false。
    expect(staleBody.truncated).toBe(false);

    expect(staleBody.revokedCount).toBe(2);
    expect(staleBody.skippedCount).toBe(0);
    expect(staleBody.skipped).toEqual([]);
    expect(staleBody.auditRecorded).toBe(true);
    expect(staleBody.auditFailures).toEqual([]);

    const revokedKeys: string[] = staleBody.revoked.map(
      (r: { approvalKey: string }) => r.approvalKey,
    );
    // revoked 里恰好含 stale + NULL 两行的 approvalKey，不含 current 行。
    expect([...revokedKeys].sort()).toEqual([...staleKeys].sort());
    expect(revokedKeys).not.toContain(keyCurrent);

    const ROW_KEYS = [
      "approvalKey",
      "toolName",
      "revokedBy",
      "revokedAt",
    ].sort();
    for (const row of staleBody.revoked as Record<string, unknown>[]) {
      // 每行恰 4 键；不含 argsDigest / preview / policyFingerprint。
      expect(Object.keys(row).sort()).toEqual(ROW_KEYS);
      expect(Object.prototype.hasOwnProperty.call(row, "argsDigest")).toBe(
        false,
      );
      expect(Object.prototype.hasOwnProperty.call(row, "preview")).toBe(false);
      expect(
        Object.prototype.hasOwnProperty.call(row, "policyFingerprint"),
      ).toBe(false);
      expect(row.toolName).toBe("stop_deployment");
      expect(row.revokedBy).toBe(adminUsername);
      expect(Number.isFinite(Date.parse(String(row.revokedAt)))).toBe(true);
      const rowSerialized = JSON.stringify(row);
      expect(rowSerialized).not.toContain("argsDigest");
      expect(rowSerialized).not.toContain("preview");
      expect(rowSerialized).not.toContain("policyFingerprint");
    }

    // DB 直查：两个 stale 行翻 revoked / revokedBy=admin / revokedAt 非空；
    // current 行原样保持 granted、revokedAt 仍为 NULL。
    interface DbGrantRow {
      approvalKey: string;
      status: string;
      revokedAt: unknown;
      revokedBy: string | null;
    }
    const dbRows = (await db.query(
      `SELECT "approvalKey", status, "revokedAt", "revokedBy"
         FROM agent_approvals WHERE "sessionId" = $1 ORDER BY "approvalKey"`,
      [sid],
    )) as DbGrantRow[];
    const dbByKey = new Map<string, DbGrantRow>(
      dbRows.map((r) => [r.approvalKey, r]),
    );
    for (const k of staleKeys) {
      const r = dbByKey.get(k);
      expect(r).toBeTruthy();
      expect(r?.status).toBe("revoked");
      expect(r?.revokedAt).not.toBeNull();
      expect(r?.revokedBy).toBe(adminUsername);
    }
    const currentDb = dbByKey.get(keyCurrent);
    expect(currentDb).toBeTruthy();
    expect(currentDb?.status).toBe("granted");
    expect(currentDb?.revokedAt).toBeNull();
    expect(currentDb?.revokedBy).toBeNull();
    console.log(
      `[revoke-stale-http] dbAfterRevoke=${JSON.stringify(
        dbRows.map((r) => ({
          approvalKey: r.approvalKey,
          status: r.status,
          revokedBy: r.revokedBy,
          revokedAt: r.revokedAt ? "<set>" : null,
        })),
      )}`,
    );

    // GET /grants 复查：只剩 current 一行，policyState=current、usable=true。
    const grantsAfter = await request(app.getHttpServer())
      .get(`/agent/sessions/${sid}/grants`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(grantsAfter.status).toBe(200);
    const grantsAfterBody = grantsAfter.body?.data ?? grantsAfter.body;
    expect(Array.isArray(grantsAfterBody)).toBe(true);
    expect(grantsAfterBody).toHaveLength(1);
    const remaining = grantsAfterBody[0];
    expect(remaining.approvalKey).toBe(keyCurrent);
    expect(remaining.policyState).toBe("current");
    expect(remaining.usable).toBe(true);
    console.log(
      `[revoke-stale-http] grantsAfterRevoke=${JSON.stringify(grantsAfterBody)}`,
    );

    // 审计逐行回读：两个被撤 key 各命中 ≥1 行，detail.sessionId === sid。
    for (const k of staleKeys) {
      const auditRes = await request(app.getHttpServer())
        .get(
          `/audit?action=${encodeURIComponent(AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION)}&resourceId=${encodeURIComponent(k)}&pageSize=5`,
        )
        .set("Authorization", `Bearer ${adminToken}`);
      expect(auditRes.status).toBe(200);
      const auditPayload = auditRes.body?.data ?? auditRes.body;
      const auditRows: Record<string, unknown>[] = Array.isArray(auditPayload)
        ? auditPayload
        : (auditPayload?.data ?? []);
      const own = auditRows.filter((r) => r.resourceId === k);
      expect(own.length).toBeGreaterThanOrEqual(1);
      for (const r of own) {
        expect(r.action).toBe(AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION);
        expect(r.resource).toBe(AGENT_SESSION_GRANT_AUDIT_RESOURCE);
        const detail = (r.detail ?? {}) as Record<string, unknown>;
        expect(detail.sessionId).toBe(sid);
      }
      console.log(
        `[revoke-stale-http] audit readback key=${k} hits=${own.length}`,
      );
    }

    // 重复调用幂等：再调一次同一端点 → revokedCount=0 / skippedCount=0；
    // current 不被动、已撤行不再出现。
    const againRes = await request(app.getHttpServer())
      .post(revokeStaleUrl)
      .set("Authorization", `Bearer ${adminToken}`);
    expect([200, 201]).toContain(againRes.status);
    const againBody = againRes.body?.data ?? againRes.body;
    expect(Object.keys(againBody).sort()).toEqual(TOP_LEVEL_KEYS);
    expect(againBody.revokedCount).toBe(0);
    expect(againBody.skippedCount).toBe(0);
    expect(againBody.revoked).toEqual([]);
    expect(againBody.skipped).toEqual([]);
    expect(againBody.auditRecorded).toBe(true);
    expect(againBody.auditFailures).toEqual([]);
    expect(againBody.truncated).toBe(false);
    console.log(
      `[revoke-stale-http] idempotent body=${JSON.stringify(againBody)}`,
    );

    const grantsAgain = await request(app.getHttpServer())
      .get(`/agent/sessions/${sid}/grants`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(grantsAgain.status).toBe(200);
    const grantsAgainBody = grantsAgain.body?.data ?? grantsAgain.body;
    expect(Array.isArray(grantsAgainBody)).toBe(true);
    expect(grantsAgainBody).toHaveLength(1);
    expect(grantsAgainBody[0].approvalKey).toBe(keyCurrent);
    expect(grantsAgainBody[0].policyState).toBe("current");
    expect(grantsAgainBody[0].usable).toBe(true);

    // 鉴权：无 token → 401；真注册面建 role=user 账号登录 → 403（ADMIN-only 闸）。
    const noToken = await request(app.getHttpServer()).post(revokeStaleUrl);
    expect(noToken.status).toBe(401);

    const username = `e2e-revoke-stale-${runId}`;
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
      .post(revokeStaleUrl)
      .set("Authorization", `Bearer ${userToken as string}`);
    expect(forbidden.status).toBe(403);
    console.log(
      `[revoke-stale-http] auth surface 401=${noToken.status} 403=${forbidden.status}`,
    );
  });

  it("R307-C ① 批量撤销带 reason：逐行审计落 reason、读面回读同值、幂等不新增审计行", async () => {
    const snapRes = await request(app.getHttpServer())
      .get("/agent/policy/snapshot")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(snapRes.status).toBe(200);
    const currentFp: string = (snapRes.body?.data ?? snapRes.body).fingerprint;
    expect(currentFp).toMatch(/^[0-9a-f]{64}$/);

    const sid = await seedSession();
    extraSessionIds.push(sid);
    const sentinelFp = "ff".repeat(32);
    const keyCurrent = `aprs-${sid}-cur-${runId}`;
    const keyStale = `aprs-${sid}-stale-${runId}`;
    const keyNull = `aprs-${sid}-null-${runId}`;
    await seedGrantRow({
      sid,
      key: keyCurrent,
      fp: currentFp,
      reason: "e2e batch reason current",
      argsSalt: "br-cur",
    });
    await seedGrantRow({
      sid,
      key: keyStale,
      fp: sentinelFp,
      reason: "e2e batch reason stale",
      argsSalt: "br-stale",
    });
    await seedGrantRow({
      sid,
      key: keyNull,
      fp: null,
      reason: "e2e batch reason null",
      argsSalt: "br-null",
    });

    const BATCH_REASON = "策略收紧，批量收回";
    const res = await request(app.getHttpServer())
      .post(`/agent/sessions/${sid}/grants/revoke-stale`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: BATCH_REASON });
    expect([200, 201]).toContain(res.status);
    const body = res.body?.data ?? res.body;

    expect(body.revokedCount).toBe(2);
    expect(body.skippedCount).toBe(0);
    expect(body.skipped).toEqual([]);
    expect(body.auditRecorded).toBe(true);
    expect(body.auditFailures).toEqual([]);

    // 响应不回显 reason：顶层键 / 每行键集 / 序列化串三处都不含 reason。
    // 顶层 7 键：R303 additive `truncated` 在本小批量场景同样恒 false。
    const TOP_KEYS = [
      "revokedCount",
      "skippedCount",
      "revoked",
      "skipped",
      "auditRecorded",
      "auditFailures",
      "truncated",
    ].sort();
    expect(Object.keys(body).sort()).toEqual(TOP_KEYS);
    expect(body.truncated).toBe(false);
    expect(Object.keys(body)).not.toContain("reason");
    const ROW_KEYS = [
      "approvalKey",
      "toolName",
      "revokedBy",
      "revokedAt",
    ].sort();
    const revokedKeys: string[] = [];
    for (const row of body.revoked as Record<string, unknown>[]) {
      expect(Object.keys(row).sort()).toEqual(ROW_KEYS);
      expect(Object.keys(row)).not.toContain("reason");
      revokedKeys.push(String(row.approvalKey));
    }
    expect([...revokedKeys].sort()).toEqual([keyStale, keyNull].sort());
    expect(JSON.stringify(body)).not.toContain("reason");

    // 逐行审计回读：每个被撤 key 的审计行 detail.reason === 同一文本。
    const staleKeys = [keyStale, keyNull];
    for (const k of staleKeys) {
      const rows = await fetchAuditRows(k);
      expect(rows.length).toBeGreaterThanOrEqual(1);
      for (const r of rows) {
        const detail = (r.detail ?? {}) as Record<string, unknown>;
        expect(detail.reason).toBe(BATCH_REASON);
        expect(detail.sessionId).toBe(sid);
      }
    }

    // 历史读面：被撤两行 reason 同值；current 行不在列表；每行 8 键白名单。
    const revocations = await fetchRevocations(sid);
    const byKey = new Map(
      revocations.map((r) => [String(r.approvalKey), r] as const),
    );
    expect(byKey.has(keyCurrent)).toBe(false);
    const ROW8_KEYS = [
      "auditId",
      "approvalKey",
      "toolName",
      "originalDecidedBy",
      "revokedBy",
      "revokedAt",
      "recordedAt",
      "reason",
    ].sort();
    for (const k of staleKeys) {
      const row = byKey.get(k);
      expect(row).toBeTruthy();
      expect(Object.keys(row as Record<string, unknown>).sort()).toEqual(
        ROW8_KEYS,
      );
      expect(row?.reason).toBe(BATCH_REASON);
    }

    // 幂等：再调一次（无 body）→ 0/0，且不新增审计行（对比调用前后条数）。
    const beforeCounts = new Map<string, number>();
    for (const k of staleKeys) {
      beforeCounts.set(k, (await fetchAuditRows(k)).length);
    }
    const again = await request(app.getHttpServer())
      .post(`/agent/sessions/${sid}/grants/revoke-stale`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect([200, 201]).toContain(again.status);
    const againBody = again.body?.data ?? again.body;
    expect(againBody.revokedCount).toBe(0);
    expect(againBody.skippedCount).toBe(0);
    expect(againBody.revoked).toEqual([]);
    for (const k of staleKeys) {
      expect((await fetchAuditRows(k)).length).toBe(beforeCounts.get(k));
    }
    console.log(
      `[revoke-stale-http] R307-C ① batch reason=${JSON.stringify(BATCH_REASON)} revoked=${revokedKeys.length}`,
    );
  });

  it("R307-C ② 单行撤销带 reason：首尾空格被 trim，审计与读面同为 trim 后文本", async () => {
    const sid = await seedSession();
    extraSessionIds.push(sid);
    const key = `aprs-${sid}-single-${runId}`;
    await seedGrantRow({
      sid,
      key,
      fp: "ff".repeat(32),
      reason: "e2e single trim",
      argsSalt: "single-trim",
    });

    const RAW = "  单行撤销，含前后空格  ";
    const expectReason = "单行撤销，含前后空格";
    const res = await request(app.getHttpServer())
      .post(`/agent/sessions/${sid}/grants/${key}/revoke`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: RAW });
    expect([200, 201]).toContain(res.status);

    const rows = await fetchAuditRows(key);
    expect(rows.length).toBeGreaterThanOrEqual(1);
    for (const r of rows) {
      const detail = (r.detail ?? {}) as Record<string, unknown>;
      expect(detail.reason).toBe(expectReason);
    }
    const revocations = await fetchRevocations(sid);
    const row = revocations.find((r) => r.approvalKey === key);
    expect(row).toBeTruthy();
    expect(row?.reason).toBe(expectReason);
  });

  it("R307-C ③ reason 内含凭据：审计不落原文 token、占位符 [REDACTED]；读面回读同一脱敏文本", async () => {
    const sid = await seedSession();
    extraSessionIds.push(sid);
    const key = `aprs-${sid}-redact-${runId}`;
    await seedGrantRow({
      sid,
      key,
      fp: "ff".repeat(32),
      reason: "e2e redact",
      argsSalt: "redact",
    });

    const SECRET = "abc123456";
    const res = await request(app.getHttpServer())
      .post(`/agent/sessions/${sid}/grants/${key}/revoke`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: `排查失败，token=${SECRET}` });
    expect([200, 201]).toContain(res.status);

    const rows = await fetchAuditRows(key);
    expect(rows.length).toBeGreaterThanOrEqual(1);
    let storedReason: string | undefined;
    for (const r of rows) {
      const detail = (r.detail ?? {}) as Record<string, unknown>;
      const reason = detail.reason;
      expect(typeof reason).toBe("string");
      expect(String(reason)).not.toContain(SECRET);
      expect(String(reason)).toContain("[REDACTED]");
      storedReason = String(reason);
    }
    const revocations = await fetchRevocations(sid);
    const row = revocations.find((r) => r.approvalKey === key);
    expect(row).toBeTruthy();
    expect(row?.reason).toBe(storedReason);
    expect(row?.reason).not.toContain(SECRET);
  });

  it("R307-C ④ reason 省略 / 纯空格：审计 detail 不出现 reason 键，读面 reason 回落 null", async () => {
    const sid = await seedSession();
    extraSessionIds.push(sid);
    const keyOmit = `aprs-${sid}-omit-${runId}`;
    const keyBlank = `aprs-${sid}-blank-${runId}`;
    await seedGrantRow({
      sid,
      key: keyOmit,
      fp: "ff".repeat(32),
      reason: "e2e omit",
      argsSalt: "omit",
    });
    await seedGrantRow({
      sid,
      key: keyBlank,
      fp: "ff".repeat(32),
      reason: "e2e blank",
      argsSalt: "blank",
    });

    const omitRes = await request(app.getHttpServer())
      .post(`/agent/sessions/${sid}/grants/${keyOmit}/revoke`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect([200, 201]).toContain(omitRes.status);

    const blankRes = await request(app.getHttpServer())
      .post(`/agent/sessions/${sid}/grants/${keyBlank}/revoke`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "   " });
    expect([200, 201]).toContain(blankRes.status);

    for (const k of [keyOmit, keyBlank]) {
      const rows = await fetchAuditRows(k);
      expect(rows.length).toBeGreaterThanOrEqual(1);
      for (const r of rows) {
        const detail = (r.detail ?? {}) as Record<string, unknown>;
        expect(Object.prototype.hasOwnProperty.call(detail, "reason")).toBe(
          false,
        );
      }
    }
    const revocations = await fetchRevocations(sid);
    for (const k of [keyOmit, keyBlank]) {
      const row = revocations.find((r) => r.approvalKey === k);
      expect(row).toBeTruthy();
      expect(row?.reason).toBeNull();
    }
  });

  it("R307-C ⑤ 非法请求体 400：超长 / 非字符串 / 未知字段，且错误响应不回显原文", async () => {
    // 校验在全局 ValidationPipe 层拒绝（controller 方法体不进入），无 DB 副作用；
    // 会话 / approvalKey 用随机值即可。
    const sid = randomUUID();
    const batchUrl = `/agent/sessions/${sid}/grants/revoke-stale`;
    const singleUrl = `/agent/sessions/${sid}/grants/aprs-nonexistent-${runId}/revoke`;
    const longReason = "x".repeat(201);

    // 超长 201 字符 → 400；响应体不回显原文（不截断、不回显）。
    const longRes = await request(app.getHttpServer())
      .post(batchUrl)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: longReason });
    expect(longRes.status).toBe(400);
    expect(JSON.stringify(longRes.body)).not.toContain("x".repeat(50));

    // 非字符串 → 400。
    const numRes = await request(app.getHttpServer())
      .post(batchUrl)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: 123 });
    expect(numRes.status).toBe(400);

    // 未知字段 → 400（forbidNonWhitelisted）。
    const unknownRes = await request(app.getHttpServer())
      .post(batchUrl)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "x", foo: 1 });
    expect(unknownRes.status).toBe(400);

    // 单行端点同款：超长 → 400、非字符串 → 400。
    const longSingle = await request(app.getHttpServer())
      .post(singleUrl)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: longReason });
    expect(longSingle.status).toBe(400);
    const numSingle = await request(app.getHttpServer())
      .post(singleUrl)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: 123 });
    expect(numSingle.status).toBe(400);
  });
});
