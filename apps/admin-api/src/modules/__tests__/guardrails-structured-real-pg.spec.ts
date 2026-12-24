/**
 * Wave 10 (R47) W10-1 结构化护栏真 PG 进程内业务断言（验收级别：第 3 级 真实 PG + 生产 Service 直装）。
 *
 * 专属库 `autoflow_r47_pg`（127.0.0.1:5432，全量迁移已应用）；严禁触碰
 * autoflow / autoflow_test / autoflow_r45* 等库。
 *
 * 直接实例化真 `GuardrailsService` + 真 TypeORM `Repository<GuardrailPolicy/Hit>`
 * + 真 DataSource；通过真实表行计数与 JSONB 回查断言策略落库与评估副作用。
 *
 * 运行（显式开 PG 门控）：
 *   cd apps/admin-api && DB_HOST=127.0.0.1 DB_DATABASE=autoflow_r47_pg \
 *     npm test -- src/modules/__tests__/guardrails-structured-real-pg.spec.ts --runInBand
 * 不带 DB_HOST 时整组 skip，不污染常规单测。
 */
import "reflect-metadata";
import { config } from "dotenv";
import { parse as parseEnv } from "dotenv";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

config({ path: "/Users/zou/project/AutoCodeFlow/.env" });
// 单测 setupFiles 预置了占位 DB_PASSWORD，真 PG 模式从根 .env 读取本机密码。
if (process.env.DB_HOST) {
  const rootEnv = parseEnv(
    readFileSync("/Users/zou/project/AutoCodeFlow/.env", "utf8"),
  );
  if (rootEnv.DB_PASSWORD) process.env.DB_PASSWORD = rootEnv.DB_PASSWORD;
}

jest.setTimeout(120_000);

import { DataSource, type Repository } from "typeorm";

import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { User, UserRole } from "../users/entities/user.entity";
import { GuardrailPolicy } from "../guardrails/entities/guardrail-policy.entity";
import { GuardrailHit } from "../guardrails/entities/guardrail-hit.entity";
import { GuardrailsService } from "../guardrails/guardrails.service";
import { DEFAULT_REDACTION } from "../guardrails/constants";

const suffix = randomUUID().replace(/-/g, "").slice(0, 10);
const uid = (tag: string) => `r47-${tag}-${suffix}`;

const describeWithPg =
  process.env.DB_HOST === "127.0.0.1" ? describe : describe.skip;

describeWithPg("W10-1 结构化护栏真 PG 进程内业务断言", () => {
  let dataSource: DataSource;
  let admin: AuthUser;
  let redactPolicyId: string;
  let blockPolicyId: string;

  const sql = (query: string, params?: unknown[]) =>
    dataSource.query(query, params ?? []);

  const count = async (table: string, where: string, params: unknown[]) => {
    const rows = await sql(
      `SELECT count(*)::int AS n FROM "${table}" WHERE ${where}`,
      params,
    );
    return Number(rows[0].n);
  };

  const repo = <T>(entity: new () => T): Repository<T> =>
    dataSource.getRepository(entity);

  beforeAll(async () => {
    // 防误连生产库：仅允许专属库 autoflow_r47*。
    const database = process.env.DB_DATABASE;
    if (!database || !database.startsWith("autoflow_r47")) {
      throw new Error(
        `refuse to run real-PG suite against database=${String(database)}`,
      );
    }

    dataSource = new DataSource({
      type: "postgres",
      host: process.env.DB_HOST ?? "127.0.0.1",
      port: Number(process.env.DB_PORT ?? 5432),
      username: process.env.DB_USERNAME ?? "autoflow",
      password: process.env.DB_PASSWORD ?? "",
      database,
      entities: [User, GuardrailPolicy, GuardrailHit],
      synchronize: false,
      logging: false,
    });
    await dataSource.initialize();

    const rows = await sql(
      `INSERT INTO users (username, email, password, role, "isActive")
       VALUES ($1, $2, 'x', $3::user_role_enum, true) RETURNING id`,
      [uid("admin"), `${uid("admin")}@example.com`, UserRole.ADMIN],
    );
    const id = Number(rows[0].id);
    admin = {
      id,
      username: uid("admin"),
      email: `${uid("admin")}@example.com`,
      role: UserRole.ADMIN,
      isActive: true,
    };
  });

  afterAll(async () => {
    if (!dataSource?.isInitialized) return;
    await sql(`DELETE FROM "guardrail_policies" WHERE "createdByUserId" = $1`, [
      String(admin.id),
    ]);
    await sql(`DELETE FROM "users" WHERE id = $1`, [admin.id]);
    await dataSource.destroy();
  });

  it("创建 redact 策略落 guardrail_policies，env / headers 结构化评估全量脱敏敏感键且保留非敏感值", async () => {
    const service = new GuardrailsService(
      repo(GuardrailPolicy),
      repo(GuardrailHit),
    );

    const redact = await service.createPolicy(admin, {
      name: uid("redact-secret"),
      description: "W10-1 真 PG redact 策略",
      direction: "both",
      action: "redact",
      priority: 90,
      rules: [{ type: "secret" }],
    });
    redactPolicyId = redact.id;

    // 真实落库断言：策略行及其 jsonb 规则
    expect(
      await count(
        "guardrail_policies",
        `id = $1 AND action = 'redact' AND enabled = true AND rules->0->>'type' = 'secret'`,
        [redact.id],
      ),
    ).toBe(1);

    const envResult = await service.evaluateStructured("env", {
      API_KEY: "sk-live-abc",
      DB_URL: "postgres://u:pass@host/db",
      NOTE: "磁盘 82%",
    });

    expect(envResult.redacted).toEqual({
      API_KEY: DEFAULT_REDACTION,
      DB_URL: "postgres://u:[REDACTED]@host/db",
      NOTE: "磁盘 82%",
    });
    expect(envResult.redactedKeys).toEqual(
      expect.arrayContaining(["API_KEY", "DB_URL"]),
    );
    // 敏感键原文不进 hits.excerpt
    for (const hit of envResult.hits) {
      expect(hit.excerpt).not.toContain("sk-live-abc");
      expect(hit.excerpt).not.toContain("pass");
    }
    expect(await count("guardrail_hits", `true`, [])).toBe(0);

    const headersResult = await service.evaluateStructured("headers", {
      Authorization: "Bearer xyz",
      "Content-Type": "application/json",
    });
    expect(headersResult.redacted).toEqual({
      Authorization: DEFAULT_REDACTION,
      "Content-Type": "application/json",
    });
    expect(headersResult.redactedKeys).toEqual(
      expect.arrayContaining(["Authorization"]),
    );
  });

  it("block 策略命中时 blocked=true，且敏感值仍全量脱敏、原文不泄漏", async () => {
    const service = new GuardrailsService(
      repo(GuardrailPolicy),
      repo(GuardrailHit),
    );

    const block = await service.createPolicy(admin, {
      name: uid("block-secret"),
      description: "W10-1 真 PG block 策略",
      direction: "output",
      action: "block",
      priority: 100,
      rules: [{ type: "secret" }],
    });
    blockPolicyId = block.id;

    expect(
      await count(
        "guardrail_policies",
        `id = $1 AND action = 'block' AND enabled = true`,
        [block.id],
      ),
    ).toBe(1);

    const result = await service.evaluateStructured(
      "headers",
      { Authorization: "Bearer sk-block-me", "X-Trace": "sk-abc12345" },
      "output",
    );

    expect(result.action).toBe("block");
    expect(result.blocked).toBe(true);
    expect(result.redacted).toEqual({
      Authorization: DEFAULT_REDACTION,
      "X-Trace": "sk-abc12345",
    });
    expect(result.redactedKeys).toEqual(
      expect.arrayContaining(["Authorization"]),
    );
    expect(result.hits.map((h) => h.ruleLabel)).toEqual(
      expect.arrayContaining(["secret:sk", "secret:bearer"]),
    );
    for (const hit of result.hits) {
      expect(hit.excerpt).not.toContain("sk-block-me");
    }
    expect(await count("guardrail_hits", `"policyId" = $1`, [block.id])).toBe(
      0,
    );

    // 清理本组创建的策略行（FK 无需处理，hits 未落库）
    await sql(`DELETE FROM "guardrail_policies" WHERE id = ANY($1::uuid[])`, [
      [redactPolicyId, blockPolicyId],
    ]);
    expect(
      await count("guardrail_policies", `id = ANY($1::uuid[])`, [
        [redactPolicyId, blockPolicyId],
      ]),
    ).toBe(0);
  });
});
