/**
 * R303 keyset 分页 · 真栈 e2e（AGENTS §4.4 第 3 级）：
 * 真 AppModule + 真 PG/Redis + supertest，裸路径 `/agent/...`，不用假仓储。
 *
 * 覆盖点：
 *  A. >100 active 会话级授权，全部 `expiresAt` 相同、靠 `approvalKey` 做 keyset
 *     tie-break；第 102 条 stale 行也必须被撤。混入 current 行（不得被动）与
 *     过期行（不得进入 active 面），并直查 DB + append-only `audit_logs`。
 *  B. 1005 条 active stale：第一次 `revokedCount=1000 / truncated=true`（有界扫描
 *     上限），DB 恰好 1000 revoked / 5 granted；第二次收尾 5 条，全部 revoked。
 *  C. 恰好 1000 条 active stale：`revokedCount=1000 / truncated=false`（防 off-by-one）。
 *
 * 断言全部落在真实 DB 副作用（行状态 / 计数 / 审计行），不以 HTTP 2xx 代替验收。
 * 夹具按 runId 唯一化；afterAll 只删 approvals/events/sessions，audit_logs 保留。
 *
 * 运行前必须 source throwaway env（禁止对 autoflow / autoflow_test 等共享库写入）。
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

jest.setTimeout(240_000);

/** 直插审批单的列形状（对齐 agent-approval.entity.ts，不用生产仓储）。 */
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

interface RevokeRow {
  approvalKey: string;
  toolName: string;
  revokedBy: string;
  revokedAt: string;
}

interface RevokeBody {
  revokedCount: number;
  skippedCount: number;
  revoked: RevokeRow[];
  skipped: string[];
  auditRecorded: boolean;
  auditFailures: string[];
  truncated: boolean;
}

interface ApprovalStateRow {
  approvalKey: string;
  status: string;
  revokedAt: unknown;
  revokedBy: string | null;
  policyFingerprint: string | null;
  expiresAt: string | Date;
}

interface AuditRow {
  id: number;
  action: string;
  resource: string | null;
  resourceId: string | null;
  detail: Record<string, unknown> | null;
}

describe("R303 keyset 分页边界（真栈 e2e）", () => {
  let app: INestApplication;
  let db: DataSource;
  let adminToken: string;

  const runId = randomUUID().replace(/-/g, "").slice(0, 12);
  const adminUsername = process.env.ADMIN_TEST_USER ?? "admin";
  const seedActor = `e2e-keyset-${runId}`;
  const sentinelFp = "ff".repeat(32);
  const sessionIds: string[] = [];

  const sha = (salt: string): string =>
    createHash("sha256").update(`${runId}|${salt}`).digest("hex");
  const pad4 = (n: number): string => String(n).padStart(4, "0");

  async function seedSession(title: string): Promise<string> {
    const id = randomUUID();
    await db.query(
      `INSERT INTO agent_sessions (id, kind, "triggerSource", "createdBy", status, title)
       VALUES ($1, 'incident', 'e2e', $2, 'waiting_input', $3)`,
      [id, seedActor, `e2e keyset ${title} ${runId}`],
    );
    sessionIds.push(id);
    return id;
  }

  /** 分批直插，避免 1005 行一次拼接出超长 SQL；每批 100 行 × 14 列。 */
  async function insertApprovals(rows: ApprovalSeed[]): Promise<void> {
    const columns =
      '("approvalKey", "sessionId", "toolName", reason, "argsDigest", preview,' +
      ' status, scope, "policyFingerprint", "expiresAt", "decidedBy", "decidedAt",' +
      ' "revokedAt", "revokedBy")';
    const chunkSize = 100;
    for (let offset = 0; offset < rows.length; offset += chunkSize) {
      const chunk = rows.slice(offset, offset + chunkSize);
      const params: unknown[] = [];
      const tuples = chunk.map((row, idx) => {
        const base = idx * 14;
        params.push(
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
        );
        return (
          `($${base + 1},$${base + 2},$${base + 3},$${base + 4},` +
          `$${base + 5},$${base + 6},$${base + 7},$${base + 8},` +
          `$${base + 9},$${base + 10},$${base + 11},$${base + 12},` +
          `$${base + 13},$${base + 14})`
        );
      });
      await db.query(
        `INSERT INTO agent_approvals ${columns} VALUES ${tuples.join(", ")}`,
        params,
      );
    }
  }

  function makeGrant(opts: {
    sid: string;
    key: string;
    fp: string | null;
    expiresAt: Date;
    decidedAt: Date;
  }): ApprovalSeed {
    return {
      approvalKey: opts.key,
      sessionId: opts.sid,
      toolName: "stop_deployment",
      reason: `e2e keyset fixture ${runId}`,
      argsDigest: sha(opts.key),
      preview: null,
      status: "granted",
      scope: "session",
      policyFingerprint: opts.fp,
      expiresAt: opts.expiresAt,
      decidedBy: `e2e-approver-${runId}`,
      decidedAt: opts.decidedAt,
      revokedAt: null,
      revokedBy: null,
    };
  }

  /** 当前指纹必须来自真读面 GET /agent/policy/snapshot。 */
  async function currentFingerprint(): Promise<string> {
    const res = await request(app.getHttpServer())
      .get("/agent/policy/snapshot")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    const body = res.body?.data ?? res.body;
    const fingerprint: string = body.fingerprint;
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(sentinelFp).not.toBe(fingerprint);
    return fingerprint;
  }

  async function revokeStale(sid: string): Promise<RevokeBody> {
    const res = await request(app.getHttpServer())
      .post(`/agent/sessions/${sid}/grants/revoke-stale`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect([200, 201]).toContain(res.status);
    const body = (res.body?.data ?? res.body) as RevokeBody;
    expect(Object.keys(body).sort()).toEqual(
      [
        "revokedCount",
        "skippedCount",
        "revoked",
        "skipped",
        "auditRecorded",
        "auditFailures",
        "truncated",
      ].sort(),
    );
    return body;
  }

  async function approvalStates(
    sid: string,
  ): Promise<Map<string, ApprovalStateRow>> {
    const rows = (await db.query(
      `SELECT "approvalKey", status, "revokedAt", "revokedBy",
              "policyFingerprint", "expiresAt"
         FROM agent_approvals WHERE "sessionId" = $1`,
      [sid],
    )) as ApprovalStateRow[];
    return new Map(rows.map((row) => [row.approvalKey, row]));
  }

  async function countByStatus(sid: string, status: string): Promise<number> {
    const rows = (await db.query(
      `SELECT count(*)::int AS n
         FROM agent_approvals WHERE "sessionId" = $1 AND status = $2`,
      [sid, status],
    )) as Array<{ n: number }>;
    return Number(rows[0]?.n ?? -1);
  }

  /** append-only 审计表按 approvalKey 直查（不经审计读面）。 */
  async function auditRowsForKeys(keys: string[]): Promise<AuditRow[]> {
    if (keys.length === 0) return [];
    return (await db.query(
      `SELECT id, action, resource, "resourceId", detail
         FROM audit_logs
        WHERE action = $1 AND resource = $2 AND "resourceId" = ANY($3::text[])`,
      [
        AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION,
        AGENT_SESSION_GRANT_AUDIT_RESOURCE,
        keys,
      ],
    )) as AuditRow[];
  }

  function expectRevokedRow(
    row: ApprovalStateRow | undefined,
    key: string,
  ): void {
    expect(row).toBeTruthy();
    expect(row?.approvalKey).toBe(key);
    expect(row?.status).toBe("revoked");
    expect(row?.revokedAt).not.toBeNull();
    expect(row?.revokedBy).toBe(adminUsername);
  }

  function expectUntouchedRow(
    row: ApprovalStateRow | undefined,
    key: string,
  ): void {
    expect(row).toBeTruthy();
    expect(row?.approvalKey).toBe(key);
    expect(row?.status).toBe("granted");
    expect(row?.revokedAt).toBeNull();
    expect(row?.revokedBy).toBeNull();
  }

  /** 同一 expiresAt + 零填充 approvalKey：把 keyset 的 tie-break 单独逼出来。 */
  async function seedUniformStaleSession(
    count: number,
    currentFp: string,
  ): Promise<{ sid: string; keys: string[] }> {
    // 参数参与断言：哨兵指纹必须与真读面当前指纹不同，否则 B/C 的 stale 判定失去意义。
    expect(sentinelFp).not.toBe(currentFp);
    const sid = await seedSession(`uniform-${count}`);
    const expiresAt = new Date(Date.now() + 7_200_000);
    const decidedAt = new Date(Date.now() - 120_000);
    const keys = Array.from(
      { length: count },
      (_, i) => `aprs-${sid}-k-${pad4(i)}-${runId}`,
    );
    await insertApprovals(
      keys.map((key) =>
        makeGrant({ sid, key, fp: sentinelFp, expiresAt, decidedAt }),
      ),
    );
    return { sid, keys };
  }

  beforeAll(async () => {
    const dbName = process.env.DB_DATABASE ?? "";
    if (!/(^|_)(test|e2e)(_|$)/i.test(dbName)) {
      throw new Error(
        `revoke-stale keyset e2e 需要显式 test/e2e 库（收到 DB_DATABASE=${dbName || "<empty>"}）`,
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
        for (const sid of sessionIds) {
          await db.query(`DELETE FROM agent_approvals WHERE "sessionId" = $1`, [
            sid,
          ]);
          await db.query(`DELETE FROM agent_events WHERE "sessionId" = $1`, [
            sid,
          ]);
          await db.query(`DELETE FROM agent_sessions WHERE id = $1`, [sid]);
        }
        for (const sid of sessionIds) {
          const left = (await db.query(
            `SELECT
               (SELECT count(*)::int FROM agent_approvals WHERE "sessionId" = $1) AS approvals,
               (SELECT count(*)::int FROM agent_sessions WHERE id = $1) AS sessions`,
            [sid],
          )) as Array<{ approvals: number; sessions: number }>;
          expect(Number(left[0]?.approvals ?? -1)).toBe(0);
          expect(Number(left[0]?.sessions ?? -1)).toBe(0);
        }
      }
    } finally {
      await app?.close();
    }
  });

  it("A：>100 active，同 expiresAt 靠 approvalKey 跨页；第 102 条 stale 也撤，current/过期行不动", async () => {
    const currentFp = await currentFingerprint();
    const sid = await seedSession("A-tiebreak");
    const now = Date.now();
    const activeExpiry = new Date(now + 3_600_000);
    const expiredExpiry = new Date(now - 60_000);
    const decidedAt = new Date(now - 120_000);

    // 108 条 active，expiresAt 完全一样；current 插在 7 / 58 / 106 位（占页槽但不撤）。
    const currentIndexes = new Set([7, 58, 106]);
    const activeKeys: string[] = [];
    const staleKeys: string[] = [];
    const currentKeys: string[] = [];
    const rows: ApprovalSeed[] = [];
    for (let i = 0; i <= 107; i += 1) {
      const key = `aprs-${sid}-k-${pad4(i)}-${runId}`;
      const isCurrent = currentIndexes.has(i);
      activeKeys.push(key);
      if (isCurrent) currentKeys.push(key);
      else staleKeys.push(key);
      rows.push(
        makeGrant({
          sid,
          key,
          fp: isCurrent ? currentFp : sentinelFp,
          expiresAt: activeExpiry,
          decidedAt,
        }),
      );
    }

    // 过期行：stale 指纹但 expiresAt <= now，必须被 active 面排除。
    const expiredKeys: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const key = `aprs-${sid}-x-${pad4(i)}-${runId}`;
      expiredKeys.push(key);
      rows.push(
        makeGrant({
          sid,
          key,
          fp: sentinelFp,
          expiresAt: expiredExpiry,
          decidedAt,
        }),
      );
    }
    await insertApprovals(rows);

    expect(activeKeys).toHaveLength(108);
    expect(staleKeys).toHaveLength(105);
    expect(currentKeys).toHaveLength(3);
    // 第 102 条 active（0-based 101）落在第二页，且确实是 stale。
    const lateKey = activeKeys[101];
    expect(lateKey).toBe(`aprs-${sid}-k-${pad4(101)}-${runId}`);
    expect(staleKeys).toContain(lateKey);

    const body = await revokeStale(sid);
    expect(body.revokedCount).toBe(105);
    expect(body.skippedCount).toBe(0);
    expect(body.skipped).toEqual([]);
    expect(body.auditRecorded).toBe(true);
    expect(body.auditFailures).toEqual([]);
    expect(body.truncated).toBe(false);

    const revokedKeys = body.revoked.map((row) => row.approvalKey);
    expect(revokedKeys).toHaveLength(105);
    expect([...revokedKeys].sort()).toEqual([...staleKeys].sort());
    expect(revokedKeys).toContain(lateKey);
    for (const key of currentKeys) expect(revokedKeys).not.toContain(key);
    for (const key of expiredKeys) expect(revokedKeys).not.toContain(key);

    // DB 直查：stale 全 revoked，current 与过期行原样 granted。
    const states = await approvalStates(sid);
    expect(states.size).toBe(112);
    for (const key of staleKeys) expectRevokedRow(states.get(key), key);
    for (const key of currentKeys) expectUntouchedRow(states.get(key), key);
    for (const key of expiredKeys) expectUntouchedRow(states.get(key), key);
    expect(await countByStatus(sid, "revoked")).toBe(105);
    expect(await countByStatus(sid, "granted")).toBe(7);

    // append-only 审计按 approvalKey 逐键回读。
    const auditRows = await auditRowsForKeys(staleKeys);
    const auditKeySet = new Set(auditRows.map((row) => row.resourceId));
    for (const key of staleKeys) expect(auditKeySet.has(key)).toBe(true);
    for (const row of auditRows) {
      expect(row.action).toBe(AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION);
      expect(row.resource).toBe(AGENT_SESSION_GRANT_AUDIT_RESOURCE);
      expect((row.detail ?? {}).sessionId).toBe(sid);
    }
    console.log(
      `[revoke-stale-keyset] A revoked=${body.revokedCount} truncated=${body.truncated} lateKey=${lateKey} audit=${auditRows.length}`,
    );
  });

  it("B：1005 条 active stale，第一次 1000 + truncated=true，第二次 5 + truncated=false", async () => {
    const currentFp = await currentFingerprint();
    const { sid, keys } = await seedUniformStaleSession(1005, currentFp);
    const expectedFirst = keys.slice(0, 1000);
    const expectedRest = keys.slice(1000);

    const first = await revokeStale(sid);
    expect(first.revokedCount).toBe(1000);
    expect(first.skippedCount).toBe(0);
    expect(first.auditRecorded).toBe(true);
    expect(first.auditFailures).toEqual([]);
    expect(first.truncated).toBe(true);
    expect([...first.revoked.map((row) => row.approvalKey)].sort()).toEqual(
      [...expectedFirst].sort(),
    );

    expect(await countByStatus(sid, "revoked")).toBe(1000);
    expect(await countByStatus(sid, "granted")).toBe(5);
    const statesAfterFirst = await approvalStates(sid);
    for (const key of expectedFirst) {
      expectRevokedRow(statesAfterFirst.get(key), key);
    }
    for (const key of expectedRest) {
      expectUntouchedRow(statesAfterFirst.get(key), key);
    }

    const auditAfterFirst = await auditRowsForKeys(keys);
    expect(auditAfterFirst).toHaveLength(1000);
    const firstAuditKeys = new Set(
      auditAfterFirst.map((row) => row.resourceId),
    );
    for (const key of expectedFirst) expect(firstAuditKeys.has(key)).toBe(true);
    for (const key of expectedRest) expect(firstAuditKeys.has(key)).toBe(false);

    const second = await revokeStale(sid);
    expect(second.revokedCount).toBe(5);
    expect(second.skippedCount).toBe(0);
    expect(second.truncated).toBe(false);
    expect([...second.revoked.map((row) => row.approvalKey)].sort()).toEqual(
      [...expectedRest].sort(),
    );

    expect(await countByStatus(sid, "revoked")).toBe(1005);
    expect(await countByStatus(sid, "granted")).toBe(0);
    const finalStates = await approvalStates(sid);
    for (const key of keys) expectRevokedRow(finalStates.get(key), key);
    const auditAfterSecond = await auditRowsForKeys(keys);
    expect(auditAfterSecond).toHaveLength(1005);
    console.log(
      `[revoke-stale-keyset] B first=${first.revokedCount}/truncated=${first.truncated} second=${second.revokedCount}/truncated=${second.truncated} audit=${auditAfterSecond.length}`,
    );
  });

  it("C：恰好 1000 条 active stale，revokedCount=1000 且 truncated=false（防 off-by-one）", async () => {
    const currentFp = await currentFingerprint();
    const { sid, keys } = await seedUniformStaleSession(1000, currentFp);

    const body = await revokeStale(sid);
    expect(body.revokedCount).toBe(1000);
    expect(body.skippedCount).toBe(0);
    expect(body.auditRecorded).toBe(true);
    expect(body.truncated).toBe(false);
    expect([...body.revoked.map((row) => row.approvalKey)].sort()).toEqual(
      [...keys].sort(),
    );
    expect(await countByStatus(sid, "revoked")).toBe(1000);
    expect(await countByStatus(sid, "granted")).toBe(0);
    const states = await approvalStates(sid);
    for (const key of keys) expectRevokedRow(states.get(key), key);
    expect(await auditRowsForKeys(keys)).toHaveLength(1000);
    console.log(
      `[revoke-stale-keyset] C revoked=${body.revokedCount} truncated=${body.truncated}`,
    );
  });
});
