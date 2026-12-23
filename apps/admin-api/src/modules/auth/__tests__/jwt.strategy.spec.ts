import type { Request } from "express";
import { NotFoundException, UnauthorizedException } from "@nestjs/common";
import {
  extractJwtFromRequest,
  JwtStrategy,
  SSE_TICKET_PARAM,
} from "../strategies/jwt.strategy";
// PLAN-SECURITY-HARDENING §2.2：票据被拒计数的断言缝
import {
  getRuntimeCountersSnapshot,
  resetRuntimeMetrics,
} from "../../metrics/runtime-metrics-entry";

/**
 * A5: EventSource cannot send Authorization headers, so the SSE streams carry a
 * short-lived ticket as ?ticket=... (previously a 15-minute access token via
 * ?access_token= — that channel is deliberately GONE, see the "revoked legacy
 * channel" cases at the end of this block). The extractor must accept a query
 * ticket ONLY on the stream paths and fall back to the bearer header elsewhere.
 */
const makeReq = (partial: Partial<Record<string, any>>): Request =>
  partial as unknown as Request;

const STREAM_PATH = "/api/tasks/some-task-id/executions/exec-1/logs/stream";

/**
 * SEC-SSE-TICKET（审计 P1-2）：validate 现在以 `passReqToCallback: true` 形态
 * 接收 (req, payload)——「票据只在三条 stream 路径上有效」这条约束必须在
 * validate 里按请求路径复核。默认 REQ 落在一个**普通 REST 路径**（对 access
 * 令牌无影响；对 sse_ticket 会被拒），需要放行票据的用例显式传 STREAM_REQ。
 */
const REQ = makeReq({ headers: {}, originalUrl: "/api/users/1" });
const STREAM_REQ = makeReq({
  headers: {},
  originalUrl: `${STREAM_PATH}?ticket=t`,
  query: { [SSE_TICKET_PARAM]: "t" },
});

describe("jwt.strategy — extractJwtFromRequest (A5 SSE ticket)", () => {
  afterEach(() => {
    delete process.env.NODE_ENV;
  });

  it("extracts the ticket from the query on a /logs/stream path", () => {
    const req = makeReq({
      headers: {},
      originalUrl: `${STREAM_PATH}?ticket=jwt-value`,
      query: { [SSE_TICKET_PARAM]: "jwt-value" },
    });
    expect(extractJwtFromRequest(req)).toBe("jwt-value");
  });

  it("extracts the ticket when the URL is path-only (query parsed off by passport)", () => {
    const req = makeReq({
      headers: {},
      originalUrl: STREAM_PATH,
      url: STREAM_PATH,
      query: { [SSE_TICKET_PARAM]: "jwt-value" },
    });
    expect(extractJwtFromRequest(req)).toBe("jwt-value");
  });

  it("rejects query token on non-stream paths (returns null without Authorization header)", () => {
    const req = makeReq({
      headers: {},
      originalUrl: "/api/tasks?ticket=jwt-value",
      query: { [SSE_TICKET_PARAM]: "jwt-value" },
    });
    expect(extractJwtFromRequest(req)).toBeNull();
  });

  it("rejects query token on nested task-detail paths", () => {
    const req = makeReq({
      headers: {},
      originalUrl: "/api/tasks/abc/executions?ticket=jwt-value",
      query: { [SSE_TICKET_PARAM]: "jwt-value" },
    });
    expect(extractJwtFromRequest(req)).toBeNull();
  });

  it("does not treat a stream-looking query value on a plain GET as stream access when path differs", () => {
    // /logs/streaming does NOT end with /logs/stream
    const req = makeReq({
      headers: {},
      originalUrl: "/api/tasks/a/executions/b/logs/streaming?ticket=x",
      query: { [SSE_TICKET_PARAM]: "x" },
    });
    expect(extractJwtFromRequest(req)).toBeNull();
  });

  it("prefers the Authorization bearer header over the query parameter", () => {
    const req = makeReq({
      headers: { authorization: "Bearer header-token" },
      originalUrl: `${STREAM_PATH}?ticket=query-token`,
      query: { [SSE_TICKET_PARAM]: "query-token" },
    });
    expect(extractJwtFromRequest(req)).toBe("header-token");
  });

  it("returns null when neither header nor (on stream paths) a non-empty query token is present", () => {
    const req = makeReq({
      headers: {},
      originalUrl: STREAM_PATH,
      query: {},
    });
    expect(extractJwtFromRequest(req)).toBeNull();
  });

  it("ignores a non-string query value", () => {
    const req = makeReq({
      headers: {},
      originalUrl: STREAM_PATH,
      query: { [SSE_TICKET_PARAM]: ["array"] },
    });
    expect(extractJwtFromRequest(req)).toBeNull();
  });

  it("does not throw on a request without url/originalUrl", () => {
    const req = makeReq({ headers: {} });
    expect(extractJwtFromRequest(req)).toBeNull();
  });

  // FEAT-16：/executions/stream（执行列表终态推送流）加入 query-token 白名单
  it("accepts the ticket on the /executions/stream SSE path (FEAT-16)", () => {
    const req = makeReq({
      headers: {},
      originalUrl: "/api/executions/stream?ticket=jwt-value",
      query: { [SSE_TICKET_PARAM]: "jwt-value" },
    });
    expect(extractJwtFromRequest(req)).toBe("jwt-value");
  });

  it("still rejects query token on other /executions subpaths", () => {
    const req = makeReq({
      headers: {},
      originalUrl: "/api/executions/all?ticket=jwt-value",
      query: { [SSE_TICKET_PARAM]: "jwt-value" },
    });
    expect(extractJwtFromRequest(req)).toBeNull();
  });

  // ─── A5 的关键反证：旧泄漏通道必须真的关掉 ─────────────────────────────
  // 若有人把 `access_token` 加回查询串白名单，它就会重新成为「15 分钟全权
  // 令牌进 nginx access log」的通道——以下两例必须因此转红。
  it("A5: 旧的 ?access_token= 通道已撤销（stream 路径上也不再接受）", () => {
    const req = makeReq({
      headers: {},
      originalUrl: `${STREAM_PATH}?access_token=jwt-value`,
      query: { access_token: "jwt-value" },
    });
    expect(extractJwtFromRequest(req)).toBeNull();
  });

  it("A5: 非 stream 路径上的 ?access_token= 同样拒绝（双保险）", () => {
    const req = makeReq({
      headers: {},
      originalUrl: "/api/tasks?access_token=jwt-value",
      query: { access_token: "jwt-value" },
    });
    expect(extractJwtFromRequest(req)).toBeNull();
  });
});

// ─── WIKI-AUTH-REVOC: 会话版本校验（validate） ─────────────────────────────
// ver 是签发时刻 sessionVersion 的快照；logout/改密会把库中版本原子 +1，
// 快照失配即「会话已撤销」。存量旧令牌无 ver claim → 兼容放行。
describe("jwt.strategy — validate 会话版本（WIKI-AUTH-REVOC）", () => {
  const buildStrategy = () => {
    // R-04: validate 消费 findByIdOrNull（null = 用户已删除）——mock 同时
    // 保留 findById 并令其抛 404：若实现回退到 findById，用例会以
    // NotFoundException（404）而非 UnauthorizedException（401）失败，
    // 精确钉住「401 而非 404」的存在性泄漏语义。
    const usersService = {
      findById: jest.fn().mockImplementation((id: number) => {
        throw new NotFoundException(`User #${id} not found`);
      }),
      findByIdOrNull: jest.fn(),
    };
    const configService = {
      get: jest.fn().mockReturnValue("unit-test-secret"),
    };
    const refreshTokenRepo = { findOne: jest.fn() };
    const strategy = new JwtStrategy(
      configService as never,
      usersService as never,
      refreshTokenRepo as never,
    );
    return { strategy, usersService, refreshTokenRepo };
  };

  const activeUser = (sessionVersion: number) => ({
    id: 1,
    username: "alice",
    isActive: true,
    sessionVersion,
  });

  it("ver 与库中 sessionVersion 匹配 → 放行", async () => {
    const { strategy, usersService } = buildStrategy();
    usersService.findByIdOrNull.mockResolvedValue(activeUser(3) as never);

    await expect(
      strategy.validate(REQ, {
        sub: 1,
        username: "alice",
        type: "access",
        ver: 3,
      }),
    ).resolves.toMatchObject({ id: 1, sessionVersion: 3 });
  });

  it("ver 与库中 sessionVersion 不匹配（logout/改密后）→ 401 Session has been revoked", async () => {
    const { strategy, usersService } = buildStrategy();
    usersService.findByIdOrNull.mockResolvedValue(activeUser(4) as never);

    await expect(
      strategy.validate(REQ, {
        sub: 1,
        username: "alice",
        type: "access",
        ver: 3,
      }),
    ).rejects.toThrow(new UnauthorizedException("会话已被吊销"));
  });

  // R32-A4（审计轴 2「撤销传播 / 多实例」）：会话撤销的传播**不依赖广播**，
  // 因为 validate 每次都现读 users 行（无进程内用户/版本缓存，也没有本地
  // 撤销名单）——A 实例 logout 或改密 bump sessionVersion 后，B 实例上的
  // 下一次请求立刻失配。对照 executor 令牌那套「进程内缓存 + evict + Redis
  // broadcast」两件套：那套是缓存逼出来的，凭据面不该为了性能把它引进来。
  // 本例钉住两个属性：① 同一 strategy 实例连续两次 validate 不复用上一次的
  // 用户行；② 唯一失效信号来自库中值（加缓存即为红）。
  it("多实例撤销传播：同一实例第二次 validate 现读库，见到 bump 后的版本 → 401（无缓存）", async () => {
    const { strategy, usersService } = buildStrategy();
    usersService.findByIdOrNull
      .mockResolvedValueOnce(activeUser(3) as never)
      .mockResolvedValueOnce(activeUser(4) as never);
    const payload = {
      sub: 1,
      username: "alice",
      type: "access",
      ver: 3,
    };

    await expect(strategy.validate(REQ, payload)).resolves.toMatchObject({
      id: 1,
    });
    await expect(strategy.validate(REQ, payload)).rejects.toThrow(
      new UnauthorizedException("会话已被吊销"),
    );
    expect(usersService.findByIdOrNull).toHaveBeenCalledTimes(2);
  });

  it("无 ver claim 的存量旧令牌 → 兼容放行（到期自然失效，不被新逻辑立即打死）", async () => {
    const { strategy, usersService } = buildStrategy();
    usersService.findByIdOrNull.mockResolvedValue(activeUser(0) as never);

    await expect(
      strategy.validate(REQ, { sub: 1, username: "alice", type: "access" }),
    ).resolves.toMatchObject({ id: 1 });
  });

  it("isActive 校验仍先于会话版本校验（停用账号维持既有 401 语义）", async () => {
    const { strategy, usersService } = buildStrategy();
    usersService.findByIdOrNull.mockResolvedValue({
      ...activeUser(3),
      isActive: false,
    } as never);

    await expect(
      strategy.validate(REQ, {
        sub: 1,
        username: "alice",
        type: "access",
        ver: 3,
      }),
    ).rejects.toThrow(new UnauthorizedException("账号已被禁用"));
  });

  // R-04: H-3 半修复的收口——已删除用户仍持有效 access token 时必须 401
  //（UnauthorizedException），而不是经 findById 泄漏 404 "User #N not
  // found"（存在性 + 数字 id 泄漏）。findByIdOrNull 返回 null 是唯一取数路径。
  // ─── A5：ticket 的类型门 + SEC-SSE-TICKET 的路径门 ──────────────────────
  it("A5: type=sse_ticket 在 stream 路径上且会话未撤销 → 放行（取数/停用校验与 access 一致）", async () => {
    const { strategy, usersService } = buildStrategy();
    usersService.findByIdOrNull.mockResolvedValue(activeUser(3) as never);

    await expect(
      strategy.validate(STREAM_REQ, {
        sub: 1,
        username: "alice",
        type: "sse_ticket",
        ver: 3,
      }),
    ).resolves.toMatchObject({ id: 1 });
  });

  // SEC-SSE-TICKET（审计 P1-2）：票据被塞进 Authorization 头打到普通 REST
  // 路由时必须 401。此前 validate 只校验 type，这枚 30 秒票据在 REST 面上
  // 等价于全权 access token（可改配置/删用户），正是设计承诺的反面。
  it("SEC-SSE-TICKET: 票据用于非 stream 路由（如 /api/users）→ 401，且先于取数拒绝", async () => {
    const { strategy, usersService } = buildStrategy();
    usersService.findByIdOrNull.mockResolvedValue(activeUser(3) as never);

    await expect(
      strategy.validate(REQ, {
        sub: 1,
        username: "alice",
        type: "sse_ticket",
        ver: 3,
      }),
    ).rejects.toThrow(new UnauthorizedException("令牌类型非法"));
    // 路径门同样先于查库：不给「票据是否有效」的探测面，也省一次 DB 往返
    expect(usersService.findByIdOrNull).not.toHaveBeenCalled();
  });

  it("SEC-SSE-TICKET: 同一条 stream 路径上 access 令牌照常放行（行为零变化）", async () => {
    const { strategy, usersService } = buildStrategy();
    usersService.findByIdOrNull.mockResolvedValue(activeUser(3) as never);

    await expect(
      strategy.validate(STREAM_REQ, {
        sub: 1,
        username: "alice",
        type: "access",
        ver: 3,
      }),
    ).resolves.toMatchObject({ id: 1 });
  });

  // ─── PLAN-SECURITY-HARDENING §2.2：票据被拒的可观测性 ──────────────────
  //
  // 修复（P1-2）把泄漏面关掉了，但此前没有任何计数器——泄漏票据被拿去试探
  // 复用时系统只是静默 401，安全事件完全不可见。这组用例钉住「拒绝必有
  // 计数」，且计数**不因合法路径或 access 令牌而误增**。
  describe("SSE 票据被拒计数（autoflow_sse_ticket_rejected_total）", () => {
    const rejectedCount = (): number => {
      const byLabel = getRuntimeCountersSnapshot().get(
        "autoflow_sse_ticket_rejected_total",
      );
      if (!byLabel) return 0;
      return byLabel.get(JSON.stringify({ reason: "wrong_path" })) ?? 0;
    };

    beforeEach(() => {
      resetRuntimeMetrics();
    });

    it("票据用于非 stream 路由 → wrong_path 计数 +1", async () => {
      const { strategy } = buildStrategy();
      expect(rejectedCount()).toBe(0);

      await expect(
        strategy.validate(REQ, {
          sub: 1,
          username: "alice",
          type: "sse_ticket",
          ver: 3,
        }),
      ).rejects.toThrow();

      expect(rejectedCount()).toBe(1);
    });

    it("连续试探多次逐次累加（这是「泄漏票据被复用」的强度信号）", async () => {
      const { strategy } = buildStrategy();
      for (let i = 0; i < 5; i++) {
        await expect(
          strategy.validate(REQ, {
            sub: 1,
            username: "alice",
            type: "sse_ticket",
          }),
        ).rejects.toThrow();
      }
      expect(rejectedCount()).toBe(5);
    });

    it("stream 路径上的合法票据不计数（不制造噪声）", async () => {
      const { strategy, usersService } = buildStrategy();
      usersService.findByIdOrNull.mockResolvedValue(activeUser(3) as never);

      await expect(
        strategy.validate(STREAM_REQ, {
          sub: 1,
          username: "alice",
          type: "sse_ticket",
          ver: 3,
        }),
      ).resolves.toMatchObject({ id: 1 });
      expect(rejectedCount()).toBe(0);
    });

    it("access 令牌打 REST 路由不计数（正常业务流量）", async () => {
      const { strategy, usersService } = buildStrategy();
      usersService.findByIdOrNull.mockResolvedValue(activeUser(3) as never);

      await expect(
        strategy.validate(REQ, {
          sub: 1,
          username: "alice",
          type: "access",
          ver: 3,
        }),
      ).resolves.toMatchObject({ id: 1 });
      expect(rejectedCount()).toBe(0);
    });
  });

  it("A5: refresh token 不能借道类型门（type 白名单仍只有 access / sse_ticket）", async () => {
    const { strategy, usersService } = buildStrategy();
    usersService.findByIdOrNull.mockResolvedValue(activeUser(3) as never);

    await expect(
      strategy.validate(STREAM_REQ, {
        sub: 1,
        username: "alice",
        type: "refresh",
        ver: 3,
      }),
    ).rejects.toThrow(new UnauthorizedException("令牌类型非法"));
    // 类型门必须先于取数：查库零调用
    expect(usersService.findByIdOrNull).not.toHaveBeenCalled();
  });

  it("R-04: 已删除用户（findByIdOrNull → null）的有效令牌 → 401 User not found，不走 404 的 findById", async () => {
    const { strategy, usersService } = buildStrategy();
    usersService.findByIdOrNull.mockResolvedValue(null as never);

    await expect(
      strategy.validate(REQ, {
        sub: 1,
        username: "alice",
        type: "access",
        ver: 3,
      }),
    ).rejects.toThrow(new UnauthorizedException("用户不存在"));
    expect(usersService.findByIdOrNull).toHaveBeenCalledWith(1);
    // 404 泄漏面（findById）必须保持零调用
    expect(usersService.findById).not.toHaveBeenCalled();
  });
});

// ─── A-2: sid 随 validate 返回值进入 req.user ──────────────────────────────
// sidOf(req) 消费 (req.user)?.sid——validate 此前只 return user 实体（无 sid
// 属性），/auth/sessions 的 current 标记恒空、revoke-others 恒退化为全量吊销。
describe("jwt.strategy — validate 透传 sid（A-2）", () => {
  const buildStrategy = () => {
    const usersService = {
      findById: jest.fn(),
      findByIdOrNull: jest.fn(),
    };
    const configService = {
      get: jest.fn().mockReturnValue("unit-test-secret"),
    };
    const refreshTokenRepo = { findOne: jest.fn() };
    const strategy = new JwtStrategy(
      configService as never,
      usersService as never,
      refreshTokenRepo as never,
    );
    return { strategy, usersService, refreshTokenRepo };
  };

  const activeUser = {
    id: 1,
    username: "alice",
    isActive: true,
    sessionVersion: 2,
  };

  it("payload.sid → 返回主体带 sid（req.user.sid 生效）", async () => {
    const { strategy, usersService, refreshTokenRepo } = buildStrategy();
    usersService.findByIdOrNull.mockResolvedValue({ ...activeUser } as never);
    refreshTokenRepo.findOne.mockResolvedValue({ id: 12 } as never);

    const principal = await strategy.validate(REQ, {
      sub: 1,
      username: "alice",
      type: "access",
      sid: "jti-session-1",
      ver: 2,
    });
    expect(principal).toMatchObject({ id: 1, sid: "jti-session-1" });
    // R37 F-C2：access + sid 必须命中一条未吊销的 refresh 行（jti/userId/revoked 三条件）。
    expect(refreshTokenRepo.findOne).toHaveBeenCalledWith({
      where: { jti: "jti-session-1", userId: 1, revoked: false },
      select: { id: true },
    });
  });

  it("无 sid claim（存量旧令牌 / sse_ticket）→ sid 为 undefined，其余校验不变", async () => {
    const { strategy, usersService, refreshTokenRepo } = buildStrategy();
    usersService.findByIdOrNull.mockResolvedValue({ ...activeUser } as never);

    const principal = await strategy.validate(STREAM_REQ, {
      sub: 1,
      username: "alice",
      type: "sse_ticket",
      ver: 2,
    });
    expect(principal).toMatchObject({ id: 1 });
    expect((principal as { sid?: string }).sid).toBeUndefined();
    expect(refreshTokenRepo.findOne).not.toHaveBeenCalled();
  });
});

// ─── R37 F-C2（R36 AUDIT-CONTROL C2）：access 的 sid ↔ refresh_tokens.jti ──
// revokeSession / revokeOtherSessions 只把 refresh_tokens.revoked 置 true、不
// bump sessionVersion ⇒ validate 必须按 sid 查「未吊销的 refresh 行」。
describe("jwt.strategy — 会话吊销 sid 校验（C2）", () => {
  const buildStrategy = () => {
    const usersService = {
      findById: jest.fn(),
      findByIdOrNull: jest.fn(),
    };
    const configService = {
      get: jest.fn().mockReturnValue("unit-test-secret"),
    };
    const refreshTokenRepo = { findOne: jest.fn() };
    const strategy = new JwtStrategy(
      configService as never,
      usersService as never,
      refreshTokenRepo as never,
    );
    return { strategy, usersService, refreshTokenRepo };
  };

  const activeUser = {
    id: 1,
    username: "alice",
    isActive: true,
    sessionVersion: 2,
  };
  const access = (sid?: string) => ({
    sub: 1,
    username: "alice",
    type: "access",
    ...(sid !== undefined ? { sid } : {}),
    ver: 2,
  });

  it("未吊销 sid 的 access → 放行，并按 {jti,userId,revoked:false} 查 refresh 行", async () => {
    const { strategy, usersService, refreshTokenRepo } = buildStrategy();
    usersService.findByIdOrNull.mockResolvedValue({ ...activeUser } as never);
    refreshTokenRepo.findOne.mockResolvedValue({ id: 7 } as never);

    const principal = await strategy.validate(REQ, access("sid-active"));

    expect(principal).toMatchObject({ id: 1, sid: "sid-active" });
    expect(refreshTokenRepo.findOne).toHaveBeenCalledWith({
      where: { jti: "sid-active", userId: 1, revoked: false },
      select: { id: true },
    });
  });

  it("sid 对应 refresh 行已吊销（findOne 无命中）→ 401 SESSION_REVOKED", async () => {
    const { strategy, usersService, refreshTokenRepo } = buildStrategy();
    usersService.findByIdOrNull.mockResolvedValue({ ...activeUser } as never);
    refreshTokenRepo.findOne.mockResolvedValue(null);

    await expect(
      strategy.validate(REQ, access("sid-revoked")),
    ).rejects.toMatchObject({
      errorCode: "SESSION_REVOKED",
      status: 401,
    });
    await expect(strategy.validate(REQ, access("sid-revoked"))).rejects.toThrow(
      new UnauthorizedException("会话已被吊销"),
    );
  });

  it("吊销只影响被撤销的 sid：同用户另一枚未吊销 sid 的 access 仍通过", async () => {
    const { strategy, usersService, refreshTokenRepo } = buildStrategy();
    usersService.findByIdOrNull.mockResolvedValue({ ...activeUser } as never);
    refreshTokenRepo.findOne.mockImplementation(async (opts: any) =>
      opts?.where?.jti === "sid-alive" ? { id: 8 } : null,
    );

    await expect(
      strategy.validate(REQ, access("sid-revoked")),
    ).rejects.toMatchObject({ errorCode: "SESSION_REVOKED" });
    await expect(
      strategy.validate(REQ, access("sid-alive")),
    ).resolves.toMatchObject({ id: 1, sid: "sid-alive" });
  });

  it("sid 必须属于 payload.sub：同 jti 挂在他人 userId 下查不到 → 401", async () => {
    const { strategy, usersService, refreshTokenRepo } = buildStrategy();
    usersService.findByIdOrNull.mockResolvedValue({
      ...activeUser,
      id: 2,
      username: "bob",
    } as never);
    // 仓库里这条 jti 属于 user 1；user 2 的 access 不能借它通过。
    refreshTokenRepo.findOne.mockImplementation(async (opts: any) =>
      opts?.where?.userId === 1 ? { id: 9 } : null,
    );

    await expect(
      strategy.validate(REQ, {
        ...access("sid-of-user-1"),
        sub: 2,
        username: "bob",
      }),
    ).rejects.toMatchObject({ errorCode: "SESSION_REVOKED" });
    expect(refreshTokenRepo.findOne).toHaveBeenCalledWith({
      where: { jti: "sid-of-user-1", userId: 2, revoked: false },
      select: { id: true },
    });
  });

  it("无 sid 的存量旧 access → 不查 refresh 行，兼容放行", async () => {
    const { strategy, usersService, refreshTokenRepo } = buildStrategy();
    usersService.findByIdOrNull.mockResolvedValue({ ...activeUser } as never);

    await expect(strategy.validate(REQ, access())).resolves.toMatchObject({
      id: 1,
    });
    expect(refreshTokenRepo.findOne).not.toHaveBeenCalled();
  });

  it("sse_ticket 不走 refresh 行校验（即使带 sid 也不查）", async () => {
    const { strategy, usersService, refreshTokenRepo } = buildStrategy();
    usersService.findByIdOrNull.mockResolvedValue({ ...activeUser } as never);

    await expect(
      strategy.validate(STREAM_REQ, {
        sub: 1,
        username: "alice",
        type: "sse_ticket",
        sid: "sid-must-be-ignored",
        ver: 2,
      }),
    ).resolves.toMatchObject({ id: 1 });
    expect(refreshTokenRepo.findOne).not.toHaveBeenCalled();
  });

  it("ver 失配仍先于 sid 查库拒绝（不多查一次 refresh 行）", async () => {
    const { strategy, usersService, refreshTokenRepo } = buildStrategy();
    usersService.findByIdOrNull.mockResolvedValue({ ...activeUser } as never);

    await expect(
      strategy.validate(REQ, { ...access("sid-any"), ver: 1 }),
    ).rejects.toMatchObject({ errorCode: "SESSION_REVOKED" });
    expect(refreshTokenRepo.findOne).not.toHaveBeenCalled();
  });
});

// ─── A-11: 时钟容差 ────────────────────────────────────────────────────────
describe("jwt.strategy — clockTolerance（A-11）", () => {
  it("30s 容差经 jsonWebTokenOptions 传入 passport-jwt（透传 jsonwebtoken.verify）", () => {
    const usersService = { findByIdOrNull: jest.fn() };
    const configService = {
      get: jest.fn().mockReturnValue("unit-test-secret"),
    };
    const strategy = new JwtStrategy(
      configService as never,
      usersService as never,
      { findOne: jest.fn() } as never,
    );
    // passport-jwt 把 jsonWebTokenOptions 并进 _verifOpts（assign 第一参）
    const verifOpts = (strategy as unknown as { _verifOpts?: unknown })
      ._verifOpts;
    expect(verifOpts).toMatchObject({ clockTolerance: 30 });
  });
});
