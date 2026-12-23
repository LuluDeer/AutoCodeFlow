/**
 * L2 真栈升级复验 · TTL 审批 sweep 不误杀 granted 未 consume 会话（AGENTS §4.4 第 3 级）。
 *
 * 被测修复：de68a0cfd ① —— `AgentSessionService.sweepStaleApprovals` 的跳过判据
 * 由 `hasPendingForSession(sessionId)` 改为 `hasPendingForSession(sessionId, true)`，
 * 后者委托 `hasPendingOrGrantedForSession`（scope=once + pending/granted）。此前
 * 会话上有一张已批准但尚未 consume 的单 G、另一张 pending P 过期时，P 被标
 * expired 后判据为 false，会话被误收敛 failed，G 永久失去被 consume 的机会。
 *
 * 级别说明：真 PG（throwaway 库 + 全量迁移）+ 真 Nest `AppModule` + 真 Redis/BullMQ；
 * 唯一替身是模型（不触发模型调用）。断言的是 DB 副作用：approval 行状态/时间戳、
 * session 行状态/结束时刻、granted 单后续被 consume 的终态。
 *
 * 隔离：只在 *_test / *_e2e 库运行（env.sh 指向一次性库）；按 runId 前缀清理
 * approvals / sessions，审计表 append-only 只读不删；Redis 用独立逻辑库 13。
 */
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { DataSource } from "typeorm";
import request from "supertest";

import { createTestApp, loginAsAdmin } from "./helpers/app.helper";
import {
  AGENT_APPROVAL_TTL_MS,
  AgentApprovalsService,
} from "../src/modules/agent/runtime/agent-approvals.service";
import { AgentSessionService } from "../src/modules/agent/runtime/agent-session.service";
import { WAITING_FOR_APPROVAL_PREFIX } from "../src/modules/agent/runtime/agent-approval-waiting";

jest.setTimeout(180_000);

describe("L2 级别 3 · 审批 TTL sweep 与 granted 未消费单（真 PG + 真 Nest）", () => {
  let app: INestApplication;
  let db: DataSource;
  let sessions: AgentSessionService;
  let approvals: AgentApprovalsService;
  let adminToken: string;
  let currentFingerprint: string;
  const runId = randomUUID().replace(/-/g, "").slice(0, 10);
  const sessionIds: string[] = [];

  async function q<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await db.query(sql, params)) as T[];
  }

  async function seedSession(waitingFor: string | null): Promise<string> {
    const id = randomUUID();
    sessionIds.push(id);
    await q(
      `INSERT INTO agent_sessions
         (id, kind, "triggerSource", "createdBy", status, "waitingFor", title)
       VALUES ($1, 'incident', 'e2e-l2-sweep', $2, 'waiting_input', $3, $4)`,
      [id, `e2e-l2-${runId}`, waitingFor, `L2 sweep ${runId}`],
    );
    return id;
  }

  async function seedApproval(opts: {
    sid: string;
    key: string;
    status: "pending" | "granted";
    scope: "once" | "session";
    fingerprint: string;
    createdAt: Date;
    decidedBy?: string | null;
    decidedAt?: Date | null;
  }): Promise<void> {
    await q(
      `INSERT INTO agent_approvals
         ("approvalKey", "sessionId", "toolName", reason, "argsDigest", preview,
          status, scope, "policyFingerprint", "expiresAt", "decidedBy", "decidedAt",
          "consumedAt", "createdAt")
       VALUES ($1, $2, 'stop_deployment', $3, $4, NULL,
               $5, $6, $7, NULL, $8, $9, NULL, $10)`,
      [
        opts.key,
        opts.sid,
        `L2 sweep fixture ${runId}`,
        "f".repeat(64),
        opts.status,
        opts.scope,
        opts.fingerprint,
        opts.decidedBy ?? null,
        opts.decidedAt ?? null,
        opts.createdAt,
      ],
    );
  }

  async function readApproval(key: string): Promise<Record<string, any>> {
    const rows = await q<Record<string, any>>(
      `SELECT status, scope, "decidedBy", "decidedAt", "consumedAt", "revokedAt"
         FROM agent_approvals WHERE "approvalKey" = $1`,
      [key],
    );
    return rows[0] as Record<string, any>;
  }

  async function readSession(id: string): Promise<Record<string, any>> {
    const rows = await q<Record<string, any>>(
      `SELECT status, "waitingFor", "finishedAt", "errorMessage"
         FROM agent_sessions WHERE id = $1`,
      [id],
    );
    return rows[0] as Record<string, any>;
  }

  beforeAll(async () => {
    const dbName = process.env.DB_DATABASE ?? "";
    if (!/(^|_)(test|e2e)(_|$)/i.test(dbName)) {
      throw new Error(`只允许 *_test / *_e2e 库（实际 ${dbName}）`);
    }
    app = await createTestApp();
    db = app.get(DataSource);
    sessions = app.get(AgentSessionService);
    approvals = app.get(AgentApprovalsService);
    adminToken = await loginAsAdmin(app);
    const snap = await request(app.getHttpServer())
      .get("/agent/policy/snapshot")
      .set("Authorization", `Bearer ${adminToken}`);
    expect([200, 201]).toContain(snap.status);
    currentFingerprint = String(
      (snap.body?.data ?? snap.body).fingerprint ?? "",
    );
    expect(currentFingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  afterAll(async () => {
    try {
      if (db?.isInitialized && sessionIds.length) {
        await q(
          `DELETE FROM agent_events WHERE "sessionId" = ANY($1::uuid[])`,
          [sessionIds],
        );
        await q(
          `DELETE FROM agent_approvals WHERE "sessionId" = ANY($1::uuid[])`,
          [sessionIds],
        );
        await q(`DELETE FROM agent_sessions WHERE id = ANY($1::uuid[])`, [
          sessionIds,
        ]);
      }
      await app?.close();
    } catch {
      // 清理失败不覆盖用例结论（throwaway 库随后整体销毁）
    }
  });

  it("① pending 过期 + granted 未 consume：sweep 不误杀，G 仍可 consume（副作用直查）", async () => {
    const sid = await seedSession(
      `${WAITING_FOR_APPROVAL_PREFIX} apr-${runId}-p`,
    );
    const pendingKey = `l2-${runId}-pending`;
    const grantedKey = `l2-${runId}-granted`;
    await seedApproval({
      sid,
      key: pendingKey,
      status: "pending",
      scope: "once",
      fingerprint: currentFingerprint,
      createdAt: new Date(Date.now() - AGENT_APPROVAL_TTL_MS - 60_000),
    });
    await seedApproval({
      sid,
      key: grantedKey,
      status: "granted",
      scope: "once",
      fingerprint: currentFingerprint,
      createdAt: new Date(Date.now() - 3_600_000),
      decidedBy: "l2-approver",
      decidedAt: new Date(Date.now() - 3_600_000),
    });

    const converged = await sessions.sweepStaleApprovals(new Date());
    expect(converged).toBe(0);

    const pendingRow = await readApproval(pendingKey);
    expect(pendingRow.status).toBe("expired");
    expect(pendingRow.decidedBy).toBe("system:approval-ttl");
    expect(pendingRow.decidedAt).toBeTruthy();

    const session = await readSession(sid);
    expect(session.status).toBe("waiting_input");
    expect(session.finishedAt).toBeNull();
    expect(session.waitingFor).toContain(WAITING_FOR_APPROVAL_PREFIX);

    const grantedRow = await readApproval(grantedKey);
    expect(grantedRow.status).toBe("granted");
    expect(grantedRow.consumedAt).toBeNull();

    // 已批准的副作用没有被 sweep 吞掉：真实 consume 条件写命中并落 consumedAt。
    await expect(
      approvals.consume(grantedKey, currentFingerprint),
    ).resolves.toBe(true);
    const consumed = await readApproval(grantedKey);
    expect(consumed.status).toBe("consumed");
    expect(consumed.consumedAt).toBeTruthy();
  });

  it("② 仅过期 pending、无任何 granted：会话照常收敛 failed（负面对照）", async () => {
    const sid = await seedSession(
      `${WAITING_FOR_APPROVAL_PREFIX} apr-${runId}-solo`,
    );
    const pendingKey = `l2-${runId}-solo-pending`;
    await seedApproval({
      sid,
      key: pendingKey,
      status: "pending",
      scope: "once",
      fingerprint: currentFingerprint,
      createdAt: new Date(Date.now() - AGENT_APPROVAL_TTL_MS - 120_000),
    });

    const converged = await sessions.sweepStaleApprovals(new Date());
    expect(converged).toBe(1);

    const row = await readApproval(pendingKey);
    expect(row.status).toBe("expired");
    const session = await readSession(sid);
    expect(session.status).toBe("failed");
    expect(session.finishedAt).toBeTruthy();
    expect(String(session.errorMessage)).toContain("审批超时");
    expect(session.waitingFor).toBeNull();
  });

  it("③ granted 是 scope=session 派生行时不算“还在等”：仍收敛 failed（口径不放松）", async () => {
    const sid = await seedSession(
      `${WAITING_FOR_APPROVAL_PREFIX} apr-${runId}-derived`,
    );
    const pendingKey = `l2-${runId}-derived-pending`;
    const derivedKey = `l2-${runId}-derived-session`;
    await seedApproval({
      sid,
      key: pendingKey,
      status: "pending",
      scope: "once",
      fingerprint: currentFingerprint,
      createdAt: new Date(Date.now() - AGENT_APPROVAL_TTL_MS - 180_000),
    });
    await seedApproval({
      sid,
      key: derivedKey,
      status: "granted",
      scope: "session",
      fingerprint: currentFingerprint,
      createdAt: new Date(Date.now() - 3_600_000),
      decidedBy: "l2-approver",
      decidedAt: new Date(Date.now() - 3_600_000),
    });

    const converged = await sessions.sweepStaleApprovals(new Date());
    expect(converged).toBe(1);

    const session = await readSession(sid);
    expect(session.status).toBe("failed");
    expect(String(session.errorMessage)).toContain("审批超时");
    const derived = await readApproval(derivedKey);
    expect(derived.status).toBe("granted");
    expect(derived.scope).toBe("session");
  });
});
