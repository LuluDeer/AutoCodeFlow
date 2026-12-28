import * as fs from "fs";
import * as path from "path";
import { BadRequestException } from "@nestjs/common";
import { FindOperator } from "typeorm";
import { ApiKeysService } from "../api-keys.service";
import { ApiKey } from "../entities/api-key.entity";
import { AuditService } from "../../audit/audit.service";
import { UsersService } from "../../users/users.service";

/**
 * R38 · A2A P0-4：API Key 的调用方主体（principalKind / agentRef）。
 *
 * 只钉四类不变量，不起 Nest、不连库（内存替身直接 new）：
 *   ① 省略主体 ⇒ 仍是 user（存量行为零变化，这是整批改动的安全边界）；
 *   ② agent ⇒ agentRef 必填 + 格式封闭，且非法入参不落库（400 之前零写入）；
 *   ③ 非 agent 携带 agentRef ⇒ 400（不能出现"user key 带外部标识"的脏行）；
 *   ④ 迁移 down 与 up 的 DDL 对象一一对称（静态，不执行 down）。
 */

const makeRepo = () => ({
  count: jest.fn(async () => 0),
  create: jest.fn((x: Partial<ApiKey>) => ({
    id: 1,
    revokedAt: null,
    lastUsedAt: null,
    ...x,
  })),
  save: jest.fn(async (x: ApiKey) => x),
  find: jest.fn(async () => []),
  findOne: jest.fn(),
  // ADR-026 条件写的返回值：默认命中 1 行。
  update: jest.fn(async () => ({ affected: 1 })),
  delete: jest.fn(async () => ({ affected: 1 })),
});

// 审计入口按真实签名收参（AuditService.log(entry)）：零参替身会让
// mock.calls[0][0] 在类型层变成「空元组取第 0 项」，断言写得对也编译不过。
const makeAudit = () => ({
  log: jest.fn(async (...args: unknown[]) => {
    void args;
    return undefined;
  }),
});
const makeUsers = () => ({
  findByIdOrNull: jest.fn(async () => ({ id: 42, isActive: true })),
});

const rowOf = (over: Partial<ApiKey> = {}): ApiKey =>
  ({
    id: 7,
    userId: 42,
    name: "planner",
    keyPrefix: "acf_1234",
    keyHash: "h",
    scope: "readonly",
    scopes: null,
    principalKind: "user",
    agentRef: null,
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    ...over,
  }) as ApiKey;

describe("R38 P0-4 ApiKeysService — 调用方主体", () => {
  let repo: ReturnType<typeof makeRepo>;
  let audit: ReturnType<typeof makeAudit>;
  let svc: ApiKeysService;

  beforeEach(() => {
    repo = makeRepo();
    audit = makeAudit();
    svc = new ApiKeysService(
      repo as never,
      audit as unknown as AuditService,
      makeUsers() as unknown as UsersService,
    );
  });

  it("① 省略 principalKind/agentRef 的创建仍是 user（既有行为零变化）", async () => {
    const { apiKey } = await svc.create({
      userId: 42,
      name: "ci",
      scope: "trigger",
    });
    const created = repo.create.mock.calls[0][0] as Partial<ApiKey>;
    expect(created.principalKind).toBe("user");
    expect(created.agentRef).toBeNull();
    expect(apiKey.principalKind).toBe("user");
    expect(apiKey.agentRef).toBeNull();
    const detail = (
      audit.log.mock.calls[0][0] as { detail: Record<string, unknown> }
    ).detail;
    expect(detail).toMatchObject({ principalKind: "user", agentRef: null });
  });

  it("② principalKind='agent' 缺 agentRef ⇒ 400，且零落库", async () => {
    await expect(
      svc.create({
        userId: 42,
        name: "planner",
        scope: "readonly",
        principalKind: "agent",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(repo.create).not.toHaveBeenCalled();
    expect(repo.save).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("② agent + 非法 agentRef 格式 ⇒ 400；合法格式落库并进创建审计", async () => {
    for (const bad of ["Org:Acme", "org acme", "-acme", "a".repeat(129)]) {
      await expect(
        svc.create({
          userId: 42,
          name: "x",
          scope: "readonly",
          principalKind: "agent",
          agentRef: bad,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(repo.save).not.toHaveBeenCalled();

    const { apiKey } = await svc.create({
      userId: 42,
      name: "planner",
      scope: "readonly",
      principalKind: "agent",
      agentRef: "org:acme/agent:planner",
    });
    const created = repo.create.mock.calls[0][0] as Partial<ApiKey>;
    expect(created).toMatchObject({
      principalKind: "agent",
      agentRef: "org:acme/agent:planner",
    });
    expect(apiKey.agentRef).toBe("org:acme/agent:planner");
    const detail = (
      audit.log.mock.calls[0][0] as { detail: Record<string, unknown> }
    ).detail;
    expect(detail).toMatchObject({
      principalKind: "agent",
      agentRef: "org:acme/agent:planner",
    });
  });

  it("③ 非 agent 主体携带 agentRef ⇒ 400（不得出现 user key 带外部标识）", async () => {
    for (const kind of ["user", "system"] as const) {
      await expect(
        svc.create({
          userId: 42,
          name: "x",
          scope: "readonly",
          principalKind: kind,
          agentRef: "org:acme/agent:planner",
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(repo.save).not.toHaveBeenCalled();
  });

  it("④ 更新主体走带前置状态的条件 UPDATE；已是目标值 ⇒ 零写库零审计", async () => {
    const row = rowOf();
    repo.findOne.mockResolvedValueOnce(row);
    repo.update.mockResolvedValueOnce({ affected: 1 });
    const view = await svc.updatePrincipal(
      7,
      { principalKind: "agent", agentRef: "org:acme/agent:planner" },
      { userId: 1, username: "admin" },
    );
    expect(view).toMatchObject({
      principalKind: "agent",
      agentRef: "org:acme/agent:planner",
    });
    const [where, patch] = repo.update.mock.calls[0] as unknown as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    // 前置状态：id + 读到的旧主体（并发方改过就命中 0 行，绝不整行覆盖）
    expect(where).toMatchObject({ id: 7, principalKind: "user" });
    expect(where.agentRef).toBeInstanceOf(FindOperator);
    // 只写这两列（凭据 hash/prefix 与 lastUsedAt 不在 SET 里）
    expect(Object.keys(patch).sort()).toEqual(["agentRef", "principalKind"]);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: "apikey.set_principal" }),
    );

    // 幂等：请求值已是库内值 ⇒ 不写库、不重复记审计
    audit.log.mockClear();
    repo.update.mockClear();
    repo.findOne.mockResolvedValueOnce(
      rowOf({ principalKind: "agent", agentRef: "org:acme/agent:planner" }),
    );
    await svc.updatePrincipal(
      7,
      { principalKind: "agent", agentRef: "org:acme/agent:planner" },
      { userId: 1 },
    );
    expect(repo.update).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("④ 并发改写（条件 UPDATE 命中 0 行）⇒ 不覆盖，返回库内真值", async () => {
    repo.findOne.mockResolvedValueOnce(rowOf());
    repo.update.mockResolvedValueOnce({ affected: 0 });
    repo.findOne.mockResolvedValueOnce(
      rowOf({ principalKind: "agent", agentRef: "org:other/agent:x" }),
    );
    const view = await svc.updatePrincipal(
      7,
      { principalKind: "agent", agentRef: "org:acme/agent:planner" },
      { userId: 1 },
    );
    expect(view).toMatchObject({
      principalKind: "agent",
      agentRef: "org:other/agent:x",
    });
    const detail = (
      audit.log.mock.calls[0][0] as { detail: Record<string, unknown> }
    ).detail;
    expect(detail).toMatchObject({ applied: false });
  });
});

describe("R38 P0-4 迁移 1790000000257 — up/down 对称", () => {
  const sql = fs.readFileSync(
    path.join(
      __dirname,
      "..",
      "..",
      "..",
      "migrations",
      "1790000000257-AddApiKeyPrincipal.ts",
    ),
    "utf8",
  );
  // 先剥注释：头注里会引用 up 的语句形态（"两列都 ADD COLUMN IF NOT EXISTS"），
  // 不剥会把解释当声明，判据凭空多一条（与 check-migration-symmetry 同口径）。
  const strip = (text: string): string =>
    text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  const [up, down] = sql.split("public async down(").map(strip);

  const count = (text: string, re: RegExp): number =>
    (text.match(re) ?? []).length;

  it("两列 + 部分索引 + 一条配对 CHECK（含值域封闭）", () => {
    expect(up).toContain(
      "ADD COLUMN IF NOT EXISTS \"principalKind\" varchar(16) NOT NULL DEFAULT 'user'",
    );
    expect(up).toContain(
      'ADD COLUMN IF NOT EXISTS "agentRef" varchar(128) NULL',
    );
    expect(up).toContain('ADD CONSTRAINT "chk_api_keys_principal"');
    expect(up).toContain('CREATE INDEX IF NOT EXISTS "idx_api_keys_agent_ref"');
    expect(up).toContain('WHERE "agentRef" IS NOT NULL');
  });

  it("down 与 up 的 DDL 对象一一对应（列 2 / 索引 1 / 约束 1）", () => {
    expect(count(up, /ADD COLUMN IF NOT EXISTS/g)).toBe(2);
    expect(count(down, /DROP COLUMN IF EXISTS/g)).toBe(2);
    expect(count(up, /CREATE INDEX IF NOT EXISTS/g)).toBe(1);
    expect(count(down, /DROP INDEX IF EXISTS/g)).toBe(1);
    expect(count(up, /ADD CONSTRAINT/g)).toBe(1);
    expect(count(down, /DROP CONSTRAINT IF EXISTS/g)).toBe(1);
    // down 不得用动态语句拼名字（check-migration-symmetry 会判成缺 drop）
    expect(down).not.toContain("EXECUTE format");
  });
});
