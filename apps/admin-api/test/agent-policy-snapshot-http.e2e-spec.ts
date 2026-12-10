/**
 * R293/R294 · GET /agent/policy/snapshot 的 HTTP 权限矩阵 + 写→失效→快照闭环 e2e
 * （AGENTS §4.4 第 3 级：真 AppModule + 真 PG/Redis + supertest，不退化成 mock）。
 *
 * 覆盖四条 HTTP 路径：
 *  ① 无 token        → 401（JwtAuthGuard 拦截）；
 *  ② 普通 USER       → 403（RolesGuard 拦截）；记录响应体 errorCode 口径；
 *  ③ ADMIN          → 200，响应体严格满足：
 *       - policy 恰含 writeRequiresApproval / dangerousRequiresApproval /
 *         allowDangerous 三个 boolean；
 *       - executableSourceGate 是 boolean；
 *       - source ∈ {"db","env"}；
 *       - refreshedAt 可被 Date.parse 解析（ISO）；
 *       - fingerprint 是 64 位小写十六进制 sha256；
 *       - keys 恰好 4 个且全部匹配 ^agent\.policy\.；
 *       - 不含密钥/原始 DB 值（无 "sk-"、无 password/secret 命名字段）；
 *       - fingerprint 与 computeApprovalPolicyFingerprint 按返回的
 *         policy + executableSourceGate 直算值一致（证明同源）。
 *  ④ ADMIN 经真写面 `PUT /config` 写 4 个 `agent.policy.*` 键 → 本地失效同步
 *     生效 → GET snapshot `source="db"`、policy 逐键等于写入值、fingerprint
 *     变化且与直算一致；finally 按写前快照恢复（原存在回写、原不存在删除），
 *     恢复后 source/fingerprint 回到写前值，且 4 键逐键 0 残留。
 *
 * 装配：复用 test/helpers/app.helper.ts 的 createTestApp() / loginAsAdmin()。
 * createTestApp 不调 setGlobalPrefix（前缀只在 main.ts），故 e2e 用裸路径
 * `/agent/policy/snapshot`，不带 `/api`。
 *
 * 隔离：本用例只在既有 test/e2e 库上跑（DB_DATABASE 必须含 test/e2e 字样，
 * 与 price-endpoint / workbench-session 同款保护）。为 403 断言创建的 USER
 * 在 afterAll 按 userId 精确硬删（先回收 refresh_tokens，再删 users），并复查
 * 0 残留。④ 会临时写 `system_configs` 的 4 个 policy 键并在 finally 恢复原状
 * （`config_history` 会保留这 8 次写/删的审计行，属预期，不在清理范围内）。
 *
 * 运行（本机实测通过）：
 *   DB_HOST=127.0.0.1 REDIS_HOST=127.0.0.1 DB_DATABASE=autoflow_test \
 *   ADMIN_TEST_PASS=<本机 admin 密码> \
 *   npm run test:e2e -- --runInBand --testPathPatterns agent-policy-snapshot-http
 * `ADMIN_TEST_PASS` 只在 e2e 进程环境传入，不写入仓库；CI 沿用
 * `loginAsAdmin` 的既有 admin/admin123 约定。
 */
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { DataSource } from "typeorm";

import { createTestApp, loginAsAdmin } from "./helpers/app.helper";
import { computeApprovalPolicyFingerprint } from "../src/modules/agent/runtime/agent-approvals.service";

jest.setTimeout(120_000);

describe("R293/R294 GET /agent/policy/snapshot HTTP 权限矩阵与写→快照闭环（真栈 e2e）", () => {
  let app: INestApplication;
  let db: DataSource;
  let adminToken: string;
  let userToken: string;
  let userId: number | null = null;

  const runId = randomUUID().replace(/-/g, "").slice(0, 12);
  const username = `e2e-policy-snap-${runId}`;
  const password = `Aa1!${runId}x`;

  const unwrap = <T>(body: any): T => (body?.data ?? body) as T;
  const url = "/agent/policy/snapshot";

  /**
   * R294 闭环用例写面目标值（4 个受治理开关，值一律字符串；parsePolicyBool
   * 只认 'true'/'false'）。写后快照须解析成：审批开 / 危险审批关 / 放行危险 / 源闸关。
   */
  const POLICY_WRITES = [
    { key: "agent.policy.writeRequiresApproval", value: "true" },
    { key: "agent.policy.dangerousRequiresApproval", value: "false" },
    { key: "agent.policy.allowDangerous", value: "true" },
    { key: "agent.policy.executableSourceGate", value: "false" },
  ] as const;

  type OriginalConfig =
    | { exists: false }
    | {
        exists: true;
        value: string;
        valueType: string;
        isSecret: boolean;
      };

  interface SnapshotView {
    policy: {
      writeRequiresApproval: boolean;
      dangerousRequiresApproval: boolean;
      allowDangerous: boolean;
    };
    executableSourceGate: boolean;
    source: "db" | "env";
    refreshedAt: string;
    fingerprint: string;
    keys: string[];
  }

  /** 读单个配置键：404 记为「不存在」；存在则保存 {value, valueType, isSecret} 原值。 */
  async function readConfigKey(key: string): Promise<OriginalConfig> {
    const res = await request(app.getHttpServer())
      .get(`/config/${key}`)
      .set("Authorization", `Bearer ${adminToken}`);
    if (res.status === 404) return { exists: false };
    expect(res.status).toBe(200);
    const row = unwrap<{
      value: string;
      valueType: string;
      isSecret: boolean;
    }>(res.body);
    return {
      exists: true,
      value: row.value,
      valueType: row.valueType,
      isSecret: row.isSecret === true,
    };
  }

  /** 读当前策略快照（HTTP 读面）。 */
  async function readSnapshot(): Promise<SnapshotView> {
    const res = await request(app.getHttpServer())
      .get(url)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    return unwrap<SnapshotView>(res.body);
  }

  /**
   * ≤3s 短轮询等快照失效替换：每 100ms 一次；禁止 sleep 30s 等定时自刷。
   * 返回最后一次读到的快照（超时也返回，由调用方断言匹配条件）。
   */
  async function pollSnapshotUntil(
    match: (s: SnapshotView) => boolean,
    timeoutMs = 3_000,
    intervalMs = 100,
  ): Promise<SnapshotView> {
    const t0 = Date.now();
    let last = await readSnapshot();
    while (!match(last)) {
      if (Date.now() - t0 >= timeoutMs) break;
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
      last = await readSnapshot();
    }
    return last;
  }

  /** config_history 行数（写 4 键会产生审计历史行，属预期，不要求清理）。 */
  async function countHistory(): Promise<number> {
    const rows = await db.query(
      "SELECT count(*)::int AS n FROM config_history",
    );
    return Number((rows[0] ?? rows?.rows?.[0])?.n ?? -1);
  }

  /** 递归扫描响应体字段名：不得出现 password / secret 命名字段。 */
  function assertNoSecretFieldNames(node: unknown, path = "body"): void {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach((item, i) =>
        assertNoSecretFieldNames(item, `${path}[${i}]`),
      );
      return;
    }
    for (const [key, value] of Object.entries(
      node as Record<string, unknown>,
    )) {
      expect(key).not.toMatch(/password|secret/i);
      assertNoSecretFieldNames(value, `${path}.${key}`);
    }
  }

  beforeAll(async () => {
    const dbName = process.env.DB_DATABASE ?? "";
    if (!/(^|_)(test|e2e)(_|$)/i.test(dbName)) {
      throw new Error(
        `policy snapshot http e2e 需要显式 test/e2e 库（收到 DB_DATABASE=${dbName || "<empty>"}）`,
      );
    }

    app = await createTestApp();
    db = app.get(DataSource);
    adminToken = await loginAsAdmin(app);
    expect(adminToken).toBeTruthy();

    // 真注册面建一个 role=user 账号 → 真登录拿 USER token，验证 ADMIN-only 闸。
    const created = await request(app.getHttpServer())
      .post("/users")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        username,
        email: `${username}@example.invalid`,
        password,
        role: "user",
      })
      .expect(201);
    userId = Number(unwrap<{ id: number }>(created.body).id) || null;
    expect(userId).toBeTruthy();

    const loggedIn = await request(app.getHttpServer())
      .post("/auth/login")
      .send({ username, password })
      .expect(201);
    userToken =
      loggedIn.body?.accessToken ?? loggedIn.body?.data?.accessToken ?? null;
    expect(userToken).toBeTruthy();
  });

  afterAll(async () => {
    try {
      if (db && userId !== null) {
        // 先回收 refresh_tokens（与 users.service.remove() 同口径），再硬删 users。
        await db.query('DELETE FROM refresh_tokens WHERE "userId" = $1', [
          userId,
        ]);
        await db.query("DELETE FROM users WHERE id = $1", [userId]);
        const left = await db.query(
          "SELECT count(*)::int AS n FROM users WHERE id = $1",
          [userId],
        );
        const refreshLeft = await db.query(
          'SELECT count(*)::int AS n FROM refresh_tokens WHERE "userId" = $1',
          [userId],
        );
        const userN = Number((left[0] ?? left.rows?.[0])?.n ?? -1);
        const refreshN = Number(
          (refreshLeft[0] ?? refreshLeft.rows?.[0])?.n ?? -1,
        );
        console.log(
          `[policy-snapshot-http] cleanup user=${userId} usersRemaining=${userN} refreshTokensRemaining=${refreshN}`,
        );
        expect(userN).toBe(0);
        expect(refreshN).toBe(0);
      }
    } finally {
      await app?.close();
    }
  });

  it("① 无 token → 401（JwtAuthGuard 未认证拦截）", async () => {
    const res = await request(app.getHttpServer()).get(url);
    console.log(`[policy-snapshot-http] 401 body=${JSON.stringify(res.body)}`);
    expect(res.status).toBe(401);
  });

  it("② 普通 USER → 403（RolesGuard 非 ADMIN 拦截）", async () => {
    const res = await request(app.getHttpServer())
      .get(url)
      .set("Authorization", `Bearer ${userToken}`);
    console.log(
      `[policy-snapshot-http] 403 body=${JSON.stringify(res.body)} errorCode=${res.body?.errorCode ?? "<无 errorCode 字段>"}`,
    );
    expect(res.status).toBe(403);
    // 记录 errorCode 口径：守卫抛的是裸 Nest ForbiddenException，响应体未必带
    // errorCode；这里只断言状态码，errorCode 有无按实际响应记录，不强求。
  });

  it("③ ADMIN → 200，响应体契约 + 指纹同源 + 无密钥泄漏", async () => {
    const res = await request(app.getHttpServer())
      .get(url)
      .set("Authorization", `Bearer ${adminToken}`);
    console.log(`[policy-snapshot-http] 200 body=${JSON.stringify(res.body)}`);
    expect(res.status).toBe(200);

    const body = unwrap<{
      policy: {
        writeRequiresApproval: boolean;
        dangerousRequiresApproval: boolean;
        allowDangerous: boolean;
      };
      executableSourceGate: boolean;
      source: "db" | "env";
      refreshedAt: string;
      fingerprint: string;
      keys: string[];
    }>(res.body);

    // policy 恰含三枚审批布尔开关，键集合不增不减。
    expect(body.policy).not.toBeNull();
    expect(typeof body.policy).toBe("object");
    expect(Object.keys(body.policy).sort()).toEqual([
      "allowDangerous",
      "dangerousRequiresApproval",
      "writeRequiresApproval",
    ]);
    expect(typeof body.policy.writeRequiresApproval).toBe("boolean");
    expect(typeof body.policy.dangerousRequiresApproval).toBe("boolean");
    expect(typeof body.policy.allowDangerous).toBe("boolean");

    expect(typeof body.executableSourceGate).toBe("boolean");

    expect(["db", "env"]).toContain(body.source);

    expect(Number.isFinite(Date.parse(body.refreshedAt))).toBe(true);

    expect(body.fingerprint).toMatch(/^[0-9a-f]{64}$/);

    expect(body.keys).toHaveLength(4);
    for (const key of body.keys) {
      expect(key).toMatch(/^agent\.policy\./);
    }

    // 无密钥/原始 DB 值泄漏：序列化串不出现 "sk-"，字段名不出现 password/secret。
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("sk-");
    assertNoSecretFieldNames(body);

    // 指纹同源：用返回的 policy + executableSourceGate 直算，必须与响应指纹一致。
    const recomputed = computeApprovalPolicyFingerprint({
      writeRequiresApproval: body.policy.writeRequiresApproval,
      dangerousRequiresApproval: body.policy.dangerousRequiresApproval,
      allowDangerous: body.policy.allowDangerous,
      executableSourceGate: body.executableSourceGate,
    });
    expect(recomputed).toBe(body.fingerprint);
  });

  it("④ 真写面 → 失效 → 快照 → 读面闭环：写后 db/指纹变化，恢复后回到写前", async () => {
    // ── 第 1 步：4 个键现状快照（404 记为「不存在」；存在则完整保存原值）──
    const originals: Record<string, OriginalConfig> = {};
    for (const { key } of POLICY_WRITES) {
      originals[key] = await readConfigKey(key);
    }

    // 写前快照（source / fingerprint / policy / gate），作为恢复比对基准。
    const before = await readSnapshot();
    const historyBefore = await countHistory();

    let after: SnapshotView;
    let restored: SnapshotView;
    const restoreNotes: string[] = [];

    try {
      // ── 第 2 步：真写面 PUT /config（key 在 body 里；不设 isSecret=true，
      // 否则读面掩码成 '***' 无法回填原值）。原行保留原 valueType；新行留 DTO 默认。──
      for (const write of POLICY_WRITES) {
        const orig = originals[write.key];
        const body: { key: string; value: string; valueType?: string } = {
          key: write.key,
          value: write.value,
        };
        if (orig.exists) body.valueType = orig.valueType;
        const res = await request(app.getHttpServer())
          .put("/config")
          .set("Authorization", `Bearer ${adminToken}`)
          .send(body);
        expect(res.status).toBe(200);
      }

      // ── 第 3 步：≤3s 短轮询等本地写触发失效监听后快照整体替换（禁等 30s 自刷）──
      after = await pollSnapshotUntil((s) => s.source === "db");
      expect(after.source).toBe("db");
      expect(after.policy.writeRequiresApproval).toBe(true);
      expect(after.policy.dangerousRequiresApproval).toBe(false);
      expect(after.policy.allowDangerous).toBe(true);
      expect(after.executableSourceGate).toBe(false);
      expect(after.fingerprint).not.toBe(before.fingerprint);

      // 指纹同源：用写后 policy + executableSourceGate 直算，必须与响应指纹一致。
      const expectedFp = computeApprovalPolicyFingerprint({
        writeRequiresApproval: after.policy.writeRequiresApproval,
        dangerousRequiresApproval: after.policy.dangerousRequiresApproval,
        allowDangerous: after.policy.allowDangerous,
        executableSourceGate: after.executableSourceGate,
      });
      expect(after.fingerprint).toBe(expectedFp);
    } finally {
      // ── 第 4 步：按第 1 步快照恢复（断言失败也必须清理）──
      for (const write of POLICY_WRITES) {
        const orig = originals[write.key];

        // 原来不存在的键 → DELETE /config/<key>。
        if (!orig.exists) {
          const del = await request(app.getHttpServer())
            .delete(`/config/${write.key}`)
            .set("Authorization", `Bearer ${adminToken}`);
          // 原本不存在 → 删除后应为 404；竞态下 200 也接受（仍断言无残留于第 5 步）。
          expect([200, 404]).toContain(del.status);
          continue;
        }

        // 原行存在：isSecret=true 时读面值是掩码 '***'，不能拿掩码回写；
        // 改为从 DB 直读原值；DB 直读失败则跳过该键并在报告说明。
        let rawValue = orig.value;
        if (orig.isSecret) {
          const rows = await db.query(
            "SELECT value FROM system_configs WHERE key = $1",
            [write.key],
          );
          const raw = rows?.[0] ?? rows?.rows?.[0];
          if (raw && typeof raw.value === "string") {
            rawValue = raw.value;
          } else {
            restoreNotes.push(
              `${write.key}: isSecret=true 且 DB 直读失败，跳过回写（保留库中现值）`,
            );
            continue;
          }
        }

        const res = await request(app.getHttpServer())
          .put("/config")
          .set("Authorization", `Bearer ${adminToken}`)
          .send({
            key: write.key,
            value: rawValue,
            valueType: orig.valueType,
          });
        expect(res.status).toBe(200);
      }

      // 恢复后短轮询：source 与 fingerprint 都必须回到写前值（清理彻底的核心证据）。
      restored = await pollSnapshotUntil(
        (s) =>
          s.source === before.source && s.fingerprint === before.fingerprint,
      );
      expect(restored.source).toBe(before.source);
      expect(restored.fingerprint).toBe(before.fingerprint);
    }

    // ── 第 5 步：4 键与第 1 步快照逐键比对（0 残留）──
    for (const write of POLICY_WRITES) {
      const orig = originals[write.key];
      const now = await readConfigKey(write.key);
      if (!orig.exists) {
        expect(now.exists).toBe(false);
      } else {
        expect(now.exists).toBe(true);
        if (now.exists) {
          expect(now.valueType).toBe(orig.valueType);
          expect(now.isSecret).toBe(orig.isSecret);
          // 非密钥键值必须逐字回到原值；密钥键值读面为掩码，不比值（已在第 4 步直读回填）。
          if (!orig.isSecret) expect(now.value).toBe(orig.value);
        }
      }
    }

    const historyAfter = await countHistory();

    // 三组「写前 / 写后 / 恢复后」证据原文打到日志（带统一前缀）。
    const snapshotLog = (s: SnapshotView) =>
      JSON.stringify({
        source: s.source,
        fingerprint: s.fingerprint,
        policy: s.policy,
        executableSourceGate: s.executableSourceGate,
      });
    console.log(`[policy-http-closed-loop] before:  ${snapshotLog(before)}`);
    console.log(`[policy-http-closed-loop] after:   ${snapshotLog(after)}`);
    console.log(`[policy-http-closed-loop] restored: ${snapshotLog(restored)}`);
    console.log(
      `[policy-http-closed-loop] config_history before=${historyBefore} after=${historyAfter} added=${historyAfter - historyBefore}`,
    );
    if (restoreNotes.length) {
      console.log(
        `[policy-http-closed-loop] notes: ${restoreNotes.join("; ")}`,
      );
    }
  });
});
