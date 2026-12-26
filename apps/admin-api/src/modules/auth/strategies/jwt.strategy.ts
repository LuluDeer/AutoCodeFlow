import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
// LANG-ERR-01（后端错误码化）：用户面抛出统一走 AppError（带稳定码，前端按
// 用户语言渲染）。AppError 按状态码挂到对应内置异常原型上。
import { AppError } from "../../../common/errors/app-error";
// PLAN-SECURITY-HARDENING §2.2：票据被拒计数（模块级进程内计数器，
// 与 metrics 模块的渲染侧解耦——见 runtime-metrics-entry.ts 头注）。
import { recordRuntime } from "../../metrics/runtime-metrics-entry";
import { PassportStrategy } from "@nestjs/passport";
import { ExtractJwt, Strategy } from "passport-jwt";
import type { Request } from "express";
import { UsersService } from "../../users/users.service";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { RefreshToken } from "../entities/refresh-token.entity";
import { checkSessionValidity } from "../session-validity.util";

export interface JwtPayload {
  sub: number;
  username: string;
  type?: string;
  /** SEC-03: session id — mirrors the refresh token jti this login issued. */
  sid?: string;
  /**
   * AUTH-01（多租户 Project，第一批）：可选项目上下文 claim。保守落地——
   * sign 侧 base payload 本批不加（auth.service.generateTokens 不带
   * projectId，签发行为零变化），claim 面先立契约：项目上下文后续经
   * X-Project-Id header 注入时由该字段承接。validate() 不消费、不校验。
   */
  projectId?: string;
  /**
   * WIKI-AUTH-REVOC: 会话版本快照——签发时刻 user.sessionVersion（logout /
   * 改密时原子 +1）。validate() 与库中当前值比对，不一致 = 令牌签发后该用户
   * 已 logout / 改密 → 401（"Session has been revoked"），在途访问令牌即时
   * 失效。无 ver 的存量旧令牌（本特性部署前签发）按「到期自然失效」兼容
   * 放行，不被新逻辑立即打死。
   */
  ver?: number;
}

/**
 * A5（DEEP_REVIEW §七 A5）：SSE 凭据从「长效 access token 入 URL」改为
 * **短效一次性 ticket**。
 *
 * 背景：EventSource API 不支持自定义请求头，浏览器原生 SSE 只能通过 URL 查询串
 * 传递凭据。此前三条 SSE 长连接直接把 **access token（15min TTL）** 放进
 * `?access_token=` —— 查询串会被 nginx access log、浏览器历史、Referer 记录，
 * 等于把一枚 15 分钟有效的全权令牌写进日志（P2 已知风险，两端注释均已记录）。
 *
 * 现在：前端先 `POST /auth/sse-ticket`（常规 Authorization 头）换一枚
 * **30s TTL、type=sse_ticket** 的专用票据，再 `?ticket=` 建流。泄漏面从
 * 「15 分钟全权访问令牌」降为「30 秒内、且只能开这三条流之一的专用票据」；
 * 且 `?access_token=` 通道**整体撤销**（不再接受），从结构上关掉旧泄漏面。
 *
 * 约束（由 extractJwtFromRequest + validate 两处共同强制）：
 *   - ticket 只在三条 SSE 路径后缀上被读取（其他路由一律只认 Authorization 头）；
 *   - ticket 的 type 必须是 `sse_ticket`，access/refresh 令牌不能借道；
 *   - ticket 仍然过 usersService 的「用户存在 + 未禁用 + 会话未撤销」三重校验。
 */
export const SSE_TICKET_PARAM = "ticket";

/** SSE 票据的存活时间（秒）。 */
export const SSE_TICKET_TTL_SECONDS = 30;

/** Path suffixes on which the `ticket` query parameter is accepted. */
// UI-14 第一阶段：/metrics/stream（Dashboard 汇总流）同款回退——EventSource
// 无法设置 Authorization 头，与 /logs/stream 共享先例。
// FEAT-16：/executions/stream（执行列表终态推送流）同款回退——消费端与
// /metrics/stream 同为 admin-web EventSource，鉴权形态保持一致。
export const SSE_TICKET_PATH_SUFFIXES = [
  "/logs/stream",
  "/metrics/stream",
  "/executions/stream",
  "/inbound-triggers/live-stream",
];

/** Dynamic SSE stream routes (with session ID path param) accepting `?ticket=`. */
export const SSE_TICKET_PATH_PATTERNS = [
  /\/(?:agent|workbench)\/sessions\/[^/]+\/stream$/,
];

export function extractJwtFromRequest(req: Request): string | null {
  const headerToken = req?.headers
    ? ExtractJwt.fromAuthHeaderAsBearerToken()(req)
    : null;
  if (headerToken) return headerToken;

  // A5: SSE ticket fallback — restricted to the SSE stream paths. Note that
  // the legacy `?access_token=` channel is intentionally GONE: accepting it
  // again would reintroduce a 15-minute full-privilege token in access logs.
  if (!isSseTicketPath(requestPath(req))) return null;

  const queryToken = (req as any)?.query?.[SSE_TICKET_PARAM];
  // 数组形态（?ticket=a&ticket=b）一律拒绝——防 HTTP 参数污染。
  return typeof queryToken === "string" && queryToken.length > 0
    ? queryToken
    : null;
}

/**
 * Request path without the query string (also strips a trailing slash).
 *
 * SEC-SSE-TICKET（审计 P1-2）：路径判定抽成单一函数，`extractJwtFromRequest`
 * 与 `JwtStrategy.validate` **必须**用同一份实现——两边各写一份就会漂移，
 * 而这里的判定正是「票据能不能用」的唯一门。
 */
export function requestPath(req: unknown): string {
  const url = (req as any)?.originalUrl ?? (req as any)?.url ?? "";
  if (typeof url !== "string") return "";
  return url.split("?")[0].replace(/\/+$/, "");
}

/** True when the request path is one of the allowed SSE stream endpoints. */
export function isSseTicketPath(path: string): boolean {
  return (
    SSE_TICKET_PATH_SUFFIXES.some((suffix) => path.endsWith(suffix)) ||
    SSE_TICKET_PATH_PATTERNS.some((pattern) => pattern.test(path))
  );
}

/**
 * SEC-SSE-TICKET（审计 P1-2）：**票据不得当作普通 Bearer 令牌使用**。
 *
 * 此前 `validate()` 只校验 `type === 'sse_ticket'`，并没有约束「这个票据是
 * 从哪条路由上被读出来的」——`extractJwtFromRequest` 只在三条 stream 路径上
 * 从查询串读票据，但 **Authorization 头分支对任何路由都生效**：把一枚泄漏的
 * 30 秒票据放进 `Authorization: Bearer <ticket>` 发到任意 REST 端点（例如
 * `POST /api/users/:id`、`PATCH /api/config`），校验照样通过，票据在这 30 秒
 * 内等于一枚**全权 access token**——正是该设计要消除的泄漏面。
 *
 * 现在改为双条件放行：类型是 sse_ticket **且** 当前请求路径是三条 stream 之一。
 * 二者任一不满足即拒绝（stream 路径上使用 access token 仍然合法，行为不变）。
 */
function assertTicketOnlyOnStreamPath(payload: JwtPayload, req: unknown): void {
  if (payload.type !== "sse_ticket") return;
  if (isSseTicketPath(requestPath(req))) return;
  // PLAN-SECURITY-HARDENING §2.2（2026-10-17 优化计划轮）：拒绝时必须留下
  // 可观测痕迹。修复本身（P1-2）把泄漏面关掉了，但**没有计数器**——一枚
  // 泄漏的票据被拿去打 REST 端点时，系统只是静默 401，安全事件完全不可见。
  // 这条 counter 是"票据正在被试探复用"的唯一信号，配套告警见
  // config/monitoring/alerts.yml 的 AUTOFLOW_SSE_TICKET_REJECTED。
  //
  // 埋点用**具体路径**（已剥离 query）而非归一化模板：票据复用的排查需要
  // 知道攻击者打了哪个端点。基数受控——只有持有效签名票据的人才能到达这里，
  // 且路径来自真实路由表而非用户输入的自由字符串。
  recordRuntime("autoflow_sse_ticket_rejected_total", { reason: "wrong_path" });
  // 与「令牌类型非法」同一错误码：对调用方不区分「票据用在错路径」与
  // 「类型不对」，避免给攻击者一个探测票据有效性的侧信道。
  throw new AppError("ACCESS_TOKEN_TYPE_INVALID");
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    configService: ConfigService,
    private usersService: UsersService,
    @InjectRepository(RefreshToken)
    private readonly refreshTokenRepo: Repository<RefreshToken>,
  ) {
    super({
      jwtFromRequest: extractJwtFromRequest,
      ignoreExpiration: false,
      // SEC-SSE-TICKET（审计 P1-2）：把 Request 一并交给 validate——票据的
      // 「只能用在三条 stream 路径上」这条约束必须在 validate 里复核，而
      // validate 原本只看 payload、拿不到路由。passport-jwt 在
      // `passReqToCallback: true` 时以 (req, payload, done) 调用 verify 回调，
      // 于是 validate 的签名变成 (req, payload)。
      passReqToCallback: true,
      // A-11（R3-A 审计）: 30s 时钟容差——多实例/反代链路上验证方与签发方
      // 时钟毫秒级漂移时，刚签发的令牌可能被 exp/nbf 判定误拒；OIDC 侧已有
      // 60s skew 先例（oidc.service CLOCK_SKEW_SECONDS）。容忍窗远小于 15min
      // 令牌寿命，不构成可利用的提前生效面。passport-jwt 经 jsonWebTokenOptions
      // 原样透传给 jsonwebtoken.verify（@types 未平铺 clockTolerance 顶层键）。
      jsonWebTokenOptions: { clockTolerance: 30 },
      secretOrKey: configService.get<string>("jwt.secret"),
    });
  }

  async validate(req: unknown, payload: JwtPayload) {
    // SEC-001: require an explicit type marker — tokens that omit `type` are
    // old-format or attacker-crafted and must be rejected. A5: `sse_ticket`
    // is the only other accepted type.
    if (payload.type !== "access" && payload.type !== "sse_ticket") {
      throw new AppError("ACCESS_TOKEN_TYPE_INVALID");
    }
    // SEC-SSE-TICKET（审计 P1-2）：票据**只在三条 SSE stream 路径上**有效。
    // 此前只校验 type，Authorization 头分支又对任意路由生效——一枚泄漏的
    // 30 秒票据放进 `Authorization: Bearer <ticket>` 打任意 REST 端点即可
    // 获得全权，正是该设计要消除的泄漏面。此处按「当前请求路径」复核。
    assertTicketOnlyOnStreamPath(payload, req);
    // R-04: findByIdOrNull — a token belonging to a deleted user must 401
    // ("User not found"), never 404 via findById (presence/id disclosure).
    // With the null-returning lookup the guard below is finally live code.
    const user = await this.usersService.findByIdOrNull(payload.sub);
    // 401 而**不是** 404：向"持有看似有效令牌"的调用方区分「用户不存在」与
    // 「令牌无效」会构成存在性预言机（见 catalog 里 TOKEN_USER_NOT_FOUND 的说明）。
    if (!user) throw new AppError("TOKEN_USER_NOT_FOUND");
    // S1 / WIKI-AUTH-REVOC / R37 F-C2：共享会话有效性判定（isActive →
    // sessionVersion 快照 → access 的 sid 对应 refresh_tokens 行仍未吊销）。
    // 三处 JWT 入口共用 session-validity.util，口径不再各写一份：
    //   · 停用账号 → ACCOUNT_INACTIVE（401，与登录链一致）；
    //   · ver 失配（logout / 改密 bump）→ SESSION_REVOKED；
    //   · revokeSession / revokeOtherSessions 只把 refresh_tokens.revoked 置
    //     true 而不 bump ver → 按 { jti: sid, userId: sub, revoked: false }
    //     查不到同样 SESSION_REVOKED；
    //   · sse_ticket 无 sid 且 type 不是 access、存量旧 access 无 sid →
    //     不查 refresh 行，维持原兼容语义；
    //   · 不做缓存：吊销必须即时生效（每请求多一次 jti 唯一索引查询）。
    const sessionFailure = await checkSessionValidity(
      payload,
      user,
      this.refreshTokenRepo,
    );
    if (sessionFailure) throw new AppError(sessionFailure);
    // A-2（R3-A 审计）: sid 随 validate 返回值进入 req.user——此前只 return
    // user（User 实体，无 sid 属性），auth.controller 的 sidOf(req) 恒 null：
    // GET /auth/sessions 的 current 标记永远落空，POST
    // /auth/sessions/revoke-others 恒退化为 revokeAllForUser（把当前设备一并
    // 登出）。sid 即该会话 refresh token 的 jti（签发侧 generateTokens 写入），
    // 非敏感（不泄露凭据本体），随实体一同挂在 req.user 上。sse_ticket 无
    // sid claim（票据只在三条 stream 路径被读），undefined 照旧回落 null。
    return Object.assign(user, { sid: payload.sid });
  }
}
