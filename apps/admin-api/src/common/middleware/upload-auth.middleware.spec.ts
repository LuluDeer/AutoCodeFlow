import {
  createUploadAuthMiddleware,
  isPublicUploadPath,
} from "./upload-auth.middleware";
import * as jwt from "jsonwebtoken";

const SECRET = "test-secret-key-at-least-32-characters!";

const makeDeps = (overrides: Record<string, unknown> = {}) => {
  const configValues: Record<string, unknown> = {
    "jwt.secret": SECRET,
    "executor.sharedToken": "executor-shared-token",
    ...overrides,
  };
  const configService = { get: (key: string) => configValues[key] };
  const systemConfigService = {
    findOne: jest.fn().mockRejectedValue(new Error("not found")),
  };
  const usersService = {
    findByIdOrNull: jest.fn().mockResolvedValue({
      id: 1,
      username: "admin",
      isActive: true,
      sessionVersion: 1,
    }),
    // R37 F-C2：validate 的 sid 检查从 UsersService 解析其已注入的仓库。
    refreshTokenRepository: {
      findOne: jest.fn().mockResolvedValue({ id: 12 }),
    },
  };
  return { configService, systemConfigService, usersService };
};

const makeMw = (overrides: Record<string, unknown> = {}) => {
  const deps = makeDeps(overrides);
  const mw = createUploadAuthMiddleware(
    deps.configService as any,
    deps.systemConfigService as any,
    [],
    deps.usersService as any,
  );
  return { mw, deps };
};

const makeRes = () => {
  const res: any = {
    statusCode: undefined,
    body: undefined,
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockImplementation((payload) => {
      res.body = payload;
    }),
  };
  return res;
};

const makeReq = (
  opts: {
    path?: string;
    authorization?: string;
    method?: string;
    originalUrl?: string;
  } = {},
) =>
  ({
    method: opts.method ?? "GET",
    path: opts.path ?? "/packages/app_123.zip",
    originalUrl:
      opts.originalUrl ?? `/uploads${opts.path ?? "/packages/app_123.zip"}`,
    headers: opts.authorization
      ? { authorization: opts.authorization }
      : ({} as Record<string, string>),
  }) as any;

describe("upload-auth.middleware (ARCH-002)", () => {
  describe("isPublicUploadPath", () => {
    it("matches exact prefix and sub-paths, ignoring leading slashes", () => {
      expect(isPublicUploadPath("/public/file.zip", ["public"])).toBe(true);
      expect(isPublicUploadPath("public/file.zip", ["/public/"])).toBe(true);
      expect(isPublicUploadPath("/public", ["public"])).toBe(true);
    });

    it("does not match other prefixes or look-alike names", () => {
      expect(isPublicUploadPath("/packages/file.zip", ["public"])).toBe(false);
      expect(isPublicUploadPath("/publicized/file.zip", ["public"])).toBe(
        false,
      );
    });

    it("is empty by default (fail closed — no anonymous uploads path)", () => {
      expect(isPublicUploadPath("/anything.zip")).toBe(false);
    });
  });

  describe("createUploadAuthMiddleware", () => {
    it("allows requests with a valid access JWT", async () => {
      const token = jwt.sign(
        { sub: 1, username: "admin", type: "access" },
        SECRET,
        {
          expiresIn: "5m",
        },
      );
      const { mw } = makeMw();
      const next = jest.fn();
      await mw(makeReq({ authorization: `Bearer ${token}` }), makeRes(), next);
      expect(next).toHaveBeenCalledTimes(1);
    });

    it("rejects JWTs without the access type marker (SEC-001 parity)", async () => {
      const token = jwt.sign({ sub: 1, username: "admin" }, SECRET, {
        expiresIn: "5m",
      });
      const { mw } = makeMw();
      const next = jest.fn();
      const res = makeRes();
      await mw(makeReq({ authorization: `Bearer ${token}` }), res, next);
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
    });

    it("rejects expired or tampered JWTs without falling through to 500", async () => {
      const token = jwt.sign({ sub: 1, type: "access" }, SECRET, {
        expiresIn: "-10s",
      });
      const { mw } = makeMw();
      const next = jest.fn();
      const res = makeRes();
      await mw(makeReq({ authorization: `Bearer ${token}` }), res, next);
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
    });

    it("allows requests with the executor shared token", async () => {
      const { mw } = makeMw();
      const next = jest.fn();
      await mw(
        makeReq({ authorization: "Bearer executor-shared-token" }),
        makeRes(),
        next,
      );
      expect(next).toHaveBeenCalledTimes(1);
    });

    it("rejects missing/invalid credentials with 401", async () => {
      const { mw } = makeMw();
      const next = jest.fn();
      const res = makeRes();
      await mw(makeReq(), res, next);
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.body.message).toMatch(/uploads require/i);

      const next2 = jest.fn();
      const res2 = makeRes();
      await mw(makeReq({ authorization: "Bearer wrong-token" }), res2, next2);
      expect(next2).not.toHaveBeenCalled();
      expect(res2.status).toHaveBeenCalledWith(401);
    });

    it("serves whitelisted public sub-paths without any credentials", async () => {
      const deps = makeDeps();
      const mw = createUploadAuthMiddleware(
        deps.configService as any,
        deps.systemConfigService as any,
        ["public"],
        deps.usersService as any,
      );
      const next = jest.fn();
      await mw(makeReq({ path: "/public/receipt.txt" }), makeRes(), next);
      expect(next).toHaveBeenCalledTimes(1);
    });

    // SEC-02: 会话撤销/停用复核——与 JwtStrategy.validate 同源语义。
    it("rejects JWT after sessionVersion bump (logout / password change)", async () => {
      const token = jwt.sign(
        { sub: 1, username: "admin", type: "access", ver: 1 },
        SECRET,
        { expiresIn: "5m" },
      );
      const { mw, deps } = makeMw();
      deps.usersService.findByIdOrNull.mockResolvedValue({
        id: 1,
        username: "admin",
        isActive: true,
        sessionVersion: 2, // 已 bump：令牌签发后登出/改密
      });
      const next = jest.fn();
      const res = makeRes();
      await mw(makeReq({ authorization: `Bearer ${token}` }), res, next);
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
    });

    it("rejects JWT for a disabled account", async () => {
      const token = jwt.sign(
        { sub: 1, username: "admin", type: "access", ver: 1 },
        SECRET,
        { expiresIn: "5m" },
      );
      const { mw, deps } = makeMw();
      deps.usersService.findByIdOrNull.mockResolvedValue({
        id: 1,
        username: "admin",
        isActive: false,
        sessionVersion: 1,
      });
      const next = jest.fn();
      const res = makeRes();
      await mw(makeReq({ authorization: `Bearer ${token}` }), res, next);
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
    });

    it("rejects JWT for a deleted user", async () => {
      const token = jwt.sign(
        { sub: 1, username: "admin", type: "access", ver: 1 },
        SECRET,
        { expiresIn: "5m" },
      );
      const { mw, deps } = makeMw();
      deps.usersService.findByIdOrNull.mockResolvedValue(null);
      const next = jest.fn();
      const res = makeRes();
      await mw(makeReq({ authorization: `Bearer ${token}` }), res, next);
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
    });

    it("allows JWT whose ver matches the current sessionVersion", async () => {
      const token = jwt.sign(
        { sub: 1, username: "admin", type: "access", ver: 1 },
        SECRET,
        { expiresIn: "5m" },
      );
      const { mw } = makeMw();
      const next = jest.fn();
      await mw(makeReq({ authorization: `Bearer ${token}` }), makeRes(), next);
      expect(next).toHaveBeenCalledTimes(1);
    });

    // ─── R37 F-C2：/uploads 的 JWT 面与 JwtStrategy 共用 sid 吊销判定 ──────
    it("rejects an access JWT whose sid maps to a revoked refresh row", async () => {
      const token = jwt.sign(
        {
          sub: 1,
          username: "admin",
          type: "access",
          sid: "sid-revoked",
          ver: 1,
        },
        SECRET,
        { expiresIn: "5m" },
      );
      const { mw, deps } = makeMw();
      deps.usersService.refreshTokenRepository.findOne.mockResolvedValue(null);
      const next = jest.fn();
      const res = makeRes();
      await mw(makeReq({ authorization: `Bearer ${token}` }), res, next);
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
      expect(
        deps.usersService.refreshTokenRepository.findOne,
      ).toHaveBeenCalledWith({
        where: { jti: "sid-revoked", userId: 1, revoked: false },
        select: { id: true },
      });
    });

    it("allows a non-revoked sid, and legacy tokens without sid skip the refresh lookup", async () => {
      const liveToken = jwt.sign(
        {
          sub: 1,
          username: "admin",
          type: "access",
          sid: "sid-live",
          ver: 1,
        },
        SECRET,
        { expiresIn: "5m" },
      );
      const { mw, deps } = makeMw();
      const next = jest.fn();
      await mw(
        makeReq({ authorization: `Bearer ${liveToken}` }),
        makeRes(),
        next,
      );
      expect(next).toHaveBeenCalledTimes(1);
      expect(
        deps.usersService.refreshTokenRepository.findOne,
      ).toHaveBeenCalledWith({
        where: { jti: "sid-live", userId: 1, revoked: false },
        select: { id: true },
      });

      const legacyToken = jwt.sign(
        { sub: 1, username: "admin", type: "access", ver: 1 },
        SECRET,
        { expiresIn: "5m" },
      );
      deps.usersService.refreshTokenRepository.findOne.mockClear();
      const next2 = jest.fn();
      await mw(
        makeReq({ authorization: `Bearer ${legacyToken}` }),
        makeRes(),
        next2,
      );
      expect(next2).toHaveBeenCalledTimes(1);
      expect(
        deps.usersService.refreshTokenRepository.findOne,
      ).not.toHaveBeenCalled();
    });

    it("fail-closed: no refresh lookup wiring → rejects access JWT with sid", async () => {
      const token = jwt.sign(
        { sub: 1, username: "admin", type: "access", sid: "sid-any", ver: 1 },
        SECRET,
        { expiresIn: "5m" },
      );
      const deps = makeDeps();
      delete (deps.usersService as any).refreshTokenRepository;
      const mw = createUploadAuthMiddleware(
        deps.configService as any,
        deps.systemConfigService as any,
        [],
        deps.usersService as any,
      );
      const next = jest.fn();
      const res = makeRes();
      await mw(makeReq({ authorization: `Bearer ${token}` }), res, next);
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
    });
  });
});
