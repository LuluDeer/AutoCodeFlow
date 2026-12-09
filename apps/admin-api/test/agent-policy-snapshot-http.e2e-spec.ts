/**
 * R293 · GET /agent/policy/snapshot 的 HTTP 权限矩阵 e2e（AGENTS §4.4 第 3 级：
 * 真 AppModule + 真 PG/Redis + supertest，不退化成 mock）。
 *
 * 覆盖三条 HTTP 路径：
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
 *
 * 装配：复用 test/helpers/app.helper.ts 的 createTestApp() / loginAsAdmin()。
 * createTestApp 不调 setGlobalPrefix（前缀只在 main.ts），故 e2e 用裸路径
 * `/agent/policy/snapshot`，不带 `/api`。
 *
 * 隔离：本用例只在既有 test/e2e 库上跑（DB_DATABASE 必须含 test/e2e 字样，
 * 与 price-endpoint / workbench-session 同款保护）。为 403 断言创建的 USER
 * 在 afterAll 按 userId 精确硬删（先回收 refresh_tokens，再删 users），并复查
 * 0 残留；不建独立 schema（本用例不写 system_configs，只建一个临时用户）。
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

describe("R293 GET /agent/policy/snapshot HTTP 权限矩阵（真栈 e2e）", () => {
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
});
