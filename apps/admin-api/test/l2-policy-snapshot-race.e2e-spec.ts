/**
 * L2 级别 3 · 策略快照在途刷新不吞失效事件（真 PG + 真 Nest + 真配置写）。
 *
 * 被测修复：de68a0cfd ③ —— `AgentPolicySnapshotService.refresh()` 在途期间
 * 收到失效回调时置 pending 位，首轮 load 收尾后必须补刷一次；等待首轮
 * refresh 的调用方也要看到最终快照。旧实现会把失效吞掉，保留旧值。
 *
 *夹具只用计时控制，不用内存替身：
 *  · 真 SystemConfigService.findOne（真 PG 行）被临时「挂起」首轮 4 次读，
 *    读到的仍是旧值 A，延后返回，制造真实的在途窗口；
 *  · 真 `configService.upsert()` 写新值 B，走真实 invalidateCache → listener → refresh()；
 *  · 放行首轮后，finally 必须补刷，补刷读真 DB 的 B；
 *  · `await refresh1` 返回后断言快照/HTTP 读面已是 B，且真 DB 行确为 B。
 *
 * 反假绿：若实现没有 pending 补刷，await refresh1 后快照仍是 A ⇒ 用例红。
 *隔离：只在 *_test / *_e2e 库运行；按 runId 清理新建的 system_configs 行；
 * Redis 用调用方给定 REDIS_DB（独立逻辑库）。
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
import { SystemConfigService } from "../src/modules/config/config.service";

jest.setTimeout(180_000);

describe("L2 级别 3 · 策略快照在途刷新补刷（真 PG + 真 Nest）", () => {
  let app: INestApplication;
  let db: DataSource;
  let snapshot: AgentPolicySnapshotService;
  let configService: SystemConfigService;
  let adminToken: string;
  const runId = randomUUID().replace(/-/g, "").slice(0, 10);
  const keys = Object.values(AGENT_POLICY_KEYS);
  const insertedKeys: string[] = [];
  const valuesBefore = new Map<string, string>();

  async function q<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await db.query(sql, params)) as T[];
  }

  async function snapshotView(): Promise<Record<string, any>> {
    const res = await request(app.getHttpServer())
      .get("/agent/policy/snapshot")
      .set("Authorization", `Bearer ${adminToken}`);
    expect([200, 201]).toContain(res.status);
    return (res.body?.data ?? res.body) as Record<string, any>;
  }

  beforeAll(async () => {
    const dbName = process.env.DB_DATABASE ?? "";
    if (!/(^|_)(test|e2e)(_|$)/i.test(dbName)) {
      throw new Error(`只允许 *_test / *_e2e 库（实际 ${dbName}）`);
    }
    app = await createTestApp();
    db = app.get(DataSource);
    snapshot = app.get(AgentPolicySnapshotService);
    configService = app.get(SystemConfigService);
    adminToken = await loginAsAdmin(app);

    const existing = await q<{ key: string; value: string }>(
      `SELECT key, value FROM system_configs WHERE key = ANY($1::text[])`,
      [keys],
    );
    for (const row of existing) valuesBefore.set(row.key, row.value);

    const initial: Record<string, string> = {
      [AGENT_POLICY_KEYS.writeRequiresApproval]: "false",
      [AGENT_POLICY_KEYS.dangerousRequiresApproval]: "true",
      [AGENT_POLICY_KEYS.allowDangerous]: "true",
      [AGENT_POLICY_KEYS.executableSourceGate]: "true",
    };
    for (const key of keys) {
      const description = `L2 snapshot race ${runId}`;
      const had = valuesBefore.has(key);
      await q(
        `INSERT INTO system_configs (key, value, "valueType", description)
         VALUES ($1, $2, 'boolean', $3)
         ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, "updatedAt"=now()`,
        [key, initial[key], description],
      );
      if (!had) insertedKeys.push(key);
    }
    await snapshot.refresh();
    expect((await snapshotView()).source).toBe("db");
  });

  afterAll(async () => {
    try {
      if (db?.isInitialized) {
        for (const key of insertedKeys) {
          await q(`DELETE FROM system_configs WHERE key=$1`, [key]);
        }
        for (const [key, value] of valuesBefore) {
          await q(
            `UPDATE system_configs SET value=$2, "updatedAt"=now() WHERE key=$1`,
            [key, value],
          );
        }
      }
      await app?.close();
    } catch {
      // throwaway 库随后整体销毁，清理失败不覆盖用例结论。
    }
  });

  it("在途 load 期间真配置写触发失效：await 首轮 refresh 后看到最终 DB 值", async () => {
    const originalFindOne = configService.findOne.bind(configService);
    type Held = { key: string; row: any; resolve: (row: any) => void };
    const held: Held[] = [];
    let holding = true;
    const findOneSpy = jest
      .spyOn(configService, "findOne")
      .mockImplementation(async (key: string) => {
        if (!holding) return originalFindOne(key);
        const row = await originalFindOne(key); // 真 PG 读旧值 A
        return new Promise<any>((resolve) => held.push({ key, row, resolve }));
      });
    const refreshSpy = jest.spyOn(snapshot, "refresh");

    try {
      const beforeFp = String((await snapshotView()).fingerprint ?? "");
      expect(beforeFp).toMatch(/^[0-9a-f]{64}$/);

      // ① 启动首轮刷新并挂住 4 次真 DB 读（制造真实的在途窗口）。
      const first = snapshot.refresh();
      for (let i = 0; i < 100 && held.length < keys.length; i += 1) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(held.length).toBe(keys.length);
      expect(held.map((h) => h.key).sort()).toEqual([...keys].sort());

      // ② 真配置写（upsert 走 DB + invalidateCache + listener → refresh()）。
      await configService.upsert({
        key: AGENT_POLICY_KEYS.writeRequiresApproval,
        value: "true", // 与 A 相反
        valueType: "boolean",
        description: `L2 snapshot race ${runId}`,
      });
      expect(refreshSpy.mock.calls.length).toBeGreaterThanOrEqual(2);

      // ③ 放行首轮 load（读到的仍是旧值 A）。首轮收尾必须补刷读真 DB 的新值 B。
      holding = false;
      for (const h of held) h.resolve(h.row);
      await first;

      // ④ 副作用断言：真 DB 已是 B，快照与 HTTP 读面都已是 B。
      const row = await q<{ value: string }>(
        `SELECT value FROM system_configs WHERE key=$1`,
        [AGENT_POLICY_KEYS.writeRequiresApproval],
      );
      expect(row[0]?.value).toBe("true");
      const view = await snapshot.getSnapshot();
      expect(view.source).toBe("db");
      expect(view.policy.writeRequiresApproval).toBe(true);
      const afterFp = String((await snapshotView()).fingerprint ?? "");
      expect(afterFp).not.toBe(beforeFp);
      expect(refreshSpy.mock.calls.length).toBeGreaterThanOrEqual(3);
    } finally {
      holding = false;
      findOneSpy.mockRestore();
      refreshSpy.mockRestore();
    }
  });
});
