/**
 * R286-C · Phase 1 4b：迁移 `1790000000214-FixNodeOwnerProfileCheck` 的
 * **真实 PG up/down 幂等性**验收（AGENTS §4.4 第 3 级）。
 *
 * 背景：`node.owner_user_id` 的 `ON DELETE SET NULL` 与旧
 * `chk_node_owner_profile`（personal 必须 owner NOT NULL）冲突，导致有 personal
 * 节点的用户无法删除。迁移 214 放宽为：
 *   personal && (owner NOT NULL || status IN ('orphaned','revoked'))
 *   || shared
 *
 * 本 spec 验证：
 * ① 迁移前（211 原约束）：personal + orphaned + owner NULL 被拒；
 * ② up 可重复；up 后 personal + orphaned/revoked + owner NULL 合法；
 * ③ down 可重复：先把 personal+NULL owner 存量行转 shared（避免旧约束 ADD 失败），
 *    再恢复旧约束；转 shared 后 status 不变；
 * ④ down 后旧约束重新拒绝 personal + NULL owner；再 up 仍可重复。
 *
 * 隔离：独立 schema `r286mig214_<runId>`，结束 DROP SCHEMA。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner } from "typeorm";

import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { FixNodeOwnerProfileCheck1790000000214 } from "../src/migrations/1790000000214-FixNodeOwnerProfileCheck";
import { WidenNodeAssetOwnership1790000000228 } from "../src/migrations/1790000000228-WidenNodeAssetOwnership";

jest.setTimeout(180_000);

// ── 连接参数（与 R285/R286 real-pg specs 同口径）──────────────────────────
function pickDbEnv(key: string): string | undefined {
  const fromProcess = process.env[key];
  if (fromProcess) return fromProcess;
  if (process.env.DB_PASSWORD) return undefined;
  const file = path.resolve(__dirname, "../../../.env");
  if (!fs.existsSync(file)) return undefined;
  return dotenv.parse(fs.readFileSync(file))[key];
}

function pickHost(): string {
  const candidate =
    process.env.DB_HOST ??
    (() => {
      const file = path.resolve(__dirname, "../.env");
      if (!fs.existsSync(file)) return undefined;
      return dotenv.parse(fs.readFileSync(file)).DB_HOST;
    })();
  if (!candidate || candidate === "postgres" || candidate === "localhost") {
    return "127.0.0.1";
  }
  return candidate;
}

const DB = {
  host: pickHost(),
  port: Number(pickDbEnv("DB_PORT") ?? 5432),
  username: pickDbEnv("DB_USERNAME") ?? "autoflow",
  password: pickDbEnv("DB_PASSWORD") ?? "",
  database: process.env.E2E_DB_DATABASE ?? "autoflow_test",
};

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `r286mig214_${RUN}`;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let fingerprintSeq = 0;

const nextFingerprint = (): string => `r286-mig214-fp-${++fingerprintSeq}`;

async function insertPersonalNode(input: {
  status: "online" | "offline" | "orphaned" | "revoked";
  ownerUserId: number | null;
}): Promise<string> {
  const rows = (await qr.query(
    `INSERT INTO "node"
       ("device_fingerprint", "machine_token_hash", "owner_user_id",
        "capability_profile", "asset_ownership", "status")
     VALUES ($1, 'hash', $2, 'personal', 'personal', $3)
     RETURNING "id"`,
    [nextFingerprint(), input.ownerUserId, input.status],
  )) as { id: string }[];
  return rows[0].id;
}

async function constraintDef(): Promise<string> {
  const rows = (await qr.query(
    `SELECT pg_get_constraintdef(oid) AS def
       FROM pg_constraint
      WHERE conname = 'chk_node_owner_profile'
        AND conrelid = 'node'::regclass`,
  )) as { def: string }[];
  expect(rows).toHaveLength(1);
  return rows[0].def;
}

beforeAll(async () => {
  if (!/_test$/.test(DB.database)) {
    throw new Error(
      `本 spec 只允许连 *_test 库（实际 ${DB.database}）：它会建 schema、造夹具并跑 DDL。`,
    );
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

  ds = await new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [],
    synchronize: false,
    installExtensions: false,
    extra: { max: 4, options: `-c search_path=${SCHEMA}` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}"`);

  await qr.query(
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(64) NULL)`,
  );
  await qr.query(
    `CREATE TABLE "executors" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await qr.query(
    `CREATE TABLE "agent_sessions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await new AddEmployeeTables1790000000209().up(qr);

  await new AddEmployeeManagerGrade1790000000235().up(qr);
  await new AddDigitalEmployeePhase1Tables1790000000211().up(qr);
});

afterAll(async () => {
  try {
    if (qr && !qr.isReleased) await qr.release();
    if (ds?.isInitialized) await ds.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
});

describe("R286-C 迁移 214：chk_node_owner_profile 放宽（真实 PG up/down）", () => {
  it("迁移前（211 原约束）：personal + orphaned + owner NULL 被 CHECK 拒绝", async () => {
    const def = await constraintDef();
    expect(def).toContain("owner_user_id IS NOT NULL");
    expect(def).not.toContain("'orphaned'");

    await expect(
      insertPersonalNode({ status: "orphaned", ownerUserId: null }),
    ).rejects.toThrow(/chk_node_owner_profile/);
  });

  it("up 可重复：两次 up 后 personal + orphaned/revoked + owner NULL 合法，online 仍要求 owner", async () => {
    const migration = new FixNodeOwnerProfileCheck1790000000214();
    await migration.up(qr);
    await migration.up(qr);

    const def = await constraintDef();
    expect(def).toContain("'orphaned'");
    expect(def).toContain("'revoked'");

    const orphanedId = await insertPersonalNode({
      status: "orphaned",
      ownerUserId: null,
    });
    const revokedId = await insertPersonalNode({
      status: "revoked",
      ownerUserId: null,
    });
    expect(orphanedId).toBeTruthy();
    expect(revokedId).toBeTruthy();

    await expect(
      insertPersonalNode({ status: "online", ownerUserId: null }),
    ).rejects.toThrow(/chk_node_owner_profile/);
  });

  it("down 可重复：先把 personal+NULL owner 行转 shared（status 不变）再恢复旧约束", async () => {
    const migration = new FixNodeOwnerProfileCheck1790000000214();
    await migration.down(qr);
    await migration.down(qr);

    // 迁移 214 下允许存在的 personal + owner NULL 行被转 shared；status 保持。
    const rows = (await qr.query(
      `SELECT "status", "owner_user_id", "capability_profile"
         FROM "node" ORDER BY "status"`,
    )) as any[];
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.owner_user_id).toBeNull();
      expect(row.capability_profile).toBe("shared");
    }
    expect(rows.map((r) => r.status).sort()).toEqual(["orphaned", "revoked"]);

    // 旧约束已恢复：personal + NULL owner（任意状态）再次被拒。
    const def = await constraintDef();
    expect(def).toContain("owner_user_id IS NOT NULL");
    expect(def).not.toContain("'orphaned'");
    await expect(
      insertPersonalNode({ status: "orphaned", ownerUserId: null }),
    ).rejects.toThrow(/chk_node_owner_profile/);
  });

  it("down 后再 up 仍可重复：新约束恢复，数据不被回填/篡改", async () => {
    const migration = new FixNodeOwnerProfileCheck1790000000214();
    await migration.up(qr);
    await migration.up(qr);

    const def = await constraintDef();
    expect(def).toContain("'orphaned'");

    // 前一步 down 转 shared 的两行保持原状（up 不碰业务行）。
    const shared = (await qr.query(
      `SELECT count(*)::int AS n FROM "node" WHERE "capability_profile" = 'shared'`,
    )) as { n: number }[];
    expect(shared[0].n).toBe(2);

    await expect(
      insertPersonalNode({ status: "orphaned", ownerUserId: null }),
    ).resolves.toBeTruthy();
  });
});

describe("迁移 228：扩大节点资产归属列（真实 PG up/down）", () => {
  const migration = new WidenNodeAssetOwnership1790000000228();

  async function insertAsset(ownership: string): Promise<string> {
    const [row] = (await qr.query(
      `INSERT INTO "node" ("device_fingerprint", "machine_token_hash", "capability_profile", "asset_ownership")
       VALUES ($1, 'hash', 'shared', $2) RETURNING "id"`,
      [nextFingerprint(), ownership],
    )) as { id: string }[];
    return row.id;
  }

  async function assets() {
    return (await qr.query(
      `SELECT "id", "asset_ownership" FROM "node" ORDER BY "id"`,
    )) as { id: string; asset_ownership: string }[];
  }

  async function columnWidth(): Promise<number> {
    const [column] = (await qr.query(
      `SELECT character_maximum_length FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'node' AND column_name = 'asset_ownership'`,
    )) as { character_maximum_length: number }[];
    return column.character_maximum_length;
  }

  it("保留原归属值和 CHECK，允许共用工位，并在有长值时完整保留数据和列宽", async () => {
    const corporateId = await insertAsset("corporate");
    const before = await assets();
    expect(before).toContainEqual({
      id: corporateId,
      asset_ownership: "corporate",
    });
    expect(await columnWidth()).toBe(16);
    await expect(insertAsset("shared_workstation")).rejects.toMatchObject({
      code: "22001",
    });

    await migration.up(qr);
    expect(await columnWidth()).toBe(32);
    expect(await assets()).toEqual(before);
    const sharedId = await insertAsset("shared_workstation");
    await expect(insertAsset("unknown_ownership")).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_node_asset",
    });
    const widened = await assets();
    expect(widened).toHaveLength(before.length + 1);
    expect(widened).toContainEqual({
      id: sharedId,
      asset_ownership: "shared_workstation",
    });

    await expect(migration.down(qr)).rejects.toMatchObject({
      code: "22001",
      message: expect.stringContaining("1790000000228 rollback blocked"),
    });
    expect(await columnWidth()).toBe(32);
    expect(await assets()).toEqual(widened);

    await qr.query(`DELETE FROM "node" WHERE "id" = $1`, [sharedId]);
    await migration.down(qr);
    expect(await columnWidth()).toBe(16);
    expect(await assets()).toEqual(before);
    await expect(insertAsset("shared_workstation")).rejects.toMatchObject({
      code: "22001",
    });
    await expect(insertAsset("unknown")).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_node_asset",
    });
  });
});
