/**
 * W17-10 · W16-1 数据保留 / 法律保留 —— 真实 PG 进程内业务断言（AGENTS §4.4 第 3 级）。
 *
 * 真 PG（autoflow_w17_verify，286 条迁移已跑）+ 真 TypeORM Repository + 真 Nest DI 的
 * DataRetentionService + 真 AuditService。逐条断言**数据库副作用**，不只看返回值。
 *
 * 覆盖：retention_policies / legal_holds 两表真实落库；data_class 与 user 两类法律保留；
 * 受保全行 0 删除；非保全过期行按 cut-off 删除；skippedByHold 计数；snapshot 审计行。
 *
 * 本文件同时把真 PG 才暴露的缺陷写成断言（失败即产品缺陷，记录在交接单 risks，不改产品代码）。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource } from "typeorm";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";

import { DataRetentionService } from "../data-retention.service";
import { RetentionPolicy } from "../entities/retention-policy.entity";
import { LegalHold } from "../entities/legal-hold.entity";
import { AuditLog } from "../../audit/entities/audit-log.entity";
import { AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";

function readEnvFile(rel: string): Record<string, string> {
  try {
    const file = path.resolve(__dirname, rel);
    return fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
  } catch {
    return {};
  }
}

const ADMIN_API_ENV = readEnvFile("../../../../.env");
const ROOT_ENV = readEnvFile("../../../../../../.env");

function dbPassword(): string {
  const fromProcess = process.env.DB_PASSWORD;
  if (fromProcess && fromProcess !== "test-db-password") return fromProcess;
  return ADMIN_API_ENV.DB_PASSWORD ?? ROOT_ENV.DB_PASSWORD ?? fromProcess ?? "";
}

function dbHost(): string {
  const raw = process.env.DB_HOST ?? ADMIN_API_ENV.DB_HOST ?? ROOT_ENV.DB_HOST;
  if (!raw || raw === "postgres" || raw === "localhost") return "127.0.0.1";
  return raw;
}

const DB = {
  host: dbHost(),
  port: Number(process.env.DB_PORT ?? ADMIN_API_ENV.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? ADMIN_API_ENV.DB_USERNAME ?? "autoflow",
  password: dbPassword(),
  database: process.env.DB_DATABASE ?? "autoflow_w17_verify",
};

const HAS_DB = Boolean(
  process.env.DB_HOST ?? ADMIN_API_ENV.DB_HOST ?? ROOT_ENV.DB_HOST,
);
const describeWithPg = HAS_DB ? describe : describe.skip;

jest.setTimeout(120_000);

const RUN = randomUUID().replace(/-/g, "").slice(0, 10);
const ADMIN: AuthUser = {
  id: 94101,
  username: `dr_admin_${RUN}`,
  email: `dr_admin_${RUN}@w17.local`,
  role: UserRole.ADMIN,
  isActive: true,
};

let moduleRef: TestingModule;
let ds: DataSource;
let svc: DataRetentionService;

async function countAudit(action: string): Promise<number> {
  const rows = await ds.query(
    `SELECT count(*)::int AS n FROM "audit_logs" WHERE "action" = $1`,
    [action],
  );
  return Number(rows[0]?.n ?? 0);
}

/** audit_logs 是 append-only 触发器：清理本 spec 的旧行必须走合法 bypass GUC。 */
async function cleanupW17AuditRows(): Promise<void> {
  const qr = ds.createQueryRunner();
  await qr.connect();
  try {
    await qr.startTransaction();
    await qr.query(`SET LOCAL app.bypass_audit_guard = 'on'`);
    await qr.query(
      `DELETE FROM "audit_logs" WHERE "action" LIKE 'w17.dr.%' OR ("action" = 'data_retention.sweep' AND "resourceId" = 'retention-sweep')`,
    );
    await qr.commitTransaction();
  } catch (err) {
    await qr.rollbackTransaction().catch(() => undefined);
    throw err;
  } finally {
    await qr.release();
  }
}

beforeAll(async () => {
  if (!HAS_DB) return;
  moduleRef = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: "postgres",
        host: DB.host,
        port: DB.port,
        username: DB.username,
        password: DB.password,
        database: DB.database,
        entities: [RetentionPolicy, LegalHold, AuditLog],
        synchronize: false,
        retryAttempts: 1,
      }),
      TypeOrmModule.forFeature([RetentionPolicy, LegalHold, AuditLog]),
    ],
    providers: [DataRetentionService, AuditService],
  }).compile();
  ds = moduleRef.get(DataSource);
  svc = moduleRef.get(DataRetentionService);

  await cleanupW17AuditRows();
  await ds.query(`DELETE FROM "retention_policies"`);
  await ds.query(`DELETE FROM "legal_holds"`);
  await ds.query(`DELETE FROM "llm_gateway_call_logs"`);
  await ds.query(`DELETE FROM "execution_log_lines"`);
  await ds.query(`DELETE FROM "task_executions"`);
});

afterAll(async () => {
  if (!HAS_DB) return;
  await cleanupW17AuditRows().catch(() => undefined);
  await ds?.destroy().catch(() => undefined);
});

describeWithPg("W17-10 真 PG：data-retention 数据保留 / 法律保留", () => {
  it("data_class 法律保留（audit_logs）：整类过期候选 skippedByHold=3、0 删除，sweep 审计行落库", async () => {
    await svc.upsertPolicy(ADMIN, "audit_logs", {
      retentionDays: 30,
      enabled: true,
    });
    const policy = await ds.query(
      `SELECT "dataClass", "retentionDays", "enabled" FROM "retention_policies" WHERE "dataClass" = 'audit_logs'`,
    );
    expect(policy[0]).toMatchObject({
      dataClass: "audit_logs",
      retentionDays: 30,
      enabled: true,
    });

    for (let i = 0; i < 3; i += 1) {
      await ds.query(
        `INSERT INTO "audit_logs" ("userId","username","action","resource","resourceId","detail","createdAt")
         VALUES (94102, 'w17-dr', 'w17.dr.protected', 'w17', 'p', '{}'::jsonb, now() - interval '90 days')`,
      );
    }
    await ds.query(
      `INSERT INTO "audit_logs" ("userId","username","action","resource","resourceId","detail","createdAt")
       VALUES (94102, 'w17-dr', 'w17.dr.fresh', 'w17', 'n', '{}'::jsonb, now())`,
    );

    const hold = await svc.createHold(ADMIN, {
      subjectType: "data_class",
      subjectId: "audit_logs",
      reason: `w17 data class hold ${RUN}`,
    });
    const holdRows = await ds.query(
      `SELECT "subjectType", "subjectId", "status" FROM "legal_holds" WHERE "id" = $1`,
      [hold.id],
    );
    expect(holdRows[0]).toMatchObject({
      subjectType: "data_class",
      subjectId: "audit_logs",
      status: "active",
    });

    const before = await countAudit("data_retention.sweep");
    const res = await svc.sweep(ADMIN);
    const cls = res.results.find((r) => r.dataClass === "audit_logs");
    expect(cls?.deleted).toBe(0);
    expect(cls?.skippedByHold).toBe(3);
    expect(res.totalDeleted).toBe(0);
    expect(res.totalSkippedByHold).toBe(3);

    const held = await ds.query(
      `SELECT count(*)::int AS n FROM "audit_logs" WHERE "action" = 'w17.dr.protected'`,
    );
    expect(Number(held[0].n)).toBe(3);

    expect(await countAudit("data_retention.sweep")).toBe(before + 1);
    const audit = await ds.query(
      `SELECT "resource", "resourceId", "detail" FROM "audit_logs" WHERE "action" = 'data_retention.sweep' ORDER BY "id" DESC LIMIT 1`,
    );
    expect(audit[0].resource).toBe("data_retention");
    expect(audit[0].resourceId).toBe("retention-sweep");
    expect(
      (audit[0].detail.classes as Array<Record<string, unknown>>).find(
        (c) => c.dataClass === "audit_logs",
      ),
    ).toMatchObject({ deleted: 0, skippedByHold: 3 });
  });

  it("解除 data_class hold 后：非保全过期 audit_logs 行应按 cut-off 被删（真 PG 被 append-only 触发器阻断）", async () => {
    const holdRows = await ds.query(
      `SELECT "id" FROM "legal_holds" WHERE "subjectType" = 'data_class' AND "subjectId" = 'audit_logs' AND "status" = 'active'`,
    );
    expect(holdRows.length).toBeGreaterThan(0);
    await svc.releaseHold(ADMIN, holdRows[0].id);

    const before = await ds.query(
      `SELECT count(*)::int AS n FROM "audit_logs" WHERE "action" = 'w17.dr.protected'`,
    );
    expect(Number(before[0].n)).toBe(3);

    try {
      const res = await svc.sweep(ADMIN);
      const cls = res.results.find((r) => r.dataClass === "audit_logs");
      expect(cls?.deleted).toBe(3);
      expect(cls?.skippedByHold).toBe(0);

      const after = await ds.query(
        `SELECT count(*)::int AS n FROM "audit_logs" WHERE "action" = 'w17.dr.protected'`,
      );
      expect(Number(after[0].n)).toBe(0);
    } finally {
      // 清掉 hold，避免污染后续用例的 skippedByHold 计数。
      await ds.query(`DELETE FROM "legal_holds" WHERE "id" = $1`, [
        holdRows[0].id,
      ]);
    }
  });

  it("user 法律保留：dryRun 的 skippedByHold 计数正确（2 保全 + 2 可删 + 1 未到期）", async () => {
    const HELD_UID = 94201;
    const FREE_UID = 94202;
    await cleanupW17AuditRows();
    const hold = await svc.createHold(ADMIN, {
      subjectType: "user",
      subjectId: String(HELD_UID),
      reason: `w17 user hold ${RUN}`,
    });
    for (let i = 0; i < 2; i += 1) {
      await ds.query(
        `INSERT INTO "audit_logs" ("userId","username","action","resource","resourceId","detail","createdAt")
         VALUES ($1, 'w17-dr', 'w17.dr.held', 'w17', 'h', '{}'::jsonb, now() - interval '90 days')`,
        [HELD_UID],
      );
      await ds.query(
        `INSERT INTO "audit_logs" ("userId","username","action","resource","resourceId","detail","createdAt")
         VALUES ($1, 'w17-dr', 'w17.dr.free', 'w17', 'f', '{}'::jsonb, now() - interval '90 days')`,
        [FREE_UID],
      );
    }
    await ds.query(
      `INSERT INTO "audit_logs" ("userId","username","action","resource","resourceId","detail","createdAt")
       VALUES ($1, 'w17-dr', 'w17.dr.fresh2', 'w17', 'n', '{}'::jsonb, now())`,
      [FREE_UID],
    );

    try {
      const dry = await svc.sweep(ADMIN, { dryRun: true });
      const cls = dry.results.find((r) => r.dataClass === "audit_logs");
      expect(cls?.skippedByHold).toBe(2);
      expect(cls?.deleted).toBe(2);
      const held = await ds.query(
        `SELECT count(*)::int AS n FROM "audit_logs" WHERE "action" = 'w17.dr.held'`,
      );
      expect(Number(held[0].n)).toBe(2);
    } finally {
      await ds.query(`DELETE FROM "legal_holds" WHERE "id" = $1`, [hold.id]);
      await ds.query(
        `UPDATE "retention_policies" SET "enabled" = false WHERE "dataClass" = 'audit_logs'`,
      );
    }
  });

  it("llm_gateway_call_logs 类策略：候选 SQL 只引用 $1/$2，服务却固定传 5 个参数 → bind message 5 vs 2", async () => {
    await svc.upsertPolicy(ADMIN, "llm_gateway_call_logs", {
      retentionDays: 30,
      enabled: true,
    });
    await ds.query(
      `INSERT INTO "llm_gateway_call_logs" ("apiKeyId","modelRequested","status","promptTokens","completionTokens","createdAt")
       VALUES (777, 'w17-retention', 'ok', 10, 5, now() - interval '90 days')`,
    );
    try {
      const res = await svc.sweep(ADMIN);
      const cls = res.results.find(
        (r) => r.dataClass === "llm_gateway_call_logs",
      );
      expect(cls?.deleted).toBe(1);
    } finally {
      await ds.query(
        `DELETE FROM "retention_policies" WHERE "dataClass" = 'llm_gateway_call_logs'`,
      );
    }
  });

  it("task_executions 类策略：uuid 列对 text[] 的 ANY 比较应可执行（真 PG 报 operator does not exist）", async () => {
    await svc.upsertPolicy(ADMIN, "task_executions", {
      retentionDays: 30,
      enabled: true,
    });
    const taskId = randomUUID();
    await ds.query(
      `INSERT INTO "tasks" ("id","name","triggerType") VALUES ($1, 'w17 dr task', 'manual')`,
      [taskId],
    );
    const execId = randomUUID();
    await ds.query(
      `INSERT INTO "task_executions" ("id","taskId","taskName","createdAt") VALUES ($1, $2, 'w17 old task', now() - interval '90 days')`,
      [execId, taskId],
    );
    try {
      const res = await svc.sweep(ADMIN);
      const cls = res.results.find((r) => r.dataClass === "task_executions");
      expect(cls?.deleted).toBe(1);
    } finally {
      await ds.query(
        `DELETE FROM "retention_policies" WHERE "dataClass" = 'task_executions'`,
      );
      await ds.query(`DELETE FROM "task_executions" WHERE "id" = $1`, [execId]);
      await ds.query(`DELETE FROM "tasks" WHERE "id" = $1`, [taskId]);
    }
  });

  it("execution_log_lines 类策略：uuid=character varying 的关联比较应可执行（真 PG 报 operator does not exist）", async () => {
    await svc.upsertPolicy(ADMIN, "execution_log_lines", {
      // 分区表只有 2026-12-24 起的日分区：用 25 小时前（昨日分区）的行才落得进去。
      retentionDays: 1,
      enabled: true,
    });
    const executionId = `w17-exec-${RUN}`;
    // 分区窗口由迁移执行时刻的「昨天 ~ +7 天」预建；跨 UTC 午夜跑分片时，
    // 固定 `now() - 25 hours` 可能落在最早分区之前（no partition found）。
    // 直接从 PG 读最早分区下界 +1 分钟：既保证命中分区，又必然早于 1 天保留阈值。
    const parts = await ds.query<{ bound: string }[]>(
      `SELECT pg_get_expr(c.relpartbound, c.oid) AS bound
       FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
       WHERE i.inhparent = 'execution_log_lines'::regclass
       ORDER BY c.relname ASC LIMIT 1`,
    );
    const lower = /FROM \('([^']+)'\)/.exec(parts[0]?.bound ?? "")?.[1];
    // execution_log_lines 应存在预建日分区（否则上方 SELECT 已报错）
    expect(lower).toBeTruthy();
    const inserted = await ds.query(
      `INSERT INTO "execution_log_lines" ("executionId","lineNumber","content","createdAt")
       VALUES ($1, 1, 'w17 line', ($2::timestamp + interval '1 minute')) RETURNING "id"`,
      [executionId, lower],
    );
    const lineId = inserted[0].id;
    try {
      const res = await svc.sweep(ADMIN);
      const cls = res.results.find(
        (r) => r.dataClass === "execution_log_lines",
      );
      expect(cls?.deleted).toBe(1);
    } finally {
      await ds.query(
        `DELETE FROM "retention_policies" WHERE "dataClass" = 'execution_log_lines'`,
      );
      await ds.query(`DELETE FROM "execution_log_lines" WHERE "id" = $1`, [
        lineId,
      ]);
    }
  });
});
