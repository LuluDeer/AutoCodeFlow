/**
 * L2 真栈升级复验 · phrase 审批指纹取自 DB 策略快照（AGENTS §4.4 第 3 级）。
 *
 * 被测修复：de68a0cfd ② —— `AgentController.decideApprovalByPhrase` 不再用
 * env-only `ConfigService` 自算策略指纹，改走 `currentPolicyFingerprintSnapshot()`
 * （与审批落库 / boundary 同一个 R291 DB 快照），快照缺席 → 503。
 *
 * 对照逻辑：先记录空库（env 口径）指纹 FP_ENV，再向真 `system_configs` 写四个
 * agent.policy 开关并刷新快照得到 FP_DB（source=db），两项必须不同。
 *  · 以 FP_DB 落库的 pending 单 → phrase allow 必须 2xx 且 DB 翻 granted；
 *  · 以 FP_ENV 落库的 pending 单 → phrase allow 必须被拒且 DB 保持 pending。
 * 若实现回退到 env 指纹，两条断言会互换失败 —— 这是本用例的反假绿锚点。
 *
 * 级别说明：真 PG（throwaway 库 + 全量迁移）+ 真 Nest AppModule + 真 Redis；
 * 断言 DB 副作用（审批行状态 / decidedBy / 策略快照 source），不是「200 即通过」。
 * 隔离：按 runId 前缀清理 approvals/sessions 与本用例写入的 system_configs；
 * Redis 使用独立逻辑库 13；只在 *_test / *_e2e 库运行。
 */
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { DataSource } from "typeorm";
import request from "supertest";

import { createTestApp, loginAsAdmin } from "./helpers/app.helper";
import {
  AGENT_POLICY_KEYS,
  AgentPolicySnapshotService,
} from "../src/modules/agent/boundary/agent-policy-snapshot.service";

jest.setTimeout(180_000);

describe("L2 级别 3 · phrase 审批指纹来源 DB 快照（真 PG + 真 Nest）", () => {
  let app: INestApplication;
  let db: DataSource;
  let snapshot: AgentPolicySnapshotService;
  let adminToken: string;
  let envFingerprint: string;
  let dbFingerprint: string;

  const runId = randomUUID().replace(/-/g, "").slice(0, 10);
  const sessionIds: string[] = [];
  const policyKeys = Object.values(AGENT_POLICY_KEYS);
  /** 备份库中原有的同名配置行，afterAll 逐键恢复（本 throwaway 库原本为空）。 */
  const originalRows: Array<Record<string, any>> = [];

  async function q<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await db.query(sql, params)) as T[];
  }

  async function getSnapshot(): Promise<Record<string, any>> {
    const res = await request(app.getHttpServer())
      .get("/agent/policy/snapshot")
      .set("Authorization", `Bearer ${adminToken}`);
    expect([200, 201]).toContain(res.status);
    return (res.body?.data ?? res.body) as Record<string, any>;
  }

  async function seedSession(): Promise<string> {
    const id = randomUUID();
    sessionIds.push(id);
    // status=running：本用例只验证指纹来源与审批落库副作用；用 running 避开
    // granted 后 applyApprovalDecisionEffects 入队 resume，防止 worker 在夹具
    // 清理后消费到已删会话并打「session 不存在」噪声日志（不改产品语义）。
    await q(
      `INSERT INTO agent_sessions
         (id, kind, "triggerSource", "createdBy", status, title)
       VALUES ($1, 'incident', 'e2e-l2-phrase', $2, 'running', $3)`,
      [id, `e2e-l2-${runId}`, `L2 phrase ${runId}`],
    );
    return id;
  }

  async function seedPending(sid: string, key: string, fingerprint: string) {
    await q(
      `INSERT INTO agent_approvals
         ("approvalKey", "sessionId", "toolName", reason, "argsDigest", preview,
          status, scope, "policyFingerprint", "expiresAt")
       VALUES ($1, $2, 'update_task', $3, $4, NULL, 'pending', 'once', $5, NULL)`,
      [key, sid, `L2 phrase fixture ${runId}`, "d".repeat(64), fingerprint],
    );
  }

  async function readApproval(key: string): Promise<Record<string, any>> {
    const rows = await q<Record<string, any>>(
      `SELECT status, "decidedBy", "decidedAt", "consumedAt"
         FROM agent_approvals WHERE "approvalKey" = $1`,
      [key],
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
    snapshot = app.get(AgentPolicySnapshotService);
    adminToken = await loginAsAdmin(app);

    // 空库（或仅存量行）下的快照口径 = env/default，作为环境侧反证指纹。
    await snapshot.refresh();
    envFingerprint = String((await getSnapshot()).fingerprint ?? "");
    expect(envFingerprint).toMatch(/^[0-9a-f]{64}$/);

    const original = await q<Record<string, any>>(
      `SELECT key, value, "valueType", description, "isSecret"
         FROM system_configs WHERE key = ANY($1::text[])`,
      [policyKeys],
    );
    originalRows.push(...original);

    // 只把 writeRequiresApproval 翻成与 env 默认相反的值；四键齐备才 source=db。
    const dbValues: Record<string, string> = {
      [AGENT_POLICY_KEYS.writeRequiresApproval]: "true",
      [AGENT_POLICY_KEYS.dangerousRequiresApproval]: "true",
      [AGENT_POLICY_KEYS.allowDangerous]: "false",
      [AGENT_POLICY_KEYS.executableSourceGate]: "true",
    };
    for (const key of policyKeys) {
      await q(
        `INSERT INTO system_configs (key, value, "valueType", description)
         VALUES ($1, $2, 'boolean', $3)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = now()`,
        [key, dbValues[key], `L2 e2e ${runId}`],
      );
    }
    await snapshot.refresh();

    const snap = await getSnapshot();
    dbFingerprint = String(snap.fingerprint ?? "");
    expect(snap.source).toBe("db");
    expect(dbFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(dbFingerprint).not.toBe(envFingerprint);
  });

  afterAll(async () => {
    try {
      if (db?.isInitialized) {
        if (sessionIds.length) {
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
        for (const key of policyKeys) {
          await q(`DELETE FROM system_configs WHERE key = $1`, [key]);
        }
        for (const row of originalRows) {
          await q(
            `INSERT INTO system_configs (key, value, "valueType", description, "isSecret")
             VALUES ($1, $2, $3, $4, $5)`,
            [row.key, row.value, row.valueType, row.description, row.isSecret],
          );
        }
      }
      await app?.close();
    } catch {
      // 清理失败不覆盖用例结论（throwaway 库随后整体销毁）
    }
  });

  it("① 以 DB 快照指纹落库的审批：phrase allow 真正把行翻成 granted", async () => {
    const sid = await seedSession();
    const key = `l2-${runId}-dbfp`;
    await seedPending(sid, key, dbFingerprint);

    const res = await request(app.getHttpServer())
      .post(`/agent/sessions/${sid}/approvals/${key}/phrase`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ phrase: "allow" });

    expect([200, 201]).toContain(res.status);
    expect((res.body?.approval ?? res.body?.data?.approval)?.status).toBe(
      "granted",
    );
    const row = await readApproval(key);
    expect(row.status).toBe("granted");
    expect(row.decidedBy).toBe("admin");
    expect(row.decidedAt).toBeTruthy();
    expect(row.consumedAt).toBeNull();
  });

  it("② 以 env 指纹落库的审批：phrase allow 被拒，DB 行保持 pending（反证来源）", async () => {
    const sid = await seedSession();
    const key = `l2-${runId}-envfp`;
    await seedPending(sid, key, envFingerprint);

    const res = await request(app.getHttpServer())
      .post(`/agent/sessions/${sid}/approvals/${key}/phrase`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ phrase: "allow" });

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(JSON.stringify(res.body)).toContain("策略已变更");
    const row = await readApproval(key);
    expect(row.status).toBe("pending");
    expect(row.decidedBy).toBeNull();
    expect(row.decidedAt).toBeNull();
  });
});
