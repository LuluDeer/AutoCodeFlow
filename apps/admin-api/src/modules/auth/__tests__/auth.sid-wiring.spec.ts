import { UnauthorizedException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { ConfigService } from "@nestjs/config";
import { JwtStrategy } from "../strategies/jwt.strategy";
import { AuthService } from "../auth.service";
import { AuthController } from "../auth.controller";
import { UsersService } from "../../users/users.service";
import { AuditService } from "../../audit/audit.service";

/**
 * A-2（R3-A 审计）: sid 断链接线专项——真实 validate → controller → service
 * 链路。既有 auth.totp-sessions.spec 只在 service 层直传 sid（listSessions(1,
 * "jti-b")），覆盖不了「validate 返回值丢 sid → req.user.sid 恒 null →
 * revoke-others 恒走 revokeAllForUser（把当前设备也登出）」的断链形态。
 *
 * 本文件把三段真件接起来：
 *   JwtStrategy.validate(payload) ── req.user ──▶ AuthController
 *     ── sidOf(req) ──▶ AuthService.revokeOtherSessions / listSessions
 * 断言当前会话（sid 对应行）在两条路径下都被**保留**而非误杀。
 */

const SESSION_JTI = "jti-current-device";
const OTHER_JTI = "jti-other-device";

describe("A-2 sid 断链接线（validate → controller → service）", () => {
  let usersService: {
    findById: jest.Mock;
    findByIdOrNull: jest.Mock;
    bumpSessionVersion: jest.Mock;
  };
  let jwtService: { sign: jest.Mock; verify: jest.Mock };
  let configService: { get: jest.Mock };
  let refreshTokenRepo: Record<string, jest.Mock>;
  let strategy: JwtStrategy;
  let controller: AuthController;

  beforeEach(() => {
    usersService = {
      findById: jest.fn(),
      findByIdOrNull: jest.fn().mockResolvedValue({
        id: 1,
        username: "alice",
        isActive: true,
        sessionVersion: 0,
      }),
      bumpSessionVersion: jest.fn().mockResolvedValue(undefined),
    };
    jwtService = {
      sign: jest.fn().mockReturnValue("signed"),
      verify: jest.fn(),
    };
    configService = { get: jest.fn().mockReturnValue("secret") };
    refreshTokenRepo = {
      // R37 F-C2：access 带 sid 时 validate 会查未吊销的 refresh 行。
      // 默认夹具：当前会话 SESSION_JTI 的 refresh 行有效；其它 sid 查不到。
      findOne: jest.fn(async (opts: any) => {
        const w = opts?.where ?? {};
        return w.jti === SESSION_JTI && w.userId === 1 && w.revoked === false
          ? { id: 12, jti: SESSION_JTI, userId: 1, revoked: false }
          : null;
      }),
      save: jest.fn(),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      delete: jest.fn(),
      create: jest.fn((d) => d),
      find: jest.fn().mockResolvedValue([]),
      createQueryBuilder: jest.fn(),
    };
    strategy = new JwtStrategy(
      configService as unknown as ConfigService,
      usersService as unknown as UsersService,
      refreshTokenRepo as never,
    );
    const authService = new AuthService(
      usersService as unknown as UsersService,
      jwtService as unknown as JwtService,
      configService as unknown as ConfigService,
      refreshTokenRepo as never,
      // ARCH-31: cron Leader 门禁缺席 → null → 门禁不生效（单测装配先例）
      null,
    );
    controller = new AuthController(authService, {
      log: jest.fn().mockResolvedValue(undefined),
    } as unknown as AuditService);
  });

  const makeReq = (user: unknown) =>
    ({ headers: {}, ip: "127.0.0.1", user }) as never;

  /**
   * SEC-SSE-TICKET（审计 P1-2）：validate 以 `passReqToCallback: true` 形态
   * 接收 (req, payload)。本套件只走 access 令牌，REQ 落在普通 REST 路径上
   * 即可（路径门对 access 类型不生效）。
   */
  const REQ = { headers: {}, originalUrl: "/api/auth/sessions" } as never;

  it("真实 validate 产出带 sid 的主体 → revoke-others 保留当前会话（jti != sid）", async () => {
    // ① 真实 JwtStrategy.validate —— sid claim 必须出现在返回主体上
    const principal = await strategy.validate(REQ, {
      sub: 1,
      username: "alice",
      type: "access",
      sid: SESSION_JTI,
      ver: 0,
    });
    expect((principal as { sid?: string }).sid).toBe(SESSION_JTI);

    // ② 真实 controller.revokeOtherSessions —— sidOf(req) 读 req.user.sid
    const qb = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 2 }),
    };
    refreshTokenRepo.createQueryBuilder.mockReturnValue(qb);

    const result = await controller.revokeOtherSessions(
      principal as never,
      makeReq(principal),
    );

    expect(result).toEqual({ revoked: 2 });
    // WHERE 条件排除当前 sid ⇒ 当前会话行不被吊销（「保留当前设备」的落点）
    expect(qb.where).toHaveBeenCalledWith(
      '"userId" = :userId AND "revoked" = false AND "jti" != :sid',
      { userId: 1, sid: SESSION_JTI },
    );
    // 不得退化为 revokeAllForUser（bump + 全量吊销 = 当前设备也被登出）
    expect(refreshTokenRepo.update).not.toHaveBeenCalled();
    expect(usersService.bumpSessionVersion).not.toHaveBeenCalled();
  });

  it("真实 listSessions 接线：sid 透传后当前行被标记 current=true", async () => {
    const principal = await strategy.validate(REQ, {
      sub: 1,
      username: "alice",
      type: "access",
      sid: SESSION_JTI,
      ver: 0,
    });
    refreshTokenRepo.find.mockResolvedValue([
      {
        id: 11,
        jti: OTHER_JTI,
        createdAt: new Date(),
        expiresAt: null,
        revoked: false,
        userAgent: null,
        ip: null,
      },
      {
        id: 12,
        jti: SESSION_JTI,
        createdAt: new Date(),
        expiresAt: null,
        revoked: false,
        userAgent: null,
        ip: null,
      },
    ]);

    const rows = (await controller.listSessions(
      principal as never,
      makeReq(principal),
    )) as Array<{ id: number; current: boolean }>;

    expect(rows.find((r) => r.id === 11)).toMatchObject({ current: false });
    expect(rows.find((r) => r.id === 12)).toMatchObject({ current: true });
  });

  it("回归守卫：无 sid 的存量令牌仍 fail-safe（revoke-others 退化为全量吊销）", async () => {
    const principal = await strategy.validate(REQ, {
      sub: 1,
      username: "alice",
      type: "access",
      ver: 0,
    });
    expect((principal as { sid?: string }).sid).toBeUndefined();

    await controller.revokeOtherSessions(
      principal as never,
      makeReq(principal),
    );

    expect(refreshTokenRepo.update).toHaveBeenCalledWith(
      { userId: 1, revoked: false },
      { revoked: true },
    );
    expect(refreshTokenRepo.createQueryBuilder).not.toHaveBeenCalled();
  });

  it("validate 的会话版本门在本链路上仍然生效（ver 失配 401）", async () => {
    usersService.findByIdOrNull.mockResolvedValue({
      id: 1,
      username: "alice",
      isActive: true,
      sessionVersion: 5,
    });
    await expect(
      strategy.validate(REQ, {
        sub: 1,
        username: "alice",
        type: "access",
        sid: SESSION_JTI,
        ver: 0,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  // ─── R37 F-C2（R36 AUDIT-CONTROL C2）：撤销会话 → access 立即失效 ────────
  describe("C2: revokeSession / revokeOtherSessions 后 access 立即失效", () => {
    type Row = { id: number; jti: string; userId: number; revoked: boolean };

    /** 用内存行模拟 refresh_tokens：validate 的 findOne 与 revoke 的 update 同源。 */
    const useStatefulRefreshRows = (): Row[] => {
      const rows: Row[] = [
        { id: 11, jti: OTHER_JTI, userId: 1, revoked: false },
        { id: 12, jti: SESSION_JTI, userId: 1, revoked: false },
      ];
      refreshTokenRepo.findOne.mockImplementation(async (opts: any) => {
        const w = opts?.where ?? {};
        return (
          rows.find(
            (r) =>
              r.jti === w.jti &&
              r.userId === w.userId &&
              (w.revoked === undefined || r.revoked === w.revoked),
          ) ?? null
        );
      });
      refreshTokenRepo.update.mockImplementation(async (criteria: any) => {
        let affected = 0;
        for (const r of rows) {
          if (
            (criteria.id === undefined || r.id === criteria.id) &&
            (criteria.userId === undefined || r.userId === criteria.userId) &&
            (criteria.revoked === undefined || r.revoked === criteria.revoked)
          ) {
            r.revoked = true;
            affected += 1;
          }
        }
        return { affected };
      });
      refreshTokenRepo.createQueryBuilder.mockImplementation(() => {
        let currentSid: string | null = null;
        const qb = {
          update: jest.fn().mockReturnThis(),
          set: jest.fn().mockReturnThis(),
          where: jest.fn((_sql: string, params: any) => {
            currentSid = params?.sid ?? null;
            return qb;
          }),
          execute: jest.fn(async () => {
            let affected = 0;
            for (const r of rows) {
              if (r.userId === 1 && !r.revoked && r.jti !== currentSid) {
                r.revoked = true;
                affected += 1;
              }
            }
            return { affected };
          }),
        };
        return qb;
      });
      return rows;
    };

    const accessPayload = (sid: string) => ({
      sub: 1,
      username: "alice",
      type: "access",
      sid,
      ver: 0,
    });

    it("revokeSession 后该会话 access 401，另一会话 access 仍通过", async () => {
      const rows = useStatefulRefreshRows();
      await expect(
        strategy.validate(REQ, accessPayload(SESSION_JTI)),
      ).resolves.toMatchObject({ sid: SESSION_JTI });
      await expect(
        strategy.validate(REQ, accessPayload(OTHER_JTI)),
      ).resolves.toMatchObject({ sid: OTHER_JTI });

      const principal = await strategy.validate(
        REQ,
        accessPayload(SESSION_JTI),
      );
      await controller.revokeSession(
        12,
        principal as never,
        makeReq(principal),
      );

      await expect(
        strategy.validate(REQ, accessPayload(SESSION_JTI)),
      ).rejects.toMatchObject({ errorCode: "SESSION_REVOKED", status: 401 });
      await expect(
        strategy.validate(REQ, accessPayload(OTHER_JTI)),
      ).resolves.toMatchObject({ id: 1, sid: OTHER_JTI });
      expect(rows.find((r) => r.id === 12)?.revoked).toBe(true);
      expect(rows.find((r) => r.id === 11)?.revoked).toBe(false);
    });

    it("revokeOtherSessions 后其他设备 access 401，当前会话 access 仍通过", async () => {
      const rows = useStatefulRefreshRows();
      const principal = await strategy.validate(
        REQ,
        accessPayload(SESSION_JTI),
      );

      const result = await controller.revokeOtherSessions(
        principal as never,
        makeReq(principal),
      );

      expect(result).toEqual({ revoked: 1 });
      await expect(
        strategy.validate(REQ, accessPayload(SESSION_JTI)),
      ).resolves.toMatchObject({ id: 1, sid: SESSION_JTI });
      await expect(
        strategy.validate(REQ, accessPayload(OTHER_JTI)),
      ).rejects.toMatchObject({ errorCode: "SESSION_REVOKED", status: 401 });
      expect(rows.find((r) => r.id === 11)?.revoked).toBe(true);
      expect(rows.find((r) => r.id === 12)?.revoked).toBe(false);
    });
  });
});
