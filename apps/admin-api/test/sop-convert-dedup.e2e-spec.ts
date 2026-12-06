/**
 * SOP-CONVERT-DEDUP · 真 PG 进程内集成（验收级别：第 3 级「真实进程内集成」）。
 *
 * 前轮 `fix-convert-dedup` 的进程内 per-key 锁 + 结果缓存只能挡住**单副本**内的
 * 重复 convert；多 pod / 进程重启后缓存丢失，同一会话再次 convert 仍会走
 * `slugExists → base-2 → draft` 落第二份草稿。本 spec 用真 PG + 真 TypeORM
 * Repository + 真 SopService/ConvertToSopService 在独立 schema 里实测：
 *
 *  1. 两个**独立服务实例**（各自空的内存缓存，模拟两个 pod）并发 convert 同一
 *     sessionId ⇒ 两次都返回同一份草稿，库里只有一行 convertKey 对应的 SOP，
 *     slug 是 base 而非 base-2；
 *  2. 反证：拆掉部分唯一索引后，同一 convertKey 两行都能落库；重建索引后第三行
 *     必撞 23505 ⇒ 证明「只有一行」是 DB 索引的事实，不是内存缓存的巧合。
 *
 * 夹具不碰 public：自建 sops 同构表（含 convertKey）并回放生产同名唯一索引，
 * DataSource 的 search_path 指向本 schema；afterAll 一把 DROP SCHEMA CASCADE。
 *
 * Run via:
 *   cd apps/admin-api && NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=4096" \
 *     npx jest --runInBand --config ./test/jest-e2e.json test/sop-convert-dedup.e2e-spec.ts
 */
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";

import { AddSopConvertDedupKey1790000000207 } from "../src/migrations/1790000000207-AddSopConvertDedupKey";
import { Sop } from "../src/modules/sop/entities/sop.entity";
import { SopService } from "../src/modules/sop/sop.service";
import { AgentSessionService } from "../src/modules/agent/runtime/agent-session.service";
import { AgentApprovalsService } from "../src/modules/agent/runtime/agent-approvals.service";
import { AuditService } from "../src/modules/audit/audit.service";
import {
  ConvertToSopService,
  buildSopConvertKey,
} from "../src/modules/workbench/convert-to-sop.service";
import { rebuildCardFromInput } from "../src/modules/workbench/preview-validator";
import { pickDbEnv, pickHost } from "./batch-write-real-pg.helpers";

jest.setTimeout(180_000);

type Settled<T> = { ok: true; value: T } | { ok: false; reason: unknown };

function settle<T>(p: Promise<T>): Promise<Settled<T>> {
  return p.then(
    (value) => ({ ok: true as const, value }),
    (reason) => ({ ok: false as const, reason }),
  );
}

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `sopdedup_${RUN}`;
const INDEX = "uq_sops_convertKey";
const DB = {
  host: pickHost(),
  port: Number(pickDbEnv("DB_PORT") ?? 5432),
  username: pickDbEnv("DB_USERNAME") ?? "autoflow",
  password: pickDbEnv("DB_PASSWORD") ?? "",
  database: "autoflow_test",
};

const GOAL = "Weekly status report";
const CARD_HASH = rebuildCardFromInput({
  goal: GOAL,
  cadence: "weekly",
}).cardHash;
const SOURCE_SLUG = `workbench-${CARD_HASH.slice(0, 8)}`;
const BASE_SLUG = "weekly-status-report";
const SESSION_ID = randomUUID();
const REVIEW_ID = randomUUID();

let admin: DataSource;
let db: DataSource;
let sops: SopService;
let sourceSopId: string;
/** 每个 pod 一份独立 moduleRef（缓存自然独立），但共享真 Repository/DB。 */
function makeModuleRef(): { get(token: unknown): unknown } {
  const sessions = {
    findById: async () => ({
      id: SESSION_ID,
      kind: "sop_authoring",
      status: "pending",
      createdBy: "user:42",
      contextJson: {
        goal: GOAL,
        sopId: sourceSopId,
        cardHash: CARD_HASH,
      },
    }),
    list: async () => ({
      items: [{ id: REVIEW_ID, contextJson: { sopId: sourceSopId } }],
      total: 1,
    }),
    listSteps: async () => [
      { seq: 1, role: "assistant", content: "汇总项目状态并列出阻塞项" },
    ],
  };
  const approvals = {
    listForSession: async () => [
      { toolName: "sop_publish", status: "consumed", scope: "once" },
    ],
  };
  const audit = { log: async () => undefined };
  return {
    get: (token: unknown) => {
      // constant-time-exempt: Nest DI token 判别（mock moduleRef.get），非凭据比较
      if (token === AgentSessionService) return sessions;
      // constant-time-exempt: Nest DI token 判别（mock moduleRef.get），非凭据比较
      if (token === AgentApprovalsService) return approvals;
      // constant-time-exempt: Nest DI token 判别（mock moduleRef.get），非凭据比较
      if (token === AuditService) return audit;
      return null;
    },
  };
}

function convertInput() {
  return {
    sessionId: SESSION_ID,
    user: { id: 42, username: "alice", role: "user" },
    cadence: "weekly" as const,
  };
}

describe("SOP convert dedup · real PG (convertKey partial unique index)", () => {
  beforeAll(async () => {
    if (!/_test$/.test(DB.database)) {
      throw new Error(`本 spec 只允许连 *_test 库（实际 ${DB.database}）`);
    }
    admin = await new DataSource({
      type: "postgres",
      host: DB.host,
      port: DB.port,
      username: DB.username,
      password: DB.password,
      database: DB.database,
      entities: [],
      synchronize: false,
      installExtensions: false,
    }).initialize();

    await admin.query(`CREATE SCHEMA "${SCHEMA}"`);
    // 显式 DDL：public.sops 尚未跑新迁移（无 convertKey），不能 LIKE 复制。
    await admin.query(`
      CREATE TABLE "${SCHEMA}"."sops" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "slug" character varying(128) NOT NULL,
        "title" character varying(255) NOT NULL,
        "currentVersion" character varying(32),
        "status" character varying(16) NOT NULL DEFAULT 'draft',
        "applicationId" uuid,
        "frontMatterJson" jsonb,
        "bodyMarkdown" text,
        "createdBy" character varying(128) NOT NULL,
        "convertKey" character varying(160),
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "uq_sops_slug" UNIQUE ("slug")
      )
    `);
    await admin.query(`
      CREATE UNIQUE INDEX "${INDEX}" ON "${SCHEMA}"."sops" ("convertKey")
      WHERE "convertKey" IS NOT NULL
    `);

    db = await new DataSource({
      type: "postgres",
      host: DB.host,
      port: DB.port,
      username: DB.username,
      password: DB.password,
      database: DB.database,
      entities: [Sop],
      synchronize: false,
      installExtensions: false,
      extra: { options: `-c search_path=${SCHEMA},public` },
    }).initialize();

    const repo = db.getRepository(Sop);
    // draft 只用到 sops repo；其余依赖缺席即旁路（audit 为 @Optional）。
    sops = new SopService(
      repo,
      null as never,
      null as never,
      null as never,
      null as never,
      null as never,
      null as never,
      null as never,
      null as never,
      null as never,
      null as never,
    );
    const source = await repo.save(
      repo.create({
        slug: SOURCE_SLUG,
        title: "Weekly status report (source)",
        status: "draft",
        createdBy: "user:42",
        convertKey: null,
      }),
    );
    sourceSopId = source.id;
  });

  afterAll(async () => {
    try {
      if (db?.isInitialized) await db.destroy();
      if (admin?.isInitialized) {
        await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
        await admin.destroy();
      }
    } catch {
      // 清理失败不掩盖断言失败。
    }
  });

  it("两个独立服务实例并发 convert 同 sessionId ⇒ 只有一行 SOP，无 base-2", async () => {
    const key = buildSopConvertKey(SESSION_ID);
    // 两个 pod：各自独立 ConvertToSopService（空内存缓存），共享真 SopService/DB。
    const podA = new ConvertToSopService(sops, makeModuleRef() as never);
    const podB = new ConvertToSopService(sops, makeModuleRef() as never);

    const [a, b] = await Promise.all([
      settle(podA.convert(convertInput())),
      settle(podB.convert(convertInput())),
    ]);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    if (!a.ok || !b.ok) return;

    // 都拿到同一份草稿的事实（不是「一个成功一个报错」的假幂等）。
    expect(a.value.sopId).toBe(b.value.sopId);
    expect(a.value.slug).toBe(b.value.slug);
    expect(a.value.slug).toBe(BASE_SLUG);
    expect(a.value.status).toBe("draft");
    expect(a.value.published).toBe(false);

    const rows = await db.query(
      `SELECT id, slug, "convertKey" FROM "${SCHEMA}"."sops" WHERE "convertKey" = $1`,
      [key],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(a.value.sopId);
    expect(rows[0].slug).toBe(BASE_SLUG);

    const all = await db.query(
      `SELECT slug FROM "${SCHEMA}"."sops" ORDER BY slug`,
    );
    expect(all.map((r: { slug: string }) => r.slug)).toEqual([
      BASE_SLUG,
      SOURCE_SLUG,
    ]);
  });

  it("反证：无索引时同 convertKey 可落两行；重建索引后第三行必 23505", async () => {
    const key = `convert:${randomUUID()}`;
    const slugA = `probe-a-${randomUUID().slice(0, 8)}`;
    const slugB = `probe-b-${randomUUID().slice(0, 8)}`;
    const slugC = `probe-c-${randomUUID().slice(0, 8)}`;
    const insert = (slug: string) =>
      admin.query(
        `INSERT INTO "${SCHEMA}"."sops" ("slug", "title", "createdBy", "convertKey")
         VALUES ($1, 'probe', 'user:42', $2)`,
        [slug, key],
      );

    try {
      await admin.query(`DROP INDEX IF EXISTS "${SCHEMA}"."${INDEX}"`);
      await insert(slugA);
      await insert(slugB);
      const dup = await admin.query(
        `SELECT slug FROM "${SCHEMA}"."sops" WHERE "convertKey" = $1`,
        [key],
      );
      expect(dup).toHaveLength(2);

      // 留 A 删 B：重建索引时库里只有一行该 key（否则唯一索引建不起来），
      // 再插 C 才会撞索引——反证「只有一行」是索引而非缓存的功劳。
      await admin.query(`DELETE FROM "${SCHEMA}"."sops" WHERE slug = $1`, [
        slugB,
      ]);
      await admin.query(`
        CREATE UNIQUE INDEX "${INDEX}" ON "${SCHEMA}"."sops" ("convertKey")
        WHERE "convertKey" IS NOT NULL
      `);
      const present = await admin.query(
        `SELECT 1 FROM pg_indexes WHERE schemaname = $1 AND indexname = $2`,
        [SCHEMA, INDEX],
      );
      expect(present).toHaveLength(1);

      await expect(insert(slugC)).rejects.toMatchObject({ code: "23505" });
      const after = await admin.query(
        `SELECT slug FROM "${SCHEMA}"."sops" WHERE "convertKey" = $1`,
        [key],
      );
      expect(after).toHaveLength(1);
      expect(after[0].slug).toBe(slugA);
    } finally {
      // 无论断言结果如何都恢复索引与夹具干净态，避免污染后续 spec。
      await admin.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS "${INDEX}" ON "${SCHEMA}"."sops" ("convertKey")
         WHERE "convertKey" IS NOT NULL`,
      );
      await admin.query(
        `DELETE FROM "${SCHEMA}"."sops" WHERE "convertKey" = $1`,
        [key],
      );
    }
  });

  it("migration up/down 在真库可逆且可重放（IF [NOT] EXISTS）", async () => {
    const runner = db.createQueryRunner();
    const migration = new AddSopConvertDedupKey1790000000207();
    const state = async () => {
      const cols = await db.query(
        `SELECT 1 FROM information_schema.columns
          WHERE table_schema = $1 AND table_name = 'sops' AND column_name = 'convertKey'`,
        [SCHEMA],
      );
      const idx = await db.query(
        `SELECT 1 FROM pg_indexes WHERE schemaname = $1 AND indexname = $2`,
        [SCHEMA, INDEX],
      );
      return { column: cols.length === 1, index: idx.length === 1 };
    };

    try {
      await migration.up(runner);
      await migration.up(runner); // 重放幂等
      expect(await state()).toEqual({ column: true, index: true });

      await migration.down(runner);
      await migration.down(runner); // 回滚重放幂等
      expect(await state()).toEqual({ column: false, index: false });

      await migration.up(runner); // 恢复（afterAll 会 DROP SCHEMA）
      expect(await state()).toEqual({ column: true, index: true });
    } finally {
      await runner.release();
    }
  });
});
