import { UnauthorizedException } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import * as bcrypt from "bcrypt";
import * as crypto from "crypto";
import * as jwt from "jsonwebtoken";
import { DataSource, getMetadataArgsStorage } from "typeorm";

jest.mock("crypto", () => {
  const actual = jest.requireActual<typeof import("crypto")>("crypto");
  return {
    ...actual,
    timingSafeEqual: jest.fn(
      (a: NodeJS.ArrayBufferView, b: NodeJS.ArrayBufferView) =>
        actual.timingSafeEqual(a, b),
    ),
  };
});

import { RefreshToken } from "../../auth/entities/refresh-token.entity";
import type { SystemConfigService } from "../../config/config.service";
import { Executor } from "../../executor/entities/executor.entity";
import { User, UserRole } from "../../users/entities/user.entity";
import { SandboxPolicyAuthHelper } from "../sandbox-policy-auth.helper";

const SHARED_TOKEN = "shared-exec-token-32bytes-secret!";
const DB_SHARED_TOKEN = "db-rotated-shared-token-32bytes!!";
const JWT_SECRET = "unit-test-admin-jwt-signing-secret";
const VALID_EXECUTOR_ID = "11111111-1111-4111-8111-111111111111";

interface FakePgState {
  executors?: Record<string, { tokenHash: string | null }>;
  users?: Record<
    number,
    { id: number; role: string; isActive: boolean; sessionVersion: number }
  >;
  refreshTokens?: Array<{
    id: number;
    jti: string;
    userId: number;
    revoked: boolean;
  }>;
  throwOnTable?: "executors" | "users" | "refresh_tokens";
}

/**
 * 严格物理列名校验的假 PostgreSQL DataSource：
 * 只要 SQL 中出现任意 snake_case 错列名（token_hash / is_active / session_version / user_id），
 * 立即按真实 PG 行为抛出 code=42703 错误，确保测试与真实 PG 契约一致。
 */
function createStrictPgDataSource(
  state: FakePgState,
  options: { isInitialized?: boolean } = {},
) {
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    const forbiddenSnakeCols = [
      "token_hash",
      "is_active",
      "session_version",
      "user_id",
    ];
    for (const bad of forbiddenSnakeCols) {
      if (sql.includes(`"${bad}"`) || new RegExp(`\\b${bad}\\b`).test(sql)) {
        const err = new Error(`column "${bad}" does not exist`) as Error & {
          code: string;
        };
        err.code = "42703";
        throw err;
      }
    }

    if (sql.includes(`FROM "executors"`)) {
      if (state.throwOnTable === "executors") {
        throw new Error("simulated pg executors failure");
      }
      if (!sql.includes(`"tokenHash"`)) {
        throw new Error(`unexpected executors SQL: ${sql}`);
      }
      const id = String(params[0] ?? "");
      const row = state.executors?.[id];
      return row ? [{ tokenHash: row.tokenHash }] : [];
    }

    if (sql.includes(`FROM "users"`)) {
      if (state.throwOnTable === "users") {
        throw new Error("simulated pg users failure");
      }
      if (
        !sql.includes(`"isActive"`) ||
        !sql.includes(`"sessionVersion"`) ||
        !sql.includes(`"role"`)
      ) {
        throw new Error(`unexpected users SQL: ${sql}`);
      }
      const id = Number(params[0]);
      const row = state.users?.[id];
      return row ? [{ ...row }] : [];
    }

    if (sql.includes(`FROM "refresh_tokens"`)) {
      if (state.throwOnTable === "refresh_tokens") {
        throw new Error("simulated pg refresh_tokens failure");
      }
      if (
        !sql.includes(`"jti"`) ||
        !sql.includes(`"userId"`) ||
        !sql.includes(`"revoked"`)
      ) {
        throw new Error(`unexpected refresh_tokens SQL: ${sql}`);
      }
      const [jti, userId, revoked] = params;
      const match = (state.refreshTokens ?? []).find(
        (r) => r.jti === jti && r.userId === userId && r.revoked === revoked,
      );
      return match ? [{ id: match.id }] : [];
    }

    throw new Error(`unhandled SQL in test double: ${sql}`);
  });

  const dataSource = {
    isInitialized: options.isInitialized ?? true,
    query,
  } as unknown as DataSource;

  return { dataSource, query };
}

function makeConfigService(values: Record<string, string | undefined>) {
  return {
    get: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService;
}

function makeSystemConfigService(dbSharedToken: string | null) {
  return {
    findOne:
      dbSharedToken === null
        ? jest.fn().mockRejectedValue(new Error("config not found"))
        : jest.fn().mockResolvedValue({ value: dbSharedToken }),
  } as unknown as SystemConfigService;
}

async function expectInvalidExecutorToken(promise: Promise<unknown>) {
  try {
    await promise;
    fail("Expected verifyAuditReporter to reject with INVALID_EXECUTOR_TOKEN");
  } catch (err) {
    expect(err).toBeInstanceOf(UnauthorizedException);
    expect((err as { errorCode?: string }).errorCode).toBe(
      "INVALID_EXECUTOR_TOKEN",
    );
  }
}

describe("SandboxPolicyAuthHelper", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("SQL physical column contract against TypeORM entity metadata", () => {
    it("matches real camelCase physical columns declared on Executor, User, and RefreshToken entities", () => {
      const storage = getMetadataArgsStorage();

      const columnNameOf = (target: object, propertyName: string): string => {
        const col = storage.columns.find(
          (c) => c.target === target && c.propertyName === propertyName,
        );
        expect(col).toBeDefined();
        return col?.options?.name ?? propertyName;
      };

      expect(columnNameOf(Executor, "id")).toBe("id");
      expect(columnNameOf(Executor, "tokenHash")).toBe("tokenHash");

      expect(columnNameOf(User, "id")).toBe("id");
      expect(columnNameOf(User, "role")).toBe("role");
      expect(columnNameOf(User, "isActive")).toBe("isActive");
      expect(columnNameOf(User, "sessionVersion")).toBe("sessionVersion");

      expect(columnNameOf(RefreshToken, "id")).toBe("id");
      expect(columnNameOf(RefreshToken, "jti")).toBe("jti");
      expect(columnNameOf(RefreshToken, "userId")).toBe("userId");
      expect(columnNameOf(RefreshToken, "revoked")).toBe("revoked");
    });
  });

  describe("Channel 1: executor shared token (timing-safe & fail-closed)", () => {
    it("accepts valid env shared token via Authorization Bearer and preserves valid UUID executorId", async () => {
      const helper = new SandboxPolicyAuthHelper(
        makeConfigService({ "executor.sharedToken": SHARED_TOKEN }),
        makeSystemConfigService(null),
      );

      const identity = await helper.verifyAuditReporter({
        authorization: `Bearer ${SHARED_TOKEN}`,
        executorId: VALID_EXECUTOR_ID,
      });

      expect(identity).toEqual({
        channel: "executor_shared_token",
        executorId: VALID_EXECUTOR_ID,
      });
      expect(crypto.timingSafeEqual).toHaveBeenCalledTimes(1);
    });

    it("strips non-UUID executorId when authenticated by shared token", async () => {
      const helper = new SandboxPolicyAuthHelper(
        makeConfigService({ "executor.sharedToken": SHARED_TOKEN }),
        makeSystemConfigService(null),
      );

      const identity = await helper.verifyAuditReporter({
        executorTokenHeader: SHARED_TOKEN,
        executorId: "not-a-uuid",
      });

      expect(identity).toEqual({
        channel: "executor_shared_token",
        executorId: undefined,
      });
    });

    it("prefers DB-stored shared token from SystemConfigService over env token", async () => {
      const helper = new SandboxPolicyAuthHelper(
        makeConfigService({ "executor.sharedToken": SHARED_TOKEN }),
        makeSystemConfigService(DB_SHARED_TOKEN),
      );

      const ok = await helper.verifyAuditReporter({
        executorTokenHeader: `Bearer ${DB_SHARED_TOKEN}`,
      });
      expect(ok.channel).toBe("executor_shared_token");

      await expectInvalidExecutorToken(
        helper.verifyAuditReporter({
          executorTokenHeader: SHARED_TOKEN,
        }),
      );
    });

    it("falls back to authorization header when X-Executor-Token is whitespace only", async () => {
      const helper = new SandboxPolicyAuthHelper(
        makeConfigService({ "executor.sharedToken": SHARED_TOKEN }),
        makeSystemConfigService(null),
      );

      const identity = await helper.verifyAuditReporter({
        executorTokenHeader: "   ",
        authorization: `Bearer ${SHARED_TOKEN}`,
      });

      expect(identity.channel).toBe("executor_shared_token");
    });

    it("uses timingSafeEqual on equal-length mismatch and rejects prefix/longer tokens", async () => {
      const helper = new SandboxPolicyAuthHelper(
        makeConfigService({ "executor.sharedToken": SHARED_TOKEN }),
        makeSystemConfigService(null),
      );

      const sameLengthWrong = `${SHARED_TOKEN.slice(0, -1)}?`;
      expect(Buffer.byteLength(sameLengthWrong)).toBe(
        Buffer.byteLength(SHARED_TOKEN),
      );

      await expectInvalidExecutorToken(
        helper.verifyAuditReporter({
          authorization: `Bearer ${sameLengthWrong}`,
        }),
      );
      expect(crypto.timingSafeEqual).toHaveBeenCalledTimes(1);

      await expectInvalidExecutorToken(
        helper.verifyAuditReporter({
          authorization: `Bearer ${SHARED_TOKEN.slice(0, 10)}`,
        }),
      );
      await expectInvalidExecutorToken(
        helper.verifyAuditReporter({
          authorization: `Bearer ${SHARED_TOKEN}-extra`,
        }),
      );
    });

    it("fails closed when shared token is unconfigured or credentials are missing", async () => {
      const helper = new SandboxPolicyAuthHelper(
        makeConfigService({ "executor.sharedToken": "" }),
        makeSystemConfigService(null),
      );

      await expectInvalidExecutorToken(helper.verifyAuditReporter({}));
      await expectInvalidExecutorToken(
        helper.verifyAuditReporter({ authorization: "Bearer anything" }),
      );
    });
  });

  describe('Channel 2: per-executor row token (executors."tokenHash")', () => {
    it('queries executors with camelCase "tokenHash" and accepts matching bcrypt token', async () => {
      const rowToken = "per-executor-secret-token-xyz";
      const tokenHash = await bcrypt.hash(rowToken, 4);
      const { dataSource, query } = createStrictPgDataSource({
        executors: { [VALID_EXECUTOR_ID]: { tokenHash } },
      });

      const helper = new SandboxPolicyAuthHelper(
        makeConfigService({ "executor.sharedToken": SHARED_TOKEN }),
        makeSystemConfigService(null),
        dataSource,
      );

      const identity = await helper.verifyAuditReporter({
        executorTokenHeader: rowToken,
        executorId: VALID_EXECUTOR_ID,
      });

      expect(identity).toEqual({
        channel: "executor_row_token",
        executorId: VALID_EXECUTOR_ID,
      });
      expect(query).toHaveBeenCalledTimes(1);
      expect(query).toHaveBeenCalledWith(
        `SELECT "tokenHash" FROM "executors" WHERE "id" = $1 LIMIT 1`,
        [VALID_EXECUTOR_ID],
      );
    });

    it("rejects wrong per-executor token, null tokenHash, missing executor row, and non-UUID executorId", async () => {
      const tokenHash = await bcrypt.hash("real-row-token", 4);
      const missingExecutorId = "22222222-2222-4222-8222-222222222222";
      const nullHashExecutorId = "33333333-3333-4333-8333-333333333333";

      const { dataSource, query } = createStrictPgDataSource({
        executors: {
          [VALID_EXECUTOR_ID]: { tokenHash },
          [nullHashExecutorId]: { tokenHash: null },
        },
      });

      const helper = new SandboxPolicyAuthHelper(
        makeConfigService({ "executor.sharedToken": SHARED_TOKEN }),
        makeSystemConfigService(null),
        dataSource,
      );

      await expectInvalidExecutorToken(
        helper.verifyAuditReporter({
          executorTokenHeader: "wrong-row-token",
          executorId: VALID_EXECUTOR_ID,
        }),
      );

      await expectInvalidExecutorToken(
        helper.verifyAuditReporter({
          executorTokenHeader: "real-row-token",
          executorId: nullHashExecutorId,
        }),
      );

      await expectInvalidExecutorToken(
        helper.verifyAuditReporter({
          executorTokenHeader: "real-row-token",
          executorId: missingExecutorId,
        }),
      );

      query.mockClear();
      await expectInvalidExecutorToken(
        helper.verifyAuditReporter({
          executorTokenHeader: "real-row-token",
          executorId: "invalid-uuid",
        }),
      );
      expect(query).not.toHaveBeenCalled();
    });

    it("fails closed when dataSource is uninitialized or executors query throws", async () => {
      const rowToken = "per-executor-secret";
      const tokenHash = await bcrypt.hash(rowToken, 4);

      const uninit = createStrictPgDataSource(
        { executors: { [VALID_EXECUTOR_ID]: { tokenHash } } },
        { isInitialized: false },
      );
      const helperUninit = new SandboxPolicyAuthHelper(
        makeConfigService({}),
        makeSystemConfigService(null),
        uninit.dataSource,
      );
      await expectInvalidExecutorToken(
        helperUninit.verifyAuditReporter({
          executorTokenHeader: rowToken,
          executorId: VALID_EXECUTOR_ID,
        }),
      );
      expect(uninit.query).not.toHaveBeenCalled();

      const failing = createStrictPgDataSource({
        throwOnTable: "executors",
      });
      const helperFailing = new SandboxPolicyAuthHelper(
        makeConfigService({}),
        makeSystemConfigService(null),
        failing.dataSource,
      );
      await expectInvalidExecutorToken(
        helperFailing.verifyAuditReporter({
          executorTokenHeader: rowToken,
          executorId: VALID_EXECUTOR_ID,
        }),
      );
    });
  });

  describe("Channel 3: admin access JWT (users & refresh_tokens camelCase SQL + revocation/inactive)", () => {
    const signAdminJwt = (
      payload: Record<string, unknown>,
      options: jwt.SignOptions = { expiresIn: "15m" },
      secret = JWT_SECRET,
    ) => jwt.sign(payload, secret, options);

    it("queries users and refresh_tokens with exact camelCase columns and accepts active admin session", async () => {
      const { dataSource, query } = createStrictPgDataSource({
        users: {
          7: {
            id: 7,
            role: UserRole.ADMIN,
            isActive: true,
            sessionVersion: 3,
          },
        },
        refreshTokens: [
          { id: 901, jti: "sid-active-1", userId: 7, revoked: false },
        ],
      });

      const helper = new SandboxPolicyAuthHelper(
        makeConfigService({ "jwt.secret": JWT_SECRET }),
        makeSystemConfigService(null),
        dataSource,
      );

      const token = signAdminJwt({
        sub: 7,
        type: "access",
        ver: 3,
        sid: "sid-active-1",
      });

      const identity = await helper.verifyAuditReporter({
        authorization: `Bearer ${token}`,
      });

      expect(identity).toEqual({
        channel: "admin_jwt",
        adminUserId: 7,
      });
      expect(query).toHaveBeenNthCalledWith(
        1,
        `SELECT "id", "role", "isActive", "sessionVersion" FROM "users" WHERE "id" = $1 LIMIT 1`,
        [7],
      );
      expect(query).toHaveBeenNthCalledWith(
        2,
        `SELECT "id" FROM "refresh_tokens" WHERE "jti" = $1 AND "userId" = $2 AND "revoked" = $3 LIMIT 1`,
        ["sid-active-1", 7, false],
      );
    });

    it("accepts legacy admin access JWT without ver/sid claims without querying refresh_tokens", async () => {
      const { dataSource, query } = createStrictPgDataSource({
        users: {
          8: {
            id: 8,
            role: UserRole.ADMIN,
            isActive: true,
            sessionVersion: 0,
          },
        },
      });

      const helper = new SandboxPolicyAuthHelper(
        makeConfigService({ "jwt.secret": JWT_SECRET }),
        makeSystemConfigService(null),
        dataSource,
      );

      const token = signAdminJwt({ sub: 8, type: "access" });
      const identity = await helper.verifyAuditReporter({
        authorization: `Bearer ${token}`,
      });

      expect(identity).toEqual({ channel: "admin_jwt", adminUserId: 8 });
      expect(query).toHaveBeenCalledTimes(1);
      expect(query).toHaveBeenCalledWith(
        `SELECT "id", "role", "isActive", "sessionVersion" FROM "users" WHERE "id" = $1 LIMIT 1`,
        [8],
      );
    });

    it("rejects inactive admin account (isActive = false) without querying refresh_tokens", async () => {
      const { dataSource, query } = createStrictPgDataSource({
        users: {
          11: {
            id: 11,
            role: UserRole.ADMIN,
            isActive: false,
            sessionVersion: 2,
          },
        },
        refreshTokens: [{ id: 1, jti: "sid-11", userId: 11, revoked: false }],
      });

      const helper = new SandboxPolicyAuthHelper(
        makeConfigService({ "jwt.secret": JWT_SECRET }),
        makeSystemConfigService(null),
        dataSource,
      );

      const token = signAdminJwt({
        sub: 11,
        type: "access",
        ver: 2,
        sid: "sid-11",
      });

      await expectInvalidExecutorToken(
        helper.verifyAuditReporter({ authorization: `Bearer ${token}` }),
      );
      expect(query).toHaveBeenCalledTimes(1);
    });

    it("rejects admin JWT when sessionVersion has been bumped (logout/password change)", async () => {
      const { dataSource, query } = createStrictPgDataSource({
        users: {
          12: {
            id: 12,
            role: UserRole.ADMIN,
            isActive: true,
            sessionVersion: 5,
          },
        },
        refreshTokens: [{ id: 2, jti: "sid-12", userId: 12, revoked: false }],
      });

      const helper = new SandboxPolicyAuthHelper(
        makeConfigService({ "jwt.secret": JWT_SECRET }),
        makeSystemConfigService(null),
        dataSource,
      );

      const staleToken = signAdminJwt({
        sub: 12,
        type: "access",
        ver: 4,
        sid: "sid-12",
      });

      await expectInvalidExecutorToken(
        helper.verifyAuditReporter({ authorization: `Bearer ${staleToken}` }),
      );
      expect(query).toHaveBeenCalledTimes(1);
    });

    it("rejects admin JWT when refresh_tokens row for sid is revoked or missing", async () => {
      const { dataSource, query } = createStrictPgDataSource({
        users: {
          13: {
            id: 13,
            role: UserRole.ADMIN,
            isActive: true,
            sessionVersion: 1,
          },
        },
        refreshTokens: [
          { id: 3, jti: "sid-revoked", userId: 13, revoked: true },
        ],
      });

      const helper = new SandboxPolicyAuthHelper(
        makeConfigService({ "jwt.secret": JWT_SECRET }),
        makeSystemConfigService(null),
        dataSource,
      );

      const revokedToken = signAdminJwt({
        sub: 13,
        type: "access",
        ver: 1,
        sid: "sid-revoked",
      });

      await expectInvalidExecutorToken(
        helper.verifyAuditReporter({ authorization: `Bearer ${revokedToken}` }),
      );
      expect(query).toHaveBeenCalledTimes(2);
      expect(query).toHaveBeenNthCalledWith(
        2,
        `SELECT "id" FROM "refresh_tokens" WHERE "jti" = $1 AND "userId" = $2 AND "revoked" = $3 LIMIT 1`,
        ["sid-revoked", 13, false],
      );

      const missingSidToken = signAdminJwt({
        sub: 13,
        type: "access",
        ver: 1,
        sid: "sid-unknown",
      });
      await expectInvalidExecutorToken(
        helper.verifyAuditReporter({
          authorization: `Bearer ${missingSidToken}`,
        }),
      );
    });

    it("rejects non-admin user role, non-access token type, expired/wrong-secret JWT, and X-Executor-Token JWT", async () => {
      const { dataSource, query } = createStrictPgDataSource({
        users: {
          20: {
            id: 20,
            role: UserRole.USER,
            isActive: true,
            sessionVersion: 0,
          },
          21: {
            id: 21,
            role: UserRole.ADMIN,
            isActive: true,
            sessionVersion: 0,
          },
        },
        refreshTokens: [
          { id: 20, jti: "sid-20", userId: 20, revoked: false },
          { id: 21, jti: "sid-21", userId: 21, revoked: false },
        ],
      });

      const helper = new SandboxPolicyAuthHelper(
        makeConfigService({ "jwt.secret": JWT_SECRET }),
        makeSystemConfigService(null),
        dataSource,
      );

      // Non-admin role
      const normalUserJwt = signAdminJwt({
        sub: 20,
        type: "access",
        ver: 0,
        sid: "sid-20",
      });
      await expectInvalidExecutorToken(
        helper.verifyAuditReporter({
          authorization: `Bearer ${normalUserJwt}`,
        }),
      );

      // Wrong token type (refresh / sse_ticket)
      const refreshJwt = signAdminJwt({ sub: 21, type: "refresh" });
      await expectInvalidExecutorToken(
        helper.verifyAuditReporter({ authorization: `Bearer ${refreshJwt}` }),
      );

      // Non-integer sub
      const floatSubJwt = signAdminJwt({ sub: 21.5, type: "access" });
      query.mockClear();
      await expectInvalidExecutorToken(
        helper.verifyAuditReporter({ authorization: `Bearer ${floatSubJwt}` }),
      );
      expect(query).not.toHaveBeenCalled();

      // Expired token
      const expiredJwt = signAdminJwt(
        { sub: 21, type: "access", ver: 0, sid: "sid-21" },
        { expiresIn: -10 },
      );
      await expectInvalidExecutorToken(
        helper.verifyAuditReporter({ authorization: `Bearer ${expiredJwt}` }),
      );

      // Wrong signing secret
      const wrongSecretJwt = signAdminJwt(
        { sub: 21, type: "access", ver: 0, sid: "sid-21" },
        { expiresIn: "15m" },
        "another-secret",
      );
      await expectInvalidExecutorToken(
        helper.verifyAuditReporter({
          authorization: `Bearer ${wrongSecretJwt}`,
        }),
      );

      // Admin JWT passed via X-Executor-Token (not Authorization: Bearer) must be rejected
      const validAdminJwt = signAdminJwt({
        sub: 21,
        type: "access",
        ver: 0,
        sid: "sid-21",
      });
      await expectInvalidExecutorToken(
        helper.verifyAuditReporter({ executorTokenHeader: validAdminJwt }),
      );
    });

    it("fails closed when users or refresh_tokens DB query throws", async () => {
      const token = signAdminJwt({
        sub: 30,
        type: "access",
        ver: 0,
        sid: "sid-30",
      });

      const failUsers = createStrictPgDataSource({ throwOnTable: "users" });
      const helperUsers = new SandboxPolicyAuthHelper(
        makeConfigService({ "jwt.secret": JWT_SECRET }),
        makeSystemConfigService(null),
        failUsers.dataSource,
      );
      await expectInvalidExecutorToken(
        helperUsers.verifyAuditReporter({ authorization: `Bearer ${token}` }),
      );

      const failRefresh = createStrictPgDataSource({
        users: {
          30: {
            id: 30,
            role: UserRole.ADMIN,
            isActive: true,
            sessionVersion: 0,
          },
        },
        throwOnTable: "refresh_tokens",
      });
      const helperRefresh = new SandboxPolicyAuthHelper(
        makeConfigService({ "jwt.secret": JWT_SECRET }),
        makeSystemConfigService(null),
        failRefresh.dataSource,
      );
      await expectInvalidExecutorToken(
        helperRefresh.verifyAuditReporter({
          authorization: `Bearer ${token}`,
        }),
      );
    });
  });
});
