import * as fs from "fs";
import * as path from "path";
import { CreateAppClients1790000000250 } from "../1790000000250-CreateAppClients";

/**
 * 迁移 1790000000250 结构断言（无真机 PG 的单测口径——SQL 文本逐段断言，
 * 先例 add-app-deployment-events.migration.spec）。migrations.spec.ts 已覆盖
 * 时间戳唯一 / 类名一致性 / 严格递增的全目录约束。
 */

const MIGRATIONS_DIR = path.join(__dirname, "..");
const FILE = path.join(MIGRATIONS_DIR, "1790000000250-CreateAppClients.ts");

describe("CreateAppClients1790000000250（P0-1 接入客户端注册表）", () => {
  let sql: string;
  let migration: CreateAppClients1790000000250;

  beforeAll(() => {
    sql = fs.readFileSync(FILE, "utf8");
    migration = new CreateAppClients1790000000250();
  });

  it("可被 TypeORM 解析（name/up/down 契约）", () => {
    expect(migration.name).toBe("CreateAppClients1790000000250");
    expect(typeof migration.up).toBe("function");
    expect(typeof migration.down).toBe("function");
  });

  it("up：建 app_clients（凭据哈希 + 精确白名单 + 状态机）", () => {
    const up = sql.split("public async down")[0];
    expect(up).toContain('CREATE TABLE IF NOT EXISTS "app_clients"');
    expect(up).toContain('"secretHash" varchar(64) NOT NULL');
    expect(up).toContain('"secretPrefix" varchar(16) NOT NULL');
    expect(up).toContain("\"redirectUris\" text[] NOT NULL DEFAULT '{}'");
    expect(up).toContain("\"status\" varchar(16) NOT NULL DEFAULT 'active'");
    expect(up).toContain('"revokedAt" timestamptz NULL');
  });

  it("up：不存明文 secret（表里没有任何 plaintext/secret 明文列）", () => {
    const up = sql.split("public async down")[0];
    expect(up).not.toMatch(/"secret" /);
    expect(up).not.toMatch(/"plaintext"/);
  });

  it("up：唯一性交给 DB（name / clientId），不靠先查后写", () => {
    const up = sql.split("public async down")[0];
    expect(up).toContain('CONSTRAINT "uq_app_clients_name" UNIQUE ("name")');
    expect(up).toContain(
      'CONSTRAINT "uq_app_clients_clientId" UNIQUE ("clientId")',
    );
  });

  it("up：状态值域与「撤销成对」两条库级闸", () => {
    const up = sql.split("public async down")[0];
    expect(up).toContain(
      "CONSTRAINT \"chk_app_clients_status\" CHECK (\"status\" IN ('active','revoked'))",
    );
    expect(up).toContain('CONSTRAINT "chk_app_clients_revoked_pair" CHECK (');
    expect(up).toContain(
      '("status" = \'revoked\') = ("revokedAt" IS NOT NULL)',
    );
  });

  it("up：归属人外键 CASCADE（接入方没有归属人就是无人认领的对外身份）", () => {
    const up = sql.split("public async down")[0];
    expect(up).toContain(
      '"ownerUserId" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE',
    );
    expect(up.match(/REFERENCES/g)?.length).toBe(1);
  });

  it("up：两个读面索引（状态过滤 / 归属人）", () => {
    const up = sql.split("public async down")[0];
    expect(up).toContain('CREATE INDEX IF NOT EXISTS "idx_app_clients_status"');
    expect(up).toContain('CREATE INDEX IF NOT EXISTS "idx_app_clients_owner"');
    expect(up).toContain('("status")');
    expect(up).toContain('("ownerUserId")');
  });

  it("not：不建 scopes/rotatedAt/lastUsedAt 死列（本切片没有对应端点）", () => {
    const up = sql.split("public async down")[0];
    expect(up).not.toContain('"scopes"');
    expect(up).not.toContain('"rotatedAt"');
    expect(up).not.toContain('"lastUsedAt"');
  });

  it("幂等：CREATE/DROP 全带 IF [NOT] EXISTS", () => {
    expect(sql.match(/CREATE TABLE IF NOT EXISTS/g)?.length).toBe(1);
    expect(sql.match(/CREATE INDEX IF NOT EXISTS/g)?.length).toBe(2);
    expect(sql.match(/DROP INDEX IF EXISTS/g)?.length).toBe(2);
    expect(sql.match(/DROP TABLE IF EXISTS/g)?.length).toBe(1);
  });

  it("down 逆序回收：索引 → 表", () => {
    const down = sql.split("public async down")[1];
    const ownerIdx = down.indexOf("idx_app_clients_owner");
    const statusIdx = down.indexOf("idx_app_clients_status");
    const tableIdx = down.indexOf("DROP TABLE IF EXISTS");
    expect(ownerIdx).toBeGreaterThan(-1);
    expect(ownerIdx).toBeLessThan(statusIdx);
    expect(statusIdx).toBeLessThan(tableIdx);
  });
});
