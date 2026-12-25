import type { ExecutionContext } from "@nestjs/common";
import type { DataSource, Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { ScimGroup } from "../entities/scim-group.entity";
import { ScimToken } from "../entities/scim-token.entity";
import { ScimTokenGuard } from "../guards/scim-token.guard";
import { ScimService } from "../scim.service";
import {
  generateScimToken,
  hashScimToken,
  verifyScimTokenHash,
} from "../scim-token.util";

/**
 * W16-3 SCIM 目录同步单测冒烟（内存替身 repo + 内存 DataSource，未接真实 PG / Nest）。
 *
 * 覆盖：令牌 SHA-256 存储与恒定时间校验、一次性明文返回、软吊销、
 * PATCH active=false 软禁用 + 会话版本递增 + 刷新令牌吊销 + 审计、
 * 非法 PATCH 400、组同步审计。真实 PG 约束由迁移 325/326 覆盖，本文件不外推。
 */

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@x",
  role: UserRole.ADMIN,
  isActive: true,
};
const baseDate = new Date("2026-12-25T09:00:00Z");

interface FakeUser {
  id: number;
  username: string;
  email: string;
  password?: string;
  isActive: boolean;
  sessionVersion: number;
  externalId: string | null;
  displayName: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function makeTokenRepo() {
  const rows: ScimToken[] = [];
  return {
    rows,
    create: (value: Partial<ScimToken>) => ({ ...value }) as ScimToken,
    insert: jest.fn(async (row: ScimToken) => {
      rows.push({ ...row });
    }),
    createQueryBuilder: () => {
      let hashParam: string | undefined;
      const builder = {
        addSelect: () => builder,
        where: (_clause: string, params: { tokenHashParam: string }) => {
          hashParam = params.tokenHashParam;
          return builder;
        },
        getOne: async () => rows.find((r) => r.tokenHash === hashParam) ?? null,
      };
      return builder;
    },
    find: jest.fn(async () => [...rows]),
    findOne: jest.fn(
      async ({ where }: { where: { id?: string; tokenHash?: string } }) =>
        rows.find(
          (r) =>
            (where.id === undefined || r.id === where.id) &&
            (where.tokenHash === undefined || r.tokenHash === where.tokenHash),
        ) ?? null,
    ),
    update: jest.fn(
      async (
        where: { id?: string; enabled?: boolean },
        patch: Partial<ScimToken>,
      ) => {
        let affected = 0;
        for (const row of rows) {
          if (
            (where.id === undefined || row.id === where.id) &&
            (where.enabled === undefined || row.enabled === where.enabled)
          ) {
            Object.assign(row, patch);
            affected += 1;
          }
        }
        return { affected };
      },
    ),
  };
}

function makeGroupRepo() {
  const rows: ScimGroup[] = [];
  return {
    rows,
    create: (value: Partial<ScimGroup>) => ({ ...value }) as ScimGroup,
    insert: jest.fn(async (row: ScimGroup) => {
      rows.push({ ...row });
    }),
    findAndCount: jest.fn(
      async () => [rows, rows.length] as [ScimGroup[], number],
    ),
    findOne: jest.fn(
      async ({ where }: { where: { id: string } }) =>
        rows.find((r) => r.id === where.id) ?? null,
    ),
    update: jest.fn(
      async (where: { id: string }, patch: Partial<ScimGroup>) => {
        const row = rows.find((r) => r.id === where.id);
        if (!row) return { affected: 0 };
        Object.assign(row, patch);
        return { affected: 1 };
      },
    ),
    delete: jest.fn(async (where: { id: string }) => {
      const idx = rows.findIndex((r) => r.id === where.id);
      if (idx < 0) return { affected: 0 };
      rows.splice(idx, 1);
      return { affected: 1 };
    }),
  };
}

function makeHarness(users: FakeUser[]) {
  const tokenRepo = makeTokenRepo();
  const groupRepo = makeGroupRepo();
  const refreshRevokes: number[] = [];
  const dataSource = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      if (/^SELECT .* FROM "users" WHERE "externalId"/.test(sql)) {
        return users.filter((u) => u.externalId === params[0]);
      }
      if (/^INSERT INTO "users"/.test(sql)) {
        const id = Math.max(0, ...users.map((u) => u.id)) + 1;
        const row: FakeUser = {
          id,
          username: String(params[0]),
          email: String(params[1]),
          password: String(params[2]),
          isActive: Boolean(params[3]),
          externalId: (params[4] as string | null) ?? null,
          displayName: (params[5] as string | null) ?? null,
          sessionVersion: 0,
          createdAt: baseDate,
          updatedAt: baseDate,
        };
        users.push(row);
        return [row];
      }
      if (/^SELECT COUNT\(\*\)::int AS total FROM "users"/.test(sql)) {
        return [{ total: users.length }];
      }
      if (/^UPDATE "users" SET/.test(sql)) {
        const id = Number(params[params.length - 1]);
        const row = users.find((u) => u.id === id);
        if (!row) return [];
        // 按 SET 子句中的白名单列与参数位置写回（本用例仅覆盖 active / displayName / externalId）。
        const setClause = sql.slice(
          sql.indexOf("SET") + 3,
          sql.indexOf("WHERE"),
        );
        const columns = [...setClause.matchAll(/"(\w+)" = \$(\d+)/g)];
        for (const [, column, idxStr] of columns) {
          const value = params[Number(idxStr) - 1];
          if (column === "isActive") {
            row.isActive = Boolean(value);
          } else if (column === "displayName" || column === "externalId") {
            (row as unknown as Record<string, unknown>)[column] = value;
          }
        }
        if (setClause.includes('"sessionVersion" = "sessionVersion" + 1')) {
          row.sessionVersion += 1;
        }
        row.updatedAt = new Date();
        return [row];
      }
      if (/^UPDATE "refresh_tokens"/.test(sql)) {
        refreshRevokes.push(Number(params[0]));
        return [];
      }
      if (/^SELECT .* FROM "users"/.test(sql)) return users;
      return [];
    }),
  };
  const audit = { log: jest.fn(async () => undefined) };
  const service = new ScimService(
    tokenRepo as unknown as Repository<ScimToken>,
    groupRepo as unknown as Repository<ScimGroup>,
    dataSource as unknown as DataSource,
    audit as never,
  );
  const guard = new ScimTokenGuard(
    tokenRepo as unknown as Repository<ScimToken>,
  );
  return {
    service,
    guard,
    tokenRepo,
    groupRepo,
    dataSource,
    audit,
    refreshRevokes,
  };
}

function guardContext(authorization?: string): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ headers: authorization ? { authorization } : {} }),
    }),
  } as unknown as ExecutionContext;
}

describe("ScimService (W16-3 smoke)", () => {
  it("stores SHA-256 hash only, returns plaintext once, and rejects revoked tokens", async () => {
    const h = makeHarness([]);
    const created = await h.service.createToken(ADMIN, {
      name: "directory-sync",
    });
    expect(created.token.startsWith("scim_")).toBe(true);
    expect(
      (created as unknown as { tokenHash?: string }).tokenHash,
    ).toBeUndefined();
    expect(created.prefix).toBe(created.token.slice(0, 12));
    expect(hashScimToken(created.token)).toHaveLength(64);
    expect(
      verifyScimTokenHash(created.token, hashScimToken(created.token)),
    ).toBe(true);
    expect(
      verifyScimTokenHash(`${created.token}x`, hashScimToken(created.token)),
    ).toBe(false);
    expect(
      await h.guard.canActivate(guardContext(`Bearer ${created.token}`)),
    ).toBe(true);

    await expect(
      h.guard.canActivate(guardContext("Bearer not-a-scim-token")),
    ).rejects.toMatchObject({ errorCode: "SCIM_INVALID_TOKEN" });

    await h.service.revokeToken(ADMIN, created.id);
    await expect(
      h.guard.canActivate(guardContext(`Bearer ${created.token}`)),
    ).rejects.toMatchObject({ errorCode: "SCIM_INVALID_TOKEN" });
    expect(
      h.audit.log.mock.calls
        .map((c) => (c as unknown[])[0] as { action: string })
        .map((x) => x.action),
    ).toEqual(["scim.token_create", "scim.token_revoke"]);
  });

  it("PATCH replace active=false soft-disables user, bumps sessionVersion, revokes refresh tokens and audits", async () => {
    const users: FakeUser[] = [
      {
        id: 7,
        username: "alice",
        email: "alice@x",
        isActive: true,
        sessionVersion: 3,
        externalId: "ext-7",
        displayName: "Alice",
        createdAt: baseDate,
        updatedAt: baseDate,
      },
    ];
    const h = makeHarness(users);
    const res = await h.service.patchUser("7", {
      schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
      Operations: [
        { op: "replace", path: "active", value: false },
        { op: "replace", path: "displayName", value: "Alice Disabled" },
      ],
    });
    expect(res.active).toBe(false);
    expect(res.displayName).toBe("Alice Disabled");
    expect(res.externalId).toBe("ext-7");
    expect(users[0].sessionVersion).toBe(4);
    expect(h.refreshRevokes).toEqual([7]);
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "scim.user_deactivated",
        resourceId: "7",
      }),
    );
  });

  it("rejects malformed PATCH and propagates SCIM_INVALID_PATCH", async () => {
    const h = makeHarness([]);
    await expect(
      h.service.patchUser("7", {
        Operations: [{ op: "add", path: "active", value: false }],
      }),
    ).rejects.toMatchObject({ errorCode: "SCIM_INVALID_PATCH" });
    await expect(
      h.service.patchUser("7", {
        Operations: [{ op: "replace", path: "unknown", value: 1 }],
      }),
    ).rejects.toMatchObject({ errorCode: "SCIM_INVALID_PATCH" });
  });

  it("syncs groups with audit and SCIM list shape", async () => {
    const h = makeHarness([]);
    const created = await h.service.createGroup({
      externalId: "grp-1",
      displayName: "Engineering",
      members: [{ value: "7" }],
    });
    expect(created.id).toEqual(expect.any(String));
    expect(created.displayName).toBe("Engineering");
    expect(created.members).toEqual([{ value: "7" }]);

    const patched = await h.service.patchGroup(String(created.id), {
      Operations: [{ op: "replace", path: "displayName", value: "Platform" }],
    });
    expect(patched.displayName).toBe("Platform");

    const list = await h.service.listGroups();
    expect(list.totalResults).toBe(1);
    expect((list.Resources as unknown[]).length).toBe(1);

    await h.service.deleteGroup(String(created.id));
    expect(
      h.audit.log.mock.calls
        .map((c) => (c as unknown[])[0] as { action: string })
        .map((x) => x.action),
    ).toEqual(["scim.group_sync", "scim.group_sync", "scim.group_sync"]);
  });

  it("generates unique tokens with distinct hashes", () => {
    const a = generateScimToken();
    const b = generateScimToken();
    expect(a.plaintext).not.toBe(b.plaintext);
    expect(a.tokenHash).not.toBe(b.tokenHash);
    expect(a.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });
});
