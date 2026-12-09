import * as fs from "node:fs";
import * as path from "node:path";
import { AddThreadSessionCapabilities1790000000213 } from "../1790000000213-AddThreadSessionCapabilities";

/**
 * 迁移 `1790000000213-AddThreadSessionCapabilities` 的静态形态断言（证明 SQL
 * 文本形状；真 PG 可执行性与 up/down 可重放见
 * `test/employee-thread-real-pg.e2e-spec.ts` 的迁移用例）。
 */
const SOURCE = fs.readFileSync(
  path.join(__dirname, "../1790000000213-AddThreadSessionCapabilities.ts"),
  "utf8",
);

function betweenUpAndDown(): string {
  const up = SOURCE.indexOf("public async up");
  const down = SOURCE.indexOf("public async down");
  return SOURCE.slice(up, down);
}

function downBody(): string {
  return SOURCE.slice(SOURCE.indexOf("public async down"));
}

describe("迁移 1790000000213-AddThreadSessionCapabilities", () => {
  it("类名/name 与时间戳一致，up/down 都存在", () => {
    const migration = new AddThreadSessionCapabilities1790000000213();
    expect(migration.name).toBe("AddThreadSessionCapabilities1790000000213");
    expect(typeof migration.up).toBe("function");
    expect(typeof migration.down).toBe("function");
  });

  it("up：agent_thread 两列均为独立 ALTER TABLE ADD COLUMN IF NOT EXISTS", () => {
    const up = betweenUpAndDown();
    expect(up).toContain(
      'ALTER TABLE "agent_thread" ADD COLUMN IF NOT EXISTS "session_capabilities" jsonb NOT NULL DEFAULT \'[]\'::jsonb',
    );
    expect(up).toContain(
      'ALTER TABLE "agent_thread" ADD COLUMN IF NOT EXISTS "session_resource_scope" varchar(256) NULL',
    );
    // 一条语句只加一列：两条 ALTER 各自出现，不允许用逗号续写合并。
    expect(up.match(/ALTER TABLE "agent_thread"/g)).toHaveLength(2);
    expect(up).not.toContain(
      'ADD COLUMN IF NOT EXISTS "session_capabilities",',
    );
  });

  it("down：逆序 DROP COLUMN IF EXISTS（先 resource scope 后 capabilities），全部幂等", () => {
    const down = downBody();
    const scope = down.indexOf(
      'DROP COLUMN IF EXISTS "session_resource_scope"',
    );
    const capabilities = down.indexOf(
      'DROP COLUMN IF EXISTS "session_capabilities"',
    );
    expect(scope).toBeGreaterThan(-1);
    expect(capabilities).toBeGreaterThan(scope);
    expect(down.match(/DROP COLUMN IF EXISTS/g)).toHaveLength(2);
  });
});
